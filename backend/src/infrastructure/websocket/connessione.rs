use std::{collections::HashSet, sync::Arc, time::Duration};

use axum::extract::ws::{CloseFrame, Message, Utf8Bytes, WebSocket, close_code};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use tokio::time::{Instant, timeout};
use tracing::{info, warn};

use crate::{
    application::{
        ports::coordinatore_relay::{CoordinatoreRelay, ErroreCoordinatore, RegistrazioneSessione},
        relay::{
            ComandoRelay, ErroreRelay, EventoSessione, EventoSessioneAccodabile, MotivoChiusura,
        },
    },
    domain::{
        identita::TacitusId,
        relazioni::{Blocco, MASSIMO_INTENTI_RICONNESSIONE},
        sessioni::SessionId,
    },
    infrastructure::{
        actors::{RelayHandle, RicevitoreSessioneTracciato, nuovo_canale_sessione_tracciato},
        configurazione::Configurazione,
        media_token::MediaTokenSigner,
        osservabilita::{CodiceErrore, EsitoAuth, Metriche},
        storage::SqliteStore,
        wire::{
            AutenticatoreProtocolloV3, ErroreFrame, FrameClient, FrameServer, IceServerConfigWire,
            VERSIONE_PROTOCOLLO, codice_errore, parse_frame_client,
        },
    },
};

use super::{
    autenticazione::{EsitoPreAuth, autentica},
    limiti::LimitiConnessione,
};

pub const MASSIMA_DIMENSIONE_FRAME: usize = 128 * 1024;
pub const WS_CLOSE_DEVICE_REVOKED_CODE: u16 = 4001;
pub const WS_CLOSE_DEVICE_REVOKED_REASON: &str = "device revoked";
pub const WS_CLOSE_SESSION_REPLACED_REASON: &str = "session replaced";
const TIMEOUT_SCRITTURA: Duration = Duration::from_secs(5);
const CAPACITA_MAILBOX_SESSIONE: usize = 512;
const BATCH_CONFERMA_CODA: usize = 64;

struct GuardiaDurataSessione {
    metriche: Metriche,
    inizio: Instant,
}

impl Drop for GuardiaDurataSessione {
    fn drop(&mut self) {
        self.metriche
            .osserva_durata_sessione(self.inizio.elapsed().as_secs_f64());
    }
}

pub(super) struct ContestoAuthConnessione {
    pub(super) configurazione: Arc<Configurazione>,
    pub(super) media_tokens: MediaTokenSigner,
}

pub(super) async fn gestisci_connessione(
    mut socket: WebSocket,
    relay: RelayHandle,
    autenticatore: AutenticatoreProtocolloV3,
    mut permesso: super::limiti::PermessoIngresso,
    metriche: Metriche,
    contesto: ContestoAuthConnessione,
) {
    let esito = match autentica(&mut socket, &relay, &autenticatore, &metriche).await {
        EsitoPreAuth::Autenticata(esito) => esito,
        EsitoPreAuth::PairingPubblicato => return,
        EsitoPreAuth::Fallita => {
            metriche.registra_auth(EsitoAuth::Failed);
            warn!(evento = "autenticazione_rifiutata");
            return;
        }
    };
    permesso.autenticata();
    let sessione = nuova_sessione();
    let vapid_public_key = contesto
        .configurazione
        .vapid
        .as_ref()
        .map(|vapid| vapid.public_key_b64().to_owned());
    let vapid_abilitato = vapid_public_key.is_some();
    let (destinatario, ricevitore) =
        nuovo_canale_sessione_tracciato(sessione.clone(), CAPACITA_MAILBOX_SESSIONE);
    let (tacitus_id, iniziali) = match esito {
        super::autenticazione::EsitoAutenticazione::Identita {
            identita,
            device_id,
            label,
            features,
            blocchi,
        } => {
            let tacitus_id = identita.tacitus_id().clone();
            let blocchi = blocchi
                .into_iter()
                .map(|destinatario| Blocco::new(tacitus_id.clone(), destinatario))
                .collect();
            let iniziali = match relay
                .registra_con_drenaggio_dispositivo(
                    RegistrazioneSessione {
                        identita,
                        sessione: sessione.clone(),
                        blocchi,
                        features,
                        destinatario,
                    },
                    device_id,
                    label,
                )
                .await
            {
                Ok(iniziali) => iniziali,
                Err(errore) => {
                    let _ = invia_errore(&mut socket, None, codice_errore(errore)).await;
                    if matches!(
                        errore,
                        ErroreCoordinatore::Relay(ErroreRelay::DispositivoRevocato)
                    ) {
                        let _ =
                            chiudi_socket(&mut socket, MotivoChiusura::DispositivoRevocato).await;
                    }
                    return;
                }
            };
            (tacitus_id, iniziali)
        }
        super::autenticazione::EsitoAutenticazione::DispositivoCollegato {
            tacitus_id,
            device_id,
            device_public_key,
            features,
            blocchi,
        } => {
            let blocchi = blocchi
                .into_iter()
                .map(|destinatario| Blocco::new(tacitus_id.clone(), destinatario))
                .collect();
            let iniziali = match relay
                .registra_dispositivo_collegato(
                    crate::infrastructure::actors::RegistrazioneDispositivo {
                        tacitus_id: tacitus_id.clone(),
                        device_id,
                        device_public_key,
                        blocchi,
                        features,
                        sessione: sessione.clone(),
                        destinatario,
                    },
                )
                .await
            {
                Ok(iniziali) => iniziali,
                Err(errore) => {
                    let _ = invia_errore(&mut socket, None, codice_errore(errore)).await;
                    if matches!(
                        errore,
                        ErroreCoordinatore::Relay(ErroreRelay::DispositivoRevocato)
                    ) {
                        let _ =
                            chiudi_socket(&mut socket, MotivoChiusura::DispositivoRevocato).await;
                    }
                    return;
                }
            };
            (tacitus_id, iniziali)
        }
    };
    info!(evento = "sessione_aperta");
    let _guardia_durata = GuardiaDurataSessione {
        metriche: metriche.clone(),
        inizio: Instant::now(),
    };
    let now = SqliteStore::now_unix_secs();
    let media_token = Some(contesto.media_tokens.emetti(&tacitus_id, now));
    let ice_servers = contesto
        .configurazione
        .ice_servers_per_identita(&tacitus_id, now);
    if invia_iniziali(
        &mut socket,
        &relay,
        iniziali,
        vapid_public_key.as_deref(),
        media_token,
        ice_servers,
    )
    .await
    {
        esegui_actor_sessione(
            socket,
            relay.clone(),
            sessione.clone(),
            tacitus_id,
            vapid_abilitato,
            ricevitore,
            metriche,
        )
        .await;
    }
    let _ = relay
        .esegui(ComandoRelay::Disconnetti {
            sessione: sessione.clone(),
        })
        .await;
    info!(evento = "sessione_chiusa");
}

async fn invia_iniziali(
    socket: &mut WebSocket,
    relay: &RelayHandle,
    iniziali: Vec<EventoSessioneAccodabile>,
    vapid_public_key: Option<&str>,
    mut media_token: Option<String>,
    mut ice_servers: Option<Vec<IceServerConfigWire>>,
) -> bool {
    let mut consegnati = Vec::new();
    for item in iniziali {
        // Flush confirmed deletions before emitting queue.drained so SQLite reflects the drained state cleanly.
        if matches!(item.evento, EventoSessione::CodaOfflineDrenata) && !consegnati.is_empty() {
            relay
                .conferma_consegne_coda(std::mem::take(&mut consegnati))
                .await;
        }
        let pairing_bundle_da_confermare = match &item.evento {
            EventoSessione::AutenticazioneCompletata {
                tacitus_id,
                device_id,
                key_bundle: Some(bundle),
                ..
            } => Some((tacitus_id.clone(), device_id.clone(), bundle.clone())),
            _ => None,
        };
        let frame = if matches!(item.evento, EventoSessione::AutenticazioneCompletata { .. }) {
            FrameServer::da_evento_con_contesto_auth(
                item.evento,
                vapid_public_key,
                media_token.take(),
                ice_servers.take(),
            )
        } else {
            FrameServer::from(item.evento)
        };
        if invia_frame(socket, &frame).await.is_err() {
            if !consegnati.is_empty() {
                relay.conferma_consegne_coda(consegnati).await;
            }
            return false;
        }
        if let Some((bundle_tid, bundle_did, bundle_payload)) = pairing_bundle_da_confermare {
            relay
                .conferma_consegna_pairing_key_bundle(bundle_tid, bundle_did, bundle_payload)
                .await;
        }
        if let Some(queue_id) = item.queue_id {
            consegnati.push(queue_id);
            if consegnati.len() >= BATCH_CONFERMA_CODA {
                relay
                    .conferma_consegne_coda(std::mem::take(&mut consegnati))
                    .await;
            }
        }
    }
    if !consegnati.is_empty() {
        relay.conferma_consegne_coda(consegnati).await;
    }
    true
}

async fn esegui_actor_sessione(
    mut socket: WebSocket,
    relay: RelayHandle,
    sessione: SessionId,
    tacitus_id: TacitusId,
    vapid_abilitato: bool,
    mut ricevitore: RicevitoreSessioneTracciato,
    metriche: Metriche,
) {
    let mut limiti = LimitiConnessione::default();
    let mut riconnessioni_sincronizzate: HashSet<TacitusId> = HashSet::new();
    loop {
        tokio::select! {
            biased;
            cambiata = ricevitore.chiusura.changed() => {
                if cambiata.is_err() { break; }
                let motivo = ricevitore.chiusura.borrow().clone();
                if let Some(motivo) = motivo {
                    let _ = chiudi_socket(&mut socket, motivo).await;
                    break;
                }
            }
            item = ricevitore.eventi.recv() => {
                let Some(item) = item else {
                    let motivo = ricevitore.chiusura.borrow().clone();
                    if let Some(motivo) = motivo {
                        let _ = chiudi_socket(&mut socket, motivo).await;
                    }
                    break;
                };
                if invia_frame(&mut socket, &FrameServer::from(item.evento)).await.is_err() {
                    break;
                }
                let mut consegnati = Vec::new();
                if let Some(queue_id) = item.queue_id {
                    consegnati.push(queue_id);
                }
                for _ in 1..BATCH_CONFERMA_CODA {
                    if ricevitore.chiusura.has_changed().unwrap_or(false) {
                        break;
                    }
                    match ricevitore.eventi.try_recv() {
                        Ok(prossimo) => {
                            if invia_frame(&mut socket, &FrameServer::from(prossimo.evento)).await.is_err() {
                                if !consegnati.is_empty() {
                                    relay.conferma_consegne_coda(consegnati).await;
                                }
                                return;
                            }
                            if let Some(queue_id) = prossimo.queue_id {
                                consegnati.push(queue_id);
                            }
                        }
                        Err(_) => break,
                    }
                }
                if !consegnati.is_empty() {
                    relay.conferma_consegne_coda(consegnati).await;
                }
            }
            messaggio = socket.recv() => {
                let Some(Ok(messaggio)) = messaggio else { break; };
                match messaggio {
                    Message::Text(testo) => {
                        let frame = match parse_frame_client(testo.as_str()) {
                            Ok(frame) => frame,
                            Err(errore) => {
                                metriche.registra_errore(CodiceErrore::from(errore));
                                let _ = invia_errore(&mut socket, None, codice_errore_frame(errore)).await;
                                continue;
                            }
                        };
                        match frame {
                            FrameClient::IscriviPush {
                                richiesta,
                                endpoint,
                                p256dh,
                                auth,
                            } => {
                                if let Err(errore) = limiti.push(Instant::now()) {
                                    metriche.registra_errore(CodiceErrore::from(errore));
                                    let _ = invia_errore(
                                        &mut socket,
                                        Some(richiesta.as_str()),
                                        codice_errore(ErroreCoordinatore::Relay(errore)),
                                    )
                                    .await;
                                    continue;
                                }
                                match relay
                                    .iscrivi_push(
                                        tacitus_id.clone(),
                                        endpoint,
                                        p256dh,
                                        auth,
                                        vapid_abilitato,
                                    )
                                    .await
                                {
                                    Ok(()) => {
                                        if invia_frame(
                                            &mut socket,
                                            &FrameServer::PushIscritto {
                                                v: VERSIONE_PROTOCOLLO,
                                                request_id: richiesta.as_str().to_owned(),
                                            },
                                        )
                                        .await
                                        .is_err()
                                        {
                                            break;
                                        }
                                    }
                                    Err(errore) => {
                                        let _ = invia_errore(
                                            &mut socket,
                                            Some(richiesta.as_str()),
                                            codice_errore(errore),
                                        )
                                        .await;
                                    }
                                }
                                continue;
                            }
                            FrameClient::DisiscriviPush {
                                richiesta,
                                endpoint,
                            } => {
                                if let Err(errore) = limiti.push(Instant::now()) {
                                    metriche.registra_errore(CodiceErrore::from(errore));
                                    let _ = invia_errore(
                                        &mut socket,
                                        Some(richiesta.as_str()),
                                        codice_errore(ErroreCoordinatore::Relay(errore)),
                                    )
                                    .await;
                                    continue;
                                }
                                match relay.disiscrivi_push(tacitus_id.clone(), endpoint).await {
                                    Ok(()) => {
                                        if invia_frame(
                                            &mut socket,
                                            &FrameServer::PushDisiscritto {
                                                v: VERSIONE_PROTOCOLLO,
                                                request_id: richiesta.as_str().to_owned(),
                                            },
                                        )
                                        .await
                                        .is_err()
                                        {
                                            break;
                                        }
                                    }
                                    Err(errore) => {
                                        let _ = invia_errore(
                                            &mut socket,
                                            Some(richiesta.as_str()),
                                            codice_errore(errore),
                                        )
                                        .await;
                                    }
                                }
                                continue;
                            }
                            FrameClient::PubblicaPrekeyPairing {
                                richiesta,
                                tacitus_id: req_tacitus_id,
                                device_id,
                                bundle,
                            } => {
                                if req_tacitus_id != tacitus_id {
                                    metriche.registra_errore(CodiceErrore::InvalidRequest);
                                    let _ = invia_errore(
                                        &mut socket,
                                        Some(richiesta.as_str()),
                                        CodiceErrore::InvalidRequest.as_str(),
                                    )
                                    .await;
                                    continue;
                                }
                                if let Err(errore) = limiti.contatto(Instant::now()) {
                                    metriche.registra_errore(CodiceErrore::from(errore));
                                    let _ = invia_errore(
                                        &mut socket,
                                        Some(richiesta.as_str()),
                                        codice_errore(ErroreCoordinatore::Relay(errore)),
                                    )
                                    .await;
                                    continue;
                                }
                                if !super::pairing::gestisci_pubblica_prekey(
                                    &mut socket,
                                    relay.store().clone(),
                                    &metriche,
                                    richiesta,
                                    tacitus_id.clone(),
                                    device_id,
                                    bundle,
                                )
                                .await
                                {
                                    break;
                                }
                                continue;
                            }
                            FrameClient::RecuperaPrekeyPairing {
                                richiesta,
                                device_id,
                            } => {
                                if let Err(errore) = limiti.contatto(Instant::now()) {
                                    metriche.registra_errore(CodiceErrore::from(errore));
                                    let _ = invia_errore(
                                        &mut socket,
                                        Some(richiesta.as_str()),
                                        codice_errore(ErroreCoordinatore::Relay(errore)),
                                    )
                                    .await;
                                    continue;
                                }
                                if !super::pairing::gestisci_recupera_prekey(
                                    &mut socket,
                                    relay.store().clone(),
                                    &metriche,
                                    richiesta,
                                    tacitus_id.clone(),
                                    device_id,
                                )
                                .await
                                {
                                    break;
                                }
                                continue;
                            }
                            other => {
                                let scartate_riconnessioni = match &other {
                                    FrameClient::SincronizzaRiconnessioni { scartate, .. } => *scartate,
                                    _ => 0,
                                };
                                let richiesta = other.richiesta().map(|id| id.as_str().to_owned());
                                let other = match super::verifica_pq::preverifica_frame(other, &tacitus_id).await {
                                    Ok(frame) => frame,
                                    Err(errore) => {
                                        metriche.registra_errore(CodiceErrore::from(errore));
                                        let _ = invia_errore(&mut socket, richiesta.as_deref(), codice_errore(ErroreCoordinatore::Relay(errore))).await;
                                        continue;
                                    }
                                };
                                let comando = match comando(
                                    other, &sessione, &tacitus_id, relay.store(), &mut limiti,
                                    &mut riconnessioni_sincronizzate,
                                ).await {
                                    Ok(comando) => comando,
                                    Err(errore) => {
                                        metriche.registra_errore(CodiceErrore::from(errore));
                                        let _ = invia_errore(&mut socket, richiesta.as_deref(), codice_errore(ErroreCoordinatore::Relay(errore))).await;
                                        continue;
                                    }
                                };
                                if scartate_riconnessioni > 0 {
                                    metriche.registra_riconnessioni(0, 0, scartate_riconnessioni as u64);
                                }
                                if let Err(errore) = relay.esegui(comando).await {
                                    let _ = invia_errore(&mut socket, richiesta.as_deref(), codice_errore(errore)).await;
                                }
                            }
                        }
                    }
                    Message::Ping(bytes) => {
                        if timeout(TIMEOUT_SCRITTURA, socket.send(Message::Pong(bytes))).await.is_err() { break; }
                    }
                    Message::Close(_) => break,
                    Message::Binary(_) | Message::Pong(_) => {}
                }
            }
        }
    }
}

async fn comando(
    frame: FrameClient,
    sessione: &SessionId,
    tacitus_id: &TacitusId,
    archivio: &SqliteStore,
    limiti: &mut LimitiConnessione,
    riconnessioni_sincronizzate: &mut HashSet<TacitusId>,
) -> Result<ComandoRelay, ErroreRelay> {
    let ora = Instant::now();
    match frame {
        FrameClient::SincronizzaRiconnessioni {
            richiesta,
            contatti,
            ..
        } => {
            let nuovi_distinti = contatti
                .iter()
                .map(|voce| voce.firmatario())
                .filter(|id| !riconnessioni_sincronizzate.contains(*id))
                .collect::<HashSet<_>>()
                .len();
            if riconnessioni_sincronizzate
                .len()
                .saturating_add(nuovi_distinti)
                > MASSIMO_INTENTI_RICONNESSIONE
            {
                return Err(ErroreRelay::RichiestaNonValida);
            }
            limiti.contatto(ora)?;
            for voce in &contatti {
                riconnessioni_sincronizzate.insert(voce.firmatario().clone());
            }
            Ok(ComandoRelay::SincronizzaRiconnessioni {
                sessione: sessione.clone(),
                richiesta,
                contatti,
            })
        }
        FrameClient::CreaIntento {
            richiesta,
            destinatario,
        } => {
            limiti.contatto(ora)?;
            Ok(ComandoRelay::CreaIntento {
                sessione: sessione.clone(),
                richiesta,
                destinatario,
            })
        }
        FrameClient::AnnullaIntento {
            richiesta,
            destinatario,
        } => {
            limiti.contatto(ora)?;
            Ok(ComandoRelay::AnnullaIntento {
                sessione: sessione.clone(),
                richiesta,
                destinatario,
            })
        }
        FrameClient::InviaRichiestaContatto {
            richiesta,
            destinatario,
            pow_nonce,
        } => {
            limiti.contatto(ora)?;
            Ok(ComandoRelay::InviaRichiestaContatto {
                sessione: sessione.clone(),
                richiesta,
                destinatario,
                pow_nonce,
            })
        }
        FrameClient::AnnullaRichiestaContatto {
            richiesta,
            destinatario,
        } => {
            limiti.contatto(ora)?;
            Ok(ComandoRelay::AnnullaRichiestaContatto {
                sessione: sessione.clone(),
                richiesta,
                destinatario,
            })
        }
        FrameClient::RispondiRichiestaContatto {
            richiesta,
            mittente_richiesta,
            azione,
        } => {
            limiti.contatto(ora)?;
            Ok(ComandoRelay::RispondiRichiestaContatto {
                sessione: sessione.clone(),
                richiesta,
                mittente_richiesta,
                azione,
            })
        }
        FrameClient::RimuoviContatto {
            richiesta,
            destinatario,
        } => {
            limiti.contatto(ora)?;
            Ok(ComandoRelay::RimuoviRelazione {
                sessione: sessione.clone(),
                richiesta,
                destinatario,
            })
        }
        FrameClient::Blocca {
            richiesta,
            destinatario,
        } => {
            limiti.contatto(ora)?;
            Ok(ComandoRelay::Blocca {
                sessione: sessione.clone(),
                richiesta,
                destinatario,
            })
        }
        FrameClient::Sblocca {
            richiesta,
            destinatario,
        } => {
            limiti.contatto(ora)?;
            Ok(ComandoRelay::Sblocca {
                sessione: sessione.clone(),
                richiesta,
                destinatario,
            })
        }
        FrameClient::Instrada {
            richiesta,
            destinatario,
            destinatario_device_id,
            tipo,
            corpo,
        } => {
            limiti.messaggio(ora, corpo.as_str().len())?;
            Ok(ComandoRelay::Instrada {
                sessione: sessione.clone(),
                richiesta,
                destinatario,
                destinatario_device_id,
                tipo,
                corpo,
            })
        }
        FrameClient::UniscitiAlGruppo {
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
        } => {
            limiti.gruppo(ora)?;
            Ok(ComandoRelay::UniscitiAlGruppo {
                sessione: sessione.clone(),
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
            })
        }
        FrameClient::SincronizzaRevocheGruppo {
            richiesta,
            group_id,
            revoche,
            offset,
        } => {
            limiti.gruppo(ora)?;
            Ok(ComandoRelay::SincronizzaRevocheGruppo {
                sessione: sessione.clone(),
                richiesta,
                group_id,
                revoche,
                offset,
            })
        }
        FrameClient::InviaInvitoGruppo {
            richiesta,
            group_id,
            nome,
            destinatario,
            creatore_nickname,
            creatore_identity_nickname,
            creatore_chiave_pubblica,
            epoca,
            firma,
        } => {
            limiti.gruppo(ora)?;
            Ok(ComandoRelay::InviaInvitoGruppo {
                sessione: sessione.clone(),
                richiesta,
                group_id,
                nome,
                destinatario,
                creatore_nickname,
                creatore_identity_nickname,
                creatore_chiave_pubblica,
                epoca,
                firma,
            })
        }
        FrameClient::AnnullaInvitoGruppo {
            richiesta,
            group_id,
            destinatario,
        } => {
            limiti.gruppo(ora)?;
            Ok(ComandoRelay::AnnullaInvitoGruppo {
                sessione: sessione.clone(),
                richiesta,
                group_id,
                destinatario,
            })
        }
        FrameClient::RispondiInvitoGruppo {
            richiesta,
            group_id,
            accettato,
        } => {
            limiti.gruppo(ora)?;
            Ok(ComandoRelay::RispondiInvitoGruppo {
                sessione: sessione.clone(),
                richiesta,
                group_id,
                accettato,
            })
        }
        FrameClient::AggiornaRuoloGruppo {
            richiesta,
            group_id,
            modifica,
        } => {
            limiti.gruppo(ora)?;
            let modifica = super::verifica_pq::preverifica_ruolo_gruppo(
                archivio.clone(),
                tacitus_id.clone(),
                group_id,
                modifica,
            )
            .await?;
            Ok(ComandoRelay::AggiornaRuoloGruppo {
                sessione: sessione.clone(),
                richiesta,
                modifica,
            })
        }
        FrameClient::RimuoviMembroGruppo {
            richiesta,
            group_id,
            destinatario,
            epoca,
            firma,
        } => {
            limiti.gruppo(ora)?;
            Ok(ComandoRelay::RimuoviMembroGruppo {
                sessione: sessione.clone(),
                richiesta,
                group_id,
                destinatario,
                epoca,
                firma,
            })
        }
        FrameClient::EliminaGruppo {
            richiesta,
            group_id,
            firma,
        } => {
            limiti.gruppo(ora)?;
            Ok(ComandoRelay::EliminaGruppo {
                sessione: sessione.clone(),
                richiesta,
                group_id,
                firma,
            })
        }
        FrameClient::AbbandonaGruppo {
            richiesta,
            group_id,
        } => {
            limiti.gruppo(ora)?;
            Ok(ComandoRelay::AbbandonaGruppo {
                sessione: sessione.clone(),
                richiesta,
                group_id,
            })
        }
        FrameClient::InstradaPairwiseGruppo {
            richiesta,
            group_id,
            destinatario,
            destinatario_device_id,
            tipo,
            corpo,
        } => {
            limiti.messaggio(ora, corpo.as_str().len())?;
            Ok(ComandoRelay::InstradaPairwiseGruppo {
                sessione: sessione.clone(),
                richiesta,
                group_id,
                destinatario,
                destinatario_device_id,
                tipo,
                corpo,
            })
        }
        FrameClient::InstradaMessaggioGruppo {
            richiesta,
            group_id,
            corpo,
        } => {
            limiti.messaggio(ora, corpo.as_str().len())?;
            Ok(ComandoRelay::InstradaMessaggioGruppo {
                sessione: sessione.clone(),
                richiesta,
                group_id,
                corpo,
            })
        }
        FrameClient::RegistraPasskey { richiesta, passkey } => {
            limiti.contatto(ora)?;
            Ok(ComandoRelay::RegistraPasskey {
                sessione: sessione.clone(),
                richiesta,
                passkey,
            })
        }
        FrameClient::AutorizzaDispositivo {
            richiesta,
            certificato,
            key_bundle,
        } => {
            limiti.contatto(ora)?;
            Ok(ComandoRelay::AutorizzaDispositivo {
                sessione: sessione.clone(),
                richiesta,
                certificato,
                key_bundle,
            })
        }
        FrameClient::RevocaDispositivo { richiesta, revoca } => {
            limiti.contatto(ora)?;
            Ok(ComandoRelay::RevocaDispositivo {
                sessione: sessione.clone(),
                richiesta,
                revoca,
            })
        }
        FrameClient::ElencaDispositivi { richiesta } => {
            limiti.contatto(ora)?;
            Ok(ComandoRelay::ElencaDispositivi {
                sessione: sessione.clone(),
                richiesta,
            })
        }
        FrameClient::InstradaSyncDispositivo {
            richiesta,
            destinatario_device_id,
            tipo,
            corpo,
        } => {
            limiti.messaggio(ora, corpo.as_str().len())?;
            Ok(ComandoRelay::InstradaSyncDispositivo {
                sessione: sessione.clone(),
                richiesta,
                destinatario_device_id,
                tipo,
                corpo,
            })
        }
        FrameClient::AggiornaNickname {
            richiesta,
            nickname,
            updated_at,
            firma,
        } => {
            limiti.contatto(ora)?;
            Ok(ComandoRelay::AggiornaNickname {
                sessione: sessione.clone(),
                richiesta,
                nickname,
                updated_at,
                firma,
            })
        }
        FrameClient::InvitaChiamata {
            richiesta,
            destinatario,
            call_id,
            video,
            corpo,
        } => {
            limiti.gruppo(ora)?;
            Ok(ComandoRelay::InvitaChiamata {
                sessione: sessione.clone(),
                richiesta,
                destinatario,
                call_id,
                video,
                corpo,
            })
        }
        FrameClient::AccettaChiamata {
            richiesta,
            destinatario,
            destinatario_device_id,
            call_id,
            video,
            corpo,
        } => {
            limiti.gruppo(ora)?;
            Ok(ComandoRelay::AccettaChiamata {
                sessione: sessione.clone(),
                richiesta,
                destinatario,
                destinatario_device_id,
                call_id,
                video,
                corpo,
            })
        }
        FrameClient::InviaIceChiamata {
            richiesta,
            destinatario,
            destinatario_device_id,
            call_id,
            corpo,
        } => {
            limiti.messaggio(ora, corpo.as_str().len())?;
            Ok(ComandoRelay::InviaIceChiamata {
                sessione: sessione.clone(),
                richiesta,
                destinatario,
                destinatario_device_id,
                call_id,
                corpo,
            })
        }
        FrameClient::ChiudiChiamata {
            richiesta,
            destinatario,
            destinatario_device_id,
            call_id,
            motivo,
        } => {
            limiti.gruppo(ora)?;
            Ok(ComandoRelay::ChiudiChiamata {
                sessione: sessione.clone(),
                richiesta,
                destinatario,
                destinatario_device_id,
                call_id,
                motivo,
            })
        }
        FrameClient::AggiornaStatoMediaChiamata {
            richiesta,
            destinatario,
            destinatario_device_id,
            call_id,
            corpo,
        } => {
            limiti.messaggio(ora, corpo.as_str().len())?;
            Ok(ComandoRelay::AggiornaStatoMediaChiamata {
                sessione: sessione.clone(),
                richiesta,
                destinatario,
                destinatario_device_id,
                call_id,
                corpo,
            })
        }
        FrameClient::UniscitiChiamataGruppo {
            richiesta,
            group_id,
            video,
        } => {
            limiti.gruppo(ora)?;
            Ok(ComandoRelay::UniscitiChiamataGruppo {
                sessione: sessione.clone(),
                richiesta,
                group_id,
                video,
            })
        }
        FrameClient::LasciaChiamataGruppo {
            richiesta,
            group_id,
        } => {
            limiti.gruppo(ora)?;
            Ok(ComandoRelay::LasciaChiamataGruppo {
                sessione: sessione.clone(),
                richiesta,
                group_id,
            })
        }
        FrameClient::SegnalaChiamataGruppo {
            richiesta,
            group_id,
            destinatario,
            destinatario_device_id,
            tipo,
            corpo,
        } => {
            limiti.messaggio(ora, corpo.as_str().len())?;
            Ok(ComandoRelay::SegnalaChiamataGruppo {
                sessione: sessione.clone(),
                richiesta,
                group_id,
                destinatario,
                destinatario_device_id,
                tipo,
                corpo,
            })
        }
        FrameClient::RispostaAutenticazione { .. }
        | FrameClient::SincronizzaBlocchi { .. }
        | FrameClient::IscriviPush { .. }
        | FrameClient::DisiscriviPush { .. }
        | FrameClient::PubblicaPrekeyPairing { .. }
        | FrameClient::RecuperaPrekeyPairing { .. } => Err(ErroreRelay::RichiestaNonValida),
    }
}

pub(super) async fn invia_frame(socket: &mut WebSocket, frame: &FrameServer) -> Result<(), ()> {
    let testo = serde_json::to_string(frame).map_err(|_| ())?;
    timeout(TIMEOUT_SCRITTURA, socket.send(Message::Text(testo.into())))
        .await
        .map_err(|_| ())?
        .map_err(|_| ())
}

pub(super) async fn invia_errore(
    socket: &mut WebSocket,
    richiesta: Option<&str>,
    codice: &'static str,
) -> Result<(), ()> {
    invia_frame(
        socket,
        &FrameServer::Errore {
            v: VERSIONE_PROTOCOLLO,
            request_id: richiesta.map(str::to_owned),
            code: codice,
        },
    )
    .await
}

async fn chiudi_socket(socket: &mut WebSocket, motivo: MotivoChiusura) -> Result<(), ()> {
    let (code, reason) = match motivo {
        MotivoChiusura::RiavvioServizio => (1012, "service restart"),
        MotivoChiusura::SessioneLenta => (1013, "slow session"),
        MotivoChiusura::SessioneSostituita => {
            (close_code::NORMAL, WS_CLOSE_SESSION_REPLACED_REASON)
        }
        MotivoChiusura::DispositivoRevocato => {
            (WS_CLOSE_DEVICE_REVOKED_CODE, WS_CLOSE_DEVICE_REVOKED_REASON)
        }
    };
    timeout(
        TIMEOUT_SCRITTURA,
        socket.send(Message::Close(Some(CloseFrame {
            code,
            reason: Utf8Bytes::from_static(reason),
        }))),
    )
    .await
    .map_err(|_| ())?
    .map_err(|_| ())
}

fn nuova_sessione() -> SessionId {
    let mut bytes = [0_u8; 16];
    getrandom::fill(&mut bytes).expect("generatore casuale OS non disponibile");
    SessionId::new(URL_SAFE_NO_PAD.encode(bytes))
        .expect("un identificativo casuale è sempre valido")
}

fn codice_errore_frame(errore: ErroreFrame) -> &'static str {
    CodiceErrore::from(errore).as_str()
}
