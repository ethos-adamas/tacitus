use std::sync::Arc;

use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use p256::ecdsa::{Signature, SigningKey, signature::Signer};
use sha2::{Digest, Sha256};
use tacitus_backend::{
    application::relay::{ComandoRelay, EventoRelay, EventoSessione, MotivoChiusura, Relay},
    domain::{
        dispositivi::{
            CertificatoDispositivo, DeviceId, PasskeyIdentita, RevocaDispositivo,
            TipoSyncDispositivo,
        },
        identita::{IdentitaAutenticata, TacitusId},
        relay::{CorpoCifrato, RichiestaId},
        sessioni::SessionId,
    },
    infrastructure::storage::SqliteStore,
};
use tacitus_protocol::{
    IdentityDocument, device_certificate_payload, device_revocation_payload, generate_device_id,
    parse_device_id, webauthn_challenge_for_payload,
};

fn keypair(seed: u8) -> (SigningKey, Vec<u8>) {
    let mut raw = [0u8; 32];
    raw[31] = seed;
    let sk = SigningKey::from_bytes(&raw.into()).unwrap();
    let pk = sk.verifying_key().to_sec1_point(false).as_bytes().to_vec();
    (sk, pk)
}

fn sign_webauthn(sk: &SigningKey, payload: &[u8]) -> (Vec<u8>, Vec<u8>, Vec<u8>) {
    let challenge = URL_SAFE_NO_PAD.encode(webauthn_challenge_for_payload(payload));
    let client_data_json = format!(
        r#"{{"type":"webauthn.get","challenge":"{challenge}","origin":"https://tacitus.local"}}"#
    )
    .into_bytes();
    let mut auth_data = vec![0u8; 37];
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

#[test]
fn passkey_authorizes_concurrent_device_routes_e2ee_sync_and_revokes() {
    let store = Arc::new(SqliteStore::open(None).unwrap());
    let (mut relay, _) = Relay::con_archivio(store.clone()).unwrap();

    let (_root_sk, root_pk) = keypair(10);
    let doc = IdentityDocument::new("alice", root_pk.clone()).unwrap();
    let tid = TacitusId::from_bytes(*doc.id());
    let identita = IdentitaAutenticata::new(tid.clone(), "alice".to_owned(), root_pk).unwrap();
    let s1 = SessionId::new("sess-primary".to_owned()).unwrap();

    relay
        .registra(
            identita.clone(),
            s1.clone(),
            Vec::new(),
            vec!["offline_delivery".to_owned()],
        )
        .unwrap();

    // 1. Register Passkey
    let (passkey_sk, passkey_pk) = keypair(20);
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
                auth_kind: "webauthn".to_owned(),
                signature: sig,
                authenticator_data: Some(auth_data),
                client_data_json: Some(client_data),
            },
        })
        .unwrap();
    assert!(auth_events.iter().any(|ev| matches!(
        ev,
        EventoRelay::Consegna {
            evento: EventoSessione::DispositivoAutorizzato { .. },
            ..
        }
    )));

    // 3. Connect second device concurrently without displacing primary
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

    // 4b. Secondary can route sync back to primary and receives primary disconnect presence
    let sync_back = relay
        .esegui(ComandoRelay::InstradaSyncDispositivo {
            sessione: s2.clone(),
            richiesta: RichiestaId::new("req-sync-back".to_owned()).unwrap(),
            destinatario_device_id: Some(DeviceId::primary()),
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
    let primary_disc = relay
        .esegui(ComandoRelay::Disconnetti {
            sessione: s1.clone(),
        })
        .unwrap();
    assert!(primary_disc.iter().any(|ev| matches!(
        ev,
        EventoRelay::Consegna {
            sessione,
            evento: EventoSessione::PresenzaDispositivoCambiata {
                device_id,
                online: false,
                ..
            },
        } if *sessione == s2 && device_id.is_primary()
    )));
    let s1_reconnected = SessionId::new("sess-primary-reconnected".to_owned()).unwrap();
    let primary_reconn = relay
        .registra(
            identita,
            s1_reconnected.clone(),
            Vec::new(),
            vec!["offline_delivery".to_owned()],
        )
        .unwrap();
    assert!(primary_reconn.iter().any(|ev| matches!(
        ev,
        EventoRelay::Consegna {
            sessione,
            evento: EventoSessione::PresenzaDispositivoCambiata {
                device_id,
                online: true,
                ..
            },
        } if *sessione == s2 && device_id.is_primary()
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
                auth_kind: "webauthn".to_owned(),
                signature: rev_sig,
                authenticator_data: Some(rev_auth),
                client_data_json: Some(rev_client),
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
