#[cfg(feature = "client-crypto")]
use aes_gcm_siv::{
    Aes256GcmSiv, KeyInit, Nonce,
    aead::{Aead, Payload},
};
#[cfg(feature = "client-crypto")]
use p256::{
    ecdsa::{
        Signature, SigningKey, VerifyingKey,
        signature::{MultipartSigner, MultipartVerifier},
    },
    elliptic_curve::zeroize::Zeroize,
};
#[cfg(feature = "client-crypto")]
use serde::{Deserialize, Serialize};
#[cfg(feature = "client-crypto")]
use std::collections::BTreeMap;
#[cfg(feature = "wasm")]
use wasm_bindgen::prelude::*;

#[cfg(feature = "wasm")]
use crate::js_error;
#[cfg(feature = "client-crypto")]
use crate::{
    CONTENT_VERSION, DecryptedMessage, PADDING_BUCKETS, VERSION, chain_keys, decode, decode_fixed,
    decode_padded_plaintext, decode_secret_fixed, encode, padded_plaintext,
    padded_plaintext_with_id, random_array, validate_message_content, validate_message_text,
};
use crate::{
    IdentityDocument, ProtocolError, error, fixed, format_tacitus_id, parse_tacitus_id,
    verify_signature,
};

pub const MIN_GROUP_NAME_CHARS: usize = 3;
pub const MAX_GROUP_NAME_CHARS: usize = 32;
#[cfg(feature = "client-crypto")]
const STATE_VERSION: u8 = 1;
#[cfg(feature = "client-crypto")]
const MAX_SKIP: u32 = 64;
const GROUP_MEMBER_DOMAIN: &[u8] = b"tacitus/group-member/v1\0";
const GROUP_REVOKE_DOMAIN: &[u8] = b"tacitus/group-revoke/v1\0";
const GROUP_DISSOLVE_DOMAIN: &[u8] = b"tacitus/group-dissolve/v1\0";
#[cfg(feature = "client-crypto")]
const GROUP_MSG_DOMAIN: &[u8] = b"tacitus/group-msg/v1\0";

/// Generates a random 128-bit Group ID formatted in Crockford Base32 (`5-5-5-5-6`).
#[cfg(feature = "client-crypto")]
pub fn generate_group_id() -> Result<String, ProtocolError> {
    let id = random_array::<16>()?;
    Ok(format_group_id(&id))
}

/// Formats a 16-byte Group ID in Crockford Base32 (`5-5-5-5-6`).
pub fn format_group_id(id: &[u8; 16]) -> String {
    format_tacitus_id(id)
}

/// Parses a Crockford Base32 Group ID string into its 16-byte representation.
pub fn parse_group_id(value: &str) -> Result<[u8; 16], ProtocolError> {
    parse_tacitus_id(value).map_err(|_| error("invalid Group ID"))
}

/// Trims and validates a group name (`3..=32` printable characters, no control characters).
pub fn normalize_group_name(name: &str) -> Result<String, ProtocolError> {
    let trimmed = name.trim();
    let char_count = trimmed.chars().count();
    if !(MIN_GROUP_NAME_CHARS..=MAX_GROUP_NAME_CHARS).contains(&char_count)
        || !trimmed.chars().all(|character| {
            !character.is_control() && (character == ' ' || !character.is_whitespace())
        })
    {
        return Err(error("invalid group name"));
    }
    Ok(trimmed.to_owned())
}

/// Builds the canonical membership certificate payload signed by the group creator.
pub fn group_member_payload(
    group_id: &[u8],
    creator_id: &[u8],
    member_id: &[u8],
    epoch: u64,
    group_name: &str,
) -> Result<Vec<u8>, ProtocolError> {
    check_epoch(epoch)?;
    let group_id = fixed::<16>(group_id, "invalid Group ID")?;
    let creator_id = fixed::<16>(creator_id, "invalid creator identity")?;
    let member_id = fixed::<16>(member_id, "invalid member identity")?;
    let normalized_name = normalize_group_name(group_name)?;
    let name_bytes = normalized_name.as_bytes();
    let name_len = u8::try_from(name_bytes.len()).map_err(|_| error("invalid group name"))?;

    let mut payload = Vec::with_capacity(GROUP_MEMBER_DOMAIN.len() + 48 + 8 + 1 + name_bytes.len());
    payload.extend_from_slice(GROUP_MEMBER_DOMAIN);
    payload.extend_from_slice(&group_id);
    payload.extend_from_slice(&creator_id);
    payload.extend_from_slice(&member_id);
    payload.extend_from_slice(&epoch.to_be_bytes());
    payload.push(name_len);
    payload.extend_from_slice(name_bytes);
    Ok(payload)
}

/// Verifies a creator-signed group membership certificate.
pub fn verify_group_member(
    group_id: &[u8],
    creator: &IdentityDocument,
    member_id: &[u8],
    epoch: u64,
    group_name: &str,
    signature: &[u8],
) -> Result<(), ProtocolError> {
    let payload = group_member_payload(group_id, creator.id(), member_id, epoch, group_name)?;
    verify_signature(creator, &payload, signature)
}

/// Builds the canonical member revocation payload signed by the group creator.
pub fn group_revoke_payload(
    group_id: &[u8],
    creator_id: &[u8],
    revoked_member_id: &[u8],
    epoch: u64,
) -> Result<Vec<u8>, ProtocolError> {
    check_epoch(epoch)?;
    let group_id = fixed::<16>(group_id, "invalid Group ID")?;
    let creator_id = fixed::<16>(creator_id, "invalid creator identity")?;
    let revoked_member_id = fixed::<16>(revoked_member_id, "invalid member identity")?;
    if creator_id == revoked_member_id {
        return Err(error("creator cannot revoke itself"));
    }
    let mut payload = Vec::with_capacity(GROUP_REVOKE_DOMAIN.len() + 48 + 8);
    payload.extend_from_slice(GROUP_REVOKE_DOMAIN);
    payload.extend_from_slice(&group_id);
    payload.extend_from_slice(&creator_id);
    payload.extend_from_slice(&revoked_member_id);
    payload.extend_from_slice(&epoch.to_be_bytes());
    Ok(payload)
}

/// Verifies a creator-signed group member revocation certificate.
pub fn verify_group_revoke(
    group_id: &[u8],
    creator: &IdentityDocument,
    revoked_member_id: &[u8],
    epoch: u64,
    signature: &[u8],
) -> Result<(), ProtocolError> {
    let payload = group_revoke_payload(group_id, creator.id(), revoked_member_id, epoch)?;
    verify_signature(creator, &payload, signature)
}

/// Builds the canonical group dissolution payload signed by the group creator.
pub fn group_dissolve_payload(
    group_id: &[u8],
    creator_id: &[u8],
) -> Result<Vec<u8>, ProtocolError> {
    let group_id = fixed::<16>(group_id, "invalid Group ID")?;
    let creator_id = fixed::<16>(creator_id, "invalid creator identity")?;
    let mut payload = Vec::with_capacity(GROUP_DISSOLVE_DOMAIN.len() + 32);
    payload.extend_from_slice(GROUP_DISSOLVE_DOMAIN);
    payload.extend_from_slice(&group_id);
    payload.extend_from_slice(&creator_id);
    Ok(payload)
}

/// Verifies a creator-signed group dissolution certificate.
pub fn verify_group_dissolve(
    group_id: &[u8],
    creator: &IdentityDocument,
    signature: &[u8],
) -> Result<(), ProtocolError> {
    let payload = group_dissolve_payload(group_id, creator.id())?;
    verify_signature(creator, &payload, signature)
}

/// Per-group sending chain state and ephemeral P-256 signing key for Sender Keys.
#[cfg(feature = "client-crypto")]
#[cfg_attr(feature = "wasm", wasm_bindgen)]
pub struct GroupSenderKey {
    group_id: [u8; 16],
    sender_id: [u8; 16],
    key_id: [u8; 16],
    chain_key: [u8; 32],
    iteration: u32,
    signing_key: SigningKey,
}

#[cfg(feature = "client-crypto")]
impl Drop for GroupSenderKey {
    fn drop(&mut self) {
        self.chain_key.zeroize();
    }
}

#[cfg(feature = "client-crypto")]
impl GroupSenderKey {
    /// Creates a fresh Sender Key with random `key_id`, `chain_key`, `iteration = 0`, and ephemeral P-256 signing key.
    pub fn new(group_id: &[u8], sender_id: &[u8]) -> Result<Self, ProtocolError> {
        let group_id = fixed::<16>(group_id, "invalid Group ID")?;
        let sender_id = fixed::<16>(sender_id, "invalid sender identity")?;
        let key_id = random_array::<16>()?;
        let chain_key = random_array::<32>()?;
        let signing_key = generate_ephemeral_signing_key()?;
        Ok(Self {
            group_id,
            sender_id,
            key_id,
            chain_key,
            iteration: 0,
            signing_key,
        })
    }

    pub fn group_id(&self) -> &[u8; 16] {
        &self.group_id
    }

    pub fn sender_id(&self) -> &[u8; 16] {
        &self.sender_id
    }

    pub fn key_id(&self) -> &[u8; 16] {
        &self.key_id
    }

    pub fn iteration(&self) -> u32 {
        self.iteration
    }

    /// Serializes the current sender chain state and verifying key for pairwise distribution.
    pub fn distribution_json(&self) -> Result<String, ProtocolError> {
        let signing_public = self
            .signing_key
            .verifying_key()
            .to_sec1_point(false)
            .as_bytes()
            .to_vec();
        let mut distribution = SenderKeyDistribution {
            group_id: format_group_id(&self.group_id),
            sender_id: format_tacitus_id(&self.sender_id),
            key_id: encode(&self.key_id),
            chain_key: encode(&self.chain_key),
            iteration: self.iteration,
            signing_public: encode(&signing_public),
        };
        let encoded = serde_json::to_string(&distribution);
        distribution.chain_key.zeroize();
        encoded.map_err(|_| error("cannot encode sender key distribution"))
    }

    /// Serializes the full sender key state (including signing secret) for encrypted local persistence.
    pub fn export_state_json(&self) -> Result<String, ProtocolError> {
        let mut signing_bytes = self.signing_key.to_bytes();
        let snapshot = GroupSenderKeySnapshot {
            version: STATE_VERSION,
            group_id: format_group_id(&self.group_id),
            sender_id: format_tacitus_id(&self.sender_id),
            key_id: encode(&self.key_id),
            chain_key: encode(&self.chain_key),
            iteration: self.iteration,
            signing_secret: encode(signing_bytes.as_slice()),
        };
        signing_bytes.zeroize();
        serde_json::to_string(&snapshot).map_err(|_| error("cannot encode sender key state"))
    }

    /// Restores a sender key from a persisted state snapshot after verifying group and sender bindings.
    pub fn import_state_json(
        group_id: &[u8],
        sender_id: &[u8],
        json: &str,
    ) -> Result<Self, ProtocolError> {
        let group_id = fixed::<16>(group_id, "invalid Group ID")?;
        let sender_id = fixed::<16>(sender_id, "invalid sender identity")?;
        let snapshot: GroupSenderKeySnapshot =
            serde_json::from_str(json).map_err(|_| error("invalid sender key state"))?;
        if snapshot.version != STATE_VERSION {
            return Err(error("unsupported sender key state version"));
        }
        if parse_group_id(&snapshot.group_id)? != group_id
            || parse_tacitus_id(&snapshot.sender_id)? != sender_id
        {
            return Err(error("sender key belongs to another group or member"));
        }
        let key_id = decode_fixed::<16>(&snapshot.key_id, "invalid sender key id")?;
        let mut chain_key = decode_secret_fixed::<32>(&snapshot.chain_key, "invalid chain key")?;
        let mut signing_bytes =
            match decode_secret_fixed::<32>(&snapshot.signing_secret, "invalid sender signing key")
            {
                Ok(bytes) => bytes,
                Err(err) => {
                    chain_key.zeroize();
                    return Err(err);
                }
            };
        let signing_result = SigningKey::from_slice(&signing_bytes);
        signing_bytes.zeroize();
        let signing_key = match signing_result {
            Ok(key) => key,
            Err(_) => {
                chain_key.zeroize();
                return Err(error("invalid sender signing key"));
            }
        };
        Ok(Self {
            group_id,
            sender_id,
            key_id,
            chain_key,
            iteration: snapshot.iteration,
            signing_key,
        })
    }

    /// Encrypts and signs a single padded group message, advancing and zeroizing the previous chain key.
    pub fn encrypt(&mut self, text: &str, created_at: u64) -> Result<String, ProtocolError> {
        validate_message_text(text, created_at)?;
        self.encrypt_group_plaintext(padded_plaintext(text, created_at, VERSION)?)
    }

    /// Encrypts and signs a single padded group message bound to an explicit 16-byte base64url `message_id`.
    pub fn encrypt_with_id(
        &mut self,
        text: &str,
        created_at: u64,
        message_id: &str,
    ) -> Result<String, ProtocolError> {
        validate_message_text(text, created_at)?;
        let message_id = decode_fixed::<16>(message_id, "invalid message id")?;
        self.encrypt_group_plaintext(padded_plaintext_with_id(
            text, created_at, VERSION, message_id,
        )?)
    }

    /// Encrypts and signs a structured content payload (`CONTENT_VERSION`) for the group.
    pub fn encrypt_content(
        &mut self,
        content: &str,
        created_at: u64,
    ) -> Result<String, ProtocolError> {
        validate_message_content(content, created_at)?;
        self.encrypt_group_plaintext(padded_plaintext(content, created_at, CONTENT_VERSION)?)
    }

    /// Encrypts and signs a structured content payload (`CONTENT_VERSION`) bound to an explicit 16-byte base64url `message_id`.
    pub fn encrypt_content_with_id(
        &mut self,
        content: &str,
        created_at: u64,
        message_id: &str,
    ) -> Result<String, ProtocolError> {
        validate_message_content(content, created_at)?;
        let message_id = decode_fixed::<16>(message_id, "invalid message id")?;
        self.encrypt_group_plaintext(padded_plaintext_with_id(
            content,
            created_at,
            CONTENT_VERSION,
            message_id,
        )?)
    }

    fn encrypt_group_plaintext(&mut self, mut plaintext: Vec<u8>) -> Result<String, ProtocolError> {
        let result = (|| {
            let next_iteration = self
                .iteration
                .checked_add(1)
                .ok_or_else(|| error("sender key iteration exhausted"))?;
            let bucket = plaintext.len() as u32;
            let nonce = random_array::<12>()?;
            let header = GroupMessageHeader {
                group_id: format_group_id(&self.group_id),
                sender_id: format_tacitus_id(&self.sender_id),
                key_id: encode(&self.key_id),
                iteration: self.iteration,
                bucket,
                nonce: encode(&nonce),
            };
            let associated_data = header.associated_data()?;
            let (mut next_chain, mut message_key) = chain_keys(&self.chain_key);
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
                    return Err(error("cannot encrypt group message"));
                }
            };
            let signature: Signature = match self
                .signing_key
                .try_multipart_sign(&[&associated_data, &ciphertext])
            {
                Ok(signature) => signature,
                Err(_) => {
                    next_chain.zeroize();
                    return Err(error("cannot sign group message"));
                }
            };
            let body = match serde_json::to_string(&GroupMessageEnvelope {
                header,
                ciphertext: encode(&ciphertext),
                signature: encode(signature.to_bytes().as_slice()),
            }) {
                Ok(body) => body,
                Err(_) => {
                    next_chain.zeroize();
                    return Err(error("cannot encode group message"));
                }
            };
            self.chain_key.zeroize();
            self.chain_key = next_chain;
            next_chain.zeroize();
            self.iteration = next_iteration;
            Ok(body)
        })();
        plaintext.zeroize();
        result
    }

    /// Returns the raw ciphertext byte length (padded bucket + 16-byte AEAD tag) for an encrypted group body.
    pub fn encrypted_body_len(body: &str) -> Result<usize, ProtocolError> {
        let envelope: GroupMessageEnvelope =
            serde_json::from_str(body).map_err(|_| error("invalid group message envelope"))?;
        Ok(decode(&envelope.ciphertext, "invalid ciphertext")?.len())
    }
}

/// Per-sender receiving chain state for verifying and decrypting Sender Key group messages.
#[cfg(feature = "client-crypto")]
#[cfg_attr(feature = "wasm", wasm_bindgen)]
pub struct GroupReceiverKey {
    group_id: [u8; 16],
    sender_id: [u8; 16],
    key_id: [u8; 16],
    chain_key: [u8; 32],
    iteration: u32,
    signing_public: VerifyingKey,
    skipped_keys: BTreeMap<u32, [u8; 32]>,
}

#[cfg(feature = "client-crypto")]
impl Drop for GroupReceiverKey {
    fn drop(&mut self) {
        self.chain_key.zeroize();
        for key in self.skipped_keys.values_mut() {
            key.zeroize();
        }
    }
}

#[cfg(feature = "client-crypto")]
impl GroupReceiverKey {
    /// Initializes a receiver key from a pairwise-authenticated sender key distribution packet.
    pub fn from_distribution_json(
        group_id: &[u8],
        sender_id: &[u8],
        json: &str,
    ) -> Result<Self, ProtocolError> {
        let group_id = fixed::<16>(group_id, "invalid Group ID")?;
        let sender_id = fixed::<16>(sender_id, "invalid sender identity")?;
        let mut distribution: SenderKeyDistribution =
            serde_json::from_str(json).map_err(|_| error("invalid sender key distribution"))?;
        let result = (|| {
            if parse_group_id(&distribution.group_id)? != group_id
                || parse_tacitus_id(&distribution.sender_id)? != sender_id
            {
                return Err(error("sender key belongs to another group or member"));
            }
            let key_id = decode_fixed::<16>(&distribution.key_id, "invalid sender key id")?;
            let chain_key =
                decode_secret_fixed::<32>(&distribution.chain_key, "invalid chain key")?;
            let signing_public = decode_signing_public(&distribution.signing_public)?;
            Ok(Self {
                group_id,
                sender_id,
                key_id,
                chain_key,
                iteration: distribution.iteration,
                signing_public,
                skipped_keys: BTreeMap::new(),
            })
        })();
        distribution.chain_key.zeroize();
        result
    }

    pub fn group_id(&self) -> &[u8; 16] {
        &self.group_id
    }

    pub fn sender_id(&self) -> &[u8; 16] {
        &self.sender_id
    }

    pub fn key_id(&self) -> &[u8; 16] {
        &self.key_id
    }

    pub fn iteration(&self) -> u32 {
        self.iteration
    }

    /// Serializes the receiver key state (including bounded `skipped_keys`) for encrypted local persistence.
    pub fn export_state_json(&self) -> Result<String, ProtocolError> {
        let signing_public = self.signing_public.to_sec1_point(false).as_bytes().to_vec();
        let snapshot = GroupReceiverKeySnapshot {
            version: STATE_VERSION,
            group_id: format_group_id(&self.group_id),
            sender_id: format_tacitus_id(&self.sender_id),
            key_id: encode(&self.key_id),
            chain_key: encode(&self.chain_key),
            iteration: self.iteration,
            signing_public: encode(&signing_public),
            skipped_keys: self
                .skipped_keys
                .iter()
                .map(|(iteration, message_key)| GroupSkippedKeySnapshot {
                    iteration: *iteration,
                    message_key: encode(message_key),
                })
                .collect(),
        };
        serde_json::to_string(&snapshot).map_err(|_| error("cannot encode receiver key state"))
    }

    /// Restores a receiver key from a persisted state snapshot after verifying bindings and invariants.
    pub fn import_state_json(
        group_id: &[u8],
        sender_id: &[u8],
        json: &str,
    ) -> Result<Self, ProtocolError> {
        let group_id = fixed::<16>(group_id, "invalid Group ID")?;
        let sender_id = fixed::<16>(sender_id, "invalid sender identity")?;
        let snapshot: GroupReceiverKeySnapshot =
            serde_json::from_str(json).map_err(|_| error("invalid receiver key state"))?;
        if snapshot.version != STATE_VERSION {
            return Err(error("unsupported receiver key state version"));
        }
        if parse_group_id(&snapshot.group_id)? != group_id
            || parse_tacitus_id(&snapshot.sender_id)? != sender_id
        {
            return Err(error("sender key belongs to another group or member"));
        }
        if snapshot.skipped_keys.len() > MAX_SKIP as usize {
            return Err(error("excessive skipped group messages in state"));
        }
        let key_id = decode_fixed::<16>(&snapshot.key_id, "invalid sender key id")?;
        let signing_public = decode_signing_public(&snapshot.signing_public)?;
        let chain_key = decode_secret_fixed::<32>(&snapshot.chain_key, "invalid chain key")?;
        let mut receiver = Self {
            group_id,
            sender_id,
            key_id,
            chain_key,
            iteration: snapshot.iteration,
            signing_public,
            skipped_keys: BTreeMap::new(),
        };
        for entry in &snapshot.skipped_keys {
            if entry.iteration >= snapshot.iteration {
                return Err(error("invalid skipped group message iteration"));
            }
            if receiver.skipped_keys.contains_key(&entry.iteration) {
                return Err(error("duplicate skipped group message key"));
            }
            let message_key = decode_secret_fixed::<32>(&entry.message_key, "invalid message key")?;
            receiver.skipped_keys.insert(entry.iteration, message_key);
        }
        Ok(receiver)
    }

    /// Verifies the ephemeral P-256 signature, rejects replay or excessive skip (`> 64`), and decrypts the message.
    pub fn decrypt(&mut self, body: &str) -> Result<DecryptedMessage, ProtocolError> {
        let envelope: GroupMessageEnvelope =
            serde_json::from_str(body).map_err(|_| error("invalid group message envelope"))?;
        if parse_group_id(&envelope.header.group_id)? != self.group_id
            || parse_tacitus_id(&envelope.header.sender_id)? != self.sender_id
            || decode_fixed::<16>(&envelope.header.key_id, "invalid sender key id")? != self.key_id
        {
            return Err(error("group message belongs to another sender key"));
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
        let signature_bytes = decode_fixed::<64>(&envelope.signature, "invalid message signature")?;
        let signature = Signature::from_slice(&signature_bytes)
            .map_err(|_| error("invalid message signature"))?;
        self.signing_public
            .multipart_verify(&[&associated_data, &ciphertext], &signature)
            .map_err(|_| error("group message signature verification failed"))?;

        let msg_iter = envelope.header.iteration;
        if msg_iter < self.iteration {
            let Some(mut msg_key) = self.skipped_keys.get(&msg_iter).copied() else {
                return Err(error("out-of-order or replayed group message"));
            };
            let decrypted = decrypt_group_payload(&msg_key, &nonce, &associated_data, &ciphertext);
            msg_key.zeroize();
            let message = decrypted?;
            if let Some(mut consumed) = self.skipped_keys.remove(&msg_iter) {
                consumed.zeroize();
            }
            return Ok(message);
        }

        let skip = msg_iter - self.iteration;
        if skip > MAX_SKIP {
            return Err(error("excessive skipped group messages"));
        }
        let next_iteration = msg_iter
            .checked_add(1)
            .ok_or_else(|| error("sender key iteration exhausted"))?;

        let mut candidate_chain = self.chain_key;
        let mut newly_skipped = Vec::with_capacity(skip as usize);
        let mut iter = self.iteration;
        while iter < msg_iter {
            let (mut next_chain, msg_key) = chain_keys(&candidate_chain);
            candidate_chain.zeroize();
            candidate_chain = next_chain;
            next_chain.zeroize();
            newly_skipped.push((iter, msg_key));
            iter += 1;
        }
        let (mut next_chain, mut message_key) = chain_keys(&candidate_chain);
        candidate_chain.zeroize();
        candidate_chain = next_chain;
        next_chain.zeroize();

        let decrypted = decrypt_group_payload(&message_key, &nonce, &associated_data, &ciphertext);
        message_key.zeroize();
        let message = match decrypted {
            Ok(message) => message,
            Err(err) => {
                candidate_chain.zeroize();
                for (_, mut skipped_key) in newly_skipped {
                    skipped_key.zeroize();
                }
                return Err(err);
            }
        };

        self.chain_key.zeroize();
        self.chain_key = candidate_chain;
        candidate_chain.zeroize();
        self.iteration = next_iteration;
        for (skipped_iter, skipped_key) in newly_skipped {
            self.skipped_keys.insert(skipped_iter, skipped_key);
        }
        while self.skipped_keys.len() > MAX_SKIP as usize {
            if let Some((_, mut evicted)) = self.skipped_keys.pop_first() {
                evicted.zeroize();
            }
        }
        Ok(message)
    }
}

#[cfg(all(feature = "wasm", feature = "client-crypto"))]
#[wasm_bindgen(js_name = generateGroupId)]
pub fn wasm_generate_group_id() -> Result<String, JsValue> {
    generate_group_id().map_err(js_error)
}

#[cfg(feature = "wasm")]
#[wasm_bindgen(js_name = formatGroupId)]
pub fn wasm_format_group_id(id: &[u8]) -> Result<String, JsValue> {
    let id = fixed::<16>(id, "invalid Group ID").map_err(js_error)?;
    Ok(format_group_id(&id))
}

#[cfg(feature = "wasm")]
#[wasm_bindgen(js_name = parseGroupId)]
pub fn wasm_parse_group_id(value: &str) -> Result<Vec<u8>, JsValue> {
    parse_group_id(value)
        .map(|id| id.to_vec())
        .map_err(js_error)
}

#[cfg(feature = "wasm")]
#[wasm_bindgen(js_name = normalizeGroupName)]
pub fn wasm_normalize_group_name(name: &str) -> Result<String, JsValue> {
    normalize_group_name(name).map_err(js_error)
}

#[cfg(feature = "wasm")]
#[wasm_bindgen(js_name = groupMemberPayload)]
pub fn wasm_group_member_payload(
    group_id: &str,
    creator_id: &str,
    member_id: &str,
    epoch: u64,
    group_name: &str,
) -> Result<Vec<u8>, JsValue> {
    let group_id = parse_group_id(group_id).map_err(js_error)?;
    let creator_id = parse_tacitus_id(creator_id).map_err(js_error)?;
    let member_id = parse_tacitus_id(member_id).map_err(js_error)?;
    group_member_payload(&group_id, &creator_id, &member_id, epoch, group_name).map_err(js_error)
}

#[cfg(feature = "wasm")]
#[wasm_bindgen(js_name = verifyGroupMember)]
pub fn wasm_verify_group_member(
    group_id: &str,
    creator: &IdentityDocument,
    member_id: &str,
    epoch: u64,
    group_name: &str,
    signature: &[u8],
) -> Result<(), JsValue> {
    let group_id = parse_group_id(group_id).map_err(js_error)?;
    let member_id = parse_tacitus_id(member_id).map_err(js_error)?;
    verify_group_member(&group_id, creator, &member_id, epoch, group_name, signature)
        .map_err(js_error)
}

#[cfg(feature = "wasm")]
#[wasm_bindgen(js_name = groupRevokePayload)]
pub fn wasm_group_revoke_payload(
    group_id: &str,
    creator_id: &str,
    revoked_member_id: &str,
    epoch: u64,
) -> Result<Vec<u8>, JsValue> {
    let group_id = parse_group_id(group_id).map_err(js_error)?;
    let creator_id = parse_tacitus_id(creator_id).map_err(js_error)?;
    let revoked_member_id = parse_tacitus_id(revoked_member_id).map_err(js_error)?;
    group_revoke_payload(&group_id, &creator_id, &revoked_member_id, epoch).map_err(js_error)
}

#[cfg(feature = "wasm")]
#[wasm_bindgen(js_name = verifyGroupRevoke)]
pub fn wasm_verify_group_revoke(
    group_id: &str,
    creator: &IdentityDocument,
    revoked_member_id: &str,
    epoch: u64,
    signature: &[u8],
) -> Result<(), JsValue> {
    let group_id = parse_group_id(group_id).map_err(js_error)?;
    let revoked_member_id = parse_tacitus_id(revoked_member_id).map_err(js_error)?;
    verify_group_revoke(&group_id, creator, &revoked_member_id, epoch, signature).map_err(js_error)
}

#[cfg(feature = "wasm")]
#[wasm_bindgen(js_name = groupDissolvePayload)]
pub fn wasm_group_dissolve_payload(group_id: &str, creator_id: &str) -> Result<Vec<u8>, JsValue> {
    let group_id = parse_group_id(group_id).map_err(js_error)?;
    let creator_id = parse_tacitus_id(creator_id).map_err(js_error)?;
    group_dissolve_payload(&group_id, &creator_id).map_err(js_error)
}

#[cfg(feature = "wasm")]
#[wasm_bindgen(js_name = verifyGroupDissolve)]
pub fn wasm_verify_group_dissolve(
    group_id: &str,
    creator: &IdentityDocument,
    signature: &[u8],
) -> Result<(), JsValue> {
    let group_id = parse_group_id(group_id).map_err(js_error)?;
    verify_group_dissolve(&group_id, creator, signature).map_err(js_error)
}

#[cfg(all(feature = "wasm", feature = "client-crypto"))]
#[wasm_bindgen]
impl GroupSenderKey {
    #[wasm_bindgen(constructor)]
    pub fn wasm_new(group_id: &str, sender_id: &str) -> Result<GroupSenderKey, JsValue> {
        let group_id = parse_group_id(group_id).map_err(js_error)?;
        let sender_id = parse_tacitus_id(sender_id).map_err(js_error)?;
        Self::new(&group_id, &sender_id).map_err(js_error)
    }

    #[wasm_bindgen(getter, js_name = groupId)]
    pub fn wasm_group_id(&self) -> String {
        format_group_id(&self.group_id)
    }

    #[wasm_bindgen(getter, js_name = senderId)]
    pub fn wasm_sender_id(&self) -> String {
        format_tacitus_id(&self.sender_id)
    }

    #[wasm_bindgen(getter, js_name = iteration)]
    pub fn wasm_iteration(&self) -> u32 {
        self.iteration
    }

    #[wasm_bindgen(js_name = keyId)]
    pub fn wasm_key_id(&self) -> String {
        encode(&self.key_id)
    }

    #[wasm_bindgen(js_name = distributionJson)]
    pub fn wasm_distribution_json(&self) -> Result<String, JsValue> {
        self.distribution_json().map_err(js_error)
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

    #[wasm_bindgen(js_name = exportStateJson)]
    pub fn wasm_export_state_json(&self) -> Result<String, JsValue> {
        self.export_state_json().map_err(js_error)
    }

    #[wasm_bindgen(js_name = importStateJson)]
    pub fn wasm_import_state_json(
        group_id: &str,
        sender_id: &str,
        json: &str,
    ) -> Result<GroupSenderKey, JsValue> {
        let group_id = parse_group_id(group_id).map_err(js_error)?;
        let sender_id = parse_tacitus_id(sender_id).map_err(js_error)?;
        Self::import_state_json(&group_id, &sender_id, json).map_err(js_error)
    }
}

#[cfg(all(feature = "wasm", feature = "client-crypto"))]
#[wasm_bindgen]
impl GroupReceiverKey {
    #[wasm_bindgen(js_name = fromDistributionJson)]
    pub fn wasm_from_distribution_json(
        group_id: &str,
        sender_id: &str,
        json: &str,
    ) -> Result<GroupReceiverKey, JsValue> {
        let group_id = parse_group_id(group_id).map_err(js_error)?;
        let sender_id = parse_tacitus_id(sender_id).map_err(js_error)?;
        Self::from_distribution_json(&group_id, &sender_id, json).map_err(js_error)
    }

    #[wasm_bindgen(getter, js_name = groupId)]
    pub fn wasm_group_id(&self) -> String {
        format_group_id(&self.group_id)
    }

    #[wasm_bindgen(getter, js_name = senderId)]
    pub fn wasm_sender_id(&self) -> String {
        format_tacitus_id(&self.sender_id)
    }

    #[wasm_bindgen(getter, js_name = iteration)]
    pub fn wasm_iteration(&self) -> u32 {
        self.iteration
    }

    #[wasm_bindgen(js_name = keyId)]
    pub fn wasm_key_id(&self) -> String {
        encode(&self.key_id)
    }

    #[wasm_bindgen(js_name = decrypt)]
    pub fn wasm_decrypt(&mut self, body: &str) -> Result<String, JsValue> {
        serde_json::to_string(&self.decrypt(body).map_err(js_error)?)
            .map_err(|_| JsValue::from_str("cannot encode decrypted message"))
    }

    #[wasm_bindgen(js_name = exportStateJson)]
    pub fn wasm_export_state_json(&self) -> Result<String, JsValue> {
        self.export_state_json().map_err(js_error)
    }

    #[wasm_bindgen(js_name = importStateJson)]
    pub fn wasm_import_state_json(
        group_id: &str,
        sender_id: &str,
        json: &str,
    ) -> Result<GroupReceiverKey, JsValue> {
        let group_id = parse_group_id(group_id).map_err(js_error)?;
        let sender_id = parse_tacitus_id(sender_id).map_err(js_error)?;
        Self::import_state_json(&group_id, &sender_id, json).map_err(js_error)
    }
}

#[cfg(feature = "client-crypto")]
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct SenderKeyDistribution {
    group_id: String,
    sender_id: String,
    key_id: String,
    chain_key: String,
    iteration: u32,
    signing_public: String,
}

#[cfg(feature = "client-crypto")]
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct GroupSenderKeySnapshot {
    version: u8,
    group_id: String,
    sender_id: String,
    key_id: String,
    chain_key: String,
    iteration: u32,
    signing_secret: String,
}

#[cfg(feature = "client-crypto")]
impl Drop for GroupSenderKeySnapshot {
    fn drop(&mut self) {
        self.chain_key.zeroize();
        self.signing_secret.zeroize();
    }
}

#[cfg(feature = "client-crypto")]
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct GroupSkippedKeySnapshot {
    iteration: u32,
    message_key: String,
}

#[cfg(feature = "client-crypto")]
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct GroupReceiverKeySnapshot {
    version: u8,
    group_id: String,
    sender_id: String,
    key_id: String,
    chain_key: String,
    iteration: u32,
    signing_public: String,
    skipped_keys: Vec<GroupSkippedKeySnapshot>,
}

#[cfg(feature = "client-crypto")]
impl Drop for GroupReceiverKeySnapshot {
    fn drop(&mut self) {
        self.chain_key.zeroize();
        for entry in &mut self.skipped_keys {
            entry.message_key.zeroize();
        }
    }
}

#[cfg(feature = "client-crypto")]
#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct GroupMessageHeader {
    group_id: String,
    sender_id: String,
    key_id: String,
    iteration: u32,
    bucket: u32,
    nonce: String,
}

#[cfg(feature = "client-crypto")]
impl GroupMessageHeader {
    fn associated_data(&self) -> Result<Vec<u8>, ProtocolError> {
        let mut data = Vec::with_capacity(GROUP_MSG_DOMAIN.len() + 16 + 16 + 16 + 4 + 4 + 12);
        data.extend_from_slice(GROUP_MSG_DOMAIN);
        data.extend_from_slice(&parse_group_id(&self.group_id)?);
        data.extend_from_slice(&parse_tacitus_id(&self.sender_id)?);
        data.extend_from_slice(&decode_fixed::<16>(&self.key_id, "invalid sender key id")?);
        data.extend_from_slice(&self.iteration.to_be_bytes());
        data.extend_from_slice(&self.bucket.to_be_bytes());
        data.extend_from_slice(&decode_fixed::<12>(&self.nonce, "invalid nonce")?);
        Ok(data)
    }
}

#[cfg(feature = "client-crypto")]
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct GroupMessageEnvelope {
    header: GroupMessageHeader,
    ciphertext: String,
    signature: String,
}

#[cfg(feature = "client-crypto")]
fn decode_signing_public(encoded: &str) -> Result<VerifyingKey, ProtocolError> {
    let signing_bytes = decode(encoded, "invalid sender signing key")?;
    if signing_bytes.len() != 65 || signing_bytes[0] != 0x04 {
        return Err(error("invalid sender signing key"));
    }
    VerifyingKey::from_sec1_bytes(&signing_bytes).map_err(|_| error("invalid sender signing key"))
}

fn check_epoch(epoch: u64) -> Result<(), ProtocolError> {
    if epoch == 0 {
        return Err(error("invalid group epoch"));
    }
    Ok(())
}

#[cfg(feature = "client-crypto")]
fn generate_ephemeral_signing_key() -> Result<SigningKey, ProtocolError> {
    for _ in 0..32 {
        let mut bytes = random_array::<32>()?;
        let candidate = SigningKey::from_slice(&bytes);
        bytes.zeroize();
        if let Ok(key) = candidate {
            return Ok(key);
        }
    }
    Err(error("random generator unavailable"))
}

#[cfg(feature = "client-crypto")]
fn decrypt_group_payload(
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
        .map_err(|_| error("group message authentication failed"))?;
    let result = decode_padded_plaintext(&plaintext);
    plaintext.zeroize();
    result
}

#[cfg(all(test, feature = "client-crypto"))]
mod tests {
    use super::*;
    use p256::{ecdsa::SigningKey, elliptic_curve::Generate};

    fn test_member(nickname: &str) -> IdentityDocument {
        let key = SigningKey::generate();
        let public_key = key.verifying_key().to_sec1_point(false).as_bytes().to_vec();
        IdentityDocument::new(nickname, public_key).unwrap()
    }

    #[test]
    fn group_sender_key_encrypt_with_id_and_content_roundtrip_via_receiver_key() {
        let group_id = parse_group_id(&generate_group_id().unwrap()).unwrap();
        let alice = test_member("alice");
        let mut sender = GroupSenderKey::new(&group_id, alice.id()).unwrap();
        let dist = sender.distribution_json().unwrap();
        let mut receiver =
            GroupReceiverKey::from_distribution_json(&group_id, alice.id(), &dist).unwrap();

        let text_id = encode(&[0x11_u8; 16]);
        let content_id = encode(&[0x22_u8; 16]);
        let content_payload = r#"{"type":"chat.reaction","targetId":"abc","emoji":"👍"}"#;

        let text_body = sender
            .encrypt_with_id("ciao gruppo", 1_777_000_000_000, &text_id)
            .unwrap();
        let decrypted_text = receiver.decrypt(&text_body).unwrap();
        assert_eq!(decrypted_text.message_id, text_id);
        assert_eq!(decrypted_text.text, "ciao gruppo");
        assert_eq!(decrypted_text.content, None);

        let content_body_auto = sender
            .encrypt_content(content_payload, 1_777_000_000_001)
            .unwrap();
        let decrypted_auto = receiver.decrypt(&content_body_auto).unwrap();
        assert_eq!(decrypted_auto.message_id.len(), 22);
        assert_eq!(decrypted_auto.text, "");
        assert_eq!(decrypted_auto.content.as_deref(), Some(content_payload));

        let content_body_with_id = sender
            .encrypt_content_with_id(content_payload, 1_777_000_000_002, &content_id)
            .unwrap();
        let decrypted_content = receiver.decrypt(&content_body_with_id).unwrap();
        assert_eq!(decrypted_content.message_id, content_id);
        assert_eq!(decrypted_content.text, "");
        assert_eq!(decrypted_content.content.as_deref(), Some(content_payload));

        let short_id = encode(&[3_u8; 15]);
        let long_id = encode(&[3_u8; 17]);
        assert!(sender.encrypt_with_id("x", 1, &short_id).is_err());
        assert!(sender.encrypt_with_id("x", 1, &long_id).is_err());
        assert!(sender.encrypt_with_id("x", 1, "bad==").is_err());
        assert!(
            sender
                .encrypt_content_with_id(content_payload, 1, &short_id)
                .is_err()
        );
        assert!(
            sender
                .encrypt_content_with_id(content_payload, 1, &long_id)
                .is_err()
        );
        assert!(sender.encrypt_content("", 1).is_err());
        assert!(sender.encrypt_content(&"x".repeat(32_001), 1).is_err());

        let after_error = sender.encrypt("ancora ok", 1_777_000_000_003).unwrap();
        assert_eq!(receiver.decrypt(&after_error).unwrap().text, "ancora ok");
    }
}
