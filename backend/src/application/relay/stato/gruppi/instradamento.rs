use crate::{
    application::{
        ports::archivio_relay::EsitoAccodamentoOffline,
        relay::{ErroreRelay, EventoRelay, EventoSessione},
    },
    domain::{
        dispositivi::DeviceId,
        gruppi::GroupId,
        identita::TacitusId,
        relay::{CorpoCifrato, RichiestaId},
        sessioni::SessionId,
    },
};

use super::{
    super::{EsitoCodaRelay, Relay, RichiestaAccodamentoOffline},
    ComandoInstradamentoPairwiseGruppo,
};

impl Relay {
    pub(in crate::application::relay::stato) fn instrada_pairwise_gruppo(
        &mut self,
        comando: ComandoInstradamentoPairwiseGruppo,
        esito_coda: &mut EsitoCodaRelay,
    ) -> Result<Vec<EventoRelay>, ErroreRelay> {
        let ComandoInstradamentoPairwiseGruppo {
            sessione,
            richiesta,
            group_id,
            destinatario,
            destinatario_device_id,
            tipo,
            corpo,
        } = comando;
        let mittente = self.identita_della_sessione(&sessione)?.clone();
        let mittente_device_id = self.device_id_della_sessione(&sessione);
        if destinatario == mittente
            && destinatario_device_id
                .as_ref()
                .is_none_or(|d| d == &mittente_device_id)
        {
            return Err(ErroreRelay::RichiestaNonValida);
        }
        let gruppo = self.gruppo_attivo(&group_id)?;
        if !gruppo
            .sessioni_online
            .get(&mittente)
            .is_some_and(|devs| devs.contains_key(&mittente_device_id))
        {
            return Err(ErroreRelay::GruppoNonDisponibile);
        }
        if !gruppo.membri_verificati.contains_key(&destinatario)
            || (destinatario != mittente && self.esiste_blocco(&mittente, &destinatario))
        {
            return Err(ErroreRelay::ContattoNonDisponibile);
        }

        let sessione_destinatario = match destinatario_device_id.as_ref() {
            Some(target_dev) => {
                if self.dispositivo_revocato(&destinatario, target_dev) {
                    return Err(ErroreRelay::ContattoNonDisponibile);
                }
                gruppo
                    .sessioni_online
                    .get(&destinatario)
                    .and_then(|devs| devs.get(target_dev))
                    .map(|entry| entry.sessione.clone())
            }
            None => Self::gruppo_sessione_piu_recente(gruppo, &destinatario),
        };

        let ricevuto = EventoSessione::PayloadPairwiseGruppoRicevuto {
            group_id: group_id.clone(),
            mittente: mittente.clone(),
            mittente_device_id: Some(mittente_device_id),
            tipo,
            corpo,
        };
        let conferma = EventoSessione::PayloadPairwiseGruppoInviato {
            richiesta,
            group_id,
            destinatario: destinatario.clone(),
            tipo,
        };

        if let Some(sessione_destinatario) = sessione_destinatario {
            return Ok(vec![EventoRelay::Instradamento {
                mittente: sessione,
                destinatario: sessione_destinatario,
                ricevuto,
                conferma,
            }]);
        }

        let offline_permesso = if destinatario_device_id.is_some() && destinatario == mittente {
            self.archivio.is_some() && self.identita_ha_offline_delivery(&mittente)
        } else {
            self.puo_accodare_tra(&mittente, &destinatario)
        };
        if !offline_permesso {
            return Err(ErroreRelay::ContattoNonDisponibile);
        }

        let notifica_push = !self.identita_online(&destinatario);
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
            evento: conferma,
        });
        Ok(eventi)
    }

    pub(in crate::application::relay::stato) fn instrada_messaggio_gruppo(
        &mut self,
        sessione: SessionId,
        richiesta: RichiestaId,
        group_id: GroupId,
        corpo: CorpoCifrato,
        esito_coda: &mut EsitoCodaRelay,
    ) -> Result<Vec<EventoRelay>, ErroreRelay> {
        let mittente = self.identita_della_sessione(&sessione)?.clone();
        let mittente_device_id = self.device_id_della_sessione(&sessione);
        let gruppo = self.gruppo_attivo(&group_id)?;
        if !gruppo
            .sessioni_online
            .get(&mittente)
            .is_some_and(|devs| devs.contains_key(&mittente_device_id))
        {
            return Err(ErroreRelay::GruppoNonDisponibile);
        }
        let mut peer_ids: Vec<&TacitusId> = gruppo
            .membri_verificati
            .keys()
            .filter(|id| *id != &mittente && !self.esiste_blocco(&mittente, id))
            .collect();
        peer_ids.sort();

        let ora = self.ora_unix_corrente();
        let ricevuto = EventoSessione::MessaggioGruppoRicevuto {
            group_id: group_id.clone(),
            mittente: mittente.clone(),
            mittente_device_id: Some(mittente_device_id),
            corpo,
        };

        let mut destinatari_online = Vec::new();
        for (member_id, _, member_session) in Self::gruppo_sessioni_tutte(gruppo) {
            if member_session == sessione {
                continue;
            }
            if member_id != mittente && self.esiste_blocco(&mittente, &member_id) {
                continue;
            }
            destinatari_online.push(member_session);
        }

        let mut eventi_coda = Vec::new();
        let mut accodati = 0_u32;
        let mut rifiutati_pieni = 0_u32;

        let mut destinatari_offline: Vec<(TacitusId, Option<DeviceId>)> = Vec::new();
        let mut push_flags: Vec<bool> = Vec::new();
        for peer_id in peer_ids {
            if gruppo
                .sessioni_online
                .get(peer_id)
                .is_some_and(|devs| !devs.is_empty())
            {
                continue;
            }
            if !self.puo_accodare_tra(&mittente, peer_id) {
                continue;
            }
            // Active WebSocket sessions that have not sent group.join yet still drain via group.join without Web Push.
            push_flags.push(!self.identita_online(peer_id));
            destinatari_offline.push((peer_id.clone(), None));
        }

        if !destinatari_offline.is_empty()
            && let Some(archivio) = self.archivio.as_ref()
        {
            match archivio.accoda_eventi_offline_batch(&destinatari_offline, &ricevuto, ora) {
                Ok(esiti) => {
                    for (((peer_id, _), notifica_push), esito) in
                        destinatari_offline.into_iter().zip(push_flags).zip(esiti)
                    {
                        match esito {
                            EsitoAccodamentoOffline::Accodato {
                                scaduti_rimossi, ..
                            } => {
                                if scaduti_rimossi > 0 {
                                    esito_coda.expired += scaduti_rimossi as u64;
                                }
                                esito_coda.enqueued += 1;
                                esito_coda.queue_changed = true;
                                accodati += 1;
                                if notifica_push {
                                    eventi_coda.push(EventoRelay::ElementoAccodatoOffline {
                                        destinatario: peer_id,
                                    });
                                }
                            }
                            EsitoAccodamentoOffline::CodaPiena { scaduti_rimossi } => {
                                if scaduti_rimossi > 0 {
                                    esito_coda.expired += scaduti_rimossi as u64;
                                    esito_coda.queue_changed = true;
                                }
                                esito_coda.rejected_full += 1;
                                rifiutati_pieni += 1;
                            }
                            EsitoAccodamentoOffline::PayloadTroppoGrande => {
                                return Err(ErroreRelay::PayloadTroppoGrande);
                            }
                        }
                    }
                }
                Err(_) => {
                    tracing::warn!(evento = "errore_archivio_accoda_offline_batch");
                    if destinatari_online.is_empty() && accodati == 0 {
                        return Err(ErroreRelay::ServizioNonDisponibile);
                    }
                }
            }
        }

        if destinatari_online.is_empty() && accodati == 0 && rifiutati_pieni > 0 {
            return Err(ErroreRelay::CodaOfflinePiena);
        }

        let mut eventi = vec![EventoRelay::InstradamentoMultiplo {
            mittente: sessione,
            destinatari: destinatari_online,
            ricevuto,
            conferma: EventoSessione::MessaggioGruppoInviato {
                richiesta,
                group_id,
                accodati,
            },
        }];
        eventi.extend(eventi_coda);
        Ok(eventi)
    }
}
