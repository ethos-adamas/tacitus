use std::{future::Future, sync::Arc};

use crate::{
    application::relay::{ComandoRelay, ErroreRelay, EventoSessione, MotivoChiusura},
    domain::{identita::IdentitaAutenticata, relazioni::Blocco, sessioni::SessionId},
};

pub struct RegistrazioneSessione {
    pub identita: IdentitaAutenticata,
    pub sessione: SessionId,
    pub blocchi: Vec<Blocco>,
    pub features: Vec<String>,
    pub destinatario: Arc<dyn DestinatarioSessione>,
}

pub trait DestinatarioSessione: Send + Sync + 'static {
    fn consegna(&self, evento: EventoSessione) -> Result<(), ConsegnaFallita>;
    /// Delivers a queued offline item; returns `Ok(true)` when deletion is confirmed asynchronously after transport write.
    fn consegna_accodata(
        &self,
        _queue_id: i64,
        evento: EventoSessione,
    ) -> Result<bool, ConsegnaFallita> {
        self.consegna(evento)?;
        Ok(false)
    }
    fn chiudi(&self, motivo: MotivoChiusura);
}

pub trait CoordinatoreRelay: Clone + Send + Sync + 'static {
    fn esegui(
        &self,
        comando: ComandoRelay,
    ) -> impl Future<Output = Result<(), ErroreCoordinatore>> + Send;

    fn registra(
        &self,
        registrazione: RegistrazioneSessione,
    ) -> impl Future<Output = Result<(), ErroreCoordinatore>> + Send;

    fn arresta(&self) -> impl Future<Output = Result<(), ErroreCoordinatore>> + Send;
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ConsegnaFallita {
    MailboxPiena,
    SessioneChiusa,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ErroreCoordinatore {
    Relay(ErroreRelay),
    ServerOccupato,
    ActorTerminato,
}
