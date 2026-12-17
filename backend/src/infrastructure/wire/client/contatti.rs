use std::str::FromStr;

use serde::Deserialize;

use crate::domain::{
    identita::TacitusId,
    relay::{RichiestaId, TipoPayload},
    relazioni::{
        MASSIMO_BLOCCHI_PER_IDENTITA, MAX_RECONNECT_RECEIPTS_PER_FRAME, RicevutaRiconnessione,
        RispostaRichiestaContatto,
    },
};

use super::{
    super::{
        codec::{
            decodifica_chiave_pubblica, decodifica_firma, parse_corpo, parse_optional_device_id,
            parse_richiesta, parse_tacitus_id,
        },
        codici_errore::ErroreFrame,
    },
    FrameClient,
};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct VoceRiconnessioneWire {
    tacitus_id: String,
    nickname: String,
    public_key: String,
    signature: String,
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
#[serde(deny_unknown_fields)]
pub(super) struct SincronizzaBlocchiWire {
    pub(super) v: u8,
    tacitus_ids: Vec<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct SincronizzaRiconnessioniWire {
    pub(super) v: u8,
    request_id: String,
    contacts: Vec<VoceRiconnessioneWire>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct ContattoDestinatarioWire {
    pub(super) v: u8,
    request_id: String,
    tacitus_id: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct InviaRichiestaContattoWire {
    pub(super) v: u8,
    request_id: String,
    tacitus_id: String,
    pow_nonce: u64,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct RispondiRichiestaContattoWire {
    pub(super) v: u8,
    request_id: String,
    tacitus_id: String,
    action: RispostaRichiestaContattoWire,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct PayloadDirettoWire {
    pub(super) v: u8,
    request_id: String,
    to_id: String,
    #[serde(default)]
    to_device_id: Option<String>,
    body: String,
}

pub(super) fn parse_sincronizza_blocchi(
    wire: SincronizzaBlocchiWire,
) -> Result<FrameClient, ErroreFrame> {
    if wire.tacitus_ids.len() > MASSIMO_BLOCCHI_PER_IDENTITA {
        return Err(ErroreFrame::NonValido);
    }
    let blocchi = wire
        .tacitus_ids
        .into_iter()
        .map(|id| TacitusId::from_str(&id).map_err(|_| ErroreFrame::NonValido))
        .collect::<Result<Vec<_>, _>>()?;
    Ok(FrameClient::SincronizzaBlocchi { blocchi })
}

pub(super) fn parse_sincronizza_riconnessioni(
    wire: SincronizzaRiconnessioniWire,
) -> Result<FrameClient, ErroreFrame> {
    let richiesta = parse_richiesta(wire.request_id)?;
    if wire.contacts.len() > MAX_RECONNECT_RECEIPTS_PER_FRAME {
        return Err(ErroreFrame::NonValido);
    }
    let mut contatti = Vec::with_capacity(wire.contacts.len());
    let mut scartate = 0_usize;
    for voce in wire.contacts {
        match parse_ricevuta_riconnessione(&voce) {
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

pub(super) fn parse_richiesta_e_destinatario(
    wire: ContattoDestinatarioWire,
) -> Result<(RichiestaId, TacitusId), ErroreFrame> {
    Ok((
        parse_richiesta(wire.request_id)?,
        parse_tacitus_id(wire.tacitus_id)?,
    ))
}

pub(super) fn parse_invia_richiesta_contatto(
    wire: InviaRichiestaContattoWire,
) -> Result<FrameClient, ErroreFrame> {
    Ok(FrameClient::InviaRichiestaContatto {
        richiesta: parse_richiesta(wire.request_id)?,
        destinatario: parse_tacitus_id(wire.tacitus_id)?,
        pow_nonce: wire.pow_nonce,
    })
}

pub(super) fn parse_rispondi_richiesta_contatto(
    wire: RispondiRichiestaContattoWire,
) -> Result<FrameClient, ErroreFrame> {
    Ok(FrameClient::RispondiRichiestaContatto {
        richiesta: parse_richiesta(wire.request_id)?,
        mittente_richiesta: parse_tacitus_id(wire.tacitus_id)?,
        azione: wire.action.into(),
    })
}

pub(super) fn parse_payload_diretto(
    wire: PayloadDirettoWire,
    tipo: TipoPayload,
) -> Result<FrameClient, ErroreFrame> {
    let destinatario_device_id = parse_optional_device_id(wire.to_device_id)?;
    Ok(FrameClient::Instrada {
        richiesta: parse_richiesta(wire.request_id)?,
        destinatario: parse_tacitus_id(wire.to_id)?,
        destinatario_device_id,
        tipo,
        corpo: parse_corpo(wire.body)?,
    })
}

fn parse_ricevuta_riconnessione(
    voce: &VoceRiconnessioneWire,
) -> Result<RicevutaRiconnessione, ErroreFrame> {
    let firmatario = TacitusId::from_str(&voce.tacitus_id).map_err(|_| ErroreFrame::NonValido)?;
    let chiave_pubblica = decodifica_chiave_pubblica(&voce.public_key)?;
    let firma = decodifica_firma(&voce.signature)?;
    RicevutaRiconnessione::new(firmatario, &voce.nickname, chiave_pubblica, firma)
        .map_err(|_| ErroreFrame::NonValido)
}
