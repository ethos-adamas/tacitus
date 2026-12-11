use rusqlite::{Connection, OptionalExtension, params};

use crate::{
    application::ports::archivio_relay::{ArchivioIdentita, ErroreArchivio, MetaIdentita},
    domain::identita::TacitusId,
};

use super::{ErroreOp, SqliteStore, esegui_archivio};

pub(super) fn salva_meta_identita_conn(
    conn: &Connection,
    tacitus_id: &TacitusId,
    nickname: &str,
    identity_nickname: &str,
    public_key: &[u8],
    features_json: &str,
    ora: i64,
) -> Result<(), ErroreOp> {
    let mut stmt = conn.prepare_cached(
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
    )?;
    stmt.execute(params![
        tacitus_id.as_str(),
        nickname,
        identity_nickname,
        public_key,
        features_json,
        ora
    ])?;
    Ok(())
}

impl ArchivioIdentita for SqliteStore {
    fn salva_meta_identita_completa(
        &self,
        tacitus_id: &TacitusId,
        nickname: &str,
        identity_nickname: &str,
        public_key: &[u8],
        features: &[String],
        ora: i64,
    ) -> Result<(), ErroreArchivio> {
        esegui_archivio("salva_meta_identita_completa", || {
            let features_json = serde_json::to_string(features)?;
            let conn = self.lock_writer()?;
            salva_meta_identita_conn(
                &conn,
                tacitus_id,
                nickname,
                identity_nickname,
                public_key,
                &features_json,
                ora,
            )
        })
    }

    fn aggiorna_nickname_identita(
        &self,
        tacitus_id: &TacitusId,
        nickname: &str,
        updated_at: u64,
        ora: i64,
    ) -> Result<(), ErroreArchivio> {
        esegui_archivio("aggiorna_nickname_identita", || {
            let updated_at_i64 = i64::try_from(updated_at)?;
            let mut conn = self.lock_writer()?;
            let tx = conn.transaction()?;
            {
                let mut stmt = tx.prepare_cached(
                    "UPDATE identities_meta
                     SET nickname = ?2, nickname_updated_at = ?3, updated_at = ?4
                     WHERE tacitus_id = ?1",
                )?;
                stmt.execute(params![tacitus_id.as_str(), nickname, updated_at_i64, ora])?;
            }
            {
                let mut stmt = tx.prepare_cached(
                    "UPDATE contact_requests SET from_nickname = ?2 WHERE from_id = ?1",
                )?;
                stmt.execute(params![tacitus_id.as_str(), nickname])?;
            }
            {
                let mut stmt = tx.prepare_cached(
                    "UPDATE group_members SET nickname = ?2, updated_at = ?3 WHERE tacitus_id = ?1",
                )?;
                stmt.execute(params![tacitus_id.as_str(), nickname, ora])?;
            }
            {
                let mut stmt = tx.prepare_cached(
                    "UPDATE group_invites
                     SET creator_identity_nickname = COALESCE(creator_identity_nickname, creator_nickname),
                         creator_nickname = ?2
                     WHERE creator_id = ?1",
                )?;
                stmt.execute(params![tacitus_id.as_str(), nickname])?;
            }
            tx.commit()?;
            Ok(())
        })
    }

    fn leggi_meta_identita(
        &self,
        tacitus_id: &TacitusId,
    ) -> Result<Option<MetaIdentita>, ErroreArchivio> {
        esegui_archivio("leggi_meta_identita", || {
            let conn = self.lock_reader()?;
            let mut stmt = conn.prepare_cached(
                "SELECT nickname, COALESCE(identity_nickname, nickname), nickname_updated_at, public_key, features_json
                 FROM identities_meta
                 WHERE tacitus_id = ?1",
            )?;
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
                .optional()?;
            let Some((nickname, identity_nickname, updated_at_raw, public_key, features_json)) =
                row
            else {
                return Ok(None);
            };
            let features: Vec<String> = serde_json::from_str(&features_json)?;
            let nickname_updated_at = u64::try_from(updated_at_raw.max(0)).unwrap_or(0);
            Ok(Some(MetaIdentita {
                tacitus_id: tacitus_id.clone(),
                nickname,
                identity_nickname,
                nickname_updated_at,
                public_key,
                features,
            }))
        })
    }
}
