use std::{
    net::SocketAddr,
    path::PathBuf,
    sync::{
        Arc,
        atomic::{AtomicBool, AtomicU64, Ordering},
    },
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use futures_util::{SinkExt, StreamExt};
use serde_json::{Value, json};
use tacitus_backend::{
    application::{
        ports::{
            archivio_relay::{
                ArchivioDispositivi, ArchivioGruppi, ArchivioIdentita, ArchivioPush, ArchivioRelay,
                ArchivioRelazioni, CodaOffline, ErroreArchivio, EsitoAccodamentoOffline,
                InvitoGruppoPersistito, MembroGruppoPersistito, MetaIdentita,
                PushSubscriptionRecord, StatoPersistitoRelay, VoceCodaOffline,
            },
            coordinatore_relay::{CoordinatoreRelay, ErroreCoordinatore, RegistrazioneSessione},
        },
        relay::{ComandoRelay, ErroreRelay, EventoSessione, Relay},
    },
    domain::{
        dispositivi::{DeviceId, FirmaAutorizzazione, RevocaDispositivo},
        gruppi::{GroupId, NomeGruppo, RevocaGruppo, TipoPayloadPairwiseGruppo},
        identita::{IdentitaAutenticata, TacitusId},
        relay::{CorpoCifrato, RichiestaId, TipoPayload},
        relazioni::Blocco,
        sessioni::SessionId,
    },
    infrastructure::{
        actors::{
            RelayHandle, avvia_relay_actor_con_persistenza, nuovo_canale_sessione,
            nuovo_canale_sessione_tracciato,
        },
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
    GroupReceiverKey, GroupSenderKey, HybridSigningKey, IdentityDocument, PeerSession,
    authentication_payload, device_revocation_payload, format_group_id, format_tacitus_id,
    generate_device_id, group_dissolve_payload, group_member_payload, group_revoke_payload,
    parse_device_id,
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
                vapid: None,
                ice_stun_urls: vec![],
                turn: None,
                media_token_secret: None,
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

fn identity_for(seed: u8, nickname: &str) -> (HybridSigningKey, IdentityDocument) {
    let key = HybridSigningKey::from_parts([seed; 32], [seed.wrapping_add(100); 32]).unwrap();
    let pk = key.public_key().unwrap();
    let doc = IdentityDocument::new(nickname, pk).unwrap();
    (key, doc)
}

async fn connect_auth_with_features(
    address: SocketAddr,
    nickname: &str,
    seed: u8,
    features: Option<Vec<&str>>,
    blocks: Vec<&str>,
) -> (WsStream, HybridSigningKey, IdentityDocument, Value) {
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
    let sig = key
        .sign(&authentication_payload(&doc, &nonce).unwrap())
        .unwrap();
    let mut respond = json!({
        "v": 5,
        "type": "auth.respond",
        "nickname": nickname,
        "public_key": URL_SAFE_NO_PAD.encode(doc.public_key()),
        "signature": URL_SAFE_NO_PAD.encode(&sig),
    });
    if let Some(features) = features {
        respond["features"] = json!(features);
    }
    send_json(&mut socket, respond).await;
    send_json(
        &mut socket,
        json!({
            "v": 5,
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
    creator_key: &HybridSigningKey,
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
    let sig = creator_key.sign(&payload).unwrap();
    URL_SAFE_NO_PAD.encode(&sig)
}

fn sign_revoke(
    creator_key: &HybridSigningKey,
    group_id: &[u8; 16],
    creator_doc: &IdentityDocument,
    target_doc: &IdentityDocument,
    epoch: u64,
) -> String {
    let payload = group_revoke_payload(group_id, creator_doc.id(), target_doc.id(), epoch).unwrap();
    let sig = creator_key.sign(&payload).unwrap();
    URL_SAFE_NO_PAD.encode(&sig)
}

fn sign_dissolve(
    creator_key: &HybridSigningKey,
    group_id: &[u8; 16],
    creator_doc: &IdentityDocument,
) -> String {
    let payload = group_dissolve_payload(group_id, creator_doc.id()).unwrap();
    let sig = creator_key.sign(&payload).unwrap();
    URL_SAFE_NO_PAD.encode(&sig)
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
        "v": 5,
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
        "v": 5,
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
    initiator_key: &HybridSigningKey,
    initiator_doc: IdentityDocument,
    responder_key: &HybridSigningKey,
    responder_doc: IdentityDocument,
) -> (PeerSession, PeerSession) {
    let mut init = PeerSession::initiator(initiator_doc.clone(), responder_doc.id()).unwrap();
    let offer = init.take_outbound().unwrap();
    let mut resp = PeerSession::responder(responder_doc, initiator_doc.id(), &offer).unwrap();
    let resp_sig = responder_key
        .sign(&resp.signature_payload().unwrap())
        .unwrap();
    resp.complete_signature(&resp_sig).unwrap();
    let response = resp.take_outbound().unwrap();
    init.receive_handshake(&response).unwrap();
    let init_sig = initiator_key
        .sign(&init.signature_payload().unwrap())
        .unwrap();
    init.complete_signature(&init_sig).unwrap();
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
        json!({ "v": 5, "type": "contact.add", "request_id": "a1", "tacitus_id": bob_id }),
    )
    .await;
    assert_eq!(read_frame(&mut alice_ws).await["type"], "contact.pending");
    send_json(
        &mut bob_ws,
        json!({ "v": 5, "type": "contact.add", "request_id": "b1", "tacitus_id": alice_id }),
    )
    .await;
    assert_eq!(read_frame(&mut alice_ws).await["type"], "contact.matched");
    assert_eq!(read_frame(&mut bob_ws).await["type"], "contact.matched");

    // Establish real E2EE Double Ratchet PeerSession and export Bob's state
    let (mut alice_ratchet, bob_ratchet) =
        complete_pairwise_handshake(&alice_key, alice_doc.clone(), &bob_key, bob_doc.clone());
    let bob_state_json = bob_ratchet.export_state_json().unwrap();

    // Bob disconnects while Alice stays connected -> verify Alice only receives presence offline.
    bob_ws.close(None).await.unwrap();
    let presence_off = read_frame(&mut alice_ws).await;
    assert_eq!(presence_off["type"], "presence.changed");
    assert_eq!(presence_off["online"], false);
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
    assert_eq!(init_frames[1]["v"], 5);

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
                "v": 5,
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
        json!({ "v": 5, "type": "queue.drained" })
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
            destinatario_device_id: None,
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
            destinatario_device_id: None,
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
            destinatario_device_id: None,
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
        json!({ "v": 5, "type": "contact.add", "request_id": "a1", "tacitus_id": bob_id }),
    )
    .await;
    assert_eq!(read_frame(&mut alice_ws).await["type"], "contact.pending");
    send_json(
        &mut bob_ws,
        json!({ "v": 5, "type": "contact.add", "request_id": "b1", "tacitus_id": alice_id }),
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
        json!({ "v": 5, "type": "contact.block", "request_id": "blk-1", "tacitus_id": alice_id }),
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
        json!({ "v": 5, "type": "message.send", "request_id": "m-blk", "to_id": bob_id, "body": "blocked" }),
    )
    .await;
    let err1 = read_frame(&mut alice_ws2).await;
    assert_eq!(err1["type"], "error");
    assert_eq!(err1["code"], "contact_unavailable");

    // 2. Alice cannot send offline group pairwise to blocked Bob
    send_json(
        &mut alice_ws2,
        json!({
            "v": 5,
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
            "v": 5,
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
        json!({ "v": 5, "type": "group.invite.respond", "request_id": "bob-acc", "group_id": gid, "accepted": true }),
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
        json!({ "v": 5, "type": "group.invite.respond", "request_id": "carol-dec", "group_id": gid, "accepted": false }),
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
        json!({ "v": 5, "type": "group.invite.respond", "request_id": "dave-acc", "group_id": gid, "accepted": true }),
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
            "v": 5,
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
            "v": 5,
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
            "v": 5,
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
        json!({ "v": 5, "type": "group.leave", "request_id": "dl1", "group_id": gid }),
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
            "v": 5,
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
            "v": 5,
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
        json!({ "v": 5, "type": "contact.add", "request_id": "a1", "tacitus_id": bob_id }),
    )
    .await;
    assert_eq!(read_frame(&mut alice_ws).await["type"], "contact.pending");
    send_json(
        &mut bob_ws,
        json!({ "v": 5, "type": "contact.add", "request_id": "b1", "tacitus_id": alice_id }),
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
                "v": 5,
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
            "v": 5,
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
            "v": 5,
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
                "v": 5,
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
            "v": 5,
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
            "v": 5,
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
                "v": 5,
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
            "v": 5,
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
            "v": 5,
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
            "v": 5,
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

#[tokio::test]
async fn drenaggio_iniziale_oltre_512_frame_e_disconnessione_a_meta_drenaggio_non_perde_messaggi() {
    // Part A: >512 initial frames (320 pre-seeded contacts + 1 matched contact + 200 offline messages + auth.ready + queue.drained)
    let db = TempDb::new("drain_over_512_and_mid_disconnect");
    let features = Some(vec!["reconnect_receipt", "groups", "offline_delivery"]);

    let (_alice_key, alice_doc) = identity_for(71, "alice");
    let (bob_key, bob_doc) = identity_for(72, "bob");
    let alice_tid = TacitusId::from_bytes(*alice_doc.id());
    let bob_tid = TacitusId::from_bytes(*bob_doc.id());
    let alice_id = format_tacitus_id(alice_doc.id());
    let bob_id = format_tacitus_id(bob_doc.id());

    {
        let seed_store = SqliteStore::open(Some(&db.path)).unwrap();
        let now = SqliteStore::now_unix_secs();
        let feat_vec = vec![
            "reconnect_receipt".to_owned(),
            "groups".to_owned(),
            "offline_delivery".to_owned(),
        ];
        seed_store
            .salva_meta_identita_completa(
                &bob_tid,
                "bob",
                "bob",
                bob_doc.public_key(),
                &feat_vec,
                now,
            )
            .unwrap();
        for idx in 0_u16..320 {
            let mut raw = [0_u8; 16];
            raw[0] = 0xFE;
            raw[1] = 0x01;
            raw[14..16].copy_from_slice(&idx.to_be_bytes());
            let peer_tid = TacitusId::from_bytes(raw);
            let peer_nick = format!("peer-{idx}");
            seed_store
                .salva_meta_identita_completa(
                    &peer_tid,
                    &peer_nick,
                    &peer_nick,
                    &[],
                    &feat_vec,
                    now,
                )
                .unwrap();
            seed_store
                .salva_relazione(&bob_tid, &peer_tid, true, now)
                .unwrap();
        }
    }

    let server1 = TestServer::start(Some(db.path.clone())).await;
    let (mut alice_ws, _, _, _) =
        connect_auth_with_features(server1.address, "alice", 71, features.clone(), vec![]).await;
    let _ = read_until_queue_drained(&mut alice_ws).await;
    let (mut bob_ws, _, _, _) =
        connect_auth_with_features(server1.address, "bob", 72, features.clone(), vec![]).await;
    let bob_seed_init = read_until_queue_drained(&mut bob_ws).await;
    assert_eq!(bob_seed_init.len(), 321); // 320 seeded contact.matched + queue.drained

    // Alice & Bob match
    send_json(
        &mut alice_ws,
        json!({ "v": 5, "type": "contact.add", "request_id": "m-a", "tacitus_id": bob_id }),
    )
    .await;
    assert_eq!(read_frame(&mut alice_ws).await["type"], "contact.pending");
    send_json(
        &mut bob_ws,
        json!({ "v": 5, "type": "contact.add", "request_id": "m-b", "tacitus_id": alice_id }),
    )
    .await;
    assert_eq!(read_frame(&mut alice_ws).await["type"], "contact.matched");
    assert_eq!(read_frame(&mut bob_ws).await["type"], "contact.matched");

    // Bob goes offline; Alice queues 200 messages + 20 control? Wait: 321 contacts + 200 messages + queue.drained = 522 > 512!
    bob_ws.close(None).await.unwrap();
    assert_eq!(read_frame(&mut alice_ws).await["type"], "presence.changed");

    for idx in 0..MAX_OFFLINE_MESSAGES_PER_RECIPIENT {
        send_json(
            &mut alice_ws,
            json!({
                "v": 5,
                "type": "message.send",
                "request_id": format!("bulk-{idx}"),
                "to_id": bob_id,
                "body": format!("bulk-body-{idx:03}"),
            }),
        )
        .await;
        assert_eq!(read_frame(&mut alice_ws).await["type"], "message.sent");
    }

    // Bob reconnects -> >512 initial frames (auth.ready + 321 contact.matched + 200 message.received + queue.drained = 523 frames!) drain without MailboxPiena
    let (mut bob_ws2, _, _, _) =
        connect_auth_with_features(server1.address, "bob", 72, features.clone(), vec![]).await;
    assert_eq!(read_frame(&mut alice_ws).await["type"], "presence.changed");
    let bob_bulk_frames = read_until_queue_drained(&mut bob_ws2).await;
    let matched_count = bob_bulk_frames
        .iter()
        .filter(|f| f["type"] == "contact.matched")
        .count();
    let msg_frames: Vec<&Value> = bob_bulk_frames
        .iter()
        .filter(|f| f["type"] == "message.received")
        .collect();
    assert_eq!(matched_count, 321);
    assert_eq!(msg_frames.len(), 200);
    for (idx, frame) in msg_frames.iter().enumerate() {
        assert_eq!(frame["body"], format!("bulk-body-{idx:03}"));
    }
    assert_eq!(bob_bulk_frames.last().unwrap()["type"], "queue.drained");
    assert_eq!(server1.relay.store().count_offline_queue().unwrap(), 0);
    let metrics_over_512 = server1.metrics_body().await;
    assert_eq!(
        metric_value(&metrics_over_512, "tacitus_mailbox_dropped_total"),
        Some(0.0)
    );
    assert_eq!(
        metric_value(
            &metrics_over_512,
            r#"tacitus_offline_queue_total{result="delivered"}"#
        ),
        Some(200.0)
    );

    // Part B (1): Mid-drain WebSocket disconnect with large frames preserves undelivered SQLite rows & drains remaining on reconnect
    bob_ws2.close(None).await.unwrap();
    assert_eq!(read_frame(&mut alice_ws).await["type"], "presence.changed");

    let large_filler = "X".repeat(44_000);
    for idx in 0..180 {
        send_json(
            &mut alice_ws,
            json!({
                "v": 5,
                "type": "message.send",
                "request_id": format!("mid-{idx}"),
                "to_id": bob_id,
                "body": format!("mid-{idx:03}:{large_filler}"),
            }),
        )
        .await;
        assert_eq!(read_frame(&mut alice_ws).await["type"], "message.sent");
    }
    assert_eq!(server1.relay.store().count_offline_queue().unwrap(), 180);

    // Bob opens WebSocket, reads auth.ready + contact.matcheds, and drops the socket before finishing the drain
    let mut req = format!("ws://{}/ws", server1.address)
        .into_client_request()
        .unwrap();
    req.headers_mut()
        .insert("origin", HeaderValue::from_static("http://localhost"));
    let (mut raw_bob, _) = connect_async(req).await.unwrap();
    let ch = read_frame(&mut raw_bob).await;
    let nonce = URL_SAFE_NO_PAD
        .decode(ch["nonce"].as_str().unwrap())
        .unwrap();
    let sig = bob_key
        .sign(&authentication_payload(&bob_doc, &nonce).unwrap())
        .unwrap();
    send_json(
        &mut raw_bob,
        json!({
            "v": 5,
            "type": "auth.respond",
            "nickname": "bob",
            "public_key": URL_SAFE_NO_PAD.encode(bob_doc.public_key()),
            "signature": URL_SAFE_NO_PAD.encode(&sig),
            "features": ["reconnect_receipt", "groups", "offline_delivery"],
        }),
    )
    .await;
    send_json(
        &mut raw_bob,
        json!({ "v": 5, "type": "contact.blocks.sync", "tacitus_ids": [] }),
    )
    .await;
    assert_eq!(read_frame(&mut raw_bob).await["type"], "auth.ready");
    let mut seen_msgs = 0_usize;
    while seen_msgs < 2 {
        let frame = read_frame(&mut raw_bob).await;
        if frame["type"] == "message.received" {
            seen_msgs += 1;
        }
    }
    // Drop TCP socket immediately mid-drain so remaining socket writes fail
    drop(raw_bob);

    // Alice observes presence.changed online=true then online=false once server finishes invia_iniziali + Disconnetti
    let p_on = read_frame(&mut alice_ws).await;
    assert_eq!(p_on["type"], "presence.changed");
    assert_eq!(p_on["online"], true);
    let p_off = read_frame(&mut alice_ws).await;
    assert_eq!(p_off["type"], "presence.changed");
    assert_eq!(p_off["online"], false);

    let remaining_after_drop = server1.relay.store().count_offline_queue().unwrap();
    assert!(
        remaining_after_drop > 0 && remaining_after_drop < 180,
        "expected partial SQLite persistence after mid-drain disconnect, got {remaining_after_drop}"
    );
    let body_mid = server1.metrics_body().await;
    assert_eq!(
        metric_value(&body_mid, "tacitus_offline_queue_depth"),
        Some(remaining_after_drop as f64)
    );

    // Bob reconnects and drains ALL remaining rows in strict FIFO order without loss
    let (mut bob_ws3, _, _, _) =
        connect_auth_with_features(server1.address, "bob", 72, features.clone(), vec![]).await;
    let p_on2 = read_frame(&mut alice_ws).await;
    assert_eq!(p_on2["type"], "presence.changed");
    assert_eq!(p_on2["online"], true);
    let recovered = read_until_queue_drained(&mut bob_ws3).await;
    let recovered_msgs: Vec<&str> = recovered
        .iter()
        .filter(|f| f["type"] == "message.received")
        .map(|f| f["body"].as_str().unwrap())
        .collect();
    assert_eq!(recovered_msgs.len(), remaining_after_drop);
    let start_idx = 180 - remaining_after_drop;
    for (offset, body) in recovered_msgs.iter().enumerate() {
        let expected_prefix = format!("mid-{:03}:", start_idx + offset);
        assert!(
            body.starts_with(&expected_prefix),
            "expected FIFO suffix starting at {expected_prefix}, got {}",
            &body[..12]
        );
    }
    assert_eq!(server1.relay.store().count_offline_queue().unwrap(), 0);

    // Part B (2): Live group.join active-session queue does NOT trigger Web Push AND uses write-before-delete
    let _ = bob_ws3.close(None).await;
    let _ = alice_ws.close(None).await;
    server1.stop().await;

    let mut server_live_group = TestServer::start(None).await;
    let (mut a_ws, a_key, a_doc, _) = connect_auth_with_features(
        server_live_group.address,
        "alice",
        74,
        features.clone(),
        vec![],
    )
    .await;
    let _ = read_until_queue_drained(&mut a_ws).await;
    // Bob is online (active WebSocket), receives a group invite/message BEFORE sending group.join
    let (mut b_ws, _, b_doc, _) = connect_auth_with_features(
        server_live_group.address,
        "bob",
        75,
        features.clone(),
        vec![],
    )
    .await;
    let _ = read_until_queue_drained(&mut b_ws).await;

    let gid_bytes = [0x88_u8; 16];
    let gid = format_group_id(&gid_bytes);
    let gname = "LiveGroupNoPush";
    let a_sig = sign_member(&a_key, &gid_bytes, &a_doc, &a_doc, 1, gname);
    let b_sig = sign_member(&a_key, &gid_bytes, &a_doc, &b_doc, 1, gname);
    send_json(
        &mut a_ws,
        group_join_frame("ja", &gid, gname, &a_doc, 1, &a_sig, vec![]),
    )
    .await;
    assert_eq!(read_frame(&mut a_ws).await["type"], "group.state");
    send_json(
        &mut a_ws,
        group_invite_frame("ia", &gid, gname, &a_doc, &b_doc, 1, &b_sig),
    )
    .await;
    assert_eq!(read_frame(&mut a_ws).await["type"], "group.invite.sent");
    assert_eq!(read_frame(&mut b_ws).await["type"], "group.invite.received");
    send_json(
        &mut b_ws,
        json!({ "v": 5, "type": "group.invite.respond", "request_id": "acc", "group_id": gid, "accepted": true }),
    )
    .await;
    assert_eq!(read_frame(&mut b_ws).await["type"], "group.state");
    assert_eq!(read_frame(&mut a_ws).await["type"], "group.invite.accepted");
    assert_eq!(read_frame(&mut a_ws).await["type"], "group.member.online");

    // Simulate Bob reconnecting (active WS session, has NOT called group.join yet!)
    b_ws.close(None).await.unwrap();
    assert_eq!(read_frame(&mut a_ws).await["type"], "group.member.offline");
    let (mut b_ws2, _, _, _) =
        connect_auth_with_features(server_live_group.address, "bob", 75, features, vec![]).await;
    let _ = read_until_queue_drained(&mut b_ws2).await;
    let _ = server_live_group.drain_push_notifications();

    // Alice sends a group message while Bob is online on WS but before Bob calls group.join
    send_json(
        &mut a_ws,
        json!({
            "v": 5,
            "type": "group.message.send",
            "request_id": "gm-active-no-push",
            "group_id": gid,
            "body": "waiting-for-group-join",
        }),
    )
    .await;
    let gm_ack = read_frame(&mut a_ws).await;
    assert_eq!(gm_ack["type"], "group.message.sent");
    assert_eq!(gm_ack["queued_count"], 1);
    // Active session waiting on group.join must NOT trigger Web Push
    assert!(server_live_group.drain_push_notifications().is_empty());
    assert_eq!(
        server_live_group
            .relay
            .store()
            .count_offline_queue()
            .unwrap(),
        1
    );

    // Bob calls group.join -> receives group.state + group.message.received, and SQLite clears after write
    send_json(
        &mut b_ws2,
        group_join_frame("jb", &gid, gname, &a_doc, 1, &b_sig, vec![]),
    )
    .await;
    assert_eq!(read_frame(&mut b_ws2).await["type"], "group.state");
    let drained_gm = read_frame(&mut b_ws2).await;
    assert_eq!(drained_gm["type"], "group.message.received");
    assert_eq!(drained_gm["body"], "waiting-for-group-join");
    tokio::time::sleep(Duration::from_millis(50)).await;
    assert_eq!(
        server_live_group
            .relay
            .store()
            .count_offline_queue()
            .unwrap(),
        0
    );

    // Direct store-level check: `registra_con_drenaggio` deletes 0 SQLite rows until `conferma_consegne_coda`
    let _ = a_ws.close(None).await;
    let _ = b_ws2.close(None).await;
    server_live_group.stop().await;

    let store_direct = SqliteStore::open(None).unwrap();
    let now = SqliteStore::now_unix_secs();
    for i in 0..5 {
        store_direct
            .enqueue_offline_raw(
                &alice_tid,
                QueueKind::Message,
                &json!({
                    "type": "message.received",
                    "v": 5,
                    "from_id": bob_id,
                    "body": format!("keep-{i}"),
                })
                .to_string(),
                now,
            )
            .unwrap();
    }
    let (relay_direct, actor_direct) =
        avvia_relay_actor_con_persistenza(32, Metriche::new(), store_direct.clone(), None);
    let sid = SessionId::new("direct-drain-check").unwrap();
    let (dest, _rx) = nuovo_canale_sessione_tracciato(sid.clone(), 16);
    let alice_auth = IdentitaAutenticata::new(
        alice_tid,
        alice_doc.nickname().to_owned(),
        alice_doc.public_key().to_vec(),
    )
    .unwrap();
    let iniziali = relay_direct
        .registra_con_drenaggio(RegistrazioneSessione {
            identita: alice_auth,
            sessione: sid.clone(),
            blocchi: vec![],
            features: vec!["offline_delivery".to_owned()],
            destinatario: dest,
        })
        .await
        .unwrap();
    let qids: Vec<i64> = iniziali.iter().filter_map(|v| v.queue_id).collect();
    assert_eq!(qids.len(), 5);
    assert_eq!(store_direct.count_offline_queue().unwrap(), 5);
    let deleted = relay_direct
        .conferma_consegne_coda(qids[..2].to_vec())
        .await;
    assert_eq!(deleted, 2);
    assert_eq!(store_direct.count_offline_queue().unwrap(), 3);
    relay_direct.arresta().await.unwrap();
    actor_direct.await.unwrap();
}

#[tokio::test]
async fn downgrade_da_2_0_a_1_4_0_con_peer_offline_rimuove_relazione_zombie() {
    // Given: 2.0.0 Alice and 2.0.0 Bob matched on persistent SQLite; both go offline and server restarts
    let db = TempDb::new("downgrade_zombie");
    let modern = Some(vec!["reconnect_receipt", "groups", "offline_delivery"]);
    let legacy = Some(vec!["reconnect_receipt", "groups"]);

    let server1 = TestServer::start(Some(db.path.clone())).await;
    let (mut alice_ws, _, alice_doc, _) =
        connect_auth_with_features(server1.address, "alice", 81, modern.clone(), vec![]).await;
    let _ = read_until_queue_drained(&mut alice_ws).await;
    let (mut bob_ws, _, bob_doc, _) =
        connect_auth_with_features(server1.address, "bob", 82, modern.clone(), vec![]).await;
    let _ = read_until_queue_drained(&mut bob_ws).await;
    let alice_id = format_tacitus_id(alice_doc.id());
    let bob_id = format_tacitus_id(bob_doc.id());

    send_json(
        &mut alice_ws,
        json!({ "v": 5, "type": "contact.add", "request_id": "a1", "tacitus_id": bob_id }),
    )
    .await;
    assert_eq!(read_frame(&mut alice_ws).await["type"], "contact.pending");
    send_json(
        &mut bob_ws,
        json!({ "v": 5, "type": "contact.add", "request_id": "b1", "tacitus_id": alice_id }),
    )
    .await;
    assert_eq!(read_frame(&mut alice_ws).await["type"], "contact.matched");
    assert_eq!(read_frame(&mut bob_ws).await["type"], "contact.matched");

    let _ = alice_ws.close(None).await;
    let _ = bob_ws.close(None).await;
    server1.stop().await;

    // When: server restarts and Alice downgrades to 1.4.0 while Bob is offline
    let server2 = TestServer::start(Some(db.path.clone())).await;
    let (mut alice_legacy_ws, _, _, _) =
        connect_auth_with_features(server2.address, "alice", 81, legacy, vec![]).await;
    assert_no_frame(&mut alice_legacy_ws).await;

    // Alice tries contact.add toward Bob -> must accept cleanly as contact.pending (no stale zombie rejection)
    send_json(
        &mut alice_legacy_ws,
        json!({ "v": 5, "type": "contact.add", "request_id": "a2", "tacitus_id": bob_id }),
    )
    .await;
    let pending = read_frame(&mut alice_legacy_ws).await;
    assert_eq!(pending["type"], "contact.pending");
    assert_eq!(pending["tacitus_id"], bob_id);

    // Then: when Bob reconnects, Bob does NOT receive a spurious contact.matched until reciprocating contact.add
    let (mut bob_ws2, _, _, _) =
        connect_auth_with_features(server2.address, "bob", 82, modern, vec![]).await;
    let bob_init = read_until_queue_drained(&mut bob_ws2).await;
    assert_eq!(bob_init.len(), 1);
    assert_eq!(bob_init[0]["type"], "queue.drained");

    send_json(
        &mut bob_ws2,
        json!({ "v": 5, "type": "contact.add", "request_id": "b2", "tacitus_id": alice_id }),
    )
    .await;
    assert_eq!(
        read_frame(&mut alice_legacy_ws).await["type"],
        "contact.matched"
    );
    assert_eq!(read_frame(&mut bob_ws2).await["type"], "contact.matched");

    let _ = alice_legacy_ws.close(None).await;
    let _ = bob_ws2.close(None).await;
    server2.stop().await;
}

#[tokio::test]
async fn payload_48_kib_esatto_accodato_offline_via_websocket_e_consegnato() {
    // Given: 2.0.0 Alice & Bob matched + in a group; Bob is offline
    let db = TempDb::new("exact_48kib_payload");
    let features = Some(vec!["reconnect_receipt", "groups", "offline_delivery"]);
    let server = TestServer::start(Some(db.path.clone())).await;

    let (mut alice_ws, alice_key, alice_doc, _) =
        connect_auth_with_features(server.address, "alice", 91, features.clone(), vec![]).await;
    let _ = read_until_queue_drained(&mut alice_ws).await;
    let (mut bob_ws, _, bob_doc, _) =
        connect_auth_with_features(server.address, "bob", 92, features.clone(), vec![]).await;
    let _ = read_until_queue_drained(&mut bob_ws).await;
    let alice_id = format_tacitus_id(alice_doc.id());
    let bob_id = format_tacitus_id(bob_doc.id());

    send_json(
        &mut alice_ws,
        json!({ "v": 5, "type": "contact.add", "request_id": "a1", "tacitus_id": bob_id }),
    )
    .await;
    assert_eq!(read_frame(&mut alice_ws).await["type"], "contact.pending");
    send_json(
        &mut bob_ws,
        json!({ "v": 5, "type": "contact.add", "request_id": "b1", "tacitus_id": alice_id }),
    )
    .await;
    assert_eq!(read_frame(&mut alice_ws).await["type"], "contact.matched");
    assert_eq!(read_frame(&mut bob_ws).await["type"], "contact.matched");

    let gid_bytes = [0xC4_u8; 16];
    let gid = format_group_id(&gid_bytes);
    let gname = "BigPayload";
    for (ws, req, doc) in [
        (&mut alice_ws, "ja", &alice_doc),
        (&mut bob_ws, "jb", &bob_doc),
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

    bob_ws.close(None).await.unwrap();
    assert_eq!(read_frame(&mut alice_ws).await["type"], "presence.changed");
    assert_eq!(
        read_frame(&mut alice_ws).await["type"],
        "group.member.offline"
    );

    // Exact 64 * 1024 byte ciphertext bodies (including JSON quote escaping overhead)
    let mut quoted_48k = "\"".repeat(512);
    quoted_48k.push_str(&"a".repeat(64 * 1024 - 512));
    assert_eq!(quoted_48k.len(), 64 * 1024);
    let solid_48k = "b".repeat(64 * 1024);

    send_json(
        &mut alice_ws,
        json!({
            "v": 5,
            "type": "message.send",
            "request_id": "m-48k",
            "to_id": bob_id,
            "body": quoted_48k,
        }),
    )
    .await;
    let dm_sent = read_frame(&mut alice_ws).await;
    assert_eq!(dm_sent["type"], "message.sent");
    assert_eq!(dm_sent["queued"], true);

    send_json(
        &mut alice_ws,
        json!({
            "v": 5,
            "type": "group.message.send",
            "request_id": "gm-48k",
            "group_id": gid,
            "body": solid_48k,
        }),
    )
    .await;
    let gm_sent = read_frame(&mut alice_ws).await;
    assert_eq!(gm_sent["type"], "group.message.sent");
    assert_eq!(gm_sent["queued_count"], 1);

    // 64 * 1024 + 1 fails cleanly with payload_too_large
    let over_48k = "c".repeat(64 * 1024 + 1);
    send_json(
        &mut alice_ws,
        json!({
            "v": 5,
            "type": "message.send",
            "request_id": "m-over",
            "to_id": bob_id,
            "body": over_48k,
        }),
    )
    .await;
    let err_over = read_frame(&mut alice_ws).await;
    assert_eq!(err_over["type"], "error");
    assert_eq!(err_over["code"], "payload_too_large");

    // Bob reconnects and drains both 48 KiB offline messages cleanly
    let (mut bob_ws2, _, _, _) =
        connect_auth_with_features(server.address, "bob", 92, features, vec![]).await;
    let drained = read_until_queue_drained(&mut bob_ws2).await;
    assert_eq!(drained.len(), 4);
    assert_eq!(drained[0]["type"], "contact.matched");
    assert_eq!(drained[1]["type"], "message.received");
    assert_eq!(drained[1]["body"], quoted_48k);
    assert_eq!(drained[2]["type"], "group.message.received");
    assert_eq!(drained[2]["body"], solid_48k);
    assert_eq!(drained[3]["type"], "queue.drained");

    let _ = alice_ws.close(None).await;
    let _ = bob_ws2.close(None).await;
    server.stop().await;
}

#[derive(Clone, Default)]
struct FailingArchivio {
    fail_writes: Arc<AtomicBool>,
    fail_queue: Arc<AtomicBool>,
    coda_piena_con_scaduti: Option<usize>,
}

impl ArchivioIdentita for FailingArchivio {
    fn salva_meta_identita_completa(
        &self,
        _tacitus_id: &TacitusId,
        _nickname: &str,
        _identity_nickname: &str,
        _public_key: &[u8],
        _features: &[String],
        _ora: i64,
    ) -> Result<(), ErroreArchivio> {
        Ok(())
    }

    fn aggiorna_nickname_identita(
        &self,
        _tacitus_id: &TacitusId,
        _nickname: &str,
        _updated_at: u64,
        _ora: i64,
    ) -> Result<(), ErroreArchivio> {
        Ok(())
    }

    fn leggi_meta_identita(
        &self,
        _tacitus_id: &TacitusId,
    ) -> Result<Option<MetaIdentita>, ErroreArchivio> {
        Ok(Some(MetaIdentita {
            tacitus_id: TacitusId::from_bytes([1; 16]),
            nickname: "peer".to_owned(),
            identity_nickname: "peer".to_owned(),
            nickname_updated_at: 0,
            public_key: None,
            features: vec!["offline_delivery".to_owned()],
        }))
    }
}

impl ArchivioRelazioni for FailingArchivio {
    fn unisci_blocchi_attivi(
        &self,
        _da: &TacitusId,
        _blocchi: &[Blocco],
        _ora: i64,
    ) -> Result<(), ErroreArchivio> {
        Ok(())
    }

    fn aggiungi_blocco(&self, _blocco: &Blocco) -> Result<(), ErroreArchivio> {
        if self.fail_writes.load(Ordering::Relaxed) {
            Err(ErroreArchivio::new(
                "aggiungi_blocco",
                "injected write failure",
            ))
        } else {
            Ok(())
        }
    }

    fn rimuovi_blocco_con_tombstone(
        &self,
        _blocco: &Blocco,
        _ora: i64,
    ) -> Result<(), ErroreArchivio> {
        Ok(())
    }

    fn salva_relazione(
        &self,
        _prima: &TacitusId,
        _seconda: &TacitusId,
        _offline_capable: bool,
        _ora: i64,
    ) -> Result<(), ErroreArchivio> {
        if self.fail_writes.load(Ordering::Relaxed) {
            Err(ErroreArchivio::new(
                "salva_relazione",
                "injected write failure",
            ))
        } else {
            Ok(())
        }
    }

    fn declassa_relazioni_offline(
        &self,
        _identita: &TacitusId,
        _ora: i64,
    ) -> Result<(), ErroreArchivio> {
        Ok(())
    }

    fn rimuovi_relazione(
        &self,
        _prima: &TacitusId,
        _seconda: &TacitusId,
    ) -> Result<(), ErroreArchivio> {
        Ok(())
    }

    fn salva_richiesta_contatto(
        &self,
        _mittente: &TacitusId,
        _destinatario: &TacitusId,
        _mittente_nickname: &str,
        _ora: i64,
    ) -> Result<(), ErroreArchivio> {
        Ok(())
    }

    fn rimuovi_richiesta_contatto(
        &self,
        _mittente: &TacitusId,
        _destinatario: &TacitusId,
    ) -> Result<(), ErroreArchivio> {
        Ok(())
    }

    fn rimuovi_richieste_contatto_per_coppia(
        &self,
        _prima: &TacitusId,
        _seconda: &TacitusId,
    ) -> Result<(), ErroreArchivio> {
        Ok(())
    }
}

impl ArchivioDispositivi for FailingArchivio {
    fn salva_passkey(
        &self,
        _tacitus_id: &TacitusId,
        _passkey: &tacitus_backend::domain::dispositivi::PasskeyIdentita,
        _ora: i64,
    ) -> Result<(), ErroreArchivio> {
        Ok(())
    }

    fn salva_dispositivo_collegato(
        &self,
        _tacitus_id: &TacitusId,
        _certificato: &tacitus_backend::domain::dispositivi::CertificatoDispositivo,
        _ora: i64,
    ) -> Result<(), ErroreArchivio> {
        Ok(())
    }

    fn salva_dispositivo_con_pairing_bundle(
        &self,
        _tacitus_id: &TacitusId,
        _certificato: &tacitus_backend::domain::dispositivi::CertificatoDispositivo,
        _pairing_key_bundle: Option<(&str, i64)>,
        _ora: i64,
    ) -> Result<(), ErroreArchivio> {
        if self.fail_writes.load(Ordering::Relaxed) {
            Err(ErroreArchivio::new(
                "salva_dispositivo_con_pairing_bundle",
                "injected write failure",
            ))
        } else {
            Ok(())
        }
    }

    fn aggiorna_chiave_pubblica_dispositivo(
        &self,
        _tacitus_id: &TacitusId,
        _device_id: &DeviceId,
        _device_public_key: &[u8],
        _ora: i64,
    ) -> Result<(), ErroreArchivio> {
        Ok(())
    }

    fn salva_revoca_dispositivo(
        &self,
        _tacitus_id: &TacitusId,
        _revoca: &RevocaDispositivo,
        _ora: i64,
    ) -> Result<(), ErroreArchivio> {
        Ok(())
    }

    fn salva_pairing_key_bundle(
        &self,
        _tacitus_id: &TacitusId,
        _device_id: &DeviceId,
        _key_bundle: &str,
        _expires_at: i64,
    ) -> Result<(), ErroreArchivio> {
        Ok(())
    }

    fn consuma_pairing_key_bundle(
        &self,
        _tacitus_id: &TacitusId,
        _device_id: &DeviceId,
        _ora: i64,
    ) -> Result<Option<String>, ErroreArchivio> {
        Ok(None)
    }

    fn leggi_pairing_key_bundle(
        &self,
        _tacitus_id: &TacitusId,
        _device_id: &DeviceId,
        _ora: i64,
    ) -> Result<Option<String>, ErroreArchivio> {
        Ok(None)
    }

    fn elimina_pairing_key_bundle_se_corrisponde(
        &self,
        _tacitus_id: &TacitusId,
        _device_id: &DeviceId,
        _key_bundle: &str,
    ) -> Result<(), ErroreArchivio> {
        Ok(())
    }

    fn salva_pairing_prekey(
        &self,
        _tacitus_id: &TacitusId,
        _device_id: &DeviceId,
        _bundle_json: &str,
        _commitment_hex: &str,
        _ora: i64,
        _expires_at: i64,
    ) -> Result<(), ErroreArchivio> {
        Ok(())
    }

    fn leggi_pairing_prekey(
        &self,
        _tacitus_id: &TacitusId,
        _device_id: &DeviceId,
        _ora: i64,
    ) -> Result<
        Option<tacitus_backend::application::ports::archivio_relay::PairingPrekeyRecord>,
        ErroreArchivio,
    > {
        Ok(None)
    }

    fn elimina_pairing_prekey(
        &self,
        _tacitus_id: &TacitusId,
        _device_id: &DeviceId,
    ) -> Result<(), ErroreArchivio> {
        Ok(())
    }
}

impl ArchivioGruppi for FailingArchivio {
    fn salva_gruppo_completo(
        &self,
        _group_id: &GroupId,
        _nome: &NomeGruppo,
        _creatore_id: &TacitusId,
        _creatore_identity_nickname: Option<&str>,
        _ora: i64,
    ) -> Result<(), ErroreArchivio> {
        Ok(())
    }

    fn salva_membro_gruppo(
        &self,
        _group_id: &GroupId,
        _membro: &MembroGruppoPersistito,
        _ora: i64,
    ) -> Result<(), ErroreArchivio> {
        Ok(())
    }

    fn rimuovi_membro_gruppo(
        &self,
        _group_id: &GroupId,
        _tacitus_id: &TacitusId,
    ) -> Result<Vec<TacitusId>, ErroreArchivio> {
        Ok(Vec::new())
    }

    fn salva_invito_gruppo(
        &self,
        _invito: &InvitoGruppoPersistito,
        _ora: i64,
    ) -> Result<(), ErroreArchivio> {
        Ok(())
    }

    fn rimuovi_invito_gruppo(
        &self,
        _group_id: &GroupId,
        _destinatario: &TacitusId,
    ) -> Result<(), ErroreArchivio> {
        Ok(())
    }

    fn salva_revoca_gruppo(
        &self,
        _group_id: &GroupId,
        _revoca: &RevocaGruppo,
        _ora: i64,
    ) -> Result<(), ErroreArchivio> {
        Ok(())
    }

    fn rimuovi_gruppo(&self, _group_id: &GroupId) -> Result<(), ErroreArchivio> {
        Ok(())
    }

    fn salva_scioglimento_gruppo(
        &self,
        _group_id: &GroupId,
        _creatore_id: &TacitusId,
        _firma: &[u8],
        _ora: i64,
    ) -> Result<(), ErroreArchivio> {
        Ok(())
    }

    fn rimuovi_scioglimento_gruppo(
        &self,
        _group_id: &GroupId,
        _creatore_id: &TacitusId,
    ) -> Result<(), ErroreArchivio> {
        Ok(())
    }
}

impl CodaOffline for FailingArchivio {
    fn accoda_offline_dispositivo(
        &self,
        _destinatario: &TacitusId,
        _target_device_id: Option<&DeviceId>,
        _evento: &EventoSessione,
        _ora: i64,
    ) -> Result<EsitoAccodamentoOffline, ErroreArchivio> {
        if self.fail_queue.load(Ordering::Relaxed) {
            return Err(ErroreArchivio::new(
                "accoda_offline_dispositivo",
                "injected queue failure",
            ));
        }
        if let Some(scaduti) = self.coda_piena_con_scaduti {
            return Ok(EsitoAccodamentoOffline::CodaPiena {
                scaduti_rimossi: scaduti,
            });
        }
        Ok(EsitoAccodamentoOffline::Accodato {
            id: 1,
            scaduti_rimossi: 0,
        })
    }

    fn accoda_eventi_offline_batch(
        &self,
        destinatari: &[(TacitusId, Option<DeviceId>)],
        evento: &EventoSessione,
        ora: i64,
    ) -> Result<Vec<EsitoAccodamentoOffline>, ErroreArchivio> {
        destinatari
            .iter()
            .map(|(dest, dev)| self.accoda_offline_dispositivo(dest, dev.as_ref(), evento, ora))
            .collect()
    }

    fn drena_coda_offline_dispositivo(
        &self,
        _destinatario: &TacitusId,
        _device_id: Option<&DeviceId>,
        _ora: i64,
    ) -> Result<(Vec<VoceCodaOffline>, usize), ErroreArchivio> {
        Ok((Vec::new(), 0))
    }

    fn drena_coda_gruppo_dispositivo(
        &self,
        _destinatario: &TacitusId,
        _device_id: Option<&DeviceId>,
        _group_id: &GroupId,
        _ora: i64,
    ) -> Result<(Vec<VoceCodaOffline>, usize), ErroreArchivio> {
        Ok((Vec::new(), 0))
    }

    fn conferma_consegne_coda(&self, _ids: &[i64]) -> Result<usize, ErroreArchivio> {
        Ok(0)
    }

    fn rimuovi_coda_per_blocco(
        &self,
        _prima: &TacitusId,
        _seconda: &TacitusId,
    ) -> Result<usize, ErroreArchivio> {
        Ok(0)
    }

    fn rimuovi_coda_destinatario(
        &self,
        _destinatario: &TacitusId,
    ) -> Result<usize, ErroreArchivio> {
        Ok(0)
    }

    fn rimuovi_invito_accodato(
        &self,
        _destinatario: &TacitusId,
        _group_id: &GroupId,
    ) -> Result<usize, ErroreArchivio> {
        Ok(0)
    }
}

impl ArchivioPush for FailingArchivio {
    fn salva_sottoscrizione_push(
        &self,
        _tacitus_id: &TacitusId,
        _endpoint: &str,
        _p256dh: &str,
        _auth: &str,
        _ora: i64,
    ) -> Result<usize, ErroreArchivio> {
        Ok(0)
    }

    fn rimuovi_sottoscrizione_push(
        &self,
        _tacitus_id: &TacitusId,
        _endpoint: &str,
    ) -> Result<(bool, usize), ErroreArchivio> {
        Ok((false, 0))
    }

    fn rimuovi_sottoscrizione_push_per_endpoint(
        &self,
        _endpoint: &str,
    ) -> Result<(bool, usize), ErroreArchivio> {
        Ok((false, 0))
    }

    fn elenca_sottoscrizioni_push(
        &self,
        _tacitus_id: &TacitusId,
    ) -> Result<Vec<PushSubscriptionRecord>, ErroreArchivio> {
        Ok(Vec::new())
    }

    fn conta_iscrizioni_push(&self) -> Result<usize, ErroreArchivio> {
        Ok(0)
    }
}

impl ArchivioRelay for FailingArchivio {
    fn carica_stato(&self, _ora: i64) -> Result<(StatoPersistitoRelay, usize), ErroreArchivio> {
        Ok((StatoPersistitoRelay::default(), 0))
    }

    fn pulisci_scadenze_dettagliato(
        &self,
        _ora: i64,
    ) -> Result<(usize, Vec<(GroupId, TacitusId)>), ErroreArchivio> {
        Ok((0, Vec::new()))
    }

    fn conta_coda_offline(&self) -> Result<usize, ErroreArchivio> {
        Ok(0)
    }

    fn persisti_registrazione_identita(
        &self,
        _dati: &tacitus_backend::application::ports::archivio_relay::RegistrazioneIdentitaPersistenza<'_>,
    ) -> Result<(), ErroreArchivio> {
        if self.fail_writes.load(Ordering::Relaxed) {
            Err(ErroreArchivio::new(
                "persisti_registrazione_identita",
                "injected write failure",
            ))
        } else {
            Ok(())
        }
    }
}

#[test]
fn errore_storage_non_classificato_come_offline_queue_full_e_non_diverge_ram() {
    let archivio = Arc::new(FailingArchivio {
        fail_writes: Arc::new(AtomicBool::new(false)),
        fail_queue: Arc::new(AtomicBool::new(true)),
        coda_piena_con_scaduti: None,
    });
    let (mut relay, _) = Relay::con_archivio(archivio.clone()).unwrap();
    let feat = vec!["offline_delivery".to_owned()];
    let alice =
        IdentitaAutenticata::new(TacitusId::from_bytes([1; 16]), "alice".into(), vec![1; 65])
            .unwrap();
    let bob = IdentitaAutenticata::new(TacitusId::from_bytes([2; 16]), "bob".into(), vec![2; 65])
        .unwrap();
    let alice_tid = alice.tacitus_id().clone();
    let bob_tid = bob.tacitus_id().clone();
    let sa = SessionId::new("sa").unwrap();
    let sb = SessionId::new("sb").unwrap();

    relay
        .registra(alice, sa.clone(), vec![], feat.clone())
        .unwrap();
    relay.registra(bob, sb.clone(), vec![], feat).unwrap();
    relay
        .esegui(ComandoRelay::CreaIntento {
            sessione: sa.clone(),
            richiesta: RichiestaId::new("c1").unwrap(),
            destinatario: bob_tid.clone(),
        })
        .unwrap();
    relay
        .esegui(ComandoRelay::CreaIntento {
            sessione: sb.clone(),
            richiesta: RichiestaId::new("c2").unwrap(),
            destinatario: alice_tid,
        })
        .unwrap();
    relay
        .esegui(ComandoRelay::Disconnetti { sessione: sb })
        .unwrap();

    // When 1: accoda_offline fails with storage error -> MUST return ServizioNonDisponibile, NOT CodaOfflinePiena
    let (res, _, esito_coda) = relay.esegui_con_dettagli(ComandoRelay::Instrada {
        sessione: sa.clone(),
        richiesta: RichiestaId::new("m1").unwrap(),
        destinatario: bob_tid.clone(),
        destinatario_device_id: None,
        tipo: TipoPayload::Messaggio,
        corpo: CorpoCifrato::new("cipher").unwrap(),
    });
    assert_eq!(res, Err(ErroreRelay::ServizioNonDisponibile));
    assert_eq!(esito_coda.rejected_full, 0);

    // When 2: blocca fails persistence -> MUST NOT mutate RAM relationship/blocks
    archivio.fail_writes.store(true, Ordering::Relaxed);
    let blk_res = relay.esegui(ComandoRelay::Blocca {
        sessione: sa.clone(),
        richiesta: RichiestaId::new("blk").unwrap(),
        destinatario: bob_tid.clone(),
    });
    assert_eq!(blk_res, Err(ErroreRelay::ServizioNonDisponibile));

    // Relationship still intact in RAM because storage write failed
    archivio.fail_queue.store(false, Ordering::Relaxed);
    let retry = relay.esegui(ComandoRelay::Instrada {
        sessione: sa,
        richiesta: RichiestaId::new("m2").unwrap(),
        destinatario: bob_tid,
        destinatario_device_id: None,
        tipo: TipoPayload::Messaggio,
        corpo: CorpoCifrato::new("cipher2").unwrap(),
    });
    assert!(retry.is_ok());

    // When 3: lazy expiry on QueueFull reports exact expired + rejected_full counts (1-to-1 and group via RelayActor + Metriche)
    let archivio_full = Arc::new(FailingArchivio {
        fail_writes: Arc::new(AtomicBool::new(false)),
        fail_queue: Arc::new(AtomicBool::new(false)),
        coda_piena_con_scaduti: Some(3),
    });
    let (mut relay_full, _) = Relay::con_archivio(archivio_full).unwrap();
    let feat2 = vec!["offline_delivery".to_owned()];
    let a2 =
        IdentitaAutenticata::new(TacitusId::from_bytes([3; 16]), "a".into(), vec![3; 65]).unwrap();
    let b2 =
        IdentitaAutenticata::new(TacitusId::from_bytes([4; 16]), "b".into(), vec![4; 65]).unwrap();
    let a2_tid = a2.tacitus_id().clone();
    let b2_tid = b2.tacitus_id().clone();
    let sa2 = SessionId::new("sa2").unwrap();
    let sb2 = SessionId::new("sb2").unwrap();
    relay_full
        .registra(a2, sa2.clone(), vec![], feat2.clone())
        .unwrap();
    relay_full.registra(b2, sb2.clone(), vec![], feat2).unwrap();
    relay_full
        .esegui(ComandoRelay::CreaIntento {
            sessione: sa2.clone(),
            richiesta: RichiestaId::new("c1").unwrap(),
            destinatario: b2_tid.clone(),
        })
        .unwrap();
    relay_full
        .esegui(ComandoRelay::CreaIntento {
            sessione: sb2.clone(),
            richiesta: RichiestaId::new("c2").unwrap(),
            destinatario: a2_tid,
        })
        .unwrap();
    relay_full
        .esegui(ComandoRelay::Disconnetti { sessione: sb2 })
        .unwrap();
    let (full_res, _, esito_full) = relay_full.esegui_con_dettagli(ComandoRelay::Instrada {
        sessione: sa2,
        richiesta: RichiestaId::new("mf").unwrap(),
        destinatario: b2_tid,
        destinatario_device_id: None,
        tipo: TipoPayload::Messaggio,
        corpo: CorpoCifrato::new("c").unwrap(),
    });
    assert_eq!(full_res, Err(ErroreRelay::CodaOfflinePiena));
    assert_eq!(esito_full.expired, 3);
    assert_eq!(esito_full.rejected_full, 1);
    assert!(esito_full.queue_changed);
}

#[tokio::test]
async fn relay_actor_aggiorna_metriche_expired_e_depth_su_queue_full_gruppo_e_singolo() {
    let db = TempDb::new("lazy_expiry_metrics_actor");
    let store = SqliteStore::open(Some(&db.path)).unwrap();
    let metriche = Metriche::new();
    let (relay, actor) =
        avvia_relay_actor_con_persistenza(64, metriche.clone(), store.clone(), None);

    let (alice_key, alice_doc) = identity_for(111, "alice");
    let (_, bob_doc) = identity_for(112, "bob");
    let (_, carol_doc) = identity_for(113, "carol");
    let alice_tid = TacitusId::from_bytes(*alice_doc.id());
    let bob_tid = TacitusId::from_bytes(*bob_doc.id());
    let carol_tid = TacitusId::from_bytes(*carol_doc.id());

    let feat = vec!["groups".to_owned(), "offline_delivery".to_owned()];
    let (d_a, mut rx_a) = nuovo_canale_sessione(SessionId::new("sa-m").unwrap(), 64);
    let (d_b, _rx_b) = nuovo_canale_sessione(SessionId::new("sb-m").unwrap(), 64);
    let (d_c, _rx_c) = nuovo_canale_sessione(SessionId::new("sc-m").unwrap(), 64);
    for (doc, tid, sid, d) in [
        (&alice_doc, &alice_tid, "sa-m", d_a),
        (&bob_doc, &bob_tid, "sb-m", d_b),
        (&carol_doc, &carol_tid, "sc-m", d_c),
    ] {
        relay
            .registra(RegistrazioneSessione {
                identita: IdentitaAutenticata::new(
                    tid.clone(),
                    doc.nickname().to_owned(),
                    doc.public_key().to_vec(),
                )
                .unwrap(),
                sessione: SessionId::new(sid).unwrap(),
                blocchi: vec![],
                features: feat.clone(),
                destinatario: d,
            })
            .await
            .unwrap();
    }
    while rx_a.eventi.try_recv().is_ok() {}

    let gid_bytes = [0xE3_u8; 16];
    let gid = GroupId::from_bytes(gid_bytes);
    let gname = NomeGruppo::parse("FullGroup").unwrap();
    for (sid, doc) in [
        ("sa-m", &alice_doc),
        ("sb-m", &bob_doc),
        ("sc-m", &carol_doc),
    ] {
        let sig = URL_SAFE_NO_PAD
            .decode(sign_member(
                &alice_key,
                &gid_bytes,
                &alice_doc,
                doc,
                1,
                "FullGroup",
            ))
            .unwrap();
        relay
            .esegui(ComandoRelay::UniscitiAlGruppo {
                sessione: SessionId::new(sid).unwrap(),
                richiesta: RichiestaId::new("j").unwrap(),
                group_id: gid.clone(),
                nome: gname.clone(),
                creatore_id: alice_tid.clone(),
                creatore_nickname: alice_doc.nickname().to_owned(),
                creatore_identity_nickname: None,
                creatore_chiave_pubblica: alice_doc.public_key().to_vec(),
                epoca: 1,
                firma: sig,
                revoche: vec![],
            })
            .await
            .unwrap();
    }
    relay
        .esegui(ComandoRelay::Disconnetti {
            sessione: SessionId::new("sb-m").unwrap(),
        })
        .await
        .unwrap();
    relay
        .esegui(ComandoRelay::Disconnetti {
            sessione: SessionId::new("sc-m").unwrap(),
        })
        .await
        .unwrap();

    // Fill BOTH Bob (200) and Carol (200); draining sa-m confirmations so its 64-slot channel stays clear.
    for i in 0..MAX_OFFLINE_MESSAGES_PER_RECIPIENT {
        relay
            .esegui(ComandoRelay::InstradaMessaggioGruppo {
                sessione: SessionId::new("sa-m").unwrap(),
                richiesta: RichiestaId::new(format!("g-{i}")).unwrap(),
                group_id: gid.clone(),
                corpo: CorpoCifrato::new("cipher").unwrap(),
            })
            .await
            .unwrap();
        while rx_a.eventi.try_recv().is_ok() {}
    }
    let full_err = relay
        .esegui(ComandoRelay::InstradaMessaggioGruppo {
            sessione: SessionId::new("sa-m").unwrap(),
            richiesta: RichiestaId::new("g-full-all").unwrap(),
            group_id: gid,
            corpo: CorpoCifrato::new("overflow").unwrap(),
        })
        .await;
    assert_eq!(
        full_err,
        Err(ErroreCoordinatore::Relay(ErroreRelay::CodaOfflinePiena))
    );
    let metrics_text = metriche.esporta();
    assert_eq!(
        metric_value(
            &metrics_text,
            r#"tacitus_offline_queue_total{result="rejected_full"}"#
        ),
        Some(2.0)
    );
    assert_eq!(
        metric_value(
            &metrics_text,
            r#"tacitus_relay_errors_total{code="offline_queue_full"}"#
        ),
        Some(1.0)
    );
    assert_eq!(
        metric_value(&metrics_text, "tacitus_offline_queue_depth"),
        Some(400.0)
    );

    relay.arresta().await.unwrap();
    actor.await.unwrap();
}

#[tokio::test]
async fn gruppi_1_4_0_e_stanze_solo_invito_scadute_non_sopravvivono_al_riavvio() {
    // Part A: 1.4.0 group memberships & invites do NOT survive restart
    let db = TempDb::new("legacy_groups_and_invite_orphan");
    let legacy = Some(vec!["reconnect_receipt", "groups"]);
    let modern = Some(vec!["reconnect_receipt", "groups", "offline_delivery"]);

    let server1 = TestServer::start(Some(db.path.clone())).await;
    let (mut alice_ws, alice_key, alice_doc, _) =
        connect_auth_with_features(server1.address, "alice", 101, legacy.clone(), vec![]).await;
    let (mut bob_ws, _, bob_doc, _) =
        connect_auth_with_features(server1.address, "bob", 102, legacy.clone(), vec![]).await;
    let (mut carol_ws, _, carol_doc, _) =
        connect_auth_with_features(server1.address, "carol", 103, legacy.clone(), vec![]).await;

    let gid_leg_bytes = [0xD1_u8; 16];
    let gid_leg = format_group_id(&gid_leg_bytes);
    let gname_leg = "LegacyRoom";
    for (ws, req, doc) in [
        (&mut alice_ws, "ja", &alice_doc),
        (&mut bob_ws, "jb", &bob_doc),
    ] {
        let sig = sign_member(&alice_key, &gid_leg_bytes, &alice_doc, doc, 1, gname_leg);
        send_json(
            ws,
            group_join_frame(req, &gid_leg, gname_leg, &alice_doc, 1, &sig, vec![]),
        )
        .await;
        assert_eq!(read_frame(ws).await["type"], "group.state");
    }
    let _ = read_frame(&mut alice_ws).await;

    let carol_sig = sign_member(
        &alice_key,
        &gid_leg_bytes,
        &alice_doc,
        &carol_doc,
        1,
        gname_leg,
    );
    send_json(
        &mut alice_ws,
        group_invite_frame(
            "ic", &gid_leg, gname_leg, &alice_doc, &carol_doc, 1, &carol_sig,
        ),
    )
    .await;
    assert_eq!(read_frame(&mut alice_ws).await["type"], "group.invite.sent");
    assert_eq!(
        read_frame(&mut carol_ws).await["type"],
        "group.invite.received"
    );

    let _ = alice_ws.close(None).await;
    let _ = bob_ws.close(None).await;
    let _ = carol_ws.close(None).await;
    server1.stop().await;

    // Restart: 1.4.0 Alice & Carol reconnect -> no group_rooms/members/invites survive
    let server2 = TestServer::start(Some(db.path.clone())).await;
    let (mut alice_ws2, _, _, _) =
        connect_auth_with_features(server2.address, "alice", 101, legacy.clone(), vec![]).await;
    let (mut carol_ws2, _, _, _) =
        connect_auth_with_features(server2.address, "carol", 103, legacy.clone(), vec![]).await;
    assert_no_frame(&mut carol_ws2).await;

    let alice_sig = sign_member(
        &alice_key,
        &gid_leg_bytes,
        &alice_doc,
        &alice_doc,
        1,
        gname_leg,
    );
    send_json(
        &mut alice_ws2,
        group_join_frame(
            "ja2",
            &gid_leg,
            gname_leg,
            &alice_doc,
            1,
            &alice_sig,
            vec![],
        ),
    )
    .await;
    let state2 = read_frame(&mut alice_ws2).await;
    assert_eq!(state2["type"], "group.state");
    assert_eq!(state2["members"].as_array().unwrap().len(), 1);

    let _ = alice_ws2.close(None).await;
    let _ = carol_ws2.close(None).await;
    server2.stop().await;

    // Part B: 2.0.0 invite-only room whose invite expires across restart is pruned from RAM & SQLite group_rooms
    let db_orphan = TempDb::new("orphan_invite_room");
    let server_inv = TestServer::start(Some(db_orphan.path.clone())).await;
    let (mut dave_ws, dave_key, dave_doc, _) =
        connect_auth_with_features(server_inv.address, "dave", 104, modern, vec![]).await;
    let _ = read_until_queue_drained(&mut dave_ws).await;
    let (_, eve_doc) = identity_for(105, "eve");

    let gid_inv_bytes = [0xD2_u8; 16];
    let gid_inv = format_group_id(&gid_inv_bytes);
    let eve_sig = sign_member(
        &dave_key,
        &gid_inv_bytes,
        &dave_doc,
        &eve_doc,
        1,
        "OrphanInv",
    );
    send_json(
        &mut dave_ws,
        group_invite_frame(
            "inv-eve",
            &gid_inv,
            "OrphanInv",
            &dave_doc,
            &eve_doc,
            1,
            &eve_sig,
        ),
    )
    .await;
    assert_eq!(read_frame(&mut dave_ws).await["type"], "group.invite.sent");
    let _ = dave_ws.close(None).await;
    server_inv.stop().await;

    let reopen = SqliteStore::open(Some(&db_orphan.path)).unwrap();
    let future_now = SqliteStore::now_unix_secs() + OFFLINE_QUEUE_TTL_SECS + 10;
    let (hydrated, _) = reopen.carica_stato(future_now).unwrap();
    assert!(hydrated.gruppi.is_empty());
    let (relay_after, _) = Relay::con_archivio(Arc::new(reopen.clone())).unwrap();
    // Subsequent restart or query confirms room row was deleted from SQLite too
    let (hydrated_again, _) = reopen.carica_stato(SqliteStore::now_unix_secs()).unwrap();
    assert!(hydrated_again.gruppi.is_empty());
    assert_eq!(relay_after.snapshot_stato().active_groups, 0);
}

#[tokio::test]
async fn replay_invito_gruppo_stessa_epoca_su_riconnessione_creatore_non_duplica_righe_in_offline_queue()
 {
    // Given: Creator (Alice) and offline invitee (Bob) with offline_delivery on a file-backed SQLite store
    let db = TempDb::new("no_duplicate_group_invite_queue");
    let mut server1 = TestServer::start(Some(db.path.clone())).await;
    let features = Some(vec!["reconnect_receipt", "groups", "offline_delivery"]);

    let (mut alice_ws, alice_key, alice_doc, _) =
        connect_auth_with_features(server1.address, "alice", 121, features.clone(), vec![]).await;
    let _ = read_until_queue_drained(&mut alice_ws).await;
    let (mut bob_ws, _, bob_doc, _) =
        connect_auth_with_features(server1.address, "bob", 122, features.clone(), vec![]).await;
    bob_ws.close(None).await.unwrap();
    tokio::time::sleep(Duration::from_millis(50)).await;
    let _ = server1.drain_push_notifications();

    let gid_bytes = [0xF1_u8; 16];
    let gid = format_group_id(&gid_bytes);
    let gname = "NoDupInvite";
    let alice_sig = sign_member(&alice_key, &gid_bytes, &alice_doc, &alice_doc, 1, gname);
    let bob_sig = sign_member(&alice_key, &gid_bytes, &alice_doc, &bob_doc, 1, gname);

    send_json(
        &mut alice_ws,
        group_join_frame("ja", &gid, gname, &alice_doc, 1, &alice_sig, vec![]),
    )
    .await;
    assert_eq!(read_frame(&mut alice_ws).await["type"], "group.state");

    // Initial group.invite.send while Bob is offline enqueues exactly 1 row
    send_json(
        &mut alice_ws,
        group_invite_frame("inv-1", &gid, gname, &alice_doc, &bob_doc, 1, &bob_sig),
    )
    .await;
    assert_eq!(read_frame(&mut alice_ws).await["type"], "group.invite.sent");
    assert_eq!(server1.relay.store().count_offline_queue().unwrap(), 1);
    assert_eq!(server1.drain_push_notifications().len(), 1);

    // When: Creator disconnects and reconnects repeatedly (including across a backend restart)
    // and replays group.invite.send with the same epoch=1 for offline Bob
    let _ = alice_ws.close(None).await;
    tokio::time::sleep(Duration::from_millis(30)).await;

    let (mut alice_ws2, _, _, _) =
        connect_auth_with_features(server1.address, "alice", 121, features.clone(), vec![]).await;
    let _ = read_until_queue_drained(&mut alice_ws2).await;
    send_json(
        &mut alice_ws2,
        group_join_frame("ja2", &gid, gname, &alice_doc, 1, &alice_sig, vec![]),
    )
    .await;
    assert_eq!(read_frame(&mut alice_ws2).await["type"], "group.state");
    send_json(
        &mut alice_ws2,
        group_invite_frame("inv-2", &gid, gname, &alice_doc, &bob_doc, 1, &bob_sig),
    )
    .await;
    assert_eq!(
        read_frame(&mut alice_ws2).await["type"],
        "group.invite.sent"
    );
    send_json(
        &mut alice_ws2,
        group_invite_frame("inv-3", &gid, gname, &alice_doc, &bob_doc, 1, &bob_sig),
    )
    .await;
    assert_eq!(
        read_frame(&mut alice_ws2).await["type"],
        "group.invite.sent"
    );
    assert_eq!(server1.relay.store().count_offline_queue().unwrap(), 1);
    assert_eq!(server1.drain_push_notifications().len(), 0);

    let _ = alice_ws2.close(None).await;
    server1.stop().await;

    let mut server2 = TestServer::start(Some(db.path.clone())).await;
    let (mut alice_ws3, _, _, _) =
        connect_auth_with_features(server2.address, "alice", 121, features.clone(), vec![]).await;
    let _ = read_until_queue_drained(&mut alice_ws3).await;
    send_json(
        &mut alice_ws3,
        group_join_frame("ja3", &gid, gname, &alice_doc, 1, &alice_sig, vec![]),
    )
    .await;
    assert_eq!(read_frame(&mut alice_ws3).await["type"], "group.state");
    send_json(
        &mut alice_ws3,
        group_invite_frame("inv-4", &gid, gname, &alice_doc, &bob_doc, 1, &bob_sig),
    )
    .await;
    assert_eq!(
        read_frame(&mut alice_ws3).await["type"],
        "group.invite.sent"
    );

    // Then: offline_queue depth never grows beyond 1 row, and Bob receives only 1 invite on connect
    assert_eq!(server2.relay.store().count_offline_queue().unwrap(), 1);
    assert_eq!(server2.drain_push_notifications().len(), 0);

    let (mut bob_ws2, _, _, _) =
        connect_auth_with_features(server2.address, "bob", 122, features, vec![]).await;
    let bob_frames = read_until_queue_drained(&mut bob_ws2).await;
    assert_eq!(bob_frames.len(), 2);
    assert_eq!(bob_frames[0]["type"], "group.invite.received");
    assert_eq!(bob_frames[0]["group_id"], gid);
    assert_eq!(bob_frames[1]["type"], "queue.drained");
    assert_eq!(server2.relay.store().count_offline_queue().unwrap(), 0);

    let _ = alice_ws3.close(None).await;
    let _ = bob_ws2.close(None).await;
    server2.stop().await;
}

#[test]
fn offline_queue_rejects_revoked_target_device_and_isolates_per_device_quota_end_to_end() {
    // Given: Alice and Bob (with dev_a and dev_b) backed by SqliteStore, matched and sharing a group
    let db = TempDb::new("revoked_dev_and_quota");
    let store = Arc::new(SqliteStore::open(Some(&db.path)).unwrap());
    let (mut relay, _) = Relay::con_archivio(store.clone()).unwrap();

    let (alice_key, alice_doc) = identity_for(131, "alice");
    let alice_tid = TacitusId::from_bytes(*alice_doc.id());
    let alice_id = IdentitaAutenticata::new(
        alice_tid.clone(),
        "alice".to_owned(),
        alice_doc.public_key().to_vec(),
    )
    .unwrap();
    let alice_dev = DeviceId::parse(&generate_device_id().unwrap()).unwrap();
    let s_alice = SessionId::new("s-alice-quota".to_owned()).unwrap();

    let (bob_key, bob_doc) = identity_for(132, "bob");
    let bob_tid = TacitusId::from_bytes(*bob_doc.id());
    let bob_id = IdentitaAutenticata::new(
        bob_tid.clone(),
        "bob".to_owned(),
        bob_doc.public_key().to_vec(),
    )
    .unwrap();
    let bob_dev_a = DeviceId::parse(&generate_device_id().unwrap()).unwrap();
    let bob_dev_b = DeviceId::parse(&generate_device_id().unwrap()).unwrap();
    let bob_dev_revoked = DeviceId::parse(&generate_device_id().unwrap()).unwrap();
    let s_bob_a = SessionId::new("s-bob-a".to_owned()).unwrap();
    let s_bob_b = SessionId::new("s-bob-b".to_owned()).unwrap();
    let s_bob_rev = SessionId::new("s-bob-rev".to_owned()).unwrap();

    let features = vec!["offline_delivery".to_owned(), "groups".to_owned()];
    relay
        .registra_con_dettagli_dispositivo(
            alice_id,
            s_alice.clone(),
            alice_dev,
            Some("AliceDev".to_owned()),
            Vec::new(),
            features.clone(),
        )
        .0
        .unwrap();
    relay
        .registra_con_dettagli_dispositivo(
            bob_id.clone(),
            s_bob_a.clone(),
            bob_dev_a.clone(),
            Some("BobA".to_owned()),
            Vec::new(),
            features.clone(),
        )
        .0
        .unwrap();
    relay
        .registra_con_dettagli_dispositivo(
            bob_id.clone(),
            s_bob_b.clone(),
            bob_dev_b.clone(),
            Some("BobB".to_owned()),
            Vec::new(),
            features.clone(),
        )
        .0
        .unwrap();
    relay
        .registra_con_dettagli_dispositivo(
            bob_id,
            s_bob_rev.clone(),
            bob_dev_revoked.clone(),
            Some("BobRevoked".to_owned()),
            Vec::new(),
            features,
        )
        .0
        .unwrap();

    relay
        .esegui(ComandoRelay::CreaIntento {
            sessione: s_alice.clone(),
            richiesta: RichiestaId::new("ca").unwrap(),
            destinatario: bob_tid.clone(),
        })
        .unwrap();
    relay
        .esegui(ComandoRelay::CreaIntento {
            sessione: s_bob_a.clone(),
            richiesta: RichiestaId::new("cb").unwrap(),
            destinatario: alice_tid.clone(),
        })
        .unwrap();

    let gid_bytes = [0xD7_u8; 16];
    let gid = GroupId::from_bytes(gid_bytes);
    let gname = NomeGruppo::parse("DevGuardRoom").unwrap();
    let alice_grp_sig = URL_SAFE_NO_PAD
        .decode(sign_member(
            &alice_key,
            &gid_bytes,
            &alice_doc,
            &alice_doc,
            1,
            gname.as_str(),
        ))
        .unwrap();
    let bob_grp_sig = URL_SAFE_NO_PAD
        .decode(sign_member(
            &alice_key,
            &gid_bytes,
            &alice_doc,
            &bob_doc,
            1,
            gname.as_str(),
        ))
        .unwrap();
    relay
        .esegui(ComandoRelay::UniscitiAlGruppo {
            sessione: s_alice.clone(),
            richiesta: RichiestaId::new("gj-a").unwrap(),
            group_id: gid.clone(),
            nome: gname.clone(),
            creatore_id: alice_tid.clone(),
            creatore_nickname: "alice".to_owned(),
            creatore_identity_nickname: Some("alice".to_owned()),
            creatore_chiave_pubblica: alice_doc.public_key().to_vec(),
            epoca: 1,
            firma: alice_grp_sig,
            revoche: Vec::new(),
        })
        .unwrap();
    relay
        .esegui(ComandoRelay::UniscitiAlGruppo {
            sessione: s_bob_b.clone(),
            richiesta: RichiestaId::new("gj-b").unwrap(),
            group_id: gid.clone(),
            nome: gname,
            creatore_id: alice_tid,
            creatore_nickname: "alice".to_owned(),
            creatore_identity_nickname: Some("alice".to_owned()),
            creatore_chiave_pubblica: alice_doc.public_key().to_vec(),
            epoca: 1,
            firma: bob_grp_sig,
            revoche: Vec::new(),
        })
        .unwrap();

    // Revoke Bob's bob_dev_revoked and disconnect Bob's remaining devices
    let rev_bytes = parse_device_id(bob_dev_revoked.as_str()).unwrap();
    let rev_sig = bob_key
        .sign(&device_revocation_payload(bob_doc.id(), &rev_bytes, 2).unwrap())
        .unwrap();
    relay
        .esegui(ComandoRelay::RevocaDispositivo {
            sessione: s_bob_b.clone(),
            richiesta: RichiestaId::new("rev-bob").unwrap(),
            revoca: RevocaDispositivo {
                target_device_id: bob_dev_revoked.clone(),
                epoch: 2,
                autorizzazione: FirmaAutorizzazione::diretta(rev_sig).unwrap(),
            },
        })
        .unwrap();
    relay
        .esegui(ComandoRelay::Disconnetti { sessione: s_bob_a })
        .unwrap();
    relay
        .esegui(ComandoRelay::Disconnetti { sessione: s_bob_b })
        .unwrap();
    let _ = s_bob_rev;

    // When 1: Alice targets the revoked device in 1:1 Instrada and InstradaPairwiseGruppo
    let dm_revoked = relay.esegui(ComandoRelay::Instrada {
        sessione: s_alice.clone(),
        richiesta: RichiestaId::new("dm-rev").unwrap(),
        destinatario: bob_tid.clone(),
        destinatario_device_id: Some(bob_dev_revoked.clone()),
        tipo: TipoPayload::Messaggio,
        corpo: CorpoCifrato::new("never-queue-dm".to_owned()).unwrap(),
    });
    let grp_revoked = relay.esegui(ComandoRelay::InstradaPairwiseGruppo {
        sessione: s_alice.clone(),
        richiesta: RichiestaId::new("gp-rev").unwrap(),
        group_id: gid,
        destinatario: bob_tid.clone(),
        destinatario_device_id: Some(bob_dev_revoked),
        tipo: TipoPayloadPairwiseGruppo::SenderKey,
        corpo: CorpoCifrato::new("never-queue-pw".to_owned()).unwrap(),
    });

    // Then 1: both are cleanly rejected with ContattoNonDisponibile and zero rows enter offline_queue
    assert_eq!(dm_revoked, Err(ErroreRelay::ContattoNonDisponibile));
    assert_eq!(grp_revoked, Err(ErroreRelay::ContattoNonDisponibile));
    assert_eq!(store.count_offline_queue().unwrap(), 0);

    // When 2: Alice floods offline bob_dev_a up to its 200-message cap
    for i in 0..MAX_OFFLINE_MESSAGES_PER_RECIPIENT {
        relay
            .esegui(ComandoRelay::Instrada {
                sessione: s_alice.clone(),
                richiesta: RichiestaId::new(format!("fill-a-{i}")).unwrap(),
                destinatario: bob_tid.clone(),
                destinatario_device_id: Some(bob_dev_a.clone()),
                tipo: TipoPayload::Messaggio,
                corpo: CorpoCifrato::new(format!("cipher-a-{i}")).unwrap(),
            })
            .unwrap();
    }
    let overflow_a = relay.esegui(ComandoRelay::Instrada {
        sessione: s_alice.clone(),
        richiesta: RichiestaId::new("over-a").unwrap(),
        destinatario: bob_tid.clone(),
        destinatario_device_id: Some(bob_dev_a),
        tipo: TipoPayload::Messaggio,
        corpo: CorpoCifrato::new("overflow-a".to_owned()).unwrap(),
    });
    assert_eq!(overflow_a, Err(ErroreRelay::CodaOfflinePiena));

    // Then 2: sending to bob_dev_b STILL succeeds without quota starvation!
    let ok_b = relay.esegui(ComandoRelay::Instrada {
        sessione: s_alice,
        richiesta: RichiestaId::new("ok-b").unwrap(),
        destinatario: bob_tid.clone(),
        destinatario_device_id: Some(bob_dev_b.clone()),
        tipo: TipoPayload::Messaggio,
        corpo: CorpoCifrato::new("secret-for-b".to_owned()).unwrap(),
    });
    assert!(ok_b.is_ok());
    let (drained_b, _) = store
        .drena_coda_offline_dispositivo(&bob_tid, Some(&bob_dev_b), SqliteStore::now_unix_secs())
        .unwrap();
    assert_eq!(drained_b.len(), 1);
}
