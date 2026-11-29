use tacitus_backend::{
    domain::identita::TacitusId,
    infrastructure::protocol_v3::{ErroreFrame, FrameClient, parse_frame_client},
};

#[test]
fn rifiuta_frame_v2_senza_percorso_di_compatibilita() {
    // Given
    let frame = r#"{"v":2,"type":"contact.add","request_id":"r1","tacitus_id":"2g2dx6p1750pj6eq37t0q94yjc"}"#;

    // When
    let risultato = parse_frame_client(frame);

    // Then
    assert_eq!(risultato, Err(ErroreFrame::VersioneNonSupportata));
}

#[test]
fn canonicalizza_il_tacitus_id_al_confine_del_protocollo() {
    // Given
    let frame = r#"{"v":3,"type":"contact.add","request_id":"r1","tacitus_id":"2g2dx6p1750pj6eq37t0q94yjc"}"#;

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
        r#"{"v":3,"type":"contact.blocks.sync","tacitus_ids":["2G2DX-6P175-0PJ6E-Q37T0-Q94YJC"]}"#;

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
        r#"{"v":3,"type":"auth.respond","nickname":"alice","public_key":"pk","signature":"sig"}"#;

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
    let valida = r#"{"v":3,"type":"auth.respond","nickname":"alice","public_key":"pk","signature":"sig","features":["reconnect_receipt","groups","reconnect_receipt"]}"#;
    let troppe = format!(
        r#"{{"v":3,"type":"auth.respond","nickname":"alice","public_key":"pk","signature":"sig","features":[{}]}}"#,
        (0..17)
            .map(|i| format!(r#""f_{i}""#))
            .collect::<Vec<_>>()
            .join(",")
    );
    let vuota = r#"{"v":3,"type":"auth.respond","nickname":"alice","public_key":"pk","signature":"sig","features":[""]}"#;
    let maiuscola = r#"{"v":3,"type":"auth.respond","nickname":"alice","public_key":"pk","signature":"sig","features":["Groups"]}"#;
    let carattere_non_valido = r#"{"v":3,"type":"auth.respond","nickname":"alice","public_key":"pk","signature":"sig","features":["reconnect-receipt"]}"#;
    let troppo_lunga = format!(
        r#"{{"v":3,"type":"auth.respond","nickname":"alice","public_key":"pk","signature":"sig","features":["{}"]}}"#,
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
    use tacitus_backend::infrastructure::protocol_v3::FrameServer;

    // Given
    let legacy = FrameServer::ContattoAssociato {
        v: 3,
        tacitus_id: "2G2DX-6P175-0PJ6E-Q37T0-Q94YJC".to_owned(),
        nickname: "alice".to_owned(),
        online: true,
        peer_features: vec![],
    };
    let moderno = FrameServer::ContattoAssociato {
        v: 3,
        tacitus_id: "2G2DX-6P175-0PJ6E-Q37T0-Q94YJC".to_owned(),
        nickname: "bob".to_owned(),
        online: true,
        peer_features: vec!["reconnect_receipt".to_owned(), "groups".to_owned()],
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
fn contact_reconnect_sync_rifiuta_oltre_64_voci_e_salta_voci_non_valide() {
    use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
    use p256::ecdsa::{Signature, SigningKey, signature::Signer};
    use tacitus_protocol::{IdentityDocument, format_tacitus_id, reconnect_receipt_payload};

    // Given
    let alice_key = SigningKey::from_bytes((&[1_u8; 32]).into()).unwrap();
    let alice_pk = alice_key
        .verifying_key()
        .to_sec1_point(false)
        .as_bytes()
        .to_vec();
    let alice_doc = IdentityDocument::new("alice", alice_pk).unwrap();
    let bob_key = SigningKey::from_bytes((&[2_u8; 32]).into()).unwrap();
    let bob_pk = bob_key
        .verifying_key()
        .to_sec1_point(false)
        .as_bytes()
        .to_vec();
    let bob_doc = IdentityDocument::new("bob", bob_pk.clone()).unwrap();
    let bob_id = format_tacitus_id(bob_doc.id());
    let payload = reconnect_receipt_payload(alice_doc.id(), bob_doc.id()).unwrap();
    let sig: Signature = bob_key.sign(&payload);
    let valid_entry = serde_json::json!({
        "tacitus_id": bob_id,
        "nickname": "bob",
        "public_key": URL_SAFE_NO_PAD.encode(&bob_pk),
        "signature": URL_SAFE_NO_PAD.encode(sig.to_bytes()),
    });
    let too_many = serde_json::json!({
        "v": 3,
        "type": "contact.reconnect.sync",
        "request_id": "sync-overflow",
        "contacts": vec![valid_entry.clone(); 65],
    })
    .to_string();
    let mixed = serde_json::json!({
        "v": 3,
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
                "signature": URL_SAFE_NO_PAD.encode(sig.to_bytes()),
            },
            {
                "tacitus_id": bob_id,
                "nickname": "ab",
                "public_key": URL_SAFE_NO_PAD.encode(&bob_pk),
                "signature": URL_SAFE_NO_PAD.encode(sig.to_bytes()),
            },
            {
                "tacitus_id": bob_id,
                "nickname": "bob",
                "public_key": URL_SAFE_NO_PAD.encode([0_u8; 65]),
                "signature": URL_SAFE_NO_PAD.encode(sig.to_bytes()),
            },
            {
                "tacitus_id": format_tacitus_id(alice_doc.id()),
                "nickname": "bob",
                "public_key": URL_SAFE_NO_PAD.encode(&bob_pk),
                "signature": URL_SAFE_NO_PAD.encode(sig.to_bytes()),
            },
            valid_entry.clone(),
        ],
    })
    .to_string();
    let max_batch = serde_json::json!({
        "v": 3,
        "type": "contact.reconnect.sync",
        "request_id": "sync-64",
        "contacts": vec![valid_entry; 64],
    })
    .to_string();

    // When
    let overflow = parse_frame_client(&too_many);
    let parsed = parse_frame_client(&mixed).unwrap();
    let parsed_64 = parse_frame_client(&max_batch).unwrap();

    // Then
    assert_eq!(overflow, Err(ErroreFrame::NonValido));
    assert!(matches!(
        parsed,
        FrameClient::SincronizzaRiconnessioni { contatti, .. } if contatti.len() == 1
    ));
    assert!(matches!(
        parsed_64,
        FrameClient::SincronizzaRiconnessioni { contatti, .. } if contatti.len() == 64
    ));
}
