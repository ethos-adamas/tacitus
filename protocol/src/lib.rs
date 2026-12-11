//! Protocollo crittografico Tacitus V2 condiviso da Web, mobile e test nativi.

mod devices;
mod groups;
#[cfg(feature = "images")]
mod images;
#[cfg(feature = "client-crypto")]
pub use devices::generate_device_id;
pub use devices::{
    device_auth_payload, device_certificate_payload, device_revocation_payload, format_device_id,
    normalize_device_label, parse_device_id, verify_device_certificate, verify_device_revocation,
    verify_direct_p256_signature, verify_webauthn_p256_signature, webauthn_challenge_for_payload,
};
#[cfg(feature = "client-crypto")]
pub use groups::{GroupReceiverKey, GroupSenderKey, generate_group_id};
pub use groups::{
    MAX_GROUP_NAME_CHARS, MIN_GROUP_NAME_CHARS, format_group_id, group_dissolve_payload,
    group_member_payload, group_revoke_payload, normalize_group_name, parse_group_id,
    verify_group_dissolve, verify_group_member, verify_group_revoke,
};
#[cfg(feature = "images")]
pub use images::encode_webp;

#[cfg(feature = "client-crypto")]
use aes_gcm_siv::{
    Aes256GcmSiv, KeyInit, Nonce,
    aead::{Aead, Payload},
};
#[cfg(any(feature = "client-crypto", feature = "wasm"))]
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
#[cfg(feature = "client-crypto")]
use hkdf::Hkdf;
#[cfg(feature = "client-crypto")]
use hmac::{Hmac, Mac};
use p256::ecdsa::{Signature, VerifyingKey, signature::Verifier};
#[cfg(feature = "client-crypto")]
use p256::elliptic_curve::zeroize::{Zeroize, Zeroizing};
#[cfg(feature = "client-crypto")]
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fmt;
#[cfg(feature = "client-crypto")]
use std::mem;
#[cfg(feature = "wasm")]
use wasm_bindgen::prelude::*;
#[cfg(feature = "client-crypto")]
use x25519_dalek::{X25519_BASEPOINT_BYTES, x25519};

const VERSION: u8 = 2;
#[cfg(feature = "client-crypto")]
const SESSION_STATE_VERSION: u8 = 1;
#[cfg(feature = "client-crypto")]
const MAX_SKIP: usize = 64;
const MAX_NICKNAME_BYTES: usize = 24;
pub const MAX_TEXT_CHARACTERS: usize = 4_000;
#[cfg(feature = "client-crypto")]
const MAX_TEXT_BYTES: usize = 16_000;
#[cfg(feature = "client-crypto")]
const MAX_TIMESTAMP_MS: u64 = 8_640_000_000_000_000;
/// Maximum timestamp representable losslessly in JavaScript (`Number.MAX_SAFE_INTEGER`) and SQLite `i64`.
pub const MAX_SAFE_INTEGER: u64 = 9_007_199_254_740_991;
#[cfg(feature = "client-crypto")]
const CONTENT_VERSION: u8 = 3;
#[cfg(feature = "client-crypto")]
const MAX_CONTENT_BYTES: usize = 32_000;
#[cfg(feature = "client-crypto")]
const PADDING_BUCKETS: [usize; 8] = [256, 512, 1_024, 2_048, 4_096, 8_192, 16_384, 32_768];
const ID_DOMAIN: &[u8] = b"tacitus/id/v2\0";
const AUTH_DOMAIN: &[u8] = b"tacitus/auth/v2\0";
const RECONNECT_DOMAIN: &[u8] = b"tacitus/reconnect/v1\0";
const NICKNAME_UPDATE_DOMAIN: &[u8] = b"tacitus/nickname/v1\0";
#[cfg(feature = "client-crypto")]
const HANDSHAKE_DOMAIN: &[u8] = b"tacitus/handshake/v2\0";
#[cfg(feature = "client-crypto")]
const MESSAGE_DOMAIN: &[u8] = b"tacitus/message/v2\0";
const CONTACT_REQUEST_POW_DOMAIN: &[u8] = b"tacitus/contact-request-pow/v1\0";
pub const CONTACT_REQUEST_POW_BITS: u8 = 16;
const MAX_POW_BITS: u8 = 24;
const CROCKFORD: &[u8; 32] = b"0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const CROCKFORD_DECODE: [u8; 128] = {
    let mut table = [0xFF_u8; 128];
    let mut i = 0;
    while i < CROCKFORD.len() {
        let upper = CROCKFORD[i];
        table[upper as usize] = i as u8;
        if upper >= b'A' && upper <= b'Z' {
            table[(upper + 32) as usize] = i as u8;
        }
        i += 1;
    }
    table[b'O' as usize] = 0;
    table[b'o' as usize] = 0;
    table[b'I' as usize] = 1;
    table[b'i' as usize] = 1;
    table[b'L' as usize] = 1;
    table[b'l' as usize] = 1;
    table
};
#[cfg(feature = "client-crypto")]
type HandshakeKeys = (
    Zeroizing<[u8; 32]>,
    Zeroizing<[u8; 32]>,
    Zeroizing<[u8; 32]>,
);
#[cfg(feature = "client-crypto")]
type RatchetKeyPair = (Zeroizing<[u8; 32]>, Zeroizing<[u8; 32]>);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ProtocolError(&'static str);

impl fmt::Display for ProtocolError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(self.0)
    }
}

impl std::error::Error for ProtocolError {}

fn error(message: &'static str) -> ProtocolError {
    ProtocolError(message)
}

#[cfg_attr(feature = "wasm", wasm_bindgen)]
#[derive(Clone, Debug)]
pub struct IdentityDocument {
    nickname: String,
    public_key: Vec<u8>,
    id: [u8; 16],
}

impl IdentityDocument {
    pub fn new(nickname: &str, public_key: Vec<u8>) -> Result<Self, ProtocolError> {
        let nickname = normalize_nickname(nickname)?;
        VerifyingKey::from_sec1_bytes(&public_key).map_err(|_| error("invalid identity key"))?;
        let canonical = encode_identity_fields(&nickname, &public_key);
        let digest = Sha256::digest([ID_DOMAIN, canonical.as_slice()].concat());
        let mut id = [0_u8; 16];
        id.copy_from_slice(&digest[..16]);
        Ok(Self {
            nickname,
            public_key,
            id,
        })
    }

    pub fn nickname(&self) -> &str {
        &self.nickname
    }

    pub fn public_key(&self) -> &[u8] {
        &self.public_key
    }

    pub fn id(&self) -> &[u8; 16] {
        &self.id
    }

    fn encode(&self) -> Vec<u8> {
        encode_identity_fields(&self.nickname, &self.public_key)
    }

    #[cfg(feature = "client-crypto")]
    fn decode(bytes: &[u8]) -> Result<Self, ProtocolError> {
        if bytes.len() < 3 || bytes[0] != VERSION {
            return Err(error("invalid identity document"));
        }
        let nickname_len = usize::from(bytes[1]);
        let key_len_index = 2 + nickname_len;
        if key_len_index >= bytes.len() {
            return Err(error("invalid identity document"));
        }
        let key_len = usize::from(bytes[key_len_index]);
        if key_len_index + 1 + key_len != bytes.len() {
            return Err(error("invalid identity document"));
        }
        let nickname = std::str::from_utf8(&bytes[2..key_len_index])
            .map_err(|_| error("invalid identity document"))?;
        Self::new(nickname, bytes[key_len_index + 1..].to_vec())
    }
}

#[cfg(feature = "wasm")]
#[wasm_bindgen]
impl IdentityDocument {
    #[wasm_bindgen(constructor)]
    pub fn wasm_new(nickname: &str, public_key: Vec<u8>) -> Result<IdentityDocument, JsValue> {
        Self::new(nickname, public_key).map_err(js_error)
    }

    #[wasm_bindgen(getter, js_name = nickname)]
    pub fn wasm_nickname(&self) -> String {
        self.nickname.clone()
    }

    #[wasm_bindgen(getter, js_name = id)]
    pub fn wasm_id(&self) -> String {
        format_tacitus_id(&self.id)
    }

    #[wasm_bindgen(getter, js_name = publicKey)]
    pub fn wasm_public_key(&self) -> Vec<u8> {
        self.public_key.clone()
    }
}

fn encode_identity_fields(nickname: &str, public_key: &[u8]) -> Vec<u8> {
    let mut bytes = Vec::with_capacity(3 + nickname.len() + public_key.len());
    bytes.push(VERSION);
    bytes.push(nickname.len() as u8);
    bytes.extend_from_slice(nickname.as_bytes());
    bytes.push(public_key.len() as u8);
    bytes.extend_from_slice(public_key);
    bytes
}

pub fn normalize_nickname(nickname: &str) -> Result<String, ProtocolError> {
    let nickname = nickname.trim().to_ascii_lowercase();
    if !(3..=MAX_NICKNAME_BYTES).contains(&nickname.len())
        || !nickname.bytes().all(|character| {
            character.is_ascii_lowercase() || character.is_ascii_digit() || character == b'_'
        })
    {
        return Err(error("invalid nickname"));
    }
    Ok(nickname)
}

pub fn format_tacitus_id(id: &[u8; 16]) -> String {
    let mut value = u128::from_be_bytes(*id);
    let mut code = [b'0'; 26];
    for character in code.iter_mut().rev() {
        *character = CROCKFORD[(value & 31) as usize];
        value >>= 5;
    }
    let raw = std::str::from_utf8(&code).expect("Crockford alphabet is UTF-8");
    let mut out = String::with_capacity(30);
    out.push_str(&raw[0..5]);
    out.push('-');
    out.push_str(&raw[5..10]);
    out.push('-');
    out.push_str(&raw[10..15]);
    out.push('-');
    out.push_str(&raw[15..20]);
    out.push('-');
    out.push_str(&raw[20..26]);
    out
}

pub fn parse_tacitus_id(value: &str) -> Result<[u8; 16], ProtocolError> {
    let mut digits = [0_u8; 26];
    let mut len = 0_usize;
    for byte in value.bytes() {
        if byte == b'-' || byte.is_ascii_whitespace() {
            continue;
        }
        if len >= 26 || byte >= 128 {
            return Err(error("invalid Tacitus ID"));
        }
        let digit = CROCKFORD_DECODE[usize::from(byte)];
        if digit == 0xFF {
            return Err(error("invalid Tacitus ID"));
        }
        digits[len] = digit;
        len += 1;
    }
    if len != 26 || digits[0] > 7 {
        return Err(error("invalid Tacitus ID"));
    }
    let mut acc = 0_u128;
    for digit in digits {
        acc = (acc << 5) | u128::from(digit);
    }
    Ok(acc.to_be_bytes())
}

pub fn authentication_payload(
    identity: &IdentityDocument,
    nonce: &[u8],
) -> Result<Vec<u8>, ProtocolError> {
    if nonce.len() != 32 {
        return Err(error("invalid authentication challenge"));
    }
    let document = identity.encode();
    let mut payload = Vec::with_capacity(AUTH_DOMAIN.len() + 2 + document.len() + nonce.len());
    payload.extend_from_slice(AUTH_DOMAIN);
    put_bytes(&mut payload, &document)?;
    payload.extend_from_slice(nonce);
    Ok(payload)
}

pub fn verify_authentication(
    identity: &IdentityDocument,
    nonce: &[u8],
    signature: &[u8],
) -> Result<(), ProtocolError> {
    verify_signature(
        identity,
        &authentication_payload(identity, nonce)?,
        signature,
    )
}

/// Builds the canonical payload signed by a contact to authorize automatic reconnection.
pub fn reconnect_receipt_payload(
    beneficiary_id: &[u8],
    signer_id: &[u8],
) -> Result<Vec<u8>, ProtocolError> {
    let beneficiary_id = fixed::<16>(beneficiary_id, "invalid beneficiary identity")?;
    let signer_id = fixed::<16>(signer_id, "invalid signer identity")?;
    if beneficiary_id == signer_id {
        return Err(error("cannot issue reconnect receipt to itself"));
    }
    let mut payload = Vec::with_capacity(RECONNECT_DOMAIN.len() + 32);
    payload.extend_from_slice(RECONNECT_DOMAIN);
    payload.extend_from_slice(&beneficiary_id);
    payload.extend_from_slice(&signer_id);
    Ok(payload)
}

/// Verifies a signed reconnect receipt against the signer's identity document.
pub fn verify_reconnect_receipt(
    beneficiary_id: &[u8],
    signer: &IdentityDocument,
    signature: &[u8],
) -> Result<(), ProtocolError> {
    let payload = reconnect_receipt_payload(beneficiary_id, signer.id())?;
    verify_signature(signer, &payload, signature)
}

/// Builds the canonical payload signed by an identity key to update its mutable display nickname.
pub fn nickname_update_payload(
    tacitus_id: &[u8; 16],
    new_nickname: &str,
    updated_at: u64,
) -> Result<Vec<u8>, ProtocolError> {
    if !(1..=MAX_SAFE_INTEGER).contains(&updated_at) {
        return Err(error("invalid nickname timestamp"));
    }
    let normalized = normalize_nickname(new_nickname)?;
    let mut payload = Vec::with_capacity(
        NICKNAME_UPDATE_DOMAIN.len() + tacitus_id.len() + 2 + normalized.len() + 8,
    );
    payload.extend_from_slice(NICKNAME_UPDATE_DOMAIN);
    payload.extend_from_slice(tacitus_id);
    put_bytes(&mut payload, normalized.as_bytes())?;
    payload.extend_from_slice(&updated_at.to_be_bytes());
    Ok(payload)
}

/// Verifies an ECDSA P-256 signature over a mutable display nickname update and returns the normalized nickname.
pub fn verify_nickname_update(
    tacitus_id: &[u8; 16],
    new_nickname: &str,
    updated_at: u64,
    public_key: &[u8],
    signature: &[u8],
) -> Result<String, ProtocolError> {
    let normalized = normalize_nickname(new_nickname)?;
    let payload = nickname_update_payload(tacitus_id, &normalized, updated_at)?;
    let key =
        VerifyingKey::from_sec1_bytes(public_key).map_err(|_| error("invalid identity key"))?;
    let signature =
        Signature::from_slice(signature).map_err(|_| error("invalid identity signature"))?;
    key.verify(&payload, &signature)
        .map_err(|_| error("identity signature verification failed"))?;
    Ok(normalized)
}

#[cfg(feature = "client-crypto")]
#[derive(Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case", deny_unknown_fields)]
enum HandshakeFrame {
    Offer {
        session_id: String,
        ephemeral_key: String,
    },
    Response {
        session_id: String,
        ephemeral_key: String,
        nonce: String,
        ciphertext: String,
    },
    Confirm {
        session_id: String,
        ratchet_key: String,
        nonce: String,
        ciphertext: String,
    },
}

#[cfg(feature = "client-crypto")]
struct InitiatorWaiting {
    own: IdentityDocument,
    expected_peer: [u8; 16],
    session_id: [u8; 16],
    ephemeral_secret: Zeroizing<[u8; 32]>,
    ephemeral_public: [u8; 32],
}

#[cfg(feature = "client-crypto")]
struct InitiatorSigning {
    own: IdentityDocument,
    peer: IdentityDocument,
    session_id: [u8; 16],
    transcript: Vec<u8>,
    handshake_key: Zeroizing<[u8; 32]>,
    root: Zeroizing<[u8; 32]>,
    peer_ephemeral: [u8; 32],
    ratchet_secret: Zeroizing<[u8; 32]>,
    ratchet_public: [u8; 32],
}

#[cfg(feature = "client-crypto")]
struct ResponderSigning {
    own: IdentityDocument,
    expected_peer: [u8; 16],
    session_id: [u8; 16],
    ephemeral_secret: Zeroizing<[u8; 32]>,
    ephemeral_public: [u8; 32],
    transcript: Vec<u8>,
    response_key: Zeroizing<[u8; 32]>,
    confirm_key: Zeroizing<[u8; 32]>,
    root: Zeroizing<[u8; 32]>,
}

#[cfg(feature = "client-crypto")]
struct ResponderWaiting {
    own: IdentityDocument,
    expected_peer: [u8; 16],
    session_id: [u8; 16],
    ephemeral_secret: Zeroizing<[u8; 32]>,
    transcript: Vec<u8>,
    confirm_key: Zeroizing<[u8; 32]>,
    root: Zeroizing<[u8; 32]>,
}

#[cfg(feature = "client-crypto")]
#[derive(Clone)]
struct SkippedKey {
    ratchet_key: [u8; 32],
    message_number: u32,
    message_key: [u8; 32],
}

#[cfg(feature = "client-crypto")]
impl Drop for SkippedKey {
    fn drop(&mut self) {
        self.message_key.zeroize();
    }
}

#[cfg(feature = "client-crypto")]
#[derive(Clone)]
struct Ratchet {
    own: IdentityDocument,
    peer: IdentityDocument,
    session_id: [u8; 16],
    root: [u8; 32],
    own_secret: [u8; 32],
    own_public: [u8; 32],
    peer_public: [u8; 32],
    sending_chain: [u8; 32],
    receiving_chain: [u8; 32],
    sent: u32,
    received: u32,
    previous_sent: u32,
    skipped_keys: Vec<SkippedKey>,
}

#[cfg(feature = "client-crypto")]
impl Drop for Ratchet {
    fn drop(&mut self) {
        self.root.zeroize();
        self.own_secret.zeroize();
        self.sending_chain.zeroize();
        self.receiving_chain.zeroize();
    }
}

#[cfg(feature = "client-crypto")]
enum SessionState {
    InitiatorWaiting(InitiatorWaiting),
    InitiatorSigning(InitiatorSigning),
    ResponderSigning(ResponderSigning),
    ResponderWaiting(ResponderWaiting),
    Ready(Ratchet),
    Poisoned,
}

#[cfg(feature = "client-crypto")]
#[cfg_attr(feature = "wasm", wasm_bindgen)]
pub struct PeerSession {
    own_id: [u8; 16],
    state: SessionState,
    outbound: Option<String>,
}

#[cfg(feature = "client-crypto")]
impl PeerSession {
    pub fn initiator(own: IdentityDocument, expected_peer: &[u8]) -> Result<Self, ProtocolError> {
        let expected_peer = fixed::<16>(expected_peer, "invalid peer identity")?;
        let own_id = *own.id();
        if own_id == expected_peer {
            return Err(error("cannot connect identity to itself"));
        }
        let session_id = random_array()?;
        let ephemeral_secret = Zeroizing::new(random_array()?);
        let ephemeral_public = x25519(*ephemeral_secret, X25519_BASEPOINT_BYTES);
        let outbound = serde_json::to_string(&HandshakeFrame::Offer {
            session_id: encode(&session_id),
            ephemeral_key: encode(&ephemeral_public),
        })
        .map_err(|_| error("cannot encode handshake"))?;
        Ok(Self {
            own_id,
            state: SessionState::InitiatorWaiting(InitiatorWaiting {
                own,
                expected_peer,
                session_id,
                ephemeral_secret,
                ephemeral_public,
            }),
            outbound: Some(outbound),
        })
    }

    pub fn responder(
        own: IdentityDocument,
        expected_peer: &[u8],
        offer: &str,
    ) -> Result<Self, ProtocolError> {
        let expected_peer = fixed::<16>(expected_peer, "invalid peer identity")?;
        let own_id = *own.id();
        let HandshakeFrame::Offer {
            session_id,
            ephemeral_key,
        } = decode_handshake(offer)?
        else {
            return Err(error("expected handshake offer"));
        };
        let session_id = decode_fixed::<16>(&session_id, "invalid session")?;
        let peer_ephemeral = decode_fixed::<32>(&ephemeral_key, "invalid ephemeral key")?;
        let ephemeral_secret = Zeroizing::new(random_array()?);
        let ephemeral_public = x25519(*ephemeral_secret, X25519_BASEPOINT_BYTES);
        let transcript = transcript(
            &session_id,
            &expected_peer,
            own.id(),
            &peer_ephemeral,
            &ephemeral_public,
        );
        let shared = checked_dh(&ephemeral_secret, &peer_ephemeral)?;
        let (response_key, confirm_key, root) = handshake_keys(&shared, &transcript)?;
        Ok(Self {
            own_id,
            state: SessionState::ResponderSigning(ResponderSigning {
                own,
                expected_peer,
                session_id,
                ephemeral_secret,
                ephemeral_public,
                transcript,
                response_key,
                confirm_key,
                root,
            }),
            outbound: None,
        })
    }

    pub fn own_id(&self) -> &[u8; 16] {
        &self.own_id
    }

    pub fn take_outbound(&mut self) -> Option<String> {
        self.outbound.take()
    }

    pub fn signature_payload(&self) -> Option<Vec<u8>> {
        match &self.state {
            SessionState::ResponderSigning(state) => {
                Some(role_signature_payload(&state.transcript, b'R', None))
            }
            SessionState::InitiatorSigning(state) => Some(role_signature_payload(
                &state.transcript,
                b'I',
                Some(&state.ratchet_public),
            )),
            _ => None,
        }
    }

    pub fn complete_signature(&mut self, signature: &[u8]) -> Result<(), ProtocolError> {
        if signature.len() != 64 {
            return Err(error("invalid identity signature"));
        }
        let current = mem::replace(&mut self.state, SessionState::Poisoned);
        match current {
            SessionState::ResponderSigning(state) => {
                let plaintext = encode_signed_identity(&state.own, signature)?;
                let (nonce, ciphertext) = seal(&state.response_key, &state.transcript, &plaintext)?;
                self.outbound = Some(
                    serde_json::to_string(&HandshakeFrame::Response {
                        session_id: encode(&state.session_id),
                        ephemeral_key: encode(&state.ephemeral_public),
                        nonce: encode(&nonce),
                        ciphertext: encode(&ciphertext),
                    })
                    .map_err(|_| error("cannot encode handshake"))?,
                );
                self.state = SessionState::ResponderWaiting(ResponderWaiting {
                    own: state.own,
                    expected_peer: state.expected_peer,
                    session_id: state.session_id,
                    ephemeral_secret: state.ephemeral_secret,
                    transcript: state.transcript,
                    confirm_key: state.confirm_key,
                    root: state.root,
                });
                Ok(())
            }
            SessionState::InitiatorSigning(state) => {
                let plaintext = encode_signed_identity(&state.own, signature)?;
                let associated_data =
                    [state.transcript.as_slice(), state.ratchet_public.as_slice()].concat();
                let (nonce, ciphertext) = seal(&state.handshake_key, &associated_data, &plaintext)?;
                self.outbound = Some(
                    serde_json::to_string(&HandshakeFrame::Confirm {
                        session_id: encode(&state.session_id),
                        ratchet_key: encode(&state.ratchet_public),
                        nonce: encode(&nonce),
                        ciphertext: encode(&ciphertext),
                    })
                    .map_err(|_| error("cannot encode handshake"))?,
                );
                let shared = checked_dh(&state.ratchet_secret, &state.peer_ephemeral)?;
                let (root, sending_chain) = ratchet_keys(&state.root, &shared)?;
                self.state = SessionState::Ready(Ratchet {
                    own: state.own,
                    peer: state.peer,
                    session_id: state.session_id,
                    root: *root,
                    own_secret: *state.ratchet_secret,
                    own_public: state.ratchet_public,
                    peer_public: state.peer_ephemeral,
                    sending_chain: *sending_chain,
                    receiving_chain: [0; 32],
                    sent: 0,
                    received: 0,
                    previous_sent: 0,
                    skipped_keys: Vec::new(),
                });
                Ok(())
            }
            other => {
                self.state = other;
                Err(error("identity signature is not expected"))
            }
        }
    }

    pub fn receive_handshake(&mut self, frame: &str) -> Result<(), ProtocolError> {
        let current = mem::replace(&mut self.state, SessionState::Poisoned);
        let result = match current {
            SessionState::InitiatorWaiting(state) => self.receive_response(state, frame),
            SessionState::ResponderWaiting(state) => self.receive_confirm(state, frame),
            other => {
                self.state = other;
                Err(error("handshake frame is not expected"))
            }
        };
        if result.is_err() && matches!(self.state, SessionState::Poisoned) {
            // A failed authenticated handshake is terminal by design.
        }
        result
    }

    fn receive_response(
        &mut self,
        state: InitiatorWaiting,
        frame: &str,
    ) -> Result<(), ProtocolError> {
        let HandshakeFrame::Response {
            session_id,
            ephemeral_key,
            nonce,
            ciphertext,
        } = decode_handshake(frame)?
        else {
            return Err(error("expected handshake response"));
        };
        if decode_fixed::<16>(&session_id, "invalid session")? != state.session_id {
            return Err(error("wrong handshake session"));
        }
        let peer_ephemeral = decode_fixed::<32>(&ephemeral_key, "invalid ephemeral key")?;
        let transcript = transcript(
            &state.session_id,
            state.own.id(),
            &state.expected_peer,
            &state.ephemeral_public,
            &peer_ephemeral,
        );
        let shared = checked_dh(&state.ephemeral_secret, &peer_ephemeral)?;
        let (response_key, confirm_key, root) = handshake_keys(&shared, &transcript)?;
        let plaintext = open(
            &response_key,
            &transcript,
            &decode_fixed::<12>(&nonce, "invalid nonce")?,
            &decode(&ciphertext, "invalid ciphertext")?,
        )?;
        let (peer, signature) = decode_signed_identity(&plaintext)?;
        if peer.id != state.expected_peer {
            return Err(error("unexpected peer identity"));
        }
        verify_signature(
            &peer,
            &role_signature_payload(&transcript, b'R', None),
            &signature,
        )?;
        let ratchet_secret = Zeroizing::new(random_array()?);
        let ratchet_public = x25519(*ratchet_secret, X25519_BASEPOINT_BYTES);
        self.state = SessionState::InitiatorSigning(InitiatorSigning {
            own: state.own,
            peer,
            session_id: state.session_id,
            transcript,
            handshake_key: confirm_key,
            root,
            peer_ephemeral,
            ratchet_secret,
            ratchet_public,
        });
        Ok(())
    }

    fn receive_confirm(
        &mut self,
        state: ResponderWaiting,
        frame: &str,
    ) -> Result<(), ProtocolError> {
        let HandshakeFrame::Confirm {
            session_id,
            ratchet_key,
            nonce,
            ciphertext,
        } = decode_handshake(frame)?
        else {
            return Err(error("expected handshake confirmation"));
        };
        if decode_fixed::<16>(&session_id, "invalid session")? != state.session_id {
            return Err(error("wrong handshake session"));
        }
        let peer_public = decode_fixed::<32>(&ratchet_key, "invalid ratchet key")?;
        let associated_data = [state.transcript.as_slice(), peer_public.as_slice()].concat();
        let plaintext = open(
            &state.confirm_key,
            &associated_data,
            &decode_fixed::<12>(&nonce, "invalid nonce")?,
            &decode(&ciphertext, "invalid ciphertext")?,
        )?;
        let (peer, signature) = decode_signed_identity(&plaintext)?;
        if peer.id != state.expected_peer {
            return Err(error("unexpected peer identity"));
        }
        verify_signature(
            &peer,
            &role_signature_payload(&state.transcript, b'I', Some(&peer_public)),
            &signature,
        )?;
        let shared_recv = checked_dh(&state.ephemeral_secret, &peer_public)?;
        let (root, receiving_chain) = ratchet_keys(&state.root, &shared_recv)?;
        let own_secret = Zeroizing::new(random_array()?);
        let own_public = x25519(*own_secret, X25519_BASEPOINT_BYTES);
        let shared_send = checked_dh(&own_secret, &peer_public)?;
        let (root, sending_chain) = ratchet_keys(&root, &shared_send)?;
        self.state = SessionState::Ready(Ratchet {
            own: state.own,
            peer,
            session_id: state.session_id,
            root: *root,
            own_secret: *own_secret,
            own_public,
            peer_public,
            sending_chain: *sending_chain,
            receiving_chain: *receiving_chain,
            sent: 0,
            received: 0,
            previous_sent: 0,
            skipped_keys: Vec::new(),
        });
        Ok(())
    }

    pub fn is_ready(&self) -> bool {
        matches!(self.state, SessionState::Ready(_))
    }

    pub fn peer_nickname(&self) -> Option<&str> {
        match &self.state {
            SessionState::InitiatorSigning(state) => Some(state.peer.nickname()),
            SessionState::Ready(state) => Some(state.peer.nickname()),
            _ => None,
        }
    }

    /// Returns the authenticated peer's raw SEC1 public key once the session is ready.
    pub fn peer_public_key(&self) -> Option<Vec<u8>> {
        match &self.state {
            SessionState::Ready(state) => Some(state.peer.public_key().to_vec()),
            _ => None,
        }
    }

    pub fn encrypt(&mut self, text: &str, created_at: u64) -> Result<String, ProtocolError> {
        validate_message_text(text, created_at)?;
        self.encrypt_plaintext(padded_plaintext(text, created_at, VERSION)?)
    }

    /// Encrypts a padded text message bound to an explicit 16-byte base64url `message_id`.
    pub fn encrypt_with_id(
        &mut self,
        text: &str,
        created_at: u64,
        message_id: &str,
    ) -> Result<String, ProtocolError> {
        validate_message_text(text, created_at)?;
        let message_id = decode_fixed::<16>(message_id, "invalid message id")?;
        self.encrypt_plaintext(padded_plaintext_with_id(
            text, created_at, VERSION, message_id,
        )?)
    }

    pub fn encrypt_content(
        &mut self,
        content: &str,
        created_at: u64,
    ) -> Result<String, ProtocolError> {
        validate_message_content(content, created_at)?;
        self.encrypt_plaintext(padded_plaintext(content, created_at, CONTENT_VERSION)?)
    }

    /// Encrypts a padded structured content payload bound to an explicit 16-byte base64url `message_id`.
    pub fn encrypt_content_with_id(
        &mut self,
        content: &str,
        created_at: u64,
        message_id: &str,
    ) -> Result<String, ProtocolError> {
        validate_message_content(content, created_at)?;
        let message_id = decode_fixed::<16>(message_id, "invalid message id")?;
        self.encrypt_plaintext(padded_plaintext_with_id(
            content,
            created_at,
            CONTENT_VERSION,
            message_id,
        )?)
    }

    fn encrypt_plaintext(&mut self, mut plaintext: Vec<u8>) -> Result<String, ProtocolError> {
        let result = (|| {
            let SessionState::Ready(ratchet) = &mut self.state else {
                return Err(error("secure session is not ready"));
            };
            let (mut next_chain, mut message_key) = chain_keys(&ratchet.sending_chain);
            let bucket = plaintext.len() as u32;
            let nonce: [u8; 12] = random_array()?;
            let header = MessageHeader {
                session_id: encode(&ratchet.session_id),
                from_id: format_tacitus_id(ratchet.own.id()),
                to_id: format_tacitus_id(ratchet.peer.id()),
                ratchet_key: encode(&ratchet.own_public),
                previous_chain_length: ratchet.previous_sent,
                message_number: ratchet.sent,
                bucket,
                nonce: encode(&nonce),
            };
            let associated_data = match header.associated_data() {
                Ok(data) => data,
                Err(err) => {
                    next_chain.zeroize();
                    message_key.zeroize();
                    return Err(err);
                }
            };
            let cipher = match Aes256GcmSiv::new_from_slice(&message_key) {
                Ok(cipher) => cipher,
                Err(_) => {
                    next_chain.zeroize();
                    message_key.zeroize();
                    return Err(error("invalid message key"));
                }
            };
            let encrypted = cipher.encrypt(
                &Nonce::from(nonce),
                Payload {
                    msg: &plaintext,
                    aad: &associated_data,
                },
            );
            message_key.zeroize();
            let ciphertext = match encrypted {
                Ok(ciphertext) => ciphertext,
                Err(_) => {
                    next_chain.zeroize();
                    return Err(error("cannot encrypt message"));
                }
            };
            let next_sent = match ratchet.sent.checked_add(1) {
                Some(sent) => sent,
                None => {
                    next_chain.zeroize();
                    return Err(error("message counter exhausted"));
                }
            };
            let encoded = match serde_json::to_string(&MessageEnvelope {
                header,
                ciphertext: encode(&ciphertext),
            }) {
                Ok(encoded) => encoded,
                Err(_) => {
                    next_chain.zeroize();
                    return Err(error("cannot encode message"));
                }
            };
            ratchet.sending_chain.zeroize();
            ratchet.sending_chain = next_chain;
            next_chain.zeroize();
            ratchet.sent = next_sent;
            Ok(encoded)
        })();
        plaintext.zeroize();
        result
    }

    pub fn decrypt(&mut self, envelope: &str) -> Result<DecryptedMessage, ProtocolError> {
        let SessionState::Ready(ratchet) = &mut self.state else {
            return Err(error("secure session is not ready"));
        };
        let envelope: MessageEnvelope =
            serde_json::from_str(envelope).map_err(|_| error("invalid message envelope"))?;
        let peer_public = decode_fixed::<32>(&envelope.header.ratchet_key, "invalid ratchet key")?;
        if envelope.header.session_id != encode(&ratchet.session_id)
            || parse_tacitus_id(&envelope.header.from_id)? != *ratchet.peer.id()
            || parse_tacitus_id(&envelope.header.to_id)? != *ratchet.own.id()
        {
            return Err(error("message belongs to another session"));
        }
        if !PADDING_BUCKETS.contains(&(envelope.header.bucket as usize)) {
            return Err(error("invalid padding bucket"));
        }
        let ciphertext = decode(&envelope.ciphertext, "invalid ciphertext")?;
        if ciphertext.len() != envelope.header.bucket as usize + 16 {
            return Err(error("invalid padded message size"));
        }
        let nonce = decode_fixed::<12>(&envelope.header.nonce, "invalid nonce")?;
        let associated_data = envelope.header.associated_data()?;

        if let Some(pos) = ratchet.skipped_keys.iter().position(|entry| {
            entry.ratchet_key == peer_public
                && entry.message_number == envelope.header.message_number
        }) {
            let mut message_key = ratchet.skipped_keys[pos].message_key;
            let decrypted =
                decrypt_ratchet_payload(&message_key, &nonce, &associated_data, &ciphertext);
            message_key.zeroize();
            let message = decrypted?;
            ratchet.skipped_keys[pos].message_key.zeroize();
            ratchet.skipped_keys.remove(pos);
            return Ok(message);
        }

        // Fast path: same receiving ratchet chain avoids cloning Ratchet + up to 64 SkippedKeys.
        if peer_public == ratchet.peer_public {
            if envelope.header.message_number < ratchet.received {
                return Err(error("out-of-order or replayed message"));
            }
            let skip = envelope.header.message_number - ratchet.received;
            if skip as usize > MAX_SKIP {
                return Err(error("excessive skipped messages"));
            }
            let next_received = envelope
                .header
                .message_number
                .checked_add(1)
                .ok_or_else(|| error("message counter exhausted"))?;

            if skip == 0 {
                let (mut next_chain, mut message_key) = chain_keys(&ratchet.receiving_chain);
                let decrypted =
                    decrypt_ratchet_payload(&message_key, &nonce, &associated_data, &ciphertext);
                message_key.zeroize();
                let message = match decrypted {
                    Ok(message) => message,
                    Err(err) => {
                        next_chain.zeroize();
                        return Err(err);
                    }
                };
                ratchet.receiving_chain.zeroize();
                ratchet.receiving_chain = next_chain;
                next_chain.zeroize();
                ratchet.received = next_received;
                return Ok(message);
            }

            let mut candidate_chain = ratchet.receiving_chain;
            let mut newly_skipped = Vec::with_capacity(skip as usize);
            let mut msg_num = ratchet.received;
            while msg_num < envelope.header.message_number {
                let (mut next_chain, msg_key) = chain_keys(&candidate_chain);
                candidate_chain.zeroize();
                candidate_chain = next_chain;
                next_chain.zeroize();
                newly_skipped.push(SkippedKey {
                    ratchet_key: peer_public,
                    message_number: msg_num,
                    message_key: msg_key,
                });
                msg_num += 1;
            }
            let (mut next_chain, mut message_key) = chain_keys(&candidate_chain);
            candidate_chain.zeroize();
            let decrypted =
                decrypt_ratchet_payload(&message_key, &nonce, &associated_data, &ciphertext);
            message_key.zeroize();
            let message = match decrypted {
                Ok(message) => message,
                Err(err) => {
                    next_chain.zeroize();
                    drop(newly_skipped);
                    return Err(err);
                }
            };
            ratchet.receiving_chain.zeroize();
            ratchet.receiving_chain = next_chain;
            next_chain.zeroize();
            ratchet.received = next_received;
            for skipped in newly_skipped {
                let key = skipped.message_key;
                ratchet.store_skipped_key(skipped.ratchet_key, skipped.message_number, key);
            }
            return Ok(message);
        }

        let mut candidate = ratchet.clone();
        if envelope.header.previous_chain_length > candidate.received {
            candidate.skip_receiving_keys(envelope.header.previous_chain_length)?;
        }
        candidate.ratchet(peer_public)?;
        if envelope.header.message_number < candidate.received {
            return Err(error("out-of-order or replayed message"));
        }
        candidate.skip_receiving_keys(envelope.header.message_number)?;

        let (mut next_chain, mut message_key) = chain_keys(&candidate.receiving_chain);
        let decrypted =
            decrypt_ratchet_payload(&message_key, &nonce, &associated_data, &ciphertext);
        message_key.zeroize();
        let message = match decrypted {
            Ok(message) => message,
            Err(err) => {
                next_chain.zeroize();
                return Err(err);
            }
        };
        candidate.receiving_chain.zeroize();
        candidate.receiving_chain = next_chain;
        next_chain.zeroize();
        candidate.received = candidate
            .received
            .checked_add(1)
            .ok_or_else(|| error("message counter exhausted"))?;
        *ratchet = candidate;
        Ok(message)
    }

    pub fn export_state_json(&self) -> Result<String, ProtocolError> {
        let SessionState::Ready(ratchet) = &self.state else {
            return Err(error("secure session is not ready"));
        };
        let snapshot = PeerSessionSnapshot {
            version: SESSION_STATE_VERSION,
            own: IdentitySnapshot {
                nickname: ratchet.own.nickname().to_owned(),
                public_key: encode(ratchet.own.public_key()),
            },
            peer: IdentitySnapshot {
                nickname: ratchet.peer.nickname().to_owned(),
                public_key: encode(ratchet.peer.public_key()),
            },
            session_id: encode(&ratchet.session_id),
            root: encode(&ratchet.root),
            own_secret: encode(&ratchet.own_secret),
            own_public: encode(&ratchet.own_public),
            peer_public: encode(&ratchet.peer_public),
            sending_chain: encode(&ratchet.sending_chain),
            receiving_chain: encode(&ratchet.receiving_chain),
            sent: ratchet.sent,
            received: ratchet.received,
            previous_sent: ratchet.previous_sent,
            skipped_keys: ratchet
                .skipped_keys
                .iter()
                .map(|entry| PeerSkippedKeySnapshot {
                    ratchet_key: encode(&entry.ratchet_key),
                    message_number: entry.message_number,
                    message_key: encode(&entry.message_key),
                })
                .collect(),
        };
        serde_json::to_string(&snapshot).map_err(|_| error("cannot encode session state"))
    }

    pub fn import_state_json(
        own: IdentityDocument,
        expected_peer: &[u8],
        json: &str,
    ) -> Result<Self, ProtocolError> {
        let expected_peer = fixed::<16>(expected_peer, "invalid peer identity")?;
        if *own.id() == expected_peer {
            return Err(error("cannot connect identity to itself"));
        }
        let snapshot: PeerSessionSnapshot =
            serde_json::from_str(json).map_err(|_| error("invalid session state"))?;
        if snapshot.version != SESSION_STATE_VERSION {
            return Err(error("unsupported session state version"));
        }
        let own_pub = decode(&snapshot.own.public_key, "invalid identity key")?;
        let snapshot_own = IdentityDocument::new(&snapshot.own.nickname, own_pub)?;
        if snapshot.own.nickname != own.nickname()
            || snapshot_own.id() != own.id()
            || snapshot_own.nickname() != own.nickname()
            || snapshot_own.public_key() != own.public_key()
        {
            return Err(error("session state belongs to another identity"));
        }
        let peer_pub = decode(&snapshot.peer.public_key, "invalid identity key")?;
        let peer = IdentityDocument::new(&snapshot.peer.nickname, peer_pub)?;
        if snapshot.peer.nickname != peer.nickname()
            || *peer.id() != expected_peer
            || *peer.id() == *own.id()
        {
            return Err(error("session state belongs to another peer"));
        }
        if snapshot.skipped_keys.len() > MAX_SKIP {
            return Err(error("excessive skipped messages in session state"));
        }
        let session_id = decode_fixed::<16>(&snapshot.session_id, "invalid session")?;
        let own_public = decode_fixed::<32>(&snapshot.own_public, "invalid ratchet key")?;
        let peer_public = decode_fixed::<32>(&snapshot.peer_public, "invalid ratchet key")?;
        if own_public == [0; 32] || peer_public == [0; 32] {
            return Err(error("invalid ratchet key"));
        }
        let mut ratchet = Ratchet {
            own,
            peer,
            session_id,
            root: [0; 32],
            own_secret: [0; 32],
            own_public,
            peer_public,
            sending_chain: [0; 32],
            receiving_chain: [0; 32],
            sent: snapshot.sent,
            received: snapshot.received,
            previous_sent: snapshot.previous_sent,
            skipped_keys: Vec::with_capacity(snapshot.skipped_keys.len()),
        };
        ratchet.root = decode_secret_fixed::<32>(&snapshot.root, "invalid root key")?;
        ratchet.own_secret =
            decode_secret_fixed::<32>(&snapshot.own_secret, "invalid ratchet key")?;
        if x25519(ratchet.own_secret, X25519_BASEPOINT_BYTES) != ratchet.own_public {
            return Err(error("invalid ratchet key"));
        }
        ratchet.sending_chain =
            decode_secret_fixed::<32>(&snapshot.sending_chain, "invalid chain key")?;
        ratchet.receiving_chain =
            decode_secret_fixed::<32>(&snapshot.receiving_chain, "invalid chain key")?;
        for entry in &snapshot.skipped_keys {
            let ratchet_key = decode_fixed::<32>(&entry.ratchet_key, "invalid ratchet key")?;
            if ratchet_key == [0; 32]
                || (ratchet_key == ratchet.peer_public && entry.message_number >= ratchet.received)
            {
                return Err(error("invalid skipped key in session state"));
            }
            if ratchet.skipped_keys.iter().any(|existing| {
                existing.ratchet_key == ratchet_key
                    && existing.message_number == entry.message_number
            }) {
                return Err(error("duplicate skipped key in session state"));
            }
            let message_key = decode_secret_fixed::<32>(&entry.message_key, "invalid message key")?;
            ratchet.skipped_keys.push(SkippedKey {
                ratchet_key,
                message_number: entry.message_number,
                message_key,
            });
        }
        let own_id = *ratchet.own.id();
        Ok(Self {
            own_id,
            state: SessionState::Ready(ratchet),
            outbound: None,
        })
    }

    pub fn encrypted_body_len(envelope: &str) -> Result<usize, ProtocolError> {
        let envelope: MessageEnvelope =
            serde_json::from_str(envelope).map_err(|_| error("invalid message envelope"))?;
        Ok(decode(&envelope.ciphertext, "invalid ciphertext")?.len())
    }
}

#[cfg(feature = "client-crypto")]
impl Ratchet {
    fn skip_receiving_keys(&mut self, until: u32) -> Result<(), ProtocolError> {
        let skip = until
            .checked_sub(self.received)
            .ok_or_else(|| error("out-of-order or replayed message"))?;
        if skip as usize > MAX_SKIP {
            return Err(error("excessive skipped messages"));
        }
        while self.received < until {
            let (mut next_chain, mut message_key) = chain_keys(&self.receiving_chain);
            self.receiving_chain.zeroize();
            self.receiving_chain = next_chain;
            next_chain.zeroize();
            self.store_skipped_key(self.peer_public, self.received, message_key);
            message_key.zeroize();
            self.received += 1;
        }
        Ok(())
    }

    fn store_skipped_key(
        &mut self,
        ratchet_key: [u8; 32],
        message_number: u32,
        message_key: [u8; 32],
    ) {
        if let Some(existing) = self.skipped_keys.iter_mut().find(|entry| {
            entry.ratchet_key == ratchet_key && entry.message_number == message_number
        }) {
            existing.message_key.zeroize();
            existing.message_key = message_key;
            return;
        }
        self.skipped_keys.push(SkippedKey {
            ratchet_key,
            message_number,
            message_key,
        });
        while self.skipped_keys.len() > MAX_SKIP {
            self.skipped_keys[0].message_key.zeroize();
            self.skipped_keys.remove(0);
        }
    }

    fn ratchet(&mut self, peer_public: [u8; 32]) -> Result<(), ProtocolError> {
        let shared_recv = checked_dh(&self.own_secret, &peer_public)?;
        let (next_root, receiving_chain) = ratchet_keys(&self.root, &shared_recv)?;
        drop(shared_recv);

        let next_own_secret = Zeroizing::new(random_array()?);
        let next_own_public = x25519(*next_own_secret, X25519_BASEPOINT_BYTES);
        let shared_send = checked_dh(&next_own_secret, &peer_public)?;
        let (final_root, sending_chain) = ratchet_keys(&next_root, &shared_send)?;
        drop(shared_send);

        self.previous_sent = self.sent;
        self.sent = 0;
        self.received = 0;
        self.peer_public = peer_public;
        self.root.zeroize();
        self.root = *final_root;
        self.receiving_chain.zeroize();
        self.receiving_chain = *receiving_chain;
        self.own_secret.zeroize();
        self.own_secret = *next_own_secret;
        self.own_public = next_own_public;
        self.sending_chain.zeroize();
        self.sending_chain = *sending_chain;
        Ok(())
    }
}

#[cfg(all(feature = "wasm", feature = "client-crypto"))]
#[wasm_bindgen]
impl PeerSession {
    #[wasm_bindgen(js_name = start)]
    pub fn wasm_initiator(
        own: IdentityDocument,
        expected_peer: &str,
    ) -> Result<PeerSession, JsValue> {
        let peer = parse_tacitus_id(expected_peer).map_err(js_error)?;
        Self::initiator(own, &peer).map_err(js_error)
    }

    #[wasm_bindgen(js_name = answer)]
    pub fn wasm_responder(
        own: IdentityDocument,
        expected_peer: &str,
        offer: &str,
    ) -> Result<PeerSession, JsValue> {
        let peer = parse_tacitus_id(expected_peer).map_err(js_error)?;
        Self::responder(own, &peer, offer).map_err(js_error)
    }

    #[wasm_bindgen(js_name = takeOutbound)]
    pub fn wasm_take_outbound(&mut self) -> Option<String> {
        self.take_outbound()
    }

    #[wasm_bindgen(js_name = signaturePayload)]
    pub fn wasm_signature_payload(&self) -> Option<Vec<u8>> {
        self.signature_payload()
    }

    #[wasm_bindgen(js_name = completeSignature)]
    pub fn wasm_complete_signature(&mut self, signature: &[u8]) -> Result<(), JsValue> {
        self.complete_signature(signature).map_err(js_error)
    }

    #[wasm_bindgen(js_name = receiveHandshake)]
    pub fn wasm_receive_handshake(&mut self, frame: &str) -> Result<(), JsValue> {
        self.receive_handshake(frame).map_err(js_error)
    }

    #[wasm_bindgen(getter, js_name = ready)]
    pub fn wasm_ready(&self) -> bool {
        self.is_ready()
    }

    #[wasm_bindgen(getter, js_name = peerNickname)]
    pub fn wasm_peer_nickname(&self) -> Option<String> {
        self.peer_nickname().map(str::to_owned)
    }

    #[wasm_bindgen(getter, js_name = peerPublicKey)]
    pub fn wasm_peer_public_key(&self) -> Option<Vec<u8>> {
        self.peer_public_key()
    }

    #[wasm_bindgen(js_name = encrypt)]
    pub fn wasm_encrypt(&mut self, text: &str, created_at: u64) -> Result<String, JsValue> {
        self.encrypt(text, created_at).map_err(js_error)
    }

    #[wasm_bindgen(js_name = encryptWithId)]
    pub fn wasm_encrypt_with_id(
        &mut self,
        text: &str,
        created_at: u64,
        message_id: &str,
    ) -> Result<String, JsValue> {
        self.encrypt_with_id(text, created_at, message_id)
            .map_err(js_error)
    }

    #[wasm_bindgen(js_name = encryptContent)]
    pub fn wasm_encrypt_content(
        &mut self,
        content: &str,
        created_at: u64,
    ) -> Result<String, JsValue> {
        self.encrypt_content(content, created_at).map_err(js_error)
    }

    #[wasm_bindgen(js_name = encryptContentWithId)]
    pub fn wasm_encrypt_content_with_id(
        &mut self,
        content: &str,
        created_at: u64,
        message_id: &str,
    ) -> Result<String, JsValue> {
        self.encrypt_content_with_id(content, created_at, message_id)
            .map_err(js_error)
    }

    #[wasm_bindgen(js_name = decrypt)]
    pub fn wasm_decrypt(&mut self, envelope: &str) -> Result<String, JsValue> {
        serde_json::to_string(&self.decrypt(envelope).map_err(js_error)?)
            .map_err(|_| JsValue::from_str("cannot encode decrypted message"))
    }

    #[wasm_bindgen(js_name = exportStateJson)]
    pub fn wasm_export_state_json(&self) -> Result<String, JsValue> {
        self.export_state_json().map_err(js_error)
    }

    #[wasm_bindgen(js_name = importStateJson)]
    pub fn wasm_import_state_json(
        own: IdentityDocument,
        expected_peer: &str,
        json: &str,
    ) -> Result<PeerSession, JsValue> {
        let peer = parse_tacitus_id(expected_peer).map_err(js_error)?;
        Self::import_state_json(own, &peer, json).map_err(js_error)
    }
}

#[cfg(feature = "wasm")]
#[wasm_bindgen(js_name = authenticationPayload)]
pub fn wasm_authentication_payload(
    nickname: &str,
    public_key: Vec<u8>,
    nonce: &str,
) -> Result<Vec<u8>, JsValue> {
    let identity = IdentityDocument::new(nickname, public_key).map_err(js_error)?;
    let nonce = decode_fixed::<32>(nonce, "invalid authentication challenge").map_err(js_error)?;
    authentication_payload(&identity, &nonce).map_err(js_error)
}

#[cfg(feature = "wasm")]
#[wasm_bindgen(js_name = reconnectReceiptPayload)]
pub fn wasm_reconnect_receipt_payload(
    beneficiary_id: &str,
    signer_id: &str,
) -> Result<Vec<u8>, JsValue> {
    let beneficiary = parse_tacitus_id(beneficiary_id).map_err(js_error)?;
    let signer = parse_tacitus_id(signer_id).map_err(js_error)?;
    reconnect_receipt_payload(&beneficiary, &signer).map_err(js_error)
}

#[cfg(feature = "wasm")]
#[wasm_bindgen(js_name = verifyReconnectReceipt)]
pub fn wasm_verify_reconnect_receipt(
    beneficiary_id: &str,
    signer: &IdentityDocument,
    signature: &[u8],
) -> Result<(), JsValue> {
    let beneficiary = parse_tacitus_id(beneficiary_id).map_err(js_error)?;
    verify_reconnect_receipt(&beneficiary, signer, signature).map_err(js_error)
}

#[cfg(feature = "wasm")]
#[wasm_bindgen(js_name = normalizeNickname)]
pub fn wasm_normalize_nickname(nickname: &str) -> Result<String, JsValue> {
    normalize_nickname(nickname).map_err(js_error)
}

#[cfg(feature = "wasm")]
#[wasm_bindgen(js_name = nicknameUpdatePayload)]
pub fn wasm_nickname_update_payload(
    tacitus_id: &str,
    new_nickname: &str,
    updated_at: u64,
) -> Result<Vec<u8>, JsValue> {
    let tid = parse_tacitus_id(tacitus_id).map_err(js_error)?;
    nickname_update_payload(&tid, new_nickname, updated_at).map_err(js_error)
}

#[cfg(feature = "wasm")]
#[wasm_bindgen(js_name = verifyNicknameUpdate)]
pub fn wasm_verify_nickname_update(
    tacitus_id: &str,
    new_nickname: &str,
    updated_at: u64,
    public_key: &[u8],
    signature: &[u8],
) -> Result<String, JsValue> {
    let tid = parse_tacitus_id(tacitus_id).map_err(js_error)?;
    verify_nickname_update(&tid, new_nickname, updated_at, public_key, signature).map_err(js_error)
}

fn has_leading_zero_bits(digest: &[u8], bits: u8) -> bool {
    let full_bytes = usize::from(bits / 8);
    let rem_bits = bits % 8;
    if full_bytes > digest.len() || (full_bytes == digest.len() && rem_bits > 0) {
        return false;
    }
    if digest[..full_bytes].iter().any(|&byte| byte != 0) {
        return false;
    }
    if rem_bits == 0 {
        return true;
    }
    let mask = 0xFF_u8 << (8 - rem_bits);
    (digest[full_bytes] & mask) == 0
}

pub fn verify_contact_request_pow(
    from_id: &[u8; 16],
    to_id: &[u8; 16],
    nonce: u64,
    difficulty_bits: u8,
) -> bool {
    if from_id == to_id || difficulty_bits == 0 || difficulty_bits > MAX_POW_BITS {
        return false;
    }
    let mut hasher = Sha256::new();
    hasher.update(CONTACT_REQUEST_POW_DOMAIN);
    hasher.update(from_id);
    hasher.update(to_id);
    hasher.update(nonce.to_be_bytes());
    let digest = hasher.finalize();
    has_leading_zero_bits(&digest, difficulty_bits)
}

pub fn solve_contact_request_pow(
    from_id: &[u8; 16],
    to_id: &[u8; 16],
    difficulty_bits: u8,
) -> Result<u32, ProtocolError> {
    if from_id == to_id {
        return Err(error("cannot request contact with own identity"));
    }
    if difficulty_bits == 0 || difficulty_bits > MAX_POW_BITS {
        return Err(error("invalid proof-of-work difficulty"));
    }
    let mut base = Sha256::new();
    base.update(CONTACT_REQUEST_POW_DOMAIN);
    base.update(from_id);
    base.update(to_id);
    for nonce in 0_u32..=u32::MAX {
        let mut hasher = base.clone();
        hasher.update(u64::from(nonce).to_be_bytes());
        let digest = hasher.finalize();
        if has_leading_zero_bits(&digest, difficulty_bits) {
            return Ok(nonce);
        }
    }
    Err(error("proof-of-work solution not found"))
}

#[cfg(feature = "wasm")]
#[wasm_bindgen(js_name = solveContactRequestPow)]
pub fn wasm_solve_contact_request_pow(from_id: &str, to_id: &str) -> Result<u32, JsValue> {
    let from = parse_tacitus_id(from_id).map_err(js_error)?;
    let to = parse_tacitus_id(to_id).map_err(js_error)?;
    solve_contact_request_pow(&from, &to, CONTACT_REQUEST_POW_BITS).map_err(js_error)
}

#[cfg(feature = "wasm")]
#[wasm_bindgen(js_name = verifyContactRequestPow)]
pub fn wasm_verify_contact_request_pow(
    from_id: &str,
    to_id: &str,
    nonce: u32,
) -> Result<bool, JsValue> {
    let from = parse_tacitus_id(from_id).map_err(js_error)?;
    let to = parse_tacitus_id(to_id).map_err(js_error)?;
    Ok(verify_contact_request_pow(
        &from,
        &to,
        u64::from(nonce),
        CONTACT_REQUEST_POW_BITS,
    ))
}

#[cfg(feature = "client-crypto")]
#[derive(Clone, Serialize, Deserialize)]
struct MessageHeader {
    session_id: String,
    from_id: String,
    to_id: String,
    ratchet_key: String,
    previous_chain_length: u32,
    message_number: u32,
    bucket: u32,
    nonce: String,
}

#[cfg(feature = "client-crypto")]
impl MessageHeader {
    fn associated_data(&self) -> Result<Vec<u8>, ProtocolError> {
        let mut data = Vec::with_capacity(160);
        data.extend_from_slice(MESSAGE_DOMAIN);
        data.extend_from_slice(&decode_fixed::<16>(&self.session_id, "invalid session")?);
        data.extend_from_slice(&parse_tacitus_id(&self.from_id)?);
        data.extend_from_slice(&parse_tacitus_id(&self.to_id)?);
        data.extend_from_slice(&decode_fixed::<32>(
            &self.ratchet_key,
            "invalid ratchet key",
        )?);
        data.extend_from_slice(&self.previous_chain_length.to_be_bytes());
        data.extend_from_slice(&self.message_number.to_be_bytes());
        data.extend_from_slice(&self.bucket.to_be_bytes());
        data.extend_from_slice(&decode_fixed::<12>(&self.nonce, "invalid nonce")?);
        Ok(data)
    }
}

#[cfg(feature = "client-crypto")]
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct MessageEnvelope {
    header: MessageHeader,
    ciphertext: String,
}

#[cfg(feature = "client-crypto")]
#[derive(Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct DecryptedMessage {
    pub message_id: String,
    pub created_at: u64,
    pub text: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub content: Option<String>,
}

#[cfg(feature = "client-crypto")]
fn transcript(
    session_id: &[u8; 16],
    initiator_id: &[u8; 16],
    responder_id: &[u8; 16],
    initiator_ephemeral: &[u8; 32],
    responder_ephemeral: &[u8; 32],
) -> Vec<u8> {
    [
        HANDSHAKE_DOMAIN,
        session_id,
        initiator_id,
        responder_id,
        initiator_ephemeral,
        responder_ephemeral,
    ]
    .concat()
}

#[cfg(feature = "client-crypto")]
fn role_signature_payload(transcript: &[u8], role: u8, ratchet_key: Option<&[u8; 32]>) -> Vec<u8> {
    let mut payload = Vec::with_capacity(transcript.len() + 33);
    payload.extend_from_slice(transcript);
    payload.push(role);
    if let Some(key) = ratchet_key {
        payload.extend_from_slice(key);
    }
    payload
}

#[cfg(feature = "client-crypto")]
fn handshake_keys(shared: &[u8; 32], transcript: &[u8]) -> Result<HandshakeKeys, ProtocolError> {
    let salt = Sha256::digest(transcript);
    let hkdf = Hkdf::<Sha256>::new(Some(&salt), shared);
    Ok((
        hkdf_key(&hkdf, b"responder identity")?,
        hkdf_key(&hkdf, b"initiator identity")?,
        hkdf_key(&hkdf, b"double ratchet root")?,
    ))
}

#[cfg(feature = "client-crypto")]
fn hkdf_key(hkdf: &Hkdf<Sha256>, label: &[u8]) -> Result<Zeroizing<[u8; 32]>, ProtocolError> {
    let mut key = Zeroizing::new([0_u8; 32]);
    hkdf.expand(label, &mut *key)
        .map_err(|_| error("key derivation failed"))?;
    Ok(key)
}

#[cfg(feature = "client-crypto")]
fn ratchet_keys(root: &[u8; 32], shared: &[u8; 32]) -> Result<RatchetKeyPair, ProtocolError> {
    let hkdf = Hkdf::<Sha256>::new(Some(root), shared);
    Ok((hkdf_key(&hkdf, b"root")?, hkdf_key(&hkdf, b"chain")?))
}

#[cfg(feature = "client-crypto")]
fn chain_keys(chain: &[u8; 32]) -> ([u8; 32], [u8; 32]) {
    type HmacSha256 = Hmac<Sha256>;
    let mut next = <HmacSha256 as Mac>::new_from_slice(chain).expect("HMAC accepts any key size");
    next.update(&[2]);
    let next: [u8; 32] = next.finalize().into_bytes().into();
    let mut message =
        <HmacSha256 as Mac>::new_from_slice(chain).expect("HMAC accepts any key size");
    message.update(&[1]);
    let message: [u8; 32] = message.finalize().into_bytes().into();
    (next, message)
}

#[cfg(feature = "client-crypto")]
fn checked_dh(secret: &[u8; 32], public: &[u8; 32]) -> Result<Zeroizing<[u8; 32]>, ProtocolError> {
    let shared = Zeroizing::new(x25519(*secret, *public));
    if *shared == [0; 32] {
        return Err(error("invalid Diffie-Hellman key"));
    }
    Ok(shared)
}

fn verify_signature(
    identity: &IdentityDocument,
    payload: &[u8],
    signature: &[u8],
) -> Result<(), ProtocolError> {
    let key = VerifyingKey::from_sec1_bytes(identity.public_key())
        .map_err(|_| error("invalid identity key"))?;
    let signature =
        Signature::from_slice(signature).map_err(|_| error("invalid identity signature"))?;
    key.verify(payload, &signature)
        .map_err(|_| error("identity signature verification failed"))
}

#[cfg(feature = "client-crypto")]
fn encode_signed_identity(
    identity: &IdentityDocument,
    signature: &[u8],
) -> Result<Vec<u8>, ProtocolError> {
    let document = identity.encode();
    let mut bytes = Vec::with_capacity(document.len() + signature.len() + 4);
    put_bytes(&mut bytes, &document)?;
    put_bytes(&mut bytes, signature)?;
    Ok(bytes)
}

#[cfg(feature = "client-crypto")]
fn decode_signed_identity(bytes: &[u8]) -> Result<(IdentityDocument, Vec<u8>), ProtocolError> {
    let (document, remaining) = take_bytes(bytes)?;
    let (signature, trailing) = take_bytes(remaining)?;
    if !trailing.is_empty() || signature.len() != 64 {
        return Err(error("invalid signed identity"));
    }
    Ok((IdentityDocument::decode(document)?, signature.to_vec()))
}

#[cfg(feature = "client-crypto")]
pub(crate) fn validate_message_text(text: &str, created_at: u64) -> Result<(), ProtocolError> {
    if text.chars().count() > MAX_TEXT_CHARACTERS
        || text.len() > MAX_TEXT_BYTES
        || text.is_empty()
        || created_at > MAX_TIMESTAMP_MS
    {
        return Err(error("invalid message length"));
    }
    Ok(())
}

#[cfg(feature = "client-crypto")]
pub(crate) fn validate_message_content(
    content: &str,
    created_at: u64,
) -> Result<(), ProtocolError> {
    if content.is_empty() || content.len() > MAX_CONTENT_BYTES || created_at > MAX_TIMESTAMP_MS {
        return Err(error("invalid content length"));
    }
    Ok(())
}

#[cfg(feature = "client-crypto")]
fn padded_plaintext(text: &str, created_at: u64, version: u8) -> Result<Vec<u8>, ProtocolError> {
    padded_plaintext_with_id(text, created_at, version, random_array::<16>()?)
}

#[cfg(feature = "client-crypto")]
pub(crate) fn padded_plaintext_with_id(
    text: &str,
    created_at: u64,
    version: u8,
    message_id: [u8; 16],
) -> Result<Vec<u8>, ProtocolError> {
    let text = text.as_bytes();
    let required = 1 + 8 + 16 + 2 + text.len();
    let bucket = PADDING_BUCKETS
        .iter()
        .copied()
        .find(|size| *size >= required)
        .ok_or_else(|| error("message does not fit padding buckets"))?;
    let mut plaintext = vec![0_u8; bucket];
    plaintext[0] = version;
    plaintext[1..9].copy_from_slice(&created_at.to_be_bytes());
    plaintext[9..25].copy_from_slice(&message_id);
    plaintext[25..27].copy_from_slice(&(text.len() as u16).to_be_bytes());
    plaintext[27..27 + text.len()].copy_from_slice(text);
    getrandom::fill(&mut plaintext[27 + text.len()..])
        .map_err(|_| error("random generator unavailable"))?;
    Ok(plaintext)
}

#[cfg(feature = "client-crypto")]
fn decode_padded_plaintext(bytes: &[u8]) -> Result<DecryptedMessage, ProtocolError> {
    if !PADDING_BUCKETS.contains(&bytes.len())
        || bytes.len() < 27
        || !matches!(bytes[0], VERSION | CONTENT_VERSION)
    {
        return Err(error("invalid padded plaintext"));
    }
    let created_at = u64::from_be_bytes(fixed::<8>(&bytes[1..9], "invalid timestamp")?);
    if created_at > MAX_TIMESTAMP_MS {
        return Err(error("invalid timestamp"));
    }
    let message_id = encode(&bytes[9..25]);
    let text_len = usize::from(u16::from_be_bytes(fixed::<2>(
        &bytes[25..27],
        "invalid text length",
    )?));
    let is_content = bytes[0] == CONTENT_VERSION;
    let limit = if is_content {
        MAX_CONTENT_BYTES
    } else {
        MAX_TEXT_BYTES
    };
    if text_len > limit || 27 + text_len > bytes.len() {
        return Err(error("invalid text length"));
    }
    let text = std::str::from_utf8(&bytes[27..27 + text_len])
        .map_err(|_| error("message is not UTF-8"))?
        .to_owned();
    if (!is_content && text.chars().count() > MAX_TEXT_CHARACTERS) || text.is_empty() {
        return Err(error("invalid message length"));
    }
    let (text, content) = if is_content {
        (String::new(), Some(text))
    } else {
        (text, None)
    };
    Ok(DecryptedMessage {
        message_id,
        created_at,
        text,
        content,
    })
}

#[cfg(feature = "client-crypto")]
fn seal(
    key: &[u8; 32],
    associated_data: &[u8],
    plaintext: &[u8],
) -> Result<([u8; 12], Vec<u8>), ProtocolError> {
    let nonce = random_array()?;
    let cipher = Aes256GcmSiv::new_from_slice(key).map_err(|_| error("invalid handshake key"))?;
    let ciphertext = cipher
        .encrypt(
            &Nonce::from(nonce),
            Payload {
                msg: plaintext,
                aad: associated_data,
            },
        )
        .map_err(|_| error("cannot encrypt handshake"))?;
    Ok((nonce, ciphertext))
}

#[cfg(feature = "client-crypto")]
fn open(
    key: &[u8; 32],
    associated_data: &[u8],
    nonce: &[u8; 12],
    ciphertext: &[u8],
) -> Result<Vec<u8>, ProtocolError> {
    let cipher = Aes256GcmSiv::new_from_slice(key).map_err(|_| error("invalid handshake key"))?;
    cipher
        .decrypt(
            &Nonce::from(*nonce),
            Payload {
                msg: ciphertext,
                aad: associated_data,
            },
        )
        .map_err(|_| error("handshake authentication failed"))
}

fn put_bytes(target: &mut Vec<u8>, bytes: &[u8]) -> Result<(), ProtocolError> {
    let length = u16::try_from(bytes.len()).map_err(|_| error("field too large"))?;
    target.extend_from_slice(&length.to_be_bytes());
    target.extend_from_slice(bytes);
    Ok(())
}

#[cfg(feature = "client-crypto")]
fn take_bytes(bytes: &[u8]) -> Result<(&[u8], &[u8]), ProtocolError> {
    if bytes.len() < 2 {
        return Err(error("truncated field"));
    }
    let length = usize::from(u16::from_be_bytes([bytes[0], bytes[1]]));
    if bytes.len() < 2 + length {
        return Err(error("truncated field"));
    }
    Ok((&bytes[2..2 + length], &bytes[2 + length..]))
}

#[cfg(feature = "client-crypto")]
fn decode_handshake(frame: &str) -> Result<HandshakeFrame, ProtocolError> {
    serde_json::from_str(frame).map_err(|_| error("invalid handshake frame"))
}

#[cfg(feature = "client-crypto")]
fn encode(bytes: &[u8]) -> String {
    URL_SAFE_NO_PAD.encode(bytes)
}

#[cfg(any(feature = "client-crypto", feature = "wasm"))]
fn decode(value: &str, message: &'static str) -> Result<Vec<u8>, ProtocolError> {
    URL_SAFE_NO_PAD.decode(value).map_err(|_| error(message))
}

#[cfg(feature = "client-crypto")]
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct IdentitySnapshot {
    nickname: String,
    public_key: String,
}

#[cfg(feature = "client-crypto")]
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct PeerSkippedKeySnapshot {
    ratchet_key: String,
    message_number: u32,
    message_key: String,
}

#[cfg(feature = "client-crypto")]
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct PeerSessionSnapshot {
    version: u8,
    own: IdentitySnapshot,
    peer: IdentitySnapshot,
    session_id: String,
    root: String,
    own_secret: String,
    own_public: String,
    peer_public: String,
    sending_chain: String,
    receiving_chain: String,
    sent: u32,
    received: u32,
    previous_sent: u32,
    skipped_keys: Vec<PeerSkippedKeySnapshot>,
}

#[cfg(feature = "client-crypto")]
impl Drop for PeerSessionSnapshot {
    fn drop(&mut self) {
        self.root.zeroize();
        self.own_secret.zeroize();
        self.sending_chain.zeroize();
        self.receiving_chain.zeroize();
        for entry in &mut self.skipped_keys {
            entry.message_key.zeroize();
        }
    }
}

#[cfg(feature = "client-crypto")]
fn decrypt_ratchet_payload(
    message_key: &[u8; 32],
    nonce: &[u8; 12],
    associated_data: &[u8],
    ciphertext: &[u8],
) -> Result<DecryptedMessage, ProtocolError> {
    let cipher =
        Aes256GcmSiv::new_from_slice(message_key).map_err(|_| error("invalid message key"))?;
    let mut plaintext = cipher
        .decrypt(
            &Nonce::from(*nonce),
            Payload {
                msg: ciphertext,
                aad: associated_data,
            },
        )
        .map_err(|_| error("message authentication failed"))?;
    let result = decode_padded_plaintext(&plaintext);
    plaintext.zeroize();
    result
}

#[cfg(any(feature = "client-crypto", feature = "wasm"))]
fn decode_fixed<const N: usize>(
    value: &str,
    message: &'static str,
) -> Result<[u8; N], ProtocolError> {
    fixed(&decode(value, message)?, message)
}

#[cfg(feature = "client-crypto")]
pub(crate) fn decode_secret_fixed<const N: usize>(
    value: &str,
    message: &'static str,
) -> Result<[u8; N], ProtocolError> {
    let mut raw = decode(value, message)?;
    let parsed = fixed(&raw, message);
    raw.zeroize();
    parsed
}

fn fixed<const N: usize>(bytes: &[u8], message: &'static str) -> Result<[u8; N], ProtocolError> {
    bytes.try_into().map_err(|_| error(message))
}

#[cfg(feature = "client-crypto")]
fn random_array<const N: usize>() -> Result<[u8; N], ProtocolError> {
    let mut bytes = [0_u8; N];
    getrandom::fill(&mut bytes).map_err(|_| error("random generator unavailable"))?;
    Ok(bytes)
}

#[cfg(feature = "wasm")]
fn js_error(error: ProtocolError) -> JsValue {
    JsValue::from_str(&error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_tacitus_id_lookup_table_handles_roundtrip_aliases_case_whitespace_and_rejects_invalid()
    {
        // Given: boundary 128-bit IDs (zero, max, mixed pattern)
        let samples = [
            [0x00_u8; 16],
            [0xFF_u8; 16],
            [
                0x01, 0x23, 0x45, 0x67, 0x89, 0xAB, 0xCD, 0xEF, 0xFE, 0xDC, 0xBA, 0x98, 0x76, 0x54,
                0x32, 0x10,
            ],
        ];

        // When / Then: roundtrip, lowercase, hyphens/whitespace, and Crockford aliases (O->0, I/L->1) all match
        for raw in samples {
            let formatted = format_tacitus_id(&raw);
            assert_eq!(parse_tacitus_id(&formatted).unwrap(), raw);
            assert_eq!(
                parse_tacitus_id(&format!("  {} \n", formatted.to_ascii_lowercase())).unwrap(),
                raw
            );
            let aliased = formatted
                .replace('0', "o")
                .replace('1', "l")
                .replace('-', " ");
            assert_eq!(parse_tacitus_id(&aliased).unwrap(), raw);
            let aliased_i = formatted.replace('1', "I");
            assert_eq!(parse_tacitus_id(&aliased_i).unwrap(), raw);
        }

        // Invalid inputs: first digit > 7 (130-bit overflow), forbidden 'U', wrong length, non-ASCII
        assert!(parse_tacitus_id("80000-00000-00000-00000-000000").is_err());
        assert!(parse_tacitus_id("00000-00000-00000-00000-00000U").is_err());
        assert!(parse_tacitus_id("00000-00000-00000-00000-00000").is_err());
        assert!(parse_tacitus_id("00000-00000-00000-00000-0000000").is_err());
        assert!(parse_tacitus_id("00000-00000-00000-00000-00000é").is_err());
    }

    #[test]
    fn core_backend_protocol_surface_works_without_default_features() {
        use p256::{
            ecdsa::{Signature, SigningKey, signature::Signer},
            elliptic_curve::Generate,
        };

        // Given: an identity keypair and nonce (no wasm/client-crypto/images features needed)
        let sk = SigningKey::generate();
        let pk = sk.verifying_key().to_sec1_point(false).as_bytes().to_vec();
        let doc = IdentityDocument::new("alice", pk.clone()).unwrap();
        let peer_sk = SigningKey::generate();
        let peer_pk = peer_sk
            .verifying_key()
            .to_sec1_point(false)
            .as_bytes()
            .to_vec();
        let peer_doc = IdentityDocument::new("bob", peer_pk).unwrap();

        // When / Then: auth, reconnect receipt, nickname update, group cert, and PoW all verify
        let auth_sig: Signature = sk.sign(&authentication_payload(&doc, &[5_u8; 32]).unwrap());
        verify_authentication(&doc, &[5_u8; 32], auth_sig.to_bytes().as_slice()).unwrap();

        let rr_sig: Signature =
            sk.sign(&reconnect_receipt_payload(peer_doc.id(), doc.id()).unwrap());
        verify_reconnect_receipt(peer_doc.id(), &doc, rr_sig.to_bytes().as_slice()).unwrap();

        let nick_sig: Signature =
            sk.sign(&nickname_update_payload(doc.id(), "alice_v2", 123).unwrap());
        assert_eq!(
            verify_nickname_update(
                doc.id(),
                "alice_v2",
                123,
                &pk,
                nick_sig.to_bytes().as_slice()
            )
            .unwrap(),
            "alice_v2"
        );

        let gid = [0x5A_u8; 16];
        let gm_sig: Signature =
            sk.sign(&group_member_payload(&gid, doc.id(), peer_doc.id(), 1, "CoreRoom").unwrap());
        verify_group_member(
            &gid,
            &doc,
            peer_doc.id(),
            1,
            "CoreRoom",
            gm_sig.to_bytes().as_slice(),
        )
        .unwrap();

        let pow_nonce = solve_contact_request_pow(doc.id(), peer_doc.id(), 8).unwrap();
        assert!(verify_contact_request_pow(
            doc.id(),
            peer_doc.id(),
            u64::from(pow_nonce),
            8
        ));
    }

    #[cfg(feature = "client-crypto")]
    mod client_crypto_tests {
        use super::*;
        use p256::{
            ecdsa::{Signature, SigningKey, signature::Signer},
            elliptic_curve::Generate,
        };

        fn test_identity(nickname: &str) -> (SigningKey, IdentityDocument) {
            let key = SigningKey::generate();
            let public_key = key.verifying_key().to_sec1_point(false).as_bytes().to_vec();
            (key, IdentityDocument::new(nickname, public_key).unwrap())
        }

        fn sign_handshake(session: &mut PeerSession, key: &SigningKey) {
            let signature: Signature = key.sign(&session.signature_payload().unwrap());
            session
                .complete_signature(signature.to_bytes().as_slice())
                .unwrap();
        }

        fn connected_sessions() -> (PeerSession, PeerSession) {
            let (alice_key, alice) = test_identity("alice");
            let (bob_key, bob) = test_identity("bob");
            let mut alice_session = PeerSession::initiator(alice, bob.id()).unwrap();
            let offer = alice_session.take_outbound().unwrap();
            let mut bob_session =
                PeerSession::responder(bob, alice_session.own_id(), &offer).unwrap();
            sign_handshake(&mut bob_session, &bob_key);
            alice_session
                .receive_handshake(&bob_session.take_outbound().unwrap())
                .unwrap();
            sign_handshake(&mut alice_session, &alice_key);
            bob_session
                .receive_handshake(&alice_session.take_outbound().unwrap())
                .unwrap();
            (alice_session, bob_session)
        }

        #[test]
        fn peer_session_encrypt_with_id_preserves_exact_message_id_and_rejects_invalid_ids() {
            let (mut alice, mut bob) = connected_sessions();
            let expected_id = encode(&[0x42_u8; 16]);
            let content_id = encode(&[0x99_u8; 16]);
            let content_payload = r#"{"type":"chat.reply","replyTo":"abc","text":"risposta"}"#;

            let text_envelope = alice
                .encrypt_with_id("ciao con id", 1_777_000_000_000, &expected_id)
                .unwrap();
            let text_decrypted = bob.decrypt(&text_envelope).unwrap();
            assert_eq!(text_decrypted.message_id, expected_id);
            assert_eq!(text_decrypted.text, "ciao con id");
            assert_eq!(text_decrypted.content, None);

            let content_envelope = alice
                .encrypt_content_with_id(content_payload, 1_777_000_000_001, &content_id)
                .unwrap();
            let content_decrypted = bob.decrypt(&content_envelope).unwrap();
            assert_eq!(content_decrypted.message_id, content_id);
            assert_eq!(content_decrypted.text, "");
            assert_eq!(content_decrypted.content.as_deref(), Some(content_payload));

            let short_id = encode(&[1_u8; 15]);
            let long_id = encode(&[1_u8; 17]);
            assert!(alice.encrypt_with_id("ciao", 1, &short_id).is_err());
            assert!(alice.encrypt_with_id("ciao", 1, &long_id).is_err());
            assert!(alice.encrypt_with_id("ciao", 1, "not!base64url==").is_err());
            assert!(
                alice
                    .encrypt_content_with_id(content_payload, 1, &short_id)
                    .is_err()
            );
            assert!(
                alice
                    .encrypt_content_with_id(content_payload, 1, &long_id)
                    .is_err()
            );
            assert!(
                alice
                    .encrypt_content_with_id(content_payload, 1, "")
                    .is_err()
            );

            let after_error = alice.encrypt("dopo errore", 1_777_000_000_002).unwrap();
            assert_eq!(bob.decrypt(&after_error).unwrap().text, "dopo errore");
        }

        #[test]
        fn peer_session_decrypt_fast_path_preserves_atomicity_out_of_order_and_dh_ratchet() {
            // Given: a ready session with a burst of in-order messages, tampered frames, out-of-order skips, and DH turns
            let (mut alice, mut bob) = connected_sessions();

            // When: decrypting an in-order burst and injecting a tampered ciphertext mid-stream
            let m0 = alice.encrypt("msg-0", 1_777_000_000_000).unwrap();
            let m1 = alice.encrypt("msg-1", 1_777_000_000_001).unwrap();
            let m2 = alice.encrypt("msg-2", 1_777_000_000_002).unwrap();
            let m3 = alice.encrypt("msg-3", 1_777_000_000_003).unwrap();

            assert_eq!(bob.decrypt(&m0).unwrap().text, "msg-0");

            // Tamper ciphertext of m1 on the in-order fast path
            let mut tampered: serde_json::Value = serde_json::from_str(&m1).unwrap();
            let mut raw_ct = decode(tampered["ciphertext"].as_str().unwrap(), "ct").unwrap();
            raw_ct[0] ^= 0xFF;
            tampered["ciphertext"] = serde_json::Value::String(encode(&raw_ct));
            assert!(bob.decrypt(&tampered.to_string()).is_err());

            // Then: ratchet state was NOT corrupted by failed fast-path decryption; genuine m1 still decrypts
            assert_eq!(bob.decrypt(&m1).unwrap().text, "msg-1");
            // Replay of m1 is rejected on the fast path
            assert!(bob.decrypt(&m1).is_err());

            // Out-of-order delivery on same chain (m3 before m2) + tampered m3 check + DH ratchet turn
            let mut tampered_m3: serde_json::Value = serde_json::from_str(&m3).unwrap();
            let mut raw_ct3 = decode(tampered_m3["ciphertext"].as_str().unwrap(), "ct").unwrap();
            raw_ct3[0] ^= 0x01;
            tampered_m3["ciphertext"] = serde_json::Value::String(encode(&raw_ct3));
            assert!(bob.decrypt(&tampered_m3.to_string()).is_err());

            assert_eq!(bob.decrypt(&m3).unwrap().text, "msg-3");
            assert_eq!(bob.decrypt(&m2).unwrap().text, "msg-2");

            // DH ratchet turn (Bob replies -> Alice decrypts -> Alice replies -> Bob decrypts)
            let b0 = bob.encrypt("bob-reply", 1_777_000_000_010).unwrap();
            assert_eq!(alice.decrypt(&b0).unwrap().text, "bob-reply");
            let a_after = alice.encrypt("alice-turn-2", 1_777_000_000_011).unwrap();
            assert_eq!(bob.decrypt(&a_after).unwrap().text, "alice-turn-2");
        }
    }
}
