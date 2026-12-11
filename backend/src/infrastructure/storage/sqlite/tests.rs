use std::time::UNIX_EPOCH;

use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use rusqlite::{Connection, params};

use crate::{
    application::{
        ports::archivio_relay::{
            ArchivioDispositivi, ArchivioGruppi, ArchivioIdentita, ArchivioPush, ArchivioRelay,
            ArchivioRelazioni, CodaOffline, EsitoAccodamentoOffline, InvitoGruppoPersistito,
            MembroGruppoPersistito,
        },
        relay::EventoSessione,
    },
    domain::{
        dispositivi::{CertificatoDispositivo, DeviceId, FirmaAutorizzazione},
        gruppi::{GroupId, NomeGruppo, RevocaGruppo, TipoPayloadPairwiseGruppo},
        identita::TacitusId,
        relay::{CorpoCifrato, TipoPayload},
        relazioni::{BLOCK_TOMBSTONE_TTL_SECS, Blocco},
    },
    infrastructure::protocol_v3::FrameServer,
};

use super::*;

#[test]
fn lazy_expiry_on_full_queue_returns_expired_cleaned_and_updates_cached_depth() {
    // Given: 200 live rows + 2 expired rows in offline_queue
    let store = SqliteStore::in_memory().unwrap();
    let recipient = TacitusId::from_bytes([0x11; 16]);
    let now = 2_000_000_i64;
    for i in 0..MAX_OFFLINE_MESSAGES_PER_RECIPIENT {
        store
            .enqueue_offline_raw(&recipient, QueueKind::Message, &format!("msg-{i}"), now)
            .unwrap();
    }
    {
        let conn = store.lock_conn().unwrap();
        for j in 0..2 {
            conn.execute(
                "INSERT INTO offline_queue (recipient_id, kind, payload_json, created_at, expires_at)
                 VALUES (?1, 'message', ?2, 100, 200)",
                params![recipient.as_str(), format!("expired-{j}")],
            )
            .unwrap();
        }
        store.update_queue_depth(&conn, 2, 0);
    }
    assert_eq!(store.count_offline_queue().unwrap(), 202);
    assert_eq!(store.cached_offline_queue_depth(), 202);

    // When: enqueueing 1 more at `now` hits the 200-message cap after purging the 2 expired rows
    let res = store.enqueue_offline_raw(&recipient, QueueKind::Message, "overflow", now);

    // Then: QueueFull carries exact `expired_cleaned == 2` and cached depth matches SQLite (`200`)
    assert_eq!(res, Err(ErroreStorage::QueueFull { expired_cleaned: 2 }));
    assert_eq!(store.count_offline_queue().unwrap(), 200);
    assert_eq!(store.cached_offline_queue_depth(), 200);
}

#[test]
fn carica_stato_prunes_legacy_groups_and_expired_invite_only_rooms_from_sqlite() {
    // Given: legacy group + expired invite-only group stored directly
    let store = SqliteStore::in_memory().unwrap();
    let legacy_alice = TacitusId::from_bytes([0x01; 16]);
    let modern_bob = TacitusId::from_bytes([0x02; 16]);
    let now = 1_000_000_i64;
    store
        .salva_meta_identita_completa(
            &legacy_alice,
            "alice",
            "alice",
            &[],
            &["groups".to_owned()],
            now,
        )
        .unwrap();
    store
        .salva_meta_identita_completa(
            &modern_bob,
            "bob",
            "bob",
            &[],
            &["groups".to_owned(), "offline_delivery".to_owned()],
            now,
        )
        .unwrap();

    let gid_legacy = GroupId::from_bytes([0xA1; 16]);
    let nome = NomeGruppo::parse("Legacy").unwrap();
    store
        .salva_gruppo_completo(&gid_legacy, &nome, &legacy_alice, Some("alice"), now)
        .unwrap();
    store
        .salva_membro_gruppo(
            &gid_legacy,
            &MembroGruppoPersistito {
                tacitus_id: legacy_alice.clone(),
                nickname: "alice".to_owned(),
                epoca: 1,
                firma: vec![1; 64],
            },
            now,
        )
        .unwrap();

    let gid_orphan = GroupId::from_bytes([0xA2; 16]);
    store
        .salva_gruppo_completo(&gid_orphan, &nome, &modern_bob, Some("bob"), now)
        .unwrap();
    store
        .salva_invito_gruppo(
            &InvitoGruppoPersistito {
                group_id: gid_orphan,
                nome,
                creatore_id: modern_bob.clone(),
                creatore_nickname: "bob".to_owned(),
                creatore_identity_nickname: "bob".to_owned(),
                creatore_chiave_pubblica: vec![2; 65],
                destinatario: TacitusId::from_bytes([0x03; 16]),
                epoca: 1,
                firma: vec![3; 64],
            },
            now,
        )
        .unwrap();

    // When: restarting after invite TTL expiry
    let (stato, _) = store.carica_stato(now + GROUP_INVITE_TTL_SECS + 1).unwrap();

    // Then: both groups and their SQLite room/member/invite rows are completely gone
    assert!(stato.gruppi.is_empty());
    let conn = store.lock_conn().unwrap();
    let room_count: i64 = conn
        .query_row("SELECT COUNT(*) FROM group_rooms", [], |r| r.get(0))
        .unwrap();
    let member_count: i64 = conn
        .query_row("SELECT COUNT(*) FROM group_members", [], |r| r.get(0))
        .unwrap();
    let invite_count: i64 = conn
        .query_row("SELECT COUNT(*) FROM group_invites", [], |r| r.get(0))
        .unwrap();
    assert_eq!((room_count, member_count, invite_count), (0, 0, 0));
}

#[test]
fn poisoned_sqlite_mutex_returns_lock_error_without_panicking() {
    // Given: poisoned store mutex
    let store = SqliteStore::in_memory().unwrap();
    let cloned = store.clone();
    let _ = std::thread::spawn(move || {
        let _guard = cloned.conn.lock().unwrap();
        panic!("intentional poison");
    })
    .join();

    // When / Then: no panic; returns Err(ErroreStorage::LockAvvelenato) and Err(ErroreArchivio)
    assert_eq!(
        store.count_offline_queue(),
        Err(ErroreStorage::LockAvvelenato)
    );
    assert_eq!(
        store.delete_offline_items_batch(&[1]),
        Err(ErroreStorage::LockAvvelenato)
    );
    assert_eq!(
        store.purge_expired_detailed(100),
        Err(ErroreStorage::LockAvvelenato)
    );
    let recipient = TacitusId::from_bytes([0x22; 16]);
    assert!(
        store
            .drena_coda_offline_dispositivo(&recipient, None, 100)
            .is_err()
    );
}

#[test]
fn migrazione_idempotente_preserva_dati_legacy_e_isola_coda_per_dispositivo() {
    // Given: an existing legacy SQLite database without the new multi-device / mutable-nickname columns
    let path = std::env::temp_dir().join(format!(
        "tacitus_migrazione_test_{}.db",
        std::time::SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    let _ = std::fs::remove_file(&path);
    let alice = TacitusId::from_bytes([0x41; 16]);
    let bob = TacitusId::from_bytes([0x42; 16]);
    let gid = GroupId::from_bytes([0x51; 16]);
    let now = 3_000_000_i64;
    {
        let legacy_conn = Connection::open(&path).unwrap();
        legacy_conn
            .execute_batch(
                "CREATE TABLE identities_meta (
                    tacitus_id TEXT PRIMARY KEY,
                    nickname TEXT NOT NULL,
                    features_json TEXT NOT NULL,
                    updated_at INTEGER NOT NULL
                );
                CREATE TABLE blocks (from_id TEXT NOT NULL, to_id TEXT NOT NULL, PRIMARY KEY (from_id, to_id));
                CREATE TABLE verified_relationships (id_a TEXT NOT NULL, id_b TEXT NOT NULL, offline_capable INTEGER NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY (id_a, id_b));
                CREATE TABLE contact_requests (from_id TEXT NOT NULL, to_id TEXT NOT NULL, from_nickname TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, PRIMARY KEY (from_id, to_id));
                CREATE TABLE group_rooms (group_id TEXT PRIMARY KEY, group_name TEXT NOT NULL, creator_id TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
                CREATE TABLE group_members (group_id TEXT NOT NULL, tacitus_id TEXT NOT NULL, nickname TEXT NOT NULL, member_epoch INTEGER NOT NULL, member_signature BLOB NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY (group_id, tacitus_id));
                CREATE TABLE group_invites (group_id TEXT NOT NULL, target_id TEXT NOT NULL, group_name TEXT NOT NULL, creator_id TEXT NOT NULL, creator_nickname TEXT NOT NULL, creator_public_key BLOB NOT NULL, member_epoch INTEGER NOT NULL, member_signature BLOB NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, PRIMARY KEY (group_id, target_id));
                CREATE TABLE group_revocations (group_id TEXT NOT NULL, target_id TEXT NOT NULL, epoch INTEGER NOT NULL, revocation_signature BLOB NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY (group_id, target_id));
                CREATE TABLE group_dissolutions (group_id TEXT NOT NULL, creator_id TEXT NOT NULL, dissolution_signature BLOB NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY (group_id, creator_id));
                CREATE TABLE offline_queue (id INTEGER PRIMARY KEY AUTOINCREMENT, recipient_id TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('message', 'control')), payload_json TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL);",
            )
            .unwrap();
        legacy_conn
            .execute(
                "INSERT INTO identities_meta (tacitus_id, nickname, features_json, updated_at) VALUES (?1, 'alice', '[\"offline_delivery\"]', ?2)",
                params![alice.as_str(), now],
            )
            .unwrap();
        legacy_conn
            .execute(
                "INSERT INTO group_rooms (group_id, group_name, creator_id, created_at, updated_at) VALUES (?1, 'LegacyRoom', ?2, ?3, ?3)",
                params![gid.as_str(), alice.as_str(), now],
            )
            .unwrap();
        legacy_conn
            .execute(
                "INSERT INTO group_invites (group_id, target_id, group_name, creator_id, creator_nickname, creator_public_key, member_epoch, member_signature, created_at, expires_at)
                 VALUES (?1, ?2, 'LegacyRoom', ?3, 'alice', ?4, 1, ?5, ?6, ?7)",
                params![gid.as_str(), bob.as_str(), alice.as_str(), vec![1_u8; 65], vec![2_u8; 64], now, now + GROUP_INVITE_TTL_SECS],
            )
            .unwrap();
        let legacy_payload = serde_json::to_string(&FrameServer::MessaggioRicevuto {
            v: 3,
            from_id: alice.to_string(),
            from_device_id: None,
            body: Arc::from("legacy-msg"),
        })
        .unwrap();
        legacy_conn
            .execute(
                "INSERT INTO offline_queue (recipient_id, kind, payload_json, created_at, expires_at) VALUES (?1, 'message', ?2, ?3, ?4)",
                params![bob.as_str(), legacy_payload, now, now + OFFLINE_QUEUE_TTL_SECS],
            )
            .unwrap();
    }

    // When: opening SqliteStore twice (idempotent schema upgrade) and querying migrated rows
    let _first_open = SqliteStore::open(Some(&path)).unwrap();
    drop(_first_open);
    let store = SqliteStore::open(Some(&path)).unwrap();
    let (stato, _) = store.carica_stato(now).unwrap();

    let dev_a = DeviceId::parse(&tacitus_protocol::generate_device_id().unwrap()).unwrap();
    let dev_b = DeviceId::parse(&tacitus_protocol::generate_device_id().unwrap()).unwrap();
    let ev_for_a = EventoSessione::PayloadRicevuto {
        mittente: alice.clone(),
        mittente_device_id: Some(dev_a.clone()),
        tipo: TipoPayload::Messaggio,
        corpo: CorpoCifrato::new("only-for-a".to_owned()).unwrap(),
    };
    store
        .accoda_offline_dispositivo(&bob, Some(&dev_a), &ev_for_a, now)
        .unwrap();

    // Then: legacy invite preserves creator_identity_nickname fallback and device B only drains untargeted legacy row
    assert_eq!(stato.gruppi.len(), 1);
    assert_eq!(
        stato.gruppi[0].inviti[0].creatore_identity_nickname,
        "alice"
    );
    let (drained_b, _) = store
        .drena_coda_offline_dispositivo(&bob, Some(&dev_b), now)
        .unwrap();
    assert_eq!(drained_b.len(), 1);
    assert!(matches!(
        &drained_b[0].evento,
        EventoSessione::PayloadRicevuto { corpo, .. } if corpo.as_str() == "legacy-msg"
    ));
    let (drained_a, _) = store
        .drena_coda_offline_dispositivo(&bob, Some(&dev_a), now)
        .unwrap();
    assert_eq!(drained_a.len(), 2);

    drop(store);
    let _ = std::fs::remove_file(&path);
}

#[test]
fn per_device_offline_queue_quota_isolates_devices_and_untargeted_traffic() {
    // Given: a recipient with two devices (dev_a, dev_b) plus untargeted traffic
    let store = SqliteStore::in_memory().unwrap();
    let recipient = TacitusId::from_bytes([0x61; 16]);
    let dev_a = DeviceId::parse(&tacitus_protocol::generate_device_id().unwrap()).unwrap();
    let dev_b = DeviceId::parse(&tacitus_protocol::generate_device_id().unwrap()).unwrap();
    let now = 4_000_000_i64;

    for i in 0..MAX_OFFLINE_MESSAGES_PER_RECIPIENT {
        store
            .enqueue_offline_for_device_raw(
                &recipient,
                Some(&dev_a),
                QueueKind::Message,
                &format!("msg-a-{i}"),
                now,
            )
            .unwrap();
    }
    for i in 0..MAX_OFFLINE_CONTROL_PER_RECIPIENT {
        store
            .enqueue_offline_for_device_raw(
                &recipient,
                Some(&dev_a),
                QueueKind::Control,
                &format!("ctrl-a-{i}"),
                now,
            )
            .unwrap();
    }

    // When: dev_a hits its caps, enqueueing for dev_b and untargeted (None) still succeeds
    assert_eq!(
        store.enqueue_offline_for_device_raw(
            &recipient,
            Some(&dev_a),
            QueueKind::Message,
            "overflow-a",
            now,
        ),
        Err(ErroreStorage::QueueFull { expired_cleaned: 0 })
    );
    assert_eq!(
        store.enqueue_offline_for_device_raw(
            &recipient,
            Some(&dev_a),
            QueueKind::Control,
            "overflow-ctrl-a",
            now,
        ),
        Err(ErroreStorage::QueueFull { expired_cleaned: 0 })
    );

    let b_msg = store.enqueue_offline_for_device_raw(
        &recipient,
        Some(&dev_b),
        QueueKind::Message,
        "msg-for-b",
        now,
    );
    let b_ctrl = store.enqueue_offline_for_device_raw(
        &recipient,
        Some(&dev_b),
        QueueKind::Control,
        "ctrl-for-b",
        now,
    );
    let untargeted = store.enqueue_offline_raw(&recipient, QueueKind::Message, "msg-all", now);

    // Then: dev_b and untargeted queues remain completely unblocked and independently counted
    assert!(b_msg.is_ok());
    assert!(b_ctrl.is_ok());
    assert!(untargeted.is_ok());
    assert_eq!(
        store
            .count_offline_queue_for_device(&recipient, Some(&dev_a), QueueKind::Message, now)
            .unwrap(),
        MAX_OFFLINE_MESSAGES_PER_RECIPIENT
    );
    assert_eq!(
        store
            .count_offline_queue_for_device(&recipient, Some(&dev_b), QueueKind::Message, now)
            .unwrap(),
        1
    );
    assert_eq!(
        store
            .count_offline_queue_for_device(&recipient, None, QueueKind::Message, now)
            .unwrap(),
        1
    );
}

#[test]
fn block_tombstones_prevent_sync_resurrection_clear_on_reblock_and_purge_after_30_days() {
    // Given: Alice blocked Dave and then explicitly unblocked Dave at t0
    let store = SqliteStore::in_memory().unwrap();
    let alice = TacitusId::from_bytes([0x71; 16]);
    let dave = TacitusId::from_bytes([0x72; 16]);
    let blocco = Blocco::new(alice.clone(), dave.clone());
    let t0 = 5_000_000_i64;

    store.aggiungi_blocco(&blocco).unwrap();
    store.rimuovi_blocco_con_tombstone(&blocco, t0).unwrap();

    // When: stale device syncs [dave] before 30-day TTL expires
    store
        .unisci_blocchi_attivi(&alice, std::slice::from_ref(&blocco), t0 + 60)
        .unwrap();
    let (stato_during_ttl, _) = store.carica_stato(t0 + 60).unwrap();

    // Then: block is NOT resurrected and tombstone survives reload
    assert!(stato_during_ttl.blocchi.is_empty());
    assert_eq!(
        stato_during_ttl.block_tombstones,
        vec![(blocco.clone(), t0)]
    );

    // When: explicitly re-blocking clears the tombstone, and unblocking again recreates it
    store.aggiungi_blocco(&blocco).unwrap();
    let (stato_reblocked, _) = store.carica_stato(t0 + 120).unwrap();
    assert_eq!(stato_reblocked.blocchi, vec![blocco.clone()]);
    assert!(stato_reblocked.block_tombstones.is_empty());

    store
        .rimuovi_blocco_con_tombstone(&blocco, t0 + 200)
        .unwrap();
    // After 30 days (BLOCK_TOMBSTONE_TTL_SECS), tombstone is purged and sync can insert again
    let after_30_days = t0 + 200 + BLOCK_TOMBSTONE_TTL_SECS;
    let (stato_expired, _) = store.carica_stato(after_30_days).unwrap();
    assert!(stato_expired.block_tombstones.is_empty());
    store
        .unisci_blocchi_attivi(&alice, std::slice::from_ref(&blocco), after_30_days)
        .unwrap();
    let (stato_after_expiry, _) = store.carica_stato(after_30_days).unwrap();
    assert_eq!(stato_after_expiry.blocchi, vec![blocco]);
}

#[test]
fn aggiorna_chiave_pubblica_dispositivo_persists_symmetric_key_across_reload() {
    // Given: a paired device stored with an ephemeral pairing key in linked_devices
    let store = SqliteStore::in_memory().unwrap();
    let alice = TacitusId::from_bytes([0x81; 16]);
    let dev = DeviceId::parse(&tacitus_protocol::generate_device_id().unwrap()).unwrap();
    let pair_pk = vec![4_u8; 65];
    let identity_pk = vec![9_u8; 65];
    let cert = CertificatoDispositivo {
        device_id: dev.clone(),
        label: "Tablet".to_owned(),
        device_public_key: pair_pk,
        epoch: 1,
        autorizzazione: FirmaAutorizzazione::diretta(vec![7_u8; 64]).unwrap(),
    };
    store
        .salva_dispositivo_collegato(&alice, &cert, 100)
        .unwrap();

    // When: symmetric auth updates the stored public key in SQLite
    store
        .aggiorna_chiave_pubblica_dispositivo(&alice, &dev, &identity_pk, 200)
        .unwrap();
    let (reloaded, _) = store.carica_stato(200).unwrap();

    // Then: reload yields the upgraded identity public key, never the stale pairing key
    assert_eq!(reloaded.dispositivi_collegati.len(), 1);
    assert_eq!(
        reloaded.dispositivi_collegati[0].1.device_public_key,
        identity_pk
    );
}

fn explain_plan_details(conn: &Connection, sql: &str) -> Vec<String> {
    let mut stmt = conn.prepare(&format!("EXPLAIN QUERY PLAN {sql}")).unwrap();
    stmt.query_map([], |row| row.get::<_, String>(3))
        .unwrap()
        .collect::<Result<Vec<_>, _>>()
        .unwrap()
}

#[test]
fn fitness_hot_queries_use_indexes_without_full_table_scans() {
    // Given: an initialized SqliteStore with all schema migrations & indexes applied
    let store = SqliteStore::in_memory().unwrap();
    let conn = store.lock_conn().unwrap();

    let queries = [
        (
            "enqueue_expiry_cleanup",
            "DELETE FROM offline_queue WHERE recipient_id = 'A' AND expires_at <= 100",
        ),
        (
            "enqueue_count_with_device",
            "SELECT COUNT(*) FROM offline_queue WHERE recipient_id = 'A' AND target_device_id = 'D' AND kind = 'message'",
        ),
        (
            "enqueue_count_without_device",
            "SELECT COUNT(*) FROM offline_queue WHERE recipient_id = 'A' AND target_device_id IS NULL AND kind = 'message'",
        ),
        (
            "rimuovi_coda_per_blocco_indexed",
            "DELETE FROM offline_queue WHERE recipient_id = 'A' AND sender_id = 'B'",
        ),
        (
            "rimuovi_coda_per_blocco_null_fallback",
            "SELECT id, payload_json FROM offline_queue WHERE recipient_id = 'A' AND sender_id IS NULL",
        ),
        (
            "rimuovi_invito_accodato",
            "DELETE FROM offline_queue WHERE recipient_id = 'A' AND group_id = 'G' AND kind = 'control' AND CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.type') END = 'group.invite.received'",
        ),
        (
            "drena_filtrato_all",
            "SELECT id, payload_json FROM offline_queue WHERE recipient_id = 'A' ORDER BY id ASC",
        ),
        (
            "drena_filtrato_device",
            "SELECT id, payload_json FROM offline_queue WHERE recipient_id = 'A' AND (target_device_id IS NULL OR target_device_id = 'D') ORDER BY id ASC",
        ),
        (
            "drena_filtrato_group",
            "SELECT id, payload_json FROM offline_queue WHERE recipient_id = 'A' AND group_id = 'G' ORDER BY id ASC",
        ),
        (
            "drena_filtrato_device_and_group",
            "SELECT id, payload_json FROM offline_queue WHERE recipient_id = 'A' AND group_id = 'G' AND (target_device_id IS NULL OR target_device_id = 'D') ORDER BY id ASC",
        ),
        (
            "declassa_relazioni_offline",
            "UPDATE verified_relationships SET offline_capable = 0, updated_at = 100 WHERE id_a = 'A' OR id_b = 'A'",
        ),
        (
            "aggiorna_nickname_identities_meta",
            "UPDATE identities_meta SET nickname = 'n', nickname_updated_at = 2, updated_at = 100 WHERE tacitus_id = 'A'",
        ),
        (
            "aggiorna_nickname_contact_requests",
            "UPDATE contact_requests SET from_nickname = 'n' WHERE from_id = 'A'",
        ),
        (
            "aggiorna_nickname_group_members",
            "UPDATE group_members SET nickname = 'n', updated_at = 100 WHERE tacitus_id = 'A'",
        ),
        (
            "aggiorna_nickname_group_invites",
            "UPDATE group_invites SET creator_identity_nickname = COALESCE(creator_identity_nickname, creator_nickname), creator_nickname = 'n' WHERE creator_id = 'A'",
        ),
    ];

    // When / Then: every hot query MUST use an index / primary key and NEVER do a full SCAN
    for (name, sql) in queries {
        let plan = explain_plan_details(&conn, sql);
        let joined = plan.join(" | ");
        assert!(
            !joined.contains("SCAN "),
            "query `{name}` performed a full table SCAN: {joined}"
        );
        assert!(
            joined.contains("USING INDEX")
                || joined.contains("USING COVERING INDEX")
                || joined.contains("USING PRIMARY KEY"),
            "query `{name}` did not use an index or primary key: {joined}"
        );
    }
}

#[test]
fn legacy_migration_backfills_sender_and_group_columns_and_indexed_deletes_work() {
    // Given: a legacy SQLite DB without sender_id / group_id columns on offline_queue
    let path = std::env::temp_dir().join(format!(
        "tacitus_backfill_test_{}.db",
        std::time::SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    let _ = std::fs::remove_file(&path);
    let alice = TacitusId::from_bytes([0x91; 16]);
    let bob = TacitusId::from_bytes([0x92; 16]);
    let carol = TacitusId::from_bytes([0x93; 16]);
    let gid1 = GroupId::from_bytes([0xA1; 16]);
    let gid2 = GroupId::from_bytes([0xA2; 16]);
    let now = 5_000_000_i64;
    {
        let conn = Connection::open(&path).unwrap();
        conn.execute_batch(
            "CREATE TABLE offline_queue (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                recipient_id TEXT NOT NULL,
                target_device_id TEXT,
                kind TEXT NOT NULL CHECK (kind IN ('message', 'control')),
                payload_json TEXT NOT NULL,
                created_at INTEGER NOT NULL,
                expires_at INTEGER NOT NULL
            );",
        )
        .unwrap();
        let dm_alice_bob = serde_json::to_string(&FrameServer::MessaggioRicevuto {
            v: 3,
            from_id: alice.to_string(),
            from_device_id: None,
            body: Arc::from("dm-from-alice"),
        })
        .unwrap();
        let grp_msg_carol = serde_json::to_string(&FrameServer::MessaggioGruppoRicevuto {
            v: 3,
            group_id: gid1.to_string(),
            from_id: carol.to_string(),
            from_device_id: None,
            body: Arc::from("grp1-from-carol"),
        })
        .unwrap();
        let grp_inv_gid1 = serde_json::to_string(&FrameServer::InvitoGruppoRicevuto {
            v: 3,
            group_id: gid1.to_string(),
            group_name: "GruppoUno".to_owned(),
            creator_id: alice.to_string(),
            creator_nickname: "alice".to_owned(),
            creator_identity_nickname: Some("alice".to_owned()),
            creator_public_key: URL_SAFE_NO_PAD.encode([1_u8; 65]),
            member_epoch: 1,
            member_signature: URL_SAFE_NO_PAD.encode([2_u8; 64]),
        })
        .unwrap();
        let grp_msg_gid2 = serde_json::to_string(&FrameServer::MessaggioGruppoRicevuto {
            v: 3,
            group_id: gid2.to_string(),
            from_id: carol.to_string(),
            from_device_id: None,
            body: Arc::from("grp2-from-carol"),
        })
        .unwrap();
        for (kind, json) in [
            ("message", dm_alice_bob),
            ("message", grp_msg_carol),
            ("control", grp_inv_gid1),
            ("message", grp_msg_gid2),
        ] {
            conn.execute(
                "INSERT INTO offline_queue (recipient_id, kind, payload_json, created_at, expires_at)
                 VALUES (?1, ?2, ?3, ?4, ?5)",
                params![bob.as_str(), kind, json, now, now + OFFLINE_QUEUE_TTL_SECS],
            )
            .unwrap();
        }
    }

    // When: opening SqliteStore migrates and backfills sender_id & group_id
    let store = SqliteStore::open(Some(&path)).unwrap();

    // Then: filtered SQL group drain returns only gid1 rows
    let (gid1_rows, _) = store
        .drena_coda_gruppo_dispositivo(&bob, None, &gid1, now)
        .unwrap();
    assert_eq!(gid1_rows.len(), 2);

    // Removing queued invite for gid1 deletes only the invite control row (leaves gid1 group message intact)
    let removed_invites = store.rimuovi_invito_accodato(&bob, &gid1).unwrap();
    assert_eq!(removed_invites, 1);
    let (gid1_after_inv, _) = store
        .drena_coda_gruppo_dispositivo(&bob, None, &gid1, now)
        .unwrap();
    assert_eq!(gid1_after_inv.len(), 1);

    // Blocking alice removes the backfilled DM from alice while preserving carol's group messages
    let removed_block = store.rimuovi_coda_per_blocco(&bob, &alice).unwrap();
    assert_eq!(removed_block, 1);
    let (remaining, _) = store
        .drena_coda_offline_dispositivo(&bob, None, now)
        .unwrap();
    assert_eq!(remaining.len(), 2);
    assert_eq!(store.cached_offline_queue_depth(), 2);

    drop(store);
    let _ = std::fs::remove_file(&path);
}

#[test]
fn batch_offline_enqueue_handles_mixed_queue_full_in_single_transaction() {
    // Given: bob's queue is full (200 messages) while carol and dave have empty queues
    let store = SqliteStore::in_memory().unwrap();
    let alice = TacitusId::from_bytes([0xB1; 16]);
    let bob = TacitusId::from_bytes([0xB2; 16]);
    let carol = TacitusId::from_bytes([0xB3; 16]);
    let dave = TacitusId::from_bytes([0xB4; 16]);
    let gid = GroupId::from_bytes([0xC1; 16]);
    let now = 6_000_000_i64;

    for i in 0..MAX_OFFLINE_MESSAGES_PER_RECIPIENT {
        store
            .enqueue_offline_raw(&bob, QueueKind::Message, &format!("fill-{i}"), now)
            .unwrap();
    }
    let evento = EventoSessione::MessaggioGruppoRicevuto {
        group_id: gid.clone(),
        mittente: alice,
        mittente_device_id: None,
        corpo: CorpoCifrato::new("group-fanout-cipher").unwrap(),
    };

    // When: enqueuing one group message across bob, carol, and dave in a single batch transaction
    let esiti = store
        .accoda_eventi_offline_batch(
            &[
                (bob.clone(), None),
                (carol.clone(), None),
                (dave.clone(), None),
            ],
            &evento,
            now,
        )
        .unwrap();

    // Then: bob reports CodaPiena, carol & dave succeed, cached depth matches SQLite count
    assert_eq!(esiti.len(), 3);
    assert!(matches!(
        esiti[0],
        EsitoAccodamentoOffline::CodaPiena { .. }
    ));
    assert!(matches!(esiti[1], EsitoAccodamentoOffline::Accodato { .. }));
    assert!(matches!(esiti[2], EsitoAccodamentoOffline::Accodato { .. }));
    assert_eq!(
        store.cached_offline_queue_depth(),
        MAX_OFFLINE_MESSAGES_PER_RECIPIENT + 2
    );
    assert_eq!(
        store.count_offline_queue().unwrap(),
        MAX_OFFLINE_MESSAGES_PER_RECIPIENT + 2
    );
    let (carol_rows, _) = store
        .drena_coda_gruppo_dispositivo(&carol, None, &gid, now)
        .unwrap();
    let (dave_rows, _) = store
        .drena_coda_gruppo_dispositivo(&dave, None, &gid, now)
        .unwrap();
    assert_eq!(carol_rows.len(), 1);
    assert_eq!(dave_rows.len(), 1);
}

#[test]
fn filtered_drain_by_device_and_group_and_null_sender_fallback_behave_accurately() {
    // Given: queued rows across 2 groups and 2 devices plus a legacy row with NULL sender_id
    let store = SqliteStore::in_memory().unwrap();
    let alice = TacitusId::from_bytes([0xD1; 16]);
    let bob = TacitusId::from_bytes([0xD2; 16]);
    let dev_a = DeviceId::parse(&tacitus_protocol::generate_device_id().unwrap()).unwrap();
    let dev_b = DeviceId::parse(&tacitus_protocol::generate_device_id().unwrap()).unwrap();
    let gid1 = GroupId::from_bytes([0xE1; 16]);
    let gid2 = GroupId::from_bytes([0xE2; 16]);
    let now = 7_000_000_i64;

    let ev_gid1_untargeted = EventoSessione::MessaggioGruppoRicevuto {
        group_id: gid1.clone(),
        mittente: alice.clone(),
        mittente_device_id: None,
        corpo: CorpoCifrato::new("g1-all").unwrap(),
    };
    let ev_gid1_dev_a = EventoSessione::PayloadPairwiseGruppoRicevuto {
        group_id: gid1.clone(),
        mittente: alice.clone(),
        mittente_device_id: None,
        tipo: TipoPayloadPairwiseGruppo::SenderKey,
        corpo: CorpoCifrato::new("g1-dev-a").unwrap(),
    };
    let ev_gid1_dev_b = EventoSessione::PayloadPairwiseGruppoRicevuto {
        group_id: gid1.clone(),
        mittente: alice.clone(),
        mittente_device_id: None,
        tipo: TipoPayloadPairwiseGruppo::SenderKey,
        corpo: CorpoCifrato::new("g1-dev-b").unwrap(),
    };
    let ev_gid2_dev_a = EventoSessione::MessaggioGruppoRicevuto {
        group_id: gid2.clone(),
        mittente: alice.clone(),
        mittente_device_id: None,
        corpo: CorpoCifrato::new("g2-dev-a").unwrap(),
    };
    store
        .accoda_offline_dispositivo(&bob, None, &ev_gid1_untargeted, now)
        .unwrap();
    store
        .accoda_offline_dispositivo(&bob, Some(&dev_a), &ev_gid1_dev_a, now)
        .unwrap();
    store
        .accoda_offline_dispositivo(&bob, Some(&dev_b), &ev_gid1_dev_b, now)
        .unwrap();
    store
        .accoda_offline_dispositivo(&bob, Some(&dev_a), &ev_gid2_dev_a, now)
        .unwrap();

    // When: draining gid1 for dev_a
    let (gid1_for_a, _) = store
        .drena_coda_gruppo_dispositivo(&bob, Some(&dev_a), &gid1, now)
        .unwrap();

    // Then: only untargeted gid1 + dev_a gid1 rows are returned (dev_b & gid2 excluded in SQL)
    assert_eq!(gid1_for_a.len(), 2);

    // Given: a manually inserted legacy row with sender_id = NULL from alice
    {
        let conn = store.lock_conn().unwrap();
        let raw_dm = serde_json::to_string(&FrameServer::MessaggioRicevuto {
            v: 3,
            from_id: alice.to_string(),
            from_device_id: None,
            body: Arc::from("null-sender-dm"),
        })
        .unwrap();
        conn.execute(
            "INSERT INTO offline_queue (recipient_id, kind, payload_json, sender_id, group_id, created_at, expires_at)
             VALUES (?1, 'message', ?2, NULL, NULL, ?3, ?4)",
            params![bob.as_str(), raw_dm, now, now + OFFLINE_QUEUE_TTL_SECS],
        )
        .unwrap();
        store.update_queue_depth(&conn, 1, 0);
    }

    // When: blocking alice removes both indexed sender_id rows and the NULL sender_id fallback row
    let removed = store.rimuovi_coda_per_blocco(&bob, &alice).unwrap();

    // Then: all 5 rows from alice are removed and cached depth reaches 0
    assert_eq!(removed, 5);
    assert_eq!(store.cached_offline_queue_depth(), 0);
    assert_eq!(store.count_offline_queue().unwrap(), 0);
}

#[test]
fn errore_archivio_preserva_operazione_e_dettaglio_diagnostico_sqlite() {
    // Given: a SqliteStore whose `blocks` table has been dropped and another with a poisoned mutex
    let store = SqliteStore::in_memory().unwrap();
    {
        let conn = store.lock_conn().unwrap();
        conn.execute_batch("DROP TABLE blocks;").unwrap();
    }
    let alice = TacitusId::from_bytes([0xF1; 16]);
    let bob = TacitusId::from_bytes([0xF2; 16]);
    let blocco = Blocco::new(alice.clone(), bob);

    let poisoned = SqliteStore::in_memory().unwrap();
    let cloned = poisoned.clone();
    let _ = std::thread::spawn(move || {
        let _guard = cloned.conn.lock().unwrap();
        panic!("poison for diagnostic test");
    })
    .join();

    // When: triggering SQLite and lock failures through narrow ports
    let sql_err = store
        .aggiungi_blocco(&blocco)
        .expect_err("must surface structured sqlite error");
    let lock_err = poisoned
        .drena_coda_offline_dispositivo(&alice, None, 100)
        .expect_err("must surface structured lock error");

    // Then: ErroreArchivio preserves operazione, diagnostic dettaglio, and Display formatting
    assert_eq!(sql_err.operazione, "aggiungi_blocco");
    assert!(
        sql_err.dettaglio.contains("no such table"),
        "unexpected sqlite dettaglio: {}",
        sql_err.dettaglio
    );
    assert!(sql_err.to_string().contains("aggiungi_blocco"));
    assert!(sql_err.to_string().contains("no such table"));

    assert_eq!(lock_err.operazione, "drena_coda_offline_dispositivo");
    assert!(
        lock_err.dettaglio.contains("lock sqlite avvelenato"),
        "unexpected lock dettaglio: {}",
        lock_err.dettaglio
    );
    assert!(
        lock_err
            .to_string()
            .contains("drena_coda_offline_dispositivo")
    );
}

#[test]
fn tutti_gli_undici_eventi_offline_roundtrip_via_frame_server_e_archivio_push_port() {
    // Given: all 11 queueable EventoSessione variants and an ArchivioPush trait object
    let store = SqliteStore::in_memory().unwrap();
    let alice = TacitusId::from_bytes([0x11; 16]);
    let bob = TacitusId::from_bytes([0x22; 16]);
    let gid = GroupId::from_bytes([0x33; 16]);
    let dev = DeviceId::parse(&tacitus_protocol::generate_device_id().unwrap()).unwrap();
    let nome = NomeGruppo::parse("TeamOffline").unwrap();
    let now = 8_000_000_i64;

    let eventi = vec![
        EventoSessione::PayloadRicevuto {
            mittente: alice.clone(),
            mittente_device_id: Some(dev.clone()),
            tipo: TipoPayload::Handshake,
            corpo: CorpoCifrato::new("hs-body").unwrap(),
        },
        EventoSessione::PayloadRicevuto {
            mittente: alice.clone(),
            mittente_device_id: Some(dev.clone()),
            tipo: TipoPayload::Messaggio,
            corpo: CorpoCifrato::new("msg-body").unwrap(),
        },
        EventoSessione::MessaggioGruppoRicevuto {
            group_id: gid.clone(),
            mittente: alice.clone(),
            mittente_device_id: Some(dev.clone()),
            corpo: CorpoCifrato::new("grp-body").unwrap(),
        },
        EventoSessione::PayloadPairwiseGruppoRicevuto {
            group_id: gid.clone(),
            mittente: alice.clone(),
            mittente_device_id: Some(dev.clone()),
            tipo: TipoPayloadPairwiseGruppo::SenderKey,
            corpo: CorpoCifrato::new("pw-body").unwrap(),
        },
        EventoSessione::InvitoGruppoRicevuto {
            group_id: gid.clone(),
            nome,
            creatore_id: alice.clone(),
            creatore_nickname: "alice".to_owned(),
            creatore_identity_nickname: Some("alice".to_owned()),
            creatore_chiave_pubblica: vec![4_u8; 65],
            epoca: 1,
            firma: vec![5_u8; 64],
        },
        EventoSessione::InvitoGruppoAnnullato {
            richiesta: None,
            group_id: gid.clone(),
            destinatario: bob.clone(),
        },
        EventoSessione::InvitoGruppoAccettato {
            group_id: gid.clone(),
            destinatario: bob.clone(),
            epoca: 2,
        },
        EventoSessione::InvitoGruppoRifiutato {
            richiesta: None,
            group_id: gid.clone(),
            destinatario: bob.clone(),
        },
        EventoSessione::MembroGruppoUscito {
            group_id: gid.clone(),
            tacitus_id: alice.clone(),
        },
        EventoSessione::MembroGruppoRimosso {
            richiesta: None,
            group_id: gid.clone(),
            revoca: RevocaGruppo::new(bob.clone(), 3, vec![6_u8; 64]).unwrap(),
        },
        EventoSessione::GruppoSciolto {
            group_id: gid,
            firma: vec![7_u8; 64],
        },
    ];

    // When: enqueueing all 11 variants through CodaOffline and draining back
    for ev in &eventi {
        let esito = store
            .accoda_offline_dispositivo(&bob, None, ev, now)
            .unwrap();
        assert!(matches!(esito, EsitoAccodamentoOffline::Accodato { .. }));
    }
    let (drenati, _) = store
        .drena_coda_offline_dispositivo(&bob, None, now)
        .unwrap();

    // Then: every single variant round-trips identically through FrameServer
    let decoded: Vec<EventoSessione> = drenati.into_iter().map(|v| v.evento).collect();
    assert_eq!(decoded, eventi);

    // And: narrow ArchivioPush port supports full subscription lifecycle
    let push_port: Arc<dyn ArchivioPush> = Arc::new(store);
    assert_eq!(
        push_port
            .salva_sottoscrizione_push(&bob, "https://push.example/1", "p256", "auth", now)
            .unwrap(),
        1
    );
    assert_eq!(push_port.conta_iscrizioni_push().unwrap(), 1);
    assert_eq!(push_port.elenca_sottoscrizioni_push(&bob).unwrap().len(), 1);
    assert_eq!(
        push_port
            .rimuovi_sottoscrizione_push_per_endpoint("https://push.example/1")
            .unwrap(),
        (true, 0)
    );
}
