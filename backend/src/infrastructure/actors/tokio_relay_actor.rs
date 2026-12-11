use std::{
    collections::{HashMap, VecDeque},
    future::Future,
    sync::Arc,
    time::Duration,
};

use tokio::{
    sync::{mpsc, oneshot},
    task::JoinHandle,
    time::{MissedTickBehavior, interval, sleep},
};

use crate::{
    application::{
        ports::coordinatore_relay::{
            ConsegnaFallita, CoordinatoreRelay, DestinatarioSessione, ErroreCoordinatore,
            RegistrazioneSessione,
        },
        relay::{
            ComandoRelay, ErroreRelay, EsitoCodaRelay, EventoRelay, EventoSessione,
            EventoSessioneAccodabile, MotivoChiusura, Relay,
        },
    },
    domain::{
        dispositivi::DeviceId,
        gruppi::{GroupId, TipoPayloadPairwiseGruppo},
        identita::TacitusId,
        relay::TipoPayload,
        relazioni::Blocco,
        sessioni::SessionId,
    },
    infrastructure::{
        osservabilita::{CodiceErrore, EsitoAuth, EsitoCodaOffline, Metriche, TipoFrameInstradato},
        storage::SqliteStore,
    },
};

const INTERVALLO_PULIZIA_SCADENZE: Duration = Duration::from_secs(15 * 60);

enum MessaggioActor {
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
        tacitus_id: TacitusId,
        device_id: DeviceId,
        device_public_key: Vec<u8>,
        blocchi: Vec<Blocco>,
        features: Vec<String>,
        sessione: SessionId,
        destinatario: Arc<dyn DestinatarioSessione>,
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
    Arresta(oneshot::Sender<()>),
}

#[derive(Clone)]
pub struct RelayHandle {
    mailbox: mpsc::Sender<MessaggioActor>,
    metriche: Metriche,
    store: SqliteStore,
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

    fn registra_con_drenaggio_opzionale(
        &self,
        registrazione: RegistrazioneSessione,
        device_id: Option<DeviceId>,
        label: Option<String>,
    ) -> impl Future<Output = Result<Vec<EventoSessioneAccodabile>, ErroreCoordinatore>> + Send
    {
        let mailbox = self.mailbox.clone();
        let metriche = self.metriche.clone();
        async move {
            let (risposta, ricevitore) = oneshot::channel();
            if let Err(errore) = mailbox.try_send(MessaggioActor::Registra {
                registrazione,
                device_id,
                label,
                separa_iniziali: true,
                risposta,
            }) {
                metriche.registra_auth(EsitoAuth::Capacity);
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
                    metriche.registra_auth(EsitoAuth::Capacity);
                    metriche.registra_errore(CodiceErrore::ServerUnavailable);
                    Err(ErroreCoordinatore::ActorTerminato)
                }
            }
        }
    }

    #[allow(clippy::too_many_arguments)]
    pub fn registra_dispositivo_collegato(
        &self,
        tacitus_id: TacitusId,
        device_id: DeviceId,
        device_public_key: Vec<u8>,
        blocchi: Vec<Blocco>,
        features: Vec<String>,
        sessione: SessionId,
        destinatario: Arc<dyn DestinatarioSessione>,
    ) -> impl Future<Output = Result<Vec<EventoSessioneAccodabile>, ErroreCoordinatore>> + Send
    {
        let mailbox = self.mailbox.clone();
        let metriche = self.metriche.clone();
        async move {
            let (risposta, ricevitore) = oneshot::channel();
            if let Err(errore) = mailbox.try_send(MessaggioActor::RegistraDispositivo {
                tacitus_id,
                device_id,
                device_public_key,
                blocchi,
                features,
                sessione,
                destinatario,
                risposta,
            }) {
                metriche.registra_auth(EsitoAuth::Capacity);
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
                    metriche.registra_auth(EsitoAuth::Capacity);
                    metriche.registra_errore(CodiceErrore::ServerUnavailable);
                    Err(ErroreCoordinatore::ActorTerminato)
                }
            }
        }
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

    fn invia(
        &self,
        comando: ComandoRelay,
    ) -> impl Future<Output = Result<(), ErroreCoordinatore>> + Send {
        let ignora_errori = matches!(comando, ComandoRelay::Disconnetti { .. });
        let (risposta, ricevitore) = oneshot::channel();
        let invio = self
            .mailbox
            .try_send(MessaggioActor::Esegui { comando, risposta });
        let metriche = self.metriche.clone();
        async move {
            if let Err(errore) = invio {
                return Err(match errore {
                    mpsc::error::TrySendError::Full(_) => {
                        metriche.incrementa_mailbox_droppate();
                        if !ignora_errori {
                            metriche.registra_errore(CodiceErrore::ServerBusy);
                        }
                        ErroreCoordinatore::ServerOccupato
                    }
                    mpsc::error::TrySendError::Closed(_) => {
                        if !ignora_errori {
                            metriche.registra_errore(CodiceErrore::ServerUnavailable);
                        }
                        ErroreCoordinatore::ActorTerminato
                    }
                });
            }
            match ricevitore.await {
                Ok(risultato) => risultato,
                Err(_) => {
                    if !ignora_errori {
                        metriche.registra_errore(CodiceErrore::ServerUnavailable);
                    }
                    Err(ErroreCoordinatore::ActorTerminato)
                }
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
        let mailbox = self.mailbox.clone();
        let metriche = self.metriche.clone();
        async move {
            let (risposta, ricevitore) = oneshot::channel();
            if let Err(errore) = mailbox.try_send(MessaggioActor::Registra {
                registrazione,
                device_id: None,
                label: None,
                separa_iniziali: false,
                risposta,
            }) {
                metriche.registra_auth(EsitoAuth::Capacity);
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
                Ok(risultato) => risultato.map(|_| ()),
                Err(_) => {
                    metriche.registra_auth(EsitoAuth::Capacity);
                    metriche.registra_errore(CodiceErrore::ServerUnavailable);
                    Err(ErroreCoordinatore::ActorTerminato)
                }
            }
        }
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

pub fn avvia_relay_actor(capacita: usize) -> (RelayHandle, JoinHandle<()>) {
    avvia_relay_actor_con_metriche(capacita, Metriche::new())
}

pub fn avvia_relay_actor_con_metriche(
    capacita: usize,
    metriche: Metriche,
) -> (RelayHandle, JoinHandle<()>) {
    let store = SqliteStore::open(None).expect("apertura sqlite in-memory");
    avvia_relay_actor_con_persistenza(capacita, metriche, store, None)
}

/// Starts a `RelayActor` backed by `store` and emitting offline enqueue notifications on `push_tx`.
pub fn avvia_relay_actor_con_persistenza(
    capacita: usize,
    metriche: Metriche,
    store: SqliteStore,
    push_tx: Option<mpsc::Sender<TacitusId>>,
) -> (RelayHandle, JoinHandle<()>) {
    let (relay, scaduti_iniziali) =
        Relay::con_archivio(Arc::new(store.clone())).expect("idratazione stato sqlite");
    if scaduti_iniziali > 0 {
        metriche.registra_coda_offline(EsitoCodaOffline::Expired, scaduti_iniziali as u64);
    }
    metriche.aggiorna_offline_queue_depth(store.cached_offline_queue_depth());
    metriche.aggiorna_web_push_subscriptions(store.count_push_subscriptions().unwrap_or(0));
    metriche.aggiorna_stato_relay(relay.snapshot_stato());

    let (mailbox, ricevitore) = mpsc::channel(capacita);
    let handle = RelayHandle {
        mailbox: mailbox.clone(),
        metriche: metriche.clone(),
        store: store.clone(),
    };
    let actor = RelayActor {
        relay,
        destinatari: HashMap::new(),
        mailbox,
        ricevitore,
        metriche,
        store,
        push_tx,
    };
    (handle, tokio::spawn(actor.esegui()))
}

struct RelayActor {
    relay: Relay,
    destinatari: HashMap<SessionId, Arc<dyn DestinatarioSessione>>,
    mailbox: mpsc::Sender<MessaggioActor>,
    ricevitore: mpsc::Receiver<MessaggioActor>,
    metriche: Metriche,
    store: SqliteStore,
    push_tx: Option<mpsc::Sender<TacitusId>>,
}

#[derive(Clone, Copy)]
enum ModalitaConsegna<'a> {
    SoloSessione(&'a SessionId),
    MigliorSforzo,
}

impl RelayActor {
    async fn esegui(mut self) {
        let mut pulizia_interval = interval(INTERVALLO_PULIZIA_SCADENZE);
        pulizia_interval.set_missed_tick_behavior(MissedTickBehavior::Skip);
        pulizia_interval.tick().await;
        loop {
            tokio::select! {
                messaggio = self.ricevitore.recv() => {
                    let Some(messaggio) = messaggio else { break; };
                    match messaggio {
                        MessaggioActor::Esegui { comando, risposta } => {
                            let risultato = self.processa(comando);
                            let _ = risposta.send(risultato);
                        }
                        MessaggioActor::Registra {
                            registrazione,
                            device_id,
                            label,
                            separa_iniziali,
                            risposta,
                        } => {
                            let risultato =
                                self.registra(registrazione, device_id, label, separa_iniziali);
                            let _ = risposta.send(risultato);
                        }
                        MessaggioActor::RegistraDispositivo {
                            tacitus_id,
                            device_id,
                            device_public_key,
                            blocchi,
                            features,
                            sessione,
                            destinatario,
                            risposta,
                        } => {
                            let risultato = self.registra_dispositivo(
                                tacitus_id,
                                device_id,
                                device_public_key,
                                blocchi,
                                features,
                                sessione,
                                destinatario,
                            );
                            let _ = risposta.send(risultato);
                        }
                        MessaggioActor::Scadenza(comando) => {
                            let _ = self.processa(comando);
                        }
                        MessaggioActor::PulisciScadenze { ora, risposta } => {
                            self.avvia_pulizia_scadenze(ora, Some(risposta));
                        }
                        MessaggioActor::ApplicaScadenze {
                            ora,
                            scaduti_coda,
                            inviti_scaduti,
                            risposta,
                        } => {
                            let applicati =
                                self.applica_pulizia_scadenze(ora, scaduti_coda, inviti_scaduti);
                            if let Some(tx) = risposta {
                                let _ = tx.send(applicati);
                            }
                        }
                        MessaggioActor::RegistraConsegnaCoda { deleted } => {
                            if deleted > 0 {
                                self.metriche
                                    .registra_coda_offline(EsitoCodaOffline::Delivered, deleted as u64);
                                self.aggiorna_metriche_coda_offline();
                            }
                        }
                        MessaggioActor::Arresta(risposta) => {
                            self.chiudi_tutte(MotivoChiusura::RiavvioServizio);
                            let _ = risposta.send(());
                            return;
                        }
                    }
                }
                _ = pulizia_interval.tick() => {
                    self.avvia_pulizia_scadenze(SqliteStore::now_unix_secs(), None);
                }
            }
        }
        self.chiudi_tutte(MotivoChiusura::RiavvioServizio);
    }

    fn avvia_pulizia_scadenze(&self, ora: i64, risposta: Option<oneshot::Sender<usize>>) {
        let store = self.store.clone();
        let mailbox = self.mailbox.clone();
        tokio::spawn(async move {
            let risultato =
                tokio::task::spawn_blocking(move || store.purge_expired_detailed(ora)).await;
            match risultato {
                Ok(Ok((scaduti_coda, inviti_scaduti))) => {
                    let _ = mailbox
                        .send(MessaggioActor::ApplicaScadenze {
                            ora,
                            scaduti_coda,
                            inviti_scaduti,
                            risposta,
                        })
                        .await;
                }
                Ok(Err(_)) | Err(_) => {
                    tracing::warn!(evento = "errore_pulizia_scadenze_sqlite");
                    if let Some(tx) = risposta {
                        let _ = tx.send(0);
                    }
                }
            }
        });
    }

    fn applica_pulizia_scadenze(
        &mut self,
        ora: i64,
        scaduti_coda: usize,
        inviti_scaduti: Vec<(GroupId, TacitusId)>,
    ) -> usize {
        self.relay.applica_inviti_scaduti(inviti_scaduti);
        self.relay.pulisci_scadenze_in_memoria(ora);
        if scaduti_coda > 0 {
            self.metriche
                .registra_coda_offline(EsitoCodaOffline::Expired, scaduti_coda as u64);
        }
        self.aggiorna_metriche_coda_offline();
        self.aggiorna_metriche_stato();
        scaduti_coda
    }

    fn registra_esito_coda(&self, esito: EsitoCodaRelay) {
        if esito.enqueued > 0 {
            self.metriche
                .registra_coda_offline(EsitoCodaOffline::Enqueued, esito.enqueued);
        }
        if esito.expired > 0 {
            self.metriche
                .registra_coda_offline(EsitoCodaOffline::Expired, esito.expired);
        }
        if esito.rejected_full > 0 {
            self.metriche
                .registra_coda_offline(EsitoCodaOffline::RejectedFull, esito.rejected_full);
        }
        if esito.queue_changed {
            self.aggiorna_metriche_coda_offline();
        }
    }

    fn processa(&mut self, comando: ComandoRelay) -> Result<(), ErroreCoordinatore> {
        let is_disconnetti = matches!(comando, ComandoRelay::Disconnetti { .. });
        let is_routing_only = matches!(
            comando,
            ComandoRelay::Instrada { .. }
                | ComandoRelay::InstradaPairwiseGruppo { .. }
                | ComandoRelay::InstradaMessaggioGruppo { .. }
        );
        let sessione_disconnessa = match &comando {
            ComandoRelay::Disconnetti { sessione } => Some(sessione.clone()),
            _ => None,
        };
        let sessione_critica = match &comando {
            ComandoRelay::CreaIntento { sessione, .. }
            | ComandoRelay::SincronizzaRiconnessioni { sessione, .. }
            | ComandoRelay::AnnullaIntento { sessione, .. }
            | ComandoRelay::InviaRichiestaContatto { sessione, .. }
            | ComandoRelay::AnnullaRichiestaContatto { sessione, .. }
            | ComandoRelay::RispondiRichiestaContatto { sessione, .. }
            | ComandoRelay::RimuoviRelazione { sessione, .. }
            | ComandoRelay::Blocca { sessione, .. }
            | ComandoRelay::Sblocca { sessione, .. }
            | ComandoRelay::UniscitiAlGruppo { sessione, .. }
            | ComandoRelay::InviaInvitoGruppo { sessione, .. }
            | ComandoRelay::AnnullaInvitoGruppo { sessione, .. }
            | ComandoRelay::RispondiInvitoGruppo { sessione, .. }
            | ComandoRelay::RimuoviMembroGruppo { sessione, .. }
            | ComandoRelay::EliminaGruppo { sessione, .. }
            | ComandoRelay::AbbandonaGruppo { sessione, .. }
            | ComandoRelay::RegistraPasskey { sessione, .. }
            | ComandoRelay::AutorizzaDispositivo { sessione, .. }
            | ComandoRelay::RevocaDispositivo { sessione, .. }
            | ComandoRelay::ElencaDispositivi { sessione, .. }
            | ComandoRelay::AggiornaNickname { sessione, .. } => Some(sessione.clone()),
            ComandoRelay::Disconnetti { .. }
            | ComandoRelay::ScadenzaSessione { .. }
            | ComandoRelay::Instrada { .. }
            | ComandoRelay::InstradaPairwiseGruppo { .. }
            | ComandoRelay::InstradaMessaggioGruppo { .. }
            | ComandoRelay::InstradaSyncDispositivo { .. } => None,
        };
        let (risultato, esito_riconnessioni, esito_coda) = self.relay.esegui_con_dettagli(comando);
        if let Some(esito) = esito_riconnessioni {
            self.metriche
                .registra_riconnessioni(esito.associate, esito.accodate, esito.rifiutate);
        }
        self.registra_esito_coda(esito_coda);
        let eventi = match risultato {
            Ok(eventi) => eventi,
            Err(errore) => {
                if !is_disconnetti {
                    self.metriche.registra_errore(CodiceErrore::from(errore));
                }
                return Err(ErroreCoordinatore::Relay(errore));
            }
        };
        if let Some(sessione) = sessione_disconnessa {
            self.destinatari.remove(&sessione);
        }
        let modalita = match sessione_critica.as_ref() {
            Some(sessione) => ModalitaConsegna::SoloSessione(sessione),
            None => ModalitaConsegna::MigliorSforzo,
        };
        let esito_eventi = self.processa_eventi(eventi, modalita);
        if !is_routing_only || esito_eventi.is_err() {
            self.aggiorna_metriche_stato();
        }
        esito_eventi.map_err(|errore| {
            if !is_disconnetti {
                self.metriche.registra_errore(CodiceErrore::from(errore));
            }
            ErroreCoordinatore::Relay(errore)
        })
    }

    #[allow(clippy::too_many_arguments)]
    fn registra_dispositivo(
        &mut self,
        tacitus_id: TacitusId,
        device_id: DeviceId,
        device_public_key: Vec<u8>,
        blocchi: Vec<Blocco>,
        features: Vec<String>,
        sessione: SessionId,
        destinatario: Arc<dyn DestinatarioSessione>,
    ) -> Result<Vec<EventoSessioneAccodabile>, ErroreCoordinatore> {
        self.destinatari
            .insert(sessione.clone(), Arc::clone(&destinatario));
        let (risultato, esito_coda) = self.relay.registra_dispositivo_collegato_con_dettagli(
            tacitus_id,
            device_id,
            device_public_key,
            sessione.clone(),
            blocchi,
            features,
        );
        self.registra_esito_coda(esito_coda);
        let eventi = match risultato {
            Ok(eventi) => eventi,
            Err(errore) => {
                self.destinatari.remove(&sessione);
                self.aggiorna_metriche_stato();
                self.registra_errore_registrazione(errore);
                return Err(ErroreCoordinatore::Relay(errore));
            }
        };
        let mut iniziali = Vec::new();
        let mut restanti = Vec::with_capacity(eventi.len());
        for evento in eventi {
            match evento {
                EventoRelay::Consegna {
                    sessione: target,
                    evento,
                } if target == sessione => {
                    iniziali.push(EventoSessioneAccodabile {
                        queue_id: None,
                        evento,
                    });
                }
                EventoRelay::ConsegnaAccodata {
                    sessione: target,
                    queue_id,
                    evento,
                } if target == sessione => {
                    iniziali.push(EventoSessioneAccodabile {
                        queue_id: Some(queue_id),
                        evento,
                    });
                }
                altro => restanti.push(altro),
            }
        }
        let _ = self.processa_eventi(restanti, ModalitaConsegna::MigliorSforzo);
        self.aggiorna_metriche_stato();
        self.metriche.registra_auth(EsitoAuth::Ok);
        Ok(iniziali)
    }

    fn registra(
        &mut self,
        registrazione: RegistrazioneSessione,
        device_id: Option<DeviceId>,
        label: Option<String>,
        separa_iniziali: bool,
    ) -> Result<Vec<EventoSessioneAccodabile>, ErroreCoordinatore> {
        let RegistrazioneSessione {
            identita,
            sessione,
            blocchi,
            features,
            destinatario,
        } = registrazione;
        self.destinatari
            .insert(sessione.clone(), Arc::clone(&destinatario));
        let (risultato, esito_coda) = self.relay.registra_con_dettagli_dispositivo(
            identita,
            sessione.clone(),
            device_id.unwrap_or_else(DeviceId::legacy),
            label,
            blocchi,
            features,
        );
        self.registra_esito_coda(esito_coda);
        let eventi = match risultato {
            Ok(eventi) => eventi,
            Err(errore) => {
                self.destinatari.remove(&sessione);
                self.aggiorna_metriche_stato();
                self.registra_errore_registrazione(errore);
                return Err(ErroreCoordinatore::Relay(errore));
            }
        };
        let (iniziali, restanti) = if separa_iniziali {
            let mut iniziali = Vec::new();
            let mut restanti = Vec::with_capacity(eventi.len());
            for evento in eventi {
                match evento {
                    EventoRelay::Consegna {
                        sessione: target,
                        evento,
                    } if target == sessione => {
                        iniziali.push(EventoSessioneAccodabile {
                            queue_id: None,
                            evento,
                        });
                    }
                    EventoRelay::ConsegnaAccodata {
                        sessione: target,
                        queue_id,
                        evento,
                    } if target == sessione => {
                        iniziali.push(EventoSessioneAccodabile {
                            queue_id: Some(queue_id),
                            evento,
                        });
                    }
                    altro => restanti.push(altro),
                }
            }
            (iniziali, restanti)
        } else {
            (Vec::new(), eventi)
        };
        if let Err(errore) =
            self.processa_eventi(restanti, ModalitaConsegna::SoloSessione(&sessione))
        {
            self.sessione_non_disponibile(&sessione);
            self.aggiorna_metriche_stato();
            self.registra_errore_registrazione(errore);
            return Err(ErroreCoordinatore::Relay(errore));
        }
        self.aggiorna_metriche_stato();
        self.metriche.registra_auth(EsitoAuth::Ok);
        Ok(iniziali)
    }

    fn registra_errore_registrazione(&self, errore: ErroreRelay) {
        let esito = match errore {
            ErroreRelay::CollisioneIdentita => EsitoAuth::Collision,
            ErroreRelay::CapacitaEsaurita => EsitoAuth::Capacity,
            _ => EsitoAuth::Failed,
        };
        self.metriche.registra_auth(esito);
        self.metriche.registra_errore(CodiceErrore::from(errore));
    }

    fn aggiorna_metriche_stato(&self) {
        self.metriche
            .aggiorna_stato_relay(self.relay.snapshot_stato());
    }

    fn aggiorna_metriche_coda_offline(&self) {
        self.metriche
            .aggiorna_offline_queue_depth(self.store.cached_offline_queue_depth());
    }

    fn processa_eventi(
        &mut self,
        eventi: Vec<EventoRelay>,
        modalita: ModalitaConsegna<'_>,
    ) -> Result<(), ErroreRelay> {
        let mut da_confermare_diretto = Vec::new();
        let mut coda_eviction = VecDeque::new();
        let mut errore_finale = None;
        let mut sessione_rimossa = false;

        for evento in eventi {
            if let Err(errore) = self.esegui_singolo_evento(
                evento,
                modalita,
                &mut da_confermare_diretto,
                &mut coda_eviction,
                &mut sessione_rimossa,
            ) {
                errore_finale = Some(errore);
                break;
            }
        }

        while let Some(evento) = coda_eviction.pop_front() {
            let _ = self.esegui_singolo_evento(
                evento,
                ModalitaConsegna::MigliorSforzo,
                &mut da_confermare_diretto,
                &mut coda_eviction,
                &mut sessione_rimossa,
            );
        }

        if !da_confermare_diretto.is_empty() {
            let rimossi = self.relay.conferma_consegne_coda(&da_confermare_diretto);
            if rimossi > 0 {
                self.metriche
                    .registra_coda_offline(EsitoCodaOffline::Delivered, rimossi as u64);
                self.aggiorna_metriche_coda_offline();
            }
        }
        if sessione_rimossa {
            self.aggiorna_metriche_stato();
        }
        match errore_finale {
            Some(errore) => Err(errore),
            None => Ok(()),
        }
    }

    fn esegui_singolo_evento(
        &mut self,
        evento: EventoRelay,
        modalita: ModalitaConsegna<'_>,
        da_confermare_diretto: &mut Vec<i64>,
        coda_eviction: &mut VecDeque<EventoRelay>,
        sessione_rimossa: &mut bool,
    ) -> Result<(), ErroreRelay> {
        match evento {
            EventoRelay::Consegna { sessione, evento } => {
                if self.consegna(&sessione, evento).is_err() {
                    self.accoda_eviction_sessione(&sessione, coda_eviction, sessione_rimossa);
                    let consegna_critica = match modalita {
                        ModalitaConsegna::SoloSessione(critica) => &sessione == critica,
                        ModalitaConsegna::MigliorSforzo => false,
                    };
                    if consegna_critica {
                        return Err(ErroreRelay::ContattoNonDisponibile);
                    }
                }
            }
            EventoRelay::ConsegnaAccodata {
                sessione,
                queue_id,
                evento,
            } => match self.consegna_accodata(&sessione, queue_id, evento) {
                Ok(true) => {}
                Ok(false) => da_confermare_diretto.push(queue_id),
                Err(()) => {
                    self.accoda_eviction_sessione(&sessione, coda_eviction, sessione_rimossa);
                    let consegna_critica = match modalita {
                        ModalitaConsegna::SoloSessione(critica) => &sessione == critica,
                        ModalitaConsegna::MigliorSforzo => false,
                    };
                    if consegna_critica {
                        return Err(ErroreRelay::ContattoNonDisponibile);
                    }
                }
            },
            EventoRelay::ElementoAccodatoOffline { destinatario } => {
                if let Some(push_tx) = &self.push_tx
                    && let Err(errore) = push_tx.try_send(destinatario)
                {
                    match errore {
                        mpsc::error::TrySendError::Full(_) => {
                            tracing::warn!(evento = "coda_notifiche_push_piena");
                        }
                        mpsc::error::TrySendError::Closed(_) => {
                            tracing::warn!(evento = "canale_notifiche_push_chiuso");
                        }
                    }
                }
            }
            EventoRelay::Instradamento {
                mittente,
                destinatario,
                ricevuto,
                conferma,
            } => {
                let meta = metadati_frame_instradato(&ricevuto);
                if self.consegna(&destinatario, ricevuto).is_err() {
                    self.accoda_eviction_sessione(&destinatario, coda_eviction, sessione_rimossa);
                    return Err(ErroreRelay::ContattoNonDisponibile);
                }
                if self.consegna(&mittente, conferma).is_err() {
                    self.accoda_eviction_sessione(&mittente, coda_eviction, sessione_rimossa);
                    return Err(ErroreRelay::ContattoNonDisponibile);
                }
                if let Some((tipo, byte)) = meta {
                    self.metriche.registra_frame_instradato(tipo, byte);
                }
            }
            EventoRelay::InstradamentoMultiplo {
                mittente,
                destinatari,
                ricevuto,
                conferma,
            } => {
                let meta = metadati_frame_instradato(&ricevuto);
                for destinatario in destinatari {
                    if self.consegna(&destinatario, ricevuto.clone()).is_err() {
                        self.accoda_eviction_sessione(
                            &destinatario,
                            coda_eviction,
                            sessione_rimossa,
                        );
                    }
                }
                if self.consegna(&mittente, conferma).is_err() {
                    self.accoda_eviction_sessione(&mittente, coda_eviction, sessione_rimossa);
                    return Err(ErroreRelay::ContattoNonDisponibile);
                }
                if let Some((tipo, byte)) = meta {
                    self.metriche.registra_frame_instradato(tipo, byte);
                }
            }
            EventoRelay::PianificaScadenza {
                identita,
                sessione,
                dopo,
            } => self.pianifica_scadenza(identita, sessione, dopo),
            EventoRelay::ChiudiSessione { sessione, motivo } => {
                if let Some(destinatario) = self.destinatari.remove(&sessione) {
                    destinatario.chiudi(motivo);
                }
            }
        }
        Ok(())
    }

    fn consegna(&self, sessione: &SessionId, evento: EventoSessione) -> Result<(), ()> {
        let Some(destinatario) = self.destinatari.get(sessione) else {
            return Err(());
        };
        match destinatario.consegna(evento) {
            Ok(()) => Ok(()),
            Err(ConsegnaFallita::MailboxPiena) => {
                self.metriche.incrementa_mailbox_droppate();
                Err(())
            }
            Err(ConsegnaFallita::SessioneChiusa) => Err(()),
        }
    }

    fn consegna_accodata(
        &self,
        sessione: &SessionId,
        queue_id: i64,
        evento: EventoSessione,
    ) -> Result<bool, ()> {
        let Some(destinatario) = self.destinatari.get(sessione) else {
            return Err(());
        };
        match destinatario.consegna_accodata(queue_id, evento) {
            Ok(conferma_asincrona) => Ok(conferma_asincrona),
            Err(ConsegnaFallita::MailboxPiena) => {
                self.metriche.incrementa_mailbox_droppate();
                Err(())
            }
            Err(ConsegnaFallita::SessioneChiusa) => Err(()),
        }
    }

    fn accoda_eviction_sessione(
        &mut self,
        sessione: &SessionId,
        coda_eviction: &mut VecDeque<EventoRelay>,
        sessione_rimossa: &mut bool,
    ) {
        if let Some(destinatario) = self.destinatari.remove(sessione) {
            destinatario.chiudi(MotivoChiusura::SessioneLenta);
            *sessione_rimossa = true;
        }
        let (risultato, _, esito_coda) =
            self.relay.esegui_con_dettagli(ComandoRelay::Disconnetti {
                sessione: sessione.clone(),
            });
        self.registra_esito_coda(esito_coda);
        if let Ok(eventi) = risultato {
            *sessione_rimossa = true;
            coda_eviction.extend(eventi);
        }
    }

    fn sessione_non_disponibile(&mut self, sessione: &SessionId) {
        let mut coda_eviction = VecDeque::new();
        let mut sessione_rimossa = false;
        self.accoda_eviction_sessione(sessione, &mut coda_eviction, &mut sessione_rimossa);
        if !coda_eviction.is_empty() {
            let _ = self.processa_eventi(
                coda_eviction.into_iter().collect(),
                ModalitaConsegna::MigliorSforzo,
            );
        }
        if sessione_rimossa {
            self.aggiorna_metriche_stato();
        }
    }

    fn pianifica_scadenza(&self, identita: TacitusId, sessione: SessionId, dopo: Duration) {
        let mailbox = self.mailbox.clone();
        tokio::spawn(async move {
            sleep(dopo).await;
            let _ = mailbox
                .send(MessaggioActor::Scadenza(ComandoRelay::ScadenzaSessione {
                    identita,
                    sessione,
                }))
                .await;
        });
    }

    fn chiudi_tutte(&mut self, motivo: MotivoChiusura) {
        for destinatario in self
            .destinatari
            .drain()
            .map(|(_, destinatario)| destinatario)
        {
            destinatario.chiudi(motivo.clone());
        }
    }
}

fn metadati_frame_instradato(evento: &EventoSessione) -> Option<(TipoFrameInstradato, usize)> {
    match evento {
        EventoSessione::PayloadRicevuto { tipo, corpo, .. } => {
            let kind = match tipo {
                TipoPayload::Handshake => TipoFrameInstradato::Handshake,
                TipoPayload::Messaggio => TipoFrameInstradato::Message,
            };
            Some((kind, corpo.as_str().len()))
        }
        EventoSessione::PayloadPairwiseGruppoRicevuto { tipo, corpo, .. } => {
            let kind = match tipo {
                TipoPayloadPairwiseGruppo::Handshake => TipoFrameInstradato::GroupHandshake,
                TipoPayloadPairwiseGruppo::SenderKey => TipoFrameInstradato::GroupKey,
            };
            Some((kind, corpo.as_str().len()))
        }
        EventoSessione::MessaggioGruppoRicevuto { corpo, .. } => {
            Some((TipoFrameInstradato::GroupMessage, corpo.as_str().len()))
        }
        _ => None,
    }
}
