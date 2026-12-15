use std::str::FromStr;

use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use serde::Deserialize;
use tacitus_protocol::MAX_SAFE_INTEGER;

use crate::{
    domain::{
        chiamate::{CallId, MotivoFineChiamata, TipoSegnaleChiamataGruppo},
        dispositivi::{
            CertificatoDispositivo, DeviceId, FirmaAutorizzazione, MAX_PAIRING_KEY_BUNDLE_BYTES,
            PasskeyIdentita, RevocaDispositivo, TipoSyncDispositivo, valida_etichetta_dispositivo,
        },
        gruppi::{
            GroupId, MASSIME_REVOCHE_PER_GRUPPO, NomeGruppo, RevocaGruppo,
            TipoPayloadPairwiseGruppo,
        },
        identita::{Nickname, TacitusId},
        relay::{CorpoCifrato, ErroreDatoRelay, RichiestaId, TipoPayload},
        relazioni::{
            MASSIMO_BLOCCHI_PER_IDENTITA, MASSIMO_INTENTI_RICONNESSIONE, RicevutaRiconnessione,
            RispostaRichiestaContatto,
        },
    },
    infrastructure::protocol_v3::codici_errore::CodiceErrore,
};

mod server;
pub use server::{
    DispositivoWire, FrameServer, IceServerConfigWire, MembroGruppoWire,
    PartecipanteChiamataGruppoWire, PasskeyIdentitaWire, RevocaDispositivoWire, RevocaGruppoWire,
    TIPI_FRAME_SERVER_WIRE, codice_errore,
};

pub const VERSIONE_PROTOCOLLO: u8 = 4;
const MASSIME_FEATURE_PER_SESSIONE: usize = 16;
const MASSIMA_LUNGHEZZA_FEATURE: usize = 32;
const MASSIMA_LUNGHEZZA_BASE64_BREVE: usize = 128;

pub const TIPI_FRAME_CLIENT_WIRE: &[&str] = &[
    "auth.respond",
    "contact.blocks.sync",
    "contact.reconnect.sync",
    "contact.add",
    "contact.cancel",
    "contact.request",
    "contact.request.cancel",
    "contact.request.respond",
    "contact.remove",
    "contact.block",
    "contact.unblock",
    "handshake.send",
    "message.send",
    "group.join",
    "group.invite.send",
    "group.invite.cancel",
    "group.invite.respond",
    "group.member.remove",
    "group.delete",
    "group.leave",
    "group.pairwise.send",
    "group.message.send",
    "push.subscribe",
    "push.unsubscribe",
    "device.passkey.register",
    "device.authorize",
    "device.revoke",
    "device.list",
    "device.sync.send",
    "identity.nickname.update",
    "call.invite",
    "call.accept",
    "call.ice",
    "call.hangup",
    "call.media_state",
    "group.call.join",
    "group.call.leave",
    "group.call.signal",
];

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum FrameClient {
    RispostaAutenticazione {
        nickname: String,
        identity_nickname: Option<String>,
        chiave_pubblica: String,
        firma: String,
        features: Vec<String>,
        device_id: Option<DeviceId>,
        label: Option<String>,
        tacitus_id: Option<TacitusId>,
    },
    SincronizzaBlocchi {
        blocchi: Vec<TacitusId>,
    },
    SincronizzaRiconnessioni {
        richiesta: RichiestaId,
        contatti: Vec<RicevutaRiconnessione>,
        scartate: usize,
    },
    CreaIntento {
        richiesta: RichiestaId,
        destinatario: TacitusId,
    },
    AnnullaIntento {
        richiesta: RichiestaId,
        destinatario: TacitusId,
    },
    InviaRichiestaContatto {
        richiesta: RichiestaId,
        destinatario: TacitusId,
        pow_nonce: u64,
    },
    AnnullaRichiestaContatto {
        richiesta: RichiestaId,
        destinatario: TacitusId,
    },
    RispondiRichiestaContatto {
        richiesta: RichiestaId,
        mittente_richiesta: TacitusId,
        azione: RispostaRichiestaContatto,
    },
    RimuoviContatto {
        richiesta: RichiestaId,
        destinatario: TacitusId,
    },
    Blocca {
        richiesta: RichiestaId,
        destinatario: TacitusId,
    },
    Sblocca {
        richiesta: RichiestaId,
        destinatario: TacitusId,
    },
    Instrada {
        richiesta: RichiestaId,
        destinatario: TacitusId,
        destinatario_device_id: Option<DeviceId>,
        tipo: TipoPayload,
        corpo: CorpoCifrato,
    },
    UniscitiAlGruppo {
        richiesta: RichiestaId,
        group_id: GroupId,
        nome: NomeGruppo,
        creatore_id: TacitusId,
        creatore_nickname: String,
        creatore_identity_nickname: Option<String>,
        creatore_chiave_pubblica: Vec<u8>,
        epoca: u64,
        firma: Vec<u8>,
        revoche: Vec<RevocaGruppo>,
    },
    InviaInvitoGruppo {
        richiesta: RichiestaId,
        group_id: GroupId,
        nome: NomeGruppo,
        destinatario: TacitusId,
        creatore_nickname: String,
        creatore_identity_nickname: Option<String>,
        creatore_chiave_pubblica: Vec<u8>,
        epoca: u64,
        firma: Vec<u8>,
    },
    AnnullaInvitoGruppo {
        richiesta: RichiestaId,
        group_id: GroupId,
        destinatario: TacitusId,
    },
    RispondiInvitoGruppo {
        richiesta: RichiestaId,
        group_id: GroupId,
        accettato: bool,
    },
    RimuoviMembroGruppo {
        richiesta: RichiestaId,
        group_id: GroupId,
        destinatario: TacitusId,
        epoca: u64,
        firma: Vec<u8>,
    },
    EliminaGruppo {
        richiesta: RichiestaId,
        group_id: GroupId,
        firma: Vec<u8>,
    },
    AbbandonaGruppo {
        richiesta: RichiestaId,
        group_id: GroupId,
    },
    InstradaPairwiseGruppo {
        richiesta: RichiestaId,
        group_id: GroupId,
        destinatario: TacitusId,
        destinatario_device_id: Option<DeviceId>,
        tipo: TipoPayloadPairwiseGruppo,
        corpo: CorpoCifrato,
    },
    InstradaMessaggioGruppo {
        richiesta: RichiestaId,
        group_id: GroupId,
        corpo: CorpoCifrato,
    },
    IscriviPush {
        richiesta: RichiestaId,
        endpoint: String,
        p256dh: String,
        auth: String,
    },
    DisiscriviPush {
        richiesta: RichiestaId,
        endpoint: String,
    },
    RegistraPasskey {
        richiesta: RichiestaId,
        passkey: PasskeyIdentita,
    },
    AutorizzaDispositivo {
        richiesta: RichiestaId,
        certificato: CertificatoDispositivo,
        key_bundle: Option<String>,
    },
    RevocaDispositivo {
        richiesta: RichiestaId,
        revoca: RevocaDispositivo,
    },
    ElencaDispositivi {
        richiesta: RichiestaId,
    },
    InstradaSyncDispositivo {
        richiesta: RichiestaId,
        destinatario_device_id: Option<DeviceId>,
        tipo: TipoSyncDispositivo,
        corpo: CorpoCifrato,
    },
    AggiornaNickname {
        richiesta: Option<RichiestaId>,
        nickname: Nickname,
        updated_at: u64,
        firma: Vec<u8>,
    },
    InvitaChiamata {
        richiesta: RichiestaId,
        destinatario: TacitusId,
        call_id: CallId,
        video: bool,
        corpo: CorpoCifrato,
    },
    AccettaChiamata {
        richiesta: RichiestaId,
        destinatario: TacitusId,
        destinatario_device_id: Option<DeviceId>,
        call_id: CallId,
        video: bool,
        corpo: CorpoCifrato,
    },
    InviaIceChiamata {
        richiesta: RichiestaId,
        destinatario: TacitusId,
        destinatario_device_id: Option<DeviceId>,
        call_id: CallId,
        corpo: CorpoCifrato,
    },
    ChiudiChiamata {
        richiesta: RichiestaId,
        destinatario: TacitusId,
        destinatario_device_id: Option<DeviceId>,
        call_id: CallId,
        motivo: MotivoFineChiamata,
    },
    AggiornaStatoMediaChiamata {
        richiesta: RichiestaId,
        destinatario: TacitusId,
        destinatario_device_id: Option<DeviceId>,
        call_id: CallId,
        corpo: CorpoCifrato,
    },
    UniscitiChiamataGruppo {
        richiesta: RichiestaId,
        group_id: GroupId,
        video: bool,
    },
    LasciaChiamataGruppo {
        richiesta: RichiestaId,
        group_id: GroupId,
    },
    SegnalaChiamataGruppo {
        richiesta: RichiestaId,
        group_id: GroupId,
        destinatario: TacitusId,
        destinatario_device_id: Option<DeviceId>,
        tipo: TipoSegnaleChiamataGruppo,
        corpo: CorpoCifrato,
    },
}

impl FrameClient {
    pub fn richiesta(&self) -> Option<&RichiestaId> {
        match self {
            Self::SincronizzaRiconnessioni { richiesta, .. }
            | Self::CreaIntento { richiesta, .. }
            | Self::AnnullaIntento { richiesta, .. }
            | Self::InviaRichiestaContatto { richiesta, .. }
            | Self::AnnullaRichiestaContatto { richiesta, .. }
            | Self::RispondiRichiestaContatto { richiesta, .. }
            | Self::RimuoviContatto { richiesta, .. }
            | Self::Blocca { richiesta, .. }
            | Self::Sblocca { richiesta, .. }
            | Self::Instrada { richiesta, .. }
            | Self::UniscitiAlGruppo { richiesta, .. }
            | Self::InviaInvitoGruppo { richiesta, .. }
            | Self::AnnullaInvitoGruppo { richiesta, .. }
            | Self::RispondiInvitoGruppo { richiesta, .. }
            | Self::RimuoviMembroGruppo { richiesta, .. }
            | Self::EliminaGruppo { richiesta, .. }
            | Self::AbbandonaGruppo { richiesta, .. }
            | Self::InstradaPairwiseGruppo { richiesta, .. }
            | Self::InstradaMessaggioGruppo { richiesta, .. }
            | Self::IscriviPush { richiesta, .. }
            | Self::DisiscriviPush { richiesta, .. }
            | Self::RegistraPasskey { richiesta, .. }
            | Self::AutorizzaDispositivo { richiesta, .. }
            | Self::RevocaDispositivo { richiesta, .. }
            | Self::ElencaDispositivi { richiesta, .. }
            | Self::InstradaSyncDispositivo { richiesta, .. }
            | Self::InvitaChiamata { richiesta, .. }
            | Self::AccettaChiamata { richiesta, .. }
            | Self::InviaIceChiamata { richiesta, .. }
            | Self::ChiudiChiamata { richiesta, .. }
            | Self::AggiornaStatoMediaChiamata { richiesta, .. }
            | Self::UniscitiChiamataGruppo { richiesta, .. }
            | Self::LasciaChiamataGruppo { richiesta, .. }
            | Self::SegnalaChiamataGruppo { richiesta, .. } => Some(richiesta),
            Self::AggiornaNickname { richiesta, .. } => richiesta.as_ref(),
            Self::RispostaAutenticazione { .. } | Self::SincronizzaBlocchi { .. } => None,
        }
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct VoceRiconnessioneWire {
    tacitus_id: String,
    nickname: String,
    public_key: String,
    signature: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RevocaGruppoIngressoWire {
    target_id: String,
    epoch: u64,
    revocation_signature: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
enum RispostaRichiestaContattoWire {
    Accept,
    Decline,
    Block,
}

impl From<RispostaRichiestaContattoWire> for RispostaRichiestaContatto {
    fn from(value: RispostaRichiestaContattoWire) -> Self {
        match value {
            RispostaRichiestaContattoWire::Accept => Self::Accetta,
            RispostaRichiestaContattoWire::Decline => Self::Rifiuta,
            RispostaRichiestaContattoWire::Block => Self::Blocca,
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
enum TipoPayloadPairwiseGruppoWire {
    Handshake,
    SenderKey,
}

impl From<TipoPayloadPairwiseGruppoWire> for TipoPayloadPairwiseGruppo {
    fn from(value: TipoPayloadPairwiseGruppoWire) -> Self {
        match value {
            TipoPayloadPairwiseGruppoWire::Handshake => Self::Handshake,
            TipoPayloadPairwiseGruppoWire::SenderKey => Self::SenderKey,
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
enum MotivoHangupWire {
    Hangup,
    Decline,
    Busy,
    Timeout,
}

impl From<MotivoHangupWire> for MotivoFineChiamata {
    fn from(value: MotivoHangupWire) -> Self {
        match value {
            MotivoHangupWire::Hangup => Self::Hangup,
            MotivoHangupWire::Decline => Self::Decline,
            MotivoHangupWire::Busy => Self::Busy,
            MotivoHangupWire::Timeout => Self::Timeout,
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
enum TipoSegnaleChiamataGruppoWire {
    Offer,
    Answer,
    Ice,
    MediaKey,
    MediaState,
}

impl From<TipoSegnaleChiamataGruppoWire> for TipoSegnaleChiamataGruppo {
    fn from(value: TipoSegnaleChiamataGruppoWire) -> Self {
        match value {
            TipoSegnaleChiamataGruppoWire::Offer => Self::Offer,
            TipoSegnaleChiamataGruppoWire::Answer => Self::Answer,
            TipoSegnaleChiamataGruppoWire::Ice => Self::Ice,
            TipoSegnaleChiamataGruppoWire::MediaKey => Self::MediaKey,
            TipoSegnaleChiamataGruppoWire::MediaState => Self::MediaState,
        }
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PushKeysWire {
    p256dh: String,
    auth: String,
}

#[derive(Deserialize)]
#[serde(tag = "type", deny_unknown_fields)]
enum FrameClientWire {
    #[serde(rename = "auth.respond")]
    RispostaAutenticazione {
        v: u8,
        nickname: String,
        #[serde(default)]
        identity_nickname: Option<String>,
        public_key: String,
        signature: String,
        #[serde(default)]
        features: Vec<String>,
        #[serde(default)]
        device_id: Option<String>,
        #[serde(default)]
        label: Option<String>,
        #[serde(default)]
        tacitus_id: Option<String>,
    },
    #[serde(rename = "contact.blocks.sync")]
    SincronizzaBlocchi { v: u8, tacitus_ids: Vec<String> },
    #[serde(rename = "contact.reconnect.sync")]
    SincronizzaRiconnessioni {
        v: u8,
        request_id: String,
        contacts: Vec<VoceRiconnessioneWire>,
    },
    #[serde(rename = "contact.add")]
    CreaIntento {
        v: u8,
        request_id: String,
        tacitus_id: String,
    },
    #[serde(rename = "contact.cancel")]
    AnnullaIntento {
        v: u8,
        request_id: String,
        tacitus_id: String,
    },
    #[serde(rename = "contact.request")]
    InviaRichiestaContatto {
        v: u8,
        request_id: String,
        tacitus_id: String,
        pow_nonce: u64,
    },
    #[serde(rename = "contact.request.cancel")]
    AnnullaRichiestaContatto {
        v: u8,
        request_id: String,
        tacitus_id: String,
    },
    #[serde(rename = "contact.request.respond")]
    RispondiRichiestaContatto {
        v: u8,
        request_id: String,
        tacitus_id: String,
        action: RispostaRichiestaContattoWire,
    },
    #[serde(rename = "contact.remove")]
    RimuoviContatto {
        v: u8,
        request_id: String,
        tacitus_id: String,
    },
    #[serde(rename = "contact.block")]
    Blocca {
        v: u8,
        request_id: String,
        tacitus_id: String,
    },
    #[serde(rename = "contact.unblock")]
    Sblocca {
        v: u8,
        request_id: String,
        tacitus_id: String,
    },
    #[serde(rename = "handshake.send")]
    InviaHandshake {
        v: u8,
        request_id: String,
        to_id: String,
        #[serde(default)]
        to_device_id: Option<String>,
        body: String,
    },
    #[serde(rename = "message.send")]
    InviaMessaggio {
        v: u8,
        request_id: String,
        to_id: String,
        #[serde(default)]
        to_device_id: Option<String>,
        body: String,
    },
    #[serde(rename = "group.join")]
    UniscitiAlGruppo {
        v: u8,
        request_id: String,
        group_id: String,
        group_name: String,
        creator_id: String,
        creator_nickname: String,
        #[serde(default)]
        creator_identity_nickname: Option<String>,
        creator_public_key: String,
        member_epoch: u64,
        member_signature: String,
        #[serde(default)]
        revocations: Vec<RevocaGruppoIngressoWire>,
    },
    #[serde(rename = "group.invite.send")]
    InviaInvitoGruppo {
        v: u8,
        request_id: String,
        group_id: String,
        group_name: String,
        target_id: String,
        creator_nickname: String,
        #[serde(default)]
        creator_identity_nickname: Option<String>,
        creator_public_key: String,
        member_epoch: u64,
        member_signature: String,
    },
    #[serde(rename = "group.invite.cancel")]
    AnnullaInvitoGruppo {
        v: u8,
        request_id: String,
        group_id: String,
        target_id: String,
    },
    #[serde(rename = "group.invite.respond")]
    RispondiInvitoGruppo {
        v: u8,
        request_id: String,
        group_id: String,
        accepted: bool,
    },
    #[serde(rename = "group.member.remove")]
    RimuoviMembroGruppo {
        v: u8,
        request_id: String,
        group_id: String,
        target_id: String,
        epoch: u64,
        revocation_signature: String,
    },
    #[serde(rename = "group.delete")]
    EliminaGruppo {
        v: u8,
        request_id: String,
        group_id: String,
        dissolution_signature: String,
    },
    #[serde(rename = "group.leave")]
    AbbandonaGruppo {
        v: u8,
        request_id: String,
        group_id: String,
    },
    #[serde(rename = "group.pairwise.send")]
    InstradaPairwiseGruppo {
        v: u8,
        request_id: String,
        group_id: String,
        to_id: String,
        #[serde(default)]
        to_device_id: Option<String>,
        kind: TipoPayloadPairwiseGruppoWire,
        body: String,
    },
    #[serde(rename = "group.message.send")]
    InstradaMessaggioGruppo {
        v: u8,
        request_id: String,
        group_id: String,
        body: String,
    },
    #[serde(rename = "push.subscribe")]
    IscriviPush {
        v: u8,
        request_id: String,
        endpoint: String,
        #[serde(default)]
        p256dh: Option<String>,
        #[serde(default)]
        auth: Option<String>,
        #[serde(default)]
        keys: Option<PushKeysWire>,
    },
    #[serde(rename = "push.unsubscribe")]
    DisiscriviPush {
        v: u8,
        request_id: String,
        endpoint: String,
    },
    #[serde(rename = "device.passkey.register")]
    RegistraPasskey {
        v: u8,
        request_id: String,
        credential_id: String,
        public_key: String,
        rp_id: String,
    },
    #[serde(rename = "device.authorize")]
    AutorizzaDispositivo {
        v: u8,
        request_id: String,
        device_id: String,
        label: String,
        device_public_key: String,
        epoch: u64,
        auth_kind: String,
        signature: String,
        #[serde(default)]
        authenticator_data: Option<String>,
        #[serde(default)]
        client_data_json: Option<String>,
        #[serde(default)]
        key_bundle: Option<String>,
    },
    #[serde(rename = "device.revoke")]
    RevocaDispositivo {
        v: u8,
        request_id: String,
        target_device_id: String,
        epoch: u64,
        auth_kind: String,
        signature: String,
        #[serde(default)]
        authenticator_data: Option<String>,
        #[serde(default)]
        client_data_json: Option<String>,
    },
    #[serde(rename = "device.list")]
    ElencaDispositivi { v: u8, request_id: String },
    #[serde(rename = "device.sync.send")]
    InstradaSyncDispositivo {
        v: u8,
        request_id: String,
        #[serde(default)]
        to_device_id: Option<String>,
        sync_kind: String,
        body: String,
    },
    #[serde(rename = "identity.nickname.update")]
    AggiornaNickname {
        v: u8,
        #[serde(default)]
        request_id: Option<String>,
        nickname: String,
        updated_at: u64,
        signature: String,
    },
    #[serde(rename = "call.invite")]
    InvitaChiamata {
        v: u8,
        request_id: String,
        to_id: String,
        call_id: String,
        video: bool,
        body: String,
    },
    #[serde(rename = "call.accept")]
    AccettaChiamata {
        v: u8,
        request_id: String,
        to_id: String,
        #[serde(default)]
        to_device_id: Option<String>,
        call_id: String,
        video: bool,
        body: String,
    },
    #[serde(rename = "call.ice")]
    InviaIceChiamata {
        v: u8,
        request_id: String,
        to_id: String,
        #[serde(default)]
        to_device_id: Option<String>,
        call_id: String,
        body: String,
    },
    #[serde(rename = "call.hangup")]
    ChiudiChiamata {
        v: u8,
        request_id: String,
        to_id: String,
        #[serde(default)]
        to_device_id: Option<String>,
        call_id: String,
        reason: MotivoHangupWire,
    },
    #[serde(rename = "call.media_state")]
    AggiornaStatoMediaChiamata {
        v: u8,
        request_id: String,
        to_id: String,
        #[serde(default)]
        to_device_id: Option<String>,
        call_id: String,
        body: String,
    },
    #[serde(rename = "group.call.join")]
    UniscitiChiamataGruppo {
        v: u8,
        request_id: String,
        group_id: String,
        video: bool,
    },
    #[serde(rename = "group.call.leave")]
    LasciaChiamataGruppo {
        v: u8,
        request_id: String,
        group_id: String,
    },
    #[serde(rename = "group.call.signal")]
    SegnalaChiamataGruppo {
        v: u8,
        request_id: String,
        group_id: String,
        to_id: String,
        #[serde(default)]
        to_device_id: Option<String>,
        signal_kind: TipoSegnaleChiamataGruppoWire,
        body: String,
    },
}

impl FrameClientWire {
    fn versione(&self) -> u8 {
        match self {
            Self::RispostaAutenticazione { v, .. }
            | Self::SincronizzaBlocchi { v, .. }
            | Self::SincronizzaRiconnessioni { v, .. }
            | Self::CreaIntento { v, .. }
            | Self::AnnullaIntento { v, .. }
            | Self::InviaRichiestaContatto { v, .. }
            | Self::AnnullaRichiestaContatto { v, .. }
            | Self::RispondiRichiestaContatto { v, .. }
            | Self::RimuoviContatto { v, .. }
            | Self::Blocca { v, .. }
            | Self::Sblocca { v, .. }
            | Self::InviaHandshake { v, .. }
            | Self::InviaMessaggio { v, .. }
            | Self::UniscitiAlGruppo { v, .. }
            | Self::InviaInvitoGruppo { v, .. }
            | Self::AnnullaInvitoGruppo { v, .. }
            | Self::RispondiInvitoGruppo { v, .. }
            | Self::RimuoviMembroGruppo { v, .. }
            | Self::EliminaGruppo { v, .. }
            | Self::AbbandonaGruppo { v, .. }
            | Self::InstradaPairwiseGruppo { v, .. }
            | Self::InstradaMessaggioGruppo { v, .. }
            | Self::IscriviPush { v, .. }
            | Self::DisiscriviPush { v, .. }
            | Self::RegistraPasskey { v, .. }
            | Self::AutorizzaDispositivo { v, .. }
            | Self::RevocaDispositivo { v, .. }
            | Self::ElencaDispositivi { v, .. }
            | Self::InstradaSyncDispositivo { v, .. }
            | Self::AggiornaNickname { v, .. }
            | Self::InvitaChiamata { v, .. }
            | Self::AccettaChiamata { v, .. }
            | Self::InviaIceChiamata { v, .. }
            | Self::ChiudiChiamata { v, .. }
            | Self::AggiornaStatoMediaChiamata { v, .. }
            | Self::UniscitiChiamataGruppo { v, .. }
            | Self::LasciaChiamataGruppo { v, .. }
            | Self::SegnalaChiamataGruppo { v, .. } => *v,
        }
    }
}

pub fn parse_frame_client(value: &str) -> Result<FrameClient, ErroreFrame> {
    let wire: FrameClientWire = serde_json::from_str(value).map_err(|_| ErroreFrame::NonValido)?;
    if wire.versione() != VERSIONE_PROTOCOLLO {
        return Err(ErroreFrame::VersioneNonSupportata);
    }
    match wire {
        FrameClientWire::RispostaAutenticazione {
            nickname,
            identity_nickname,
            public_key,
            signature,
            features,
            device_id,
            label,
            tacitus_id,
            ..
        } => Ok(FrameClient::RispostaAutenticazione {
            nickname,
            identity_nickname,
            chiave_pubblica: public_key,
            firma: signature,
            features: valida_features(features)?,
            device_id: device_id
                .as_deref()
                .map(|raw| DeviceId::parse(raw).map_err(|_| ErroreFrame::NonValido))
                .transpose()?,
            label: label
                .as_deref()
                .map(|raw| valida_etichetta_dispositivo(raw).map_err(|_| ErroreFrame::NonValido))
                .transpose()?,
            tacitus_id: tacitus_id.map(parse_tacitus_id).transpose()?,
        }),
        FrameClientWire::SincronizzaBlocchi { tacitus_ids, .. } => {
            if tacitus_ids.len() > MASSIMO_BLOCCHI_PER_IDENTITA {
                return Err(ErroreFrame::NonValido);
            }
            let blocchi = tacitus_ids
                .into_iter()
                .map(|id| TacitusId::from_str(&id).map_err(|_| ErroreFrame::NonValido))
                .collect::<Result<Vec<_>, _>>()?;
            Ok(FrameClient::SincronizzaBlocchi { blocchi })
        }
        FrameClientWire::SincronizzaRiconnessioni {
            request_id,
            contacts,
            ..
        } => {
            let richiesta = parse_richiesta(request_id)?;
            if contacts.len() > MASSIMO_INTENTI_RICONNESSIONE {
                return Err(ErroreFrame::NonValido);
            }
            let mut contatti = Vec::with_capacity(contacts.len());
            let mut scartate = 0_usize;
            for voce in contacts {
                match parse_ricevuta_riconnessione(&voce) {
                    Ok(ricevuta) => contatti.push(ricevuta),
                    Err(_) => scartate += 1,
                }
            }
            Ok(FrameClient::SincronizzaRiconnessioni {
                richiesta,
                contatti,
                scartate,
            })
        }
        FrameClientWire::CreaIntento {
            request_id,
            tacitus_id,
            ..
        } => Ok(FrameClient::CreaIntento {
            richiesta: parse_richiesta(request_id)?,
            destinatario: parse_tacitus_id(tacitus_id)?,
        }),
        FrameClientWire::AnnullaIntento {
            request_id,
            tacitus_id,
            ..
        } => Ok(FrameClient::AnnullaIntento {
            richiesta: parse_richiesta(request_id)?,
            destinatario: parse_tacitus_id(tacitus_id)?,
        }),
        FrameClientWire::InviaRichiestaContatto {
            request_id,
            tacitus_id,
            pow_nonce,
            ..
        } => Ok(FrameClient::InviaRichiestaContatto {
            richiesta: parse_richiesta(request_id)?,
            destinatario: parse_tacitus_id(tacitus_id)?,
            pow_nonce,
        }),
        FrameClientWire::AnnullaRichiestaContatto {
            request_id,
            tacitus_id,
            ..
        } => Ok(FrameClient::AnnullaRichiestaContatto {
            richiesta: parse_richiesta(request_id)?,
            destinatario: parse_tacitus_id(tacitus_id)?,
        }),
        FrameClientWire::RispondiRichiestaContatto {
            request_id,
            tacitus_id,
            action,
            ..
        } => Ok(FrameClient::RispondiRichiestaContatto {
            richiesta: parse_richiesta(request_id)?,
            mittente_richiesta: parse_tacitus_id(tacitus_id)?,
            azione: action.into(),
        }),
        FrameClientWire::RimuoviContatto {
            request_id,
            tacitus_id,
            ..
        } => Ok(FrameClient::RimuoviContatto {
            richiesta: parse_richiesta(request_id)?,
            destinatario: parse_tacitus_id(tacitus_id)?,
        }),
        FrameClientWire::Blocca {
            request_id,
            tacitus_id,
            ..
        } => Ok(FrameClient::Blocca {
            richiesta: parse_richiesta(request_id)?,
            destinatario: parse_tacitus_id(tacitus_id)?,
        }),
        FrameClientWire::Sblocca {
            request_id,
            tacitus_id,
            ..
        } => Ok(FrameClient::Sblocca {
            richiesta: parse_richiesta(request_id)?,
            destinatario: parse_tacitus_id(tacitus_id)?,
        }),
        FrameClientWire::InviaHandshake {
            request_id,
            to_id,
            to_device_id,
            body,
            ..
        } => parse_payload(
            request_id,
            to_id,
            to_device_id,
            body,
            TipoPayload::Handshake,
        ),
        FrameClientWire::InviaMessaggio {
            request_id,
            to_id,
            to_device_id,
            body,
            ..
        } => parse_payload(
            request_id,
            to_id,
            to_device_id,
            body,
            TipoPayload::Messaggio,
        ),
        FrameClientWire::UniscitiAlGruppo {
            request_id,
            group_id,
            group_name,
            creator_id,
            creator_nickname,
            creator_identity_nickname,
            creator_public_key,
            member_epoch,
            member_signature,
            revocations,
            ..
        } => {
            if member_epoch == 0 || revocations.len() > MASSIME_REVOCHE_PER_GRUPPO {
                return Err(ErroreFrame::NonValido);
            }
            let revoche = revocations
                .into_iter()
                .map(parse_revoca_gruppo)
                .collect::<Result<Vec<_>, _>>()?;
            Ok(FrameClient::UniscitiAlGruppo {
                richiesta: parse_richiesta(request_id)?,
                group_id: parse_group_id(group_id)?,
                nome: parse_group_name(group_name)?,
                creatore_id: parse_tacitus_id(creator_id)?,
                creatore_nickname: creator_nickname,
                creatore_identity_nickname: creator_identity_nickname,
                creatore_chiave_pubblica: decodifica_chiave_pubblica(&creator_public_key)?,
                epoca: member_epoch,
                firma: decodifica_firma(&member_signature)?,
                revoche,
            })
        }
        FrameClientWire::InviaInvitoGruppo {
            request_id,
            group_id,
            group_name,
            target_id,
            creator_nickname,
            creator_identity_nickname,
            creator_public_key,
            member_epoch,
            member_signature,
            ..
        } => {
            if member_epoch == 0 {
                return Err(ErroreFrame::NonValido);
            }
            Ok(FrameClient::InviaInvitoGruppo {
                richiesta: parse_richiesta(request_id)?,
                group_id: parse_group_id(group_id)?,
                nome: parse_group_name(group_name)?,
                destinatario: parse_tacitus_id(target_id)?,
                creatore_nickname: creator_nickname,
                creatore_identity_nickname: creator_identity_nickname,
                creatore_chiave_pubblica: decodifica_chiave_pubblica(&creator_public_key)?,
                epoca: member_epoch,
                firma: decodifica_firma(&member_signature)?,
            })
        }
        FrameClientWire::AnnullaInvitoGruppo {
            request_id,
            group_id,
            target_id,
            ..
        } => Ok(FrameClient::AnnullaInvitoGruppo {
            richiesta: parse_richiesta(request_id)?,
            group_id: parse_group_id(group_id)?,
            destinatario: parse_tacitus_id(target_id)?,
        }),
        FrameClientWire::RispondiInvitoGruppo {
            request_id,
            group_id,
            accepted,
            ..
        } => Ok(FrameClient::RispondiInvitoGruppo {
            richiesta: parse_richiesta(request_id)?,
            group_id: parse_group_id(group_id)?,
            accettato: accepted,
        }),
        FrameClientWire::RimuoviMembroGruppo {
            request_id,
            group_id,
            target_id,
            epoch,
            revocation_signature,
            ..
        } => {
            if epoch == 0 {
                return Err(ErroreFrame::NonValido);
            }
            Ok(FrameClient::RimuoviMembroGruppo {
                richiesta: parse_richiesta(request_id)?,
                group_id: parse_group_id(group_id)?,
                destinatario: parse_tacitus_id(target_id)?,
                epoca: epoch,
                firma: decodifica_firma(&revocation_signature)?,
            })
        }
        FrameClientWire::EliminaGruppo {
            request_id,
            group_id,
            dissolution_signature,
            ..
        } => Ok(FrameClient::EliminaGruppo {
            richiesta: parse_richiesta(request_id)?,
            group_id: parse_group_id(group_id)?,
            firma: decodifica_firma(&dissolution_signature)?,
        }),
        FrameClientWire::AbbandonaGruppo {
            request_id,
            group_id,
            ..
        } => Ok(FrameClient::AbbandonaGruppo {
            richiesta: parse_richiesta(request_id)?,
            group_id: parse_group_id(group_id)?,
        }),
        FrameClientWire::InstradaPairwiseGruppo {
            request_id,
            group_id,
            to_id,
            to_device_id,
            kind,
            body,
            ..
        } => {
            let destinatario_device_id = to_device_id
                .as_deref()
                .map(|raw| DeviceId::parse(raw).map_err(|_| ErroreFrame::NonValido))
                .transpose()?;
            Ok(FrameClient::InstradaPairwiseGruppo {
                richiesta: parse_richiesta(request_id)?,
                group_id: parse_group_id(group_id)?,
                destinatario: parse_tacitus_id(to_id)?,
                destinatario_device_id,
                tipo: kind.into(),
                corpo: parse_corpo(body)?,
            })
        }
        FrameClientWire::InstradaMessaggioGruppo {
            request_id,
            group_id,
            body,
            ..
        } => Ok(FrameClient::InstradaMessaggioGruppo {
            richiesta: parse_richiesta(request_id)?,
            group_id: parse_group_id(group_id)?,
            corpo: parse_corpo(body)?,
        }),
        FrameClientWire::IscriviPush {
            request_id,
            endpoint,
            p256dh,
            auth,
            keys,
            ..
        } => {
            let (p256dh, auth) = match (keys, p256dh, auth) {
                (Some(k), None, None) => (k.p256dh, k.auth),
                (None, Some(p), Some(a)) => (p, a),
                _ => return Err(ErroreFrame::NonValido),
            };
            Ok(FrameClient::IscriviPush {
                richiesta: parse_richiesta(request_id)?,
                endpoint,
                p256dh,
                auth,
            })
        }
        FrameClientWire::DisiscriviPush {
            request_id,
            endpoint,
            ..
        } => Ok(FrameClient::DisiscriviPush {
            richiesta: parse_richiesta(request_id)?,
            endpoint,
        }),
        FrameClientWire::RegistraPasskey {
            request_id,
            credential_id,
            public_key,
            rp_id,
            ..
        } => {
            let pk = decodifica_chiave_pubblica(&public_key)?;
            let passkey = PasskeyIdentita::new(credential_id, pk, rp_id)
                .map_err(|_| ErroreFrame::NonValido)?;
            Ok(FrameClient::RegistraPasskey {
                richiesta: parse_richiesta(request_id)?,
                passkey,
            })
        }
        FrameClientWire::AutorizzaDispositivo {
            request_id,
            device_id,
            label,
            device_public_key,
            epoch,
            auth_kind,
            signature,
            authenticator_data,
            client_data_json,
            key_bundle,
            ..
        } => {
            if epoch == 0 {
                return Err(ErroreFrame::NonValido);
            }
            let key_bundle = match key_bundle {
                Some(bundle) if bundle.is_empty() => return Err(ErroreFrame::NonValido),
                Some(bundle) if bundle.len() > MAX_PAIRING_KEY_BUNDLE_BYTES => {
                    return Err(ErroreFrame::DatiTroppoGrandi);
                }
                other => other,
            };
            let device_id = DeviceId::parse(&device_id).map_err(|_| ErroreFrame::NonValido)?;
            let label = valida_etichetta_dispositivo(&label).map_err(|_| ErroreFrame::NonValido)?;
            let device_public_key = decodifica_chiave_pubblica(&device_public_key)?;
            let autorizzazione = parse_firma_autorizzazione(
                &auth_kind,
                &signature,
                authenticator_data.as_deref(),
                client_data_json.as_deref(),
            )?;
            Ok(FrameClient::AutorizzaDispositivo {
                richiesta: parse_richiesta(request_id)?,
                certificato: CertificatoDispositivo {
                    device_id,
                    label,
                    device_public_key,
                    epoch,
                    autorizzazione,
                },
                key_bundle,
            })
        }
        FrameClientWire::RevocaDispositivo {
            request_id,
            target_device_id,
            epoch,
            auth_kind,
            signature,
            authenticator_data,
            client_data_json,
            ..
        } => {
            if epoch == 0 {
                return Err(ErroreFrame::NonValido);
            }
            let target_device_id =
                DeviceId::parse(&target_device_id).map_err(|_| ErroreFrame::NonValido)?;
            let autorizzazione = parse_firma_autorizzazione(
                &auth_kind,
                &signature,
                authenticator_data.as_deref(),
                client_data_json.as_deref(),
            )?;
            Ok(FrameClient::RevocaDispositivo {
                richiesta: parse_richiesta(request_id)?,
                revoca: RevocaDispositivo {
                    target_device_id,
                    epoch,
                    autorizzazione,
                },
            })
        }
        FrameClientWire::ElencaDispositivi { request_id, .. } => {
            Ok(FrameClient::ElencaDispositivi {
                richiesta: parse_richiesta(request_id)?,
            })
        }
        FrameClientWire::InstradaSyncDispositivo {
            request_id,
            to_device_id,
            sync_kind,
            body,
            ..
        } => {
            let destinatario_device_id = to_device_id
                .as_deref()
                .map(|raw| DeviceId::parse(raw).map_err(|_| ErroreFrame::NonValido))
                .transpose()?;
            let tipo = TipoSyncDispositivo::parse(&sync_kind).ok_or(ErroreFrame::NonValido)?;
            Ok(FrameClient::InstradaSyncDispositivo {
                richiesta: parse_richiesta(request_id)?,
                destinatario_device_id,
                tipo,
                corpo: parse_corpo(body)?,
            })
        }
        FrameClientWire::AggiornaNickname {
            request_id,
            nickname,
            updated_at,
            signature,
            ..
        } => {
            if !(1..=MAX_SAFE_INTEGER).contains(&updated_at) {
                return Err(ErroreFrame::NonValido);
            }
            let nickname = Nickname::parse(&nickname).map_err(|_| ErroreFrame::NonValido)?;
            let firma = decodifica_firma(&signature)?;
            Ok(FrameClient::AggiornaNickname {
                richiesta: request_id.map(parse_richiesta).transpose()?,
                nickname,
                updated_at,
                firma,
            })
        }
        FrameClientWire::InvitaChiamata {
            request_id,
            to_id,
            call_id,
            video,
            body,
            ..
        } => Ok(FrameClient::InvitaChiamata {
            richiesta: parse_richiesta(request_id)?,
            destinatario: parse_tacitus_id(to_id)?,
            call_id: parse_call_id(call_id)?,
            video,
            corpo: parse_corpo(body)?,
        }),
        FrameClientWire::AccettaChiamata {
            request_id,
            to_id,
            to_device_id,
            call_id,
            video,
            body,
            ..
        } => Ok(FrameClient::AccettaChiamata {
            richiesta: parse_richiesta(request_id)?,
            destinatario: parse_tacitus_id(to_id)?,
            destinatario_device_id: parse_optional_device_id(to_device_id)?,
            call_id: parse_call_id(call_id)?,
            video,
            corpo: parse_corpo(body)?,
        }),
        FrameClientWire::InviaIceChiamata {
            request_id,
            to_id,
            to_device_id,
            call_id,
            body,
            ..
        } => Ok(FrameClient::InviaIceChiamata {
            richiesta: parse_richiesta(request_id)?,
            destinatario: parse_tacitus_id(to_id)?,
            destinatario_device_id: parse_optional_device_id(to_device_id)?,
            call_id: parse_call_id(call_id)?,
            corpo: parse_corpo(body)?,
        }),
        FrameClientWire::ChiudiChiamata {
            request_id,
            to_id,
            to_device_id,
            call_id,
            reason,
            ..
        } => Ok(FrameClient::ChiudiChiamata {
            richiesta: parse_richiesta(request_id)?,
            destinatario: parse_tacitus_id(to_id)?,
            destinatario_device_id: parse_optional_device_id(to_device_id)?,
            call_id: parse_call_id(call_id)?,
            motivo: reason.into(),
        }),
        FrameClientWire::AggiornaStatoMediaChiamata {
            request_id,
            to_id,
            to_device_id,
            call_id,
            body,
            ..
        } => Ok(FrameClient::AggiornaStatoMediaChiamata {
            richiesta: parse_richiesta(request_id)?,
            destinatario: parse_tacitus_id(to_id)?,
            destinatario_device_id: parse_optional_device_id(to_device_id)?,
            call_id: parse_call_id(call_id)?,
            corpo: parse_corpo(body)?,
        }),
        FrameClientWire::UniscitiChiamataGruppo {
            request_id,
            group_id,
            video,
            ..
        } => Ok(FrameClient::UniscitiChiamataGruppo {
            richiesta: parse_richiesta(request_id)?,
            group_id: parse_group_id(group_id)?,
            video,
        }),
        FrameClientWire::LasciaChiamataGruppo {
            request_id,
            group_id,
            ..
        } => Ok(FrameClient::LasciaChiamataGruppo {
            richiesta: parse_richiesta(request_id)?,
            group_id: parse_group_id(group_id)?,
        }),
        FrameClientWire::SegnalaChiamataGruppo {
            request_id,
            group_id,
            to_id,
            to_device_id,
            signal_kind,
            body,
            ..
        } => Ok(FrameClient::SegnalaChiamataGruppo {
            richiesta: parse_richiesta(request_id)?,
            group_id: parse_group_id(group_id)?,
            destinatario: parse_tacitus_id(to_id)?,
            destinatario_device_id: parse_optional_device_id(to_device_id)?,
            tipo: signal_kind.into(),
            corpo: parse_corpo(body)?,
        }),
    }
}

fn decodifica_chiave_pubblica(chiave_b64: &str) -> Result<Vec<u8>, ErroreFrame> {
    if chiave_b64.len() > MASSIMA_LUNGHEZZA_BASE64_BREVE {
        return Err(ErroreFrame::NonValido);
    }
    URL_SAFE_NO_PAD
        .decode(chiave_b64)
        .map_err(|_| ErroreFrame::NonValido)
}

fn decodifica_firma(firma_b64: &str) -> Result<Vec<u8>, ErroreFrame> {
    if firma_b64.len() > MASSIMA_LUNGHEZZA_BASE64_BREVE {
        return Err(ErroreFrame::NonValido);
    }
    let firma = URL_SAFE_NO_PAD
        .decode(firma_b64)
        .map_err(|_| ErroreFrame::NonValido)?;
    if firma.len() != 64 {
        return Err(ErroreFrame::NonValido);
    }
    Ok(firma)
}

fn parse_revoca_gruppo(wire: RevocaGruppoIngressoWire) -> Result<RevocaGruppo, ErroreFrame> {
    let destinatario = parse_tacitus_id(wire.target_id)?;
    let firma = decodifica_firma(&wire.revocation_signature)?;
    RevocaGruppo::new(destinatario, wire.epoch, firma).map_err(|_| ErroreFrame::NonValido)
}

fn parse_ricevuta_riconnessione(
    voce: &VoceRiconnessioneWire,
) -> Result<RicevutaRiconnessione, ErroreFrame> {
    let firmatario = TacitusId::from_str(&voce.tacitus_id).map_err(|_| ErroreFrame::NonValido)?;
    let chiave_pubblica = decodifica_chiave_pubblica(&voce.public_key)?;
    let firma = decodifica_firma(&voce.signature)?;
    RicevutaRiconnessione::new(firmatario, &voce.nickname, chiave_pubblica, firma)
        .map_err(|_| ErroreFrame::NonValido)
}

fn parse_firma_autorizzazione(
    auth_kind: &str,
    signature_b64: &str,
    authenticator_data_b64: Option<&str>,
    client_data_json_b64: Option<&str>,
) -> Result<FirmaAutorizzazione, ErroreFrame> {
    let firma = decodifica_bytes_b64(signature_b64, 1, 128)?;
    let authenticator_data = authenticator_data_b64
        .map(|raw| decodifica_bytes_b64(raw, 37, 1024))
        .transpose()?;
    let client_data_json = client_data_json_b64
        .map(|raw| decodifica_bytes_b64(raw, 16, 2048))
        .transpose()?;
    FirmaAutorizzazione::from_parts(auth_kind, firma, authenticator_data, client_data_json)
        .map_err(|_| ErroreFrame::NonValido)
}

fn decodifica_bytes_b64(raw: &str, min: usize, max: usize) -> Result<Vec<u8>, ErroreFrame> {
    let decoded = URL_SAFE_NO_PAD
        .decode(raw.as_bytes())
        .map_err(|_| ErroreFrame::NonValido)?;
    if decoded.len() < min || decoded.len() > max {
        return Err(ErroreFrame::NonValido);
    }
    Ok(decoded)
}

fn valida_features(features: Vec<String>) -> Result<Vec<String>, ErroreFrame> {
    if features.len() > MASSIME_FEATURE_PER_SESSIONE {
        return Err(ErroreFrame::NonValido);
    }
    let mut deduplicate = Vec::with_capacity(features.len());
    for feature in features {
        if feature.is_empty()
            || feature.len() > MASSIMA_LUNGHEZZA_FEATURE
            || !feature
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_')
        {
            return Err(ErroreFrame::NonValido);
        }
        if !deduplicate.contains(&feature) {
            deduplicate.push(feature);
        }
    }
    Ok(deduplicate)
}

fn parse_richiesta(value: String) -> Result<RichiestaId, ErroreFrame> {
    RichiestaId::new(value).map_err(|_| ErroreFrame::NonValido)
}

fn parse_tacitus_id(value: String) -> Result<TacitusId, ErroreFrame> {
    TacitusId::from_str(&value).map_err(|_| ErroreFrame::NonValido)
}

fn parse_group_id(value: String) -> Result<GroupId, ErroreFrame> {
    GroupId::from_str(&value).map_err(|_| ErroreFrame::NonValido)
}

fn parse_group_name(value: String) -> Result<NomeGruppo, ErroreFrame> {
    NomeGruppo::parse(&value).map_err(|_| ErroreFrame::NonValido)
}

fn parse_call_id(value: String) -> Result<CallId, ErroreFrame> {
    CallId::new(value).map_err(|_| ErroreFrame::NonValido)
}

fn parse_optional_device_id(value: Option<String>) -> Result<Option<DeviceId>, ErroreFrame> {
    value
        .as_deref()
        .map(|raw| DeviceId::parse(raw).map_err(|_| ErroreFrame::NonValido))
        .transpose()
}

fn parse_corpo(corpo: String) -> Result<CorpoCifrato, ErroreFrame> {
    CorpoCifrato::new(corpo).map_err(|errore| match errore {
        ErroreDatoRelay::Vuoto => ErroreFrame::NonValido,
        ErroreDatoRelay::TroppoGrande => ErroreFrame::DatiTroppoGrandi,
    })
}

fn parse_payload(
    richiesta: String,
    destinatario: String,
    destinatario_device_id: Option<String>,
    corpo: String,
    tipo: TipoPayload,
) -> Result<FrameClient, ErroreFrame> {
    let destinatario_device_id = destinatario_device_id
        .as_deref()
        .map(|raw| DeviceId::parse(raw).map_err(|_| ErroreFrame::NonValido))
        .transpose()?;
    Ok(FrameClient::Instrada {
        richiesta: parse_richiesta(richiesta)?,
        destinatario: parse_tacitus_id(destinatario)?,
        destinatario_device_id,
        tipo,
        corpo: parse_corpo(corpo)?,
    })
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ErroreFrame {
    NonValido,
    VersioneNonSupportata,
    DatiTroppoGrandi,
}

impl From<ErroreFrame> for CodiceErrore {
    fn from(errore: ErroreFrame) -> Self {
        match errore {
            ErroreFrame::NonValido | ErroreFrame::VersioneNonSupportata => Self::InvalidRequest,
            ErroreFrame::DatiTroppoGrandi => Self::PayloadTooLarge,
        }
    }
}

#[cfg(test)]
mod wire_coverage_tests {
    use super::*;

    fn wire_type_of(frame: &FrameClientWire) -> &'static str {
        match frame {
            FrameClientWire::RispostaAutenticazione { .. } => "auth.respond",
            FrameClientWire::SincronizzaBlocchi { .. } => "contact.blocks.sync",
            FrameClientWire::SincronizzaRiconnessioni { .. } => "contact.reconnect.sync",
            FrameClientWire::CreaIntento { .. } => "contact.add",
            FrameClientWire::AnnullaIntento { .. } => "contact.cancel",
            FrameClientWire::InviaRichiestaContatto { .. } => "contact.request",
            FrameClientWire::AnnullaRichiestaContatto { .. } => "contact.request.cancel",
            FrameClientWire::RispondiRichiestaContatto { .. } => "contact.request.respond",
            FrameClientWire::RimuoviContatto { .. } => "contact.remove",
            FrameClientWire::Blocca { .. } => "contact.block",
            FrameClientWire::Sblocca { .. } => "contact.unblock",
            FrameClientWire::InviaHandshake { .. } => "handshake.send",
            FrameClientWire::InviaMessaggio { .. } => "message.send",
            FrameClientWire::UniscitiAlGruppo { .. } => "group.join",
            FrameClientWire::InviaInvitoGruppo { .. } => "group.invite.send",
            FrameClientWire::AnnullaInvitoGruppo { .. } => "group.invite.cancel",
            FrameClientWire::RispondiInvitoGruppo { .. } => "group.invite.respond",
            FrameClientWire::RimuoviMembroGruppo { .. } => "group.member.remove",
            FrameClientWire::EliminaGruppo { .. } => "group.delete",
            FrameClientWire::AbbandonaGruppo { .. } => "group.leave",
            FrameClientWire::InstradaPairwiseGruppo { .. } => "group.pairwise.send",
            FrameClientWire::InstradaMessaggioGruppo { .. } => "group.message.send",
            FrameClientWire::IscriviPush { .. } => "push.subscribe",
            FrameClientWire::DisiscriviPush { .. } => "push.unsubscribe",
            FrameClientWire::RegistraPasskey { .. } => "device.passkey.register",
            FrameClientWire::AutorizzaDispositivo { .. } => "device.authorize",
            FrameClientWire::RevocaDispositivo { .. } => "device.revoke",
            FrameClientWire::ElencaDispositivi { .. } => "device.list",
            FrameClientWire::InstradaSyncDispositivo { .. } => "device.sync.send",
            FrameClientWire::AggiornaNickname { .. } => "identity.nickname.update",
            FrameClientWire::InvitaChiamata { .. } => "call.invite",
            FrameClientWire::AccettaChiamata { .. } => "call.accept",
            FrameClientWire::InviaIceChiamata { .. } => "call.ice",
            FrameClientWire::ChiudiChiamata { .. } => "call.hangup",
            FrameClientWire::AggiornaStatoMediaChiamata { .. } => "call.media_state",
            FrameClientWire::UniscitiChiamataGruppo { .. } => "group.call.join",
            FrameClientWire::LasciaChiamataGruppo { .. } => "group.call.leave",
            FrameClientWire::SegnalaChiamataGruppo { .. } => "group.call.signal",
        }
    }

    #[test]
    fn tutti_i_tipi_client_wire_sono_elencati_senza_duplicati() {
        // Given: the exhaustive list of FrameClientWire type tags
        let _exhaustive_check: fn(&FrameClientWire) -> &'static str = wire_type_of;
        let unique: std::collections::HashSet<&str> =
            TIPI_FRAME_CLIENT_WIRE.iter().copied().collect();

        // When / Then: count equals 38 with no duplicates
        assert_eq!(TIPI_FRAME_CLIENT_WIRE.len(), 38);
        assert_eq!(unique.len(), TIPI_FRAME_CLIENT_WIRE.len());
    }
}
