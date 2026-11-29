mod registrazione;
mod relazioni;
mod sessioni;

use std::collections::{HashMap, HashSet};

use crate::domain::{
    identita::{IdentitaAutenticata, TacitusId},
    relazioni::{Blocco, IntentoDiContatto, Relazione},
    sessioni::{SessionId, StatoSessione},
};

use super::{ComandoRelay, ErroreRelay, EventoRelay};

#[derive(Clone, Debug)]
struct IdentitaRegistrata {
    identita: IdentitaAutenticata,
    sessione: StatoSessione,
    features: Vec<String>,
}

#[derive(Default)]
pub struct Relay {
    identita: HashMap<TacitusId, IdentitaRegistrata>,
    identita_per_sessione: HashMap<SessionId, TacitusId>,
    intenti: HashSet<IntentoDiContatto>,
    intenti_riconnessione: HashSet<IntentoDiContatto>,
    relazioni: HashSet<Relazione>,
    blocchi: HashSet<Blocco>,
}

impl Relay {
    fn conserva_intento(&mut self, da: TacitusId, verso: TacitusId) -> Result<(), ErroreRelay> {
        let intento = IntentoDiContatto::new(da.clone(), verso);
        if !self.intenti.contains(&intento)
            && self.intenti.iter().filter(|i| i.da == da).count() >= 5
        {
            return Err(ErroreRelay::TroppiIntenti);
        }
        self.intenti.insert(intento);
        Ok(())
    }

    pub fn esegui(&mut self, comando: ComandoRelay) -> Result<Vec<EventoRelay>, ErroreRelay> {
        match comando {
            ComandoRelay::Disconnetti { sessione } => self.disconnetti(&sessione),
            ComandoRelay::ScadenzaSessione { identita, sessione } => {
                Ok(self.scadenza_sessione(&identita, &sessione))
            }
            ComandoRelay::CreaIntento {
                sessione,
                richiesta,
                destinatario,
            } => self.crea_intento(&sessione, richiesta, destinatario),
            ComandoRelay::SincronizzaRiconnessioni {
                sessione,
                richiesta,
                contatti,
            } => self.sincronizza_riconnessioni(&sessione, richiesta, contatti),
            ComandoRelay::AnnullaIntento {
                sessione,
                richiesta,
                destinatario,
            } => self.annulla_intento(&sessione, richiesta, destinatario),
            ComandoRelay::RimuoviRelazione {
                sessione,
                richiesta,
                destinatario,
            } => self.rimuovi_relazione(&sessione, richiesta, destinatario),
            ComandoRelay::Blocca {
                sessione,
                richiesta,
                destinatario,
            } => self.blocca(&sessione, richiesta, destinatario),
            ComandoRelay::Sblocca {
                sessione,
                richiesta,
                destinatario,
            } => self.sblocca(&sessione, richiesta, destinatario),
            ComandoRelay::Instrada {
                sessione,
                richiesta,
                destinatario,
                tipo,
                corpo,
            } => self.instrada(sessione, richiesta, destinatario, tipo, corpo),
        }
    }

    pub fn ha_intento(&self, sessione: &SessionId, destinatario: &TacitusId) -> bool {
        self.contiene_intento(&self.intenti, sessione, destinatario)
    }

    pub fn ha_intento_riconnessione(&self, sessione: &SessionId, destinatario: &TacitusId) -> bool {
        self.contiene_intento(&self.intenti_riconnessione, sessione, destinatario)
    }

    fn contiene_intento(
        &self,
        set: &HashSet<IntentoDiContatto>,
        sessione: &SessionId,
        destinatario: &TacitusId,
    ) -> bool {
        self.identita_per_sessione
            .get(sessione)
            .is_some_and(|identita| {
                set.contains(&IntentoDiContatto::new(
                    identita.clone(),
                    destinatario.clone(),
                ))
            })
    }

    pub fn identita_presente(&self, tacitus_id: &TacitusId) -> bool {
        self.identita.contains_key(tacitus_id)
    }

    fn rimuovi_intenti_reciproci(&mut self, prima: &TacitusId, seconda: &TacitusId) {
        let conserva = |intento: &IntentoDiContatto| {
            !((&intento.da == prima && &intento.verso == seconda)
                || (&intento.da == seconda && &intento.verso == prima))
        };
        self.intenti.retain(conserva);
        self.intenti_riconnessione.retain(conserva);
    }

    pub(super) fn rimuovi_intenti_uscenti(&mut self, identita: &TacitusId) {
        self.intenti.retain(|intento| &intento.da != identita);
        self.intenti_riconnessione
            .retain(|intento| &intento.da != identita);
    }

    fn esiste_blocco(&self, prima: &TacitusId, seconda: &TacitusId) -> bool {
        self.blocchi
            .contains(&Blocco::new(prima.clone(), seconda.clone()))
            || self
                .blocchi
                .contains(&Blocco::new(seconda.clone(), prima.clone()))
    }

    fn identita_della_sessione(&self, sessione: &SessionId) -> Result<&TacitusId, ErroreRelay> {
        self.identita_per_sessione
            .get(sessione)
            .ok_or(ErroreRelay::AutenticazioneFallita)
    }

    fn sessione_attiva(&self, identita: &TacitusId) -> Result<&SessionId, ErroreRelay> {
        match self.identita.get(identita).map(|runtime| &runtime.sessione) {
            Some(StatoSessione::Attiva(sessione)) => Ok(sessione),
            _ => Err(ErroreRelay::ContattoNonDisponibile),
        }
    }
}
