use std::{collections::HashSet, time::Duration};

use tacitus_protocol::verify_nickname_update;

use crate::{
    application::{
        ports::archivio_relay::MetaIdentita,
        relay::{ErroreRelay, EventoRelay, EventoSessione},
    },
    domain::{
        dispositivi::{DEFAULT_DEVICE_LABEL, DeviceId},
        gruppi::GroupId,
        identita::{Nickname, TacitusId},
        relay::RichiestaId,
        sessioni::{Presenza, SessionId},
    },
};

use super::{EsitoCodaRelay, Relay};

const TOLLERANZA_DISCONNESSIONE: Duration = Duration::from_secs(30);

impl Relay {
    pub(super) fn disconnetti(
        &mut self,
        sessione: &SessionId,
    ) -> Result<Vec<EventoRelay>, ErroreRelay> {
        let (identita, device_id) = self
            .sessione_dispositivo
            .remove(sessione)
            .ok_or(ErroreRelay::AutenticazioneFallita)?;
        self.identita_per_sessione.remove(sessione);

        let mut removed_label = DEFAULT_DEVICE_LABEL.to_owned();
        let became_offline = {
            let runtime = self
                .identita
                .get_mut(&identita)
                .ok_or(ErroreRelay::AutenticazioneFallita)?;
            if let Some(removed) = runtime.connessioni.get(&device_id)
                && removed.sessione == *sessione
            {
                removed_label = removed.label.clone();
                runtime.connessioni.remove(&device_id);
            }
            let empty = runtime.connessioni.is_empty();
            if empty {
                runtime.in_grazia = Some(sessione.clone());
            }
            empty
        };

        if let Some(dev_meta) = self
            .dispositivi_per_identita
            .get(&identita)
            .and_then(|m| m.get(&device_id))
        {
            removed_label = dev_meta.label.clone();
        }

        if became_offline {
            self.rimuovi_intenti_uscenti(&identita);
        }

        let mut eventi = Vec::new();
        for attiva in self.tutte_sessioni_attive_identita(&identita) {
            eventi.push(EventoRelay::Consegna {
                sessione: attiva,
                evento: EventoSessione::PresenzaDispositivoCambiata {
                    device_id: device_id.clone(),
                    label: removed_label.clone(),
                    online: false,
                },
            });
        }

        let remaining_devices = self.dispositivi_online_identita(&identita);
        let presenza = if became_offline {
            Presenza::Offline
        } else {
            Presenza::Online
        };
        eventi.extend(self.notifica_presenza(&identita, presenza, remaining_devices));
        eventi.extend(self.disconnetti_sessione_da_gruppi(&identita, &device_id, sessione));
        eventi.extend(self.disconnetti_sessione_da_chiamate_dirette(
            &identita,
            &device_id,
            sessione,
            became_offline,
        ));

        if became_offline {
            eventi.push(EventoRelay::PianificaScadenza {
                identita,
                sessione: sessione.clone(),
                dopo: TOLLERANZA_DISCONNESSIONE,
            });
        }
        Ok(eventi)
    }

    pub(super) fn scadenza_sessione(
        &mut self,
        identita: &TacitusId,
        sessione: &SessionId,
        esito_coda: &mut EsitoCodaRelay,
    ) -> Vec<EventoRelay> {
        let Some(runtime) = self.identita.get(identita) else {
            return Vec::new();
        };
        let scadenza_corrente =
            runtime.connessioni.is_empty() && runtime.in_grazia.as_ref() == Some(sessione);
        if !scadenza_corrente {
            return Vec::new();
        }
        let ha_offline = runtime.ha_offline_delivery();
        let peers: Vec<TacitusId> = self
            .relazioni_per_identita
            .get(identita)
            .map(|set| set.iter().cloned().collect())
            .unwrap_or_default();
        let mut eventi = Vec::new();
        for altra in peers {
            let relazione =
                crate::domain::relazioni::Relazione::new(identita.clone(), altra.clone());
            if self.relazioni_offline_capable.contains(&relazione) {
                continue;
            }
            self.rimuovi_relazione_locale(identita, &altra);
            if let Some(archivio) = self.archivio.as_ref()
                && archivio.rimuovi_relazione(identita, &altra).is_err()
            {
                tracing::warn!(evento = "errore_archivio_rimuovi_relazione_scadenza");
            }
            let altre_sessioni = self.tutte_sessioni_attive_identita(&altra);
            if !altre_sessioni.is_empty() {
                let _ = self.conserva_intento(altra.clone(), identita.clone());
                for sessione_altra in altre_sessioni {
                    eventi.push(EventoRelay::Consegna {
                        sessione: sessione_altra,
                        evento: EventoSessione::RelazioneTerminata {
                            tacitus_id: identita.clone(),
                        },
                    });
                }
            }
        }
        self.rimuovi_intenti_uscenti(identita);
        if !ha_offline {
            eventi.extend(self.rimuovi_inviti_gruppo_creatore(identita, esito_coda));
            self.rimuovi_membro_non_offline_da_gruppi(identita);
        }
        if self.archivio.is_none() {
            self.rimuovi_blocchi_autore(identita);
        }
        self.identita.remove(identita);
        self.pulisci_gruppi_dopo_scadenza();
        eventi
    }

    pub(super) fn notifica_presenza(
        &self,
        identita: &TacitusId,
        presenza: Presenza,
        devices: Vec<DeviceId>,
    ) -> Vec<EventoRelay> {
        let mut eventi = Vec::new();
        let Some(peers) = self.relazioni_per_identita.get(identita) else {
            return eventi;
        };
        for altra in peers {
            self.notifica_sessioni_identita(
                altra,
                EventoSessione::PresenzaCambiata {
                    tacitus_id: identita.clone(),
                    presenza,
                    devices: devices.clone(),
                },
                &mut eventi,
            );
        }
        eventi
    }

    pub(super) fn aggiorna_nickname(
        &mut self,
        sessione: &SessionId,
        richiesta: Option<RichiestaId>,
        nickname: Nickname,
        updated_at: u64,
        firma: Vec<u8>,
    ) -> Result<Vec<EventoRelay>, ErroreRelay> {
        let mittente = self.identita_della_sessione(sessione)?.clone();
        let (current_ts, public_key) = {
            let runtime = self
                .identita
                .get(&mittente)
                .ok_or(ErroreRelay::AutenticazioneFallita)?;
            (
                runtime.nickname_updated_at,
                runtime.identita.documento_pubblico().to_vec(),
            )
        };
        if updated_at <= current_ts {
            return Err(ErroreRelay::RichiestaNonValida);
        }
        let normalized = verify_nickname_update(
            &mittente.to_bytes(),
            nickname.as_str(),
            updated_at,
            &public_key,
            &firma,
        )
        .map_err(|_| ErroreRelay::RichiestaNonValida)?;
        let validated_nickname =
            Nickname::parse(&normalized).map_err(|_| ErroreRelay::RichiestaNonValida)?;

        let ora = self.ora_unix_corrente();
        if let Some(archivio) = self.archivio.as_ref()
            && archivio
                .aggiorna_nickname_identita(&mittente, validated_nickname.as_str(), updated_at, ora)
                .is_err()
        {
            tracing::warn!(evento = "errore_archivio_aggiorna_nickname");
            return Err(ErroreRelay::ServizioNonDisponibile);
        }

        let meta_aggiornata = self.identita.get_mut(&mittente).map(|runtime| {
            runtime.identita.imposta_nickname(validated_nickname);
            runtime.nickname_updated_at = updated_at;
            MetaIdentita {
                tacitus_id: mittente.clone(),
                nickname: normalized.clone(),
                identity_nickname: runtime.identita.identity_nickname().to_owned(),
                nickname_updated_at: updated_at,
                public_key: Some(runtime.identita.documento_pubblico().to_vec()),
                features: runtime.features.clone(),
            }
        });
        if let Some(meta) = meta_aggiornata {
            self.aggiorna_cache_meta_identita(meta);
        }

        let mut peer_targets: HashSet<TacitusId> = self
            .relazioni_per_identita
            .get(&mittente)
            .cloned()
            .unwrap_or_default();

        for ((da, verso), req) in &mut self.richieste_contatto {
            if da == &mittente {
                req.mittente_nickname = normalized.clone();
                peer_targets.insert(verso.clone());
            }
        }

        let mut group_notifications: Vec<(GroupId, Vec<TacitusId>)> = Vec::new();
        let gruppi_candidati: Vec<GroupId> = self
            .gruppi_per_identita
            .get(&mittente)
            .map(|set| set.iter().cloned().collect())
            .unwrap_or_default();
        for group_id in gruppi_candidati {
            let Some(gruppo) = self.gruppi.get_mut(&group_id) else {
                continue;
            };
            let mut touched_group = false;
            if let Some(member) = gruppo.membri_verificati.get_mut(&mittente) {
                member.nickname = normalized.clone();
                touched_group = true;
            }
            if let Some(dev_sessions) = gruppo.sessioni_online.get_mut(&mittente) {
                for entry in dev_sessions.values_mut() {
                    entry.nickname = normalized.clone();
                }
            }
            let mut touched_invite_targets: Vec<TacitusId> = Vec::new();
            for (target_id, inv) in &mut gruppo.inviti_pendenti {
                if inv.creatore_id == mittente {
                    inv.creatore_nickname = normalized.clone();
                    if *target_id != mittente {
                        touched_invite_targets.push(target_id.clone());
                    }
                }
            }
            if touched_group || !touched_invite_targets.is_empty() {
                let mut peers_set: HashSet<TacitusId> = if touched_group {
                    gruppo
                        .membri_verificati
                        .keys()
                        .filter(|id| *id != &mittente)
                        .cloned()
                        .collect()
                } else {
                    HashSet::new()
                };
                peers_set.extend(touched_invite_targets);
                let mut peers: Vec<TacitusId> = peers_set.into_iter().collect();
                peers.sort();
                group_notifications.push((group_id, peers));
            }
        }
        group_notifications.sort_by(|(a, _), (b, _)| a.cmp(b));

        let mut eventi = Vec::new();
        for attiva in self.tutte_sessioni_attive_identita(&mittente) {
            let req = if attiva == *sessione {
                richiesta.clone()
            } else {
                None
            };
            eventi.push(EventoRelay::Consegna {
                sessione: attiva,
                evento: EventoSessione::NicknameIdentitaAggiornato {
                    richiesta: req,
                    nickname: normalized.clone(),
                    updated_at,
                },
            });
        }

        let mut sorted_peers: Vec<TacitusId> = peer_targets.into_iter().collect();
        sorted_peers.sort();
        for peer_id in sorted_peers {
            self.notifica_sessioni_identita(
                &peer_id,
                EventoSessione::NicknameContattoAggiornato {
                    tacitus_id: mittente.clone(),
                    nickname: normalized.clone(),
                    updated_at,
                },
                &mut eventi,
            );
        }

        for (group_id, peers) in group_notifications {
            for peer_id in peers {
                if self.esiste_blocco(&mittente, &peer_id) {
                    continue;
                }
                self.notifica_sessioni_identita(
                    &peer_id,
                    EventoSessione::NicknameMembroGruppoAggiornato {
                        group_id: group_id.clone(),
                        tacitus_id: mittente.clone(),
                        nickname: normalized.clone(),
                        updated_at,
                    },
                    &mut eventi,
                );
            }
        }

        Ok(eventi)
    }
}
