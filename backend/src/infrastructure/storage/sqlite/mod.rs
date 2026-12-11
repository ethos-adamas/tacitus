mod coda_offline;
mod dispositivi;
mod gruppi;
mod hydration;
mod identita;
mod push;
mod relazioni;
mod schema;
#[cfg(test)]
mod tests;

use std::{
    collections::HashSet,
    fmt,
    path::Path,
    str::FromStr,
    sync::{
        Arc, Mutex, MutexGuard,
        atomic::{AtomicUsize, Ordering},
    },
    time::{SystemTime, UNIX_EPOCH},
};

use rusqlite::{Connection, params};

use crate::{
    application::ports::archivio_relay::{ArchivioRelay, ErroreArchivio, StatoPersistitoRelay},
    domain::{gruppi::GroupId, identita::TacitusId, relazioni::BLOCK_TOMBSTONE_TTL_SECS},
};

pub use coda_offline::{
    MAX_OFFLINE_CONTROL_PER_RECIPIENT, MAX_OFFLINE_MESSAGES_PER_RECIPIENT,
    MAX_OFFLINE_PAYLOAD_BYTES, OFFLINE_QUEUE_TTL_SECS, OfflineQueueEntry, QueueKind,
};
pub use gruppi::GROUP_INVITE_TTL_SECS;
pub use push::MAX_PUSH_SUBSCRIPTIONS_PER_IDENTITY;

use self::{
    hydration::{carica_identita_offline_tx, carica_stato_conn, prune_room_if_inactive_tx},
    schema::{SCHEMA_SQL, migra_schema_conn},
};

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

pub(super) enum ErroreOp {
    Storage(ErroreStorage),
    Sqlite(rusqlite::Error),
    Json(serde_json::Error),
    Int(std::num::TryFromIntError),
    Messaggio(&'static str),
}

impl fmt::Display for ErroreOp {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Storage(err) => err.fmt(formatter),
            Self::Sqlite(err) => write!(formatter, "errore sqlite: {err}"),
            Self::Json(err) => write!(formatter, "errore serializzazione json: {err}"),
            Self::Int(err) => write!(formatter, "errore conversione intero: {err}"),
            Self::Messaggio(msg) => formatter.write_str(msg),
        }
    }
}

impl From<ErroreStorage> for ErroreOp {
    fn from(err: ErroreStorage) -> Self {
        Self::Storage(err)
    }
}

impl From<rusqlite::Error> for ErroreOp {
    fn from(err: rusqlite::Error) -> Self {
        Self::Sqlite(err)
    }
}

impl From<serde_json::Error> for ErroreOp {
    fn from(err: serde_json::Error) -> Self {
        Self::Json(err)
    }
}

impl From<std::num::TryFromIntError> for ErroreOp {
    fn from(err: std::num::TryFromIntError) -> Self {
        Self::Int(err)
    }
}

fn errore_archivio(operazione: &'static str, err: impl fmt::Display) -> ErroreArchivio {
    let dettaglio = err.to_string();
    tracing::error!(
        evento = "errore_archivio_sqlite",
        operazione,
        dettaglio = %dettaglio
    );
    ErroreArchivio::new(operazione, dettaglio)
}

pub(super) fn esegui_archivio<T>(
    operazione: &'static str,
    op: impl FnOnce() -> Result<T, ErroreOp>,
) -> Result<T, ErroreArchivio> {
    op().map_err(|err| errore_archivio(operazione, err))
}

/// Thread-safe SQLite store backing offline delivery, persistent relationships, groups, blocks, and push subscriptions.
#[derive(Clone)]
pub struct SqliteStore {
    pub(super) conn: Arc<Mutex<Connection>>,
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

    /// Opens an in-memory SQLite store (convenience alias for `SqliteStore::open(None)`).
    pub fn in_memory() -> Result<Self, ErroreStorage> {
        Self::open(None)
    }

    pub fn now_unix_secs() -> i64 {
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_secs() as i64
    }

    pub(super) fn lock_conn(&self) -> Result<MutexGuard<'_, Connection>, ErroreStorage> {
        self.conn.lock().map_err(|_| ErroreStorage::LockAvvelenato)
    }

    pub(super) fn update_queue_depth(
        &self,
        _conn: &Connection,
        added: usize,
        removed: usize,
    ) -> usize {
        let prev = self.queue_depth.load(Ordering::Relaxed);
        let next = prev.saturating_add(added).saturating_sub(removed);
        self.queue_depth.store(next, Ordering::Release);
        next
    }

    /// Returns the committed `offline_queue` row count tracked across SQLite mutations without issuing a `COUNT(*)` query.
    pub fn cached_offline_queue_depth(&self) -> usize {
        self.queue_depth.load(Ordering::Acquire)
    }

    /// Purges expired `offline_queue` rows, expired `group_invites`, and newly-empty groups; returns `(expired_queue_count, expired_invites)`.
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
}

impl ArchivioRelay for SqliteStore {
    fn carica_stato(&self, ora: i64) -> Result<(StatoPersistitoRelay, usize), ErroreArchivio> {
        esegui_archivio("carica_stato", || {
            let (expired_queue, _) = self.purge_expired_detailed(ora)?;
            let mut conn = self.lock_conn()?;
            let stato = carica_stato_conn(&mut conn, ora)?;
            Ok((stato, expired_queue))
        })
    }

    fn pulisci_scadenze_dettagliato(
        &self,
        ora: i64,
    ) -> Result<(usize, Vec<(GroupId, TacitusId)>), ErroreArchivio> {
        esegui_archivio("pulisci_scadenze_dettagliato", || {
            Ok(self.purge_expired_detailed(ora)?)
        })
    }

    fn conta_coda_offline(&self) -> Result<usize, ErroreArchivio> {
        Ok(self.cached_offline_queue_depth())
    }
}
