use crate::application::relay::{ComandoRelay, ErroreRelay, EventoRelay};

use super::{
    EsitoCodaRelay, EsitoRiconnessioni, Relay,
    chiamate::{
        ComandoAccettaChiamata, ComandoChiudiChiamata, ComandoIceChiamata, ComandoInvitaChiamata,
        ComandoSegnaleChiamataGruppo, ComandoStatoMediaChiamata,
    },
    gruppi::{
        ComandoInstradamentoPairwiseGruppo, ComandoInvioInvitoGruppo, ComandoRimozioneMembroGruppo,
        ComandoUnioneGruppo,
    },
    relazioni::ComandoInstradamento,
};

impl Relay {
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
            ComandoRelay::SincronizzaRevocheGruppo {
                sessione,
                richiesta,
                group_id,
                offset,
                revoche,
            } => self.sincronizza_revoche_gruppo(
                &sessione,
                richiesta,
                group_id,
                offset,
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
            ComandoRelay::AggiornaRuoloGruppo {
                sessione,
                richiesta,
                modifica,
            } => self.aggiorna_ruolo_gruppo(sessione, richiesta, modifica, &mut esito_coda),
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
}
