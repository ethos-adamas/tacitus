mod autenticazione;
mod connessione;
mod gif;
mod limiti;
mod media;
mod pairing;
mod router;
mod verifica_pq;

pub use connessione::{
    MASSIMA_DIMENSIONE_FRAME, WS_CLOSE_DEVICE_REVOKED_CODE, WS_CLOSE_DEVICE_REVOKED_REASON,
    WS_CLOSE_SESSION_REPLACED_REASON,
};
pub use router::{crea_router, crea_router_con_metriche};
