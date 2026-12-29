use crate::{
    application::{ports::archivio_relay::ArchivioIdentita, relay::ErroreRelay},
    domain::{
        gruppi::{
            GroupId, ModificaRuolo, ModificaRuoloVerificata, documento_creatore_atteso,
            verifica_certificato_membro,
        },
        identita::TacitusId,
    },
    infrastructure::wire::FrameClient,
};

/// Batches exceeding this signature count are offloaded to Tokio's blocking pool before touching `RelayActor`.
const SOGLIA_SPAWN_BLOCKING_FIRME: usize = 4;

/// Anche per un dispositivo collegato la firma è dell'Identità, non della chiave dispositivo.
pub(super) async fn preverifica_ruolo_gruppo(
    archivio: impl ArchivioIdentita + 'static,
    mittente: TacitusId,
    group_id: GroupId,
    modifica: ModificaRuolo,
) -> Result<ModificaRuoloVerificata, ErroreRelay> {
    tokio::task::spawn_blocking(move || {
        let chiave = archivio
            .leggi_meta_identita(&mittente)
            .map_err(|_| ErroreRelay::ServizioNonDisponibile)?
            .and_then(|meta| meta.public_key)
            .ok_or(ErroreRelay::RichiestaNonValida)?;
        ModificaRuoloVerificata::verifica(group_id, mittente, chiave, modifica)
            .map_err(|_| ErroreRelay::RichiestaNonValida)
    })
    .await
    .map_err(|_| ErroreRelay::ServizioNonDisponibile)?
}

/// Performs pre-actor hybrid `P-256 + ML-DSA-65` signature verification on WebSocket connection tasks
/// so `TokioRelayActor` never stalls on PQ verification batches.
pub(super) async fn preverifica_frame(
    frame: FrameClient,
    tacitus_id: &TacitusId,
) -> Result<FrameClient, ErroreRelay> {
    match frame {
        FrameClient::SincronizzaRiconnessioni {
            richiesta,
            mut contatti,
            scartate,
        } => {
            let beneficiario = tacitus_id.clone();
            if contatti.len() > SOGLIA_SPAWN_BLOCKING_FIRME {
                contatti = tokio::task::spawn_blocking(move || {
                    for voce in &mut contatti {
                        let _ = voce.preverifica_beneficiario(&beneficiario);
                    }
                    contatti
                })
                .await
                .map_err(|_| ErroreRelay::ServizioNonDisponibile)?;
            } else {
                for voce in &mut contatti {
                    let _ = voce.preverifica_beneficiario(&beneficiario);
                }
            }
            Ok(FrameClient::SincronizzaRiconnessioni {
                richiesta,
                contatti,
                scartate,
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
            if let Some(ref id_nick) = creatore_identity_nickname {
                let total_sigs = 1 + revoche.len();
                let gid_c = group_id.clone();
                let nome_c = nome.clone();
                let cid_c = creatore_id.clone();
                let nick_c = id_nick.clone();
                let pk_c = creatore_chiave_pubblica.clone();
                let mittente = tacitus_id.clone();
                let firma_c = firma.clone();
                let revoche_c = revoche.clone();
                let verifica = move || -> Result<(), ErroreRelay> {
                    let creatore_doc = documento_creatore_atteso(&cid_c, &nick_c, &pk_c)
                        .map_err(|_| ErroreRelay::RichiestaNonValida)?;
                    if !verifica_certificato_membro(
                        &gid_c,
                        &creatore_doc,
                        &mittente,
                        epoca,
                        &nome_c,
                        &firma_c,
                    ) {
                        return Err(ErroreRelay::RichiestaNonValida);
                    }
                    for revoca in &revoche_c {
                        if !revoca.verifica(&gid_c, &creatore_doc) {
                            return Err(ErroreRelay::RichiestaNonValida);
                        }
                    }
                    Ok(())
                };
                if total_sigs > SOGLIA_SPAWN_BLOCKING_FIRME {
                    tokio::task::spawn_blocking(verifica)
                        .await
                        .map_err(|_| ErroreRelay::ServizioNonDisponibile)??;
                } else {
                    verifica()?;
                }
            }
            Ok(FrameClient::UniscitiAlGruppo {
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
        other => Ok(other),
    }
}
