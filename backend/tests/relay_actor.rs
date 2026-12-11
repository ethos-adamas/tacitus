use tacitus_backend::{
    application::{
        ports::coordinatore_relay::{
            ConsegnaFallita, CoordinatoreRelay, ErroreCoordinatore, RegistrazioneSessione,
        },
        relay::{ComandoRelay, ErroreRelay, EventoSessione, MotivoChiusura},
    },
    domain::{
        identita::{IdentitaAutenticata, TacitusId},
        relay::{CorpoCifrato, RichiestaId, TipoPayload},
        sessioni::{Presenza, SessionId},
    },
    infrastructure::actors::{avvia_relay_actor, nuovo_canale_sessione},
};

fn identita(byte: u8, nickname: &str) -> IdentitaAutenticata {
    IdentitaAutenticata::new(
        TacitusId::from_bytes([byte; 16]),
        nickname.to_owned(),
        vec![byte; 65],
    )
    .unwrap()
}

#[test]
fn una_mailbox_di_sessione_piena_applica_backpressure() {
    // Given
    let (destinatario, _ricevitore) = nuovo_canale_sessione(sessione("alice-session"), 1);
    let evento = EventoSessione::PresenzaCambiata {
        tacitus_id: TacitusId::from_bytes([2; 16]),
        presenza: Presenza::Online,
        devices: vec![],
    };
    destinatario.consegna(evento.clone()).unwrap();

    // When
    let risultato = destinatario.consegna(evento);

    // Then
    assert_eq!(risultato, Err(ConsegnaFallita::MailboxPiena));
}

fn sessione(value: &str) -> SessionId {
    SessionId::new(value).unwrap()
}

fn richiesta(value: &str) -> RichiestaId {
    RichiestaId::new(value).unwrap()
}

#[tokio::test]
async fn una_sessione_destinataria_chiusa_non_riceve_conferme_false() {
    // Given
    let (relay, actor) = avvia_relay_actor(32);
    let alice = identita(1, "Alice");
    let bob = identita(2, "Bob");
    let alice_id = alice.tacitus_id().clone();
    let bob_id = bob.tacitus_id().clone();
    let alice_sessione = sessione("alice-session");
    let bob_sessione = sessione("bob-session");
    let (alice_destinatario, mut alice_eventi) = nuovo_canale_sessione(alice_sessione.clone(), 8);
    let (bob_destinatario, mut bob_eventi) = nuovo_canale_sessione(bob_sessione.clone(), 8);
    relay
        .registra(RegistrazioneSessione {
            identita: alice,
            sessione: alice_sessione.clone(),
            blocchi: vec![],
            features: vec![],
            destinatario: alice_destinatario,
        })
        .await
        .unwrap();
    relay
        .registra(RegistrazioneSessione {
            identita: bob,
            sessione: bob_sessione.clone(),
            blocchi: vec![],
            features: vec![],
            destinatario: bob_destinatario,
        })
        .await
        .unwrap();
    alice_eventi.eventi.recv().await.unwrap();
    bob_eventi.eventi.recv().await.unwrap();
    relay
        .esegui(ComandoRelay::CreaIntento {
            sessione: alice_sessione.clone(),
            richiesta: richiesta("contact-a"),
            destinatario: bob_id.clone(),
        })
        .await
        .unwrap();
    alice_eventi.eventi.recv().await.unwrap();
    relay
        .esegui(ComandoRelay::CreaIntento {
            sessione: bob_sessione.clone(),
            richiesta: richiesta("contact-b"),
            destinatario: alice_id,
        })
        .await
        .unwrap();
    alice_eventi.eventi.recv().await.unwrap();
    bob_eventi.eventi.recv().await.unwrap();
    drop(bob_eventi);

    // When
    let risultato = relay
        .esegui(ComandoRelay::Instrada {
            sessione: alice_sessione,
            richiesta: richiesta("message-1"),
            destinatario: bob_id,
            destinatario_device_id: None,
            tipo: TipoPayload::Messaggio,
            corpo: CorpoCifrato::new("opaque").unwrap(),
        })
        .await;

    // Then
    assert_eq!(
        risultato,
        Err(ErroreCoordinatore::Relay(
            ErroreRelay::ContattoNonDisponibile
        ))
    );
    assert!(!matches!(
        alice_eventi.eventi.try_recv(),
        Ok(EventoSessione::PayloadInviato { .. })
    ));
    relay.arresta().await.unwrap();
    actor.await.unwrap();
}

#[tokio::test]
async fn lo_shutdown_chiude_le_sessioni_con_service_restart() {
    // Given
    let (relay, actor) = avvia_relay_actor(8);
    let alice = identita(1, "Alice");
    let alice_sessione = sessione("alice-session");
    let (destinatario, mut ricevitore) = nuovo_canale_sessione(alice_sessione.clone(), 4);
    relay
        .registra(RegistrazioneSessione {
            identita: alice,
            sessione: alice_sessione,
            blocchi: vec![],
            features: vec![],
            destinatario,
        })
        .await
        .unwrap();
    ricevitore.eventi.recv().await.unwrap();

    // When
    relay.arresta().await.unwrap();

    // Then
    ricevitore.chiusura.changed().await.unwrap();
    assert_eq!(
        ricevitore.chiusura.borrow().clone(),
        Some(MotivoChiusura::RiavvioServizio)
    );
    actor.await.unwrap();
}

#[tokio::test]
async fn una_registrazione_fallita_non_lascia_una_sessione_fantasma() {
    // Given
    let (relay, actor) = avvia_relay_actor(32);
    let alice = identita(1, "Alice");
    let bob = identita(2, "Bob");
    let alice_id = alice.tacitus_id().clone();
    let bob_id = bob.tacitus_id().clone();
    let alice_sessione = sessione("alice-session");
    let bob_sessione = sessione("bob-session");
    let (alice_destinatario, mut alice_eventi) = nuovo_canale_sessione(alice_sessione.clone(), 1);
    let (bob_destinatario, mut bob_eventi) = nuovo_canale_sessione(bob_sessione.clone(), 8);
    relay
        .registra(RegistrazioneSessione {
            identita: alice,
            sessione: alice_sessione.clone(),
            blocchi: vec![],
            features: vec![],
            destinatario: alice_destinatario,
        })
        .await
        .unwrap();
    relay
        .registra(RegistrazioneSessione {
            identita: bob.clone(),
            sessione: bob_sessione.clone(),
            blocchi: vec![],
            features: vec![],
            destinatario: bob_destinatario,
        })
        .await
        .unwrap();
    alice_eventi.eventi.recv().await.unwrap();
    bob_eventi.eventi.recv().await.unwrap();
    relay
        .esegui(ComandoRelay::CreaIntento {
            sessione: alice_sessione.clone(),
            richiesta: richiesta("contact-a"),
            destinatario: bob_id,
        })
        .await
        .unwrap();
    alice_eventi.eventi.recv().await.unwrap();
    relay
        .esegui(ComandoRelay::CreaIntento {
            sessione: bob_sessione.clone(),
            richiesta: richiesta("contact-b"),
            destinatario: alice_id.clone(),
        })
        .await
        .unwrap();
    alice_eventi.eventi.recv().await.unwrap();
    bob_eventi.eventi.recv().await.unwrap();
    relay
        .esegui(ComandoRelay::Disconnetti {
            sessione: bob_sessione,
        })
        .await
        .unwrap();
    let nuova_sessione = sessione("bob-session-2");
    let (nuovo_destinatario, nuovi_eventi) = nuovo_canale_sessione(nuova_sessione.clone(), 8);
    // Chiude il ricevitore della sessione in registrazione così la consegna al chiamante fallisce.
    drop(nuovi_eventi);

    // When
    let registrazione = relay
        .registra(RegistrazioneSessione {
            identita: bob,
            sessione: nuova_sessione.clone(),
            blocchi: vec![],
            features: vec![],
            destinatario: nuovo_destinatario,
        })
        .await;
    let comando_successivo = relay
        .esegui(ComandoRelay::CreaIntento {
            sessione: nuova_sessione,
            richiesta: richiesta("ghost-command"),
            destinatario: alice_id,
        })
        .await;

    // Then
    assert_eq!(
        registrazione,
        Err(ErroreCoordinatore::Relay(
            ErroreRelay::ContattoNonDisponibile
        ))
    );
    assert_eq!(
        comando_successivo,
        Err(ErroreCoordinatore::Relay(
            ErroreRelay::AutenticazioneFallita
        ))
    );
    relay.arresta().await.unwrap();
    actor.await.unwrap();
}

#[tokio::test]
async fn errore_consegna_peer_in_sincronizza_riconnessioni_non_interrompe_il_batch() {
    use p256::ecdsa::{Signature, SigningKey, signature::Signer};
    use tacitus_backend::domain::relazioni::RicevutaRiconnessione;
    use tacitus_protocol::{IdentityDocument, parse_tacitus_id, reconnect_receipt_payload};

    fn identita_reale(seed: u8, nickname: &str) -> (IdentitaAutenticata, SigningKey) {
        let key = SigningKey::from_bytes((&[seed; 32]).into()).unwrap();
        let pk = key.verifying_key().to_sec1_point(false).as_bytes().to_vec();
        let doc = IdentityDocument::new(nickname, pk.clone()).unwrap();
        let id = TacitusId::from_bytes(*doc.id());
        (
            IdentitaAutenticata::new(id, doc.nickname().to_owned(), pk).unwrap(),
            key,
        )
    }

    fn ricevuta(
        beneficiario: &TacitusId,
        firmatario: &IdentitaAutenticata,
        chiave: &SigningKey,
    ) -> RicevutaRiconnessione {
        let payload = reconnect_receipt_payload(
            &parse_tacitus_id(beneficiario.as_str()).unwrap(),
            &parse_tacitus_id(firmatario.tacitus_id().as_str()).unwrap(),
        )
        .unwrap();
        let sig: Signature = chiave.sign(&payload);
        RicevutaRiconnessione::new(
            firmatario.tacitus_id().clone(),
            firmatario.nickname(),
            firmatario.documento_pubblico().to_vec(),
            sig.to_bytes().to_vec(),
        )
        .unwrap()
    }

    // Given
    let (relay, actor) = avvia_relay_actor(32);
    let (alice, _) = identita_reale(81, "alice");
    let (bob_closed, bob_key) = identita_reale(82, "bob");
    let (eve_full, eve_key) = identita_reale(83, "eve");
    let (carol_ok, carol_key) = identita_reale(84, "carol");
    let (dave_offline, dave_key) = identita_reale(85, "dave");
    let alice_id = alice.tacitus_id().clone();
    let bob_id = bob_closed.tacitus_id().clone();
    let eve_id = eve_full.tacitus_id().clone();
    let carol_id = carol_ok.tacitus_id().clone();
    let dave_id = dave_offline.tacitus_id().clone();
    let alice_s = sessione("alice-s");
    let bob_s = sessione("bob-s");
    let eve_s = sessione("eve-s");
    let carol_s = sessione("carol-s");
    let (alice_dest, mut alice_eventi) = nuovo_canale_sessione(alice_s.clone(), 16);
    let (bob_dest, mut bob_eventi) = nuovo_canale_sessione(bob_s.clone(), 8);
    let (eve_dest, mut eve_eventi) = nuovo_canale_sessione(eve_s.clone(), 1);
    let (carol_dest, mut carol_eventi) = nuovo_canale_sessione(carol_s.clone(), 8);

    for (identita, sess, dest) in [
        (alice, alice_s.clone(), alice_dest),
        (bob_closed.clone(), bob_s.clone(), bob_dest),
        (eve_full.clone(), eve_s.clone(), eve_dest),
        (carol_ok.clone(), carol_s.clone(), carol_dest),
    ] {
        relay
            .registra(RegistrazioneSessione {
                identita,
                sessione: sess,
                blocchi: vec![],
                features: vec![],
                destinatario: dest,
            })
            .await
            .unwrap();
    }
    alice_eventi.eventi.recv().await.unwrap();
    bob_eventi.eventi.recv().await.unwrap();
    eve_eventi.eventi.recv().await.unwrap();
    carol_eventi.eventi.recv().await.unwrap();

    // Bob, Eve, Carol queue intents toward Alice; then Bob drops receiver and Eve leaves 1-slot mailbox full
    for (sess, req) in [(bob_s, "b-to-a"), (eve_s, "e-to-a"), (carol_s, "c-to-a")] {
        relay
            .esegui(ComandoRelay::CreaIntento {
                sessione: sess,
                richiesta: richiesta(req),
                destinatario: alice_id.clone(),
            })
            .await
            .unwrap();
    }
    drop(bob_eventi.eventi);
    // Notice eve_eventi (cap 1) now holds IntentoConfermato unread, so any next delivery fails with MailboxPiena
    let _ = carol_eventi.eventi.recv().await.unwrap();

    // When
    let sync_result = relay
        .esegui(ComandoRelay::SincronizzaRiconnessioni {
            sessione: alice_s,
            richiesta: richiesta("sync-batch"),
            contatti: vec![
                ricevuta(&alice_id, &bob_closed, &bob_key),
                ricevuta(&alice_id, &eve_full, &eve_key),
                ricevuta(&alice_id, &carol_ok, &carol_key),
                ricevuta(&alice_id, &dave_offline, &dave_key),
            ],
        })
        .await;

    // Then: command succeeds and delivers remaining matches, pending intent, and RiconnessioneSincronizzata
    assert_eq!(sync_result, Ok(()));
    let mut ricevuti_alice = Vec::new();
    while let Ok(evento) = alice_eventi.eventi.try_recv() {
        ricevuti_alice.push(evento);
    }
    assert!(ricevuti_alice.iter().any(|e| matches!(
        e,
        EventoSessione::RelazioneStabilita { tacitus_id, .. } if tacitus_id == &bob_id
    )));
    assert!(ricevuti_alice.iter().any(|e| matches!(
        e,
        EventoSessione::PresenzaCambiata {
            tacitus_id,
            presenza: Presenza::Offline,
            ..
        } if tacitus_id == &bob_id
    )));
    assert!(ricevuti_alice.iter().any(|e| matches!(
        e,
        EventoSessione::RelazioneStabilita { tacitus_id, .. } if tacitus_id == &eve_id
    )));
    assert!(ricevuti_alice.iter().any(|e| matches!(
        e,
        EventoSessione::PresenzaCambiata {
            tacitus_id,
            presenza: Presenza::Offline,
            ..
        } if tacitus_id == &eve_id
    )));
    assert!(ricevuti_alice.iter().any(|e| matches!(
        e,
        EventoSessione::RelazioneStabilita { tacitus_id, .. } if tacitus_id == &carol_id
    )));
    assert!(ricevuti_alice.iter().any(|e| matches!(
        e,
        EventoSessione::IntentoConfermato {
            richiesta: None,
            tacitus_id
        } if tacitus_id == &dave_id
    )));
    assert!(ricevuti_alice.iter().any(|e| matches!(
        e,
        EventoSessione::RiconnessioneSincronizzata { richiesta: req } if req == &richiesta("sync-batch")
    )));
    assert!(matches!(
        carol_eventi.eventi.try_recv(),
        Ok(EventoSessione::RelazioneStabilita { tacitus_id, .. }) if tacitus_id == alice_id
    ));
    assert_eq!(
        *bob_eventi.chiusura.borrow(),
        Some(MotivoChiusura::SessioneLenta)
    );
    assert_eq!(
        *eve_eventi.chiusura.borrow(),
        Some(MotivoChiusura::SessioneLenta)
    );

    relay.arresta().await.unwrap();
    actor.await.unwrap();
}

#[tokio::test]
async fn pulizia_scadenze_actor_rimuove_pairing_key_bundle_e_cronologia_richieste_scadute() {
    use p256::ecdsa::{Signature, SigningKey, signature::Signer};
    use tacitus_backend::{
        domain::{
            dispositivi::{
                CertificatoDispositivo, DeviceId, FirmaAutorizzazione, PAIRING_KEY_BUNDLE_TTL_SECS,
            },
            relazioni::FINESTRA_RATE_LIMIT_RICHIESTE_SECS,
        },
        infrastructure::{
            actors::avvia_relay_actor_con_persistenza, osservabilita::Metriche,
            storage::SqliteStore,
        },
    };
    use tacitus_protocol::{
        CONTACT_REQUEST_POW_BITS, IdentityDocument, device_certificate_payload, generate_device_id,
        parse_device_id, solve_contact_request_pow,
    };

    // Given: an actor with Alice registered, a pending pairing key_bundle for dev2,
    //        and Alice having exhausted the 10-request sliding-window contact request rate limit
    let store = SqliteStore::open(None).unwrap();
    let (relay, actor) = avvia_relay_actor_con_persistenza(64, Metriche::new(), store, None);

    let alice_sk = SigningKey::from_bytes((&[31_u8; 32]).into()).unwrap();
    let alice_pk = alice_sk
        .verifying_key()
        .to_sec1_point(false)
        .as_bytes()
        .to_vec();
    let alice_doc = IdentityDocument::new("alice", alice_pk.clone()).unwrap();
    let alice_tid = TacitusId::from_bytes(*alice_doc.id());
    let alice_id =
        IdentitaAutenticata::new(alice_tid.clone(), "alice".to_owned(), alice_pk).unwrap();
    let dev1 = DeviceId::parse(&generate_device_id().unwrap()).unwrap();
    let alice_s = sessione("alice-cleanup-s");
    let (alice_dest, mut alice_eventi) = nuovo_canale_sessione(alice_s.clone(), 64);

    relay
        .registra_con_drenaggio_dispositivo(
            RegistrazioneSessione {
                identita: alice_id,
                sessione: alice_s.clone(),
                blocchi: vec![],
                features: vec!["offline_delivery".to_owned()],
                destinatario: alice_dest,
            },
            dev1,
            Some("Desktop".to_owned()),
        )
        .await
        .unwrap();

    let dev2_str = generate_device_id().unwrap();
    let dev2 = DeviceId::parse(&dev2_str).unwrap();
    let dev2_bytes = parse_device_id(&dev2_str).unwrap();
    let dev2_sk = SigningKey::from_bytes((&[32_u8; 32]).into()).unwrap();
    let dev2_pk = dev2_sk
        .verifying_key()
        .to_sec1_point(false)
        .as_bytes()
        .to_vec();
    let cert_sig: Signature = alice_sk.sign(
        &device_certificate_payload(alice_doc.id(), &dev2_bytes, &dev2_pk, "Phone", 1).unwrap(),
    );
    relay
        .esegui(ComandoRelay::AutorizzaDispositivo {
            sessione: alice_s.clone(),
            richiesta: richiesta("req-auth-dev2"),
            certificato: CertificatoDispositivo {
                device_id: dev2.clone(),
                label: "Phone".to_owned(),
                device_public_key: dev2_pk.clone(),
                epoch: 1,
                autorizzazione: FirmaAutorizzazione::diretta(cert_sig.to_bytes().to_vec()).unwrap(),
            },
            key_bundle: Some("expiring-key-bundle".to_owned()),
        })
        .await
        .unwrap();
    let _ = alice_eventi.eventi.recv().await.unwrap();

    // Exhaust the 10-request rate-limit window (send 5, cancel 5, send 5, cancel 1)
    let targets: Vec<TacitusId> = (1_u8..=11_u8)
        .map(|b| TacitusId::from_bytes([100 + b; 16]))
        .collect();
    for (i, target) in targets.iter().enumerate().take(5) {
        let nonce = u64::from(
            solve_contact_request_pow(
                &alice_tid.to_bytes(),
                &target.to_bytes(),
                CONTACT_REQUEST_POW_BITS,
            )
            .unwrap(),
        );
        relay
            .esegui(ComandoRelay::InviaRichiestaContatto {
                sessione: alice_s.clone(),
                richiesta: richiesta(&format!("cr-{i}")),
                destinatario: target.clone(),
                pow_nonce: nonce,
            })
            .await
            .unwrap();
        let _ = alice_eventi.eventi.recv().await.unwrap();
    }
    for (i, target) in targets.iter().enumerate().take(5) {
        relay
            .esegui(ComandoRelay::AnnullaRichiestaContatto {
                sessione: alice_s.clone(),
                richiesta: richiesta(&format!("cancel-{i}")),
                destinatario: target.clone(),
            })
            .await
            .unwrap();
        let _ = alice_eventi.eventi.recv().await.unwrap();
    }
    for (i, target) in targets.iter().enumerate().take(10).skip(5) {
        let nonce = u64::from(
            solve_contact_request_pow(
                &alice_tid.to_bytes(),
                &target.to_bytes(),
                CONTACT_REQUEST_POW_BITS,
            )
            .unwrap(),
        );
        relay
            .esegui(ComandoRelay::InviaRichiestaContatto {
                sessione: alice_s.clone(),
                richiesta: richiesta(&format!("cr-{i}")),
                destinatario: target.clone(),
                pow_nonce: nonce,
            })
            .await
            .unwrap();
        let _ = alice_eventi.eventi.recv().await.unwrap();
    }
    relay
        .esegui(ComandoRelay::AnnullaRichiestaContatto {
            sessione: alice_s.clone(),
            richiesta: richiesta("cancel-5"),
            destinatario: targets[5].clone(),
        })
        .await
        .unwrap();
    let _ = alice_eventi.eventi.recv().await.unwrap();

    let eleventh_nonce = u64::from(
        solve_contact_request_pow(
            &alice_tid.to_bytes(),
            &targets[10].to_bytes(),
            CONTACT_REQUEST_POW_BITS,
        )
        .unwrap(),
    );
    assert_eq!(
        relay
            .esegui(ComandoRelay::InviaRichiestaContatto {
                sessione: alice_s.clone(),
                richiesta: richiesta("cr-11-blocked"),
                destinatario: targets[10].clone(),
                pow_nonce: eleventh_nonce,
            })
            .await,
        Err(ErroreCoordinatore::Relay(ErroreRelay::TroppeRichieste))
    );

    // When: actor periodic expiry sweep runs at a future timestamp past both TTLs
    let futuro = SqliteStore::now_unix_secs()
        + PAIRING_KEY_BUNDLE_TTL_SECS.max(FINESTRA_RATE_LIMIT_RICHIESTE_SECS)
        + 10;
    relay.pulisci_scadenze_a(futuro).await.unwrap();

    // Then: dev2 connecting receives key_bundle: None (pruned from in-memory map, not leaked)
    let dev2_s = sessione("dev2-cleanup-s");
    let (dev2_dest, _dev2_eventi) = nuovo_canale_sessione(dev2_s.clone(), 16);
    let iniziali_dev2 = relay
        .registra_dispositivo_collegato(
            tacitus_backend::infrastructure::actors::RegistrazioneDispositivo {
                tacitus_id: alice_tid,
                device_id: dev2,
                device_public_key: dev2_pk,
                blocchi: vec![],
                features: vec!["offline_delivery".to_owned()],
                sessione: dev2_s,
                destinatario: dev2_dest,
            },
        )
        .await
        .unwrap();
    let ready = iniziali_dev2
        .iter()
        .find_map(|item| match &item.evento {
            EventoSessione::AutenticazioneCompletata { key_bundle, .. } => Some(key_bundle),
            _ => None,
        })
        .expect("auth.ready present");
    assert_eq!(ready, &None);

    // And: Alice's expired contact-request history was pruned, so the 11th request now succeeds
    relay
        .esegui(ComandoRelay::InviaRichiestaContatto {
            sessione: alice_s,
            richiesta: richiesta("cr-11-after-sweep"),
            destinatario: targets[10].clone(),
            pow_nonce: eleventh_nonce,
        })
        .await
        .unwrap();

    relay.arresta().await.unwrap();
    actor.await.unwrap();
}

#[tokio::test]
async fn eviction_sessione_lenta_propaga_presenza_e_eviction_a_cascata_tramite_handler_unificato() {
    // Given: Alice, Bob, and Carol are mutually matched; both Bob and Carol have full 1-slot mailboxes
    let (relay, actor) = avvia_relay_actor(32);
    let alice = identita(61, "Alice");
    let bob = identita(62, "Bob");
    let carol = identita(63, "Carol");
    let alice_id = alice.tacitus_id().clone();
    let bob_id = bob.tacitus_id().clone();
    let carol_id = carol.tacitus_id().clone();
    let alice_s = sessione("alice-evict-s");
    let bob_s = sessione("bob-evict-s");
    let carol_s = sessione("carol-evict-s");
    let (alice_dest, mut alice_eventi) = nuovo_canale_sessione(alice_s.clone(), 16);
    let (bob_dest, mut bob_eventi) = nuovo_canale_sessione(bob_s.clone(), 1);
    let (carol_dest, mut carol_eventi) = nuovo_canale_sessione(carol_s.clone(), 1);

    for (id, sess, dest) in [
        (alice, alice_s.clone(), alice_dest),
        (bob, bob_s.clone(), bob_dest),
        (carol, carol_s.clone(), carol_dest),
    ] {
        relay
            .registra(RegistrazioneSessione {
                identita: id,
                sessione: sess,
                blocchi: vec![],
                features: vec![],
                destinatario: dest,
            })
            .await
            .unwrap();
    }
    let _ = alice_eventi.eventi.recv().await.unwrap();
    let _ = bob_eventi.eventi.recv().await.unwrap();
    let _ = carol_eventi.eventi.recv().await.unwrap();

    // Establish triangle of relationships: Alice<->Bob, Alice<->Carol, Bob<->Carol
    relay
        .esegui(ComandoRelay::CreaIntento {
            sessione: alice_s.clone(),
            richiesta: richiesta("ab-1"),
            destinatario: bob_id.clone(),
        })
        .await
        .unwrap();
    let _ = alice_eventi.eventi.recv().await.unwrap();
    relay
        .esegui(ComandoRelay::CreaIntento {
            sessione: bob_s.clone(),
            richiesta: richiesta("ab-2"),
            destinatario: alice_id.clone(),
        })
        .await
        .unwrap();
    let _ = alice_eventi.eventi.recv().await.unwrap();
    let _ = bob_eventi.eventi.recv().await.unwrap();

    relay
        .esegui(ComandoRelay::CreaIntento {
            sessione: alice_s.clone(),
            richiesta: richiesta("ac-1"),
            destinatario: carol_id.clone(),
        })
        .await
        .unwrap();
    let _ = alice_eventi.eventi.recv().await.unwrap();
    relay
        .esegui(ComandoRelay::CreaIntento {
            sessione: carol_s.clone(),
            richiesta: richiesta("ac-2"),
            destinatario: alice_id.clone(),
        })
        .await
        .unwrap();
    let _ = alice_eventi.eventi.recv().await.unwrap();
    let _ = carol_eventi.eventi.recv().await.unwrap();

    relay
        .esegui(ComandoRelay::CreaIntento {
            sessione: bob_s.clone(),
            richiesta: richiesta("bc-1"),
            destinatario: carol_id.clone(),
        })
        .await
        .unwrap();
    let _ = bob_eventi.eventi.recv().await.unwrap();
    relay
        .esegui(ComandoRelay::CreaIntento {
            sessione: carol_s.clone(),
            richiesta: richiesta("bc-2"),
            destinatario: bob_id.clone(),
        })
        .await
        .unwrap();
    let _ = bob_eventi.eventi.recv().await.unwrap();
    let _ = carol_eventi.eventi.recv().await.unwrap();

    // Fill Bob's and Carol's 1-slot mailboxes without draining them
    relay
        .esegui(ComandoRelay::Instrada {
            sessione: alice_s.clone(),
            richiesta: richiesta("fill-bob"),
            destinatario: bob_id.clone(),
            destinatario_device_id: None,
            tipo: TipoPayload::Messaggio,
            corpo: CorpoCifrato::new("fill-bob").unwrap(),
        })
        .await
        .unwrap();
    let _ = alice_eventi.eventi.recv().await.unwrap();
    relay
        .esegui(ComandoRelay::Instrada {
            sessione: alice_s.clone(),
            richiesta: richiesta("fill-carol"),
            destinatario: carol_id.clone(),
            destinatario_device_id: None,
            tipo: TipoPayload::Messaggio,
            corpo: CorpoCifrato::new("fill-carol").unwrap(),
        })
        .await
        .unwrap();
    let _ = alice_eventi.eventi.recv().await.unwrap();

    // When: Alice routes another message to slow Bob, triggering Bob's eviction and presence delivery to slow Carol
    let risultato = relay
        .esegui(ComandoRelay::Instrada {
            sessione: alice_s,
            richiesta: richiesta("overflow-bob"),
            destinatario: bob_id.clone(),
            destinatario_device_id: None,
            tipo: TipoPayload::Messaggio,
            corpo: CorpoCifrato::new("overflow-bob").unwrap(),
        })
        .await;

    // Then: routing fails cleanly, BOTH slow Bob and slow Carol are evicted with SessioneLenta,
    //       Alice receives offline presence for BOTH, and neither ghost session remains authenticated
    assert_eq!(
        risultato,
        Err(ErroreCoordinatore::Relay(
            ErroreRelay::ContattoNonDisponibile
        ))
    );
    assert_eq!(
        *bob_eventi.chiusura.borrow(),
        Some(MotivoChiusura::SessioneLenta)
    );
    assert_eq!(
        *carol_eventi.chiusura.borrow(),
        Some(MotivoChiusura::SessioneLenta)
    );

    let mut ricevuti_alice = Vec::new();
    while let Ok(evento) = alice_eventi.eventi.try_recv() {
        ricevuti_alice.push(evento);
    }
    assert!(ricevuti_alice.iter().any(|e| matches!(
        e,
        EventoSessione::PresenzaCambiata {
            tacitus_id,
            presenza: Presenza::Offline,
            ..
        } if tacitus_id == &bob_id
    )));
    assert!(ricevuti_alice.iter().any(|e| matches!(
        e,
        EventoSessione::PresenzaCambiata {
            tacitus_id,
            presenza: Presenza::Offline,
            ..
        } if tacitus_id == &carol_id
    )));
    assert_eq!(
        relay
            .esegui(ComandoRelay::CreaIntento {
                sessione: carol_s,
                richiesta: richiesta("carol-ghost"),
                destinatario: alice_id,
            })
            .await,
        Err(ErroreCoordinatore::Relay(
            ErroreRelay::AutenticazioneFallita
        ))
    );

    relay.arresta().await.unwrap();
    actor.await.unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn relay_actor_multi_thread_block_in_place_gestisce_carico_concorrente_senza_starvation() {
    use std::time::{Duration, SystemTime, UNIX_EPOCH};

    use p256::ecdsa::{Signature, SigningKey, signature::Signer};
    use tacitus_backend::{
        application::ports::archivio_relay::{ArchivioIdentita, ArchivioRelay},
        domain::dispositivi::{CertificatoDispositivo, DeviceId, FirmaAutorizzazione},
        infrastructure::{
            actors::{RegistrazioneDispositivo, avvia_relay_actor_con_persistenza},
            osservabilita::Metriche,
            storage::SqliteStore,
        },
    };
    use tacitus_protocol::{
        IdentityDocument, device_certificate_payload, generate_device_id, parse_device_id,
    };

    struct TempDb(std::path::PathBuf);
    impl Drop for TempDb {
        fn drop(&mut self) {
            let _ = std::fs::remove_file(&self.0);
            let mut wal = self.0.as_os_str().to_os_string();
            wal.push("-wal");
            let _ = std::fs::remove_file(&wal);
            let mut shm = self.0.as_os_str().to_os_string();
            shm.push("-shm");
            let _ = std::fs::remove_file(&shm);
        }
    }

    // Given: a file-backed WAL SqliteStore driving RelayActor on a 2-worker multi_thread runtime
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let db = TempDb(std::env::temp_dir().join(format!(
        "tacitus_actor_mt_{}_{}.db",
        std::process::id(),
        nanos
    )));
    let store = SqliteStore::new(&db.0).unwrap();
    let (relay, actor) =
        avvia_relay_actor_con_persistenza(256, Metriche::new(), store.clone(), None);

    let alice_sk = SigningKey::from_bytes((&[71_u8; 32]).into()).unwrap();
    let alice_pk = alice_sk
        .verifying_key()
        .to_sec1_point(false)
        .as_bytes()
        .to_vec();
    let alice_doc = IdentityDocument::new("alice", alice_pk.clone()).unwrap();
    let alice_tid = TacitusId::from_bytes(*alice_doc.id());
    let alice = IdentitaAutenticata::new(alice_tid.clone(), "alice".to_owned(), alice_pk).unwrap();

    let bob_sk = SigningKey::from_bytes((&[72_u8; 32]).into()).unwrap();
    let bob_pk = bob_sk
        .verifying_key()
        .to_sec1_point(false)
        .as_bytes()
        .to_vec();
    let bob_doc = IdentityDocument::new("bob", bob_pk.clone()).unwrap();
    let bob_tid = TacitusId::from_bytes(*bob_doc.id());
    let bob = IdentitaAutenticata::new(bob_tid.clone(), "bob".to_owned(), bob_pk).unwrap();

    let alice_dev1 = DeviceId::parse(&generate_device_id().unwrap()).unwrap();
    let bob_dev1 = DeviceId::parse(&generate_device_id().unwrap()).unwrap();
    let alice_s = sessione("mt-alice-1");
    let bob_s = sessione("mt-bob-1");
    let (alice_dest, mut alice_rx) = nuovo_canale_sessione(alice_s.clone(), 256);
    let (bob_dest, mut bob_rx) = nuovo_canale_sessione(bob_s.clone(), 256);
    let offline_features = vec!["offline_delivery".to_owned(), "groups".to_owned()];

    relay
        .registra_con_drenaggio_dispositivo(
            RegistrazioneSessione {
                identita: alice,
                sessione: alice_s.clone(),
                blocchi: vec![],
                features: offline_features.clone(),
                destinatario: alice_dest,
            },
            alice_dev1,
            Some("Desktop".to_owned()),
        )
        .await
        .unwrap();
    relay
        .registra_con_drenaggio_dispositivo(
            RegistrazioneSessione {
                identita: bob.clone(),
                sessione: bob_s.clone(),
                blocchi: vec![],
                features: offline_features.clone(),
                destinatario: bob_dest,
            },
            bob_dev1,
            Some("Phone".to_owned()),
        )
        .await
        .unwrap();

    // Establish offline-capable relationship and authorize Alice's second device with a pairing bundle
    relay
        .esegui(ComandoRelay::CreaIntento {
            sessione: alice_s.clone(),
            richiesta: richiesta("mt-ab-1"),
            destinatario: bob_tid.clone(),
        })
        .await
        .unwrap();
    relay
        .esegui(ComandoRelay::CreaIntento {
            sessione: bob_s.clone(),
            richiesta: richiesta("mt-ab-2"),
            destinatario: alice_tid.clone(),
        })
        .await
        .unwrap();
    let _ = alice_rx.eventi.recv().await.unwrap();
    let _ = alice_rx.eventi.recv().await.unwrap();
    let _ = bob_rx.eventi.recv().await.unwrap();

    let dev2_str = generate_device_id().unwrap();
    let dev2 = DeviceId::parse(&dev2_str).unwrap();
    let dev2_bytes = parse_device_id(&dev2_str).unwrap();
    let dev2_sk = SigningKey::from_bytes((&[73_u8; 32]).into()).unwrap();
    let dev2_pk = dev2_sk
        .verifying_key()
        .to_sec1_point(false)
        .as_bytes()
        .to_vec();
    let cert_sig: Signature = alice_sk.sign(
        &device_certificate_payload(alice_doc.id(), &dev2_bytes, &dev2_pk, "Tablet", 1).unwrap(),
    );
    relay
        .esegui(ComandoRelay::AutorizzaDispositivo {
            sessione: alice_s.clone(),
            richiesta: richiesta("mt-auth-dev2"),
            certificato: CertificatoDispositivo {
                device_id: dev2.clone(),
                label: "Tablet".to_owned(),
                device_public_key: dev2_pk.clone(),
                epoch: 1,
                autorizzazione: FirmaAutorizzazione::diretta(cert_sig.to_bytes().to_vec()).unwrap(),
            },
            key_bundle: Some("mt-pairing-bundle".to_owned()),
        })
        .await
        .unwrap();
    let _ = alice_rx.eventi.recv().await.unwrap();

    // Disconnect Bob so Alice's concurrent bursts write into SQLite offline_queue via block_in_place
    relay
        .esegui(ComandoRelay::Disconnetti { sessione: bob_s })
        .await
        .unwrap();
    let _ = alice_rx.eventi.recv().await.unwrap();

    // When: concurrent tasks flood offline message routing, device registration, WAL reads, and async ticks
    let total_messages = 30_usize;
    let mut join_handles = Vec::new();

    for worker in 0..3_usize {
        let relay = relay.clone();
        let alice_s = alice_s.clone();
        let bob_tid = bob_tid.clone();
        join_handles.push(tokio::spawn(async move {
            for i in 0..10_usize {
                let idx = worker * 10 + i;
                relay
                    .esegui(ComandoRelay::Instrada {
                        sessione: alice_s.clone(),
                        richiesta: richiesta(&format!("mt-msg-{idx}")),
                        destinatario: bob_tid.clone(),
                        destinatario_device_id: None,
                        tipo: TipoPayload::Messaggio,
                        corpo: CorpoCifrato::new(format!("cipher-{idx}")).unwrap(),
                    })
                    .await
                    .unwrap();
            }
        }));
    }

    // Concurrent linked device login (exercises block_in_place on registra_dispositivo)
    let dev2_handle = {
        let relay = relay.clone();
        let alice_tid = alice_tid.clone();
        let features = offline_features.clone();
        tokio::spawn(async move {
            let dev2_s = sessione("mt-alice-dev2");
            let (dev2_dest, _dev2_rx) = nuovo_canale_sessione(dev2_s.clone(), 64);
            relay
                .registra_dispositivo_collegato(RegistrazioneDispositivo {
                    tacitus_id: alice_tid,
                    device_id: dev2,
                    device_public_key: dev2_pk,
                    blocchi: vec![],
                    features,
                    sessione: dev2_s,
                    destinatario: dev2_dest,
                })
                .await
                .unwrap()
        })
    };

    // Concurrent WAL reader + responsive async ticker verifying zero runtime starvation
    let reader_handle = {
        let store = store.clone();
        let alice_tid = alice_tid.clone();
        tokio::spawn(async move {
            let mut reads = 0_usize;
            for _ in 0..40 {
                let meta = store.leggi_meta_identita(&alice_tid).unwrap();
                assert!(meta.is_some());
                let _ = store.conta_coda_offline().unwrap();
                reads += 1;
                tokio::task::yield_now().await;
            }
            reads
        })
    };

    tokio::time::timeout(Duration::from_secs(10), async {
        for handle in join_handles {
            handle.await.unwrap();
        }
        let dev2_init = dev2_handle.await.unwrap();
        let bundle = dev2_init
            .iter()
            .find_map(|item| match &item.evento {
                EventoSessione::AutenticazioneCompletata { key_bundle, .. } => key_bundle.clone(),
                _ => None,
            })
            .expect("dev2 must receive one-time pairing key_bundle");
        assert_eq!(bundle, "mt-pairing-bundle");
        assert_eq!(reader_handle.await.unwrap(), 40);
    })
    .await
    .expect("concurrent multi-thread actor workload must not stall or deadlock");

    assert_eq!(store.conta_coda_offline().unwrap(), total_messages);
    assert_eq!(store.cached_offline_queue_depth(), total_messages);

    // When 2: Bob reconnects via `CoordinatoreRelay::registra` (separa_iniziali = false),
    //         triggering block_in_place on both `registra` AND direct `conferma_consegne_coda`
    let bob_s2 = sessione("mt-bob-2");
    let (bob_dest2, mut bob_rx2) = nuovo_canale_sessione(bob_s2.clone(), 256);
    relay
        .registra(RegistrazioneSessione {
            identita: bob,
            sessione: bob_s2,
            blocchi: vec![],
            features: offline_features,
            destinatario: bob_dest2,
        })
        .await
        .unwrap();

    // Then: all 30 queued messages are delivered to Bob and confirmed deleted from SQLite
    let mut delivered_messages = 0_usize;
    let mut saw_drained = false;
    while let Ok(evento) = bob_rx2.eventi.try_recv() {
        match evento {
            EventoSessione::PayloadRicevuto {
                tipo: TipoPayload::Messaggio,
                ..
            } => delivered_messages += 1,
            EventoSessione::CodaOfflineDrenata => saw_drained = true,
            _ => {}
        }
    }
    assert_eq!(delivered_messages, total_messages);
    assert!(saw_drained);
    assert_eq!(store.conta_coda_offline().unwrap(), 0);
    assert_eq!(store.cached_offline_queue_depth(), 0);

    relay.arresta().await.unwrap();
    actor.await.unwrap();
}
