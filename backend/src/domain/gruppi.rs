use std::{fmt, str::FromStr};

use tacitus_protocol::{
    HYBRID_SIGNATURE_LEN, IdentityDocument, format_group_id, normalize_group_name, parse_group_id,
    parse_tacitus_id, verify_group_dissolve, verify_group_member, verify_group_revoke,
};

use crate::domain::{
    dispositivi::DeviceId,
    identita::{IdentitaAutenticata, TacitusId},
};

pub const MASSIMO_GRUPPI_PER_IDENTITA: usize = 16;
pub const MASSIMO_MEMBRI_PER_GRUPPO: usize = 32;
pub const MASSIMO_INVITI_PER_GRUPPO: usize = 32;
pub const MASSIME_REVOCHE_PER_GRUPPO: usize = 256;
pub const MAX_GROUP_REVOCATIONS_PER_FRAME: usize = 16;
pub const MASSIMI_GRUPPI_SCIOLTI_PER_IDENTITA: usize = 64;
pub const MASSIMI_GRUPPI_SCIOLTI: usize = 4_096;
pub const MASSIMI_GRUPPI_IN_MEMORIA: usize = 4_096;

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
    firmatario: Option<TacitusId>,
    destinatario: TacitusId,
    epoca: u64,
    firma: Vec<u8>,
}

impl RevocaGruppo {
    /// Constructs a revocation entry enforcing non-zero epoch and suite `0x05` hybrid signature length.
    pub fn new(
        destinatario: TacitusId,
        epoca: u64,
        firma: Vec<u8>,
    ) -> Result<Self, GruppoNonValido> {
        if epoca == 0 || firma.len() != HYBRID_SIGNATURE_LEN {
            return Err(GruppoNonValido);
        }
        Ok(Self {
            firmatario: None,
            destinatario,
            epoca,
            firma,
        })
    }

    pub fn con_firmatario(mut self, id: Option<TacitusId>) -> Self {
        self.firmatario = id;
        self
    }

    pub fn firmatario(&self) -> Option<&TacitusId> {
        self.firmatario.as_ref()
    }

    pub fn destinatario(&self) -> &TacitusId {
        &self.destinatario
    }

    pub fn epoca(&self) -> u64 {
        self.epoca
    }

    pub fn firma(&self) -> &[u8] {
        &self.firma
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

/// Bounded, append-only delegation chain. A new role never invalidates old admissions.
pub const MAX_GROUP_ROLE_CHANGES_PER_FRAME: usize = 8;
pub const MASSIMI_CAMBI_RUOLO: usize = 128;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AzioneRuolo {
    Promuovi,
    Retrocedi,
    Trasferisci,
}

impl FromStr for AzioneRuolo {
    type Err = GruppoNonValido;
    fn from_str(action: &str) -> Result<Self, Self::Err> {
        match action {
            "promote" => Ok(Self::Promuovi),
            "demote" => Ok(Self::Retrocedi),
            "transfer" => Ok(Self::Trasferisci),
            _ => Err(GruppoNonValido),
        }
    }
}

impl AzioneRuolo {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Promuovi => "promote",
            Self::Retrocedi => "demote",
            Self::Trasferisci => "transfer",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ModificaRuolo {
    pub destinatario: TacitusId,
    pub azione: AzioneRuolo,
    pub epoca_membro: u64,
    pub revisione: usize,
    pub firma: Vec<u8>,
}

impl ModificaRuolo {
    fn firma_valida(&self, group_id: &GroupId, firmatario: &TacitusId, chiave: &[u8]) -> bool {
        let payload = format!(
            "tacitus/group-role/v5\0{group_id}\0{firmatario}\0{}\0{}\0{}\0{}",
            self.destinatario,
            self.azione.as_str(),
            self.revisione,
            self.epoca_membro
        );
        tacitus_protocol::verify_hybrid_signature(chiave, b"", payload.as_bytes(), &self.firma)
            .is_ok()
    }
}

/// Il comando conserva insieme tutti i dati coperti dalla firma fino al controllo della sessione.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ModificaRuoloVerificata {
    group_id: GroupId,
    firmatario: TacitusId,
    chiave: Vec<u8>,
    modifica: ModificaRuolo,
}

impl ModificaRuoloVerificata {
    pub fn verifica(
        group_id: GroupId,
        firmatario: TacitusId,
        chiave: Vec<u8>,
        modifica: ModificaRuolo,
    ) -> Result<Self, GruppoNonValido> {
        if !modifica.firma_valida(&group_id, &firmatario, &chiave) {
            return Err(GruppoNonValido);
        }
        Ok(Self {
            group_id,
            firmatario,
            chiave,
            modifica,
        })
    }

    pub fn per_identita(
        self,
        identita: &IdentitaAutenticata,
    ) -> Result<(GroupId, ModificaRuolo), GruppoNonValido> {
        if &self.firmatario != identita.tacitus_id() || self.chiave != identita.documento_pubblico()
        {
            return Err(GruppoNonValido);
        }
        Ok((self.group_id, self.modifica))
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CambioRuolo {
    pub modifica: ModificaRuolo,
    pub proprietario: TacitusId,
    pub nickname_proprietario: String,
    pub chiave_proprietario: Vec<u8>,
    pub nickname_destinatario: String,
    pub chiave_destinatario: Vec<u8>,
}

impl CambioRuolo {
    pub fn emittente_decaduto(&self) -> Option<&TacitusId> {
        match self.modifica.azione {
            AzioneRuolo::Promuovi => None,
            AzioneRuolo::Retrocedi => Some(&self.modifica.destinatario),
            AzioneRuolo::Trasferisci => Some(&self.proprietario),
        }
    }

    /// La catena letta dall'archivio richiede anche una nuova verifica delle firme.
    pub fn verifica(
        &self,
        group_id: &GroupId,
        creatore: &TacitusId,
        precedenti: &[CambioRuolo],
    ) -> bool {
        self.coerente_con_catena(creatore, precedenti)
            && self
                .modifica
                .firma_valida(group_id, &self.proprietario, &self.chiave_proprietario)
    }

    pub fn coerente_con_catena(&self, creatore: &TacitusId, precedenti: &[CambioRuolo]) -> bool {
        let m = &self.modifica;
        precedenti.len() < MASSIMI_CAMBI_RUOLO
            && m.revisione == precedenti.len() + 1
            && (1..=tacitus_protocol::MAX_SAFE_INTEGER).contains(&m.epoca_membro)
            && proprietario_gruppo(creatore, precedenti) == &self.proprietario
            && m.destinatario != self.proprietario
            && documento_creatore_atteso(
                &self.proprietario,
                &self.nickname_proprietario,
                &self.chiave_proprietario,
            )
            .is_ok()
            && documento_creatore_atteso(
                &m.destinatario,
                &self.nickname_destinatario,
                &self.chiave_destinatario,
            )
            .is_ok()
    }
}

pub fn proprietario_gruppo<'a>(creatore: &'a TacitusId, ruoli: &'a [CambioRuolo]) -> &'a TacitusId {
    ruoli
        .iter()
        .rev()
        .find(|r| r.modifica.azione == AzioneRuolo::Trasferisci)
        .map_or(creatore, |r| &r.modifica.destinatario)
}
