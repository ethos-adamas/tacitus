use std::{net::SocketAddr, sync::Arc};

use axum::{
    Json, Router,
    extract::{ConnectInfo, DefaultBodyLimit, State, ws::WebSocketUpgrade},
    http::{HeaderMap, StatusCode, header},
    response::{IntoResponse, Response},
    routing::{any, get, post},
};
use serde_json::json;

use crate::{
    domain::relay::{MAX_ATTACHMENT_BLOCK_BYTES, MAX_SYNC_BLOB_BYTES, MAX_VOICE_BLOB_BYTES},
    infrastructure::{
        actors::RelayHandle,
        configurazione::Configurazione,
        media_token::MediaTokenSigner,
        osservabilita::{EsitoConnessioneWs, Metriche},
        wire::{AutenticatoreProtocolloV3, VERSIONE_PROTOCOLLO},
    },
};

use super::{
    connessione::{ContestoAuthConnessione, gestisci_connessione},
    gif::{self, ProxyGif},
    media::{
        LimitiUploadMedia, carica_blocco, carica_sync, carica_voce, scarica_blocco, scarica_sync,
        scarica_voce,
    },
};

#[derive(Clone)]
pub(super) struct StatoHttp {
    pub(super) relay: RelayHandle,
    ingresso: super::limiti::Ingresso,
    pub(super) configurazione: Arc<Configurazione>,
    metriche: Metriche,
    pub(super) media_tokens: MediaTokenSigner,
    pub(super) limiti_media: LimitiUploadMedia,
    pub(super) gif: Arc<ProxyGif>,
}

pub fn crea_router(relay: RelayHandle, configurazione: Configurazione) -> Router {
    crea_router_con_metriche(relay, configurazione, Metriche::new())
}

pub fn crea_router_con_metriche(
    relay: RelayHandle,
    configurazione: Configurazione,
    metriche: Metriche,
) -> Router {
    let ingresso = super::limiti::Ingresso::default();
    let gif = Arc::new(ProxyGif::nuovo(Configurazione::usa_wikimedia_commons()));
    if tokio::runtime::Handle::try_current().is_ok() {
        ingresso.avvia_pulizia_periodica();
        gif.avvia_pulizia_periodica();
    }
    let media_tokens = match configurazione.media_token_secret.as_deref() {
        Some(secret) if !secret.is_empty() => MediaTokenSigner::from_secret(secret.as_bytes()),
        _ => MediaTokenSigner::random(),
    };
    let voice_upload_limit = DefaultBodyLimit::max(MAX_VOICE_BLOB_BYTES + 1024);
    let sync_upload_limit = DefaultBodyLimit::max(MAX_SYNC_BLOB_BYTES + 1024);
    let allegati = get(scarica_blocco)
        .put(carica_blocco)
        .layer(DefaultBodyLimit::max(MAX_ATTACHMENT_BLOCK_BYTES));
    Router::new()
        .route("/health", get(health))
        .nest("/ws/media/gif", gif::rotte())
        .nest("/api/v5/media/gif", gif::rotte())
        .route("/ws", any(websocket))
        .route("/ws/media/attachment/{digest}", allegati.clone())
        .route("/api/v5/media/attachment/{digest}", allegati)
        .route(
            "/ws/media/voice",
            post(carica_voce).layer(voice_upload_limit),
        )
        .route("/ws/media/voice/{blob_id}", get(scarica_voce))
        .route(
            "/api/v4/media/voice",
            post(carica_voce).layer(voice_upload_limit),
        )
        .route("/api/v4/media/voice/{blob_id}", get(scarica_voce))
        .route(
            "/api/v5/media/voice",
            post(carica_voce).layer(voice_upload_limit),
        )
        .route("/api/v5/media/voice/{blob_id}", get(scarica_voce))
        .route("/ws/media/sync", post(carica_sync).layer(sync_upload_limit))
        .route("/ws/media/sync/{blob_id}", get(scarica_sync))
        .route(
            "/api/v4/media/sync",
            post(carica_sync).layer(sync_upload_limit),
        )
        .route("/api/v4/media/sync/{blob_id}", get(scarica_sync))
        .route(
            "/api/v5/media/sync",
            post(carica_sync).layer(sync_upload_limit),
        )
        .route("/api/v5/media/sync/{blob_id}", get(scarica_sync))
        .with_state(StatoHttp {
            relay,
            ingresso,
            configurazione: Arc::new(configurazione),
            metriche,
            media_tokens,
            limiti_media: LimitiUploadMedia::default(),
            gif,
        })
}

async fn health(State(stato): State<StatoHttp>) -> Response {
    if stato.relay.operativo() {
        (
            StatusCode::OK,
            Json(json!({ "status": "ok", "protocol": VERSIONE_PROTOCOLLO })),
        )
            .into_response()
    } else {
        (
            StatusCode::SERVICE_UNAVAILABLE,
            Json(json!({ "status": "unavailable", "protocol": VERSIONE_PROTOCOLLO })),
        )
            .into_response()
    }
}

async fn websocket(
    State(stato): State<StatoHttp>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    socket: WebSocketUpgrade,
) -> Response {
    if !origine_valida(&headers, &stato.configurazione) {
        stato
            .metriche
            .registra_connessione_ws(EsitoConnessioneWs::RejectedOrigin);
        return StatusCode::FORBIDDEN.into_response();
    }
    let mut ip = peer.ip();
    if stato.configurazione.proxy_fidati.contains(&ip)
        && let Some(forwarded) = headers.get("x-forwarded-for")
    {
        let Ok(forwarded) = forwarded.to_str() else {
            return StatusCode::BAD_REQUEST.into_response();
        };
        for previous in forwarded.rsplit(',') {
            if !stato.configurazione.proxy_fidati.contains(&ip) {
                break;
            }
            let Ok(previous) = previous.trim().parse() else {
                return StatusCode::BAD_REQUEST.into_response();
            };
            ip = previous;
        }
    }
    let permesso = match stato.ingresso.ammetti(ip) {
        Ok(permesso) => permesso,
        Err(status) => {
            stato
                .metriche
                .registra_connessione_ws(EsitoConnessioneWs::RejectedLimit);
            tracing::warn!(evento = "ingresso_rifiutato", codice = status.as_u16());
            return (status, [("retry-after", "30")]).into_response();
        }
    };
    stato
        .metriche
        .registra_connessione_ws(EsitoConnessioneWs::Accepted);
    let contesto = ContestoAuthConnessione {
        configurazione: Arc::clone(&stato.configurazione),
        media_tokens: stato.media_tokens,
    };
    socket
        .max_frame_size(super::connessione::MASSIMA_DIMENSIONE_FRAME)
        .max_message_size(super::connessione::MASSIMA_DIMENSIONE_FRAME)
        .on_upgrade(move |socket| {
            gestisci_connessione(
                socket,
                stato.relay,
                AutenticatoreProtocolloV3,
                permesso,
                stato.metriche,
                contesto,
            )
        })
}

pub(super) fn origine_opzionale_valida(
    headers: &HeaderMap,
    configurazione: &Configurazione,
) -> bool {
    if headers.get(header::ORIGIN).is_none() {
        return true;
    }
    origine_valida(headers, configurazione)
}

pub(super) fn origine_valida(headers: &HeaderMap, configurazione: &Configurazione) -> bool {
    let Some(origin) = headers
        .get(header::ORIGIN)
        .and_then(|value| value.to_str().ok())
    else {
        return false;
    };
    if !configurazione.origini_pubbliche.is_empty() {
        return configurazione
            .origini_pubbliche
            .iter()
            .any(|allowed| origin == allowed);
    }
    let Some(host) = headers
        .get(header::HOST)
        .and_then(|value| value.to_str().ok())
    else {
        return false;
    };
    let scheme = headers
        .get("x-forwarded-proto")
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.split(',').next())
        .unwrap_or("http")
        .trim();
    origin == format!("{scheme}://{host}")
}
