use std::net::SocketAddr;

use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use futures_util::{SinkExt, StreamExt};
use serde_json::{Value, json};
use tacitus_backend::{
    application::{
        ports::coordinatore_relay::{CoordinatoreRelay, RegistrazioneSessione},
        relay::{ComandoRelay, EventoSessione, MotivoChiusura},
    },
    domain::{
        gruppi::GroupId,
        identita::{IdentitaAutenticata, TacitusId},
        relay::{CorpoCifrato, RichiestaId},
        sessioni::SessionId,
    },
    infrastructure::{
        actors::{avvia_relay_actor, nuovo_canale_sessione},
        configurazione::Configurazione,
        websocket::crea_router,
    },
};
use tacitus_protocol::{
    GroupReceiverKey, GroupSenderKey, HybridSigningKey, IdentityDocument, PeerSession,
    authentication_payload, format_group_id, format_tacitus_id, group_dissolve_payload,
    group_member_payload, group_revoke_payload,
};
use tokio::{net::TcpListener, sync::oneshot};
use tokio_tungstenite::{
    WebSocketStream, connect_async,
    tungstenite::{Message, client::IntoClientRequest, http::HeaderValue},
};

type WsStream = WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>;

struct TestServer {
    address: SocketAddr,
    arresto: Option<oneshot::Sender<()>>,
    server: tokio::task::JoinHandle<()>,
    relay: tacitus_backend::infrastructure::actors::RelayHandle,
    actor: tokio::task::JoinHandle<()>,
}

impl TestServer {
    async fn start() -> Self {
        let (relay, actor) = avvia_relay_actor(128);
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
                router.into_make_service_with_connect_info::<SocketAddr>(),
            )
            .with_graceful_shutdown(async move {
                let _ = arresto_ricevuto.await;
            })
            .await
            .unwrap();
        });
        Self {
            address,
            arresto: Some(arresto),
            server,
            relay,
            actor,
        }
    }

    async fn stop(mut self) {
        if let Some(arresto) = self.arresto.take() {
            let _ = arresto.send(());
        }
        let _ = self.server.await;
        let _ = self.relay.arresta().await;
        let _ = self.actor.await;
    }
}

fn identity_for(seed: u8, nickname: &str) -> (HybridSigningKey, IdentityDocument) {
    let key = HybridSigningKey::from_parts([seed; 32], [seed.wrapping_add(100); 32]).unwrap();
    let pk = key.public_key().unwrap();
    let doc = IdentityDocument::new(nickname, pk).unwrap();
    (key, doc)
}

async fn connect_auth(
    address: SocketAddr,
    nickname: &str,
    seed: u8,
    blocks: Vec<&str>,
) -> (WsStream, HybridSigningKey, IdentityDocument) {
    connect_auth_with_features(
        address,
        nickname,
        seed,
        blocks,
        &["reconnect_receipt", "groups"],
    )
    .await
}

async fn connect_auth_with_roles(
    address: SocketAddr,
    nickname: &str,
    seed: u8,
    blocks: Vec<&str>,
) -> (WsStream, HybridSigningKey, IdentityDocument) {
    connect_auth_with_features(
        address,
        nickname,
        seed,
        blocks,
        &["reconnect_receipt", "groups", "group_roles"],
    )
    .await
}

async fn connect_auth_with_features(
    address: SocketAddr,
    nickname: &str,
    seed: u8,
    blocks: Vec<&str>,
    features: &[&str],
) -> (WsStream, HybridSigningKey, IdentityDocument) {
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
    let signature = key
        .sign(&authentication_payload(&doc, &nonce).unwrap())
        .unwrap();
    send_json(
        &mut socket,
        json!({
            "v": 5,
            "type": "auth.respond",
            "nickname": nickname,
            "public_key": URL_SAFE_NO_PAD.encode(doc.public_key()),
            "signature": URL_SAFE_NO_PAD.encode(&signature),
            "features": features,
        }),
    )
    .await;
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
    (socket, key, doc)
}

async fn send_json(socket: &mut WsStream, value: Value) {
    socket
        .send(Message::Text(value.to_string().into()))
        .await
        .unwrap();
}

async fn read_frame(socket: &mut WsStream) -> Value {
    let msg = tokio::time::timeout(std::time::Duration::from_secs(3), socket.next())
        .await
        .expect("timed out waiting for frame")
        .expect("stream ended")
        .expect("ws read error");
    serde_json::from_str(msg.into_text().unwrap().as_str()).unwrap()
}

async fn assert_no_frame(socket: &mut WsStream) {
    let res = tokio::time::timeout(std::time::Duration::from_millis(80), socket.next()).await;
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
async fn creatore_crea_gruppo_e_invita_contatti_online_e_offline_con_accept_decline_cancel() {
    // Given
    let server = TestServer::start().await;
    let (mut alice_ws, alice_key, alice_doc) =
        connect_auth(server.address, "alice", 11, vec![]).await;
    let (mut bob_ws, _bob_key, bob_doc) = connect_auth(server.address, "bob", 12, vec![]).await;
    let (mut dave_ws, _dave_key, dave_doc) = connect_auth(server.address, "dave", 14, vec![]).await;
    let (_carol_key, carol_doc) = identity_for(13, "carol");

    let gid_bytes = [0x11_u8; 16];
    let gid = format_group_id(&gid_bytes);
    let gname = "Stanza Alfa";

    // When: Alice creates/joins group
    let alice_sig = sign_member(&alice_key, &gid_bytes, &alice_doc, &alice_doc, 1, gname);
    send_json(
        &mut alice_ws,
        group_join_frame("join-a", &gid, gname, &alice_doc, 1, &alice_sig, vec![]),
    )
    .await;
    let state_a = read_frame(&mut alice_ws).await;
    assert_eq!(state_a["type"], "group.state");
    assert_eq!(state_a["request_id"], "join-a");
    assert_eq!(state_a["group_id"], gid);
    assert_eq!(state_a["members"].as_array().unwrap().len(), 1);

    // Alice invites online Bob, offline Carol, and online Dave
    let bob_sig1 = sign_member(&alice_key, &gid_bytes, &alice_doc, &bob_doc, 1, gname);
    send_json(
        &mut alice_ws,
        group_invite_frame("inv-bob-1", &gid, gname, &alice_doc, &bob_doc, 1, &bob_sig1),
    )
    .await;
    assert_eq!(read_frame(&mut alice_ws).await["type"], "group.invite.sent");
    let bob_inv = read_frame(&mut bob_ws).await;
    assert_eq!(bob_inv["type"], "group.invite.received");
    assert_eq!(bob_inv["group_id"], gid);
    assert_eq!(bob_inv["group_name"], gname);
    assert_eq!(bob_inv["creator_id"], format_tacitus_id(alice_doc.id()));
    assert_eq!(bob_inv["creator_nickname"], "alice");
    assert_eq!(bob_inv["member_epoch"], 1);
    assert_eq!(bob_inv["member_signature"], bob_sig1);

    let carol_sig = sign_member(&alice_key, &gid_bytes, &alice_doc, &carol_doc, 1, gname);
    send_json(
        &mut alice_ws,
        group_invite_frame(
            "inv-carol",
            &gid,
            gname,
            &alice_doc,
            &carol_doc,
            1,
            &carol_sig,
        ),
    )
    .await;
    assert_eq!(read_frame(&mut alice_ws).await["type"], "group.invite.sent");

    let dave_sig = sign_member(&alice_key, &gid_bytes, &alice_doc, &dave_doc, 1, gname);
    send_json(
        &mut alice_ws,
        group_invite_frame("inv-dave", &gid, gname, &alice_doc, &dave_doc, 1, &dave_sig),
    )
    .await;
    assert_eq!(read_frame(&mut alice_ws).await["type"], "group.invite.sent");
    assert_eq!(
        read_frame(&mut dave_ws).await["type"],
        "group.invite.received"
    );

    // Alice cancels Dave's invite
    send_json(
        &mut alice_ws,
        json!({
            "v": 5,
            "type": "group.invite.cancel",
            "request_id": "cancel-dave",
            "group_id": gid,
            "target_id": format_tacitus_id(dave_doc.id()),
        }),
    )
    .await;
    let cancel_ack = read_frame(&mut alice_ws).await;
    assert_eq!(cancel_ack["type"], "group.invite.cancelled");
    assert_eq!(cancel_ack["request_id"], "cancel-dave");
    let dave_cancel = read_frame(&mut dave_ws).await;
    assert_eq!(dave_cancel["type"], "group.invite.cancelled");
    assert!(dave_cancel.get("request_id").is_none());

    // Dave cannot accept cancelled invite
    send_json(
        &mut dave_ws,
        json!({
            "v": 5,
            "type": "group.invite.respond",
            "request_id": "dave-late",
            "group_id": gid,
            "accepted": true,
        }),
    )
    .await;
    let dave_err = read_frame(&mut dave_ws).await;
    assert_eq!(dave_err["type"], "error");
    assert_eq!(dave_err["code"], "group_unavailable");

    // Bob declines, then accepts when re-invited
    send_json(
        &mut bob_ws,
        json!({
            "v": 5,
            "type": "group.invite.respond",
            "request_id": "bob-dec",
            "group_id": gid,
            "accepted": false,
        }),
    )
    .await;
    assert_eq!(
        read_frame(&mut bob_ws).await["type"],
        "group.invite.declined"
    );
    let alice_decl = read_frame(&mut alice_ws).await;
    assert_eq!(alice_decl["type"], "group.invite.declined");
    assert_eq!(alice_decl["target_id"], format_tacitus_id(bob_doc.id()));

    let bob_sig2 = sign_member(&alice_key, &gid_bytes, &alice_doc, &bob_doc, 2, gname);
    send_json(
        &mut alice_ws,
        group_invite_frame("inv-bob-2", &gid, gname, &alice_doc, &bob_doc, 2, &bob_sig2),
    )
    .await;
    assert_eq!(read_frame(&mut alice_ws).await["type"], "group.invite.sent");
    assert_eq!(
        read_frame(&mut bob_ws).await["type"],
        "group.invite.received"
    );

    send_json(
        &mut bob_ws,
        json!({
            "v": 5,
            "type": "group.invite.respond",
            "request_id": "bob-acc",
            "group_id": gid,
            "accepted": true,
        }),
    )
    .await;
    let bob_state = read_frame(&mut bob_ws).await;
    assert_eq!(bob_state["type"], "group.state");
    assert_eq!(bob_state["request_id"], "bob-acc");
    assert_eq!(bob_state["members"].as_array().unwrap().len(), 2);

    let a_f1 = read_frame(&mut alice_ws).await;
    let a_f2 = read_frame(&mut alice_ws).await;
    assert!(
        [a_f1["type"].as_str(), a_f2["type"].as_str()].contains(&Some("group.invite.accepted"))
            && [a_f1["type"].as_str(), a_f2["type"].as_str()]
                .contains(&Some("group.member.online"))
    );

    // Carol connects later -> receives pending invite automatically on registra
    let (mut carol_ws, _, _) = connect_auth(server.address, "carol", 13, vec![]).await;
    let carol_inv = read_frame(&mut carol_ws).await;
    assert_eq!(carol_inv["type"], "group.invite.received");
    assert_eq!(carol_inv["group_id"], gid);
    send_json(
        &mut carol_ws,
        json!({
            "v": 5,
            "type": "group.invite.respond",
            "request_id": "carol-acc",
            "group_id": gid,
            "accepted": true,
        }),
    )
    .await;
    let carol_state = read_frame(&mut carol_ws).await;
    assert_eq!(carol_state["type"], "group.state");
    assert_eq!(carol_state["members"].as_array().unwrap().len(), 3);
    assert_eq!(read_frame(&mut bob_ws).await["type"], "group.member.online");

    server.stop().await;
}

#[tokio::test]
async fn non_creatore_non_puo_invitare_annullare_rimuovere_o_eliminare() {
    // Given
    let server = TestServer::start().await;
    let (mut alice_ws, alice_key, alice_doc) =
        connect_auth(server.address, "alice", 21, vec![]).await;
    let (mut bob_ws, bob_key, bob_doc) = connect_auth(server.address, "bob", 22, vec![]).await;
    let (_carol_key, carol_doc) = identity_for(23, "carol");

    let gid_bytes = [0x22_u8; 16];
    let gid = format_group_id(&gid_bytes);
    let gname = "Solo Creatore";
    let alice_sig = sign_member(&alice_key, &gid_bytes, &alice_doc, &alice_doc, 1, gname);
    send_json(
        &mut alice_ws,
        group_join_frame("j-a", &gid, gname, &alice_doc, 1, &alice_sig, vec![]),
    )
    .await;
    assert_eq!(read_frame(&mut alice_ws).await["type"], "group.state");

    let bob_sig = sign_member(&alice_key, &gid_bytes, &alice_doc, &bob_doc, 1, gname);
    send_json(
        &mut alice_ws,
        group_invite_frame("i-b", &gid, gname, &alice_doc, &bob_doc, 1, &bob_sig),
    )
    .await;
    assert_eq!(read_frame(&mut alice_ws).await["type"], "group.invite.sent");
    assert_eq!(
        read_frame(&mut bob_ws).await["type"],
        "group.invite.received"
    );
    send_json(
        &mut bob_ws,
        json!({"v": 5, "type": "group.invite.respond", "request_id": "r-b", "group_id": gid, "accepted": true}),
    )
    .await;
    assert_eq!(read_frame(&mut bob_ws).await["type"], "group.state");
    let _ = read_frame(&mut alice_ws).await;
    let _ = read_frame(&mut alice_ws).await;

    // When / Then: non-creator Bob tries creator-only operations
    let forged_carol = sign_member(&bob_key, &gid_bytes, &bob_doc, &carol_doc, 1, gname);
    send_json(
        &mut bob_ws,
        group_invite_frame(
            "bad-inv",
            &gid,
            gname,
            &bob_doc,
            &carol_doc,
            1,
            &forged_carol,
        ),
    )
    .await;
    let err1 = read_frame(&mut bob_ws).await;
    assert_eq!(err1["type"], "error");
    assert_eq!(err1["code"], "invalid_request");

    send_json(
        &mut bob_ws,
        json!({"v": 5, "type": "group.invite.cancel", "request_id": "bad-can", "group_id": gid, "target_id": format_tacitus_id(carol_doc.id())}),
    )
    .await;
    let err2 = read_frame(&mut bob_ws).await;
    assert_eq!(err2["type"], "error");
    assert_eq!(err2["code"], "invalid_request");

    let forged_rev = sign_revoke(&bob_key, &gid_bytes, &bob_doc, &alice_doc, 2);
    send_json(
        &mut bob_ws,
        json!({"v": 5, "type": "group.member.remove", "request_id": "bad-rem", "group_id": gid, "target_id": format_tacitus_id(alice_doc.id()), "epoch": 2, "revocation_signature": forged_rev}),
    )
    .await;
    let err3 = read_frame(&mut bob_ws).await;
    assert_eq!(err3["type"], "error");
    assert_eq!(err3["code"], "invalid_request");

    let forged_dis = sign_dissolve(&bob_key, &gid_bytes, &bob_doc);
    send_json(
        &mut bob_ws,
        json!({"v": 5, "type": "group.delete", "request_id": "bad-del", "group_id": gid, "dissolution_signature": forged_dis}),
    )
    .await;
    let err4 = read_frame(&mut bob_ws).await;
    assert_eq!(err4["type"], "error");
    assert_eq!(err4["code"], "invalid_request");

    // Creator cannot group.leave
    send_json(
        &mut alice_ws,
        json!({"v": 5, "type": "group.leave", "request_id": "bad-leave", "group_id": gid}),
    )
    .await;
    let err5 = read_frame(&mut alice_ws).await;
    assert_eq!(err5["type"], "error");
    assert_eq!(err5["code"], "invalid_request");

    // Non-creator Bob can group.leave
    send_json(
        &mut bob_ws,
        json!({"v": 5, "type": "group.leave", "request_id": "ok-leave", "group_id": gid}),
    )
    .await;
    assert_eq!(read_frame(&mut bob_ws).await["type"], "group.left");
    let left_notif = read_frame(&mut alice_ws).await;
    assert_eq!(left_notif["type"], "group.member.left");
    assert_eq!(left_notif["tacitus_id"], format_tacitus_id(bob_doc.id()));

    server.stop().await;
}

#[tokio::test]
async fn due_membri_online_chattano_senza_creatore_e_terzo_offline_vede_solo_live_al_rientro() {
    // Given
    let server = TestServer::start().await;
    let (mut alice_ws, alice_key, alice_doc) =
        connect_auth(server.address, "alice", 31, vec![]).await;
    let (mut bob_ws, bob_key, bob_doc) = connect_auth(server.address, "bob", 32, vec![]).await;
    let (mut carol_ws, carol_key, carol_doc) =
        connect_auth(server.address, "carol", 33, vec![]).await;

    let gid_bytes = [0x33_u8; 16];
    let gid = format_group_id(&gid_bytes);
    let gname = "IRC Live";
    let alice_sig = sign_member(&alice_key, &gid_bytes, &alice_doc, &alice_doc, 1, gname);
    let bob_sig = sign_member(&alice_key, &gid_bytes, &alice_doc, &bob_doc, 1, gname);
    let carol_sig = sign_member(&alice_key, &gid_bytes, &alice_doc, &carol_doc, 1, gname);

    send_json(
        &mut alice_ws,
        group_join_frame("ja", &gid, gname, &alice_doc, 1, &alice_sig, vec![]),
    )
    .await;
    assert_eq!(read_frame(&mut alice_ws).await["type"], "group.state");
    send_json(
        &mut bob_ws,
        group_join_frame("jb", &gid, gname, &alice_doc, 1, &bob_sig, vec![]),
    )
    .await;
    assert_eq!(read_frame(&mut bob_ws).await["type"], "group.state");
    assert_eq!(
        read_frame(&mut alice_ws).await["type"],
        "group.member.online"
    );
    send_json(
        &mut carol_ws,
        group_join_frame("jc", &gid, gname, &alice_doc, 1, &carol_sig, vec![]),
    )
    .await;
    assert_eq!(read_frame(&mut carol_ws).await["type"], "group.state");
    assert_eq!(
        read_frame(&mut alice_ws).await["type"],
        "group.member.online"
    );
    assert_eq!(read_frame(&mut bob_ws).await["type"], "group.member.online");

    // Creator Alice goes offline
    alice_ws.close(None).await.unwrap();
    assert_eq!(
        read_frame(&mut bob_ws).await["type"],
        "group.member.offline"
    );
    assert_eq!(
        read_frame(&mut carol_ws).await["type"],
        "group.member.offline"
    );

    // When: Bob and Carol establish pairwise SenderKey over group.pairwise.send and exchange E2EE messages
    let (mut bob_pair, mut carol_pair) =
        complete_pairwise_handshake(&bob_key, bob_doc.clone(), &carol_key, carol_doc.clone());
    let mut bob_sender = GroupSenderKey::new(&gid_bytes, bob_doc.id()).unwrap();
    let dist_plain = bob_sender.distribution_json().unwrap();
    let dist_ct = bob_pair
        .encrypt_content(&dist_plain, 1_700_000_000_000)
        .unwrap();

    send_json(
        &mut bob_ws,
        json!({
            "v": 5,
            "type": "group.pairwise.send",
            "request_id": "pw-sk",
            "group_id": gid,
            "to_id": format_tacitus_id(carol_doc.id()),
            "kind": "sender_key",
            "body": dist_ct,
        }),
    )
    .await;
    assert_eq!(read_frame(&mut bob_ws).await["type"], "group.pairwise.sent");
    let pw_recv = read_frame(&mut carol_ws).await;
    assert_eq!(pw_recv["type"], "group.pairwise.received");
    assert_eq!(pw_recv["kind"], "sender_key");
    let decrypted_dist = carol_pair
        .decrypt(pw_recv["body"].as_str().unwrap())
        .unwrap();
    let mut carol_recv_key = GroupReceiverKey::from_distribution_json(
        &gid_bytes,
        bob_doc.id(),
        decrypted_dist.content.as_deref().unwrap(),
    )
    .unwrap();

    let msg_ct = bob_sender
        .encrypt("ciao senza creatore", 1_700_000_000_001)
        .unwrap();
    send_json(
        &mut bob_ws,
        json!({
            "v": 5,
            "type": "group.message.send",
            "request_id": "gm-1",
            "group_id": gid,
            "body": msg_ct,
        }),
    )
    .await;
    assert_eq!(read_frame(&mut bob_ws).await["type"], "group.message.sent");
    let gm_recv = read_frame(&mut carol_ws).await;
    assert_eq!(gm_recv["type"], "group.message.received");
    assert_eq!(gm_recv["from_id"], format_tacitus_id(bob_doc.id()));
    let plain = carol_recv_key
        .decrypt(gm_recv["body"].as_str().unwrap())
        .unwrap();
    assert_eq!(plain.text, "ciao senza creatore");

    // When: Alice reconnects later, she gets live state only (no offline backlog) and receives subsequent messages
    let (mut alice_ws2, _, _) = connect_auth(server.address, "alice", 31, vec![]).await;
    send_json(
        &mut alice_ws2,
        group_join_frame("ja-2", &gid, gname, &alice_doc, 1, &alice_sig, vec![]),
    )
    .await;
    let live_state = read_frame(&mut alice_ws2).await;
    assert_eq!(live_state["type"], "group.state");
    assert_eq!(live_state["members"].as_array().unwrap().len(), 3);
    assert_no_frame(&mut alice_ws2).await;

    assert_eq!(read_frame(&mut bob_ws).await["type"], "group.member.online");
    assert_eq!(
        read_frame(&mut carol_ws).await["type"],
        "group.member.online"
    );

    send_json(
        &mut bob_ws,
        json!({"v": 5, "type": "group.message.send", "request_id": "gm-2", "group_id": gid, "body": "dopo rientro"}),
    )
    .await;
    assert_eq!(read_frame(&mut bob_ws).await["type"], "group.message.sent");
    assert_eq!(read_frame(&mut alice_ws2).await["body"], "dopo rientro");
    assert_eq!(read_frame(&mut carol_ws).await["body"], "dopo rientro");

    server.stop().await;
}

#[tokio::test]
async fn group_pairwise_send_isola_stanza_e_rifiuta_coppie_bloccate() {
    // Given
    let server = TestServer::start().await;
    let (mut carol_ws, carol_key, carol_doc) =
        connect_auth(server.address, "carol", 43, vec![]).await;
    let (mut dave_ws, dave_key, dave_doc) = connect_auth(server.address, "dave", 44, vec![]).await;
    let (_alice_key_unused, alice_doc_peek) = identity_for(41, "alice");
    let (_bob_key_unused, bob_doc_peek) = identity_for(42, "bob");
    let (mut alice_ws, alice_key, alice_doc) = connect_auth(
        server.address,
        "alice",
        41,
        vec![&format_tacitus_id(bob_doc_peek.id())],
    )
    .await;
    let (mut bob_ws, _bob_key, bob_doc) = connect_auth(server.address, "bob", 42, vec![]).await;
    assert_eq!(alice_doc.id(), alice_doc_peek.id());
    assert_eq!(bob_doc.id(), bob_doc_peek.id());

    let g1_bytes = [0x44_u8; 16];
    let g1 = format_group_id(&g1_bytes);
    let g2_bytes = [0x45_u8; 16];
    let g2 = format_group_id(&g2_bytes);

    // Carol creates G1 with Alice, Bob, Carol
    for (ws, req, member_doc) in [
        (&mut carol_ws, "c1", &carol_doc),
        (&mut alice_ws, "a1", &alice_doc),
        (&mut bob_ws, "b1", &bob_doc),
    ] {
        let sig = sign_member(&carol_key, &g1_bytes, &carol_doc, member_doc, 1, "Gruppo 1");
        send_json(
            ws,
            group_join_frame(req, &g1, "Gruppo 1", &carol_doc, 1, &sig, vec![]),
        )
        .await;
        assert_eq!(read_frame(ws).await["type"], "group.state");
    }
    // Drain member.online frames
    let _ = read_frame(&mut carol_ws).await;
    let _ = read_frame(&mut carol_ws).await;
    let _ = read_frame(&mut alice_ws).await;

    // Dave creates G2 with Dave only
    let dave_sig = sign_member(&dave_key, &g2_bytes, &dave_doc, &dave_doc, 1, "Gruppo 2");
    send_json(
        &mut dave_ws,
        group_join_frame("d2", &g2, "Gruppo 2", &dave_doc, 1, &dave_sig, vec![]),
    )
    .await;
    assert_eq!(read_frame(&mut dave_ws).await["type"], "group.state");

    // When / Then:
    // 1. Alice cannot invite blocked Bob to a group Alice creates
    let g3_bytes = [0x46_u8; 16];
    let g3 = format_group_id(&g3_bytes);
    let a_g3_self = sign_member(&alice_key, &g3_bytes, &alice_doc, &alice_doc, 1, "AliceG");
    let a_g3_bob = sign_member(&alice_key, &g3_bytes, &alice_doc, &bob_doc, 1, "AliceG");
    send_json(
        &mut alice_ws,
        group_join_frame("ag3", &g3, "AliceG", &alice_doc, 1, &a_g3_self, vec![]),
    )
    .await;
    assert_eq!(read_frame(&mut alice_ws).await["type"], "group.state");
    send_json(
        &mut alice_ws,
        group_invite_frame("inv-blk", &g3, "AliceG", &alice_doc, &bob_doc, 1, &a_g3_bob),
    )
    .await;
    let blk_inv_err = read_frame(&mut alice_ws).await;
    assert_eq!(blk_inv_err["type"], "error");
    assert_eq!(blk_inv_err["code"], "contact_unavailable");

    // 2. Alice <-> Bob pairwise in G1 is rejected with contact_unavailable
    send_json(
        &mut alice_ws,
        json!({"v": 5, "type": "group.pairwise.send", "request_id": "pw-ab", "group_id": g1, "to_id": format_tacitus_id(bob_doc.id()), "kind": "handshake", "body": "opaque"}),
    )
    .await;
    let err_ab = read_frame(&mut alice_ws).await;
    assert_eq!(err_ab["type"], "error");
    assert_eq!(err_ab["code"], "contact_unavailable");

    send_json(
        &mut bob_ws,
        json!({"v": 5, "type": "group.pairwise.send", "request_id": "pw-ba", "group_id": g1, "to_id": format_tacitus_id(alice_doc.id()), "kind": "handshake", "body": "opaque"}),
    )
    .await;
    let err_ba = read_frame(&mut bob_ws).await;
    assert_eq!(err_ba["type"], "error");
    assert_eq!(err_ba["code"], "contact_unavailable");

    // 3. Alice -> Dave in G1 (Dave not in G1) rejected with contact_unavailable
    send_json(
        &mut alice_ws,
        json!({"v": 5, "type": "group.pairwise.send", "request_id": "pw-ad", "group_id": g1, "to_id": format_tacitus_id(dave_doc.id()), "kind": "handshake", "body": "opaque"}),
    )
    .await;
    let err_ad = read_frame(&mut alice_ws).await;
    assert_eq!(err_ad["type"], "error");
    assert_eq!(err_ad["code"], "contact_unavailable");

    // 4. Dave (not a member of G1) cannot send group.message.send or group.pairwise.send in G1
    send_json(
        &mut dave_ws,
        json!({"v": 5, "type": "group.message.send", "request_id": "dm-1", "group_id": g1, "body": "intrusion"}),
    )
    .await;
    let err_dave = read_frame(&mut dave_ws).await;
    assert_eq!(err_dave["type"], "error");
    assert_eq!(err_dave["code"], "group_unavailable");

    // 5. Non-blocked pair (Alice -> Carol) works normally
    send_json(
        &mut alice_ws,
        json!({"v": 5, "type": "group.pairwise.send", "request_id": "pw-ac", "group_id": g1, "to_id": format_tacitus_id(carol_doc.id()), "kind": "handshake", "body": "ok-pw"}),
    )
    .await;
    assert_eq!(
        read_frame(&mut alice_ws).await["type"],
        "group.pairwise.sent"
    );
    let recv_ac = read_frame(&mut carol_ws).await;
    assert_eq!(recv_ac["type"], "group.pairwise.received");
    assert_eq!(recv_ac["body"], "ok-pw");

    server.stop().await;
}

#[tokio::test]
async fn rimozione_membro_espelle_memorizza_revoca_e_reinvito_con_epoca_maggiore_prevale() {
    // Given
    let server = TestServer::start().await;
    let (mut alice_ws, alice_key, alice_doc) =
        connect_auth(server.address, "alice", 51, vec![]).await;
    let (mut bob_ws, _bob_key, bob_doc) = connect_auth(server.address, "bob", 52, vec![]).await;
    let (mut carol_ws, _carol_key, carol_doc) =
        connect_auth(server.address, "carol", 53, vec![]).await;

    let gid_bytes = [0x55_u8; 16];
    let gid = format_group_id(&gid_bytes);
    let gname = "Revoca Test";
    let alice_sig = sign_member(&alice_key, &gid_bytes, &alice_doc, &alice_doc, 1, gname);
    let bob_sig1 = sign_member(&alice_key, &gid_bytes, &alice_doc, &bob_doc, 1, gname);
    let bob_sig2 = sign_member(&alice_key, &gid_bytes, &alice_doc, &bob_doc, 2, gname);
    let carol_sig = sign_member(&alice_key, &gid_bytes, &alice_doc, &carol_doc, 1, gname);

    send_json(
        &mut alice_ws,
        group_join_frame("ja", &gid, gname, &alice_doc, 1, &alice_sig, vec![]),
    )
    .await;
    assert_eq!(read_frame(&mut alice_ws).await["type"], "group.state");
    send_json(
        &mut bob_ws,
        group_join_frame("jb", &gid, gname, &alice_doc, 1, &bob_sig1, vec![]),
    )
    .await;
    assert_eq!(read_frame(&mut bob_ws).await["type"], "group.state");
    assert_eq!(
        read_frame(&mut alice_ws).await["type"],
        "group.member.online"
    );
    send_json(
        &mut carol_ws,
        group_join_frame("jc", &gid, gname, &alice_doc, 1, &carol_sig, vec![]),
    )
    .await;
    assert_eq!(read_frame(&mut carol_ws).await["type"], "group.state");
    assert_eq!(
        read_frame(&mut alice_ws).await["type"],
        "group.member.online"
    );
    assert_eq!(read_frame(&mut bob_ws).await["type"], "group.member.online");

    // When: Alice revokes Bob at epoch 2
    let rev_sig = sign_revoke(&alice_key, &gid_bytes, &alice_doc, &bob_doc, 2);
    send_json(
        &mut alice_ws,
        json!({
            "v": 5,
            "type": "group.member.remove",
            "request_id": "rem-bob",
            "group_id": gid,
            "target_id": format_tacitus_id(bob_doc.id()),
            "epoch": 2,
            "revocation_signature": rev_sig,
        }),
    )
    .await;
    let rem_a = read_frame(&mut alice_ws).await;
    let rem_c = read_frame(&mut carol_ws).await;
    let rem_b = read_frame(&mut bob_ws).await;
    assert_eq!(rem_a["type"], "group.member.removed");
    assert_eq!(rem_a["request_id"], "rem-bob");
    assert_eq!(rem_c["type"], "group.member.removed");
    assert_eq!(rem_c["revocation_signature"], rev_sig);
    assert_eq!(rem_b["type"], "group.member.removed");
    assert_eq!(rem_b["epoch"], 2);

    // Bob cannot rejoin with epoch 1 or epoch 2
    send_json(
        &mut bob_ws,
        group_join_frame("jb-e1", &gid, gname, &alice_doc, 1, &bob_sig1, vec![]),
    )
    .await;
    assert_eq!(
        read_frame(&mut bob_ws).await["code"],
        "group_member_revoked"
    );

    send_json(
        &mut bob_ws,
        group_join_frame("jb-e2", &gid, gname, &alice_doc, 2, &bob_sig2, vec![]),
    )
    .await;
    assert_eq!(
        read_frame(&mut bob_ws).await["code"],
        "group_member_revoked"
    );

    // Alice re-invites Bob with member_epoch = 3 -> overrides revocation
    let bob_sig3 = sign_member(&alice_key, &gid_bytes, &alice_doc, &bob_doc, 3, gname);
    send_json(
        &mut alice_ws,
        group_invite_frame("reinv-b", &gid, gname, &alice_doc, &bob_doc, 3, &bob_sig3),
    )
    .await;
    assert_eq!(read_frame(&mut alice_ws).await["type"], "group.invite.sent");
    assert_eq!(
        read_frame(&mut bob_ws).await["type"],
        "group.invite.received"
    );

    send_json(
        &mut bob_ws,
        json!({"v": 5, "type": "group.invite.respond", "request_id": "acc-3", "group_id": gid, "accepted": true}),
    )
    .await;
    let bob_state = read_frame(&mut bob_ws).await;
    assert_eq!(bob_state["type"], "group.state");
    assert_eq!(bob_state["members"].as_array().unwrap().len(), 3);
    assert_eq!(bob_state["revocations"].as_array().unwrap().len(), 1);

    // And Bob reconnecting later with epoch 3 succeeds
    bob_ws.close(None).await.unwrap();
    let _ = read_frame(&mut alice_ws).await;
    let _ = read_frame(&mut alice_ws).await;
    let _ = read_frame(&mut alice_ws).await;
    let (mut bob_ws2, _, _) = connect_auth(server.address, "bob", 52, vec![]).await;
    send_json(
        &mut bob_ws2,
        group_join_frame("jb-e3", &gid, gname, &alice_doc, 3, &bob_sig3, vec![]),
    )
    .await;
    assert_eq!(read_frame(&mut bob_ws2).await["type"], "group.state");

    server.stop().await;
}

#[tokio::test]
async fn eliminazione_gruppo_notifica_dissolved_annulla_inviti_e_blocca_rientro() {
    // Given
    let server = TestServer::start().await;
    let (mut alice_ws, alice_key, alice_doc) =
        connect_auth(server.address, "alice", 61, vec![]).await;
    let (mut bob_ws, _bob_key, bob_doc) = connect_auth(server.address, "bob", 62, vec![]).await;
    let (mut carol_ws, _carol_key, carol_doc) =
        connect_auth(server.address, "carol", 63, vec![]).await;
    let (mut dave_ws, _dave_key, dave_doc) = connect_auth(server.address, "dave", 64, vec![]).await;

    let gid_bytes = [0x66_u8; 16];
    let gid = format_group_id(&gid_bytes);
    let gname = "Scioglimento";
    let alice_sig = sign_member(&alice_key, &gid_bytes, &alice_doc, &alice_doc, 1, gname);
    let bob_sig = sign_member(&alice_key, &gid_bytes, &alice_doc, &bob_doc, 1, gname);
    let carol_sig = sign_member(&alice_key, &gid_bytes, &alice_doc, &carol_doc, 1, gname);
    let dave_sig = sign_member(&alice_key, &gid_bytes, &alice_doc, &dave_doc, 1, gname);

    send_json(
        &mut alice_ws,
        group_join_frame("ja", &gid, gname, &alice_doc, 1, &alice_sig, vec![]),
    )
    .await;
    assert_eq!(read_frame(&mut alice_ws).await["type"], "group.state");
    send_json(
        &mut bob_ws,
        group_join_frame("jb", &gid, gname, &alice_doc, 1, &bob_sig, vec![]),
    )
    .await;
    assert_eq!(read_frame(&mut bob_ws).await["type"], "group.state");
    assert_eq!(
        read_frame(&mut alice_ws).await["type"],
        "group.member.online"
    );

    // Carol has pending invite
    send_json(
        &mut alice_ws,
        group_invite_frame("ic", &gid, gname, &alice_doc, &carol_doc, 1, &carol_sig),
    )
    .await;
    assert_eq!(read_frame(&mut alice_ws).await["type"], "group.invite.sent");
    assert_eq!(
        read_frame(&mut carol_ws).await["type"],
        "group.invite.received"
    );

    // When: Alice dissolves the group
    let dissolve_sig = sign_dissolve(&alice_key, &gid_bytes, &alice_doc);
    send_json(
        &mut alice_ws,
        json!({
            "v": 5,
            "type": "group.delete",
            "request_id": "del-1",
            "group_id": gid,
            "dissolution_signature": dissolve_sig,
        }),
    )
    .await;

    // Then: Alice gets group.deleted, Bob gets group.dissolved, Carol gets group.invite.cancelled
    let del_ack = read_frame(&mut alice_ws).await;
    assert_eq!(del_ack["type"], "group.deleted");
    assert_eq!(del_ack["request_id"], "del-1");

    let bob_dis = read_frame(&mut bob_ws).await;
    assert_eq!(bob_dis["type"], "group.dissolved");
    assert_eq!(bob_dis["group_id"], gid);
    assert_eq!(bob_dis["dissolution_signature"], dissolve_sig);

    let carol_can = read_frame(&mut carol_ws).await;
    assert_eq!(carol_can["type"], "group.invite.cancelled");
    assert_eq!(carol_can["group_id"], gid);

    // Offline/new member Dave attempting group.join gets group_dissolved
    send_json(
        &mut dave_ws,
        group_join_frame("jd", &gid, gname, &alice_doc, 1, &dave_sig, vec![]),
    )
    .await;
    let dave_err = read_frame(&mut dave_ws).await;
    assert_eq!(dave_err["type"], "error");
    assert_eq!(dave_err["code"], "group_dissolved");

    server.stop().await;
}

#[tokio::test]
async fn limiti_gruppi_membri_e_inviti_pendenti_sono_rispettati() {
    // Given
    let server = TestServer::start().await;
    let (mut alice_ws, alice_key, alice_doc) =
        connect_auth(server.address, "alice", 71, vec![]).await;

    // 1. Max 16 active groups per identity
    for i in 0_u8..16 {
        let gid_bytes = [0x80 + i; 16];
        let gid = format_group_id(&gid_bytes);
        let sig = sign_member(&alice_key, &gid_bytes, &alice_doc, &alice_doc, 1, "Gruppo");
        send_json(
            &mut alice_ws,
            group_join_frame(
                &format!("g-{i}"),
                &gid,
                "Gruppo",
                &alice_doc,
                1,
                &sig,
                vec![],
            ),
        )
        .await;
        assert_eq!(read_frame(&mut alice_ws).await["type"], "group.state");
    }
    let gid_17_bytes = [0x99_u8; 16];
    let gid_17 = format_group_id(&gid_17_bytes);
    let sig_17 = sign_member(
        &alice_key,
        &gid_17_bytes,
        &alice_doc,
        &alice_doc,
        1,
        "Gruppo",
    );
    send_json(
        &mut alice_ws,
        group_join_frame("g-17", &gid_17, "Gruppo", &alice_doc, 1, &sig_17, vec![]),
    )
    .await;
    let err_17 = read_frame(&mut alice_ws).await;
    assert_eq!(err_17["type"], "error");
    assert_eq!(err_17["code"], "too_many_groups");

    // 2. Max 32 pending invites per group (using group 0x80 where Alice is creator)
    let first_gid_bytes = [0x80_u8; 16];
    let first_gid = format_group_id(&first_gid_bytes);
    for i in 1_u8..=32 {
        let (_, target_doc) = identity_for(100 + i, &format!("u_{i}"));
        let sig = sign_member(
            &alice_key,
            &first_gid_bytes,
            &alice_doc,
            &target_doc,
            1,
            "Gruppo",
        );
        send_json(
            &mut alice_ws,
            group_invite_frame(
                &format!("inv-{i}"),
                &first_gid,
                "Gruppo",
                &alice_doc,
                &target_doc,
                1,
                &sig,
            ),
        )
        .await;
        assert_eq!(read_frame(&mut alice_ws).await["type"], "group.invite.sent");
    }
    let (_, extra_target) = identity_for(140, "u_33");
    let sig_33 = sign_member(
        &alice_key,
        &first_gid_bytes,
        &alice_doc,
        &extra_target,
        1,
        "Gruppo",
    );
    send_json(
        &mut alice_ws,
        group_invite_frame(
            "inv-33",
            &first_gid,
            "Gruppo",
            &alice_doc,
            &extra_target,
            1,
            &sig_33,
        ),
    )
    .await;
    let err_inv = read_frame(&mut alice_ws).await;
    assert_eq!(err_inv["type"], "error");
    assert_eq!(err_inv["code"], "too_many_groups");

    // 3. Max 32 members per group (fresh server to stay within 64 connections/IP)
    server.stop().await;
    let server2 = TestServer::start().await;
    let (creator_key, creator_doc) = identity_for(150, "creator");
    let full_gid_bytes = [0xA0_u8; 16];
    let full_gid = format_group_id(&full_gid_bytes);
    let mut member_sockets = Vec::new();
    for i in 0_u8..32 {
        let (mut ws, _, doc) =
            connect_auth(server2.address, &format!("m_{i}"), 151 + i, vec![]).await;
        let sig = sign_member(
            &creator_key,
            &full_gid_bytes,
            &creator_doc,
            &doc,
            1,
            "Pieno",
        );
        send_json(
            &mut ws,
            group_join_frame(
                &format!("jm-{i}"),
                &full_gid,
                "Pieno",
                &creator_doc,
                1,
                &sig,
                vec![],
            ),
        )
        .await;
        assert_eq!(read_frame(&mut ws).await["type"], "group.state");
        member_sockets.push(ws);
    }
    let (mut ws_33, _, doc_33) = connect_auth(server2.address, "m_33", 200, vec![]).await;
    let sig_m33 = sign_member(
        &creator_key,
        &full_gid_bytes,
        &creator_doc,
        &doc_33,
        1,
        "Pieno",
    );
    send_json(
        &mut ws_33,
        group_join_frame(
            "jm-33",
            &full_gid,
            "Pieno",
            &creator_doc,
            1,
            &sig_m33,
            vec![],
        ),
    )
    .await;
    let err_m33 = read_frame(&mut ws_33).await;
    assert_eq!(err_m33["type"], "error");
    assert_eq!(err_m33["code"], "group_unavailable");

    drop(member_sockets);
    server2.stop().await;
}

#[tokio::test]
async fn scadenza_sessione_creatore_droppa_inviti_e_instradamento_multiplo_isola_peer_lenti() {
    // Given
    let (relay, actor) = avvia_relay_actor(64);
    let (alice_key, alice_doc) = identity_for(211, "alice");
    let (_bob_key, bob_doc) = identity_for(212, "bob");
    let (_carol_key, carol_doc) = identity_for(213, "carol");
    let (_dave_key, dave_doc) = identity_for(214, "dave");
    let (_eve_key, eve_doc) = identity_for(215, "eve");

    let alice_id = TacitusId::from_bytes(*alice_doc.id());
    let bob_id = TacitusId::from_bytes(*bob_doc.id());
    let carol_id = TacitusId::from_bytes(*carol_doc.id());
    let dave_id = TacitusId::from_bytes(*dave_doc.id());
    let eve_id = TacitusId::from_bytes(*eve_doc.id());

    let alice_auth = IdentitaAutenticata::new(
        alice_id.clone(),
        alice_doc.nickname().to_owned(),
        alice_doc.public_key().to_vec(),
    )
    .unwrap();
    let bob_auth = IdentitaAutenticata::new(
        bob_id.clone(),
        bob_doc.nickname().to_owned(),
        bob_doc.public_key().to_vec(),
    )
    .unwrap();
    let carol_auth = IdentitaAutenticata::new(
        carol_id.clone(),
        carol_doc.nickname().to_owned(),
        carol_doc.public_key().to_vec(),
    )
    .unwrap();
    let dave_auth = IdentitaAutenticata::new(
        dave_id.clone(),
        dave_doc.nickname().to_owned(),
        dave_doc.public_key().to_vec(),
    )
    .unwrap();
    let eve_auth = IdentitaAutenticata::new(
        eve_id.clone(),
        eve_doc.nickname().to_owned(),
        eve_doc.public_key().to_vec(),
    )
    .unwrap();

    let s_alice = SessionId::new("s-alice").unwrap();
    let s_bob = SessionId::new("s-bob").unwrap();
    let s_carol = SessionId::new("s-carol").unwrap();
    let s_eve = SessionId::new("s-eve").unwrap();
    let (d_alice, mut rx_alice) = nuovo_canale_sessione(s_alice.clone(), 16);
    let (d_bob, mut rx_bob) = nuovo_canale_sessione(s_bob.clone(), 1);
    let (d_carol, mut rx_carol) = nuovo_canale_sessione(s_carol.clone(), 16);
    let (d_eve, mut rx_eve) = nuovo_canale_sessione(s_eve.clone(), 16);

    for (id, sess, dest) in [
        (alice_auth.clone(), s_alice.clone(), d_alice),
        (bob_auth, s_bob.clone(), d_bob),
        (carol_auth, s_carol.clone(), d_carol),
        (eve_auth, s_eve.clone(), d_eve),
    ] {
        relay
            .registra(RegistrazioneSessione {
                identita: id,
                sessione: sess,
                blocchi: vec![],
                features: vec!["groups".to_owned()],
                destinatario: dest,
            })
            .await
            .unwrap();
    }
    let _ = rx_alice.eventi.recv().await.unwrap();
    let _ = rx_carol.eventi.recv().await.unwrap();
    let _ = rx_eve.eventi.recv().await.unwrap();

    let gid_bytes = [0xC0_u8; 16];
    let gid = GroupId::from_bytes(gid_bytes);
    let sig_a = URL_SAFE_NO_PAD
        .decode(sign_member(
            &alice_key,
            &gid_bytes,
            &alice_doc,
            &alice_doc,
            1,
            "ActorTest",
        ))
        .unwrap();
    let sig_b = URL_SAFE_NO_PAD
        .decode(sign_member(
            &alice_key,
            &gid_bytes,
            &alice_doc,
            &bob_doc,
            1,
            "ActorTest",
        ))
        .unwrap();
    let sig_c = URL_SAFE_NO_PAD
        .decode(sign_member(
            &alice_key,
            &gid_bytes,
            &alice_doc,
            &carol_doc,
            1,
            "ActorTest",
        ))
        .unwrap();
    let sig_d = URL_SAFE_NO_PAD
        .decode(sign_member(
            &alice_key,
            &gid_bytes,
            &alice_doc,
            &dave_doc,
            1,
            "ActorTest",
        ))
        .unwrap();
    let sig_e = URL_SAFE_NO_PAD
        .decode(sign_member(
            &alice_key,
            &gid_bytes,
            &alice_doc,
            &eve_doc,
            1,
            "ActorTest",
        ))
        .unwrap();

    // Drain Bob after each join so his 1-slot mailbox stays open until Alice rejoins on s_alice_2
    let _ = rx_bob.eventi.recv().await.unwrap();
    for (sess, req, sig) in [
        (s_alice.clone(), "ja", sig_a.clone()),
        (s_bob.clone(), "jb", sig_b),
        (s_carol.clone(), "jc", sig_c),
    ] {
        relay
            .esegui(ComandoRelay::UniscitiAlGruppo {
                sessione: sess,
                richiesta: RichiestaId::new(req).unwrap(),
                group_id: gid.clone(),
                nome: tacitus_backend::domain::gruppi::NomeGruppo::parse("ActorTest").unwrap(),
                creatore_id: alice_id.clone(),
                creatore_nickname: alice_doc.nickname().to_owned(),
                creatore_identity_nickname: None,
                creatore_chiave_pubblica: alice_doc.public_key().to_vec(),
                epoca: 1,
                firma: sig,
                revoche: vec![],
            })
            .await
            .unwrap();
        while rx_bob.eventi.try_recv().is_ok() {}
    }
    while rx_alice.eventi.try_recv().is_ok() {}
    while rx_bob.eventi.try_recv().is_ok() {}
    while rx_carol.eventi.try_recv().is_ok() {}

    // Send invite to offline Dave and online Eve
    relay
        .esegui(ComandoRelay::InviaInvitoGruppo {
            sessione: s_alice.clone(),
            richiesta: RichiestaId::new("inv-d").unwrap(),
            group_id: gid.clone(),
            nome: tacitus_backend::domain::gruppi::NomeGruppo::parse("ActorTest").unwrap(),
            destinatario: dave_id.clone(),
            creatore_nickname: alice_doc.nickname().to_owned(),
            creatore_identity_nickname: None,
            creatore_chiave_pubblica: alice_doc.public_key().to_vec(),
            epoca: 1,
            firma: sig_d,
        })
        .await
        .unwrap();
    let _ = rx_alice.eventi.recv().await.unwrap();
    relay
        .esegui(ComandoRelay::InviaInvitoGruppo {
            sessione: s_alice.clone(),
            richiesta: RichiestaId::new("inv-e").unwrap(),
            group_id: gid.clone(),
            nome: tacitus_backend::domain::gruppi::NomeGruppo::parse("ActorTest").unwrap(),
            destinatario: eve_id.clone(),
            creatore_nickname: alice_doc.nickname().to_owned(),
            creatore_identity_nickname: None,
            creatore_chiave_pubblica: alice_doc.public_key().to_vec(),
            epoca: 1,
            firma: sig_e,
        })
        .await
        .unwrap();
    let _ = rx_alice.eventi.recv().await.unwrap();
    assert!(matches!(
        rx_eve.eventi.recv().await,
        Some(EventoSessione::InvitoGruppoRicevuto { group_id, .. }) if group_id == gid
    ));

    // Alice replaces active session with s_alice_2 -> Carol & Bob see MembroGruppoOffline(alice)
    let s_alice_2 = SessionId::new("s-alice-2").unwrap();
    let (d_alice_2, mut rx_alice_2) = nuovo_canale_sessione(s_alice_2.clone(), 16);
    relay
        .registra(RegistrazioneSessione {
            identita: alice_auth,
            sessione: s_alice_2.clone(),
            blocchi: vec![],
            features: vec!["groups".to_owned()],
            destinatario: d_alice_2,
        })
        .await
        .unwrap();
    assert_eq!(
        *rx_alice.chiusura.borrow(),
        Some(MotivoChiusura::SessioneSostituita)
    );
    let _ = rx_alice_2.eventi.recv().await.unwrap();
    let mut carol_events = Vec::new();
    while let Ok(ev) = rx_carol.eventi.try_recv() {
        carol_events.push(ev);
    }
    assert!(carol_events.iter().any(|ev| matches!(
        ev,
        EventoSessione::MembroGruppoOffline { group_id, tacitus_id, .. }
            if group_id == &gid && tacitus_id == &alice_id
    )));
    // Drain MembroGruppoOffline(alice) from Bob's 1-slot mailbox before ja-2 fills it
    let _ = rx_bob.eventi.recv().await.unwrap();

    // Alice rejoins on s_alice_2 (which fills Bob's 1-slot mailbox with MembroGruppoOnline(alice))
    relay
        .esegui(ComandoRelay::UniscitiAlGruppo {
            sessione: s_alice_2.clone(),
            richiesta: RichiestaId::new("ja-2").unwrap(),
            group_id: gid.clone(),
            nome: tacitus_backend::domain::gruppi::NomeGruppo::parse("ActorTest").unwrap(),
            creatore_id: alice_id.clone(),
            creatore_nickname: alice_doc.nickname().to_owned(),
            creatore_identity_nickname: None,
            creatore_chiave_pubblica: alice_doc.public_key().to_vec(),
            epoca: 1,
            firma: sig_a,
            revoche: vec![],
        })
        .await
        .unwrap();
    let _ = rx_alice_2.eventi.recv().await.unwrap();
    let _ = rx_carol.eventi.recv().await.unwrap();

    // Now Bob's 1-slot mailbox is FULL -> InstradamentoMultiplo hits MailboxPiena on Bob, evicts Bob, and STILL delivers to Carol and Alice!
    let fanout_res = relay
        .esegui(ComandoRelay::InstradaMessaggioGruppo {
            sessione: s_alice_2.clone(),
            richiesta: RichiestaId::new("gm-fan").unwrap(),
            group_id: gid.clone(),
            corpo: CorpoCifrato::new("hello-carol").unwrap(),
        })
        .await;
    assert_eq!(fanout_res, Ok(()));
    assert_eq!(
        *rx_bob.chiusura.borrow(),
        Some(MotivoChiusura::SessioneLenta)
    );
    let mut alice2_events = Vec::new();
    while let Ok(ev) = rx_alice_2.eventi.try_recv() {
        alice2_events.push(ev);
    }
    assert!(alice2_events.iter().any(|ev| matches!(
        ev,
        EventoSessione::MessaggioGruppoInviato { group_id, .. } if group_id == &gid
    )));
    assert!(alice2_events.iter().any(|ev| matches!(
        ev,
        EventoSessione::MembroGruppoOffline { group_id, tacitus_id, .. } if group_id == &gid && tacitus_id == &bob_id
    )));
    let mut carol_fanout = Vec::new();
    while let Ok(ev) = rx_carol.eventi.try_recv() {
        carol_fanout.push(ev);
    }
    assert!(carol_fanout.iter().any(|ev| matches!(
        ev,
        EventoSessione::MessaggioGruppoRicevuto { group_id, .. } if group_id == &gid
    )));
    assert!(carol_fanout.iter().any(|ev| matches!(
        ev,
        EventoSessione::MembroGruppoOffline { group_id, tacitus_id, .. } if group_id == &gid && tacitus_id == &bob_id
    )));

    // When Alice disconnects and her session expires, Dave's and Eve's pending invites are dropped
    relay
        .esegui(ComandoRelay::Disconnetti {
            sessione: s_alice_2.clone(),
        })
        .await
        .unwrap();
    relay
        .esegui(ComandoRelay::ScadenzaSessione {
            identita: alice_id,
            sessione: s_alice_2,
        })
        .await
        .unwrap();
    assert!(matches!(
        rx_eve.eventi.try_recv(),
        Ok(EventoSessione::InvitoGruppoAnnullato {
            richiesta: None,
            group_id,
            destinatario,
        }) if group_id == gid && destinatario == eve_id
    ));

    let s_dave = SessionId::new("s-dave").unwrap();
    let (d_dave, mut rx_dave) = nuovo_canale_sessione(s_dave.clone(), 16);
    relay
        .registra(RegistrazioneSessione {
            identita: dave_auth,
            sessione: s_dave,
            blocchi: vec![],
            features: vec![],
            destinatario: d_dave,
        })
        .await
        .unwrap();
    assert!(matches!(
        rx_dave.eventi.recv().await,
        Some(EventoSessione::AutenticazioneCompletata { .. })
    ));
    assert!(rx_dave.eventi.try_recv().is_err());

    relay.arresta().await.unwrap();
    actor.await.unwrap();
}

#[tokio::test]
async fn group_join_propaga_revoche_con_creatore_offline_e_blocchi_filtrano_inviti() {
    // Given
    let server = TestServer::start().await;
    let (alice_key, alice_doc) = identity_for(221, "alice");
    let (mut bob_ws, _bob_key, bob_doc) = connect_auth(server.address, "bob", 222, vec![]).await;
    let (mut carol_ws, _carol_key, carol_doc) =
        connect_auth(server.address, "carol", 223, vec![]).await;

    let gid_bytes = [0xD0_u8; 16];
    let gid = format_group_id(&gid_bytes);
    let gname = "Propaga Revoca";
    let bob_sig = sign_member(&alice_key, &gid_bytes, &alice_doc, &bob_doc, 1, gname);
    let carol_sig = sign_member(&alice_key, &gid_bytes, &alice_doc, &carol_doc, 1, gname);
    let rev_bob = sign_revoke(&alice_key, &gid_bytes, &alice_doc, &bob_doc, 2);

    // Bob joins first while Creator Alice is offline
    send_json(
        &mut bob_ws,
        group_join_frame("jb-first", &gid, gname, &alice_doc, 1, &bob_sig, vec![]),
    )
    .await;
    assert_eq!(read_frame(&mut bob_ws).await["type"], "group.state");

    // When: Carol joins carrying Creator-signed revocation against Bob -> Bob is evicted immediately
    send_json(
        &mut carol_ws,
        group_join_frame(
            "jc-rev",
            &gid,
            gname,
            &alice_doc,
            1,
            &carol_sig,
            vec![json!({
                "target_id": format_tacitus_id(bob_doc.id()),
                "epoch": 2,
                "revocation_signature": rev_bob,
            })],
        ),
    )
    .await;
    let carol_state = read_frame(&mut carol_ws).await;
    assert_eq!(carol_state["type"], "group.state");
    assert_eq!(carol_state["revocations"].as_array().unwrap().len(), 1);
    let bob_kicked = read_frame(&mut bob_ws).await;
    assert_eq!(bob_kicked["type"], "group.member.removed");
    assert_eq!(bob_kicked["target_id"], format_tacitus_id(bob_doc.id()));

    // And Bob cannot rejoin with epoch 1
    send_json(
        &mut bob_ws,
        group_join_frame("jb-again", &gid, gname, &alice_doc, 1, &bob_sig, vec![]),
    )
    .await;
    assert_eq!(
        read_frame(&mut bob_ws).await["code"],
        "group_member_revoked"
    );

    // And when Alice invites Dave (offline), then Dave connects blocking Alice, Dave receives NO group.invite.received
    let (mut alice_ws, _, _) = connect_auth(server.address, "alice", 221, vec![]).await;
    let (_dave_key, dave_doc) = identity_for(224, "dave");
    let gid2_bytes = [0xD1_u8; 16];
    let gid2 = format_group_id(&gid2_bytes);
    let dave_sig = sign_member(
        &alice_key,
        &gid2_bytes,
        &alice_doc,
        &dave_doc,
        1,
        "Blocco Invite",
    );
    send_json(
        &mut alice_ws,
        group_invite_frame(
            "inv-dave-blk",
            &gid2,
            "Blocco Invite",
            &alice_doc,
            &dave_doc,
            1,
            &dave_sig,
        ),
    )
    .await;
    assert_eq!(read_frame(&mut alice_ws).await["type"], "group.invite.sent");

    let (mut dave_ws, _, _) = connect_auth(
        server.address,
        "dave",
        224,
        vec![&format_tacitus_id(alice_doc.id())],
    )
    .await;
    assert_no_frame(&mut dave_ws).await;

    server.stop().await;
}

#[test]
fn parse_frame_client_valida_campi_dei_frame_gruppo() {
    use tacitus_backend::infrastructure::wire::{ErroreFrame, parse_frame_client};

    let gid = format_group_id(&[0x01_u8; 16]);
    let tid = format_tacitus_id(&[0x02_u8; 16]);

    // Unknown field rejected
    let extra = json!({
        "v": 5,
        "type": "group.leave",
        "request_id": "r1",
        "group_id": gid,
        "extra": true,
    })
    .to_string();
    assert_eq!(parse_frame_client(&extra), Err(ErroreFrame::NonValido));

    // Invalid group_id rejected
    let bad_gid = json!({
        "v": 5,
        "type": "group.leave",
        "request_id": "r1",
        "group_id": "not-a-group",
    })
    .to_string();
    assert_eq!(parse_frame_client(&bad_gid), Err(ErroreFrame::NonValido));

    // Empty body vs oversized body in group.message.send
    let empty_body = json!({
        "v": 5,
        "type": "group.message.send",
        "request_id": "r1",
        "group_id": gid,
        "body": "",
    })
    .to_string();
    assert_eq!(parse_frame_client(&empty_body), Err(ErroreFrame::NonValido));

    let large_body = json!({
        "v": 5,
        "type": "group.message.send",
        "request_id": "r1",
        "group_id": gid,
        "body": "a".repeat(64 * 1024 + 1),
    })
    .to_string();
    assert_eq!(
        parse_frame_client(&large_body),
        Err(ErroreFrame::DatiTroppoGrandi)
    );

    // Invalid kind in group.pairwise.send
    let bad_kind = json!({
        "v": 5,
        "type": "group.pairwise.send",
        "request_id": "r1",
        "group_id": gid,
        "to_id": tid,
        "kind": "unknown",
        "body": "opaque",
    })
    .to_string();
    assert_eq!(parse_frame_client(&bad_kind), Err(ErroreFrame::NonValido));

    // Valid group.pairwise.send with sender_key
    let ok_pw = json!({
        "v": 5,
        "type": "group.pairwise.send",
        "request_id": "r1",
        "group_id": gid,
        "to_id": tid,
        "kind": "sender_key",
        "body": "opaque",
    })
    .to_string();
    assert!(parse_frame_client(&ok_pw).is_ok());
}

#[tokio::test]
async fn non_creatore_non_puo_avvelenare_o_sciogliere_gruppo_sconosciuto_o_offline() {
    // Given
    let server = TestServer::start().await;
    let (mut alice_ws, alice_key, alice_doc) =
        connect_auth(server.address, "alice", 231, vec![]).await;
    let (mut bob_ws, bob_key, bob_doc) = connect_auth(server.address, "bob", 232, vec![]).await;

    let gid_bytes = [0xE1_u8; 16];
    let gid = format_group_id(&gid_bytes);
    let gname = "Stanza Sicura";

    // When: Attacker Bob attempts group.delete on Alice's group_id BEFORE Alice joins (room absent in RAM)
    let bob_forged_dissolve = sign_dissolve(&bob_key, &gid_bytes, &bob_doc);
    send_json(
        &mut bob_ws,
        json!({
            "v": 5,
            "type": "group.delete",
            "request_id": "poison-1",
            "group_id": gid,
            "dissolution_signature": bob_forged_dissolve,
        }),
    )
    .await;
    let bob_err = read_frame(&mut bob_ws).await;
    assert_eq!(bob_err["type"], "error");
    assert_eq!(bob_err["code"], "group_unavailable");

    // Then: Real creator Alice can still join cleanly without group_dissolved
    let alice_sig = sign_member(&alice_key, &gid_bytes, &alice_doc, &alice_doc, 1, gname);
    send_json(
        &mut alice_ws,
        group_join_frame("alice-j", &gid, gname, &alice_doc, 1, &alice_sig, vec![]),
    )
    .await;
    let state = read_frame(&mut alice_ws).await;
    assert_eq!(state["type"], "group.state");
    assert_eq!(state["group_id"], gid);

    // And after Alice dissolves, Bob attempting group.delete gets invalid_request (cannot overwrite tombstone)
    let alice_dis = sign_dissolve(&alice_key, &gid_bytes, &alice_doc);
    send_json(
        &mut alice_ws,
        json!({
            "v": 5,
            "type": "group.delete",
            "request_id": "alice-del",
            "group_id": gid,
            "dissolution_signature": alice_dis,
        }),
    )
    .await;
    assert_eq!(read_frame(&mut alice_ws).await["type"], "group.deleted");
    send_json(
        &mut bob_ws,
        json!({
            "v": 5,
            "type": "group.delete",
            "request_id": "poison-2",
            "group_id": gid,
            "dissolution_signature": bob_forged_dissolve,
        }),
    )
    .await;
    assert_eq!(read_frame(&mut bob_ws).await["code"], "invalid_request");

    server.stop().await;
}

#[test]
fn una_identita_non_puo_evictare_il_tombstone_di_un_altra_identita() {
    use tacitus_backend::application::relay::{ErroreRelay, Relay};
    use tacitus_backend::domain::gruppi::NomeGruppo;

    // Given
    let mut relay = Relay::default();
    let (alice_key, alice_doc) = identity_for(241, "alice");
    let (bob_key, bob_doc) = identity_for(242, "bob");
    let alice_id = TacitusId::from_bytes(*alice_doc.id());
    let bob_id = TacitusId::from_bytes(*bob_doc.id());
    let s_alice = SessionId::new("s-alice-tomb").unwrap();
    let s_bob = SessionId::new("s-bob-tomb").unwrap();

    relay
        .registra(
            IdentitaAutenticata::new(
                alice_id.clone(),
                alice_doc.nickname().to_owned(),
                alice_doc.public_key().to_vec(),
            )
            .unwrap(),
            s_alice.clone(),
            vec![],
            vec![],
        )
        .unwrap();
    relay
        .registra(
            IdentitaAutenticata::new(
                bob_id.clone(),
                bob_doc.nickname().to_owned(),
                bob_doc.public_key().to_vec(),
            )
            .unwrap(),
            s_bob.clone(),
            vec![],
            vec![],
        )
        .unwrap();

    // Alice creates and dissolves G_A
    let gid_a_bytes = [0xF0_u8; 16];
    let gid_a = GroupId::from_bytes(gid_a_bytes);
    let sig_a_join = URL_SAFE_NO_PAD
        .decode(sign_member(
            &alice_key,
            &gid_a_bytes,
            &alice_doc,
            &alice_doc,
            1,
            "AliceRoom",
        ))
        .unwrap();
    let sig_a_dis = URL_SAFE_NO_PAD
        .decode(sign_dissolve(&alice_key, &gid_a_bytes, &alice_doc))
        .unwrap();
    relay
        .esegui(ComandoRelay::UniscitiAlGruppo {
            sessione: s_alice.clone(),
            richiesta: RichiestaId::new("ja").unwrap(),
            group_id: gid_a.clone(),
            nome: NomeGruppo::parse("AliceRoom").unwrap(),
            creatore_id: alice_id.clone(),
            creatore_nickname: alice_doc.nickname().to_owned(),
            creatore_identity_nickname: None,
            creatore_chiave_pubblica: alice_doc.public_key().to_vec(),
            epoca: 1,
            firma: sig_a_join.clone(),
            revoche: vec![],
        })
        .unwrap();
    relay
        .esegui(ComandoRelay::EliminaGruppo {
            sessione: s_alice.clone(),
            richiesta: RichiestaId::new("da").unwrap(),
            group_id: gid_a.clone(),
            firma: sig_a_dis.clone(),
        })
        .unwrap();
    assert_eq!(
        relay.firma_scioglimento(&gid_a, &alice_id),
        Some(sig_a_dis.as_slice())
    );

    // When: Attacker Bob creates and dissolves 1,100 groups (far exceeding 64 per-identity and 1,024)
    for i in 0_u32..1_100 {
        let mut gid_b_bytes = [0_u8; 16];
        gid_b_bytes[0..4].copy_from_slice(&i.to_be_bytes());
        gid_b_bytes[15] = 0x5A;
        let gid_b = GroupId::from_bytes(gid_b_bytes);
        let sig_b_join = URL_SAFE_NO_PAD
            .decode(sign_member(
                &bob_key,
                &gid_b_bytes,
                &bob_doc,
                &bob_doc,
                1,
                "SpamRoom",
            ))
            .unwrap();
        let sig_b_dis = URL_SAFE_NO_PAD
            .decode(sign_dissolve(&bob_key, &gid_b_bytes, &bob_doc))
            .unwrap();
        relay
            .esegui(ComandoRelay::UniscitiAlGruppo {
                sessione: s_bob.clone(),
                richiesta: RichiestaId::new(format!("jb-{i}")).unwrap(),
                group_id: gid_b.clone(),
                nome: NomeGruppo::parse("SpamRoom").unwrap(),
                creatore_id: bob_id.clone(),
                creatore_nickname: bob_doc.nickname().to_owned(),
                creatore_identity_nickname: None,
                creatore_chiave_pubblica: bob_doc.public_key().to_vec(),
                epoca: 1,
                firma: sig_b_join,
                revoche: vec![],
            })
            .unwrap();
        relay
            .esegui(ComandoRelay::EliminaGruppo {
                sessione: s_bob.clone(),
                richiesta: RichiestaId::new(format!("db-{i}")).unwrap(),
                group_id: gid_b,
                firma: sig_b_dis,
            })
            .unwrap();
    }

    // Then: Alice's tombstone and signature are still intact, and Bob's earliest tombstones were evicted
    assert_eq!(
        relay.firma_scioglimento(&gid_a, &alice_id),
        Some(sig_a_dis.as_slice())
    );
    let mut first_bob_gid = [0_u8; 16];
    first_bob_gid[15] = 0x5A;
    assert_eq!(
        relay.firma_scioglimento(&GroupId::from_bytes(first_bob_gid), &bob_id),
        None
    );
    let rejoin_a = relay.esegui(ComandoRelay::UniscitiAlGruppo {
        sessione: s_alice,
        richiesta: RichiestaId::new("ja-re").unwrap(),
        group_id: gid_a,
        nome: NomeGruppo::parse("AliceRoom").unwrap(),
        creatore_id: alice_id,
        creatore_nickname: alice_doc.nickname().to_owned(),
        creatore_identity_nickname: None,
        creatore_chiave_pubblica: alice_doc.public_key().to_vec(),
        epoca: 1,
        firma: sig_a_join,
        revoche: vec![],
    });
    assert_eq!(rejoin_a, Err(ErroreRelay::GruppoSciolto));
}

#[test]
fn sostituzione_sessione_con_stanze_con_revoche_mantiene_limite_16_gruppi() {
    use tacitus_backend::application::relay::{ErroreRelay, Relay};
    use tacitus_backend::domain::gruppi::NomeGruppo;

    // Given
    let mut relay = Relay::default();
    let (alice_key, alice_doc) = identity_for(251, "alice");
    let (_bob_key, bob_doc) = identity_for(252, "bob");
    let alice_id = TacitusId::from_bytes(*alice_doc.id());
    let bob_id = TacitusId::from_bytes(*bob_doc.id());
    let alice_auth = IdentitaAutenticata::new(
        alice_id.clone(),
        alice_doc.nickname().to_owned(),
        alice_doc.public_key().to_vec(),
    )
    .unwrap();
    let s1 = SessionId::new("alice-rev-s1").unwrap();
    relay
        .registra(alice_auth.clone(), s1.clone(), vec![], vec![])
        .unwrap();

    // Alice joins 16 groups and records 1 revocation in each
    for i in 0_u8..16 {
        let gid_bytes = [0x10 + i; 16];
        let gid = GroupId::from_bytes(gid_bytes);
        let sig_join = URL_SAFE_NO_PAD
            .decode(sign_member(
                &alice_key, &gid_bytes, &alice_doc, &alice_doc, 1, "RevCap",
            ))
            .unwrap();
        let sig_rev = URL_SAFE_NO_PAD
            .decode(sign_revoke(&alice_key, &gid_bytes, &alice_doc, &bob_doc, 2))
            .unwrap();
        relay
            .esegui(ComandoRelay::UniscitiAlGruppo {
                sessione: s1.clone(),
                richiesta: RichiestaId::new(format!("j-{i}")).unwrap(),
                group_id: gid.clone(),
                nome: NomeGruppo::parse("RevCap").unwrap(),
                creatore_id: alice_id.clone(),
                creatore_nickname: alice_doc.nickname().to_owned(),
                creatore_identity_nickname: None,
                creatore_chiave_pubblica: alice_doc.public_key().to_vec(),
                epoca: 1,
                firma: sig_join,
                revoche: vec![],
            })
            .unwrap();
        relay
            .esegui(ComandoRelay::RimuoviMembroGruppo {
                sessione: s1.clone(),
                richiesta: RichiestaId::new(format!("r-{i}")).unwrap(),
                group_id: gid,
                destinatario: bob_id.clone(),
                epoca: 2,
                firma: sig_rev,
            })
            .unwrap();
    }

    // When: Alice replaces active session (rooms stay in RAM holding revocations)
    let s2 = SessionId::new("alice-rev-s2").unwrap();
    relay
        .registra(alice_auth, s2.clone(), vec![], vec![])
        .unwrap();

    // Then: Joining a 17th group is still rejected with too_many_groups
    let gid_17_bytes = [0xFE_u8; 16];
    let sig_17 = URL_SAFE_NO_PAD
        .decode(sign_member(
            &alice_key,
            &gid_17_bytes,
            &alice_doc,
            &alice_doc,
            1,
            "RevCap",
        ))
        .unwrap();
    let res_17 = relay.esegui(ComandoRelay::UniscitiAlGruppo {
        sessione: s2.clone(),
        richiesta: RichiestaId::new("j-17").unwrap(),
        group_id: GroupId::from_bytes(gid_17_bytes),
        nome: NomeGruppo::parse("RevCap").unwrap(),
        creatore_id: alice_id.clone(),
        creatore_nickname: alice_doc.nickname().to_owned(),
        creatore_identity_nickname: None,
        creatore_chiave_pubblica: alice_doc.public_key().to_vec(),
        epoca: 1,
        firma: sig_17,
        revoche: vec![],
    });
    assert_eq!(res_17, Err(ErroreRelay::TroppiGruppi));

    // And Alice can still rejoin her existing 16 groups on s2
    let gid_0_bytes = [0x10_u8; 16];
    let sig_0 = URL_SAFE_NO_PAD
        .decode(sign_member(
            &alice_key,
            &gid_0_bytes,
            &alice_doc,
            &alice_doc,
            1,
            "RevCap",
        ))
        .unwrap();
    assert!(
        relay
            .esegui(ComandoRelay::UniscitiAlGruppo {
                sessione: s2,
                richiesta: RichiestaId::new("rejoin-0").unwrap(),
                group_id: GroupId::from_bytes(gid_0_bytes),
                nome: NomeGruppo::parse("RevCap").unwrap(),
                creatore_id: alice_id,
                creatore_nickname: alice_doc.nickname().to_owned(),
                creatore_identity_nickname: None,
                creatore_chiave_pubblica: alice_doc.public_key().to_vec(),
                epoca: 1,
                firma: sig_0,
                revoche: vec![],
            })
            .is_ok()
    );
}

#[tokio::test]
async fn gruppo_paginazione_revoche_oltre_16_con_group_revocations_sync() {
    // Given: Alice creates a group and revokes 20 distinct identities (exceeding inline cap of 16)
    let server = TestServer::start().await;
    let (mut alice_ws, alice_key, alice_doc) =
        connect_auth(server.address, "alice", 210, vec![]).await;
    let (mut bob_ws, _bob_key, bob_doc) = connect_auth(server.address, "bob", 211, vec![]).await;
    let gid_bytes = [0xAB_u8; 16];
    let gid = format_group_id(&gid_bytes);
    let group_name = "PaginatedRev";

    let alice_join_sig = sign_member(
        &alice_key, &gid_bytes, &alice_doc, &alice_doc, 1, group_name,
    );
    send_json(
        &mut alice_ws,
        group_join_frame(
            "gj-a",
            &gid,
            group_name,
            &alice_doc,
            1,
            &alice_join_sig,
            vec![],
        ),
    )
    .await;
    let st_init = read_frame(&mut alice_ws).await;
    assert_eq!(st_init["type"], "group.state");
    assert!(st_init.get("total_revocations").is_none());

    // Build 20 signed revocations
    let mut rev_entries = Vec::new();
    for i in 0_u8..20 {
        let (_, target_doc) = identity_for(120 + i, &format!("rev_{i:02}"));
        let rev_sig = sign_revoke(&alice_key, &gid_bytes, &alice_doc, &target_doc, 2);
        rev_entries.push(json!({
            "target_id": format_tacitus_id(target_doc.id()),
            "epoch": 2,
            "revocation_signature": rev_sig,
        }));
    }

    // Uploading 17 revocations in one frame MUST be rejected (> MAX_GROUP_REVOCATIONS_PER_FRAME = 16)
    send_json(
        &mut alice_ws,
        json!({
            "v": 5,
            "type": "group.revocations.sync",
            "request_id": "sync-over-16",
            "group_id": gid,
            "offset": 0,
            "revocations": rev_entries[0..17],
        }),
    )
    .await;
    let err_over = read_frame(&mut alice_ws).await;
    assert_eq!(err_over["type"], "error");
    assert_eq!(err_over["code"], "invalid_request");

    // Upload in two bounded batches (16 + 4 = 20 total)
    send_json(
        &mut alice_ws,
        json!({
            "v": 5,
            "type": "group.revocations.sync",
            "request_id": "sync-batch-1",
            "group_id": gid,
            "offset": 0,
            "revocations": rev_entries[0..16],
        }),
    )
    .await;
    let page1_upload = read_frame(&mut alice_ws).await;
    assert_eq!(page1_upload["type"], "group.revocations.synced");
    assert_eq!(page1_upload["total"], 16);
    assert_eq!(page1_upload["has_more"], false);

    send_json(
        &mut alice_ws,
        json!({
            "v": 5,
            "type": "group.revocations.sync",
            "request_id": "sync-batch-2",
            "group_id": gid,
            "offset": 16,
            "revocations": rev_entries[16..20],
        }),
    )
    .await;
    let page2_upload = read_frame(&mut alice_ws).await;
    assert_eq!(page2_upload["type"], "group.revocations.synced");
    assert_eq!(page2_upload["total"], 20);
    assert_eq!(page2_upload["offset"], 16);
    assert_eq!(page2_upload["has_more"], false);
    assert_eq!(page2_upload["revocations"].as_array().unwrap().len(), 4);

    // When: Bob joins the group -> group.state returns first 16 inline + total_revocations = 20
    let bob_sig = sign_member(&alice_key, &gid_bytes, &alice_doc, &bob_doc, 1, group_name);
    send_json(
        &mut bob_ws,
        group_join_frame("gj-b", &gid, group_name, &alice_doc, 1, &bob_sig, vec![]),
    )
    .await;
    let bob_state = read_frame(&mut bob_ws).await;
    assert_eq!(bob_state["type"], "group.state");
    assert_eq!(bob_state["revocations"].as_array().unwrap().len(), 16);
    assert_eq!(bob_state["total_revocations"], 20);

    // And: Bob fetches remaining revocations via group.revocations.sync with offset = 16
    send_json(
        &mut bob_ws,
        json!({
            "v": 5,
            "type": "group.revocations.sync",
            "request_id": "bob-fetch-p2",
            "group_id": gid,
            "offset": 16,
            "revocations": [],
        }),
    )
    .await;
    let bob_page2 = read_frame(&mut bob_ws).await;
    assert_eq!(bob_page2["type"], "group.revocations.synced");
    assert_eq!(bob_page2["offset"], 16);
    assert_eq!(bob_page2["total"], 20);
    assert_eq!(bob_page2["has_more"], false);
    assert_eq!(bob_page2["revocations"].as_array().unwrap().len(), 4);

    // And: Bob fetching offset = 0 sees 16 items with has_more = true
    send_json(
        &mut bob_ws,
        json!({
            "v": 5,
            "type": "group.revocations.sync",
            "request_id": "bob-fetch-p1",
            "group_id": gid,
            "offset": 0,
            "revocations": [],
        }),
    )
    .await;
    let bob_page1 = read_frame(&mut bob_ws).await;
    assert_eq!(bob_page1["type"], "group.revocations.synced");
    assert_eq!(bob_page1["total"], 20);
    assert_eq!(bob_page1["has_more"], true);
    assert_eq!(bob_page1["revocations"].as_array().unwrap().len(), 16);

    server.stop().await;
}

#[tokio::test]
async fn group_stale_epoch_revocation_sync_and_join_do_not_evict_higher_epoch_online_member() {
    // Given: Alice creates a group, Bob joins at epoch 2 (after an earlier epoch-1 revocation),
    //        and Carol + Dave carry the stale epoch-1 revocation of Bob
    let server = TestServer::start().await;
    let (mut alice_ws, alice_key, alice_doc) =
        connect_auth(server.address, "alice", 241, vec![]).await;
    let (mut bob_ws, _bob_key, bob_doc) = connect_auth(server.address, "bob", 242, vec![]).await;
    let (mut carol_ws, _carol_key, carol_doc) =
        connect_auth(server.address, "carol", 243, vec![]).await;
    let (mut dave_ws, _dave_key, dave_doc) =
        connect_auth(server.address, "dave", 244, vec![]).await;

    let gid_bytes = [0xE7_u8; 16];
    let gid = format_group_id(&gid_bytes);
    let gname = "Reinvite Epoch";
    let alice_sig = sign_member(&alice_key, &gid_bytes, &alice_doc, &alice_doc, 1, gname);
    let bob_e2_sig = sign_member(&alice_key, &gid_bytes, &alice_doc, &bob_doc, 2, gname);
    let carol_sig = sign_member(&alice_key, &gid_bytes, &alice_doc, &carol_doc, 1, gname);
    let stale_rev_bob_e1 = sign_revoke(&alice_key, &gid_bytes, &alice_doc, &bob_doc, 1);

    send_json(
        &mut alice_ws,
        group_join_frame("ja-e2", &gid, gname, &alice_doc, 1, &alice_sig, vec![]),
    )
    .await;
    assert_eq!(read_frame(&mut alice_ws).await["type"], "group.state");

    send_json(
        &mut bob_ws,
        group_join_frame("jb-e2", &gid, gname, &alice_doc, 2, &bob_e2_sig, vec![]),
    )
    .await;
    assert_eq!(read_frame(&mut bob_ws).await["type"], "group.state");
    assert_eq!(
        read_frame(&mut alice_ws).await["type"],
        "group.member.online"
    );

    send_json(
        &mut carol_ws,
        group_join_frame("jc-e1", &gid, gname, &alice_doc, 1, &carol_sig, vec![]),
    )
    .await;
    assert_eq!(read_frame(&mut carol_ws).await["type"], "group.state");
    assert_eq!(
        read_frame(&mut alice_ws).await["type"],
        "group.member.online"
    );
    assert_eq!(read_frame(&mut bob_ws).await["type"], "group.member.online");

    // When 1: Carol syncs the stale epoch-1 revocation of Bob via group.revocations.sync
    send_json(
        &mut carol_ws,
        json!({
            "v": 5,
            "type": "group.revocations.sync",
            "request_id": "sync-stale-bob-e1",
            "group_id": gid,
            "offset": 0,
            "revocations": [{
                "target_id": format_tacitus_id(bob_doc.id()),
                "epoch": 1,
                "revocation_signature": stale_rev_bob_e1,
            }],
        }),
    )
    .await;
    let synced = read_frame(&mut carol_ws).await;
    assert_eq!(synced["type"], "group.revocations.synced");

    // Then 1: Bob (epoch 2) is NOT stripped from sessioni_online and still receives live group messages!
    send_json(
        &mut alice_ws,
        json!({
            "v": 5,
            "type": "group.message.send",
            "request_id": "msg-after-sync",
            "group_id": gid,
            "body": "cipher-after-stale-sync",
        }),
    )
    .await;
    assert_eq!(
        read_frame(&mut alice_ws).await["type"],
        "group.message.sent"
    );
    let bob_msg_1 = read_frame(&mut bob_ws).await;
    assert_eq!(bob_msg_1["type"], "group.message.received");
    assert_eq!(bob_msg_1["body"], "cipher-after-stale-sync");
    assert_eq!(
        read_frame(&mut carol_ws).await["type"],
        "group.message.received"
    );

    // When 2: Dave joins a fresh group where Bob is at epoch 3, carrying a stale epoch-2 revocation of Bob in group.join
    let gid2_bytes = [0xE8_u8; 16];
    let gid2 = format_group_id(&gid2_bytes);
    let bob_e3_sig = sign_member(&alice_key, &gid2_bytes, &alice_doc, &bob_doc, 3, gname);
    let dave_g2_sig = sign_member(&alice_key, &gid2_bytes, &alice_doc, &dave_doc, 1, gname);
    let alice_g2_sig = sign_member(&alice_key, &gid2_bytes, &alice_doc, &alice_doc, 1, gname);
    let stale_rev_bob_e2 = sign_revoke(&alice_key, &gid2_bytes, &alice_doc, &bob_doc, 2);

    send_json(
        &mut alice_ws,
        group_join_frame("ja-g2", &gid2, gname, &alice_doc, 1, &alice_g2_sig, vec![]),
    )
    .await;
    assert_eq!(read_frame(&mut alice_ws).await["type"], "group.state");
    send_json(
        &mut bob_ws,
        group_join_frame("jb-g2-e3", &gid2, gname, &alice_doc, 3, &bob_e3_sig, vec![]),
    )
    .await;
    assert_eq!(read_frame(&mut bob_ws).await["type"], "group.state");
    assert_eq!(
        read_frame(&mut alice_ws).await["type"],
        "group.member.online"
    );

    send_json(
        &mut dave_ws,
        group_join_frame(
            "jd-g2-stale",
            &gid2,
            gname,
            &alice_doc,
            1,
            &dave_g2_sig,
            vec![json!({
                "target_id": format_tacitus_id(bob_doc.id()),
                "epoch": 2,
                "revocation_signature": stale_rev_bob_e2,
            })],
        ),
    )
    .await;
    let dave_state = read_frame(&mut dave_ws).await;
    assert_eq!(dave_state["type"], "group.state");
    assert_eq!(
        read_frame(&mut alice_ws).await["type"],
        "group.member.online"
    );
    // Bob receives group.member.online for Dave ONLY if Bob remained in sessioni_online!
    let bob_sees_dave = read_frame(&mut bob_ws).await;
    assert_eq!(bob_sees_dave["type"], "group.member.online");

    // Then 2: Alice's group message on gid2 is STILL delivered live to Bob
    send_json(
        &mut alice_ws,
        json!({
            "v": 5,
            "type": "group.message.send",
            "request_id": "msg-after-join-stale",
            "group_id": gid2,
            "body": "cipher-after-stale-join",
        }),
    )
    .await;
    assert_eq!(
        read_frame(&mut alice_ws).await["type"],
        "group.message.sent"
    );
    let bob_msg_2 = read_frame(&mut bob_ws).await;
    assert_eq!(bob_msg_2["type"], "group.message.received");
    assert_eq!(bob_msg_2["body"], "cipher-after-stale-join");
    assert_eq!(
        read_frame(&mut dave_ws).await["type"],
        "group.message.received"
    );

    server.stop().await;
}

#[tokio::test]
async fn group_duplicate_revocations_in_same_frame_keep_highest_epoch_and_reject_lower_rejoin() {
    // Given: Alice (creator), Bob (target), and Carol (member) with signed revocations of Bob at epoch 4 and epoch 2
    let server = TestServer::start().await;
    let (mut alice_ws, alice_key, alice_doc) =
        connect_auth(server.address, "alice", 245, vec![]).await;
    let (mut bob_ws, _bob_key, bob_doc) = connect_auth(server.address, "bob", 246, vec![]).await;
    let (mut carol_ws, _carol_key, carol_doc) =
        connect_auth(server.address, "carol", 247, vec![]).await;

    let bob_tid = format_tacitus_id(bob_doc.id());

    // When 1: Alice sends [Revoca(Bob, epoch=4), Revoca(Bob, epoch=2)] in the SAME group.join frame
    let gid1_bytes = [0xE9_u8; 16];
    let gid1 = format_group_id(&gid1_bytes);
    let gname1 = "Dedup Join";
    let alice_sig1 = sign_member(&alice_key, &gid1_bytes, &alice_doc, &alice_doc, 1, gname1);
    let bob_e3_sig1 = sign_member(&alice_key, &gid1_bytes, &alice_doc, &bob_doc, 3, gname1);
    let rev1_e4 = sign_revoke(&alice_key, &gid1_bytes, &alice_doc, &bob_doc, 4);
    let rev1_e2 = sign_revoke(&alice_key, &gid1_bytes, &alice_doc, &bob_doc, 2);

    send_json(
        &mut alice_ws,
        group_join_frame(
            "join-dedup",
            &gid1,
            gname1,
            &alice_doc,
            1,
            &alice_sig1,
            vec![
                json!({
                    "target_id": bob_tid,
                    "epoch": 4,
                    "revocation_signature": rev1_e4,
                }),
                json!({
                    "target_id": bob_tid,
                    "epoch": 2,
                    "revocation_signature": rev1_e2,
                }),
            ],
        ),
    )
    .await;
    let state1 = read_frame(&mut alice_ws).await;
    assert_eq!(state1["type"], "group.state");

    // Then 1: RAM retains Bob's revocation at epoch 4 (never overwritten by trailing epoch 2)
    let revs1 = state1["revocations"].as_array().unwrap();
    assert_eq!(revs1.len(), 1);
    assert_eq!(revs1[0]["target_id"], bob_tid);
    assert_eq!(revs1[0]["epoch"], 4);

    // And Bob's epoch-3 rejoin certificate is rejected
    send_json(
        &mut bob_ws,
        group_join_frame(
            "bob-rejoin-e3-g1",
            &gid1,
            gname1,
            &alice_doc,
            3,
            &bob_e3_sig1,
            vec![],
        ),
    )
    .await;
    let bob_err1 = read_frame(&mut bob_ws).await;
    assert_eq!(bob_err1["type"], "error");
    assert_eq!(bob_err1["code"], "group_member_revoked");

    // When 2: Carol sends [Revoca(Bob, epoch=4), Revoca(Bob, epoch=2)] in the SAME group.revocations.sync frame
    let gid2_bytes = [0xEA_u8; 16];
    let gid2 = format_group_id(&gid2_bytes);
    let gname2 = "Dedup Sync";
    let alice_sig2 = sign_member(&alice_key, &gid2_bytes, &alice_doc, &alice_doc, 1, gname2);
    let carol_sig2 = sign_member(&alice_key, &gid2_bytes, &alice_doc, &carol_doc, 1, gname2);
    let bob_e3_sig2 = sign_member(&alice_key, &gid2_bytes, &alice_doc, &bob_doc, 3, gname2);
    let rev2_e4 = sign_revoke(&alice_key, &gid2_bytes, &alice_doc, &bob_doc, 4);
    let rev2_e2 = sign_revoke(&alice_key, &gid2_bytes, &alice_doc, &bob_doc, 2);

    send_json(
        &mut alice_ws,
        group_join_frame("ja-g2", &gid2, gname2, &alice_doc, 1, &alice_sig2, vec![]),
    )
    .await;
    assert_eq!(read_frame(&mut alice_ws).await["type"], "group.state");
    send_json(
        &mut carol_ws,
        group_join_frame("jc-g2", &gid2, gname2, &alice_doc, 1, &carol_sig2, vec![]),
    )
    .await;
    assert_eq!(read_frame(&mut carol_ws).await["type"], "group.state");
    assert_eq!(
        read_frame(&mut alice_ws).await["type"],
        "group.member.online"
    );

    send_json(
        &mut carol_ws,
        json!({
            "v": 5,
            "type": "group.revocations.sync",
            "request_id": "sync-dedup",
            "group_id": gid2,
            "offset": 0,
            "revocations": [
                {
                    "target_id": bob_tid,
                    "epoch": 4,
                    "revocation_signature": rev2_e4,
                },
                {
                    "target_id": bob_tid,
                    "epoch": 2,
                    "revocation_signature": rev2_e2,
                },
            ],
        }),
    )
    .await;
    let synced2 = read_frame(&mut carol_ws).await;
    assert_eq!(synced2["type"], "group.revocations.synced");

    // Then 2: RAM retains Bob's revocation at epoch 4 and rejects Bob's epoch-3 rejoin certificate
    let revs2 = synced2["revocations"].as_array().unwrap();
    assert_eq!(revs2.len(), 1);
    assert_eq!(revs2[0]["target_id"], bob_tid);
    assert_eq!(revs2[0]["epoch"], 4);

    send_json(
        &mut bob_ws,
        group_join_frame(
            "bob-rejoin-e3-g2",
            &gid2,
            gname2,
            &alice_doc,
            3,
            &bob_e3_sig2,
            vec![],
        ),
    )
    .await;
    let bob_err2 = read_frame(&mut bob_ws).await;
    assert_eq!(bob_err2["type"], "error");
    assert_eq!(bob_err2["code"], "group_member_revoked");

    server.stop().await;
}

fn role_change(
    key: &HybridSigningKey,
    gid: &str,
    actor: &IdentityDocument,
    target: &IdentityDocument,
    action: &str,
    revision: u64,
) -> Value {
    let actor_id = format_tacitus_id(actor.id());
    let target_id = format_tacitus_id(target.id());
    let payload =
        format!("tacitus/group-role/v5\0{gid}\0{actor_id}\0{target_id}\0{action}\0{revision}\01");
    json!({"v": 5, "type":"group.roles.update", "request_id":"role", "group_id":gid, "target_id":target_id,
        "action":action,"revision":revision,"member_epoch":1,
        "signature":URL_SAFE_NO_PAD.encode(key.sign(payload.as_bytes()).unwrap())})
}

#[test]
fn il_cambio_ruolo_verificato_resta_vincolato_alla_sessione_del_firmatario() {
    use tacitus_backend::{
        domain::gruppi::ModificaRuoloVerificata,
        infrastructure::wire::{FrameClient, parse_frame_client},
    };

    // Given: Alice ha firmato una promozione per Bob.
    let (alice, ad) = identity_for(31, "alice");
    let (_, bd) = identity_for(32, "bob");
    let mittente = TacitusId::from_bytes(*ad.id());
    let gid = format_group_id(&[0x74; 16]);
    let frame = role_change(&alice, &gid, &ad, &bd, "promote", 1);
    let FrameClient::AggiornaRuoloGruppo {
        group_id, modifica, ..
    } = parse_frame_client(&frame.to_string()).unwrap()
    else {
        panic!("atteso un cambio ruolo");
    };
    let verificata = ModificaRuoloVerificata::verifica(
        group_id.clone(),
        mittente.clone(),
        ad.public_key().to_vec(),
        modifica.clone(),
    )
    .unwrap();

    // When: l'actor confronta il comando con l'Identità della sessione corrente.
    let sessione = |id, chiave: &[u8]| {
        IdentitaAutenticata::new(id, "alice".to_owned(), chiave.to_vec()).unwrap()
    };
    let diversa = sessione(TacitusId::from_bytes(*bd.id()), ad.public_key());
    let cambiata = sessione(mittente.clone(), bd.public_key());
    let originale = sessione(mittente, ad.public_key());

    // Then: devono coincidere sia il Tacitus ID sia la chiave pubblica.
    assert!(verificata.clone().per_identita(&diversa).is_err());
    assert!(verificata.clone().per_identita(&cambiata).is_err());
    assert_eq!(
        verificata.per_identita(&originale).unwrap(),
        (group_id, modifica)
    );
}

#[tokio::test]
async fn la_firma_del_cambio_ruolo_precede_la_consultazione_del_gruppo() {
    // Given: il Gruppo non esiste, ma la sessione è autenticata.
    let server = TestServer::start().await;
    let (mut socket, alice, ad) =
        connect_auth_with_roles(server.address, "alice", 31, vec![]).await;
    let (bob, bd) = identity_for(32, "bob");
    let gid = format_group_id(&[0x74; 16]);

    // When: la prima firma non appartiene all'Identità della sessione.
    send_json(&mut socket, role_change(&bob, &gid, &ad, &bd, "promote", 1)).await;
    let rifiuto = read_frame(&mut socket).await;
    send_json(
        &mut socket,
        role_change(&alice, &gid, &ad, &bd, "promote", 1),
    )
    .await;
    let esito = read_frame(&mut socket).await;

    // Then: solo il comando con firma valida raggiunge il controllo sul Gruppo.
    assert_eq!(rifiuto["request_id"], "role");
    assert_eq!(rifiuto["code"], "invalid_request");
    assert_eq!(esito["code"], "group_unavailable");
    drop(socket);
    server.stop().await;
}

#[tokio::test]
async fn ruoli_firmati_delegano_inviti_e_trasferiscono_la_proprieta() {
    // Given: due membri con certificati V5 precedenti all'introduzione dei ruoli.
    let server = TestServer::start().await;
    let (mut alice, a, ad) = connect_auth_with_roles(server.address, "alice", 11, vec![]).await;
    let (mut bob, b, bd) = connect_auth_with_roles(server.address, "bob", 12, vec![]).await;
    let (mut legacy, _, legacy_doc) = connect_auth(server.address, "legacy", 13, vec![]).await;
    let bytes = [0x73; 16];
    let gid = format_group_id(&bytes);
    let nome = "Progetto";
    for (socket, member) in [
        (&mut alice, &ad),
        (&mut bob, &bd),
        (&mut legacy, &legacy_doc),
    ] {
        let cert = sign_member(&a, &bytes, &ad, member, 1, nome);
        send_json(
            socket,
            group_join_frame("join", &gid, nome, &ad, 1, &cert, vec![]),
        )
        .await;
        assert_eq!(read_frame(socket).await["type"], "group.state");
    }
    assert_eq!(read_frame(&mut alice).await["type"], "group.member.online");
    for socket in [&mut alice, &mut bob] {
        assert_eq!(read_frame(socket).await["type"], "group.member.online");
    }
    // When: solo la proprietaria può autorizzare il cambio di ruolo.
    send_json(&mut bob, role_change(&b, &gid, &bd, &ad, "transfer", 1)).await;
    assert_eq!(read_frame(&mut bob).await["type"], "error");
    let grant = role_change(&a, &gid, &ad, &bd, "promote", 1);
    send_json(&mut alice, grant.clone()).await;
    for socket in [&mut alice, &mut bob] {
        let roles = read_frame(socket).await;
        assert_eq!(roles["type"], "group.roles.updated", "{roles}");
        assert_eq!(roles["changes"][0]["revision"], 1);
    }
    // Then: un replay non cambia i permessi e il nuovo proprietario può sciogliere il gruppo.
    send_json(&mut alice, grant).await;
    assert_eq!(read_frame(&mut alice).await["type"], "error");
    send_json(&mut alice, role_change(&a, &gid, &ad, &bd, "transfer", 2)).await;
    for socket in [&mut alice, &mut bob] {
        assert_eq!(read_frame(socket).await["changes"][0]["revision"], 2);
    }
    send_json(&mut alice, role_change(&a, &gid, &ad, &bd, "promote", 3)).await;
    assert_eq!(read_frame(&mut alice).await["type"], "error");
    send_json(&mut bob,json!({"v":5,"type":"group.delete","group_id":gid,"request_id":"delete","dissolution_signature":sign_dissolve(&b,&bytes,&bd)})).await;
    assert_eq!(read_frame(&mut bob).await["type"], "group.deleted");
    assert_eq!(read_frame(&mut alice).await["type"], "group.dissolved");
    // Il client V5 senza group_roles riceve solo i tipi di frame già conosciuti.
    assert_eq!(read_frame(&mut legacy).await["type"], "group.dissolved");
    drop((alice, bob, legacy));
    server.stop().await;
}

#[tokio::test]
async fn amministratori_multipli_inviti_firmati_e_protezione_dei_ruoli_sulle_riconnessioni() {
    // Given: Alice, Bob e Carol con certificati originari; Dave non è ancora nel gruppo.
    let server = TestServer::start().await;
    let (mut alice, a, ad) = connect_auth_with_roles(server.address, "alice", 21, vec![]).await;
    let (mut bob, b, bd) = connect_auth_with_roles(server.address, "bob", 22, vec![]).await;
    let (mut carol, c, cd) = connect_auth_with_roles(server.address, "carol", 23, vec![]).await;
    let (mut dave, _, dd) = connect_auth_with_roles(server.address, "dave", 24, vec![]).await;
    let bytes = [0x57; 16];
    let gid = format_group_id(&bytes);
    let nome = "Laboratorio";
    for (socket, member) in [(&mut alice, &ad), (&mut bob, &bd), (&mut carol, &cd)] {
        let cert = sign_member(&a, &bytes, &ad, member, 1, nome);
        send_json(
            socket,
            group_join_frame("join", &gid, nome, &ad, 1, &cert, vec![]),
        )
        .await;
        assert_eq!(read_frame(socket).await["type"], "group.state");
    }
    for socket in [&mut alice, &mut bob] {
        assert_eq!(read_frame(socket).await["type"], "group.member.online");
    }
    assert_eq!(read_frame(&mut alice).await["type"], "group.member.online");
    let mut invalid = role_change(&a, &gid, &ad, &bd, "promote", 1);
    invalid["target_id"] = json!(format_tacitus_id(cd.id()));
    send_json(&mut alice, invalid).await;
    assert_eq!(read_frame(&mut alice).await["type"], "error");
    // When: la proprietaria nomina due amministratori. Nessuno dei due può rimuovere l'altro.
    for (revision, doc) in [(1, &bd), (2, &cd)] {
        send_json(
            &mut alice,
            role_change(&a, &gid, &ad, doc, "promote", revision),
        )
        .await;
        for socket in [&mut alice, &mut bob, &mut carol] {
            assert_eq!(read_frame(socket).await["type"], "group.roles.updated");
        }
    }
    let kick = |key: &HybridSigningKey, by: &IdentityDocument, target: &IdentityDocument| {
        json!({
            "v":5,"type":"group.member.remove","request_id":"kick","group_id":gid,"target_id":format_tacitus_id(target.id()),
            "epoch":2,"revocation_signature":sign_revoke(key,&bytes,by,target,2)
        })
    };
    for target in [&ad, &bd] {
        send_json(&mut carol, kick(&c, &cd, target)).await;
        assert_eq!(read_frame(&mut carol).await["type"], "error");
    }
    // Then: Dave entra con l'invito di Bob e riceve la catena dei ruoli prima del roster.
    let cert = sign_member(&b, &bytes, &bd, &dd, 1, nome);
    send_json(
        &mut bob,
        group_invite_frame("inv", &gid, nome, &bd, &dd, 1, &cert),
    )
    .await;
    assert_eq!(read_frame(&mut bob).await["type"], "group.invite.sent");
    let inv = read_frame(&mut dave).await;
    assert_eq!(inv["founder_id"], format_tacitus_id(ad.id()));
    assert_eq!(inv["creator_id"], format_tacitus_id(bd.id()));
    send_json(&mut dave,json!({"v":5,"type":"group.invite.respond","request_id":"accept","group_id":gid,"accepted":true})).await;
    assert_eq!(
        read_frame(&mut dave).await["changes"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
    assert_eq!(read_frame(&mut dave).await["role_revision"], 2);
    assert_eq!(read_frame(&mut bob).await["type"], "group.invite.accepted");
    for socket in [&mut alice, &mut bob, &mut carol] {
        assert_eq!(read_frame(socket).await["type"], "group.member.online");
    }
    // When: Bob perde il ruolo. La firma già accettata resta valida, una nuova firma no.
    send_json(&mut alice, role_change(&a, &gid, &ad, &bd, "demote", 3)).await;
    for socket in [&mut alice, &mut bob, &mut carol, &mut dave] {
        assert_eq!(read_frame(socket).await["type"], "group.roles.updated");
    }
    send_json(&mut bob, kick(&b, &bd, &dd)).await;
    assert_eq!(read_frame(&mut bob).await["type"], "error");
    let new_cert = sign_member(&b, &bytes, &bd, &dd, 4, nome);
    send_json(
        &mut dave,
        group_join_frame("new", &gid, nome, &bd, 4, &new_cert, vec![]),
    )
    .await;
    assert_eq!(read_frame(&mut dave).await["type"], "error");
    send_json(
        &mut dave,
        group_join_frame("existing", &gid, nome, &bd, 1, &cert, vec![]),
    )
    .await;
    assert_eq!(
        read_frame(&mut dave).await["changes"]
            .as_array()
            .unwrap()
            .len(),
        3
    );
    assert_eq!(
        read_frame(&mut dave).await["creator_id"],
        format_tacitus_id(bd.id())
    );
    // Then: l'amministratrice rimasta può revocare Dave e l'identità che ha firmato resta verificabile.
    send_json(&mut carol, kick(&c, &cd, &dd)).await;
    for socket in [&mut alice, &mut bob, &mut carol, &mut dave] {
        assert_eq!(
            read_frame(socket).await["issuer_id"],
            format_tacitus_id(cd.id())
        );
    }
    send_json(
        &mut dave,
        group_join_frame("replay", &gid, nome, &bd, 1, &cert, vec![]),
    )
    .await;
    assert_eq!(read_frame(&mut dave).await["code"], "group_member_revoked");
    drop((alice, bob, carol, dave));
    server.stop().await;
}

#[tokio::test]
async fn ruoli_decaduti_annullano_inviti_e_permettono_il_reinvito_immediato() {
    // Given: Alice ha delegato Bob, Carol è ancora esterna al gruppo.
    let server = TestServer::start().await;
    let (mut alice, a, ad) = connect_auth_with_roles(server.address, "alice", 31, vec![]).await;
    let (mut bob, b, bd) = connect_auth_with_roles(server.address, "bob", 32, vec![]).await;
    let (mut carol, _, cd) = connect_auth_with_roles(server.address, "carol", 33, vec![]).await;
    let bytes = [0x59; 16];
    let gid = format_group_id(&bytes);
    let nome = "Laboratorio";
    for (socket, member) in [(&mut alice, &ad), (&mut bob, &bd)] {
        let cert = sign_member(&a, &bytes, &ad, member, 1, nome);
        send_json(
            socket,
            group_join_frame("join", &gid, nome, &ad, 1, &cert, vec![]),
        )
        .await;
        assert_eq!(read_frame(socket).await["type"], "group.state");
    }
    assert_eq!(read_frame(&mut alice).await["type"], "group.member.online");
    send_json(&mut alice, role_change(&a, &gid, &ad, &bd, "promote", 1)).await;
    for socket in [&mut alice, &mut bob] {
        assert_eq!(read_frame(socket).await["type"], "group.roles.updated");
    }

    // When: Bob invita Carol e viene retrocesso, poi Alice invita Carol e cede il gruppo.
    for (revision, action, key, issuer) in [(2, "demote", &b, &bd), (3, "transfer", &a, &ad)] {
        let cert = sign_member(key, &bytes, issuer, &cd, 1, nome);
        let sender = if revision == 2 { &mut bob } else { &mut alice };
        send_json(
            sender,
            group_invite_frame("inv", &gid, nome, issuer, &cd, 1, &cert),
        )
        .await;
        assert_eq!(read_frame(sender).await["type"], "group.invite.sent");
        assert_eq!(
            read_frame(&mut carol).await["creator_id"],
            format_tacitus_id(issuer.id())
        );
        send_json(
            &mut alice,
            role_change(&a, &gid, &ad, &bd, action, revision),
        )
        .await;
        for socket in [&mut alice, &mut bob] {
            assert_eq!(read_frame(socket).await["type"], "group.roles.updated");
        }
        // Then: il relay avvisa entrambi e rifiuta l'accettazione dell'invito ormai scaduto.
        let sender = if revision == 2 { &mut bob } else { &mut alice };
        for socket in [sender, &mut carol] {
            assert_eq!(read_frame(socket).await["type"], "group.invite.cancelled");
        }
        send_json(&mut carol,json!({"v":5,"type":"group.invite.respond","request_id":"stale","group_id":gid,"accepted":true})).await;
        assert_eq!(read_frame(&mut carol).await["type"], "error");
    }
    // Then: il nuovo proprietario può subito reinvitare Carol e l'ammissione riesce.
    let cert = sign_member(&b, &bytes, &bd, &cd, 1, nome);
    send_json(
        &mut bob,
        group_invite_frame("inv", &gid, nome, &bd, &cd, 1, &cert),
    )
    .await;
    assert_eq!(read_frame(&mut bob).await["type"], "group.invite.sent");
    assert_eq!(
        read_frame(&mut carol).await["creator_id"],
        format_tacitus_id(bd.id())
    );
    send_json(&mut carol,json!({"v":5,"type":"group.invite.respond","request_id":"accept","group_id":gid,"accepted":true})).await;
    assert_eq!(read_frame(&mut carol).await["type"], "group.roles.updated");
    assert_eq!(read_frame(&mut carol).await["type"], "group.state");
    drop((alice, bob, carol));
    server.stop().await;
}
