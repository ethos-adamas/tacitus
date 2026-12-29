use rusqlite::params;

use crate::{
    application::ports::archivio_relay::{
        ArchivioGruppi, ErroreArchivio, InvitoGruppoPersistito, MembroGruppoPersistito,
    },
    domain::{
        gruppi::{GroupId, NomeGruppo, RevocaGruppo},
        identita::TacitusId,
    },
};

use super::{ErroreStorage, SqliteStore, esegui_archivio};

pub const GROUP_INVITE_TTL_SECS: i64 = 604_800;

fn annulla_inviti_emittente(
    tx: &rusqlite::Transaction<'_>,
    group_id: &GroupId,
    emittente: &TacitusId,
) -> Result<Vec<TacitusId>, ErroreStorage> {
    let mut stmt = tx.prepare_cached(
        "DELETE FROM offline_queue
         WHERE group_id = ?1 AND sender_id = ?2 AND kind = 'control'
           AND CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.type') END = 'group.invite.received'
         RETURNING recipient_id",
    )?;
    let mut non_consegnati = Vec::new();
    let mut rows = stmt.query(params![group_id.as_str(), emittente.as_str()])?;
    while let Some(row) = rows.next()? {
        let id: String = row.get(0)?;
        non_consegnati.push(id.parse().map_err(|_| ErroreStorage::InvalidData)?);
    }
    tx.execute(
        "DELETE FROM group_invites WHERE group_id = ?1 AND creator_id = ?2",
        params![group_id.as_str(), emittente.as_str()],
    )?;
    Ok(non_consegnati)
}

impl ArchivioGruppi for SqliteStore {
    fn salva_cambio_ruolo(
        &self,
        group_id: &GroupId,
        cambio: &crate::domain::gruppi::CambioRuolo,
    ) -> Result<Vec<TacitusId>, ErroreArchivio> {
        esegui_archivio("salva_cambio_ruolo", || {
            let mut conn = self.lock_writer()?;
            let tx = conn.transaction()?;
            let m = &cambio.modifica;
            tx.execute(
                "INSERT INTO group_role_changes (
                    group_id, revision, owner_id, owner_identity_nickname, owner_public_key,
                    target_id, target_identity_nickname, target_public_key, action, member_epoch, signature
                 ) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11)",
                params![group_id.as_str(),i64::try_from(m.revisione)?,cambio.proprietario.as_str(),cambio.nickname_proprietario,
                    cambio.chiave_proprietario,m.destinatario.as_str(),cambio.nickname_destinatario,
                    cambio.chiave_destinatario,m.azione.as_str(),i64::try_from(m.epoca_membro)?,m.firma],
            )?;
            let non_consegnati = match cambio.emittente_decaduto() {
                Some(id) => annulla_inviti_emittente(&tx, group_id, id)?,
                None => vec![],
            };
            tx.commit()?;
            self.update_queue_depth(&conn, 0, non_consegnati.len());
            Ok(non_consegnati)
        })
    }

    fn salva_gruppo_completo(
        &self,
        group_id: &GroupId,
        nome: &NomeGruppo,
        creatore_id: &TacitusId,
        creatore_identity_nickname: Option<&str>,
        ora: i64,
    ) -> Result<(), ErroreArchivio> {
        esegui_archivio("salva_gruppo_completo", || {
            let conn = self.lock_writer()?;
            let mut stmt = conn.prepare_cached(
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
            )?;
            stmt.execute(params![
                group_id.as_str(),
                nome.as_str(),
                creatore_id.as_str(),
                creatore_identity_nickname,
                ora
            ])?;
            Ok(())
        })
    }

    fn salva_membro_gruppo(
        &self,
        group_id: &GroupId,
        membro: &MembroGruppoPersistito,
        ora: i64,
    ) -> Result<(), ErroreArchivio> {
        esegui_archivio("salva_membro_gruppo", || {
            let epoca = i64::try_from(membro.epoca)?;
            let conn = self.lock_writer()?;
            let mut stmt = conn.prepare_cached(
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
            )?;
            stmt.execute(params![
                group_id.as_str(),
                membro.tacitus_id.as_str(),
                membro.nickname,
                epoca,
                membro.firma,
                ora
            ])?;
            Ok(())
        })
    }

    fn rimuovi_membro_gruppo(
        &self,
        group_id: &GroupId,
        tacitus_id: &TacitusId,
    ) -> Result<Vec<TacitusId>, ErroreArchivio> {
        esegui_archivio("rimuovi_membro_gruppo", || {
            let mut conn = self.lock_writer()?;
            let tx = conn.transaction()?;
            tx.execute(
                "DELETE FROM group_members WHERE group_id = ?1 AND tacitus_id = ?2",
                params![group_id.as_str(), tacitus_id.as_str()],
            )?;
            let non_consegnati = annulla_inviti_emittente(&tx, group_id, tacitus_id)?;
            tx.commit()?;
            self.update_queue_depth(&conn, 0, non_consegnati.len());
            Ok(non_consegnati)
        })
    }

    fn salva_invito_gruppo(
        &self,
        invito: &InvitoGruppoPersistito,
        ora: i64,
    ) -> Result<(), ErroreArchivio> {
        esegui_archivio("salva_invito_gruppo", || {
            let epoca = i64::try_from(invito.epoca)?;
            let expires_at = ora.saturating_add(GROUP_INVITE_TTL_SECS);
            let conn = self.lock_writer()?;
            let mut stmt = conn.prepare_cached(
                "INSERT INTO group_invites (
                     group_id, target_id, group_name, creator_id, creator_nickname,
                     creator_identity_nickname, creator_public_key, member_epoch, member_signature,
                     created_at, expires_at
                 )
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
                 ON CONFLICT(group_id, target_id) DO UPDATE SET
                     group_name = excluded.group_name,
                     creator_id = excluded.creator_id,
                     creator_nickname = excluded.creator_nickname,
                     creator_identity_nickname = excluded.creator_identity_nickname,
                     creator_public_key = excluded.creator_public_key,
                     member_epoch = excluded.member_epoch,
                     member_signature = excluded.member_signature,
                     created_at = excluded.created_at,
                     expires_at = excluded.expires_at",
            )?;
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
            ])?;
            Ok(())
        })
    }

    fn rimuovi_invito_gruppo(
        &self,
        group_id: &GroupId,
        destinatario: &TacitusId,
    ) -> Result<(), ErroreArchivio> {
        esegui_archivio("rimuovi_invito_gruppo", || {
            let conn = self.lock_writer()?;
            let mut stmt = conn.prepare_cached(
                "DELETE FROM group_invites WHERE group_id = ?1 AND target_id = ?2",
            )?;
            stmt.execute(params![group_id.as_str(), destinatario.as_str()])?;
            Ok(())
        })
    }

    fn salva_revoca_gruppo(
        &self,
        group_id: &GroupId,
        revoca: &RevocaGruppo,
        ora: i64,
    ) -> Result<(), ErroreArchivio> {
        esegui_archivio("salva_revoca_gruppo", || {
            let epoca = i64::try_from(revoca.epoca())?;
            let conn = self.lock_writer()?;
            let mut stmt = conn.prepare_cached(
                "INSERT INTO group_revocations (group_id, target_id, epoch, revocation_signature, updated_at, issuer_id)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)
                 ON CONFLICT(group_id, target_id) DO UPDATE SET
                     epoch = excluded.epoch,
                     issuer_id = excluded.issuer_id,
                     revocation_signature = excluded.revocation_signature,
                     updated_at = excluded.updated_at
                 WHERE excluded.epoch > group_revocations.epoch",
            )?;
            stmt.execute(params![
                group_id.as_str(),
                revoca.destinatario().as_str(),
                epoca,
                revoca.firma(),
                ora,
                revoca.firmatario().map(TacitusId::as_str)
            ])?;
            Ok(())
        })
    }

    fn rimuovi_gruppo(&self, group_id: &GroupId) -> Result<(), ErroreArchivio> {
        esegui_archivio("rimuovi_gruppo", || {
            let conn = self.lock_writer()?;
            let mut stmt = conn.prepare_cached("DELETE FROM group_rooms WHERE group_id = ?1")?;
            stmt.execute(params![group_id.as_str()])?;
            Ok(())
        })
    }

    fn salva_scioglimento_gruppo(
        &self,
        group_id: &GroupId,
        creatore_id: &TacitusId,
        firma: &[u8],
        ora: i64,
    ) -> Result<(), ErroreArchivio> {
        esegui_archivio("salva_scioglimento_gruppo", || {
            let conn = self.lock_writer()?;
            conn.execute(
                "INSERT OR IGNORE INTO group_dissolutions (group_id, creator_id, dissolution_signature, created_at)
                 VALUES (?1, ?2, ?3, ?4)",
                params![group_id.as_str(), creatore_id.as_str(), firma, ora],
            )?;
            Ok(())
        })
    }

    fn rimuovi_scioglimento_gruppo(
        &self,
        group_id: &GroupId,
        creatore_id: &TacitusId,
    ) -> Result<(), ErroreArchivio> {
        esegui_archivio("rimuovi_scioglimento_gruppo", || {
            let conn = self.lock_writer()?;
            conn.execute(
                "DELETE FROM group_dissolutions WHERE group_id = ?1 AND creator_id = ?2",
                params![group_id.as_str(), creatore_id.as_str()],
            )?;
            Ok(())
        })
    }
}
