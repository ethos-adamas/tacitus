use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use serde::{Deserialize, Serialize};

use crate::application::relay::EventoSessione;

use super::{FrameServer, VERSIONE_PROTOCOLLO};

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

pub(super) fn da_evento(evento: EventoSessione) -> FrameServer {
    match evento {
        EventoSessione::PasskeyRegistrata { richiesta, passkey } => {
            FrameServer::PasskeyRegistrata {
                v: VERSIONE_PROTOCOLLO,
                request_id: richiesta.map(|id| id.as_str().to_owned()),
                passkey: PasskeyIdentitaWire {
                    credential_id: passkey.credential_id().to_owned(),
                    public_key: URL_SAFE_NO_PAD.encode(passkey.public_key()),
                    rp_id: passkey.rp_id().to_owned(),
                },
            }
        }
        EventoSessione::DispositivoAutorizzato {
            richiesta,
            dispositivo,
        } => FrameServer::DispositivoAutorizzato {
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
            FrameServer::DispositivoRevocato {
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
        } => FrameServer::StatoDispositivi {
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
        } => FrameServer::PresenzaDispositivoCambiata {
            v: VERSIONE_PROTOCOLLO,
            device_id: device_id.to_string(),
            label,
            online,
        },
        EventoSessione::SyncDispositivoInviato {
            richiesta,
            consegnati,
        } => FrameServer::SyncDispositivoInviato {
            v: VERSIONE_PROTOCOLLO,
            request_id: richiesta.as_str().to_owned(),
            delivered: consegnati,
        },
        EventoSessione::SyncDispositivoRicevuto {
            mittente_device_id,
            tipo,
            corpo,
        } => FrameServer::SyncDispositivoRicevuto {
            v: VERSIONE_PROTOCOLLO,
            from_device_id: mittente_device_id.to_string(),
            sync_kind: tipo.as_str(),
            body: corpo.into_arc_str(),
        },
        _ => unreachable!("evento non appartenente al dominio dispositivi"),
    }
}
