use tacitus_protocol::{
    HYBRID_SIGNATURE_LEN, IdentityDocument, parse_tacitus_id, verify_reconnect_receipt,
};

use crate::domain::identita::TacitusId;

pub const MASSIMO_BLOCCHI_PER_IDENTITA: usize = 1_024;
pub const MASSIMO_INTENTI_RICONNESSIONE: usize = 64;
pub const MAX_RECONNECT_RECEIPTS_PER_FRAME: usize = 8;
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

#[derive(Clone, Debug)]
pub struct RicevutaRiconnessione {
    firmatario: TacitusId,
    nickname: String,
    chiave_pubblica: Vec<u8>,
    firma: Vec<u8>,
    preverifica: Option<(TacitusId, bool)>,
}

impl PartialEq for RicevutaRiconnessione {
    fn eq(&self, other: &Self) -> bool {
        self.firmatario == other.firmatario
            && self.nickname == other.nickname
            && self.chiave_pubblica == other.chiave_pubblica
            && self.firma == other.firma
    }
}

impl Eq for RicevutaRiconnessione {}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct RicevutaNonValida;

impl RicevutaRiconnessione {
    /// Constructs and validates the signer identity document fields for a suite `0x05` reconnect receipt.
    pub fn new(
        firmatario: TacitusId,
        nickname: &str,
        chiave_pubblica: Vec<u8>,
        firma: Vec<u8>,
    ) -> Result<Self, RicevutaNonValida> {
        if firma.len() != HYBRID_SIGNATURE_LEN {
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
            preverifica: None,
        })
    }

    pub fn firmatario(&self) -> &TacitusId {
        &self.firmatario
    }

    /// Pre-verifies the hybrid reconnect signature off the actor thread and caches the outcome.
    pub fn preverifica_beneficiario(&mut self, beneficiario: &TacitusId) -> bool {
        let esito = self.verifica_beneficiario_crittografico(beneficiario);
        self.preverifica = Some((beneficiario.clone(), esito));
        esito
    }

    /// Verifies the suite `0x05` hybrid reconnect signature for the given beneficiary identity.
    pub fn verifica_beneficiario(&self, beneficiario: &TacitusId) -> bool {
        if let Some((ref atteso, esito)) = self.preverifica
            && atteso == beneficiario
        {
            return esito;
        }
        self.verifica_beneficiario_crittografico(beneficiario)
    }

    fn verifica_beneficiario_crittografico(&self, beneficiario: &TacitusId) -> bool {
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
