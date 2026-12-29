/-!
# Tacitus Protocol & Relay Constants

Exact numeric protocol constants mirrored 1:1 from the live Rust crates
`tacitus-protocol` (`protocol/src/`) and `tacitus-backend` (`backend/src/`).

Every `def <NAME> : Nat := <VAL>` and `PADDING_BUCKETS` in this module is
automatically verified by `backend/tests/lean_contract_drift.rs` in CI.
Any drift between Rust and Lean causes an immediate test failure.
-/

namespace Tacitus.Constants

/-! ## Suite 0x05 Hybrid Post-Quantum Cryptography (`protocol/src/pqc.rs`) -/

def CRYPTO_SUITE_V5 : Nat := 5
def P256_PUBLIC_KEY_LEN : Nat := 65
def MLDSA65_VERIFYING_KEY_LEN : Nat := 1952
def HYBRID_PUBLIC_KEY_LEN : Nat := 2018
def P256_SIGNATURE_LEN : Nat := 64
def MLDSA65_SIGNATURE_LEN : Nat := 3309
def HYBRID_SIGNATURE_LEN : Nat := 3374
def MLDSA65_SEED_LEN : Nat := 32
def X25519_PUBLIC_KEY_LEN : Nat := 32
def MLKEM768_EK_LEN : Nat := 1184
def HYBRID_KEM_EK_LEN : Nat := 1217
def MLKEM768_CT_LEN : Nat := 1088
def HYBRID_KEM_CT_LEN : Nat := 1121
def MLKEM768_SEED_LEN : Nat := 64
def HYBRID_KEM_SK_LEN : Nat := 96

/-! ## Core Protocol Limits (`protocol/src/lib.rs`, `identity.rs`, `groups.rs`, `sframe.rs`) -/

def MAX_TEXT_CHARACTERS : Nat := 4000
def MAX_SAFE_INTEGER : Nat := 9007199254740991
def CONTACT_REQUEST_POW_BITS : Nat := 16
def MIN_GROUP_NAME_CHARS : Nat := 3
def MAX_GROUP_NAME_CHARS : Nat := 32
def SFRAME_REPLAY_WINDOW : Nat := 128

/-! ## Wire V5 & WebSocket Ceilings (`backend/src/infrastructure/wire/codec.rs`, `websocket/connessione.rs`) -/

def WIRE_VERSION : Nat := 5
def MAX_WS_FRAME_BYTES : Nat := 131072
def WS_CLOSE_DEVICE_REVOKED_CODE : Nat := 4001

/-! ## Relay Body, Media & Blob Limits (`backend/src/domain/relay.rs`, `chiamate.rs`, `infrastructure/media_token.rs`) -/

def MAX_RELAY_BODY_BYTES : Nat := 65536
def MAX_VOICE_BLOB_BYTES : Nat := 2097152
def VOICE_BLOB_TTL_SECS : Nat := 604800
def MAX_SYNC_BLOB_BYTES : Nat := 5242880
def SYNC_BLOB_TTL_SECS : Nat := 604800
def MAX_PINNED_MESSAGES_PER_CHAT : Nat := 25
def MAX_GROUP_CALL_PARTICIPANTS : Nat := 8
def MEDIA_TOKEN_TTL_SECS : Nat := 86400
def TURN_CREDENTIAL_TTL_SECS : Nat := 43200

/-! ## Offline Queue & Storage Ceilings (`backend/src/infrastructure/storage/sqlite/`) -/

def OFFLINE_QUEUE_TTL_SECS : Nat := 604800
def MAX_OFFLINE_MESSAGES_PER_RECIPIENT : Nat := 200
def MAX_OFFLINE_CONTROL_PER_RECIPIENT : Nat := 64
def MAX_OFFLINE_SYNC_PER_DEVICE : Nat := 200
def MAX_OFFLINE_PAYLOAD_BYTES : Nat := 98304
def GROUP_INVITE_TTL_SECS : Nat := 604800
def MAX_PUSH_SUBSCRIPTIONS_PER_IDENTITY : Nat := 5
def MAX_VOICE_STORE_BYTES : Nat := 268435456
def MAX_SYNC_STORE_BYTES : Nat := 268435456

/-! ## Relations, Contact Requests & Blocks (`backend/src/domain/relazioni.rs`) -/

def MASSIMO_BLOCCHI_PER_IDENTITA : Nat := 1024
def MASSIMO_INTENTI_RICONNESSIONE : Nat := 64
def MAX_RECONNECT_RECEIPTS_PER_FRAME : Nat := 8
def MASSIME_RICHIESTE_CONTATTO_USCENTI : Nat := 5
def MASSIME_RICHIESTE_CONTATTO_ENTRANTI : Nat := 10
def MASSIME_RICHIESTE_CONTATTO_PER_FINESTRA : Nat := 10
def FINESTRA_RATE_LIMIT_RICHIESTE_SECS : Nat := 600
def CONTACT_REQUEST_TTL_SECS : Nat := 604800
def BLOCK_TOMBSTONE_TTL_SECS : Nat := 2592000

/-! ## Group Limits (`backend/src/domain/gruppi.rs`) -/

def MASSIMO_GRUPPI_PER_IDENTITA : Nat := 16
def MASSIMO_MEMBRI_PER_GRUPPO : Nat := 32
def MASSIMO_INVITI_PER_GRUPPO : Nat := 32
def MASSIME_REVOCHE_PER_GRUPPO : Nat := 256
def MASSIMI_CAMBI_RUOLO : Nat := 128
def MAX_GROUP_ROLE_CHANGES_PER_FRAME : Nat := 8
def MAX_GROUP_REVOCATIONS_PER_FRAME : Nat := 16
def MASSIMI_GRUPPI_SCIOLTI_PER_IDENTITA : Nat := 64
def MASSIMI_GRUPPI_SCIOLTI : Nat := 4096
def MASSIMI_GRUPPI_IN_MEMORIA : Nat := 4096

/-! ## Multi-Device & Pairing Limits (`backend/src/domain/dispositivi.rs`) -/

def MAX_DISPOSITIVI_PER_IDENTITA : Nat := 5
def MAX_PAIRING_KEY_BUNDLE_BYTES : Nat := 32768
def PAIRING_KEY_BUNDLE_TTL_SECS : Nat := 600
def MAX_PAIRING_PREKEY_BYTES : Nat := 8192
def PAIRING_PREKEY_TTL_SECS : Nat := 600
def MAX_PAIRING_PREKEYS_PER_IDENTITY : Nat := 10

/-! ## Message Padding Buckets (`protocol/src/ratchet/envelope.rs`) -/

def PADDING_BUCKETS : List Nat := [256, 512, 1024, 2048, 4096, 8192, 16384, 32768]

end Tacitus.Constants
