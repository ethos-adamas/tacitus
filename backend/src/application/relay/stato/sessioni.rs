use std::time::Duration;

use crate::{
    application::relay::{ErroreRelay, EventoRelay, EventoSessione},
    domain::{
        dispositivi::DeviceId,
        identita::TacitusId,
        sessioni::{Presenza, SessionId, StatoSessione, has_offline_delivery},
    },
};

use super::{EsitoCodaRelay, Relay};

const TOLLERANZA_DISCONNESSIONE: Duration = Duration::from_secs(30);

impl Relay {
    pub(super) fn disconnetti(
        &mut self,
        sessione: &SessionId,
    ) -> Result<Vec<EventoRelay>, ErroreRelay> {
        if let Some(eventi) = self.disconnetti_dispositivo_secondario(sessione) {
            return Ok(eventi);
        }
        let identita = self.identita_della_sessione(sessione)?.clone();
        self.identita_per_sessione.remove(sessione);
        self.rimuovi_intenti_uscenti(&identita);
        let runtime = self
            .identita
            .get_mut(&identita)
            .ok_or(ErroreRelay::AutenticazioneFallita)?;
        runtime.sessione = StatoSessione::InAttesaDiRiconnessione(sessione.clone());

        let mut eventi = self.notifica_presenza(&identita, Presenza::Offline);
        eventi.extend(self.disconnetti_da_gruppi(&identita));
        for attiva in self.tutte_sessioni_attive_identita(&identita) {
            if attiva != *sessione {
                eventi.push(EventoRelay::Consegna {
                    sessione: attiva,
                    evento: EventoSessione::PresenzaDispositivoCambiata {
                        device_id: DeviceId::primary(),
                        label: "Dispositivo principale".to_owned(),
                        online: false,
                    },
                });
            }
        }
        eventi.push(EventoRelay::PianificaScadenza {
            identita,
            sessione: sessione.clone(),
            dopo: TOLLERANZA_DISCONNESSIONE,
        });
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
        let scadenza_corrente = matches!(
            &runtime.sessione,
            StatoSessione::InAttesaDiRiconnessione(corrente) if corrente == sessione
        );
        if !scadenza_corrente {
            return Vec::new();
        }
        let ha_offline = has_offline_delivery(&runtime.features);
        let relazioni: Vec<_> = self
            .relazioni
            .iter()
            .filter(|relazione| relazione.contiene(identita))
            .cloned()
            .collect();
        let mut eventi = Vec::new();
        for relazione in relazioni {
            if self.relazioni_offline_capable.contains(&relazione) {
                continue;
            }
            let Some(altra) = relazione.altra(identita).cloned() else {
                continue;
            };
            self.relazioni.remove(&relazione);
            if let Some(archivio) = self.archivio.as_ref()
                && archivio.rimuovi_relazione(identita, &altra).is_err()
            {
                tracing::warn!(evento = "errore_archivio_rimuovi_relazione_scadenza");
            }
            if let Ok(sessione_altra) = self.sessione_attiva(&altra).cloned() {
                let _ = self.conserva_intento(altra.clone(), identita.clone());
                eventi.push(EventoRelay::Consegna {
                    sessione: sessione_altra,
                    evento: EventoSessione::RelazioneTerminata {
                        tacitus_id: identita.clone(),
                    },
                });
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

    fn notifica_presenza(&self, identita: &TacitusId, presenza: Presenza) -> Vec<EventoRelay> {
        self.relazioni
            .iter()
            .filter_map(|relazione| relazione.altra(identita))
            .filter_map(|altra| self.sessione_attiva(altra).ok())
            .map(|sessione| EventoRelay::Consegna {
                sessione: sessione.clone(),
                evento: EventoSessione::PresenzaCambiata {
                    tacitus_id: identita.clone(),
                    presenza,
                },
            })
            .collect()
    }
}
