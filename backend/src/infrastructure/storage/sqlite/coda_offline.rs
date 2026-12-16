use std::str::FromStr;

use rusqlite::{Transaction, params, types::ToSql};

use crate::{
    application::{
        ports::archivio_relay::{
            CodaOffline, ErroreArchivio, EsitoAccodamentoOffline, VoceCodaOffline,
        },
        relay::EventoSessione,
    },
    domain::{
        dispositivi::{DeviceId, TipoSyncDispositivo},
        gruppi::GroupId,
        identita::TacitusId,
        relay::TipoPayload,
    },
    infrastructure::protocol_v3::FrameServer,
};

use super::{ErroreOp, ErroreStorage, SqliteStore, esegui_archivio};

pub const OFFLINE_QUEUE_TTL_SECS: i64 = 604_800;
pub const MAX_OFFLINE_MESSAGES_PER_RECIPIENT: usize = 200;
pub const MAX_OFFLINE_CONTROL_PER_RECIPIENT: usize = 64;
pub const MAX_OFFLINE_SYNC_PER_DEVICE: usize = 200;
/// Envelope ceiling wrapping up to 48 KiB `CorpoCifrato` payloads plus `FrameServer` JSON metadata.
pub const MAX_OFFLINE_PAYLOAD_BYTES: usize = 64 * 1024;

const DELETE_BATCH_CHUNK_SIZE: usize = 500;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum QueueKind {
    Message,
    Control,
    Sync,
}

impl QueueKind {
    fn as_str(self) -> &'static str {
        match self {
            Self::Message => "message",
            Self::Control => "control",
            Self::Sync => "sync",
        }
    }

    fn from_str(raw: &str) -> Result<Self, ErroreStorage> {
        match raw {
            "message" => Ok(Self::Message),
            "control" => Ok(Self::Control),
            "sync" => Ok(Self::Sync),
            _ => Err(ErroreStorage::InvalidData),
        }
    }

    fn cap(self) -> usize {
        match self {
            Self::Message => MAX_OFFLINE_MESSAGES_PER_RECIPIENT,
            Self::Control => MAX_OFFLINE_CONTROL_PER_RECIPIENT,
            Self::Sync => MAX_OFFLINE_SYNC_PER_DEVICE,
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

struct VoceAccodamentoMeta<'a> {
    recipient_id: &'a TacitusId,
    target_device_id: Option<&'a DeviceId>,
    kind: QueueKind,
    payload_json: &'a str,
    sender_id: Option<&'a str>,
    group_id: Option<&'a str>,
    now: i64,
}

fn classifica_evento_offline(evento: &EventoSessione) -> Option<(QueueKind, FrameServer)> {
    let kind = match evento {
        EventoSessione::PayloadRicevuto {
            tipo: TipoPayload::Messaggio,
            ..
        }
        | EventoSessione::MessaggioGruppoRicevuto { .. } => QueueKind::Message,
        EventoSessione::PayloadRicevuto {
            tipo: TipoPayload::Handshake,
            ..
        }
        | EventoSessione::PayloadPairwiseGruppoRicevuto { .. }
        | EventoSessione::InvitoGruppoRicevuto { .. }
        | EventoSessione::InvitoGruppoAnnullato {
            richiesta: None, ..
        }
        | EventoSessione::InvitoGruppoAccettato { .. }
        | EventoSessione::InvitoGruppoRifiutato {
            richiesta: None, ..
        }
        | EventoSessione::MembroGruppoUscito { .. }
        | EventoSessione::MembroGruppoRimosso {
            richiesta: None, ..
        }
        | EventoSessione::GruppoSciolto { .. } => QueueKind::Control,
        EventoSessione::SyncDispositivoRicevuto {
            tipo: TipoSyncDispositivo::Delta,
            ..
        } => QueueKind::Sync,
        _ => return None,
    };
    Some((kind, FrameServer::from(evento.clone())))
}

impl SqliteStore {
    pub fn count_offline_queue(&self) -> Result<usize, ErroreStorage> {
        let conn = self.lock_reader()?;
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
        let conn = self.lock_reader()?;
        let mut stmt = conn.prepare_cached(
            "SELECT COUNT(*) FROM offline_queue WHERE recipient_id = ?1 AND kind = ?2 AND expires_at > ?3",
        )?;
        let count: i64 = stmt
            .query_row(params![recipient_id.as_str(), kind.as_str(), now], |row| {
                row.get(0)
            })?;
        Ok(count.max(0) as usize)
    }

    pub fn count_offline_queue_for_device(
        &self,
        recipient_id: &TacitusId,
        target_device_id: Option<&DeviceId>,
        kind: QueueKind,
        now: i64,
    ) -> Result<usize, ErroreStorage> {
        let conn = self.lock_reader()?;
        let count: i64 = match target_device_id {
            Some(dev) => {
                let mut stmt = conn.prepare_cached(
                    "SELECT COUNT(*) FROM offline_queue
                     WHERE recipient_id = ?1 AND target_device_id = ?2 AND kind = ?3 AND expires_at > ?4",
                )?;
                stmt.query_row(
                    params![recipient_id.as_str(), dev.as_str(), kind.as_str(), now],
                    |row| row.get(0),
                )?
            }
            None => {
                let mut stmt = conn.prepare_cached(
                    "SELECT COUNT(*) FROM offline_queue
                     WHERE recipient_id = ?1 AND target_device_id IS NULL AND kind = ?2 AND expires_at > ?3",
                )?;
                stmt.query_row(params![recipient_id.as_str(), kind.as_str(), now], |row| {
                    row.get(0)
                })?
            }
        };
        Ok(count.max(0) as usize)
    }

    pub fn enqueue_offline_raw(
        &self,
        recipient_id: &TacitusId,
        kind: QueueKind,
        payload_json: &str,
        now: i64,
    ) -> Result<(i64, usize), ErroreStorage> {
        self.enqueue_offline_for_device_raw(recipient_id, None, kind, payload_json, now)
    }

    pub fn enqueue_offline_for_device_raw(
        &self,
        recipient_id: &TacitusId,
        target_device_id: Option<&DeviceId>,
        kind: QueueKind,
        payload_json: &str,
        now: i64,
    ) -> Result<(i64, usize), ErroreStorage> {
        let parsed_frame = payload_json
            .starts_with('{')
            .then(|| serde_json::from_str::<FrameServer>(payload_json).ok())
            .flatten();
        let sender_id = parsed_frame
            .as_ref()
            .and_then(FrameServer::offline_sender_id);
        let group_id = parsed_frame
            .as_ref()
            .and_then(FrameServer::offline_group_id);
        self.enqueue_offline_with_meta(&VoceAccodamentoMeta {
            recipient_id,
            target_device_id,
            kind,
            payload_json,
            sender_id,
            group_id,
            now,
        })
    }

    fn enqueue_offline_with_meta(
        &self,
        voce: &VoceAccodamentoMeta<'_>,
    ) -> Result<(i64, usize), ErroreStorage> {
        if voce.payload_json.len() > MAX_OFFLINE_PAYLOAD_BYTES {
            return Err(ErroreStorage::PayloadTooLarge);
        }
        let mut conn = self.lock_writer()?;
        let tx = conn.transaction()?;
        match enqueue_offline_with_meta_tx(&tx, voce) {
            Ok((row_id, expired_cleaned)) => {
                tx.commit()?;
                self.update_queue_depth(&conn, 1, expired_cleaned);
                Ok((row_id, expired_cleaned))
            }
            Err(ErroreStorage::QueueFull { expired_cleaned }) => {
                tx.commit()?;
                self.update_queue_depth(&conn, 0, expired_cleaned);
                Err(ErroreStorage::QueueFull { expired_cleaned })
            }
            Err(err) => Err(err),
        }
    }

    pub fn list_offline_queue_for_recipient(
        &self,
        recipient_id: &TacitusId,
        now: i64,
    ) -> Result<Vec<OfflineQueueEntry>, ErroreStorage> {
        let mut conn = self.lock_writer()?;
        let tx = conn.transaction()?;
        let scaduti = {
            let mut stmt = tx.prepare_cached(
                "DELETE FROM offline_queue WHERE recipient_id = ?1 AND expires_at <= ?2",
            )?;
            stmt.execute(params![recipient_id.as_str(), now])?
        };
        let entries = {
            let mut stmt = tx.prepare_cached(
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
        self.update_queue_depth(&conn, 0, scaduti);
        Ok(entries)
    }

    /// Deletes a batch of `offline_queue` IDs in a single transaction; returns `(deleted, total_queue_depth)`.
    pub fn delete_offline_items_batch(&self, ids: &[i64]) -> Result<(usize, usize), ErroreStorage> {
        if ids.is_empty() {
            return Ok((0, self.cached_offline_queue_depth()));
        }
        let mut conn = self.lock_writer()?;
        let tx = conn.transaction()?;
        let mut deleted = 0_usize;
        for chunk in ids.chunks(DELETE_BATCH_CHUNK_SIZE) {
            let placeholders = (1..=chunk.len())
                .map(|idx| format!("?{idx}"))
                .collect::<Vec<_>>()
                .join(", ");
            let sql = format!("DELETE FROM offline_queue WHERE id IN ({placeholders})");
            let params_vec: Vec<&dyn ToSql> = chunk.iter().map(|id| id as &dyn ToSql).collect();
            deleted += tx.execute(&sql, params_vec.as_slice())?;
        }
        tx.commit()?;
        let depth = self.update_queue_depth(&conn, 0, deleted);
        Ok((deleted, depth))
    }

    pub fn delete_offline_item(&self, id: i64) -> Result<bool, ErroreStorage> {
        let (deleted, _) = self.delete_offline_items_batch(&[id])?;
        Ok(deleted > 0)
    }
}

fn enqueue_offline_with_meta_tx(
    tx: &Transaction<'_>,
    voce: &VoceAccodamentoMeta<'_>,
) -> Result<(i64, usize), ErroreStorage> {
    let expired_cleaned = {
        let mut stmt = tx.prepare_cached(
            "DELETE FROM offline_queue WHERE recipient_id = ?1 AND expires_at <= ?2",
        )?;
        stmt.execute(params![voce.recipient_id.as_str(), voce.now])?
    };
    let count: i64 = match voce.target_device_id {
        Some(dev) => {
            let mut stmt = tx.prepare_cached(
                "SELECT COUNT(*) FROM offline_queue
                 WHERE recipient_id = ?1 AND target_device_id = ?2 AND kind = ?3",
            )?;
            stmt.query_row(
                params![voce.recipient_id.as_str(), dev.as_str(), voce.kind.as_str()],
                |row| row.get(0),
            )?
        }
        None => {
            let mut stmt = tx.prepare_cached(
                "SELECT COUNT(*) FROM offline_queue
                 WHERE recipient_id = ?1 AND target_device_id IS NULL AND kind = ?2",
            )?;
            stmt.query_row(
                params![voce.recipient_id.as_str(), voce.kind.as_str()],
                |row| row.get(0),
            )?
        }
    };
    if count.max(0) as usize >= voce.kind.cap() {
        return Err(ErroreStorage::QueueFull { expired_cleaned });
    }
    let expires_at = voce.now.saturating_add(OFFLINE_QUEUE_TTL_SECS);
    {
        let mut stmt = tx.prepare_cached(
            "INSERT INTO offline_queue (
                 recipient_id, target_device_id, kind, payload_json, sender_id, group_id, created_at, expires_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
        )?;
        stmt.execute(params![
            voce.recipient_id.as_str(),
            voce.target_device_id.map(DeviceId::as_str),
            voce.kind.as_str(),
            voce.payload_json,
            voce.sender_id,
            voce.group_id,
            voce.now,
            expires_at
        ])?;
    }
    Ok((tx.last_insert_rowid(), expired_cleaned))
}

impl CodaOffline for SqliteStore {
    fn accoda_offline_dispositivo(
        &self,
        destinatario: &TacitusId,
        target_device_id: Option<&DeviceId>,
        evento: &EventoSessione,
        ora: i64,
    ) -> Result<EsitoAccodamentoOffline, ErroreArchivio> {
        esegui_archivio("accoda_offline_dispositivo", || {
            let (kind, frame) = classifica_evento_offline(evento)
                .ok_or(ErroreOp::Messaggio("evento non accodabile offline"))?;
            let sender_id = frame.offline_sender_id();
            let group_id = frame.offline_group_id();
            let payload_json = serde_json::to_string(&frame)?;
            match self.enqueue_offline_with_meta(&VoceAccodamentoMeta {
                recipient_id: destinatario,
                target_device_id,
                kind,
                payload_json: &payload_json,
                sender_id,
                group_id,
                now: ora,
            }) {
                Ok((id, scaduti_rimossi)) => Ok(EsitoAccodamentoOffline::Accodato {
                    id,
                    scaduti_rimossi,
                }),
                Err(ErroreStorage::QueueFull { expired_cleaned }) => {
                    Ok(EsitoAccodamentoOffline::CodaPiena {
                        scaduti_rimossi: expired_cleaned,
                    })
                }
                Err(ErroreStorage::PayloadTooLarge) => {
                    Ok(EsitoAccodamentoOffline::PayloadTroppoGrande)
                }
                Err(err) => Err(ErroreOp::Storage(err)),
            }
        })
    }

    fn accoda_eventi_offline_batch(
        &self,
        destinatari: &[(TacitusId, Option<DeviceId>)],
        evento: &EventoSessione,
        ora: i64,
    ) -> Result<Vec<EsitoAccodamentoOffline>, ErroreArchivio> {
        esegui_archivio("accoda_eventi_offline_batch", || {
            if destinatari.is_empty() {
                return Ok(Vec::new());
            }
            let (kind, frame) = classifica_evento_offline(evento)
                .ok_or(ErroreOp::Messaggio("evento non accodabile offline"))?;
            let sender_id = frame.offline_sender_id();
            let group_id = frame.offline_group_id();
            let payload_json = serde_json::to_string(&frame)?;
            if payload_json.len() > MAX_OFFLINE_PAYLOAD_BYTES {
                return Ok(vec![
                    EsitoAccodamentoOffline::PayloadTroppoGrande;
                    destinatari.len()
                ]);
            }
            let mut conn = self.lock_writer()?;
            let tx = conn.transaction()?;
            let mut esiti = Vec::with_capacity(destinatari.len());
            let mut total_added = 0_usize;
            let mut total_removed = 0_usize;
            for (destinatario, target_device_id) in destinatari {
                let voce = VoceAccodamentoMeta {
                    recipient_id: destinatario,
                    target_device_id: target_device_id.as_ref(),
                    kind,
                    payload_json: &payload_json,
                    sender_id,
                    group_id,
                    now: ora,
                };
                match enqueue_offline_with_meta_tx(&tx, &voce) {
                    Ok((id, scaduti_rimossi)) => {
                        total_added += 1;
                        total_removed += scaduti_rimossi;
                        esiti.push(EsitoAccodamentoOffline::Accodato {
                            id,
                            scaduti_rimossi,
                        });
                    }
                    Err(ErroreStorage::QueueFull { expired_cleaned }) => {
                        total_removed += expired_cleaned;
                        esiti.push(EsitoAccodamentoOffline::CodaPiena {
                            scaduti_rimossi: expired_cleaned,
                        });
                    }
                    Err(ErroreStorage::PayloadTooLarge) => {
                        esiti.push(EsitoAccodamentoOffline::PayloadTroppoGrande);
                    }
                    Err(err) => return Err(ErroreOp::Storage(err)),
                }
            }
            tx.commit()?;
            self.update_queue_depth(&conn, total_added, total_removed);
            Ok(esiti)
        })
    }

    fn drena_coda_offline_dispositivo(
        &self,
        destinatario: &TacitusId,
        device_id: Option<&DeviceId>,
        ora: i64,
    ) -> Result<(Vec<VoceCodaOffline>, usize), ErroreArchivio> {
        drena_filtrato(
            self,
            "drena_coda_offline_dispositivo",
            destinatario,
            device_id,
            None,
            ora,
        )
    }

    fn drena_coda_gruppo_dispositivo(
        &self,
        destinatario: &TacitusId,
        device_id: Option<&DeviceId>,
        group_id: &GroupId,
        ora: i64,
    ) -> Result<(Vec<VoceCodaOffline>, usize), ErroreArchivio> {
        drena_filtrato(
            self,
            "drena_coda_gruppo_dispositivo",
            destinatario,
            device_id,
            Some(group_id.as_str()),
            ora,
        )
    }

    fn conferma_consegne_coda(&self, ids: &[i64]) -> Result<usize, ErroreArchivio> {
        esegui_archivio("conferma_consegne_coda", || {
            let (deleted, _) = self.delete_offline_items_batch(ids)?;
            Ok(deleted)
        })
    }

    fn rimuovi_coda_per_blocco(
        &self,
        prima: &TacitusId,
        seconda: &TacitusId,
    ) -> Result<usize, ErroreArchivio> {
        esegui_archivio("rimuovi_coda_per_blocco", || {
            let mut conn = self.lock_writer()?;
            let tx = conn.transaction()?;
            let mut rimossi = 0_usize;
            {
                let mut del_stmt = tx.prepare_cached(
                    "DELETE FROM offline_queue WHERE recipient_id = ?1 AND sender_id = ?2",
                )?;
                rimossi += del_stmt.execute(params![prima.as_str(), seconda.as_str()])?;
                rimossi += del_stmt.execute(params![seconda.as_str(), prima.as_str()])?;
            }
            // Fallback only for legacy rows whose sender_id column is NULL.
            let mut legacy_ids = Vec::new();
            {
                let mut null_stmt = tx.prepare_cached(
                    "SELECT id, payload_json
                     FROM offline_queue
                     WHERE recipient_id = ?1 AND sender_id IS NULL",
                )?;
                for (recipient, expected_sender) in [
                    (prima.as_str(), seconda.as_str()),
                    (seconda.as_str(), prima.as_str()),
                ] {
                    let rows = null_stmt.query_map(params![recipient], |row| {
                        Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?))
                    })?;
                    for row in rows {
                        let (id, payload_json) = row?;
                        if let Ok(frame) = serde_json::from_str::<FrameServer>(&payload_json)
                            && frame.offline_sender_id() == Some(expected_sender)
                        {
                            legacy_ids.push(id);
                        }
                    }
                }
            }
            if !legacy_ids.is_empty() {
                let mut del_id = tx.prepare_cached("DELETE FROM offline_queue WHERE id = ?1")?;
                for id in legacy_ids {
                    rimossi += del_id.execute(params![id])?;
                }
            }
            tx.commit()?;
            self.update_queue_depth(&conn, 0, rimossi);
            Ok(rimossi)
        })
    }

    fn rimuovi_coda_destinatario(&self, destinatario: &TacitusId) -> Result<usize, ErroreArchivio> {
        esegui_archivio("rimuovi_coda_destinatario", || {
            let conn = self.lock_writer()?;
            let mut stmt =
                conn.prepare_cached("DELETE FROM offline_queue WHERE recipient_id = ?1")?;
            let rimossi = stmt.execute(params![destinatario.as_str()])?;
            self.update_queue_depth(&conn, 0, rimossi);
            Ok(rimossi)
        })
    }

    fn rimuovi_invito_accodato(
        &self,
        destinatario: &TacitusId,
        group_id: &GroupId,
    ) -> Result<usize, ErroreArchivio> {
        esegui_archivio("rimuovi_invito_accodato", || {
            let mut conn = self.lock_writer()?;
            let tx = conn.transaction()?;
            let rimossi = {
                let mut stmt = tx.prepare_cached(
                    "DELETE FROM offline_queue
                     WHERE recipient_id = ?1
                       AND group_id = ?2
                       AND kind = 'control'
                       AND CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.type') END = 'group.invite.received'",
                )?;
                stmt.execute(params![destinatario.as_str(), group_id.as_str()])?
            };
            tx.commit()?;
            self.update_queue_depth(&conn, 0, rimossi);
            Ok(rimossi)
        })
    }
}

fn drena_filtrato(
    store: &SqliteStore,
    operazione: &'static str,
    destinatario: &TacitusId,
    solo_dispositivo: Option<&DeviceId>,
    solo_gruppo: Option<&str>,
    ora: i64,
) -> Result<(Vec<VoceCodaOffline>, usize), ErroreArchivio> {
    esegui_archivio(operazione, || {
        let mut conn = store.lock_writer()?;
        let tx = conn.transaction()?;
        let scaduti = {
            let mut stmt = tx.prepare_cached(
                "DELETE FROM offline_queue WHERE recipient_id = ?1 AND expires_at <= ?2",
            )?;
            stmt.execute(params![destinatario.as_str(), ora])?
        };
        let mut voci = Vec::new();
        let mut corrotti = Vec::new();
        let raw_rows: Vec<(i64, String)> = match (solo_dispositivo, solo_gruppo) {
            (None, None) => {
                let mut stmt = tx.prepare_cached(
                    "SELECT id, payload_json
                     FROM offline_queue
                     WHERE recipient_id = ?1
                     ORDER BY id ASC",
                )?;
                let rows = stmt.query_map(params![destinatario.as_str()], |row| {
                    Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?))
                })?;
                rows.collect::<Result<Vec<_>, _>>()?
            }
            (Some(dev), None) => {
                let mut stmt = tx.prepare_cached(
                    "SELECT id, payload_json
                     FROM offline_queue
                     WHERE recipient_id = ?1
                       AND (target_device_id IS NULL OR target_device_id = ?2)
                     ORDER BY id ASC",
                )?;
                let rows = stmt.query_map(params![destinatario.as_str(), dev.as_str()], |row| {
                    Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?))
                })?;
                rows.collect::<Result<Vec<_>, _>>()?
            }
            (None, Some(gid)) => {
                let mut stmt = tx.prepare_cached(
                    "SELECT id, payload_json
                     FROM offline_queue
                     WHERE recipient_id = ?1 AND group_id = ?2
                     ORDER BY id ASC",
                )?;
                let rows = stmt.query_map(params![destinatario.as_str(), gid], |row| {
                    Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?))
                })?;
                rows.collect::<Result<Vec<_>, _>>()?
            }
            (Some(dev), Some(gid)) => {
                let mut stmt = tx.prepare_cached(
                    "SELECT id, payload_json
                     FROM offline_queue
                     WHERE recipient_id = ?1
                       AND group_id = ?2
                       AND (target_device_id IS NULL OR target_device_id = ?3)
                     ORDER BY id ASC",
                )?;
                let rows = stmt
                    .query_map(params![destinatario.as_str(), gid, dev.as_str()], |row| {
                        Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?))
                    })?;
                rows.collect::<Result<Vec<_>, _>>()?
            }
        };
        for (id, payload_json) in raw_rows {
            match serde_json::from_str::<FrameServer>(&payload_json) {
                Ok(frame) => {
                    if let Some(evento) = frame.into_evento_offline() {
                        voci.push(VoceCodaOffline { id, evento });
                    } else {
                        corrotti.push(id);
                    }
                }
                Err(_) => corrotti.push(id),
            }
        }
        let mut rimossi_corrotti = 0;
        if !corrotti.is_empty() {
            let mut del_stmt = tx.prepare_cached("DELETE FROM offline_queue WHERE id = ?1")?;
            for id in corrotti {
                rimossi_corrotti += del_stmt.execute(params![id])?;
            }
        }
        tx.commit()?;
        store.update_queue_depth(&conn, 0, scaduti + rimossi_corrotti);
        Ok((voci, scaduti))
    })
}
