use std::collections::HashSet;

use crate::domain::{
    gruppi::GroupId,
    identita::{IdentitaAutenticata, TacitusId},
    relazioni::{Blocco, MASSIMO_BLOCCHI_PER_IDENTITA},
    sessioni::{Presenza, SessionId, StatoSessione, has_offline_delivery},
};

use super::{ErroreRelay, EventoRelay, IdentitaRegistrata, Relay};
use crate::application::relay::{EventoSessione, MotivoChiusura};

impl Relay {
    pub fn registra(
        &mut self,
        identita: IdentitaAutenticata,
        sessione: SessionId,
        blocchi: Vec<Blocco>,
        features: Vec<String>,
    ) -> Result<Vec<EventoRelay>, ErroreRelay> {
        let tacitus_id = identita.tacitus_id().clone();
        self.valida_blocchi(&tacitus_id, &blocchi)?;
        if !self.identita.contains_key(&tacitus_id) && self.identita.len() >= 1024 {
            return Err(ErroreRelay::CapacitaEsaurita);
        }
        let mut eventi = Vec::new();
        let ora = Self::ora_unix_corrente();

        if let Some(esistente) = self.identita.get(&tacitus_id) {
            if esistente.identita.nickname() != identita.nickname()
                || esistente.identita.documento_pubblico() != identita.documento_pubblico()
            {
                return Err(ErroreRelay::CollisioneIdentita);
            }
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

        let ha_offline = has_offline_delivery(&features);
        if let Some(archivio) = self.archivio.as_ref() {
            let _ = archivio.salva_meta_identita(&tacitus_id, identita.nickname(), &features, ora);
            if !ha_offline {
                self.relazioni_offline_capable
                    .retain(|rel| !rel.contiene(&tacitus_id));
                let _ = archivio.declassa_relazioni_offline(&tacitus_id, ora);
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
        eventi.extend(self.sincronizza_blocchi(&tacitus_id, blocchi));
        eventi.push(EventoRelay::Consegna {
            sessione: sessione.clone(),
            evento: EventoSessione::AutenticazioneCompletata {
                nickname: identita.nickname().to_owned(),
                tacitus_id: tacitus_id.clone(),
            },
        });
        eventi.extend(self.snapshot_relazioni(&tacitus_id, &sessione));
        if ha_offline {
            let mut inviti_gia_drenati = HashSet::new();
            if let Some(archivio) = self.archivio.as_ref() {
                let (voci, scaduti) = archivio.drena_coda_offline(&tacitus_id, ora);
                if scaduti > 0 {
                    eventi.push(EventoRelay::ScadutiOffline { conteggio: scaduti });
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
                let _ = archivio.rimuovi_coda_destinatario(&tacitus_id);
            }
            eventi.extend(self.snapshot_inviti_gruppo_escludendo(
                &tacitus_id,
                &sessione,
                &HashSet::<(GroupId, u64)>::new(),
            ));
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
    ) -> Vec<EventoRelay> {
        if let Some(archivio) = self.archivio.as_ref() {
            let _ = archivio.sostituisci_blocchi(identita, &nuovi_blocchi);
        }
        let identita_bloccate: Vec<_> = nuovi_blocchi
            .iter()
            .map(|blocco| blocco.verso.clone())
            .collect();
        self.blocchi.retain(|blocco| &blocco.da != identita);
        self.blocchi.extend(nuovi_blocchi);
        for bloccata in &identita_bloccate {
            self.rimuovi_intenti_reciproci(identita, bloccata);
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
                let _ = archivio.rimuovi_coda_per_blocco(identita, &altra);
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
        eventi.extend(self.rimuovi_inviti_gruppo_bloccati_per_identita(identita));
        for relazione in da_rimuovere {
            let Some(altra) = relazione.altra(identita).cloned() else {
                continue;
            };
            self.relazioni.remove(&relazione);
            self.relazioni_offline_capable.remove(&relazione);
            if let Some(archivio) = self.archivio.as_ref() {
                let _ = archivio.rimuovi_relazione(identita, &altra);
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
}
