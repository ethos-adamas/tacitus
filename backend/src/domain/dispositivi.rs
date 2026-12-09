use std::fmt;

use tacitus_protocol::{format_device_id, normalize_device_label, parse_device_id};

pub const MAX_DISPOSITIVI_PER_IDENTITA: usize = 5;
pub const LEGACY_DEVICE_ID: &str = "legacy";
pub const DEFAULT_DEVICE_LABEL: &str = "Dispositivo";
pub const MAX_PAIRING_KEY_BUNDLE_BYTES: usize = 32 * 1024;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct DispositivoNonValido;

impl fmt::Display for DispositivoNonValido {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("dispositivo non valido")
    }
}

impl std::error::Error for DispositivoNonValido {}

#[derive(Clone, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct DeviceId(String);

impl DeviceId {
    pub fn legacy() -> Self {
        Self(LEGACY_DEVICE_ID.to_owned())
    }

    pub fn parse(raw: &str) -> Result<Self, DispositivoNonValido> {
        let trimmed = raw.trim();
        if trimmed == LEGACY_DEVICE_ID {
            return Ok(Self::legacy());
        }
        let bytes = parse_device_id(trimmed).map_err(|_| DispositivoNonValido)?;
        Ok(Self(format_device_id(&bytes)))
    }

    pub fn is_legacy(&self) -> bool {
        self.0 == LEGACY_DEVICE_ID
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl fmt::Display for DeviceId {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.0)
    }
}

pub fn valida_etichetta_dispositivo(raw: &str) -> Result<String, DispositivoNonValido> {
    normalize_device_label(raw).map_err(|_| DispositivoNonValido)
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PasskeyIdentita {
    pub credential_id: String,
    pub public_key: Vec<u8>,
    pub rp_id: String,
}

impl PasskeyIdentita {
    pub fn new(
        credential_id: String,
        public_key: Vec<u8>,
        rp_id: String,
    ) -> Result<Self, DispositivoNonValido> {
        if credential_id.is_empty()
            || credential_id.len() > 256
            || public_key.len() != 65
            || public_key[0] != 0x04
            || rp_id.is_empty()
            || rp_id.len() > 128
        {
            return Err(DispositivoNonValido);
        }
        Ok(Self {
            credential_id,
            public_key,
            rp_id,
        })
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CertificatoDispositivo {
    pub device_id: DeviceId,
    pub label: String,
    pub device_public_key: Vec<u8>,
    pub epoch: u64,
    pub auth_kind: String,
    pub signature: Vec<u8>,
    pub authenticator_data: Option<Vec<u8>>,
    pub client_data_json: Option<Vec<u8>>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RevocaDispositivo {
    pub target_device_id: DeviceId,
    pub epoch: u64,
    pub auth_kind: String,
    pub signature: Vec<u8>,
    pub authenticator_data: Option<Vec<u8>>,
    pub client_data_json: Option<Vec<u8>>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TipoSyncDispositivo {
    Handshake,
    Delta,
    WebRtcOffer,
    WebRtcAnswer,
    WebRtcIce,
}

impl TipoSyncDispositivo {
    pub fn parse(raw: &str) -> Option<Self> {
        match raw {
            "handshake" => Some(Self::Handshake),
            "delta" => Some(Self::Delta),
            "webrtc.offer" => Some(Self::WebRtcOffer),
            "webrtc.answer" => Some(Self::WebRtcAnswer),
            "webrtc.ice" => Some(Self::WebRtcIce),
            _ => None,
        }
    }

    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Handshake => "handshake",
            Self::Delta => "delta",
            Self::WebRtcOffer => "webrtc.offer",
            Self::WebRtcAnswer => "webrtc.answer",
            Self::WebRtcIce => "webrtc.ice",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct StatoDispositivoOnline {
    pub device_id: DeviceId,
    pub label: String,
    pub device_public_key: Vec<u8>,
    pub epoch: u64,
    pub online: bool,
}
