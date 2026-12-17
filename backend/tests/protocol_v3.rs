use tacitus_backend::{
    domain::identita::TacitusId,
    infrastructure::wire::{ErroreFrame, FrameClient, parse_frame_client},
};

#[test]
fn rifiuta_frame_v2_v3_e_v4_senza_percorso_di_compatibilita() {
    use tacitus_backend::infrastructure::osservabilita::CodiceErrore;

    // Given
    let frame_v2 = r#"{"v":2,"type":"contact.add","request_id":"r1","tacitus_id":"2g2dx6p1750pj6eq37t0q94yjc"}"#;
    let frame_v3 = r#"{"v":3,"type":"contact.add","request_id":"r1","tacitus_id":"2g2dx6p1750pj6eq37t0q94yjc"}"#;
    let frame_v4 = r#"{"v":4,"type":"contact.add","request_id":"r1","tacitus_id":"2g2dx6p1750pj6eq37t0q94yjc"}"#;

    // When
    let risultato_v2 = parse_frame_client(frame_v2);
    let risultato_v3 = parse_frame_client(frame_v3);
    let risultato_v4 = parse_frame_client(frame_v4);

    // Then
    assert_eq!(risultato_v2, Err(ErroreFrame::VersioneNonSupportata));
    assert_eq!(risultato_v3, Err(ErroreFrame::VersioneNonSupportata));
    assert_eq!(risultato_v4, Err(ErroreFrame::VersioneNonSupportata));
    assert_eq!(
        CodiceErrore::from(ErroreFrame::VersioneNonSupportata).as_str(),
        "invalid_request"
    );
}

#[test]
fn canonicalizza_il_tacitus_id_al_confine_del_protocollo() {
    // Given
    let frame = r#"{"v":5,"type":"contact.add","request_id":"r1","tacitus_id":"2g2dx6p1750pj6eq37t0q94yjc"}"#;

    // When
    let risultato = parse_frame_client(frame).unwrap();

    // Then
    assert!(matches!(
        risultato,
        FrameClient::CreaIntento { destinatario, .. }
            if destinatario == "2G2DX-6P175-0PJ6E-Q37T0-Q94YJC".parse::<TacitusId>().unwrap()
    ));
}

#[test]
fn legge_la_sincronizzazione_iniziale_dei_blocchi() {
    // Given
    let frame =
        r#"{"v":5,"type":"contact.blocks.sync","tacitus_ids":["2G2DX-6P175-0PJ6E-Q37T0-Q94YJC"]}"#;

    // When
    let risultato = parse_frame_client(frame).unwrap();

    // Then
    assert!(matches!(
        risultato,
        FrameClient::SincronizzaBlocchi { blocchi } if blocchi.len() == 1
    ));
}

#[test]
fn auth_respond_accetta_assenza_di_features_per_compatibilita_1_4_0() {
    // Given
    let frame =
        r#"{"v":5,"type":"auth.respond","nickname":"alice","public_key":"pk","signature":"sig"}"#;

    // When
    let risultato = parse_frame_client(frame).unwrap();

    // Then
    assert!(matches!(
        risultato,
        FrameClient::RispostaAutenticazione { features, .. } if features.is_empty()
    ));
}

#[test]
fn auth_respond_valida_e_deduplica_features() {
    // Given
    let valida = r#"{"v":5,"type":"auth.respond","nickname":"alice","public_key":"pk","signature":"sig","features":["reconnect_receipt","groups","reconnect_receipt"]}"#;
    let troppe = format!(
        r#"{{"v":5,"type":"auth.respond","nickname":"alice","public_key":"pk","signature":"sig","features":[{}]}}"#,
        (0..17)
            .map(|i| format!(r#""f_{i}""#))
            .collect::<Vec<_>>()
            .join(",")
    );
    let vuota = r#"{"v":5,"type":"auth.respond","nickname":"alice","public_key":"pk","signature":"sig","features":[""]}"#;
    let maiuscola = r#"{"v":5,"type":"auth.respond","nickname":"alice","public_key":"pk","signature":"sig","features":["Groups"]}"#;
    let carattere_non_valido = r#"{"v":5,"type":"auth.respond","nickname":"alice","public_key":"pk","signature":"sig","features":["reconnect-receipt"]}"#;
    let troppo_lunga = format!(
        r#"{{"v":5,"type":"auth.respond","nickname":"alice","public_key":"pk","signature":"sig","features":["{}"]}}"#,
        "a".repeat(33)
    );

    // When
    let parsed = parse_frame_client(valida).unwrap();

    // Then
    assert!(matches!(
        parsed,
        FrameClient::RispostaAutenticazione { features, .. }
            if features == vec!["reconnect_receipt".to_owned(), "groups".to_owned()]
    ));
    assert_eq!(parse_frame_client(&troppe), Err(ErroreFrame::NonValido));
    assert_eq!(parse_frame_client(vuota), Err(ErroreFrame::NonValido));
    assert_eq!(parse_frame_client(maiuscola), Err(ErroreFrame::NonValido));
    assert_eq!(
        parse_frame_client(carattere_non_valido),
        Err(ErroreFrame::NonValido)
    );
    assert_eq!(
        parse_frame_client(&troppo_lunga),
        Err(ErroreFrame::NonValido)
    );
}

#[test]
fn contact_matched_omette_peer_features_vuote_e_include_quelle_presenti() {
    use tacitus_backend::infrastructure::wire::FrameServer;

    // Given
    let legacy = FrameServer::ContattoAssociato {
        v: 5,
        tacitus_id: "2G2DX-6P175-0PJ6E-Q37T0-Q94YJC".to_owned(),
        nickname: "alice".to_owned(),
        online: true,
        peer_features: vec![],
        devices: vec![],
    };
    let moderno = FrameServer::ContattoAssociato {
        v: 5,
        tacitus_id: "2G2DX-6P175-0PJ6E-Q37T0-Q94YJC".to_owned(),
        nickname: "bob".to_owned(),
        online: true,
        peer_features: vec!["reconnect_receipt".to_owned(), "groups".to_owned()],
        devices: vec![],
    };

    // When
    let legacy_json: serde_json::Value =
        serde_json::from_str(&serde_json::to_string(&legacy).unwrap()).unwrap();
    let moderno_json: serde_json::Value =
        serde_json::from_str(&serde_json::to_string(&moderno).unwrap()).unwrap();

    // Then
    assert!(legacy_json.get("peer_features").is_none());
    assert_eq!(
        moderno_json["peer_features"],
        serde_json::json!(["reconnect_receipt", "groups"])
    );
}

#[test]
fn contact_reconnect_sync_rifiuta_oltre_8_voci_per_frame_e_salta_voci_non_valide() {
    use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
    use tacitus_protocol::{
        HYBRID_PUBLIC_KEY_LEN, HybridSigningKey, IdentityDocument, format_tacitus_id,
        reconnect_receipt_payload,
    };

    // Given
    let alice_key = HybridSigningKey::from_parts([1_u8; 32], [101_u8; 32]).unwrap();
    let alice_pk = alice_key.public_key().unwrap();
    let alice_doc = IdentityDocument::new("alice", alice_pk).unwrap();
    let bob_key = HybridSigningKey::from_parts([2_u8; 32], [102_u8; 32]).unwrap();
    let bob_pk = bob_key.public_key().unwrap();
    let bob_doc = IdentityDocument::new("bob", bob_pk.clone()).unwrap();
    let bob_id = format_tacitus_id(bob_doc.id());
    let payload = reconnect_receipt_payload(alice_doc.id(), bob_doc.id()).unwrap();
    let sig = bob_key.sign(&payload).unwrap();
    let valid_entry = serde_json::json!({
        "tacitus_id": bob_id,
        "nickname": "bob",
        "public_key": URL_SAFE_NO_PAD.encode(&bob_pk),
        "signature": URL_SAFE_NO_PAD.encode(&sig),
    });
    let too_many = serde_json::json!({
        "v": 5,
        "type": "contact.reconnect.sync",
        "request_id": "sync-overflow",
        "contacts": vec![valid_entry.clone(); 9],
    })
    .to_string();
    let mixed = serde_json::json!({
        "v": 5,
        "type": "contact.reconnect.sync",
        "request_id": "sync-mixed",
        "contacts": [
            {
                "tacitus_id": "not-valid",
                "nickname": "bad",
                "public_key": "abc",
                "signature": "def",
            },
            {
                "tacitus_id": bob_id,
                "nickname": "bob",
                "public_key": "not=base64!",
                "signature": URL_SAFE_NO_PAD.encode(&sig),
            },
            {
                "tacitus_id": bob_id,
                "nickname": "ab",
                "public_key": URL_SAFE_NO_PAD.encode(&bob_pk),
                "signature": URL_SAFE_NO_PAD.encode(&sig),
            },
            {
                "tacitus_id": bob_id,
                "nickname": "bob",
                "public_key": URL_SAFE_NO_PAD.encode(vec![0_u8; HYBRID_PUBLIC_KEY_LEN]),
                "signature": URL_SAFE_NO_PAD.encode(&sig),
            },
            {
                "tacitus_id": format_tacitus_id(alice_doc.id()),
                "nickname": "bob",
                "public_key": URL_SAFE_NO_PAD.encode(&bob_pk),
                "signature": URL_SAFE_NO_PAD.encode(&sig),
            },
            valid_entry.clone(),
        ],
    })
    .to_string();
    let max_batch = serde_json::json!({
        "v": 5,
        "type": "contact.reconnect.sync",
        "request_id": "sync-8",
        "contacts": vec![valid_entry; 8],
    })
    .to_string();

    // When
    let overflow = parse_frame_client(&too_many);
    let parsed = parse_frame_client(&mixed).unwrap();
    let parsed_8 = parse_frame_client(&max_batch).unwrap();

    // Then
    assert_eq!(overflow, Err(ErroreFrame::NonValido));
    assert!(matches!(
        parsed,
        FrameClient::SincronizzaRiconnessioni { contatti, .. } if contatti.len() == 1
    ));
    assert!(matches!(
        parsed_8,
        FrameClient::SincronizzaRiconnessioni { contatti, .. } if contatti.len() == 8
    ));
}

#[test]
fn identity_nickname_update_enforces_positive_max_safe_integer_bounds() {
    use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
    use tacitus_protocol::{HYBRID_SIGNATURE_LEN, MAX_SAFE_INTEGER};

    // Given
    let mut sig_bytes = vec![1_u8; HYBRID_SIGNATURE_LEN];
    sig_bytes[0] = 0x05;
    let sig = URL_SAFE_NO_PAD.encode(sig_bytes);
    let make_frame = |updated_at: u64| {
        serde_json::json!({
            "v": 5,
            "type": "identity.nickname.update",
            "request_id": "nick-bounds",
            "nickname": "alice_ok",
            "updated_at": updated_at,
            "signature": sig,
        })
        .to_string()
    };

    // When / Then: 0 and MAX_SAFE_INTEGER + 1 are rejected; 1 and MAX_SAFE_INTEGER are accepted
    assert_eq!(
        parse_frame_client(&make_frame(0)),
        Err(ErroreFrame::NonValido)
    );
    assert_eq!(
        parse_frame_client(&make_frame(MAX_SAFE_INTEGER + 1)),
        Err(ErroreFrame::NonValido)
    );
    assert!(matches!(
        parse_frame_client(&make_frame(1)),
        Ok(FrameClient::AggiornaNickname { updated_at: 1, .. })
    ));
    assert!(matches!(
        parse_frame_client(&make_frame(MAX_SAFE_INTEGER)),
        Ok(FrameClient::AggiornaNickname { updated_at, .. }) if updated_at == MAX_SAFE_INTEGER
    ));
}

#[test]
fn auth_ready_and_contact_unblocked_wire_formats_omit_or_include_optional_fields() {
    use tacitus_backend::infrastructure::wire::{FrameServer, IceServerConfigWire};

    // Given
    let ready_minimal = FrameServer::AutenticazioneCompletata {
        v: 4,
        nickname: "alice".to_owned(),
        identity_nickname: Some("alice".to_owned()),
        nickname_updated_at: None,
        tacitus_id: "2G2DX-6P175-0PJ6E-Q37T0-Q94YJC".to_owned(),
        device_id: Some("dev-1".to_owned()),
        key_bundle: None,
        vapid_public_key: None,
        blocked_ids: Vec::new(),
        media_token: None,
        ice_servers: Some(Vec::new()),
    };
    let ready_populated = FrameServer::AutenticazioneCompletata {
        v: 4,
        nickname: "alice_new".to_owned(),
        identity_nickname: Some("alice".to_owned()),
        nickname_updated_at: Some(12345),
        tacitus_id: "2G2DX-6P175-0PJ6E-Q37T0-Q94YJC".to_owned(),
        device_id: Some("dev-1".to_owned()),
        key_bundle: None,
        vapid_public_key: None,
        blocked_ids: vec!["2G2DX-6P175-0PJ6E-Q37T0-Q94YJD".to_owned()],
        media_token: Some("tok.sig".to_owned()),
        ice_servers: Some(vec![IceServerConfigWire {
            urls: vec!["stun:stun.example:3478".to_owned()],
            username: None,
            credential: None,
        }]),
    };
    let unblocked_requester = FrameServer::SbloccoConfermato {
        v: 4,
        request_id: Some("req-unblock".to_owned()),
        tacitus_id: "2G2DX-6P175-0PJ6E-Q37T0-Q94YJD".to_owned(),
    };
    let unblocked_sibling = FrameServer::SbloccoConfermato {
        v: 4,
        request_id: None,
        tacitus_id: "2G2DX-6P175-0PJ6E-Q37T0-Q94YJD".to_owned(),
    };

    // When
    let minimal_json: serde_json::Value =
        serde_json::from_str(&serde_json::to_string(&ready_minimal).unwrap()).unwrap();
    let populated_json: serde_json::Value =
        serde_json::from_str(&serde_json::to_string(&ready_populated).unwrap()).unwrap();
    let req_json: serde_json::Value =
        serde_json::from_str(&serde_json::to_string(&unblocked_requester).unwrap()).unwrap();
    let sib_json: serde_json::Value =
        serde_json::from_str(&serde_json::to_string(&unblocked_sibling).unwrap()).unwrap();

    // Then
    assert!(minimal_json.get("nickname_updated_at").is_none());
    assert!(minimal_json.get("blocked_ids").is_none());
    assert!(minimal_json.get("media_token").is_none());
    assert!(minimal_json.get("ice_servers").is_none());
    assert_eq!(populated_json["nickname_updated_at"], 12345);
    assert_eq!(populated_json["media_token"], "tok.sig");
    assert_eq!(
        populated_json["ice_servers"],
        serde_json::json!([{ "urls": ["stun:stun.example:3478"] }])
    );
    assert_eq!(
        populated_json["blocked_ids"],
        serde_json::json!(["2G2DX-6P175-0PJ6E-Q37T0-Q94YJD"])
    );
    assert_eq!(req_json["type"], "contact.unblocked");
    assert_eq!(req_json["request_id"], "req-unblock");
    assert_eq!(sib_json["type"], "contact.unblocked");
    assert!(sib_json.get("request_id").is_none());
}

#[test]
fn payload_vuoto_restituisce_invalid_request_e_troppo_grande_payload_too_large() {
    use tacitus_backend::infrastructure::osservabilita::CodiceErrore;

    // Given: handshake.send and message.send frames with empty body and oversized (> 64 KiB) body
    let peer_id = "2G2DX-6P175-0PJ6E-Q37T0-Q94YJC";
    let empty_message = serde_json::json!({
        "v": 5,
        "type": "message.send",
        "request_id": "m-empty",
        "to_id": peer_id,
        "body": "",
    })
    .to_string();
    let empty_handshake = serde_json::json!({
        "v": 5,
        "type": "handshake.send",
        "request_id": "h-empty",
        "to_id": peer_id,
        "body": "",
    })
    .to_string();
    let oversized_body = "x".repeat(64 * 1024 + 1);
    let oversized_message = serde_json::json!({
        "v": 5,
        "type": "message.send",
        "request_id": "m-big",
        "to_id": peer_id,
        "body": oversized_body,
    })
    .to_string();
    let oversized_handshake = serde_json::json!({
        "v": 5,
        "type": "handshake.send",
        "request_id": "h-big",
        "to_id": peer_id,
        "body": oversized_body,
    })
    .to_string();

    // When
    let err_empty_msg = parse_frame_client(&empty_message).unwrap_err();
    let err_empty_hs = parse_frame_client(&empty_handshake).unwrap_err();
    let err_big_msg = parse_frame_client(&oversized_message).unwrap_err();
    let err_big_hs = parse_frame_client(&oversized_handshake).unwrap_err();

    // Then: empty body maps to invalid_request, oversized body maps to payload_too_large
    assert_eq!(err_empty_msg, ErroreFrame::NonValido);
    assert_eq!(
        CodiceErrore::from(err_empty_msg).as_str(),
        "invalid_request"
    );
    assert_eq!(err_empty_hs, ErroreFrame::NonValido);
    assert_eq!(CodiceErrore::from(err_empty_hs).as_str(), "invalid_request");
    assert_eq!(err_big_msg, ErroreFrame::DatiTroppoGrandi);
    assert_eq!(
        CodiceErrore::from(err_big_msg).as_str(),
        "payload_too_large"
    );
    assert_eq!(err_big_hs, ErroreFrame::DatiTroppoGrandi);
    assert_eq!(CodiceErrore::from(err_big_hs).as_str(), "payload_too_large");
}

#[test]
fn device_authorize_e_revoke_validano_firma_autorizzazione_al_confine_del_protocollo() {
    use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
    use tacitus_backend::domain::dispositivi::FirmaAutorizzazione;
    use tacitus_protocol::HybridSigningKey;

    // Given: device.authorize and device.revoke frames exercising direct, webauthn, and invalid auth_kind combos
    let device_id = "2G2DX-6P175-0PJ6E-Q37T0-Q94YJC";
    let dev_key = HybridSigningKey::from_parts([0x41; 32], [0x42; 32]).unwrap();
    let pk_b64 = URL_SAFE_NO_PAD.encode(dev_key.public_key().unwrap());
    let hybrid_sig_b64 = URL_SAFE_NO_PAD.encode(dev_key.sign(b"test-auth").unwrap());
    let webauthn_sig_b64 = URL_SAFE_NO_PAD.encode([0x22_u8; 64]);
    let auth_data_b64 = URL_SAFE_NO_PAD.encode([0x33_u8; 37]);
    let client_data_b64 = URL_SAFE_NO_PAD.encode(br#"{"type":"webauthn.get","challenge":"abc"}"#);

    let auth_invalid_kind = serde_json::json!({
        "v": 5,
        "type": "device.authorize",
        "request_id": "da-bad-kind",
        "device_id": device_id,
        "label": "Laptop",
        "device_public_key": pk_b64,
        "epoch": 1,
        "auth_kind": "password",
        "signature": hybrid_sig_b64,
    })
    .to_string();
    let auth_webauthn_missing_auth_data = serde_json::json!({
        "v": 5,
        "type": "device.authorize",
        "request_id": "da-no-ad",
        "device_id": device_id,
        "label": "Laptop",
        "device_public_key": pk_b64,
        "epoch": 1,
        "auth_kind": "webauthn",
        "signature": webauthn_sig_b64,
        "client_data_json": client_data_b64,
    })
    .to_string();
    let auth_webauthn_missing_client_data = serde_json::json!({
        "v": 5,
        "type": "device.authorize",
        "request_id": "da-no-cd",
        "device_id": device_id,
        "label": "Laptop",
        "device_public_key": pk_b64,
        "epoch": 1,
        "auth_kind": "webauthn",
        "signature": webauthn_sig_b64,
        "authenticator_data": auth_data_b64,
    })
    .to_string();
    let auth_direct_with_stray_webauthn = serde_json::json!({
        "v": 5,
        "type": "device.authorize",
        "request_id": "da-stray",
        "device_id": device_id,
        "label": "Laptop",
        "device_public_key": pk_b64,
        "epoch": 1,
        "auth_kind": "direct",
        "signature": hybrid_sig_b64,
        "authenticator_data": auth_data_b64,
    })
    .to_string();
    let auth_direct_valid = serde_json::json!({
        "v": 5,
        "type": "device.authorize",
        "request_id": "da-direct",
        "device_id": device_id,
        "label": "Laptop",
        "device_public_key": pk_b64,
        "epoch": 1,
        "auth_kind": "direct",
        "signature": hybrid_sig_b64,
    })
    .to_string();
    let auth_webauthn_valid = serde_json::json!({
        "v": 5,
        "type": "device.authorize",
        "request_id": "da-webauthn",
        "device_id": device_id,
        "label": "Laptop",
        "device_public_key": pk_b64,
        "epoch": 1,
        "auth_kind": "webauthn",
        "signature": webauthn_sig_b64,
        "authenticator_data": auth_data_b64,
        "client_data_json": client_data_b64,
    })
    .to_string();

    let revoke_invalid_kind = serde_json::json!({
        "v": 5,
        "type": "device.revoke",
        "request_id": "dr-bad-kind",
        "target_device_id": device_id,
        "epoch": 2,
        "auth_kind": "unknown",
        "signature": hybrid_sig_b64,
    })
    .to_string();
    let revoke_webauthn_missing_fields = serde_json::json!({
        "v": 5,
        "type": "device.revoke",
        "request_id": "dr-missing",
        "target_device_id": device_id,
        "epoch": 2,
        "auth_kind": "webauthn",
        "signature": webauthn_sig_b64,
    })
    .to_string();
    let revoke_webauthn_valid = serde_json::json!({
        "v": 5,
        "type": "device.revoke",
        "request_id": "dr-ok",
        "target_device_id": device_id,
        "epoch": 2,
        "auth_kind": "webauthn",
        "signature": webauthn_sig_b64,
        "authenticator_data": auth_data_b64,
        "client_data_json": client_data_b64,
    })
    .to_string();

    // When / Then: malformed combinations fail immediately at the frame.rs seam
    assert_eq!(
        parse_frame_client(&auth_invalid_kind),
        Err(ErroreFrame::NonValido)
    );
    assert_eq!(
        parse_frame_client(&auth_webauthn_missing_auth_data),
        Err(ErroreFrame::NonValido)
    );
    assert_eq!(
        parse_frame_client(&auth_webauthn_missing_client_data),
        Err(ErroreFrame::NonValido)
    );
    assert_eq!(
        parse_frame_client(&auth_direct_with_stray_webauthn),
        Err(ErroreFrame::NonValido)
    );
    assert_eq!(
        parse_frame_client(&revoke_invalid_kind),
        Err(ErroreFrame::NonValido)
    );
    assert_eq!(
        parse_frame_client(&revoke_webauthn_missing_fields),
        Err(ErroreFrame::NonValido)
    );

    // And: valid direct and WebAuthn frames parse into strongly-typed FirmaAutorizzazione variants
    assert!(matches!(
        parse_frame_client(&auth_direct_valid),
        Ok(FrameClient::AutorizzaDispositivo { certificato, .. })
            if matches!(certificato.autorizzazione, FirmaAutorizzazione::Diretta { .. })
    ));
    assert!(matches!(
        parse_frame_client(&auth_webauthn_valid),
        Ok(FrameClient::AutorizzaDispositivo { certificato, .. })
            if matches!(certificato.autorizzazione, FirmaAutorizzazione::WebAuthn { .. })
    ));
    assert!(matches!(
        parse_frame_client(&revoke_webauthn_valid),
        Ok(FrameClient::RevocaDispositivo { revoca, .. })
            if matches!(revoca.autorizzazione, FirmaAutorizzazione::WebAuthn { .. })
    ));
}
