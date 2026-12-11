pub mod dispositivi;
pub mod gruppi;
pub mod identita;
pub mod relay;
pub mod relazioni;
pub mod sessioni;

pub use dispositivi::PAIRING_KEY_BUNDLE_TTL_SECS;
pub use relazioni::{BLOCK_TOMBSTONE_TTL_SECS, CONTACT_REQUEST_TTL_SECS};
