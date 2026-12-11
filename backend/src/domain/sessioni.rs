use std::fmt;

pub const FEATURE_OFFLINE_DELIVERY: &str = "offline_delivery";

/// Returns whether a session capability list advertises `"offline_delivery"`.
pub fn has_offline_delivery(features: &[String]) -> bool {
    features
        .iter()
        .any(|feature| feature == FEATURE_OFFLINE_DELIVERY)
}

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub struct SessionId(String);

impl SessionId {
    pub fn new(value: impl Into<String>) -> Result<Self, SessioneNonValida> {
        let value = value.into();
        if value.is_empty() || value.len() > 64 {
            return Err(SessioneNonValida);
        }
        Ok(Self(value))
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl fmt::Display for SessionId {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.0)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Presenza {
    Online,
    Offline,
}

impl Presenza {
    pub fn online(self) -> bool {
        self == Self::Online
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct SessioneNonValida;
