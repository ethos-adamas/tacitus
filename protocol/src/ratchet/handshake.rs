use std::mem;

use hkdf::Hkdf;
use p256::elliptic_curve::zeroize::Zeroizing;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use x25519_dalek::{X25519_BASEPOINT_BYTES, x25519};

use crate::{
    ProtocolError,
    codec::{decode, decode_fixed, encode, fixed, put_bytes, random_array, take_bytes},
    error,
    identity::{IdentityDocument, verify_signature},
};

use super::{
    PeerSession, SessionState,
    envelope::{aead_decrypt, aead_encrypt},
    state::{Ratchet, checked_dh, hkdf_key, ratchet_keys},
};

const HANDSHAKE_DOMAIN: &[u8] = b"tacitus/handshake/v2\0";

type HandshakeKeys = (
    Zeroizing<[u8; 32]>,
    Zeroizing<[u8; 32]>,
    Zeroizing<[u8; 32]>,
);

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

pub(super) struct InitiatorWaiting {
    own: IdentityDocument,
    expected_peer: [u8; 16],
    session_id: [u8; 16],
    ephemeral_secret: Zeroizing<[u8; 32]>,
    ephemeral_public: [u8; 32],
}

pub(super) struct InitiatorSigning {
    own: IdentityDocument,
    pub(super) peer: IdentityDocument,
    session_id: [u8; 16],
    transcript: Vec<u8>,
    handshake_key: Zeroizing<[u8; 32]>,
    root: Zeroizing<[u8; 32]>,
    peer_ephemeral: [u8; 32],
    ratchet_secret: Zeroizing<[u8; 32]>,
    ratchet_public: [u8; 32],
}

pub(super) struct ResponderSigning {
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

pub(super) struct ResponderWaiting {
    own: IdentityDocument,
    expected_peer: [u8; 16],
    session_id: [u8; 16],
    ephemeral_secret: Zeroizing<[u8; 32]>,
    transcript: Vec<u8>,
    confirm_key: Zeroizing<[u8; 32]>,
    root: Zeroizing<[u8; 32]>,
}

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
        if *peer.id() != state.expected_peer {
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
        if *peer.id() != state.expected_peer {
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
}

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

fn role_signature_payload(transcript: &[u8], role: u8, ratchet_key: Option<&[u8; 32]>) -> Vec<u8> {
    let mut payload = Vec::with_capacity(transcript.len() + 33);
    payload.extend_from_slice(transcript);
    payload.push(role);
    if let Some(key) = ratchet_key {
        payload.extend_from_slice(key);
    }
    payload
}

fn handshake_keys(shared: &[u8; 32], transcript: &[u8]) -> Result<HandshakeKeys, ProtocolError> {
    let salt = Sha256::digest(transcript);
    let hkdf = Hkdf::<Sha256>::new(Some(&salt), shared);
    Ok((
        hkdf_key(&hkdf, b"responder identity")?,
        hkdf_key(&hkdf, b"initiator identity")?,
        hkdf_key(&hkdf, b"double ratchet root")?,
    ))
}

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

fn decode_signed_identity(bytes: &[u8]) -> Result<(IdentityDocument, Vec<u8>), ProtocolError> {
    let (document, remaining) = take_bytes(bytes)?;
    let (signature, trailing) = take_bytes(remaining)?;
    if !trailing.is_empty() || signature.len() != 64 {
        return Err(error("invalid signed identity"));
    }
    Ok((IdentityDocument::decode(document)?, signature.to_vec()))
}

fn seal(
    key: &[u8; 32],
    associated_data: &[u8],
    plaintext: &[u8],
) -> Result<([u8; 12], Vec<u8>), ProtocolError> {
    let nonce = random_array()?;
    let ciphertext = aead_encrypt(
        key,
        &nonce,
        associated_data,
        plaintext,
        "invalid handshake key",
        "cannot encrypt handshake",
    )?;
    Ok((nonce, ciphertext))
}

fn open(
    key: &[u8; 32],
    associated_data: &[u8],
    nonce: &[u8; 12],
    ciphertext: &[u8],
) -> Result<Vec<u8>, ProtocolError> {
    aead_decrypt(
        key,
        nonce,
        associated_data,
        ciphertext,
        "invalid handshake key",
        "handshake authentication failed",
    )
}

fn decode_handshake(frame: &str) -> Result<HandshakeFrame, ProtocolError> {
    serde_json::from_str(frame).map_err(|_| error("invalid handshake frame"))
}
