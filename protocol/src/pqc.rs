//! Suite `0x05` Hybrid Post-Quantum Cryptography (NIST Level 3: FIPS 203 ML-KEM-768 + FIPS 204 ML-DSA-65).
//!
//! When compiled with `default-features = false` (as used by `tacitus-backend`), this module exposes
//! exclusively hybrid public-key validation and dual-signature verification (`ECDSA P-256 AND ML-DSA-65`)
//! without compiling `ml-kem`, key generation, or secret-key signing routines.

#[cfg(feature = "client-crypto")]
use aes_gcm::{
    Aes256Gcm, KeyInit as AeadKeyInit, Nonce as AesGcmNonce,
    aead::{Aead, Payload},
};
#[cfg(feature = "client-crypto")]
use hkdf::Hkdf;
#[cfg(not(feature = "client-crypto"))]
use ml_dsa::KeyInit as MlDsaKeyInit;
#[cfg(feature = "client-crypto")]
use ml_dsa::{
    KeyExport as MlDsaKeyExport, Seed as MlDsaSeed, SigningKey as MlDsaSigningKey,
    signature::Signer as MlDsaSigner,
};
use ml_dsa::{
    MlDsa65, Signature as MlDsaSignature, VerifyingKey as MlDsaVerifyingKey,
    signature::MultipartVerifier,
};
#[cfg(feature = "client-crypto")]
use ml_kem::{
    Ciphertext as MlKemCiphertext, Decapsulate, DecapsulationKey as MlKemDecapsulationKey,
    Encapsulate, EncapsulationKey as MlKemEncapsulationKey, MlKem768, Seed as MlKemSeed,
    TryKeyInit as MlKemTryKeyInit,
};
#[cfg(feature = "client-crypto")]
use p256::ecdsa::SigningKey as P256SigningKey;
use p256::ecdsa::{Signature as P256Signature, VerifyingKey as P256VerifyingKey};
#[cfg(feature = "client-crypto")]
use serde::{Deserialize, Serialize};
#[cfg(feature = "client-crypto")]
use sha2::{Digest, Sha384};
#[cfg(feature = "client-crypto")]
use x25519_dalek::{X25519_BASEPOINT_BYTES, x25519};
#[cfg(feature = "client-crypto")]
use zeroize::{Zeroize, ZeroizeOnDrop, Zeroizing};

#[cfg(feature = "client-crypto")]
use crate::codec::{decode, decode_fixed, encode, fixed, random_array};
use crate::{ProtocolError, error};

/// Composite cryptographic suite prefix for Tacitus Wire V5 (NIST Level 3 Hybrid).
pub const CRYPTO_SUITE_V5: u8 = 0x05;

/// Uncompressed SEC1 ECDSA P-256 public key length in bytes (`0x04 || X || Y`).
pub const P256_PUBLIC_KEY_LEN: usize = 65;
/// FIPS 204 ML-DSA-65 verifying key length in bytes.
pub const MLDSA65_VERIFYING_KEY_LEN: usize = 1_952;
/// Composite suite `0x05` hybrid public key length: `1 + 65 + 1_952 = 2_018` bytes.
pub const HYBRID_PUBLIC_KEY_LEN: usize = 1 + P256_PUBLIC_KEY_LEN + MLDSA65_VERIFYING_KEY_LEN;

/// Raw fixed-size `(r || s)` ECDSA P-256 signature length in bytes.
pub const P256_SIGNATURE_LEN: usize = 64;
/// FIPS 204 ML-DSA-65 signature length in bytes.
pub const MLDSA65_SIGNATURE_LEN: usize = 3_309;
/// Composite suite `0x05` hybrid signature length: `1 + 64 + 3_309 = 3_374` bytes.
pub const HYBRID_SIGNATURE_LEN: usize = 1 + P256_SIGNATURE_LEN + MLDSA65_SIGNATURE_LEN;

/// FIPS 204 ML-DSA-65 compact seed length (`ξ`, 32 bytes).
pub const MLDSA65_SEED_LEN: usize = 32;

/// X25519 public key length in bytes.
pub const X25519_PUBLIC_KEY_LEN: usize = 32;
/// FIPS 203 ML-KEM-768 encapsulation key length in bytes.
pub const MLKEM768_EK_LEN: usize = 1_184;
/// Composite suite `0x05` hybrid KEM encapsulation key length: `1 + 32 + 1_184 = 1_217` bytes.
pub const HYBRID_KEM_EK_LEN: usize = 1 + X25519_PUBLIC_KEY_LEN + MLKEM768_EK_LEN;

/// FIPS 203 ML-KEM-768 ciphertext length in bytes.
pub const MLKEM768_CT_LEN: usize = 1_088;
/// Composite suite `0x05` hybrid KEM ciphertext length: `1 + 32 + 1_088 = 1_121` bytes.
pub const HYBRID_KEM_CT_LEN: usize = 1 + X25519_PUBLIC_KEY_LEN + MLKEM768_CT_LEN;

/// FIPS 203 ML-KEM-768 compact `(d, z)` seed length in bytes.
pub const MLKEM768_SEED_LEN: usize = 64;
/// Compact hybrid KEM secret encoding length: `32 B X25519 secret || 64 B ML-KEM-768 seed = 96` bytes.
pub const HYBRID_KEM_SK_LEN: usize = 32 + MLKEM768_SEED_LEN;

#[cfg(feature = "client-crypto")]
const HYBRID_KEM_DOMAIN: &[u8] = b"tacitus/hybrid-kem/v5\0";
#[cfg(feature = "client-crypto")]
const HYBRID_KEM_HKDF_INFO: &[u8] = b"tacitus/hybrid-kem-ss/v5";
#[cfg(feature = "client-crypto")]
const PAIRING_BUNDLE_VERSION: u8 = 5;
#[cfg(feature = "client-crypto")]
const PAIRING_BUNDLE_KEM_CONTEXT_DOMAIN: &[u8] = b"tacitus/pairing-bundle/v5\0";
#[cfg(feature = "client-crypto")]
const PAIRING_BUNDLE_KEY_INFO: &[u8] = b"tacitus/pairing-bundle-aes256gcm/v5";

/// Validates a composite suite `0x05` hybrid public key (`[0x05 || P-256(65 B) || ML-DSA-65(1_952 B)]`).
pub fn validate_hybrid_public_key(bytes: &[u8]) -> Result<(), ProtocolError> {
    let _ = parse_hybrid_public_key_parts(bytes)?;
    Ok(())
}

/// Verifies a composite suite `0x05` hybrid signature using strict logical **AND** over both
/// ECDSA P-256 and ML-DSA-65. Fails if either component signature is invalid.
///
/// The verified message is `domain || payload` (pass `domain = b""` when `payload` already
/// carries its canonical domain separator).
pub fn verify_hybrid_signature(
    public_key: &[u8],
    domain: &[u8],
    payload: &[u8],
    signature: &[u8],
) -> Result<(), ProtocolError> {
    let (p256_vk, mldsa_vk) = parse_hybrid_public_key_parts(public_key)?;
    if signature.len() != HYBRID_SIGNATURE_LEN || signature[0] != CRYPTO_SUITE_V5 {
        return Err(error("invalid hybrid signature"));
    }

    let p256_sig = P256Signature::from_slice(&signature[1..1 + P256_SIGNATURE_LEN])
        .map_err(|_| error("invalid hybrid signature"))?;
    let mldsa_sig = MlDsaSignature::<MlDsa65>::try_from(&signature[1 + P256_SIGNATURE_LEN..])
        .map_err(|_| error("invalid hybrid signature"))?;

    let parts: [&[u8]; 2] = [domain, payload];
    p256_vk
        .multipart_verify(&parts, &p256_sig)
        .map_err(|_| error("hybrid signature verification failed"))?;
    mldsa_vk
        .multipart_verify(&parts, &mldsa_sig)
        .map_err(|_| error("hybrid signature verification failed"))?;
    Ok(())
}

fn parse_hybrid_public_key_parts(
    bytes: &[u8],
) -> Result<(P256VerifyingKey, MlDsaVerifyingKey<MlDsa65>), ProtocolError> {
    if bytes.len() != HYBRID_PUBLIC_KEY_LEN || bytes[0] != CRYPTO_SUITE_V5 {
        return Err(error("invalid hybrid public key"));
    }
    let p256_bytes = &bytes[1..1 + P256_PUBLIC_KEY_LEN];
    if p256_bytes[0] != 0x04 {
        return Err(error("invalid hybrid public key"));
    }
    let p256_vk = P256VerifyingKey::from_sec1_bytes(p256_bytes)
        .map_err(|_| error("invalid hybrid public key"))?;
    let mldsa_vk = MlDsaVerifyingKey::<MlDsa65>::new_from_slice(&bytes[1 + P256_PUBLIC_KEY_LEN..])
        .map_err(|_| error("invalid hybrid public key"))?;
    Ok((p256_vk, mldsa_vk))
}

/// Generates a fresh 32-byte FIPS 204 ML-DSA-65 seed (`ξ`) from OS/browser CSPRNG.
#[cfg(feature = "client-crypto")]
pub fn generate_mldsa65_seed() -> Result<Zeroizing<[u8; MLDSA65_SEED_LEN]>, ProtocolError> {
    Ok(Zeroizing::new(random_array::<MLDSA65_SEED_LEN>()?))
}

/// Derives the 1,952-byte FIPS 204 ML-DSA-65 verifying key from a 32-byte seed (`ξ`).
#[cfg(feature = "client-crypto")]
pub fn mldsa65_public_key_from_seed(
    seed: &[u8; MLDSA65_SEED_LEN],
) -> Result<Vec<u8>, ProtocolError> {
    let seed_arr = MlDsaSeed::from(*seed);
    let sk = MlDsaSigningKey::<MlDsa65>::from_seed(&seed_arr);
    let vk_bytes = sk.as_ref().to_bytes();
    Ok(vk_bytes.as_slice().to_vec())
}

/// Composes a 2,018-byte suite `0x05` hybrid public key from a 65-byte uncompressed SEC1 P-256
/// public key and a 32-byte ML-DSA-65 seed (`ξ`).
#[cfg(feature = "client-crypto")]
pub fn compose_hybrid_public_key(
    p256_pk: &[u8],
    mldsa65_seed: &[u8; MLDSA65_SEED_LEN],
) -> Result<Vec<u8>, ProtocolError> {
    if p256_pk.len() != P256_PUBLIC_KEY_LEN || p256_pk[0] != 0x04 {
        return Err(error("invalid P-256 public key"));
    }
    P256VerifyingKey::from_sec1_bytes(p256_pk).map_err(|_| error("invalid P-256 public key"))?;
    let mldsa_vk = mldsa65_public_key_from_seed(mldsa65_seed)?;
    if mldsa_vk.len() != MLDSA65_VERIFYING_KEY_LEN {
        return Err(error("invalid ML-DSA-65 verifying key"));
    }
    let mut composite = Vec::with_capacity(HYBRID_PUBLIC_KEY_LEN);
    composite.push(CRYPTO_SUITE_V5);
    composite.extend_from_slice(p256_pk);
    composite.extend_from_slice(&mldsa_vk);
    Ok(composite)
}

/// Signs `message` with FIPS 204 ML-DSA-65 using a transient 32-byte seed (`ξ`), returning the
/// 3,309-byte signature and zeroizing the expanded signing key on drop.
#[cfg(feature = "client-crypto")]
pub fn sign_mldsa65_with_seed(
    seed: &[u8; MLDSA65_SEED_LEN],
    message: &[u8],
) -> Result<Vec<u8>, ProtocolError> {
    let seed_arr = MlDsaSeed::from(*seed);
    let sk = MlDsaSigningKey::<MlDsa65>::from_seed(&seed_arr);
    let sig = sk.sign(message);
    let encoded = sig.encode();
    Ok(encoded.as_slice().to_vec())
}

/// Composes a 3,374-byte suite `0x05` hybrid signature from a 64-byte raw ECDSA P-256 signature
/// and a 3,309-byte ML-DSA-65 signature.
#[cfg(feature = "client-crypto")]
pub fn compose_hybrid_signature(
    p256_sig: &[u8],
    mldsa65_sig: &[u8],
) -> Result<Vec<u8>, ProtocolError> {
    if p256_sig.len() != P256_SIGNATURE_LEN {
        return Err(error("invalid P-256 signature"));
    }
    if mldsa65_sig.len() != MLDSA65_SIGNATURE_LEN {
        return Err(error("invalid ML-DSA-65 signature"));
    }
    let mut composite = Vec::with_capacity(HYBRID_SIGNATURE_LEN);
    composite.push(CRYPTO_SUITE_V5);
    composite.extend_from_slice(p256_sig);
    composite.extend_from_slice(mldsa65_sig);
    Ok(composite)
}

/// Full Rust-side suite `0x05` hybrid signing keypair (`ECDSA P-256` scalar + `ML-DSA-65` seed),
/// used for ephemeral group Sender Keys, WASM helper generation, and integration tests.
#[cfg(feature = "client-crypto")]
#[derive(Clone)]
pub struct HybridSigningKey {
    p256_secret: Zeroizing<[u8; 32]>,
    mldsa_seed: Zeroizing<[u8; MLDSA65_SEED_LEN]>,
}

#[cfg(feature = "client-crypto")]
impl ZeroizeOnDrop for HybridSigningKey {}

#[cfg(feature = "client-crypto")]
impl HybridSigningKey {
    /// Generates a fresh hybrid signing keypair from OS/browser CSPRNG.
    pub fn generate() -> Result<Self, ProtocolError> {
        let p256_secret = generate_valid_p256_scalar()?;
        let mldsa_seed = generate_mldsa65_seed()?;
        Ok(Self {
            p256_secret,
            mldsa_seed,
        })
    }

    /// Reconstructs a hybrid signing keypair from a 32-byte P-256 scalar and 32-byte ML-DSA-65 seed.
    pub fn from_parts(
        p256_secret: [u8; 32],
        mldsa_seed: [u8; MLDSA65_SEED_LEN],
    ) -> Result<Self, ProtocolError> {
        let p256_secret = Zeroizing::new(p256_secret);
        let mldsa_seed = Zeroizing::new(mldsa_seed);
        P256SigningKey::from_slice(p256_secret.as_slice())
            .map_err(|_| error("invalid P-256 signing key"))?;
        Ok(Self {
            p256_secret,
            mldsa_seed,
        })
    }

    /// Returns the 32-byte ECDSA P-256 private scalar.
    pub fn p256_secret(&self) -> &[u8; 32] {
        &self.p256_secret
    }

    /// Returns the 32-byte FIPS 204 ML-DSA-65 seed (`ξ`).
    pub fn mldsa_seed(&self) -> &[u8; MLDSA65_SEED_LEN] {
        &self.mldsa_seed
    }

    /// Derives the 2,018-byte composite suite `0x05` hybrid public key.
    pub fn public_key(&self) -> Result<Vec<u8>, ProtocolError> {
        let p256_sk = P256SigningKey::from_slice(self.p256_secret.as_slice())
            .map_err(|_| error("invalid P-256 signing key"))?;
        let p256_pk = p256_sk.verifying_key().to_sec1_point(false);
        compose_hybrid_public_key(p256_pk.as_bytes(), &self.mldsa_seed)
    }

    /// Signs `message` with both ECDSA P-256 and ML-DSA-65, returning a 3,374-byte composite signature.
    pub fn sign(&self, message: &[u8]) -> Result<Vec<u8>, ProtocolError> {
        let p256_sk = P256SigningKey::from_slice(self.p256_secret.as_slice())
            .map_err(|_| error("invalid P-256 signing key"))?;
        let p256_sig: P256Signature = p256_sk.sign(message);
        let mldsa_sig = sign_mldsa65_with_seed(&self.mldsa_seed, message)?;
        compose_hybrid_signature(p256_sig.to_bytes().as_slice(), &mldsa_sig)
    }

    /// Signs `domain || payload` with both ECDSA P-256 and ML-DSA-65.
    pub fn sign_with_domain(
        &self,
        domain: &[u8],
        payload: &[u8],
    ) -> Result<Vec<u8>, ProtocolError> {
        if domain.is_empty() {
            return self.sign(payload);
        }
        let mut message = Vec::with_capacity(domain.len() + payload.len());
        message.extend_from_slice(domain);
        message.extend_from_slice(payload);
        self.sign(&message)
    }
}

#[cfg(feature = "client-crypto")]
fn generate_valid_p256_scalar() -> Result<Zeroizing<[u8; 32]>, ProtocolError> {
    for _ in 0..32 {
        let candidate = Zeroizing::new(random_array::<32>()?);
        if P256SigningKey::from_slice(candidate.as_slice()).is_ok() {
            return Ok(candidate);
        }
    }
    Err(error("random generator unavailable"))
}

/// Suite `0x05` Hybrid KEM keypair (`X25519` + `ML-KEM-768`), stored compactly as
/// 32-byte X25519 secret + 64-byte FIPS 203 `(d, z)` seed and zeroized on drop.
#[cfg(feature = "client-crypto")]
#[derive(Clone)]
pub struct HybridKemKeypair {
    x25519_secret: Zeroizing<[u8; 32]>,
    mlkem_seed: Zeroizing<[u8; MLKEM768_SEED_LEN]>,
    x25519_public: [u8; X25519_PUBLIC_KEY_LEN],
}

#[cfg(feature = "client-crypto")]
impl ZeroizeOnDrop for HybridKemKeypair {}

#[cfg(feature = "client-crypto")]
impl HybridKemKeypair {
    /// Generates a fresh hybrid `X25519 + ML-KEM-768` keypair from OS/browser CSPRNG.
    pub fn generate() -> Result<Self, ProtocolError> {
        let x25519_secret = Zeroizing::new(random_array::<32>()?);
        let mlkem_seed = Zeroizing::new(random_array::<MLKEM768_SEED_LEN>()?);
        Self::from_seeds(*x25519_secret, *mlkem_seed)
    }

    /// Reconstructs a hybrid KEM keypair from its 32-byte X25519 secret and 64-byte ML-KEM-768 seed.
    pub fn from_seeds(
        x25519_sk: [u8; 32],
        mlkem_seed: [u8; MLKEM768_SEED_LEN],
    ) -> Result<Self, ProtocolError> {
        let x25519_secret = Zeroizing::new(x25519_sk);
        let mlkem_seed = Zeroizing::new(mlkem_seed);
        let x25519_public = x25519(*x25519_secret, X25519_BASEPOINT_BYTES);
        if x25519_public == [0_u8; 32] {
            return Err(error("invalid X25519 secret key"));
        }
        Ok(Self {
            x25519_secret,
            mlkem_seed,
            x25519_public,
        })
    }

    /// Reconstructs a hybrid KEM keypair from its compact 96-byte secret representation
    /// (`x25519_sk(32 B) || mlkem_seed(64 B)`).
    pub fn from_secret_bytes(bytes: &[u8]) -> Result<Self, ProtocolError> {
        if bytes.len() != HYBRID_KEM_SK_LEN {
            return Err(error("invalid hybrid KEM secret key"));
        }
        let mut x25519_sk = Zeroizing::new([0_u8; 32]);
        let mut mlkem_seed = Zeroizing::new([0_u8; MLKEM768_SEED_LEN]);
        x25519_sk.copy_from_slice(&bytes[..32]);
        mlkem_seed.copy_from_slice(&bytes[32..]);
        Self::from_seeds(*x25519_sk, *mlkem_seed)
    }

    /// Serializes the compact 96-byte secret (`x25519_sk(32 B) || mlkem_seed(64 B)`).
    pub fn to_secret_bytes(&self) -> Zeroizing<[u8; HYBRID_KEM_SK_LEN]> {
        let mut out = Zeroizing::new([0_u8; HYBRID_KEM_SK_LEN]);
        out[..32].copy_from_slice(self.x25519_secret.as_slice());
        out[32..].copy_from_slice(self.mlkem_seed.as_slice());
        out
    }

    /// Returns the 32-byte X25519 private key.
    pub fn x25519_secret(&self) -> &[u8; 32] {
        &self.x25519_secret
    }

    /// Returns the 64-byte FIPS 203 ML-KEM-768 `(d, z)` seed.
    pub fn mlkem_seed(&self) -> &[u8; MLKEM768_SEED_LEN] {
        &self.mlkem_seed
    }

    /// Returns the 32-byte X25519 public key.
    pub fn x25519_public(&self) -> [u8; X25519_PUBLIC_KEY_LEN] {
        self.x25519_public
    }

    /// Derives the 1,217-byte composite suite `0x05` hybrid encapsulation key
    /// (`[0x05 || X25519_pk(32 B) || ML-KEM-768_ek(1_184 B)]`).
    pub fn encapsulation_key(&self) -> Result<Vec<u8>, ProtocolError> {
        let dk = MlKemDecapsulationKey::<MlKem768>::from_seed(MlKemSeed::from(*self.mlkem_seed));
        let ek_bytes = dk.encapsulation_key().to_bytes();
        if ek_bytes.len() != MLKEM768_EK_LEN {
            return Err(error("invalid ML-KEM-768 encapsulation key"));
        }
        let mut composite = Vec::with_capacity(HYBRID_KEM_EK_LEN);
        composite.push(CRYPTO_SUITE_V5);
        composite.extend_from_slice(&self.x25519_public);
        composite.extend_from_slice(ek_bytes.as_slice());
        Ok(composite)
    }

    /// Validates a 1,217-byte composite suite `0x05` encapsulation key (including FIPS 203 modulus validation).
    pub fn validate_encapsulation_key(ek: &[u8]) -> Result<(), ProtocolError> {
        let _ = parse_hybrid_kem_ek(ek)?;
        Ok(())
    }

    /// Encapsulates a 32-byte hybrid shared secret to `peer_ek` (`1_217 B`) bound to `context`,
    /// returning `(ciphertext(1_121 B), combined_shared_secret(32 B))`.
    pub fn encapsulate(
        peer_ek: &[u8],
        context: &[u8],
    ) -> Result<(Vec<u8>, Zeroizing<[u8; 32]>), ProtocolError> {
        let (peer_x25519_pk, peer_mlkem_ek) = parse_hybrid_kem_ek(peer_ek)?;
        let eph_x25519_sk = Zeroizing::new(random_array::<32>()?);
        let x25519_ct_pk = x25519(*eph_x25519_sk, X25519_BASEPOINT_BYTES);
        let x25519_ss = Zeroizing::new(x25519(*eph_x25519_sk, peer_x25519_pk));
        if *x25519_ss == [0_u8; 32] {
            return Err(error("invalid X25519 encapsulation key"));
        }

        let (mlkem_ct, mlkem_ss_raw) = peer_mlkem_ek.encapsulate();
        let mut mlkem_ss = Zeroizing::new([0_u8; 32]);
        mlkem_ss.copy_from_slice(mlkem_ss_raw.as_slice());

        let combined = combine_hybrid_kem_secrets(
            &mlkem_ss,
            &x25519_ss,
            mlkem_ct.as_slice(),
            &x25519_ct_pk,
            &peer_x25519_pk,
            context,
        )?;

        let mut ct = Vec::with_capacity(HYBRID_KEM_CT_LEN);
        ct.push(CRYPTO_SUITE_V5);
        ct.extend_from_slice(&x25519_ct_pk);
        ct.extend_from_slice(mlkem_ct.as_slice());
        Ok((ct, combined))
    }

    /// Decapsulates a 1,121-byte composite suite `0x05` ciphertext bound to `context`, returning the
    /// 32-byte combined shared secret.
    pub fn decapsulate(
        &self,
        ct: &[u8],
        context: &[u8],
    ) -> Result<Zeroizing<[u8; 32]>, ProtocolError> {
        if ct.len() != HYBRID_KEM_CT_LEN || ct[0] != CRYPTO_SUITE_V5 {
            return Err(error("invalid hybrid KEM ciphertext"));
        }
        let x25519_ct_pk = fixed::<32>(&ct[1..1 + X25519_PUBLIC_KEY_LEN], "invalid X25519 key")?;
        let x25519_ss = Zeroizing::new(x25519(*self.x25519_secret, x25519_ct_pk));
        if *x25519_ss == [0_u8; 32] {
            return Err(error("invalid X25519 ciphertext"));
        }

        let mlkem_ct_slice = &ct[1 + X25519_PUBLIC_KEY_LEN..];
        let mlkem_ct = MlKemCiphertext::<MlKem768>::try_from(mlkem_ct_slice)
            .map_err(|_| error("invalid ML-KEM-768 ciphertext"))?;
        let dk = MlKemDecapsulationKey::<MlKem768>::from_seed(MlKemSeed::from(*self.mlkem_seed));
        let mlkem_ss_raw = dk.decapsulate(&mlkem_ct);
        let mut mlkem_ss = Zeroizing::new([0_u8; 32]);
        mlkem_ss.copy_from_slice(mlkem_ss_raw.as_slice());

        combine_hybrid_kem_secrets(
            &mlkem_ss,
            &x25519_ss,
            mlkem_ct_slice,
            &x25519_ct_pk,
            &self.x25519_public,
            context,
        )
    }
}

#[cfg(feature = "client-crypto")]
fn parse_hybrid_kem_ek(
    ek: &[u8],
) -> Result<([u8; X25519_PUBLIC_KEY_LEN], MlKemEncapsulationKey<MlKem768>), ProtocolError> {
    if ek.len() != HYBRID_KEM_EK_LEN || ek[0] != CRYPTO_SUITE_V5 {
        return Err(error("invalid hybrid KEM encapsulation key"));
    }
    let x25519_pk = fixed::<32>(&ek[1..1 + X25519_PUBLIC_KEY_LEN], "invalid X25519 key")?;
    if x25519_pk == [0_u8; 32] {
        return Err(error("invalid X25519 key"));
    }
    let mlkem_ek =
        MlKemEncapsulationKey::<MlKem768>::new_from_slice(&ek[1 + X25519_PUBLIC_KEY_LEN..])
            .map_err(|_| error("invalid ML-KEM-768 encapsulation key"))?;
    Ok((x25519_pk, mlkem_ek))
}

/// NIST SP 800-227 / X-Wing inspired hybrid combiner:
/// `IKM = SHA-384("tacitus/hybrid-kem/v5\0" || mlkem_ss || x25519_ss || mlkem_ct || x25519_ct_pk || x25519_peer_pk || context)`
/// followed by `HKDF-SHA-384(None, IKM).expand("tacitus/hybrid-kem-ss/v5", 32)`.
#[cfg(feature = "client-crypto")]
fn combine_hybrid_kem_secrets(
    mlkem_ss: &[u8; 32],
    x25519_ss: &[u8; 32],
    mlkem_ct: &[u8],
    x25519_ct_pk: &[u8; 32],
    x25519_peer_pk: &[u8; 32],
    context: &[u8],
) -> Result<Zeroizing<[u8; 32]>, ProtocolError> {
    let mut hasher = Sha384::new();
    hasher.update(HYBRID_KEM_DOMAIN);
    hasher.update(mlkem_ss);
    hasher.update(x25519_ss);
    hasher.update(mlkem_ct);
    hasher.update(x25519_ct_pk);
    hasher.update(x25519_peer_pk);
    hasher.update(context);
    let mut ikm = Zeroizing::new([0_u8; 48]);
    ikm.copy_from_slice(&hasher.finalize());

    let hkdf = Hkdf::<Sha384>::new(None, ikm.as_slice());
    let mut combined = Zeroizing::new([0_u8; 32]);
    hkdf.expand(HYBRID_KEM_HKDF_INFO, &mut *combined)
        .map_err(|_| error("hybrid KEM key derivation failed"))?;
    Ok(combined)
}

#[cfg(feature = "client-crypto")]
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct SealedPqBundleWire {
    v: u8,
    ct: String,
    nonce: String,
    ciphertext: String,
}

/// Seals a pairing or sync plaintext bundle to a peer's 1,217-byte hybrid KEM encapsulation key
/// using `X25519 + ML-KEM-768 -> HKDF-SHA-384 -> AES-256-GCM` bound to `aad`.
#[cfg(feature = "client-crypto")]
pub fn pq_seal_pairing_bundle(
    peer_ek: &[u8],
    plaintext: &[u8],
    aad: &[u8],
) -> Result<String, ProtocolError> {
    let mut context = Vec::with_capacity(PAIRING_BUNDLE_KEM_CONTEXT_DOMAIN.len() + aad.len());
    context.extend_from_slice(PAIRING_BUNDLE_KEM_CONTEXT_DOMAIN);
    context.extend_from_slice(aad);

    let (ct, ss) = HybridKemKeypair::encapsulate(peer_ek, &context)?;
    let hkdf = Hkdf::<Sha384>::new(Some(PAIRING_BUNDLE_KEM_CONTEXT_DOMAIN), ss.as_slice());
    let mut aes_key = Zeroizing::new([0_u8; 32]);
    hkdf.expand(PAIRING_BUNDLE_KEY_INFO, &mut *aes_key)
        .map_err(|_| error("pairing key derivation failed"))?;

    let nonce = random_array::<12>()?;
    let cipher = Aes256Gcm::new_from_slice(aes_key.as_slice())
        .map_err(|_| error("invalid pairing encryption key"))?;
    let ciphertext = cipher
        .encrypt(
            &AesGcmNonce::from(nonce),
            Payload {
                msg: plaintext,
                aad,
            },
        )
        .map_err(|_| error("cannot encrypt pairing bundle"))?;

    serde_json::to_string(&SealedPqBundleWire {
        v: PAIRING_BUNDLE_VERSION,
        ct: encode(&ct),
        nonce: encode(&nonce),
        ciphertext: encode(&ciphertext),
    })
    .map_err(|_| error("cannot encode pairing bundle"))
}

/// Opens a sealed PQ pairing or sync bundle using the compact 96-byte hybrid KEM secret key
/// (`x25519_sk(32 B) || mlkem_seed(64 B)`) and expected `aad`.
#[cfg(feature = "client-crypto")]
pub fn pq_open_pairing_bundle(
    sk_bytes: &[u8],
    sealed_json: &str,
    aad: &[u8],
) -> Result<Vec<u8>, ProtocolError> {
    let wire: SealedPqBundleWire =
        serde_json::from_str(sealed_json).map_err(|_| error("invalid sealed pairing bundle"))?;
    if wire.v != PAIRING_BUNDLE_VERSION {
        return Err(error("unsupported sealed pairing bundle version"));
    }
    let ct = decode(&wire.ct, "invalid hybrid KEM ciphertext")?;
    let nonce = decode_fixed::<12>(&wire.nonce, "invalid nonce")?;
    let ciphertext = decode(&wire.ciphertext, "invalid ciphertext")?;

    let mut context = Vec::with_capacity(PAIRING_BUNDLE_KEM_CONTEXT_DOMAIN.len() + aad.len());
    context.extend_from_slice(PAIRING_BUNDLE_KEM_CONTEXT_DOMAIN);
    context.extend_from_slice(aad);

    let keypair = HybridKemKeypair::from_secret_bytes(sk_bytes)?;
    let ss = keypair.decapsulate(&ct, &context)?;
    let hkdf = Hkdf::<Sha384>::new(Some(PAIRING_BUNDLE_KEM_CONTEXT_DOMAIN), ss.as_slice());
    let mut aes_key = Zeroizing::new([0_u8; 32]);
    hkdf.expand(PAIRING_BUNDLE_KEY_INFO, &mut *aes_key)
        .map_err(|_| error("pairing key derivation failed"))?;

    let cipher = Aes256Gcm::new_from_slice(aes_key.as_slice())
        .map_err(|_| error("invalid pairing encryption key"))?;
    let mut plaintext = cipher
        .decrypt(
            &AesGcmNonce::from(nonce),
            Payload {
                msg: &ciphertext,
                aad,
            },
        )
        .map_err(|_| error("pairing bundle decryption failed"))?;
    let out = plaintext.clone();
    plaintext.zeroize();
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hybrid_public_key_validation_rejects_legacy_and_malformed_keys() {
        // Given: legacy 65-byte P-256 key, wrong suite byte, and invalid P-256 prefix
        let legacy = [0x04_u8; 65];
        let mut wrong_suite = vec![0_u8; HYBRID_PUBLIC_KEY_LEN];
        wrong_suite[0] = 0x04;
        wrong_suite[1] = 0x04;

        let mut bad_p256 = vec![0_u8; HYBRID_PUBLIC_KEY_LEN];
        bad_p256[0] = CRYPTO_SUITE_V5;
        bad_p256[1] = 0x02;

        // When / Then: all non-conforming encodings are rejected
        assert!(validate_hybrid_public_key(&legacy).is_err());
        assert!(validate_hybrid_public_key(&wrong_suite).is_err());
        assert!(validate_hybrid_public_key(&bad_p256).is_err());
        assert!(validate_hybrid_public_key(&[]).is_err());
    }

    #[cfg(feature = "client-crypto")]
    #[test]
    fn hybrid_signature_enforces_strict_logical_and_across_p256_and_mldsa65() {
        // Given: a fresh suite 0x05 hybrid signing key and domain-separated payload
        let key = HybridSigningKey::generate().expect("generate hybrid signing key");
        let pk = key.public_key().expect("derive hybrid public key");
        assert_eq!(pk.len(), HYBRID_PUBLIC_KEY_LEN);
        assert_eq!(pk[0], CRYPTO_SUITE_V5);
        validate_hybrid_public_key(&pk).expect("valid composite public key");

        let domain = b"tacitus/test/v5\0";
        let payload = b"quantum-safe-message";
        let sig = key
            .sign_with_domain(domain, payload)
            .expect("sign hybrid payload");
        assert_eq!(sig.len(), HYBRID_SIGNATURE_LEN);
        assert_eq!(sig[0], CRYPTO_SUITE_V5);

        // When / Then: authentic signature verifies
        verify_hybrid_signature(&pk, domain, payload, &sig).expect("authentic hybrid sig verifies");

        // Tampering ONLY P-256 signature component must fail
        let mut bad_p256_sig = sig.clone();
        bad_p256_sig[1] ^= 0x01;
        assert!(verify_hybrid_signature(&pk, domain, payload, &bad_p256_sig).is_err());

        // Tampering ONLY ML-DSA-65 signature component must fail
        let mut bad_mldsa_sig = sig.clone();
        bad_mldsa_sig[1 + P256_SIGNATURE_LEN + 10] ^= 0x80;
        assert!(verify_hybrid_signature(&pk, domain, payload, &bad_mldsa_sig).is_err());

        // Wrong suite byte or wrong domain must fail
        let mut bad_suite = sig.clone();
        bad_suite[0] = 0x04;
        assert!(verify_hybrid_signature(&pk, domain, payload, &bad_suite).is_err());
        assert!(verify_hybrid_signature(&pk, b"tacitus/other/v5\0", payload, &sig).is_err());
        assert!(verify_hybrid_signature(&pk, domain, b"tampered", &sig).is_err());
    }

    #[cfg(feature = "client-crypto")]
    #[test]
    fn hybrid_kem_encapsulate_decapsulate_binds_context_and_both_components() {
        // Given: a hybrid KEM keypair reconstructed from its 96-byte compact secret
        let kp = HybridKemKeypair::generate().expect("generate hybrid KEM");
        let sk_bytes = kp.to_secret_bytes();
        let restored = HybridKemKeypair::from_secret_bytes(sk_bytes.as_slice())
            .expect("restore hybrid KEM from seeds");
        let ek = kp.encapsulation_key().expect("derive EK");
        assert_eq!(ek.len(), HYBRID_KEM_EK_LEN);
        assert_eq!(ek, restored.encapsulation_key().expect("restored EK"));

        // When: encapsulating and decapsulating with matching context
        let context = b"session-ctx-1";
        let (ct, ss_enc) = HybridKemKeypair::encapsulate(&ek, context).expect("encapsulate");
        assert_eq!(ct.len(), HYBRID_KEM_CT_LEN);
        let ss_dec = restored.decapsulate(&ct, context).expect("decapsulate");

        // Then: shared secrets match identically
        assert_eq!(*ss_enc, *ss_dec);

        // Changing context changes the combined shared secret
        let ss_other_ctx = restored
            .decapsulate(&ct, b"session-ctx-2")
            .expect("decapsulate other ctx");
        assert_ne!(*ss_enc, *ss_other_ctx);

        // Tampering ONLY the X25519 ciphertext component alters the combined shared secret
        let mut bad_x25519_ct = ct.clone();
        bad_x25519_ct[1] ^= 0x40;
        let ss_bad_x = restored
            .decapsulate(&bad_x25519_ct, context)
            .expect("decapsulate mutated X25519");
        assert_ne!(*ss_enc, *ss_bad_x);

        // Tampering ONLY the ML-KEM-768 ciphertext component triggers implicit rejection -> different secret
        let mut bad_mlkem_ct = ct.clone();
        bad_mlkem_ct[1 + X25519_PUBLIC_KEY_LEN + 5] ^= 0x01;
        let ss_bad_ml = restored
            .decapsulate(&bad_mlkem_ct, context)
            .expect("decapsulate mutated ML-KEM");
        assert_ne!(*ss_enc, *ss_bad_ml);

        // All-zero X25519 low-order point is rejected outright
        let mut zero_x_ct = ct.clone();
        zero_x_ct[1..1 + X25519_PUBLIC_KEY_LEN].fill(0);
        assert!(restored.decapsulate(&zero_x_ct, context).is_err());
    }

    #[cfg(feature = "client-crypto")]
    #[test]
    fn pq_pairing_bundle_seals_opens_and_rejects_tampering_or_wrong_aad() {
        // Given: receiver hybrid KEM keypair and pairing payload + AAD
        let receiver = HybridKemKeypair::generate().expect("generate receiver KEM");
        let receiver_ek = receiver.encapsulation_key().expect("receiver EK");
        let receiver_sk = receiver.to_secret_bytes();
        let plaintext = br#"{"p256Pkcs8":"abc","mldsa65Seed":"xyz"}"#;
        let aad = b"tacitus/pairing/alice/dev1";

        // When: sealing and opening with matching AAD
        let sealed = pq_seal_pairing_bundle(&receiver_ek, plaintext, aad).expect("seal bundle");
        let opened =
            pq_open_pairing_bundle(receiver_sk.as_slice(), &sealed, aad).expect("open bundle");

        // Then: plaintext round-trips and wrong AAD / wrong key fails
        assert_eq!(opened, plaintext);
        assert!(pq_open_pairing_bundle(receiver_sk.as_slice(), &sealed, b"wrong-aad").is_err());
        let other = HybridKemKeypair::generate().expect("other KEM");
        assert!(pq_open_pairing_bundle(other.to_secret_bytes().as_slice(), &sealed, aad).is_err());
    }
}
