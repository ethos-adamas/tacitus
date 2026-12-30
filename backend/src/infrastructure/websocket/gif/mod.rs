//! Solo ricerca e anteprima. L'invio segue il normale percorso degli allegati cifrati.
mod catalogo;
mod commons;
mod termini;

use std::{sync::Arc, time::Duration};

use axum::{
    Json, Router,
    body::Bytes,
    extract::{DefaultBodyLimit, FromRequest, Request, State},
    http::{StatusCode, header},
    middleware::map_response,
    response::{IntoResponse, Response},
    routing::post,
};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use tokio::time::Instant;

use super::{
    media::{LimitiFinestraPerIdentita, autorizza_media},
    router::StatoHttp,
};
use crate::infrastructure::storage::SqliteStore;
use commons::Wikimedia;

const MAX_RISULTATI: usize = 12;
const MIN_RISULTATI_CATALOGO: usize = 4;
const MAX_MEDIA_BYTES: usize = 1024 * 1024;
const FINESTRA_GIF: Duration = Duration::from_secs(60);

pub(super) struct ProxyGif {
    ricerche: LimitiFinestraPerIdentita,
    contenuti: LimitiFinestraPerIdentita,
    commons: Option<Wikimedia>,
}

impl ProxyGif {
    pub(super) fn nuovo(usa_commons: bool) -> Self {
        Self {
            ricerche: LimitiFinestraPerIdentita::default(),
            contenuti: LimitiFinestraPerIdentita::default(),
            commons: usa_commons.then(Wikimedia::nuovo),
        }
    }

    pub(super) fn avvia_pulizia_periodica(self: &Arc<Self>) {
        let debole = Arc::downgrade(self);
        tokio::spawn(async move {
            loop {
                tokio::time::sleep(Duration::from_secs(30)).await;
                let Some(proxy) = debole.upgrade() else {
                    break;
                };
                let ora = Instant::now();
                proxy.ricerche.pulisci_scaduti(ora, FINESTRA_GIF);
                proxy.contenuti.pulisci_scaduti(ora, FINESTRA_GIF);
            }
        });
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Ricerca {
    query: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Contenuto {
    id: String,
}

#[derive(Serialize)]
struct Animazione {
    id: String,
    title: String,
}

#[derive(Serialize)]
struct Risultati {
    results: Vec<Animazione>,
}

pub(super) fn rotte() -> Router<StatoHttp> {
    Router::new()
        .route("/search", post(cerca))
        .route("/content", post(scarica))
        .layer(DefaultBodyLimit::max(1024))
        .layer(map_response(senza_cache))
}

async fn senza_cache(mut risposta: Response) -> Response {
    let riprova = risposta.status() == StatusCode::TOO_MANY_REQUESTS;
    let headers = risposta.headers_mut();
    headers.insert(
        header::CACHE_CONTROL,
        header::HeaderValue::from_static("no-store"),
    );
    headers.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        header::HeaderValue::from_static("nosniff"),
    );
    if riprova {
        headers.insert(header::RETRY_AFTER, header::HeaderValue::from_static("60"));
    }
    risposta
}

// Si autentica prima di leggere il body. Gli errori JSON non devono riportare
// al chiamante campi o valori del documento ricevuto.
async fn richiesta<T: DeserializeOwned>(
    stato: &StatoHttp,
    req: Request,
    limite: &LimitiFinestraPerIdentita,
    massimo: usize,
) -> Result<T, StatusCode> {
    let id = autorizza_media(stato, req.headers(), SqliteStore::now_unix_secs())?;
    if req.uri().query().is_some() {
        return Err(StatusCode::BAD_REQUEST);
    }
    if !req
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|valore| valore.to_str().ok())
        .and_then(|valore| valore.split(';').next())
        .is_some_and(|mime| mime.trim().eq_ignore_ascii_case("application/json"))
    {
        return Err(StatusCode::UNSUPPORTED_MEDIA_TYPE);
    }
    limite.ammetti(&id, Instant::now(), FINESTRA_GIF, massimo)?;
    let body = Bytes::from_request(req, stato)
        .await
        .map_err(|errore| errore.status())?;
    serde_json::from_slice(&body).map_err(|_| StatusCode::BAD_REQUEST)
}

async fn cerca(
    State(stato): State<StatoHttp>,
    req: Request,
) -> Result<Json<Risultati>, StatusCode> {
    let Ricerca { query } = richiesta(&stato, req, &stato.gif.ricerche, 20).await?;
    if query.trim().is_empty() || query.chars().count() > 80 || contiene_controlli(&query) {
        return Err(StatusCode::BAD_REQUEST);
    }
    let query = query
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase();
    let parole = termini::parole(&query);
    let mut results = catalogo::cerca(&parole);
    // Per le ricerche già coperte dal catalogo del relay evitiamo di
    // trasmettere le parole a terzi e di attendere risultati meno pertinenti.
    if results.len() < MIN_RISULTATI_CATALOGO
        && let Some(provider) = &stato.gif.commons
    {
        let attesa = match results.len() {
            0 => Duration::from_secs(3),
            1 => Duration::from_millis(1200),
            _ => Duration::from_millis(850),
        };
        match provider.cerca(&parole, attesa).await {
            Ok(esterne) => {
                for voce in esterne {
                    if results.len() == MAX_RISULTATI {
                        break;
                    }
                    // La stessa pagina può comparire sia come estratto selezionato
                    // sia come originale remoto, con checksum diversi.
                    let pagina = voce.id.rsplit_once('-').map(|(p, _)| p);
                    if !results
                        .iter()
                        .any(|r| r.id.rsplit_once('-').map(|(p, _)| p) == pagina)
                    {
                        results.push(voce);
                    }
                }
            }
            Err(status) if results.is_empty() => return Err(status),
            Err(_) => {} // I risultati Tacitus restano disponibili anche a provider saturo.
        }
    }
    Ok(Json(Risultati { results }))
}

fn contiene_controlli(testo: &str) -> bool {
    testo
        .chars()
        .any(|c| c.is_control() || matches!(c, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}'))
}

async fn scarica(State(stato): State<StatoHttp>, req: Request) -> Result<Response, StatusCode> {
    let Contenuto { id } = richiesta(&stato, req, &stato.gif.contenuti, 120).await?;
    if !(1..=64).contains(&id.len())
        || !id
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-'))
    {
        return Err(StatusCode::BAD_REQUEST);
    }
    if let Some((tipo, dati)) = catalogo::contenuto(&id) {
        return Ok(([(header::CONTENT_TYPE, tipo)], dati).into_response());
    }
    let provider = stato.gif.commons.as_ref().ok_or(StatusCode::NOT_FOUND)?;
    let gif = provider.scarica(&id).await?;
    Ok(([(header::CONTENT_TYPE, "image/gif")], gif).into_response())
}
