use std::str::FromStr;

use rusqlite::params;

use crate::{
    application::ports::archivio_relay::{ArchivioPush, ErroreArchivio, PushSubscriptionRecord},
    domain::identita::TacitusId,
};

use super::{ErroreStorage, SqliteStore, esegui_archivio};

pub const MAX_PUSH_SUBSCRIPTIONS_PER_IDENTITY: usize = 5;

impl SqliteStore {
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
        let mut conn = self.lock_writer()?;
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
        let mut conn = self.lock_writer()?;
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
        let mut conn = self.lock_writer()?;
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
        let conn = self.lock_reader()?;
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
        let conn = self.lock_reader()?;
        let total: i64 = conn.query_row("SELECT COUNT(*) FROM push_subscriptions", [], |row| {
            row.get(0)
        })?;
        Ok(total.max(0) as usize)
    }
}

impl ArchivioPush for SqliteStore {
    fn salva_sottoscrizione_push(
        &self,
        tacitus_id: &TacitusId,
        endpoint: &str,
        p256dh: &str,
        auth: &str,
        ora: i64,
    ) -> Result<usize, ErroreArchivio> {
        esegui_archivio("salva_sottoscrizione_push", || {
            Ok(self.upsert_push_subscription_at(tacitus_id, endpoint, p256dh, auth, ora)?)
        })
    }

    fn rimuovi_sottoscrizione_push(
        &self,
        tacitus_id: &TacitusId,
        endpoint: &str,
    ) -> Result<(bool, usize), ErroreArchivio> {
        esegui_archivio("rimuovi_sottoscrizione_push", || {
            Ok(self.delete_push_subscription(tacitus_id, endpoint)?)
        })
    }

    fn rimuovi_sottoscrizione_push_per_endpoint(
        &self,
        endpoint: &str,
    ) -> Result<(bool, usize), ErroreArchivio> {
        esegui_archivio("rimuovi_sottoscrizione_push_per_endpoint", || {
            Ok(self.delete_push_subscription_by_endpoint(endpoint)?)
        })
    }

    fn elenca_sottoscrizioni_push(
        &self,
        tacitus_id: &TacitusId,
    ) -> Result<Vec<PushSubscriptionRecord>, ErroreArchivio> {
        esegui_archivio("elenca_sottoscrizioni_push", || {
            Ok(self.list_push_subscriptions(tacitus_id)?)
        })
    }

    fn conta_iscrizioni_push(&self) -> Result<usize, ErroreArchivio> {
        esegui_archivio("conta_iscrizioni_push", || {
            Ok(self.count_push_subscriptions()?)
        })
    }
}
