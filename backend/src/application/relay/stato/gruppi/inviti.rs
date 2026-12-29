use std::collections::{HashMap, HashSet};

use crate::{
    application::{
        ports::archivio_relay::{InvitoGruppoPersistito, MembroGruppoPersistito},
        relay::{ErroreRelay, EventoRelay, EventoSessione},
    },
    domain::{
        gruppi::{
            GroupId, MASSIMI_GRUPPI_IN_MEMORIA, MASSIMO_GRUPPI_PER_IDENTITA,
            MASSIMO_INVITI_PER_GRUPPO, MASSIMO_MEMBRI_PER_GRUPPO, MembroGruppoOnline,
            documento_creatore_atteso, verifica_certificato_membro,
        },
        identita::TacitusId,
        relay::RichiestaId,
        sessioni::SessionId,
    },
};

use super::{
    super::{
        EsitoCodaRelay, GruppoAttivo, InvitoGruppoPendente, Relay, RichiestaAccodamentoOffline,
        SessioneMembroGruppo,
    },
    ComandoInvioInvitoGruppo,
};

impl Relay {
    // Il cambio di ruolo o l'uscita e la pulizia della coda sono già stati confermati da SQLite.
    pub(super) fn annulla_inviti_emittente(
        &mut self,
        group_id: &GroupId,
        emittente: &TacitusId,
        non_consegnati: &[TacitusId],
        eventi: &mut Vec<EventoRelay>,
        esito_coda: &mut EsitoCodaRelay,
    ) {
        esito_coda.queue_changed |= !non_consegnati.is_empty();
        let Some(gruppo) = self.gruppi.get_mut(group_id) else {
            return;
        };
        let mut annullati = Vec::new();
        gruppo.inviti_pendenti.retain(|id, invito| {
            if &invito.creatore_id != emittente {
                return true;
            }
            annullati.push(id.clone());
            false
        });
        let ora = self.ora_unix_corrente();
        for target in annullati {
            self.sincronizza_indice_gruppo_per_identita(&target, group_id);
            let annullamento = EventoSessione::InvitoGruppoAnnullato {
                richiesta: None,
                group_id: group_id.clone(),
                destinatario: target.clone(),
            };
            for sessione in self.tutte_sessioni_attive_identita(emittente) {
                eventi.push(EventoRelay::Consegna {
                    sessione,
                    evento: annullamento.clone(),
                });
            }
            if !non_consegnati.contains(&target) || self.identita_online(&target) {
                self.consegna_o_accoda_gruppo(
                    emittente,
                    &target,
                    annullamento,
                    ora,
                    eventi,
                    esito_coda,
                );
            }
        }
    }

    pub(in crate::application::relay::stato) fn invia_invito_gruppo(
        &mut self,
        comando: ComandoInvioInvitoGruppo,
        esito_coda: &mut EsitoCodaRelay,
    ) -> Result<Vec<EventoRelay>, ErroreRelay> {
        let ComandoInvioInvitoGruppo {
            sessione,
            richiesta,
            group_id,
            nome,
            destinatario,
            creatore_nickname,
            creatore_identity_nickname,
            creatore_chiave_pubblica,
            epoca,
            firma,
        } = comando;
        let mittente = self.identita_della_sessione(&sessione)?.clone();
        if destinatario == mittente || epoca == 0 {
            return Err(ErroreRelay::RichiestaNonValida);
        }
        let creatore_id_nick = creatore_identity_nickname
            .as_deref()
            .or_else(|| {
                self.gruppi
                    .get(&group_id)
                    .filter(|g| g.creatore_id == mittente)
                    .and_then(|g| g.creatore_identity_nickname.as_deref())
            })
            .unwrap_or(creatore_nickname.as_str());
        let creatore_doc =
            documento_creatore_atteso(&mittente, creatore_id_nick, &creatore_chiave_pubblica)
                .map_err(|_| ErroreRelay::RichiestaNonValida)?;
        if !verifica_certificato_membro(
            &group_id,
            &creatore_doc,
            &destinatario,
            epoca,
            &nome,
            &firma,
        ) {
            return Err(ErroreRelay::RichiestaNonValida);
        }

        if self.gruppi_sciolti.keys().any(|(gid, _)| gid == &group_id) {
            return Err(ErroreRelay::GruppoSciolto);
        }

        if let Some(gruppo) = self.gruppi.get(&group_id) {
            if !gruppo.puo_gestire_membri(&mittente)
                || gruppo.nome != nome
                || gruppo
                    .ultimo_ruolo(&destinatario)
                    .is_some_and(|m| m.epoca_membro >= epoca)
                || gruppo
                    .inviti_pendenti
                    .get(&destinatario)
                    .is_some_and(|inv| inv.creatore_id != mittente)
            {
                return Err(ErroreRelay::RichiestaNonValida);
            }
            if self.esiste_blocco(&mittente, &destinatario)
                || self.esiste_blocco(&gruppo.creatore_id, &destinatario)
                || self.esiste_blocco(gruppo.proprietario(), &destinatario)
            {
                return Err(ErroreRelay::ContattoNonDisponibile);
            }
            if gruppo.membri_verificati.contains_key(&destinatario) {
                return Err(ErroreRelay::RichiestaNonValida);
            }
            if gruppo
                .revoche
                .get(&destinatario)
                .is_some_and(|r| r.epoca() >= epoca)
            {
                return Err(ErroreRelay::MembroGruppoRevocato);
            }
            if gruppo
                .inviti_pendenti
                .get(&destinatario)
                .is_some_and(|inv| inv.epoca > epoca)
            {
                return Err(ErroreRelay::RichiestaNonValida);
            }
            if !Self::identita_partecipa_al_gruppo(gruppo, &mittente)
                && self.conteggio_gruppi_attivi(&mittente) >= MASSIMO_GRUPPI_PER_IDENTITA
            {
                return Err(ErroreRelay::TroppiGruppi);
            }
            if !gruppo.inviti_pendenti.contains_key(&destinatario)
                && gruppo.inviti_pendenti.len() >= MASSIMO_INVITI_PER_GRUPPO
            {
                return Err(ErroreRelay::TroppiGruppi);
            }
        } else {
            if self.esiste_blocco(&mittente, &destinatario) {
                return Err(ErroreRelay::ContattoNonDisponibile);
            }
            if self.conteggio_gruppi_attivi(&mittente) >= MASSIMO_GRUPPI_PER_IDENTITA {
                return Err(ErroreRelay::TroppiGruppi);
            }
            if self.gruppi.len() >= MASSIMI_GRUPPI_IN_MEMORIA {
                return Err(ErroreRelay::CapacitaEsaurita);
            }
        }

        let ora = self.ora_unix_corrente();
        let creatore_identity_nick = creatore_doc.nickname().to_owned();
        let nickname_canonico = self
            .identita
            .get(&mittente)
            .map(|r| r.identita.nickname().to_owned())
            .unwrap_or_else(|| creatore_identity_nick.clone());
        let evento_invito = EventoSessione::InvitoGruppoRicevuto {
            group_id: group_id.clone(),
            nome: nome.clone(),
            creatore_id: mittente.clone(),
            fondatore_id: self
                .gruppi
                .get(&group_id)
                .filter(|g| g.creatore_id != mittente)
                .map(|g| g.creatore_id.clone()),
            creatore_nickname: nickname_canonico.clone(),
            creatore_identity_nickname: Some(creatore_identity_nick.clone()),
            creatore_chiave_pubblica: creatore_chiave_pubblica.clone(),
            epoca,
            firma: firma.clone(),
        };

        let persisti_invito = self.puo_accodare_invito_offline(&mittente, &destinatario);
        let invito_stessa_epoca_gia_presente = self
            .gruppi
            .get(&group_id)
            .and_then(|gruppo| gruppo.inviti_pendenti.get(&destinatario))
            .is_some_and(|inv| inv.epoca == epoca);
        let mut eventi_consegna = Vec::new();
        let sessioni_target = self.tutte_sessioni_attive_identita(&destinatario);
        if !sessioni_target.is_empty() {
            for sessione_target in sessioni_target {
                eventi_consegna.push(EventoRelay::Consegna {
                    sessione: sessione_target,
                    evento: evento_invito.clone(),
                });
            }
        } else if persisti_invito && !invito_stessa_epoca_gia_presente {
            self.accoda_evento_offline(
                RichiestaAccodamentoOffline {
                    destinatario: &destinatario,
                    target_device_id: None,
                    evento: &evento_invito,
                    ora,
                    notifica_push: true,
                },
                &mut eventi_consegna,
                esito_coda,
            )?;
        }

        if persisti_invito
            && let Some(archivio) = self.archivio.as_ref()
            && (archivio
                .salva_gruppo_completo(
                    &group_id,
                    &nome,
                    &mittente,
                    Some(&creatore_identity_nick),
                    ora,
                )
                .is_err()
                || archivio
                    .salva_invito_gruppo(
                        &InvitoGruppoPersistito {
                            group_id: group_id.clone(),
                            nome: nome.clone(),
                            creatore_id: mittente.clone(),
                            creatore_nickname: nickname_canonico.clone(),
                            creatore_identity_nickname: creatore_identity_nick.clone(),
                            creatore_chiave_pubblica: creatore_chiave_pubblica.clone(),
                            destinatario: destinatario.clone(),
                            epoca,
                            firma: firma.clone(),
                        },
                        ora,
                    )
                    .is_err())
        {
            tracing::warn!(evento = "errore_archivio_salva_invito_gruppo");
            return Err(ErroreRelay::ServizioNonDisponibile);
        }

        let invito = InvitoGruppoPendente {
            nome: nome.clone(),
            creatore_id: mittente.clone(),
            creatore_nickname: nickname_canonico,
            creatore_identity_nickname: creatore_identity_nick.clone(),
            creatore_chiave_pubblica,
            epoca,
            firma,
        };

        let gruppo = self
            .gruppi
            .entry(group_id.clone())
            .or_insert_with(|| GruppoAttivo {
                group_id: group_id.clone(),
                nome,
                creatore_id: mittente.clone(),
                creatore_identity_nickname: Some(creatore_identity_nick.clone()),
                sessioni_online: HashMap::new(),
                ruoli: Vec::new(),
                firme_membri: HashMap::new(),
                membri_verificati: HashMap::new(),
                inviti_pendenti: HashMap::new(),
                revoche: HashMap::new(),
            });
        if gruppo.creatore_identity_nickname.is_none() && gruppo.creatore_id == mittente {
            gruppo.creatore_identity_nickname = Some(creatore_identity_nick);
        }
        gruppo.inviti_pendenti.insert(destinatario.clone(), invito);
        self.sincronizza_indice_gruppo_per_identita(&mittente, &group_id);
        self.sincronizza_indice_gruppo_per_identita(&destinatario, &group_id);

        let mut eventi = vec![EventoRelay::Consegna {
            sessione,
            evento: EventoSessione::InvitoGruppoInviato {
                richiesta,
                group_id,
                destinatario,
            },
        }];
        eventi.extend(eventi_consegna);
        Ok(eventi)
    }

    pub(in crate::application::relay::stato) fn annulla_invito_gruppo(
        &mut self,
        sessione: &SessionId,
        richiesta: RichiestaId,
        group_id: GroupId,
        destinatario: TacitusId,
        esito_coda: &mut EsitoCodaRelay,
    ) -> Result<Vec<EventoRelay>, ErroreRelay> {
        let mittente = self.identita_della_sessione(sessione)?.clone();
        if self.gruppi_sciolti.keys().any(|(gid, _)| gid == &group_id) {
            return Err(ErroreRelay::GruppoSciolto);
        }
        {
            let gruppo = self
                .gruppi
                .get(&group_id)
                .ok_or(ErroreRelay::GruppoNonDisponibile)?;
            if !gruppo.puo_gestire_membri(&mittente) {
                return Err(ErroreRelay::RichiestaNonValida);
            }
            if !gruppo.inviti_pendenti.contains_key(&destinatario) {
                return Err(ErroreRelay::GruppoNonDisponibile);
            }
        }
        if let Some(archivio) = self.archivio.as_ref()
            && archivio
                .rimuovi_invito_gruppo(&group_id, &destinatario)
                .is_err()
        {
            tracing::warn!(evento = "errore_archivio_rimuovi_invito_gruppo");
            return Err(ErroreRelay::ServizioNonDisponibile);
        }
        if let Some(gruppo) = self.gruppi.get_mut(&group_id) {
            gruppo.inviti_pendenti.remove(&destinatario);
        }
        self.sincronizza_indice_gruppo_per_identita(&destinatario, &group_id);
        self.rimuovi_gruppo_se_inattivo(&group_id);

        let ora = self.ora_unix_corrente();
        let mut eventi = vec![EventoRelay::Consegna {
            sessione: sessione.clone(),
            evento: EventoSessione::InvitoGruppoAnnullato {
                richiesta: Some(richiesta),
                group_id: group_id.clone(),
                destinatario: destinatario.clone(),
            },
        }];
        self.notifica_annullamento_invito(
            &mittente,
            &destinatario,
            &group_id,
            ora,
            &mut eventi,
            esito_coda,
        );
        Ok(eventi)
    }

    pub(in crate::application::relay::stato) fn rispondi_invito_gruppo(
        &mut self,
        sessione: &SessionId,
        richiesta: RichiestaId,
        group_id: GroupId,
        accettato: bool,
        esito_coda: &mut EsitoCodaRelay,
    ) -> Result<Vec<EventoRelay>, ErroreRelay> {
        let mittente = self.identita_della_sessione(sessione)?.clone();
        let device_id = self.device_id_della_sessione(sessione);

        let (creatore_id, invito) = {
            let gruppo = self.gruppo_attivo(&group_id)?;
            let invito = gruppo
                .inviti_pendenti
                .get(&mittente)
                .cloned()
                .ok_or(ErroreRelay::GruppoNonDisponibile)?;
            (gruppo.creatore_id.clone(), invito)
        };

        let gruppo = self.gruppo_attivo(&group_id)?;
        if self.esiste_blocco(&invito.creatore_id, &mittente)
            || self.esiste_blocco(&creatore_id, &mittente)
            || self.esiste_blocco(gruppo.proprietario(), &mittente)
            || !gruppo.puo_gestire_membri(&invito.creatore_id)
        {
            if let Some(gruppo) = self.gruppi.get_mut(&group_id) {
                gruppo.inviti_pendenti.remove(&mittente);
            }
            if let Some(archivio) = self.archivio.as_ref()
                && archivio
                    .rimuovi_invito_gruppo(&group_id, &mittente)
                    .is_err()
            {
                tracing::warn!(evento = "errore_archivio_rimuovi_invito_bloccato");
            }
            self.sincronizza_indice_gruppo_per_identita(&mittente, &group_id);
            self.rimuovi_gruppo_se_inattivo(&group_id);
            return Err(ErroreRelay::ContattoNonDisponibile);
        }

        let ora = self.ora_unix_corrente();

        if !accettato {
            if let Some(archivio) = self.archivio.as_ref()
                && archivio
                    .rimuovi_invito_gruppo(&group_id, &mittente)
                    .is_err()
            {
                tracing::warn!(evento = "errore_archivio_rimuovi_invito_rifiuto");
                return Err(ErroreRelay::ServizioNonDisponibile);
            }
            if let Some(gruppo) = self.gruppi.get_mut(&group_id) {
                gruppo.inviti_pendenti.remove(&mittente);
            }
            self.sincronizza_indice_gruppo_per_identita(&mittente, &group_id);
            self.rimuovi_gruppo_se_inattivo(&group_id);

            let mut eventi = vec![EventoRelay::Consegna {
                sessione: sessione.clone(),
                evento: EventoSessione::InvitoGruppoRifiutato {
                    richiesta: Some(richiesta),
                    group_id: group_id.clone(),
                    destinatario: mittente.clone(),
                },
            }];
            for attiva in self.tutte_sessioni_attive_identita(&mittente) {
                if attiva != *sessione {
                    eventi.push(EventoRelay::Consegna {
                        sessione: attiva,
                        evento: EventoSessione::InvitoGruppoRifiutato {
                            richiesta: None,
                            group_id: group_id.clone(),
                            destinatario: mittente.clone(),
                        },
                    });
                }
            }
            self.consegna_o_accoda_gruppo(
                &mittente,
                &invito.creatore_id,
                EventoSessione::InvitoGruppoRifiutato {
                    richiesta: None,
                    group_id,
                    destinatario: mittente.clone(),
                },
                ora,
                &mut eventi,
                esito_coda,
            );
            return Ok(eventi);
        }

        let (epoca_effettiva, gruppo_nome) = {
            let gruppo = self
                .gruppi
                .get(&group_id)
                .ok_or(ErroreRelay::GruppoNonDisponibile)?;
            if gruppo
                .revoche
                .get(&mittente)
                .is_some_and(|r| r.epoca() >= invito.epoca)
            {
                if let Some(archivio) = self.archivio.as_ref()
                    && archivio
                        .rimuovi_invito_gruppo(&group_id, &mittente)
                        .is_err()
                {
                    tracing::warn!(evento = "errore_archivio_rimuovi_invito_revocato");
                }
                if let Some(gruppo) = self.gruppi.get_mut(&group_id) {
                    gruppo.inviti_pendenti.remove(&mittente);
                }
                self.sincronizza_indice_gruppo_per_identita(&mittente, &group_id);
                self.rimuovi_gruppo_se_inattivo(&group_id);
                return Err(ErroreRelay::MembroGruppoRevocato);
            }
            if !Self::identita_partecipa_al_gruppo(gruppo, &mittente)
                && self.conteggio_gruppi_attivi(&mittente) >= MASSIMO_GRUPPI_PER_IDENTITA
            {
                return Err(ErroreRelay::TroppiGruppi);
            }
            if !gruppo.membri_verificati.contains_key(&mittente)
                && gruppo.membri_verificati.len() >= MASSIMO_MEMBRI_PER_GRUPPO
            {
                return Err(ErroreRelay::GruppoNonDisponibile);
            }
            let epoca_effettiva = gruppo
                .membri_verificati
                .get(&mittente)
                .map_or(invito.epoca, |esistente| esistente.epoca.max(invito.epoca));
            (epoca_effettiva, gruppo.nome.clone())
        };

        let nickname = self
            .identita
            .get(&mittente)
            .ok_or(ErroreRelay::AutenticazioneFallita)?
            .identita
            .nickname()
            .to_owned();
        let ha_offline = self.identita_ha_offline_delivery(&mittente);

        let gruppo_creatore_id_nick = self
            .gruppi
            .get(&group_id)
            .and_then(|gruppo| gruppo.creatore_identity_nickname.clone())
            .unwrap_or_else(|| invito.creatore_identity_nickname.clone());

        if let Some(archivio) = self.archivio.as_ref() {
            if archivio
                .rimuovi_invito_gruppo(&group_id, &mittente)
                .is_err()
            {
                tracing::warn!(evento = "errore_archivio_rimuovi_invito_accettato");
                return Err(ErroreRelay::ServizioNonDisponibile);
            }
            if ha_offline
                && (archivio
                    .salva_gruppo_completo(
                        &group_id,
                        &gruppo_nome,
                        &creatore_id,
                        Some(&gruppo_creatore_id_nick),
                        ora,
                    )
                    .is_err()
                    || archivio
                        .salva_membro_gruppo(
                            &group_id,
                            &MembroGruppoPersistito {
                                tacitus_id: mittente.clone(),
                                nickname: nickname.clone(),
                                epoca: epoca_effettiva,
                                firma: invito.firma.clone(),
                            },
                            ora,
                        )
                        .is_err())
            {
                tracing::warn!(evento = "errore_archivio_salva_membro_accettato");
                return Err(ErroreRelay::ServizioNonDisponibile);
            }
        }

        let connected_seq = self.alloc_seq();
        let gruppo = self
            .gruppi
            .get_mut(&group_id)
            .ok_or(ErroreRelay::GruppoNonDisponibile)?;
        gruppo.inviti_pendenti.remove(&mittente);
        if gruppo.creatore_identity_nickname.is_none() {
            gruppo.creatore_identity_nickname = Some(gruppo_creatore_id_nick);
        }
        gruppo.firme_membri.insert(mittente.clone(), invito.firma);
        let device_era_gia_online = gruppo
            .sessioni_online
            .get(&mittente)
            .is_some_and(|devs| devs.contains_key(&device_id));
        let membro = MembroGruppoOnline {
            tacitus_id: mittente.clone(),
            nickname: nickname.clone(),
            epoca: epoca_effettiva,
        };
        gruppo
            .sessioni_online
            .entry(mittente.clone())
            .or_default()
            .insert(
                device_id.clone(),
                SessioneMembroGruppo {
                    sessione: sessione.clone(),
                    device_id: device_id.clone(),
                    nickname,
                    connected_seq,
                },
            );
        gruppo
            .membri_verificati
            .insert(mittente.clone(), membro.clone());

        let nome = gruppo.nome.clone();
        let stato_membri = Self::membri_stato_ordinati(gruppo);
        let tutte_revoche = Self::revoche_ordinate(gruppo);
        let totale_revoche = (tutte_revoche.len()
            > crate::domain::gruppi::MAX_GROUP_REVOCATIONS_PER_FRAME)
            .then_some(tutte_revoche.len());
        let stato_revoche = tutte_revoche
            .into_iter()
            .take(crate::domain::gruppi::MAX_GROUP_REVOCATIONS_PER_FRAME)
            .collect();
        let device_ids_mittente = Self::gruppo_device_ids_ordinati(gruppo, &mittente);
        let altre_sessioni_online: Vec<SessionId> = Self::gruppo_sessioni_tutte(gruppo)
            .into_iter()
            .filter_map(|(_, _, s)| (s != *sessione).then_some(s))
            .collect();
        self.sincronizza_indice_gruppo_per_identita(&mittente, &group_id);

        let mut eventi = self.sincronizza_ruoli(sessione, &group_id);
        eventi.push(EventoRelay::Consegna {
            sessione: sessione.clone(),
            evento: EventoSessione::StatoGruppo {
                revisione_ruoli: self.gruppi[&group_id].ruoli.len(),
                richiesta,
                group_id: group_id.clone(),
                nome,
                creatore_id: invito.creatore_id.clone(),
                membri: stato_membri,
                revoche: stato_revoche,
                totale_revoche,
            },
        });

        let partecipanti_chiamata = self.partecipanti_chiamata_gruppo(&group_id);
        if !partecipanti_chiamata.is_empty() {
            eventi.push(EventoRelay::Consegna {
                sessione: sessione.clone(),
                evento: EventoSessione::StatoChiamataGruppo {
                    richiesta: None,
                    group_id: group_id.clone(),
                    partecipanti: partecipanti_chiamata,
                },
            });
        }

        self.consegna_o_accoda_gruppo(
            &mittente,
            &invito.creatore_id,
            EventoSessione::InvitoGruppoAccettato {
                group_id: group_id.clone(),
                destinatario: mittente.clone(),
                epoca: epoca_effettiva,
            },
            ora,
            &mut eventi,
            esito_coda,
        );

        if !device_era_gia_online {
            for sessione_peer in altre_sessioni_online {
                eventi.push(EventoRelay::Consegna {
                    sessione: sessione_peer,
                    evento: EventoSessione::MembroGruppoOnline {
                        group_id: group_id.clone(),
                        membro: membro.clone(),
                        device_id: Some(device_id.clone()),
                        device_ids: device_ids_mittente.clone(),
                    },
                });
            }
        }

        Ok(eventi)
    }

    pub(in crate::application::relay::stato) fn rimuovi_inviti_gruppo_creatore(
        &mut self,
        creatore: &TacitusId,
        esito_coda: &mut EsitoCodaRelay,
    ) -> Vec<EventoRelay> {
        let mut annullamenti = Vec::new();
        let gruppi_candidati: Vec<GroupId> = self
            .gruppi_per_identita
            .get(creatore)
            .map(|set| set.iter().cloned().collect())
            .unwrap_or_default();
        for group_id in gruppi_candidati {
            let Some(gruppo) = self.gruppi.get_mut(&group_id) else {
                continue;
            };
            let targets: Vec<_> = gruppo
                .inviti_pendenti
                .iter()
                .filter(|(_, inv)| &inv.creatore_id == creatore)
                .map(|(id, _)| id.clone())
                .collect();
            for target_id in targets {
                gruppo.inviti_pendenti.remove(&target_id);
                if let Some(archivio) = self.archivio.as_ref()
                    && archivio
                        .rimuovi_invito_gruppo(&gruppo.group_id, &target_id)
                        .is_err()
                {
                    tracing::warn!(evento = "errore_archivio_rimuovi_invito_scadenza");
                }
                annullamenti.push((gruppo.group_id.clone(), target_id));
            }
        }
        for (group_id, target_id) in &annullamenti {
            self.rimuovi_invito_accodato_con_esito(target_id, group_id, esito_coda);
            self.sincronizza_indice_gruppo_per_identita(target_id, group_id);
        }
        annullamenti
            .into_iter()
            .flat_map(|(group_id, target_id)| {
                self.tutte_sessioni_attive_identita(&target_id)
                    .into_iter()
                    .map(move |sessione| EventoRelay::Consegna {
                        sessione,
                        evento: EventoSessione::InvitoGruppoAnnullato {
                            richiesta: None,
                            group_id: group_id.clone(),
                            destinatario: target_id.clone(),
                        },
                    })
            })
            .collect()
    }

    pub(in crate::application::relay::stato) fn rimuovi_inviti_gruppo_bloccati_per_identita(
        &mut self,
        identita: &TacitusId,
        esito_coda: &mut EsitoCodaRelay,
    ) -> Vec<EventoRelay> {
        let gruppi_candidati: Vec<GroupId> = self
            .gruppi_per_identita
            .get(identita)
            .map(|set| set.iter().cloned().collect())
            .unwrap_or_default();
        let blocchi_per_autore = &self.blocchi_per_autore;
        let mut annullati_per_target = Vec::new();
        let mut gruppi_toccati = Vec::new();
        let mut target_rimossi = Vec::new();
        for group_id in gruppi_candidati {
            let Some(gruppo) = self.gruppi.get_mut(&group_id) else {
                continue;
            };
            let mut da_rimuovere = Vec::new();
            for (target_id, invito) in &gruppo.inviti_pendenti {
                if [
                    &gruppo.creatore_id,
                    &invito.creatore_id,
                    gruppo.proprietario(),
                ]
                .iter()
                .any(|id| {
                    (*id == identita || target_id == identita)
                        && Self::esiste_blocco_in_mappa(blocchi_per_autore, id, target_id)
                }) {
                    da_rimuovere.push(target_id.clone());
                }
            }
            if !da_rimuovere.is_empty() {
                gruppi_toccati.push(gruppo.group_id.clone());
                for target_id in da_rimuovere {
                    gruppo.inviti_pendenti.remove(&target_id);
                    if let Some(archivio) = self.archivio.as_ref()
                        && archivio
                            .rimuovi_invito_gruppo(&gruppo.group_id, &target_id)
                            .is_err()
                    {
                        tracing::warn!(evento = "errore_archivio_rimuovi_invito_blocco");
                    }
                    target_rimossi.push((target_id.clone(), gruppo.group_id.clone()));
                    if &target_id != identita {
                        annullati_per_target.push((gruppo.group_id.clone(), target_id));
                    }
                }
            }
        }
        for (target_id, group_id) in target_rimossi {
            self.rimuovi_invito_accodato_con_esito(&target_id, &group_id, esito_coda);
            self.sincronizza_indice_gruppo_per_identita(&target_id, &group_id);
        }
        for group_id in gruppi_toccati {
            self.rimuovi_gruppo_se_inattivo(&group_id);
        }
        annullati_per_target
            .into_iter()
            .flat_map(|(group_id, target_id)| {
                self.tutte_sessioni_attive_identita(&target_id)
                    .into_iter()
                    .map(move |sessione| EventoRelay::Consegna {
                        sessione,
                        evento: EventoSessione::InvitoGruppoAnnullato {
                            richiesta: None,
                            group_id: group_id.clone(),
                            destinatario: target_id.clone(),
                        },
                    })
            })
            .collect()
    }

    pub(in crate::application::relay::stato) fn snapshot_inviti_gruppo_escludendo(
        &self,
        identita: &TacitusId,
        sessione: &SessionId,
        escludi: &HashSet<(GroupId, u64)>,
    ) -> Vec<EventoRelay> {
        let Some(group_ids) = self.gruppi_per_identita.get(identita) else {
            return Vec::new();
        };
        let mut con_id: Vec<(GroupId, &InvitoGruppoPendente)> = group_ids
            .iter()
            .filter_map(|gid| {
                let gruppo = self.gruppi.get(gid)?;
                gruppo
                    .inviti_pendenti
                    .get(identita)
                    .filter(|inv| {
                        !escludi.contains(&(gid.clone(), inv.epoca))
                            && gruppo.puo_gestire_membri(&inv.creatore_id)
                            && !self.esiste_blocco(&gruppo.creatore_id, identita)
                            && !self.esiste_blocco(gruppo.proprietario(), identita)
                            && !self.esiste_blocco(&inv.creatore_id, identita)
                    })
                    .map(|inv| (gid.clone(), inv))
            })
            .collect();
        con_id.sort_by(|(a, _), (b, _)| a.cmp(b));
        con_id
            .into_iter()
            .map(|(group_id, invito)| EventoRelay::Consegna {
                sessione: sessione.clone(),
                evento: EventoSessione::InvitoGruppoRicevuto {
                    fondatore_id: self
                        .gruppi
                        .get(&group_id)
                        .filter(|g| g.creatore_id != invito.creatore_id)
                        .map(|g| g.creatore_id.clone()),
                    group_id,
                    nome: invito.nome.clone(),
                    creatore_id: invito.creatore_id.clone(),
                    creatore_nickname: invito.creatore_nickname.clone(),
                    creatore_identity_nickname: Some(invito.creatore_identity_nickname.clone()),
                    creatore_chiave_pubblica: invito.creatore_chiave_pubblica.clone(),
                    epoca: invito.epoca,
                    firma: invito.firma.clone(),
                },
            })
            .collect()
    }
}
