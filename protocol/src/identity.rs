use p256::ecdsa::{Signature, VerifyingKey, signature::Verifier};
use sha2::{Digest, Sha256};
#[cfg(feature = "wasm")]
use wasm_bindgen::prelude::*;

use crate::{
    ProtocolError,
    codec::{fixed, put_bytes},
    error,
};

pub(crate) const VERSION: u8 = 2;
const MAX_NICKNAME_BYTES: usize = 24;
/// Maximum timestamp representable losslessly in JavaScript (`Number.MAX_SAFE_INTEGER`) and SQLite `i64`.
pub const MAX_SAFE_INTEGER: u64 = 9_007_199_254_740_991;
const ID_DOMAIN: &[u8] = b"tacitus/id/v2\0";
const AUTH_DOMAIN: &[u8] = b"tacitus/auth/v2\0";
const RECONNECT_DOMAIN: &[u8] = b"tacitus/reconnect/v1\0";
const NICKNAME_UPDATE_DOMAIN: &[u8] = b"tacitus/nickname/v1\0";
const CONTACT_REQUEST_POW_DOMAIN: &[u8] = b"tacitus/contact-request-pow/v1\0";
pub const CONTACT_REQUEST_POW_BITS: u8 = 16;
const MAX_POW_BITS: u8 = 24;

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

    pub(crate) fn encode(&self) -> Vec<u8> {
        encode_identity_fields(&self.nickname, &self.public_key)
    }

    #[cfg(feature = "client-crypto")]
    pub(crate) fn decode(bytes: &[u8]) -> Result<Self, ProtocolError> {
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

pub(crate) fn verify_signature(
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::groups::{group_member_payload, verify_group_member};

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
}
