use std::{
    collections::HashMap,
    fmt,
    path::Path,
    str::FromStr,
    sync::{Arc, Mutex},
    time::{SystemTime, UNIX_EPOCH},
};

use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};

use crate::{
    application::{
        ports::archivio_relay::{
            ArchivioRelay, ErroreArchivio, EsitoAccodamentoOffline, InvitoGruppoPersistito,
            MembroGruppoPersistito, MetaIdentita, RelazionePersistita,
            ScioglimentoGruppoPersistito, StanzaGruppoPersistita, StatoPersistitoRelay,
            VoceCodaOffline,
        },
        relay::EventoSessione,
    },
    domain::{
        gruppi::{GroupId, NomeGruppo, RevocaGruppo, TipoPayloadPairwiseGruppo},
        identita::TacitusId,
        relay::{CorpoCifrato, TipoPayload},
        relazioni::Blocco,
    },
};

pub const OFFLINE_QUEUE_TTL_SECS: i64 = 604_800;
pub const GROUP_INVITE_TTL_SECS: i64 = 604_800;
pub const MAX_OFFLINE_MESSAGES_PER_RECIPIENT: usize = 200;
pub const MAX_OFFLINE_CONTROL_PER_RECIPIENT: usize = 64;
pub const MAX_OFFLINE_PAYLOAD_BYTES: usize = 48 * 1024;
pub const MAX_PUSH_SUBSCRIPTIONS_PER_IDENTITY: usize = 5;

const PROTOCOL_VERSION: u8 = 3;

const SCHEMA_SQL: &str = r#"
CREATE TABLE IF NOT EXISTS identities_meta (
    tacitus_id TEXT PRIMARY KEY,
    nickname TEXT NOT NULL,
    features_json TEXT NOT NULL,
    updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS blocks (
    from_id TEXT NOT NULL,
    to_id TEXT NOT NULL,
    PRIMARY KEY (from_id, to_id)
);
CREATE INDEX IF NOT EXISTS idx_blocks_to_id ON blocks (to_id);

CREATE TABLE IF NOT EXISTS verified_relationships (
    id_a TEXT NOT NULL,
    id_b TEXT NOT NULL,
    offline_capable INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (id_a, id_b)
);

CREATE TABLE IF NOT EXISTS group_rooms (
    group_id TEXT PRIMARY KEY,
    group_name TEXT NOT NULL,
    creator_id TEXT NOT NULL,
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

CREATE TABLE IF NOT EXISTS group_invites (
    group_id TEXT NOT NULL,
    target_id TEXT NOT NULL,
    group_name TEXT NOT NULL,
    creator_id TEXT NOT NULL,
    creator_nickname TEXT NOT NULL,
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
    kind TEXT NOT NULL CHECK (kind IN ('message', 'control')),
    payload_json TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_offline_queue_recipient ON offline_queue (recipient_id, id);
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
    QueueFull,
    PayloadTooLarge,
    InvalidData,
}

impl PartialEq for ErroreStorage {
    fn eq(&self, other: &Self) -> bool {
        match (self, other) {
            (Self::QueueFull, Self::QueueFull)
            | (Self::PayloadTooLarge, Self::PayloadTooLarge)
            | (Self::InvalidData, Self::InvalidData) => true,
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
            Self::QueueFull => formatter.write_str("coda offline piena"),
            Self::PayloadTooLarge => formatter.write_str("payload offline troppo grande"),
            Self::InvalidData => formatter.write_str("dati storage non validi"),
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
}

impl SqliteStore {
    /// Opens an on-disk WAL-mode SQLite database when `path` is `Some`, or an in-memory database when `None`.
    pub fn open(path: Option<&Path>) -> Result<Self, ErroreStorage> {
        let conn = match path {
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
                     PRAGMA busy_timeout = 5000;
                     PRAGMA foreign_keys = ON;",
                )?;
                conn
            }
            None => {
                let conn = Connection::open_in_memory()?;
                conn.execute_batch(
                    "PRAGMA busy_timeout = 5000;
                     PRAGMA foreign_keys = ON;",
                )?;
                conn
            }
        };
        conn.execute_batch(SCHEMA_SQL)?;
        Ok(Self {
            conn: Arc::new(Mutex::new(conn)),
        })
    }

    pub fn now_unix_secs() -> i64 {
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_secs() as i64
    }

    fn lock_conn(&self) -> std::sync::MutexGuard<'_, Connection> {
        self.conn.lock().expect("sqlite mutex poisoned")
    }

    pub fn count_offline_queue(&self) -> Result<usize, ErroreStorage> {
        let conn = self.lock_conn();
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
        let conn = self.lock_conn();
        let count: i64 = conn.query_row(
            "SELECT COUNT(*) FROM offline_queue WHERE recipient_id = ?1 AND kind = ?2 AND expires_at > ?3",
            params![recipient_id.as_str(), kind.as_str(), now],
            |row| row.get(0),
        )?;
        Ok(count.max(0) as usize)
    }

    pub fn enqueue_offline_raw(
        &self,
        recipient_id: &TacitusId,
        kind: QueueKind,
        payload_json: &str,
        now: i64,
    ) -> Result<(i64, usize), ErroreStorage> {
        if payload_json.len() > MAX_OFFLINE_PAYLOAD_BYTES {
            return Err(ErroreStorage::PayloadTooLarge);
        }
        let mut conn = self.lock_conn();
        let tx = conn.transaction()?;
        let expired_cleaned = tx.execute(
            "DELETE FROM offline_queue WHERE recipient_id = ?1 AND expires_at <= ?2",
            params![recipient_id.as_str(), now],
        )?;
        let count: i64 = tx.query_row(
            "SELECT COUNT(*) FROM offline_queue WHERE recipient_id = ?1 AND kind = ?2",
            params![recipient_id.as_str(), kind.as_str()],
            |row| row.get(0),
        )?;
        if count.max(0) as usize >= kind.cap() {
            tx.commit()?;
            return Err(ErroreStorage::QueueFull);
        }
        let expires_at = now.saturating_add(OFFLINE_QUEUE_TTL_SECS);
        tx.execute(
            "INSERT INTO offline_queue (recipient_id, kind, payload_json, created_at, expires_at)
             VALUES (?1, ?2, ?3, ?4, ?5)",
            params![
                recipient_id.as_str(),
                kind.as_str(),
                payload_json,
                now,
                expires_at
            ],
        )?;
        let row_id = tx.last_insert_rowid();
        tx.commit()?;
        Ok((row_id, expired_cleaned))
    }

    pub fn list_offline_queue_for_recipient(
        &self,
        recipient_id: &TacitusId,
        now: i64,
    ) -> Result<Vec<OfflineQueueEntry>, ErroreStorage> {
        let mut conn = self.lock_conn();
        let tx = conn.transaction()?;
        tx.execute(
            "DELETE FROM offline_queue WHERE recipient_id = ?1 AND expires_at <= ?2",
            params![recipient_id.as_str(), now],
        )?;
        let entries = {
            let mut stmt = tx.prepare(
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
        Ok(entries)
    }

    pub fn delete_offline_item(&self, id: i64) -> Result<bool, ErroreStorage> {
        let conn = self.lock_conn();
        let deleted = conn.execute("DELETE FROM offline_queue WHERE id = ?1", params![id])?;
        Ok(deleted > 0)
    }

    /// Purges expired `offline_queue` and `group_invites` rows; returns deleted `offline_queue` count.
    pub fn purge_expired(&self, now: i64) -> Result<usize, ErroreStorage> {
        let (expired_queue, _) = self.purge_expired_detailed(now)?;
        Ok(expired_queue)
    }

    fn purge_expired_detailed(
        &self,
        now: i64,
    ) -> Result<(usize, Vec<(GroupId, TacitusId)>), ErroreStorage> {
        let mut conn = self.lock_conn();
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
        tx.commit()?;
        Ok((expired_queue, expired_invites))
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
        let mut conn = self.lock_conn();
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
        let mut conn = self.lock_conn();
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
        let mut conn = self.lock_conn();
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
        let conn = self.lock_conn();
        let mut stmt = conn.prepare(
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
        let conn = self.lock_conn();
        let total: i64 = conn.query_row("SELECT COUNT(*) FROM push_subscriptions", [], |row| {
            row.get(0)
        })?;
        Ok(total.max(0) as usize)
    }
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
    #[serde(rename = "message.received")]
    MessaggioRicevuto {
        v: u8,
        from_id: String,
        body: String,
    },
    #[serde(rename = "group.message.received")]
    MessaggioGruppoRicevuto {
        v: u8,
        group_id: String,
        from_id: String,
        body: String,
    },
    #[serde(rename = "group.pairwise.received")]
    PayloadPairwiseGruppoRicevuto {
        v: u8,
        group_id: String,
        from_id: String,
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
                tipo: TipoPayload::Messaggio,
                corpo,
            } => Some((
                QueueKind::Message,
                Self::MessaggioRicevuto {
                    v: PROTOCOL_VERSION,
                    from_id: mittente.to_string(),
                    body: corpo.as_str().to_owned(),
                },
            )),
            EventoSessione::MessaggioGruppoRicevuto {
                group_id,
                mittente,
                corpo,
            } => Some((
                QueueKind::Message,
                Self::MessaggioGruppoRicevuto {
                    v: PROTOCOL_VERSION,
                    group_id: group_id.to_string(),
                    from_id: mittente.to_string(),
                    body: corpo.as_str().to_owned(),
                },
            )),
            EventoSessione::PayloadPairwiseGruppoRicevuto {
                group_id,
                mittente,
                tipo,
                corpo,
            } => Some((
                QueueKind::Control,
                Self::PayloadPairwiseGruppoRicevuto {
                    v: PROTOCOL_VERSION,
                    group_id: group_id.to_string(),
                    from_id: mittente.to_string(),
                    kind: (*tipo).into(),
                    body: corpo.as_str().to_owned(),
                },
            )),
            EventoSessione::InvitoGruppoRicevuto {
                group_id,
                nome,
                creatore_id,
                creatore_nickname,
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
            Self::MessaggioRicevuto { v, from_id, body } if v == PROTOCOL_VERSION => {
                Some(EventoSessione::PayloadRicevuto {
                    mittente: TacitusId::from_str(&from_id).ok()?,
                    tipo: TipoPayload::Messaggio,
                    corpo: CorpoCifrato::new(body).ok()?,
                })
            }
            Self::MessaggioGruppoRicevuto {
                v,
                group_id,
                from_id,
                body,
            } if v == PROTOCOL_VERSION => Some(EventoSessione::MessaggioGruppoRicevuto {
                group_id: GroupId::from_str(&group_id).ok()?,
                mittente: TacitusId::from_str(&from_id).ok()?,
                corpo: CorpoCifrato::new(body).ok()?,
            }),
            Self::PayloadPairwiseGruppoRicevuto {
                v,
                group_id,
                from_id,
                kind,
                body,
            } if v == PROTOCOL_VERSION => Some(EventoSessione::PayloadPairwiseGruppoRicevuto {
                group_id: GroupId::from_str(&group_id).ok()?,
                mittente: TacitusId::from_str(&from_id).ok()?,
                tipo: kind.into(),
                corpo: CorpoCifrato::new(body).ok()?,
            }),
            Self::InvitoGruppoRicevuto {
                v,
                group_id,
                group_name,
                creator_id,
                creator_nickname,
                creator_public_key,
                member_epoch,
                member_signature,
            } if v == PROTOCOL_VERSION => Some(EventoSessione::InvitoGruppoRicevuto {
                group_id: GroupId::from_str(&group_id).ok()?,
                nome: NomeGruppo::parse(&group_name).ok()?,
                creatore_id: TacitusId::from_str(&creator_id).ok()?,
                creatore_nickname: creator_nickname,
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
            Self::MessaggioRicevuto { from_id, .. }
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
            Self::MessaggioRicevuto { .. } => None,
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

    fn is_invite_for_group(&self, target_group_id: &str) -> bool {
        matches!(
            self,
            Self::InvitoGruppoRicevuto { group_id, .. } if group_id == target_group_id
        )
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
        let mut conn = self.lock_conn();
        let tx = conn.transaction().map_err(|_| ErroreArchivio)?;
        // Non-offline relationships never survive process restarts.
        tx.execute(
            "DELETE FROM verified_relationships WHERE offline_capable = 0",
            [],
        )
        .map_err(|_| ErroreArchivio)?;

        let mut stato = StatoPersistitoRelay::default();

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

        let mut stanze: HashMap<GroupId, StanzaGruppoPersistita> = HashMap::new();
        {
            let mut stmt = tx
                .prepare("SELECT group_id, group_name, creator_id FROM group_rooms")
                .map_err(|_| ErroreArchivio)?;
            let rows = stmt
                .query_map([], |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, String>(2)?,
                    ))
                })
                .map_err(|_| ErroreArchivio)?;
            for row in rows {
                let (gid_raw, name_raw, creator_raw) = row.map_err(|_| ErroreArchivio)?;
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
                            membri: Vec::new(),
                            inviti: Vec::new(),
                            revoche: Vec::new(),
                        },
                    );
                }
            }
        }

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
                ) && let Some(stanza) = stanze.get_mut(&group_id)
                {
                    stanza.membri.push(MembroGruppoPersistito {
                        tacitus_id,
                        nickname,
                        epoca,
                        firma,
                    });
                }
            }
        }

        {
            let mut stmt = tx
                .prepare(
                    "SELECT group_id, target_id, group_name, creator_id, creator_nickname, creator_public_key, member_epoch, member_signature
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
                        row.get::<_, Vec<u8>>(5)?,
                        row.get::<_, i64>(6)?,
                        row.get::<_, Vec<u8>>(7)?,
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
                ) && let Some(stanza) = stanze.get_mut(&group_id)
                {
                    stanza.inviti.push(InvitoGruppoPersistito {
                        group_id,
                        nome,
                        creatore_id,
                        creatore_nickname: creator_nick,
                        creatore_chiave_pubblica: creator_pk,
                        destinatario,
                        epoca,
                        firma,
                    });
                }
            }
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

        tx.commit().map_err(|_| ErroreArchivio)?;
        stato.gruppi = stanze.into_values().collect();
        Ok((stato, expired_queue))
    }

    fn salva_meta_identita(
        &self,
        tacitus_id: &TacitusId,
        nickname: &str,
        features: &[String],
        ora: i64,
    ) -> Result<(), ErroreArchivio> {
        let features_json = serde_json::to_string(features).map_err(|_| ErroreArchivio)?;
        let conn = self.lock_conn();
        conn.execute(
            "INSERT INTO identities_meta (tacitus_id, nickname, features_json, updated_at)
             VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT(tacitus_id) DO UPDATE SET
                 nickname = excluded.nickname,
                 features_json = excluded.features_json,
                 updated_at = excluded.updated_at",
            params![tacitus_id.as_str(), nickname, features_json, ora],
        )
        .map_err(|_| ErroreArchivio)?;
        Ok(())
    }

    fn leggi_meta_identita(
        &self,
        tacitus_id: &TacitusId,
    ) -> Result<Option<MetaIdentita>, ErroreArchivio> {
        let conn = self.lock_conn();
        let row = conn
            .query_row(
                "SELECT nickname, features_json FROM identities_meta WHERE tacitus_id = ?1",
                params![tacitus_id.as_str()],
                |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
            )
            .optional()
            .map_err(|_| ErroreArchivio)?;
        let Some((nickname, features_json)) = row else {
            return Ok(None);
        };
        let features: Vec<String> =
            serde_json::from_str(&features_json).map_err(|_| ErroreArchivio)?;
        Ok(Some(MetaIdentita {
            tacitus_id: tacitus_id.clone(),
            nickname,
            features,
        }))
    }

    fn sostituisci_blocchi(
        &self,
        da: &TacitusId,
        blocchi: &[Blocco],
    ) -> Result<(), ErroreArchivio> {
        let mut conn = self.lock_conn();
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

    fn aggiungi_blocco(&self, blocco: &Blocco) -> Result<(), ErroreArchivio> {
        let conn = self.lock_conn();
        conn.execute(
            "INSERT OR IGNORE INTO blocks (from_id, to_id) VALUES (?1, ?2)",
            params![blocco.da.as_str(), blocco.verso.as_str()],
        )
        .map_err(|_| ErroreArchivio)?;
        Ok(())
    }

    fn rimuovi_blocco(&self, blocco: &Blocco) -> Result<(), ErroreArchivio> {
        let conn = self.lock_conn();
        conn.execute(
            "DELETE FROM blocks WHERE from_id = ?1 AND to_id = ?2",
            params![blocco.da.as_str(), blocco.verso.as_str()],
        )
        .map_err(|_| ErroreArchivio)?;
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
        let conn = self.lock_conn();
        conn.execute(
            "INSERT INTO verified_relationships (id_a, id_b, offline_capable, updated_at)
             VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT(id_a, id_b) DO UPDATE SET
                 offline_capable = excluded.offline_capable,
                 updated_at = excluded.updated_at",
            params![id_a, id_b, i64::from(offline_capable), ora],
        )
        .map_err(|_| ErroreArchivio)?;
        Ok(())
    }

    fn declassa_relazioni_offline(
        &self,
        identita: &TacitusId,
        ora: i64,
    ) -> Result<(), ErroreArchivio> {
        let conn = self.lock_conn();
        conn.execute(
            "UPDATE verified_relationships
             SET offline_capable = 0, updated_at = ?2
             WHERE id_a = ?1 OR id_b = ?1",
            params![identita.as_str(), ora],
        )
        .map_err(|_| ErroreArchivio)?;
        Ok(())
    }

    fn rimuovi_relazione(
        &self,
        prima: &TacitusId,
        seconda: &TacitusId,
    ) -> Result<(), ErroreArchivio> {
        let (id_a, id_b) = canonical_pair(prima, seconda);
        let conn = self.lock_conn();
        conn.execute(
            "DELETE FROM verified_relationships WHERE id_a = ?1 AND id_b = ?2",
            params![id_a, id_b],
        )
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
        let conn = self.lock_conn();
        conn.execute(
            "INSERT INTO group_rooms (group_id, group_name, creator_id, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?4)
             ON CONFLICT(group_id) DO UPDATE SET
                 group_name = excluded.group_name,
                 updated_at = excluded.updated_at",
            params![group_id.as_str(), nome.as_str(), creatore_id.as_str(), ora],
        )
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
        let conn = self.lock_conn();
        conn.execute(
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
            params![
                group_id.as_str(),
                membro.tacitus_id.as_str(),
                membro.nickname,
                epoca,
                membro.firma,
                ora
            ],
        )
        .map_err(|_| ErroreArchivio)?;
        Ok(())
    }

    fn rimuovi_membro_gruppo(
        &self,
        group_id: &GroupId,
        tacitus_id: &TacitusId,
    ) -> Result<(), ErroreArchivio> {
        let conn = self.lock_conn();
        conn.execute(
            "DELETE FROM group_members WHERE group_id = ?1 AND tacitus_id = ?2",
            params![group_id.as_str(), tacitus_id.as_str()],
        )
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
        let conn = self.lock_conn();
        conn.execute(
            "INSERT INTO group_invites (
                 group_id, target_id, group_name, creator_id, creator_nickname,
                 creator_public_key, member_epoch, member_signature, created_at, expires_at
             )
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
             ON CONFLICT(group_id, target_id) DO UPDATE SET
                 group_name = excluded.group_name,
                 creator_nickname = excluded.creator_nickname,
                 creator_public_key = excluded.creator_public_key,
                 member_epoch = excluded.member_epoch,
                 member_signature = excluded.member_signature,
                 created_at = excluded.created_at,
                 expires_at = excluded.expires_at",
            params![
                invito.group_id.as_str(),
                invito.destinatario.as_str(),
                invito.nome.as_str(),
                invito.creatore_id.as_str(),
                invito.creatore_nickname,
                invito.creatore_chiave_pubblica,
                epoca,
                invito.firma,
                ora,
                expires_at
            ],
        )
        .map_err(|_| ErroreArchivio)?;
        Ok(())
    }

    fn rimuovi_invito_gruppo(
        &self,
        group_id: &GroupId,
        destinatario: &TacitusId,
    ) -> Result<(), ErroreArchivio> {
        let conn = self.lock_conn();
        conn.execute(
            "DELETE FROM group_invites WHERE group_id = ?1 AND target_id = ?2",
            params![group_id.as_str(), destinatario.as_str()],
        )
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
        let conn = self.lock_conn();
        conn.execute(
            "INSERT INTO group_revocations (group_id, target_id, epoch, revocation_signature, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5)
             ON CONFLICT(group_id, target_id) DO UPDATE SET
                 epoch = excluded.epoch,
                 revocation_signature = excluded.revocation_signature,
                 updated_at = excluded.updated_at
             WHERE excluded.epoch > group_revocations.epoch",
            params![
                group_id.as_str(),
                revoca.destinatario.as_str(),
                epoca,
                revoca.firma,
                ora
            ],
        )
        .map_err(|_| ErroreArchivio)?;
        Ok(())
    }

    fn rimuovi_stanza_gruppo(&self, group_id: &GroupId) -> Result<(), ErroreArchivio> {
        let conn = self.lock_conn();
        conn.execute(
            "DELETE FROM group_rooms WHERE group_id = ?1",
            params![group_id.as_str()],
        )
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
        let conn = self.lock_conn();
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
        let conn = self.lock_conn();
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
    ) -> EsitoAccodamentoOffline {
        let Some((kind, wire)) = OfflinePayloadWire::from_evento(evento) else {
            return EsitoAccodamentoOffline::PayloadTroppoGrande;
        };
        let Ok(payload_json) = serde_json::to_string(&wire) else {
            return EsitoAccodamentoOffline::PayloadTroppoGrande;
        };
        match self.enqueue_offline_raw(destinatario, kind, &payload_json, ora) {
            Ok((id, scaduti_rimossi)) => EsitoAccodamentoOffline::Accodato {
                id,
                scaduti_rimossi,
            },
            Err(ErroreStorage::QueueFull) => {
                EsitoAccodamentoOffline::CodaPiena { scaduti_rimossi: 0 }
            }
            Err(ErroreStorage::PayloadTooLarge) => EsitoAccodamentoOffline::PayloadTroppoGrande,
            Err(_) => EsitoAccodamentoOffline::CodaPiena { scaduti_rimossi: 0 },
        }
    }

    fn drena_coda_offline(
        &self,
        destinatario: &TacitusId,
        ora: i64,
    ) -> (Vec<VoceCodaOffline>, usize) {
        drena_filtrato(self, destinatario, None, ora)
    }

    fn drena_coda_gruppo(
        &self,
        destinatario: &TacitusId,
        group_id: &GroupId,
        ora: i64,
    ) -> (Vec<VoceCodaOffline>, usize) {
        drena_filtrato(self, destinatario, Some(group_id.as_str()), ora)
    }

    fn conferma_consegna_coda(&self, id: i64) -> bool {
        self.delete_offline_item(id).unwrap_or(false)
    }

    fn rimuovi_coda_per_blocco(&self, prima: &TacitusId, seconda: &TacitusId) -> usize {
        let mut conn = self.lock_conn();
        let Ok(tx) = conn.transaction() else {
            return 0;
        };
        let da_rimuovere = {
            let Ok(mut stmt) = tx.prepare(
                "SELECT id, recipient_id, payload_json
                 FROM offline_queue
                 WHERE recipient_id IN (?1, ?2)",
            ) else {
                return 0;
            };
            let Ok(rows) = stmt.query_map(params![prima.as_str(), seconda.as_str()], |row| {
                Ok((
                    row.get::<_, i64>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                ))
            }) else {
                return 0;
            };
            let mut ids = Vec::new();
            for row in rows.flatten() {
                let (id, rec, payload_json) = row;
                if let Ok(wire) = serde_json::from_str::<OfflinePayloadWire>(&payload_json) {
                    let sender = wire.sender_id();
                    if (rec == prima.as_str() && sender == Some(seconda.as_str()))
                        || (rec == seconda.as_str() && sender == Some(prima.as_str()))
                    {
                        ids.push(id);
                    }
                }
            }
            ids
        };
        let mut rimossi = 0;
        for id in da_rimuovere {
            if let Ok(n) = tx.execute("DELETE FROM offline_queue WHERE id = ?1", params![id]) {
                rimossi += n;
            }
        }
        let _ = tx.commit();
        rimossi
    }

    fn rimuovi_coda_destinatario(&self, destinatario: &TacitusId) -> usize {
        let conn = self.lock_conn();
        conn.execute(
            "DELETE FROM offline_queue WHERE recipient_id = ?1",
            params![destinatario.as_str()],
        )
        .unwrap_or(0)
    }

    fn rimuovi_invito_accodato(&self, destinatario: &TacitusId, group_id: &GroupId) -> usize {
        let mut conn = self.lock_conn();
        let Ok(tx) = conn.transaction() else {
            return 0;
        };
        let da_rimuovere = {
            let Ok(mut stmt) = tx.prepare(
                "SELECT id, payload_json FROM offline_queue WHERE recipient_id = ?1 AND kind = 'control'",
            ) else {
                return 0;
            };
            let Ok(rows) = stmt.query_map(params![destinatario.as_str()], |row| {
                Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?))
            }) else {
                return 0;
            };
            let mut ids = Vec::new();
            for row in rows.flatten() {
                let (id, payload_json) = row;
                if let Ok(wire) = serde_json::from_str::<OfflinePayloadWire>(&payload_json)
                    && wire.is_invite_for_group(group_id.as_str())
                {
                    ids.push(id);
                }
            }
            ids
        };
        let mut rimossi = 0;
        for id in da_rimuovere {
            if let Ok(n) = tx.execute("DELETE FROM offline_queue WHERE id = ?1", params![id]) {
                rimossi += n;
            }
        }
        let _ = tx.commit();
        rimossi
    }

    fn pulisci_scadenze(&self, ora: i64) -> (usize, Vec<(GroupId, TacitusId)>) {
        self.purge_expired_detailed(ora).unwrap_or((0, Vec::new()))
    }

    fn conteggio_coda_offline(&self) -> usize {
        self.count_offline_queue().unwrap_or(0)
    }
}

fn drena_filtrato(
    store: &SqliteStore,
    destinatario: &TacitusId,
    solo_gruppo: Option<&str>,
    ora: i64,
) -> (Vec<VoceCodaOffline>, usize) {
    let mut conn = store.lock_conn();
    let Ok(tx) = conn.transaction() else {
        return (Vec::new(), 0);
    };
    let scaduti = tx
        .execute(
            "DELETE FROM offline_queue WHERE recipient_id = ?1 AND expires_at <= ?2",
            params![destinatario.as_str(), ora],
        )
        .unwrap_or(0);
    let mut voci = Vec::new();
    let mut corrotti = Vec::new();
    {
        let Ok(mut stmt) = tx.prepare(
            "SELECT id, payload_json FROM offline_queue WHERE recipient_id = ?1 ORDER BY id ASC",
        ) else {
            return (Vec::new(), scaduti);
        };
        let Ok(rows) = stmt.query_map(params![destinatario.as_str()], |row| {
            Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?))
        }) else {
            return (Vec::new(), scaduti);
        };
        for row in rows.flatten() {
            let (id, payload_json) = row;
            match serde_json::from_str::<OfflinePayloadWire>(&payload_json) {
                Ok(wire) => {
                    if let Some(gid_filter) = solo_gruppo
                        && wire.group_id() != Some(gid_filter)
                    {
                        continue;
                    }
                    if let Some(evento) = wire.into_evento() {
                        voci.push(VoceCodaOffline { id, evento });
                    } else {
                        corrotti.push(id);
                    }
                }
                Err(_) => corrotti.push(id),
            }
        }
    }
    for id in corrotti {
        let _ = tx.execute("DELETE FROM offline_queue WHERE id = ?1", params![id]);
    }
    let _ = tx.commit();
    (voci, scaduti)
}
