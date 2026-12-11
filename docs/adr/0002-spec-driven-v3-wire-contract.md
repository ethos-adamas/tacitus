# ADR-0002: Contratto wire V3 spec-driven con fixture golden condivisa

## Status

Accepted (2026-12-11)

## Context

Tacitus è composto da due Architecture Quanta indipendenti — il relay Rust (`backend/`, `tacitus-backend`) e la PWA TypeScript/WASM (`frontend/`, `tacitus-frontend`) — collegati via WebSocket tramite il protocollo wire V3 (`"v": 3`). Mentre la verifica delle firme e i formati identificativi condividono codice Rust attraverso il crate `protocol/` (`tacitus-protocol`), il marshalling e la validazione dei frame JSON WebSocket vivono in due linguaggi distinti: `backend/src/infrastructure/protocol_v3/` (Rust) e `frontend/src/infrastructure/relay/` (`relayFrame.ts`, `relayConnection.ts`, TypeScript).

Con la crescita del protocollo fino a **30 tipi di frame client**, **48 tipi di frame server**, **15 codici errore** e **12 limiti/codici di chiusura WebSocket condivisi** (tra cui `maxMessageLength = 4000`, `maxReconnectReceipts = 64`, `maxBlocksPerIdentity = 1024`, limiti dei Gruppi e chiusura `4001` / `"device revoked"`), la mancanza di un contratto eseguibile unico creava una forte **Connascence of Meaning e di Convention** cross-quantum. Qualsiasi disallineamento silenzioso tra un campo opzionale serializzato dal backend e il parser TypeScript, o tra un nuovo codice errore e la relativa etichetta UI, rischiava di emergere solo a runtime (Fallacia #9 dei sistemi distribuiti: *il versioning è facile*).

Parallelamente, `backend/Cargo.toml` importava `tacitus-protocol` senza isolare le funzionalità esclusivamente client-side (Double Ratchet `PeerSession`, `GroupSenderKey`, `GroupReceiverKey`, codifica WebP e binding `wasm-bindgen`), trascinando dipendenze crittografiche client nel binario del relay.

Le alternative valutate sono state:

1. **Generazione automatica di codice** (es. `ts-rs`, `specta` o Protobuf/CBOR): accoppia la forma dei tipi interni di dominio Rust ai DTO TypeScript oppure introduce un codec binario aggiuntivo e passi di codegen fragili nella build multi-linguaggio.
2. **Documentazione Markdown manuale** del protocollo V3: soggetta a *drift* silenzioso perché non eseguita in CI.
3. **Contratto golden JSON declarativo spec-driven (`protocol/contracts/wire_v3_golden.json`)** validato bidirezionalmente in CI da test esaustivi in Rust e TypeScript, combinato con **Cargo feature gate** in `protocol/Cargo.toml` (`default = ["wasm", "client-crypto", "images"]`, disabilitate sul backend tramite `default-features = false`).

## Decision

Adottiamo `protocol/contracts/wire_v3_golden.json` come **unica fonte di verità spec-driven** per il contratto wire V3 tra backend e frontend, e imponiamo la sua verifica automatica ed esaustiva in CI su entrambi i lati:

- Lato backend, `backend/tests/wire_contract.rs` carica il contratto golden con `#[serde(deny_unknown_fields)]` e verifica che tutti i limiti condivisi coincidano con le costanti Rust, che tutti i 15 codici errore coprano esaustivamente `CodiceErrore::TUTTI`, che tutti i 30 frame client coprano `TIPI_FRAME_CLIENT_WIRE` e superino `parse_frame_client`, e che tutti i 48 `FrameServer` (`TIPI_FRAME_SERVER_WIRE`, incluso `FrameServer::da_evento_con_vapid`) serializzino esattamente i JSON golden.
- Lato frontend, `frontend/src/infrastructure/relay/__test__/wireContract.test.ts` carica la medesima fixture `protocol/contracts/wire_v3_golden.json` e verifica che `relayFrame.ts`, `RELAY_ERROR_LABELS`, i costruttori di frame client e le costanti di dominio del frontend corrispondano integralmente al contratto.
- Nel crate `protocol/` (`protocol/Cargo.toml`, decomposto nei moduli coesi `codec.rs`, `identity.rs`, `devices.rs`, `groups.rs`, `ratchet.rs`, `images.rs`, `wasm.rs`), isoliamo le primitive client-side dietro le feature opzionali `client-crypto`, `images` e `wasm`; il backend dipende da `tacitus-protocol` con `default-features = false` (abilitando `client-crypto` solo nelle `dev-dependencies` per i test d'integrazione).

### Perché (Seconda Legge dell'Architettura Software e trade-off ponderati)

1. **Sicurezza e Privacy E2E (peso massimo)**:
   - L'imposizione di `deny_unknown_fields`, del controllo rigoroso su `"v": 3` e della corrispondenza esatta dei codici di errore e chiusura WebSocket (`WS_CLOSE_DEVICE_REVOKED_CODE = 4001`, `"device revoked"`) elimina classi di bug in cui revoche dispositivo, limiti anti-abuso sui Blocchi o errori di coda offline verrebbero interpretati in modo incoerente dal client.
   - I Cargo feature gate in `protocol/Cargo.toml` applicano a tempo di compilazione l'invariante zero-knowledge del relay: il binario `tacitus-backend` non compila nemmeno Double Ratchet (`PeerSession`), `GroupSenderKey`, `GroupReceiverKey` o `image-webp`.
2. **Reattività e Performance Percepita**:
   - Mantenere JSON V3 senza runtime Protobuf/codegen aggiuntivi tiene snello il bundle PWA e preserva ispezionabilità diretta in debug, mentre il backend usa `Arc<str>` sui corpi cifrati opachi (`FrameServer::MessaggioRicevuto`, `FrameServer::MessaggioGruppoRicevuto`, `FrameServer::HandshakeRicevuto`, `FrameServer::PayloadPairwiseGruppoRicevuto`, `FrameServer::SyncDispositivoRicevuto`) per eseguire il fan-out verso più Dispositivi collegati e Membri del Gruppo senza copie superflue.
   - L'esclusione delle feature client dal backend riduce il grafo di dipendenze e il footprint del binario di produzione.
3. **Manutenibilità e Testabilità**:
   - La fixture golden converte una *Connascence of Meaning* nascosta tra Rust e TypeScript in un contratto verificabile in millisecondi a ogni esecuzione dei test.
   - L'esaustività basata su insiemi (`TIPI_FRAME_CLIENT_WIRE`, `TIPI_FRAME_SERVER_WIRE`, `CodiceErrore::TUTTI`) rende impossibile aggiungere o rinominare un frame o un codice di errore su un lato dimenticando l'altro.
   - Mantenere i modelli di dominio interni disaccoppiati dagli adapter wire (`backend/src/infrastructure/protocol_v3/` e `frontend/src/infrastructure/relay/`) consente evoluzioni interne libere senza rompere il contratto esterno.

## Consequences

### Positivi

- Rilevamento immediato in CI di qualsiasi drift su nomi di campo, tipi JSON, limiti numerici, codici errore e codici chiusura WebSocket tra Rust e TypeScript.
- Garanzia a tempo di compilazione che il relay non includa codice crittografico client-side (`client-crypto`, `wasm`, `images`).
- Zero dipendenza da tool esterni di codegen o schema compiler; la fixture `protocol/contracts/wire_v3_golden.json` funge al contempo da specifica leggibile e da suite di regressione.
- Confine netto tra dominio interno e rappresentazione wire su entrambi gli Architecture Quanta.

### Negativi (trade-off accettati)

- **Attrito intenzionale all'evoluzione del protocollo**: ogni modifica a un frame V3 o a un limite condiviso richiede l'aggiornamento coordinato di `protocol/contracts/wire_v3_golden.json` e di entrambi gli adapter Rust e TypeScript. Questo attrito è voluto per proteggere la compatibilità wire.
- **Copertura combinatoria non esaustiva dei campi opzionali**: ogni voce golden rappresenta un campione canonico per tipo di frame; le varianti con campi facoltativi omessi o combinazioni limite restano affidate ai test dedicati (`backend/tests/protocol_v3.rs`, `frontend/src/infrastructure/relay/__test__/relayFrame.test.ts`).
- **Overhead testuale di JSON rispetto a formati binari**: accettabile perché i Messaggi cifrati sono già stringhe opache base64url e la segnalazione JSON ha dimensioni ridotte rispetto ai flussi media.

## Compliance

- `backend/tests/wire_contract.rs`: valida `protocol/contracts/wire_v3_golden.json` contro tutte le costanti condivise (`MAX_TEXT_CHARACTERS`, `MASSIMO_INTENTI_RICONNESSIONE`, `MASSIMO_BLOCCHI_PER_IDENTITA`, limiti Gruppi, `WS_CLOSE_DEVICE_REVOKED_CODE`, `WS_CLOSE_DEVICE_REVOKED_REASON`, `WS_CLOSE_SESSION_REPLACED_REASON`), i 15 `CodiceErrore::TUTTI`, i 30 frame client (`TIPI_FRAME_CLIENT_WIRE`) e i 48 frame server (`TIPI_FRAME_SERVER_WIRE`).
- `frontend/src/infrastructure/relay/__test__/wireContract.test.ts`: verifica simmetricamente in TypeScript tutti i 48 `serverFrames` tramite `parseRelayFrame` (`relayFrame.ts`), la copertura 1-a-1 di tutti i 15 `errorCodes` in `RELAY_ERROR_LABELS`, tutti i 12 `limits` (inclusi codice/motivi chiusura WebSocket `4001` / `"device revoked"` / `"session replaced"` in `relayConnection.ts`) e l'emissione esatta di tutti e soli i 30 tipi `clientFrames` da `relayConnection.ts`.
- `backend/tests/architecture_fitness.rs`: `fitness_5_backend_dependency_graph_stays_lean` impone `tacitus-protocol` con `default-features = false` in `backend/Cargo.toml` (e zero dipendenze dirette `rand`/`zeroize`), `fitness_1_backend_domain_layer_is_closed_and_infrastructure_free` vieta dipendenze infrastrutturali (`serde_json`, `axum`, `crate::infrastructure`) in `backend/src/domain/`, e `fitness_4_code_quality_and_ubiquitous_language_invariants` impedisce la reintroduzione del codec duplicato `OfflinePayloadWire`.
- `frontend/src/__test__/architectureFitness.test.ts` (`Fitness 1` e `Fitness 3`): garantiscono la purezza di `frontend/src/domain/` e l'isolamento del binding WASM `generated/tacitus_protocol` esclusivamente dietro `frontend/src/infrastructure/protocol/`.
- `backend/tests/protocol_v3.rs` e `backend/tests/websocket_v3.rs`: verifica end-to-end di autenticazione, codici di chiusura e flussi WebSocket V3.

## Notes

- **Data**: `2026-12-11`
- **Artefatti e ADR correlati**:
  - `protocol/contracts/wire_v3_golden.json`
  - `protocol/Cargo.toml` e `protocol/src/lib.rs`
  - `docs/adr/0001-pure-pwa-without-tauri.md`
  - `backend/docs/adr/0001-sqlite-wal-reader-writer-and-segregated-ports.md`
