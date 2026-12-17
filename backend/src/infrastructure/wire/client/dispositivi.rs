use serde::Deserialize;

use crate::domain::dispositivi::{
    CertificatoDispositivo, DeviceId, FirmaAutorizzazione, MAX_PAIRING_KEY_BUNDLE_BYTES,
    MAX_PAIRING_PREKEY_BYTES, PasskeyIdentita, RevocaDispositivo, TipoSyncDispositivo,
    valida_etichetta_dispositivo,
};

use super::{
    super::{
        codec::{
            decodifica_bytes_b64, decodifica_chiave_passkey_p256, decodifica_chiave_pubblica,
            decodifica_firma, parse_corpo, parse_optional_device_id, parse_richiesta,
            parse_tacitus_id,
        },
        codici_errore::ErroreFrame,
    },
    FrameClient,
};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct RegistraPasskeyWire {
    pub(super) v: u8,
    request_id: String,
    credential_id: String,
    public_key: String,
    rp_id: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct AutorizzaDispositivoWire {
    pub(super) v: u8,
    request_id: String,
    device_id: String,
    label: String,
    device_public_key: String,
    epoch: u64,
    auth_kind: String,
    signature: String,
    #[serde(default)]
    authenticator_data: Option<String>,
    #[serde(default)]
    client_data_json: Option<String>,
    #[serde(default)]
    key_bundle: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct RevocaDispositivoIngressoWire {
    pub(super) v: u8,
    request_id: String,
    target_device_id: String,
    epoch: u64,
    auth_kind: String,
    signature: String,
    #[serde(default)]
    authenticator_data: Option<String>,
    #[serde(default)]
    client_data_json: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct ElencaDispositiviWire {
    pub(super) v: u8,
    request_id: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct InstradaSyncDispositivoWire {
    pub(super) v: u8,
    request_id: String,
    #[serde(default)]
    to_device_id: Option<String>,
    sync_kind: String,
    body: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct PubblicaPrekeyPairingWire {
    pub(super) v: u8,
    request_id: String,
    tacitus_id: String,
    device_id: String,
    bundle: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct RecuperaPrekeyPairingWire {
    pub(super) v: u8,
    request_id: String,
    device_id: String,
}

pub(super) fn parse_registra_passkey(
    wire: RegistraPasskeyWire,
) -> Result<FrameClient, ErroreFrame> {
    let pk = decodifica_chiave_passkey_p256(&wire.public_key)?;
    let passkey = PasskeyIdentita::new(wire.credential_id, pk, wire.rp_id)
        .map_err(|_| ErroreFrame::NonValido)?;
    Ok(FrameClient::RegistraPasskey {
        richiesta: parse_richiesta(wire.request_id)?,
        passkey,
    })
}

pub(super) fn parse_autorizza_dispositivo(
    wire: AutorizzaDispositivoWire,
) -> Result<FrameClient, ErroreFrame> {
    if wire.epoch == 0 {
        return Err(ErroreFrame::NonValido);
    }
    let key_bundle = match wire.key_bundle {
        Some(bundle) if bundle.is_empty() => return Err(ErroreFrame::NonValido),
        Some(bundle) if bundle.len() > MAX_PAIRING_KEY_BUNDLE_BYTES => {
            return Err(ErroreFrame::DatiTroppoGrandi);
        }
        other => other,
    };
    let device_id = DeviceId::parse(&wire.device_id).map_err(|_| ErroreFrame::NonValido)?;
    let label = valida_etichetta_dispositivo(&wire.label).map_err(|_| ErroreFrame::NonValido)?;
    let device_public_key = decodifica_chiave_pubblica(&wire.device_public_key)?;
    let autorizzazione = parse_firma_autorizzazione(
        &wire.auth_kind,
        &wire.signature,
        wire.authenticator_data.as_deref(),
        wire.client_data_json.as_deref(),
    )?;
    Ok(FrameClient::AutorizzaDispositivo {
        richiesta: parse_richiesta(wire.request_id)?,
        certificato: CertificatoDispositivo {
            device_id,
            label,
            device_public_key,
            epoch: wire.epoch,
            autorizzazione,
        },
        key_bundle,
    })
}

pub(super) fn parse_revoca_dispositivo(
    wire: RevocaDispositivoIngressoWire,
) -> Result<FrameClient, ErroreFrame> {
    if wire.epoch == 0 {
        return Err(ErroreFrame::NonValido);
    }
    let target_device_id =
        DeviceId::parse(&wire.target_device_id).map_err(|_| ErroreFrame::NonValido)?;
    let autorizzazione = parse_firma_autorizzazione(
        &wire.auth_kind,
        &wire.signature,
        wire.authenticator_data.as_deref(),
        wire.client_data_json.as_deref(),
    )?;
    Ok(FrameClient::RevocaDispositivo {
        richiesta: parse_richiesta(wire.request_id)?,
        revoca: RevocaDispositivo {
            target_device_id,
            epoch: wire.epoch,
            autorizzazione,
        },
    })
}

pub(super) fn parse_elenca_dispositivi(
    wire: ElencaDispositiviWire,
) -> Result<FrameClient, ErroreFrame> {
    Ok(FrameClient::ElencaDispositivi {
        richiesta: parse_richiesta(wire.request_id)?,
    })
}

pub(super) fn parse_instrada_sync_dispositivo(
    wire: InstradaSyncDispositivoWire,
) -> Result<FrameClient, ErroreFrame> {
    let destinatario_device_id = parse_optional_device_id(wire.to_device_id)?;
    let tipo = TipoSyncDispositivo::parse(&wire.sync_kind).ok_or(ErroreFrame::NonValido)?;
    Ok(FrameClient::InstradaSyncDispositivo {
        richiesta: parse_richiesta(wire.request_id)?,
        destinatario_device_id,
        tipo,
        corpo: parse_corpo(wire.body)?,
    })
}

pub(super) fn parse_pubblica_prekey_pairing(
    wire: PubblicaPrekeyPairingWire,
) -> Result<FrameClient, ErroreFrame> {
    if wire.bundle.is_empty() {
        return Err(ErroreFrame::NonValido);
    }
    if wire.bundle.len() > MAX_PAIRING_PREKEY_BYTES {
        return Err(ErroreFrame::DatiTroppoGrandi);
    }
    let device_id = DeviceId::parse(&wire.device_id).map_err(|_| ErroreFrame::NonValido)?;
    if device_id.is_legacy() {
        return Err(ErroreFrame::NonValido);
    }
    Ok(FrameClient::PubblicaPrekeyPairing {
        richiesta: parse_richiesta(wire.request_id)?,
        tacitus_id: parse_tacitus_id(wire.tacitus_id)?,
        device_id,
        bundle: wire.bundle,
    })
}

pub(super) fn parse_recupera_prekey_pairing(
    wire: RecuperaPrekeyPairingWire,
) -> Result<FrameClient, ErroreFrame> {
    let device_id = DeviceId::parse(&wire.device_id).map_err(|_| ErroreFrame::NonValido)?;
    if device_id.is_legacy() {
        return Err(ErroreFrame::NonValido);
    }
    Ok(FrameClient::RecuperaPrekeyPairing {
        richiesta: parse_richiesta(wire.request_id)?,
        device_id,
    })
}

fn parse_firma_autorizzazione(
    auth_kind: &str,
    signature_b64: &str,
    authenticator_data_b64: Option<&str>,
    client_data_json_b64: Option<&str>,
) -> Result<FirmaAutorizzazione, ErroreFrame> {
    let firma = match auth_kind {
        "direct" => decodifica_firma(signature_b64)?,
        "webauthn" => decodifica_bytes_b64(signature_b64, 1, 128)?,
        _ => return Err(ErroreFrame::NonValido),
    };
    let authenticator_data = authenticator_data_b64
        .map(|raw| decodifica_bytes_b64(raw, 37, 1024))
        .transpose()?;
    let client_data_json = client_data_json_b64
        .map(|raw| decodifica_bytes_b64(raw, 16, 2048))
        .transpose()?;
    FirmaAutorizzazione::from_parts(auth_kind, firma, authenticator_data, client_data_json)
        .map_err(|_| ErroreFrame::NonValido)
}
