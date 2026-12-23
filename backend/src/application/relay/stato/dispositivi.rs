use std::collections::{BTreeMap, HashMap, HashSet};

use tacitus_protocol::{
    DeviceAuthProof, DeviceCertificateCheck, DeviceRevocationCheck, parse_device_id,
    verify_device_certificate, verify_device_revocation,
};

use crate::{
    application::{
        ports::archivio_relay::EsitoAccodamentoOffline,
        relay::{ErroreRelay, EventoRelay, EventoSessione, MotivoChiusura},
    },
    domain::{
        dispositivi::{
            CertificatoDispositivo, DeviceId, FirmaAutorizzazione, MAX_DISPOSITIVI_PER_IDENTITA,
            MAX_PAIRING_KEY_BUNDLE_BYTES, PAIRING_KEY_BUNDLE_TTL_SECS, PasskeyIdentita,
            RevocaDispositivo, StatoDispositivoOnline, TipoSyncDispositivo,
        },
        identita::TacitusId,
        relay::{CorpoCifrato, RichiestaId},
        sessioni::{Presenza, SessionId},
    },
};

use super::{EsitoCodaRelay, KeyBundlePendente, Relay};

#[derive(Clone, Debug)]
pub(super) struct DispositivoCollegatoRuntime {
    pub device_id: DeviceId,
    pub label: String,
    pub device_public_key: Vec<u8>,
    pub epoch: u64,
}

impl Relay {
    pub(super) fn tutte_sessioni_attive_identita(&self, identita: &TacitusId) -> Vec<SessionId> {
        self.identita
            .get(identita)
            .map(super::IdentitaRegistrata::tutte_sessioni)
            .unwrap_or_default()
    }

    pub(super) fn device_id_della_sessione(&self, sessione: &SessionId) -> DeviceId {
        self.sessione_dispositivo
            .get(sessione)
            .map(|(_, device_id)| device_id.clone())
            .unwrap_or_else(DeviceId::legacy)
    }

    pub(super) fn dispositivo_revocato(&self, identita: &TacitusId, device_id: &DeviceId) -> bool {
        let Some(revoca) = self
            .revoche_dispositivi
            .get(identita)
            .and_then(|map| map.get(device_id))
        else {
            return false;
        };
        let reauthorized = self
            .dispositivi_per_identita
            .get(identita)
            .and_then(|map| map.get(device_id))
            .is_some_and(|dev| dev.epoch > revoca.epoch);
        !reauthorized
    }

    pub(super) fn autorita_dispositivi(
        &self,
        identita: &TacitusId,
        autorizzazione: &FirmaAutorizzazione,
    ) -> Result<(&[u8], Option<&str>), ErroreRelay> {
        match autorizzazione {
            FirmaAutorizzazione::WebAuthn { .. } => self
                .passkey_per_identita
                .get(identita)
                .map(|passkey| (passkey.public_key(), Some(passkey.rp_id())))
                .ok_or(ErroreRelay::AutenticazioneFallita),
            FirmaAutorizzazione::Diretta { .. } => self
                .identita
                .get(identita)
                .map(|runtime| (runtime.identita.documento_pubblico(), None))
                .ok_or(ErroreRelay::AutenticazioneFallita),
        }
    }

    pub(super) fn registra_passkey(
        &mut self,
        sessione: &SessionId,
        richiesta: RichiestaId,
        passkey: PasskeyIdentita,
    ) -> Result<Vec<EventoRelay>, ErroreRelay> {
        let identita = self.identita_della_sessione(sessione)?.clone();
        let ora = self.ora_unix_corrente();
        if let Some(archivio) = self.archivio.as_ref()
            && archivio.salva_passkey(&identita, &passkey, ora).is_err()
        {
            tracing::warn!(evento = "errore_archivio_salva_passkey");
            return Err(ErroreRelay::ServizioNonDisponibile);
        }
        self.passkey_per_identita
            .insert(identita.clone(), passkey.clone());

        let mut eventi = Vec::new();
        for attiva in self.tutte_sessioni_attive_identita(&identita) {
            let req = if attiva == *sessione {
                Some(richiesta.clone())
            } else {
                None
            };
            eventi.push(EventoRelay::Consegna {
                sessione: attiva,
                evento: EventoSessione::PasskeyRegistrata {
                    richiesta: req,
                    passkey: passkey.clone(),
                },
            });
        }
        Ok(eventi)
    }

    pub(super) fn autorizza_dispositivo(
        &mut self,
        sessione: &SessionId,
        richiesta: RichiestaId,
        certificato: CertificatoDispositivo,
        key_bundle: Option<String>,
    ) -> Result<Vec<EventoRelay>, ErroreRelay> {
        let identita = self.identita_della_sessione(sessione)?.clone();
        if let Some(ref kb) = key_bundle {
            if kb.is_empty() {
                return Err(ErroreRelay::RichiestaNonValida);
            }
            if kb.len() > MAX_PAIRING_KEY_BUNDLE_BYTES {
                return Err(ErroreRelay::PayloadTroppoGrande);
            }
        }
        if let Some(revoca) = self
            .revoche_dispositivi
            .get(&identita)
            .and_then(|map| map.get(&certificato.device_id))
            && revoca.epoch >= certificato.epoch
        {
            return Err(ErroreRelay::RichiestaNonValida);
        }
        if let Some(existing) = self
            .dispositivi_per_identita
            .get(&identita)
            .and_then(|map| map.get(&certificato.device_id))
            && existing.epoch > certificato.epoch
        {
            return Err(ErroreRelay::RichiestaNonValida);
        }

        let (authority_key, expected_rp_id) =
            self.autorita_dispositivi(&identita, &certificato.autorizzazione)?;
        let did_bytes = parse_device_id(certificato.device_id.as_str())
            .map_err(|_| ErroreRelay::RichiestaNonValida)?;
        let proof = DeviceAuthProof::from_parts(
            certificato.autorizzazione.auth_kind(),
            certificato.autorizzazione.firma(),
            certificato.autorizzazione.authenticator_data(),
            certificato.autorizzazione.client_data_json(),
            expected_rp_id,
        )
        .map_err(|_| ErroreRelay::AutenticazioneFallita)?;
        verify_device_certificate(&DeviceCertificateCheck {
            tacitus_id: &identita.to_bytes(),
            authority_public_key: authority_key,
            device_id: &did_bytes,
            device_public_key: &certificato.device_public_key,
            label: &certificato.label,
            epoch: certificato.epoch,
            proof,
        })
        .map_err(|_| ErroreRelay::AutenticazioneFallita)?;

        let current_count = self
            .dispositivi_per_identita
            .get(&identita)
            .map_or(0, HashMap::len);
        let already_exists = self
            .dispositivi_per_identita
            .get(&identita)
            .is_some_and(|map| map.contains_key(&certificato.device_id));
        if !already_exists && current_count >= MAX_DISPOSITIVI_PER_IDENTITA {
            return Err(ErroreRelay::CapacitaEsaurita);
        }

        let ora = self.ora_unix_corrente();
        let expires_at = ora.saturating_add(PAIRING_KEY_BUNDLE_TTL_SECS);
        if let Some(archivio) = self.archivio.as_ref()
            && archivio
                .salva_dispositivo_con_pairing_bundle(
                    &identita,
                    &certificato,
                    key_bundle.as_deref().map(|kb| (kb, expires_at)),
                    ora,
                )
                .is_err()
        {
            tracing::warn!(evento = "errore_archivio_salva_dispositivo");
            return Err(ErroreRelay::ServizioNonDisponibile);
        }

        if let Some(kb) = key_bundle {
            self.pairing_key_bundles.insert(
                (identita.clone(), certificato.device_id.clone()),
                KeyBundlePendente {
                    key_bundle: kb,
                    expires_at,
                },
            );
        }

        let online = self
            .identita
            .get(&identita)
            .is_some_and(|r| r.connessioni.contains_key(&certificato.device_id));
        let state = StatoDispositivoOnline {
            device_id: certificato.device_id.clone(),
            label: certificato.label.clone(),
            device_public_key: certificato.device_public_key.clone(),
            epoch: certificato.epoch,
            online,
        };
        self.dispositivi_per_identita
            .entry(identita.clone())
            .or_default()
            .insert(
                certificato.device_id.clone(),
                DispositivoCollegatoRuntime {
                    device_id: certificato.device_id,
                    label: certificato.label,
                    device_public_key: certificato.device_public_key,
                    epoch: certificato.epoch,
                },
            );

        let mut eventi = Vec::new();
        for attiva in self.tutte_sessioni_attive_identita(&identita) {
            let req = if attiva == *sessione {
                Some(richiesta.clone())
            } else {
                None
            };
            eventi.push(EventoRelay::Consegna {
                sessione: attiva,
                evento: EventoSessione::DispositivoAutorizzato {
                    richiesta: req,
                    dispositivo: state.clone(),
                },
            });
        }
        Ok(eventi)
    }

    pub(super) fn revoca_dispositivo(
        &mut self,
        sessione: &SessionId,
        richiesta: RichiestaId,
        revoca: RevocaDispositivo,
    ) -> Result<Vec<EventoRelay>, ErroreRelay> {
        let identita = self.identita_della_sessione(sessione)?.clone();
        let mittente_device_id = self.device_id_della_sessione(sessione);
        if revoca.target_device_id == mittente_device_id {
            return Err(ErroreRelay::RichiestaNonValida);
        }
        if let Some(existing_revoca) = self
            .revoche_dispositivi
            .get(&identita)
            .and_then(|map| map.get(&revoca.target_device_id))
            && existing_revoca.epoch >= revoca.epoch
        {
            return Err(ErroreRelay::RichiestaNonValida);
        }
        if let Some(active_device) = self
            .dispositivi_per_identita
            .get(&identita)
            .and_then(|map| map.get(&revoca.target_device_id))
            && active_device.epoch > revoca.epoch
        {
            return Err(ErroreRelay::RichiestaNonValida);
        }
        let (authority_key, expected_rp_id) =
            self.autorita_dispositivi(&identita, &revoca.autorizzazione)?;
        let did_bytes = parse_device_id(revoca.target_device_id.as_str())
            .map_err(|_| ErroreRelay::RichiestaNonValida)?;
        let proof = DeviceAuthProof::from_parts(
            revoca.autorizzazione.auth_kind(),
            revoca.autorizzazione.firma(),
            revoca.autorizzazione.authenticator_data(),
            revoca.autorizzazione.client_data_json(),
            expected_rp_id,
        )
        .map_err(|_| ErroreRelay::AutenticazioneFallita)?;
        verify_device_revocation(&DeviceRevocationCheck {
            tacitus_id: &identita.to_bytes(),
            authority_public_key: authority_key,
            target_device_id: &did_bytes,
            epoch: revoca.epoch,
            proof,
        })
        .map_err(|_| ErroreRelay::AutenticazioneFallita)?;

        let ora = self.ora_unix_corrente();
        if let Some(archivio) = self.archivio.as_ref()
            && archivio
                .salva_revoca_dispositivo(&identita, &revoca, ora)
                .is_err()
        {
            tracing::warn!(evento = "errore_archivio_salva_revoca_dispositivo");
            return Err(ErroreRelay::ServizioNonDisponibile);
        }

        self.pairing_key_bundles
            .remove(&(identita.clone(), revoca.target_device_id.clone()));
        let removed_device = self
            .dispositivi_per_identita
            .get_mut(&identita)
            .and_then(|map| map.remove(&revoca.target_device_id));

        let mut eventi = Vec::new();
        let removed_runtime = self
            .identita
            .get_mut(&identita)
            .and_then(|runtime| runtime.connessioni.remove(&revoca.target_device_id));

        if let Some(removed_conn) = removed_runtime {
            let target_session = removed_conn.sessione;
            self.identita_per_sessione.remove(&target_session);
            self.sessione_dispositivo.remove(&target_session);
            eventi.extend(self.disconnetti_sessione_da_gruppi(
                &identita,
                &revoca.target_device_id,
                &target_session,
            ));
            let remaining_devices = self.dispositivi_online_identita(&identita);
            let became_offline = remaining_devices.is_empty();
            eventi.extend(self.disconnetti_sessione_da_chiamate_dirette(
                &identita,
                &revoca.target_device_id,
                &target_session,
                became_offline,
            ));
            eventi.push(EventoRelay::ChiudiSessione {
                sessione: target_session,
                motivo: MotivoChiusura::DispositivoRevocato,
            });
            let label = removed_device
                .as_ref()
                .map(|d| d.label.clone())
                .unwrap_or(removed_conn.label);
            for attiva in self.tutte_sessioni_attive_identita(&identita) {
                eventi.push(EventoRelay::Consegna {
                    sessione: attiva,
                    evento: EventoSessione::PresenzaDispositivoCambiata {
                        device_id: revoca.target_device_id.clone(),
                        label: label.clone(),
                        online: false,
                    },
                });
            }
            let presenza = if became_offline {
                Presenza::Offline
            } else {
                Presenza::Online
            };
            eventi.extend(self.notifica_presenza(&identita, presenza, remaining_devices));
        }

        self.revoche_dispositivi
            .entry(identita.clone())
            .or_default()
            .insert(revoca.target_device_id.clone(), revoca.clone());

        for attiva in self.tutte_sessioni_attive_identita(&identita) {
            let req = if attiva == *sessione {
                Some(richiesta.clone())
            } else {
                None
            };
            eventi.push(EventoRelay::Consegna {
                sessione: attiva,
                evento: EventoSessione::DispositivoRevocato {
                    richiesta: req,
                    revoca: revoca.clone(),
                },
            });
        }
        Ok(eventi)
    }

    pub(super) fn elenca_dispositivi(
        &self,
        sessione: &SessionId,
        richiesta: RichiestaId,
    ) -> Result<Vec<EventoRelay>, ErroreRelay> {
        let identita = self.identita_della_sessione(sessione)?.clone();
        let runtime = self.identita.get(&identita);
        let identity_pk = runtime
            .map(|r| r.identita.documento_pubblico().to_vec())
            .unwrap_or_default();

        let mut by_id: BTreeMap<DeviceId, StatoDispositivoOnline> = BTreeMap::new();
        if let Some(linked) = self.dispositivi_per_identita.get(&identita) {
            for device in linked.values() {
                let online = runtime.is_some_and(|r| r.connessioni.contains_key(&device.device_id));
                by_id.insert(
                    device.device_id.clone(),
                    StatoDispositivoOnline {
                        device_id: device.device_id.clone(),
                        label: device.label.clone(),
                        device_public_key: device.device_public_key.clone(),
                        epoch: device.epoch,
                        online,
                    },
                );
            }
        }
        if let Some(runtime) = runtime {
            for conn in runtime.connessioni.values() {
                by_id
                    .entry(conn.device_id.clone())
                    .and_modify(|entry| {
                        entry.online = true;
                        entry.label = conn.label.clone();
                    })
                    .or_insert_with(|| StatoDispositivoOnline {
                        device_id: conn.device_id.clone(),
                        label: conn.label.clone(),
                        device_public_key: identity_pk.clone(),
                        epoch: 1,
                        online: true,
                    });
            }
        }
        let dispositivi: Vec<StatoDispositivoOnline> = by_id.into_values().collect();
        let passkey = self.passkey_per_identita.get(&identita).cloned();
        let mut revoche: Vec<RevocaDispositivo> = self
            .revoche_dispositivi
            .get(&identita)
            .map(|map| map.values().cloned().collect())
            .unwrap_or_default();
        revoche.sort_by(|a, b| a.target_device_id.cmp(&b.target_device_id));

        Ok(vec![EventoRelay::Consegna {
            sessione: sessione.clone(),
            evento: EventoSessione::StatoDispositivi {
                richiesta,
                dispositivi,
                passkey,
                revoche,
            },
        }])
    }

    pub(super) fn instrada_sync_dispositivo(
        &mut self,
        sessione: &SessionId,
        richiesta: RichiestaId,
        destinatario_device_id: Option<DeviceId>,
        tipo: TipoSyncDispositivo,
        corpo: CorpoCifrato,
        esito_coda: &mut EsitoCodaRelay,
    ) -> Result<Vec<EventoRelay>, ErroreRelay> {
        let identita = self.identita_della_sessione(sessione)?.clone();
        let mittente_device_id = self.device_id_della_sessione(sessione);

        let mut target_sessions = Vec::new();
        let mut offline_targets: Vec<DeviceId> = Vec::new();
        match destinatario_device_id {
            Some(ref target_id) => {
                if *target_id == mittente_device_id {
                    return Err(ErroreRelay::RichiestaNonValida);
                }
                if let Ok(dev_session) = self.sessione_dispositivo_attiva(&identita, target_id) {
                    target_sessions.push(dev_session.clone());
                } else if tipo == TipoSyncDispositivo::Delta
                    && !self.dispositivo_revocato(&identita, target_id)
                    && self
                        .dispositivi_per_identita
                        .get(&identita)
                        .is_some_and(|map| map.contains_key(target_id))
                {
                    offline_targets.push(target_id.clone());
                }
            }
            None => {
                let mut online_device_ids = HashSet::new();
                if let Some(runtime) = self.identita.get(&identita) {
                    for conn in runtime.connessioni.values() {
                        if conn.sessione != *sessione {
                            online_device_ids.insert(conn.device_id.clone());
                            target_sessions.push(conn.sessione.clone());
                        }
                    }
                }
                if tipo == TipoSyncDispositivo::Delta
                    && let Some(linked) = self.dispositivi_per_identita.get(&identita)
                {
                    for dev_id in linked.keys() {
                        if *dev_id != mittente_device_id
                            && !online_device_ids.contains(dev_id)
                            && !self.dispositivo_revocato(&identita, dev_id)
                        {
                            offline_targets.push(dev_id.clone());
                        }
                    }
                    offline_targets.sort();
                }
            }
        }

        let evento_ricevuto = EventoSessione::SyncDispositivoRicevuto {
            mittente_device_id,
            tipo,
            corpo,
        };

        let mut accodati = 0_u32;
        let mut rifiutati_pieni = 0_u32;
        if !offline_targets.is_empty()
            && let Some(archivio) = self.archivio.as_ref()
        {
            let ora = self.ora_unix_corrente();
            let destinatari_offline: Vec<(TacitusId, Option<DeviceId>)> = offline_targets
                .into_iter()
                .map(|dev_id| (identita.clone(), Some(dev_id)))
                .collect();
            match archivio.accoda_eventi_offline_batch(&destinatari_offline, &evento_ricevuto, ora)
            {
                Ok(esiti) => {
                    for esito in esiti {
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
                    tracing::warn!(evento = "errore_archivio_accoda_sync_offline");
                    if target_sessions.is_empty() {
                        return Err(ErroreRelay::ServizioNonDisponibile);
                    }
                }
            }
        }

        if target_sessions.is_empty() && accodati == 0 && rifiutati_pieni > 0 {
            return Err(ErroreRelay::CodaOfflinePiena);
        }

        let mut eventi = Vec::with_capacity(target_sessions.len() + 1);
        for dest in &target_sessions {
            eventi.push(EventoRelay::Consegna {
                sessione: dest.clone(),
                evento: evento_ricevuto.clone(),
            });
        }
        eventi.push(EventoRelay::Consegna {
            sessione: sessione.clone(),
            evento: EventoSessione::SyncDispositivoInviato {
                richiesta,
                consegnati: target_sessions.len() as u32 + accodati,
            },
        });
        Ok(eventi)
    }

    pub(super) fn leggi_pairing_key_bundle(
        &self,
        identita: &TacitusId,
        device_id: &DeviceId,
        ora: i64,
    ) -> Option<String> {
        let mem_bundle = self
            .pairing_key_bundles
            .get(&(identita.clone(), device_id.clone()))
            .filter(|entry| entry.expires_at > ora)
            .map(|entry| entry.key_bundle.clone());
        if mem_bundle.is_some() {
            return mem_bundle;
        }
        if let Some(archivio) = self.archivio.as_ref() {
            match archivio.leggi_pairing_key_bundle(identita, device_id, ora) {
                Ok(db_bundle) => return db_bundle,
                Err(_) => tracing::warn!(evento = "errore_archivio_leggi_key_bundle"),
            }
        }
        None
    }

    pub fn conferma_consegna_pairing_key_bundle(
        &mut self,
        identita: &TacitusId,
        device_id: &DeviceId,
        key_bundle: &str,
    ) {
        let key = (identita.clone(), device_id.clone());
        if self
            .pairing_key_bundles
            .get(&key)
            .is_some_and(|entry| entry.key_bundle == key_bundle)
        {
            self.pairing_key_bundles.remove(&key);
        }
        if let Some(archivio) = self.archivio.as_ref()
            && archivio
                .elimina_pairing_key_bundle_se_corrisponde(identita, device_id, key_bundle)
                .is_err()
        {
            tracing::warn!(evento = "errore_archivio_conferma_key_bundle");
        }
    }
}
