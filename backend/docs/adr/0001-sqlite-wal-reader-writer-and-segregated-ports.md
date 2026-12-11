# ADR-0001: SQLite WAL con connessioni reader/writer separate, transazioni atomiche UoW e porte segregate

## Status

Accepted (2026-12-11)

## Context

Il relay backend di Tacitus (`tacitus-backend`) è progettato come servizio single-node a basso footprint su PVC K3s (`/var/lib/tacitus/tacitus.db`, oppure `:memory:` nei test) che mantiene in RAM lo stato di instradamento attivo dentro `Relay` (`backend/src/application/relay/stato.rs`), orchestrato da un actor asincrono (`backend/src/infrastructure/actors/tokio_relay_actor.rs`), e persiste in `SqliteStore` esclusivamente metadati pubblici minimi e la `offline_queue` cifrata.

Prima del refactoring architetturale, lo strato applicativo e di persistenza presentava cinque colli di bottiglia strutturali:

1. **Contesa di lock su SQLite**: `sqlite_store.rs` (un monolite di oltre 4.000 righe) esponeva un solo `Arc<Mutex<Connection>>` condiviso fra tutte le letture (Worker Web Push, lookup `identities_meta`, letture `offline_queue`) e tutte le scritture transazionali.
2. **Starvation dei worker Tokio**: le operazioni sincrone `rusqlite` venivano eseguite direttamente nel loop dell'actor sul runtime async Tokio, potendo bloccare i thread condivisi con i task WebSocket Axum durante picchi di I/O su disco.
3. **Mutazioni multi-tabella non atomiche e rischio split-brain**: sequenze come la registrazione di un'Identità (metadati + unione Blocchi + chiave dispositivo + declassamento/rimozione Relazioni) o l'autorizzazione di un Dispositivo con `pairing_key_bundle` venivano persistite in chiamate separate, lasciando possibili stati parziali o disallineamenti tra RAM e SQLite in caso di errore.
4. **Fat Port e assenza di port temporale**: `ArchivioRelay` accorpava decine di metodi eterogenei in un unico trait, costringendo collaboratori ristretti come il Worker Web Push a dipendere dall'intero archivio, mentre l'uso diretto di `SystemTime::now()` rendeva non deterministici i test sulle scadenze TTL.
5. **Overhead sul percorso caldo e moduli sovradimensionati**: i controlli sui Blocchi allocavano strutture temporanee ad ogni instradamento, alcune query SQLite mancavano di indici secondari dedicati e `application/relay/stato/gruppi.rs` superava le 2.200 righe.

Le alternative valutate sono state:

1. **Migrare a PostgreSQL esterno con pool async (`sqlx`)**: introduce un secondo servizio stateful da gestire, credenziali di rete, latenza di rete su ogni transazione e spezza il modello single-binary/single-PVC di Tacitus senza una reale necessità attuale di multi-writer orizzontale.
2. **Mantenere un unico `Mutex<Connection>` SQLite con pool generico**: non risolve la segregazione delle porte, né l'atomicità Unit-of-Work, né lo starvation dei worker async senza `block_in_place`.
3. **Evolvere `SqliteStore` a dual-connection WAL (`writer` + `reader` read-only), introdurre transazioni atomiche Unit-of-Work, offload `block_in_place`, mappa Blocchi zero-allocazione, 6 porte segregate + `Orologio` e decomposizione modulare**.

## Decision

Manteniamo SQLite embedded (`rusqlite` con feature `bundled`) come datastore del relay e ne ristrutturiamo l'architettura su cinque pilastri integrati:

1. **Connessioni WAL `writer` e `reader` separate (`backend/src/infrastructure/storage/sqlite/mod.rs`)**:
   - Su database file-backed (`DATABASE_PATH`), apriamo una connessione `writer` configurata con `PRAGMA journal_mode = WAL`, `PRAGMA synchronous = NORMAL`, `PRAGMA temp_store = MEMORY`, `PRAGMA busy_timeout = 5000`, `PRAGMA foreign_keys = ON` e cache prepared statements a 64 voci.
   - Apriamo una seconda connessione dedicata `reader` con flag `SQLITE_OPEN_READ_ONLY | SQLITE_OPEN_NO_MUTEX`, `PRAGMA query_only = ON`, `PRAGMA temp_store = MEMORY`, `PRAGMA busy_timeout = 5000` e cache prepared statements a 64 voci, utilizzata dalle letture di `identita.rs`, `push.rs` e `coda_offline.rs` senza mai bloccarsi dietro una transazione di scrittura in corso. (In modalità `:memory:`, `reader` e `writer` condividono lo stesso `Arc<Mutex<Connection>>` perché SQLite in-memory anonimo è per connessione.)
   - Manteniamo il contatore `cached_offline_queue_depth` (`AtomicUsize`) aggiornato atomicamente sulle mutazioni e raggruppiamo il fan-out di Gruppo in una singola transazione tramite `accoda_eventi_offline_batch`.
2. **Transazioni atomiche Unit-of-Work e prevenzione dello split-brain**:
   - Le operazioni multi-tabella (`persisti_registrazione_identita` su `ArchivioRelay` e `salva_dispositivo_con_pairing_bundle` su `ArchivioDispositivi`) vengono eseguite in un'unica transazione SQLite (`tx.commit()` o rollback automatico su errore), e `Relay` applica le mutazioni in RAM in coerenza col risultato persistito, impedendo split-brain tra memoria e disco.
3. **Offload I/O `block_in_place` e percorso caldo zero-allocazione**:
   - `tokio_relay_actor.rs` incapsula il lavoro sincrono di persistenza in `esegui_con_offload_io`, che invoca `tokio::task::block_in_place` sui runtime `MultiThread` (con fallback diretto sui runtime `CurrentThread` di test).
   - `Relay` indicizza i Blocchi in `blocchi_per_autore: HashMap<TacitusId, HashSet<TacitusId>>` eliminando allocazioni heap nei controlli `esiste_blocco`.
   - `schema.rs` definisce e migra idempotentemente gli indici secondari per tutte le query calde (incluso il backfill di `sender_id` e `group_id` su `offline_queue`).
4. **Porte segregate per aggregato e port `Orologio`**:
   - Segreghiamo `ArchivioRelay` (`backend/src/application/ports/archivio_relay.rs`) in **6 porte coese**: `ArchivioIdentita`, `ArchivioRelazioni`, `ArchivioGruppi`, `ArchivioDispositivi`, `CodaOffline`, `ArchivioPush` (il Worker Web Push `backend/src/infrastructure/push/worker.rs` dipende esclusivamente da `ArchivioPush`).
   - Introduciamo il port `Orologio` (`backend/src/application/ports/orologio.rs`) con `OrologioDiSistema` in produzione e `OrologioFisso` deterministico per i test TTL.
5. **Decomposizione modulare**:
   - Scomponiamo `sqlite/` in 9 moduli coesi (`mod.rs`, `schema.rs`, `identita.rs`, `relazioni.rs`, `gruppi.rs`, `dispositivi.rs`, `coda_offline.rs`, `push.rs`, `hydration.rs`) e `application/relay/stato/gruppi/` in 5 moduli (`mod.rs`, `ciclo_vita.rs`, `inviti.rs`, `membri.rs`, `instradamento.rs`).

### Perché (Seconda Legge dell'Architettura Software e trade-off ponderati)

1. **Sicurezza e Privacy E2E (peso massimo)**:
   - Un datastore embedded sullo stesso pod/PVC elimina credenziali DB di rete, traffico interno non necessario e interfacce esposte, mantenendo l'intero relay in **1 Architecture Quantum** rigorosamente auditabile.
   - Le transazioni atomiche Unit-of-Work e il rollback RAM/SQLite impediscono stati incoerenti su Blocchi, autorizzazioni dispositivo e `pairing_key_bundles` one-time.
   - La segregazione delle porte applica il Principio di Minimo Privilegio dentro il codice stesso: `worker.rs` accede solo ad `ArchivioPush` e riusa `ReqwestPushTransport` con `AntiSsrfDnsResolver` (IP pinning su soli indirizzi globalmente instradabili).
2. **Reattività e Performance Percepita**:
   - In modalità WAL, lettori e scrittore operano in parallelo sugli snapshot senza bloccarsi a vicenda: le notifiche Web Push, i drenaggi della `offline_queue` e i lookup `identities_meta` non restano in coda dietro scritture pesanti.
   - `tokio::task::block_in_place` impedisce che un fsync SQLite rallenti le connessioni WebSocket attive sugli altri core; gli indici verificati con `EXPLAIN QUERY PLAN` eliminano i full-table scan al crescere della `offline_queue`; `blocchi_per_autore` rende O(1) e zero-alloc ogni verifica di Blocco sul percorso di instradamento.
3. **Manutenibilità e Testabilità**:
   - Le 6 porte segregate e `Orologio` abbattono il coupling efferente, consentono stub minimali nei test unitari e permettono di testare scadenze a 7 o 30 giorni in microsecondi con `OrologioFisso` senza `sleep`.
   - I moduli coesi in `sqlite/` e `stato/gruppi/` riducono LCOM e massa cognitiva e preparano un confine esagonale pulito qualora in futuro fosse necessario introdurre un secondo adapter di persistenza.

## Consequences

### Positivi

- Letture WAL non bloccanti concorrenti alle scritture su database file-backed, senza contesa su un singolo mutex.
- Nessuna starvation del runtime Tokio multi-thread durante operazioni SQLite sincrone.
- Garanzie ACID sulle mutazioni multi-tabella e protezione dimostrata contro lo split-brain tra stato in RAM e stato persistito.
- Zero full-table scan sulle query calde (verificato automaticamente tramite `EXPLAIN QUERY PLAN`).
- Elevata coesione dei moduli `sqlite/` e `gruppi/`, test deterministici delle scadenze tramite `OrologioFisso` e deployment single-binary senza dipendenze infrastrutturali esterne.

### Negativi (trade-off accettati)

- **Vincolo single-writer / single-replica**: SQLite su PVC `ReadWriteOnce` limita il relay a una sola istanza attiva per volta (scalabilità verticale anziché orizzontale attiva-attiva). È un compromesso consapevole per l'attuale scala di Tacitus; le 6 porte segregate isolano il costo di un eventuale futuro adapter PostgreSQL.
- **Durabilità `PRAGMA synchronous = NORMAL` in WAL**: in caso di perdita improvvisa di alimentazione del sistema operativo (non di crash applicativo), l'ultima transazione committata prima del checkpoint potrebbe non essere ancora su disco. Il rischio è accettabile perché `offline_queue` è un buffer effimero a 7 giorni e lo stato autoritativo delle Conversazioni risiede sui dispositivi client.
- **Condivisione connessione in `:memory:`**: `SqliteStore::in_memory()` condivide il medesimo handle tra `reader` e `writer`; i test di concorrenza WAL non bloccante devono quindi esercitare store file-backed temporanei (come già fatto in `sqlite/tests.rs`).

## Compliance

- `backend/src/infrastructure/storage/sqlite/tests.rs`:
  - `fitness_hot_queries_use_indexes_without_full_table_scans`: fitness function via `EXPLAIN QUERY PLAN` che garantisce l'uso degli indici e l'assenza di full-table scan su tutte le query critiche.
  - `file_backed_store_separates_wal_reader_from_writer_for_nonblocking_snapshot_reads` e `wal_concurrent_readers_and_heavy_writers_stay_consistent_without_errors`: verificano la separazione `reader`/`writer` in WAL e la consistenza sotto carico concorrente.
  - `salva_dispositivo_con_pairing_bundle_commits_or_rolls_back_atomically`, `persisti_registrazione_identita_commits_or_rolls_back_all_tables_atomically` e `relay_autorizza_dispositivo_rollback_impedisce_split_brain_tra_ram_e_sqlite`: verificano l'atomicità delle transazioni Unit-of-Work e l'assenza di split-brain tra RAM e SQLite.
  - `batch_offline_enqueue_handles_mixed_queue_full_in_single_transaction` e `legacy_migration_backfills_sender_and_group_columns_and_indexed_deletes_work`: verificano il fan-out batch transazionale e la migrazione idempotente.
- `backend/tests/relay_actor.rs` (`relay_actor_multi_thread_block_in_place_gestisce_carico_concorrente_senza_starvation`) e test unitari in `backend/src/infrastructure/actors/tokio_relay_actor.rs` (`offload_io_su_multithread_non_blocca_sibling_task_tokio`, `offload_io_su_current_thread_esegue_fallback_diretto_senza_panic`): verificano l'offload `block_in_place` senza starvation.
- `backend/tests/architecture_fitness.rs`:
  - `fitness_1_backend_domain_layer_is_closed_and_infrastructure_free`: `backend/src/domain/` non importa `rusqlite`, `axum`, `reqwest`, `base64`, `serde_json` né `crate::application`/`crate::infrastructure`.
  - `fitness_2_backend_application_layer_enforces_strict_hexagonal_boundary`: `backend/src/application/` non importa mai `crate::infrastructure`.
  - `fitness_3_push_worker_depends_only_on_narrow_port_not_concrete_sqlite_store`: `backend/src/infrastructure/push/worker.rs` usa esclusivamente il port `ArchivioPush` e non referenzia `SqliteStore`.
  - `fitness_4_code_quality_and_ubiquitous_language_invariants` e `fitness_5_backend_dependency_graph_stays_lean`: zero `#[allow(clippy::too_many_arguments)]`, zero codec duplicato `OfflinePayloadWire`, rispetto del lessico ubiquo e grafo dipendenze `backend/Cargo.toml` snello.
- `backend/tests/wire_contract.rs`: garantisce che gli eventi persistiti e drenati da `offline_queue` restino conformi al contratto wire V3.

## Notes

- **Data**: `2026-12-11`
- **File e ADR correlati**:
  - `backend/src/application/ports/archivio_relay.rs`
  - `backend/src/application/ports/orologio.rs`
  - `backend/src/infrastructure/storage/sqlite/mod.rs` e `backend/src/infrastructure/storage/sqlite/schema.rs`
  - `backend/src/infrastructure/actors/tokio_relay_actor.rs`
  - `backend/src/infrastructure/push/worker.rs`
  - `docs/adr/0002-spec-driven-v3-wire-contract.md`
