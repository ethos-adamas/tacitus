use std::fmt;

use crate::{
    application::relay::EventoSessione,
    domain::{
        dispositivi::{CertificatoDispositivo, PasskeyIdentita, RevocaDispositivo},
        gruppi::{GroupId, NomeGruppo, RevocaGruppo},
        identita::TacitusId,
        relazioni::Blocco,
    },
};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ErroreArchivio;

impl fmt::Display for ErroreArchivio {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("errore archivio relay")
    }
}

impl std::error::Error for ErroreArchivio {}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MetaIdentita {
    pub tacitus_id: TacitusId,
    pub nickname: String,
    pub features: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RelazionePersistita {
    pub id_a: TacitusId,
    pub id_b: TacitusId,
    pub offline_capable: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MembroGruppoPersistito {
    pub tacitus_id: TacitusId,
    pub nickname: String,
    pub epoca: u64,
    pub firma: Vec<u8>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct InvitoGruppoPersistito {
    pub group_id: GroupId,
    pub nome: NomeGruppo,
    pub creatore_id: TacitusId,
    pub creatore_nickname: String,
    pub creatore_chiave_pubblica: Vec<u8>,
    pub destinatario: TacitusId,
    pub epoca: u64,
    pub firma: Vec<u8>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct StanzaGruppoPersistita {
    pub group_id: GroupId,
    pub nome: NomeGruppo,
    pub creatore_id: TacitusId,
    pub membri: Vec<MembroGruppoPersistito>,
    pub inviti: Vec<InvitoGruppoPersistito>,
    pub revoche: Vec<RevocaGruppo>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ScioglimentoGruppoPersistito {
    pub group_id: GroupId,
    pub creatore_id: TacitusId,
    pub firma: Vec<u8>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RichiestaContattoPersistita {
    pub mittente: TacitusId,
    pub destinatario: TacitusId,
    pub mittente_nickname: String,
    pub creato_il: i64,
    pub scade_il: i64,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct StatoPersistitoRelay {
    pub blocchi: Vec<Blocco>,
    pub relazioni: Vec<RelazionePersistita>,
    pub richieste_contatto: Vec<RichiestaContattoPersistita>,
    pub gruppi: Vec<StanzaGruppoPersistita>,
    pub scioglimenti: Vec<ScioglimentoGruppoPersistito>,
    pub passkey: Vec<(TacitusId, PasskeyIdentita)>,
    pub dispositivi_collegati: Vec<(TacitusId, CertificatoDispositivo)>,
    pub revoche_dispositivi: Vec<(TacitusId, RevocaDispositivo)>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct VoceCodaOffline {
    pub id: i64,
    pub evento: EventoSessione,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum EsitoAccodamentoOffline {
    Accodato { id: i64, scaduti_rimossi: usize },
    CodaPiena { scaduti_rimossi: usize },
    PayloadTroppoGrande,
}

pub trait ArchivioRelay: Send + Sync + 'static {
    fn carica_stato(&self, ora: i64) -> Result<(StatoPersistitoRelay, usize), ErroreArchivio>;

    fn salva_meta_identita(
        &self,
        tacitus_id: &TacitusId,
        nickname: &str,
        features: &[String],
        ora: i64,
    ) -> Result<(), ErroreArchivio>;

    fn leggi_meta_identita(
        &self,
        tacitus_id: &TacitusId,
    ) -> Result<Option<MetaIdentita>, ErroreArchivio>;

    fn sostituisci_blocchi(&self, da: &TacitusId, blocchi: &[Blocco])
    -> Result<(), ErroreArchivio>;

    fn aggiungi_blocco(&self, blocco: &Blocco) -> Result<(), ErroreArchivio>;

    fn rimuovi_blocco(&self, blocco: &Blocco) -> Result<(), ErroreArchivio>;

    fn salva_relazione(
        &self,
        prima: &TacitusId,
        seconda: &TacitusId,
        offline_capable: bool,
        ora: i64,
    ) -> Result<(), ErroreArchivio>;

    fn declassa_relazioni_offline(
        &self,
        identita: &TacitusId,
        ora: i64,
    ) -> Result<(), ErroreArchivio>;

    fn rimuovi_relazione(
        &self,
        prima: &TacitusId,
        seconda: &TacitusId,
    ) -> Result<(), ErroreArchivio>;

    fn salva_richiesta_contatto(
        &self,
        _mittente: &TacitusId,
        _destinatario: &TacitusId,
        _mittente_nickname: &str,
        _ora: i64,
    ) -> Result<(), ErroreArchivio> {
        Ok(())
    }

    fn rimuovi_richiesta_contatto(
        &self,
        _mittente: &TacitusId,
        _destinatario: &TacitusId,
    ) -> Result<(), ErroreArchivio> {
        Ok(())
    }

    fn salva_passkey(
        &self,
        _tacitus_id: &TacitusId,
        _passkey: &PasskeyIdentita,
        _ora: i64,
    ) -> Result<(), ErroreArchivio> {
        Ok(())
    }

    fn salva_dispositivo_collegato(
        &self,
        _tacitus_id: &TacitusId,
        _certificato: &CertificatoDispositivo,
        _ora: i64,
    ) -> Result<(), ErroreArchivio> {
        Ok(())
    }

    fn salva_revoca_dispositivo(
        &self,
        _tacitus_id: &TacitusId,
        _revoca: &RevocaDispositivo,
        _ora: i64,
    ) -> Result<(), ErroreArchivio> {
        Ok(())
    }

    fn rimuovi_richieste_contatto_per_coppia(
        &self,
        _prima: &TacitusId,
        _seconda: &TacitusId,
    ) -> Result<(), ErroreArchivio> {
        Ok(())
    }

    fn salva_stanza_gruppo(
        &self,
        group_id: &GroupId,
        nome: &NomeGruppo,
        creatore_id: &TacitusId,
        ora: i64,
    ) -> Result<(), ErroreArchivio>;

    fn salva_membro_gruppo(
        &self,
        group_id: &GroupId,
        membro: &MembroGruppoPersistito,
        ora: i64,
    ) -> Result<(), ErroreArchivio>;

    fn rimuovi_membro_gruppo(
        &self,
        group_id: &GroupId,
        tacitus_id: &TacitusId,
    ) -> Result<(), ErroreArchivio>;

    fn salva_invito_gruppo(
        &self,
        invito: &InvitoGruppoPersistito,
        ora: i64,
    ) -> Result<(), ErroreArchivio>;

    fn rimuovi_invito_gruppo(
        &self,
        group_id: &GroupId,
        destinatario: &TacitusId,
    ) -> Result<(), ErroreArchivio>;

    fn salva_revoca_gruppo(
        &self,
        group_id: &GroupId,
        revoca: &RevocaGruppo,
        ora: i64,
    ) -> Result<(), ErroreArchivio>;

    fn rimuovi_stanza_gruppo(&self, group_id: &GroupId) -> Result<(), ErroreArchivio>;

    fn salva_scioglimento_gruppo(
        &self,
        group_id: &GroupId,
        creatore_id: &TacitusId,
        firma: &[u8],
        ora: i64,
    ) -> Result<(), ErroreArchivio>;

    fn rimuovi_scioglimento_gruppo(
        &self,
        group_id: &GroupId,
        creatore_id: &TacitusId,
    ) -> Result<(), ErroreArchivio>;

    fn accoda_offline(
        &self,
        destinatario: &TacitusId,
        evento: &EventoSessione,
        ora: i64,
    ) -> Result<EsitoAccodamentoOffline, ErroreArchivio>;

    fn drena_coda_offline(
        &self,
        destinatario: &TacitusId,
        ora: i64,
    ) -> Result<(Vec<VoceCodaOffline>, usize), ErroreArchivio>;

    fn drena_coda_gruppo(
        &self,
        destinatario: &TacitusId,
        group_id: &GroupId,
        ora: i64,
    ) -> Result<(Vec<VoceCodaOffline>, usize), ErroreArchivio>;

    fn conferma_consegne_coda(&self, ids: &[i64]) -> Result<usize, ErroreArchivio>;

    fn rimuovi_coda_per_blocco(
        &self,
        prima: &TacitusId,
        seconda: &TacitusId,
    ) -> Result<usize, ErroreArchivio>;

    fn rimuovi_coda_destinatario(&self, destinatario: &TacitusId) -> Result<usize, ErroreArchivio>;

    fn rimuovi_invito_accodato(
        &self,
        destinatario: &TacitusId,
        group_id: &GroupId,
    ) -> Result<usize, ErroreArchivio>;

    fn pulisci_scadenze(
        &self,
        ora: i64,
    ) -> Result<(usize, Vec<(GroupId, TacitusId)>), ErroreArchivio>;

    fn conteggio_coda_offline(&self) -> Result<usize, ErroreArchivio>;
}
