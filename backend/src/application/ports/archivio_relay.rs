use std::fmt;

use crate::{
    application::relay::EventoSessione,
    domain::{
        dispositivi::{CertificatoDispositivo, DeviceId, PasskeyIdentita, RevocaDispositivo},
        gruppi::{CambioRuolo, GroupId, NomeGruppo, RevocaGruppo},
        identita::TacitusId,
        relazioni::Blocco,
    },
};

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ErroreArchivio {
    pub operazione: &'static str,
    pub dettaglio: String,
}

impl ErroreArchivio {
    pub fn new(operazione: &'static str, dettaglio: impl Into<String>) -> Self {
        Self {
            operazione,
            dettaglio: dettaglio.into(),
        }
    }
}

impl fmt::Display for ErroreArchivio {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            formatter,
            "errore archivio relay ({}): {}",
            self.operazione, self.dettaglio
        )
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
pub struct GruppoPersistito {
    pub group_id: GroupId,
    pub nome: NomeGruppo,
    pub creatore_id: TacitusId,
    pub creatore_identity_nickname: Option<String>,
    pub ruoli: Vec<CambioRuolo>,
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

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PairingPrekeyRecord {
    pub bundle_json: String,
    pub commitment_hex: String,
    pub expires_at: i64,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PushSubscriptionRecord {
    pub id: i64,
    pub tacitus_id: TacitusId,
    pub endpoint: String,
    pub p256dh: String,
    pub auth: String,
    pub updated_at: i64,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct StatoPersistitoRelay {
    pub meta_identita: Vec<MetaIdentita>,
    pub blocchi: Vec<Blocco>,
    pub block_tombstones: Vec<(Blocco, i64)>,
    pub relazioni: Vec<RelazionePersistita>,
    pub richieste_contatto: Vec<RichiestaContattoPersistita>,
    pub gruppi: Vec<GruppoPersistito>,
    pub scioglimenti: Vec<ScioglimentoGruppoPersistito>,
    pub passkey: Vec<(TacitusId, PasskeyIdentita)>,
    pub dispositivi_collegati: Vec<(TacitusId, CertificatoDispositivo)>,
    pub revoche_dispositivi: Vec<(TacitusId, RevocaDispositivo)>,
    pub pairing_key_bundles: Vec<PairingKeyBundlePersistito>,
}

#[derive(Clone, Copy, Debug)]
pub struct RegistrazioneIdentitaPersistenza<'a> {
    pub tacitus_id: &'a TacitusId,
    pub nickname: &'a str,
    pub identity_nickname: &'a str,
    pub public_key: &'a [u8],
    pub features: &'a [String],
    pub blocchi_attivi: &'a [Blocco],
    pub aggiorna_dispositivo: Option<&'a DeviceId>,
    pub declassa_relazioni_offline: bool,
    pub relazioni_da_rimuovere: &'a [TacitusId],
    pub ora: i64,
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

/// Port ristretto per i metadati pubblici delle Identità.
pub trait ArchivioIdentita: Send + Sync {
    fn salva_meta_identita_completa(
        &self,
        tacitus_id: &TacitusId,
        nickname: &str,
        identity_nickname: &str,
        public_key: &[u8],
        features: &[String],
        ora: i64,
    ) -> Result<(), ErroreArchivio>;

    fn aggiorna_nickname_identita(
        &self,
        tacitus_id: &TacitusId,
        nickname: &str,
        updated_at: u64,
        ora: i64,
    ) -> Result<(), ErroreArchivio>;

    fn leggi_meta_identita(
        &self,
        tacitus_id: &TacitusId,
    ) -> Result<Option<MetaIdentita>, ErroreArchivio>;
}

/// Port ristretto per Blocchi, tombstone di sblocco, Relazioni verificate e Richieste di contatto.
pub trait ArchivioRelazioni: Send + Sync {
    fn unisci_blocchi_attivi(
        &self,
        da: &TacitusId,
        blocchi: &[Blocco],
        ora: i64,
    ) -> Result<(), ErroreArchivio>;

    fn aggiungi_blocco(&self, blocco: &Blocco) -> Result<(), ErroreArchivio>;

    fn rimuovi_blocco_con_tombstone(&self, blocco: &Blocco, ora: i64)
    -> Result<(), ErroreArchivio>;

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
        mittente: &TacitusId,
        destinatario: &TacitusId,
        mittente_nickname: &str,
        ora: i64,
    ) -> Result<(), ErroreArchivio>;

    fn rimuovi_richiesta_contatto(
        &self,
        mittente: &TacitusId,
        destinatario: &TacitusId,
    ) -> Result<(), ErroreArchivio>;

    fn rimuovi_richieste_contatto_per_coppia(
        &self,
        prima: &TacitusId,
        seconda: &TacitusId,
    ) -> Result<(), ErroreArchivio>;
}

/// Port ristretto per i metadati verificati dei Gruppi (membri, inviti, revoche, scioglimenti).
pub trait ArchivioGruppi: Send + Sync {
    /// Nella stessa transazione annulla gli inviti dell'emittente decaduto.
    /// Restituisce i destinatari degli inviti rimossi prima della consegna offline.
    fn salva_cambio_ruolo(
        &self,
        _group_id: &GroupId,
        _cambio: &CambioRuolo,
    ) -> Result<Vec<TacitusId>, ErroreArchivio> {
        Err(ErroreArchivio::new(
            "salva_cambio_ruolo",
            "Archivio non compatibile",
        ))
    }

    fn salva_gruppo_completo(
        &self,
        group_id: &GroupId,
        nome: &NomeGruppo,
        creatore_id: &TacitusId,
        creatore_identity_nickname: Option<&str>,
        ora: i64,
    ) -> Result<(), ErroreArchivio>;

    fn salva_membro_gruppo(
        &self,
        group_id: &GroupId,
        membro: &MembroGruppoPersistito,
        ora: i64,
    ) -> Result<(), ErroreArchivio>;

    /// Nella stessa transazione annulla gli inviti dell'emittente decaduto.
    /// Restituisce i destinatari degli inviti rimossi prima della consegna offline.
    fn rimuovi_membro_gruppo(
        &self,
        group_id: &GroupId,
        tacitus_id: &TacitusId,
    ) -> Result<Vec<TacitusId>, ErroreArchivio>;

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

    fn rimuovi_gruppo(&self, group_id: &GroupId) -> Result<(), ErroreArchivio>;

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
}

/// Port ristretto per Dispositivi collegati, revoche, passkey e pairing key bundle.
pub trait ArchivioDispositivi: Send + Sync {
    fn salva_passkey(
        &self,
        tacitus_id: &TacitusId,
        passkey: &PasskeyIdentita,
        ora: i64,
    ) -> Result<(), ErroreArchivio>;

    fn salva_dispositivo_collegato(
        &self,
        tacitus_id: &TacitusId,
        certificato: &CertificatoDispositivo,
        ora: i64,
    ) -> Result<(), ErroreArchivio>;

    fn salva_dispositivo_con_pairing_bundle(
        &self,
        tacitus_id: &TacitusId,
        certificato: &CertificatoDispositivo,
        pairing_key_bundle: Option<(&str, i64)>,
        ora: i64,
    ) -> Result<(), ErroreArchivio>;

    fn aggiorna_chiave_pubblica_dispositivo(
        &self,
        tacitus_id: &TacitusId,
        device_id: &DeviceId,
        device_public_key: &[u8],
        ora: i64,
    ) -> Result<(), ErroreArchivio>;

    fn salva_revoca_dispositivo(
        &self,
        tacitus_id: &TacitusId,
        revoca: &RevocaDispositivo,
        ora: i64,
    ) -> Result<(), ErroreArchivio>;

    fn salva_pairing_key_bundle(
        &self,
        tacitus_id: &TacitusId,
        device_id: &DeviceId,
        key_bundle: &str,
        expires_at: i64,
    ) -> Result<(), ErroreArchivio>;

    fn consuma_pairing_key_bundle(
        &self,
        tacitus_id: &TacitusId,
        device_id: &DeviceId,
        ora: i64,
    ) -> Result<Option<String>, ErroreArchivio>;

    fn leggi_pairing_key_bundle(
        &self,
        tacitus_id: &TacitusId,
        device_id: &DeviceId,
        ora: i64,
    ) -> Result<Option<String>, ErroreArchivio>;

    fn elimina_pairing_key_bundle_se_corrisponde(
        &self,
        tacitus_id: &TacitusId,
        device_id: &DeviceId,
        key_bundle: &str,
    ) -> Result<(), ErroreArchivio>;

    fn salva_pairing_prekey(
        &self,
        tacitus_id: &TacitusId,
        device_id: &DeviceId,
        bundle_json: &str,
        commitment_hex: &str,
        ora: i64,
        expires_at: i64,
    ) -> Result<(), ErroreArchivio>;

    fn leggi_pairing_prekey(
        &self,
        tacitus_id: &TacitusId,
        device_id: &DeviceId,
        ora: i64,
    ) -> Result<Option<PairingPrekeyRecord>, ErroreArchivio>;

    fn elimina_pairing_prekey(
        &self,
        tacitus_id: &TacitusId,
        device_id: &DeviceId,
    ) -> Result<(), ErroreArchivio>;
}

/// Port ristretto per la coda cifrata temporanea offline.
pub trait CodaOffline: Send + Sync {
    fn accoda_offline_dispositivo(
        &self,
        destinatario: &TacitusId,
        target_device_id: Option<&DeviceId>,
        evento: &EventoSessione,
        ora: i64,
    ) -> Result<EsitoAccodamentoOffline, ErroreArchivio>;

    fn accoda_eventi_offline_batch(
        &self,
        destinatari: &[(TacitusId, Option<DeviceId>)],
        evento: &EventoSessione,
        ora: i64,
    ) -> Result<Vec<EsitoAccodamentoOffline>, ErroreArchivio>;

    fn drena_coda_offline_dispositivo(
        &self,
        destinatario: &TacitusId,
        device_id: Option<&DeviceId>,
        ora: i64,
    ) -> Result<(Vec<VoceCodaOffline>, usize), ErroreArchivio>;

    fn drena_coda_gruppo_dispositivo(
        &self,
        destinatario: &TacitusId,
        device_id: Option<&DeviceId>,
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
}

/// Port ristretto per le sottoscrizioni Web Push.
pub trait ArchivioPush: Send + Sync {
    fn salva_sottoscrizione_push(
        &self,
        tacitus_id: &TacitusId,
        endpoint: &str,
        p256dh: &str,
        auth: &str,
        ora: i64,
    ) -> Result<usize, ErroreArchivio>;

    fn rimuovi_sottoscrizione_push(
        &self,
        tacitus_id: &TacitusId,
        endpoint: &str,
    ) -> Result<(bool, usize), ErroreArchivio>;

    fn rimuovi_sottoscrizione_push_per_endpoint(
        &self,
        endpoint: &str,
    ) -> Result<(bool, usize), ErroreArchivio>;

    fn elenca_sottoscrizioni_push(
        &self,
        tacitus_id: &TacitusId,
    ) -> Result<Vec<PushSubscriptionRecord>, ErroreArchivio>;

    fn conta_iscrizioni_push(&self) -> Result<usize, ErroreArchivio>;
}

/// Port composito usato dal `Relay` per idratazione, manutenzione scadenze e accesso ai 6 aggregati.
pub trait ArchivioRelay:
    ArchivioIdentita
    + ArchivioRelazioni
    + ArchivioGruppi
    + ArchivioDispositivi
    + CodaOffline
    + ArchivioPush
    + Send
    + Sync
    + 'static
{
    fn carica_stato(&self, ora: i64) -> Result<(StatoPersistitoRelay, usize), ErroreArchivio>;

    fn pulisci_scadenze_dettagliato(
        &self,
        ora: i64,
    ) -> Result<(usize, Vec<(GroupId, TacitusId)>), ErroreArchivio>;

    fn conta_coda_offline(&self) -> Result<usize, ErroreArchivio>;

    fn persisti_registrazione_identita(
        &self,
        dati: &RegistrazioneIdentitaPersistenza<'_>,
    ) -> Result<(), ErroreArchivio>;
}
