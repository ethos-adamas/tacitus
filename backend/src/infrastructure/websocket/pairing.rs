use axum::extract::ws::WebSocket;
use sha2::{Digest, Sha256};

use crate::{
    application::{
        ports::{archivio_relay::PairingPrekeyRecord, coordinatore_relay::ErroreCoordinatore},
        relay::ErroreRelay,
    },
    domain::{
        dispositivi::{DeviceId, MAX_PAIRING_PREKEY_BYTES, PAIRING_PREKEY_TTL_SECS},
        identita::TacitusId,
        relay::RichiestaId,
    },
    infrastructure::{
        osservabilita::{CodiceErrore, Metriche},
        storage::{ErroreStorage, SqliteStore},
        wire::{FrameServer, VERSIONE_PROTOCOLLO, codice_errore},
    },
};

use super::connessione::{invia_errore, invia_frame};

/// Computes the canonical lowercase 64-character SHA-256 hex commitment for a pairing prekey bundle.
pub(super) fn calcola_commitment_hex(bundle: &str) -> String {
    let digest = Sha256::digest(bundle.as_bytes());
    let mut hex = String::with_capacity(64);
    for byte in digest {
        use std::fmt::Write as _;
        let _ = write!(&mut hex, "{byte:02x}");
    }
    hex
}

/// Persists an ephemeral PQ pairing prekey bundle off the `RelayActor` thread (TTL `600 s`, max `8 KiB`).
pub(super) async fn pubblica_prekey_pairing(
    store: SqliteStore,
    tacitus_id: TacitusId,
    device_id: DeviceId,
    bundle: String,
) -> Result<(String, i64), ErroreRelay> {
    if bundle.is_empty() {
        return Err(ErroreRelay::RichiestaNonValida);
    }
    if bundle.len() > MAX_PAIRING_PREKEY_BYTES {
        return Err(ErroreRelay::PayloadTroppoGrande);
    }
    let commitment = calcola_commitment_hex(&bundle);
    let ora = SqliteStore::now_unix_secs();
    let expires_at = ora.saturating_add(PAIRING_PREKEY_TTL_SECS);
    let commitment_clone = commitment.clone();
    let esito = tokio::task::spawn_blocking(move || {
        store.upsert_pairing_prekey(
            &tacitus_id,
            &device_id,
            &bundle,
            &commitment_clone,
            ora,
            expires_at,
        )
    })
    .await;
    match esito {
        Ok(Ok(())) => Ok((commitment, expires_at)),
        Ok(Err(ErroreStorage::PayloadTooLarge)) => Err(ErroreRelay::PayloadTroppoGrande),
        Ok(Err(ErroreStorage::InvalidData)) => Err(ErroreRelay::RichiestaNonValida),
        Ok(Err(_)) | Err(_) => Err(ErroreRelay::ServizioNonDisponibile),
    }
}

/// Reads an active PQ pairing prekey bundle from the non-blocking WAL reader connection off the actor thread.
pub(super) async fn recupera_prekey_pairing(
    store: SqliteStore,
    tacitus_id: TacitusId,
    device_id: DeviceId,
) -> Result<PairingPrekeyRecord, ErroreRelay> {
    let ora = SqliteStore::now_unix_secs();
    let esito =
        tokio::task::spawn_blocking(move || store.get_pairing_prekey(&tacitus_id, &device_id, ora))
            .await;
    match esito {
        Ok(Ok(Some(record))) => Ok(record),
        Ok(Ok(None)) => Err(ErroreRelay::ContattoNonDisponibile),
        Ok(Err(_)) | Err(_) => Err(ErroreRelay::ServizioNonDisponibile),
    }
}

/// Handles an authenticated `device.pairing.publish` request and writes the response frame.
/// Returns `false` if the underlying WebSocket send fails.
pub(super) async fn gestisci_pubblica_prekey(
    socket: &mut WebSocket,
    store: SqliteStore,
    metriche: &Metriche,
    richiesta: RichiestaId,
    tacitus_id: TacitusId,
    device_id: DeviceId,
    bundle: String,
) -> bool {
    match pubblica_prekey_pairing(store, tacitus_id, device_id.clone(), bundle).await {
        Ok((commitment, expires_at)) => invia_frame(
            socket,
            &FrameServer::PrekeyPairingPubblicato {
                v: VERSIONE_PROTOCOLLO,
                request_id: richiesta.as_str().to_owned(),
                device_id: device_id.as_str().to_owned(),
                commitment,
                expires_at,
            },
        )
        .await
        .is_ok(),
        Err(errore) => {
            metriche.registra_errore(CodiceErrore::from(errore));
            let _ = invia_errore(
                socket,
                Some(richiesta.as_str()),
                codice_errore(ErroreCoordinatore::Relay(errore)),
            )
            .await;
            true
        }
    }
}

/// Handles an authenticated `device.pairing.fetch` request and writes the response frame.
/// Returns `false` if the underlying WebSocket send fails.
pub(super) async fn gestisci_recupera_prekey(
    socket: &mut WebSocket,
    store: SqliteStore,
    metriche: &Metriche,
    richiesta: RichiestaId,
    tacitus_id: TacitusId,
    device_id: DeviceId,
) -> bool {
    match recupera_prekey_pairing(store, tacitus_id, device_id.clone()).await {
        Ok(record) => invia_frame(
            socket,
            &FrameServer::PrekeyPairingRecuperato {
                v: VERSIONE_PROTOCOLLO,
                request_id: richiesta.as_str().to_owned(),
                device_id: device_id.as_str().to_owned(),
                bundle: record.bundle_json,
                commitment: record.commitment_hex,
                expires_at: record.expires_at,
            },
        )
        .await
        .is_ok(),
        Err(errore) => {
            metriche.registra_errore(CodiceErrore::from(errore));
            let _ = invia_errore(
                socket,
                Some(richiesta.as_str()),
                codice_errore(ErroreCoordinatore::Relay(errore)),
            )
            .await;
            true
        }
    }
}
