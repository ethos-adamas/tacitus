use std::time::Duration;

use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use futures_util::{SinkExt, StreamExt};
use p256::ecdsa::{Signature, SigningKey, signature::Signer};
use serde_json::{Value, json};
use tacitus_backend::{
    application::ports::coordinatore_relay::CoordinatoreRelay,
    infrastructure::{
        actors::{RelayHandle, avvia_relay_actor_con_persistenza},
        configurazione::Configurazione,
        osservabilita::Metriche,
        storage::SqliteStore,
        websocket::crea_router,
    },
};
use tacitus_protocol::{
    CONTACT_REQUEST_POW_BITS, IdentityDocument, authentication_payload, parse_tacitus_id,
    solve_contact_request_pow,
};
use tokio::{net::TcpListener, sync::oneshot, time::timeout};
use tokio_tungstenite::{
    MaybeTlsStream, WebSocketStream, connect_async,
    tungstenite::{Message, client::IntoClientRequest, http::HeaderValue},
};

type WsStream = WebSocketStream<MaybeTlsStream<tokio::net::TcpStream>>;

struct IdentityFixture {
    nickname: String,
    signing_key: SigningKey,
    public_key: Vec<u8>,
    document: IdentityDocument,
    tacitus_id: String,
}

impl IdentityFixture {
    fn new(nickname: &str, seed: u8) -> Self {
        let mut bytes = [seed; 32];
        bytes[0] = seed.wrapping_add(1);
        bytes[31] = seed.wrapping_add(3);
        let signing_key = SigningKey::from_bytes((&bytes).into()).unwrap();
        let public_key = signing_key
            .verifying_key()
            .to_sec1_point(false)
            .as_bytes()
            .to_vec();
        let document = IdentityDocument::new(nickname, public_key.clone()).unwrap();
        let tacitus_id = tacitus_protocol::format_tacitus_id(document.id());
        Self {
            nickname: nickname.to_owned(),
            signing_key,
            public_key,
            document,
            tacitus_id,
        }
    }

    fn pow_for(&self, target_id: &str) -> u64 {
        let from = parse_tacitus_id(&self.tacitus_id).unwrap();
        let to = parse_tacitus_id(target_id).unwrap();
        u64::from(solve_contact_request_pow(&from, &to, CONTACT_REQUEST_POW_BITS).unwrap())
    }
}

struct TestServer {
    address: std::net::SocketAddr,
    relay: RelayHandle,
    arresto: Option<oneshot::Sender<()>>,
    server: tokio::task::JoinHandle<()>,
    actor: tokio::task::JoinHandle<()>,
}

impl TestServer {
    async fn start(db_path: Option<&std::path::Path>) -> Self {
        let store = SqliteStore::open(db_path).unwrap();
        let (relay, actor) = avvia_relay_actor_con_persistenza(128, Metriche::new(), store, None);
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let router = crea_router(
            relay.clone(),
            Configurazione {
                indirizzo: address,
                indirizzo_metriche: None,
                origini_pubbliche: vec!["http://localhost".to_owned()],
                proxy_fidati: vec![],
                database_path: db_path.map(std::path::Path::to_path_buf),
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
        Self {
            address,
            relay,
            arresto: Some(arresto),
            server,
            actor,
        }
    }

    async fn connect(&self, id: &IdentityFixture) -> (WsStream, Vec<Value>) {
        let mut req = format!("ws://{}/ws", self.address)
            .into_client_request()
            .unwrap();
        req.headers_mut()
            .insert("origin", HeaderValue::from_static("http://localhost"));
        let (mut ws, _) = connect_async(req).await.unwrap();
        let challenge = recv_json(&mut ws).await;
        let nonce = URL_SAFE_NO_PAD
            .decode(challenge["nonce"].as_str().unwrap())
            .unwrap();
        let sig: Signature = id
            .signing_key
            .sign(&authentication_payload(&id.document, &nonce).unwrap());
        send_json(
            &mut ws,
            json!({
                "v": 4,
                "type": "auth.respond",
                "nickname": id.nickname,
                "public_key": URL_SAFE_NO_PAD.encode(&id.public_key),
                "signature": URL_SAFE_NO_PAD.encode(sig.to_bytes()),
                "features": ["reconnect_receipt", "groups", "offline_delivery"],
            }),
        )
        .await;
        send_json(
            &mut ws,
            json!({
                "v": 4,
                "type": "contact.blocks.sync",
                "tacitus_ids": [],
            }),
        )
        .await;
        let mut initial = Vec::new();
        loop {
            let frame = recv_json(&mut ws).await;
            let done = frame["type"] == "queue.drained";
            initial.push(frame);
            if done {
                break;
            }
        }
        (ws, initial)
    }

    async fn stop(mut self) {
        if let Some(tx) = self.arresto.take() {
            let _ = tx.send(());
        }
        let _ = self.relay.arresta().await;
        let _ = self.server.await;
        let _ = self.actor.await;
    }
}

async fn send_json(ws: &mut WsStream, value: Value) {
    ws.send(Message::Text(value.to_string().into()))
        .await
        .unwrap();
}

async fn recv_json(ws: &mut WsStream) -> Value {
    let msg = timeout(Duration::from_secs(5), ws.next())
        .await
        .expect("timeout receiving frame")
        .expect("stream closed")
        .expect("ws error");
    serde_json::from_str(msg.into_text().unwrap().as_str()).unwrap()
}

#[tokio::test]
async fn richiesta_contatto_asincrona_sopravvive_a_riavvio_e_accetta_con_mittente_offline() {
    let db_dir =
        std::env::temp_dir().join(format!("tacitus-contact-req-test-{}", std::process::id()));
    let _ = std::fs::create_dir_all(&db_dir);
    let db_path = db_dir.join("relay.db");
    let _ = std::fs::remove_file(&db_path);

    let alice = IdentityFixture::new("alice", 10);
    let bob = IdentityFixture::new("bob", 20);

    // Phase 1: Bob registers once so identities_meta knows him, then goes offline; Alice sends request with invalid & valid PoW.
    let server1 = TestServer::start(Some(&db_path)).await;
    let (mut bob_ws, _) = server1.connect(&bob).await;
    drop(bob_ws.close(None).await);
    drop(bob_ws);

    let (mut alice_ws, _) = server1.connect(&alice).await;
    // Invalid PoW rejected
    let bad_nonce = alice.pow_for(&bob.tacitus_id).wrapping_add(1);
    send_json(
        &mut alice_ws,
        json!({
            "v": 4,
            "type": "contact.request",
            "request_id": "req-bad",
            "tacitus_id": bob.tacitus_id,
            "pow_nonce": bad_nonce,
        }),
    )
    .await;
    let err = recv_json(&mut alice_ws).await;
    assert_eq!(err["type"], "error");
    assert_eq!(err["code"], "invalid_request");

    // Valid PoW accepted while Bob is offline
    let good_nonce = alice.pow_for(&bob.tacitus_id);
    send_json(
        &mut alice_ws,
        json!({
            "v": 4,
            "type": "contact.request",
            "request_id": "req-good",
            "tacitus_id": bob.tacitus_id,
            "pow_nonce": good_nonce,
        }),
    )
    .await;
    let sent = recv_json(&mut alice_ws).await;
    assert_eq!(sent["type"], "contact.request.sent");
    assert_eq!(sent["tacitus_id"], bob.tacitus_id);
    drop(alice_ws.close(None).await);
    drop(alice_ws);
    server1.stop().await;

    // Phase 2: Server restarts from SQLite; Bob connects while Alice is OFFLINE, sees request, and accepts it!
    let server2 = TestServer::start(Some(&db_path)).await;
    let (mut bob_ws2, bob_initial) = server2.connect(&bob).await;
    assert!(bob_initial.iter().any(|f| {
        f["type"] == "contact.request.received"
            && f["tacitus_id"] == alice.tacitus_id
            && f["nickname"] == "alice"
    }));

    send_json(
        &mut bob_ws2,
        json!({
            "v": 4,
            "type": "contact.request.respond",
            "request_id": "resp-accept",
            "tacitus_id": alice.tacitus_id,
            "action": "accept",
        }),
    )
    .await;
    let bob_matched = recv_json(&mut bob_ws2).await;
    assert_eq!(bob_matched["type"], "contact.matched");
    assert_eq!(bob_matched["tacitus_id"], alice.tacitus_id);
    assert_eq!(bob_matched["nickname"], "alice");
    assert_eq!(bob_matched["online"], false);

    // Phase 3: Alice reconnects and immediately receives contact.matched (and Bob gets presence.changed online=true)
    let (mut alice_ws2, alice_initial) = server2.connect(&alice).await;
    assert!(alice_initial.iter().any(|f| {
        f["type"] == "contact.matched" && f["tacitus_id"] == bob.tacitus_id && f["online"] == true
    }));
    let bob_presence = recv_json(&mut bob_ws2).await;
    assert_eq!(bob_presence["type"], "presence.changed");
    assert_eq!(bob_presence["tacitus_id"], alice.tacitus_id);
    assert_eq!(bob_presence["online"], true);

    drop(alice_ws2.close(None).await);
    drop(bob_ws2.close(None).await);
    server2.stop().await;
    let _ = std::fs::remove_dir_all(&db_dir);
}

#[tokio::test]
async fn richiesta_reciproca_associa_subito_e_rifiuto_annullamento_blocco_puliscono() {
    let server = TestServer::start(None).await;
    let alice = IdentityFixture::new("alice", 30);
    let bob = IdentityFixture::new("bob", 31);
    let carol = IdentityFixture::new("carol", 32);
    let dave = IdentityFixture::new("dave", 33);

    let (mut alice_ws, _) = server.connect(&alice).await;
    let (mut bob_ws, _) = server.connect(&bob).await;
    let (mut carol_ws, _) = server.connect(&carol).await;
    let (mut dave_ws, _) = server.connect(&dave).await;

    // 1. Mutual request auto-matches immediately
    send_json(
        &mut alice_ws,
        json!({
            "v": 4,
            "type": "contact.request",
            "request_id": "r1",
            "tacitus_id": bob.tacitus_id,
            "pow_nonce": alice.pow_for(&bob.tacitus_id),
        }),
    )
    .await;
    assert_eq!(
        recv_json(&mut alice_ws).await["type"],
        "contact.request.sent"
    );
    assert_eq!(
        recv_json(&mut bob_ws).await["type"],
        "contact.request.received"
    );

    send_json(
        &mut bob_ws,
        json!({
            "v": 4,
            "type": "contact.request",
            "request_id": "r2",
            "tacitus_id": alice.tacitus_id,
            "pow_nonce": bob.pow_for(&alice.tacitus_id),
        }),
    )
    .await;
    assert_eq!(recv_json(&mut bob_ws).await["type"], "contact.matched");
    assert_eq!(recv_json(&mut alice_ws).await["type"], "contact.matched");

    // 2. Decline removes request for both
    send_json(
        &mut carol_ws,
        json!({
            "v": 4,
            "type": "contact.request",
            "request_id": "r3",
            "tacitus_id": alice.tacitus_id,
            "pow_nonce": carol.pow_for(&alice.tacitus_id),
        }),
    )
    .await;
    assert_eq!(
        recv_json(&mut carol_ws).await["type"],
        "contact.request.sent"
    );
    assert_eq!(
        recv_json(&mut alice_ws).await["type"],
        "contact.request.received"
    );

    send_json(
        &mut alice_ws,
        json!({
            "v": 4,
            "type": "contact.request.respond",
            "request_id": "r4",
            "tacitus_id": carol.tacitus_id,
            "action": "decline",
        }),
    )
    .await;
    assert_eq!(
        recv_json(&mut alice_ws).await["type"],
        "contact.request.removed"
    );
    assert_eq!(
        recv_json(&mut carol_ws).await["type"],
        "contact.request.removed"
    );

    // 3. Block from incoming request silences subsequent requests
    send_json(
        &mut dave_ws,
        json!({
            "v": 4,
            "type": "contact.request",
            "request_id": "r5",
            "tacitus_id": alice.tacitus_id,
            "pow_nonce": dave.pow_for(&alice.tacitus_id),
        }),
    )
    .await;
    assert_eq!(
        recv_json(&mut dave_ws).await["type"],
        "contact.request.sent"
    );
    assert_eq!(
        recv_json(&mut alice_ws).await["type"],
        "contact.request.received"
    );

    send_json(
        &mut alice_ws,
        json!({
            "v": 4,
            "type": "contact.request.respond",
            "request_id": "r6",
            "tacitus_id": dave.tacitus_id,
            "action": "block",
        }),
    )
    .await;
    assert_eq!(recv_json(&mut alice_ws).await["type"], "contact.blocked");
    // Dave receives removed + state inactive
    let _ = recv_json(&mut dave_ws).await;
    let _ = recv_json(&mut dave_ws).await;

    // Dave retries -> silently rejected with contact_unavailable
    send_json(
        &mut dave_ws,
        json!({
            "v": 4,
            "type": "contact.request",
            "request_id": "r7",
            "tacitus_id": alice.tacitus_id,
            "pow_nonce": dave.pow_for(&alice.tacitus_id),
        }),
    )
    .await;
    let blocked_err = recv_json(&mut dave_ws).await;
    assert_eq!(blocked_err["type"], "error");
    assert_eq!(blocked_err["code"], "contact_unavailable");

    server.stop().await;
}

#[tokio::test]
async fn limiti_antispam_5_uscenti_10_entranti_e_rate_limit_10_per_finestra() {
    let server = TestServer::start(None).await;
    let target = IdentityFixture::new("target", 50);

    // 1. Outgoing cap of 5 + rate limit of 10 per 10min window
    let spammer = IdentityFixture::new("spammer", 51);
    let (mut spam_ws, _) = server.connect(&spammer).await;
    let mut dummy_ids = Vec::new();
    for i in 0..12_u8 {
        dummy_ids.push(IdentityFixture::new(&format!("peer{i}"), 60 + i).tacitus_id);
    }

    for (i, dummy_id) in dummy_ids.iter().enumerate().take(5) {
        send_json(
            &mut spam_ws,
            json!({
                "v": 4,
                "type": "contact.request",
                "request_id": format!("out-{i}"),
                "tacitus_id": dummy_id,
                "pow_nonce": spammer.pow_for(dummy_id),
            }),
        )
        .await;
        assert_eq!(
            recv_json(&mut spam_ws).await["type"],
            "contact.request.sent"
        );
    }
    // 6th outgoing rejected with too_many_contacts
    send_json(
        &mut spam_ws,
        json!({
            "v": 4,
            "type": "contact.request",
            "request_id": "out-6",
            "tacitus_id": dummy_ids[5],
            "pow_nonce": spammer.pow_for(&dummy_ids[5]),
        }),
    )
    .await;
    let err6 = recv_json(&mut spam_ws).await;
    assert_eq!(err6["type"], "error");
    assert_eq!(err6["code"], "too_many_contacts");

    // Cancel all 5 and send 5 more (reaching 10 total in window), then cancel 1 and try 11th -> rate_limited!
    for (i, dummy_id) in dummy_ids.iter().enumerate().take(5) {
        send_json(
            &mut spam_ws,
            json!({
                "v": 4,
                "type": "contact.request.cancel",
                "request_id": format!("cancel-{i}"),
                "tacitus_id": dummy_id,
            }),
        )
        .await;
        assert_eq!(
            recv_json(&mut spam_ws).await["type"],
            "contact.request.removed"
        );
    }
    for (i, dummy_id) in dummy_ids.iter().enumerate().take(10).skip(5) {
        send_json(
            &mut spam_ws,
            json!({
                "v": 4,
                "type": "contact.request",
                "request_id": format!("out-{i}"),
                "tacitus_id": dummy_id,
                "pow_nonce": spammer.pow_for(dummy_id),
            }),
        )
        .await;
        assert_eq!(
            recv_json(&mut spam_ws).await["type"],
            "contact.request.sent"
        );
    }
    send_json(
        &mut spam_ws,
        json!({
            "v": 4,
            "type": "contact.request.cancel",
            "request_id": "cancel-5",
            "tacitus_id": dummy_ids[5],
        }),
    )
    .await;
    assert_eq!(
        recv_json(&mut spam_ws).await["type"],
        "contact.request.removed"
    );

    send_json(
        &mut spam_ws,
        json!({
            "v": 4,
            "type": "contact.request",
            "request_id": "out-11",
            "tacitus_id": dummy_ids[10],
            "pow_nonce": spammer.pow_for(&dummy_ids[10]),
        }),
    )
    .await;
    let rate_err = recv_json(&mut spam_ws).await;
    assert_eq!(rate_err["type"], "error");
    assert_eq!(rate_err["code"], "rate_limited");

    // 2. Incoming cap of 10 distinct senders on target -> 11th sender rejected silently with contact_unavailable
    for i in 0..11_u8 {
        let sender = IdentityFixture::new(&format!("bot{i}"), 100 + i);
        let (mut ws, _) = server.connect(&sender).await;
        send_json(
            &mut ws,
            json!({
                "v": 4,
                "type": "contact.request",
                "request_id": format!("in-{i}"),
                "tacitus_id": target.tacitus_id,
                "pow_nonce": sender.pow_for(&target.tacitus_id),
            }),
        )
        .await;
        let reply = recv_json(&mut ws).await;
        if i < 10 {
            assert_eq!(reply["type"], "contact.request.sent");
        } else {
            assert_eq!(reply["type"], "error");
            assert_eq!(reply["code"], "contact_unavailable");
        }
        drop(ws.close(None).await);
    }

    server.stop().await;
}
