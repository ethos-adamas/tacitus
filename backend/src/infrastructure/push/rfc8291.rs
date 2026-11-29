use std::fmt;

use aes_gcm::{Aes128Gcm, KeyInit, Nonce, aead::Aead};
use hkdf::Hkdf;
use p256::{PublicKey, SecretKey, ecdh::diffie_hellman, elliptic_curve::sec1::ToSec1Point};
use sha2::Sha256;
use zeroize::Zeroize;

pub const PAYLOAD_PUSH_GENERICO: &[u8] = br#"{"v":1,"event":"new_message"}"#;
pub const RECORD_SIZE_AES128GCM: u32 = 4096;
const MAX_SINGLE_RECORD_PLAINTEXT: usize = (RECORD_SIZE_AES128GCM as usize) - 18;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ErroreRfc8291 {
    ChiavePubblicaNonValida,
    PayloadTroppoGrande,
    CrittografiaFallita,
}

impl fmt::Display for ErroreRfc8291 {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::ChiavePubblicaNonValida => {
                formatter.write_str("chiave p256dh sottoscrittore non valida")
            }
            Self::PayloadTroppoGrande => formatter.write_str("payload Web Push troppo grande"),
            Self::CrittografiaFallita => formatter.write_str("cifratura RFC 8291 fallita"),
        }
    }
}

impl std::error::Error for ErroreRfc8291 {}

/// Encrypts `plaintext` according to RFC 8291 (`aes128gcm`) using a fresh ephemeral P-256 keypair and random salt.
pub fn encrypt_rfc8291(
    ua_public_bytes: &[u8; 65],
    auth_secret: &[u8; 16],
    plaintext: &[u8],
) -> Result<Vec<u8>, ErroreRfc8291> {
    let as_secret = genera_chiave_effimera_p256();
    let salt: [u8; 16] = rand::random();
    encrypt_rfc8291_with_ephemeral(ua_public_bytes, auth_secret, &as_secret, salt, plaintext)
}

/// Deterministic RFC 8291 (`aes128gcm`) encryption using caller-supplied ephemeral key and salt.
pub fn encrypt_rfc8291_with_ephemeral(
    ua_public_bytes: &[u8; 65],
    auth_secret: &[u8; 16],
    as_secret: &SecretKey,
    salt: [u8; 16],
    plaintext: &[u8],
) -> Result<Vec<u8>, ErroreRfc8291> {
    if ua_public_bytes[0] != 0x04 {
        return Err(ErroreRfc8291::ChiavePubblicaNonValida);
    }
    if plaintext.len() > MAX_SINGLE_RECORD_PLAINTEXT {
        return Err(ErroreRfc8291::PayloadTroppoGrande);
    }

    let ua_public = PublicKey::from_sec1_bytes(ua_public_bytes)
        .map_err(|_| ErroreRfc8291::ChiavePubblicaNonValida)?;
    let as_public_point = as_secret.public_key().to_sec1_point(false);
    let as_public_bytes = as_public_point.as_bytes();
    if as_public_bytes.len() != 65 {
        return Err(ErroreRfc8291::CrittografiaFallita);
    }

    let shared_secret = diffie_hellman(as_secret.to_nonzero_scalar(), ua_public.as_affine());

    let mut key_info = Vec::with_capacity(14 + 65 + 65);
    key_info.extend_from_slice(b"WebPush: info\0");
    key_info.extend_from_slice(ua_public_bytes);
    key_info.extend_from_slice(as_public_bytes);

    let hkdf_auth = Hkdf::<Sha256>::new(Some(auth_secret), shared_secret.raw_secret_bytes());
    let mut ikm = [0_u8; 32];
    hkdf_auth
        .expand(&key_info, &mut ikm)
        .map_err(|_| ErroreRfc8291::CrittografiaFallita)?;

    let hkdf_content = Hkdf::<Sha256>::new(Some(&salt), &ikm);
    let mut cek = [0_u8; 16];
    let cek_res = hkdf_content.expand(b"Content-Encoding: aes128gcm\0", &mut cek);
    let mut nonce = [0_u8; 12];
    let nonce_res = hkdf_content.expand(b"Content-Encoding: nonce\0", &mut nonce);
    ikm.zeroize();
    if cek_res.is_err() || nonce_res.is_err() {
        cek.zeroize();
        nonce.zeroize();
        return Err(ErroreRfc8291::CrittografiaFallita);
    }

    let mut padded = Vec::with_capacity(plaintext.len() + 1);
    padded.extend_from_slice(plaintext);
    padded.push(0x02);

    let cipher = Aes128Gcm::new_from_slice(&cek);
    let ciphertext = match cipher {
        Ok(cipher) => cipher.encrypt(Nonce::from_slice(&nonce), padded.as_slice()),
        Err(_) => {
            cek.zeroize();
            nonce.zeroize();
            padded.zeroize();
            return Err(ErroreRfc8291::CrittografiaFallita);
        }
    };
    cek.zeroize();
    nonce.zeroize();
    padded.zeroize();
    let ciphertext = ciphertext.map_err(|_| ErroreRfc8291::CrittografiaFallita)?;

    let mut output = Vec::with_capacity(16 + 4 + 1 + 65 + ciphertext.len());
    output.extend_from_slice(&salt);
    output.extend_from_slice(&RECORD_SIZE_AES128GCM.to_be_bytes());
    output.push(65);
    output.extend_from_slice(as_public_bytes);
    output.extend_from_slice(&ciphertext);
    Ok(output)
}

fn genera_chiave_effimera_p256() -> SecretKey {
    loop {
        let mut raw: [u8; 32] = rand::random();
        if let Ok(secret) = SecretKey::from_slice(&raw) {
            raw.zeroize();
            return secret;
        }
        raw.zeroize();
    }
}
