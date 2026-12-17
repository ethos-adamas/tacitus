mod envelope;
mod handshake;
mod state;

#[cfg(feature = "wasm")]
use wasm_bindgen::prelude::*;
use zeroize::Zeroize;

use crate::{
    ProtocolError,
    codec::{decode, decode_fixed, encode, format_tacitus_id, parse_tacitus_id, random_array},
    error,
    identity::VERSION,
    pqc::{HYBRID_KEM_CT_LEN, HYBRID_KEM_EK_LEN},
};

pub use envelope::DecryptedMessage;
pub(crate) use envelope::{
    CONTENT_VERSION, PADDING_BUCKETS, aead_encrypt, decrypt_padded_message, padded_plaintext,
    padded_plaintext_with_id, validate_message_content, validate_message_text,
};
pub(crate) use state::chain_keys;

use self::{
    envelope::{MessageEnvelope, MessageHeader},
    handshake::{InitiatorSigning, InitiatorWaiting, ResponderSigning, ResponderWaiting},
    state::{Ratchet, SkippedKey, ratchet_id_for_ek},
};

const MAX_SKIP: usize = 64;

enum SessionState {
    InitiatorWaiting(InitiatorWaiting),
    InitiatorSigning(InitiatorSigning),
    ResponderSigning(ResponderSigning),
    ResponderWaiting(ResponderWaiting),
    Ready(Ratchet),
    Poisoned,
}

#[cfg_attr(feature = "wasm", wasm_bindgen)]
pub struct PeerSession {
    own_id: [u8; 16],
    state: SessionState,
    outbound: Option<String>,
}

impl PeerSession {
    pub fn own_id(&self) -> &[u8; 16] {
        &self.own_id
    }

    pub fn take_outbound(&mut self) -> Option<String> {
        self.outbound.take()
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

    /// Returns the authenticated peer's composite suite `0x05` hybrid public key once the session is ready.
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
                ratchet_ek: encode(&ratchet.own_kem_ek),
                ratchet_ct: ratchet.send_kem_ct.as_deref().map(encode),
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
            let encrypted = aead_encrypt(
                &message_key,
                &nonce,
                &associated_data,
                &plaintext,
                "invalid message key",
                "cannot encrypt message",
            );
            message_key.zeroize();
            let ciphertext = match encrypted {
                Ok(ciphertext) => ciphertext,
                Err(err) => {
                    next_chain.zeroize();
                    return Err(err);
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
        let peer_kem_ek = decode(&envelope.header.ratchet_ek, "invalid ratchet key")?;
        if peer_kem_ek.len() != HYBRID_KEM_EK_LEN {
            return Err(error("invalid ratchet key"));
        }
        let header_ratchet_id = ratchet_id_for_ek(&peer_kem_ek);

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
            entry.ratchet_id == header_ratchet_id
                && entry.message_number == envelope.header.message_number
        }) {
            let mut message_key = ratchet.skipped_keys[pos].message_key;
            let decrypted = decrypt_padded_message(
                &message_key,
                &nonce,
                &associated_data,
                &ciphertext,
                "message authentication failed",
            );
            message_key.zeroize();
            let message = decrypted?;
            ratchet.skipped_keys[pos].message_key.zeroize();
            ratchet.skipped_keys.remove(pos);
            return Ok(message);
        }

        // Fast path: same receiving ratchet epoch avoids cloning Ratchet + running ML-KEM decapsulation.
        if peer_kem_ek == ratchet.peer_kem_ek {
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
                let decrypted = decrypt_padded_message(
                    &message_key,
                    &nonce,
                    &associated_data,
                    &ciphertext,
                    "message authentication failed",
                );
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
                    ratchet_id: header_ratchet_id,
                    message_number: msg_num,
                    message_key: msg_key,
                });
                msg_num += 1;
            }
            let (mut next_chain, mut message_key) = chain_keys(&candidate_chain);
            candidate_chain.zeroize();
            let decrypted = decrypt_padded_message(
                &message_key,
                &nonce,
                &associated_data,
                &ciphertext,
                "message authentication failed",
            );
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
                ratchet.store_skipped_key(skipped.ratchet_id, skipped.message_number, key);
            }
            return Ok(message);
        }

        let Some(raw_ct) = envelope.header.ratchet_ct.as_deref() else {
            return Err(error("missing ratchet ciphertext"));
        };
        let peer_kem_ct = decode(raw_ct, "invalid ratchet ciphertext")?;
        if peer_kem_ct.len() != HYBRID_KEM_CT_LEN {
            return Err(error("invalid ratchet ciphertext"));
        }

        let mut candidate = ratchet.clone();
        if envelope.header.previous_chain_length > candidate.received {
            candidate.skip_receiving_keys(envelope.header.previous_chain_length)?;
        }
        candidate.ratchet(peer_kem_ek, &peer_kem_ct)?;
        if envelope.header.message_number < candidate.received {
            return Err(error("out-of-order or replayed message"));
        }
        candidate.skip_receiving_keys(envelope.header.message_number)?;

        let (mut next_chain, mut message_key) = chain_keys(&candidate.receiving_chain);
        let decrypted = decrypt_padded_message(
            &message_key,
            &nonce,
            &associated_data,
            &ciphertext,
            "message authentication failed",
        );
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

    pub fn encrypted_body_len(envelope: &str) -> Result<usize, ProtocolError> {
        let envelope: MessageEnvelope =
            serde_json::from_str(envelope).map_err(|_| error("invalid message envelope"))?;
        Ok(decode(&envelope.ciphertext, "invalid ciphertext")?.len())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{identity::IdentityDocument, pqc::HybridSigningKey};

    fn test_identity(nickname: &str) -> (HybridSigningKey, IdentityDocument) {
        let key = HybridSigningKey::generate().unwrap();
        let public_key = key.public_key().unwrap();
        (key, IdentityDocument::new(nickname, public_key).unwrap())
    }

    fn sign_handshake(session: &mut PeerSession, key: &HybridSigningKey) {
        let signature = key.sign(&session.signature_payload().unwrap()).unwrap();
        session.complete_signature(&signature).unwrap();
    }

    fn connected_sessions() -> (PeerSession, PeerSession) {
        let (alice_key, alice) = test_identity("alice");
        let (bob_key, bob) = test_identity("bob");
        let mut alice_session = PeerSession::initiator(alice, bob.id()).unwrap();
        let offer = alice_session.take_outbound().unwrap();
        let mut bob_session = PeerSession::responder(bob, alice_session.own_id(), &offer).unwrap();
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
    fn peer_session_decrypt_fast_path_preserves_atomicity_out_of_order_and_pq_ratchet() {
        // Given: a ready PQ session with a burst of in-order messages, tampered frames, out-of-order skips, and PQ ratchet turns
        let (mut alice, mut bob) = connected_sessions();

        // When: decrypting an in-order burst and injecting a tampered ciphertext mid-stream
        let m0 = alice.encrypt("msg-0", 1_777_000_000_000).unwrap();
        let m1 = alice.encrypt("msg-1", 1_777_000_000_001).unwrap();
        let m2 = alice.encrypt("msg-2", 1_777_000_000_002).unwrap();
        let m3 = alice.encrypt("msg-3", 1_777_000_000_003).unwrap();

        assert_eq!(bob.decrypt(&m0).unwrap().text, "msg-0");

        let mut tampered: serde_json::Value = serde_json::from_str(&m1).unwrap();
        let mut raw_ct = decode(tampered["ciphertext"].as_str().unwrap(), "ct").unwrap();
        raw_ct[0] ^= 0xFF;
        tampered["ciphertext"] = serde_json::Value::String(encode(&raw_ct));
        assert!(bob.decrypt(&tampered.to_string()).is_err());

        // Then: ratchet state was NOT corrupted by failed fast-path decryption; genuine m1 still decrypts
        assert_eq!(bob.decrypt(&m1).unwrap().text, "msg-1");
        assert!(bob.decrypt(&m1).is_err());

        let mut tampered_m3: serde_json::Value = serde_json::from_str(&m3).unwrap();
        let mut raw_ct3 = decode(tampered_m3["ciphertext"].as_str().unwrap(), "ct").unwrap();
        raw_ct3[0] ^= 0x01;
        tampered_m3["ciphertext"] = serde_json::Value::String(encode(&raw_ct3));
        assert!(bob.decrypt(&tampered_m3.to_string()).is_err());

        assert_eq!(bob.decrypt(&m3).unwrap().text, "msg-3");
        assert_eq!(bob.decrypt(&m2).unwrap().text, "msg-2");

        // PQ DH+KEM ratchet turns (Bob replies -> Alice decrypts -> Alice replies -> Bob decrypts)
        let b0 = bob.encrypt("bob-reply", 1_777_000_000_010).unwrap();
        assert_eq!(alice.decrypt(&b0).unwrap().text, "bob-reply");
        let a_after = alice.encrypt("alice-turn-2", 1_777_000_000_011).unwrap();
        assert!(a_after.len() <= 65_536);
        assert_eq!(bob.decrypt(&a_after).unwrap().text, "alice-turn-2");

        // Verify worst-case 32 KiB bucket envelope stays well within 64 KiB relay body limit
        let max_content = "x".repeat(31_500);
        let max_env = alice
            .encrypt_content(&max_content, 1_777_000_000_012)
            .unwrap();
        assert!(
            max_env.len() <= 65_536,
            "worst-case PQ envelope {} exceeds 64 KiB",
            max_env.len()
        );
        assert_eq!(
            bob.decrypt(&max_env).unwrap().content.as_deref(),
            Some(max_content.as_str())
        );
    }
}
