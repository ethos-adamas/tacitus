use std::{
    fmt::Write as _,
    sync::{
        Arc,
        atomic::{AtomicU64, Ordering},
    },
};

use axum::{
    Router,
    extract::State,
    http::{StatusCode, header},
    response::{IntoResponse, Response},
    routing::get,
};

use crate::{
    application::{
        ports::coordinatore_relay::ErroreCoordinatore,
        relay::{ErroreRelay, SnapshotStatoRelay},
    },
    infrastructure::protocol_v3::ErroreFrame,
};

const SOGLIE_DURATA_SESSIONE: &[f64] = &[5.0, 30.0, 60.0, 300.0, 900.0, 1800.0, 3600.0, 14400.0];
const ETICHETTE_DURATA_SESSIONE: &[&str] =
    &["5", "30", "60", "300", "900", "1800", "3600", "14400"];

const SOGLIE_PAYLOAD_BYTE: &[f64] = &[
    256.0, 512.0, 1024.0, 2048.0, 4096.0, 8192.0, 16384.0, 32768.0, 65536.0,
];
const ETICHETTE_PAYLOAD_BYTE: &[&str] = &[
    "256", "512", "1024", "2048", "4096", "8192", "16384", "32768", "65536",
];

pub fn inizializza() {
    let filtro = tracing_subscriber::EnvFilter::try_from_default_env()
        .unwrap_or_else(|_| tracing_subscriber::EnvFilter::new("tacitus_backend=info"));
    let _ = tracing_subscriber::fmt()
        .with_env_filter(filtro)
        .without_time()
        .try_init();
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum EsitoAuth {
    Ok = 0,
    Failed = 1,
    Collision = 2,
    Capacity = 3,
}

impl EsitoAuth {
    const TUTTI: [(Self, &'static str); 4] = [
        (Self::Ok, "ok"),
        (Self::Failed, "failed"),
        (Self::Collision, "collision"),
        (Self::Capacity, "capacity"),
    ];
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum EsitoConnessioneWs {
    Accepted = 0,
    RejectedLimit = 1,
    RejectedOrigin = 2,
}

impl EsitoConnessioneWs {
    const TUTTI: [(Self, &'static str); 3] = [
        (Self::Accepted, "accepted"),
        (Self::RejectedLimit, "rejected_limit"),
        (Self::RejectedOrigin, "rejected_origin"),
    ];
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TipoFrameInstradato {
    Handshake = 0,
    Message = 1,
    GroupHandshake = 2,
    GroupKey = 3,
    GroupMessage = 4,
}

impl TipoFrameInstradato {
    const TUTTI: [(Self, &'static str); 5] = [
        (Self::Handshake, "handshake"),
        (Self::Message, "message"),
        (Self::GroupHandshake, "group_handshake"),
        (Self::GroupKey, "group_key"),
        (Self::GroupMessage, "group_message"),
    ];
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum EsitoCodaOffline {
    Enqueued = 0,
    Delivered = 1,
    Expired = 2,
    RejectedFull = 3,
}

impl EsitoCodaOffline {
    const TUTTI: [(Self, &'static str); 4] = [
        (Self::Enqueued, "enqueued"),
        (Self::Delivered, "delivered"),
        (Self::Expired, "expired"),
        (Self::RejectedFull, "rejected_full"),
    ];
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum EsitoWebPush {
    Sent = 0,
    Gone = 1,
    Failed = 2,
    Coalesced = 3,
}

impl EsitoWebPush {
    const TUTTI: [(Self, &'static str); 4] = [
        (Self::Sent, "sent"),
        (Self::Gone, "gone"),
        (Self::Failed, "failed"),
        (Self::Coalesced, "coalesced"),
    ];
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CodiceErrore {
    ServerBusy = 0,
    ServerUnavailable = 1,
    AuthenticationFailed = 2,
    IdentityCollision = 3,
    ContactUnavailable = 4,
    InvalidRequest = 5,
    TooManyContacts = 6,
    GroupMemberRevoked = 7,
    GroupDissolved = 8,
    GroupUnavailable = 9,
    TooManyGroups = 10,
    PayloadTooLarge = 11,
    OfflineQueueFull = 12,
    RateLimited = 13,
    DeviceRevoked = 14,
}

impl CodiceErrore {
    const TUTTI: [(Self, &'static str); 15] = [
        (Self::ServerBusy, "server_busy"),
        (Self::ServerUnavailable, "server_unavailable"),
        (Self::AuthenticationFailed, "authentication_failed"),
        (Self::IdentityCollision, "identity_collision"),
        (Self::ContactUnavailable, "contact_unavailable"),
        (Self::InvalidRequest, "invalid_request"),
        (Self::TooManyContacts, "too_many_contacts"),
        (Self::GroupMemberRevoked, "group_member_revoked"),
        (Self::GroupDissolved, "group_dissolved"),
        (Self::GroupUnavailable, "group_unavailable"),
        (Self::TooManyGroups, "too_many_groups"),
        (Self::PayloadTooLarge, "payload_too_large"),
        (Self::OfflineQueueFull, "offline_queue_full"),
        (Self::RateLimited, "rate_limited"),
        (Self::DeviceRevoked, "device_revoked"),
    ];

    pub const fn as_str(self) -> &'static str {
        Self::TUTTI[self as usize].1
    }
}

impl From<ErroreRelay> for CodiceErrore {
    fn from(errore: ErroreRelay) -> Self {
        match errore {
            ErroreRelay::AutenticazioneFallita => Self::AuthenticationFailed,
            ErroreRelay::CollisioneIdentita => Self::IdentityCollision,
            ErroreRelay::DispositivoRevocato => Self::DeviceRevoked,
            ErroreRelay::ContattoNonDisponibile => Self::ContactUnavailable,
            ErroreRelay::RichiestaNonValida => Self::InvalidRequest,
            ErroreRelay::CapacitaEsaurita => Self::ServerBusy,
            ErroreRelay::TroppiIntenti => Self::TooManyContacts,
            ErroreRelay::TroppeRichieste => Self::RateLimited,
            ErroreRelay::MembroGruppoRevocato => Self::GroupMemberRevoked,
            ErroreRelay::GruppoSciolto => Self::GroupDissolved,
            ErroreRelay::GruppoNonDisponibile => Self::GroupUnavailable,
            ErroreRelay::TroppiGruppi => Self::TooManyGroups,
            ErroreRelay::CodaOfflinePiena => Self::OfflineQueueFull,
            ErroreRelay::PayloadTroppoGrande => Self::PayloadTooLarge,
            ErroreRelay::ServizioNonDisponibile => Self::ServerUnavailable,
        }
    }
}

impl From<ErroreCoordinatore> for CodiceErrore {
    fn from(errore: ErroreCoordinatore) -> Self {
        match errore {
            ErroreCoordinatore::ServerOccupato => Self::ServerBusy,
            ErroreCoordinatore::ActorTerminato => Self::ServerUnavailable,
            ErroreCoordinatore::Relay(errore) => Self::from(errore),
        }
    }
}

impl From<ErroreFrame> for CodiceErrore {
    fn from(errore: ErroreFrame) -> Self {
        match errore {
            ErroreFrame::NonValido | ErroreFrame::VersioneNonSupportata => Self::InvalidRequest,
            ErroreFrame::DatiTroppoGrandi => Self::PayloadTooLarge,
        }
    }
}

struct Istogramma {
    soglie: &'static [f64],
    etichette: &'static [&'static str],
    bins: Vec<AtomicU64>,
    somma_bits: AtomicU64,
}

impl Istogramma {
    fn new(soglie: &'static [f64], etichette: &'static [&'static str]) -> Self {
        debug_assert_eq!(soglie.len(), etichette.len());
        let bins = (0..=soglie.len()).map(|_| AtomicU64::new(0)).collect();
        Self {
            soglie,
            etichette,
            bins,
            somma_bits: AtomicU64::new(0.0_f64.to_bits()),
        }
    }

    fn osserva(&self, valore: f64) {
        if !valore.is_finite() || valore < 0.0 {
            return;
        }
        let indice = self
            .soglie
            .iter()
            .position(|&soglia| valore <= soglia)
            .unwrap_or(self.soglie.len());
        self.bins[indice].fetch_add(1, Ordering::Relaxed);
        add_f64(&self.somma_bits, valore);
    }

    fn scrivi(&self, out: &mut String, nome: &str, help: &str) {
        let _ = writeln!(out, "# HELP {nome} {help}");
        let _ = writeln!(out, "# TYPE {nome} histogram");
        let mut cumulativo = 0_u64;
        for (indice, etichetta) in self.etichette.iter().enumerate() {
            cumulativo += self.bins[indice].load(Ordering::Relaxed);
            let _ = writeln!(out, r#"{nome}_bucket{{le="{etichetta}"}} {cumulativo}"#);
        }
        cumulativo += self.bins[self.soglie.len()].load(Ordering::Relaxed);
        let somma = f64::from_bits(self.somma_bits.load(Ordering::Relaxed));
        let _ = writeln!(out, r#"{nome}_bucket{{le="+Inf"}} {cumulativo}"#);
        let _ = writeln!(out, "{nome}_sum {somma}");
        let _ = writeln!(out, "{nome}_count {cumulativo}");
    }
}

fn add_f64(target: &AtomicU64, delta: f64) {
    if !delta.is_finite() || delta <= 0.0 {
        return;
    }
    let mut current = target.load(Ordering::Relaxed);
    loop {
        let next = (f64::from_bits(current) + delta).to_bits();
        match target.compare_exchange_weak(current, next, Ordering::Relaxed, Ordering::Relaxed) {
            Ok(_) => break,
            Err(actual) => current = actual,
        }
    }
}

struct RegistroMetriche {
    online_identities: AtomicU64,
    active_sessions: AtomicU64,
    grace_period_sessions: AtomicU64,
    auth_total: [AtomicU64; 4],
    ws_connections_total: [AtomicU64; 3],
    session_duration_seconds: Istogramma,
    active_relationships: AtomicU64,
    pending_intents: AtomicU64,
    pending_reconnect_intents: AtomicU64,
    reconnect_sync_total: [AtomicU64; 3],
    active_groups: AtomicU64,
    group_online_members: AtomicU64,
    group_pending_invites: AtomicU64,
    group_messages_total: AtomicU64,
    frames_routed_total: [AtomicU64; 5],
    payload_bytes: Istogramma,
    relay_errors_total: [AtomicU64; CodiceErrore::TUTTI.len()],
    mailbox_dropped_total: AtomicU64,
    offline_queue_depth: AtomicU64,
    offline_queue_total: [AtomicU64; 4],
    web_push_subscriptions: AtomicU64,
    web_push_total: [AtomicU64; 4],
}

impl Default for RegistroMetriche {
    fn default() -> Self {
        Self {
            online_identities: AtomicU64::new(0),
            active_sessions: AtomicU64::new(0),
            grace_period_sessions: AtomicU64::new(0),
            auth_total: std::array::from_fn(|_| AtomicU64::new(0)),
            ws_connections_total: std::array::from_fn(|_| AtomicU64::new(0)),
            session_duration_seconds: Istogramma::new(
                SOGLIE_DURATA_SESSIONE,
                ETICHETTE_DURATA_SESSIONE,
            ),
            active_relationships: AtomicU64::new(0),
            pending_intents: AtomicU64::new(0),
            pending_reconnect_intents: AtomicU64::new(0),
            reconnect_sync_total: std::array::from_fn(|_| AtomicU64::new(0)),
            active_groups: AtomicU64::new(0),
            group_online_members: AtomicU64::new(0),
            group_pending_invites: AtomicU64::new(0),
            group_messages_total: AtomicU64::new(0),
            frames_routed_total: std::array::from_fn(|_| AtomicU64::new(0)),
            payload_bytes: Istogramma::new(SOGLIE_PAYLOAD_BYTE, ETICHETTE_PAYLOAD_BYTE),
            relay_errors_total: std::array::from_fn(|_| AtomicU64::new(0)),
            mailbox_dropped_total: AtomicU64::new(0),
            offline_queue_depth: AtomicU64::new(0),
            offline_queue_total: std::array::from_fn(|_| AtomicU64::new(0)),
            web_push_subscriptions: AtomicU64::new(0),
            web_push_total: std::array::from_fn(|_| AtomicU64::new(0)),
        }
    }
}

/// Lock-free Prometheus text format 0.0.4 metrics registry shared across backend components.
#[derive(Clone, Default)]
pub struct Metriche(Arc<RegistroMetriche>);

impl Metriche {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn aggiorna_stato_relay(&self, snapshot: SnapshotStatoRelay) {
        self.0
            .online_identities
            .store(snapshot.online_identities as u64, Ordering::Relaxed);
        self.0
            .active_sessions
            .store(snapshot.active_sessions as u64, Ordering::Relaxed);
        self.0
            .grace_period_sessions
            .store(snapshot.grace_period_sessions as u64, Ordering::Relaxed);
        self.0
            .active_relationships
            .store(snapshot.active_relationships as u64, Ordering::Relaxed);
        self.0
            .pending_intents
            .store(snapshot.pending_intents as u64, Ordering::Relaxed);
        self.0
            .pending_reconnect_intents
            .store(snapshot.pending_reconnect_intents as u64, Ordering::Relaxed);
        self.0
            .active_groups
            .store(snapshot.active_groups as u64, Ordering::Relaxed);
        self.0
            .group_online_members
            .store(snapshot.group_online_members as u64, Ordering::Relaxed);
        self.0
            .group_pending_invites
            .store(snapshot.group_pending_invites as u64, Ordering::Relaxed);
    }

    pub fn registra_auth(&self, esito: EsitoAuth) {
        self.0.auth_total[esito as usize].fetch_add(1, Ordering::Relaxed);
    }

    pub fn registra_connessione_ws(&self, esito: EsitoConnessioneWs) {
        self.0.ws_connections_total[esito as usize].fetch_add(1, Ordering::Relaxed);
    }

    pub fn osserva_durata_sessione(&self, secondi: f64) {
        self.0.session_duration_seconds.osserva(secondi);
    }

    pub fn registra_riconnessioni(&self, associate: u64, accodate: u64, rifiutate: u64) {
        if associate > 0 {
            self.0.reconnect_sync_total[0].fetch_add(associate, Ordering::Relaxed);
        }
        if accodate > 0 {
            self.0.reconnect_sync_total[1].fetch_add(accodate, Ordering::Relaxed);
        }
        if rifiutate > 0 {
            self.0.reconnect_sync_total[2].fetch_add(rifiutate, Ordering::Relaxed);
        }
    }

    pub fn registra_frame_instradato(&self, tipo: TipoFrameInstradato, byte: usize) {
        self.0.frames_routed_total[tipo as usize].fetch_add(1, Ordering::Relaxed);
        if tipo == TipoFrameInstradato::GroupMessage {
            self.0.group_messages_total.fetch_add(1, Ordering::Relaxed);
        }
        self.0.payload_bytes.osserva(byte as f64);
    }

    pub fn registra_errore(&self, codice: CodiceErrore) {
        self.0.relay_errors_total[codice as usize].fetch_add(1, Ordering::Relaxed);
    }

    pub fn incrementa_mailbox_droppate(&self) {
        self.0.mailbox_dropped_total.fetch_add(1, Ordering::Relaxed);
    }

    pub fn aggiorna_offline_queue_depth(&self, depth: usize) {
        self.0
            .offline_queue_depth
            .store(depth as u64, Ordering::Relaxed);
    }

    pub fn registra_coda_offline(&self, esito: EsitoCodaOffline, delta: u64) {
        if delta > 0 {
            self.0.offline_queue_total[esito as usize].fetch_add(delta, Ordering::Relaxed);
        }
    }

    pub fn aggiorna_web_push_subscriptions(&self, count: usize) {
        self.0
            .web_push_subscriptions
            .store(count as u64, Ordering::Relaxed);
    }

    pub fn registra_web_push(&self, esito: EsitoWebPush) {
        self.0.web_push_total[esito as usize].fetch_add(1, Ordering::Relaxed);
    }

    /// Renders all metrics in Prometheus text exposition format 0.0.4.
    pub fn esporta(&self) -> String {
        let mut out = String::with_capacity(4096);

        scrivi_scalare(
            &mut out,
            "tacitus_online_identities",
            "gauge",
            "Number of identities currently online.",
            self.0.online_identities.load(Ordering::Relaxed),
        );
        scrivi_scalare(
            &mut out,
            "tacitus_active_sessions",
            "gauge",
            "Number of currently active authenticated sessions.",
            self.0.active_sessions.load(Ordering::Relaxed),
        );
        scrivi_scalare(
            &mut out,
            "tacitus_grace_period_sessions",
            "gauge",
            "Number of disconnected sessions currently within the reconnect grace period.",
            self.0.grace_period_sessions.load(Ordering::Relaxed),
        );
        scrivi_contatore_etichettato(
            &mut out,
            "tacitus_auth_total",
            "Authentication attempts partitioned by outcome.",
            "result",
            EsitoAuth::TUTTI.iter().map(|(variant, label)| {
                (
                    *label,
                    self.0.auth_total[*variant as usize].load(Ordering::Relaxed),
                )
            }),
        );
        scrivi_contatore_etichettato(
            &mut out,
            "tacitus_ws_connections_total",
            "WebSocket upgrade requests partitioned by admission result.",
            "result",
            EsitoConnessioneWs::TUTTI.iter().map(|(variant, label)| {
                (
                    *label,
                    self.0.ws_connections_total[*variant as usize].load(Ordering::Relaxed),
                )
            }),
        );
        self.0.session_duration_seconds.scrivi(
            &mut out,
            "tacitus_session_duration_seconds",
            "Authenticated WebSocket session duration in seconds.",
        );

        scrivi_scalare(
            &mut out,
            "tacitus_active_relationships",
            "gauge",
            "Number of active mutual 1-to-1 relationships.",
            self.0.active_relationships.load(Ordering::Relaxed),
        );
        scrivi_scalare(
            &mut out,
            "tacitus_pending_intents",
            "gauge",
            "Number of pending manual contact intents.",
            self.0.pending_intents.load(Ordering::Relaxed),
        );
        scrivi_scalare(
            &mut out,
            "tacitus_pending_reconnect_intents",
            "gauge",
            "Number of pending verified reconnect intents.",
            self.0.pending_reconnect_intents.load(Ordering::Relaxed),
        );
        scrivi_contatore_etichettato(
            &mut out,
            "tacitus_reconnect_sync_total",
            "Processed reconnect receipt entries partitioned by result.",
            "result",
            [
                (
                    "matched",
                    self.0.reconnect_sync_total[0].load(Ordering::Relaxed),
                ),
                (
                    "queued",
                    self.0.reconnect_sync_total[1].load(Ordering::Relaxed),
                ),
                (
                    "rejected",
                    self.0.reconnect_sync_total[2].load(Ordering::Relaxed),
                ),
            ],
        );

        scrivi_scalare(
            &mut out,
            "tacitus_active_groups",
            "gauge",
            "Number of active group rooms with online members or pending invites.",
            self.0.active_groups.load(Ordering::Relaxed),
        );
        scrivi_scalare(
            &mut out,
            "tacitus_group_online_members",
            "gauge",
            "Total online member presences across all active groups.",
            self.0.group_online_members.load(Ordering::Relaxed),
        );
        scrivi_scalare(
            &mut out,
            "tacitus_group_pending_invites",
            "gauge",
            "Total pending group invites held in memory.",
            self.0.group_pending_invites.load(Ordering::Relaxed),
        );
        scrivi_scalare(
            &mut out,
            "tacitus_group_messages_total",
            "counter",
            "Total encrypted group messages routed.",
            self.0.group_messages_total.load(Ordering::Relaxed),
        );

        scrivi_contatore_etichettato(
            &mut out,
            "tacitus_frames_routed_total",
            "Encrypted frames routed through the relay by kind.",
            "kind",
            TipoFrameInstradato::TUTTI.iter().map(|(variant, label)| {
                (
                    *label,
                    self.0.frames_routed_total[*variant as usize].load(Ordering::Relaxed),
                )
            }),
        );
        self.0.payload_bytes.scrivi(
            &mut out,
            "tacitus_payload_bytes",
            "Encrypted payload size in bytes routed through the relay.",
        );
        scrivi_contatore_etichettato(
            &mut out,
            "tacitus_relay_errors_total",
            "Relay and protocol errors emitted partitioned by error code.",
            "code",
            CodiceErrore::TUTTI.iter().map(|(variant, label)| {
                (
                    *label,
                    self.0.relay_errors_total[*variant as usize].load(Ordering::Relaxed),
                )
            }),
        );
        scrivi_scalare(
            &mut out,
            "tacitus_mailbox_dropped_total",
            "counter",
            "Messages dropped due to full relay or session mailboxes.",
            self.0.mailbox_dropped_total.load(Ordering::Relaxed),
        );
        scrivi_scalare(
            &mut out,
            "tacitus_offline_queue_depth",
            "gauge",
            "Number of encrypted items currently waiting in the offline queue.",
            self.0.offline_queue_depth.load(Ordering::Relaxed),
        );
        scrivi_contatore_etichettato(
            &mut out,
            "tacitus_offline_queue_total",
            "Offline queue operations partitioned by result.",
            "result",
            EsitoCodaOffline::TUTTI.iter().map(|(variant, label)| {
                (
                    *label,
                    self.0.offline_queue_total[*variant as usize].load(Ordering::Relaxed),
                )
            }),
        );
        scrivi_scalare(
            &mut out,
            "tacitus_web_push_subscriptions",
            "gauge",
            "Number of active Web Push subscriptions stored.",
            self.0.web_push_subscriptions.load(Ordering::Relaxed),
        );
        scrivi_contatore_etichettato(
            &mut out,
            "tacitus_web_push_total",
            "Web Push delivery attempts partitioned by result.",
            "result",
            EsitoWebPush::TUTTI.iter().map(|(variant, label)| {
                (
                    *label,
                    self.0.web_push_total[*variant as usize].load(Ordering::Relaxed),
                )
            }),
        );

        let version = escape_label_value(env!("CARGO_PKG_VERSION"));
        let _ = writeln!(
            out,
            "# HELP tacitus_build_info Build version metadata for the Tacitus backend."
        );
        let _ = writeln!(out, "# TYPE tacitus_build_info gauge");
        let _ = writeln!(out, r#"tacitus_build_info{{version="{version}"}} 1"#);

        out
    }
}

/// Builds the internal HTTP router exposing only `GET /metrics`.
pub fn crea_router_metriche(metriche: Metriche) -> Router {
    Router::new()
        .route("/metrics", get(esporta_metriche))
        .with_state(metriche)
}

async fn esporta_metriche(State(metriche): State<Metriche>) -> Response {
    (
        StatusCode::OK,
        [(
            header::CONTENT_TYPE,
            "text/plain; version=0.0.4; charset=utf-8",
        )],
        metriche.esporta(),
    )
        .into_response()
}

fn scrivi_scalare(out: &mut String, nome: &str, tipo: &str, help: &str, valore: u64) {
    let _ = writeln!(out, "# HELP {nome} {help}");
    let _ = writeln!(out, "# TYPE {nome} {tipo}");
    let _ = writeln!(out, "{nome} {valore}");
}

fn scrivi_contatore_etichettato(
    out: &mut String,
    nome: &str,
    help: &str,
    etichetta: &str,
    serie: impl IntoIterator<Item = (&'static str, u64)>,
) {
    let _ = writeln!(out, "# HELP {nome} {help}");
    let _ = writeln!(out, "# TYPE {nome} counter");
    for (valore_etichetta, valore) in serie {
        let _ = writeln!(
            out,
            r#"{nome}{{{etichetta}="{valore_etichetta}"}} {valore}"#
        );
    }
}

fn escape_label_value(raw: &str) -> String {
    let mut escaped = String::with_capacity(raw.len());
    for ch in raw.chars() {
        match ch {
            '\\' => escaped.push_str(r"\\"),
            '"' => escaped.push_str(r#"\""#),
            '\n' => escaped.push_str(r"\n"),
            _ => escaped.push(ch),
        }
    }
    escaped
}
