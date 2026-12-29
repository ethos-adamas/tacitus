use serde::Deserialize;

use crate::domain::gruppi::{
    MAX_GROUP_REVOCATIONS_PER_FRAME, RevocaGruppo, TipoPayloadPairwiseGruppo,
};

use super::{
    super::{
        codec::{
            decodifica_chiave_pubblica, decodifica_firma, parse_corpo, parse_group_id,
            parse_group_name, parse_optional_device_id, parse_richiesta, parse_tacitus_id,
        },
        codici_errore::ErroreFrame,
    },
    FrameClient,
};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RevocaGruppoIngressoWire {
    target_id: String,
    epoch: u64,
    revocation_signature: String,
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
pub(super) struct UniscitiAlGruppoWire {
    pub(super) v: u8,
    request_id: String,
    group_id: String,
    group_name: String,
    creator_id: String,
    creator_nickname: String,
    #[serde(default)]
    creator_identity_nickname: Option<String>,
    creator_public_key: String,
    member_epoch: u64,
    member_signature: String,
    #[serde(default)]
    revocations: Vec<RevocaGruppoIngressoWire>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct SincronizzaRevocheGruppoWire {
    pub(super) v: u8,
    request_id: String,
    group_id: String,
    #[serde(default)]
    offset: usize,
    #[serde(default)]
    revocations: Vec<RevocaGruppoIngressoWire>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct InviaInvitoGruppoWire {
    pub(super) v: u8,
    request_id: String,
    group_id: String,
    group_name: String,
    target_id: String,
    creator_nickname: String,
    #[serde(default)]
    creator_identity_nickname: Option<String>,
    creator_public_key: String,
    member_epoch: u64,
    member_signature: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct AnnullaInvitoGruppoWire {
    pub(super) v: u8,
    request_id: String,
    group_id: String,
    target_id: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct RispondiInvitoGruppoWire {
    pub(super) v: u8,
    request_id: String,
    group_id: String,
    accepted: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct RimuoviMembroGruppoWire {
    pub(super) v: u8,
    request_id: String,
    group_id: String,
    target_id: String,
    epoch: u64,
    revocation_signature: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct EliminaGruppoWire {
    pub(super) v: u8,
    request_id: String,
    group_id: String,
    dissolution_signature: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct AbbandonaGruppoWire {
    pub(super) v: u8,
    request_id: String,
    group_id: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct InstradaPairwiseGruppoWire {
    pub(super) v: u8,
    request_id: String,
    group_id: String,
    to_id: String,
    #[serde(default)]
    to_device_id: Option<String>,
    kind: TipoPayloadPairwiseGruppoWire,
    body: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct InstradaMessaggioGruppoWire {
    pub(super) v: u8,
    request_id: String,
    group_id: String,
    body: String,
}

pub(super) fn parse_unisciti_al_gruppo(
    wire: UniscitiAlGruppoWire,
) -> Result<FrameClient, ErroreFrame> {
    if wire.member_epoch == 0 || wire.revocations.len() > MAX_GROUP_REVOCATIONS_PER_FRAME {
        return Err(ErroreFrame::NonValido);
    }
    let revoche = wire
        .revocations
        .into_iter()
        .map(parse_revoca_gruppo)
        .collect::<Result<Vec<_>, _>>()?;
    Ok(FrameClient::UniscitiAlGruppo {
        richiesta: parse_richiesta(wire.request_id)?,
        group_id: parse_group_id(wire.group_id)?,
        nome: parse_group_name(wire.group_name)?,
        creatore_id: parse_tacitus_id(wire.creator_id)?,
        creatore_nickname: wire.creator_nickname,
        creatore_identity_nickname: wire.creator_identity_nickname,
        creatore_chiave_pubblica: decodifica_chiave_pubblica(&wire.creator_public_key)?,
        epoca: wire.member_epoch,
        firma: decodifica_firma(&wire.member_signature)?,
        revoche,
    })
}

pub(super) fn parse_sincronizza_revoche_gruppo(
    wire: SincronizzaRevocheGruppoWire,
) -> Result<FrameClient, ErroreFrame> {
    if wire.revocations.len() > MAX_GROUP_REVOCATIONS_PER_FRAME {
        return Err(ErroreFrame::NonValido);
    }
    let revoche = wire
        .revocations
        .into_iter()
        .map(parse_revoca_gruppo)
        .collect::<Result<Vec<_>, _>>()?;
    Ok(FrameClient::SincronizzaRevocheGruppo {
        richiesta: parse_richiesta(wire.request_id)?,
        group_id: parse_group_id(wire.group_id)?,
        offset: wire.offset,
        revoche,
    })
}

pub(super) fn parse_invia_invito_gruppo(
    wire: InviaInvitoGruppoWire,
) -> Result<FrameClient, ErroreFrame> {
    if wire.member_epoch == 0 {
        return Err(ErroreFrame::NonValido);
    }
    Ok(FrameClient::InviaInvitoGruppo {
        richiesta: parse_richiesta(wire.request_id)?,
        group_id: parse_group_id(wire.group_id)?,
        nome: parse_group_name(wire.group_name)?,
        destinatario: parse_tacitus_id(wire.target_id)?,
        creatore_nickname: wire.creator_nickname,
        creatore_identity_nickname: wire.creator_identity_nickname,
        creatore_chiave_pubblica: decodifica_chiave_pubblica(&wire.creator_public_key)?,
        epoca: wire.member_epoch,
        firma: decodifica_firma(&wire.member_signature)?,
    })
}

pub(super) fn parse_annulla_invito_gruppo(
    wire: AnnullaInvitoGruppoWire,
) -> Result<FrameClient, ErroreFrame> {
    Ok(FrameClient::AnnullaInvitoGruppo {
        richiesta: parse_richiesta(wire.request_id)?,
        group_id: parse_group_id(wire.group_id)?,
        destinatario: parse_tacitus_id(wire.target_id)?,
    })
}

pub(super) fn parse_rispondi_invito_gruppo(
    wire: RispondiInvitoGruppoWire,
) -> Result<FrameClient, ErroreFrame> {
    Ok(FrameClient::RispondiInvitoGruppo {
        richiesta: parse_richiesta(wire.request_id)?,
        group_id: parse_group_id(wire.group_id)?,
        accettato: wire.accepted,
    })
}

pub(super) fn parse_rimuovi_membro_gruppo(
    wire: RimuoviMembroGruppoWire,
) -> Result<FrameClient, ErroreFrame> {
    if wire.epoch == 0 {
        return Err(ErroreFrame::NonValido);
    }
    Ok(FrameClient::RimuoviMembroGruppo {
        richiesta: parse_richiesta(wire.request_id)?,
        group_id: parse_group_id(wire.group_id)?,
        destinatario: parse_tacitus_id(wire.target_id)?,
        epoca: wire.epoch,
        firma: decodifica_firma(&wire.revocation_signature)?,
    })
}

pub(super) fn parse_elimina_gruppo(wire: EliminaGruppoWire) -> Result<FrameClient, ErroreFrame> {
    Ok(FrameClient::EliminaGruppo {
        richiesta: parse_richiesta(wire.request_id)?,
        group_id: parse_group_id(wire.group_id)?,
        firma: decodifica_firma(&wire.dissolution_signature)?,
    })
}

pub(super) fn parse_abbandona_gruppo(
    wire: AbbandonaGruppoWire,
) -> Result<FrameClient, ErroreFrame> {
    Ok(FrameClient::AbbandonaGruppo {
        richiesta: parse_richiesta(wire.request_id)?,
        group_id: parse_group_id(wire.group_id)?,
    })
}

pub(super) fn parse_instrada_pairwise_gruppo(
    wire: InstradaPairwiseGruppoWire,
) -> Result<FrameClient, ErroreFrame> {
    let destinatario_device_id = parse_optional_device_id(wire.to_device_id)?;
    Ok(FrameClient::InstradaPairwiseGruppo {
        richiesta: parse_richiesta(wire.request_id)?,
        group_id: parse_group_id(wire.group_id)?,
        destinatario: parse_tacitus_id(wire.to_id)?,
        destinatario_device_id,
        tipo: wire.kind.into(),
        corpo: parse_corpo(wire.body)?,
    })
}

pub(super) fn parse_instrada_messaggio_gruppo(
    wire: InstradaMessaggioGruppoWire,
) -> Result<FrameClient, ErroreFrame> {
    Ok(FrameClient::InstradaMessaggioGruppo {
        richiesta: parse_richiesta(wire.request_id)?,
        group_id: parse_group_id(wire.group_id)?,
        corpo: parse_corpo(wire.body)?,
    })
}

fn parse_revoca_gruppo(wire: RevocaGruppoIngressoWire) -> Result<RevocaGruppo, ErroreFrame> {
    let destinatario = parse_tacitus_id(wire.target_id)?;
    let firma = decodifica_firma(&wire.revocation_signature)?;
    RevocaGruppo::new(destinatario, wire.epoch, firma).map_err(|_| ErroreFrame::NonValido)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct AggiornaRuoloGruppoWire {
    pub(super) v: u8,
    request_id: String,
    group_id: String,
    target_id: String,
    member_epoch: u64,
    action: String,
    revision: usize,
    signature: String,
}

pub(super) fn parse_aggiorna_ruolo_gruppo(
    wire: AggiornaRuoloGruppoWire,
) -> Result<FrameClient, ErroreFrame> {
    use crate::domain::gruppi::{MASSIMI_CAMBI_RUOLO, ModificaRuolo};
    if wire.member_epoch == 0 || !(1..=MASSIMI_CAMBI_RUOLO).contains(&wire.revision) {
        return Err(ErroreFrame::NonValido);
    }
    Ok(FrameClient::AggiornaRuoloGruppo {
        richiesta: parse_richiesta(wire.request_id)?,
        group_id: parse_group_id(wire.group_id)?,
        modifica: ModificaRuolo {
            destinatario: parse_tacitus_id(wire.target_id)?,
            azione: wire.action.parse().map_err(|_| ErroreFrame::NonValido)?,
            epoca_membro: wire.member_epoch,
            revisione: wire.revision,
            firma: decodifica_firma(&wire.signature)?,
        },
    })
}
