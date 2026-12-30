use std::{
    collections::{HashMap, VecDeque},
    sync::{Arc, Mutex},
    time::Duration,
};

use axum::{
    Json,
    body::Bytes,
    extract::{Path, State},
    http::{HeaderMap, StatusCode, header},
    response::{IntoResponse, Response},
};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use serde_json::json;
use tokio::time::Instant;

use crate::{
    domain::{
        identita::TacitusId,
        relay::{
            MAX_SYNC_BLOB_BYTES, MAX_VOICE_BLOB_BYTES, SYNC_BLOB_TTL_SECS, VOICE_BLOB_TTL_SECS,
        },
    },
    infrastructure::storage::{ErroreStorage, SqliteStore},
};

use super::router::{StatoHttp, origine_opzionale_valida};

const MASSIMI_UPLOAD_VOCALI_PER_FINESTRA: usize = 20;
const FINESTRA_UPLOAD_VOCALI: Duration = Duration::from_secs(60);
const MASSIMI_DOWNLOAD_VOCALI_PER_FINESTRA: usize = 120;
const FINESTRA_DOWNLOAD_VOCALI: Duration = Duration::from_secs(60);
const MASSIMI_UPLOAD_SYNC_PER_FINESTRA: usize = 60;
const FINESTRA_UPLOAD_SYNC: Duration = Duration::from_secs(60);
const MASSIMI_DOWNLOAD_SYNC_PER_FINESTRA: usize = 180;
const FINESTRA_DOWNLOAD_SYNC: Duration = Duration::from_secs(60);
const MASSIME_IDENTITA_TRACCIATE_MEDIA: usize = 4_096;

#[derive(Clone, Default)]
pub(super) struct LimitiFinestraPerIdentita(Arc<Mutex<HashMap<TacitusId, VecDeque<Instant>>>>);

fn elimina_istanti_scaduti(eventi: &mut VecDeque<Instant>, ora: Instant, finestra: Duration) {
    while eventi
        .front()
        .is_some_and(|istante| ora.duration_since(*istante) >= finestra)
    {
        eventi.pop_front();
    }
}

fn elimina_identita_scadute(
    mappa: &mut HashMap<TacitusId, VecDeque<Instant>>,
    ora: Instant,
    finestra: Duration,
) {
    mappa.retain(|_, eventi| {
        elimina_istanti_scaduti(eventi, ora, finestra);
        !eventi.is_empty()
    });
}

impl LimitiFinestraPerIdentita {
    pub(super) fn pulisci_scaduti(&self, ora: Instant, finestra: Duration) {
        let mut mappa = self
            .0
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if !mappa.is_empty() {
            elimina_identita_scadute(&mut mappa, ora, finestra);
        }
    }

    pub(super) fn ammetti(
        &self,
        identita: &TacitusId,
        ora: Instant,
        finestra: Duration,
        massimo: usize,
    ) -> Result<(), StatusCode> {
        let mut mappa = self
            .0
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if !mappa.contains_key(identita) && mappa.len() >= MASSIME_IDENTITA_TRACCIATE_MEDIA {
            elimina_identita_scadute(&mut mappa, ora, finestra);
            if mappa.len() >= MASSIME_IDENTITA_TRACCIATE_MEDIA {
                return Err(StatusCode::SERVICE_UNAVAILABLE);
            }
        }
        let eventi = mappa.entry(identita.clone()).or_default();
        elimina_istanti_scaduti(eventi, ora, finestra);
        if eventi.len() >= massimo {
            return Err(StatusCode::TOO_MANY_REQUESTS);
        }
        eventi.push_back(ora);
        Ok(())
    }
}

#[derive(Clone, Default)]
pub(super) struct LimitiUploadMedia {
    upload: LimitiFinestraPerIdentita,
    download: LimitiFinestraPerIdentita,
    sync_upload: LimitiFinestraPerIdentita,
    sync_download: LimitiFinestraPerIdentita,
    attachment_upload: LimitiFinestraPerIdentita,
    attachment_download: LimitiFinestraPerIdentita,
}

impl LimitiUploadMedia {
    pub(super) fn ammetti(&self, identita: &TacitusId, ora: Instant) -> Result<(), StatusCode> {
        self.upload.ammetti(
            identita,
            ora,
            FINESTRA_UPLOAD_VOCALI,
            MASSIMI_UPLOAD_VOCALI_PER_FINESTRA,
        )
    }

    pub(super) fn ammetti_download(
        &self,
        identita: &TacitusId,
        ora: Instant,
    ) -> Result<(), StatusCode> {
        self.download.ammetti(
            identita,
            ora,
            FINESTRA_DOWNLOAD_VOCALI,
            MASSIMI_DOWNLOAD_VOCALI_PER_FINESTRA,
        )
    }

    pub(super) fn ammetti_upload_sync(
        &self,
        identita: &TacitusId,
        ora: Instant,
    ) -> Result<(), StatusCode> {
        self.sync_upload.ammetti(
            identita,
            ora,
            FINESTRA_UPLOAD_SYNC,
            MASSIMI_UPLOAD_SYNC_PER_FINESTRA,
        )
    }

    pub(super) fn ammetti_download_sync(
        &self,
        identita: &TacitusId,
        ora: Instant,
    ) -> Result<(), StatusCode> {
        self.sync_download.ammetti(
            identita,
            ora,
            FINESTRA_DOWNLOAD_SYNC,
            MASSIMI_DOWNLOAD_SYNC_PER_FINESTRA,
        )
    }
}

fn estrai_bearer_token(headers: &HeaderMap) -> Option<&str> {
    let raw = headers.get(header::AUTHORIZATION)?.to_str().ok()?.trim();
    raw.strip_prefix("Bearer ")
        .or_else(|| raw.strip_prefix("bearer "))
        .map(str::trim)
        .filter(|token| !token.is_empty())
}

fn genera_blob_id() -> String {
    let mut bytes = [0_u8; 32];
    getrandom::fill(&mut bytes).expect("generatore casuale OS non disponibile");
    URL_SAFE_NO_PAD.encode(bytes)
}

pub(super) fn autorizza_media(
    stato: &StatoHttp,
    headers: &HeaderMap,
    now: i64,
) -> Result<TacitusId, StatusCode> {
    if !stato.relay.operativo() {
        return Err(StatusCode::SERVICE_UNAVAILABLE);
    }
    if !origine_opzionale_valida(headers, &stato.configurazione) {
        return Err(StatusCode::FORBIDDEN);
    }
    estrai_bearer_token(headers)
        .and_then(|token| stato.media_tokens.verifica(token, now))
        .ok_or(StatusCode::UNAUTHORIZED)
}

fn autorizza_blocco(
    stato: &StatoHttp,
    headers: &HeaderMap,
    now: i64,
    upload: bool,
) -> Result<(), StatusCode> {
    let id = autorizza_media(stato, headers, now)?;
    let (limiter, maximum) = if upload {
        (&stato.limiti_media.attachment_upload, 80)
    } else {
        (&stato.limiti_media.attachment_download, 160)
    };
    limiter.ammetti(&id, Instant::now(), Duration::from_secs(60), maximum)
}

fn errore_autorizzazione_blocco(status: StatusCode) -> Response {
    if status == StatusCode::TOO_MANY_REQUESTS {
        (status, [("retry-after", "60")]).into_response()
    } else {
        status.into_response()
    }
}

pub(super) async fn carica_blocco(
    State(stato): State<StatoHttp>,
    Path(digest): Path<String>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    let now = SqliteStore::now_unix_secs();
    if let Err(status) = autorizza_blocco(&stato, &headers, now, true) {
        return errore_autorizzazione_blocco(status);
    }
    let store = stato.relay.store().clone();
    let result =
        tokio::task::spawn_blocking(move || store.salva_blocco_allegato(&digest, &body, now)).await;
    match result {
        Ok(Ok(())) => StatusCode::NO_CONTENT,
        Ok(Err(ErroreStorage::InvalidData)) => StatusCode::BAD_REQUEST,
        Ok(Err(ErroreStorage::AttachmentStoreFull)) => StatusCode::INSUFFICIENT_STORAGE,
        Ok(Err(ErroreStorage::PayloadTooLarge)) => StatusCode::PAYLOAD_TOO_LARGE,
        _ => StatusCode::SERVICE_UNAVAILABLE,
    }
    .into_response()
}

pub(super) async fn scarica_blocco(
    State(stato): State<StatoHttp>,
    Path(digest): Path<String>,
    headers: HeaderMap,
) -> Response {
    let now = SqliteStore::now_unix_secs();
    if let Err(status) = autorizza_blocco(&stato, &headers, now, false) {
        return errore_autorizzazione_blocco(status);
    }
    if digest.len() != 43 || !blob_id_valido(&digest) {
        return StatusCode::NOT_FOUND.into_response();
    }
    let store = stato.relay.store().clone();
    let result =
        tokio::task::spawn_blocking(move || store.leggi_blocco_allegato(&digest, now)).await;
    match result {
        Ok(Ok(Some(bytes))) => (
            StatusCode::OK,
            [
                (header::CONTENT_TYPE, "application/octet-stream"),
                (header::CACHE_CONTROL, "no-store"),
            ],
            bytes,
        )
            .into_response(),
        Ok(Ok(None)) => StatusCode::NOT_FOUND.into_response(),
        _ => StatusCode::SERVICE_UNAVAILABLE.into_response(),
    }
}

fn blob_id_valido(blob_id: &str) -> bool {
    (16..=64).contains(&blob_id.len())
        && blob_id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
}

pub(super) async fn carica_voce(
    State(stato): State<StatoHttp>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    if !stato.relay.operativo() {
        return StatusCode::SERVICE_UNAVAILABLE.into_response();
    }
    if !origine_opzionale_valida(&headers, &stato.configurazione) {
        return StatusCode::FORBIDDEN.into_response();
    }
    let now = SqliteStore::now_unix_secs();
    let Some(token) = estrai_bearer_token(&headers) else {
        return StatusCode::UNAUTHORIZED.into_response();
    };
    let Some(tacitus_id) = stato.media_tokens.verifica(token, now) else {
        return StatusCode::UNAUTHORIZED.into_response();
    };
    if let Err(status) = stato.limiti_media.ammetti(&tacitus_id, Instant::now()) {
        return if status == StatusCode::TOO_MANY_REQUESTS {
            (status, [("retry-after", "60")]).into_response()
        } else {
            status.into_response()
        };
    }
    if body.is_empty() {
        return StatusCode::BAD_REQUEST.into_response();
    }
    if body.len() > MAX_VOICE_BLOB_BYTES {
        return StatusCode::PAYLOAD_TOO_LARGE.into_response();
    }

    let blob_id = genera_blob_id();
    let expires_at = now.saturating_add(VOICE_BLOB_TTL_SECS);
    let size_bytes = body.len();
    let store = stato.relay.store().clone();
    let blob_id_db = blob_id.clone();

    let risultato = tokio::task::spawn_blocking(move || {
        store.salva_voice_blob(&blob_id_db, &body, now, expires_at)
    })
    .await;

    match risultato {
        Ok(Ok(())) => (
            StatusCode::CREATED,
            Json(json!({
                "blob_id": blob_id,
                "expires_at": expires_at,
                "size_bytes": size_bytes,
            })),
        )
            .into_response(),
        Ok(Err(ErroreStorage::PayloadTooLarge)) => StatusCode::PAYLOAD_TOO_LARGE.into_response(),
        Ok(Err(ErroreStorage::InvalidData)) => StatusCode::BAD_REQUEST.into_response(),
        Ok(Err(ErroreStorage::VoiceStoreFull)) => StatusCode::INSUFFICIENT_STORAGE.into_response(),
        Ok(Err(_)) | Err(_) => {
            tracing::warn!(evento = "errore_salvataggio_voice_blob");
            StatusCode::SERVICE_UNAVAILABLE.into_response()
        }
    }
}

pub(super) async fn scarica_voce(
    State(stato): State<StatoHttp>,
    Path(blob_id): Path<String>,
    headers: HeaderMap,
) -> Response {
    if !stato.relay.operativo() {
        return StatusCode::SERVICE_UNAVAILABLE.into_response();
    }
    if !origine_opzionale_valida(&headers, &stato.configurazione) {
        return StatusCode::FORBIDDEN.into_response();
    }
    let now = SqliteStore::now_unix_secs();
    let Some(token) = estrai_bearer_token(&headers) else {
        return StatusCode::UNAUTHORIZED.into_response();
    };
    let Some(tacitus_id) = stato.media_tokens.verifica(token, now) else {
        return StatusCode::UNAUTHORIZED.into_response();
    };
    if let Err(status) = stato
        .limiti_media
        .ammetti_download(&tacitus_id, Instant::now())
    {
        return if status == StatusCode::TOO_MANY_REQUESTS {
            (status, [("retry-after", "60")]).into_response()
        } else {
            status.into_response()
        };
    }
    if !blob_id_valido(&blob_id) {
        return StatusCode::NOT_FOUND.into_response();
    }

    let store = stato.relay.store().clone();
    let risultato =
        tokio::task::spawn_blocking(move || store.leggi_voice_blob(&blob_id, now)).await;

    match risultato {
        Ok(Ok(Some(bytes))) => (
            StatusCode::OK,
            [
                (header::CONTENT_TYPE, "application/octet-stream"),
                (header::CACHE_CONTROL, "private, max-age=86400"),
            ],
            bytes,
        )
            .into_response(),
        Ok(Ok(None)) => StatusCode::NOT_FOUND.into_response(),
        Ok(Err(_)) | Err(_) => {
            tracing::warn!(evento = "errore_lettura_voice_blob");
            StatusCode::SERVICE_UNAVAILABLE.into_response()
        }
    }
}

pub(super) async fn carica_sync(
    State(stato): State<StatoHttp>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    if !stato.relay.operativo() {
        return StatusCode::SERVICE_UNAVAILABLE.into_response();
    }
    if !origine_opzionale_valida(&headers, &stato.configurazione) {
        return StatusCode::FORBIDDEN.into_response();
    }
    let now = SqliteStore::now_unix_secs();
    let Some(token) = estrai_bearer_token(&headers) else {
        return StatusCode::UNAUTHORIZED.into_response();
    };
    let Some(tacitus_id) = stato.media_tokens.verifica(token, now) else {
        return StatusCode::UNAUTHORIZED.into_response();
    };
    if let Err(status) = stato
        .limiti_media
        .ammetti_upload_sync(&tacitus_id, Instant::now())
    {
        return if status == StatusCode::TOO_MANY_REQUESTS {
            (status, [("retry-after", "60")]).into_response()
        } else {
            status.into_response()
        };
    }
    if body.is_empty() {
        return StatusCode::BAD_REQUEST.into_response();
    }
    if body.len() > MAX_SYNC_BLOB_BYTES {
        return StatusCode::PAYLOAD_TOO_LARGE.into_response();
    }

    let blob_id = genera_blob_id();
    let expires_at = now.saturating_add(SYNC_BLOB_TTL_SECS);
    let size_bytes = body.len();
    let store = stato.relay.store().clone();
    let blob_id_db = blob_id.clone();

    let risultato = tokio::task::spawn_blocking(move || {
        store.salva_sync_blob(&blob_id_db, &tacitus_id, &body, now, expires_at)
    })
    .await;

    match risultato {
        Ok(Ok(())) => (
            StatusCode::CREATED,
            Json(json!({
                "blob_id": blob_id,
                "expires_at": expires_at,
                "size_bytes": size_bytes,
            })),
        )
            .into_response(),
        Ok(Err(ErroreStorage::PayloadTooLarge)) => StatusCode::PAYLOAD_TOO_LARGE.into_response(),
        Ok(Err(ErroreStorage::InvalidData)) => StatusCode::BAD_REQUEST.into_response(),
        Ok(Err(_)) | Err(_) => {
            tracing::warn!(evento = "errore_salvataggio_sync_blob");
            StatusCode::SERVICE_UNAVAILABLE.into_response()
        }
    }
}

pub(super) async fn scarica_sync(
    State(stato): State<StatoHttp>,
    Path(blob_id): Path<String>,
    headers: HeaderMap,
) -> Response {
    if !stato.relay.operativo() {
        return StatusCode::SERVICE_UNAVAILABLE.into_response();
    }
    if !origine_opzionale_valida(&headers, &stato.configurazione) {
        return StatusCode::FORBIDDEN.into_response();
    }
    let now = SqliteStore::now_unix_secs();
    let Some(token) = estrai_bearer_token(&headers) else {
        return StatusCode::UNAUTHORIZED.into_response();
    };
    let Some(tacitus_id) = stato.media_tokens.verifica(token, now) else {
        return StatusCode::UNAUTHORIZED.into_response();
    };
    if let Err(status) = stato
        .limiti_media
        .ammetti_download_sync(&tacitus_id, Instant::now())
    {
        return if status == StatusCode::TOO_MANY_REQUESTS {
            (status, [("retry-after", "60")]).into_response()
        } else {
            status.into_response()
        };
    }
    if !blob_id_valido(&blob_id) {
        return StatusCode::NOT_FOUND.into_response();
    }

    let store = stato.relay.store().clone();
    let risultato =
        tokio::task::spawn_blocking(move || store.leggi_sync_blob(&blob_id, &tacitus_id, now))
            .await;

    match risultato {
        Ok(Ok(Some(bytes))) => (
            StatusCode::OK,
            [
                (header::CONTENT_TYPE, "application/octet-stream"),
                (header::CACHE_CONTROL, "private, max-age=86400"),
            ],
            bytes,
        )
            .into_response(),
        Ok(Ok(None)) => StatusCode::NOT_FOUND.into_response(),
        Ok(Err(_)) | Err(_) => {
            tracing::warn!(evento = "errore_lettura_sync_blob");
            StatusCode::SERVICE_UNAVAILABLE.into_response()
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn identita_da_indice(indice: u32) -> TacitusId {
        let mut bytes = [0_u8; 16];
        bytes[0..4].copy_from_slice(&indice.to_be_bytes());
        TacitusId::from_bytes(bytes)
    }

    #[test]
    fn il_rate_limit_download_si_ripristina_dopo_la_finestra_ed_evita_crescita_illimitata() {
        // Given: a fresh media limiter at instant t0
        let limiti = LimitiUploadMedia::default();
        let t0 = Instant::now();
        let alice = identita_da_indice(0);

        // When: Alice exhausts her 120 download quota at t0
        for _ in 0..MASSIMI_DOWNLOAD_VOCALI_PER_FINESTRA {
            assert_eq!(limiti.ammetti_download(&alice, t0), Ok(()));
        }

        // Then: the 121st request at t0 is rejected with 429, and t0 + 60s resets the window
        assert_eq!(
            limiti.ammetti_download(&alice, t0),
            Err(StatusCode::TOO_MANY_REQUESTS)
        );
        let t1 = t0 + FINESTRA_DOWNLOAD_VOCALI;
        assert_eq!(limiti.ammetti_download(&alice, t1), Ok(()));

        // When: filling all 4,096 tracked identity slots within the active window at t1
        for idx in 1..MASSIME_IDENTITA_TRACCIATE_MEDIA as u32 {
            assert_eq!(
                limiti.ammetti_download(&identita_da_indice(idx), t1),
                Ok(())
            );
        }
        let overflow_id = identita_da_indice(MASSIME_IDENTITA_TRACCIATE_MEDIA as u32);

        // Then: a 4,097th active identity at t1 fails closed with 503 Service Unavailable
        assert_eq!(
            limiti.ammetti_download(&overflow_id, t1),
            Err(StatusCode::SERVICE_UNAVAILABLE)
        );

        // When: the window elapses (t2 = t1 + 60s) and the new identity arrives
        let t2 = t1 + FINESTRA_DOWNLOAD_VOCALI;
        assert_eq!(limiti.ammetti_download(&overflow_id, t2), Ok(()));

        // Then: expired identities were evicted and map size stays bounded to 1
        let mappa = limiti
            .download
            .0
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        assert_eq!(mappa.len(), 1);
    }

    #[test]
    fn il_rate_limit_sync_applica_60_upload_e_180_download_indipendenti_dai_vocali() {
        // Given: a fresh media limiter at t0
        let limiti = LimitiUploadMedia::default();
        let t0 = Instant::now();
        let alice = identita_da_indice(7);

        // When / Then: 60 sync uploads allowed, 61st rejected with 429, voice upload unaffected
        for _ in 0..MASSIMI_UPLOAD_SYNC_PER_FINESTRA {
            assert_eq!(limiti.ammetti_upload_sync(&alice, t0), Ok(()));
        }
        assert_eq!(
            limiti.ammetti_upload_sync(&alice, t0),
            Err(StatusCode::TOO_MANY_REQUESTS)
        );
        assert_eq!(limiti.ammetti(&alice, t0), Ok(()));

        // When / Then: 180 sync downloads allowed, 181st rejected with 429, voice download unaffected
        for _ in 0..MASSIMI_DOWNLOAD_SYNC_PER_FINESTRA {
            assert_eq!(limiti.ammetti_download_sync(&alice, t0), Ok(()));
        }
        assert_eq!(
            limiti.ammetti_download_sync(&alice, t0),
            Err(StatusCode::TOO_MANY_REQUESTS)
        );
        assert_eq!(limiti.ammetti_download(&alice, t0), Ok(()));

        // When: window elapses (t0 + 60s) -> both sync upload and sync download reset
        let t1 = t0 + FINESTRA_DOWNLOAD_SYNC;
        assert_eq!(limiti.ammetti_upload_sync(&alice, t1), Ok(()));
        assert_eq!(limiti.ammetti_download_sync(&alice, t1), Ok(()));
    }
}
