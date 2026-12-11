use std::{
    collections::HashMap,
    fmt,
    sync::{Arc, Mutex},
};

use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use p256::{
    ecdsa::{Signature, SigningKey, VerifyingKey, signature::Signer},
    elliptic_curve::zeroize::Zeroize,
};
use serde::Serialize;
use url::Url;

const VAPID_JWT_HEADER_JSON: &str = r#"{"typ":"JWT","alg":"ES256"}"#;
const VAPID_JWT_TTL_SECS: u64 = 43_200;
const VAPID_JWT_REFRESH_MARGIN_SECS: u64 = 300;
const MAX_VAPID_CACHE_ORIGINS: usize = 64;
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

#[derive(Clone)]
struct CachedVapidJwt {
    jwt: String,
    expires_at: u64,
}

/// Validated VAPID (RFC 8292) signing configuration with a bounded per-origin JWT cache.
#[derive(Clone)]
pub struct VapidConfig {
    public_key_b64: String,
    signing_key: SigningKey,
    subject: String,
    jwt_cache: Arc<Mutex<HashMap<String, CachedVapidJwt>>>,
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
            jwt_cache: Arc::new(Mutex::new(HashMap::new())),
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

    /// Signs or returns a cached ES256 VAPID JWT (RFC 8292) for the origin of `endpoint`.
    pub fn sign_jwt(&self, endpoint: &Url, now_unix_secs: u64) -> Result<String, ErroreVapid> {
        if endpoint.scheme() != "https" || endpoint.host_str().is_none() {
            return Err(ErroreVapid::EndpointNonValido);
        }
        let aud = endpoint.origin().ascii_serialization();
        if aud.is_empty() || aud == "null" {
            return Err(ErroreVapid::EndpointNonValido);
        }

        let min_valid_exp = now_unix_secs.saturating_add(VAPID_JWT_REFRESH_MARGIN_SECS);
        let max_valid_exp = now_unix_secs.saturating_add(VAPID_JWT_TTL_SECS);
        {
            let cache = self
                .jwt_cache
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            if let Some(cached) = cache.get(&aud)
                && cached.expires_at > min_valid_exp
                && cached.expires_at <= max_valid_exp
            {
                return Ok(cached.jwt.clone());
            }
        }

        let header_b64 = URL_SAFE_NO_PAD.encode(VAPID_JWT_HEADER_JSON.as_bytes());
        let exp = max_valid_exp;
        let claims = VapidClaims {
            aud: &aud,
            exp,
            sub: &self.subject,
        };
        let claims_json =
            serde_json::to_vec(&claims).map_err(|_| ErroreVapid::EndpointNonValido)?;
        let claims_b64 = URL_SAFE_NO_PAD.encode(claims_json);

        let signing_input = format!("{header_b64}.{claims_b64}");
        let signature: Signature = self.signing_key.sign(signing_input.as_bytes());
        let sig_b64 = URL_SAFE_NO_PAD.encode(signature.to_bytes());
        let jwt = format!("{signing_input}.{sig_b64}");

        {
            let mut cache = self
                .jwt_cache
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            if !cache.contains_key(&aud) && cache.len() >= MAX_VAPID_CACHE_ORIGINS {
                cache.retain(|_, entry| entry.expires_at > min_valid_exp);
            }
            if !cache.contains_key(&aud)
                && cache.len() >= MAX_VAPID_CACHE_ORIGINS
                && let Some(evict_origin) = cache
                    .iter()
                    .min_by_key(|(_, entry)| entry.expires_at)
                    .map(|(origin, _)| origin.clone())
            {
                cache.remove(&evict_origin);
            }
            cache.insert(
                aud,
                CachedVapidJwt {
                    jwt: jwt.clone(),
                    expires_at: exp,
                },
            );
        }

        Ok(jwt)
    }

    #[cfg(test)]
    pub(crate) fn cached_origin_count(&self) -> usize {
        self.jwt_cache
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .len()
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

#[cfg(test)]
mod tests {
    use super::*;

    fn test_vapid_config(seed: u8) -> VapidConfig {
        let sk = SigningKey::from_bytes((&[seed; 32]).into()).unwrap();
        let pub_b64 = URL_SAFE_NO_PAD.encode(sk.verifying_key().to_sec1_point(false).as_bytes());
        let priv_b64 = URL_SAFE_NO_PAD.encode(sk.to_bytes());
        VapidConfig::new(&pub_b64, &priv_b64, "mailto:admin@tacitus.example").unwrap()
    }

    #[test]
    fn vapid_jwt_cache_reuses_token_across_clones_and_rotates_within_5_min_margin() {
        // Given: a VapidConfig and a cloned worker handle targeting two paths on the same origin
        let cfg = test_vapid_config(7);
        let cfg_clone = cfg.clone();
        let ep1 = Url::parse("https://fcm.googleapis.com/fcm/send/dev-1").unwrap();
        let ep2 = Url::parse("https://fcm.googleapis.com/fcm/send/dev-2").unwrap();
        let other_origin = Url::parse("https://web.push.apple.com/dev-3").unwrap();
        let t0 = 1_800_000_000_u64;

        // When: signing at t0, again at t0 + 100s on a cloned config (same origin, different path),
        //       and at t0 + TTL - 301s (still > 5 min left)
        let jwt_t0 = cfg.sign_jwt(&ep1, t0).unwrap();
        let jwt_hit_clone = cfg_clone.sign_jwt(&ep2, t0 + 100).unwrap();
        let jwt_hit_edge = cfg
            .sign_jwt(
                &ep1,
                t0 + VAPID_JWT_TTL_SECS - VAPID_JWT_REFRESH_MARGIN_SECS - 1,
            )
            .unwrap();
        let jwt_other = cfg.sign_jwt(&other_origin, t0 + 100).unwrap();

        // Then: same-origin requests hit cache (exact byte-identical JWT), other origin gets its own JWT
        assert_eq!(jwt_t0, jwt_hit_clone);
        assert_eq!(jwt_t0, jwt_hit_edge);
        assert_ne!(jwt_t0, jwt_other);
        assert_eq!(cfg.cached_origin_count(), 2);

        // When: reaching the 5-minute refresh boundary (<= 300s remaining)
        let t_rotate = t0 + VAPID_JWT_TTL_SECS - VAPID_JWT_REFRESH_MARGIN_SECS;
        let jwt_rotated = cfg.sign_jwt(&ep1, t_rotate).unwrap();

        // Then: cache rotates and issues a newly signed JWT with refreshed exp
        assert_ne!(jwt_t0, jwt_rotated);
        assert_eq!(cfg.sign_jwt(&ep2, t_rotate + 10).unwrap(), jwt_rotated);
    }

    #[test]
    fn vapid_jwt_cache_stays_bounded_at_max_origins() {
        // Given: a VapidConfig signing for more than MAX_VAPID_CACHE_ORIGINS distinct origins
        let cfg = test_vapid_config(9);
        let t0 = 1_800_000_000_u64;

        // When: populating 80 unique push service origins
        for i in 0..80_u64 {
            let ep = Url::parse(&format!("https://push-{i}.example.com/send")).unwrap();
            cfg.sign_jwt(&ep, t0 + i).unwrap();
        }

        // Then: cache never exceeds MAX_VAPID_CACHE_ORIGINS (64)
        assert_eq!(cfg.cached_origin_count(), MAX_VAPID_CACHE_ORIGINS);
    }
}
