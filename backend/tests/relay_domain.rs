use tacitus_backend::{
    application::relay::{ComandoRelay, ErroreRelay, EventoRelay, EventoSessione, Relay},
    domain::{
        identita::{IdentitaAutenticata, TacitusId},
        relay::{CorpoCifrato, RichiestaId, TipoPayload},
        relazioni::Blocco,
        sessioni::SessionId,
    },
};

fn identita(byte: u8, nickname: &str) -> IdentitaAutenticata {
    IdentitaAutenticata::new(
        TacitusId::from_bytes([byte; 16]),
        nickname.to_owned(),
        vec![byte; 65],
    )
    .unwrap()
}

fn sessione(value: &str) -> SessionId {
    SessionId::new(value).unwrap()
}

fn richiesta(value: &str) -> RichiestaId {
    RichiestaId::new(value).unwrap()
}

fn registra(
    relay: &mut Relay,
    identita: IdentitaAutenticata,
    sessione: SessionId,
    blocchi: Vec<Blocco>,
) {
    relay.registra(identita, sessione, blocchi, vec![]).unwrap();
}

#[test]
fn il_consenso_reciproco_crea_una_relazione_e_permette_il_relay() {
    // Given
    let mut relay = Relay::default();
    let alice = identita(1, "Alice");
    let bob = identita(2, "Bob");
    let alice_id = alice.tacitus_id().clone();
    let bob_id = bob.tacitus_id().clone();
    let alice_sessione = sessione("alice-session");
    let bob_sessione = sessione("bob-session");
    registra(&mut relay, alice, alice_sessione.clone(), vec![]);
    registra(&mut relay, bob, bob_sessione.clone(), vec![]);
    relay
        .esegui(ComandoRelay::CreaIntento {
            sessione: alice_sessione.clone(),
            richiesta: richiesta("contact-a"),
            destinatario: bob_id.clone(),
        })
        .unwrap();

    // When
    let associazione = relay
        .esegui(ComandoRelay::CreaIntento {
            sessione: bob_sessione.clone(),
            richiesta: richiesta("contact-b"),
            destinatario: alice_id.clone(),
        })
        .unwrap();
    let invio = relay
        .esegui(ComandoRelay::Instrada {
            sessione: alice_sessione.clone(),
            richiesta: richiesta("message-1"),
            destinatario: bob_id.clone(),
            destinatario_device_id: None,
            tipo: TipoPayload::Messaggio,
            corpo: CorpoCifrato::new("opaque-ciphertext").unwrap(),
        })
        .unwrap();

    // Then
    assert_eq!(
        associazione
            .iter()
            .filter(|evento| matches!(
                evento,
                EventoRelay::Consegna {
                    evento: EventoSessione::RelazioneStabilita { .. },
                    ..
                }
            ))
            .count(),
        2
    );
    assert!(matches!(
        invio.as_slice(),
        [EventoRelay::Instradamento {
            mittente,
            destinatario,
            ..
        }] if mittente == &alice_sessione && destinatario == &bob_sessione
    ));
}

#[test]
fn la_scadenza_della_sessione_conserva_solo_intento_dell_identita_online() {
    // Given
    let mut relay = Relay::default();
    let alice = identita(1, "Alice");
    let bob = identita(2, "Bob");
    let alice_id = alice.tacitus_id().clone();
    let bob_id = bob.tacitus_id().clone();
    let alice_sessione = sessione("alice-session");
    let bob_sessione = sessione("bob-session");
    registra(&mut relay, alice, alice_sessione.clone(), vec![]);
    registra(&mut relay, bob, bob_sessione.clone(), vec![]);
    relay
        .esegui(ComandoRelay::CreaIntento {
            sessione: alice_sessione.clone(),
            richiesta: richiesta("contact-a"),
            destinatario: bob_id.clone(),
        })
        .unwrap();
    relay
        .esegui(ComandoRelay::CreaIntento {
            sessione: bob_sessione.clone(),
            richiesta: richiesta("contact-b"),
            destinatario: alice_id,
        })
        .unwrap();

    // When
    relay
        .esegui(ComandoRelay::Disconnetti {
            sessione: bob_sessione.clone(),
        })
        .unwrap();
    relay
        .esegui(ComandoRelay::ScadenzaSessione {
            identita: bob_id.clone(),
            sessione: bob_sessione,
        })
        .unwrap();

    // Then
    assert!(relay.ha_intento(&alice_sessione, &bob_id));
    assert!(!relay.identita_presente(&bob_id));
}

#[test]
fn il_contatto_online_riceve_le_nuove_capacita_allegati_senza_doppia_presenza() {
    // Given
    let mut relay = Relay::default();
    let alice = identita(1, "Alice");
    let bob = identita(2, "Bob");
    let alice_id = alice.tacitus_id().clone();
    let bob_id = bob.tacitus_id().clone();
    let alice_sessione = sessione("alice");
    let bob_sessione = sessione("bob");
    let attuali = vec![
        "offline_delivery".to_owned(),
        "async_attachments".to_owned(),
    ];
    relay
        .registra(alice, alice_sessione.clone(), vec![], attuali.clone())
        .unwrap();
    relay
        .registra(
            bob.clone(),
            bob_sessione.clone(),
            vec![],
            vec!["offline_delivery".to_owned()],
        )
        .unwrap();
    for (mittente, destinatario) in [
        (alice_sessione.clone(), bob_id.clone()),
        (bob_sessione.clone(), alice_id),
    ] {
        relay
            .esegui(ComandoRelay::CreaIntento {
                sessione: mittente,
                richiesta: richiesta("contact"),
                destinatario,
            })
            .unwrap();
    }
    relay
        .esegui(ComandoRelay::Disconnetti {
            sessione: bob_sessione.clone(),
        })
        .unwrap();
    relay
        .esegui(ComandoRelay::ScadenzaSessione {
            identita: bob_id.clone(),
            sessione: bob_sessione,
        })
        .unwrap();

    // When
    let aggiornamento = relay
        .registra(
            bob.clone(),
            sessione("bob-aggiornato"),
            vec![],
            attuali.clone(),
        )
        .unwrap();
    let rientro = relay
        .registra(bob, sessione("bob-ritorno"), vec![], attuali.clone())
        .unwrap();

    // Then
    let per_alice = |eventi: Vec<EventoRelay>| {
        eventi
            .into_iter()
            .filter_map(|evento| match evento {
                EventoRelay::Consegna { sessione, evento } if sessione == alice_sessione => {
                    Some(evento)
                }
                _ => None,
            })
            .collect::<Vec<_>>()
    };
    assert!(matches!(
        per_alice(aggiornamento).as_slice(),
        [EventoSessione::RelazioneStabilita { tacitus_id, peer_features, presenza, devices, .. }]
            if tacitus_id == &bob_id && *peer_features == attuali && presenza.online() && devices.len() == 1
    ));
    assert!(matches!(
        per_alice(rientro).as_slice(),
        [EventoSessione::PresenzaCambiata { tacitus_id, presenza, .. }]
            if tacitus_id == &bob_id && presenza.online()
    ));
}

#[test]
fn un_blocco_elimina_la_relazione_e_nasconde_il_motivo_al_bloccato() {
    // Given
    let mut relay = Relay::default();
    let alice = identita(1, "Alice");
    let bob = identita(2, "Bob");
    let alice_id = alice.tacitus_id().clone();
    let bob_id = bob.tacitus_id().clone();
    let alice_sessione = sessione("alice-session");
    let bob_sessione = sessione("bob-session");
    registra(&mut relay, alice, alice_sessione.clone(), vec![]);
    registra(&mut relay, bob, bob_sessione.clone(), vec![]);
    relay
        .esegui(ComandoRelay::CreaIntento {
            sessione: alice_sessione.clone(),
            richiesta: richiesta("contact-a"),
            destinatario: bob_id.clone(),
        })
        .unwrap();
    relay
        .esegui(ComandoRelay::CreaIntento {
            sessione: bob_sessione.clone(),
            richiesta: richiesta("contact-b"),
            destinatario: alice_id.clone(),
        })
        .unwrap();

    // When
    relay
        .esegui(ComandoRelay::Blocca {
            sessione: alice_sessione,
            richiesta: richiesta("block-bob"),
            destinatario: bob_id,
        })
        .unwrap();
    let nuovo_intento = relay.esegui(ComandoRelay::CreaIntento {
        sessione: bob_sessione,
        richiesta: richiesta("contact-again"),
        destinatario: alice_id,
    });

    // Then
    assert_eq!(nuovo_intento, Err(ErroreRelay::ContattoNonDisponibile));
}

#[test]
fn la_sincronizzazione_di_un_blocco_elimina_gli_intenti_pendenti() {
    // Given
    let mut relay = Relay::default();
    let alice = identita(1, "Alice");
    let bob = identita(2, "Bob");
    let alice_id = alice.tacitus_id().clone();
    let bob_id = bob.tacitus_id().clone();
    let alice_sessione = sessione("alice-session");
    let bob_sessione = sessione("bob-session");
    registra(&mut relay, bob, bob_sessione.clone(), vec![]);
    relay
        .esegui(ComandoRelay::CreaIntento {
            sessione: bob_sessione.clone(),
            richiesta: richiesta("contact-alice"),
            destinatario: alice_id.clone(),
        })
        .unwrap();

    // When
    registra(
        &mut relay,
        alice,
        alice_sessione,
        vec![Blocco::new(alice_id.clone(), bob_id)],
    );

    // Then
    assert!(!relay.ha_intento(&bob_sessione, &alice_id));
}

#[test]
fn un_identita_puo_avere_al_massimo_cinque_intenti_in_attesa() {
    // Given
    let mut relay = Relay::default();
    let session = sessione("alice-session");
    registra(&mut relay, identita(1, "alice"), session.clone(), vec![]);
    for byte in 2..=6 {
        relay
            .esegui(ComandoRelay::CreaIntento {
                sessione: session.clone(),
                richiesta: richiesta("add"),
                destinatario: TacitusId::from_bytes([byte; 16]),
            })
            .unwrap();
    }
    // When
    let sixth = relay.esegui(ComandoRelay::CreaIntento {
        sessione: session.clone(),
        richiesta: richiesta("sixth"),
        destinatario: TacitusId::from_bytes([7; 16]),
    });
    // Then
    assert_eq!(sixth, Err(ErroreRelay::TroppiIntenti));
    assert!(!relay.ha_intento(&session, &TacitusId::from_bytes([7; 16])));
}

#[test]
fn ripetere_un_intento_esistente_non_consuma_un_altro_posto() {
    // Given
    let mut relay = Relay::default();
    let session = sessione("alice-session");
    registra(&mut relay, identita(1, "alice"), session.clone(), vec![]);
    for byte in 2..=6 {
        relay
            .esegui(ComandoRelay::CreaIntento {
                sessione: session.clone(),
                richiesta: richiesta("add"),
                destinatario: TacitusId::from_bytes([byte; 16]),
            })
            .unwrap();
    }
    // When
    let repeated = relay.esegui(ComandoRelay::CreaIntento {
        sessione: session,
        richiesta: richiesta("repeat"),
        destinatario: TacitusId::from_bytes([2; 16]),
    });
    // Then
    assert!(repeated.is_ok());
}

#[test]
fn il_registry_e_finito_e_riserva_la_riconnessione_alle_identita_note() {
    // Given
    let mut relay = Relay::default();
    for n in 0..1024_u128 {
        let user = IdentitaAutenticata::new(
            TacitusId::from_bytes(n.to_be_bytes()),
            "alice".into(),
            vec![1; 65],
        )
        .unwrap();
        registra(&mut relay, user, sessione(&format!("session-{n}")), vec![]);
    }
    // When
    let extra = IdentitaAutenticata::new(
        TacitusId::from_bytes(1024_u128.to_be_bytes()),
        "alice".into(),
        vec![1; 65],
    )
    .unwrap();
    let rejected = relay.registra(extra, sessione("extra"), vec![], vec![]);
    let known = IdentitaAutenticata::new(
        TacitusId::from_bytes(0_u128.to_be_bytes()),
        "alice".into(),
        vec![1; 65],
    )
    .unwrap();
    let reconnect = relay.registra(known, sessione("reconnect"), vec![], vec![]);
    // Then
    assert!(rejected.is_err());
    assert!(reconnect.is_ok());
    relay
        .esegui(ComandoRelay::Disconnetti {
            sessione: sessione("reconnect"),
        })
        .unwrap();
    relay
        .esegui(ComandoRelay::ScadenzaSessione {
            identita: TacitusId::from_bytes([0; 16]),
            sessione: sessione("reconnect"),
        })
        .unwrap();
    let new = IdentitaAutenticata::new(
        TacitusId::from_bytes(1024_u128.to_be_bytes()),
        "alice".into(),
        vec![1; 65],
    )
    .unwrap();
    assert!(relay.registra(new, sessione("new"), vec![], vec![]).is_ok());
}

#[test]
fn la_scadenza_non_crea_un_sesto_intento_automatico() {
    // Given
    let mut relay = Relay::default();
    registra(&mut relay, identita(1, "alice"), sessione("alice"), vec![]);
    for byte in 2..=7 {
        let peer = format!("peer-{byte}");
        registra(&mut relay, identita(byte, &peer), sessione(&peer), vec![]);
        relay
            .esegui(ComandoRelay::CreaIntento {
                sessione: sessione("alice"),
                richiesta: richiesta("add"),
                destinatario: TacitusId::from_bytes([byte; 16]),
            })
            .unwrap();
        relay
            .esegui(ComandoRelay::CreaIntento {
                sessione: sessione(&peer),
                richiesta: richiesta("accept"),
                destinatario: TacitusId::from_bytes([1; 16]),
            })
            .unwrap();
    }
    // When
    for byte in 2..=7 {
        let peer = sessione(&format!("peer-{byte}"));
        relay
            .esegui(ComandoRelay::Disconnetti {
                sessione: peer.clone(),
            })
            .unwrap();
        relay
            .esegui(ComandoRelay::ScadenzaSessione {
                sessione: peer,
                identita: TacitusId::from_bytes([byte; 16]),
            })
            .unwrap();
    }
    // Then
    let pending = (2..=7)
        .filter(|byte| relay.ha_intento(&sessione("alice"), &TacitusId::from_bytes([*byte; 16])))
        .count();
    assert_eq!(pending, 5);
}

#[test]
fn anche_i_blocchi_aggiunti_dopo_autenticazione_hanno_un_limite_finito() {
    // Given
    let mut relay = Relay::default();
    registra(&mut relay, identita(1, "alice"), sessione("alice"), vec![]);
    for n in 0..1024_u128 {
        relay
            .esegui(ComandoRelay::Blocca {
                sessione: sessione("alice"),
                richiesta: richiesta("block"),
                destinatario: TacitusId::from_bytes(n.to_be_bytes()),
            })
            .unwrap();
    }
    // When
    let result = relay.esegui(ComandoRelay::Blocca {
        sessione: sessione("alice"),
        richiesta: richiesta("overflow"),
        destinatario: TacitusId::from_bytes(1024_u128.to_be_bytes()),
    });
    // Then
    assert!(result.is_err());
}

#[test]
fn cinque_intenti_non_impediscono_un_match_immediato() {
    // Given
    let mut relay = Relay::default();
    registra(&mut relay, identita(1, "alice"), sessione("alice"), vec![]);
    registra(&mut relay, identita(2, "bob"), sessione("bob"), vec![]);
    for n in 3..=7 {
        relay
            .esegui(ComandoRelay::CreaIntento {
                sessione: sessione("alice"),
                richiesta: richiesta("add"),
                destinatario: TacitusId::from_bytes([n; 16]),
            })
            .unwrap();
    }
    relay
        .esegui(ComandoRelay::CreaIntento {
            sessione: sessione("bob"),
            richiesta: richiesta("add"),
            destinatario: TacitusId::from_bytes([1; 16]),
        })
        .unwrap();
    // When
    let result = relay.esegui(ComandoRelay::CreaIntento {
        sessione: sessione("alice"),
        richiesta: richiesta("match"),
        destinatario: TacitusId::from_bytes([2; 16]),
    });
    // Then
    assert!(result.is_ok());
    assert!(!relay.ha_intento(&sessione("alice"), &TacitusId::from_bytes([2; 16])));
}

fn identita_reale(
    seed: u8,
    nickname: &str,
) -> (IdentitaAutenticata, tacitus_protocol::HybridSigningKey) {
    let key =
        tacitus_protocol::HybridSigningKey::from_parts([seed; 32], [seed.wrapping_add(100); 32])
            .unwrap();
    let pk = key.public_key().unwrap();
    let doc = tacitus_protocol::IdentityDocument::new(nickname, pk.clone()).unwrap();
    let id = TacitusId::from_bytes(*doc.id());
    (
        IdentitaAutenticata::new(id, doc.nickname().to_owned(), pk).unwrap(),
        key,
    )
}

fn ricevuta_firmata(
    beneficiario: &TacitusId,
    firmatario: &IdentitaAutenticata,
    chiave: &tacitus_protocol::HybridSigningKey,
) -> tacitus_backend::domain::relazioni::RicevutaRiconnessione {
    use tacitus_protocol::{parse_tacitus_id, reconnect_receipt_payload};

    let beneficiary_bytes = parse_tacitus_id(beneficiario.as_str()).unwrap();
    let signer_bytes = parse_tacitus_id(firmatario.tacitus_id().as_str()).unwrap();
    let payload = reconnect_receipt_payload(&beneficiary_bytes, &signer_bytes).unwrap();
    let sig = chiave.sign(&payload).unwrap();
    tacitus_backend::domain::relazioni::RicevutaRiconnessione::new(
        firmatario.tacitus_id().clone(),
        firmatario.nickname(),
        firmatario.documento_pubblico().to_vec(),
        sig,
    )
    .unwrap()
}

#[test]
fn ricevuta_riconnessione_matcha_across_sets_e_propaga_peer_features() {
    // Given
    let mut relay = Relay::default();
    let (alice, alice_key) = identita_reale(10, "alice");
    let (bob, bob_key) = identita_reale(11, "bob");
    let (carol, carol_key) = identita_reale(12, "carol");
    let alice_id = alice.tacitus_id().clone();
    let bob_id = bob.tacitus_id().clone();
    let carol_id = carol.tacitus_id().clone();
    let alice_s = sessione("alice-s");
    let bob_s = sessione("bob-s");
    let carol_s = sessione("carol-s");
    relay
        .registra(
            alice.clone(),
            alice_s.clone(),
            vec![],
            vec!["reconnect_receipt".into(), "groups".into()],
        )
        .unwrap();
    relay
        .registra(bob.clone(), bob_s.clone(), vec![], vec![])
        .unwrap();
    relay
        .registra(
            carol.clone(),
            carol_s.clone(),
            vec![],
            vec!["reconnect_receipt".into()],
        )
        .unwrap();
    relay
        .esegui(ComandoRelay::CreaIntento {
            sessione: bob_s.clone(),
            richiesta: richiesta("bob-manual"),
            destinatario: alice_id.clone(),
        })
        .unwrap();
    let receipt_carol_for_alice = ricevuta_firmata(&alice_id, &carol, &carol_key);
    let receipt_bob_for_alice = ricevuta_firmata(&alice_id, &bob, &bob_key);

    // When: Alice syncs Carol (queued) and Bob (matches Bob's manual intent)
    let sync_alice = relay
        .esegui(ComandoRelay::SincronizzaRiconnessioni {
            sessione: alice_s.clone(),
            richiesta: richiesta("sync-alice"),
            contatti: vec![receipt_carol_for_alice, receipt_bob_for_alice],
        })
        .unwrap();
    // And Carol uses manual CreaIntento toward Alice (matches Alice's reconnect intent)
    let match_carol = relay
        .esegui(ComandoRelay::CreaIntento {
            sessione: carol_s.clone(),
            richiesta: richiesta("carol-manual"),
            destinatario: alice_id.clone(),
        })
        .unwrap();

    // Then
    assert!(sync_alice.iter().any(|e| matches!(
        e,
        EventoRelay::Consegna {
            sessione,
            evento: EventoSessione::IntentoConfermato { richiesta: None, tacitus_id }
        } if sessione == &alice_s && tacitus_id == &carol_id
    )));
    assert!(sync_alice.iter().any(|e| matches!(
        e,
        EventoRelay::Consegna {
            sessione,
            evento: EventoSessione::RelazioneStabilita { tacitus_id, peer_features, .. }
        } if sessione == &alice_s && tacitus_id == &bob_id && peer_features.is_empty()
    )));
    assert!(sync_alice.iter().any(|e| matches!(
        e,
        EventoRelay::Consegna {
            sessione,
            evento: EventoSessione::RelazioneStabilita { tacitus_id, peer_features, .. }
        } if sessione == &bob_s && tacitus_id == &alice_id && peer_features == &vec!["reconnect_receipt".to_owned(), "groups".to_owned()]
    )));
    assert!(sync_alice.iter().any(|e| matches!(
        e,
        EventoRelay::Consegna {
            sessione,
            evento: EventoSessione::RiconnessioneSincronizzata { richiesta: req }
        } if sessione == &alice_s && req == &richiesta("sync-alice")
    )));
    assert!(match_carol.iter().any(|e| matches!(
        e,
        EventoRelay::Consegna {
            sessione,
            evento: EventoSessione::RelazioneStabilita { tacitus_id, peer_features, .. }
        } if sessione == &carol_s && tacitus_id == &alice_id && peer_features == &vec!["reconnect_receipt".to_owned(), "groups".to_owned()]
    )));
    assert!(!relay.ha_intento_riconnessione(&alice_s, &carol_id));
    assert!(!relay.ha_intento(&carol_s, &alice_id));
    drop(alice_key);
}

#[test]
fn budget_riconnessioni_64_e_separato_da_5_intenti_manuali() {
    // Given
    let mut relay = Relay::default();
    let (alice, _) = identita_reale(20, "alice");
    let alice_id = alice.tacitus_id().clone();
    let alice_s = sessione("alice-s");
    relay
        .registra(alice, alice_s.clone(), vec![], vec![])
        .unwrap();
    let mut receipts = Vec::new();
    for i in 1_u8..=64 {
        let (peer, peer_key) = identita_reale(30 + i, &format!("peer_{i}"));
        receipts.push(ricevuta_firmata(&alice_id, &peer, &peer_key));
    }

    // When
    relay
        .esegui(ComandoRelay::SincronizzaRiconnessioni {
            sessione: alice_s.clone(),
            richiesta: richiesta("sync-64"),
            contatti: receipts,
        })
        .unwrap();
    for i in 1_u8..=5 {
        relay
            .esegui(ComandoRelay::CreaIntento {
                sessione: alice_s.clone(),
                richiesta: richiesta("manual"),
                destinatario: TacitusId::from_bytes([150 + i; 16]),
            })
            .unwrap();
    }
    let sixth_manual = relay.esegui(ComandoRelay::CreaIntento {
        sessione: alice_s.clone(),
        richiesta: richiesta("manual-6"),
        destinatario: TacitusId::from_bytes([200; 16]),
    });
    let (peer_65, peer_65_key) = identita_reale(201, "peer_65");
    let overflow_reconnect = relay.esegui(ComandoRelay::SincronizzaRiconnessioni {
        sessione: alice_s.clone(),
        richiesta: richiesta("sync-65"),
        contatti: vec![ricevuta_firmata(&alice_id, &peer_65, &peer_65_key)],
    });

    // Then
    assert_eq!(
        tacitus_backend::domain::relazioni::MASSIMO_INTENTI_RICONNESSIONE,
        64
    );
    assert_eq!(sixth_manual, Err(ErroreRelay::TroppiIntenti));
    assert_eq!(overflow_reconnect, Err(ErroreRelay::TroppiIntenti));
}

#[test]
fn sincronizza_riconnessioni_salta_silenziosamente_firma_invalida_self_blocco_e_relazione_attiva() {
    // Given
    let mut relay = Relay::default();
    let (alice, alice_key) = identita_reale(40, "alice");
    let (bob_wrong_beneficiary, bob_key) = identita_reale(41, "bob");
    let (carol_blocked, carol_key) = identita_reale(42, "carol");
    let (dave_active, dave_key) = identita_reale(43, "dave");
    let (eve_valid, eve_key) = identita_reale(44, "eve");
    let alice_id = alice.tacitus_id().clone();
    let carol_id = carol_blocked.tacitus_id().clone();
    let dave_id = dave_active.tacitus_id().clone();
    let eve_id = eve_valid.tacitus_id().clone();
    let alice_s = sessione("alice-s");
    let carol_s = sessione("carol-s");
    let dave_s = sessione("dave-s");
    relay
        .registra(alice.clone(), alice_s.clone(), vec![], vec![])
        .unwrap();
    relay
        .registra(
            carol_blocked.clone(),
            carol_s.clone(),
            vec![Blocco::new(carol_id.clone(), alice_id.clone())],
            vec![],
        )
        .unwrap();
    relay
        .registra(dave_active.clone(), dave_s.clone(), vec![], vec![])
        .unwrap();
    // Establish active relation with Dave
    relay
        .esegui(ComandoRelay::CreaIntento {
            sessione: alice_s.clone(),
            richiesta: richiesta("a-d"),
            destinatario: dave_id.clone(),
        })
        .unwrap();
    relay
        .esegui(ComandoRelay::CreaIntento {
            sessione: dave_s,
            richiesta: richiesta("d-a"),
            destinatario: alice_id.clone(),
        })
        .unwrap();

    // When
    let eventi = relay
        .esegui(ComandoRelay::SincronizzaRiconnessioni {
            sessione: alice_s.clone(),
            richiesta: richiesta("sync-skip"),
            contatti: vec![
                // Signed for Carol instead of Alice -> invalid signature for Alice
                ricevuta_firmata(&carol_id, &bob_wrong_beneficiary, &bob_key),
                // Self-id (even if signed for someone else, or self)
                ricevuta_firmata(&eve_id, &alice, &alice_key),
                // Blocked by Carol
                ricevuta_firmata(&alice_id, &carol_blocked, &carol_key),
                // Already active relationship with Dave
                ricevuta_firmata(&alice_id, &dave_active, &dave_key),
                // Valid Eve
                ricevuta_firmata(&alice_id, &eve_valid, &eve_key),
            ],
        })
        .unwrap();

    // Then
    assert_eq!(eventi.len(), 2);
    assert!(relay.ha_intento_riconnessione(&alice_s, &eve_id));
    assert!(!relay.ha_intento_riconnessione(&alice_s, bob_wrong_beneficiary.tacitus_id()));
    assert!(!relay.ha_intento_riconnessione(&alice_s, &carol_id));
    assert!(!relay.ha_intento_riconnessione(&alice_s, &dave_id));
    assert!(!relay.ha_intento_riconnessione(&alice_s, &alice_id));
}

#[test]
fn intenti_riconnessione_vengono_puliti_in_tutti_i_percorsi_di_ciclo_vita() {
    // Given
    let mut relay = Relay::default();
    let (alice, alice_key) = identita_reale(50, "alice");
    let (bob, bob_key) = identita_reale(51, "bob");
    let (carol, carol_key) = identita_reale(52, "carol");
    let (dave, dave_key) = identita_reale(53, "dave");
    let (eve, eve_key) = identita_reale(54, "eve");
    let (frank, frank_key) = identita_reale(55, "frank");
    let alice_id = alice.tacitus_id().clone();
    let bob_id = bob.tacitus_id().clone();
    let carol_id = carol.tacitus_id().clone();
    let dave_id = dave.tacitus_id().clone();
    let eve_id = eve.tacitus_id().clone();
    let frank_id = frank.tacitus_id().clone();
    let alice_s = sessione("alice-s");
    let eve_s = sessione("eve-s");
    relay
        .registra(alice.clone(), alice_s.clone(), vec![], vec![])
        .unwrap();
    relay
        .esegui(ComandoRelay::SincronizzaRiconnessioni {
            sessione: alice_s.clone(),
            richiesta: richiesta("sync"),
            contatti: vec![
                ricevuta_firmata(&alice_id, &bob, &bob_key),
                ricevuta_firmata(&alice_id, &carol, &carol_key),
                ricevuta_firmata(&alice_id, &dave, &dave_key),
                ricevuta_firmata(&alice_id, &eve, &eve_key),
                ricevuta_firmata(&alice_id, &frank, &frank_key),
                // Duplicate valid entry in the same batch should deduplicate cleanly
                ricevuta_firmata(&alice_id, &frank, &frank_key),
            ],
        })
        .unwrap();

    // When 1: cancel Bob, block Carol, Eve logs in blocking Alice (sincronizza_blocchi)
    relay
        .esegui(ComandoRelay::AnnullaIntento {
            sessione: alice_s.clone(),
            richiesta: richiesta("cancel-bob"),
            destinatario: bob_id.clone(),
        })
        .unwrap();
    relay
        .esegui(ComandoRelay::Blocca {
            sessione: alice_s.clone(),
            richiesta: richiesta("block-carol"),
            destinatario: carol_id.clone(),
        })
        .unwrap();
    relay
        .registra(
            eve.clone(),
            eve_s,
            vec![Blocco::new(eve_id.clone(), alice_id.clone())],
            vec![],
        )
        .unwrap();
    assert!(!relay.ha_intento_riconnessione(&alice_s, &bob_id));
    assert!(!relay.ha_intento_riconnessione(&alice_s, &carol_id));
    assert!(!relay.ha_intento_riconnessione(&alice_s, &eve_id));
    assert!(relay.ha_intento_riconnessione(&alice_s, &dave_id));

    // When 2: Frank matches via reconnect sync and then Alice calls RimuoviRelazione
    let frank_s = sessione("frank-s");
    relay
        .registra(frank, frank_s.clone(), vec![], vec![])
        .unwrap();
    relay
        .esegui(ComandoRelay::SincronizzaRiconnessioni {
            sessione: frank_s,
            richiesta: richiesta("sync-frank"),
            contatti: vec![ricevuta_firmata(&frank_id, &alice, &alice_key)],
        })
        .unwrap();
    assert!(!relay.ha_intento_riconnessione(&alice_s, &frank_id));
    relay
        .esegui(ComandoRelay::RimuoviRelazione {
            sessione: alice_s.clone(),
            richiesta: richiesta("remove-frank"),
            destinatario: frank_id.clone(),
        })
        .unwrap();
    assert!(!relay.ha_intento_riconnessione(&alice_s, &frank_id));

    // When 3: Disconnetti and ScadenzaSessione clear outgoing reconnect intents
    relay
        .esegui(ComandoRelay::Disconnetti {
            sessione: alice_s.clone(),
        })
        .unwrap();
    relay
        .esegui(ComandoRelay::ScadenzaSessione {
            identita: alice_id,
            sessione: alice_s,
        })
        .unwrap();
    let alice_s2 = sessione("alice-s2");
    relay
        .registra(alice, alice_s2.clone(), vec![], vec![])
        .unwrap();

    // Then
    assert!(!relay.ha_intento_riconnessione(&alice_s2, &dave_id));
}

#[test]
fn sostituzione_sessione_attiva_pulisce_intenti_e_intenti_riconnessione() {
    // Given
    let mut relay = Relay::default();
    let (alice, alice_key) = identita_reale(60, "alice");
    let (carol, _) = identita_reale(61, "carol");
    let (stale_peer, stale_key) = identita_reale(62, "stale");
    let alice_id = alice.tacitus_id().clone();
    let carol_id = carol.tacitus_id().clone();
    let stale_id = stale_peer.tacitus_id().clone();
    let stale_manual_id = TacitusId::from_bytes([210; 16]);
    let alice_s1 = sessione("alice-s1");
    let carol_s = sessione("carol-s");
    relay
        .registra(alice.clone(), alice_s1.clone(), vec![], vec![])
        .unwrap();
    relay
        .registra(carol, carol_s.clone(), vec![], vec![])
        .unwrap();
    relay
        .esegui(ComandoRelay::CreaIntento {
            sessione: carol_s.clone(),
            richiesta: richiesta("carol-to-alice"),
            destinatario: alice_id.clone(),
        })
        .unwrap();

    let mut old_receipts = vec![ricevuta_firmata(&alice_id, &stale_peer, &stale_key)];
    for i in 1_u8..=63 {
        let (peer, peer_key) = identita_reale(62 + i, &format!("old_{i}"));
        old_receipts.push(ricevuta_firmata(&alice_id, &peer, &peer_key));
    }
    relay
        .esegui(ComandoRelay::SincronizzaRiconnessioni {
            sessione: alice_s1.clone(),
            richiesta: richiesta("sync-1"),
            contatti: old_receipts,
        })
        .unwrap();
    relay
        .esegui(ComandoRelay::CreaIntento {
            sessione: alice_s1.clone(),
            richiesta: richiesta("manual-stale"),
            destinatario: stale_manual_id.clone(),
        })
        .unwrap();
    for i in 1_u8..=4 {
        relay
            .esegui(ComandoRelay::CreaIntento {
                sessione: alice_s1.clone(),
                richiesta: richiesta("manual-old"),
                destinatario: TacitusId::from_bytes([210 + i; 16]),
            })
            .unwrap();
    }

    // When: Alice connects with a new active session replacing alice_s1 before Disconnetti runs
    let alice_s2 = sessione("alice-s2");
    let reg_events = relay
        .registra(alice.clone(), alice_s2.clone(), vec![], vec![])
        .unwrap();
    let old_disconnect = relay.esegui(ComandoRelay::Disconnetti {
        sessione: alice_s1.clone(),
    });

    // Then: replaced session's outgoing intents are cleared (both reconnect and manual), while Carol's incoming intent remains
    assert!(reg_events.iter().any(|e| matches!(
        e,
        EventoRelay::ChiudiSessione {
            sessione,
            motivo: tacitus_backend::application::relay::MotivoChiusura::SessioneSostituita
        } if sessione == &alice_s1
    )));
    assert_eq!(old_disconnect, Err(ErroreRelay::AutenticazioneFallita));
    assert!(!relay.ha_intento_riconnessione(&alice_s2, &stale_id));
    assert!(!relay.ha_intento(&alice_s2, &stale_manual_id));
    assert!(relay.ha_intento(&carol_s, &alice_id));

    // And: Alice's new session can sync a fresh 64-contact batch and create 5 fresh manual intents
    let mut new_receipts = Vec::new();
    for i in 1_u8..=64 {
        let (peer, peer_key) = identita_reale(130 + i, &format!("new_{i}"));
        new_receipts.push(ricevuta_firmata(&alice_id, &peer, &peer_key));
    }
    assert!(
        relay
            .esegui(ComandoRelay::SincronizzaRiconnessioni {
                sessione: alice_s2.clone(),
                richiesta: richiesta("sync-2"),
                contatti: new_receipts,
            })
            .is_ok()
    );
    for i in 1_u8..=5 {
        assert!(
            relay
                .esegui(ComandoRelay::CreaIntento {
                    sessione: alice_s2.clone(),
                    richiesta: richiesta("manual-new"),
                    destinatario: TacitusId::from_bytes([220 + i; 16]),
                })
                .is_ok()
        );
    }

    // And: stale_peer syncing later does NOT unexpectedly match Alice
    let stale_s = sessione("stale-s");
    relay
        .registra(stale_peer, stale_s.clone(), vec![], vec![])
        .unwrap();
    let stale_sync = relay
        .esegui(ComandoRelay::SincronizzaRiconnessioni {
            sessione: stale_s,
            richiesta: richiesta("stale-sync"),
            contatti: vec![ricevuta_firmata(&stale_id, &alice, &alice_key)],
        })
        .unwrap();
    assert!(!stale_sync.iter().any(|e| matches!(
        e,
        EventoRelay::Consegna {
            evento: EventoSessione::RelazioneStabilita { .. },
            ..
        }
    )));

    // And: Carol's incoming intent still matches when Alice manually adds Carol
    let carol_match = relay
        .esegui(ComandoRelay::CreaIntento {
            sessione: alice_s2,
            richiesta: richiesta("match-carol"),
            destinatario: carol_id,
        })
        .unwrap();
    assert!(carol_match.iter().any(|e| matches!(
        e,
        EventoRelay::Consegna {
            evento: EventoSessione::RelazioneStabilita { .. },
            ..
        }
    )));
}

#[test]
fn nickname_value_object_normalizza_rifiuta_input_non_validi_e_aggiorna_identita() {
    use tacitus_backend::domain::identita::{IdentitaNonValida, Nickname};

    // Given: invalid nickname candidates and a valid authenticated identity
    let mut alice = identita(101, "alice");

    // When / Then: empty, whitespace, too short, too long, and invalid chars are rejected
    assert_eq!(Nickname::parse(""), Err(IdentitaNonValida));
    assert_eq!(Nickname::parse("   "), Err(IdentitaNonValida));
    assert_eq!(Nickname::parse("ab"), Err(IdentitaNonValida));
    assert_eq!(Nickname::parse(&"a".repeat(25)), Err(IdentitaNonValida));
    assert_eq!(Nickname::parse("alice-bad"), Err(IdentitaNonValida));

    // When: parsing a valid nickname and applying it to IdentitaAutenticata
    let valido = Nickname::parse("  Alice_99 ").expect("nickname valido");
    assert_eq!(valido.as_str(), "alice_99");
    alice.imposta_nickname(valido);

    // Then: display nickname updates while immutable identity_nickname is preserved
    assert_eq!(alice.nickname(), "alice_99");
    assert_eq!(alice.identity_nickname(), "alice");
}

#[test]
fn passkey_identita_e_revoca_gruppo_incapsulano_gli_invarianti_con_getter() {
    use tacitus_backend::domain::{
        dispositivi::{DispositivoNonValido, PasskeyIdentita},
        gruppi::{GruppoNonValido, RevocaGruppo},
    };

    // Given: invalid and valid inputs for PasskeyIdentita and RevocaGruppo
    let valid_pk = {
        let mut bytes = vec![0x04_u8; 65];
        bytes[1] = 0xAA;
        bytes
    };
    let target = TacitusId::from_bytes([0x55; 16]);
    let mut valid_sig = vec![0xBB_u8; tacitus_protocol::HYBRID_SIGNATURE_LEN];
    valid_sig[0] = 0x05;

    // When / Then: constructors enforce domain invariants
    assert_eq!(
        PasskeyIdentita::new(String::new(), valid_pk.clone(), "tacitus.local".into()),
        Err(DispositivoNonValido)
    );
    assert_eq!(
        PasskeyIdentita::new("cred-1".into(), vec![0x02; 65], "tacitus.local".into()),
        Err(DispositivoNonValido)
    );
    assert_eq!(
        PasskeyIdentita::new("cred-1".into(), valid_pk.clone(), String::new()),
        Err(DispositivoNonValido)
    );
    assert_eq!(
        RevocaGruppo::new(target.clone(), 0, valid_sig.clone()),
        Err(GruppoNonValido)
    );
    assert_eq!(
        RevocaGruppo::new(
            target.clone(),
            1,
            vec![0xBB_u8; tacitus_protocol::HYBRID_SIGNATURE_LEN - 1]
        ),
        Err(GruppoNonValido)
    );

    let passkey = PasskeyIdentita::new("cred-1".into(), valid_pk.clone(), "tacitus.local".into())
        .expect("passkey valida");
    let revoca = RevocaGruppo::new(target.clone(), 3, valid_sig.clone()).expect("revoca valida");

    assert_eq!(passkey.credential_id(), "cred-1");
    assert_eq!(passkey.public_key(), valid_pk.as_slice());
    assert_eq!(passkey.rp_id(), "tacitus.local");
    assert_eq!(revoca.destinatario(), &target);
    assert_eq!(revoca.epoca(), 3);
    assert_eq!(revoca.firma(), valid_sig.as_slice());
}
