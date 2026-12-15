# Messaggistica privata

Tacitus consente alle Identità approvate reciprocamente online di stabilire una Relazione, scambiare Messaggi cifrati 1-a-1 (dal vivo o tramite coda cifrata temporanea offline), ripristinare Contatti tramite Ricevuta di riconnessione e partecipare a Gruppi E2EE asincroni tramite instradamento opaco e notifiche Web Push generiche senza affidare chiavi o testi in chiaro al server.

## Language

**Identità**:
Il nickname di creazione immutabile (`identity_nickname`, usato in `IdentityDocument` per derivare il Tacitus ID e verificare Ricevute di riconnessione e certificati di Gruppo), il nickname visualizzato mutabile (`nickname`, aggiornabile via `identity.nickname.update` firmato ECDSA P-256 con `updated_at` monotono) e la chiave pubblica legati in memoria dal relay e persistiti nei metadati minimi pubblici `identities_meta` in SQLite.
_Avoid_: Account, profilo

**Tacitus ID**:
L'identificatore pubblico corto derivato in modo immutabile da `IdentityDocument(identity_nickname, public_key)`, usato dal backend esclusivamente come locator di instradamento e coda temporanea. Non è una credenziale di autorizzazione.
_Avoid_: Fingerprint, username, account ID

**Sessione e Dispositivo (`DeviceId`)**:
La connessione autenticata corrente di un dispositivo specifico `(tacitus_id, device_id)`. Ogni Identità può mantenere `1..=5` sessioni dispositivo simmetriche ed eguali contemporaneamente (senza alcuna gerarchia primario/secondario): tutti i dispositivi autenticati hanno pieni permessi su contatti, gruppi, routing mirato per `to_device_id`, `device.authorize`/`device.revoke`, `device.sync.send` e `identity.nickname.update`. Una nuova Sessione sostituisce (`SessioneSostituita`) solo la precedente connessione con lo stesso `(tacitus_id, device_id)`. La presenza aggregata verso i Contatti resta `online: true` finché almeno un dispositivo è connesso (`devices: Vec<DeviceId>`); il grace period di 30s per `1.4.0` parte solo allo scollegamento dell'ultimo dispositivo.
_Avoid_: Identità, account, dispositivo primario/secondario

**Intento di contatto**:
La volontà unilaterale e temporanea di stabilire una Relazione con un Contatto.
_Avoid_: Richiesta di amicizia, invito

**Relazione**:
Il consenso reciproco tra due Identità stabilito online. Per i peer `offline_delivery` (`offline_capable = 1`), la Relazione è persistita in SQLite (`verified_relationships`) e sopravvive a disconnessioni oltre 30 secondi e riavvii del server; per i peer `1.4.0` (`offline_capable = 0`), la disconnessione conserva la Relazione per 30 secondi prima di tornare all'Intento unilaterale.
_Avoid_: Amicizia, connessione

**Blocco**:
La decisione unilaterale persistita sia sul dispositivo sia in `SqliteStore` (`blocks`) di impedire Intenti, Relazioni, accodamenti offline, notifiche push, inviti ai Gruppi e Messaggi cifrati con un’altra Identità.
_Avoid_: Ban, blacklist

**Messaggio cifrato**:
Il ciphertext end-to-end opaco che il backend instrada dal vivo o custodisce temporaneamente nella `offline_queue` senza poterlo decifrare.
_Avoid_: Messaggio in chiaro, contenuto

**Ricevuta di riconnessione**:
La firma ECDSA P-256 presentata da una Sessione in fase di sincronizzazione per attestare il consenso pregresso di un’altra Identità; il relay la verifica contro il documento pubblico dell’Identità firmataria in un budget dedicato (fino a 64 voci) separato dal limite di 5 Intenti di contatto manuali.
_Avoid_: Token di sessione, credenziale permanente

**Richiesta di contatto (`contact.request` / `contact_requests`)**:
La richiesta unilaterale e asincrona di stabilire una Relazione con un'altra Identità (funziona anche con destinatario offline, persistita in SQLite `contact_requests` con TTL di 7 giorni). Protetta da Proof-of-Work SHA-256 (`16` bit, legato a `(from_id, to_id)`), rate limit scorrevole per mittente (`10` richieste / `10` minuti, codice errore `rate_limited`), limite di `5` richieste uscenti pendenti (condiviso con gli Intenti legacy) e limite di `10` richieste entranti pendenti per destinatario (`contact_unavailable`). Chi riceve la richiesta può rispondere `accept`, `decline` o `block`; due richieste reciproche si associano automaticamente.
_Avoid_: Richiesta di amicizia pubblica, ricerca utenti per nickname

**Archivio SQLite (`SqliteStore`)**:
Lo store locale configurato da `DATABASE_PATH` (`:memory:` se omesso, `/var/lib/tacitus/tacitus.db` su PVC K3s in produzione) che conserva esclusivamente metadati pubblici minimi (`identities_meta` incluse `identity_nickname`, `nickname_updated_at` e `public_key`), `blocks`, `verified_relationships`, `contact_requests` (TTL 7 giorni), stato verificato dei Gruppi, `linked_devices`, `device_revocations`, `pairing_key_bundles` opachi (TTL 10 minuti, cancellati al consumo), `push_subscriptions`, la `offline_queue` cifrata con TTL di 7 giorni e i `voice_blobs` cifrati opachi con TTL di 7 giorni. Non contiene mai chiavi private o messaggi in chiaro.
_Avoid_: Database messaggi, archivio cronologie utente

**Coda offline (`offline_queue` / `queue.drained`)**:
La coda cifrata temporanea per destinatario offline abilitato a `offline_delivery`: TTL `7 giorni` (`604.800` s), massimo `200` messaggi (`kind = 'message'`, errore `offline_queue_full`) più riserva separata fino a `64` frame di controllo (`kind = 'control'`), con colonna opzionale `target_device_id` per isolare l'instradamento 1-a-1/pairwise per dispositivo senza corrompere i Double Ratchet. Alla riconnessione di `(tacitus_id, device_id)`, vengono drenate solo le righe con `target_device_id = device_id OR target_device_id IS NULL` in ordine FIFO con cancellazione write-before-delete prima di `queue.drained`.
_Avoid_: Backup server-side, casella di posta permanente

**Worker Web Push**:
Il task asincrono separato dal `RelayActor` che cifra payload generici zero-PII (`{"v":1,"event":"new_message"}`) con RFC 8291 (`aes128gcm`), firma JWT VAPID ES256, applica coalescing (`5s` per `tacitus_id`), impone controlli anti-SSRF (solo `https://`, blocco IP non globali, DNS IP pinning, `redirect::Policy::none()`, timeout `5s`) e rimuove automaticamente le subscription scadute su HTTP `404`/`410`.
_Avoid_: Servizio push in chiaro, notificatore nel loop del relay

**Gruppo**:
L'entità di Gruppo persistita nei metadati verificati (`group_rooms`, `group_members`, `group_invites`, `group_revocations`, `group_dissolutions`, conservando `creator_identity_nickname` immutabile accanto al `creator_nickname` visualizzato) per i peer `offline_delivery` (o volatile in RAM per `1.4.0`), in cui il backend verifica le firme del Creatore e instrada o accoda frame pairwise e Messaggi cifrati del Gruppo senza chiavi di decifratura né salvataggio di cronologie. Qualsiasi dispositivo autenticato dell'Identità partecipa in modo simmetrico.
_Avoid_: Canale pubblico, chat salvata in chiaro

**Group ID**:
L’identificatore a 128 bit in Crockford Base32 (`5-5-5-5-6`) che individua un Gruppo oppure il relativo tombstone firmato di scioglimento per una coppia `(Group ID, Creatore)`.
_Avoid_: Tacitus ID, account ID, nome stanza

**Creatore**:
L’Identità la cui chiave pubblica firma i certificati di appartenenza, le revoche dei Membri del Gruppo e il certificato di scioglimento del Gruppo; il relay verifica crittograficamente le sue firme e autorizza solo il Creatore a inviare o annullare Inviti al Gruppo, rimuovere Membri ed eliminare il Gruppo.
_Avoid_: Admin, moderatore, proprietario dell'account

**Invito al Gruppo**:
La richiesta emessa dal Creatore e corredata dal certificato firmato per un Membro del Gruppo; per `offline_delivery` è persistita fino a 7 giorni (e accodata se il destinatario è offline) finché viene accettata, rifiutata, annullata o impedita da un Blocco.
_Avoid_: Intento di contatto, richiesta di amicizia

**Membro del Gruppo**:
L’Identità ammessa in un Gruppo grazie a un certificato firmato dal Creatore la cui epoca supera eventuali revoche registrate per quel Gruppo; partecipa all’instradamento pairwise (`to_device_id` / `from_device_id`) e al fan-out dei Messaggi cifrati su tutte le altre sessioni dispositivo online nel Gruppo (inclusi eventuali dispositivi gemelli dello stesso mittente) o una volta in `offline_queue` quando nessun dispositivo del destinatario è online nel Gruppo. `group.state`, `group.member.online` e `group.member.offline` espongono `online: bool` e `device_ids` aggregati.
_Avoid_: Account di gruppo

**Sender Key**:
Il materiale crittografico simmetrico esclusivo dei client che i Membri del Gruppo si distribuiscono tramite frame pairwise opachi (`group.pairwise.send` con tipo `sender_key`, anche attraverso la coda offline) per cifrare una sola volta ogni Messaggio cifrato prima del fan-out sul relay; il backend non ha visibilità sulle chiavi né sui testi.
_Avoid_: Chiave lato server, chiave decifrata dal relay

## Note architetturali

- **Confini esagonali, porte segregate e `Orologio`**: `Relay` (`backend/src/application/relay/stato.rs`, con `stato/gruppi/` decomposto in `mod.rs`, `ciclo_vita.rs`, `inviti.rs`, `membri.rs`, `instradamento.rs`) dipende dalle 6 porte di dominio segregate (`ArchivioIdentita`, `ArchivioRelazioni`, `ArchivioGruppi`, `ArchivioDispositivi`, `CodaOffline`, `ArchivioPush`) composte in `ArchivioRelay` (`backend/src/application/ports/archivio_relay.rs`) e dal port `Orologio` (`backend/src/application/ports/orologio.rs`: `OrologioDiSistema` in produzione, `OrologioFisso` deterministico nei test TTL). I controlli sui Blocchi in RAM usano la mappa indicizzata zero-allocazione `blocchi_per_autore: HashMap<TacitusId, HashSet<TacitusId>>`. `backend/Cargo.toml` dipende da `tacitus-protocol` con `default-features = false` escludendo a tempo di compilazione tutte le primitive client-side (`client-crypto`, `images`, `wasm`).
- **`SqliteStore` dual WAL reader/writer, indici e Unit-of-Work atomiche**: modulare in `backend/src/infrastructure/storage/sqlite/` (`mod.rs`, `schema.rs`, `identita.rs`, `relazioni.rs`, `gruppi.rs`, `dispositivi.rs`, `coda_offline.rs`, `push.rs`, `hydration.rs`) su `rusqlite` (`bundled`). Su `DATABASE_PATH` separa la connessione `writer` (`PRAGMA journal_mode = WAL`, `synchronous = NORMAL`, `temp_store = MEMORY`, `busy_timeout = 5000`, `foreign_keys = ON`) da una connessione `reader` read-only dedicata (`SQLITE_OPEN_READ_ONLY | SQLITE_OPEN_NO_MUTEX`, `PRAGMA query_only = ON`), entrambe con cache prepared statements a 64 voci (`:memory:` condivide un solo handle). Mantiene `cached_offline_queue_depth` (`AtomicUsize`), accodamento batch transazionale `accoda_eventi_offline_batch`, indici secondari verificati con `EXPLAIN QUERY PLAN` (`idx_offline_queue_recipient_device`, `idx_offline_queue_recipient_sender`, `idx_offline_queue_recipient_group`, `idx_offline_queue_recipient_expires`, `idx_verified_relationships_id_b`, `idx_group_members_tacitus_id`, `idx_group_invites_creator_id`), migrazione idempotente (incluso backfill `sender_id`/`group_id` su `offline_queue`) e transazioni atomiche Unit-of-Work (`persisti_registrazione_identita`, `salva_dispositivo_con_pairing_bundle`) con rollback coerente tra RAM e SQLite. `tokio_relay_actor.rs` scarica l'I/O sincrono SQLite tramite `esegui_con_offload_io` (`tokio::task::block_in_place` su runtime multi-thread) per non bloccare i task WebSocket Axum. Un task periodico ogni 15 minuti (`purge_expired_detailed`) elimina righe scadute, `pairing_key_bundles` (TTL `600` s), `block_tombstones` scaduti e Gruppi vuoti.
- **Contratto wire V4 spec-driven e drenaggio write-before-delete**: i 38 frame client (`TIPI_FRAME_CLIENT_WIRE`), i 58 frame server (`TIPI_FRAME_SERVER_WIRE`), i 15 codici errore (`CodiceErrore::TUTTI`) e i limiti/codici chiusura WebSocket di `backend/src/infrastructure/protocol_v3/` sono verificati contro `protocol/contracts/wire_v4_golden.json` (`backend/tests/wire_contract.rs`). Alla connessione WebSocket di `(tacitus_id, device_id)`, `connessione.rs` invia in ordine `auth.ready` (con `nickname`, `identity_nickname`, `device_id`, `key_bundle` opzionale una-tantum, `vapid_public_key` opzionale, `media_token` e `ice_servers`), gli snapshot `contact.matched` (con `devices` online), le voci FIFO di `offline_queue` filtrate per dispositivo (`target_device_id = device_id OR target_device_id IS NULL`), gli inviti di gruppo deduplicati e infine `queue.drained` (con `CAPACITA_MAILBOX_SESSIONE = 512`). Ogni voce accodata viene rimossa da SQLite solo dopo l'effettiva scrittura su socket (`conferma_consegne_coda`). Per ciascuna connessione, `contact.reconnect.sync` deduplica i `TacitusId` già sincronizzati in `HashSet<TacitusId>` fino al tetto di 64 contatti distinti.
- **Messaggi vocali cifrati (`voice_blobs`) e segnalazione chiamate WebRTC (`call.*` / `group.call.*`)**: gli endpoint HTTP `/api/v4/media/voice` e `/ws/media/voice` (`backend/src/infrastructure/websocket/media.rs`) archiviano e restituiscono blob vocali cifrati E2EE opachi (max `2 MiB`, TTL `7 giorni`) autenticati tramite Bearer `media_token` HMAC con rate limit scorrevole per `TacitusId` (`20` upload/min e `120` download/min, `429 Too Many Requests` con `Retry-After: 60`, mappe bounded a `4.096` identità). Il relay instrada esclusivamente online-only la segnalazione cifrata per chiamate 1-a-1 (`call.invite`, `call.accept`, `call.ice`, `call.hangup`, `call.media_state` con fan-out multi-dispositivo e `answered_elsewhere`) e chiamate di Gruppo fino a `8` partecipanti (`group.call.join`, `group.call.leave`, `group.call.signal`), fornendo in `auth.ready` gli `ice_servers` STUN e credenziali TURN temporanee RFC 5389.
- **Aggiornamento nickname firmato (`identity.nickname.update`)**: valida la firma ECDSA P-256 (`tacitus/nickname/v1`) contro `documento_pubblico` e l'ordine monotono (`updated_at > current_nickname_updated_at`), aggiorna `identities_meta`, `contact_requests.from_nickname`, `group_members.nickname` e `group_invites.creator_nickname` lasciando invariati `identity_nickname` e `creator_identity_nickname`, e notifica in tempo reale tutti i dispositivi gemelli (`identity.nickname.updated`), i contatti e richiedenti (`contact.nickname.updated`) e i co-membri di Gruppo (`group.member.nickname.updated`).
- **Web Push Worker e anti-SSRF**: `main.rs` avvia il worker asincrono solo quando `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` e `VAPID_SUBJECT` sono configurati (`Configurazione.vapid`). Il worker (`backend/src/infrastructure/push/worker.rs`) dipende dal solo port `ArchivioPush` (letture non bloccanti su connessione WAL `reader`) e utilizza un client condiviso `ReqwestPushTransport` con `AntiSsrfDnsResolver` (validazione endpoint HTTPS e indirizzi IP globalmente instradabili con DNS IP pinning, `redirect::Policy::none()`, timeout `5s`, semaforo `MAX_CONCURRENT_PUSHES = 32`). `RelayActor` notifica il worker tramite coda bounded `mpsc::try_send` (`512`) senza mai bloccare il loop di instradamento; il worker applica coalescing di `5s` per `tacitus_id`, cifra il segnale generico con RFC 8291 (`aes128gcm`), firma JWT VAPID ES256 e rimuove subscription su HTTP `404`/`410`.
- **Metriche aggregate zero-PII**: `:9090/metrics` esporta anche `tacitus_offline_queue_depth`, `tacitus_offline_queue_total`, `tacitus_web_push_subscriptions` e `tacitus_web_push_total` (oltre a `tacitus_relay_errors_total{code="offline_queue_full"}`).
