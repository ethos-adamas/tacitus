use std::{
    path::PathBuf,
    sync::Arc,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use futures_util::{SinkExt, StreamExt};
use p256::ecdsa::{Signature, SigningKey, signature::Signer};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use tacitus_backend::{
    application::{
        ports::coordinatore_relay::CoordinatoreRelay,
        relay::{ComandoRelay, EventoRelay, EventoSessione, MotivoChiusura, Relay},
    },
    domain::{
        dispositivi::{
            CertificatoDispositivo, DeviceId, FirmaAutorizzazione, PasskeyIdentita,
            RevocaDispositivo, TipoSyncDispositivo,
        },
        identita::{IdentitaAutenticata, TacitusId},
        relay::{CorpoCifrato, RichiestaId},
        sessioni::SessionId,
    },
    infrastructure::{
        actors::{RelayHandle, avvia_relay_actor_con_persistenza},
        configurazione::Configurazione,
        osservabilita::Metriche,
        storage::SqliteStore,
        websocket::crea_router,
    },
};
use tacitus_protocol::{
    CONTACT_REQUEST_POW_BITS, HybridKemKeypair, HybridSigningKey, IdentityDocument,
    MAX_SAFE_INTEGER, authentication_payload, device_auth_payload, device_certificate_payload,
    device_revocation_payload, format_tacitus_id, generate_device_id, generate_group_id,
    group_dissolve_payload, group_member_payload, group_revoke_payload, nickname_update_payload,
    parse_device_id, parse_group_id, pq_open_pairing_bundle, pq_seal_pairing_bundle,
    reconnect_receipt_payload, solve_contact_request_pow, webauthn_challenge_for_payload,
};
use tokio::{net::TcpListener, sync::oneshot, time::timeout};
use tokio_tungstenite::{
    MaybeTlsStream, WebSocketStream, connect_async,
    tungstenite::{Message, client::IntoClientRequest, http::HeaderValue},
};

fn keypair(seed: u8) -> (HybridSigningKey, Vec<u8>) {
    let mut raw = [0u8; 32];
    raw[31] = seed;
    let mut ml = [seed.wrapping_add(100); 32];
    ml[0] = seed;
    let sk = HybridSigningKey::from_parts(raw, ml).unwrap();
    let pk = sk.public_key().unwrap();
    (sk, pk)
}

fn passkey_keypair(seed: u8) -> (SigningKey, Vec<u8>) {
    let mut raw = [0u8; 32];
    raw[31] = seed;
    let sk = SigningKey::from_bytes(&raw.into()).unwrap();
    let pk = sk.verifying_key().to_sec1_point(false).as_bytes().to_vec();
    (sk, pk)
}

fn sign_webauthn_with_rp(
    sk: &SigningKey,
    payload: &[u8],
    rp_id: &str,
) -> (Vec<u8>, Vec<u8>, Vec<u8>) {
    let challenge = URL_SAFE_NO_PAD.encode(webauthn_challenge_for_payload(payload));
    let client_data_json = format!(
        r#"{{"type":"webauthn.get","challenge":"{challenge}","origin":"https://{rp_id}"}}"#
    )
    .into_bytes();
    let mut auth_data = vec![0u8; 37];
    auth_data[..32].copy_from_slice(&Sha256::digest(rp_id.as_bytes()));
    auth_data[32] = 0x05;
    let hash = Sha256::digest(&client_data_json);
    let mut signed = Vec::new();
    signed.extend_from_slice(&auth_data);
    signed.extend_from_slice(&hash);
    let sig: Signature = sk.sign(&signed);
    (
        sig.to_der().as_bytes().to_vec(),
        auth_data,
        client_data_json,
    )
}

fn sign_webauthn(sk: &SigningKey, payload: &[u8]) -> (Vec<u8>, Vec<u8>, Vec<u8>) {
    sign_webauthn_with_rp(sk, payload, "tacitus.local")
}

#[test]
fn passkey_authorizes_concurrent_device_routes_e2ee_sync_and_revokes() {
    let store = Arc::new(SqliteStore::open(None).unwrap());
    let (mut relay, _) = Relay::con_archivio(store.clone()).unwrap();

    let (_root_sk, root_pk) = keypair(10);
    let doc = IdentityDocument::new("alice", root_pk.clone()).unwrap();
    let tid = TacitusId::from_bytes(*doc.id());
    let identita = IdentitaAutenticata::new(tid.clone(), "alice".to_owned(), root_pk).unwrap();
    let dev1_id = DeviceId::parse(&generate_device_id().unwrap()).unwrap();
    let s1 = SessionId::new("sess-dev1".to_owned()).unwrap();

    relay
        .registra_con_dettagli_dispositivo(
            identita.clone(),
            s1.clone(),
            dev1_id.clone(),
            Some("Desktop Linux".to_owned()),
            Vec::new(),
            vec!["offline_delivery".to_owned()],
        )
        .0
        .unwrap();

    // 1. Register Passkey
    let (passkey_sk, passkey_pk) = passkey_keypair(20);
    let passkey = PasskeyIdentita::new(
        "cred-alice-1".to_owned(),
        passkey_pk,
        "tacitus.local".to_owned(),
    )
    .unwrap();
    let pk_events = relay
        .esegui(ComandoRelay::RegistraPasskey {
            sessione: s1.clone(),
            richiesta: RichiestaId::new("req-pk".to_owned()).unwrap(),
            passkey: passkey.clone(),
        })
        .unwrap();
    assert!(pk_events.iter().any(|ev| matches!(
        ev,
        EventoRelay::Consegna {
            evento: EventoSessione::PasskeyRegistrata { .. },
            ..
        }
    )));

    // 2. Authorize second device via WebAuthn Passkey signature
    let (_dev2_sk, dev2_pk) = keypair(30);
    let dev2_id_str = generate_device_id().unwrap();
    let dev2_id = DeviceId::parse(&dev2_id_str).unwrap();
    let dev2_bytes = parse_device_id(&dev2_id_str).unwrap();
    let cert_payload =
        device_certificate_payload(&tid.to_bytes(), &dev2_bytes, &dev2_pk, "Laptop Linux", 1)
            .unwrap();
    let (sig, auth_data, client_data) = sign_webauthn(&passkey_sk, &cert_payload);

    let auth_events = relay
        .esegui(ComandoRelay::AutorizzaDispositivo {
            sessione: s1.clone(),
            richiesta: RichiestaId::new("req-auth-dev2".to_owned()).unwrap(),
            certificato: CertificatoDispositivo {
                device_id: dev2_id.clone(),
                label: "Laptop Linux".to_owned(),
                device_public_key: dev2_pk.clone(),
                epoch: 1,
                autorizzazione: FirmaAutorizzazione::webauthn(sig, auth_data, client_data).unwrap(),
            },
            key_bundle: None,
        })
        .unwrap();
    assert!(auth_events.iter().any(|ev| matches!(
        ev,
        EventoRelay::Consegna {
            evento: EventoSessione::DispositivoAutorizzato { .. },
            ..
        }
    )));

    // 3. Connect second device concurrently without displacing dev1
    let s2 = SessionId::new("sess-laptop".to_owned()).unwrap();
    let conn2_events = relay
        .registra_dispositivo_collegato(tid.clone(), dev2_id.clone(), dev2_pk.clone(), s2.clone())
        .unwrap();
    assert!(conn2_events.iter().any(|ev| matches!(
        ev,
        EventoRelay::Consegna {
            sessione,
            evento: EventoSessione::PresenzaDispositivoCambiata { online: true, .. },
        } if *sessione == s1
    )));

    // 4. Route E2EE eventual-consistency sync delta directly between devices
    let sync_events = relay
        .esegui(ComandoRelay::InstradaSyncDispositivo {
            sessione: s1.clone(),
            richiesta: RichiestaId::new("req-sync-1".to_owned()).unwrap(),
            destinatario_device_id: Some(dev2_id.clone()),
            tipo: TipoSyncDispositivo::Delta,
            corpo: CorpoCifrato::new("ciphertext-delta-payload".to_owned()).unwrap(),
        })
        .unwrap();
    assert!(sync_events.iter().any(|ev| matches!(
        ev,
        EventoRelay::Consegna {
            sessione,
            evento: EventoSessione::SyncDispositivoRicevuto {
                tipo: TipoSyncDispositivo::Delta,
                ..
            },
        } if *sessione == s2
    )));

    // 4b. Second device can route sync back to dev1 and receives disconnect/reconnect presence
    let sync_back = relay
        .esegui(ComandoRelay::InstradaSyncDispositivo {
            sessione: s2.clone(),
            richiesta: RichiestaId::new("req-sync-back".to_owned()).unwrap(),
            destinatario_device_id: Some(dev1_id.clone()),
            tipo: TipoSyncDispositivo::Delta,
            corpo: CorpoCifrato::new("ciphertext-back-payload".to_owned()).unwrap(),
        })
        .unwrap();
    assert!(sync_back.iter().any(|ev| matches!(
        ev,
        EventoRelay::Consegna {
            sessione,
            evento: EventoSessione::SyncDispositivoRicevuto {
                tipo: TipoSyncDispositivo::Delta,
                ..
            },
        } if *sessione == s1
    )));
    let dev1_disc = relay
        .esegui(ComandoRelay::Disconnetti {
            sessione: s1.clone(),
        })
        .unwrap();
    assert!(dev1_disc.iter().any(|ev| matches!(
        ev,
        EventoRelay::Consegna {
            sessione,
            evento: EventoSessione::PresenzaDispositivoCambiata {
                device_id,
                online: false,
                ..
            },
        } if *sessione == s2 && device_id == &dev1_id
    )));
    let s1_reconnected = SessionId::new("sess-dev1-reconnected".to_owned()).unwrap();
    let dev1_reconn = relay
        .registra_con_dettagli_dispositivo(
            identita,
            s1_reconnected.clone(),
            dev1_id.clone(),
            Some("Desktop Linux".to_owned()),
            Vec::new(),
            vec!["offline_delivery".to_owned()],
        )
        .0
        .unwrap();
    assert!(dev1_reconn.iter().any(|ev| matches!(
        ev,
        EventoRelay::Consegna {
            sessione,
            evento: EventoSessione::PresenzaDispositivoCambiata {
                device_id,
                online: true,
                ..
            },
        } if *sessione == s2 && device_id == &dev1_id
    )));

    // 5. Revoke second device via Passkey -> immediately disconnects s2 and rejects reconnect
    let rev_payload = device_revocation_payload(&tid.to_bytes(), &dev2_bytes, 2).unwrap();
    let (rev_sig, rev_auth, rev_client) = sign_webauthn(&passkey_sk, &rev_payload);
    let rev_events = relay
        .esegui(ComandoRelay::RevocaDispositivo {
            sessione: s1_reconnected,
            richiesta: RichiestaId::new("req-rev".to_owned()).unwrap(),
            revoca: RevocaDispositivo {
                target_device_id: dev2_id.clone(),
                epoch: 2,
                autorizzazione: FirmaAutorizzazione::webauthn(rev_sig, rev_auth, rev_client)
                    .unwrap(),
            },
        })
        .unwrap();
    assert!(rev_events.iter().any(|ev| matches!(
        ev,
        EventoRelay::ChiudiSessione {
            sessione,
            motivo: MotivoChiusura::DispositivoRevocato,
        } if *sessione == s2
    )));

    // Reconnect attempt after revocation must fail
    let s3 = SessionId::new("sess-laptop-retry".to_owned()).unwrap();
    assert!(
        relay
            .registra_dispositivo_collegato(tid, dev2_id, dev2_pk, s3)
            .is_err()
    );
}

#[test]
fn equal_devices_share_groups_and_aggregated_presence_until_last_disconnect() {
    use tacitus_backend::domain::gruppi::{GroupId, NomeGruppo};
    use tacitus_protocol::{generate_group_id, group_member_payload, parse_group_id};

    let store = Arc::new(SqliteStore::open(None).unwrap());
    let (mut relay, _) = Relay::con_archivio(store).unwrap();

    // Alice connects on dev1 (laptop) and Bob connects so peer presence is observable
    let (alice_sk, alice_pk) = keypair(41);
    let alice_doc = IdentityDocument::new("alice", alice_pk.clone()).unwrap();
    let alice_tid = TacitusId::from_bytes(*alice_doc.id());
    let alice_id =
        IdentitaAutenticata::new(alice_tid.clone(), "alice".to_owned(), alice_pk.clone()).unwrap();
    let laptop_id = DeviceId::parse(&generate_device_id().unwrap()).unwrap();
    let s_alice_laptop = SessionId::new("sess-alice-laptop".to_owned()).unwrap();
    relay
        .registra_con_dettagli_dispositivo(
            alice_id.clone(),
            s_alice_laptop.clone(),
            laptop_id.clone(),
            Some("Laptop".to_owned()),
            Vec::new(),
            vec!["offline_delivery".to_owned()],
        )
        .0
        .unwrap();

    let (_bob_sk, bob_pk) = keypair(42);
    let bob_doc = IdentityDocument::new("bob", bob_pk.clone()).unwrap();
    let bob_tid = TacitusId::from_bytes(*bob_doc.id());
    let bob_id = IdentitaAutenticata::new(bob_tid.clone(), "bob".to_owned(), bob_pk).unwrap();
    let bob_dev_id = DeviceId::parse(&generate_device_id().unwrap()).unwrap();
    let s_bob = SessionId::new("sess-bob".to_owned()).unwrap();
    relay
        .registra_con_dettagli_dispositivo(
            bob_id,
            s_bob.clone(),
            bob_dev_id,
            Some("Bob".to_owned()),
            Vec::new(),
            vec!["offline_delivery".to_owned()],
        )
        .0
        .unwrap();
    relay
        .esegui(ComandoRelay::CreaIntento {
            sessione: s_alice_laptop.clone(),
            richiesta: RichiestaId::new("c-a").unwrap(),
            destinatario: bob_tid.clone(),
        })
        .unwrap();
    relay
        .esegui(ComandoRelay::CreaIntento {
            sessione: s_bob.clone(),
            richiesta: RichiestaId::new("c-b").unwrap(),
            destinatario: alice_tid.clone(),
        })
        .unwrap();

    // Second symmetric device (phone) joins with shared IdentityKey
    let phone_id = DeviceId::parse(&generate_device_id().unwrap()).unwrap();
    let s_alice_phone = SessionId::new("sess-alice-phone".to_owned()).unwrap();
    let phone_conn_events = relay
        .registra_con_dettagli_dispositivo(
            alice_id,
            s_alice_phone.clone(),
            phone_id.clone(),
            Some("Telefono".to_owned()),
            Vec::new(),
            vec!["offline_delivery".to_owned()],
        )
        .0
        .unwrap();
    assert!(phone_conn_events.iter().any(|ev| matches!(
        ev,
        EventoRelay::Consegna {
            sessione,
            evento: EventoSessione::PresenzaCambiata { tacitus_id, devices, .. },
        } if *sessione == s_bob && tacitus_id == &alice_tid && devices.contains(&laptop_id) && devices.contains(&phone_id)
    )));
    assert_eq!(relay.snapshot_stato().grace_period_sessions, 0);

    // Phone creates/joins group, sends message, and both devices participate equally
    let group_id_str = generate_group_id().unwrap();
    let group_id_bytes = parse_group_id(&group_id_str).unwrap();
    let group_id = GroupId::from_bytes(group_id_bytes);
    let group_name = NomeGruppo::parse("GANG").unwrap();
    let member_payload = group_member_payload(
        &group_id_bytes,
        &alice_tid.to_bytes(),
        &alice_tid.to_bytes(),
        1,
        "GANG",
    )
    .unwrap();
    let member_sig = alice_sk.sign(&member_payload).unwrap();
    relay
        .esegui(ComandoRelay::UniscitiAlGruppo {
            sessione: s_alice_laptop.clone(),
            richiesta: RichiestaId::new("req-join-laptop").unwrap(),
            group_id: group_id.clone(),
            nome: group_name.clone(),
            creatore_id: alice_tid.clone(),
            creatore_nickname: "alice".to_owned(),
            creatore_identity_nickname: Some("alice".to_owned()),
            creatore_chiave_pubblica: alice_pk.clone(),
            epoca: 1,
            firma: member_sig.clone(),
            revoche: Vec::new(),
        })
        .unwrap();
    relay
        .esegui(ComandoRelay::UniscitiAlGruppo {
            sessione: s_alice_phone.clone(),
            richiesta: RichiestaId::new("req-join-phone").unwrap(),
            group_id: group_id.clone(),
            nome: group_name,
            creatore_id: alice_tid,
            creatore_nickname: "alice".to_owned(),
            creatore_identity_nickname: Some("alice".to_owned()),
            creatore_chiave_pubblica: alice_pk,
            epoca: 1,
            firma: member_sig,
            revoche: Vec::new(),
        })
        .unwrap();
    let send_events = relay
        .esegui(ComandoRelay::InstradaMessaggioGruppo {
            sessione: s_alice_phone.clone(),
            richiesta: RichiestaId::new("req-send-phone").unwrap(),
            group_id,
            corpo: CorpoCifrato::new("payload").unwrap(),
        })
        .unwrap();
    assert!(send_events.iter().any(|ev| matches!(
        ev,
        EventoRelay::InstradamentoMultiplo {
            destinatari,
            ricevuto: EventoSessione::MessaggioGruppoRicevuto { mittente_device_id: Some(dev), .. },
            ..
        } if destinatari.contains(&s_alice_laptop) && dev == &phone_id
    )));

    // Laptop disconnects while phone remains online -> zero grace periods and contact still online
    let laptop_disc = relay
        .esegui(ComandoRelay::Disconnetti {
            sessione: s_alice_laptop,
        })
        .unwrap();
    assert_eq!(relay.snapshot_stato().grace_period_sessions, 0);
    assert!(laptop_disc.iter().any(|ev| matches!(
        ev,
        EventoRelay::Consegna {
            sessione,
            evento: EventoSessione::PresenzaCambiata { presenza, devices, .. },
        } if *sessione == s_bob && presenza.online() && devices == &vec![phone_id.clone()]
    )));

    // Last device (phone) disconnects -> now Alice goes offline and enters grace/offline state
    let last_disc = relay
        .esegui(ComandoRelay::Disconnetti {
            sessione: s_alice_phone,
        })
        .unwrap();
    assert!(last_disc.iter().any(|ev| matches!(
        ev,
        EventoRelay::Consegna {
            sessione,
            evento: EventoSessione::PresenzaCambiata { presenza, devices, .. },
        } if *sessione == s_bob && !presenza.online() && devices.is_empty()
    )));
}

type WsClient = WebSocketStream<MaybeTlsStream<tokio::net::TcpStream>>;

struct TempDb {
    path: PathBuf,
}

impl TempDb {
    fn new(name: &str) -> Self {
        let unique = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let path = std::env::temp_dir().join(format!("tacitus_{name}_{unique}.db"));
        let _ = std::fs::remove_file(&path);
        Self { path }
    }
}

impl Drop for TempDb {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.path);
        let _ = std::fs::remove_file(format!("{}-wal", self.path.display()));
        let _ = std::fs::remove_file(format!("{}-shm", self.path.display()));
    }
}

struct WsTestServer {
    address: std::net::SocketAddr,
    relay: RelayHandle,
    arresto: Option<oneshot::Sender<()>>,
    server: tokio::task::JoinHandle<()>,
    actor: tokio::task::JoinHandle<()>,
}

impl WsTestServer {
    async fn start(db_path: &std::path::Path) -> Self {
        let store = SqliteStore::open(Some(db_path)).unwrap();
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
                database_path: None,
                vapid: None,
                ice_stun_urls: vec![],
                turn: None,
                media_token_secret: None,
            },
        );
        let (arresto, arresto_rx) = oneshot::channel::<()>();
        let server = tokio::spawn(async move {
            axum::serve(
                listener,
                router.into_make_service_with_connect_info::<std::net::SocketAddr>(),
            )
            .with_graceful_shutdown(async move {
                let _ = arresto_rx.await;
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

    async fn shutdown(mut self) {
        if let Some(tx) = self.arresto.take() {
            let _ = tx.send(());
        }
        let _ = self.server.await;
        let _ = self.relay.arresta().await;
        let _ = self.actor.await;
    }
}

async fn ws_open(address: std::net::SocketAddr) -> WsClient {
    let mut request = format!("ws://{address}/ws").into_client_request().unwrap();
    request
        .headers_mut()
        .insert("origin", HeaderValue::from_static("http://localhost"));
    let (socket, _) = connect_async(request).await.unwrap();
    socket
}

async fn ws_send(socket: &mut WsClient, frame: Value) {
    socket
        .send(Message::Text(frame.to_string().into()))
        .await
        .unwrap();
}

async fn ws_next_json(socket: &mut WsClient) -> Value {
    loop {
        let raw = timeout(Duration::from_secs(5), socket.next())
            .await
            .expect("timed out waiting for ws frame")
            .expect("ws stream ended")
            .expect("ws error");
        match raw {
            Message::Text(text) => return serde_json::from_str(text.as_str()).unwrap(),
            Message::Ping(_) | Message::Pong(_) => continue,
            other => panic!("unexpected ws message: {other:?}"),
        }
    }
}

async fn ws_wait_for_type(socket: &mut WsClient, expected_type: &str) -> Value {
    let mut skipped = Vec::new();
    for _ in 0..32 {
        let frame = ws_next_json(socket).await;
        if frame["type"] == expected_type {
            return frame;
        }
        skipped.push(frame);
    }
    panic!("did not receive {expected_type}; saw: {skipped:?}");
}

async fn ws_connect_symmetric_device(
    address: std::net::SocketAddr,
    sk: &HybridSigningKey,
    doc: &IdentityDocument,
    display_nickname: &str,
    device_id: &str,
    label: &str,
    blocked_ids: &[&str],
) -> (WsClient, Value, Vec<Value>) {
    let mut socket = ws_open(address).await;
    let challenge = ws_next_json(&mut socket).await;
    assert_eq!(challenge["type"], "auth.challenge");
    let nonce = URL_SAFE_NO_PAD
        .decode(challenge["nonce"].as_str().unwrap())
        .unwrap();
    let sig = sk
        .sign(&authentication_payload(doc, &nonce).unwrap())
        .unwrap();
    ws_send(
        &mut socket,
        json!({
            "v": 5,
            "type": "auth.respond",
            "nickname": display_nickname,
            "identity_nickname": doc.nickname(),
            "public_key": URL_SAFE_NO_PAD.encode(doc.public_key()),
            "signature": URL_SAFE_NO_PAD.encode(&sig),
            "features": ["offline_delivery", "groups", "reconnect_receipt"],
            "device_id": device_id,
            "label": label,
        }),
    )
    .await;
    ws_send(
        &mut socket,
        json!({
            "v": 5,
            "type": "contact.blocks.sync",
            "tacitus_ids": blocked_ids,
        }),
    )
    .await;
    let ready = ws_next_json(&mut socket).await;
    if ready["type"] == "error" {
        return (socket, ready, Vec::new());
    }
    assert_eq!(ready["type"], "auth.ready");
    let mut initial = Vec::new();
    loop {
        let frame = ws_next_json(&mut socket).await;
        let done = frame["type"] == "queue.drained";
        initial.push(frame);
        if done {
            break;
        }
    }
    (socket, ready, initial)
}

#[tokio::test]
async fn symmetric_multi_device_ws_equal_privileges_block_merge_targeted_offline_and_revocation() {
    // Given: two symmetric devices for Alice + Bob + Dave over live WebSocket + SQLite persistence
    let db = TempDb::new("ws_sym_multi_dev");
    let srv = WsTestServer::start(&db.path).await;

    let (alice_sk, alice_pk) = keypair(61);
    let alice_doc = IdentityDocument::new("alice", alice_pk.clone()).unwrap();
    let alice_tid = format_tacitus_id(alice_doc.id());
    let dev_a = generate_device_id().unwrap();
    let dev_b = generate_device_id().unwrap();

    let (bob_sk, bob_pk) = keypair(62);
    let bob_doc = IdentityDocument::new("bob", bob_pk.clone()).unwrap();
    let bob_tid = format_tacitus_id(bob_doc.id());
    let bob_dev = generate_device_id().unwrap();

    let (dave_sk, dave_pk) = keypair(63);
    let dave_doc = IdentityDocument::new("dave", dave_pk).unwrap();
    let dave_tid = format_tacitus_id(dave_doc.id());
    let dave_dev = generate_device_id().unwrap();

    let (mut ws_alice_a, ready_a, _) = ws_connect_symmetric_device(
        srv.address,
        &alice_sk,
        &alice_doc,
        "alice",
        &dev_a,
        "Workstation",
        &[&dave_tid],
    )
    .await;
    assert_eq!(ready_a["device_id"], dev_a);

    // Connect Alice's second device B simultaneously (neither kicks the other, empty block sync merges safely)
    let (mut ws_alice_b, ready_b, _) = ws_connect_symmetric_device(
        srv.address,
        &alice_sk,
        &alice_doc,
        "alice",
        &dev_b,
        "Phone",
        &[],
    )
    .await;
    assert_eq!(ready_b["device_id"], dev_b);
    let dev_online_on_a = ws_wait_for_type(&mut ws_alice_a, "device.presence").await;
    assert_eq!(dev_online_on_a["device_id"], dev_b);
    assert_eq!(dev_online_on_a["label"], "Phone");
    assert_eq!(dev_online_on_a["online"], true);

    // Connect Dave and verify Alice's block merged on B (not wiped by B's empty contact.blocks.sync)
    let (mut ws_dave, _, _) = ws_connect_symmetric_device(
        srv.address,
        &dave_sk,
        &dave_doc,
        "dave",
        &dave_dev,
        "Dave",
        &[],
    )
    .await;
    ws_send(
        &mut ws_alice_b,
        json!({ "v": 5, "type": "contact.add", "request_id": "add-blocked-dave", "tacitus_id": dave_tid }),
    )
    .await;
    let blocked_err = ws_wait_for_type(&mut ws_alice_b, "error").await;
    assert_eq!(blocked_err["code"], "contact_unavailable");
    ws_dave.close(None).await.unwrap();

    // device.list from B returns real labels & NEVER "Dispositivo principale"
    ws_send(
        &mut ws_alice_b,
        json!({ "v": 5, "type": "device.list", "request_id": "dl-1" }),
    )
    .await;
    let list_state = ws_wait_for_type(&mut ws_alice_b, "device.list.state").await;
    let listed = list_state["devices"].as_array().unwrap();
    assert_eq!(listed.len(), 2);
    assert!(
        listed
            .iter()
            .all(|d| d["label"] != "Dispositivo principale" && d["online"] == true)
    );
    assert!(
        listed
            .iter()
            .any(|d| d["device_id"] == dev_a && d["label"] == "Workstation")
    );
    assert!(
        listed
            .iter()
            .any(|d| d["device_id"] == dev_b && d["label"] == "Phone")
    );

    // Only connecting with the EXACT same (tacitus_id, dev_a) replaces dev_a (without disturbing dev_b)
    let (ws_alice_a_dup, _, _) = ws_connect_symmetric_device(
        srv.address,
        &alice_sk,
        &alice_doc,
        "alice",
        &dev_a,
        "Workstation",
        &[],
    )
    .await;
    let old_a_closed = timeout(Duration::from_secs(3), ws_alice_a.next())
        .await
        .unwrap();
    match old_a_closed {
        Some(Ok(Message::Close(Some(frame)))) => {
            assert_eq!(u16::from(frame.code), 1000);
        }
        other => panic!("expected clean session_replaced close frame, got: {other:?}"),
    }
    ws_alice_a = ws_alice_a_dup;

    // Equal group privileges from dev_b: match Bob, invite Bob to group from dev_b, both dev_a and dev_b join
    let (mut ws_bob, _, _) = ws_connect_symmetric_device(
        srv.address,
        &bob_sk,
        &bob_doc,
        "bob",
        &bob_dev,
        "BobTab",
        &[],
    )
    .await;
    ws_send(
        &mut ws_alice_b,
        json!({ "v": 5, "type": "contact.add", "request_id": "ca-b", "tacitus_id": bob_tid }),
    )
    .await;
    ws_send(
        &mut ws_bob,
        json!({ "v": 5, "type": "contact.add", "request_id": "cb-a", "tacitus_id": alice_tid }),
    )
    .await;
    let bob_match = ws_wait_for_type(&mut ws_bob, "contact.matched").await;
    assert_eq!(bob_match["online"], true);
    let bob_match_devs = bob_match["devices"].as_array().unwrap();
    assert_eq!(bob_match_devs.len(), 2);

    let gid_str = generate_group_id().unwrap();
    let gid_bytes = parse_group_id(&gid_str).unwrap();
    let alice_join_sig = alice_sk
        .sign(&group_member_payload(&gid_bytes, alice_doc.id(), alice_doc.id(), 1, "Team").unwrap())
        .unwrap();
    let bob_cert_sig = alice_sk
        .sign(&group_member_payload(&gid_bytes, alice_doc.id(), bob_doc.id(), 1, "Team").unwrap())
        .unwrap();
    ws_send(
        &mut ws_alice_b,
        json!({
            "v": 5,
            "type": "group.join",
            "request_id": "gj-b",
            "group_id": gid_str,
            "group_name": "Team",
            "creator_id": alice_tid,
            "creator_nickname": "alice",
            "creator_identity_nickname": "alice",
            "creator_public_key": URL_SAFE_NO_PAD.encode(&alice_pk),
            "member_epoch": 1,
            "member_signature": URL_SAFE_NO_PAD.encode(&alice_join_sig),
            "revocations": [],
        }),
    )
    .await;
    let _ = ws_wait_for_type(&mut ws_alice_b, "group.state").await;

    ws_send(
        &mut ws_alice_b,
        json!({
            "v": 5,
            "type": "group.invite.send",
            "request_id": "gi-b",
            "group_id": gid_str,
            "group_name": "Team",
            "target_id": bob_tid,
            "creator_nickname": "alice",
            "creator_identity_nickname": "alice",
            "creator_public_key": URL_SAFE_NO_PAD.encode(&alice_pk),
            "member_epoch": 1,
            "member_signature": URL_SAFE_NO_PAD.encode(&bob_cert_sig),
        }),
    )
    .await;
    let _ = ws_wait_for_type(&mut ws_alice_b, "group.invite.sent").await;
    let inv_on_bob = ws_wait_for_type(&mut ws_bob, "group.invite.received").await;
    assert_eq!(inv_on_bob["group_id"], gid_str);

    ws_send(
        &mut ws_bob,
        json!({ "v": 5, "type": "group.invite.respond", "request_id": "gir", "group_id": gid_str, "accepted": true }),
    )
    .await;
    let bob_gstate = ws_wait_for_type(&mut ws_bob, "group.state").await;
    assert_eq!(bob_gstate["members"].as_array().unwrap().len(), 2);

    // Now Alice's dev_a ALSO joins the group -> dev_b AND Bob discover dev_a, and group messages fan out to all other sessions
    ws_send(
        &mut ws_alice_a,
        json!({
            "v": 5,
            "type": "group.join",
            "request_id": "gj-a",
            "group_id": gid_str,
            "group_name": "Team",
            "creator_id": alice_tid,
            "creator_nickname": "alice",
            "creator_identity_nickname": "alice",
            "creator_public_key": URL_SAFE_NO_PAD.encode(&alice_pk),
            "member_epoch": 1,
            "member_signature": URL_SAFE_NO_PAD.encode(&alice_join_sig),
            "revocations": [],
        }),
    )
    .await;
    let state_a = ws_wait_for_type(&mut ws_alice_a, "group.state").await;
    let alice_member = state_a["members"]
        .as_array()
        .unwrap()
        .iter()
        .find(|m| m["tacitus_id"] == alice_tid)
        .unwrap();
    assert_eq!(alice_member["device_ids"].as_array().unwrap().len(), 2);
    let online_on_bob = ws_wait_for_type(&mut ws_bob, "group.member.online").await;
    assert_eq!(online_on_bob["device_id"], dev_a);

    ws_send(
        &mut ws_alice_a,
        json!({ "v": 5, "type": "group.message.send", "request_id": "gm-1", "group_id": gid_str, "body": "grp-cipher-from-a" }),
    )
    .await;
    let bob_gm = ws_wait_for_type(&mut ws_bob, "group.message.received").await;
    assert_eq!(bob_gm["from_device_id"], dev_a);
    assert_eq!(bob_gm["body"], "grp-cipher-from-a");
    let b_gm = ws_wait_for_type(&mut ws_alice_b, "group.message.received").await;
    assert_eq!(b_gm["from_device_id"], dev_a);
    assert_eq!(b_gm["body"], "grp-cipher-from-a");

    // Device-targeted offline_queue isolation: both Alice devices disconnect, Bob queues 1 msg for dev_a and 1 msg for dev_b
    ws_alice_a.close(None).await.unwrap();
    let bob_pres_partial = ws_wait_for_type(&mut ws_bob, "presence.changed").await;
    assert_eq!(bob_pres_partial["online"], true);
    assert_eq!(bob_pres_partial["devices"], json!([dev_b]));
    let bob_grp_partial = ws_wait_for_type(&mut ws_bob, "group.member.offline").await;
    assert_eq!(bob_grp_partial["device_id"], dev_a);
    assert_eq!(bob_grp_partial["online"], true);

    ws_alice_b.close(None).await.unwrap();
    let bob_pres_off = ws_wait_for_type(&mut ws_bob, "presence.changed").await;
    assert_eq!(bob_pres_off["online"], false);

    ws_send(
        &mut ws_bob,
        json!({ "v": 5, "type": "message.send", "request_id": "msg-a", "to_id": alice_tid, "to_device_id": dev_a, "body": "secret-for-a" }),
    )
    .await;
    let ack_a = ws_wait_for_type(&mut ws_bob, "message.sent").await;
    assert_eq!(ack_a["queued"], true);
    ws_send(
        &mut ws_bob,
        json!({ "v": 5, "type": "message.send", "request_id": "msg-b", "to_id": alice_tid, "to_device_id": dev_b, "body": "secret-for-b" }),
    )
    .await;
    let ack_b = ws_wait_for_type(&mut ws_bob, "message.sent").await;
    assert_eq!(ack_b["queued"], true);

    // dev_b reconnects FIRST -> MUST drain ONLY secret-for-b (never stealing secret-for-a!)
    let (mut ws_alice_b2, _, init_b2) = ws_connect_symmetric_device(
        srv.address,
        &alice_sk,
        &alice_doc,
        "alice",
        &dev_b,
        "Phone",
        &[],
    )
    .await;
    let drained_b_msgs: Vec<&Value> = init_b2
        .iter()
        .filter(|f| f["type"] == "message.received")
        .collect();
    assert_eq!(drained_b_msgs.len(), 1);
    assert_eq!(drained_b_msgs[0]["body"], "secret-for-b");
    assert_eq!(drained_b_msgs[0]["from_device_id"], bob_dev);

    // dev_a reconnects SECOND -> drains secret-for-a
    let (mut ws_alice_a2, _, init_a2) = ws_connect_symmetric_device(
        srv.address,
        &alice_sk,
        &alice_doc,
        "alice",
        &dev_a,
        "Workstation",
        &[],
    )
    .await;
    let drained_a_msgs: Vec<&Value> = init_a2
        .iter()
        .filter(|f| f["type"] == "message.received")
        .collect();
    assert_eq!(drained_a_msgs.len(), 1);
    assert_eq!(drained_a_msgs[0]["body"], "secret-for-a");

    // Equal revocation privilege: dev_b cannot self-revoke, CAN revoke dev_a, and revoked dev_a is rejected on reconnect!
    let dev_b_bytes = parse_device_id(&dev_b).unwrap();
    let self_rev_sig = alice_sk
        .sign(&device_revocation_payload(alice_doc.id(), &dev_b_bytes, 2).unwrap())
        .unwrap();
    ws_send(
        &mut ws_alice_b2,
        json!({
            "v": 5,
            "type": "device.revoke",
            "request_id": "self-rev",
            "target_device_id": dev_b,
            "epoch": 2,
            "auth_kind": "direct",
            "signature": URL_SAFE_NO_PAD.encode(&self_rev_sig),
        }),
    )
    .await;
    let self_rev_err = ws_wait_for_type(&mut ws_alice_b2, "error").await;
    assert_eq!(self_rev_err["code"], "invalid_request");

    let dev_a_bytes = parse_device_id(&dev_a).unwrap();
    let rev_a_sig = alice_sk
        .sign(&device_revocation_payload(alice_doc.id(), &dev_a_bytes, 2).unwrap())
        .unwrap();
    ws_send(
        &mut ws_alice_b2,
        json!({
            "v": 5,
            "type": "device.revoke",
            "request_id": "rev-a",
            "target_device_id": dev_a,
            "epoch": 2,
            "auth_kind": "direct",
            "signature": URL_SAFE_NO_PAD.encode(&rev_a_sig),
        }),
    )
    .await;
    let _ = ws_wait_for_type(&mut ws_alice_b2, "device.revoked").await;
    let closed_a2 = timeout(Duration::from_secs(3), ws_alice_a2.next())
        .await
        .unwrap();
    match closed_a2 {
        Some(Ok(Message::Close(Some(frame)))) => {
            assert_eq!(u16::from(frame.code), 4001);
        }
        other => panic!("expected device_revoked 4001 close frame on revoke, got: {other:?}"),
    }

    // Reconnect attempt by revoked dev_a returns "device_revoked"
    let (mut ws_revoked_retry, retry_ready, _) = ws_connect_symmetric_device(
        srv.address,
        &alice_sk,
        &alice_doc,
        "alice",
        &dev_a,
        "Workstation",
        &[],
    )
    .await;
    assert_eq!(retry_ready["type"], "error");
    assert_eq!(retry_ready["code"], "device_revoked");
    let _ = ws_revoked_retry.close(None).await;

    ws_alice_b2.close(None).await.unwrap();
    ws_bob.close(None).await.unwrap();
    srv.shutdown().await;
}

#[tokio::test]
async fn opaque_pairing_key_bundle_ws_handoff_one_time_delivery_and_size_cap() {
    // Given: Alice authorizes a pairing device with an opaque encrypted key_bundle, persisted across server restart
    let db = TempDb::new("ws_key_bundle");
    let (alice_sk, alice_pk) = keypair(71);
    let alice_doc = IdentityDocument::new("alice", alice_pk.clone()).unwrap();
    let alice_tid = format_tacitus_id(alice_doc.id());
    let dev_a = generate_device_id().unwrap();

    let (pair_sk, pair_pk) = keypair(72);
    let pair_dev = generate_device_id().unwrap();
    let pair_bytes = parse_device_id(&pair_dev).unwrap();

    {
        let srv = WsTestServer::start(&db.path).await;
        let (mut ws_alice, _, _) = ws_connect_symmetric_device(
            srv.address,
            &alice_sk,
            &alice_doc,
            "alice",
            &dev_a,
            "PrimaryFreeDesktop",
            &[],
        )
        .await;

        let cert_sig = alice_sk
            .sign(
                &device_certificate_payload(alice_doc.id(), &pair_bytes, &pair_pk, "New Tablet", 1)
                    .unwrap(),
            )
            .unwrap();
        // Oversized key_bundle (> 32 KiB) must be rejected cleanly with payload_too_large
        ws_send(
            &mut ws_alice,
            json!({
                "v": 5,
                "type": "device.authorize",
                "request_id": "auth-too-big",
                "device_id": pair_dev,
                "label": "New Tablet",
                "device_public_key": URL_SAFE_NO_PAD.encode(&pair_pk),
                "epoch": 1,
                "auth_kind": "direct",
                "signature": URL_SAFE_NO_PAD.encode(&cert_sig),
                "key_bundle": "x".repeat(32 * 1024 + 1),
            }),
        )
        .await;
        let err = ws_wait_for_type(&mut ws_alice, "error").await;
        assert_eq!(err["code"], "payload_too_large");

        // Valid opaque key_bundle is accepted
        let opaque_blob = "v1.opaque-sealed-identity-key-bundle-ciphertext";
        ws_send(
            &mut ws_alice,
            json!({
                "v": 5,
                "type": "device.authorize",
                "request_id": "auth-ok",
                "device_id": pair_dev,
                "label": "New Tablet",
                "device_public_key": URL_SAFE_NO_PAD.encode(&pair_pk),
                "epoch": 1,
                "auth_kind": "direct",
                "signature": URL_SAFE_NO_PAD.encode(&cert_sig),
                "key_bundle": opaque_blob,
            }),
        )
        .await;
        let auth_ack = ws_wait_for_type(&mut ws_alice, "device.authorized").await;
        assert_eq!(auth_ack["request_id"], "auth-ok");
        ws_alice.close(None).await.unwrap();
        srv.shutdown().await;
    }

    // When: server restarts and the pairing device polls with device_auth_payload
    let srv2 = WsTestServer::start(&db.path).await;
    let poll_once = |address: std::net::SocketAddr| {
        let alice_id_bytes = *alice_doc.id();
        let alice_tid = alice_tid.clone();
        let pair_dev = pair_dev.clone();
        let pair_sk = pair_sk.clone();
        let pair_pk = pair_pk.clone();
        async move {
            let mut sock = ws_open(address).await;
            let ch = ws_next_json(&mut sock).await;
            let nonce_b64 = ch["nonce"].as_str().unwrap().to_owned();
            let payload =
                device_auth_payload(&alice_id_bytes, &pair_bytes, &pair_pk, &nonce_b64).unwrap();
            let sig = pair_sk.sign(&payload).unwrap();
            ws_send(
                &mut sock,
                json!({
                    "v": 5,
                    "type": "auth.respond",
                    "nickname": "pairing",
                    "public_key": URL_SAFE_NO_PAD.encode(&pair_pk),
                    "signature": URL_SAFE_NO_PAD.encode(&sig),
                    "features": ["offline_delivery", "groups"],
                    "device_id": pair_dev,
                    "tacitus_id": alice_tid,
                }),
            )
            .await;
            ws_send(
                &mut sock,
                json!({ "v": 5, "type": "contact.blocks.sync", "tacitus_ids": [] }),
            )
            .await;
            let ready = ws_next_json(&mut sock).await;
            sock.close(None).await.unwrap();
            ready
        }
    };

    let first_ready = poll_once(srv2.address).await;
    // Then: first auth.ready delivers key_bundle once, and second poll receives NO key_bundle
    assert_eq!(first_ready["type"], "auth.ready");
    assert_eq!(
        first_ready["key_bundle"],
        "v1.opaque-sealed-identity-key-bundle-ciphertext"
    );
    let second_ready = poll_once(srv2.address).await;
    assert_eq!(second_ready["type"], "auth.ready");
    assert!(second_ready.get("key_bundle").is_none());

    srv2.shutdown().await;
}

#[tokio::test]
async fn signed_nickname_update_broadcasts_persists_and_preserves_crypto_proofs() {
    // Given: Alice ("alice_orig") connected on dev_a + dev_b, matched with Bob, group creator of G,
    //        and pending contact.request to offline Carol + group.invite to offline Dave
    let db = TempDb::new("ws_nickname_update");
    let (alice_sk, alice_pk) = keypair(81);
    let alice_doc = IdentityDocument::new("alice_orig", alice_pk.clone()).unwrap();
    let alice_tid = format_tacitus_id(alice_doc.id());
    let dev_a = generate_device_id().unwrap();
    let dev_b = generate_device_id().unwrap();
    let dev_c = generate_device_id().unwrap();

    let (bob_sk, bob_pk) = keypair(82);
    let bob_doc = IdentityDocument::new("bob", bob_pk.clone()).unwrap();
    let bob_tid = format_tacitus_id(bob_doc.id());
    let bob_dev = generate_device_id().unwrap();

    let (carol_sk, carol_pk) = keypair(83);
    let carol_doc = IdentityDocument::new("carol", carol_pk.clone()).unwrap();
    let carol_tid = format_tacitus_id(carol_doc.id());
    let carol_dev = generate_device_id().unwrap();

    let (dave_sk, dave_pk) = keypair(84);
    let dave_doc = IdentityDocument::new("dave", dave_pk.clone()).unwrap();
    let dave_tid = format_tacitus_id(dave_doc.id());
    let dave_dev = generate_device_id().unwrap();

    let gid_str = generate_group_id().unwrap();
    let gid_bytes = parse_group_id(&gid_str).unwrap();
    let alice_join_sig = alice_sk
        .sign(
            &group_member_payload(&gid_bytes, alice_doc.id(), alice_doc.id(), 1, "RoomNick")
                .unwrap(),
        )
        .unwrap();
    let bob_cert_sig = alice_sk
        .sign(
            &group_member_payload(&gid_bytes, alice_doc.id(), bob_doc.id(), 1, "RoomNick").unwrap(),
        )
        .unwrap();
    let dave_cert_sig = alice_sk
        .sign(
            &group_member_payload(&gid_bytes, alice_doc.id(), dave_doc.id(), 1, "RoomNick")
                .unwrap(),
        )
        .unwrap();
    // Cryptographic receipts/certificates signed BEFORE nickname change (must stay valid AFTER!):
    let reconnect_sig = alice_sk
        .sign(&reconnect_receipt_payload(bob_doc.id(), alice_doc.id()).unwrap())
        .unwrap();
    let revoke_dave_sig = alice_sk
        .sign(&group_revoke_payload(&gid_bytes, alice_doc.id(), dave_doc.id(), 2).unwrap())
        .unwrap();
    let dissolve_sig = alice_sk
        .sign(&group_dissolve_payload(&gid_bytes, alice_doc.id()).unwrap())
        .unwrap();

    {
        let srv = WsTestServer::start(&db.path).await;
        // Connect offline Carol & Dave once so their offline_delivery meta is persisted, then disconnect
        let (mut ws_carol, _, _) = ws_connect_symmetric_device(
            srv.address,
            &carol_sk,
            &carol_doc,
            "carol",
            &carol_dev,
            "Carol",
            &[],
        )
        .await;
        ws_carol.close(None).await.unwrap();
        let (mut ws_dave, _, _) = ws_connect_symmetric_device(
            srv.address,
            &dave_sk,
            &dave_doc,
            "dave",
            &dave_dev,
            "Dave",
            &[],
        )
        .await;
        ws_dave.close(None).await.unwrap();

        let (mut ws_alice_a, _, _) = ws_connect_symmetric_device(
            srv.address,
            &alice_sk,
            &alice_doc,
            "alice_orig",
            &dev_a,
            "DevA",
            &[],
        )
        .await;
        let (mut ws_alice_b, _, _) = ws_connect_symmetric_device(
            srv.address,
            &alice_sk,
            &alice_doc,
            "alice_orig",
            &dev_b,
            "DevB",
            &[],
        )
        .await;
        let (mut ws_bob, _, _) = ws_connect_symmetric_device(
            srv.address,
            &bob_sk,
            &bob_doc,
            "bob",
            &bob_dev,
            "Bob",
            &[],
        )
        .await;

        // Match Alice & Bob, join group G for Alice & Bob, send async contact.request to offline Carol + group invite to offline Dave
        ws_send(
            &mut ws_alice_a,
            json!({ "v": 5, "type": "contact.add", "request_id": "ca-b", "tacitus_id": bob_tid }),
        )
        .await;
        ws_send(
            &mut ws_bob,
            json!({ "v": 5, "type": "contact.add", "request_id": "cb-a", "tacitus_id": alice_tid }),
        )
        .await;
        let _ = ws_wait_for_type(&mut ws_bob, "contact.matched").await;
        let _ = ws_wait_for_type(&mut ws_alice_a, "contact.matched").await;

        let pow_nonce = u64::from(
            solve_contact_request_pow(alice_doc.id(), carol_doc.id(), CONTACT_REQUEST_POW_BITS)
                .unwrap(),
        );
        ws_send(
            &mut ws_alice_a,
            json!({ "v": 5, "type": "contact.request", "request_id": "cr-c", "tacitus_id": carol_tid, "pow_nonce": pow_nonce }),
        )
        .await;
        let _ = ws_wait_for_type(&mut ws_alice_a, "contact.request.sent").await;

        ws_send(
            &mut ws_alice_a,
            json!({
                    "v": 5,
                    "type": "group.join",
                    "request_id": "gj-a",
                    "group_id": gid_str,
                    "group_name": "RoomNick",
                    "creator_id": alice_tid,
                    "creator_nickname": "alice_orig",
                    "creator_identity_nickname": "alice_orig",
                    "creator_public_key": URL_SAFE_NO_PAD.encode(&alice_pk),
                    "member_epoch": 1,
                "member_signature": URL_SAFE_NO_PAD.encode(&alice_join_sig),
                "revocations": [],
            }),
        )
        .await;
        let _ = ws_wait_for_type(&mut ws_alice_a, "group.state").await;
        ws_send(
            &mut ws_bob,
            json!({
                "v": 5,
                "type": "group.join",
                "request_id": "gj-b",
                "group_id": gid_str,
                "group_name": "RoomNick",
                "creator_id": alice_tid,
                "creator_nickname": "alice_orig",
                "creator_identity_nickname": "alice_orig",
                "creator_public_key": URL_SAFE_NO_PAD.encode(&alice_pk),
                "member_epoch": 1,
                "member_signature": URL_SAFE_NO_PAD.encode(&bob_cert_sig),
                "revocations": [],
            }),
        )
        .await;
        let _ = ws_wait_for_type(&mut ws_bob, "group.state").await;

        ws_send(
            &mut ws_alice_a,
            json!({
                "v": 5,
                "type": "group.invite.send",
                "request_id": "gi-d",
                "group_id": gid_str,
                "group_name": "RoomNick",
                "target_id": dave_tid,
                "creator_nickname": "alice_orig",
                "creator_identity_nickname": "alice_orig",
                "creator_public_key": URL_SAFE_NO_PAD.encode(&alice_pk),
                "member_epoch": 1,
                "member_signature": URL_SAFE_NO_PAD.encode(&dave_cert_sig),
            }),
        )
        .await;
        let _ = ws_wait_for_type(&mut ws_alice_a, "group.invite.sent").await;

        // Invalid signature MUST be rejected
        ws_send(
            &mut ws_alice_a,
            json!({
                "v": 5,
                "type": "identity.nickname.update",
                "request_id": "nick-bad",
                "nickname": "BadSigNick",
                "updated_at": 100,
                "signature": URL_SAFE_NO_PAD.encode([0_u8; 64]),
            }),
        )
        .await;
        let bad_sig_err = ws_wait_for_type(&mut ws_alice_a, "error").await;
        assert_eq!(bad_sig_err["code"], "invalid_request");

        // When: valid signed identity.nickname.update -> broadcasts to dev_b, online Bob contact & group room
        let nick_payload = nickname_update_payload(alice_doc.id(), "Alice_Nova", 100).unwrap();
        let nick_sig = alice_sk.sign(&nick_payload).unwrap();
        ws_send(
            &mut ws_alice_a,
            json!({
                "v": 5,
                "type": "identity.nickname.update",
                "request_id": "nick-1",
                "nickname": "Alice_Nova",
                "updated_at": 100,
                "signature": URL_SAFE_NO_PAD.encode(&nick_sig),
            }),
        )
        .await;

        let ack_a = ws_wait_for_type(&mut ws_alice_a, "identity.nickname.updated").await;
        assert_eq!(ack_a["nickname"], "alice_nova");
        assert_eq!(ack_a["updated_at"], 100);
        let upd_b = ws_wait_for_type(&mut ws_alice_b, "identity.nickname.updated").await;
        assert_eq!(upd_b["nickname"], "alice_nova");
        let contact_upd = ws_wait_for_type(&mut ws_bob, "contact.nickname.updated").await;
        assert_eq!(contact_upd["tacitus_id"], alice_tid);
        assert_eq!(contact_upd["nickname"], "alice_nova");
        let grp_upd = ws_wait_for_type(&mut ws_bob, "group.member.nickname.updated").await;
        assert_eq!(grp_upd["group_id"], gid_str);
        assert_eq!(grp_upd["tacitus_id"], alice_tid);
        assert_eq!(grp_upd["nickname"], "alice_nova");

        // Replay with non-increasing timestamp (100 <= 100) MUST be rejected
        let replay_payload = nickname_update_payload(alice_doc.id(), "Replay", 100).unwrap();
        let replay_sig = alice_sk.sign(&replay_payload).unwrap();
        ws_send(
            &mut ws_alice_a,
            json!({
            "v": 5,
            "type": "identity.nickname.update",
            "request_id": "nick-replay",
            "nickname": "Replay",
            "updated_at": 100,
            "signature": URL_SAFE_NO_PAD.encode(&replay_sig),
            }),
        )
        .await;
        let replay_err = ws_wait_for_type(&mut ws_alice_a, "error").await;
        assert_eq!(replay_err["code"], "invalid_request");

        ws_alice_a.close(None).await.unwrap();
        ws_alice_b.close(None).await.unwrap();
        ws_bob.close(None).await.unwrap();
        srv.shutdown().await;
    }

    // Then: after server restart:
    let srv2 = WsTestServer::start(&db.path).await;

    // 1. Stale device dev_c authenticating with old display nickname preserves "alice_nova" and immutable identity_nickname!
    let (mut ws_alice_c, ready_c, _) = ws_connect_symmetric_device(
        srv2.address,
        &alice_sk,
        &alice_doc,
        "alice_orig",
        &dev_c,
        "OldCacheDev",
        &[],
    )
    .await;
    assert_eq!(ready_c["nickname"], "alice_nova");
    assert_eq!(ready_c["identity_nickname"], "alice_orig");
    assert_eq!(ready_c["tacitus_id"], alice_tid);

    // 2. Offline Carol connects -> receives updated contact.request.received ("alice_nova")
    let (mut ws_carol2, _, init_carol) = ws_connect_symmetric_device(
        srv2.address,
        &carol_sk,
        &carol_doc,
        "carol",
        &carol_dev,
        "Carol",
        &[],
    )
    .await;
    let req_frame = init_carol
        .iter()
        .find(|f| f["type"] == "contact.request.received")
        .unwrap();
    assert_eq!(req_frame["nickname"], "alice_nova");
    ws_carol2.close(None).await.unwrap();

    // 3. Offline Dave connects -> receives group invite with updated creator_nickname + immutable creator_identity_nickname
    let (mut ws_dave2, _, init_dave) = ws_connect_symmetric_device(
        srv2.address,
        &dave_sk,
        &dave_doc,
        "dave",
        &dave_dev,
        "Dave",
        &[],
    )
    .await;
    let dave_inv = init_dave
        .iter()
        .find(|f| f["type"] == "group.invite.received")
        .unwrap();
    assert_eq!(dave_inv["creator_nickname"], "alice_nova");
    assert_eq!(dave_inv["creator_identity_nickname"], "alice_orig");

    ws_send(
        &mut ws_dave2,
        json!({ "v": 5, "type": "group.invite.respond", "request_id": "dave-acc", "group_id": gid_str, "accepted": true }),
    )
    .await;
    let dave_gstate = ws_wait_for_type(&mut ws_dave2, "group.state").await;
    let alice_in_state = dave_gstate["members"]
        .as_array()
        .unwrap()
        .iter()
        .find(|m| m["tacitus_id"] == alice_tid)
        .unwrap();
    assert_eq!(alice_in_state["nickname"], "alice_nova");

    // 4. Bob connects -> contact.matched shows "alice_nova", AND ReconnectReceipt signed BEFORE rename STILL works!
    let (mut ws_bob2, _, init_bob) =
        ws_connect_symmetric_device(srv2.address, &bob_sk, &bob_doc, "bob", &bob_dev, "Bob", &[])
            .await;
    let alice_matched = init_bob
        .iter()
        .find(|f| f["type"] == "contact.matched" && f["tacitus_id"] == alice_tid)
        .unwrap();
    assert_eq!(alice_matched["nickname"], "alice_nova");
    ws_send(
        &mut ws_bob2,
        json!({
            "v": 5,
            "type": "contact.reconnect.sync",
            "request_id": "rs-after-rename",
            "contacts": [{
                "tacitus_id": alice_tid,
                "nickname": alice_doc.nickname(),
                "public_key": URL_SAFE_NO_PAD.encode(&alice_pk),
                "signature": URL_SAFE_NO_PAD.encode(&reconnect_sig),
            }],
        }),
    )
    .await;
    let rs_done = ws_wait_for_type(&mut ws_bob2, "contact.reconnect.synced").await;
    assert_eq!(rs_done["request_id"], "rs-after-rename");

    // 5. GroupRevocation & GroupDissolution signed BEFORE rename STILL verify on the backend after rename!
    ws_send(
        &mut ws_alice_c,
        json!({
            "v": 5,
            "type": "group.member.remove",
            "request_id": "rev-dave",
            "group_id": gid_str,
            "target_id": dave_tid,
            "epoch": 2,
            "revocation_signature": URL_SAFE_NO_PAD.encode(&revoke_dave_sig),
        }),
    )
    .await;
    let rev_ack = ws_wait_for_type(&mut ws_alice_c, "group.member.removed").await;
    assert_eq!(rev_ack["target_id"], dave_tid);

    ws_send(
        &mut ws_alice_c,
        json!({
            "v": 5,
            "type": "group.delete",
            "request_id": "del-g",
            "group_id": gid_str,
            "dissolution_signature": URL_SAFE_NO_PAD.encode(&dissolve_sig),
        }),
    )
    .await;
    let del_ack = ws_wait_for_type(&mut ws_alice_c, "group.deleted").await;
    assert_eq!(del_ack["group_id"], gid_str);

    ws_alice_c.close(None).await.unwrap();
    ws_bob2.close(None).await.unwrap();
    ws_dave2.close(None).await.unwrap();
    srv2.shutdown().await;
}

#[tokio::test]
async fn symmetric_auth_after_pairing_updates_sqlite_linked_devices_public_key_across_restart() {
    // Given: primary dev_a authorizes dev_b with an ephemeral pairing key + key_bundle
    let db = TempDb::new("ws_sym_key_upgrade");
    let (alice_sk, alice_pk) = keypair(91);
    let alice_doc = IdentityDocument::new("alice", alice_pk.clone()).unwrap();
    let alice_tid = format_tacitus_id(alice_doc.id());
    let dev_a = generate_device_id().unwrap();

    let (pair_sk, pair_pk) = keypair(92);
    let dev_b = generate_device_id().unwrap();
    let dev_b_bytes = parse_device_id(&dev_b).unwrap();

    {
        let srv = WsTestServer::start(&db.path).await;
        let (mut ws_a, ready_a, _) = ws_connect_symmetric_device(
            srv.address,
            &alice_sk,
            &alice_doc,
            "alice",
            &dev_a,
            "Desktop",
            &[],
        )
        .await;
        assert!(ready_a.get("nickname_updated_at").is_none());
        assert!(ready_a.get("blocked_ids").is_none());

        let cert_sig = alice_sk
            .sign(
                &device_certificate_payload(
                    alice_doc.id(),
                    &dev_b_bytes,
                    &pair_pk,
                    "PairedPhone",
                    1,
                )
                .unwrap(),
            )
            .unwrap();
        ws_send(
            &mut ws_a,
            json!({
                "v": 5,
                "type": "device.authorize",
                "request_id": "auth-b",
                "device_id": dev_b,
                "label": "PairedPhone",
                "device_public_key": URL_SAFE_NO_PAD.encode(&pair_pk),
                "epoch": 1,
                "auth_kind": "direct",
                "signature": URL_SAFE_NO_PAD.encode(&cert_sig),
                "key_bundle": "v1.sealed-bundle",
            }),
        )
        .await;
        let _ = ws_wait_for_type(&mut ws_a, "device.authorized").await;

        // Device B performs initial pairing auth via DispositivoCollegato (with ephemeral pair_sk)
        let mut ws_pair = ws_open(srv.address).await;
        let ch = ws_next_json(&mut ws_pair).await;
        let nonce_b64 = ch["nonce"].as_str().unwrap().to_owned();
        let pair_sig = pair_sk
            .sign(&device_auth_payload(alice_doc.id(), &dev_b_bytes, &pair_pk, &nonce_b64).unwrap())
            .unwrap();
        ws_send(
            &mut ws_pair,
            json!({
                "v": 5,
                "type": "auth.respond",
                "nickname": "pairing",
                "public_key": URL_SAFE_NO_PAD.encode(&pair_pk),
                "signature": URL_SAFE_NO_PAD.encode(&pair_sig),
                "features": ["offline_delivery", "groups"],
                "device_id": dev_b,
                "tacitus_id": alice_tid,
            }),
        )
        .await;
        ws_send(
            &mut ws_pair,
            json!({ "v": 5, "type": "contact.blocks.sync", "tacitus_ids": [] }),
        )
        .await;
        let pair_ready = ws_next_json(&mut ws_pair).await;
        assert_eq!(pair_ready["type"], "auth.ready");
        assert_eq!(pair_ready["key_bundle"], "v1.sealed-bundle");
        ws_pair.close(None).await.unwrap();

        // When: Device B upgrades to symmetric auth (EsitoAutenticazione::Identita with alice_sk)
        let (mut ws_b_sym, ready_b_sym, _) = ws_connect_symmetric_device(
            srv.address,
            &alice_sk,
            &alice_doc,
            "alice",
            &dev_b,
            "PairedPhone",
            &[],
        )
        .await;
        assert_eq!(ready_b_sym["device_id"], dev_b);

        ws_b_sym.close(None).await.unwrap();
        ws_a.close(None).await.unwrap();
        srv.shutdown().await;
    }

    // Then: after server restart, SQLite linked_devices holds alice_pk (NOT stale pair_pk)
    let srv2 = WsTestServer::start(&db.path).await;
    let (mut ws_a2, _, _) = ws_connect_symmetric_device(
        srv2.address,
        &alice_sk,
        &alice_doc,
        "alice",
        &dev_a,
        "Desktop",
        &[],
    )
    .await;
    ws_send(
        &mut ws_a2,
        json!({ "v": 5, "type": "device.list", "request_id": "dl-after-restart" }),
    )
    .await;
    let list_state = ws_wait_for_type(&mut ws_a2, "device.list.state").await;
    let dev_b_entry = list_state["devices"]
        .as_array()
        .unwrap()
        .iter()
        .find(|d| d["device_id"] == dev_b)
        .unwrap();
    assert_eq!(
        dev_b_entry["device_public_key"],
        URL_SAFE_NO_PAD.encode(&alice_pk)
    );

    // Old ephemeral pairing key can NO LONGER authenticate after restart
    let mut ws_stale_pair = ws_open(srv2.address).await;
    let ch2 = ws_next_json(&mut ws_stale_pair).await;
    let nonce2_b64 = ch2["nonce"].as_str().unwrap().to_owned();
    let stale_sig = pair_sk
        .sign(&device_auth_payload(alice_doc.id(), &dev_b_bytes, &pair_pk, &nonce2_b64).unwrap())
        .unwrap();
    ws_send(
        &mut ws_stale_pair,
        json!({
            "v": 5,
            "type": "auth.respond",
            "nickname": "pairing",
            "public_key": URL_SAFE_NO_PAD.encode(&pair_pk),
            "signature": URL_SAFE_NO_PAD.encode(&stale_sig),
            "features": ["offline_delivery", "groups"],
            "device_id": dev_b,
            "tacitus_id": alice_tid,
        }),
    )
    .await;
    ws_send(
        &mut ws_stale_pair,
        json!({ "v": 5, "type": "contact.blocks.sync", "tacitus_ids": [] }),
    )
    .await;
    let stale_err = ws_next_json(&mut ws_stale_pair).await;
    assert_eq!(stale_err["type"], "error");
    assert_eq!(stale_err["code"], "authentication_failed");
    let _ = ws_stale_pair.close(None).await;

    // Symmetric auth for dev_b still works cleanly after restart
    let (mut ws_b2, ready_b2, _) = ws_connect_symmetric_device(
        srv2.address,
        &alice_sk,
        &alice_doc,
        "alice",
        &dev_b,
        "PairedPhone",
        &[],
    )
    .await;
    assert_eq!(ready_b2["device_id"], dev_b);

    ws_b2.close(None).await.unwrap();
    ws_a2.close(None).await.unwrap();
    srv2.shutdown().await;
}

#[tokio::test]
async fn multi_device_unblock_creates_tombstone_notifies_siblings_and_prevents_sync_resurrection() {
    // Given: Alice has dev_a, dev_b (offline stale), and dev_c (online sibling), initially blocking Dave and Carol
    let db = TempDb::new("ws_unblock_tombstone");
    let (alice_sk, alice_pk) = keypair(93);
    let alice_doc = IdentityDocument::new("alice", alice_pk).unwrap();
    let alice_tid = format_tacitus_id(alice_doc.id());
    let dev_a = generate_device_id().unwrap();
    let dev_b = generate_device_id().unwrap();
    let dev_c = generate_device_id().unwrap();

    let (carol_sk, carol_pk) = keypair(94);
    let carol_doc = IdentityDocument::new("carol", carol_pk).unwrap();
    let carol_tid = format_tacitus_id(carol_doc.id());

    let (dave_sk, dave_pk) = keypair(95);
    let dave_doc = IdentityDocument::new("dave", dave_pk).unwrap();
    let dave_tid = format_tacitus_id(dave_doc.id());
    let dave_dev = generate_device_id().unwrap();

    {
        let srv = WsTestServer::start(&db.path).await;
        let (mut ws_a, ready_a, _) = ws_connect_symmetric_device(
            srv.address,
            &alice_sk,
            &alice_doc,
            "alice",
            &dev_a,
            "DevA",
            &[&carol_tid, &dave_tid],
        )
        .await;
        let mut expected_both = vec![carol_tid.clone(), dave_tid.clone()];
        expected_both.sort();
        assert_eq!(ready_a["blocked_ids"], json!(expected_both));

        let (mut ws_b, _, _) = ws_connect_symmetric_device(
            srv.address,
            &alice_sk,
            &alice_doc,
            "alice",
            &dev_b,
            "DevB",
            &[&carol_tid, &dave_tid],
        )
        .await;
        ws_b.close(None).await.unwrap();

        let (mut ws_c, ready_c, _) = ws_connect_symmetric_device(
            srv.address,
            &alice_sk,
            &alice_doc,
            "alice",
            &dev_c,
            "DevC",
            &[],
        )
        .await;
        assert_eq!(ready_c["blocked_ids"], json!(expected_both));

        // When: dev_a unblocks Dave while dev_c is online and dev_b is offline
        ws_send(
            &mut ws_a,
            json!({
                "v": 5,
                "type": "contact.unblock",
                "request_id": "unblock-dave",
                "tacitus_id": dave_tid,
            }),
        )
        .await;
        let ack_a = ws_wait_for_type(&mut ws_a, "contact.unblocked").await;
        assert_eq!(ack_a["request_id"], "unblock-dave");
        assert_eq!(ack_a["tacitus_id"], dave_tid);

        let sib_c = ws_wait_for_type(&mut ws_c, "contact.unblocked").await;
        assert!(sib_c.get("request_id").is_none());
        assert_eq!(sib_c["tacitus_id"], dave_tid);

        // Stale dev_b reconnects with [carol, dave] in contact.blocks.sync -> Dave MUST NOT resurrect!
        let (mut ws_b2, ready_b2, _) = ws_connect_symmetric_device(
            srv.address,
            &alice_sk,
            &alice_doc,
            "alice",
            &dev_b,
            "DevB",
            &[&carol_tid, &dave_tid],
        )
        .await;
        assert_eq!(ready_b2["blocked_ids"], json!([carol_tid]));

        ws_b2.close(None).await.unwrap();
        ws_c.close(None).await.unwrap();
        ws_a.close(None).await.unwrap();
        srv.shutdown().await;
    }

    // Then: after server restart, stale dev_b STILL cannot resurrect Dave, auth.ready omits Dave,
    //       and Alice + Dave can now match (while Carol stays blocked)
    let srv2 = WsTestServer::start(&db.path).await;
    let (mut ws_b3, ready_b3, _) = ws_connect_symmetric_device(
        srv2.address,
        &alice_sk,
        &alice_doc,
        "alice",
        &dev_b,
        "DevB",
        &[&carol_tid, &dave_tid],
    )
    .await;
    assert_eq!(ready_b3["blocked_ids"], json!([carol_tid]));

    let (mut ws_dave, _, _) = ws_connect_symmetric_device(
        srv2.address,
        &dave_sk,
        &dave_doc,
        "dave",
        &dave_dev,
        "Dave",
        &[],
    )
    .await;
    ws_send(
        &mut ws_b3,
        json!({ "v": 5, "type": "contact.add", "request_id": "add-dave", "tacitus_id": dave_tid }),
    )
    .await;
    ws_send(
        &mut ws_dave,
        json!({ "v": 5, "type": "contact.add", "request_id": "add-alice", "tacitus_id": alice_tid }),
    )
    .await;
    let matched_dave = ws_wait_for_type(&mut ws_b3, "contact.matched").await;
    assert_eq!(matched_dave["tacitus_id"], dave_tid);

    // Explicit contact.block clears the tombstone and blocks Dave again
    ws_send(
        &mut ws_b3,
        json!({ "v": 5, "type": "contact.block", "request_id": "reblock-dave", "tacitus_id": dave_tid }),
    )
    .await;
    let reblk = ws_wait_for_type(&mut ws_b3, "contact.blocked").await;
    assert_eq!(reblk["tacitus_id"], dave_tid);

    let (mut ws_a3, ready_a3, _) = ws_connect_symmetric_device(
        srv2.address,
        &alice_sk,
        &alice_doc,
        "alice",
        &dev_a,
        "DevA",
        &[],
    )
    .await;
    let mut expected_reblocked = vec![carol_tid.clone(), dave_tid.clone()];
    expected_reblocked.sort();
    assert_eq!(ready_a3["blocked_ids"], json!(expected_reblocked));

    // Also verify single-device unblock leaves blocked_ids omitted when empty
    let carol_dev = generate_device_id().unwrap();
    let (mut ws_carol, ready_carol, _) = ws_connect_symmetric_device(
        srv2.address,
        &carol_sk,
        &carol_doc,
        "carol",
        &carol_dev,
        "Carol",
        &[&dave_tid],
    )
    .await;
    assert_eq!(ready_carol["blocked_ids"], json!([dave_tid]));
    ws_send(
        &mut ws_carol,
        json!({ "v": 5, "type": "contact.unblock", "request_id": "unblk-single", "tacitus_id": dave_tid }),
    )
    .await;
    let unblk_carol = ws_wait_for_type(&mut ws_carol, "contact.unblocked").await;
    assert_eq!(unblk_carol["request_id"], "unblk-single");
    ws_carol.close(None).await.unwrap();
    let (mut ws_carol2, ready_carol2, _) = ws_connect_symmetric_device(
        srv2.address,
        &carol_sk,
        &carol_doc,
        "carol",
        &carol_dev,
        "Carol",
        &[&dave_tid],
    )
    .await;
    assert!(ready_carol2.get("blocked_ids").is_none());

    ws_carol2.close(None).await.unwrap();
    ws_a3.close(None).await.unwrap();
    ws_b3.close(None).await.unwrap();
    ws_dave.close(None).await.unwrap();
    srv2.shutdown().await;
}

#[tokio::test]
async fn nickname_update_bounds_auth_ready_timestamp_and_notifies_online_pending_group_invitee() {
    // Given: Alice creates group G, invites online Eve (pending, NOT yet accepted), and has paired dev_b
    let db = TempDb::new("ws_nick_bounds_and_invitee");
    let (alice_sk, alice_pk) = keypair(96);
    let alice_doc = IdentityDocument::new("alice_orig", alice_pk.clone()).unwrap();
    let alice_tid = format_tacitus_id(alice_doc.id());
    let dev_a = generate_device_id().unwrap();

    let (pair_sk, pair_pk) = keypair(97);
    let dev_b = generate_device_id().unwrap();
    let dev_b_bytes = parse_device_id(&dev_b).unwrap();

    let (eve_sk, eve_pk) = keypair(98);
    let eve_doc = IdentityDocument::new("eve", eve_pk).unwrap();
    let eve_tid = format_tacitus_id(eve_doc.id());
    let eve_dev = generate_device_id().unwrap();

    let gid_str = generate_group_id().unwrap();
    let gid_bytes = parse_group_id(&gid_str).unwrap();
    let alice_join_sig = alice_sk
        .sign(
            &group_member_payload(&gid_bytes, alice_doc.id(), alice_doc.id(), 1, "PendingRoom")
                .unwrap(),
        )
        .unwrap();
    let eve_cert_sig = alice_sk
        .sign(
            &group_member_payload(&gid_bytes, alice_doc.id(), eve_doc.id(), 1, "PendingRoom")
                .unwrap(),
        )
        .unwrap();

    {
        let srv = WsTestServer::start(&db.path).await;
        let (mut ws_alice, ready_initial, _) = ws_connect_symmetric_device(
            srv.address,
            &alice_sk,
            &alice_doc,
            "alice_orig",
            &dev_a,
            "DevA",
            &[],
        )
        .await;
        assert!(ready_initial.get("nickname_updated_at").is_none());

        // Authorize paired device B so we can test auth.ready.nickname_updated_at on DispositivoCollegato too
        let cert_sig = alice_sk
            .sign(
                &device_certificate_payload(alice_doc.id(), &dev_b_bytes, &pair_pk, "DevB", 1)
                    .unwrap(),
            )
            .unwrap();
        ws_send(
            &mut ws_alice,
            json!({
                "v": 5,
                "type": "device.authorize",
                "request_id": "auth-b",
                "device_id": dev_b,
                "label": "DevB",
                "device_public_key": URL_SAFE_NO_PAD.encode(&pair_pk),
                "epoch": 1,
                "auth_kind": "direct",
                "signature": URL_SAFE_NO_PAD.encode(&cert_sig),
            }),
        )
        .await;
        let _ = ws_wait_for_type(&mut ws_alice, "device.authorized").await;

        let (mut ws_eve, _, _) = ws_connect_symmetric_device(
            srv.address,
            &eve_sk,
            &eve_doc,
            "eve",
            &eve_dev,
            "Eve",
            &[],
        )
        .await;

        ws_send(
            &mut ws_alice,
            json!({
                "v": 5,
                "type": "group.join",
                "request_id": "gj-a",
                "group_id": gid_str,
                "group_name": "PendingRoom",
                "creator_id": alice_tid,
                "creator_nickname": "alice_orig",
                "creator_identity_nickname": "alice_orig",
                "creator_public_key": URL_SAFE_NO_PAD.encode(&alice_pk),
                "member_epoch": 1,
                "member_signature": URL_SAFE_NO_PAD.encode(&alice_join_sig),
                "revocations": [],
            }),
        )
        .await;
        let _ = ws_wait_for_type(&mut ws_alice, "group.state").await;

        ws_send(
            &mut ws_alice,
            json!({
                "v": 5,
                "type": "group.invite.send",
                "request_id": "gi-e",
                "group_id": gid_str,
                "group_name": "PendingRoom",
                "target_id": eve_tid,
                "creator_nickname": "alice_orig",
                "creator_identity_nickname": "alice_orig",
                "creator_public_key": URL_SAFE_NO_PAD.encode(&alice_pk),
                "member_epoch": 1,
                "member_signature": URL_SAFE_NO_PAD.encode(&eve_cert_sig),
            }),
        )
        .await;
        let _ = ws_wait_for_type(&mut ws_alice, "group.invite.sent").await;
        let inv_eve = ws_wait_for_type(&mut ws_eve, "group.invite.received").await;
        assert_eq!(inv_eve["creator_nickname"], "alice_orig");

        // Reject updated_at = 0 and updated_at = MAX_SAFE_INTEGER + 1 cleanly on WS
        for bad_ts in [0_u64, MAX_SAFE_INTEGER + 1] {
            ws_send(
                &mut ws_alice,
                json!({
                    "v": 5,
                    "type": "identity.nickname.update",
                    "request_id": format!("bad-ts-{bad_ts}"),
                    "nickname": "alice_bad",
                    "updated_at": bad_ts,
                    "signature": URL_SAFE_NO_PAD.encode([0_u8; 64]),
                }),
            )
            .await;
            let err = ws_wait_for_type(&mut ws_alice, "error").await;
            assert_eq!(err["code"], "invalid_request");
        }

        // When: creator Alice renames her nickname while Eve's invite is still pending
        let valid_ts = 555_000_u64;
        let nick_payload =
            nickname_update_payload(alice_doc.id(), "Alice_Renamed", valid_ts).unwrap();
        let nick_sig = alice_sk.sign(&nick_payload).unwrap();
        ws_send(
            &mut ws_alice,
            json!({
                "v": 5,
                "type": "identity.nickname.update",
                "request_id": "nick-valid",
                "nickname": "Alice_Renamed",
                "updated_at": valid_ts,
                "signature": URL_SAFE_NO_PAD.encode(&nick_sig),
            }),
        )
        .await;
        let ack_a = ws_wait_for_type(&mut ws_alice, "identity.nickname.updated").await;
        assert_eq!(ack_a["nickname"], "alice_renamed");
        assert_eq!(ack_a["updated_at"], valid_ts);

        // Then: online pending invitee Eve receives group.member.nickname.updated immediately!
        let eve_upd = ws_wait_for_type(&mut ws_eve, "group.member.nickname.updated").await;
        assert_eq!(eve_upd["group_id"], gid_str);
        assert_eq!(eve_upd["tacitus_id"], alice_tid);
        assert_eq!(eve_upd["nickname"], "alice_renamed");
        assert_eq!(eve_upd["updated_at"], valid_ts);

        ws_eve.close(None).await.unwrap();
        ws_alice.close(None).await.unwrap();
        srv.shutdown().await;
    }

    // Then: after restart, auth.ready includes nickname_updated_at on BOTH symmetric and DispositivoCollegato auth
    let srv2 = WsTestServer::start(&db.path).await;
    let (mut ws_a2, ready_sym, _) = ws_connect_symmetric_device(
        srv2.address,
        &alice_sk,
        &alice_doc,
        "alice_orig",
        &dev_a,
        "DevA",
        &[],
    )
    .await;
    assert_eq!(ready_sym["nickname"], "alice_renamed");
    assert_eq!(ready_sym["nickname_updated_at"], 555_000);

    let mut ws_pair = ws_open(srv2.address).await;
    let ch = ws_next_json(&mut ws_pair).await;
    let nonce_b64 = ch["nonce"].as_str().unwrap().to_owned();
    let pair_sig = pair_sk
        .sign(&device_auth_payload(alice_doc.id(), &dev_b_bytes, &pair_pk, &nonce_b64).unwrap())
        .unwrap();
    ws_send(
        &mut ws_pair,
        json!({
            "v": 5,
            "type": "auth.respond",
            "nickname": "pairing",
            "public_key": URL_SAFE_NO_PAD.encode(&pair_pk),
            "signature": URL_SAFE_NO_PAD.encode(&pair_sig),
            "features": ["offline_delivery", "groups"],
            "device_id": dev_b,
            "tacitus_id": alice_tid,
        }),
    )
    .await;
    ws_send(
        &mut ws_pair,
        json!({ "v": 5, "type": "contact.blocks.sync", "tacitus_ids": [] }),
    )
    .await;
    let ready_linked = ws_next_json(&mut ws_pair).await;
    assert_eq!(ready_linked["type"], "auth.ready");
    assert_eq!(ready_linked["nickname"], "alice_renamed");
    assert_eq!(ready_linked["nickname_updated_at"], 555_000);

    ws_pair.close(None).await.unwrap();
    ws_a2.close(None).await.unwrap();
    srv2.shutdown().await;
}

#[tokio::test]
async fn linked_device_auth_applies_block_sync_and_drains_targeted_offline_messages_and_group_invites_before_queue_drained()
 {
    // Given: Alice authorizes linked device dev_b (no key_bundle), matches with Bob and Carol,
    //        then disconnects so Bob queues device-targeted messages and a pending group invite.
    let db = TempDb::new("ws_linked_dev_drain_blocks");
    let srv = WsTestServer::start(&db.path).await;

    let (alice_sk, alice_pk) = keypair(101);
    let alice_doc = IdentityDocument::new("alice", alice_pk).unwrap();
    let alice_tid = format_tacitus_id(alice_doc.id());
    let dev_a = generate_device_id().unwrap();

    let (dev_b_sk, dev_b_pk) = keypair(102);
    let dev_b = generate_device_id().unwrap();
    let dev_b_bytes = parse_device_id(&dev_b).unwrap();

    let (bob_sk, bob_pk) = keypair(103);
    let bob_doc = IdentityDocument::new("bob", bob_pk.clone()).unwrap();
    let bob_tid = format_tacitus_id(bob_doc.id());
    let bob_dev = generate_device_id().unwrap();

    let (carol_sk, carol_pk) = keypair(104);
    let carol_doc = IdentityDocument::new("carol", carol_pk).unwrap();
    let carol_tid = format_tacitus_id(carol_doc.id());
    let carol_dev = generate_device_id().unwrap();

    let (mut ws_alice_a, _, _) = ws_connect_symmetric_device(
        srv.address,
        &alice_sk,
        &alice_doc,
        "alice",
        &dev_a,
        "Desktop",
        &[],
    )
    .await;
    let cert_sig = alice_sk
        .sign(
            &device_certificate_payload(alice_doc.id(), &dev_b_bytes, &dev_b_pk, "LinkedTablet", 1)
                .unwrap(),
        )
        .unwrap();
    ws_send(
        &mut ws_alice_a,
        json!({
            "v": 5,
            "type": "device.authorize",
            "request_id": "auth-linked-b",
            "device_id": dev_b,
            "label": "LinkedTablet",
            "device_public_key": URL_SAFE_NO_PAD.encode(&dev_b_pk),
            "epoch": 1,
            "auth_kind": "direct",
            "signature": URL_SAFE_NO_PAD.encode(&cert_sig),
        }),
    )
    .await;
    let _ = ws_wait_for_type(&mut ws_alice_a, "device.authorized").await;

    let (mut ws_bob, _, _) = ws_connect_symmetric_device(
        srv.address,
        &bob_sk,
        &bob_doc,
        "bob",
        &bob_dev,
        "BobDev",
        &[],
    )
    .await;
    let (mut ws_carol, _, _) = ws_connect_symmetric_device(
        srv.address,
        &carol_sk,
        &carol_doc,
        "carol",
        &carol_dev,
        "CarolDev",
        &[],
    )
    .await;

    // Match Alice with Bob and Carol
    ws_send(
        &mut ws_alice_a,
        json!({ "v": 5, "type": "contact.add", "request_id": "a-bob", "tacitus_id": bob_tid }),
    )
    .await;
    ws_send(
        &mut ws_bob,
        json!({ "v": 5, "type": "contact.add", "request_id": "bob-a", "tacitus_id": alice_tid }),
    )
    .await;
    let _ = ws_wait_for_type(&mut ws_alice_a, "contact.matched").await;
    let _ = ws_wait_for_type(&mut ws_bob, "contact.matched").await;

    ws_send(
        &mut ws_alice_a,
        json!({ "v": 5, "type": "contact.add", "request_id": "a-carol", "tacitus_id": carol_tid }),
    )
    .await;
    ws_send(
        &mut ws_carol,
        json!({ "v": 5, "type": "contact.add", "request_id": "carol-a", "tacitus_id": alice_tid }),
    )
    .await;
    let _ = ws_wait_for_type(&mut ws_alice_a, "contact.matched").await;
    let _ = ws_wait_for_type(&mut ws_carol, "contact.matched").await;

    // Alice goes completely offline
    ws_alice_a.close(None).await.unwrap();
    let _ = ws_wait_for_type(&mut ws_bob, "presence.changed").await;
    let _ = ws_wait_for_type(&mut ws_carol, "presence.changed").await;

    // Bob queues one message targeted specifically to dev_b, one targeted to dev_a,
    // plus creates a group and invites offline Alice.
    ws_send(
        &mut ws_bob,
        json!({
            "v": 5,
            "type": "message.send",
            "request_id": "m-dev-b",
            "to_id": alice_tid,
            "to_device_id": dev_b,
            "body": "secret-for-linked-dev-b",
        }),
    )
    .await;
    let ack_b = ws_wait_for_type(&mut ws_bob, "message.sent").await;
    assert_eq!(ack_b["queued"], true);

    ws_send(
        &mut ws_bob,
        json!({
            "v": 5,
            "type": "message.send",
            "request_id": "m-dev-a",
            "to_id": alice_tid,
            "to_device_id": dev_a,
            "body": "secret-for-dev-a",
        }),
    )
    .await;
    let ack_a = ws_wait_for_type(&mut ws_bob, "message.sent").await;
    assert_eq!(ack_a["queued"], true);

    let gid_str = generate_group_id().unwrap();
    let gid_bytes = parse_group_id(&gid_str).unwrap();
    let bob_join_sig = bob_sk
        .sign(
            &group_member_payload(&gid_bytes, bob_doc.id(), bob_doc.id(), 1, "LinkedRoom").unwrap(),
        )
        .unwrap();
    let alice_inv_sig = bob_sk
        .sign(
            &group_member_payload(&gid_bytes, bob_doc.id(), alice_doc.id(), 1, "LinkedRoom")
                .unwrap(),
        )
        .unwrap();
    ws_send(
        &mut ws_bob,
        json!({
            "v": 5,
            "type": "group.join",
            "request_id": "gj-bob",
            "group_id": gid_str,
            "group_name": "LinkedRoom",
            "creator_id": bob_tid,
            "creator_nickname": "bob",
            "creator_identity_nickname": "bob",
            "creator_public_key": URL_SAFE_NO_PAD.encode(&bob_pk),
            "member_epoch": 1,
            "member_signature": URL_SAFE_NO_PAD.encode(&bob_join_sig),
            "revocations": [],
        }),
    )
    .await;
    let _ = ws_wait_for_type(&mut ws_bob, "group.state").await;

    ws_send(
        &mut ws_bob,
        json!({
            "v": 5,
            "type": "group.invite.send",
            "request_id": "gi-alice",
            "group_id": gid_str,
            "group_name": "LinkedRoom",
            "target_id": alice_tid,
            "creator_nickname": "bob",
            "creator_identity_nickname": "bob",
            "creator_public_key": URL_SAFE_NO_PAD.encode(&bob_pk),
            "member_epoch": 1,
            "member_signature": URL_SAFE_NO_PAD.encode(&alice_inv_sig),
        }),
    )
    .await;
    let _ = ws_wait_for_type(&mut ws_bob, "group.invite.sent").await;

    // Helper to connect dev_b via DispositivoCollegato auth and collect all frames up to queue.drained
    let connect_linked = |blocked_ids: Vec<String>| {
        let addr = srv.address;
        let alice_id_bytes = *alice_doc.id();
        let alice_tid = alice_tid.clone();
        let dev_b = dev_b.clone();
        let dev_b_sk = dev_b_sk.clone();
        let dev_b_pk = dev_b_pk.clone();
        async move {
            let mut sock = ws_open(addr).await;
            let ch = ws_next_json(&mut sock).await;
            let nonce_b64 = ch["nonce"].as_str().unwrap().to_owned();
            let payload =
                device_auth_payload(&alice_id_bytes, &dev_b_bytes, &dev_b_pk, &nonce_b64).unwrap();
            let sig = dev_b_sk.sign(&payload).unwrap();
            ws_send(
                &mut sock,
                json!({
                    "v": 5,
                    "type": "auth.respond",
                    "nickname": "alice",
                    "public_key": URL_SAFE_NO_PAD.encode(&dev_b_pk),
                    "signature": URL_SAFE_NO_PAD.encode(&sig),
                    "features": ["offline_delivery", "groups"],
                    "device_id": dev_b,
                    "tacitus_id": alice_tid,
                }),
            )
            .await;
            ws_send(
                &mut sock,
                json!({
                    "v": 5,
                    "type": "contact.blocks.sync",
                    "tacitus_ids": blocked_ids,
                }),
            )
            .await;
            let ready = ws_next_json(&mut sock).await;
            assert_eq!(ready["type"], "auth.ready");
            let mut initial = Vec::new();
            loop {
                let frame = ws_next_json(&mut sock).await;
                let done = frame["type"] == "queue.drained";
                initial.push(frame);
                if done {
                    break;
                }
            }
            (sock, ready, initial)
        }
    };

    // When: linked device dev_b reconnects with Carol in contact.blocks.sync
    let (mut ws_linked, ready_linked, init_linked) = connect_linked(vec![carol_tid.clone()]).await;

    // Then: 1) blocks from contact.blocks.sync were applied (not silently discarded)
    assert_eq!(ready_linked["blocked_ids"], json!([carol_tid]));
    let carol_terminated = ws_wait_for_type(&mut ws_carol, "contact.state").await;
    assert_eq!(carol_terminated["tacitus_id"], alice_tid);
    assert_eq!(carol_terminated["active"], false);

    // 2) dev_b drained ONLY its own targeted offline message BEFORE queue.drained
    assert_eq!(init_linked.last().unwrap()["type"], "queue.drained");
    let drained_msgs: Vec<&Value> = init_linked
        .iter()
        .filter(|f| f["type"] == "message.received")
        .collect();
    assert_eq!(drained_msgs.len(), 1);
    assert_eq!(drained_msgs[0]["body"], "secret-for-linked-dev-b");
    assert_eq!(drained_msgs[0]["from_device_id"], bob_dev);

    // 3) dev_b received the pending group invite BEFORE queue.drained (deduplicated)
    let drained_invites: Vec<&Value> = init_linked
        .iter()
        .filter(|f| f["type"] == "group.invite.received")
        .collect();
    assert_eq!(drained_invites.len(), 1);
    assert_eq!(drained_invites[0]["group_id"], gid_str);

    // 4) Reconnecting dev_b again does NOT redeliver the already-drained message,
    //    while still surfacing the still-pending group invite via snapshot_inviti_gruppo_escludendo
    ws_linked.close(None).await.unwrap();
    let (mut ws_linked2, _, init_linked2) = connect_linked(vec![]).await;
    assert!(!init_linked2.iter().any(|f| f["type"] == "message.received"));
    let snapshot_invites: Vec<&Value> = init_linked2
        .iter()
        .filter(|f| f["type"] == "group.invite.received")
        .collect();
    assert_eq!(snapshot_invites.len(), 1);
    assert_eq!(snapshot_invites[0]["group_id"], gid_str);

    // 5) dev_a reconnecting still drains its own untouched message
    let (mut ws_alice_a2, _, init_a2) = ws_connect_symmetric_device(
        srv.address,
        &alice_sk,
        &alice_doc,
        "alice",
        &dev_a,
        "Desktop",
        &[],
    )
    .await;
    let drained_a_msgs: Vec<&Value> = init_a2
        .iter()
        .filter(|f| f["type"] == "message.received")
        .collect();
    assert_eq!(drained_a_msgs.len(), 1);
    assert_eq!(drained_a_msgs[0]["body"], "secret-for-dev-a");

    ws_alice_a2.close(None).await.unwrap();
    ws_linked2.close(None).await.unwrap();
    ws_bob.close(None).await.unwrap();
    ws_carol.close(None).await.unwrap();
    srv.shutdown().await;
}

#[tokio::test]
async fn pq_pairing_prekey_publish_preauth_fetch_commitment_e_consumo_su_authorize() {
    // Given: Alice's existing primary device + a brand-new unpaired device with Suite 0x05 Hybrid KEM + Signing keys
    let db = TempDb::new("ws_pq_pairing_prekey");
    let srv = WsTestServer::start(&db.path).await;

    let (alice_sk, alice_pk) = keypair(111);
    let alice_doc = IdentityDocument::new("alice", alice_pk).unwrap();
    let alice_tid = format_tacitus_id(alice_doc.id());
    let dev_a = generate_device_id().unwrap();

    let (pair_sk, pair_pk) = keypair(112);
    let pair_kem = HybridKemKeypair::generate().unwrap();
    let pair_ek = pair_kem.encapsulation_key().unwrap();
    let pair_dev = generate_device_id().unwrap();
    let pair_dev_bytes = parse_device_id(&pair_dev).unwrap();

    let prekey_bundle = json!({
        "v": 5,
        "device_id": pair_dev,
        "device_public_key": URL_SAFE_NO_PAD.encode(&pair_pk),
        "kem_ek": URL_SAFE_NO_PAD.encode(&pair_ek),
    })
    .to_string();

    // 1. Oversized prekey bundle (> 8 KiB) pre-auth is rejected with payload_too_large
    {
        let mut ws_big = ws_open(srv.address).await;
        let ch = ws_next_json(&mut ws_big).await;
        assert_eq!(ch["type"], "auth.challenge");
        ws_send(
            &mut ws_big,
            json!({
                "v": 5,
                "type": "device.pairing.publish",
                "request_id": "pub-big",
                "tacitus_id": alice_tid,
                "device_id": pair_dev,
                "bundle": "x".repeat(8 * 1024 + 1),
            }),
        )
        .await;
        let err = ws_next_json(&mut ws_big).await;
        assert_eq!(err["type"], "error");
        assert_eq!(err["code"], "payload_too_large");
    }

    // 2. When: unpaired device publishes its PQ prekey bundle pre-auth over /ws
    let mut ws_unpaired = ws_open(srv.address).await;
    let ch = ws_next_json(&mut ws_unpaired).await;
    assert_eq!(ch["v"], 5);
    assert_eq!(ch["type"], "auth.challenge");
    ws_send(
        &mut ws_unpaired,
        json!({
            "v": 5,
            "type": "device.pairing.publish",
            "request_id": "pub-1",
            "tacitus_id": alice_tid,
            "device_id": pair_dev,
            "bundle": prekey_bundle,
        }),
    )
    .await;
    let pub_ack = ws_next_json(&mut ws_unpaired).await;
    assert_eq!(pub_ack["v"], 5);
    assert_eq!(pub_ack["type"], "device.pairing.published");
    assert_eq!(pub_ack["request_id"], "pub-1");
    assert_eq!(pub_ack["device_id"], pair_dev);
    let published_commitment = pub_ack["commitment"].as_str().unwrap().to_owned();
    assert_eq!(published_commitment.len(), 64);

    // 3. Authorizing device fetches the bundle over authenticated WS and verifies SHA-256 commitment
    let (mut ws_alice, _, _) = ws_connect_symmetric_device(
        srv.address,
        &alice_sk,
        &alice_doc,
        "alice",
        &dev_a,
        "Primary",
        &[],
    )
    .await;
    ws_send(
        &mut ws_alice,
        json!({
            "v": 5,
            "type": "device.pairing.fetch",
            "request_id": "fetch-1",
            "device_id": pair_dev,
        }),
    )
    .await;
    let fetched = ws_wait_for_type(&mut ws_alice, "device.pairing.fetched").await;
    assert_eq!(fetched["request_id"], "fetch-1");
    assert_eq!(fetched["device_id"], pair_dev);
    assert_eq!(fetched["bundle"], prekey_bundle);
    assert_eq!(fetched["commitment"], published_commitment);

    // Verify commitment matches SHA-256(bundle) locally
    let fetched_bundle_str = fetched["bundle"].as_str().unwrap();
    let local_hash = Sha256::digest(fetched_bundle_str.as_bytes());
    let local_hex: String = local_hash.iter().map(|b| format!("{b:02x}")).collect();
    assert_eq!(local_hex, published_commitment);

    // 4. Authorizing device seals identity key bundle via PQ Hybrid X25519 + ML-KEM-768 and sends device.authorize
    let parsed_bundle: Value = serde_json::from_str(fetched_bundle_str).unwrap();
    let fetched_ek = URL_SAFE_NO_PAD
        .decode(parsed_bundle["kem_ek"].as_str().unwrap())
        .unwrap();
    let fetched_pk = URL_SAFE_NO_PAD
        .decode(parsed_bundle["device_public_key"].as_str().unwrap())
        .unwrap();
    let aad = format!("{alice_tid}:{pair_dev}");
    let plaintext_identity_bundle = r#"{"identity":"pq-secret-seed-v5","nickname":"alice"}"#;
    let sealed_key_bundle = pq_seal_pairing_bundle(
        &fetched_ek,
        plaintext_identity_bundle.as_bytes(),
        aad.as_bytes(),
    )
    .unwrap();

    let cert_sig = alice_sk
        .sign(
            &device_certificate_payload(alice_doc.id(), &pair_dev_bytes, &fetched_pk, "PQPhone", 1)
                .unwrap(),
        )
        .unwrap();
    ws_send(
        &mut ws_alice,
        json!({
            "v": 5,
            "type": "device.authorize",
            "request_id": "auth-pq-phone",
            "device_id": pair_dev,
            "label": "PQPhone",
            "device_public_key": URL_SAFE_NO_PAD.encode(&fetched_pk),
            "epoch": 1,
            "auth_kind": "direct",
            "signature": URL_SAFE_NO_PAD.encode(&cert_sig),
            "key_bundle": sealed_key_bundle,
        }),
    )
    .await;
    let auth_ack = ws_wait_for_type(&mut ws_alice, "device.authorized").await;
    assert_eq!(auth_ack["request_id"], "auth-pq-phone");

    // 5. Consumed pairing prekey MUST be deleted atomically on device.authorize
    ws_send(
        &mut ws_alice,
        json!({
            "v": 5,
            "type": "device.pairing.fetch",
            "request_id": "fetch-after-auth",
            "device_id": pair_dev,
        }),
    )
    .await;
    let gone_err = ws_wait_for_type(&mut ws_alice, "error").await;
    assert_eq!(gone_err["request_id"], "fetch-after-auth");
    assert_eq!(gone_err["code"], "contact_unavailable");

    // 6. New device polls via DispositivoCollegato auth, receives sealed key_bundle, and decrypts via ML-KEM-768+X25519
    let mut ws_poll = ws_open(srv.address).await;
    let ch_poll = ws_next_json(&mut ws_poll).await;
    let nonce_b64 = ch_poll["nonce"].as_str().unwrap().to_owned();
    let poll_payload =
        device_auth_payload(alice_doc.id(), &pair_dev_bytes, &pair_pk, &nonce_b64).unwrap();
    let poll_sig = pair_sk.sign(&poll_payload).unwrap();
    ws_send(
        &mut ws_poll,
        json!({
            "v": 5,
            "type": "auth.respond",
            "nickname": "pairing",
            "public_key": URL_SAFE_NO_PAD.encode(&pair_pk),
            "signature": URL_SAFE_NO_PAD.encode(&poll_sig),
            "features": ["offline_delivery", "groups"],
            "device_id": pair_dev,
            "tacitus_id": alice_tid,
        }),
    )
    .await;
    ws_send(
        &mut ws_poll,
        json!({ "v": 5, "type": "contact.blocks.sync", "tacitus_ids": [] }),
    )
    .await;
    let poll_ready = ws_next_json(&mut ws_poll).await;
    assert_eq!(poll_ready["type"], "auth.ready");
    let received_bundle = poll_ready["key_bundle"]
        .as_str()
        .expect("sealed PQ key_bundle delivered");
    let opened = pq_open_pairing_bundle(
        pair_kem.to_secret_bytes().as_slice(),
        received_bundle,
        aad.as_bytes(),
    )
    .unwrap();
    assert_eq!(opened, plaintext_identity_bundle.as_bytes());

    ws_poll.close(None).await.unwrap();
    ws_alice.close(None).await.unwrap();
    srv.shutdown().await;
}

#[test]
fn webauthn_mismatched_rp_id_hash_rejected_on_device_authorize_and_revoke() {
    // Given: Alice with a Passkey bound to rp_id "tacitus.local"
    let store = Arc::new(SqliteStore::open(None).unwrap());
    let (mut relay, _) = Relay::con_archivio(store).unwrap();
    let (_root_sk, root_pk) = keypair(91);
    let doc = IdentityDocument::new("alice", root_pk.clone()).unwrap();
    let tid = TacitusId::from_bytes(*doc.id());
    let identita = IdentitaAutenticata::new(tid.clone(), "alice".to_owned(), root_pk).unwrap();
    let dev1 = DeviceId::parse(&generate_device_id().unwrap()).unwrap();
    let s1 = SessionId::new("sess-rp-dev1".to_owned()).unwrap();
    relay
        .registra_con_dettagli_dispositivo(
            identita,
            s1.clone(),
            dev1,
            Some("Desktop".to_owned()),
            Vec::new(),
            vec!["offline_delivery".to_owned()],
        )
        .0
        .unwrap();

    let (passkey_sk, passkey_pk) = passkey_keypair(92);
    let passkey = PasskeyIdentita::new(
        "cred-rp-test".to_owned(),
        passkey_pk,
        "tacitus.local".to_owned(),
    )
    .unwrap();
    relay
        .esegui(ComandoRelay::RegistraPasskey {
            sessione: s1.clone(),
            richiesta: RichiestaId::new("req-rp-pk").unwrap(),
            passkey,
        })
        .unwrap();

    // When 1: authorizing dev2 with a valid P-256 WebAuthn signature bound to a DIFFERENT rp_id ("evil.local")
    let (_dev2_sk, dev2_pk) = keypair(93);
    let dev2_str = generate_device_id().unwrap();
    let dev2 = DeviceId::parse(&dev2_str).unwrap();
    let dev2_bytes = parse_device_id(&dev2_str).unwrap();
    let cert_payload =
        device_certificate_payload(&tid.to_bytes(), &dev2_bytes, &dev2_pk, "Phone", 1).unwrap();
    let (bad_sig, bad_auth, bad_client) =
        sign_webauthn_with_rp(&passkey_sk, &cert_payload, "evil.local");
    let bad_auth_res = relay.esegui(ComandoRelay::AutorizzaDispositivo {
        sessione: s1.clone(),
        richiesta: RichiestaId::new("req-bad-rp-auth").unwrap(),
        certificato: CertificatoDispositivo {
            device_id: dev2.clone(),
            label: "Phone".to_owned(),
            device_public_key: dev2_pk.clone(),
            epoch: 1,
            autorizzazione: FirmaAutorizzazione::webauthn(bad_sig, bad_auth, bad_client).unwrap(),
        },
        key_bundle: None,
    });

    // Then 1: rejected with AutenticazioneFallita
    assert_eq!(
        bad_auth_res,
        Err(tacitus_backend::application::relay::ErroreRelay::AutenticazioneFallita)
    );

    // When 2: authorizing with the matching rp_id succeeds, then revoking with mismatched rp_id is rejected
    let (good_sig, good_auth, good_client) =
        sign_webauthn_with_rp(&passkey_sk, &cert_payload, "tacitus.local");
    relay
        .esegui(ComandoRelay::AutorizzaDispositivo {
            sessione: s1.clone(),
            richiesta: RichiestaId::new("req-good-rp-auth").unwrap(),
            certificato: CertificatoDispositivo {
                device_id: dev2.clone(),
                label: "Phone".to_owned(),
                device_public_key: dev2_pk,
                epoch: 1,
                autorizzazione: FirmaAutorizzazione::webauthn(good_sig, good_auth, good_client)
                    .unwrap(),
            },
            key_bundle: None,
        })
        .unwrap();

    let rev_payload = device_revocation_payload(&tid.to_bytes(), &dev2_bytes, 2).unwrap();
    let (bad_rev_sig, bad_rev_auth, bad_rev_client) =
        sign_webauthn_with_rp(&passkey_sk, &rev_payload, "evil.local");
    let bad_rev_res = relay.esegui(ComandoRelay::RevocaDispositivo {
        sessione: s1,
        richiesta: RichiestaId::new("req-bad-rp-rev").unwrap(),
        revoca: RevocaDispositivo {
            target_device_id: dev2,
            epoch: 2,
            autorizzazione: FirmaAutorizzazione::webauthn(
                bad_rev_sig,
                bad_rev_auth,
                bad_rev_client,
            )
            .unwrap(),
        },
    });

    // Then 2: mismatched rpIdHash revocation is also rejected
    assert_eq!(
        bad_rev_res,
        Err(tacitus_backend::application::relay::ErroreRelay::AutenticazioneFallita)
    );
}

#[test]
fn stale_device_revocation_replay_rejected_after_reauthorization_at_higher_epoch() {
    use tacitus_backend::application::relay::ErroreRelay;

    // Given: Alice authorizes dev2 at epoch 1, revokes dev2 at epoch 1, and re-authorizes dev2 at epoch 2
    let store = Arc::new(SqliteStore::open(None).unwrap());
    let (mut relay, _) = Relay::con_archivio(store.clone()).unwrap();
    let (root_sk, root_pk) = keypair(94);
    let doc = IdentityDocument::new("alice", root_pk.clone()).unwrap();
    let tid = TacitusId::from_bytes(*doc.id());
    let identita = IdentitaAutenticata::new(tid.clone(), "alice".to_owned(), root_pk).unwrap();
    let dev1 = DeviceId::parse(&generate_device_id().unwrap()).unwrap();
    let s1 = SessionId::new("sess-monotone-dev1".to_owned()).unwrap();
    relay
        .registra_con_dettagli_dispositivo(
            identita,
            s1.clone(),
            dev1,
            Some("Desktop".to_owned()),
            Vec::new(),
            vec!["offline_delivery".to_owned()],
        )
        .0
        .unwrap();

    let (_dev2_sk, dev2_pk) = keypair(95);
    let dev2_str = generate_device_id().unwrap();
    let dev2 = DeviceId::parse(&dev2_str).unwrap();
    let dev2_bytes = parse_device_id(&dev2_str).unwrap();

    let cert_e1_sig = root_sk
        .sign(
            &device_certificate_payload(&tid.to_bytes(), &dev2_bytes, &dev2_pk, "Phone", 1)
                .unwrap(),
        )
        .unwrap();
    relay
        .esegui(ComandoRelay::AutorizzaDispositivo {
            sessione: s1.clone(),
            richiesta: RichiestaId::new("req-auth-e1").unwrap(),
            certificato: CertificatoDispositivo {
                device_id: dev2.clone(),
                label: "Phone".to_owned(),
                device_public_key: dev2_pk.clone(),
                epoch: 1,
                autorizzazione: FirmaAutorizzazione::diretta(cert_e1_sig).unwrap(),
            },
            key_bundle: None,
        })
        .unwrap();

    let rev_e1_sig = root_sk
        .sign(&device_revocation_payload(&tid.to_bytes(), &dev2_bytes, 1).unwrap())
        .unwrap();
    let rev_e1 = RevocaDispositivo {
        target_device_id: dev2.clone(),
        epoch: 1,
        autorizzazione: FirmaAutorizzazione::diretta(rev_e1_sig).unwrap(),
    };
    relay
        .esegui(ComandoRelay::RevocaDispositivo {
            sessione: s1.clone(),
            richiesta: RichiestaId::new("req-rev-e1").unwrap(),
            revoca: rev_e1.clone(),
        })
        .unwrap();

    // Re-authorize dev2 at epoch 2 and connect it online
    let cert_e2_sig = root_sk
        .sign(
            &device_certificate_payload(&tid.to_bytes(), &dev2_bytes, &dev2_pk, "Phone", 2)
                .unwrap(),
        )
        .unwrap();
    relay
        .esegui(ComandoRelay::AutorizzaDispositivo {
            sessione: s1.clone(),
            richiesta: RichiestaId::new("req-auth-e2").unwrap(),
            certificato: CertificatoDispositivo {
                device_id: dev2.clone(),
                label: "Phone".to_owned(),
                device_public_key: dev2_pk.clone(),
                epoch: 2,
                autorizzazione: FirmaAutorizzazione::diretta(cert_e2_sig).unwrap(),
            },
            key_bundle: None,
        })
        .unwrap();
    let s2 = SessionId::new("sess-monotone-dev2".to_owned()).unwrap();
    relay
        .registra_dispositivo_collegato(tid.clone(), dev2.clone(), dev2_pk.clone(), s2)
        .unwrap();

    // When 1: replaying the signed epoch-1 revocation after dev2 was re-authorized at epoch 2
    let replay_res = relay.esegui(ComandoRelay::RevocaDispositivo {
        sessione: s1.clone(),
        richiesta: RichiestaId::new("req-rev-e1-replay").unwrap(),
        revoca: rev_e1,
    });

    // Then 1: rejected as RichiestaNonValida and dev2 remains active & online (and can reconnect)
    assert_eq!(replay_res, Err(ErroreRelay::RichiestaNonValida));
    let list_events = relay
        .esegui(ComandoRelay::ElencaDispositivi {
            sessione: s1.clone(),
            richiesta: RichiestaId::new("req-list-after-replay").unwrap(),
        })
        .unwrap();
    let dev2_active = list_events.iter().any(|ev| match ev {
        EventoRelay::Consegna {
            evento: EventoSessione::StatoDispositivi { dispositivi, .. },
            ..
        } => dispositivi
            .iter()
            .any(|d| d.device_id == dev2 && d.epoch == 2 && d.online),
        _ => false,
    });
    assert!(dev2_active, "epoch-2 device must stay active and online");

    // When 2: a fresh device authorized directly at epoch 3 (with no prior revocation) receives an epoch-2 revocation
    let (_dev3_sk, dev3_pk) = keypair(96);
    let dev3_str = generate_device_id().unwrap();
    let dev3 = DeviceId::parse(&dev3_str).unwrap();
    let dev3_bytes = parse_device_id(&dev3_str).unwrap();
    let cert3_e3_sig = root_sk
        .sign(
            &device_certificate_payload(&tid.to_bytes(), &dev3_bytes, &dev3_pk, "Tablet", 3)
                .unwrap(),
        )
        .unwrap();
    relay
        .esegui(ComandoRelay::AutorizzaDispositivo {
            sessione: s1.clone(),
            richiesta: RichiestaId::new("req-auth-dev3-e3").unwrap(),
            certificato: CertificatoDispositivo {
                device_id: dev3.clone(),
                label: "Tablet".to_owned(),
                device_public_key: dev3_pk,
                epoch: 3,
                autorizzazione: FirmaAutorizzazione::diretta(cert3_e3_sig).unwrap(),
            },
            key_bundle: None,
        })
        .unwrap();
    let rev3_e2_sig = root_sk
        .sign(&device_revocation_payload(&tid.to_bytes(), &dev3_bytes, 2).unwrap())
        .unwrap();
    let lower_epoch_rev = relay.esegui(ComandoRelay::RevocaDispositivo {
        sessione: s1.clone(),
        richiesta: RichiestaId::new("req-rev-dev3-e2").unwrap(),
        revoca: RevocaDispositivo {
            target_device_id: dev3,
            epoch: 2,
            autorizzazione: FirmaAutorizzazione::diretta(rev3_e2_sig).unwrap(),
        },
    });
    assert_eq!(lower_epoch_rev, Err(ErroreRelay::RichiestaNonValida));

    // When 3: a genuine epoch-2 revocation of dev2 succeeds
    let rev_e2_sig = root_sk
        .sign(&device_revocation_payload(&tid.to_bytes(), &dev2_bytes, 2).unwrap())
        .unwrap();
    relay
        .esegui(ComandoRelay::RevocaDispositivo {
            sessione: s1,
            richiesta: RichiestaId::new("req-rev-e2").unwrap(),
            revoca: RevocaDispositivo {
                target_device_id: dev2.clone(),
                epoch: 2,
                autorizzazione: FirmaAutorizzazione::diretta(rev_e2_sig).unwrap(),
            },
        })
        .unwrap();
    let s3 = SessionId::new("sess-monotone-dev2-after-e2-rev".to_owned()).unwrap();
    assert_eq!(
        relay.registra_dispositivo_collegato(tid, dev2, dev2_pk, s3),
        Err(ErroreRelay::DispositivoRevocato)
    );
}

#[test]
fn pairing_key_bundle_survives_unconfirmed_auth_ready_and_is_deleted_only_after_confirmation() {
    // Given: Alice authorizes dev2 with a one-time pairing key_bundle persisted in SQLite
    let store = Arc::new(SqliteStore::open(None).unwrap());
    let (mut relay, _) = Relay::con_archivio(store.clone()).unwrap();
    let (root_sk, root_pk) = keypair(97);
    let doc = IdentityDocument::new("alice", root_pk.clone()).unwrap();
    let tid = TacitusId::from_bytes(*doc.id());
    let identita = IdentitaAutenticata::new(tid.clone(), "alice".to_owned(), root_pk).unwrap();
    let dev1 = DeviceId::parse(&generate_device_id().unwrap()).unwrap();
    let s1 = SessionId::new("sess-pkb-dev1".to_owned()).unwrap();
    relay
        .registra_con_dettagli_dispositivo(
            identita,
            s1.clone(),
            dev1,
            Some("Desktop".to_owned()),
            Vec::new(),
            vec!["offline_delivery".to_owned()],
        )
        .0
        .unwrap();

    let (_dev2_sk, dev2_pk) = keypair(98);
    let dev2_str = generate_device_id().unwrap();
    let dev2 = DeviceId::parse(&dev2_str).unwrap();
    let dev2_bytes = parse_device_id(&dev2_str).unwrap();
    let cert_sig = root_sk
        .sign(
            &device_certificate_payload(&tid.to_bytes(), &dev2_bytes, &dev2_pk, "Phone", 1)
                .unwrap(),
        )
        .unwrap();
    relay
        .esegui(ComandoRelay::AutorizzaDispositivo {
            sessione: s1.clone(),
            richiesta: RichiestaId::new("req-pkb-auth").unwrap(),
            certificato: CertificatoDispositivo {
                device_id: dev2.clone(),
                label: "Phone".to_owned(),
                device_public_key: dev2_pk.clone(),
                epoch: 1,
                autorizzazione: FirmaAutorizzazione::diretta(cert_sig).unwrap(),
            },
            key_bundle: Some("bundle-v1".to_owned()),
        })
        .unwrap();

    // When 1: dev2 registers (simulating socket drop BEFORE auth.ready is flushed -> no confirmation)
    let first_events = relay
        .registra_dispositivo_collegato(
            tid.clone(),
            dev2.clone(),
            dev2_pk.clone(),
            SessionId::new("sess-pkb-attempt-1".to_owned()).unwrap(),
        )
        .unwrap();
    let first_bundle = first_events.iter().find_map(|ev| match ev {
        EventoRelay::Consegna {
            evento: EventoSessione::AutenticazioneCompletata { key_bundle, .. },
            ..
        } => key_bundle.clone(),
        _ => None,
    });
    assert_eq!(first_bundle.as_deref(), Some("bundle-v1"));

    // Then 1: reconnecting before confirmation STILL receives the intact key_bundle
    let retry_events = relay
        .registra_dispositivo_collegato(
            tid.clone(),
            dev2.clone(),
            dev2_pk.clone(),
            SessionId::new("sess-pkb-attempt-2".to_owned()).unwrap(),
        )
        .unwrap();
    let retry_bundle = retry_events.iter().find_map(|ev| match ev {
        EventoRelay::Consegna {
            evento: EventoSessione::AutenticazioneCompletata { key_bundle, .. },
            ..
        } => key_bundle.clone(),
        _ => None,
    });
    assert_eq!(retry_bundle.as_deref(), Some("bundle-v1"));

    // When 2: confirming a non-matching stale bundle does NOT delete "bundle-v1",
    //         then confirming "bundle-v1" deletes it from BOTH RAM and SQLite
    relay.conferma_consegna_pairing_key_bundle(&tid, &dev2, "wrong-bundle");
    let still_there = relay
        .registra_dispositivo_collegato(
            tid.clone(),
            dev2.clone(),
            dev2_pk.clone(),
            SessionId::new("sess-pkb-attempt-3".to_owned()).unwrap(),
        )
        .unwrap()
        .iter()
        .find_map(|ev| match ev {
            EventoRelay::Consegna {
                evento: EventoSessione::AutenticazioneCompletata { key_bundle, .. },
                ..
            } => key_bundle.clone(),
            _ => None,
        });
    assert_eq!(still_there.as_deref(), Some("bundle-v1"));

    relay.conferma_consegna_pairing_key_bundle(&tid, &dev2, "bundle-v1");

    // Then 2: subsequent poll receives key_bundle: None and SQLite has no remaining row
    let after_confirm = relay
        .registra_dispositivo_collegato(
            tid.clone(),
            dev2.clone(),
            dev2_pk,
            SessionId::new("sess-pkb-attempt-4".to_owned()).unwrap(),
        )
        .unwrap()
        .iter()
        .find_map(|ev| match ev {
            EventoRelay::Consegna {
                evento: EventoSessione::AutenticazioneCompletata { key_bundle, .. },
                ..
            } => key_bundle.clone(),
            _ => None,
        });
    assert_eq!(after_confirm, None);
    let (reloaded, _) =
        tacitus_backend::application::ports::archivio_relay::ArchivioRelay::carica_stato(
            store.as_ref(),
            SqliteStore::now_unix_secs(),
        )
        .unwrap();
    assert!(
        reloaded
            .pairing_key_bundles
            .iter()
            .all(|b| !(b.tacitus_id == tid && b.device_id == dev2))
    );
}

#[test]
fn stale_device_certificate_replay_with_lower_epoch_is_rejected_and_cannot_enable_stale_revocation()
{
    use tacitus_backend::application::relay::ErroreRelay;

    // Given: Alice registers dev1 and authorizes dev2 at epoch 1 (pk1), then rotates dev2 to epoch 3 (pk3)
    let store = Arc::new(SqliteStore::open(None).unwrap());
    let (mut relay, _) = Relay::con_archivio(store.clone()).unwrap();
    let (root_sk, root_pk) = keypair(99);
    let doc = IdentityDocument::new("alice", root_pk.clone()).unwrap();
    let tid = TacitusId::from_bytes(*doc.id());
    let identita = IdentitaAutenticata::new(tid.clone(), "alice".to_owned(), root_pk).unwrap();
    let dev1 = DeviceId::parse(&generate_device_id().unwrap()).unwrap();
    let s1 = SessionId::new("sess-no-rollback-dev1".to_owned()).unwrap();
    relay
        .registra_con_dettagli_dispositivo(
            identita,
            s1.clone(),
            dev1,
            Some("Desktop".to_owned()),
            Vec::new(),
            vec!["offline_delivery".to_owned()],
        )
        .0
        .unwrap();

    let (_dev2_sk1, dev2_pk1) = keypair(101);
    let (_dev2_sk3, dev2_pk3) = keypair(103);
    let dev2_str = generate_device_id().unwrap();
    let dev2 = DeviceId::parse(&dev2_str).unwrap();
    let dev2_bytes = parse_device_id(&dev2_str).unwrap();

    let cert_e1_sig = root_sk
        .sign(
            &device_certificate_payload(&tid.to_bytes(), &dev2_bytes, &dev2_pk1, "Phone v1", 1)
                .unwrap(),
        )
        .unwrap();
    let cert_e1 = CertificatoDispositivo {
        device_id: dev2.clone(),
        label: "Phone v1".to_owned(),
        device_public_key: dev2_pk1.clone(),
        epoch: 1,
        autorizzazione: FirmaAutorizzazione::diretta(cert_e1_sig).unwrap(),
    };
    relay
        .esegui(ComandoRelay::AutorizzaDispositivo {
            sessione: s1.clone(),
            richiesta: RichiestaId::new("req-auth-e1").unwrap(),
            certificato: cert_e1.clone(),
            key_bundle: None,
        })
        .unwrap();

    let cert_e3_sig = root_sk
        .sign(
            &device_certificate_payload(&tid.to_bytes(), &dev2_bytes, &dev2_pk3, "Phone v3", 3)
                .unwrap(),
        )
        .unwrap();
    relay
        .esegui(ComandoRelay::AutorizzaDispositivo {
            sessione: s1.clone(),
            richiesta: RichiestaId::new("req-auth-e3").unwrap(),
            certificato: CertificatoDispositivo {
                device_id: dev2.clone(),
                label: "Phone v3".to_owned(),
                device_public_key: dev2_pk3.clone(),
                epoch: 3,
                autorizzazione: FirmaAutorizzazione::diretta(cert_e3_sig).unwrap(),
            },
            key_bundle: None,
        })
        .unwrap();

    let s2 = SessionId::new("sess-no-rollback-dev2".to_owned()).unwrap();
    relay
        .registra_dispositivo_collegato(tid.clone(), dev2.clone(), dev2_pk3.clone(), s2)
        .unwrap();

    // When 1: attacker replays the valid signed epoch-1 certificate to downgrade dev2's epoch & key
    let replay_cert = relay.esegui(ComandoRelay::AutorizzaDispositivo {
        sessione: s1.clone(),
        richiesta: RichiestaId::new("req-replay-e1").unwrap(),
        certificato: cert_e1,
        key_bundle: Some("stale-bundle".to_owned()),
    });

    // Then 1: strictly rejected with RichiestaNonValida; epoch 3 & pk3 remain intact in RAM and SQLite
    assert_eq!(replay_cert, Err(ErroreRelay::RichiestaNonValida));
    let list_events = relay
        .esegui(ComandoRelay::ElencaDispositivi {
            sessione: s1.clone(),
            richiesta: RichiestaId::new("req-list-after-cert-replay").unwrap(),
        })
        .unwrap();
    let kept_e3 = list_events.iter().any(|ev| match ev {
        EventoRelay::Consegna {
            evento: EventoSessione::StatoDispositivi { dispositivi, .. },
            ..
        } => dispositivi.iter().any(|d| {
            d.device_id == dev2 && d.epoch == 3 && d.device_public_key == dev2_pk3 && d.online
        }),
        _ => false,
    });
    assert!(kept_e3, "dev2 must remain at epoch 3 with pk3 and online");

    let (reloaded, _) =
        tacitus_backend::application::ports::archivio_relay::ArchivioRelay::carica_stato(
            store.as_ref(),
            SqliteStore::now_unix_secs(),
        )
        .unwrap();
    let persisted = reloaded
        .dispositivi_collegati
        .iter()
        .find(|(t, c)| t == &tid && c.device_id == dev2)
        .expect("dev2 must remain persisted");
    assert_eq!(persisted.1.epoch, 3);
    assert_eq!(persisted.1.device_public_key, dev2_pk3);

    // When 2: attacker attempts a stale epoch-2 revocation (which would have worked if rollback succeeded)
    let stale_rev_sig = root_sk
        .sign(&device_revocation_payload(&tid.to_bytes(), &dev2_bytes, 2).unwrap())
        .unwrap();
    let stale_rev_res = relay.esegui(ComandoRelay::RevocaDispositivo {
        sessione: s1,
        richiesta: RichiestaId::new("req-stale-rev-e2").unwrap(),
        revoca: RevocaDispositivo {
            target_device_id: dev2.clone(),
            epoch: 2,
            autorizzazione: FirmaAutorizzazione::diretta(stale_rev_sig).unwrap(),
        },
    });

    // Then 2: stale epoch-2 revocation is ALSO rejected and dev2 stays authorized with pk3 (not pk1)
    assert_eq!(stale_rev_res, Err(ErroreRelay::RichiestaNonValida));
    assert!(
        relay
            .registra_dispositivo_collegato(
                tid.clone(),
                dev2.clone(),
                dev2_pk1,
                SessionId::new("sess-pk1-rejected".to_owned()).unwrap(),
            )
            .is_err()
    );
    assert!(
        relay
            .registra_dispositivo_collegato(
                tid,
                dev2,
                dev2_pk3,
                SessionId::new("sess-pk3-still-ok".to_owned()).unwrap(),
            )
            .is_ok()
    );
}
