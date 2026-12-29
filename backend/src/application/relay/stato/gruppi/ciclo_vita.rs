use std::collections::{BTreeMap, HashMap};

use tacitus_protocol::HYBRID_SIGNATURE_LEN;

use crate::{
    application::{
        ports::archivio_relay::MembroGruppoPersistito,
        relay::{ErroreRelay, EventoRelay, EventoSessione},
    },
    domain::{
        gruppi::{
            GroupId, MASSIME_REVOCHE_PER_GRUPPO, MASSIMI_GRUPPI_IN_MEMORIA, MASSIMI_GRUPPI_SCIOLTI,
            MASSIMI_GRUPPI_SCIOLTI_PER_IDENTITA, MASSIMO_GRUPPI_PER_IDENTITA,
            MASSIMO_MEMBRI_PER_GRUPPO, MAX_GROUP_REVOCATIONS_PER_FRAME, MembroGruppoOnline,
            RevocaGruppo, documento_creatore_atteso, documento_da_identita,
            verifica_certificato_membro, verifica_scioglimento_gruppo,
        },
        identita::TacitusId,
        relay::RichiestaId,
        sessioni::SessionId,
    },
};

use super::{
    super::{EsitoCodaRelay, GruppoAttivo, GruppoScioltoTombstone, Relay, SessioneMembroGruppo},
    ComandoUnioneGruppo,
};

fn deduplica_revoche_per_destinatario(revoche: Vec<RevocaGruppo>) -> Vec<RevocaGruppo> {
    let mut migliori: BTreeMap<TacitusId, RevocaGruppo> = BTreeMap::new();
    for revoca in revoche {
        let target = revoca.destinatario().clone();
        match migliori.get(&target) {
            Some(esistente) if esistente.epoca() >= revoca.epoca() => {}
            _ => {
                migliori.insert(target, revoca);
            }
        }
    }
    migliori.into_values().collect()
}

impl Relay {
    pub(in crate::application::relay::stato) fn unisciti_al_gruppo(
        &mut self,
        comando: ComandoUnioneGruppo,
        esito_coda: &mut EsitoCodaRelay,
    ) -> Result<Vec<EventoRelay>, ErroreRelay> {
        let ComandoUnioneGruppo {
            sessione,
            richiesta,
            group_id,
            nome,
            creatore_id,
            creatore_nickname,
            creatore_identity_nickname,
            creatore_chiave_pubblica,
            epoca,
            firma,
            revoche,
        } = comando;
        let mittente = self.identita_della_sessione(&sessione)?.clone();
        let device_id = self.device_id_della_sessione(&sessione);
        if epoca == 0 || revoche.len() > MAX_GROUP_REVOCATIONS_PER_FRAME {
            return Err(ErroreRelay::RichiestaNonValida);
        }
        let creatore_identity_nick = creatore_identity_nickname
            .as_deref()
            .or_else(|| {
                self.gruppi
                    .get(&group_id)
                    .filter(|g| g.creatore_id == creatore_id)
                    .and_then(|g| g.creatore_identity_nickname.as_deref())
            })
            .unwrap_or(creatore_nickname.as_str());
        let creatore_doc = documento_creatore_atteso(
            &creatore_id,
            creatore_identity_nick,
            &creatore_chiave_pubblica,
        )
        .map_err(|_| ErroreRelay::RichiestaNonValida)?;
        let authoritative_creatore_id_nick = creatore_doc.nickname().to_owned();
        if !verifica_certificato_membro(&group_id, &creatore_doc, &mittente, epoca, &nome, &firma) {
            return Err(ErroreRelay::RichiestaNonValida);
        }
        for revoca in &revoche {
            if !revoca.verifica(&group_id, &creatore_doc) {
                return Err(ErroreRelay::RichiestaNonValida);
            }
        }
        if self.gruppi_sciolti.keys().any(|(gid, _)| gid == &group_id) {
            return Err(ErroreRelay::GruppoSciolto);
        }

        if let Some(gruppo) = self.gruppi.get(&group_id) {
            if gruppo.nome != nome || (gruppo.ruoli.is_empty() && gruppo.creatore_id != creatore_id)
            {
                return Err(ErroreRelay::RichiestaNonValida);
            }
            // After a delegation, a join may only resume an admission already accepted.
            // Neither old owner credentials nor a hand-crafted revocation sync may change it.
            if !gruppo.ruoli.is_empty() {
                if gruppo
                    .revoche
                    .get(&mittente)
                    .is_some_and(|r| r.epoca() >= epoca)
                {
                    return Err(ErroreRelay::MembroGruppoRevocato);
                }
                if gruppo
                    .membri_verificati
                    .get(&mittente)
                    .is_none_or(|m| m.epoca != epoca)
                    || gruppo.firme_membri.get(&mittente) != Some(&firma)
                    || revoche.iter().any(|r| {
                        gruppo
                            .revoche
                            .get(r.destinatario())
                            .is_none_or(|v| v.epoca() < r.epoca())
                    })
                {
                    return Err(ErroreRelay::RichiestaNonValida);
                }
            }
            let gia_membro = gruppo.membri_verificati.contains_key(&mittente);
            let gia_partecipante = Self::identita_partecipa_al_gruppo(gruppo, &mittente);
            if !gia_partecipante
                && self.conteggio_gruppi_attivi(&mittente) >= MASSIMO_GRUPPI_PER_IDENTITA
            {
                return Err(ErroreRelay::TroppiGruppi);
            }
            if !gia_membro && gruppo.membri_verificati.len() >= MASSIMO_MEMBRI_PER_GRUPPO {
                return Err(ErroreRelay::GruppoNonDisponibile);
            }
            if gruppo
                .revoche
                .get(&mittente)
                .is_some_and(|r| r.epoca() >= epoca)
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
            .any(|r| r.destinatario() == &mittente && r.epoca() >= epoca)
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

        let ora = self.ora_unix_corrente();
        let ha_offline_mittente = self.identita_ha_offline_delivery(&mittente);
        let persisti_gruppo = ha_offline_mittente
            || self.identita_ha_offline_delivery(&creatore_id)
            || self
                .gruppi
                .get(&group_id)
                .is_some_and(|gruppo| self.gruppo_ha_persistenza_attiva(gruppo));
        let epoca_effettiva = self
            .gruppi
            .get(&group_id)
            .and_then(|gruppo| gruppo.membri_verificati.get(&mittente))
            .map_or(epoca, |esistente| esistente.epoca.max(epoca));

        let revoche_uniche = deduplica_revoche_per_destinatario(revoche);
        let mut revoche_da_applicare = Vec::new();
        {
            let existing_revocations = self.gruppi.get(&group_id).map(|g| &g.revoche);
            let existing_count = existing_revocations.map_or(0, HashMap::len);
            let mut inserted_new = 0_usize;
            for revoca in revoche_uniche {
                let aggiorna = match existing_revocations.and_then(|r| r.get(revoca.destinatario()))
                {
                    Some(esistente) => revoca.epoca() > esistente.epoca(),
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
                    revoche_da_applicare.push(revoca);
                }
            }
        }

        let voci_coda = if ha_offline_mittente && let Some(archivio) = self.archivio.as_ref() {
            match archivio.drena_coda_gruppo_dispositivo(
                &mittente,
                Some(&device_id),
                &group_id,
                ora,
            ) {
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
            if persisti_gruppo {
                if archivio
                    .salva_gruppo_completo(
                        &group_id,
                        &nome,
                        &creatore_id,
                        Some(&authoritative_creatore_id_nick),
                        ora,
                    )
                    .is_err()
                {
                    tracing::warn!(evento = "errore_archivio_salva_gruppo");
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

        let connected_seq = self.alloc_seq();
        let mut inviti_coda_da_rimuovere = Vec::new();
        let mut revoche_espulse = Vec::new();
        let mut identita_revocate_toccate = Vec::new();
        {
            let gruppo = self
                .gruppi
                .entry(group_id.clone())
                .or_insert_with(|| GruppoAttivo {
                    group_id: group_id.clone(),
                    nome: nome.clone(),
                    creatore_id: creatore_id.clone(),
                    creatore_identity_nickname: Some(authoritative_creatore_id_nick.clone()),
                    sessioni_online: HashMap::new(),
                    ruoli: Vec::new(),
                    firme_membri: HashMap::new(),
                    membri_verificati: HashMap::new(),
                    inviti_pendenti: HashMap::new(),
                    revoche: HashMap::new(),
                });
            if epoca == epoca_effettiva {
                gruppo.firme_membri.insert(mittente.clone(), firma);
            }
            if gruppo.creatore_identity_nickname.is_none() && gruppo.creatore_id == creatore_id {
                gruppo.creatore_identity_nickname = Some(authoritative_creatore_id_nick);
            }

            for revoca in revoche_da_applicare {
                let target_id = revoca.destinatario().clone();
                let target_epoca = revoca.epoca();
                if gruppo
                    .revoche
                    .get(&target_id)
                    .is_none_or(|cur| target_epoca > cur.epoca())
                {
                    gruppo.revoche.insert(target_id.clone(), revoca.clone());
                }
                if gruppo
                    .inviti_pendenti
                    .get(&target_id)
                    .is_some_and(|inv| inv.epoca <= target_epoca)
                {
                    gruppo.inviti_pendenti.remove(&target_id);
                    if let Some(archivio) = self.archivio.as_ref()
                        && archivio
                            .rimuovi_invito_gruppo(&group_id, &target_id)
                            .is_err()
                    {
                        tracing::warn!(evento = "errore_archivio_rimuovi_invito_gruppo");
                    }
                    inviti_coda_da_rimuovere.push(target_id.clone());
                }
                let era_membro = gruppo
                    .membri_verificati
                    .get(&target_id)
                    .is_some_and(|m| m.epoca <= target_epoca);
                if era_membro {
                    gruppo.sessioni_online.remove(&target_id);
                    gruppo.membri_verificati.remove(&target_id);
                    gruppo.firme_membri.remove(&target_id);
                    if let Some(archivio) = self.archivio.as_ref()
                        && archivio
                            .rimuovi_membro_gruppo(&group_id, &target_id)
                            .is_err()
                    {
                        tracing::warn!(evento = "errore_archivio_rimuovi_membro_gruppo");
                    }
                    revoche_espulse.push(revoca);
                }
                identita_revocate_toccate.push(target_id);
            }

            if gruppo
                .inviti_pendenti
                .get(&mittente)
                .is_some_and(|inv| inv.epoca <= epoca)
            {
                gruppo.inviti_pendenti.remove(&mittente);
                if let Some(archivio) = self.archivio.as_ref()
                    && archivio
                        .rimuovi_invito_gruppo(&group_id, &mittente)
                        .is_err()
                {
                    tracing::warn!(evento = "errore_archivio_rimuovi_invito_gruppo");
                }
            }
        }
        for target_id in inviti_coda_da_rimuovere {
            self.rimuovi_invito_accodato_con_esito(&target_id, &group_id, esito_coda);
        }

        let membro = MembroGruppoOnline {
            tacitus_id: mittente.clone(),
            nickname: nickname.clone(),
            epoca: epoca_effettiva,
        };
        let (
            device_era_gia_online,
            stato_membri,
            stato_revoche,
            device_ids_mittente,
            altre_sessioni_online,
            altri_verificati,
        ) = {
            let gruppo = self
                .gruppi
                .get_mut(&group_id)
                .ok_or(ErroreRelay::GruppoNonDisponibile)?;
            let device_era_gia_online = gruppo
                .sessioni_online
                .get(&mittente)
                .is_some_and(|devs| devs.contains_key(&device_id));
            gruppo
                .sessioni_online
                .entry(mittente.clone())
                .or_default()
                .insert(
                    device_id.clone(),
                    SessioneMembroGruppo {
                        sessione: sessione.clone(),
                        device_id: device_id.clone(),
                        nickname,
                        connected_seq,
                    },
                );
            gruppo
                .membri_verificati
                .insert(mittente.clone(), membro.clone());

            let stato_membri = Self::membri_stato_ordinati(gruppo);
            let stato_revoche = Self::revoche_ordinate(gruppo);
            let device_ids_mittente = Self::gruppo_device_ids_ordinati(gruppo, &mittente);
            let altre_sessioni_online: Vec<SessionId> = Self::gruppo_sessioni_tutte(gruppo)
                .into_iter()
                .filter_map(|(_, _, s)| (s != sessione).then_some(s))
                .collect();
            let altri_verificati: Vec<TacitusId> = gruppo
                .membri_verificati
                .keys()
                .filter(|id| *id != &mittente)
                .cloned()
                .collect();
            (
                device_era_gia_online,
                stato_membri,
                stato_revoche,
                device_ids_mittente,
                altre_sessioni_online,
                altri_verificati,
            )
        };
        for target_id in identita_revocate_toccate {
            self.sincronizza_indice_gruppo_per_identita(&target_id, &group_id);
        }
        self.sincronizza_indice_gruppo_per_identita(&creatore_id, &group_id);
        self.sincronizza_indice_gruppo_per_identita(&mittente, &group_id);

        let totale_revoche =
            (stato_revoche.len() > MAX_GROUP_REVOCATIONS_PER_FRAME).then_some(stato_revoche.len());
        let revoche_pagina: Vec<RevocaGruppo> = stato_revoche
            .into_iter()
            .take(MAX_GROUP_REVOCATIONS_PER_FRAME)
            .collect();
        let mut eventi = self.sincronizza_ruoli(&sessione, &group_id);
        eventi.push(EventoRelay::Consegna {
            sessione: sessione.clone(),
            evento: EventoSessione::StatoGruppo {
                revisione_ruoli: self.gruppi[&group_id].ruoli.len(),
                richiesta,
                group_id: group_id.clone(),
                nome,
                creatore_id,
                membri: stato_membri,
                revoche: revoche_pagina,
                totale_revoche,
            },
        });

        let partecipanti_chiamata = self.partecipanti_chiamata_gruppo(&group_id);
        if !partecipanti_chiamata.is_empty() {
            eventi.push(EventoRelay::Consegna {
                sessione: sessione.clone(),
                evento: EventoSessione::StatoChiamataGruppo {
                    richiesta: None,
                    group_id: group_id.clone(),
                    partecipanti: partecipanti_chiamata,
                },
            });
        }

        for voce in voci_coda {
            eventi.push(EventoRelay::ConsegnaAccodata {
                sessione: sessione.clone(),
                queue_id: voce.id,
                evento: self.normalizza_evento_accodato(voce.evento),
            });
        }

        if !device_era_gia_online {
            for sessione_peer in altre_sessioni_online {
                eventi.push(EventoRelay::Consegna {
                    sessione: sessione_peer,
                    evento: EventoSessione::MembroGruppoOnline {
                        group_id: group_id.clone(),
                        membro: membro.clone(),
                        device_id: Some(device_id.clone()),
                        device_ids: device_ids_mittente.clone(),
                    },
                });
            }
        }

        for revoca in revoche_espulse {
            eventi
                .extend(self.rimuovi_identita_da_chiamata_gruppo(&group_id, revoca.destinatario()));
            for peer_id in &altri_verificati {
                if peer_id == revoca.destinatario() {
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
            if revoca.destinatario() != &mittente {
                let target = revoca.destinatario().clone();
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

    pub(in crate::application::relay::stato) fn sincronizza_revoche_gruppo(
        &mut self,
        sessione: &SessionId,
        richiesta: RichiestaId,
        group_id: GroupId,
        offset: usize,
        revoche: Vec<RevocaGruppo>,
        esito_coda: &mut EsitoCodaRelay,
    ) -> Result<Vec<EventoRelay>, ErroreRelay> {
        let mittente = self.identita_della_sessione(sessione)?.clone();
        if revoche.len() > MAX_GROUP_REVOCATIONS_PER_FRAME {
            return Err(ErroreRelay::RichiestaNonValida);
        }
        let (creatore_id, creatore_id_nick) = {
            let gruppo = self.gruppo_attivo(&group_id)?;
            if !gruppo.ruoli.is_empty()
                && revoche.iter().any(|r| {
                    gruppo
                        .revoche
                        .get(r.destinatario())
                        .is_none_or(|v| v.epoca() < r.epoca())
                })
            {
                return Err(ErroreRelay::RichiestaNonValida);
            }
            if gruppo.proprietario() != &mittente
                && !gruppo.membri_verificati.contains_key(&mittente)
            {
                return Err(ErroreRelay::GruppoNonDisponibile);
            }
            (
                gruppo.creatore_id.clone(),
                gruppo.creatore_identity_nickname.clone(),
            )
        };

        let mut revoche_da_applicare = Vec::new();
        if !revoche.is_empty() {
            let (creatore_nick, creatore_pk) =
                if let Some(runtime) = self.identita.get(&creatore_id) {
                    (
                        creatore_id_nick
                            .unwrap_or_else(|| runtime.identita.identity_nickname().to_owned()),
                        runtime.identita.documento_pubblico().to_vec(),
                    )
                } else if let Some(archivio) = self.archivio.as_ref()
                    && let Ok(Some(meta)) = archivio.leggi_meta_identita(&creatore_id)
                    && let Some(pk) = meta.public_key
                {
                    (creatore_id_nick.unwrap_or(meta.identity_nickname), pk)
                } else {
                    return Err(ErroreRelay::RichiestaNonValida);
                };
            let creatore_doc =
                documento_creatore_atteso(&creatore_id, &creatore_nick, &creatore_pk)
                    .map_err(|_| ErroreRelay::RichiestaNonValida)?;
            for revoca in &revoche {
                if !revoca.verifica(&group_id, &creatore_doc) {
                    return Err(ErroreRelay::RichiestaNonValida);
                }
            }
            let revoche_uniche = deduplica_revoche_per_destinatario(revoche);
            let gruppo = self.gruppo_attivo(&group_id)?;
            let existing_count = gruppo.revoche.len();
            let mut inserted_new = 0_usize;
            for revoca in revoche_uniche {
                let aggiorna = match gruppo.revoche.get(revoca.destinatario()) {
                    Some(esistente) => revoca.epoca() > esistente.epoca(),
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
                    revoche_da_applicare.push(revoca);
                }
            }
        }

        let ora = self.ora_unix_corrente();
        let persisti_gruppo = self
            .gruppi
            .get(&group_id)
            .is_some_and(|gruppo| self.gruppo_ha_persistenza_attiva(gruppo));
        if persisti_gruppo && let Some(archivio) = self.archivio.as_ref() {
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

        let mut inviti_coda_da_rimuovere = Vec::new();
        let mut membri_db_da_rimuovere = Vec::new();
        let mut revoche_espulse = Vec::new();
        let mut identita_revocate_toccate = Vec::new();
        let (stato_revoche, altri_verificati) = {
            let gruppo = self.gruppo_attivo_mut(&group_id)?;
            for revoca in revoche_da_applicare {
                let target_id = revoca.destinatario().clone();
                let target_epoca = revoca.epoca();
                if gruppo
                    .revoche
                    .get(&target_id)
                    .is_none_or(|cur| target_epoca > cur.epoca())
                {
                    gruppo.revoche.insert(target_id.clone(), revoca.clone());
                }
                if gruppo
                    .inviti_pendenti
                    .get(&target_id)
                    .is_some_and(|inv| inv.epoca <= target_epoca)
                {
                    gruppo.inviti_pendenti.remove(&target_id);
                    inviti_coda_da_rimuovere.push(target_id.clone());
                }
                let era_membro = gruppo
                    .membri_verificati
                    .get(&target_id)
                    .is_some_and(|m| m.epoca <= target_epoca);
                if era_membro {
                    gruppo.sessioni_online.remove(&target_id);
                    gruppo.membri_verificati.remove(&target_id);
                    gruppo.firme_membri.remove(&target_id);
                    membri_db_da_rimuovere.push(target_id.clone());
                    revoche_espulse.push(revoca);
                }
                identita_revocate_toccate.push(target_id);
            }
            let stato_revoche = Self::revoche_ordinate(gruppo);
            let altri_verificati: Vec<TacitusId> = gruppo
                .membri_verificati
                .keys()
                .filter(|id| *id != &mittente)
                .cloned()
                .collect();
            (stato_revoche, altri_verificati)
        };
        if let Some(archivio) = self.archivio.as_ref() {
            for target_id in &inviti_coda_da_rimuovere {
                if archivio
                    .rimuovi_invito_gruppo(&group_id, target_id)
                    .is_err()
                {
                    tracing::warn!(evento = "errore_archivio_rimuovi_invito_gruppo");
                }
            }
            for target_id in &membri_db_da_rimuovere {
                if archivio
                    .rimuovi_membro_gruppo(&group_id, target_id)
                    .is_err()
                {
                    tracing::warn!(evento = "errore_archivio_rimuovi_membro_gruppo");
                }
            }
        }
        for target_id in inviti_coda_da_rimuovere {
            self.rimuovi_invito_accodato_con_esito(&target_id, &group_id, esito_coda);
        }
        for target_id in identita_revocate_toccate {
            self.sincronizza_indice_gruppo_per_identita(&target_id, &group_id);
        }

        let totale = stato_revoche.len();
        let pagina: Vec<RevocaGruppo> = stato_revoche
            .into_iter()
            .skip(offset)
            .take(MAX_GROUP_REVOCATIONS_PER_FRAME)
            .collect();
        let has_more = offset.saturating_add(pagina.len()) < totale;

        let mut eventi = vec![EventoRelay::Consegna {
            sessione: sessione.clone(),
            evento: EventoSessione::RevocheGruppoSincronizzate {
                richiesta,
                group_id: group_id.clone(),
                offset,
                totale,
                has_more,
                revoche: pagina,
            },
        }];

        for revoca in revoche_espulse {
            eventi
                .extend(self.rimuovi_identita_da_chiamata_gruppo(&group_id, revoca.destinatario()));
            for peer_id in &altri_verificati {
                if peer_id == revoca.destinatario() {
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
            if revoca.destinatario() != &mittente {
                let target = revoca.destinatario().clone();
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

    pub(in crate::application::relay::stato) fn elimina_gruppo(
        &mut self,
        sessione: &SessionId,
        richiesta: RichiestaId,
        group_id: GroupId,
        firma: Vec<u8>,
        esito_coda: &mut EsitoCodaRelay,
    ) -> Result<Vec<EventoRelay>, ErroreRelay> {
        let mittente = self.identita_della_sessione(sessione)?.clone();
        if firma.len() != HYBRID_SIGNATURE_LEN {
            return Err(ErroreRelay::RichiestaNonValida);
        }
        if self
            .gruppi_sciolti
            .contains_key(&(group_id.clone(), mittente.clone()))
        {
            return Err(ErroreRelay::GruppoSciolto);
        }
        let gruppo_creatore = match self.gruppi.get(&group_id) {
            Some(gruppo) => gruppo.proprietario().clone(),
            None if self.gruppi_sciolti.keys().any(|(gid, _)| gid == &group_id) => {
                return Err(ErroreRelay::RichiestaNonValida);
            }
            None => return Err(ErroreRelay::GruppoNonDisponibile),
        };
        if gruppo_creatore != mittente {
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

        let ora = self.ora_unix_corrente();
        let persisti_tombstone = self.identita_ha_offline_delivery(&mittente)
            || self
                .gruppi
                .get(&group_id)
                .is_some_and(|g| self.gruppo_ha_persistenza_attiva(g));
        if let Some(archivio) = self.archivio.as_ref()
            && archivio.rimuovi_gruppo(&group_id).is_err()
        {
            tracing::warn!(evento = "errore_archivio_rimuovi_gruppo_elimina");
            return Err(ErroreRelay::ServizioNonDisponibile);
        }
        let sessioni_chiamata_gruppo = self
            .gruppi
            .get(&group_id)
            .map(Self::gruppo_sessioni_tutte)
            .unwrap_or_default();
        let eventi_chiamata_sciolta =
            self.chiudi_chiamata_gruppo_sciolto(&group_id, &sessioni_chiamata_gruppo);
        let gruppo = self.rimuovi_gruppo_e_indici(&group_id);
        self.registra_tombstone(
            group_id.clone(),
            gruppo
                .as_ref()
                .map_or_else(|| mittente.clone(), |g| g.creatore_id.clone()),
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
        eventi.extend(eventi_chiamata_sciolta);

        for attiva in self.tutte_sessioni_attive_identita(&mittente) {
            if attiva != *sessione {
                eventi.push(EventoRelay::Consegna {
                    sessione: attiva,
                    evento: EventoSessione::GruppoSciolto {
                        group_id: group_id.clone(),
                        firma: firma.clone(),
                    },
                });
            }
        }

        if let Some(gruppo) = gruppo {
            let mut peer_ids: Vec<TacitusId> = gruppo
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
            let mut invitees: Vec<TacitusId> = gruppo.inviti_pendenti.keys().cloned().collect();
            invitees.sort();
            for target_id in invitees {
                self.notifica_annullamento_invito(
                    &mittente,
                    &target_id,
                    &group_id,
                    ora,
                    &mut eventi,
                    esito_coda,
                );
            }
        }

        Ok(eventi)
    }

    pub(in crate::application::relay::stato) fn abbandona_gruppo(
        &mut self,
        sessione: &SessionId,
        richiesta: RichiestaId,
        group_id: GroupId,
        esito_coda: &mut EsitoCodaRelay,
    ) -> Result<Vec<EventoRelay>, ErroreRelay> {
        let mittente = self.identita_della_sessione(sessione)?.clone();
        {
            let gruppo = self.gruppo_attivo(&group_id)?;
            if gruppo.proprietario() == &mittente {
                return Err(ErroreRelay::RichiestaNonValida);
            }
            if !gruppo.membri_verificati.contains_key(&mittente) {
                return Err(ErroreRelay::GruppoNonDisponibile);
            }
        }
        let non_consegnati = if let Some(archivio) = self.archivio.as_ref() {
            archivio
                .rimuovi_membro_gruppo(&group_id, &mittente)
                .map_err(|_| ErroreRelay::ServizioNonDisponibile)?
        } else {
            vec![]
        };
        let gruppo = self.gruppo_attivo_mut(&group_id)?;
        gruppo.sessioni_online.remove(&mittente);
        gruppo.membri_verificati.remove(&mittente);
        gruppo.firme_membri.remove(&mittente);
        let mut altri_verificati: Vec<TacitusId> =
            gruppo.membri_verificati.keys().cloned().collect();
        altri_verificati.sort();
        let eventi_chiamata_uscita = self.rimuovi_identita_da_chiamata_gruppo(&group_id, &mittente);
        self.sincronizza_indice_gruppo_per_identita(&mittente, &group_id);

        let ora = self.ora_unix_corrente();
        let mut eventi = vec![EventoRelay::Consegna {
            sessione: sessione.clone(),
            evento: EventoSessione::GruppoAbbandonato {
                richiesta,
                group_id: group_id.clone(),
            },
        }];
        eventi.extend(eventi_chiamata_uscita);
        self.annulla_inviti_emittente(
            &group_id,
            &mittente,
            &non_consegnati,
            &mut eventi,
            esito_coda,
        );
        self.rimuovi_gruppo_se_inattivo(&group_id);
        for attiva in self.tutte_sessioni_attive_identita(&mittente) {
            if attiva != *sessione {
                eventi.push(EventoRelay::Consegna {
                    sessione: attiva,
                    evento: EventoSessione::MembroGruppoUscito {
                        group_id: group_id.clone(),
                        tacitus_id: mittente.clone(),
                    },
                });
            }
        }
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

    pub(in crate::application::relay::stato) fn registra_tombstone_locale(
        &mut self,
        group_id: GroupId,
        creatore_id: TacitusId,
        tombstone: GruppoScioltoTombstone,
    ) -> Vec<(GroupId, TacitusId)> {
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
}
