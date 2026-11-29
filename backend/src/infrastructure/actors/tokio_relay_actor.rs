use std::{collections::HashMap, sync::Arc, time::Duration};

use tokio::{
    sync::{mpsc, oneshot},
    task::JoinHandle,
    time::sleep,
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
    infrastructure::osservabilita::{CodiceErrore, EsitoAuth, Metriche, TipoFrameInstradato},
};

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
    Arresta(oneshot::Sender<()>),
}

#[derive(Clone)]
pub struct RelayHandle {
    mailbox: mpsc::Sender<MessaggioActor>,
    metriche: Metriche,
}

impl RelayHandle {
    pub fn operativo(&self) -> bool {
        !self.mailbox.is_closed()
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
    let (mailbox, ricevitore) = mpsc::channel(capacita);
    let handle = RelayHandle {
        mailbox: mailbox.clone(),
        metriche: metriche.clone(),
    };
    let actor = RelayActor {
        relay: Relay::default(),
        destinatari: HashMap::new(),
        mailbox,
        ricevitore,
        metriche,
    };
    (handle, tokio::spawn(actor.esegui()))
}

struct RelayActor {
    relay: Relay,
    destinatari: HashMap<SessionId, Arc<dyn DestinatarioSessione>>,
    mailbox: mpsc::Sender<MessaggioActor>,
    ricevitore: mpsc::Receiver<MessaggioActor>,
    metriche: Metriche,
}

enum ModalitaConsegna<'a> {
    TutteCritiche,
    SoloSessione(&'a SessionId),
    MigliorSforzo,
}

impl RelayActor {
    async fn esegui(mut self) {
        while let Some(messaggio) = self.ricevitore.recv().await {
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
                MessaggioActor::Arresta(risposta) => {
                    self.chiudi_tutte(MotivoChiusura::RiavvioServizio);
                    let _ = risposta.send(());
                    return;
                }
            }
        }
        self.chiudi_tutte(MotivoChiusura::RiavvioServizio);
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
        if let Err(errore) = self.processa_eventi(eventi, ModalitaConsegna::TutteCritiche) {
            self.sessione_non_disponibile(&sessione);
            self.aggiorna_metriche_stato();
            self.registra_errore_registrazione(errore);
            return Err(ErroreCoordinatore::Relay(errore));
        }
        self.aggiorna_metriche_stato();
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
                            ModalitaConsegna::TutteCritiche => true,
                            ModalitaConsegna::SoloSessione(critica) => &sessione == critica,
                            ModalitaConsegna::MigliorSforzo => false,
                        };
                        if consegna_critica {
                            return Err(ErroreRelay::ContattoNonDisponibile);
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
