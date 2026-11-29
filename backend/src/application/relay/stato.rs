mod gruppi;
mod registrazione;
mod relazioni;
mod sessioni;

use std::collections::{HashMap, HashSet, VecDeque};

use crate::domain::{
    gruppi::{GroupId, MembroGruppoOnline, NomeGruppo, RevocaGruppo},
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

#[derive(Clone, Debug)]
struct InvitoGruppoPendente {
    nome: NomeGruppo,
    creatore_id: TacitusId,
    creatore_nickname: String,
    creatore_chiave_pubblica: Vec<u8>,
    epoca: u64,
    firma: Vec<u8>,
}

#[derive(Clone, Debug)]
struct StanzaGruppo {
    group_id: GroupId,
    nome: NomeGruppo,
    creatore_id: TacitusId,
    membri_online: HashMap<TacitusId, MembroGruppoOnline>,
    inviti_pendenti: HashMap<TacitusId, InvitoGruppoPendente>,
    revoche: HashMap<TacitusId, RevocaGruppo>,
}

#[derive(Clone, Debug)]
struct GruppoScioltoTombstone {
    firma: Vec<u8>,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct SnapshotStatoRelay {
    pub online_identities: usize,
    pub active_sessions: usize,
    pub grace_period_sessions: usize,
    pub active_relationships: usize,
    pub pending_intents: usize,
    pub pending_reconnect_intents: usize,
    pub active_groups: usize,
    pub group_online_members: usize,
    pub group_pending_invites: usize,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct EsitoRiconnessioni {
    pub associate: u64,
    pub accodate: u64,
    pub rifiutate: u64,
}

#[derive(Default)]
pub struct Relay {
    identita: HashMap<TacitusId, IdentitaRegistrata>,
    identita_per_sessione: HashMap<SessionId, TacitusId>,
    intenti: HashSet<IntentoDiContatto>,
    intenti_riconnessione: HashSet<IntentoDiContatto>,
    relazioni: HashSet<Relazione>,
    blocchi: HashSet<Blocco>,
    gruppi: HashMap<GroupId, StanzaGruppo>,
    gruppi_sciolti: HashMap<(GroupId, TacitusId), GruppoScioltoTombstone>,
    ordine_gruppi_sciolti: VecDeque<(GroupId, TacitusId)>,
    ordine_tombstone_per_identita: HashMap<TacitusId, VecDeque<GroupId>>,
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
        self.esegui_con_esito(comando).0
    }

    pub fn esegui_con_esito(
        &mut self,
        comando: ComandoRelay,
    ) -> (
        Result<Vec<EventoRelay>, ErroreRelay>,
        Option<EsitoRiconnessioni>,
    ) {
        if let ComandoRelay::SincronizzaRiconnessioni {
            sessione,
            richiesta,
            contatti,
        } = comando
        {
            return self.sincronizza_riconnessioni_con_esito(&sessione, richiesta, contatti);
        }
        let risultato = match comando {
            ComandoRelay::Disconnetti { sessione } => self.disconnetti(&sessione),
            ComandoRelay::ScadenzaSessione { identita, sessione } => {
                Ok(self.scadenza_sessione(&identita, &sessione))
            }
            ComandoRelay::CreaIntento {
                sessione,
                richiesta,
                destinatario,
            } => self.crea_intento(&sessione, richiesta, destinatario),
            ComandoRelay::SincronizzaRiconnessioni { .. } => unreachable!(),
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
            ComandoRelay::UniscitiAlGruppo {
                sessione,
                richiesta,
                group_id,
                nome,
                creatore_id,
                creatore_nickname,
                creatore_chiave_pubblica,
                epoca,
                firma,
                revoche,
            } => self.unisciti_al_gruppo(
                &sessione,
                richiesta,
                group_id,
                nome,
                creatore_id,
                creatore_nickname,
                creatore_chiave_pubblica,
                epoca,
                firma,
                revoche,
            ),
            ComandoRelay::InviaInvitoGruppo {
                sessione,
                richiesta,
                group_id,
                nome,
                destinatario,
                creatore_nickname,
                creatore_chiave_pubblica,
                epoca,
                firma,
            } => self.invia_invito_gruppo(
                &sessione,
                richiesta,
                group_id,
                nome,
                destinatario,
                creatore_nickname,
                creatore_chiave_pubblica,
                epoca,
                firma,
            ),
            ComandoRelay::AnnullaInvitoGruppo {
                sessione,
                richiesta,
                group_id,
                destinatario,
            } => self.annulla_invito_gruppo(&sessione, richiesta, group_id, destinatario),
            ComandoRelay::RispondiInvitoGruppo {
                sessione,
                richiesta,
                group_id,
                accettato,
            } => self.rispondi_invito_gruppo(&sessione, richiesta, group_id, accettato),
            ComandoRelay::RimuoviMembroGruppo {
                sessione,
                richiesta,
                group_id,
                destinatario,
                epoca,
                firma,
            } => self.rimuovi_membro_gruppo(
                &sessione,
                richiesta,
                group_id,
                destinatario,
                epoca,
                firma,
            ),
            ComandoRelay::EliminaGruppo {
                sessione,
                richiesta,
                group_id,
                firma,
            } => self.elimina_gruppo(&sessione, richiesta, group_id, firma),
            ComandoRelay::AbbandonaGruppo {
                sessione,
                richiesta,
                group_id,
            } => self.abbandona_gruppo(&sessione, richiesta, group_id),
            ComandoRelay::InstradaPairwiseGruppo {
                sessione,
                richiesta,
                group_id,
                destinatario,
                tipo,
                corpo,
            } => self.instrada_pairwise_gruppo(
                sessione,
                richiesta,
                group_id,
                destinatario,
                tipo,
                corpo,
            ),
            ComandoRelay::InstradaMessaggioGruppo {
                sessione,
                richiesta,
                group_id,
                corpo,
            } => self.instrada_messaggio_gruppo(sessione, richiesta, group_id, corpo),
        };
        (risultato, None)
    }

    pub fn snapshot_stato(&self) -> SnapshotStatoRelay {
        let sessioni_attive = self.identita_per_sessione.len();
        let sessioni_in_grazia = self.identita.len().saturating_sub(sessioni_attive);
        let gruppi_attivi = self
            .gruppi
            .values()
            .filter(|stanza| !stanza.membri_online.is_empty() || !stanza.inviti_pendenti.is_empty())
            .count();
        let membri_gruppo_online = self
            .gruppi
            .values()
            .map(|stanza| stanza.membri_online.len())
            .sum();
        let inviti_gruppo_pendenti = self
            .gruppi
            .values()
            .map(|stanza| stanza.inviti_pendenti.len())
            .sum();
        SnapshotStatoRelay {
            online_identities: sessioni_attive,
            active_sessions: sessioni_attive,
            grace_period_sessions: sessioni_in_grazia,
            active_relationships: self.relazioni.len(),
            pending_intents: self.intenti.len(),
            pending_reconnect_intents: self.intenti_riconnessione.len(),
            active_groups: gruppi_attivi,
            group_online_members: membri_gruppo_online,
            group_pending_invites: inviti_gruppo_pendenti,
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
