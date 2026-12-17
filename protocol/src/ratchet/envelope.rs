use aes_gcm_siv::{
    Aes256GcmSiv, KeyInit, Nonce,
    aead::{Aead, Payload},
};
use serde::{Deserialize, Serialize};
use zeroize::Zeroize;

use crate::{
    MAX_TEXT_CHARACTERS, ProtocolError,
    codec::{decode, decode_fixed, encode, fixed, parse_tacitus_id, put_bytes, random_array},
    error,
    identity::VERSION,
    pqc::{HYBRID_KEM_CT_LEN, HYBRID_KEM_EK_LEN},
};

const MAX_TEXT_BYTES: usize = 16_000;
const MAX_TIMESTAMP_MS: u64 = 8_640_000_000_000_000;
pub(crate) const CONTENT_VERSION: u8 = 3;
const MAX_CONTENT_BYTES: usize = 32_000;
pub(crate) const PADDING_BUCKETS: [usize; 8] =
    [256, 512, 1_024, 2_048, 4_096, 8_192, 16_384, 32_768];
const MESSAGE_DOMAIN: &[u8] = b"tacitus/message/v5\0";

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct MessageHeader {
    pub(super) session_id: String,
    pub(super) from_id: String,
    pub(super) to_id: String,
    pub(super) ratchet_ek: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) ratchet_ct: Option<String>,
    pub(super) previous_chain_length: u32,
    pub(super) message_number: u32,
    pub(super) bucket: u32,
    pub(super) nonce: String,
}

impl MessageHeader {
    pub(super) fn associated_data(&self) -> Result<Vec<u8>, ProtocolError> {
        let ek = decode(&self.ratchet_ek, "invalid ratchet key")?;
        if ek.len() != HYBRID_KEM_EK_LEN {
            return Err(error("invalid ratchet key"));
        }
        let ct = match self.ratchet_ct.as_deref() {
            Some(raw) => {
                let bytes = decode(raw, "invalid ratchet ciphertext")?;
                if bytes.len() != HYBRID_KEM_CT_LEN {
                    return Err(error("invalid ratchet ciphertext"));
                }
                bytes
            }
            None => Vec::new(),
        };
        let mut data = Vec::with_capacity(128 + ek.len() + ct.len());
        data.extend_from_slice(MESSAGE_DOMAIN);
        data.extend_from_slice(&decode_fixed::<16>(&self.session_id, "invalid session")?);
        data.extend_from_slice(&parse_tacitus_id(&self.from_id)?);
        data.extend_from_slice(&parse_tacitus_id(&self.to_id)?);
        put_bytes(&mut data, &ek)?;
        put_bytes(&mut data, &ct)?;
        data.extend_from_slice(&self.previous_chain_length.to_be_bytes());
        data.extend_from_slice(&self.message_number.to_be_bytes());
        data.extend_from_slice(&self.bucket.to_be_bytes());
        data.extend_from_slice(&decode_fixed::<12>(&self.nonce, "invalid nonce")?);
        Ok(data)
    }
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct MessageEnvelope {
    pub(super) header: MessageHeader,
    pub(super) ciphertext: String,
}

#[derive(Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct DecryptedMessage {
    pub message_id: String,
    pub created_at: u64,
    pub text: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub content: Option<String>,
}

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

pub(crate) fn validate_message_content(
    content: &str,
    created_at: u64,
) -> Result<(), ProtocolError> {
    if content.is_empty() || content.len() > MAX_CONTENT_BYTES || created_at > MAX_TIMESTAMP_MS {
        return Err(error("invalid content length"));
    }
    Ok(())
}

pub(crate) fn padded_plaintext(
    text: &str,
    created_at: u64,
    version: u8,
) -> Result<Vec<u8>, ProtocolError> {
    padded_plaintext_with_id(text, created_at, version, random_array::<16>()?)
}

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

/// Encrypts `plaintext` with AES-256-GCM-SIV using the provided key, nonce, and associated data.
pub(crate) fn aead_encrypt(
    key: &[u8; 32],
    nonce: &[u8; 12],
    associated_data: &[u8],
    plaintext: &[u8],
    key_err: &'static str,
    encrypt_err: &'static str,
) -> Result<Vec<u8>, ProtocolError> {
    let cipher = Aes256GcmSiv::new_from_slice(key).map_err(|_| error(key_err))?;
    cipher
        .encrypt(
            &Nonce::from(*nonce),
            Payload {
                msg: plaintext,
                aad: associated_data,
            },
        )
        .map_err(|_| error(encrypt_err))
}

/// Decrypts `ciphertext` with AES-256-GCM-SIV using the provided key, nonce, and associated data.
pub(super) fn aead_decrypt(
    key: &[u8; 32],
    nonce: &[u8; 12],
    associated_data: &[u8],
    ciphertext: &[u8],
    key_err: &'static str,
    auth_err: &'static str,
) -> Result<Vec<u8>, ProtocolError> {
    let cipher = Aes256GcmSiv::new_from_slice(key).map_err(|_| error(key_err))?;
    cipher
        .decrypt(
            &Nonce::from(*nonce),
            Payload {
                msg: ciphertext,
                aad: associated_data,
            },
        )
        .map_err(|_| error(auth_err))
}

/// Decrypts an AEAD-protected padded message payload and zeroizes the temporary plaintext buffer.
pub(crate) fn decrypt_padded_message(
    message_key: &[u8; 32],
    nonce: &[u8; 12],
    associated_data: &[u8],
    ciphertext: &[u8],
    auth_err: &'static str,
) -> Result<DecryptedMessage, ProtocolError> {
    let mut plaintext = aead_decrypt(
        message_key,
        nonce,
        associated_data,
        ciphertext,
        "invalid message key",
        auth_err,
    )?;
    let result = decode_padded_plaintext(&plaintext);
    plaintext.zeroize();
    result
}
