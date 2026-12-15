use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use tacitus_protocol::{IdentityDocument, normalize_nickname, verify_authentication};

use crate::{
    application::ports::autenticatore_identita::{
        AutenticatoreIdentita, AutenticazioneFallita, RispostaAutenticazione, SfidaAutenticazione,
    },
    domain::identita::{IdentitaAutenticata, TacitusId},
};

#[derive(Clone, Copy, Default)]
pub struct AutenticatoreProtocolloV3;

impl AutenticatoreIdentita for AutenticatoreProtocolloV3 {
    fn nuova_sfida(&self) -> SfidaAutenticazione {
        let mut nonce = [0_u8; 32];
        p256::elliptic_curve::common::getrandom::fill(&mut nonce)
            .expect("generatore casuale OS non disponibile");
        SfidaAutenticazione(nonce)
    }

    fn autentica(
        &self,
        sfida: &SfidaAutenticazione,
        risposta: RispostaAutenticazione<'_>,
    ) -> Result<IdentitaAutenticata, AutenticazioneFallita> {
        let chiave_pubblica = URL_SAFE_NO_PAD
            .decode(risposta.chiave_pubblica)
            .map_err(|_| AutenticazioneFallita)?;
        let firma = URL_SAFE_NO_PAD
            .decode(risposta.firma)
            .map_err(|_| AutenticazioneFallita)?;
        let identity_nick = risposta.identity_nickname.unwrap_or(risposta.nickname);
        let documento = IdentityDocument::new(identity_nick, chiave_pubblica.clone())
            .map_err(|_| AutenticazioneFallita)?;
        verify_authentication(&documento, &sfida.0, &firma).map_err(|_| AutenticazioneFallita)?;
        let display_nickname =
            normalize_nickname(risposta.nickname).map_err(|_| AutenticazioneFallita)?;
        IdentitaAutenticata::con_identity_nickname(
            TacitusId::from_bytes(*documento.id()),
            documento.nickname().to_owned(),
            display_nickname,
            chiave_pubblica,
        )
        .map_err(|_| AutenticazioneFallita)
    }
}

pub fn frame_sfida(sfida: &SfidaAutenticazione) -> FrameServer {
    FrameServer::SfidaAutenticazione {
        v: VERSIONE_PROTOCOLLO,
        nonce: URL_SAFE_NO_PAD.encode(sfida.0),
    }
}

use super::{FrameServer, VERSIONE_PROTOCOLLO};
