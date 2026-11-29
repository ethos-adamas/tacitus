use std::{
    net::SocketAddr,
    path::PathBuf,
    sync::atomic::{AtomicU64, Ordering},
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use futures_util::{SinkExt, StreamExt};
use p256::ecdsa::{Signature, SigningKey, signature::Signer};
use serde_json::{Value, json};
use tacitus_backend::{
    application::{
        ports::coordinatore_relay::{CoordinatoreRelay, RegistrazioneSessione},
        relay::ComandoRelay,
    },
    domain::{
        identita::{IdentitaAutenticata, TacitusId},
        sessioni::SessionId,
    },
    infrastructure::{
        actors::{RelayHandle, avvia_relay_actor_con_persistenza, nuovo_canale_sessione},
        configurazione::Configurazione,
        osservabilita::{EsitoWebPush, Metriche, crea_router_metriche},
        storage::{
            ErroreStorage, MAX_OFFLINE_CONTROL_PER_RECIPIENT, MAX_OFFLINE_MESSAGES_PER_RECIPIENT,
            MAX_OFFLINE_PAYLOAD_BYTES, OFFLINE_QUEUE_TTL_SECS, QueueKind, SqliteStore,
        },
        websocket::crea_router_con_metriche,
    },
};
use tacitus_protocol::{
    GroupReceiverKey, GroupSenderKey, IdentityDocument, PeerSession, authentication_payload,
    format_group_id, format_tacitus_id, group_dissolve_payload, group_member_payload,
    group_revoke_payload,
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    sync::{mpsc, oneshot},
};
use tokio_tungstenite::{
    WebSocketStream, connect_async,
    tungstenite::{Message, client::IntoClientRequest, http::HeaderValue},
};

type WsStream = WebSocketStream<tokio_tungstenite::MaybeTlsStream<TcpStream>>;

static COUNTER: AtomicU64 = AtomicU64::new(1);

struct TempDb {
    path: PathBuf,
}

impl TempDb {
    fn new(name: &str) -> Self {
        let seq = COUNTER.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!(
            "tacitus-offline-test-{}-{}-{seq}",
            name,
            std::process::id()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        Self {
            path: dir.join("tacitus.db"),
        }
    }
}

impl Drop for TempDb {
    fn drop(&mut self) {
        if let Some(parent) = self.path.parent() {
            let _ = std::fs::remove_dir_all(parent);
        }
    }
}

struct TestServer {
    address: SocketAddr,
    metrics_address: SocketAddr,
    arresto: Option<oneshot::Sender<()>>,
    arresto_metriche: Option<oneshot::Sender<()>>,
    ws_server: tokio::task::JoinHandle<()>,
    metrics_server: tokio::task::JoinHandle<()>,
    relay: RelayHandle,
    actor: tokio::task::JoinHandle<()>,
    metriche: Metriche,
    push_rx: mpsc::Receiver<TacitusId>,
}

impl TestServer {
    async fn start(db_path: Option<PathBuf>) -> Self {
        let metriche = Metriche::new();
        let store = SqliteStore::open(db_path.as_deref()).unwrap();
        let (push_tx, push_rx) = mpsc::channel(512);
        let (relay, actor) =
            avvia_relay_actor_con_persistenza(256, metriche.clone(), store, Some(push_tx));

        let ws_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = ws_listener.local_addr().unwrap();
        let metrics_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let metrics_address = metrics_listener.local_addr().unwrap();

        let router = crea_router_con_metriche(
            relay.clone(),
            Configurazione {
                indirizzo: address,
                indirizzo_metriche: Some(metrics_address),
                origini_pubbliche: vec!["http://localhost".to_owned()],
                proxy_fidati: vec![],
                database_path: db_path,
            },
            metriche.clone(),
        );
        let metrics_router = crea_router_metriche(metriche.clone());

        let (stop_ws_tx, stop_ws_rx) = oneshot::channel::<()>();
        let (stop_m_tx, stop_m_rx) = oneshot::channel::<()>();
        let ws_server = tokio::spawn(async move {
            axum::serve(
                ws_listener,
                router.into_make_service_with_connect_info::<SocketAddr>(),
            )
            .with_graceful_shutdown(async move {
                let _ = stop_ws_rx.await;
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

        Self {
            address,
            metrics_address,
            arresto: Some(stop_ws_tx),
            arresto_metriche: Some(stop_m_tx),
            ws_server,
            metrics_server,
            relay,
            actor,
            metriche,
            push_rx,
        }
    }

    async fn stop(mut self) {
        if let Some(tx) = self.arresto.take() {
            let _ = tx.send(());
        }
        if let Some(tx) = self.arresto_metriche.take() {
            let _ = tx.send(());
        }
        let _ = self.ws_server.await;
        let _ = self.metrics_server.await;
        let _ = self.relay.arresta().await;
        let _ = self.actor.await;
    }

    async fn metrics_body(&self) -> String {
        let mut stream = TcpStream::connect(self.metrics_address).await.unwrap();
        stream
            .write_all(b"GET /metrics HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n")
            .await
            .unwrap();
        let mut raw = String::new();
        tokio::time::timeout(Duration::from_secs(2), stream.read_to_string(&mut raw))
            .await
            .unwrap()
            .unwrap();
        let (_, body) = raw.split_once("\r\n\r\n").unwrap();
        body.to_owned()
    }

    fn drain_push_notifications(&mut self) -> Vec<TacitusId> {
        let mut ids = Vec::new();
        while let Ok(id) = self.push_rx.try_recv() {
            ids.push(id);
        }
        ids
    }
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

async fn connect_auth_with_features(
    address: SocketAddr,
    nickname: &str,
    seed: u8,
    features: Option<Vec<&str>>,
    blocks: Vec<&str>,
) -> (WsStream, SigningKey, IdentityDocument, Value) {
    let mut request = format!("ws://{address}/ws").into_client_request().unwrap();
    request
        .headers_mut()
        .insert("origin", HeaderValue::from_static("http://localhost"));
    let (mut socket, _) = connect_async(request).await.unwrap();
    let (key, doc) = identity_for(seed, nickname);

    let challenge = read_frame(&mut socket).await;
    assert_eq!(challenge["type"], "auth.challenge");
    let nonce = URL_SAFE_NO_PAD
        .decode(challenge["nonce"].as_str().unwrap())
        .unwrap();
    let sig: Signature = key.sign(&authentication_payload(&doc, &nonce).unwrap());
    let mut respond = json!({
        "v": 3,
        "type": "auth.respond",
        "nickname": nickname,
        "public_key": URL_SAFE_NO_PAD.encode(doc.public_key()),
        "signature": URL_SAFE_NO_PAD.encode(sig.to_bytes()),
    });
    if let Some(features) = features {
        respond["features"] = json!(features);
    }
    send_json(&mut socket, respond).await;
    send_json(
        &mut socket,
        json!({
            "v": 3,
            "type": "contact.blocks.sync",
            "tacitus_ids": blocks,
        }),
    )
    .await;
    let ready = read_frame(&mut socket).await;
    assert_eq!(ready["type"], "auth.ready");
    (socket, key, doc, ready)
}

async fn send_json(socket: &mut WsStream, value: Value) {
    socket
        .send(Message::Text(value.to_string().into()))
        .await
        .unwrap();
}

async fn read_frame(socket: &mut WsStream) -> Value {
    loop {
        let msg = tokio::time::timeout(Duration::from_secs(3), socket.next())
            .await
            .expect("timed out waiting for ws frame")
            .expect("ws stream ended")
            .expect("ws read error");
        if let Message::Text(text) = msg {
            return serde_json::from_str(text.as_str()).unwrap();
        }
    }
}

async fn read_until_queue_drained(socket: &mut WsStream) -> Vec<Value> {
    let mut frames = Vec::new();
    loop {
        let frame = read_frame(socket).await;
        let is_drained = frame["type"] == "queue.drained";
        frames.push(frame);
        if is_drained {
            return frames;
        }
    }
}

async fn assert_no_frame(socket: &mut WsStream) {
    let res = tokio::time::timeout(Duration::from_millis(80), socket.next()).await;
    assert!(
        res.is_err(),
        "expected no frame, but received: {:?}",
        res.ok()
    );
}

fn sign_member(
    creator_key: &SigningKey,
    group_id: &[u8; 16],
    creator_doc: &IdentityDocument,
    member_doc: &IdentityDocument,
    epoch: u64,
    group_name: &str,
) -> String {
    let payload = group_member_payload(
        group_id,
        creator_doc.id(),
        member_doc.id(),
        epoch,
        group_name,
    )
    .unwrap();
    let sig: Signature = creator_key.sign(&payload);
    URL_SAFE_NO_PAD.encode(sig.to_bytes())
}

fn sign_revoke(
    creator_key: &SigningKey,
    group_id: &[u8; 16],
    creator_doc: &IdentityDocument,
    target_doc: &IdentityDocument,
    epoch: u64,
) -> String {
    let payload = group_revoke_payload(group_id, creator_doc.id(), target_doc.id(), epoch).unwrap();
    let sig: Signature = creator_key.sign(&payload);
    URL_SAFE_NO_PAD.encode(sig.to_bytes())
}

fn sign_dissolve(
    creator_key: &SigningKey,
    group_id: &[u8; 16],
    creator_doc: &IdentityDocument,
) -> String {
    let payload = group_dissolve_payload(group_id, creator_doc.id()).unwrap();
    let sig: Signature = creator_key.sign(&payload);
    URL_SAFE_NO_PAD.encode(sig.to_bytes())
}

fn group_join_frame(
    req_id: &str,
    group_id: &str,
    group_name: &str,
    creator_doc: &IdentityDocument,
    member_epoch: u64,
    member_signature: &str,
    revocations: Vec<Value>,
) -> Value {
    json!({
        "v": 3,
        "type": "group.join",
        "request_id": req_id,
        "group_id": group_id,
        "group_name": group_name,
        "creator_id": format_tacitus_id(creator_doc.id()),
        "creator_nickname": creator_doc.nickname(),
        "creator_public_key": URL_SAFE_NO_PAD.encode(creator_doc.public_key()),
        "member_epoch": member_epoch,
        "member_signature": member_signature,
        "revocations": revocations,
    })
}

fn group_invite_frame(
    req_id: &str,
    group_id: &str,
    group_name: &str,
    creator_doc: &IdentityDocument,
    target_doc: &IdentityDocument,
    member_epoch: u64,
    member_signature: &str,
) -> Value {
    json!({
        "v": 3,
        "type": "group.invite.send",
        "request_id": req_id,
        "group_id": group_id,
        "group_name": group_name,
        "target_id": format_tacitus_id(target_doc.id()),
        "creator_nickname": creator_doc.nickname(),
        "creator_public_key": URL_SAFE_NO_PAD.encode(creator_doc.public_key()),
        "member_epoch": member_epoch,
        "member_signature": member_signature,
    })
}

fn complete_pairwise_handshake(
    initiator_key: &SigningKey,
    initiator_doc: IdentityDocument,
    responder_key: &SigningKey,
    responder_doc: IdentityDocument,
) -> (PeerSession, PeerSession) {
    let mut init = PeerSession::initiator(initiator_doc.clone(), responder_doc.id()).unwrap();
    let offer = init.take_outbound().unwrap();
    let mut resp = PeerSession::responder(responder_doc, initiator_doc.id(), &offer).unwrap();
    let resp_sig: Signature = responder_key.sign(&resp.signature_payload().unwrap());
    resp.complete_signature(&resp_sig.to_bytes()).unwrap();
    let response = resp.take_outbound().unwrap();
    init.receive_handshake(&response).unwrap();
    let init_sig: Signature = initiator_key.sign(&init.signature_payload().unwrap());
    init.complete_signature(&init_sig.to_bytes()).unwrap();
    let confirm = init.take_outbound().unwrap();
    resp.receive_handshake(&confirm).unwrap();
    (init, resp)
}

#[tokio::test]
async fn uno_a_uno_offline_consegna_fifo_dopo_scadenza_30s_e_riavvio_con_queue_drained_e_cancellazione_immediata()
 {
    // Given: two 2.0.0 peers with offline_delivery on a file-backed SQLite store
    let db = TempDb::new("one_to_one_restart");
    let server1 = TestServer::start(Some(db.path.clone())).await;
    let features = Some(vec!["reconnect_receipt", "groups", "offline_delivery"]);

    let (mut alice_ws, alice_key, alice_doc, _) =
        connect_auth_with_features(server1.address, "alice", 1, features.clone(), vec![]).await;
    assert_eq!(read_frame(&mut alice_ws).await["type"], "queue.drained");

    let (mut bob_ws, bob_key, bob_doc, _) =
        connect_auth_with_features(server1.address, "bob", 2, features.clone(), vec![]).await;
    assert_eq!(read_frame(&mut bob_ws).await["type"], "queue.drained");

    let alice_id = format_tacitus_id(alice_doc.id());
    let bob_id = format_tacitus_id(bob_doc.id());
    let bob_tid = TacitusId::from_bytes(*bob_doc.id());

    send_json(
        &mut alice_ws,
        json!({ "v": 3, "type": "contact.add", "request_id": "a1", "tacitus_id": bob_id }),
    )
    .await;
    assert_eq!(read_frame(&mut alice_ws).await["type"], "contact.pending");
    send_json(
        &mut bob_ws,
        json!({ "v": 3, "type": "contact.add", "request_id": "b1", "tacitus_id": alice_id }),
    )
    .await;
    assert_eq!(read_frame(&mut alice_ws).await["type"], "contact.matched");
    assert_eq!(read_frame(&mut bob_ws).await["type"], "contact.matched");

    // Establish real E2EE Double Ratchet PeerSession and export Bob's state
    let (mut alice_ratchet, bob_ratchet) =
        complete_pairwise_handshake(&alice_key, alice_doc.clone(), &bob_key, bob_doc.clone());
    let bob_state_json = bob_ratchet.export_state_json().unwrap();

    // Bob disconnects; simulate >30s grace-period expiry via ScadenzaSessione
    bob_ws.close(None).await.unwrap();
    let presence_off = read_frame(&mut alice_ws).await;
    assert_eq!(presence_off["type"], "presence.changed");
    assert_eq!(presence_off["online"], false);

    // Wait briefly so Disconnetti processes, then force ScadenzaSessione directly?
    // Even better: verify via a dedicated RelayActor test OR full server restart (which destroys all RAM).
    // Verify Alice does NOT get contact.state { active: false } on server1 before restart.
    assert_no_frame(&mut alice_ws).await;

    // When: full backend restart on the same SQLite file (all RAM wiped, past any 30s session state)
    let _ = alice_ws.close(None).await;
    server1.stop().await;
    let mut server2 = TestServer::start(Some(db.path.clone())).await;

    // Alice reconnects while Bob stays offline -> receives contact.matched { online: false, peer_features }
    let (mut alice_ws2, _, _, _) =
        connect_auth_with_features(server2.address, "alice", 1, features.clone(), vec![]).await;
    let init_frames = read_until_queue_drained(&mut alice_ws2).await;
    assert_eq!(init_frames.len(), 2);
    assert_eq!(init_frames[0]["type"], "contact.matched");
    assert_eq!(init_frames[0]["tacitus_id"], bob_id);
    assert_eq!(init_frames[0]["online"], false);
    assert_eq!(
        init_frames[0]["peer_features"],
        json!(["reconnect_receipt", "groups", "offline_delivery"])
    );
    assert_eq!(init_frames[1]["type"], "queue.drained");
    assert_eq!(init_frames[1]["v"], 3);

    // Alice sends 3 encrypted text messages while Bob is offline
    for (idx, plaintext) in ["primo offline", "secondo offline", "terzo offline"]
        .into_iter()
        .enumerate()
    {
        let body = alice_ratchet
            .encrypt(plaintext, 1_700_000_000_000 + idx as u64)
            .unwrap();
        send_json(
            &mut alice_ws2,
            json!({
                "v": 3,
                "type": "message.send",
                "request_id": format!("msg-{idx}"),
                "to_id": bob_id,
                "body": body,
            }),
        )
        .await;
        let sent = read_frame(&mut alice_ws2).await;
        assert_eq!(sent["type"], "message.sent");
        assert_eq!(sent["request_id"], format!("msg-{idx}"));
        assert_eq!(sent["queued"], true);
    }
    let pushes = server2.drain_push_notifications();
    assert_eq!(pushes, vec![bob_tid.clone(), bob_tid.clone(), bob_tid]);

    // Restart backend a second time BEFORE Bob drains!
    let _ = alice_ws2.close(None).await;
    server2.stop().await;
    let server3 = TestServer::start(Some(db.path.clone())).await;

    // Then: Bob connects -> receives contact.matched, all 3 messages in strict FIFO order, then queue.drained
    let (mut bob_ws3, _, _, _) =
        connect_auth_with_features(server3.address, "bob", 2, features.clone(), vec![]).await;
    let drained_frames = read_until_queue_drained(&mut bob_ws3).await;
    assert_eq!(drained_frames.len(), 5);
    assert_eq!(drained_frames[0]["type"], "contact.matched");
    assert_eq!(drained_frames[0]["tacitus_id"], alice_id);
    assert_eq!(drained_frames[0]["online"], false);
    assert_eq!(
        drained_frames[4],
        json!({ "v": 3, "type": "queue.drained" })
    );

    let mut bob_ratchet_restored =
        PeerSession::import_state_json(bob_doc.clone(), alice_doc.id(), &bob_state_json).unwrap();
    let mut decrypted = Vec::new();
    for frame in &drained_frames[1..=3] {
        assert_eq!(frame["type"], "message.received");
        assert_eq!(frame["from_id"], alice_id);
        let msg = bob_ratchet_restored
            .decrypt(frame["body"].as_str().unwrap())
            .unwrap();
        decrypted.push(msg.text);
    }
    assert_eq!(
        decrypted,
        vec!["primo offline", "secondo offline", "terzo offline"]
    );

    // Rows were immediately deleted upon delivery: SQLite offline_queue is empty and reconnect sees 0 messages
    assert_eq!(server3.relay.store().count_offline_queue().unwrap(), 0);
    let _ = bob_ws3.close(None).await;
    let (mut bob_ws4, _, _, _) =
        connect_auth_with_features(server3.address, "bob", 2, features, vec![]).await;
    let second_connect_frames = read_until_queue_drained(&mut bob_ws4).await;
    assert_eq!(second_connect_frames.len(), 2);
    assert_eq!(second_connect_frames[0]["type"], "contact.matched");
    assert_eq!(second_connect_frames[1]["type"], "queue.drained");

    let _ = bob_ws4.close(None).await;
    server3.stop().await;
}

#[tokio::test]
async fn relazione_offline_capable_non_cade_su_scadenza_sessione_mentre_peer_1_4_0_mantiene_teardown_30s()
 {
    // Given: direct RelayActor control to invoke ScadenzaSessione deterministically
    let db = TempDb::new("legacy_vs_modern_teardown");
    let store = SqliteStore::open(Some(&db.path)).unwrap();
    let (push_tx, mut push_rx) = mpsc::channel(64);
    let (relay, actor) =
        avvia_relay_actor_con_persistenza(64, Metriche::new(), store, Some(push_tx));

    let alice_id = TacitusId::from_bytes([10; 16]);
    let modern_bob_id = TacitusId::from_bytes([11; 16]);
    let legacy_carol_id = TacitusId::from_bytes([12; 16]);
    let alice = IdentitaAutenticata::new(alice_id.clone(), "alice".into(), vec![10; 65]).unwrap();
    let bob = IdentitaAutenticata::new(modern_bob_id.clone(), "bob".into(), vec![11; 65]).unwrap();
    let carol =
        IdentitaAutenticata::new(legacy_carol_id.clone(), "carol".into(), vec![12; 65]).unwrap();

    let s_alice = SessionId::new("s-alice").unwrap();
    let s_bob = SessionId::new("s-bob").unwrap();
    let s_carol = SessionId::new("s-carol").unwrap();
    let (d_alice, mut rx_alice) = nuovo_canale_sessione(s_alice.clone(), 32);
    let (d_bob, mut rx_bob) = nuovo_canale_sessione(s_bob.clone(), 32);
    let (d_carol, mut rx_carol) = nuovo_canale_sessione(s_carol.clone(), 32);

    relay
        .registra(RegistrazioneSessione {
            identita: alice,
            sessione: s_alice.clone(),
            blocchi: vec![],
            features: vec![
                "reconnect_receipt".into(),
                "groups".into(),
                "offline_delivery".into(),
            ],
            destinatario: d_alice,
        })
        .await
        .unwrap();
    relay
        .registra(RegistrazioneSessione {
            identita: bob,
            sessione: s_bob.clone(),
            blocchi: vec![],
            features: vec![
                "reconnect_receipt".into(),
                "groups".into(),
                "offline_delivery".into(),
            ],
            destinatario: d_bob,
        })
        .await
        .unwrap();
    relay
        .registra(RegistrazioneSessione {
            identita: carol.clone(),
            sessione: s_carol.clone(),
            blocchi: vec![],
            // Legacy 1.4.0 client: no offline_delivery
            features: vec![],
            destinatario: d_carol,
        })
        .await
        .unwrap();

    // Alice matches with Modern Bob and Legacy Carol
    for (sess, dest, req) in [
        (&s_alice, &modern_bob_id, "ab"),
        (&s_bob, &alice_id, "ba"),
        (&s_alice, &legacy_carol_id, "ac"),
        (&s_carol, &alice_id, "ca"),
    ] {
        relay
            .esegui(ComandoRelay::CreaIntento {
                sessione: sess.clone(),
                richiesta: tacitus_backend::domain::relay::RichiestaId::new(req).unwrap(),
                destinatario: dest.clone(),
            })
            .await
            .unwrap();
    }
    while rx_alice.eventi.try_recv().is_ok() {}
    while rx_bob.eventi.try_recv().is_ok() {}
    while rx_carol.eventi.try_recv().is_ok() {}

    // When: both Bob and Carol disconnect
    relay
        .esegui(ComandoRelay::Disconnetti {
            sessione: s_bob.clone(),
        })
        .await
        .unwrap();
    relay
        .esegui(ComandoRelay::Disconnetti {
            sessione: s_carol.clone(),
        })
        .await
        .unwrap();

    // Even during grace period before 30s, Alice CANNOT queue offline to 1.4.0 Carol!
    let early_send_legacy = relay
        .esegui(ComandoRelay::Instrada {
            sessione: s_alice.clone(),
            richiesta: tacitus_backend::domain::relay::RichiestaId::new("m-legacy-early").unwrap(),
            destinatario: legacy_carol_id.clone(),
            tipo: tacitus_backend::domain::relay::TipoPayload::Messaggio,
            corpo: tacitus_backend::domain::relay::CorpoCifrato::new("nope").unwrap(),
        })
        .await;
    assert!(early_send_legacy.is_err());

    // Now expire both Bob and Carol (simulating 30s timeout)
    relay
        .esegui(ComandoRelay::ScadenzaSessione {
            identita: modern_bob_id.clone(),
            sessione: s_bob,
        })
        .await
        .unwrap();
    relay
        .esegui(ComandoRelay::ScadenzaSessione {
            identita: legacy_carol_id.clone(),
            sessione: s_carol,
        })
        .await
        .unwrap();

    // Then: Alice gets RelazioneTerminata ONLY for legacy Carol, NOT for modern Bob!
    let mut alice_events = Vec::new();
    while let Ok(ev) = rx_alice.eventi.try_recv() {
        alice_events.push(ev);
    }
    assert!(alice_events.iter().any(|ev| matches!(
        ev,
        tacitus_backend::application::relay::EventoSessione::RelazioneTerminata { tacitus_id }
            if tacitus_id == &legacy_carol_id
    )));
    assert!(!alice_events.iter().any(|ev| matches!(
        ev,
        tacitus_backend::application::relay::EventoSessione::RelazioneTerminata { tacitus_id }
            if tacitus_id == &modern_bob_id
    )));

    // Alice can still send offline message to expired modern Bob (queued + push), NOT to Carol
    relay
        .esegui(ComandoRelay::Instrada {
            sessione: s_alice.clone(),
            richiesta: tacitus_backend::domain::relay::RichiestaId::new("m-bob").unwrap(),
            destinatario: modern_bob_id.clone(),
            tipo: tacitus_backend::domain::relay::TipoPayload::Messaggio,
            corpo: tacitus_backend::domain::relay::CorpoCifrato::new("for-bob").unwrap(),
        })
        .await
        .unwrap();
    assert_eq!(push_rx.try_recv().unwrap(), modern_bob_id);
    assert!(push_rx.try_recv().is_err());

    let after_expiry_legacy = relay
        .esegui(ComandoRelay::Instrada {
            sessione: s_alice,
            richiesta: tacitus_backend::domain::relay::RichiestaId::new("m-legacy").unwrap(),
            destinatario: legacy_carol_id,
            tipo: tacitus_backend::domain::relay::TipoPayload::Messaggio,
            corpo: tacitus_backend::domain::relay::CorpoCifrato::new("nope2").unwrap(),
        })
        .await;
    assert!(after_expiry_legacy.is_err());

    // Legacy Carol reconnects without offline_delivery -> receives ONLY AutenticazioneCompletata, NO queue.drained
    let s_carol_2 = SessionId::new("s-carol-2").unwrap();
    let (d_carol_2, mut rx_carol_2) = nuovo_canale_sessione(s_carol_2.clone(), 16);
    relay
        .registra(RegistrazioneSessione {
            identita: carol,
            sessione: s_carol_2,
            blocchi: vec![],
            features: vec![],
            destinatario: d_carol_2,
        })
        .await
        .unwrap();
    assert!(matches!(
        rx_carol_2.eventi.recv().await,
        Some(tacitus_backend::application::relay::EventoSessione::AutenticazioneCompletata { .. })
    ));
    assert!(rx_carol_2.eventi.try_recv().is_err());

    relay.arresta().await.unwrap();
    actor.await.unwrap();
}

#[tokio::test]
async fn blocco_persistito_su_sqlite_impedisce_accodamento_1a1_gruppo_e_push_dopo_riavvio() {
    // Given: Alice, Bob, Carol with offline_delivery; Bob blocks Alice; server restarts
    let db = TempDb::new("blocked_restart");
    let server1 = TestServer::start(Some(db.path.clone())).await;
    let features = Some(vec!["reconnect_receipt", "groups", "offline_delivery"]);

    let (mut alice_ws, alice_key, alice_doc, _) =
        connect_auth_with_features(server1.address, "alice", 21, features.clone(), vec![]).await;
    let _ = read_until_queue_drained(&mut alice_ws).await;
    let (mut bob_ws, _bob_key, bob_doc, _) =
        connect_auth_with_features(server1.address, "bob", 22, features.clone(), vec![]).await;
    let _ = read_until_queue_drained(&mut bob_ws).await;
    let (mut carol_ws, carol_key, carol_doc, _) =
        connect_auth_with_features(server1.address, "carol", 23, features.clone(), vec![]).await;
    let _ = read_until_queue_drained(&mut carol_ws).await;

    let alice_id = format_tacitus_id(alice_doc.id());
    let bob_id = format_tacitus_id(bob_doc.id());
    let _carol_id = format_tacitus_id(carol_doc.id());
    let bob_tid = TacitusId::from_bytes(*bob_doc.id());
    let carol_tid = TacitusId::from_bytes(*carol_doc.id());

    // Alice & Bob match 1-to-1
    send_json(
        &mut alice_ws,
        json!({ "v": 3, "type": "contact.add", "request_id": "a1", "tacitus_id": bob_id }),
    )
    .await;
    assert_eq!(read_frame(&mut alice_ws).await["type"], "contact.pending");
    send_json(
        &mut bob_ws,
        json!({ "v": 3, "type": "contact.add", "request_id": "b1", "tacitus_id": alice_id }),
    )
    .await;
    assert_eq!(read_frame(&mut alice_ws).await["type"], "contact.matched");
    assert_eq!(read_frame(&mut bob_ws).await["type"], "contact.matched");

    // Carol creates group with Alice, Bob, Carol
    let gid_bytes = [0x42_u8; 16];
    let gid = format_group_id(&gid_bytes);
    let gname = "Blocco Gruppo";
    for (ws, req, doc) in [
        (&mut carol_ws, "jc", &carol_doc),
        (&mut alice_ws, "ja", &alice_doc),
        (&mut bob_ws, "jb", &bob_doc),
    ] {
        let sig = sign_member(&carol_key, &gid_bytes, &carol_doc, doc, 1, gname);
        send_json(
            ws,
            group_join_frame(req, &gid, gname, &carol_doc, 1, &sig, vec![]),
        )
        .await;
        assert_eq!(read_frame(ws).await["type"], "group.state");
    }
    let _ = read_frame(&mut carol_ws).await;
    let _ = read_frame(&mut carol_ws).await;
    let _ = read_frame(&mut alice_ws).await;

    // Bob blocks Alice
    send_json(
        &mut bob_ws,
        json!({ "v": 3, "type": "contact.block", "request_id": "blk-1", "tacitus_id": alice_id }),
    )
    .await;
    assert_eq!(read_frame(&mut bob_ws).await["type"], "contact.blocked");
    assert_eq!(read_frame(&mut alice_ws).await["type"], "contact.state");

    // Full server restart; Bob and Carol remain offline
    let _ = alice_ws.close(None).await;
    let _ = bob_ws.close(None).await;
    let _ = carol_ws.close(None).await;
    server1.stop().await;

    let mut server2 = TestServer::start(Some(db.path.clone())).await;

    // When: Alice reconnects while Bob and Carol are offline
    let (mut alice_ws2, _, _, _) =
        connect_auth_with_features(server2.address, "alice", 21, features.clone(), vec![]).await;
    let init = read_until_queue_drained(&mut alice_ws2).await;
    assert_eq!(init.len(), 1);
    assert_eq!(init[0]["type"], "queue.drained");

    // Alice joins the persisted group
    let alice_sig = sign_member(
        &identity_for(23, "carol").0,
        &gid_bytes,
        &carol_doc,
        &alice_doc,
        1,
        gname,
    );
    send_json(
        &mut alice_ws2,
        group_join_frame("ja2", &gid, gname, &carol_doc, 1, &alice_sig, vec![]),
    )
    .await;
    assert_eq!(read_frame(&mut alice_ws2).await["type"], "group.state");

    // 1. Alice cannot send offline 1-to-1 message to blocked Bob
    send_json(
        &mut alice_ws2,
        json!({ "v": 3, "type": "message.send", "request_id": "m-blk", "to_id": bob_id, "body": "blocked" }),
    )
    .await;
    let err1 = read_frame(&mut alice_ws2).await;
    assert_eq!(err1["type"], "error");
    assert_eq!(err1["code"], "contact_unavailable");

    // 2. Alice cannot send offline group pairwise to blocked Bob
    send_json(
        &mut alice_ws2,
        json!({
            "v": 3,
            "type": "group.pairwise.send",
            "request_id": "pw-blk",
            "group_id": gid,
            "to_id": bob_id,
            "kind": "sender_key",
            "body": "blocked-pw",
        }),
    )
    .await;
    let err2 = read_frame(&mut alice_ws2).await;
    assert_eq!(err2["type"], "error");
    assert_eq!(err2["code"], "contact_unavailable");

    // 3. Alice sends group.message.send -> queued ONLY for Carol, NOT for Bob; push emitted ONLY for Carol
    send_json(
        &mut alice_ws2,
        json!({
            "v": 3,
            "type": "group.message.send",
            "request_id": "gm-ok",
            "group_id": gid,
            "body": "only-carol",
        }),
    )
    .await;
    let gm_sent = read_frame(&mut alice_ws2).await;
    assert_eq!(gm_sent["type"], "group.message.sent");
    assert_eq!(gm_sent["queued_count"], 1);
    let pushes = server2.drain_push_notifications();
    assert_eq!(pushes, vec![carol_tid]);
    assert!(!pushes.contains(&bob_tid));

    // Bob reconnects -> receives NO message from Alice
    let (mut bob_ws2, _, _, _) = connect_auth_with_features(
        server2.address,
        "bob",
        22,
        features.clone(),
        vec![&alice_id],
    )
    .await;
    let bob_frames = read_until_queue_drained(&mut bob_ws2).await;
    assert_eq!(bob_frames.len(), 1);
    assert_eq!(bob_frames[0]["type"], "queue.drained");

    // Carol reconnects -> receives Alice's group message before queue.drained
    let (mut carol_ws2, _, _, _) =
        connect_auth_with_features(server2.address, "carol", 23, features, vec![]).await;
    let carol_frames = read_until_queue_drained(&mut carol_ws2).await;
    assert_eq!(carol_frames.len(), 2);
    assert_eq!(carol_frames[0]["type"], "group.message.received");
    assert_eq!(carol_frames[0]["body"], "only-carol");
    assert_eq!(carol_frames[1]["type"], "queue.drained");

    let _ = alice_ws2.close(None).await;
    let _ = bob_ws2.close(None).await;
    let _ = carol_ws2.close(None).await;
    drop(alice_key);
    server2.stop().await;
}

#[tokio::test]
async fn gruppi_offline_accodano_messaggi_inviti_risposte_pairwise_left_removed_e_dissolved_con_group_state_online_bool()
 {
    // Given: Alice (creator), Bob, Carol, Dave all support offline_delivery on file-backed SQLite
    let db = TempDb::new("groups_offline");
    let mut server1 = TestServer::start(Some(db.path.clone())).await;
    let features = Some(vec!["reconnect_receipt", "groups", "offline_delivery"]);

    let (mut alice_ws, alice_key, alice_doc, _) =
        connect_auth_with_features(server1.address, "alice", 31, features.clone(), vec![]).await;
    let _ = read_until_queue_drained(&mut alice_ws).await;
    let (mut bob_ws, bob_key, bob_doc, _) =
        connect_auth_with_features(server1.address, "bob", 32, features.clone(), vec![]).await;
    let _ = read_until_queue_drained(&mut bob_ws).await;
    let (mut carol_ws, _carol_key, carol_doc, _) =
        connect_auth_with_features(server1.address, "carol", 33, features.clone(), vec![]).await;
    let _ = read_until_queue_drained(&mut carol_ws).await;
    let (mut dave_ws, _dave_key, dave_doc, _) =
        connect_auth_with_features(server1.address, "dave", 34, features.clone(), vec![]).await;
    let _ = read_until_queue_drained(&mut dave_ws).await;

    let alice_id = format_tacitus_id(alice_doc.id());
    let bob_id = format_tacitus_id(bob_doc.id());
    let carol_id = format_tacitus_id(carol_doc.id());
    let dave_id = format_tacitus_id(dave_doc.id());

    let gid_bytes = [0x77_u8; 16];
    let gid = format_group_id(&gid_bytes);
    let gname = "Gruppo P2";
    let alice_sig = sign_member(&alice_key, &gid_bytes, &alice_doc, &alice_doc, 1, gname);
    send_json(
        &mut alice_ws,
        group_join_frame("ja", &gid, gname, &alice_doc, 1, &alice_sig, vec![]),
    )
    .await;
    let alice_state = read_frame(&mut alice_ws).await;
    assert_eq!(alice_state["type"], "group.state");
    assert_eq!(alice_state["members"][0]["online"], true);

    // Bob goes offline BEFORE invite, Carol and Dave stay offline after registering
    bob_ws.close(None).await.unwrap();
    carol_ws.close(None).await.unwrap();
    dave_ws.close(None).await.unwrap();
    tokio::time::sleep(Duration::from_millis(50)).await;
    let _ = server1.drain_push_notifications();

    // Alice invites offline Bob, offline Carol, offline Dave
    for (req, target_doc) in [
        ("inv-b", &bob_doc),
        ("inv-c", &carol_doc),
        ("inv-d", &dave_doc),
    ] {
        let sig = sign_member(&alice_key, &gid_bytes, &alice_doc, target_doc, 1, gname);
        send_json(
            &mut alice_ws,
            group_invite_frame(req, &gid, gname, &alice_doc, target_doc, 1, &sig),
        )
        .await;
        assert_eq!(read_frame(&mut alice_ws).await["type"], "group.invite.sent");
    }
    let invite_pushes = server1.drain_push_notifications();
    assert_eq!(invite_pushes.len(), 3);

    // Alice goes offline and server restarts!
    let _ = alice_ws.close(None).await;
    server1.stop().await;
    let server2 = TestServer::start(Some(db.path.clone())).await;

    // Bob connects (Alice is offline!), receives queued group.invite.received BEFORE queue.drained, and ACCEPTS!
    let (mut bob_ws2, _, _, _) =
        connect_auth_with_features(server2.address, "bob", 32, features.clone(), vec![]).await;
    let bob_init = read_until_queue_drained(&mut bob_ws2).await;
    assert_eq!(bob_init.len(), 2);
    assert_eq!(bob_init[0]["type"], "group.invite.received");
    assert_eq!(bob_init[0]["group_id"], gid);
    assert_eq!(bob_init[1]["type"], "queue.drained");

    send_json(
        &mut bob_ws2,
        json!({ "v": 3, "type": "group.invite.respond", "request_id": "bob-acc", "group_id": gid, "accepted": true }),
    )
    .await;
    let bob_state = read_frame(&mut bob_ws2).await;
    assert_eq!(bob_state["type"], "group.state");
    // group.state reports Alice (offline) and Bob (online)
    let members = bob_state["members"].as_array().unwrap();
    assert_eq!(members.len(), 2);
    assert!(
        members
            .iter()
            .any(|m| m["tacitus_id"] == alice_id && m["online"] == false)
    );
    assert!(
        members
            .iter()
            .any(|m| m["tacitus_id"] == bob_id && m["online"] == true)
    );

    // Carol connects and DECLINES while Alice is offline
    let (mut carol_ws2, _, _, _) =
        connect_auth_with_features(server2.address, "carol", 33, features.clone(), vec![]).await;
    let carol_init = read_until_queue_drained(&mut carol_ws2).await;
    assert_eq!(carol_init[0]["type"], "group.invite.received");
    send_json(
        &mut carol_ws2,
        json!({ "v": 3, "type": "group.invite.respond", "request_id": "carol-dec", "group_id": gid, "accepted": false }),
    )
    .await;
    assert_eq!(
        read_frame(&mut carol_ws2).await["type"],
        "group.invite.declined"
    );

    // Dave connects and ACCEPTS
    let (mut dave_ws2, _, _, _) =
        connect_auth_with_features(server2.address, "dave", 34, features.clone(), vec![]).await;
    let dave_init = read_until_queue_drained(&mut dave_ws2).await;
    assert_eq!(dave_init[0]["type"], "group.invite.received");
    send_json(
        &mut dave_ws2,
        json!({ "v": 3, "type": "group.invite.respond", "request_id": "dave-acc", "group_id": gid, "accepted": true }),
    )
    .await;
    assert_eq!(read_frame(&mut dave_ws2).await["type"], "group.state");
    assert_eq!(
        read_frame(&mut bob_ws2).await["type"],
        "group.member.online"
    );

    // Alice reconnects -> receives queued invite.accepted(Bob), invite.declined(Carol), invite.accepted(Dave) in FIFO before queue.drained!
    let (mut alice_ws2, _, _, _) =
        connect_auth_with_features(server2.address, "alice", 31, features.clone(), vec![]).await;
    let alice_init = read_until_queue_drained(&mut alice_ws2).await;
    assert_eq!(alice_init.len(), 4);
    assert_eq!(alice_init[0]["type"], "group.invite.accepted");
    assert_eq!(alice_init[0]["target_id"], bob_id);
    assert_eq!(alice_init[1]["type"], "group.invite.declined");
    assert_eq!(alice_init[1]["target_id"], carol_id);
    assert_eq!(alice_init[2]["type"], "group.invite.accepted");
    assert_eq!(alice_init[2]["target_id"], dave_id);
    assert_eq!(alice_init[3]["type"], "queue.drained");

    // Alice joins group; Bob & Dave go offline; Alice sends pairwise (handshake + sender_key) + group.message to offline Bob & Dave!
    send_json(
        &mut alice_ws2,
        group_join_frame("ja2", &gid, gname, &alice_doc, 1, &alice_sig, vec![]),
    )
    .await;
    let a_state2 = read_frame(&mut alice_ws2).await;
    assert_eq!(a_state2["members"].as_array().unwrap().len(), 3);
    let _ = read_frame(&mut bob_ws2).await;
    let _ = read_frame(&mut dave_ws2).await;

    let _ = bob_ws2.close(None).await;
    let _ = dave_ws2.close(None).await;
    assert_eq!(
        read_frame(&mut alice_ws2).await["type"],
        "group.member.offline"
    );
    assert_eq!(
        read_frame(&mut alice_ws2).await["type"],
        "group.member.offline"
    );

    // Establish real pairwise PeerSession & GroupSenderKey between Alice and Bob offline
    let mut alice_pair = PeerSession::initiator(alice_doc.clone(), bob_doc.id()).unwrap();
    let offer = alice_pair.take_outbound().unwrap();
    send_json(
        &mut alice_ws2,
        json!({
            "v": 3,
            "type": "group.pairwise.send",
            "request_id": "pw-h",
            "group_id": gid,
            "to_id": bob_id,
            "kind": "handshake",
            "body": offer,
        }),
    )
    .await;
    assert_eq!(
        read_frame(&mut alice_ws2).await["type"],
        "group.pairwise.sent"
    );

    // Use a ready pairwise session for sender_key + real GroupSenderKey encryption
    let (mut alice_sk_pair, mut bob_sk_pair) =
        complete_pairwise_handshake(&alice_key, alice_doc.clone(), &bob_key, bob_doc.clone());
    let mut alice_sender_key = GroupSenderKey::new(&gid_bytes, alice_doc.id()).unwrap();
    let dist_ct = alice_sk_pair
        .encrypt_content(
            &alice_sender_key.distribution_json().unwrap(),
            1_700_000_001_000,
        )
        .unwrap();
    send_json(
        &mut alice_ws2,
        json!({
            "v": 3,
            "type": "group.pairwise.send",
            "request_id": "pw-sk",
            "group_id": gid,
            "to_id": bob_id,
            "kind": "sender_key",
            "body": dist_ct,
        }),
    )
    .await;
    assert_eq!(
        read_frame(&mut alice_ws2).await["type"],
        "group.pairwise.sent"
    );

    let gm_ct = alice_sender_key
        .encrypt("ciao gruppo offline", 1_700_000_001_001)
        .unwrap();
    send_json(
        &mut alice_ws2,
        json!({
            "v": 3,
            "type": "group.message.send",
            "request_id": "gm-off",
            "group_id": gid,
            "body": gm_ct,
        }),
    )
    .await;
    let gm_sent = read_frame(&mut alice_ws2).await;
    assert_eq!(gm_sent["type"], "group.message.sent");
    assert_eq!(gm_sent["queued_count"], 2);

    // Dave comes online, receives queued group.message.received, joins, and calls group.leave while Bob is offline
    let (mut dave_ws3, _, _, _) =
        connect_auth_with_features(server2.address, "dave", 34, features.clone(), vec![]).await;
    let dave_frames = read_until_queue_drained(&mut dave_ws3).await;
    assert_eq!(dave_frames[0]["type"], "group.message.received");
    assert_eq!(dave_frames[1]["type"], "queue.drained");

    let dave_sig = sign_member(&alice_key, &gid_bytes, &alice_doc, &dave_doc, 1, gname);
    send_json(
        &mut dave_ws3,
        group_join_frame("jd3", &gid, gname, &alice_doc, 1, &dave_sig, vec![]),
    )
    .await;
    assert_eq!(read_frame(&mut dave_ws3).await["type"], "group.state");
    assert_eq!(
        read_frame(&mut alice_ws2).await["type"],
        "group.member.online"
    );

    send_json(
        &mut dave_ws3,
        json!({ "v": 3, "type": "group.leave", "request_id": "dl1", "group_id": gid }),
    )
    .await;
    assert_eq!(read_frame(&mut dave_ws3).await["type"], "group.left");
    assert_eq!(
        read_frame(&mut alice_ws2).await["type"],
        "group.member.left"
    );

    // Bob reconnects -> gets pairwise(handshake), pairwise(sender_key), group.message.received, group.member.left, queue.drained!
    let (mut bob_ws3, _, _, _) =
        connect_auth_with_features(server2.address, "bob", 32, features.clone(), vec![]).await;
    let bob_frames = read_until_queue_drained(&mut bob_ws3).await;
    assert_eq!(bob_frames.len(), 5);
    assert_eq!(bob_frames[0]["type"], "group.pairwise.received");
    assert_eq!(bob_frames[0]["kind"], "handshake");
    assert_eq!(bob_frames[1]["type"], "group.pairwise.received");
    assert_eq!(bob_frames[1]["kind"], "sender_key");
    assert_eq!(bob_frames[2]["type"], "group.message.received");
    assert_eq!(bob_frames[3]["type"], "group.member.left");
    assert_eq!(bob_frames[3]["tacitus_id"], dave_id);
    assert_eq!(bob_frames[4]["type"], "queue.drained");

    // Decrypt queued sender_key & group message with Bob's protocol objects
    let dec_dist = bob_sk_pair
        .decrypt(bob_frames[1]["body"].as_str().unwrap())
        .unwrap();
    let mut bob_recv_key = GroupReceiverKey::from_distribution_json(
        &gid_bytes,
        alice_doc.id(),
        dec_dist.content.as_deref().unwrap(),
    )
    .unwrap();
    let dec_gm = bob_recv_key
        .decrypt(bob_frames[2]["body"].as_str().unwrap())
        .unwrap();
    assert_eq!(dec_gm.text, "ciao gruppo offline");

    // Now Bob goes offline; Alice removes Bob (group.member.remove) -> queued for offline Bob and revocation survives restart
    let _ = bob_ws3.close(None).await;
    tokio::time::sleep(Duration::from_millis(50)).await;
    let rev_bob = sign_revoke(&alice_key, &gid_bytes, &alice_doc, &bob_doc, 2);
    send_json(
        &mut alice_ws2,
        json!({
            "v": 3,
            "type": "group.member.remove",
            "request_id": "rem-bob",
            "group_id": gid,
            "target_id": bob_id,
            "epoch": 2,
            "revocation_signature": rev_bob,
        }),
    )
    .await;
    assert_eq!(
        read_frame(&mut alice_ws2).await["type"],
        "group.member.removed"
    );

    let (mut bob_ws4, _, _, _) =
        connect_auth_with_features(server2.address, "bob", 32, features.clone(), vec![]).await;
    let bob_rem_frames = read_until_queue_drained(&mut bob_ws4).await;
    assert_eq!(bob_rem_frames[0]["type"], "group.member.removed");
    assert_eq!(bob_rem_frames[0]["target_id"], bob_id);
    assert_eq!(bob_rem_frames[1]["type"], "queue.drained");

    // Bob cannot rejoin with epoch 1 after restart
    let bob_sig1 = sign_member(&alice_key, &gid_bytes, &alice_doc, &bob_doc, 1, gname);
    send_json(
        &mut bob_ws4,
        group_join_frame("jb-rev", &gid, gname, &alice_doc, 1, &bob_sig1, vec![]),
    )
    .await;
    assert_eq!(
        read_frame(&mut bob_ws4).await["code"],
        "group_member_revoked"
    );

    // Create a second group with Dave; Dave goes offline; Alice dissolves it -> Dave receives group.dissolved on reconnect + restart blocks rejoin
    let gid2_bytes = [0x88_u8; 16];
    let gid2 = format_group_id(&gid2_bytes);
    let a2_sig = sign_member(
        &alice_key,
        &gid2_bytes,
        &alice_doc,
        &alice_doc,
        1,
        "Sciogli",
    );
    let d2_sig = sign_member(&alice_key, &gid2_bytes, &alice_doc, &dave_doc, 1, "Sciogli");
    send_json(
        &mut alice_ws2,
        group_join_frame("ja-g2", &gid2, "Sciogli", &alice_doc, 1, &a2_sig, vec![]),
    )
    .await;
    assert_eq!(read_frame(&mut alice_ws2).await["type"], "group.state");
    send_json(
        &mut dave_ws3,
        group_join_frame("jd-g2", &gid2, "Sciogli", &alice_doc, 1, &d2_sig, vec![]),
    )
    .await;
    assert_eq!(read_frame(&mut dave_ws3).await["type"], "group.state");
    assert_eq!(
        read_frame(&mut alice_ws2).await["type"],
        "group.member.online"
    );

    let _ = dave_ws3.close(None).await;
    assert_eq!(
        read_frame(&mut alice_ws2).await["type"],
        "group.member.offline"
    );

    let dissolve_sig = sign_dissolve(&alice_key, &gid2_bytes, &alice_doc);
    send_json(
        &mut alice_ws2,
        json!({
            "v": 3,
            "type": "group.delete",
            "request_id": "del-g2",
            "group_id": gid2,
            "dissolution_signature": dissolve_sig,
        }),
    )
    .await;
    assert_eq!(read_frame(&mut alice_ws2).await["type"], "group.deleted");

    let _ = alice_ws2.close(None).await;
    let _ = bob_ws4.close(None).await;
    let _ = carol_ws2.close(None).await;
    server2.stop().await;
    let server3 = TestServer::start(Some(db.path.clone())).await;

    let (mut dave_ws4, _, _, _) =
        connect_auth_with_features(server3.address, "dave", 34, features, vec![]).await;
    let dave_dis_frames = read_until_queue_drained(&mut dave_ws4).await;
    assert_eq!(dave_dis_frames[0]["type"], "group.dissolved");
    assert_eq!(dave_dis_frames[0]["group_id"], gid2);
    assert_eq!(dave_dis_frames[1]["type"], "queue.drained");

    send_json(
        &mut dave_ws4,
        group_join_frame(
            "jd-rejoin",
            &gid2,
            "Sciogli",
            &alice_doc,
            1,
            &d2_sig,
            vec![],
        ),
    )
    .await;
    assert_eq!(read_frame(&mut dave_ws4).await["code"], "group_dissolved");

    let _ = dave_ws4.close(None).await;
    server3.stop().await;
}

#[tokio::test]
async fn limiti_coda_200_messaggi_riserva_64_controllo_isolamento_gruppo_ttl_7_giorni_e_metriche() {
    // Given: file-backed server with Alice (sender), Bob (offline full), Carol (offline healthy)
    let db = TempDb::new("caps_ttl_metrics");
    let mut server = TestServer::start(Some(db.path.clone())).await;
    let features = Some(vec!["reconnect_receipt", "groups", "offline_delivery"]);

    let (mut alice_ws, alice_key, alice_doc, _) =
        connect_auth_with_features(server.address, "alice", 41, features.clone(), vec![]).await;
    let _ = read_until_queue_drained(&mut alice_ws).await;
    let (mut bob_ws, _bob_key, bob_doc, _) =
        connect_auth_with_features(server.address, "bob", 42, features.clone(), vec![]).await;
    let _ = read_until_queue_drained(&mut bob_ws).await;
    let (mut carol_ws, _carol_key, carol_doc, _) =
        connect_auth_with_features(server.address, "carol", 43, features.clone(), vec![]).await;
    let _ = read_until_queue_drained(&mut carol_ws).await;

    let alice_id = format_tacitus_id(alice_doc.id());
    let bob_id = format_tacitus_id(bob_doc.id());
    let bob_tid = TacitusId::from_bytes(*bob_doc.id());
    let carol_tid = TacitusId::from_bytes(*carol_doc.id());

    // Match Alice & Bob 1-to-1
    send_json(
        &mut alice_ws,
        json!({ "v": 3, "type": "contact.add", "request_id": "a1", "tacitus_id": bob_id }),
    )
    .await;
    assert_eq!(read_frame(&mut alice_ws).await["type"], "contact.pending");
    send_json(
        &mut bob_ws,
        json!({ "v": 3, "type": "contact.add", "request_id": "b1", "tacitus_id": alice_id }),
    )
    .await;
    assert_eq!(read_frame(&mut alice_ws).await["type"], "contact.matched");
    assert_eq!(read_frame(&mut bob_ws).await["type"], "contact.matched");

    // Create group {Alice, Bob, Carol}
    let gid_bytes = [0x91_u8; 16];
    let gid = format_group_id(&gid_bytes);
    let gname = "Limite Coda";
    for (ws, req, doc) in [
        (&mut alice_ws, "ja", &alice_doc),
        (&mut bob_ws, "jb", &bob_doc),
        (&mut carol_ws, "jc", &carol_doc),
    ] {
        let sig = sign_member(&alice_key, &gid_bytes, &alice_doc, doc, 1, gname);
        send_json(
            ws,
            group_join_frame(req, &gid, gname, &alice_doc, 1, &sig, vec![]),
        )
        .await;
        assert_eq!(read_frame(ws).await["type"], "group.state");
    }
    let _ = read_frame(&mut alice_ws).await;
    let _ = read_frame(&mut alice_ws).await;
    let _ = read_frame(&mut bob_ws).await;

    // Bob and Carol go offline
    let _ = bob_ws.close(None).await;
    let _ = carol_ws.close(None).await;
    assert_eq!(read_frame(&mut alice_ws).await["type"], "presence.changed");
    assert_eq!(
        read_frame(&mut alice_ws).await["type"],
        "group.member.offline"
    );
    assert_eq!(
        read_frame(&mut alice_ws).await["type"],
        "group.member.offline"
    );
    let _ = server.drain_push_notifications();

    // When 1: Alice fills Bob's 200-message queue via 1-to-1 message.send
    for i in 0..MAX_OFFLINE_MESSAGES_PER_RECIPIENT {
        send_json(
            &mut alice_ws,
            json!({
                "v": 3,
                "type": "message.send",
                "request_id": format!("m-{i}"),
                "to_id": bob_id,
                "body": format!("cipher-{i}"),
            }),
        )
        .await;
        let sent = read_frame(&mut alice_ws).await;
        assert_eq!(sent["type"], "message.sent");
        assert_eq!(sent["queued"], true);
    }
    let _ = server.drain_push_notifications();

    // 201st 1-to-1 message to Bob returns error { code: "offline_queue_full" } and NO push
    send_json(
        &mut alice_ws,
        json!({
            "v": 3,
            "type": "message.send",
            "request_id": "m-overflow",
            "to_id": bob_id,
            "body": "overflow",
        }),
    )
    .await;
    let err_full = read_frame(&mut alice_ws).await;
    assert_eq!(err_full["type"], "error");
    assert_eq!(err_full["request_id"], "m-overflow");
    assert_eq!(err_full["code"], "offline_queue_full");
    assert!(server.drain_push_notifications().is_empty());

    // When 2: In group {Alice, Bob(full), Carol(empty)}, Bob being full MUST NOT block Carol!
    send_json(
        &mut alice_ws,
        json!({
            "v": 3,
            "type": "group.message.send",
            "request_id": "gm-partial",
            "group_id": gid,
            "body": "reaches-carol",
        }),
    )
    .await;
    let gm_partial = read_frame(&mut alice_ws).await;
    assert_eq!(gm_partial["type"], "group.message.sent");
    assert_eq!(gm_partial["queued_count"], 1);
    assert_eq!(server.drain_push_notifications(), vec![carol_tid.clone()]);

    // When 3: Bob's 64-slot control reserve is SEPARATE from his 200 text-message cap!
    for i in 0..MAX_OFFLINE_CONTROL_PER_RECIPIENT {
        send_json(
            &mut alice_ws,
            json!({
                "v": 3,
                "type": "group.pairwise.send",
                "request_id": format!("ctrl-{i}"),
                "group_id": gid,
                "to_id": bob_id,
                "kind": "sender_key",
                "body": format!("sk-{i}"),
            }),
        )
        .await;
        assert_eq!(
            read_frame(&mut alice_ws).await["type"],
            "group.pairwise.sent"
        );
    }
    // 65th control frame hits control reserve cap
    send_json(
        &mut alice_ws,
        json!({
            "v": 3,
            "type": "group.pairwise.send",
            "request_id": "ctrl-overflow",
            "group_id": gid,
            "to_id": bob_id,
            "kind": "handshake",
            "body": "sk-overflow",
        }),
    )
    .await;
    let ctrl_err = read_frame(&mut alice_ws).await;
    assert_eq!(ctrl_err["type"], "error");
    assert_eq!(ctrl_err["code"], "offline_queue_full");

    // Verify Prometheus metrics reflect depth=265, enqueued=265, rejected_full=3, error offline_queue_full=2
    server.metriche.registra_web_push(EsitoWebPush::Sent);
    server.metriche.registra_web_push(EsitoWebPush::Gone);
    server.metriche.registra_web_push(EsitoWebPush::Failed);
    server.metriche.registra_web_push(EsitoWebPush::Coalesced);

    let body = server.metrics_body().await;
    assert_eq!(
        metric_value(&body, "tacitus_offline_queue_depth"),
        Some(265.0)
    );
    assert_eq!(
        metric_value(&body, r#"tacitus_offline_queue_total{result="enqueued"}"#),
        Some(265.0)
    );
    assert_eq!(
        metric_value(
            &body,
            r#"tacitus_offline_queue_total{result="rejected_full"}"#
        ),
        Some(3.0)
    );
    assert_eq!(
        metric_value(
            &body,
            r#"tacitus_relay_errors_total{code="offline_queue_full"}"#
        ),
        Some(2.0)
    );
    assert_eq!(
        metric_value(&body, r#"tacitus_web_push_total{result="sent"}"#),
        Some(1.0)
    );
    assert_eq!(
        metric_value(&body, r#"tacitus_web_push_total{result="gone"}"#),
        Some(1.0)
    );
    assert_eq!(
        metric_value(&body, r#"tacitus_web_push_total{result="failed"}"#),
        Some(1.0)
    );
    assert_eq!(
        metric_value(&body, r#"tacitus_web_push_total{result="coalesced"}"#),
        Some(1.0)
    );

    // When 4: 7-day TTL sweeper purges expired rows and updates metrics
    let future_now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_secs() as i64
        + OFFLINE_QUEUE_TTL_SECS
        + 1;
    let expired_count = server.relay.pulisci_scadenze_a(future_now).await.unwrap();
    assert_eq!(expired_count, 265);
    let body_after_expire = server.metrics_body().await;
    assert_eq!(
        metric_value(&body_after_expire, "tacitus_offline_queue_depth"),
        Some(0.0)
    );
    assert_eq!(
        metric_value(
            &body_after_expire,
            r#"tacitus_offline_queue_total{result="expired"}"#
        ),
        Some(265.0)
    );

    // Zero PII in /metrics
    for pii in [
        alice_id.as_str(),
        bob_id.as_str(),
        gid.as_str(),
        "alice",
        "bob",
        "carol",
    ] {
        assert!(!body_after_expire.contains(pii));
    }

    // Store-level verification: 48 KiB payload limit & push_subscriptions max 5 + delete
    let store = server.relay.store().clone();
    let too_big = "x".repeat(MAX_OFFLINE_PAYLOAD_BYTES + 1);
    assert_eq!(
        store.enqueue_offline_raw(&bob_tid, QueueKind::Message, &too_big, 1000),
        Err(ErroreStorage::PayloadTooLarge)
    );
    for i in 0..6 {
        let count = store
            .upsert_push_subscription_at(
                &bob_tid,
                &format!("https://push.example/ep-{i}"),
                "p256dh-key",
                "auth-secret",
                1000 + i,
            )
            .unwrap();
        assert_eq!(count, (i as usize + 1).min(5));
    }
    let subs = store.list_push_subscriptions(&bob_tid).unwrap();
    assert_eq!(subs.len(), 5);
    assert!(
        !subs
            .iter()
            .any(|s| s.endpoint == "https://push.example/ep-0")
    );

    let (deleted_own, remaining) = store
        .delete_push_subscription(&bob_tid, "https://push.example/ep-1")
        .unwrap();
    assert!(deleted_own);
    assert_eq!(remaining, 4);

    let (deleted_gone, remaining_after_gone) = store
        .delete_push_subscription_by_endpoint("https://push.example/ep-2")
        .unwrap();
    assert!(deleted_gone);
    assert_eq!(remaining_after_gone, 3);

    // Test delivered metric via Carol & Bob draining
    send_json(
        &mut alice_ws,
        json!({
            "v": 3,
            "type": "group.message.send",
            "request_id": "gm-carol-2",
            "group_id": gid,
            "body": "for-carol-drain",
        }),
    )
    .await;
    let gm_carol_2 = read_frame(&mut alice_ws).await;
    assert_eq!(gm_carol_2["type"], "group.message.sent");
    assert_eq!(gm_carol_2["queued_count"], 2);

    let (mut carol_ws2, _, _, _) =
        connect_auth_with_features(server.address, "carol", 43, features.clone(), vec![]).await;
    let carol_frames = read_until_queue_drained(&mut carol_ws2).await;
    assert_eq!(carol_frames.len(), 2);
    assert_eq!(carol_frames[0]["body"], "for-carol-drain");
    let body_after_carol = server.metrics_body().await;
    assert_eq!(
        metric_value(
            &body_after_carol,
            r#"tacitus_offline_queue_total{result="delivered"}"#
        ),
        Some(1.0)
    );
    assert_eq!(
        metric_value(&body_after_carol, "tacitus_offline_queue_depth"),
        Some(1.0)
    );

    let (mut bob_ws2, _, _, _) =
        connect_auth_with_features(server.address, "bob", 42, features, vec![]).await;
    let bob_frames = read_until_queue_drained(&mut bob_ws2).await;
    assert_eq!(bob_frames.len(), 3); // contact.matched(alice), group.message.received, queue.drained
    assert_eq!(bob_frames[1]["body"], "for-carol-drain");

    let body_after_drain = server.metrics_body().await;
    assert_eq!(
        metric_value(
            &body_after_drain,
            r#"tacitus_offline_queue_total{result="delivered"}"#
        ),
        Some(2.0)
    );
    assert_eq!(
        metric_value(&body_after_drain, "tacitus_offline_queue_depth"),
        Some(0.0)
    );
    let _ = carol_tid;

    let _ = alice_ws.close(None).await;
    let _ = bob_ws2.close(None).await;
    let _ = carol_ws2.close(None).await;
    server.stop().await;
}

#[test]
fn configurazione_database_path_gestisce_default_vuoto_e_percorso() {
    assert_eq!(Configurazione::parse_database_path(None), None);
    assert_eq!(Configurazione::parse_database_path(Some("")), None);
    assert_eq!(Configurazione::parse_database_path(Some("   ")), None);
    assert_eq!(
        Configurazione::parse_database_path(Some(" /var/lib/tacitus/tacitus.db ")),
        Some(PathBuf::from("/var/lib/tacitus/tacitus.db"))
    );
}

#[tokio::test]
async fn gruppo_1_4_0_e_coda_piena_unico_destinatario_e_push_gauge_su_riavvio() {
    // Given: file-backed DB with push subscriptions and 2-member group where Bob is 200-full + LegacyDave lacks offline_delivery
    let db = TempDb::new("group_legacy_and_full_only");
    let server1 = TestServer::start(Some(db.path.clone())).await;
    let features = Some(vec!["reconnect_receipt", "groups", "offline_delivery"]);

    let (mut alice_ws, alice_key, alice_doc, _) =
        connect_auth_with_features(server1.address, "alice", 51, features.clone(), vec![]).await;
    let _ = read_until_queue_drained(&mut alice_ws).await;
    let (mut bob_ws, _bob_key, bob_doc, _) =
        connect_auth_with_features(server1.address, "bob", 52, features.clone(), vec![]).await;
    let _ = read_until_queue_drained(&mut bob_ws).await;
    let (mut legacy_dave_ws, _dave_key, dave_doc, _) = connect_auth_with_features(
        server1.address,
        "dave",
        53,
        Some(vec!["reconnect_receipt", "groups"]),
        vec![],
    )
    .await;

    let bob_tid = TacitusId::from_bytes(*bob_doc.id());
    server1
        .relay
        .store()
        .upsert_push_subscription_at(&bob_tid, "https://push.example/sub1", "p256", "auth", 100)
        .unwrap();

    // Group 1: {Alice, Bob}
    let gid1_bytes = [0xA1_u8; 16];
    let gid1 = format_group_id(&gid1_bytes);
    for (ws, req, doc) in [
        (&mut alice_ws, "ja1", &alice_doc),
        (&mut bob_ws, "jb1", &bob_doc),
    ] {
        let sig = sign_member(&alice_key, &gid1_bytes, &alice_doc, doc, 1, "DueSolo");
        send_json(
            ws,
            group_join_frame(req, &gid1, "DueSolo", &alice_doc, 1, &sig, vec![]),
        )
        .await;
        assert_eq!(read_frame(ws).await["type"], "group.state");
    }
    let _ = read_frame(&mut alice_ws).await;

    // Group 2: {Alice, LegacyDave}
    let gid2_bytes = [0xA2_u8; 16];
    let gid2 = format_group_id(&gid2_bytes);
    for (ws, req, doc) in [
        (&mut alice_ws, "ja2", &alice_doc),
        (&mut legacy_dave_ws, "jd2", &dave_doc),
    ] {
        let sig = sign_member(&alice_key, &gid2_bytes, &alice_doc, doc, 1, "LegacyG");
        send_json(
            ws,
            group_join_frame(req, &gid2, "LegacyG", &alice_doc, 1, &sig, vec![]),
        )
        .await;
        assert_eq!(read_frame(ws).await["type"], "group.state");
    }
    let _ = read_frame(&mut alice_ws).await;

    // Bob & LegacyDave go offline
    let _ = bob_ws.close(None).await;
    let _ = legacy_dave_ws.close(None).await;
    assert_eq!(
        read_frame(&mut alice_ws).await["type"],
        "group.member.offline"
    );
    assert_eq!(
        read_frame(&mut alice_ws).await["type"],
        "group.member.offline"
    );

    // Fill Bob's 200-message queue in DueSolo -> 201st returns offline_queue_full because Bob is sole recipient
    for i in 0..MAX_OFFLINE_MESSAGES_PER_RECIPIENT {
        send_json(
            &mut alice_ws,
            json!({
                "v": 3,
                "type": "group.message.send",
                "request_id": format!("gm-{i}"),
                "group_id": gid1,
                "body": format!("msg-{i}"),
            }),
        )
        .await;
        assert_eq!(
            read_frame(&mut alice_ws).await["type"],
            "group.message.sent"
        );
    }
    send_json(
        &mut alice_ws,
        json!({
            "v": 3,
            "type": "group.message.send",
            "request_id": "gm-full",
            "group_id": gid1,
            "body": "overflow",
        }),
    )
    .await;
    let err = read_frame(&mut alice_ws).await;
    assert_eq!(err["type"], "error");
    assert_eq!(err["code"], "offline_queue_full");

    // In LegacyG, LegacyDave lacks offline_delivery -> pairwise to offline LegacyDave fails with contact_unavailable, and group.message.send queues 0
    send_json(
        &mut alice_ws,
        json!({
            "v": 3,
            "type": "group.pairwise.send",
            "request_id": "pw-leg",
            "group_id": gid2,
            "to_id": format_tacitus_id(dave_doc.id()),
            "kind": "sender_key",
            "body": "sk",
        }),
    )
    .await;
    let pw_err = read_frame(&mut alice_ws).await;
    assert_eq!(pw_err["type"], "error");
    assert_eq!(pw_err["code"], "contact_unavailable");

    send_json(
        &mut alice_ws,
        json!({
            "v": 3,
            "type": "group.message.send",
            "request_id": "gm-leg",
            "group_id": gid2,
            "body": "live-only",
        }),
    )
    .await;
    let gm_leg = read_frame(&mut alice_ws).await;
    assert_eq!(gm_leg["type"], "group.message.sent");
    assert!(gm_leg.get("queued_count").is_none());

    // Restart server -> tacitus_web_push_subscriptions and tacitus_offline_queue_depth gauges hydrate from SQLite
    let _ = alice_ws.close(None).await;
    server1.stop().await;
    let server2 = TestServer::start(Some(db.path.clone())).await;
    let body = server2.metrics_body().await;
    assert_eq!(
        metric_value(&body, "tacitus_web_push_subscriptions"),
        Some(1.0)
    );
    assert_eq!(
        metric_value(&body, "tacitus_offline_queue_depth"),
        Some(200.0)
    );
    server2.stop().await;
}
