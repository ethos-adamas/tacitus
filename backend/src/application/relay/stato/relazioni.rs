use std::collections::HashSet;

use tacitus_protocol::{CONTACT_REQUEST_POW_BITS, parse_tacitus_id, verify_contact_request_pow};

use crate::{
    application::relay::{ErroreRelay, EsitoRiconnessioni, EventoRelay, EventoSessione},
    domain::{
        dispositivi::DeviceId,
        identita::TacitusId,
        relay::{CorpoCifrato, RichiestaId, TipoPayload},
        relazioni::{
            Blocco, FINESTRA_RATE_LIMIT_RICHIESTE_SECS, IntentoDiContatto,
            MASSIME_RICHIESTE_CONTATTO_ENTRANTI, MASSIME_RICHIESTE_CONTATTO_PER_FINESTRA,
            MASSIME_RICHIESTE_CONTATTO_USCENTI, MASSIMO_BLOCCHI_PER_IDENTITA,
            MASSIMO_INTENTI_RICONNESSIONE, Relazione, RicevutaRiconnessione,
            RispostaRichiestaContatto,
        },
        sessioni::{Presenza, SessionId},
    },
    infrastructure::storage::CONTACT_REQUEST_TTL_SECS,
};

use super::{EsitoCodaRelay, Relay, RichiestaContattoPendente};

enum AzioneRiconnessione {
    Associa(TacitusId),
    Accoda(TacitusId),
}

impl Relay {
    pub(super) fn crea_intento(
        &mut self,
        sessione: &SessionId,
        richiesta: RichiestaId,
        destinatario: TacitusId,
    ) -> Result<Vec<EventoRelay>, ErroreRelay> {
        let mittente = self.identita_della_sessione(sessione)?.clone();
        if mittente == destinatario {
            return Err(ErroreRelay::RichiestaNonValida);
        }
        if self.esiste_blocco(&mittente, &destinatario) {
            return Err(ErroreRelay::ContattoNonDisponibile);
        }
        let relazione = Relazione::new(mittente.clone(), destinatario.clone());
        if self.relazioni.contains(&relazione) {
            return self.snapshot_relazione(sessione, &destinatario);
        }
        let ora = Self::ora_unix_corrente();
        self.pulisci_richieste_contatto_scadute(ora);
        if self
            .richieste_contatto
            .contains_key(&(destinatario.clone(), mittente.clone()))
        {
            return self.stabilisci_relazione_asincrona(&mittente, &destinatario);
        }
        if !self.ha_intento_reciproco_attivo(&destinatario, &mittente) {
            self.conserva_intento(mittente, destinatario.clone())?;
            return Ok(vec![EventoRelay::Consegna {
                sessione: sessione.clone(),
                evento: EventoSessione::IntentoConfermato {
                    richiesta: Some(richiesta),
                    tacitus_id: destinatario,
                },
            }]);
        }
        self.stabilisci_relazione(&mittente, &destinatario)
    }

    pub(super) fn invia_richiesta_contatto(
        &mut self,
        sessione: &SessionId,
        richiesta: RichiestaId,
        destinatario: TacitusId,
        pow_nonce: u64,
    ) -> Result<Vec<EventoRelay>, ErroreRelay> {
        let mittente = self.identita_della_sessione(sessione)?.clone();
        if mittente == destinatario {
            return Err(ErroreRelay::RichiestaNonValida);
        }
        let Ok(from_bytes) = parse_tacitus_id(mittente.as_str()) else {
            return Err(ErroreRelay::RichiestaNonValida);
        };
        let Ok(to_bytes) = parse_tacitus_id(destinatario.as_str()) else {
            return Err(ErroreRelay::RichiestaNonValida);
        };
        if !verify_contact_request_pow(&from_bytes, &to_bytes, pow_nonce, CONTACT_REQUEST_POW_BITS)
        {
            return Err(ErroreRelay::RichiestaNonValida);
        }
        if self.esiste_blocco(&mittente, &destinatario) {
            return Err(ErroreRelay::ContattoNonDisponibile);
        }
        let relazione = Relazione::new(mittente.clone(), destinatario.clone());
        if self.relazioni.contains(&relazione) {
            return self.snapshot_relazione(sessione, &destinatario);
        }

        let ora = Self::ora_unix_corrente();
        self.pulisci_richieste_contatto_scadute(ora);

        // Mutual contact request or reciprocal live intent auto-matches immediately.
        if self
            .richieste_contatto
            .contains_key(&(destinatario.clone(), mittente.clone()))
            || self.ha_intento_reciproco_attivo(&destinatario, &mittente)
        {
            return self.stabilisci_relazione_asincrona(&mittente, &destinatario);
        }

        // Idempotent repeat of an already-pending outgoing request.
        if self
            .richieste_contatto
            .contains_key(&(mittente.clone(), destinatario.clone()))
        {
            return Ok(vec![EventoRelay::Consegna {
                sessione: sessione.clone(),
                evento: EventoSessione::RichiestaContattoInviata {
                    richiesta: Some(richiesta),
                    tacitus_id: destinatario,
                },
            }]);
        }

        // Anti-spam sliding-window rate limit per sender.
        let cutoff = ora.saturating_sub(FINESTRA_RATE_LIMIT_RICHIESTE_SECS);
        let troppe_richieste =
            if let Some(cronologia) = self.cronologia_richieste_contatto.get_mut(&mittente) {
                while cronologia.front().is_some_and(|&ts| ts <= cutoff) {
                    cronologia.pop_front();
                }
                let exceeded = cronologia.len() >= MASSIME_RICHIESTE_CONTATTO_PER_FINESTRA;
                if cronologia.is_empty() {
                    self.cronologia_richieste_contatto.remove(&mittente);
                }
                exceeded
            } else {
                false
            };
        if troppe_richieste {
            return Err(ErroreRelay::TroppeRichieste);
        }

        // Per-sender pending outgoing cap (shared with legacy intents).
        let uscenti = self.intenti.iter().filter(|i| i.da == mittente).count()
            + self
                .richieste_contatto
                .keys()
                .filter(|(from, _)| from == &mittente)
                .count();
        if uscenti >= MASSIME_RICHIESTE_CONTATTO_USCENTI {
            return Err(ErroreRelay::TroppiIntenti);
        }

        // Per-recipient pending incoming cap (silent rejection to prevent inbox flooding).
        let entranti = self
            .richieste_contatto
            .keys()
            .filter(|(_, to)| to == &destinatario)
            .count();
        if entranti >= MASSIME_RICHIESTE_CONTATTO_ENTRANTI {
            return Err(ErroreRelay::ContattoNonDisponibile);
        }

        let mittente_nickname = self
            .identita
            .get(&mittente)
            .map(|r| r.identita.nickname().to_owned())
            .ok_or(ErroreRelay::AutenticazioneFallita)?;

        if let Some(archivio) = self.archivio.as_ref()
            && archivio
                .salva_richiesta_contatto(&mittente, &destinatario, &mittente_nickname, ora)
                .is_err()
        {
            tracing::warn!(evento = "errore_archivio_salva_richiesta_contatto");
            return Err(ErroreRelay::ServizioNonDisponibile);
        }

        self.cronologia_richieste_contatto
            .entry(mittente.clone())
            .or_default()
            .push_back(ora);
        self.richieste_contatto.insert(
            (mittente.clone(), destinatario.clone()),
            RichiestaContattoPendente {
                mittente_nickname: mittente_nickname.clone(),
                creato_il: ora,
                scade_il: ora.saturating_add(CONTACT_REQUEST_TTL_SECS),
            },
        );

        let mut eventi = vec![EventoRelay::Consegna {
            sessione: sessione.clone(),
            evento: EventoSessione::RichiestaContattoInviata {
                richiesta: Some(richiesta),
                tacitus_id: destinatario.clone(),
            },
        }];
        for attiva in self.tutte_sessioni_attive_identita(&mittente) {
            if attiva != *sessione {
                eventi.push(EventoRelay::Consegna {
                    sessione: attiva,
                    evento: EventoSessione::RichiestaContattoInviata {
                        richiesta: None,
                        tacitus_id: destinatario.clone(),
                    },
                });
            }
        }
        let sessioni_destinatario = self.tutte_sessioni_attive_identita(&destinatario);
        if !sessioni_destinatario.is_empty() {
            for sessione_destinatario in sessioni_destinatario {
                eventi.push(EventoRelay::Consegna {
                    sessione: sessione_destinatario,
                    evento: EventoSessione::RichiestaContattoRicevuta {
                        tacitus_id: mittente.clone(),
                        nickname: mittente_nickname.clone(),
                        creato_il: ora,
                    },
                });
            }
        } else {
            eventi.push(EventoRelay::ElementoAccodatoOffline { destinatario });
        }
        Ok(eventi)
    }

    pub(super) fn annulla_richiesta_contatto(
        &mut self,
        sessione: &SessionId,
        richiesta: RichiestaId,
        destinatario: TacitusId,
    ) -> Result<Vec<EventoRelay>, ErroreRelay> {
        let mittente = self.identita_della_sessione(sessione)?.clone();
        if let Some(archivio) = self.archivio.as_ref()
            && archivio
                .rimuovi_richiesta_contatto(&mittente, &destinatario)
                .is_err()
        {
            tracing::warn!(evento = "errore_archivio_rimuovi_richiesta_contatto");
            return Err(ErroreRelay::ServizioNonDisponibile);
        }
        let rimossa = self
            .richieste_contatto
            .remove(&(mittente.clone(), destinatario.clone()))
            .is_some();
        let intento = IntentoDiContatto::new(mittente.clone(), destinatario.clone());
        self.intenti.remove(&intento);
        self.intenti_riconnessione.remove(&intento);
        let mut eventi = vec![EventoRelay::Consegna {
            sessione: sessione.clone(),
            evento: EventoSessione::RichiestaContattoRimossa {
                richiesta: Some(richiesta),
                tacitus_id: destinatario.clone(),
            },
        }];
        for attiva in self.tutte_sessioni_attive_identita(&mittente) {
            if attiva != *sessione {
                eventi.push(EventoRelay::Consegna {
                    sessione: attiva,
                    evento: EventoSessione::RichiestaContattoRimossa {
                        richiesta: None,
                        tacitus_id: destinatario.clone(),
                    },
                });
            }
        }
        if rimossa {
            for sessione_destinatario in self.tutte_sessioni_attive_identita(&destinatario) {
                eventi.push(EventoRelay::Consegna {
                    sessione: sessione_destinatario,
                    evento: EventoSessione::RichiestaContattoRimossa {
                        richiesta: None,
                        tacitus_id: mittente.clone(),
                    },
                });
            }
        }
        Ok(eventi)
    }

    pub(super) fn rispondi_richiesta_contatto(
        &mut self,
        sessione: &SessionId,
        richiesta: RichiestaId,
        mittente_richiesta: TacitusId,
        azione: RispostaRichiestaContatto,
        esito_coda: &mut EsitoCodaRelay,
    ) -> Result<Vec<EventoRelay>, ErroreRelay> {
        let destinatario = self.identita_della_sessione(sessione)?.clone();
        if destinatario == mittente_richiesta {
            return Err(ErroreRelay::RichiestaNonValida);
        }
        let ora = Self::ora_unix_corrente();
        self.pulisci_richieste_contatto_scadute(ora);
        let chiave = (mittente_richiesta.clone(), destinatario.clone());
        match azione {
            RispostaRichiestaContatto::Blocca => {
                self.blocca(sessione, richiesta, mittente_richiesta, esito_coda)
            }
            RispostaRichiestaContatto::Rifiuta => {
                if let Some(archivio) = self.archivio.as_ref()
                    && archivio
                        .rimuovi_richiesta_contatto(&mittente_richiesta, &destinatario)
                        .is_err()
                {
                    tracing::warn!(evento = "errore_archivio_rifiuta_richiesta_contatto");
                    return Err(ErroreRelay::ServizioNonDisponibile);
                }
                let era_presente = self.richieste_contatto.remove(&chiave).is_some();
                let mut eventi = vec![EventoRelay::Consegna {
                    sessione: sessione.clone(),
                    evento: EventoSessione::RichiestaContattoRimossa {
                        richiesta: Some(richiesta),
                        tacitus_id: mittente_richiesta.clone(),
                    },
                }];
                for attiva in self.tutte_sessioni_attive_identita(&destinatario) {
                    if attiva != *sessione {
                        eventi.push(EventoRelay::Consegna {
                            sessione: attiva,
                            evento: EventoSessione::RichiestaContattoRimossa {
                                richiesta: None,
                                tacitus_id: mittente_richiesta.clone(),
                            },
                        });
                    }
                }
                if era_presente {
                    for sessione_mittente in
                        self.tutte_sessioni_attive_identita(&mittente_richiesta)
                    {
                        eventi.push(EventoRelay::Consegna {
                            sessione: sessione_mittente,
                            evento: EventoSessione::RichiestaContattoRimossa {
                                richiesta: None,
                                tacitus_id: destinatario.clone(),
                            },
                        });
                    }
                }
                Ok(eventi)
            }
            RispostaRichiestaContatto::Accetta => {
                if self.esiste_blocco(&destinatario, &mittente_richiesta) {
                    return Err(ErroreRelay::ContattoNonDisponibile);
                }
                if !self.richieste_contatto.contains_key(&chiave) {
                    if self.relazioni.contains(&Relazione::new(
                        destinatario.clone(),
                        mittente_richiesta.clone(),
                    )) {
                        return self.snapshot_relazione(sessione, &mittente_richiesta);
                    }
                    return Err(ErroreRelay::ContattoNonDisponibile);
                }
                self.stabilisci_relazione_asincrona(&destinatario, &mittente_richiesta)
            }
        }
    }

    pub(super) fn sincronizza_riconnessioni_con_esito(
        &mut self,
        sessione: &SessionId,
        richiesta: RichiestaId,
        contatti: Vec<RicevutaRiconnessione>,
    ) -> (
        Result<Vec<EventoRelay>, ErroreRelay>,
        Option<EsitoRiconnessioni>,
    ) {
        let mittente = match self.identita_della_sessione(sessione) {
            Ok(id) => id.clone(),
            Err(errore) => return (Err(errore), None),
        };
        let totale = contatti.len() as u64;
        if contatti.len() > MASSIMO_INTENTI_RICONNESSIONE {
            return (
                Err(ErroreRelay::RichiestaNonValida),
                Some(EsitoRiconnessioni {
                    associate: 0,
                    accodate: 0,
                    rifiutate: totale,
                }),
            );
        }
        let mut visti = HashSet::new();
        let mut azioni = Vec::new();
        let mut rifiutate = 0_u64;
        for voce in contatti {
            let destinatario = voce.firmatario().clone();
            if self
                .relazioni
                .contains(&Relazione::new(mittente.clone(), destinatario.clone()))
            {
                continue;
            }
            if destinatario == mittente
                || self.esiste_blocco(&mittente, &destinatario)
                || !voce.verifica_beneficiario(&mittente)
                || !visti.insert(destinatario.clone())
            {
                rifiutate += 1;
                continue;
            }
            if self.ha_intento_reciproco_attivo(&destinatario, &mittente) {
                azioni.push(AzioneRiconnessione::Associa(destinatario));
            } else {
                azioni.push(AzioneRiconnessione::Accoda(destinatario));
            }
        }
        let gia_presenti = self
            .intenti_riconnessione
            .iter()
            .filter(|i| i.da == mittente)
            .count();
        let nuovi = azioni
            .iter()
            .filter(|azione| match azione {
                AzioneRiconnessione::Accoda(destinatario) => !self.intenti_riconnessione.contains(
                    &IntentoDiContatto::new(mittente.clone(), destinatario.clone()),
                ),
                AzioneRiconnessione::Associa(_) => false,
            })
            .count();
        if gia_presenti + nuovi > MASSIMO_INTENTI_RICONNESSIONE {
            return (
                Err(ErroreRelay::TroppiIntenti),
                Some(EsitoRiconnessioni {
                    associate: 0,
                    accodate: 0,
                    rifiutate: rifiutate + azioni.len() as u64,
                }),
            );
        }

        let mut eventi = Vec::new();
        let mut associate = 0_u64;
        let mut accodate = 0_u64;
        for azione in azioni {
            match azione {
                AzioneRiconnessione::Associa(destinatario) => {
                    match self.stabilisci_relazione(&mittente, &destinatario) {
                        Ok(match_eventi) => {
                            associate += 1;
                            eventi.extend(match_eventi);
                        }
                        Err(errore) => {
                            return (
                                Err(errore),
                                Some(EsitoRiconnessioni {
                                    associate,
                                    accodate,
                                    rifiutate: rifiutate + 1,
                                }),
                            );
                        }
                    }
                }
                AzioneRiconnessione::Accoda(destinatario) => {
                    self.intenti_riconnessione.insert(IntentoDiContatto::new(
                        mittente.clone(),
                        destinatario.clone(),
                    ));
                    accodate += 1;
                    eventi.push(EventoRelay::Consegna {
                        sessione: sessione.clone(),
                        evento: EventoSessione::IntentoConfermato {
                            richiesta: None,
                            tacitus_id: destinatario,
                        },
                    });
                }
            }
        }
        eventi.push(EventoRelay::Consegna {
            sessione: sessione.clone(),
            evento: EventoSessione::RiconnessioneSincronizzata { richiesta },
        });
        (
            Ok(eventi),
            Some(EsitoRiconnessioni {
                associate,
                accodate,
                rifiutate,
            }),
        )
    }

    pub(super) fn annulla_intento(
        &mut self,
        sessione: &SessionId,
        richiesta: RichiestaId,
        destinatario: TacitusId,
    ) -> Result<Vec<EventoRelay>, ErroreRelay> {
        let mittente = self.identita_della_sessione(sessione)?.clone();
        if let Some(archivio) = self.archivio.as_ref()
            && archivio
                .rimuovi_richiesta_contatto(&mittente, &destinatario)
                .is_err()
        {
            tracing::warn!(evento = "errore_archivio_rimuovi_richiesta_contatto");
            return Err(ErroreRelay::ServizioNonDisponibile);
        }
        let richiesta_rimossa = self
            .richieste_contatto
            .remove(&(mittente.clone(), destinatario.clone()))
            .is_some();
        let intento = IntentoDiContatto::new(mittente.clone(), destinatario.clone());
        self.intenti.remove(&intento);
        self.intenti_riconnessione.remove(&intento);
        let mut eventi = vec![
            EventoRelay::Consegna {
                sessione: sessione.clone(),
                evento: EventoSessione::RelazioneTerminata {
                    tacitus_id: destinatario.clone(),
                },
            },
            EventoRelay::Consegna {
                sessione: sessione.clone(),
                evento: EventoSessione::RelazioneRimossa {
                    richiesta,
                    tacitus_id: destinatario.clone(),
                },
            },
        ];
        if richiesta_rimossa {
            for sessione_destinatario in self.tutte_sessioni_attive_identita(&destinatario) {
                eventi.push(EventoRelay::Consegna {
                    sessione: sessione_destinatario,
                    evento: EventoSessione::RichiestaContattoRimossa {
                        richiesta: None,
                        tacitus_id: mittente.clone(),
                    },
                });
            }
        }
        Ok(eventi)
    }

    pub(super) fn rimuovi_relazione(
        &mut self,
        sessione: &SessionId,
        richiesta: RichiestaId,
        destinatario: TacitusId,
    ) -> Result<Vec<EventoRelay>, ErroreRelay> {
        let mittente = self.identita_della_sessione(sessione)?.clone();
        if let Some(archivio) = self.archivio.as_ref()
            && (archivio
                .rimuovi_relazione(&mittente, &destinatario)
                .is_err()
                || archivio
                    .rimuovi_richieste_contatto_per_coppia(&mittente, &destinatario)
                    .is_err())
        {
            tracing::warn!(evento = "errore_archivio_rimuovi_relazione");
            return Err(ErroreRelay::ServizioNonDisponibile);
        }
        let relazione = Relazione::new(mittente.clone(), destinatario.clone());
        self.relazioni.remove(&relazione);
        self.relazioni_offline_capable.remove(&relazione);
        self.richieste_contatto
            .remove(&(mittente.clone(), destinatario.clone()));
        self.richieste_contatto
            .remove(&(destinatario.clone(), mittente.clone()));
        self.rimuovi_intenti_reciproci(&mittente, &destinatario);
        let mut eventi = vec![EventoRelay::Consegna {
            sessione: sessione.clone(),
            evento: EventoSessione::RelazioneRimossa {
                richiesta,
                tacitus_id: destinatario.clone(),
            },
        }];
        for attiva in self.tutte_sessioni_attive_identita(&mittente) {
            if attiva != *sessione {
                eventi.push(EventoRelay::Consegna {
                    sessione: attiva,
                    evento: EventoSessione::RelazioneTerminata {
                        tacitus_id: destinatario.clone(),
                    },
                });
            }
        }
        for sessione_destinatario in self.tutte_sessioni_attive_identita(&destinatario) {
            eventi.push(EventoRelay::Consegna {
                sessione: sessione_destinatario,
                evento: EventoSessione::RelazioneTerminata {
                    tacitus_id: mittente.clone(),
                },
            });
        }
        Ok(eventi)
    }

    pub(super) fn blocca(
        &mut self,
        sessione: &SessionId,
        richiesta: RichiestaId,
        destinatario: TacitusId,
        esito_coda: &mut EsitoCodaRelay,
    ) -> Result<Vec<EventoRelay>, ErroreRelay> {
        let mittente = self.identita_della_sessione(sessione)?.clone();
        if mittente == destinatario {
            return Err(ErroreRelay::RichiestaNonValida);
        }
        let blocco = Blocco::new(mittente.clone(), destinatario.clone());
        if !self.blocchi.contains(&blocco)
            && self.blocchi.iter().filter(|b| b.da == mittente).count()
                >= MASSIMO_BLOCCHI_PER_IDENTITA
        {
            return Err(ErroreRelay::CapacitaEsaurita);
        }
        if let Some(archivio) = self.archivio.as_ref() {
            if archivio.aggiungi_blocco(&blocco).is_err()
                || archivio
                    .rimuovi_relazione(&mittente, &destinatario)
                    .is_err()
                || archivio
                    .rimuovi_richieste_contatto_per_coppia(&mittente, &destinatario)
                    .is_err()
            {
                tracing::warn!(evento = "errore_archivio_blocco");
                return Err(ErroreRelay::ServizioNonDisponibile);
            }
            match archivio.rimuovi_coda_per_blocco(&mittente, &destinatario) {
                Ok(rimossi) if rimossi > 0 => esito_coda.queue_changed = true,
                Ok(_) => {}
                Err(_) => tracing::warn!(evento = "errore_archivio_rimuovi_coda_blocco"),
            }
        }
        self.block_tombstones.remove(&blocco);
        self.blocchi.insert(blocco);
        let relazione = Relazione::new(mittente.clone(), destinatario.clone());
        self.relazioni.remove(&relazione);
        self.relazioni_offline_capable.remove(&relazione);
        let richiesta_da_mittente = self
            .richieste_contatto
            .remove(&(mittente.clone(), destinatario.clone()))
            .is_some();
        let richiesta_da_destinatario = self
            .richieste_contatto
            .remove(&(destinatario.clone(), mittente.clone()))
            .is_some();
        self.rimuovi_intenti_reciproci(&mittente, &destinatario);
        let mut eventi = vec![EventoRelay::Consegna {
            sessione: sessione.clone(),
            evento: EventoSessione::BloccoConfermato {
                richiesta,
                tacitus_id: destinatario.clone(),
            },
        }];
        for attiva in self.tutte_sessioni_attive_identita(&mittente) {
            if attiva != *sessione {
                eventi.push(EventoRelay::Consegna {
                    sessione: attiva,
                    evento: EventoSessione::RelazioneTerminata {
                        tacitus_id: destinatario.clone(),
                    },
                });
            }
        }
        eventi.extend(self.rimuovi_inviti_gruppo_bloccati_per_identita(&mittente, esito_coda));
        for sessione_destinatario in self.tutte_sessioni_attive_identita(&destinatario) {
            if richiesta_da_mittente || richiesta_da_destinatario {
                eventi.push(EventoRelay::Consegna {
                    sessione: sessione_destinatario.clone(),
                    evento: EventoSessione::RichiestaContattoRimossa {
                        richiesta: None,
                        tacitus_id: mittente.clone(),
                    },
                });
            }
            eventi.push(EventoRelay::Consegna {
                sessione: sessione_destinatario,
                evento: EventoSessione::RelazioneTerminata {
                    tacitus_id: mittente.clone(),
                },
            });
        }
        Ok(eventi)
    }

    pub(super) fn sblocca(
        &mut self,
        sessione: &SessionId,
        richiesta: RichiestaId,
        destinatario: TacitusId,
    ) -> Result<Vec<EventoRelay>, ErroreRelay> {
        let mittente = self.identita_della_sessione(sessione)?.clone();
        let blocco = Blocco::new(mittente.clone(), destinatario.clone());
        let ora = Self::ora_unix_corrente();
        if let Some(archivio) = self.archivio.as_ref()
            && archivio.rimuovi_blocco_con_tombstone(&blocco, ora).is_err()
        {
            tracing::warn!(evento = "errore_archivio_sblocco");
            return Err(ErroreRelay::ServizioNonDisponibile);
        }
        self.blocchi.remove(&blocco);
        self.block_tombstones.insert(blocco, ora);
        let mut eventi = vec![EventoRelay::Consegna {
            sessione: sessione.clone(),
            evento: EventoSessione::SbloccoConfermato {
                richiesta: Some(richiesta),
                tacitus_id: destinatario.clone(),
            },
        }];
        for attiva in self.tutte_sessioni_attive_identita(&mittente) {
            if attiva != *sessione {
                eventi.push(EventoRelay::Consegna {
                    sessione: attiva,
                    evento: EventoSessione::SbloccoConfermato {
                        richiesta: None,
                        tacitus_id: destinatario.clone(),
                    },
                });
            }
        }
        Ok(eventi)
    }

    #[allow(clippy::too_many_arguments)]
    pub(super) fn instrada(
        &self,
        sessione: SessionId,
        richiesta: RichiestaId,
        destinatario: TacitusId,
        destinatario_device_id: Option<DeviceId>,
        tipo: TipoPayload,
        corpo: CorpoCifrato,
        esito_coda: &mut EsitoCodaRelay,
    ) -> Result<Vec<EventoRelay>, ErroreRelay> {
        let mittente = self.identita_della_sessione(&sessione)?.clone();
        let mittente_device_id = self.device_id_della_sessione(&sessione);
        let relazione = Relazione::new(mittente.clone(), destinatario.clone());
        if !self.relazioni.contains(&relazione) || self.esiste_blocco(&mittente, &destinatario) {
            return Err(ErroreRelay::ContattoNonDisponibile);
        }

        if let Some(ref target_dev) = destinatario_device_id {
            if self.dispositivo_revocato(&destinatario, target_dev) {
                return Err(ErroreRelay::ContattoNonDisponibile);
            }
            if let Ok(sessione_destinatario) =
                self.sessione_dispositivo_attiva(&destinatario, target_dev)
            {
                return Ok(vec![EventoRelay::Instradamento {
                    mittente: sessione,
                    destinatario: sessione_destinatario.clone(),
                    ricevuto: EventoSessione::PayloadRicevuto {
                        mittente,
                        mittente_device_id: Some(mittente_device_id),
                        tipo,
                        corpo,
                    },
                    conferma: EventoSessione::PayloadInviato {
                        richiesta,
                        tipo,
                        accodato: false,
                    },
                }]);
            }
            if !self.relazioni_offline_capable.contains(&relazione)
                || !self.puo_accodare_tra(&mittente, &destinatario)
            {
                return Err(ErroreRelay::ContattoNonDisponibile);
            }
            let notifica_push = !self.identita_online(&destinatario);
            let mut eventi = Vec::new();
            let ricevuto = EventoSessione::PayloadRicevuto {
                mittente,
                mittente_device_id: Some(mittente_device_id),
                tipo,
                corpo,
            };
            self.accoda_evento_offline(
                &destinatario,
                Some(target_dev),
                &ricevuto,
                Self::ora_unix_corrente(),
                notifica_push,
                &mut eventi,
                esito_coda,
            )?;
            eventi.push(EventoRelay::Consegna {
                sessione,
                evento: EventoSessione::PayloadInviato {
                    richiesta,
                    tipo,
                    accodato: true,
                },
            });
            return Ok(eventi);
        }

        if let Ok(sessione_destinatario) = self.sessione_attiva(&destinatario) {
            return Ok(vec![EventoRelay::Instradamento {
                mittente: sessione,
                destinatario: sessione_destinatario.clone(),
                ricevuto: EventoSessione::PayloadRicevuto {
                    mittente,
                    mittente_device_id: Some(mittente_device_id),
                    tipo,
                    corpo,
                },
                conferma: EventoSessione::PayloadInviato {
                    richiesta,
                    tipo,
                    accodato: false,
                },
            }]);
        }
        if tipo != TipoPayload::Messaggio
            || !self.relazioni_offline_capable.contains(&relazione)
            || !self.puo_accodare_tra(&mittente, &destinatario)
        {
            return Err(ErroreRelay::ContattoNonDisponibile);
        }
        let mut eventi = Vec::new();
        let ricevuto = EventoSessione::PayloadRicevuto {
            mittente,
            mittente_device_id: Some(mittente_device_id),
            tipo,
            corpo,
        };
        self.accoda_evento_offline(
            &destinatario,
            None,
            &ricevuto,
            Self::ora_unix_corrente(),
            true,
            &mut eventi,
            esito_coda,
        )?;
        eventi.push(EventoRelay::Consegna {
            sessione,
            evento: EventoSessione::PayloadInviato {
                richiesta,
                tipo,
                accodato: true,
            },
        });
        Ok(eventi)
    }

    fn ha_intento_reciproco_attivo(&self, da: &TacitusId, verso: &TacitusId) -> bool {
        let intento = IntentoDiContatto::new(da.clone(), verso.clone());
        (self.intenti.contains(&intento) || self.intenti_riconnessione.contains(&intento))
            && self.identita_online(da)
    }

    fn stabilisci_relazione_asincrona(
        &mut self,
        accettante: &TacitusId,
        altro: &TacitusId,
    ) -> Result<Vec<EventoRelay>, ErroreRelay> {
        let accettante_runtime = self
            .identita
            .get(accettante)
            .ok_or(ErroreRelay::AutenticazioneFallita)?;
        let accettante_sessioni = accettante_runtime.tutte_sessioni();
        if accettante_sessioni.is_empty() {
            return Err(ErroreRelay::AutenticazioneFallita);
        }
        let accettante_nickname = accettante_runtime.identita.nickname().to_owned();
        let accettante_features = accettante_runtime.features.clone();
        let accettante_ha_offline = accettante_runtime.ha_offline_delivery();
        let accettante_devices = accettante_runtime.device_ids_ordinati();

        let (
            altro_sessioni_attive,
            altro_nickname,
            altro_presenza,
            altro_features,
            altro_ha_offline,
            altro_devices,
        ) = if let Some(altro_runtime) = self.identita.get(altro) {
            (
                altro_runtime.tutte_sessioni(),
                altro_runtime.identita.nickname().to_owned(),
                altro_runtime.presenza(),
                altro_runtime.features.clone(),
                altro_runtime.ha_offline_delivery(),
                altro_runtime.device_ids_ordinati(),
            )
        } else if let Some((nickname, features)) = self.meta_identita(altro) {
            let offline = crate::domain::sessioni::has_offline_delivery(&features);
            (
                Vec::new(),
                nickname,
                Presenza::Offline,
                features,
                offline,
                Vec::new(),
            )
        } else if let Some(pendente) = self
            .richieste_contatto
            .get(&(altro.clone(), accettante.clone()))
        {
            (
                Vec::new(),
                pendente.mittente_nickname.clone(),
                Presenza::Offline,
                vec!["offline_delivery".to_owned()],
                true,
                Vec::new(),
            )
        } else {
            return Err(ErroreRelay::ContattoNonDisponibile);
        };

        let offline_capable = accettante_ha_offline && altro_ha_offline;
        if altro_sessioni_attive.is_empty() && !offline_capable {
            return Err(ErroreRelay::ContattoNonDisponibile);
        }

        if let Some(archivio) = self.archivio.as_ref()
            && (archivio
                .salva_relazione(
                    accettante,
                    altro,
                    offline_capable,
                    Self::ora_unix_corrente(),
                )
                .is_err()
                || archivio
                    .rimuovi_richieste_contatto_per_coppia(accettante, altro)
                    .is_err())
        {
            tracing::warn!(evento = "errore_archivio_salva_relazione_asincrona");
            return Err(ErroreRelay::ServizioNonDisponibile);
        }

        let relazione = Relazione::new(accettante.clone(), altro.clone());
        self.relazioni.insert(relazione.clone());
        if offline_capable {
            self.relazioni_offline_capable.insert(relazione);
        } else {
            self.relazioni_offline_capable.remove(&relazione);
        }
        self.richieste_contatto
            .remove(&(accettante.clone(), altro.clone()));
        self.richieste_contatto
            .remove(&(altro.clone(), accettante.clone()));
        self.rimuovi_intenti_reciproci(accettante, altro);

        let mut eventi = Vec::new();
        for accettante_sessione in accettante_sessioni {
            eventi.push(EventoRelay::Consegna {
                sessione: accettante_sessione,
                evento: EventoSessione::RelazioneStabilita {
                    tacitus_id: altro.clone(),
                    nickname: altro_nickname.clone(),
                    presenza: altro_presenza,
                    peer_features: altro_features.clone(),
                    devices: altro_devices.clone(),
                },
            });
        }
        if !altro_sessioni_attive.is_empty() {
            for sessione_altro in altro_sessioni_attive {
                eventi.push(EventoRelay::Consegna {
                    sessione: sessione_altro,
                    evento: EventoSessione::RelazioneStabilita {
                        tacitus_id: accettante.clone(),
                        nickname: accettante_nickname.clone(),
                        presenza: Presenza::Online,
                        peer_features: accettante_features.clone(),
                        devices: accettante_devices.clone(),
                    },
                });
            }
        } else {
            eventi.push(EventoRelay::ElementoAccodatoOffline {
                destinatario: altro.clone(),
            });
        }
        Ok(eventi)
    }

    fn stabilisci_relazione(
        &mut self,
        mittente: &TacitusId,
        destinatario: &TacitusId,
    ) -> Result<Vec<EventoRelay>, ErroreRelay> {
        let destinatario_runtime = self
            .identita
            .get(destinatario)
            .ok_or(ErroreRelay::ContattoNonDisponibile)?;
        let mittente_runtime = self
            .identita
            .get(mittente)
            .ok_or(ErroreRelay::ContattoNonDisponibile)?;
        let offline_capable =
            mittente_runtime.ha_offline_delivery() && destinatario_runtime.ha_offline_delivery();
        let mittente_sessioni = mittente_runtime.tutte_sessioni();
        let mittente_nickname = mittente_runtime.identita.nickname().to_owned();
        let mittente_features = mittente_runtime.features.clone();
        let mittente_devices = mittente_runtime.device_ids_ordinati();
        let destinatario_sessioni = destinatario_runtime.tutte_sessioni();
        let destinatario_nickname = destinatario_runtime.identita.nickname().to_owned();
        let destinatario_features = destinatario_runtime.features.clone();
        let destinatario_devices = destinatario_runtime.device_ids_ordinati();
        if mittente_sessioni.is_empty() || destinatario_sessioni.is_empty() {
            return Err(ErroreRelay::ContattoNonDisponibile);
        }
        if let Some(archivio) = self.archivio.as_ref()
            && archivio
                .salva_relazione(
                    mittente,
                    destinatario,
                    offline_capable,
                    Self::ora_unix_corrente(),
                )
                .is_err()
        {
            tracing::warn!(evento = "errore_archivio_salva_relazione");
            return Err(ErroreRelay::ServizioNonDisponibile);
        }
        let relazione = Relazione::new(mittente.clone(), destinatario.clone());
        self.relazioni.insert(relazione.clone());
        if offline_capable {
            self.relazioni_offline_capable.insert(relazione);
        } else {
            self.relazioni_offline_capable.remove(&relazione);
        }
        self.rimuovi_intenti_reciproci(mittente, destinatario);
        let mut eventi = Vec::new();
        for mittente_sessione in mittente_sessioni {
            eventi.push(EventoRelay::Consegna {
                sessione: mittente_sessione,
                evento: EventoSessione::RelazioneStabilita {
                    tacitus_id: destinatario.clone(),
                    nickname: destinatario_nickname.clone(),
                    presenza: Presenza::Online,
                    peer_features: destinatario_features.clone(),
                    devices: destinatario_devices.clone(),
                },
            });
        }
        for destinatario_sessione in destinatario_sessioni {
            eventi.push(EventoRelay::Consegna {
                sessione: destinatario_sessione,
                evento: EventoSessione::RelazioneStabilita {
                    tacitus_id: mittente.clone(),
                    nickname: mittente_nickname.clone(),
                    presenza: Presenza::Online,
                    peer_features: mittente_features.clone(),
                    devices: mittente_devices.clone(),
                },
            });
        }
        Ok(eventi)
    }

    fn snapshot_relazione(
        &self,
        sessione: &SessionId,
        destinatario: &TacitusId,
    ) -> Result<Vec<EventoRelay>, ErroreRelay> {
        if let Some(runtime) = self.identita.get(destinatario) {
            return Ok(vec![EventoRelay::Consegna {
                sessione: sessione.clone(),
                evento: EventoSessione::RelazioneStabilita {
                    tacitus_id: destinatario.clone(),
                    nickname: runtime.identita.nickname().to_owned(),
                    presenza: runtime.presenza(),
                    peer_features: runtime.features.clone(),
                    devices: runtime.device_ids_ordinati(),
                },
            }]);
        }
        let mittente = self.identita_della_sessione(sessione)?;
        let rel = Relazione::new(mittente.clone(), destinatario.clone());
        if self.relazioni_offline_capable.contains(&rel)
            && let Some((nickname, peer_features)) = self.meta_identita(destinatario)
        {
            return Ok(vec![EventoRelay::Consegna {
                sessione: sessione.clone(),
                evento: EventoSessione::RelazioneStabilita {
                    tacitus_id: destinatario.clone(),
                    nickname,
                    presenza: Presenza::Offline,
                    peer_features,
                    devices: Vec::new(),
                },
            }]);
        }
        Err(ErroreRelay::ContattoNonDisponibile)
    }
}
