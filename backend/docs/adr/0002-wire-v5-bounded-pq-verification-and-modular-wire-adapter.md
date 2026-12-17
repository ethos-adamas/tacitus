# ADR-0002: Adapter Wire V5 modulare, verifica ML-DSA limitata e persistenza prekey effimeri PQ

## Status

Accepted (2026-12-17)

## Context

Il relay backend (`tacitus-backend`) è progettato come monolite modulare esagonale single-node su K3s (`deploy/backend.yaml`: `1` replica, limite RAM **`512 MiB`**, PVC `1 GiB` su SQLite WAL dual `reader`/`writer` come definito in `backend/docs/adr/0001-sqlite-wal-reader-writer-and-segregated-ports.md`). L'adozione della crittografia ibrida post-quantistica e del protocollo Wire V5 (`docs/adr/0004-post-quantum-hybrid-cryptography-and-wire-v5.md`) espone cinque punti di attrito strutturale nel backend:

1. **Adapter wire monolitico e nome obsoleto (`infrastructure/protocol_v3/`)**: il modulo wire porta ancora il nome storico `protocol_v3` pur servendo già la versione `4` e concentrando oltre **`3.170` righe di produzione** in due soli file (`frame.rs` = `1.550` LOC e `frame/server.rs` = `1.622` LOC), mentre `application/relay/stato.rs` raggiunge `2.608` LOC totali (di cui `1.272` LOC di test inline).
2. **Saturazione dei limiti di frame WebSocket e rischio DoS di memoria**: con firme composite `0x05` (`3.374` B ≈ `4.499` caratteri Base64URL) e chiavi pubbliche composite (`2.018` B ≈ `2.691` caratteri), i limiti V4 vengono superati da quattro flussi legittimi:
   - un Messaggio cifrato di Gruppo da `32 KiB` con firma composita raggiunge ~`48,6 KiB` (oltre `MAX_RELAY_BODY_BYTES = 48 KiB`);
   - una busta `FrameServer` serializzata in `offline_queue` attorno a un corpo cifrato da `64 KiB` supera `MAX_OFFLINE_PAYLOAD_BYTES = 64 KiB`;
   - `contact.reconnect.sync` con 64 Ricevute di riconnessione in un solo frame raggiunge ~`465 KiB` e `group.join` con 256 revoche ~`1,15 MiB` (oltre `MASSIMA_DIMENSIONE_FRAME = 64 KiB`). Alzare indiscriminatamente il tetto WebSocket a `1,5 MiB` con `1.088` connessioni concorrenti rischierebbe l'OOM del pod da `512 MiB`.
3. **Latenza CPU della verifica ML-DSA-65 nel loop del `RelayActor`**: a differenza di ECDSA P-256, verificare decine di firme composite P-256 + ML-DSA-65 in un singolo comando sincrono dentro `TokioRelayActor` potrebbe introdurre jitter sull'instradamento di tutte le altre Sessioni attive.
4. **Accoppiamento indiretto su `p256` per entropia generica**: quattro moduli non-ECC (`autenticatore_identita.rs`, `media_token.rs`, `websocket/connessione.rs`, `websocket/media.rs`) invocano `p256::elliptic_curve::common::getrandom::fill` anziché una dipendenza esplicita su `getrandom`, accoppiando l'infrastruttura di sessione ai dettagli interni del crate `p256`.
5. **Supporto al pairing PQ con commitment QR (`tacitus-pair://v3/`)**: il nuovo dispositivo deve poter depositare temporaneamente sul relay il proprio bundle pubblico effimero PQ (`device_pk_hybrid`, `eph_x25519_pk`, `eph_mlkem768_ek`) affinché il dispositivo autorizzante lo recuperi e lo verifichi contro l'hash SHA-256 contenuto nel QR code, con TTL rigido e zero stato persistente superfluo.

Le alternative valutate sono state:

1. **Innalzare `MASSIMA_DIMENSIONE_FRAME` a `1,5 MiB` lasciando `contact.reconnect.sync` e `group.join` monolitici**: evita il chunking client-side, ma amplifica di ~24× la memoria allocabile per connessione non fidata e compromette la stabilità del pod da `512 MiB`.
2. **Delegare la verifica ML-DSA interamente ai client rendendo il relay cieco anche alle firme**: alleggerisce la CPU server, ma distrugge la difesa anti-abuso del relay su autenticazione, revoche di Gruppo, aggiornamento nickname e autorizzazione Dispositivi collegati.
3. **Ristrutturare `infrastructure/protocol_v3/` in `infrastructure/wire/` modulare per dominio, imporre limiti calibrati `64 / 96 / 128 KiB` con chunking (`8` ricevute, `16` revoche), verificare le firme ML-DSA pre-actor nei task di connessione, aggiungere la tabella effimera `pairing_prekeys` (`TTL 600 s`) e disaccoppiare `getrandom = "0.4"`**.

## Decision

Ristrutturiamo il confine wire, la verifica crittografica e lo storage effimero di `tacitus-backend` su sei scelte coordinate:

1. **Rinomina e decomposizione per dominio di `infrastructure/protocol_v3/` → `infrastructure/wire/`**:
   - Eliminiamo il numero di versione dal percorso del modulo sostituendo `backend/src/infrastructure/protocol_v3/` con `backend/src/infrastructure/wire/`, partizionato in moduli coesi per dominio: `mod.rs`, `codici_errore.rs`, `autenticatore_identita.rs`, `auth.rs`, `contacts.rs`, `groups.rs`, `devices.rs`, `calls.rs` (sostituendo i monoliti `frame.rs` e `frame/server.rs`).
   - Estraiamo i `1.272` LOC di test inline da `backend/src/application/relay/stato.rs` verso suite dedicate, mantenendo i moduli di produzione leggibili e sotto la soglia strutturale.
2. **Dipendenze snelle e invariante zero-knowledge verificato a tempo di compilazione**:
   - `backend/Cargo.toml` mantiene `tacitus-protocol = { path = "../protocol", default-features = false }`, abilitando nel binario del relay la sola **verifica** delle firme composite `0x05` (`p256` + `ml-dsa` verify-only) ed escludendo a tempo di compilazione `ml-kem`, `client-crypto`, `wasm` e `images`.
   - Aggiungiamo `getrandom = "0.4"` come dipendenza diretta esplicita in `backend/Cargo.toml` per sostituire tutti gli accessi indiretti a `p256::elliptic_curve::common::getrandom::fill` in `autenticatore_identita.rs`, `media_token.rs`, `websocket/connessione.rs` e `websocket/media.rs` (mantenendo vietate `rand` e `zeroize` come dipendenze dirette del backend).
3. **Limiti calibrati `64 / 96 / 128 KiB` e chunking dei payload batch**:
   - `MAX_RELAY_BODY_BYTES` sale da `48 KiB` a **`64 KiB`** (`65.536` byte) in `backend/src/domain/relay.rs` per accogliere comodamente Messaggi cifrati da `32 KiB` con header PQ ratchet o firma composita `0x05`.
   - `MAX_OFFLINE_PAYLOAD_BYTES` sale da `64 KiB` a **`96 KiB`** (`98.304` byte) in `backend/src/infrastructure/storage/sqlite/coda_offline.rs` per contenere l'intera busta JSON `FrameServer` serializzata attorno a un `CorpoCifrato` da `64 KiB`.
   - `MASSIMA_DIMENSIONE_FRAME` sale da `64 KiB` a **`128 KiB`** (`131.072` byte) in `backend/src/infrastructure/websocket/connessione.rs` e `router.rs`, proteggendo il tetto di `512 MiB` RAM anche sotto picchi di connessione.
   - `contact.reconnect.sync` limita ogni singolo frame a **`MAX_RECONNECT_RECEIPTS_PER_FRAME = 8`** ricevute (~`58 KiB`/frame), preservando il budget complessivo deduplicato di `64` contatti distinti per connessione.
   - `group.join` e il nuovo frame incrementale `group.revocations.sync` limitano le revoche per singolo frame a **`MAX_GROUP_REVOCATIONS_PER_FRAME = 16`** (~`72 KiB`/frame), mantenendo il tetto logico di `256` revoche per Gruppo senza mai generare frame multi-megabyte.
   - Tutti i controlli rigidi a `64`/`65` byte in `domain/dispositivi.rs`, `domain/gruppi.rs`, `domain/relazioni.rs`, `stato/gruppi/ciclo_vita.rs`, `storage/sqlite/hydration.rs` e `wire/` vengono sostituiti da costanti nominate esportate da `tacitus-protocol` (`HYBRID_PUBLIC_KEY_LEN`, `HYBRID_SIGNATURE_LEN`).
4. **Verifica pre-actor delle firme ML-DSA-65**:
   - La decodifica e la verifica crittografica delle firme composite `0x05` su frame di autenticazione (`auth.respond`), batch di riconnessione (`contact.reconnect.sync`), certificati/revoche di Gruppo (`group.join`, `group.revocations.sync`, `group.invite.send`, `group.member.remove`, `group.delete`), aggiornamento nickname (`identity.nickname.update`) e certificati dispositivo (`device.authorize`, `device.revoke`) vengono eseguite **nel task per-connessione WebSocket prima dell'invio del comando al `TokioRelayActor`** (usando `tokio::task::spawn_blocking` per batch > `4` firme), garantendo che il loop single-thread dell'actor esegua solo transizioni di stato e persistenza in microsecondi.
5. **Tabella SQLite effimera `pairing_prekeys` (TTL `600` s)**:
   - Estendiamo `backend/src/infrastructure/storage/sqlite/schema.rs` e il port segregato `ArchivioDispositivi` con la tabella `pairing_prekeys (tacitus_id TEXT, device_id TEXT, bundle_json TEXT, created_at INTEGER, expires_at INTEGER, PRIMARY KEY (tacitus_id, device_id))` indicizzata su `expires_at`, soggetta a tetto rigido di `8 KiB` per record, rate limit dedicato e pulizia automatica nel job periodico `purge_expired_detailed` ogni 15 minuti (TTL **`600` s** allineato a `pairing_key_bundles`).
   - Le colonne `BLOB` esistenti (`identities_meta.public_key`, `group_*_signature`, `linked_devices.*`, `device_revocations.*`) accolgono nativamente chiavi e firme composite V5 senza migrazioni DDL distruttive.
6. **Nuove Architectural Fitness Functions di backend (`Fitness 6–8`)**:
   - Codifichiamo in `backend/tests/architecture_fitness.rs` le verifiche automatiche sull'esclusione compile-time di `ml-kem`, sui limiti `64 / 96 / 128 KiB`, sull'assenza di lunghezze hardcodate a `64` byte e sul tetto di `1.200` righe di produzione per modulo Rust.

### Perché (Seconda Legge dell'Architettura Software e trade-off ponderati)

1. **Sicurezza Post-Quantistica e Privacy E2E (peso massimo)**:
   - Mantenere la verifica crittografica `ml-dsa` lato server su tutte le operazioni autorizzative preserva la difesa del relay contro spoofing, iniezione di revoche false e abusi sulla coda offline, mentre l'esclusione compile-time di `ml-kem` garantisce che il binario server non possieda alcuna primitiva di decifratura client.
   - Il tetto `MASSIMA_DIMENSIONE_FRAME = 128 KiB` combinato al chunking `8`/`16` e al rate limit per connessione neutralizza i vettori DoS di amplificazione memoria/CPU tipici della crittografia post-quantistica.
2. **Reattività e Performance Percepita**:
   - Spostare la verifica ML-DSA-65 fuori dal `TokioRelayActor` sui task WebSocket (e in `spawn_blocking` sui batch) impedisce che una riconnessione o un join di Gruppo introduca latenza p99 sui messaggi dal vivo o sulla segnalazione di chiamata degli altri utenti connessi.
   - Le letture di `pairing_prekeys` sfruttano la connessione WAL `reader` read-only senza contendere il lock di scrittura SQLite.
3. **Modularità, Manutenibilità e Testabilità**:
   - Rimuovere il nome stantio `protocol_v3` e partizionare `infrastructure/wire/` per dominio allinea finalmente l'adapter wire alla decomposizione già completata su `application/relay/stato/` e `infrastructure/storage/sqlite/`.
   - Disaccoppiare `getrandom = "0.4"` elimina un accoppiamento accidentale verso `p256` e chiarisce le dipendenze dirette del backend.

## Consequences

### Positivi

- Nessun rischio OOM sul pod K3s da `512 MiB` nonostante chiavi e firme ~30–50× più grandi rispetto a P-256.
- Zero starvation o jitter sul `TokioRelayActor` durante picchi di verifica ML-DSA-65.
- Moduli wire e relay mantenuti snelli (≤ `1.200` prod LOC), nominati senza versionamento stantio (`infrastructure/wire/`) e governati dal contratto `wire_v5_golden.json`.
- Zero migrazioni DDL distruttive sulle tabelle SQLite esistenti e gestione completamente effimera (`TTL 600 s`) dei `pairing_prekeys`.

### Negativi (trade-off accettati)

- **Multi-frame su riconnessioni estese e Gruppi con molte revoche**: un client con `64` Ricevute di riconnessione invia fino a `8` frame `contact.reconnect.sync` sequenziali anziché `1`, e un Gruppo con >`16` revoche usa `group.revocations.sync` paginato. Il piccolo aumento di round-trip è ampiamente compensato dalla protezione memoria e dalla semplicità del limite fisso a `128 KiB`.
- **Leggera crescita della CPU di handshake/autenticazione**: la verifica composita `P-256 + ML-DSA-65` consuma ~`0,3–0,5 ms` per firma su CPU x86_64/ARM64 (circa 3–5× ECDSA puro), ben gestibile grazie all'offload pre-actor e ai limiti `Ingresso` (`64` autenticazioni concorrenti, `8` per IP).
- **Aggiunta di `getrandom = "0.4"` tra le dipendenze dirette**: esplicita una dipendenza che era già compilata transitivamente via `p256`, migliorando la trasparenza del grafo dipendenze senza appesantire il binario.

## Compliance

- `backend/tests/architecture_fitness.rs`:
  - `fitness_1` – `fitness_5` esistenti (aggiornando `fitness_5` per consentire `getrandom` esplicito continuando a vietare `rand`, `zeroize` e imponendo `tacitus-protocol` `default-features = false`).
  - `fitness_6_backend_never_compiles_ml_kem_or_client_crypto`: verifica su `backend/Cargo.toml` e `protocol/Cargo.toml` che `ml-kem`, `client-crypto`, `wasm` e `images` non siano mai abilitati nel binario di produzione del relay.
  - `fitness_7_wire_v5_pq_limits_and_no_hardcoded_p256_lengths`: impone `MAX_RELAY_BODY_BYTES >= 65_536`, `MAX_OFFLINE_PAYLOAD_BYTES >= 98_304`, `MASSIMA_DIMENSIONE_FRAME <= 131_072`, `MAX_RECONNECT_RECEIPTS_PER_FRAME == 8`, `MAX_GROUP_REVOCATIONS_PER_FRAME == 16` e zero controlli hardcodati `len() == 64` / `!= 64` nei moduli di dominio e `infrastructure/wire/`.
  - `fitness_8_production_module_size_ceiling`: verifica che ogni file `.rs` di produzione (esclusa la sezione `#[cfg(test)]`) in `backend/src/` e `protocol/src/` resti entro `1.200` righe.
- `backend/tests/wire_contract.rs`: valida esaustivamente `protocol/contracts/wire_v5_golden.json` (`"version": 5`, nuovi frame `device.pairing.publish`/`fetch` e `group.revocations.sync`, limiti PQ e codici errore).
- `backend/src/infrastructure/storage/sqlite/tests.rs`: estende `fitness_hot_queries_use_indexes_without_full_table_scans` (`EXPLAIN QUERY PLAN`) alla tabella `pairing_prekeys` e verifica il purge TTL `600 s` con `OrologioFisso`.
- `backend/tests/relay_actor.rs` e test WebSocket V5: verificano che batch concorrenti di firme ML-DSA-65 non blocchino l'instradamento di altre sessioni attive.

## Notes

- **Data**: `2026-12-17`
- **Issue correlata**: GitHub Issue `#30`
- **File e ADR correlati**:
  - `backend/Cargo.toml`
  - `backend/src/infrastructure/wire/` (ex `backend/src/infrastructure/protocol_v3/`)
  - `backend/src/infrastructure/websocket/connessione.rs` e `router.rs`
  - `backend/src/infrastructure/storage/sqlite/schema.rs` e `coda_offline.rs`
  - `backend/tests/architecture_fitness.rs` e `backend/tests/wire_contract.rs`
  - `backend/docs/adr/0001-sqlite-wal-reader-writer-and-segregated-ports.md`
  - `docs/adr/0004-post-quantum-hybrid-cryptography-and-wire-v5.md`
