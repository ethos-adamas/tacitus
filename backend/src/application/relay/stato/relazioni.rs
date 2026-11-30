use std::collections::HashSet;

use tacitus_protocol::{CONTACT_REQUEST_POW_BITS, parse_tacitus_id, verify_contact_request_pow};

use crate::{
    application::relay::{ErroreRelay, EsitoRiconnessioni, EventoRelay, EventoSessione},
    domain::{
        identita::TacitusId,
        relay::{CorpoCifrato, RichiestaId, TipoPayload},
        relazioni::{
            Blocco, FINESTRA_RATE_LIMIT_RICHIESTE_SECS, IntentoDiContatto,
            MASSIME_RICHIESTE_CONTATTO_ENTRANTI, MASSIME_RICHIESTE_CONTATTO_PER_FINESTRA,
            MASSIME_RICHIESTE_CONTATTO_USCENTI, MASSIMO_BLOCCHI_PER_IDENTITA,
            MASSIMO_INTENTI_RICONNESSIONE, Relazione, RicevutaRiconnessione,
            RispostaRichiestaContatto,
        },
        sessioni::{Presenza, SessionId, has_offline_delivery},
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
        let cronologia = self
            .cronologia_richieste_contatto
            .entry(mittente.clone())
            .or_default();
        let cutoff = ora.saturating_sub(FINESTRA_RATE_LIMIT_RICHIESTE_SECS);
        while cronologia.front().is_some_and(|&ts| ts <= cutoff) {
            cronologia.pop_front();
        }
        if cronologia.len() >= MASSIME_RICHIESTE_CONTATTO_PER_FINESTRA {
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
        if let Ok(sessione_destinatario) = self.sessione_attiva(&destinatario) {
            eventi.push(EventoRelay::Consegna {
                sessione: sessione_destinatario.clone(),
                evento: EventoSessione::RichiestaContattoRicevuta {
                    tacitus_id: mittente,
                    nickname: mittente_nickname,
                    creato_il: ora,
                },
            });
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
        if rimossa && let Ok(sessione_destinatario) = self.sessione_attiva(&destinatario) {
            eventi.push(EventoRelay::Consegna {
                sessione: sessione_destinatario.clone(),
                evento: EventoSessione::RichiestaContattoRimossa {
                    richiesta: None,
                    tacitus_id: mittente,
                },
            });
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
                if era_presente
                    && let Ok(sessione_mittente) = self.sessione_attiva(&mittente_richiesta)
                {
                    eventi.push(EventoRelay::Consegna {
                        sessione: sessione_mittente.clone(),
                        evento: EventoSessione::RichiestaContattoRimossa {
                            richiesta: None,
                            tacitus_id: destinatario,
                        },
                    });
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
        if richiesta_rimossa && let Ok(sessione_destinatario) = self.sessione_attiva(&destinatario)
        {
            eventi.push(EventoRelay::Consegna {
                sessione: sessione_destinatario.clone(),
                evento: EventoSessione::RichiestaContattoRimossa {
                    richiesta: None,
                    tacitus_id: mittente,
                },
            });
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
        if let Ok(sessione_destinatario) = self.sessione_attiva(&destinatario) {
            eventi.push(EventoRelay::Consegna {
                sessione: sessione_destinatario.clone(),
                evento: EventoSessione::RelazioneTerminata {
                    tacitus_id: mittente,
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
        eventi.extend(self.rimuovi_inviti_gruppo_bloccati_per_identita(&mittente, esito_coda));
        if let Ok(sessione_destinatario) = self.sessione_attiva(&destinatario) {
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
                sessione: sessione_destinatario.clone(),
                evento: EventoSessione::RelazioneTerminata {
                    tacitus_id: mittente,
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
        let blocco = Blocco::new(mittente, destinatario.clone());
        if let Some(archivio) = self.archivio.as_ref()
            && archivio.rimuovi_blocco(&blocco).is_err()
        {
            tracing::warn!(evento = "errore_archivio_sblocco");
            return Err(ErroreRelay::ServizioNonDisponibile);
        }
        self.blocchi.remove(&blocco);
        Ok(vec![EventoRelay::Consegna {
            sessione: sessione.clone(),
            evento: EventoSessione::SbloccoConfermato {
                richiesta,
                tacitus_id: destinatario,
            },
        }])
    }

    pub(super) fn instrada(
        &self,
        sessione: SessionId,
        richiesta: RichiestaId,
        destinatario: TacitusId,
        tipo: TipoPayload,
        corpo: CorpoCifrato,
        esito_coda: &mut EsitoCodaRelay,
    ) -> Result<Vec<EventoRelay>, ErroreRelay> {
        let mittente = self.identita_della_sessione(&sessione)?.clone();
        let relazione = Relazione::new(mittente.clone(), destinatario.clone());
        if !self.relazioni.contains(&relazione) || self.esiste_blocco(&mittente, &destinatario) {
            return Err(ErroreRelay::ContattoNonDisponibile);
        }
        if let Ok(sessione_destinatario) = self.sessione_attiva(&destinatario) {
            return Ok(vec![EventoRelay::Instradamento {
                mittente: sessione,
                destinatario: sessione_destinatario.clone(),
                ricevuto: EventoSessione::PayloadRicevuto {
                    mittente,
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
            tipo,
            corpo,
        };
        self.accoda_evento_offline(
            &destinatario,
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
            && self.sessione_attiva(da).is_ok()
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
        let accettante_sessione = accettante_runtime.sessione.id().clone();
        let accettante_nickname = accettante_runtime.identita.nickname().to_owned();
        let accettante_features = accettante_runtime.features.clone();

        let (altro_sessione_attiva, altro_nickname, altro_presenza, altro_features) =
            if let Some(altro_runtime) = self.identita.get(altro) {
                let sessione_attiva = self.sessione_attiva(altro).ok().cloned();
                (
                    sessione_attiva,
                    altro_runtime.identita.nickname().to_owned(),
                    altro_runtime.sessione.presenza(),
                    altro_runtime.features.clone(),
                )
            } else if let Some((nickname, features)) = self.meta_identita(altro) {
                (None, nickname, Presenza::Offline, features)
            } else if let Some(pendente) = self
                .richieste_contatto
                .get(&(altro.clone(), accettante.clone()))
            {
                (
                    None,
                    pendente.mittente_nickname.clone(),
                    Presenza::Offline,
                    vec!["offline_delivery".to_owned()],
                )
            } else {
                return Err(ErroreRelay::ContattoNonDisponibile);
            };

        let offline_capable =
            has_offline_delivery(&accettante_features) && has_offline_delivery(&altro_features);
        if altro_sessione_attiva.is_none() && !offline_capable {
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

        let mut eventi = vec![EventoRelay::Consegna {
            sessione: accettante_sessione,
            evento: EventoSessione::RelazioneStabilita {
                tacitus_id: altro.clone(),
                nickname: altro_nickname,
                presenza: altro_presenza,
                peer_features: altro_features,
            },
        }];
        if let Some(sessione_altro) = altro_sessione_attiva {
            eventi.push(EventoRelay::Consegna {
                sessione: sessione_altro,
                evento: EventoSessione::RelazioneStabilita {
                    tacitus_id: accettante.clone(),
                    nickname: accettante_nickname,
                    presenza: Presenza::Online,
                    peer_features: accettante_features,
                },
            });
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
        let offline_capable = has_offline_delivery(&mittente_runtime.features)
            && has_offline_delivery(&destinatario_runtime.features);
        let mittente_sessione = mittente_runtime.sessione.id().clone();
        let mittente_nickname = mittente_runtime.identita.nickname().to_owned();
        let mittente_features = mittente_runtime.features.clone();
        let destinatario_sessione = destinatario_runtime.sessione.id().clone();
        let destinatario_nickname = destinatario_runtime.identita.nickname().to_owned();
        let destinatario_features = destinatario_runtime.features.clone();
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
        Ok(vec![
            EventoRelay::Consegna {
                sessione: mittente_sessione,
                evento: EventoSessione::RelazioneStabilita {
                    tacitus_id: destinatario.clone(),
                    nickname: destinatario_nickname,
                    presenza: Presenza::Online,
                    peer_features: destinatario_features,
                },
            },
            EventoRelay::Consegna {
                sessione: destinatario_sessione,
                evento: EventoSessione::RelazioneStabilita {
                    tacitus_id: mittente.clone(),
                    nickname: mittente_nickname,
                    presenza: Presenza::Online,
                    peer_features: mittente_features,
                },
            },
        ])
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
                    presenza: runtime.sessione.presenza(),
                    peer_features: runtime.features.clone(),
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
                },
            }]);
        }
        Err(ErroreRelay::ContattoNonDisponibile)
    }
}
