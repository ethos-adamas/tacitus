use hkdf::Hkdf;
use hmac::{Hmac, KeyInit, Mac};
use p256::elliptic_curve::zeroize::{Zeroize, Zeroizing};
use serde::{Deserialize, Serialize};
use sha2::Sha256;
use x25519_dalek::{X25519_BASEPOINT_BYTES, x25519};

use crate::{
    ProtocolError,
    codec::{decode, decode_fixed, decode_secret_fixed, encode, fixed, random_array},
    error,
    identity::IdentityDocument,
};

use super::{MAX_SKIP, PeerSession, SessionState};

const SESSION_STATE_VERSION: u8 = 1;

type RatchetKeyPair = (Zeroizing<[u8; 32]>, Zeroizing<[u8; 32]>);

#[derive(Clone)]
pub(super) struct SkippedKey {
    pub(super) ratchet_key: [u8; 32],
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
    pub(super) own_secret: [u8; 32],
    pub(super) own_public: [u8; 32],
    pub(super) peer_public: [u8; 32],
    pub(super) sending_chain: [u8; 32],
    pub(super) receiving_chain: [u8; 32],
    pub(super) sent: u32,
    pub(super) received: u32,
    pub(super) previous_sent: u32,
    pub(super) skipped_keys: Vec<SkippedKey>,
}

impl Drop for Ratchet {
    fn drop(&mut self) {
        self.root.zeroize();
        self.own_secret.zeroize();
        self.sending_chain.zeroize();
        self.receiving_chain.zeroize();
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

    pub(super) fn store_skipped_key(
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

    pub(super) fn ratchet(&mut self, peer_public: [u8; 32]) -> Result<(), ProtocolError> {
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

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct IdentitySnapshot {
    nickname: String,
    public_key: String,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct PeerSkippedKeySnapshot {
    ratchet_key: String,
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
}

pub(super) fn hkdf_key(
    hkdf: &Hkdf<Sha256>,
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
    let hkdf = Hkdf::<Sha256>::new(Some(root), shared);
    Ok((hkdf_key(&hkdf, b"root")?, hkdf_key(&hkdf, b"chain")?))
}

pub(crate) fn chain_keys(chain: &[u8; 32]) -> ([u8; 32], [u8; 32]) {
    type HmacSha256 = Hmac<Sha256>;
    let mut next = HmacSha256::new_from_slice(chain).expect("HMAC accepts any key size");
    next.update(&[2]);
    let next: [u8; 32] = next.finalize().into_bytes().into();
    let mut message = HmacSha256::new_from_slice(chain).expect("HMAC accepts any key size");
    message.update(&[1]);
    let message: [u8; 32] = message.finalize().into_bytes().into();
    (next, message)
}

pub(super) fn checked_dh(
    secret: &[u8; 32],
    public: &[u8; 32],
) -> Result<Zeroizing<[u8; 32]>, ProtocolError> {
    let shared = Zeroizing::new(x25519(*secret, *public));
    if *shared == [0; 32] {
        return Err(error("invalid Diffie-Hellman key"));
    }
    Ok(shared)
}
