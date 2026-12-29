use std::collections::HashSet;

use crate::domain::{
    dispositivi::{DEFAULT_DEVICE_LABEL, DeviceId, MAX_DISPOSITIVI_PER_IDENTITA},
    gruppi::GroupId,
    identita::{IdentitaAutenticata, Nickname, TacitusId},
    relazioni::{Blocco, MASSIMO_BLOCCHI_PER_IDENTITA, Relazione},
    sessioni::{Presenza, SessionId, has_offline_delivery},
};

use super::{
    ErroreRelay, EsitoCodaRelay, EventoRelay, IdentitaRegistrata, Relay,
    SessioneDispositivoRuntime, dispositivi::DispositivoCollegatoRuntime,
};
use crate::application::{
    ports::archivio_relay::{MetaIdentita, RegistrazioneIdentitaPersistenza},
    relay::{EventoSessione, MotivoChiusura},
};

struct EsitoDrenaggioCoda {
    eventi: Vec<EventoRelay>,
    inviti_drenati: HashSet<(GroupId, u64)>,
}

fn supporta_allegati_asincroni(features: &[String]) -> bool {
    features
        .iter()
        .any(|feature| feature == "async_attachments")
}

impl Relay {
    pub(super) fn normalizza_evento_accodato(&self, mut evento: EventoSessione) -> EventoSessione {
        if let EventoSessione::InvitoGruppoRicevuto {
            ref creatore_id,
            ref mut creatore_nickname,
            ..
        } = evento
            && let Some((authoritative_nick, _)) = self.meta_identita(creatore_id)
        {
            *creatore_nickname = authoritative_nick;
        }
        evento
    }

    pub fn registra(
        &mut self,
        identita: IdentitaAutenticata,
        sessione: SessionId,
        blocchi: Vec<Blocco>,
        features: Vec<String>,
    ) -> Result<Vec<EventoRelay>, ErroreRelay> {
        self.registra_con_dettagli(identita, sessione, blocchi, features)
            .0
    }

    pub fn registra_con_dettagli(
        &mut self,
        identita: IdentitaAutenticata,
        sessione: SessionId,
        blocchi: Vec<Blocco>,
        features: Vec<String>,
    ) -> (Result<Vec<EventoRelay>, ErroreRelay>, EsitoCodaRelay) {
        self.registra_con_dettagli_dispositivo(
            identita,
            sessione,
            DeviceId::legacy(),
            None,
            blocchi,
            features,
        )
    }

    pub fn registra_con_dettagli_dispositivo(
        &mut self,
        mut identita: IdentitaAutenticata,
        sessione: SessionId,
        device_id: DeviceId,
        label: Option<String>,
        blocchi: Vec<Blocco>,
        features: Vec<String>,
    ) -> (Result<Vec<EventoRelay>, ErroreRelay>, EsitoCodaRelay) {
        let mut esito_coda = EsitoCodaRelay::default();
        let tacitus_id = identita.tacitus_id().clone();
        if let Err(errore) = self.valida_blocchi(&tacitus_id, &blocchi) {
            return (Err(errore), esito_coda);
        }
        if self.dispositivo_revocato(&tacitus_id, &device_id) {
            return (Err(ErroreRelay::DispositivoRevocato), esito_coda);
        }
        if !self.identita.contains_key(&tacitus_id) && self.identita.len() >= 1024 {
            return (Err(ErroreRelay::CapacitaEsaurita), esito_coda);
        }
        if let Some(esistente) = self.identita.get(&tacitus_id) {
            if esistente.identita.identity_nickname() != identita.identity_nickname()
                || esistente.identita.documento_pubblico() != identita.documento_pubblico()
            {
                return (Err(ErroreRelay::CollisioneIdentita), esito_coda);
            }
            if !esistente.connessioni.contains_key(&device_id)
                && esistente.connessioni.len() >= MAX_DISPOSITIVI_PER_IDENTITA
            {
                return (Err(ErroreRelay::CapacitaEsaurita), esito_coda);
            }
        }

        let meta_sqlite = self.leggi_meta_identita_cached(&tacitus_id);
        let supporto_precedente = self
            .identita
            .get(&tacitus_id)
            .map(|runtime| &runtime.features)
            .or_else(|| meta_sqlite.as_ref().map(|meta| &meta.features))
            .is_some_and(|features| supporta_allegati_asincroni(features));
        if !self.identita.contains_key(&tacitus_id)
            && let Some(ref meta) = meta_sqlite
            && meta.public_key.as_ref().is_some_and(|pk| {
                !pk.is_empty()
                    && (meta.identity_nickname != identita.identity_nickname()
                        || pk.as_slice() != identita.documento_pubblico())
            })
        {
            return (Err(ErroreRelay::CollisioneIdentita), esito_coda);
        }

        let nickname_updated_at = if let Some(esistente) = self.identita.get(&tacitus_id)
            && esistente.nickname_updated_at > 0
        {
            if let Ok(nick) = Nickname::parse(esistente.identita.nickname()) {
                identita.imposta_nickname(nick);
            }
            esistente.nickname_updated_at
        } else if let Some(ref meta) = meta_sqlite
            && meta.nickname_updated_at > 0
        {
            if let Ok(nick) = Nickname::parse(&meta.nickname) {
                identita.imposta_nickname(nick);
            }
            meta.nickname_updated_at
        } else {
            0
        };

        let effective_label = label.unwrap_or_else(|| {
            self.dispositivi_per_identita
                .get(&tacitus_id)
                .and_then(|map| map.get(&device_id))
                .map_or_else(|| DEFAULT_DEVICE_LABEL.to_owned(), |d| d.label.clone())
        });

        let ora = self.ora_unix_corrente();
        let blocchi_effettivi =
            match self.filtra_e_valida_blocchi_effettivi(&tacitus_id, blocchi, ora) {
                Ok(blocchi) => blocchi,
                Err(errore) => return (Err(errore), esito_coda),
            };
        let dev_ha_offline = has_offline_delivery(&features);
        let altri_hanno_offline = self.identita.get(&tacitus_id).is_some_and(|r| {
            r.connessioni
                .iter()
                .any(|(did, s)| did != &device_id && has_offline_delivery(&s.features))
        });
        let ha_offline = dev_ha_offline || altri_hanno_offline;

        let relazioni_da_rimuovere_su_downgrade: Vec<TacitusId> = if !ha_offline {
            self.relazioni_per_identita
                .get(&tacitus_id)
                .map(|peers| {
                    peers
                        .iter()
                        .filter(|altra| !self.identita_online(altra))
                        .cloned()
                        .collect()
                })
                .unwrap_or_default()
        } else {
            Vec::new()
        };

        let existing_epoch = self
            .dispositivi_per_identita
            .get(&tacitus_id)
            .and_then(|map| map.get(&device_id))
            .map_or(1, |d| d.epoch);
        let needs_linked_device_key_sync = !device_id.is_legacy()
            && self
                .dispositivi_per_identita
                .get(&tacitus_id)
                .and_then(|map| map.get(&device_id))
                .is_none_or(|d| d.device_public_key.as_slice() != identita.documento_pubblico());

        if let Some(archivio) = self.archivio.as_ref()
            && archivio
                .persisti_registrazione_identita(&RegistrazioneIdentitaPersistenza {
                    tacitus_id: &tacitus_id,
                    nickname: identita.nickname(),
                    identity_nickname: identita.identity_nickname(),
                    public_key: identita.documento_pubblico(),
                    features: &features,
                    blocchi_attivi: &blocchi_effettivi,
                    aggiorna_dispositivo: needs_linked_device_key_sync.then_some(&device_id),
                    declassa_relazioni_offline: !ha_offline,
                    relazioni_da_rimuovere: if ha_offline {
                        &[]
                    } else {
                        &relazioni_da_rimuovere_su_downgrade
                    },
                    ora,
                })
                .is_err()
        {
            tracing::warn!(evento = "errore_archivio_registrazione");
            return (Err(ErroreRelay::ServizioNonDisponibile), esito_coda);
        }
        let cached_identity_nick = meta_sqlite
            .as_ref()
            .map(|m| m.identity_nickname.clone())
            .unwrap_or_else(|| identita.identity_nickname().to_owned());
        self.aggiorna_cache_meta_identita(MetaIdentita {
            tacitus_id: tacitus_id.clone(),
            nickname: identita.nickname().to_owned(),
            identity_nickname: cached_identity_nick,
            nickname_updated_at,
            public_key: Some(identita.documento_pubblico().to_vec()),
            features: features.clone(),
        });

        if !device_id.is_legacy() {
            let map = self
                .dispositivi_per_identita
                .entry(tacitus_id.clone())
                .or_default();
            if !map.contains_key(&device_id) && map.len() >= MAX_DISPOSITIVI_PER_IDENTITA {
                let online_ids: HashSet<DeviceId> = self
                    .identita
                    .get(&tacitus_id)
                    .map(|r| r.connessioni.keys().cloned().collect())
                    .unwrap_or_default();
                if let Some(evict_id) = map.keys().find(|did| !online_ids.contains(*did)).cloned() {
                    map.remove(&evict_id);
                }
            }
            if map.contains_key(&device_id) || map.len() < MAX_DISPOSITIVI_PER_IDENTITA {
                map.insert(
                    device_id.clone(),
                    DispositivoCollegatoRuntime {
                        device_id: device_id.clone(),
                        label: effective_label.clone(),
                        device_public_key: identita.documento_pubblico().to_vec(),
                        epoch: existing_epoch,
                    },
                );
            }
        }

        let mut eventi = Vec::new();
        self.sostituisci_sessione_dispositivo(&tacitus_id, &device_id, true, &mut eventi);

        if !ha_offline {
            self.declassa_relazioni_offline_locali(&tacitus_id);
            for altra in relazioni_da_rimuovere_su_downgrade {
                self.rimuovi_relazione_locale(&tacitus_id, &altra);
            }
        }

        let seq = self.alloc_seq();
        let entry = self
            .identita
            .entry(tacitus_id.clone())
            .or_insert_with(|| IdentitaRegistrata {
                identita: identita.clone(),
                nickname_updated_at,
                connessioni: std::collections::HashMap::new(),
                in_grazia: None,
                features: features.clone(),
            });
        entry.identita = identita.clone();
        entry.nickname_updated_at = entry.nickname_updated_at.max(nickname_updated_at);
        let ready_nickname_updated_at =
            (entry.nickname_updated_at > 0).then_some(entry.nickname_updated_at);
        entry.in_grazia = None;
        entry.features = features.clone();
        entry.connessioni.insert(
            device_id.clone(),
            SessioneDispositivoRuntime {
                device_id: device_id.clone(),
                label: effective_label.clone(),
                sessione: sessione.clone(),
                features,
                connected_seq: seq,
            },
        );
        self.identita_per_sessione
            .insert(sessione.clone(), tacitus_id.clone());
        self.sessione_dispositivo
            .insert(sessione.clone(), (tacitus_id.clone(), device_id.clone()));

        self.notifica_altre_sessioni_identita(
            &tacitus_id,
            &sessione,
            EventoSessione::PresenzaDispositivoCambiata {
                device_id: device_id.clone(),
                label: effective_label,
                online: true,
            },
            &mut eventi,
        );
        eventi.extend(self.sincronizza_blocchi(&tacitus_id, blocchi_effettivi, &mut esito_coda));
        let blocked_ids = self.blocchi_attivi_identita(&tacitus_id);
        eventi.push(EventoRelay::Consegna {
            sessione: sessione.clone(),
            evento: EventoSessione::AutenticazioneCompletata {
                nickname: identita.nickname().to_owned(),
                identity_nickname: Some(identita.identity_nickname().to_owned()),
                nickname_updated_at: ready_nickname_updated_at,
                tacitus_id: tacitus_id.clone(),
                device_id: device_id.clone(),
                key_bundle: None,
                blocked_ids,
            },
        });
        let notifica = self.notifica_rientro(&tacitus_id, supporto_precedente);
        eventi.extend(self.snapshot_relazioni(&tacitus_id, &sessione, notifica));
        eventi.extend(self.snapshot_richieste_contatto(&tacitus_id, &sessione, ora));
        if dev_ha_offline {
            let drenaggio = match self.drena_coda_dispositivo_o_rollback(
                &tacitus_id,
                &device_id,
                &sessione,
                ora,
                &mut esito_coda,
            ) {
                Ok(esito) => esito,
                Err(errore) => return (Err(errore), esito_coda),
            };
            eventi.extend(drenaggio.eventi);
            eventi.extend(self.snapshot_inviti_gruppo_escludendo(
                &tacitus_id,
                &sessione,
                &drenaggio.inviti_drenati,
            ));
            eventi.push(EventoRelay::Consegna {
                sessione,
                evento: EventoSessione::CodaOfflineDrenata,
            });
        } else {
            if !ha_offline && let Some(archivio) = self.archivio.as_ref() {
                match archivio.rimuovi_coda_destinatario(&tacitus_id) {
                    Ok(rimossi) if rimossi > 0 => esito_coda.queue_changed = true,
                    Ok(_) => {}
                    Err(_) => tracing::warn!(evento = "errore_archivio_pulizia_coda_legacy"),
                }
            }
            eventi.extend(self.snapshot_inviti_gruppo_escludendo(
                &tacitus_id,
                &sessione,
                &HashSet::<(GroupId, u64)>::new(),
            ));
        }
        (Ok(eventi), esito_coda)
    }

    pub fn registra_dispositivo_collegato(
        &mut self,
        tacitus_id: TacitusId,
        device_id: DeviceId,
        device_public_key: Vec<u8>,
        sessione: SessionId,
    ) -> Result<Vec<EventoRelay>, ErroreRelay> {
        self.registra_dispositivo_collegato_con_dettagli(
            tacitus_id,
            device_id,
            device_public_key,
            sessione,
            Vec::new(),
            Vec::new(),
        )
        .0
    }

    pub fn registra_dispositivo_collegato_con_dettagli(
        &mut self,
        tacitus_id: TacitusId,
        device_id: DeviceId,
        device_public_key: Vec<u8>,
        sessione: SessionId,
        blocchi: Vec<Blocco>,
        features: Vec<String>,
    ) -> (Result<Vec<EventoRelay>, ErroreRelay>, EsitoCodaRelay) {
        let mut esito_coda = EsitoCodaRelay::default();
        if let Err(errore) = self.valida_blocchi(&tacitus_id, &blocchi) {
            return (Err(errore), esito_coda);
        }
        if device_id.is_legacy() {
            return (Err(ErroreRelay::AutenticazioneFallita), esito_coda);
        }
        if self.dispositivo_revocato(&tacitus_id, &device_id) {
            return (Err(ErroreRelay::DispositivoRevocato), esito_coda);
        }
        let Some(device) = self
            .dispositivi_per_identita
            .get(&tacitus_id)
            .and_then(|map| map.get(&device_id))
        else {
            return (Err(ErroreRelay::AutenticazioneFallita), esito_coda);
        };
        if device.device_public_key != device_public_key {
            return (Err(ErroreRelay::AutenticazioneFallita), esito_coda);
        }
        let device_label = device.label.clone();

        if let Some(esistente) = self.identita.get(&tacitus_id)
            && !esistente.connessioni.contains_key(&device_id)
            && esistente.connessioni.len() >= MAX_DISPOSITIVI_PER_IDENTITA
        {
            return (Err(ErroreRelay::CapacitaEsaurita), esito_coda);
        }
        if !self.identita.contains_key(&tacitus_id) && self.identita.len() >= 1024 {
            return (Err(ErroreRelay::CapacitaEsaurita), esito_coda);
        }

        let ora = self.ora_unix_corrente();
        let blocchi_effettivi =
            match self.filtra_e_valida_blocchi_effettivi(&tacitus_id, blocchi, ora) {
                Ok(blocchi) => blocchi,
                Err(errore) => return (Err(errore), esito_coda),
            };
        if !blocchi_effettivi.is_empty()
            && let Some(archivio) = self.archivio.as_ref()
            && archivio
                .unisci_blocchi_attivi(&tacitus_id, &blocchi_effettivi, ora)
                .is_err()
        {
            tracing::warn!(evento = "errore_archivio_registrazione_dispositivo_blocchi");
            return (Err(ErroreRelay::ServizioNonDisponibile), esito_coda);
        }

        let supporto_precedente = if let Some(runtime) = self.identita.get(&tacitus_id) {
            supporta_allegati_asincroni(&runtime.features)
        } else {
            let meta = self.leggi_meta_identita_cached(&tacitus_id);
            let precedente = meta
                .as_ref()
                .is_some_and(|m| supporta_allegati_asincroni(&m.features));
            let (display_nick, id_nick, nick_ts, id_pk, stored_features) = match meta {
                Some(m) => (
                    m.nickname,
                    m.identity_nickname,
                    m.nickname_updated_at,
                    m.public_key.unwrap_or_else(|| device_public_key.clone()),
                    if features.is_empty() {
                        m.features
                    } else {
                        features.clone()
                    },
                ),
                None => (
                    "tacitus".to_owned(),
                    "tacitus".to_owned(),
                    0,
                    device_public_key,
                    features.clone(),
                ),
            };
            let Ok(identita_auth) = IdentitaAutenticata::con_identity_nickname(
                tacitus_id.clone(),
                id_nick,
                display_nick,
                id_pk,
            ) else {
                return (Err(ErroreRelay::AutenticazioneFallita), esito_coda);
            };
            self.identita.insert(
                tacitus_id.clone(),
                IdentitaRegistrata {
                    identita: identita_auth,
                    nickname_updated_at: nick_ts,
                    connessioni: std::collections::HashMap::new(),
                    in_grazia: None,
                    features: stored_features,
                },
            );
            precedente
        };

        let mut eventi = Vec::new();
        self.sostituisci_sessione_dispositivo(&tacitus_id, &device_id, false, &mut eventi);

        let seq = self.alloc_seq();
        let (nickname, identity_nickname, nickname_updated_at, dev_ha_offline) = {
            let Some(runtime) = self.identita.get_mut(&tacitus_id) else {
                return (Err(ErroreRelay::AutenticazioneFallita), esito_coda);
            };
            runtime.in_grazia = None;
            let eff_features = if features.is_empty() {
                runtime.features.clone()
            } else {
                features
            };
            let dev_ha_offline = has_offline_delivery(&eff_features);
            runtime.connessioni.insert(
                device_id.clone(),
                SessioneDispositivoRuntime {
                    device_id: device_id.clone(),
                    label: device_label.clone(),
                    sessione: sessione.clone(),
                    features: eff_features,
                    connected_seq: seq,
                },
            );
            (
                runtime.identita.nickname().to_owned(),
                runtime.identita.identity_nickname().to_owned(),
                (runtime.nickname_updated_at > 0).then_some(runtime.nickname_updated_at),
                dev_ha_offline,
            )
        };
        self.identita_per_sessione
            .insert(sessione.clone(), tacitus_id.clone());
        self.sessione_dispositivo
            .insert(sessione.clone(), (tacitus_id.clone(), device_id.clone()));

        self.notifica_altre_sessioni_identita(
            &tacitus_id,
            &sessione,
            EventoSessione::PresenzaDispositivoCambiata {
                device_id: device_id.clone(),
                label: device_label,
                online: true,
            },
            &mut eventi,
        );

        eventi.extend(self.sincronizza_blocchi(&tacitus_id, blocchi_effettivi, &mut esito_coda));

        let key_bundle = self.leggi_pairing_key_bundle(&tacitus_id, &device_id, ora);
        let notify_peers = key_bundle.is_none();
        let blocked_ids = self.blocchi_attivi_identita(&tacitus_id);
        eventi.push(EventoRelay::Consegna {
            sessione: sessione.clone(),
            evento: EventoSessione::AutenticazioneCompletata {
                nickname,
                identity_nickname: Some(identity_nickname),
                nickname_updated_at,
                tacitus_id: tacitus_id.clone(),
                device_id: device_id.clone(),
                key_bundle,
                blocked_ids,
            },
        });
        let notifica = if notify_peers {
            self.notifica_rientro(&tacitus_id, supporto_precedente)
        } else {
            None
        };
        eventi.extend(self.snapshot_relazioni(&tacitus_id, &sessione, notifica));
        eventi.extend(self.snapshot_richieste_contatto(&tacitus_id, &sessione, ora));

        let inviti_gia_drenati = if dev_ha_offline && notify_peers {
            let drenaggio = match self.drena_coda_dispositivo_o_rollback(
                &tacitus_id,
                &device_id,
                &sessione,
                ora,
                &mut esito_coda,
            ) {
                Ok(esito) => esito,
                Err(errore) => return (Err(errore), esito_coda),
            };
            eventi.extend(drenaggio.eventi);
            drenaggio.inviti_drenati
        } else {
            HashSet::new()
        };
        eventi.extend(self.snapshot_inviti_gruppo_escludendo(
            &tacitus_id,
            &sessione,
            &inviti_gia_drenati,
        ));
        eventi.push(EventoRelay::Consegna {
            sessione,
            evento: EventoSessione::CodaOfflineDrenata,
        });
        (Ok(eventi), esito_coda)
    }

    fn filtra_e_valida_blocchi_effettivi(
        &mut self,
        tacitus_id: &TacitusId,
        blocchi: Vec<Blocco>,
        ora: i64,
    ) -> Result<Vec<Blocco>, ErroreRelay> {
        self.pulisci_tombstone_blocchi_scaduti(ora);
        let blocchi_effettivi: Vec<Blocco> = blocchi
            .into_iter()
            .filter(|b| !self.block_tombstones.contains_key(b))
            .collect();
        let nuovi_blocchi_verso: HashSet<&TacitusId> =
            blocchi_effettivi.iter().map(|nb| &nb.verso).collect();
        let existing_blocks_count = self
            .blocchi_per_autore
            .get(tacitus_id)
            .map_or(0, |targets| {
                targets
                    .iter()
                    .filter(|verso| !nuovi_blocchi_verso.contains(*verso))
                    .count()
            });
        if existing_blocks_count + blocchi_effettivi.len() > MASSIMO_BLOCCHI_PER_IDENTITA {
            return Err(ErroreRelay::RichiestaNonValida);
        }
        Ok(blocchi_effettivi)
    }

    fn sostituisci_sessione_dispositivo(
        &mut self,
        tacitus_id: &TacitusId,
        device_id: &DeviceId,
        rimuovi_intenti_se_unico: bool,
        eventi: &mut Vec<EventoRelay>,
    ) {
        let replaced_session = self
            .identita
            .get_mut(tacitus_id)
            .and_then(|esistente| esistente.connessioni.remove(device_id))
            .map(|old| old.sessione);
        if let Some(precedente) = replaced_session {
            self.identita_per_sessione.remove(&precedente);
            self.sessione_dispositivo.remove(&precedente);
            eventi.extend(self.disconnetti_sessione_da_gruppi(tacitus_id, device_id, &precedente));
            eventi.extend(self.disconnetti_sessione_da_chiamate_dirette(
                tacitus_id,
                device_id,
                &precedente,
                false,
            ));
            if rimuovi_intenti_se_unico
                && self
                    .identita
                    .get(tacitus_id)
                    .is_some_and(|r| r.connessioni.is_empty())
            {
                self.rimuovi_intenti_uscenti(tacitus_id);
            }
            eventi.push(EventoRelay::ChiudiSessione {
                sessione: precedente,
                motivo: MotivoChiusura::SessioneSostituita,
            });
        }
    }

    fn drena_coda_dispositivo_o_rollback(
        &mut self,
        tacitus_id: &TacitusId,
        device_id: &DeviceId,
        sessione: &SessionId,
        ora: i64,
        esito_coda: &mut EsitoCodaRelay,
    ) -> Result<EsitoDrenaggioCoda, ErroreRelay> {
        let mut eventi = Vec::new();
        let mut inviti_drenati = HashSet::new();
        let Some(archivio) = self.archivio.as_ref() else {
            return Ok(EsitoDrenaggioCoda {
                eventi,
                inviti_drenati,
            });
        };
        match archivio.drena_coda_offline_dispositivo(tacitus_id, Some(device_id), ora) {
            Ok((voci, scaduti)) => {
                if scaduti > 0 {
                    esito_coda.expired += scaduti as u64;
                    esito_coda.queue_changed = true;
                }
                for mut voce in voci {
                    voce.evento = self.normalizza_evento_accodato(voce.evento);
                    if let EventoSessione::InvitoGruppoRicevuto {
                        ref group_id,
                        epoca,
                        ..
                    } = voce.evento
                    {
                        inviti_drenati.insert((group_id.clone(), epoca));
                    }
                    eventi.push(EventoRelay::ConsegnaAccodata {
                        sessione: sessione.clone(),
                        queue_id: voce.id,
                        evento: voce.evento,
                    });
                }
                Ok(EsitoDrenaggioCoda {
                    eventi,
                    inviti_drenati,
                })
            }
            Err(_) => {
                tracing::warn!(evento = "errore_archivio_drena_coda");
                self.identita_per_sessione.remove(sessione);
                self.sessione_dispositivo.remove(sessione);
                let remove_identity = if let Some(runtime) = self.identita.get_mut(tacitus_id) {
                    runtime.connessioni.remove(device_id);
                    runtime.connessioni.is_empty()
                } else {
                    false
                };
                if remove_identity {
                    self.identita.remove(tacitus_id);
                }
                Err(ErroreRelay::ServizioNonDisponibile)
            }
        }
    }

    fn valida_blocchi(&self, identita: &TacitusId, blocchi: &[Blocco]) -> Result<(), ErroreRelay> {
        if blocchi.len() > MASSIMO_BLOCCHI_PER_IDENTITA
            || blocchi
                .iter()
                .any(|blocco| &blocco.da != identita || blocco.verso == *identita)
        {
            return Err(ErroreRelay::RichiestaNonValida);
        }
        Ok(())
    }

    fn sincronizza_blocchi(
        &mut self,
        identita: &TacitusId,
        nuovi_blocchi: Vec<Blocco>,
        esito_coda: &mut EsitoCodaRelay,
    ) -> Vec<EventoRelay> {
        let nuovi_blocchi: Vec<Blocco> = nuovi_blocchi
            .into_iter()
            .filter(|b| !self.block_tombstones.contains_key(b))
            .collect();
        let identita_bloccate: Vec<_> = nuovi_blocchi
            .iter()
            .map(|blocco| blocco.verso.clone())
            .collect();
        for blocco in nuovi_blocchi {
            self.inserisci_blocco_locale(blocco);
        }
        for bloccata in &identita_bloccate {
            self.rimuovi_intenti_reciproci(identita, bloccata);
            self.richieste_contatto
                .remove(&(identita.clone(), bloccata.clone()));
            self.richieste_contatto
                .remove(&(bloccata.clone(), identita.clone()));
            if let Some(archivio) = self.archivio.as_ref()
                && archivio
                    .rimuovi_richieste_contatto_per_coppia(identita, bloccata)
                    .is_err()
            {
                tracing::warn!(evento = "errore_archivio_rimuovi_richieste_blocco");
            }
        }
        if let Some(archivio) = self.archivio.as_ref() {
            let mut coppie_bloccate = HashSet::new();
            if let Some(targets) = self.blocchi_per_autore.get(identita) {
                coppie_bloccate.extend(targets.iter().cloned());
            }
            for (autore, targets) in &self.blocchi_per_autore {
                if targets.contains(identita) {
                    coppie_bloccate.insert(autore.clone());
                }
            }
            for altra in coppie_bloccate {
                match archivio.rimuovi_coda_per_blocco(identita, &altra) {
                    Ok(rimossi) if rimossi > 0 => esito_coda.queue_changed = true,
                    Ok(_) => {}
                    Err(_) => tracing::warn!(evento = "errore_archivio_rimuovi_coda_blocco"),
                }
            }
        }
        let da_rimuovere: Vec<TacitusId> = self
            .relazioni_per_identita
            .get(identita)
            .map(|peers| {
                peers
                    .iter()
                    .filter(|altra| self.esiste_blocco(identita, altra))
                    .cloned()
                    .collect()
            })
            .unwrap_or_default();
        let mut eventi = Vec::new();
        eventi.extend(self.rimuovi_inviti_gruppo_bloccati_per_identita(identita, esito_coda));
        for altra in da_rimuovere {
            self.rimuovi_relazione_locale(identita, &altra);
            if let Some(archivio) = self.archivio.as_ref()
                && archivio.rimuovi_relazione(identita, &altra).is_err()
            {
                tracing::warn!(evento = "errore_archivio_rimuovi_relazione_blocco");
            }
            self.rimuovi_intenti_reciproci(identita, &altra);
            eventi.extend(self.chiudi_chiamate_dirette_tra(identita, None, &altra));
            for sessione_altra in self.tutte_sessioni_attive_identita(&altra) {
                eventi.push(EventoRelay::Consegna {
                    sessione: sessione_altra,
                    evento: EventoSessione::RelazioneTerminata {
                        tacitus_id: identita.clone(),
                    },
                });
            }
        }
        eventi
    }

    fn notifica_rientro(
        &self,
        identita: &TacitusId,
        supporto_allegati_precedente: bool,
    ) -> Option<EventoSessione> {
        let runtime = self.identita.get(identita)?;
        let devices = runtime.device_ids_ordinati();
        // La sola presenza non aggiorna le capacità dei Contatti già connessi.
        // Lo snapshot contiene anche la presenza e sostituisce la notifica ordinaria.
        Some(
            if supporto_allegati_precedente != supporta_allegati_asincroni(&runtime.features) {
                EventoSessione::RelazioneStabilita {
                    tacitus_id: identita.clone(),
                    nickname: runtime.identita.nickname().to_owned(),
                    presenza: Presenza::Online,
                    peer_features: runtime.features.clone(),
                    devices,
                }
            } else {
                EventoSessione::PresenzaCambiata {
                    tacitus_id: identita.clone(),
                    presenza: Presenza::Online,
                    devices,
                }
            },
        )
    }

    fn snapshot_relazioni(
        &self,
        identita: &TacitusId,
        sessione: &SessionId,
        notifica_peer: Option<EventoSessione>,
    ) -> Vec<EventoRelay> {
        let mut peers: Vec<&TacitusId> = self
            .relazioni_per_identita
            .get(identita)
            .map(|set| set.iter().collect())
            .unwrap_or_default();
        peers.sort();
        let mut eventi = Vec::new();
        for altra_id in peers {
            if let Some(altra) = self.identita.get(altra_id) {
                eventi.push(EventoRelay::Consegna {
                    sessione: sessione.clone(),
                    evento: EventoSessione::RelazioneStabilita {
                        tacitus_id: altra_id.clone(),
                        nickname: altra.identita.nickname().to_owned(),
                        presenza: altra.presenza(),
                        peer_features: altra.features.clone(),
                        devices: altra.device_ids_ordinati(),
                    },
                });
                if let Some(notifica) = &notifica_peer {
                    for altra_sessione in altra.tutte_sessioni() {
                        eventi.push(EventoRelay::Consegna {
                            sessione: altra_sessione,
                            evento: notifica.clone(),
                        });
                    }
                }
            } else {
                let rel = Relazione::new(identita.clone(), altra_id.clone());
                if self.relazioni_offline_capable.contains(&rel)
                    && let Some((nickname, peer_features)) = self.meta_identita(altra_id)
                {
                    eventi.push(EventoRelay::Consegna {
                        sessione: sessione.clone(),
                        evento: EventoSessione::RelazioneStabilita {
                            tacitus_id: altra_id.clone(),
                            nickname,
                            presenza: Presenza::Offline,
                            peer_features,
                            devices: Vec::new(),
                        },
                    });
                }
            }
        }
        eventi
    }

    fn snapshot_richieste_contatto(
        &self,
        identita: &TacitusId,
        sessione: &SessionId,
        ora: i64,
    ) -> Vec<EventoRelay> {
        let mut entranti: Vec<(i64, TacitusId, String)> = Vec::new();
        let mut uscenti: Vec<(i64, TacitusId)> = Vec::new();
        for ((da, verso), req) in &self.richieste_contatto {
            let is_entrante = verso == identita;
            let is_uscente = da == identita;
            if (!is_entrante && !is_uscente)
                || req.scade_il <= ora
                || self.esiste_blocco(da, verso)
                || self
                    .relazioni
                    .contains(&Relazione::new(da.clone(), verso.clone()))
            {
                continue;
            }
            if is_entrante {
                entranti.push((req.creato_il, da.clone(), req.mittente_nickname.clone()));
            }
            if is_uscente {
                uscenti.push((req.creato_il, verso.clone()));
            }
        }
        entranti.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)));
        uscenti.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)));

        let mut eventi = Vec::with_capacity(entranti.len() + uscenti.len());
        for (creato_il, mittente, nickname) in entranti {
            eventi.push(EventoRelay::Consegna {
                sessione: sessione.clone(),
                evento: EventoSessione::RichiestaContattoRicevuta {
                    tacitus_id: mittente,
                    nickname,
                    creato_il,
                },
            });
        }
        for (_, destinatario) in uscenti {
            eventi.push(EventoRelay::Consegna {
                sessione: sessione.clone(),
                evento: EventoSessione::RichiestaContattoInviata {
                    richiesta: None,
                    tacitus_id: destinatario,
                },
            });
        }
        eventi
    }
}
