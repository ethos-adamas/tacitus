mod chiamate;
mod dispatch;
mod dispositivi;
mod gruppi;
mod registrazione;
mod relazioni;
mod sessioni;

use std::{
    cell::RefCell,
    collections::{BTreeMap, HashMap, HashSet, VecDeque},
    sync::Arc,
};

use crate::{
    application::ports::{
        archivio_relay::{ArchivioRelay, ErroreArchivio, EsitoAccodamentoOffline, MetaIdentita},
        orologio::{Orologio, OrologioDiSistema},
    },
    domain::{
        chiamate::CallId,
        dispositivi::{DeviceId, PasskeyIdentita, RevocaDispositivo},
        gruppi::{CambioRuolo, GroupId, MembroGruppoOnline, NomeGruppo, RevocaGruppo},
        identita::{IdentitaAutenticata, TacitusId},
        relazioni::{Blocco, IntentoDiContatto, Relazione},
        sessioni::{Presenza, SessionId, has_offline_delivery},
    },
};

use self::{chiamate::ChiamataDirettaAttiva, dispositivi::DispositivoCollegatoRuntime};

use super::{ErroreRelay, EventoRelay, EventoSessione};

#[derive(Clone, Debug)]
pub(super) struct SessioneDispositivoRuntime {
    pub device_id: DeviceId,
    pub label: String,
    pub sessione: SessionId,
    pub features: Vec<String>,
    pub connected_seq: u64,
}

#[derive(Clone, Debug)]
struct IdentitaRegistrata {
    identita: IdentitaAutenticata,
    nickname_updated_at: u64,
    connessioni: HashMap<DeviceId, SessioneDispositivoRuntime>,
    in_grazia: Option<SessionId>,
    features: Vec<String>,
}

impl IdentitaRegistrata {
    fn online(&self) -> bool {
        !self.connessioni.is_empty()
    }

    fn presenza(&self) -> Presenza {
        if self.online() {
            Presenza::Online
        } else {
            Presenza::Offline
        }
    }

    fn device_ids_ordinati(&self) -> Vec<DeviceId> {
        let mut ids: Vec<DeviceId> = self.connessioni.keys().cloned().collect();
        ids.sort();
        ids
    }

    fn sessione_piu_recente(&self) -> Option<&SessionId> {
        self.connessioni
            .values()
            .max_by_key(|s| s.connected_seq)
            .map(|s| &s.sessione)
    }

    fn tutte_sessioni(&self) -> Vec<SessionId> {
        let mut entries: Vec<&SessioneDispositivoRuntime> = self.connessioni.values().collect();
        entries.sort_by_key(|s| s.connected_seq);
        entries.into_iter().map(|s| s.sessione.clone()).collect()
    }

    fn ha_offline_delivery(&self) -> bool {
        if self.connessioni.is_empty() {
            has_offline_delivery(&self.features)
        } else {
            self.connessioni
                .values()
                .any(|s| has_offline_delivery(&s.features))
        }
    }
}

#[derive(Clone, Debug)]
struct RichiestaContattoPendente {
    mittente_nickname: String,
    creato_il: i64,
    scade_il: i64,
}

#[derive(Clone, Debug)]
struct InvitoGruppoPendente {
    nome: NomeGruppo,
    creatore_id: TacitusId,
    creatore_nickname: String,
    creatore_identity_nickname: String,
    creatore_chiave_pubblica: Vec<u8>,
    epoca: u64,
    firma: Vec<u8>,
}

#[derive(Clone, Debug)]
struct SessioneMembroGruppo {
    sessione: SessionId,
    device_id: DeviceId,
    nickname: String,
    connected_seq: u64,
}

#[derive(Clone, Debug)]
struct GruppoAttivo {
    group_id: GroupId,
    nome: NomeGruppo,
    creatore_id: TacitusId,
    creatore_identity_nickname: Option<String>,
    sessioni_online: HashMap<TacitusId, HashMap<DeviceId, SessioneMembroGruppo>>,
    ruoli: Vec<CambioRuolo>,
    firme_membri: HashMap<TacitusId, Vec<u8>>,
    membri_verificati: HashMap<TacitusId, MembroGruppoOnline>,
    inviti_pendenti: HashMap<TacitusId, InvitoGruppoPendente>,
    revoche: HashMap<TacitusId, RevocaGruppo>,
}

pub(super) struct RichiestaAccodamentoOffline<'a> {
    pub destinatario: &'a TacitusId,
    pub target_device_id: Option<&'a DeviceId>,
    pub evento: &'a EventoSessione,
    pub ora: i64,
    pub notifica_push: bool,
}

#[derive(Clone, Debug)]
struct KeyBundlePendente {
    key_bundle: String,
    expires_at: i64,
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

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct EsitoCodaRelay {
    pub enqueued: u64,
    pub expired: u64,
    pub rejected_full: u64,
    pub queue_changed: bool,
}

pub struct Relay {
    identita: HashMap<TacitusId, IdentitaRegistrata>,
    identita_per_sessione: HashMap<SessionId, TacitusId>,
    sessione_dispositivo: HashMap<SessionId, (TacitusId, DeviceId)>,
    dispositivi_per_identita: HashMap<TacitusId, HashMap<DeviceId, DispositivoCollegatoRuntime>>,
    passkey_per_identita: HashMap<TacitusId, PasskeyIdentita>,
    revoche_dispositivi: HashMap<TacitusId, HashMap<DeviceId, RevocaDispositivo>>,
    pairing_key_bundles: HashMap<(TacitusId, DeviceId), KeyBundlePendente>,
    next_seq: u64,
    intenti: HashSet<IntentoDiContatto>,
    intenti_riconnessione: HashSet<IntentoDiContatto>,
    richieste_contatto: HashMap<(TacitusId, TacitusId), RichiestaContattoPendente>,
    cronologia_richieste_contatto: HashMap<TacitusId, VecDeque<i64>>,
    relazioni: HashSet<Relazione>,
    relazioni_offline_capable: HashSet<Relazione>,
    relazioni_per_identita: HashMap<TacitusId, HashSet<TacitusId>>,
    blocchi_per_autore: HashMap<TacitusId, HashSet<TacitusId>>,
    block_tombstones: HashMap<Blocco, i64>,
    gruppi: HashMap<GroupId, GruppoAttivo>,
    chiamate_dirette: HashMap<CallId, ChiamataDirettaAttiva>,
    chiamate_gruppo: HashMap<GroupId, BTreeMap<(TacitusId, DeviceId), bool>>,
    gruppi_per_identita: HashMap<TacitusId, HashSet<GroupId>>,
    gruppi_sciolti: HashMap<(GroupId, TacitusId), GruppoScioltoTombstone>,
    ordine_gruppi_sciolti: VecDeque<(GroupId, TacitusId)>,
    ordine_tombstone_per_identita: HashMap<TacitusId, VecDeque<GroupId>>,
    meta_identita_cache: RefCell<HashMap<TacitusId, MetaIdentita>>,
    archivio: Option<Arc<dyn ArchivioRelay>>,
    orologio: Arc<dyn Orologio>,
}

impl Default for Relay {
    fn default() -> Self {
        Self::con_orologio(Arc::new(OrologioDiSistema))
    }
}

impl Relay {
    /// Creates an in-memory `Relay` driven by an injectable `Orologio` clock port.
    pub fn con_orologio(orologio: Arc<dyn Orologio>) -> Self {
        Self {
            identita: HashMap::new(),
            identita_per_sessione: HashMap::new(),
            sessione_dispositivo: HashMap::new(),
            dispositivi_per_identita: HashMap::new(),
            passkey_per_identita: HashMap::new(),
            revoche_dispositivi: HashMap::new(),
            pairing_key_bundles: HashMap::new(),
            next_seq: 0,
            intenti: HashSet::new(),
            intenti_riconnessione: HashSet::new(),
            richieste_contatto: HashMap::new(),
            cronologia_richieste_contatto: HashMap::new(),
            relazioni: HashSet::new(),
            relazioni_offline_capable: HashSet::new(),
            relazioni_per_identita: HashMap::new(),
            blocchi_per_autore: HashMap::new(),
            block_tombstones: HashMap::new(),
            gruppi: HashMap::new(),
            chiamate_dirette: HashMap::new(),
            chiamate_gruppo: HashMap::new(),
            gruppi_per_identita: HashMap::new(),
            gruppi_sciolti: HashMap::new(),
            ordine_gruppi_sciolti: VecDeque::new(),
            ordine_tombstone_per_identita: HashMap::new(),
            meta_identita_cache: RefCell::new(HashMap::new()),
            archivio: None,
            orologio,
        }
    }

    /// Initializes a `Relay` hydrated from persistent storage, purging expired entries first.
    pub fn con_archivio(archivio: Arc<dyn ArchivioRelay>) -> Result<(Self, usize), ErroreArchivio> {
        Self::con_archivio_e_orologio(archivio, Arc::new(OrologioDiSistema))
    }

    /// Initializes a `Relay` hydrated from persistent storage with an explicit `Orologio` clock port.
    pub fn con_archivio_e_orologio(
        archivio: Arc<dyn ArchivioRelay>,
        orologio: Arc<dyn Orologio>,
    ) -> Result<(Self, usize), ErroreArchivio> {
        let (stato, scaduti_coda) = archivio.carica_stato(orologio.ora_unix_secondi())?;
        let mut relay = Self::con_orologio(orologio);
        relay.archivio = Some(archivio);
        for meta in stato.meta_identita {
            relay
                .meta_identita_cache
                .get_mut()
                .insert(meta.tacitus_id.clone(), meta);
        }
        for blocco in stato.blocchi {
            relay.inserisci_blocco_locale(blocco);
        }
        for (blocco, unblocked_at) in stato.block_tombstones {
            relay.block_tombstones.insert(blocco, unblocked_at);
        }
        for rel in stato.relazioni {
            relay.inserisci_relazione_locale(rel.id_a, rel.id_b, rel.offline_capable);
        }
        for req in stato.richieste_contatto {
            if !relay.esiste_blocco(&req.mittente, &req.destinatario)
                && !relay.relazioni.contains(&Relazione::new(
                    req.mittente.clone(),
                    req.destinatario.clone(),
                ))
            {
                relay.richieste_contatto.insert(
                    (req.mittente, req.destinatario),
                    RichiestaContattoPendente {
                        mittente_nickname: req.mittente_nickname,
                        creato_il: req.creato_il,
                        scade_il: req.scade_il,
                    },
                );
            }
        }
        for gruppo in stato.gruppi {
            let mut firme_membri = HashMap::new();
            let mut membri_verificati = HashMap::with_capacity(gruppo.membri.len());
            for membro in gruppo.membri {
                firme_membri.insert(membro.tacitus_id.clone(), membro.firma);
                membri_verificati.insert(
                    membro.tacitus_id.clone(),
                    MembroGruppoOnline {
                        tacitus_id: membro.tacitus_id,
                        nickname: membro.nickname,
                        epoca: membro.epoca,
                    },
                );
            }
            let mut inviti_pendenti = HashMap::with_capacity(gruppo.inviti.len());
            for invito in gruppo.inviti {
                inviti_pendenti.insert(
                    invito.destinatario,
                    InvitoGruppoPendente {
                        nome: invito.nome,
                        creatore_id: invito.creatore_id,
                        creatore_nickname: invito.creatore_nickname,
                        creatore_identity_nickname: invito.creatore_identity_nickname,
                        creatore_chiave_pubblica: invito.creatore_chiave_pubblica,
                        epoca: invito.epoca,
                        firma: invito.firma,
                    },
                );
            }
            let mut revoche = HashMap::with_capacity(gruppo.revoche.len());
            for revoca in gruppo.revoche {
                revoche.insert(revoca.destinatario().clone(), revoca);
            }
            relay.inserisci_gruppo_indicizzato(GruppoAttivo {
                group_id: gruppo.group_id,
                nome: gruppo.nome,
                creatore_id: gruppo.creatore_id,
                creatore_identity_nickname: gruppo.creatore_identity_nickname,
                sessioni_online: HashMap::new(),
                ruoli: gruppo.ruoli,
                firme_membri,
                membri_verificati,
                inviti_pendenti,
                revoche,
            });
        }
        for scioglimento in stato.scioglimenti {
            relay.registra_tombstone_locale(
                scioglimento.group_id,
                scioglimento.creatore_id,
                GruppoScioltoTombstone {
                    firma: scioglimento.firma,
                },
            );
        }
        for (tid, passkey) in stato.passkey {
            relay.passkey_per_identita.insert(tid, passkey);
        }
        for (tid, revoca) in stato.revoche_dispositivi {
            relay
                .revoche_dispositivi
                .entry(tid)
                .or_default()
                .insert(revoca.target_device_id.clone(), revoca);
        }
        for (tid, cert) in stato.dispositivi_collegati {
            let revoked = relay
                .revoche_dispositivi
                .get(&tid)
                .and_then(|map| map.get(&cert.device_id))
                .is_some_and(|rev| rev.epoch >= cert.epoch);
            if !revoked {
                relay
                    .dispositivi_per_identita
                    .entry(tid)
                    .or_default()
                    .insert(
                        cert.device_id.clone(),
                        DispositivoCollegatoRuntime {
                            device_id: cert.device_id,
                            label: cert.label,
                            device_public_key: cert.device_public_key,
                            epoch: cert.epoch,
                        },
                    );
            }
        }
        for bundle in stato.pairing_key_bundles {
            relay.pairing_key_bundles.insert(
                (bundle.tacitus_id, bundle.device_id),
                KeyBundlePendente {
                    key_bundle: bundle.key_bundle,
                    expires_at: bundle.expires_at,
                },
            );
        }
        relay.pulisci_gruppi_dopo_scadenza();
        Ok((relay, scaduti_coda))
    }

    pub(super) fn ora_unix_corrente(&self) -> i64 {
        self.orologio.ora_unix_secondi()
    }

    pub fn conferma_consegne_coda(&self, queue_ids: &[i64]) -> usize {
        let Some(archivio) = self.archivio.as_ref() else {
            return 0;
        };
        match archivio.conferma_consegne_coda(queue_ids) {
            Ok(deleted) => deleted,
            Err(_) => {
                tracing::warn!(evento = "errore_archivio_conferma_coda");
                0
            }
        }
    }

    /// Applies expired group invite cleanup to in-memory groups after storage expiry completes.
    pub fn applica_inviti_scaduti(&mut self, inviti_scaduti: Vec<(GroupId, TacitusId)>) {
        for (gid, target_id) in inviti_scaduti {
            if let Some(gruppo) = self.gruppi.get_mut(&gid) {
                gruppo.inviti_pendenti.remove(&target_id);
            }
            self.sincronizza_indice_gruppo_per_identita(&target_id, &gid);
            self.rimuovi_gruppo_se_inattivo(&gid);
        }
    }

    /// Removes expired pending contact requests from in-memory state.
    pub fn pulisci_richieste_contatto_scadute(&mut self, ora: i64) {
        self.richieste_contatto
            .retain(|_, richiesta| richiesta.scade_il > ora);
    }

    /// Removes expired timestamps and empty sender entries from contact-request rate-limit history.
    pub fn pulisci_cronologia_richieste_scadute(&mut self, ora: i64) {
        let cutoff =
            ora.saturating_sub(crate::domain::relazioni::FINESTRA_RATE_LIMIT_RICHIESTE_SECS);
        self.cronologia_richieste_contatto.retain(|_, cronologia| {
            while cronologia.front().is_some_and(|&ts| ts <= cutoff) {
                cronologia.pop_front();
            }
            !cronologia.is_empty()
        });
    }

    /// Removes expired pairing key bundles from in-memory state.
    pub fn pulisci_pairing_key_bundles_scaduti(&mut self, ora: i64) {
        self.pairing_key_bundles.retain(|_, kb| kb.expires_at > ora);
    }

    /// Removes expired unblock tombstones from in-memory state.
    pub fn pulisci_tombstone_blocchi_scaduti(&mut self, ora: i64) {
        let cutoff = ora
            .checked_sub(crate::domain::relazioni::BLOCK_TOMBSTONE_TTL_SECS)
            .unwrap_or(i64::MIN);
        self.block_tombstones
            .retain(|_, unblocked_at| *unblocked_at > cutoff);
    }

    /// Applies all in-memory TTL expiry sweeps consistently across direct and actor paths.
    pub fn pulisci_scadenze_in_memoria(&mut self, ora: i64) {
        self.pulisci_richieste_contatto_scadute(ora);
        self.pulisci_cronologia_richieste_scadute(ora);
        self.pulisci_tombstone_blocchi_scaduti(ora);
        self.pulisci_pairing_key_bundles_scaduti(ora);
    }

    pub(super) fn alloc_seq(&mut self) -> u64 {
        self.next_seq = self.next_seq.wrapping_add(1);
        self.next_seq
    }

    pub fn pulisci_scadenze_a(&mut self, ora: i64) -> usize {
        self.pulisci_scadenze_in_memoria(ora);
        let Some(archivio) = self.archivio.as_ref() else {
            return 0;
        };
        match archivio.pulisci_scadenze_dettagliato(ora) {
            Ok((scaduti_coda, inviti_scaduti)) => {
                self.applica_inviti_scaduti(inviti_scaduti);
                scaduti_coda
            }
            Err(_) => {
                tracing::warn!(evento = "errore_archivio_pulizia_scadenze");
                0
            }
        }
    }

    pub fn conteggio_coda_offline(&self) -> usize {
        self.archivio
            .as_ref()
            .and_then(|archivio| archivio.conta_coda_offline().ok())
            .unwrap_or(0)
    }

    pub(super) fn aggiorna_cache_meta_identita(&self, meta: MetaIdentita) {
        self.meta_identita_cache
            .borrow_mut()
            .insert(meta.tacitus_id.clone(), meta);
    }

    pub(super) fn leggi_meta_identita_cached(&self, identita: &TacitusId) -> Option<MetaIdentita> {
        if let Some(cached) = self.meta_identita_cache.borrow().get(identita) {
            return Some(cached.clone());
        }
        let archivio = self.archivio.as_ref()?;
        match archivio.leggi_meta_identita(identita) {
            Ok(Some(meta)) => {
                self.meta_identita_cache
                    .borrow_mut()
                    .insert(identita.clone(), meta.clone());
                Some(meta)
            }
            Ok(None) => None,
            Err(_) => {
                tracing::warn!(evento = "errore_archivio_leggi_meta_identita");
                None
            }
        }
    }

    pub(super) fn meta_identita(&self, identita: &TacitusId) -> Option<(String, Vec<String>)> {
        if let Some(runtime) = self.identita.get(identita) {
            return Some((
                runtime.identita.nickname().to_owned(),
                runtime.features.clone(),
            ));
        }
        if let Some(cached) = self.meta_identita_cache.borrow().get(identita) {
            return Some((cached.nickname.clone(), cached.features.clone()));
        }
        let meta = self.leggi_meta_identita_cached(identita)?;
        Some((meta.nickname, meta.features))
    }

    pub(super) fn identita_ha_offline_delivery(&self, identita: &TacitusId) -> bool {
        if let Some(runtime) = self.identita.get(identita) {
            return has_offline_delivery(&runtime.features);
        }
        if let Some(cached) = self.meta_identita_cache.borrow().get(identita) {
            return has_offline_delivery(&cached.features);
        }
        self.leggi_meta_identita_cached(identita)
            .is_some_and(|meta| has_offline_delivery(&meta.features))
    }

    pub(super) fn inserisci_relazione_locale(
        &mut self,
        prima: TacitusId,
        seconda: TacitusId,
        offline_capable: bool,
    ) {
        let relazione = Relazione::new(prima.clone(), seconda.clone());
        self.relazioni.insert(relazione.clone());
        if offline_capable {
            self.relazioni_offline_capable.insert(relazione);
        } else {
            self.relazioni_offline_capable.remove(&relazione);
        }
        self.relazioni_per_identita
            .entry(prima.clone())
            .or_default()
            .insert(seconda.clone());
        self.relazioni_per_identita
            .entry(seconda)
            .or_default()
            .insert(prima);
    }

    pub(super) fn rimuovi_relazione_locale(&mut self, prima: &TacitusId, seconda: &TacitusId) {
        let relazione = Relazione::new(prima.clone(), seconda.clone());
        self.relazioni.remove(&relazione);
        self.relazioni_offline_capable.remove(&relazione);
        if let Some(peers) = self.relazioni_per_identita.get_mut(prima) {
            peers.remove(seconda);
            if peers.is_empty() {
                self.relazioni_per_identita.remove(prima);
            }
        }
        if let Some(peers) = self.relazioni_per_identita.get_mut(seconda) {
            peers.remove(prima);
            if peers.is_empty() {
                self.relazioni_per_identita.remove(seconda);
            }
        }
    }

    pub(super) fn declassa_relazioni_offline_locali(&mut self, identita: &TacitusId) {
        let peers: Vec<TacitusId> = self
            .relazioni_per_identita
            .get(identita)
            .map(|set| set.iter().cloned().collect())
            .unwrap_or_default();
        for peer in peers {
            self.relazioni_offline_capable
                .remove(&Relazione::new(identita.clone(), peer));
        }
    }

    fn gruppo_associa_identita(gruppo: &GruppoAttivo, identita: &TacitusId) -> bool {
        gruppo.creatore_id == *identita
            || gruppo.membri_verificati.contains_key(identita)
            || gruppo.sessioni_online.contains_key(identita)
            || gruppo.inviti_pendenti.contains_key(identita)
    }

    fn inserisci_gruppo_indicizzato(&mut self, gruppo: GruppoAttivo) {
        let gid = gruppo.group_id.clone();
        self.gruppi_per_identita
            .entry(gruppo.creatore_id.clone())
            .or_default()
            .insert(gid.clone());
        for member_id in gruppo.membri_verificati.keys() {
            self.gruppi_per_identita
                .entry(member_id.clone())
                .or_default()
                .insert(gid.clone());
        }
        for online_id in gruppo.sessioni_online.keys() {
            self.gruppi_per_identita
                .entry(online_id.clone())
                .or_default()
                .insert(gid.clone());
        }
        for invitee_id in gruppo.inviti_pendenti.keys() {
            self.gruppi_per_identita
                .entry(invitee_id.clone())
                .or_default()
                .insert(gid.clone());
        }
        self.gruppi.insert(gid, gruppo);
    }

    pub(super) fn sincronizza_indice_gruppo_per_identita(
        &mut self,
        identita: &TacitusId,
        group_id: &GroupId,
    ) {
        let associata = self
            .gruppi
            .get(group_id)
            .is_some_and(|gruppo| Self::gruppo_associa_identita(gruppo, identita));
        if associata {
            self.gruppi_per_identita
                .entry(identita.clone())
                .or_default()
                .insert(group_id.clone());
        } else if let Some(gruppi) = self.gruppi_per_identita.get_mut(identita) {
            gruppi.remove(group_id);
            if gruppi.is_empty() {
                self.gruppi_per_identita.remove(identita);
            }
        }
    }

    fn rimuovi_gruppo_e_indici(&mut self, group_id: &GroupId) -> Option<GruppoAttivo> {
        self.chiamate_gruppo.remove(group_id);
        let gruppo = self.gruppi.remove(group_id)?;
        let mut identita_toccate = HashSet::new();
        identita_toccate.insert(gruppo.creatore_id.clone());
        identita_toccate.extend(gruppo.membri_verificati.keys().cloned());
        identita_toccate.extend(gruppo.sessioni_online.keys().cloned());
        identita_toccate.extend(gruppo.inviti_pendenti.keys().cloned());
        for id in identita_toccate {
            if let Some(gruppi) = self.gruppi_per_identita.get_mut(&id) {
                gruppi.remove(group_id);
                if gruppi.is_empty() {
                    self.gruppi_per_identita.remove(&id);
                }
            }
        }
        Some(gruppo)
    }

    pub(super) fn puo_accodare_tra(&self, mittente: &TacitusId, destinatario: &TacitusId) -> bool {
        self.archivio.is_some()
            && !self.esiste_blocco(mittente, destinatario)
            && self.identita_ha_offline_delivery(mittente)
            && self.identita_ha_offline_delivery(destinatario)
    }

    pub(super) fn puo_accodare_invito_offline(
        &self,
        creatore: &TacitusId,
        destinatario: &TacitusId,
    ) -> bool {
        if self.archivio.is_none()
            || self.esiste_blocco(creatore, destinatario)
            || !self.identita_ha_offline_delivery(creatore)
        {
            return false;
        }
        if let Some(runtime) = self.identita.get(destinatario) {
            return has_offline_delivery(&runtime.features);
        }
        if let Some(cached) = self.meta_identita_cache.borrow().get(destinatario) {
            return has_offline_delivery(&cached.features);
        }
        match self.leggi_meta_identita_cached(destinatario) {
            Some(meta) => has_offline_delivery(&meta.features),
            None => true,
        }
    }

    pub(super) fn accoda_evento_offline(
        &mut self,
        richiesta: RichiestaAccodamentoOffline<'_>,
        eventi: &mut Vec<EventoRelay>,
        esito_coda: &mut EsitoCodaRelay,
    ) -> Result<(), ErroreRelay> {
        let Some(archivio) = self.archivio.as_ref() else {
            return Err(ErroreRelay::ContattoNonDisponibile);
        };
        match archivio.accoda_offline_dispositivo(
            richiesta.destinatario,
            richiesta.target_device_id,
            richiesta.evento,
            richiesta.ora,
        ) {
            Ok(EsitoAccodamentoOffline::Accodato {
                scaduti_rimossi, ..
            }) => {
                if scaduti_rimossi > 0 {
                    esito_coda.expired += scaduti_rimossi as u64;
                }
                esito_coda.enqueued += 1;
                esito_coda.queue_changed = true;
                if richiesta.notifica_push {
                    eventi.push(EventoRelay::ElementoAccodatoOffline {
                        destinatario: richiesta.destinatario.clone(),
                    });
                }
                Ok(())
            }
            Ok(EsitoAccodamentoOffline::CodaPiena { scaduti_rimossi }) => {
                if scaduti_rimossi > 0 {
                    esito_coda.expired += scaduti_rimossi as u64;
                    esito_coda.queue_changed = true;
                }
                esito_coda.rejected_full += 1;
                Err(ErroreRelay::CodaOfflinePiena)
            }
            Ok(EsitoAccodamentoOffline::PayloadTroppoGrande) => {
                Err(ErroreRelay::PayloadTroppoGrande)
            }
            Err(_) => {
                tracing::warn!(evento = "errore_archivio_accoda_offline");
                Err(ErroreRelay::ServizioNonDisponibile)
            }
        }
    }

    fn conserva_intento(&mut self, da: TacitusId, verso: TacitusId) -> Result<(), ErroreRelay> {
        let intento = IntentoDiContatto::new(da.clone(), verso);
        let richieste_uscenti = self
            .richieste_contatto
            .keys()
            .filter(|(from, _)| from == &da)
            .count();
        if !self.intenti.contains(&intento)
            && self.intenti.iter().filter(|i| i.da == da).count() + richieste_uscenti >= 5
        {
            return Err(ErroreRelay::TroppiIntenti);
        }
        self.intenti.insert(intento);
        Ok(())
    }

    pub fn snapshot_stato(&self) -> SnapshotStatoRelay {
        let sessioni_attive = self.identita_per_sessione.len();
        let identita_online = self
            .identita
            .values()
            .filter(|runtime| runtime.online())
            .count();
        let sessioni_in_grazia = self
            .identita
            .values()
            .filter(|runtime| !runtime.online() && runtime.in_grazia.is_some())
            .count();
        let gruppi_attivi = self
            .gruppi
            .values()
            .filter(|gruppo| {
                !gruppo.sessioni_online.is_empty() || !gruppo.inviti_pendenti.is_empty()
            })
            .count();
        let membri_gruppo_online = self
            .gruppi
            .values()
            .map(|gruppo| gruppo.sessioni_online.len())
            .sum();
        let inviti_gruppo_pendenti = self
            .gruppi
            .values()
            .map(|gruppo| gruppo.inviti_pendenti.len())
            .sum();
        SnapshotStatoRelay {
            online_identities: identita_online,
            active_sessions: sessioni_attive,
            grace_period_sessions: sessioni_in_grazia,
            active_relationships: self.relazioni.len(),
            pending_intents: self.intenti.len() + self.richieste_contatto.len(),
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
        let ab = IntentoDiContatto::new(prima.clone(), seconda.clone());
        let ba = IntentoDiContatto::new(seconda.clone(), prima.clone());
        self.intenti.remove(&ab);
        self.intenti.remove(&ba);
        self.intenti_riconnessione.remove(&ab);
        self.intenti_riconnessione.remove(&ba);
    }

    pub(super) fn rimuovi_intenti_uscenti(&mut self, identita: &TacitusId) {
        self.intenti.retain(|intento| &intento.da != identita);
        self.intenti_riconnessione
            .retain(|intento| &intento.da != identita);
    }

    pub(super) fn inserisci_blocco_locale(&mut self, blocco: Blocco) {
        self.blocchi_per_autore
            .entry(blocco.da)
            .or_default()
            .insert(blocco.verso);
    }

    pub(super) fn rimuovi_blocco_locale(&mut self, da: &TacitusId, verso: &TacitusId) -> bool {
        let Some(targets) = self.blocchi_per_autore.get_mut(da) else {
            return false;
        };
        let removed = targets.remove(verso);
        if targets.is_empty() {
            self.blocchi_per_autore.remove(da);
        }
        removed
    }

    pub(super) fn rimuovi_blocchi_autore(&mut self, autore: &TacitusId) {
        self.blocchi_per_autore.remove(autore);
    }

    pub(super) fn esiste_blocco_in_mappa(
        blocchi_per_autore: &HashMap<TacitusId, HashSet<TacitusId>>,
        prima: &TacitusId,
        seconda: &TacitusId,
    ) -> bool {
        blocchi_per_autore
            .get(prima)
            .is_some_and(|targets| targets.contains(seconda))
            || blocchi_per_autore
                .get(seconda)
                .is_some_and(|targets| targets.contains(prima))
    }

    fn esiste_blocco(&self, prima: &TacitusId, seconda: &TacitusId) -> bool {
        Self::esiste_blocco_in_mappa(&self.blocchi_per_autore, prima, seconda)
    }

    pub(super) fn blocchi_attivi_identita(&self, identita: &TacitusId) -> Vec<TacitusId> {
        let mut ids: Vec<TacitusId> = self
            .blocchi_per_autore
            .get(identita)
            .map(|targets| targets.iter().cloned().collect())
            .unwrap_or_default();
        ids.sort();
        ids
    }

    fn identita_della_sessione(&self, sessione: &SessionId) -> Result<&TacitusId, ErroreRelay> {
        self.identita_per_sessione
            .get(sessione)
            .ok_or(ErroreRelay::AutenticazioneFallita)
    }

    fn identita_online(&self, identita: &TacitusId) -> bool {
        self.identita
            .get(identita)
            .is_some_and(IdentitaRegistrata::online)
    }

    fn dispositivi_online_identita(&self, identita: &TacitusId) -> Vec<DeviceId> {
        self.identita
            .get(identita)
            .map(IdentitaRegistrata::device_ids_ordinati)
            .unwrap_or_default()
    }

    fn sessione_attiva(&self, identita: &TacitusId) -> Result<&SessionId, ErroreRelay> {
        self.identita
            .get(identita)
            .and_then(IdentitaRegistrata::sessione_piu_recente)
            .ok_or(ErroreRelay::ContattoNonDisponibile)
    }

    fn sessione_dispositivo_attiva(
        &self,
        identita: &TacitusId,
        device_id: &DeviceId,
    ) -> Result<&SessionId, ErroreRelay> {
        self.identita
            .get(identita)
            .and_then(|runtime| runtime.connessioni.get(device_id))
            .map(|s| &s.sessione)
            .ok_or(ErroreRelay::ContattoNonDisponibile)
    }

    pub(super) fn notifica_sessioni_identita(
        &self,
        identita: &TacitusId,
        evento: EventoSessione,
        eventi: &mut Vec<EventoRelay>,
    ) {
        for sessione in self.tutte_sessioni_attive_identita(identita) {
            eventi.push(EventoRelay::Consegna {
                sessione,
                evento: evento.clone(),
            });
        }
    }

    pub(super) fn notifica_altre_sessioni_identita(
        &self,
        identita: &TacitusId,
        sessione_esclusa: &SessionId,
        evento: EventoSessione,
        eventi: &mut Vec<EventoRelay>,
    ) {
        for attiva in self.tutte_sessioni_attive_identita(identita) {
            if attiva != *sessione_esclusa {
                eventi.push(EventoRelay::Consegna {
                    sessione: attiva,
                    evento: evento.clone(),
                });
            }
        }
    }
}

#[cfg(test)]
mod tests;
