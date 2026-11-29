use std::fmt;

use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use p256::ecdsa::{Signature, SigningKey, VerifyingKey, signature::Signer};
use serde::Serialize;
use url::Url;
use zeroize::Zeroize;

const VAPID_JWT_HEADER_JSON: &str = r#"{"typ":"JWT","alg":"ES256"}"#;
const VAPID_JWT_TTL_SECS: u64 = 43_200;
const MAX_SUBJECT_LEN: usize = 2048;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ErroreVapid {
    ConfigurazioneParziale,
    ChiavePubblicaNonValida,
    ChiavePrivataNonValida,
    CoppiaChiaviIncoerente,
    SubjectNonValido,
    EndpointNonValido,
}

impl fmt::Display for ErroreVapid {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::ConfigurazioneParziale => formatter.write_str(
                "configurazione VAPID parziale: impostare VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY e VAPID_SUBJECT insieme",
            ),
            Self::ChiavePubblicaNonValida => formatter.write_str(
                "VAPID_PUBLIC_KEY non valida (attesa chiave P-256 non compressa 65 byte in Base64URL senza padding)",
            ),
            Self::ChiavePrivataNonValida => formatter.write_str(
                "VAPID_PRIVATE_KEY non valida (atteso scalare P-256 32 byte in Base64URL senza padding)",
            ),
            Self::CoppiaChiaviIncoerente => formatter.write_str(
                "VAPID_PUBLIC_KEY non corrisponde alla chiave pubblica derivata da VAPID_PRIVATE_KEY",
            ),
            Self::SubjectNonValido => {
                formatter.write_str("VAPID_SUBJECT non valido (atteso URI mailto: o https://)")
            }
            Self::EndpointNonValido => formatter.write_str("endpoint push non valido per VAPID"),
        }
    }
}

impl std::error::Error for ErroreVapid {}

#[derive(Serialize)]
struct VapidClaims<'a> {
    aud: &'a str,
    exp: u64,
    sub: &'a str,
}

/// Validated VAPID (RFC 8292) signing configuration.
#[derive(Clone)]
pub struct VapidConfig {
    public_key_b64: String,
    signing_key: SigningKey,
    subject: String,
}

impl fmt::Debug for VapidConfig {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("VapidConfig")
            .field("public_key_b64", &self.public_key_b64)
            .field("subject", &self.subject)
            .field("signing_key", &"<redacted>")
            .finish()
    }
}

impl VapidConfig {
    /// Parses and cross-checks `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, and `VAPID_SUBJECT`.
    pub fn new(
        public_key_b64: &str,
        private_key_b64: &str,
        subject: &str,
    ) -> Result<Self, ErroreVapid> {
        let mut priv_raw = URL_SAFE_NO_PAD
            .decode(private_key_b64.trim())
            .map_err(|_| ErroreVapid::ChiavePrivataNonValida)?;
        let priv_len = priv_raw.len();
        let mut priv_arr: [u8; 32] = match priv_raw.as_slice().try_into() {
            Ok(arr) if priv_len == 32 => arr,
            _ => {
                priv_raw.zeroize();
                return Err(ErroreVapid::ChiavePrivataNonValida);
            }
        };
        priv_raw.zeroize();

        let signing_key = SigningKey::from_bytes((&priv_arr).into())
            .map_err(|_| ErroreVapid::ChiavePrivataNonValida);
        priv_arr.zeroize();
        let signing_key = signing_key?;

        let pub_bytes = URL_SAFE_NO_PAD
            .decode(public_key_b64.trim())
            .map_err(|_| ErroreVapid::ChiavePubblicaNonValida)?;
        if pub_bytes.len() != 65 || pub_bytes[0] != 0x04 {
            return Err(ErroreVapid::ChiavePubblicaNonValida);
        }
        VerifyingKey::from_sec1_bytes(&pub_bytes)
            .map_err(|_| ErroreVapid::ChiavePubblicaNonValida)?;

        let derived = signing_key.verifying_key().to_sec1_point(false);
        if derived.as_bytes() != pub_bytes.as_slice() {
            return Err(ErroreVapid::CoppiaChiaviIncoerente);
        }

        let subject = valida_subject(subject)?;
        Ok(Self {
            public_key_b64: URL_SAFE_NO_PAD.encode(derived.as_bytes()),
            signing_key,
            subject,
        })
    }

    /// Parses optional environment variables; returns `Ok(None)` only when all three are unset/blank.
    pub fn from_env_parts(
        public_key: Option<&str>,
        private_key: Option<&str>,
        subject: Option<&str>,
    ) -> Result<Option<Self>, ErroreVapid> {
        fn norm(opt: Option<&str>) -> Option<&str> {
            opt.map(str::trim).filter(|raw| !raw.is_empty())
        }
        match (norm(public_key), norm(private_key), norm(subject)) {
            (None, None, None) => Ok(None),
            (Some(pub_k), Some(priv_k), Some(sub)) => Self::new(pub_k, priv_k, sub).map(Some),
            _ => Err(ErroreVapid::ConfigurazioneParziale),
        }
    }

    pub fn public_key_b64(&self) -> &str {
        &self.public_key_b64
    }

    pub fn subject(&self) -> &str {
        &self.subject
    }

    /// Signs a compact ES256 VAPID JWT (RFC 8292) for the origin of `endpoint`.
    pub fn sign_jwt(&self, endpoint: &Url, now_unix_secs: u64) -> Result<String, ErroreVapid> {
        if endpoint.scheme() != "https" || endpoint.host_str().is_none() {
            return Err(ErroreVapid::EndpointNonValido);
        }
        let aud = endpoint.origin().ascii_serialization();
        if aud.is_empty() || aud == "null" {
            return Err(ErroreVapid::EndpointNonValido);
        }

        let header_b64 = URL_SAFE_NO_PAD.encode(VAPID_JWT_HEADER_JSON.as_bytes());
        let claims = VapidClaims {
            aud: &aud,
            exp: now_unix_secs.saturating_add(VAPID_JWT_TTL_SECS),
            sub: &self.subject,
        };
        let claims_json =
            serde_json::to_vec(&claims).map_err(|_| ErroreVapid::EndpointNonValido)?;
        let claims_b64 = URL_SAFE_NO_PAD.encode(claims_json);

        let signing_input = format!("{header_b64}.{claims_b64}");
        let signature: Signature = self.signing_key.sign(signing_input.as_bytes());
        let sig_b64 = URL_SAFE_NO_PAD.encode(signature.to_bytes());
        Ok(format!("{signing_input}.{sig_b64}"))
    }

    /// Builds the full RFC 8292 `Authorization` header value (`vapid t=..., k=...`).
    pub fn authorization_header(
        &self,
        endpoint: &Url,
        now_unix_secs: u64,
    ) -> Result<String, ErroreVapid> {
        let jwt = self.sign_jwt(endpoint, now_unix_secs)?;
        Ok(format!("vapid t={jwt}, k={}", self.public_key_b64))
    }
}

fn valida_subject(raw: &str) -> Result<String, ErroreVapid> {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed.len() > MAX_SUBJECT_LEN
        || trimmed.chars().any(|c| c.is_control() || c.is_whitespace())
    {
        return Err(ErroreVapid::SubjectNonValido);
    }

    if let Some(email) = trimmed.strip_prefix("mailto:") {
        let Some((local, domain)) = email.split_once('@') else {
            return Err(ErroreVapid::SubjectNonValido);
        };
        if email.len() > 320
            || local.is_empty()
            || domain.is_empty()
            || local.contains('?')
            || local.contains('#')
            || domain.contains('@')
            || domain.contains('?')
            || domain.contains('#')
            || !domain.contains('.')
            || domain.starts_with('.')
            || domain.ends_with('.')
            || !domain
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'.')
        {
            return Err(ErroreVapid::SubjectNonValido);
        }
        return Ok(trimmed.to_owned());
    }

    if trimmed.starts_with("https://") {
        let url = Url::parse(trimmed).map_err(|_| ErroreVapid::SubjectNonValido)?;
        let raw_authority = trimmed
            .strip_prefix("https://")
            .and_then(|rest| rest.split(['/', '?', '#']).next())
            .unwrap_or("");
        let before_host = &url[url::Position::BeforeUsername..url::Position::BeforeHost];
        if url.scheme() != "https"
            || url.host_str().is_none_or(str::is_empty)
            || !url.username().is_empty()
            || url.password().is_some()
            || before_host.contains('@')
            || raw_authority.contains('@')
        {
            return Err(ErroreVapid::SubjectNonValido);
        }
        return Ok(trimmed.to_owned());
    }

    Err(ErroreVapid::SubjectNonValido)
}
