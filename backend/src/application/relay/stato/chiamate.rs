use std::collections::{BTreeMap, HashSet};

use crate::{
    application::relay::{ErroreRelay, EventoRelay, EventoSessione},
    domain::{
        chiamate::{
            CallId, MAX_GROUP_CALL_PARTICIPANTS, MotivoFineChiamata, PartecipanteChiamataGruppo,
            TipoSegnaleChiamataGruppo,
        },
        dispositivi::DeviceId,
        gruppi::GroupId,
        identita::TacitusId,
        relay::{CorpoCifrato, RichiestaId},
        relazioni::Relazione,
        sessioni::SessionId,
    },
};

use super::Relay;

const MAX_CHIAMATE_DIRETTE_PER_CHIAMANTE: usize = 8;

#[derive(Clone, Debug)]
pub(super) struct ChiamataDirettaAttiva {
    pub chiamante: TacitusId,
    pub chiamato: TacitusId,
    pub sessioni_chiamante: HashSet<(DeviceId, SessionId)>,
    pub sessioni_chiamato: HashSet<(DeviceId, SessionId)>,
    pub accettata: bool,
}

impl ChiamataDirettaAttiva {
    fn corrisponde_coppia(&self, prima: &TacitusId, seconda: &TacitusId) -> bool {
        (self.chiamante == *prima && self.chiamato == *seconda)
            || (self.chiamante == *seconda && self.chiamato == *prima)
    }

    fn inserisci_sessione_partecipante(
        &mut self,
        identita: &TacitusId,
        device_id: DeviceId,
        sessione: SessionId,
    ) {
        if self.chiamante == *identita {
            self.sessioni_chiamante.insert((device_id, sessione));
        } else if self.chiamato == *identita {
            self.sessioni_chiamato.insert((device_id, sessione));
        }
    }
}

pub(super) struct ComandoInvitaChiamata {
    pub sessione: SessionId,
    pub richiesta: RichiestaId,
    pub destinatario: TacitusId,
    pub call_id: CallId,
    pub video: bool,
    pub corpo: CorpoCifrato,
}

pub(super) struct ComandoAccettaChiamata {
    pub sessione: SessionId,
    pub richiesta: RichiestaId,
    pub destinatario: TacitusId,
    pub destinatario_device_id: Option<DeviceId>,
    pub call_id: CallId,
    pub video: bool,
    pub corpo: CorpoCifrato,
}

pub(super) struct ComandoIceChiamata {
    pub sessione: SessionId,
    pub richiesta: RichiestaId,
    pub destinatario: TacitusId,
    pub destinatario_device_id: Option<DeviceId>,
    pub call_id: CallId,
    pub corpo: CorpoCifrato,
}

pub(super) struct ComandoChiudiChiamata {
    pub sessione: SessionId,
    pub richiesta: RichiestaId,
    pub destinatario: TacitusId,
    pub destinatario_device_id: Option<DeviceId>,
    pub call_id: CallId,
    pub motivo: MotivoFineChiamata,
}

pub(super) struct ComandoStatoMediaChiamata {
    pub sessione: SessionId,
    pub richiesta: RichiestaId,
    pub destinatario: TacitusId,
    pub destinatario_device_id: Option<DeviceId>,
    pub call_id: CallId,
    pub corpo: CorpoCifrato,
}

pub(super) struct ComandoSegnaleChiamataGruppo {
    pub sessione: SessionId,
    pub richiesta: RichiestaId,
    pub group_id: GroupId,
    pub destinatario: TacitusId,
    pub destinatario_device_id: Option<DeviceId>,
    pub tipo: TipoSegnaleChiamataGruppo,
    pub corpo: CorpoCifrato,
}

impl Relay {
    fn valida_chiamata_diretta(
        &self,
        sessione: &SessionId,
        destinatario: &TacitusId,
    ) -> Result<(TacitusId, DeviceId), ErroreRelay> {
        let mittente = self.identita_della_sessione(sessione)?.clone();
        let mittente_device_id = self.device_id_della_sessione(sessione);
        if mittente == *destinatario {
            return Err(ErroreRelay::RichiestaNonValida);
        }
        let relazione = Relazione::new(mittente.clone(), destinatario.clone());
        if !self.relazioni.contains(&relazione) || self.esiste_blocco(&mittente, destinatario) {
            return Err(ErroreRelay::ContattoNonDisponibile);
        }
        Ok((mittente, mittente_device_id))
    }

    fn risolvi_sessioni_chiamata_diretta(
        &self,
        destinatario: &TacitusId,
        destinatario_device_id: Option<&DeviceId>,
    ) -> Result<Vec<SessionId>, ErroreRelay> {
        match destinatario_device_id {
            Some(target_dev) => {
                if self.dispositivo_revocato(destinatario, target_dev) {
                    return Err(ErroreRelay::ContattoNonDisponibile);
                }
                let sessione = self
                    .sessione_dispositivo_attiva(destinatario, target_dev)?
                    .clone();
                Ok(vec![sessione])
            }
            None => {
                let sessioni = self.tutte_sessioni_attive_identita(destinatario);
                if sessioni.is_empty() {
                    return Err(ErroreRelay::ContattoNonDisponibile);
                }
                Ok(sessioni)
            }
        }
    }

    fn costruisci_instradamento_chiamata(
        mittente: SessionId,
        mut destinatari: Vec<SessionId>,
        ricevuto: EventoSessione,
        conferma: EventoSessione,
    ) -> EventoRelay {
        if destinatari.len() == 1 {
            EventoRelay::Instradamento {
                mittente,
                destinatario: destinatari.remove(0),
                ricevuto,
                conferma,
            }
        } else {
            EventoRelay::InstradamentoMultiplo {
                mittente,
                destinatari,
                ricevuto,
                conferma,
            }
        }
    }

    fn registra_invito_chiamata_diretta(
        &mut self,
        call_id: &CallId,
        mittente: &TacitusId,
        destinatario: &TacitusId,
        mittente_device_id: &DeviceId,
        sessione: &SessionId,
    ) -> Result<(), ErroreRelay> {
        if let Some(esistente) = self.chiamate_dirette.get_mut(call_id) {
            if esistente.chiamante == *mittente && esistente.chiamato == *destinatario {
                esistente
                    .sessioni_chiamante
                    .insert((mittente_device_id.clone(), sessione.clone()));
                return Ok(());
            }
            return Err(ErroreRelay::RichiestaNonValida);
        }

        self.chiamate_dirette.retain(|_, chiamata| {
            !(chiamata.chiamante == *mittente && chiamata.chiamato == *destinatario)
        });

        let attive_chiamante = self
            .chiamate_dirette
            .values()
            .filter(|chiamata| chiamata.chiamante == *mittente)
            .count();
        if attive_chiamante >= MAX_CHIAMATE_DIRETTE_PER_CHIAMANTE {
            return Err(ErroreRelay::CapacitaEsaurita);
        }

        let mut sessioni_chiamante = HashSet::new();
        sessioni_chiamante.insert((mittente_device_id.clone(), sessione.clone()));
        self.chiamate_dirette.insert(
            call_id.clone(),
            ChiamataDirettaAttiva {
                chiamante: mittente.clone(),
                chiamato: destinatario.clone(),
                sessioni_chiamante,
                sessioni_chiamato: HashSet::new(),
                accettata: false,
            },
        );
        Ok(())
    }

    fn registra_sessione_chiamata_diretta(
        &mut self,
        call_id: &CallId,
        mittente: &TacitusId,
        destinatario: &TacitusId,
        mittente_device_id: &DeviceId,
        sessione: &SessionId,
    ) {
        if let Some(chiamata) = self.chiamate_dirette.get_mut(call_id)
            && chiamata.corrisponde_coppia(mittente, destinatario)
        {
            chiamata.inserisci_sessione_partecipante(
                mittente,
                mittente_device_id.clone(),
                sessione.clone(),
            );
        }
    }

    pub(super) fn invita_chiamata(
        &mut self,
        comando: ComandoInvitaChiamata,
    ) -> Result<Vec<EventoRelay>, ErroreRelay> {
        let ComandoInvitaChiamata {
            sessione,
            richiesta,
            destinatario,
            call_id,
            video,
            corpo,
        } = comando;
        let (mittente, mittente_device_id) =
            self.valida_chiamata_diretta(&sessione, &destinatario)?;
        let destinatari = self.risolvi_sessioni_chiamata_diretta(&destinatario, None)?;
        self.registra_invito_chiamata_diretta(
            &call_id,
            &mittente,
            &destinatario,
            &mittente_device_id,
            &sessione,
        )?;
        let ricevuto = EventoSessione::ChiamataInvitata {
            mittente,
            mittente_device_id: Some(mittente_device_id),
            call_id: call_id.clone(),
            video,
            corpo,
        };
        let conferma = EventoSessione::ChiamataInviata {
            richiesta,
            destinatario,
            call_id,
        };
        Ok(vec![Self::costruisci_instradamento_chiamata(
            sessione,
            destinatari,
            ricevuto,
            conferma,
        )])
    }

    pub(super) fn accetta_chiamata(
        &mut self,
        comando: ComandoAccettaChiamata,
    ) -> Result<Vec<EventoRelay>, ErroreRelay> {
        let ComandoAccettaChiamata {
            sessione,
            richiesta,
            destinatario,
            destinatario_device_id,
            call_id,
            video,
            corpo,
        } = comando;
        let (mittente, mittente_device_id) =
            self.valida_chiamata_diretta(&sessione, &destinatario)?;
        let destinatari =
            self.risolvi_sessioni_chiamata_diretta(&destinatario, destinatario_device_id.as_ref())?;
        if let Some(chiamata) = self.chiamate_dirette.get_mut(&call_id)
            && chiamata.chiamante == destinatario
            && chiamata.chiamato == mittente
        {
            chiamata.accettata = true;
            chiamata
                .sessioni_chiamato
                .insert((mittente_device_id.clone(), sessione.clone()));
        }
        let ricevuto = EventoSessione::ChiamataAccettata {
            mittente: mittente.clone(),
            mittente_device_id: Some(mittente_device_id.clone()),
            call_id: call_id.clone(),
            video,
            corpo,
        };
        let conferma = EventoSessione::ChiamataInviata {
            richiesta,
            destinatario,
            call_id: call_id.clone(),
        };
        let mut eventi = vec![Self::costruisci_instradamento_chiamata(
            sessione.clone(),
            destinatari,
            ricevuto,
            conferma,
        )];
        for attiva in self.tutte_sessioni_attive_identita(&mittente) {
            if attiva != sessione {
                eventi.push(EventoRelay::Consegna {
                    sessione: attiva,
                    evento: EventoSessione::ChiamataTerminata {
                        mittente: mittente.clone(),
                        mittente_device_id: Some(mittente_device_id.clone()),
                        call_id: call_id.clone(),
                        motivo: MotivoFineChiamata::AnsweredElsewhere,
                    },
                });
            }
        }
        Ok(eventi)
    }

    pub(super) fn invia_ice_chiamata(
        &mut self,
        comando: ComandoIceChiamata,
    ) -> Result<Vec<EventoRelay>, ErroreRelay> {
        let ComandoIceChiamata {
            sessione,
            richiesta,
            destinatario,
            destinatario_device_id,
            call_id,
            corpo,
        } = comando;
        let (mittente, mittente_device_id) =
            self.valida_chiamata_diretta(&sessione, &destinatario)?;
        let destinatari =
            self.risolvi_sessioni_chiamata_diretta(&destinatario, destinatario_device_id.as_ref())?;
        self.registra_sessione_chiamata_diretta(
            &call_id,
            &mittente,
            &destinatario,
            &mittente_device_id,
            &sessione,
        );
        let ricevuto = EventoSessione::IceChiamataRicevuto {
            mittente,
            mittente_device_id: Some(mittente_device_id),
            call_id: call_id.clone(),
            corpo,
        };
        let conferma = EventoSessione::ChiamataInviata {
            richiesta,
            destinatario,
            call_id,
        };
        Ok(vec![Self::costruisci_instradamento_chiamata(
            sessione,
            destinatari,
            ricevuto,
            conferma,
        )])
    }

    pub(super) fn chiudi_chiamata(
        &mut self,
        comando: ComandoChiudiChiamata,
    ) -> Result<Vec<EventoRelay>, ErroreRelay> {
        let ComandoChiudiChiamata {
            sessione,
            richiesta,
            destinatario,
            destinatario_device_id,
            call_id,
            motivo,
        } = comando;
        if motivo == MotivoFineChiamata::AnsweredElsewhere {
            return Err(ErroreRelay::RichiestaNonValida);
        }
        let (mittente, mittente_device_id) =
            self.valida_chiamata_diretta(&sessione, &destinatario)?;
        let destinatari =
            self.risolvi_sessioni_chiamata_diretta(&destinatario, destinatario_device_id.as_ref())?;
        if self
            .chiamate_dirette
            .get(&call_id)
            .is_some_and(|chiamata| chiamata.corrisponde_coppia(&mittente, &destinatario))
        {
            self.chiamate_dirette.remove(&call_id);
        }
        let ricevuto = EventoSessione::ChiamataTerminata {
            mittente: mittente.clone(),
            mittente_device_id: Some(mittente_device_id.clone()),
            call_id: call_id.clone(),
            motivo,
        };
        let conferma = EventoSessione::ChiamataInviata {
            richiesta,
            destinatario,
            call_id: call_id.clone(),
        };
        let mut eventi = vec![Self::costruisci_instradamento_chiamata(
            sessione.clone(),
            destinatari,
            ricevuto,
            conferma,
        )];
        if motivo == MotivoFineChiamata::Decline {
            for attiva in self.tutte_sessioni_attive_identita(&mittente) {
                if attiva != sessione {
                    eventi.push(EventoRelay::Consegna {
                        sessione: attiva,
                        evento: EventoSessione::ChiamataTerminata {
                            mittente: mittente.clone(),
                            mittente_device_id: Some(mittente_device_id.clone()),
                            call_id: call_id.clone(),
                            motivo: MotivoFineChiamata::Decline,
                        },
                    });
                }
            }
        }
        Ok(eventi)
    }

    pub(super) fn aggiorna_stato_media_chiamata(
        &mut self,
        comando: ComandoStatoMediaChiamata,
    ) -> Result<Vec<EventoRelay>, ErroreRelay> {
        let ComandoStatoMediaChiamata {
            sessione,
            richiesta,
            destinatario,
            destinatario_device_id,
            call_id,
            corpo,
        } = comando;
        let (mittente, mittente_device_id) =
            self.valida_chiamata_diretta(&sessione, &destinatario)?;
        let destinatari =
            self.risolvi_sessioni_chiamata_diretta(&destinatario, destinatario_device_id.as_ref())?;
        self.registra_sessione_chiamata_diretta(
            &call_id,
            &mittente,
            &destinatario,
            &mittente_device_id,
            &sessione,
        );
        let ricevuto = EventoSessione::StatoMediaChiamataRicevuto {
            mittente,
            mittente_device_id: Some(mittente_device_id),
            call_id: call_id.clone(),
            corpo,
        };
        let conferma = EventoSessione::ChiamataInviata {
            richiesta,
            destinatario,
            call_id,
        };
        Ok(vec![Self::costruisci_instradamento_chiamata(
            sessione,
            destinatari,
            ricevuto,
            conferma,
        )])
    }

    /// Removes a disconnected session from active 1:1 calls and emits `call.ended` to the peer when no participating sessions remain on that side.
    pub(super) fn disconnetti_sessione_da_chiamate_dirette(
        &mut self,
        identita: &TacitusId,
        device_id: &DeviceId,
        sessione: &SessionId,
        became_offline: bool,
    ) -> Vec<EventoRelay> {
        let chiave = (device_id.clone(), sessione.clone());
        let mut da_terminare: Vec<(CallId, TacitusId)> = Vec::new();

        for (call_id, chiamata) in &mut self.chiamate_dirette {
            if chiamata.chiamante == *identita {
                chiamata.sessioni_chiamante.remove(&chiave);
                if chiamata.sessioni_chiamante.is_empty() {
                    da_terminare.push((call_id.clone(), chiamata.chiamato.clone()));
                }
            } else if chiamata.chiamato == *identita {
                chiamata.sessioni_chiamato.remove(&chiave);
                let termina_accettata = chiamata.accettata && chiamata.sessioni_chiamato.is_empty();
                let termina_squillante = !chiamata.accettata && became_offline;
                if termina_accettata || termina_squillante {
                    da_terminare.push((call_id.clone(), chiamata.chiamante.clone()));
                }
            }
        }

        if da_terminare.is_empty() {
            return Vec::new();
        }
        da_terminare.sort_by(|(a, _), (b, _)| a.cmp(b));

        let mut eventi = Vec::new();
        for (call_id, destinatario_notifica) in da_terminare {
            self.chiamate_dirette.remove(&call_id);
            self.notifica_sessioni_identita(
                &destinatario_notifica,
                EventoSessione::ChiamataTerminata {
                    mittente: identita.clone(),
                    mittente_device_id: Some(device_id.clone()),
                    call_id,
                    motivo: MotivoFineChiamata::Hangup,
                },
                &mut eventi,
            );
        }
        eventi
    }

    /// Terminates any active 1:1 calls between `attore` and `controparte` (e.g. on contact removal or block) and notifies the remote peer.
    pub(super) fn chiudi_chiamate_dirette_tra(
        &mut self,
        attore: &TacitusId,
        attore_device_id: Option<DeviceId>,
        controparte: &TacitusId,
    ) -> Vec<EventoRelay> {
        let mut da_terminare: Vec<CallId> = self
            .chiamate_dirette
            .iter()
            .filter(|(_, chiamata)| chiamata.corrisponde_coppia(attore, controparte))
            .map(|(call_id, _)| call_id.clone())
            .collect();
        if da_terminare.is_empty() {
            return Vec::new();
        }
        da_terminare.sort();
        let mut eventi = Vec::new();
        for call_id in da_terminare {
            self.chiamate_dirette.remove(&call_id);
            self.notifica_sessioni_identita(
                controparte,
                EventoSessione::ChiamataTerminata {
                    mittente: attore.clone(),
                    mittente_device_id: attore_device_id.clone(),
                    call_id,
                    motivo: MotivoFineChiamata::Hangup,
                },
                &mut eventi,
            );
        }
        eventi
    }

    pub(super) fn partecipanti_chiamata_gruppo(
        &self,
        group_id: &GroupId,
    ) -> Vec<PartecipanteChiamataGruppo> {
        self.chiamate_gruppo
            .get(group_id)
            .map(Self::mappa_partecipanti_ordinati)
            .unwrap_or_default()
    }

    fn mappa_partecipanti_ordinati(
        mappa: &BTreeMap<(TacitusId, DeviceId), bool>,
    ) -> Vec<PartecipanteChiamataGruppo> {
        mappa
            .iter()
            .map(
                |((tacitus_id, device_id), video)| PartecipanteChiamataGruppo {
                    tacitus_id: tacitus_id.clone(),
                    device_id: Some(device_id.clone()),
                    video: *video,
                },
            )
            .collect()
    }

    pub(super) fn unisciti_chiamata_gruppo(
        &mut self,
        sessione: &SessionId,
        richiesta: RichiestaId,
        group_id: GroupId,
        video: bool,
    ) -> Result<Vec<EventoRelay>, ErroreRelay> {
        let mittente = self.identita_della_sessione(sessione)?.clone();
        let device_id = self.device_id_della_sessione(sessione);
        let altre_sessioni: Vec<SessionId> = {
            let gruppo = self.gruppo_attivo(&group_id)?;
            if !gruppo.membri_verificati.contains_key(&mittente)
                || !gruppo
                    .sessioni_online
                    .get(&mittente)
                    .is_some_and(|devs| devs.contains_key(&device_id))
            {
                return Err(ErroreRelay::GruppoNonDisponibile);
            }
            Self::gruppo_sessioni_tutte(gruppo)
                .into_iter()
                .filter_map(|(_, _, peer_session)| {
                    (peer_session != *sessione).then_some(peer_session)
                })
                .collect()
        };

        let chiave = (mittente.clone(), device_id.clone());
        let gia_presente = self
            .chiamate_gruppo
            .get(&group_id)
            .is_some_and(|partecipanti| partecipanti.contains_key(&chiave));
        let conteggio = self.chiamate_gruppo.get(&group_id).map_or(0, BTreeMap::len);
        if !gia_presente && conteggio >= MAX_GROUP_CALL_PARTICIPANTS {
            return Err(ErroreRelay::CapacitaEsaurita);
        }

        let mappa = self.chiamate_gruppo.entry(group_id.clone()).or_default();
        mappa.insert(chiave, video);
        let partecipanti = Self::mappa_partecipanti_ordinati(mappa);

        let mut eventi = vec![EventoRelay::Consegna {
            sessione: sessione.clone(),
            evento: EventoSessione::StatoChiamataGruppo {
                richiesta: Some(richiesta),
                group_id: group_id.clone(),
                partecipanti,
            },
        }];
        for peer_session in altre_sessioni {
            eventi.push(EventoRelay::Consegna {
                sessione: peer_session,
                evento: EventoSessione::PartecipanteChiamataGruppoEntrato {
                    group_id: group_id.clone(),
                    tacitus_id: mittente.clone(),
                    device_id: Some(device_id.clone()),
                    video,
                },
            });
        }
        Ok(eventi)
    }

    pub(super) fn lascia_chiamata_gruppo(
        &mut self,
        sessione: &SessionId,
        richiesta: RichiestaId,
        group_id: GroupId,
    ) -> Result<Vec<EventoRelay>, ErroreRelay> {
        let mittente = self.identita_della_sessione(sessione)?.clone();
        let device_id = self.device_id_della_sessione(sessione);
        let altre_sessioni: Vec<SessionId> = {
            let gruppo = self.gruppo_attivo(&group_id)?;
            if !gruppo.membri_verificati.contains_key(&mittente) {
                return Err(ErroreRelay::GruppoNonDisponibile);
            }
            Self::gruppo_sessioni_tutte(gruppo)
                .into_iter()
                .filter_map(|(_, _, peer_session)| {
                    (peer_session != *sessione).then_some(peer_session)
                })
                .collect()
        };

        let chiave = (mittente.clone(), device_id.clone());
        let (era_presente, partecipanti) =
            if let Some(mappa) = self.chiamate_gruppo.get_mut(&group_id) {
                let rimosso = mappa.remove(&chiave).is_some();
                let partecipanti = Self::mappa_partecipanti_ordinati(mappa);
                if mappa.is_empty() {
                    self.chiamate_gruppo.remove(&group_id);
                }
                (rimosso, partecipanti)
            } else {
                (false, Vec::new())
            };

        let mut eventi = vec![EventoRelay::Consegna {
            sessione: sessione.clone(),
            evento: EventoSessione::StatoChiamataGruppo {
                richiesta: Some(richiesta),
                group_id: group_id.clone(),
                partecipanti,
            },
        }];
        if era_presente {
            for peer_session in altre_sessioni {
                eventi.push(EventoRelay::Consegna {
                    sessione: peer_session,
                    evento: EventoSessione::PartecipanteChiamataGruppoUscito {
                        group_id: group_id.clone(),
                        tacitus_id: mittente.clone(),
                        device_id: Some(device_id.clone()),
                    },
                });
            }
        }
        Ok(eventi)
    }

    pub(super) fn segnala_chiamata_gruppo(
        &self,
        comando: ComandoSegnaleChiamataGruppo,
    ) -> Result<Vec<EventoRelay>, ErroreRelay> {
        let ComandoSegnaleChiamataGruppo {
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
                .is_none_or(|dev| dev == &mittente_device_id)
        {
            return Err(ErroreRelay::RichiestaNonValida);
        }
        let gruppo = self.gruppo_attivo(&group_id)?;
        if destinatario != mittente && self.esiste_blocco(&mittente, &destinatario) {
            return Err(ErroreRelay::ContattoNonDisponibile);
        }
        let Some(partecipanti) = self.chiamate_gruppo.get(&group_id) else {
            return Err(ErroreRelay::ContattoNonDisponibile);
        };
        if !partecipanti.contains_key(&(mittente.clone(), mittente_device_id.clone())) {
            return Err(ErroreRelay::ContattoNonDisponibile);
        }

        let destinatari: Vec<SessionId> = match destinatario_device_id.as_ref() {
            Some(target_dev) => {
                if !partecipanti.contains_key(&(destinatario.clone(), target_dev.clone())) {
                    return Err(ErroreRelay::ContattoNonDisponibile);
                }
                let target_session = gruppo
                    .sessioni_online
                    .get(&destinatario)
                    .and_then(|devs| devs.get(target_dev))
                    .map(|entry| entry.sessione.clone())
                    .ok_or(ErroreRelay::ContattoNonDisponibile)?;
                vec![target_session]
            }
            None => {
                let mut sessions = Vec::new();
                if let Some(devs) = gruppo.sessioni_online.get(&destinatario) {
                    for (tid, did) in partecipanti.keys() {
                        if tid == &destinatario
                            && !(tid == &mittente && did == &mittente_device_id)
                            && let Some(entry) = devs.get(did)
                        {
                            sessions.push(entry.sessione.clone());
                        }
                    }
                }
                if sessions.is_empty() {
                    return Err(ErroreRelay::ContattoNonDisponibile);
                }
                sessions
            }
        };

        let ricevuto = EventoSessione::SegnaleChiamataGruppoRicevuto {
            group_id: group_id.clone(),
            mittente,
            mittente_device_id: Some(mittente_device_id),
            tipo,
            corpo,
        };
        let conferma = EventoSessione::ChiamataInviata {
            richiesta,
            destinatario,
            call_id: CallId::from(&group_id),
        };
        Ok(vec![Self::costruisci_instradamento_chiamata(
            sessione,
            destinatari,
            ricevuto,
            conferma,
        )])
    }

    /// Removes a specific disconnected device from an active group call and returns broadcast leave events.
    pub(super) fn rimuovi_dispositivo_da_chiamata_gruppo(
        &mut self,
        group_id: &GroupId,
        identita: &TacitusId,
        device_id: &DeviceId,
        escludi_sessione: Option<&SessionId>,
    ) -> Vec<EventoRelay> {
        let rimosso = if let Some(mappa) = self.chiamate_gruppo.get_mut(group_id) {
            let removed = mappa
                .remove(&(identita.clone(), device_id.clone()))
                .is_some();
            if mappa.is_empty() {
                self.chiamate_gruppo.remove(group_id);
            }
            removed
        } else {
            false
        };
        if !rimosso {
            return Vec::new();
        }
        let Some(gruppo) = self.gruppi.get(group_id) else {
            return Vec::new();
        };
        Self::gruppo_sessioni_tutte(gruppo)
            .into_iter()
            .filter_map(|(_, _, peer_session)| {
                if escludi_sessione.is_some_and(|excluded| excluded == &peer_session) {
                    return None;
                }
                Some(EventoRelay::Consegna {
                    sessione: peer_session,
                    evento: EventoSessione::PartecipanteChiamataGruppoUscito {
                        group_id: group_id.clone(),
                        tacitus_id: identita.clone(),
                        device_id: Some(device_id.clone()),
                    },
                })
            })
            .collect()
    }

    /// Removes all active call devices for `identita` in `group_id` (on group leave or revocation) and notifies remaining online members.
    pub(super) fn rimuovi_identita_da_chiamata_gruppo(
        &mut self,
        group_id: &GroupId,
        identita: &TacitusId,
    ) -> Vec<EventoRelay> {
        let dispositivi_rimossi: Vec<DeviceId> =
            if let Some(mappa) = self.chiamate_gruppo.get_mut(group_id) {
                let da_rimuovere: Vec<DeviceId> = mappa
                    .keys()
                    .filter_map(|(tid, did)| (tid == identita).then_some(did.clone()))
                    .collect();
                for did in &da_rimuovere {
                    mappa.remove(&(identita.clone(), did.clone()));
                }
                if mappa.is_empty() {
                    self.chiamate_gruppo.remove(group_id);
                }
                da_rimuovere
            } else {
                Vec::new()
            };
        if dispositivi_rimossi.is_empty() {
            return Vec::new();
        }
        let Some(gruppo) = self.gruppi.get(group_id) else {
            return Vec::new();
        };
        let destinatari: Vec<SessionId> = Self::gruppo_sessioni_tutte(gruppo)
            .into_iter()
            .filter_map(|(member_id, _, peer_session)| {
                (member_id != *identita).then_some(peer_session)
            })
            .collect();
        let mut eventi = Vec::new();
        for did in dispositivi_rimossi {
            for peer_session in &destinatari {
                eventi.push(EventoRelay::Consegna {
                    sessione: peer_session.clone(),
                    evento: EventoSessione::PartecipanteChiamataGruppoUscito {
                        group_id: group_id.clone(),
                        tacitus_id: identita.clone(),
                        device_id: Some(did.clone()),
                    },
                });
            }
        }
        eventi
    }

    /// Tears down an active group call when the group is dissolved and notifies remaining online sessions.
    pub(super) fn chiudi_chiamata_gruppo_sciolto(
        &mut self,
        group_id: &GroupId,
        sessioni_gruppo: &[(TacitusId, DeviceId, SessionId)],
    ) -> Vec<EventoRelay> {
        let Some(partecipanti) = self.chiamate_gruppo.remove(group_id) else {
            return Vec::new();
        };
        let mut eventi = Vec::new();
        for (tid, did) in partecipanti.into_keys() {
            for (member_id, member_dev, peer_session) in sessioni_gruppo {
                if member_id == &tid && member_dev == &did {
                    continue;
                }
                eventi.push(EventoRelay::Consegna {
                    sessione: peer_session.clone(),
                    evento: EventoSessione::PartecipanteChiamataGruppoUscito {
                        group_id: group_id.clone(),
                        tacitus_id: tid.clone(),
                        device_id: Some(did.clone()),
                    },
                });
            }
        }
        eventi
    }
}
