use tacitus_protocol::{
    CONTACT_REQUEST_POW_BITS, HybridSigningKey, IdentityDocument, device_certificate_payload,
    generate_device_id, parse_device_id, solve_contact_request_pow,
};

use super::*;
use crate::{
    application::relay::ComandoRelay,
    domain::{
        dispositivi::{CertificatoDispositivo, FirmaAutorizzazione, PAIRING_KEY_BUNDLE_TTL_SECS},
        identita::Nickname,
        relay::RichiestaId,
        relazioni::FINESTRA_RATE_LIMIT_RICHIESTE_SECS,
    },
};

#[test]
fn pulizia_periodica_rimuove_pairing_key_bundles_e_cronologia_richieste_scadute() {
    // Given: an authenticated identity with a pending pairing key bundle and contact request rate-limit history
    let mut relay = Relay::default();
    let alice_sk = HybridSigningKey::from_parts([11_u8; 32], [111_u8; 32]).unwrap();
    let alice_pk = alice_sk.public_key().unwrap();
    let alice_doc = IdentityDocument::new("alice", alice_pk.clone()).unwrap();
    let alice_tid = TacitusId::from_bytes(*alice_doc.id());
    let alice_id =
        IdentitaAutenticata::new(alice_tid.clone(), "alice".to_owned(), alice_pk).unwrap();
    let dev1 = DeviceId::parse(&generate_device_id().unwrap()).unwrap();
    let session = SessionId::new("sess-alice").unwrap();
    relay
        .registra_con_dettagli_dispositivo(
            alice_id,
            session.clone(),
            dev1,
            Some("Desktop".to_owned()),
            Vec::new(),
            vec!["offline_delivery".to_owned()],
        )
        .0
        .unwrap();

    let dev2_str = generate_device_id().unwrap();
    let dev2 = DeviceId::parse(&dev2_str).unwrap();
    let dev2_bytes = parse_device_id(&dev2_str).unwrap();
    let dev2_sk = HybridSigningKey::from_parts([12_u8; 32], [112_u8; 32]).unwrap();
    let dev2_pk = dev2_sk.public_key().unwrap();
    let cert_sig = alice_sk
        .sign(
            &device_certificate_payload(alice_doc.id(), &dev2_bytes, &dev2_pk, "Phone", 1).unwrap(),
        )
        .unwrap();
    relay
        .esegui(ComandoRelay::AutorizzaDispositivo {
            sessione: session.clone(),
            richiesta: RichiestaId::new("req-auth-dev2").unwrap(),
            certificato: CertificatoDispositivo {
                device_id: dev2,
                label: "Phone".to_owned(),
                device_public_key: dev2_pk,
                epoch: 1,
                autorizzazione: FirmaAutorizzazione::diretta(cert_sig).unwrap(),
            },
            key_bundle: Some("opaque-key-bundle".to_owned()),
        })
        .unwrap();

    let bob_tid = TacitusId::from_bytes([22_u8; 16]);
    let pow_nonce = u64::from(
        solve_contact_request_pow(
            &alice_tid.to_bytes(),
            &bob_tid.to_bytes(),
            CONTACT_REQUEST_POW_BITS,
        )
        .unwrap(),
    );
    relay
        .esegui(ComandoRelay::InviaRichiestaContatto {
            sessione: session,
            richiesta: RichiestaId::new("req-contact").unwrap(),
            destinatario: bob_tid,
            pow_nonce,
        })
        .unwrap();
    assert_eq!(relay.pairing_key_bundles.len(), 1);
    assert_eq!(relay.cronologia_richieste_contatto.len(), 1);

    // When: periodic expiry sweep runs after both TTL windows have elapsed
    let futuro = relay.ora_unix_corrente()
        + PAIRING_KEY_BUNDLE_TTL_SECS.max(FINESTRA_RATE_LIMIT_RICHIESTE_SECS)
        + 10;
    relay.pulisci_scadenze_a(futuro);

    // Then: both expired pairing_key_bundles and empty cronologia_richieste_contatto entries are evicted
    assert!(relay.pairing_key_bundles.is_empty());
    assert!(relay.cronologia_richieste_contatto.is_empty());
}

#[test]
fn scadenze_ttl_deterministiche_con_orologio_fisso_senza_sleep() {
    use crate::application::ports::orologio::OrologioFisso;
    use crate::domain::relazioni::{BLOCK_TOMBSTONE_TTL_SECS, CONTACT_REQUEST_TTL_SECS};

    // Given: a Relay backed by CountingArchivio and a fixed deterministic clock pinned at t0
    let t0 = 1_700_000_000_i64;
    let orologio = Arc::new(OrologioFisso::new(t0));
    let shared_state = Arc::new(std::sync::Mutex::new(InMemoryArchivioState::default()));
    let archivio = Arc::new(CountingArchivio::new_shared(Arc::clone(&shared_state)));
    let (mut relay, _) = Relay::con_archivio_e_orologio(archivio, orologio.clone()).unwrap();

    let (alice_sk, alice_doc, alice_id) = make_identity(61, "alice");
    let (_bob_sk, _bob_doc, bob_id) = make_identity(62, "bob");
    let dev1 = DeviceId::parse(&generate_device_id().unwrap()).unwrap();
    let session = SessionId::new("sess-clock-alice").unwrap();
    relay
        .registra_con_dettagli_dispositivo(
            alice_id.clone(),
            session.clone(),
            dev1,
            Some("Desktop".to_owned()),
            Vec::new(),
            vec!["offline_delivery".to_owned()],
        )
        .0
        .unwrap();

    // Authorize dev2 with a pairing key bundle (TTL = 600s) at t0
    let dev2_str = generate_device_id().unwrap();
    let dev2 = DeviceId::parse(&dev2_str).unwrap();
    let dev2_bytes = parse_device_id(&dev2_str).unwrap();
    let dev2_sk = HybridSigningKey::from_parts([63_u8; 32], [163_u8; 32]).unwrap();
    let dev2_pk = dev2_sk.public_key().unwrap();
    let cert_sig = alice_sk
        .sign(
            &device_certificate_payload(alice_doc.id(), &dev2_bytes, &dev2_pk, "Phone", 1).unwrap(),
        )
        .unwrap();
    relay
        .esegui(ComandoRelay::AutorizzaDispositivo {
            sessione: session.clone(),
            richiesta: RichiestaId::new("req-auth-clock").unwrap(),
            certificato: CertificatoDispositivo {
                device_id: dev2.clone(),
                label: "Phone".to_owned(),
                device_public_key: dev2_pk,
                epoch: 1,
                autorizzazione: FirmaAutorizzazione::diretta(cert_sig).unwrap(),
            },
            key_bundle: Some("deterministic-bundle".to_owned()),
        })
        .unwrap();

    // Send a contact request (TTL = 7 days) at t0
    let pow_nonce = u64::from(
        solve_contact_request_pow(
            &alice_id.tacitus_id().to_bytes(),
            &bob_id.tacitus_id().to_bytes(),
            CONTACT_REQUEST_POW_BITS,
        )
        .unwrap(),
    );
    relay
        .esegui(ComandoRelay::InviaRichiestaContatto {
            sessione: session.clone(),
            richiesta: RichiestaId::new("req-cr-clock").unwrap(),
            destinatario: bob_id.tacitus_id().clone(),
            pow_nonce,
        })
        .unwrap();

    // Block and unblock Carol to create a block tombstone (TTL = 30 days) at t0
    let carol_tid = TacitusId::from_bytes([64_u8; 16]);
    relay
        .esegui(ComandoRelay::Blocca {
            sessione: session.clone(),
            richiesta: RichiestaId::new("req-blk-clock").unwrap(),
            destinatario: carol_tid.clone(),
        })
        .unwrap();
    relay
        .esegui(ComandoRelay::Sblocca {
            sessione: session,
            richiesta: RichiestaId::new("req-unblk-clock").unwrap(),
            destinatario: carol_tid,
        })
        .unwrap();

    assert_eq!(relay.pairing_key_bundles.len(), 1);
    assert_eq!(relay.richieste_contatto.len(), 1);
    assert_eq!(relay.block_tombstones.len(), 1);

    // When: advancing deterministic clock to t0 + PAIRING_KEY_BUNDLE_TTL_SECS - 1 (still valid)
    orologio.avanza(PAIRING_KEY_BUNDLE_TTL_SECS - 1);
    relay.pulisci_scadenze_in_memoria(relay.ora_unix_corrente());

    // Then: all three records remain alive right before the shortest TTL boundary
    assert_eq!(relay.pairing_key_bundles.len(), 1);
    assert_eq!(relay.richieste_contatto.len(), 1);
    assert_eq!(relay.block_tombstones.len(), 1);

    // When: advancing 1 more second past PAIRING_KEY_BUNDLE_TTL_SECS (without sleeping!)
    orologio.avanza(1);
    relay.pulisci_scadenze_in_memoria(relay.ora_unix_corrente());

    // Then: pairing key bundle expires while 7-day contact request & 30-day tombstone stay intact
    assert!(relay.pairing_key_bundles.is_empty());
    assert_eq!(relay.richieste_contatto.len(), 1);
    assert_eq!(relay.block_tombstones.len(), 1);

    // When: advancing past CONTACT_REQUEST_TTL_SECS (7 days)
    orologio.imposta(t0 + CONTACT_REQUEST_TTL_SECS);
    relay.pulisci_scadenze_in_memoria(relay.ora_unix_corrente());

    // Then: contact request and rate-limit history expire while 30-day block tombstone survives
    assert!(relay.richieste_contatto.is_empty());
    assert!(relay.cronologia_richieste_contatto.is_empty());
    assert_eq!(relay.block_tombstones.len(), 1);

    // When: advancing past BLOCK_TOMBSTONE_TTL_SECS (30 days)
    orologio.imposta(t0 + BLOCK_TOMBSTONE_TTL_SECS);
    relay.pulisci_scadenze_in_memoria(relay.ora_unix_corrente());

    // Then: block tombstone is also cleanly purged
    assert!(relay.block_tombstones.is_empty());
}

fn verifica_invarianti_indici(relay: &Relay) {
    let mut attese_relazioni: HashMap<TacitusId, HashSet<TacitusId>> = HashMap::new();
    for rel in &relay.relazioni {
        let mut ids: Vec<&TacitusId> = relay
            .relazioni_per_identita
            .keys()
            .filter(|id| rel.contiene(id))
            .collect();
        ids.sort();
        assert_eq!(
            ids.len(),
            2,
            "every relationship must be indexed for both endpoints"
        );
        let a = ids[0].clone();
        let b = ids[1].clone();
        attese_relazioni
            .entry(a.clone())
            .or_default()
            .insert(b.clone());
        attese_relazioni.entry(b).or_default().insert(a);
    }
    assert_eq!(
        relay.relazioni_per_identita, attese_relazioni,
        "relazioni_per_identita diverged from relazioni"
    );
    assert!(
        relay
            .relazioni_per_identita
            .values()
            .all(|peers| !peers.is_empty()),
        "relazioni_per_identita must not keep empty sets"
    );

    let mut attesi_gruppi: HashMap<TacitusId, HashSet<GroupId>> = HashMap::new();
    for (gid, gruppo) in &relay.gruppi {
        attesi_gruppi
            .entry(gruppo.creatore_id.clone())
            .or_default()
            .insert(gid.clone());
        for id in gruppo.membri_verificati.keys() {
            attesi_gruppi
                .entry(id.clone())
                .or_default()
                .insert(gid.clone());
        }
        for id in gruppo.sessioni_online.keys() {
            attesi_gruppi
                .entry(id.clone())
                .or_default()
                .insert(gid.clone());
        }
        for id in gruppo.inviti_pendenti.keys() {
            attesi_gruppi
                .entry(id.clone())
                .or_default()
                .insert(gid.clone());
        }
    }
    assert_eq!(
        relay.gruppi_per_identita, attesi_gruppi,
        "gruppi_per_identita diverged from gruppi"
    );
    assert!(
        relay
            .gruppi_per_identita
            .values()
            .all(|groups| !groups.is_empty()),
        "gruppi_per_identita must not keep empty sets"
    );
    assert!(
        relay
            .blocchi_per_autore
            .values()
            .all(|targets| !targets.is_empty()),
        "blocchi_per_autore must not keep empty sets"
    );
}

#[derive(Default)]
struct InMemoryArchivioState {
    meta_identita: HashMap<TacitusId, MetaIdentita>,
    blocchi: HashSet<Blocco>,
    relazioni: HashMap<(TacitusId, TacitusId), bool>,
    gruppi: HashMap<GroupId, crate::application::ports::archivio_relay::GruppoPersistito>,
    scioglimenti: HashMap<
        (GroupId, TacitusId),
        crate::application::ports::archivio_relay::ScioglimentoGruppoPersistito,
    >,
    next_queue_id: i64,
}

#[derive(Default)]
struct CountingArchivio {
    state: Arc<std::sync::Mutex<InMemoryArchivioState>>,
    meta_reads: std::sync::atomic::AtomicUsize,
    single_enqueues: std::sync::atomic::AtomicUsize,
    batch_enqueues: std::sync::atomic::AtomicUsize,
    batch_recipients: std::sync::atomic::AtomicUsize,
}

impl CountingArchivio {
    fn new_shared(state: Arc<std::sync::Mutex<InMemoryArchivioState>>) -> Self {
        Self {
            state,
            meta_reads: std::sync::atomic::AtomicUsize::new(0),
            single_enqueues: std::sync::atomic::AtomicUsize::new(0),
            batch_enqueues: std::sync::atomic::AtomicUsize::new(0),
            batch_recipients: std::sync::atomic::AtomicUsize::new(0),
        }
    }
}

impl crate::application::ports::archivio_relay::ArchivioIdentita for CountingArchivio {
    fn salva_meta_identita_completa(
        &self,
        tacitus_id: &TacitusId,
        nickname: &str,
        identity_nickname: &str,
        public_key: &[u8],
        features: &[String],
        _ora: i64,
    ) -> Result<(), ErroreArchivio> {
        let mut state = self.state.lock().unwrap();
        state
            .meta_identita
            .entry(tacitus_id.clone())
            .and_modify(|existing| {
                if existing.nickname_updated_at == 0 {
                    existing.nickname = nickname.to_owned();
                }
                if existing.public_key.is_none() {
                    existing.public_key = Some(public_key.to_vec());
                }
                existing.features = features.to_vec();
            })
            .or_insert_with(|| MetaIdentita {
                tacitus_id: tacitus_id.clone(),
                nickname: nickname.to_owned(),
                identity_nickname: identity_nickname.to_owned(),
                nickname_updated_at: 0,
                public_key: Some(public_key.to_vec()),
                features: features.to_vec(),
            });
        Ok(())
    }

    fn aggiorna_nickname_identita(
        &self,
        tacitus_id: &TacitusId,
        nickname: &str,
        updated_at: u64,
        _ora: i64,
    ) -> Result<(), ErroreArchivio> {
        let mut state = self.state.lock().unwrap();
        if let Some(meta) = state.meta_identita.get_mut(tacitus_id) {
            meta.nickname = nickname.to_owned();
            meta.nickname_updated_at = updated_at;
        }
        Ok(())
    }

    fn leggi_meta_identita(
        &self,
        tacitus_id: &TacitusId,
    ) -> Result<Option<MetaIdentita>, ErroreArchivio> {
        self.meta_reads
            .fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        Ok(self
            .state
            .lock()
            .unwrap()
            .meta_identita
            .get(tacitus_id)
            .cloned())
    }
}

impl crate::application::ports::archivio_relay::ArchivioRelazioni for CountingArchivio {
    fn unisci_blocchi_attivi(
        &self,
        da: &TacitusId,
        blocchi: &[Blocco],
        _ora: i64,
    ) -> Result<(), ErroreArchivio> {
        let mut state = self.state.lock().unwrap();
        for b in blocchi {
            if &b.da == da {
                state.blocchi.insert(b.clone());
            }
        }
        Ok(())
    }

    fn aggiungi_blocco(&self, blocco: &Blocco) -> Result<(), ErroreArchivio> {
        self.state.lock().unwrap().blocchi.insert(blocco.clone());
        Ok(())
    }

    fn rimuovi_blocco_con_tombstone(
        &self,
        blocco: &Blocco,
        _ora: i64,
    ) -> Result<(), ErroreArchivio> {
        self.state.lock().unwrap().blocchi.remove(blocco);
        Ok(())
    }

    fn salva_relazione(
        &self,
        prima: &TacitusId,
        seconda: &TacitusId,
        offline_capable: bool,
        _ora: i64,
    ) -> Result<(), ErroreArchivio> {
        let pair = if prima <= seconda {
            (prima.clone(), seconda.clone())
        } else {
            (seconda.clone(), prima.clone())
        };
        self.state
            .lock()
            .unwrap()
            .relazioni
            .insert(pair, offline_capable);
        Ok(())
    }

    fn declassa_relazioni_offline(
        &self,
        identita: &TacitusId,
        _ora: i64,
    ) -> Result<(), ErroreArchivio> {
        let mut state = self.state.lock().unwrap();
        for ((a, b), cap) in &mut state.relazioni {
            if a == identita || b == identita {
                *cap = false;
            }
        }
        Ok(())
    }

    fn rimuovi_relazione(
        &self,
        prima: &TacitusId,
        seconda: &TacitusId,
    ) -> Result<(), ErroreArchivio> {
        let pair = if prima <= seconda {
            (prima.clone(), seconda.clone())
        } else {
            (seconda.clone(), prima.clone())
        };
        self.state.lock().unwrap().relazioni.remove(&pair);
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

impl crate::application::ports::archivio_relay::ArchivioDispositivi for CountingArchivio {
    fn salva_passkey(
        &self,
        _tacitus_id: &TacitusId,
        _passkey: &PasskeyIdentita,
        _ora: i64,
    ) -> Result<(), ErroreArchivio> {
        Ok(())
    }

    fn salva_dispositivo_collegato(
        &self,
        _tacitus_id: &TacitusId,
        _certificato: &CertificatoDispositivo,
        _ora: i64,
    ) -> Result<(), ErroreArchivio> {
        Ok(())
    }

    fn salva_dispositivo_con_pairing_bundle(
        &self,
        _tacitus_id: &TacitusId,
        _certificato: &CertificatoDispositivo,
        _pairing_key_bundle: Option<(&str, i64)>,
        _ora: i64,
    ) -> Result<(), ErroreArchivio> {
        Ok(())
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
        Option<crate::application::ports::archivio_relay::PairingPrekeyRecord>,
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

impl crate::application::ports::archivio_relay::ArchivioGruppi for CountingArchivio {
    fn salva_gruppo_completo(
        &self,
        group_id: &GroupId,
        nome: &NomeGruppo,
        creatore_id: &TacitusId,
        creatore_identity_nickname: Option<&str>,
        _ora: i64,
    ) -> Result<(), ErroreArchivio> {
        let mut state = self.state.lock().unwrap();
        state
            .gruppi
            .entry(group_id.clone())
            .and_modify(|gruppo| {
                gruppo.nome = nome.clone();
                if gruppo.creatore_identity_nickname.is_none() {
                    gruppo.creatore_identity_nickname =
                        creatore_identity_nickname.map(str::to_owned);
                }
            })
            .or_insert_with(
                || crate::application::ports::archivio_relay::GruppoPersistito {
                    group_id: group_id.clone(),
                    nome: nome.clone(),
                    creatore_id: creatore_id.clone(),
                    creatore_identity_nickname: creatore_identity_nickname.map(str::to_owned),
                    ruoli: Vec::new(),
                    membri: Vec::new(),
                    inviti: Vec::new(),
                    revoche: Vec::new(),
                },
            );
        Ok(())
    }

    fn salva_membro_gruppo(
        &self,
        group_id: &GroupId,
        membro: &crate::application::ports::archivio_relay::MembroGruppoPersistito,
        _ora: i64,
    ) -> Result<(), ErroreArchivio> {
        let mut state = self.state.lock().unwrap();
        if let Some(gruppo) = state.gruppi.get_mut(group_id) {
            gruppo.membri.retain(|m| m.tacitus_id != membro.tacitus_id);
            gruppo.membri.push(membro.clone());
        }
        Ok(())
    }

    fn rimuovi_membro_gruppo(
        &self,
        group_id: &GroupId,
        tacitus_id: &TacitusId,
    ) -> Result<Vec<TacitusId>, ErroreArchivio> {
        if let Some(gruppo) = self.state.lock().unwrap().gruppi.get_mut(group_id) {
            gruppo.membri.retain(|m| &m.tacitus_id != tacitus_id);
        }
        Ok(Vec::new())
    }

    fn salva_invito_gruppo(
        &self,
        invito: &crate::application::ports::archivio_relay::InvitoGruppoPersistito,
        _ora: i64,
    ) -> Result<(), ErroreArchivio> {
        if let Some(gruppo) = self.state.lock().unwrap().gruppi.get_mut(&invito.group_id) {
            gruppo
                .inviti
                .retain(|i| i.destinatario != invito.destinatario);
            gruppo.inviti.push(invito.clone());
        }
        Ok(())
    }

    fn rimuovi_invito_gruppo(
        &self,
        group_id: &GroupId,
        destinatario: &TacitusId,
    ) -> Result<(), ErroreArchivio> {
        if let Some(gruppo) = self.state.lock().unwrap().gruppi.get_mut(group_id) {
            gruppo.inviti.retain(|i| &i.destinatario != destinatario);
        }
        Ok(())
    }

    fn salva_revoca_gruppo(
        &self,
        group_id: &GroupId,
        revoca: &RevocaGruppo,
        _ora: i64,
    ) -> Result<(), ErroreArchivio> {
        if let Some(gruppo) = self.state.lock().unwrap().gruppi.get_mut(group_id) {
            gruppo
                .revoche
                .retain(|r| r.destinatario() != revoca.destinatario());
            gruppo.revoche.push(revoca.clone());
        }
        Ok(())
    }

    fn rimuovi_gruppo(&self, group_id: &GroupId) -> Result<(), ErroreArchivio> {
        self.state.lock().unwrap().gruppi.remove(group_id);
        Ok(())
    }

    fn salva_scioglimento_gruppo(
        &self,
        group_id: &GroupId,
        creatore_id: &TacitusId,
        firma: &[u8],
        _ora: i64,
    ) -> Result<(), ErroreArchivio> {
        self.state.lock().unwrap().scioglimenti.insert(
            (group_id.clone(), creatore_id.clone()),
            crate::application::ports::archivio_relay::ScioglimentoGruppoPersistito {
                group_id: group_id.clone(),
                creatore_id: creatore_id.clone(),
                firma: firma.to_vec(),
            },
        );
        Ok(())
    }

    fn rimuovi_scioglimento_gruppo(
        &self,
        group_id: &GroupId,
        creatore_id: &TacitusId,
    ) -> Result<(), ErroreArchivio> {
        self.state
            .lock()
            .unwrap()
            .scioglimenti
            .remove(&(group_id.clone(), creatore_id.clone()));
        Ok(())
    }
}

impl crate::application::ports::archivio_relay::CodaOffline for CountingArchivio {
    fn accoda_offline_dispositivo(
        &self,
        _destinatario: &TacitusId,
        _target_device_id: Option<&DeviceId>,
        _evento: &EventoSessione,
        _ora: i64,
    ) -> Result<EsitoAccodamentoOffline, ErroreArchivio> {
        self.single_enqueues
            .fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        let mut state = self.state.lock().unwrap();
        state.next_queue_id += 1;
        Ok(EsitoAccodamentoOffline::Accodato {
            id: state.next_queue_id,
            scaduti_rimossi: 0,
        })
    }

    fn accoda_eventi_offline_batch(
        &self,
        destinatari: &[(TacitusId, Option<DeviceId>)],
        _evento: &EventoSessione,
        _ora: i64,
    ) -> Result<Vec<EsitoAccodamentoOffline>, ErroreArchivio> {
        self.batch_enqueues
            .fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        self.batch_recipients
            .fetch_add(destinatari.len(), std::sync::atomic::Ordering::SeqCst);
        let mut state = self.state.lock().unwrap();
        let esiti = destinatari
            .iter()
            .map(|_| {
                state.next_queue_id += 1;
                EsitoAccodamentoOffline::Accodato {
                    id: state.next_queue_id,
                    scaduti_rimossi: 0,
                }
            })
            .collect();
        Ok(esiti)
    }

    fn drena_coda_offline_dispositivo(
        &self,
        _destinatario: &TacitusId,
        _device_id: Option<&DeviceId>,
        _ora: i64,
    ) -> Result<
        (
            Vec<crate::application::ports::archivio_relay::VoceCodaOffline>,
            usize,
        ),
        ErroreArchivio,
    > {
        Ok((Vec::new(), 0))
    }

    fn drena_coda_gruppo_dispositivo(
        &self,
        _destinatario: &TacitusId,
        _device_id: Option<&DeviceId>,
        _group_id: &GroupId,
        _ora: i64,
    ) -> Result<
        (
            Vec<crate::application::ports::archivio_relay::VoceCodaOffline>,
            usize,
        ),
        ErroreArchivio,
    > {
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

impl crate::application::ports::archivio_relay::ArchivioPush for CountingArchivio {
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
    ) -> Result<
        Vec<crate::application::ports::archivio_relay::PushSubscriptionRecord>,
        ErroreArchivio,
    > {
        Ok(Vec::new())
    }

    fn conta_iscrizioni_push(&self) -> Result<usize, ErroreArchivio> {
        Ok(0)
    }
}

impl ArchivioRelay for CountingArchivio {
    fn carica_stato(
        &self,
        _ora: i64,
    ) -> Result<
        (
            crate::application::ports::archivio_relay::StatoPersistitoRelay,
            usize,
        ),
        ErroreArchivio,
    > {
        let state = self.state.lock().unwrap();
        let stato = crate::application::ports::archivio_relay::StatoPersistitoRelay {
            meta_identita: state.meta_identita.values().cloned().collect(),
            blocchi: state.blocchi.iter().cloned().collect(),
            relazioni: state
                .relazioni
                .iter()
                .filter(|(_, offline_capable)| **offline_capable)
                .map(|((id_a, id_b), offline_capable)| {
                    crate::application::ports::archivio_relay::RelazionePersistita {
                        id_a: id_a.clone(),
                        id_b: id_b.clone(),
                        offline_capable: *offline_capable,
                    }
                })
                .collect(),
            gruppi: state.gruppi.values().cloned().collect(),
            scioglimenti: state.scioglimenti.values().cloned().collect(),
            ..Default::default()
        };
        Ok((stato, 0))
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
        dati: &crate::application::ports::archivio_relay::RegistrazioneIdentitaPersistenza<'_>,
    ) -> Result<(), ErroreArchivio> {
        use crate::application::ports::archivio_relay::{ArchivioIdentita, ArchivioRelazioni};

        self.salva_meta_identita_completa(
            dati.tacitus_id,
            dati.nickname,
            dati.identity_nickname,
            dati.public_key,
            dati.features,
            dati.ora,
        )?;
        self.unisci_blocchi_attivi(dati.tacitus_id, dati.blocchi_attivi, dati.ora)?;
        for altra in dati.relazioni_da_rimuovere {
            self.rimuovi_relazione(dati.tacitus_id, altra)?;
        }
        if dati.declassa_relazioni_offline {
            self.declassa_relazioni_offline(dati.tacitus_id, dati.ora)?;
        }
        Ok(())
    }
}

fn make_identity(
    seed: u8,
    nick: &str,
) -> (HybridSigningKey, IdentityDocument, IdentitaAutenticata) {
    let sk = HybridSigningKey::from_parts([seed; 32], [seed.wrapping_add(100); 32]).unwrap();
    let pk = sk.public_key().unwrap();
    let doc = IdentityDocument::new(nick, pk.clone()).unwrap();
    let tid = TacitusId::from_bytes(*doc.id());
    let id = IdentitaAutenticata::new(tid, nick.to_owned(), pk).unwrap();
    (sk, doc, id)
}

#[test]
fn reverse_indexes_meta_cache_and_batch_group_enqueue_stay_consistent() {
    use std::sync::atomic::Ordering;
    use tacitus_protocol::{
        generate_group_id, group_dissolve_payload, group_member_payload, nickname_update_payload,
        parse_group_id,
    };

    // Given: an in-memory ArchivioRelay spy with Alice + 3 peers (strictly independent of infrastructure)
    let shared_state = Arc::new(std::sync::Mutex::new(InMemoryArchivioState::default()));
    let spy = Arc::new(CountingArchivio::new_shared(Arc::clone(&shared_state)));
    let (mut relay, _) = Relay::con_archivio(spy.clone()).unwrap();
    let offline_features = vec!["groups".to_owned(), "offline_delivery".to_owned()];

    let (alice_sk, alice_doc, alice_id) = make_identity(41, "alice");
    let (_bob_sk, bob_doc, bob_id) = make_identity(42, "bob");
    let (_carol_sk, carol_doc, carol_id) = make_identity(43, "carol");
    let (_dave_sk, dave_doc, dave_id) = make_identity(44, "dave");

    let s_alice = SessionId::new("s-alice").unwrap();
    let s_bob = SessionId::new("s-bob").unwrap();
    let s_carol = SessionId::new("s-carol").unwrap();
    let s_dave = SessionId::new("s-dave").unwrap();

    relay
        .registra(
            alice_id.clone(),
            s_alice.clone(),
            vec![],
            offline_features.clone(),
        )
        .unwrap();
    relay
        .registra(
            bob_id.clone(),
            s_bob.clone(),
            vec![],
            offline_features.clone(),
        )
        .unwrap();
    relay
        .registra(
            carol_id.clone(),
            s_carol.clone(),
            vec![],
            offline_features.clone(),
        )
        .unwrap();
    relay
        .registra(
            dave_id.clone(),
            s_dave.clone(),
            vec![],
            offline_features.clone(),
        )
        .unwrap();

    // Match Alice <-> Bob and verify reverse relationship index
    relay
        .esegui(ComandoRelay::CreaIntento {
            sessione: s_alice.clone(),
            richiesta: RichiestaId::new("r1").unwrap(),
            destinatario: bob_id.tacitus_id().clone(),
        })
        .unwrap();
    relay
        .esegui(ComandoRelay::CreaIntento {
            sessione: s_bob.clone(),
            richiesta: RichiestaId::new("r2").unwrap(),
            destinatario: alice_id.tacitus_id().clone(),
        })
        .unwrap();
    verifica_invarianti_indici(&relay);

    // Create group, invite Bob/Carol/Dave, have all 3 accept, then disconnect all 3
    let gid_str = generate_group_id().unwrap();
    let gid_bytes = parse_group_id(&gid_str).unwrap();
    let gid = GroupId::from_bytes(gid_bytes);
    let nome = NomeGruppo::parse("PerfTeam").unwrap();
    let alice_sig = alice_sk
        .sign(
            &group_member_payload(&gid_bytes, alice_doc.id(), alice_doc.id(), 1, "PerfTeam")
                .unwrap(),
        )
        .unwrap();
    relay
        .esegui(ComandoRelay::UniscitiAlGruppo {
            sessione: s_alice.clone(),
            richiesta: RichiestaId::new("j-a").unwrap(),
            group_id: gid.clone(),
            nome: nome.clone(),
            creatore_id: alice_id.tacitus_id().clone(),
            creatore_nickname: "alice".to_owned(),
            creatore_identity_nickname: Some("alice".to_owned()),
            creatore_chiave_pubblica: alice_doc.public_key().to_vec(),
            epoca: 1,
            firma: alice_sig.clone(),
            revoche: vec![],
        })
        .unwrap();
    verifica_invarianti_indici(&relay);

    for (idx, (doc, id, sess)) in [
        (&bob_doc, &bob_id, &s_bob),
        (&carol_doc, &carol_id, &s_carol),
        (&dave_doc, &dave_id, &s_dave),
    ]
    .into_iter()
    .enumerate()
    {
        let inv_sig = alice_sk
            .sign(
                &group_member_payload(&gid_bytes, alice_doc.id(), doc.id(), 1, "PerfTeam").unwrap(),
            )
            .unwrap();
        relay
            .esegui(ComandoRelay::InviaInvitoGruppo {
                sessione: s_alice.clone(),
                richiesta: RichiestaId::new(format!("inv-{idx}")).unwrap(),
                group_id: gid.clone(),
                nome: nome.clone(),
                destinatario: id.tacitus_id().clone(),
                creatore_nickname: "alice".to_owned(),
                creatore_identity_nickname: Some("alice".to_owned()),
                creatore_chiave_pubblica: alice_doc.public_key().to_vec(),
                epoca: 1,
                firma: inv_sig,
            })
            .unwrap();
        verifica_invarianti_indici(&relay);
        relay
            .esegui(ComandoRelay::RispondiInvitoGruppo {
                sessione: sess.clone(),
                richiesta: RichiestaId::new(format!("acc-{idx}")).unwrap(),
                group_id: gid.clone(),
                accettato: true,
            })
            .unwrap();
        verifica_invarianti_indici(&relay);
        relay
            .esegui(ComandoRelay::Disconnetti {
                sessione: sess.clone(),
            })
            .unwrap();
        verifica_invarianti_indici(&relay);
    }

    // Restart relay from shared in-memory state so meta_identita_cache is hydrated from carica_stato
    let spy_restarted = Arc::new(CountingArchivio::new_shared(shared_state));
    let (mut relay, _) = Relay::con_archivio(spy_restarted.clone()).unwrap();
    verifica_invarianti_indici(&relay);

    let s_alice_2 = SessionId::new("s-alice-2").unwrap();
    relay
        .registra(
            alice_id.clone(),
            s_alice_2.clone(),
            vec![],
            offline_features,
        )
        .unwrap();
    relay
        .esegui(ComandoRelay::UniscitiAlGruppo {
            sessione: s_alice_2.clone(),
            richiesta: RichiestaId::new("j-a-2").unwrap(),
            group_id: gid.clone(),
            nome,
            creatore_id: alice_id.tacitus_id().clone(),
            creatore_nickname: "alice".to_owned(),
            creatore_identity_nickname: Some("alice".to_owned()),
            creatore_chiave_pubblica: alice_doc.public_key().to_vec(),
            epoca: 1,
            firma: alice_sig,
            revoche: vec![],
        })
        .unwrap();

    // When: Alice sends a group message while all 3 peers are offline
    let body = crate::domain::relay::CorpoCifrato::new("zero-copy-group-body").unwrap();
    let body_clone = body.clone();
    assert!(Arc::ptr_eq(&body.to_arc_str(), &body_clone.to_arc_str()));
    let frame_events = relay
        .esegui(ComandoRelay::InstradaMessaggioGruppo {
            sessione: s_alice_2.clone(),
            richiesta: RichiestaId::new("gmsg-1").unwrap(),
            group_id: gid.clone(),
            corpo: body,
        })
        .unwrap();

    // Then: ZERO SQLite meta reads (all served from RAM cache) and ONE single batch enqueue for all 3 peers
    assert_eq!(spy_restarted.meta_reads.load(Ordering::SeqCst), 0);
    assert_eq!(spy_restarted.single_enqueues.load(Ordering::SeqCst), 0);
    assert_eq!(spy_restarted.batch_enqueues.load(Ordering::SeqCst), 1);
    assert_eq!(spy_restarted.batch_recipients.load(Ordering::SeqCst), 3);
    assert!(frame_events.iter().any(|ev| matches!(
        ev,
        EventoRelay::InstradamentoMultiplo {
            conferma: EventoSessione::MessaggioGruppoInviato { accodati: 3, .. },
            ..
        }
    )));

    // When: Alice updates nickname, blocks Bob, and dissolves the group
    let nick_sig = alice_sk
        .sign(&nickname_update_payload(alice_doc.id(), "alice_fast", 100).unwrap())
        .unwrap();
    relay
        .esegui(ComandoRelay::AggiornaNickname {
            sessione: s_alice_2.clone(),
            richiesta: Some(RichiestaId::new("nick-1").unwrap()),
            nickname: Nickname::parse("alice_fast").unwrap(),
            updated_at: 100,
            firma: nick_sig,
        })
        .unwrap();
    assert_eq!(
        relay
            .leggi_meta_identita_cached(alice_id.tacitus_id())
            .unwrap()
            .nickname,
        "alice_fast"
    );
    assert_eq!(spy_restarted.meta_reads.load(Ordering::SeqCst), 0);

    relay
        .esegui(ComandoRelay::Blocca {
            sessione: s_alice_2.clone(),
            richiesta: RichiestaId::new("blk-b").unwrap(),
            destinatario: bob_id.tacitus_id().clone(),
        })
        .unwrap();
    verifica_invarianti_indici(&relay);

    let diss_sig = alice_sk
        .sign(&group_dissolve_payload(&gid_bytes, alice_doc.id()).unwrap())
        .unwrap();
    relay
        .esegui(ComandoRelay::EliminaGruppo {
            sessione: s_alice_2,
            richiesta: RichiestaId::new("del-g").unwrap(),
            group_id: gid,
            firma: diss_sig,
        })
        .unwrap();
    verifica_invarianti_indici(&relay);
    assert!(relay.gruppi_per_identita.is_empty());
    assert!(relay.relazioni_per_identita.is_empty());
}

#[test]
fn esiste_blocco_zero_alloc_verifica_entrambe_direzioni_e_pulisce_indice() {
    // Given: an in-memory Relay with Alice, Bob, and Carol registered
    let mut relay = Relay::default();
    let (_, _, alice_id) = make_identity(91, "alice");
    let (_, _, bob_id) = make_identity(92, "bob");
    let (_, _, carol_id) = make_identity(93, "carol");
    let alice_tid = alice_id.tacitus_id().clone();
    let bob_tid = bob_id.tacitus_id().clone();
    let carol_tid = carol_id.tacitus_id().clone();
    let s_alice = SessionId::new("s-blk-alice").unwrap();
    let s_bob = SessionId::new("s-blk-bob").unwrap();
    let s_carol = SessionId::new("s-blk-carol").unwrap();

    relay
        .registra(alice_id, s_alice.clone(), vec![], vec![])
        .unwrap();
    relay
        .registra(bob_id, s_bob.clone(), vec![], vec![])
        .unwrap();
    relay.registra(carol_id, s_carol, vec![], vec![]).unwrap();

    assert!(!relay.esiste_blocco(&alice_tid, &bob_tid));
    assert!(!relay.esiste_blocco(&bob_tid, &alice_tid));

    // When 1: Alice blocks Bob
    relay
        .esegui(ComandoRelay::Blocca {
            sessione: s_alice.clone(),
            richiesta: RichiestaId::new("blk-a-b").unwrap(),
            destinatario: bob_tid.clone(),
        })
        .unwrap();

    // Then 1: both (alice, bob) and (bob, alice) report blocked, unrelated pair is unblocked
    assert!(relay.esiste_blocco(&alice_tid, &bob_tid));
    assert!(relay.esiste_blocco(&bob_tid, &alice_tid));
    assert!(!relay.esiste_blocco(&alice_tid, &carol_tid));
    assert!(!relay.esiste_blocco(&carol_tid, &alice_tid));
    assert_eq!(
        relay.blocchi_attivi_identita(&alice_tid),
        vec![bob_tid.clone()]
    );
    assert!(relay.blocchi_attivi_identita(&bob_tid).is_empty());

    // When 2: Bob also blocks Alice (mutual block), then Alice unblocks Bob
    relay
        .esegui(ComandoRelay::Blocca {
            sessione: s_bob.clone(),
            richiesta: RichiestaId::new("blk-b-a").unwrap(),
            destinatario: alice_tid.clone(),
        })
        .unwrap();
    relay
        .esegui(ComandoRelay::Sblocca {
            sessione: s_alice,
            richiesta: RichiestaId::new("unblk-a-b").unwrap(),
            destinatario: bob_tid.clone(),
        })
        .unwrap();

    // Then 2: block still holds in both directions due to Bob's block, and Alice's empty set is pruned
    assert!(relay.esiste_blocco(&alice_tid, &bob_tid));
    assert!(relay.esiste_blocco(&bob_tid, &alice_tid));
    assert!(relay.blocchi_attivi_identita(&alice_tid).is_empty());
    assert_eq!(
        relay.blocchi_attivi_identita(&bob_tid),
        vec![alice_tid.clone()]
    );
    assert!(!relay.blocchi_per_autore.contains_key(&alice_tid));

    // When 3: Bob unblocks Alice
    relay
        .esegui(ComandoRelay::Sblocca {
            sessione: s_bob,
            richiesta: RichiestaId::new("unblk-b-a").unwrap(),
            destinatario: alice_tid.clone(),
        })
        .unwrap();

    // Then 3: neither direction is blocked and blocchi_per_autore is completely empty
    assert!(!relay.esiste_blocco(&alice_tid, &bob_tid));
    assert!(!relay.esiste_blocco(&bob_tid, &alice_tid));
    assert!(relay.blocchi_per_autore.is_empty());
}
