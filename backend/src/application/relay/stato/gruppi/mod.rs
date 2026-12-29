mod ciclo_vita;
mod instradamento;
mod inviti;
mod membri;
mod ruoli;

use crate::{
    application::relay::{ErroreRelay, EventoRelay, EventoSessione},
    domain::{
        dispositivi::DeviceId,
        gruppi::{GroupId, MembroStatoGruppo, NomeGruppo, RevocaGruppo, TipoPayloadPairwiseGruppo},
        identita::TacitusId,
        relay::{CorpoCifrato, RichiestaId},
        sessioni::SessionId,
    },
};

use super::{EsitoCodaRelay, GruppoAttivo, Relay, RichiestaAccodamentoOffline};

pub(super) struct ComandoUnioneGruppo {
    pub sessione: SessionId,
    pub richiesta: RichiestaId,
    pub group_id: GroupId,
    pub nome: NomeGruppo,
    pub creatore_id: TacitusId,
    pub creatore_nickname: String,
    pub creatore_identity_nickname: Option<String>,
    pub creatore_chiave_pubblica: Vec<u8>,
    pub epoca: u64,
    pub firma: Vec<u8>,
    pub revoche: Vec<RevocaGruppo>,
}

pub(super) struct ComandoInvioInvitoGruppo {
    pub sessione: SessionId,
    pub richiesta: RichiestaId,
    pub group_id: GroupId,
    pub nome: NomeGruppo,
    pub destinatario: TacitusId,
    pub creatore_nickname: String,
    pub creatore_identity_nickname: Option<String>,
    pub creatore_chiave_pubblica: Vec<u8>,
    pub epoca: u64,
    pub firma: Vec<u8>,
}

pub(super) struct ComandoRimozioneMembroGruppo {
    pub sessione: SessionId,
    pub richiesta: RichiestaId,
    pub group_id: GroupId,
    pub destinatario: TacitusId,
    pub epoca: u64,
    pub firma: Vec<u8>,
}

pub(super) struct ComandoInstradamentoPairwiseGruppo {
    pub sessione: SessionId,
    pub richiesta: RichiestaId,
    pub group_id: GroupId,
    pub destinatario: TacitusId,
    pub destinatario_device_id: Option<DeviceId>,
    pub tipo: TipoPayloadPairwiseGruppo,
    pub corpo: CorpoCifrato,
}

impl Relay {
    pub(super) fn gruppo_sessioni_tutte(
        gruppo: &GruppoAttivo,
    ) -> Vec<(TacitusId, DeviceId, SessionId)> {
        let mut sessions = Vec::new();
        for (member_id, devices) in &gruppo.sessioni_online {
            for (device_id, entry) in devices {
                sessions.push((member_id.clone(), device_id.clone(), entry.sessione.clone()));
            }
        }
        sessions.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)));
        sessions
    }

    pub(self) fn gruppo_device_ids_ordinati(
        gruppo: &GruppoAttivo,
        identita: &TacitusId,
    ) -> Vec<DeviceId> {
        let mut ids: Vec<DeviceId> = gruppo
            .sessioni_online
            .get(identita)
            .map(|devices| devices.keys().cloned().collect())
            .unwrap_or_default();
        ids.sort();
        ids
    }

    pub(self) fn gruppo_sessione_piu_recente(
        gruppo: &GruppoAttivo,
        identita: &TacitusId,
    ) -> Option<SessionId> {
        gruppo
            .sessioni_online
            .get(identita)?
            .values()
            .max_by_key(|s| (s.connected_seq, &s.device_id))
            .map(|s| s.sessione.clone())
    }

    pub fn firma_scioglimento(&self, group_id: &GroupId, creatore_id: &TacitusId) -> Option<&[u8]> {
        self.gruppi_sciolti
            .get(&(group_id.clone(), creatore_id.clone()))
            .map(|t| t.firma.as_slice())
    }

    pub(self) fn consegna_o_accoda_gruppo(
        &mut self,
        mittente: &TacitusId,
        destinatario: &TacitusId,
        evento: EventoSessione,
        ora: i64,
        eventi: &mut Vec<EventoRelay>,
        esito_coda: &mut EsitoCodaRelay,
    ) {
        let sessioni_target = self.tutte_sessioni_attive_identita(destinatario);
        if !sessioni_target.is_empty() {
            for sessione_peer in sessioni_target {
                eventi.push(EventoRelay::Consegna {
                    sessione: sessione_peer,
                    evento: evento.clone(),
                });
            }
        } else if self.puo_accodare_tra(mittente, destinatario) {
            let _ = self.accoda_evento_offline(
                RichiestaAccodamentoOffline {
                    destinatario,
                    target_device_id: None,
                    evento: &evento,
                    ora,
                    notifica_push: true,
                },
                eventi,
                esito_coda,
            );
        }
    }

    pub(self) fn rimuovi_invito_accodato_con_esito(
        &mut self,
        destinatario: &TacitusId,
        group_id: &GroupId,
        esito_coda: &mut EsitoCodaRelay,
    ) -> usize {
        let Some(archivio) = self.archivio.as_ref() else {
            return 0;
        };
        match archivio.rimuovi_invito_accodato(destinatario, group_id) {
            Ok(rimossi) => {
                if rimossi > 0 {
                    esito_coda.queue_changed = true;
                }
                rimossi
            }
            Err(_) => {
                tracing::warn!(evento = "errore_archivio_rimuovi_invito_coda");
                0
            }
        }
    }

    /// Consegna l'annullamento di un invito a tutte le sessioni online del destinatario oppure
    /// elimina l'invito ancora in coda offline (accodando `group.invite.cancelled` se l'invito era già stato drenato).
    pub(self) fn notifica_annullamento_invito(
        &mut self,
        creatore: &TacitusId,
        target_id: &TacitusId,
        group_id: &GroupId,
        ora: i64,
        eventi: &mut Vec<EventoRelay>,
        esito_coda: &mut EsitoCodaRelay,
    ) {
        let evento_annullato = EventoSessione::InvitoGruppoAnnullato {
            richiesta: None,
            group_id: group_id.clone(),
            destinatario: target_id.clone(),
        };
        let sessioni_target = self.tutte_sessioni_attive_identita(target_id);
        if !sessioni_target.is_empty() {
            for sessione_target in sessioni_target {
                eventi.push(EventoRelay::Consegna {
                    sessione: sessione_target,
                    evento: evento_annullato.clone(),
                });
            }
        } else if self.puo_accodare_invito_offline(creatore, target_id) {
            let rimossi = self.rimuovi_invito_accodato_con_esito(target_id, group_id, esito_coda);
            if rimossi == 0 {
                let _ = self.accoda_evento_offline(
                    RichiestaAccodamentoOffline {
                        destinatario: target_id,
                        target_device_id: None,
                        evento: &evento_annullato,
                        ora,
                        notifica_push: true,
                    },
                    eventi,
                    esito_coda,
                );
            }
        }
    }

    pub(self) fn gruppo_ha_persistenza_attiva(&self, gruppo: &GruppoAttivo) -> bool {
        gruppo
            .membri_verificati
            .keys()
            .any(|id| self.identita_ha_offline_delivery(id))
            || gruppo.inviti_pendenti.iter().any(|(target_id, inv)| {
                self.puo_accodare_invito_offline(&inv.creatore_id, target_id)
            })
    }

    pub(super) fn gruppo_attivo(&self, group_id: &GroupId) -> Result<&GruppoAttivo, ErroreRelay> {
        if let Some(gruppo) = self.gruppi.get(group_id) {
            return Ok(gruppo);
        }
        if self.gruppi_sciolti.keys().any(|(gid, _)| gid == group_id) {
            return Err(ErroreRelay::GruppoSciolto);
        }
        Err(ErroreRelay::GruppoNonDisponibile)
    }

    pub(self) fn gruppo_attivo_mut(
        &mut self,
        group_id: &GroupId,
    ) -> Result<&mut GruppoAttivo, ErroreRelay> {
        if let Some(gruppo) = self.gruppi.get_mut(group_id) {
            return Ok(gruppo);
        }
        if self.gruppi_sciolti.keys().any(|(gid, _)| gid == group_id) {
            return Err(ErroreRelay::GruppoSciolto);
        }
        Err(ErroreRelay::GruppoNonDisponibile)
    }

    pub(self) fn identita_partecipa_al_gruppo(gruppo: &GruppoAttivo, identita: &TacitusId) -> bool {
        gruppo.membri_verificati.contains_key(identita)
            || (gruppo.proprietario() == identita
                && (!gruppo.inviti_pendenti.is_empty() || !gruppo.revoche.is_empty()))
    }

    pub(self) fn conteggio_gruppi_attivi(&self, identita: &TacitusId) -> usize {
        self.gruppi_per_identita
            .get(identita)
            .map(|group_ids| {
                group_ids
                    .iter()
                    .filter(|gid| {
                        self.gruppi.get(*gid).is_some_and(|gruppo| {
                            Self::identita_partecipa_al_gruppo(gruppo, identita)
                        })
                    })
                    .count()
            })
            .unwrap_or(0)
    }

    pub(self) fn gruppo_inattivo(&self, gruppo: &GruppoAttivo) -> bool {
        gruppo.membri_verificati.is_empty()
            && gruppo.inviti_pendenti.is_empty()
            && (gruppo.revoche.is_empty()
                || (!self.identita.contains_key(&gruppo.creatore_id)
                    && !self.identita_ha_offline_delivery(&gruppo.creatore_id)))
    }

    pub(super) fn rimuovi_gruppo_se_inattivo(&mut self, group_id: &GroupId) {
        let rimuovi = self
            .gruppi
            .get(group_id)
            .is_some_and(|gruppo| self.gruppo_inattivo(gruppo));
        if rimuovi {
            self.rimuovi_gruppo_e_indici(group_id);
            if let Some(archivio) = self.archivio.as_ref()
                && archivio.rimuovi_gruppo(group_id).is_err()
            {
                tracing::warn!(evento = "errore_archivio_rimuovi_gruppo_inattivo");
            }
        }
    }

    pub(super) fn pulisci_gruppi_dopo_scadenza(&mut self) {
        let da_rimuovere: Vec<GroupId> = self
            .gruppi
            .iter()
            .filter(|(_, gruppo)| self.gruppo_inattivo(gruppo))
            .map(|(gid, _)| gid.clone())
            .collect();
        for gid in da_rimuovere {
            self.rimuovi_gruppo_e_indici(&gid);
            if let Some(archivio) = self.archivio.as_ref()
                && archivio.rimuovi_gruppo(&gid).is_err()
            {
                tracing::warn!(evento = "errore_archivio_rimuovi_gruppo_scadenza");
            }
        }
    }

    pub(self) fn membri_stato_ordinati(gruppo: &GruppoAttivo) -> Vec<MembroStatoGruppo> {
        let mut membri: Vec<_> = gruppo
            .membri_verificati
            .values()
            .map(|m| {
                let device_ids = Self::gruppo_device_ids_ordinati(gruppo, &m.tacitus_id);
                MembroStatoGruppo {
                    tacitus_id: m.tacitus_id.clone(),
                    nickname: m.nickname.clone(),
                    epoca: m.epoca,
                    online: !device_ids.is_empty(),
                    device_ids,
                }
            })
            .collect();
        membri.sort_by(|a, b| a.tacitus_id.cmp(&b.tacitus_id));
        membri
    }

    pub(self) fn revoche_ordinate(gruppo: &GruppoAttivo) -> Vec<RevocaGruppo> {
        let mut revoche: Vec<_> = gruppo.revoche.values().cloned().collect();
        revoche.sort_by(|a, b| a.destinatario().cmp(b.destinatario()));
        revoche
    }
}
