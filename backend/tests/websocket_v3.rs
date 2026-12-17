use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use futures_util::{SinkExt, StreamExt};
use serde_json::{Value, json};
use tacitus_backend::{
    application::ports::coordinatore_relay::CoordinatoreRelay,
    infrastructure::{
        actors::avvia_relay_actor, configurazione::Configurazione, websocket::crea_router,
    },
};
use tacitus_protocol::{HybridSigningKey, IdentityDocument, authentication_payload};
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
    let signing_key = HybridSigningKey::from_parts([7_u8; 32], [107_u8; 32]).unwrap();
    let public_key = signing_key.public_key().unwrap();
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
    let signature = signing_key
        .sign(&authentication_payload(&identity, &nonce).unwrap())
        .unwrap();
    socket
        .send(Message::Text(
            json!({
                "v": 5,
                "type": "auth.respond",
                "nickname": "Alice",
                "public_key": URL_SAFE_NO_PAD.encode(public_key),
                "signature": URL_SAFE_NO_PAD.encode(&signature),
            })
            .to_string()
            .into(),
        ))
        .await
        .unwrap();
    socket
        .send(Message::Text(
            json!({ "v": 5, "type": "contact.blocks.sync", "tacitus_ids": [] })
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
    assert_eq!(challenge["v"], 5);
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
    HybridSigningKey,
    IdentityDocument,
) {
    let mut request = format!("ws://{address}/ws").into_client_request().unwrap();
    request
        .headers_mut()
        .insert("origin", HeaderValue::from_static("http://localhost"));
    let (mut socket, _) = connect_async(request).await.unwrap();
    let signing_key =
        HybridSigningKey::from_parts([seed; 32], [seed.wrapping_add(100); 32]).unwrap();
    let public_key = signing_key.public_key().unwrap();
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
    let signature = signing_key
        .sign(&authentication_payload(&identity, &nonce).unwrap())
        .unwrap();
    let mut respond = json!({
        "v": 5,
        "type": "auth.respond",
        "nickname": nickname,
        "public_key": URL_SAFE_NO_PAD.encode(&public_key),
        "signature": URL_SAFE_NO_PAD.encode(&signature),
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
            json!({ "v": 5, "type": "contact.blocks.sync", "tacitus_ids": blocks })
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
                "v": 5,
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
                "v": 5,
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

    let bob_sig = bob_key
        .sign(&reconnect_receipt_payload(alice_doc.id(), bob_doc.id()).unwrap())
        .unwrap();
    let carol_sig = carol_key
        .sign(&reconnect_receipt_payload(alice_doc.id(), carol_doc.id()).unwrap())
        .unwrap();
    let alice_self_sig = alice_key
        .sign(&reconnect_receipt_payload(carol_doc.id(), alice_doc.id()).unwrap())
        .unwrap();

    // When: Alice sends contact.reconnect.sync with Bob (blocked), invalid, self, and Carol (valid)
    alice_socket
        .send(Message::Text(
            json!({
                "v": 5,
                "type": "contact.reconnect.sync",
                "request_id": "sync-a1",
                "contacts": [
                    {
                        "tacitus_id": format_tacitus_id(bob_doc.id()),
                        "nickname": "bob",
                        "public_key": URL_SAFE_NO_PAD.encode(bob_doc.public_key()),
                        "signature": URL_SAFE_NO_PAD.encode(&bob_sig),
                    },
                    {
                        "tacitus_id": format_tacitus_id(carol_doc.id()),
                        "nickname": "carol",
                        "public_key": URL_SAFE_NO_PAD.encode(carol_doc.public_key()),
                        "signature": URL_SAFE_NO_PAD.encode(&bob_sig),
                    },
                    {
                        "tacitus_id": alice_tid,
                        "nickname": "alice",
                        "public_key": URL_SAFE_NO_PAD.encode(alice_doc.public_key()),
                        "signature": URL_SAFE_NO_PAD.encode(&alice_self_sig),
                    },
                    {
                        "tacitus_id": format_tacitus_id(carol_doc.id()),
                        "nickname": "carol",
                        "public_key": URL_SAFE_NO_PAD.encode(carol_doc.public_key()),
                        "signature": URL_SAFE_NO_PAD.encode(&carol_sig),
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
    let alice_for_carol_sig = alice_key
        .sign(&reconnect_receipt_payload(carol_doc.id(), alice_doc.id()).unwrap())
        .unwrap();
    carol_socket
        .send(Message::Text(
            json!({
                "v": 5,
                "type": "contact.reconnect.sync",
                "request_id": "sync-c1",
                "contacts": [{
                    "tacitus_id": format_tacitus_id(alice_doc.id()),
                    "nickname": "alice",
                    "public_key": URL_SAFE_NO_PAD.encode(alice_doc.public_key()),
                    "signature": URL_SAFE_NO_PAD.encode(&alice_for_carol_sig),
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

    // Re-sending an already-synced contact ID across multiple frames (up to 8 per frame) is 100% idempotent.
    let carol_entry = json!({
        "tacitus_id": format_tacitus_id(carol_doc.id()),
        "nickname": "carol",
        "public_key": URL_SAFE_NO_PAD.encode(carol_doc.public_key()),
        "signature": URL_SAFE_NO_PAD.encode(&carol_sig),
    });
    for (req_id, batch) in [
        ("sync-a2", vec![carol_entry.clone()]),
        ("sync-a2-repeat-1", vec![carol_entry.clone(); 8]),
        ("sync-a2-repeat-2", vec![carol_entry.clone(); 8]),
    ] {
        alice_socket
            .send(Message::Text(
                json!({
                    "v": 5,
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

    // Fill the remaining 61 distinct contact slots across 8-entry frames (3 from sync-a1 + 61 new = 64 max) -> succeeds!
    let distinct_entry = |idx: u8| {
        let mut seed = [0xA5_u8; 32];
        seed[0] = idx + 1;
        let mut ml_seed = [0x5A_u8; 32];
        ml_seed[0] = idx + 1;
        let peer_key = HybridSigningKey::from_parts(seed, ml_seed).unwrap();
        let peer_pk = peer_key.public_key().unwrap();
        let peer_nick = format!("peer_{idx:02}");
        let peer_doc = IdentityDocument::new(&peer_nick, peer_pk).unwrap();
        let peer_sig = peer_key
            .sign(&reconnect_receipt_payload(alice_doc.id(), peer_doc.id()).unwrap())
            .unwrap();
        json!({
            "tacitus_id": format_tacitus_id(peer_doc.id()),
            "nickname": peer_nick,
            "public_key": URL_SAFE_NO_PAD.encode(peer_doc.public_key()),
            "signature": URL_SAFE_NO_PAD.encode(&peer_sig),
        })
    };
    let fill_batch: Vec<Value> = (0..61_u8).map(distinct_entry).collect();
    for (chunk_idx, chunk) in fill_batch.chunks(8).enumerate() {
        let req_id = format!("sync-a-fill-{chunk_idx}");
        alice_socket
            .send(Message::Text(
                json!({
                    "v": 5,
                    "type": "contact.reconnect.sync",
                    "request_id": req_id,
                    "contacts": chunk,
                })
                .to_string()
                .into(),
            ))
            .await
            .unwrap();
        for _ in 0..chunk.len() {
            let pending = leggi_frame(&mut alice_socket).await;
            assert_eq!(pending["type"], "contact.pending");
        }
        let filled_synced = leggi_frame(&mut alice_socket).await;
        assert_eq!(filled_synced["type"], "contact.reconnect.synced");
        assert_eq!(filled_synced["request_id"], req_id);
    }

    // At 64/64 distinct contacts, re-syncing an already-synced contact ID STILL succeeds idempotently!
    alice_socket
        .send(Message::Text(
            json!({
                "v": 5,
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
                "v": 5,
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

    // Reconnecting opens a new session; >8 per frame rejects as invalid_request, then valid sync succeeds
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
        "signature": URL_SAFE_NO_PAD.encode(&carol_sig),
    });
    alice_socket_2
        .send(Message::Text(
            json!({
                "v": 5,
                "type": "contact.reconnect.sync",
                "request_id": "sync-over",
                "contacts": vec![overflow_entry; 9],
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
                "v": 5,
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
    let key = HybridSigningKey::from_parts([81_u8; 32], [181_u8; 32]).unwrap();
    let pk = key.public_key().unwrap();
    let identity = IdentityDocument::new("alice", pk.clone()).unwrap();
    let challenge = leggi_frame(&mut socket).await;
    let nonce = URL_SAFE_NO_PAD
        .decode(challenge["nonce"].as_str().unwrap())
        .unwrap();
    let sig = key
        .sign(&authentication_payload(&identity, &nonce).unwrap())
        .unwrap();
    socket
        .send(Message::Text(
            json!({
                "v": 5,
                "type": "auth.respond",
                "nickname": "alice",
                "public_key": URL_SAFE_NO_PAD.encode(&pk),
                "signature": URL_SAFE_NO_PAD.encode(&sig),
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
                "v": 5,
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

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn verifica_pq_concorrente_non_blocca_instradamento_di_sessioni_sorelle() {
    use tacitus_protocol::{format_tacitus_id, reconnect_receipt_payload};

    // Given: multi-thread server with Alice+Bob matched for live messaging and Carol submitting an 8-sig ML-DSA-65 batch
    let (relay, actor) = avvia_relay_actor(64);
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

    let (mut alice_ws, _, alice_doc) = connetti_e_autentica(
        address,
        "alice",
        91,
        Some(vec!["reconnect_receipt"]),
        vec![],
    )
    .await;
    let (mut bob_ws, _, bob_doc) =
        connetti_e_autentica(address, "bob", 92, Some(vec!["reconnect_receipt"]), vec![]).await;
    let (mut carol_ws, _, carol_doc) = connetti_e_autentica(
        address,
        "carol",
        93,
        Some(vec!["reconnect_receipt"]),
        vec![],
    )
    .await;

    let alice_tid = format_tacitus_id(alice_doc.id());
    let bob_tid = format_tacitus_id(bob_doc.id());

    alice_ws
        .send(Message::Text(
            json!({ "v": 5, "type": "contact.add", "request_id": "m1", "tacitus_id": bob_tid })
                .to_string()
                .into(),
        ))
        .await
        .unwrap();
    let _ = leggi_frame(&mut alice_ws).await;
    bob_ws
        .send(Message::Text(
            json!({ "v": 5, "type": "contact.add", "request_id": "m2", "tacitus_id": alice_tid })
                .to_string()
                .into(),
        ))
        .await
        .unwrap();
    assert_eq!(leggi_frame(&mut alice_ws).await["type"], "contact.matched");
    assert_eq!(leggi_frame(&mut bob_ws).await["type"], "contact.matched");

    // Pre-build an 8-signature Suite 0x05 ML-DSA-65 + P-256 reconnect batch for Carol (> 4 triggers spawn_blocking)
    let batch: Vec<Value> = (0..8_u8)
        .map(|i| {
            let k = HybridSigningKey::from_parts([0xC0 + i; 32], [0xD0 + i; 32]).unwrap();
            let pk = k.public_key().unwrap();
            let nick = format!("pqpeer_{i}");
            let doc = IdentityDocument::new(&nick, pk).unwrap();
            let sig = k
                .sign(&reconnect_receipt_payload(carol_doc.id(), doc.id()).unwrap())
                .unwrap();
            json!({
                "tacitus_id": format_tacitus_id(doc.id()),
                "nickname": nick,
                "public_key": URL_SAFE_NO_PAD.encode(doc.public_key()),
                "signature": URL_SAFE_NO_PAD.encode(&sig),
            })
        })
        .collect();

    // When: Carol fires 4 back-to-back 8-sig PQ batches concurrently while Alice routes a 60 KiB PQ message to Bob
    let carol_task = tokio::spawn(async move {
        for round in 0..4 {
            carol_ws
                .send(Message::Text(
                    json!({
                        "v": 5,
                        "type": "contact.reconnect.sync",
                        "request_id": format!("pq-batch-{round}"),
                        "contacts": batch,
                    })
                    .to_string()
                    .into(),
                ))
                .await
                .unwrap();
            loop {
                let frame = leggi_frame(&mut carol_ws).await;
                if frame["type"] == "contact.reconnect.synced" {
                    break;
                }
            }
        }
    });

    let large_pq_body = "q".repeat(60 * 1024);
    alice_ws
        .send(Message::Text(
            json!({
                "v": 5,
                "type": "message.send",
                "request_id": "live-60k",
                "to_id": bob_tid,
                "body": large_pq_body,
            })
            .to_string()
            .into(),
        ))
        .await
        .unwrap();
    let recv = leggi_frame(&mut bob_ws).await;
    let ack = leggi_frame(&mut alice_ws).await;
    carol_task.await.unwrap();

    // Then: Bob receives the 60 KiB PQ message cleanly and Carol's concurrent PQ batches finish without stalling
    assert_eq!(recv["type"], "message.received");
    assert_eq!(recv["body"].as_str().unwrap().len(), 60 * 1024);
    assert_eq!(ack["type"], "message.sent");

    server.abort();
    relay.arresta().await.unwrap();
    actor.await.unwrap();
}
