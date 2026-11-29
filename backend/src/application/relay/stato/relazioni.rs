use std::collections::HashSet;

use crate::{
    application::relay::{ErroreRelay, EsitoRiconnessioni, EventoRelay, EventoSessione},
    domain::{
        identita::TacitusId,
        relay::{CorpoCifrato, RichiestaId, TipoPayload},
        relazioni::{
            Blocco, IntentoDiContatto, MASSIMO_BLOCCHI_PER_IDENTITA, MASSIMO_INTENTI_RICONNESSIONE,
            Relazione, RicevutaRiconnessione,
        },
        sessioni::{Presenza, SessionId, has_offline_delivery},
    },
};

use super::{EsitoCodaRelay, Relay};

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
        let intento = IntentoDiContatto::new(mittente, destinatario.clone());
        self.intenti.remove(&intento);
        self.intenti_riconnessione.remove(&intento);
        Ok(vec![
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
                    tacitus_id: destinatario,
                },
            },
        ])
    }

    pub(super) fn rimuovi_relazione(
        &mut self,
        sessione: &SessionId,
        richiesta: RichiestaId,
        destinatario: TacitusId,
    ) -> Result<Vec<EventoRelay>, ErroreRelay> {
        let mittente = self.identita_della_sessione(sessione)?.clone();
        if let Some(archivio) = self.archivio.as_ref()
            && archivio
                .rimuovi_relazione(&mittente, &destinatario)
                .is_err()
        {
            tracing::warn!(evento = "errore_archivio_rimuovi_relazione");
            return Err(ErroreRelay::ServizioNonDisponibile);
        }
        let relazione = Relazione::new(mittente.clone(), destinatario.clone());
        self.relazioni.remove(&relazione);
        self.relazioni_offline_capable.remove(&relazione);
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
