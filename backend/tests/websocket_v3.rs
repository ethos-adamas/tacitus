use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use futures_util::{SinkExt, StreamExt};
use p256::ecdsa::{Signature, SigningKey, signature::Signer};
use serde_json::{Value, json};
use tacitus_backend::{
    application::ports::coordinatore_relay::CoordinatoreRelay,
    infrastructure::{
        actors::avvia_relay_actor, configurazione::Configurazione, websocket::crea_router,
    },
};
use tacitus_protocol::{IdentityDocument, authentication_payload};
use tokio::{net::TcpListener, sync::oneshot};
use tokio_tungstenite::{
    connect_async,
    tungstenite::{Message, client::IntoClientRequest, http::HeaderValue},
};

#[tokio::test]
async fn autentica_una_sessione_solo_dopo_la_sincronizzazione_dei_blocchi() {
    // Given
    let (relay, actor) = avvia_relay_actor(32);
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let router = crea_router(
        relay.clone(),
        Configurazione {
            indirizzo: address,
            indirizzo_metriche: None,
            origini_pubbliche: vec!["http://localhost".to_owned()],
            proxy_fidati: vec![],
            database_path: None,
            vapid: None,
            ice_stun_urls: vec![],
            turn: None,
            media_token_secret: None,
        },
    );
    let (arresto, arresto_ricevuto) = oneshot::channel::<()>();
    let server = tokio::spawn(async move {
        axum::serve(
            listener,
            router.into_make_service_with_connect_info::<std::net::SocketAddr>(),
        )
        .with_graceful_shutdown(async move {
            let _ = arresto_ricevuto.await;
        })
        .await
        .unwrap();
    });
    let mut richiesta = format!("ws://{address}/ws").into_client_request().unwrap();
    richiesta
        .headers_mut()
        .insert("origin", HeaderValue::from_static("http://localhost"));
    let (mut socket, _) = connect_async(richiesta).await.unwrap();
    let signing_key = SigningKey::from_bytes((&[7_u8; 32]).into()).unwrap();
    let public_key = signing_key
        .verifying_key()
        .to_sec1_point(false)
        .as_bytes()
        .to_vec();
    let identity = IdentityDocument::new("Alice", public_key.clone()).unwrap();

    // When
    let challenge: Value = serde_json::from_str(
        socket
            .next()
            .await
            .unwrap()
            .unwrap()
            .into_text()
            .unwrap()
            .as_str(),
    )
    .unwrap();
    let nonce = URL_SAFE_NO_PAD
        .decode(challenge["nonce"].as_str().unwrap())
        .unwrap();
    let signature: Signature =
        signing_key.sign(&authentication_payload(&identity, &nonce).unwrap());
    socket
        .send(Message::Text(
            json!({
                "v": 4,
                "type": "auth.respond",
                "nickname": "Alice",
                "public_key": URL_SAFE_NO_PAD.encode(public_key),
                "signature": URL_SAFE_NO_PAD.encode(signature.to_bytes()),
            })
            .to_string()
            .into(),
        ))
        .await
        .unwrap();
    socket
        .send(Message::Text(
            json!({ "v": 4, "type": "contact.blocks.sync", "tacitus_ids": [] })
                .to_string()
                .into(),
        ))
        .await
        .unwrap();
    let ready: Value = serde_json::from_str(
        socket
            .next()
            .await
            .unwrap()
            .unwrap()
            .into_text()
            .unwrap()
            .as_str(),
    )
    .unwrap();

    // Then
    assert_eq!(challenge["type"], "auth.challenge");
    assert_eq!(challenge["v"], 4);
    assert_eq!(ready["type"], "auth.ready");
    assert_eq!(ready["nickname"], "alice");

    socket.close(None).await.unwrap();
    arresto.send(()).unwrap();
    server.await.unwrap();
    relay.arresta().await.unwrap();
    actor.await.unwrap();
}

#[tokio::test]
async fn un_burst_pre_autenticazione_viene_rifiutato_senza_bloccare_health() {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    // Given
    let (relay, actor) = avvia_relay_actor(32);
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let router = crea_router(
        relay.clone(),
        Configurazione {
            indirizzo: address,
            indirizzo_metriche: None,
            origini_pubbliche: vec!["http://localhost".into()],
            proxy_fidati: vec![],
            database_path: None,
            vapid: None,
            ice_stun_urls: vec![],
            turn: None,
            media_token_secret: None,
        },
    );
    let server = tokio::spawn(async move {
        axum::serve(
            listener,
            router.into_make_service_with_connect_info::<std::net::SocketAddr>(),
        )
        .await
        .unwrap();
    });
    let mut sockets = Vec::new();
    for _ in 0..8 {
        let mut request = format!("ws://{address}/ws").into_client_request().unwrap();
        request
            .headers_mut()
            .insert("origin", HeaderValue::from_static("http://localhost"));
        sockets.push(connect_async(request).await.unwrap().0);
    }
    // When
    let mut request = format!("ws://{address}/ws").into_client_request().unwrap();
    request
        .headers_mut()
        .insert("origin", HeaderValue::from_static("http://localhost"));
    let ninth = connect_async(request).await;
    // Then
    assert!(
        matches!(ninth, Err(tokio_tungstenite::tungstenite::Error::Http(ref response)) if response.status() == 429)
    );
    let mut health = tokio::net::TcpStream::connect(address).await.unwrap();
    health
        .write_all(b"GET /health HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n")
        .await
        .unwrap();
    let mut response = String::new();
    tokio::time::timeout(
        std::time::Duration::from_secs(1),
        health.read_to_string(&mut response),
    )
    .await
    .unwrap()
    .unwrap();
    assert!(response.starts_with("HTTP/1.1 200"));
    drop(sockets);
    server.abort();
    relay.arresta().await.unwrap();
    actor.await.unwrap();
}

#[tokio::test]
async fn chiudere_e_riaprire_non_aggira_il_limite_dei_tentativi_per_ip() {
    // Given
    let (relay, actor) = avvia_relay_actor(32);
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let router = crea_router(
        relay.clone(),
        Configurazione {
            indirizzo: address,
            indirizzo_metriche: None,
            origini_pubbliche: vec!["http://localhost".into()],
            proxy_fidati: vec![],
            database_path: None,
            vapid: None,
            ice_stun_urls: vec![],
            turn: None,
            media_token_secret: None,
        },
    );
    let server = tokio::spawn(async move {
        axum::serve(
            listener,
            router.into_make_service_with_connect_info::<std::net::SocketAddr>(),
        )
        .await
        .unwrap();
    });
    for _ in 0..120 {
        let mut request = format!("ws://{address}/ws").into_client_request().unwrap();
        request
            .headers_mut()
            .insert("origin", HeaderValue::from_static("http://localhost"));
        let (mut socket, _) = connect_async(request).await.unwrap();
        socket.next().await.unwrap().unwrap();
        socket.close(None).await.unwrap();
        while socket.next().await.is_some() {}
    }
    // When
    let mut request = format!("ws://{address}/ws").into_client_request().unwrap();
    request
        .headers_mut()
        .insert("origin", HeaderValue::from_static("http://localhost"));
    let result = connect_async(request).await;
    // Then
    assert!(
        matches!(result, Err(tokio_tungstenite::tungstenite::Error::Http(ref response)) if response.status() == 429)
    );
    server.abort();
    relay.arresta().await.unwrap();
    actor.await.unwrap();
}

#[tokio::test]
async fn il_limite_globale_pre_autenticazione_resiste_a_origini_distinte() {
    // Given
    let (relay, actor) = avvia_relay_actor(32);
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let router = crea_router(
        relay.clone(),
        Configurazione {
            indirizzo: address,
            indirizzo_metriche: None,
            origini_pubbliche: vec!["http://localhost".into()],
            proxy_fidati: vec![],
            database_path: None,
            vapid: None,
            ice_stun_urls: vec![],
            turn: None,
            media_token_secret: None,
        },
    );
    let server = tokio::spawn(async move {
        axum::serve(
            listener,
            router.into_make_service_with_connect_info::<std::net::SocketAddr>(),
        )
        .await
        .unwrap();
    });
    let mut sockets = Vec::new();
    for n in 0..=64 {
        let tcp = tokio::net::TcpSocket::new_v4().unwrap();
        tcp.bind(std::net::SocketAddr::from(([127, 0, 0, 2 + n / 8], 0)))
            .unwrap();
        let stream = tcp.connect(address).await.unwrap();
        let mut request = format!("ws://{address}/ws").into_client_request().unwrap();
        request
            .headers_mut()
            .insert("origin", HeaderValue::from_static("http://localhost"));
        // When
        let result = tokio_tungstenite::client_async(request, stream).await;
        // Then
        if n == 64 {
            assert!(
                matches!(result, Err(tokio_tungstenite::tungstenite::Error::Http(ref response)) if response.status() == 503)
            );
        } else {
            sockets.push(result.unwrap().0);
        }
    }
    drop(sockets);
    server.abort();
    relay.arresta().await.unwrap();
    actor.await.unwrap();
}

#[tokio::test]
async fn un_proxy_esplicitamente_fidato_separa_i_limiti_dei_client() {
    // Given
    let (relay, actor) = avvia_relay_actor(32);
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let router = crea_router(
        relay.clone(),
        Configurazione {
            indirizzo: address,
            indirizzo_metriche: None,
            origini_pubbliche: vec!["http://localhost".into()],
            proxy_fidati: vec!["127.0.0.1".parse().unwrap()],
            database_path: None,
            vapid: None,
            ice_stun_urls: vec![],
            turn: None,
            media_token_secret: None,
        },
    );
    let server = tokio::spawn(async move {
        axum::serve(
            listener,
            router.into_make_service_with_connect_info::<std::net::SocketAddr>(),
        )
        .await
        .unwrap();
    });
    let mut sockets = Vec::new();
    // When / Then
    for n in 0..16 {
        let mut request = format!("ws://{address}/ws").into_client_request().unwrap();
        request
            .headers_mut()
            .insert("origin", HeaderValue::from_static("http://localhost"));
        request.headers_mut().insert(
            "x-forwarded-for",
            HeaderValue::from_str(if n < 8 { "192.0.2.1" } else { "192.0.2.2" }).unwrap(),
        );
        sockets.push(connect_async(request).await.unwrap().0);
    }
    drop(sockets);
    server.abort();
    relay.arresta().await.unwrap();
    actor.await.unwrap();
}

async fn connetti_e_autentica(
    address: std::net::SocketAddr,
    nickname: &str,
    seed: u8,
    features: Option<Vec<&str>>,
    blocks: Vec<&str>,
) -> (
    tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>,
    SigningKey,
    IdentityDocument,
) {
    let mut request = format!("ws://{address}/ws").into_client_request().unwrap();
    request
        .headers_mut()
        .insert("origin", HeaderValue::from_static("http://localhost"));
    let (mut socket, _) = connect_async(request).await.unwrap();
    let signing_key = SigningKey::from_bytes((&[seed; 32]).into()).unwrap();
    let public_key = signing_key
        .verifying_key()
        .to_sec1_point(false)
        .as_bytes()
        .to_vec();
    let identity = IdentityDocument::new(nickname, public_key.clone()).unwrap();
    let challenge: Value = serde_json::from_str(
        socket
            .next()
            .await
            .unwrap()
            .unwrap()
            .into_text()
            .unwrap()
            .as_str(),
    )
    .unwrap();
    let nonce = URL_SAFE_NO_PAD
        .decode(challenge["nonce"].as_str().unwrap())
        .unwrap();
    let signature: Signature =
        signing_key.sign(&authentication_payload(&identity, &nonce).unwrap());
    let mut respond = json!({
        "v": 4,
        "type": "auth.respond",
        "nickname": nickname,
        "public_key": URL_SAFE_NO_PAD.encode(&public_key),
        "signature": URL_SAFE_NO_PAD.encode(signature.to_bytes()),
    });
    if let Some(features) = features {
        respond["features"] = json!(features);
    }
    socket
        .send(Message::Text(respond.to_string().into()))
        .await
        .unwrap();
    socket
        .send(Message::Text(
            json!({ "v": 4, "type": "contact.blocks.sync", "tacitus_ids": blocks })
                .to_string()
                .into(),
        ))
        .await
        .unwrap();
    let ready: Value = serde_json::from_str(
        socket
            .next()
            .await
            .unwrap()
            .unwrap()
            .into_text()
            .unwrap()
            .as_str(),
    )
    .unwrap();
    assert_eq!(ready["type"], "auth.ready");
    (socket, signing_key, identity)
}

async fn leggi_frame(
    socket: &mut tokio_tungstenite::WebSocketStream<
        tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>,
    >,
) -> Value {
    let text = tokio::time::timeout(std::time::Duration::from_secs(2), socket.next())
        .await
        .unwrap()
        .unwrap()
        .unwrap()
        .into_text()
        .unwrap();
    serde_json::from_str(text.as_str()).unwrap()
}

#[tokio::test]
async fn negoziazione_capability_tra_1_4_0_e_2_0_0_preserva_retrocompatibilita() {
    // Given
    let (relay, actor) = avvia_relay_actor(32);
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let router = crea_router(
        relay.clone(),
        Configurazione {
            indirizzo: address,
            indirizzo_metriche: None,
            origini_pubbliche: vec!["http://localhost".into()],
            proxy_fidati: vec![],
            database_path: None,
            vapid: None,
            ice_stun_urls: vec![],
            turn: None,
            media_token_secret: None,
        },
    );
    let server = tokio::spawn(async move {
        axum::serve(
            listener,
            router.into_make_service_with_connect_info::<std::net::SocketAddr>(),
        )
        .await
        .unwrap();
    });
    let (mut legacy_socket, _, legacy_id) =
        connetti_e_autentica(address, "alice", 61, None, vec![]).await;
    let (mut modern_socket, _, modern_id) = connetti_e_autentica(
        address,
        "bob",
        62,
        Some(vec!["reconnect_receipt", "groups"]),
        vec![],
    )
    .await;

    // When
    legacy_socket
        .send(Message::Text(
            json!({
                "v": 4,
                "type": "contact.add",
                "request_id": "r1",
                "tacitus_id": tacitus_protocol::format_tacitus_id(modern_id.id()),
            })
            .to_string()
            .into(),
        ))
        .await
        .unwrap();
    let pending = leggi_frame(&mut legacy_socket).await;
    assert_eq!(pending["type"], "contact.pending");

    modern_socket
        .send(Message::Text(
            json!({
                "v": 4,
                "type": "contact.add",
                "request_id": "r2",
                "tacitus_id": tacitus_protocol::format_tacitus_id(legacy_id.id()),
            })
            .to_string()
            .into(),
        ))
        .await
        .unwrap();
    let legacy_matched = leggi_frame(&mut legacy_socket).await;
    let modern_matched = leggi_frame(&mut modern_socket).await;

    // Then: 2.0.0 peer receives no peer_features (empty omitted) for 1.4.0 peer; 1.4.0 receives peer_features (ignored by 1.4.0 client)
    assert_eq!(legacy_matched["type"], "contact.matched");
    assert_eq!(
        legacy_matched["peer_features"],
        json!(["reconnect_receipt", "groups"])
    );
    assert_eq!(modern_matched["type"], "contact.matched");
    assert!(modern_matched.get("peer_features").is_none());

    server.abort();
    relay.arresta().await.unwrap();
    actor.await.unwrap();
}

#[tokio::test]
async fn contact_reconnect_sync_riattiva_contatti_salta_bloccati_e_limita_una_volta_per_sessione() {
    use tacitus_protocol::{format_tacitus_id, reconnect_receipt_payload};

    // Given
    let (relay, actor) = avvia_relay_actor(32);
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let router = crea_router(
        relay.clone(),
        Configurazione {
            indirizzo: address,
            indirizzo_metriche: None,
            origini_pubbliche: vec!["http://localhost".into()],
            proxy_fidati: vec![],
            database_path: None,
            vapid: None,
            ice_stun_urls: vec![],
            turn: None,
            media_token_secret: None,
        },
    );
    let server = tokio::spawn(async move {
        axum::serve(
            listener,
            router.into_make_service_with_connect_info::<std::net::SocketAddr>(),
        )
        .await
        .unwrap();
    });
    let (mut alice_socket, alice_key, alice_doc) = connetti_e_autentica(
        address,
        "alice",
        71,
        Some(vec!["reconnect_receipt", "groups"]),
        vec![],
    )
    .await;
    let alice_tid = format_tacitus_id(alice_doc.id());
    let (bob_socket, bob_key, bob_doc) = connetti_e_autentica(
        address,
        "bob",
        72,
        Some(vec!["reconnect_receipt"]),
        vec![&alice_tid],
    )
    .await;
    let (mut carol_socket, carol_key, carol_doc) = connetti_e_autentica(
        address,
        "carol",
        73,
        Some(vec!["reconnect_receipt"]),
        vec![],
    )
    .await;

    let bob_sig: Signature =
        bob_key.sign(&reconnect_receipt_payload(alice_doc.id(), bob_doc.id()).unwrap());
    let carol_sig: Signature =
        carol_key.sign(&reconnect_receipt_payload(alice_doc.id(), carol_doc.id()).unwrap());
    let alice_self_sig: Signature =
        alice_key.sign(&reconnect_receipt_payload(carol_doc.id(), alice_doc.id()).unwrap());

    // When: Alice sends contact.reconnect.sync with Bob (blocked), invalid, self, and Carol (valid)
    alice_socket
        .send(Message::Text(
            json!({
                "v": 4,
                "type": "contact.reconnect.sync",
                "request_id": "sync-a1",
                "contacts": [
                    {
                        "tacitus_id": format_tacitus_id(bob_doc.id()),
                        "nickname": "bob",
                        "public_key": URL_SAFE_NO_PAD.encode(bob_doc.public_key()),
                        "signature": URL_SAFE_NO_PAD.encode(bob_sig.to_bytes()),
                    },
                    {
                        "tacitus_id": format_tacitus_id(carol_doc.id()),
                        "nickname": "carol",
                        "public_key": URL_SAFE_NO_PAD.encode(carol_doc.public_key()),
                        "signature": URL_SAFE_NO_PAD.encode(bob_sig.to_bytes()),
                    },
                    {
                        "tacitus_id": alice_tid,
                        "nickname": "alice",
                        "public_key": URL_SAFE_NO_PAD.encode(alice_doc.public_key()),
                        "signature": URL_SAFE_NO_PAD.encode(alice_self_sig.to_bytes()),
                    },
                    {
                        "tacitus_id": format_tacitus_id(carol_doc.id()),
                        "nickname": "carol",
                        "public_key": URL_SAFE_NO_PAD.encode(carol_doc.public_key()),
                        "signature": URL_SAFE_NO_PAD.encode(carol_sig.to_bytes()),
                    },
                ],
            })
            .to_string()
            .into(),
        ))
        .await
        .unwrap();

    // Then: Carol pending (no request_id) + synced ack; zero error frames
    let f1 = leggi_frame(&mut alice_socket).await;
    let f2 = leggi_frame(&mut alice_socket).await;
    assert_eq!(f1["type"], "contact.pending");
    assert!(f1.get("request_id").is_none());
    assert_eq!(f1["tacitus_id"], format_tacitus_id(carol_doc.id()));
    assert_eq!(f2["type"], "contact.reconnect.synced");
    assert_eq!(f2["request_id"], "sync-a1");

    // When: Carol sends contact.reconnect.sync with Alice's valid receipt
    let alice_for_carol_sig: Signature =
        alice_key.sign(&reconnect_receipt_payload(carol_doc.id(), alice_doc.id()).unwrap());
    carol_socket
        .send(Message::Text(
            json!({
                "v": 4,
                "type": "contact.reconnect.sync",
                "request_id": "sync-c1",
                "contacts": [{
                    "tacitus_id": format_tacitus_id(alice_doc.id()),
                    "nickname": "alice",
                    "public_key": URL_SAFE_NO_PAD.encode(alice_doc.public_key()),
                    "signature": URL_SAFE_NO_PAD.encode(alice_for_carol_sig.to_bytes()),
                }],
            })
            .to_string()
            .into(),
        ))
        .await
        .unwrap();

    let alice_matched = leggi_frame(&mut alice_socket).await;
    let carol_matched = leggi_frame(&mut carol_socket).await;
    let carol_synced = leggi_frame(&mut carol_socket).await;
    assert_eq!(alice_matched["type"], "contact.matched");
    assert_eq!(alice_matched["peer_features"], json!(["reconnect_receipt"]));
    assert_eq!(carol_matched["type"], "contact.matched");
    assert_eq!(
        carol_matched["peer_features"],
        json!(["reconnect_receipt", "groups"])
    );
    assert_eq!(carol_synced["type"], "contact.reconnect.synced");

    // Re-sending an already-synced contact ID across multiple frames is 100% idempotent
    // even when raw entry counts exceed 64 across the session.
    let carol_entry = json!({
        "tacitus_id": format_tacitus_id(carol_doc.id()),
        "nickname": "carol",
        "public_key": URL_SAFE_NO_PAD.encode(carol_doc.public_key()),
        "signature": URL_SAFE_NO_PAD.encode(carol_sig.to_bytes()),
    });
    for (req_id, batch) in [
        ("sync-a2", vec![carol_entry.clone()]),
        ("sync-a2-repeat-1", vec![carol_entry.clone(); 40]),
        ("sync-a2-repeat-2", vec![carol_entry.clone(); 40]),
    ] {
        alice_socket
            .send(Message::Text(
                json!({
                    "v": 4,
                    "type": "contact.reconnect.sync",
                    "request_id": req_id,
                    "contacts": batch,
                })
                .to_string()
                .into(),
            ))
            .await
            .unwrap();
        let synced = leggi_frame(&mut alice_socket).await;
        assert_eq!(synced["type"], "contact.reconnect.synced");
        assert_eq!(synced["request_id"], req_id);
    }

    // Fill the remaining 61 distinct contact slots (3 from sync-a1 + 61 new = 64 max) -> succeeds!
    let distinct_entry = |idx: u8| {
        let mut seed = [0xA5_u8; 32];
        seed[0] = idx + 1;
        let peer_key = SigningKey::from_bytes((&seed).into()).unwrap();
        let peer_pk = peer_key
            .verifying_key()
            .to_sec1_point(false)
            .as_bytes()
            .to_vec();
        let peer_nick = format!("peer_{idx:02}");
        let peer_doc = IdentityDocument::new(&peer_nick, peer_pk).unwrap();
        let peer_sig: Signature =
            peer_key.sign(&reconnect_receipt_payload(alice_doc.id(), peer_doc.id()).unwrap());
        json!({
            "tacitus_id": format_tacitus_id(peer_doc.id()),
            "nickname": peer_nick,
            "public_key": URL_SAFE_NO_PAD.encode(peer_doc.public_key()),
            "signature": URL_SAFE_NO_PAD.encode(peer_sig.to_bytes()),
        })
    };
    let fill_batch: Vec<Value> = (0..61_u8).map(distinct_entry).collect();
    alice_socket
        .send(Message::Text(
            json!({
                "v": 4,
                "type": "contact.reconnect.sync",
                "request_id": "sync-a-fill-64",
                "contacts": fill_batch,
            })
            .to_string()
            .into(),
        ))
        .await
        .unwrap();
    for _ in 0..61 {
        let pending = leggi_frame(&mut alice_socket).await;
        assert_eq!(pending["type"], "contact.pending");
    }
    let filled_synced = leggi_frame(&mut alice_socket).await;
    assert_eq!(filled_synced["type"], "contact.reconnect.synced");
    assert_eq!(filled_synced["request_id"], "sync-a-fill-64");

    // At 64/64 distinct contacts, re-syncing an already-synced contact ID STILL succeeds idempotently!
    alice_socket
        .send(Message::Text(
            json!({
                "v": 4,
                "type": "contact.reconnect.sync",
                "request_id": "sync-a-at-cap-idempotent",
                "contacts": [carol_entry],
            })
            .to_string()
            .into(),
        ))
        .await
        .unwrap();
    let at_cap_synced = leggi_frame(&mut alice_socket).await;
    assert_eq!(at_cap_synced["type"], "contact.reconnect.synced");
    assert_eq!(at_cap_synced["request_id"], "sync-a-at-cap-idempotent");

    // Submitting a 65th distinct contact ID across frames on the same session -> invalid_request
    alice_socket
        .send(Message::Text(
            json!({
                "v": 4,
                "type": "contact.reconnect.sync",
                "request_id": "sync-a-budget-overflow",
                "contacts": [distinct_entry(61)],
            })
            .to_string()
            .into(),
        ))
        .await
        .unwrap();
    let budget_err = leggi_frame(&mut alice_socket).await;
    assert_eq!(budget_err["type"], "error");
    assert_eq!(budget_err["request_id"], "sync-a-budget-overflow");
    assert_eq!(budget_err["code"], "invalid_request");

    // Reconnecting opens a new session; >64 rejects as invalid_request, then valid sync succeeds
    alice_socket.close(None).await.unwrap();
    let (mut alice_socket_2, _, _) = connetti_e_autentica(
        address,
        "alice",
        71,
        Some(vec!["reconnect_receipt", "groups"]),
        vec![],
    )
    .await;
    // Alice already has an active relation with Carol (grace period snapshot was sent on auth.ready)
    let snapshot_carol = leggi_frame(&mut alice_socket_2).await;
    assert_eq!(snapshot_carol["type"], "contact.matched");
    assert_eq!(
        snapshot_carol["peer_features"],
        json!(["reconnect_receipt"])
    );
    let overflow_entry = json!({
        "tacitus_id": format_tacitus_id(carol_doc.id()),
        "nickname": "carol",
        "public_key": URL_SAFE_NO_PAD.encode(carol_doc.public_key()),
        "signature": URL_SAFE_NO_PAD.encode(carol_sig.to_bytes()),
    });
    alice_socket_2
        .send(Message::Text(
            json!({
                "v": 4,
                "type": "contact.reconnect.sync",
                "request_id": "sync-over",
                "contacts": vec![overflow_entry; 65],
            })
            .to_string()
            .into(),
        ))
        .await
        .unwrap();
    let over_err = leggi_frame(&mut alice_socket_2).await;
    assert_eq!(over_err["type"], "error");
    assert_eq!(over_err["code"], "invalid_request");

    alice_socket_2
        .send(Message::Text(
            json!({
                "v": 4,
                "type": "contact.reconnect.sync",
                "request_id": "sync-a3",
                "contacts": [],
            })
            .to_string()
            .into(),
        ))
        .await
        .unwrap();
    let synced_2 = leggi_frame(&mut alice_socket_2).await;
    assert_eq!(synced_2["type"], "contact.reconnect.synced");
    assert_eq!(synced_2["request_id"], "sync-a3");

    drop(bob_socket);
    server.abort();
    relay.arresta().await.unwrap();
    actor.await.unwrap();
}

#[tokio::test]
async fn contact_reconnect_sync_prima_di_auth_ready_e_rifiutato() {
    // Given
    let (relay, actor) = avvia_relay_actor(32);
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let router = crea_router(
        relay.clone(),
        Configurazione {
            indirizzo: address,
            indirizzo_metriche: None,
            origini_pubbliche: vec!["http://localhost".into()],
            proxy_fidati: vec![],
            database_path: None,
            vapid: None,
            ice_stun_urls: vec![],
            turn: None,
            media_token_secret: None,
        },
    );
    let server = tokio::spawn(async move {
        axum::serve(
            listener,
            router.into_make_service_with_connect_info::<std::net::SocketAddr>(),
        )
        .await
        .unwrap();
    });
    let mut request = format!("ws://{address}/ws").into_client_request().unwrap();
    request
        .headers_mut()
        .insert("origin", HeaderValue::from_static("http://localhost"));
    let (mut socket, _) = connect_async(request).await.unwrap();
    let key = SigningKey::from_bytes((&[81_u8; 32]).into()).unwrap();
    let pk = key.verifying_key().to_sec1_point(false).as_bytes().to_vec();
    let identity = IdentityDocument::new("alice", pk.clone()).unwrap();
    let challenge = leggi_frame(&mut socket).await;
    let nonce = URL_SAFE_NO_PAD
        .decode(challenge["nonce"].as_str().unwrap())
        .unwrap();
    let sig: Signature = key.sign(&authentication_payload(&identity, &nonce).unwrap());
    socket
        .send(Message::Text(
            json!({
                "v": 4,
                "type": "auth.respond",
                "nickname": "alice",
                "public_key": URL_SAFE_NO_PAD.encode(&pk),
                "signature": URL_SAFE_NO_PAD.encode(sig.to_bytes()),
            })
            .to_string()
            .into(),
        ))
        .await
        .unwrap();

    // When: send contact.reconnect.sync instead of contact.blocks.sync before auth.ready
    socket
        .send(Message::Text(
            json!({
                "v": 4,
                "type": "contact.reconnect.sync",
                "request_id": "pre-auth",
                "contacts": [],
            })
            .to_string()
            .into(),
        ))
        .await
        .unwrap();
    let err = leggi_frame(&mut socket).await;

    // Then
    assert_eq!(err["type"], "error");
    assert_eq!(err["code"], "invalid_request");

    server.abort();
    relay.arresta().await.unwrap();
    actor.await.unwrap();
}
