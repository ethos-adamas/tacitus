use std::{process::ExitCode, sync::Arc, time::Duration};

use tacitus_backend::{
    application::ports::coordinatore_relay::CoordinatoreRelay,
    infrastructure::{
        actors::avvia_relay_actor_con_persistenza,
        configurazione::Configurazione,
        osservabilita::{self, Metriche},
        push::{PUSH_CHANNEL_CAPACITY, avvia_web_push_worker},
        storage::SqliteStore,
        websocket::crea_router_con_metriche,
        wire::VERSIONE_PROTOCOLLO,
    },
};
use tokio::{
    net::TcpListener,
    sync::{mpsc, watch},
    time::timeout,
};
use tracing::{error, info};

const CAPACITA_MAILBOX_RELAY: usize = 1_024;
const TIMEOUT_ARRESTO: Duration = Duration::from_secs(10);

#[tokio::main]
async fn main() -> ExitCode {
    osservabilita::inizializza();
    match esegui().await {
        Ok(()) => ExitCode::SUCCESS,
        Err(errore) => {
            error!(evento = "arresto_anomalo", errore = %errore);
            ExitCode::FAILURE
        }
    }
}

async fn esegui() -> Result<(), Box<dyn std::error::Error>> {
    let configurazione = Configurazione::da_ambiente()?;
    let indirizzo = configurazione.indirizzo;
    let indirizzo_metriche = configurazione.indirizzo_metriche;
    let store = SqliteStore::open(configurazione.database_path.as_deref())?;
    let metriche = Metriche::new();
    let (push_tx, push_worker) = if let Some(vapid) = configurazione.vapid.clone() {
        let (push_tx, push_rx) = mpsc::channel(PUSH_CHANNEL_CAPACITY);
        let worker =
            avvia_web_push_worker(push_rx, Arc::new(store.clone()), metriche.clone(), vapid);
        info!(evento = "web_push_abilitato");
        (Some(push_tx), Some(worker))
    } else {
        info!(evento = "web_push_disabilitato");
        (None, None)
    };
    let (relay, mut actor) =
        avvia_relay_actor_con_persistenza(CAPACITA_MAILBOX_RELAY, metriche.clone(), store, push_tx);
    let router = crea_router_con_metriche(relay.clone(), configurazione, metriche.clone());
    let listener = TcpListener::bind(indirizzo).await?;
    let (arresto, mut arresto_ricevuto) = watch::channel(false);
    let mut server = tokio::spawn(async move {
        axum::serve(
            listener,
            router.into_make_service_with_connect_info::<std::net::SocketAddr>(),
        )
        .with_graceful_shutdown(async move {
            let _ = arresto_ricevuto.changed().await;
        })
        .await
    });
    let mut arresto_metriche = arresto.subscribe();
    let mut metrics_server = if let Some(indirizzo_metriche) = indirizzo_metriche {
        let listener_metriche = TcpListener::bind(indirizzo_metriche).await?;
        let router_metriche = osservabilita::crea_router_metriche(metriche);
        info!(evento = "metriche_avviate", %indirizzo_metriche);
        tokio::spawn(async move {
            axum::serve(listener_metriche, router_metriche)
                .with_graceful_shutdown(async move {
                    let _ = arresto_metriche.changed().await;
                })
                .await
        })
    } else {
        tokio::spawn(async move {
            let _ = arresto_metriche.changed().await;
            Ok(())
        })
    };
    info!(
        evento = "backend_avviato",
        %indirizzo,
        protocollo = VERSIONE_PROTOCOLLO
    );

    tokio::select! {
        segnale = segnale_arresto() => {
            segnale?;
            arresto.send_replace(true);
            relay.arresta().await.map_err(|errore| format!("arresto relay fallito: {errore:?}"))?;
            timeout(TIMEOUT_ARRESTO, &mut server).await???;
            timeout(TIMEOUT_ARRESTO, &mut metrics_server).await???;
            actor.await?;
            if let Some(worker) = push_worker {
                let _ = timeout(TIMEOUT_ARRESTO, worker).await;
            }
            Ok(())
        }
        risultato = &mut actor => {
            arresto.send_replace(true);
            let _ = timeout(TIMEOUT_ARRESTO, &mut server).await;
            let _ = timeout(TIMEOUT_ARRESTO, &mut metrics_server).await;
            risultato?;
            if let Some(worker) = push_worker {
                let _ = timeout(TIMEOUT_ARRESTO, worker).await;
            }
            Err("RelayActor terminato inaspettatamente".into())
        }
        risultato = &mut server => {
            arresto.send_replace(true);
            risultato??;
            relay.arresta().await.map_err(|errore| format!("arresto relay fallito: {errore:?}"))?;
            timeout(TIMEOUT_ARRESTO, &mut metrics_server).await???;
            actor.await?;
            if let Some(worker) = push_worker {
                let _ = timeout(TIMEOUT_ARRESTO, worker).await;
            }
            Ok(())
        }
        risultato = &mut metrics_server => {
            arresto.send_replace(true);
            risultato??;
            relay.arresta().await.map_err(|errore| format!("arresto relay fallito: {errore:?}"))?;
            timeout(TIMEOUT_ARRESTO, &mut server).await???;
            actor.await?;
            if let Some(worker) = push_worker {
                let _ = timeout(TIMEOUT_ARRESTO, worker).await;
            }
            Err("Server metriche terminato inaspettatamente".into())
        }
    }
}

async fn segnale_arresto() -> Result<(), Box<dyn std::error::Error>> {
    #[cfg(unix)]
    {
        let mut terminate =
            tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())?;
        tokio::select! {
            risultato = tokio::signal::ctrl_c() => risultato?,
            _ = terminate.recv() => {},
        }
    }
    #[cfg(not(unix))]
    tokio::signal::ctrl_c().await?;
    Ok(())
}
