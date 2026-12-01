use std::collections::{HashMap, HashSet};

use crate::{
    application::{
        ports::archivio_relay::{InvitoGruppoPersistito, MembroGruppoPersistito},
        relay::{ErroreRelay, EventoRelay, EventoSessione},
    },
    domain::{
        gruppi::{
            GroupId, MASSIME_REVOCHE_PER_GRUPPO, MASSIMI_GRUPPI_IN_MEMORIA,
            MASSIMO_GRUPPI_PER_IDENTITA, MASSIMO_INVITI_PER_GRUPPO, MASSIMO_MEMBRI_PER_GRUPPO,
            MembroGruppoOnline, MembroStatoGruppo, NomeGruppo, RevocaGruppo,
            TipoPayloadPairwiseGruppo, documento_creatore_atteso, documento_da_identita,
            verifica_certificato_membro, verifica_scioglimento_gruppo,
        },
        identita::TacitusId,
        relay::{CorpoCifrato, RichiestaId},
        sessioni::SessionId,
    },
};

use super::{EsitoCodaRelay, GruppoScioltoTombstone, InvitoGruppoPendente, Relay, StanzaGruppo};

impl Relay {
    fn identita_principale_della_sessione(
        &self,
        sessione: &SessionId,
    ) -> Result<TacitusId, ErroreRelay> {
        let identita = self.identita_della_sessione(sessione)?.clone();
        if !self.device_id_della_sessione(sessione).is_primary() {
            return Err(ErroreRelay::RichiestaNonValida);
        }
        Ok(identita)
    }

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
        esito_coda: &mut EsitoCodaRelay,
    ) -> Result<Vec<EventoRelay>, ErroreRelay> {
        let mittente = self.identita_principale_della_sessione(sessione)?;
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
            let gia_membro = stanza.membri_verificati.contains_key(&mittente);
            let gia_partecipante = Self::identita_partecipa_al_gruppo(stanza, &mittente);
            if !gia_partecipante
                && self.conteggio_gruppi_attivi(&mittente) >= MASSIMO_GRUPPI_PER_IDENTITA
            {
                return Err(ErroreRelay::TroppiGruppi);
            }
            if !gia_membro && stanza.membri_verificati.len() >= MASSIMO_MEMBRI_PER_GRUPPO {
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

        let ora = Self::ora_unix_corrente();
        let ha_offline_mittente = self.identita_ha_offline_delivery(&mittente);
        let persisti_stanza = ha_offline_mittente
            || self.identita_ha_offline_delivery(&creatore_id)
            || self
                .gruppi
                .get(&group_id)
                .is_some_and(|stanza| self.stanza_ha_persistenza_attiva(stanza));
        let epoca_effettiva = self
            .gruppi
            .get(&group_id)
            .and_then(|stanza| stanza.membri_verificati.get(&mittente))
            .map_or(epoca, |esistente| esistente.epoca.max(epoca));

        let mut revoche_da_applicare = Vec::new();
        {
            let existing_revocations = self.gruppi.get(&group_id).map(|s| &s.revoche);
            let existing_count = existing_revocations.map_or(0, HashMap::len);
            let mut inserted_new = 0_usize;
            for revoca in &revoche {
                let aggiorna = match existing_revocations.and_then(|r| r.get(&revoca.destinatario))
                {
                    Some(esistente) => revoca.epoca > esistente.epoca,
                    None => {
                        if existing_count + inserted_new < MASSIME_REVOCHE_PER_GRUPPO {
                            inserted_new += 1;
                            true
                        } else {
                            false
                        }
                    }
                };
                if aggiorna {
                    revoche_da_applicare.push(revoca.clone());
                }
            }
        }

        let voci_coda = if ha_offline_mittente && let Some(archivio) = self.archivio.as_ref() {
            match archivio.drena_coda_gruppo(&mittente, &group_id, ora) {
                Ok((voci, scaduti)) => {
                    if scaduti > 0 {
                        esito_coda.expired += scaduti as u64;
                        esito_coda.queue_changed = true;
                    }
                    voci
                }
                Err(_) => {
                    tracing::warn!(evento = "errore_archivio_drena_coda_gruppo");
                    return Err(ErroreRelay::ServizioNonDisponibile);
                }
            }
        } else {
            Vec::new()
        };

        if let Some(archivio) = self.archivio.as_ref() {
            if persisti_stanza {
                if archivio
                    .salva_stanza_gruppo(&group_id, &nome, &creatore_id, ora)
                    .is_err()
                {
                    tracing::warn!(evento = "errore_archivio_salva_stanza_gruppo");
                    return Err(ErroreRelay::ServizioNonDisponibile);
                }
                for revoca in &revoche_da_applicare {
                    if archivio
                        .salva_revoca_gruppo(&group_id, revoca, ora)
                        .is_err()
                    {
                        tracing::warn!(evento = "errore_archivio_salva_revoca_gruppo");
                        return Err(ErroreRelay::ServizioNonDisponibile);
                    }
                }
            }
            if ha_offline_mittente
                && archivio
                    .salva_membro_gruppo(
                        &group_id,
                        &MembroGruppoPersistito {
                            tacitus_id: mittente.clone(),
                            nickname: nickname.clone(),
                            epoca: epoca_effettiva,
                            firma: firma.clone(),
                        },
                        ora,
                    )
                    .is_err()
            {
                tracing::warn!(evento = "errore_archivio_salva_membro_gruppo");
                return Err(ErroreRelay::ServizioNonDisponibile);
            }
        }

        let stanza = self
            .gruppi
            .entry(group_id.clone())
            .or_insert_with(|| StanzaGruppo {
                group_id: group_id.clone(),
                nome: nome.clone(),
                creatore_id: creatore_id.clone(),
                membri_online: HashMap::new(),
                membri_verificati: HashMap::new(),
                inviti_pendenti: HashMap::new(),
                revoche: HashMap::new(),
            });

        let mut revoche_espulse = Vec::new();
        for revoca in revoche_da_applicare {
            let target_id = revoca.destinatario.clone();
            let target_epoca = revoca.epoca;
            stanza.revoche.insert(target_id.clone(), revoca.clone());
            if stanza
                .inviti_pendenti
                .get(&target_id)
                .is_some_and(|inv| inv.epoca <= target_epoca)
            {
                stanza.inviti_pendenti.remove(&target_id);
                if let Some(archivio) = self.archivio.as_ref() {
                    if archivio
                        .rimuovi_invito_gruppo(&group_id, &target_id)
                        .is_err()
                    {
                        tracing::warn!(evento = "errore_archivio_rimuovi_invito_gruppo");
                    }
                    match archivio.rimuovi_invito_accodato(&target_id, &group_id) {
                        Ok(rimossi) if rimossi > 0 => esito_coda.queue_changed = true,
                        Ok(_) => {}
                        Err(_) => tracing::warn!(evento = "errore_archivio_rimuovi_invito_coda"),
                    }
                }
            }
            let era_membro = stanza
                .membri_verificati
                .get(&target_id)
                .is_some_and(|m| m.epoca <= target_epoca);
            stanza.membri_online.remove(&target_id);
            if era_membro {
                stanza.membri_verificati.remove(&target_id);
                if let Some(archivio) = self.archivio.as_ref()
                    && archivio
                        .rimuovi_membro_gruppo(&group_id, &target_id)
                        .is_err()
                {
                    tracing::warn!(evento = "errore_archivio_rimuovi_membro_gruppo");
                }
                revoche_espulse.push(revoca);
            }
        }

        if stanza
            .inviti_pendenti
            .get(&mittente)
            .is_some_and(|inv| inv.epoca <= epoca)
        {
            stanza.inviti_pendenti.remove(&mittente);
            if let Some(archivio) = self.archivio.as_ref()
                && archivio
                    .rimuovi_invito_gruppo(&group_id, &mittente)
                    .is_err()
            {
                tracing::warn!(evento = "errore_archivio_rimuovi_invito_gruppo");
            }
        }

        let gia_online = stanza.membri_online.contains_key(&mittente);
        let membro = MembroGruppoOnline {
            tacitus_id: mittente.clone(),
            nickname,
            epoca: epoca_effettiva,
        };
        stanza
            .membri_online
            .insert(mittente.clone(), membro.clone());
        stanza
            .membri_verificati
            .insert(mittente.clone(), membro.clone());

        let stato_membri = Self::membri_stato_ordinati(stanza);
        let stato_revoche = Self::revoche_ordinate(stanza);
        let altri_online: Vec<TacitusId> = stanza
            .membri_online
            .keys()
            .filter(|id| *id != &mittente)
            .cloned()
            .collect();
        let altri_verificati: Vec<TacitusId> = stanza
            .membri_verificati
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

        for voce in voci_coda {
            eventi.push(EventoRelay::ConsegnaAccodata {
                sessione: sessione.clone(),
                queue_id: voce.id,
                evento: voce.evento,
            });
        }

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
            for peer_id in &altri_verificati {
                if peer_id == &revoca.destinatario {
                    continue;
                }
                self.consegna_o_accoda_gruppo(
                    &mittente,
                    peer_id,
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
            if revoca.destinatario != mittente {
                let target = revoca.destinatario.clone();
                self.consegna_o_accoda_gruppo(
                    &mittente,
                    &target,
                    EventoSessione::MembroGruppoRimosso {
                        richiesta: None,
                        group_id: group_id.clone(),
                        revoca,
                    },
                    ora,
                    &mut eventi,
                    esito_coda,
                );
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
        esito_coda: &mut EsitoCodaRelay,
    ) -> Result<Vec<EventoRelay>, ErroreRelay> {
        let mittente = self.identita_principale_della_sessione(sessione)?;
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
            if stanza.membri_verificati.contains_key(&destinatario) {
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

        let ora = Self::ora_unix_corrente();
        let nickname_canonico = creatore_doc.nickname().to_owned();
        let evento_invito = EventoSessione::InvitoGruppoRicevuto {
            group_id: group_id.clone(),
            nome: nome.clone(),
            creatore_id: mittente.clone(),
            creatore_nickname: nickname_canonico.clone(),
            creatore_chiave_pubblica: creatore_chiave_pubblica.clone(),
            epoca,
            firma: firma.clone(),
        };

        let persisti_invito = self.puo_accodare_invito_offline(&mittente, &destinatario);
        let invito_stessa_epoca_gia_presente = self
            .gruppi
            .get(&group_id)
            .and_then(|stanza| stanza.inviti_pendenti.get(&destinatario))
            .is_some_and(|inv| inv.epoca == epoca);
        let mut eventi_consegna = Vec::new();
        if let Ok(sessione_target) = self.sessione_attiva(&destinatario) {
            eventi_consegna.push(EventoRelay::Consegna {
                sessione: sessione_target.clone(),
                evento: evento_invito,
            });
        } else if persisti_invito && !invito_stessa_epoca_gia_presente {
            self.accoda_evento_offline(
                &destinatario,
                &evento_invito,
                ora,
                true,
                &mut eventi_consegna,
                esito_coda,
            )?;
        }

        if persisti_invito
            && let Some(archivio) = self.archivio.as_ref()
            && (archivio
                .salva_stanza_gruppo(&group_id, &nome, &mittente, ora)
                .is_err()
                || archivio
                    .salva_invito_gruppo(
                        &InvitoGruppoPersistito {
                            group_id: group_id.clone(),
                            nome: nome.clone(),
                            creatore_id: mittente.clone(),
                            creatore_nickname: nickname_canonico.clone(),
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
            creatore_chiave_pubblica,
            epoca,
            firma,
        };

        let stanza = self
            .gruppi
            .entry(group_id.clone())
            .or_insert_with(|| StanzaGruppo {
                group_id: group_id.clone(),
                nome,
                creatore_id: mittente,
                membri_online: HashMap::new(),
                membri_verificati: HashMap::new(),
                inviti_pendenti: HashMap::new(),
                revoche: HashMap::new(),
            });
        stanza.inviti_pendenti.insert(destinatario.clone(), invito);

        let mut eventi = vec![EventoRelay::Consegna {
            sessione: sessione.clone(),
            evento: EventoSessione::InvitoGruppoInviato {
                richiesta,
                group_id,
                destinatario,
            },
        }];
        eventi.extend(eventi_consegna);
        Ok(eventi)
    }

    pub(super) fn annulla_invito_gruppo(
        &mut self,
        sessione: &SessionId,
        richiesta: RichiestaId,
        group_id: GroupId,
        destinatario: TacitusId,
        esito_coda: &mut EsitoCodaRelay,
    ) -> Result<Vec<EventoRelay>, ErroreRelay> {
        let mittente = self.identita_principale_della_sessione(sessione)?;
        if self
            .gruppi_sciolti
            .contains_key(&(group_id.clone(), mittente.clone()))
        {
            return Err(ErroreRelay::GruppoSciolto);
        }
        {
            let stanza = self
                .gruppi
                .get(&group_id)
                .ok_or(ErroreRelay::GruppoNonDisponibile)?;
            if stanza.creatore_id != mittente {
                return Err(ErroreRelay::RichiestaNonValida);
            }
            if !stanza.inviti_pendenti.contains_key(&destinatario) {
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
        if let Some(stanza) = self.gruppi.get_mut(&group_id) {
            stanza.inviti_pendenti.remove(&destinatario);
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
        let evento_annullato = EventoSessione::InvitoGruppoAnnullato {
            richiesta: None,
            group_id: group_id.clone(),
            destinatario: destinatario.clone(),
        };
        if let Ok(sessione_target) = self.sessione_attiva(&destinatario) {
            eventi.push(EventoRelay::Consegna {
                sessione: sessione_target.clone(),
                evento: evento_annullato,
            });
        } else if self.puo_accodare_invito_offline(&mittente, &destinatario) {
            let rimossi = match self
                .archivio
                .as_ref()
                .map(|a| a.rimuovi_invito_accodato(&destinatario, &group_id))
            {
                Some(Ok(n)) => {
                    if n > 0 {
                        esito_coda.queue_changed = true;
                    }
                    n
                }
                Some(Err(_)) => {
                    tracing::warn!(evento = "errore_archivio_rimuovi_invito_coda");
                    0
                }
                None => 0,
            };
            if rimossi == 0 {
                let ora = Self::ora_unix_corrente();
                let _ = self.accoda_evento_offline(
                    &destinatario,
                    &evento_annullato,
                    ora,
                    true,
                    &mut eventi,
                    esito_coda,
                );
            }
        }
        Ok(eventi)
    }

    pub(super) fn rispondi_invito_gruppo(
        &mut self,
        sessione: &SessionId,
        richiesta: RichiestaId,
        group_id: GroupId,
        accettato: bool,
        esito_coda: &mut EsitoCodaRelay,
    ) -> Result<Vec<EventoRelay>, ErroreRelay> {
        let mittente = self.identita_principale_della_sessione(sessione)?;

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
            if let Some(archivio) = self.archivio.as_ref()
                && archivio
                    .rimuovi_invito_gruppo(&group_id, &mittente)
                    .is_err()
            {
                tracing::warn!(evento = "errore_archivio_rimuovi_invito_bloccato");
            }
            self.rimuovi_stanza_se_inattiva(&group_id);
            return Err(ErroreRelay::ContattoNonDisponibile);
        }

        let ora = Self::ora_unix_corrente();

        if !accettato {
            if let Some(archivio) = self.archivio.as_ref()
                && archivio
                    .rimuovi_invito_gruppo(&group_id, &mittente)
                    .is_err()
            {
                tracing::warn!(evento = "errore_archivio_rimuovi_invito_rifiuto");
                return Err(ErroreRelay::ServizioNonDisponibile);
            }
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
            self.consegna_o_accoda_gruppo(
                &mittente,
                &creatore_id,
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

        let (epoca_effettiva, stanza_nome) = {
            let stanza = self
                .gruppi
                .get(&group_id)
                .ok_or(ErroreRelay::GruppoNonDisponibile)?;
            if stanza
                .revoche
                .get(&mittente)
                .is_some_and(|r| r.epoca >= invito.epoca)
            {
                if let Some(archivio) = self.archivio.as_ref()
                    && archivio
                        .rimuovi_invito_gruppo(&group_id, &mittente)
                        .is_err()
                {
                    tracing::warn!(evento = "errore_archivio_rimuovi_invito_revocato");
                }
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
            if !stanza.membri_verificati.contains_key(&mittente)
                && stanza.membri_verificati.len() >= MASSIMO_MEMBRI_PER_GRUPPO
            {
                return Err(ErroreRelay::GruppoNonDisponibile);
            }
            let epoca_effettiva = stanza
                .membri_verificati
                .get(&mittente)
                .map_or(invito.epoca, |esistente| esistente.epoca.max(invito.epoca));
            (epoca_effettiva, stanza.nome.clone())
        };

        let nickname = self
            .identita
            .get(&mittente)
            .ok_or(ErroreRelay::AutenticazioneFallita)?
            .identita
            .nickname()
            .to_owned();
        let ha_offline = self.identita_ha_offline_delivery(&mittente);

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
                    .salva_stanza_gruppo(&group_id, &stanza_nome, &creatore_id, ora)
                    .is_err()
                    || archivio
                        .salva_membro_gruppo(
                            &group_id,
                            &MembroGruppoPersistito {
                                tacitus_id: mittente.clone(),
                                nickname: nickname.clone(),
                                epoca: epoca_effettiva,
                                firma: invito.firma,
                            },
                            ora,
                        )
                        .is_err())
            {
                tracing::warn!(evento = "errore_archivio_salva_membro_accettato");
                return Err(ErroreRelay::ServizioNonDisponibile);
            }
        }

        let stanza = self
            .gruppi
            .get_mut(&group_id)
            .ok_or(ErroreRelay::GruppoNonDisponibile)?;
        stanza.inviti_pendenti.remove(&mittente);
        let gia_online = stanza.membri_online.contains_key(&mittente);
        let membro = MembroGruppoOnline {
            tacitus_id: mittente.clone(),
            nickname,
            epoca: epoca_effettiva,
        };
        stanza
            .membri_online
            .insert(mittente.clone(), membro.clone());
        stanza
            .membri_verificati
            .insert(mittente.clone(), membro.clone());

        let nome = stanza.nome.clone();
        let stato_membri = Self::membri_stato_ordinati(stanza);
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

        self.consegna_o_accoda_gruppo(
            &mittente,
            &creatore_id,
            EventoSessione::InvitoGruppoAccettato {
                group_id: group_id.clone(),
                destinatario: mittente.clone(),
                epoca: epoca_effettiva,
            },
            ora,
            &mut eventi,
            esito_coda,
        );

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

    #[allow(clippy::too_many_arguments)]
    pub(super) fn rimuovi_membro_gruppo(
        &mut self,
        sessione: &SessionId,
        richiesta: RichiestaId,
        group_id: GroupId,
        destinatario: TacitusId,
        epoca: u64,
        firma: Vec<u8>,
        esito_coda: &mut EsitoCodaRelay,
    ) -> Result<Vec<EventoRelay>, ErroreRelay> {
        let mittente = self.identita_principale_della_sessione(sessione)?;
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
        let (stanza_nome, aggiorna_revoca, rimuovi_invito, persisti_revoca) = {
            let stanza = self
                .gruppi
                .get(&group_id)
                .ok_or(ErroreRelay::GruppoNonDisponibile)?;
            if stanza.creatore_id != mittente {
                return Err(ErroreRelay::RichiestaNonValida);
            }
            if !revoca.verifica(&group_id, &creatore_doc) {
                return Err(ErroreRelay::RichiestaNonValida);
            }
            if stanza
                .membri_verificati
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
            let aggiorna = stanza
                .revoche
                .get(&destinatario)
                .is_none_or(|esistente| epoca > esistente.epoca);
            let rimuovi_inv = stanza
                .inviti_pendenti
                .get(&destinatario)
                .is_some_and(|inv| inv.epoca <= epoca);
            let persisti = self.identita_ha_offline_delivery(&mittente)
                || stanza
                    .membri_verificati
                    .keys()
                    .any(|id| id != &destinatario && self.identita_ha_offline_delivery(id))
                || stanza.inviti_pendenti.iter().any(|(target_id, inv)| {
                    target_id != &destinatario
                        && self.puo_accodare_invito_offline(&inv.creatore_id, target_id)
                });
            (stanza.nome.clone(), aggiorna, rimuovi_inv, persisti)
        };

        let ora = Self::ora_unix_corrente();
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
                    .salva_stanza_gruppo(&group_id, &stanza_nome, &mittente, ora)
                    .is_err()
                    || archivio
                        .salva_revoca_gruppo(&group_id, &revoca, ora)
                        .is_err())
            {
                tracing::warn!(evento = "errore_archivio_salva_revoca_gruppo");
                return Err(ErroreRelay::ServizioNonDisponibile);
            }
            if archivio
                .rimuovi_membro_gruppo(&group_id, &destinatario)
                .is_err()
            {
                tracing::warn!(evento = "errore_archivio_rimuovi_membro_gruppo");
                return Err(ErroreRelay::ServizioNonDisponibile);
            }
        }

        let stanza = self
            .gruppi
            .get_mut(&group_id)
            .ok_or(ErroreRelay::GruppoNonDisponibile)?;
        stanza.membri_online.remove(&destinatario);
        stanza.membri_verificati.remove(&destinatario);
        if rimuovi_invito {
            stanza.inviti_pendenti.remove(&destinatario);
            if let Some(archivio) = self.archivio.as_ref() {
                match archivio.rimuovi_invito_accodato(&destinatario, &group_id) {
                    Ok(rimossi) if rimossi > 0 => esito_coda.queue_changed = true,
                    Ok(_) => {}
                    Err(_) => tracing::warn!(evento = "errore_archivio_rimuovi_invito_coda"),
                }
            }
        }
        if aggiorna_revoca {
            stanza.revoche.insert(destinatario.clone(), revoca.clone());
        }

        let mut altri_verificati: Vec<TacitusId> = stanza
            .membri_verificati
            .keys()
            .filter(|id| *id != &mittente)
            .cloned()
            .collect();
        altri_verificati.sort();

        let mut eventi = vec![EventoRelay::Consegna {
            sessione: sessione.clone(),
            evento: EventoSessione::MembroGruppoRimosso {
                richiesta: Some(richiesta),
                group_id: group_id.clone(),
                revoca: revoca.clone(),
            },
        }];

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

    pub(super) fn elimina_gruppo(
        &mut self,
        sessione: &SessionId,
        richiesta: RichiestaId,
        group_id: GroupId,
        firma: Vec<u8>,
        esito_coda: &mut EsitoCodaRelay,
    ) -> Result<Vec<EventoRelay>, ErroreRelay> {
        let mittente = self.identita_principale_della_sessione(sessione)?;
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

        let ora = Self::ora_unix_corrente();
        let persisti_tombstone = self.identita_ha_offline_delivery(&mittente)
            || self
                .gruppi
                .get(&group_id)
                .is_some_and(|s| self.stanza_ha_persistenza_attiva(s));
        if let Some(archivio) = self.archivio.as_ref()
            && archivio.rimuovi_stanza_gruppo(&group_id).is_err()
        {
            tracing::warn!(evento = "errore_archivio_rimuovi_stanza_elimina");
            return Err(ErroreRelay::ServizioNonDisponibile);
        }
        let stanza = self.gruppi.remove(&group_id);
        self.registra_tombstone(
            group_id.clone(),
            mittente.clone(),
            GruppoScioltoTombstone {
                firma: firma.clone(),
            },
            ora,
            persisti_tombstone,
        );

        let mut eventi = vec![EventoRelay::Consegna {
            sessione: sessione.clone(),
            evento: EventoSessione::GruppoEliminato {
                richiesta,
                group_id: group_id.clone(),
            },
        }];

        if let Some(stanza) = stanza {
            let mut peer_ids: Vec<TacitusId> = stanza
                .membri_verificati
                .keys()
                .filter(|id| *id != &mittente)
                .cloned()
                .collect();
            peer_ids.sort();
            for peer_id in peer_ids {
                self.consegna_o_accoda_gruppo(
                    &mittente,
                    &peer_id,
                    EventoSessione::GruppoSciolto {
                        group_id: group_id.clone(),
                        firma: firma.clone(),
                    },
                    ora,
                    &mut eventi,
                    esito_coda,
                );
            }
            let mut invitees: Vec<TacitusId> = stanza.inviti_pendenti.keys().cloned().collect();
            invitees.sort();
            for target_id in invitees {
                let evento_annullato = EventoSessione::InvitoGruppoAnnullato {
                    richiesta: None,
                    group_id: group_id.clone(),
                    destinatario: target_id.clone(),
                };
                if let Ok(sessione_target) = self.sessione_attiva(&target_id) {
                    eventi.push(EventoRelay::Consegna {
                        sessione: sessione_target.clone(),
                        evento: evento_annullato,
                    });
                } else if self.puo_accodare_invito_offline(&mittente, &target_id) {
                    let rimossi = match self
                        .archivio
                        .as_ref()
                        .map(|a| a.rimuovi_invito_accodato(&target_id, &group_id))
                    {
                        Some(Ok(n)) => {
                            if n > 0 {
                                esito_coda.queue_changed = true;
                            }
                            n
                        }
                        Some(Err(_)) => {
                            tracing::warn!(evento = "errore_archivio_rimuovi_invito_coda");
                            0
                        }
                        None => 0,
                    };
                    if rimossi == 0 {
                        let _ = self.accoda_evento_offline(
                            &target_id,
                            &evento_annullato,
                            ora,
                            true,
                            &mut eventi,
                            esito_coda,
                        );
                    }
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
        esito_coda: &mut EsitoCodaRelay,
    ) -> Result<Vec<EventoRelay>, ErroreRelay> {
        let mittente = self.identita_principale_della_sessione(sessione)?;
        {
            let stanza = self.stanza_attiva(&group_id)?;
            if stanza.creatore_id == mittente {
                return Err(ErroreRelay::RichiestaNonValida);
            }
            if !stanza.membri_verificati.contains_key(&mittente) {
                return Err(ErroreRelay::GruppoNonDisponibile);
            }
        }
        if let Some(archivio) = self.archivio.as_ref()
            && archivio
                .rimuovi_membro_gruppo(&group_id, &mittente)
                .is_err()
        {
            tracing::warn!(evento = "errore_archivio_abbandona_gruppo");
            return Err(ErroreRelay::ServizioNonDisponibile);
        }
        let stanza = self.stanza_attiva_mut(&group_id)?;
        stanza.membri_online.remove(&mittente);
        stanza.membri_verificati.remove(&mittente);
        let mut altri_verificati: Vec<TacitusId> =
            stanza.membri_verificati.keys().cloned().collect();
        altri_verificati.sort();
        self.rimuovi_stanza_se_inattiva(&group_id);

        let ora = Self::ora_unix_corrente();
        let mut eventi = vec![EventoRelay::Consegna {
            sessione: sessione.clone(),
            evento: EventoSessione::GruppoAbbandonato {
                richiesta,
                group_id: group_id.clone(),
            },
        }];
        for peer_id in altri_verificati {
            self.consegna_o_accoda_gruppo(
                &mittente,
                &peer_id,
                EventoSessione::MembroGruppoUscito {
                    group_id: group_id.clone(),
                    tacitus_id: mittente.clone(),
                },
                ora,
                &mut eventi,
                esito_coda,
            );
        }
        Ok(eventi)
    }

    #[allow(clippy::too_many_arguments)]
    pub(super) fn instrada_pairwise_gruppo(
        &self,
        sessione: SessionId,
        richiesta: RichiestaId,
        group_id: GroupId,
        destinatario: TacitusId,
        tipo: TipoPayloadPairwiseGruppo,
        corpo: CorpoCifrato,
        esito_coda: &mut EsitoCodaRelay,
    ) -> Result<Vec<EventoRelay>, ErroreRelay> {
        let mittente = self.identita_principale_della_sessione(&sessione)?;
        if destinatario == mittente {
            return Err(ErroreRelay::RichiestaNonValida);
        }
        let stanza = self.stanza_attiva(&group_id)?;
        if !stanza.membri_online.contains_key(&mittente) {
            return Err(ErroreRelay::GruppoNonDisponibile);
        }
        if !stanza.membri_verificati.contains_key(&destinatario)
            || self.esiste_blocco(&mittente, &destinatario)
        {
            return Err(ErroreRelay::ContattoNonDisponibile);
        }
        if stanza.membri_online.contains_key(&destinatario)
            && let Ok(sessione_destinatario) = self.sessione_attiva(&destinatario)
        {
            return Ok(vec![EventoRelay::Instradamento {
                mittente: sessione,
                destinatario: sessione_destinatario.clone(),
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
            }]);
        }
        if !self.puo_accodare_tra(&mittente, &destinatario) {
            return Err(ErroreRelay::ContattoNonDisponibile);
        }
        let notifica_push = self.sessione_attiva(&destinatario).is_err();
        let mut eventi = Vec::new();
        let ricevuto = EventoSessione::PayloadPairwiseGruppoRicevuto {
            group_id: group_id.clone(),
            mittente,
            tipo,
            corpo,
        };
        self.accoda_evento_offline(
            &destinatario,
            &ricevuto,
            Self::ora_unix_corrente(),
            notifica_push,
            &mut eventi,
            esito_coda,
        )?;
        eventi.push(EventoRelay::Consegna {
            sessione,
            evento: EventoSessione::PayloadPairwiseGruppoInviato {
                richiesta,
                group_id,
                destinatario,
                tipo,
            },
        });
        Ok(eventi)
    }

    pub(super) fn instrada_messaggio_gruppo(
        &self,
        sessione: SessionId,
        richiesta: RichiestaId,
        group_id: GroupId,
        corpo: CorpoCifrato,
        esito_coda: &mut EsitoCodaRelay,
    ) -> Result<Vec<EventoRelay>, ErroreRelay> {
        let mittente = self.identita_principale_della_sessione(&sessione)?;
        let stanza = self.stanza_attiva(&group_id)?;
        if !stanza.membri_online.contains_key(&mittente) {
            return Err(ErroreRelay::GruppoNonDisponibile);
        }
        let mut peer_ids: Vec<&TacitusId> = stanza
            .membri_verificati
            .keys()
            .filter(|id| *id != &mittente && !self.esiste_blocco(&mittente, id))
            .collect();
        peer_ids.sort();

        let ora = Self::ora_unix_corrente();
        let ricevuto = EventoSessione::MessaggioGruppoRicevuto {
            group_id: group_id.clone(),
            mittente: mittente.clone(),
            corpo,
        };

        let mut destinatari_online = Vec::new();
        let mut eventi_coda = Vec::new();
        let mut accodati = 0_u32;
        let mut rifiutati_pieni = 0_u32;

        for peer_id in peer_ids {
            if stanza.membri_online.contains_key(peer_id)
                && let Ok(sessione_peer) = self.sessione_attiva(peer_id)
            {
                destinatari_online.push(sessione_peer.clone());
                continue;
            }
            if !self.puo_accodare_tra(&mittente, peer_id) {
                continue;
            }
            // Active WebSocket sessions that have not sent group.join yet still drain via group.join without Web Push.
            let notifica_push = self.sessione_attiva(peer_id).is_err();
            match self.accoda_evento_offline(
                peer_id,
                &ricevuto,
                ora,
                notifica_push,
                &mut eventi_coda,
                esito_coda,
            ) {
                Ok(()) => {
                    accodati += 1;
                }
                Err(ErroreRelay::CodaOfflinePiena) => {
                    rifiutati_pieni += 1;
                }
                Err(ErroreRelay::PayloadTroppoGrande) => {
                    return Err(ErroreRelay::PayloadTroppoGrande);
                }
                Err(ErroreRelay::ServizioNonDisponibile) => {
                    if destinatari_online.is_empty() && accodati == 0 {
                        return Err(ErroreRelay::ServizioNonDisponibile);
                    }
                }
                Err(_) => {}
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

    pub(super) fn rimuovi_membro_non_offline_da_gruppi(&mut self, identita: &TacitusId) {
        let group_ids: Vec<GroupId> = self.gruppi.keys().cloned().collect();
        for group_id in group_ids {
            if let Some(stanza) = self.gruppi.get_mut(&group_id)
                && stanza.membri_verificati.remove(identita).is_some()
                && let Some(archivio) = self.archivio.as_ref()
                && archivio.rimuovi_membro_gruppo(&group_id, identita).is_err()
            {
                tracing::warn!(evento = "errore_archivio_rimuovi_membro_scadenza");
            }
        }
    }

    pub(super) fn rimuovi_inviti_gruppo_creatore(
        &mut self,
        creatore: &TacitusId,
        esito_coda: &mut EsitoCodaRelay,
    ) -> Vec<EventoRelay> {
        let mut annullamenti = Vec::new();
        for stanza in self.gruppi.values_mut() {
            if &stanza.creatore_id != creatore {
                continue;
            }
            for (target_id, _) in stanza.inviti_pendenti.drain() {
                if let Some(archivio) = self.archivio.as_ref() {
                    if archivio
                        .rimuovi_invito_gruppo(&stanza.group_id, &target_id)
                        .is_err()
                    {
                        tracing::warn!(evento = "errore_archivio_rimuovi_invito_scadenza");
                    }
                    match archivio.rimuovi_invito_accodato(&target_id, &stanza.group_id) {
                        Ok(rimossi) if rimossi > 0 => esito_coda.queue_changed = true,
                        Ok(_) => {}
                        Err(_) => tracing::warn!(evento = "errore_archivio_rimuovi_invito_coda"),
                    }
                }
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
        let da_rimuovere: Vec<GroupId> = self
            .gruppi
            .iter()
            .filter(|(_, stanza)| self.stanza_inattiva(stanza))
            .map(|(gid, _)| gid.clone())
            .collect();
        for gid in da_rimuovere {
            self.gruppi.remove(&gid);
            if let Some(archivio) = self.archivio.as_ref()
                && archivio.rimuovi_stanza_gruppo(&gid).is_err()
            {
                tracing::warn!(evento = "errore_archivio_rimuovi_stanza_scadenza");
            }
        }
    }

    pub(super) fn rimuovi_inviti_gruppo_bloccati_per_identita(
        &mut self,
        identita: &TacitusId,
        esito_coda: &mut EsitoCodaRelay,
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
                    if let Some(archivio) = self.archivio.as_ref() {
                        if archivio
                            .rimuovi_invito_gruppo(&stanza.group_id, &target_id)
                            .is_err()
                        {
                            tracing::warn!(evento = "errore_archivio_rimuovi_invito_blocco");
                        }
                        match archivio.rimuovi_invito_accodato(&target_id, &stanza.group_id) {
                            Ok(rimossi) if rimossi > 0 => esito_coda.queue_changed = true,
                            Ok(_) => {}
                            Err(_) => {
                                tracing::warn!(evento = "errore_archivio_rimuovi_invito_coda");
                            }
                        }
                    }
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

    pub(super) fn snapshot_inviti_gruppo_escludendo(
        &self,
        identita: &TacitusId,
        sessione: &SessionId,
        escludi: &HashSet<(GroupId, u64)>,
    ) -> Vec<EventoRelay> {
        let mut con_id: Vec<(GroupId, &InvitoGruppoPendente)> = self
            .gruppi
            .iter()
            .filter_map(|(gid, stanza)| {
                stanza
                    .inviti_pendenti
                    .get(identita)
                    .filter(|inv| {
                        !escludi.contains(&(gid.clone(), inv.epoca))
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

    fn consegna_o_accoda_gruppo(
        &self,
        mittente: &TacitusId,
        destinatario: &TacitusId,
        evento: EventoSessione,
        ora: i64,
        eventi: &mut Vec<EventoRelay>,
        esito_coda: &mut EsitoCodaRelay,
    ) {
        if let Ok(sessione_peer) = self.sessione_attiva(destinatario) {
            eventi.push(EventoRelay::Consegna {
                sessione: sessione_peer.clone(),
                evento,
            });
        } else if self.puo_accodare_tra(mittente, destinatario) {
            let _ =
                self.accoda_evento_offline(destinatario, &evento, ora, true, eventi, esito_coda);
        }
    }

    fn stanza_ha_persistenza_attiva(&self, stanza: &StanzaGruppo) -> bool {
        stanza
            .membri_verificati
            .keys()
            .any(|id| self.identita_ha_offline_delivery(id))
            || stanza.inviti_pendenti.iter().any(|(target_id, inv)| {
                self.puo_accodare_invito_offline(&inv.creatore_id, target_id)
            })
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
        stanza.membri_verificati.contains_key(identita)
            || (stanza.creatore_id == *identita
                && (!stanza.inviti_pendenti.is_empty() || !stanza.revoche.is_empty()))
    }

    fn conteggio_gruppi_attivi(&self, identita: &TacitusId) -> usize {
        self.gruppi
            .values()
            .filter(|stanza| Self::identita_partecipa_al_gruppo(stanza, identita))
            .count()
    }

    fn stanza_inattiva(&self, stanza: &StanzaGruppo) -> bool {
        stanza.membri_verificati.is_empty()
            && stanza.inviti_pendenti.is_empty()
            && (stanza.revoche.is_empty()
                || (!self.identita.contains_key(&stanza.creatore_id)
                    && !self.identita_ha_offline_delivery(&stanza.creatore_id)))
    }

    pub(super) fn rimuovi_stanza_se_inattiva(&mut self, group_id: &GroupId) {
        let rimuovi = self
            .gruppi
            .get(group_id)
            .is_some_and(|stanza| self.stanza_inattiva(stanza));
        if rimuovi {
            self.gruppi.remove(group_id);
            if let Some(archivio) = self.archivio.as_ref()
                && archivio.rimuovi_stanza_gruppo(group_id).is_err()
            {
                tracing::warn!(evento = "errore_archivio_rimuovi_stanza_inattiva");
            }
        }
    }

    fn registra_tombstone(
        &mut self,
        group_id: GroupId,
        creatore_id: TacitusId,
        tombstone: GruppoScioltoTombstone,
        ora: i64,
        persisti: bool,
    ) {
        let firma = tombstone.firma.clone();
        let evicted =
            self.registra_tombstone_locale(group_id.clone(), creatore_id.clone(), tombstone);
        if persisti && let Some(archivio) = self.archivio.as_ref() {
            for (ev_gid, ev_creator) in evicted {
                if archivio
                    .rimuovi_scioglimento_gruppo(&ev_gid, &ev_creator)
                    .is_err()
                {
                    tracing::warn!(evento = "errore_archivio_rimuovi_scioglimento");
                }
            }
            if archivio
                .salva_scioglimento_gruppo(&group_id, &creatore_id, &firma, ora)
                .is_err()
            {
                tracing::warn!(evento = "errore_archivio_salva_scioglimento");
            }
        }
    }

    pub(super) fn registra_tombstone_locale(
        &mut self,
        group_id: GroupId,
        creatore_id: TacitusId,
        tombstone: GruppoScioltoTombstone,
    ) -> Vec<(GroupId, TacitusId)> {
        use crate::domain::gruppi::{MASSIMI_GRUPPI_SCIOLTI, MASSIMI_GRUPPI_SCIOLTI_PER_IDENTITA};
        let mut evicted = Vec::new();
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
                evicted.push(vecchia_chiave);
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
                evicted.push((vecchio_gid, vecchio_creatore));
            }
            self.ordine_tombstone_per_identita
                .entry(creatore_id)
                .or_default()
                .push_back(group_id);
            self.ordine_gruppi_sciolti.push_back(chiave.clone());
        }
        self.gruppi_sciolti.insert(chiave, tombstone);
        evicted
    }

    fn membri_stato_ordinati(stanza: &StanzaGruppo) -> Vec<MembroStatoGruppo> {
        let mut membri: Vec<_> = stanza
            .membri_verificati
            .values()
            .map(|m| MembroStatoGruppo {
                tacitus_id: m.tacitus_id.clone(),
                nickname: m.nickname.clone(),
                epoca: m.epoca,
                online: stanza.membri_online.contains_key(&m.tacitus_id),
            })
            .collect();
        membri.sort_by(|a, b| a.tacitus_id.cmp(&b.tacitus_id));
        membri
    }

    fn revoche_ordinate(stanza: &StanzaGruppo) -> Vec<RevocaGruppo> {
        let mut revoche: Vec<_> = stanza.revoche.values().cloned().collect();
        revoche.sort_by(|a, b| a.destinatario.cmp(&b.destinatario));
        revoche
    }
}
