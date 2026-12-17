use crate::application::relay::EventoSessione;

use super::{FrameServer, VERSIONE_PROTOCOLLO};

pub(super) fn da_evento(evento: EventoSessione) -> FrameServer {
    match evento {
        EventoSessione::AutenticazioneCompletata {
            nickname,
            identity_nickname,
            nickname_updated_at,
            tacitus_id,
            device_id,
            key_bundle,
            blocked_ids,
        } => FrameServer::AutenticazioneCompletata {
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
        EventoSessione::CodaOfflineDrenata => FrameServer::CodaOfflineDrenata {
            v: VERSIONE_PROTOCOLLO,
        },
        EventoSessione::NicknameIdentitaAggiornato {
            richiesta,
            nickname,
            updated_at,
        } => FrameServer::NicknameIdentitaAggiornato {
            v: VERSIONE_PROTOCOLLO,
            request_id: richiesta.map(|id| id.as_str().to_owned()),
            nickname,
            updated_at,
        },
        _ => unreachable!("evento non appartenente al dominio auth"),
    }
}
