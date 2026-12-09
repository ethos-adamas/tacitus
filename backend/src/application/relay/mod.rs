mod comandi;
mod eventi;
mod stato;

pub use comandi::ComandoRelay;
pub use eventi::{EventoRelay, EventoSessione, EventoSessioneAccodabile, MotivoChiusura};
pub use stato::{EsitoCodaRelay, EsitoRiconnessioni, Relay, SnapshotStatoRelay};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ErroreRelay {
    AutenticazioneFallita,
    DispositivoRevocato,
    CollisioneIdentita,
    ContattoNonDisponibile,
    RichiestaNonValida,
    TroppiIntenti,
    TroppeRichieste,
    CapacitaEsaurita,
    MembroGruppoRevocato,
    GruppoSciolto,
    GruppoNonDisponibile,
    TroppiGruppi,
    CodaOfflinePiena,
    PayloadTroppoGrande,
    ServizioNonDisponibile,
}
