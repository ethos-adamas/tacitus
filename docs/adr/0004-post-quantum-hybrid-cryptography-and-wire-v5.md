# ADR-0004: Crittografia Ibrida Post-Quantistica (FIPS 203/204), SFrame AES-256-GCM e Protocollo Wire V5

## Status

Accepted (2026-12-17)

## Context

Dopo il consolidamento del contratto wire V4, dei blob vocali cifrati e delle chiamate E2E SFrame (`docs/adr/0003-protocol-v4-voice-blobs-and-e2ee-calls.md`), Tacitus 4.x si affida ancora esclusivamente a primitive asimmetriche classiche su curve ellittiche — **X25519** per lo scambio chiavi e il Double Ratchet 1-a-1 (`protocol/src/ratchet.rs`), **ECDH P-256** per l'accoppiamento e la sincronizzazione dei Dispositivi collegati (`frontend/src/infrastructure/security/deviceSyncCrypto.ts`, `signedEcdhChannel.ts`), **ECDSA P-256** per l'autenticazione dell'Identità locale, le Ricevute di riconnessione, i certificati di Gruppo, i certificati dispositivo e le firme effimere Sender Key (`protocol/src/identity.rs`, `devices.rs`, `groups.rs`) — nonché a **AES-128-GCM** sul canale media SFrame (`protocol/src/sframe.rs`, `frontend/src/infrastructure/calls/sframeCodec.ts`).

Di fronte alla minaccia *Harvest-Now, Decrypt-Later* (HNDL) e alla disponibilità degli standard NIST finali **FIPS 203 (ML-KEM)** e **FIPS 204 (ML-DSA)**, l'aggiornamento di Tacitus alla crittografia resistente ai computer quantistici (Issue #30) introduce sei vincoli strutturali cross-quantum tra `protocol/`, `backend/` e `frontend/`:

1. **Custodia non esportabile delle chiavi nel browser (`Provider di Identità`)**: l'esposizione nativa di ML-KEM e ML-DSA nell'API `crypto.subtle` (WICG Modern Algorithms) è appena approdata in Chromium (Chrome 155+) ma resta sperimentale o assente su Firefox e Safari desktop/iOS. Abbandonare ECDSA P-256 a favore di una firma puramente post-quantistica in WASM farebbe perdere la custodia hardware/OS non esportabile della chiave dell'Identità locale sui browser non-Chromium e rimuoverebbe la difesa in profondità contro eventuali progressi crittoanalitici sui reticoli algebrici.
2. **Esplosione dimensionale di chiavi, firme e payload batch sul wire**: le chiavi pubbliche e le firme ML-DSA-65 (`1.952` byte / `3.309` byte) e le chiavi/ciphertext ML-KEM-768 (`1.184` byte / `1.088` byte) superano i presupposti classici codificati in 16 punti tra Rust e TypeScript (`public_key.len() as u8` in `protocol/src/identity.rs`, `len() == 64`/`65`, `MASSIMA_LUNGHEZZA_BASE64_BREVE = 128`), portano un Messaggio cifrato di Gruppo al bucket massimo di `32 KiB` a ~`48,6 KiB` (oltre `MAX_RELAY_BODY_BYTES = 48 KiB`), e farebbero esplodere `contact.reconnect.sync` (64 ricevute ≈ `465 KiB`) e `group.join` (256 revoche ≈ `1,15 MiB`) ben oltre `MASSIMA_DIMENSIONE_FRAME = 64 KiB` e il budget di RAM del pod K3s (`512 MiB`).
3. **Scansionabilità del QR code di accoppiamento Dispositivi collegati**: incorporare chiavi pubbliche ML-KEM-768 e ML-DSA-65 direttamente nell'URI `tacitus-pair://` porterebbe il QR oltre `4.300` caratteri, rendendolo praticamente illeggibile dalle fotocamere smartphone.
4. **Invariante zero-knowledge del relay e dimensione del bundle WASM**: `tacitus-backend` compila `tacitus-protocol` con `default-features = false` e non deve mai includere ML-KEM, chiavi private o logica di firma/ratchet; al contempo, `frontend/src/generated/tacitus_protocol_bg.wasm` (attualmente `528 KiB` non compresso) deve rimanere snello per preservare l'avvio istantaneo della PWA mobile.
5. **Sicurezza simmetrica post-quantistica (resistenza a Grover)**: SFrame v4 usa AES-128-GCM (~64 bit di sicurezza quantistica sotto algoritmo di Grover, inferiore alla soglia NIST di 128 bit) e App Lock usa PBKDF2-HMAC-SHA-256 a `210.000` iterazioni.
6. **Confini esterni non controllabili da Tacitus**: Web Push (RFC 8291/8292), WebAuthn/FIDO2 Passkey (COSE `-7` ES256), DTLS-SRTP nativo WebRTC e credenziali TURN effimere `coturn` (RFC 5389 HMAC-SHA1) sono governati da standard browser/infrastrutturali esterni e richiedono controlli compensativi espliciti.

Le alternative valutate sono state:

1. **Crittografia puramente Post-Quantistica (solo ML-KEM-768 + ML-DSA-65, rimuovendo X25519 e P-256)**: risparmia meno del 2% sulla dimensione dei frame (`32–65` byte), ma elimina la difesa in profondità su assunzioni crittografiche mature e rompe l'invariante `Provider di Identità` non esportabile su Firefox e Safari.
2. **Suite Ibrida NIST Livello 5 (`X25519 + ML-KEM-1024`, `ECDSA P-256 + ML-DSA-87`)**: massimizza il margine teorico CNSA 2.0, ma aumenta le firme/chiavi di un ulteriore ~38% (`ek/ct = 1.568 B`, `vk = 2.592 B`, `sig = 4.627 B`), appesantisce CPU mobile, banda di segnalazione e PVC SQLite da `1 GiB` e comprime il margine sotto il tetto di `64 KiB` per corpo cifrato.
3. **Mantenere un protocollo duale V4 + V5 retrocompatibile con fallback classico**: raddoppia la superficie di validazione e i contratti golden e introduce il rischio strutturale di attacchi di downgrade verso sessioni non resistenti ai computer quantistici.
4. **Suite Ibrida NIST Livello 3 (`X25519 + ML-KEM-768` + `ECDSA P-256 + ML-DSA-65`, suite `0x05`) + AES-256-GCM(-SIV) ovunque (incluso SFrame v5) + HKDF/HMAC-SHA-384 + accoppiamento PQ con commitment QR + rottura netta a Wire V5 (`"v": 5`)**.

## Decision

Adottiamo la **Suite Crittografica Ibrida Post-Quantistica `0x05` (NIST Livello 3)** insieme al **Protocollo Wire V5 (`"v": 5`)**, implementati in `protocol/` tramite i crate pure-Rust RustCrypto `ml-kem = "0.3.8"` e `ml-dsa = "0.1.3"` (edition 2024, `unsafe_code = "forbid"/"deny"`, unificati su `signature 3.0`, `getrandom 0.4`, `hybrid-array 0.4`, `zeroize 1.8`, pienamente compatibili con `wasm32-unknown-unknown` via `getrandom` `wasm_js`), articolati su otto pilastri coordinati:

1. **Identità locale Ibrida `0x05` e custodia del `Provider di Identità`**:
   - La chiave pubblica composita dell'Identità locale misura **`2.018` byte**: `[0x05 (suite) || p256_sec1_uncompressed (65 B) || mldsa65_vk (1.952 B)]`.
   - La firma composita misura **`3.374` byte**: `[0x05 (suite) || p256_raw_sig (64 B) || mldsa65_sig (3.309 B)]`. La verifica richiede l'esito positivo di **entrambe** le firme in AND logico (nessun downgrade).
   - `IdentityDocument` in `protocol/src/identity.rs` passa alla codifica length-prefixed a **`u16` big-endian** (`put_bytes`, eliminando il limite `u8` a 255 byte) sotto dominio `tacitus/id/v5\0`, mantenendo il **Tacitus ID** pubblico a 128 bit in Crockford Base32 (`5-5-5-5-6`) come locator di instradamento legato crittograficamente all'intero documento pubblico.
   - Lato client (`frontend/src/infrastructure/identity/identityProvider.ts`), la chiave privata **ECDSA P-256** e la **`storageKey` AES-256-GCM** restano **`CryptoKey` Web Crypto non esportabili** in IndexedDB; la componente ML-DSA-65 viene custodita esclusivamente come **seed FIPS 204 da `32` byte ($\xi$)** (invece della chiave espansa da `4.032` byte), sigillato insieme a `p256Pkcs8` con `storageKey` (AES-256-GCM, AAD `tacitus/sealed-identity-key/v5`). Alla firma, il seed viene desigillato transitoriamente nel modulo WASM (`MlDsa65::from_seed`) e azzerato immediatamente (`fill(0)` + `Zeroize`).
2. **Handshake 1-a-1 SIGMA-PQ e Double Ratchet Ibrido (`protocol/src/ratchet.rs` + `protocol/src/pqc.rs`)**:
   - L'handshake a 3 messaggi (`Offer` → `Response` → `Confirm`) combina **X25519 effimero + ML-KEM-768** (`ek = 1.184 B`, `ct = 1.088 B`) autenticato dalla firma composita `0x05`, garantendo protezione HNDL fin dal primo Messaggio cifrato.
   - Il combiner ibrido segue NIST SP 800-227 / X-Wing: `IKM = SHA-384("tacitus/hybrid-kem/v5\0" || mlkem_ss || x25519_ss || mlkem_ct || x25519_pk_I || x25519_pk_R || transcript_hash)` seguito da **`HKDF-SHA-384`**.
   - Ogni rotazione asimmetrica del Double Ratchet esegue un passo congiunto **X25519 DH + incapsulamento ML-KEM-768** verso la `next_mlkem_ek` annunciata dal peer, garantendo *Post-Compromise Security* (PCS) anche contro avversari quantistici. Le chiavi di catena usano **`HMAC-SHA-384`** / **`HKDF-SHA-384`** e la cifratura dei messaggi resta **AES-256-GCM-SIV** (256 bit, resistente a Grover).
   - `PeerSessionSnapshot` v2 serializza il **seed ML-KEM-768 da `64` byte `(d, z)`** anziché la chiave di decapsulamento espansa da `2.400` byte, mantenendo compatta la partizione cifrata `meta` in IndexedDB.
3. **Gruppi E2EE e Sender Key Ibridi (`protocol/src/groups.rs`)**:
   - La distribuzione `SenderKeyDistribution` viaggia sui canali pairwise `PeerSession` aggiornati a Hybrid X25519 + ML-KEM-768.
   - Ogni `GroupSenderKey` autentica i Messaggi cifrati di Gruppo con firma effimera composita **ECDSA P-256 + ML-DSA-65** (persistita in `GroupSenderKeySnapshot` v2 come scalare P-256 da `32` byte + seed ML-DSA-65 da `32` byte) e cifra il contenuto con **AES-256-GCM-SIV** su catena **`HMAC-SHA-384`**.
   - I certificati di appartenenza, revoca e scioglimento firmati dal Creatore usano la firma composita `0x05`, verificata sia sul relay sia sui client.
4. **SFrame V5 AES-256-GCM con vettori KAT condivisi (`protocol/src/sframe.rs`, `protocol/contracts/sframe_v5_vectors.json`)**:
   - SFrame avanza da AES-128-GCM a **AES-256-GCM** (chiave `32` byte, base IV `12` byte, derivazione `HKDF-SHA-384` con `salt = "tacitus-sframe-v5"`, `info = "aes-256-gcm-key"` / `"aes-256-gcm-iv"`, ratchet `salt = "tacitus-sframe-ratchet-v5"`), mantenendo la finestra anti-replay a 128 frame e il grace slot del `key_id` precedente.
   - I segreti d'epoca SFrame da `32` byte viaggiano esclusivamente dentro la segnalazione `call.*` / `group.call.signal` cifrata dal Double Ratchet Ibrido PQ.
   - La parità bit-a-bit tra Rust (`protocol/src/sframe.rs`) e Web Crypto TypeScript (`frontend/src/infrastructure/calls/sframeCodec.ts`) è governata dal contratto condiviso `protocol/contracts/sframe_v5_vectors.json`.
5. **Accoppiamento PQ con Commitment QR (`tacitus-pair://v3/`) e Sync Dispositivi PQ**:
   - Il nuovo dispositivo pubblica sul relay il proprio bundle pubblico effimero PQ `(device_pk_hybrid, eph_x25519_pk, eph_mlkem768_ek)` tramite i frame `device.pairing.publish` / `device.pairing.fetch` (TTL `600` s, max `8 KiB`) e genera un QR code `tacitus-pair://v3/` contenente **solo** `{ v: 3, tacitusId, deviceId, label, commitment: SHA-256(bundle) }` (~`200` caratteri, facilmente scansionabile su smartphone).
   - Il dispositivo autorizzante scarica il bundle dal relay, verifica `SHA-256(bundle) == qr.commitment` (impedendo qualsiasi MITM del relay), incapsula la chiave del `key_bundle` (che trasporta `p256Pkcs8` + seed ML-DSA-65 da `32` byte) con **Hybrid X25519 + ML-KEM-768** in WASM e firma il certificato dispositivo `0x05`.
   - Anche la sincronizzazione P2P intra-identità (`device.sync.send` in `deviceSyncCrypto.ts`) sostituisce ECDH P-256 con **Hybrid X25519 + ML-KEM-768** autenticato da firma composita `0x05`, e deriva la chiave di sincronizzazione intra-identità AES-256-GCM (`deriveAccountSyncKey`) da `p256Pkcs8 || mldsa65Seed` via `HKDF-SHA-384`.
6. **Hardening simmetrico e App Lock**:
   - Persistenza locale (`snapshotCodec.ts`, `encryptedAssetStore.ts`), blob vocali (`voiceCrypto.ts`) e blob sync (`syncBlobClient.ts`) mantengono **AES-256-GCM** (128 bit di sicurezza quantistica contro Grover); App Lock (`appLock.ts`) innalza **PBKDF2-HMAC-SHA-256** da `210.000` a **`600.000` iterazioni** (raccomandazione OWASP) a protezione della `lockKey` AES-256-GCM a 256 bit.
7. **Rottura netta a Wire V5 (`"v": 5`), limiti dimensionati e cutover pulito dell'Identità locale**:
   - Tutte le buste WebSocket avanzano a **`"v": 5`** governate dal contratto golden `protocol/contracts/wire_v5_golden.json`, senza alcun fallback a V4.
   - Limiti condivisi calibrati sul budget del pod K3s (`512 MiB` RAM): `MAX_RELAY_BODY_BYTES = 64 KiB` (`65.536` B), `MAX_OFFLINE_PAYLOAD_BYTES = 96 KiB` (`98.304` B), `MASSIMA_DIMENSIONE_FRAME = 128 KiB` (`131.072` B), chunking client-side **`MAX_RECONNECT_RECEIPTS_PER_FRAME = 8`** (fino a 64 distinti per connessione) e paginazione/tetto **`MAX_GROUP_REVOCATIONS_PER_FRAME = 16`** (`group.revocations.sync`).
   - Poiché il Tacitus ID deriva dall'hash della chiave pubblica composita `0x05`, l'aggiornamento a Tacitus 5.0.0 esegue un **cutover pulito dell'Identità locale** (guidato da `UpdateRequiredDialog`, analogo alla transizione v2→v3), evitando catene di migrazione ancorate a chiavi classiche.
8. **Separazione compile-time zero-knowledge e confini esterni non-PQ esplicitati**:
   - In `protocol/Cargo.toml`, `ml-kem` e le routine di keygen/firma `ml-dsa` restano dietro `#[cfg(feature = "client-crypto")]`; `tacitus-backend` (`default-features = false`) compila esclusivamente la **verifica** `ml-dsa` + `p256` e non include mai `ml-kem`. Le build release/WASM adottano `opt-level = "z"`, `lto = true`, `codegen-units = 1`, istanziando solo i set di parametri `MlKem768` e `MlDsa65`.
   - **Confini esterni non-PQ documentati con controlli compensativi**:
     - *Web Push RFC 8291 (`aes128gcm` / `p256dh`) & VAPID RFC 8292 (ES256)*: imposti da FCM/APNs/Mozilla; mitigati dal payload statico zero-PII `{"v":1,"event":"new_message"}`.
     - *WebAuthn / FIDO2 Passkey (`alg: -7` ES256)*: hardware autenticatore opzionale di step-up; `auth_kind` rimane predisposto per futuri algoritmi COSE PQ (`ML-DSA`).
     - *WebRTC DTLS-SRTP e credenziali `coturn` RFC 5389 (`HMAC-SHA1`, TTL 12h)*: mitigati dalla cifratura end-to-end **SFrame V5 AES-256-GCM** con chiavi distribuite su Double Ratchet PQ.

### Perché (Seconda Legge dell'Architettura Software e trade-off ponderati)

1. **Sicurezza Post-Quantistica e Privacy E2E (peso massimo — 40%)**:
   - La composizione ibrida `X25519 + ML-KEM-768` e `ECDSA P-256 + ML-DSA-65` con verifica in AND logico e combiner NIST SP 800-227 protegge tanto da un futuro computer quantistico crittograficamente rilevante (HNDL e contraffazione) quanto da eventuali vulnerabilità su primitive reticolari giovani.
   - L'upgrade di SFrame a AES-256-GCM e dei KDF/HMAC di catena a SHA-384 elimina l'anello debole a 128 bit contro Grover.
   - La rottura netta a Wire V5 rimuove per costruzione qualsiasi superficie di attacco downgrade verso il protocollo classico V4.
2. **Reattività e Performance Percepita (30%)**:
   - I set NIST Livello 3 (`ML-KEM-768` / `ML-DSA-65`) e la persistenza dei soli seed (`32 B` ML-DSA, `64 B` ML-KEM) mantengono tempi di firma/incapsulamento sub-millisecondo o pochi millisecondi in WASM, QR code di accoppiamento sotto i `200` caratteri e partizione `meta` di IndexedDB snella.
   - L'ottimizzazione Cargo (`opt-level = "z"`, LTO) e la monomorfizzazione dei soli parametri Livello 3 contengono la crescita di `tacitus_protocol_bg.wasm` entro il budget di `650 KiB` non compressi.
3. **Modularità, Interoperabilità Browser ed Evolvibilità (30%)**:
   - Eseguire ML-KEM-768 e ML-DSA-65 nel singolo seam `protocol/` (WASM) affiancati a ECDSA P-256 non esportabile in Web Crypto offre identica sicurezza post-quantistica oggi su Chrome, Firefox e Safari (desktop e PWA mobile), mentre il prefisso di suite `0x05` garantisce *crypto-agility* per futuri algoritmi nativi WebCrypto o Livello 5 senza riscrivere il protocollo.

## Consequences

### Positivi

- Protezione end-to-end contro attacchi *Harvest-Now, Decrypt-Later* e contraffazione post-quantistica su Messaggi cifrati 1-a-1, Gruppi Sender Key, chiamate SFrame, accoppiamento e sincronizzazione tra Dispositivi collegati.
- Piena conservazione dell'invariante `Provider di Identità` non esportabile su tutti i browser e dell'invariante zero-knowledge del backend (`ml-kem` mai compilato nel relay).
- QR code di accoppiamento (`tacitus-pair://v3/`) addirittura più compatto e rapido da scansionare del formato V2 grazie al commitment SHA-256 da `32` byte.
- Budget di banda e memoria rigorosamente controllati (`64 KiB` body, `96 KiB` coda offline, `128 KiB` frame WS) compatibili con il pod K3s da `512 MiB`.
- Parità crittografica cross-language verificata automaticamente da due contratti declarativi (`wire_v5_golden.json` e `sframe_v5_vectors.json`).

### Negativi (trade-off accettati)

- **Cutover dell'Identità locale e rottura di versione (`"v": 4` → `"v": 5`)**: gli utenti esistenti creano una nuova Identità locale PQ e ristabiliscono i Contatti su Tacitus 5.0.0; è un compromesso esplicito per evitare downgrade classici e radici di fiducia ibride opache.
- **Overhead di payload e storage SQLite**: ogni Messaggio cifrato di Gruppo o turno di ratchet cresce di ~`3,1–4,5 KiB`, aumentando l'occupazione di `offline_queue` (~`600–900 KiB` per coda satura da 200 messaggi) sul PVC da `1 GiB`; resta monitorato dalle metriche `:9090/metrics`.
- **Seed ML-DSA-65 sigillato da `storageKey` su Firefox/Safari**: finché WebCrypto non esporrà chiavi ML-DSA non esportabili su tutti i browser, la custodia della componente PQ dipende dalla `storageKey` WebCrypto non esportabile e dall'azzeramento immediato in WASM (mitigato dall'AND logico con P-256 non esportabile e da App Lock a `600.000` iterazioni PBKDF2).
- **Dipendenza da un round-trip relay durante il pairing PQ**: il nuovo dispositivo carica il proprio prekey pubblico sul relay prima della scansione QR (`TTL 600 s`), ma il commitment SHA-256 nel QR impedisce al relay qualsiasi alterazione delle chiavi.

## Compliance

- `protocol/src/pqc.rs`, `protocol/src/ratchet/`, `protocol/src/groups.rs`, `protocol/src/sframe.rs` (`cargo test --manifest-path protocol/Cargo.toml --all-features`): verifica round-trip, rigetto di manomissioni parziali (solo P-256 o solo ML-DSA / solo X25519 o solo ML-KEM), binding del combiner SP 800-227, zeroizzazione e compilazione `wasm32-unknown-unknown`.
- `protocol/contracts/sframe_v5_vectors.json`: validato bit-a-bit sia dai test Rust (`protocol/src/sframe.rs`) sia da Vitest (`frontend/src/infrastructure/calls/__test__/sframeCodec.test.ts`) per AES-256-GCM e sottochiavi per ruolo.
- `protocol/contracts/wire_v5_golden.json`: validato bidirezionalmente da `backend/tests/wire_contract.rs` e `frontend/src/infrastructure/relay/__test__/wireContract.test.ts` (inclusi i limiti PQ `64/96/128 KiB`, chunking `8`/`16` e i frame `device.pairing.publish`/`fetch`).
- `cargo check --manifest-path protocol/Cargo.toml --no-default-features` e `backend/tests/architecture_fitness.rs` (`fitness_6_backend_never_compiles_ml_kem_or_client_crypto`, `fitness_7_wire_v5_pq_limits_and_no_hardcoded_p256_lengths`): verificano a tempo di CI l'assenza di `ml-kem` nel backend e l'eliminazione dei controlli rigidi a `64`/`65` byte.
- `frontend/src/__test__/architectureFitness.test.ts` (`Fitness 3` e `Fitness 9 — wasm_size_budget_and_pqc_crypto_boundary`): garantiscono l'isolamento del WASM dietro `infrastructure/protocol/`, il tetto di dimensione `tacitus_protocol_bg.wasm <= 650 KiB` non compresso e l'assenza di accordi chiavi ECDH classici residui in `infrastructure/security/`.

## Notes

- **Data**: `2026-12-17`
- **Issue correlata**: GitHub Issue `#30`
- **Artefatti e ADR correlati**:
  - `protocol/Cargo.toml`, `protocol/src/pqc.rs`, `protocol/src/identity.rs`, `protocol/src/ratchet/`, `protocol/src/groups.rs`, `protocol/src/sframe.rs`
  - `protocol/contracts/wire_v5_golden.json` e `protocol/contracts/sframe_v5_vectors.json`
  - `docs/adr/0002-spec-driven-v3-wire-contract.md`
  - `docs/adr/0003-protocol-v4-voice-blobs-and-e2ee-calls.md`
  - `backend/docs/adr/0002-wire-v5-bounded-pq-verification-and-modular-wire-adapter.md`
  - `frontend/docs/adr/0004-multitrack-webrtc-calls-and-call-subsystem-decomposition.md`
