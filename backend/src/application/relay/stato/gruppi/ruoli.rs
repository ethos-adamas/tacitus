use crate::{
    application::relay::{ErroreRelay, EventoRelay, EventoSessione},
    domain::{
        gruppi::{
            AzioneRuolo, CambioRuolo, GroupId, MAX_GROUP_ROLE_CHANGES_PER_FRAME, ModificaRuolo,
            ModificaRuoloVerificata, proprietario_gruppo,
        },
        identita::TacitusId,
        relay::RichiestaId,
        sessioni::SessionId,
    },
};

use super::{EsitoCodaRelay, GruppoAttivo, Relay};

impl GruppoAttivo {
    pub(super) fn proprietario(&self) -> &TacitusId {
        proprietario_gruppo(&self.creatore_id, &self.ruoli)
    }

    pub(super) fn ultimo_ruolo(&self, id: &TacitusId) -> Option<&ModificaRuolo> {
        self.ruoli
            .iter()
            .rev()
            .map(|r| &r.modifica)
            .find(|m| m.destinatario == *id)
    }

    pub(super) fn puo_gestire_membri(&self, id: &TacitusId) -> bool {
        self.proprietario() == id
            || self.ultimo_ruolo(id).is_some_and(|m| {
                m.azione == AzioneRuolo::Promuovi
                    && self
                        .membri_verificati
                        .get(id)
                        .is_some_and(|membro| membro.epoca == m.epoca_membro)
            })
    }

    pub(super) fn puo_rimuovere(&self, mittente: &TacitusId, target: &TacitusId) -> bool {
        self.proprietario() != target
            && mittente != target
            && (self.proprietario() == mittente
                || (self.puo_gestire_membri(mittente)
                    && !self.puo_gestire_membri(target)
                    && self.membri_verificati.contains_key(target)))
    }
}

impl Relay {
    fn supporta_ruoli(&self, sessione: &SessionId) -> bool {
        self.identita_della_sessione(sessione)
            .ok()
            .and_then(|id| self.identita.get(id))
            .and_then(|runtime| {
                runtime
                    .connessioni
                    .get(&self.device_id_della_sessione(sessione))
            })
            .is_some_and(|s| s.features.iter().any(|f| f == "group_roles"))
    }

    pub(super) fn sincronizza_ruoli(
        &self,
        sessione: &SessionId,
        gid: &GroupId,
    ) -> Vec<EventoRelay> {
        let gruppo = &self.gruppi[gid];
        if gruppo.ruoli.is_empty() || !self.supporta_ruoli(sessione) {
            return vec![];
        }
        // Each entry includes two public documents and a hybrid signature (< 11 KiB).
        gruppo
            .ruoli
            .chunks(MAX_GROUP_ROLE_CHANGES_PER_FRAME)
            .map(|pagina| EventoRelay::Consegna {
                sessione: sessione.clone(),
                evento: EventoSessione::RuoliGruppoAggiornati {
                    richiesta: None,
                    group_id: gid.clone(),
                    cambi: pagina.to_vec(),
                },
            })
            .collect()
    }

    pub(in crate::application::relay::stato) fn aggiorna_ruolo_gruppo(
        &mut self,
        sessione: SessionId,
        richiesta: RichiestaId,
        modifica: ModificaRuoloVerificata,
        esito_coda: &mut EsitoCodaRelay,
    ) -> Result<Vec<EventoRelay>, ErroreRelay> {
        let mittente = self.identita_della_sessione(&sessione)?.clone();
        let identita = &self.identita[&mittente].identita;
        let (group_id, modifica) = modifica
            .per_identita(identita)
            .map_err(|_| ErroreRelay::RichiestaNonValida)?;
        let gruppo = self.gruppo_attivo(&group_id)?;
        let target = &modifica.destinatario;
        if gruppo.proprietario() != &mittente
            || !self.supporta_ruoli(&sessione)
            || !gruppo.membri_verificati.contains_key(&mittente)
            || !gruppo
                .sessioni_online
                .get(&mittente)
                .is_some_and(|devices| devices.values().any(|s| s.sessione == sessione))
            || gruppo
                .membri_verificati
                .get(target)
                .is_none_or(|m| m.epoca != modifica.epoca_membro)
            || match modifica.azione {
                AzioneRuolo::Promuovi => gruppo.puo_gestire_membri(target),
                AzioneRuolo::Retrocedi => !gruppo.puo_gestire_membri(target),
                AzioneRuolo::Trasferisci => false,
            }
        {
            return Err(ErroreRelay::RichiestaNonValida);
        }
        let (nickname_destinatario, chiave_destinatario) =
            if let Some(runtime) = self.identita.get(target) {
                (
                    runtime.identita.identity_nickname().to_owned(),
                    runtime.identita.documento_pubblico().to_vec(),
                )
            } else {
                let meta = self
                    .leggi_meta_identita_cached(target)
                    .ok_or(ErroreRelay::GruppoNonDisponibile)?;
                (
                    meta.identity_nickname.clone(),
                    meta.public_key
                        .clone()
                        .ok_or(ErroreRelay::GruppoNonDisponibile)?,
                )
            };
        let cambio = CambioRuolo {
            modifica,
            proprietario: mittente,
            nickname_proprietario: identita.identity_nickname().to_owned(),
            chiave_proprietario: identita.documento_pubblico().to_vec(),
            nickname_destinatario,
            chiave_destinatario,
        };
        if !cambio.coerente_con_catena(&gruppo.creatore_id, &gruppo.ruoli) {
            return Err(ErroreRelay::RichiestaNonValida);
        }
        let non_consegnati = if self.gruppo_ha_persistenza_attiva(gruppo)
            && let Some(archivio) = &self.archivio
        {
            archivio
                .salva_cambio_ruolo(&group_id, &cambio)
                .map_err(|_| ErroreRelay::ServizioNonDisponibile)?
        } else {
            vec![]
        };
        let gruppo = self.gruppo_attivo_mut(&group_id)?;
        gruppo.ruoli.push(cambio.clone());
        let sessioni = Self::gruppo_sessioni_tutte(gruppo);
        let mut eventi = sessioni
            .into_iter()
            .filter(|(_, _, s)| self.supporta_ruoli(s))
            .map(|(_, _, s)| EventoRelay::Consegna {
                evento: EventoSessione::RuoliGruppoAggiornati {
                    richiesta: (s == sessione).then(|| richiesta.clone()),
                    group_id: group_id.clone(),
                    cambi: vec![cambio.clone()],
                },
                sessione: s,
            })
            .collect();
        if let Some(emittente) = cambio.emittente_decaduto() {
            self.annulla_inviti_emittente(
                &group_id,
                emittente,
                &non_consegnati,
                &mut eventi,
                esito_coda,
            );
        }
        Ok(eventi)
    }
}
