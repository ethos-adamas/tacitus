use std::sync::Arc;

use tokio::sync::{mpsc, watch};

use crate::application::{
    ports::coordinatore_relay::{ConsegnaFallita, DestinatarioSessione},
    relay::{EventoSessione, EventoSessioneAccodabile, MotivoChiusura},
};
use crate::domain::sessioni::SessionId;

enum CanaleEventi {
    Diretto(mpsc::Sender<EventoSessione>),
    Tracciato(mpsc::Sender<EventoSessioneAccodabile>),
}

struct DestinatarioTokio {
    eventi: CanaleEventi,
    chiusura: watch::Sender<Option<MotivoChiusura>>,
}

fn mappa_try_send<T>(
    risultato: Result<(), mpsc::error::TrySendError<T>>,
) -> Result<(), ConsegnaFallita> {
    risultato.map_err(|errore| match errore {
        mpsc::error::TrySendError::Full(_) => ConsegnaFallita::MailboxPiena,
        mpsc::error::TrySendError::Closed(_) => ConsegnaFallita::SessioneChiusa,
    })
}

impl DestinatarioSessione for DestinatarioTokio {
    fn consegna(&self, evento: EventoSessione) -> Result<(), ConsegnaFallita> {
        match &self.eventi {
            CanaleEventi::Diretto(tx) => mappa_try_send(tx.try_send(evento)),
            CanaleEventi::Tracciato(tx) => mappa_try_send(tx.try_send(EventoSessioneAccodabile {
                queue_id: None,
                evento,
            })),
        }
    }

    fn consegna_accodata(
        &self,
        queue_id: i64,
        evento: EventoSessione,
    ) -> Result<bool, ConsegnaFallita> {
        match &self.eventi {
            CanaleEventi::Diretto(tx) => {
                mappa_try_send(tx.try_send(evento))?;
                Ok(false)
            }
            CanaleEventi::Tracciato(tx) => {
                mappa_try_send(tx.try_send(EventoSessioneAccodabile {
                    queue_id: Some(queue_id),
                    evento,
                }))?;
                Ok(true)
            }
        }
    }

    fn chiudi(&self, motivo: MotivoChiusura) {
        self.chiusura.send_replace(Some(motivo));
    }
}

pub struct RicevitoreSessione {
    pub sessione: SessionId,
    pub eventi: mpsc::Receiver<EventoSessione>,
    pub chiusura: watch::Receiver<Option<MotivoChiusura>>,
}

pub struct RicevitoreSessioneTracciato {
    pub sessione: SessionId,
    pub eventi: mpsc::Receiver<EventoSessioneAccodabile>,
    pub chiusura: watch::Receiver<Option<MotivoChiusura>>,
}

pub fn nuovo_canale_sessione(
    sessione: SessionId,
    capacita: usize,
) -> (Arc<dyn DestinatarioSessione>, RicevitoreSessione) {
    let (eventi, ricevitore_eventi) = mpsc::channel(capacita);
    let (chiusura, ricevitore_chiusura) = watch::channel(None);
    (
        Arc::new(DestinatarioTokio {
            eventi: CanaleEventi::Diretto(eventi),
            chiusura,
        }),
        RicevitoreSessione {
            sessione,
            eventi: ricevitore_eventi,
            chiusura: ricevitore_chiusura,
        },
    )
}

/// Creates a WebSocket session channel retaining `offline_queue` row IDs for write-before-delete confirmation.
pub fn nuovo_canale_sessione_tracciato(
    sessione: SessionId,
    capacita: usize,
) -> (Arc<dyn DestinatarioSessione>, RicevitoreSessioneTracciato) {
    let (eventi, ricevitore_eventi) = mpsc::channel(capacita);
    let (chiusura, ricevitore_chiusura) = watch::channel(None);
    (
        Arc::new(DestinatarioTokio {
            eventi: CanaleEventi::Tracciato(eventi),
            chiusura,
        }),
        RicevitoreSessioneTracciato {
            sessione,
            eventi: ricevitore_eventi,
            chiusura: ricevitore_chiusura,
        },
    )
}
