use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use p256::ecdsa::{Signature, VerifyingKey, signature::Verifier};
use serde::Deserialize;
use sha2::{Digest, Sha256};
#[cfg(feature = "wasm")]
use wasm_bindgen::prelude::*;

#[cfg(feature = "wasm")]
use crate::js_error;
#[cfg(feature = "client-crypto")]
use crate::random_array;
use crate::{ProtocolError, error, fixed, format_tacitus_id, parse_tacitus_id};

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
    let _ = parse_p256_public_key(device_public_key)?;
    let normalized = normalize_device_label(label)?;
    let label_bytes = normalized.as_bytes();
    let label_len = u8::try_from(label_bytes.len()).map_err(|_| error("invalid device label"))?;

    let mut payload =
        Vec::with_capacity(DEVICE_CERT_DOMAIN.len() + 16 + 16 + 65 + 8 + 1 + label_bytes.len());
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
    let _ = parse_p256_public_key(device_public_key)?;

    let mut payload = Vec::with_capacity(DEVICE_AUTH_DOMAIN.len() + 16 + 16 + 65 + nonce.len());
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

/// Verifies a WebAuthn Passkey ECDSA P-256 assertion (`authenticatorData || SHA256(clientDataJSON)`).
pub fn verify_webauthn_p256_signature(
    public_key: &[u8],
    authenticator_data: &[u8],
    client_data_json: &[u8],
    signature: &[u8],
    expected_payload: &[u8],
) -> Result<(), ProtocolError> {
    if authenticator_data.len() < 37 {
        return Err(error("invalid WebAuthn authenticatorData"));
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

/// Verifies a device authorization certificate signed directly or via WebAuthn Passkey.
#[allow(clippy::too_many_arguments)]
pub fn verify_device_certificate(
    tacitus_id: &[u8],
    authority_public_key: &[u8],
    device_id: &[u8],
    device_public_key: &[u8],
    label: &str,
    epoch: u64,
    auth_kind: &str,
    signature: &[u8],
    authenticator_data: Option<&[u8]>,
    client_data_json: Option<&[u8]>,
) -> Result<(), ProtocolError> {
    let payload =
        device_certificate_payload(tacitus_id, device_id, device_public_key, label, epoch)?;
    match auth_kind {
        "direct" => verify_direct_p256_signature(authority_public_key, &payload, signature),
        "webauthn" => {
            let auth_data =
                authenticator_data.ok_or_else(|| error("missing WebAuthn authenticatorData"))?;
            let client_data =
                client_data_json.ok_or_else(|| error("missing WebAuthn clientDataJSON"))?;
            verify_webauthn_p256_signature(
                authority_public_key,
                auth_data,
                client_data,
                signature,
                &payload,
            )
        }
        _ => Err(error("unsupported device auth kind")),
    }
}

/// Verifies a device revocation certificate signed directly or via WebAuthn Passkey.
#[allow(clippy::too_many_arguments)]
pub fn verify_device_revocation(
    tacitus_id: &[u8],
    authority_public_key: &[u8],
    target_device_id: &[u8],
    epoch: u64,
    auth_kind: &str,
    signature: &[u8],
    authenticator_data: Option<&[u8]>,
    client_data_json: Option<&[u8]>,
) -> Result<(), ProtocolError> {
    let payload = device_revocation_payload(tacitus_id, target_device_id, epoch)?;
    match auth_kind {
        "direct" => verify_direct_p256_signature(authority_public_key, &payload, signature),
        "webauthn" => {
            let auth_data =
                authenticator_data.ok_or_else(|| error("missing WebAuthn authenticatorData"))?;
            let client_data =
                client_data_json.ok_or_else(|| error("missing WebAuthn clientDataJSON"))?;
            verify_webauthn_p256_signature(
                authority_public_key,
                auth_data,
                client_data,
                signature,
                &payload,
            )
        }
        _ => Err(error("unsupported device auth kind")),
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
#[allow(clippy::too_many_arguments)]
pub fn wasm_verify_device_certificate(
    tacitus_id: &str,
    authority_public_key: &[u8],
    device_id: &str,
    device_public_key: &[u8],
    label: &str,
    epoch: u64,
    auth_kind: &str,
    signature: &[u8],
    authenticator_data: Option<Vec<u8>>,
    client_data_json: Option<Vec<u8>>,
) -> Result<(), JsValue> {
    let tid = parse_tacitus_id(tacitus_id).map_err(js_error)?;
    let did = parse_device_id(device_id).map_err(js_error)?;
    verify_device_certificate(
        &tid,
        authority_public_key,
        &did,
        device_public_key,
        label,
        epoch,
        auth_kind,
        signature,
        authenticator_data.as_deref(),
        client_data_json.as_deref(),
    )
    .map_err(js_error)
}

#[cfg(feature = "wasm")]
#[wasm_bindgen(js_name = verifyDeviceRevocation)]
#[allow(clippy::too_many_arguments)]
pub fn wasm_verify_device_revocation(
    tacitus_id: &str,
    authority_public_key: &[u8],
    target_device_id: &str,
    epoch: u64,
    auth_kind: &str,
    signature: &[u8],
    authenticator_data: Option<Vec<u8>>,
    client_data_json: Option<Vec<u8>>,
) -> Result<(), JsValue> {
    let tid = parse_tacitus_id(tacitus_id).map_err(js_error)?;
    let did = parse_device_id(target_device_id).map_err(js_error)?;
    verify_device_revocation(
        &tid,
        authority_public_key,
        &did,
        epoch,
        auth_kind,
        signature,
        authenticator_data.as_deref(),
        client_data_json.as_deref(),
    )
    .map_err(js_error)
}

#[cfg(test)]
mod tests {
    use super::*;
    use p256::ecdsa::{SigningKey, signature::Signer};

    fn signing_key_from_byte(seed: u8) -> (SigningKey, Vec<u8>) {
        let mut bytes = [0u8; 32];
        bytes[31] = seed;
        let sk = SigningKey::from_bytes(&bytes.into()).unwrap();
        let pk = sk.verifying_key().to_sec1_point(false).as_bytes().to_vec();
        (sk, pk)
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
        let (root_sk, root_pk) = signing_key_from_byte(11);
        let (_dev_sk, dev_pk) = signing_key_from_byte(22);
        let tid = [0x01u8; 16];
        let did = [0x02u8; 16];

        let cert_payload =
            device_certificate_payload(&tid, &did, &dev_pk, "Desktop Linux", 1).unwrap();
        let cert_sig: Signature = root_sk.sign(&cert_payload);
        verify_device_certificate(
            &tid,
            &root_pk,
            &did,
            &dev_pk,
            "Desktop Linux",
            1,
            "direct",
            cert_sig.to_bytes().as_slice(),
            None,
            None,
        )
        .unwrap();

        assert!(
            verify_device_certificate(
                &tid,
                &root_pk,
                &did,
                &dev_pk,
                "Tampered Label",
                1,
                "direct",
                cert_sig.to_bytes().as_slice(),
                None,
                None,
            )
            .is_err()
        );

        let rev_payload = device_revocation_payload(&tid, &did, 2).unwrap();
        let rev_sig: Signature = root_sk.sign(&rev_payload);
        verify_device_revocation(
            &tid,
            &root_pk,
            &did,
            2,
            "direct",
            rev_sig.to_bytes().as_slice(),
            None,
            None,
        )
        .unwrap();
    }

    #[test]
    fn webauthn_passkey_signature_verifies_der_and_rejects_wrong_challenge() {
        let (passkey_sk, passkey_pk) = signing_key_from_byte(33);
        let (_dev_sk, dev_pk) = signing_key_from_byte(44);
        let tid = [0x05u8; 16];
        let did = [0x06u8; 16];

        let payload = device_certificate_payload(&tid, &did, &dev_pk, "iPhone 16", 1).unwrap();
        let challenge = URL_SAFE_NO_PAD.encode(webauthn_challenge_for_payload(&payload));
        let client_data_json = format!(
            r#"{{"type":"webauthn.get","challenge":"{challenge}","origin":"https://tacitus.example"}}"#
        )
        .into_bytes();
        let mut auth_data = vec![0u8; 37];
        auth_data[32] = 0x05; // UP + UV flags

        let client_hash = Sha256::digest(&client_data_json);
        let mut signed_data = Vec::new();
        signed_data.extend_from_slice(&auth_data);
        signed_data.extend_from_slice(&client_hash);
        let sig: Signature = passkey_sk.sign(&signed_data);
        let der_sig = sig.to_der();

        verify_device_certificate(
            &tid,
            &passkey_pk,
            &did,
            &dev_pk,
            "iPhone 16",
            1,
            "webauthn",
            der_sig.as_bytes(),
            Some(&auth_data),
            Some(&client_data_json),
        )
        .unwrap();

        // Wrong epoch changes payload -> challenge mismatch
        assert!(
            verify_device_certificate(
                &tid,
                &passkey_pk,
                &did,
                &dev_pk,
                "iPhone 16",
                2,
                "webauthn",
                der_sig.as_bytes(),
                Some(&auth_data),
                Some(&client_data_json),
            )
            .is_err()
        );
    }
}
