use hkdf::Hkdf;
use hmac::{Hmac, KeyInit, Mac};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256, Sha384};
use zeroize::{Zeroize, Zeroizing};

use crate::{
    ProtocolError,
    codec::{decode, decode_fixed, decode_secret_fixed, encode, fixed},
    error,
    identity::IdentityDocument,
    pqc::{HYBRID_KEM_CT_LEN, HYBRID_KEM_EK_LEN, HybridKemKeypair, MLKEM768_SEED_LEN},
};

use super::{MAX_SKIP, PeerSession, SessionState};

const SESSION_STATE_VERSION: u8 = 2;
const RATCHET_KEM_CONTEXT_DOMAIN: &[u8] = b"tacitus/ratchet-kem/v5\0";

type RatchetKeyPair = (Zeroizing<[u8; 32]>, Zeroizing<[u8; 32]>);

#[derive(Clone)]
pub(super) struct SkippedKey {
    pub(super) ratchet_id: [u8; 32],
    pub(super) message_number: u32,
    pub(super) message_key: [u8; 32],
}

impl Drop for SkippedKey {
    fn drop(&mut self) {
        self.message_key.zeroize();
    }
}

#[derive(Clone)]
pub(super) struct Ratchet {
    pub(super) own: IdentityDocument,
    pub(super) peer: IdentityDocument,
    pub(super) session_id: [u8; 16],
    pub(super) root: [u8; 32],
    pub(super) own_kem: HybridKemKeypair,
    pub(super) own_kem_ek: Vec<u8>,
    pub(super) peer_kem_ek: Vec<u8>,
    pub(super) peer_ratchet_id: [u8; 32],
    pub(super) send_kem_ct: Option<Vec<u8>>,
    pub(super) sending_chain: [u8; 32],
    pub(super) receiving_chain: Option<[u8; 32]>,
    pub(super) sent: u32,
    pub(super) received: u32,
    pub(super) previous_sent: u32,
    pub(super) skipped_keys: Vec<SkippedKey>,
}

impl Drop for Ratchet {
    fn drop(&mut self) {
        self.root.zeroize();
        self.sending_chain.zeroize();
        if let Some(chain) = &mut self.receiving_chain {
            chain.zeroize();
        }
    }
}

impl Ratchet {
    pub(super) fn skip_receiving_keys(&mut self, until: u32) -> Result<(), ProtocolError> {
        let skip = until
            .checked_sub(self.received)
            .ok_or_else(|| error("out-of-order or replayed message"))?;
        if skip as usize > MAX_SKIP {
            return Err(error("excessive skipped messages"));
        }
        if self.receiving_chain.is_none() {
            return Err(error("receiving chain not initialized"));
        }
        while self.received < until {
            let current_chain = self
                .receiving_chain
                .as_mut()
                .ok_or_else(|| error("receiving chain not initialized"))?;
            let (mut next_chain, mut message_key) = chain_keys(current_chain);
            current_chain.zeroize();
            *current_chain = next_chain;
            next_chain.zeroize();
            self.store_skipped_key(self.peer_ratchet_id, self.received, message_key);
            message_key.zeroize();
            self.received += 1;
        }
        Ok(())
    }

    pub(super) fn store_skipped_key(
        &mut self,
        ratchet_id: [u8; 32],
        message_number: u32,
        message_key: [u8; 32],
    ) {
        if let Some(existing) = self
            .skipped_keys
            .iter_mut()
            .find(|entry| entry.ratchet_id == ratchet_id && entry.message_number == message_number)
        {
            existing.message_key.zeroize();
            existing.message_key = message_key;
            return;
        }
        self.skipped_keys.push(SkippedKey {
            ratchet_id,
            message_number,
            message_key,
        });
        while self.skipped_keys.len() > MAX_SKIP {
            self.skipped_keys[0].message_key.zeroize();
            self.skipped_keys.remove(0);
        }
    }

    pub(super) fn ratchet(
        &mut self,
        peer_kem_ek: Vec<u8>,
        peer_kem_ct: &[u8],
    ) -> Result<(), ProtocolError> {
        HybridKemKeypair::validate_encapsulation_key(&peer_kem_ek)?;
        let recv_ctx = ratchet_kem_context(&self.session_id, &peer_kem_ek);
        let shared_recv = self.own_kem.decapsulate(peer_kem_ct, &recv_ctx)?;
        let (next_root, receiving_chain) = ratchet_keys(&self.root, &shared_recv)?;
        drop(shared_recv);

        let next_own_kem = HybridKemKeypair::generate()?;
        let next_own_ek = next_own_kem.encapsulation_key()?;
        let send_ctx = ratchet_kem_context(&self.session_id, &next_own_ek);
        let (next_send_ct, shared_send) = HybridKemKeypair::encapsulate(&peer_kem_ek, &send_ctx)?;
        let (final_root, sending_chain) = ratchet_keys(&next_root, &shared_send)?;
        drop(shared_send);

        let peer_ratchet_id = ratchet_id_for_ek(&peer_kem_ek);
        self.previous_sent = self.sent;
        self.sent = 0;
        self.received = 0;
        self.peer_kem_ek = peer_kem_ek;
        self.peer_ratchet_id = peer_ratchet_id;
        self.root.zeroize();
        self.root = *final_root;
        if let Some(chain) = &mut self.receiving_chain {
            chain.zeroize();
        }
        self.receiving_chain = Some(*receiving_chain);
        self.own_kem = next_own_kem;
        self.own_kem_ek = next_own_ek;
        self.send_kem_ct = Some(next_send_ct);
        self.sending_chain.zeroize();
        self.sending_chain = *sending_chain;
        Ok(())
    }
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct IdentitySnapshot {
    nickname: String,
    public_key: String,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct PeerSkippedKeySnapshot {
    ratchet_id: String,
    message_number: u32,
    message_key: String,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct PeerSessionSnapshot {
    version: u8,
    own: IdentitySnapshot,
    peer: IdentitySnapshot,
    session_id: String,
    root: String,
    own_x25519_secret: String,
    own_mlkem_seed: String,
    own_kem_ek: String,
    peer_kem_ek: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    send_kem_ct: Option<String>,
    sending_chain: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    receiving_chain: Option<String>,
    sent: u32,
    received: u32,
    previous_sent: u32,
    skipped_keys: Vec<PeerSkippedKeySnapshot>,
}

impl Drop for PeerSessionSnapshot {
    fn drop(&mut self) {
        self.root.zeroize();
        self.own_x25519_secret.zeroize();
        self.own_mlkem_seed.zeroize();
        self.sending_chain.zeroize();
        if let Some(chain) = &mut self.receiving_chain {
            chain.zeroize();
        }
        for entry in &mut self.skipped_keys {
            entry.message_key.zeroize();
        }
    }
}

impl PeerSession {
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
            own_x25519_secret: encode(ratchet.own_kem.x25519_secret()),
            own_mlkem_seed: encode(ratchet.own_kem.mlkem_seed()),
            own_kem_ek: encode(&ratchet.own_kem_ek),
            peer_kem_ek: encode(&ratchet.peer_kem_ek),
            send_kem_ct: ratchet.send_kem_ct.as_deref().map(encode),
            sending_chain: encode(&ratchet.sending_chain),
            receiving_chain: ratchet.receiving_chain.as_ref().map(|chain| encode(chain)),
            sent: ratchet.sent,
            received: ratchet.received,
            previous_sent: ratchet.previous_sent,
            skipped_keys: ratchet
                .skipped_keys
                .iter()
                .map(|entry| PeerSkippedKeySnapshot {
                    ratchet_id: encode(&entry.ratchet_id),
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
        let own_kem_ek = decode(&snapshot.own_kem_ek, "invalid ratchet key")?;
        let peer_kem_ek = decode(&snapshot.peer_kem_ek, "invalid ratchet key")?;
        if own_kem_ek.len() != HYBRID_KEM_EK_LEN || peer_kem_ek.len() != HYBRID_KEM_EK_LEN {
            return Err(error("invalid ratchet key"));
        }
        HybridKemKeypair::validate_encapsulation_key(&peer_kem_ek)?;

        let send_kem_ct = match snapshot.send_kem_ct.as_deref() {
            Some(raw) => {
                let bytes = decode(raw, "invalid ratchet ciphertext")?;
                if bytes.len() != HYBRID_KEM_CT_LEN {
                    return Err(error("invalid ratchet ciphertext"));
                }
                Some(bytes)
            }
            None => None,
        };

        let x25519_sk = Zeroizing::new(decode_secret_fixed::<32>(
            &snapshot.own_x25519_secret,
            "invalid ratchet key",
        )?);
        let mlkem_seed = Zeroizing::new(decode_secret_fixed::<MLKEM768_SEED_LEN>(
            &snapshot.own_mlkem_seed,
            "invalid ratchet key",
        )?);
        let own_kem = HybridKemKeypair::from_seeds(*x25519_sk, *mlkem_seed)?;
        if own_kem.encapsulation_key()? != own_kem_ek {
            return Err(error("invalid ratchet key"));
        }

        let peer_ratchet_id = ratchet_id_for_ek(&peer_kem_ek);
        let mut ratchet = Ratchet {
            own,
            peer,
            session_id,
            root: [0; 32],
            own_kem,
            own_kem_ek,
            peer_kem_ek,
            peer_ratchet_id,
            send_kem_ct,
            sending_chain: [0; 32],
            receiving_chain: None,
            sent: snapshot.sent,
            received: snapshot.received,
            previous_sent: snapshot.previous_sent,
            skipped_keys: Vec::with_capacity(snapshot.skipped_keys.len()),
        };
        ratchet.root = decode_secret_fixed::<32>(&snapshot.root, "invalid root key")?;
        ratchet.sending_chain =
            decode_secret_fixed::<32>(&snapshot.sending_chain, "invalid chain key")?;
        ratchet.receiving_chain = match snapshot.receiving_chain.as_deref() {
            Some(raw) => {
                let chain = decode_secret_fixed::<32>(raw, "invalid chain key")?;
                if chain == [0; 32] && snapshot.received == 0 {
                    None
                } else {
                    Some(chain)
                }
            }
            None => {
                if snapshot.received != 0 {
                    return Err(error("invalid chain key"));
                }
                None
            }
        };
        if ratchet.receiving_chain.is_none() && !snapshot.skipped_keys.is_empty() {
            return Err(error("invalid skipped key in session state"));
        }
        for entry in &snapshot.skipped_keys {
            let ratchet_id = decode_fixed::<32>(&entry.ratchet_id, "invalid ratchet key")?;
            if ratchet_id == [0; 32]
                || (ratchet_id == ratchet.peer_ratchet_id
                    && entry.message_number >= ratchet.received)
            {
                return Err(error("invalid skipped key in session state"));
            }
            if ratchet.skipped_keys.iter().any(|existing| {
                existing.ratchet_id == ratchet_id && existing.message_number == entry.message_number
            }) {
                return Err(error("duplicate skipped key in session state"));
            }
            let message_key = decode_secret_fixed::<32>(&entry.message_key, "invalid message key")?;
            ratchet.skipped_keys.push(SkippedKey {
                ratchet_id,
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
}

pub(super) fn ratchet_id_for_ek(ek: &[u8]) -> [u8; 32] {
    Sha256::digest(ek).into()
}

pub(super) fn ratchet_kem_context(session_id: &[u8; 16], advertised_ek: &[u8]) -> Vec<u8> {
    let mut ctx = Vec::with_capacity(
        RATCHET_KEM_CONTEXT_DOMAIN.len() + session_id.len() + advertised_ek.len(),
    );
    ctx.extend_from_slice(RATCHET_KEM_CONTEXT_DOMAIN);
    ctx.extend_from_slice(session_id);
    ctx.extend_from_slice(advertised_ek);
    ctx
}

pub(super) fn hkdf_key(
    hkdf: &Hkdf<Sha384>,
    label: &[u8],
) -> Result<Zeroizing<[u8; 32]>, ProtocolError> {
    let mut key = Zeroizing::new([0_u8; 32]);
    hkdf.expand(label, &mut *key)
        .map_err(|_| error("key derivation failed"))?;
    Ok(key)
}

pub(super) fn ratchet_keys(
    root: &[u8; 32],
    shared: &[u8; 32],
) -> Result<RatchetKeyPair, ProtocolError> {
    let hkdf = Hkdf::<Sha384>::new(Some(root), shared);
    Ok((hkdf_key(&hkdf, b"root")?, hkdf_key(&hkdf, b"chain")?))
}

pub(crate) fn chain_keys(chain: &[u8; 32]) -> ([u8; 32], [u8; 32]) {
    type HmacSha384 = Hmac<Sha384>;
    let mut next_mac = HmacSha384::new_from_slice(chain).expect("HMAC accepts any key size");
    next_mac.update(&[2]);
    let next_full = next_mac.finalize().into_bytes();
    let mut next = [0_u8; 32];
    next.copy_from_slice(&next_full[..32]);

    let mut msg_mac = HmacSha384::new_from_slice(chain).expect("HMAC accepts any key size");
    msg_mac.update(&[1]);
    let msg_full = msg_mac.finalize().into_bytes();
    let mut message = [0_u8; 32];
    message.copy_from_slice(&msg_full[..32]);

    (next, message)
}
