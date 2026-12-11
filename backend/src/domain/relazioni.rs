use tacitus_protocol::{IdentityDocument, parse_tacitus_id, verify_reconnect_receipt};

use crate::domain::identita::TacitusId;

pub const MASSIMO_BLOCCHI_PER_IDENTITA: usize = 1_024;
pub const MASSIMO_INTENTI_RICONNESSIONE: usize = 64;
pub const MASSIME_RICHIESTE_CONTATTO_USCENTI: usize = 5;
pub const MASSIME_RICHIESTE_CONTATTO_ENTRANTI: usize = 10;
pub const MASSIME_RICHIESTE_CONTATTO_PER_FINESTRA: usize = 10;
pub const FINESTRA_RATE_LIMIT_RICHIESTE_SECS: i64 = 600;
pub const CONTACT_REQUEST_TTL_SECS: i64 = 604_800;
pub const BLOCK_TOMBSTONE_TTL_SECS: i64 = 30 * 24 * 60 * 60;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RispostaRichiestaContatto {
    Accetta,
    Rifiuta,
    Blocca,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RicevutaRiconnessione {
    firmatario: TacitusId,
    nickname: String,
    chiave_pubblica: Vec<u8>,
    firma: Vec<u8>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct RicevutaNonValida;

impl RicevutaRiconnessione {
    /// Constructs and validates the signer identity document fields for a reconnect receipt.
    pub fn new(
        firmatario: TacitusId,
        nickname: &str,
        chiave_pubblica: Vec<u8>,
        firma: Vec<u8>,
    ) -> Result<Self, RicevutaNonValida> {
        if firma.len() != 64 {
            return Err(RicevutaNonValida);
        }
        let documento = IdentityDocument::new(nickname, chiave_pubblica.clone())
            .map_err(|_| RicevutaNonValida)?;
        if TacitusId::from_bytes(*documento.id()) != firmatario {
            return Err(RicevutaNonValida);
        }
        Ok(Self {
            firmatario,
            nickname: documento.nickname().to_owned(),
            chiave_pubblica,
            firma,
        })
    }

    pub fn firmatario(&self) -> &TacitusId {
        &self.firmatario
    }

    /// Verifies the ECDSA P-256 reconnect signature for the given beneficiary identity.
    pub fn verifica_beneficiario(&self, beneficiario: &TacitusId) -> bool {
        let Ok(beneficiario_bytes) = parse_tacitus_id(beneficiario.as_str()) else {
            return false;
        };
        let Ok(documento) = IdentityDocument::new(&self.nickname, self.chiave_pubblica.clone())
        else {
            return false;
        };
        verify_reconnect_receipt(&beneficiario_bytes, &documento, &self.firma).is_ok()
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub struct IntentoDiContatto {
    pub da: TacitusId,
    pub verso: TacitusId,
}

impl IntentoDiContatto {
    pub fn new(da: TacitusId, verso: TacitusId) -> Self {
        Self { da, verso }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub struct Relazione(TacitusId, TacitusId);

impl Relazione {
    pub fn new(prima: TacitusId, seconda: TacitusId) -> Self {
        if prima <= seconda {
            Self(prima, seconda)
        } else {
            Self(seconda, prima)
        }
    }

    pub fn contiene(&self, identita: &TacitusId) -> bool {
        &self.0 == identita || &self.1 == identita
    }

    pub fn altra(&self, identita: &TacitusId) -> Option<&TacitusId> {
        if &self.0 == identita {
            Some(&self.1)
        } else if &self.1 == identita {
            Some(&self.0)
        } else {
            None
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub struct Blocco {
    pub da: TacitusId,
    pub verso: TacitusId,
}

impl Blocco {
    pub fn new(da: TacitusId, verso: TacitusId) -> Self {
        Self { da, verso }
    }
}
