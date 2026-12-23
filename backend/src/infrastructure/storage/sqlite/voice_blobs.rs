use rusqlite::{OptionalExtension, params};

use crate::domain::relay::MAX_VOICE_BLOB_BYTES;

use super::{ErroreStorage, SqliteStore};

pub const MAX_VOICE_STORE_BYTES: usize = 256 * 1024 * 1024;

impl SqliteStore {
    /// Stores an encrypted voice blob enforcing per-blob (`<= 2 MiB`) and global (`<= 256 MiB`) caps.
    pub fn salva_voice_blob(
        &self,
        blob_id: &str,
        ciphertext: &[u8],
        now: i64,
        expires_at: i64,
    ) -> Result<(), ErroreStorage> {
        self.salva_voice_blob_con_cap(blob_id, ciphertext, now, expires_at, MAX_VOICE_STORE_BYTES)
    }

    /// Stores an encrypted voice blob with an explicit global store byte cap (purging expired blobs first).
    pub fn salva_voice_blob_con_cap(
        &self,
        blob_id: &str,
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
        if ciphertext.len() > MAX_VOICE_BLOB_BYTES {
            return Err(ErroreStorage::PayloadTooLarge);
        }
        if expires_at <= now {
            return Err(ErroreStorage::InvalidData);
        }

        let mut conn = self.lock_writer()?;
        let tx = conn.transaction()?;
        tx.execute(
            "DELETE FROM voice_blobs WHERE expires_at <= ?1",
            params![now],
        )?;
        let current_total: i64 = tx.query_row(
            "SELECT COALESCE(SUM(size_bytes), 0) FROM voice_blobs",
            [],
            |row| row.get(0),
        )?;
        let current_total = current_total.max(0) as usize;
        if current_total.saturating_add(ciphertext.len()) > max_store_bytes {
            tx.commit()?;
            return Err(ErroreStorage::VoiceStoreFull);
        }
        tx.execute(
            "INSERT INTO voice_blobs (blob_id, ciphertext, size_bytes, created_at, expires_at)
             VALUES (?1, ?2, ?3, ?4, ?5)",
            params![
                blob_id,
                ciphertext,
                ciphertext.len() as i64,
                now,
                expires_at
            ],
        )?;
        tx.commit()?;
        Ok(())
    }

    /// Reads an encrypted voice blob via the dedicated read-only WAL connection if it has not expired.
    pub fn leggi_voice_blob(
        &self,
        blob_id: &str,
        now: i64,
    ) -> Result<Option<Vec<u8>>, ErroreStorage> {
        if blob_id.is_empty() || blob_id.len() > 128 {
            return Ok(None);
        }
        let conn = self.lock_reader()?;
        let mut stmt = conn.prepare_cached(
            "SELECT ciphertext FROM voice_blobs WHERE blob_id = ?1 AND expires_at > ?2",
        )?;
        let blob: Option<Vec<u8>> = stmt
            .query_row(params![blob_id, now], |row| row.get(0))
            .optional()?;
        Ok(blob)
    }

    /// Purges all expired voice blobs (`expires_at <= now`) and returns the number of deleted rows.
    pub fn pulisci_voice_blobs_scaduti(&self, now: i64) -> Result<usize, ErroreStorage> {
        let conn = self.lock_writer()?;
        let deleted = conn.execute(
            "DELETE FROM voice_blobs WHERE expires_at <= ?1",
            params![now],
        )?;
        Ok(deleted)
    }
}
