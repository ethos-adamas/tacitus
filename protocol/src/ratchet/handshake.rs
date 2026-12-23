use std::mem;

use hkdf::Hkdf;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha384};
use zeroize::Zeroizing;

use crate::{
    ProtocolError,
    codec::{decode, decode_fixed, encode, fixed, put_bytes, random_array, take_bytes},
    error,
    identity::{IdentityDocument, verify_signature},
    pqc::{
        CRYPTO_SUITE_V5, HYBRID_KEM_CT_LEN, HYBRID_KEM_EK_LEN, HYBRID_SIGNATURE_LEN,
        HybridKemKeypair,
    },
};

use super::{
    PeerSession, SessionState,
    envelope::{aead_decrypt, aead_encrypt},
    state::{Ratchet, hkdf_key, ratchet_id_for_ek, ratchet_kem_context, ratchet_keys},
};

const HANDSHAKE_DOMAIN: &[u8] = b"tacitus/handshake/v5\0";
const OFFER_KEM_CONTEXT_DOMAIN: &[u8] = b"tacitus/handshake-offer-kem/v5\0";
const CONFIRM_KEM_CONTEXT_DOMAIN: &[u8] = b"tacitus/handshake-confirm-kem/v5\0";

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
        hybrid_kem_ek: String,
    },
    Response {
        session_id: String,
        hybrid_kem_ct: String,
        responder_ratchet_ek: String,
        nonce: String,
        ciphertext: String,
    },
    Confirm {
        session_id: String,
        initiator_ratchet_ct: String,
        initiator_next_ek: String,
        nonce: String,
        ciphertext: String,
    },
}

pub(super) struct InitiatorWaiting {
    own: IdentityDocument,
    expected_peer: [u8; 16],
    session_id: [u8; 16],
    ephemeral_kem: HybridKemKeypair,
    ephemeral_ek: Vec<u8>,
}

pub(super) struct InitiatorSigning {
    own: IdentityDocument,
    pub(super) peer: IdentityDocument,
    session_id: [u8; 16],
    transcript: Vec<u8>,
    handshake_key: Zeroizing<[u8; 32]>,
    root: Zeroizing<[u8; 32]>,
    responder_ratchet_ek: Vec<u8>,
    initiator_ratchet_ct: Vec<u8>,
    initiator_ratchet_ss: Zeroizing<[u8; 32]>,
    initiator_next_kem: HybridKemKeypair,
    initiator_next_ek: Vec<u8>,
}

pub(super) struct ResponderSigning {
    own: IdentityDocument,
    expected_peer: [u8; 16],
    session_id: [u8; 16],
    hybrid_kem_ct: Vec<u8>,
    responder_ratchet_kem: HybridKemKeypair,
    responder_ratchet_ek: Vec<u8>,
    transcript: Vec<u8>,
    response_key: Zeroizing<[u8; 32]>,
    confirm_key: Zeroizing<[u8; 32]>,
    root: Zeroizing<[u8; 32]>,
}

pub(super) struct ResponderWaiting {
    own: IdentityDocument,
    expected_peer: [u8; 16],
    session_id: [u8; 16],
    responder_ratchet_kem: HybridKemKeypair,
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
        let ephemeral_kem = HybridKemKeypair::generate()?;
        let ephemeral_ek = ephemeral_kem.encapsulation_key()?;
        let outbound = serde_json::to_string(&HandshakeFrame::Offer {
            session_id: encode(&session_id),
            hybrid_kem_ek: encode(&ephemeral_ek),
        })
        .map_err(|_| error("cannot encode handshake"))?;
        Ok(Self {
            own_id,
            state: SessionState::InitiatorWaiting(InitiatorWaiting {
                own,
                expected_peer,
                session_id,
                ephemeral_kem,
                ephemeral_ek,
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
        if own_id == expected_peer {
            return Err(error("cannot connect identity to itself"));
        }
        let HandshakeFrame::Offer {
            session_id,
            hybrid_kem_ek,
        } = decode_handshake(offer)?
        else {
            return Err(error("expected handshake offer"));
        };
        let session_id = decode_fixed::<16>(&session_id, "invalid session")?;
        let offer_ek = decode(&hybrid_kem_ek, "invalid ephemeral key")?;
        if offer_ek.len() != HYBRID_KEM_EK_LEN {
            return Err(error("invalid ephemeral key"));
        }
        let offer_ctx = offer_kem_context(&session_id, &expected_peer, own.id());
        let (hybrid_kem_ct, shared) = HybridKemKeypair::encapsulate(&offer_ek, &offer_ctx)?;
        let responder_ratchet_kem = HybridKemKeypair::generate()?;
        let responder_ratchet_ek = responder_ratchet_kem.encapsulation_key()?;
        let transcript = transcript(
            &session_id,
            &expected_peer,
            own.id(),
            &offer_ek,
            &hybrid_kem_ct,
            &responder_ratchet_ek,
        );
        let (response_key, confirm_key, root) = handshake_keys(&shared, &transcript)?;
        Ok(Self {
            own_id,
            state: SessionState::ResponderSigning(ResponderSigning {
                own,
                expected_peer,
                session_id,
                hybrid_kem_ct,
                responder_ratchet_kem,
                responder_ratchet_ek,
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
                Some((&state.initiator_ratchet_ct, &state.initiator_next_ek)),
            )),
            _ => None,
        }
    }

    pub fn complete_signature(&mut self, signature: &[u8]) -> Result<(), ProtocolError> {
        if signature.len() != HYBRID_SIGNATURE_LEN || signature[0] != CRYPTO_SUITE_V5 {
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
                        hybrid_kem_ct: encode(&state.hybrid_kem_ct),
                        responder_ratchet_ek: encode(&state.responder_ratchet_ek),
                        nonce: encode(&nonce),
                        ciphertext: encode(&ciphertext),
                    })
                    .map_err(|_| error("cannot encode handshake"))?,
                );
                self.state = SessionState::ResponderWaiting(ResponderWaiting {
                    own: state.own,
                    expected_peer: state.expected_peer,
                    session_id: state.session_id,
                    responder_ratchet_kem: state.responder_ratchet_kem,
                    transcript: state.transcript,
                    confirm_key: state.confirm_key,
                    root: state.root,
                });
                Ok(())
            }
            SessionState::InitiatorSigning(state) => {
                let plaintext = encode_signed_identity(&state.own, signature)?;
                let associated_data = confirm_associated_data(
                    &state.transcript,
                    &state.initiator_ratchet_ct,
                    &state.initiator_next_ek,
                );
                let (nonce, ciphertext) = seal(&state.handshake_key, &associated_data, &plaintext)?;
                self.outbound = Some(
                    serde_json::to_string(&HandshakeFrame::Confirm {
                        session_id: encode(&state.session_id),
                        initiator_ratchet_ct: encode(&state.initiator_ratchet_ct),
                        initiator_next_ek: encode(&state.initiator_next_ek),
                        nonce: encode(&nonce),
                        ciphertext: encode(&ciphertext),
                    })
                    .map_err(|_| error("cannot encode handshake"))?,
                );
                let (root, sending_chain) = ratchet_keys(&state.root, &state.initiator_ratchet_ss)?;
                let peer_ratchet_id = ratchet_id_for_ek(&state.responder_ratchet_ek);
                self.state = SessionState::Ready(Ratchet {
                    own: state.own,
                    peer: state.peer,
                    session_id: state.session_id,
                    root: *root,
                    own_kem: state.initiator_next_kem,
                    own_kem_ek: state.initiator_next_ek,
                    peer_kem_ek: state.responder_ratchet_ek,
                    peer_ratchet_id,
                    send_kem_ct: None,
                    sending_chain: *sending_chain,
                    receiving_chain: None,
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
        if !matches!(
            self.state,
            SessionState::InitiatorWaiting(_) | SessionState::ResponderWaiting(_)
        ) {
            return Err(error("handshake frame is not expected"));
        }
        let parsed = decode_handshake(frame)?;
        match (&self.state, &parsed) {
            (
                SessionState::InitiatorWaiting(state),
                HandshakeFrame::Response { session_id, .. },
            ) => {
                if decode_fixed::<16>(session_id, "invalid session")? != state.session_id {
                    return Err(error("wrong handshake session"));
                }
            }
            (SessionState::InitiatorWaiting(_), _) => {
                return Err(error("expected handshake response"));
            }
            (SessionState::ResponderWaiting(state), HandshakeFrame::Confirm { session_id, .. }) => {
                if decode_fixed::<16>(session_id, "invalid session")? != state.session_id {
                    return Err(error("wrong handshake session"));
                }
            }
            (SessionState::ResponderWaiting(_), _) => {
                return Err(error("expected handshake confirmation"));
            }
            _ => return Err(error("handshake frame is not expected")),
        }

        let current = mem::replace(&mut self.state, SessionState::Poisoned);
        let result = match (current, parsed) {
            (
                SessionState::InitiatorWaiting(state),
                HandshakeFrame::Response {
                    hybrid_kem_ct,
                    responder_ratchet_ek,
                    nonce,
                    ciphertext,
                    ..
                },
            ) => self.receive_response(
                state,
                &hybrid_kem_ct,
                &responder_ratchet_ek,
                &nonce,
                &ciphertext,
            ),
            (
                SessionState::ResponderWaiting(state),
                HandshakeFrame::Confirm {
                    initiator_ratchet_ct,
                    initiator_next_ek,
                    nonce,
                    ciphertext,
                    ..
                },
            ) => self.receive_confirm(
                state,
                &initiator_ratchet_ct,
                &initiator_next_ek,
                &nonce,
                &ciphertext,
            ),
            (other, _) => {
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
        hybrid_kem_ct: &str,
        responder_ratchet_ek: &str,
        nonce: &str,
        ciphertext: &str,
    ) -> Result<(), ProtocolError> {
        let hybrid_kem_ct = decode(hybrid_kem_ct, "invalid ephemeral ciphertext")?;
        let responder_ratchet_ek = decode(responder_ratchet_ek, "invalid ratchet key")?;
        if hybrid_kem_ct.len() != HYBRID_KEM_CT_LEN
            || responder_ratchet_ek.len() != HYBRID_KEM_EK_LEN
        {
            return Err(error("invalid handshake key"));
        }
        HybridKemKeypair::validate_encapsulation_key(&responder_ratchet_ek)?;

        let offer_ctx = offer_kem_context(&state.session_id, state.own.id(), &state.expected_peer);
        let shared = state
            .ephemeral_kem
            .decapsulate(&hybrid_kem_ct, &offer_ctx)?;
        let transcript = transcript(
            &state.session_id,
            state.own.id(),
            &state.expected_peer,
            &state.ephemeral_ek,
            &hybrid_kem_ct,
            &responder_ratchet_ek,
        );
        let (response_key, confirm_key, root) = handshake_keys(&shared, &transcript)?;
        let plaintext = open(
            &response_key,
            &transcript,
            &decode_fixed::<12>(nonce, "invalid nonce")?,
            &decode(ciphertext, "invalid ciphertext")?,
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

        let initiator_next_kem = HybridKemKeypair::generate()?;
        let initiator_next_ek = initiator_next_kem.encapsulation_key()?;
        let confirm_ctx = confirm_kem_context(&state.session_id, &transcript, &initiator_next_ek);
        let (initiator_ratchet_ct, initiator_ratchet_ss) =
            HybridKemKeypair::encapsulate(&responder_ratchet_ek, &confirm_ctx)?;

        self.state = SessionState::InitiatorSigning(InitiatorSigning {
            own: state.own,
            peer,
            session_id: state.session_id,
            transcript,
            handshake_key: confirm_key,
            root,
            responder_ratchet_ek,
            initiator_ratchet_ct,
            initiator_ratchet_ss,
            initiator_next_kem,
            initiator_next_ek,
        });
        Ok(())
    }

    fn receive_confirm(
        &mut self,
        state: ResponderWaiting,
        initiator_ratchet_ct: &str,
        initiator_next_ek: &str,
        nonce: &str,
        ciphertext: &str,
    ) -> Result<(), ProtocolError> {
        let initiator_ratchet_ct = decode(initiator_ratchet_ct, "invalid ratchet ciphertext")?;
        let initiator_next_ek = decode(initiator_next_ek, "invalid ratchet key")?;
        if initiator_ratchet_ct.len() != HYBRID_KEM_CT_LEN
            || initiator_next_ek.len() != HYBRID_KEM_EK_LEN
        {
            return Err(error("invalid ratchet key"));
        }
        HybridKemKeypair::validate_encapsulation_key(&initiator_next_ek)?;

        let associated_data =
            confirm_associated_data(&state.transcript, &initiator_ratchet_ct, &initiator_next_ek);
        let plaintext = open(
            &state.confirm_key,
            &associated_data,
            &decode_fixed::<12>(nonce, "invalid nonce")?,
            &decode(ciphertext, "invalid ciphertext")?,
        )?;
        let (peer, signature) = decode_signed_identity(&plaintext)?;
        if *peer.id() != state.expected_peer {
            return Err(error("unexpected peer identity"));
        }
        verify_signature(
            &peer,
            &role_signature_payload(
                &state.transcript,
                b'I',
                Some((&initiator_ratchet_ct, &initiator_next_ek)),
            ),
            &signature,
        )?;

        let confirm_ctx =
            confirm_kem_context(&state.session_id, &state.transcript, &initiator_next_ek);
        let shared_recv = state
            .responder_ratchet_kem
            .decapsulate(&initiator_ratchet_ct, &confirm_ctx)?;
        let (root, receiving_chain) = ratchet_keys(&state.root, &shared_recv)?;

        let own_kem = HybridKemKeypair::generate()?;
        let own_kem_ek = own_kem.encapsulation_key()?;
        let send_ctx = ratchet_kem_context(&state.session_id, &own_kem_ek);
        let (send_kem_ct, shared_send) =
            HybridKemKeypair::encapsulate(&initiator_next_ek, &send_ctx)?;
        let (root, sending_chain) = ratchet_keys(&root, &shared_send)?;

        let peer_ratchet_id = ratchet_id_for_ek(&initiator_next_ek);
        self.state = SessionState::Ready(Ratchet {
            own: state.own,
            peer,
            session_id: state.session_id,
            root: *root,
            own_kem,
            own_kem_ek,
            peer_kem_ek: initiator_next_ek,
            peer_ratchet_id,
            send_kem_ct: Some(send_kem_ct),
            sending_chain: *sending_chain,
            receiving_chain: Some(*receiving_chain),
            sent: 0,
            received: 0,
            previous_sent: 0,
            skipped_keys: Vec::new(),
        });
        Ok(())
    }
}

fn offer_kem_context(
    session_id: &[u8; 16],
    initiator_id: &[u8; 16],
    responder_id: &[u8; 16],
) -> Vec<u8> {
    [
        OFFER_KEM_CONTEXT_DOMAIN,
        session_id,
        initiator_id,
        responder_id,
    ]
    .concat()
}

fn confirm_kem_context(
    session_id: &[u8; 16],
    transcript: &[u8],
    initiator_next_ek: &[u8],
) -> Vec<u8> {
    let transcript_hash = Sha384::digest(transcript);
    let mut ctx = Vec::with_capacity(
        CONFIRM_KEM_CONTEXT_DOMAIN.len()
            + session_id.len()
            + transcript_hash.len()
            + initiator_next_ek.len(),
    );
    ctx.extend_from_slice(CONFIRM_KEM_CONTEXT_DOMAIN);
    ctx.extend_from_slice(session_id);
    ctx.extend_from_slice(&transcript_hash);
    ctx.extend_from_slice(initiator_next_ek);
    ctx
}

fn transcript(
    session_id: &[u8; 16],
    initiator_id: &[u8; 16],
    responder_id: &[u8; 16],
    offer_ek: &[u8],
    hybrid_kem_ct: &[u8],
    responder_ratchet_ek: &[u8],
) -> Vec<u8> {
    let mut out = Vec::with_capacity(
        HANDSHAKE_DOMAIN.len()
            + 48
            + offer_ek.len()
            + hybrid_kem_ct.len()
            + responder_ratchet_ek.len(),
    );
    out.extend_from_slice(HANDSHAKE_DOMAIN);
    out.extend_from_slice(session_id);
    out.extend_from_slice(initiator_id);
    out.extend_from_slice(responder_id);
    out.extend_from_slice(offer_ek);
    out.extend_from_slice(hybrid_kem_ct);
    out.extend_from_slice(responder_ratchet_ek);
    out
}

fn confirm_associated_data(
    transcript: &[u8],
    initiator_ratchet_ct: &[u8],
    initiator_next_ek: &[u8],
) -> Vec<u8> {
    let mut out =
        Vec::with_capacity(transcript.len() + initiator_ratchet_ct.len() + initiator_next_ek.len());
    out.extend_from_slice(transcript);
    out.extend_from_slice(initiator_ratchet_ct);
    out.extend_from_slice(initiator_next_ek);
    out
}

fn role_signature_payload(
    transcript: &[u8],
    role: u8,
    confirm_fields: Option<(&[u8], &[u8])>,
) -> Vec<u8> {
    let extra = confirm_fields.map_or(0, |(ct, ek)| ct.len() + ek.len());
    let mut payload = Vec::with_capacity(transcript.len() + 1 + extra);
    payload.extend_from_slice(transcript);
    payload.push(role);
    if let Some((ct, ek)) = confirm_fields {
        payload.extend_from_slice(ct);
        payload.extend_from_slice(ek);
    }
    payload
}

fn handshake_keys(shared: &[u8; 32], transcript: &[u8]) -> Result<HandshakeKeys, ProtocolError> {
    let salt = Sha384::digest(transcript);
    let hkdf = Hkdf::<Sha384>::new(Some(&salt), shared);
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
    let document = identity.encode()?;
    let mut bytes = Vec::with_capacity(document.len() + signature.len() + 4);
    put_bytes(&mut bytes, &document)?;
    put_bytes(&mut bytes, signature)?;
    Ok(bytes)
}

fn decode_signed_identity(bytes: &[u8]) -> Result<(IdentityDocument, Vec<u8>), ProtocolError> {
    let (document, remaining) = take_bytes(bytes)?;
    let (signature, trailing) = take_bytes(remaining)?;
    if !trailing.is_empty()
        || signature.len() != HYBRID_SIGNATURE_LEN
        || signature[0] != CRYPTO_SUITE_V5
    {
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
