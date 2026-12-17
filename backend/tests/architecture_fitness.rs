use std::{
    fs,
    path::{Path, PathBuf},
};

use tacitus_backend::{
    domain::{
        gruppi::MAX_GROUP_REVOCATIONS_PER_FRAME, relay::MAX_RELAY_BODY_BYTES,
        relazioni::MAX_RECONNECT_RECEIPTS_PER_FRAME,
    },
    infrastructure::{
        storage::MAX_OFFLINE_PAYLOAD_BYTES, websocket::MASSIMA_DIMENSIONE_FRAME,
        wire::VERSIONE_PROTOCOLLO,
    },
};

fn backend_root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
}

fn workspace_root() -> PathBuf {
    backend_root()
        .parent()
        .expect("workspace root parent of backend")
        .to_path_buf()
}

fn collect_rs_files(dir: &Path) -> Vec<PathBuf> {
    let mut files = Vec::new();
    collect_rs_files_rec(dir, &mut files);
    files.sort();
    assert!(
        !files.is_empty(),
        "nessun file .rs trovato in {}",
        dir.display()
    );
    files
}

fn collect_rs_files_rec(dir: &Path, out: &mut Vec<PathBuf>) {
    let entries = fs::read_dir(dir)
        .unwrap_or_else(|err| panic!("impossibile leggere directory {}: {err}", dir.display()));
    for entry in entries {
        let entry = entry.expect("entry directory leggibile");
        let path = entry.path();
        if path.is_dir() {
            collect_rs_files_rec(&path, out);
        } else if path.extension().and_then(|ext| ext.to_str()) == Some("rs") {
            out.push(path);
        }
    }
}

/// Strips Rust `//` line comments and nested `/* ... */` block comments while preserving
/// newlines and avoiding corruption of normal strings, raw strings (`r#"..."#`), and char literals.
fn strip_rust_comments(source: &str) -> String {
    let bytes = source.as_bytes();
    let mut out = String::with_capacity(source.len());
    let mut i = 0;
    let mut block_depth: usize = 0;

    while i < bytes.len() {
        if block_depth > 0 {
            if i + 1 < bytes.len() && bytes[i] == b'/' && bytes[i + 1] == b'*' {
                block_depth += 1;
                i += 2;
            } else if i + 1 < bytes.len() && bytes[i] == b'*' && bytes[i + 1] == b'/' {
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

        if i + 1 < bytes.len() && bytes[i] == b'/' && bytes[i + 1] == b'/' {
            i += 2;
            while i < bytes.len() && bytes[i] != b'\n' {
                i += 1;
            }
            continue;
        }

        if i + 1 < bytes.len() && bytes[i] == b'/' && bytes[i + 1] == b'*' {
            block_depth = 1;
            i += 2;
            continue;
        }

        // Handle raw string literals: `r"..."`, `r#"..."#`, `br#"..."#`, `cr#"..."#`.
        if bytes[i] == b'r' {
            let mut j = i + 1;
            while j < bytes.len() && bytes[j] == b'#' {
                j += 1;
            }
            if j < bytes.len() && bytes[j] == b'"' {
                let hashes = j - (i + 1);
                out.push_str(&source[i..=j]);
                i = j + 1;
                while i < bytes.len() {
                    let ch = source[i..].chars().next().expect("valid utf-8 char");
                    out.push(ch);
                    i += ch.len_utf8();
                    if ch == '"' && i + hashes <= bytes.len() {
                        let closing = &bytes[i..i + hashes];
                        if closing.iter().all(|&b| b == b'#') {
                            for _ in 0..hashes {
                                out.push('#');
                            }
                            i += hashes;
                            break;
                        }
                    }
                }
                continue;
            }
        }

        // Handle normal string literals `"..."`.
        if bytes[i] == b'"' {
            out.push('"');
            i += 1;
            while i < bytes.len() {
                let ch = source[i..].chars().next().expect("valid utf-8 char");
                out.push(ch);
                i += ch.len_utf8();
                if ch == '\\' && i < bytes.len() {
                    let escaped = source[i..].chars().next().expect("valid utf-8 char");
                    out.push(escaped);
                    i += escaped.len_utf8();
                } else if ch == '"' {
                    break;
                }
            }
            continue;
        }

        // Handle char/byte literals like `'"'` or `'\''` (without confusing lifetimes like `'a`).
        if bytes[i] == b'\'' {
            if i + 2 < bytes.len() && bytes[i + 1] != b'\\' && bytes[i + 2] == b'\'' {
                out.push_str(&source[i..i + 3]);
                i += 3;
                continue;
            }
            if i + 3 < bytes.len() && bytes[i + 1] == b'\\' && bytes[i + 3] == b'\'' {
                out.push_str(&source[i..i + 4]);
                i += 4;
                continue;
            }
        }

        let ch = source[i..].chars().next().expect("valid utf-8 char");
        out.push(ch);
        i += ch.len_utf8();
    }

    out
}

fn contains_identifier_token(haystack: &str, token: &str) -> bool {
    let bytes = haystack.as_bytes();
    let token_bytes = token.as_bytes();
    let mut offset = 0;
    while let Some(pos) = haystack[offset..].find(token) {
        let start = offset + pos;
        let end = start + token_bytes.len();
        let before_ok = start == 0 || !is_ident_byte(bytes[start - 1]);
        let after_ok = end == bytes.len() || !is_ident_byte(bytes[end]);
        if before_ok && after_ok {
            return true;
        }
        offset = start + 1;
    }
    false
}

fn is_ident_byte(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_'
}

fn imports_crate_module(code: &str, module_name: &str) -> bool {
    let direct_path = format!("crate::{module_name}");
    if contains_identifier_token(code, &direct_path) || code.contains(&format!("{direct_path}::")) {
        return true;
    }

    // Also catch grouped imports like `use crate::{application::..., infrastructure::...};`.
    let mut rest = code;
    while let Some(idx) = rest.find("crate::") {
        let after_prefix = &rest[idx + "crate::".len()..];
        let trimmed = after_prefix.trim_start();
        let Some(after_brace) = trimmed.strip_prefix('{') else {
            rest = after_prefix;
            continue;
        };
        let mut depth: usize = 1;
        let mut end_idx = after_brace.len();
        for (pos, ch) in after_brace.char_indices() {
            match ch {
                '{' => depth += 1,
                '}' => {
                    depth -= 1;
                    if depth == 0 {
                        end_idx = pos;
                        break;
                    }
                }
                _ => {}
            }
        }
        let group_body = &after_brace[..end_idx];
        if contains_identifier_token(group_body, module_name) {
            return true;
        }
        rest = &after_brace[end_idx..];
    }
    false
}

fn imports_external_crate(code: &str, crate_name: &str) -> bool {
    let use_prefix = format!("use {crate_name}");
    let path_prefix = format!("{crate_name}::");
    let extern_prefix = format!("extern crate {crate_name}");
    contains_identifier_token(code, &use_prefix)
        || code.contains(&path_prefix)
        || contains_identifier_token(code, &extern_prefix)
}

/// Checks whether `source` contains the forbidden legacy term `stanza`/`stanze` as a whole
/// word, snake_case segment, or camelCase segment (without false positives on Italian words
/// like `istanza`, `abbastanza`, or `distanza`).
fn contains_forbidden_stanza_term(source: &str) -> bool {
    for raw_word in source.split(|ch: char| !ch.is_ascii_alphabetic()) {
        if raw_word.is_empty() {
            continue;
        }
        let mut segment_start = 0;
        let chars: Vec<(usize, char)> = raw_word.char_indices().collect();
        for idx in 1..chars.len() {
            let prev = chars[idx - 1].1;
            let curr = chars[idx].1;
            if prev.is_ascii_lowercase() && curr.is_ascii_uppercase() {
                let seg = &raw_word[segment_start..chars[idx].0];
                if seg.eq_ignore_ascii_case("stanza") || seg.eq_ignore_ascii_case("stanze") {
                    return true;
                }
                segment_start = chars[idx].0;
            }
        }
        let tail = &raw_word[segment_start..];
        if tail.eq_ignore_ascii_case("stanza") || tail.eq_ignore_ascii_case("stanze") {
            return true;
        }
    }
    false
}

fn extract_cargo_section<'a>(toml: &'a str, section_header: &str) -> Vec<&'a str> {
    let mut in_section = false;
    let mut lines = Vec::new();
    for raw_line in toml.lines() {
        let trimmed = raw_line.trim();
        if trimmed.starts_with('[') && trimmed.ends_with(']') {
            in_section = trimmed == section_header;
            continue;
        }
        if !in_section {
            continue;
        }
        let without_comment = trimmed.split('#').next().unwrap_or("").trim();
        if !without_comment.is_empty() {
            lines.push(without_comment);
        }
    }
    lines
}

#[test]
fn fitness_1_backend_domain_layer_is_closed_and_infrastructure_free() {
    // Given: tutti i file sorgente Rust sotto backend/src/domain/
    let domain_dir = backend_root().join("src/domain");
    let domain_files = collect_rs_files(&domain_dir);
    let forbidden_crates = ["base64", "rusqlite", "axum", "reqwest", "serde_json"];
    let forbidden_layers = ["infrastructure", "application"];

    // When: si analizzano gli import e i percorsi qualificati di ogni file di dominio
    let mut violations = Vec::new();
    for path in &domain_files {
        let source = fs::read_to_string(path)
            .unwrap_or_else(|err| panic!("impossibile leggere {}: {err}", path.display()));
        let code = strip_rust_comments(&source);
        let rel = path
            .strip_prefix(workspace_root())
            .unwrap_or(path)
            .display();

        for crate_name in forbidden_crates {
            if imports_external_crate(&code, crate_name) {
                violations.push(format!("{rel} -> forbidden crate `{crate_name}`"));
            }
        }
        for layer in forbidden_layers {
            if imports_crate_module(&code, layer) {
                violations.push(format!("{rel} -> forbidden layer `crate::{layer}`"));
            }
        }
    }

    // Then: il layer domain/ non importa nessun crate infrastrutturale né application/infrastructure
    assert!(
        violations.is_empty(),
        "Violazioni layer chiuso backend/src/domain/:\n{}",
        violations.join("\n")
    );
}

#[test]
fn fitness_2_backend_application_layer_enforces_strict_hexagonal_boundary() {
    // Given: tutti i file sorgente Rust sotto backend/src/application/
    let app_dir = backend_root().join("src/application");
    let app_files = collect_rs_files(&app_dir);

    // When: si controlla che nessun modulo applicativo referenzi crate::infrastructure
    let mut violations = Vec::new();
    for path in &app_files {
        let source = fs::read_to_string(path)
            .unwrap_or_else(|err| panic!("impossibile leggere {}: {err}", path.display()));
        let code = strip_rust_comments(&source);
        if imports_crate_module(&code, "infrastructure") {
            let rel = path
                .strip_prefix(workspace_root())
                .unwrap_or(path)
                .display();
            violations.push(format!("{rel} -> `crate::infrastructure`"));
        }
    }

    // Then: zero import verso crate::infrastructure dentro backend/src/application/
    assert!(
        violations.is_empty(),
        "Violazioni confine esagonale in backend/src/application/:\n{}",
        violations.join("\n")
    );
}

#[test]
fn fitness_3_push_worker_depends_only_on_narrow_port_not_concrete_sqlite_store() {
    // Given: il sorgente del worker Web Push
    let worker_path = backend_root().join("src/infrastructure/push/worker.rs");
    let source = fs::read_to_string(&worker_path)
        .unwrap_or_else(|err| panic!("impossibile leggere {}: {err}", worker_path.display()));

    // When: si verifica l'assenza del tipo concreto SqliteStore e l'uso del port ArchivioPush
    let references_sqlite_store = source.contains("SqliteStore");
    let uses_narrow_port = source.contains("ArchivioPush");

    // Then: worker.rs usa esclusivamente il narrow port ArchivioPush e mai SqliteStore
    assert!(
        uses_narrow_port,
        "backend/src/infrastructure/push/worker.rs deve dipendere dal port ArchivioPush"
    );
    assert!(
        !references_sqlite_store,
        "backend/src/infrastructure/push/worker.rs non deve referenziare il tipo concreto SqliteStore"
    );
}

#[test]
fn fitness_4_code_quality_and_ubiquitous_language_invariants() {
    // Given: tutti i file sorgente Rust di backend/src/ e protocol/src/
    let backend_src = backend_root().join("src");
    let protocol_src = workspace_root().join("protocol/src");
    let backend_files = collect_rs_files(&backend_src);
    let protocol_files = collect_rs_files(&protocol_src);

    // When: si controllano soppressioni clippy::too_many_arguments, codec duplicati e terminologia vietata
    let mut too_many_args_violations = Vec::new();
    let mut duplicate_codec_violations = Vec::new();
    let mut stanza_violations = Vec::new();

    for path in backend_files.iter().chain(protocol_files.iter()) {
        let source = fs::read_to_string(path)
            .unwrap_or_else(|err| panic!("impossibile leggere {}: {err}", path.display()));
        let code = strip_rust_comments(&source);
        let rel = path
            .strip_prefix(workspace_root())
            .unwrap_or(path)
            .display();

        if code.contains("clippy::too_many_arguments") {
            too_many_args_violations.push(rel.to_string());
        }
        if code.contains("OfflinePayloadWire") {
            duplicate_codec_violations.push(rel.to_string());
        }
    }

    for path in &backend_files {
        let source = fs::read_to_string(path)
            .unwrap_or_else(|err| panic!("impossibile leggere {}: {err}", path.display()));
        if contains_forbidden_stanza_term(&source) {
            let rel = path
                .strip_prefix(workspace_root())
                .unwrap_or(path)
                .display();
            stanza_violations.push(rel.to_string());
        }
    }

    // Then: zero allow(clippy::too_many_arguments), zero OfflinePayloadWire e zero terminologia `stanza`
    assert!(
        too_many_args_violations.is_empty(),
        "Trovato #[allow(clippy::too_many_arguments)] in:\n{}",
        too_many_args_violations.join("\n")
    );
    assert!(
        duplicate_codec_violations.is_empty(),
        "Trovato codec duplicato OfflinePayloadWire in:\n{}",
        duplicate_codec_violations.join("\n")
    );
    assert!(
        stanza_violations.is_empty(),
        "Trovata terminologia deprecata `stanza` in backend/src/:\n{}",
        stanza_violations.join("\n")
    );
}

#[test]
fn fitness_5_backend_dependency_graph_stays_lean() {
    // Given: il manifest backend/Cargo.toml
    let cargo_toml_path = backend_root().join("Cargo.toml");
    let cargo_toml = fs::read_to_string(&cargo_toml_path)
        .unwrap_or_else(|err| panic!("impossibile leggere {}: {err}", cargo_toml_path.display()));

    // When: si estraggono le dipendenze dirette nella sezione [dependencies]
    let deps_lines = extract_cargo_section(&cargo_toml, "[dependencies]");
    let mut tacitus_protocol_line: Option<&str> = None;
    let mut forbidden_direct_deps = Vec::new();

    for line in &deps_lines {
        if let Some((raw_key, _)) = line.split_once('=') {
            let key = raw_key.trim();
            if key == "tacitus-protocol" {
                tacitus_protocol_line = Some(line);
            }
            if key == "rand" || key == "zeroize" {
                forbidden_direct_deps.push(key.to_owned());
            }
        }
    }
    for raw_line in cargo_toml.lines() {
        let header = raw_line.split('#').next().unwrap_or("").trim();
        if header == "[dependencies.rand]" {
            forbidden_direct_deps.push("rand".to_owned());
        } else if header == "[dependencies.zeroize]" {
            forbidden_direct_deps.push("zeroize".to_owned());
        }
    }

    // Then: tacitus-protocol disabilita le feature di default e rand/zeroize non sono dipendenze dirette
    let protocol_dep = tacitus_protocol_line
        .expect("backend/Cargo.toml deve dichiarare tacitus-protocol sotto [dependencies]");
    let normalized_protocol_dep: String = protocol_dep
        .chars()
        .filter(|ch| !ch.is_whitespace())
        .collect();
    assert!(
        normalized_protocol_dep.contains("default-features=false"),
        "tacitus-protocol in backend/Cargo.toml deve avere `default-features = false`, trovato: {protocol_dep}"
    );
    assert!(
        forbidden_direct_deps.is_empty(),
        "backend/Cargo.toml non deve dichiarare dipendenze dirette vietate sotto [dependencies]: {forbidden_direct_deps:?}"
    );
}

fn production_source_prefix(source: &str) -> &str {
    let mut offset = 0;
    for line in source.split_inclusive('\n') {
        let trimmed = line.trim_start();
        if trimmed.starts_with("#[cfg(test)]") || trimmed.starts_with("#[cfg(all(test,") {
            return &source[..offset];
        }
        offset += line.len();
    }
    source
}

fn is_test_only_rs_file(path: &Path) -> bool {
    path.file_name().and_then(|n| n.to_str()) == Some("tests.rs")
}

#[test]
fn fitness_6_backend_never_compiles_ml_kem_or_client_crypto() {
    // Given: i manifest backend/Cargo.toml e protocol/Cargo.toml
    let backend_toml =
        fs::read_to_string(backend_root().join("Cargo.toml")).expect("lettura backend/Cargo.toml");
    let protocol_toml = fs::read_to_string(workspace_root().join("protocol/Cargo.toml"))
        .expect("lettura protocol/Cargo.toml");

    // When: si ispezionano [dependencies] del backend e [dependencies]/[features] di protocol
    let backend_deps = extract_cargo_section(&backend_toml, "[dependencies]");
    let protocol_deps = extract_cargo_section(&protocol_toml, "[dependencies]");
    let protocol_features = extract_cargo_section(&protocol_toml, "[features]");

    let protocol_dep_in_backend = backend_deps
        .iter()
        .find(|line| line.starts_with("tacitus-protocol"))
        .expect("tacitus-protocol presente in backend/Cargo.toml");
    let normalized_backend_proto: String = protocol_dep_in_backend
        .chars()
        .filter(|ch| !ch.is_whitespace())
        .collect();

    let forbidden_backend_crates = [
        "ml-kem",
        "x25519-dalek",
        "aes-gcm-siv",
        "wasm-bindgen",
        "image-webp",
    ];
    let backend_direct_violations: Vec<&str> = backend_deps
        .iter()
        .filter_map(|line| line.split_once('=').map(|(k, _)| k.trim()))
        .filter(|key| forbidden_backend_crates.contains(key))
        .collect();

    let ml_kem_dep = protocol_deps
        .iter()
        .find(|line| line.starts_with("ml-kem"))
        .expect("ml-kem dichiarato in protocol/Cargo.toml");
    let ml_kem_norm: String = ml_kem_dep
        .chars()
        .filter(|ch| !ch.is_whitespace())
        .collect();

    let ml_dsa_dep = protocol_deps
        .iter()
        .find(|line| line.starts_with("ml-dsa"))
        .expect("ml-dsa dichiarato in protocol/Cargo.toml");
    let ml_dsa_norm: String = ml_dsa_dep
        .chars()
        .filter(|ch| !ch.is_whitespace())
        .collect();

    let mut feature_map: Vec<(String, String)> = Vec::new();
    for line in &protocol_features {
        if let Some((key, val)) = line.split_once('=') {
            feature_map.push((key.trim().to_owned(), val.trim().to_owned()));
        } else if let Some((_, last_val)) = feature_map.last_mut() {
            last_val.push(' ');
            last_val.push_str(line);
        }
    }

    let client_crypto_feature = feature_map
        .iter()
        .find(|(k, _)| k == "client-crypto")
        .map(|(_, v)| v.as_str())
        .expect("feature client-crypto dichiarata in protocol/Cargo.toml");

    let non_client_features_with_kem: Vec<&str> = feature_map
        .iter()
        .filter(|(k, v)| {
            k != "client-crypto" && (v.contains("dep:ml-kem") || v.contains("ml-dsa/getrandom"))
        })
        .map(|(k, _)| k.as_str())
        .collect();

    // Then: il backend non abilita mai client-crypto/ml-kem e protocol confina ml-kem + ml-dsa/getrandom a client-crypto
    assert!(
        normalized_backend_proto.contains("default-features=false"),
        "backend/Cargo.toml deve disabilitare le default-features di tacitus-protocol"
    );
    assert!(
        !normalized_backend_proto.contains("client-crypto")
            && !normalized_backend_proto.contains("wasm")
            && !normalized_backend_proto.contains("images"),
        "backend/Cargo.toml non deve abilitare feature client-only su tacitus-protocol: {protocol_dep_in_backend}"
    );
    assert!(
        backend_direct_violations.is_empty(),
        "backend/Cargo.toml non deve dipendere direttamente da crate client-only: {backend_direct_violations:?}"
    );
    assert!(
        ml_kem_norm.contains("optional=true"),
        "ml-kem in protocol/Cargo.toml deve essere `optional = true`: {ml_kem_dep}"
    );
    assert!(
        ml_dsa_norm.contains("default-features=false") && !ml_dsa_norm.contains("getrandom"),
        "ml-dsa base in protocol/Cargo.toml deve essere verify-only senza getrandom: {ml_dsa_dep}"
    );
    assert!(
        client_crypto_feature.contains("dep:ml-kem")
            && client_crypto_feature.contains("ml-dsa/getrandom"),
        "client-crypto in protocol/Cargo.toml deve abilitare dep:ml-kem e ml-dsa/getrandom: {client_crypto_feature}"
    );
    assert!(
        non_client_features_with_kem.is_empty(),
        "solo client-crypto può attivare dep:ml-kem o ml-dsa/getrandom: {non_client_features_with_kem:?}"
    );
}

#[test]
fn fitness_7_wire_v5_pq_limits_and_no_hardcoded_p256_lengths() {
    // Given: le costanti di protocollo Wire v5 e tutti i moduli di produzione in backend/src/
    let backend_src = backend_root().join("src");
    let backend_files = collect_rs_files(&backend_src);
    let forbidden_patterns = [
        "firma.len() != 64",
        "firma.len() == 64",
        "signature.len() != 64",
        "signature.len() == 64",
    ];

    // When: si scansiona il codice di produzione per lunghezze firma P-256 hardcoded
    let mut violations = Vec::new();
    for path in &backend_files {
        if is_test_only_rs_file(path) {
            continue;
        }
        let source = fs::read_to_string(path)
            .unwrap_or_else(|err| panic!("impossibile leggere {}: {err}", path.display()));
        let prod = strip_rust_comments(production_source_prefix(&source));
        let rel = path
            .strip_prefix(workspace_root())
            .unwrap_or(path)
            .display();
        for pattern in forbidden_patterns {
            if prod.contains(pattern) {
                violations.push(format!("{rel} -> `{pattern}`"));
            }
        }
    }

    // Then: limiti Wire v5 coerenti con Suite 0x05 e zero controlli firma P-256 hardcoded
    assert_eq!(VERSIONE_PROTOCOLLO, 5);
    const {
        assert!(MASSIMA_DIMENSIONE_FRAME <= 131_072);
        assert!(MAX_RELAY_BODY_BYTES >= 65_536);
        assert!(MAX_OFFLINE_PAYLOAD_BYTES >= 98_304);
    }
    assert_eq!(MAX_RECONNECT_RECEIPTS_PER_FRAME, 8);
    assert_eq!(MAX_GROUP_REVOCATIONS_PER_FRAME, 16);
    assert!(
        violations.is_empty(),
        "Trovati controlli hardcoded di lunghezza firma 64 B in backend/src/:\n{}",
        violations.join("\n")
    );
}

#[test]
fn fitness_8_production_module_size_ceiling() {
    // Given: tutti i file sorgente di produzione in backend/src/ e protocol/src/
    const MAX_PROD_LOC: usize = 1_200;
    let backend_files = collect_rs_files(&backend_root().join("src"));
    let protocol_files = collect_rs_files(&workspace_root().join("protocol/src"));

    // When: si contano le righe di produzione (prima di #[cfg(test)], escludendo tests.rs)
    let mut violations = Vec::new();
    for path in backend_files.iter().chain(protocol_files.iter()) {
        if is_test_only_rs_file(path) {
            continue;
        }
        let source = fs::read_to_string(path)
            .unwrap_or_else(|err| panic!("impossibile leggere {}: {err}", path.display()));
        let prod_loc = production_source_prefix(&source).lines().count();
        if prod_loc > MAX_PROD_LOC {
            let rel = path
                .strip_prefix(workspace_root())
                .unwrap_or(path)
                .display();
            violations.push(format!("{rel}: {prod_loc} righe (max {MAX_PROD_LOC})"));
        }
    }

    // Then: ogni modulo di produzione resta <= 1.200 righe
    assert!(
        violations.is_empty(),
        "Moduli di produzione oltre il tetto di {MAX_PROD_LOC} righe:\n{}",
        violations.join("\n")
    );
}
