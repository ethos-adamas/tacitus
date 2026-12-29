# Core Tacitus V5 (Suite `0x05`)

Crate Rust `rlib`/`cdylib` condiviso tra backend (nativo) e client Web/PWA (compilato in WebAssembly tramite `wasm-pack`). Implementa il protocollo crittografico ibrido post-quantistico **Tacitus V5 / Suite `0x05`** (NIST Livello 3: FIPS 203 `ML-KEM-768` + FIPS 204 `ML-DSA-65`, abbinati in modalità ibrida a `ECDSA P-256` e `X25519` con verifica logica AND).

## Cosa implementa

- **Identità e Tacitus ID**: `IdentityDocument` Suite `0x05` (chiave pubblica composita `2.018 B` = `ECDSA P-256` 65 B + `ML-DSA-65` 1.952 B + header Suite `0x05`, firma composita `3.374 B`), derivazione immutabile del **Tacitus ID** a 128 bit (`5-5-5-5-6` Crockford Base32), autenticazione relay, aggiornamento nickname firmato (`identity.nickname.update`), ricevute di riconnessione e Proof-of-Work SHA-256 a `16` bit per le richieste di contatto (`contact.request`).
- **Handshake SIGMA-PQ e Hybrid Double Ratchet**: handshake autenticato a 3 messaggi (`OFFER`, `RESPONSE`, `CONFIRM`) con scambio ibrido `X25519 + ML-KEM-768`, derivazione `HKDF-SHA-384` / `HMAC-SHA-384`, cifratura autenticata `AES-256-GCM-SIV`, finestra `skipped_keys` limitata a `64` chiavi, padding del plaintext su bucket fissi (`256..32768` byte) ed export/import dello stato per la persistenza cifrata sul dispositivo.
- **Gruppi E2EE**: `GroupId` a 128 bit, certificati di appartenenza, revoca e scioglimento firmati dal Creatore con Suite `0x05`, oltre a `GroupSenderKey` e `GroupReceiverKey` con forward secrecy per-messaggio.
- **Multi-dispositivo e pairing PQ**: certificati e revoche dispositivo (Suite `0x05` o WebAuthn `ES256` opzionale) e sealing/unsealing `pq_seal_pairing_bundle` / `pq_open_pairing_bundle` per lo scambio del `key_bundle` di collegamento.
- **SFrame v5 per chiamate audio/video/schermo**: cifratura frame media `AES-256-GCM` + `HKDF-SHA-384` con finestra anti-replay a `128` frame e chiavi separate per traccia (`audio`, `video`, `screen`).
- **Immagini**: pulizia totale dei metadati (`strip_image_metadata`), lettura orientamento EXIF JPEG e codifica WebP (`encode_webp`).

## Feature flags

- `default`: abilita `wasm`, `client-crypto` e `images`.
- `client-crypto`: `PeerSession` (SIGMA-PQ + Hybrid Double Ratchet), `GroupSenderKey`/`GroupReceiverKey`, `SFrameSender`/`SFrameReceiver` e sealing pairing PQ (`ml-kem`). Il backend compila con `default-features = false` escludendo completamente `ml-kem` e `client-crypto`.
- `images`: rimozione metadati e codifica WebP.
- `wasm`: binding `wasm-bindgen` esportati verso `frontend/src/generated/`.

## Contratti e verifica formale

- La versione 5.3.0 estende V5 con le funzionalità negoziate `group_roles` e `async_attachments`. Gli aggiornamenti firmati `group.roles.update` e `group.roles.updated` conservano il legame con il Creatore originale. Il contenuto cifrato `chat.attachment` rimanda ai blocchi descritti nell’[ADR 0005](../docs/adr/0005-asynchronous-attachments.md).
- [`contracts/wire_v5_golden.json`](contracts/wire_v5_golden.json): contratto wire V5 condiviso (`"v": 5`, 42 frame client, 62 frame server, 27 limiti, 15 codici errore), verificato sia da `backend/tests/wire_contract.rs` sia da `frontend/src/infrastructure/relay/__test__/wireContract.test.ts`.
- [`contracts/sframe_v5_vectors.json`](contracts/sframe_v5_vectors.json): vettori di test condivisi per SFrame v5 tra Rust e frontend TypeScript.
- [`../formal/README.md`](../formal/README.md): specifiche e teoremi dimostrati meccanicamente in **Lean 4** (`Constants`, `WireV5`, `SigmaPQ`, `HybridRatchet`, `Relations`, `GroupMembership`, `OfflineQueue`, `PairingHlc`), verificati in CI contro le costanti Rust tramite `cargo test -p tacitus-backend --test lean_contract_drift`.

## Comandi

```bash
cargo test -p tacitus-protocol
wasm-pack build protocol --target web --out-dir ../frontend/src/generated --release
```

Vedi anche [`../README.md`](../README.md), [`../frontend/README.md`](../frontend/README.md) e [`../backend/README.md`](../backend/README.md).
