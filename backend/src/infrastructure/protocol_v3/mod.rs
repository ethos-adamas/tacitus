mod autenticatore_identita;
mod codici_errore;
mod frame;

pub use autenticatore_identita::{AutenticatoreProtocolloV3, frame_sfida};
pub use codici_errore::CodiceErrore;
pub use frame::{
    DispositivoWire, ErroreFrame, FrameClient, FrameServer, MembroGruppoWire, PasskeyIdentitaWire,
    RevocaDispositivoWire, RevocaGruppoWire, TIPI_FRAME_CLIENT_WIRE, TIPI_FRAME_SERVER_WIRE,
    codice_errore, parse_frame_client,
};
