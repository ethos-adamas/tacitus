use std::{
    env,
    net::{IpAddr, SocketAddr},
};

const INDIRIZZO_METRICHE_DEFAULT: &str = "0.0.0.0:9090";

#[derive(Clone, Debug)]
pub struct Configurazione {
    pub indirizzo: SocketAddr,
    pub indirizzo_metriche: Option<SocketAddr>,
    pub origini_pubbliche: Vec<String>,
    pub proxy_fidati: Vec<IpAddr>,
}

impl Configurazione {
    pub fn da_ambiente() -> Result<Self, ConfigurazioneNonValida> {
        let indirizzo = env::var("BIND_ADDRESS")
            .unwrap_or_else(|_| "0.0.0.0:3000".to_owned())
            .parse()
            .map_err(|_| ConfigurazioneNonValida)?;
        let indirizzo_metriche = match env::var("METRICS_LISTEN_ADDR") {
            Ok(value) => Self::parse_indirizzo_metriche(Some(&value))?,
            Err(env::VarError::NotPresent) => Self::parse_indirizzo_metriche(None)?,
            Err(env::VarError::NotUnicode(_)) => return Err(ConfigurazioneNonValida),
        };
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
            .map(|ip| ip.parse().map_err(|_| ConfigurazioneNonValida))
            .collect::<Result<Vec<_>, _>>()?;
        Ok(Self {
            indirizzo,
            indirizzo_metriche,
            origini_pubbliche,
            proxy_fidati,
        })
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
                        .map_err(|_| ConfigurazioneNonValida)
                }
            }
        }
    }
}

#[derive(Clone, Copy, Debug)]
pub struct ConfigurazioneNonValida;

impl std::fmt::Display for ConfigurazioneNonValida {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str("configurazione backend non valida")
    }
}

impl std::error::Error for ConfigurazioneNonValida {}
