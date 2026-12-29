use std::sync::Arc;

pub const MAX_RELAY_BODY_BYTES: usize = 64 * 1024;
pub const MAX_VOICE_BLOB_BYTES: usize = 2 * 1024 * 1024;
pub const MAX_ATTACHMENT_BLOCK_BYTES: usize = 1024 * 1024;
pub const ATTACHMENT_BLOCK_TTL_SECS: i64 = 7 * 24 * 60 * 60;
pub const VOICE_BLOB_TTL_SECS: i64 = 7 * 24 * 60 * 60;
pub const MAX_SYNC_BLOB_BYTES: usize = 5 * 1024 * 1024;
pub const SYNC_BLOB_TTL_SECS: i64 = 7 * 24 * 60 * 60;
pub const MAX_PINNED_MESSAGES_PER_CHAT: usize = 25;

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
pub struct CorpoCifrato(Arc<str>);

impl CorpoCifrato {
    pub fn new(value: impl Into<String>) -> Result<Self, ErroreDatoRelay> {
        let value = value.into();
        if value.is_empty() {
            return Err(ErroreDatoRelay::Vuoto);
        }
        if value.len() > MAX_RELAY_BODY_BYTES {
            return Err(ErroreDatoRelay::TroppoGrande);
        }
        Ok(Self(Arc::<str>::from(value)))
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }

    pub fn to_arc_str(&self) -> Arc<str> {
        Arc::clone(&self.0)
    }

    pub fn into_arc_str(self) -> Arc<str> {
        self.0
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
