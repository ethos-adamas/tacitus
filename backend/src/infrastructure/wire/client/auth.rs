use serde::Deserialize;
use tacitus_protocol::MAX_SAFE_INTEGER;

use crate::domain::{
    dispositivi::{DeviceId, valida_etichetta_dispositivo},
    identita::Nickname,
};

use super::{
    super::{
        codec::{decodifica_firma, parse_richiesta, parse_tacitus_id},
        codici_errore::ErroreFrame,
    },
    FrameClient,
};

const MASSIME_FEATURE_PER_SESSIONE: usize = 16;
const MASSIMA_LUNGHEZZA_FEATURE: usize = 32;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct RispostaAutenticazioneWire {
    pub(super) v: u8,
    nickname: String,
    #[serde(default)]
    identity_nickname: Option<String>,
    public_key: String,
    signature: String,
    #[serde(default)]
    features: Vec<String>,
    #[serde(default)]
    device_id: Option<String>,
    #[serde(default)]
    label: Option<String>,
    #[serde(default)]
    tacitus_id: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct AggiornaNicknameWire {
    pub(super) v: u8,
    #[serde(default)]
    request_id: Option<String>,
    nickname: String,
    updated_at: u64,
    signature: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PushKeysWire {
    p256dh: String,
    auth: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct IscriviPushWire {
    pub(super) v: u8,
    request_id: String,
    endpoint: String,
    #[serde(default)]
    p256dh: Option<String>,
    #[serde(default)]
    auth: Option<String>,
    #[serde(default)]
    keys: Option<PushKeysWire>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct DisiscriviPushWire {
    pub(super) v: u8,
    request_id: String,
    endpoint: String,
}

pub(super) fn parse_risposta_autenticazione(
    wire: RispostaAutenticazioneWire,
) -> Result<FrameClient, ErroreFrame> {
    Ok(FrameClient::RispostaAutenticazione {
        nickname: wire.nickname,
        identity_nickname: wire.identity_nickname,
        chiave_pubblica: wire.public_key,
        firma: wire.signature,
        features: valida_features(wire.features)?,
        device_id: wire
            .device_id
            .as_deref()
            .map(|raw| DeviceId::parse(raw).map_err(|_| ErroreFrame::NonValido))
            .transpose()?,
        label: wire
            .label
            .as_deref()
            .map(|raw| valida_etichetta_dispositivo(raw).map_err(|_| ErroreFrame::NonValido))
            .transpose()?,
        tacitus_id: wire.tacitus_id.map(parse_tacitus_id).transpose()?,
    })
}

pub(super) fn parse_aggiorna_nickname(
    wire: AggiornaNicknameWire,
) -> Result<FrameClient, ErroreFrame> {
    if !(1..=MAX_SAFE_INTEGER).contains(&wire.updated_at) {
        return Err(ErroreFrame::NonValido);
    }
    let nickname = Nickname::parse(&wire.nickname).map_err(|_| ErroreFrame::NonValido)?;
    let firma = decodifica_firma(&wire.signature)?;
    Ok(FrameClient::AggiornaNickname {
        richiesta: wire.request_id.map(parse_richiesta).transpose()?,
        nickname,
        updated_at: wire.updated_at,
        firma,
    })
}

pub(super) fn parse_iscrivi_push(wire: IscriviPushWire) -> Result<FrameClient, ErroreFrame> {
    let (p256dh, auth) = match (wire.keys, wire.p256dh, wire.auth) {
        (Some(k), None, None) => (k.p256dh, k.auth),
        (None, Some(p), Some(a)) => (p, a),
        _ => return Err(ErroreFrame::NonValido),
    };
    Ok(FrameClient::IscriviPush {
        richiesta: parse_richiesta(wire.request_id)?,
        endpoint: wire.endpoint,
        p256dh,
        auth,
    })
}

pub(super) fn parse_disiscrivi_push(wire: DisiscriviPushWire) -> Result<FrameClient, ErroreFrame> {
    Ok(FrameClient::DisiscriviPush {
        richiesta: parse_richiesta(wire.request_id)?,
        endpoint: wire.endpoint,
    })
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
