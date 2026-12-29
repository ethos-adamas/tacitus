use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use serde::{Deserialize, Serialize};

use crate::{application::relay::EventoSessione, domain::gruppi::TipoPayloadPairwiseGruppo};

use super::{FrameServer, VERSIONE_PROTOCOLLO};

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct CambioRuoloWire {
    pub owner_id: String,
    pub owner_identity_nickname: String,
    pub owner_public_key: String,
    pub target_id: String,
    pub target_identity_nickname: String,
    pub target_public_key: String,
    pub action: String,
    pub member_epoch: u64,
    pub revision: usize,
    pub signature: String,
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
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub issuer_id: Option<String>,
    pub revocation_signature: String,
}

fn kind_pairwise_wire(tipo: TipoPayloadPairwiseGruppo) -> &'static str {
    match tipo {
        TipoPayloadPairwiseGruppo::Handshake => "handshake",
        TipoPayloadPairwiseGruppo::SenderKey => "sender_key",
    }
}

pub(super) fn da_evento(evento: EventoSessione) -> FrameServer {
    match evento {
        EventoSessione::RuoliGruppoAggiornati {
            richiesta,
            group_id,
            cambi,
        } => FrameServer::RuoliGruppoAggiornati {
            v: VERSIONE_PROTOCOLLO,
            request_id: richiesta.map(|r| r.as_str().to_owned()),
            group_id: group_id.to_string(),
            changes: cambi
                .into_iter()
                .map(|c| CambioRuoloWire {
                    owner_id: c.proprietario.to_string(),
                    owner_identity_nickname: c.nickname_proprietario,
                    owner_public_key: URL_SAFE_NO_PAD.encode(c.chiave_proprietario),
                    target_id: c.modifica.destinatario.to_string(),
                    target_identity_nickname: c.nickname_destinatario,
                    target_public_key: URL_SAFE_NO_PAD.encode(c.chiave_destinatario),
                    action: c.modifica.azione.as_str().to_owned(),
                    member_epoch: c.modifica.epoca_membro,
                    revision: c.modifica.revisione,
                    signature: URL_SAFE_NO_PAD.encode(c.modifica.firma),
                })
                .collect(),
        },
        EventoSessione::StatoGruppo {
            richiesta,
            group_id,
            nome,
            creatore_id,
            membri,
            revoche,
            revisione_ruoli,
            totale_revoche,
        } => FrameServer::StatoGruppo {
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
                    issuer_id: r.firmatario().map(ToString::to_string),
                    revocation_signature: URL_SAFE_NO_PAD.encode(r.firma()),
                })
                .collect(),
            role_revision: (revisione_ruoli > 0).then_some(revisione_ruoli),
            total_revocations: totale_revoche,
        },
        EventoSessione::RevocheGruppoSincronizzate {
            richiesta,
            group_id,
            offset,
            totale,
            has_more,
            revoche,
        } => FrameServer::RevocheGruppoSincronizzate {
            v: VERSIONE_PROTOCOLLO,
            request_id: richiesta.as_str().to_owned(),
            group_id: group_id.to_string(),
            offset,
            total: totale,
            has_more,
            revocations: revoche
                .into_iter()
                .map(|r| RevocaGruppoWire {
                    target_id: r.destinatario().to_string(),
                    epoch: r.epoca(),
                    issuer_id: r.firmatario().map(ToString::to_string),
                    revocation_signature: URL_SAFE_NO_PAD.encode(r.firma()),
                })
                .collect(),
        },
        EventoSessione::MembroGruppoOnline {
            group_id,
            membro,
            device_id,
            device_ids,
        } => FrameServer::MembroGruppoOnline {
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
        } => FrameServer::MembroGruppoOffline {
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
        } => FrameServer::MembroGruppoUscito {
            v: VERSIONE_PROTOCOLLO,
            group_id: group_id.to_string(),
            tacitus_id: tacitus_id.to_string(),
        },
        EventoSessione::MembroGruppoRimosso {
            richiesta,
            group_id,
            revoca,
        } => FrameServer::MembroGruppoRimosso {
            v: VERSIONE_PROTOCOLLO,
            request_id: richiesta.map(|id| id.as_str().to_owned()),
            group_id: group_id.to_string(),
            target_id: revoca.destinatario().to_string(),
            epoch: revoca.epoca(),
            issuer_id: revoca.firmatario().map(ToString::to_string),
            revocation_signature: URL_SAFE_NO_PAD.encode(revoca.firma()),
        },
        EventoSessione::GruppoSciolto { group_id, firma } => FrameServer::GruppoSciolto {
            v: VERSIONE_PROTOCOLLO,
            group_id: group_id.to_string(),
            dissolution_signature: URL_SAFE_NO_PAD.encode(firma),
        },
        EventoSessione::InvitoGruppoRicevuto {
            group_id,
            nome,
            creatore_id,
            fondatore_id,
            creatore_nickname,
            creatore_identity_nickname,
            creatore_chiave_pubblica,
            epoca,
            firma,
        } => FrameServer::InvitoGruppoRicevuto {
            v: VERSIONE_PROTOCOLLO,
            group_id: group_id.to_string(),
            group_name: nome.as_str().to_owned(),
            creator_id: creatore_id.to_string(),
            founder_id: fondatore_id.map(|id| id.to_string()),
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
        } => FrameServer::InvitoGruppoInviato {
            v: VERSIONE_PROTOCOLLO,
            request_id: richiesta.as_str().to_owned(),
            group_id: group_id.to_string(),
            target_id: destinatario.to_string(),
        },
        EventoSessione::InvitoGruppoAnnullato {
            richiesta,
            group_id,
            destinatario,
        } => FrameServer::InvitoGruppoAnnullato {
            v: VERSIONE_PROTOCOLLO,
            request_id: richiesta.map(|id| id.as_str().to_owned()),
            group_id: group_id.to_string(),
            target_id: destinatario.to_string(),
        },
        EventoSessione::InvitoGruppoAccettato {
            group_id,
            destinatario,
            epoca,
        } => FrameServer::InvitoGruppoAccettato {
            v: VERSIONE_PROTOCOLLO,
            group_id: group_id.to_string(),
            target_id: destinatario.to_string(),
            member_epoch: epoca,
        },
        EventoSessione::InvitoGruppoRifiutato {
            richiesta,
            group_id,
            destinatario,
        } => FrameServer::InvitoGruppoRifiutato {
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
        } => FrameServer::PayloadPairwiseGruppoInviato {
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
        } => FrameServer::PayloadPairwiseGruppoRicevuto {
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
        } => FrameServer::MessaggioGruppoInviato {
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
        } => FrameServer::MessaggioGruppoRicevuto {
            v: VERSIONE_PROTOCOLLO,
            group_id: group_id.to_string(),
            from_id: mittente.to_string(),
            from_device_id: mittente_device_id.map(|d| d.as_str().to_owned()),
            body: corpo.into_arc_str(),
        },
        EventoSessione::GruppoAbbandonato {
            richiesta,
            group_id,
        } => FrameServer::GruppoAbbandonato {
            v: VERSIONE_PROTOCOLLO,
            request_id: richiesta.as_str().to_owned(),
            group_id: group_id.to_string(),
        },
        EventoSessione::GruppoEliminato {
            richiesta,
            group_id,
        } => FrameServer::GruppoEliminato {
            v: VERSIONE_PROTOCOLLO,
            request_id: richiesta.as_str().to_owned(),
            group_id: group_id.to_string(),
        },
        EventoSessione::NicknameMembroGruppoAggiornato {
            group_id,
            tacitus_id,
            nickname,
            updated_at,
        } => FrameServer::NicknameMembroGruppoAggiornato {
            v: VERSIONE_PROTOCOLLO,
            group_id: group_id.to_string(),
            tacitus_id: tacitus_id.to_string(),
            nickname,
            updated_at,
        },
        _ => unreachable!("evento non appartenente al dominio gruppi"),
    }
}
