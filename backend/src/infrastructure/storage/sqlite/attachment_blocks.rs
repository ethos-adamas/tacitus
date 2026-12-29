use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use rusqlite::{OptionalExtension, params};
use sha2::{Digest, Sha256};

use super::{ErroreStorage, SqliteStore};
use crate::domain::relay::{ATTACHMENT_BLOCK_TTL_SECS, MAX_ATTACHMENT_BLOCK_BYTES};

const MAX_STORE_BYTES: i64 = 128 * 1024 * 1024;
const MAX_BLOCKS: i64 = 4096;

impl SqliteStore {
    /// The digest identifies a randomly encrypted block. No sender, recipient,
    /// filename or links between blocks are needed to resume a transfer.
    pub fn salva_blocco_allegato(
        &self,
        digest: &str,
        ciphertext: &[u8],
        now: i64,
    ) -> Result<(), ErroreStorage> {
        self.salva_blocco_con_limite(digest, ciphertext, now, MAX_STORE_BYTES)
    }

    fn salva_blocco_con_limite(
        &self,
        digest: &str,
        ciphertext: &[u8],
        now: i64,
        max_bytes: i64,
    ) -> Result<(), ErroreStorage> {
        if ciphertext.len() > MAX_ATTACHMENT_BLOCK_BYTES {
            return Err(ErroreStorage::PayloadTooLarge);
        }
        if ciphertext.len() <= 16 || URL_SAFE_NO_PAD.encode(Sha256::digest(ciphertext)) != digest {
            return Err(ErroreStorage::InvalidData);
        }
        let mut conn = self.lock_writer()?;
        let tx = conn.transaction()?;
        tx.execute(
            "DELETE FROM attachment_blocks WHERE expires_at <= ?1",
            [now],
        )?;
        // A retry after a lost response never consumes more quota or extends retention.
        if tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM attachment_blocks WHERE digest = ?1)",
            [digest],
            |row| row.get::<_, bool>(0),
        )? {
            tx.commit()?;
            return Ok(());
        }
        let (bytes, blocks): (i64, i64) = tx.query_row(
            "SELECT COALESCE(SUM(size_bytes), 0), COUNT(*) FROM attachment_blocks",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )?;
        if bytes.saturating_add(ciphertext.len() as i64) > max_bytes || blocks >= MAX_BLOCKS {
            tx.commit()?;
            return Err(ErroreStorage::AttachmentStoreFull);
        }
        tx.execute(
            "INSERT INTO attachment_blocks (digest, ciphertext, size_bytes, expires_at)
             VALUES (?1, ?2, ?3, ?4)",
            params![
                digest,
                ciphertext,
                ciphertext.len() as i64,
                now.saturating_add(ATTACHMENT_BLOCK_TTL_SECS)
            ],
        )?;
        tx.commit()?;
        Ok(())
    }

    pub fn leggi_blocco_allegato(
        &self,
        digest: &str,
        now: i64,
    ) -> Result<Option<Vec<u8>>, ErroreStorage> {
        Ok(self
            .lock_reader()?
            .query_row(
                "SELECT ciphertext FROM attachment_blocks WHERE digest = ?1 AND expires_at > ?2",
                params![digest, now],
                |row| row.get(0),
            )
            .optional()?)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn retry_non_rinnova_la_scadenza_e_la_quota_non_espelle_blocchi_attivi() {
        // Given
        let store = SqliteStore::in_memory().unwrap();
        let first = [1; 64];
        let second = [2; 64];
        let id = URL_SAFE_NO_PAD.encode(Sha256::digest(first));
        let next = URL_SAFE_NO_PAD.encode(Sha256::digest(second));
        store.salva_blocco_con_limite(&id, &first, 100, 64).unwrap();
        // When
        store.salva_blocco_con_limite(&id, &first, 200, 64).unwrap();
        assert_eq!(
            store.salva_blocco_con_limite(&next, &second, 200, 64),
            Err(ErroreStorage::AttachmentStoreFull)
        );
        // Then
        let expiry = 100 + ATTACHMENT_BLOCK_TTL_SECS;
        assert_eq!(
            store.leggi_blocco_allegato(&id, expiry - 1).unwrap(),
            Some(first.to_vec())
        );
        assert_eq!(store.leggi_blocco_allegato(&id, expiry).unwrap(), None);
        store
            .salva_blocco_con_limite(&next, &second, expiry, 64)
            .unwrap();
        assert_eq!(
            store.leggi_blocco_allegato(&next, expiry).unwrap(),
            Some(second.to_vec())
        );
    }
}
