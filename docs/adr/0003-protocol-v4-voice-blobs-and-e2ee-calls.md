# ADR-0003: Protocollo wire V4, blob vocali cifrati zero-knowledge a 7 giorni e chiamate E2E SFrame P2P Full-Mesh

## Status

Accepted (2026-12-15)

## Context

Dopo il consolidamento del contratto wire V3 (`docs/adr/0002-spec-driven-v3-wire-contract.md`), Tacitus 4.0.0 introduce tre nuove capacità fondamentali per la comunicazione quotidiana: **messaggi vocali asincroni**, **chiamate audio/video 1:1 e di gruppo** e **messaggi fissati per chat** (`maxPinnedMessagesPerChat = 25`).

Portare audio asincrono e media real-time dentro un'architettura rigorosamente zero-knowledge con due Architecture Quanta indipendenti (`tacitus-backend` in Rust e `tacitus-frontend` PWA TypeScript/WASM) solleva quattro vincoli strutturali:

1. **Limite dei frame WebSocket testuali**: i messaggi E2E nel relay viaggiano come buste JSON compatte (testo limitato a `4_000` caratteri) ottimizzate per bassa latenza e coda offline leggera. Includere audio binario codificato in base64 nei frame WebSocket saturerebbe memoria, coda offline SQLite e banda di segnalazione.
2. **Assenza di un media server (SFU) fiduciario**: introdurre un SFU tradizionale richiede infrastruttura media dedicata e, senza cifratura per-frame sopra il trasporto, espone il flusso media decifrato al server intermedio.
3. **Attraversamento NAT/firewall eterogenei**: in reti domestiche o aziendali con NAT simmetrico le connessioni WebRTC dirette falliscono senza un relay TURN, ma qualsiasi relay esterno non deve poter ispezionare né i media né le chiavi di sessione.
4. **Coerenza cross-language della segnalazione e della crittografia media**: nuovi frame WebSocket di chiamata (`call.*`, `group.call.*`), nuovi limiti condivisi e una nuova primitiva crittografica per-frame devono rimanere allineati al bit tra Rust (`tacitus-protocol`, `tacitus-backend`) e TypeScript (`tacitus-frontend`), senza mai esporre dipendenze crittografiche client nel binario del relay.

Le alternative valutate sono state:

1. **Audio vocale inline nei frame WebSocket V3** (chunk base64 nel canale messaggi): elimina l'endpoint HTTP blob ma moltiplica la dimensione dei frame JSON, frammenta la coda offline e compromette la reattività della chat testuale.
2. **Chiamate di gruppo tramite SFU centrale** (es. LiveKit / mediasoup) **con solo DTLS-SRTP**: scala oltre gli 8 partecipanti ma aggiunge un terzo Architecture Quantum stateful da operare, aumenta il costo di hosting self-hosted e sposta la fiducia sull'SFU.
3. **Protocollo wire V4 spec-driven + blob vocali cifrati HTTP con TTL di 7 giorni + chiamate P2P Full-Mesh con Signal-style SFrame sopra DTLS-SRTP + `coturn` opzionale**: mantiene l'architettura a due quanta, conserva il relay 100% zero-knowledge e protegge i media end-to-end anche attraverso relay TURN esterni.

## Decision

Adottiamo il **Protocollo wire V4** (`"v": 4`, `protocol/contracts/wire_v4_golden.json`) insieme a quattro scelte coordinate:

1. **Contratto wire V4 spec-driven (`protocol/contracts/wire_v4_golden.json`)**:
   - Tutte le buste WebSocket avanzano da `"v": 3` a `"v": 4` (`"version": 4`), mantenendo invariati i **15 `errorCodes`**.
   - I `limits` condivisi salgono da 12 a **16**: aggiungiamo `maxVoiceBlobBytes = 2_097_152` (2 MiB), `voiceBlobTtlSecs = 604_800` (7 giorni), `maxGroupCallParticipants = 8` e `maxPinnedMessagesPerChat = 25`.
   - `auth.ready` include i campi opzionali `media_token` (token di autorizzazione breve per l'upload/download dei blob vocali cifrati) e `ice_servers` (configurazione STUN/TURN opzionale).
   - Il contratto passa da 30 a **38 `clientFrames`** (+8: `call.invite`, `call.accept`, `call.ice`, `call.hangup`, `call.media_state`, `group.call.join`, `group.call.leave`, `group.call.signal`) e da 48 a **58 `serverFrames`** (+10: `call.sent`, `call.invited`, `call.accepted`, `call.ice`, `call.ended`, `call.media_state`, `group.call.state`, `group.call.participant_joined`, `group.call.participant_left`, `group.call.signal`).
   - Ogni campo `body` della segnalazione di chiamata (`SDP offer/answer`, `ICE candidate`, `media_state`, `group.call.signal`) trasporta esclusivamente ciphertext E2E prodotto dai canali cifrati tra peer: il relay instrada senza mai leggere descrizioni media, impronte DTLS o chiavi SFrame.

2. **Storage blob vocali cifrati zero-knowledge con TTL di 7 giorni**:
   - Il client cifra l'audio localmente prima dell'upload e invia nel messaggio E2E ordinario il puntatore opaco, la chiave simmetrica dedicata e l'hash di integrità.
   - Il backend archivia esclusivamente il blob cifrato fino a `2_097_152` byte autenticando l'accesso con `media_token`, ed elimina automaticamente i blob scaduti oltre `604_800` secondi (7 giorni).

3. **Chiamate E2E P2P Full-Mesh (fino a 8 partecipanti) con Signal-style SFrame + DTLS-SRTP**:
   - Ogni frame audio/video codificato viene cifrato end-to-end sopra DTLS-SRTP tramite **SFrame AES-128-GCM** (`protocol/src/sframe.rs`, specchiato in TypeScript su Web Crypto / WebRTC Encoded Transform):
     - Derivazione chiave (16 B) e `base_iv` (12 B) via HKDF-SHA256 (`salt = "tacitus-sframe-v4"`, `info = "aes-128-gcm-key"` / `"aes-128-gcm-iv"`).
     - Ratchet d'epoca unidirezionale via HKDF-SHA256 (`salt = "tacitus-sframe-ratchet-v4"`, `info = "next-epoch"`, 32 B), con avanzamento `key_id = (key_id + 1) & 0x07` e reset del contatore a `0` a ogni rotazione (es. ingresso/uscita di un partecipante).
     - Formato wire compatto `aad || AES-128-GCM(key, nonce, plaintext, aad)` dove `header_byte = (key_id & 0x07) << 5 | ((ctr_len - 1) & 0x07) << 2` (bit `1..0 = 0`), `aad = [header_byte, ...minimal_be(counter)]` (`0` codificato in 1 byte `[0x00]`) e `nonce = base_iv XOR zero_padded_12B_be(counter)`.
     - Finestra anti-replay scorrevole di **128 frame** per `key_id` aggiornata solo dopo verifica del tag GCM, ritenzione di grazia del `key_id` precedente in `SFrameReceiver` per i pacchetti in volo durante la rotazione e zeroizzazione automatica del materiale chiave su `Drop`.
   - `protocol/src/sframe.rs` e la dipendenza `aes-gcm` in `protocol/Cargo.toml` restano confinati dietro `#[cfg(feature = "client-crypto")]`, garantendo che `tacitus-backend` (`default-features = false`) non compili codice crittografico media client-side.

4. **NAT traversal opzionale con `coturn`**:
   - La configurazione STUN/TURN viene fornita dal relay in `auth.ready.ice_servers` solo se abilitata dal gestore dell'istanza; in assenza di `coturn`, le chiamate operano direttamente via ICE/STUN senza dipendenze infrastrutturali aggiuntive.
   - Anche quando il traffico attraversa un server `coturn` di terze parti o self-hosted, i pacchetti restano protetti dal doppio strato DTLS-SRTP + SFrame.

### Perché (Seconda Legge dell'Architettura Software e trade-off ponderati)

1. **Sicurezza e Privacy E2E (peso massimo)**:
   - SFrame disaccoppia la riservatezza media dal trasporto WebRTC/TURN: anche un relay `coturn` compromesso o un'eventuale evoluzione futura verso un forwarder media non può decifrare audio o video.
   - La rotazione d'epoca con HKDF forward ratchet e la finestra anti-replay autenticata di 128 frame impediscono replay, iniezione di header manipolati e decifratura retroattiva/futura al cambio partecipanti.
   - I blob vocali cifrati con TTL di 7 giorni minimizzano la persistenza dei dati sul relay e mantengono l'invariante zero-knowledge del backend; i Cargo feature gate impediscono a tempo di compilazione l'inclusione di `sframe` nel binario server.
2. **Reattività e Performance Percepita**:
   - Separare i blob vocali dal flusso WebSocket evita il blocco head-of-line sulla segnalazione e sui messaggi di testo, mantenendo l'apertura chat istantanea.
   - AES-128-GCM con header compatto (2–9 byte) e accelerazione hardware Web Crypto (`crypto.subtle`) aggiunge overhead trascurabile su frame Opus (20 ms) e video (30 fps), mentre il P2P Full-Mesh elimina un hop di latenza centrale per le chiamate fino a 8 dispositivi.
3. **Manutenibilità e Testabilità**:
   - Estendere la fixture golden unica (`protocol/contracts/wire_v4_golden.json`) mantiene il controllo esaustivo in CI su tutti i 38 frame client, 58 frame server, 15 codici errore e 16 limiti condivisi.
   - Un vettore di test deterministico condiviso (Known-Answer Test) in `protocol/src/sframe.rs` garantisce interoperabilità bit-a-bit tra implementazione Rust e codec Web Crypto TypeScript senza duplicare specifiche ambigue.

## Consequences

### Positivi

- Continuità dell'architettura a due Architecture Quanta (`backend` + `frontend`) senza introdurre un SFU obbligatorio.
- Protezione end-to-end dei media audio/video resistente anche a server STUN/TURN non fidati, con anti-replay per-epoca e rotazione chiavi senza interruzioni grazie al grace slot del `key_id` precedente.
- Storage vocale bounded per dimensione (2 MiB) e durata (7 giorni), totalmente opaco per il relay e disaccoppiato dalla coda WebSocket.
- Verifica deterministica cross-language sia sul contratto JSON V4 sia sui frame binari SFrame.

### Negativi (trade-off accettati)

- **Limite di banda upload del P2P Full-Mesh**: con `N` partecipanti ogni dispositivo invia `N - 1` flussi codificati; oltre 8 partecipanti la banda upstream degrada rapidamente. Il tetto rigido `maxGroupCallParticipants = 8` nel contratto V4 contiene il costo computazionale e di rete entro i limiti pratici di browser desktop e mobile.
- **Scadenza dei blob vocali dopo 7 giorni**: un dispositivo rimasto offline oltre `voiceBlobTtlSecs = 604_800` non può più scaricare dal relay il blob vocale originale (resta comunque sincronizzabile P2P tra dispositivi propri già in possesso del messaggio).
- **Dipendenza da WebRTC Encoded Transform per SFrame**: i browser privi di `RTCRtpScriptTransform` / `createEncodedStreams` non possono applicare il livello SFrame aggiuntivo; il client deve rilevare esplicitamente il supporto e gestire in modo trasparente la policy di sicurezza prima di avviare la chiamata.
- **Rottura intenzionale di versione wire (`v: 3` → `v: 4`)**: client e relay devono aggiornarsi in modo coordinato al rilascio 4.0.0, gestito dal controllo versione in-app (`UpdateRequiredDialog`).

## Compliance

- `protocol/src/sframe.rs` (`cargo test --manifest-path protocol/Cargo.toml --all-features`): verifica round-trip multi-ampiezza contatore, rigetto header/ciphertext/tag alterati senza inquinare la finestra anti-replay, finestra scorrevole a 128 frame, rotazione `key_id` mod 8 con grazia sul `key_id` precedente, overflow del contatore e vettori golden deterministici bit-a-bit compatibili con Web Crypto.
- `cargo check --manifest-path protocol/Cargo.toml --no-default-features` e `backend/tests/architecture_fitness.rs` (`fitness_5_backend_dependency_graph_stays_lean`): garantiscono che `sframe` e `aes-gcm` di `tacitus-protocol` non vengano mai compilati nel binario `tacitus-backend`.
- `protocol/contracts/wire_v4_golden.json`, `backend/tests/wire_contract.rs` e `frontend/src/infrastructure/relay/__test__/wireContract.test.ts`: validano bidirezionalmente `"version": 4`, i 16 `limits`, i 15 `errorCodes`, i 38 `clientFrames` e i 58 `serverFrames`.
- Test frontend del codec SFrame (`sframeCodec.test.ts`): verificano gli stessi vettori golden deterministici prodotti da `protocol/src/sframe.rs` (`epoch_secret = [0x42; 32]`, `key_id = 1`, `counter = 0`, `plaintext = "tacitus-sframe-vector"`).

## Notes

- **Data**: `2026-12-15`
- **Vettore golden SFrame di riferimento (Rust ↔ Web Crypto)**:
  - Input: `epoch_secret = 42 * 32`, `key_id = 1`, `counter = 0`, `plaintext = "tacitus-sframe-vector"`
  - `key` (16 B): `683491eafb9ebd9beeef2c2a9ac478b6`
  - `base_iv` (12 B): `18eae1c69ec5aff5c7a5b692`
  - Frame atteso: `20003fc293b09002b6201320514faa3d4cf2f95e67bd4fc0c7c6d5e7076b6e546af9a5ac4dc986`
  - Ratchet epoch 1 (`key_id = 2`, `counter = 0`): `next_secret = 18b22d17b2fe96775747d1a097d6239eb530fbefb5be9fb4a68f5f89f820d0c0`, frame `4000abc4e34bba0ffcd702b77a47a4ab6a5a0eda35be9230156e410285537ba776ce7949eb407e`
- **Artefatti e ADR correlati**:
  - `protocol/src/sframe.rs`
  - `protocol/contracts/wire_v4_golden.json`
  - `docs/adr/0001-pure-pwa-without-tauri.md`
  - `docs/adr/0002-spec-driven-v3-wire-contract.md`
