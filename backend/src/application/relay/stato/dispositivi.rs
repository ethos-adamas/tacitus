use std::collections::HashMap;

use tacitus_protocol::{parse_device_id, verify_device_certificate, verify_device_revocation};

use crate::{
    application::relay::{ErroreRelay, EventoRelay, EventoSessione, MotivoChiusura},
    domain::{
        dispositivi::{
            CertificatoDispositivo, DeviceId, MAX_DISPOSITIVI_PER_IDENTITA, PasskeyIdentita,
            RevocaDispositivo, StatoDispositivoOnline, TipoSyncDispositivo,
        },
        identita::TacitusId,
        relay::{CorpoCifrato, RichiestaId},
        sessioni::SessionId,
    },
};

use super::Relay;

#[derive(Clone, Debug)]
pub(super) struct DispositivoCollegatoRuntime {
    pub device_id: DeviceId,
    pub label: String,
    pub device_public_key: Vec<u8>,
    pub epoch: u64,
    pub sessione: Option<SessionId>,
}

impl Relay {
    pub(super) fn tutte_sessioni_attive_identita(&self, identita: &TacitusId) -> Vec<SessionId> {
        let mut sessions = Vec::new();
        if let Ok(primary) = self.sessione_attiva(identita) {
            sessions.push(primary.clone());
        }
        if let Some(devices) = self.dispositivi_per_identita.get(identita) {
            for device in devices.values() {
                if let Some(sessione) = &device.sessione
                    && !sessions.contains(sessione)
                {
                    sessions.push(sessione.clone());
                }
            }
        }
        sessions
    }

    pub(super) fn device_id_della_sessione(&self, sessione: &SessionId) -> DeviceId {
        self.sessione_dispositivo
            .get(sessione)
            .map(|(_, device_id)| device_id.clone())
            .unwrap_or_else(DeviceId::primary)
    }

    pub(super) fn chiave_autorita_dispositivi(
        &self,
        identita: &TacitusId,
        auth_kind: &str,
    ) -> Result<Vec<u8>, ErroreRelay> {
        match auth_kind {
            "webauthn" => self
                .passkey_per_identita
                .get(identita)
                .map(|passkey| passkey.public_key.clone())
                .ok_or(ErroreRelay::AutenticazioneFallita),
            "direct" => self
                .identita
                .get(identita)
                .map(|runtime| runtime.identita.documento_pubblico().to_vec())
                .ok_or(ErroreRelay::AutenticazioneFallita),
            _ => Err(ErroreRelay::RichiestaNonValida),
        }
    }

    pub(super) fn registra_passkey(
        &mut self,
        sessione: &SessionId,
        richiesta: RichiestaId,
        passkey: PasskeyIdentita,
    ) -> Result<Vec<EventoRelay>, ErroreRelay> {
        let identita = self.identita_della_sessione(sessione)?.clone();
        let ora = Self::ora_unix_corrente();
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
    ) -> Result<Vec<EventoRelay>, ErroreRelay> {
        let identita = self.identita_della_sessione(sessione)?.clone();
        if certificato.device_id.is_primary() {
            return Err(ErroreRelay::RichiestaNonValida);
        }
        if let Some(revoca) = self
            .revoche_dispositivi
            .get(&identita)
            .and_then(|map| map.get(&certificato.device_id))
            && revoca.epoch >= certificato.epoch
        {
            return Err(ErroreRelay::RichiestaNonValida);
        }

        let authority_key = self.chiave_autorita_dispositivi(&identita, &certificato.auth_kind)?;
        let did_bytes = parse_device_id(certificato.device_id.as_str())
            .map_err(|_| ErroreRelay::RichiestaNonValida)?;
        verify_device_certificate(
            &identita.to_bytes(),
            &authority_key,
            &did_bytes,
            &certificato.device_public_key,
            &certificato.label,
            certificato.epoch,
            &certificato.auth_kind,
            &certificato.signature,
            certificato.authenticator_data.as_deref(),
            certificato.client_data_json.as_deref(),
        )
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

        let ora = Self::ora_unix_corrente();
        if let Some(archivio) = self.archivio.as_ref()
            && archivio
                .salva_dispositivo_collegato(&identita, &certificato, ora)
                .is_err()
        {
            tracing::warn!(evento = "errore_archivio_salva_dispositivo");
            return Err(ErroreRelay::ServizioNonDisponibile);
        }

        let existing_session = self
            .dispositivi_per_identita
            .get(&identita)
            .and_then(|map| map.get(&certificato.device_id))
            .and_then(|d| d.sessione.clone());

        let online = existing_session.is_some();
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
                    sessione: existing_session,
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
        if revoca.target_device_id.is_primary() {
            return Err(ErroreRelay::RichiestaNonValida);
        }
        let authority_key = self.chiave_autorita_dispositivi(&identita, &revoca.auth_kind)?;
        let did_bytes = parse_device_id(revoca.target_device_id.as_str())
            .map_err(|_| ErroreRelay::RichiestaNonValida)?;
        verify_device_revocation(
            &identita.to_bytes(),
            &authority_key,
            &did_bytes,
            revoca.epoch,
            &revoca.auth_kind,
            &revoca.signature,
            revoca.authenticator_data.as_deref(),
            revoca.client_data_json.as_deref(),
        )
        .map_err(|_| ErroreRelay::AutenticazioneFallita)?;

        let ora = Self::ora_unix_corrente();
        if let Some(archivio) = self.archivio.as_ref()
            && archivio
                .salva_revoca_dispositivo(&identita, &revoca, ora)
                .is_err()
        {
            tracing::warn!(evento = "errore_archivio_salva_revoca_dispositivo");
            return Err(ErroreRelay::ServizioNonDisponibile);
        }

        let mut eventi = Vec::new();
        if let Some(removed) = self
            .dispositivi_per_identita
            .get_mut(&identita)
            .and_then(|map| map.remove(&revoca.target_device_id))
            && let Some(target_session) = removed.sessione
        {
            self.identita_per_sessione.remove(&target_session);
            self.sessione_dispositivo.remove(&target_session);
            eventi.push(EventoRelay::ChiudiSessione {
                sessione: target_session,
                motivo: MotivoChiusura::DispositivoRevocato,
            });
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
        let mut dispositivi = Vec::new();
        if let Some(runtime) = self.identita.get(&identita) {
            dispositivi.push(StatoDispositivoOnline {
                device_id: DeviceId::primary(),
                label: "Dispositivo principale".to_owned(),
                device_public_key: runtime.identita.documento_pubblico().to_vec(),
                epoch: 1,
                online: runtime.sessione.attiva(),
            });
        }
        if let Some(linked) = self.dispositivi_per_identita.get(&identita) {
            for device in linked.values() {
                dispositivi.push(StatoDispositivoOnline {
                    device_id: device.device_id.clone(),
                    label: device.label.clone(),
                    device_public_key: device.device_public_key.clone(),
                    epoch: device.epoch,
                    online: device.sessione.is_some(),
                });
            }
        }
        let passkey = self.passkey_per_identita.get(&identita).cloned();
        let revoche = self
            .revoche_dispositivi
            .get(&identita)
            .map(|map| map.values().cloned().collect())
            .unwrap_or_default();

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
        &self,
        sessione: &SessionId,
        richiesta: RichiestaId,
        destinatario_device_id: Option<DeviceId>,
        tipo: TipoSyncDispositivo,
        corpo: CorpoCifrato,
    ) -> Result<Vec<EventoRelay>, ErroreRelay> {
        let identita = self.identita_della_sessione(sessione)?.clone();
        let mittente_device_id = self.device_id_della_sessione(sessione);

        let mut target_sessions = Vec::new();
        match destinatario_device_id {
            Some(ref target_id) => {
                if *target_id == mittente_device_id {
                    return Err(ErroreRelay::RichiestaNonValida);
                }
                if target_id.is_primary() {
                    if let Ok(primary_session) = self.sessione_attiva(&identita) {
                        target_sessions.push(primary_session.clone());
                    }
                } else if let Some(dev_session) = self
                    .dispositivi_per_identita
                    .get(&identita)
                    .and_then(|map| map.get(target_id))
                    .and_then(|dev| dev.sessione.clone())
                {
                    target_sessions.push(dev_session);
                }
            }
            None => {
                for attiva in self.tutte_sessioni_attive_identita(&identita) {
                    if attiva != *sessione {
                        target_sessions.push(attiva);
                    }
                }
            }
        }

        let mut eventi = Vec::with_capacity(target_sessions.len() + 1);
        for dest in &target_sessions {
            eventi.push(EventoRelay::Consegna {
                sessione: dest.clone(),
                evento: EventoSessione::SyncDispositivoRicevuto {
                    mittente_device_id: mittente_device_id.clone(),
                    tipo,
                    corpo: corpo.clone(),
                },
            });
        }
        eventi.push(EventoRelay::Consegna {
            sessione: sessione.clone(),
            evento: EventoSessione::SyncDispositivoInviato {
                richiesta,
                consegnati: target_sessions.len() as u32,
            },
        });
        Ok(eventi)
    }

    pub(super) fn collega_sessione_dispositivo(
        &mut self,
        identita: &TacitusId,
        device_id: &DeviceId,
        sessione: &SessionId,
    ) -> Vec<EventoRelay> {
        let mut eventi = Vec::new();
        if let Some(device) = self
            .dispositivi_per_identita
            .get_mut(identita)
            .and_then(|map| map.get_mut(device_id))
        {
            if let Some(prev) = device.sessione.replace(sessione.clone())
                && prev != *sessione
            {
                self.identita_per_sessione.remove(&prev);
                self.sessione_dispositivo.remove(&prev);
                eventi.push(EventoRelay::ChiudiSessione {
                    sessione: prev,
                    motivo: MotivoChiusura::SessioneSostituita,
                });
            }
            let label = device.label.clone();
            self.identita_per_sessione
                .insert(sessione.clone(), identita.clone());
            self.sessione_dispositivo
                .insert(sessione.clone(), (identita.clone(), device_id.clone()));
            for attiva in self.tutte_sessioni_attive_identita(identita) {
                if attiva != *sessione {
                    eventi.push(EventoRelay::Consegna {
                        sessione: attiva,
                        evento: EventoSessione::PresenzaDispositivoCambiata {
                            device_id: device_id.clone(),
                            label: label.clone(),
                            online: true,
                        },
                    });
                }
            }
        }
        eventi
    }

    pub(super) fn disconnetti_dispositivo_secondario(
        &mut self,
        sessione: &SessionId,
    ) -> Option<Vec<EventoRelay>> {
        let (identita, device_id) = self.sessione_dispositivo.get(sessione)?.clone();
        if device_id.is_primary() {
            return None;
        }
        self.sessione_dispositivo.remove(sessione);
        self.identita_per_sessione.remove(sessione);
        let mut label = String::new();
        if let Some(device) = self
            .dispositivi_per_identita
            .get_mut(&identita)
            .and_then(|map| map.get_mut(&device_id))
        {
            if device.sessione.as_ref() == Some(sessione) {
                device.sessione = None;
            }
            label = device.label.clone();
        }
        let mut eventi = Vec::new();
        for attiva in self.tutte_sessioni_attive_identita(&identita) {
            eventi.push(EventoRelay::Consegna {
                sessione: attiva,
                evento: EventoSessione::PresenzaDispositivoCambiata {
                    device_id: device_id.clone(),
                    label: label.clone(),
                    online: false,
                },
            });
        }
        Some(eventi)
    }
}
