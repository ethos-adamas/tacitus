mod chiamate;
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
        dispositivi::{DeviceId, PasskeyIdentita, RevocaDispositivo},
        gruppi::{GroupId, MembroGruppoOnline, NomeGruppo, RevocaGruppo},
        identita::{IdentitaAutenticata, TacitusId},
        relazioni::{Blocco, IntentoDiContatto, Relazione},
        sessioni::{Presenza, SessionId, has_offline_delivery},
    },
};

use self::{
    chiamate::{
        ComandoAccettaChiamata, ComandoChiudiChiamata, ComandoIceChiamata, ComandoInvitaChiamata,
        ComandoSegnaleChiamataGruppo, ComandoStatoMediaChiamata,
    },
    dispositivi::DispositivoCollegatoRuntime,
    gruppi::{
        ComandoInstradamentoPairwiseGruppo, ComandoInvioInvitoGruppo, ComandoRimozioneMembroGruppo,
        ComandoUnioneGruppo,
    },
    relazioni::ComandoInstradamento,
};

use super::{ComandoRelay, ErroreRelay, EventoRelay, EventoSessione};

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
            let mut membri_verificati = HashMap::with_capacity(gruppo.membri.len());
            for membro in gruppo.membri {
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

    pub fn esegui(&mut self, comando: ComandoRelay) -> Result<Vec<EventoRelay>, ErroreRelay> {
        self.esegui_con_dettagli(comando).0
    }

    pub fn esegui_con_esito(
        &mut self,
        comando: ComandoRelay,
    ) -> (
        Result<Vec<EventoRelay>, ErroreRelay>,
        Option<EsitoRiconnessioni>,
    ) {
        let (risultato, riconnessioni, _) = self.esegui_con_dettagli(comando);
        (risultato, riconnessioni)
    }

    pub fn esegui_con_dettagli(
        &mut self,
        comando: ComandoRelay,
    ) -> (
        Result<Vec<EventoRelay>, ErroreRelay>,
        Option<EsitoRiconnessioni>,
        EsitoCodaRelay,
    ) {
        let mut esito_coda = EsitoCodaRelay::default();
        if let ComandoRelay::SincronizzaRiconnessioni {
            sessione,
            richiesta,
            contatti,
        } = comando
        {
            let (risultato, riconnessioni) =
                self.sincronizza_riconnessioni_con_esito(&sessione, richiesta, contatti);
            return (risultato, riconnessioni, esito_coda);
        }
        let risultato = match comando {
            ComandoRelay::Disconnetti { sessione } => self.disconnetti(&sessione),
            ComandoRelay::ScadenzaSessione { identita, sessione } => {
                Ok(self.scadenza_sessione(&identita, &sessione, &mut esito_coda))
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
            ComandoRelay::InviaRichiestaContatto {
                sessione,
                richiesta,
                destinatario,
                pow_nonce,
            } => self.invia_richiesta_contatto(&sessione, richiesta, destinatario, pow_nonce),
            ComandoRelay::AnnullaRichiestaContatto {
                sessione,
                richiesta,
                destinatario,
            } => self.annulla_richiesta_contatto(&sessione, richiesta, destinatario),
            ComandoRelay::RispondiRichiestaContatto {
                sessione,
                richiesta,
                mittente_richiesta,
                azione,
            } => self.rispondi_richiesta_contatto(
                &sessione,
                richiesta,
                mittente_richiesta,
                azione,
                &mut esito_coda,
            ),
            ComandoRelay::RimuoviRelazione {
                sessione,
                richiesta,
                destinatario,
            } => self.rimuovi_relazione(&sessione, richiesta, destinatario),
            ComandoRelay::Blocca {
                sessione,
                richiesta,
                destinatario,
            } => self.blocca(&sessione, richiesta, destinatario, &mut esito_coda),
            ComandoRelay::Sblocca {
                sessione,
                richiesta,
                destinatario,
            } => self.sblocca(&sessione, richiesta, destinatario),
            ComandoRelay::Instrada {
                sessione,
                richiesta,
                destinatario,
                destinatario_device_id,
                tipo,
                corpo,
            } => self.instrada(
                ComandoInstradamento {
                    sessione,
                    richiesta,
                    destinatario,
                    destinatario_device_id,
                    tipo,
                    corpo,
                },
                &mut esito_coda,
            ),
            ComandoRelay::UniscitiAlGruppo {
                sessione,
                richiesta,
                group_id,
                nome,
                creatore_id,
                creatore_nickname,
                creatore_identity_nickname,
                creatore_chiave_pubblica,
                epoca,
                firma,
                revoche,
            } => self.unisciti_al_gruppo(
                ComandoUnioneGruppo {
                    sessione,
                    richiesta,
                    group_id,
                    nome,
                    creatore_id,
                    creatore_nickname,
                    creatore_identity_nickname,
                    creatore_chiave_pubblica,
                    epoca,
                    firma,
                    revoche,
                },
                &mut esito_coda,
            ),
            ComandoRelay::InviaInvitoGruppo {
                sessione,
                richiesta,
                group_id,
                nome,
                destinatario,
                creatore_nickname,
                creatore_identity_nickname,
                creatore_chiave_pubblica,
                epoca,
                firma,
            } => self.invia_invito_gruppo(
                ComandoInvioInvitoGruppo {
                    sessione,
                    richiesta,
                    group_id,
                    nome,
                    destinatario,
                    creatore_nickname,
                    creatore_identity_nickname,
                    creatore_chiave_pubblica,
                    epoca,
                    firma,
                },
                &mut esito_coda,
            ),
            ComandoRelay::AnnullaInvitoGruppo {
                sessione,
                richiesta,
                group_id,
                destinatario,
            } => self.annulla_invito_gruppo(
                &sessione,
                richiesta,
                group_id,
                destinatario,
                &mut esito_coda,
            ),
            ComandoRelay::RispondiInvitoGruppo {
                sessione,
                richiesta,
                group_id,
                accettato,
            } => self.rispondi_invito_gruppo(
                &sessione,
                richiesta,
                group_id,
                accettato,
                &mut esito_coda,
            ),
            ComandoRelay::RimuoviMembroGruppo {
                sessione,
                richiesta,
                group_id,
                destinatario,
                epoca,
                firma,
            } => self.rimuovi_membro_gruppo(
                ComandoRimozioneMembroGruppo {
                    sessione,
                    richiesta,
                    group_id,
                    destinatario,
                    epoca,
                    firma,
                },
                &mut esito_coda,
            ),
            ComandoRelay::EliminaGruppo {
                sessione,
                richiesta,
                group_id,
                firma,
            } => self.elimina_gruppo(&sessione, richiesta, group_id, firma, &mut esito_coda),
            ComandoRelay::AbbandonaGruppo {
                sessione,
                richiesta,
                group_id,
            } => self.abbandona_gruppo(&sessione, richiesta, group_id, &mut esito_coda),
            ComandoRelay::InstradaPairwiseGruppo {
                sessione,
                richiesta,
                group_id,
                destinatario,
                destinatario_device_id,
                tipo,
                corpo,
            } => self.instrada_pairwise_gruppo(
                ComandoInstradamentoPairwiseGruppo {
                    sessione,
                    richiesta,
                    group_id,
                    destinatario,
                    destinatario_device_id,
                    tipo,
                    corpo,
                },
                &mut esito_coda,
            ),
            ComandoRelay::InstradaMessaggioGruppo {
                sessione,
                richiesta,
                group_id,
                corpo,
            } => self.instrada_messaggio_gruppo(
                sessione,
                richiesta,
                group_id,
                corpo,
                &mut esito_coda,
            ),
            ComandoRelay::RegistraPasskey {
                sessione,
                richiesta,
                passkey,
            } => self.registra_passkey(&sessione, richiesta, passkey),
            ComandoRelay::AutorizzaDispositivo {
                sessione,
                richiesta,
                certificato,
                key_bundle,
            } => self.autorizza_dispositivo(&sessione, richiesta, certificato, key_bundle),
            ComandoRelay::RevocaDispositivo {
                sessione,
                richiesta,
                revoca,
            } => self.revoca_dispositivo(&sessione, richiesta, revoca),
            ComandoRelay::ElencaDispositivi {
                sessione,
                richiesta,
            } => self.elenca_dispositivi(&sessione, richiesta),
            ComandoRelay::InstradaSyncDispositivo {
                sessione,
                richiesta,
                destinatario_device_id,
                tipo,
                corpo,
            } => self.instrada_sync_dispositivo(
                &sessione,
                richiesta,
                destinatario_device_id,
                tipo,
                corpo,
                &mut esito_coda,
            ),
            ComandoRelay::AggiornaNickname {
                sessione,
                richiesta,
                nickname,
                updated_at,
                firma,
            } => self.aggiorna_nickname(&sessione, richiesta, nickname, updated_at, firma),
            ComandoRelay::InvitaChiamata {
                sessione,
                richiesta,
                destinatario,
                call_id,
                video,
                corpo,
            } => self.invita_chiamata(ComandoInvitaChiamata {
                sessione,
                richiesta,
                destinatario,
                call_id,
                video,
                corpo,
            }),
            ComandoRelay::AccettaChiamata {
                sessione,
                richiesta,
                destinatario,
                destinatario_device_id,
                call_id,
                video,
                corpo,
            } => self.accetta_chiamata(ComandoAccettaChiamata {
                sessione,
                richiesta,
                destinatario,
                destinatario_device_id,
                call_id,
                video,
                corpo,
            }),
            ComandoRelay::InviaIceChiamata {
                sessione,
                richiesta,
                destinatario,
                destinatario_device_id,
                call_id,
                corpo,
            } => self.invia_ice_chiamata(ComandoIceChiamata {
                sessione,
                richiesta,
                destinatario,
                destinatario_device_id,
                call_id,
                corpo,
            }),
            ComandoRelay::ChiudiChiamata {
                sessione,
                richiesta,
                destinatario,
                destinatario_device_id,
                call_id,
                motivo,
            } => self.chiudi_chiamata(ComandoChiudiChiamata {
                sessione,
                richiesta,
                destinatario,
                destinatario_device_id,
                call_id,
                motivo,
            }),
            ComandoRelay::AggiornaStatoMediaChiamata {
                sessione,
                richiesta,
                destinatario,
                destinatario_device_id,
                call_id,
                corpo,
            } => self.aggiorna_stato_media_chiamata(ComandoStatoMediaChiamata {
                sessione,
                richiesta,
                destinatario,
                destinatario_device_id,
                call_id,
                corpo,
            }),
            ComandoRelay::UniscitiChiamataGruppo {
                sessione,
                richiesta,
                group_id,
                video,
            } => self.unisciti_chiamata_gruppo(&sessione, richiesta, group_id, video),
            ComandoRelay::LasciaChiamataGruppo {
                sessione,
                richiesta,
                group_id,
            } => self.lascia_chiamata_gruppo(&sessione, richiesta, group_id),
            ComandoRelay::SegnalaChiamataGruppo {
                sessione,
                richiesta,
                group_id,
                destinatario,
                destinatario_device_id,
                tipo,
                corpo,
            } => self.segnala_chiamata_gruppo(ComandoSegnaleChiamataGruppo {
                sessione,
                richiesta,
                group_id,
                destinatario,
                destinatario_device_id,
                tipo,
                corpo,
            }),
        };
        (risultato, None, esito_coda)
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
}

#[cfg(test)]
mod tests {
    use p256::ecdsa::{Signature, SigningKey, signature::Signer};
    use tacitus_protocol::{
        CONTACT_REQUEST_POW_BITS, IdentityDocument, device_certificate_payload, generate_device_id,
        parse_device_id, solve_contact_request_pow,
    };

    use super::*;
    use crate::domain::{
        dispositivi::{CertificatoDispositivo, FirmaAutorizzazione, PAIRING_KEY_BUNDLE_TTL_SECS},
        identita::Nickname,
        relay::RichiestaId,
        relazioni::FINESTRA_RATE_LIMIT_RICHIESTE_SECS,
    };

    #[test]
    fn pulizia_periodica_rimuove_pairing_key_bundles_e_cronologia_richieste_scadute() {
        // Given: an authenticated identity with a pending pairing key bundle and contact request rate-limit history
        let mut relay = Relay::default();
        let alice_sk = SigningKey::from_bytes((&[11_u8; 32]).into()).unwrap();
        let alice_pk = alice_sk
            .verifying_key()
            .to_sec1_point(false)
            .as_bytes()
            .to_vec();
        let alice_doc = IdentityDocument::new("alice", alice_pk.clone()).unwrap();
        let alice_tid = TacitusId::from_bytes(*alice_doc.id());
        let alice_id =
            IdentitaAutenticata::new(alice_tid.clone(), "alice".to_owned(), alice_pk).unwrap();
        let dev1 = DeviceId::parse(&generate_device_id().unwrap()).unwrap();
        let session = SessionId::new("sess-alice").unwrap();
        relay
            .registra_con_dettagli_dispositivo(
                alice_id,
                session.clone(),
                dev1,
                Some("Desktop".to_owned()),
                Vec::new(),
                vec!["offline_delivery".to_owned()],
            )
            .0
            .unwrap();

        let dev2_str = generate_device_id().unwrap();
        let dev2 = DeviceId::parse(&dev2_str).unwrap();
        let dev2_bytes = parse_device_id(&dev2_str).unwrap();
        let dev2_sk = SigningKey::from_bytes((&[12_u8; 32]).into()).unwrap();
        let dev2_pk = dev2_sk
            .verifying_key()
            .to_sec1_point(false)
            .as_bytes()
            .to_vec();
        let cert_sig: Signature = alice_sk.sign(
            &device_certificate_payload(alice_doc.id(), &dev2_bytes, &dev2_pk, "Phone", 1).unwrap(),
        );
        relay
            .esegui(ComandoRelay::AutorizzaDispositivo {
                sessione: session.clone(),
                richiesta: RichiestaId::new("req-auth-dev2").unwrap(),
                certificato: CertificatoDispositivo {
                    device_id: dev2,
                    label: "Phone".to_owned(),
                    device_public_key: dev2_pk,
                    epoch: 1,
                    autorizzazione: FirmaAutorizzazione::diretta(cert_sig.to_bytes().to_vec())
                        .unwrap(),
                },
                key_bundle: Some("opaque-key-bundle".to_owned()),
            })
            .unwrap();

        let bob_tid = TacitusId::from_bytes([22_u8; 16]);
        let pow_nonce = u64::from(
            solve_contact_request_pow(
                &alice_tid.to_bytes(),
                &bob_tid.to_bytes(),
                CONTACT_REQUEST_POW_BITS,
            )
            .unwrap(),
        );
        relay
            .esegui(ComandoRelay::InviaRichiestaContatto {
                sessione: session,
                richiesta: RichiestaId::new("req-contact").unwrap(),
                destinatario: bob_tid,
                pow_nonce,
            })
            .unwrap();
        assert_eq!(relay.pairing_key_bundles.len(), 1);
        assert_eq!(relay.cronologia_richieste_contatto.len(), 1);

        // When: periodic expiry sweep runs after both TTL windows have elapsed
        let futuro = relay.ora_unix_corrente()
            + PAIRING_KEY_BUNDLE_TTL_SECS.max(FINESTRA_RATE_LIMIT_RICHIESTE_SECS)
            + 10;
        relay.pulisci_scadenze_a(futuro);

        // Then: both expired pairing_key_bundles and empty cronologia_richieste_contatto entries are evicted
        assert!(relay.pairing_key_bundles.is_empty());
        assert!(relay.cronologia_richieste_contatto.is_empty());
    }

    #[test]
    fn scadenze_ttl_deterministiche_con_orologio_fisso_senza_sleep() {
        use crate::application::ports::orologio::OrologioFisso;
        use crate::domain::relazioni::{BLOCK_TOMBSTONE_TTL_SECS, CONTACT_REQUEST_TTL_SECS};

        // Given: a Relay backed by CountingArchivio and a fixed deterministic clock pinned at t0
        let t0 = 1_700_000_000_i64;
        let orologio = Arc::new(OrologioFisso::new(t0));
        let shared_state = Arc::new(std::sync::Mutex::new(InMemoryArchivioState::default()));
        let archivio = Arc::new(CountingArchivio::new_shared(Arc::clone(&shared_state)));
        let (mut relay, _) = Relay::con_archivio_e_orologio(archivio, orologio.clone()).unwrap();

        let (alice_sk, alice_doc, alice_id) = make_identity(61, "alice");
        let (_bob_sk, _bob_doc, bob_id) = make_identity(62, "bob");
        let dev1 = DeviceId::parse(&generate_device_id().unwrap()).unwrap();
        let session = SessionId::new("sess-clock-alice").unwrap();
        relay
            .registra_con_dettagli_dispositivo(
                alice_id.clone(),
                session.clone(),
                dev1,
                Some("Desktop".to_owned()),
                Vec::new(),
                vec!["offline_delivery".to_owned()],
            )
            .0
            .unwrap();

        // Authorize dev2 with a pairing key bundle (TTL = 600s) at t0
        let dev2_str = generate_device_id().unwrap();
        let dev2 = DeviceId::parse(&dev2_str).unwrap();
        let dev2_bytes = parse_device_id(&dev2_str).unwrap();
        let dev2_sk = SigningKey::from_bytes((&[63_u8; 32]).into()).unwrap();
        let dev2_pk = dev2_sk
            .verifying_key()
            .to_sec1_point(false)
            .as_bytes()
            .to_vec();
        let cert_sig: Signature = alice_sk.sign(
            &device_certificate_payload(alice_doc.id(), &dev2_bytes, &dev2_pk, "Phone", 1).unwrap(),
        );
        relay
            .esegui(ComandoRelay::AutorizzaDispositivo {
                sessione: session.clone(),
                richiesta: RichiestaId::new("req-auth-clock").unwrap(),
                certificato: CertificatoDispositivo {
                    device_id: dev2.clone(),
                    label: "Phone".to_owned(),
                    device_public_key: dev2_pk,
                    epoch: 1,
                    autorizzazione: FirmaAutorizzazione::diretta(cert_sig.to_bytes().to_vec())
                        .unwrap(),
                },
                key_bundle: Some("deterministic-bundle".to_owned()),
            })
            .unwrap();

        // Send a contact request (TTL = 7 days) at t0
        let pow_nonce = u64::from(
            solve_contact_request_pow(
                &alice_id.tacitus_id().to_bytes(),
                &bob_id.tacitus_id().to_bytes(),
                CONTACT_REQUEST_POW_BITS,
            )
            .unwrap(),
        );
        relay
            .esegui(ComandoRelay::InviaRichiestaContatto {
                sessione: session.clone(),
                richiesta: RichiestaId::new("req-cr-clock").unwrap(),
                destinatario: bob_id.tacitus_id().clone(),
                pow_nonce,
            })
            .unwrap();

        // Block and unblock Carol to create a block tombstone (TTL = 30 days) at t0
        let carol_tid = TacitusId::from_bytes([64_u8; 16]);
        relay
            .esegui(ComandoRelay::Blocca {
                sessione: session.clone(),
                richiesta: RichiestaId::new("req-blk-clock").unwrap(),
                destinatario: carol_tid.clone(),
            })
            .unwrap();
        relay
            .esegui(ComandoRelay::Sblocca {
                sessione: session,
                richiesta: RichiestaId::new("req-unblk-clock").unwrap(),
                destinatario: carol_tid,
            })
            .unwrap();

        assert_eq!(relay.pairing_key_bundles.len(), 1);
        assert_eq!(relay.richieste_contatto.len(), 1);
        assert_eq!(relay.block_tombstones.len(), 1);

        // When: advancing deterministic clock to t0 + PAIRING_KEY_BUNDLE_TTL_SECS - 1 (still valid)
        orologio.avanza(PAIRING_KEY_BUNDLE_TTL_SECS - 1);
        relay.pulisci_scadenze_in_memoria(relay.ora_unix_corrente());

        // Then: all three records remain alive right before the shortest TTL boundary
        assert_eq!(relay.pairing_key_bundles.len(), 1);
        assert_eq!(relay.richieste_contatto.len(), 1);
        assert_eq!(relay.block_tombstones.len(), 1);

        // When: advancing 1 more second past PAIRING_KEY_BUNDLE_TTL_SECS (without sleeping!)
        orologio.avanza(1);
        relay.pulisci_scadenze_in_memoria(relay.ora_unix_corrente());

        // Then: pairing key bundle expires while 7-day contact request & 30-day tombstone stay intact
        assert!(relay.pairing_key_bundles.is_empty());
        assert_eq!(relay.richieste_contatto.len(), 1);
        assert_eq!(relay.block_tombstones.len(), 1);

        // When: advancing past CONTACT_REQUEST_TTL_SECS (7 days)
        orologio.imposta(t0 + CONTACT_REQUEST_TTL_SECS);
        relay.pulisci_scadenze_in_memoria(relay.ora_unix_corrente());

        // Then: contact request and rate-limit history expire while 30-day block tombstone survives
        assert!(relay.richieste_contatto.is_empty());
        assert!(relay.cronologia_richieste_contatto.is_empty());
        assert_eq!(relay.block_tombstones.len(), 1);

        // When: advancing past BLOCK_TOMBSTONE_TTL_SECS (30 days)
        orologio.imposta(t0 + BLOCK_TOMBSTONE_TTL_SECS);
        relay.pulisci_scadenze_in_memoria(relay.ora_unix_corrente());

        // Then: block tombstone is also cleanly purged
        assert!(relay.block_tombstones.is_empty());
    }

    fn verifica_invarianti_indici(relay: &Relay) {
        let mut attese_relazioni: HashMap<TacitusId, HashSet<TacitusId>> = HashMap::new();
        for rel in &relay.relazioni {
            let mut ids: Vec<&TacitusId> = relay
                .relazioni_per_identita
                .keys()
                .filter(|id| rel.contiene(id))
                .collect();
            ids.sort();
            assert_eq!(
                ids.len(),
                2,
                "every relationship must be indexed for both endpoints"
            );
            let a = ids[0].clone();
            let b = ids[1].clone();
            attese_relazioni
                .entry(a.clone())
                .or_default()
                .insert(b.clone());
            attese_relazioni.entry(b).or_default().insert(a);
        }
        assert_eq!(
            relay.relazioni_per_identita, attese_relazioni,
            "relazioni_per_identita diverged from relazioni"
        );
        assert!(
            relay
                .relazioni_per_identita
                .values()
                .all(|peers| !peers.is_empty()),
            "relazioni_per_identita must not keep empty sets"
        );

        let mut attesi_gruppi: HashMap<TacitusId, HashSet<GroupId>> = HashMap::new();
        for (gid, gruppo) in &relay.gruppi {
            attesi_gruppi
                .entry(gruppo.creatore_id.clone())
                .or_default()
                .insert(gid.clone());
            for id in gruppo.membri_verificati.keys() {
                attesi_gruppi
                    .entry(id.clone())
                    .or_default()
                    .insert(gid.clone());
            }
            for id in gruppo.sessioni_online.keys() {
                attesi_gruppi
                    .entry(id.clone())
                    .or_default()
                    .insert(gid.clone());
            }
            for id in gruppo.inviti_pendenti.keys() {
                attesi_gruppi
                    .entry(id.clone())
                    .or_default()
                    .insert(gid.clone());
            }
        }
        assert_eq!(
            relay.gruppi_per_identita, attesi_gruppi,
            "gruppi_per_identita diverged from gruppi"
        );
        assert!(
            relay
                .gruppi_per_identita
                .values()
                .all(|groups| !groups.is_empty()),
            "gruppi_per_identita must not keep empty sets"
        );
        assert!(
            relay
                .blocchi_per_autore
                .values()
                .all(|targets| !targets.is_empty()),
            "blocchi_per_autore must not keep empty sets"
        );
    }

    #[derive(Default)]
    struct InMemoryArchivioState {
        meta_identita: HashMap<TacitusId, MetaIdentita>,
        blocchi: HashSet<Blocco>,
        relazioni: HashMap<(TacitusId, TacitusId), bool>,
        gruppi: HashMap<GroupId, crate::application::ports::archivio_relay::GruppoPersistito>,
        scioglimenti: HashMap<
            (GroupId, TacitusId),
            crate::application::ports::archivio_relay::ScioglimentoGruppoPersistito,
        >,
        next_queue_id: i64,
    }

    #[derive(Default)]
    struct CountingArchivio {
        state: Arc<std::sync::Mutex<InMemoryArchivioState>>,
        meta_reads: std::sync::atomic::AtomicUsize,
        single_enqueues: std::sync::atomic::AtomicUsize,
        batch_enqueues: std::sync::atomic::AtomicUsize,
        batch_recipients: std::sync::atomic::AtomicUsize,
    }

    impl CountingArchivio {
        fn new_shared(state: Arc<std::sync::Mutex<InMemoryArchivioState>>) -> Self {
            Self {
                state,
                meta_reads: std::sync::atomic::AtomicUsize::new(0),
                single_enqueues: std::sync::atomic::AtomicUsize::new(0),
                batch_enqueues: std::sync::atomic::AtomicUsize::new(0),
                batch_recipients: std::sync::atomic::AtomicUsize::new(0),
            }
        }
    }

    impl crate::application::ports::archivio_relay::ArchivioIdentita for CountingArchivio {
        fn salva_meta_identita_completa(
            &self,
            tacitus_id: &TacitusId,
            nickname: &str,
            identity_nickname: &str,
            public_key: &[u8],
            features: &[String],
            _ora: i64,
        ) -> Result<(), ErroreArchivio> {
            let mut state = self.state.lock().unwrap();
            state
                .meta_identita
                .entry(tacitus_id.clone())
                .and_modify(|existing| {
                    if existing.nickname_updated_at == 0 {
                        existing.nickname = nickname.to_owned();
                    }
                    if existing.public_key.is_none() {
                        existing.public_key = Some(public_key.to_vec());
                    }
                    existing.features = features.to_vec();
                })
                .or_insert_with(|| MetaIdentita {
                    tacitus_id: tacitus_id.clone(),
                    nickname: nickname.to_owned(),
                    identity_nickname: identity_nickname.to_owned(),
                    nickname_updated_at: 0,
                    public_key: Some(public_key.to_vec()),
                    features: features.to_vec(),
                });
            Ok(())
        }

        fn aggiorna_nickname_identita(
            &self,
            tacitus_id: &TacitusId,
            nickname: &str,
            updated_at: u64,
            _ora: i64,
        ) -> Result<(), ErroreArchivio> {
            let mut state = self.state.lock().unwrap();
            if let Some(meta) = state.meta_identita.get_mut(tacitus_id) {
                meta.nickname = nickname.to_owned();
                meta.nickname_updated_at = updated_at;
            }
            Ok(())
        }

        fn leggi_meta_identita(
            &self,
            tacitus_id: &TacitusId,
        ) -> Result<Option<MetaIdentita>, ErroreArchivio> {
            self.meta_reads
                .fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            Ok(self
                .state
                .lock()
                .unwrap()
                .meta_identita
                .get(tacitus_id)
                .cloned())
        }
    }

    impl crate::application::ports::archivio_relay::ArchivioRelazioni for CountingArchivio {
        fn unisci_blocchi_attivi(
            &self,
            da: &TacitusId,
            blocchi: &[Blocco],
            _ora: i64,
        ) -> Result<(), ErroreArchivio> {
            let mut state = self.state.lock().unwrap();
            for b in blocchi {
                if &b.da == da {
                    state.blocchi.insert(b.clone());
                }
            }
            Ok(())
        }

        fn aggiungi_blocco(&self, blocco: &Blocco) -> Result<(), ErroreArchivio> {
            self.state.lock().unwrap().blocchi.insert(blocco.clone());
            Ok(())
        }

        fn rimuovi_blocco_con_tombstone(
            &self,
            blocco: &Blocco,
            _ora: i64,
        ) -> Result<(), ErroreArchivio> {
            self.state.lock().unwrap().blocchi.remove(blocco);
            Ok(())
        }

        fn salva_relazione(
            &self,
            prima: &TacitusId,
            seconda: &TacitusId,
            offline_capable: bool,
            _ora: i64,
        ) -> Result<(), ErroreArchivio> {
            let pair = if prima <= seconda {
                (prima.clone(), seconda.clone())
            } else {
                (seconda.clone(), prima.clone())
            };
            self.state
                .lock()
                .unwrap()
                .relazioni
                .insert(pair, offline_capable);
            Ok(())
        }

        fn declassa_relazioni_offline(
            &self,
            identita: &TacitusId,
            _ora: i64,
        ) -> Result<(), ErroreArchivio> {
            let mut state = self.state.lock().unwrap();
            for ((a, b), cap) in &mut state.relazioni {
                if a == identita || b == identita {
                    *cap = false;
                }
            }
            Ok(())
        }

        fn rimuovi_relazione(
            &self,
            prima: &TacitusId,
            seconda: &TacitusId,
        ) -> Result<(), ErroreArchivio> {
            let pair = if prima <= seconda {
                (prima.clone(), seconda.clone())
            } else {
                (seconda.clone(), prima.clone())
            };
            self.state.lock().unwrap().relazioni.remove(&pair);
            Ok(())
        }

        fn salva_richiesta_contatto(
            &self,
            _mittente: &TacitusId,
            _destinatario: &TacitusId,
            _mittente_nickname: &str,
            _ora: i64,
        ) -> Result<(), ErroreArchivio> {
            Ok(())
        }

        fn rimuovi_richiesta_contatto(
            &self,
            _mittente: &TacitusId,
            _destinatario: &TacitusId,
        ) -> Result<(), ErroreArchivio> {
            Ok(())
        }

        fn rimuovi_richieste_contatto_per_coppia(
            &self,
            _prima: &TacitusId,
            _seconda: &TacitusId,
        ) -> Result<(), ErroreArchivio> {
            Ok(())
        }
    }

    impl crate::application::ports::archivio_relay::ArchivioDispositivi for CountingArchivio {
        fn salva_passkey(
            &self,
            _tacitus_id: &TacitusId,
            _passkey: &PasskeyIdentita,
            _ora: i64,
        ) -> Result<(), ErroreArchivio> {
            Ok(())
        }

        fn salva_dispositivo_collegato(
            &self,
            _tacitus_id: &TacitusId,
            _certificato: &CertificatoDispositivo,
            _ora: i64,
        ) -> Result<(), ErroreArchivio> {
            Ok(())
        }

        fn salva_dispositivo_con_pairing_bundle(
            &self,
            _tacitus_id: &TacitusId,
            _certificato: &CertificatoDispositivo,
            _pairing_key_bundle: Option<(&str, i64)>,
            _ora: i64,
        ) -> Result<(), ErroreArchivio> {
            Ok(())
        }

        fn aggiorna_chiave_pubblica_dispositivo(
            &self,
            _tacitus_id: &TacitusId,
            _device_id: &DeviceId,
            _device_public_key: &[u8],
            _ora: i64,
        ) -> Result<(), ErroreArchivio> {
            Ok(())
        }

        fn salva_revoca_dispositivo(
            &self,
            _tacitus_id: &TacitusId,
            _revoca: &RevocaDispositivo,
            _ora: i64,
        ) -> Result<(), ErroreArchivio> {
            Ok(())
        }

        fn salva_pairing_key_bundle(
            &self,
            _tacitus_id: &TacitusId,
            _device_id: &DeviceId,
            _key_bundle: &str,
            _expires_at: i64,
        ) -> Result<(), ErroreArchivio> {
            Ok(())
        }

        fn consuma_pairing_key_bundle(
            &self,
            _tacitus_id: &TacitusId,
            _device_id: &DeviceId,
            _ora: i64,
        ) -> Result<Option<String>, ErroreArchivio> {
            Ok(None)
        }
    }

    impl crate::application::ports::archivio_relay::ArchivioGruppi for CountingArchivio {
        fn salva_gruppo_completo(
            &self,
            group_id: &GroupId,
            nome: &NomeGruppo,
            creatore_id: &TacitusId,
            creatore_identity_nickname: Option<&str>,
            _ora: i64,
        ) -> Result<(), ErroreArchivio> {
            let mut state = self.state.lock().unwrap();
            state
                .gruppi
                .entry(group_id.clone())
                .and_modify(|gruppo| {
                    gruppo.nome = nome.clone();
                    if gruppo.creatore_identity_nickname.is_none() {
                        gruppo.creatore_identity_nickname =
                            creatore_identity_nickname.map(str::to_owned);
                    }
                })
                .or_insert_with(
                    || crate::application::ports::archivio_relay::GruppoPersistito {
                        group_id: group_id.clone(),
                        nome: nome.clone(),
                        creatore_id: creatore_id.clone(),
                        creatore_identity_nickname: creatore_identity_nickname.map(str::to_owned),
                        membri: Vec::new(),
                        inviti: Vec::new(),
                        revoche: Vec::new(),
                    },
                );
            Ok(())
        }

        fn salva_membro_gruppo(
            &self,
            group_id: &GroupId,
            membro: &crate::application::ports::archivio_relay::MembroGruppoPersistito,
            _ora: i64,
        ) -> Result<(), ErroreArchivio> {
            let mut state = self.state.lock().unwrap();
            if let Some(gruppo) = state.gruppi.get_mut(group_id) {
                gruppo.membri.retain(|m| m.tacitus_id != membro.tacitus_id);
                gruppo.membri.push(membro.clone());
            }
            Ok(())
        }

        fn rimuovi_membro_gruppo(
            &self,
            group_id: &GroupId,
            tacitus_id: &TacitusId,
        ) -> Result<(), ErroreArchivio> {
            if let Some(gruppo) = self.state.lock().unwrap().gruppi.get_mut(group_id) {
                gruppo.membri.retain(|m| &m.tacitus_id != tacitus_id);
            }
            Ok(())
        }

        fn salva_invito_gruppo(
            &self,
            invito: &crate::application::ports::archivio_relay::InvitoGruppoPersistito,
            _ora: i64,
        ) -> Result<(), ErroreArchivio> {
            if let Some(gruppo) = self.state.lock().unwrap().gruppi.get_mut(&invito.group_id) {
                gruppo
                    .inviti
                    .retain(|i| i.destinatario != invito.destinatario);
                gruppo.inviti.push(invito.clone());
            }
            Ok(())
        }

        fn rimuovi_invito_gruppo(
            &self,
            group_id: &GroupId,
            destinatario: &TacitusId,
        ) -> Result<(), ErroreArchivio> {
            if let Some(gruppo) = self.state.lock().unwrap().gruppi.get_mut(group_id) {
                gruppo.inviti.retain(|i| &i.destinatario != destinatario);
            }
            Ok(())
        }

        fn salva_revoca_gruppo(
            &self,
            group_id: &GroupId,
            revoca: &RevocaGruppo,
            _ora: i64,
        ) -> Result<(), ErroreArchivio> {
            if let Some(gruppo) = self.state.lock().unwrap().gruppi.get_mut(group_id) {
                gruppo
                    .revoche
                    .retain(|r| r.destinatario() != revoca.destinatario());
                gruppo.revoche.push(revoca.clone());
            }
            Ok(())
        }

        fn rimuovi_gruppo(&self, group_id: &GroupId) -> Result<(), ErroreArchivio> {
            self.state.lock().unwrap().gruppi.remove(group_id);
            Ok(())
        }

        fn salva_scioglimento_gruppo(
            &self,
            group_id: &GroupId,
            creatore_id: &TacitusId,
            firma: &[u8],
            _ora: i64,
        ) -> Result<(), ErroreArchivio> {
            self.state.lock().unwrap().scioglimenti.insert(
                (group_id.clone(), creatore_id.clone()),
                crate::application::ports::archivio_relay::ScioglimentoGruppoPersistito {
                    group_id: group_id.clone(),
                    creatore_id: creatore_id.clone(),
                    firma: firma.to_vec(),
                },
            );
            Ok(())
        }

        fn rimuovi_scioglimento_gruppo(
            &self,
            group_id: &GroupId,
            creatore_id: &TacitusId,
        ) -> Result<(), ErroreArchivio> {
            self.state
                .lock()
                .unwrap()
                .scioglimenti
                .remove(&(group_id.clone(), creatore_id.clone()));
            Ok(())
        }
    }

    impl crate::application::ports::archivio_relay::CodaOffline for CountingArchivio {
        fn accoda_offline_dispositivo(
            &self,
            _destinatario: &TacitusId,
            _target_device_id: Option<&DeviceId>,
            _evento: &EventoSessione,
            _ora: i64,
        ) -> Result<EsitoAccodamentoOffline, ErroreArchivio> {
            self.single_enqueues
                .fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            let mut state = self.state.lock().unwrap();
            state.next_queue_id += 1;
            Ok(EsitoAccodamentoOffline::Accodato {
                id: state.next_queue_id,
                scaduti_rimossi: 0,
            })
        }

        fn accoda_eventi_offline_batch(
            &self,
            destinatari: &[(TacitusId, Option<DeviceId>)],
            _evento: &EventoSessione,
            _ora: i64,
        ) -> Result<Vec<EsitoAccodamentoOffline>, ErroreArchivio> {
            self.batch_enqueues
                .fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            self.batch_recipients
                .fetch_add(destinatari.len(), std::sync::atomic::Ordering::SeqCst);
            let mut state = self.state.lock().unwrap();
            let esiti = destinatari
                .iter()
                .map(|_| {
                    state.next_queue_id += 1;
                    EsitoAccodamentoOffline::Accodato {
                        id: state.next_queue_id,
                        scaduti_rimossi: 0,
                    }
                })
                .collect();
            Ok(esiti)
        }

        fn drena_coda_offline_dispositivo(
            &self,
            _destinatario: &TacitusId,
            _device_id: Option<&DeviceId>,
            _ora: i64,
        ) -> Result<
            (
                Vec<crate::application::ports::archivio_relay::VoceCodaOffline>,
                usize,
            ),
            ErroreArchivio,
        > {
            Ok((Vec::new(), 0))
        }

        fn drena_coda_gruppo_dispositivo(
            &self,
            _destinatario: &TacitusId,
            _device_id: Option<&DeviceId>,
            _group_id: &GroupId,
            _ora: i64,
        ) -> Result<
            (
                Vec<crate::application::ports::archivio_relay::VoceCodaOffline>,
                usize,
            ),
            ErroreArchivio,
        > {
            Ok((Vec::new(), 0))
        }

        fn conferma_consegne_coda(&self, _ids: &[i64]) -> Result<usize, ErroreArchivio> {
            Ok(0)
        }

        fn rimuovi_coda_per_blocco(
            &self,
            _prima: &TacitusId,
            _seconda: &TacitusId,
        ) -> Result<usize, ErroreArchivio> {
            Ok(0)
        }

        fn rimuovi_coda_destinatario(
            &self,
            _destinatario: &TacitusId,
        ) -> Result<usize, ErroreArchivio> {
            Ok(0)
        }

        fn rimuovi_invito_accodato(
            &self,
            _destinatario: &TacitusId,
            _group_id: &GroupId,
        ) -> Result<usize, ErroreArchivio> {
            Ok(0)
        }
    }

    impl crate::application::ports::archivio_relay::ArchivioPush for CountingArchivio {
        fn salva_sottoscrizione_push(
            &self,
            _tacitus_id: &TacitusId,
            _endpoint: &str,
            _p256dh: &str,
            _auth: &str,
            _ora: i64,
        ) -> Result<usize, ErroreArchivio> {
            Ok(0)
        }

        fn rimuovi_sottoscrizione_push(
            &self,
            _tacitus_id: &TacitusId,
            _endpoint: &str,
        ) -> Result<(bool, usize), ErroreArchivio> {
            Ok((false, 0))
        }

        fn rimuovi_sottoscrizione_push_per_endpoint(
            &self,
            _endpoint: &str,
        ) -> Result<(bool, usize), ErroreArchivio> {
            Ok((false, 0))
        }

        fn elenca_sottoscrizioni_push(
            &self,
            _tacitus_id: &TacitusId,
        ) -> Result<
            Vec<crate::application::ports::archivio_relay::PushSubscriptionRecord>,
            ErroreArchivio,
        > {
            Ok(Vec::new())
        }

        fn conta_iscrizioni_push(&self) -> Result<usize, ErroreArchivio> {
            Ok(0)
        }
    }

    impl ArchivioRelay for CountingArchivio {
        fn carica_stato(
            &self,
            _ora: i64,
        ) -> Result<
            (
                crate::application::ports::archivio_relay::StatoPersistitoRelay,
                usize,
            ),
            ErroreArchivio,
        > {
            let state = self.state.lock().unwrap();
            let stato = crate::application::ports::archivio_relay::StatoPersistitoRelay {
                meta_identita: state.meta_identita.values().cloned().collect(),
                blocchi: state.blocchi.iter().cloned().collect(),
                relazioni: state
                    .relazioni
                    .iter()
                    .filter(|(_, offline_capable)| **offline_capable)
                    .map(|((id_a, id_b), offline_capable)| {
                        crate::application::ports::archivio_relay::RelazionePersistita {
                            id_a: id_a.clone(),
                            id_b: id_b.clone(),
                            offline_capable: *offline_capable,
                        }
                    })
                    .collect(),
                gruppi: state.gruppi.values().cloned().collect(),
                scioglimenti: state.scioglimenti.values().cloned().collect(),
                ..Default::default()
            };
            Ok((stato, 0))
        }

        fn pulisci_scadenze_dettagliato(
            &self,
            _ora: i64,
        ) -> Result<(usize, Vec<(GroupId, TacitusId)>), ErroreArchivio> {
            Ok((0, Vec::new()))
        }

        fn conta_coda_offline(&self) -> Result<usize, ErroreArchivio> {
            Ok(0)
        }

        fn persisti_registrazione_identita(
            &self,
            dati: &crate::application::ports::archivio_relay::RegistrazioneIdentitaPersistenza<'_>,
        ) -> Result<(), ErroreArchivio> {
            use crate::application::ports::archivio_relay::{ArchivioIdentita, ArchivioRelazioni};

            self.salva_meta_identita_completa(
                dati.tacitus_id,
                dati.nickname,
                dati.identity_nickname,
                dati.public_key,
                dati.features,
                dati.ora,
            )?;
            self.unisci_blocchi_attivi(dati.tacitus_id, dati.blocchi_attivi, dati.ora)?;
            for altra in dati.relazioni_da_rimuovere {
                self.rimuovi_relazione(dati.tacitus_id, altra)?;
            }
            if dati.declassa_relazioni_offline {
                self.declassa_relazioni_offline(dati.tacitus_id, dati.ora)?;
            }
            Ok(())
        }
    }

    fn make_identity(seed: u8, nick: &str) -> (SigningKey, IdentityDocument, IdentitaAutenticata) {
        let sk = SigningKey::from_bytes((&[seed; 32]).into()).unwrap();
        let pk = sk.verifying_key().to_sec1_point(false).as_bytes().to_vec();
        let doc = IdentityDocument::new(nick, pk.clone()).unwrap();
        let tid = TacitusId::from_bytes(*doc.id());
        let id = IdentitaAutenticata::new(tid, nick.to_owned(), pk).unwrap();
        (sk, doc, id)
    }

    #[test]
    fn reverse_indexes_meta_cache_and_batch_group_enqueue_stay_consistent() {
        use std::sync::atomic::Ordering;
        use tacitus_protocol::{
            generate_group_id, group_dissolve_payload, group_member_payload,
            nickname_update_payload, parse_group_id,
        };

        // Given: an in-memory ArchivioRelay spy with Alice + 3 peers (strictly independent of infrastructure)
        let shared_state = Arc::new(std::sync::Mutex::new(InMemoryArchivioState::default()));
        let spy = Arc::new(CountingArchivio::new_shared(Arc::clone(&shared_state)));
        let (mut relay, _) = Relay::con_archivio(spy.clone()).unwrap();
        let offline_features = vec!["groups".to_owned(), "offline_delivery".to_owned()];

        let (alice_sk, alice_doc, alice_id) = make_identity(41, "alice");
        let (_bob_sk, bob_doc, bob_id) = make_identity(42, "bob");
        let (_carol_sk, carol_doc, carol_id) = make_identity(43, "carol");
        let (_dave_sk, dave_doc, dave_id) = make_identity(44, "dave");

        let s_alice = SessionId::new("s-alice").unwrap();
        let s_bob = SessionId::new("s-bob").unwrap();
        let s_carol = SessionId::new("s-carol").unwrap();
        let s_dave = SessionId::new("s-dave").unwrap();

        relay
            .registra(
                alice_id.clone(),
                s_alice.clone(),
                vec![],
                offline_features.clone(),
            )
            .unwrap();
        relay
            .registra(
                bob_id.clone(),
                s_bob.clone(),
                vec![],
                offline_features.clone(),
            )
            .unwrap();
        relay
            .registra(
                carol_id.clone(),
                s_carol.clone(),
                vec![],
                offline_features.clone(),
            )
            .unwrap();
        relay
            .registra(
                dave_id.clone(),
                s_dave.clone(),
                vec![],
                offline_features.clone(),
            )
            .unwrap();

        // Match Alice <-> Bob and verify reverse relationship index
        relay
            .esegui(ComandoRelay::CreaIntento {
                sessione: s_alice.clone(),
                richiesta: RichiestaId::new("r1").unwrap(),
                destinatario: bob_id.tacitus_id().clone(),
            })
            .unwrap();
        relay
            .esegui(ComandoRelay::CreaIntento {
                sessione: s_bob.clone(),
                richiesta: RichiestaId::new("r2").unwrap(),
                destinatario: alice_id.tacitus_id().clone(),
            })
            .unwrap();
        verifica_invarianti_indici(&relay);

        // Create group, invite Bob/Carol/Dave, have all 3 accept, then disconnect all 3
        let gid_str = generate_group_id().unwrap();
        let gid_bytes = parse_group_id(&gid_str).unwrap();
        let gid = GroupId::from_bytes(gid_bytes);
        let nome = NomeGruppo::parse("PerfTeam").unwrap();
        let alice_sig: Signature = alice_sk.sign(
            &group_member_payload(&gid_bytes, alice_doc.id(), alice_doc.id(), 1, "PerfTeam")
                .unwrap(),
        );
        relay
            .esegui(ComandoRelay::UniscitiAlGruppo {
                sessione: s_alice.clone(),
                richiesta: RichiestaId::new("j-a").unwrap(),
                group_id: gid.clone(),
                nome: nome.clone(),
                creatore_id: alice_id.tacitus_id().clone(),
                creatore_nickname: "alice".to_owned(),
                creatore_identity_nickname: Some("alice".to_owned()),
                creatore_chiave_pubblica: alice_doc.public_key().to_vec(),
                epoca: 1,
                firma: alice_sig.to_bytes().to_vec(),
                revoche: vec![],
            })
            .unwrap();
        verifica_invarianti_indici(&relay);

        for (idx, (doc, id, sess)) in [
            (&bob_doc, &bob_id, &s_bob),
            (&carol_doc, &carol_id, &s_carol),
            (&dave_doc, &dave_id, &s_dave),
        ]
        .into_iter()
        .enumerate()
        {
            let inv_sig: Signature = alice_sk.sign(
                &group_member_payload(&gid_bytes, alice_doc.id(), doc.id(), 1, "PerfTeam").unwrap(),
            );
            relay
                .esegui(ComandoRelay::InviaInvitoGruppo {
                    sessione: s_alice.clone(),
                    richiesta: RichiestaId::new(format!("inv-{idx}")).unwrap(),
                    group_id: gid.clone(),
                    nome: nome.clone(),
                    destinatario: id.tacitus_id().clone(),
                    creatore_nickname: "alice".to_owned(),
                    creatore_identity_nickname: Some("alice".to_owned()),
                    creatore_chiave_pubblica: alice_doc.public_key().to_vec(),
                    epoca: 1,
                    firma: inv_sig.to_bytes().to_vec(),
                })
                .unwrap();
            verifica_invarianti_indici(&relay);
            relay
                .esegui(ComandoRelay::RispondiInvitoGruppo {
                    sessione: sess.clone(),
                    richiesta: RichiestaId::new(format!("acc-{idx}")).unwrap(),
                    group_id: gid.clone(),
                    accettato: true,
                })
                .unwrap();
            verifica_invarianti_indici(&relay);
            relay
                .esegui(ComandoRelay::Disconnetti {
                    sessione: sess.clone(),
                })
                .unwrap();
            verifica_invarianti_indici(&relay);
        }

        // Restart relay from shared in-memory state so meta_identita_cache is hydrated from carica_stato
        let spy_restarted = Arc::new(CountingArchivio::new_shared(shared_state));
        let (mut relay, _) = Relay::con_archivio(spy_restarted.clone()).unwrap();
        verifica_invarianti_indici(&relay);

        let s_alice_2 = SessionId::new("s-alice-2").unwrap();
        relay
            .registra(
                alice_id.clone(),
                s_alice_2.clone(),
                vec![],
                offline_features,
            )
            .unwrap();
        relay
            .esegui(ComandoRelay::UniscitiAlGruppo {
                sessione: s_alice_2.clone(),
                richiesta: RichiestaId::new("j-a-2").unwrap(),
                group_id: gid.clone(),
                nome,
                creatore_id: alice_id.tacitus_id().clone(),
                creatore_nickname: "alice".to_owned(),
                creatore_identity_nickname: Some("alice".to_owned()),
                creatore_chiave_pubblica: alice_doc.public_key().to_vec(),
                epoca: 1,
                firma: alice_sig.to_bytes().to_vec(),
                revoche: vec![],
            })
            .unwrap();

        // When: Alice sends a group message while all 3 peers are offline
        let body = crate::domain::relay::CorpoCifrato::new("zero-copy-group-body").unwrap();
        let body_clone = body.clone();
        assert!(Arc::ptr_eq(&body.to_arc_str(), &body_clone.to_arc_str()));
        let frame_events = relay
            .esegui(ComandoRelay::InstradaMessaggioGruppo {
                sessione: s_alice_2.clone(),
                richiesta: RichiestaId::new("gmsg-1").unwrap(),
                group_id: gid.clone(),
                corpo: body,
            })
            .unwrap();

        // Then: ZERO SQLite meta reads (all served from RAM cache) and ONE single batch enqueue for all 3 peers
        assert_eq!(spy_restarted.meta_reads.load(Ordering::SeqCst), 0);
        assert_eq!(spy_restarted.single_enqueues.load(Ordering::SeqCst), 0);
        assert_eq!(spy_restarted.batch_enqueues.load(Ordering::SeqCst), 1);
        assert_eq!(spy_restarted.batch_recipients.load(Ordering::SeqCst), 3);
        assert!(frame_events.iter().any(|ev| matches!(
            ev,
            EventoRelay::InstradamentoMultiplo {
                conferma: EventoSessione::MessaggioGruppoInviato { accodati: 3, .. },
                ..
            }
        )));

        // When: Alice updates nickname, blocks Bob, and dissolves the group
        let nick_sig: Signature =
            alice_sk.sign(&nickname_update_payload(alice_doc.id(), "alice_fast", 100).unwrap());
        relay
            .esegui(ComandoRelay::AggiornaNickname {
                sessione: s_alice_2.clone(),
                richiesta: Some(RichiestaId::new("nick-1").unwrap()),
                nickname: Nickname::parse("alice_fast").unwrap(),
                updated_at: 100,
                firma: nick_sig.to_bytes().to_vec(),
            })
            .unwrap();
        assert_eq!(
            relay
                .leggi_meta_identita_cached(alice_id.tacitus_id())
                .unwrap()
                .nickname,
            "alice_fast"
        );
        assert_eq!(spy_restarted.meta_reads.load(Ordering::SeqCst), 0);

        relay
            .esegui(ComandoRelay::Blocca {
                sessione: s_alice_2.clone(),
                richiesta: RichiestaId::new("blk-b").unwrap(),
                destinatario: bob_id.tacitus_id().clone(),
            })
            .unwrap();
        verifica_invarianti_indici(&relay);

        let diss_sig: Signature =
            alice_sk.sign(&group_dissolve_payload(&gid_bytes, alice_doc.id()).unwrap());
        relay
            .esegui(ComandoRelay::EliminaGruppo {
                sessione: s_alice_2,
                richiesta: RichiestaId::new("del-g").unwrap(),
                group_id: gid,
                firma: diss_sig.to_bytes().to_vec(),
            })
            .unwrap();
        verifica_invarianti_indici(&relay);
        assert!(relay.gruppi_per_identita.is_empty());
        assert!(relay.relazioni_per_identita.is_empty());
    }

    #[test]
    fn esiste_blocco_zero_alloc_verifica_entrambe_direzioni_e_pulisce_indice() {
        // Given: an in-memory Relay with Alice, Bob, and Carol registered
        let mut relay = Relay::default();
        let (_, _, alice_id) = make_identity(91, "alice");
        let (_, _, bob_id) = make_identity(92, "bob");
        let (_, _, carol_id) = make_identity(93, "carol");
        let alice_tid = alice_id.tacitus_id().clone();
        let bob_tid = bob_id.tacitus_id().clone();
        let carol_tid = carol_id.tacitus_id().clone();
        let s_alice = SessionId::new("s-blk-alice").unwrap();
        let s_bob = SessionId::new("s-blk-bob").unwrap();
        let s_carol = SessionId::new("s-blk-carol").unwrap();

        relay
            .registra(alice_id, s_alice.clone(), vec![], vec![])
            .unwrap();
        relay
            .registra(bob_id, s_bob.clone(), vec![], vec![])
            .unwrap();
        relay.registra(carol_id, s_carol, vec![], vec![]).unwrap();

        assert!(!relay.esiste_blocco(&alice_tid, &bob_tid));
        assert!(!relay.esiste_blocco(&bob_tid, &alice_tid));

        // When 1: Alice blocks Bob
        relay
            .esegui(ComandoRelay::Blocca {
                sessione: s_alice.clone(),
                richiesta: RichiestaId::new("blk-a-b").unwrap(),
                destinatario: bob_tid.clone(),
            })
            .unwrap();

        // Then 1: both (alice, bob) and (bob, alice) report blocked, unrelated pair is unblocked
        assert!(relay.esiste_blocco(&alice_tid, &bob_tid));
        assert!(relay.esiste_blocco(&bob_tid, &alice_tid));
        assert!(!relay.esiste_blocco(&alice_tid, &carol_tid));
        assert!(!relay.esiste_blocco(&carol_tid, &alice_tid));
        assert_eq!(
            relay.blocchi_attivi_identita(&alice_tid),
            vec![bob_tid.clone()]
        );
        assert!(relay.blocchi_attivi_identita(&bob_tid).is_empty());

        // When 2: Bob also blocks Alice (mutual block), then Alice unblocks Bob
        relay
            .esegui(ComandoRelay::Blocca {
                sessione: s_bob.clone(),
                richiesta: RichiestaId::new("blk-b-a").unwrap(),
                destinatario: alice_tid.clone(),
            })
            .unwrap();
        relay
            .esegui(ComandoRelay::Sblocca {
                sessione: s_alice,
                richiesta: RichiestaId::new("unblk-a-b").unwrap(),
                destinatario: bob_tid.clone(),
            })
            .unwrap();

        // Then 2: block still holds in both directions due to Bob's block, and Alice's empty set is pruned
        assert!(relay.esiste_blocco(&alice_tid, &bob_tid));
        assert!(relay.esiste_blocco(&bob_tid, &alice_tid));
        assert!(relay.blocchi_attivi_identita(&alice_tid).is_empty());
        assert_eq!(
            relay.blocchi_attivi_identita(&bob_tid),
            vec![alice_tid.clone()]
        );
        assert!(!relay.blocchi_per_autore.contains_key(&alice_tid));

        // When 3: Bob unblocks Alice
        relay
            .esegui(ComandoRelay::Sblocca {
                sessione: s_bob,
                richiesta: RichiestaId::new("unblk-b-a").unwrap(),
                destinatario: alice_tid.clone(),
            })
            .unwrap();

        // Then 3: neither direction is blocked and blocchi_per_autore is completely empty
        assert!(!relay.esiste_blocco(&alice_tid, &bob_tid));
        assert!(!relay.esiste_blocco(&bob_tid, &alice_tid));
        assert!(relay.blocchi_per_autore.is_empty());
    }
}
