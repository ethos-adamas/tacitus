//! Signal-style SFrame per-frame AES-128-GCM media encryption with HKDF epoch ratchet.
//!
//! Wire format per frame:
//! - `header_byte`: `(key_id & 0x07) << 5 | ((ctr_len - 1) & 0x07) << 2`
//!   - bits `7..=5`: 3-bit `key_id` (`0..=7`)
//!   - bits `4..=2`: 3-bit `ctr_len - 1` (`ctr_len` in `1..=8`)
//!   - bits `1..=0`: reserved (`0`)
//! - `ctr_bytes`: minimal big-endian encoding of `counter: u64` (`0` encoded as `[0x00]`)
//! - `aad`: `&[header_byte, ...ctr_bytes]`
//! - `nonce` (12 bytes): `base_iv XOR zero_padded_12B_big_endian(counter)`
//! - frame payload: `aad || aes_128_gcm_encrypt(key, nonce, plaintext, aad)`

use std::{fmt, mem};

use aes_gcm::{
    Aes128Gcm, KeyInit, Nonce,
    aead::{Aead, Payload},
};
use hkdf::Hkdf;
use p256::elliptic_curve::zeroize::{Zeroize, ZeroizeOnDrop};
use sha2::Sha256;

/// HKDF salt for deriving the per-epoch AES-128-GCM key and 96-bit base IV.
pub const SFRAME_HKDF_SALT: &[u8] = b"tacitus-sframe-v4";
/// HKDF info label for deriving the 16-byte AES-128-GCM key.
pub const SFRAME_KEY_INFO: &[u8] = b"aes-128-gcm-key";
/// HKDF info label for deriving the 12-byte AES-128-GCM base IV.
pub const SFRAME_IV_INFO: &[u8] = b"aes-128-gcm-iv";
/// HKDF salt for ratcheting an epoch secret forward to the next epoch.
pub const SFRAME_RATCHET_SALT: &[u8] = b"tacitus-sframe-ratchet-v4";
/// HKDF info label for deriving the 32-byte next epoch secret.
pub const SFRAME_RATCHET_INFO: &[u8] = b"next-epoch";
/// Size of the sliding anti-replay window in frames per `key_id`.
pub const SFRAME_REPLAY_WINDOW: u64 = 128;

const AES_GCM_TAG_LEN: usize = 16;
const KEY_ID_MASK: u8 = 0x07;
const RESERVED_BITS_MASK: u8 = 0x03;

/// Errors returned by SFrame encryption and decryption operations.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SFrameError {
    /// Sender frame counter reached `u64::MAX`; caller must ratchet to a new epoch.
    CounterOverflow,
    /// Frame header is truncated, has non-zero reserved bits, or uses non-canonical counter encoding.
    InvalidHeader,
    /// Frame `key_id` does not match either the receiver's active epoch or grace previous epoch.
    UnknownKeyId,
    /// Frame counter was already accepted or lies behind the 128-frame anti-replay window.
    ReplayDetected,
    /// Underlying AES-128-GCM encryption failed.
    EncryptionFailed,
    /// AES-128-GCM authentication tag verification failed.
    DecryptionFailed,
}

impl fmt::Display for SFrameError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        let message = match self {
            Self::CounterOverflow => "sframe counter overflow",
            Self::InvalidHeader => "invalid sframe header",
            Self::UnknownKeyId => "unknown sframe key id",
            Self::ReplayDetected => "sframe replay detected",
            Self::EncryptionFailed => "sframe encryption failed",
            Self::DecryptionFailed => "sframe decryption failed",
        };
        formatter.write_str(message)
    }
}

impl std::error::Error for SFrameError {}

/// Derives the 16-byte AES-128-GCM key and 12-byte base IV from a 32-byte epoch secret.
fn derive_epoch_key_and_iv(epoch_secret: &[u8; 32]) -> ([u8; 16], [u8; 12]) {
    let hkdf = Hkdf::<Sha256>::new(Some(SFRAME_HKDF_SALT), epoch_secret);
    let mut key = [0_u8; 16];
    let mut base_iv = [0_u8; 12];
    hkdf.expand(SFRAME_KEY_INFO, &mut key)
        .expect("HKDF-SHA256 output length 16 is valid");
    hkdf.expand(SFRAME_IV_INFO, &mut base_iv)
        .expect("HKDF-SHA256 output length 12 is valid");
    (key, base_iv)
}

/// Advances a 32-byte epoch secret one step forward via HKDF-SHA256.
fn ratchet_epoch_secret(epoch_secret: &[u8; 32]) -> [u8; 32] {
    let hkdf = Hkdf::<Sha256>::new(Some(SFRAME_RATCHET_SALT), epoch_secret);
    let mut next_secret = [0_u8; 32];
    hkdf.expand(SFRAME_RATCHET_INFO, &mut next_secret)
        .expect("HKDF-SHA256 output length 32 is valid");
    next_secret
}

/// Encodes `counter` in minimal big-endian form (`0` as `[0x00]`), returning `(buffer, len)`.
fn encode_counter(counter: u64) -> ([u8; 8], usize) {
    if counter == 0 {
        return ([0_u8; 8], 1);
    }
    let be = counter.to_be_bytes();
    let leading_zero_bytes = (counter.leading_zeros() / 8) as usize;
    let ctr_len = 8 - leading_zero_bytes;
    let mut out = [0_u8; 8];
    out[..ctr_len].copy_from_slice(&be[leading_zero_bytes..]);
    (out, ctr_len)
}

/// Decodes a canonical minimal big-endian counter slice of length `1..=8`.
fn decode_counter(ctr_bytes: &[u8]) -> Result<u64, SFrameError> {
    if ctr_bytes.is_empty() || ctr_bytes.len() > 8 {
        return Err(SFrameError::InvalidHeader);
    }
    if ctr_bytes.len() > 1 && ctr_bytes[0] == 0 {
        return Err(SFrameError::InvalidHeader);
    }
    let mut be = [0_u8; 8];
    be[8 - ctr_bytes.len()..].copy_from_slice(ctr_bytes);
    Ok(u64::from_be_bytes(be))
}

/// Computes `base_iv XOR zero_padded_12B_big_endian(counter)`.
fn derive_nonce(base_iv: &[u8; 12], counter: u64) -> [u8; 12] {
    let mut nonce = *base_iv;
    let ctr_be = counter.to_be_bytes();
    for (iv_byte, ctr_byte) in nonce[4..].iter_mut().zip(ctr_be.iter()) {
        *iv_byte ^= *ctr_byte;
    }
    nonce
}

/// Sender-side SFrame media encryptor with monotonic frame counter and HKDF epoch ratchet.
pub struct SFrameSender {
    epoch_secret: [u8; 32],
    key: [u8; 16],
    base_iv: [u8; 12],
    key_id: u8,
    next_counter: Option<u64>,
}

impl SFrameSender {
    /// Creates a new SFrame sender initialized for `epoch_secret` and `key_id` (masked to `0..=7`).
    pub fn new(epoch_secret: &[u8; 32], key_id: u8) -> Self {
        let (key, base_iv) = derive_epoch_key_and_iv(epoch_secret);
        Self {
            epoch_secret: *epoch_secret,
            key,
            base_iv,
            key_id: key_id & KEY_ID_MASK,
            next_counter: Some(0),
        }
    }

    /// Returns the active 3-bit `key_id` (`0..=7`).
    pub fn key_id(&self) -> u8 {
        self.key_id
    }

    /// Returns the next frame counter to be used, or `None` if exhausted.
    pub fn next_counter(&self) -> Option<u64> {
        self.next_counter
    }

    /// Advances the epoch secret via HKDF, increments `key_id = (key_id + 1) & 0x07`,
    /// resets the frame counter to `0`, and returns the new 32-byte epoch secret.
    pub fn ratchet(&mut self) -> [u8; 32] {
        let next_secret = ratchet_epoch_secret(&self.epoch_secret);
        let (next_key, next_iv) = derive_epoch_key_and_iv(&next_secret);
        self.epoch_secret.zeroize();
        self.key.zeroize();
        self.base_iv.zeroize();
        self.epoch_secret = next_secret;
        self.key = next_key;
        self.base_iv = next_iv;
        self.key_id = (self.key_id + 1) & KEY_ID_MASK;
        self.next_counter = Some(0);
        next_secret
    }

    /// Encrypts a media frame payload with AES-128-GCM and prepends the authenticated SFrame header.
    pub fn encrypt_frame(&mut self, plaintext: &[u8]) -> Result<Vec<u8>, SFrameError> {
        let counter = self.next_counter.ok_or(SFrameError::CounterOverflow)?;
        let (ctr_buf, ctr_len) = encode_counter(counter);
        let header_byte = ((self.key_id & KEY_ID_MASK) << 5) | (((ctr_len as u8 - 1) & 0x07) << 2);

        let mut aad_buf = [0_u8; 9];
        aad_buf[0] = header_byte;
        aad_buf[1..1 + ctr_len].copy_from_slice(&ctr_buf[..ctr_len]);
        let aad = &aad_buf[..1 + ctr_len];

        let nonce = derive_nonce(&self.base_iv, counter);
        let cipher = Aes128Gcm::new((&self.key).into());
        let ciphertext = cipher
            .encrypt(
                Nonce::from_slice(&nonce),
                Payload {
                    msg: plaintext,
                    aad,
                },
            )
            .map_err(|_| SFrameError::EncryptionFailed)?;

        self.next_counter = counter.checked_add(1);

        let mut frame = Vec::with_capacity(aad.len() + ciphertext.len());
        frame.extend_from_slice(aad);
        frame.extend_from_slice(&ciphertext);
        Ok(frame)
    }
}

impl Drop for SFrameSender {
    fn drop(&mut self) {
        self.epoch_secret.zeroize();
        self.key.zeroize();
        self.base_iv.zeroize();
    }
}

impl ZeroizeOnDrop for SFrameSender {}

/// Sliding 128-frame anti-replay window tracking accepted frame counters for a single epoch.
struct ReplayWindow {
    initialized: bool,
    max_counter: u64,
    /// Bit `i` (`0 <= i < 128`) is set iff `max_counter - i` has been authenticated and accepted.
    bitmap: u128,
}

impl ReplayWindow {
    fn new() -> Self {
        Self {
            initialized: false,
            max_counter: 0,
            bitmap: 0,
        }
    }

    fn check(&self, counter: u64) -> Result<(), SFrameError> {
        if !self.initialized || counter > self.max_counter {
            return Ok(());
        }
        let diff = self.max_counter - counter;
        if diff >= SFRAME_REPLAY_WINDOW {
            return Err(SFrameError::ReplayDetected);
        }
        if (self.bitmap & (1_u128 << diff)) != 0 {
            return Err(SFrameError::ReplayDetected);
        }
        Ok(())
    }

    fn accept(&mut self, counter: u64) {
        if !self.initialized {
            self.initialized = true;
            self.max_counter = counter;
            self.bitmap = 1_u128;
            return;
        }
        if counter > self.max_counter {
            let diff = counter - self.max_counter;
            if diff >= SFRAME_REPLAY_WINDOW {
                self.bitmap = 1_u128;
            } else {
                self.bitmap = (self.bitmap << diff) | 1_u128;
            }
            self.max_counter = counter;
        } else {
            let diff = self.max_counter - counter;
            if diff < SFRAME_REPLAY_WINDOW {
                self.bitmap |= 1_u128 << diff;
            }
        }
    }
}

struct EpochKeySlot {
    key_id: u8,
    key: [u8; 16],
    base_iv: [u8; 12],
    replay: ReplayWindow,
}

impl EpochKeySlot {
    fn new(epoch_secret: &[u8; 32], key_id: u8) -> Self {
        let (key, base_iv) = derive_epoch_key_and_iv(epoch_secret);
        Self {
            key_id: key_id & KEY_ID_MASK,
            key,
            base_iv,
            replay: ReplayWindow::new(),
        }
    }
}

impl Drop for EpochKeySlot {
    fn drop(&mut self) {
        self.key.zeroize();
        self.base_iv.zeroize();
    }
}

impl ZeroizeOnDrop for EpochKeySlot {}

/// Receiver-side SFrame media decryptor with per-`key_id` 128-frame anti-replay window
/// and single-epoch grace retention for in-flight packets during key rotation.
pub struct SFrameReceiver {
    current: EpochKeySlot,
    previous: Option<EpochKeySlot>,
}

impl SFrameReceiver {
    /// Creates a new SFrame receiver initialized with `epoch_secret` and `key_id` (masked to `0..=7`).
    pub fn new(epoch_secret: &[u8; 32], key_id: u8) -> Self {
        Self {
            current: EpochKeySlot::new(epoch_secret, key_id),
            previous: None,
        }
    }

    /// Returns the receiver's active 3-bit `key_id` (`0..=7`).
    pub fn current_key_id(&self) -> u8 {
        self.current.key_id
    }

    /// Installs a new epoch key, retaining the immediately preceding `key_id` slot
    /// so in-flight packets can still be decrypted during key rotation.
    pub fn set_epoch_key(&mut self, epoch_secret: &[u8; 32], key_id: u8) {
        let masked_id = key_id & KEY_ID_MASK;
        let next = EpochKeySlot::new(epoch_secret, masked_id);
        if self.current.key_id == masked_id {
            self.current = next;
        } else {
            let previous = mem::replace(&mut self.current, next);
            self.previous = Some(previous);
        }
    }

    /// Authenticates and decrypts an SFrame media frame, rejecting replays and tampered headers.
    pub fn decrypt_frame(&mut self, frame: &[u8]) -> Result<Vec<u8>, SFrameError> {
        let header_byte = *frame.first().ok_or(SFrameError::InvalidHeader)?;
        if (header_byte & RESERVED_BITS_MASK) != 0 {
            return Err(SFrameError::InvalidHeader);
        }

        let key_id = (header_byte >> 5) & KEY_ID_MASK;
        let ctr_len = (((header_byte >> 2) & 0x07) as usize) + 1;
        let aad_len = 1 + ctr_len;
        if frame.len() < aad_len + AES_GCM_TAG_LEN {
            return Err(SFrameError::InvalidHeader);
        }

        let aad = &frame[..aad_len];
        let counter = decode_counter(&frame[1..aad_len])?;
        let ciphertext = &frame[aad_len..];

        let slot = if self.current.key_id == key_id {
            &mut self.current
        } else if let Some(previous) = self.previous.as_mut()
            && previous.key_id == key_id
        {
            previous
        } else {
            return Err(SFrameError::UnknownKeyId);
        };

        slot.replay.check(counter)?;

        let nonce = derive_nonce(&slot.base_iv, counter);
        let cipher = Aes128Gcm::new((&slot.key).into());
        let plaintext = cipher
            .decrypt(
                Nonce::from_slice(&nonce),
                Payload {
                    msg: ciphertext,
                    aad,
                },
            )
            .map_err(|_| SFrameError::DecryptionFailed)?;

        slot.replay.accept(counter);
        Ok(plaintext)
    }
}

impl ZeroizeOnDrop for SFrameReceiver {}

#[cfg(test)]
mod tests {
    use super::*;

    fn to_hex(bytes: &[u8]) -> String {
        let mut out = String::with_capacity(bytes.len() * 2);
        for byte in bytes {
            use std::fmt::Write as _;
            let _ = write!(&mut out, "{byte:02x}");
        }
        out
    }

    fn expected_header(key_id: u8, ctr_len: u8) -> u8 {
        ((key_id & 0x07) << 5) | (((ctr_len - 1) & 0x07) << 2)
    }

    #[test]
    fn round_trip_encrypt_and_decrypt_various_payloads_and_counter_widths() {
        // Given: a sender and receiver sharing the same epoch secret and key_id
        let secret = [0x11_u8; 32];
        let mut sender = SFrameSender::new(&secret, 3);
        let mut receiver = SFrameReceiver::new(&secret, 3);

        // When: encrypting empty, short, and multi-byte counter frames (0, 255, 256, u64::MAX)
        let f_empty = sender.encrypt_frame(b"").expect("encrypt empty frame");
        let f_one = sender
            .encrypt_frame(b"opus-audio-packet")
            .expect("encrypt second frame");
        sender.next_counter = Some(255);
        let f_255 = sender.encrypt_frame(b"ctr-255").expect("encrypt ctr 255");
        let f_256 = sender.encrypt_frame(b"ctr-256").expect("encrypt ctr 256");
        sender.next_counter = Some(0x0102_0304_0506);
        let f_six = sender
            .encrypt_frame(b"ctr-six-bytes")
            .expect("encrypt 6-byte ctr");
        sender.next_counter = Some(u64::MAX);
        let f_max = sender.encrypt_frame(b"ctr-max").expect("encrypt u64::MAX");

        // Then: headers encode minimal counter lengths and all frames decrypt identically
        assert_eq!(f_empty.len(), 1 + 1 + AES_GCM_TAG_LEN);
        assert_eq!(f_255[0], expected_header(3, 1));
        assert_eq!(f_255[1], 0xff);
        assert_eq!(f_256[0], expected_header(3, 2));
        assert_eq!(&f_256[1..3], &[0x01, 0x00]);
        assert_eq!(f_six[0], expected_header(3, 6));
        assert_eq!(f_max[0], expected_header(3, 8));

        assert_eq!(receiver.decrypt_frame(&f_empty).unwrap(), b"");
        assert_eq!(
            receiver.decrypt_frame(&f_one).unwrap(),
            b"opus-audio-packet"
        );
        assert_eq!(receiver.decrypt_frame(&f_255).unwrap(), b"ctr-255");
        assert_eq!(receiver.decrypt_frame(&f_256).unwrap(), b"ctr-256");
        assert_eq!(receiver.decrypt_frame(&f_six).unwrap(), b"ctr-six-bytes");
        assert_eq!(receiver.decrypt_frame(&f_max).unwrap(), b"ctr-max");
    }

    #[test]
    fn rejects_tampered_header_ciphertext_and_tag_without_mutating_replay_window() {
        // Given: a valid encrypted frame at counter 0
        let secret = [0x22_u8; 32];
        let mut sender = SFrameSender::new(&secret, 2);
        let mut receiver = SFrameReceiver::new(&secret, 2);
        let valid = sender
            .encrypt_frame(b"vp8-keyframe-payload")
            .expect("encrypt valid frame");

        // When: tampering with counter byte, ciphertext byte, auth tag, and reserved header bits
        let mut bad_ctr = valid.clone();
        bad_ctr[1] ^= 0x01;
        let mut bad_ct = valid.clone();
        bad_ct[2] ^= 0x80;
        let mut bad_tag = valid.clone();
        let last = bad_tag.len() - 1;
        bad_tag[last] ^= 0x01;
        let mut bad_reserved = valid.clone();
        bad_reserved[0] |= 0x01;
        let mut bad_key_id = valid.clone();
        bad_key_id[0] ^= 0x20;

        // Then: all tampered frames fail AND the original authentic frame still decrypts cleanly
        assert_eq!(
            receiver.decrypt_frame(&bad_ctr),
            Err(SFrameError::DecryptionFailed)
        );
        assert_eq!(
            receiver.decrypt_frame(&bad_ct),
            Err(SFrameError::DecryptionFailed)
        );
        assert_eq!(
            receiver.decrypt_frame(&bad_tag),
            Err(SFrameError::DecryptionFailed)
        );
        assert_eq!(
            receiver.decrypt_frame(&bad_reserved),
            Err(SFrameError::InvalidHeader)
        );
        assert_eq!(
            receiver.decrypt_frame(&bad_key_id),
            Err(SFrameError::UnknownKeyId)
        );
        assert_eq!(
            receiver.decrypt_frame(&valid).unwrap(),
            b"vp8-keyframe-payload"
        );
    }

    #[test]
    fn rejects_malformed_and_non_canonical_headers() {
        // Given: a receiver initialized on key_id 0
        let secret = [0x33_u8; 32];
        let mut receiver = SFrameReceiver::new(&secret, 0);

        // When / Then: empty, truncated, and leading-zero multi-byte counter frames are rejected
        assert_eq!(receiver.decrypt_frame(&[]), Err(SFrameError::InvalidHeader));
        assert_eq!(
            receiver.decrypt_frame(&[0x00, 0x00, 0x01]),
            Err(SFrameError::InvalidHeader)
        );

        let mut non_canonical = vec![0_u8; 1 + 2 + AES_GCM_TAG_LEN];
        non_canonical[0] = (2 - 1) << 2; // key_id = 0, ctr_len = 2
        non_canonical[1] = 0x00; // non-canonical leading zero
        non_canonical[2] = 0x05;
        assert_eq!(
            receiver.decrypt_frame(&non_canonical),
            Err(SFrameError::InvalidHeader)
        );
    }

    #[test]
    fn rejects_replays_and_accepts_out_of_order_frames_within_128_frame_window() {
        // Given: 130 sequentially encrypted frames (counters 0..=129)
        let secret = [0x44_u8; 32];
        let mut sender = SFrameSender::new(&secret, 4);
        let mut receiver = SFrameReceiver::new(&secret, 4);
        let frames: Vec<Vec<u8>> = (0..130)
            .map(|idx| {
                sender
                    .encrypt_frame(format!("frame-{idx}").as_bytes())
                    .expect("encrypt frame")
            })
            .collect();

        // When: receiving counter 128 first, then exact window boundary 1, out-of-window 0, and duplicates
        let p128 = receiver.decrypt_frame(&frames[128]);
        let p1 = receiver.decrypt_frame(&frames[1]);
        let p64 = receiver.decrypt_frame(&frames[64]);
        let p0_too_old = receiver.decrypt_frame(&frames[0]);
        let p128_replay = receiver.decrypt_frame(&frames[128]);
        let p64_replay = receiver.decrypt_frame(&frames[64]);
        let p129 = receiver.decrypt_frame(&frames[129]);
        let p1_now_too_old = receiver.decrypt_frame(&frames[1]);
        let p2_boundary = receiver.decrypt_frame(&frames[2]);

        // Then: in-window unseen frames succeed, while duplicates and frames >= 128 behind max fail
        assert_eq!(p128.unwrap(), b"frame-128");
        assert_eq!(p1.unwrap(), b"frame-1");
        assert_eq!(p64.unwrap(), b"frame-64");
        assert_eq!(p0_too_old, Err(SFrameError::ReplayDetected));
        assert_eq!(p128_replay, Err(SFrameError::ReplayDetected));
        assert_eq!(p64_replay, Err(SFrameError::ReplayDetected));
        assert_eq!(p129.unwrap(), b"frame-129");
        assert_eq!(p1_now_too_old, Err(SFrameError::ReplayDetected));
        assert_eq!(p2_boundary.unwrap(), b"frame-2");
    }

    #[test]
    fn epoch_ratchet_rotates_key_id_wraps_mod_8_and_keeps_previous_key_grace() {
        // Given: sender and receiver starting at key_id 7 so the first ratchet wraps to 0
        let initial_secret = [0x55_u8; 32];
        let mut sender = SFrameSender::new(&initial_secret, 7);
        let mut receiver = SFrameReceiver::new(&initial_secret, 7);

        let e0_f0 = sender.encrypt_frame(b"epoch0-0").unwrap();
        let e0_f1_inflight = sender.encrypt_frame(b"epoch0-1-inflight").unwrap();
        assert_eq!(receiver.decrypt_frame(&e0_f0).unwrap(), b"epoch0-0");

        // When: sender ratchets to epoch 1 (key_id 0) and receiver installs the new epoch key
        let secret_1 = sender.ratchet();
        assert_eq!(sender.key_id(), 0);
        assert_eq!(sender.next_counter(), Some(0));
        receiver.set_epoch_key(&secret_1, 0);
        assert_eq!(receiver.current_key_id(), 0);

        let e1_f0 = sender.encrypt_frame(b"epoch1-0").unwrap();
        let e1_f1_inflight = sender.encrypt_frame(b"epoch1-1-inflight").unwrap();

        // Then: both the new epoch frame and the in-flight previous epoch frame decrypt,
        // while replaying either old or new frames is rejected
        assert_eq!(receiver.decrypt_frame(&e1_f0).unwrap(), b"epoch1-0");
        assert_eq!(
            receiver.decrypt_frame(&e0_f1_inflight).unwrap(),
            b"epoch0-1-inflight"
        );
        assert_eq!(
            receiver.decrypt_frame(&e0_f1_inflight),
            Err(SFrameError::ReplayDetected)
        );
        assert_eq!(
            receiver.decrypt_frame(&e0_f0),
            Err(SFrameError::ReplayDetected)
        );

        // When: ratcheting a second time to key_id 1, the grace slot for key_id 7 is evicted
        let secret_2 = sender.ratchet();
        assert_eq!(sender.key_id(), 1);
        receiver.set_epoch_key(&secret_2, 1);

        let e2_f0 = sender.encrypt_frame(b"epoch2-0").unwrap();
        assert_eq!(receiver.decrypt_frame(&e2_f0).unwrap(), b"epoch2-0");
        assert_eq!(
            receiver.decrypt_frame(&e1_f1_inflight).unwrap(),
            b"epoch1-1-inflight"
        );
        assert_eq!(
            receiver.decrypt_frame(&e0_f0),
            Err(SFrameError::UnknownKeyId)
        );
    }

    #[test]
    fn sender_rejects_counter_overflow_and_recovers_after_ratchet() {
        // Given: a sender positioned at the final valid counter value u64::MAX
        let secret = [0x66_u8; 32];
        let mut sender = SFrameSender::new(&secret, 0);
        sender.next_counter = Some(u64::MAX);

        // When: encrypting the u64::MAX frame succeeds and a subsequent call overflows
        let final_frame = sender.encrypt_frame(b"last-frame");
        let overflow = sender.encrypt_frame(b"past-overflow");

        // Then: overflow is rejected, and ratcheting resets counter to 0 on key_id 1
        assert!(final_frame.is_ok());
        assert_eq!(overflow, Err(SFrameError::CounterOverflow));
        assert_eq!(sender.next_counter(), None);

        let _next_secret = sender.ratchet();
        assert_eq!(sender.key_id(), 1);
        assert_eq!(sender.next_counter(), Some(0));
        assert!(sender.encrypt_frame(b"fresh-epoch").is_ok());
    }

    #[test]
    fn deterministic_known_answer_golden_vectors_match_web_crypto() {
        // Given: fixed epoch_secret = [0x42; 32], key_id = 1, plaintext = b"tacitus-sframe-vector"
        let epoch_secret = [0x42_u8; 32];
        let plaintext = b"tacitus-sframe-vector";
        let (derived_key, derived_iv) = derive_epoch_key_and_iv(&epoch_secret);

        let mut sender = SFrameSender::new(&epoch_secret, 1);
        let mut receiver = SFrameReceiver::new(&epoch_secret, 1);

        // When: encrypting counter = 0 on epoch 0, then counter = 300 on epoch 0, then ratcheting to epoch 1 (key_id = 2)
        let frame_ctr_0 = sender.encrypt_frame(plaintext).expect("encrypt vector 1");
        sender.next_counter = Some(300);
        let frame_ctr_300 = sender.encrypt_frame(plaintext).expect("encrypt vector 3");

        let next_secret = sender.ratchet();
        let (next_key, next_iv) = derive_epoch_key_and_iv(&next_secret);
        let frame_ratcheted = sender.encrypt_frame(plaintext).expect("encrypt vector 2");

        // Then: derived material and wire frames match the cross-language Web Crypto golden vectors bit-for-bit
        assert_eq!(to_hex(&derived_key), "683491eafb9ebd9beeef2c2a9ac478b6");
        assert_eq!(to_hex(&derived_iv), "18eae1c69ec5aff5c7a5b692");
        assert_eq!(
            to_hex(&frame_ctr_0),
            "20003fc293b09002b6201320514faa3d4cf2f95e67bd4fc0c7c6d5e7076b6e546af9a5ac4dc986"
        );

        assert_eq!(
            to_hex(&frame_ctr_300),
            "24012c1b0e8e14ef5184e0e490d03ad049c71acd4b08fbf830186e4a98df6bc14bc473439d9826ea"
        );

        assert_eq!(
            to_hex(&next_secret),
            "18b22d17b2fe96775747d1a097d6239eb530fbefb5be9fb4a68f5f89f820d0c0"
        );
        assert_eq!(to_hex(&next_key), "511ecbf9b7ce65acab8500f20356ace2");
        assert_eq!(to_hex(&next_iv), "6436a16380b46f755f3bc6c5");
        assert_eq!(
            to_hex(&frame_ratcheted),
            "4000abc4e34bba0ffcd702b77a47a4ab6a5a0eda35be9230156e410285537ba776ce7949eb407e"
        );

        assert_eq!(receiver.decrypt_frame(&frame_ctr_0).unwrap(), plaintext);
        assert_eq!(receiver.decrypt_frame(&frame_ctr_300).unwrap(), plaintext);
        receiver.set_epoch_key(&next_secret, 2);
        assert_eq!(receiver.decrypt_frame(&frame_ratcheted).unwrap(), plaintext);
    }
}
