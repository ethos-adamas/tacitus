use std::str::FromStr;

use serde::Deserialize;

use crate::domain::{
    gruppi::{
        GroupId, MASSIME_REVOCHE_PER_GRUPPO, NomeGruppo, RevocaGruppo, TipoPayloadPairwiseGruppo,
        decodifica_chiave_pubblica, decodifica_firma,
    },
    identita::TacitusId,
    relay::{CorpoCifrato, RichiestaId, TipoPayload},
    relazioni::{
        MASSIMO_BLOCCHI_PER_IDENTITA, MASSIMO_INTENTI_RICONNESSIONE, RicevutaRiconnessione,
        RispostaRichiestaContatto,
    },
};

mod server;
pub use server::{FrameServer, codice_errore};

const VERSIONE_PROTOCOLLO: u8 = 3;
const MASSIME_FEATURE_PER_SESSIONE: usize = 16;
const MASSIMA_LUNGHEZZA_FEATURE: usize = 32;

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum FrameClient {
    RispostaAutenticazione {
        nickname: String,
        chiave_pubblica: String,
        firma: String,
        features: Vec<String>,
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
        tipo: TipoPayload,
        corpo: CorpoCifrato,
    },
    UniscitiAlGruppo {
        richiesta: RichiestaId,
        group_id: GroupId,
        nome: NomeGruppo,
        creatore_id: TacitusId,
        creatore_nickname: String,
        creatore_chiave_pubblica: Vec<u8>,
        epoca: u64,
        firma: Vec<u8>,
        revoche: Vec<RevocaGruppo>,
    },
    InviaInvitoGruppo {
        richiesta: RichiestaId,
        group_id: GroupId,
        nome: NomeGruppo,
        destinatario: TacitusId,
        creatore_nickname: String,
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
            | Self::InviaInvitoGruppo { richiesta, .. }
            | Self::AnnullaInvitoGruppo { richiesta, .. }
            | Self::RispondiInvitoGruppo { richiesta, .. }
            | Self::RimuoviMembroGruppo { richiesta, .. }
            | Self::EliminaGruppo { richiesta, .. }
            | Self::AbbandonaGruppo { richiesta, .. }
            | Self::InstradaPairwiseGruppo { richiesta, .. }
            | Self::InstradaMessaggioGruppo { richiesta, .. }
            | Self::IscriviPush { richiesta, .. }
            | Self::DisiscriviPush { richiesta, .. } => Some(richiesta),
            Self::RispostaAutenticazione { .. } | Self::SincronizzaBlocchi { .. } => None,
        }
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct VoceRiconnessioneWire {
    tacitus_id: String,
    nickname: String,
    public_key: String,
    signature: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RevocaGruppoWire {
    target_id: String,
    epoch: u64,
    revocation_signature: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
enum RispostaRichiestaContattoWire {
    Accept,
    Decline,
    Block,
}

impl From<RispostaRichiestaContattoWire> for RispostaRichiestaContatto {
    fn from(value: RispostaRichiestaContattoWire) -> Self {
        match value {
            RispostaRichiestaContattoWire::Accept => Self::Accetta,
            RispostaRichiestaContattoWire::Decline => Self::Rifiuta,
            RispostaRichiestaContattoWire::Block => Self::Blocca,
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
enum TipoPayloadPairwiseGruppoWire {
    Handshake,
    SenderKey,
}

impl From<TipoPayloadPairwiseGruppoWire> for TipoPayloadPairwiseGruppo {
    fn from(value: TipoPayloadPairwiseGruppoWire) -> Self {
        match value {
            TipoPayloadPairwiseGruppoWire::Handshake => Self::Handshake,
            TipoPayloadPairwiseGruppoWire::SenderKey => Self::SenderKey,
        }
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PushKeysWire {
    p256dh: String,
    auth: String,
}

#[derive(Deserialize)]
#[serde(tag = "type", deny_unknown_fields)]
enum FrameClientWire {
    #[serde(rename = "auth.respond")]
    RispostaAutenticazione {
        v: u8,
        nickname: String,
        public_key: String,
        signature: String,
        #[serde(default)]
        features: Vec<String>,
    },
    #[serde(rename = "contact.blocks.sync")]
    SincronizzaBlocchi { v: u8, tacitus_ids: Vec<String> },
    #[serde(rename = "contact.reconnect.sync")]
    SincronizzaRiconnessioni {
        v: u8,
        request_id: String,
        contacts: Vec<VoceRiconnessioneWire>,
    },
    #[serde(rename = "contact.add")]
    CreaIntento {
        v: u8,
        request_id: String,
        tacitus_id: String,
    },
    #[serde(rename = "contact.cancel")]
    AnnullaIntento {
        v: u8,
        request_id: String,
        tacitus_id: String,
    },
    #[serde(rename = "contact.request")]
    InviaRichiestaContatto {
        v: u8,
        request_id: String,
        tacitus_id: String,
        pow_nonce: u64,
    },
    #[serde(rename = "contact.request.cancel")]
    AnnullaRichiestaContatto {
        v: u8,
        request_id: String,
        tacitus_id: String,
    },
    #[serde(rename = "contact.request.respond")]
    RispondiRichiestaContatto {
        v: u8,
        request_id: String,
        tacitus_id: String,
        action: RispostaRichiestaContattoWire,
    },
    #[serde(rename = "contact.remove")]
    RimuoviContatto {
        v: u8,
        request_id: String,
        tacitus_id: String,
    },
    #[serde(rename = "contact.block")]
    Blocca {
        v: u8,
        request_id: String,
        tacitus_id: String,
    },
    #[serde(rename = "contact.unblock")]
    Sblocca {
        v: u8,
        request_id: String,
        tacitus_id: String,
    },
    #[serde(rename = "handshake.send")]
    InviaHandshake {
        v: u8,
        request_id: String,
        to_id: String,
        body: String,
    },
    #[serde(rename = "message.send")]
    InviaMessaggio {
        v: u8,
        request_id: String,
        to_id: String,
        body: String,
    },
    #[serde(rename = "group.join")]
    UniscitiAlGruppo {
        v: u8,
        request_id: String,
        group_id: String,
        group_name: String,
        creator_id: String,
        creator_nickname: String,
        creator_public_key: String,
        member_epoch: u64,
        member_signature: String,
        #[serde(default)]
        revocations: Vec<RevocaGruppoWire>,
    },
    #[serde(rename = "group.invite.send")]
    InviaInvitoGruppo {
        v: u8,
        request_id: String,
        group_id: String,
        group_name: String,
        target_id: String,
        creator_nickname: String,
        creator_public_key: String,
        member_epoch: u64,
        member_signature: String,
    },
    #[serde(rename = "group.invite.cancel")]
    AnnullaInvitoGruppo {
        v: u8,
        request_id: String,
        group_id: String,
        target_id: String,
    },
    #[serde(rename = "group.invite.respond")]
    RispondiInvitoGruppo {
        v: u8,
        request_id: String,
        group_id: String,
        accepted: bool,
    },
    #[serde(rename = "group.member.remove")]
    RimuoviMembroGruppo {
        v: u8,
        request_id: String,
        group_id: String,
        target_id: String,
        epoch: u64,
        revocation_signature: String,
    },
    #[serde(rename = "group.delete")]
    EliminaGruppo {
        v: u8,
        request_id: String,
        group_id: String,
        dissolution_signature: String,
    },
    #[serde(rename = "group.leave")]
    AbbandonaGruppo {
        v: u8,
        request_id: String,
        group_id: String,
    },
    #[serde(rename = "group.pairwise.send")]
    InstradaPairwiseGruppo {
        v: u8,
        request_id: String,
        group_id: String,
        to_id: String,
        kind: TipoPayloadPairwiseGruppoWire,
        body: String,
    },
    #[serde(rename = "group.message.send")]
    InstradaMessaggioGruppo {
        v: u8,
        request_id: String,
        group_id: String,
        body: String,
    },
    #[serde(rename = "push.subscribe")]
    IscriviPush {
        v: u8,
        request_id: String,
        endpoint: String,
        #[serde(default)]
        p256dh: Option<String>,
        #[serde(default)]
        auth: Option<String>,
        #[serde(default)]
        keys: Option<PushKeysWire>,
    },
    #[serde(rename = "push.unsubscribe")]
    DisiscriviPush {
        v: u8,
        request_id: String,
        endpoint: String,
    },
}

impl FrameClientWire {
    fn versione(&self) -> u8 {
        match self {
            Self::RispostaAutenticazione { v, .. }
            | Self::SincronizzaBlocchi { v, .. }
            | Self::SincronizzaRiconnessioni { v, .. }
            | Self::CreaIntento { v, .. }
            | Self::AnnullaIntento { v, .. }
            | Self::InviaRichiestaContatto { v, .. }
            | Self::AnnullaRichiestaContatto { v, .. }
            | Self::RispondiRichiestaContatto { v, .. }
            | Self::RimuoviContatto { v, .. }
            | Self::Blocca { v, .. }
            | Self::Sblocca { v, .. }
            | Self::InviaHandshake { v, .. }
            | Self::InviaMessaggio { v, .. }
            | Self::UniscitiAlGruppo { v, .. }
            | Self::InviaInvitoGruppo { v, .. }
            | Self::AnnullaInvitoGruppo { v, .. }
            | Self::RispondiInvitoGruppo { v, .. }
            | Self::RimuoviMembroGruppo { v, .. }
            | Self::EliminaGruppo { v, .. }
            | Self::AbbandonaGruppo { v, .. }
            | Self::InstradaPairwiseGruppo { v, .. }
            | Self::InstradaMessaggioGruppo { v, .. }
            | Self::IscriviPush { v, .. }
            | Self::DisiscriviPush { v, .. } => *v,
        }
    }
}

pub fn parse_frame_client(value: &str) -> Result<FrameClient, ErroreFrame> {
    let wire: FrameClientWire = serde_json::from_str(value).map_err(|_| ErroreFrame::NonValido)?;
    if wire.versione() != VERSIONE_PROTOCOLLO {
        return Err(ErroreFrame::VersioneNonSupportata);
    }
    match wire {
        FrameClientWire::RispostaAutenticazione {
            nickname,
            public_key,
            signature,
            features,
            ..
        } => Ok(FrameClient::RispostaAutenticazione {
            nickname,
            chiave_pubblica: public_key,
            firma: signature,
            features: valida_features(features)?,
        }),
        FrameClientWire::SincronizzaBlocchi { tacitus_ids, .. } => {
            if tacitus_ids.len() > MASSIMO_BLOCCHI_PER_IDENTITA {
                return Err(ErroreFrame::NonValido);
            }
            let blocchi = tacitus_ids
                .into_iter()
                .map(|id| TacitusId::from_str(&id).map_err(|_| ErroreFrame::NonValido))
                .collect::<Result<Vec<_>, _>>()?;
            Ok(FrameClient::SincronizzaBlocchi { blocchi })
        }
        FrameClientWire::SincronizzaRiconnessioni {
            request_id,
            contacts,
            ..
        } => {
            let richiesta = parse_richiesta(request_id)?;
            if contacts.len() > MASSIMO_INTENTI_RICONNESSIONE {
                return Err(ErroreFrame::NonValido);
            }
            let mut contatti = Vec::with_capacity(contacts.len());
            let mut scartate = 0_usize;
            for voce in contacts {
                match RicevutaRiconnessione::parse(
                    &voce.tacitus_id,
                    &voce.nickname,
                    &voce.public_key,
                    &voce.signature,
                ) {
                    Ok(ricevuta) => contatti.push(ricevuta),
                    Err(_) => scartate += 1,
                }
            }
            Ok(FrameClient::SincronizzaRiconnessioni {
                richiesta,
                contatti,
                scartate,
            })
        }
        FrameClientWire::CreaIntento {
            request_id,
            tacitus_id,
            ..
        } => Ok(FrameClient::CreaIntento {
            richiesta: parse_richiesta(request_id)?,
            destinatario: parse_tacitus_id(tacitus_id)?,
        }),
        FrameClientWire::AnnullaIntento {
            request_id,
            tacitus_id,
            ..
        } => Ok(FrameClient::AnnullaIntento {
            richiesta: parse_richiesta(request_id)?,
            destinatario: parse_tacitus_id(tacitus_id)?,
        }),
        FrameClientWire::InviaRichiestaContatto {
            request_id,
            tacitus_id,
            pow_nonce,
            ..
        } => Ok(FrameClient::InviaRichiestaContatto {
            richiesta: parse_richiesta(request_id)?,
            destinatario: parse_tacitus_id(tacitus_id)?,
            pow_nonce,
        }),
        FrameClientWire::AnnullaRichiestaContatto {
            request_id,
            tacitus_id,
            ..
        } => Ok(FrameClient::AnnullaRichiestaContatto {
            richiesta: parse_richiesta(request_id)?,
            destinatario: parse_tacitus_id(tacitus_id)?,
        }),
        FrameClientWire::RispondiRichiestaContatto {
            request_id,
            tacitus_id,
            action,
            ..
        } => Ok(FrameClient::RispondiRichiestaContatto {
            richiesta: parse_richiesta(request_id)?,
            mittente_richiesta: parse_tacitus_id(tacitus_id)?,
            azione: action.into(),
        }),
        FrameClientWire::RimuoviContatto {
            request_id,
            tacitus_id,
            ..
        } => Ok(FrameClient::RimuoviContatto {
            richiesta: parse_richiesta(request_id)?,
            destinatario: parse_tacitus_id(tacitus_id)?,
        }),
        FrameClientWire::Blocca {
            request_id,
            tacitus_id,
            ..
        } => Ok(FrameClient::Blocca {
            richiesta: parse_richiesta(request_id)?,
            destinatario: parse_tacitus_id(tacitus_id)?,
        }),
        FrameClientWire::Sblocca {
            request_id,
            tacitus_id,
            ..
        } => Ok(FrameClient::Sblocca {
            richiesta: parse_richiesta(request_id)?,
            destinatario: parse_tacitus_id(tacitus_id)?,
        }),
        FrameClientWire::InviaHandshake {
            request_id,
            to_id,
            body,
            ..
        } => parse_payload(request_id, to_id, body, TipoPayload::Handshake),
        FrameClientWire::InviaMessaggio {
            request_id,
            to_id,
            body,
            ..
        } => parse_payload(request_id, to_id, body, TipoPayload::Messaggio),
        FrameClientWire::UniscitiAlGruppo {
            request_id,
            group_id,
            group_name,
            creator_id,
            creator_nickname,
            creator_public_key,
            member_epoch,
            member_signature,
            revocations,
            ..
        } => {
            if member_epoch == 0 || revocations.len() > MASSIME_REVOCHE_PER_GRUPPO {
                return Err(ErroreFrame::NonValido);
            }
            let revoche = revocations
                .into_iter()
                .map(|r| {
                    RevocaGruppo::parse(&r.target_id, r.epoch, &r.revocation_signature)
                        .map_err(|_| ErroreFrame::NonValido)
                })
                .collect::<Result<Vec<_>, _>>()?;
            Ok(FrameClient::UniscitiAlGruppo {
                richiesta: parse_richiesta(request_id)?,
                group_id: parse_group_id(group_id)?,
                nome: parse_group_name(group_name)?,
                creatore_id: parse_tacitus_id(creator_id)?,
                creatore_nickname: creator_nickname,
                creatore_chiave_pubblica: decodifica_chiave_pubblica(&creator_public_key)
                    .map_err(|_| ErroreFrame::NonValido)?,
                epoca: member_epoch,
                firma: decodifica_firma(&member_signature).map_err(|_| ErroreFrame::NonValido)?,
                revoche,
            })
        }
        FrameClientWire::InviaInvitoGruppo {
            request_id,
            group_id,
            group_name,
            target_id,
            creator_nickname,
            creator_public_key,
            member_epoch,
            member_signature,
            ..
        } => {
            if member_epoch == 0 {
                return Err(ErroreFrame::NonValido);
            }
            Ok(FrameClient::InviaInvitoGruppo {
                richiesta: parse_richiesta(request_id)?,
                group_id: parse_group_id(group_id)?,
                nome: parse_group_name(group_name)?,
                destinatario: parse_tacitus_id(target_id)?,
                creatore_nickname: creator_nickname,
                creatore_chiave_pubblica: decodifica_chiave_pubblica(&creator_public_key)
                    .map_err(|_| ErroreFrame::NonValido)?,
                epoca: member_epoch,
                firma: decodifica_firma(&member_signature).map_err(|_| ErroreFrame::NonValido)?,
            })
        }
        FrameClientWire::AnnullaInvitoGruppo {
            request_id,
            group_id,
            target_id,
            ..
        } => Ok(FrameClient::AnnullaInvitoGruppo {
            richiesta: parse_richiesta(request_id)?,
            group_id: parse_group_id(group_id)?,
            destinatario: parse_tacitus_id(target_id)?,
        }),
        FrameClientWire::RispondiInvitoGruppo {
            request_id,
            group_id,
            accepted,
            ..
        } => Ok(FrameClient::RispondiInvitoGruppo {
            richiesta: parse_richiesta(request_id)?,
            group_id: parse_group_id(group_id)?,
            accettato: accepted,
        }),
        FrameClientWire::RimuoviMembroGruppo {
            request_id,
            group_id,
            target_id,
            epoch,
            revocation_signature,
            ..
        } => {
            if epoch == 0 {
                return Err(ErroreFrame::NonValido);
            }
            Ok(FrameClient::RimuoviMembroGruppo {
                richiesta: parse_richiesta(request_id)?,
                group_id: parse_group_id(group_id)?,
                destinatario: parse_tacitus_id(target_id)?,
                epoca: epoch,
                firma: decodifica_firma(&revocation_signature)
                    .map_err(|_| ErroreFrame::NonValido)?,
            })
        }
        FrameClientWire::EliminaGruppo {
            request_id,
            group_id,
            dissolution_signature,
            ..
        } => Ok(FrameClient::EliminaGruppo {
            richiesta: parse_richiesta(request_id)?,
            group_id: parse_group_id(group_id)?,
            firma: decodifica_firma(&dissolution_signature).map_err(|_| ErroreFrame::NonValido)?,
        }),
        FrameClientWire::AbbandonaGruppo {
            request_id,
            group_id,
            ..
        } => Ok(FrameClient::AbbandonaGruppo {
            richiesta: parse_richiesta(request_id)?,
            group_id: parse_group_id(group_id)?,
        }),
        FrameClientWire::InstradaPairwiseGruppo {
            request_id,
            group_id,
            to_id,
            kind,
            body,
            ..
        } => Ok(FrameClient::InstradaPairwiseGruppo {
            richiesta: parse_richiesta(request_id)?,
            group_id: parse_group_id(group_id)?,
            destinatario: parse_tacitus_id(to_id)?,
            tipo: kind.into(),
            corpo: parse_corpo(body)?,
        }),
        FrameClientWire::InstradaMessaggioGruppo {
            request_id,
            group_id,
            body,
            ..
        } => Ok(FrameClient::InstradaMessaggioGruppo {
            richiesta: parse_richiesta(request_id)?,
            group_id: parse_group_id(group_id)?,
            corpo: parse_corpo(body)?,
        }),
        FrameClientWire::IscriviPush {
            request_id,
            endpoint,
            p256dh,
            auth,
            keys,
            ..
        } => {
            let (p256dh, auth) = match (keys, p256dh, auth) {
                (Some(k), None, None) => (k.p256dh, k.auth),
                (None, Some(p), Some(a)) => (p, a),
                _ => return Err(ErroreFrame::NonValido),
            };
            Ok(FrameClient::IscriviPush {
                richiesta: parse_richiesta(request_id)?,
                endpoint,
                p256dh,
                auth,
            })
        }
        FrameClientWire::DisiscriviPush {
            request_id,
            endpoint,
            ..
        } => Ok(FrameClient::DisiscriviPush {
            richiesta: parse_richiesta(request_id)?,
            endpoint,
        }),
    }
}

fn valida_features(features: Vec<String>) -> Result<Vec<String>, ErroreFrame> {
    if features.len() > MASSIME_FEATURE_PER_SESSIONE {
        return Err(ErroreFrame::NonValido);
    }
    let mut deduplicate = Vec::with_capacity(features.len());
    for feature in features {
        if feature.is_empty()
            || feature.len() > MASSIMA_LUNGHEZZA_FEATURE
            || !feature
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_')
        {
            return Err(ErroreFrame::NonValido);
        }
        if !deduplicate.contains(&feature) {
            deduplicate.push(feature);
        }
    }
    Ok(deduplicate)
}

fn parse_richiesta(value: String) -> Result<RichiestaId, ErroreFrame> {
    RichiestaId::new(value).map_err(|_| ErroreFrame::NonValido)
}

fn parse_tacitus_id(value: String) -> Result<TacitusId, ErroreFrame> {
    TacitusId::from_str(&value).map_err(|_| ErroreFrame::NonValido)
}

fn parse_group_id(value: String) -> Result<GroupId, ErroreFrame> {
    GroupId::from_str(&value).map_err(|_| ErroreFrame::NonValido)
}

fn parse_group_name(value: String) -> Result<NomeGruppo, ErroreFrame> {
    NomeGruppo::parse(&value).map_err(|_| ErroreFrame::NonValido)
}

fn parse_corpo(corpo: String) -> Result<CorpoCifrato, ErroreFrame> {
    if corpo.is_empty() {
        return Err(ErroreFrame::NonValido);
    }
    CorpoCifrato::new(corpo).map_err(|_| ErroreFrame::DatiTroppoGrandi)
}

fn parse_payload(
    richiesta: String,
    destinatario: String,
    corpo: String,
    tipo: TipoPayload,
) -> Result<FrameClient, ErroreFrame> {
    Ok(FrameClient::Instrada {
        richiesta: parse_richiesta(richiesta)?,
        destinatario: parse_tacitus_id(destinatario)?,
        tipo,
        corpo: CorpoCifrato::new(corpo).map_err(|_| ErroreFrame::DatiTroppoGrandi)?,
    })
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ErroreFrame {
    NonValido,
    VersioneNonSupportata,
    DatiTroppoGrandi,
}
