use std::{
    env, fmt,
    net::{IpAddr, SocketAddr},
    path::PathBuf,
};

use crate::domain::identita::TacitusId;

use super::{
    media_token::genera_credenziali_turn,
    push::{ErroreVapid, VapidConfig},
    wire::IceServerConfigWire,
};

const INDIRIZZO_METRICHE_DEFAULT: &str = "0.0.0.0:9090";

pub const DEFAULT_ICE_STUN_URLS: &[&str] = &[
    "stun:stun.l.google.com:19302",
    "stun:stun1.l.google.com:19302",
];

#[derive(Clone, PartialEq, Eq)]
pub struct TurnConfig {
    pub urls: Vec<String>,
    pub secret: String,
}

impl fmt::Debug for TurnConfig {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("TurnConfig")
            .field("urls", &self.urls)
            .field("secret", &"<redacted>")
            .finish()
    }
}

#[derive(Clone, Debug)]
pub struct Configurazione {
    pub indirizzo: SocketAddr,
    pub indirizzo_metriche: Option<SocketAddr>,
    pub origini_pubbliche: Vec<String>,
    pub proxy_fidati: Vec<IpAddr>,
    pub database_path: Option<PathBuf>,
    pub vapid: Option<VapidConfig>,
    pub ice_stun_urls: Vec<String>,
    pub turn: Option<TurnConfig>,
    pub media_token_secret: Option<String>,
}

impl Configurazione {
    /// L'immagine distribuita imposta GIF_PROVIDER=commons. Per disattivare Wikimedia
    /// usare GIF_PROVIDER=tacitus. Il catalogo del relay resta disponibile in entrambi i casi.
    pub(super) fn usa_wikimedia_commons() -> bool {
        env::var("GIF_PROVIDER").as_deref() == Ok("commons")
    }

    pub fn da_ambiente() -> Result<Self, ConfigurazioneNonValida> {
        let indirizzo = env::var("BIND_ADDRESS")
            .unwrap_or_else(|_| "0.0.0.0:3000".to_owned())
            .parse()
            .map_err(|_| ConfigurazioneNonValida::new("BIND_ADDRESS non valido"))?;
        let indirizzo_metriche = match env::var("METRICS_LISTEN_ADDR") {
            Ok(value) => Self::parse_indirizzo_metriche(Some(&value))?,
            Err(env::VarError::NotPresent) => Self::parse_indirizzo_metriche(None)?,
            Err(env::VarError::NotUnicode(_)) => {
                return Err(ConfigurazioneNonValida::new(
                    "METRICS_LISTEN_ADDR non UTF-8",
                ));
            }
        };
        let database_path = match env::var("DATABASE_PATH") {
            Ok(value) => Self::parse_database_path(Some(&value)),
            Err(env::VarError::NotPresent) => Self::parse_database_path(None),
            Err(env::VarError::NotUnicode(_)) => {
                return Err(ConfigurazioneNonValida::new("DATABASE_PATH non UTF-8"));
            }
        };
        let vapid_pub = leggi_env_opzionale("VAPID_PUBLIC_KEY")?;
        let vapid_priv = leggi_env_opzionale("VAPID_PRIVATE_KEY")?;
        let vapid_sub = leggi_env_opzionale("VAPID_SUBJECT")?;
        let vapid = Self::parse_vapid(
            vapid_pub.as_deref(),
            vapid_priv.as_deref(),
            vapid_sub.as_deref(),
        )?;
        let ice_stun_raw = leggi_env_opzionale("ICE_STUN_URLS")?;
        let ice_stun_urls = Self::parse_ice_stun_urls(ice_stun_raw.as_deref())?;
        let turn_urls_raw = leggi_env_opzionale("TURN_URLS")?;
        let turn_secret_raw = leggi_env_opzionale("TURN_SECRET")?;
        let turn = Self::parse_turn(turn_urls_raw.as_deref(), turn_secret_raw.as_deref())?;
        let media_token_secret = leggi_env_opzionale("MEDIA_TOKEN_SECRET")?
            .map(|raw| raw.trim().to_owned())
            .filter(|raw| !raw.is_empty());
        let origini_pubbliche = env::var("PUBLIC_ORIGINS")
            .map(|value| {
                value
                    .split(',')
                    .map(str::trim)
                    .filter(|value| !value.is_empty())
                    .map(|value| value.trim_end_matches('/').to_owned())
                    .collect()
            })
            .unwrap_or_default();
        let proxy_fidati = env::var("TRUSTED_PROXY_IPS")
            .unwrap_or_default()
            .split(',')
            .map(str::trim)
            .filter(|ip| !ip.is_empty())
            .map(|ip| {
                ip.parse()
                    .map_err(|_| ConfigurazioneNonValida::new("TRUSTED_PROXY_IPS non valido"))
            })
            .collect::<Result<Vec<_>, _>>()?;
        Ok(Self {
            indirizzo,
            indirizzo_metriche,
            origini_pubbliche,
            proxy_fidati,
            database_path,
            vapid,
            ice_stun_urls,
            turn,
            media_token_secret,
        })
    }

    /// Builds `ice_servers` payload for `auth.ready`, generating ephemeral RFC 5389 TURN credentials when configured.
    pub fn ice_servers_per_identita(
        &self,
        tacitus_id: &TacitusId,
        now_unix: i64,
    ) -> Option<Vec<IceServerConfigWire>> {
        let mut servers = Vec::new();
        if !self.ice_stun_urls.is_empty() {
            servers.push(IceServerConfigWire {
                urls: self.ice_stun_urls.clone(),
                username: None,
                credential: None,
            });
        }
        if let Some(turn) = &self.turn {
            let (username, credential) =
                genera_credenziali_turn(&turn.secret, tacitus_id, now_unix);
            servers.push(IceServerConfigWire {
                urls: turn.urls.clone(),
                username: Some(username),
                credential: Some(credential),
            });
        }
        if servers.is_empty() {
            None
        } else {
            Some(servers)
        }
    }

    /// Parses optional `ICE_STUN_URLS`: unset uses default public STUN servers; explicit empty disables STUN.
    pub fn parse_ice_stun_urls(
        valore: Option<&str>,
    ) -> Result<Vec<String>, ConfigurazioneNonValida> {
        let Some(raw) = valore else {
            return Ok(DEFAULT_ICE_STUN_URLS
                .iter()
                .map(|url| (*url).to_owned())
                .collect());
        };
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            return Ok(Vec::new());
        }
        let mut urls = Vec::new();
        for item in trimmed.split(',') {
            let url = item.trim();
            if url.is_empty() {
                continue;
            }
            if !url_ice_valida(url, &["stun:", "stuns:"]) {
                return Err(ConfigurazioneNonValida::new("ICE_STUN_URLS non valido"));
            }
            urls.push(url.to_owned());
        }
        Ok(urls)
    }

    /// Parses optional `TURN_URLS` and `TURN_SECRET` together; partial config is rejected.
    pub fn parse_turn(
        urls_raw: Option<&str>,
        secret_raw: Option<&str>,
    ) -> Result<Option<TurnConfig>, ConfigurazioneNonValida> {
        let urls_trimmed = urls_raw.map(str::trim).filter(|raw| !raw.is_empty());
        let secret_trimmed = secret_raw.map(str::trim).filter(|raw| !raw.is_empty());
        match (urls_trimmed, secret_trimmed) {
            (None, None) => Ok(None),
            (Some(urls_csv), Some(secret)) => {
                let mut urls = Vec::new();
                for item in urls_csv.split(',') {
                    let url = item.trim();
                    if url.is_empty() {
                        continue;
                    }
                    if !url_ice_valida(url, &["turn:", "turns:"]) {
                        return Err(ConfigurazioneNonValida::new("TURN_URLS non valido"));
                    }
                    urls.push(url.to_owned());
                }
                if urls.is_empty() {
                    return Err(ConfigurazioneNonValida::new("TURN_URLS non valido"));
                }
                Ok(Some(TurnConfig {
                    urls,
                    secret: secret.to_owned(),
                }))
            }
            _ => Err(ConfigurazioneNonValida::new(
                "configurazione TURN parziale (impostare TURN_URLS e TURN_SECRET insieme)",
            )),
        }
    }

    /// Parses optional `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, and `VAPID_SUBJECT` consistently.
    pub fn parse_vapid(
        public_key: Option<&str>,
        private_key: Option<&str>,
        subject: Option<&str>,
    ) -> Result<Option<VapidConfig>, ConfigurazioneNonValida> {
        VapidConfig::from_env_parts(public_key, private_key, subject).map_err(|errore| {
            let msg = match errore {
                ErroreVapid::ConfigurazioneParziale => {
                    "configurazione VAPID parziale (impostare VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY e VAPID_SUBJECT)"
                }
                ErroreVapid::ChiavePubblicaNonValida => "VAPID_PUBLIC_KEY non valida",
                ErroreVapid::ChiavePrivataNonValida => "VAPID_PRIVATE_KEY non valida",
                ErroreVapid::CoppiaChiaviIncoerente => {
                    "VAPID_PUBLIC_KEY non coerente con VAPID_PRIVATE_KEY"
                }
                ErroreVapid::SubjectNonValido => "VAPID_SUBJECT non valido",
                ErroreVapid::EndpointNonValido => "endpoint VAPID non valido",
            };
            ConfigurazioneNonValida::new(msg)
        })
    }

    /// Parses `DATABASE_PATH`: unset or blank uses in-memory SQLite (`None`).
    pub fn parse_database_path(valore: Option<&str>) -> Option<PathBuf> {
        valore
            .map(str::trim)
            .filter(|raw| !raw.is_empty())
            .map(PathBuf::from)
    }

    /// Parses `METRICS_LISTEN_ADDR`: unset defaults to `0.0.0.0:9090`, empty/whitespace disables.
    pub fn parse_indirizzo_metriche(
        valore: Option<&str>,
    ) -> Result<Option<SocketAddr>, ConfigurazioneNonValida> {
        match valore {
            None => Ok(Some(
                INDIRIZZO_METRICHE_DEFAULT
                    .parse()
                    .expect("indirizzo metriche predefinito valido"),
            )),
            Some(raw) => {
                let trimmed = raw.trim();
                if trimmed.is_empty() {
                    Ok(None)
                } else {
                    trimmed
                        .parse()
                        .map(Some)
                        .map_err(|_| ConfigurazioneNonValida::new("METRICS_LISTEN_ADDR non valido"))
                }
            }
        }
    }
}

fn url_ice_valida(url: &str, schemi: &[&str]) -> bool {
    if url.len() > 256 || url.chars().any(|ch| ch.is_control() || ch.is_whitespace()) {
        return false;
    }
    schemi.iter().any(|schema| {
        url.strip_prefix(schema)
            .is_some_and(|rest| !rest.is_empty())
    })
}

fn leggi_env_opzionale(nome: &str) -> Result<Option<String>, ConfigurazioneNonValida> {
    match env::var(nome) {
        Ok(value) => Ok(Some(value)),
        Err(env::VarError::NotPresent) => Ok(None),
        Err(env::VarError::NotUnicode(_)) => {
            Err(ConfigurazioneNonValida::new("variabile ambiente non UTF-8"))
        }
    }
}

#[derive(Clone, Copy, Debug)]
pub struct ConfigurazioneNonValida(&'static str);

impl ConfigurazioneNonValida {
    const fn new(motivo: &'static str) -> Self {
        Self(motivo)
    }
}

impl std::fmt::Display for ConfigurazioneNonValida {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(formatter, "configurazione backend non valida: {}", self.0)
    }
}

impl std::error::Error for ConfigurazioneNonValida {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_ice_stun_urls_applica_default_disabilita_se_vuoto_e_valida_schemi() {
        // Given / When / Then
        let defaults = Configurazione::parse_ice_stun_urls(None).unwrap();
        assert_eq!(
            defaults,
            vec![
                "stun:stun.l.google.com:19302".to_owned(),
                "stun:stun1.l.google.com:19302".to_owned(),
            ]
        );
        assert!(
            Configurazione::parse_ice_stun_urls(Some(""))
                .unwrap()
                .is_empty()
        );
        assert!(
            Configurazione::parse_ice_stun_urls(Some("   "))
                .unwrap()
                .is_empty()
        );
        assert_eq!(
            Configurazione::parse_ice_stun_urls(Some("stun:a.example:3478, stuns:b.example:5349"))
                .unwrap(),
            vec![
                "stun:a.example:3478".to_owned(),
                "stuns:b.example:5349".to_owned()
            ]
        );
        assert!(Configurazione::parse_ice_stun_urls(Some("https://bad.example")).is_err());
    }

    #[test]
    fn parse_turn_rifiuta_configurazione_parziale_e_genera_credenziali_rfc5389() {
        // Given / When / Then
        assert!(Configurazione::parse_turn(None, None).unwrap().is_none());
        assert!(Configurazione::parse_turn(Some("turn:turn.example:3478"), None).is_err());
        assert!(Configurazione::parse_turn(None, Some("secret")).is_err());
        assert!(Configurazione::parse_turn(Some("stun:wrong:3478"), Some("secret")).is_err());

        let turn = Configurazione::parse_turn(
            Some("turn:turn.example:3478?transport=udp, turns:turn.example:5349?transport=tcp"),
            Some("shared-secret"),
        )
        .unwrap()
        .unwrap();
        assert_eq!(turn.urls.len(), 2);

        let cfg = Configurazione {
            indirizzo: "127.0.0.1:0".parse().unwrap(),
            indirizzo_metriche: None,
            origini_pubbliche: vec![],
            proxy_fidati: vec![],
            database_path: None,
            vapid: None,
            ice_stun_urls: vec!["stun:stun.l.google.com:19302".to_owned()],
            turn: Some(turn),
            media_token_secret: None,
        };
        let tid: TacitusId = "69Q4V-2QMSV-DN7SF-VHAT5-ZH2BET".parse().unwrap();
        let servers = cfg.ice_servers_per_identita(&tid, 1_750_000_000).unwrap();
        assert_eq!(servers.len(), 2);
        assert_eq!(servers[0].urls, vec!["stun:stun.l.google.com:19302"]);
        assert!(servers[0].username.is_none());
        assert!(servers[0].credential.is_none());
        assert_eq!(servers[1].urls.len(), 2);
        assert!(
            servers[1]
                .username
                .as_deref()
                .unwrap()
                .ends_with(":69Q4V-2QMSV")
        );
        assert!(
            servers[1]
                .credential
                .as_deref()
                .is_some_and(|c| !c.is_empty())
        );
    }
}
