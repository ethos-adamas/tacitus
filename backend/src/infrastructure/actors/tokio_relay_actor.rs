use std::{collections::HashMap, future::Future, sync::Arc, time::Duration};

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
        relay::{ComandoRelay, ErroreRelay, EventoRelay, EventoSessione, MotivoChiusura, Relay},
    },
    domain::{
        gruppi::TipoPayloadPairwiseGruppo, identita::TacitusId, relay::TipoPayload,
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
        risposta: oneshot::Sender<Result<(), ErroreCoordinatore>>,
    },
    Scadenza(ComandoRelay),
    PulisciScadenze {
        ora: i64,
        risposta: oneshot::Sender<usize>,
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
    metriche.aggiorna_offline_queue_depth(relay.conteggio_coda_offline());
    metriche.aggiorna_web_push_subscriptions(store.count_push_subscriptions().unwrap_or(0));
    metriche.aggiorna_stato_relay(relay.snapshot_stato());

    let (mailbox, ricevitore) = mpsc::channel(capacita);
    let handle = RelayHandle {
        mailbox: mailbox.clone(),
        metriche: metriche.clone(),
        store,
    };
    let actor = RelayActor {
        relay,
        destinatari: HashMap::new(),
        mailbox,
        ricevitore,
        metriche,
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
    push_tx: Option<mpsc::Sender<TacitusId>>,
}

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
                            risposta,
                        } => {
                            let risultato = self.registra(registrazione);
                            let _ = risposta.send(risultato);
                        }
                        MessaggioActor::Scadenza(comando) => {
                            let _ = self.processa(comando);
                        }
                        MessaggioActor::PulisciScadenze { ora, risposta } => {
                            let scaduti = self.esegui_pulizia_scadenze(ora);
                            let _ = risposta.send(scaduti);
                        }
                        MessaggioActor::Arresta(risposta) => {
                            self.chiudi_tutte(MotivoChiusura::RiavvioServizio);
                            let _ = risposta.send(());
                            return;
                        }
                    }
                }
                _ = pulizia_interval.tick() => {
                    self.esegui_pulizia_scadenze(SqliteStore::now_unix_secs());
                }
            }
        }
        self.chiudi_tutte(MotivoChiusura::RiavvioServizio);
    }

    fn esegui_pulizia_scadenze(&mut self, ora: i64) -> usize {
        let scaduti = self.relay.pulisci_scadenze_a(ora);
        if scaduti > 0 {
            self.metriche
                .registra_coda_offline(EsitoCodaOffline::Expired, scaduti as u64);
        }
        self.aggiorna_metriche_coda_offline();
        self.aggiorna_metriche_stato();
        scaduti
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
            | ComandoRelay::RimuoviRelazione { sessione, .. }
            | ComandoRelay::Blocca { sessione, .. }
            | ComandoRelay::Sblocca { sessione, .. }
            | ComandoRelay::UniscitiAlGruppo { sessione, .. }
            | ComandoRelay::InviaInvitoGruppo { sessione, .. }
            | ComandoRelay::AnnullaInvitoGruppo { sessione, .. }
            | ComandoRelay::RispondiInvitoGruppo { sessione, .. }
            | ComandoRelay::RimuoviMembroGruppo { sessione, .. }
            | ComandoRelay::EliminaGruppo { sessione, .. }
            | ComandoRelay::AbbandonaGruppo { sessione, .. } => Some(sessione.clone()),
            ComandoRelay::Disconnetti { .. }
            | ComandoRelay::ScadenzaSessione { .. }
            | ComandoRelay::Instrada { .. }
            | ComandoRelay::InstradaPairwiseGruppo { .. }
            | ComandoRelay::InstradaMessaggioGruppo { .. } => None,
        };
        let (risultato, esito_riconnessioni) = self.relay.esegui_con_esito(comando);
        if let Some(esito) = esito_riconnessioni {
            self.metriche
                .registra_riconnessioni(esito.associate, esito.accodate, esito.rifiutate);
        }
        let eventi = match risultato {
            Ok(eventi) => eventi,
            Err(errore) => {
                if !is_disconnetti {
                    self.metriche.registra_errore(CodiceErrore::from(errore));
                    if errore == ErroreRelay::CodaOfflinePiena {
                        self.metriche
                            .registra_coda_offline(EsitoCodaOffline::RejectedFull, 1);
                    }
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
        if !is_disconnetti {
            self.aggiorna_metriche_coda_offline();
        }
        esito_eventi.map_err(|errore| {
            if !is_disconnetti {
                self.metriche.registra_errore(CodiceErrore::from(errore));
            }
            ErroreCoordinatore::Relay(errore)
        })
    }

    fn registra(&mut self, registrazione: RegistrazioneSessione) -> Result<(), ErroreCoordinatore> {
        let RegistrazioneSessione {
            identita,
            sessione,
            blocchi,
            features,
            destinatario,
        } = registrazione;
        self.destinatari
            .insert(sessione.clone(), Arc::clone(&destinatario));
        let eventi = match self
            .relay
            .registra(identita, sessione.clone(), blocchi, features)
        {
            Ok(eventi) => eventi,
            Err(errore) => {
                self.destinatari.remove(&sessione);
                self.aggiorna_metriche_stato();
                self.registra_errore_registrazione(errore);
                return Err(ErroreCoordinatore::Relay(errore));
            }
        };
        if let Err(errore) = self.processa_eventi(eventi, ModalitaConsegna::SoloSessione(&sessione))
        {
            self.sessione_non_disponibile(&sessione);
            self.aggiorna_metriche_stato();
            self.aggiorna_metriche_coda_offline();
            self.registra_errore_registrazione(errore);
            return Err(ErroreCoordinatore::Relay(errore));
        }
        self.aggiorna_metriche_stato();
        self.aggiorna_metriche_coda_offline();
        self.metriche.registra_auth(EsitoAuth::Ok);
        Ok(())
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
            .aggiorna_offline_queue_depth(self.relay.conteggio_coda_offline());
    }

    fn processa_eventi(
        &mut self,
        eventi: Vec<EventoRelay>,
        modalita: ModalitaConsegna<'_>,
    ) -> Result<(), ErroreRelay> {
        for evento in eventi {
            match evento {
                EventoRelay::Consegna { sessione, evento } => {
                    if self.consegna(&sessione, evento).is_err() {
                        self.sessione_non_disponibile(&sessione);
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
                } => {
                    if self.consegna(&sessione, evento).is_ok() {
                        if self.relay.conferma_consegna_coda(queue_id) {
                            self.metriche
                                .registra_coda_offline(EsitoCodaOffline::Delivered, 1);
                            self.aggiorna_metriche_coda_offline();
                        }
                    } else {
                        self.sessione_non_disponibile(&sessione);
                        let consegna_critica = match modalita {
                            ModalitaConsegna::SoloSessione(critica) => &sessione == critica,
                            ModalitaConsegna::MigliorSforzo => false,
                        };
                        if consegna_critica {
                            return Err(ErroreRelay::ContattoNonDisponibile);
                        }
                    }
                }
                EventoRelay::ElementoAccodatoOffline { destinatario } => {
                    self.metriche
                        .registra_coda_offline(EsitoCodaOffline::Enqueued, 1);
                    self.aggiorna_metriche_coda_offline();
                    if let Some(push_tx) = &self.push_tx {
                        let _ = push_tx.try_send(destinatario);
                    }
                }
                EventoRelay::CodaOfflineRifiutataPiena => {
                    self.metriche
                        .registra_coda_offline(EsitoCodaOffline::RejectedFull, 1);
                }
                EventoRelay::ScadutiOffline { conteggio } => {
                    self.metriche
                        .registra_coda_offline(EsitoCodaOffline::Expired, conteggio as u64);
                    self.aggiorna_metriche_coda_offline();
                }
                EventoRelay::Instradamento {
                    mittente,
                    destinatario,
                    ricevuto,
                    conferma,
                } => {
                    let meta = metadati_frame_instradato(&ricevuto);
                    if self.consegna(&destinatario, ricevuto).is_err() {
                        self.sessione_non_disponibile(&destinatario);
                        return Err(ErroreRelay::ContattoNonDisponibile);
                    }
                    if self.consegna(&mittente, conferma).is_err() {
                        self.sessione_non_disponibile(&mittente);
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
                            self.sessione_non_disponibile(&destinatario);
                        }
                    }
                    if self.consegna(&mittente, conferma).is_err() {
                        self.sessione_non_disponibile(&mittente);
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

    fn sessione_non_disponibile(&mut self, sessione: &SessionId) {
        if let Some(destinatario) = self.destinatari.remove(sessione) {
            destinatario.chiudi(MotivoChiusura::SessioneLenta);
        }
        let Ok(eventi) = self.relay.esegui(ComandoRelay::Disconnetti {
            sessione: sessione.clone(),
        }) else {
            return;
        };
        for evento in eventi {
            match evento {
                EventoRelay::Consegna { sessione, evento } => {
                    let _ = self.consegna(&sessione, evento);
                }
                EventoRelay::PianificaScadenza {
                    identita,
                    sessione,
                    dopo,
                } => self.pianifica_scadenza(identita, sessione, dopo),
                EventoRelay::Instradamento { .. }
                | EventoRelay::InstradamentoMultiplo { .. }
                | EventoRelay::ConsegnaAccodata { .. }
                | EventoRelay::ElementoAccodatoOffline { .. }
                | EventoRelay::CodaOfflineRifiutataPiena
                | EventoRelay::ScadutiOffline { .. }
                | EventoRelay::ChiudiSessione { .. } => {}
            }
        }
        self.aggiorna_metriche_stato();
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
