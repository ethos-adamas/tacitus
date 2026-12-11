use wasm_bindgen::prelude::*;

#[cfg(feature = "client-crypto")]
use crate::ratchet::PeerSession;
use crate::{
    ProtocolError,
    codec::{decode_fixed, format_tacitus_id, parse_tacitus_id},
    identity::{
        CONTACT_REQUEST_POW_BITS, IdentityDocument, authentication_payload,
        nickname_update_payload, normalize_nickname, reconnect_receipt_payload,
        solve_contact_request_pow, verify_contact_request_pow, verify_nickname_update,
        verify_reconnect_receipt,
    },
};

pub(crate) fn js_error(error: ProtocolError) -> JsValue {
    JsValue::from_str(&error.to_string())
}

#[wasm_bindgen]
impl IdentityDocument {
    #[wasm_bindgen(constructor)]
    pub fn wasm_new(nickname: &str, public_key: Vec<u8>) -> Result<IdentityDocument, JsValue> {
        Self::new(nickname, public_key).map_err(js_error)
    }

    #[wasm_bindgen(getter, js_name = nickname)]
    pub fn wasm_nickname(&self) -> String {
        self.nickname().to_owned()
    }

    #[wasm_bindgen(getter, js_name = id)]
    pub fn wasm_id(&self) -> String {
        format_tacitus_id(self.id())
    }

    #[wasm_bindgen(getter, js_name = publicKey)]
    pub fn wasm_public_key(&self) -> Vec<u8> {
        self.public_key().to_vec()
    }
}

#[cfg(feature = "client-crypto")]
#[wasm_bindgen]
impl PeerSession {
    #[wasm_bindgen(js_name = start)]
    pub fn wasm_initiator(
        own: IdentityDocument,
        expected_peer: &str,
    ) -> Result<PeerSession, JsValue> {
        let peer = parse_tacitus_id(expected_peer).map_err(js_error)?;
        Self::initiator(own, &peer).map_err(js_error)
    }

    #[wasm_bindgen(js_name = answer)]
    pub fn wasm_responder(
        own: IdentityDocument,
        expected_peer: &str,
        offer: &str,
    ) -> Result<PeerSession, JsValue> {
        let peer = parse_tacitus_id(expected_peer).map_err(js_error)?;
        Self::responder(own, &peer, offer).map_err(js_error)
    }

    #[wasm_bindgen(js_name = takeOutbound)]
    pub fn wasm_take_outbound(&mut self) -> Option<String> {
        self.take_outbound()
    }

    #[wasm_bindgen(js_name = signaturePayload)]
    pub fn wasm_signature_payload(&self) -> Option<Vec<u8>> {
        self.signature_payload()
    }

    #[wasm_bindgen(js_name = completeSignature)]
    pub fn wasm_complete_signature(&mut self, signature: &[u8]) -> Result<(), JsValue> {
        self.complete_signature(signature).map_err(js_error)
    }

    #[wasm_bindgen(js_name = receiveHandshake)]
    pub fn wasm_receive_handshake(&mut self, frame: &str) -> Result<(), JsValue> {
        self.receive_handshake(frame).map_err(js_error)
    }

    #[wasm_bindgen(getter, js_name = ready)]
    pub fn wasm_ready(&self) -> bool {
        self.is_ready()
    }

    #[wasm_bindgen(getter, js_name = peerNickname)]
    pub fn wasm_peer_nickname(&self) -> Option<String> {
        self.peer_nickname().map(str::to_owned)
    }

    #[wasm_bindgen(getter, js_name = peerPublicKey)]
    pub fn wasm_peer_public_key(&self) -> Option<Vec<u8>> {
        self.peer_public_key()
    }

    #[wasm_bindgen(js_name = encrypt)]
    pub fn wasm_encrypt(&mut self, text: &str, created_at: u64) -> Result<String, JsValue> {
        self.encrypt(text, created_at).map_err(js_error)
    }

    #[wasm_bindgen(js_name = encryptWithId)]
    pub fn wasm_encrypt_with_id(
        &mut self,
        text: &str,
        created_at: u64,
        message_id: &str,
    ) -> Result<String, JsValue> {
        self.encrypt_with_id(text, created_at, message_id)
            .map_err(js_error)
    }

    #[wasm_bindgen(js_name = encryptContent)]
    pub fn wasm_encrypt_content(
        &mut self,
        content: &str,
        created_at: u64,
    ) -> Result<String, JsValue> {
        self.encrypt_content(content, created_at).map_err(js_error)
    }

    #[wasm_bindgen(js_name = encryptContentWithId)]
    pub fn wasm_encrypt_content_with_id(
        &mut self,
        content: &str,
        created_at: u64,
        message_id: &str,
    ) -> Result<String, JsValue> {
        self.encrypt_content_with_id(content, created_at, message_id)
            .map_err(js_error)
    }

    #[wasm_bindgen(js_name = decrypt)]
    pub fn wasm_decrypt(&mut self, envelope: &str) -> Result<String, JsValue> {
        serde_json::to_string(&self.decrypt(envelope).map_err(js_error)?)
            .map_err(|_| JsValue::from_str("cannot encode decrypted message"))
    }

    #[wasm_bindgen(js_name = exportStateJson)]
    pub fn wasm_export_state_json(&self) -> Result<String, JsValue> {
        self.export_state_json().map_err(js_error)
    }

    #[wasm_bindgen(js_name = importStateJson)]
    pub fn wasm_import_state_json(
        own: IdentityDocument,
        expected_peer: &str,
        json: &str,
    ) -> Result<PeerSession, JsValue> {
        let peer = parse_tacitus_id(expected_peer).map_err(js_error)?;
        Self::import_state_json(own, &peer, json).map_err(js_error)
    }
}

#[wasm_bindgen(js_name = authenticationPayload)]
pub fn wasm_authentication_payload(
    nickname: &str,
    public_key: Vec<u8>,
    nonce: &str,
) -> Result<Vec<u8>, JsValue> {
    let identity = IdentityDocument::new(nickname, public_key).map_err(js_error)?;
    let nonce = decode_fixed::<32>(nonce, "invalid authentication challenge").map_err(js_error)?;
    authentication_payload(&identity, &nonce).map_err(js_error)
}

#[wasm_bindgen(js_name = reconnectReceiptPayload)]
pub fn wasm_reconnect_receipt_payload(
    beneficiary_id: &str,
    signer_id: &str,
) -> Result<Vec<u8>, JsValue> {
    let beneficiary = parse_tacitus_id(beneficiary_id).map_err(js_error)?;
    let signer = parse_tacitus_id(signer_id).map_err(js_error)?;
    reconnect_receipt_payload(&beneficiary, &signer).map_err(js_error)
}

#[wasm_bindgen(js_name = verifyReconnectReceipt)]
pub fn wasm_verify_reconnect_receipt(
    beneficiary_id: &str,
    signer: &IdentityDocument,
    signature: &[u8],
) -> Result<(), JsValue> {
    let beneficiary = parse_tacitus_id(beneficiary_id).map_err(js_error)?;
    verify_reconnect_receipt(&beneficiary, signer, signature).map_err(js_error)
}

#[wasm_bindgen(js_name = normalizeNickname)]
pub fn wasm_normalize_nickname(nickname: &str) -> Result<String, JsValue> {
    normalize_nickname(nickname).map_err(js_error)
}

#[wasm_bindgen(js_name = nicknameUpdatePayload)]
pub fn wasm_nickname_update_payload(
    tacitus_id: &str,
    new_nickname: &str,
    updated_at: u64,
) -> Result<Vec<u8>, JsValue> {
    let tid = parse_tacitus_id(tacitus_id).map_err(js_error)?;
    nickname_update_payload(&tid, new_nickname, updated_at).map_err(js_error)
}

#[wasm_bindgen(js_name = verifyNicknameUpdate)]
pub fn wasm_verify_nickname_update(
    tacitus_id: &str,
    new_nickname: &str,
    updated_at: u64,
    public_key: &[u8],
    signature: &[u8],
) -> Result<String, JsValue> {
    let tid = parse_tacitus_id(tacitus_id).map_err(js_error)?;
    verify_nickname_update(&tid, new_nickname, updated_at, public_key, signature).map_err(js_error)
}

#[wasm_bindgen(js_name = solveContactRequestPow)]
pub fn wasm_solve_contact_request_pow(from_id: &str, to_id: &str) -> Result<u32, JsValue> {
    let from = parse_tacitus_id(from_id).map_err(js_error)?;
    let to = parse_tacitus_id(to_id).map_err(js_error)?;
    solve_contact_request_pow(&from, &to, CONTACT_REQUEST_POW_BITS).map_err(js_error)
}

#[wasm_bindgen(js_name = verifyContactRequestPow)]
pub fn wasm_verify_contact_request_pow(
    from_id: &str,
    to_id: &str,
    nonce: u32,
) -> Result<bool, JsValue> {
    let from = parse_tacitus_id(from_id).map_err(js_error)?;
    let to = parse_tacitus_id(to_id).map_err(js_error)?;
    Ok(verify_contact_request_pow(
        &from,
        &to,
        u64::from(nonce),
        CONTACT_REQUEST_POW_BITS,
    ))
}
