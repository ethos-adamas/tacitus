use std::str::FromStr;

use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};

use crate::{
    application::relay::EventoSessione,
    domain::{
        dispositivi::{DeviceId, TipoSyncDispositivo},
        gruppi::{GroupId, NomeGruppo, RevocaGruppo, TipoPayloadPairwiseGruppo},
        identita::TacitusId,
        relay::{CorpoCifrato, TipoPayload},
    },
};

use super::{FrameServer, VERSIONE_PROTOCOLLO};

impl FrameServer {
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
                founder_id,
                creator_nickname,
                creator_identity_nickname,
                creator_public_key,
                member_epoch,
                member_signature,
            } if v == VERSIONE_PROTOCOLLO => Some(EventoSessione::InvitoGruppoRicevuto {
                group_id: GroupId::from_str(&group_id).ok()?,
                nome: NomeGruppo::parse(&group_name).ok()?,
                creatore_id: TacitusId::from_str(&creator_id).ok()?,
                fondatore_id: founder_id.map(|id| id.parse()).transpose().ok()?,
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
                issuer_id,
                revocation_signature,
            } if v == VERSIONE_PROTOCOLLO => {
                let destinatario = TacitusId::from_str(&target_id).ok()?;
                let firma = URL_SAFE_NO_PAD.decode(revocation_signature).ok()?;
                Some(EventoSessione::MembroGruppoRimosso {
                    richiesta: None,
                    group_id: GroupId::from_str(&group_id).ok()?,
                    revoca: RevocaGruppo::new(destinatario, epoch, firma)
                        .ok()?
                        .con_firmatario(issuer_id.map(|id| id.parse()).transpose().ok()?),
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
