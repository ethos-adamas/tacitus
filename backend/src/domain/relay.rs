const MAX_RELAY_BODY_BYTES: usize = 48 * 1024;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RichiestaId(String);

impl RichiestaId {
    pub fn new(value: impl Into<String>) -> Result<Self, ErroreDatoRelay> {
        let value = value.into();
        if value.is_empty() {
            return Err(ErroreDatoRelay::Vuoto);
        }
        if value.len() > 64 {
            return Err(ErroreDatoRelay::TroppoGrande);
        }
        Ok(Self(value))
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CorpoCifrato(String);

impl CorpoCifrato {
    pub fn new(value: impl Into<String>) -> Result<Self, ErroreDatoRelay> {
        let value = value.into();
        if value.is_empty() {
            return Err(ErroreDatoRelay::Vuoto);
        }
        if value.len() > MAX_RELAY_BODY_BYTES {
            return Err(ErroreDatoRelay::TroppoGrande);
        }
        Ok(Self(value))
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TipoPayload {
    Handshake,
    Messaggio,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ErroreDatoRelay {
    Vuoto,
    TroppoGrande,
}
