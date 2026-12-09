use std::{fmt, str::FromStr};

use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use tacitus_protocol::{
    IdentityDocument, format_group_id, normalize_group_name, parse_group_id, parse_tacitus_id,
    verify_group_dissolve, verify_group_member, verify_group_revoke,
};

use crate::domain::{
    dispositivi::DeviceId,
    identita::{IdentitaAutenticata, TacitusId},
};

pub const MASSIMO_GRUPPI_PER_IDENTITA: usize = 16;
pub const MASSIMO_MEMBRI_PER_GRUPPO: usize = 32;
pub const MASSIMO_INVITI_PER_GRUPPO: usize = 32;
pub const MASSIME_REVOCHE_PER_GRUPPO: usize = 256;
pub const MASSIMI_GRUPPI_SCIOLTI_PER_IDENTITA: usize = 64;
pub const MASSIMI_GRUPPI_SCIOLTI: usize = 4_096;
pub const MASSIMI_GRUPPI_IN_MEMORIA: usize = 4_096;
const MASSIMA_LUNGHEZZA_BASE64_GRUPPO: usize = 128;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct GruppoNonValido;

#[derive(Clone, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct GroupId(String);

impl GroupId {
    pub fn from_bytes(value: [u8; 16]) -> Self {
        Self(format_group_id(&value))
    }

    pub fn as_bytes(&self) -> [u8; 16] {
        parse_group_id(&self.0).expect("GroupId è sempre valido")
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl FromStr for GroupId {
    type Err = GruppoNonValido;

    fn from_str(value: &str) -> Result<Self, Self::Err> {
        let bytes = parse_group_id(value).map_err(|_| GruppoNonValido)?;
        Ok(Self::from_bytes(bytes))
    }
}

impl fmt::Display for GroupId {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.0)
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct NomeGruppo(String);

impl NomeGruppo {
    /// Trims and validates a printable group name (`3..=32` characters, no control chars).
    pub fn parse(value: &str) -> Result<Self, GruppoNonValido> {
        let normalized = normalize_group_name(value).map_err(|_| GruppoNonValido)?;
        Ok(Self(normalized))
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl fmt::Display for NomeGruppo {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.0)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TipoPayloadPairwiseGruppo {
    Handshake,
    SenderKey,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RevocaGruppo {
    pub destinatario: TacitusId,
    pub epoca: u64,
    pub firma: Vec<u8>,
}

impl RevocaGruppo {
    /// Constructs a revocation entry enforcing non-zero epoch and 64-byte P-256 signature length.
    pub fn new(
        destinatario: TacitusId,
        epoca: u64,
        firma: Vec<u8>,
    ) -> Result<Self, GruppoNonValido> {
        if epoca == 0 || firma.len() != 64 {
            return Err(GruppoNonValido);
        }
        Ok(Self {
            destinatario,
            epoca,
            firma,
        })
    }

    /// Parses a wire revocation entry from canonical fields and base64url signature.
    pub fn parse(destinatario: &str, epoca: u64, firma_b64: &str) -> Result<Self, GruppoNonValido> {
        let destinatario = TacitusId::from_str(destinatario).map_err(|_| GruppoNonValido)?;
        let firma = decodifica_firma(firma_b64)?;
        Self::new(destinatario, epoca, firma)
    }

    /// Encodes the 64-byte raw signature as base64url without padding.
    pub fn firma_b64(&self) -> String {
        URL_SAFE_NO_PAD.encode(&self.firma)
    }

    /// Verifies this revocation signature against the group ID and creator document.
    pub fn verifica(&self, group_id: &GroupId, creatore: &IdentityDocument) -> bool {
        let Ok(target_bytes) = parse_tacitus_id(self.destinatario.as_str()) else {
            return false;
        };
        verify_group_revoke(
            &group_id.as_bytes(),
            creatore,
            &target_bytes,
            self.epoca,
            &self.firma,
        )
        .is_ok()
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MembroGruppoOnline {
    pub tacitus_id: TacitusId,
    pub nickname: String,
    pub epoca: u64,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MembroStatoGruppo {
    pub tacitus_id: TacitusId,
    pub nickname: String,
    pub epoca: u64,
    pub online: bool,
    pub device_ids: Vec<DeviceId>,
}

/// Decodes a base64url-encoded SEC1 public key within wire bounds.
pub fn decodifica_chiave_pubblica(chiave_b64: &str) -> Result<Vec<u8>, GruppoNonValido> {
    if chiave_b64.len() > MASSIMA_LUNGHEZZA_BASE64_GRUPPO {
        return Err(GruppoNonValido);
    }
    URL_SAFE_NO_PAD
        .decode(chiave_b64)
        .map_err(|_| GruppoNonValido)
}

/// Decodes a base64url-encoded 64-byte ECDSA P-256 signature within wire bounds.
pub fn decodifica_firma(firma_b64: &str) -> Result<Vec<u8>, GruppoNonValido> {
    if firma_b64.len() > MASSIMA_LUNGHEZZA_BASE64_GRUPPO {
        return Err(GruppoNonValido);
    }
    let firma = URL_SAFE_NO_PAD
        .decode(firma_b64)
        .map_err(|_| GruppoNonValido)?;
    if firma.len() != 64 {
        return Err(GruppoNonValido);
    }
    Ok(firma)
}

/// Builds and validates a protocol `IdentityDocument` from an authenticated identity.
pub fn documento_da_identita(
    identita: &IdentitaAutenticata,
) -> Result<IdentityDocument, GruppoNonValido> {
    IdentityDocument::new(
        identita.identity_nickname(),
        identita.documento_pubblico().to_vec(),
    )
    .map_err(|_| GruppoNonValido)
}

/// Builds and validates a protocol `IdentityDocument` matching an expected `TacitusId`.
pub fn documento_creatore_atteso(
    creatore_id: &TacitusId,
    nickname: &str,
    chiave_pubblica: &[u8],
) -> Result<IdentityDocument, GruppoNonValido> {
    let documento =
        IdentityDocument::new(nickname, chiave_pubblica.to_vec()).map_err(|_| GruppoNonValido)?;
    if TacitusId::from_bytes(*documento.id()) != *creatore_id {
        return Err(GruppoNonValido);
    }
    Ok(documento)
}

/// Verifies a creator-signed membership certificate for `membro_id` at `epoca`.
pub fn verifica_certificato_membro(
    group_id: &GroupId,
    creatore: &IdentityDocument,
    membro_id: &TacitusId,
    epoca: u64,
    nome: &NomeGruppo,
    firma: &[u8],
) -> bool {
    let Ok(membro_bytes) = parse_tacitus_id(membro_id.as_str()) else {
        return false;
    };
    verify_group_member(
        &group_id.as_bytes(),
        creatore,
        &membro_bytes,
        epoca,
        nome.as_str(),
        firma,
    )
    .is_ok()
}

/// Verifies a creator-signed group dissolution certificate.
pub fn verifica_scioglimento_gruppo(
    group_id: &GroupId,
    creatore: &IdentityDocument,
    firma: &[u8],
) -> bool {
    verify_group_dissolve(&group_id.as_bytes(), creatore, firma).is_ok()
}
