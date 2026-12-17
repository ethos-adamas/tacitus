use std::{str::FromStr, sync::Arc};

use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use serde::{Deserialize, Deserializer, de};
use tacitus_protocol::{
    CRYPTO_SUITE_V5, HYBRID_PUBLIC_KEY_LEN, HYBRID_SIGNATURE_LEN, P256_PUBLIC_KEY_LEN,
    validate_hybrid_public_key,
};

use crate::domain::{
    chiamate::{CallId, MotivoFineChiamata, TipoSegnaleChiamataGruppo},
    dispositivi::{DeviceId, TipoSyncDispositivo},
    gruppi::{GroupId, NomeGruppo},
    identita::TacitusId,
    relay::{CorpoCifrato, ErroreDatoRelay, RichiestaId},
};

use super::codici_errore::{CodiceErrore, ErroreFrame};

pub const VERSIONE_PROTOCOLLO: u8 = 5;
const MASSIMA_LUNGHEZZA_B64_CHIAVE_IBRIDA: usize = HYBRID_PUBLIC_KEY_LEN.div_ceil(3) * 4;
const MASSIMA_LUNGHEZZA_B64_FIRMA_IBRIDA: usize = HYBRID_SIGNATURE_LEN.div_ceil(3) * 4;
const MASSIMA_LUNGHEZZA_B64_PASSKEY_P256: usize = 128;

pub(super) type StrStatica = &'static str;

pub(super) fn decodifica_chiave_pubblica(chiave_b64: &str) -> Result<Vec<u8>, ErroreFrame> {
    if chiave_b64.len() > MASSIMA_LUNGHEZZA_B64_CHIAVE_IBRIDA {
        return Err(ErroreFrame::NonValido);
    }
    let chiave = URL_SAFE_NO_PAD
        .decode(chiave_b64)
        .map_err(|_| ErroreFrame::NonValido)?;
    validate_hybrid_public_key(&chiave).map_err(|_| ErroreFrame::NonValido)?;
    Ok(chiave)
}

pub(super) fn decodifica_chiave_passkey_p256(chiave_b64: &str) -> Result<Vec<u8>, ErroreFrame> {
    if chiave_b64.len() > MASSIMA_LUNGHEZZA_B64_PASSKEY_P256 {
        return Err(ErroreFrame::NonValido);
    }
    let chiave = URL_SAFE_NO_PAD
        .decode(chiave_b64)
        .map_err(|_| ErroreFrame::NonValido)?;
    if chiave.len() != P256_PUBLIC_KEY_LEN || chiave[0] != 0x04 {
        return Err(ErroreFrame::NonValido);
    }
    Ok(chiave)
}

pub(super) fn decodifica_firma(firma_b64: &str) -> Result<Vec<u8>, ErroreFrame> {
    if firma_b64.len() > MASSIMA_LUNGHEZZA_B64_FIRMA_IBRIDA {
        return Err(ErroreFrame::NonValido);
    }
    let firma = URL_SAFE_NO_PAD
        .decode(firma_b64)
        .map_err(|_| ErroreFrame::NonValido)?;
    if firma.len() != HYBRID_SIGNATURE_LEN || firma[0] != CRYPTO_SUITE_V5 {
        return Err(ErroreFrame::NonValido);
    }
    Ok(firma)
}

pub(super) fn decodifica_bytes_b64(
    raw: &str,
    min: usize,
    max: usize,
) -> Result<Vec<u8>, ErroreFrame> {
    let decoded = URL_SAFE_NO_PAD
        .decode(raw.as_bytes())
        .map_err(|_| ErroreFrame::NonValido)?;
    if decoded.len() < min || decoded.len() > max {
        return Err(ErroreFrame::NonValido);
    }
    Ok(decoded)
}

pub(super) fn parse_richiesta(value: String) -> Result<RichiestaId, ErroreFrame> {
    RichiestaId::new(value).map_err(|_| ErroreFrame::NonValido)
}

pub(super) fn parse_tacitus_id(value: String) -> Result<TacitusId, ErroreFrame> {
    TacitusId::from_str(&value).map_err(|_| ErroreFrame::NonValido)
}

pub(super) fn parse_group_id(value: String) -> Result<GroupId, ErroreFrame> {
    GroupId::from_str(&value).map_err(|_| ErroreFrame::NonValido)
}

pub(super) fn parse_group_name(value: String) -> Result<NomeGruppo, ErroreFrame> {
    NomeGruppo::parse(&value).map_err(|_| ErroreFrame::NonValido)
}

pub(super) fn parse_call_id(value: String) -> Result<CallId, ErroreFrame> {
    CallId::new(value).map_err(|_| ErroreFrame::NonValido)
}

pub(super) fn parse_optional_device_id(
    value: Option<String>,
) -> Result<Option<DeviceId>, ErroreFrame> {
    value
        .as_deref()
        .map(|raw| DeviceId::parse(raw).map_err(|_| ErroreFrame::NonValido))
        .transpose()
}

pub(super) fn parse_corpo(corpo: String) -> Result<CorpoCifrato, ErroreFrame> {
    CorpoCifrato::new(corpo).map_err(|errore| match errore {
        ErroreDatoRelay::Vuoto => ErroreFrame::NonValido,
        ErroreDatoRelay::TroppoGrande => ErroreFrame::DatiTroppoGrandi,
    })
}

pub(super) fn serialize_arc_str<S: serde::Serializer>(
    value: &Arc<str>,
    serializer: S,
) -> Result<S::Ok, S::Error> {
    serializer.serialize_str(value)
}

pub(super) fn deserialize_arc_str<'de, D: Deserializer<'de>>(
    deserializer: D,
) -> Result<Arc<str>, D::Error> {
    let raw = String::deserialize(deserializer)?;
    Ok(Arc::from(raw))
}

pub(super) fn deserialize_pairwise_kind<'de, D: Deserializer<'de>>(
    deserializer: D,
) -> Result<StrStatica, D::Error> {
    let raw = String::deserialize(deserializer)?;
    match raw.as_str() {
        "handshake" => Ok("handshake"),
        "sender_key" => Ok("sender_key"),
        _ => Err(de::Error::custom("tipo pairwise sconosciuto")),
    }
}

pub(super) fn deserialize_sync_kind<'de, D: Deserializer<'de>>(
    deserializer: D,
) -> Result<&'static str, D::Error> {
    let raw = String::deserialize(deserializer)?;
    TipoSyncDispositivo::parse(&raw)
        .map(|tipo| tipo.as_str())
        .ok_or_else(|| de::Error::custom("tipo sync dispositivo sconosciuto"))
}

pub(super) fn deserialize_error_code<'de, D: Deserializer<'de>>(
    deserializer: D,
) -> Result<&'static str, D::Error> {
    let raw = String::deserialize(deserializer)?;
    CodiceErrore::TUTTI
        .iter()
        .find_map(|(_, code)| (*code == raw).then_some(*code))
        .ok_or_else(|| de::Error::custom("codice errore sconosciuto"))
}

pub(super) fn deserialize_call_end_reason<'de, D: Deserializer<'de>>(
    deserializer: D,
) -> Result<&'static str, D::Error> {
    let raw = String::deserialize(deserializer)?;
    MotivoFineChiamata::parse_server(&raw)
        .map(MotivoFineChiamata::as_str)
        .ok_or_else(|| de::Error::custom("motivo fine chiamata sconosciuto"))
}

pub(super) fn deserialize_group_call_signal_kind<'de, D: Deserializer<'de>>(
    deserializer: D,
) -> Result<&'static str, D::Error> {
    let raw = String::deserialize(deserializer)?;
    TipoSegnaleChiamataGruppo::parse(&raw)
        .map(TipoSegnaleChiamataGruppo::as_str)
        .ok_or_else(|| de::Error::custom("tipo segnale chiamata gruppo sconosciuto"))
}

pub(super) fn option_vec_is_empty<T>(value: &Option<Vec<T>>) -> bool {
    value.as_ref().is_none_or(Vec::is_empty)
}
