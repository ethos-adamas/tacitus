use rusqlite::{OptionalExtension, params};

use crate::domain::{identita::TacitusId, relay::MAX_SYNC_BLOB_BYTES};

use super::{ErroreStorage, SqliteStore};

pub const MAX_SYNC_STORE_BYTES: usize = 256 * 1024 * 1024;

impl SqliteStore {
    /// Stores an encrypted multi-device sync blob enforcing per-blob (`<= 5 MiB`) and global (`<= 256 MiB`, LRU-evicting oldest) caps.
    pub fn salva_sync_blob(
        &self,
        blob_id: &str,
        uploader_id: &TacitusId,
        ciphertext: &[u8],
        now: i64,
        expires_at: i64,
    ) -> Result<(), ErroreStorage> {
        self.salva_sync_blob_con_cap(
            blob_id,
            uploader_id,
            ciphertext,
            now,
            expires_at,
            MAX_SYNC_STORE_BYTES,
        )
    }

    /// Stores an encrypted sync blob with an explicit global store byte cap, purging expired rows
    /// first and evicting the oldest blobs (LRU by `created_at, seq`) when space is needed.
    pub fn salva_sync_blob_con_cap(
        &self,
        blob_id: &str,
        uploader_id: &TacitusId,
        ciphertext: &[u8],
        now: i64,
        expires_at: i64,
        max_store_bytes: usize,
    ) -> Result<(), ErroreStorage> {
        if blob_id.is_empty()
            || blob_id.len() > 128
            || !blob_id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
        {
            return Err(ErroreStorage::InvalidData);
        }
        if ciphertext.is_empty() {
            return Err(ErroreStorage::InvalidData);
        }
        if ciphertext.len() > MAX_SYNC_BLOB_BYTES || ciphertext.len() > max_store_bytes {
            return Err(ErroreStorage::PayloadTooLarge);
        }
        if expires_at <= now {
            return Err(ErroreStorage::InvalidData);
        }

        let mut conn = self.lock_writer()?;
        let tx = conn.transaction()?;
        tx.execute(
            "DELETE FROM sync_blobs WHERE expires_at <= ?1",
            params![now],
        )?;
        let mut current_total: usize = {
            let sum: i64 = tx.query_row(
                "SELECT COALESCE(SUM(size_bytes), 0) FROM sync_blobs",
                [],
                |row| row.get(0),
            )?;
            sum.max(0) as usize
        };

        while current_total.saturating_add(ciphertext.len()) > max_store_bytes {
            let candidates: Vec<(i64, usize)> = {
                let mut stmt = tx.prepare_cached(
                    "SELECT seq, size_bytes FROM sync_blobs ORDER BY created_at ASC, seq ASC LIMIT 64",
                )?;
                let rows = stmt.query_map([], |row| {
                    let seq: i64 = row.get(0)?;
                    let size: i64 = row.get(1)?;
                    Ok((seq, size.max(0) as usize))
                })?;
                rows.collect::<Result<Vec<_>, _>>()?
            };
            if candidates.is_empty() {
                break;
            }
            let mut del_stmt = tx.prepare_cached("DELETE FROM sync_blobs WHERE seq = ?1")?;
            for (seq, size_bytes) in candidates {
                del_stmt.execute(params![seq])?;
                current_total = current_total.saturating_sub(size_bytes);
                if current_total.saturating_add(ciphertext.len()) <= max_store_bytes {
                    break;
                }
            }
        }

        tx.execute(
            "INSERT INTO sync_blobs (blob_id, uploader_id, ciphertext, size_bytes, created_at, expires_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![
                blob_id,
                uploader_id.as_str(),
                ciphertext,
                ciphertext.len() as i64,
                now,
                expires_at
            ],
        )?;
        tx.commit()?;
        Ok(())
    }

    /// Reads an encrypted sync blob via the dedicated read-only WAL connection ONLY if it belongs
    /// to `requester_id` and has not expired.
    pub fn leggi_sync_blob(
        &self,
        blob_id: &str,
        requester_id: &TacitusId,
        now: i64,
    ) -> Result<Option<Vec<u8>>, ErroreStorage> {
        if blob_id.is_empty() || blob_id.len() > 128 {
            return Ok(None);
        }
        let conn = self.lock_reader()?;
        let mut stmt = conn.prepare_cached(
            "SELECT ciphertext FROM sync_blobs WHERE blob_id = ?1 AND uploader_id = ?2 AND expires_at > ?3",
        )?;
        let blob: Option<Vec<u8>> = stmt
            .query_row(params![blob_id, requester_id.as_str(), now], |row| {
                row.get(0)
            })
            .optional()?;
        Ok(blob)
    }

    /// Purges all expired sync blobs (`expires_at <= now`) and returns the number of deleted rows.
    pub fn pulisci_sync_blobs_scaduti(&self, now: i64) -> Result<usize, ErroreStorage> {
        let conn = self.lock_writer()?;
        let deleted = conn.execute(
            "DELETE FROM sync_blobs WHERE expires_at <= ?1",
            params![now],
        )?;
        Ok(deleted)
    }
}
