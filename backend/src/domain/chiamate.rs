use std::{fmt, str::FromStr};

use crate::domain::{dispositivi::DeviceId, gruppi::GroupId, identita::TacitusId};

pub const MAX_GROUP_CALL_PARTICIPANTS: usize = 8;

const MIN_CALL_ID_LEN: usize = 8;
const MAX_CALL_ID_LEN: usize = 64;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ChiamataNonValida;

impl fmt::Display for ChiamataNonValida {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("identificativo o parametro chiamata non valido")
    }
}

impl std::error::Error for ChiamataNonValida {}

#[derive(Clone, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct CallId(String);

impl CallId {
    /// Validates a call identifier (`8..=64` ASCII alphanumeric, `-`, or `_`).
    pub fn new(value: impl Into<String>) -> Result<Self, ChiamataNonValida> {
        let value = value.into();
        let len = value.len();
        if !(MIN_CALL_ID_LEN..=MAX_CALL_ID_LEN).contains(&len) {
            return Err(ChiamataNonValida);
        }
        if !value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
        {
            return Err(ChiamataNonValida);
        }
        Ok(Self(value))
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl From<&GroupId> for CallId {
    fn from(group_id: &GroupId) -> Self {
        Self::new(group_id.as_str()).expect("GroupId è sempre un CallId valido")
    }
}

impl FromStr for CallId {
    type Err = ChiamataNonValida;

    fn from_str(value: &str) -> Result<Self, Self::Err> {
        Self::new(value)
    }
}

impl fmt::Display for CallId {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.0)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MotivoFineChiamata {
    Hangup,
    Decline,
    Busy,
    Timeout,
    AnsweredElsewhere,
}

impl MotivoFineChiamata {
    pub fn parse_client(raw: &str) -> Option<Self> {
        match raw {
            "hangup" => Some(Self::Hangup),
            "decline" => Some(Self::Decline),
            "busy" => Some(Self::Busy),
            "timeout" => Some(Self::Timeout),
            _ => None,
        }
    }

    pub fn parse_server(raw: &str) -> Option<Self> {
        match raw {
            "answered_elsewhere" => Some(Self::AnsweredElsewhere),
            other => Self::parse_client(other),
        }
    }

    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Hangup => "hangup",
            Self::Decline => "decline",
            Self::Busy => "busy",
            Self::Timeout => "timeout",
            Self::AnsweredElsewhere => "answered_elsewhere",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TipoSegnaleChiamataGruppo {
    Offer,
    Answer,
    Ice,
    MediaKey,
    MediaState,
}

impl TipoSegnaleChiamataGruppo {
    pub fn parse(raw: &str) -> Option<Self> {
        match raw {
            "offer" => Some(Self::Offer),
            "answer" => Some(Self::Answer),
            "ice" => Some(Self::Ice),
            "media_key" => Some(Self::MediaKey),
            "media_state" => Some(Self::MediaState),
            _ => None,
        }
    }

    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Offer => "offer",
            Self::Answer => "answer",
            Self::Ice => "ice",
            Self::MediaKey => "media_key",
            Self::MediaState => "media_state",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PartecipanteChiamataGruppo {
    pub tacitus_id: TacitusId,
    pub device_id: Option<DeviceId>,
    pub video: bool,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn call_id_valida_lunghezza_e_caratteri_ammessi() {
        // Given: boundary-length and malformed call identifiers
        let valid_min = "a1B2-_34";
        let valid_max = "x".repeat(64);
        let too_short = "1234567";
        let too_long = "x".repeat(65);
        let bad_char = "call_1234$";

        // When / Then: valid IDs succeed and invalid IDs fail
        assert_eq!(CallId::new(valid_min).unwrap().as_str(), valid_min);
        assert_eq!(CallId::new(valid_max.clone()).unwrap().as_str(), valid_max);
        assert_eq!(CallId::new(too_short), Err(ChiamataNonValida));
        assert_eq!(CallId::new(too_long), Err(ChiamataNonValida));
        assert_eq!(CallId::new(bad_char), Err(ChiamataNonValida));
    }

    #[test]
    fn motivo_fine_chiamata_separa_varianti_client_e_server() {
        // Given / When / Then: client rejects answered_elsewhere while server accepts it
        assert_eq!(
            MotivoFineChiamata::parse_client("hangup"),
            Some(MotivoFineChiamata::Hangup)
        );
        assert_eq!(
            MotivoFineChiamata::parse_client("decline"),
            Some(MotivoFineChiamata::Decline)
        );
        assert_eq!(
            MotivoFineChiamata::parse_client("busy"),
            Some(MotivoFineChiamata::Busy)
        );
        assert_eq!(
            MotivoFineChiamata::parse_client("timeout"),
            Some(MotivoFineChiamata::Timeout)
        );
        assert_eq!(MotivoFineChiamata::parse_client("answered_elsewhere"), None);
        assert_eq!(
            MotivoFineChiamata::parse_server("answered_elsewhere"),
            Some(MotivoFineChiamata::AnsweredElsewhere)
        );
    }
}
