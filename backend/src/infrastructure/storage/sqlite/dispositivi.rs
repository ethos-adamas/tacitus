use rusqlite::{Connection, OptionalExtension, params};

use crate::{
    application::ports::archivio_relay::{
        ArchivioDispositivi, ErroreArchivio, PairingPrekeyRecord,
    },
    domain::{
        dispositivi::{
            CertificatoDispositivo, DeviceId, MAX_PAIRING_PREKEY_BYTES,
            MAX_PAIRING_PREKEYS_PER_IDENTITY, PasskeyIdentita, RevocaDispositivo,
        },
        identita::TacitusId,
    },
};

use super::{ErroreOp, ErroreStorage, SqliteStore, esegui_archivio};

const MAX_PAIRING_PREKEYS_GLOBAL: usize = 10_000;

impl SqliteStore {
    /// Stores an ephemeral PQ pairing prekey bundle (max `8 KiB`, TTL `600 s`) with bounded per-identity and global caps.
    pub fn upsert_pairing_prekey(
        &self,
        tacitus_id: &TacitusId,
        device_id: &DeviceId,
        bundle_json: &str,
        commitment_hex: &str,
        ora: i64,
        expires_at: i64,
    ) -> Result<(), ErroreStorage> {
        if bundle_json.is_empty() || commitment_hex.is_empty() {
            return Err(ErroreStorage::InvalidData);
        }
        if bundle_json.len() > MAX_PAIRING_PREKEY_BYTES {
            return Err(ErroreStorage::PayloadTooLarge);
        }
        let mut conn = self.lock_writer()?;
        let tx = conn.transaction()?;
        tx.execute(
            "DELETE FROM pairing_prekeys WHERE tacitus_id = ?1 AND expires_at <= ?2",
            params![tacitus_id.as_str(), ora],
        )?;
        tx.execute(
            "INSERT INTO pairing_prekeys (
                 tacitus_id, device_id, bundle_json, commitment_hex, created_at, expires_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6)
             ON CONFLICT(tacitus_id, device_id) DO UPDATE SET
                 bundle_json = excluded.bundle_json,
                 commitment_hex = excluded.commitment_hex,
                 created_at = excluded.created_at,
                 expires_at = excluded.expires_at",
            params![
                tacitus_id.as_str(),
                device_id.as_str(),
                bundle_json,
                commitment_hex,
                ora,
                expires_at
            ],
        )?;
        let per_id_count: i64 = tx.query_row(
            "SELECT COUNT(*) FROM pairing_prekeys WHERE tacitus_id = ?1",
            params![tacitus_id.as_str()],
            |row| row.get(0),
        )?;
        if per_id_count as usize > MAX_PAIRING_PREKEYS_PER_IDENTITY {
            let excess = (per_id_count as usize) - MAX_PAIRING_PREKEYS_PER_IDENTITY;
            tx.execute(
                "DELETE FROM pairing_prekeys
                 WHERE rowid IN (
                     SELECT rowid FROM pairing_prekeys
                     WHERE tacitus_id = ?1
                     ORDER BY created_at ASC, rowid ASC
                     LIMIT ?2
                 )",
                params![tacitus_id.as_str(), excess as i64],
            )?;
        }
        let global_count: i64 =
            tx.query_row("SELECT COUNT(*) FROM pairing_prekeys", [], |row| row.get(0))?;
        if global_count as usize > MAX_PAIRING_PREKEYS_GLOBAL {
            tx.execute(
                "DELETE FROM pairing_prekeys WHERE expires_at <= ?1",
                params![ora],
            )?;
            let remaining: i64 =
                tx.query_row("SELECT COUNT(*) FROM pairing_prekeys", [], |row| row.get(0))?;
            if remaining as usize > MAX_PAIRING_PREKEYS_GLOBAL {
                let excess = (remaining as usize) - MAX_PAIRING_PREKEYS_GLOBAL;
                tx.execute(
                    "DELETE FROM pairing_prekeys
                     WHERE rowid IN (
                         SELECT rowid FROM pairing_prekeys
                         ORDER BY expires_at ASC, rowid ASC
                         LIMIT ?1
                     )",
                    params![excess as i64],
                )?;
            }
        }
        tx.commit()?;
        Ok(())
    }

    /// Reads an active (non-expired) PQ pairing prekey bundle using the non-blocking WAL reader connection.
    pub fn get_pairing_prekey(
        &self,
        tacitus_id: &TacitusId,
        device_id: &DeviceId,
        ora: i64,
    ) -> Result<Option<PairingPrekeyRecord>, ErroreStorage> {
        let conn = self.lock_reader()?;
        let mut stmt = conn.prepare_cached(
            "SELECT bundle_json, commitment_hex, expires_at
             FROM pairing_prekeys
             WHERE tacitus_id = ?1 AND device_id = ?2 AND expires_at > ?3",
        )?;
        let row = stmt
            .query_row(
                params![tacitus_id.as_str(), device_id.as_str(), ora],
                |row| {
                    Ok(PairingPrekeyRecord {
                        bundle_json: row.get(0)?,
                        commitment_hex: row.get(1)?,
                        expires_at: row.get(2)?,
                    })
                },
            )
            .optional()?;
        Ok(row)
    }

    /// Deletes a pairing prekey row for `(tacitus_id, device_id)`.
    pub fn delete_pairing_prekey(
        &self,
        tacitus_id: &TacitusId,
        device_id: &DeviceId,
    ) -> Result<(), ErroreStorage> {
        let conn = self.lock_writer()?;
        conn.execute(
            "DELETE FROM pairing_prekeys WHERE tacitus_id = ?1 AND device_id = ?2",
            params![tacitus_id.as_str(), device_id.as_str()],
        )?;
        Ok(())
    }
}

pub(super) fn salva_dispositivo_collegato_conn(
    conn: &Connection,
    tacitus_id: &TacitusId,
    certificato: &CertificatoDispositivo,
    ora: i64,
) -> Result<usize, ErroreOp> {
    let epoch = i64::try_from(certificato.epoch)?;
    let mut stmt = conn.prepare_cached(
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
             updated_at = excluded.updated_at
         WHERE excluded.epoch >= linked_devices.epoch",
    )?;
    let changed = stmt.execute(params![
        tacitus_id.as_str(),
        certificato.device_id.as_str(),
        &certificato.label,
        &certificato.device_public_key,
        epoch,
        certificato.autorizzazione.auth_kind(),
        certificato.autorizzazione.firma(),
        certificato.autorizzazione.authenticator_data(),
        certificato.autorizzazione.client_data_json(),
        ora
    ])?;
    Ok(changed)
}

pub(super) fn aggiorna_chiave_pubblica_dispositivo_conn(
    conn: &Connection,
    tacitus_id: &TacitusId,
    device_id: &DeviceId,
    device_public_key: &[u8],
    ora: i64,
) -> Result<(), ErroreOp> {
    let mut stmt = conn.prepare_cached(
        "UPDATE linked_devices
         SET device_public_key = ?3, updated_at = ?4
         WHERE tacitus_id = ?1 AND device_id = ?2 AND device_public_key != ?3",
    )?;
    stmt.execute(params![
        tacitus_id.as_str(),
        device_id.as_str(),
        device_public_key,
        ora
    ])?;
    Ok(())
}

pub(super) fn salva_pairing_key_bundle_conn(
    conn: &Connection,
    tacitus_id: &TacitusId,
    device_id: &DeviceId,
    key_bundle: &str,
    created_at: i64,
    expires_at: i64,
) -> Result<(), ErroreOp> {
    let mut stmt = conn.prepare_cached(
        "INSERT INTO pairing_key_bundles (tacitus_id, device_id, key_bundle, created_at, expires_at)
         VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT(tacitus_id, device_id) DO UPDATE SET
             key_bundle = excluded.key_bundle,
             created_at = excluded.created_at,
             expires_at = excluded.expires_at",
    )?;
    stmt.execute(params![
        tacitus_id.as_str(),
        device_id.as_str(),
        key_bundle,
        created_at,
        expires_at
    ])?;
    Ok(())
}

impl ArchivioDispositivi for SqliteStore {
    fn salva_passkey(
        &self,
        tacitus_id: &TacitusId,
        passkey: &PasskeyIdentita,
        ora: i64,
    ) -> Result<(), ErroreArchivio> {
        esegui_archivio("salva_passkey", || {
            let conn = self.lock_writer()?;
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
                    passkey.credential_id(),
                    passkey.public_key(),
                    passkey.rp_id(),
                    ora
                ],
            )?;
            Ok(())
        })
    }

    fn salva_dispositivo_collegato(
        &self,
        tacitus_id: &TacitusId,
        certificato: &CertificatoDispositivo,
        ora: i64,
    ) -> Result<(), ErroreArchivio> {
        esegui_archivio("salva_dispositivo_collegato", || {
            let conn = self.lock_writer()?;
            salva_dispositivo_collegato_conn(&conn, tacitus_id, certificato, ora).map(|_| ())
        })
    }

    fn salva_dispositivo_con_pairing_bundle(
        &self,
        tacitus_id: &TacitusId,
        certificato: &CertificatoDispositivo,
        pairing_key_bundle: Option<(&str, i64)>,
        ora: i64,
    ) -> Result<(), ErroreArchivio> {
        esegui_archivio("salva_dispositivo_con_pairing_bundle", || {
            let conn = self.lock_writer()?;
            let tx = conn.unchecked_transaction()?;
            let updated = salva_dispositivo_collegato_conn(&tx, tacitus_id, certificato, ora)?;
            if updated > 0 {
                if let Some((key_bundle, expires_at)) = pairing_key_bundle {
                    salva_pairing_key_bundle_conn(
                        &tx,
                        tacitus_id,
                        &certificato.device_id,
                        key_bundle,
                        ora,
                        expires_at,
                    )?;
                }
                tx.execute(
                    "DELETE FROM pairing_prekeys WHERE tacitus_id = ?1 AND device_id = ?2",
                    params![tacitus_id.as_str(), certificato.device_id.as_str()],
                )?;
            }
            tx.commit()?;
            Ok(())
        })
    }

    fn aggiorna_chiave_pubblica_dispositivo(
        &self,
        tacitus_id: &TacitusId,
        device_id: &DeviceId,
        device_public_key: &[u8],
        ora: i64,
    ) -> Result<(), ErroreArchivio> {
        esegui_archivio("aggiorna_chiave_pubblica_dispositivo", || {
            let conn = self.lock_writer()?;
            aggiorna_chiave_pubblica_dispositivo_conn(
                &conn,
                tacitus_id,
                device_id,
                device_public_key,
                ora,
            )
        })
    }

    fn salva_revoca_dispositivo(
        &self,
        tacitus_id: &TacitusId,
        revoca: &RevocaDispositivo,
        ora: i64,
    ) -> Result<(), ErroreArchivio> {
        esegui_archivio("salva_revoca_dispositivo", || {
            let epoch = i64::try_from(revoca.epoch)?;
            let mut conn = self.lock_writer()?;
            let tx = conn.transaction()?;
            tx.execute(
                "DELETE FROM linked_devices WHERE tacitus_id = ?1 AND device_id = ?2 AND epoch <= ?3",
                params![tacitus_id.as_str(), revoca.target_device_id.as_str(), epoch],
            )?;
            tx.execute(
                "DELETE FROM pairing_key_bundles
                 WHERE tacitus_id = ?1 AND device_id = ?2
                   AND NOT EXISTS (
                       SELECT 1 FROM linked_devices
                       WHERE tacitus_id = ?1 AND device_id = ?2 AND epoch > ?3
                   )",
                params![tacitus_id.as_str(), revoca.target_device_id.as_str(), epoch],
            )?;
            tx.execute(
                "DELETE FROM pairing_prekeys
                 WHERE tacitus_id = ?1 AND device_id = ?2
                   AND NOT EXISTS (
                       SELECT 1 FROM linked_devices
                       WHERE tacitus_id = ?1 AND device_id = ?2 AND epoch > ?3
                   )",
                params![tacitus_id.as_str(), revoca.target_device_id.as_str(), epoch],
            )?;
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
                     updated_at = excluded.updated_at
                 WHERE excluded.epoch > device_revocations.epoch",
                params![
                    tacitus_id.as_str(),
                    revoca.target_device_id.as_str(),
                    epoch,
                    revoca.autorizzazione.auth_kind(),
                    revoca.autorizzazione.firma(),
                    revoca.autorizzazione.authenticator_data(),
                    revoca.autorizzazione.client_data_json(),
                    ora
                ],
            )?;
            tx.commit()?;
            Ok(())
        })
    }

    fn salva_pairing_key_bundle(
        &self,
        tacitus_id: &TacitusId,
        device_id: &DeviceId,
        key_bundle: &str,
        expires_at: i64,
    ) -> Result<(), ErroreArchivio> {
        esegui_archivio("salva_pairing_key_bundle", || {
            let now = Self::now_unix_secs();
            let conn = self.lock_writer()?;
            salva_pairing_key_bundle_conn(&conn, tacitus_id, device_id, key_bundle, now, expires_at)
        })
    }

    fn consuma_pairing_key_bundle(
        &self,
        tacitus_id: &TacitusId,
        device_id: &DeviceId,
        ora: i64,
    ) -> Result<Option<String>, ErroreArchivio> {
        esegui_archivio("consuma_pairing_key_bundle", || {
            let mut conn = self.lock_writer()?;
            let tx = conn.transaction()?;
            let row = tx
                .query_row(
                    "SELECT key_bundle, expires_at FROM pairing_key_bundles WHERE tacitus_id = ?1 AND device_id = ?2",
                    params![tacitus_id.as_str(), device_id.as_str()],
                    |row| Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?)),
                )
                .optional()?;
            tx.execute(
                "DELETE FROM pairing_key_bundles WHERE tacitus_id = ?1 AND device_id = ?2",
                params![tacitus_id.as_str(), device_id.as_str()],
            )?;
            tx.commit()?;
            Ok(row.and_then(|(bundle, expires_at)| (expires_at > ora).then_some(bundle)))
        })
    }

    fn leggi_pairing_key_bundle(
        &self,
        tacitus_id: &TacitusId,
        device_id: &DeviceId,
        ora: i64,
    ) -> Result<Option<String>, ErroreArchivio> {
        esegui_archivio("leggi_pairing_key_bundle", || {
            let conn = self.lock_reader()?;
            let mut stmt = conn.prepare_cached(
                "SELECT key_bundle FROM pairing_key_bundles
                 WHERE tacitus_id = ?1 AND device_id = ?2 AND expires_at > ?3",
            )?;
            let bundle = stmt
                .query_row(
                    params![tacitus_id.as_str(), device_id.as_str(), ora],
                    |row| row.get::<_, String>(0),
                )
                .optional()?;
            Ok(bundle)
        })
    }

    fn elimina_pairing_key_bundle_se_corrisponde(
        &self,
        tacitus_id: &TacitusId,
        device_id: &DeviceId,
        key_bundle: &str,
    ) -> Result<(), ErroreArchivio> {
        esegui_archivio("elimina_pairing_key_bundle_se_corrisponde", || {
            let conn = self.lock_writer()?;
            conn.execute(
                "DELETE FROM pairing_key_bundles
                 WHERE tacitus_id = ?1 AND device_id = ?2 AND key_bundle = ?3",
                params![tacitus_id.as_str(), device_id.as_str(), key_bundle],
            )?;
            Ok(())
        })
    }

    fn salva_pairing_prekey(
        &self,
        tacitus_id: &TacitusId,
        device_id: &DeviceId,
        bundle_json: &str,
        commitment_hex: &str,
        ora: i64,
        expires_at: i64,
    ) -> Result<(), ErroreArchivio> {
        esegui_archivio("salva_pairing_prekey", || {
            Ok(self.upsert_pairing_prekey(
                tacitus_id,
                device_id,
                bundle_json,
                commitment_hex,
                ora,
                expires_at,
            )?)
        })
    }

    fn leggi_pairing_prekey(
        &self,
        tacitus_id: &TacitusId,
        device_id: &DeviceId,
        ora: i64,
    ) -> Result<Option<PairingPrekeyRecord>, ErroreArchivio> {
        esegui_archivio("leggi_pairing_prekey", || {
            Ok(self.get_pairing_prekey(tacitus_id, device_id, ora)?)
        })
    }

    fn elimina_pairing_prekey(
        &self,
        tacitus_id: &TacitusId,
        device_id: &DeviceId,
    ) -> Result<(), ErroreArchivio> {
        esegui_archivio("elimina_pairing_prekey", || {
            Ok(self.delete_pairing_prekey(tacitus_id, device_id)?)
        })
    }
}
