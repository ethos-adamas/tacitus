use std::{
    env,
    net::{IpAddr, SocketAddr},
    path::PathBuf,
};

use super::push::{ErroreVapid, VapidConfig};

const INDIRIZZO_METRICHE_DEFAULT: &str = "0.0.0.0:9090";

#[derive(Clone, Debug)]
pub struct Configurazione {
    pub indirizzo: SocketAddr,
    pub indirizzo_metriche: Option<SocketAddr>,
    pub origini_pubbliche: Vec<String>,
    pub proxy_fidati: Vec<IpAddr>,
    pub database_path: Option<PathBuf>,
    pub vapid: Option<VapidConfig>,
}

impl Configurazione {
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
        })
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
