use crate::application::{ports::coordinatore_relay::ErroreCoordinatore, relay::ErroreRelay};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CodiceErrore {
    ServerBusy = 0,
    ServerUnavailable = 1,
    AuthenticationFailed = 2,
    IdentityCollision = 3,
    ContactUnavailable = 4,
    InvalidRequest = 5,
    TooManyContacts = 6,
    GroupMemberRevoked = 7,
    GroupDissolved = 8,
    GroupUnavailable = 9,
    TooManyGroups = 10,
    PayloadTooLarge = 11,
    OfflineQueueFull = 12,
    RateLimited = 13,
    DeviceRevoked = 14,
}

impl CodiceErrore {
    pub const TUTTI: [(Self, &'static str); 15] = [
        (Self::ServerBusy, "server_busy"),
        (Self::ServerUnavailable, "server_unavailable"),
        (Self::AuthenticationFailed, "authentication_failed"),
        (Self::IdentityCollision, "identity_collision"),
        (Self::ContactUnavailable, "contact_unavailable"),
        (Self::InvalidRequest, "invalid_request"),
        (Self::TooManyContacts, "too_many_contacts"),
        (Self::GroupMemberRevoked, "group_member_revoked"),
        (Self::GroupDissolved, "group_dissolved"),
        (Self::GroupUnavailable, "group_unavailable"),
        (Self::TooManyGroups, "too_many_groups"),
        (Self::PayloadTooLarge, "payload_too_large"),
        (Self::OfflineQueueFull, "offline_queue_full"),
        (Self::RateLimited, "rate_limited"),
        (Self::DeviceRevoked, "device_revoked"),
    ];

    pub const fn as_str(self) -> &'static str {
        Self::TUTTI[self as usize].1
    }
}

impl From<ErroreRelay> for CodiceErrore {
    fn from(errore: ErroreRelay) -> Self {
        match errore {
            ErroreRelay::AutenticazioneFallita => Self::AuthenticationFailed,
            ErroreRelay::CollisioneIdentita => Self::IdentityCollision,
            ErroreRelay::DispositivoRevocato => Self::DeviceRevoked,
            ErroreRelay::ContattoNonDisponibile => Self::ContactUnavailable,
            ErroreRelay::RichiestaNonValida => Self::InvalidRequest,
            ErroreRelay::CapacitaEsaurita => Self::ServerBusy,
            ErroreRelay::TroppiIntenti => Self::TooManyContacts,
            ErroreRelay::TroppeRichieste => Self::RateLimited,
            ErroreRelay::MembroGruppoRevocato => Self::GroupMemberRevoked,
            ErroreRelay::GruppoSciolto => Self::GroupDissolved,
            ErroreRelay::GruppoNonDisponibile => Self::GroupUnavailable,
            ErroreRelay::TroppiGruppi => Self::TooManyGroups,
            ErroreRelay::CodaOfflinePiena => Self::OfflineQueueFull,
            ErroreRelay::PayloadTroppoGrande => Self::PayloadTooLarge,
            ErroreRelay::ServizioNonDisponibile => Self::ServerUnavailable,
        }
    }
}

impl From<ErroreCoordinatore> for CodiceErrore {
    fn from(errore: ErroreCoordinatore) -> Self {
        match errore {
            ErroreCoordinatore::ServerOccupato => Self::ServerBusy,
            ErroreCoordinatore::ActorTerminato => Self::ServerUnavailable,
            ErroreCoordinatore::Relay(errore) => Self::from(errore),
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ErroreFrame {
    NonValido,
    VersioneNonSupportata,
    DatiTroppoGrandi,
}

impl From<ErroreFrame> for CodiceErrore {
    fn from(errore: ErroreFrame) -> Self {
        match errore {
            ErroreFrame::NonValido | ErroreFrame::VersioneNonSupportata => Self::InvalidRequest,
            ErroreFrame::DatiTroppoGrandi => Self::PayloadTooLarge,
        }
    }
}
