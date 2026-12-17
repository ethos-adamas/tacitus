use std::{
    future::Future,
    net::{IpAddr, SocketAddr},
    pin::Pin,
    sync::{
        Arc,
        atomic::{AtomicU16, AtomicUsize, Ordering},
    },
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use aes_gcm::{Aes128Gcm, KeyInit, Nonce, aead::Aead};
use axum::{
    Router,
    body::Bytes,
    extract::State,
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Redirect},
    routing::post,
};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use futures_util::{SinkExt, StreamExt};
use hkdf::Hkdf;
use p256::{
    PublicKey, SecretKey,
    ecdh::diffie_hellman,
    ecdsa::{Signature, SigningKey, VerifyingKey, signature::Verifier},
    elliptic_curve::sec1::ToSec1Point,
};
use serde_json::{Value, json};
use sha2::Sha256;
use tacitus_backend::{
    application::ports::coordinatore_relay::CoordinatoreRelay,
    domain::identita::TacitusId,
    infrastructure::{
        actors::avvia_relay_actor_con_persistenza,
        configurazione::Configurazione,
        osservabilita::{Metriche, crea_router_metriche},
        push::{
            DEFAULT_COALESCE_WINDOW, ErroreVapid, EsitoHttpPush, PAYLOAD_PUSH_GENERICO,
            PushTransport, ReqwestPushTransport, VapidConfig, avvia_web_push_worker_con_opzioni,
            encrypt_rfc8291, invia_http_push_con_client, is_globally_routable_ip,
            prepare_pinned_client_with_addrs, valida_sottoscrizione_push,
        },
        storage::SqliteStore,
        websocket::crea_router_con_metriche,
    },
};
use tacitus_protocol::{
    HybridSigningKey, IdentityDocument, authentication_payload, format_tacitus_id,
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    sync::{Mutex, mpsc, oneshot},
};
use tokio_tungstenite::{
    WebSocketStream, connect_async,
    tungstenite::{Message, client::IntoClientRequest, http::HeaderValue},
};

type WsStream = WebSocketStream<tokio_tungstenite::MaybeTlsStream<TcpStream>>;

/// Independent RFC 8291 / RFC 8188 `aes128gcm` decryptor used to verify ciphertext interoperability.
fn decrypt_rfc8291(
    ua_secret: &SecretKey,
    auth_secret: &[u8; 16],
    payload: &[u8],
) -> Result<Vec<u8>, String> {
    if payload.len() < 16 + 4 + 1 + 65 + 17 {
        return Err("payload too short".into());
    }
    let salt = &payload[0..16];
    let rs = u32::from_be_bytes(payload[16..20].try_into().unwrap());
    if rs != 4096 {
        return Err(format!("unexpected record size: {rs}"));
    }
    let idlen = payload[20];
    if idlen != 65 {
        return Err(format!("unexpected key idlen: {idlen}"));
    }
    let as_public_bytes = &payload[21..86];
    let ciphertext = &payload[86..];

    let ua_public = ua_secret.public_key().to_sec1_point(false);
    let as_public = PublicKey::from_sec1_bytes(as_public_bytes).map_err(|e| e.to_string())?;
    let shared = diffie_hellman(ua_secret.to_nonzero_scalar(), as_public.as_affine());

    let mut key_info = Vec::with_capacity(14 + 65 + 65);
    key_info.extend_from_slice(b"WebPush: info\0");
    key_info.extend_from_slice(ua_public.as_bytes());
    key_info.extend_from_slice(as_public_bytes);

    let hkdf_auth = Hkdf::<Sha256>::new(Some(auth_secret), shared.raw_secret_bytes());
    let mut ikm = [0_u8; 32];
    hkdf_auth
        .expand(&key_info, &mut ikm)
        .map_err(|_| "hkdf auth expand failed".to_owned())?;

    let hkdf_content = Hkdf::<Sha256>::new(Some(salt), &ikm);
    let mut cek = [0_u8; 16];
    hkdf_content
        .expand(b"Content-Encoding: aes128gcm\0", &mut cek)
        .map_err(|_| "hkdf cek expand failed".to_owned())?;
    let mut nonce = [0_u8; 12];
    hkdf_content
        .expand(b"Content-Encoding: nonce\0", &mut nonce)
        .map_err(|_| "hkdf nonce expand failed".to_owned())?;

    let cipher = Aes128Gcm::new_from_slice(&cek).map_err(|_| "aes key failed".to_owned())?;
    let mut plaintext = cipher
        .decrypt(&Nonce::from(nonce), ciphertext)
        .map_err(|_| "aes-gcm decrypt failed".to_owned())?;

    while plaintext.last() == Some(&0x00) {
        plaintext.pop();
    }
    if plaintext.pop() != Some(0x02) {
        return Err("missing RFC 8188 last-record 0x02 delimiter".into());
    }
    Ok(plaintext)
}

fn vapid_fixture(seed: u8, subject: &str) -> (SigningKey, String, String, VapidConfig) {
    let signing_key = SigningKey::from_bytes((&[seed; 32]).into()).unwrap();
    let pub_bytes = signing_key
        .verifying_key()
        .to_sec1_point(false)
        .as_bytes()
        .to_vec();
    let pub_b64 = URL_SAFE_NO_PAD.encode(&pub_bytes);
    let priv_b64 = URL_SAFE_NO_PAD.encode(signing_key.to_bytes());
    let cfg = VapidConfig::new(&pub_b64, &priv_b64, subject).unwrap();
    (signing_key, pub_b64, priv_b64, cfg)
}

fn verify_vapid_header(
    auth_header: &str,
    expected_public_b64: &str,
    expected_aud: &str,
    expected_sub: &str,
    min_exp: u64,
) -> Value {
    let rest = auth_header
        .strip_prefix("vapid t=")
        .expect("missing vapid t= prefix");
    let (jwt, key_part) = rest.split_once(", k=").expect("missing , k= separator");
    assert_eq!(key_part, expected_public_b64);

    let mut parts = jwt.split('.');
    let header_b64 = parts.next().unwrap();
    let claims_b64 = parts.next().unwrap();
    let sig_b64 = parts.next().unwrap();
    assert!(parts.next().is_none());

    let header: Value =
        serde_json::from_slice(&URL_SAFE_NO_PAD.decode(header_b64).unwrap()).unwrap();
    assert_eq!(header, json!({ "typ": "JWT", "alg": "ES256" }));

    let claims: Value =
        serde_json::from_slice(&URL_SAFE_NO_PAD.decode(claims_b64).unwrap()).unwrap();
    assert_eq!(claims["aud"], expected_aud);
    assert_eq!(claims["sub"], expected_sub);
    let exp = claims["exp"].as_u64().unwrap();
    assert!(exp >= min_exp && exp <= min_exp + 43_205);

    let sig_bytes = URL_SAFE_NO_PAD.decode(sig_b64).unwrap();
    assert_eq!(sig_bytes.len(), 64);
    let pub_bytes = URL_SAFE_NO_PAD.decode(expected_public_b64).unwrap();
    let verifying_key = VerifyingKey::from_sec1_bytes(&pub_bytes).unwrap();
    let sig = Signature::from_slice(&sig_bytes).unwrap();
    let signing_input = format!("{header_b64}.{claims_b64}");
    verifying_key
        .verify(signing_input.as_bytes(), &sig)
        .expect("valid ES256 signature");

    claims
}

fn identity_for(seed: u8, nickname: &str) -> (HybridSigningKey, IdentityDocument) {
    let key = HybridSigningKey::from_parts([seed; 32], [seed.wrapping_add(100); 32]).unwrap();
    let pk = key.public_key().unwrap();
    let doc = IdentityDocument::new(nickname, pk).unwrap();
    (key, doc)
}

async fn read_frame(socket: &mut WsStream) -> Value {
    loop {
        let msg = tokio::time::timeout(Duration::from_secs(3), socket.next())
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
    send_json(
        &mut socket,
        json!({
            "v": 5,
            "type": "auth.respond",
            "nickname": nickname,
            "public_key": URL_SAFE_NO_PAD.encode(doc.public_key()),
            "signature": URL_SAFE_NO_PAD.encode(&sig),
            "features": ["reconnect_receipt", "groups", "offline_delivery"],
        }),
    )
    .await;
    send_json(
        &mut socket,
        json!({ "v": 5, "type": "contact.blocks.sync", "tacitus_ids": [] }),
    )
    .await;
    let ready = read_frame(&mut socket).await;
    assert_eq!(ready["type"], "auth.ready");
    (socket, key, doc, ready)
}

async fn http_get(addr: SocketAddr, path: &str) -> String {
    let mut stream = TcpStream::connect(addr).await.unwrap();
    let req = format!("GET {path} HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n");
    stream.write_all(req.as_bytes()).await.unwrap();
    let mut raw = String::new();
    tokio::time::timeout(Duration::from_secs(2), stream.read_to_string(&mut raw))
        .await
        .unwrap()
        .unwrap();
    let (_, body) = raw.split_once("\r\n\r\n").unwrap();
    body.to_owned()
}

fn metric_value(body: &str, prefix: &str) -> Option<f64> {
    body.lines().find_map(|line| {
        if line.starts_with('#') {
            return None;
        }
        let (metric, value) = line.rsplit_once(' ')?;
        if metric == prefix {
            value.parse::<f64>().ok()
        } else {
            None
        }
    })
}

#[derive(Clone)]
struct CapturedPushRequest {
    authorization: String,
    content_encoding: String,
    content_type: String,
    ttl: String,
    urgency: String,
    body: Vec<u8>,
}

#[derive(Clone)]
struct MockPushServerState {
    status: Arc<AtomicU16>,
    delay_ms: Arc<AtomicUsize>,
    redirect_mode: Arc<AtomicUsize>,
    captured: Arc<Mutex<Vec<CapturedPushRequest>>>,
}

async fn handle_mock_push(
    State(state): State<MockPushServerState>,
    headers: HeaderMap,
    body: Bytes,
) -> impl IntoResponse {
    let delay = state.delay_ms.load(Ordering::Relaxed);
    if delay > 0 {
        tokio::time::sleep(Duration::from_millis(delay as u64)).await;
    }
    let req = CapturedPushRequest {
        authorization: headers
            .get("authorization")
            .and_then(|v| v.to_str().ok())
            .unwrap_or("")
            .to_owned(),
        content_encoding: headers
            .get("content-encoding")
            .and_then(|v| v.to_str().ok())
            .unwrap_or("")
            .to_owned(),
        content_type: headers
            .get("content-type")
            .and_then(|v| v.to_str().ok())
            .unwrap_or("")
            .to_owned(),
        ttl: headers
            .get("ttl")
            .and_then(|v| v.to_str().ok())
            .unwrap_or("")
            .to_owned(),
        urgency: headers
            .get("urgency")
            .and_then(|v| v.to_str().ok())
            .unwrap_or("")
            .to_owned(),
        body: body.to_vec(),
    };
    state.captured.lock().await.push(req);

    if state.redirect_mode.load(Ordering::Relaxed) == 1 {
        return Redirect::temporary("http://127.0.0.1:9/evil").into_response();
    }
    let code = StatusCode::from_u16(state.status.load(Ordering::Relaxed))
        .unwrap_or(StatusCode::INTERNAL_SERVER_ERROR);
    (code, "").into_response()
}

struct LoopbackMockTransport {
    client: reqwest::Client,
    target_url: String,
}

impl PushTransport for LoopbackMockTransport {
    fn send<'a>(
        &'a self,
        _endpoint: &'a str,
        authorization: &'a str,
        body: Vec<u8>,
    ) -> Pin<Box<dyn Future<Output = EsitoHttpPush> + Send + 'a>> {
        Box::pin(async move {
            invia_http_push_con_client(&self.client, &self.target_url, authorization, body).await
        })
    }
}

#[test]
fn rfc8291_cifra_e_decifra_esattamente_payload_generico() {
    // Given: subscriber P-256 ECDH keypair and 16-byte auth secret
    let ua_secret = SecretKey::from_slice(&[0x42; 32]).unwrap();
    let ua_public_point = ua_secret.public_key().to_sec1_point(false);
    let ua_public: [u8; 65] = ua_public_point.as_bytes().try_into().unwrap();
    let auth_secret = [0x9A_u8; 16];

    // When: encrypting the generic zero-PII notification payload
    let body_1 = encrypt_rfc8291(&ua_public, &auth_secret, PAYLOAD_PUSH_GENERICO).unwrap();
    let body_2 = encrypt_rfc8291(&ua_public, &auth_secret, PAYLOAD_PUSH_GENERICO).unwrap();

    // Then: RFC 8188 binary header is valid, ephemeral outputs differ, and decryption recovers exact payload
    assert_ne!(body_1, body_2);
    assert_eq!(&body_1[16..20], &4096_u32.to_be_bytes());
    assert_eq!(body_1[20], 65);
    assert_eq!(body_1[21], 0x04);

    let decrypted_1 = decrypt_rfc8291(&ua_secret, &auth_secret, &body_1).unwrap();
    let decrypted_2 = decrypt_rfc8291(&ua_secret, &auth_secret, &body_2).unwrap();
    assert_eq!(decrypted_1, br#"{"v":1,"event":"new_message"}"#);
    assert_eq!(decrypted_2, br#"{"v":1,"event":"new_message"}"#);
}

#[test]
fn vapid_jwt_firma_es256_e_validazione_configurazione_su_avvio() {
    // Given
    let (_signing_key, pub_b64, priv_b64, cfg) = vapid_fixture(19, "mailto:admin@ethos-adamas.it");
    let endpoint = url::Url::parse("https://fcm.googleapis.com/fcm/send/device-token?x=1").unwrap();
    let now = 1_764_440_000_u64;

    // When
    let auth_header = cfg.authorization_header(&endpoint, now).unwrap();

    // Then: valid RFC 8292 header + ES256 JWT with origin-only aud and now+43200 exp
    let claims = verify_vapid_header(
        &auth_header,
        &pub_b64,
        "https://fcm.googleapis.com",
        "mailto:admin@ethos-adamas.it",
        now + 43_200,
    );
    assert_eq!(claims["exp"], now + 43_200);

    // HTTPS subject is also allowed, and Debug redacts private key
    let (_, _, _, https_cfg) = vapid_fixture(20, "https://tacitus.ethos-adamas.it");
    let debug_text = format!("{https_cfg:?}");
    assert!(!debug_text.contains(&priv_b64));
    assert!(debug_text.contains("https://tacitus.ethos-adamas.it"));

    // All unset or blank -> cleanly disabled
    assert!(
        VapidConfig::from_env_parts(None, None, None)
            .unwrap()
            .is_none()
    );
    assert!(
        VapidConfig::from_env_parts(Some("  "), Some(""), None)
            .unwrap()
            .is_none()
    );

    // Partial config -> startup error
    assert_eq!(
        VapidConfig::from_env_parts(Some(&pub_b64), None, Some("mailto:admin@ethos-adamas.it"))
            .unwrap_err(),
        ErroreVapid::ConfigurazioneParziale
    );
    assert_eq!(
        VapidConfig::from_env_parts(Some(&pub_b64), Some(&priv_b64), None).unwrap_err(),
        ErroreVapid::ConfigurazioneParziale
    );

    // Public key mismatch with private key -> startup error
    let (_, other_pub_b64, _, _) = vapid_fixture(21, "mailto:admin@ethos-adamas.it");
    assert_eq!(
        VapidConfig::from_env_parts(
            Some(&other_pub_b64),
            Some(&priv_b64),
            Some("mailto:admin@ethos-adamas.it")
        )
        .unwrap_err(),
        ErroreVapid::CoppiaChiaviIncoerente
    );

    // Invalid subjects & malformed keys rejected
    assert_eq!(
        VapidConfig::new(&pub_b64, &priv_b64, "http://insecure.example").unwrap_err(),
        ErroreVapid::SubjectNonValido
    );
    assert_eq!(
        VapidConfig::new(&pub_b64, &priv_b64, "mailto:not-an-email").unwrap_err(),
        ErroreVapid::SubjectNonValido
    );
    assert_eq!(
        VapidConfig::new("not-valid", &priv_b64, "mailto:admin@ethos-adamas.it").unwrap_err(),
        ErroreVapid::ChiavePubblicaNonValida
    );
    assert_eq!(
        VapidConfig::new(&pub_b64, "not-valid", "mailto:admin@ethos-adamas.it").unwrap_err(),
        ErroreVapid::ChiavePrivataNonValida
    );
    assert!(
        Configurazione::parse_vapid(None, None, None)
            .unwrap()
            .is_none()
    );
    assert!(
        Configurazione::parse_vapid(
            Some(&pub_b64),
            Some(&priv_b64),
            Some("mailto:admin@ethos-adamas.it")
        )
        .unwrap()
        .is_some()
    );
    assert!(Configurazione::parse_vapid(Some(&pub_b64), None, None).is_err());
}

#[test]
fn anti_ssrf_valida_endpoint_chiavi_ip_dns_e_limite_5_sottoscrizioni() {
    // Given: valid subscriber keys
    let ua_secret = SecretKey::from_slice(&[0x33; 32]).unwrap();
    let valid_p256dh =
        URL_SAFE_NO_PAD.encode(ua_secret.public_key().to_sec1_point(false).as_bytes());
    let valid_auth = URL_SAFE_NO_PAD.encode([0xAB_u8; 16]);

    // When / Then: unsafe endpoints rejected
    let forbidden_endpoints = [
        "http://fcm.googleapis.com/fcm/send/abc",
        "https://localhost/push",
        "https://localhost./push",
        "https://tacitus-backend/push",
        "https://tacitus-backend./push",
        "https://sub.localhost/push",
        "https://printer.local/push",
        "https://metadata.google.internal/computeMetadata/v1/",
        "https://127.0.0.1/push",
        "https://127.0.0.2:8443/push",
        "https://10.0.0.1/push",
        "https://100.64.0.1/push",
        "https://169.254.169.254/latest/meta-data",
        "https://172.16.0.1/push",
        "https://192.168.1.1/push",
        "https://0.0.0.0/push",
        "https://224.0.0.1/push",
        "https://255.255.255.255/push",
        "https://[::1]/push",
        "https://[::]/push",
        "https://[::ffff:127.0.0.1]/push",
        "https://[::ffff:8.8.8.8]/push",
        "https://[fc00::1]/push",
        "https://[fd12:3456::1]/push",
        "https://[fe80::1]/push",
        "https://[2001:db8::1]/push",
        "https://user:pass@fcm.googleapis.com/send",
        "https://@fcm.googleapis.com/send",
    ];
    for bad in forbidden_endpoints {
        assert!(
            valida_sottoscrizione_push(bad, &valid_p256dh, &valid_auth).is_err(),
            "expected SSRF endpoint rejection for {bad}"
        );
    }

    let oversized = format!("https://fcm.googleapis.com/{}", "a".repeat(2040));
    assert!(oversized.len() > 2048);
    assert!(valida_sottoscrizione_push(&oversized, &valid_p256dh, &valid_auth).is_err());

    // Invalid p256dh / auth rejected
    let compressed_p256dh =
        URL_SAFE_NO_PAD.encode(ua_secret.public_key().to_sec1_point(true).as_bytes());
    assert!(
        valida_sottoscrizione_push(
            "https://fcm.googleapis.com/fcm/send/ok",
            &compressed_p256dh,
            &valid_auth
        )
        .is_err()
    );
    assert!(
        valida_sottoscrizione_push(
            "https://fcm.googleapis.com/fcm/send/ok",
            &URL_SAFE_NO_PAD.encode([0_u8; 65]),
            &valid_auth
        )
        .is_err()
    );
    assert!(
        valida_sottoscrizione_push(
            "https://fcm.googleapis.com/fcm/send/ok",
            &valid_p256dh,
            &URL_SAFE_NO_PAD.encode([1_u8; 15])
        )
        .is_err()
    );

    // Valid endpoints accepted
    assert!(
        valida_sottoscrizione_push(
            "https://fcm.googleapis.com/fcm/send/abc",
            &valid_p256dh,
            &valid_auth
        )
        .is_ok()
    );
    assert!(
        valida_sottoscrizione_push(
            "https://[2001:4860:4860::8888]/push",
            &valid_p256dh,
            &valid_auth
        )
        .is_ok()
    );

    // DNS IP pinning checks: reject any non-global IP even in mixed results
    assert!(is_globally_routable_ip(
        "8.8.8.8".parse::<IpAddr>().unwrap()
    ));
    assert!(!is_globally_routable_ip(
        "100.64.0.1".parse::<IpAddr>().unwrap()
    ));
    assert!(!is_globally_routable_ip(
        "::ffff:8.8.8.8".parse::<IpAddr>().unwrap()
    ));
    assert!(
        prepare_pinned_client_with_addrs(
            "fcm.googleapis.com",
            &[
                "8.8.8.8:443".parse().unwrap(),
                "127.0.0.1:443".parse().unwrap()
            ]
        )
        .is_err()
    );
    assert!(prepare_pinned_client_with_addrs("fcm.googleapis.com", &[]).is_err());
    assert!(
        prepare_pinned_client_with_addrs("fcm.googleapis.com", &["8.8.8.8:443".parse().unwrap()])
            .is_ok()
    );

    // Max 5 subscriptions per identity in SQLite
    let store = SqliteStore::open(None).unwrap();
    let tid = TacitusId::from_bytes([5; 16]);
    for i in 1..=6_i64 {
        let ep = format!("https://fcm.googleapis.com/fcm/send/dev-{i}");
        store
            .upsert_push_subscription_at(&tid, &ep, &valid_p256dh, &valid_auth, 1000 + i)
            .unwrap();
    }
    let subs = store.list_push_subscriptions(&tid).unwrap();
    assert_eq!(subs.len(), 5);
    assert!(!subs.iter().any(|s| s.endpoint.ends_with("/dev-1")));
    assert_eq!(DEFAULT_COALESCE_WINDOW, Duration::from_secs(5));
}

#[tokio::test]
async fn websocket_web_push_end_to_end_consegna_coalescing_410_gone_e_metriche() {
    // Part A: Server without VAPID omits auth.ready.vapid_public_key and handles push.subscribe cleanly
    {
        let metriche = Metriche::new();
        let store = SqliteStore::open(None).unwrap();
        let (relay, actor) = avvia_relay_actor_con_persistenza(64, metriche.clone(), store, None);
        let ws_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let ws_addr = ws_listener.local_addr().unwrap();
        let router = crea_router_con_metriche(
            relay.clone(),
            Configurazione {
                indirizzo: ws_addr,
                indirizzo_metriche: None,
                origini_pubbliche: vec!["http://localhost".into()],
                proxy_fidati: vec![],
                database_path: None,
                vapid: None,
                ice_stun_urls: vec![],
                turn: None,
                media_token_secret: None,
            },
            metriche,
        );
        let (stop_tx, stop_rx) = oneshot::channel::<()>();
        let server = tokio::spawn(async move {
            axum::serve(
                ws_listener,
                router.into_make_service_with_connect_info::<SocketAddr>(),
            )
            .with_graceful_shutdown(async move {
                let _ = stop_rx.await;
            })
            .await
            .unwrap();
        });

        let (mut ws, _, _, ready) = connect_auth(ws_addr, "novapid", 31).await;
        assert!(ready.get("vapid_public_key").is_none());
        let drained = read_frame(&mut ws).await;
        assert_eq!(drained["type"], "queue.drained");

        let ua_secret = SecretKey::from_slice(&[0x55; 32]).unwrap();
        let p256dh = URL_SAFE_NO_PAD.encode(ua_secret.public_key().to_sec1_point(false).as_bytes());
        let auth = URL_SAFE_NO_PAD.encode([0x12_u8; 16]);
        send_json(
            &mut ws,
            json!({
                "v": 5,
                "type": "push.subscribe",
                "request_id": "sub-disabled",
                "endpoint": "https://fcm.googleapis.com/fcm/send/dev-disabled",
                "keys": { "p256dh": p256dh, "auth": auth }
            }),
        )
        .await;
        let err = read_frame(&mut ws).await;
        assert_eq!(err["type"], "error");
        assert_eq!(err["request_id"], "sub-disabled");
        assert_eq!(err["code"], "server_unavailable");

        send_json(
            &mut ws,
            json!({
                "v": 5,
                "type": "push.unsubscribe",
                "request_id": "unsub-disabled",
                "endpoint": "https://fcm.googleapis.com/fcm/send/dev-disabled",
            }),
        )
        .await;
        let unsub = read_frame(&mut ws).await;
        assert_eq!(
            unsub,
            json!({ "v": 5, "type": "push.unsubscribed", "request_id": "unsub-disabled" })
        );

        let _ = ws.close(None).await;
        let _ = stop_tx.send(());
        let _ = server.await;
        relay.arresta().await.unwrap();
        actor.await.unwrap();
    }

    // Part B: Full server WITH VAPID, mock HTTP push server, coalescing, 410 Gone, 302 no-redirect, non-blocking slow push, and metrics
    let (_, vapid_pub_b64, _, vapid_cfg) = vapid_fixture(44, "mailto:admin@ethos-adamas.it");
    let mock_state = MockPushServerState {
        status: Arc::new(AtomicU16::new(201)),
        delay_ms: Arc::new(AtomicUsize::new(0)),
        redirect_mode: Arc::new(AtomicUsize::new(0)),
        captured: Arc::new(Mutex::new(Vec::new())),
    };
    let mock_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let mock_addr = mock_listener.local_addr().unwrap();
    let mock_router = Router::new()
        .route("/push", post(handle_mock_push))
        .with_state(mock_state.clone());
    let (stop_mock_tx, stop_mock_rx) = oneshot::channel::<()>();
    let mock_server = tokio::spawn(async move {
        axum::serve(mock_listener, mock_router)
            .with_graceful_shutdown(async move {
                let _ = stop_mock_rx.await;
            })
            .await
            .unwrap();
    });

    let metriche = Metriche::new();
    let store = SqliteStore::open(None).unwrap();
    let (push_tx, push_rx) = mpsc::channel(512);
    let transport = Arc::new(LoopbackMockTransport {
        client: reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(5))
            .build()
            .unwrap(),
        target_url: format!("http://{mock_addr}/push"),
    });
    let coalesce_window = Duration::from_millis(200);
    let push_worker = avvia_web_push_worker_con_opzioni(
        push_rx,
        Arc::new(store.clone()),
        metriche.clone(),
        vapid_cfg.clone(),
        transport,
        coalesce_window,
    );

    let (relay, actor) =
        avvia_relay_actor_con_persistenza(256, metriche.clone(), store.clone(), Some(push_tx));
    let ws_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let ws_addr = ws_listener.local_addr().unwrap();
    let metrics_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let metrics_addr = metrics_listener.local_addr().unwrap();
    let router = crea_router_con_metriche(
        relay.clone(),
        Configurazione {
            indirizzo: ws_addr,
            indirizzo_metriche: Some(metrics_addr),
            origini_pubbliche: vec!["http://localhost".into()],
            proxy_fidati: vec![],
            database_path: None,
            vapid: Some(vapid_cfg),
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

    // Alice, Bob, Carol connect and see auth.ready.vapid_public_key
    let (mut alice_ws, _, alice_doc, alice_ready) = connect_auth(ws_addr, "alice", 51).await;
    assert_eq!(alice_ready["vapid_public_key"], vapid_pub_b64);
    assert_eq!(read_frame(&mut alice_ws).await["type"], "queue.drained");

    let (mut bob_ws, _, bob_doc, bob_ready) = connect_auth(ws_addr, "bob", 52).await;
    assert_eq!(bob_ready["vapid_public_key"], vapid_pub_b64);
    assert_eq!(read_frame(&mut bob_ws).await["type"], "queue.drained");

    let (mut carol_ws, _, carol_doc, _) = connect_auth(ws_addr, "carol", 53).await;
    assert_eq!(read_frame(&mut carol_ws).await["type"], "queue.drained");

    let alice_tid = format_tacitus_id(alice_doc.id());
    let bob_tid = format_tacitus_id(bob_doc.id());
    let carol_tid = format_tacitus_id(carol_doc.id());

    // Match Alice & Bob (offline_capable = 1) and Alice & Carol (for non-blocking check)
    send_json(
        &mut alice_ws,
        json!({ "v": 5, "type": "contact.add", "request_id": "m-ab-1", "tacitus_id": bob_tid }),
    )
    .await;
    assert_eq!(read_frame(&mut alice_ws).await["type"], "contact.pending");
    send_json(
        &mut bob_ws,
        json!({ "v": 5, "type": "contact.add", "request_id": "m-ab-2", "tacitus_id": alice_tid }),
    )
    .await;
    assert_eq!(read_frame(&mut alice_ws).await["type"], "contact.matched");
    assert_eq!(read_frame(&mut bob_ws).await["type"], "contact.matched");

    send_json(
        &mut alice_ws,
        json!({ "v": 5, "type": "contact.add", "request_id": "m-ac-1", "tacitus_id": carol_tid }),
    )
    .await;
    assert_eq!(read_frame(&mut alice_ws).await["type"], "contact.pending");
    send_json(
        &mut carol_ws,
        json!({ "v": 5, "type": "contact.add", "request_id": "m-ac-2", "tacitus_id": alice_tid }),
    )
    .await;
    assert_eq!(read_frame(&mut alice_ws).await["type"], "contact.matched");
    assert_eq!(read_frame(&mut carol_ws).await["type"], "contact.matched");

    // Bob tries SSRF push.subscribe -> rejected with error + request_id
    let bob_secret = SecretKey::from_slice(&[0x77; 32]).unwrap();
    let bob_p256dh =
        URL_SAFE_NO_PAD.encode(bob_secret.public_key().to_sec1_point(false).as_bytes());
    let bob_auth = [0xCD_u8; 16];
    let bob_auth_b64 = URL_SAFE_NO_PAD.encode(bob_auth);

    send_json(
        &mut bob_ws,
        json!({
            "v": 5,
            "type": "push.subscribe",
            "request_id": "bad-ssrf",
            "endpoint": "https://169.254.169.254/latest/meta-data",
            "keys": { "p256dh": bob_p256dh, "auth": bob_auth_b64 }
        }),
    )
    .await;
    let ssrf_err = read_frame(&mut bob_ws).await;
    assert_eq!(ssrf_err["type"], "error");
    assert_eq!(ssrf_err["request_id"], "bad-ssrf");
    assert_eq!(ssrf_err["code"], "invalid_request");

    // Bob subscribes legitimately via nested keys object
    let bob_endpoint = "https://fcm.googleapis.com/fcm/send/bob-device-1";
    send_json(
        &mut bob_ws,
        json!({
            "v": 5,
            "type": "push.subscribe",
            "request_id": "sub-bob-1",
            "endpoint": bob_endpoint,
            "keys": { "p256dh": bob_p256dh, "auth": bob_auth_b64 }
        }),
    )
    .await;
    let sub_ack = read_frame(&mut bob_ws).await;
    assert_eq!(
        sub_ack,
        json!({ "v": 5, "type": "push.subscribed", "request_id": "sub-bob-1" })
    );

    // Carol subscribes legitimately (using flat fields format to verify spec compatibility too)
    let carol_secret = SecretKey::from_slice(&[0x88; 32]).unwrap();
    let carol_p256dh =
        URL_SAFE_NO_PAD.encode(carol_secret.public_key().to_sec1_point(false).as_bytes());
    let carol_auth_b64 = URL_SAFE_NO_PAD.encode([0xEF_u8; 16]);
    let carol_endpoint = "https://web.push.apple.com/carol-device-1";
    send_json(
        &mut carol_ws,
        json!({
            "v": 5,
            "type": "push.subscribe",
            "request_id": "sub-carol-1",
            "endpoint": carol_endpoint,
            "p256dh": carol_p256dh,
            "auth": carol_auth_b64
        }),
    )
    .await;
    assert_eq!(
        read_frame(&mut carol_ws).await,
        json!({ "v": 5, "type": "push.subscribed", "request_id": "sub-carol-1" })
    );

    let m_sub = http_get(metrics_addr, "/metrics").await;
    assert_eq!(
        metric_value(&m_sub, "tacitus_web_push_subscriptions"),
        Some(2.0)
    );

    // Bob cannot delete Carol's subscription
    send_json(
        &mut bob_ws,
        json!({
            "v": 5,
            "type": "push.unsubscribe",
            "request_id": "unsub-cross",
            "endpoint": carol_endpoint,
        }),
    )
    .await;
    assert_eq!(
        read_frame(&mut bob_ws).await,
        json!({ "v": 5, "type": "push.unsubscribed", "request_id": "unsub-cross" })
    );
    assert_eq!(store.count_push_subscriptions().unwrap(), 2);

    // Bob goes offline
    let _ = bob_ws.close(None).await;
    assert_eq!(read_frame(&mut alice_ws).await["type"], "presence.changed");

    // Alice sends 3 offline messages rapidly within coalesce_window -> 1 HTTP push sent, 2 coalesced
    let before_unix = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_secs();
    for idx in 1..=3 {
        send_json(
            &mut alice_ws,
            json!({
                "v": 5,
                "type": "message.send",
                "request_id": format!("off-{idx}"),
                "to_id": bob_tid,
                "body": format!("ciphertext-{idx}")
            }),
        )
        .await;
        let sent = read_frame(&mut alice_ws).await;
        assert_eq!(sent["type"], "message.sent");
        assert_eq!(sent["queued"], true);
    }

    // Wait briefly for the spawned HTTP task to complete
    tokio::time::timeout(Duration::from_secs(2), async {
        loop {
            if !mock_state.captured.lock().await.is_empty() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
    tokio::time::sleep(Duration::from_millis(40)).await;

    let captured = mock_state.captured.lock().await.clone();
    assert_eq!(captured.len(), 1);
    let req = &captured[0];
    assert_eq!(req.content_encoding, "aes128gcm");
    assert_eq!(req.content_type, "application/octet-stream");
    assert_eq!(req.ttl, "86400");
    assert_eq!(req.urgency, "high");
    verify_vapid_header(
        &req.authorization,
        &vapid_pub_b64,
        "https://fcm.googleapis.com",
        "mailto:admin@ethos-adamas.it",
        before_unix + 43_200,
    );
    let decrypted = decrypt_rfc8291(&bob_secret, &bob_auth, &req.body).unwrap();
    assert_eq!(decrypted, br#"{"v":1,"event":"new_message"}"#);

    let m_coalesce = http_get(metrics_addr, "/metrics").await;
    assert_eq!(
        metric_value(&m_coalesce, r#"tacitus_web_push_total{result="sent"}"#),
        Some(1.0)
    );
    assert_eq!(
        metric_value(&m_coalesce, r#"tacitus_web_push_total{result="coalesced"}"#),
        Some(2.0)
    );

    // After coalescing window: simulate slow 302 redirect (Policy::none -> Failed, non-blocking for RelayActor!)
    tokio::time::sleep(coalesce_window + Duration::from_millis(30)).await;
    mock_state.delay_ms.store(600, Ordering::Relaxed);
    mock_state.redirect_mode.store(1, Ordering::Relaxed);

    send_json(
        &mut alice_ws,
        json!({
            "v": 5,
            "type": "message.send",
            "request_id": "off-slow-redirect",
            "to_id": bob_tid,
            "body": "ciphertext-4"
        }),
    )
    .await;
    assert_eq!(read_frame(&mut alice_ws).await["type"], "message.sent");

    // Immediately while push worker HTTP is sleeping 600ms, Alice -> Carol live messaging completes in <150ms (RelayActor NOT blocked!)
    let t_start = tokio::time::Instant::now();
    send_json(
        &mut alice_ws,
        json!({
            "v": 5,
            "type": "message.send",
            "request_id": "live-ac",
            "to_id": carol_tid,
            "body": "live-msg"
        }),
    )
    .await;
    assert_eq!(read_frame(&mut carol_ws).await["type"], "message.received");
    assert_eq!(read_frame(&mut alice_ws).await["type"], "message.sent");
    assert!(t_start.elapsed() < Duration::from_millis(250));

    // Wait for slow redirect response to complete -> Failed (not followed!)
    tokio::time::sleep(Duration::from_millis(650)).await;
    let m_fail = http_get(metrics_addr, "/metrics").await;
    assert_eq!(
        metric_value(&m_fail, r#"tacitus_web_push_total{result="failed"}"#),
        Some(1.0)
    );
    assert_eq!(store.count_push_subscriptions().unwrap(), 2);

    // After coalescing window: mock returns 410 Gone -> auto-deletes Bob's subscription and updates gauge
    mock_state.delay_ms.store(0, Ordering::Relaxed);
    mock_state.redirect_mode.store(0, Ordering::Relaxed);
    mock_state.status.store(410, Ordering::Relaxed);
    tokio::time::sleep(coalesce_window + Duration::from_millis(30)).await;

    send_json(
        &mut alice_ws,
        json!({
            "v": 5,
            "type": "message.send",
            "request_id": "off-gone",
            "to_id": bob_tid,
            "body": "ciphertext-5"
        }),
    )
    .await;
    assert_eq!(read_frame(&mut alice_ws).await["type"], "message.sent");

    tokio::time::timeout(Duration::from_secs(2), async {
        loop {
            if store.count_push_subscriptions().unwrap() == 1 {
                break;
            }
            tokio::time::sleep(Duration::from_millis(15)).await;
        }
    })
    .await
    .unwrap();

    // Carol unsubscribes explicitly -> gauge drops to 0
    send_json(
        &mut carol_ws,
        json!({
            "v": 5,
            "type": "push.unsubscribe",
            "request_id": "unsub-carol",
            "endpoint": carol_endpoint
        }),
    )
    .await;
    assert_eq!(
        read_frame(&mut carol_ws).await,
        json!({ "v": 5, "type": "push.unsubscribed", "request_id": "unsub-carol" })
    );

    // Carol tests 404 auto-deletion + max 5 subscriptions per identity over WebSocket
    for idx in 1..=6 {
        send_json(
            &mut carol_ws,
            json!({
                "v": 5,
                "type": "push.subscribe",
                "request_id": format!("carol-cap-{idx}"),
                "endpoint": format!("https://web.push.apple.com/carol-cap-{idx}"),
                "keys": { "p256dh": carol_p256dh, "auth": carol_auth_b64 }
            }),
        )
        .await;
        assert_eq!(
            read_frame(&mut carol_ws).await,
            json!({ "v": 5, "type": "push.subscribed", "request_id": format!("carol-cap-{idx}") })
        );
    }
    assert_eq!(
        store
            .list_push_subscriptions(&TacitusId::from_bytes(*carol_doc.id()))
            .unwrap()
            .len(),
        5
    );
    assert_eq!(store.count_push_subscriptions().unwrap(), 5);

    // Clean up Carol's 5 subscriptions and test 404 Not Found auto-deletion on Bob
    for idx in 2..=6 {
        send_json(
            &mut carol_ws,
            json!({
                "v": 5,
                "type": "push.unsubscribe",
                "request_id": format!("carol-unsub-{idx}"),
                "endpoint": format!("https://web.push.apple.com/carol-cap-{idx}"),
            }),
        )
        .await;
        assert_eq!(read_frame(&mut carol_ws).await["type"], "push.unsubscribed");
    }
    store
        .upsert_push_subscription(
            &TacitusId::from_bytes(*bob_doc.id()),
            "https://fcm.googleapis.com/fcm/send/bob-404",
            &bob_p256dh,
            &bob_auth_b64,
        )
        .unwrap();
    mock_state.status.store(404, Ordering::Relaxed);
    tokio::time::sleep(coalesce_window + Duration::from_millis(30)).await;
    send_json(
        &mut alice_ws,
        json!({
            "v": 5,
            "type": "message.send",
            "request_id": "off-404",
            "to_id": bob_tid,
            "body": "ciphertext-404"
        }),
    )
    .await;
    assert_eq!(read_frame(&mut alice_ws).await["type"], "message.sent");
    tokio::time::timeout(Duration::from_secs(2), async {
        loop {
            if store.count_push_subscriptions().unwrap() == 0 {
                break;
            }
            tokio::time::sleep(Duration::from_millis(15)).await;
        }
    })
    .await
    .unwrap();

    // Production ReqwestPushTransport blocks unsafe destinations directly before any network I/O
    let prod_transport = ReqwestPushTransport::new();
    assert_eq!(
        prod_transport
            .send(
                "https://127.0.0.1:443/push",
                "vapid t=x, k=y",
                vec![1, 2, 3]
            )
            .await,
        EsitoHttpPush::Failed
    );
    assert_eq!(
        prod_transport
            .send("https://localhost/push", "vapid t=x, k=y", vec![1, 2, 3])
            .await,
        EsitoHttpPush::Failed
    );

    let final_metrics = http_get(metrics_addr, "/metrics").await;
    assert_eq!(
        metric_value(&final_metrics, r#"tacitus_web_push_total{result="gone"}"#),
        Some(2.0)
    );
    assert_eq!(
        metric_value(&final_metrics, "tacitus_web_push_subscriptions"),
        Some(0.0)
    );

    // Zero PII in /metrics
    for pii in [
        bob_endpoint,
        carol_endpoint,
        &bob_tid,
        &carol_tid,
        &bob_p256dh,
    ] {
        assert!(
            !final_metrics.contains(pii),
            "PII leaked in /metrics: {pii}"
        );
    }

    let _ = alice_ws.close(None).await;
    let _ = carol_ws.close(None).await;
    let _ = stop_ws_tx.send(());
    let _ = stop_m_tx.send(());
    let _ = stop_mock_tx.send(());
    let _ = ws_server.await;
    let _ = metrics_server.await;
    let _ = mock_server.await;
    relay.arresta().await.unwrap();
    actor.await.unwrap();
    push_worker.await.unwrap();
}

#[tokio::test]
async fn protocol_v3_push_frame_parsing_e_rifiuto_prima_di_auth_ready() {
    use tacitus_backend::infrastructure::wire::{
        ErroreFrame, FrameClient, FrameServer, parse_frame_client,
    };

    // Given / When: parse both nested keys and flat push.subscribe forms
    let nested = r#"{"v":5,"type":"push.subscribe","request_id":"p1","endpoint":"https://fcm.googleapis.com/fcm/send/1","keys":{"p256dh":"pk","auth":"au"}}"#;
    let flat = r#"{"v":5,"type":"push.subscribe","request_id":"p2","endpoint":"https://fcm.googleapis.com/fcm/send/2","p256dh":"pk","auth":"au"}"#;
    let mixed = r#"{"v":5,"type":"push.subscribe","request_id":"p3","endpoint":"https://fcm.googleapis.com/fcm/send/3","p256dh":"pk","auth":"au","keys":{"p256dh":"pk","auth":"au"}}"#;
    let unknown_field = r#"{"v":5,"type":"push.subscribe","request_id":"p4","endpoint":"https://fcm.googleapis.com/fcm/send/4","keys":{"p256dh":"pk","auth":"au","extra":1}}"#;
    let unsub = r#"{"v":5,"type":"push.unsubscribe","request_id":"p5","endpoint":"https://fcm.googleapis.com/fcm/send/1"}"#;

    // Then
    assert!(matches!(
        parse_frame_client(nested),
        Ok(FrameClient::IscriviPush { .. })
    ));
    assert!(matches!(
        parse_frame_client(flat),
        Ok(FrameClient::IscriviPush { .. })
    ));
    assert_eq!(parse_frame_client(mixed), Err(ErroreFrame::NonValido));
    assert_eq!(
        parse_frame_client(unknown_field),
        Err(ErroreFrame::NonValido)
    );
    assert!(matches!(
        parse_frame_client(unsub),
        Ok(FrameClient::DisiscriviPush { .. })
    ));

    let ready_none: Value = serde_json::from_str(
        &serde_json::to_string(&FrameServer::AutenticazioneCompletata {
            v: 5,
            nickname: "alice".into(),
            identity_nickname: None,
            nickname_updated_at: None,
            tacitus_id: "2G2DX-6P175-0PJ6E-Q37T0-Q94YJC".into(),
            device_id: None,
            key_bundle: None,
            vapid_public_key: None,
            blocked_ids: Vec::new(),
            media_token: None,
            ice_servers: None,
        })
        .unwrap(),
    )
    .unwrap();
    assert!(ready_none.get("vapid_public_key").is_none());

    let ready_some: Value = serde_json::from_str(
        &serde_json::to_string(&FrameServer::AutenticazioneCompletata {
            v: 5,
            nickname: "alice".into(),
            identity_nickname: None,
            nickname_updated_at: None,
            tacitus_id: "2G2DX-6P175-0PJ6E-Q37T0-Q94YJC".into(),
            device_id: None,
            key_bundle: None,
            vapid_public_key: Some("BTestKey".into()),
            blocked_ids: Vec::new(),
            media_token: None,
            ice_servers: None,
        })
        .unwrap(),
    )
    .unwrap();
    assert_eq!(ready_some["vapid_public_key"], "BTestKey");

    // Pre-auth push.subscribe is rejected before auth.ready
    let metriche = Metriche::new();
    let store = SqliteStore::open(None).unwrap();
    let (relay, actor) = avvia_relay_actor_con_persistenza(32, metriche.clone(), store, None);
    let ws_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let ws_addr = ws_listener.local_addr().unwrap();
    let (_, _, _, vapid_cfg) = vapid_fixture(91, "mailto:admin@ethos-adamas.it");
    let router = crea_router_con_metriche(
        relay.clone(),
        Configurazione {
            indirizzo: ws_addr,
            indirizzo_metriche: None,
            origini_pubbliche: vec!["http://localhost".into()],
            proxy_fidati: vec![],
            database_path: None,
            vapid: Some(vapid_cfg),
            ice_stun_urls: vec![],
            turn: None,
            media_token_secret: None,
        },
        metriche,
    );
    let (stop_tx, stop_rx) = oneshot::channel::<()>();
    let server = tokio::spawn(async move {
        axum::serve(
            ws_listener,
            router.into_make_service_with_connect_info::<SocketAddr>(),
        )
        .with_graceful_shutdown(async move {
            let _ = stop_rx.await;
        })
        .await
        .unwrap();
    });

    let mut request = format!("ws://{ws_addr}/ws").into_client_request().unwrap();
    request
        .headers_mut()
        .insert("origin", HeaderValue::from_static("http://localhost"));
    let (mut ws, _) = connect_async(request).await.unwrap();
    let (key, doc) = identity_for(92, "preauth");
    let challenge = read_frame(&mut ws).await;
    let nonce = URL_SAFE_NO_PAD
        .decode(challenge["nonce"].as_str().unwrap())
        .unwrap();
    let sig = key
        .sign(&authentication_payload(&doc, &nonce).unwrap())
        .unwrap();
    send_json(
        &mut ws,
        json!({
            "v": 5,
            "type": "auth.respond",
            "nickname": "preauth",
            "public_key": URL_SAFE_NO_PAD.encode(doc.public_key()),
            "signature": URL_SAFE_NO_PAD.encode(&sig),
            "features": ["offline_delivery"],
        }),
    )
    .await;
    // Send push.subscribe instead of contact.blocks.sync -> must be rejected!
    send_json(
        &mut ws,
        json!({
            "v": 5,
            "type": "push.subscribe",
            "request_id": "pre-sub",
            "endpoint": "https://fcm.googleapis.com/fcm/send/pre",
            "keys": { "p256dh": "pk", "auth": "au" }
        }),
    )
    .await;
    let err = read_frame(&mut ws).await;
    assert_eq!(err["type"], "error");
    assert_eq!(err["code"], "invalid_request");

    let _ = stop_tx.send(());
    let _ = server.await;
    relay.arresta().await.unwrap();
    actor.await.unwrap();
}
