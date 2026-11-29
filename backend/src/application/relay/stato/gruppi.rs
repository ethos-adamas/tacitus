use std::collections::HashMap;

use crate::{
    application::relay::{ErroreRelay, EventoRelay, EventoSessione},
    domain::{
        gruppi::{
            GroupId, MASSIME_REVOCHE_PER_GRUPPO, MASSIMI_GRUPPI_IN_MEMORIA,
            MASSIMO_GRUPPI_PER_IDENTITA, MASSIMO_INVITI_PER_GRUPPO, MASSIMO_MEMBRI_PER_GRUPPO,
            MembroGruppoOnline, NomeGruppo, RevocaGruppo, TipoPayloadPairwiseGruppo,
            documento_creatore_atteso, documento_da_identita, verifica_certificato_membro,
            verifica_scioglimento_gruppo,
        },
        identita::TacitusId,
        relay::{CorpoCifrato, RichiestaId},
        sessioni::SessionId,
    },
};

use super::{GruppoScioltoTombstone, InvitoGruppoPendente, Relay, StanzaGruppo};

impl Relay {
    #[allow(clippy::too_many_arguments)]
    pub(super) fn unisciti_al_gruppo(
        &mut self,
        sessione: &SessionId,
        richiesta: RichiestaId,
        group_id: GroupId,
        nome: NomeGruppo,
        creatore_id: TacitusId,
        creatore_nickname: String,
        creatore_chiave_pubblica: Vec<u8>,
        epoca: u64,
        firma: Vec<u8>,
        revoche: Vec<RevocaGruppo>,
    ) -> Result<Vec<EventoRelay>, ErroreRelay> {
        let mittente = self.identita_della_sessione(sessione)?.clone();
        if epoca == 0 || revoche.len() > MASSIME_REVOCHE_PER_GRUPPO {
            return Err(ErroreRelay::RichiestaNonValida);
        }
        let creatore_doc =
            documento_creatore_atteso(&creatore_id, &creatore_nickname, &creatore_chiave_pubblica)
                .map_err(|_| ErroreRelay::RichiestaNonValida)?;
        if !verifica_certificato_membro(&group_id, &creatore_doc, &mittente, epoca, &nome, &firma) {
            return Err(ErroreRelay::RichiestaNonValida);
        }
        for revoca in &revoche {
            if !revoca.verifica(&group_id, &creatore_doc) {
                return Err(ErroreRelay::RichiestaNonValida);
            }
        }
        if self
            .gruppi_sciolti
            .contains_key(&(group_id.clone(), creatore_id.clone()))
        {
            return Err(ErroreRelay::GruppoSciolto);
        }

        if let Some(stanza) = self.gruppi.get(&group_id) {
            if stanza.creatore_id != creatore_id || stanza.nome != nome {
                return Err(ErroreRelay::RichiestaNonValida);
            }
            let gia_membro = stanza.membri_online.contains_key(&mittente);
            let gia_partecipante = Self::identita_partecipa_al_gruppo(stanza, &mittente);
            if !gia_partecipante
                && self.conteggio_gruppi_attivi(&mittente) >= MASSIMO_GRUPPI_PER_IDENTITA
            {
                return Err(ErroreRelay::TroppiGruppi);
            }
            if !gia_membro && stanza.membri_online.len() >= MASSIMO_MEMBRI_PER_GRUPPO {
                return Err(ErroreRelay::GruppoNonDisponibile);
            }
            if stanza
                .revoche
                .get(&mittente)
                .is_some_and(|r| r.epoca >= epoca)
            {
                return Err(ErroreRelay::MembroGruppoRevocato);
            }
        } else {
            if self.conteggio_gruppi_attivi(&mittente) >= MASSIMO_GRUPPI_PER_IDENTITA {
                return Err(ErroreRelay::TroppiGruppi);
            }
            if self.gruppi.len() >= MASSIMI_GRUPPI_IN_MEMORIA {
                return Err(ErroreRelay::CapacitaEsaurita);
            }
        }

        if revoche
            .iter()
            .any(|r| r.destinatario == mittente && r.epoca >= epoca)
        {
            return Err(ErroreRelay::MembroGruppoRevocato);
        }

        let nickname = self
            .identita
            .get(&mittente)
            .ok_or(ErroreRelay::AutenticazioneFallita)?
            .identita
            .nickname()
            .to_owned();

        let stanza = self
            .gruppi
            .entry(group_id.clone())
            .or_insert_with(|| StanzaGruppo {
                group_id: group_id.clone(),
                nome: nome.clone(),
                creatore_id: creatore_id.clone(),
                membri_online: HashMap::new(),
                inviti_pendenti: HashMap::new(),
                revoche: HashMap::new(),
            });

        let mut revoche_espulse = Vec::new();
        for revoca in revoche {
            let aggiorna = match stanza.revoche.get(&revoca.destinatario) {
                Some(esistente) => revoca.epoca > esistente.epoca,
                None => stanza.revoche.len() < MASSIME_REVOCHE_PER_GRUPPO,
            };
            if aggiorna {
                let target_id = revoca.destinatario.clone();
                let target_epoca = revoca.epoca;
                stanza.revoche.insert(target_id.clone(), revoca.clone());
                if stanza
                    .inviti_pendenti
                    .get(&target_id)
                    .is_some_and(|inv| inv.epoca <= target_epoca)
                {
                    stanza.inviti_pendenti.remove(&target_id);
                }
                if stanza
                    .membri_online
                    .get(&target_id)
                    .is_some_and(|m| m.epoca <= target_epoca)
                {
                    stanza.membri_online.remove(&target_id);
                    revoche_espulse.push(revoca);
                }
            }
        }

        if stanza
            .inviti_pendenti
            .get(&mittente)
            .is_some_and(|inv| inv.epoca <= epoca)
        {
            stanza.inviti_pendenti.remove(&mittente);
        }

        let gia_online = stanza.membri_online.contains_key(&mittente);
        let epoca_effettiva = stanza
            .membri_online
            .get(&mittente)
            .map_or(epoca, |esistente| esistente.epoca.max(epoca));
        let membro = MembroGruppoOnline {
            tacitus_id: mittente.clone(),
            nickname,
            epoca: epoca_effettiva,
        };
        stanza
            .membri_online
            .insert(mittente.clone(), membro.clone());

        let stato_membri = Self::membri_ordinati(stanza);
        let stato_revoche = Self::revoche_ordinate(stanza);
        let altri_online: Vec<TacitusId> = stanza
            .membri_online
            .keys()
            .filter(|id| *id != &mittente)
            .cloned()
            .collect();

        let mut eventi = vec![EventoRelay::Consegna {
            sessione: sessione.clone(),
            evento: EventoSessione::StatoGruppo {
                richiesta,
                group_id: group_id.clone(),
                nome,
                creatore_id,
                membri: stato_membri,
                revoche: stato_revoche,
            },
        }];

        if !gia_online {
            for peer_id in &altri_online {
                if let Ok(sessione_peer) = self.sessione_attiva(peer_id) {
                    eventi.push(EventoRelay::Consegna {
                        sessione: sessione_peer.clone(),
                        evento: EventoSessione::MembroGruppoOnline {
                            group_id: group_id.clone(),
                            membro: membro.clone(),
                        },
                    });
                }
            }
        }

        for revoca in revoche_espulse {
            for peer_id in &altri_online {
                if let Ok(sessione_peer) = self.sessione_attiva(peer_id) {
                    eventi.push(EventoRelay::Consegna {
                        sessione: sessione_peer.clone(),
                        evento: EventoSessione::MembroGruppoRimosso {
                            richiesta: None,
                            group_id: group_id.clone(),
                            revoca: revoca.clone(),
                        },
                    });
                }
            }
            if let Ok(sessione_target) = self.sessione_attiva(&revoca.destinatario) {
                eventi.push(EventoRelay::Consegna {
                    sessione: sessione_target.clone(),
                    evento: EventoSessione::MembroGruppoRimosso {
                        richiesta: None,
                        group_id: group_id.clone(),
                        revoca,
                    },
                });
            }
        }

        Ok(eventi)
    }

    #[allow(clippy::too_many_arguments)]
    pub(super) fn invia_invito_gruppo(
        &mut self,
        sessione: &SessionId,
        richiesta: RichiestaId,
        group_id: GroupId,
        nome: NomeGruppo,
        destinatario: TacitusId,
        creatore_nickname: String,
        creatore_chiave_pubblica: Vec<u8>,
        epoca: u64,
        firma: Vec<u8>,
    ) -> Result<Vec<EventoRelay>, ErroreRelay> {
        let mittente = self.identita_della_sessione(sessione)?.clone();
        if destinatario == mittente || epoca == 0 {
            return Err(ErroreRelay::RichiestaNonValida);
        }
        let creatore_doc =
            documento_creatore_atteso(&mittente, &creatore_nickname, &creatore_chiave_pubblica)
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

        if self
            .gruppi_sciolti
            .contains_key(&(group_id.clone(), mittente.clone()))
        {
            return Err(ErroreRelay::GruppoSciolto);
        }

        if let Some(stanza) = self.gruppi.get(&group_id) {
            if stanza.creatore_id != mittente || stanza.nome != nome {
                return Err(ErroreRelay::RichiestaNonValida);
            }
            if self.esiste_blocco(&mittente, &destinatario) {
                return Err(ErroreRelay::ContattoNonDisponibile);
            }
            if stanza.membri_online.contains_key(&destinatario) {
                return Err(ErroreRelay::RichiestaNonValida);
            }
            if stanza
                .revoche
                .get(&destinatario)
                .is_some_and(|r| r.epoca >= epoca)
            {
                return Err(ErroreRelay::MembroGruppoRevocato);
            }
            if stanza
                .inviti_pendenti
                .get(&destinatario)
                .is_some_and(|inv| inv.epoca > epoca)
            {
                return Err(ErroreRelay::RichiestaNonValida);
            }
            if !Self::identita_partecipa_al_gruppo(stanza, &mittente)
                && self.conteggio_gruppi_attivi(&mittente) >= MASSIMO_GRUPPI_PER_IDENTITA
            {
                return Err(ErroreRelay::TroppiGruppi);
            }
            if !stanza.inviti_pendenti.contains_key(&destinatario)
                && stanza.inviti_pendenti.len() >= MASSIMO_INVITI_PER_GRUPPO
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

        let nickname_canonico = creatore_doc.nickname().to_owned();
        let invito = InvitoGruppoPendente {
            nome: nome.clone(),
            creatore_id: mittente.clone(),
            creatore_nickname: nickname_canonico.clone(),
            creatore_chiave_pubblica: creatore_chiave_pubblica.clone(),
            epoca,
            firma: firma.clone(),
        };

        let stanza = self
            .gruppi
            .entry(group_id.clone())
            .or_insert_with(|| StanzaGruppo {
                group_id: group_id.clone(),
                nome: nome.clone(),
                creatore_id: mittente.clone(),
                membri_online: HashMap::new(),
                inviti_pendenti: HashMap::new(),
                revoche: HashMap::new(),
            });
        stanza.inviti_pendenti.insert(destinatario.clone(), invito);

        let mut eventi = vec![EventoRelay::Consegna {
            sessione: sessione.clone(),
            evento: EventoSessione::InvitoGruppoInviato {
                richiesta,
                group_id: group_id.clone(),
                destinatario: destinatario.clone(),
            },
        }];

        if let Ok(sessione_target) = self.sessione_attiva(&destinatario) {
            eventi.push(EventoRelay::Consegna {
                sessione: sessione_target.clone(),
                evento: EventoSessione::InvitoGruppoRicevuto {
                    group_id,
                    nome,
                    creatore_id: mittente,
                    creatore_nickname: nickname_canonico,
                    creatore_chiave_pubblica,
                    epoca,
                    firma,
                },
            });
        }

        Ok(eventi)
    }

    pub(super) fn annulla_invito_gruppo(
        &mut self,
        sessione: &SessionId,
        richiesta: RichiestaId,
        group_id: GroupId,
        destinatario: TacitusId,
    ) -> Result<Vec<EventoRelay>, ErroreRelay> {
        let mittente = self.identita_della_sessione(sessione)?.clone();
        if self
            .gruppi_sciolti
            .contains_key(&(group_id.clone(), mittente.clone()))
        {
            return Err(ErroreRelay::GruppoSciolto);
        }
        let stanza = self
            .gruppi
            .get_mut(&group_id)
            .ok_or(ErroreRelay::GruppoNonDisponibile)?;
        if stanza.creatore_id != mittente {
            return Err(ErroreRelay::RichiestaNonValida);
        }
        if stanza.inviti_pendenti.remove(&destinatario).is_none() {
            return Err(ErroreRelay::GruppoNonDisponibile);
        }
        self.rimuovi_stanza_se_inattiva(&group_id);

        let mut eventi = vec![EventoRelay::Consegna {
            sessione: sessione.clone(),
            evento: EventoSessione::InvitoGruppoAnnullato {
                richiesta: Some(richiesta),
                group_id: group_id.clone(),
                destinatario: destinatario.clone(),
            },
        }];
        if let Ok(sessione_target) = self.sessione_attiva(&destinatario) {
            eventi.push(EventoRelay::Consegna {
                sessione: sessione_target.clone(),
                evento: EventoSessione::InvitoGruppoAnnullato {
                    richiesta: None,
                    group_id,
                    destinatario,
                },
            });
        }
        Ok(eventi)
    }

    pub(super) fn rispondi_invito_gruppo(
        &mut self,
        sessione: &SessionId,
        richiesta: RichiestaId,
        group_id: GroupId,
        accettato: bool,
    ) -> Result<Vec<EventoRelay>, ErroreRelay> {
        let mittente = self.identita_della_sessione(sessione)?.clone();

        let (creatore_id, invito) = {
            let stanza = self.stanza_attiva(&group_id)?;
            let invito = stanza
                .inviti_pendenti
                .get(&mittente)
                .cloned()
                .ok_or(ErroreRelay::GruppoNonDisponibile)?;
            (stanza.creatore_id.clone(), invito)
        };

        if self.esiste_blocco(&creatore_id, &mittente) {
            if let Some(stanza) = self.gruppi.get_mut(&group_id) {
                stanza.inviti_pendenti.remove(&mittente);
            }
            self.rimuovi_stanza_se_inattiva(&group_id);
            return Err(ErroreRelay::ContattoNonDisponibile);
        }

        if !accettato {
            if let Some(stanza) = self.gruppi.get_mut(&group_id) {
                stanza.inviti_pendenti.remove(&mittente);
            }
            self.rimuovi_stanza_se_inattiva(&group_id);

            let mut eventi = vec![EventoRelay::Consegna {
                sessione: sessione.clone(),
                evento: EventoSessione::InvitoGruppoRifiutato {
                    richiesta: Some(richiesta),
                    group_id: group_id.clone(),
                    destinatario: mittente.clone(),
                },
            }];
            if let Ok(sessione_creatore) = self.sessione_attiva(&creatore_id) {
                eventi.push(EventoRelay::Consegna {
                    sessione: sessione_creatore.clone(),
                    evento: EventoSessione::InvitoGruppoRifiutato {
                        richiesta: None,
                        group_id,
                        destinatario: mittente,
                    },
                });
            }
            return Ok(eventi);
        }

        let stanza = self
            .gruppi
            .get(&group_id)
            .ok_or(ErroreRelay::GruppoNonDisponibile)?;
        if stanza
            .revoche
            .get(&mittente)
            .is_some_and(|r| r.epoca >= invito.epoca)
        {
            if let Some(stanza) = self.gruppi.get_mut(&group_id) {
                stanza.inviti_pendenti.remove(&mittente);
            }
            self.rimuovi_stanza_se_inattiva(&group_id);
            return Err(ErroreRelay::MembroGruppoRevocato);
        }
        if !Self::identita_partecipa_al_gruppo(stanza, &mittente)
            && self.conteggio_gruppi_attivi(&mittente) >= MASSIMO_GRUPPI_PER_IDENTITA
        {
            return Err(ErroreRelay::TroppiGruppi);
        }
        if !stanza.membri_online.contains_key(&mittente)
            && stanza.membri_online.len() >= MASSIMO_MEMBRI_PER_GRUPPO
        {
            return Err(ErroreRelay::GruppoNonDisponibile);
        }

        let nickname = self
            .identita
            .get(&mittente)
            .ok_or(ErroreRelay::AutenticazioneFallita)?
            .identita
            .nickname()
            .to_owned();

        let stanza = self
            .gruppi
            .get_mut(&group_id)
            .ok_or(ErroreRelay::GruppoNonDisponibile)?;
        stanza.inviti_pendenti.remove(&mittente);
        let gia_online = stanza.membri_online.contains_key(&mittente);
        let epoca_effettiva = stanza
            .membri_online
            .get(&mittente)
            .map_or(invito.epoca, |esistente| esistente.epoca.max(invito.epoca));
        let membro = MembroGruppoOnline {
            tacitus_id: mittente.clone(),
            nickname,
            epoca: epoca_effettiva,
        };
        stanza
            .membri_online
            .insert(mittente.clone(), membro.clone());

        let nome = stanza.nome.clone();
        let stato_membri = Self::membri_ordinati(stanza);
        let stato_revoche = Self::revoche_ordinate(stanza);
        let altri_online: Vec<TacitusId> = stanza
            .membri_online
            .keys()
            .filter(|id| *id != &mittente)
            .cloned()
            .collect();

        let mut eventi = vec![EventoRelay::Consegna {
            sessione: sessione.clone(),
            evento: EventoSessione::StatoGruppo {
                richiesta,
                group_id: group_id.clone(),
                nome,
                creatore_id: creatore_id.clone(),
                membri: stato_membri,
                revoche: stato_revoche,
            },
        }];

        if let Ok(sessione_creatore) = self.sessione_attiva(&creatore_id) {
            eventi.push(EventoRelay::Consegna {
                sessione: sessione_creatore.clone(),
                evento: EventoSessione::InvitoGruppoAccettato {
                    group_id: group_id.clone(),
                    destinatario: mittente,
                    epoca: epoca_effettiva,
                },
            });
        }

        if !gia_online {
            for peer_id in altri_online {
                if let Ok(sessione_peer) = self.sessione_attiva(&peer_id) {
                    eventi.push(EventoRelay::Consegna {
                        sessione: sessione_peer.clone(),
                        evento: EventoSessione::MembroGruppoOnline {
                            group_id: group_id.clone(),
                            membro: membro.clone(),
                        },
                    });
                }
            }
        }

        Ok(eventi)
    }

    pub(super) fn rimuovi_membro_gruppo(
        &mut self,
        sessione: &SessionId,
        richiesta: RichiestaId,
        group_id: GroupId,
        destinatario: TacitusId,
        epoca: u64,
        firma: Vec<u8>,
    ) -> Result<Vec<EventoRelay>, ErroreRelay> {
        let mittente = self.identita_della_sessione(sessione)?.clone();
        let identita_mittente = self
            .identita
            .get(&mittente)
            .ok_or(ErroreRelay::AutenticazioneFallita)?
            .identita
            .clone();
        let revoca = RevocaGruppo::new(destinatario.clone(), epoca, firma)
            .map_err(|_| ErroreRelay::RichiestaNonValida)?;

        if self
            .gruppi_sciolti
            .contains_key(&(group_id.clone(), mittente.clone()))
        {
            return Err(ErroreRelay::GruppoSciolto);
        }

        let creatore_doc = documento_da_identita(&identita_mittente)
            .map_err(|_| ErroreRelay::RichiestaNonValida)?;
        let stanza = self
            .gruppi
            .get_mut(&group_id)
            .ok_or(ErroreRelay::GruppoNonDisponibile)?;
        if stanza.creatore_id != mittente {
            return Err(ErroreRelay::RichiestaNonValida);
        }
        if !revoca.verifica(&group_id, &creatore_doc) {
            return Err(ErroreRelay::RichiestaNonValida);
        }
        if stanza
            .membri_online
            .get(&destinatario)
            .is_some_and(|m| m.epoca > epoca)
        {
            return Err(ErroreRelay::RichiestaNonValida);
        }
        if !stanza.revoche.contains_key(&destinatario)
            && stanza.revoche.len() >= MASSIME_REVOCHE_PER_GRUPPO
        {
            return Err(ErroreRelay::CapacitaEsaurita);
        }

        stanza.membri_online.remove(&destinatario);
        if stanza
            .inviti_pendenti
            .get(&destinatario)
            .is_some_and(|inv| inv.epoca <= epoca)
        {
            stanza.inviti_pendenti.remove(&destinatario);
        }
        let aggiorna = stanza
            .revoche
            .get(&destinatario)
            .is_none_or(|esistente| epoca > esistente.epoca);
        if aggiorna {
            stanza.revoche.insert(destinatario.clone(), revoca.clone());
        }

        let altri_online: Vec<TacitusId> = stanza
            .membri_online
            .keys()
            .filter(|id| *id != &mittente)
            .cloned()
            .collect();

        let mut eventi = vec![EventoRelay::Consegna {
            sessione: sessione.clone(),
            evento: EventoSessione::MembroGruppoRimosso {
                richiesta: Some(richiesta),
                group_id: group_id.clone(),
                revoca: revoca.clone(),
            },
        }];

        for peer_id in altri_online {
            if let Ok(sessione_peer) = self.sessione_attiva(&peer_id) {
                eventi.push(EventoRelay::Consegna {
                    sessione: sessione_peer.clone(),
                    evento: EventoSessione::MembroGruppoRimosso {
                        richiesta: None,
                        group_id: group_id.clone(),
                        revoca: revoca.clone(),
                    },
                });
            }
        }

        if destinatario != mittente
            && let Ok(sessione_target) = self.sessione_attiva(&destinatario)
        {
            eventi.push(EventoRelay::Consegna {
                sessione: sessione_target.clone(),
                evento: EventoSessione::MembroGruppoRimosso {
                    richiesta: None,
                    group_id,
                    revoca,
                },
            });
        }

        Ok(eventi)
    }

    pub(super) fn elimina_gruppo(
        &mut self,
        sessione: &SessionId,
        richiesta: RichiestaId,
        group_id: GroupId,
        firma: Vec<u8>,
    ) -> Result<Vec<EventoRelay>, ErroreRelay> {
        let mittente = self.identita_della_sessione(sessione)?.clone();
        if firma.len() != 64 {
            return Err(ErroreRelay::RichiestaNonValida);
        }
        if self
            .gruppi_sciolti
            .contains_key(&(group_id.clone(), mittente.clone()))
        {
            return Err(ErroreRelay::GruppoSciolto);
        }
        let stanza_creatore = match self.gruppi.get(&group_id) {
            Some(stanza) => stanza.creatore_id.clone(),
            None if self.gruppi_sciolti.keys().any(|(gid, _)| gid == &group_id) => {
                return Err(ErroreRelay::RichiestaNonValida);
            }
            None => return Err(ErroreRelay::GruppoNonDisponibile),
        };
        if stanza_creatore != mittente {
            return Err(ErroreRelay::RichiestaNonValida);
        }
        let identita_mittente = self
            .identita
            .get(&mittente)
            .ok_or(ErroreRelay::AutenticazioneFallita)?
            .identita
            .clone();
        let creatore_doc = documento_da_identita(&identita_mittente)
            .map_err(|_| ErroreRelay::RichiestaNonValida)?;
        if !verifica_scioglimento_gruppo(&group_id, &creatore_doc, &firma) {
            return Err(ErroreRelay::RichiestaNonValida);
        }

        let stanza = self.gruppi.remove(&group_id);
        self.registra_tombstone(
            group_id.clone(),
            mittente.clone(),
            GruppoScioltoTombstone {
                firma: firma.clone(),
            },
        );

        let mut eventi = vec![EventoRelay::Consegna {
            sessione: sessione.clone(),
            evento: EventoSessione::GruppoEliminato {
                richiesta,
                group_id: group_id.clone(),
            },
        }];

        if let Some(stanza) = stanza {
            for peer_id in stanza.membri_online.keys() {
                if peer_id == &mittente {
                    continue;
                }
                if let Ok(sessione_peer) = self.sessione_attiva(peer_id) {
                    eventi.push(EventoRelay::Consegna {
                        sessione: sessione_peer.clone(),
                        evento: EventoSessione::GruppoSciolto {
                            group_id: group_id.clone(),
                            firma: firma.clone(),
                        },
                    });
                }
            }
            for target_id in stanza.inviti_pendenti.keys() {
                if let Ok(sessione_target) = self.sessione_attiva(target_id) {
                    eventi.push(EventoRelay::Consegna {
                        sessione: sessione_target.clone(),
                        evento: EventoSessione::InvitoGruppoAnnullato {
                            richiesta: None,
                            group_id: group_id.clone(),
                            destinatario: target_id.clone(),
                        },
                    });
                }
            }
        }

        Ok(eventi)
    }

    pub(super) fn abbandona_gruppo(
        &mut self,
        sessione: &SessionId,
        richiesta: RichiestaId,
        group_id: GroupId,
    ) -> Result<Vec<EventoRelay>, ErroreRelay> {
        let mittente = self.identita_della_sessione(sessione)?.clone();
        let stanza = self.stanza_attiva_mut(&group_id)?;
        if stanza.creatore_id == mittente {
            return Err(ErroreRelay::RichiestaNonValida);
        }
        if stanza.membri_online.remove(&mittente).is_none() {
            return Err(ErroreRelay::GruppoNonDisponibile);
        }
        let altri_online: Vec<TacitusId> = stanza.membri_online.keys().cloned().collect();
        self.rimuovi_stanza_se_inattiva(&group_id);

        let mut eventi = vec![EventoRelay::Consegna {
            sessione: sessione.clone(),
            evento: EventoSessione::GruppoAbbandonato {
                richiesta,
                group_id: group_id.clone(),
            },
        }];
        for peer_id in altri_online {
            if let Ok(sessione_peer) = self.sessione_attiva(&peer_id) {
                eventi.push(EventoRelay::Consegna {
                    sessione: sessione_peer.clone(),
                    evento: EventoSessione::MembroGruppoUscito {
                        group_id: group_id.clone(),
                        tacitus_id: mittente.clone(),
                    },
                });
            }
        }
        Ok(eventi)
    }

    pub(super) fn instrada_pairwise_gruppo(
        &self,
        sessione: SessionId,
        richiesta: RichiestaId,
        group_id: GroupId,
        destinatario: TacitusId,
        tipo: TipoPayloadPairwiseGruppo,
        corpo: CorpoCifrato,
    ) -> Result<Vec<EventoRelay>, ErroreRelay> {
        let mittente = self.identita_della_sessione(&sessione)?.clone();
        if destinatario == mittente {
            return Err(ErroreRelay::RichiestaNonValida);
        }
        let stanza = self.stanza_attiva(&group_id)?;
        if !stanza.membri_online.contains_key(&mittente) {
            return Err(ErroreRelay::GruppoNonDisponibile);
        }
        if !stanza.membri_online.contains_key(&destinatario)
            || self.esiste_blocco(&mittente, &destinatario)
        {
            return Err(ErroreRelay::ContattoNonDisponibile);
        }
        let sessione_destinatario = self.sessione_attiva(&destinatario)?.clone();
        Ok(vec![EventoRelay::Instradamento {
            mittente: sessione,
            destinatario: sessione_destinatario,
            ricevuto: EventoSessione::PayloadPairwiseGruppoRicevuto {
                group_id: group_id.clone(),
                mittente,
                tipo,
                corpo,
            },
            conferma: EventoSessione::PayloadPairwiseGruppoInviato {
                richiesta,
                group_id,
                destinatario,
                tipo,
            },
        }])
    }

    pub(super) fn instrada_messaggio_gruppo(
        &self,
        sessione: SessionId,
        richiesta: RichiestaId,
        group_id: GroupId,
        corpo: CorpoCifrato,
    ) -> Result<Vec<EventoRelay>, ErroreRelay> {
        let mittente = self.identita_della_sessione(&sessione)?.clone();
        let stanza = self.stanza_attiva(&group_id)?;
        if !stanza.membri_online.contains_key(&mittente) {
            return Err(ErroreRelay::GruppoNonDisponibile);
        }
        let mut peer_ids: Vec<&TacitusId> = stanza
            .membri_online
            .keys()
            .filter(|id| *id != &mittente && !self.esiste_blocco(&mittente, id))
            .collect();
        peer_ids.sort();
        let destinatari: Vec<SessionId> = peer_ids
            .into_iter()
            .filter_map(|id| self.sessione_attiva(id).ok().cloned())
            .collect();

        Ok(vec![EventoRelay::InstradamentoMultiplo {
            mittente: sessione,
            destinatari,
            ricevuto: EventoSessione::MessaggioGruppoRicevuto {
                group_id: group_id.clone(),
                mittente,
                corpo,
            },
            conferma: EventoSessione::MessaggioGruppoInviato {
                richiesta,
                group_id,
            },
        }])
    }

    pub(super) fn disconnetti_da_gruppi(&mut self, identita: &TacitusId) -> Vec<EventoRelay> {
        let mut notifiche = Vec::new();
        let mut da_controllare = Vec::new();
        for (group_id, stanza) in &mut self.gruppi {
            if stanza.membri_online.remove(identita).is_some() {
                da_controllare.push(group_id.clone());
                for peer_id in stanza.membri_online.keys() {
                    notifiche.push((group_id.clone(), peer_id.clone()));
                }
            }
        }
        for group_id in da_controllare {
            self.rimuovi_stanza_se_inattiva(&group_id);
        }
        notifiche
            .into_iter()
            .filter_map(|(group_id, peer_id)| {
                self.sessione_attiva(&peer_id)
                    .ok()
                    .map(|sessione| EventoRelay::Consegna {
                        sessione: sessione.clone(),
                        evento: EventoSessione::MembroGruppoOffline {
                            group_id,
                            tacitus_id: identita.clone(),
                        },
                    })
            })
            .collect()
    }

    pub(super) fn rimuovi_inviti_gruppo_creatore(
        &mut self,
        creatore: &TacitusId,
    ) -> Vec<EventoRelay> {
        let mut annullamenti = Vec::new();
        for stanza in self.gruppi.values_mut() {
            if &stanza.creatore_id != creatore {
                continue;
            }
            for (target_id, _) in stanza.inviti_pendenti.drain() {
                annullamenti.push((stanza.group_id.clone(), target_id));
            }
        }
        annullamenti
            .into_iter()
            .filter_map(|(group_id, target_id)| {
                self.sessione_attiva(&target_id)
                    .ok()
                    .map(|sessione| EventoRelay::Consegna {
                        sessione: sessione.clone(),
                        evento: EventoSessione::InvitoGruppoAnnullato {
                            richiesta: None,
                            group_id,
                            destinatario: target_id,
                        },
                    })
            })
            .collect()
    }

    pub(super) fn pulisci_stanze_gruppo_dopo_scadenza(&mut self) {
        let identita = &self.identita;
        self.gruppi.retain(|_, stanza| {
            !stanza.membri_online.is_empty()
                || !stanza.inviti_pendenti.is_empty()
                || (!stanza.revoche.is_empty() && identita.contains_key(&stanza.creatore_id))
        });
    }

    pub(super) fn rimuovi_inviti_gruppo_bloccati_per_identita(
        &mut self,
        identita: &TacitusId,
    ) -> Vec<EventoRelay> {
        let blocchi = &self.blocchi;
        let esiste_blocco = |a: &TacitusId, b: &TacitusId| {
            blocchi.contains(&crate::domain::relazioni::Blocco::new(a.clone(), b.clone()))
                || blocchi.contains(&crate::domain::relazioni::Blocco::new(b.clone(), a.clone()))
        };
        let mut annullati_per_target = Vec::new();
        let mut gruppi_toccati = Vec::new();
        for stanza in self.gruppi.values_mut() {
            let creatore = stanza.creatore_id.clone();
            let mut da_rimuovere = Vec::new();
            for target_id in stanza.inviti_pendenti.keys() {
                if (&creatore == identita || target_id == identita)
                    && esiste_blocco(&creatore, target_id)
                {
                    da_rimuovere.push(target_id.clone());
                }
            }
            if !da_rimuovere.is_empty() {
                gruppi_toccati.push(stanza.group_id.clone());
                for target_id in da_rimuovere {
                    stanza.inviti_pendenti.remove(&target_id);
                    if &creatore == identita {
                        annullati_per_target.push((stanza.group_id.clone(), target_id));
                    }
                }
            }
        }
        for group_id in gruppi_toccati {
            self.rimuovi_stanza_se_inattiva(&group_id);
        }
        annullati_per_target
            .into_iter()
            .filter_map(|(group_id, target_id)| {
                self.sessione_attiva(&target_id)
                    .ok()
                    .map(|sessione| EventoRelay::Consegna {
                        sessione: sessione.clone(),
                        evento: EventoSessione::InvitoGruppoAnnullato {
                            richiesta: None,
                            group_id,
                            destinatario: target_id,
                        },
                    })
            })
            .collect()
    }

    pub(super) fn snapshot_inviti_gruppo(
        &self,
        identita: &TacitusId,
        sessione: &SessionId,
    ) -> Vec<EventoRelay> {
        let mut con_id: Vec<(GroupId, &InvitoGruppoPendente)> = self
            .gruppi
            .iter()
            .filter_map(|(gid, stanza)| {
                stanza
                    .inviti_pendenti
                    .get(identita)
                    .filter(|inv| !self.esiste_blocco(&inv.creatore_id, identita))
                    .map(|inv| (gid.clone(), inv))
            })
            .collect();
        con_id.sort_by(|(a, _), (b, _)| a.cmp(b));
        con_id
            .into_iter()
            .map(|(group_id, invito)| EventoRelay::Consegna {
                sessione: sessione.clone(),
                evento: EventoSessione::InvitoGruppoRicevuto {
                    group_id,
                    nome: invito.nome.clone(),
                    creatore_id: invito.creatore_id.clone(),
                    creatore_nickname: invito.creatore_nickname.clone(),
                    creatore_chiave_pubblica: invito.creatore_chiave_pubblica.clone(),
                    epoca: invito.epoca,
                    firma: invito.firma.clone(),
                },
            })
            .collect()
    }

    pub fn firma_scioglimento(&self, group_id: &GroupId, creatore_id: &TacitusId) -> Option<&[u8]> {
        self.gruppi_sciolti
            .get(&(group_id.clone(), creatore_id.clone()))
            .map(|t| t.firma.as_slice())
    }

    fn stanza_attiva(&self, group_id: &GroupId) -> Result<&StanzaGruppo, ErroreRelay> {
        if let Some(stanza) = self.gruppi.get(group_id) {
            return Ok(stanza);
        }
        if self.gruppi_sciolti.keys().any(|(gid, _)| gid == group_id) {
            return Err(ErroreRelay::GruppoSciolto);
        }
        Err(ErroreRelay::GruppoNonDisponibile)
    }

    fn stanza_attiva_mut(&mut self, group_id: &GroupId) -> Result<&mut StanzaGruppo, ErroreRelay> {
        if let Some(stanza) = self.gruppi.get_mut(group_id) {
            return Ok(stanza);
        }
        if self.gruppi_sciolti.keys().any(|(gid, _)| gid == group_id) {
            return Err(ErroreRelay::GruppoSciolto);
        }
        Err(ErroreRelay::GruppoNonDisponibile)
    }

    fn identita_partecipa_al_gruppo(stanza: &StanzaGruppo, identita: &TacitusId) -> bool {
        stanza.membri_online.contains_key(identita)
            || (stanza.creatore_id == *identita
                && (!stanza.inviti_pendenti.is_empty() || !stanza.revoche.is_empty()))
    }

    fn conteggio_gruppi_attivi(&self, identita: &TacitusId) -> usize {
        self.gruppi
            .values()
            .filter(|stanza| Self::identita_partecipa_al_gruppo(stanza, identita))
            .count()
    }

    fn rimuovi_stanza_se_inattiva(&mut self, group_id: &GroupId) {
        let rimuovi = self.gruppi.get(group_id).is_some_and(|stanza| {
            stanza.membri_online.is_empty()
                && stanza.inviti_pendenti.is_empty()
                && (stanza.revoche.is_empty() || !self.identita.contains_key(&stanza.creatore_id))
        });
        if rimuovi {
            self.gruppi.remove(group_id);
        }
    }

    fn registra_tombstone(
        &mut self,
        group_id: GroupId,
        creatore_id: TacitusId,
        tombstone: GruppoScioltoTombstone,
    ) {
        use crate::domain::gruppi::{MASSIMI_GRUPPI_SCIOLTI, MASSIMI_GRUPPI_SCIOLTI_PER_IDENTITA};
        let chiave = (group_id.clone(), creatore_id.clone());
        if !self.gruppi_sciolti.contains_key(&chiave) {
            let coda_creatore = self
                .ordine_tombstone_per_identita
                .entry(creatore_id.clone())
                .or_default();
            if coda_creatore.len() >= MASSIMI_GRUPPI_SCIOLTI_PER_IDENTITA
                && let Some(vecchio_gid) = coda_creatore.pop_front()
            {
                let vecchia_chiave = (vecchio_gid, creatore_id.clone());
                self.gruppi_sciolti.remove(&vecchia_chiave);
                self.ordine_gruppi_sciolti
                    .retain(|entry| entry != &vecchia_chiave);
            }
            if self.ordine_gruppi_sciolti.len() >= MASSIMI_GRUPPI_SCIOLTI
                && let Some((vecchio_gid, vecchio_creatore)) =
                    self.ordine_gruppi_sciolti.pop_front()
            {
                self.gruppi_sciolti
                    .remove(&(vecchio_gid.clone(), vecchio_creatore.clone()));
                if let Some(coda) = self
                    .ordine_tombstone_per_identita
                    .get_mut(&vecchio_creatore)
                {
                    coda.retain(|gid| gid != &vecchio_gid);
                    if coda.is_empty() {
                        self.ordine_tombstone_per_identita.remove(&vecchio_creatore);
                    }
                }
            }
            self.ordine_tombstone_per_identita
                .entry(creatore_id)
                .or_default()
                .push_back(group_id);
            self.ordine_gruppi_sciolti.push_back(chiave.clone());
        }
        self.gruppi_sciolti.insert(chiave, tombstone);
    }

    fn membri_ordinati(stanza: &StanzaGruppo) -> Vec<MembroGruppoOnline> {
        let mut membri: Vec<_> = stanza.membri_online.values().cloned().collect();
        membri.sort_by(|a, b| a.tacitus_id.cmp(&b.tacitus_id));
        membri
    }

    fn revoche_ordinate(stanza: &StanzaGruppo) -> Vec<RevocaGruppo> {
        let mut revoche: Vec<_> = stanza.revoche.values().cloned().collect();
        revoche.sort_by(|a, b| a.destinatario.cmp(&b.destinatario));
        revoche
    }
}
