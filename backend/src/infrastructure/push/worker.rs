use std::{
    collections::HashMap,
    fmt,
    future::Future,
    net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr},
    pin::Pin,
    sync::Arc,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use p256::ecdsa::VerifyingKey;
use reqwest::{
    StatusCode,
    dns::{Addrs, Name, Resolve, Resolving},
    header, redirect,
};
use tokio::{
    sync::{Semaphore, mpsc},
    task::{JoinHandle, JoinSet},
    time::Instant,
};
use url::{Host, Url};

use crate::{
    application::ports::archivio_relay::{ArchivioPush, PushSubscriptionRecord},
    domain::identita::TacitusId,
    infrastructure::osservabilita::{EsitoWebPush, Metriche},
};

use super::{
    rfc8291::{PAYLOAD_PUSH_GENERICO, encrypt_rfc8291},
    vapid::VapidConfig,
};

pub const MAX_ENDPOINT_LEN: usize = 2048;
pub const PUSH_CHANNEL_CAPACITY: usize = 512;
pub const DEFAULT_COALESCE_WINDOW: Duration = Duration::from_secs(5);
pub const PUSH_HTTP_TIMEOUT: Duration = Duration::from_secs(5);
pub const MAX_CONCURRENT_PUSHES: usize = 32;
pub const MAX_QUEUED_PUSH_BATCHES: usize = 256;

const COOLDOWN_PRUNE_THRESHOLD: usize = 1024;
const FORBIDDEN_HOST_SUFFIXES: [&str; 5] =
    [".localhost", ".local", ".internal", ".localdomain", ".arpa"];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ErroreValidazionePush {
    EndpointNonValido,
    ChiaveP256dhNonValida,
    ChiaveAuthNonValida,
}

impl fmt::Display for ErroreValidazionePush {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::EndpointNonValido => formatter.write_str("endpoint Web Push non valido"),
            Self::ChiaveP256dhNonValida => formatter.write_str("chiave p256dh non valida"),
            Self::ChiaveAuthNonValida => formatter.write_str("chiave auth non valida"),
        }
    }
}

impl std::error::Error for ErroreValidazionePush {}

#[derive(Clone, Debug)]
pub struct SottoscrizioneValidata {
    pub endpoint: Url,
    pub p256dh: [u8; 65],
    pub auth: [u8; 16],
}

/// Returns `true` strictly for globally routable unicast IPv4/IPv6 addresses.
pub fn is_globally_routable_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => is_globally_routable_v4(v4),
        IpAddr::V6(v6) => is_globally_routable_v6(v6),
    }
}

fn is_globally_routable_v4(v4: Ipv4Addr) -> bool {
    let [a, b, c, _] = v4.octets();
    let is_this_network = a == 0;
    let is_private_10 = a == 10;
    let is_cgnat = a == 100 && (b & 0b1100_0000) == 64;
    let is_loopback = a == 127;
    let is_link_local = a == 169 && b == 254;
    let is_private_172 = a == 172 && (16..=31).contains(&b);
    let is_ietf_protocol = a == 192 && b == 0 && c == 0;
    let is_test_net_1 = a == 192 && b == 0 && c == 2;
    let is_6to4_relay = a == 192 && b == 88 && c == 99;
    let is_private_192 = a == 192 && b == 168;
    let is_benchmark = a == 198 && (b == 18 || b == 19);
    let is_test_net_2 = a == 198 && b == 51 && c == 100;
    let is_test_net_3 = a == 203 && b == 0 && c == 113;
    let is_multicast_or_reserved = a >= 224;

    !(is_this_network
        || is_private_10
        || is_cgnat
        || is_loopback
        || is_link_local
        || is_private_172
        || is_ietf_protocol
        || is_test_net_1
        || is_6to4_relay
        || is_private_192
        || is_benchmark
        || is_test_net_2
        || is_test_net_3
        || is_multicast_or_reserved)
}

fn is_globally_routable_v6(v6: Ipv6Addr) -> bool {
    let s = v6.segments();
    let is_global_unicast_2000 = (s[0] & 0xe000) == 0x2000;
    let is_ula = (s[0] & 0xfe00) == 0xfc00;
    let is_link_local = (s[0] & 0xffc0) == 0xfe80;
    let is_site_local = (s[0] & 0xffc0) == 0xfec0;
    let is_ipv4_compat = s[0..6] == [0, 0, 0, 0, 0, 0];
    let is_documentation = s[0] == 0x2001 && s[1] == 0x0db8;
    let is_benchmark = s[0] == 0x2001 && s[1] == 0x0002 && s[2] == 0;
    let is_teredo = s[0] == 0x2001 && s[1] == 0x0000;
    let is_6to4 = s[0] == 0x2002;
    let is_discard = s[0] == 0x0100 && s[1] == 0 && s[2] == 0 && s[3] == 0;
    let is_nat64 = s[0] == 0x0064 && s[1] == 0xff9b;

    is_global_unicast_2000
        && !v6.is_unspecified()
        && !v6.is_loopback()
        && !v6.is_multicast()
        && v6.to_ipv4_mapped().is_none()
        && !is_ula
        && !is_link_local
        && !is_site_local
        && !is_ipv4_compat
        && !is_documentation
        && !is_benchmark
        && !is_teredo
        && !is_6to4
        && !is_discard
        && !is_nat64
}

/// Validates a Web Push endpoint URL against strict anti-SSRF rules (`https://`, no userinfo, no local/private hosts or IPs).
pub fn valida_endpoint_push(endpoint: &str) -> Result<Url, ErroreValidazionePush> {
    if endpoint.is_empty()
        || endpoint.len() > MAX_ENDPOINT_LEN
        || endpoint
            .chars()
            .any(|c| c.is_control() || c.is_whitespace())
    {
        return Err(ErroreValidazionePush::EndpointNonValido);
    }

    let url = Url::parse(endpoint).map_err(|_| ErroreValidazionePush::EndpointNonValido)?;
    if url.scheme() != "https" || url.port() == Some(0) {
        return Err(ErroreValidazionePush::EndpointNonValido);
    }

    let raw_authority = endpoint
        .strip_prefix("https://")
        .and_then(|rest| rest.split(['/', '?', '#']).next())
        .unwrap_or("");
    let before_host = &url[url::Position::BeforeUsername..url::Position::BeforeHost];
    if !url.username().is_empty()
        || url.password().is_some()
        || before_host.contains('@')
        || raw_authority.contains('@')
    {
        return Err(ErroreValidazionePush::EndpointNonValido);
    }

    match url.host() {
        Some(Host::Ipv4(v4)) => {
            if !is_globally_routable_ip(IpAddr::V4(v4)) {
                return Err(ErroreValidazionePush::EndpointNonValido);
            }
        }
        Some(Host::Ipv6(v6)) => {
            if !is_globally_routable_ip(IpAddr::V6(v6)) {
                return Err(ErroreValidazionePush::EndpointNonValido);
            }
        }
        Some(Host::Domain(domain)) => {
            let normalized = domain.trim_end_matches('.').to_ascii_lowercase();
            if normalized.is_empty()
                || !normalized.contains('.')
                || normalized == "localhost"
                || normalized == "localdomain"
                || FORBIDDEN_HOST_SUFFIXES
                    .iter()
                    .any(|suffix| normalized.ends_with(suffix))
                || normalized
                    .parse::<IpAddr>()
                    .is_ok_and(|ip| !is_globally_routable_ip(ip))
            {
                return Err(ErroreValidazionePush::EndpointNonValido);
            }
        }
        None => return Err(ErroreValidazionePush::EndpointNonValido),
    }

    Ok(url)
}

/// Validates a Web Push subscription (`endpoint`, 65-byte uncompressed P-256 `p256dh`, 16-byte `auth`).
pub fn valida_sottoscrizione_push(
    endpoint: &str,
    p256dh: &str,
    auth: &str,
) -> Result<SottoscrizioneValidata, ErroreValidazionePush> {
    let url = valida_endpoint_push(endpoint)?;

    let p256dh_bytes = URL_SAFE_NO_PAD
        .decode(p256dh)
        .map_err(|_| ErroreValidazionePush::ChiaveP256dhNonValida)?;
    let p256dh_arr: [u8; 65] = p256dh_bytes
        .try_into()
        .map_err(|_| ErroreValidazionePush::ChiaveP256dhNonValida)?;
    if p256dh_arr[0] != 0x04 || VerifyingKey::from_sec1_bytes(&p256dh_arr).is_err() {
        return Err(ErroreValidazionePush::ChiaveP256dhNonValida);
    }

    let auth_bytes = URL_SAFE_NO_PAD
        .decode(auth)
        .map_err(|_| ErroreValidazionePush::ChiaveAuthNonValida)?;
    let auth_arr: [u8; 16] = auth_bytes
        .try_into()
        .map_err(|_| ErroreValidazionePush::ChiaveAuthNonValida)?;

    Ok(SottoscrizioneValidata {
        endpoint: url,
        p256dh: p256dh_arr,
        auth: auth_arr,
    })
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum EsitoHttpPush {
    Sent,
    Gone,
    Failed,
}

pub trait PushTransport: Send + Sync + 'static {
    fn send<'a>(
        &'a self,
        endpoint: &'a str,
        authorization: &'a str,
        body: Vec<u8>,
    ) -> Pin<Box<dyn Future<Output = EsitoHttpPush> + Send + 'a>>;
}

type DnsLookupFn = Arc<
    dyn Fn(String) -> Pin<Box<dyn Future<Output = std::io::Result<Vec<SocketAddr>>> + Send>>
        + Send
        + Sync,
>;

/// Validates that a DNS resolution yielded at least one address and that every IP is globally routable.
pub fn validate_resolved_addrs(
    addrs: Vec<SocketAddr>,
) -> Result<Vec<SocketAddr>, ErroreValidazionePush> {
    if addrs.is_empty() || !addrs.iter().all(|addr| is_globally_routable_ip(addr.ip())) {
        return Err(ErroreValidazionePush::EndpointNonValido);
    }
    Ok(addrs)
}

/// Custom `reqwest::dns::Resolve` implementation that resolves hosts via `tokio::net::lookup_host`
/// and rejects any non-globally-routable IP (preventing DNS rebinding and SSRF) while allowing a
/// single shared `reqwest::Client` to reuse TLS sessions and HTTP/2 connections.
#[derive(Clone, Default)]
pub struct AntiSsrfDnsResolver {
    lookup: Option<DnsLookupFn>,
}

impl AntiSsrfDnsResolver {
    pub fn new() -> Self {
        Self { lookup: None }
    }

    /// Creates a resolver backed by a custom lookup function (for deterministic anti-SSRF testing).
    pub fn with_lookup<F, Fut>(lookup: F) -> Self
    where
        F: Fn(String) -> Fut + Send + Sync + 'static,
        Fut: Future<Output = std::io::Result<Vec<SocketAddr>>> + Send + 'static,
    {
        Self {
            lookup: Some(Arc::new(move |host| Box::pin(lookup(host)))),
        }
    }
}

impl Resolve for AntiSsrfDnsResolver {
    fn resolve(&self, name: Name) -> Resolving {
        let host = name.as_str().to_owned();
        let custom_lookup = self.lookup.clone();
        Box::pin(async move {
            let trimmed = host.trim_start_matches('[').trim_end_matches(']');
            if let Ok(ip) = trimmed.parse::<IpAddr>() {
                if is_globally_routable_ip(ip) {
                    let addrs: Addrs = Box::new(std::iter::once(SocketAddr::new(ip, 0)));
                    return Ok(addrs);
                }
                tracing::warn!(evento = "web_push_ssrf_bloccato");
                return Err(Box::new(ErroreValidazionePush::EndpointNonValido)
                    as Box<dyn std::error::Error + Send + Sync>);
            }

            let normalized = host.trim_end_matches('.').to_ascii_lowercase();
            if normalized.is_empty()
                || !normalized.contains('.')
                || normalized == "localhost"
                || normalized == "localdomain"
                || FORBIDDEN_HOST_SUFFIXES
                    .iter()
                    .any(|suffix| normalized.ends_with(suffix))
            {
                tracing::warn!(evento = "web_push_ssrf_bloccato");
                return Err(Box::new(ErroreValidazionePush::EndpointNonValido)
                    as Box<dyn std::error::Error + Send + Sync>);
            }

            let resolved: Vec<SocketAddr> = if let Some(lookup) = custom_lookup {
                match tokio::time::timeout(PUSH_HTTP_TIMEOUT, lookup(host)).await {
                    Ok(Ok(addrs)) => addrs,
                    _ => {
                        tracing::warn!(evento = "web_push_dns_fallito");
                        return Err(Box::new(ErroreValidazionePush::EndpointNonValido)
                            as Box<dyn std::error::Error + Send + Sync>);
                    }
                }
            } else {
                match tokio::time::timeout(
                    PUSH_HTTP_TIMEOUT,
                    tokio::net::lookup_host((host.as_str(), 0)),
                )
                .await
                {
                    Ok(Ok(addrs)) => addrs.collect(),
                    _ => {
                        tracing::warn!(evento = "web_push_dns_fallito");
                        return Err(Box::new(ErroreValidazionePush::EndpointNonValido)
                            as Box<dyn std::error::Error + Send + Sync>);
                    }
                }
            };

            let validated = match validate_resolved_addrs(resolved) {
                Ok(addrs) => addrs,
                Err(err) => {
                    tracing::warn!(evento = "web_push_ssrf_bloccato");
                    return Err(Box::new(err) as Box<dyn std::error::Error + Send + Sync>);
                }
            };
            let addrs: Addrs = Box::new(validated.into_iter());
            Ok(addrs)
        })
    }
}

/// Production anti-SSRF HTTP transport: single shared `reqwest::Client` with custom anti-SSRF DNS
/// resolver, zero redirects, 5s timeout, and pooled TLS/HTTP2 connections.
#[derive(Clone)]
pub struct ReqwestPushTransport {
    client: reqwest::Client,
}

impl Default for ReqwestPushTransport {
    fn default() -> Self {
        Self::new()
    }
}

impl ReqwestPushTransport {
    pub fn new() -> Self {
        Self::with_resolver(Arc::new(AntiSsrfDnsResolver::new()))
    }

    pub fn with_resolver<R: Resolve + 'static>(resolver: Arc<R>) -> Self {
        let client = reqwest::Client::builder()
            .dns_resolver(resolver)
            .redirect(redirect::Policy::none())
            .timeout(PUSH_HTTP_TIMEOUT)
            .connect_timeout(PUSH_HTTP_TIMEOUT)
            .build()
            .expect("inizializzazione client HTTP Web Push");
        Self { client }
    }
}

/// Verifies every resolved address is globally routable and builds a `reqwest::Client` pinned to `addrs`.
pub fn prepare_pinned_client_with_addrs(
    host: &str,
    addrs: &[SocketAddr],
) -> Result<reqwest::Client, ErroreValidazionePush> {
    if addrs.is_empty() || !addrs.iter().all(|addr| is_globally_routable_ip(addr.ip())) {
        return Err(ErroreValidazionePush::EndpointNonValido);
    }
    reqwest::Client::builder()
        .redirect(redirect::Policy::none())
        .timeout(PUSH_HTTP_TIMEOUT)
        .connect_timeout(PUSH_HTTP_TIMEOUT)
        .resolve_to_addrs(host, addrs)
        .build()
        .map_err(|_| ErroreValidazionePush::EndpointNonValido)
}

/// Sends a pre-encrypted RFC 8291 Web Push HTTP request using `client` and maps the HTTP outcome.
pub async fn invia_http_push_con_client(
    client: &reqwest::Client,
    target_url: &str,
    authorization: &str,
    body: Vec<u8>,
) -> EsitoHttpPush {
    let response = client
        .post(target_url)
        .header(header::AUTHORIZATION, authorization)
        .header(header::CONTENT_ENCODING, "aes128gcm")
        .header(header::CONTENT_TYPE, "application/octet-stream")
        .header("TTL", "86400")
        .header("Urgency", "high")
        .body(body)
        .send()
        .await;

    match response {
        Ok(resp) => {
            let status = resp.status();
            if status.is_success() {
                EsitoHttpPush::Sent
            } else if status == StatusCode::NOT_FOUND || status == StatusCode::GONE {
                EsitoHttpPush::Gone
            } else {
                tracing::warn!(evento = "web_push_http_errore", status = status.as_u16());
                EsitoHttpPush::Failed
            }
        }
        Err(_) => {
            tracing::warn!(evento = "web_push_http_trasporto_fallito");
            EsitoHttpPush::Failed
        }
    }
}

impl PushTransport for ReqwestPushTransport {
    fn send<'a>(
        &'a self,
        endpoint: &'a str,
        authorization: &'a str,
        body: Vec<u8>,
    ) -> Pin<Box<dyn Future<Output = EsitoHttpPush> + Send + 'a>> {
        Box::pin(async move {
            let Ok(url) = valida_endpoint_push(endpoint) else {
                tracing::warn!(evento = "web_push_ssrf_bloccato");
                return EsitoHttpPush::Failed;
            };
            invia_http_push_con_client(&self.client, url.as_str(), authorization, body).await
        })
    }
}

/// Spawns the production non-blocking Web Push worker with 5-second per-recipient coalescing.
pub fn avvia_web_push_worker(
    push_rx: mpsc::Receiver<TacitusId>,
    archivio_push: Arc<dyn ArchivioPush>,
    metriche: Metriche,
    vapid: VapidConfig,
) -> JoinHandle<()> {
    avvia_web_push_worker_con_opzioni(
        push_rx,
        archivio_push,
        metriche,
        vapid,
        Arc::new(ReqwestPushTransport::new()),
        DEFAULT_COALESCE_WINDOW,
    )
}

/// Spawns the Web Push worker with an injectable transport and coalescing window (for integration tests).
pub fn avvia_web_push_worker_con_opzioni(
    mut push_rx: mpsc::Receiver<TacitusId>,
    archivio_push: Arc<dyn ArchivioPush>,
    metriche: Metriche,
    vapid: VapidConfig,
    transport: Arc<dyn PushTransport>,
    coalesce_window: Duration,
) -> JoinHandle<()> {
    tokio::spawn(async move {
        let mut cooldowns: HashMap<TacitusId, Instant> = HashMap::new();
        let http_semaphore = Arc::new(Semaphore::new(MAX_CONCURRENT_PUSHES));
        let spawn_budget = Arc::new(Semaphore::new(MAX_QUEUED_PUSH_BATCHES));
        let mut in_flight: JoinSet<()> = JoinSet::new();

        loop {
            tokio::select! {
                _ = in_flight.join_next(), if !in_flight.is_empty() => {}
                maybe_recipient = push_rx.recv() => {
                    let Some(recipient) = maybe_recipient else {
                        break;
                    };
                    let now = Instant::now();
                    if cooldowns
                        .get(&recipient)
                        .is_some_and(|until| now < *until)
                    {
                        metriche.registra_web_push(EsitoWebPush::Coalesced);
                        continue;
                    }

                    let push_read = Arc::clone(&archivio_push);
                    let recipient_query = recipient.clone();
                    let subs = match tokio::task::spawn_blocking(move || {
                        push_read.elenca_sottoscrizioni_push(&recipient_query)
                    })
                    .await
                    {
                        Ok(Ok(subs)) => subs,
                        Ok(Err(_)) | Err(_) => {
                            tracing::warn!(evento = "errore_lettura_push_subscriptions");
                            metriche.registra_web_push(EsitoWebPush::Failed);
                            continue;
                        }
                    };
                    if subs.is_empty() {
                        continue;
                    }

                    let Ok(batch_permit) = spawn_budget.clone().try_acquire_owned() else {
                        tracing::warn!(evento = "web_push_coda_lavoro_piena");
                        metriche.registra_web_push(EsitoWebPush::Failed);
                        continue;
                    };

                    if cooldowns.len() >= COOLDOWN_PRUNE_THRESHOLD {
                        cooldowns.retain(|_, until| *until > now);
                    }
                    cooldowns.insert(recipient, now + coalesce_window);

                    let push_task = Arc::clone(&archivio_push);
                    let metriche_task = metriche.clone();
                    let vapid_task = vapid.clone();
                    let transport_task = Arc::clone(&transport);
                    let sem_task = Arc::clone(&http_semaphore);
                    in_flight.spawn(async move {
                        let _batch_guard = batch_permit;
                        invia_a_sottoscrizioni(
                            subs,
                            push_task,
                            metriche_task,
                            vapid_task,
                            transport_task,
                            sem_task,
                        )
                        .await;
                    });
                }
            }
        }

        while in_flight.join_next().await.is_some() {}
    })
}

async fn invia_a_sottoscrizioni(
    subs: Vec<PushSubscriptionRecord>,
    archivio_push: Arc<dyn ArchivioPush>,
    metriche: Metriche,
    vapid: VapidConfig,
    transport: Arc<dyn PushTransport>,
    http_semaphore: Arc<Semaphore>,
) {
    let mut dispatches = JoinSet::new();
    for sub in subs {
        let archivio_push = Arc::clone(&archivio_push);
        let metriche = metriche.clone();
        let vapid = vapid.clone();
        let transport = Arc::clone(&transport);
        let http_semaphore = Arc::clone(&http_semaphore);
        dispatches.spawn(async move {
            let Ok(validata) = valida_sottoscrizione_push(&sub.endpoint, &sub.p256dh, &sub.auth)
            else {
                let endpoint_del = sub.endpoint;
                if let Ok(Ok((_, total))) = tokio::task::spawn_blocking(move || {
                    archivio_push.rimuovi_sottoscrizione_push_per_endpoint(&endpoint_del)
                })
                .await
                {
                    metriche.aggiorna_web_push_subscriptions(total);
                }
                metriche.registra_web_push(EsitoWebPush::Failed);
                return;
            };

            let now_secs = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_secs();
            let Ok(auth_header) = vapid.authorization_header(&validata.endpoint, now_secs) else {
                metriche.registra_web_push(EsitoWebPush::Failed);
                return;
            };
            let Ok(ciphertext) =
                encrypt_rfc8291(&validata.p256dh, &validata.auth, PAYLOAD_PUSH_GENERICO)
            else {
                metriche.registra_web_push(EsitoWebPush::Failed);
                return;
            };

            let Ok(_permit) = http_semaphore.acquire().await else {
                metriche.registra_web_push(EsitoWebPush::Failed);
                return;
            };
            let esito = transport
                .send(&sub.endpoint, &auth_header, ciphertext)
                .await;
            drop(_permit);

            match esito {
                EsitoHttpPush::Sent => metriche.registra_web_push(EsitoWebPush::Sent),
                EsitoHttpPush::Gone => {
                    let endpoint_del = sub.endpoint;
                    if let Ok(Ok((_, total))) = tokio::task::spawn_blocking(move || {
                        archivio_push.rimuovi_sottoscrizione_push_per_endpoint(&endpoint_del)
                    })
                    .await
                    {
                        metriche.aggiorna_web_push_subscriptions(total);
                    } else {
                        tracing::warn!(evento = "errore_rimozione_push_gone");
                    }
                    metriche.registra_web_push(EsitoWebPush::Gone);
                }
                EsitoHttpPush::Failed => metriche.registra_web_push(EsitoWebPush::Failed),
            }
        });
    }
    while dispatches.join_next().await.is_some() {}
}

#[cfg(test)]
mod tests {
    use std::str::FromStr;

    use super::*;

    #[tokio::test]
    async fn anti_ssrf_dns_resolver_blocks_private_loopback_link_local_and_allows_global() {
        // Given: resolvers returning loopback, RFC1918 private, link-local, mixed, and global IPs
        let cases_blocked: &[(&str, Vec<SocketAddr>)] = &[
            ("loopback-v4", vec!["127.0.0.1:0".parse().unwrap()]),
            ("loopback-v6", vec!["[::1]:0".parse().unwrap()]),
            ("private-10", vec!["10.0.0.5:0".parse().unwrap()]),
            ("private-172", vec!["172.16.10.1:0".parse().unwrap()]),
            ("private-192", vec!["192.168.1.42:0".parse().unwrap()]),
            (
                "link-local-metadata",
                vec!["169.254.169.254:0".parse().unwrap()],
            ),
            ("link-local-v6", vec!["[fe80::1]:0".parse().unwrap()]),
            (
                "mixed-global-and-loopback",
                vec!["8.8.8.8:0".parse().unwrap(), "127.0.0.1:0".parse().unwrap()],
            ),
            ("empty-result", vec![]),
        ];

        // When / Then: every non-global or mixed DNS answer is rejected
        for (label, addrs) in cases_blocked {
            let addrs_owned = addrs.clone();
            let resolver = AntiSsrfDnsResolver::with_lookup(move |_| {
                let ret = addrs_owned.clone();
                async move { Ok(ret) }
            });
            let name = Name::from_str("push.example.com").unwrap();
            let res = resolver.resolve(name).await;
            assert!(
                res.is_err(),
                "expected AntiSsrfDnsResolver to reject case `{label}`"
            );
        }

        // Also directly blocks loopback/private literal hostnames and .localhost without DNS I/O
        let prod_resolver = AntiSsrfDnsResolver::new();
        for forbidden in [
            "localhost",
            "127.0.0.1",
            "10.0.0.1",
            "169.254.169.254",
            "::1",
        ] {
            let name = Name::from_str(forbidden).unwrap();
            assert!(
                prod_resolver.resolve(name).await.is_err(),
                "expected literal/forbidden host `{forbidden}` to be rejected"
            );
        }

        // Given: a resolver returning only globally routable unicast IPs
        let global_addrs: Vec<SocketAddr> = vec![
            "8.8.8.8:0".parse().unwrap(),
            "[2001:4860:4860::8888]:0".parse().unwrap(),
        ];
        let expected = global_addrs.clone();
        let allow_resolver = AntiSsrfDnsResolver::with_lookup(move |_| {
            let ret = global_addrs.clone();
            async move { Ok(ret) }
        });

        // When: resolving a valid public push domain
        let resolved: Vec<SocketAddr> = allow_resolver
            .resolve(Name::from_str("fcm.googleapis.com").unwrap())
            .await
            .expect("global IPs must be accepted")
            .collect();

        // Then: all validated pinned SocketAddrs are returned in order
        assert_eq!(resolved, expected);
    }

    #[tokio::test]
    async fn reqwest_push_transport_shared_client_blocks_ssrf_dns_rebinding() {
        // Given: a ReqwestPushTransport whose DNS resolver returns loopback (DNS rebinding attack)
        let rebinding_resolver = AntiSsrfDnsResolver::with_lookup(|_| async {
            Ok(vec!["127.0.0.1:0".parse().unwrap()])
        });
        let transport = ReqwestPushTransport::with_resolver(Arc::new(rebinding_resolver));

        // When: sending to an otherwise syntactically valid public HTTPS push domain
        let outcome = transport
            .send(
                "https://rebinding.example.com/push",
                "vapid t=test, k=key",
                vec![1, 2, 3],
            )
            .await;

        // Then: the shared client's AntiSsrfDnsResolver rejects the connection cleanly
        assert_eq!(outcome, EsitoHttpPush::Failed);
    }
}
