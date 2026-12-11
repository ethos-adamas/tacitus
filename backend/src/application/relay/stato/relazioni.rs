use std::collections::HashSet;

use tacitus_protocol::{CONTACT_REQUEST_POW_BITS, parse_tacitus_id, verify_contact_request_pow};

use crate::{
    application::relay::{ErroreRelay, EsitoRiconnessioni, EventoRelay, EventoSessione},
    domain::{
        dispositivi::DeviceId,
        identita::TacitusId,
        relay::{CorpoCifrato, RichiestaId, TipoPayload},
        relazioni::{
            Blocco, CONTACT_REQUEST_TTL_SECS, FINESTRA_RATE_LIMIT_RICHIESTE_SECS,
            IntentoDiContatto, MASSIME_RICHIESTE_CONTATTO_ENTRANTI,
            MASSIME_RICHIESTE_CONTATTO_PER_FINESTRA, MASSIME_RICHIESTE_CONTATTO_USCENTI,
            MASSIMO_BLOCCHI_PER_IDENTITA, MASSIMO_INTENTI_RICONNESSIONE, Relazione,
            RicevutaRiconnessione, RispostaRichiestaContatto,
        },
        sessioni::{Presenza, SessionId},
    },
};

use super::{EsitoCodaRelay, Relay, RichiestaAccodamentoOffline, RichiestaContattoPendente};

pub(super) struct ComandoInstradamento {
    pub sessione: SessionId,
    pub richiesta: RichiestaId,
    pub destinatario: TacitusId,
    pub destinatario_device_id: Option<DeviceId>,
    pub tipo: TipoPayload,
    pub corpo: CorpoCifrato,
}

struct DettagliPeerRelazione {
    sessioni_attive: Vec<SessionId>,
    nickname: String,
    presenza: Presenza,
    features: Vec<String>,
    ha_offline: bool,
    devices: Vec<DeviceId>,
}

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
        let ora = self.ora_unix_corrente();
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

        let ora = self.ora_unix_corrente();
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
        let ora = self.ora_unix_corrente();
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
        self.rimuovi_relazione_locale(&mittente, &destinatario);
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
        let gia_bloccato = self
            .blocchi_per_autore
            .get(&mittente)
            .is_some_and(|targets| targets.contains(&destinatario));
        let conteggio_blocchi = self
            .blocchi_per_autore
            .get(&mittente)
            .map_or(0, HashSet::len);
        if !gia_bloccato && conteggio_blocchi >= MASSIMO_BLOCCHI_PER_IDENTITA {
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
        self.inserisci_blocco_locale(blocco);
        self.rimuovi_relazione_locale(&mittente, &destinatario);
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
        let ora = self.ora_unix_corrente();
        if let Some(archivio) = self.archivio.as_ref()
            && archivio.rimuovi_blocco_con_tombstone(&blocco, ora).is_err()
        {
            tracing::warn!(evento = "errore_archivio_sblocco");
            return Err(ErroreRelay::ServizioNonDisponibile);
        }
        self.rimuovi_blocco_locale(&mittente, &destinatario);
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

    pub(super) fn instrada(
        &mut self,
        comando: ComandoInstradamento,
        esito_coda: &mut EsitoCodaRelay,
    ) -> Result<Vec<EventoRelay>, ErroreRelay> {
        let ComandoInstradamento {
            sessione,
            richiesta,
            destinatario,
            destinatario_device_id,
            tipo,
            corpo,
        } = comando;
        let mittente = self.identita_della_sessione(&sessione)?.clone();
        let mittente_device_id = self.device_id_della_sessione(&sessione);
        let relazione = Relazione::new(mittente.clone(), destinatario.clone());
        if !self.relazioni.contains(&relazione) || self.esiste_blocco(&mittente, &destinatario) {
            return Err(ErroreRelay::ContattoNonDisponibile);
        }

        let sessione_destinatario = match destinatario_device_id.as_ref() {
            Some(target_dev) => {
                if self.dispositivo_revocato(&destinatario, target_dev) {
                    return Err(ErroreRelay::ContattoNonDisponibile);
                }
                self.sessione_dispositivo_attiva(&destinatario, target_dev)
                    .ok()
                    .cloned()
            }
            None => self.sessione_attiva(&destinatario).ok().cloned(),
        };

        let ricevuto = EventoSessione::PayloadRicevuto {
            mittente: mittente.clone(),
            mittente_device_id: Some(mittente_device_id),
            tipo,
            corpo,
        };
        if let Some(sessione_destinatario) = sessione_destinatario {
            return Ok(vec![EventoRelay::Instradamento {
                mittente: sessione,
                destinatario: sessione_destinatario,
                ricevuto,
                conferma: EventoSessione::PayloadInviato {
                    richiesta,
                    tipo,
                    accodato: false,
                },
            }]);
        }

        let consentito_offline = (destinatario_device_id.is_some()
            || tipo == TipoPayload::Messaggio)
            && self.relazioni_offline_capable.contains(&relazione)
            && self.puo_accodare_tra(&mittente, &destinatario);
        if !consentito_offline {
            return Err(ErroreRelay::ContattoNonDisponibile);
        }

        let notifica_push =
            destinatario_device_id.is_none() || !self.identita_online(&destinatario);
        let mut eventi = Vec::new();
        self.accoda_evento_offline(
            RichiestaAccodamentoOffline {
                destinatario: &destinatario,
                target_device_id: destinatario_device_id.as_ref(),
                evento: &ricevuto,
                ora: self.ora_unix_corrente(),
                notifica_push,
            },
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

    fn dettagli_peer_relazione(
        &self,
        accettante: &TacitusId,
        altro: &TacitusId,
        consenti_offline: bool,
    ) -> Result<DettagliPeerRelazione, ErroreRelay> {
        if let Some(altro_runtime) = self.identita.get(altro) {
            return Ok(DettagliPeerRelazione {
                sessioni_attive: altro_runtime.tutte_sessioni(),
                nickname: altro_runtime.identita.nickname().to_owned(),
                presenza: altro_runtime.presenza(),
                features: altro_runtime.features.clone(),
                ha_offline: altro_runtime.ha_offline_delivery(),
                devices: altro_runtime.device_ids_ordinati(),
            });
        }
        if !consenti_offline {
            return Err(ErroreRelay::ContattoNonDisponibile);
        }
        if let Some((nickname, features)) = self.meta_identita(altro) {
            let ha_offline = crate::domain::sessioni::has_offline_delivery(&features);
            return Ok(DettagliPeerRelazione {
                sessioni_attive: Vec::new(),
                nickname,
                presenza: Presenza::Offline,
                features,
                ha_offline,
                devices: Vec::new(),
            });
        }
        if let Some(pendente) = self
            .richieste_contatto
            .get(&(altro.clone(), accettante.clone()))
        {
            return Ok(DettagliPeerRelazione {
                sessioni_attive: Vec::new(),
                nickname: pendente.mittente_nickname.clone(),
                presenza: Presenza::Offline,
                features: vec!["offline_delivery".to_owned()],
                ha_offline: true,
                devices: Vec::new(),
            });
        }
        Err(ErroreRelay::ContattoNonDisponibile)
    }

    fn stabilisci_relazione_asincrona(
        &mut self,
        accettante: &TacitusId,
        altro: &TacitusId,
    ) -> Result<Vec<EventoRelay>, ErroreRelay> {
        self.stabilisci_relazione_interna(accettante, altro, true)
    }

    fn stabilisci_relazione(
        &mut self,
        mittente: &TacitusId,
        destinatario: &TacitusId,
    ) -> Result<Vec<EventoRelay>, ErroreRelay> {
        self.stabilisci_relazione_interna(mittente, destinatario, false)
    }

    fn stabilisci_relazione_interna(
        &mut self,
        accettante: &TacitusId,
        altro: &TacitusId,
        asincrona: bool,
    ) -> Result<Vec<EventoRelay>, ErroreRelay> {
        let errore_accettante_assente = if asincrona {
            ErroreRelay::AutenticazioneFallita
        } else {
            ErroreRelay::ContattoNonDisponibile
        };
        let accettante_runtime = self
            .identita
            .get(accettante)
            .ok_or(errore_accettante_assente)?;
        let accettante_sessioni = accettante_runtime.tutte_sessioni();
        if accettante_sessioni.is_empty() {
            return Err(errore_accettante_assente);
        }
        let accettante_nickname = accettante_runtime.identita.nickname().to_owned();
        let accettante_features = accettante_runtime.features.clone();
        let accettante_ha_offline = accettante_runtime.ha_offline_delivery();
        let accettante_devices = accettante_runtime.device_ids_ordinati();

        let altro_peer = self.dettagli_peer_relazione(accettante, altro, asincrona)?;
        let offline_capable = accettante_ha_offline && altro_peer.ha_offline;
        if altro_peer.sessioni_attive.is_empty() && (!asincrona || !offline_capable) {
            return Err(ErroreRelay::ContattoNonDisponibile);
        }

        let ora = self.ora_unix_corrente();
        if let Some(archivio) = self.archivio.as_ref() {
            let salvataggio_fallito = archivio
                .salva_relazione(accettante, altro, offline_capable, ora)
                .is_err()
                || (asincrona
                    && archivio
                        .rimuovi_richieste_contatto_per_coppia(accettante, altro)
                        .is_err());
            if salvataggio_fallito {
                tracing::warn!(evento = "errore_archivio_salva_relazione");
                return Err(ErroreRelay::ServizioNonDisponibile);
            }
        }

        self.inserisci_relazione_locale(accettante.clone(), altro.clone(), offline_capable);
        if asincrona {
            self.richieste_contatto
                .remove(&(accettante.clone(), altro.clone()));
            self.richieste_contatto
                .remove(&(altro.clone(), accettante.clone()));
        }
        self.rimuovi_intenti_reciproci(accettante, altro);

        let mut eventi = Vec::new();
        for accettante_sessione in accettante_sessioni {
            eventi.push(EventoRelay::Consegna {
                sessione: accettante_sessione,
                evento: EventoSessione::RelazioneStabilita {
                    tacitus_id: altro.clone(),
                    nickname: altro_peer.nickname.clone(),
                    presenza: altro_peer.presenza,
                    peer_features: altro_peer.features.clone(),
                    devices: altro_peer.devices.clone(),
                },
            });
        }
        if !altro_peer.sessioni_attive.is_empty() {
            for sessione_altro in altro_peer.sessioni_attive {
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
