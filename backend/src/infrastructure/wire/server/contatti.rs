use crate::{application::relay::EventoSessione, domain::relay::TipoPayload};

use super::{FrameServer, VERSIONE_PROTOCOLLO};

pub(super) fn da_evento(evento: EventoSessione) -> FrameServer {
    match evento {
        EventoSessione::IntentoConfermato {
            richiesta,
            tacitus_id,
        } => FrameServer::IntentoConfermato {
            v: VERSIONE_PROTOCOLLO,
            request_id: richiesta.map(|id| id.as_str().to_owned()),
            tacitus_id: tacitus_id.to_string(),
        },
        EventoSessione::RichiestaContattoInviata {
            richiesta,
            tacitus_id,
        } => FrameServer::RichiestaContattoInviata {
            v: VERSIONE_PROTOCOLLO,
            request_id: richiesta.map(|id| id.as_str().to_owned()),
            tacitus_id: tacitus_id.to_string(),
        },
        EventoSessione::RichiestaContattoRicevuta {
            tacitus_id,
            nickname,
            creato_il,
        } => FrameServer::RichiestaContattoRicevuta {
            v: VERSIONE_PROTOCOLLO,
            tacitus_id: tacitus_id.to_string(),
            nickname,
            created_at: creato_il,
        },
        EventoSessione::RichiestaContattoRimossa {
            richiesta,
            tacitus_id,
        } => FrameServer::RichiestaContattoRimossa {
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
        } => FrameServer::ContattoAssociato {
            v: VERSIONE_PROTOCOLLO,
            tacitus_id: tacitus_id.to_string(),
            nickname,
            online: presenza.online(),
            peer_features,
            devices: devices.into_iter().map(|d| d.to_string()).collect(),
        },
        EventoSessione::RiconnessioneSincronizzata { richiesta } => {
            FrameServer::RiconnessioneSincronizzata {
                v: VERSIONE_PROTOCOLLO,
                request_id: richiesta.as_str().to_owned(),
            }
        }
        EventoSessione::RelazioneTerminata { tacitus_id } => FrameServer::RelazioneCambiata {
            v: VERSIONE_PROTOCOLLO,
            tacitus_id: tacitus_id.to_string(),
            active: false,
        },
        EventoSessione::RelazioneRimossa {
            richiesta,
            tacitus_id,
        } => FrameServer::ContattoRimosso {
            v: VERSIONE_PROTOCOLLO,
            request_id: richiesta.as_str().to_owned(),
            tacitus_id: tacitus_id.to_string(),
        },
        EventoSessione::BloccoConfermato {
            richiesta,
            tacitus_id,
        } => FrameServer::BloccoConfermato {
            v: VERSIONE_PROTOCOLLO,
            request_id: richiesta.as_str().to_owned(),
            tacitus_id: tacitus_id.to_string(),
        },
        EventoSessione::SbloccoConfermato {
            richiesta,
            tacitus_id,
        } => FrameServer::SbloccoConfermato {
            v: VERSIONE_PROTOCOLLO,
            request_id: richiesta.map(|id| id.as_str().to_owned()),
            tacitus_id: tacitus_id.to_string(),
        },
        EventoSessione::PresenzaCambiata {
            tacitus_id,
            presenza,
            devices,
        } => FrameServer::PresenzaCambiata {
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
            TipoPayload::Handshake => FrameServer::HandshakeInviato {
                v: VERSIONE_PROTOCOLLO,
                request_id: richiesta.as_str().to_owned(),
            },
            TipoPayload::Messaggio => FrameServer::MessaggioInviato {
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
                TipoPayload::Handshake => FrameServer::HandshakeRicevuto {
                    v: VERSIONE_PROTOCOLLO,
                    from_id: mittente.to_string(),
                    from_device_id,
                    body,
                },
                TipoPayload::Messaggio => FrameServer::MessaggioRicevuto {
                    v: VERSIONE_PROTOCOLLO,
                    from_id: mittente.to_string(),
                    from_device_id,
                    body,
                },
            }
        }
        EventoSessione::NicknameContattoAggiornato {
            tacitus_id,
            nickname,
            updated_at,
        } => FrameServer::NicknameContattoAggiornato {
            v: VERSIONE_PROTOCOLLO,
            tacitus_id: tacitus_id.to_string(),
            nickname,
            updated_at,
        },
        _ => unreachable!("evento non appartenente al dominio contatti"),
    }
}
