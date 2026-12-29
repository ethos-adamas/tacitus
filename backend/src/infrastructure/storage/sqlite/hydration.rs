use std::{
    collections::{HashMap, HashSet},
    str::FromStr,
};

use rusqlite::{Connection, OptionalExtension, Transaction, params};
use tacitus_protocol::HYBRID_SIGNATURE_LEN;

use crate::{
    application::ports::archivio_relay::{
        GruppoPersistito, InvitoGruppoPersistito, MembroGruppoPersistito, MetaIdentita,
        PairingKeyBundlePersistito, RelazionePersistita, RichiestaContattoPersistita,
        ScioglimentoGruppoPersistito, StatoPersistitoRelay,
    },
    domain::{
        dispositivi::{
            CertificatoDispositivo, DeviceId, FirmaAutorizzazione, PasskeyIdentita,
            RevocaDispositivo,
        },
        gruppi::{GroupId, NomeGruppo, RevocaGruppo},
        identita::TacitusId,
        relazioni::Blocco,
        sessioni::has_offline_delivery,
    },
};

use super::ErroreStorage;

pub(super) struct IdentitaCaricate {
    pub offline_capable: HashSet<TacitusId>,
    pub non_offline: HashSet<TacitusId>,
    pub meta_identita: Vec<MetaIdentita>,
}

pub(super) fn carica_identita_offline_tx(
    tx: &Transaction<'_>,
) -> Result<HashSet<TacitusId>, ErroreStorage> {
    Ok(carica_mappa_identita_tx(tx)?.offline_capable)
}

pub(super) fn carica_mappa_identita_tx(
    tx: &Transaction<'_>,
) -> Result<IdentitaCaricate, ErroreStorage> {
    let mut offline_capable = HashSet::new();
    let mut non_offline = HashSet::new();
    let mut meta_identita = Vec::new();
    let mut stmt = tx.prepare(
        "SELECT tacitus_id, nickname, COALESCE(identity_nickname, nickname), nickname_updated_at, public_key, features_json
         FROM identities_meta",
    )?;
    let rows = stmt.query_map([], |row| {
        Ok((
            row.get::<_, String>(0)?,
            row.get::<_, String>(1)?,
            row.get::<_, String>(2)?,
            row.get::<_, i64>(3)?,
            row.get::<_, Option<Vec<u8>>>(4)?,
            row.get::<_, String>(5)?,
        ))
    })?;
    for row in rows {
        let (tid_raw, nickname, identity_nickname, updated_at_raw, public_key, features_json) =
            row?;
        let Ok(tid) = TacitusId::from_str(&tid_raw) else {
            continue;
        };
        let features: Vec<String> = serde_json::from_str(&features_json).unwrap_or_default();
        if has_offline_delivery(&features) {
            offline_capable.insert(tid.clone());
        } else {
            non_offline.insert(tid.clone());
        }
        meta_identita.push(MetaIdentita {
            tacitus_id: tid,
            nickname,
            identity_nickname,
            nickname_updated_at: u64::try_from(updated_at_raw.max(0)).unwrap_or(0),
            public_key,
            features,
        });
    }
    Ok(IdentitaCaricate {
        offline_capable,
        non_offline,
        meta_identita,
    })
}

pub(super) fn prune_room_if_inactive_tx(
    tx: &Transaction<'_>,
    group_id: &GroupId,
    offline_capable: &HashSet<TacitusId>,
) -> Result<bool, ErroreStorage> {
    let creator_raw: Option<String> = tx
        .query_row(
            "SELECT creator_id FROM group_rooms WHERE group_id = ?1",
            params![group_id.as_str()],
            |row| row.get(0),
        )
        .optional()?;
    let Some(creator_raw) = creator_raw else {
        return Ok(false);
    };
    let members: i64 = tx.query_row(
        "SELECT COUNT(*) FROM group_members WHERE group_id = ?1",
        params![group_id.as_str()],
        |row| row.get(0),
    )?;
    if members > 0 {
        return Ok(false);
    }
    let invites: i64 = tx.query_row(
        "SELECT COUNT(*) FROM group_invites WHERE group_id = ?1",
        params![group_id.as_str()],
        |row| row.get(0),
    )?;
    if invites > 0 {
        return Ok(false);
    }
    let revocations: i64 = tx.query_row(
        "SELECT COUNT(*) FROM group_revocations WHERE group_id = ?1",
        params![group_id.as_str()],
        |row| row.get(0),
    )?;
    let creator_offline_capable = TacitusId::from_str(&creator_raw)
        .map(|tid| offline_capable.contains(&tid))
        .unwrap_or(false);
    if revocations == 0 || !creator_offline_capable {
        tx.execute(
            "DELETE FROM group_rooms WHERE group_id = ?1",
            params![group_id.as_str()],
        )?;
        return Ok(true);
    }
    Ok(false)
}

pub(super) fn carica_stato_conn(
    conn: &mut Connection,
    ora: i64,
) -> Result<StatoPersistitoRelay, ErroreStorage> {
    let tx = conn.transaction()?;
    // Non-offline relationships never survive process restarts.
    tx.execute(
        "DELETE FROM verified_relationships WHERE offline_capable = 0",
        [],
    )?;

    let IdentitaCaricate {
        offline_capable: offline_capable_ids,
        non_offline: non_offline_ids,
        meta_identita,
    } = carica_mappa_identita_tx(&tx)?;

    let mut stato = StatoPersistitoRelay {
        meta_identita,
        ..StatoPersistitoRelay::default()
    };

    carica_relazioni_e_blocchi_tx(&tx, ora, &mut stato)?;
    carica_gruppi_tx(&tx, ora, &offline_capable_ids, &non_offline_ids, &mut stato)?;
    carica_dispositivi_tx(&tx, ora, &mut stato)?;

    tx.commit()?;
    Ok(stato)
}

fn carica_relazioni_e_blocchi_tx(
    tx: &Transaction<'_>,
    ora: i64,
    stato: &mut StatoPersistitoRelay,
) -> Result<(), ErroreStorage> {
    {
        let mut stmt = tx.prepare("SELECT from_id, to_id FROM blocks")?;
        let rows = stmt.query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })?;
        for row in rows {
            let (from_raw, to_raw) = row?;
            if let (Ok(da), Ok(verso)) =
                (TacitusId::from_str(&from_raw), TacitusId::from_str(&to_raw))
            {
                stato.blocchi.push(Blocco::new(da, verso));
            }
        }
    }

    {
        let mut stmt =
            tx.prepare("SELECT blocker_id, blocked_id, unblocked_at FROM block_tombstones")?;
        let rows = stmt.query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, i64>(2)?,
            ))
        })?;
        for row in rows {
            let (from_raw, to_raw, unblocked_at) = row?;
            if let (Ok(da), Ok(verso)) =
                (TacitusId::from_str(&from_raw), TacitusId::from_str(&to_raw))
            {
                stato
                    .block_tombstones
                    .push((Blocco::new(da, verso), unblocked_at));
            }
        }
    }

    {
        let mut stmt = tx.prepare(
            "SELECT id_a, id_b, offline_capable FROM verified_relationships WHERE offline_capable = 1",
        )?;
        let rows = stmt.query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, i64>(2)?,
            ))
        })?;
        for row in rows {
            let (a_raw, b_raw, cap) = row?;
            if let (Ok(id_a), Ok(id_b)) = (TacitusId::from_str(&a_raw), TacitusId::from_str(&b_raw))
            {
                stato.relazioni.push(RelazionePersistita {
                    id_a,
                    id_b,
                    offline_capable: cap != 0,
                });
            }
        }
    }

    {
        let mut stmt = tx.prepare(
            "SELECT from_id, to_id, from_nickname, created_at, expires_at
             FROM contact_requests
             WHERE expires_at > ?1",
        )?;
        let rows = stmt.query_map(params![ora], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, i64>(3)?,
                row.get::<_, i64>(4)?,
            ))
        })?;
        for row in rows {
            let (from_raw, to_raw, from_nickname, creato_il, scade_il) = row?;
            if let (Ok(mittente), Ok(destinatario)) =
                (TacitusId::from_str(&from_raw), TacitusId::from_str(&to_raw))
            {
                stato.richieste_contatto.push(RichiestaContattoPersistita {
                    mittente,
                    destinatario,
                    mittente_nickname: from_nickname,
                    creato_il,
                    scade_il,
                });
            }
        }
    }

    Ok(())
}

fn carica_gruppi_tx(
    tx: &Transaction<'_>,
    ora: i64,
    offline_capable_ids: &HashSet<TacitusId>,
    non_offline_ids: &HashSet<TacitusId>,
    stato: &mut StatoPersistitoRelay,
) -> Result<(), ErroreStorage> {
    let mut gruppi: HashMap<GroupId, GruppoPersistito> = HashMap::new();
    {
        let mut stmt = tx.prepare(
            "SELECT group_id, group_name, creator_id, creator_identity_nickname FROM group_rooms",
        )?;
        let rows = stmt.query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, Option<String>>(3)?,
            ))
        })?;
        for row in rows {
            let (gid_raw, name_raw, creator_raw, creator_id_nick) = row?;
            if let (Ok(group_id), Ok(nome), Ok(creatore_id)) = (
                GroupId::from_str(&gid_raw),
                NomeGruppo::parse(&name_raw),
                TacitusId::from_str(&creator_raw),
            ) {
                gruppi.insert(
                    group_id.clone(),
                    GruppoPersistito {
                        group_id,
                        nome,
                        creatore_id,
                        creatore_identity_nickname: creator_id_nick,
                        ruoli: Vec::new(),
                        membri: Vec::new(),
                        inviti: Vec::new(),
                        revoche: Vec::new(),
                    },
                );
            }
        }
    }

    {
        use crate::domain::gruppi::{CambioRuolo, ModificaRuolo};
        let mut stmt=tx.prepare(
            "SELECT group_id, revision, owner_id, owner_identity_nickname, owner_public_key,
                    target_id, target_identity_nickname, target_public_key, action, member_epoch, signature
             FROM group_role_changes ORDER BY group_id, revision"
        )?;
        let mut rows = stmt.query([])?;
        while let Some(row) = rows.next()? {
            let gid: GroupId = row
                .get::<_, String>(0)?
                .parse()
                .map_err(|_| ErroreStorage::InvalidData)?;
            let gruppo = gruppi.get_mut(&gid).ok_or(ErroreStorage::InvalidData)?;
            let cambio = CambioRuolo {
                proprietario: row
                    .get::<_, String>(2)?
                    .parse()
                    .map_err(|_| ErroreStorage::InvalidData)?,
                nickname_proprietario: row.get(3)?,
                chiave_proprietario: row.get(4)?,
                nickname_destinatario: row.get(6)?,
                chiave_destinatario: row.get(7)?,
                modifica: ModificaRuolo {
                    revisione: usize::try_from(row.get::<_, i64>(1)?)
                        .map_err(|_| ErroreStorage::InvalidData)?,
                    destinatario: row
                        .get::<_, String>(5)?
                        .parse()
                        .map_err(|_| ErroreStorage::InvalidData)?,
                    azione: row
                        .get::<_, String>(8)?
                        .parse()
                        .map_err(|_| ErroreStorage::InvalidData)?,
                    epoca_membro: u64::try_from(row.get::<_, i64>(9)?)
                        .map_err(|_| ErroreStorage::InvalidData)?,
                    firma: row.get(10)?,
                },
            };
            if !cambio.verifica(&gid, &gruppo.creatore_id, &gruppo.ruoli) {
                return Err(ErroreStorage::InvalidData);
            }
            gruppo.ruoli.push(cambio);
        }
    }

    let mut membri_non_offline: Vec<(String, String)> = Vec::new();
    {
        let mut stmt = tx.prepare(
            "SELECT group_id, tacitus_id, nickname, member_epoch, member_signature FROM group_members",
        )?;
        let rows = stmt.query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, i64>(3)?,
                row.get::<_, Vec<u8>>(4)?,
            ))
        })?;
        for row in rows {
            let (gid_raw, tid_raw, nickname, epoca_raw, firma) = row?;
            if let (Ok(group_id), Ok(tacitus_id), Ok(epoca)) = (
                GroupId::from_str(&gid_raw),
                TacitusId::from_str(&tid_raw),
                u64::try_from(epoca_raw),
            ) {
                if !offline_capable_ids.contains(&tacitus_id) {
                    membri_non_offline.push((gid_raw, tid_raw));
                } else if let Some(gruppo) = gruppi.get_mut(&group_id) {
                    gruppo.membri.push(MembroGruppoPersistito {
                        tacitus_id,
                        nickname,
                        epoca,
                        firma,
                    });
                }
            }
        }
    }
    for (gid_raw, tid_raw) in membri_non_offline {
        tx.execute(
            "DELETE FROM group_members WHERE group_id = ?1 AND tacitus_id = ?2",
            params![gid_raw, tid_raw],
        )?;
    }

    let mut inviti_non_offline: Vec<(String, String)> = Vec::new();
    {
        let mut stmt = tx.prepare(
            "SELECT group_id, target_id, group_name, creator_id, creator_nickname, COALESCE(creator_identity_nickname, creator_nickname), creator_public_key, member_epoch, member_signature
             FROM group_invites
             WHERE expires_at > ?1",
        )?;
        let rows = stmt.query_map(params![ora], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, String>(4)?,
                row.get::<_, String>(5)?,
                row.get::<_, Vec<u8>>(6)?,
                row.get::<_, i64>(7)?,
                row.get::<_, Vec<u8>>(8)?,
            ))
        })?;
        for row in rows {
            let (
                gid_raw,
                target_raw,
                name_raw,
                creator_raw,
                creator_nick,
                creator_id_nick,
                creator_pk,
                epoca_raw,
                firma,
            ) = row?;
            if let (Ok(group_id), Ok(destinatario), Ok(nome), Ok(creatore_id), Ok(epoca)) = (
                GroupId::from_str(&gid_raw),
                TacitusId::from_str(&target_raw),
                NomeGruppo::parse(&name_raw),
                TacitusId::from_str(&creator_raw),
                u64::try_from(epoca_raw),
            ) {
                if !offline_capable_ids.contains(&creatore_id)
                    || non_offline_ids.contains(&destinatario)
                {
                    inviti_non_offline.push((gid_raw, target_raw));
                } else if let Some(gruppo) = gruppi.get_mut(&group_id) {
                    gruppo.inviti.push(InvitoGruppoPersistito {
                        group_id,
                        nome,
                        creatore_id,
                        creatore_nickname: creator_nick,
                        creatore_identity_nickname: creator_id_nick,
                        creatore_chiave_pubblica: creator_pk,
                        destinatario,
                        epoca,
                        firma,
                    });
                }
            }
        }
    }
    for (gid_raw, target_raw) in inviti_non_offline {
        tx.execute(
            "DELETE FROM group_invites WHERE group_id = ?1 AND target_id = ?2",
            params![gid_raw, target_raw],
        )?;
    }

    {
        let mut stmt = tx.prepare(
            "SELECT group_id, target_id, epoch, revocation_signature,issuer_id FROM group_revocations",
        )?;
        let rows = stmt.query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, i64>(2)?,
                row.get::<_, Vec<u8>>(3)?,
                row.get::<_, Option<String>>(4)?,
            ))
        })?;
        for row in rows {
            let (gid_raw, target_raw, epoca_raw, firma, issuer) = row?;
            if let (Ok(group_id), Ok(destinatario), Ok(epoca)) = (
                GroupId::from_str(&gid_raw),
                TacitusId::from_str(&target_raw),
                u64::try_from(epoca_raw),
            ) && let Ok(revoca) = RevocaGruppo::new(destinatario, epoca, firma)
                && let Some(gruppo) = gruppi.get_mut(&group_id)
            {
                gruppo.revoche.push(
                    revoca.con_firmatario(
                        issuer
                            .map(|id| id.parse())
                            .transpose()
                            .map_err(|_| ErroreStorage::InvalidData)?,
                    ),
                );
            }
        }
    }

    let mut gruppi_inattivi = Vec::new();
    for (gid, gruppo) in &gruppi {
        let inattivo = gruppo.membri.is_empty()
            && gruppo.inviti.is_empty()
            && (gruppo.revoche.is_empty() || !offline_capable_ids.contains(&gruppo.creatore_id));
        if inattivo {
            gruppi_inattivi.push(gid.clone());
        }
    }
    for gid in gruppi_inattivi {
        gruppi.remove(&gid);
        tx.execute(
            "DELETE FROM group_rooms WHERE group_id = ?1",
            params![gid.as_str()],
        )?;
    }

    {
        let mut stmt = tx.prepare(
            "SELECT group_id, creator_id, dissolution_signature
             FROM group_dissolutions
             ORDER BY created_at ASC, rowid ASC",
        )?;
        let rows = stmt.query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, Vec<u8>>(2)?,
            ))
        })?;
        for row in rows {
            let (gid_raw, creator_raw, firma) = row?;
            if let (Ok(group_id), Ok(creatore_id)) = (
                GroupId::from_str(&gid_raw),
                TacitusId::from_str(&creator_raw),
            ) && firma.len() == HYBRID_SIGNATURE_LEN
            {
                stato.scioglimenti.push(ScioglimentoGruppoPersistito {
                    group_id,
                    creatore_id,
                    firma,
                });
            }
        }
    }

    stato.gruppi = gruppi.into_values().collect();
    Ok(())
}

fn carica_dispositivi_tx(
    tx: &Transaction<'_>,
    ora: i64,
    stato: &mut StatoPersistitoRelay,
) -> Result<(), ErroreStorage> {
    {
        let mut stmt = tx.prepare(
            "SELECT tacitus_id, credential_id, public_key, rp_id FROM identity_passkeys",
        )?;
        let rows = stmt.query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, Vec<u8>>(2)?,
                row.get::<_, String>(3)?,
            ))
        })?;
        for row in rows {
            let (tid_raw, credential_id, public_key, rp_id) = row?;
            if let Ok(tid) = TacitusId::from_str(&tid_raw)
                && let Ok(passkey) = PasskeyIdentita::new(credential_id, public_key, rp_id)
            {
                stato.passkey.push((tid, passkey));
            }
        }
    }

    {
        let mut stmt = tx.prepare(
            "SELECT tacitus_id, device_id, label, device_public_key, epoch, auth_kind, signature, authenticator_data, client_data_json
             FROM linked_devices",
        )?;
        let rows = stmt.query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, Vec<u8>>(3)?,
                row.get::<_, i64>(4)?,
                row.get::<_, String>(5)?,
                row.get::<_, Vec<u8>>(6)?,
                row.get::<_, Option<Vec<u8>>>(7)?,
                row.get::<_, Option<Vec<u8>>>(8)?,
            ))
        })?;
        for row in rows {
            let (
                tid_raw,
                did_raw,
                label,
                device_public_key,
                epoch_raw,
                auth_kind,
                signature,
                authenticator_data,
                client_data_json,
            ) = row?;
            if let (Ok(tid), Ok(device_id), Ok(epoch), Ok(autorizzazione)) = (
                TacitusId::from_str(&tid_raw),
                DeviceId::parse(&did_raw),
                u64::try_from(epoch_raw),
                FirmaAutorizzazione::from_parts(
                    &auth_kind,
                    signature,
                    authenticator_data,
                    client_data_json,
                ),
            ) {
                stato.dispositivi_collegati.push((
                    tid,
                    CertificatoDispositivo {
                        device_id,
                        label,
                        device_public_key,
                        epoch,
                        autorizzazione,
                    },
                ));
            }
        }
    }

    {
        let mut stmt = tx.prepare(
            "SELECT tacitus_id, target_device_id, epoch, auth_kind, signature, authenticator_data, client_data_json
             FROM device_revocations",
        )?;
        let rows = stmt.query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, i64>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, Vec<u8>>(4)?,
                row.get::<_, Option<Vec<u8>>>(5)?,
                row.get::<_, Option<Vec<u8>>>(6)?,
            ))
        })?;
        for row in rows {
            let (
                tid_raw,
                did_raw,
                epoch_raw,
                auth_kind,
                signature,
                authenticator_data,
                client_data_json,
            ) = row?;
            if let (Ok(tid), Ok(target_device_id), Ok(epoch), Ok(autorizzazione)) = (
                TacitusId::from_str(&tid_raw),
                DeviceId::parse(&did_raw),
                u64::try_from(epoch_raw),
                FirmaAutorizzazione::from_parts(
                    &auth_kind,
                    signature,
                    authenticator_data,
                    client_data_json,
                ),
            ) {
                stato.revoche_dispositivi.push((
                    tid,
                    RevocaDispositivo {
                        target_device_id,
                        epoch,
                        autorizzazione,
                    },
                ));
            }
        }
    }

    {
        let mut stmt = tx.prepare(
            "SELECT tacitus_id, device_id, key_bundle, expires_at
             FROM pairing_key_bundles
             WHERE expires_at > ?1",
        )?;
        let rows = stmt.query_map(params![ora], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, i64>(3)?,
            ))
        })?;
        for row in rows {
            let (tid_raw, did_raw, key_bundle, expires_at) = row?;
            if let (Ok(tacitus_id), Ok(device_id)) =
                (TacitusId::from_str(&tid_raw), DeviceId::parse(&did_raw))
            {
                stato.pairing_key_bundles.push(PairingKeyBundlePersistito {
                    tacitus_id,
                    device_id,
                    key_bundle,
                    expires_at,
                });
            }
        }
    }

    Ok(())
}
