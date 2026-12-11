use std::time::Duration;

use crate::{
    application::relay::{ErroreRelay, EventoRelay, EventoSessione},
    domain::{
        dispositivi::{DEFAULT_DEVICE_LABEL, DeviceId},
        identita::TacitusId,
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
            self.blocchi.retain(|blocco| blocco.da != *identita);
        }
        self.identita.remove(identita);
        self.pulisci_stanze_gruppo_dopo_scadenza();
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
            for sessione in self.tutte_sessioni_attive_identita(altra) {
                eventi.push(EventoRelay::Consegna {
                    sessione,
                    evento: EventoSessione::PresenzaCambiata {
                        tacitus_id: identita.clone(),
                        presenza,
                        devices: devices.clone(),
                    },
                });
            }
        }
        eventi
    }
}
