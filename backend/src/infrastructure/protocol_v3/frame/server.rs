use std::{str::FromStr, sync::Arc};

use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use serde::{Deserialize, Deserializer, Serialize, de};

use crate::application::{ports::coordinatore_relay::ErroreCoordinatore, relay::EventoSessione};
use crate::domain::{
    chiamate::{MotivoFineChiamata, TipoSegnaleChiamataGruppo},
    dispositivi::{DeviceId, TipoSyncDispositivo},
    gruppi::{GroupId, NomeGruppo, RevocaGruppo, TipoPayloadPairwiseGruppo},
    identita::TacitusId,
    relay::{CorpoCifrato, TipoPayload},
};
use crate::infrastructure::protocol_v3::codici_errore::CodiceErrore;

use super::VERSIONE_PROTOCOLLO;

pub const TIPI_FRAME_SERVER_WIRE: &[&str] = &[
    "auth.challenge",
    "auth.ready",
    "queue.drained",
    "contact.pending",
    "contact.request.sent",
    "contact.request.received",
    "contact.request.removed",
    "contact.matched",
    "contact.reconnect.synced",
    "contact.state",
    "contact.removed",
    "contact.blocked",
    "contact.unblocked",
    "presence.changed",
    "handshake.sent",
    "handshake.received",
    "message.sent",
    "message.received",
    "group.state",
    "group.member.online",
    "group.member.offline",
    "group.member.left",
    "group.member.removed",
    "group.dissolved",
    "group.invite.received",
    "group.invite.sent",
    "group.invite.cancelled",
    "group.invite.accepted",
    "group.invite.declined",
    "group.pairwise.sent",
    "group.pairwise.received",
    "group.message.sent",
    "group.message.received",
    "group.left",
    "group.deleted",
    "push.subscribed",
    "push.unsubscribed",
    "device.passkey.registered",
    "device.authorized",
    "device.revoked",
    "device.list.state",
    "device.presence",
    "device.sync.sent",
    "device.sync.received",
    "identity.nickname.updated",
    "contact.nickname.updated",
    "group.member.nickname.updated",
    "call.sent",
    "call.invited",
    "call.accepted",
    "call.ice",
    "call.ended",
    "call.media_state",
    "group.call.state",
    "group.call.participant_joined",
    "group.call.participant_left",
    "group.call.signal",
    "error",
];

fn serialize_arc_str<S: serde::Serializer>(
    value: &Arc<str>,
    serializer: S,
) -> Result<S::Ok, S::Error> {
    serializer.serialize_str(value)
}

fn deserialize_arc_str<'de, D: Deserializer<'de>>(deserializer: D) -> Result<Arc<str>, D::Error> {
    let raw = String::deserialize(deserializer)?;
    Ok(Arc::from(raw))
}

type StrStatica = &'static str;

fn deserialize_pairwise_kind<'de, D: Deserializer<'de>>(
    deserializer: D,
) -> Result<StrStatica, D::Error> {
    let raw = String::deserialize(deserializer)?;
    match raw.as_str() {
        "handshake" => Ok("handshake"),
        "sender_key" => Ok("sender_key"),
        _ => Err(de::Error::custom("tipo pairwise sconosciuto")),
    }
}

fn deserialize_sync_kind<'de, D: Deserializer<'de>>(
    deserializer: D,
) -> Result<&'static str, D::Error> {
    let raw = String::deserialize(deserializer)?;
    TipoSyncDispositivo::parse(&raw)
        .map(|tipo| tipo.as_str())
        .ok_or_else(|| de::Error::custom("tipo sync dispositivo sconosciuto"))
}

fn deserialize_error_code<'de, D: Deserializer<'de>>(
    deserializer: D,
) -> Result<&'static str, D::Error> {
    let raw = String::deserialize(deserializer)?;
    CodiceErrore::TUTTI
        .iter()
        .find_map(|(_, code)| (*code == raw).then_some(*code))
        .ok_or_else(|| de::Error::custom("codice errore sconosciuto"))
}

fn deserialize_call_end_reason<'de, D: Deserializer<'de>>(
    deserializer: D,
) -> Result<&'static str, D::Error> {
    let raw = String::deserialize(deserializer)?;
    MotivoFineChiamata::parse_server(&raw)
        .map(MotivoFineChiamata::as_str)
        .ok_or_else(|| de::Error::custom("motivo fine chiamata sconosciuto"))
}

fn deserialize_group_call_signal_kind<'de, D: Deserializer<'de>>(
    deserializer: D,
) -> Result<&'static str, D::Error> {
    let raw = String::deserialize(deserializer)?;
    TipoSegnaleChiamataGruppo::parse(&raw)
        .map(TipoSegnaleChiamataGruppo::as_str)
        .ok_or_else(|| de::Error::custom("tipo segnale chiamata gruppo sconosciuto"))
}

fn option_vec_is_empty<T>(value: &Option<Vec<T>>) -> bool {
    value.as_ref().is_none_or(Vec::is_empty)
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct IceServerConfigWire {
    pub urls: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub username: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub credential: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct PartecipanteChiamataGruppoWire {
    pub tacitus_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub device_id: Option<String>,
    pub video: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct MembroGruppoWire {
    pub tacitus_id: String,
    pub nickname: String,
    pub member_epoch: u64,
    pub online: bool,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub device_ids: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct RevocaGruppoWire {
    pub target_id: String,
    pub epoch: u64,
    pub revocation_signature: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct PasskeyIdentitaWire {
    pub credential_id: String,
    pub public_key: String,
    pub rp_id: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct DispositivoWire {
    pub device_id: String,
    pub label: String,
    pub device_public_key: String,
    pub epoch: u64,
    pub online: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct RevocaDispositivoWire {
    pub target_device_id: String,
    pub epoch: u64,
    pub auth_kind: String,
    pub signature: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type")]
pub enum FrameServer {
    #[serde(rename = "auth.challenge")]
    SfidaAutenticazione { v: u8, nonce: String },
    #[serde(rename = "auth.ready")]
    AutenticazioneCompletata {
        v: u8,
        nickname: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        identity_nickname: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        nickname_updated_at: Option<u64>,
        tacitus_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        device_id: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        key_bundle: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        vapid_public_key: Option<String>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        blocked_ids: Vec<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        media_token: Option<String>,
        #[serde(default, skip_serializing_if = "option_vec_is_empty")]
        ice_servers: Option<Vec<IceServerConfigWire>>,
    },
    #[serde(rename = "queue.drained")]
    CodaOfflineDrenata { v: u8 },
    #[serde(rename = "contact.pending")]
    IntentoConfermato {
        v: u8,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        request_id: Option<String>,
        tacitus_id: String,
    },
    #[serde(rename = "contact.request.sent")]
    RichiestaContattoInviata {
        v: u8,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        request_id: Option<String>,
        tacitus_id: String,
    },
    #[serde(rename = "contact.request.received")]
    RichiestaContattoRicevuta {
        v: u8,
        tacitus_id: String,
        nickname: String,
        created_at: i64,
    },
    #[serde(rename = "contact.request.removed")]
    RichiestaContattoRimossa {
        v: u8,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        request_id: Option<String>,
        tacitus_id: String,
    },
    #[serde(rename = "contact.matched")]
    ContattoAssociato {
        v: u8,
        tacitus_id: String,
        nickname: String,
        online: bool,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        peer_features: Vec<String>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        devices: Vec<String>,
    },
    #[serde(rename = "contact.reconnect.synced")]
    RiconnessioneSincronizzata { v: u8, request_id: String },
    #[serde(rename = "contact.state")]
    RelazioneCambiata {
        v: u8,
        tacitus_id: String,
        active: bool,
    },
    #[serde(rename = "contact.removed")]
    ContattoRimosso {
        v: u8,
        request_id: String,
        tacitus_id: String,
    },
    #[serde(rename = "contact.blocked")]
    BloccoConfermato {
        v: u8,
        request_id: String,
        tacitus_id: String,
    },
    #[serde(rename = "contact.unblocked")]
    SbloccoConfermato {
        v: u8,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        request_id: Option<String>,
        tacitus_id: String,
    },
    #[serde(rename = "presence.changed")]
    PresenzaCambiata {
        v: u8,
        tacitus_id: String,
        online: bool,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        devices: Vec<String>,
    },
    #[serde(rename = "handshake.sent")]
    HandshakeInviato { v: u8, request_id: String },
    #[serde(rename = "handshake.received")]
    HandshakeRicevuto {
        v: u8,
        from_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        from_device_id: Option<String>,
        #[serde(
            serialize_with = "serialize_arc_str",
            deserialize_with = "deserialize_arc_str"
        )]
        body: Arc<str>,
    },
    #[serde(rename = "message.sent")]
    MessaggioInviato {
        v: u8,
        request_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        queued: Option<bool>,
    },
    #[serde(rename = "message.received")]
    MessaggioRicevuto {
        v: u8,
        from_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        from_device_id: Option<String>,
        #[serde(
            serialize_with = "serialize_arc_str",
            deserialize_with = "deserialize_arc_str"
        )]
        body: Arc<str>,
    },
    #[serde(rename = "group.state")]
    StatoGruppo {
        v: u8,
        request_id: String,
        group_id: String,
        group_name: String,
        creator_id: String,
        members: Vec<MembroGruppoWire>,
        revocations: Vec<RevocaGruppoWire>,
    },
    #[serde(rename = "group.member.online")]
    MembroGruppoOnline {
        v: u8,
        group_id: String,
        tacitus_id: String,
        nickname: String,
        member_epoch: u64,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        device_id: Option<String>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        device_ids: Vec<String>,
    },
    #[serde(rename = "group.member.offline")]
    MembroGruppoOffline {
        v: u8,
        group_id: String,
        tacitus_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        device_id: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        online: Option<bool>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        device_ids: Vec<String>,
    },
    #[serde(rename = "group.member.left")]
    MembroGruppoUscito {
        v: u8,
        group_id: String,
        tacitus_id: String,
    },
    #[serde(rename = "group.member.removed")]
    MembroGruppoRimosso {
        v: u8,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        request_id: Option<String>,
        group_id: String,
        target_id: String,
        epoch: u64,
        revocation_signature: String,
    },
    #[serde(rename = "group.dissolved")]
    GruppoSciolto {
        v: u8,
        group_id: String,
        dissolution_signature: String,
    },
    #[serde(rename = "group.invite.received")]
    InvitoGruppoRicevuto {
        v: u8,
        group_id: String,
        group_name: String,
        creator_id: String,
        creator_nickname: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        creator_identity_nickname: Option<String>,
        creator_public_key: String,
        member_epoch: u64,
        member_signature: String,
    },
    #[serde(rename = "group.invite.sent")]
    InvitoGruppoInviato {
        v: u8,
        request_id: String,
        group_id: String,
        target_id: String,
    },
    #[serde(rename = "group.invite.cancelled")]
    InvitoGruppoAnnullato {
        v: u8,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        request_id: Option<String>,
        group_id: String,
        target_id: String,
    },
    #[serde(rename = "group.invite.accepted")]
    InvitoGruppoAccettato {
        v: u8,
        group_id: String,
        target_id: String,
        member_epoch: u64,
    },
    #[serde(rename = "group.invite.declined")]
    InvitoGruppoRifiutato {
        v: u8,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        request_id: Option<String>,
        group_id: String,
        target_id: String,
    },
    #[serde(rename = "group.pairwise.sent")]
    PayloadPairwiseGruppoInviato {
        v: u8,
        request_id: String,
        group_id: String,
        to_id: String,
        #[serde(deserialize_with = "deserialize_pairwise_kind")]
        kind: StrStatica,
    },
    #[serde(rename = "group.pairwise.received")]
    PayloadPairwiseGruppoRicevuto {
        v: u8,
        group_id: String,
        from_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        from_device_id: Option<String>,
        #[serde(deserialize_with = "deserialize_pairwise_kind")]
        kind: StrStatica,
        #[serde(
            serialize_with = "serialize_arc_str",
            deserialize_with = "deserialize_arc_str"
        )]
        body: Arc<str>,
    },
    #[serde(rename = "group.message.sent")]
    MessaggioGruppoInviato {
        v: u8,
        request_id: String,
        group_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        queued_count: Option<u32>,
    },
    #[serde(rename = "group.message.received")]
    MessaggioGruppoRicevuto {
        v: u8,
        group_id: String,
        from_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        from_device_id: Option<String>,
        #[serde(
            serialize_with = "serialize_arc_str",
            deserialize_with = "deserialize_arc_str"
        )]
        body: Arc<str>,
    },
    #[serde(rename = "group.left")]
    GruppoAbbandonato {
        v: u8,
        request_id: String,
        group_id: String,
    },
    #[serde(rename = "group.deleted")]
    GruppoEliminato {
        v: u8,
        request_id: String,
        group_id: String,
    },
    #[serde(rename = "push.subscribed")]
    PushIscritto { v: u8, request_id: String },
    #[serde(rename = "push.unsubscribed")]
    PushDisiscritto { v: u8, request_id: String },
    #[serde(rename = "device.passkey.registered")]
    PasskeyRegistrata {
        v: u8,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        request_id: Option<String>,
        passkey: PasskeyIdentitaWire,
    },
    #[serde(rename = "device.authorized")]
    DispositivoAutorizzato {
        v: u8,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        request_id: Option<String>,
        device: DispositivoWire,
    },
    #[serde(rename = "device.revoked")]
    DispositivoRevocato {
        v: u8,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        request_id: Option<String>,
        revocation: RevocaDispositivoWire,
    },
    #[serde(rename = "device.list.state")]
    StatoDispositivi {
        v: u8,
        request_id: String,
        devices: Vec<DispositivoWire>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        passkey: Option<PasskeyIdentitaWire>,
        revocations: Vec<RevocaDispositivoWire>,
    },
    #[serde(rename = "device.presence")]
    PresenzaDispositivoCambiata {
        v: u8,
        device_id: String,
        label: String,
        online: bool,
    },
    #[serde(rename = "device.sync.sent")]
    SyncDispositivoInviato {
        v: u8,
        request_id: String,
        delivered: u32,
    },
    #[serde(rename = "device.sync.received")]
    SyncDispositivoRicevuto {
        v: u8,
        from_device_id: String,
        #[serde(deserialize_with = "deserialize_sync_kind")]
        sync_kind: StrStatica,
        #[serde(
            serialize_with = "serialize_arc_str",
            deserialize_with = "deserialize_arc_str"
        )]
        body: Arc<str>,
    },
    #[serde(rename = "identity.nickname.updated")]
    NicknameIdentitaAggiornato {
        v: u8,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        request_id: Option<String>,
        nickname: String,
        updated_at: u64,
    },
    #[serde(rename = "contact.nickname.updated")]
    NicknameContattoAggiornato {
        v: u8,
        tacitus_id: String,
        nickname: String,
        updated_at: u64,
    },
    #[serde(rename = "group.member.nickname.updated")]
    NicknameMembroGruppoAggiornato {
        v: u8,
        group_id: String,
        tacitus_id: String,
        nickname: String,
        updated_at: u64,
    },
    #[serde(rename = "call.sent")]
    ChiamataInviata {
        v: u8,
        request_id: String,
        to_id: String,
        call_id: String,
    },
    #[serde(rename = "call.invited")]
    ChiamataInvitata {
        v: u8,
        from_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        from_device_id: Option<String>,
        call_id: String,
        video: bool,
        #[serde(
            serialize_with = "serialize_arc_str",
            deserialize_with = "deserialize_arc_str"
        )]
        body: Arc<str>,
    },
    #[serde(rename = "call.accepted")]
    ChiamataAccettata {
        v: u8,
        from_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        from_device_id: Option<String>,
        call_id: String,
        video: bool,
        #[serde(
            serialize_with = "serialize_arc_str",
            deserialize_with = "deserialize_arc_str"
        )]
        body: Arc<str>,
    },
    #[serde(rename = "call.ice")]
    IceChiamataRicevuto {
        v: u8,
        from_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        from_device_id: Option<String>,
        call_id: String,
        #[serde(
            serialize_with = "serialize_arc_str",
            deserialize_with = "deserialize_arc_str"
        )]
        body: Arc<str>,
    },
    #[serde(rename = "call.ended")]
    ChiamataTerminata {
        v: u8,
        from_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        from_device_id: Option<String>,
        call_id: String,
        #[serde(deserialize_with = "deserialize_call_end_reason")]
        reason: StrStatica,
    },
    #[serde(rename = "call.media_state")]
    StatoMediaChiamataRicevuto {
        v: u8,
        from_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        from_device_id: Option<String>,
        call_id: String,
        #[serde(
            serialize_with = "serialize_arc_str",
            deserialize_with = "deserialize_arc_str"
        )]
        body: Arc<str>,
    },
    #[serde(rename = "group.call.state")]
    StatoChiamataGruppo {
        v: u8,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        request_id: Option<String>,
        group_id: String,
        participants: Vec<PartecipanteChiamataGruppoWire>,
    },
    #[serde(rename = "group.call.participant_joined")]
    PartecipanteChiamataGruppoEntrato {
        v: u8,
        group_id: String,
        tacitus_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        device_id: Option<String>,
        video: bool,
    },
    #[serde(rename = "group.call.participant_left")]
    PartecipanteChiamataGruppoUscito {
        v: u8,
        group_id: String,
        tacitus_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        device_id: Option<String>,
    },
    #[serde(rename = "group.call.signal")]
    SegnaleChiamataGruppoRicevuto {
        v: u8,
        group_id: String,
        from_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        from_device_id: Option<String>,
        #[serde(deserialize_with = "deserialize_group_call_signal_kind")]
        signal_kind: StrStatica,
        #[serde(
            serialize_with = "serialize_arc_str",
            deserialize_with = "deserialize_arc_str"
        )]
        body: Arc<str>,
    },
    #[serde(rename = "error")]
    Errore {
        v: u8,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        request_id: Option<String>,
        #[serde(deserialize_with = "deserialize_error_code")]
        code: StrStatica,
    },
}

impl FrameServer {
    pub fn da_evento_con_vapid(evento: EventoSessione, vapid_public_key: Option<&str>) -> Self {
        Self::da_evento_con_contesto_auth(evento, vapid_public_key, None, None)
    }

    pub fn da_evento_con_contesto_auth(
        evento: EventoSessione,
        vapid_public_key: Option<&str>,
        media_token: Option<String>,
        ice_servers: Option<Vec<IceServerConfigWire>>,
    ) -> Self {
        let mut frame = Self::from(evento);
        if let Self::AutenticazioneCompletata {
            vapid_public_key: vapid_slot,
            media_token: media_slot,
            ice_servers: ice_slot,
            ..
        } = &mut frame
        {
            *vapid_slot = vapid_public_key.map(str::to_owned);
            *media_slot = media_token;
            *ice_slot = ice_servers.filter(|servers| !servers.is_empty());
        }
        frame
    }

    pub const fn wire_type(&self) -> &'static str {
        match self {
            Self::SfidaAutenticazione { .. } => "auth.challenge",
            Self::AutenticazioneCompletata { .. } => "auth.ready",
            Self::CodaOfflineDrenata { .. } => "queue.drained",
            Self::IntentoConfermato { .. } => "contact.pending",
            Self::RichiestaContattoInviata { .. } => "contact.request.sent",
            Self::RichiestaContattoRicevuta { .. } => "contact.request.received",
            Self::RichiestaContattoRimossa { .. } => "contact.request.removed",
            Self::ContattoAssociato { .. } => "contact.matched",
            Self::RiconnessioneSincronizzata { .. } => "contact.reconnect.synced",
            Self::RelazioneCambiata { .. } => "contact.state",
            Self::ContattoRimosso { .. } => "contact.removed",
            Self::BloccoConfermato { .. } => "contact.blocked",
            Self::SbloccoConfermato { .. } => "contact.unblocked",
            Self::PresenzaCambiata { .. } => "presence.changed",
            Self::HandshakeInviato { .. } => "handshake.sent",
            Self::HandshakeRicevuto { .. } => "handshake.received",
            Self::MessaggioInviato { .. } => "message.sent",
            Self::MessaggioRicevuto { .. } => "message.received",
            Self::StatoGruppo { .. } => "group.state",
            Self::MembroGruppoOnline { .. } => "group.member.online",
            Self::MembroGruppoOffline { .. } => "group.member.offline",
            Self::MembroGruppoUscito { .. } => "group.member.left",
            Self::MembroGruppoRimosso { .. } => "group.member.removed",
            Self::GruppoSciolto { .. } => "group.dissolved",
            Self::InvitoGruppoRicevuto { .. } => "group.invite.received",
            Self::InvitoGruppoInviato { .. } => "group.invite.sent",
            Self::InvitoGruppoAnnullato { .. } => "group.invite.cancelled",
            Self::InvitoGruppoAccettato { .. } => "group.invite.accepted",
            Self::InvitoGruppoRifiutato { .. } => "group.invite.declined",
            Self::PayloadPairwiseGruppoInviato { .. } => "group.pairwise.sent",
            Self::PayloadPairwiseGruppoRicevuto { .. } => "group.pairwise.received",
            Self::MessaggioGruppoInviato { .. } => "group.message.sent",
            Self::MessaggioGruppoRicevuto { .. } => "group.message.received",
            Self::GruppoAbbandonato { .. } => "group.left",
            Self::GruppoEliminato { .. } => "group.deleted",
            Self::PushIscritto { .. } => "push.subscribed",
            Self::PushDisiscritto { .. } => "push.unsubscribed",
            Self::PasskeyRegistrata { .. } => "device.passkey.registered",
            Self::DispositivoAutorizzato { .. } => "device.authorized",
            Self::DispositivoRevocato { .. } => "device.revoked",
            Self::StatoDispositivi { .. } => "device.list.state",
            Self::PresenzaDispositivoCambiata { .. } => "device.presence",
            Self::SyncDispositivoInviato { .. } => "device.sync.sent",
            Self::SyncDispositivoRicevuto { .. } => "device.sync.received",
            Self::NicknameIdentitaAggiornato { .. } => "identity.nickname.updated",
            Self::NicknameContattoAggiornato { .. } => "contact.nickname.updated",
            Self::NicknameMembroGruppoAggiornato { .. } => "group.member.nickname.updated",
            Self::ChiamataInviata { .. } => "call.sent",
            Self::ChiamataInvitata { .. } => "call.invited",
            Self::ChiamataAccettata { .. } => "call.accepted",
            Self::IceChiamataRicevuto { .. } => "call.ice",
            Self::ChiamataTerminata { .. } => "call.ended",
            Self::StatoMediaChiamataRicevuto { .. } => "call.media_state",
            Self::StatoChiamataGruppo { .. } => "group.call.state",
            Self::PartecipanteChiamataGruppoEntrato { .. } => "group.call.participant_joined",
            Self::PartecipanteChiamataGruppoUscito { .. } => "group.call.participant_left",
            Self::SegnaleChiamataGruppoRicevuto { .. } => "group.call.signal",
            Self::Errore { .. } => "error",
        }
    }

    /// Extracts the logical sender `TacitusId` for indexed offline-queue metadata and block purges.
    pub fn offline_sender_id(&self) -> Option<&str> {
        match self {
            Self::HandshakeRicevuto { from_id, .. }
            | Self::MessaggioRicevuto { from_id, .. }
            | Self::MessaggioGruppoRicevuto { from_id, .. }
            | Self::PayloadPairwiseGruppoRicevuto { from_id, .. } => Some(from_id),
            Self::InvitoGruppoRicevuto { creator_id, .. } => Some(creator_id),
            Self::InvitoGruppoAccettato { target_id, .. }
            | Self::InvitoGruppoRifiutato { target_id, .. } => Some(target_id),
            Self::MembroGruppoUscito { tacitus_id, .. } => Some(tacitus_id),
            _ => None,
        }
    }

    /// Extracts the `GroupId` for indexed offline-queue metadata and group-scoped drains.
    pub fn offline_group_id(&self) -> Option<&str> {
        match self {
            Self::MessaggioGruppoRicevuto { group_id, .. }
            | Self::PayloadPairwiseGruppoRicevuto { group_id, .. }
            | Self::InvitoGruppoRicevuto { group_id, .. }
            | Self::InvitoGruppoAnnullato { group_id, .. }
            | Self::InvitoGruppoAccettato { group_id, .. }
            | Self::InvitoGruppoRifiutato { group_id, .. }
            | Self::MembroGruppoUscito { group_id, .. }
            | Self::MembroGruppoRimosso { group_id, .. }
            | Self::GruppoSciolto { group_id, .. } => Some(group_id),
            _ => None,
        }
    }

    /// Decodes a persisted offline-queue wire frame back into its domain `EventoSessione`.
    pub fn into_evento_offline(self) -> Option<EventoSessione> {
        match self {
            Self::HandshakeRicevuto {
                v,
                from_id,
                from_device_id,
                body,
            } if v == VERSIONE_PROTOCOLLO => Some(EventoSessione::PayloadRicevuto {
                mittente: TacitusId::from_str(&from_id).ok()?,
                mittente_device_id: from_device_id
                    .as_deref()
                    .and_then(|d| DeviceId::parse(d).ok()),
                tipo: TipoPayload::Handshake,
                corpo: CorpoCifrato::new(body.as_ref().to_owned()).ok()?,
            }),
            Self::MessaggioRicevuto {
                v,
                from_id,
                from_device_id,
                body,
            } if v == VERSIONE_PROTOCOLLO => Some(EventoSessione::PayloadRicevuto {
                mittente: TacitusId::from_str(&from_id).ok()?,
                mittente_device_id: from_device_id
                    .as_deref()
                    .and_then(|d| DeviceId::parse(d).ok()),
                tipo: TipoPayload::Messaggio,
                corpo: CorpoCifrato::new(body.as_ref().to_owned()).ok()?,
            }),
            Self::MessaggioGruppoRicevuto {
                v,
                group_id,
                from_id,
                from_device_id,
                body,
            } if v == VERSIONE_PROTOCOLLO => Some(EventoSessione::MessaggioGruppoRicevuto {
                group_id: GroupId::from_str(&group_id).ok()?,
                mittente: TacitusId::from_str(&from_id).ok()?,
                mittente_device_id: from_device_id
                    .as_deref()
                    .and_then(|d| DeviceId::parse(d).ok()),
                corpo: CorpoCifrato::new(body.as_ref().to_owned()).ok()?,
            }),
            Self::PayloadPairwiseGruppoRicevuto {
                v,
                group_id,
                from_id,
                from_device_id,
                kind,
                body,
            } if v == VERSIONE_PROTOCOLLO => {
                let tipo = match kind {
                    "handshake" => TipoPayloadPairwiseGruppo::Handshake,
                    "sender_key" => TipoPayloadPairwiseGruppo::SenderKey,
                    _ => return None,
                };
                Some(EventoSessione::PayloadPairwiseGruppoRicevuto {
                    group_id: GroupId::from_str(&group_id).ok()?,
                    mittente: TacitusId::from_str(&from_id).ok()?,
                    mittente_device_id: from_device_id
                        .as_deref()
                        .and_then(|d| DeviceId::parse(d).ok()),
                    tipo,
                    corpo: CorpoCifrato::new(body.as_ref().to_owned()).ok()?,
                })
            }
            Self::InvitoGruppoRicevuto {
                v,
                group_id,
                group_name,
                creator_id,
                creator_nickname,
                creator_identity_nickname,
                creator_public_key,
                member_epoch,
                member_signature,
            } if v == VERSIONE_PROTOCOLLO => Some(EventoSessione::InvitoGruppoRicevuto {
                group_id: GroupId::from_str(&group_id).ok()?,
                nome: NomeGruppo::parse(&group_name).ok()?,
                creatore_id: TacitusId::from_str(&creator_id).ok()?,
                creatore_nickname: creator_nickname,
                creatore_identity_nickname: creator_identity_nickname,
                creatore_chiave_pubblica: URL_SAFE_NO_PAD.decode(creator_public_key).ok()?,
                epoca: member_epoch,
                firma: URL_SAFE_NO_PAD.decode(member_signature).ok()?,
            }),
            Self::InvitoGruppoAnnullato {
                v,
                request_id: None,
                group_id,
                target_id,
            } if v == VERSIONE_PROTOCOLLO => Some(EventoSessione::InvitoGruppoAnnullato {
                richiesta: None,
                group_id: GroupId::from_str(&group_id).ok()?,
                destinatario: TacitusId::from_str(&target_id).ok()?,
            }),
            Self::InvitoGruppoAccettato {
                v,
                group_id,
                target_id,
                member_epoch,
            } if v == VERSIONE_PROTOCOLLO => Some(EventoSessione::InvitoGruppoAccettato {
                group_id: GroupId::from_str(&group_id).ok()?,
                destinatario: TacitusId::from_str(&target_id).ok()?,
                epoca: member_epoch,
            }),
            Self::InvitoGruppoRifiutato {
                v,
                request_id: None,
                group_id,
                target_id,
            } if v == VERSIONE_PROTOCOLLO => Some(EventoSessione::InvitoGruppoRifiutato {
                richiesta: None,
                group_id: GroupId::from_str(&group_id).ok()?,
                destinatario: TacitusId::from_str(&target_id).ok()?,
            }),
            Self::MembroGruppoUscito {
                v,
                group_id,
                tacitus_id,
            } if v == VERSIONE_PROTOCOLLO => Some(EventoSessione::MembroGruppoUscito {
                group_id: GroupId::from_str(&group_id).ok()?,
                tacitus_id: TacitusId::from_str(&tacitus_id).ok()?,
            }),
            Self::MembroGruppoRimosso {
                v,
                request_id: None,
                group_id,
                target_id,
                epoch,
                revocation_signature,
            } if v == VERSIONE_PROTOCOLLO => {
                let destinatario = TacitusId::from_str(&target_id).ok()?;
                let firma = URL_SAFE_NO_PAD.decode(revocation_signature).ok()?;
                Some(EventoSessione::MembroGruppoRimosso {
                    richiesta: None,
                    group_id: GroupId::from_str(&group_id).ok()?,
                    revoca: RevocaGruppo::new(destinatario, epoch, firma).ok()?,
                })
            }
            Self::GruppoSciolto {
                v,
                group_id,
                dissolution_signature,
            } if v == VERSIONE_PROTOCOLLO => Some(EventoSessione::GruppoSciolto {
                group_id: GroupId::from_str(&group_id).ok()?,
                firma: URL_SAFE_NO_PAD.decode(dissolution_signature).ok()?,
            }),
            Self::SyncDispositivoRicevuto {
                v,
                from_device_id,
                sync_kind,
                body,
            } if v == VERSIONE_PROTOCOLLO => {
                let tipo = TipoSyncDispositivo::parse(sync_kind)?;
                if tipo != TipoSyncDispositivo::Delta {
                    return None;
                }
                Some(EventoSessione::SyncDispositivoRicevuto {
                    mittente_device_id: DeviceId::parse(&from_device_id).ok()?,
                    tipo,
                    corpo: CorpoCifrato::new(body.as_ref().to_owned()).ok()?,
                })
            }
            _ => None,
        }
    }
}

fn kind_pairwise_wire(tipo: TipoPayloadPairwiseGruppo) -> &'static str {
    match tipo {
        TipoPayloadPairwiseGruppo::Handshake => "handshake",
        TipoPayloadPairwiseGruppo::SenderKey => "sender_key",
    }
}

impl From<EventoSessione> for FrameServer {
    fn from(evento: EventoSessione) -> Self {
        match evento {
            EventoSessione::AutenticazioneCompletata {
                nickname,
                identity_nickname,
                nickname_updated_at,
                tacitus_id,
                device_id,
                key_bundle,
                blocked_ids,
            } => Self::AutenticazioneCompletata {
                v: VERSIONE_PROTOCOLLO,
                nickname,
                identity_nickname,
                nickname_updated_at,
                tacitus_id: tacitus_id.to_string(),
                device_id: Some(device_id.as_str().to_owned()),
                key_bundle,
                vapid_public_key: None,
                blocked_ids: blocked_ids.into_iter().map(|id| id.to_string()).collect(),
                media_token: None,
                ice_servers: None,
            },
            EventoSessione::CodaOfflineDrenata => Self::CodaOfflineDrenata {
                v: VERSIONE_PROTOCOLLO,
            },
            EventoSessione::IntentoConfermato {
                richiesta,
                tacitus_id,
            } => Self::IntentoConfermato {
                v: VERSIONE_PROTOCOLLO,
                request_id: richiesta.map(|id| id.as_str().to_owned()),
                tacitus_id: tacitus_id.to_string(),
            },
            EventoSessione::RichiestaContattoInviata {
                richiesta,
                tacitus_id,
            } => Self::RichiestaContattoInviata {
                v: VERSIONE_PROTOCOLLO,
                request_id: richiesta.map(|id| id.as_str().to_owned()),
                tacitus_id: tacitus_id.to_string(),
            },
            EventoSessione::RichiestaContattoRicevuta {
                tacitus_id,
                nickname,
                creato_il,
            } => Self::RichiestaContattoRicevuta {
                v: VERSIONE_PROTOCOLLO,
                tacitus_id: tacitus_id.to_string(),
                nickname,
                created_at: creato_il,
            },
            EventoSessione::RichiestaContattoRimossa {
                richiesta,
                tacitus_id,
            } => Self::RichiestaContattoRimossa {
                v: VERSIONE_PROTOCOLLO,
                request_id: richiesta.map(|id| id.as_str().to_owned()),
                tacitus_id: tacitus_id.to_string(),
            },
            EventoSessione::RelazioneStabilita {
                tacitus_id,
                nickname,
                presenza,
                peer_features,
                devices,
            } => Self::ContattoAssociato {
                v: VERSIONE_PROTOCOLLO,
                tacitus_id: tacitus_id.to_string(),
                nickname,
                online: presenza.online(),
                peer_features,
                devices: devices.into_iter().map(|d| d.to_string()).collect(),
            },
            EventoSessione::RiconnessioneSincronizzata { richiesta } => {
                Self::RiconnessioneSincronizzata {
                    v: VERSIONE_PROTOCOLLO,
                    request_id: richiesta.as_str().to_owned(),
                }
            }
            EventoSessione::RelazioneTerminata { tacitus_id } => Self::RelazioneCambiata {
                v: VERSIONE_PROTOCOLLO,
                tacitus_id: tacitus_id.to_string(),
                active: false,
            },
            EventoSessione::RelazioneRimossa {
                richiesta,
                tacitus_id,
            } => Self::ContattoRimosso {
                v: VERSIONE_PROTOCOLLO,
                request_id: richiesta.as_str().to_owned(),
                tacitus_id: tacitus_id.to_string(),
            },
            EventoSessione::BloccoConfermato {
                richiesta,
                tacitus_id,
            } => Self::BloccoConfermato {
                v: VERSIONE_PROTOCOLLO,
                request_id: richiesta.as_str().to_owned(),
                tacitus_id: tacitus_id.to_string(),
            },
            EventoSessione::SbloccoConfermato {
                richiesta,
                tacitus_id,
            } => Self::SbloccoConfermato {
                v: VERSIONE_PROTOCOLLO,
                request_id: richiesta.map(|id| id.as_str().to_owned()),
                tacitus_id: tacitus_id.to_string(),
            },
            EventoSessione::PresenzaCambiata {
                tacitus_id,
                presenza,
                devices,
            } => Self::PresenzaCambiata {
                v: VERSIONE_PROTOCOLLO,
                tacitus_id: tacitus_id.to_string(),
                online: presenza.online(),
                devices: devices.into_iter().map(|d| d.to_string()).collect(),
            },
            EventoSessione::PayloadInviato {
                richiesta,
                tipo,
                accodato,
            } => match tipo {
                TipoPayload::Handshake => Self::HandshakeInviato {
                    v: VERSIONE_PROTOCOLLO,
                    request_id: richiesta.as_str().to_owned(),
                },
                TipoPayload::Messaggio => Self::MessaggioInviato {
                    v: VERSIONE_PROTOCOLLO,
                    request_id: richiesta.as_str().to_owned(),
                    queued: accodato.then_some(true),
                },
            },
            EventoSessione::PayloadRicevuto {
                mittente,
                mittente_device_id,
                tipo,
                corpo,
            } => {
                let from_device_id = mittente_device_id.map(|d| d.as_str().to_owned());
                let body = corpo.into_arc_str();
                match tipo {
                    TipoPayload::Handshake => Self::HandshakeRicevuto {
                        v: VERSIONE_PROTOCOLLO,
                        from_id: mittente.to_string(),
                        from_device_id,
                        body,
                    },
                    TipoPayload::Messaggio => Self::MessaggioRicevuto {
                        v: VERSIONE_PROTOCOLLO,
                        from_id: mittente.to_string(),
                        from_device_id,
                        body,
                    },
                }
            }
            EventoSessione::StatoGruppo {
                richiesta,
                group_id,
                nome,
                creatore_id,
                membri,
                revoche,
            } => Self::StatoGruppo {
                v: VERSIONE_PROTOCOLLO,
                request_id: richiesta.as_str().to_owned(),
                group_id: group_id.to_string(),
                group_name: nome.as_str().to_owned(),
                creator_id: creatore_id.to_string(),
                members: membri
                    .into_iter()
                    .map(|m| MembroGruppoWire {
                        tacitus_id: m.tacitus_id.to_string(),
                        nickname: m.nickname,
                        member_epoch: m.epoca,
                        online: m.online,
                        device_ids: m.device_ids.into_iter().map(|d| d.to_string()).collect(),
                    })
                    .collect(),
                revocations: revoche
                    .into_iter()
                    .map(|r| RevocaGruppoWire {
                        target_id: r.destinatario().to_string(),
                        epoch: r.epoca(),
                        revocation_signature: URL_SAFE_NO_PAD.encode(r.firma()),
                    })
                    .collect(),
            },
            EventoSessione::MembroGruppoOnline {
                group_id,
                membro,
                device_id,
                device_ids,
            } => Self::MembroGruppoOnline {
                v: VERSIONE_PROTOCOLLO,
                group_id: group_id.to_string(),
                tacitus_id: membro.tacitus_id.to_string(),
                nickname: membro.nickname,
                member_epoch: membro.epoca,
                device_id: device_id.map(|d| d.as_str().to_owned()),
                device_ids: device_ids.into_iter().map(|d| d.to_string()).collect(),
            },
            EventoSessione::MembroGruppoOffline {
                group_id,
                tacitus_id,
                device_id,
                online,
                device_ids,
            } => Self::MembroGruppoOffline {
                v: VERSIONE_PROTOCOLLO,
                group_id: group_id.to_string(),
                tacitus_id: tacitus_id.to_string(),
                device_id: device_id.map(|d| d.as_str().to_owned()),
                online: Some(online),
                device_ids: device_ids.into_iter().map(|d| d.to_string()).collect(),
            },
            EventoSessione::MembroGruppoUscito {
                group_id,
                tacitus_id,
            } => Self::MembroGruppoUscito {
                v: VERSIONE_PROTOCOLLO,
                group_id: group_id.to_string(),
                tacitus_id: tacitus_id.to_string(),
            },
            EventoSessione::MembroGruppoRimosso {
                richiesta,
                group_id,
                revoca,
            } => Self::MembroGruppoRimosso {
                v: VERSIONE_PROTOCOLLO,
                request_id: richiesta.map(|id| id.as_str().to_owned()),
                group_id: group_id.to_string(),
                target_id: revoca.destinatario().to_string(),
                epoch: revoca.epoca(),
                revocation_signature: URL_SAFE_NO_PAD.encode(revoca.firma()),
            },
            EventoSessione::GruppoSciolto { group_id, firma } => Self::GruppoSciolto {
                v: VERSIONE_PROTOCOLLO,
                group_id: group_id.to_string(),
                dissolution_signature: URL_SAFE_NO_PAD.encode(firma),
            },
            EventoSessione::InvitoGruppoRicevuto {
                group_id,
                nome,
                creatore_id,
                creatore_nickname,
                creatore_identity_nickname,
                creatore_chiave_pubblica,
                epoca,
                firma,
            } => Self::InvitoGruppoRicevuto {
                v: VERSIONE_PROTOCOLLO,
                group_id: group_id.to_string(),
                group_name: nome.as_str().to_owned(),
                creator_id: creatore_id.to_string(),
                creator_nickname: creatore_nickname,
                creator_identity_nickname: creatore_identity_nickname,
                creator_public_key: URL_SAFE_NO_PAD.encode(creatore_chiave_pubblica),
                member_epoch: epoca,
                member_signature: URL_SAFE_NO_PAD.encode(firma),
            },
            EventoSessione::InvitoGruppoInviato {
                richiesta,
                group_id,
                destinatario,
            } => Self::InvitoGruppoInviato {
                v: VERSIONE_PROTOCOLLO,
                request_id: richiesta.as_str().to_owned(),
                group_id: group_id.to_string(),
                target_id: destinatario.to_string(),
            },
            EventoSessione::InvitoGruppoAnnullato {
                richiesta,
                group_id,
                destinatario,
            } => Self::InvitoGruppoAnnullato {
                v: VERSIONE_PROTOCOLLO,
                request_id: richiesta.map(|id| id.as_str().to_owned()),
                group_id: group_id.to_string(),
                target_id: destinatario.to_string(),
            },
            EventoSessione::InvitoGruppoAccettato {
                group_id,
                destinatario,
                epoca,
            } => Self::InvitoGruppoAccettato {
                v: VERSIONE_PROTOCOLLO,
                group_id: group_id.to_string(),
                target_id: destinatario.to_string(),
                member_epoch: epoca,
            },
            EventoSessione::InvitoGruppoRifiutato {
                richiesta,
                group_id,
                destinatario,
            } => Self::InvitoGruppoRifiutato {
                v: VERSIONE_PROTOCOLLO,
                request_id: richiesta.map(|id| id.as_str().to_owned()),
                group_id: group_id.to_string(),
                target_id: destinatario.to_string(),
            },
            EventoSessione::PayloadPairwiseGruppoInviato {
                richiesta,
                group_id,
                destinatario,
                tipo,
            } => Self::PayloadPairwiseGruppoInviato {
                v: VERSIONE_PROTOCOLLO,
                request_id: richiesta.as_str().to_owned(),
                group_id: group_id.to_string(),
                to_id: destinatario.to_string(),
                kind: kind_pairwise_wire(tipo),
            },
            EventoSessione::PayloadPairwiseGruppoRicevuto {
                group_id,
                mittente,
                mittente_device_id,
                tipo,
                corpo,
            } => Self::PayloadPairwiseGruppoRicevuto {
                v: VERSIONE_PROTOCOLLO,
                group_id: group_id.to_string(),
                from_id: mittente.to_string(),
                from_device_id: mittente_device_id.map(|d| d.as_str().to_owned()),
                kind: kind_pairwise_wire(tipo),
                body: corpo.into_arc_str(),
            },
            EventoSessione::MessaggioGruppoInviato {
                richiesta,
                group_id,
                accodati,
            } => Self::MessaggioGruppoInviato {
                v: VERSIONE_PROTOCOLLO,
                request_id: richiesta.as_str().to_owned(),
                group_id: group_id.to_string(),
                queued_count: (accodati > 0).then_some(accodati),
            },
            EventoSessione::MessaggioGruppoRicevuto {
                group_id,
                mittente,
                mittente_device_id,
                corpo,
            } => Self::MessaggioGruppoRicevuto {
                v: VERSIONE_PROTOCOLLO,
                group_id: group_id.to_string(),
                from_id: mittente.to_string(),
                from_device_id: mittente_device_id.map(|d| d.as_str().to_owned()),
                body: corpo.into_arc_str(),
            },
            EventoSessione::GruppoAbbandonato {
                richiesta,
                group_id,
            } => Self::GruppoAbbandonato {
                v: VERSIONE_PROTOCOLLO,
                request_id: richiesta.as_str().to_owned(),
                group_id: group_id.to_string(),
            },
            EventoSessione::GruppoEliminato {
                richiesta,
                group_id,
            } => Self::GruppoEliminato {
                v: VERSIONE_PROTOCOLLO,
                request_id: richiesta.as_str().to_owned(),
                group_id: group_id.to_string(),
            },
            EventoSessione::PasskeyRegistrata { richiesta, passkey } => Self::PasskeyRegistrata {
                v: VERSIONE_PROTOCOLLO,
                request_id: richiesta.map(|id| id.as_str().to_owned()),
                passkey: PasskeyIdentitaWire {
                    credential_id: passkey.credential_id().to_owned(),
                    public_key: URL_SAFE_NO_PAD.encode(passkey.public_key()),
                    rp_id: passkey.rp_id().to_owned(),
                },
            },
            EventoSessione::DispositivoAutorizzato {
                richiesta,
                dispositivo,
            } => Self::DispositivoAutorizzato {
                v: VERSIONE_PROTOCOLLO,
                request_id: richiesta.map(|id| id.as_str().to_owned()),
                device: DispositivoWire {
                    device_id: dispositivo.device_id.to_string(),
                    label: dispositivo.label,
                    device_public_key: URL_SAFE_NO_PAD.encode(&dispositivo.device_public_key),
                    epoch: dispositivo.epoch,
                    online: dispositivo.online,
                },
            },
            EventoSessione::DispositivoRevocato { richiesta, revoca } => {
                Self::DispositivoRevocato {
                    v: VERSIONE_PROTOCOLLO,
                    request_id: richiesta.map(|id| id.as_str().to_owned()),
                    revocation: RevocaDispositivoWire {
                        target_device_id: revoca.target_device_id.to_string(),
                        epoch: revoca.epoch,
                        auth_kind: revoca.autorizzazione.auth_kind().to_owned(),
                        signature: URL_SAFE_NO_PAD.encode(revoca.autorizzazione.firma()),
                    },
                }
            }
            EventoSessione::StatoDispositivi {
                richiesta,
                dispositivi,
                passkey,
                revoche,
            } => Self::StatoDispositivi {
                v: VERSIONE_PROTOCOLLO,
                request_id: richiesta.as_str().to_owned(),
                devices: dispositivi
                    .into_iter()
                    .map(|d| DispositivoWire {
                        device_id: d.device_id.to_string(),
                        label: d.label,
                        device_public_key: URL_SAFE_NO_PAD.encode(&d.device_public_key),
                        epoch: d.epoch,
                        online: d.online,
                    })
                    .collect(),
                passkey: passkey.map(|p| PasskeyIdentitaWire {
                    credential_id: p.credential_id().to_owned(),
                    public_key: URL_SAFE_NO_PAD.encode(p.public_key()),
                    rp_id: p.rp_id().to_owned(),
                }),
                revocations: revoche
                    .into_iter()
                    .map(|r| RevocaDispositivoWire {
                        target_device_id: r.target_device_id.to_string(),
                        epoch: r.epoch,
                        auth_kind: r.autorizzazione.auth_kind().to_owned(),
                        signature: URL_SAFE_NO_PAD.encode(r.autorizzazione.firma()),
                    })
                    .collect(),
            },
            EventoSessione::PresenzaDispositivoCambiata {
                device_id,
                label,
                online,
            } => Self::PresenzaDispositivoCambiata {
                v: VERSIONE_PROTOCOLLO,
                device_id: device_id.to_string(),
                label,
                online,
            },
            EventoSessione::SyncDispositivoInviato {
                richiesta,
                consegnati,
            } => Self::SyncDispositivoInviato {
                v: VERSIONE_PROTOCOLLO,
                request_id: richiesta.as_str().to_owned(),
                delivered: consegnati,
            },
            EventoSessione::SyncDispositivoRicevuto {
                mittente_device_id,
                tipo,
                corpo,
            } => Self::SyncDispositivoRicevuto {
                v: VERSIONE_PROTOCOLLO,
                from_device_id: mittente_device_id.to_string(),
                sync_kind: tipo.as_str(),
                body: corpo.into_arc_str(),
            },
            EventoSessione::NicknameIdentitaAggiornato {
                richiesta,
                nickname,
                updated_at,
            } => Self::NicknameIdentitaAggiornato {
                v: VERSIONE_PROTOCOLLO,
                request_id: richiesta.map(|id| id.as_str().to_owned()),
                nickname,
                updated_at,
            },
            EventoSessione::NicknameContattoAggiornato {
                tacitus_id,
                nickname,
                updated_at,
            } => Self::NicknameContattoAggiornato {
                v: VERSIONE_PROTOCOLLO,
                tacitus_id: tacitus_id.to_string(),
                nickname,
                updated_at,
            },
            EventoSessione::NicknameMembroGruppoAggiornato {
                group_id,
                tacitus_id,
                nickname,
                updated_at,
            } => Self::NicknameMembroGruppoAggiornato {
                v: VERSIONE_PROTOCOLLO,
                group_id: group_id.to_string(),
                tacitus_id: tacitus_id.to_string(),
                nickname,
                updated_at,
            },
            EventoSessione::ChiamataInviata {
                richiesta,
                destinatario,
                call_id,
            } => Self::ChiamataInviata {
                v: VERSIONE_PROTOCOLLO,
                request_id: richiesta.as_str().to_owned(),
                to_id: destinatario.to_string(),
                call_id: call_id.to_string(),
            },
            EventoSessione::ChiamataInvitata {
                mittente,
                mittente_device_id,
                call_id,
                video,
                corpo,
            } => Self::ChiamataInvitata {
                v: VERSIONE_PROTOCOLLO,
                from_id: mittente.to_string(),
                from_device_id: mittente_device_id.map(|d| d.as_str().to_owned()),
                call_id: call_id.to_string(),
                video,
                body: corpo.into_arc_str(),
            },
            EventoSessione::ChiamataAccettata {
                mittente,
                mittente_device_id,
                call_id,
                video,
                corpo,
            } => Self::ChiamataAccettata {
                v: VERSIONE_PROTOCOLLO,
                from_id: mittente.to_string(),
                from_device_id: mittente_device_id.map(|d| d.as_str().to_owned()),
                call_id: call_id.to_string(),
                video,
                body: corpo.into_arc_str(),
            },
            EventoSessione::IceChiamataRicevuto {
                mittente,
                mittente_device_id,
                call_id,
                corpo,
            } => Self::IceChiamataRicevuto {
                v: VERSIONE_PROTOCOLLO,
                from_id: mittente.to_string(),
                from_device_id: mittente_device_id.map(|d| d.as_str().to_owned()),
                call_id: call_id.to_string(),
                body: corpo.into_arc_str(),
            },
            EventoSessione::ChiamataTerminata {
                mittente,
                mittente_device_id,
                call_id,
                motivo,
            } => Self::ChiamataTerminata {
                v: VERSIONE_PROTOCOLLO,
                from_id: mittente.to_string(),
                from_device_id: mittente_device_id.map(|d| d.as_str().to_owned()),
                call_id: call_id.to_string(),
                reason: motivo.as_str(),
            },
            EventoSessione::StatoMediaChiamataRicevuto {
                mittente,
                mittente_device_id,
                call_id,
                corpo,
            } => Self::StatoMediaChiamataRicevuto {
                v: VERSIONE_PROTOCOLLO,
                from_id: mittente.to_string(),
                from_device_id: mittente_device_id.map(|d| d.as_str().to_owned()),
                call_id: call_id.to_string(),
                body: corpo.into_arc_str(),
            },
            EventoSessione::StatoChiamataGruppo {
                richiesta,
                group_id,
                partecipanti,
            } => Self::StatoChiamataGruppo {
                v: VERSIONE_PROTOCOLLO,
                request_id: richiesta.map(|id| id.as_str().to_owned()),
                group_id: group_id.to_string(),
                participants: partecipanti
                    .into_iter()
                    .map(|p| PartecipanteChiamataGruppoWire {
                        tacitus_id: p.tacitus_id.to_string(),
                        device_id: p.device_id.map(|d| d.as_str().to_owned()),
                        video: p.video,
                    })
                    .collect(),
            },
            EventoSessione::PartecipanteChiamataGruppoEntrato {
                group_id,
                tacitus_id,
                device_id,
                video,
            } => Self::PartecipanteChiamataGruppoEntrato {
                v: VERSIONE_PROTOCOLLO,
                group_id: group_id.to_string(),
                tacitus_id: tacitus_id.to_string(),
                device_id: device_id.map(|d| d.as_str().to_owned()),
                video,
            },
            EventoSessione::PartecipanteChiamataGruppoUscito {
                group_id,
                tacitus_id,
                device_id,
            } => Self::PartecipanteChiamataGruppoUscito {
                v: VERSIONE_PROTOCOLLO,
                group_id: group_id.to_string(),
                tacitus_id: tacitus_id.to_string(),
                device_id: device_id.map(|d| d.as_str().to_owned()),
            },
            EventoSessione::SegnaleChiamataGruppoRicevuto {
                group_id,
                mittente,
                mittente_device_id,
                tipo,
                corpo,
            } => Self::SegnaleChiamataGruppoRicevuto {
                v: VERSIONE_PROTOCOLLO,
                group_id: group_id.to_string(),
                from_id: mittente.to_string(),
                from_device_id: mittente_device_id.map(|d| d.as_str().to_owned()),
                signal_kind: tipo.as_str(),
                body: corpo.into_arc_str(),
            },
        }
    }
}

pub fn codice_errore(errore: ErroreCoordinatore) -> &'static str {
    CodiceErrore::from(errore).as_str()
}
