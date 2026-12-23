use std::{future::Future, sync::Arc, time::Duration};

use tokio::sync::{mpsc, oneshot};

use crate::{
    application::{
        ports::{
            archivio_relay::ArchivioDispositivi,
            coordinatore_relay::{
                CoordinatoreRelay, DestinatarioSessione, ErroreCoordinatore, RegistrazioneSessione,
            },
        },
        relay::{ComandoRelay, ErroreRelay, EventoSessioneAccodabile},
    },
    domain::{
        dispositivi::DeviceId, gruppi::GroupId, identita::TacitusId, relazioni::Blocco,
        sessioni::SessionId,
    },
    infrastructure::{
        osservabilita::{CodiceErrore, EsitoAuth, EsitoCodaOffline, Metriche},
        storage::SqliteStore,
    },
};

const TIMEOUT_DISCONNETTI: Duration = Duration::from_secs(5);

pub struct RegistrazioneDispositivo {
    pub tacitus_id: TacitusId,
    pub device_id: DeviceId,
    pub device_public_key: Vec<u8>,
    pub blocchi: Vec<Blocco>,
    pub features: Vec<String>,
    pub sessione: SessionId,
    pub destinatario: Arc<dyn DestinatarioSessione>,
}

pub(super) enum MessaggioActor {
    Esegui {
        comando: ComandoRelay,
        risposta: oneshot::Sender<Result<(), ErroreCoordinatore>>,
    },
    Registra {
        registrazione: RegistrazioneSessione,
        device_id: Option<DeviceId>,
        label: Option<String>,
        separa_iniziali: bool,
        risposta: oneshot::Sender<Result<Vec<EventoSessioneAccodabile>, ErroreCoordinatore>>,
    },
    RegistraDispositivo {
        registrazione: RegistrazioneDispositivo,
        risposta: oneshot::Sender<Result<Vec<EventoSessioneAccodabile>, ErroreCoordinatore>>,
    },
    Scadenza(ComandoRelay),
    PulisciScadenze {
        ora: i64,
        risposta: oneshot::Sender<usize>,
    },
    ApplicaScadenze {
        ora: i64,
        scaduti_coda: usize,
        inviti_scaduti: Vec<(GroupId, TacitusId)>,
        risposta: Option<oneshot::Sender<usize>>,
    },
    RegistraConsegnaCoda {
        deleted: usize,
    },
    ConfermaPairingKeyBundle {
        tacitus_id: TacitusId,
        device_id: DeviceId,
        key_bundle: String,
        risposta: oneshot::Sender<()>,
    },
    Arresta(oneshot::Sender<()>),
}

#[derive(Clone)]
pub struct RelayHandle {
    pub(super) mailbox: mpsc::Sender<MessaggioActor>,
    pub(super) metriche: Metriche,
    pub(super) store: SqliteStore,
}

impl RelayHandle {
    pub fn operativo(&self) -> bool {
        !self.mailbox.is_closed()
    }

    pub fn store(&self) -> &SqliteStore {
        &self.store
    }

    /// Registers a WebSocket session and returns all initial startup/offline-drain frames for sequential socket transmission.
    pub fn registra_con_drenaggio(
        &self,
        registrazione: RegistrazioneSessione,
    ) -> impl Future<Output = Result<Vec<EventoSessioneAccodabile>, ErroreCoordinatore>> + Send
    {
        self.registra_con_drenaggio_opzionale(registrazione, None, None)
    }

    /// Registers a WebSocket session for an explicit device ID and optional human-readable label.
    pub fn registra_con_drenaggio_dispositivo(
        &self,
        registrazione: RegistrazioneSessione,
        device_id: DeviceId,
        label: Option<String>,
    ) -> impl Future<Output = Result<Vec<EventoSessioneAccodabile>, ErroreCoordinatore>> + Send
    {
        self.registra_con_drenaggio_opzionale(registrazione, Some(device_id), label)
    }

    fn invia_richiesta_actor<T: Send + 'static>(
        &self,
        costruisci: impl FnOnce(oneshot::Sender<Result<T, ErroreCoordinatore>>) -> MessaggioActor,
        registra_capacita_auth: bool,
    ) -> impl Future<Output = Result<T, ErroreCoordinatore>> + Send {
        let (risposta, ricevitore) = oneshot::channel();
        let invio = self.mailbox.try_send(costruisci(risposta));
        let metriche = self.metriche.clone();
        async move {
            if let Err(errore) = invio {
                if registra_capacita_auth {
                    metriche.registra_auth(EsitoAuth::Capacity);
                }
                return Err(match errore {
                    mpsc::error::TrySendError::Full(_) => {
                        metriche.incrementa_mailbox_droppate();
                        metriche.registra_errore(CodiceErrore::ServerBusy);
                        ErroreCoordinatore::ServerOccupato
                    }
                    mpsc::error::TrySendError::Closed(_) => {
                        metriche.registra_errore(CodiceErrore::ServerUnavailable);
                        ErroreCoordinatore::ActorTerminato
                    }
                });
            }
            match ricevitore.await {
                Ok(risultato) => risultato,
                Err(_) => {
                    if registra_capacita_auth {
                        metriche.registra_auth(EsitoAuth::Capacity);
                    }
                    metriche.registra_errore(CodiceErrore::ServerUnavailable);
                    Err(ErroreCoordinatore::ActorTerminato)
                }
            }
        }
    }

    fn registra_con_drenaggio_opzionale(
        &self,
        registrazione: RegistrazioneSessione,
        device_id: Option<DeviceId>,
        label: Option<String>,
    ) -> impl Future<Output = Result<Vec<EventoSessioneAccodabile>, ErroreCoordinatore>> + Send
    {
        self.invia_richiesta_actor(
            |risposta| MessaggioActor::Registra {
                registrazione,
                device_id,
                label,
                separa_iniziali: true,
                risposta,
            },
            true,
        )
    }

    pub fn registra_dispositivo_collegato(
        &self,
        registrazione: RegistrazioneDispositivo,
    ) -> impl Future<Output = Result<Vec<EventoSessioneAccodabile>, ErroreCoordinatore>> + Send
    {
        self.invia_richiesta_actor(
            |risposta| MessaggioActor::RegistraDispositivo {
                registrazione,
                risposta,
            },
            true,
        )
    }

    /// Deletes a batch of delivered `offline_queue` row IDs off the actor thread and updates delivery metrics.
    pub async fn conferma_consegne_coda(&self, ids: Vec<i64>) -> usize {
        if ids.is_empty() {
            return 0;
        }
        let store = self.store.clone();
        let risultato =
            tokio::task::spawn_blocking(move || store.delete_offline_items_batch(&ids)).await;
        let (deleted, depth) = match risultato {
            Ok(Ok(val)) => val,
            Ok(Err(_)) | Err(_) => {
                tracing::warn!(evento = "errore_conferma_consegne_coda");
                return 0;
            }
        };
        if self
            .mailbox
            .send(MessaggioActor::RegistraConsegnaCoda { deleted })
            .await
            .is_err()
        {
            if deleted > 0 {
                self.metriche
                    .registra_coda_offline(EsitoCodaOffline::Delivered, deleted as u64);
            }
            self.metriche.aggiorna_offline_queue_depth(depth);
        }
        deleted
    }

    /// Deletes a delivered one-time `pairing_key_bundle` from both actor RAM and SQLite
    /// only after `auth.ready` has been flushed to the WebSocket.
    pub async fn conferma_consegna_pairing_key_bundle(
        &self,
        tacitus_id: TacitusId,
        device_id: DeviceId,
        key_bundle: String,
    ) {
        let (risposta, ricevitore) = oneshot::channel();
        if self
            .mailbox
            .send(MessaggioActor::ConfermaPairingKeyBundle {
                tacitus_id: tacitus_id.clone(),
                device_id: device_id.clone(),
                key_bundle: key_bundle.clone(),
                risposta,
            })
            .await
            .is_ok()
            && ricevitore.await.is_ok()
        {
            return;
        }
        let store = self.store.clone();
        let _ = tokio::task::spawn_blocking(move || {
            let _ = store.elimina_pairing_key_bundle_se_corrisponde(
                &tacitus_id,
                &device_id,
                &key_bundle,
            );
        })
        .await;
    }

    /// Triggers an immediate TTL expiry sweep at `ora` Unix seconds and returns expired queue count.
    pub fn pulisci_scadenze_a(
        &self,
        ora: i64,
    ) -> impl Future<Output = Result<usize, ErroreCoordinatore>> + Send {
        let mailbox = self.mailbox.clone();
        async move {
            let (risposta, ricevitore) = oneshot::channel();
            mailbox
                .send(MessaggioActor::PulisciScadenze { ora, risposta })
                .await
                .map_err(|_| ErroreCoordinatore::ActorTerminato)?;
            ricevitore
                .await
                .map_err(|_| ErroreCoordinatore::ActorTerminato)
        }
    }

    /// Validates and persists a Web Push subscription off the actor thread without blocking `RelayActor`.
    pub async fn iscrivi_push(
        &self,
        tacitus_id: TacitusId,
        endpoint: String,
        p256dh: String,
        auth: String,
        vapid_abilitato: bool,
    ) -> Result<(), ErroreCoordinatore> {
        if self.mailbox.is_closed() {
            self.metriche
                .registra_errore(CodiceErrore::ServerUnavailable);
            return Err(ErroreCoordinatore::ActorTerminato);
        }
        if crate::infrastructure::push::valida_sottoscrizione_push(&endpoint, &p256dh, &auth)
            .is_err()
        {
            self.metriche.registra_errore(CodiceErrore::InvalidRequest);
            return Err(ErroreCoordinatore::Relay(ErroreRelay::RichiestaNonValida));
        }
        if !vapid_abilitato {
            self.metriche
                .registra_errore(CodiceErrore::ServerUnavailable);
            return Err(ErroreCoordinatore::Relay(
                ErroreRelay::ServizioNonDisponibile,
            ));
        }
        let store = self.store.clone();
        let risultato = tokio::task::spawn_blocking(move || {
            store.upsert_push_subscription(&tacitus_id, &endpoint, &p256dh, &auth)
        })
        .await;
        match risultato {
            Ok(Ok(total)) => {
                self.metriche.aggiorna_web_push_subscriptions(total);
                Ok(())
            }
            Ok(Err(_)) | Err(_) => {
                tracing::warn!(evento = "errore_salvataggio_push_subscription");
                self.metriche
                    .registra_errore(CodiceErrore::ServerUnavailable);
                Err(ErroreCoordinatore::Relay(
                    ErroreRelay::ServizioNonDisponibile,
                ))
            }
        }
    }

    /// Removes a Web Push subscription scoped to `(tacitus_id, endpoint)` off the actor thread.
    pub async fn disiscrivi_push(
        &self,
        tacitus_id: TacitusId,
        endpoint: String,
    ) -> Result<(), ErroreCoordinatore> {
        if self.mailbox.is_closed() {
            self.metriche
                .registra_errore(CodiceErrore::ServerUnavailable);
            return Err(ErroreCoordinatore::ActorTerminato);
        }
        if crate::infrastructure::push::valida_endpoint_push(&endpoint).is_err() {
            self.metriche.registra_errore(CodiceErrore::InvalidRequest);
            return Err(ErroreCoordinatore::Relay(ErroreRelay::RichiestaNonValida));
        }
        let store = self.store.clone();
        let risultato = tokio::task::spawn_blocking(move || {
            store.delete_push_subscription(&tacitus_id, &endpoint)
        })
        .await;
        match risultato {
            Ok(Ok((_, total))) => {
                self.metriche.aggiorna_web_push_subscriptions(total);
                Ok(())
            }
            Ok(Err(_)) | Err(_) => {
                tracing::warn!(evento = "errore_rimozione_push_subscription");
                self.metriche
                    .registra_errore(CodiceErrore::ServerUnavailable);
                Err(ErroreCoordinatore::Relay(
                    ErroreRelay::ServizioNonDisponibile,
                ))
            }
        }
    }

    fn invia_disconnetti_con_timeout(
        &self,
        comando: ComandoRelay,
        timeout_dur: Duration,
    ) -> impl Future<Output = Result<(), ErroreCoordinatore>> + Send {
        let mailbox = self.mailbox.clone();
        let metriche = self.metriche.clone();
        async move {
            let (risposta, ricevitore) = oneshot::channel();
            let messaggio = MessaggioActor::Esegui { comando, risposta };
            match tokio::time::timeout(timeout_dur, mailbox.send(messaggio)).await {
                Ok(Ok(())) => ricevitore
                    .await
                    .unwrap_or(Err(ErroreCoordinatore::ActorTerminato)),
                Ok(Err(_)) => Err(ErroreCoordinatore::ActorTerminato),
                Err(_) => {
                    metriche.incrementa_mailbox_droppate();
                    tracing::warn!(evento = "timeout_disconnessione_mailbox");
                    Err(ErroreCoordinatore::ServerOccupato)
                }
            }
        }
    }

    fn invia(
        &self,
        comando: ComandoRelay,
    ) -> impl Future<Output = Result<(), ErroreCoordinatore>> + Send {
        let is_disconnetti = matches!(comando, ComandoRelay::Disconnetti { .. });
        let pending = if is_disconnetti {
            Err(comando)
        } else {
            let (risposta, ricevitore) = oneshot::channel();
            Ok((
                self.mailbox
                    .try_send(MessaggioActor::Esegui { comando, risposta }),
                ricevitore,
            ))
        };
        let handle = self.clone();
        async move {
            match pending {
                Err(comando) => {
                    handle
                        .invia_disconnetti_con_timeout(comando, TIMEOUT_DISCONNETTI)
                        .await
                }
                Ok((Err(errore), _)) => Err(match errore {
                    mpsc::error::TrySendError::Full(_) => {
                        handle.metriche.incrementa_mailbox_droppate();
                        handle.metriche.registra_errore(CodiceErrore::ServerBusy);
                        ErroreCoordinatore::ServerOccupato
                    }
                    mpsc::error::TrySendError::Closed(_) => {
                        handle
                            .metriche
                            .registra_errore(CodiceErrore::ServerUnavailable);
                        ErroreCoordinatore::ActorTerminato
                    }
                }),
                Ok((Ok(()), ricevitore)) => match ricevitore.await {
                    Ok(risultato) => risultato,
                    Err(_) => {
                        handle
                            .metriche
                            .registra_errore(CodiceErrore::ServerUnavailable);
                        Err(ErroreCoordinatore::ActorTerminato)
                    }
                },
            }
        }
    }
}

impl CoordinatoreRelay for RelayHandle {
    fn esegui(
        &self,
        comando: ComandoRelay,
    ) -> impl Future<Output = Result<(), ErroreCoordinatore>> + Send {
        self.invia(comando)
    }

    fn registra(
        &self,
        registrazione: RegistrazioneSessione,
    ) -> impl Future<Output = Result<(), ErroreCoordinatore>> + Send {
        let richiesta = self.invia_richiesta_actor(
            |risposta| MessaggioActor::Registra {
                registrazione,
                device_id: None,
                label: None,
                separa_iniziali: false,
                risposta,
            },
            true,
        );
        async move { richiesta.await.map(|_| ()) }
    }

    fn arresta(&self) -> impl Future<Output = Result<(), ErroreCoordinatore>> + Send {
        let mailbox = self.mailbox.clone();
        async move {
            let (risposta, ricevitore) = oneshot::channel();
            mailbox
                .send(MessaggioActor::Arresta(risposta))
                .await
                .map_err(|_| ErroreCoordinatore::ActorTerminato)?;
            ricevitore
                .await
                .map_err(|_| ErroreCoordinatore::ActorTerminato)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::relay::RichiestaId;

    #[tokio::test]
    async fn disconnetti_attende_mailbox_piena_senza_droppare_e_altri_comandi_restituiscono_busy() {
        // Given: a RelayHandle whose capacity-1 mailbox is saturated by an unconsumed message
        let (tx, mut rx) = mpsc::channel(1);
        let handle = RelayHandle {
            mailbox: tx,
            metriche: Metriche::new(),
            store: SqliteStore::open(None).unwrap(),
        };
        let sessione = SessionId::new("sess-full").unwrap();
        let (blocker_tx, _blocker_rx) = oneshot::channel();
        handle
            .mailbox
            .try_send(MessaggioActor::Arresta(blocker_tx))
            .unwrap();

        // When 1: a regular command arrives while the mailbox is full
        let regular_err = handle
            .esegui(ComandoRelay::CreaIntento {
                sessione: sessione.clone(),
                richiesta: RichiestaId::new("req-busy").unwrap(),
                destinatario: TacitusId::from_bytes([9_u8; 16]),
            })
            .await;

        // Then 1: regular commands fail fast with ServerOccupato
        assert_eq!(regular_err, Err(ErroreCoordinatore::ServerOccupato));

        // When 2: Disconnetti is sent while mailbox is full, and the actor drains the slot shortly after
        let handle_for_disc = handle.clone();
        let sess_for_disc = sessione.clone();
        let disc_task = tokio::spawn(async move {
            handle_for_disc
                .esegui(ComandoRelay::Disconnetti {
                    sessione: sess_for_disc,
                })
                .await
        });

        tokio::task::yield_now().await;
        // Drain the blocker so Disconnetti enters the mailbox instead of being dropped
        let first = rx.recv().await.unwrap();
        assert!(matches!(first, MessaggioActor::Arresta(_)));

        let second = rx.recv().await.unwrap();
        match second {
            MessaggioActor::Esegui {
                comando: ComandoRelay::Disconnetti { sessione: s },
                risposta,
            } => {
                assert_eq!(s, sessione);
                let _ = risposta.send(Ok(()));
            }
            _ => panic!("atteso ComandoRelay::Disconnetti consegnato dopo lo svuotamento"),
        }

        // Then 2: Disconnetti completes cleanly with Ok(())
        assert_eq!(disc_task.await.unwrap(), Ok(()));
    }

    #[tokio::test]
    async fn disconnetti_scade_con_timeout_limitato_se_mailbox_resta_bloccata() {
        // Given: a permanently saturated mailbox with no consumer draining it
        let (tx, _rx) = mpsc::channel(1);
        let handle = RelayHandle {
            mailbox: tx,
            metriche: Metriche::new(),
            store: SqliteStore::open(None).unwrap(),
        };
        let (blocker_tx, _blocker_rx) = oneshot::channel();
        handle
            .mailbox
            .try_send(MessaggioActor::Arresta(blocker_tx))
            .unwrap();

        // When: executing Disconnetti with a bounded timeout on a stuck mailbox
        let result = handle
            .invia_disconnetti_con_timeout(
                ComandoRelay::Disconnetti {
                    sessione: SessionId::new("sess-timeout").unwrap(),
                },
                Duration::from_millis(25),
            )
            .await;

        // Then: Disconnetti fails cleanly after the bounded timeout instead of hanging indefinitely
        assert_eq!(result, Err(ErroreCoordinatore::ServerOccupato));
    }

    #[tokio::test]
    async fn conferma_pairing_key_bundle_esegue_fallback_sqlite_se_actor_termina_prima_di_rispondere()
     {
        // Given: a persisted pairing_key_bundle and an actor mailbox that accepts the message then drops before replying
        let store = SqliteStore::open(None).unwrap();
        let tid = TacitusId::from_bytes([0x5A; 16]);
        let dev = DeviceId::parse(&tacitus_protocol::generate_device_id().unwrap()).unwrap();
        let now = SqliteStore::now_unix_secs();
        store
            .salva_pairing_key_bundle(&tid, &dev, "bundle-shutdown-race", now + 600)
            .unwrap();
        assert_eq!(
            store
                .leggi_pairing_key_bundle(&tid, &dev, now)
                .unwrap()
                .as_deref(),
            Some("bundle-shutdown-race")
        );

        let (tx, mut rx) = mpsc::channel(4);
        let handle = RelayHandle {
            mailbox: tx,
            metriche: Metriche::new(),
            store: store.clone(),
        };
        let dropper = tokio::spawn(async move {
            let msg = rx.recv().await.expect("received confirmation command");
            // Simulate actor shutdown before processing ConfermaPairingKeyBundle: drop oneshot Sender
            assert!(matches!(
                msg,
                MessaggioActor::ConfermaPairingKeyBundle { .. }
            ));
            drop(msg);
        });

        // When: conferma_consegna_pairing_key_bundle sees send=Ok but oneshot recv=Err
        handle
            .conferma_consegna_pairing_key_bundle(
                tid.clone(),
                dev.clone(),
                "bundle-shutdown-race".to_owned(),
            )
            .await;
        dropper.await.unwrap();

        // Then: fallback deletes the matching bundle from SQLite directly
        assert_eq!(
            store.leggi_pairing_key_bundle(&tid, &dev, now).unwrap(),
            None
        );
    }
}
