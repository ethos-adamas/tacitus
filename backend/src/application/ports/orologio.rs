use std::{
    sync::atomic::{AtomicI64, Ordering},
    time::{SystemTime, UNIX_EPOCH},
};

/// Port astratto per leggere il tempo Unix corrente in secondi (deterministico nei test).
pub trait Orologio: Send + Sync {
    fn ora_unix_secondi(&self) -> i64;
}

/// Orologio di produzione basato su `SystemTime::now()`.
#[derive(Clone, Copy, Debug, Default)]
pub struct OrologioDiSistema;

impl Orologio for OrologioDiSistema {
    fn ora_unix_secondi(&self) -> i64 {
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_secs() as i64
    }
}

/// Orologio deterministico controllabile nei test per verificare scadenze TTL senza `sleep`.
#[derive(Debug)]
pub struct OrologioFisso {
    istante: AtomicI64,
}

impl OrologioFisso {
    pub fn new(istante_unix_secondi: i64) -> Self {
        Self {
            istante: AtomicI64::new(istante_unix_secondi),
        }
    }

    pub fn imposta(&self, istante_unix_secondi: i64) {
        self.istante.store(istante_unix_secondi, Ordering::SeqCst);
    }

    pub fn avanza(&self, secondi: i64) -> i64 {
        let precedente = self.istante.fetch_add(secondi, Ordering::SeqCst);
        precedente.saturating_add(secondi)
    }
}

impl Orologio for OrologioFisso {
    fn ora_unix_secondi(&self) -> i64 {
        self.istante.load(Ordering::SeqCst)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn orologio_fisso_legge_imposta_e_avanza_deterministically() {
        // Given: an OrologioFisso pinned at t0 = 1_700_000_000
        let orologio = OrologioFisso::new(1_700_000_000);
        assert_eq!(orologio.ora_unix_secondi(), 1_700_000_000);

        // When: advancing by 600s and explicitly setting a new timestamp
        let dopo = orologio.avanza(600);
        assert_eq!(dopo, 1_700_000_600);
        assert_eq!(orologio.ora_unix_secondi(), 1_700_000_600);

        orologio.imposta(2_000_000_000);

        // Then: the clock reflects the exact configured instant
        assert_eq!(orologio.ora_unix_secondi(), 2_000_000_000);
    }
}
