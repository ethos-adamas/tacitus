mod auth;
mod chiamate;
mod contatti;
mod dispositivi;
mod eventi;
mod gruppi;
mod offline;

use std::sync::Arc;

use serde::{Deserialize, Serialize};

use crate::application::{ports::coordinatore_relay::ErroreCoordinatore, relay::EventoSessione};

use super::{
    codec::{
        StrStatica, VERSIONE_PROTOCOLLO, deserialize_arc_str, deserialize_call_end_reason,
        deserialize_error_code, deserialize_group_call_signal_kind, deserialize_pairwise_kind,
        deserialize_sync_kind, option_vec_is_empty, serialize_arc_str,
    },
    codici_errore::CodiceErrore,
};

pub use chiamate::{IceServerConfigWire, PartecipanteChiamataGruppoWire};
pub use dispositivi::{DispositivoWire, PasskeyIdentitaWire, RevocaDispositivoWire};
pub use gruppi::{CambioRuoloWire, MembroGruppoWire, RevocaGruppoWire};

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
    "group.revocations.synced",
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
    "device.pairing.published",
    "device.pairing.fetched",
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
    "group.roles.updated",
    "error",
];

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
    #[serde(rename = "group.roles.updated")]
    RuoliGruppoAggiornati {
        v: u8,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        request_id: Option<String>,
        group_id: String,
        changes: Vec<CambioRuoloWire>,
    },
    #[serde(rename = "group.state")]
    StatoGruppo {
        v: u8,
        request_id: String,
        group_id: String,
        group_name: String,
        creator_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        role_revision: Option<usize>,
        members: Vec<MembroGruppoWire>,
        revocations: Vec<RevocaGruppoWire>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        total_revocations: Option<usize>,
    },
    #[serde(rename = "group.revocations.synced")]
    RevocheGruppoSincronizzate {
        v: u8,
        request_id: String,
        group_id: String,
        offset: usize,
        total: usize,
        has_more: bool,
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
        #[serde(default, skip_serializing_if = "Option::is_none")]
        issuer_id: Option<String>,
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
        #[serde(default, skip_serializing_if = "Option::is_none")]
        founder_id: Option<String>,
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
    #[serde(rename = "device.pairing.published")]
    PrekeyPairingPubblicato {
        v: u8,
        request_id: String,
        device_id: String,
        commitment: String,
        expires_at: i64,
    },
    #[serde(rename = "device.pairing.fetched")]
    PrekeyPairingRecuperato {
        v: u8,
        request_id: String,
        device_id: String,
        bundle: String,
        commitment: String,
        expires_at: i64,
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
            Self::RuoliGruppoAggiornati { .. } => "group.roles.updated",
            Self::StatoGruppo { .. } => "group.state",
            Self::RevocheGruppoSincronizzate { .. } => "group.revocations.synced",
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
            Self::PrekeyPairingPubblicato { .. } => "device.pairing.published",
            Self::PrekeyPairingRecuperato { .. } => "device.pairing.fetched",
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
}

pub fn codice_errore(errore: ErroreCoordinatore) -> &'static str {
    CodiceErrore::from(errore).as_str()
}
