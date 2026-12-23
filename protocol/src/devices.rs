use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use p256::ecdsa::{Signature, VerifyingKey, signature::Verifier};
use serde::Deserialize;
use sha2::{Digest, Sha256};
#[cfg(feature = "wasm")]
use wasm_bindgen::prelude::*;

#[cfg(feature = "client-crypto")]
use crate::codec::random_array;
use crate::codec::{fixed, format_tacitus_id, parse_tacitus_id};
#[cfg(feature = "wasm")]
use crate::wasm::js_error;
use crate::{
    ProtocolError, error,
    pqc::{HYBRID_PUBLIC_KEY_LEN, validate_hybrid_public_key, verify_hybrid_signature},
};

const MIN_DEVICE_LABEL_CHARS: usize = 1;
const MAX_DEVICE_LABEL_CHARS: usize = 32;
const DEVICE_CERT_DOMAIN: &[u8] = b"tacitus/device-cert/v1\0";
const DEVICE_REVOKE_DOMAIN: &[u8] = b"tacitus/device-revoke/v1\0";
const DEVICE_AUTH_DOMAIN: &[u8] = b"tacitus/device-auth/v1\0";

#[derive(Deserialize)]
struct WebAuthnClientData {
    #[serde(rename = "type")]
    kind: String,
    challenge: String,
}

/// Cryptographic authority proof attached to a device authorization or revocation certificate.
#[derive(Clone, Copy, Debug)]
pub enum DeviceAuthProof<'a> {
    Direct {
        signature: &'a [u8],
    },
    WebAuthn {
        signature: &'a [u8],
        authenticator_data: &'a [u8],
        client_data_json: &'a [u8],
        expected_rp_id: &'a str,
    },
}

impl<'a> DeviceAuthProof<'a> {
    /// Parses a wire `auth_kind` (`"direct"` or `"webauthn"`) and its signature components into a typed proof.
    pub fn from_parts(
        auth_kind: &str,
        signature: &'a [u8],
        authenticator_data: Option<&'a [u8]>,
        client_data_json: Option<&'a [u8]>,
        expected_rp_id: Option<&'a str>,
    ) -> Result<Self, ProtocolError> {
        match auth_kind {
            "direct" => Ok(Self::Direct { signature }),
            "webauthn" => {
                let authenticator_data = authenticator_data
                    .ok_or_else(|| error("missing WebAuthn authenticatorData"))?;
                let client_data_json =
                    client_data_json.ok_or_else(|| error("missing WebAuthn clientDataJSON"))?;
                let expected_rp_id = expected_rp_id
                    .filter(|rp_id| !rp_id.is_empty())
                    .ok_or_else(|| error("missing WebAuthn rpId"))?;
                Ok(Self::WebAuthn {
                    signature,
                    authenticator_data,
                    client_data_json,
                    expected_rp_id,
                })
            }
            _ => Err(error("unsupported device auth kind")),
        }
    }
}

/// Command parameter object carrying all inputs required to verify a device authorization certificate.
#[derive(Clone, Copy, Debug)]
pub struct DeviceCertificateCheck<'a> {
    pub tacitus_id: &'a [u8],
    pub authority_public_key: &'a [u8],
    pub device_id: &'a [u8],
    pub device_public_key: &'a [u8],
    pub label: &'a str,
    pub epoch: u64,
    pub proof: DeviceAuthProof<'a>,
}

/// Command parameter object carrying all inputs required to verify a device revocation certificate.
#[derive(Clone, Copy, Debug)]
pub struct DeviceRevocationCheck<'a> {
    pub tacitus_id: &'a [u8],
    pub authority_public_key: &'a [u8],
    pub target_device_id: &'a [u8],
    pub epoch: u64,
    pub proof: DeviceAuthProof<'a>,
}

/// Generates a random 128-bit Device ID formatted in Crockford Base32 (`5-5-5-5-6`).
#[cfg(feature = "client-crypto")]
pub fn generate_device_id() -> Result<String, ProtocolError> {
    let id = random_array::<16>()?;
    Ok(format_device_id(&id))
}

/// Formats a 16-byte Device ID in Crockford Base32 (`5-5-5-5-6`).
pub fn format_device_id(id: &[u8; 16]) -> String {
    format_tacitus_id(id)
}

/// Parses a Crockford Base32 Device ID string into its 16-byte representation.
pub fn parse_device_id(value: &str) -> Result<[u8; 16], ProtocolError> {
    parse_tacitus_id(value).map_err(|_| error("invalid Device ID"))
}

/// Trims and validates a human-readable device label (`1..=32` printable characters).
pub fn normalize_device_label(label: &str) -> Result<String, ProtocolError> {
    let trimmed = label.trim();
    let count = trimmed.chars().count();
    if !(MIN_DEVICE_LABEL_CHARS..=MAX_DEVICE_LABEL_CHARS).contains(&count)
        || !trimmed.chars().all(|character| {
            !character.is_control() && (character == ' ' || !character.is_whitespace())
        })
    {
        return Err(error("invalid device label"));
    }
    Ok(trimmed.to_owned())
}

fn check_epoch(epoch: u64) -> Result<(), ProtocolError> {
    if epoch == 0 {
        return Err(error("invalid device epoch"));
    }
    Ok(())
}

fn parse_p256_public_key(public_key: &[u8]) -> Result<VerifyingKey, ProtocolError> {
    if public_key.len() != 65 || public_key[0] != 0x04 {
        return Err(error("invalid P-256 public key"));
    }
    VerifyingKey::from_sec1_bytes(public_key).map_err(|_| error("invalid P-256 public key"))
}

fn parse_p256_signature(signature: &[u8]) -> Result<Signature, ProtocolError> {
    if signature.len() == 64 {
        Signature::from_slice(signature).map_err(|_| error("invalid P-256 signature"))
    } else {
        Signature::from_der(signature).map_err(|_| error("invalid P-256 signature"))
    }
}

/// Builds the canonical payload authorizing a linked device under a `TacitusId`.
pub fn device_certificate_payload(
    tacitus_id: &[u8],
    device_id: &[u8],
    device_public_key: &[u8],
    label: &str,
    epoch: u64,
) -> Result<Vec<u8>, ProtocolError> {
    check_epoch(epoch)?;
    let tacitus_id = fixed::<16>(tacitus_id, "invalid Tacitus ID")?;
    let device_id = fixed::<16>(device_id, "invalid Device ID")?;
    validate_hybrid_public_key(device_public_key)
        .map_err(|_| error("invalid hybrid device public key"))?;
    let normalized = normalize_device_label(label)?;
    let label_bytes = normalized.as_bytes();
    let label_len = u8::try_from(label_bytes.len()).map_err(|_| error("invalid device label"))?;

    let mut payload = Vec::with_capacity(
        DEVICE_CERT_DOMAIN.len() + 16 + 16 + HYBRID_PUBLIC_KEY_LEN + 8 + 1 + label_bytes.len(),
    );
    payload.extend_from_slice(DEVICE_CERT_DOMAIN);
    payload.extend_from_slice(&tacitus_id);
    payload.extend_from_slice(&device_id);
    payload.extend_from_slice(device_public_key);
    payload.extend_from_slice(&epoch.to_be_bytes());
    payload.push(label_len);
    payload.extend_from_slice(label_bytes);
    Ok(payload)
}

/// Builds the canonical payload revoking a linked device under a `TacitusId`.
pub fn device_revocation_payload(
    tacitus_id: &[u8],
    target_device_id: &[u8],
    epoch: u64,
) -> Result<Vec<u8>, ProtocolError> {
    check_epoch(epoch)?;
    let tacitus_id = fixed::<16>(tacitus_id, "invalid Tacitus ID")?;
    let target_device_id = fixed::<16>(target_device_id, "invalid Device ID")?;

    let mut payload = Vec::with_capacity(DEVICE_REVOKE_DOMAIN.len() + 16 + 16 + 8);
    payload.extend_from_slice(DEVICE_REVOKE_DOMAIN);
    payload.extend_from_slice(&tacitus_id);
    payload.extend_from_slice(&target_device_id);
    payload.extend_from_slice(&epoch.to_be_bytes());
    Ok(payload)
}

/// Builds the challenge-response payload signed by a linked device during relay authentication.
pub fn device_auth_payload(
    tacitus_id: &[u8],
    device_id: &[u8],
    device_public_key: &[u8],
    nonce: &str,
) -> Result<Vec<u8>, ProtocolError> {
    if nonce.is_empty() || nonce.len() > 128 {
        return Err(error("invalid auth nonce"));
    }
    let tacitus_id = fixed::<16>(tacitus_id, "invalid Tacitus ID")?;
    let device_id = fixed::<16>(device_id, "invalid Device ID")?;
    validate_hybrid_public_key(device_public_key)
        .map_err(|_| error("invalid hybrid device public key"))?;

    let mut payload = Vec::with_capacity(
        DEVICE_AUTH_DOMAIN.len() + 16 + 16 + HYBRID_PUBLIC_KEY_LEN + nonce.len(),
    );
    payload.extend_from_slice(DEVICE_AUTH_DOMAIN);
    payload.extend_from_slice(&tacitus_id);
    payload.extend_from_slice(&device_id);
    payload.extend_from_slice(device_public_key);
    payload.extend_from_slice(nonce.as_bytes());
    Ok(payload)
}

/// Verifies a direct ECDSA P-256 signature (64-byte raw or ASN.1 DER).
pub fn verify_direct_p256_signature(
    public_key: &[u8],
    payload: &[u8],
    signature: &[u8],
) -> Result<(), ProtocolError> {
    let key = parse_p256_public_key(public_key)?;
    let sig = parse_p256_signature(signature)?;
    key.verify(payload, &sig)
        .map_err(|_| error("signature verification failed"))
}

/// Computes the canonical 32-byte WebAuthn challenge (`SHA-256(payload)`).
pub fn webauthn_challenge_for_payload(payload: &[u8]) -> [u8; 32] {
    Sha256::digest(payload).into()
}

/// Verifies a WebAuthn Passkey ECDSA P-256 assertion (`authenticatorData || SHA256(clientDataJSON)`),
/// binding `authenticatorData[0..32]` (`rpIdHash`) to `SHA-256(expected_rp_id)`.
pub fn verify_webauthn_p256_signature(
    public_key: &[u8],
    authenticator_data: &[u8],
    client_data_json: &[u8],
    signature: &[u8],
    expected_payload: &[u8],
    expected_rp_id: &str,
) -> Result<(), ProtocolError> {
    if expected_rp_id.is_empty() || expected_rp_id.len() > 128 {
        return Err(error("invalid WebAuthn rpId"));
    }
    if authenticator_data.len() < 37 {
        return Err(error("invalid WebAuthn authenticatorData"));
    }
    let expected_rp_id_hash = Sha256::digest(expected_rp_id.as_bytes());
    if authenticator_data[..32] != expected_rp_id_hash[..] {
        return Err(error("WebAuthn rpIdHash mismatch"));
    }
    // User Present (UP) flag bit 0 must be set.
    if authenticator_data[32] & 0x01 == 0 {
        return Err(error("WebAuthn user presence missing"));
    }
    let client_data: WebAuthnClientData =
        serde_json::from_slice(client_data_json).map_err(|_| error("invalid clientDataJSON"))?;
    if client_data.kind != "webauthn.get" {
        return Err(error("invalid WebAuthn assertion type"));
    }
    let received_challenge = URL_SAFE_NO_PAD
        .decode(client_data.challenge.as_bytes())
        .map_err(|_| error("invalid WebAuthn challenge encoding"))?;
    let expected_challenge = webauthn_challenge_for_payload(expected_payload);
    if received_challenge.as_slice() != expected_challenge {
        return Err(error("WebAuthn challenge mismatch"));
    }

    let client_data_hash = Sha256::digest(client_data_json);
    let mut signed_data = Vec::with_capacity(authenticator_data.len() + 32);
    signed_data.extend_from_slice(authenticator_data);
    signed_data.extend_from_slice(&client_data_hash);

    verify_direct_p256_signature(public_key, &signed_data, signature)
}

fn verify_authority_signature(
    authority_public_key: &[u8],
    payload: &[u8],
    proof: DeviceAuthProof<'_>,
) -> Result<(), ProtocolError> {
    match proof {
        DeviceAuthProof::Direct { signature } => {
            verify_hybrid_signature(authority_public_key, b"", payload, signature)
        }
        DeviceAuthProof::WebAuthn {
            signature,
            authenticator_data,
            client_data_json,
            expected_rp_id,
        } => verify_webauthn_p256_signature(
            authority_public_key,
            authenticator_data,
            client_data_json,
            signature,
            payload,
            expected_rp_id,
        ),
    }
}

/// Verifies a device authorization certificate signed directly or via WebAuthn Passkey.
pub fn verify_device_certificate(check: &DeviceCertificateCheck<'_>) -> Result<(), ProtocolError> {
    let payload = device_certificate_payload(
        check.tacitus_id,
        check.device_id,
        check.device_public_key,
        check.label,
        check.epoch,
    )?;
    verify_authority_signature(check.authority_public_key, &payload, check.proof)
}

/// Verifies a device revocation certificate signed directly or via WebAuthn Passkey.
pub fn verify_device_revocation(check: &DeviceRevocationCheck<'_>) -> Result<(), ProtocolError> {
    let payload = device_revocation_payload(check.tacitus_id, check.target_device_id, check.epoch)?;
    verify_authority_signature(check.authority_public_key, &payload, check.proof)
}

#[cfg(feature = "wasm")]
#[wasm_bindgen(js_name = DeviceAuthProof)]
pub struct WasmDeviceAuthProof {
    auth_kind: String,
    signature: Vec<u8>,
    authenticator_data: Option<Vec<u8>>,
    client_data_json: Option<Vec<u8>>,
    expected_rp_id: Option<String>,
}

#[cfg(feature = "wasm")]
#[wasm_bindgen(js_class = DeviceAuthProof)]
impl WasmDeviceAuthProof {
    #[wasm_bindgen(js_name = direct)]
    pub fn direct(signature: Vec<u8>) -> Self {
        Self {
            auth_kind: "direct".to_owned(),
            signature,
            authenticator_data: None,
            client_data_json: None,
            expected_rp_id: None,
        }
    }

    #[wasm_bindgen(js_name = webauthn)]
    pub fn webauthn(
        signature: Vec<u8>,
        authenticator_data: Vec<u8>,
        client_data_json: Vec<u8>,
        expected_rp_id: String,
    ) -> Self {
        Self {
            auth_kind: "webauthn".to_owned(),
            signature,
            authenticator_data: Some(authenticator_data),
            client_data_json: Some(client_data_json),
            expected_rp_id: Some(expected_rp_id),
        }
    }

    #[wasm_bindgen(js_name = fromParts)]
    pub fn from_parts(
        auth_kind: String,
        signature: Vec<u8>,
        authenticator_data: Option<Vec<u8>>,
        client_data_json: Option<Vec<u8>>,
        expected_rp_id: Option<String>,
    ) -> Self {
        Self {
            auth_kind,
            signature,
            authenticator_data,
            client_data_json,
            expected_rp_id,
        }
    }

    fn as_proof(&self) -> Result<DeviceAuthProof<'_>, ProtocolError> {
        DeviceAuthProof::from_parts(
            &self.auth_kind,
            &self.signature,
            self.authenticator_data.as_deref(),
            self.client_data_json.as_deref(),
            self.expected_rp_id.as_deref(),
        )
    }
}

#[cfg(all(feature = "wasm", feature = "client-crypto"))]
#[wasm_bindgen(js_name = generateDeviceId)]
pub fn wasm_generate_device_id() -> Result<String, JsValue> {
    generate_device_id().map_err(js_error)
}

#[cfg(feature = "wasm")]
#[wasm_bindgen(js_name = deviceCertificatePayload)]
pub fn wasm_device_certificate_payload(
    tacitus_id: &str,
    device_id: &str,
    device_public_key: &[u8],
    label: &str,
    epoch: u64,
) -> Result<Vec<u8>, JsValue> {
    let tid = parse_tacitus_id(tacitus_id).map_err(js_error)?;
    let did = parse_device_id(device_id).map_err(js_error)?;
    device_certificate_payload(&tid, &did, device_public_key, label, epoch).map_err(js_error)
}

#[cfg(feature = "wasm")]
#[wasm_bindgen(js_name = deviceRevocationPayload)]
pub fn wasm_device_revocation_payload(
    tacitus_id: &str,
    target_device_id: &str,
    epoch: u64,
) -> Result<Vec<u8>, JsValue> {
    let tid = parse_tacitus_id(tacitus_id).map_err(js_error)?;
    let did = parse_device_id(target_device_id).map_err(js_error)?;
    device_revocation_payload(&tid, &did, epoch).map_err(js_error)
}

#[cfg(feature = "wasm")]
#[wasm_bindgen(js_name = deviceAuthPayload)]
pub fn wasm_device_auth_payload(
    tacitus_id: &str,
    device_id: &str,
    device_public_key: &[u8],
    nonce: &str,
) -> Result<Vec<u8>, JsValue> {
    let tid = parse_tacitus_id(tacitus_id).map_err(js_error)?;
    let did = parse_device_id(device_id).map_err(js_error)?;
    device_auth_payload(&tid, &did, device_public_key, nonce).map_err(js_error)
}

#[cfg(feature = "wasm")]
#[wasm_bindgen(js_name = verifyDeviceCertificate)]
pub fn wasm_verify_device_certificate(
    tacitus_id: &str,
    authority_public_key: &[u8],
    device_id: &str,
    device_public_key: &[u8],
    label: &str,
    epoch: u64,
    proof: &WasmDeviceAuthProof,
) -> Result<(), JsValue> {
    let tid = parse_tacitus_id(tacitus_id).map_err(js_error)?;
    let did = parse_device_id(device_id).map_err(js_error)?;
    let proof = proof.as_proof().map_err(js_error)?;
    verify_device_certificate(&DeviceCertificateCheck {
        tacitus_id: &tid,
        authority_public_key,
        device_id: &did,
        device_public_key,
        label,
        epoch,
        proof,
    })
    .map_err(js_error)
}

#[cfg(feature = "wasm")]
#[wasm_bindgen(js_name = verifyDeviceRevocation)]
pub fn wasm_verify_device_revocation(
    tacitus_id: &str,
    authority_public_key: &[u8],
    target_device_id: &str,
    epoch: u64,
    proof: &WasmDeviceAuthProof,
) -> Result<(), JsValue> {
    let tid = parse_tacitus_id(tacitus_id).map_err(js_error)?;
    let did = parse_device_id(target_device_id).map_err(js_error)?;
    let proof = proof.as_proof().map_err(js_error)?;
    verify_device_revocation(&DeviceRevocationCheck {
        tacitus_id: &tid,
        authority_public_key,
        target_device_id: &did,
        epoch,
        proof,
    })
    .map_err(js_error)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pqc::{CRYPTO_SUITE_V5, HYBRID_PUBLIC_KEY_LEN, HYBRID_SIGNATURE_LEN};
    use ml_dsa::{KeyExport, MlDsa65, Seed, SigningKey as MlDsaSigningKey};
    use p256::ecdsa::{SigningKey, signature::Signer};

    fn signing_key_from_byte(seed: u8) -> (SigningKey, Vec<u8>) {
        let mut bytes = [0u8; 32];
        bytes[31] = seed;
        let sk = SigningKey::from_bytes(&bytes.into()).unwrap();
        let pk = sk.verifying_key().to_sec1_point(false).as_bytes().to_vec();
        (sk, pk)
    }

    fn hybrid_key_from_byte(seed: u8) -> (SigningKey, MlDsaSigningKey<MlDsa65>, Vec<u8>) {
        let (p256_sk, p256_pk) = signing_key_from_byte(seed);
        let mldsa_sk = MlDsaSigningKey::<MlDsa65>::from_seed(&Seed::from([seed; 32]));
        let mldsa_vk = mldsa_sk.as_ref().to_bytes();
        let mut composite = Vec::with_capacity(HYBRID_PUBLIC_KEY_LEN);
        composite.push(CRYPTO_SUITE_V5);
        composite.extend_from_slice(&p256_pk);
        composite.extend_from_slice(mldsa_vk.as_slice());
        (p256_sk, mldsa_sk, composite)
    }

    fn sign_hybrid(
        p256_sk: &SigningKey,
        mldsa_sk: &MlDsaSigningKey<MlDsa65>,
        payload: &[u8],
    ) -> Vec<u8> {
        let p256_sig: Signature = p256_sk.sign(payload);
        let mldsa_sig = mldsa_sk.sign(payload).encode();
        let mut out = Vec::with_capacity(HYBRID_SIGNATURE_LEN);
        out.push(CRYPTO_SUITE_V5);
        out.extend_from_slice(p256_sig.to_bytes().as_slice());
        out.extend_from_slice(mldsa_sig.as_slice());
        out
    }

    #[test]
    fn device_id_and_label_validation_works() {
        #[cfg(feature = "client-crypto")]
        let id = generate_device_id().unwrap();
        #[cfg(not(feature = "client-crypto"))]
        let id = format_device_id(&[0x42_u8; 16]);
        let parsed = parse_device_id(&id).unwrap();
        assert_eq!(format_device_id(&parsed), id);
        assert_eq!(
            normalize_device_label("  MacBook Pro ").unwrap(),
            "MacBook Pro"
        );
        assert!(normalize_device_label("   ").is_err());
        assert!(normalize_device_label(&"a".repeat(33)).is_err());
    }

    #[test]
    fn direct_device_certificate_and_revocation_verify_and_reject_tampering() {
        let (root_p256, root_mldsa, root_pk) = hybrid_key_from_byte(11);
        let (_dev_p256, _dev_mldsa, dev_pk) = hybrid_key_from_byte(22);
        let tid = [0x01u8; 16];
        let did = [0x02u8; 16];

        let cert_payload =
            device_certificate_payload(&tid, &did, &dev_pk, "Desktop Linux", 1).unwrap();
        let cert_sig_bytes = sign_hybrid(&root_p256, &root_mldsa, &cert_payload);
        verify_device_certificate(&DeviceCertificateCheck {
            tacitus_id: &tid,
            authority_public_key: &root_pk,
            device_id: &did,
            device_public_key: &dev_pk,
            label: "Desktop Linux",
            epoch: 1,
            proof: DeviceAuthProof::Direct {
                signature: cert_sig_bytes.as_slice(),
            },
        })
        .unwrap();

        assert!(
            verify_device_certificate(&DeviceCertificateCheck {
                tacitus_id: &tid,
                authority_public_key: &root_pk,
                device_id: &did,
                device_public_key: &dev_pk,
                label: "Tampered Label",
                epoch: 1,
                proof: DeviceAuthProof::Direct {
                    signature: cert_sig_bytes.as_slice(),
                },
            })
            .is_err()
        );

        let rev_payload = device_revocation_payload(&tid, &did, 2).unwrap();
        let rev_sig_bytes = sign_hybrid(&root_p256, &root_mldsa, &rev_payload);
        verify_device_revocation(&DeviceRevocationCheck {
            tacitus_id: &tid,
            authority_public_key: &root_pk,
            target_device_id: &did,
            epoch: 2,
            proof: DeviceAuthProof::Direct {
                signature: rev_sig_bytes.as_slice(),
            },
        })
        .unwrap();
    }

    #[test]
    fn webauthn_passkey_signature_verifies_der_and_rejects_wrong_challenge_and_rp_id_hash() {
        let (passkey_sk, passkey_pk) = signing_key_from_byte(33);
        let (_dev_p256, _dev_mldsa, dev_pk) = hybrid_key_from_byte(44);
        let tid = [0x05u8; 16];
        let did = [0x06u8; 16];

        let payload = device_certificate_payload(&tid, &did, &dev_pk, "iPhone 16", 1).unwrap();
        let challenge = URL_SAFE_NO_PAD.encode(webauthn_challenge_for_payload(&payload));
        let client_data_json = format!(
            r#"{{"type":"webauthn.get","challenge":"{challenge}","origin":"https://tacitus.example"}}"#
        )
        .into_bytes();
        let mut auth_data = vec![0u8; 37];
        auth_data[..32].copy_from_slice(&Sha256::digest(b"tacitus.example"));
        auth_data[32] = 0x05; // UP + UV flags

        let client_hash = Sha256::digest(&client_data_json);
        let mut signed_data = Vec::new();
        signed_data.extend_from_slice(&auth_data);
        signed_data.extend_from_slice(&client_hash);
        let sig: Signature = passkey_sk.sign(&signed_data);
        let der_sig = sig.to_der();

        let proof = DeviceAuthProof::from_parts(
            "webauthn",
            der_sig.as_bytes(),
            Some(&auth_data),
            Some(&client_data_json),
            Some("tacitus.example"),
        )
        .unwrap();
        verify_device_certificate(&DeviceCertificateCheck {
            tacitus_id: &tid,
            authority_public_key: &passkey_pk,
            device_id: &did,
            device_public_key: &dev_pk,
            label: "iPhone 16",
            epoch: 1,
            proof,
        })
        .unwrap();

        // Wrong epoch changes payload -> challenge mismatch
        assert!(
            verify_device_certificate(&DeviceCertificateCheck {
                tacitus_id: &tid,
                authority_public_key: &passkey_pk,
                device_id: &did,
                device_public_key: &dev_pk,
                label: "iPhone 16",
                epoch: 2,
                proof,
            })
            .is_err()
        );

        // Mismatched expected rp_id -> rpIdHash mismatch
        let wrong_rp_proof = DeviceAuthProof::from_parts(
            "webauthn",
            der_sig.as_bytes(),
            Some(&auth_data),
            Some(&client_data_json),
            Some("other.example"),
        )
        .unwrap();
        assert_eq!(
            verify_device_certificate(&DeviceCertificateCheck {
                tacitus_id: &tid,
                authority_public_key: &passkey_pk,
                device_id: &did,
                device_public_key: &dev_pk,
                label: "iPhone 16",
                epoch: 1,
                proof: wrong_rp_proof,
            }),
            Err(error("WebAuthn rpIdHash mismatch"))
        );

        // Signed assertion carrying a forged/zero rpIdHash is also rejected
        let mut forged_auth_data = vec![0u8; 37];
        forged_auth_data[32] = 0x05;
        let mut forged_signed = Vec::new();
        forged_signed.extend_from_slice(&forged_auth_data);
        forged_signed.extend_from_slice(&client_hash);
        let forged_sig: Signature = passkey_sk.sign(&forged_signed);
        assert_eq!(
            verify_webauthn_p256_signature(
                &passkey_pk,
                &forged_auth_data,
                &client_data_json,
                forged_sig.to_der().as_bytes(),
                &payload,
                "tacitus.example",
            ),
            Err(error("WebAuthn rpIdHash mismatch"))
        );

        // Missing or empty rpId is rejected
        assert_eq!(
            DeviceAuthProof::from_parts(
                "webauthn",
                der_sig.as_bytes(),
                Some(&auth_data),
                Some(&client_data_json),
                None,
            )
            .unwrap_err(),
            error("missing WebAuthn rpId")
        );
        assert_eq!(
            verify_webauthn_p256_signature(
                &passkey_pk,
                &auth_data,
                &client_data_json,
                der_sig.as_bytes(),
                &payload,
                "",
            ),
            Err(error("invalid WebAuthn rpId"))
        );
    }
}
