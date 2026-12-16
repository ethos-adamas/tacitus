//! Protocollo crittografico Tacitus V2 condiviso da Web, mobile e test nativi.

use std::fmt;

mod codec;
mod devices;
mod groups;
mod identity;
#[cfg(feature = "images")]
mod images;
#[cfg(feature = "client-crypto")]
mod ratchet;
#[cfg(feature = "client-crypto")]
mod sframe;
#[cfg(feature = "wasm")]
mod wasm;

pub const MAX_TEXT_CHARACTERS: usize = 4_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ProtocolError(&'static str);

impl fmt::Display for ProtocolError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(self.0)
    }
}

impl std::error::Error for ProtocolError {}

pub(crate) fn error(message: &'static str) -> ProtocolError {
    ProtocolError(message)
}

pub use codec::{format_tacitus_id, parse_tacitus_id};
#[cfg(feature = "wasm")]
pub use devices::WasmDeviceAuthProof;
#[cfg(feature = "client-crypto")]
pub use devices::generate_device_id;
pub use devices::{
    DeviceAuthProof, DeviceCertificateCheck, DeviceRevocationCheck, device_auth_payload,
    device_certificate_payload, device_revocation_payload, format_device_id,
    normalize_device_label, parse_device_id, verify_device_certificate, verify_device_revocation,
    verify_direct_p256_signature, verify_webauthn_p256_signature, webauthn_challenge_for_payload,
};
#[cfg(feature = "client-crypto")]
pub use groups::{GroupReceiverKey, GroupSenderKey, generate_group_id};
pub use groups::{
    MAX_GROUP_NAME_CHARS, MIN_GROUP_NAME_CHARS, format_group_id, group_dissolve_payload,
    group_member_payload, group_revoke_payload, normalize_group_name, parse_group_id,
    verify_group_dissolve, verify_group_member, verify_group_revoke,
};
pub use identity::{
    CONTACT_REQUEST_POW_BITS, IdentityDocument, MAX_SAFE_INTEGER, authentication_payload,
    nickname_update_payload, normalize_nickname, reconnect_receipt_payload,
    solve_contact_request_pow, verify_authentication, verify_contact_request_pow,
    verify_nickname_update, verify_reconnect_receipt,
};
#[cfg(feature = "images")]
pub use images::{encode_webp, read_jpeg_exif_orientation, strip_image_metadata};
#[cfg(feature = "client-crypto")]
pub use ratchet::{DecryptedMessage, PeerSession};
#[cfg(feature = "client-crypto")]
pub use sframe::{
    SFRAME_HKDF_SALT, SFRAME_IV_INFO, SFRAME_KEY_INFO, SFRAME_RATCHET_INFO, SFRAME_RATCHET_SALT,
    SFRAME_REPLAY_WINDOW, SFrameError, SFrameReceiver, SFrameSender,
};
#[cfg(feature = "wasm")]
pub use wasm::{
    wasm_authentication_payload, wasm_nickname_update_payload, wasm_normalize_nickname,
    wasm_reconnect_receipt_payload, wasm_solve_contact_request_pow,
    wasm_verify_contact_request_pow, wasm_verify_nickname_update, wasm_verify_reconnect_receipt,
};
