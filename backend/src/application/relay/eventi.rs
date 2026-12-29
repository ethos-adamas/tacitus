use std::time::Duration;

use crate::domain::{
    chiamate::{CallId, MotivoFineChiamata, PartecipanteChiamataGruppo, TipoSegnaleChiamataGruppo},
    dispositivi::{
        DeviceId, PasskeyIdentita, RevocaDispositivo, StatoDispositivoOnline, TipoSyncDispositivo,
    },
    gruppi::{
        GroupId, MembroGruppoOnline, MembroStatoGruppo, NomeGruppo, RevocaGruppo,
        TipoPayloadPairwiseGruppo,
    },
    identita::TacitusId,
    relay::{CorpoCifrato, RichiestaId, TipoPayload},
    sessioni::{Presenza, SessionId},
};

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum EventoSessione {
    AutenticazioneCompletata {
        nickname: String,
        identity_nickname: Option<String>,
        nickname_updated_at: Option<u64>,
        tacitus_id: TacitusId,
        device_id: DeviceId,
        key_bundle: Option<String>,
        blocked_ids: Vec<TacitusId>,
    },
    CodaOfflineDrenata,
    IntentoConfermato {
        richiesta: Option<RichiestaId>,
        tacitus_id: TacitusId,
    },
    RichiestaContattoInviata {
        richiesta: Option<RichiestaId>,
        tacitus_id: TacitusId,
    },
    RichiestaContattoRicevuta {
        tacitus_id: TacitusId,
        nickname: String,
        creato_il: i64,
    },
    RichiestaContattoRimossa {
        richiesta: Option<RichiestaId>,
        tacitus_id: TacitusId,
    },
    RelazioneStabilita {
        tacitus_id: TacitusId,
        nickname: String,
        presenza: Presenza,
        peer_features: Vec<String>,
        devices: Vec<DeviceId>,
    },
    RiconnessioneSincronizzata {
        richiesta: RichiestaId,
    },
    RelazioneTerminata {
        tacitus_id: TacitusId,
    },
    RelazioneRimossa {
        richiesta: RichiestaId,
        tacitus_id: TacitusId,
    },
    BloccoConfermato {
        richiesta: RichiestaId,
        tacitus_id: TacitusId,
    },
    SbloccoConfermato {
        richiesta: Option<RichiestaId>,
        tacitus_id: TacitusId,
    },
    PresenzaCambiata {
        tacitus_id: TacitusId,
        presenza: Presenza,
        devices: Vec<DeviceId>,
    },
    PayloadInviato {
        richiesta: RichiestaId,
        tipo: TipoPayload,
        accodato: bool,
    },
    PayloadRicevuto {
        mittente: TacitusId,
        mittente_device_id: Option<DeviceId>,
        tipo: TipoPayload,
        corpo: CorpoCifrato,
    },
    RuoliGruppoAggiornati {
        richiesta: Option<RichiestaId>,
        group_id: GroupId,
        cambi: Vec<crate::domain::gruppi::CambioRuolo>,
    },
    StatoGruppo {
        richiesta: RichiestaId,
        group_id: GroupId,
        nome: NomeGruppo,
        creatore_id: TacitusId,
        membri: Vec<MembroStatoGruppo>,
        revoche: Vec<RevocaGruppo>,
        revisione_ruoli: usize,
        totale_revoche: Option<usize>,
    },
    RevocheGruppoSincronizzate {
        richiesta: RichiestaId,
        group_id: GroupId,
        offset: usize,
        totale: usize,
        has_more: bool,
        revoche: Vec<RevocaGruppo>,
    },
    MembroGruppoOnline {
        group_id: GroupId,
        membro: MembroGruppoOnline,
        device_id: Option<DeviceId>,
        device_ids: Vec<DeviceId>,
    },
    MembroGruppoOffline {
        group_id: GroupId,
        tacitus_id: TacitusId,
        device_id: Option<DeviceId>,
        online: bool,
        device_ids: Vec<DeviceId>,
    },
    MembroGruppoUscito {
        group_id: GroupId,
        tacitus_id: TacitusId,
    },
    MembroGruppoRimosso {
        richiesta: Option<RichiestaId>,
        group_id: GroupId,
        revoca: RevocaGruppo,
    },
    GruppoSciolto {
        group_id: GroupId,
        firma: Vec<u8>,
    },
    InvitoGruppoRicevuto {
        group_id: GroupId,
        nome: NomeGruppo,
        creatore_id: TacitusId,
        fondatore_id: Option<TacitusId>,
        creatore_nickname: String,
        creatore_identity_nickname: Option<String>,
        creatore_chiave_pubblica: Vec<u8>,
        epoca: u64,
        firma: Vec<u8>,
    },
    InvitoGruppoInviato {
        richiesta: RichiestaId,
        group_id: GroupId,
        destinatario: TacitusId,
    },
    InvitoGruppoAnnullato {
        richiesta: Option<RichiestaId>,
        group_id: GroupId,
        destinatario: TacitusId,
    },
    InvitoGruppoAccettato {
        group_id: GroupId,
        destinatario: TacitusId,
        epoca: u64,
    },
    InvitoGruppoRifiutato {
        richiesta: Option<RichiestaId>,
        group_id: GroupId,
        destinatario: TacitusId,
    },
    PayloadPairwiseGruppoInviato {
        richiesta: RichiestaId,
        group_id: GroupId,
        destinatario: TacitusId,
        tipo: TipoPayloadPairwiseGruppo,
    },
    PayloadPairwiseGruppoRicevuto {
        group_id: GroupId,
        mittente: TacitusId,
        mittente_device_id: Option<DeviceId>,
        tipo: TipoPayloadPairwiseGruppo,
        corpo: CorpoCifrato,
    },
    MessaggioGruppoInviato {
        richiesta: RichiestaId,
        group_id: GroupId,
        accodati: u32,
    },
    MessaggioGruppoRicevuto {
        group_id: GroupId,
        mittente: TacitusId,
        mittente_device_id: Option<DeviceId>,
        corpo: CorpoCifrato,
    },
    GruppoAbbandonato {
        richiesta: RichiestaId,
        group_id: GroupId,
    },
    GruppoEliminato {
        richiesta: RichiestaId,
        group_id: GroupId,
    },
    PasskeyRegistrata {
        richiesta: Option<RichiestaId>,
        passkey: PasskeyIdentita,
    },
    DispositivoAutorizzato {
        richiesta: Option<RichiestaId>,
        dispositivo: StatoDispositivoOnline,
    },
    DispositivoRevocato {
        richiesta: Option<RichiestaId>,
        revoca: RevocaDispositivo,
    },
    StatoDispositivi {
        richiesta: RichiestaId,
        dispositivi: Vec<StatoDispositivoOnline>,
        passkey: Option<PasskeyIdentita>,
        revoche: Vec<RevocaDispositivo>,
    },
    PresenzaDispositivoCambiata {
        device_id: DeviceId,
        label: String,
        online: bool,
    },
    SyncDispositivoInviato {
        richiesta: RichiestaId,
        consegnati: u32,
    },
    SyncDispositivoRicevuto {
        mittente_device_id: DeviceId,
        tipo: TipoSyncDispositivo,
        corpo: CorpoCifrato,
    },
    NicknameIdentitaAggiornato {
        richiesta: Option<RichiestaId>,
        nickname: String,
        updated_at: u64,
    },
    NicknameContattoAggiornato {
        tacitus_id: TacitusId,
        nickname: String,
        updated_at: u64,
    },
    NicknameMembroGruppoAggiornato {
        group_id: GroupId,
        tacitus_id: TacitusId,
        nickname: String,
        updated_at: u64,
    },
    ChiamataInviata {
        richiesta: RichiestaId,
        destinatario: TacitusId,
        call_id: CallId,
    },
    ChiamataInvitata {
        mittente: TacitusId,
        mittente_device_id: Option<DeviceId>,
        call_id: CallId,
        video: bool,
        corpo: CorpoCifrato,
    },
    ChiamataAccettata {
        mittente: TacitusId,
        mittente_device_id: Option<DeviceId>,
        call_id: CallId,
        video: bool,
        corpo: CorpoCifrato,
    },
    IceChiamataRicevuto {
        mittente: TacitusId,
        mittente_device_id: Option<DeviceId>,
        call_id: CallId,
        corpo: CorpoCifrato,
    },
    ChiamataTerminata {
        mittente: TacitusId,
        mittente_device_id: Option<DeviceId>,
        call_id: CallId,
        motivo: MotivoFineChiamata,
    },
    StatoMediaChiamataRicevuto {
        mittente: TacitusId,
        mittente_device_id: Option<DeviceId>,
        call_id: CallId,
        corpo: CorpoCifrato,
    },
    StatoChiamataGruppo {
        richiesta: Option<RichiestaId>,
        group_id: GroupId,
        partecipanti: Vec<PartecipanteChiamataGruppo>,
    },
    PartecipanteChiamataGruppoEntrato {
        group_id: GroupId,
        tacitus_id: TacitusId,
        device_id: Option<DeviceId>,
        video: bool,
    },
    PartecipanteChiamataGruppoUscito {
        group_id: GroupId,
        tacitus_id: TacitusId,
        device_id: Option<DeviceId>,
    },
    SegnaleChiamataGruppoRicevuto {
        group_id: GroupId,
        mittente: TacitusId,
        mittente_device_id: Option<DeviceId>,
        tipo: TipoSegnaleChiamataGruppo,
        corpo: CorpoCifrato,
    },
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct EventoSessioneAccodabile {
    pub queue_id: Option<i64>,
    pub evento: EventoSessione,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum MotivoChiusura {
    SessioneSostituita,
    DispositivoRevocato,
    SessioneLenta,
    RiavvioServizio,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum EventoRelay {
    Consegna {
        sessione: SessionId,
        evento: EventoSessione,
    },
    ConsegnaAccodata {
        sessione: SessionId,
        queue_id: i64,
        evento: EventoSessione,
    },
    ElementoAccodatoOffline {
        destinatario: TacitusId,
    },
    Instradamento {
        mittente: SessionId,
        destinatario: SessionId,
        ricevuto: EventoSessione,
        conferma: EventoSessione,
    },
    InstradamentoMultiplo {
        mittente: SessionId,
        destinatari: Vec<SessionId>,
        ricevuto: EventoSessione,
        conferma: EventoSessione,
    },
    PianificaScadenza {
        identita: TacitusId,
        sessione: SessionId,
        dopo: Duration,
    },
    ChiudiSessione {
        sessione: SessionId,
        motivo: MotivoChiusura,
    },
}
