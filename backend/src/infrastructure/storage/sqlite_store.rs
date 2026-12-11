use std::{
    collections::{HashMap, HashSet},
    fmt,
    path::Path,
    str::FromStr,
    sync::{
        Arc, Mutex,
        atomic::{AtomicUsize, Ordering},
    },
    time::{SystemTime, UNIX_EPOCH},
};

use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use rusqlite::{Connection, OptionalExtension, params, types::ToSql};
use serde::{Deserialize, Serialize};

use crate::{
    application::{
        ports::archivio_relay::{
            ArchivioRelay, ErroreArchivio, EsitoAccodamentoOffline, InvitoGruppoPersistito,
            MembroGruppoPersistito, MetaIdentita, PairingKeyBundlePersistito, RelazionePersistita,
            RichiestaContattoPersistita, ScioglimentoGruppoPersistito, StanzaGruppoPersistita,
            StatoPersistitoRelay, VoceCodaOffline,
        },
        relay::EventoSessione,
    },
    domain::{
        dispositivi::{CertificatoDispositivo, DeviceId, PasskeyIdentita, RevocaDispositivo},
        gruppi::{GroupId, NomeGruppo, RevocaGruppo, TipoPayloadPairwiseGruppo},
        identita::TacitusId,
        relay::{CorpoCifrato, TipoPayload},
        relazioni::Blocco,
        sessioni::has_offline_delivery,
    },
};

pub const OFFLINE_QUEUE_TTL_SECS: i64 = 604_800;
pub const GROUP_INVITE_TTL_SECS: i64 = 604_800;
pub const CONTACT_REQUEST_TTL_SECS: i64 = 604_800;
pub const PAIRING_KEY_BUNDLE_TTL_SECS: i64 = 600;
pub const BLOCK_TOMBSTONE_TTL_SECS: i64 = 30 * 24 * 60 * 60;
pub const MAX_OFFLINE_MESSAGES_PER_RECIPIENT: usize = 200;
pub const MAX_OFFLINE_CONTROL_PER_RECIPIENT: usize = 64;
/// Envelope ceiling wrapping up to 48 KiB `CorpoCifrato` payloads plus `OfflinePayloadWire` JSON metadata.
pub const MAX_OFFLINE_PAYLOAD_BYTES: usize = 64 * 1024;
pub const MAX_PUSH_SUBSCRIPTIONS_PER_IDENTITY: usize = 5;

const DELETE_BATCH_CHUNK_SIZE: usize = 500;

const PROTOCOL_VERSION: u8 = 3;

const SCHEMA_SQL: &str = r#"
CREATE TABLE IF NOT EXISTS identities_meta (
    tacitus_id TEXT PRIMARY KEY,
    nickname TEXT NOT NULL,
    identity_nickname TEXT,
    nickname_updated_at INTEGER NOT NULL DEFAULT 0,
    public_key BLOB,
    features_json TEXT NOT NULL,
    updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS blocks (
    from_id TEXT NOT NULL,
    to_id TEXT NOT NULL,
    PRIMARY KEY (from_id, to_id)
);
CREATE INDEX IF NOT EXISTS idx_blocks_to_id ON blocks (to_id);

CREATE TABLE IF NOT EXISTS block_tombstones (
    blocker_id TEXT NOT NULL,
    blocked_id TEXT NOT NULL,
    unblocked_at INTEGER NOT NULL,
    PRIMARY KEY (blocker_id, blocked_id)
);
CREATE INDEX IF NOT EXISTS idx_block_tombstones_unblocked_at ON block_tombstones (unblocked_at);

CREATE TABLE IF NOT EXISTS verified_relationships (
    id_a TEXT NOT NULL,
    id_b TEXT NOT NULL,
    offline_capable INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (id_a, id_b)
);
CREATE INDEX IF NOT EXISTS idx_verified_relationships_id_b ON verified_relationships (id_b);

CREATE TABLE IF NOT EXISTS contact_requests (
    from_id TEXT NOT NULL,
    to_id TEXT NOT NULL,
    from_nickname TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    PRIMARY KEY (from_id, to_id)
);
CREATE INDEX IF NOT EXISTS idx_contact_requests_to ON contact_requests (to_id, created_at);
CREATE INDEX IF NOT EXISTS idx_contact_requests_expires ON contact_requests (expires_at);

CREATE TABLE IF NOT EXISTS group_rooms (
    group_id TEXT PRIMARY KEY,
    group_name TEXT NOT NULL,
    creator_id TEXT NOT NULL,
    creator_identity_nickname TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS group_members (
    group_id TEXT NOT NULL,
    tacitus_id TEXT NOT NULL,
    nickname TEXT NOT NULL,
    member_epoch INTEGER NOT NULL,
    member_signature BLOB NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (group_id, tacitus_id),
    FOREIGN KEY (group_id) REFERENCES group_rooms(group_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_group_members_tacitus_id ON group_members (tacitus_id);

CREATE TABLE IF NOT EXISTS group_invites (
    group_id TEXT NOT NULL,
    target_id TEXT NOT NULL,
    group_name TEXT NOT NULL,
    creator_id TEXT NOT NULL,
    creator_nickname TEXT NOT NULL,
    creator_identity_nickname TEXT,
    creator_public_key BLOB NOT NULL,
    member_epoch INTEGER NOT NULL,
    member_signature BLOB NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    PRIMARY KEY (group_id, target_id),
    FOREIGN KEY (group_id) REFERENCES group_rooms(group_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_group_invites_target ON group_invites (target_id, group_id);
CREATE INDEX IF NOT EXISTS idx_group_invites_expires ON group_invites (expires_at);
CREATE INDEX IF NOT EXISTS idx_group_invites_creator_id ON group_invites (creator_id);

CREATE TABLE IF NOT EXISTS group_revocations (
    group_id TEXT NOT NULL,
    target_id TEXT NOT NULL,
    epoch INTEGER NOT NULL,
    revocation_signature BLOB NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (group_id, target_id),
    FOREIGN KEY (group_id) REFERENCES group_rooms(group_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS group_dissolutions (
    group_id TEXT NOT NULL,
    creator_id TEXT NOT NULL,
    dissolution_signature BLOB NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (group_id, creator_id)
);

CREATE TABLE IF NOT EXISTS offline_queue (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    recipient_id TEXT NOT NULL,
    target_device_id TEXT,
    kind TEXT NOT NULL CHECK (kind IN ('message', 'control')),
    payload_json TEXT NOT NULL,
    sender_id TEXT,
    group_id TEXT,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_offline_queue_recipient ON offline_queue (recipient_id, id);
CREATE INDEX IF NOT EXISTS idx_offline_queue_recipient_expires ON offline_queue (recipient_id, expires_at);
CREATE INDEX IF NOT EXISTS idx_offline_queue_expires ON offline_queue (expires_at);

CREATE TABLE IF NOT EXISTS push_subscriptions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    tacitus_id TEXT NOT NULL,
    endpoint TEXT NOT NULL UNIQUE,
    p256dh TEXT NOT NULL,
    auth TEXT NOT NULL,
    updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_push_subscriptions_tacitus_id
    ON push_subscriptions (tacitus_id, updated_at, id);

CREATE TABLE IF NOT EXISTS identity_passkeys (
    tacitus_id TEXT PRIMARY KEY,
    credential_id TEXT NOT NULL,
    public_key BLOB NOT NULL,
    rp_id TEXT NOT NULL,
    updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS linked_devices (
    tacitus_id TEXT NOT NULL,
    device_id TEXT NOT NULL,
    label TEXT NOT NULL,
    device_public_key BLOB NOT NULL,
    epoch INTEGER NOT NULL,
    auth_kind TEXT NOT NULL,
    signature BLOB NOT NULL,
    authenticator_data BLOB,
    client_data_json BLOB,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (tacitus_id, device_id)
);

CREATE TABLE IF NOT EXISTS device_revocations (
    tacitus_id TEXT NOT NULL,
    target_device_id TEXT NOT NULL,
    epoch INTEGER NOT NULL,
    auth_kind TEXT NOT NULL,
    signature BLOB NOT NULL,
    authenticator_data BLOB,
    client_data_json BLOB,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (tacitus_id, target_device_id)
);

CREATE TABLE IF NOT EXISTS pairing_key_bundles (
    tacitus_id TEXT NOT NULL,
    device_id TEXT NOT NULL,
    key_bundle TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    PRIMARY KEY (tacitus_id, device_id)
);
CREATE INDEX IF NOT EXISTS idx_pairing_key_bundles_expires ON pairing_key_bundles (expires_at);
"#;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum QueueKind {
    Message,
    Control,
}

impl QueueKind {
    fn as_str(self) -> &'static str {
        match self {
            Self::Message => "message",
            Self::Control => "control",
        }
    }

    fn from_str(raw: &str) -> Result<Self, ErroreStorage> {
        match raw {
            "message" => Ok(Self::Message),
            "control" => Ok(Self::Control),
            _ => Err(ErroreStorage::InvalidData),
        }
    }

    fn cap(self) -> usize {
        match self {
            Self::Message => MAX_OFFLINE_MESSAGES_PER_RECIPIENT,
            Self::Control => MAX_OFFLINE_CONTROL_PER_RECIPIENT,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct OfflineQueueEntry {
    pub id: i64,
    pub recipient_id: TacitusId,
    pub kind: QueueKind,
    pub payload_json: String,
    pub created_at: i64,
    pub expires_at: i64,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PushSubscriptionRecord {
    pub id: i64,
    pub tacitus_id: TacitusId,
    pub endpoint: String,
    pub p256dh: String,
    pub auth: String,
    pub updated_at: i64,
}

#[derive(Debug)]
pub enum ErroreStorage {
    Sqlite(rusqlite::Error),
    Io(std::io::Error),
    QueueFull { expired_cleaned: usize },
    PayloadTooLarge,
    InvalidData,
    LockAvvelenato,
}

impl PartialEq for ErroreStorage {
    fn eq(&self, other: &Self) -> bool {
        match (self, other) {
            (Self::QueueFull { expired_cleaned: a }, Self::QueueFull { expired_cleaned: b }) => {
                a == b
            }
            (Self::PayloadTooLarge, Self::PayloadTooLarge)
            | (Self::InvalidData, Self::InvalidData)
            | (Self::LockAvvelenato, Self::LockAvvelenato) => true,
            (Self::Sqlite(a), Self::Sqlite(b)) => a == b,
            (Self::Io(a), Self::Io(b)) => a.kind() == b.kind(),
            _ => false,
        }
    }
}

impl fmt::Display for ErroreStorage {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Sqlite(err) => write!(formatter, "errore sqlite: {err}"),
            Self::Io(err) => write!(formatter, "errore I/O storage: {err}"),
            Self::QueueFull { .. } => formatter.write_str("coda offline piena"),
            Self::PayloadTooLarge => formatter.write_str("payload offline troppo grande"),
            Self::InvalidData => formatter.write_str("dati storage non validi"),
            Self::LockAvvelenato => formatter.write_str("lock sqlite avvelenato"),
        }
    }
}

impl std::error::Error for ErroreStorage {}

impl From<rusqlite::Error> for ErroreStorage {
    fn from(value: rusqlite::Error) -> Self {
        Self::Sqlite(value)
    }
}

impl From<std::io::Error> for ErroreStorage {
    fn from(value: std::io::Error) -> Self {
        Self::Io(value)
    }
}

/// Thread-safe SQLite store backing offline delivery, persistent relationships, groups, blocks, and push subscriptions.
#[derive(Clone)]
pub struct SqliteStore {
    conn: Arc<Mutex<Connection>>,
    queue_depth: Arc<AtomicUsize>,
}

impl SqliteStore {
    /// Opens an on-disk WAL-mode SQLite database when `path` is `Some`, or an in-memory database when `None`.
    pub fn open(path: Option<&Path>) -> Result<Self, ErroreStorage> {
        let mut conn = match path {
            Some(path) => {
                if let Some(parent) = path.parent()
                    && !parent.as_os_str().is_empty()
                {
                    std::fs::create_dir_all(parent)?;
                }
                let conn = Connection::open(path)?;
                conn.execute_batch(
                    "PRAGMA journal_mode = WAL;
                     PRAGMA synchronous = NORMAL;
                     PRAGMA temp_store = MEMORY;
                     PRAGMA busy_timeout = 5000;
                     PRAGMA foreign_keys = ON;",
                )?;
                conn
            }
            None => {
                let conn = Connection::open_in_memory()?;
                conn.execute_batch(
                    "PRAGMA temp_store = MEMORY;
                     PRAGMA busy_timeout = 5000;
                     PRAGMA foreign_keys = ON;",
                )?;
                conn
            }
        };
        conn.set_prepared_statement_cache_capacity(64);
        conn.execute_batch(SCHEMA_SQL)?;
        migra_schema_conn(&mut conn)?;
        let initial_depth: i64 =
            conn.query_row("SELECT COUNT(*) FROM offline_queue", [], |row| row.get(0))?;
        Ok(Self {
            conn: Arc::new(Mutex::new(conn)),
            queue_depth: Arc::new(AtomicUsize::new(initial_depth.max(0) as usize)),
        })
    }

    pub fn now_unix_secs() -> i64 {
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_secs() as i64
    }

    fn lock_conn(&self) -> Result<std::sync::MutexGuard<'_, Connection>, ErroreStorage> {
        self.conn.lock().map_err(|_| ErroreStorage::LockAvvelenato)
    }

    fn update_queue_depth(&self, _conn: &Connection, added: usize, removed: usize) -> usize {
        let prev = self.queue_depth.load(Ordering::Relaxed);
        let next = prev.saturating_add(added).saturating_sub(removed);
        self.queue_depth.store(next, Ordering::Release);
        next
    }

    /// Returns the committed `offline_queue` row count tracked across SQLite mutations without issuing a `COUNT(*)` query.
    pub fn cached_offline_queue_depth(&self) -> usize {
        self.queue_depth.load(Ordering::Acquire)
    }

    pub fn count_offline_queue(&self) -> Result<usize, ErroreStorage> {
        let conn = self.lock_conn()?;
        let count: i64 =
            conn.query_row("SELECT COUNT(*) FROM offline_queue", [], |row| row.get(0))?;
        Ok(count.max(0) as usize)
    }

    pub fn count_offline_queue_for_recipient(
        &self,
        recipient_id: &TacitusId,
        kind: QueueKind,
        now: i64,
    ) -> Result<usize, ErroreStorage> {
        let conn = self.lock_conn()?;
        let mut stmt = conn.prepare_cached(
            "SELECT COUNT(*) FROM offline_queue WHERE recipient_id = ?1 AND kind = ?2 AND expires_at > ?3",
        )?;
        let count: i64 = stmt
            .query_row(params![recipient_id.as_str(), kind.as_str(), now], |row| {
                row.get(0)
            })?;
        Ok(count.max(0) as usize)
    }

    pub fn count_offline_queue_for_device(
        &self,
        recipient_id: &TacitusId,
        target_device_id: Option<&DeviceId>,
        kind: QueueKind,
        now: i64,
    ) -> Result<usize, ErroreStorage> {
        let conn = self.lock_conn()?;
        let count: i64 = match target_device_id {
            Some(dev) => {
                let mut stmt = conn.prepare_cached(
                    "SELECT COUNT(*) FROM offline_queue
                     WHERE recipient_id = ?1 AND target_device_id = ?2 AND kind = ?3 AND expires_at > ?4",
                )?;
                stmt.query_row(
                    params![recipient_id.as_str(), dev.as_str(), kind.as_str(), now],
                    |row| row.get(0),
                )?
            }
            None => {
                let mut stmt = conn.prepare_cached(
                    "SELECT COUNT(*) FROM offline_queue
                     WHERE recipient_id = ?1 AND target_device_id IS NULL AND kind = ?2 AND expires_at > ?3",
                )?;
                stmt.query_row(params![recipient_id.as_str(), kind.as_str(), now], |row| {
                    row.get(0)
                })?
            }
        };
        Ok(count.max(0) as usize)
    }

    pub fn enqueue_offline_raw(
        &self,
        recipient_id: &TacitusId,
        kind: QueueKind,
        payload_json: &str,
        now: i64,
    ) -> Result<(i64, usize), ErroreStorage> {
        self.enqueue_offline_for_device_raw(recipient_id, None, kind, payload_json, now)
    }

    pub fn enqueue_offline_for_device_raw(
        &self,
        recipient_id: &TacitusId,
        target_device_id: Option<&DeviceId>,
        kind: QueueKind,
        payload_json: &str,
        now: i64,
    ) -> Result<(i64, usize), ErroreStorage> {
        let parsed_wire = payload_json
            .starts_with('{')
            .then(|| serde_json::from_str::<OfflinePayloadWire>(payload_json).ok())
            .flatten();
        let sender_id = parsed_wire.as_ref().and_then(OfflinePayloadWire::sender_id);
        let group_id = parsed_wire.as_ref().and_then(OfflinePayloadWire::group_id);
        self.enqueue_offline_for_device_with_meta(
            recipient_id,
            target_device_id,
            kind,
            payload_json,
            sender_id,
            group_id,
            now,
        )
    }

    #[allow(clippy::too_many_arguments)]
    fn enqueue_offline_for_device_with_meta(
        &self,
        recipient_id: &TacitusId,
        target_device_id: Option<&DeviceId>,
        kind: QueueKind,
        payload_json: &str,
        sender_id: Option<&str>,
        group_id: Option<&str>,
        now: i64,
    ) -> Result<(i64, usize), ErroreStorage> {
        if payload_json.len() > MAX_OFFLINE_PAYLOAD_BYTES {
            return Err(ErroreStorage::PayloadTooLarge);
        }
        let mut conn = self.lock_conn()?;
        let tx = conn.transaction()?;
        match enqueue_offline_with_meta_tx(
            &tx,
            recipient_id,
            target_device_id,
            kind,
            payload_json,
            sender_id,
            group_id,
            now,
        ) {
            Ok((row_id, expired_cleaned)) => {
                tx.commit()?;
                self.update_queue_depth(&conn, 1, expired_cleaned);
                Ok((row_id, expired_cleaned))
            }
            Err(ErroreStorage::QueueFull { expired_cleaned }) => {
                tx.commit()?;
                self.update_queue_depth(&conn, 0, expired_cleaned);
                Err(ErroreStorage::QueueFull { expired_cleaned })
            }
            Err(err) => Err(err),
        }
    }

    pub fn list_offline_queue_for_recipient(
        &self,
        recipient_id: &TacitusId,
        now: i64,
    ) -> Result<Vec<OfflineQueueEntry>, ErroreStorage> {
        let mut conn = self.lock_conn()?;
        let tx = conn.transaction()?;
        let scaduti = {
            let mut stmt = tx.prepare_cached(
                "DELETE FROM offline_queue WHERE recipient_id = ?1 AND expires_at <= ?2",
            )?;
            stmt.execute(params![recipient_id.as_str(), now])?
        };
        let entries = {
            let mut stmt = tx.prepare_cached(
                "SELECT id, recipient_id, kind, payload_json, created_at, expires_at
                 FROM offline_queue
                 WHERE recipient_id = ?1
                 ORDER BY id ASC",
            )?;
            let rows = stmt.query_map(params![recipient_id.as_str()], |row| {
                let id: i64 = row.get(0)?;
                let rec: String = row.get(1)?;
                let kind: String = row.get(2)?;
                let payload_json: String = row.get(3)?;
                let created_at: i64 = row.get(4)?;
                let expires_at: i64 = row.get(5)?;
                Ok((id, rec, kind, payload_json, created_at, expires_at))
            })?;
            let mut out = Vec::new();
            for row in rows {
                let (id, rec, kind, payload_json, created_at, expires_at) = row?;
                out.push(OfflineQueueEntry {
                    id,
                    recipient_id: TacitusId::from_str(&rec)
                        .map_err(|_| ErroreStorage::InvalidData)?,
                    kind: QueueKind::from_str(&kind)?,
                    payload_json,
                    created_at,
                    expires_at,
                });
            }
            out
        };
        tx.commit()?;
        self.update_queue_depth(&conn, 0, scaduti);
        Ok(entries)
    }

    /// Deletes a batch of `offline_queue` IDs in a single transaction; returns `(deleted, total_queue_depth)`.
    pub fn delete_offline_items_batch(&self, ids: &[i64]) -> Result<(usize, usize), ErroreStorage> {
        if ids.is_empty() {
            return Ok((0, self.cached_offline_queue_depth()));
        }
        let mut conn = self.lock_conn()?;
        let tx = conn.transaction()?;
        let mut deleted = 0_usize;
        for chunk in ids.chunks(DELETE_BATCH_CHUNK_SIZE) {
            let placeholders = (1..=chunk.len())
                .map(|idx| format!("?{idx}"))
                .collect::<Vec<_>>()
                .join(", ");
            let sql = format!("DELETE FROM offline_queue WHERE id IN ({placeholders})");
            let params_vec: Vec<&dyn ToSql> = chunk.iter().map(|id| id as &dyn ToSql).collect();
            deleted += tx.execute(&sql, params_vec.as_slice())?;
        }
        tx.commit()?;
        let depth = self.update_queue_depth(&conn, 0, deleted);
        Ok((deleted, depth))
    }

    pub fn delete_offline_item(&self, id: i64) -> Result<bool, ErroreStorage> {
        let (deleted, _) = self.delete_offline_items_batch(&[id])?;
        Ok(deleted > 0)
    }

    /// Purges expired `offline_queue` rows, expired `group_invites`, and newly-empty rooms; returns `(expired_queue_count, expired_invites)`.
    pub fn purge_expired_detailed(
        &self,
        now: i64,
    ) -> Result<(usize, Vec<(GroupId, TacitusId)>), ErroreStorage> {
        let mut conn = self.lock_conn()?;
        let tx = conn.transaction()?;
        let expired_queue = tx.execute(
            "DELETE FROM offline_queue WHERE expires_at <= ?1",
            params![now],
        )?;
        let expired_invites = {
            let mut stmt =
                tx.prepare("SELECT group_id, target_id FROM group_invites WHERE expires_at <= ?1")?;
            let rows = stmt.query_map(params![now], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })?;
            let mut out = Vec::new();
            for row in rows {
                let (gid_raw, tid_raw) = row?;
                if let (Ok(gid), Ok(tid)) =
                    (GroupId::from_str(&gid_raw), TacitusId::from_str(&tid_raw))
                {
                    out.push((gid, tid));
                }
            }
            out
        };
        tx.execute(
            "DELETE FROM group_invites WHERE expires_at <= ?1",
            params![now],
        )?;
        tx.execute(
            "DELETE FROM contact_requests WHERE expires_at <= ?1",
            params![now],
        )?;
        tx.execute(
            "DELETE FROM pairing_key_bundles WHERE expires_at <= ?1",
            params![now],
        )?;
        let tombstone_cutoff = now
            .checked_sub(BLOCK_TOMBSTONE_TTL_SECS)
            .unwrap_or(i64::MIN);
        tx.execute(
            "DELETE FROM block_tombstones WHERE unblocked_at <= ?1",
            params![tombstone_cutoff],
        )?;
        if !expired_invites.is_empty() {
            let mut checked = HashSet::new();
            let offline_capable = carica_identita_offline_tx(&tx)?;
            for (gid, _) in &expired_invites {
                if checked.insert(gid.clone()) {
                    prune_room_if_inactive_tx(&tx, gid, &offline_capable)?;
                }
            }
        }
        tx.commit()?;
        self.update_queue_depth(&conn, 0, expired_queue);
        Ok((expired_queue, expired_invites))
    }

    /// Purges expired `offline_queue` and `group_invites` rows; returns deleted `offline_queue` count.
    pub fn purge_expired(&self, now: i64) -> Result<usize, ErroreStorage> {
        let (expired_queue, _) = self.purge_expired_detailed(now)?;
        Ok(expired_queue)
    }

    pub fn upsert_push_subscription(
        &self,
        tacitus_id: &TacitusId,
        endpoint: &str,
        p256dh: &str,
        auth: &str,
    ) -> Result<usize, ErroreStorage> {
        self.upsert_push_subscription_at(tacitus_id, endpoint, p256dh, auth, Self::now_unix_secs())
    }

    /// Upserts a Web Push subscription keeping at most 5 newest entries per `tacitus_id`; returns total DB count.
    pub fn upsert_push_subscription_at(
        &self,
        tacitus_id: &TacitusId,
        endpoint: &str,
        p256dh: &str,
        auth: &str,
        now: i64,
    ) -> Result<usize, ErroreStorage> {
        let mut conn = self.lock_conn()?;
        let tx = conn.transaction()?;
        tx.execute(
            "INSERT INTO push_subscriptions (tacitus_id, endpoint, p256dh, auth, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5)
             ON CONFLICT(endpoint) DO UPDATE SET
                 tacitus_id = excluded.tacitus_id,
                 p256dh = excluded.p256dh,
                 auth = excluded.auth,
                 updated_at = excluded.updated_at",
            params![tacitus_id.as_str(), endpoint, p256dh, auth, now],
        )?;
        tx.execute(
            "DELETE FROM push_subscriptions
             WHERE tacitus_id = ?1
               AND id NOT IN (
                   SELECT id FROM push_subscriptions
                   WHERE tacitus_id = ?1
                   ORDER BY updated_at DESC, id DESC
                   LIMIT ?2
               )",
            params![
                tacitus_id.as_str(),
                MAX_PUSH_SUBSCRIPTIONS_PER_IDENTITY as i64
            ],
        )?;
        let total: i64 = tx.query_row("SELECT COUNT(*) FROM push_subscriptions", [], |row| {
            row.get(0)
        })?;
        tx.commit()?;
        Ok(total.max(0) as usize)
    }

    pub fn delete_push_subscription(
        &self,
        tacitus_id: &TacitusId,
        endpoint: &str,
    ) -> Result<(bool, usize), ErroreStorage> {
        let mut conn = self.lock_conn()?;
        let tx = conn.transaction()?;
        let deleted = tx.execute(
            "DELETE FROM push_subscriptions WHERE tacitus_id = ?1 AND endpoint = ?2",
            params![tacitus_id.as_str(), endpoint],
        )?;
        let total: i64 = tx.query_row("SELECT COUNT(*) FROM push_subscriptions", [], |row| {
            row.get(0)
        })?;
        tx.commit()?;
        Ok((deleted > 0, total.max(0) as usize))
    }

    /// Removes an expired/invalid push subscription by `endpoint` (e.g., on HTTP 404/410 Gone); returns `(deleted, total)`.
    pub fn delete_push_subscription_by_endpoint(
        &self,
        endpoint: &str,
    ) -> Result<(bool, usize), ErroreStorage> {
        let mut conn = self.lock_conn()?;
        let tx = conn.transaction()?;
        let deleted = tx.execute(
            "DELETE FROM push_subscriptions WHERE endpoint = ?1",
            params![endpoint],
        )?;
        let total: i64 = tx.query_row("SELECT COUNT(*) FROM push_subscriptions", [], |row| {
            row.get(0)
        })?;
        tx.commit()?;
        Ok((deleted > 0, total.max(0) as usize))
    }

    pub fn list_push_subscriptions(
        &self,
        tacitus_id: &TacitusId,
    ) -> Result<Vec<PushSubscriptionRecord>, ErroreStorage> {
        let conn = self.lock_conn()?;
        let mut stmt = conn.prepare_cached(
            "SELECT id, tacitus_id, endpoint, p256dh, auth, updated_at
             FROM push_subscriptions
             WHERE tacitus_id = ?1
             ORDER BY updated_at DESC, id DESC",
        )?;
        let rows = stmt.query_map(params![tacitus_id.as_str()], |row| {
            Ok((
                row.get::<_, i64>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, String>(4)?,
                row.get::<_, i64>(5)?,
            ))
        })?;
        let mut out = Vec::new();
        for row in rows {
            let (id, tid_raw, endpoint, p256dh, auth, updated_at) = row?;
            out.push(PushSubscriptionRecord {
                id,
                tacitus_id: TacitusId::from_str(&tid_raw)
                    .map_err(|_| ErroreStorage::InvalidData)?,
                endpoint,
                p256dh,
                auth,
                updated_at,
            });
        }
        Ok(out)
    }

    pub fn count_push_subscriptions(&self) -> Result<usize, ErroreStorage> {
        let conn = self.lock_conn()?;
        let total: i64 = conn.query_row("SELECT COUNT(*) FROM push_subscriptions", [], |row| {
            row.get(0)
        })?;
        Ok(total.max(0) as usize)
    }
}

#[allow(clippy::too_many_arguments)]
fn enqueue_offline_with_meta_tx(
    tx: &rusqlite::Transaction<'_>,
    recipient_id: &TacitusId,
    target_device_id: Option<&DeviceId>,
    kind: QueueKind,
    payload_json: &str,
    sender_id: Option<&str>,
    group_id: Option<&str>,
    now: i64,
) -> Result<(i64, usize), ErroreStorage> {
    let expired_cleaned = {
        let mut stmt = tx.prepare_cached(
            "DELETE FROM offline_queue WHERE recipient_id = ?1 AND expires_at <= ?2",
        )?;
        stmt.execute(params![recipient_id.as_str(), now])?
    };
    let count: i64 = match target_device_id {
        Some(dev) => {
            let mut stmt = tx.prepare_cached(
                "SELECT COUNT(*) FROM offline_queue
                 WHERE recipient_id = ?1 AND target_device_id = ?2 AND kind = ?3",
            )?;
            stmt.query_row(
                params![recipient_id.as_str(), dev.as_str(), kind.as_str()],
                |row| row.get(0),
            )?
        }
        None => {
            let mut stmt = tx.prepare_cached(
                "SELECT COUNT(*) FROM offline_queue
                 WHERE recipient_id = ?1 AND target_device_id IS NULL AND kind = ?2",
            )?;
            stmt.query_row(params![recipient_id.as_str(), kind.as_str()], |row| {
                row.get(0)
            })?
        }
    };
    if count.max(0) as usize >= kind.cap() {
        return Err(ErroreStorage::QueueFull { expired_cleaned });
    }
    let expires_at = now.saturating_add(OFFLINE_QUEUE_TTL_SECS);
    {
        let mut stmt = tx.prepare_cached(
            "INSERT INTO offline_queue (
                 recipient_id, target_device_id, kind, payload_json, sender_id, group_id, created_at, expires_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
        )?;
        stmt.execute(params![
            recipient_id.as_str(),
            target_device_id.map(DeviceId::as_str),
            kind.as_str(),
            payload_json,
            sender_id,
            group_id,
            now,
            expires_at
        ])?;
    }
    Ok((tx.last_insert_rowid(), expired_cleaned))
}

struct IdentitaCaricate {
    offline_capable: HashSet<TacitusId>,
    non_offline: HashSet<TacitusId>,
    meta_identita: Vec<MetaIdentita>,
}

fn carica_identita_offline_tx(
    tx: &rusqlite::Transaction<'_>,
) -> Result<HashSet<TacitusId>, ErroreStorage> {
    Ok(carica_mappa_identita_tx(tx)?.offline_capable)
}

fn carica_mappa_identita_tx(
    tx: &rusqlite::Transaction<'_>,
) -> Result<IdentitaCaricate, ErroreStorage> {
    let mut offline_capable = HashSet::new();
    let mut non_offline = HashSet::new();
    let mut meta_identita = Vec::new();
    let mut stmt = tx.prepare(
        "SELECT tacitus_id, nickname, COALESCE(identity_nickname, nickname), nickname_updated_at, public_key, features_json
         FROM identities_meta",
    )?;
    let rows = stmt.query_map([], |row| {
        Ok((
            row.get::<_, String>(0)?,
            row.get::<_, String>(1)?,
            row.get::<_, String>(2)?,
            row.get::<_, i64>(3)?,
            row.get::<_, Option<Vec<u8>>>(4)?,
            row.get::<_, String>(5)?,
        ))
    })?;
    for row in rows {
        let (tid_raw, nickname, identity_nickname, updated_at_raw, public_key, features_json) =
            row?;
        let Ok(tid) = TacitusId::from_str(&tid_raw) else {
            continue;
        };
        let features: Vec<String> = serde_json::from_str(&features_json).unwrap_or_default();
        if has_offline_delivery(&features) {
            offline_capable.insert(tid.clone());
        } else {
            non_offline.insert(tid.clone());
        }
        meta_identita.push(MetaIdentita {
            tacitus_id: tid,
            nickname,
            identity_nickname,
            nickname_updated_at: u64::try_from(updated_at_raw.max(0)).unwrap_or(0),
            public_key,
            features,
        });
    }
    Ok(IdentitaCaricate {
        offline_capable,
        non_offline,
        meta_identita,
    })
}

fn prune_room_if_inactive_tx(
    tx: &rusqlite::Transaction<'_>,
    group_id: &GroupId,
    offline_capable: &HashSet<TacitusId>,
) -> Result<bool, ErroreStorage> {
    let creator_raw: Option<String> = tx
        .query_row(
            "SELECT creator_id FROM group_rooms WHERE group_id = ?1",
            params![group_id.as_str()],
            |row| row.get(0),
        )
        .optional()?;
    let Some(creator_raw) = creator_raw else {
        return Ok(false);
    };
    let members: i64 = tx.query_row(
        "SELECT COUNT(*) FROM group_members WHERE group_id = ?1",
        params![group_id.as_str()],
        |row| row.get(0),
    )?;
    if members > 0 {
        return Ok(false);
    }
    let invites: i64 = tx.query_row(
        "SELECT COUNT(*) FROM group_invites WHERE group_id = ?1",
        params![group_id.as_str()],
        |row| row.get(0),
    )?;
    if invites > 0 {
        return Ok(false);
    }
    let revocations: i64 = tx.query_row(
        "SELECT COUNT(*) FROM group_revocations WHERE group_id = ?1",
        params![group_id.as_str()],
        |row| row.get(0),
    )?;
    let creator_offline_capable = TacitusId::from_str(&creator_raw)
        .map(|tid| offline_capable.contains(&tid))
        .unwrap_or(false);
    if revocations == 0 || !creator_offline_capable {
        tx.execute(
            "DELETE FROM group_rooms WHERE group_id = ?1",
            params![group_id.as_str()],
        )?;
        return Ok(true);
    }
    Ok(false)
}

fn ensure_column(
    conn: &Connection,
    table: &str,
    column: &str,
    definition: &str,
) -> Result<bool, ErroreStorage> {
    let mut exists = false;
    {
        let pragma = format!("PRAGMA table_info({table})");
        let mut stmt = conn.prepare(&pragma)?;
        let rows = stmt.query_map([], |row| row.get::<_, String>(1))?;
        for col in rows {
            if col? == column {
                exists = true;
                break;
            }
        }
    }
    if !exists {
        let alter = format!("ALTER TABLE {table} ADD COLUMN {column} {definition}");
        conn.execute(&alter, [])?;
        return Ok(true);
    }
    Ok(false)
}

fn backfill_offline_queue_metadata(conn: &mut Connection) -> Result<(), ErroreStorage> {
    let tx = conn.transaction()?;
    let rows_to_update: Vec<(i64, Option<String>, Option<String>)> = {
        let mut stmt = tx.prepare(
            "SELECT id, payload_json
             FROM offline_queue
             WHERE sender_id IS NULL OR group_id IS NULL",
        )?;
        let rows = stmt.query_map([], |row| {
            Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?))
        })?;
        let mut updates = Vec::new();
        for row in rows {
            let (id, payload_json) = row?;
            if let Ok(wire) = serde_json::from_str::<OfflinePayloadWire>(&payload_json) {
                let sender = wire.sender_id().map(str::to_owned);
                let group = wire.group_id().map(str::to_owned);
                if sender.is_some() || group.is_some() {
                    updates.push((id, sender, group));
                }
            }
        }
        updates
    };
    if !rows_to_update.is_empty() {
        let mut update_stmt = tx.prepare(
            "UPDATE offline_queue
             SET sender_id = COALESCE(sender_id, ?2),
                 group_id = COALESCE(group_id, ?3)
             WHERE id = ?1",
        )?;
        for (id, sender, group) in rows_to_update {
            update_stmt.execute(params![id, sender, group])?;
        }
    }
    tx.commit()?;
    Ok(())
}

fn migra_schema_conn(conn: &mut Connection) -> Result<(), ErroreStorage> {
    ensure_column(conn, "identities_meta", "identity_nickname", "TEXT")?;
    ensure_column(
        conn,
        "identities_meta",
        "nickname_updated_at",
        "INTEGER NOT NULL DEFAULT 0",
    )?;
    ensure_column(conn, "identities_meta", "public_key", "BLOB")?;
    ensure_column(conn, "group_rooms", "creator_identity_nickname", "TEXT")?;
    ensure_column(conn, "group_invites", "creator_identity_nickname", "TEXT")?;
    ensure_column(conn, "offline_queue", "target_device_id", "TEXT")?;
    let added_sender = ensure_column(conn, "offline_queue", "sender_id", "TEXT")?;
    let added_group = ensure_column(conn, "offline_queue", "group_id", "TEXT")?;
    if added_sender || added_group {
        backfill_offline_queue_metadata(conn)?;
    }
    conn.execute_batch(
        "CREATE INDEX IF NOT EXISTS idx_offline_queue_recipient_device
            ON offline_queue (recipient_id, target_device_id, id);
         CREATE INDEX IF NOT EXISTS idx_offline_queue_recipient_sender
            ON offline_queue (recipient_id, sender_id);
         CREATE INDEX IF NOT EXISTS idx_offline_queue_recipient_group
            ON offline_queue (recipient_id, group_id);
         CREATE INDEX IF NOT EXISTS idx_offline_queue_recipient_expires
            ON offline_queue (recipient_id, expires_at);
         CREATE INDEX IF NOT EXISTS idx_verified_relationships_id_b
            ON verified_relationships (id_b);
         CREATE INDEX IF NOT EXISTS idx_group_members_tacitus_id
            ON group_members (tacitus_id);
         CREATE INDEX IF NOT EXISTS idx_group_invites_creator_id
            ON group_invites (creator_id);",
    )?;
    Ok(())
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
enum PairwiseKindWire {
    Handshake,
    SenderKey,
}

impl From<TipoPayloadPairwiseGruppo> for PairwiseKindWire {
    fn from(value: TipoPayloadPairwiseGruppo) -> Self {
        match value {
            TipoPayloadPairwiseGruppo::Handshake => Self::Handshake,
            TipoPayloadPairwiseGruppo::SenderKey => Self::SenderKey,
        }
    }
}

impl From<PairwiseKindWire> for TipoPayloadPairwiseGruppo {
    fn from(value: PairwiseKindWire) -> Self {
        match value {
            PairwiseKindWire::Handshake => Self::Handshake,
            PairwiseKindWire::SenderKey => Self::SenderKey,
        }
    }
}

#[derive(Serialize, Deserialize)]
#[serde(tag = "type")]
enum OfflinePayloadWire {
    #[serde(rename = "handshake.received")]
    HandshakeRicevuto {
        v: u8,
        from_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        from_device_id: Option<String>,
        body: String,
    },
    #[serde(rename = "message.received")]
    MessaggioRicevuto {
        v: u8,
        from_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        from_device_id: Option<String>,
        body: String,
    },
    #[serde(rename = "group.message.received")]
    MessaggioGruppoRicevuto {
        v: u8,
        group_id: String,
        from_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        from_device_id: Option<String>,
        body: String,
    },
    #[serde(rename = "group.pairwise.received")]
    PayloadPairwiseGruppoRicevuto {
        v: u8,
        group_id: String,
        from_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        from_device_id: Option<String>,
        kind: PairwiseKindWire,
        body: String,
    },
    #[serde(rename = "group.invite.received")]
    InvitoGruppoRicevuto {
        v: u8,
        group_id: String,
        group_name: String,
        creator_id: String,
        creator_nickname: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        creator_identity_nickname: Option<String>,
        creator_public_key: String,
        member_epoch: u64,
        member_signature: String,
    },
    #[serde(rename = "group.invite.cancelled")]
    InvitoGruppoAnnullato {
        v: u8,
        group_id: String,
        target_id: String,
    },
    #[serde(rename = "group.invite.accepted")]
    InvitoGruppoAccettato {
        v: u8,
        group_id: String,
        target_id: String,
        member_epoch: u64,
    },
    #[serde(rename = "group.invite.declined")]
    InvitoGruppoRifiutato {
        v: u8,
        group_id: String,
        target_id: String,
    },
    #[serde(rename = "group.member.left")]
    MembroGruppoUscito {
        v: u8,
        group_id: String,
        tacitus_id: String,
    },
    #[serde(rename = "group.member.removed")]
    MembroGruppoRimosso {
        v: u8,
        group_id: String,
        target_id: String,
        epoch: u64,
        revocation_signature: String,
    },
    #[serde(rename = "group.dissolved")]
    GruppoSciolto {
        v: u8,
        group_id: String,
        dissolution_signature: String,
    },
}

impl OfflinePayloadWire {
    fn from_evento(evento: &EventoSessione) -> Option<(QueueKind, Self)> {
        match evento {
            EventoSessione::PayloadRicevuto {
                mittente,
                mittente_device_id,
                tipo: TipoPayload::Handshake,
                corpo,
            } => Some((
                QueueKind::Control,
                Self::HandshakeRicevuto {
                    v: PROTOCOL_VERSION,
                    from_id: mittente.to_string(),
                    from_device_id: mittente_device_id.as_ref().map(|d| d.as_str().to_owned()),
                    body: corpo.as_str().to_owned(),
                },
            )),
            EventoSessione::PayloadRicevuto {
                mittente,
                mittente_device_id,
                tipo: TipoPayload::Messaggio,
                corpo,
            } => Some((
                QueueKind::Message,
                Self::MessaggioRicevuto {
                    v: PROTOCOL_VERSION,
                    from_id: mittente.to_string(),
                    from_device_id: mittente_device_id.as_ref().map(|d| d.as_str().to_owned()),
                    body: corpo.as_str().to_owned(),
                },
            )),
            EventoSessione::MessaggioGruppoRicevuto {
                group_id,
                mittente,
                mittente_device_id,
                corpo,
            } => Some((
                QueueKind::Message,
                Self::MessaggioGruppoRicevuto {
                    v: PROTOCOL_VERSION,
                    group_id: group_id.to_string(),
                    from_id: mittente.to_string(),
                    from_device_id: mittente_device_id.as_ref().map(|d| d.as_str().to_owned()),
                    body: corpo.as_str().to_owned(),
                },
            )),
            EventoSessione::PayloadPairwiseGruppoRicevuto {
                group_id,
                mittente,
                mittente_device_id,
                tipo,
                corpo,
            } => Some((
                QueueKind::Control,
                Self::PayloadPairwiseGruppoRicevuto {
                    v: PROTOCOL_VERSION,
                    group_id: group_id.to_string(),
                    from_id: mittente.to_string(),
                    from_device_id: mittente_device_id.as_ref().map(|d| d.as_str().to_owned()),
                    kind: (*tipo).into(),
                    body: corpo.as_str().to_owned(),
                },
            )),
            EventoSessione::InvitoGruppoRicevuto {
                group_id,
                nome,
                creatore_id,
                creatore_nickname,
                creatore_identity_nickname,
                creatore_chiave_pubblica,
                epoca,
                firma,
            } => Some((
                QueueKind::Control,
                Self::InvitoGruppoRicevuto {
                    v: PROTOCOL_VERSION,
                    group_id: group_id.to_string(),
                    group_name: nome.as_str().to_owned(),
                    creator_id: creatore_id.to_string(),
                    creator_nickname: creatore_nickname.clone(),
                    creator_identity_nickname: creatore_identity_nickname.clone(),
                    creator_public_key: URL_SAFE_NO_PAD.encode(creatore_chiave_pubblica),
                    member_epoch: *epoca,
                    member_signature: URL_SAFE_NO_PAD.encode(firma),
                },
            )),
            EventoSessione::InvitoGruppoAnnullato {
                richiesta: None,
                group_id,
                destinatario,
            } => Some((
                QueueKind::Control,
                Self::InvitoGruppoAnnullato {
                    v: PROTOCOL_VERSION,
                    group_id: group_id.to_string(),
                    target_id: destinatario.to_string(),
                },
            )),
            EventoSessione::InvitoGruppoAccettato {
                group_id,
                destinatario,
                epoca,
            } => Some((
                QueueKind::Control,
                Self::InvitoGruppoAccettato {
                    v: PROTOCOL_VERSION,
                    group_id: group_id.to_string(),
                    target_id: destinatario.to_string(),
                    member_epoch: *epoca,
                },
            )),
            EventoSessione::InvitoGruppoRifiutato {
                richiesta: None,
                group_id,
                destinatario,
            } => Some((
                QueueKind::Control,
                Self::InvitoGruppoRifiutato {
                    v: PROTOCOL_VERSION,
                    group_id: group_id.to_string(),
                    target_id: destinatario.to_string(),
                },
            )),
            EventoSessione::MembroGruppoUscito {
                group_id,
                tacitus_id,
            } => Some((
                QueueKind::Control,
                Self::MembroGruppoUscito {
                    v: PROTOCOL_VERSION,
                    group_id: group_id.to_string(),
                    tacitus_id: tacitus_id.to_string(),
                },
            )),
            EventoSessione::MembroGruppoRimosso {
                richiesta: None,
                group_id,
                revoca,
            } => Some((
                QueueKind::Control,
                Self::MembroGruppoRimosso {
                    v: PROTOCOL_VERSION,
                    group_id: group_id.to_string(),
                    target_id: revoca.destinatario.to_string(),
                    epoch: revoca.epoca,
                    revocation_signature: revoca.firma_b64(),
                },
            )),
            EventoSessione::GruppoSciolto { group_id, firma } => Some((
                QueueKind::Control,
                Self::GruppoSciolto {
                    v: PROTOCOL_VERSION,
                    group_id: group_id.to_string(),
                    dissolution_signature: URL_SAFE_NO_PAD.encode(firma),
                },
            )),
            _ => None,
        }
    }

    fn into_evento(self) -> Option<EventoSessione> {
        match self {
            Self::HandshakeRicevuto {
                v,
                from_id,
                from_device_id,
                body,
            } if v == PROTOCOL_VERSION => Some(EventoSessione::PayloadRicevuto {
                mittente: TacitusId::from_str(&from_id).ok()?,
                mittente_device_id: from_device_id
                    .as_deref()
                    .and_then(|d| DeviceId::parse(d).ok()),
                tipo: TipoPayload::Handshake,
                corpo: CorpoCifrato::new(body).ok()?,
            }),
            Self::MessaggioRicevuto {
                v,
                from_id,
                from_device_id,
                body,
            } if v == PROTOCOL_VERSION => Some(EventoSessione::PayloadRicevuto {
                mittente: TacitusId::from_str(&from_id).ok()?,
                mittente_device_id: from_device_id
                    .as_deref()
                    .and_then(|d| DeviceId::parse(d).ok()),
                tipo: TipoPayload::Messaggio,
                corpo: CorpoCifrato::new(body).ok()?,
            }),
            Self::MessaggioGruppoRicevuto {
                v,
                group_id,
                from_id,
                from_device_id,
                body,
            } if v == PROTOCOL_VERSION => Some(EventoSessione::MessaggioGruppoRicevuto {
                group_id: GroupId::from_str(&group_id).ok()?,
                mittente: TacitusId::from_str(&from_id).ok()?,
                mittente_device_id: from_device_id
                    .as_deref()
                    .and_then(|d| DeviceId::parse(d).ok()),
                corpo: CorpoCifrato::new(body).ok()?,
            }),
            Self::PayloadPairwiseGruppoRicevuto {
                v,
                group_id,
                from_id,
                from_device_id,
                kind,
                body,
            } if v == PROTOCOL_VERSION => Some(EventoSessione::PayloadPairwiseGruppoRicevuto {
                group_id: GroupId::from_str(&group_id).ok()?,
                mittente: TacitusId::from_str(&from_id).ok()?,
                mittente_device_id: from_device_id
                    .as_deref()
                    .and_then(|d| DeviceId::parse(d).ok()),
                tipo: kind.into(),
                corpo: CorpoCifrato::new(body).ok()?,
            }),
            Self::InvitoGruppoRicevuto {
                v,
                group_id,
                group_name,
                creator_id,
                creator_nickname,
                creator_identity_nickname,
                creator_public_key,
                member_epoch,
                member_signature,
            } if v == PROTOCOL_VERSION => Some(EventoSessione::InvitoGruppoRicevuto {
                group_id: GroupId::from_str(&group_id).ok()?,
                nome: NomeGruppo::parse(&group_name).ok()?,
                creatore_id: TacitusId::from_str(&creator_id).ok()?,
                creatore_nickname: creator_nickname,
                creatore_identity_nickname: creator_identity_nickname,
                creatore_chiave_pubblica: URL_SAFE_NO_PAD.decode(creator_public_key).ok()?,
                epoca: member_epoch,
                firma: URL_SAFE_NO_PAD.decode(member_signature).ok()?,
            }),
            Self::InvitoGruppoAnnullato {
                v,
                group_id,
                target_id,
            } if v == PROTOCOL_VERSION => Some(EventoSessione::InvitoGruppoAnnullato {
                richiesta: None,
                group_id: GroupId::from_str(&group_id).ok()?,
                destinatario: TacitusId::from_str(&target_id).ok()?,
            }),
            Self::InvitoGruppoAccettato {
                v,
                group_id,
                target_id,
                member_epoch,
            } if v == PROTOCOL_VERSION => Some(EventoSessione::InvitoGruppoAccettato {
                group_id: GroupId::from_str(&group_id).ok()?,
                destinatario: TacitusId::from_str(&target_id).ok()?,
                epoca: member_epoch,
            }),
            Self::InvitoGruppoRifiutato {
                v,
                group_id,
                target_id,
            } if v == PROTOCOL_VERSION => Some(EventoSessione::InvitoGruppoRifiutato {
                richiesta: None,
                group_id: GroupId::from_str(&group_id).ok()?,
                destinatario: TacitusId::from_str(&target_id).ok()?,
            }),
            Self::MembroGruppoUscito {
                v,
                group_id,
                tacitus_id,
            } if v == PROTOCOL_VERSION => Some(EventoSessione::MembroGruppoUscito {
                group_id: GroupId::from_str(&group_id).ok()?,
                tacitus_id: TacitusId::from_str(&tacitus_id).ok()?,
            }),
            Self::MembroGruppoRimosso {
                v,
                group_id,
                target_id,
                epoch,
                revocation_signature,
            } if v == PROTOCOL_VERSION => Some(EventoSessione::MembroGruppoRimosso {
                richiesta: None,
                group_id: GroupId::from_str(&group_id).ok()?,
                revoca: RevocaGruppo::parse(&target_id, epoch, &revocation_signature).ok()?,
            }),
            Self::GruppoSciolto {
                v,
                group_id,
                dissolution_signature,
            } if v == PROTOCOL_VERSION => Some(EventoSessione::GruppoSciolto {
                group_id: GroupId::from_str(&group_id).ok()?,
                firma: URL_SAFE_NO_PAD.decode(dissolution_signature).ok()?,
            }),
            _ => None,
        }
    }

    fn sender_id(&self) -> Option<&str> {
        match self {
            Self::HandshakeRicevuto { from_id, .. }
            | Self::MessaggioRicevuto { from_id, .. }
            | Self::MessaggioGruppoRicevuto { from_id, .. }
            | Self::PayloadPairwiseGruppoRicevuto { from_id, .. } => Some(from_id),
            Self::InvitoGruppoRicevuto { creator_id, .. } => Some(creator_id),
            Self::InvitoGruppoAccettato { target_id, .. }
            | Self::InvitoGruppoRifiutato { target_id, .. } => Some(target_id),
            Self::MembroGruppoUscito { tacitus_id, .. } => Some(tacitus_id),
            Self::InvitoGruppoAnnullato { .. }
            | Self::MembroGruppoRimosso { .. }
            | Self::GruppoSciolto { .. } => None,
        }
    }

    fn group_id(&self) -> Option<&str> {
        match self {
            Self::HandshakeRicevuto { .. } | Self::MessaggioRicevuto { .. } => None,
            Self::MessaggioGruppoRicevuto { group_id, .. }
            | Self::PayloadPairwiseGruppoRicevuto { group_id, .. }
            | Self::InvitoGruppoRicevuto { group_id, .. }
            | Self::InvitoGruppoAnnullato { group_id, .. }
            | Self::InvitoGruppoAccettato { group_id, .. }
            | Self::InvitoGruppoRifiutato { group_id, .. }
            | Self::MembroGruppoUscito { group_id, .. }
            | Self::MembroGruppoRimosso { group_id, .. }
            | Self::GruppoSciolto { group_id, .. } => Some(group_id),
        }
    }
}

fn canonical_pair<'a>(prima: &'a TacitusId, seconda: &'a TacitusId) -> (&'a str, &'a str) {
    if prima <= seconda {
        (prima.as_str(), seconda.as_str())
    } else {
        (seconda.as_str(), prima.as_str())
    }
}

impl ArchivioRelay for SqliteStore {
    fn carica_stato(&self, ora: i64) -> Result<(StatoPersistitoRelay, usize), ErroreArchivio> {
        let (expired_queue, _) = self
            .purge_expired_detailed(ora)
            .map_err(|_| ErroreArchivio)?;
        let mut conn = self.lock_conn().map_err(|_| ErroreArchivio)?;
        let tx = conn.transaction().map_err(|_| ErroreArchivio)?;
        // Non-offline relationships never survive process restarts.
        tx.execute(
            "DELETE FROM verified_relationships WHERE offline_capable = 0",
            [],
        )
        .map_err(|_| ErroreArchivio)?;

        let IdentitaCaricate {
            offline_capable: offline_capable_ids,
            non_offline: non_offline_ids,
            meta_identita,
        } = carica_mappa_identita_tx(&tx).map_err(|_| ErroreArchivio)?;

        let mut stato = StatoPersistitoRelay {
            meta_identita,
            ..StatoPersistitoRelay::default()
        };

        {
            let mut stmt = tx
                .prepare("SELECT from_id, to_id FROM blocks")
                .map_err(|_| ErroreArchivio)?;
            let rows = stmt
                .query_map([], |row| {
                    Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
                })
                .map_err(|_| ErroreArchivio)?;
            for row in rows {
                let (from_raw, to_raw) = row.map_err(|_| ErroreArchivio)?;
                if let (Ok(da), Ok(verso)) =
                    (TacitusId::from_str(&from_raw), TacitusId::from_str(&to_raw))
                {
                    stato.blocchi.push(Blocco::new(da, verso));
                }
            }
        }

        {
            let mut stmt = tx
                .prepare("SELECT blocker_id, blocked_id, unblocked_at FROM block_tombstones")
                .map_err(|_| ErroreArchivio)?;
            let rows = stmt
                .query_map([], |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, i64>(2)?,
                    ))
                })
                .map_err(|_| ErroreArchivio)?;
            for row in rows {
                let (from_raw, to_raw, unblocked_at) = row.map_err(|_| ErroreArchivio)?;
                if let (Ok(da), Ok(verso)) =
                    (TacitusId::from_str(&from_raw), TacitusId::from_str(&to_raw))
                {
                    stato
                        .block_tombstones
                        .push((Blocco::new(da, verso), unblocked_at));
                }
            }
        }

        {
            let mut stmt = tx
                .prepare(
                    "SELECT id_a, id_b, offline_capable FROM verified_relationships WHERE offline_capable = 1",
                )
                .map_err(|_| ErroreArchivio)?;
            let rows = stmt
                .query_map([], |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, i64>(2)?,
                    ))
                })
                .map_err(|_| ErroreArchivio)?;
            for row in rows {
                let (a_raw, b_raw, cap) = row.map_err(|_| ErroreArchivio)?;
                if let (Ok(id_a), Ok(id_b)) =
                    (TacitusId::from_str(&a_raw), TacitusId::from_str(&b_raw))
                {
                    stato.relazioni.push(RelazionePersistita {
                        id_a,
                        id_b,
                        offline_capable: cap != 0,
                    });
                }
            }
        }

        {
            let mut stmt = tx
                .prepare(
                    "SELECT from_id, to_id, from_nickname, created_at, expires_at
                     FROM contact_requests
                     WHERE expires_at > ?1",
                )
                .map_err(|_| ErroreArchivio)?;
            let rows = stmt
                .query_map(params![ora], |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, String>(2)?,
                        row.get::<_, i64>(3)?,
                        row.get::<_, i64>(4)?,
                    ))
                })
                .map_err(|_| ErroreArchivio)?;
            for row in rows {
                let (from_raw, to_raw, from_nickname, creato_il, scade_il) =
                    row.map_err(|_| ErroreArchivio)?;
                if let (Ok(mittente), Ok(destinatario)) =
                    (TacitusId::from_str(&from_raw), TacitusId::from_str(&to_raw))
                {
                    stato.richieste_contatto.push(RichiestaContattoPersistita {
                        mittente,
                        destinatario,
                        mittente_nickname: from_nickname,
                        creato_il,
                        scade_il,
                    });
                }
            }
        }

        let mut stanze: HashMap<GroupId, StanzaGruppoPersistita> = HashMap::new();
        {
            let mut stmt = tx
                .prepare("SELECT group_id, group_name, creator_id, creator_identity_nickname FROM group_rooms")
                .map_err(|_| ErroreArchivio)?;
            let rows = stmt
                .query_map([], |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, String>(2)?,
                        row.get::<_, Option<String>>(3)?,
                    ))
                })
                .map_err(|_| ErroreArchivio)?;
            for row in rows {
                let (gid_raw, name_raw, creator_raw, creator_id_nick) =
                    row.map_err(|_| ErroreArchivio)?;
                if let (Ok(group_id), Ok(nome), Ok(creatore_id)) = (
                    GroupId::from_str(&gid_raw),
                    NomeGruppo::parse(&name_raw),
                    TacitusId::from_str(&creator_raw),
                ) {
                    stanze.insert(
                        group_id.clone(),
                        StanzaGruppoPersistita {
                            group_id,
                            nome,
                            creatore_id,
                            creatore_identity_nickname: creator_id_nick,
                            membri: Vec::new(),
                            inviti: Vec::new(),
                            revoche: Vec::new(),
                        },
                    );
                }
            }
        }

        let mut membri_non_offline: Vec<(String, String)> = Vec::new();
        {
            let mut stmt = tx
                .prepare(
                    "SELECT group_id, tacitus_id, nickname, member_epoch, member_signature FROM group_members",
                )
                .map_err(|_| ErroreArchivio)?;
            let rows = stmt
                .query_map([], |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, String>(2)?,
                        row.get::<_, i64>(3)?,
                        row.get::<_, Vec<u8>>(4)?,
                    ))
                })
                .map_err(|_| ErroreArchivio)?;
            for row in rows {
                let (gid_raw, tid_raw, nickname, epoca_raw, firma) =
                    row.map_err(|_| ErroreArchivio)?;
                if let (Ok(group_id), Ok(tacitus_id), Ok(epoca)) = (
                    GroupId::from_str(&gid_raw),
                    TacitusId::from_str(&tid_raw),
                    u64::try_from(epoca_raw),
                ) {
                    if !offline_capable_ids.contains(&tacitus_id) {
                        membri_non_offline.push((gid_raw, tid_raw));
                    } else if let Some(stanza) = stanze.get_mut(&group_id) {
                        stanza.membri.push(MembroGruppoPersistito {
                            tacitus_id,
                            nickname,
                            epoca,
                            firma,
                        });
                    }
                }
            }
        }
        for (gid_raw, tid_raw) in membri_non_offline {
            tx.execute(
                "DELETE FROM group_members WHERE group_id = ?1 AND tacitus_id = ?2",
                params![gid_raw, tid_raw],
            )
            .map_err(|_| ErroreArchivio)?;
        }

        let mut inviti_non_offline: Vec<(String, String)> = Vec::new();
        {
            let mut stmt = tx
                .prepare(
                    "SELECT group_id, target_id, group_name, creator_id, creator_nickname, COALESCE(creator_identity_nickname, creator_nickname), creator_public_key, member_epoch, member_signature
                     FROM group_invites
                     WHERE expires_at > ?1",
                )
                .map_err(|_| ErroreArchivio)?;
            let rows = stmt
                .query_map(params![ora], |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, String>(2)?,
                        row.get::<_, String>(3)?,
                        row.get::<_, String>(4)?,
                        row.get::<_, String>(5)?,
                        row.get::<_, Vec<u8>>(6)?,
                        row.get::<_, i64>(7)?,
                        row.get::<_, Vec<u8>>(8)?,
                    ))
                })
                .map_err(|_| ErroreArchivio)?;
            for row in rows {
                let (
                    gid_raw,
                    target_raw,
                    name_raw,
                    creator_raw,
                    creator_nick,
                    creator_id_nick,
                    creator_pk,
                    epoca_raw,
                    firma,
                ) = row.map_err(|_| ErroreArchivio)?;
                if let (Ok(group_id), Ok(destinatario), Ok(nome), Ok(creatore_id), Ok(epoca)) = (
                    GroupId::from_str(&gid_raw),
                    TacitusId::from_str(&target_raw),
                    NomeGruppo::parse(&name_raw),
                    TacitusId::from_str(&creator_raw),
                    u64::try_from(epoca_raw),
                ) {
                    if !offline_capable_ids.contains(&creatore_id)
                        || non_offline_ids.contains(&destinatario)
                    {
                        inviti_non_offline.push((gid_raw, target_raw));
                    } else if let Some(stanza) = stanze.get_mut(&group_id) {
                        stanza.inviti.push(InvitoGruppoPersistito {
                            group_id,
                            nome,
                            creatore_id,
                            creatore_nickname: creator_nick,
                            creatore_identity_nickname: creator_id_nick,
                            creatore_chiave_pubblica: creator_pk,
                            destinatario,
                            epoca,
                            firma,
                        });
                    }
                }
            }
        }
        for (gid_raw, target_raw) in inviti_non_offline {
            tx.execute(
                "DELETE FROM group_invites WHERE group_id = ?1 AND target_id = ?2",
                params![gid_raw, target_raw],
            )
            .map_err(|_| ErroreArchivio)?;
        }

        {
            let mut stmt = tx
                .prepare(
                    "SELECT group_id, target_id, epoch, revocation_signature FROM group_revocations",
                )
                .map_err(|_| ErroreArchivio)?;
            let rows = stmt
                .query_map([], |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, i64>(2)?,
                        row.get::<_, Vec<u8>>(3)?,
                    ))
                })
                .map_err(|_| ErroreArchivio)?;
            for row in rows {
                let (gid_raw, target_raw, epoca_raw, firma) = row.map_err(|_| ErroreArchivio)?;
                if let (Ok(group_id), Ok(destinatario), Ok(epoca)) = (
                    GroupId::from_str(&gid_raw),
                    TacitusId::from_str(&target_raw),
                    u64::try_from(epoca_raw),
                ) && let Ok(revoca) = RevocaGruppo::new(destinatario, epoca, firma)
                    && let Some(stanza) = stanze.get_mut(&group_id)
                {
                    stanza.revoche.push(revoca);
                }
            }
        }

        let mut stanze_inattive = Vec::new();
        for (gid, stanza) in &stanze {
            let inattiva = stanza.membri.is_empty()
                && stanza.inviti.is_empty()
                && (stanza.revoche.is_empty()
                    || !offline_capable_ids.contains(&stanza.creatore_id));
            if inattiva {
                stanze_inattive.push(gid.clone());
            }
        }
        for gid in stanze_inattive {
            stanze.remove(&gid);
            tx.execute(
                "DELETE FROM group_rooms WHERE group_id = ?1",
                params![gid.as_str()],
            )
            .map_err(|_| ErroreArchivio)?;
        }

        {
            let mut stmt = tx
                .prepare(
                    "SELECT group_id, creator_id, dissolution_signature
                     FROM group_dissolutions
                     ORDER BY created_at ASC, rowid ASC",
                )
                .map_err(|_| ErroreArchivio)?;
            let rows = stmt
                .query_map([], |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, Vec<u8>>(2)?,
                    ))
                })
                .map_err(|_| ErroreArchivio)?;
            for row in rows {
                let (gid_raw, creator_raw, firma) = row.map_err(|_| ErroreArchivio)?;
                if let (Ok(group_id), Ok(creatore_id)) = (
                    GroupId::from_str(&gid_raw),
                    TacitusId::from_str(&creator_raw),
                ) && firma.len() == 64
                {
                    stato.scioglimenti.push(ScioglimentoGruppoPersistito {
                        group_id,
                        creatore_id,
                        firma,
                    });
                }
            }
        }

        {
            let mut stmt = tx
                .prepare(
                    "SELECT tacitus_id, credential_id, public_key, rp_id FROM identity_passkeys",
                )
                .map_err(|_| ErroreArchivio)?;
            let rows = stmt
                .query_map([], |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, Vec<u8>>(2)?,
                        row.get::<_, String>(3)?,
                    ))
                })
                .map_err(|_| ErroreArchivio)?;
            for row in rows {
                let (tid_raw, credential_id, public_key, rp_id) =
                    row.map_err(|_| ErroreArchivio)?;
                if let Ok(tid) = TacitusId::from_str(&tid_raw)
                    && let Ok(passkey) = PasskeyIdentita::new(credential_id, public_key, rp_id)
                {
                    stato.passkey.push((tid, passkey));
                }
            }
        }

        {
            let mut stmt = tx
                .prepare(
                    "SELECT tacitus_id, device_id, label, device_public_key, epoch, auth_kind, signature, authenticator_data, client_data_json
                     FROM linked_devices",
                )
                .map_err(|_| ErroreArchivio)?;
            let rows = stmt
                .query_map([], |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, String>(2)?,
                        row.get::<_, Vec<u8>>(3)?,
                        row.get::<_, i64>(4)?,
                        row.get::<_, String>(5)?,
                        row.get::<_, Vec<u8>>(6)?,
                        row.get::<_, Option<Vec<u8>>>(7)?,
                        row.get::<_, Option<Vec<u8>>>(8)?,
                    ))
                })
                .map_err(|_| ErroreArchivio)?;
            for row in rows {
                let (
                    tid_raw,
                    did_raw,
                    label,
                    device_public_key,
                    epoch_raw,
                    auth_kind,
                    signature,
                    authenticator_data,
                    client_data_json,
                ) = row.map_err(|_| ErroreArchivio)?;
                if let (Ok(tid), Ok(device_id), Ok(epoch)) = (
                    TacitusId::from_str(&tid_raw),
                    DeviceId::parse(&did_raw),
                    u64::try_from(epoch_raw),
                ) {
                    stato.dispositivi_collegati.push((
                        tid,
                        CertificatoDispositivo {
                            device_id,
                            label,
                            device_public_key,
                            epoch,
                            auth_kind,
                            signature,
                            authenticator_data,
                            client_data_json,
                        },
                    ));
                }
            }
        }

        {
            let mut stmt = tx
                .prepare(
                    "SELECT tacitus_id, target_device_id, epoch, auth_kind, signature, authenticator_data, client_data_json
                     FROM device_revocations",
                )
                .map_err(|_| ErroreArchivio)?;
            let rows = stmt
                .query_map([], |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, i64>(2)?,
                        row.get::<_, String>(3)?,
                        row.get::<_, Vec<u8>>(4)?,
                        row.get::<_, Option<Vec<u8>>>(5)?,
                        row.get::<_, Option<Vec<u8>>>(6)?,
                    ))
                })
                .map_err(|_| ErroreArchivio)?;
            for row in rows {
                let (
                    tid_raw,
                    did_raw,
                    epoch_raw,
                    auth_kind,
                    signature,
                    authenticator_data,
                    client_data_json,
                ) = row.map_err(|_| ErroreArchivio)?;
                if let (Ok(tid), Ok(target_device_id), Ok(epoch)) = (
                    TacitusId::from_str(&tid_raw),
                    DeviceId::parse(&did_raw),
                    u64::try_from(epoch_raw),
                ) {
                    stato.revoche_dispositivi.push((
                        tid,
                        RevocaDispositivo {
                            target_device_id,
                            epoch,
                            auth_kind,
                            signature,
                            authenticator_data,
                            client_data_json,
                        },
                    ));
                }
            }
        }

        {
            let mut stmt = tx
                .prepare(
                    "SELECT tacitus_id, device_id, key_bundle, expires_at
                     FROM pairing_key_bundles
                     WHERE expires_at > ?1",
                )
                .map_err(|_| ErroreArchivio)?;
            let rows = stmt
                .query_map(params![ora], |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, String>(2)?,
                        row.get::<_, i64>(3)?,
                    ))
                })
                .map_err(|_| ErroreArchivio)?;
            for row in rows {
                let (tid_raw, did_raw, key_bundle, expires_at) = row.map_err(|_| ErroreArchivio)?;
                if let (Ok(tacitus_id), Ok(device_id)) =
                    (TacitusId::from_str(&tid_raw), DeviceId::parse(&did_raw))
                {
                    stato.pairing_key_bundles.push(PairingKeyBundlePersistito {
                        tacitus_id,
                        device_id,
                        key_bundle,
                        expires_at,
                    });
                }
            }
        }

        tx.commit().map_err(|_| ErroreArchivio)?;
        stato.gruppi = stanze.into_values().collect();
        Ok((stato, expired_queue))
    }

    fn salva_passkey(
        &self,
        tacitus_id: &TacitusId,
        passkey: &PasskeyIdentita,
        ora: i64,
    ) -> Result<(), ErroreArchivio> {
        let conn = self.lock_conn().map_err(|_| ErroreArchivio)?;
        conn.execute(
            "INSERT INTO identity_passkeys (tacitus_id, credential_id, public_key, rp_id, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5)
             ON CONFLICT(tacitus_id) DO UPDATE SET
                 credential_id = excluded.credential_id,
                 public_key = excluded.public_key,
                 rp_id = excluded.rp_id,
                 updated_at = excluded.updated_at",
            params![
                tacitus_id.as_str(),
                &passkey.credential_id,
                &passkey.public_key,
                &passkey.rp_id,
                ora
            ],
        )
        .map_err(|_| ErroreArchivio)?;
        Ok(())
    }

    fn salva_dispositivo_collegato(
        &self,
        tacitus_id: &TacitusId,
        certificato: &CertificatoDispositivo,
        ora: i64,
    ) -> Result<(), ErroreArchivio> {
        let epoch = i64::try_from(certificato.epoch).map_err(|_| ErroreArchivio)?;
        let conn = self.lock_conn().map_err(|_| ErroreArchivio)?;
        conn.execute(
            "INSERT INTO linked_devices (
                 tacitus_id, device_id, label, device_public_key, epoch, auth_kind,
                 signature, authenticator_data, client_data_json, updated_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
             ON CONFLICT(tacitus_id, device_id) DO UPDATE SET
                 label = excluded.label,
                 device_public_key = excluded.device_public_key,
                 epoch = excluded.epoch,
                 auth_kind = excluded.auth_kind,
                 signature = excluded.signature,
                 authenticator_data = excluded.authenticator_data,
                 client_data_json = excluded.client_data_json,
                 updated_at = excluded.updated_at",
            params![
                tacitus_id.as_str(),
                certificato.device_id.as_str(),
                &certificato.label,
                &certificato.device_public_key,
                epoch,
                &certificato.auth_kind,
                &certificato.signature,
                certificato.authenticator_data.as_deref(),
                certificato.client_data_json.as_deref(),
                ora
            ],
        )
        .map_err(|_| ErroreArchivio)?;
        Ok(())
    }

    fn aggiorna_chiave_pubblica_dispositivo(
        &self,
        tacitus_id: &TacitusId,
        device_id: &DeviceId,
        device_public_key: &[u8],
        ora: i64,
    ) -> Result<(), ErroreArchivio> {
        let conn = self.lock_conn().map_err(|_| ErroreArchivio)?;
        conn.execute(
            "UPDATE linked_devices
             SET device_public_key = ?3, updated_at = ?4
             WHERE tacitus_id = ?1 AND device_id = ?2 AND device_public_key != ?3",
            params![
                tacitus_id.as_str(),
                device_id.as_str(),
                device_public_key,
                ora
            ],
        )
        .map_err(|_| ErroreArchivio)?;
        Ok(())
    }

    fn salva_revoca_dispositivo(
        &self,
        tacitus_id: &TacitusId,
        revoca: &RevocaDispositivo,
        ora: i64,
    ) -> Result<(), ErroreArchivio> {
        let epoch = i64::try_from(revoca.epoch).map_err(|_| ErroreArchivio)?;
        let mut conn = self.lock_conn().map_err(|_| ErroreArchivio)?;
        let tx = conn.transaction().map_err(|_| ErroreArchivio)?;
        tx.execute(
            "DELETE FROM linked_devices WHERE tacitus_id = ?1 AND device_id = ?2",
            params![tacitus_id.as_str(), revoca.target_device_id.as_str()],
        )
        .map_err(|_| ErroreArchivio)?;
        tx.execute(
            "DELETE FROM pairing_key_bundles WHERE tacitus_id = ?1 AND device_id = ?2",
            params![tacitus_id.as_str(), revoca.target_device_id.as_str()],
        )
        .map_err(|_| ErroreArchivio)?;
        tx.execute(
            "INSERT INTO device_revocations (
                 tacitus_id, target_device_id, epoch, auth_kind,
                 signature, authenticator_data, client_data_json, updated_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
             ON CONFLICT(tacitus_id, target_device_id) DO UPDATE SET
                 epoch = excluded.epoch,
                 auth_kind = excluded.auth_kind,
                 signature = excluded.signature,
                 authenticator_data = excluded.authenticator_data,
                 client_data_json = excluded.client_data_json,
                 updated_at = excluded.updated_at",
            params![
                tacitus_id.as_str(),
                revoca.target_device_id.as_str(),
                epoch,
                &revoca.auth_kind,
                &revoca.signature,
                revoca.authenticator_data.as_deref(),
                revoca.client_data_json.as_deref(),
                ora
            ],
        )
        .map_err(|_| ErroreArchivio)?;
        tx.commit().map_err(|_| ErroreArchivio)?;
        Ok(())
    }

    fn salva_pairing_key_bundle(
        &self,
        tacitus_id: &TacitusId,
        device_id: &DeviceId,
        key_bundle: &str,
        expires_at: i64,
    ) -> Result<(), ErroreArchivio> {
        let now = Self::now_unix_secs();
        let conn = self.lock_conn().map_err(|_| ErroreArchivio)?;
        conn.execute(
            "INSERT INTO pairing_key_bundles (tacitus_id, device_id, key_bundle, created_at, expires_at)
             VALUES (?1, ?2, ?3, ?4, ?5)
             ON CONFLICT(tacitus_id, device_id) DO UPDATE SET
                 key_bundle = excluded.key_bundle,
                 created_at = excluded.created_at,
                 expires_at = excluded.expires_at",
            params![
                tacitus_id.as_str(),
                device_id.as_str(),
                key_bundle,
                now,
                expires_at
            ],
        )
        .map_err(|_| ErroreArchivio)?;
        Ok(())
    }

    fn consuma_pairing_key_bundle(
        &self,
        tacitus_id: &TacitusId,
        device_id: &DeviceId,
        ora: i64,
    ) -> Result<Option<String>, ErroreArchivio> {
        let mut conn = self.lock_conn().map_err(|_| ErroreArchivio)?;
        let tx = conn.transaction().map_err(|_| ErroreArchivio)?;
        let row = tx
            .query_row(
                "SELECT key_bundle, expires_at FROM pairing_key_bundles WHERE tacitus_id = ?1 AND device_id = ?2",
                params![tacitus_id.as_str(), device_id.as_str()],
                |row| Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?)),
            )
            .optional()
            .map_err(|_| ErroreArchivio)?;
        tx.execute(
            "DELETE FROM pairing_key_bundles WHERE tacitus_id = ?1 AND device_id = ?2",
            params![tacitus_id.as_str(), device_id.as_str()],
        )
        .map_err(|_| ErroreArchivio)?;
        tx.commit().map_err(|_| ErroreArchivio)?;
        Ok(row.and_then(|(bundle, expires_at)| (expires_at > ora).then_some(bundle)))
    }

    fn salva_meta_identita(
        &self,
        tacitus_id: &TacitusId,
        nickname: &str,
        features: &[String],
        ora: i64,
    ) -> Result<(), ErroreArchivio> {
        let features_json = serde_json::to_string(features).map_err(|_| ErroreArchivio)?;
        let conn = self.lock_conn().map_err(|_| ErroreArchivio)?;
        let mut stmt = conn
            .prepare_cached(
                "INSERT INTO identities_meta (
                     tacitus_id, nickname, identity_nickname, nickname_updated_at, features_json, updated_at
                 )
                 VALUES (?1, ?2, ?2, 0, ?3, ?4)
                 ON CONFLICT(tacitus_id) DO UPDATE SET
                     nickname = CASE
                         WHEN identities_meta.nickname_updated_at > 0 THEN identities_meta.nickname
                         ELSE excluded.nickname
                     END,
                     identity_nickname = COALESCE(identities_meta.identity_nickname, excluded.identity_nickname),
                     features_json = excluded.features_json,
                     updated_at = excluded.updated_at",
            )
            .map_err(|_| ErroreArchivio)?;
        stmt.execute(params![tacitus_id.as_str(), nickname, features_json, ora])
            .map_err(|_| ErroreArchivio)?;
        Ok(())
    }

    fn salva_meta_identita_completa(
        &self,
        tacitus_id: &TacitusId,
        nickname: &str,
        identity_nickname: &str,
        public_key: &[u8],
        features: &[String],
        ora: i64,
    ) -> Result<(), ErroreArchivio> {
        let features_json = serde_json::to_string(features).map_err(|_| ErroreArchivio)?;
        let conn = self.lock_conn().map_err(|_| ErroreArchivio)?;
        let mut stmt = conn
            .prepare_cached(
                "INSERT INTO identities_meta (
                     tacitus_id, nickname, identity_nickname, nickname_updated_at, public_key, features_json, updated_at
                 )
                 VALUES (?1, ?2, ?3, 0, ?4, ?5, ?6)
                 ON CONFLICT(tacitus_id) DO UPDATE SET
                     nickname = CASE
                         WHEN identities_meta.nickname_updated_at > 0 THEN identities_meta.nickname
                         ELSE excluded.nickname
                     END,
                     identity_nickname = COALESCE(identities_meta.identity_nickname, excluded.identity_nickname),
                     public_key = COALESCE(excluded.public_key, identities_meta.public_key),
                     features_json = excluded.features_json,
                     updated_at = excluded.updated_at",
            )
            .map_err(|_| ErroreArchivio)?;
        stmt.execute(params![
            tacitus_id.as_str(),
            nickname,
            identity_nickname,
            public_key,
            features_json,
            ora
        ])
        .map_err(|_| ErroreArchivio)?;
        Ok(())
    }

    fn aggiorna_nickname_identita(
        &self,
        tacitus_id: &TacitusId,
        nickname: &str,
        updated_at: u64,
        ora: i64,
    ) -> Result<(), ErroreArchivio> {
        let updated_at_i64 = i64::try_from(updated_at).map_err(|_| ErroreArchivio)?;
        let mut conn = self.lock_conn().map_err(|_| ErroreArchivio)?;
        let tx = conn.transaction().map_err(|_| ErroreArchivio)?;
        {
            let mut stmt = tx
                .prepare_cached(
                    "UPDATE identities_meta
                     SET nickname = ?2, nickname_updated_at = ?3, updated_at = ?4
                     WHERE tacitus_id = ?1",
                )
                .map_err(|_| ErroreArchivio)?;
            stmt.execute(params![tacitus_id.as_str(), nickname, updated_at_i64, ora])
                .map_err(|_| ErroreArchivio)?;
        }
        {
            let mut stmt = tx
                .prepare_cached("UPDATE contact_requests SET from_nickname = ?2 WHERE from_id = ?1")
                .map_err(|_| ErroreArchivio)?;
            stmt.execute(params![tacitus_id.as_str(), nickname])
                .map_err(|_| ErroreArchivio)?;
        }
        {
            let mut stmt = tx
                .prepare_cached(
                    "UPDATE group_members SET nickname = ?2, updated_at = ?3 WHERE tacitus_id = ?1",
                )
                .map_err(|_| ErroreArchivio)?;
            stmt.execute(params![tacitus_id.as_str(), nickname, ora])
                .map_err(|_| ErroreArchivio)?;
        }
        {
            let mut stmt = tx
                .prepare_cached(
                    "UPDATE group_invites
                     SET creator_identity_nickname = COALESCE(creator_identity_nickname, creator_nickname),
                         creator_nickname = ?2
                     WHERE creator_id = ?1",
                )
                .map_err(|_| ErroreArchivio)?;
            stmt.execute(params![tacitus_id.as_str(), nickname])
                .map_err(|_| ErroreArchivio)?;
        }
        tx.commit().map_err(|_| ErroreArchivio)?;
        Ok(())
    }

    fn leggi_meta_identita(
        &self,
        tacitus_id: &TacitusId,
    ) -> Result<Option<MetaIdentita>, ErroreArchivio> {
        let conn = self.lock_conn().map_err(|_| ErroreArchivio)?;
        let mut stmt = conn
            .prepare_cached(
                "SELECT nickname, COALESCE(identity_nickname, nickname), nickname_updated_at, public_key, features_json
                 FROM identities_meta
                 WHERE tacitus_id = ?1",
            )
            .map_err(|_| ErroreArchivio)?;
        let row = stmt
            .query_row(params![tacitus_id.as_str()], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, i64>(2)?,
                    row.get::<_, Option<Vec<u8>>>(3)?,
                    row.get::<_, String>(4)?,
                ))
            })
            .optional()
            .map_err(|_| ErroreArchivio)?;
        let Some((nickname, identity_nickname, updated_at_raw, public_key, features_json)) = row
        else {
            return Ok(None);
        };
        let features: Vec<String> =
            serde_json::from_str(&features_json).map_err(|_| ErroreArchivio)?;
        let nickname_updated_at = u64::try_from(updated_at_raw.max(0)).unwrap_or(0);
        Ok(Some(MetaIdentita {
            tacitus_id: tacitus_id.clone(),
            nickname,
            identity_nickname,
            nickname_updated_at,
            public_key,
            features,
        }))
    }

    fn sostituisci_blocchi(
        &self,
        da: &TacitusId,
        blocchi: &[Blocco],
    ) -> Result<(), ErroreArchivio> {
        let mut conn = self.lock_conn().map_err(|_| ErroreArchivio)?;
        let tx = conn.transaction().map_err(|_| ErroreArchivio)?;
        tx.execute(
            "DELETE FROM blocks WHERE from_id = ?1",
            params![da.as_str()],
        )
        .map_err(|_| ErroreArchivio)?;
        {
            let mut stmt = tx
                .prepare("INSERT OR IGNORE INTO blocks (from_id, to_id) VALUES (?1, ?2)")
                .map_err(|_| ErroreArchivio)?;
            for blocco in blocchi {
                stmt.execute(params![blocco.da.as_str(), blocco.verso.as_str()])
                    .map_err(|_| ErroreArchivio)?;
            }
        }
        tx.commit().map_err(|_| ErroreArchivio)?;
        Ok(())
    }

    fn unisci_blocchi(&self, da: &TacitusId, blocchi: &[Blocco]) -> Result<(), ErroreArchivio> {
        let mut conn = self.lock_conn().map_err(|_| ErroreArchivio)?;
        let tx = conn.transaction().map_err(|_| ErroreArchivio)?;
        {
            let mut stmt = tx
                .prepare(
                    "INSERT OR IGNORE INTO blocks (from_id, to_id)
                     SELECT ?1, ?2
                     WHERE NOT EXISTS (
                         SELECT 1 FROM block_tombstones
                         WHERE blocker_id = ?1 AND blocked_id = ?2
                     )",
                )
                .map_err(|_| ErroreArchivio)?;
            for blocco in blocchi {
                if &blocco.da == da {
                    stmt.execute(params![blocco.da.as_str(), blocco.verso.as_str()])
                        .map_err(|_| ErroreArchivio)?;
                }
            }
        }
        tx.commit().map_err(|_| ErroreArchivio)?;
        Ok(())
    }

    fn unisci_blocchi_attivi(
        &self,
        da: &TacitusId,
        blocchi: &[Blocco],
        ora: i64,
    ) -> Result<(), ErroreArchivio> {
        let cutoff = ora
            .checked_sub(BLOCK_TOMBSTONE_TTL_SECS)
            .unwrap_or(i64::MIN);
        let mut conn = self.lock_conn().map_err(|_| ErroreArchivio)?;
        let tx = conn.transaction().map_err(|_| ErroreArchivio)?;
        tx.execute(
            "DELETE FROM block_tombstones WHERE blocker_id = ?1 AND unblocked_at <= ?2",
            params![da.as_str(), cutoff],
        )
        .map_err(|_| ErroreArchivio)?;
        {
            let mut stmt = tx
                .prepare(
                    "INSERT OR IGNORE INTO blocks (from_id, to_id)
                     SELECT ?1, ?2
                     WHERE NOT EXISTS (
                         SELECT 1 FROM block_tombstones
                         WHERE blocker_id = ?1 AND blocked_id = ?2
                     )",
                )
                .map_err(|_| ErroreArchivio)?;
            for blocco in blocchi {
                if &blocco.da == da {
                    stmt.execute(params![blocco.da.as_str(), blocco.verso.as_str()])
                        .map_err(|_| ErroreArchivio)?;
                }
            }
        }
        tx.commit().map_err(|_| ErroreArchivio)?;
        Ok(())
    }

    fn aggiungi_blocco(&self, blocco: &Blocco) -> Result<(), ErroreArchivio> {
        let mut conn = self.lock_conn().map_err(|_| ErroreArchivio)?;
        let tx = conn.transaction().map_err(|_| ErroreArchivio)?;
        {
            let mut stmt = tx
                .prepare_cached("INSERT OR IGNORE INTO blocks (from_id, to_id) VALUES (?1, ?2)")
                .map_err(|_| ErroreArchivio)?;
            stmt.execute(params![blocco.da.as_str(), blocco.verso.as_str()])
                .map_err(|_| ErroreArchivio)?;
        }
        {
            let mut stmt = tx
                .prepare_cached(
                    "DELETE FROM block_tombstones WHERE blocker_id = ?1 AND blocked_id = ?2",
                )
                .map_err(|_| ErroreArchivio)?;
            stmt.execute(params![blocco.da.as_str(), blocco.verso.as_str()])
                .map_err(|_| ErroreArchivio)?;
        }
        tx.commit().map_err(|_| ErroreArchivio)?;
        Ok(())
    }

    fn rimuovi_blocco(&self, blocco: &Blocco) -> Result<(), ErroreArchivio> {
        self.rimuovi_blocco_con_tombstone(blocco, Self::now_unix_secs())
    }

    fn rimuovi_blocco_con_tombstone(
        &self,
        blocco: &Blocco,
        ora: i64,
    ) -> Result<(), ErroreArchivio> {
        let mut conn = self.lock_conn().map_err(|_| ErroreArchivio)?;
        let tx = conn.transaction().map_err(|_| ErroreArchivio)?;
        {
            let mut stmt = tx
                .prepare_cached("DELETE FROM blocks WHERE from_id = ?1 AND to_id = ?2")
                .map_err(|_| ErroreArchivio)?;
            stmt.execute(params![blocco.da.as_str(), blocco.verso.as_str()])
                .map_err(|_| ErroreArchivio)?;
        }
        {
            let mut stmt = tx
                .prepare_cached(
                    "INSERT INTO block_tombstones (blocker_id, blocked_id, unblocked_at)
                     VALUES (?1, ?2, ?3)
                     ON CONFLICT(blocker_id, blocked_id) DO UPDATE SET unblocked_at = excluded.unblocked_at",
                )
                .map_err(|_| ErroreArchivio)?;
            stmt.execute(params![blocco.da.as_str(), blocco.verso.as_str(), ora])
                .map_err(|_| ErroreArchivio)?;
        }
        tx.commit().map_err(|_| ErroreArchivio)?;
        Ok(())
    }

    fn salva_relazione(
        &self,
        prima: &TacitusId,
        seconda: &TacitusId,
        offline_capable: bool,
        ora: i64,
    ) -> Result<(), ErroreArchivio> {
        let (id_a, id_b) = canonical_pair(prima, seconda);
        let conn = self.lock_conn().map_err(|_| ErroreArchivio)?;
        let mut stmt = conn
            .prepare_cached(
                "INSERT INTO verified_relationships (id_a, id_b, offline_capable, updated_at)
                 VALUES (?1, ?2, ?3, ?4)
                 ON CONFLICT(id_a, id_b) DO UPDATE SET
                     offline_capable = excluded.offline_capable,
                     updated_at = excluded.updated_at",
            )
            .map_err(|_| ErroreArchivio)?;
        stmt.execute(params![id_a, id_b, i64::from(offline_capable), ora])
            .map_err(|_| ErroreArchivio)?;
        Ok(())
    }

    fn declassa_relazioni_offline(
        &self,
        identita: &TacitusId,
        ora: i64,
    ) -> Result<(), ErroreArchivio> {
        let conn = self.lock_conn().map_err(|_| ErroreArchivio)?;
        let mut stmt = conn
            .prepare_cached(
                "UPDATE verified_relationships
                 SET offline_capable = 0, updated_at = ?2
                 WHERE id_a = ?1 OR id_b = ?1",
            )
            .map_err(|_| ErroreArchivio)?;
        stmt.execute(params![identita.as_str(), ora])
            .map_err(|_| ErroreArchivio)?;
        Ok(())
    }

    fn rimuovi_relazione(
        &self,
        prima: &TacitusId,
        seconda: &TacitusId,
    ) -> Result<(), ErroreArchivio> {
        let (id_a, id_b) = canonical_pair(prima, seconda);
        let conn = self.lock_conn().map_err(|_| ErroreArchivio)?;
        let mut stmt = conn
            .prepare_cached("DELETE FROM verified_relationships WHERE id_a = ?1 AND id_b = ?2")
            .map_err(|_| ErroreArchivio)?;
        stmt.execute(params![id_a, id_b])
            .map_err(|_| ErroreArchivio)?;
        Ok(())
    }

    fn salva_richiesta_contatto(
        &self,
        mittente: &TacitusId,
        destinatario: &TacitusId,
        mittente_nickname: &str,
        ora: i64,
    ) -> Result<(), ErroreArchivio> {
        let expires_at = ora.saturating_add(CONTACT_REQUEST_TTL_SECS);
        let conn = self.lock_conn().map_err(|_| ErroreArchivio)?;
        let mut stmt = conn
            .prepare_cached(
                "INSERT INTO contact_requests (from_id, to_id, from_nickname, created_at, expires_at)
                 VALUES (?1, ?2, ?3, ?4, ?5)
                 ON CONFLICT(from_id, to_id) DO UPDATE SET
                     from_nickname = excluded.from_nickname,
                     expires_at = excluded.expires_at",
            )
            .map_err(|_| ErroreArchivio)?;
        stmt.execute(params![
            mittente.as_str(),
            destinatario.as_str(),
            mittente_nickname,
            ora,
            expires_at
        ])
        .map_err(|_| ErroreArchivio)?;
        Ok(())
    }

    fn rimuovi_richiesta_contatto(
        &self,
        mittente: &TacitusId,
        destinatario: &TacitusId,
    ) -> Result<(), ErroreArchivio> {
        let conn = self.lock_conn().map_err(|_| ErroreArchivio)?;
        let mut stmt = conn
            .prepare_cached("DELETE FROM contact_requests WHERE from_id = ?1 AND to_id = ?2")
            .map_err(|_| ErroreArchivio)?;
        stmt.execute(params![mittente.as_str(), destinatario.as_str()])
            .map_err(|_| ErroreArchivio)?;
        Ok(())
    }

    fn rimuovi_richieste_contatto_per_coppia(
        &self,
        prima: &TacitusId,
        seconda: &TacitusId,
    ) -> Result<(), ErroreArchivio> {
        let conn = self.lock_conn().map_err(|_| ErroreArchivio)?;
        let mut stmt = conn
            .prepare_cached(
                "DELETE FROM contact_requests
                 WHERE (from_id = ?1 AND to_id = ?2) OR (from_id = ?2 AND to_id = ?1)",
            )
            .map_err(|_| ErroreArchivio)?;
        stmt.execute(params![prima.as_str(), seconda.as_str()])
            .map_err(|_| ErroreArchivio)?;
        Ok(())
    }

    fn salva_stanza_gruppo(
        &self,
        group_id: &GroupId,
        nome: &NomeGruppo,
        creatore_id: &TacitusId,
        ora: i64,
    ) -> Result<(), ErroreArchivio> {
        self.salva_stanza_gruppo_completa(group_id, nome, creatore_id, None, ora)
    }

    fn salva_stanza_gruppo_completa(
        &self,
        group_id: &GroupId,
        nome: &NomeGruppo,
        creatore_id: &TacitusId,
        creatore_identity_nickname: Option<&str>,
        ora: i64,
    ) -> Result<(), ErroreArchivio> {
        let conn = self.lock_conn().map_err(|_| ErroreArchivio)?;
        let mut stmt = conn
            .prepare_cached(
                "INSERT INTO group_rooms (
                     group_id, group_name, creator_id, creator_identity_nickname, created_at, updated_at
                 )
                 VALUES (?1, ?2, ?3, ?4, ?5, ?5)
                 ON CONFLICT(group_id) DO UPDATE SET
                     group_name = excluded.group_name,
                     creator_identity_nickname = COALESCE(
                         group_rooms.creator_identity_nickname,
                         excluded.creator_identity_nickname
                     ),
                     updated_at = excluded.updated_at",
            )
            .map_err(|_| ErroreArchivio)?;
        stmt.execute(params![
            group_id.as_str(),
            nome.as_str(),
            creatore_id.as_str(),
            creatore_identity_nickname,
            ora
        ])
        .map_err(|_| ErroreArchivio)?;
        Ok(())
    }

    fn salva_membro_gruppo(
        &self,
        group_id: &GroupId,
        membro: &MembroGruppoPersistito,
        ora: i64,
    ) -> Result<(), ErroreArchivio> {
        let epoca = i64::try_from(membro.epoca).map_err(|_| ErroreArchivio)?;
        let conn = self.lock_conn().map_err(|_| ErroreArchivio)?;
        let mut stmt = conn
            .prepare_cached(
                "INSERT INTO group_members (group_id, tacitus_id, nickname, member_epoch, member_signature, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)
                 ON CONFLICT(group_id, tacitus_id) DO UPDATE SET
                     nickname = excluded.nickname,
                     member_epoch = MAX(group_members.member_epoch, excluded.member_epoch),
                     member_signature = CASE
                         WHEN excluded.member_epoch >= group_members.member_epoch THEN excluded.member_signature
                         ELSE group_members.member_signature
                     END,
                     updated_at = excluded.updated_at",
            )
            .map_err(|_| ErroreArchivio)?;
        stmt.execute(params![
            group_id.as_str(),
            membro.tacitus_id.as_str(),
            membro.nickname,
            epoca,
            membro.firma,
            ora
        ])
        .map_err(|_| ErroreArchivio)?;
        Ok(())
    }

    fn rimuovi_membro_gruppo(
        &self,
        group_id: &GroupId,
        tacitus_id: &TacitusId,
    ) -> Result<(), ErroreArchivio> {
        let conn = self.lock_conn().map_err(|_| ErroreArchivio)?;
        let mut stmt = conn
            .prepare_cached("DELETE FROM group_members WHERE group_id = ?1 AND tacitus_id = ?2")
            .map_err(|_| ErroreArchivio)?;
        stmt.execute(params![group_id.as_str(), tacitus_id.as_str()])
            .map_err(|_| ErroreArchivio)?;
        Ok(())
    }

    fn salva_invito_gruppo(
        &self,
        invito: &InvitoGruppoPersistito,
        ora: i64,
    ) -> Result<(), ErroreArchivio> {
        let epoca = i64::try_from(invito.epoca).map_err(|_| ErroreArchivio)?;
        let expires_at = ora.saturating_add(GROUP_INVITE_TTL_SECS);
        let conn = self.lock_conn().map_err(|_| ErroreArchivio)?;
        let mut stmt = conn
            .prepare_cached(
                "INSERT INTO group_invites (
                     group_id, target_id, group_name, creator_id, creator_nickname,
                     creator_identity_nickname, creator_public_key, member_epoch, member_signature,
                     created_at, expires_at
                 )
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
                 ON CONFLICT(group_id, target_id) DO UPDATE SET
                     group_name = excluded.group_name,
                     creator_nickname = excluded.creator_nickname,
                     creator_identity_nickname = excluded.creator_identity_nickname,
                     creator_public_key = excluded.creator_public_key,
                     member_epoch = excluded.member_epoch,
                     member_signature = excluded.member_signature,
                     created_at = excluded.created_at,
                     expires_at = excluded.expires_at",
            )
            .map_err(|_| ErroreArchivio)?;
        stmt.execute(params![
            invito.group_id.as_str(),
            invito.destinatario.as_str(),
            invito.nome.as_str(),
            invito.creatore_id.as_str(),
            invito.creatore_nickname,
            invito.creatore_identity_nickname,
            invito.creatore_chiave_pubblica,
            epoca,
            invito.firma,
            ora,
            expires_at
        ])
        .map_err(|_| ErroreArchivio)?;
        Ok(())
    }

    fn rimuovi_invito_gruppo(
        &self,
        group_id: &GroupId,
        destinatario: &TacitusId,
    ) -> Result<(), ErroreArchivio> {
        let conn = self.lock_conn().map_err(|_| ErroreArchivio)?;
        let mut stmt = conn
            .prepare_cached("DELETE FROM group_invites WHERE group_id = ?1 AND target_id = ?2")
            .map_err(|_| ErroreArchivio)?;
        stmt.execute(params![group_id.as_str(), destinatario.as_str()])
            .map_err(|_| ErroreArchivio)?;
        Ok(())
    }

    fn salva_revoca_gruppo(
        &self,
        group_id: &GroupId,
        revoca: &RevocaGruppo,
        ora: i64,
    ) -> Result<(), ErroreArchivio> {
        let epoca = i64::try_from(revoca.epoca).map_err(|_| ErroreArchivio)?;
        let conn = self.lock_conn().map_err(|_| ErroreArchivio)?;
        let mut stmt = conn
            .prepare_cached(
                "INSERT INTO group_revocations (group_id, target_id, epoch, revocation_signature, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5)
                 ON CONFLICT(group_id, target_id) DO UPDATE SET
                     epoch = excluded.epoch,
                     revocation_signature = excluded.revocation_signature,
                     updated_at = excluded.updated_at
                 WHERE excluded.epoch > group_revocations.epoch",
            )
            .map_err(|_| ErroreArchivio)?;
        stmt.execute(params![
            group_id.as_str(),
            revoca.destinatario.as_str(),
            epoca,
            revoca.firma,
            ora
        ])
        .map_err(|_| ErroreArchivio)?;
        Ok(())
    }

    fn rimuovi_stanza_gruppo(&self, group_id: &GroupId) -> Result<(), ErroreArchivio> {
        let conn = self.lock_conn().map_err(|_| ErroreArchivio)?;
        let mut stmt = conn
            .prepare_cached("DELETE FROM group_rooms WHERE group_id = ?1")
            .map_err(|_| ErroreArchivio)?;
        stmt.execute(params![group_id.as_str()])
            .map_err(|_| ErroreArchivio)?;
        Ok(())
    }

    fn salva_scioglimento_gruppo(
        &self,
        group_id: &GroupId,
        creatore_id: &TacitusId,
        firma: &[u8],
        ora: i64,
    ) -> Result<(), ErroreArchivio> {
        let conn = self.lock_conn().map_err(|_| ErroreArchivio)?;
        conn.execute(
            "INSERT OR IGNORE INTO group_dissolutions (group_id, creator_id, dissolution_signature, created_at)
             VALUES (?1, ?2, ?3, ?4)",
            params![group_id.as_str(), creatore_id.as_str(), firma, ora],
        )
        .map_err(|_| ErroreArchivio)?;
        Ok(())
    }

    fn rimuovi_scioglimento_gruppo(
        &self,
        group_id: &GroupId,
        creatore_id: &TacitusId,
    ) -> Result<(), ErroreArchivio> {
        let conn = self.lock_conn().map_err(|_| ErroreArchivio)?;
        conn.execute(
            "DELETE FROM group_dissolutions WHERE group_id = ?1 AND creator_id = ?2",
            params![group_id.as_str(), creatore_id.as_str()],
        )
        .map_err(|_| ErroreArchivio)?;
        Ok(())
    }

    fn accoda_offline(
        &self,
        destinatario: &TacitusId,
        evento: &EventoSessione,
        ora: i64,
    ) -> Result<EsitoAccodamentoOffline, ErroreArchivio> {
        self.accoda_offline_dispositivo(destinatario, None, evento, ora)
    }

    fn accoda_offline_dispositivo(
        &self,
        destinatario: &TacitusId,
        target_device_id: Option<&DeviceId>,
        evento: &EventoSessione,
        ora: i64,
    ) -> Result<EsitoAccodamentoOffline, ErroreArchivio> {
        let (kind, wire) = OfflinePayloadWire::from_evento(evento).ok_or(ErroreArchivio)?;
        let sender_id = wire.sender_id();
        let group_id = wire.group_id();
        let payload_json = serde_json::to_string(&wire).map_err(|_| ErroreArchivio)?;
        match self.enqueue_offline_for_device_with_meta(
            destinatario,
            target_device_id,
            kind,
            &payload_json,
            sender_id,
            group_id,
            ora,
        ) {
            Ok((id, scaduti_rimossi)) => Ok(EsitoAccodamentoOffline::Accodato {
                id,
                scaduti_rimossi,
            }),
            Err(ErroreStorage::QueueFull { expired_cleaned }) => {
                Ok(EsitoAccodamentoOffline::CodaPiena {
                    scaduti_rimossi: expired_cleaned,
                })
            }
            Err(ErroreStorage::PayloadTooLarge) => Ok(EsitoAccodamentoOffline::PayloadTroppoGrande),
            Err(
                ErroreStorage::Sqlite(_)
                | ErroreStorage::Io(_)
                | ErroreStorage::InvalidData
                | ErroreStorage::LockAvvelenato,
            ) => Err(ErroreArchivio),
        }
    }

    fn accoda_eventi_offline_batch(
        &self,
        destinatari: &[(TacitusId, Option<DeviceId>)],
        evento: &EventoSessione,
        ora: i64,
    ) -> Result<Vec<EsitoAccodamentoOffline>, ErroreArchivio> {
        if destinatari.is_empty() {
            return Ok(Vec::new());
        }
        let (kind, wire) = OfflinePayloadWire::from_evento(evento).ok_or(ErroreArchivio)?;
        let sender_id = wire.sender_id();
        let group_id = wire.group_id();
        let payload_json = serde_json::to_string(&wire).map_err(|_| ErroreArchivio)?;
        if payload_json.len() > MAX_OFFLINE_PAYLOAD_BYTES {
            return Ok(vec![
                EsitoAccodamentoOffline::PayloadTroppoGrande;
                destinatari.len()
            ]);
        }
        let mut conn = self.lock_conn().map_err(|_| ErroreArchivio)?;
        let tx = conn.transaction().map_err(|_| ErroreArchivio)?;
        let mut esiti = Vec::with_capacity(destinatari.len());
        let mut total_added = 0_usize;
        let mut total_removed = 0_usize;
        for (destinatario, target_device_id) in destinatari {
            match enqueue_offline_with_meta_tx(
                &tx,
                destinatario,
                target_device_id.as_ref(),
                kind,
                &payload_json,
                sender_id,
                group_id,
                ora,
            ) {
                Ok((id, scaduti_rimossi)) => {
                    total_added += 1;
                    total_removed += scaduti_rimossi;
                    esiti.push(EsitoAccodamentoOffline::Accodato {
                        id,
                        scaduti_rimossi,
                    });
                }
                Err(ErroreStorage::QueueFull { expired_cleaned }) => {
                    total_removed += expired_cleaned;
                    esiti.push(EsitoAccodamentoOffline::CodaPiena {
                        scaduti_rimossi: expired_cleaned,
                    });
                }
                Err(ErroreStorage::PayloadTooLarge) => {
                    esiti.push(EsitoAccodamentoOffline::PayloadTroppoGrande);
                }
                Err(
                    ErroreStorage::Sqlite(_)
                    | ErroreStorage::Io(_)
                    | ErroreStorage::InvalidData
                    | ErroreStorage::LockAvvelenato,
                ) => return Err(ErroreArchivio),
            }
        }
        tx.commit().map_err(|_| ErroreArchivio)?;
        self.update_queue_depth(&conn, total_added, total_removed);
        Ok(esiti)
    }

    fn drena_coda_offline(
        &self,
        destinatario: &TacitusId,
        ora: i64,
    ) -> Result<(Vec<VoceCodaOffline>, usize), ErroreArchivio> {
        drena_filtrato(self, destinatario, None, None, ora)
    }

    fn drena_coda_offline_dispositivo(
        &self,
        destinatario: &TacitusId,
        device_id: Option<&DeviceId>,
        ora: i64,
    ) -> Result<(Vec<VoceCodaOffline>, usize), ErroreArchivio> {
        drena_filtrato(self, destinatario, device_id, None, ora)
    }

    fn drena_coda_gruppo(
        &self,
        destinatario: &TacitusId,
        group_id: &GroupId,
        ora: i64,
    ) -> Result<(Vec<VoceCodaOffline>, usize), ErroreArchivio> {
        drena_filtrato(self, destinatario, None, Some(group_id.as_str()), ora)
    }

    fn drena_coda_gruppo_dispositivo(
        &self,
        destinatario: &TacitusId,
        device_id: Option<&DeviceId>,
        group_id: &GroupId,
        ora: i64,
    ) -> Result<(Vec<VoceCodaOffline>, usize), ErroreArchivio> {
        drena_filtrato(self, destinatario, device_id, Some(group_id.as_str()), ora)
    }

    fn conferma_consegne_coda(&self, ids: &[i64]) -> Result<usize, ErroreArchivio> {
        self.delete_offline_items_batch(ids)
            .map(|(deleted, _)| deleted)
            .map_err(|_| ErroreArchivio)
    }

    fn rimuovi_coda_per_blocco(
        &self,
        prima: &TacitusId,
        seconda: &TacitusId,
    ) -> Result<usize, ErroreArchivio> {
        let mut conn = self.lock_conn().map_err(|_| ErroreArchivio)?;
        let tx = conn.transaction().map_err(|_| ErroreArchivio)?;
        let mut rimossi = 0_usize;
        {
            let mut del_stmt = tx
                .prepare_cached(
                    "DELETE FROM offline_queue WHERE recipient_id = ?1 AND sender_id = ?2",
                )
                .map_err(|_| ErroreArchivio)?;
            rimossi += del_stmt
                .execute(params![prima.as_str(), seconda.as_str()])
                .map_err(|_| ErroreArchivio)?;
            rimossi += del_stmt
                .execute(params![seconda.as_str(), prima.as_str()])
                .map_err(|_| ErroreArchivio)?;
        }
        // Fallback only for legacy rows whose sender_id column is NULL.
        let mut legacy_ids = Vec::new();
        {
            let mut null_stmt = tx
                .prepare_cached(
                    "SELECT id, payload_json
                     FROM offline_queue
                     WHERE recipient_id = ?1 AND sender_id IS NULL",
                )
                .map_err(|_| ErroreArchivio)?;
            for (recipient, expected_sender) in [
                (prima.as_str(), seconda.as_str()),
                (seconda.as_str(), prima.as_str()),
            ] {
                let rows = null_stmt
                    .query_map(params![recipient], |row| {
                        Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?))
                    })
                    .map_err(|_| ErroreArchivio)?;
                for row in rows {
                    let (id, payload_json) = row.map_err(|_| ErroreArchivio)?;
                    if let Ok(wire) = serde_json::from_str::<OfflinePayloadWire>(&payload_json)
                        && wire.sender_id() == Some(expected_sender)
                    {
                        legacy_ids.push(id);
                    }
                }
            }
        }
        if !legacy_ids.is_empty() {
            let mut del_id = tx
                .prepare_cached("DELETE FROM offline_queue WHERE id = ?1")
                .map_err(|_| ErroreArchivio)?;
            for id in legacy_ids {
                rimossi += del_id.execute(params![id]).map_err(|_| ErroreArchivio)?;
            }
        }
        tx.commit().map_err(|_| ErroreArchivio)?;
        self.update_queue_depth(&conn, 0, rimossi);
        Ok(rimossi)
    }

    fn rimuovi_coda_destinatario(&self, destinatario: &TacitusId) -> Result<usize, ErroreArchivio> {
        let conn = self.lock_conn().map_err(|_| ErroreArchivio)?;
        let mut stmt = conn
            .prepare_cached("DELETE FROM offline_queue WHERE recipient_id = ?1")
            .map_err(|_| ErroreArchivio)?;
        let rimossi = stmt
            .execute(params![destinatario.as_str()])
            .map_err(|_| ErroreArchivio)?;
        self.update_queue_depth(&conn, 0, rimossi);
        Ok(rimossi)
    }

    fn rimuovi_invito_accodato(
        &self,
        destinatario: &TacitusId,
        group_id: &GroupId,
    ) -> Result<usize, ErroreArchivio> {
        let mut conn = self.lock_conn().map_err(|_| ErroreArchivio)?;
        let tx = conn.transaction().map_err(|_| ErroreArchivio)?;
        let rimossi = {
            let mut stmt = tx
                .prepare_cached(
                    "DELETE FROM offline_queue
                     WHERE recipient_id = ?1
                       AND group_id = ?2
                       AND kind = 'control'
                       AND CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.type') END = 'group.invite.received'",
                )
                .map_err(|_| ErroreArchivio)?;
            stmt.execute(params![destinatario.as_str(), group_id.as_str()])
                .map_err(|_| ErroreArchivio)?
        };
        tx.commit().map_err(|_| ErroreArchivio)?;
        self.update_queue_depth(&conn, 0, rimossi);
        Ok(rimossi)
    }

    fn pulisci_scadenze(
        &self,
        ora: i64,
    ) -> Result<(usize, Vec<(GroupId, TacitusId)>), ErroreArchivio> {
        self.purge_expired_detailed(ora).map_err(|_| ErroreArchivio)
    }

    fn conteggio_coda_offline(&self) -> Result<usize, ErroreArchivio> {
        Ok(self.cached_offline_queue_depth())
    }
}

fn drena_filtrato(
    store: &SqliteStore,
    destinatario: &TacitusId,
    solo_dispositivo: Option<&DeviceId>,
    solo_gruppo: Option<&str>,
    ora: i64,
) -> Result<(Vec<VoceCodaOffline>, usize), ErroreArchivio> {
    let mut conn = store.lock_conn().map_err(|_| ErroreArchivio)?;
    let tx = conn.transaction().map_err(|_| ErroreArchivio)?;
    let scaduti = {
        let mut stmt = tx
            .prepare_cached(
                "DELETE FROM offline_queue WHERE recipient_id = ?1 AND expires_at <= ?2",
            )
            .map_err(|_| ErroreArchivio)?;
        stmt.execute(params![destinatario.as_str(), ora])
            .map_err(|_| ErroreArchivio)?
    };
    let mut voci = Vec::new();
    let mut corrotti = Vec::new();
    let raw_rows: Vec<(i64, String)> = match (solo_dispositivo, solo_gruppo) {
        (None, None) => {
            let mut stmt = tx
                .prepare_cached(
                    "SELECT id, payload_json
                     FROM offline_queue
                     WHERE recipient_id = ?1
                     ORDER BY id ASC",
                )
                .map_err(|_| ErroreArchivio)?;
            let rows = stmt
                .query_map(params![destinatario.as_str()], |row| {
                    Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?))
                })
                .map_err(|_| ErroreArchivio)?;
            rows.collect::<Result<Vec<_>, _>>()
                .map_err(|_| ErroreArchivio)?
        }
        (Some(dev), None) => {
            let mut stmt = tx
                .prepare_cached(
                    "SELECT id, payload_json
                     FROM offline_queue
                     WHERE recipient_id = ?1
                       AND (target_device_id IS NULL OR target_device_id = ?2)
                     ORDER BY id ASC",
                )
                .map_err(|_| ErroreArchivio)?;
            let rows = stmt
                .query_map(params![destinatario.as_str(), dev.as_str()], |row| {
                    Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?))
                })
                .map_err(|_| ErroreArchivio)?;
            rows.collect::<Result<Vec<_>, _>>()
                .map_err(|_| ErroreArchivio)?
        }
        (None, Some(gid)) => {
            let mut stmt = tx
                .prepare_cached(
                    "SELECT id, payload_json
                     FROM offline_queue
                     WHERE recipient_id = ?1 AND group_id = ?2
                     ORDER BY id ASC",
                )
                .map_err(|_| ErroreArchivio)?;
            let rows = stmt
                .query_map(params![destinatario.as_str(), gid], |row| {
                    Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?))
                })
                .map_err(|_| ErroreArchivio)?;
            rows.collect::<Result<Vec<_>, _>>()
                .map_err(|_| ErroreArchivio)?
        }
        (Some(dev), Some(gid)) => {
            let mut stmt = tx
                .prepare_cached(
                    "SELECT id, payload_json
                     FROM offline_queue
                     WHERE recipient_id = ?1
                       AND group_id = ?2
                       AND (target_device_id IS NULL OR target_device_id = ?3)
                     ORDER BY id ASC",
                )
                .map_err(|_| ErroreArchivio)?;
            let rows = stmt
                .query_map(params![destinatario.as_str(), gid, dev.as_str()], |row| {
                    Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?))
                })
                .map_err(|_| ErroreArchivio)?;
            rows.collect::<Result<Vec<_>, _>>()
                .map_err(|_| ErroreArchivio)?
        }
    };
    for (id, payload_json) in raw_rows {
        match serde_json::from_str::<OfflinePayloadWire>(&payload_json) {
            Ok(wire) => {
                if let Some(evento) = wire.into_evento() {
                    voci.push(VoceCodaOffline { id, evento });
                } else {
                    corrotti.push(id);
                }
            }
            Err(_) => corrotti.push(id),
        }
    }
    let mut rimossi_corrotti = 0;
    if !corrotti.is_empty() {
        let mut del_stmt = tx
            .prepare_cached("DELETE FROM offline_queue WHERE id = ?1")
            .map_err(|_| ErroreArchivio)?;
        for id in corrotti {
            rimossi_corrotti += del_stmt.execute(params![id]).map_err(|_| ErroreArchivio)?;
        }
    }
    tx.commit().map_err(|_| ErroreArchivio)?;
    store.update_queue_depth(&conn, 0, scaduti + rimossi_corrotti);
    Ok((voci, scaduti))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lazy_expiry_on_full_queue_returns_expired_cleaned_and_updates_cached_depth() {
        // Given: 200 live rows + 2 expired rows in offline_queue
        let store = SqliteStore::open(None).unwrap();
        let recipient = TacitusId::from_bytes([0x11; 16]);
        let now = 2_000_000_i64;
        for i in 0..MAX_OFFLINE_MESSAGES_PER_RECIPIENT {
            store
                .enqueue_offline_raw(&recipient, QueueKind::Message, &format!("msg-{i}"), now)
                .unwrap();
        }
        {
            let conn = store.lock_conn().unwrap();
            for j in 0..2 {
                conn.execute(
                    "INSERT INTO offline_queue (recipient_id, kind, payload_json, created_at, expires_at)
                     VALUES (?1, 'message', ?2, 100, 200)",
                    params![recipient.as_str(), format!("expired-{j}")],
                )
                .unwrap();
            }
            store.update_queue_depth(&conn, 2, 0);
        }
        assert_eq!(store.count_offline_queue().unwrap(), 202);
        assert_eq!(store.cached_offline_queue_depth(), 202);

        // When: enqueueing 1 more at `now` hits the 200-message cap after purging the 2 expired rows
        let res = store.enqueue_offline_raw(&recipient, QueueKind::Message, "overflow", now);

        // Then: QueueFull carries exact `expired_cleaned == 2` and cached depth matches SQLite (`200`)
        assert_eq!(res, Err(ErroreStorage::QueueFull { expired_cleaned: 2 }));
        assert_eq!(store.count_offline_queue().unwrap(), 200);
        assert_eq!(store.cached_offline_queue_depth(), 200);
    }

    #[test]
    fn carica_stato_prunes_legacy_groups_and_expired_invite_only_rooms_from_sqlite() {
        // Given: legacy group + expired invite-only room stored directly
        let store = SqliteStore::open(None).unwrap();
        let legacy_alice = TacitusId::from_bytes([0x01; 16]);
        let modern_bob = TacitusId::from_bytes([0x02; 16]);
        let now = 1_000_000_i64;
        store
            .salva_meta_identita(&legacy_alice, "alice", &["groups".to_owned()], now)
            .unwrap();
        store
            .salva_meta_identita(
                &modern_bob,
                "bob",
                &["groups".to_owned(), "offline_delivery".to_owned()],
                now,
            )
            .unwrap();

        let gid_legacy = GroupId::from_bytes([0xA1; 16]);
        let nome = NomeGruppo::parse("Legacy").unwrap();
        store
            .salva_stanza_gruppo(&gid_legacy, &nome, &legacy_alice, now)
            .unwrap();
        store
            .salva_membro_gruppo(
                &gid_legacy,
                &MembroGruppoPersistito {
                    tacitus_id: legacy_alice.clone(),
                    nickname: "alice".to_owned(),
                    epoca: 1,
                    firma: vec![1; 64],
                },
                now,
            )
            .unwrap();

        let gid_orphan = GroupId::from_bytes([0xA2; 16]);
        store
            .salva_stanza_gruppo(&gid_orphan, &nome, &modern_bob, now)
            .unwrap();
        store
            .salva_invito_gruppo(
                &InvitoGruppoPersistito {
                    group_id: gid_orphan,
                    nome,
                    creatore_id: modern_bob.clone(),
                    creatore_nickname: "bob".to_owned(),
                    creatore_identity_nickname: "bob".to_owned(),
                    creatore_chiave_pubblica: vec![2; 65],
                    destinatario: TacitusId::from_bytes([0x03; 16]),
                    epoca: 1,
                    firma: vec![3; 64],
                },
                now,
            )
            .unwrap();

        // When: restarting after invite TTL expiry
        let (stato, _) = store.carica_stato(now + GROUP_INVITE_TTL_SECS + 1).unwrap();

        // Then: both groups and their SQLite room/member/invite rows are completely gone
        assert!(stato.gruppi.is_empty());
        let conn = store.lock_conn().unwrap();
        let room_count: i64 = conn
            .query_row("SELECT COUNT(*) FROM group_rooms", [], |r| r.get(0))
            .unwrap();
        let member_count: i64 = conn
            .query_row("SELECT COUNT(*) FROM group_members", [], |r| r.get(0))
            .unwrap();
        let invite_count: i64 = conn
            .query_row("SELECT COUNT(*) FROM group_invites", [], |r| r.get(0))
            .unwrap();
        assert_eq!((room_count, member_count, invite_count), (0, 0, 0));
    }

    #[test]
    fn poisoned_sqlite_mutex_returns_lock_error_without_panicking() {
        // Given: poisoned store mutex
        let store = SqliteStore::open(None).unwrap();
        let cloned = store.clone();
        let _ = std::thread::spawn(move || {
            let _guard = cloned.conn.lock().unwrap();
            panic!("intentional poison");
        })
        .join();

        // When / Then: no panic; returns Err(ErroreStorage::LockAvvelenato) and Err(ErroreArchivio)
        assert_eq!(
            store.count_offline_queue(),
            Err(ErroreStorage::LockAvvelenato)
        );
        assert_eq!(
            store.delete_offline_items_batch(&[1]),
            Err(ErroreStorage::LockAvvelenato)
        );
        assert_eq!(
            store.purge_expired_detailed(100),
            Err(ErroreStorage::LockAvvelenato)
        );
        let recipient = TacitusId::from_bytes([0x22; 16]);
        assert!(store.drena_coda_offline(&recipient, 100).is_err());
    }

    #[test]
    fn migrazione_idempotente_preserva_dati_legacy_e_isola_coda_per_dispositivo() {
        // Given: an existing legacy SQLite database without the new multi-device / mutable-nickname columns
        let path = std::env::temp_dir().join(format!(
            "tacitus_migrazione_test_{}.db",
            std::time::SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let _ = std::fs::remove_file(&path);
        let alice = TacitusId::from_bytes([0x41; 16]);
        let bob = TacitusId::from_bytes([0x42; 16]);
        let gid = GroupId::from_bytes([0x51; 16]);
        let now = 3_000_000_i64;
        {
            let legacy_conn = Connection::open(&path).unwrap();
            legacy_conn
                .execute_batch(
                    "CREATE TABLE identities_meta (
                        tacitus_id TEXT PRIMARY KEY,
                        nickname TEXT NOT NULL,
                        features_json TEXT NOT NULL,
                        updated_at INTEGER NOT NULL
                    );
                    CREATE TABLE blocks (from_id TEXT NOT NULL, to_id TEXT NOT NULL, PRIMARY KEY (from_id, to_id));
                    CREATE TABLE verified_relationships (id_a TEXT NOT NULL, id_b TEXT NOT NULL, offline_capable INTEGER NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY (id_a, id_b));
                    CREATE TABLE contact_requests (from_id TEXT NOT NULL, to_id TEXT NOT NULL, from_nickname TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, PRIMARY KEY (from_id, to_id));
                    CREATE TABLE group_rooms (group_id TEXT PRIMARY KEY, group_name TEXT NOT NULL, creator_id TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
                    CREATE TABLE group_members (group_id TEXT NOT NULL, tacitus_id TEXT NOT NULL, nickname TEXT NOT NULL, member_epoch INTEGER NOT NULL, member_signature BLOB NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY (group_id, tacitus_id));
                    CREATE TABLE group_invites (group_id TEXT NOT NULL, target_id TEXT NOT NULL, group_name TEXT NOT NULL, creator_id TEXT NOT NULL, creator_nickname TEXT NOT NULL, creator_public_key BLOB NOT NULL, member_epoch INTEGER NOT NULL, member_signature BLOB NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, PRIMARY KEY (group_id, target_id));
                    CREATE TABLE group_revocations (group_id TEXT NOT NULL, target_id TEXT NOT NULL, epoch INTEGER NOT NULL, revocation_signature BLOB NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY (group_id, target_id));
                    CREATE TABLE group_dissolutions (group_id TEXT NOT NULL, creator_id TEXT NOT NULL, dissolution_signature BLOB NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY (group_id, creator_id));
                    CREATE TABLE offline_queue (id INTEGER PRIMARY KEY AUTOINCREMENT, recipient_id TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('message', 'control')), payload_json TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL);",
                )
                .unwrap();
            legacy_conn
                .execute(
                    "INSERT INTO identities_meta (tacitus_id, nickname, features_json, updated_at) VALUES (?1, 'alice', '[\"offline_delivery\"]', ?2)",
                    params![alice.as_str(), now],
                )
                .unwrap();
            legacy_conn
                .execute(
                    "INSERT INTO group_rooms (group_id, group_name, creator_id, created_at, updated_at) VALUES (?1, 'LegacyRoom', ?2, ?3, ?3)",
                    params![gid.as_str(), alice.as_str(), now],
                )
                .unwrap();
            legacy_conn
                .execute(
                    "INSERT INTO group_invites (group_id, target_id, group_name, creator_id, creator_nickname, creator_public_key, member_epoch, member_signature, created_at, expires_at)
                     VALUES (?1, ?2, 'LegacyRoom', ?3, 'alice', ?4, 1, ?5, ?6, ?7)",
                    params![gid.as_str(), bob.as_str(), alice.as_str(), vec![1_u8; 65], vec![2_u8; 64], now, now + GROUP_INVITE_TTL_SECS],
                )
                .unwrap();
            let legacy_payload = serde_json::to_string(&OfflinePayloadWire::MessaggioRicevuto {
                v: PROTOCOL_VERSION,
                from_id: alice.to_string(),
                from_device_id: None,
                body: "legacy-msg".to_owned(),
            })
            .unwrap();
            legacy_conn
                .execute(
                    "INSERT INTO offline_queue (recipient_id, kind, payload_json, created_at, expires_at) VALUES (?1, 'message', ?2, ?3, ?4)",
                    params![bob.as_str(), legacy_payload, now, now + OFFLINE_QUEUE_TTL_SECS],
                )
                .unwrap();
        }

        // When: opening SqliteStore twice (idempotent schema upgrade) and querying migrated rows
        let _first_open = SqliteStore::open(Some(&path)).unwrap();
        drop(_first_open);
        let store = SqliteStore::open(Some(&path)).unwrap();
        let (stato, _) = store.carica_stato(now).unwrap();

        let dev_a = DeviceId::parse(&tacitus_protocol::generate_device_id().unwrap()).unwrap();
        let dev_b = DeviceId::parse(&tacitus_protocol::generate_device_id().unwrap()).unwrap();
        let ev_for_a = EventoSessione::PayloadRicevuto {
            mittente: alice.clone(),
            mittente_device_id: Some(dev_a.clone()),
            tipo: TipoPayload::Messaggio,
            corpo: CorpoCifrato::new("only-for-a".to_owned()).unwrap(),
        };
        store
            .accoda_offline_dispositivo(&bob, Some(&dev_a), &ev_for_a, now)
            .unwrap();

        // Then: legacy invite preserves creator_identity_nickname fallback and device B only drains untargeted legacy row
        assert_eq!(stato.gruppi.len(), 1);
        assert_eq!(
            stato.gruppi[0].inviti[0].creatore_identity_nickname,
            "alice"
        );
        let (drained_b, _) = store
            .drena_coda_offline_dispositivo(&bob, Some(&dev_b), now)
            .unwrap();
        assert_eq!(drained_b.len(), 1);
        assert!(matches!(
            &drained_b[0].evento,
            EventoSessione::PayloadRicevuto { corpo, .. } if corpo.as_str() == "legacy-msg"
        ));
        let (drained_a, _) = store
            .drena_coda_offline_dispositivo(&bob, Some(&dev_a), now)
            .unwrap();
        assert_eq!(drained_a.len(), 2);

        drop(store);
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn per_device_offline_queue_quota_isolates_devices_and_untargeted_traffic() {
        // Given: a recipient with two devices (dev_a, dev_b) plus untargeted traffic
        let store = SqliteStore::open(None).unwrap();
        let recipient = TacitusId::from_bytes([0x61; 16]);
        let dev_a = DeviceId::parse(&tacitus_protocol::generate_device_id().unwrap()).unwrap();
        let dev_b = DeviceId::parse(&tacitus_protocol::generate_device_id().unwrap()).unwrap();
        let now = 4_000_000_i64;

        for i in 0..MAX_OFFLINE_MESSAGES_PER_RECIPIENT {
            store
                .enqueue_offline_for_device_raw(
                    &recipient,
                    Some(&dev_a),
                    QueueKind::Message,
                    &format!("msg-a-{i}"),
                    now,
                )
                .unwrap();
        }
        for i in 0..MAX_OFFLINE_CONTROL_PER_RECIPIENT {
            store
                .enqueue_offline_for_device_raw(
                    &recipient,
                    Some(&dev_a),
                    QueueKind::Control,
                    &format!("ctrl-a-{i}"),
                    now,
                )
                .unwrap();
        }

        // When: dev_a hits its caps, enqueueing for dev_b and untargeted (None) still succeeds
        assert_eq!(
            store.enqueue_offline_for_device_raw(
                &recipient,
                Some(&dev_a),
                QueueKind::Message,
                "overflow-a",
                now,
            ),
            Err(ErroreStorage::QueueFull { expired_cleaned: 0 })
        );
        assert_eq!(
            store.enqueue_offline_for_device_raw(
                &recipient,
                Some(&dev_a),
                QueueKind::Control,
                "overflow-ctrl-a",
                now,
            ),
            Err(ErroreStorage::QueueFull { expired_cleaned: 0 })
        );

        let b_msg = store.enqueue_offline_for_device_raw(
            &recipient,
            Some(&dev_b),
            QueueKind::Message,
            "msg-for-b",
            now,
        );
        let b_ctrl = store.enqueue_offline_for_device_raw(
            &recipient,
            Some(&dev_b),
            QueueKind::Control,
            "ctrl-for-b",
            now,
        );
        let untargeted = store.enqueue_offline_raw(&recipient, QueueKind::Message, "msg-all", now);

        // Then: dev_b and untargeted queues remain completely unblocked and independently counted
        assert!(b_msg.is_ok());
        assert!(b_ctrl.is_ok());
        assert!(untargeted.is_ok());
        assert_eq!(
            store
                .count_offline_queue_for_device(&recipient, Some(&dev_a), QueueKind::Message, now)
                .unwrap(),
            MAX_OFFLINE_MESSAGES_PER_RECIPIENT
        );
        assert_eq!(
            store
                .count_offline_queue_for_device(&recipient, Some(&dev_b), QueueKind::Message, now)
                .unwrap(),
            1
        );
        assert_eq!(
            store
                .count_offline_queue_for_device(&recipient, None, QueueKind::Message, now)
                .unwrap(),
            1
        );
    }

    #[test]
    fn block_tombstones_prevent_sync_resurrection_clear_on_reblock_and_purge_after_30_days() {
        // Given: Alice blocked Dave and then explicitly unblocked Dave at t0
        let store = SqliteStore::open(None).unwrap();
        let alice = TacitusId::from_bytes([0x71; 16]);
        let dave = TacitusId::from_bytes([0x72; 16]);
        let blocco = Blocco::new(alice.clone(), dave.clone());
        let t0 = 5_000_000_i64;

        store.aggiungi_blocco(&blocco).unwrap();
        store.rimuovi_blocco_con_tombstone(&blocco, t0).unwrap();

        // When: stale device syncs [dave] before 30-day TTL expires
        store
            .unisci_blocchi_attivi(&alice, std::slice::from_ref(&blocco), t0 + 60)
            .unwrap();
        let (stato_during_ttl, _) = store.carica_stato(t0 + 60).unwrap();

        // Then: block is NOT resurrected and tombstone survives reload
        assert!(stato_during_ttl.blocchi.is_empty());
        assert_eq!(
            stato_during_ttl.block_tombstones,
            vec![(blocco.clone(), t0)]
        );

        // When: explicitly re-blocking clears the tombstone, and unblocking again recreates it
        store.aggiungi_blocco(&blocco).unwrap();
        let (stato_reblocked, _) = store.carica_stato(t0 + 120).unwrap();
        assert_eq!(stato_reblocked.blocchi, vec![blocco.clone()]);
        assert!(stato_reblocked.block_tombstones.is_empty());

        store
            .rimuovi_blocco_con_tombstone(&blocco, t0 + 200)
            .unwrap();
        // After 30 days (BLOCK_TOMBSTONE_TTL_SECS), tombstone is purged and sync can insert again
        let after_30_days = t0 + 200 + BLOCK_TOMBSTONE_TTL_SECS;
        let (stato_expired, _) = store.carica_stato(after_30_days).unwrap();
        assert!(stato_expired.block_tombstones.is_empty());
        store
            .unisci_blocchi_attivi(&alice, std::slice::from_ref(&blocco), after_30_days)
            .unwrap();
        let (stato_after_expiry, _) = store.carica_stato(after_30_days).unwrap();
        assert_eq!(stato_after_expiry.blocchi, vec![blocco]);
    }

    #[test]
    fn aggiorna_chiave_pubblica_dispositivo_persists_symmetric_key_across_reload() {
        // Given: a paired device stored with an ephemeral pairing key in linked_devices
        let store = SqliteStore::open(None).unwrap();
        let alice = TacitusId::from_bytes([0x81; 16]);
        let dev = DeviceId::parse(&tacitus_protocol::generate_device_id().unwrap()).unwrap();
        let pair_pk = vec![4_u8; 65];
        let identity_pk = vec![9_u8; 65];
        let cert = CertificatoDispositivo {
            device_id: dev.clone(),
            label: "Tablet".to_owned(),
            device_public_key: pair_pk,
            epoch: 1,
            auth_kind: "direct".to_owned(),
            signature: vec![7_u8; 64],
            authenticator_data: None,
            client_data_json: None,
        };
        store
            .salva_dispositivo_collegato(&alice, &cert, 100)
            .unwrap();

        // When: symmetric auth updates the stored public key in SQLite
        store
            .aggiorna_chiave_pubblica_dispositivo(&alice, &dev, &identity_pk, 200)
            .unwrap();
        let (reloaded, _) = store.carica_stato(200).unwrap();

        // Then: reload yields the upgraded identity public key, never the stale pairing key
        assert_eq!(reloaded.dispositivi_collegati.len(), 1);
        assert_eq!(
            reloaded.dispositivi_collegati[0].1.device_public_key,
            identity_pk
        );
    }

    fn explain_plan_details(conn: &Connection, sql: &str) -> Vec<String> {
        let mut stmt = conn.prepare(&format!("EXPLAIN QUERY PLAN {sql}")).unwrap();
        stmt.query_map([], |row| row.get::<_, String>(3))
            .unwrap()
            .collect::<Result<Vec<_>, _>>()
            .unwrap()
    }

    #[test]
    fn fitness_hot_queries_use_indexes_without_full_table_scans() {
        // Given: an initialized SqliteStore with all schema migrations & indexes applied
        let store = SqliteStore::open(None).unwrap();
        let conn = store.lock_conn().unwrap();

        let queries = [
            (
                "enqueue_expiry_cleanup",
                "DELETE FROM offline_queue WHERE recipient_id = 'A' AND expires_at <= 100",
            ),
            (
                "enqueue_count_with_device",
                "SELECT COUNT(*) FROM offline_queue WHERE recipient_id = 'A' AND target_device_id = 'D' AND kind = 'message'",
            ),
            (
                "enqueue_count_without_device",
                "SELECT COUNT(*) FROM offline_queue WHERE recipient_id = 'A' AND target_device_id IS NULL AND kind = 'message'",
            ),
            (
                "rimuovi_coda_per_blocco_indexed",
                "DELETE FROM offline_queue WHERE recipient_id = 'A' AND sender_id = 'B'",
            ),
            (
                "rimuovi_coda_per_blocco_null_fallback",
                "SELECT id, payload_json FROM offline_queue WHERE recipient_id = 'A' AND sender_id IS NULL",
            ),
            (
                "rimuovi_invito_accodato",
                "DELETE FROM offline_queue WHERE recipient_id = 'A' AND group_id = 'G' AND kind = 'control' AND CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.type') END = 'group.invite.received'",
            ),
            (
                "drena_filtrato_all",
                "SELECT id, payload_json FROM offline_queue WHERE recipient_id = 'A' ORDER BY id ASC",
            ),
            (
                "drena_filtrato_device",
                "SELECT id, payload_json FROM offline_queue WHERE recipient_id = 'A' AND (target_device_id IS NULL OR target_device_id = 'D') ORDER BY id ASC",
            ),
            (
                "drena_filtrato_group",
                "SELECT id, payload_json FROM offline_queue WHERE recipient_id = 'A' AND group_id = 'G' ORDER BY id ASC",
            ),
            (
                "drena_filtrato_device_and_group",
                "SELECT id, payload_json FROM offline_queue WHERE recipient_id = 'A' AND group_id = 'G' AND (target_device_id IS NULL OR target_device_id = 'D') ORDER BY id ASC",
            ),
            (
                "declassa_relazioni_offline",
                "UPDATE verified_relationships SET offline_capable = 0, updated_at = 100 WHERE id_a = 'A' OR id_b = 'A'",
            ),
            (
                "aggiorna_nickname_identities_meta",
                "UPDATE identities_meta SET nickname = 'n', nickname_updated_at = 2, updated_at = 100 WHERE tacitus_id = 'A'",
            ),
            (
                "aggiorna_nickname_contact_requests",
                "UPDATE contact_requests SET from_nickname = 'n' WHERE from_id = 'A'",
            ),
            (
                "aggiorna_nickname_group_members",
                "UPDATE group_members SET nickname = 'n', updated_at = 100 WHERE tacitus_id = 'A'",
            ),
            (
                "aggiorna_nickname_group_invites",
                "UPDATE group_invites SET creator_identity_nickname = COALESCE(creator_identity_nickname, creator_nickname), creator_nickname = 'n' WHERE creator_id = 'A'",
            ),
        ];

        // When / Then: every hot query MUST use an index / primary key and NEVER do a full SCAN
        for (name, sql) in queries {
            let plan = explain_plan_details(&conn, sql);
            let joined = plan.join(" | ");
            assert!(
                !joined.contains("SCAN "),
                "query `{name}` performed a full table SCAN: {joined}"
            );
            assert!(
                joined.contains("USING INDEX")
                    || joined.contains("USING COVERING INDEX")
                    || joined.contains("USING PRIMARY KEY"),
                "query `{name}` did not use an index or primary key: {joined}"
            );
        }
    }

    #[test]
    fn legacy_migration_backfills_sender_and_group_columns_and_indexed_deletes_work() {
        // Given: a legacy SQLite DB without sender_id / group_id columns on offline_queue
        let path = std::env::temp_dir().join(format!(
            "tacitus_backfill_test_{}.db",
            std::time::SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let _ = std::fs::remove_file(&path);
        let alice = TacitusId::from_bytes([0x91; 16]);
        let bob = TacitusId::from_bytes([0x92; 16]);
        let carol = TacitusId::from_bytes([0x93; 16]);
        let gid1 = GroupId::from_bytes([0xA1; 16]);
        let gid2 = GroupId::from_bytes([0xA2; 16]);
        let now = 5_000_000_i64;
        {
            let conn = Connection::open(&path).unwrap();
            conn.execute_batch(
                "CREATE TABLE offline_queue (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    recipient_id TEXT NOT NULL,
                    target_device_id TEXT,
                    kind TEXT NOT NULL CHECK (kind IN ('message', 'control')),
                    payload_json TEXT NOT NULL,
                    created_at INTEGER NOT NULL,
                    expires_at INTEGER NOT NULL
                );",
            )
            .unwrap();
            let dm_alice_bob = serde_json::to_string(&OfflinePayloadWire::MessaggioRicevuto {
                v: PROTOCOL_VERSION,
                from_id: alice.to_string(),
                from_device_id: None,
                body: "dm-from-alice".to_owned(),
            })
            .unwrap();
            let grp_msg_carol =
                serde_json::to_string(&OfflinePayloadWire::MessaggioGruppoRicevuto {
                    v: PROTOCOL_VERSION,
                    group_id: gid1.to_string(),
                    from_id: carol.to_string(),
                    from_device_id: None,
                    body: "grp1-from-carol".to_owned(),
                })
                .unwrap();
            let grp_inv_gid1 = serde_json::to_string(&OfflinePayloadWire::InvitoGruppoRicevuto {
                v: PROTOCOL_VERSION,
                group_id: gid1.to_string(),
                group_name: "GruppoUno".to_owned(),
                creator_id: alice.to_string(),
                creator_nickname: "alice".to_owned(),
                creator_identity_nickname: Some("alice".to_owned()),
                creator_public_key: URL_SAFE_NO_PAD.encode([1_u8; 65]),
                member_epoch: 1,
                member_signature: URL_SAFE_NO_PAD.encode([2_u8; 64]),
            })
            .unwrap();
            let grp_msg_gid2 =
                serde_json::to_string(&OfflinePayloadWire::MessaggioGruppoRicevuto {
                    v: PROTOCOL_VERSION,
                    group_id: gid2.to_string(),
                    from_id: carol.to_string(),
                    from_device_id: None,
                    body: "grp2-from-carol".to_owned(),
                })
                .unwrap();
            for (kind, json) in [
                ("message", dm_alice_bob),
                ("message", grp_msg_carol),
                ("control", grp_inv_gid1),
                ("message", grp_msg_gid2),
            ] {
                conn.execute(
                    "INSERT INTO offline_queue (recipient_id, kind, payload_json, created_at, expires_at)
                     VALUES (?1, ?2, ?3, ?4, ?5)",
                    params![bob.as_str(), kind, json, now, now + OFFLINE_QUEUE_TTL_SECS],
                )
                .unwrap();
            }
        }

        // When: opening SqliteStore migrates and backfills sender_id & group_id
        let store = SqliteStore::open(Some(&path)).unwrap();

        // Then: filtered SQL group drain returns only gid1 rows
        let (gid1_rows, _) = store.drena_coda_gruppo(&bob, &gid1, now).unwrap();
        assert_eq!(gid1_rows.len(), 2);

        // Removing queued invite for gid1 deletes only the invite control row (leaves gid1 group message intact)
        let removed_invites = store.rimuovi_invito_accodato(&bob, &gid1).unwrap();
        assert_eq!(removed_invites, 1);
        let (gid1_after_inv, _) = store.drena_coda_gruppo(&bob, &gid1, now).unwrap();
        assert_eq!(gid1_after_inv.len(), 1);

        // Blocking alice removes the backfilled DM from alice while preserving carol's group messages
        let removed_block = store.rimuovi_coda_per_blocco(&bob, &alice).unwrap();
        assert_eq!(removed_block, 1);
        let (remaining, _) = store.drena_coda_offline(&bob, now).unwrap();
        assert_eq!(remaining.len(), 2);
        assert_eq!(store.cached_offline_queue_depth(), 2);

        drop(store);
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn batch_offline_enqueue_handles_mixed_queue_full_in_single_transaction() {
        // Given: bob's queue is full (200 messages) while carol and dave have empty queues
        let store = SqliteStore::open(None).unwrap();
        let alice = TacitusId::from_bytes([0xB1; 16]);
        let bob = TacitusId::from_bytes([0xB2; 16]);
        let carol = TacitusId::from_bytes([0xB3; 16]);
        let dave = TacitusId::from_bytes([0xB4; 16]);
        let gid = GroupId::from_bytes([0xC1; 16]);
        let now = 6_000_000_i64;

        for i in 0..MAX_OFFLINE_MESSAGES_PER_RECIPIENT {
            store
                .enqueue_offline_raw(&bob, QueueKind::Message, &format!("fill-{i}"), now)
                .unwrap();
        }
        let evento = EventoSessione::MessaggioGruppoRicevuto {
            group_id: gid.clone(),
            mittente: alice,
            mittente_device_id: None,
            corpo: CorpoCifrato::new("group-fanout-cipher").unwrap(),
        };

        // When: enqueuing one group message across bob, carol, and dave in a single batch transaction
        let esiti = store
            .accoda_eventi_offline_batch(
                &[
                    (bob.clone(), None),
                    (carol.clone(), None),
                    (dave.clone(), None),
                ],
                &evento,
                now,
            )
            .unwrap();

        // Then: bob reports CodaPiena, carol & dave succeed, cached depth matches SQLite count
        assert_eq!(esiti.len(), 3);
        assert!(matches!(
            esiti[0],
            EsitoAccodamentoOffline::CodaPiena { .. }
        ));
        assert!(matches!(esiti[1], EsitoAccodamentoOffline::Accodato { .. }));
        assert!(matches!(esiti[2], EsitoAccodamentoOffline::Accodato { .. }));
        assert_eq!(
            store.cached_offline_queue_depth(),
            MAX_OFFLINE_MESSAGES_PER_RECIPIENT + 2
        );
        assert_eq!(
            store.count_offline_queue().unwrap(),
            MAX_OFFLINE_MESSAGES_PER_RECIPIENT + 2
        );
        let (carol_rows, _) = store.drena_coda_gruppo(&carol, &gid, now).unwrap();
        let (dave_rows, _) = store.drena_coda_gruppo(&dave, &gid, now).unwrap();
        assert_eq!(carol_rows.len(), 1);
        assert_eq!(dave_rows.len(), 1);
    }

    #[test]
    fn filtered_drain_by_device_and_group_and_null_sender_fallback_behave_accurately() {
        // Given: queued rows across 2 groups and 2 devices plus a legacy row with NULL sender_id
        let store = SqliteStore::open(None).unwrap();
        let alice = TacitusId::from_bytes([0xD1; 16]);
        let bob = TacitusId::from_bytes([0xD2; 16]);
        let dev_a = DeviceId::parse(&tacitus_protocol::generate_device_id().unwrap()).unwrap();
        let dev_b = DeviceId::parse(&tacitus_protocol::generate_device_id().unwrap()).unwrap();
        let gid1 = GroupId::from_bytes([0xE1; 16]);
        let gid2 = GroupId::from_bytes([0xE2; 16]);
        let now = 7_000_000_i64;

        let ev_gid1_untargeted = EventoSessione::MessaggioGruppoRicevuto {
            group_id: gid1.clone(),
            mittente: alice.clone(),
            mittente_device_id: None,
            corpo: CorpoCifrato::new("g1-all").unwrap(),
        };
        let ev_gid1_dev_a = EventoSessione::PayloadPairwiseGruppoRicevuto {
            group_id: gid1.clone(),
            mittente: alice.clone(),
            mittente_device_id: None,
            tipo: TipoPayloadPairwiseGruppo::SenderKey,
            corpo: CorpoCifrato::new("g1-dev-a").unwrap(),
        };
        let ev_gid1_dev_b = EventoSessione::PayloadPairwiseGruppoRicevuto {
            group_id: gid1.clone(),
            mittente: alice.clone(),
            mittente_device_id: None,
            tipo: TipoPayloadPairwiseGruppo::SenderKey,
            corpo: CorpoCifrato::new("g1-dev-b").unwrap(),
        };
        let ev_gid2_dev_a = EventoSessione::MessaggioGruppoRicevuto {
            group_id: gid2.clone(),
            mittente: alice.clone(),
            mittente_device_id: None,
            corpo: CorpoCifrato::new("g2-dev-a").unwrap(),
        };
        store
            .accoda_offline_dispositivo(&bob, None, &ev_gid1_untargeted, now)
            .unwrap();
        store
            .accoda_offline_dispositivo(&bob, Some(&dev_a), &ev_gid1_dev_a, now)
            .unwrap();
        store
            .accoda_offline_dispositivo(&bob, Some(&dev_b), &ev_gid1_dev_b, now)
            .unwrap();
        store
            .accoda_offline_dispositivo(&bob, Some(&dev_a), &ev_gid2_dev_a, now)
            .unwrap();

        // When: draining gid1 for dev_a
        let (gid1_for_a, _) = store
            .drena_coda_gruppo_dispositivo(&bob, Some(&dev_a), &gid1, now)
            .unwrap();

        // Then: only untargeted gid1 + dev_a gid1 rows are returned (dev_b & gid2 excluded in SQL)
        assert_eq!(gid1_for_a.len(), 2);

        // Given: a manually inserted legacy row with sender_id = NULL from alice
        {
            let conn = store.lock_conn().unwrap();
            let raw_dm = serde_json::to_string(&OfflinePayloadWire::MessaggioRicevuto {
                v: PROTOCOL_VERSION,
                from_id: alice.to_string(),
                from_device_id: None,
                body: "null-sender-dm".to_owned(),
            })
            .unwrap();
            conn.execute(
                "INSERT INTO offline_queue (recipient_id, kind, payload_json, sender_id, group_id, created_at, expires_at)
                 VALUES (?1, 'message', ?2, NULL, NULL, ?3, ?4)",
                params![bob.as_str(), raw_dm, now, now + OFFLINE_QUEUE_TTL_SECS],
            )
            .unwrap();
            store.update_queue_depth(&conn, 1, 0);
        }

        // When: blocking alice removes both indexed sender_id rows and the NULL sender_id fallback row
        let removed = store.rimuovi_coda_per_blocco(&bob, &alice).unwrap();

        // Then: all 5 rows from alice are removed and cached depth reaches 0
        assert_eq!(removed, 5);
        assert_eq!(store.cached_offline_queue_depth(), 0);
        assert_eq!(store.count_offline_queue().unwrap(), 0);
    }
}
