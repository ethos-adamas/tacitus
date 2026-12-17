use std::time::Duration;

use axum::extract::ws::{Message, WebSocket};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use tacitus_protocol::{device_auth_payload, parse_device_id, verify_hybrid_signature};
use tokio::time::timeout;

use crate::{
    application::ports::autenticatore_identita::{
        AutenticatoreIdentita, RispostaAutenticazione, SfidaAutenticazione,
    },
    application::ports::coordinatore_relay::ErroreCoordinatore,
    domain::{
        dispositivi::DeviceId,
        identita::{IdentitaAutenticata, TacitusId},
    },
    infrastructure::{
        actors::RelayHandle,
        osservabilita::{CodiceErrore, Metriche},
        wire::{
            AutenticatoreProtocolloV3, ErroreFrame, FrameClient, FrameServer, VERSIONE_PROTOCOLLO,
            codice_errore, frame_sfida, parse_frame_client,
        },
    },
};

use super::connessione::{invia_errore, invia_frame};

const TIMEOUT_AUTENTICAZIONE: Duration = Duration::from_secs(30);

pub(super) enum EsitoPreAuth {
    Autenticata(EsitoAutenticazione),
    PairingPubblicato,
    Fallita,
}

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
    relay: &RelayHandle,
    autenticatore: &AutenticatoreProtocolloV3,
    metriche: &Metriche,
) -> EsitoPreAuth {
    let sfida = autenticatore.nuova_sfida();
    let nonce_b64 = URL_SAFE_NO_PAD.encode(sfida.0);
    if invia_frame(socket, &frame_sfida(&sfida)).await.is_err() {
        return EsitoPreAuth::Fallita;
    }
    let risposta = match ricevi_frame(socket).await {
        Ok(frame) => frame,
        Err(Some(ErroreFrame::DatiTroppoGrandi)) => {
            metriche.registra_errore(CodiceErrore::PayloadTooLarge);
            let _ = invia_errore(socket, None, CodiceErrore::PayloadTooLarge.as_str()).await;
            return EsitoPreAuth::Fallita;
        }
        Err(_) => return EsitoPreAuth::Fallita,
    };
    if let FrameClient::PubblicaPrekeyPairing {
        richiesta,
        tacitus_id,
        device_id,
        bundle,
    } = risposta
    {
        match super::pairing::pubblica_prekey_pairing(
            relay.store().clone(),
            tacitus_id,
            device_id.clone(),
            bundle,
        )
        .await
        {
            Ok((commitment, expires_at)) => {
                let _ = invia_frame(
                    socket,
                    &FrameServer::PrekeyPairingPubblicato {
                        v: VERSIONE_PROTOCOLLO,
                        request_id: richiesta.as_str().to_owned(),
                        device_id: device_id.as_str().to_owned(),
                        commitment,
                        expires_at,
                    },
                )
                .await;
                let _ = socket.send(Message::Close(None)).await;
                return EsitoPreAuth::PairingPubblicato;
            }
            Err(errore) => {
                metriche.registra_errore(CodiceErrore::from(errore));
                let _ = invia_errore(
                    socket,
                    Some(richiesta.as_str()),
                    codice_errore(ErroreCoordinatore::Relay(errore)),
                )
                .await;
                return EsitoPreAuth::Fallita;
            }
        }
    }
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
        return EsitoPreAuth::Fallita;
    };

    if let Some(tacitus_id) = tacitus_id {
        let auth_copy = *autenticatore;
        let sfida_copy = SfidaAutenticazione(sfida.0);
        let nick_c = nickname.clone();
        let id_nick_c = identity_nickname.clone();
        let pk_c = chiave_pubblica.clone();
        let sig_c = firma.clone();
        let auth_res = tokio::task::spawn_blocking(move || {
            auth_copy.autentica(
                &sfida_copy,
                RispostaAutenticazione {
                    nickname: &nick_c,
                    identity_nickname: id_nick_c.as_deref(),
                    chiave_pubblica: &pk_c,
                    firma: &sig_c,
                },
            )
        })
        .await
        .ok()
        .and_then(Result::ok);

        if let Some(identita) = auth_res
            && identita.tacitus_id() == &tacitus_id
        {
            let Ok(sincronizzazione) = ricevi_frame(socket).await else {
                return EsitoPreAuth::Fallita;
            };
            let FrameClient::SincronizzaBlocchi { blocchi } = sincronizzazione else {
                metriche.registra_errore(CodiceErrore::InvalidRequest);
                let _ = invia_errore(socket, None, CodiceErrore::InvalidRequest.as_str()).await;
                return EsitoPreAuth::Fallita;
            };
            return EsitoPreAuth::Autenticata(EsitoAutenticazione::Identita {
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
            return EsitoPreAuth::Fallita;
        };
        let tid_bytes = tacitus_id.to_bytes();
        let did_str = device_id.as_str().to_owned();
        let verified = tokio::task::spawn_blocking(move || -> Result<Vec<u8>, ()> {
            let pk = URL_SAFE_NO_PAD
                .decode(chiave_pubblica.as_bytes())
                .map_err(|_| ())?;
            let sig = URL_SAFE_NO_PAD.decode(firma.as_bytes()).map_err(|_| ())?;
            let did_bytes = parse_device_id(&did_str).map_err(|_| ())?;
            let payload =
                device_auth_payload(&tid_bytes, &did_bytes, &pk, &nonce_b64).map_err(|_| ())?;
            verify_hybrid_signature(&pk, b"", &payload, &sig).map_err(|_| ())?;
            Ok(pk)
        })
        .await
        .ok()
        .and_then(Result::ok);
        let Some(device_public_key) = verified else {
            metriche.registra_errore(CodiceErrore::AuthenticationFailed);
            let _ = invia_errore(socket, None, CodiceErrore::AuthenticationFailed.as_str()).await;
            return EsitoPreAuth::Fallita;
        };
        let Ok(sincronizzazione) = ricevi_frame(socket).await else {
            return EsitoPreAuth::Fallita;
        };
        let FrameClient::SincronizzaBlocchi { blocchi } = sincronizzazione else {
            metriche.registra_errore(CodiceErrore::InvalidRequest);
            let _ = invia_errore(socket, None, CodiceErrore::InvalidRequest.as_str()).await;
            return EsitoPreAuth::Fallita;
        };
        return EsitoPreAuth::Autenticata(EsitoAutenticazione::DispositivoCollegato {
            tacitus_id,
            device_id,
            device_public_key,
            features,
            blocchi,
        });
    }

    let auth_copy = *autenticatore;
    let sfida_copy = SfidaAutenticazione(sfida.0);
    let identita = match tokio::task::spawn_blocking(move || {
        auth_copy.autentica(
            &sfida_copy,
            RispostaAutenticazione {
                nickname: &nickname,
                identity_nickname: identity_nickname.as_deref(),
                chiave_pubblica: &chiave_pubblica,
                firma: &firma,
            },
        )
    })
    .await
    {
        Ok(Ok(identita)) => identita,
        _ => {
            metriche.registra_errore(CodiceErrore::AuthenticationFailed);
            let _ = invia_errore(socket, None, CodiceErrore::AuthenticationFailed.as_str()).await;
            return EsitoPreAuth::Fallita;
        }
    };
    let Ok(sincronizzazione) = ricevi_frame(socket).await else {
        return EsitoPreAuth::Fallita;
    };
    let FrameClient::SincronizzaBlocchi { blocchi } = sincronizzazione else {
        metriche.registra_errore(CodiceErrore::InvalidRequest);
        let _ = invia_errore(socket, None, CodiceErrore::InvalidRequest.as_str()).await;
        return EsitoPreAuth::Fallita;
    };
    EsitoPreAuth::Autenticata(EsitoAutenticazione::Identita {
        identita,
        device_id: device_id.unwrap_or_else(DeviceId::legacy),
        label,
        features,
        blocchi,
    })
}

async fn ricevi_frame(socket: &mut WebSocket) -> Result<FrameClient, Option<ErroreFrame>> {
    let messaggio = timeout(TIMEOUT_AUTENTICAZIONE, socket.recv())
        .await
        .map_err(|_| None)?
        .ok_or(None)?
        .map_err(|_| None)?;
    let Message::Text(testo) = messaggio else {
        return Err(None);
    };
    parse_frame_client(testo.as_str()).map_err(Some)
}
