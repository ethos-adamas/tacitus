use std::collections::HashSet;

use crate::domain::{
    dispositivi::DeviceId,
    gruppi::GroupId,
    identita::{IdentitaAutenticata, TacitusId},
    relazioni::{Blocco, MASSIMO_BLOCCHI_PER_IDENTITA},
    sessioni::{Presenza, SessionId, StatoSessione, has_offline_delivery},
};

use super::{ErroreRelay, EsitoCodaRelay, EventoRelay, IdentitaRegistrata, Relay};
use crate::application::relay::{EventoSessione, MotivoChiusura};

impl Relay {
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
        let mut esito_coda = EsitoCodaRelay::default();
        let tacitus_id = identita.tacitus_id().clone();
        if let Err(errore) = self.valida_blocchi(&tacitus_id, &blocchi) {
            return (Err(errore), esito_coda);
        }
        if !self.identita.contains_key(&tacitus_id) && self.identita.len() >= 1024 {
            return (Err(ErroreRelay::CapacitaEsaurita), esito_coda);
        }
        if let Some(esistente) = self.identita.get(&tacitus_id)
            && (esistente.identita.nickname() != identita.nickname()
                || esistente.identita.documento_pubblico() != identita.documento_pubblico())
        {
            return (Err(ErroreRelay::CollisioneIdentita), esito_coda);
        }

        let ora = Self::ora_unix_corrente();
        let ha_offline = has_offline_delivery(&features);

        let relazioni_da_rimuovere_su_downgrade: Vec<TacitusId> = if !ha_offline {
            self.relazioni
                .iter()
                .filter_map(|rel| {
                    rel.altra(&tacitus_id)
                        .filter(|altra| !self.identita.contains_key(*altra))
                        .cloned()
                })
                .collect()
        } else {
            Vec::new()
        };

        if let Some(archivio) = self.archivio.as_ref() {
            if archivio
                .salva_meta_identita(&tacitus_id, identita.nickname(), &features, ora)
                .is_err()
                || archivio.sostituisci_blocchi(&tacitus_id, &blocchi).is_err()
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

        let mut eventi = Vec::new();
        if let Some(esistente) = self.identita.get(&tacitus_id) {
            let precedente = esistente.sessione.id().clone();
            let era_attiva = esistente.sessione.attiva();
            self.identita_per_sessione.remove(&precedente);
            if era_attiva {
                self.rimuovi_intenti_uscenti(&tacitus_id);
                eventi.extend(self.disconnetti_da_gruppi(&tacitus_id));
                eventi.push(EventoRelay::ChiudiSessione {
                    sessione: precedente,
                    motivo: MotivoChiusura::SessioneSostituita,
                });
            }
        }

        if !ha_offline {
            self.relazioni_offline_capable
                .retain(|rel| !rel.contiene(&tacitus_id));
            for altra in relazioni_da_rimuovere_su_downgrade {
                self.relazioni
                    .remove(&crate::domain::relazioni::Relazione::new(
                        tacitus_id.clone(),
                        altra,
                    ));
            }
        }

        self.identita.insert(
            tacitus_id.clone(),
            IdentitaRegistrata {
                identita: identita.clone(),
                sessione: StatoSessione::Attiva(sessione.clone()),
                features,
            },
        );
        self.identita_per_sessione
            .insert(sessione.clone(), tacitus_id.clone());
        for attiva in self.tutte_sessioni_attive_identita(&tacitus_id) {
            if attiva != sessione {
                eventi.push(EventoRelay::Consegna {
                    sessione: attiva,
                    evento: EventoSessione::PresenzaDispositivoCambiata {
                        device_id: DeviceId::primary(),
                        label: "Dispositivo principale".to_owned(),
                        online: true,
                    },
                });
            }
        }
        eventi.extend(self.sincronizza_blocchi(&tacitus_id, blocchi, &mut esito_coda));
        eventi.push(EventoRelay::Consegna {
            sessione: sessione.clone(),
            evento: EventoSessione::AutenticazioneCompletata {
                nickname: identita.nickname().to_owned(),
                tacitus_id: tacitus_id.clone(),
            },
        });
        eventi.extend(self.snapshot_relazioni(&tacitus_id, &sessione));
        eventi.extend(self.snapshot_richieste_contatto(&tacitus_id, &sessione, ora));
        if ha_offline {
            let mut inviti_gia_drenati = HashSet::new();
            if let Some(archivio) = self.archivio.as_ref() {
                match archivio.drena_coda_offline(&tacitus_id, ora) {
                    Ok((voci, scaduti)) => {
                        if scaduti > 0 {
                            esito_coda.expired += scaduti as u64;
                            esito_coda.queue_changed = true;
                        }
                        for voce in voci {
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
                        self.identita.remove(&tacitus_id);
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
            if let Some(archivio) = self.archivio.as_ref() {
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
        if device_id.is_primary() {
            return Err(ErroreRelay::AutenticazioneFallita);
        }
        let device = self
            .dispositivi_per_identita
            .get(&tacitus_id)
            .and_then(|map| map.get(&device_id))
            .ok_or(ErroreRelay::AutenticazioneFallita)?;
        if device.device_public_key != device_public_key {
            return Err(ErroreRelay::AutenticazioneFallita);
        }
        if self
            .revoche_dispositivi
            .get(&tacitus_id)
            .and_then(|map| map.get(&device_id))
            .is_some_and(|rev| rev.epoch >= device.epoch)
        {
            return Err(ErroreRelay::AutenticazioneFallita);
        }

        let nickname = self
            .meta_identita(&tacitus_id)
            .map(|(nick, _)| nick)
            .unwrap_or_else(|| "tacitus".to_owned());

        let mut eventi = self.collega_sessione_dispositivo(&tacitus_id, &device_id, &sessione);
        eventi.push(EventoRelay::Consegna {
            sessione: sessione.clone(),
            evento: EventoSessione::AutenticazioneCompletata {
                nickname,
                tacitus_id: tacitus_id.clone(),
            },
        });
        let ora = Self::ora_unix_corrente();
        eventi.extend(self.snapshot_relazioni(&tacitus_id, &sessione));
        eventi.extend(self.snapshot_richieste_contatto(&tacitus_id, &sessione, ora));
        eventi.extend(self.snapshot_inviti_gruppo_escludendo(
            &tacitus_id,
            &sessione,
            &HashSet::<(GroupId, u64)>::new(),
        ));
        eventi.push(EventoRelay::Consegna {
            sessione,
            evento: EventoSessione::CodaOfflineDrenata,
        });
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
        let identita_bloccate: Vec<_> = nuovi_blocchi
            .iter()
            .map(|blocco| blocco.verso.clone())
            .collect();
        self.blocchi.retain(|blocco| &blocco.da != identita);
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
        let da_rimuovere: Vec<_> = self
            .relazioni
            .iter()
            .filter(|relazione| {
                relazione
                    .altra(identita)
                    .is_some_and(|altra| self.esiste_blocco(identita, altra))
            })
            .cloned()
            .collect();
        let mut eventi = Vec::new();
        eventi.extend(self.rimuovi_inviti_gruppo_bloccati_per_identita(identita, esito_coda));
        for relazione in da_rimuovere {
            let Some(altra) = relazione.altra(identita).cloned() else {
                continue;
            };
            self.relazioni.remove(&relazione);
            self.relazioni_offline_capable.remove(&relazione);
            if let Some(archivio) = self.archivio.as_ref()
                && archivio.rimuovi_relazione(identita, &altra).is_err()
            {
                tracing::warn!(evento = "errore_archivio_rimuovi_relazione_blocco");
            }
            self.rimuovi_intenti_reciproci(identita, &altra);
            if let Ok(sessione) = self.sessione_attiva(&altra) {
                eventi.push(EventoRelay::Consegna {
                    sessione: sessione.clone(),
                    evento: EventoSessione::RelazioneTerminata {
                        tacitus_id: identita.clone(),
                    },
                });
            }
        }
        eventi
    }

    fn snapshot_relazioni(&self, identita: &TacitusId, sessione: &SessionId) -> Vec<EventoRelay> {
        let mut peers: Vec<&TacitusId> = self
            .relazioni
            .iter()
            .filter_map(|relazione| relazione.altra(identita))
            .collect();
        peers.sort();
        let mut eventi = Vec::new();
        for altra_id in peers {
            if let Some(altra) = self.identita.get(altra_id) {
                eventi.push(EventoRelay::Consegna {
                    sessione: sessione.clone(),
                    evento: EventoSessione::RelazioneStabilita {
                        tacitus_id: altra_id.clone(),
                        nickname: altra.identita.nickname().to_owned(),
                        presenza: altra.sessione.presenza(),
                        peer_features: altra.features.clone(),
                    },
                });
                if let StatoSessione::Attiva(altra_sessione) = &altra.sessione {
                    eventi.push(EventoRelay::Consegna {
                        sessione: altra_sessione.clone(),
                        evento: EventoSessione::PresenzaCambiata {
                            tacitus_id: identita.clone(),
                            presenza: Presenza::Online,
                        },
                    });
                }
            } else {
                let rel =
                    crate::domain::relazioni::Relazione::new(identita.clone(), altra_id.clone());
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
