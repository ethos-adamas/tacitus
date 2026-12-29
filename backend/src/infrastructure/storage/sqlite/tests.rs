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
        dispositivi::{
            CertificatoDispositivo, DeviceId, FirmaAutorizzazione, MAX_PAIRING_PREKEY_BYTES,
            MAX_PAIRING_PREKEYS_PER_IDENTITY, PAIRING_PREKEY_TTL_SECS,
        },
        gruppi::{GroupId, NomeGruppo, RevocaGruppo, TipoPayloadPairwiseGruppo},
        identita::TacitusId,
        relay::{CorpoCifrato, TipoPayload},
        relazioni::{BLOCK_TOMBSTONE_TTL_SECS, Blocco},
    },
    infrastructure::wire::{FrameServer, VERSIONE_PROTOCOLLO},
};
use tacitus_protocol::{HYBRID_PUBLIC_KEY_LEN, HYBRID_SIGNATURE_LEN, HybridSigningKey};

fn fake_hybrid_pk(fill: u8) -> Vec<u8> {
    let mut pk = vec![fill; HYBRID_PUBLIC_KEY_LEN];
    pk[0] = 0x05;
    pk
}

fn fake_hybrid_sig(fill: u8) -> Vec<u8> {
    let mut sig = vec![fill; HYBRID_SIGNATURE_LEN];
    sig[0] = 0x05;
    sig
}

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
        let conn = store.lock_writer().unwrap();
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
    let conn = store.lock_writer().unwrap();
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
        let _guard = cloned.writer.lock().unwrap();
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
                params![gid.as_str(), bob.as_str(), alice.as_str(), fake_hybrid_pk(1), fake_hybrid_sig(2), now, now + GROUP_INVITE_TTL_SECS],
            )
            .unwrap();
        let legacy_payload = serde_json::to_string(&FrameServer::MessaggioRicevuto {
            v: VERSIONE_PROTOCOLLO,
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
    let pair_pk = fake_hybrid_pk(4);
    let identity_pk = fake_hybrid_pk(9);
    let cert = CertificatoDispositivo {
        device_id: dev.clone(),
        label: "Tablet".to_owned(),
        device_public_key: pair_pk,
        epoch: 1,
        autorizzazione: FirmaAutorizzazione::diretta(fake_hybrid_sig(7)).unwrap(),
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
    let conn = store.lock_writer().unwrap();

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
        (
            "leggi_meta_identita",
            "SELECT nickname, COALESCE(identity_nickname, nickname), nickname_updated_at, public_key, features_json FROM identities_meta WHERE tacitus_id = 'A'",
        ),
        (
            "list_push_subscriptions",
            "SELECT id, tacitus_id, endpoint, p256dh, auth, updated_at FROM push_subscriptions WHERE tacitus_id = 'A' ORDER BY updated_at DESC, id DESC",
        ),
        (
            "pairing_prekey_lookup",
            "SELECT bundle_json, commitment_hex, expires_at FROM pairing_prekeys WHERE tacitus_id = 'A' AND device_id = 'D' AND expires_at > 100",
        ),
        (
            "pairing_prekey_expiry_sweep",
            "DELETE FROM pairing_prekeys WHERE expires_at <= 100",
        ),
        (
            "pairing_prekey_delete_single",
            "DELETE FROM pairing_prekeys WHERE tacitus_id = 'A' AND device_id = 'D'",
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
            v: VERSIONE_PROTOCOLLO,
            from_id: alice.to_string(),
            from_device_id: None,
            body: Arc::from("dm-from-alice"),
        })
        .unwrap();
        let grp_msg_carol = serde_json::to_string(&FrameServer::MessaggioGruppoRicevuto {
            v: VERSIONE_PROTOCOLLO,
            group_id: gid1.to_string(),
            from_id: carol.to_string(),
            from_device_id: None,
            body: Arc::from("grp1-from-carol"),
        })
        .unwrap();
        let grp_inv_gid1 = serde_json::to_string(&FrameServer::InvitoGruppoRicevuto {
            founder_id: None,
            v: VERSIONE_PROTOCOLLO,
            group_id: gid1.to_string(),
            group_name: "GruppoUno".to_owned(),
            creator_id: alice.to_string(),
            creator_nickname: "alice".to_owned(),
            creator_identity_nickname: Some("alice".to_owned()),
            creator_public_key: URL_SAFE_NO_PAD.encode(fake_hybrid_pk(1)),
            member_epoch: 1,
            member_signature: URL_SAFE_NO_PAD.encode(fake_hybrid_sig(2)),
        })
        .unwrap();
        let grp_msg_gid2 = serde_json::to_string(&FrameServer::MessaggioGruppoRicevuto {
            v: VERSIONE_PROTOCOLLO,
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
        let conn = store.lock_writer().unwrap();
        let raw_dm = serde_json::to_string(&FrameServer::MessaggioRicevuto {
            v: 4,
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
fn drenaggio_isola_il_testo_non_utf8_e_preserva_messaggi_e_delta_fino_alla_conferma() {
    use crate::domain::dispositivi::TipoSyncDispositivo;

    // Given a message about to expire, then a malformed SQLite TEXT value between two valid frames.
    let store = SqliteStore::in_memory().unwrap();
    let alice = TacitusId::from_bytes([0xA1; 16]);
    let dev_a = DeviceId::parse(&tacitus_protocol::format_device_id(&[1; 16])).unwrap();
    let dev_b = DeviceId::parse(&tacitus_protocol::format_device_id(&[2; 16])).unwrap();
    let now = 7_000_000;
    let messaggio = EventoSessione::PayloadRicevuto {
        mittente: TacitusId::from_bytes([0xB2; 16]),
        mittente_device_id: None,
        tipo: TipoPayload::Messaggio,
        corpo: CorpoCifrato::new("msg").unwrap(),
    };
    let delta = EventoSessione::SyncDispositivoRicevuto {
        mittente_device_id: dev_a,
        tipo: TipoSyncDispositivo::Delta,
        corpo: CorpoCifrato::new("delta").unwrap(),
    };
    store
        .accoda_offline_dispositivo(&alice, None, &messaggio, now - OFFLINE_QUEUE_TTL_SECS + 1)
        .unwrap();
    store
        .accoda_offline_dispositivo(&alice, None, &messaggio, now)
        .unwrap();
    let (corrotto, _) = store
        .enqueue_offline_for_device_raw(&alice, Some(&dev_b), QueueKind::Sync, "bad", now)
        .unwrap();
    store
        .lock_writer()
        .unwrap()
        .execute(
            "UPDATE offline_queue SET payload_json = CAST(X'FF' AS TEXT) WHERE id = ?1",
            [corrotto],
        )
        .unwrap();
    store
        .accoda_offline_dispositivo(&alice, Some(&dev_b), &delta, now)
        .unwrap();

    // When the linked device reconnects at the expiry boundary.
    let (voci, scaduti) = store
        .drena_coda_offline_dispositivo(&alice, Some(&dev_b), now + 1)
        .unwrap();

    // Then both valid frames survive in order and only the expired row counts towards the TTL metric.
    assert_eq!(scaduti, 1);
    assert_eq!(voci.len(), 2);
    assert_eq!(voci[0].evento, messaggio);
    assert_eq!(voci[1].evento, delta);
    assert_eq!(store.count_offline_queue().unwrap(), 2);
    assert_eq!(store.cached_offline_queue_depth(), 2);
    assert_eq!(
        store
            .conferma_consegne_coda(&[voci[0].id, voci[1].id])
            .unwrap(),
        2
    );
    assert_eq!(store.cached_offline_queue_depth(), 0);
}

#[test]
fn errore_archivio_preserva_operazione_e_dettaglio_diagnostico_sqlite() {
    // Given: a SqliteStore whose `blocks` table has been dropped and another with a poisoned mutex
    let store = SqliteStore::in_memory().unwrap();
    {
        let conn = store.lock_writer().unwrap();
        conn.execute_batch("DROP TABLE blocks;").unwrap();
    }
    let alice = TacitusId::from_bytes([0xF1; 16]);
    let bob = TacitusId::from_bytes([0xF2; 16]);
    let blocco = Blocco::new(alice.clone(), bob);

    let poisoned = SqliteStore::in_memory().unwrap();
    let cloned = poisoned.clone();
    let _ = std::thread::spawn(move || {
        let _guard = cloned.writer.lock().unwrap();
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
            fondatore_id: None,
            group_id: gid.clone(),
            nome,
            creatore_id: alice.clone(),
            creatore_nickname: "alice".to_owned(),
            creatore_identity_nickname: Some("alice".to_owned()),
            creatore_chiave_pubblica: fake_hybrid_pk(4),
            epoca: 1,
            firma: fake_hybrid_sig(5),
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
            revoca: RevocaGruppo::new(bob.clone(), 3, fake_hybrid_sig(6)).unwrap(),
        },
        EventoSessione::GruppoSciolto {
            group_id: gid,
            firma: fake_hybrid_sig(7),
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

struct TempSqliteFile {
    path: std::path::PathBuf,
}

impl TempSqliteFile {
    fn new(prefix: &str) -> Self {
        static COUNTER: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
        let seq = COUNTER.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let nanos = std::time::SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let path = std::env::temp_dir().join(format!(
            "tacitus_{prefix}_{}_{}_{}.db",
            std::process::id(),
            nanos,
            seq
        ));
        let _ = std::fs::remove_file(&path);
        Self { path }
    }
}

impl Drop for TempSqliteFile {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.path);
        let mut wal = self.path.as_os_str().to_os_string();
        wal.push("-wal");
        let _ = std::fs::remove_file(&wal);
        let mut shm = self.path.as_os_str().to_os_string();
        shm.push("-shm");
        let _ = std::fs::remove_file(&shm);
    }
}

#[test]
fn file_backed_store_separates_wal_reader_from_writer_for_nonblocking_snapshot_reads() {
    // Given: a file-backed WAL SqliteStore seeded with committed metadata, push subscription, and offline queue item
    let db = TempSqliteFile::new("wal_rw_sep");
    let store = SqliteStore::new(&db.path).unwrap();
    let in_mem = SqliteStore::in_memory().unwrap();
    assert!(!Arc::ptr_eq(&store.writer, &store.reader));
    assert!(Arc::ptr_eq(&in_mem.writer, &in_mem.reader));

    {
        let writer = store.lock_writer().unwrap();
        let mode: String = writer
            .query_row("PRAGMA journal_mode;", [], |row| row.get(0))
            .unwrap();
        assert_eq!(mode.to_ascii_lowercase(), "wal");
    }
    {
        let reader = store.lock_reader().unwrap();
        let query_only: i64 = reader
            .query_row("PRAGMA query_only;", [], |row| row.get(0))
            .unwrap();
        assert_eq!(query_only, 1);
        assert!(
            reader
                .execute("INSERT INTO blocks (from_id, to_id) VALUES ('a', 'b')", [],)
                .is_err(),
            "reader connection must reject writes"
        );
    }

    let alice = TacitusId::from_bytes([0x31; 16]);
    let bob = TacitusId::from_bytes([0x32; 16]);
    let now = 9_000_000_i64;
    store
        .salva_meta_identita_completa(
            &alice,
            "alice",
            "alice",
            &[1_u8; 65],
            &["offline_delivery".to_owned()],
            now,
        )
        .unwrap();
    store
        .upsert_push_subscription_at(&alice, "https://push.example/alice", "p256", "auth", now)
        .unwrap();
    store
        .enqueue_offline_raw(&alice, QueueKind::Message, "committed-msg", now)
        .unwrap();

    // When: the writer holds an open uncommitted BEGIN IMMEDIATE transaction while a concurrent thread reads
    let writer = store.lock_writer().unwrap();
    let tx = writer.unchecked_transaction().unwrap();
    tx.execute(
        "INSERT INTO identities_meta (tacitus_id, nickname, identity_nickname, nickname_updated_at, public_key, features_json, updated_at)
         VALUES (?1, 'bob', 'bob', 0, ?2, '[\"offline_delivery\"]', ?3)",
        params![bob.as_str(), vec![2_u8; 65], now],
    )
    .unwrap();
    tx.execute(
        "INSERT INTO push_subscriptions (tacitus_id, endpoint, p256dh, auth, updated_at)
         VALUES (?1, 'https://push.example/bob', 'p256', 'auth', ?2)",
        params![bob.as_str(), now],
    )
    .unwrap();
    tx.execute(
        "INSERT INTO offline_queue (recipient_id, kind, payload_json, created_at, expires_at)
         VALUES (?1, 'message', 'uncommitted-msg', ?2, ?3)",
        params![bob.as_str(), now, now + OFFLINE_QUEUE_TTL_SECS],
    )
    .unwrap();

    let store_reader = store.clone();
    let alice_r = alice.clone();
    let bob_r = bob.clone();
    let reader_handle = std::thread::spawn(move || {
        let alice_meta = store_reader.leggi_meta_identita(&alice_r).unwrap();
        let bob_meta = store_reader.leggi_meta_identita(&bob_r).unwrap();
        let push_subs = store_reader.list_push_subscriptions(&alice_r).unwrap();
        let push_count = store_reader.conta_iscrizioni_push().unwrap();
        let queue_count = store_reader.conta_coda_offline().unwrap();
        (alice_meta, bob_meta, push_subs, push_count, queue_count)
    });

    // Then: reader thread finishes WITHOUT contending on writer mutex and observes committed WAL snapshot only
    let (alice_meta, bob_meta, push_subs, push_count, queue_count) = reader_handle.join().unwrap();
    assert_eq!(alice_meta.unwrap().nickname, "alice");
    assert!(bob_meta.is_none());
    assert_eq!(push_subs.len(), 1);
    assert_eq!(push_count, 1);
    assert_eq!(queue_count, 1);

    // When: writer commits and releases lock
    tx.commit().unwrap();
    store.update_queue_depth(&writer, 1, 0);
    drop(writer);

    // Then: reader immediately observes committed rows and reopening DB preserves WAL reader functionality
    assert_eq!(
        store.leggi_meta_identita(&bob).unwrap().unwrap().nickname,
        "bob"
    );
    assert_eq!(store.conta_iscrizioni_push().unwrap(), 2);
    assert_eq!(store.conta_coda_offline().unwrap(), 2);

    drop(store);
    let reopened = SqliteStore::new(&db.path).unwrap();
    assert_eq!(
        reopened
            .leggi_meta_identita(&bob)
            .unwrap()
            .unwrap()
            .nickname,
        "bob"
    );
    assert_eq!(reopened.conta_coda_offline().unwrap(), 2);
}

#[test]
fn wal_concurrent_readers_and_heavy_writers_stay_consistent_without_errors() {
    use std::sync::{
        Barrier,
        atomic::{AtomicBool, Ordering},
    };

    // Given: a real temp file-backed WAL database with seeded identities and push subscriptions
    let db = TempSqliteFile::new("wal_concurrency");
    let store = SqliteStore::new(&db.path).unwrap();
    let sender = TacitusId::from_bytes([0x50; 16]);
    let targets: Vec<TacitusId> = (1_u8..=8_u8)
        .map(|b| TacitusId::from_bytes([0x50 + b; 16]))
        .collect();
    let base_now = 10_000_000_i64;

    for (idx, tid) in targets.iter().enumerate() {
        store
            .salva_meta_identita_completa(
                tid,
                &format!("user_{idx}"),
                &format!("user_{idx}"),
                &[idx as u8 + 1; 65],
                &["offline_delivery".to_owned(), "groups".to_owned()],
                base_now,
            )
            .unwrap();
        store
            .salva_sottoscrizione_push(
                tid,
                &format!("https://push.example/u/{idx}"),
                "p256",
                "auth",
                base_now,
            )
            .unwrap();
    }

    let barrier = Arc::new(Barrier::new(7));
    let writers_done = Arc::new(AtomicBool::new(false));
    let mut writer_handles = Vec::new();
    let mut reader_handles = Vec::new();

    // When: 3 heavy writer threads run concurrently with 4 reader threads
    // Writer 1: batch offline enqueues
    {
        let store = store.clone();
        let barrier = Arc::clone(&barrier);
        let sender = sender.clone();
        let targets = targets.clone();
        writer_handles.push(std::thread::spawn(move || -> Result<usize, String> {
            barrier.wait();
            let mut total_enqueued = 0_usize;
            let gid = GroupId::from_bytes([0x77; 16]);
            for round in 0..25_i64 {
                let recipients: Vec<(TacitusId, Option<DeviceId>)> = targets
                    .iter()
                    .take(4)
                    .map(|tid| (tid.clone(), None))
                    .collect();
                let evento = EventoSessione::MessaggioGruppoRicevuto {
                    group_id: gid.clone(),
                    mittente: sender.clone(),
                    mittente_device_id: None,
                    corpo: CorpoCifrato::new(format!("batch-payload-{round}")).unwrap(),
                };
                let esiti = store
                    .accoda_eventi_offline_batch(&recipients, &evento, base_now + round)
                    .map_err(|e| e.to_string())?;
                total_enqueued += esiti
                    .iter()
                    .filter(|e| matches!(e, EsitoAccodamentoOffline::Accodato { .. }))
                    .count();
            }
            Ok(total_enqueued)
        }));
    }

    // Writer 2: periodic expiry sweeps
    {
        let store = store.clone();
        let barrier = Arc::clone(&barrier);
        writer_handles.push(std::thread::spawn(move || -> Result<usize, String> {
            barrier.wait();
            let mut expired = 0_usize;
            for step in 0..40_i64 {
                let (removed, _) = store
                    .pulisci_scadenze_dettagliato(base_now + step)
                    .map_err(|e| e.to_string())?;
                expired += removed;
            }
            Ok(expired)
        }));
    }

    // Writer 3: identity metadata upserts
    {
        let store = store.clone();
        let barrier = Arc::clone(&barrier);
        let targets = targets.clone();
        writer_handles.push(std::thread::spawn(move || -> Result<usize, String> {
            barrier.wait();
            for step in 0..40_usize {
                let tid = &targets[step % targets.len()];
                store
                    .salva_meta_identita_completa(
                        tid,
                        &format!("user_{}", step % targets.len()),
                        &format!("user_{}", step % targets.len()),
                        &[(step % targets.len()) as u8 + 1; 65],
                        &["offline_delivery".to_owned(), "groups".to_owned()],
                        base_now + step as i64,
                    )
                    .map_err(|e| e.to_string())?;
            }
            Ok(40)
        }));
    }

    // 4 concurrent reader threads exercising list_push_subscriptions, leggi_meta_identita, conta_coda_offline, conta_iscrizioni_push
    for reader_id in 0..4_usize {
        let store = store.clone();
        let barrier = Arc::clone(&barrier);
        let writers_done = Arc::clone(&writers_done);
        let targets = targets.clone();
        reader_handles.push(std::thread::spawn(move || -> Result<usize, String> {
            barrier.wait();
            let mut ops = 0_usize;
            while !writers_done.load(Ordering::Acquire) || ops < 60 {
                let tid = &targets[(ops + reader_id) % targets.len()];
                let subs = store
                    .list_push_subscriptions(tid)
                    .map_err(|e| e.to_string())?;
                if subs.len() != 1 {
                    return Err(format!("expected 1 push subscription, got {}", subs.len()));
                }
                let meta = store
                    .leggi_meta_identita(tid)
                    .map_err(|e| e.to_string())?
                    .ok_or_else(|| "missing seeded identity metadata".to_owned())?;
                if meta.tacitus_id != *tid {
                    return Err("mismatched tacitus_id in reader".to_owned());
                }
                let _queue_len = store.conta_coda_offline().map_err(|e| e.to_string())?;
                let push_total = store.conta_iscrizioni_push().map_err(|e| e.to_string())?;
                if push_total != targets.len() {
                    return Err(format!(
                        "expected {} push subscriptions, got {}",
                        targets.len(),
                        push_total
                    ));
                }
                ops += 1;
                if ops >= 200 && writers_done.load(Ordering::Acquire) {
                    break;
                }
            }
            Ok(ops)
        }));
    }

    let mut total_enqueued = 0_usize;
    for (idx, handle) in writer_handles.into_iter().enumerate() {
        let count = handle.join().unwrap().unwrap();
        if idx == 0 {
            total_enqueued = count;
        }
    }
    writers_done.store(true, Ordering::Release);

    for handle in reader_handles {
        let ops = handle.join().unwrap().unwrap();
        assert!(ops >= 60);
    }

    // Then: 0 errors across all threads and consistent committed state across reader & cached depth
    assert_eq!(total_enqueued, 100);
    assert_eq!(store.conta_coda_offline().unwrap(), 100);
    assert_eq!(store.cached_offline_queue_depth(), 100);
    assert_eq!(store.count_offline_queue().unwrap(), 100);
    assert_eq!(store.conta_iscrizioni_push().unwrap(), targets.len());
}

#[test]
fn salva_dispositivo_con_pairing_bundle_commits_or_rolls_back_atomically() {
    // Given: a SqliteStore and two linked device certificates with pairing key bundles
    let store = SqliteStore::in_memory().unwrap();
    let alice = TacitusId::from_bytes([0x61; 16]);
    let dev1 = DeviceId::parse(&tacitus_protocol::generate_device_id().unwrap()).unwrap();
    let dev2 = DeviceId::parse(&tacitus_protocol::generate_device_id().unwrap()).unwrap();
    let now = 11_000_000_i64;
    let cert1 = CertificatoDispositivo {
        device_id: dev1.clone(),
        label: "Laptop".to_owned(),
        device_public_key: fake_hybrid_pk(1),
        epoch: 1,
        autorizzazione: FirmaAutorizzazione::diretta(fake_hybrid_sig(11)).unwrap(),
    };
    let cert2 = CertificatoDispositivo {
        device_id: dev2.clone(),
        label: "Phone".to_owned(),
        device_public_key: fake_hybrid_pk(2),
        epoch: 1,
        autorizzazione: FirmaAutorizzazione::diretta(fake_hybrid_sig(12)).unwrap(),
    };

    // When 1: happy path commits device and pairing key bundle in one transaction
    store
        .salva_dispositivo_con_pairing_bundle(
            &alice,
            &cert1,
            Some(("opaque-bundle-1", now + 600)),
            now,
        )
        .unwrap();

    // Then 1: both linked_devices and pairing_key_bundles are persisted
    let (reloaded, _) = store.carica_stato(now).unwrap();
    assert_eq!(reloaded.dispositivi_collegati.len(), 1);
    assert_eq!(reloaded.dispositivi_collegati[0].1.device_id, dev1);
    assert_eq!(
        store
            .consuma_pairing_key_bundle(&alice, &dev1, now)
            .unwrap(),
        Some("opaque-bundle-1".to_owned())
    );

    // Given 2: an injected SQLite failure on the second table write (`pairing_key_bundles`)
    {
        let writer = store.lock_writer().unwrap();
        writer
            .execute_batch(
                "CREATE TRIGGER fail_pairing_insert
                 BEFORE INSERT ON pairing_key_bundles
                 BEGIN
                     SELECT RAISE(ABORT, 'injected_pairing_bundle_failure');
                 END;",
            )
            .unwrap();
    }

    // When 2: attempting atomic device + pairing bundle persistence for dev2
    let err = store
        .salva_dispositivo_con_pairing_bundle(
            &alice,
            &cert2,
            Some(("opaque-bundle-2", now + 600)),
            now + 10,
        )
        .expect_err("must fail and roll back when second write fails");

    // Then 2: structured error surfaced and ZERO partial `linked_devices` row exists for dev2
    assert_eq!(err.operazione, "salva_dispositivo_con_pairing_bundle");
    assert!(
        err.dettaglio.contains("injected_pairing_bundle_failure"),
        "unexpected error dettaglio: {}",
        err.dettaglio
    );
    let (after_rollback, _) = store.carica_stato(now + 10).unwrap();
    assert_eq!(after_rollback.dispositivi_collegati.len(), 1);
    assert_eq!(after_rollback.dispositivi_collegati[0].1.device_id, dev1);
    assert_eq!(
        store
            .consuma_pairing_key_bundle(&alice, &dev2, now + 10)
            .unwrap(),
        None
    );
}

#[test]
fn persisti_registrazione_identita_commits_or_rolls_back_all_tables_atomically() {
    use crate::application::ports::archivio_relay::RegistrazioneIdentitaPersistenza;

    // Given: pre-seeded linked device, expired block tombstone, and two offline-capable relationships
    let store = SqliteStore::in_memory().unwrap();
    let alice = TacitusId::from_bytes([0x71; 16]);
    let bob = TacitusId::from_bytes([0x72; 16]);
    let carol = TacitusId::from_bytes([0x73; 16]);
    let dave = TacitusId::from_bytes([0x74; 16]);
    let eve = TacitusId::from_bytes([0x75; 16]);
    let dev_a = DeviceId::parse(&tacitus_protocol::generate_device_id().unwrap()).unwrap();
    let old_pk = fake_hybrid_pk(4);
    let new_pk = fake_hybrid_pk(9);
    let t0 = 12_000_000_i64;
    let now = t0 + BLOCK_TOMBSTONE_TTL_SECS + 100;

    let cert = CertificatoDispositivo {
        device_id: dev_a.clone(),
        label: "Desktop".to_owned(),
        device_public_key: old_pk.clone(),
        epoch: 1,
        autorizzazione: FirmaAutorizzazione::diretta(fake_hybrid_sig(7)).unwrap(),
    };
    store
        .salva_dispositivo_collegato(&alice, &cert, t0)
        .unwrap();
    store
        .rimuovi_blocco_con_tombstone(&Blocco::new(alice.clone(), dave.clone()), t0)
        .unwrap();
    store.salva_relazione(&alice, &bob, true, t0).unwrap();
    store.salva_relazione(&alice, &carol, true, t0).unwrap();

    // Inject failure on the final step (downgrading remaining verified_relationships)
    {
        let writer = store.lock_writer().unwrap();
        writer
            .execute_batch(
                "CREATE TRIGGER fail_rel_downgrade
                 BEFORE UPDATE ON verified_relationships
                 BEGIN
                     SELECT RAISE(ABORT, 'injected_downgrade_failure');
                 END;",
            )
            .unwrap();
    }

    let features = vec!["groups".to_owned()];
    let blocchi = vec![Blocco::new(alice.clone(), eve.clone())];
    let da_rimuovere = vec![bob.clone()];
    let dati = RegistrazioneIdentitaPersistenza {
        tacitus_id: &alice,
        nickname: "alice",
        identity_nickname: "alice",
        public_key: &new_pk,
        features: &features,
        blocchi_attivi: &blocchi,
        aggiorna_dispositivo: Some(&dev_a),
        declassa_relazioni_offline: true,
        relazioni_da_rimuovere: &da_rimuovere,
        ora: now,
    };

    // When 1: registration persistence fails on the last SQL statement in the Unit-of-Work
    let err = store
        .persisti_registrazione_identita(&dati)
        .expect_err("must roll back entire registration transaction on error");

    // Then 1: ZERO partial writes remain across identities_meta, blocks, block_tombstones, linked_devices, verified_relationships
    assert_eq!(err.operazione, "persisti_registrazione_identita");
    assert!(
        err.dettaglio.contains("injected_downgrade_failure"),
        "unexpected error dettaglio: {}",
        err.dettaglio
    );
    assert!(store.leggi_meta_identita(&alice).unwrap().is_none());
    {
        let reader = store.lock_reader().unwrap();
        let blocks_count: i64 = reader
            .query_row("SELECT COUNT(*) FROM blocks", [], |r| r.get(0))
            .unwrap();
        let tombstones_count: i64 = reader
            .query_row("SELECT COUNT(*) FROM block_tombstones", [], |r| r.get(0))
            .unwrap();
        let stored_pk: Vec<u8> = reader
            .query_row(
                "SELECT device_public_key FROM linked_devices WHERE tacitus_id = ?1 AND device_id = ?2",
                params![alice.as_str(), dev_a.as_str()],
                |r| r.get(0),
            )
            .unwrap();
        let rel_count: i64 = reader
            .query_row(
                "SELECT COUNT(*) FROM verified_relationships WHERE offline_capable = 1",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(blocks_count, 0, "blocks must be rolled back");
        assert_eq!(
            tombstones_count, 1,
            "expired tombstone delete must be rolled back"
        );
        assert_eq!(
            stored_pk, old_pk,
            "linked_devices key update must be rolled back"
        );
        assert_eq!(
            rel_count, 2,
            "deleted/downgraded relationships must be rolled back"
        );
    }

    // When 2: removing the injected trigger and re-running the exact same Unit-of-Work
    {
        let writer = store.lock_writer().unwrap();
        writer
            .execute_batch("DROP TRIGGER fail_rel_downgrade;")
            .unwrap();
    }
    store.persisti_registrazione_identita(&dati).unwrap();

    // Then 2: all 5 writes commit atomically together
    let meta = store.leggi_meta_identita(&alice).unwrap().unwrap();
    assert_eq!(meta.nickname, "alice");
    assert_eq!(meta.public_key.as_deref(), Some(new_pk.as_slice()));
    {
        let reader = store.lock_reader().unwrap();
        let blocks_count: i64 = reader
            .query_row(
                "SELECT COUNT(*) FROM blocks WHERE from_id = ?1 AND to_id = ?2",
                params![alice.as_str(), eve.as_str()],
                |r| r.get(0),
            )
            .unwrap();
        let tombstones_count: i64 = reader
            .query_row("SELECT COUNT(*) FROM block_tombstones", [], |r| r.get(0))
            .unwrap();
        let stored_pk: Vec<u8> = reader
            .query_row(
                "SELECT device_public_key FROM linked_devices WHERE tacitus_id = ?1 AND device_id = ?2",
                params![alice.as_str(), dev_a.as_str()],
                |r| r.get(0),
            )
            .unwrap();
        let bob_rel: i64 = reader
            .query_row(
                "SELECT COUNT(*) FROM verified_relationships WHERE id_a = ?1 OR id_b = ?1",
                params![bob.as_str()],
                |r| r.get(0),
            )
            .unwrap();
        let carol_cap: i64 = reader
            .query_row(
                "SELECT offline_capable FROM verified_relationships WHERE id_a = ?1 OR id_b = ?1",
                params![carol.as_str()],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(blocks_count, 1);
        assert_eq!(tombstones_count, 0);
        assert_eq!(stored_pk, new_pk);
        assert_eq!(bob_rel, 0);
        assert_eq!(carol_cap, 0);
    }
}

#[test]
fn relay_autorizza_dispositivo_rollback_impedisce_split_brain_tra_ram_e_sqlite() {
    use tacitus_protocol::{
        IdentityDocument, device_certificate_payload, generate_device_id, parse_device_id,
    };

    use crate::{
        application::relay::{ComandoRelay, ErroreRelay, Relay},
        domain::{identita::IdentitaAutenticata, relay::RichiestaId, sessioni::SessionId},
    };

    // Given: a Relay backed by SqliteStore with Alice authenticated and a failing trigger on pairing_key_bundles
    let store = Arc::new(SqliteStore::in_memory().unwrap());
    let (mut relay, _) = Relay::con_archivio(store.clone()).unwrap();
    let alice_sk = HybridSigningKey::from_parts([0x88; 32], [0x98; 32]).unwrap();
    let alice_pk = alice_sk.public_key().unwrap();
    let alice_doc = IdentityDocument::new("alice", alice_pk.clone()).unwrap();
    let alice_tid = TacitusId::from_bytes(*alice_doc.id());
    let alice = IdentitaAutenticata::new(alice_tid.clone(), "alice".to_owned(), alice_pk).unwrap();
    let dev1 = DeviceId::parse(&generate_device_id().unwrap()).unwrap();
    let session = SessionId::new("sess-uow-alice").unwrap();
    relay
        .registra_con_dettagli_dispositivo(
            alice,
            session.clone(),
            dev1,
            Some("Desktop".to_owned()),
            vec![],
            vec!["offline_delivery".to_owned()],
        )
        .0
        .unwrap();

    {
        let writer = store.lock_writer().unwrap();
        writer
            .execute_batch(
                "CREATE TRIGGER fail_uow_pairing
                 BEFORE INSERT ON pairing_key_bundles
                 BEGIN
                     SELECT RAISE(ABORT, 'simulated_uow_abort');
                 END;",
            )
            .unwrap();
    }

    let dev2_str = generate_device_id().unwrap();
    let dev2 = DeviceId::parse(&dev2_str).unwrap();
    let dev2_bytes = parse_device_id(&dev2_str).unwrap();
    let dev2_sk = HybridSigningKey::from_parts([0x89; 32], [0x99; 32]).unwrap();
    let dev2_pk = dev2_sk.public_key().unwrap();
    let sig = alice_sk
        .sign(
            &device_certificate_payload(alice_doc.id(), &dev2_bytes, &dev2_pk, "Phone", 1).unwrap(),
        )
        .unwrap();

    // When: AutorizzaDispositivo fails inside the atomic SQLite transaction
    let err = relay
        .esegui(ComandoRelay::AutorizzaDispositivo {
            sessione: session.clone(),
            richiesta: RichiestaId::new("req-uow-fail").unwrap(),
            certificato: CertificatoDispositivo {
                device_id: dev2.clone(),
                label: "Phone".to_owned(),
                device_public_key: dev2_pk,
                epoch: 1,
                autorizzazione: FirmaAutorizzazione::diretta(sig).unwrap(),
            },
            key_bundle: Some("bundle-that-fails".to_owned()),
        })
        .expect_err("must return ServizioNonDisponibile");

    // Then: neither SQLite linked_devices nor Relay in-memory device list contains dev2 (zero split-brain)
    assert_eq!(err, ErroreRelay::ServizioNonDisponibile);
    let (reloaded, _) = store.carica_stato(SqliteStore::now_unix_secs()).unwrap();
    assert!(
        reloaded
            .dispositivi_collegati
            .iter()
            .all(|(_, cert)| cert.device_id != dev2),
        "SQLite must not contain rolled-back device"
    );
    let list_events = relay
        .esegui(ComandoRelay::ElencaDispositivi {
            sessione: session,
            richiesta: RichiestaId::new("req-list").unwrap(),
        })
        .unwrap();
    let found_dev2 = list_events.iter().any(|ev| match ev {
        crate::application::relay::EventoRelay::Consegna {
            evento: EventoSessione::StatoDispositivi { dispositivi, .. },
            ..
        } => dispositivi.iter().any(|d| d.device_id == dev2),
        _ => false,
    });
    assert!(!found_dev2, "Relay RAM must not contain rolled-back device");
}

#[test]
fn voice_blobs_rispetta_ttl_cap_globale_e_pulizia_scadenze() {
    use crate::domain::relay::{MAX_VOICE_BLOB_BYTES, VOICE_BLOB_TTL_SECS};

    // Given: an in-memory SQLite store at t0
    let store = SqliteStore::in_memory().unwrap();
    let t0 = 1_750_000_000_i64;
    let payload_a = vec![0xAA_u8; 64];
    let payload_b = vec![0xBB_u8; 64];

    // When: storing a blob with 7-day TTL and reading before/after expiry
    store
        .salva_voice_blob("blob-alpha-01", &payload_a, t0, t0 + VOICE_BLOB_TTL_SECS)
        .unwrap();

    // Then: readable before expiry, hidden at/after expiry
    assert_eq!(
        store.leggi_voice_blob("blob-alpha-01", t0).unwrap(),
        Some(payload_a.clone())
    );
    assert_eq!(
        store
            .leggi_voice_blob("blob-alpha-01", t0 + VOICE_BLOB_TTL_SECS - 1)
            .unwrap(),
        Some(payload_a.clone())
    );
    assert_eq!(
        store
            .leggi_voice_blob("blob-alpha-01", t0 + VOICE_BLOB_TTL_SECS)
            .unwrap(),
        None
    );

    // When: empty or > MAX_VOICE_BLOB_BYTES blobs are attempted
    assert_eq!(
        store.salva_voice_blob("blob-empty", &[], t0, t0 + 60),
        Err(ErroreStorage::InvalidData)
    );
    let oversized = vec![0_u8; MAX_VOICE_BLOB_BYTES + 1];
    assert_eq!(
        store.salva_voice_blob("blob-too-big", &oversized, t0, t0 + 60),
        Err(ErroreStorage::PayloadTooLarge)
    );

    // When: global store cap is exceeded with active blobs, then old blob expires
    assert_eq!(
        store.salva_voice_blob_con_cap("blob-cap-fail", &payload_b, t0, t0 + 60, 100),
        Err(ErroreStorage::VoiceStoreFull)
    );
    // After t0 + VOICE_BLOB_TTL_SECS, blob-alpha-01 is expired and auto-purged before cap check
    store
        .salva_voice_blob_con_cap(
            "blob-after-expiry",
            &payload_b,
            t0 + VOICE_BLOB_TTL_SECS,
            t0 + VOICE_BLOB_TTL_SECS + 120,
            100,
        )
        .unwrap();
    assert_eq!(
        store
            .leggi_voice_blob("blob-after-expiry", t0 + VOICE_BLOB_TTL_SECS)
            .unwrap(),
        Some(payload_b)
    );

    // When: purge_expired_detailed runs past expiry of blob-after-expiry
    store
        .purge_expired_detailed(t0 + VOICE_BLOB_TTL_SECS + 120)
        .unwrap();
    assert_eq!(
        store
            .pulisci_voice_blobs_scaduti(t0 + VOICE_BLOB_TTL_SECS + 120)
            .unwrap(),
        0
    );
}

#[test]
fn sync_blobs_rispetta_isolamento_identita_ttl_limite_5mib_e_lru_eviction() {
    use crate::domain::relay::{MAX_SYNC_BLOB_BYTES, SYNC_BLOB_TTL_SECS};

    // Given: an in-memory SQLite store, Alice and Bob identities, and a 150-byte cap
    let store = SqliteStore::in_memory().unwrap();
    let alice = TacitusId::from_bytes([0xA1; 16]);
    let bob = TacitusId::from_bytes([0xB2; 16]);
    let t0 = 1_760_000_000_i64;
    let p1 = vec![0x11_u8; 60];
    let p2 = vec![0x22_u8; 60];
    let p3 = vec![0x33_u8; 60];
    let p4 = vec![0x44_u8; 130];

    // When: Alice stores two 60-byte sync blobs (120 <= 150) and one voice blob (independent quota!)
    store
        .salva_voice_blob("voice-independent-01", &[0x99_u8; 100], t0, t0 + 3600)
        .unwrap();
    store
        .salva_sync_blob_con_cap("sync-01", &alice, &p1, t0, t0 + SYNC_BLOB_TTL_SECS, 150)
        .unwrap();
    store
        .salva_sync_blob_con_cap("sync-02", &alice, &p2, t0 + 1, t0 + SYNC_BLOB_TTL_SECS, 150)
        .unwrap();

    // Then: Alice reads both; Bob CANNOT read Alice's sync blobs
    assert_eq!(
        store.leggi_sync_blob("sync-01", &alice, t0 + 1).unwrap(),
        Some(p1.clone())
    );
    assert_eq!(
        store.leggi_sync_blob("sync-02", &alice, t0 + 1).unwrap(),
        Some(p2.clone())
    );
    assert_eq!(
        store.leggi_sync_blob("sync-01", &bob, t0 + 1).unwrap(),
        None
    );
    assert_eq!(
        store.leggi_sync_blob("sync-02", &bob, t0 + 1).unwrap(),
        None
    );

    // When: Alice inserts sync-03 (60 bytes; 120 + 60 = 180 > 150) -> oldest sync-01 is LRU-evicted
    store
        .salva_sync_blob_con_cap("sync-03", &alice, &p3, t0 + 2, t0 + SYNC_BLOB_TTL_SECS, 150)
        .unwrap();
    assert_eq!(
        store.leggi_sync_blob("sync-01", &alice, t0 + 2).unwrap(),
        None
    );
    assert_eq!(
        store.leggi_sync_blob("sync-02", &alice, t0 + 2).unwrap(),
        Some(p2)
    );
    assert_eq!(
        store.leggi_sync_blob("sync-03", &alice, t0 + 2).unwrap(),
        Some(p3)
    );

    // When: Alice inserts sync-04 (130 bytes; requires evicting BOTH sync-02 and sync-03)
    store
        .salva_sync_blob_con_cap("sync-04", &alice, &p4, t0 + 3, t0 + SYNC_BLOB_TTL_SECS, 150)
        .unwrap();
    assert_eq!(
        store.leggi_sync_blob("sync-02", &alice, t0 + 3).unwrap(),
        None
    );
    assert_eq!(
        store.leggi_sync_blob("sync-03", &alice, t0 + 3).unwrap(),
        None
    );
    assert_eq!(
        store.leggi_sync_blob("sync-04", &alice, t0 + 3).unwrap(),
        Some(p4)
    );
    // Independent voice blob was untouched!
    assert!(
        store
            .leggi_voice_blob("voice-independent-01", t0 + 3)
            .unwrap()
            .is_some()
    );

    // Validation: empty -> InvalidData; > 5 MiB -> PayloadTooLarge; > cap -> PayloadTooLarge
    assert_eq!(
        store.salva_sync_blob("sync-empty", &alice, &[], t0, t0 + 60),
        Err(ErroreStorage::InvalidData)
    );
    let oversized = vec![0_u8; MAX_SYNC_BLOB_BYTES + 1];
    assert_eq!(
        store.salva_sync_blob("sync-too-big", &alice, &oversized, t0, t0 + 60),
        Err(ErroreStorage::PayloadTooLarge)
    );
    assert_eq!(
        store.salva_sync_blob_con_cap("sync-over-cap", &alice, &[0_u8; 200], t0, t0 + 60, 150),
        Err(ErroreStorage::PayloadTooLarge)
    );

    // Expiry: purge_expired_detailed removes expired sync_blobs too
    assert_eq!(
        store
            .leggi_sync_blob("sync-04", &alice, t0 + SYNC_BLOB_TTL_SECS)
            .unwrap(),
        None
    );
    store
        .purge_expired_detailed(t0 + SYNC_BLOB_TTL_SECS + 10)
        .unwrap();
    assert_eq!(
        store
            .pulisci_sync_blobs_scaduti(t0 + SYNC_BLOB_TTL_SECS + 10)
            .unwrap(),
        0
    );
}

#[test]
fn migra_offline_queue_legacy_check_constraint_per_abilitare_sync_con_quota_indipendente() {
    use crate::domain::dispositivi::TipoSyncDispositivo;

    // Given: an on-disk SQLite DB created with the legacy CHECK (kind IN ('message', 'control')) constraint
    let unique = std::time::SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let db_path = std::env::temp_dir().join(format!("tacitus_legacy_sync_mig_{unique}.db"));
    let _ = std::fs::remove_file(&db_path);

    let alice = TacitusId::from_bytes([0x55; 16]);
    let dev_a = DeviceId::parse(&tacitus_protocol::generate_device_id().unwrap()).unwrap();
    let dev_b = DeviceId::parse(&tacitus_protocol::generate_device_id().unwrap()).unwrap();
    let now = 1_760_000_000_i64;
    let msg_event = EventoSessione::PayloadRicevuto {
        mittente: TacitusId::from_bytes([0x66; 16]),
        mittente_device_id: None,
        tipo: TipoPayload::Messaggio,
        corpo: CorpoCifrato::new("legacy-msg-body").unwrap(),
    };
    let msg_json = serde_json::to_string(&FrameServer::from(msg_event)).unwrap();

    {
        let conn = Connection::open(&db_path).unwrap();
        conn.execute_batch(
            "CREATE TABLE offline_queue (
                 id INTEGER PRIMARY KEY AUTOINCREMENT,
                 recipient_id TEXT NOT NULL,
                 target_device_id TEXT,
                 kind TEXT NOT NULL CHECK (kind IN ('message', 'control')),
                 payload_json TEXT NOT NULL,
                 sender_id TEXT,
                 group_id TEXT,
                 created_at INTEGER NOT NULL,
                 expires_at INTEGER NOT NULL
             );",
        )
        .unwrap();
        conn.execute(
            "INSERT INTO offline_queue (recipient_id, target_device_id, kind, payload_json, created_at, expires_at)
             VALUES (?1, ?2, 'message', ?3, ?4, ?5)",
            params![alice.as_str(), dev_b.as_str(), msg_json, now, now + OFFLINE_QUEUE_TTL_SECS],
        )
        .unwrap();
    }

    // When: opening via SqliteStore::open (which runs migra_schema_conn) and queueing a Delta sync event
    let store = SqliteStore::open(Some(&db_path)).unwrap();
    let delta_event = EventoSessione::SyncDispositivoRicevuto {
        mittente_device_id: dev_a.clone(),
        tipo: TipoSyncDispositivo::Delta,
        corpo: CorpoCifrato::new("delta-after-migration").unwrap(),
    };
    let handshake_event = EventoSessione::SyncDispositivoRicevuto {
        mittente_device_id: dev_a.clone(),
        tipo: TipoSyncDispositivo::Handshake,
        corpo: CorpoCifrato::new("hs-must-not-queue").unwrap(),
    };

    assert!(
        store
            .accoda_offline_dispositivo(&alice, Some(&dev_b), &handshake_event, now)
            .is_err()
    );
    assert!(matches!(
        store
            .accoda_offline_dispositivo(&alice, Some(&dev_b), &delta_event, now)
            .unwrap(),
        EsitoAccodamentoOffline::Accodato { .. }
    ));

    // Then: both the preserved legacy message AND the new sync delta drain for dev_b (and NOT for dev_a)
    let (voci_a, _) = store
        .drena_coda_offline_dispositivo(&alice, Some(&dev_a), now)
        .unwrap();
    assert!(voci_a.is_empty());

    let (voci_b, _) = store
        .drena_coda_offline_dispositivo(&alice, Some(&dev_b), now)
        .unwrap();
    assert_eq!(voci_b.len(), 2);
    assert!(matches!(
        &voci_b[0].evento,
        EventoSessione::PayloadRicevuto {
            tipo: TipoPayload::Messaggio,
            ..
        }
    ));
    assert!(matches!(
        &voci_b[1].evento,
        EventoSessione::SyncDispositivoRicevuto {
            mittente_device_id,
            tipo: TipoSyncDispositivo::Delta,
            corpo,
        } if *mittente_device_id == dev_a && corpo.as_str() == "delta-after-migration"
    ));

    // Independent cap: filling Sync queue up to 200 does not block Message queue!
    for i in 1..MAX_OFFLINE_SYNC_PER_DEVICE {
        store
            .enqueue_offline_for_device_raw(
                &alice,
                Some(&dev_b),
                QueueKind::Sync,
                &format!("sync-{i}"),
                now,
            )
            .unwrap();
    }
    assert!(matches!(
        store.enqueue_offline_for_device_raw(
            &alice,
            Some(&dev_b),
            QueueKind::Sync,
            "sync-overflow",
            now,
        ),
        Err(ErroreStorage::QueueFull { .. })
    ));
    assert!(
        store
            .enqueue_offline_for_device_raw(
                &alice,
                Some(&dev_b),
                QueueKind::Message,
                "msg-still-allowed",
                now,
            )
            .is_ok()
    );

    drop(store);
    let _ = std::fs::remove_file(&db_path);
    let _ = std::fs::remove_file(format!("{}-wal", db_path.display()));
    let _ = std::fs::remove_file(format!("{}-shm", db_path.display()));
}

#[test]
fn pairing_prekeys_rispetta_ttl_limite_8kib_lru_e_consumo_su_autorizzazione() {
    // Given: a SqliteStore with an identity and multiple pairing prekey slots
    let store = SqliteStore::in_memory().unwrap();
    let alice = TacitusId::from_bytes([0xE1; 16]);
    let now = 20_000_000_i64;
    let expires = now + PAIRING_PREKEY_TTL_SECS;

    // Oversized bundle (> 8 KiB) is rejected
    let dev_big = DeviceId::parse(&tacitus_protocol::generate_device_id().unwrap()).unwrap();
    let oversized = "x".repeat(MAX_PAIRING_PREKEY_BYTES + 1);
    assert!(matches!(
        store.upsert_pairing_prekey(&alice, &dev_big, &oversized, &"a".repeat(64), now, expires),
        Err(ErroreStorage::PayloadTooLarge)
    ));

    // When: inserting MAX_PAIRING_PREKEYS_PER_IDENTITY + 2 prekeys sequentially
    let mut devices = Vec::new();
    for i in 0..(MAX_PAIRING_PREKEYS_PER_IDENTITY + 2) {
        let dev = DeviceId::parse(&tacitus_protocol::generate_device_id().unwrap()).unwrap();
        let bundle = format!("{{\"slot\":{i}}}");
        let commitment = format!("{i:064x}");
        store
            .upsert_pairing_prekey(
                &alice,
                &dev,
                &bundle,
                &commitment,
                now + i as i64,
                expires + i as i64,
            )
            .unwrap();
        devices.push(dev);
    }

    // Then: oldest 2 slots were LRU-evicted while the newest MAX_PAIRING_PREKEYS_PER_IDENTITY remain readable
    assert!(
        store
            .get_pairing_prekey(&alice, &devices[0], now + 10)
            .unwrap()
            .is_none()
    );
    assert!(
        store
            .get_pairing_prekey(&alice, &devices[1], now + 10)
            .unwrap()
            .is_none()
    );
    let latest_dev = devices.last().unwrap().clone();
    let fetched = store
        .get_pairing_prekey(&alice, &latest_dev, now + 10)
        .unwrap()
        .expect("latest prekey must exist");
    assert_eq!(
        fetched.bundle_json,
        format!("{{\"slot\":{}}}", MAX_PAIRING_PREKEYS_PER_IDENTITY + 1)
    );

    // When: authorizing latest_dev via salva_dispositivo_con_pairing_bundle
    let cert = CertificatoDispositivo {
        device_id: latest_dev.clone(),
        label: "Phone".to_owned(),
        device_public_key: fake_hybrid_pk(5),
        epoch: 1,
        autorizzazione: FirmaAutorizzazione::diretta(fake_hybrid_sig(8)).unwrap(),
    };
    store
        .salva_dispositivo_con_pairing_bundle(&alice, &cert, Some(("sealed", expires)), now + 20)
        .unwrap();

    // Then: the consumed pairing prekey is deleted atomically in the same transaction
    assert!(
        store
            .get_pairing_prekey(&alice, &latest_dev, now + 20)
            .unwrap()
            .is_none()
    );

    // When: TTL elapses and purge_expired_detailed runs
    let after_ttl = expires + (MAX_PAIRING_PREKEYS_PER_IDENTITY as i64) + 10;
    let remaining_dev = &devices[2];
    assert!(
        store
            .get_pairing_prekey(&alice, remaining_dev, after_ttl)
            .unwrap()
            .is_none()
    );
    store.purge_expired_detailed(after_ttl).unwrap();
    let count: i64 = store
        .lock_writer()
        .unwrap()
        .query_row("SELECT COUNT(*) FROM pairing_prekeys", [], |r| r.get(0))
        .unwrap();
    assert_eq!(count, 0);
}

#[test]
fn salva_revoca_dispositivo_sqlite_non_esegue_rollback_epoca_e_preserva_dispositivo_piu_recente() {
    use crate::domain::dispositivi::RevocaDispositivo;

    // Given: a SQLite store with a linked device at epoch 2 and an existing revocation at epoch 2
    let store = SqliteStore::in_memory().unwrap();
    let alice = TacitusId::from_bytes([71_u8; 16]);
    let dev = DeviceId::parse(&tacitus_protocol::generate_device_id().unwrap()).unwrap();
    let now = 30_000_000_i64;
    let cert_e2 = CertificatoDispositivo {
        device_id: dev.clone(),
        label: "Laptop".to_owned(),
        device_public_key: fake_hybrid_pk(11),
        epoch: 2,
        autorizzazione: FirmaAutorizzazione::diretta(fake_hybrid_sig(12)).unwrap(),
    };
    store
        .salva_dispositivo_con_pairing_bundle(&alice, &cert_e2, Some(("bundle-e2", now + 600)), now)
        .unwrap();

    // When 1: a stale epoch-1 revocation hits SQLite directly
    let stale_rev = RevocaDispositivo {
        target_device_id: dev.clone(),
        epoch: 1,
        autorizzazione: FirmaAutorizzazione::diretta(fake_hybrid_sig(13)).unwrap(),
    };
    store
        .salva_revoca_dispositivo(&alice, &stale_rev, now + 5)
        .unwrap();

    // Then 1: the epoch-2 linked device and its pairing bundle are preserved (not wiped by epoch 1)
    let (stato, _) = store.carica_stato(now + 10).unwrap();
    assert!(
        stato
            .dispositivi_collegati
            .iter()
            .any(|(tid, c)| tid == &alice && c.device_id == dev && c.epoch == 2)
    );
    assert_eq!(
        store
            .leggi_pairing_key_bundle(&alice, &dev, now + 10)
            .unwrap()
            .as_deref(),
        Some("bundle-e2")
    );

    // When 2: a higher epoch-3 revocation is persisted, then an epoch-2 revocation is replayed
    let rev_e3 = RevocaDispositivo {
        target_device_id: dev.clone(),
        epoch: 3,
        autorizzazione: FirmaAutorizzazione::diretta(fake_hybrid_sig(14)).unwrap(),
    };
    store
        .salva_revoca_dispositivo(&alice, &rev_e3, now + 20)
        .unwrap();

    let rev_e2_replay = RevocaDispositivo {
        target_device_id: dev.clone(),
        epoch: 2,
        autorizzazione: FirmaAutorizzazione::diretta(fake_hybrid_sig(15)).unwrap(),
    };
    store
        .salva_revoca_dispositivo(&alice, &rev_e2_replay, now + 30)
        .unwrap();

    // Then 2: device_revocations keeps epoch 3 monotonically and linked_devices was removed
    let (stato_after, _) = store.carica_stato(now + 35).unwrap();
    assert!(
        stato_after
            .dispositivi_collegati
            .iter()
            .all(|(tid, c)| !(tid == &alice && c.device_id == dev))
    );
    let stored_rev = stato_after
        .revoche_dispositivi
        .iter()
        .find(|(tid, r)| tid == &alice && r.target_device_id == dev)
        .expect("revocation row must exist");
    assert_eq!(stored_rev.1.epoch, 3);
}

#[test]
fn salva_voice_blob_con_cap_committa_pulizia_scaduti_anche_se_restituisce_voice_store_full() {
    // Given: one expired blob (60 B, expires at t=100) and one live blob (60 B, expires at t=500)
    let store = SqliteStore::in_memory().unwrap();
    store
        .salva_voice_blob_con_cap("expired-blob", &[0x11_u8; 60], 10, 100, 200)
        .unwrap();
    store
        .salva_voice_blob_con_cap("live-blob", &[0x22_u8; 60], 10, 500, 200)
        .unwrap();

    // When: at t=200, inserting an 80 B blob under a 100 B cap fails with VoiceStoreFull (60 live + 80 > 100)
    let res = store.salva_voice_blob_con_cap("too-big-blob", &[0x33_u8; 80], 200, 600, 100);

    // Then: VoiceStoreFull is returned AND the deletion of expired-blob was COMMITTED (not rolled back)
    assert_eq!(res, Err(ErroreStorage::VoiceStoreFull));
    assert_eq!(
        store.leggi_voice_blob("expired-blob", 50).unwrap(),
        None,
        "expired-blob deletion must have been committed even on VoiceStoreFull"
    );
    assert_eq!(
        store.leggi_voice_blob("live-blob", 200).unwrap(),
        Some(vec![0x22_u8; 60])
    );
    let row_count: i64 = store
        .lock_reader()
        .unwrap()
        .query_row("SELECT COUNT(*) FROM voice_blobs", [], |row| row.get(0))
        .unwrap();
    assert_eq!(row_count, 1);
}

#[test]
fn salva_dispositivo_collegato_sqlite_impedisce_rollback_epoca_e_chiave_pubblica() {
    // Given: a linked device stored in SQLite at epoch 3 with pk3 and bundle-e3
    let store = SqliteStore::in_memory().unwrap();
    let alice = TacitusId::from_bytes([72_u8; 16]);
    let dev = DeviceId::parse(&tacitus_protocol::generate_device_id().unwrap()).unwrap();
    let now = 31_000_000_i64;
    let pk3 = fake_hybrid_pk(33);
    let pk1 = fake_hybrid_pk(11);
    let cert_e3 = CertificatoDispositivo {
        device_id: dev.clone(),
        label: "Laptop v3".to_owned(),
        device_public_key: pk3.clone(),
        epoch: 3,
        autorizzazione: FirmaAutorizzazione::diretta(fake_hybrid_sig(34)).unwrap(),
    };
    store
        .salva_dispositivo_con_pairing_bundle(&alice, &cert_e3, Some(("bundle-e3", now + 600)), now)
        .unwrap();

    // When: replaying a lower-epoch (epoch 1) certificate via both salva_dispositivo_collegato
    //       and salva_dispositivo_con_pairing_bundle
    let cert_e1 = CertificatoDispositivo {
        device_id: dev.clone(),
        label: "Laptop v1".to_owned(),
        device_public_key: pk1,
        epoch: 1,
        autorizzazione: FirmaAutorizzazione::diretta(fake_hybrid_sig(12)).unwrap(),
    };
    store
        .salva_dispositivo_collegato(&alice, &cert_e1, now + 10)
        .unwrap();
    store
        .salva_dispositivo_con_pairing_bundle(
            &alice,
            &cert_e1,
            Some(("stale-bundle-e1", now + 600)),
            now + 20,
        )
        .unwrap();

    // Then: SQLite keeps epoch 3, pk3, label "Laptop v3", and "bundle-e3" untouched
    let (stato, _) = store.carica_stato(now + 25).unwrap();
    let stored = stato
        .dispositivi_collegati
        .iter()
        .find(|(tid, c)| tid == &alice && c.device_id == dev)
        .expect("linked device row must exist");
    assert_eq!(stored.1.epoch, 3);
    assert_eq!(stored.1.label, "Laptop v3");
    assert_eq!(stored.1.device_public_key, pk3);
    assert_eq!(
        store
            .leggi_pairing_key_bundle(&alice, &dev, now + 25)
            .unwrap()
            .as_deref(),
        Some("bundle-e3")
    );

    // And a stale epoch-2 revocation STILL cannot evict the epoch-3 row in SQLite
    let stale_rev = crate::domain::dispositivi::RevocaDispositivo {
        target_device_id: dev.clone(),
        epoch: 2,
        autorizzazione: FirmaAutorizzazione::diretta(fake_hybrid_sig(22)).unwrap(),
    };
    store
        .salva_revoca_dispositivo(&alice, &stale_rev, now + 30)
        .unwrap();
    let (stato_after_rev, _) = store.carica_stato(now + 35).unwrap();
    assert!(
        stato_after_rev
            .dispositivi_collegati
            .iter()
            .any(|(tid, c)| tid == &alice && c.device_id == dev && c.epoch == 3)
    );
}

#[test]
fn riapertura_verifica_le_deleghe_senza_sostituire_i_certificati_esistenti() {
    use crate::domain::gruppi::{AzioneRuolo, CambioRuolo, ModificaRuolo};
    use tacitus_protocol::IdentityDocument;
    // Given: un gruppo V5 già persistito con i certificati originali.
    let store = SqliteStore::in_memory().unwrap();
    let gid = GroupId::from_bytes([0x10; 16]);
    let key = HybridSigningKey::from_parts([0x11; 32], [0x21; 32]).unwrap();
    let key_b = HybridSigningKey::from_parts([0x12; 32], [0x22; 32]).unwrap();
    let alice = IdentityDocument::new("alice_main", key.public_key().unwrap()).unwrap();
    let bob = IdentityDocument::new("bob", key_b.public_key().unwrap()).unwrap();
    let owner = TacitusId::from_bytes(*alice.id());
    let target = TacitusId::from_bytes(*bob.id());
    store
        .salva_gruppo_completo(
            &gid,
            &NomeGruppo::parse("Core Team").unwrap(),
            &owner,
            Some(alice.nickname()),
            1,
        )
        .unwrap();
    for doc in [&alice, &bob] {
        let id = TacitusId::from_bytes(*doc.id());
        let nickname = doc.nickname();
        store
            .salva_meta_identita_completa(
                &id,
                nickname,
                nickname,
                doc.public_key(),
                &["offline_delivery".to_owned()],
                1,
            )
            .unwrap();
        let payload = tacitus_protocol::group_member_payload(
            &gid.as_bytes(),
            alice.id(),
            doc.id(),
            1,
            "Core Team",
        )
        .unwrap();
        store
            .salva_membro_gruppo(
                &gid,
                &MembroGruppoPersistito {
                    tacitus_id: id,
                    nickname: nickname.to_owned(),
                    epoca: 1,
                    firma: key.sign(&payload).unwrap(),
                },
                1,
            )
            .unwrap();
    }
    let payload = format!(
        "tacitus/group-role/v5\0{gid}\0{owner}\0{target}\0promote\0{}\0{}",
        1, 1
    );
    let firma = key.sign(payload.as_bytes()).unwrap();

    let cambio = CambioRuolo {
        modifica: ModificaRuolo {
            destinatario: target,
            azione: AzioneRuolo::Promuovi,
            epoca_membro: 1,
            revisione: 1,
            firma,
        },
        proprietario: owner.clone(),
        nickname_proprietario: alice.nickname().to_owned(),
        chiave_proprietario: alice.public_key().to_vec(),
        nickname_destinatario: bob.nickname().to_owned(),
        chiave_destinatario: bob.public_key().to_vec(),
    };
    // When
    store.salva_cambio_ruolo(&gid, &cambio).unwrap();
    let (stato, _) = store.carica_stato(2).unwrap();
    // Then
    assert_eq!(stato.gruppi[0].creatore_id, owner);
    assert_eq!(stato.gruppi[0].membri.len(), 2);
    assert_eq!(stato.gruppi[0].ruoli, vec![cambio.clone()]);
    assert!(store.salva_cambio_ruolo(&gid, &cambio).is_err());

    // When: la revisione resta coerente, ma la firma non copre l'azione letta dal disco.
    store
        .lock_writer()
        .unwrap()
        .execute(
            "UPDATE group_role_changes SET action = 'transfer' WHERE group_id = ?1",
            [gid.as_str()],
        )
        .unwrap();
    // Then: al riavvio è obbligatorio verificare di nuovo la firma.
    assert!(store.carica_stato(3).is_err());
}

#[test]
fn ruoli_e_inviti_in_coda_sono_aggiornati_nella_stessa_transazione() {
    use crate::domain::gruppi::{AzioneRuolo, CambioRuolo, ModificaRuolo};
    // Given: Alice e Bob hanno inviti in attesa, anche in un secondo gruppo.
    let store = SqliteStore::in_memory().unwrap();
    let gid = GroupId::from_bytes([1; 16]);
    let altro = GroupId::from_bytes([2; 16]);
    let alice = TacitusId::from_bytes([3; 16]);
    let bob = TacitusId::from_bytes([4; 16]);
    let carol = TacitusId::from_bytes([5; 16]);
    let dave = TacitusId::from_bytes([6; 16]);
    let nome = NomeGruppo::parse("Studio").unwrap();
    for (group_id, issuer, target) in [
        (&gid, &alice, &carol),
        (&gid, &bob, &dave),
        (&altro, &alice, &carol),
    ] {
        store
            .salva_gruppo_completo(group_id, &nome, &alice, Some("alice"), 1)
            .unwrap();
        let invito = InvitoGruppoPersistito {
            group_id: group_id.clone(),
            nome: nome.clone(),
            creatore_id: issuer.clone(),
            creatore_nickname: "inviter".to_owned(),
            creatore_identity_nickname: "inviter".to_owned(),
            creatore_chiave_pubblica: fake_hybrid_pk(1),
            destinatario: target.clone(),
            epoca: 1,
            firma: fake_hybrid_sig(2),
        };
        store.salva_invito_gruppo(&invito, 1).unwrap();
        store
            .accoda_offline_dispositivo(
                target,
                None,
                &EventoSessione::InvitoGruppoRicevuto {
                    group_id: invito.group_id,
                    nome: invito.nome,
                    creatore_id: invito.creatore_id,
                    fondatore_id: None,
                    creatore_nickname: invito.creatore_nickname,
                    creatore_identity_nickname: Some(invito.creatore_identity_nickname),
                    creatore_chiave_pubblica: invito.creatore_chiave_pubblica,
                    epoca: invito.epoca,
                    firma: invito.firma,
                },
                1,
            )
            .unwrap();
    }
    let cambio = CambioRuolo {
        modifica: ModificaRuolo {
            destinatario: bob.clone(),
            azione: AzioneRuolo::Trasferisci,
            epoca_membro: 1,
            revisione: 1,
            firma: fake_hybrid_sig(3),
        },
        proprietario: alice.clone(),
        nickname_proprietario: "alice".to_owned(),
        chiave_proprietario: fake_hybrid_pk(1),
        nickname_destinatario: "bob".to_owned(),
        chiave_destinatario: fake_hybrid_pk(2),
    };
    let contatori = || {
        store.lock_writer().unwrap().query_row(
            "SELECT (SELECT COUNT(*) FROM group_role_changes), (SELECT COUNT(*) FROM group_invites), (SELECT COUNT(*) FROM offline_queue)",
            [], |r| Ok((r.get::<_,i64>(0)?, r.get::<_,i64>(1)?, r.get::<_,i64>(2)?))
        ).unwrap()
    };
    // When: un errore in fase di cancellazione impedisce di salvare il trasferimento.
    store.lock_writer().unwrap().execute_batch(
        "CREATE TRIGGER simula_errore BEFORE DELETE ON group_invites BEGIN SELECT RAISE(ABORT, 'errore'); END;"
    ).unwrap();
    assert!(store.salva_cambio_ruolo(&gid, &cambio).is_err());
    assert_eq!(contatori(), (0, 3, 3));
    store
        .lock_writer()
        .unwrap()
        .execute_batch("DROP TRIGGER simula_errore;")
        .unwrap();
    // Then: al nuovo tentativo vengono eliminati solo gli inviti di Alice nel gruppo trasferito.
    let rimossi = store.salva_cambio_ruolo(&gid, &cambio).unwrap();
    assert_eq!(rimossi, vec![carol.clone()]);
    assert_eq!(contatori(), (1, 2, 2));
    assert!(
        store
            .drena_coda_gruppo_dispositivo(&carol, None, &gid, 2)
            .unwrap()
            .0
            .is_empty()
    );
    assert_eq!(
        store
            .drena_coda_gruppo_dispositivo(&carol, None, &altro, 2)
            .unwrap()
            .0
            .len(),
        1
    );
    assert_eq!(
        store
            .drena_coda_gruppo_dispositivo(&dave, None, &gid, 2)
            .unwrap()
            .0
            .len(),
        1
    );
}
