//! Adattatore per la sola API pubblica di Wikimedia Commons.
//! I dati della Sessione, gli header del dispositivo e la Conversazione restano fuori da qui.
use std::{
    collections::VecDeque,
    sync::{Arc, Mutex},
    time::Duration,
};

use axum::http::{StatusCode, header};
use reqwest::{Client, RequestBuilder, redirect};
use serde::Deserialize;
use serde_json::Value;
use tokio::{sync::Semaphore, time::Instant};
use url::Url;

use super::{Animazione, MAX_MEDIA_BYTES};
use crate::infrastructure::{media_token::sha1_digest, push::AntiSsrfDnsResolver};

const API: &str = "https://commons.wikimedia.org/w/api.php";
const MAX_JSON_BYTES: usize = 256 * 1024;
const LIMITE_RICHIESTE: usize = 180;
const MINUTO: Duration = Duration::from_secs(60);
const ERRORE: StatusCode = StatusCode::BAD_GATEWAY;

pub(super) struct Wikimedia {
    client: Client,
    permessi: Semaphore,
    traffico: Mutex<Traffico>,
}

// Il limite globale contiene solo istanti monotoni, senza collegamenti a utenti o termini.
#[derive(Default)]
struct Traffico {
    richieste: VecDeque<Instant>,
    ripresa: Option<Instant>,
    ripresa_ricerca: Option<Instant>,
}

impl Wikimedia {
    pub(super) fn nuovo() -> Self {
        let client = Client::builder()
            .user_agent(concat!(
                "TacitusGIF/",
                env!("CARGO_PKG_VERSION"),
                " (https://github.com/ethos-adamas/tacitus)"
            ))
            .https_only(true)
            .no_proxy()
            .dns_resolver(Arc::new(AntiSsrfDnsResolver::new()))
            .redirect(redirect::Policy::none())
            .referer(false)
            .connect_timeout(Duration::from_secs(2))
            .timeout(Duration::from_secs(5))
            .build()
            .expect("inizializzazione HTTPS Wikimedia");
        Self {
            client,
            permessi: Semaphore::new(3),
            traffico: Mutex::default(),
        }
    }

    pub(super) async fn cerca(
        &self,
        termini: &[&str],
        attesa: Duration,
    ) -> Result<Vec<Animazione>, StatusCode> {
        // Il client invia solo testo libero. Namespace, operatori e filtri
        // appartengono esclusivamente all'adattatore.
        let parole = termini
            .iter()
            .copied()
            .filter(|p| p.chars().all(char::is_alphanumeric))
            .collect::<Vec<_>>()
            .join(" ");
        if parole.is_empty() {
            return Ok(vec![]);
        }
        if self
            .traffico
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .ripresa_ricerca
            .is_some_and(|t| Instant::now() < t)
        {
            return Err(StatusCode::SERVICE_UNAVAILABLE);
        }
        let ricerca = format!(
            r#"intitle:"{parole}" filemime:"image/gif" filesize:5,1024 filew:96,640 fileh:96,640 haswbstatement:P275=Q6938433|P6216=Q19652"#
        );
        let parametri = [
            ("generator", "search"),
            ("gsrnamespace", "6"),
            ("gsrlimit", "30"),
            ("gsrsearch", &ricerca),
        ];
        let pagine = tokio::time::timeout(attesa, self.metadati(&parametri))
            .await
            .unwrap_or(Err(StatusCode::SERVICE_UNAVAILABLE));
        // CirrusSearch può segnalare sovraccarico anche su HTTP 200. Lasciamo
        // funzionare le anteprime già trovate e sospendiamo solo le ricerche.
        if pagine.is_err() {
            self.traffico
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .ripresa_ricerca = Some(Instant::now() + Duration::from_secs(3));
        }
        Ok(pagine?
            .into_iter()
            .map(|pagina| pagina.animazione)
            .filter(|voce| {
                let titolo = voce.title.to_lowercase();
                let parole_titolo = super::termini::parole(&titolo);
                parole
                    .split_whitespace()
                    .all(|parola| parole_titolo.contains(&parola))
            })
            .collect())
    }

    pub(super) async fn scarica(&self, id: &str) -> Result<Vec<u8>, StatusCode> {
        // Verifica di nuovo licenza e revisione. Non salviamo né le ricerche né i loro risultati.
        let (pagina, revisione) = id
            .strip_prefix("wm-")
            .and_then(|valore| valore.split_once('-'))
            .filter(|(pagina, revisione)| {
                pagina.parse::<u64>().is_ok_and(|n| n > 0)
                    && revisione.len() == 40
                    && revisione.bytes().all(|c| c.is_ascii_hexdigit())
            })
            .ok_or(StatusCode::NOT_FOUND)?;
        let file = self
            .metadati(&[("pageids", pagina)])
            .await?
            .into_iter()
            .find(|file| file.animazione.id == id)
            .ok_or(StatusCode::NOT_FOUND)?;
        let dati = self
            .leggi(self.client.get(file.url), "image/gif", file.byte)
            .await?;
        if dati.len() != file.byte
            || dati.len() < 14
            || !matches!(&dati[..6], b"GIF89a" | b"GIF87a")
            || u16::from_le_bytes([dati[6], dati[7]]) != file.larghezza
            || u16::from_le_bytes([dati[8], dati[9]]) != file.altezza
            || dati.last() != Some(&0x3b)
        {
            return Err(ERRORE);
        }
        // SHA-1 è il checksum della revisione pubblicato da Commons.
        let digest: String = sha1_digest(&dati)
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect();
        if digest != revisione {
            return Err(ERRORE);
        }
        Ok(dati)
    }

    async fn metadati(&self, parametri: &[(&str, &str)]) -> Result<Vec<FileCommons>, StatusCode> {
        let mut campi = vec![
            ("action", "query"),
            ("format", "json"),
            ("formatversion", "2"),
            ("prop", "imageinfo"),
            ("iiprop", "size|url|sha1|mime|metadata|extmetadata"),
            (
                "iiextmetadatafilter",
                "LicenseShortName|LicenseUrl|Copyrighted|Restrictions",
            ),
        ];
        campi.extend_from_slice(parametri);
        let richiesta = self
            .client
            .post(API)
            .header("Promise-Non-Write-API-Action", "true")
            .form(&campi);
        let dati = self
            .leggi(richiesta, "application/json", MAX_JSON_BYTES)
            .await?;
        let risposta: Value = serde_json::from_slice(&dati).map_err(|_| ERRORE)?;
        if risposta["error"]["code"] == "cirrussearch-too-busy-error" {
            return Err(StatusCode::SERVICE_UNAVAILABLE);
        }
        if risposta.get("error").is_some()
            || risposta.get("batchcomplete") != Some(&Value::Bool(true))
        {
            return Err(ERRORE);
        }
        let Some(query) = risposta.get("query") else {
            return Ok(vec![]);
        };
        let pagine = query["pages"].as_array().ok_or(ERRORE)?;
        let mut valide: Vec<_> = pagine.iter().filter_map(FileCommons::valida).collect();
        valide.sort_by_key(|file| file.posizione);
        Ok(valide)
    }

    async fn leggi(
        &self,
        richiesta: RequestBuilder,
        tipo: &str,
        massimo: usize,
    ) -> Result<Vec<u8>, StatusCode> {
        let _permesso = self
            .permessi
            .try_acquire()
            .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?;
        self.ammetti()?;
        let mut risposta = richiesta.send().await.map_err(|_| ERRORE)?;
        if matches!(
            risposta.status(),
            StatusCode::TOO_MANY_REQUESTS | StatusCode::SERVICE_UNAVAILABLE
        ) {
            let attesa = risposta
                .headers()
                .get(header::RETRY_AFTER)
                .and_then(|v| v.to_str().ok()?.parse::<u32>().ok())
                .map(|s| Duration::from_secs(u64::from(s)))
                .unwrap_or(MINUTO);
            let mut traffico = self
                .traffico
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            traffico.ripresa = traffico.ripresa.max(Some(Instant::now() + attesa));
            return Err(StatusCode::SERVICE_UNAVAILABLE);
        }
        if risposta.status() != StatusCode::OK
            || risposta
                .content_length()
                .is_some_and(|byte| byte > massimo as u64)
            || !risposta
                .headers()
                .get(header::CONTENT_TYPE)
                .and_then(|v| v.to_str().ok())
                .and_then(|v| v.split(';').next())
                .is_some_and(|mime| mime.trim().eq_ignore_ascii_case(tipo))
        {
            return Err(ERRORE);
        }
        let mut dati = Vec::new();
        while let Some(blocco) = risposta.chunk().await.map_err(|_| ERRORE)? {
            if blocco.len() > massimo - dati.len() {
                return Err(ERRORE);
            }
            dati.extend_from_slice(&blocco);
        }
        Ok(dati)
    }

    fn ammetti(&self) -> Result<(), StatusCode> {
        let mut traffico = self
            .traffico
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let ora = Instant::now();
        while traffico
            .richieste
            .front()
            .is_some_and(|t| ora.duration_since(*t) >= MINUTO)
        {
            traffico.richieste.pop_front();
        }
        if traffico.ripresa.is_some_and(|t| ora < t) || traffico.richieste.len() >= LIMITE_RICHIESTE
        {
            return Err(StatusCode::SERVICE_UNAVAILABLE);
        }
        traffico.richieste.push_back(ora);
        Ok(())
    }
}

struct FileCommons {
    animazione: Animazione,
    posizione: u64,
    url: Url,
    byte: usize,
    larghezza: u16,
    altezza: u16,
}

#[derive(Deserialize)]
struct Informazioni<'a> {
    mime: &'a str,
    width: u16,
    height: u16,
    size: usize,
    duration: f64,
    sha1: &'a str,
    url: &'a str,
}

impl FileCommons {
    fn valida(pagina: &Value) -> Option<Self> {
        let id = pagina["pageid"].as_u64()?;
        let titolo = pagina["title"].as_str()?.strip_prefix("File:")?;
        let file = pagina["imageinfo"].as_array()?.first()?;
        let info = Informazioni::deserialize(file).ok()?;
        let metadati = file["metadata"].as_array()?;
        let valore = |nome: &str| {
            metadati
                .iter()
                .find(|voce| voce["name"] == nome)
                .map(|voce| &voce["value"])
        };
        let fotogrammi = valore("frameCount")?.as_u64()?;
        if id == 0
            || pagina["ns"] != 6
            || info.mime != "image/gif"
            || !(96..=640).contains(&info.width)
            || !(96..=640).contains(&info.height)
            || !(1..=MAX_MEDIA_BYTES).contains(&info.size)
            || !(0.1..=8.0).contains(&info.duration)
            || !(2..=160).contains(&fotogrammi)
            || !valore("looped")?.as_bool()?
            || u64::from(info.width) * u64::from(info.height) * fotogrammi > 24_000_000
            || info.sha1.len() != 40
            || !info.sha1.bytes().all(|c| c.is_ascii_hexdigit())
            || !licenza_libera(&file["extmetadata"])
            || !titolo.to_ascii_lowercase().ends_with(".gif")
            || super::contiene_controlli(titolo)
            || titolo.contains("://")
        {
            return None;
        }
        let titolo = titolo[..titolo.len() - 4].trim();
        if titolo.is_empty() {
            return None;
        }
        Some(Self {
            animazione: Animazione {
                id: format!("wm-{id}-{}", info.sha1),
                title: titolo.chars().take(80).collect(),
            },
            posizione: pagina["index"].as_u64().unwrap_or(0),
            url: originale_wikimedia(info.url)?,
            byte: info.size,
            larghezza: info.width,
            altezza: info.height,
        })
    }
}

fn licenza_libera(info: &Value) -> bool {
    if info["Restrictions"]["value"] != "" {
        return false;
    }
    match info["LicenseShortName"]["value"].as_str() {
        Some("Public domain") => info["Copyrighted"]["value"] == "False",
        Some("CC0") => info["LicenseUrl"]["value"]
            .as_str()
            .and_then(|raw| Url::parse(raw).ok())
            .is_some_and(|url| {
                matches!(url.scheme(), "http" | "https")
                    && url.host_str() == Some("creativecommons.org")
                    && url.path().trim_end_matches('/').split("/deed.").next()
                        == Some("/publicdomain/zero/1.0")
            }),
        _ => false,
    }
}

fn originale_wikimedia(raw: &str) -> Option<Url> {
    let mut url = Url::parse(raw).ok()?;
    if url.scheme() != "https"
        || url.host_str() != Some("upload.wikimedia.org")
        || url.port().is_some()
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return None;
    }
    let percorso = url.path().strip_prefix("/wikipedia/commons/")?;
    let (a, resto) = percorso.split_once('/')?;
    let (ab, nome) = resto.split_once('/')?;
    if a.len() != 1
        || ab.len() != 2
        || !ab.starts_with(a)
        || !ab.bytes().all(|b| b.is_ascii_hexdigit())
        || nome.contains('/')
        || !nome.to_ascii_lowercase().ends_with(".gif")
    {
        return None;
    }
    url.set_query(None);
    url.set_fragment(None);
    Some(url)
}
