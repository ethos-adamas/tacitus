use crate::{
    application::relay::{ErroreRelay, EventoRelay, EventoSessione},
    domain::{
        dispositivi::DeviceId,
        gruppi::{GroupId, MASSIME_REVOCHE_PER_GRUPPO, RevocaGruppo, documento_da_identita},
        identita::TacitusId,
        sessioni::SessionId,
    },
};

use super::{
    super::{EsitoCodaRelay, Relay},
    ComandoRimozioneMembroGruppo,
};

impl Relay {
    pub(in crate::application::relay::stato) fn rimuovi_membro_gruppo(
        &mut self,
        comando: ComandoRimozioneMembroGruppo,
        esito_coda: &mut EsitoCodaRelay,
    ) -> Result<Vec<EventoRelay>, ErroreRelay> {
        let ComandoRimozioneMembroGruppo {
            sessione,
            richiesta,
            group_id,
            destinatario,
            epoca,
            firma,
        } = comando;
        let mittente = self.identita_della_sessione(&sessione)?.clone();
        let identita_mittente = self
            .identita
            .get(&mittente)
            .ok_or(ErroreRelay::AutenticazioneFallita)?
            .identita
            .clone();
        let mut revoca = RevocaGruppo::new(destinatario.clone(), epoca, firma)
            .map_err(|_| ErroreRelay::RichiestaNonValida)?;

        if self
            .gruppi_sciolti
            .contains_key(&(group_id.clone(), mittente.clone()))
        {
            return Err(ErroreRelay::GruppoSciolto);
        }

        let creatore_doc = documento_da_identita(&identita_mittente)
            .map_err(|_| ErroreRelay::RichiestaNonValida)?;
        let creatore_id_nick = identita_mittente.identity_nickname().to_owned();
        let (gruppo_nome, aggiorna_revoca, rimuovi_invito, persisti_revoca) = {
            let gruppo = self
                .gruppi
                .get(&group_id)
                .ok_or(ErroreRelay::GruppoNonDisponibile)?;
            if !gruppo.puo_rimuovere(&mittente, &destinatario) {
                return Err(ErroreRelay::RichiestaNonValida);
            }
            if gruppo.creatore_id != mittente {
                revoca = revoca.con_firmatario(Some(mittente.clone()));
            }
            if !revoca.verifica(&group_id, &creatore_doc) {
                return Err(ErroreRelay::RichiestaNonValida);
            }
            if gruppo
                .membri_verificati
                .get(&destinatario)
                .is_some_and(|m| m.epoca > epoca)
            {
                return Err(ErroreRelay::RichiestaNonValida);
            }
            if !gruppo.revoche.contains_key(&destinatario)
                && gruppo.revoche.len() >= MASSIME_REVOCHE_PER_GRUPPO
            {
                return Err(ErroreRelay::CapacitaEsaurita);
            }
            let aggiorna = gruppo
                .revoche
                .get(&destinatario)
                .is_none_or(|esistente| epoca > esistente.epoca());
            let rimuovi_inv = gruppo
                .inviti_pendenti
                .get(&destinatario)
                .is_some_and(|inv| inv.epoca <= epoca);
            let persisti = self.identita_ha_offline_delivery(&mittente)
                || gruppo
                    .membri_verificati
                    .keys()
                    .any(|id| id != &destinatario && self.identita_ha_offline_delivery(id))
                || gruppo.inviti_pendenti.iter().any(|(target_id, inv)| {
                    target_id != &destinatario
                        && self.puo_accodare_invito_offline(&inv.creatore_id, target_id)
                });
            (gruppo.nome.clone(), aggiorna, rimuovi_inv, persisti)
        };

        let ora = self.ora_unix_corrente();
        let mut non_consegnati = vec![];
        if let Some(archivio) = self.archivio.as_ref() {
            if rimuovi_invito
                && archivio
                    .rimuovi_invito_gruppo(&group_id, &destinatario)
                    .is_err()
            {
                tracing::warn!(evento = "errore_archivio_rimuovi_invito_revoca");
                return Err(ErroreRelay::ServizioNonDisponibile);
            }
            if aggiorna_revoca
                && persisti_revoca
                && (archivio
                    .salva_gruppo_completo(
                        &group_id,
                        &gruppo_nome,
                        &mittente,
                        Some(&creatore_id_nick),
                        ora,
                    )
                    .is_err()
                    || archivio
                        .salva_revoca_gruppo(&group_id, &revoca, ora)
                        .is_err())
            {
                tracing::warn!(evento = "errore_archivio_salva_revoca_gruppo");
                return Err(ErroreRelay::ServizioNonDisponibile);
            }
            non_consegnati = archivio
                .rimuovi_membro_gruppo(&group_id, &destinatario)
                .map_err(|_| ErroreRelay::ServizioNonDisponibile)?;
        }

        let mut altri_verificati: Vec<TacitusId> = {
            let gruppo = self
                .gruppi
                .get_mut(&group_id)
                .ok_or(ErroreRelay::GruppoNonDisponibile)?;
            gruppo.sessioni_online.remove(&destinatario);
            gruppo.membri_verificati.remove(&destinatario);
            gruppo.firme_membri.remove(&destinatario);
            if rimuovi_invito {
                gruppo.inviti_pendenti.remove(&destinatario);
            }
            if aggiorna_revoca {
                gruppo.revoche.insert(destinatario.clone(), revoca.clone());
            }
            gruppo
                .membri_verificati
                .keys()
                .filter(|id| *id != &mittente)
                .cloned()
                .collect()
        };
        if rimuovi_invito {
            self.rimuovi_invito_accodato_con_esito(&destinatario, &group_id, esito_coda);
        }
        let eventi_chiamata_uscita =
            self.rimuovi_identita_da_chiamata_gruppo(&group_id, &destinatario);
        altri_verificati.sort();
        self.sincronizza_indice_gruppo_per_identita(&destinatario, &group_id);

        let mut eventi = vec![EventoRelay::Consegna {
            sessione: sessione.clone(),
            evento: EventoSessione::MembroGruppoRimosso {
                richiesta: Some(richiesta),
                group_id: group_id.clone(),
                revoca: revoca.clone(),
            },
        }];
        eventi.extend(eventi_chiamata_uscita);
        self.annulla_inviti_emittente(
            &group_id,
            &destinatario,
            &non_consegnati,
            &mut eventi,
            esito_coda,
        );

        for attiva in self.tutte_sessioni_attive_identita(&mittente) {
            if attiva != sessione {
                eventi.push(EventoRelay::Consegna {
                    sessione: attiva,
                    evento: EventoSessione::MembroGruppoRimosso {
                        richiesta: None,
                        group_id: group_id.clone(),
                        revoca: revoca.clone(),
                    },
                });
            }
        }

        for peer_id in altri_verificati {
            self.consegna_o_accoda_gruppo(
                &mittente,
                &peer_id,
                EventoSessione::MembroGruppoRimosso {
                    richiesta: None,
                    group_id: group_id.clone(),
                    revoca: revoca.clone(),
                },
                ora,
                &mut eventi,
                esito_coda,
            );
        }

        if destinatario != mittente {
            self.consegna_o_accoda_gruppo(
                &mittente,
                &destinatario,
                EventoSessione::MembroGruppoRimosso {
                    richiesta: None,
                    group_id,
                    revoca,
                },
                ora,
                &mut eventi,
                esito_coda,
            );
        }

        Ok(eventi)
    }

    pub(in crate::application::relay::stato) fn disconnetti_sessione_da_gruppi(
        &mut self,
        identita: &TacitusId,
        device_id: &DeviceId,
        sessione: &SessionId,
    ) -> Vec<EventoRelay> {
        let mut notifiche = Vec::new();
        let mut da_controllare = Vec::new();
        let gruppi_candidati: Vec<GroupId> = self
            .gruppi_per_identita
            .get(identita)
            .map(|set| set.iter().cloned().collect())
            .unwrap_or_default();
        for group_id in gruppi_candidati {
            let Some(gruppo) = self.gruppi.get_mut(&group_id) else {
                continue;
            };
            let rimosso = gruppo.sessioni_online.get_mut(identita).and_then(|devs| {
                if devs.get(device_id).is_some_and(|s| &s.sessione == sessione) {
                    devs.remove(device_id);
                    Some(devs.is_empty())
                } else {
                    None
                }
            });
            if let Some(vuota) = rimosso {
                if vuota {
                    gruppo.sessioni_online.remove(identita);
                }
                da_controllare.push(group_id.clone());
                let device_ids = Self::gruppo_device_ids_ordinati(gruppo, identita);
                let rimane_online = !device_ids.is_empty();
                for (_, _, peer_session) in Self::gruppo_sessioni_tutte(gruppo) {
                    if peer_session != *sessione {
                        notifiche.push((
                            group_id.clone(),
                            peer_session,
                            rimane_online,
                            device_ids.clone(),
                        ));
                    }
                }
            }
        }
        let mut eventi_chiamata = Vec::new();
        for group_id in &da_controllare {
            eventi_chiamata.extend(self.rimuovi_dispositivo_da_chiamata_gruppo(
                group_id,
                identita,
                device_id,
                Some(sessione),
            ));
        }
        for group_id in da_controllare {
            self.sincronizza_indice_gruppo_per_identita(identita, &group_id);
            self.rimuovi_gruppo_se_inattivo(&group_id);
        }
        let mut eventi: Vec<EventoRelay> = notifiche
            .into_iter()
            .map(
                |(group_id, peer_session, online, device_ids)| EventoRelay::Consegna {
                    sessione: peer_session,
                    evento: EventoSessione::MembroGruppoOffline {
                        group_id,
                        tacitus_id: identita.clone(),
                        device_id: Some(device_id.clone()),
                        online,
                        device_ids,
                    },
                },
            )
            .collect();
        eventi.extend(eventi_chiamata);
        eventi
    }

    pub(in crate::application::relay::stato) fn rimuovi_membro_non_offline_da_gruppi(
        &mut self,
        identita: &TacitusId,
    ) {
        let group_ids: Vec<GroupId> = self
            .gruppi_per_identita
            .get(identita)
            .map(|set| set.iter().cloned().collect())
            .unwrap_or_default();
        for group_id in group_ids {
            if let Some(gruppo) = self.gruppi.get_mut(&group_id)
                && gruppo.membri_verificati.remove(identita).is_some()
            {
                gruppo.firme_membri.remove(identita);
                if let Some(archivio) = self.archivio.as_ref()
                    && archivio.rimuovi_membro_gruppo(&group_id, identita).is_err()
                {
                    tracing::warn!(evento = "errore_archivio_rimuovi_membro_scadenza");
                }
            }
            self.sincronizza_indice_gruppo_per_identita(identita, &group_id);
        }
    }
}
