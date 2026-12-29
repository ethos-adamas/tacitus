use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    path::{Path, PathBuf},
};

use tacitus_backend::{
    domain::{
        chiamate::MAX_GROUP_CALL_PARTICIPANTS,
        dispositivi::{
            MAX_DISPOSITIVI_PER_IDENTITA, MAX_PAIRING_KEY_BUNDLE_BYTES, MAX_PAIRING_PREKEY_BYTES,
            MAX_PAIRING_PREKEYS_PER_IDENTITY, PAIRING_KEY_BUNDLE_TTL_SECS, PAIRING_PREKEY_TTL_SECS,
        },
        gruppi::{
            MASSIME_REVOCHE_PER_GRUPPO, MASSIMI_CAMBI_RUOLO, MASSIMI_GRUPPI_IN_MEMORIA,
            MASSIMI_GRUPPI_SCIOLTI, MASSIMI_GRUPPI_SCIOLTI_PER_IDENTITA,
            MASSIMO_GRUPPI_PER_IDENTITA, MASSIMO_INVITI_PER_GRUPPO, MASSIMO_MEMBRI_PER_GRUPPO,
            MAX_GROUP_REVOCATIONS_PER_FRAME, MAX_GROUP_ROLE_CHANGES_PER_FRAME,
        },
        relay::{
            MAX_PINNED_MESSAGES_PER_CHAT, MAX_RELAY_BODY_BYTES, MAX_SYNC_BLOB_BYTES,
            MAX_VOICE_BLOB_BYTES, SYNC_BLOB_TTL_SECS, VOICE_BLOB_TTL_SECS,
        },
        relazioni::{
            BLOCK_TOMBSTONE_TTL_SECS, CONTACT_REQUEST_TTL_SECS, FINESTRA_RATE_LIMIT_RICHIESTE_SECS,
            MASSIME_RICHIESTE_CONTATTO_ENTRANTI, MASSIME_RICHIESTE_CONTATTO_PER_FINESTRA,
            MASSIME_RICHIESTE_CONTATTO_USCENTI, MASSIMO_BLOCCHI_PER_IDENTITA,
            MASSIMO_INTENTI_RICONNESSIONE, MAX_RECONNECT_RECEIPTS_PER_FRAME,
        },
    },
    infrastructure::{
        media_token::{MEDIA_TOKEN_TTL_SECS, TURN_CREDENTIAL_TTL_SECS},
        storage::{
            GROUP_INVITE_TTL_SECS, MAX_OFFLINE_CONTROL_PER_RECIPIENT,
            MAX_OFFLINE_MESSAGES_PER_RECIPIENT, MAX_OFFLINE_PAYLOAD_BYTES,
            MAX_OFFLINE_SYNC_PER_DEVICE, MAX_PUSH_SUBSCRIPTIONS_PER_IDENTITY, MAX_SYNC_STORE_BYTES,
            MAX_VOICE_STORE_BYTES, OFFLINE_QUEUE_TTL_SECS,
        },
        websocket::{MASSIMA_DIMENSIONE_FRAME, WS_CLOSE_DEVICE_REVOKED_CODE},
        wire::VERSIONE_PROTOCOLLO,
    },
};
use tacitus_protocol::{
    CONTACT_REQUEST_POW_BITS, CRYPTO_SUITE_V5, HYBRID_KEM_CT_LEN, HYBRID_KEM_EK_LEN,
    HYBRID_KEM_SK_LEN, HYBRID_PUBLIC_KEY_LEN, HYBRID_SIGNATURE_LEN, MAX_GROUP_NAME_CHARS,
    MAX_SAFE_INTEGER, MAX_TEXT_CHARACTERS, MIN_GROUP_NAME_CHARS, MLDSA65_SEED_LEN,
    MLDSA65_SIGNATURE_LEN, MLDSA65_VERIFYING_KEY_LEN, MLKEM768_CT_LEN, MLKEM768_EK_LEN,
    MLKEM768_SEED_LEN, P256_PUBLIC_KEY_LEN, P256_SIGNATURE_LEN, SFRAME_REPLAY_WINDOW,
    X25519_PUBLIC_KEY_LEN,
};

fn workspace_root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .expect("workspace root parent of backend")
        .to_path_buf()
}

fn formal_dir() -> PathBuf {
    workspace_root().join("formal")
}

fn is_lean_ident_part(ch: char) -> bool {
    ch.is_alphanumeric() || ch == '_' || ch == '\''
}

/// Returns the byte length of a Lean 4 character literal starting at `source[i..]`
/// (such as `'x'`, `'\''`, `'"'`, `'\"'`, `'\x22'`, `'\u0022'`), or `None` if `'` is
/// part of an identifier (e.g., `st'`, `w'`) or non-literal syntax.
fn match_lean_char_literal(source: &str, i: usize) -> Option<usize> {
    if source.as_bytes().get(i) != Some(&b'\'') {
        return None;
    }
    if let Some(prev) = source[..i].chars().next_back()
        && is_lean_ident_part(prev)
    {
        return None;
    }
    let rest = &source[i + 1..];
    let mut chars = rest.chars();
    let first = chars.next()?;
    if first == '\\' {
        let esc = chars.next()?;
        if esc == 'x' {
            let h1 = chars.next()?;
            let h2 = chars.next()?;
            if h1.is_ascii_hexdigit() && h2.is_ascii_hexdigit() && chars.next() == Some('\'') {
                return Some(6);
            }
            return None;
        }
        if esc == 'u' {
            let mut ok = true;
            for _ in 0..4 {
                ok &= chars.next().is_some_and(|c| c.is_ascii_hexdigit());
            }
            if ok && chars.next() == Some('\'') {
                return Some(8);
            }
            return None;
        }
        if esc != '\n' && esc != '\r' && chars.next() == Some('\'') {
            return Some(1 + 1 + esc.len_utf8() + 1);
        }
        return None;
    }
    if first != '\'' && first != '\n' && first != '\r' && chars.next() == Some('\'') {
        return Some(1 + first.len_utf8() + 1);
    }
    None
}

/// Strips Lean 4 `--` line comments, nested `/- ... -/` block/doc comments, character literals,
/// and double-quoted string literals while preserving line structure.
fn strip_lean_comments_and_strings(source: &str) -> String {
    let bytes = source.as_bytes();
    let mut out = String::with_capacity(source.len());
    let mut i = 0;
    let mut block_depth: usize = 0;

    while i < bytes.len() {
        if block_depth > 0 {
            if i + 1 < bytes.len() && bytes[i] == b'/' && bytes[i + 1] == b'-' {
                block_depth += 1;
                i += 2;
            } else if i + 1 < bytes.len() && bytes[i] == b'-' && bytes[i + 1] == b'/' {
                block_depth -= 1;
                i += 2;
            } else {
                if bytes[i] == b'\n' {
                    out.push('\n');
                }
                i += 1;
            }
            continue;
        }

        if i + 1 < bytes.len() && bytes[i] == b'/' && bytes[i + 1] == b'-' {
            block_depth = 1;
            i += 2;
            continue;
        }

        if i + 1 < bytes.len() && bytes[i] == b'-' && bytes[i + 1] == b'-' {
            i += 2;
            while i < bytes.len() && bytes[i] != b'\n' {
                i += 1;
            }
            continue;
        }

        if let Some(char_lit_len) = match_lean_char_literal(source, i) {
            out.push(' ');
            i += char_lit_len;
            continue;
        }

        if bytes[i] == b'"' {
            out.push(' ');
            i += 1;
            while i < bytes.len() {
                let ch = source[i..].chars().next().expect("valid utf-8 char");
                i += ch.len_utf8();
                if ch == '\\' && i < bytes.len() {
                    let escaped = source[i..].chars().next().expect("valid utf-8 char");
                    i += escaped.len_utf8();
                } else if ch == '"' {
                    break;
                }
            }
            continue;
        }

        let ch = source[i..].chars().next().expect("valid utf-8 char");
        out.push(ch);
        i += ch.len_utf8();
    }

    assert_eq!(
        block_depth, 0,
        "unterminated Lean block comment `/- ... -/`"
    );
    out
}

fn parse_lean_nat_and_buckets(source: &str) -> (BTreeMap<String, u128>, Vec<u128>) {
    let cleaned = strip_lean_comments_and_strings(source);
    let mut nat_defs = BTreeMap::new();
    let mut padding_buckets: Option<Vec<u128>> = None;

    for raw_line in cleaned.lines() {
        let line = raw_line.trim();
        let Some(rest) = line.strip_prefix("def ") else {
            continue;
        };
        let (name_and_type, value_raw) = rest
            .split_once(":=")
            .unwrap_or_else(|| panic!("invalid Lean def syntax (missing `:=`): {line}"));
        let (name, ty) = name_and_type
            .split_once(':')
            .unwrap_or_else(|| panic!("invalid Lean def syntax (missing `:`): {line}"));
        let name = name.trim();
        let ty = ty.trim();
        let value = value_raw.trim();

        match ty {
            "Nat" => {
                let parsed: u128 = value.replace('_', "").parse().unwrap_or_else(|err| {
                    panic!("invalid Nat literal for {name}: {value} ({err})")
                });
                let previous = nat_defs.insert(name.to_owned(), parsed);
                assert!(
                    previous.is_none(),
                    "duplicate Lean Nat constant definition `{name}` in Constants.lean"
                );
            }
            "List Nat" => {
                assert_eq!(
                    name, "PADDING_BUCKETS",
                    "unexpected List Nat constant `{name}` in Constants.lean"
                );
                let inner = value
                    .strip_prefix('[')
                    .and_then(|s| s.strip_suffix(']'))
                    .unwrap_or_else(|| panic!("invalid List Nat syntax for {name}: {value}"));
                let buckets: Vec<u128> = inner
                    .split(',')
                    .map(|item| {
                        item.trim()
                            .replace('_', "")
                            .parse::<u128>()
                            .unwrap_or_else(|err| {
                                panic!("invalid bucket value `{item}` in PADDING_BUCKETS: {err}")
                            })
                    })
                    .collect();
                assert!(
                    padding_buckets.replace(buckets).is_none(),
                    "duplicate PADDING_BUCKETS definition in Constants.lean"
                );
            }
            other => panic!("unexpected constant type `{other}` for `{name}` in Constants.lean"),
        }
    }

    (
        nat_defs,
        padding_buckets.expect("PADDING_BUCKETS must be defined in formal/Tacitus/Constants.lean"),
    )
}

fn live_rust_constants() -> BTreeMap<String, u128> {
    let entries: [(&str, u128); 67] = [
        // protocol/src/pqc.rs
        ("CRYPTO_SUITE_V5", u128::from(CRYPTO_SUITE_V5)),
        ("P256_PUBLIC_KEY_LEN", P256_PUBLIC_KEY_LEN as u128),
        (
            "MLDSA65_VERIFYING_KEY_LEN",
            MLDSA65_VERIFYING_KEY_LEN as u128,
        ),
        ("HYBRID_PUBLIC_KEY_LEN", HYBRID_PUBLIC_KEY_LEN as u128),
        ("P256_SIGNATURE_LEN", P256_SIGNATURE_LEN as u128),
        ("MLDSA65_SIGNATURE_LEN", MLDSA65_SIGNATURE_LEN as u128),
        ("HYBRID_SIGNATURE_LEN", HYBRID_SIGNATURE_LEN as u128),
        ("MLDSA65_SEED_LEN", MLDSA65_SEED_LEN as u128),
        ("X25519_PUBLIC_KEY_LEN", X25519_PUBLIC_KEY_LEN as u128),
        ("MLKEM768_EK_LEN", MLKEM768_EK_LEN as u128),
        ("HYBRID_KEM_EK_LEN", HYBRID_KEM_EK_LEN as u128),
        ("MLKEM768_CT_LEN", MLKEM768_CT_LEN as u128),
        ("HYBRID_KEM_CT_LEN", HYBRID_KEM_CT_LEN as u128),
        ("MLKEM768_SEED_LEN", MLKEM768_SEED_LEN as u128),
        ("HYBRID_KEM_SK_LEN", HYBRID_KEM_SK_LEN as u128),
        // protocol/src/lib.rs, identity.rs, groups.rs, sframe.rs
        ("MAX_TEXT_CHARACTERS", MAX_TEXT_CHARACTERS as u128),
        ("MAX_SAFE_INTEGER", u128::from(MAX_SAFE_INTEGER)),
        (
            "CONTACT_REQUEST_POW_BITS",
            u128::from(CONTACT_REQUEST_POW_BITS),
        ),
        ("MIN_GROUP_NAME_CHARS", MIN_GROUP_NAME_CHARS as u128),
        ("MAX_GROUP_NAME_CHARS", MAX_GROUP_NAME_CHARS as u128),
        ("SFRAME_REPLAY_WINDOW", u128::from(SFRAME_REPLAY_WINDOW)),
        // backend/src/infrastructure/wire/codec.rs & websocket/connessione.rs
        ("WIRE_VERSION", u128::from(VERSIONE_PROTOCOLLO)),
        ("MAX_WS_FRAME_BYTES", MASSIMA_DIMENSIONE_FRAME as u128),
        (
            "WS_CLOSE_DEVICE_REVOKED_CODE",
            u128::from(WS_CLOSE_DEVICE_REVOKED_CODE),
        ),
        // backend/src/domain/relay.rs, chiamate.rs, infrastructure/media_token.rs
        ("MAX_RELAY_BODY_BYTES", MAX_RELAY_BODY_BYTES as u128),
        ("MAX_VOICE_BLOB_BYTES", MAX_VOICE_BLOB_BYTES as u128),
        (
            "VOICE_BLOB_TTL_SECS",
            u128::try_from(VOICE_BLOB_TTL_SECS).expect("positive VOICE_BLOB_TTL_SECS"),
        ),
        ("MAX_SYNC_BLOB_BYTES", MAX_SYNC_BLOB_BYTES as u128),
        (
            "SYNC_BLOB_TTL_SECS",
            u128::try_from(SYNC_BLOB_TTL_SECS).expect("positive SYNC_BLOB_TTL_SECS"),
        ),
        (
            "MAX_PINNED_MESSAGES_PER_CHAT",
            MAX_PINNED_MESSAGES_PER_CHAT as u128,
        ),
        (
            "MAX_GROUP_CALL_PARTICIPANTS",
            MAX_GROUP_CALL_PARTICIPANTS as u128,
        ),
        (
            "MEDIA_TOKEN_TTL_SECS",
            u128::try_from(MEDIA_TOKEN_TTL_SECS).expect("positive MEDIA_TOKEN_TTL_SECS"),
        ),
        (
            "TURN_CREDENTIAL_TTL_SECS",
            u128::try_from(TURN_CREDENTIAL_TTL_SECS).expect("positive TURN_CREDENTIAL_TTL_SECS"),
        ),
        // backend/src/infrastructure/storage/sqlite/
        (
            "OFFLINE_QUEUE_TTL_SECS",
            u128::try_from(OFFLINE_QUEUE_TTL_SECS).expect("positive OFFLINE_QUEUE_TTL_SECS"),
        ),
        (
            "MAX_OFFLINE_MESSAGES_PER_RECIPIENT",
            MAX_OFFLINE_MESSAGES_PER_RECIPIENT as u128,
        ),
        (
            "MAX_OFFLINE_CONTROL_PER_RECIPIENT",
            MAX_OFFLINE_CONTROL_PER_RECIPIENT as u128,
        ),
        (
            "MAX_OFFLINE_SYNC_PER_DEVICE",
            MAX_OFFLINE_SYNC_PER_DEVICE as u128,
        ),
        (
            "MAX_OFFLINE_PAYLOAD_BYTES",
            MAX_OFFLINE_PAYLOAD_BYTES as u128,
        ),
        (
            "GROUP_INVITE_TTL_SECS",
            u128::try_from(GROUP_INVITE_TTL_SECS).expect("positive GROUP_INVITE_TTL_SECS"),
        ),
        (
            "MAX_PUSH_SUBSCRIPTIONS_PER_IDENTITY",
            MAX_PUSH_SUBSCRIPTIONS_PER_IDENTITY as u128,
        ),
        ("MAX_VOICE_STORE_BYTES", MAX_VOICE_STORE_BYTES as u128),
        ("MAX_SYNC_STORE_BYTES", MAX_SYNC_STORE_BYTES as u128),
        // backend/src/domain/relazioni.rs
        (
            "MASSIMO_BLOCCHI_PER_IDENTITA",
            MASSIMO_BLOCCHI_PER_IDENTITA as u128,
        ),
        (
            "MASSIMO_INTENTI_RICONNESSIONE",
            MASSIMO_INTENTI_RICONNESSIONE as u128,
        ),
        (
            "MAX_RECONNECT_RECEIPTS_PER_FRAME",
            MAX_RECONNECT_RECEIPTS_PER_FRAME as u128,
        ),
        (
            "MASSIME_RICHIESTE_CONTATTO_USCENTI",
            MASSIME_RICHIESTE_CONTATTO_USCENTI as u128,
        ),
        (
            "MASSIME_RICHIESTE_CONTATTO_ENTRANTI",
            MASSIME_RICHIESTE_CONTATTO_ENTRANTI as u128,
        ),
        (
            "MASSIME_RICHIESTE_CONTATTO_PER_FINESTRA",
            MASSIME_RICHIESTE_CONTATTO_PER_FINESTRA as u128,
        ),
        (
            "FINESTRA_RATE_LIMIT_RICHIESTE_SECS",
            u128::try_from(FINESTRA_RATE_LIMIT_RICHIESTE_SECS)
                .expect("positive FINESTRA_RATE_LIMIT_RICHIESTE_SECS"),
        ),
        (
            "CONTACT_REQUEST_TTL_SECS",
            u128::try_from(CONTACT_REQUEST_TTL_SECS).expect("positive CONTACT_REQUEST_TTL_SECS"),
        ),
        (
            "BLOCK_TOMBSTONE_TTL_SECS",
            u128::try_from(BLOCK_TOMBSTONE_TTL_SECS).expect("positive BLOCK_TOMBSTONE_TTL_SECS"),
        ),
        // backend/src/domain/gruppi.rs
        (
            "MASSIMO_GRUPPI_PER_IDENTITA",
            MASSIMO_GRUPPI_PER_IDENTITA as u128,
        ),
        (
            "MASSIMO_MEMBRI_PER_GRUPPO",
            MASSIMO_MEMBRI_PER_GRUPPO as u128,
        ),
        (
            "MASSIMO_INVITI_PER_GRUPPO",
            MASSIMO_INVITI_PER_GRUPPO as u128,
        ),
        (
            "MASSIME_REVOCHE_PER_GRUPPO",
            MASSIME_REVOCHE_PER_GRUPPO as u128,
        ),
        (
            "MAX_GROUP_REVOCATIONS_PER_FRAME",
            MAX_GROUP_REVOCATIONS_PER_FRAME as u128,
        ),
        (
            "MASSIMI_GRUPPI_SCIOLTI_PER_IDENTITA",
            MASSIMI_GRUPPI_SCIOLTI_PER_IDENTITA as u128,
        ),
        ("MASSIMI_CAMBI_RUOLO", MASSIMI_CAMBI_RUOLO as u128),
        (
            "MAX_GROUP_ROLE_CHANGES_PER_FRAME",
            MAX_GROUP_ROLE_CHANGES_PER_FRAME as u128,
        ),
        ("MASSIMI_GRUPPI_SCIOLTI", MASSIMI_GRUPPI_SCIOLTI as u128),
        (
            "MASSIMI_GRUPPI_IN_MEMORIA",
            MASSIMI_GRUPPI_IN_MEMORIA as u128,
        ),
        // backend/src/domain/dispositivi.rs
        (
            "MAX_DISPOSITIVI_PER_IDENTITA",
            MAX_DISPOSITIVI_PER_IDENTITA as u128,
        ),
        (
            "MAX_PAIRING_KEY_BUNDLE_BYTES",
            MAX_PAIRING_KEY_BUNDLE_BYTES as u128,
        ),
        (
            "PAIRING_KEY_BUNDLE_TTL_SECS",
            u128::try_from(PAIRING_KEY_BUNDLE_TTL_SECS)
                .expect("positive PAIRING_KEY_BUNDLE_TTL_SECS"),
        ),
        ("MAX_PAIRING_PREKEY_BYTES", MAX_PAIRING_PREKEY_BYTES as u128),
        (
            "PAIRING_PREKEY_TTL_SECS",
            u128::try_from(PAIRING_PREKEY_TTL_SECS).expect("positive PAIRING_PREKEY_TTL_SECS"),
        ),
        (
            "MAX_PAIRING_PREKEYS_PER_IDENTITY",
            MAX_PAIRING_PREKEYS_PER_IDENTITY as u128,
        ),
    ];

    let mut map = BTreeMap::new();
    for (name, val) in entries {
        let prev = map.insert(name.to_owned(), val);
        assert!(prev.is_none(), "duplicate Rust constant entry `{name}`");
    }
    map
}

fn parse_rust_const_u128(source: &str, name: &str) -> u128 {
    let needle = format!("const {name}:");
    for line in source.lines() {
        let trimmed = line.trim();
        if let Some(after) = trimmed.strip_prefix("pub(crate) ").or(Some(trimmed))
            && let Some(after) = after.strip_prefix("pub ").or(Some(after))
            && after.starts_with(&needle)
            && let Some((_, rhs)) = after.split_once('=')
        {
            let value = rhs.trim().trim_end_matches(';').trim().replace('_', "");
            return value.parse().unwrap_or_else(|err| {
                panic!("failed to parse Rust const {name} = {value}: {err}")
            });
        }
    }
    panic!("Rust const `{name}` not found in source");
}

fn parse_rust_padding_buckets(source: &str) -> Vec<u128> {
    let start = source
        .find("const PADDING_BUCKETS:")
        .expect("PADDING_BUCKETS definition missing in protocol/src/ratchet/envelope.rs");
    let after = &source[start..];
    let eq_idx = after.find('=').expect("missing `=` in PADDING_BUCKETS");
    let after_eq = &after[eq_idx + 1..];
    let open = after_eq.find('[').expect("missing `[` in PADDING_BUCKETS");
    let close = after_eq.find(']').expect("missing `]` in PADDING_BUCKETS");
    after_eq[open + 1..close]
        .split(',')
        .map(|item| {
            item.trim()
                .replace('_', "")
                .parse::<u128>()
                .unwrap_or_else(|err| panic!("invalid Rust PADDING_BUCKETS entry `{item}`: {err}"))
        })
        .collect()
}

fn parse_single_lean_nat(source: &str, name: &str) -> u128 {
    let cleaned = strip_lean_comments_and_strings(source);
    let prefix = format!("def {name} : Nat :=");
    for line in cleaned.lines() {
        let trimmed = line.trim();
        if let Some(val) = trimmed.strip_prefix(&prefix) {
            return val
                .trim()
                .replace('_', "")
                .parse()
                .unwrap_or_else(|err| panic!("invalid Lean Nat `{name}`: {val} ({err})"));
        }
    }
    panic!("Lean Nat constant `{name}` not found");
}

fn collect_lean_files(dir: &Path) -> Vec<PathBuf> {
    let mut files = Vec::new();
    collect_lean_files_rec(dir, &mut files);
    files.sort();
    assert!(
        !files.is_empty(),
        "no .lean files found under {}",
        dir.display()
    );
    files
}

fn collect_lean_files_rec(dir: &Path, out: &mut Vec<PathBuf>) {
    let entries = fs::read_dir(dir)
        .unwrap_or_else(|err| panic!("cannot read directory {}: {err}", dir.display()));
    for entry in entries {
        let entry = entry.expect("readable directory entry");
        let path = entry.path();
        if path.is_dir() {
            if path.file_name().and_then(|n| n.to_str()) == Some(".lake") {
                continue;
            }
            collect_lean_files_rec(&path, out);
        } else if path.extension().and_then(|ext| ext.to_str()) == Some("lean") {
            out.push(path);
        }
    }
}

fn is_ident_byte(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_' || b == b'\''
}

fn contains_word_token(haystack: &str, word: &str) -> bool {
    let bytes = haystack.as_bytes();
    let word_bytes = word.as_bytes();
    let mut offset = 0;
    while let Some(pos) = haystack[offset..].find(word) {
        let start = offset + pos;
        let end = start + word_bytes.len();
        let before_ok = start == 0 || !is_ident_byte(bytes[start - 1]);
        let after_ok = end == bytes.len() || !is_ident_byte(bytes[end]);
        if before_ok && after_ok {
            return true;
        }
        offset = start + 1;
    }
    false
}

#[test]
fn lean_constants_match_live_rust_constants_bijectively_without_drift() {
    // Given: Lean Constants.lean and the live public Rust constants from tacitus-protocol & tacitus-backend
    let constants_path = formal_dir().join("Tacitus/Constants.lean");
    let lean_source = fs::read_to_string(&constants_path)
        .unwrap_or_else(|err| panic!("cannot read {}: {err}", constants_path.display()));
    let (lean_map, lean_buckets) = parse_lean_nat_and_buckets(&lean_source);
    let rust_map = live_rust_constants();

    // When: comparing key sets bijectively (1:1) and every numeric value
    let lean_keys: BTreeSet<&String> = lean_map.keys().collect();
    let rust_keys: BTreeSet<&String> = rust_map.keys().collect();

    // Then: exact 1:1 key set equality (no missing or extra constants in either direction)
    let only_in_lean: Vec<&&String> = lean_keys.difference(&rust_keys).collect();
    let only_in_rust: Vec<&&String> = rust_keys.difference(&lean_keys).collect();
    assert!(
        only_in_lean.is_empty() && only_in_rust.is_empty(),
        "Lean <-> Rust constant key drift!\n  Only in Constants.lean: {only_in_lean:?}\n  Only in Rust check: {only_in_rust:?}"
    );

    let mut value_mismatches = Vec::new();
    for (key, rust_val) in &rust_map {
        let lean_val = lean_map[key];
        if lean_val != *rust_val {
            value_mismatches.push(format!("{key}: Lean={lean_val} != Rust={rust_val}"));
        }
    }
    assert!(
        value_mismatches.is_empty(),
        "Lean <-> Rust constant value drift:\n{}",
        value_mismatches.join("\n")
    );

    // Also verify PADDING_BUCKETS against live protocol/src/ratchet/envelope.rs
    let envelope_rs = fs::read_to_string(workspace_root().join("protocol/src/ratchet/envelope.rs"))
        .expect("read protocol/src/ratchet/envelope.rs");
    let rust_buckets = parse_rust_padding_buckets(&envelope_rs);
    assert_eq!(
        lean_buckets, rust_buckets,
        "PADDING_BUCKETS drift between formal/Tacitus/Constants.lean and protocol/src/ratchet/envelope.rs"
    );
}

#[test]
fn lean_internal_protocol_constants_match_rust_sources() {
    // Given: crate-private protocol constants mirrored into WireV5.lean and HybridRatchet.lean
    let envelope_rs = fs::read_to_string(workspace_root().join("protocol/src/ratchet/envelope.rs"))
        .expect("read protocol/src/ratchet/envelope.rs");
    let ratchet_mod_rs = fs::read_to_string(workspace_root().join("protocol/src/ratchet/mod.rs"))
        .expect("read protocol/src/ratchet/mod.rs");
    let groups_rs = fs::read_to_string(workspace_root().join("protocol/src/groups.rs"))
        .expect("read protocol/src/groups.rs");
    let wire_v5_lean = fs::read_to_string(formal_dir().join("Tacitus/WireV5.lean"))
        .expect("read formal/Tacitus/WireV5.lean");
    let hybrid_ratchet_lean = fs::read_to_string(formal_dir().join("Tacitus/HybridRatchet.lean"))
        .expect("read formal/Tacitus/HybridRatchet.lean");

    // When / Then: MAX_CONTENT_BYTES and MAX_SKIP match their live Rust definitions exactly
    assert_eq!(
        parse_single_lean_nat(&wire_v5_lean, "MAX_CONTENT_BYTES"),
        parse_rust_const_u128(&envelope_rs, "MAX_CONTENT_BYTES"),
        "MAX_CONTENT_BYTES drift between WireV5.lean and protocol/src/ratchet/envelope.rs"
    );
    let lean_max_skip = parse_single_lean_nat(&hybrid_ratchet_lean, "MAX_SKIP");
    assert_eq!(
        lean_max_skip,
        parse_rust_const_u128(&ratchet_mod_rs, "MAX_SKIP"),
        "MAX_SKIP drift between HybridRatchet.lean and protocol/src/ratchet/mod.rs"
    );
    assert_eq!(
        lean_max_skip,
        parse_rust_const_u128(&groups_rs, "MAX_SKIP"),
        "MAX_SKIP drift between HybridRatchet.lean and protocol/src/groups.rs"
    );

    // Also verify HLC drift & sync log cap in PairingHlc.lean against frontend domain model
    let pairing_hlc_lean = fs::read_to_string(formal_dir().join("Tacitus/PairingHlc.lean"))
        .expect("read formal/Tacitus/PairingHlc.lean");
    let sync_ts = fs::read_to_string(
        workspace_root().join("frontend/src/domain/sincronizzazioneDispositivi.ts"),
    )
    .expect("read frontend/src/domain/sincronizzazioneDispositivi.ts");
    assert_eq!(
        parse_single_lean_nat(&pairing_hlc_lean, "MAX_HLC_DRIFT_MS"),
        parse_ts_const_u128(&sync_ts, "MAX_HLC_DRIFT_MS"),
        "MAX_HLC_DRIFT_MS drift between PairingHlc.lean and frontend/src/domain/sincronizzazioneDispositivi.ts"
    );
    assert_eq!(
        parse_single_lean_nat(&pairing_hlc_lean, "MAX_SYNC_LOG_ENTRIES"),
        parse_ts_const_u128(&sync_ts, "MAX_SYNC_LOG_ENTRIES"),
        "MAX_SYNC_LOG_ENTRIES drift between PairingHlc.lean and frontend/src/domain/sincronizzazioneDispositivi.ts"
    );
}

fn parse_ts_const_u128(source: &str, name: &str) -> u128 {
    let needle = format!("export const {name} =");
    for line in source.lines() {
        let trimmed = line.trim();
        if let Some(rhs) = trimmed.strip_prefix(&needle) {
            let value = rhs.trim().trim_end_matches(';').trim().replace('_', "");
            return value
                .parse()
                .unwrap_or_else(|err| panic!("failed to parse TS const {name} = {value}: {err}"));
        }
    }
    panic!("TS const `{name}` not found in source");
}

const FORBIDDEN_LEAN_TOKENS: [&str; 6] = [
    "sorry",
    "sorryAx",
    "admit",
    "axiom",
    "native_decide",
    "implemented_by",
];

#[test]
fn lean_formal_proofs_contain_zero_sorry_admit_or_axiom() {
    // Given: every .lean file under formal/Tacitus/ (and formal/Tacitus.lean)
    let lean_files = collect_lean_files(&formal_dir());

    // When: scanning code outside Lean comments, char literals, and string literals
    let mut violations = Vec::new();
    for path in &lean_files {
        let source = fs::read_to_string(path)
            .unwrap_or_else(|err| panic!("cannot read {}: {err}", path.display()));
        let stripped = strip_lean_comments_and_strings(&source);
        let rel = path
            .strip_prefix(workspace_root())
            .unwrap_or(path)
            .display();
        for token in FORBIDDEN_LEAN_TOKENS {
            if contains_word_token(&stripped, token) {
                violations.push(format!("{rel} contains forbidden token `{token}`"));
            }
        }
    }

    // Then: zero sorry, sorryAx, admit, axiom, native_decide, or implemented_by across formal/
    assert!(
        violations.is_empty(),
        "Proof hygiene violation in formal/:\n{}",
        violations.join("\n")
    );
}

#[test]
fn strip_lean_handles_char_literals_without_confusing_string_tracking() {
    // Given: Lean code containing `'"'`, `'\''`, `'x'`, prime identifiers (`st'`), and forbidden tokens
    let sample = r#"
def q : Char := '"'
def a : Char := '\''
def x : Char := 'x'
def keepPrime (st' : Nat) : Nat := st'
-- comment with sorryAx native_decide implemented_by
def msg : String := "sorry admit axiom native_decide implemented_by sorryAx"
theorem bad : True := by sorryAx
theorem bad2 : True := by native_decide
@[implemented_by foo] def bad3 : Nat := 0
"#;

    // When: stripping comments, character literals, and string literals
    let stripped = strip_lean_comments_and_strings(sample);

    // Then: `'"'` never enters string mode, prime identifiers stay intact, and forbidden tokens are detected
    assert!(stripped.contains("st'"));
    assert!(contains_word_token(&stripped, "sorryAx"));
    assert!(contains_word_token(&stripped, "native_decide"));
    assert!(contains_word_token(&stripped, "implemented_by"));
    assert!(!contains_word_token(&stripped, "sorry"));
    assert!(!contains_word_token(&stripped, "admit"));
    assert!(!contains_word_token(&stripped, "axiom"));
}
