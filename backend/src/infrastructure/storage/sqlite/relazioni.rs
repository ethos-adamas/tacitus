use rusqlite::{Connection, params};

use crate::{
    application::ports::archivio_relay::{ArchivioRelazioni, ErroreArchivio},
    domain::{
        identita::TacitusId,
        relazioni::{BLOCK_TOMBSTONE_TTL_SECS, Blocco, CONTACT_REQUEST_TTL_SECS},
    },
};

use super::{ErroreOp, SqliteStore, esegui_archivio};

fn canonical_pair<'a>(prima: &'a TacitusId, seconda: &'a TacitusId) -> (&'a str, &'a str) {
    if prima <= seconda {
        (prima.as_str(), seconda.as_str())
    } else {
        (seconda.as_str(), prima.as_str())
    }
}

pub(super) fn unisci_blocchi_attivi_conn(
    conn: &Connection,
    da: &TacitusId,
    blocchi: &[Blocco],
    ora: i64,
) -> Result<(), ErroreOp> {
    let cutoff = ora
        .checked_sub(BLOCK_TOMBSTONE_TTL_SECS)
        .unwrap_or(i64::MIN);
    conn.execute(
        "DELETE FROM block_tombstones WHERE blocker_id = ?1 AND unblocked_at <= ?2",
        params![da.as_str(), cutoff],
    )?;
    let mut stmt = conn.prepare_cached(
        "INSERT OR IGNORE INTO blocks (from_id, to_id)
         SELECT ?1, ?2
         WHERE NOT EXISTS (
             SELECT 1 FROM block_tombstones
             WHERE blocker_id = ?1 AND blocked_id = ?2
         )",
    )?;
    for blocco in blocchi {
        if &blocco.da == da {
            stmt.execute(params![blocco.da.as_str(), blocco.verso.as_str()])?;
        }
    }
    Ok(())
}

pub(super) fn declassa_relazioni_offline_conn(
    conn: &Connection,
    identita: &TacitusId,
    ora: i64,
) -> Result<(), ErroreOp> {
    let mut stmt = conn.prepare_cached(
        "UPDATE verified_relationships
         SET offline_capable = 0, updated_at = ?2
         WHERE id_a = ?1 OR id_b = ?1",
    )?;
    stmt.execute(params![identita.as_str(), ora])?;
    Ok(())
}

pub(super) fn rimuovi_relazione_conn(
    conn: &Connection,
    prima: &TacitusId,
    seconda: &TacitusId,
) -> Result<(), ErroreOp> {
    let (id_a, id_b) = canonical_pair(prima, seconda);
    let mut stmt =
        conn.prepare_cached("DELETE FROM verified_relationships WHERE id_a = ?1 AND id_b = ?2")?;
    stmt.execute(params![id_a, id_b])?;
    Ok(())
}

impl ArchivioRelazioni for SqliteStore {
    fn unisci_blocchi_attivi(
        &self,
        da: &TacitusId,
        blocchi: &[Blocco],
        ora: i64,
    ) -> Result<(), ErroreArchivio> {
        esegui_archivio("unisci_blocchi_attivi", || {
            let mut conn = self.lock_writer()?;
            let tx = conn.transaction()?;
            unisci_blocchi_attivi_conn(&tx, da, blocchi, ora)?;
            tx.commit()?;
            Ok(())
        })
    }

    fn aggiungi_blocco(&self, blocco: &Blocco) -> Result<(), ErroreArchivio> {
        esegui_archivio("aggiungi_blocco", || {
            let mut conn = self.lock_writer()?;
            let tx = conn.transaction()?;
            {
                let mut stmt = tx.prepare_cached(
                    "INSERT OR IGNORE INTO blocks (from_id, to_id) VALUES (?1, ?2)",
                )?;
                stmt.execute(params![blocco.da.as_str(), blocco.verso.as_str()])?;
            }
            {
                let mut stmt = tx.prepare_cached(
                    "DELETE FROM block_tombstones WHERE blocker_id = ?1 AND blocked_id = ?2",
                )?;
                stmt.execute(params![blocco.da.as_str(), blocco.verso.as_str()])?;
            }
            tx.commit()?;
            Ok(())
        })
    }

    fn rimuovi_blocco_con_tombstone(
        &self,
        blocco: &Blocco,
        ora: i64,
    ) -> Result<(), ErroreArchivio> {
        esegui_archivio("rimuovi_blocco_con_tombstone", || {
            let mut conn = self.lock_writer()?;
            let tx = conn.transaction()?;
            {
                let mut stmt =
                    tx.prepare_cached("DELETE FROM blocks WHERE from_id = ?1 AND to_id = ?2")?;
                stmt.execute(params![blocco.da.as_str(), blocco.verso.as_str()])?;
            }
            {
                let mut stmt = tx.prepare_cached(
                    "INSERT INTO block_tombstones (blocker_id, blocked_id, unblocked_at)
                     VALUES (?1, ?2, ?3)
                     ON CONFLICT(blocker_id, blocked_id) DO UPDATE SET unblocked_at = excluded.unblocked_at",
                )?;
                stmt.execute(params![blocco.da.as_str(), blocco.verso.as_str(), ora])?;
            }
            tx.commit()?;
            Ok(())
        })
    }

    fn salva_relazione(
        &self,
        prima: &TacitusId,
        seconda: &TacitusId,
        offline_capable: bool,
        ora: i64,
    ) -> Result<(), ErroreArchivio> {
        esegui_archivio("salva_relazione", || {
            let (id_a, id_b) = canonical_pair(prima, seconda);
            let conn = self.lock_writer()?;
            let mut stmt = conn.prepare_cached(
                "INSERT INTO verified_relationships (id_a, id_b, offline_capable, updated_at)
                 VALUES (?1, ?2, ?3, ?4)
                 ON CONFLICT(id_a, id_b) DO UPDATE SET
                     offline_capable = excluded.offline_capable,
                     updated_at = excluded.updated_at",
            )?;
            stmt.execute(params![id_a, id_b, i64::from(offline_capable), ora])?;
            Ok(())
        })
    }

    fn declassa_relazioni_offline(
        &self,
        identita: &TacitusId,
        ora: i64,
    ) -> Result<(), ErroreArchivio> {
        esegui_archivio("declassa_relazioni_offline", || {
            let conn = self.lock_writer()?;
            declassa_relazioni_offline_conn(&conn, identita, ora)
        })
    }

    fn rimuovi_relazione(
        &self,
        prima: &TacitusId,
        seconda: &TacitusId,
    ) -> Result<(), ErroreArchivio> {
        esegui_archivio("rimuovi_relazione", || {
            let conn = self.lock_writer()?;
            rimuovi_relazione_conn(&conn, prima, seconda)
        })
    }

    fn salva_richiesta_contatto(
        &self,
        mittente: &TacitusId,
        destinatario: &TacitusId,
        mittente_nickname: &str,
        ora: i64,
    ) -> Result<(), ErroreArchivio> {
        esegui_archivio("salva_richiesta_contatto", || {
            let expires_at = ora.saturating_add(CONTACT_REQUEST_TTL_SECS);
            let conn = self.lock_writer()?;
            let mut stmt = conn.prepare_cached(
                "INSERT INTO contact_requests (from_id, to_id, from_nickname, created_at, expires_at)
                 VALUES (?1, ?2, ?3, ?4, ?5)
                 ON CONFLICT(from_id, to_id) DO UPDATE SET
                     from_nickname = excluded.from_nickname,
                     expires_at = excluded.expires_at",
            )?;
            stmt.execute(params![
                mittente.as_str(),
                destinatario.as_str(),
                mittente_nickname,
                ora,
                expires_at
            ])?;
            Ok(())
        })
    }

    fn rimuovi_richiesta_contatto(
        &self,
        mittente: &TacitusId,
        destinatario: &TacitusId,
    ) -> Result<(), ErroreArchivio> {
        esegui_archivio("rimuovi_richiesta_contatto", || {
            let conn = self.lock_writer()?;
            let mut stmt = conn
                .prepare_cached("DELETE FROM contact_requests WHERE from_id = ?1 AND to_id = ?2")?;
            stmt.execute(params![mittente.as_str(), destinatario.as_str()])?;
            Ok(())
        })
    }

    fn rimuovi_richieste_contatto_per_coppia(
        &self,
        prima: &TacitusId,
        seconda: &TacitusId,
    ) -> Result<(), ErroreArchivio> {
        esegui_archivio("rimuovi_richieste_contatto_per_coppia", || {
            let conn = self.lock_writer()?;
            let mut stmt = conn.prepare_cached(
                "DELETE FROM contact_requests
                 WHERE (from_id = ?1 AND to_id = ?2) OR (from_id = ?2 AND to_id = ?1)",
            )?;
            stmt.execute(params![prima.as_str(), seconda.as_str()])?;
            Ok(())
        })
    }
}
