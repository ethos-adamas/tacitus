use std::collections::HashSet;

use tacitus_protocol::verify_nickname_update;

use crate::domain::{
    dispositivi::{DEFAULT_DEVICE_LABEL, DeviceId, MAX_DISPOSITIVI_PER_IDENTITA},
    gruppi::GroupId,
    identita::{IdentitaAutenticata, Nickname, TacitusId},
    relay::RichiestaId,
    relazioni::{Blocco, MASSIMO_BLOCCHI_PER_IDENTITA, Relazione},
    sessioni::{Presenza, SessionId, has_offline_delivery},
};

use super::{
    ErroreRelay, EsitoCodaRelay, EventoRelay, IdentitaRegistrata, Relay,
    SessioneDispositivoRuntime, dispositivi::DispositivoCollegatoRuntime,
};
use crate::application::{
    ports::archivio_relay::MetaIdentita,
    relay::{EventoSessione, MotivoChiusura},
};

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

        let ora = Self::ora_unix_corrente();
        self.pulisci_tombstone_blocchi_scaduti(ora);
        let blocchi_effettivi: Vec<Blocco> = blocchi
            .into_iter()
            .filter(|b| !self.block_tombstones.contains_key(b))
            .collect();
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

        let nuovi_blocchi_verso: HashSet<&TacitusId> =
            blocchi_effettivi.iter().map(|nb| &nb.verso).collect();
        let existing_blocks_count = self
            .blocchi
            .iter()
            .filter(|b| b.da == tacitus_id && !nuovi_blocchi_verso.contains(&b.verso))
            .count();
        if existing_blocks_count + blocchi_effettivi.len() > MASSIMO_BLOCCHI_PER_IDENTITA {
            return (Err(ErroreRelay::RichiestaNonValida), esito_coda);
        }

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

        if let Some(archivio) = self.archivio.as_ref() {
            if archivio
                .salva_meta_identita_completa(
                    &tacitus_id,
                    identita.nickname(),
                    identita.identity_nickname(),
                    identita.documento_pubblico(),
                    &features,
                    ora,
                )
                .is_err()
                || archivio
                    .unisci_blocchi_attivi(&tacitus_id, &blocchi_effettivi, ora)
                    .is_err()
                || (needs_linked_device_key_sync
                    && archivio
                        .aggiorna_chiave_pubblica_dispositivo(
                            &tacitus_id,
                            &device_id,
                            identita.documento_pubblico(),
                            ora,
                        )
                        .is_err())
            {
                tracing::warn!(evento = "errore_archivio_registrazione");
                return (Err(ErroreRelay::ServizioNonDisponibile), esito_coda);
            }
            if !ha_offline {
                for altra in &relazioni_da_rimuovere_su_downgrade {
                    if archivio.rimuovi_relazione(&tacitus_id, altra).is_err() {
                        tracing::warn!(evento = "errore_archivio_rimuovi_relazione_downgrade");
                        return (Err(ErroreRelay::ServizioNonDisponibile), esito_coda);
                    }
                }
                if archivio
                    .declassa_relazioni_offline(&tacitus_id, ora)
                    .is_err()
                {
                    tracing::warn!(evento = "errore_archivio_declassa_relazioni");
                    return (Err(ErroreRelay::ServizioNonDisponibile), esito_coda);
                }
            }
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
        let replaced_session = self
            .identita
            .get_mut(&tacitus_id)
            .and_then(|esistente| esistente.connessioni.remove(&device_id))
            .map(|old| old.sessione);
        if let Some(precedente) = replaced_session {
            self.identita_per_sessione.remove(&precedente);
            self.sessione_dispositivo.remove(&precedente);
            eventi.extend(self.disconnetti_sessione_da_gruppi(
                &tacitus_id,
                &device_id,
                &precedente,
            ));
            let era_unico_dispositivo = self
                .identita
                .get(&tacitus_id)
                .is_some_and(|r| r.connessioni.is_empty());
            if era_unico_dispositivo {
                self.rimuovi_intenti_uscenti(&tacitus_id);
            }
            eventi.push(EventoRelay::ChiudiSessione {
                sessione: precedente,
                motivo: MotivoChiusura::SessioneSostituita,
            });
        }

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

        for attiva in self.tutte_sessioni_attive_identita(&tacitus_id) {
            if attiva != sessione {
                eventi.push(EventoRelay::Consegna {
                    sessione: attiva,
                    evento: EventoSessione::PresenzaDispositivoCambiata {
                        device_id: device_id.clone(),
                        label: effective_label.clone(),
                        online: true,
                    },
                });
            }
        }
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
        eventi.extend(self.snapshot_relazioni(&tacitus_id, &sessione, true));
        eventi.extend(self.snapshot_richieste_contatto(&tacitus_id, &sessione, ora));
        if dev_ha_offline {
            let mut inviti_gia_drenati = HashSet::new();
            if let Some(archivio) = self.archivio.as_ref() {
                match archivio.drena_coda_offline_dispositivo(&tacitus_id, Some(&device_id), ora) {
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
                                inviti_gia_drenati.insert((group_id.clone(), epoca));
                            }
                            eventi.push(EventoRelay::ConsegnaAccodata {
                                sessione: sessione.clone(),
                                queue_id: voce.id,
                                evento: voce.evento,
                            });
                        }
                    }
                    Err(_) => {
                        tracing::warn!(evento = "errore_archivio_drena_coda");
                        self.identita_per_sessione.remove(&sessione);
                        self.sessione_dispositivo.remove(&sessione);
                        let remove_identity =
                            if let Some(runtime) = self.identita.get_mut(&tacitus_id) {
                                runtime.connessioni.remove(&device_id);
                                runtime.connessioni.is_empty()
                            } else {
                                false
                            };
                        if remove_identity {
                            self.identita.remove(&tacitus_id);
                        }
                        return (Err(ErroreRelay::ServizioNonDisponibile), esito_coda);
                    }
                }
            }
            eventi.extend(self.snapshot_inviti_gruppo_escludendo(
                &tacitus_id,
                &sessione,
                &inviti_gia_drenati,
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

        let ora = Self::ora_unix_corrente();
        self.pulisci_tombstone_blocchi_scaduti(ora);
        let blocchi_effettivi: Vec<Blocco> = blocchi
            .into_iter()
            .filter(|b| !self.block_tombstones.contains_key(b))
            .collect();
        let nuovi_blocchi_verso: HashSet<&TacitusId> =
            blocchi_effettivi.iter().map(|nb| &nb.verso).collect();
        let existing_blocks_count = self
            .blocchi
            .iter()
            .filter(|b| b.da == tacitus_id && !nuovi_blocchi_verso.contains(&b.verso))
            .count();
        if existing_blocks_count + blocchi_effettivi.len() > MASSIMO_BLOCCHI_PER_IDENTITA {
            return (Err(ErroreRelay::RichiestaNonValida), esito_coda);
        }
        if !blocchi_effettivi.is_empty()
            && let Some(archivio) = self.archivio.as_ref()
            && archivio
                .unisci_blocchi_attivi(&tacitus_id, &blocchi_effettivi, ora)
                .is_err()
        {
            tracing::warn!(evento = "errore_archivio_registrazione_dispositivo_blocchi");
            return (Err(ErroreRelay::ServizioNonDisponibile), esito_coda);
        }

        let key_bundle = self.consuma_pairing_key_bundle(&tacitus_id, &device_id, ora);

        if !self.identita.contains_key(&tacitus_id) {
            let meta = self.leggi_meta_identita_cached(&tacitus_id);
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
        }

        let mut eventi = Vec::new();
        let replaced_session = self
            .identita
            .get_mut(&tacitus_id)
            .and_then(|esistente| esistente.connessioni.remove(&device_id))
            .map(|old| old.sessione);
        if let Some(precedente) = replaced_session {
            self.identita_per_sessione.remove(&precedente);
            self.sessione_dispositivo.remove(&precedente);
            eventi.extend(self.disconnetti_sessione_da_gruppi(
                &tacitus_id,
                &device_id,
                &precedente,
            ));
            eventi.push(EventoRelay::ChiudiSessione {
                sessione: precedente,
                motivo: MotivoChiusura::SessioneSostituita,
            });
        }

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

        for attiva in self.tutte_sessioni_attive_identita(&tacitus_id) {
            if attiva != sessione {
                eventi.push(EventoRelay::Consegna {
                    sessione: attiva,
                    evento: EventoSessione::PresenzaDispositivoCambiata {
                        device_id: device_id.clone(),
                        label: device_label.clone(),
                        online: true,
                    },
                });
            }
        }

        eventi.extend(self.sincronizza_blocchi(&tacitus_id, blocchi_effettivi, &mut esito_coda));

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
        eventi.extend(self.snapshot_relazioni(&tacitus_id, &sessione, notify_peers));
        eventi.extend(self.snapshot_richieste_contatto(&tacitus_id, &sessione, ora));

        let mut inviti_gia_drenati = HashSet::new();
        if dev_ha_offline
            && notify_peers
            && let Some(archivio) = self.archivio.as_ref()
        {
            match archivio.drena_coda_offline_dispositivo(&tacitus_id, Some(&device_id), ora) {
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
                            inviti_gia_drenati.insert((group_id.clone(), epoca));
                        }
                        eventi.push(EventoRelay::ConsegnaAccodata {
                            sessione: sessione.clone(),
                            queue_id: voce.id,
                            evento: voce.evento,
                        });
                    }
                }
                Err(_) => {
                    tracing::warn!(evento = "errore_archivio_drena_coda");
                    self.identita_per_sessione.remove(&sessione);
                    self.sessione_dispositivo.remove(&sessione);
                    let remove_identity = if let Some(runtime) = self.identita.get_mut(&tacitus_id)
                    {
                        runtime.connessioni.remove(&device_id);
                        runtime.connessioni.is_empty()
                    } else {
                        false
                    };
                    if remove_identity {
                        self.identita.remove(&tacitus_id);
                    }
                    return (Err(ErroreRelay::ServizioNonDisponibile), esito_coda);
                }
            }
        }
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

    pub(super) fn aggiorna_nickname(
        &mut self,
        sessione: &SessionId,
        richiesta: Option<RichiestaId>,
        nickname: Nickname,
        updated_at: u64,
        firma: Vec<u8>,
    ) -> Result<Vec<EventoRelay>, ErroreRelay> {
        let mittente = self.identita_della_sessione(sessione)?.clone();
        let (current_ts, public_key) = {
            let runtime = self
                .identita
                .get(&mittente)
                .ok_or(ErroreRelay::AutenticazioneFallita)?;
            (
                runtime.nickname_updated_at,
                runtime.identita.documento_pubblico().to_vec(),
            )
        };
        if updated_at <= current_ts {
            return Err(ErroreRelay::RichiestaNonValida);
        }
        let normalized = verify_nickname_update(
            &mittente.to_bytes(),
            nickname.as_str(),
            updated_at,
            &public_key,
            &firma,
        )
        .map_err(|_| ErroreRelay::RichiestaNonValida)?;
        let validated_nickname =
            Nickname::parse(&normalized).map_err(|_| ErroreRelay::RichiestaNonValida)?;

        let ora = Self::ora_unix_corrente();
        if let Some(archivio) = self.archivio.as_ref()
            && archivio
                .aggiorna_nickname_identita(&mittente, validated_nickname.as_str(), updated_at, ora)
                .is_err()
        {
            tracing::warn!(evento = "errore_archivio_aggiorna_nickname");
            return Err(ErroreRelay::ServizioNonDisponibile);
        }

        let meta_aggiornata = self.identita.get_mut(&mittente).map(|runtime| {
            runtime.identita.imposta_nickname(validated_nickname);
            runtime.nickname_updated_at = updated_at;
            MetaIdentita {
                tacitus_id: mittente.clone(),
                nickname: normalized.clone(),
                identity_nickname: runtime.identita.identity_nickname().to_owned(),
                nickname_updated_at: updated_at,
                public_key: Some(runtime.identita.documento_pubblico().to_vec()),
                features: runtime.features.clone(),
            }
        });
        if let Some(meta) = meta_aggiornata {
            self.aggiorna_cache_meta_identita(meta);
        }

        let mut peer_targets: HashSet<TacitusId> = self
            .relazioni_per_identita
            .get(&mittente)
            .cloned()
            .unwrap_or_default();

        for ((da, verso), req) in &mut self.richieste_contatto {
            if da == &mittente {
                req.mittente_nickname = normalized.clone();
                peer_targets.insert(verso.clone());
            }
        }

        let mut group_notifications: Vec<(GroupId, Vec<TacitusId>)> = Vec::new();
        let gruppi_candidati: Vec<GroupId> = self
            .gruppi_per_identita
            .get(&mittente)
            .map(|set| set.iter().cloned().collect())
            .unwrap_or_default();
        for group_id in gruppi_candidati {
            let Some(stanza) = self.gruppi.get_mut(&group_id) else {
                continue;
            };
            let mut touched_group = false;
            if let Some(member) = stanza.membri_verificati.get_mut(&mittente) {
                member.nickname = normalized.clone();
                touched_group = true;
            }
            if let Some(dev_sessions) = stanza.sessioni_online.get_mut(&mittente) {
                for entry in dev_sessions.values_mut() {
                    entry.nickname = normalized.clone();
                }
            }
            let mut touched_invite_targets: Vec<TacitusId> = Vec::new();
            for (target_id, inv) in &mut stanza.inviti_pendenti {
                if inv.creatore_id == mittente {
                    inv.creatore_nickname = normalized.clone();
                    if *target_id != mittente {
                        touched_invite_targets.push(target_id.clone());
                    }
                }
            }
            if touched_group || !touched_invite_targets.is_empty() {
                let mut peers_set: HashSet<TacitusId> = if touched_group {
                    stanza
                        .membri_verificati
                        .keys()
                        .filter(|id| *id != &mittente)
                        .cloned()
                        .collect()
                } else {
                    HashSet::new()
                };
                peers_set.extend(touched_invite_targets);
                let mut peers: Vec<TacitusId> = peers_set.into_iter().collect();
                peers.sort();
                group_notifications.push((group_id, peers));
            }
        }
        group_notifications.sort_by(|(a, _), (b, _)| a.cmp(b));

        let mut eventi = Vec::new();
        for attiva in self.tutte_sessioni_attive_identita(&mittente) {
            let req = if attiva == *sessione {
                richiesta.clone()
            } else {
                None
            };
            eventi.push(EventoRelay::Consegna {
                sessione: attiva,
                evento: EventoSessione::NicknameIdentitaAggiornato {
                    richiesta: req,
                    nickname: normalized.clone(),
                    updated_at,
                },
            });
        }

        let mut sorted_peers: Vec<TacitusId> = peer_targets.into_iter().collect();
        sorted_peers.sort();
        for peer_id in sorted_peers {
            for target_session in self.tutte_sessioni_attive_identita(&peer_id) {
                eventi.push(EventoRelay::Consegna {
                    sessione: target_session,
                    evento: EventoSessione::NicknameContattoAggiornato {
                        tacitus_id: mittente.clone(),
                        nickname: normalized.clone(),
                        updated_at,
                    },
                });
            }
        }

        for (group_id, peers) in group_notifications {
            for peer_id in peers {
                if self.esiste_blocco(&mittente, &peer_id) {
                    continue;
                }
                for target_session in self.tutte_sessioni_attive_identita(&peer_id) {
                    eventi.push(EventoRelay::Consegna {
                        sessione: target_session,
                        evento: EventoSessione::NicknameMembroGruppoAggiornato {
                            group_id: group_id.clone(),
                            tacitus_id: mittente.clone(),
                            nickname: normalized.clone(),
                            updated_at,
                        },
                    });
                }
            }
        }

        Ok(eventi)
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
        self.blocchi.extend(nuovi_blocchi);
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
            let coppie_bloccate: Vec<TacitusId> = self
                .blocchi
                .iter()
                .filter_map(|b| {
                    if &b.da == identita {
                        Some(b.verso.clone())
                    } else if &b.verso == identita {
                        Some(b.da.clone())
                    } else {
                        None
                    }
                })
                .collect();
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

    fn snapshot_relazioni(
        &self,
        identita: &TacitusId,
        sessione: &SessionId,
        notifica_presenza_peer: bool,
    ) -> Vec<EventoRelay> {
        let mut peers: Vec<&TacitusId> = self
            .relazioni_per_identita
            .get(identita)
            .map(|set| set.iter().collect())
            .unwrap_or_default();
        peers.sort();
        let own_devices = self.dispositivi_online_identita(identita);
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
                if notifica_presenza_peer {
                    for altra_sessione in altra.tutte_sessioni() {
                        eventi.push(EventoRelay::Consegna {
                            sessione: altra_sessione,
                            evento: EventoSessione::PresenzaCambiata {
                                tacitus_id: identita.clone(),
                                presenza: Presenza::Online,
                                devices: own_devices.clone(),
                            },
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
        let mut entranti: Vec<(i64, TacitusId, String)> = self
            .richieste_contatto
            .iter()
            .filter_map(|((da, verso), req)| {
                if verso != identita
                    || req.scade_il <= ora
                    || self.esiste_blocco(da, verso)
                    || self
                        .relazioni
                        .contains(&crate::domain::relazioni::Relazione::new(
                            da.clone(),
                            verso.clone(),
                        ))
                {
                    return None;
                }
                Some((req.creato_il, da.clone(), req.mittente_nickname.clone()))
            })
            .collect();
        entranti.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)));

        let mut uscenti: Vec<(i64, TacitusId)> = self
            .richieste_contatto
            .iter()
            .filter_map(|((da, verso), req)| {
                if da != identita
                    || req.scade_il <= ora
                    || self.esiste_blocco(da, verso)
                    || self
                        .relazioni
                        .contains(&crate::domain::relazioni::Relazione::new(
                            da.clone(),
                            verso.clone(),
                        ))
                {
                    return None;
                }
                Some((req.creato_il, verso.clone()))
            })
            .collect();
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
