use std::time::Duration;

use axum::extract::ws::{CloseFrame, Message, Utf8Bytes, WebSocket, close_code};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use tokio::time::{Instant, timeout};
use tracing::{info, warn};

use crate::{
    application::{
        ports::coordinatore_relay::{CoordinatoreRelay, ErroreCoordinatore, RegistrazioneSessione},
        relay::{ComandoRelay, ErroreRelay, MotivoChiusura},
    },
    domain::{relazioni::Blocco, sessioni::SessionId},
    infrastructure::{
        actors::{RelayHandle, RicevitoreSessione, nuovo_canale_sessione},
        osservabilita::{CodiceErrore, EsitoAuth, Metriche},
        protocol_v3::{
            AutenticatoreProtocolloV3, ErroreFrame, FrameClient, FrameServer, codice_errore,
            parse_frame_client,
        },
    },
};

use super::{autenticazione::autentica, limiti::LimitiConnessione};

pub const MASSIMA_DIMENSIONE_FRAME: usize = 64 * 1024;
const TIMEOUT_SCRITTURA: Duration = Duration::from_secs(5);
const CAPACITA_MAILBOX_SESSIONE: usize = 512;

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

pub(super) async fn gestisci_connessione(
    mut socket: WebSocket,
    relay: RelayHandle,
    autenticatore: AutenticatoreProtocolloV3,
    mut permesso: super::limiti::PermessoIngresso,
    metriche: Metriche,
) {
    let Some(esito) = autentica(&mut socket, &autenticatore, &metriche).await else {
        metriche.registra_auth(EsitoAuth::Failed);
        warn!(evento = "autenticazione_rifiutata");
        return;
    };
    permesso.autenticata();
    let sessione = nuova_sessione();
    let blocchi = esito
        .blocchi
        .into_iter()
        .map(|destinatario| Blocco::new(esito.identita.tacitus_id().clone(), destinatario))
        .collect();
    let (destinatario, ricevitore) =
        nuovo_canale_sessione(sessione.clone(), CAPACITA_MAILBOX_SESSIONE);
    let registrazione = relay
        .registra(RegistrazioneSessione {
            identita: esito.identita,
            sessione: sessione.clone(),
            blocchi,
            features: esito.features,
            destinatario,
        })
        .await;
    if let Err(errore) = registrazione {
        let _ = invia_errore(&mut socket, None, codice_errore(errore)).await;
        return;
    }
    info!(evento = "sessione_aperta");
    let _guardia_durata = GuardiaDurataSessione {
        metriche: metriche.clone(),
        inizio: Instant::now(),
    };
    esegui_actor_sessione(
        socket,
        relay.clone(),
        sessione.clone(),
        ricevitore,
        metriche,
    )
    .await;
    let _ = relay
        .esegui(ComandoRelay::Disconnetti {
            sessione: sessione.clone(),
        })
        .await;
    info!(evento = "sessione_chiusa");
}

async fn esegui_actor_sessione(
    mut socket: WebSocket,
    relay: RelayHandle,
    sessione: SessionId,
    mut ricevitore: RicevitoreSessione,
    metriche: Metriche,
) {
    let mut limiti = LimitiConnessione::default();
    let mut riconnessione_sincronizzata = false;
    loop {
        tokio::select! {
            cambiata = ricevitore.chiusura.changed() => {
                if cambiata.is_err() { break; }
                let motivo = ricevitore.chiusura.borrow().clone();
                if let Some(motivo) = motivo {
                    let _ = chiudi_socket(&mut socket, motivo).await;
                    break;
                }
            }
            evento = ricevitore.eventi.recv() => {
                let Some(evento) = evento else { break; };
                if invia_frame(&mut socket, &FrameServer::from(evento)).await.is_err() { break; }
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
                        let scartate_riconnessioni = match &frame {
                            FrameClient::SincronizzaRiconnessioni { scartate, .. } => *scartate,
                            _ => 0,
                        };
                        let richiesta = frame.richiesta().map(|id| id.as_str().to_owned());
                        let comando = match comando(frame, &sessione, &mut limiti, &mut riconnessione_sincronizzata) {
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

fn comando(
    frame: FrameClient,
    sessione: &SessionId,
    limiti: &mut LimitiConnessione,
    riconnessione_sincronizzata: &mut bool,
) -> Result<ComandoRelay, ErroreRelay> {
    let ora = Instant::now();
    match frame {
        FrameClient::SincronizzaRiconnessioni {
            richiesta,
            contatti,
            ..
        } => {
            if *riconnessione_sincronizzata {
                return Err(ErroreRelay::RichiestaNonValida);
            }
            limiti.contatto(ora)?;
            *riconnessione_sincronizzata = true;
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
            tipo,
            corpo,
        } => {
            limiti.messaggio(ora, corpo.as_str().len())?;
            Ok(ComandoRelay::Instrada {
                sessione: sessione.clone(),
                richiesta,
                destinatario,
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
                creatore_chiave_pubblica,
                epoca,
                firma,
                revoche,
            })
        }
        FrameClient::InviaInvitoGruppo {
            richiesta,
            group_id,
            nome,
            destinatario,
            creatore_nickname,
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
            tipo,
            corpo,
        } => {
            limiti.messaggio(ora, corpo.as_str().len())?;
            Ok(ComandoRelay::InstradaPairwiseGruppo {
                sessione: sessione.clone(),
                richiesta,
                group_id,
                destinatario,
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
        FrameClient::RispostaAutenticazione { .. } | FrameClient::SincronizzaBlocchi { .. } => {
            Err(ErroreRelay::RichiestaNonValida)
        }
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
            v: 3,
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
        MotivoChiusura::SessioneSostituita => (close_code::NORMAL, "session replaced"),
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
    SessionId::new(URL_SAFE_NO_PAD.encode::<[u8; 16]>(rand::random()))
        .expect("un identificativo casuale è sempre valido")
}

fn codice_errore_frame(errore: ErroreFrame) -> &'static str {
    CodiceErrore::from(errore).as_str()
}
