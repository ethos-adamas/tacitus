mod auth;
mod chiamate;
mod contatti;
mod dispositivi;
mod gruppi;

use serde::Deserialize;

use crate::domain::{
    chiamate::{CallId, MotivoFineChiamata, TipoSegnaleChiamataGruppo},
    dispositivi::{
        CertificatoDispositivo, DeviceId, PasskeyIdentita, RevocaDispositivo, TipoSyncDispositivo,
    },
    gruppi::{GroupId, ModificaRuolo, NomeGruppo, RevocaGruppo, TipoPayloadPairwiseGruppo},
    identita::{Nickname, TacitusId},
    relay::{CorpoCifrato, RichiestaId, TipoPayload},
    relazioni::{RicevutaRiconnessione, RispostaRichiestaContatto},
};

use super::{codec::VERSIONE_PROTOCOLLO, codici_errore::ErroreFrame};

pub const TIPI_FRAME_CLIENT_WIRE: &[&str] = &[
    "auth.respond",
    "contact.blocks.sync",
    "contact.reconnect.sync",
    "contact.add",
    "contact.cancel",
    "contact.request",
    "contact.request.cancel",
    "contact.request.respond",
    "contact.remove",
    "contact.block",
    "contact.unblock",
    "handshake.send",
    "message.send",
    "group.join",
    "group.revocations.sync",
    "group.invite.send",
    "group.invite.cancel",
    "group.invite.respond",
    "group.roles.update",
    "group.member.remove",
    "group.delete",
    "group.leave",
    "group.pairwise.send",
    "group.message.send",
    "push.subscribe",
    "push.unsubscribe",
    "device.passkey.register",
    "device.authorize",
    "device.revoke",
    "device.list",
    "device.sync.send",
    "device.pairing.publish",
    "device.pairing.fetch",
    "identity.nickname.update",
    "call.invite",
    "call.accept",
    "call.ice",
    "call.hangup",
    "call.media_state",
    "group.call.join",
    "group.call.leave",
    "group.call.signal",
];

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum FrameClient {
    RispostaAutenticazione {
        nickname: String,
        identity_nickname: Option<String>,
        chiave_pubblica: String,
        firma: String,
        features: Vec<String>,
        device_id: Option<DeviceId>,
        label: Option<String>,
        tacitus_id: Option<TacitusId>,
    },
    SincronizzaBlocchi {
        blocchi: Vec<TacitusId>,
    },
    SincronizzaRiconnessioni {
        richiesta: RichiestaId,
        contatti: Vec<RicevutaRiconnessione>,
        scartate: usize,
    },
    CreaIntento {
        richiesta: RichiestaId,
        destinatario: TacitusId,
    },
    AnnullaIntento {
        richiesta: RichiestaId,
        destinatario: TacitusId,
    },
    InviaRichiestaContatto {
        richiesta: RichiestaId,
        destinatario: TacitusId,
        pow_nonce: u64,
    },
    AnnullaRichiestaContatto {
        richiesta: RichiestaId,
        destinatario: TacitusId,
    },
    RispondiRichiestaContatto {
        richiesta: RichiestaId,
        mittente_richiesta: TacitusId,
        azione: RispostaRichiestaContatto,
    },
    RimuoviContatto {
        richiesta: RichiestaId,
        destinatario: TacitusId,
    },
    Blocca {
        richiesta: RichiestaId,
        destinatario: TacitusId,
    },
    Sblocca {
        richiesta: RichiestaId,
        destinatario: TacitusId,
    },
    Instrada {
        richiesta: RichiestaId,
        destinatario: TacitusId,
        destinatario_device_id: Option<DeviceId>,
        tipo: TipoPayload,
        corpo: CorpoCifrato,
    },
    UniscitiAlGruppo {
        richiesta: RichiestaId,
        group_id: GroupId,
        nome: NomeGruppo,
        creatore_id: TacitusId,
        creatore_nickname: String,
        creatore_identity_nickname: Option<String>,
        creatore_chiave_pubblica: Vec<u8>,
        epoca: u64,
        firma: Vec<u8>,
        revoche: Vec<RevocaGruppo>,
    },
    SincronizzaRevocheGruppo {
        richiesta: RichiestaId,
        group_id: GroupId,
        offset: usize,
        revoche: Vec<RevocaGruppo>,
    },
    InviaInvitoGruppo {
        richiesta: RichiestaId,
        group_id: GroupId,
        nome: NomeGruppo,
        destinatario: TacitusId,
        creatore_nickname: String,
        creatore_identity_nickname: Option<String>,
        creatore_chiave_pubblica: Vec<u8>,
        epoca: u64,
        firma: Vec<u8>,
    },
    AnnullaInvitoGruppo {
        richiesta: RichiestaId,
        group_id: GroupId,
        destinatario: TacitusId,
    },
    RispondiInvitoGruppo {
        richiesta: RichiestaId,
        group_id: GroupId,
        accettato: bool,
    },
    AggiornaRuoloGruppo {
        richiesta: RichiestaId,
        group_id: GroupId,
        modifica: ModificaRuolo,
    },
    RimuoviMembroGruppo {
        richiesta: RichiestaId,
        group_id: GroupId,
        destinatario: TacitusId,
        epoca: u64,
        firma: Vec<u8>,
    },
    EliminaGruppo {
        richiesta: RichiestaId,
        group_id: GroupId,
        firma: Vec<u8>,
    },
    AbbandonaGruppo {
        richiesta: RichiestaId,
        group_id: GroupId,
    },
    InstradaPairwiseGruppo {
        richiesta: RichiestaId,
        group_id: GroupId,
        destinatario: TacitusId,
        destinatario_device_id: Option<DeviceId>,
        tipo: TipoPayloadPairwiseGruppo,
        corpo: CorpoCifrato,
    },
    InstradaMessaggioGruppo {
        richiesta: RichiestaId,
        group_id: GroupId,
        corpo: CorpoCifrato,
    },
    IscriviPush {
        richiesta: RichiestaId,
        endpoint: String,
        p256dh: String,
        auth: String,
    },
    DisiscriviPush {
        richiesta: RichiestaId,
        endpoint: String,
    },
    RegistraPasskey {
        richiesta: RichiestaId,
        passkey: PasskeyIdentita,
    },
    AutorizzaDispositivo {
        richiesta: RichiestaId,
        certificato: CertificatoDispositivo,
        key_bundle: Option<String>,
    },
    RevocaDispositivo {
        richiesta: RichiestaId,
        revoca: RevocaDispositivo,
    },
    ElencaDispositivi {
        richiesta: RichiestaId,
    },
    InstradaSyncDispositivo {
        richiesta: RichiestaId,
        destinatario_device_id: Option<DeviceId>,
        tipo: TipoSyncDispositivo,
        corpo: CorpoCifrato,
    },
    PubblicaPrekeyPairing {
        richiesta: RichiestaId,
        tacitus_id: TacitusId,
        device_id: DeviceId,
        bundle: String,
    },
    RecuperaPrekeyPairing {
        richiesta: RichiestaId,
        device_id: DeviceId,
    },
    AggiornaNickname {
        richiesta: Option<RichiestaId>,
        nickname: Nickname,
        updated_at: u64,
        firma: Vec<u8>,
    },
    InvitaChiamata {
        richiesta: RichiestaId,
        destinatario: TacitusId,
        call_id: CallId,
        video: bool,
        corpo: CorpoCifrato,
    },
    AccettaChiamata {
        richiesta: RichiestaId,
        destinatario: TacitusId,
        destinatario_device_id: Option<DeviceId>,
        call_id: CallId,
        video: bool,
        corpo: CorpoCifrato,
    },
    InviaIceChiamata {
        richiesta: RichiestaId,
        destinatario: TacitusId,
        destinatario_device_id: Option<DeviceId>,
        call_id: CallId,
        corpo: CorpoCifrato,
    },
    ChiudiChiamata {
        richiesta: RichiestaId,
        destinatario: TacitusId,
        destinatario_device_id: Option<DeviceId>,
        call_id: CallId,
        motivo: MotivoFineChiamata,
    },
    AggiornaStatoMediaChiamata {
        richiesta: RichiestaId,
        destinatario: TacitusId,
        destinatario_device_id: Option<DeviceId>,
        call_id: CallId,
        corpo: CorpoCifrato,
    },
    UniscitiChiamataGruppo {
        richiesta: RichiestaId,
        group_id: GroupId,
        video: bool,
    },
    LasciaChiamataGruppo {
        richiesta: RichiestaId,
        group_id: GroupId,
    },
    SegnalaChiamataGruppo {
        richiesta: RichiestaId,
        group_id: GroupId,
        destinatario: TacitusId,
        destinatario_device_id: Option<DeviceId>,
        tipo: TipoSegnaleChiamataGruppo,
        corpo: CorpoCifrato,
    },
}

impl FrameClient {
    pub fn richiesta(&self) -> Option<&RichiestaId> {
        match self {
            Self::SincronizzaRiconnessioni { richiesta, .. }
            | Self::CreaIntento { richiesta, .. }
            | Self::AnnullaIntento { richiesta, .. }
            | Self::InviaRichiestaContatto { richiesta, .. }
            | Self::AnnullaRichiestaContatto { richiesta, .. }
            | Self::RispondiRichiestaContatto { richiesta, .. }
            | Self::RimuoviContatto { richiesta, .. }
            | Self::Blocca { richiesta, .. }
            | Self::Sblocca { richiesta, .. }
            | Self::Instrada { richiesta, .. }
            | Self::UniscitiAlGruppo { richiesta, .. }
            | Self::SincronizzaRevocheGruppo { richiesta, .. }
            | Self::InviaInvitoGruppo { richiesta, .. }
            | Self::AnnullaInvitoGruppo { richiesta, .. }
            | Self::RispondiInvitoGruppo { richiesta, .. }
            | Self::AggiornaRuoloGruppo { richiesta, .. }
            | Self::RimuoviMembroGruppo { richiesta, .. }
            | Self::EliminaGruppo { richiesta, .. }
            | Self::AbbandonaGruppo { richiesta, .. }
            | Self::InstradaPairwiseGruppo { richiesta, .. }
            | Self::InstradaMessaggioGruppo { richiesta, .. }
            | Self::IscriviPush { richiesta, .. }
            | Self::DisiscriviPush { richiesta, .. }
            | Self::RegistraPasskey { richiesta, .. }
            | Self::AutorizzaDispositivo { richiesta, .. }
            | Self::RevocaDispositivo { richiesta, .. }
            | Self::ElencaDispositivi { richiesta, .. }
            | Self::InstradaSyncDispositivo { richiesta, .. }
            | Self::PubblicaPrekeyPairing { richiesta, .. }
            | Self::RecuperaPrekeyPairing { richiesta, .. }
            | Self::InvitaChiamata { richiesta, .. }
            | Self::AccettaChiamata { richiesta, .. }
            | Self::InviaIceChiamata { richiesta, .. }
            | Self::ChiudiChiamata { richiesta, .. }
            | Self::AggiornaStatoMediaChiamata { richiesta, .. }
            | Self::UniscitiChiamataGruppo { richiesta, .. }
            | Self::LasciaChiamataGruppo { richiesta, .. }
            | Self::SegnalaChiamataGruppo { richiesta, .. } => Some(richiesta),
            Self::AggiornaNickname { richiesta, .. } => richiesta.as_ref(),
            Self::RispostaAutenticazione { .. } | Self::SincronizzaBlocchi { .. } => None,
        }
    }
}

#[derive(Deserialize)]
#[serde(tag = "type")]
enum FrameClientWire {
    #[serde(rename = "auth.respond")]
    RispostaAutenticazione(auth::RispostaAutenticazioneWire),
    #[serde(rename = "contact.blocks.sync")]
    SincronizzaBlocchi(contatti::SincronizzaBlocchiWire),
    #[serde(rename = "contact.reconnect.sync")]
    SincronizzaRiconnessioni(contatti::SincronizzaRiconnessioniWire),
    #[serde(rename = "contact.add")]
    CreaIntento(contatti::ContattoDestinatarioWire),
    #[serde(rename = "contact.cancel")]
    AnnullaIntento(contatti::ContattoDestinatarioWire),
    #[serde(rename = "contact.request")]
    InviaRichiestaContatto(contatti::InviaRichiestaContattoWire),
    #[serde(rename = "contact.request.cancel")]
    AnnullaRichiestaContatto(contatti::ContattoDestinatarioWire),
    #[serde(rename = "contact.request.respond")]
    RispondiRichiestaContatto(contatti::RispondiRichiestaContattoWire),
    #[serde(rename = "contact.remove")]
    RimuoviContatto(contatti::ContattoDestinatarioWire),
    #[serde(rename = "contact.block")]
    Blocca(contatti::ContattoDestinatarioWire),
    #[serde(rename = "contact.unblock")]
    Sblocca(contatti::ContattoDestinatarioWire),
    #[serde(rename = "handshake.send")]
    InviaHandshake(contatti::PayloadDirettoWire),
    #[serde(rename = "message.send")]
    InviaMessaggio(contatti::PayloadDirettoWire),
    #[serde(rename = "group.join")]
    UniscitiAlGruppo(gruppi::UniscitiAlGruppoWire),
    #[serde(rename = "group.revocations.sync")]
    SincronizzaRevocheGruppo(gruppi::SincronizzaRevocheGruppoWire),
    #[serde(rename = "group.invite.send")]
    InviaInvitoGruppo(gruppi::InviaInvitoGruppoWire),
    #[serde(rename = "group.invite.cancel")]
    AnnullaInvitoGruppo(gruppi::AnnullaInvitoGruppoWire),
    #[serde(rename = "group.invite.respond")]
    RispondiInvitoGruppo(gruppi::RispondiInvitoGruppoWire),
    #[serde(rename = "group.roles.update")]
    AggiornaRuoloGruppo(gruppi::AggiornaRuoloGruppoWire),
    #[serde(rename = "group.member.remove")]
    RimuoviMembroGruppo(gruppi::RimuoviMembroGruppoWire),
    #[serde(rename = "group.delete")]
    EliminaGruppo(gruppi::EliminaGruppoWire),
    #[serde(rename = "group.leave")]
    AbbandonaGruppo(gruppi::AbbandonaGruppoWire),
    #[serde(rename = "group.pairwise.send")]
    InstradaPairwiseGruppo(gruppi::InstradaPairwiseGruppoWire),
    #[serde(rename = "group.message.send")]
    InstradaMessaggioGruppo(gruppi::InstradaMessaggioGruppoWire),
    #[serde(rename = "push.subscribe")]
    IscriviPush(auth::IscriviPushWire),
    #[serde(rename = "push.unsubscribe")]
    DisiscriviPush(auth::DisiscriviPushWire),
    #[serde(rename = "device.passkey.register")]
    RegistraPasskey(dispositivi::RegistraPasskeyWire),
    #[serde(rename = "device.authorize")]
    AutorizzaDispositivo(dispositivi::AutorizzaDispositivoWire),
    #[serde(rename = "device.revoke")]
    RevocaDispositivo(dispositivi::RevocaDispositivoIngressoWire),
    #[serde(rename = "device.list")]
    ElencaDispositivi(dispositivi::ElencaDispositiviWire),
    #[serde(rename = "device.sync.send")]
    InstradaSyncDispositivo(dispositivi::InstradaSyncDispositivoWire),
    #[serde(rename = "device.pairing.publish")]
    PubblicaPrekeyPairing(dispositivi::PubblicaPrekeyPairingWire),
    #[serde(rename = "device.pairing.fetch")]
    RecuperaPrekeyPairing(dispositivi::RecuperaPrekeyPairingWire),
    #[serde(rename = "identity.nickname.update")]
    AggiornaNickname(auth::AggiornaNicknameWire),
    #[serde(rename = "call.invite")]
    InvitaChiamata(chiamate::InvitaChiamataWire),
    #[serde(rename = "call.accept")]
    AccettaChiamata(chiamate::AccettaChiamataWire),
    #[serde(rename = "call.ice")]
    InviaIceChiamata(chiamate::SegnaleChiamataBodyWire),
    #[serde(rename = "call.hangup")]
    ChiudiChiamata(chiamate::ChiudiChiamataWire),
    #[serde(rename = "call.media_state")]
    AggiornaStatoMediaChiamata(chiamate::SegnaleChiamataBodyWire),
    #[serde(rename = "group.call.join")]
    UniscitiChiamataGruppo(chiamate::UniscitiChiamataGruppoWire),
    #[serde(rename = "group.call.leave")]
    LasciaChiamataGruppo(chiamate::LasciaChiamataGruppoWire),
    #[serde(rename = "group.call.signal")]
    SegnalaChiamataGruppo(chiamate::SegnalaChiamataGruppoWire),
}

impl FrameClientWire {
    fn versione(&self) -> u8 {
        match self {
            Self::RispostaAutenticazione(w) => w.v,
            Self::SincronizzaBlocchi(w) => w.v,
            Self::SincronizzaRiconnessioni(w) => w.v,
            Self::CreaIntento(w)
            | Self::AnnullaIntento(w)
            | Self::AnnullaRichiestaContatto(w)
            | Self::RimuoviContatto(w)
            | Self::Blocca(w)
            | Self::Sblocca(w) => w.v,
            Self::InviaRichiestaContatto(w) => w.v,
            Self::RispondiRichiestaContatto(w) => w.v,
            Self::InviaHandshake(w) | Self::InviaMessaggio(w) => w.v,
            Self::UniscitiAlGruppo(w) => w.v,
            Self::SincronizzaRevocheGruppo(w) => w.v,
            Self::InviaInvitoGruppo(w) => w.v,
            Self::AnnullaInvitoGruppo(w) => w.v,
            Self::RispondiInvitoGruppo(w) => w.v,
            Self::AggiornaRuoloGruppo(w) => w.v,
            Self::RimuoviMembroGruppo(w) => w.v,
            Self::EliminaGruppo(w) => w.v,
            Self::AbbandonaGruppo(w) => w.v,
            Self::InstradaPairwiseGruppo(w) => w.v,
            Self::InstradaMessaggioGruppo(w) => w.v,
            Self::IscriviPush(w) => w.v,
            Self::DisiscriviPush(w) => w.v,
            Self::RegistraPasskey(w) => w.v,
            Self::AutorizzaDispositivo(w) => w.v,
            Self::RevocaDispositivo(w) => w.v,
            Self::ElencaDispositivi(w) => w.v,
            Self::InstradaSyncDispositivo(w) => w.v,
            Self::PubblicaPrekeyPairing(w) => w.v,
            Self::RecuperaPrekeyPairing(w) => w.v,
            Self::AggiornaNickname(w) => w.v,
            Self::InvitaChiamata(w) => w.v,
            Self::AccettaChiamata(w) => w.v,
            Self::InviaIceChiamata(w) | Self::AggiornaStatoMediaChiamata(w) => w.v,
            Self::ChiudiChiamata(w) => w.v,
            Self::UniscitiChiamataGruppo(w) => w.v,
            Self::LasciaChiamataGruppo(w) => w.v,
            Self::SegnalaChiamataGruppo(w) => w.v,
        }
    }
}

pub fn parse_frame_client(value: &str) -> Result<FrameClient, ErroreFrame> {
    let wire: FrameClientWire = serde_json::from_str(value).map_err(|_| ErroreFrame::NonValido)?;
    if wire.versione() != VERSIONE_PROTOCOLLO {
        return Err(ErroreFrame::VersioneNonSupportata);
    }
    match wire {
        FrameClientWire::RispostaAutenticazione(w) => auth::parse_risposta_autenticazione(w),
        FrameClientWire::SincronizzaBlocchi(w) => contatti::parse_sincronizza_blocchi(w),
        FrameClientWire::SincronizzaRiconnessioni(w) => {
            contatti::parse_sincronizza_riconnessioni(w)
        }
        FrameClientWire::CreaIntento(w) => {
            let (richiesta, destinatario) = contatti::parse_richiesta_e_destinatario(w)?;
            Ok(FrameClient::CreaIntento {
                richiesta,
                destinatario,
            })
        }
        FrameClientWire::AnnullaIntento(w) => {
            let (richiesta, destinatario) = contatti::parse_richiesta_e_destinatario(w)?;
            Ok(FrameClient::AnnullaIntento {
                richiesta,
                destinatario,
            })
        }
        FrameClientWire::InviaRichiestaContatto(w) => contatti::parse_invia_richiesta_contatto(w),
        FrameClientWire::AnnullaRichiestaContatto(w) => {
            let (richiesta, destinatario) = contatti::parse_richiesta_e_destinatario(w)?;
            Ok(FrameClient::AnnullaRichiestaContatto {
                richiesta,
                destinatario,
            })
        }
        FrameClientWire::RispondiRichiestaContatto(w) => {
            contatti::parse_rispondi_richiesta_contatto(w)
        }
        FrameClientWire::RimuoviContatto(w) => {
            let (richiesta, destinatario) = contatti::parse_richiesta_e_destinatario(w)?;
            Ok(FrameClient::RimuoviContatto {
                richiesta,
                destinatario,
            })
        }
        FrameClientWire::Blocca(w) => {
            let (richiesta, destinatario) = contatti::parse_richiesta_e_destinatario(w)?;
            Ok(FrameClient::Blocca {
                richiesta,
                destinatario,
            })
        }
        FrameClientWire::Sblocca(w) => {
            let (richiesta, destinatario) = contatti::parse_richiesta_e_destinatario(w)?;
            Ok(FrameClient::Sblocca {
                richiesta,
                destinatario,
            })
        }
        FrameClientWire::InviaHandshake(w) => {
            contatti::parse_payload_diretto(w, TipoPayload::Handshake)
        }
        FrameClientWire::InviaMessaggio(w) => {
            contatti::parse_payload_diretto(w, TipoPayload::Messaggio)
        }
        FrameClientWire::UniscitiAlGruppo(w) => gruppi::parse_unisciti_al_gruppo(w),
        FrameClientWire::SincronizzaRevocheGruppo(w) => gruppi::parse_sincronizza_revoche_gruppo(w),
        FrameClientWire::InviaInvitoGruppo(w) => gruppi::parse_invia_invito_gruppo(w),
        FrameClientWire::AnnullaInvitoGruppo(w) => gruppi::parse_annulla_invito_gruppo(w),
        FrameClientWire::RispondiInvitoGruppo(w) => gruppi::parse_rispondi_invito_gruppo(w),
        FrameClientWire::AggiornaRuoloGruppo(w) => gruppi::parse_aggiorna_ruolo_gruppo(w),
        FrameClientWire::RimuoviMembroGruppo(w) => gruppi::parse_rimuovi_membro_gruppo(w),
        FrameClientWire::EliminaGruppo(w) => gruppi::parse_elimina_gruppo(w),
        FrameClientWire::AbbandonaGruppo(w) => gruppi::parse_abbandona_gruppo(w),
        FrameClientWire::InstradaPairwiseGruppo(w) => gruppi::parse_instrada_pairwise_gruppo(w),
        FrameClientWire::InstradaMessaggioGruppo(w) => gruppi::parse_instrada_messaggio_gruppo(w),
        FrameClientWire::IscriviPush(w) => auth::parse_iscrivi_push(w),
        FrameClientWire::DisiscriviPush(w) => auth::parse_disiscrivi_push(w),
        FrameClientWire::RegistraPasskey(w) => dispositivi::parse_registra_passkey(w),
        FrameClientWire::AutorizzaDispositivo(w) => dispositivi::parse_autorizza_dispositivo(w),
        FrameClientWire::RevocaDispositivo(w) => dispositivi::parse_revoca_dispositivo(w),
        FrameClientWire::ElencaDispositivi(w) => dispositivi::parse_elenca_dispositivi(w),
        FrameClientWire::InstradaSyncDispositivo(w) => {
            dispositivi::parse_instrada_sync_dispositivo(w)
        }
        FrameClientWire::PubblicaPrekeyPairing(w) => dispositivi::parse_pubblica_prekey_pairing(w),
        FrameClientWire::RecuperaPrekeyPairing(w) => dispositivi::parse_recupera_prekey_pairing(w),
        FrameClientWire::AggiornaNickname(w) => auth::parse_aggiorna_nickname(w),
        FrameClientWire::InvitaChiamata(w) => chiamate::parse_invita_chiamata(w),
        FrameClientWire::AccettaChiamata(w) => chiamate::parse_accetta_chiamata(w),
        FrameClientWire::InviaIceChiamata(w) => chiamate::parse_invia_ice_chiamata(w),
        FrameClientWire::ChiudiChiamata(w) => chiamate::parse_chiudi_chiamata(w),
        FrameClientWire::AggiornaStatoMediaChiamata(w) => {
            chiamate::parse_aggiorna_stato_media_chiamata(w)
        }
        FrameClientWire::UniscitiChiamataGruppo(w) => chiamate::parse_unisciti_chiamata_gruppo(w),
        FrameClientWire::LasciaChiamataGruppo(w) => chiamate::parse_lascia_chiamata_gruppo(w),
        FrameClientWire::SegnalaChiamataGruppo(w) => chiamate::parse_segnala_chiamata_gruppo(w),
    }
}

#[cfg(test)]
mod wire_coverage_tests {
    use super::*;

    fn wire_type_of(frame: &FrameClientWire) -> &'static str {
        match frame {
            FrameClientWire::RispostaAutenticazione(_) => "auth.respond",
            FrameClientWire::SincronizzaBlocchi(_) => "contact.blocks.sync",
            FrameClientWire::SincronizzaRiconnessioni(_) => "contact.reconnect.sync",
            FrameClientWire::CreaIntento(_) => "contact.add",
            FrameClientWire::AnnullaIntento(_) => "contact.cancel",
            FrameClientWire::InviaRichiestaContatto(_) => "contact.request",
            FrameClientWire::AnnullaRichiestaContatto(_) => "contact.request.cancel",
            FrameClientWire::RispondiRichiestaContatto(_) => "contact.request.respond",
            FrameClientWire::RimuoviContatto(_) => "contact.remove",
            FrameClientWire::Blocca(_) => "contact.block",
            FrameClientWire::Sblocca(_) => "contact.unblock",
            FrameClientWire::InviaHandshake(_) => "handshake.send",
            FrameClientWire::InviaMessaggio(_) => "message.send",
            FrameClientWire::UniscitiAlGruppo(_) => "group.join",
            FrameClientWire::SincronizzaRevocheGruppo(_) => "group.revocations.sync",
            FrameClientWire::InviaInvitoGruppo(_) => "group.invite.send",
            FrameClientWire::AnnullaInvitoGruppo(_) => "group.invite.cancel",
            FrameClientWire::RispondiInvitoGruppo(_) => "group.invite.respond",
            FrameClientWire::AggiornaRuoloGruppo(_) => "group.roles.update",
            FrameClientWire::RimuoviMembroGruppo(_) => "group.member.remove",
            FrameClientWire::EliminaGruppo(_) => "group.delete",
            FrameClientWire::AbbandonaGruppo(_) => "group.leave",
            FrameClientWire::InstradaPairwiseGruppo(_) => "group.pairwise.send",
            FrameClientWire::InstradaMessaggioGruppo(_) => "group.message.send",
            FrameClientWire::IscriviPush(_) => "push.subscribe",
            FrameClientWire::DisiscriviPush(_) => "push.unsubscribe",
            FrameClientWire::RegistraPasskey(_) => "device.passkey.register",
            FrameClientWire::AutorizzaDispositivo(_) => "device.authorize",
            FrameClientWire::RevocaDispositivo(_) => "device.revoke",
            FrameClientWire::ElencaDispositivi(_) => "device.list",
            FrameClientWire::InstradaSyncDispositivo(_) => "device.sync.send",
            FrameClientWire::PubblicaPrekeyPairing(_) => "device.pairing.publish",
            FrameClientWire::RecuperaPrekeyPairing(_) => "device.pairing.fetch",
            FrameClientWire::AggiornaNickname(_) => "identity.nickname.update",
            FrameClientWire::InvitaChiamata(_) => "call.invite",
            FrameClientWire::AccettaChiamata(_) => "call.accept",
            FrameClientWire::InviaIceChiamata(_) => "call.ice",
            FrameClientWire::ChiudiChiamata(_) => "call.hangup",
            FrameClientWire::AggiornaStatoMediaChiamata(_) => "call.media_state",
            FrameClientWire::UniscitiChiamataGruppo(_) => "group.call.join",
            FrameClientWire::LasciaChiamataGruppo(_) => "group.call.leave",
            FrameClientWire::SegnalaChiamataGruppo(_) => "group.call.signal",
        }
    }

    #[test]
    fn tutti_i_tipi_client_wire_sono_elencati_senza_duplicati() {
        // Given: the exhaustive list of FrameClientWire type tags
        let _exhaustive_check: fn(&FrameClientWire) -> &'static str = wire_type_of;
        let unique: std::collections::HashSet<&str> =
            TIPI_FRAME_CLIENT_WIRE.iter().copied().collect();

        // When / Then: count equals 42 with no duplicates
        assert_eq!(TIPI_FRAME_CLIENT_WIRE.len(), 42);
        assert_eq!(unique.len(), TIPI_FRAME_CLIENT_WIRE.len());
    }
}
