use serde::Deserialize;

use crate::domain::chiamate::{MotivoFineChiamata, TipoSegnaleChiamataGruppo};

use super::{
    super::{
        codec::{
            parse_call_id, parse_corpo, parse_group_id, parse_optional_device_id, parse_richiesta,
            parse_tacitus_id,
        },
        codici_errore::ErroreFrame,
    },
    FrameClient,
};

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
pub(super) struct InvitaChiamataWire {
    pub(super) v: u8,
    request_id: String,
    to_id: String,
    call_id: String,
    video: bool,
    body: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct AccettaChiamataWire {
    pub(super) v: u8,
    request_id: String,
    to_id: String,
    #[serde(default)]
    to_device_id: Option<String>,
    call_id: String,
    video: bool,
    body: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct SegnaleChiamataBodyWire {
    pub(super) v: u8,
    request_id: String,
    to_id: String,
    #[serde(default)]
    to_device_id: Option<String>,
    call_id: String,
    body: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct ChiudiChiamataWire {
    pub(super) v: u8,
    request_id: String,
    to_id: String,
    #[serde(default)]
    to_device_id: Option<String>,
    call_id: String,
    reason: MotivoHangupWire,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct UniscitiChiamataGruppoWire {
    pub(super) v: u8,
    request_id: String,
    group_id: String,
    video: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct LasciaChiamataGruppoWire {
    pub(super) v: u8,
    request_id: String,
    group_id: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct SegnalaChiamataGruppoWire {
    pub(super) v: u8,
    request_id: String,
    group_id: String,
    to_id: String,
    #[serde(default)]
    to_device_id: Option<String>,
    signal_kind: TipoSegnaleChiamataGruppoWire,
    body: String,
}

pub(super) fn parse_invita_chiamata(wire: InvitaChiamataWire) -> Result<FrameClient, ErroreFrame> {
    Ok(FrameClient::InvitaChiamata {
        richiesta: parse_richiesta(wire.request_id)?,
        destinatario: parse_tacitus_id(wire.to_id)?,
        call_id: parse_call_id(wire.call_id)?,
        video: wire.video,
        corpo: parse_corpo(wire.body)?,
    })
}

pub(super) fn parse_accetta_chiamata(
    wire: AccettaChiamataWire,
) -> Result<FrameClient, ErroreFrame> {
    Ok(FrameClient::AccettaChiamata {
        richiesta: parse_richiesta(wire.request_id)?,
        destinatario: parse_tacitus_id(wire.to_id)?,
        destinatario_device_id: parse_optional_device_id(wire.to_device_id)?,
        call_id: parse_call_id(wire.call_id)?,
        video: wire.video,
        corpo: parse_corpo(wire.body)?,
    })
}

pub(super) fn parse_invia_ice_chiamata(
    wire: SegnaleChiamataBodyWire,
) -> Result<FrameClient, ErroreFrame> {
    Ok(FrameClient::InviaIceChiamata {
        richiesta: parse_richiesta(wire.request_id)?,
        destinatario: parse_tacitus_id(wire.to_id)?,
        destinatario_device_id: parse_optional_device_id(wire.to_device_id)?,
        call_id: parse_call_id(wire.call_id)?,
        corpo: parse_corpo(wire.body)?,
    })
}

pub(super) fn parse_chiudi_chiamata(wire: ChiudiChiamataWire) -> Result<FrameClient, ErroreFrame> {
    Ok(FrameClient::ChiudiChiamata {
        richiesta: parse_richiesta(wire.request_id)?,
        destinatario: parse_tacitus_id(wire.to_id)?,
        destinatario_device_id: parse_optional_device_id(wire.to_device_id)?,
        call_id: parse_call_id(wire.call_id)?,
        motivo: wire.reason.into(),
    })
}

pub(super) fn parse_aggiorna_stato_media_chiamata(
    wire: SegnaleChiamataBodyWire,
) -> Result<FrameClient, ErroreFrame> {
    Ok(FrameClient::AggiornaStatoMediaChiamata {
        richiesta: parse_richiesta(wire.request_id)?,
        destinatario: parse_tacitus_id(wire.to_id)?,
        destinatario_device_id: parse_optional_device_id(wire.to_device_id)?,
        call_id: parse_call_id(wire.call_id)?,
        corpo: parse_corpo(wire.body)?,
    })
}

pub(super) fn parse_unisciti_chiamata_gruppo(
    wire: UniscitiChiamataGruppoWire,
) -> Result<FrameClient, ErroreFrame> {
    Ok(FrameClient::UniscitiChiamataGruppo {
        richiesta: parse_richiesta(wire.request_id)?,
        group_id: parse_group_id(wire.group_id)?,
        video: wire.video,
    })
}

pub(super) fn parse_lascia_chiamata_gruppo(
    wire: LasciaChiamataGruppoWire,
) -> Result<FrameClient, ErroreFrame> {
    Ok(FrameClient::LasciaChiamataGruppo {
        richiesta: parse_richiesta(wire.request_id)?,
        group_id: parse_group_id(wire.group_id)?,
    })
}

pub(super) fn parse_segnala_chiamata_gruppo(
    wire: SegnalaChiamataGruppoWire,
) -> Result<FrameClient, ErroreFrame> {
    Ok(FrameClient::SegnalaChiamataGruppo {
        richiesta: parse_richiesta(wire.request_id)?,
        group_id: parse_group_id(wire.group_id)?,
        destinatario: parse_tacitus_id(wire.to_id)?,
        destinatario_device_id: parse_optional_device_id(wire.to_device_id)?,
        tipo: wire.signal_kind.into(),
        corpo: parse_corpo(wire.body)?,
    })
}
