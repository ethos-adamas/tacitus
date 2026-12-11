use std::fmt;

use crate::{
    application::relay::EventoSessione,
    domain::{
        dispositivi::{CertificatoDispositivo, DeviceId, PasskeyIdentita, RevocaDispositivo},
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
    pub identity_nickname: String,
    pub nickname_updated_at: u64,
    pub public_key: Option<Vec<u8>>,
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
    pub creatore_identity_nickname: String,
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
    pub creatore_identity_nickname: Option<String>,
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

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PairingKeyBundlePersistito {
    pub tacitus_id: TacitusId,
    pub device_id: DeviceId,
    pub key_bundle: String,
    pub expires_at: i64,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct StatoPersistitoRelay {
    pub meta_identita: Vec<MetaIdentita>,
    pub blocchi: Vec<Blocco>,
    pub block_tombstones: Vec<(Blocco, i64)>,
    pub relazioni: Vec<RelazionePersistita>,
    pub richieste_contatto: Vec<RichiestaContattoPersistita>,
    pub gruppi: Vec<StanzaGruppoPersistita>,
    pub scioglimenti: Vec<ScioglimentoGruppoPersistito>,
    pub passkey: Vec<(TacitusId, PasskeyIdentita)>,
    pub dispositivi_collegati: Vec<(TacitusId, CertificatoDispositivo)>,
    pub revoche_dispositivi: Vec<(TacitusId, RevocaDispositivo)>,
    pub pairing_key_bundles: Vec<PairingKeyBundlePersistito>,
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

    fn salva_meta_identita_completa(
        &self,
        tacitus_id: &TacitusId,
        nickname: &str,
        identity_nickname: &str,
        public_key: &[u8],
        features: &[String],
        ora: i64,
    ) -> Result<(), ErroreArchivio> {
        let _ = (identity_nickname, public_key);
        self.salva_meta_identita(tacitus_id, nickname, features, ora)
    }

    fn aggiorna_nickname_identita(
        &self,
        _tacitus_id: &TacitusId,
        _nickname: &str,
        _updated_at: u64,
        _ora: i64,
    ) -> Result<(), ErroreArchivio> {
        Ok(())
    }

    fn leggi_meta_identita(
        &self,
        tacitus_id: &TacitusId,
    ) -> Result<Option<MetaIdentita>, ErroreArchivio>;

    fn sostituisci_blocchi(&self, da: &TacitusId, blocchi: &[Blocco])
    -> Result<(), ErroreArchivio>;

    fn unisci_blocchi(&self, da: &TacitusId, blocchi: &[Blocco]) -> Result<(), ErroreArchivio> {
        for blocco in blocchi {
            if &blocco.da == da {
                self.aggiungi_blocco(blocco)?;
            }
        }
        Ok(())
    }

    fn unisci_blocchi_attivi(
        &self,
        da: &TacitusId,
        blocchi: &[Blocco],
        _ora: i64,
    ) -> Result<(), ErroreArchivio> {
        self.unisci_blocchi(da, blocchi)
    }

    fn aggiungi_blocco(&self, blocco: &Blocco) -> Result<(), ErroreArchivio>;

    fn rimuovi_blocco(&self, blocco: &Blocco) -> Result<(), ErroreArchivio>;

    fn rimuovi_blocco_con_tombstone(
        &self,
        blocco: &Blocco,
        _ora: i64,
    ) -> Result<(), ErroreArchivio> {
        self.rimuovi_blocco(blocco)
    }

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

    fn aggiorna_chiave_pubblica_dispositivo(
        &self,
        _tacitus_id: &TacitusId,
        _device_id: &DeviceId,
        _device_public_key: &[u8],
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

    fn salva_pairing_key_bundle(
        &self,
        _tacitus_id: &TacitusId,
        _device_id: &DeviceId,
        _key_bundle: &str,
        _expires_at: i64,
    ) -> Result<(), ErroreArchivio> {
        Ok(())
    }

    fn consuma_pairing_key_bundle(
        &self,
        _tacitus_id: &TacitusId,
        _device_id: &DeviceId,
        _ora: i64,
    ) -> Result<Option<String>, ErroreArchivio> {
        Ok(None)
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

    fn salva_stanza_gruppo_completa(
        &self,
        group_id: &GroupId,
        nome: &NomeGruppo,
        creatore_id: &TacitusId,
        _creatore_identity_nickname: Option<&str>,
        ora: i64,
    ) -> Result<(), ErroreArchivio> {
        self.salva_stanza_gruppo(group_id, nome, creatore_id, ora)
    }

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

    fn accoda_offline_dispositivo(
        &self,
        destinatario: &TacitusId,
        _target_device_id: Option<&DeviceId>,
        evento: &EventoSessione,
        ora: i64,
    ) -> Result<EsitoAccodamentoOffline, ErroreArchivio> {
        self.accoda_offline(destinatario, evento, ora)
    }

    fn accoda_eventi_offline_batch(
        &self,
        destinatari: &[(TacitusId, Option<DeviceId>)],
        evento: &EventoSessione,
        ora: i64,
    ) -> Result<Vec<EsitoAccodamentoOffline>, ErroreArchivio> {
        let mut esiti = Vec::with_capacity(destinatari.len());
        for (destinatario, target_device_id) in destinatari {
            esiti.push(self.accoda_offline_dispositivo(
                destinatario,
                target_device_id.as_ref(),
                evento,
                ora,
            )?);
        }
        Ok(esiti)
    }

    fn drena_coda_offline(
        &self,
        destinatario: &TacitusId,
        ora: i64,
    ) -> Result<(Vec<VoceCodaOffline>, usize), ErroreArchivio>;

    fn drena_coda_offline_dispositivo(
        &self,
        destinatario: &TacitusId,
        _device_id: Option<&DeviceId>,
        ora: i64,
    ) -> Result<(Vec<VoceCodaOffline>, usize), ErroreArchivio> {
        self.drena_coda_offline(destinatario, ora)
    }

    fn drena_coda_gruppo(
        &self,
        destinatario: &TacitusId,
        group_id: &GroupId,
        ora: i64,
    ) -> Result<(Vec<VoceCodaOffline>, usize), ErroreArchivio>;

    fn drena_coda_gruppo_dispositivo(
        &self,
        destinatario: &TacitusId,
        _device_id: Option<&DeviceId>,
        group_id: &GroupId,
        ora: i64,
    ) -> Result<(Vec<VoceCodaOffline>, usize), ErroreArchivio> {
        self.drena_coda_gruppo(destinatario, group_id, ora)
    }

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
