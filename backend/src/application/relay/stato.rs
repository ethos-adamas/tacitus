mod dispositivi;
mod gruppi;
mod registrazione;
mod relazioni;
mod sessioni;

use std::{
    collections::{HashMap, HashSet, VecDeque},
    sync::Arc,
    time::{SystemTime, UNIX_EPOCH},
};

use crate::{
    application::ports::archivio_relay::{ArchivioRelay, ErroreArchivio, EsitoAccodamentoOffline},
    domain::{
        dispositivi::{DeviceId, PasskeyIdentita, RevocaDispositivo},
        gruppi::{GroupId, MembroGruppoOnline, NomeGruppo, RevocaGruppo},
        identita::{IdentitaAutenticata, TacitusId},
        relazioni::{Blocco, IntentoDiContatto, Relazione},
        sessioni::{Presenza, SessionId, has_offline_delivery},
    },
};

use self::dispositivi::DispositivoCollegatoRuntime;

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
struct StanzaGruppo {
    group_id: GroupId,
    nome: NomeGruppo,
    creatore_id: TacitusId,
    creatore_identity_nickname: Option<String>,
    sessioni_online: HashMap<TacitusId, HashMap<DeviceId, SessioneMembroGruppo>>,
    membri_verificati: HashMap<TacitusId, MembroGruppoOnline>,
    inviti_pendenti: HashMap<TacitusId, InvitoGruppoPendente>,
    revoche: HashMap<TacitusId, RevocaGruppo>,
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

#[derive(Default)]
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
    blocchi: HashSet<Blocco>,
    block_tombstones: HashMap<Blocco, i64>,
    gruppi: HashMap<GroupId, StanzaGruppo>,
    gruppi_sciolti: HashMap<(GroupId, TacitusId), GruppoScioltoTombstone>,
    ordine_gruppi_sciolti: VecDeque<(GroupId, TacitusId)>,
    ordine_tombstone_per_identita: HashMap<TacitusId, VecDeque<GroupId>>,
    archivio: Option<Arc<dyn ArchivioRelay>>,
}

impl Relay {
    /// Initializes a `Relay` hydrated from persistent storage, purging expired entries first.
    pub fn con_archivio(archivio: Arc<dyn ArchivioRelay>) -> Result<(Self, usize), ErroreArchivio> {
        let (stato, scaduti_coda) = archivio.carica_stato(Self::ora_unix_corrente())?;
        let mut relay = Self {
            archivio: Some(archivio),
            ..Self::default()
        };
        for blocco in stato.blocchi {
            relay.blocchi.insert(blocco);
        }
        for (blocco, unblocked_at) in stato.block_tombstones {
            relay.block_tombstones.insert(blocco, unblocked_at);
        }
        for rel in stato.relazioni {
            let relazione = Relazione::new(rel.id_a, rel.id_b);
            relay.relazioni.insert(relazione.clone());
            if rel.offline_capable {
                relay.relazioni_offline_capable.insert(relazione);
            }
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
        for stanza in stato.gruppi {
            let mut membri_verificati = HashMap::with_capacity(stanza.membri.len());
            for membro in stanza.membri {
                membri_verificati.insert(
                    membro.tacitus_id.clone(),
                    MembroGruppoOnline {
                        tacitus_id: membro.tacitus_id,
                        nickname: membro.nickname,
                        epoca: membro.epoca,
                    },
                );
            }
            let mut inviti_pendenti = HashMap::with_capacity(stanza.inviti.len());
            for invito in stanza.inviti {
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
            let mut revoche = HashMap::with_capacity(stanza.revoche.len());
            for revoca in stanza.revoche {
                revoche.insert(revoca.destinatario.clone(), revoca);
            }
            relay.gruppi.insert(
                stanza.group_id.clone(),
                StanzaGruppo {
                    group_id: stanza.group_id,
                    nome: stanza.nome,
                    creatore_id: stanza.creatore_id,
                    creatore_identity_nickname: stanza.creatore_identity_nickname,
                    sessioni_online: HashMap::new(),
                    membri_verificati,
                    inviti_pendenti,
                    revoche,
                },
            );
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
        relay.pulisci_stanze_gruppo_dopo_scadenza();
        Ok((relay, scaduti_coda))
    }

    pub(super) fn ora_unix_corrente() -> i64 {
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_secs() as i64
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

    /// Applies expired group invite cleanup to in-memory rooms after storage expiry completes.
    pub fn applica_inviti_scaduti(&mut self, inviti_scaduti: Vec<(GroupId, TacitusId)>) {
        for (gid, target_id) in inviti_scaduti {
            if let Some(stanza) = self.gruppi.get_mut(&gid) {
                stanza.inviti_pendenti.remove(&target_id);
            }
            self.rimuovi_stanza_se_inattiva(&gid);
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
            .checked_sub(crate::infrastructure::storage::BLOCK_TOMBSTONE_TTL_SECS)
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
        match archivio.pulisci_scadenze(ora) {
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
            .and_then(|archivio| archivio.conteggio_coda_offline().ok())
            .unwrap_or(0)
    }

    pub(super) fn meta_identita(&self, identita: &TacitusId) -> Option<(String, Vec<String>)> {
        if let Some(runtime) = self.identita.get(identita) {
            return Some((
                runtime.identita.nickname().to_owned(),
                runtime.features.clone(),
            ));
        }
        let archivio = self.archivio.as_ref()?;
        match archivio.leggi_meta_identita(identita) {
            Ok(meta) => meta.map(|m| (m.nickname, m.features)),
            Err(_) => {
                tracing::warn!(evento = "errore_archivio_leggi_meta_identita");
                None
            }
        }
    }

    pub(super) fn identita_ha_offline_delivery(&self, identita: &TacitusId) -> bool {
        self.meta_identita(identita)
            .is_some_and(|(_, features)| has_offline_delivery(&features))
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
        match self.meta_identita(destinatario) {
            Some((_, features)) => has_offline_delivery(&features),
            None => true,
        }
    }

    #[allow(clippy::too_many_arguments)]
    pub(super) fn accoda_evento_offline(
        &self,
        destinatario: &TacitusId,
        target_device_id: Option<&DeviceId>,
        evento: &EventoSessione,
        ora: i64,
        notifica_push: bool,
        eventi: &mut Vec<EventoRelay>,
        esito_coda: &mut EsitoCodaRelay,
    ) -> Result<(), ErroreRelay> {
        let Some(archivio) = self.archivio.as_ref() else {
            return Err(ErroreRelay::ContattoNonDisponibile);
        };
        match archivio.accoda_offline_dispositivo(destinatario, target_device_id, evento, ora) {
            Ok(EsitoAccodamentoOffline::Accodato {
                scaduti_rimossi, ..
            }) => {
                if scaduti_rimossi > 0 {
                    esito_coda.expired += scaduti_rimossi as u64;
                }
                esito_coda.enqueued += 1;
                esito_coda.queue_changed = true;
                if notifica_push {
                    eventi.push(EventoRelay::ElementoAccodatoOffline {
                        destinatario: destinatario.clone(),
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
                sessione,
                richiesta,
                destinatario,
                destinatario_device_id,
                tipo,
                corpo,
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
                &sessione,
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
                &sessione,
                richiesta,
                group_id,
                nome,
                destinatario,
                creatore_nickname,
                creatore_identity_nickname,
                creatore_chiave_pubblica,
                epoca,
                firma,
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
                &sessione,
                richiesta,
                group_id,
                destinatario,
                epoca,
                firma,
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
                sessione,
                richiesta,
                group_id,
                destinatario,
                destinatario_device_id,
                tipo,
                corpo,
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
            ),
            ComandoRelay::AggiornaNickname {
                sessione,
                richiesta,
                nickname,
                updated_at,
                firma,
            } => self.aggiorna_nickname(&sessione, richiesta, nickname, updated_at, firma),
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
            .filter(|stanza| {
                !stanza.sessioni_online.is_empty() || !stanza.inviti_pendenti.is_empty()
            })
            .count();
        let membri_gruppo_online = self
            .gruppi
            .values()
            .map(|stanza| stanza.sessioni_online.len())
            .sum();
        let inviti_gruppo_pendenti = self
            .gruppi
            .values()
            .map(|stanza| stanza.inviti_pendenti.len())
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

    pub(super) fn blocchi_attivi_identita(&self, identita: &TacitusId) -> Vec<TacitusId> {
        let mut ids: Vec<TacitusId> = self
            .blocchi
            .iter()
            .filter(|b| &b.da == identita)
            .map(|b| b.verso.clone())
            .collect();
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
    use crate::{
        domain::{
            dispositivi::CertificatoDispositivo, relay::RichiestaId,
            relazioni::FINESTRA_RATE_LIMIT_RICHIESTE_SECS,
        },
        infrastructure::storage::PAIRING_KEY_BUNDLE_TTL_SECS,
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
                    auth_kind: "direct".to_owned(),
                    signature: cert_sig.to_bytes().to_vec(),
                    authenticator_data: None,
                    client_data_json: None,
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
        let futuro = Relay::ora_unix_corrente()
            + PAIRING_KEY_BUNDLE_TTL_SECS.max(FINESTRA_RATE_LIMIT_RICHIESTE_SECS)
            + 10;
        relay.pulisci_scadenze_a(futuro);

        // Then: both expired pairing_key_bundles and empty cronologia_richieste_contatto entries are evicted
        assert!(relay.pairing_key_bundles.is_empty());
        assert!(relay.cronologia_richieste_contatto.is_empty());
    }
}
