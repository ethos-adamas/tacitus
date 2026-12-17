use serde::{Deserialize, Serialize};

use crate::application::relay::EventoSessione;

use super::{FrameServer, VERSIONE_PROTOCOLLO};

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

pub(super) fn da_evento(evento: EventoSessione) -> FrameServer {
    match evento {
        EventoSessione::ChiamataInviata {
            richiesta,
            destinatario,
            call_id,
        } => FrameServer::ChiamataInviata {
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
        } => FrameServer::ChiamataInvitata {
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
        } => FrameServer::ChiamataAccettata {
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
        } => FrameServer::IceChiamataRicevuto {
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
        } => FrameServer::ChiamataTerminata {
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
        } => FrameServer::StatoMediaChiamataRicevuto {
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
        } => FrameServer::StatoChiamataGruppo {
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
        } => FrameServer::PartecipanteChiamataGruppoEntrato {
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
        } => FrameServer::PartecipanteChiamataGruppoUscito {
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
        } => FrameServer::SegnaleChiamataGruppoRicevuto {
            v: VERSIONE_PROTOCOLLO,
            group_id: group_id.to_string(),
            from_id: mittente.to_string(),
            from_device_id: mittente_device_id.map(|d| d.as_str().to_owned()),
            signal_kind: tipo.as_str(),
            body: corpo.into_arc_str(),
        },
        _ => unreachable!("evento non appartenente al dominio chiamate"),
    }
}
