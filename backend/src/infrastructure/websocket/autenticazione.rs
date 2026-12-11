use std::time::Duration;

use axum::extract::ws::{Message, WebSocket};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use tacitus_protocol::{device_auth_payload, parse_device_id, verify_direct_p256_signature};
use tokio::time::timeout;

use crate::{
    application::ports::autenticatore_identita::{AutenticatoreIdentita, RispostaAutenticazione},
    domain::{
        dispositivi::DeviceId,
        identita::{IdentitaAutenticata, TacitusId},
    },
    infrastructure::{
        osservabilita::{CodiceErrore, Metriche},
        protocol_v3::{AutenticatoreProtocolloV3, FrameClient, frame_sfida, parse_frame_client},
    },
};

use super::connessione::{invia_errore, invia_frame};

const TIMEOUT_AUTENTICAZIONE: Duration = Duration::from_secs(30);

pub(super) enum EsitoAutenticazione {
    Identita {
        identita: IdentitaAutenticata,
        device_id: DeviceId,
        label: Option<String>,
        features: Vec<String>,
        blocchi: Vec<TacitusId>,
    },
    DispositivoCollegato {
        tacitus_id: TacitusId,
        device_id: DeviceId,
        device_public_key: Vec<u8>,
        features: Vec<String>,
        blocchi: Vec<TacitusId>,
    },
}

pub(super) async fn autentica(
    socket: &mut WebSocket,
    autenticatore: &AutenticatoreProtocolloV3,
    metriche: &Metriche,
) -> Option<EsitoAutenticazione> {
    let sfida = autenticatore.nuova_sfida();
    let nonce_b64 = URL_SAFE_NO_PAD.encode(sfida.0);
    invia_frame(socket, &frame_sfida(&sfida)).await.ok()?;
    let risposta = ricevi_frame(socket).await?;
    let FrameClient::RispostaAutenticazione {
        nickname,
        identity_nickname,
        chiave_pubblica,
        firma,
        features,
        device_id,
        label,
        tacitus_id,
    } = risposta
    else {
        metriche.registra_errore(CodiceErrore::AuthenticationFailed);
        let _ = invia_errore(socket, None, CodiceErrore::AuthenticationFailed.as_str()).await;
        return None;
    };

    if let Some(tacitus_id) = tacitus_id {
        if let Ok(identita) = autenticatore.autentica(
            &sfida,
            RispostaAutenticazione {
                nickname: &nickname,
                identity_nickname: identity_nickname.as_deref(),
                chiave_pubblica: &chiave_pubblica,
                firma: &firma,
            },
        ) && identita.tacitus_id() == &tacitus_id
        {
            let sincronizzazione = ricevi_frame(socket).await?;
            let FrameClient::SincronizzaBlocchi { blocchi } = sincronizzazione else {
                metriche.registra_errore(CodiceErrore::InvalidRequest);
                let _ = invia_errore(socket, None, CodiceErrore::InvalidRequest.as_str()).await;
                return None;
            };
            return Some(EsitoAutenticazione::Identita {
                identita,
                device_id: device_id.unwrap_or_else(DeviceId::legacy),
                label,
                features,
                blocchi,
            });
        }

        let Some(device_id) = device_id else {
            metriche.registra_errore(CodiceErrore::AuthenticationFailed);
            let _ = invia_errore(socket, None, CodiceErrore::AuthenticationFailed.as_str()).await;
            return None;
        };
        let verified = (|| -> Result<Vec<u8>, ()> {
            let pk = URL_SAFE_NO_PAD
                .decode(chiave_pubblica.as_bytes())
                .map_err(|_| ())?;
            let sig = URL_SAFE_NO_PAD.decode(firma.as_bytes()).map_err(|_| ())?;
            let did_bytes = parse_device_id(device_id.as_str()).map_err(|_| ())?;
            let payload = device_auth_payload(&tacitus_id.to_bytes(), &did_bytes, &pk, &nonce_b64)
                .map_err(|_| ())?;
            verify_direct_p256_signature(&pk, &payload, &sig).map_err(|_| ())?;
            Ok(pk)
        })();
        let Ok(device_public_key) = verified else {
            metriche.registra_errore(CodiceErrore::AuthenticationFailed);
            let _ = invia_errore(socket, None, CodiceErrore::AuthenticationFailed.as_str()).await;
            return None;
        };
        let sincronizzazione = ricevi_frame(socket).await?;
        let FrameClient::SincronizzaBlocchi { blocchi } = sincronizzazione else {
            metriche.registra_errore(CodiceErrore::InvalidRequest);
            let _ = invia_errore(socket, None, CodiceErrore::InvalidRequest.as_str()).await;
            return None;
        };
        return Some(EsitoAutenticazione::DispositivoCollegato {
            tacitus_id,
            device_id,
            device_public_key,
            features,
            blocchi,
        });
    }

    let identita = match autenticatore.autentica(
        &sfida,
        RispostaAutenticazione {
            nickname: &nickname,
            identity_nickname: identity_nickname.as_deref(),
            chiave_pubblica: &chiave_pubblica,
            firma: &firma,
        },
    ) {
        Ok(identita) => identita,
        Err(_) => {
            metriche.registra_errore(CodiceErrore::AuthenticationFailed);
            let _ = invia_errore(socket, None, CodiceErrore::AuthenticationFailed.as_str()).await;
            return None;
        }
    };
    let sincronizzazione = ricevi_frame(socket).await?;
    let FrameClient::SincronizzaBlocchi { blocchi } = sincronizzazione else {
        metriche.registra_errore(CodiceErrore::InvalidRequest);
        let _ = invia_errore(socket, None, CodiceErrore::InvalidRequest.as_str()).await;
        return None;
    };
    Some(EsitoAutenticazione::Identita {
        identita,
        device_id: device_id.unwrap_or_else(DeviceId::legacy),
        label,
        features,
        blocchi,
    })
}

async fn ricevi_frame(socket: &mut WebSocket) -> Option<FrameClient> {
    let messaggio = timeout(TIMEOUT_AUTENTICAZIONE, socket.recv())
        .await
        .ok()??
        .ok()?;
    let Message::Text(testo) = messaggio else {
        return None;
    };
    parse_frame_client(testo.as_str()).ok()
}
