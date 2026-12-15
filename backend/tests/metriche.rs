use std::net::SocketAddr;

use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use futures_util::{SinkExt, StreamExt};
use p256::ecdsa::{Signature, SigningKey, signature::Signer};
use serde_json::{Value, json};
use tacitus_backend::{
    application::{
        ports::coordinatore_relay::{CoordinatoreRelay, ErroreCoordinatore, RegistrazioneSessione},
        relay::{ComandoRelay, ErroreRelay},
    },
    domain::{
        gruppi::GroupId,
        identita::{IdentitaAutenticata, TacitusId},
        relay::{CorpoCifrato, RichiestaId, TipoPayload},
        sessioni::SessionId,
    },
    infrastructure::{
        actors::{avvia_relay_actor_con_metriche, nuovo_canale_sessione},
        configurazione::Configurazione,
        osservabilita::{Metriche, crea_router_metriche},
        websocket::crea_router_con_metriche,
    },
};
use tacitus_protocol::{
    IdentityDocument, authentication_payload, format_group_id, format_tacitus_id,
    group_member_payload, reconnect_receipt_payload,
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    sync::oneshot,
};
use tokio_tungstenite::{
    WebSocketStream, connect_async,
    tungstenite::{Message, client::IntoClientRequest, http::HeaderValue},
};

type WsStream = WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>;

async fn http_get(addr: SocketAddr, path: &str) -> (u16, String, String) {
    let mut stream = TcpStream::connect(addr).await.unwrap();
    let request = format!("GET {path} HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n");
    stream.write_all(request.as_bytes()).await.unwrap();
    let mut raw = String::new();
    tokio::time::timeout(
        std::time::Duration::from_secs(2),
        stream.read_to_string(&mut raw),
    )
    .await
    .unwrap()
    .unwrap();
    let (headers, body) = raw.split_once("\r\n\r\n").unwrap();
    let status = headers
        .lines()
        .next()
        .unwrap()
        .split_whitespace()
        .nth(1)
        .unwrap()
        .parse::<u16>()
        .unwrap();
    (status, headers.to_owned(), body.to_owned())
}

fn metric_value(body: &str, line_prefix: &str) -> Option<f64> {
    body.lines().find_map(|line| {
        if line.starts_with('#') {
            return None;
        }
        let (metric, value) = line.rsplit_once(' ')?;
        if metric == line_prefix {
            value.parse::<f64>().ok()
        } else {
            None
        }
    })
}

fn identity_for(seed: u8, nickname: &str) -> (SigningKey, IdentityDocument) {
    let key = SigningKey::from_bytes((&[seed; 32]).into()).unwrap();
    let pk = key.verifying_key().to_sec1_point(false).as_bytes().to_vec();
    let doc = IdentityDocument::new(nickname, pk).unwrap();
    (key, doc)
}

async fn connect_ws(address: SocketAddr, origin: &str) -> WsStream {
    let mut request = format!("ws://{address}/ws").into_client_request().unwrap();
    request
        .headers_mut()
        .insert("origin", HeaderValue::from_str(origin).unwrap());
    connect_async(request).await.unwrap().0
}

async fn read_frame(socket: &mut WsStream) -> Value {
    loop {
        let msg = tokio::time::timeout(std::time::Duration::from_secs(2), socket.next())
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        if let Message::Text(text) = msg {
            return serde_json::from_str(text.as_str()).unwrap();
        }
    }
}

async fn send_json(socket: &mut WsStream, value: Value) {
    socket
        .send(Message::Text(value.to_string().into()))
        .await
        .unwrap();
}

async fn connect_auth(
    address: SocketAddr,
    nickname: &str,
    seed: u8,
) -> (WsStream, SigningKey, IdentityDocument) {
    let mut socket = connect_ws(address, "http://localhost").await;
    let (key, doc) = identity_for(seed, nickname);
    let challenge = read_frame(&mut socket).await;
    assert_eq!(challenge["type"], "auth.challenge");
    let nonce = URL_SAFE_NO_PAD
        .decode(challenge["nonce"].as_str().unwrap())
        .unwrap();
    let sig: Signature = key.sign(&authentication_payload(&doc, &nonce).unwrap());
    send_json(
        &mut socket,
        json!({
            "v": 4,
            "type": "auth.respond",
            "nickname": nickname,
            "public_key": URL_SAFE_NO_PAD.encode(doc.public_key()),
            "signature": URL_SAFE_NO_PAD.encode(sig.to_bytes()),
            "features": ["reconnect_receipt", "groups"],
        }),
    )
    .await;
    send_json(
        &mut socket,
        json!({ "v": 4, "type": "contact.blocks.sync", "tacitus_ids": [] }),
    )
    .await;
    let ready = read_frame(&mut socket).await;
    assert_eq!(ready["type"], "auth.ready");
    (socket, key, doc)
}

#[test]
fn configurazione_indirizzo_metriche_supporta_default_disabilitazione_e_custom() {
    // Given / When / Then
    assert_eq!(
        Configurazione::parse_indirizzo_metriche(None).unwrap(),
        Some("0.0.0.0:9090".parse().unwrap())
    );
    assert_eq!(
        Configurazione::parse_indirizzo_metriche(Some("")).unwrap(),
        None
    );
    assert_eq!(
        Configurazione::parse_indirizzo_metriche(Some("   ")).unwrap(),
        None
    );
    assert_eq!(
        Configurazione::parse_indirizzo_metriche(Some("127.0.0.1:9191")).unwrap(),
        Some("127.0.0.1:9191".parse().unwrap())
    );
    assert!(Configurazione::parse_indirizzo_metriche(Some("non-valido")).is_err());
}

#[tokio::test]
async fn endpoint_metriche_espone_prometheus_0_0_4_tutte_le_metriche_e_zero_pii() {
    // Given
    let metriche = Metriche::new();
    let (relay, actor) = avvia_relay_actor_con_metriche(128, metriche.clone());

    let ws_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let ws_addr = ws_listener.local_addr().unwrap();
    let metrics_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let metrics_addr = metrics_listener.local_addr().unwrap();

    let ws_router = crea_router_con_metriche(
        relay.clone(),
        Configurazione {
            indirizzo: ws_addr,
            indirizzo_metriche: Some(metrics_addr),
            origini_pubbliche: vec!["http://localhost".to_owned()],
            proxy_fidati: vec![],
            database_path: None,
            vapid: None,
            ice_stun_urls: vec![],
            turn: None,
            media_token_secret: None,
        },
        metriche.clone(),
    );
    let metrics_router = crea_router_metriche(metriche.clone());

    let (stop_tx, stop_rx) = oneshot::channel::<()>();
    let (stop_m_tx, stop_m_rx) = oneshot::channel::<()>();
    let ws_server = tokio::spawn(async move {
        axum::serve(
            ws_listener,
            ws_router.into_make_service_with_connect_info::<SocketAddr>(),
        )
        .with_graceful_shutdown(async move {
            let _ = stop_rx.await;
        })
        .await
        .unwrap();
    });
    let metrics_server = tokio::spawn(async move {
        axum::serve(metrics_listener, metrics_router)
            .with_graceful_shutdown(async move {
                let _ = stop_m_rx.await;
            })
            .await
            .unwrap();
    });

    // Public listener MUST NOT expose /metrics; internal listener MUST NOT expose /health or /ws
    let (public_metrics_status, _, _) = http_get(ws_addr, "/metrics").await;
    assert_eq!(public_metrics_status, 404);
    let (internal_health_status, _, _) = http_get(metrics_addr, "/health").await;
    assert_eq!(internal_health_status, 404);

    // Rejected origin
    let mut bad_origin = format!("ws://{ws_addr}/ws").into_client_request().unwrap();
    bad_origin
        .headers_mut()
        .insert("origin", HeaderValue::from_static("https://evil.example"));
    assert!(connect_async(bad_origin).await.is_err());

    // Failed auth
    let mut bad_auth_ws = connect_ws(ws_addr, "http://localhost").await;
    let _challenge = read_frame(&mut bad_auth_ws).await;
    send_json(
        &mut bad_auth_ws,
        json!({
            "v": 4,
            "type": "auth.respond",
            "nickname": "baduser",
            "public_key": "invalid",
            "signature": "invalid",
        }),
    )
    .await;
    let err_frame = read_frame(&mut bad_auth_ws).await;
    assert_eq!(err_frame["type"], "error");
    assert_eq!(err_frame["code"], "authentication_failed");
    let _ = bad_auth_ws.close(None).await;

    // Alice & Bob authenticate
    let (mut alice_ws, alice_key, alice_doc) = connect_auth(ws_addr, "alice", 10).await;
    let (mut bob_ws, _bob_key, bob_doc) = connect_auth(ws_addr, "bob", 11).await;
    let alice_id = format_tacitus_id(alice_doc.id());
    let bob_id = format_tacitus_id(bob_doc.id());

    // 1-to-1 contact match + handshake + message
    send_json(
        &mut alice_ws,
        json!({ "v": 4, "type": "contact.add", "request_id": "r1", "tacitus_id": bob_id }),
    )
    .await;
    let pending = read_frame(&mut alice_ws).await;
    assert_eq!(pending["type"], "contact.pending");

    send_json(
        &mut bob_ws,
        json!({ "v": 4, "type": "contact.add", "request_id": "r2", "tacitus_id": alice_id }),
    )
    .await;
    assert_eq!(read_frame(&mut alice_ws).await["type"], "contact.matched");
    assert_eq!(read_frame(&mut bob_ws).await["type"], "contact.matched");

    send_json(
        &mut alice_ws,
        json!({
            "v": 4,
            "type": "handshake.send",
            "request_id": "h1",
            "to_id": bob_id,
            "body": "a".repeat(300),
        }),
    )
    .await;
    assert_eq!(read_frame(&mut bob_ws).await["type"], "handshake.received");
    assert_eq!(read_frame(&mut alice_ws).await["type"], "handshake.sent");

    send_json(
        &mut alice_ws,
        json!({
            "v": 4,
            "type": "message.send",
            "request_id": "m1",
            "to_id": bob_id,
            "body": "b".repeat(1200),
        }),
    )
    .await;
    assert_eq!(read_frame(&mut bob_ws).await["type"], "message.received");
    assert_eq!(read_frame(&mut alice_ws).await["type"], "message.sent");

    // Relay error on unknown contact
    let (_, dave_doc) = identity_for(12, "dave");
    let dave_id = format_tacitus_id(dave_doc.id());
    send_json(
        &mut alice_ws,
        json!({
            "v": 4,
            "type": "message.send",
            "request_id": "m_err",
            "to_id": dave_id,
            "body": "opaque",
        }),
    )
    .await;
    let msg_err = read_frame(&mut alice_ws).await;
    assert_eq!(msg_err["type"], "error");
    assert_eq!(msg_err["code"], "contact_unavailable");

    // Group creation + invite + accept + pairwise + group message
    let gid_bytes = [77_u8; 16];
    let gid_str = format_group_id(&gid_bytes);
    let creator_sig: Signature = alice_key.sign(
        &group_member_payload(&gid_bytes, alice_doc.id(), alice_doc.id(), 1, "Team Alpha").unwrap(),
    );
    send_json(
        &mut alice_ws,
        json!({
            "v": 4,
            "type": "group.join",
            "request_id": "gj1",
            "group_id": gid_str,
            "group_name": "Team Alpha",
            "creator_id": alice_id,
            "creator_nickname": alice_doc.nickname(),
            "creator_public_key": URL_SAFE_NO_PAD.encode(alice_doc.public_key()),
            "member_epoch": 1,
            "member_signature": URL_SAFE_NO_PAD.encode(creator_sig.to_bytes()),
        }),
    )
    .await;
    assert_eq!(read_frame(&mut alice_ws).await["type"], "group.state");

    let invite_sig: Signature = alice_key.sign(
        &group_member_payload(&gid_bytes, alice_doc.id(), bob_doc.id(), 1, "Team Alpha").unwrap(),
    );
    send_json(
        &mut alice_ws,
        json!({
            "v": 4,
            "type": "group.invite.send",
            "request_id": "gi1",
            "group_id": gid_str,
            "group_name": "Team Alpha",
            "target_id": bob_id,
            "creator_nickname": alice_doc.nickname(),
            "creator_public_key": URL_SAFE_NO_PAD.encode(alice_doc.public_key()),
            "member_epoch": 1,
            "member_signature": URL_SAFE_NO_PAD.encode(invite_sig.to_bytes()),
        }),
    )
    .await;
    assert_eq!(read_frame(&mut alice_ws).await["type"], "group.invite.sent");
    assert_eq!(
        read_frame(&mut bob_ws).await["type"],
        "group.invite.received"
    );

    // Check mid-flight gauges while invite is pending
    let (_, _, mid_body) = http_get(metrics_addr, "/metrics").await;
    assert_eq!(metric_value(&mid_body, "tacitus_active_groups"), Some(1.0));
    assert_eq!(
        metric_value(&mid_body, "tacitus_group_online_members"),
        Some(1.0)
    );
    assert_eq!(
        metric_value(&mid_body, "tacitus_group_pending_invites"),
        Some(1.0)
    );

    send_json(
        &mut bob_ws,
        json!({
            "v": 4,
            "type": "group.invite.respond",
            "request_id": "gir1",
            "group_id": gid_str,
            "accepted": true,
        }),
    )
    .await;
    assert_eq!(read_frame(&mut bob_ws).await["type"], "group.state");
    assert_eq!(
        read_frame(&mut alice_ws).await["type"],
        "group.invite.accepted"
    );
    assert_eq!(
        read_frame(&mut alice_ws).await["type"],
        "group.member.online"
    );

    let (_, _, group_online_body) = http_get(metrics_addr, "/metrics").await;
    assert_eq!(
        metric_value(&group_online_body, "tacitus_group_online_members"),
        Some(2.0)
    );
    assert_eq!(
        metric_value(&group_online_body, "tacitus_group_pending_invites"),
        Some(0.0)
    );

    send_json(
        &mut alice_ws,
        json!({
            "v": 4,
            "type": "group.pairwise.send",
            "request_id": "gp1",
            "group_id": gid_str,
            "to_id": bob_id,
            "kind": "handshake",
            "body": "c".repeat(200),
        }),
    )
    .await;
    assert_eq!(
        read_frame(&mut bob_ws).await["type"],
        "group.pairwise.received"
    );
    assert_eq!(
        read_frame(&mut alice_ws).await["type"],
        "group.pairwise.sent"
    );

    send_json(
        &mut alice_ws,
        json!({
            "v": 4,
            "type": "group.pairwise.send",
            "request_id": "gp2",
            "group_id": gid_str,
            "to_id": bob_id,
            "kind": "sender_key",
            "body": "d".repeat(500),
        }),
    )
    .await;
    assert_eq!(
        read_frame(&mut bob_ws).await["type"],
        "group.pairwise.received"
    );
    assert_eq!(
        read_frame(&mut alice_ws).await["type"],
        "group.pairwise.sent"
    );

    send_json(
        &mut alice_ws,
        json!({
            "v": 4,
            "type": "group.message.send",
            "request_id": "gm1",
            "group_id": gid_str,
            "body": "e".repeat(2500),
        }),
    )
    .await;
    assert_eq!(
        read_frame(&mut bob_ws).await["type"],
        "group.message.received"
    );
    assert_eq!(
        read_frame(&mut alice_ws).await["type"],
        "group.message.sent"
    );

    // Reconnect sync: Carol queues valid receipt for Dave, rejects forged receipt for Alice
    let (mut carol_ws, _carol_key, carol_doc) = connect_auth(ws_addr, "carol", 13).await;
    let carol_id = format_tacitus_id(carol_doc.id());
    let (dave_key, dave_doc) = identity_for(12, "dave");
    let dave_sig_for_carol: Signature =
        dave_key.sign(&reconnect_receipt_payload(carol_doc.id(), dave_doc.id()).unwrap());
    // Forged receipt: signed by Dave but claimed as Alice
    send_json(
        &mut carol_ws,
        json!({
            "v": 4,
            "type": "contact.reconnect.sync",
            "request_id": "rs1",
            "contacts": [
                {
                    "tacitus_id": dave_id,
                    "nickname": dave_doc.nickname(),
                    "public_key": URL_SAFE_NO_PAD.encode(dave_doc.public_key()),
                    "signature": URL_SAFE_NO_PAD.encode(dave_sig_for_carol.to_bytes()),
                },
                {
                    "tacitus_id": alice_id,
                    "nickname": alice_doc.nickname(),
                    "public_key": URL_SAFE_NO_PAD.encode(alice_doc.public_key()),
                    "signature": URL_SAFE_NO_PAD.encode(dave_sig_for_carol.to_bytes()),
                },
                {
                    "tacitus_id": "invalid-id",
                    "nickname": "broken",
                    "public_key": "not-base64",
                    "signature": "short",
                }
            ]
        }),
    )
    .await;
    assert_eq!(read_frame(&mut carol_ws).await["type"], "contact.pending");
    assert_eq!(
        read_frame(&mut carol_ws).await["type"],
        "contact.reconnect.synced"
    );

    // Incremental multi-device contact.reconnect.sync on same session succeeds within 64-contact distinct budget
    send_json(
        &mut carol_ws,
        json!({
            "v": 4,
            "type": "contact.reconnect.sync",
            "request_id": "rs_inc",
            "contacts": []
        }),
    )
    .await;
    let inc_ok = read_frame(&mut carol_ws).await;
    assert_eq!(inc_ok["type"], "contact.reconnect.synced");
    assert_eq!(inc_ok["request_id"], "rs_inc");

    // Dave connects and matches Carol via reconnect sync
    let (mut dave_ws, _, _) = connect_auth(ws_addr, "dave", 12).await;
    let carol_key = SigningKey::from_bytes((&[13_u8; 32]).into()).unwrap();
    let carol_sig_for_dave: Signature =
        carol_key.sign(&reconnect_receipt_payload(dave_doc.id(), carol_doc.id()).unwrap());
    send_json(
        &mut dave_ws,
        json!({
            "v": 4,
            "type": "contact.reconnect.sync",
            "request_id": "rs2",
            "contacts": [{
                "tacitus_id": carol_id,
                "nickname": carol_doc.nickname(),
                "public_key": URL_SAFE_NO_PAD.encode(carol_doc.public_key()),
                "signature": URL_SAFE_NO_PAD.encode(carol_sig_for_dave.to_bytes()),
            }]
        }),
    )
    .await;
    assert_eq!(read_frame(&mut dave_ws).await["type"], "contact.matched");
    assert_eq!(read_frame(&mut carol_ws).await["type"], "contact.matched");
    assert_eq!(
        read_frame(&mut dave_ws).await["type"],
        "contact.reconnect.synced"
    );

    // Re-sending an already-synced contact ID across subsequent frames is 100% idempotent (zero invalid_request)
    let dave_receipt = json!({
        "tacitus_id": dave_id,
        "nickname": dave_doc.nickname(),
        "public_key": URL_SAFE_NO_PAD.encode(dave_doc.public_key()),
        "signature": URL_SAFE_NO_PAD.encode(dave_sig_for_carol.to_bytes()),
    });
    for req_id in ["rs_idem_1", "rs_idem_2"] {
        send_json(
            &mut carol_ws,
            json!({
                "v": 4,
                "type": "contact.reconnect.sync",
                "request_id": req_id,
                "contacts": vec![dave_receipt.clone(); 40]
            }),
        )
        .await;
        let idem_ok = read_frame(&mut carol_ws).await;
        assert_eq!(idem_ok["type"], "contact.reconnect.synced");
        assert_eq!(idem_ok["request_id"], req_id);
    }

    // Exceeding 64 distinct contact IDs across frames on the same session (2 + 63 = 65 > 64) -> invalid_request
    let distinct_overflow: Vec<Value> = (0..63_u8)
        .map(|idx| {
            let mut seed = [0xB7_u8; 32];
            seed[0] = idx + 1;
            let key = SigningKey::from_bytes((&seed).into()).unwrap();
            let pk = key.verifying_key().to_sec1_point(false).as_bytes().to_vec();
            let nick = format!("extra_{idx:02}");
            let doc = IdentityDocument::new(&nick, pk).unwrap();
            let sig: Signature =
                key.sign(&reconnect_receipt_payload(carol_doc.id(), doc.id()).unwrap());
            json!({
                "tacitus_id": format_tacitus_id(doc.id()),
                "nickname": nick,
                "public_key": URL_SAFE_NO_PAD.encode(doc.public_key()),
                "signature": URL_SAFE_NO_PAD.encode(sig.to_bytes()),
            })
        })
        .collect();
    send_json(
        &mut carol_ws,
        json!({
            "v": 4,
            "type": "contact.reconnect.sync",
            "request_id": "rs_overflow",
            "contacts": distinct_overflow
        }),
    )
    .await;
    let overflow_err = read_frame(&mut carol_ws).await;
    assert_eq!(overflow_err["type"], "error");
    assert_eq!(overflow_err["code"], "invalid_request");

    // Close Bob to trigger session_duration_seconds and grace_period_sessions
    let _ = bob_ws.close(None).await;
    // Wait until Bob's disconnect reaches the relay actor
    let alice_notice = read_frame(&mut alice_ws).await;
    assert_eq!(alice_notice["type"], "presence.changed");

    // When
    let (status, headers, body) = http_get(metrics_addr, "/metrics").await;

    // Then
    assert_eq!(status, 200);
    assert!(
        headers
            .to_ascii_lowercase()
            .contains("content-type: text/plain; version=0.0.4; charset=utf-8"),
        "unexpected headers: {headers}"
    );

    let expected_metrics = [
        "tacitus_online_identities",
        "tacitus_active_sessions",
        "tacitus_grace_period_sessions",
        "tacitus_auth_total",
        "tacitus_ws_connections_total",
        "tacitus_session_duration_seconds",
        "tacitus_active_relationships",
        "tacitus_pending_intents",
        "tacitus_pending_reconnect_intents",
        "tacitus_reconnect_sync_total",
        "tacitus_active_groups",
        "tacitus_group_online_members",
        "tacitus_group_pending_invites",
        "tacitus_group_messages_total",
        "tacitus_frames_routed_total",
        "tacitus_payload_bytes",
        "tacitus_relay_errors_total",
        "tacitus_mailbox_dropped_total",
        "tacitus_build_info",
    ];
    for metric in expected_metrics {
        assert!(
            body.contains(&format!("# HELP {metric} "))
                && body.contains(&format!("# TYPE {metric} ")),
            "missing HELP/TYPE for {metric} in:\n{body}"
        );
    }

    assert_eq!(metric_value(&body, "tacitus_online_identities"), Some(3.0));
    assert_eq!(metric_value(&body, "tacitus_active_sessions"), Some(3.0));
    assert_eq!(
        metric_value(&body, "tacitus_grace_period_sessions"),
        Some(1.0)
    );
    assert_eq!(
        metric_value(&body, r#"tacitus_auth_total{result="ok"}"#),
        Some(4.0)
    );
    assert_eq!(
        metric_value(&body, r#"tacitus_auth_total{result="failed"}"#),
        Some(1.0)
    );
    assert_eq!(
        metric_value(&body, r#"tacitus_ws_connections_total{result="accepted"}"#),
        Some(5.0)
    );
    assert_eq!(
        metric_value(
            &body,
            r#"tacitus_ws_connections_total{result="rejected_origin"}"#
        ),
        Some(1.0)
    );
    assert!(
        metric_value(&body, "tacitus_session_duration_seconds_count").is_some_and(|v| v >= 1.0)
    );
    assert_eq!(
        metric_value(&body, "tacitus_active_relationships"),
        Some(2.0)
    );
    assert_eq!(metric_value(&body, "tacitus_pending_intents"), Some(0.0));
    assert_eq!(
        metric_value(&body, "tacitus_pending_reconnect_intents"),
        Some(0.0)
    );
    assert_eq!(
        metric_value(&body, r#"tacitus_reconnect_sync_total{result="queued"}"#),
        Some(1.0)
    );
    assert_eq!(
        metric_value(&body, r#"tacitus_reconnect_sync_total{result="matched"}"#),
        Some(1.0)
    );
    assert_eq!(
        metric_value(&body, r#"tacitus_reconnect_sync_total{result="rejected"}"#),
        Some(2.0)
    );
    assert_eq!(metric_value(&body, "tacitus_active_groups"), Some(1.0));
    assert_eq!(
        metric_value(&body, "tacitus_group_online_members"),
        Some(1.0)
    );
    assert_eq!(
        metric_value(&body, "tacitus_group_pending_invites"),
        Some(0.0)
    );
    assert_eq!(
        metric_value(&body, "tacitus_group_messages_total"),
        Some(1.0)
    );
    assert_eq!(
        metric_value(&body, r#"tacitus_frames_routed_total{kind="handshake"}"#),
        Some(1.0)
    );
    assert_eq!(
        metric_value(&body, r#"tacitus_frames_routed_total{kind="message"}"#),
        Some(1.0)
    );
    assert_eq!(
        metric_value(
            &body,
            r#"tacitus_frames_routed_total{kind="group_handshake"}"#
        ),
        Some(1.0)
    );
    assert_eq!(
        metric_value(&body, r#"tacitus_frames_routed_total{kind="group_key"}"#),
        Some(1.0)
    );
    assert_eq!(
        metric_value(
            &body,
            r#"tacitus_frames_routed_total{kind="group_message"}"#
        ),
        Some(1.0)
    );
    assert_eq!(
        metric_value(&body, "tacitus_payload_bytes_count"),
        Some(5.0)
    );
    assert_eq!(
        metric_value(&body, "tacitus_payload_bytes_sum"),
        Some(4700.0)
    );
    assert_eq!(
        metric_value(&body, r#"tacitus_payload_bytes_bucket{le="256"}"#),
        Some(1.0)
    );
    assert_eq!(
        metric_value(&body, r#"tacitus_payload_bytes_bucket{le="512"}"#),
        Some(3.0)
    );
    assert_eq!(
        metric_value(&body, r#"tacitus_payload_bytes_bucket{le="1024"}"#),
        Some(3.0)
    );
    assert_eq!(
        metric_value(&body, r#"tacitus_payload_bytes_bucket{le="2048"}"#),
        Some(4.0)
    );
    assert_eq!(
        metric_value(&body, r#"tacitus_payload_bytes_bucket{le="4096"}"#),
        Some(5.0)
    );
    assert_eq!(
        metric_value(&body, r#"tacitus_payload_bytes_bucket{le="+Inf"}"#),
        Some(5.0)
    );
    assert_eq!(
        metric_value(
            &body,
            r#"tacitus_relay_errors_total{code="authentication_failed"}"#
        ),
        Some(1.0)
    );
    assert_eq!(
        metric_value(
            &body,
            r#"tacitus_relay_errors_total{code="contact_unavailable"}"#
        ),
        Some(1.0)
    );
    assert_eq!(
        metric_value(
            &body,
            r#"tacitus_relay_errors_total{code="invalid_request"}"#
        ),
        Some(1.0)
    );
    let expected_build = format!(
        r#"tacitus_build_info{{version="{}"}}"#,
        env!("CARGO_PKG_VERSION")
    );
    assert_eq!(metric_value(&body, &expected_build), Some(1.0));

    // Zero PII: no Tacitus IDs, nicknames, or group IDs anywhere in /metrics
    for pii in [
        alice_id.as_str(),
        bob_id.as_str(),
        carol_id.as_str(),
        dave_id.as_str(),
        gid_str.as_str(),
        "alice",
        "bob",
        "carol",
        "dave",
        "Team Alpha",
    ] {
        assert!(!body.contains(pii), "PII {pii} leaked in /metrics:\n{body}");
    }

    let _ = alice_ws.close(None).await;
    let _ = carol_ws.close(None).await;
    let _ = dave_ws.close(None).await;
    let _ = stop_tx.send(());
    let _ = stop_m_tx.send(());
    let _ = ws_server.await;
    let _ = metrics_server.await;
    relay.arresta().await.unwrap();
    actor.await.unwrap();
}

#[tokio::test]
async fn istogrammi_cumulativi_e_mailbox_drop_sono_accurati() {
    // Given
    let metriche = Metriche::new();
    let (relay, actor) = avvia_relay_actor_con_metriche(8, metriche.clone());

    let alice_id = TacitusId::from_bytes([1; 16]);
    let bob_id = TacitusId::from_bytes([2; 16]);
    let alice = IdentitaAutenticata::new(alice_id.clone(), "alice".into(), vec![1; 65]).unwrap();
    let bob = IdentitaAutenticata::new(bob_id.clone(), "bob".into(), vec![2; 65]).unwrap();
    let alice_s = SessionId::new("s-alice").unwrap();
    let bob_s = SessionId::new("s-bob").unwrap();

    let (alice_tx, mut alice_rx) = nuovo_canale_sessione(alice_s.clone(), 16);
    let (bob_tx, mut bob_rx) = nuovo_canale_sessione(bob_s.clone(), 1);
    relay
        .registra(RegistrazioneSessione {
            identita: alice,
            sessione: alice_s.clone(),
            blocchi: vec![],
            features: vec![],
            destinatario: alice_tx,
        })
        .await
        .unwrap();
    relay
        .registra(RegistrazioneSessione {
            identita: bob,
            sessione: bob_s.clone(),
            blocchi: vec![],
            features: vec![],
            destinatario: bob_tx,
        })
        .await
        .unwrap();
    let _ = alice_rx.eventi.recv().await.unwrap();
    let _ = bob_rx.eventi.recv().await.unwrap();

    // Establish relationship
    relay
        .esegui(ComandoRelay::CreaIntento {
            sessione: alice_s.clone(),
            richiesta: RichiestaId::new("c1").unwrap(),
            destinatario: bob_id.clone(),
        })
        .await
        .unwrap();
    let _ = alice_rx.eventi.recv().await.unwrap();
    relay
        .esegui(ComandoRelay::CreaIntento {
            sessione: bob_s.clone(),
            richiesta: RichiestaId::new("c2").unwrap(),
            destinatario: alice_id.clone(),
        })
        .await
        .unwrap();
    let _ = alice_rx.eventi.recv().await.unwrap();
    // Leave Bob's RelazioneStabilita unread in his capacity-1 mailbox so next send overflows it!

    // Collision attempt
    let alice_collision =
        IdentitaAutenticata::new(alice_id.clone(), "alice_other".into(), vec![1; 65]).unwrap();
    let (col_tx, _col_rx) = nuovo_canale_sessione(SessionId::new("s-col").unwrap(), 4);
    let col_err = relay
        .registra(RegistrazioneSessione {
            identita: alice_collision,
            sessione: SessionId::new("s-col").unwrap(),
            blocchi: vec![],
            features: vec![],
            destinatario: col_tx,
        })
        .await;
    assert_eq!(
        col_err,
        Err(ErroreCoordinatore::Relay(ErroreRelay::CollisioneIdentita))
    );

    // When: Alice routes message to Bob whose mailbox is full -> MailboxPiena -> dropped + contact_unavailable
    let route_err = relay
        .esegui(ComandoRelay::Instrada {
            sessione: alice_s.clone(),
            richiesta: RichiestaId::new("msg1").unwrap(),
            destinatario: bob_id,
            destinatario_device_id: None,
            tipo: TipoPayload::Messaggio,
            corpo: CorpoCifrato::new("x".repeat(256)).unwrap(),
        })
        .await;
    assert_eq!(
        route_err,
        Err(ErroreCoordinatore::Relay(
            ErroreRelay::ContattoNonDisponibile
        ))
    );

    // Also test exact boundary bucket placement on Metriche directly via GroupMessage/Message
    metriche.osserva_durata_sessione(5.0);
    metriche.osserva_durata_sessione(4000.0);

    // Then
    let body = metriche.esporta();
    assert_eq!(
        metric_value(&body, "tacitus_mailbox_dropped_total"),
        Some(1.0)
    );
    assert_eq!(
        metric_value(&body, r#"tacitus_auth_total{result="collision"}"#),
        Some(1.0)
    );
    assert_eq!(
        metric_value(
            &body,
            r#"tacitus_relay_errors_total{code="identity_collision"}"#
        ),
        Some(1.0)
    );
    assert_eq!(
        metric_value(&body, "tacitus_session_duration_seconds_bucket{le=\"5\"}"),
        Some(1.0)
    );
    assert_eq!(
        metric_value(
            &body,
            "tacitus_session_duration_seconds_bucket{le=\"3600\"}"
        ),
        Some(1.0)
    );
    assert_eq!(
        metric_value(
            &body,
            "tacitus_session_duration_seconds_bucket{le=\"14400\"}"
        ),
        Some(2.0)
    );
    assert_eq!(
        metric_value(
            &body,
            "tacitus_session_duration_seconds_bucket{le=\"+Inf\"}"
        ),
        Some(2.0)
    );
    assert_eq!(
        metric_value(&body, "tacitus_session_duration_seconds_count"),
        Some(2.0)
    );

    // Clean unused imports warning if any
    let _ = GroupId::from_bytes([0; 16]);
    relay.arresta().await.unwrap();
    actor.await.unwrap();
}

#[tokio::test]
async fn traccia_rejected_limit_capacity_e_scadenza_sessione() {
    // Given: WS router with pre-auth limit (8 per IP)
    let metriche = Metriche::new();
    let (relay, actor) = avvia_relay_actor_con_metriche(2048, metriche.clone());
    let ws_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let ws_addr = ws_listener.local_addr().unwrap();
    let ws_router = crea_router_con_metriche(
        relay.clone(),
        Configurazione {
            indirizzo: ws_addr,
            indirizzo_metriche: None,
            origini_pubbliche: vec!["http://localhost".to_owned()],
            proxy_fidati: vec![],
            database_path: None,
            vapid: None,
            ice_stun_urls: vec![],
            turn: None,
            media_token_secret: None,
        },
        metriche.clone(),
    );
    let (stop_tx, stop_rx) = oneshot::channel::<()>();
    let ws_server = tokio::spawn(async move {
        axum::serve(
            ws_listener,
            ws_router.into_make_service_with_connect_info::<SocketAddr>(),
        )
        .with_graceful_shutdown(async move {
            let _ = stop_rx.await;
        })
        .await
        .unwrap();
    });

    let mut sockets = Vec::new();
    for _ in 0..8 {
        sockets.push(connect_ws(ws_addr, "http://localhost").await);
    }
    let mut ninth_req = format!("ws://{ws_addr}/ws").into_client_request().unwrap();
    ninth_req
        .headers_mut()
        .insert("origin", HeaderValue::from_static("http://localhost"));
    assert!(connect_async(ninth_req).await.is_err());
    drop(sockets);

    // When: fill Relay to 1024 capacity then register one more -> capacity + server_busy
    let mut first_id = None;
    let mut first_s = None;
    let mut receivers = Vec::with_capacity(1024);
    for i in 0..1024_u16 {
        let mut bytes = [0_u8; 16];
        bytes[0..2].copy_from_slice(&i.to_be_bytes());
        let id = TacitusId::from_bytes(bytes);
        let sid = SessionId::new(format!("cap-{i}")).unwrap();
        let ident = IdentitaAutenticata::new(id.clone(), format!("u{i}"), vec![1; 65]).unwrap();
        let (tx, rx) = nuovo_canale_sessione(sid.clone(), 4);
        relay
            .registra(RegistrazioneSessione {
                identita: ident,
                sessione: sid.clone(),
                blocchi: vec![],
                features: vec![],
                destinatario: tx,
            })
            .await
            .unwrap();
        if i == 0 {
            first_id = Some(id);
            first_s = Some(sid);
        }
        receivers.push(rx);
    }
    let overflow_id = TacitusId::from_bytes([0xFF; 16]);
    let overflow_sid = SessionId::new("cap-overflow").unwrap();
    let overflow_ident =
        IdentitaAutenticata::new(overflow_id, "overflow".into(), vec![2; 65]).unwrap();
    let (overflow_tx, _overflow_rx) = nuovo_canale_sessione(overflow_sid.clone(), 4);
    let cap_err = relay
        .registra(RegistrazioneSessione {
            identita: overflow_ident,
            sessione: overflow_sid,
            blocchi: vec![],
            features: vec![],
            destinatario: overflow_tx,
        })
        .await;
    assert_eq!(
        cap_err,
        Err(ErroreCoordinatore::Relay(ErroreRelay::CapacitaEsaurita))
    );

    // Disconnect and expire one session -> grace_period goes 0 -> 1 -> 0
    let first_id = first_id.unwrap();
    let first_s = first_s.unwrap();
    relay
        .esegui(ComandoRelay::Disconnetti {
            sessione: first_s.clone(),
        })
        .await
        .unwrap();
    let body_grace = metriche.esporta();
    assert_eq!(
        metric_value(&body_grace, "tacitus_grace_period_sessions"),
        Some(1.0)
    );
    relay
        .esegui(ComandoRelay::ScadenzaSessione {
            identita: first_id,
            sessione: first_s,
        })
        .await
        .unwrap();

    // Then
    let body = metriche.esporta();
    assert_eq!(
        metric_value(
            &body,
            r#"tacitus_ws_connections_total{result="rejected_limit"}"#
        ),
        Some(1.0)
    );
    assert_eq!(
        metric_value(&body, r#"tacitus_auth_total{result="capacity"}"#),
        Some(1.0)
    );
    assert_eq!(
        metric_value(&body, r#"tacitus_relay_errors_total{code="server_busy"}"#),
        Some(1.0)
    );
    assert_eq!(
        metric_value(&body, "tacitus_grace_period_sessions"),
        Some(0.0)
    );
    assert_eq!(
        metric_value(&body, "tacitus_online_identities"),
        Some(1023.0)
    );

    let _ = stop_tx.send(());
    let _ = ws_server.await;
    relay.arresta().await.unwrap();
    actor.await.unwrap();
}
