use rusqlite::{Connection, params};

use crate::infrastructure::wire::FrameServer;

use super::ErroreStorage;

pub(super) const SCHEMA_SQL: &str = r#"
CREATE TABLE IF NOT EXISTS identities_meta (
    tacitus_id TEXT PRIMARY KEY,
    nickname TEXT NOT NULL,
    identity_nickname TEXT,
    nickname_updated_at INTEGER NOT NULL DEFAULT 0,
    public_key BLOB,
    features_json TEXT NOT NULL,
    updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS blocks (
    from_id TEXT NOT NULL,
    to_id TEXT NOT NULL,
    PRIMARY KEY (from_id, to_id)
);
CREATE INDEX IF NOT EXISTS idx_blocks_to_id ON blocks (to_id);

CREATE TABLE IF NOT EXISTS block_tombstones (
    blocker_id TEXT NOT NULL,
    blocked_id TEXT NOT NULL,
    unblocked_at INTEGER NOT NULL,
    PRIMARY KEY (blocker_id, blocked_id)
);
CREATE INDEX IF NOT EXISTS idx_block_tombstones_unblocked_at ON block_tombstones (unblocked_at);

CREATE TABLE IF NOT EXISTS verified_relationships (
    id_a TEXT NOT NULL,
    id_b TEXT NOT NULL,
    offline_capable INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (id_a, id_b)
);
CREATE INDEX IF NOT EXISTS idx_verified_relationships_id_b ON verified_relationships (id_b);

CREATE TABLE IF NOT EXISTS contact_requests (
    from_id TEXT NOT NULL,
    to_id TEXT NOT NULL,
    from_nickname TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    PRIMARY KEY (from_id, to_id)
);
CREATE INDEX IF NOT EXISTS idx_contact_requests_to ON contact_requests (to_id, created_at);
CREATE INDEX IF NOT EXISTS idx_contact_requests_expires ON contact_requests (expires_at);

CREATE TABLE IF NOT EXISTS group_rooms (
    group_id TEXT PRIMARY KEY,
    group_name TEXT NOT NULL,
    creator_id TEXT NOT NULL,
    creator_identity_nickname TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS group_role_changes (
    group_id TEXT NOT NULL,
    revision INTEGER NOT NULL,
    owner_id TEXT NOT NULL,
    owner_identity_nickname TEXT NOT NULL,
    owner_public_key BLOB NOT NULL,
    target_id TEXT NOT NULL,
    target_identity_nickname TEXT NOT NULL,
    target_public_key BLOB NOT NULL,
    action TEXT NOT NULL,
    member_epoch INTEGER NOT NULL,
    signature BLOB NOT NULL,
    PRIMARY KEY (group_id, revision),
    FOREIGN KEY (group_id) REFERENCES group_rooms(group_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS group_members (
    group_id TEXT NOT NULL,
    tacitus_id TEXT NOT NULL,
    nickname TEXT NOT NULL,
    member_epoch INTEGER NOT NULL,
    member_signature BLOB NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (group_id, tacitus_id),
    FOREIGN KEY (group_id) REFERENCES group_rooms(group_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_group_members_tacitus_id ON group_members (tacitus_id);

CREATE TABLE IF NOT EXISTS group_invites (
    group_id TEXT NOT NULL,
    target_id TEXT NOT NULL,
    group_name TEXT NOT NULL,
    creator_id TEXT NOT NULL,
    creator_nickname TEXT NOT NULL,
    creator_identity_nickname TEXT,
    creator_public_key BLOB NOT NULL,
    member_epoch INTEGER NOT NULL,
    member_signature BLOB NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    PRIMARY KEY (group_id, target_id),
    FOREIGN KEY (group_id) REFERENCES group_rooms(group_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_group_invites_target ON group_invites (target_id, group_id);
CREATE INDEX IF NOT EXISTS idx_group_invites_expires ON group_invites (expires_at);
CREATE INDEX IF NOT EXISTS idx_group_invites_creator_id ON group_invites (creator_id);

CREATE TABLE IF NOT EXISTS group_revocations (
    group_id TEXT NOT NULL,
    target_id TEXT NOT NULL,
    epoch INTEGER NOT NULL,
    issuer_id TEXT,
    revocation_signature BLOB NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (group_id, target_id),
    FOREIGN KEY (group_id) REFERENCES group_rooms(group_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS group_dissolutions (
    group_id TEXT NOT NULL,
    creator_id TEXT NOT NULL,
    dissolution_signature BLOB NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (group_id, creator_id)
);

CREATE TABLE IF NOT EXISTS offline_queue (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    recipient_id TEXT NOT NULL,
    target_device_id TEXT,
    kind TEXT NOT NULL CHECK (kind IN ('message', 'control', 'sync')),
    payload_json TEXT NOT NULL,
    sender_id TEXT,
    group_id TEXT,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_offline_queue_recipient ON offline_queue (recipient_id, id);
CREATE INDEX IF NOT EXISTS idx_offline_queue_recipient_expires ON offline_queue (recipient_id, expires_at);
CREATE INDEX IF NOT EXISTS idx_offline_queue_expires ON offline_queue (expires_at);

CREATE TABLE IF NOT EXISTS push_subscriptions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    tacitus_id TEXT NOT NULL,
    endpoint TEXT NOT NULL UNIQUE,
    p256dh TEXT NOT NULL,
    auth TEXT NOT NULL,
    updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_push_subscriptions_tacitus_id
    ON push_subscriptions (tacitus_id, updated_at, id);

CREATE TABLE IF NOT EXISTS identity_passkeys (
    tacitus_id TEXT PRIMARY KEY,
    credential_id TEXT NOT NULL,
    public_key BLOB NOT NULL,
    rp_id TEXT NOT NULL,
    updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS linked_devices (
    tacitus_id TEXT NOT NULL,
    device_id TEXT NOT NULL,
    label TEXT NOT NULL,
    device_public_key BLOB NOT NULL,
    epoch INTEGER NOT NULL,
    auth_kind TEXT NOT NULL,
    signature BLOB NOT NULL,
    authenticator_data BLOB,
    client_data_json BLOB,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (tacitus_id, device_id)
);

CREATE TABLE IF NOT EXISTS device_revocations (
    tacitus_id TEXT NOT NULL,
    target_device_id TEXT NOT NULL,
    epoch INTEGER NOT NULL,
    auth_kind TEXT NOT NULL,
    signature BLOB NOT NULL,
    authenticator_data BLOB,
    client_data_json BLOB,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (tacitus_id, target_device_id)
);

CREATE TABLE IF NOT EXISTS pairing_key_bundles (
    tacitus_id TEXT NOT NULL,
    device_id TEXT NOT NULL,
    key_bundle TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    PRIMARY KEY (tacitus_id, device_id)
);
CREATE INDEX IF NOT EXISTS idx_pairing_key_bundles_expires ON pairing_key_bundles (expires_at);

CREATE TABLE IF NOT EXISTS pairing_prekeys (
    tacitus_id TEXT NOT NULL,
    device_id TEXT NOT NULL,
    bundle_json TEXT NOT NULL,
    commitment_hex TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    PRIMARY KEY (tacitus_id, device_id)
);
CREATE INDEX IF NOT EXISTS idx_pairing_prekeys_expires ON pairing_prekeys (expires_at);
CREATE INDEX IF NOT EXISTS idx_pairing_prekeys_created ON pairing_prekeys (tacitus_id, created_at);

CREATE TABLE IF NOT EXISTS voice_blobs (
    blob_id TEXT PRIMARY KEY,
    ciphertext BLOB NOT NULL,
    size_bytes INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_voice_blobs_expires ON voice_blobs (expires_at);

CREATE TABLE IF NOT EXISTS attachment_blocks (
    digest TEXT PRIMARY KEY,
    ciphertext BLOB NOT NULL,
    size_bytes INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_attachment_expiration ON attachment_blocks (expires_at, size_bytes);

CREATE TABLE IF NOT EXISTS sync_blobs (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    blob_id TEXT NOT NULL UNIQUE,
    uploader_id TEXT NOT NULL,
    ciphertext BLOB NOT NULL,
    size_bytes INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sync_blobs_expires ON sync_blobs (expires_at);
CREATE INDEX IF NOT EXISTS idx_sync_blobs_lru ON sync_blobs (created_at, seq);
"#;

fn ensure_column(
    conn: &Connection,
    table: &str,
    column: &str,
    definition: &str,
) -> Result<bool, ErroreStorage> {
    let mut exists = false;
    {
        let pragma = format!("PRAGMA table_info({table})");
        let mut stmt = conn.prepare(&pragma)?;
        let rows = stmt.query_map([], |row| row.get::<_, String>(1))?;
        for col in rows {
            if col? == column {
                exists = true;
                break;
            }
        }
    }
    if !exists {
        let alter = format!("ALTER TABLE {table} ADD COLUMN {column} {definition}");
        conn.execute(&alter, [])?;
        return Ok(true);
    }
    Ok(false)
}

fn backfill_offline_queue_metadata(conn: &mut Connection) -> Result<(), ErroreStorage> {
    let tx = conn.transaction()?;
    let rows_to_update: Vec<(i64, Option<String>, Option<String>)> = {
        let mut stmt = tx.prepare(
            "SELECT id, payload_json
             FROM offline_queue
             WHERE sender_id IS NULL OR group_id IS NULL",
        )?;
        let rows = stmt.query_map([], |row| {
            Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?))
        })?;
        let mut updates = Vec::new();
        for row in rows {
            let (id, payload_json) = row?;
            if let Ok(frame) = serde_json::from_str::<FrameServer>(&payload_json) {
                let sender = frame.offline_sender_id().map(str::to_owned);
                let group = frame.offline_group_id().map(str::to_owned);
                if sender.is_some() || group.is_some() {
                    updates.push((id, sender, group));
                }
            }
        }
        updates
    };
    if !rows_to_update.is_empty() {
        let mut update_stmt = tx.prepare(
            "UPDATE offline_queue
             SET sender_id = COALESCE(sender_id, ?2),
                 group_id = COALESCE(group_id, ?3)
             WHERE id = ?1",
        )?;
        for (id, sender, group) in rows_to_update {
            update_stmt.execute(params![id, sender, group])?;
        }
    }
    tx.commit()?;
    Ok(())
}

pub(super) fn migra_schema_conn(conn: &mut Connection) -> Result<(), ErroreStorage> {
    ensure_column(conn, "identities_meta", "identity_nickname", "TEXT")?;
    ensure_column(
        conn,
        "identities_meta",
        "nickname_updated_at",
        "INTEGER NOT NULL DEFAULT 0",
    )?;
    ensure_column(conn, "identities_meta", "public_key", "BLOB")?;
    ensure_column(conn, "group_revocations", "issuer_id", "TEXT")?;
    ensure_column(conn, "group_rooms", "creator_identity_nickname", "TEXT")?;
    ensure_column(conn, "group_invites", "creator_identity_nickname", "TEXT")?;
    ensure_column(conn, "offline_queue", "target_device_id", "TEXT")?;
    let added_sender = ensure_column(conn, "offline_queue", "sender_id", "TEXT")?;
    let added_group = ensure_column(conn, "offline_queue", "group_id", "TEXT")?;
    if added_sender || added_group {
        backfill_offline_queue_metadata(conn)?;
    }
    migra_offline_queue_check_sync(conn)?;
    conn.execute_batch(
        "CREATE INDEX IF NOT EXISTS idx_offline_queue_recipient
            ON offline_queue (recipient_id, id);
         CREATE INDEX IF NOT EXISTS idx_offline_queue_expires
            ON offline_queue (expires_at);
         CREATE INDEX IF NOT EXISTS idx_offline_queue_recipient_device
            ON offline_queue (recipient_id, target_device_id, id);
         CREATE INDEX IF NOT EXISTS idx_offline_queue_recipient_sender
            ON offline_queue (recipient_id, sender_id);
         CREATE INDEX IF NOT EXISTS idx_offline_queue_recipient_group
            ON offline_queue (recipient_id, group_id);
         CREATE INDEX IF NOT EXISTS idx_offline_queue_recipient_expires
            ON offline_queue (recipient_id, expires_at);
         CREATE INDEX IF NOT EXISTS idx_verified_relationships_id_b
            ON verified_relationships (id_b);
         CREATE INDEX IF NOT EXISTS idx_group_members_tacitus_id
            ON group_members (tacitus_id);
         CREATE INDEX IF NOT EXISTS idx_group_invites_creator_id
            ON group_invites (creator_id);
         CREATE INDEX IF NOT EXISTS idx_pairing_prekeys_expires
            ON pairing_prekeys (expires_at);
         CREATE INDEX IF NOT EXISTS idx_pairing_prekeys_created
            ON pairing_prekeys (tacitus_id, created_at);",
    )?;
    Ok(())
}

fn migra_offline_queue_check_sync(conn: &mut Connection) -> Result<(), ErroreStorage> {
    let ddl: Option<String> = conn
        .query_row(
            "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'offline_queue'",
            [],
            |row| row.get(0),
        )
        .ok();
    if ddl.as_deref().is_some_and(|sql| !sql.contains("'sync'")) {
        let tx = conn.transaction()?;
        tx.execute_batch(
            "CREATE TABLE offline_queue_v2 (
                 id INTEGER PRIMARY KEY AUTOINCREMENT,
                 recipient_id TEXT NOT NULL,
                 target_device_id TEXT,
                 kind TEXT NOT NULL CHECK (kind IN ('message', 'control', 'sync')),
                 payload_json TEXT NOT NULL,
                 sender_id TEXT,
                 group_id TEXT,
                 created_at INTEGER NOT NULL,
                 expires_at INTEGER NOT NULL
             );
             INSERT INTO offline_queue_v2 (
                 id, recipient_id, target_device_id, kind, payload_json, sender_id, group_id, created_at, expires_at
             )
             SELECT id, recipient_id, target_device_id, kind, payload_json, sender_id, group_id, created_at, expires_at
             FROM offline_queue;
             DROP TABLE offline_queue;
             ALTER TABLE offline_queue_v2 RENAME TO offline_queue;",
        )?;
        tx.commit()?;
    }
    Ok(())
}
