use std::{net::SocketAddr, time::Duration};

use base64::{
    Engine,
    engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD},
};
use futures_util::{SinkExt, StreamExt};
use serde_json::{Value, json};
use tacitus_backend::{
    application::ports::coordinatore_relay::CoordinatoreRelay,
    domain::relay::{
        MAX_SYNC_BLOB_BYTES, MAX_VOICE_BLOB_BYTES, SYNC_BLOB_TTL_SECS, VOICE_BLOB_TTL_SECS,
    },
    infrastructure::{
        actors::{RelayHandle, avvia_relay_actor_con_persistenza},
        configurazione::{Configurazione, TurnConfig},
        media_token::hmac_sha1,
        osservabilita::Metriche,
        storage::SqliteStore,
        websocket::crea_router_con_metriche,
    },
};
use tacitus_protocol::{
    HybridSigningKey, IdentityDocument, authentication_payload, device_certificate_payload,
    format_tacitus_id, generate_device_id, generate_group_id, group_dissolve_payload,
    group_member_payload, group_revoke_payload, parse_device_id, parse_group_id,
};
use tokio::{net::TcpListener, sync::oneshot, time::timeout};
use tokio_tungstenite::{
    MaybeTlsStream, WebSocketStream, connect_async,
    tungstenite::{Message, client::IntoClientRequest, http::HeaderValue},
};

type WsStream = WebSocketStream<MaybeTlsStream<tokio::net::TcpStream>>;

struct TestServer {
    address: SocketAddr,
    relay: RelayHandle,
    store: SqliteStore,
    stop: Option<oneshot::Sender<()>>,
    server: tokio::task::JoinHandle<()>,
    actor: tokio::task::JoinHandle<()>,
}

impl TestServer {
    async fn start(config_override: impl FnOnce(&mut Configurazione)) -> Self {
        let store = SqliteStore::in_memory().unwrap();
        let metriche = Metriche::new();
        let (relay, actor) =
            avvia_relay_actor_con_persistenza(256, metriche.clone(), store.clone(), None);
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let mut cfg = Configurazione {
            indirizzo: address,
            indirizzo_metriche: None,
            origini_pubbliche: vec!["https://tacitus.example".into()],
            proxy_fidati: vec![],
            database_path: None,
            vapid: None,
            ice_stun_urls: vec!["stun:stun.l.google.com:19302".into()],
            turn: None,
            media_token_secret: None,
        };
        config_override(&mut cfg);
        let router = crea_router_con_metriche(relay.clone(), cfg, metriche);
        let (stop_tx, stop_rx) = oneshot::channel();
        let server = tokio::spawn(async move {
            axum::serve(
                listener,
                router.into_make_service_with_connect_info::<SocketAddr>(),
            )
            .with_graceful_shutdown(async move {
                let _ = stop_rx.await;
            })
            .await
            .unwrap();
        });
        Self {
            address,
            relay,
            store,
            stop: Some(stop_tx),
            server,
            actor,
        }
    }

    async fn shutdown(mut self) {
        if let Some(tx) = self.stop.take() {
            let _ = tx.send(());
        }
        let _ = self.server.await;
        let _ = self.relay.arresta().await;
        let _ = self.actor.await;
    }
}

fn identity_for(seed: u8, nickname: &str) -> (HybridSigningKey, IdentityDocument, String) {
    let key = HybridSigningKey::from_parts([seed; 32], [seed.wrapping_add(100); 32]).unwrap();
    let pk = key.public_key().unwrap();
    let doc = IdentityDocument::new(nickname, pk).unwrap();
    let tid = format_tacitus_id(doc.id());
    (key, doc, tid)
}

async fn send_json(ws: &mut WsStream, payload: Value) {
    ws.send(Message::Text(payload.to_string().into()))
        .await
        .unwrap();
}

async fn read_frame(ws: &mut WsStream) -> Value {
    let msg = timeout(Duration::from_secs(3), ws.next())
        .await
        .expect("timeout attesa frame")
        .expect("stream chiuso")
        .expect("errore frame ws");
    serde_json::from_str(msg.into_text().unwrap().as_str()).unwrap()
}

async fn drain_until(ws: &mut WsStream, mut predicate: impl FnMut(&Value) -> bool) -> Value {
    for _ in 0..64 {
        let frame = read_frame(ws).await;
        if predicate(&frame) {
            return frame;
        }
    }
    panic!("frame atteso non ricevuto entro 64 frame");
}

async fn drain_until_type(ws: &mut WsStream, expected_type: &str) -> Value {
    drain_until(ws, |frame| frame["type"] == expected_type).await
}

async fn connect_auth(
    address: SocketAddr,
    nickname: &str,
    seed: u8,
    device_id: Option<&str>,
    features: Vec<&str>,
) -> (WsStream, HybridSigningKey, IdentityDocument, String, Value) {
    let (key, doc, tid) = identity_for(seed, nickname);
    let mut request = format!("ws://{address}/ws").into_client_request().unwrap();
    request.headers_mut().insert(
        "origin",
        HeaderValue::from_static("https://tacitus.example"),
    );
    let (mut ws, _) = connect_async(request).await.unwrap();
    let challenge = read_frame(&mut ws).await;
    assert_eq!(challenge["v"], 5);
    assert_eq!(challenge["type"], "auth.challenge");
    let nonce = URL_SAFE_NO_PAD
        .decode(challenge["nonce"].as_str().unwrap())
        .unwrap();
    let sig = key
        .sign(&authentication_payload(&doc, &nonce).unwrap())
        .unwrap();
    let mut auth = json!({
        "v": 5,
        "type": "auth.respond",
        "nickname": nickname,
        "public_key": URL_SAFE_NO_PAD.encode(doc.public_key()),
        "signature": URL_SAFE_NO_PAD.encode(&sig),
        "features": features,
    });
    if let Some(did) = device_id {
        auth["device_id"] = json!(did);
        auth["label"] = json!("Device");
    }
    send_json(&mut ws, auth).await;
    send_json(
        &mut ws,
        json!({ "v": 5, "type": "contact.blocks.sync", "tacitus_ids": [] }),
    )
    .await;
    let ready = read_frame(&mut ws).await;
    assert_eq!(ready["v"], 5);
    assert_eq!(ready["type"], "auth.ready");
    (ws, key, doc, tid, ready)
}

async fn authorize_second_device(
    primary_ws: &mut WsStream,
    owner_key: &HybridSigningKey,
    owner_doc: &IdentityDocument,
    second_device_id: &str,
) {
    let dev_bytes = parse_device_id(second_device_id).unwrap();
    let payload = device_certificate_payload(
        owner_doc.id(),
        &dev_bytes,
        owner_doc.public_key(),
        "Second",
        1,
    )
    .unwrap();
    let sig = owner_key.sign(&payload).unwrap();
    send_json(
        primary_ws,
        json!({
            "v": 5,
            "type": "device.authorize",
            "request_id": format!("auth-{second_device_id}"),
            "device_id": second_device_id,
            "label": "Second",
            "device_public_key": URL_SAFE_NO_PAD.encode(owner_doc.public_key()),
            "epoch": 1,
            "auth_kind": "direct",
            "signature": URL_SAFE_NO_PAD.encode(&sig),
        }),
    )
    .await;
    let resp = drain_until_type(primary_ws, "device.authorized").await;
    assert_eq!(resp["device"]["device_id"], second_device_id);
}

async fn match_pair(ws_a: &mut WsStream, tid_a: &str, ws_b: &mut WsStream, tid_b: &str) {
    send_json(
        ws_a,
        json!({ "v": 5, "type": "contact.add", "request_id": format!("add-{tid_b}"), "tacitus_id": tid_b }),
    )
    .await;
    let _ = drain_until_type(ws_a, "contact.pending").await;
    send_json(
        ws_b,
        json!({ "v": 5, "type": "contact.add", "request_id": format!("add-{tid_a}"), "tacitus_id": tid_a }),
    )
    .await;
    let _ = drain_until_type(ws_a, "contact.matched").await;
    let _ = drain_until_type(ws_b, "contact.matched").await;
}

async fn join_group_as_member(
    ws: &mut WsStream,
    creator_key: &HybridSigningKey,
    creator_doc: &IdentityDocument,
    member_doc: &IdentityDocument,
    group_id: &str,
    group_name: &str,
) -> Value {
    let gid_bytes = parse_group_id(group_id).unwrap();
    let sig = creator_key
        .sign(
            &group_member_payload(&gid_bytes, creator_doc.id(), member_doc.id(), 1, group_name)
                .unwrap(),
        )
        .unwrap();
    send_json(
        ws,
        json!({
            "v": 5,
            "type": "group.join",
            "request_id": format!("gj-{}", member_doc.nickname()),
            "group_id": group_id,
            "group_name": group_name,
            "creator_id": format_tacitus_id(creator_doc.id()),
            "creator_nickname": creator_doc.nickname(),
            "creator_public_key": URL_SAFE_NO_PAD.encode(creator_doc.public_key()),
            "member_epoch": 1,
            "member_signature": URL_SAFE_NO_PAD.encode(&sig),
        }),
    )
    .await;
    drain_until_type(ws, "group.state").await
}

#[tokio::test]
async fn health_restituisce_protocollo_v4_e_websocket_rifiuta_v3_e_call_id_non_validi() {
    // Given: a running V4 backend server
    let srv = TestServer::start(|_| {}).await;
    let http = reqwest::Client::new();

    // When: querying GET /health
    let resp = http
        .get(format!("http://{}/health", srv.address))
        .send()
        .await
        .unwrap();

    // Then: status is 200 OK with {"status":"ok","protocol":4}
    assert_eq!(resp.status(), 200);
    let body: Value = serde_json::from_slice(&resp.bytes().await.unwrap()).unwrap();
    assert_eq!(body, json!({ "status": "ok", "protocol": 5 }));

    // Given: an authenticated V4 WebSocket client
    let dev_a = generate_device_id().unwrap();
    let (mut alice_ws, _, _, alice_tid, _) =
        connect_auth(srv.address, "alice", 101, Some(&dev_a), vec![]).await;

    // When: sending a legacy v: 3 frame over the live WebSocket
    send_json(
        &mut alice_ws,
        json!({
            "v": 3,
            "type": "contact.add",
            "request_id": "legacy-v3",
            "tacitus_id": alice_tid,
        }),
    )
    .await;
    let err_v3 = read_frame(&mut alice_ws).await;

    // Then: rejected with v: 4 error invalid_request
    assert_eq!(err_v3["v"], 5);
    assert_eq!(err_v3["type"], "error");
    assert_eq!(err_v3["code"], "invalid_request");

    // When: sending call.invite with short (<8) or illegal-char call_id
    for bad_id in ["short7", "bad$call_id", &"a".repeat(65)] {
        send_json(
            &mut alice_ws,
            json!({
                "v": 5,
                "type": "call.invite",
                "request_id": "bad-call-id",
                "to_id": alice_tid,
                "call_id": bad_id,
                "video": false,
                "body": "opaque",
            }),
        )
        .await;
        let err = read_frame(&mut alice_ws).await;
        assert_eq!(err["type"], "error");
        assert_eq!(err["code"], "invalid_request");
    }

    let _ = alice_ws.close(None).await;
    srv.shutdown().await;
}

#[tokio::test]
async fn chiamata_uno_a_uno_fanout_accept_answered_elsewhere_ice_media_state_e_decline_sibling() {
    // Given: Alice (dev_a1) and Bob (dev_b1 + dev_b2) matched as contacts
    let srv = TestServer::start(|_| {}).await;
    let dev_a1 = generate_device_id().unwrap();
    let dev_b1 = generate_device_id().unwrap();
    let dev_b2 = generate_device_id().unwrap();

    let (mut alice_ws, _, _, alice_tid, _) =
        connect_auth(srv.address, "alice", 11, Some(&dev_a1), vec![]).await;
    let (mut bob_ws1, bob_key, bob_doc, bob_tid, _) =
        connect_auth(srv.address, "bob", 12, Some(&dev_b1), vec![]).await;
    authorize_second_device(&mut bob_ws1, &bob_key, &bob_doc, &dev_b2).await;
    let (mut bob_ws2, _, _, _, _) =
        connect_auth(srv.address, "bob", 12, Some(&dev_b2), vec![]).await;
    let _ = drain_until_type(&mut bob_ws1, "device.presence").await;

    match_pair(&mut alice_ws, &alice_tid, &mut bob_ws1, &bob_tid).await;
    let _ = drain_until_type(&mut bob_ws2, "contact.matched").await;

    // When: Alice sends call.invite
    send_json(
        &mut alice_ws,
        json!({
            "v": 5,
            "type": "call.invite",
            "request_id": "c-inv-1",
            "to_id": bob_tid,
            "call_id": "call-alpha-01",
            "video": true,
            "body": "cipher-sdp-offer",
        }),
    )
    .await;

    // Then: Alice gets call.sent and BOTH Bob devices receive call.invited
    let sent = read_frame(&mut alice_ws).await;
    assert_eq!(
        sent,
        json!({
            "v": 5,
            "type": "call.sent",
            "request_id": "c-inv-1",
            "to_id": bob_tid,
            "call_id": "call-alpha-01",
        })
    );
    let inv_b1 = read_frame(&mut bob_ws1).await;
    let inv_b2 = read_frame(&mut bob_ws2).await;
    for inv in [&inv_b1, &inv_b2] {
        assert_eq!(inv["type"], "call.invited");
        assert_eq!(inv["from_id"], alice_tid);
        assert_eq!(inv["from_device_id"], dev_a1);
        assert_eq!(inv["call_id"], "call-alpha-01");
        assert_eq!(inv["video"], true);
        assert_eq!(inv["body"], "cipher-sdp-offer");
    }

    // When: Bob B1 accepts the call targeting Alice's dev_a1
    send_json(
        &mut bob_ws1,
        json!({
            "v": 5,
            "type": "call.accept",
            "request_id": "c-acc-1",
            "to_id": alice_tid,
            "to_device_id": dev_a1,
            "call_id": "call-alpha-01",
            "video": true,
            "body": "cipher-sdp-answer",
        }),
    )
    .await;

    // Then: Alice receives call.accepted, Bob B1 gets call.sent, AND Bob B2 gets call.ended(answered_elsewhere)!
    let accepted = read_frame(&mut alice_ws).await;
    assert_eq!(accepted["type"], "call.accepted");
    assert_eq!(accepted["from_id"], bob_tid);
    assert_eq!(accepted["from_device_id"], dev_b1);
    assert_eq!(accepted["call_id"], "call-alpha-01");
    assert_eq!(accepted["video"], true);
    assert_eq!(accepted["body"], "cipher-sdp-answer");

    let acc_sent = read_frame(&mut bob_ws1).await;
    assert_eq!(acc_sent["type"], "call.sent");
    assert_eq!(acc_sent["request_id"], "c-acc-1");

    let b2_stopped = read_frame(&mut bob_ws2).await;
    assert_eq!(b2_stopped["type"], "call.ended");
    assert_eq!(b2_stopped["from_id"], bob_tid);
    assert_eq!(b2_stopped["from_device_id"], dev_b1);
    assert_eq!(b2_stopped["call_id"], "call-alpha-01");
    assert_eq!(b2_stopped["reason"], "answered_elsewhere");

    // When: Alice sends call.ice and call.media_state to Bob B1
    send_json(
        &mut alice_ws,
        json!({
            "v": 5,
            "type": "call.ice",
            "request_id": "c-ice-1",
            "to_id": bob_tid,
            "to_device_id": dev_b1,
            "call_id": "call-alpha-01",
            "body": "cipher-ice-1",
        }),
    )
    .await;
    assert_eq!(read_frame(&mut alice_ws).await["type"], "call.sent");
    let ice_b1 = read_frame(&mut bob_ws1).await;
    assert_eq!(ice_b1["type"], "call.ice");
    assert_eq!(ice_b1["body"], "cipher-ice-1");

    send_json(
        &mut alice_ws,
        json!({
            "v": 5,
            "type": "call.media_state",
            "request_id": "c-ms-1",
            "to_id": bob_tid,
            "to_device_id": dev_b1,
            "call_id": "call-alpha-01",
            "body": "cipher-muted-audio",
        }),
    )
    .await;
    assert_eq!(read_frame(&mut alice_ws).await["type"], "call.sent");
    let ms_b1 = read_frame(&mut bob_ws1).await;
    assert_eq!(ms_b1["type"], "call.media_state");
    assert_eq!(ms_b1["body"], "cipher-muted-audio");

    // When: Alice starts a 2nd call and Bob B2 declines it
    send_json(
        &mut alice_ws,
        json!({
            "v": 5,
            "type": "call.invite",
            "request_id": "c-inv-2",
            "to_id": bob_tid,
            "call_id": "call-alpha-02",
            "video": false,
            "body": "cipher-offer-2",
        }),
    )
    .await;
    assert_eq!(read_frame(&mut alice_ws).await["type"], "call.sent");
    assert_eq!(read_frame(&mut bob_ws1).await["type"], "call.invited");
    assert_eq!(read_frame(&mut bob_ws2).await["type"], "call.invited");

    send_json(
        &mut bob_ws2,
        json!({
            "v": 5,
            "type": "call.hangup",
            "request_id": "c-dec-2",
            "to_id": alice_tid,
            "call_id": "call-alpha-02",
            "reason": "decline",
        }),
    )
    .await;

    // Then: Alice AND Bob's sibling B1 both receive call.ended(decline)
    assert_eq!(read_frame(&mut bob_ws2).await["type"], "call.sent");
    let ended_alice = read_frame(&mut alice_ws).await;
    assert_eq!(ended_alice["type"], "call.ended");
    assert_eq!(ended_alice["call_id"], "call-alpha-02");
    assert_eq!(ended_alice["reason"], "decline");

    let ended_b1 = read_frame(&mut bob_ws1).await;
    assert_eq!(ended_b1["type"], "call.ended");
    assert_eq!(ended_b1["call_id"], "call-alpha-02");
    assert_eq!(ended_b1["reason"], "decline");

    let _ = alice_ws.close(None).await;
    let _ = bob_ws1.close(None).await;
    let _ = bob_ws2.close(None).await;
    srv.shutdown().await;
}

#[tokio::test]
async fn chiamata_uno_a_uno_solo_online_rifiuta_offline_non_contatti_bloccati_e_self() {
    // Given: Alice and Bob (offline_delivery enabled), plus unrelated Carol
    let srv = TestServer::start(|_| {}).await;
    let (mut alice_ws, _, _, alice_tid, _) =
        connect_auth(srv.address, "alice", 21, None, vec!["offline_delivery"]).await;
    let (mut bob_ws, _, _, bob_tid, _) =
        connect_auth(srv.address, "bob", 22, None, vec!["offline_delivery"]).await;
    let _ = drain_until_type(&mut alice_ws, "queue.drained").await;
    let _ = drain_until_type(&mut bob_ws, "queue.drained").await;
    let (mut carol_ws, _, _, carol_tid, _) =
        connect_auth(srv.address, "carol", 23, None, vec![]).await;

    match_pair(&mut alice_ws, &alice_tid, &mut bob_ws, &bob_tid).await;

    // When: Alice tries self-call
    send_json(
        &mut alice_ws,
        json!({
            "v": 5,
            "type": "call.invite",
            "request_id": "self-call",
            "to_id": alice_tid,
            "call_id": "call-self-01",
            "video": false,
            "body": "offer",
        }),
    )
    .await;
    let err_self = read_frame(&mut alice_ws).await;
    assert_eq!(err_self["code"], "invalid_request");

    // When: Alice tries calling unrelated Carol
    send_json(
        &mut alice_ws,
        json!({
            "v": 5,
            "type": "call.invite",
            "request_id": "stranger-call",
            "to_id": carol_tid,
            "call_id": "call-carol-01",
            "video": false,
            "body": "offer",
        }),
    )
    .await;
    let err_stranger = read_frame(&mut alice_ws).await;
    assert_eq!(err_stranger["code"], "contact_unavailable");

    // When: Bob disconnects and Alice attempts to invite offline Bob
    let _ = bob_ws.close(None).await;
    let _ = drain_until_type(&mut alice_ws, "presence.changed").await;
    send_json(
        &mut alice_ws,
        json!({
            "v": 5,
            "type": "call.invite",
            "request_id": "offline-call",
            "to_id": bob_tid,
            "call_id": "call-offline-01",
            "video": false,
            "body": "offer",
        }),
    )
    .await;
    let err_offline = read_frame(&mut alice_ws).await;

    // Then: rejected as contact_unavailable and NEVER queued into offline SQLite!
    assert_eq!(err_offline["code"], "contact_unavailable");
    assert_eq!(srv.store.cached_offline_queue_depth(), 0);

    // When: Alice matches Carol and then blocks Carol
    match_pair(&mut alice_ws, &alice_tid, &mut carol_ws, &carol_tid).await;
    send_json(
        &mut alice_ws,
        json!({
            "v": 5,
            "type": "contact.block",
            "request_id": "blk-carol",
            "tacitus_id": carol_tid,
        }),
    )
    .await;
    let _ = drain_until_type(&mut alice_ws, "contact.blocked").await;
    send_json(
        &mut alice_ws,
        json!({
            "v": 5,
            "type": "call.invite",
            "request_id": "blocked-call",
            "to_id": carol_tid,
            "call_id": "call-blocked-01",
            "video": false,
            "body": "offer",
        }),
    )
    .await;
    let err_blocked = read_frame(&mut alice_ws).await;
    assert_eq!(err_blocked["code"], "contact_unavailable");

    let _ = alice_ws.close(None).await;
    let _ = carol_ws.close(None).await;
    srv.shutdown().await;
}

#[tokio::test]
async fn chiamata_uno_a_uno_termina_su_disconnessione_chiamato_e_chiamante() {
    // Given: Alice and Bob matched as contacts with offline_delivery so relationships persist across reconnect
    let srv = TestServer::start(|_| {}).await;
    let dev_a = generate_device_id().unwrap();
    let dev_b = generate_device_id().unwrap();

    let (mut alice_ws, _, _, alice_tid, _) = connect_auth(
        srv.address,
        "alice",
        41,
        Some(&dev_a),
        vec!["offline_delivery"],
    )
    .await;
    let (mut bob_ws, _, _, bob_tid, _) = connect_auth(
        srv.address,
        "bob",
        42,
        Some(&dev_b),
        vec!["offline_delivery"],
    )
    .await;
    let _ = drain_until_type(&mut alice_ws, "queue.drained").await;
    let _ = drain_until_type(&mut bob_ws, "queue.drained").await;
    match_pair(&mut alice_ws, &alice_tid, &mut bob_ws, &bob_tid).await;

    // When: Alice invites Bob and Bob accepts, establishing an active 1:1 call
    send_json(
        &mut alice_ws,
        json!({
            "v": 5,
            "type": "call.invite",
            "request_id": "disc-inv-1",
            "to_id": bob_tid,
            "call_id": "call-disc-callee-01",
            "video": false,
            "body": "cipher-offer-1",
        }),
    )
    .await;
    assert_eq!(read_frame(&mut alice_ws).await["type"], "call.sent");
    assert_eq!(read_frame(&mut bob_ws).await["type"], "call.invited");

    send_json(
        &mut bob_ws,
        json!({
            "v": 5,
            "type": "call.accept",
            "request_id": "disc-acc-1",
            "to_id": alice_tid,
            "to_device_id": dev_a,
            "call_id": "call-disc-callee-01",
            "video": false,
            "body": "cipher-answer-1",
        }),
    )
    .await;
    assert_eq!(read_frame(&mut bob_ws).await["type"], "call.sent");
    assert_eq!(read_frame(&mut alice_ws).await["type"], "call.accepted");

    // When: callee (Bob) drops his WebSocket mid-call without sending call.hangup
    let _ = bob_ws.close(None).await;

    // Then: caller (Alice) immediately receives call.ended(reason = "hangup")
    let ended_for_alice = drain_until_type(&mut alice_ws, "call.ended").await;
    assert_eq!(ended_for_alice["from_id"], bob_tid);
    assert_eq!(ended_for_alice["from_device_id"], dev_b);
    assert_eq!(ended_for_alice["call_id"], "call-disc-callee-01");
    assert_eq!(ended_for_alice["reason"], "hangup");

    // Given: Bob reconnects and establishes a second active 1:1 call with Alice
    let (mut bob_ws, _, _, _, _) = connect_auth(
        srv.address,
        "bob",
        42,
        Some(&dev_b),
        vec!["offline_delivery"],
    )
    .await;
    let _ = drain_until_type(&mut bob_ws, "queue.drained").await;
    let _ = drain_until_type(&mut alice_ws, "presence.changed").await;

    send_json(
        &mut alice_ws,
        json!({
            "v": 5,
            "type": "call.invite",
            "request_id": "disc-inv-2",
            "to_id": bob_tid,
            "call_id": "call-disc-caller-02",
            "video": true,
            "body": "cipher-offer-2",
        }),
    )
    .await;
    assert_eq!(read_frame(&mut alice_ws).await["type"], "call.sent");
    assert_eq!(read_frame(&mut bob_ws).await["type"], "call.invited");

    send_json(
        &mut bob_ws,
        json!({
            "v": 5,
            "type": "call.accept",
            "request_id": "disc-acc-2",
            "to_id": alice_tid,
            "to_device_id": dev_a,
            "call_id": "call-disc-caller-02",
            "video": true,
            "body": "cipher-answer-2",
        }),
    )
    .await;
    assert_eq!(read_frame(&mut bob_ws).await["type"], "call.sent");
    assert_eq!(read_frame(&mut alice_ws).await["type"], "call.accepted");

    // When: caller (Alice) drops her WebSocket mid-call without sending call.hangup
    let _ = alice_ws.close(None).await;

    // Then: callee (Bob) immediately receives call.ended(reason = "hangup")
    let ended_for_bob = drain_until_type(&mut bob_ws, "call.ended").await;
    assert_eq!(ended_for_bob["from_id"], alice_tid);
    assert_eq!(ended_for_bob["from_device_id"], dev_a);
    assert_eq!(ended_for_bob["call_id"], "call-disc-caller-02");
    assert_eq!(ended_for_bob["reason"], "hangup");

    let _ = bob_ws.close(None).await;
    srv.shutdown().await;
}

#[tokio::test]
async fn chiamata_uno_a_uno_squillante_termina_su_disconnessione_unico_dispositivo_chiamato() {
    // Given: Alice and Bob matched as contacts, each on a single device
    let srv = TestServer::start(|_| {}).await;
    let dev_a = generate_device_id().unwrap();
    let dev_b = generate_device_id().unwrap();

    let (mut alice_ws, _, _, alice_tid, _) = connect_auth(
        srv.address,
        "alice",
        43,
        Some(&dev_a),
        vec!["offline_delivery"],
    )
    .await;
    let (mut bob_ws, _, _, bob_tid, _) = connect_auth(
        srv.address,
        "bob",
        44,
        Some(&dev_b),
        vec!["offline_delivery"],
    )
    .await;
    let _ = drain_until_type(&mut alice_ws, "queue.drained").await;
    let _ = drain_until_type(&mut bob_ws, "queue.drained").await;
    match_pair(&mut alice_ws, &alice_tid, &mut bob_ws, &bob_tid).await;

    // When: Alice invites Bob (ringing, NOT accepted yet) and Bob's sole device disconnects
    send_json(
        &mut alice_ws,
        json!({
            "v": 5,
            "type": "call.invite",
            "request_id": "ring-inv-1",
            "to_id": bob_tid,
            "call_id": "call-ring-disc-01",
            "video": false,
            "body": "cipher-offer-ring",
        }),
    )
    .await;
    assert_eq!(read_frame(&mut alice_ws).await["type"], "call.sent");
    assert_eq!(read_frame(&mut bob_ws).await["type"], "call.invited");

    let _ = bob_ws.close(None).await;

    // Then: Alice immediately receives call.ended(reason = "hangup") because callee went completely offline
    let ended_for_alice = drain_until_type(&mut alice_ws, "call.ended").await;
    assert_eq!(ended_for_alice["from_id"], bob_tid);
    assert_eq!(ended_for_alice["from_device_id"], dev_b);
    assert_eq!(ended_for_alice["call_id"], "call-ring-disc-01");
    assert_eq!(ended_for_alice["reason"], "hangup");

    // Given: Bob reconnects and Alice starts another ringing call
    let (mut bob_ws, _, _, _, _) = connect_auth(
        srv.address,
        "bob",
        44,
        Some(&dev_b),
        vec!["offline_delivery"],
    )
    .await;
    let _ = drain_until_type(&mut bob_ws, "queue.drained").await;
    let _ = drain_until_type(&mut alice_ws, "presence.changed").await;

    send_json(
        &mut alice_ws,
        json!({
            "v": 5,
            "type": "call.invite",
            "request_id": "ring-inv-2",
            "to_id": bob_tid,
            "call_id": "call-ring-disc-02",
            "video": false,
            "body": "cipher-offer-ring-2",
        }),
    )
    .await;
    assert_eq!(read_frame(&mut alice_ws).await["type"], "call.sent");
    assert_eq!(read_frame(&mut bob_ws).await["type"], "call.invited");

    // When: caller (Alice) disconnects while Bob is still ringing
    let _ = alice_ws.close(None).await;

    // Then: Bob immediately receives call.ended(reason = "hangup") to dismiss the incoming ring
    let ended_for_bob = drain_until_type(&mut bob_ws, "call.ended").await;
    assert_eq!(ended_for_bob["from_id"], alice_tid);
    assert_eq!(ended_for_bob["from_device_id"], dev_a);
    assert_eq!(ended_for_bob["call_id"], "call-ring-disc-02");
    assert_eq!(ended_for_bob["reason"], "hangup");

    let _ = bob_ws.close(None).await;
    srv.shutdown().await;
}

#[tokio::test]
async fn chiamata_uno_a_uno_multidispositivo_companion_sopravvive_a_primo_disconnect_e_termina_su_ultimo()
 {
    // Given: Alice (dev_a1) and Bob (dev_b1 + dev_b2) matched as contacts
    let srv = TestServer::start(|_| {}).await;
    let dev_a1 = generate_device_id().unwrap();
    let dev_b1 = generate_device_id().unwrap();
    let dev_b2 = generate_device_id().unwrap();

    let (mut alice_ws, _, _, alice_tid, _) =
        connect_auth(srv.address, "alice", 45, Some(&dev_a1), vec![]).await;
    let (mut bob_ws1, bob_key, bob_doc, bob_tid, _) =
        connect_auth(srv.address, "bob", 46, Some(&dev_b1), vec![]).await;
    authorize_second_device(&mut bob_ws1, &bob_key, &bob_doc, &dev_b2).await;
    let (mut bob_ws2, _, _, _, _) =
        connect_auth(srv.address, "bob", 46, Some(&dev_b2), vec![]).await;
    let _ = drain_until_type(&mut bob_ws1, "device.presence").await;

    match_pair(&mut alice_ws, &alice_tid, &mut bob_ws1, &bob_tid).await;
    let _ = drain_until_type(&mut bob_ws2, "contact.matched").await;

    // When: Alice invites Bob, Bob B1 accepts, and Bob B2 joins as companion device via call.media_state
    send_json(
        &mut alice_ws,
        json!({
            "v": 5,
            "type": "call.invite",
            "request_id": "comp-inv-1",
            "to_id": bob_tid,
            "call_id": "call-companion-01",
            "video": true,
            "body": "cipher-offer-comp",
        }),
    )
    .await;
    assert_eq!(read_frame(&mut alice_ws).await["type"], "call.sent");
    assert_eq!(read_frame(&mut bob_ws1).await["type"], "call.invited");
    assert_eq!(read_frame(&mut bob_ws2).await["type"], "call.invited");

    send_json(
        &mut bob_ws1,
        json!({
            "v": 5,
            "type": "call.accept",
            "request_id": "comp-acc-1",
            "to_id": alice_tid,
            "to_device_id": dev_a1,
            "call_id": "call-companion-01",
            "video": true,
            "body": "cipher-answer-comp",
        }),
    )
    .await;
    assert_eq!(read_frame(&mut bob_ws1).await["type"], "call.sent");
    assert_eq!(read_frame(&mut alice_ws).await["type"], "call.accepted");
    let b2_answered = read_frame(&mut bob_ws2).await;
    assert_eq!(b2_answered["type"], "call.ended");
    assert_eq!(b2_answered["reason"], "answered_elsewhere");

    // Companion device B2 signals media state into the active call
    send_json(
        &mut bob_ws2,
        json!({
            "v": 5,
            "type": "call.media_state",
            "request_id": "comp-ms-b2",
            "to_id": alice_tid,
            "to_device_id": dev_a1,
            "call_id": "call-companion-01",
            "body": "cipher-companion-join",
        }),
    )
    .await;
    assert_eq!(read_frame(&mut bob_ws2).await["type"], "call.sent");
    let ms_alice = read_frame(&mut alice_ws).await;
    assert_eq!(ms_alice["type"], "call.media_state");
    assert_eq!(ms_alice["from_device_id"], dev_b2);

    // When: Bob's 1st device (B1) disconnects while companion B2 remains connected
    let _ = bob_ws1.close(None).await;
    let presence_b1_down = drain_until_type(&mut alice_ws, "presence.changed").await;
    assert_eq!(presence_b1_down["online"], true);
    assert_eq!(presence_b1_down["devices"], json!([dev_b2]));

    // Send a FIFO barrier call.media_state from Alice to B2: if B1's disconnect had emitted
    // call.ended, it would arrive strictly before this call.sent confirmation!
    send_json(
        &mut alice_ws,
        json!({
            "v": 5,
            "type": "call.media_state",
            "request_id": "comp-probe-alive",
            "to_id": bob_tid,
            "to_device_id": dev_b2,
            "call_id": "call-companion-01",
            "body": "cipher-still-alive",
        }),
    )
    .await;
    loop {
        let frame = read_frame(&mut alice_ws).await;
        assert_ne!(
            frame["type"], "call.ended",
            "call must remain alive while companion device B2 is still connected"
        );
        if frame["type"] == "call.sent" && frame["request_id"] == "comp-probe-alive" {
            break;
        }
    }
    let b2_probe = drain_until_type(&mut bob_ws2, "call.media_state").await;
    assert_eq!(b2_probe["body"], "cipher-still-alive");

    // When: Bob's 2nd device (B2) also disconnects
    let _ = bob_ws2.close(None).await;

    // Then: Alice immediately receives call.ended(reason = "hangup")
    let ended_for_alice = drain_until_type(&mut alice_ws, "call.ended").await;
    assert_eq!(ended_for_alice["from_id"], bob_tid);
    assert_eq!(ended_for_alice["from_device_id"], dev_b2);
    assert_eq!(ended_for_alice["call_id"], "call-companion-01");
    assert_eq!(ended_for_alice["reason"], "hangup");

    let _ = alice_ws.close(None).await;
    srv.shutdown().await;
}

#[tokio::test]
async fn chiamata_uno_a_uno_termina_su_rimozione_o_blocco_contatto_e_non_duplica_dopo_hangup() {
    // Given: Alice, Bob, and Carol matched as contacts
    let srv = TestServer::start(|_| {}).await;
    let dev_a = generate_device_id().unwrap();
    let dev_b = generate_device_id().unwrap();
    let dev_c = generate_device_id().unwrap();

    let (mut alice_ws, _, _, alice_tid, _) =
        connect_auth(srv.address, "alice", 47, Some(&dev_a), vec![]).await;
    let (mut bob_ws, _, _, bob_tid, _) =
        connect_auth(srv.address, "bob", 48, Some(&dev_b), vec![]).await;
    let (mut carol_ws, _, _, carol_tid, _) =
        connect_auth(srv.address, "carol", 49, Some(&dev_c), vec![]).await;

    match_pair(&mut alice_ws, &alice_tid, &mut bob_ws, &bob_tid).await;
    match_pair(&mut alice_ws, &alice_tid, &mut carol_ws, &carol_tid).await;

    // When: Alice and Bob have an active 1:1 call and Alice removes Bob as a contact
    send_json(
        &mut alice_ws,
        json!({
            "v": 5,
            "type": "call.invite",
            "request_id": "rem-inv-1",
            "to_id": bob_tid,
            "call_id": "call-remove-peer-01",
            "video": false,
            "body": "cipher-offer-rem",
        }),
    )
    .await;
    assert_eq!(read_frame(&mut alice_ws).await["type"], "call.sent");
    assert_eq!(read_frame(&mut bob_ws).await["type"], "call.invited");
    send_json(
        &mut bob_ws,
        json!({
            "v": 5,
            "type": "call.accept",
            "request_id": "rem-acc-1",
            "to_id": alice_tid,
            "to_device_id": dev_a,
            "call_id": "call-remove-peer-01",
            "video": false,
            "body": "cipher-answer-rem",
        }),
    )
    .await;
    assert_eq!(read_frame(&mut bob_ws).await["type"], "call.sent");
    assert_eq!(read_frame(&mut alice_ws).await["type"], "call.accepted");

    send_json(
        &mut alice_ws,
        json!({
            "v": 5,
            "type": "contact.remove",
            "request_id": "rem-bob",
            "tacitus_id": bob_tid,
        }),
    )
    .await;
    let _ = drain_until_type(&mut alice_ws, "contact.removed").await;

    // Then: Bob receives call.ended(reason = "hangup") alongside contact.state
    let ended_bob_remove = drain_until_type(&mut bob_ws, "call.ended").await;
    assert_eq!(ended_bob_remove["from_id"], alice_tid);
    assert_eq!(ended_bob_remove["from_device_id"], dev_a);
    assert_eq!(ended_bob_remove["call_id"], "call-remove-peer-01");
    assert_eq!(ended_bob_remove["reason"], "hangup");
    let _ = drain_until_type(&mut bob_ws, "contact.state").await;

    // When: Alice and Bob re-match, start a new call, and Alice blocks Bob
    match_pair(&mut alice_ws, &alice_tid, &mut bob_ws, &bob_tid).await;
    send_json(
        &mut alice_ws,
        json!({
            "v": 5,
            "type": "call.invite",
            "request_id": "blk-inv-1",
            "to_id": bob_tid,
            "call_id": "call-block-peer-01",
            "video": false,
            "body": "cipher-offer-blk",
        }),
    )
    .await;
    assert_eq!(read_frame(&mut alice_ws).await["type"], "call.sent");
    assert_eq!(read_frame(&mut bob_ws).await["type"], "call.invited");

    send_json(
        &mut alice_ws,
        json!({
            "v": 5,
            "type": "contact.block",
            "request_id": "blk-bob",
            "tacitus_id": bob_tid,
        }),
    )
    .await;
    let _ = drain_until_type(&mut alice_ws, "contact.blocked").await;

    // Then: Bob receives call.ended(reason = "hangup")
    let ended_bob_block = drain_until_type(&mut bob_ws, "call.ended").await;
    assert_eq!(ended_bob_block["from_id"], alice_tid);
    assert_eq!(ended_bob_block["from_device_id"], dev_a);
    assert_eq!(ended_bob_block["call_id"], "call-block-peer-01");
    assert_eq!(ended_bob_block["reason"], "hangup");

    // When: Alice and Carol complete a normal call.hangup and Carol then disconnects
    send_json(
        &mut alice_ws,
        json!({
            "v": 5,
            "type": "call.invite",
            "request_id": "hup-inv-1",
            "to_id": carol_tid,
            "call_id": "call-normal-hangup-01",
            "video": false,
            "body": "cipher-offer-hup",
        }),
    )
    .await;
    assert_eq!(read_frame(&mut alice_ws).await["type"], "call.sent");
    assert_eq!(read_frame(&mut carol_ws).await["type"], "call.invited");
    send_json(
        &mut carol_ws,
        json!({
            "v": 5,
            "type": "call.accept",
            "request_id": "hup-acc-1",
            "to_id": alice_tid,
            "to_device_id": dev_a,
            "call_id": "call-normal-hangup-01",
            "video": false,
            "body": "cipher-answer-hup",
        }),
    )
    .await;
    assert_eq!(read_frame(&mut carol_ws).await["type"], "call.sent");
    assert_eq!(read_frame(&mut alice_ws).await["type"], "call.accepted");

    send_json(
        &mut carol_ws,
        json!({
            "v": 5,
            "type": "call.hangup",
            "request_id": "hup-end-1",
            "to_id": alice_tid,
            "to_device_id": dev_a,
            "call_id": "call-normal-hangup-01",
            "reason": "hangup",
        }),
    )
    .await;
    assert_eq!(read_frame(&mut carol_ws).await["type"], "call.sent");
    let ended_normal = read_frame(&mut alice_ws).await;
    assert_eq!(ended_normal["type"], "call.ended");
    assert_eq!(ended_normal["call_id"], "call-normal-hangup-01");

    let _ = carol_ws.close(None).await;
    let _ = drain_until_type(&mut alice_ws, "presence.changed").await;

    // FIFO barrier via device.list confirms NO duplicate call.ended was emitted on Carol's disconnect
    send_json(
        &mut alice_ws,
        json!({
            "v": 5,
            "type": "device.list",
            "request_id": "probe-no-dup-ended",
        }),
    )
    .await;
    loop {
        let frame = read_frame(&mut alice_ws).await;
        assert_ne!(
            frame["type"], "call.ended",
            "no duplicate call.ended should be emitted after explicit call.hangup"
        );
        if frame["type"] == "device.list.state" && frame["request_id"] == "probe-no-dup-ended" {
            break;
        }
    }

    let _ = alice_ws.close(None).await;
    let _ = bob_ws.close(None).await;
    srv.shutdown().await;
}

#[tokio::test]
async fn chiamata_uno_a_uno_squillante_multidispositivo_e_sostituzione_sessione() {
    // Given: Alice (dev_a1) and Bob (dev_b1 + dev_b2) matched as contacts
    let srv = TestServer::start(|_| {}).await;
    let dev_a1 = generate_device_id().unwrap();
    let dev_b1 = generate_device_id().unwrap();
    let dev_b2 = generate_device_id().unwrap();

    let (mut alice_ws, _, _, alice_tid, _) =
        connect_auth(srv.address, "alice", 50, Some(&dev_a1), vec![]).await;
    let (mut bob_ws1, bob_key, bob_doc, bob_tid, _) =
        connect_auth(srv.address, "bob", 51, Some(&dev_b1), vec![]).await;
    authorize_second_device(&mut bob_ws1, &bob_key, &bob_doc, &dev_b2).await;
    let (mut bob_ws2, _, _, _, _) =
        connect_auth(srv.address, "bob", 51, Some(&dev_b2), vec![]).await;
    let _ = drain_until_type(&mut bob_ws1, "device.presence").await;

    match_pair(&mut alice_ws, &alice_tid, &mut bob_ws1, &bob_tid).await;
    let _ = drain_until_type(&mut bob_ws2, "contact.matched").await;

    // When: Alice invites Bob (ringing on both B1 and B2) and B1 disconnects while B2 is still online
    send_json(
        &mut alice_ws,
        json!({
            "v": 5,
            "type": "call.invite",
            "request_id": "ring-md-inv-1",
            "to_id": bob_tid,
            "call_id": "call-ring-md-01",
            "video": false,
            "body": "cipher-offer-ring-md",
        }),
    )
    .await;
    assert_eq!(read_frame(&mut alice_ws).await["type"], "call.sent");
    assert_eq!(read_frame(&mut bob_ws1).await["type"], "call.invited");
    assert_eq!(read_frame(&mut bob_ws2).await["type"], "call.invited");

    let _ = bob_ws1.close(None).await;
    let presence = drain_until_type(&mut alice_ws, "presence.changed").await;
    assert_eq!(presence["online"], true);
    assert_eq!(presence["devices"], json!([dev_b2]));

    // Then: call stays ringing (no call.ended emitted while B2 is still online)
    send_json(
        &mut alice_ws,
        json!({
            "v": 5,
            "type": "device.list",
            "request_id": "probe-ring-still-alive",
        }),
    )
    .await;
    loop {
        let frame = read_frame(&mut alice_ws).await;
        assert_ne!(
            frame["type"], "call.ended",
            "ringing call must not end while callee still has an online device"
        );
        if frame["type"] == "device.list.state" && frame["request_id"] == "probe-ring-still-alive" {
            break;
        }
    }

    // When: Bob B2 accepts and then refreshes its browser tab (reconnecting with the SAME dev_b2 -> session replacement)
    send_json(
        &mut bob_ws2,
        json!({
            "v": 5,
            "type": "call.accept",
            "request_id": "ring-md-acc-1",
            "to_id": alice_tid,
            "to_device_id": dev_a1,
            "call_id": "call-ring-md-01",
            "video": false,
            "body": "cipher-answer-ring-md",
        }),
    )
    .await;
    assert_eq!(
        drain_until_type(&mut bob_ws2, "call.sent").await["request_id"],
        "ring-md-acc-1"
    );
    assert_eq!(read_frame(&mut alice_ws).await["type"], "call.accepted");

    let (mut bob_ws2_reconnected, _, _, _, _) =
        connect_auth(srv.address, "bob", 51, Some(&dev_b2), vec![]).await;

    // Then: Alice immediately receives call.ended(reason = "hangup") because Bob's active call session was replaced
    let ended_replaced = drain_until_type(&mut alice_ws, "call.ended").await;
    assert_eq!(ended_replaced["from_id"], bob_tid);
    assert_eq!(ended_replaced["from_device_id"], dev_b2);
    assert_eq!(ended_replaced["call_id"], "call-ring-md-01");
    assert_eq!(ended_replaced["reason"], "hangup");

    let _ = alice_ws.close(None).await;
    let _ = bob_ws2.close(None).await;
    let _ = bob_ws2_reconnected.close(None).await;
    srv.shutdown().await;
}

#[tokio::test]
async fn chiamata_gruppo_join_unsolicited_state_signal_cap_8_e_cleanup_su_disconnect_leave_remove_delete()
 {
    // Given: Group G with creator Alice, Bob (2 devices), Carol, and extra members up to 9
    let srv = TestServer::start(|_| {}).await;
    let gid = generate_group_id().unwrap();
    let group_name = "CallSquad";

    let dev_a = generate_device_id().unwrap();
    let dev_b1 = generate_device_id().unwrap();
    let dev_b2 = generate_device_id().unwrap();
    let dev_c = generate_device_id().unwrap();

    let (mut alice_ws, alice_key, alice_doc, alice_tid, _) =
        connect_auth(srv.address, "alice", 31, Some(&dev_a), vec!["groups"]).await;
    let (mut bob_ws1, bob_key, bob_doc, bob_tid, _) =
        connect_auth(srv.address, "bob", 32, Some(&dev_b1), vec!["groups"]).await;
    authorize_second_device(&mut bob_ws1, &bob_key, &bob_doc, &dev_b2).await;
    let (mut bob_ws2, _, _, _, _) =
        connect_auth(srv.address, "bob", 32, Some(&dev_b2), vec!["groups"]).await;
    let _ = drain_until_type(&mut bob_ws1, "device.presence").await;
    let (mut carol_ws, _, carol_doc, carol_tid, _) =
        connect_auth(srv.address, "carol", 33, Some(&dev_c), vec!["groups"]).await;

    // Alice and Bob (B1 + B2) join group G (Carol does NOT join yet!)
    let _ = join_group_as_member(
        &mut alice_ws,
        &alice_key,
        &alice_doc,
        &alice_doc,
        &gid,
        group_name,
    )
    .await;
    let _ = join_group_as_member(
        &mut bob_ws1,
        &alice_key,
        &alice_doc,
        &bob_doc,
        &gid,
        group_name,
    )
    .await;
    let _ = drain_until_type(&mut alice_ws, "group.member.online").await;
    let _ = join_group_as_member(
        &mut bob_ws2,
        &alice_key,
        &alice_doc,
        &bob_doc,
        &gid,
        group_name,
    )
    .await;
    let _ = drain_until_type(&mut alice_ws, "group.member.online").await;
    let _ = drain_until_type(&mut bob_ws1, "group.member.online").await;

    // When: Alice joins group call with audio-only
    send_json(
        &mut alice_ws,
        json!({
            "v": 5,
            "type": "group.call.join",
            "request_id": "gcj-a",
            "group_id": gid,
            "video": false,
        }),
    )
    .await;

    // Then: Alice receives group.call.state; Bob B1 & B2 receive group.call.participant_joined
    let state_a = read_frame(&mut alice_ws).await;
    assert_eq!(state_a["type"], "group.call.state");
    assert_eq!(state_a["request_id"], "gcj-a");
    assert_eq!(state_a["group_id"], gid);
    assert_eq!(
        state_a["participants"],
        json!([{ "tacitus_id": alice_tid, "device_id": dev_a, "video": false }])
    );
    let joined_b1 = read_frame(&mut bob_ws1).await;
    let joined_b2 = read_frame(&mut bob_ws2).await;
    assert_eq!(joined_b1["type"], "group.call.participant_joined");
    assert_eq!(joined_b1["tacitus_id"], alice_tid);
    assert_eq!(joined_b2["type"], "group.call.participant_joined");

    // When: Carol now joins group G while call is active
    let _ = join_group_as_member(
        &mut carol_ws,
        &alice_key,
        &alice_doc,
        &carol_doc,
        &gid,
        group_name,
    )
    .await;

    // Then: Carol IMMEDIATELY receives unsolicited group.call.state (no request_id) right after group.state!
    let unsolicited_state = read_frame(&mut carol_ws).await;
    assert_eq!(unsolicited_state["type"], "group.call.state");
    assert!(unsolicited_state.get("request_id").is_none());
    assert_eq!(unsolicited_state["group_id"], gid);
    assert_eq!(
        unsolicited_state["participants"],
        json!([{ "tacitus_id": alice_tid, "device_id": dev_a, "video": false }])
    );
    let _ = drain_until_type(&mut alice_ws, "group.member.online").await;
    let _ = drain_until_type(&mut bob_ws1, "group.member.online").await;
    let _ = drain_until_type(&mut bob_ws2, "group.member.online").await;

    // When: Bob B1 attempts group.call.signal BEFORE joining the call -> contact_unavailable
    send_json(
        &mut bob_ws1,
        json!({
            "v": 5,
            "type": "group.call.signal",
            "request_id": "gcs-early",
            "group_id": gid,
            "to_id": alice_tid,
            "to_device_id": dev_a,
            "signal_kind": "offer",
            "body": "opaque",
        }),
    )
    .await;
    assert_eq!(
        read_frame(&mut bob_ws1).await["code"],
        "contact_unavailable"
    );

    // When: Bob B1 joins call and sends group.call.signal to Alice (in call) and Carol (NOT in call)
    send_json(
        &mut bob_ws1,
        json!({
            "v": 5,
            "type": "group.call.join",
            "request_id": "gcj-b1",
            "group_id": gid,
            "video": true,
        }),
    )
    .await;
    let state_b1 = read_frame(&mut bob_ws1).await;
    assert_eq!(state_b1["type"], "group.call.state");
    assert_eq!(state_b1["participants"].as_array().unwrap().len(), 2);
    assert_eq!(
        read_frame(&mut alice_ws).await["type"],
        "group.call.participant_joined"
    );
    // Bob's sibling B2 and Carol also receive participant_joined
    assert_eq!(
        read_frame(&mut bob_ws2).await["type"],
        "group.call.participant_joined"
    );
    assert_eq!(
        read_frame(&mut carol_ws).await["type"],
        "group.call.participant_joined"
    );

    // Signal to Carol (not in call) -> contact_unavailable
    send_json(
        &mut bob_ws1,
        json!({
            "v": 5,
            "type": "group.call.signal",
            "request_id": "gcs-carol-not-in-call",
            "group_id": gid,
            "to_id": carol_tid,
            "to_device_id": dev_c,
            "signal_kind": "media_key",
            "body": "opaque-key",
        }),
    )
    .await;
    assert_eq!(
        read_frame(&mut bob_ws1).await["code"],
        "contact_unavailable"
    );

    // Signal to Alice (in call) -> delivered + call.sent confirmation
    send_json(
        &mut bob_ws1,
        json!({
            "v": 5,
            "type": "group.call.signal",
            "request_id": "gcs-to-alice",
            "group_id": gid,
            "to_id": alice_tid,
            "to_device_id": dev_a,
            "signal_kind": "media_key",
            "body": "encrypted-sframe-key",
        }),
    )
    .await;
    let sig_sent = read_frame(&mut bob_ws1).await;
    assert_eq!(sig_sent["type"], "call.sent");
    assert_eq!(sig_sent["request_id"], "gcs-to-alice");
    let sig_rx = read_frame(&mut alice_ws).await;
    assert_eq!(sig_rx["type"], "group.call.signal");
    assert_eq!(sig_rx["group_id"], gid);
    assert_eq!(sig_rx["from_id"], bob_tid);
    assert_eq!(sig_rx["from_device_id"], dev_b1);
    assert_eq!(sig_rx["signal_kind"], "media_key");
    assert_eq!(sig_rx["body"], "encrypted-sframe-key");

    // Cap enforcement: fill up to 8 participants (Alice, Bob B1, Carol + 5 more = 8), then 9th fails with server_busy
    send_json(
        &mut carol_ws,
        json!({ "v": 5, "type": "group.call.join", "request_id": "gcj-c", "group_id": gid, "video": false }),
    )
    .await;
    assert_eq!(read_frame(&mut carol_ws).await["type"], "group.call.state");
    let _ = drain_until_type(&mut alice_ws, "group.call.participant_joined").await;
    let _ = drain_until_type(&mut bob_ws1, "group.call.participant_joined").await;
    let _ = drain_until_type(&mut bob_ws2, "group.call.participant_joined").await;

    let mut extra_sockets = Vec::new();
    for idx in 0..5_u8 {
        let seed = 40 + idx;
        let nick = format!("mem{idx}");
        let dev = generate_device_id().unwrap();
        let (mut ws, _, doc, tid, _) =
            connect_auth(srv.address, &nick, seed, Some(&dev), vec!["groups"]).await;
        let _ = join_group_as_member(&mut ws, &alice_key, &alice_doc, &doc, &gid, group_name).await;
        let _ = drain_until_type(&mut ws, "group.call.state").await;
        send_json(
            &mut ws,
            json!({ "v": 5, "type": "group.call.join", "request_id": format!("gcj-{idx}"), "group_id": gid, "video": false }),
        )
        .await;
        let st = read_frame(&mut ws).await;
        assert_eq!(st["type"], "group.call.state");
        assert_eq!(
            st["participants"].as_array().unwrap().len(),
            4 + idx as usize
        );
        extra_sockets.push((ws, doc, tid, dev));
    }

    // 9th participant (Bob B2) trying to join must receive server_busy (CapacitaEsaurita)
    send_json(
        &mut bob_ws2,
        json!({ "v": 5, "type": "group.call.join", "request_id": "gcj-9th", "group_id": gid, "video": false }),
    )
    .await;
    let cap_err = drain_until_type(&mut bob_ws2, "error").await;
    assert_eq!(cap_err["request_id"], "gcj-9th");
    assert_eq!(cap_err["code"], "server_busy");

    // Existing participant (Alice) toggling video while at 8/8 still succeeds!
    send_json(
        &mut alice_ws,
        json!({ "v": 5, "type": "group.call.join", "request_id": "gcj-a-vid", "group_id": gid, "video": true }),
    )
    .await;
    let vid_state = drain_until_type(&mut alice_ws, "group.call.state").await;
    assert_eq!(vid_state["request_id"], "gcj-a-vid");
    assert_eq!(vid_state["participants"].as_array().unwrap().len(), 8);

    // Cleanup 1: Bob B1 disconnects -> Alice receives group.call.participant_left for Bob B1
    let _ = bob_ws1.close(None).await;
    let left_disc = drain_until_type(&mut alice_ws, "group.call.participant_left").await;
    assert_eq!(left_disc["group_id"], gid);
    assert_eq!(left_disc["tacitus_id"], bob_tid);
    assert_eq!(left_disc["device_id"], dev_b1);

    // Cleanup 2: Carol sends group.leave -> Alice receives group.call.participant_left for Carol
    send_json(
        &mut carol_ws,
        json!({ "v": 5, "type": "group.leave", "request_id": "gl-carol", "group_id": gid }),
    )
    .await;
    let _ = drain_until_type(&mut carol_ws, "group.left").await;
    let left_grp = drain_until_type(&mut alice_ws, "group.call.participant_left").await;
    assert_eq!(left_grp["tacitus_id"], carol_tid);
    assert_eq!(left_grp["device_id"], dev_c);

    // Cleanup 3: Alice removes extra member 0 -> remaining member 1 receives participant_left for member 0
    let (_m0_ws, m0_doc, m0_tid, m0_dev) = extra_sockets.remove(0);
    let gid_bytes = parse_group_id(&gid).unwrap();
    let rev_sig = alice_key
        .sign(&group_revoke_payload(&gid_bytes, alice_doc.id(), m0_doc.id(), 2).unwrap())
        .unwrap();
    send_json(
        &mut alice_ws,
        json!({
            "v": 5,
            "type": "group.member.remove",
            "request_id": "grm-m0",
            "group_id": gid,
            "target_id": m0_tid,
            "epoch": 2,
            "revocation_signature": URL_SAFE_NO_PAD.encode(&rev_sig),
        }),
    )
    .await;
    let _ = drain_until_type(&mut alice_ws, "group.member.removed").await;
    let left_rev = drain_until(&mut extra_sockets[0].0, |f| {
        f["type"] == "group.call.participant_left" && f["tacitus_id"] == m0_tid
    })
    .await;
    assert_eq!(left_rev["tacitus_id"], m0_tid);
    assert_eq!(left_rev["device_id"], m0_dev);

    // Cleanup 4: explicit group.call.leave by member 1
    let m1_tid = extra_sockets[0].2.clone();
    let m1_dev = extra_sockets[0].3.clone();
    send_json(
        &mut extra_sockets[0].0,
        json!({ "v": 5, "type": "group.call.leave", "request_id": "gcl-m1", "group_id": gid }),
    )
    .await;
    let left_state = drain_until_type(&mut extra_sockets[0].0, "group.call.state").await;
    assert_eq!(left_state["request_id"], "gcl-m1");
    let left_notice = drain_until(&mut alice_ws, |f| {
        f["type"] == "group.call.participant_left" && f["tacitus_id"] == m1_tid
    })
    .await;
    assert_eq!(left_notice["tacitus_id"], m1_tid);
    assert_eq!(left_notice["device_id"], m1_dev);

    // Cleanup 5: Alice dissolves group -> remaining online participant gets participant_left + group.dissolved
    let dis_sig = alice_key
        .sign(&group_dissolve_payload(&gid_bytes, alice_doc.id()).unwrap())
        .unwrap();
    send_json(
        &mut alice_ws,
        json!({
            "v": 5,
            "type": "group.delete",
            "request_id": "gdel-1",
            "group_id": gid,
            "dissolution_signature": URL_SAFE_NO_PAD.encode(&dis_sig),
        }),
    )
    .await;
    let _ = drain_until_type(&mut alice_ws, "group.deleted").await;
    let _ = drain_until_type(&mut bob_ws2, "group.call.participant_left").await;
    let dissolved = drain_until_type(&mut bob_ws2, "group.dissolved").await;
    assert_eq!(dissolved["group_id"], gid);

    let _ = alice_ws.close(None).await;
    let _ = bob_ws2.close(None).await;
    let _ = carol_ws.close(None).await;
    srv.shutdown().await;
}

#[tokio::test]
async fn voice_blob_http_upload_download_media_token_turn_rate_limit_e_sicurezza() {
    // Given: server configured with STUN + TURN + explicit public origin
    let srv = TestServer::start(|cfg| {
        cfg.ice_stun_urls = vec!["stun:stun.l.google.com:19302".into()];
        cfg.turn = Some(TurnConfig {
            urls: vec![
                "turn:turn.tacitus.example:3478?transport=udp".into(),
                "turns:turn.tacitus.example:5349?transport=tcp".into(),
            ],
            secret: "turn-shared-secret-v4".into(),
        });
    })
    .await;

    // When: Alice and Bob authenticate over WebSocket
    let (mut alice_ws, _, _, alice_tid, alice_ready) =
        connect_auth(srv.address, "alice", 51, None, vec![]).await;
    let (mut bob_ws, _, _, _, bob_ready) = connect_auth(srv.address, "bob", 52, None, vec![]).await;

    // Then: auth.ready delivers media_token and STUN + RFC 5389 TURN ice_servers
    let alice_token = alice_ready["media_token"]
        .as_str()
        .expect("media_token presente")
        .to_owned();
    let bob_token = bob_ready["media_token"]
        .as_str()
        .expect("media_token bob presente")
        .to_owned();
    let ice_servers = alice_ready["ice_servers"]
        .as_array()
        .expect("ice_servers presente");
    assert_eq!(ice_servers.len(), 2);
    assert_eq!(
        ice_servers[0]["urls"],
        json!(["stun:stun.l.google.com:19302"])
    );
    assert!(ice_servers[0].get("username").is_none());
    let turn_user = ice_servers[1]["username"].as_str().unwrap();
    let turn_cred = ice_servers[1]["credential"].as_str().unwrap();
    assert!(turn_user.ends_with(&format!(":{}", &alice_tid[..11])));
    let expected_cred = STANDARD.encode(hmac_sha1(b"turn-shared-secret-v4", turn_user.as_bytes()));
    assert_eq!(turn_cred, expected_cred);

    let http = reqwest::Client::new();
    let base = format!("http://{}", srv.address);
    let voice_cipher = vec![0x42_u8; 4096];

    // Security: missing or invalid bearer token -> 401
    let unauth_post = http
        .post(format!("{base}/ws/media/voice"))
        .body(voice_cipher.clone())
        .send()
        .await
        .unwrap();
    assert_eq!(unauth_post.status(), 401);

    let bad_token_post = http
        .post(format!("{base}/api/v4/media/voice"))
        .header("authorization", "Bearer invalid.token")
        .body(voice_cipher.clone())
        .send()
        .await
        .unwrap();
    assert_eq!(bad_token_post.status(), 401);

    // Security: disallowed Origin -> 403
    let bad_origin = http
        .post(format!("{base}/ws/media/voice"))
        .header("authorization", format!("Bearer {alice_token}"))
        .header("origin", "https://evil.example")
        .body(voice_cipher.clone())
        .send()
        .await
        .unwrap();
    assert_eq!(bad_origin.status(), 403);

    // Validation: empty body -> 400; oversized (> 2 MiB) -> 413
    let empty_resp = http
        .post(format!("{base}/ws/media/voice"))
        .header("authorization", format!("Bearer {alice_token}"))
        .header("origin", "https://tacitus.example")
        .body(Vec::<u8>::new())
        .send()
        .await
        .unwrap();
    assert_eq!(empty_resp.status(), 400);

    let over_exact = http
        .post(format!("{base}/api/v4/media/voice"))
        .header("authorization", format!("Bearer {alice_token}"))
        .body(vec![0x11_u8; MAX_VOICE_BLOB_BYTES + 1])
        .send()
        .await
        .unwrap();
    assert_eq!(over_exact.status(), 413);

    let over_limit = http
        .post(format!("{base}/api/v4/media/voice"))
        .header("authorization", format!("Bearer {alice_token}"))
        .body(vec![0x11_u8; MAX_VOICE_BLOB_BYTES + 4096])
        .send()
        .await
        .unwrap();
    assert_eq!(over_limit.status(), 413);

    // Happy path 1: upload on /ws/media/voice, download on /api/v4/media/voice/{blob_id} (no Origin)
    let upload_1 = http
        .post(format!("{base}/ws/media/voice"))
        .header("authorization", format!("Bearer {alice_token}"))
        .header("origin", "https://tacitus.example")
        .body(voice_cipher.clone())
        .send()
        .await
        .unwrap();
    assert_eq!(upload_1.status(), 201);
    let meta_1: Value = serde_json::from_slice(&upload_1.bytes().await.unwrap()).unwrap();
    let blob_id_1 = meta_1["blob_id"].as_str().unwrap().to_owned();
    assert_eq!(blob_id_1.len(), 43);
    assert_eq!(meta_1["size_bytes"], voice_cipher.len());
    let now = SqliteStore::now_unix_secs();
    let exp_1 = meta_1["expires_at"].as_i64().unwrap();
    assert!((exp_1 - (now + VOICE_BLOB_TTL_SECS)).abs() <= 10);

    let download_1 = http
        .get(format!("{base}/api/v4/media/voice/{blob_id_1}"))
        .header("authorization", format!("Bearer {bob_token}"))
        .send()
        .await
        .unwrap();
    assert_eq!(download_1.status(), 200);
    assert_eq!(
        download_1
            .headers()
            .get("content-type")
            .unwrap()
            .to_str()
            .unwrap(),
        "application/octet-stream"
    );
    assert_eq!(
        download_1
            .headers()
            .get("cache-control")
            .unwrap()
            .to_str()
            .unwrap(),
        "private, max-age=86400"
    );
    assert_eq!(
        download_1.bytes().await.unwrap().as_ref(),
        voice_cipher.as_slice()
    );

    // Happy path 2: upload on /api/v4/media/voice, download on /ws/media/voice/{blob_id}
    let voice_cipher_2 = vec![0x99_u8; 512];
    let upload_2 = http
        .post(format!("{base}/api/v4/media/voice"))
        .header("authorization", format!("Bearer {bob_token}"))
        .body(voice_cipher_2.clone())
        .send()
        .await
        .unwrap();
    assert_eq!(upload_2.status(), 201);
    let meta_2: Value = serde_json::from_slice(&upload_2.bytes().await.unwrap()).unwrap();
    let blob_id_2 = meta_2["blob_id"].as_str().unwrap().to_owned();

    let download_2 = http
        .get(format!("{base}/ws/media/voice/{blob_id_2}"))
        .header("authorization", format!("Bearer {alice_token}"))
        .header("origin", "https://tacitus.example")
        .send()
        .await
        .unwrap();
    assert_eq!(download_2.status(), 200);
    assert_eq!(
        download_2.bytes().await.unwrap().as_ref(),
        voice_cipher_2.as_slice()
    );

    // Missing / expired / bad-origin GET checks
    let not_found = http
        .get(format!(
            "{base}/api/v4/media/voice/nonexistent_blob_id_1234567890"
        ))
        .header("authorization", format!("Bearer {alice_token}"))
        .send()
        .await
        .unwrap();
    assert_eq!(not_found.status(), 404);

    let bad_origin_get = http
        .get(format!("{base}/api/v4/media/voice/{blob_id_1}"))
        .header("authorization", format!("Bearer {alice_token}"))
        .header("origin", "https://evil.example")
        .send()
        .await
        .unwrap();
    assert_eq!(bad_origin_get.status(), 403);

    // Purge expired blobs past 7-day TTL -> GET returns 404
    let deleted = srv
        .store
        .pulisci_voice_blobs_scaduti(now + VOICE_BLOB_TTL_SECS + 60)
        .unwrap();
    assert_eq!(deleted, 2);
    let gone = http
        .get(format!("{base}/api/v4/media/voice/{blob_id_1}"))
        .header("authorization", format!("Bearer {alice_token}"))
        .send()
        .await
        .unwrap();
    assert_eq!(gone.status(), 404);

    // Rate limit: 20 uploads per 60s per identity -> 21st returns 429 (Bob already used 1 above -> 19 more OK, 20th -> 429)
    for _ in 0..19 {
        let res = http
            .post(format!("{base}/api/v4/media/voice"))
            .header("authorization", format!("Bearer {bob_token}"))
            .body(vec![0x77_u8; 32])
            .send()
            .await
            .unwrap();
        assert_eq!(res.status(), 201);
    }
    let rate_limited = http
        .post(format!("{base}/api/v4/media/voice"))
        .header("authorization", format!("Bearer {bob_token}"))
        .body(vec![0x77_u8; 32])
        .send()
        .await
        .unwrap();
    assert_eq!(rate_limited.status(), 429);

    let _ = alice_ws.close(None).await;
    let _ = bob_ws.close(None).await;
    srv.shutdown().await;
}

#[tokio::test]
async fn voice_blob_download_applica_rate_limit_per_identita_con_retry_after() {
    // Given: running server, authenticated Alice & Bob, and one encrypted voice blob
    let srv = TestServer::start(|_| {}).await;
    let (mut alice_ws, _, _, _, alice_ready) =
        connect_auth(srv.address, "alice", 61, None, vec![]).await;
    let (mut bob_ws, _, _, _, bob_ready) = connect_auth(srv.address, "bob", 62, None, vec![]).await;
    let alice_token = alice_ready["media_token"].as_str().unwrap().to_owned();
    let bob_token = bob_ready["media_token"].as_str().unwrap().to_owned();

    let http = reqwest::Client::new();
    let base = format!("http://{}", srv.address);
    let voice_cipher = vec![0xAB_u8; 128];

    let upload = http
        .post(format!("{base}/api/v4/media/voice"))
        .header("authorization", format!("Bearer {alice_token}"))
        .body(voice_cipher.clone())
        .send()
        .await
        .unwrap();
    assert_eq!(upload.status(), 201);
    let meta: Value = serde_json::from_slice(&upload.bytes().await.unwrap()).unwrap();
    let blob_id = meta["blob_id"].as_str().unwrap().to_owned();

    // When: Alice exhausts her 120 downloads/60s budget, then attempts a 121st download
    for attempt in 0..120 {
        let resp = http
            .get(format!("{base}/api/v4/media/voice/{blob_id}"))
            .header("authorization", format!("Bearer {alice_token}"))
            .send()
            .await
            .unwrap();
        assert_eq!(resp.status(), 200, "download #{attempt} should succeed");
    }
    let throttled = http
        .get(format!("{base}/ws/media/voice/{blob_id}"))
        .header("authorization", format!("Bearer {alice_token}"))
        .send()
        .await
        .unwrap();

    // Then: 121st download returns 429 Too Many Requests with Retry-After: 60
    assert_eq!(throttled.status(), 429);
    assert_eq!(
        throttled
            .headers()
            .get("retry-after")
            .and_then(|v| v.to_str().ok()),
        Some("60")
    );

    // Then: Bob (different identity) is unaffected and can still download cleanly
    let bob_download = http
        .get(format!("{base}/api/v4/media/voice/{blob_id}"))
        .header("authorization", format!("Bearer {bob_token}"))
        .send()
        .await
        .unwrap();
    assert_eq!(bob_download.status(), 200);
    assert_eq!(
        bob_download.bytes().await.unwrap().as_ref(),
        voice_cipher.as_slice()
    );

    // Then: Alice's upload rate-limit bucket remains independent from her download bucket
    let alice_upload_after = http
        .post(format!("{base}/api/v4/media/voice"))
        .header("authorization", format!("Bearer {alice_token}"))
        .body(vec![0xCD_u8; 64])
        .send()
        .await
        .unwrap();
    assert_eq!(alice_upload_after.status(), 201);

    let _ = alice_ws.close(None).await;
    let _ = bob_ws.close(None).await;
    srv.shutdown().await;
}

#[tokio::test]
async fn accettazione_invito_gruppo_consegna_subito_stato_chiamata_gruppo_attiva() {
    // Given: Alice and Bob are members of group G and both are in an active group call (Alice audio-only, Bob video)
    let srv = TestServer::start(|_| {}).await;
    let gid = generate_group_id().unwrap();
    let group_name = "InviteCallRoom";

    let dev_a = generate_device_id().unwrap();
    let dev_b = generate_device_id().unwrap();
    let dev_c = generate_device_id().unwrap();

    let (mut alice_ws, alice_key, alice_doc, alice_tid, _) =
        connect_auth(srv.address, "alice", 71, Some(&dev_a), vec!["groups"]).await;
    let (mut bob_ws, _, bob_doc, bob_tid, _) =
        connect_auth(srv.address, "bob", 72, Some(&dev_b), vec!["groups"]).await;
    let (mut carol_ws, _, carol_doc, carol_tid, _) =
        connect_auth(srv.address, "carol", 73, Some(&dev_c), vec!["groups"]).await;

    let _ = join_group_as_member(
        &mut alice_ws,
        &alice_key,
        &alice_doc,
        &alice_doc,
        &gid,
        group_name,
    )
    .await;
    let _ = join_group_as_member(
        &mut bob_ws,
        &alice_key,
        &alice_doc,
        &bob_doc,
        &gid,
        group_name,
    )
    .await;
    let _ = drain_until_type(&mut alice_ws, "group.member.online").await;

    send_json(
        &mut alice_ws,
        json!({ "v": 5, "type": "group.call.join", "request_id": "inv-gcj-a", "group_id": gid, "video": false }),
    )
    .await;
    let _ = drain_until_type(&mut alice_ws, "group.call.state").await;
    let _ = drain_until_type(&mut bob_ws, "group.call.participant_joined").await;

    send_json(
        &mut bob_ws,
        json!({ "v": 5, "type": "group.call.join", "request_id": "inv-gcj-b", "group_id": gid, "video": true }),
    )
    .await;
    let _ = drain_until_type(&mut bob_ws, "group.call.state").await;
    let _ = drain_until_type(&mut alice_ws, "group.call.participant_joined").await;

    // When: Alice invites Carol and Carol accepts the group invite while the call is active
    let gid_bytes = parse_group_id(&gid).unwrap();
    let carol_sig = alice_key
        .sign(
            &group_member_payload(&gid_bytes, alice_doc.id(), carol_doc.id(), 1, group_name)
                .unwrap(),
        )
        .unwrap();
    send_json(
        &mut alice_ws,
        json!({
            "v": 5,
            "type": "group.invite.send",
            "request_id": "inv-carol",
            "group_id": gid,
            "group_name": group_name,
            "target_id": carol_tid,
            "creator_nickname": alice_doc.nickname(),
            "creator_public_key": URL_SAFE_NO_PAD.encode(alice_doc.public_key()),
            "member_epoch": 1,
            "member_signature": URL_SAFE_NO_PAD.encode(&carol_sig),
        }),
    )
    .await;
    let _ = drain_until_type(&mut alice_ws, "group.invite.sent").await;
    let inv_rx = drain_until_type(&mut carol_ws, "group.invite.received").await;
    assert_eq!(inv_rx["group_id"], gid);

    send_json(
        &mut carol_ws,
        json!({
            "v": 5,
            "type": "group.invite.respond",
            "request_id": "acc-carol",
            "group_id": gid,
            "accepted": true,
        }),
    )
    .await;

    // Then: Carol receives group.state followed immediately by unsolicited group.call.state listing Alice and Bob with their video flags
    let state = read_frame(&mut carol_ws).await;
    assert_eq!(state["type"], "group.state");
    assert_eq!(state["request_id"], "acc-carol");

    let call_state = read_frame(&mut carol_ws).await;
    assert_eq!(call_state["type"], "group.call.state");
    assert!(call_state.get("request_id").is_none());
    assert_eq!(call_state["group_id"], gid);
    let participants = call_state["participants"].as_array().unwrap();
    assert_eq!(participants.len(), 2);
    assert!(participants.contains(&json!({
        "tacitus_id": alice_tid,
        "device_id": dev_a,
        "video": false,
    })));
    assert!(participants.contains(&json!({
        "tacitus_id": bob_tid,
        "device_id": dev_b,
        "video": true,
    })));

    let _ = alice_ws.close(None).await;
    let _ = bob_ws.close(None).await;
    let _ = carol_ws.close(None).await;
    srv.shutdown().await;
}

#[tokio::test]
async fn device_sync_delta_accoda_offline_per_dispositivo_mentre_realtime_resta_online_only() {
    // Given: Alice with 3 offline-capable devices (dev1 online, dev2 registered then offline, dev3 online)
    let srv = TestServer::start(|_| {}).await;
    let dev1 = generate_device_id().unwrap();
    let dev2 = generate_device_id().unwrap();
    let dev3 = generate_device_id().unwrap();
    let unknown_dev = generate_device_id().unwrap();

    let (mut ws1, alice_key, alice_doc, _, _) = connect_auth(
        srv.address,
        "alice",
        81,
        Some(&dev1),
        vec!["offline_delivery"],
    )
    .await;
    let _ = drain_until_type(&mut ws1, "queue.drained").await;

    authorize_second_device(&mut ws1, &alice_key, &alice_doc, &dev2).await;
    authorize_second_device(&mut ws1, &alice_key, &alice_doc, &dev3).await;

    let (mut ws2, _, _, _, _) = connect_auth(
        srv.address,
        "alice",
        81,
        Some(&dev2),
        vec!["offline_delivery"],
    )
    .await;
    let _ = drain_until_type(&mut ws2, "queue.drained").await;
    let _ = drain_until_type(&mut ws1, "device.presence").await;

    let (mut ws3, _, _, _, _) = connect_auth(
        srv.address,
        "alice",
        81,
        Some(&dev3),
        vec!["offline_delivery"],
    )
    .await;
    let _ = drain_until_type(&mut ws3, "queue.drained").await;
    let _ = drain_until_type(&mut ws1, "device.presence").await;
    let _ = drain_until_type(&mut ws2, "device.presence").await;

    // Disconnect dev2 so it becomes offline while remaining a registered linked device
    let _ = ws2.close(None).await;
    let _ = drain_until_type(&mut ws1, "device.presence").await;
    let _ = drain_until_type(&mut ws3, "device.presence").await;

    // When: dev1 sends a targeted delta to offline dev2
    send_json(
        &mut ws1,
        json!({
            "v": 5,
            "type": "device.sync.send",
            "request_id": "sync-targeted-1",
            "to_device_id": dev2,
            "sync_kind": "delta",
            "body": "encrypted-delta-targeted",
        }),
    )
    .await;
    let sent_targeted = read_frame(&mut ws1).await;
    assert_eq!(
        sent_targeted,
        json!({
            "v": 5,
            "type": "device.sync.sent",
            "request_id": "sync-targeted-1",
            "delivered": 1,
        })
    );
    assert_eq!(srv.store.cached_offline_queue_depth(), 1);

    // When: dev1 broadcasts a delta (no to_device_id) -> live to dev3 AND queued for offline dev2
    send_json(
        &mut ws1,
        json!({
            "v": 5,
            "type": "device.sync.send",
            "request_id": "sync-broadcast-1",
            "sync_kind": "delta",
            "body": "encrypted-delta-broadcast",
        }),
    )
    .await;
    let sent_broadcast = read_frame(&mut ws1).await;
    assert_eq!(
        sent_broadcast,
        json!({
            "v": 5,
            "type": "device.sync.sent",
            "request_id": "sync-broadcast-1",
            "delivered": 2,
        })
    );
    let live_on_dev3 = read_frame(&mut ws3).await;
    assert_eq!(live_on_dev3["type"], "device.sync.received");
    assert_eq!(live_on_dev3["from_device_id"], dev1);
    assert_eq!(live_on_dev3["sync_kind"], "delta");
    assert_eq!(live_on_dev3["body"], "encrypted-delta-broadcast");
    assert_eq!(srv.store.cached_offline_queue_depth(), 2);

    // When: dev1 sends online-only sync kinds (handshake, webrtc.*) to offline dev2, and delta to unknown device
    for kind in ["handshake", "webrtc.offer", "webrtc.answer", "webrtc.ice"] {
        send_json(
            &mut ws1,
            json!({
                "v": 5,
                "type": "device.sync.send",
                "request_id": format!("sync-rt-{kind}"),
                "to_device_id": dev2,
                "sync_kind": kind,
                "body": "realtime-only-body",
            }),
        )
        .await;
        let resp = read_frame(&mut ws1).await;
        assert_eq!(resp["type"], "device.sync.sent");
        assert_eq!(resp["delivered"], 0, "{kind} must never queue offline");
    }
    send_json(
        &mut ws1,
        json!({
            "v": 5,
            "type": "device.sync.send",
            "request_id": "sync-unknown-dev",
            "to_device_id": unknown_dev,
            "sync_kind": "delta",
            "body": "ignored-body",
        }),
    )
    .await;
    assert_eq!(read_frame(&mut ws1).await["delivered"], 0);
    assert_eq!(srv.store.cached_offline_queue_depth(), 2);

    // When: dev2 reconnects with offline_delivery
    let (mut ws2_reconn, _, _, _, _) = connect_auth(
        srv.address,
        "alice",
        81,
        Some(&dev2),
        vec!["offline_delivery"],
    )
    .await;

    // Then: dev2 drains BOTH queued deltas in FIFO order before queue.drained, and queue empties
    let mut drained = Vec::new();
    loop {
        let frame = read_frame(&mut ws2_reconn).await;
        if frame["type"] == "queue.drained" {
            break;
        }
        drained.push(frame);
    }
    let sync_frames: Vec<&Value> = drained
        .iter()
        .filter(|f| f["type"] == "device.sync.received")
        .collect();
    assert_eq!(sync_frames.len(), 2);
    assert_eq!(sync_frames[0]["from_device_id"], dev1);
    assert_eq!(sync_frames[0]["sync_kind"], "delta");
    assert_eq!(sync_frames[0]["body"], "encrypted-delta-targeted");
    assert_eq!(sync_frames[1]["from_device_id"], dev1);
    assert_eq!(sync_frames[1]["sync_kind"], "delta");
    assert_eq!(sync_frames[1]["body"], "encrypted-delta-broadcast");

    // Allow async queue ack confirmation to complete
    tokio::time::sleep(Duration::from_millis(50)).await;
    assert_eq!(srv.store.count_offline_queue().unwrap(), 0);

    let _ = ws1.close(None).await;
    let _ = ws2_reconn.close(None).await;
    let _ = ws3.close(None).await;
    srv.shutdown().await;
}

#[tokio::test]
async fn sync_blob_http_upload_download_isolamento_identita_limite_5mib_e_rate_limit() {
    // Given: Alice on two sibling devices (dev_a1, dev_a2) and Bob (different tacitus_id)
    let srv = TestServer::start(|_| {}).await;
    let dev_a1 = generate_device_id().unwrap();
    let dev_a2 = generate_device_id().unwrap();

    let (mut alice_ws1, alice_key, alice_doc, _, alice_ready1) =
        connect_auth(srv.address, "alice", 91, Some(&dev_a1), vec![]).await;
    authorize_second_device(&mut alice_ws1, &alice_key, &alice_doc, &dev_a2).await;
    let (mut alice_ws2, _, _, _, alice_ready2) =
        connect_auth(srv.address, "alice", 91, Some(&dev_a2), vec![]).await;
    let (mut bob_ws, _, _, _, bob_ready) = connect_auth(srv.address, "bob", 92, None, vec![]).await;

    let alice_token_1 = alice_ready1["media_token"].as_str().unwrap().to_owned();
    let alice_token_2 = alice_ready2["media_token"].as_str().unwrap().to_owned();
    let bob_token = bob_ready["media_token"].as_str().unwrap().to_owned();

    let http = reqwest::Client::new();
    let base = format!("http://{}", srv.address);

    // Security: missing / invalid token -> 401; bad Origin -> 403; empty -> 400
    assert_eq!(
        http.post(format!("{base}/ws/media/sync"))
            .body(vec![1_u8; 16])
            .send()
            .await
            .unwrap()
            .status(),
        401
    );
    assert_eq!(
        http.post(format!("{base}/api/v4/media/sync"))
            .header("authorization", "Bearer invalid.token")
            .body(vec![1_u8; 16])
            .send()
            .await
            .unwrap()
            .status(),
        401
    );
    assert_eq!(
        http.post(format!("{base}/ws/media/sync"))
            .header("authorization", format!("Bearer {alice_token_1}"))
            .header("origin", "https://evil.example")
            .body(vec![1_u8; 16])
            .send()
            .await
            .unwrap()
            .status(),
        403
    );
    assert_eq!(
        http.post(format!("{base}/ws/media/sync"))
            .header("authorization", format!("Bearer {alice_token_1}"))
            .body(Vec::<u8>::new())
            .send()
            .await
            .unwrap()
            .status(),
        400
    );

    // Size limit: > 5 MiB rejected with 413 on both routes
    assert_eq!(
        http.post(format!("{base}/ws/media/sync"))
            .header("authorization", format!("Bearer {alice_token_1}"))
            .body(vec![0x33_u8; MAX_SYNC_BLOB_BYTES + 1])
            .send()
            .await
            .unwrap()
            .status(),
        413
    );
    assert_eq!(
        http.post(format!("{base}/api/v4/media/sync"))
            .header("authorization", format!("Bearer {alice_token_1}"))
            .body(vec![0x33_u8; MAX_SYNC_BLOB_BYTES + 4096])
            .send()
            .await
            .unwrap()
            .status(),
        413
    );

    // Happy path: Alice device 1 uploads exact 5 MiB encrypted sync blob on /ws/media/sync
    let max_blob = vec![0x5A_u8; MAX_SYNC_BLOB_BYTES];
    let upload_1 = http
        .post(format!("{base}/ws/media/sync"))
        .header("authorization", format!("Bearer {alice_token_1}"))
        .header("origin", "https://tacitus.example")
        .body(max_blob.clone())
        .send()
        .await
        .unwrap();
    assert_eq!(upload_1.status(), 201);
    let meta_1: Value = serde_json::from_slice(&upload_1.bytes().await.unwrap()).unwrap();
    let blob_id_1 = meta_1["blob_id"].as_str().unwrap().to_owned();
    assert_eq!(blob_id_1.len(), 43);
    assert_eq!(meta_1["size_bytes"], MAX_SYNC_BLOB_BYTES);
    let now = SqliteStore::now_unix_secs();
    assert!((meta_1["expires_at"].as_i64().unwrap() - (now + SYNC_BLOB_TTL_SECS)).abs() <= 10);

    // Sibling device (Alice device 2) downloads via /api/v4/media/sync/{blob_id} -> 200 OK
    let sibling_dl = http
        .get(format!("{base}/api/v4/media/sync/{blob_id_1}"))
        .header("authorization", format!("Bearer {alice_token_2}"))
        .send()
        .await
        .unwrap();
    assert_eq!(sibling_dl.status(), 200);
    assert_eq!(
        sibling_dl
            .headers()
            .get("content-type")
            .unwrap()
            .to_str()
            .unwrap(),
        "application/octet-stream"
    );
    assert_eq!(
        sibling_dl.bytes().await.unwrap().as_ref(),
        max_blob.as_slice()
    );

    // CRITICAL SECURITY CHECK: Bob (different tacitus_id) CANNOT download Alice's sync blob (404)
    for url in [
        format!("{base}/ws/media/sync/{blob_id_1}"),
        format!("{base}/api/v4/media/sync/{blob_id_1}"),
    ] {
        let bob_attempt = http
            .get(url)
            .header("authorization", format!("Bearer {bob_token}"))
            .send()
            .await
            .unwrap();
        assert_eq!(bob_attempt.status(), 404);
    }

    // Reverse path: Alice device 2 uploads via /api/v4/media/sync and device 1 downloads via /ws/media/sync/{blob_id}
    let small_blob = vec![0x7E_u8; 256];
    let upload_2 = http
        .post(format!("{base}/api/v4/media/sync"))
        .header("authorization", format!("Bearer {alice_token_2}"))
        .body(small_blob.clone())
        .send()
        .await
        .unwrap();
    assert_eq!(upload_2.status(), 201);
    let meta_2: Value = serde_json::from_slice(&upload_2.bytes().await.unwrap()).unwrap();
    let blob_id_2 = meta_2["blob_id"].as_str().unwrap().to_owned();
    let dl_2 = http
        .get(format!("{base}/ws/media/sync/{blob_id_2}"))
        .header("authorization", format!("Bearer {alice_token_1}"))
        .send()
        .await
        .unwrap();
    assert_eq!(dl_2.status(), 200);
    assert_eq!(dl_2.bytes().await.unwrap().as_ref(), small_blob.as_slice());

    // Expiry purge -> 404
    let purged = srv
        .store
        .pulisci_sync_blobs_scaduti(now + SYNC_BLOB_TTL_SECS + 60)
        .unwrap();
    assert_eq!(purged, 2);
    assert_eq!(
        http.get(format!("{base}/ws/media/sync/{blob_id_1}"))
            .header("authorization", format!("Bearer {alice_token_1}"))
            .send()
            .await
            .unwrap()
            .status(),
        404
    );

    // Rate limit: 60 sync uploads/60s per tacitus_id -> 61st returns 429 with Retry-After: 60
    // (Alice already reached the rate limiter 4 times above: empty, 5 MiB + 1, upload_1, upload_2 -> 56 more succeed, next returns 429)
    for i in 0..56 {
        let resp = http
            .post(format!("{base}/api/v4/media/sync"))
            .header("authorization", format!("Bearer {alice_token_1}"))
            .body(vec![0x44_u8; 32])
            .send()
            .await
            .unwrap();
        assert_eq!(resp.status(), 201, "sync upload #{i} should succeed");
    }
    let throttled = http
        .post(format!("{base}/ws/media/sync"))
        .header("authorization", format!("Bearer {alice_token_2}"))
        .body(vec![0x44_u8; 32])
        .send()
        .await
        .unwrap();
    assert_eq!(throttled.status(), 429);
    assert_eq!(
        throttled
            .headers()
            .get("retry-after")
            .and_then(|v| v.to_str().ok()),
        Some("60")
    );

    // Independent voice upload bucket & Bob's sync upload bucket remain unaffected!
    assert_eq!(
        http.post(format!("{base}/api/v4/media/voice"))
            .header("authorization", format!("Bearer {alice_token_1}"))
            .body(vec![0x55_u8; 32])
            .send()
            .await
            .unwrap()
            .status(),
        201
    );
    assert_eq!(
        http.post(format!("{base}/api/v4/media/sync"))
            .header("authorization", format!("Bearer {bob_token}"))
            .body(vec![0x66_u8; 32])
            .send()
            .await
            .unwrap()
            .status(),
        201
    );

    let _ = alice_ws1.close(None).await;
    let _ = alice_ws2.close(None).await;
    let _ = bob_ws.close(None).await;
    srv.shutdown().await;
}

#[tokio::test]
async fn allegati_cifrati_ripetibili_accessibili_al_rientro_e_in_scadenza() {
    use sha2::{Digest, Sha256};

    // Given: Alice prepara un blocco opaco mentre Bob è offline.
    let srv = TestServer::start(|_| {}).await;
    let (mut alice, _, _, _, ready) = connect_auth(srv.address, "alice", 71, None, vec![]).await;
    let token = ready["media_token"].as_str().unwrap();
    let http = reqwest::Client::new();
    let payload = vec![0x41_u8; 1024 * 1024];
    let id = URL_SAFE_NO_PAD.encode(Sha256::digest(&payload));
    let url = format!("http://{}/ws/media/attachment/{id}", srv.address);
    let get_url = format!("http://{}/api/v5/media/attachment/{id}", srv.address);
    assert_eq!(http.get(&url).send().await.unwrap().status(), 401);
    assert_eq!(http.put(&url).send().await.unwrap().status(), 401);
    let put = || http.put(&url).bearer_auth(token);
    assert_eq!(
        put()
            .header("origin", "https://invalid.example")
            .send()
            .await
            .unwrap()
            .status(),
        403
    );
    assert_eq!(put().body(vec![42; 33]).send().await.unwrap().status(), 400);
    assert_eq!(
        put()
            .body(vec![42; 1024 * 1024 + 1])
            .send()
            .await
            .unwrap()
            .status(),
        413
    );

    // When: la conferma si perde e Alice ripete lo stesso upload prima di uscire.
    for _ in 0..2 {
        assert_eq!(
            put().body(payload.clone()).send().await.unwrap().status(),
            204
        );
    }
    let _ = alice.close(None).await;

    // Then: Bob recupera il blocco con il suo token e il riferimento cifrato, solo entro il TTL.
    let (mut bob, _, _, _, ready) = connect_auth(srv.address, "bob", 72, None, vec![]).await;
    let get = || {
        http.get(&get_url)
            .bearer_auth(ready["media_token"].as_str().unwrap())
    };
    let res = get().send().await.unwrap();
    assert_eq!(res.status(), 200);
    assert_eq!(res.headers()["cache-control"], "no-store");
    assert_eq!(res.bytes().await.unwrap().as_ref(), payload);
    srv.store
        .purge_expired(SqliteStore::now_unix_secs() + 604_801)
        .unwrap();
    assert_eq!(get().send().await.unwrap().status(), 404);
    let _ = bob.close(None).await;
    srv.shutdown().await;
}

#[tokio::test]
async fn catalogo_gif_richiede_sessione_e_serve_risultati_senza_url_esterni() {
    // Given
    let srv = TestServer::start(|_| {}).await;
    let (mut client, _, _, _, ready) = connect_auth(srv.address, "alice", 72, None, vec![]).await;
    let token = ready["media_token"].as_str().unwrap();
    let http = reqwest::Client::new();
    let post = |path: &str| {
        http.post(format!("http://{}/{}", srv.address, path))
            .header("content-type", "application/json")
    };
    let query = json!({"query":"festa"}).to_string();
    let lookup = "ws/media/gif/search";
    let content = "api/v5/media/gif/content";

    // When
    let results = post(lookup)
        .bearer_auth(token)
        .header("origin", "https://tacitus.example")
        .body(query.clone())
        .send()
        .await
        .unwrap();

    // Then
    assert_eq!(results.status(), 200);
    assert_eq!(results.headers()["cache-control"], "no-store");
    let body: Value = serde_json::from_slice(&results.bytes().await.unwrap()).unwrap();
    let hits = body["results"].as_array().unwrap();
    assert!((1..=12).contains(&hits.len()));
    assert_eq!(body.as_object().unwrap().len(), 1);
    for hit in hits {
        let id = hit["id"].as_str().unwrap();
        let title = hit["title"].as_str().unwrap();
        assert_eq!(hit.as_object().unwrap().len(), 2);
        assert!((1..=64).contains(&id.len()));
        assert!(
            id.bytes()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-'))
        );
        assert!((1..=80).contains(&title.chars().count()));
    }
    assert!(hits.iter().any(|hit| hit["id"] == "tc-festa"));
    let item = json!({"id":"tc-festa"}).to_string();
    let video = post(content)
        .bearer_auth(token)
        .body(item.clone())
        .send()
        .await
        .unwrap();
    assert_eq!(video.status(), 200);
    assert_eq!(video.headers()["content-type"], "video/mp4");
    assert_eq!(video.headers()["cache-control"], "no-store");
    let bytes = video.bytes().await.unwrap();
    assert!((8..=1024 * 1024).contains(&bytes.len()));
    assert_eq!(&bytes[4..8], b"ftyp");

    // When requests lack a session, use another origin or carry unrecognized fields
    for (path, payload) in [(lookup, query), (content, item)] {
        let request = || post(path).body(payload.clone());
        assert_eq!(request().send().await.unwrap().status(), 401);
        assert_eq!(
            request()
                .bearer_auth(token)
                .header("origin", "https://invalid.example")
                .send()
                .await
                .unwrap()
                .status(),
            403
        );
        assert_eq!(
            post(path)
                .bearer_auth(token)
                .body(vec![b' '; 1025])
                .send()
                .await
                .unwrap()
                .status(),
            413
        );
        assert_eq!(
            post(path)
                .bearer_auth(token)
                .body(json!({"id":"tc-festa","query":"festa"}).to_string())
                .send()
                .await
                .unwrap()
                .status(),
            400
        );
    }
    // Then neither alias accepts arbitrary queries in the URL or arbitrary content identifiers.
    for (path, payload) in [
        (
            "api/v5/media/gif/search?query=festa",
            json!({"query":"festa"}),
        ),
        ("api/v5/media/gif/search", json!({"query":"   "})),
        ("api/v5/media/gif/search", json!({"query":"è".repeat(81)})),
        (
            "ws/media/gif/content",
            json!({"id":"https://invalid.example/clip"}),
        ),
    ] {
        assert_eq!(
            post(path)
                .bearer_auth(token)
                .body(payload.to_string())
                .send()
                .await
                .unwrap()
                .status(),
            400
        );
    }
    let _ = client.close(None).await;
    srv.shutdown().await;
}

#[tokio::test]
async fn la_quota_di_ricerca_gif_e_condivisa_fra_le_due_rotte_della_stessa_identita() {
    // Given
    let srv = TestServer::start(|_| {}).await;
    let (mut alice, _, _, _, first) = connect_auth(srv.address, "alice", 73, None, vec![]).await;
    let (mut bob, _, _, _, second) = connect_auth(srv.address, "bob", 74, None, vec![]).await;
    let http = reqwest::Client::new();
    let search = |prefix: &str, session: &Value| {
        http.post(format!("http://{}/{prefix}/media/gif/search", srv.address))
            .bearer_auth(session["media_token"].as_str().unwrap())
            .header("content-type", "application/json")
            .body(json!({"query":"festa"}).to_string())
    };
    // When
    for i in 0..20 {
        let path = if i % 2 == 0 { "ws" } else { "api/v5" };
        assert_eq!(search(path, &first).send().await.unwrap().status(), 200);
    }
    let limited = search("ws", &first).send().await.unwrap();
    // Then
    assert_eq!(limited.status(), 429);
    assert_eq!(limited.headers()["retry-after"], "60");
    assert_eq!(
        search("api/v5", &second).send().await.unwrap().status(),
        200
    );
    let _ = alice.close(None).await;
    let _ = bob.close(None).await;
    srv.shutdown().await;
}

#[tokio::test]
async fn la_ricerca_gif_gatti_restituisce_immagini_incorporate_anche_senza_provider_esterno() {
    // Given
    let srv = TestServer::start(|_| {}).await;
    let (mut client, _, _, _, ready) = connect_auth(srv.address, "alice", 75, None, vec![]).await;
    let token = ready["media_token"].as_str().unwrap();
    let http = reqwest::Client::new();
    let post = |path: &str, body: Value| {
        http.post(format!("http://{}/ws/media/gif/{path}", srv.address))
            .bearer_auth(token)
            .header("content-type", "application/json")
            .body(body.to_string())
    };

    // When
    let response = post("search", json!({"query":"gatti"}))
        .send()
        .await
        .unwrap();

    // Then
    assert_eq!(response.status(), 200);
    assert_eq!(response.headers()["cache-control"], "no-store");
    let body: Value = serde_json::from_slice(&response.bytes().await.unwrap()).unwrap();
    let hits = body["results"].as_array().unwrap();
    assert!(hits.iter().any(|hit| hit["id"] == "tc-gatto"));
    let mut images = std::collections::HashSet::new();
    for hit in hits {
        let id = hit["id"].as_str().unwrap();
        if !id.starts_with("wm-") {
            continue;
        }
        assert!(images.insert(id), "Risultato duplicato");
        let gif = post("content", json!({"id":id})).send().await.unwrap();
        assert_eq!(gif.status(), 200);
        assert_eq!(gif.headers()["content-type"], "image/gif");
        assert_eq!(gif.headers()["cache-control"], "no-store");
        let bytes = gif.bytes().await.unwrap();
        assert!((14..=1024 * 1024).contains(&bytes.len()));
        assert!(bytes.starts_with(b"GIF89a") || bytes.starts_with(b"GIF87a"));
        assert_eq!(bytes.last(), Some(&0x3b));
    }
    assert!(images.len() >= 5);
    let _ = client.close(None).await;
    srv.shutdown().await;
}
