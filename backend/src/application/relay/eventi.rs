use std::time::Duration;

use crate::domain::{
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
        tacitus_id: TacitusId,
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
        richiesta: RichiestaId,
        tacitus_id: TacitusId,
    },
    PresenzaCambiata {
        tacitus_id: TacitusId,
        presenza: Presenza,
    },
    PayloadInviato {
        richiesta: RichiestaId,
        tipo: TipoPayload,
        accodato: bool,
    },
    PayloadRicevuto {
        mittente: TacitusId,
        tipo: TipoPayload,
        corpo: CorpoCifrato,
    },
    StatoGruppo {
        richiesta: RichiestaId,
        group_id: GroupId,
        nome: NomeGruppo,
        creatore_id: TacitusId,
        membri: Vec<MembroStatoGruppo>,
        revoche: Vec<RevocaGruppo>,
    },
    MembroGruppoOnline {
        group_id: GroupId,
        membro: MembroGruppoOnline,
    },
    MembroGruppoOffline {
        group_id: GroupId,
        tacitus_id: TacitusId,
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
        creatore_nickname: String,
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
