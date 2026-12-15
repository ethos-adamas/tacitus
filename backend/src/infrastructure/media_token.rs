use std::{fmt, str::FromStr, sync::Arc};

use base64::{
    Engine,
    engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD},
};
use sha2::{Digest, Sha256};

use crate::domain::identita::TacitusId;

pub const MEDIA_TOKEN_TTL_SECS: i64 = 86_400;
pub const TURN_CREDENTIAL_TTL_SECS: i64 = 12 * 60 * 60;

/// Stateless HMAC-SHA256 signer for ephemeral media upload/download bearer tokens.
#[derive(Clone)]
pub struct MediaTokenSigner {
    secret: Arc<[u8; 32]>,
}

impl fmt::Debug for MediaTokenSigner {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("MediaTokenSigner")
            .field("secret", &"<redacted>")
            .finish()
    }
}

impl MediaTokenSigner {
    /// Generates a fresh 256-bit OS-random signing key.
    pub fn random() -> Self {
        let mut key = [0_u8; 32];
        p256::elliptic_curve::common::getrandom::fill(&mut key)
            .expect("generatore casuale OS non disponibile");
        Self {
            secret: Arc::new(key),
        }
    }

    /// Derives a fixed 32-byte signing key from an explicit secret (exact if 32 bytes, SHA-256 otherwise).
    pub fn from_secret(secret: &[u8]) -> Self {
        let key: [u8; 32] = if secret.len() == 32 {
            secret.try_into().expect("lunghezza esatta 32")
        } else {
            Sha256::digest(secret).into()
        };
        Self {
            secret: Arc::new(key),
        }
    }

    /// Issues an ephemeral bearer token `<base64url(tacitus_id:exp)>.<base64url(hmac_sha256)>`.
    pub fn emetti(&self, tacitus_id: &TacitusId, now_unix: i64) -> String {
        let exp = now_unix.saturating_add(MEDIA_TOKEN_TTL_SECS);
        let payload = format!("{}:{exp}", tacitus_id.as_str());
        let payload_b64 = URL_SAFE_NO_PAD.encode(payload.as_bytes());
        let mac = hmac_sha256(self.secret.as_ref(), payload_b64.as_bytes());
        let mac_b64 = URL_SAFE_NO_PAD.encode(mac);
        format!("{payload_b64}.{mac_b64}")
    }

    /// Verifies token signature in constant time and enforces expiration (`exp > now_unix`).
    pub fn verifica(&self, token: &str, now_unix: i64) -> Option<TacitusId> {
        let (payload_b64, mac_b64) = token.split_once('.')?;
        if payload_b64.is_empty() || mac_b64.is_empty() || mac_b64.contains('.') {
            return None;
        }
        let decoded_mac = URL_SAFE_NO_PAD.decode(mac_b64.as_bytes()).ok()?;
        if decoded_mac.len() != 32 {
            return None;
        }
        let expected_mac = hmac_sha256(self.secret.as_ref(), payload_b64.as_bytes());
        if !constant_time_eq(&decoded_mac, &expected_mac) {
            return None;
        }
        let payload_bytes = URL_SAFE_NO_PAD.decode(payload_b64.as_bytes()).ok()?;
        let payload_str = std::str::from_utf8(&payload_bytes).ok()?;
        let (tid_raw, exp_raw) = payload_str.split_once(':')?;
        let exp: i64 = exp_raw.parse().ok()?;
        if exp <= now_unix {
            return None;
        }
        TacitusId::from_str(tid_raw).ok()
    }
}

/// Generates RFC 5389 / coturn `--use-auth-secret` ephemeral TURN credentials (12h TTL).
pub fn genera_credenziali_turn(
    secret: &str,
    tacitus_id: &TacitusId,
    now_unix: i64,
) -> (String, String) {
    let exp = now_unix.saturating_add(TURN_CREDENTIAL_TTL_SECS);
    let prefix: String = tacitus_id.as_str().chars().take(11).collect();
    let username = format!("{exp}:{prefix}");
    let digest = hmac_sha1(secret.as_bytes(), username.as_bytes());
    let credential = STANDARD.encode(digest);
    (username, credential)
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0_u8;
    for (&left, &right) in a.iter().zip(b.iter()) {
        diff |= left ^ right;
    }
    diff == 0
}

/// RFC 2104 HMAC-SHA256 using `sha2::Sha256`.
pub fn hmac_sha256(key: &[u8], data: &[u8]) -> [u8; 32] {
    const BLOCK_SIZE: usize = 64;
    let mut key_block = [0_u8; BLOCK_SIZE];
    if key.len() > BLOCK_SIZE {
        let hashed = Sha256::digest(key);
        key_block[..32].copy_from_slice(&hashed);
    } else {
        key_block[..key.len()].copy_from_slice(key);
    }
    let mut ipad = [0x36_u8; BLOCK_SIZE];
    let mut opad = [0x5c_u8; BLOCK_SIZE];
    for i in 0..BLOCK_SIZE {
        ipad[i] ^= key_block[i];
        opad[i] ^= key_block[i];
    }

    let mut inner = Sha256::new();
    inner.update(ipad);
    inner.update(data);
    let inner_hash = inner.finalize();

    let mut outer = Sha256::new();
    outer.update(opad);
    outer.update(inner_hash);
    outer.finalize().into()
}

/// RFC 3174 / FIPS 180-4 SHA-1 used exclusively for coturn REST HMAC-SHA1 TURN credentials.
pub fn sha1_digest(data: &[u8]) -> [u8; 20] {
    let mut h0: u32 = 0x6745_2301;
    let mut h1: u32 = 0xEFCD_AB89;
    let mut h2: u32 = 0x98BA_DCFE;
    let mut h3: u32 = 0x1032_5476;
    let mut h4: u32 = 0xC3D2_E1F0;

    let bit_len = (data.len() as u64).wrapping_mul(8);
    let mut padded = Vec::with_capacity(data.len() + 72);
    padded.extend_from_slice(data);
    padded.push(0x80);
    while padded.len() % 64 != 56 {
        padded.push(0);
    }
    padded.extend_from_slice(&bit_len.to_be_bytes());

    let mut w = [0_u32; 80];
    for chunk in padded.as_chunks::<64>().0 {
        for (i, &word) in chunk.as_chunks::<4>().0.iter().enumerate() {
            w[i] = u32::from_be_bytes(word);
        }
        for i in 16..80 {
            w[i] = (w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16]).rotate_left(1);
        }

        let mut a = h0;
        let mut b = h1;
        let mut c = h2;
        let mut d = h3;
        let mut e = h4;

        for (i, &wi) in w.iter().enumerate() {
            let (f, k) = match i {
                0..=19 => ((b & c) | ((!b) & d), 0x5A82_7999_u32),
                20..=39 => (b ^ c ^ d, 0x6ED9_EBA1_u32),
                40..=59 => ((b & c) | (b & d) | (c & d), 0x8F1B_BCDC_u32),
                _ => (b ^ c ^ d, 0xCA62_C1D6_u32),
            };
            let temp = a
                .rotate_left(5)
                .wrapping_add(f)
                .wrapping_add(e)
                .wrapping_add(k)
                .wrapping_add(wi);
            e = d;
            d = c;
            c = b.rotate_left(30);
            b = a;
            a = temp;
        }

        h0 = h0.wrapping_add(a);
        h1 = h1.wrapping_add(b);
        h2 = h2.wrapping_add(c);
        h3 = h3.wrapping_add(d);
        h4 = h4.wrapping_add(e);
    }

    let mut out = [0_u8; 20];
    out[0..4].copy_from_slice(&h0.to_be_bytes());
    out[4..8].copy_from_slice(&h1.to_be_bytes());
    out[8..12].copy_from_slice(&h2.to_be_bytes());
    out[12..16].copy_from_slice(&h3.to_be_bytes());
    out[16..20].copy_from_slice(&h4.to_be_bytes());
    out
}

/// RFC 2104 HMAC-SHA1 for coturn TURN REST API ephemeral credentials.
pub fn hmac_sha1(key: &[u8], data: &[u8]) -> [u8; 20] {
    const BLOCK_SIZE: usize = 64;
    let mut key_block = [0_u8; BLOCK_SIZE];
    if key.len() > BLOCK_SIZE {
        let hashed = sha1_digest(key);
        key_block[..20].copy_from_slice(&hashed);
    } else {
        key_block[..key.len()].copy_from_slice(key);
    }
    let mut ipad = [0x36_u8; BLOCK_SIZE];
    let mut opad = [0x5c_u8; BLOCK_SIZE];
    for i in 0..BLOCK_SIZE {
        ipad[i] ^= key_block[i];
        opad[i] ^= key_block[i];
    }

    let mut inner_buf = Vec::with_capacity(BLOCK_SIZE + data.len());
    inner_buf.extend_from_slice(&ipad);
    inner_buf.extend_from_slice(data);
    let inner_hash = sha1_digest(&inner_buf);

    let mut outer_buf = [0_u8; BLOCK_SIZE + 20];
    outer_buf[..BLOCK_SIZE].copy_from_slice(&opad);
    outer_buf[BLOCK_SIZE..].copy_from_slice(&inner_hash);
    sha1_digest(&outer_buf)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn to_hex(bytes: &[u8]) -> String {
        let mut out = String::with_capacity(bytes.len() * 2);
        for b in bytes {
            use std::fmt::Write as _;
            let _ = write!(&mut out, "{b:02x}");
        }
        out
    }

    #[test]
    fn hmac_sha256_rispetta_vettore_rfc4231() {
        // Given: RFC 4231 Test Case 2 ("Jefe" / "what do ya want for nothing?")
        let key = b"Jefe";
        let data = b"what do ya want for nothing?";

        // When
        let mac = hmac_sha256(key, data);

        // Then
        assert_eq!(
            to_hex(&mac),
            "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843"
        );
    }

    #[test]
    fn sha1_e_hmac_sha1_rispettano_vettori_fips_e_rfc2202() {
        // Given: FIPS 180-4 SHA-1 ("abc") and RFC 2202 HMAC-SHA1 Test Case 2
        let sha1_abc = sha1_digest(b"abc");
        let hmac_tc2 = hmac_sha1(b"Jefe", b"what do ya want for nothing?");
        // Also test key longer than 64 bytes (RFC 2202 Test Case 6)
        let long_key = [0xaa_u8; 80];
        let hmac_tc6 = hmac_sha1(
            &long_key,
            b"Test Using Larger Than Block-Size Key - Hash Key First",
        );

        // When / Then
        assert_eq!(
            to_hex(&sha1_abc),
            "a9993e364706816aba3e25717850c26c9cd0d89d"
        );
        assert_eq!(
            to_hex(&hmac_tc2),
            "effcdf6ae5eb2fa2d27416d5f184df9c259a7c79"
        );
        assert_eq!(
            to_hex(&hmac_tc6),
            "aa4ae5e15272d00e95705637ce8a3b55ed402112"
        );
    }

    #[test]
    fn media_token_emette_verifica_e_rifiuta_scaduti_o_manomessi() {
        // Given
        let signer = MediaTokenSigner::from_secret(b"super-secret-media-key");
        let other_signer = MediaTokenSigner::from_secret(b"different-secret-key");
        let tid: TacitusId = "69Q4V-2QMSV-DN7SF-VHAT5-ZH2BET".parse().unwrap();
        let t0 = 1_750_000_000_i64;

        // When
        let token = signer.emetti(&tid, t0);

        // Then: valid before expiry, rejected at/after expiry, rejected with wrong key or tampered payload
        assert_eq!(signer.verifica(&token, t0), Some(tid.clone()));
        assert_eq!(
            signer.verifica(&token, t0 + MEDIA_TOKEN_TTL_SECS - 1),
            Some(tid)
        );
        assert_eq!(signer.verifica(&token, t0 + MEDIA_TOKEN_TTL_SECS), None);
        assert_eq!(other_signer.verifica(&token, t0), None);
        let tampered = format!("{token}x");
        assert_eq!(signer.verifica(&tampered, t0), None);
    }

    #[test]
    fn credenziali_turn_generano_username_con_ttl_12h_e_hmac_sha1_base64() {
        // Given
        let tid: TacitusId = "69Q4V-2QMSV-DN7SF-VHAT5-ZH2BET".parse().unwrap();
        let t0 = 1_750_000_000_i64;

        // When
        let (username, credential) = genera_credenziali_turn("turn-shared-secret", &tid, t0);

        // Then
        assert_eq!(
            username,
            format!("{}:69Q4V-2QMSV", t0 + TURN_CREDENTIAL_TTL_SECS)
        );
        let expected = STANDARD.encode(hmac_sha1(b"turn-shared-secret", username.as_bytes()));
        assert_eq!(credential, expected);
    }
}
