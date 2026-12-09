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
    use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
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
        RicevutaRiconnessione::parse(
            firmatario.tacitus_id().as_str(),
            firmatario.nickname(),
            &URL_SAFE_NO_PAD.encode(firmatario.documento_pubblico()),
            &URL_SAFE_NO_PAD.encode(sig.to_bytes()),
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
