use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    path::PathBuf,
    sync::Arc,
};

use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use serde::Deserialize;
use serde_json::Value;
use sha2::{Digest, Sha256};
use tacitus_backend::{
    application::relay::EventoSessione,
    domain::{
        MAX_GROUP_CALL_PARTICIPANTS, MAX_PINNED_MESSAGES_PER_CHAT, MAX_VOICE_BLOB_BYTES,
        VOICE_BLOB_TTL_SECS,
        dispositivi::{
            DeviceId, FirmaAutorizzazione, MAX_PAIRING_PREKEY_BYTES, PAIRING_PREKEY_TTL_SECS,
        },
        gruppi::{
            MASSIME_REVOCHE_PER_GRUPPO, MASSIMI_CAMBI_RUOLO, MASSIMO_GRUPPI_PER_IDENTITA,
            MASSIMO_INVITI_PER_GRUPPO, MASSIMO_MEMBRI_PER_GRUPPO, MAX_GROUP_REVOCATIONS_PER_FRAME,
            MAX_GROUP_ROLE_CHANGES_PER_FRAME,
        },
        identita::TacitusId,
        relay::MAX_RELAY_BODY_BYTES,
        relazioni::{
            MASSIMO_BLOCCHI_PER_IDENTITA, MASSIMO_INTENTI_RICONNESSIONE,
            MAX_RECONNECT_RECEIPTS_PER_FRAME,
        },
    },
    infrastructure::{
        storage::MAX_OFFLINE_PAYLOAD_BYTES,
        websocket::{
            MASSIMA_DIMENSIONE_FRAME, WS_CLOSE_DEVICE_REVOKED_CODE, WS_CLOSE_DEVICE_REVOKED_REASON,
            WS_CLOSE_SESSION_REPLACED_REASON,
        },
        wire::{
            CodiceErrore, DispositivoWire, FrameClient, FrameServer, IceServerConfigWire,
            MembroGruppoWire, PartecipanteChiamataGruppoWire, PasskeyIdentitaWire,
            RevocaDispositivoWire, RevocaGruppoWire, TIPI_FRAME_CLIENT_WIRE,
            TIPI_FRAME_SERVER_WIRE, VERSIONE_PROTOCOLLO, parse_frame_client,
        },
    },
};
use tacitus_protocol::{
    HYBRID_PUBLIC_KEY_LEN, HYBRID_SIGNATURE_LEN, HybridSigningKey, IdentityDocument,
    MAX_GROUP_NAME_CHARS, MAX_TEXT_CHARACTERS, MIN_GROUP_NAME_CHARS, format_tacitus_id,
};

const VAPID_PK: &str =
    "BOJTSjUy0I-7oC3eZZ7mK9ADH-LbeFWW71CTAkRrAwhS4PFXWkxjPMcZ3-5f2oYtdk78lsPzDuAFXELCPxhO2MY";
const DEV1_ID: &str = "01040-G2081-040G2-08104-0G2081";
const DEV2_ID: &str = "02081-040G2-08104-0G208-1040G2";
const PASSKEY_PK: &str =
    "BI5TO2-gv3tGJbswZnwB-2B--fi4qA_vWzAGKHAxh7Kjc-sdveAzGDZtBp-DpvWQAFPHNjPLBBshxV4ahsH0ALQ";
const GROUP_ID: &str = "0G208-1040G-20810-40G20-81040G";
const CALL_ID: &str = "call-0001-uuid";
const SIG64_WEBAUTHN: &str =
    "q6urq6urq6urq6urq6urq6urq6urq6urq6urq6urq6urq6urq6urq6urq6urq6urq6urq6urq6urq6urq6urqw";
const NONCE32: &str = "VVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVU";
const CRED_ID: &str = "mZmZmZmZmZmZmZmZmZmZmZmZmZmZmZmZmZmZmZmZmZk";
const PAIRING_BUNDLE: &str =
    "{\"v\":5,\"device_id\":\"01040-G2081-040G2-08104-0G2081\",\"suite\":\"0x05\"}";
const PAIRING_EXPIRES_AT: i64 = 1_740_000_600;

struct GoldenFixtures {
    alice_id: String,
    alice_pk: String,
    bob_pk: String,
    role_signature: String,
    bob_id: String,
    carol_id: String,
    dev1_pk: String,
    hybrid_sig_1: String,
    hybrid_sig_2: String,
    pairing_commitment: String,
}

impl GoldenFixtures {
    fn deterministic() -> Self {
        let alice_key = HybridSigningKey::from_parts([0x11; 32], [0x21; 32]).expect("alice key");
        let bob_key = HybridSigningKey::from_parts([0x12; 32], [0x22; 32]).expect("bob key");
        let carol_key = HybridSigningKey::from_parts([0x13; 32], [0x23; 32]).expect("carol key");
        let dev1_key = HybridSigningKey::from_parts([0x14; 32], [0x24; 32]).expect("dev1 key");

        let alice_pk_bytes = alice_key.public_key().expect("alice pk");
        let bob_pk_bytes = bob_key.public_key().expect("bob pk");
        let carol_pk_bytes = carol_key.public_key().expect("carol pk");
        let dev1_pk_bytes = dev1_key.public_key().expect("dev1 pk");

        let alice_doc = IdentityDocument::new("alice_main", alice_pk_bytes.clone()).expect("alice");
        let bob_doc = IdentityDocument::new("bob", bob_pk_bytes).expect("bob");
        let carol_doc = IdentityDocument::new("carol", carol_pk_bytes).expect("carol");

        let sig1 = alice_key
            .sign(b"tacitus/golden/v5/sig-1")
            .expect("hybrid sig 1");
        let sig2 = alice_key
            .sign(b"tacitus/golden/v5/sig-2")
            .expect("hybrid sig 2");

        let digest = Sha256::digest(PAIRING_BUNDLE.as_bytes());
        let mut pairing_commitment = String::with_capacity(64);
        for byte in digest {
            use std::fmt::Write as _;
            let _ = write!(&mut pairing_commitment, "{byte:02x}");
        }

        Self {
            alice_id: format_tacitus_id(alice_doc.id()),
            alice_pk: URL_SAFE_NO_PAD.encode(alice_pk_bytes),
            bob_pk: URL_SAFE_NO_PAD.encode(bob_doc.public_key()),
            role_signature: URL_SAFE_NO_PAD.encode(
                alice_key
                    .sign(
                        format!(
                            "tacitus/group-role/v5\0{GROUP_ID}\0{}\0{}\0promote\0{}\0{}",
                            format_tacitus_id(alice_doc.id()),
                            format_tacitus_id(bob_doc.id()),
                            1,
                            1
                        )
                        .as_bytes(),
                    )
                    .unwrap(),
            ),
            bob_id: format_tacitus_id(bob_doc.id()),
            carol_id: format_tacitus_id(carol_doc.id()),
            dev1_pk: URL_SAFE_NO_PAD.encode(dev1_pk_bytes),
            hybrid_sig_1: URL_SAFE_NO_PAD.encode(sig1),
            hybrid_sig_2: URL_SAFE_NO_PAD.encode(sig2),
            pairing_commitment,
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct WireV5GoldenContract {
    version: u8,
    limits: WireV5Limits,
    error_codes: Vec<String>,
    client_frames: Vec<GoldenFrameEntry>,
    server_frames: Vec<GoldenFrameEntry>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct WireV5Limits {
    max_message_length: usize,
    max_reconnect_receipts: usize,
    max_reconnect_receipts_per_frame: usize,
    max_blocks_per_identity: usize,
    group_name_min: usize,
    group_name_max: usize,
    max_active_groups: usize,
    max_group_members: usize,
    max_group_pending_invites: usize,
    max_group_revocations: usize,
    max_group_role_changes: usize,
    max_group_role_changes_per_frame: usize,
    max_group_revocations_per_frame: usize,
    ws_close_device_revoked_code: u16,
    ws_close_device_revoked_reason: String,
    ws_close_session_replaced_reason: String,
    max_voice_blob_bytes: usize,
    voice_blob_ttl_secs: i64,
    max_group_call_participants: usize,
    max_pinned_messages_per_chat: usize,
    max_relay_body_bytes: usize,
    max_offline_payload_bytes: usize,
    max_ws_frame_bytes: usize,
    hybrid_public_key_bytes: usize,
    hybrid_signature_bytes: usize,
    max_pairing_prekey_bytes: usize,
    pairing_prekey_ttl_secs: i64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct GoldenFrameEntry {
    name: String,
    expected_type: String,
    json: Value,
}

fn percorso_contratto_golden() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../protocol/contracts/wire_v5_golden.json")
}

fn carica_contratto_golden() -> WireV5GoldenContract {
    let percorso = percorso_contratto_golden();
    let contenuto = fs::read_to_string(&percorso)
        .unwrap_or_else(|err| panic!("impossibile leggere {}: {err}", percorso.display()));
    serde_json::from_str(&contenuto)
        .unwrap_or_else(|err| panic!("JSON golden contract non valido: {err}"))
}

fn campioni_frame_server(fx: &GoldenFixtures) -> Vec<FrameServer> {
    let v = VERSIONE_PROTOCOLLO;
    vec![
        FrameServer::SfidaAutenticazione {
            v,
            nonce: NONCE32.to_owned(),
        },
        FrameServer::AutenticazioneCompletata {
            v,
            nickname: "alice".to_owned(),
            identity_nickname: Some("alice_main".to_owned()),
            nickname_updated_at: Some(1_740_000_000_000),
            tacitus_id: fx.alice_id.clone(),
            device_id: Some(DEV1_ID.to_owned()),
            key_bundle: Some("eyJlbmNyeXB0ZWQiOiJ0ZXN0In0".to_owned()),
            vapid_public_key: Some(VAPID_PK.to_owned()),
            blocked_ids: vec![fx.carol_id.clone()],
            media_token: Some("mt-sample-token".to_owned()),
            ice_servers: Some(vec![IceServerConfigWire {
                urls: vec!["stun:stun.tacitus.example:3478".to_owned()],
                username: None,
                credential: None,
            }]),
        },
        FrameServer::CodaOfflineDrenata { v },
        FrameServer::IntentoConfermato {
            v,
            request_id: Some("req-contact-add".to_owned()),
            tacitus_id: fx.bob_id.clone(),
        },
        FrameServer::RichiestaContattoInviata {
            v,
            request_id: Some("req-contact-request".to_owned()),
            tacitus_id: fx.bob_id.clone(),
        },
        FrameServer::RichiestaContattoRicevuta {
            v,
            tacitus_id: fx.bob_id.clone(),
            nickname: "bob".to_owned(),
            created_at: 1_740_000_000,
        },
        FrameServer::RichiestaContattoRimossa {
            v,
            request_id: Some("req-contact-request-cancel".to_owned()),
            tacitus_id: fx.bob_id.clone(),
        },
        FrameServer::ContattoAssociato {
            v,
            tacitus_id: fx.bob_id.clone(),
            nickname: "bob".to_owned(),
            online: true,
            peer_features: vec!["offline_delivery".to_owned(), "multi_device".to_owned()],
            devices: vec![DEV1_ID.to_owned()],
        },
        FrameServer::RiconnessioneSincronizzata {
            v,
            request_id: "req-reconnect".to_owned(),
        },
        FrameServer::RelazioneCambiata {
            v,
            tacitus_id: fx.bob_id.clone(),
            active: true,
        },
        FrameServer::ContattoRimosso {
            v,
            request_id: "req-contact-remove".to_owned(),
            tacitus_id: fx.bob_id.clone(),
        },
        FrameServer::BloccoConfermato {
            v,
            request_id: "req-contact-block".to_owned(),
            tacitus_id: fx.carol_id.clone(),
        },
        FrameServer::SbloccoConfermato {
            v,
            request_id: Some("req-contact-unblock".to_owned()),
            tacitus_id: fx.carol_id.clone(),
        },
        FrameServer::PresenzaCambiata {
            v,
            tacitus_id: fx.bob_id.clone(),
            online: true,
            devices: vec![DEV1_ID.to_owned()],
        },
        FrameServer::HandshakeInviato {
            v,
            request_id: "req-handshake".to_owned(),
        },
        FrameServer::HandshakeRicevuto {
            v,
            from_id: fx.bob_id.clone(),
            from_device_id: Some(DEV1_ID.to_owned()),
            body: Arc::from("handshake-ciphertext-v5"),
        },
        FrameServer::MessaggioInviato {
            v,
            request_id: "req-message".to_owned(),
            queued: Some(false),
        },
        FrameServer::MessaggioRicevuto {
            v,
            from_id: fx.bob_id.clone(),
            from_device_id: Some(DEV1_ID.to_owned()),
            body: Arc::from("message-ciphertext-v5"),
        },
        FrameServer::StatoGruppo {
            v,
            request_id: "req-group-join".to_owned(),
            group_id: GROUP_ID.to_owned(),
            group_name: "Core Team".to_owned(),
            creator_id: fx.alice_id.clone(),
            role_revision: None,
            members: vec![MembroGruppoWire {
                tacitus_id: fx.alice_id.clone(),
                nickname: "alice".to_owned(),
                member_epoch: 1,
                online: true,
                device_ids: vec![DEV1_ID.to_owned()],
            }],
            revocations: vec![RevocaGruppoWire {
                target_id: fx.carol_id.clone(),
                epoch: 2,
                issuer_id: None,
                revocation_signature: fx.hybrid_sig_1.clone(),
            }],
            total_revocations: Some(20),
        },
        FrameServer::RevocheGruppoSincronizzate {
            v,
            request_id: "req-group-revocations-sync".to_owned(),
            group_id: GROUP_ID.to_owned(),
            offset: 0,
            total: 1,
            has_more: false,
            revocations: vec![RevocaGruppoWire {
                target_id: fx.carol_id.clone(),
                epoch: 2,
                issuer_id: None,
                revocation_signature: fx.hybrid_sig_1.clone(),
            }],
        },
        FrameServer::MembroGruppoOnline {
            v,
            group_id: GROUP_ID.to_owned(),
            tacitus_id: fx.bob_id.clone(),
            nickname: "bob".to_owned(),
            member_epoch: 1,
            device_id: Some(DEV1_ID.to_owned()),
            device_ids: vec![DEV1_ID.to_owned()],
        },
        FrameServer::MembroGruppoOffline {
            v,
            group_id: GROUP_ID.to_owned(),
            tacitus_id: fx.bob_id.clone(),
            device_id: Some(DEV1_ID.to_owned()),
            online: Some(false),
            device_ids: Vec::new(),
        },
        FrameServer::MembroGruppoUscito {
            v,
            group_id: GROUP_ID.to_owned(),
            tacitus_id: fx.bob_id.clone(),
        },
        FrameServer::MembroGruppoRimosso {
            issuer_id: None,
            v,
            request_id: Some("req-group-remove".to_owned()),
            group_id: GROUP_ID.to_owned(),
            target_id: fx.carol_id.clone(),
            epoch: 2,
            revocation_signature: fx.hybrid_sig_1.clone(),
        },
        FrameServer::GruppoSciolto {
            v,
            group_id: GROUP_ID.to_owned(),
            dissolution_signature: fx.hybrid_sig_2.clone(),
        },
        FrameServer::InvitoGruppoRicevuto {
            founder_id: None,
            v,
            group_id: GROUP_ID.to_owned(),
            group_name: "Core Team".to_owned(),
            creator_id: fx.alice_id.clone(),
            creator_nickname: "alice".to_owned(),
            creator_identity_nickname: Some("alice_main".to_owned()),
            creator_public_key: fx.alice_pk.clone(),
            member_epoch: 1,
            member_signature: fx.hybrid_sig_1.clone(),
        },
        FrameServer::InvitoGruppoInviato {
            v,
            request_id: "req-group-invite".to_owned(),
            group_id: GROUP_ID.to_owned(),
            target_id: fx.bob_id.clone(),
        },
        FrameServer::InvitoGruppoAnnullato {
            v,
            request_id: Some("req-group-invite-cancel".to_owned()),
            group_id: GROUP_ID.to_owned(),
            target_id: fx.bob_id.clone(),
        },
        FrameServer::InvitoGruppoAccettato {
            v,
            group_id: GROUP_ID.to_owned(),
            target_id: fx.bob_id.clone(),
            member_epoch: 1,
        },
        FrameServer::InvitoGruppoRifiutato {
            v,
            request_id: Some("req-group-invite-decline".to_owned()),
            group_id: GROUP_ID.to_owned(),
            target_id: fx.bob_id.clone(),
        },
        FrameServer::PayloadPairwiseGruppoInviato {
            v,
            request_id: "req-group-pairwise".to_owned(),
            group_id: GROUP_ID.to_owned(),
            to_id: fx.bob_id.clone(),
            kind: "sender_key",
        },
        FrameServer::PayloadPairwiseGruppoRicevuto {
            v,
            group_id: GROUP_ID.to_owned(),
            from_id: fx.bob_id.clone(),
            from_device_id: Some(DEV1_ID.to_owned()),
            kind: "sender_key",
            body: Arc::from("group-sender-key-ciphertext"),
        },
        FrameServer::MessaggioGruppoInviato {
            v,
            request_id: "req-group-message".to_owned(),
            group_id: GROUP_ID.to_owned(),
            queued_count: Some(1),
        },
        FrameServer::MessaggioGruppoRicevuto {
            v,
            group_id: GROUP_ID.to_owned(),
            from_id: fx.bob_id.clone(),
            from_device_id: Some(DEV1_ID.to_owned()),
            body: Arc::from("group-message-ciphertext"),
        },
        FrameServer::GruppoAbbandonato {
            v,
            request_id: "req-group-leave".to_owned(),
            group_id: GROUP_ID.to_owned(),
        },
        FrameServer::GruppoEliminato {
            v,
            request_id: "req-group-delete".to_owned(),
            group_id: GROUP_ID.to_owned(),
        },
        FrameServer::PushIscritto {
            v,
            request_id: "req-push-subscribe".to_owned(),
        },
        FrameServer::PushDisiscritto {
            v,
            request_id: "req-push-unsubscribe".to_owned(),
        },
        FrameServer::PasskeyRegistrata {
            v,
            request_id: Some("req-passkey-register".to_owned()),
            passkey: PasskeyIdentitaWire {
                credential_id: CRED_ID.to_owned(),
                public_key: PASSKEY_PK.to_owned(),
                rp_id: "tacitus.example".to_owned(),
            },
        },
        FrameServer::DispositivoAutorizzato {
            v,
            request_id: Some("req-device-authorize".to_owned()),
            device: DispositivoWire {
                device_id: DEV1_ID.to_owned(),
                label: "Laptop".to_owned(),
                device_public_key: fx.dev1_pk.clone(),
                epoch: 1,
                online: true,
            },
        },
        FrameServer::DispositivoRevocato {
            v,
            request_id: Some("req-device-revoke".to_owned()),
            revocation: RevocaDispositivoWire {
                target_device_id: DEV2_ID.to_owned(),
                epoch: 2,
                auth_kind: "webauthn".to_owned(),
                signature: SIG64_WEBAUTHN.to_owned(),
            },
        },
        FrameServer::StatoDispositivi {
            v,
            request_id: "req-device-list".to_owned(),
            devices: vec![DispositivoWire {
                device_id: DEV1_ID.to_owned(),
                label: "Laptop".to_owned(),
                device_public_key: fx.dev1_pk.clone(),
                epoch: 1,
                online: true,
            }],
            passkey: Some(PasskeyIdentitaWire {
                credential_id: CRED_ID.to_owned(),
                public_key: PASSKEY_PK.to_owned(),
                rp_id: "tacitus.example".to_owned(),
            }),
            revocations: vec![RevocaDispositivoWire {
                target_device_id: DEV2_ID.to_owned(),
                epoch: 2,
                auth_kind: "webauthn".to_owned(),
                signature: SIG64_WEBAUTHN.to_owned(),
            }],
        },
        FrameServer::PresenzaDispositivoCambiata {
            v,
            device_id: DEV1_ID.to_owned(),
            label: "Laptop".to_owned(),
            online: true,
        },
        FrameServer::SyncDispositivoInviato {
            v,
            request_id: "req-device-sync".to_owned(),
            delivered: 1,
        },
        FrameServer::SyncDispositivoRicevuto {
            v,
            from_device_id: DEV1_ID.to_owned(),
            sync_kind: "delta",
            body: Arc::from("device-sync-delta-ciphertext"),
        },
        FrameServer::PrekeyPairingPubblicato {
            v,
            request_id: "req-pairing-publish".to_owned(),
            device_id: DEV1_ID.to_owned(),
            commitment: fx.pairing_commitment.clone(),
            expires_at: PAIRING_EXPIRES_AT,
        },
        FrameServer::PrekeyPairingRecuperato {
            v,
            request_id: "req-pairing-fetch".to_owned(),
            device_id: DEV1_ID.to_owned(),
            bundle: PAIRING_BUNDLE.to_owned(),
            commitment: fx.pairing_commitment.clone(),
            expires_at: PAIRING_EXPIRES_AT,
        },
        FrameServer::NicknameIdentitaAggiornato {
            v,
            request_id: Some("req-nickname-update".to_owned()),
            nickname: "alice_new".to_owned(),
            updated_at: 1_740_000_000_000,
        },
        FrameServer::NicknameContattoAggiornato {
            v,
            tacitus_id: fx.bob_id.clone(),
            nickname: "bob_new".to_owned(),
            updated_at: 1_740_000_000_000,
        },
        FrameServer::NicknameMembroGruppoAggiornato {
            v,
            group_id: GROUP_ID.to_owned(),
            tacitus_id: fx.bob_id.clone(),
            nickname: "bob_new".to_owned(),
            updated_at: 1_740_000_000_000,
        },
        FrameServer::ChiamataInviata {
            v,
            request_id: "req-call-invite".to_owned(),
            to_id: fx.bob_id.clone(),
            call_id: CALL_ID.to_owned(),
        },
        FrameServer::ChiamataInvitata {
            v,
            from_id: fx.bob_id.clone(),
            from_device_id: Some(DEV1_ID.to_owned()),
            call_id: CALL_ID.to_owned(),
            video: true,
            body: Arc::from("encrypted-sdp-offer"),
        },
        FrameServer::ChiamataAccettata {
            v,
            from_id: fx.bob_id.clone(),
            from_device_id: Some(DEV1_ID.to_owned()),
            call_id: CALL_ID.to_owned(),
            video: true,
            body: Arc::from("encrypted-sdp-answer"),
        },
        FrameServer::IceChiamataRicevuto {
            v,
            from_id: fx.bob_id.clone(),
            from_device_id: Some(DEV1_ID.to_owned()),
            call_id: CALL_ID.to_owned(),
            body: Arc::from("encrypted-ice-candidate"),
        },
        FrameServer::ChiamataTerminata {
            v,
            from_id: fx.bob_id.clone(),
            from_device_id: Some(DEV1_ID.to_owned()),
            call_id: CALL_ID.to_owned(),
            reason: "hangup",
        },
        FrameServer::StatoMediaChiamataRicevuto {
            v,
            from_id: fx.bob_id.clone(),
            from_device_id: Some(DEV1_ID.to_owned()),
            call_id: CALL_ID.to_owned(),
            body: Arc::from("encrypted-media-state"),
        },
        FrameServer::StatoChiamataGruppo {
            v,
            request_id: Some("req-group-call-join".to_owned()),
            group_id: GROUP_ID.to_owned(),
            participants: vec![PartecipanteChiamataGruppoWire {
                tacitus_id: fx.bob_id.clone(),
                device_id: Some(DEV1_ID.to_owned()),
                video: true,
            }],
        },
        FrameServer::PartecipanteChiamataGruppoEntrato {
            v,
            group_id: GROUP_ID.to_owned(),
            tacitus_id: fx.bob_id.clone(),
            device_id: Some(DEV1_ID.to_owned()),
            video: true,
        },
        FrameServer::PartecipanteChiamataGruppoUscito {
            v,
            group_id: GROUP_ID.to_owned(),
            tacitus_id: fx.bob_id.clone(),
            device_id: Some(DEV1_ID.to_owned()),
        },
        FrameServer::SegnaleChiamataGruppoRicevuto {
            v,
            group_id: GROUP_ID.to_owned(),
            from_id: fx.bob_id.clone(),
            from_device_id: Some(DEV1_ID.to_owned()),
            signal_kind: "offer",
            body: Arc::from("encrypted-group-signal"),
        },
        FrameServer::RuoliGruppoAggiornati {
            v,
            request_id: Some("req-group-role".to_owned()),
            group_id: GROUP_ID.to_owned(),
            changes: vec![tacitus_backend::infrastructure::wire::CambioRuoloWire {
                owner_id: fx.alice_id.clone(),
                owner_identity_nickname: "alice_main".to_owned(),
                owner_public_key: fx.alice_pk.clone(),
                target_id: fx.bob_id.clone(),
                target_identity_nickname: "bob".to_owned(),
                target_public_key: fx.bob_pk.clone(),
                action: "promote".to_owned(),
                member_epoch: 1,
                revision: 1,
                signature: fx.role_signature.clone(),
            }],
        },
        FrameServer::Errore {
            v,
            request_id: Some("req-error".to_owned()),
            code: CodiceErrore::InvalidRequest.as_str(),
        },
    ]
}

fn indice_variante_frame_server(frame: &FrameServer) -> usize {
    match frame {
        FrameServer::SfidaAutenticazione { .. } => 0,
        FrameServer::AutenticazioneCompletata { .. } => 1,
        FrameServer::CodaOfflineDrenata { .. } => 2,
        FrameServer::IntentoConfermato { .. } => 3,
        FrameServer::RichiestaContattoInviata { .. } => 4,
        FrameServer::RichiestaContattoRicevuta { .. } => 5,
        FrameServer::RichiestaContattoRimossa { .. } => 6,
        FrameServer::ContattoAssociato { .. } => 7,
        FrameServer::RiconnessioneSincronizzata { .. } => 8,
        FrameServer::RelazioneCambiata { .. } => 9,
        FrameServer::ContattoRimosso { .. } => 10,
        FrameServer::BloccoConfermato { .. } => 11,
        FrameServer::SbloccoConfermato { .. } => 12,
        FrameServer::PresenzaCambiata { .. } => 13,
        FrameServer::HandshakeInviato { .. } => 14,
        FrameServer::HandshakeRicevuto { .. } => 15,
        FrameServer::MessaggioInviato { .. } => 16,
        FrameServer::MessaggioRicevuto { .. } => 17,
        FrameServer::StatoGruppo { .. } => 18,
        FrameServer::RevocheGruppoSincronizzate { .. } => 19,
        FrameServer::MembroGruppoOnline { .. } => 20,
        FrameServer::MembroGruppoOffline { .. } => 21,
        FrameServer::MembroGruppoUscito { .. } => 22,
        FrameServer::MembroGruppoRimosso { .. } => 23,
        FrameServer::GruppoSciolto { .. } => 24,
        FrameServer::InvitoGruppoRicevuto { .. } => 25,
        FrameServer::InvitoGruppoInviato { .. } => 26,
        FrameServer::InvitoGruppoAnnullato { .. } => 27,
        FrameServer::InvitoGruppoAccettato { .. } => 28,
        FrameServer::InvitoGruppoRifiutato { .. } => 29,
        FrameServer::PayloadPairwiseGruppoInviato { .. } => 30,
        FrameServer::PayloadPairwiseGruppoRicevuto { .. } => 31,
        FrameServer::MessaggioGruppoInviato { .. } => 32,
        FrameServer::MessaggioGruppoRicevuto { .. } => 33,
        FrameServer::GruppoAbbandonato { .. } => 34,
        FrameServer::GruppoEliminato { .. } => 35,
        FrameServer::PushIscritto { .. } => 36,
        FrameServer::PushDisiscritto { .. } => 37,
        FrameServer::PasskeyRegistrata { .. } => 38,
        FrameServer::DispositivoAutorizzato { .. } => 39,
        FrameServer::DispositivoRevocato { .. } => 40,
        FrameServer::StatoDispositivi { .. } => 41,
        FrameServer::PresenzaDispositivoCambiata { .. } => 42,
        FrameServer::SyncDispositivoInviato { .. } => 43,
        FrameServer::SyncDispositivoRicevuto { .. } => 44,
        FrameServer::PrekeyPairingPubblicato { .. } => 45,
        FrameServer::PrekeyPairingRecuperato { .. } => 46,
        FrameServer::NicknameIdentitaAggiornato { .. } => 47,
        FrameServer::NicknameContattoAggiornato { .. } => 48,
        FrameServer::NicknameMembroGruppoAggiornato { .. } => 49,
        FrameServer::ChiamataInviata { .. } => 50,
        FrameServer::ChiamataInvitata { .. } => 51,
        FrameServer::ChiamataAccettata { .. } => 52,
        FrameServer::IceChiamataRicevuto { .. } => 53,
        FrameServer::ChiamataTerminata { .. } => 54,
        FrameServer::StatoMediaChiamataRicevuto { .. } => 55,
        FrameServer::StatoChiamataGruppo { .. } => 56,
        FrameServer::PartecipanteChiamataGruppoEntrato { .. } => 57,
        FrameServer::PartecipanteChiamataGruppoUscito { .. } => 58,
        FrameServer::SegnaleChiamataGruppoRicevuto { .. } => 59,
        FrameServer::RuoliGruppoAggiornati { .. } => 60,
        FrameServer::Errore { .. } => 61,
    }
}

fn codice_errore_esaustivo(codice: CodiceErrore) -> &'static str {
    match codice {
        CodiceErrore::ServerBusy => "server_busy",
        CodiceErrore::ServerUnavailable => "server_unavailable",
        CodiceErrore::AuthenticationFailed => "authentication_failed",
        CodiceErrore::IdentityCollision => "identity_collision",
        CodiceErrore::ContactUnavailable => "contact_unavailable",
        CodiceErrore::InvalidRequest => "invalid_request",
        CodiceErrore::TooManyContacts => "too_many_contacts",
        CodiceErrore::GroupMemberRevoked => "group_member_revoked",
        CodiceErrore::GroupDissolved => "group_dissolved",
        CodiceErrore::GroupUnavailable => "group_unavailable",
        CodiceErrore::TooManyGroups => "too_many_groups",
        CodiceErrore::PayloadTooLarge => "payload_too_large",
        CodiceErrore::OfflineQueueFull => "offline_queue_full",
        CodiceErrore::RateLimited => "rate_limited",
        CodiceErrore::DeviceRevoked => "device_revoked",
    }
}

#[test]
fn limiti_condivisi_del_contratto_golden_coincidono_con_le_costanti_rust() {
    // Given
    let contratto = carica_contratto_golden();

    // When
    let limits = &contratto.limits;

    // Then
    assert_eq!(contratto.version, VERSIONE_PROTOCOLLO);
    assert_eq!(limits.max_message_length, MAX_TEXT_CHARACTERS);
    assert_eq!(limits.max_reconnect_receipts, MASSIMO_INTENTI_RICONNESSIONE);
    assert_eq!(
        limits.max_reconnect_receipts_per_frame,
        MAX_RECONNECT_RECEIPTS_PER_FRAME
    );
    assert_eq!(limits.max_blocks_per_identity, MASSIMO_BLOCCHI_PER_IDENTITA);
    assert_eq!(limits.group_name_min, MIN_GROUP_NAME_CHARS);
    assert_eq!(limits.group_name_max, MAX_GROUP_NAME_CHARS);
    assert_eq!(limits.max_active_groups, MASSIMO_GRUPPI_PER_IDENTITA);
    assert_eq!(limits.max_group_members, MASSIMO_MEMBRI_PER_GRUPPO);
    assert_eq!(limits.max_group_pending_invites, MASSIMO_INVITI_PER_GRUPPO);
    assert_eq!(limits.max_group_role_changes, MASSIMI_CAMBI_RUOLO);
    assert_eq!(
        limits.max_group_role_changes_per_frame,
        MAX_GROUP_ROLE_CHANGES_PER_FRAME
    );
    assert_eq!(limits.max_group_revocations, MASSIME_REVOCHE_PER_GRUPPO);
    assert_eq!(
        limits.max_group_revocations_per_frame,
        MAX_GROUP_REVOCATIONS_PER_FRAME
    );
    assert_eq!(
        limits.ws_close_device_revoked_code,
        WS_CLOSE_DEVICE_REVOKED_CODE
    );
    assert_eq!(
        limits.ws_close_device_revoked_reason,
        WS_CLOSE_DEVICE_REVOKED_REASON
    );
    assert_eq!(
        limits.ws_close_session_replaced_reason,
        WS_CLOSE_SESSION_REPLACED_REASON
    );
    assert_eq!(limits.max_voice_blob_bytes, MAX_VOICE_BLOB_BYTES);
    assert_eq!(limits.voice_blob_ttl_secs, VOICE_BLOB_TTL_SECS);
    assert_eq!(
        limits.max_group_call_participants,
        MAX_GROUP_CALL_PARTICIPANTS
    );
    assert_eq!(
        limits.max_pinned_messages_per_chat,
        MAX_PINNED_MESSAGES_PER_CHAT
    );
    assert_eq!(limits.max_relay_body_bytes, MAX_RELAY_BODY_BYTES);
    assert_eq!(limits.max_offline_payload_bytes, MAX_OFFLINE_PAYLOAD_BYTES);
    assert_eq!(limits.max_ws_frame_bytes, MASSIMA_DIMENSIONE_FRAME);
    assert_eq!(limits.hybrid_public_key_bytes, HYBRID_PUBLIC_KEY_LEN);
    assert_eq!(limits.hybrid_signature_bytes, HYBRID_SIGNATURE_LEN);
    assert_eq!(limits.max_pairing_prekey_bytes, MAX_PAIRING_PREKEY_BYTES);
    assert_eq!(limits.pairing_prekey_ttl_secs, PAIRING_PREKEY_TTL_SECS);
}

#[test]
fn codici_errore_del_contratto_golden_coprono_esaustivamente_codice_errore() {
    // Given
    let contratto = carica_contratto_golden();
    let attesi: BTreeSet<&str> = CodiceErrore::TUTTI.iter().map(|(_, code)| *code).collect();

    // When
    let nel_contratto: BTreeSet<&str> = contratto.error_codes.iter().map(String::as_str).collect();

    // Then
    assert_eq!(contratto.error_codes.len(), CodiceErrore::TUTTI.len());
    for (variante, wire_code) in CodiceErrore::TUTTI {
        assert_eq!(codice_errore_esaustivo(variante), wire_code);
        assert_eq!(variante.as_str(), wire_code);
    }
    assert_eq!(nel_contratto, attesi);
}

#[test]
fn tutti_i_frame_client_del_contratto_golden_parsano_senza_errori_con_copertura_esaustiva() {
    // Given
    let contratto = carica_contratto_golden();
    let attesi: BTreeSet<&str> = TIPI_FRAME_CLIENT_WIRE.iter().copied().collect();
    let mut coperti = BTreeSet::new();

    // When / Then
    for entry in &contratto.client_frames {
        assert!(!entry.name.trim().is_empty(), "nome frame client vuoto");
        assert_eq!(
            entry.json.get("v").and_then(Value::as_u64),
            Some(u64::from(VERSIONE_PROTOCOLLO)),
            "versione non valida per {}",
            entry.name
        );
        assert_eq!(
            entry.json.get("type").and_then(Value::as_str),
            Some(entry.expected_type.as_str()),
            "campo type incoerente per {}",
            entry.name
        );
        assert!(
            coperti.insert(entry.expected_type.as_str()),
            "tipo client duplicato nel contratto golden: {}",
            entry.expected_type
        );

        let testo = serde_json::to_string(&entry.json).expect("serializzazione frame client");
        let parsed = parse_frame_client(&testo).unwrap_or_else(|err| {
            panic!(
                "parse_frame_client fallito per '{}' ({}): {err:?}",
                entry.name, entry.expected_type
            )
        });

        match entry.expected_type.as_str() {
            "contact.reconnect.sync" => match parsed {
                FrameClient::SincronizzaRiconnessioni {
                    contatti, scartate, ..
                } => {
                    assert_eq!(contatti.len(), 1);
                    assert_eq!(scartate, 0);
                }
                other => panic!("atteso SincronizzaRiconnessioni, ottenuto {other:?}"),
            },
            "device.authorize" => match parsed {
                FrameClient::AutorizzaDispositivo { certificato, .. } => {
                    assert!(matches!(
                        certificato.autorizzazione,
                        FirmaAutorizzazione::Diretta { .. }
                    ));
                }
                other => panic!("atteso AutorizzaDispositivo, ottenuto {other:?}"),
            },
            "device.revoke" => match parsed {
                FrameClient::RevocaDispositivo { revoca, .. } => {
                    assert!(matches!(
                        revoca.autorizzazione,
                        FirmaAutorizzazione::WebAuthn { .. }
                    ));
                }
                other => panic!("atteso RevocaDispositivo, ottenuto {other:?}"),
            },
            _ => {}
        }
    }

    assert_eq!(coperti.len(), TIPI_FRAME_CLIENT_WIRE.len());
    assert_eq!(coperti, attesi);
}

#[test]
fn tutti_i_frame_server_serializzano_in_accordo_strutturale_esatto_con_il_contratto_golden() {
    // Given
    let fx = GoldenFixtures::deterministic();
    let contratto = carica_contratto_golden();
    let attesi: BTreeSet<&str> = TIPI_FRAME_SERVER_WIRE.iter().copied().collect();
    let mut golden_per_tipo: BTreeMap<&str, &GoldenFrameEntry> = BTreeMap::new();

    for entry in &contratto.server_frames {
        assert!(!entry.name.trim().is_empty(), "nome frame server vuoto");
        assert_eq!(
            entry.json.get("v").and_then(Value::as_u64),
            Some(u64::from(VERSIONE_PROTOCOLLO)),
            "versione non valida per {}",
            entry.name
        );
        assert_eq!(
            entry.json.get("type").and_then(Value::as_str),
            Some(entry.expected_type.as_str()),
            "campo type incoerente per {}",
            entry.name
        );
        assert!(
            golden_per_tipo
                .insert(entry.expected_type.as_str(), entry)
                .is_none(),
            "tipo server duplicato nel contratto golden: {}",
            entry.expected_type
        );
    }

    assert_eq!(golden_per_tipo.len(), TIPI_FRAME_SERVER_WIRE.len());
    assert_eq!(
        golden_per_tipo.keys().copied().collect::<BTreeSet<_>>(),
        attesi
    );

    // When / Then
    let campioni = campioni_frame_server(&fx);
    let mut tipi_campioni = BTreeSet::new();
    let mut indici_coperti = BTreeSet::new();
    for frame in campioni {
        let tipo = frame.wire_type();
        let indice = indice_variante_frame_server(&frame);
        assert_eq!(
            TIPI_FRAME_SERVER_WIRE[indice], tipo,
            "indice variante disallineato da TIPI_FRAME_SERVER_WIRE per '{tipo}'"
        );
        assert!(
            indici_coperti.insert(indice),
            "variante FrameServer duplicata per indice {indice} ({tipo})"
        );
        assert!(
            tipi_campioni.insert(tipo),
            "campione Rust FrameServer duplicato per {tipo}"
        );
        let golden = golden_per_tipo
            .get(tipo)
            .unwrap_or_else(|| panic!("manca entry golden per FrameServer '{tipo}'"));
        let serializzato = serde_json::to_value(&frame).expect("serializzazione FrameServer");
        assert_eq!(
            serializzato, golden.json,
            "divergenza serializzazione per FrameServer '{tipo}' ({})",
            golden.name
        );
    }

    assert_eq!(indici_coperti.len(), TIPI_FRAME_SERVER_WIRE.len());
    assert_eq!(tipi_campioni, attesi);

    // Also verify helper FrameServer::da_evento_con_contesto_auth matches golden auth.ready
    let evento = EventoSessione::AutenticazioneCompletata {
        nickname: "alice".to_owned(),
        identity_nickname: Some("alice_main".to_owned()),
        nickname_updated_at: Some(1_740_000_000_000),
        tacitus_id: fx.alice_id.parse::<TacitusId>().expect("alice id"),
        device_id: DeviceId::parse(DEV1_ID).expect("device id"),
        key_bundle: Some("eyJlbmNyeXB0ZWQiOiJ0ZXN0In0".to_owned()),
        blocked_ids: vec![fx.carol_id.parse::<TacitusId>().expect("carol id")],
    };
    let da_evento = FrameServer::da_evento_con_contesto_auth(
        evento,
        Some(VAPID_PK),
        Some("mt-sample-token".to_owned()),
        Some(vec![IceServerConfigWire {
            urls: vec!["stun:stun.tacitus.example:3478".to_owned()],
            username: None,
            credential: None,
        }]),
    );
    assert_eq!(
        serde_json::to_value(&da_evento).expect("serializzazione da_evento_con_contesto_auth"),
        golden_per_tipo["auth.ready"].json
    );
}
