mod autenticatore_identita;
mod client;
mod codec;
mod codici_errore;
mod server;

pub use autenticatore_identita::{AutenticatoreProtocolloV3, frame_sfida};
pub use client::{FrameClient, TIPI_FRAME_CLIENT_WIRE, parse_frame_client};
pub use codec::VERSIONE_PROTOCOLLO;
pub use codici_errore::{CodiceErrore, ErroreFrame};
pub use server::{
    CambioRuoloWire, DispositivoWire, FrameServer, IceServerConfigWire, MembroGruppoWire,
    PartecipanteChiamataGruppoWire, PasskeyIdentitaWire, RevocaDispositivoWire, RevocaGruppoWire,
    TIPI_FRAME_SERVER_WIRE, codice_errore,
};
