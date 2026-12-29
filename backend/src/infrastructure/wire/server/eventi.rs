use crate::application::relay::EventoSessione;

use super::{FrameServer, auth, chiamate, contatti, dispositivi, gruppi};

impl From<EventoSessione> for FrameServer {
    fn from(evento: EventoSessione) -> Self {
        match evento {
            e @ (EventoSessione::AutenticazioneCompletata { .. }
            | EventoSessione::CodaOfflineDrenata
            | EventoSessione::NicknameIdentitaAggiornato { .. }) => auth::da_evento(e),
            e @ (EventoSessione::IntentoConfermato { .. }
            | EventoSessione::RichiestaContattoInviata { .. }
            | EventoSessione::RichiestaContattoRicevuta { .. }
            | EventoSessione::RichiestaContattoRimossa { .. }
            | EventoSessione::RelazioneStabilita { .. }
            | EventoSessione::RiconnessioneSincronizzata { .. }
            | EventoSessione::RelazioneTerminata { .. }
            | EventoSessione::RelazioneRimossa { .. }
            | EventoSessione::BloccoConfermato { .. }
            | EventoSessione::SbloccoConfermato { .. }
            | EventoSessione::PresenzaCambiata { .. }
            | EventoSessione::PayloadInviato { .. }
            | EventoSessione::PayloadRicevuto { .. }
            | EventoSessione::NicknameContattoAggiornato { .. }) => contatti::da_evento(e),
            e @ (EventoSessione::StatoGruppo { .. }
            | EventoSessione::RuoliGruppoAggiornati { .. }
            | EventoSessione::RevocheGruppoSincronizzate { .. }
            | EventoSessione::MembroGruppoOnline { .. }
            | EventoSessione::MembroGruppoOffline { .. }
            | EventoSessione::MembroGruppoUscito { .. }
            | EventoSessione::MembroGruppoRimosso { .. }
            | EventoSessione::GruppoSciolto { .. }
            | EventoSessione::InvitoGruppoRicevuto { .. }
            | EventoSessione::InvitoGruppoInviato { .. }
            | EventoSessione::InvitoGruppoAnnullato { .. }
            | EventoSessione::InvitoGruppoAccettato { .. }
            | EventoSessione::InvitoGruppoRifiutato { .. }
            | EventoSessione::PayloadPairwiseGruppoInviato { .. }
            | EventoSessione::PayloadPairwiseGruppoRicevuto { .. }
            | EventoSessione::MessaggioGruppoInviato { .. }
            | EventoSessione::MessaggioGruppoRicevuto { .. }
            | EventoSessione::GruppoAbbandonato { .. }
            | EventoSessione::GruppoEliminato { .. }
            | EventoSessione::NicknameMembroGruppoAggiornato { .. }) => gruppi::da_evento(e),
            e @ (EventoSessione::PasskeyRegistrata { .. }
            | EventoSessione::DispositivoAutorizzato { .. }
            | EventoSessione::DispositivoRevocato { .. }
            | EventoSessione::StatoDispositivi { .. }
            | EventoSessione::PresenzaDispositivoCambiata { .. }
            | EventoSessione::SyncDispositivoInviato { .. }
            | EventoSessione::SyncDispositivoRicevuto { .. }) => dispositivi::da_evento(e),
            e @ (EventoSessione::ChiamataInviata { .. }
            | EventoSessione::ChiamataInvitata { .. }
            | EventoSessione::ChiamataAccettata { .. }
            | EventoSessione::IceChiamataRicevuto { .. }
            | EventoSessione::ChiamataTerminata { .. }
            | EventoSessione::StatoMediaChiamataRicevuto { .. }
            | EventoSessione::StatoChiamataGruppo { .. }
            | EventoSessione::PartecipanteChiamataGruppoEntrato { .. }
            | EventoSessione::PartecipanteChiamataGruppoUscito { .. }
            | EventoSessione::SegnaleChiamataGruppoRicevuto { .. }) => chiamate::da_evento(e),
        }
    }
}
