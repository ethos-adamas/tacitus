use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    path::PathBuf,
    sync::Arc,
};

use serde::Deserialize;
use serde_json::Value;
use tacitus_backend::{
    application::relay::EventoSessione,
    domain::{
        MAX_GROUP_CALL_PARTICIPANTS, MAX_PINNED_MESSAGES_PER_CHAT, MAX_VOICE_BLOB_BYTES,
        VOICE_BLOB_TTL_SECS,
        dispositivi::{DeviceId, FirmaAutorizzazione},
        gruppi::{
            MASSIME_REVOCHE_PER_GRUPPO, MASSIMO_GRUPPI_PER_IDENTITA, MASSIMO_INVITI_PER_GRUPPO,
            MASSIMO_MEMBRI_PER_GRUPPO,
        },
        identita::TacitusId,
        relazioni::{MASSIMO_BLOCCHI_PER_IDENTITA, MASSIMO_INTENTI_RICONNESSIONE},
    },
    infrastructure::{
        protocol_v3::{
            CodiceErrore, DispositivoWire, FrameClient, FrameServer, IceServerConfigWire,
            MembroGruppoWire, PartecipanteChiamataGruppoWire, PasskeyIdentitaWire,
            RevocaDispositivoWire, RevocaGruppoWire, TIPI_FRAME_CLIENT_WIRE,
            TIPI_FRAME_SERVER_WIRE, VERSIONE_PROTOCOLLO, parse_frame_client,
        },
        websocket::{
            WS_CLOSE_DEVICE_REVOKED_CODE, WS_CLOSE_DEVICE_REVOKED_REASON,
            WS_CLOSE_SESSION_REPLACED_REASON,
        },
    },
};
use tacitus_protocol::{MAX_GROUP_NAME_CHARS, MAX_TEXT_CHARACTERS, MIN_GROUP_NAME_CHARS};

const ALICE_ID: &str = "69Q4V-2QMSV-DN7SF-VHAT5-ZH2BET";
const ALICE_PK: &str =
    "BGsX0fLhLEJH-Lzm5WOkQPJ3A32BLeszoPShOUXYmMKWT-NC4v4af5uO5-tKfA-eFivOM1drMV7Oy7ZAaDe_UfU";
const BOB_ID: &str = "4TV2R-DSTKV-Y7W8J-CE1EQ-YP0E7C";
const CAROL_ID: &str = "39PQ4-V8TST-4VBPB-0S17P-TRB0A3";
const VAPID_PK: &str =
    "BOJTSjUy0I-7oC3eZZ7mK9ADH-LbeFWW71CTAkRrAwhS4PFXWkxjPMcZ3-5f2oYtdk78lsPzDuAFXELCPxhO2MY";
const DEV1_ID: &str = "01040-G2081-040G2-08104-0G2081";
const DEV1_PK: &str =
    "BFFZC3pRUUDS14TIVghmj9_vjIL9H1vlJCFVSg3D0DPt4MF9qJBKcn2K4b82v4p5Jg0BLwDU2AiI0dC7RP2hbaQ";
const DEV2_ID: &str = "02081-040G2-08104-0G208-1040G2";
const PASSKEY_PK: &str =
    "BI5TO2-gv3tGJbswZnwB-2B--fi4qA_vWzAGKHAxh7Kjc-sdveAzGDZtBp-DpvWQAFPHNjPLBBshxV4ahsH0ALQ";
const GROUP_ID: &str = "0G208-1040G-20810-40G20-81040G";
const CALL_ID: &str = "call-0001-uuid";
const SIG64: &str =
    "q6urq6urq6urq6urq6urq6urq6urq6urq6urq6urq6urq6urq6urq6urq6urq6urq6urq6urq6urq6urq6urqw";
const SIG64_2: &str =
    "zc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3NzQ";
const NONCE32: &str = "VVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVU";
const CRED_ID: &str = "mZmZmZmZmZmZmZmZmZmZmZmZmZmZmZmZmZmZmZmZmZk";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct WireV4GoldenContract {
    version: u8,
    limits: WireV4Limits,
    error_codes: Vec<String>,
    client_frames: Vec<GoldenFrameEntry>,
    server_frames: Vec<GoldenFrameEntry>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct WireV4Limits {
    max_message_length: usize,
    max_reconnect_receipts: usize,
    max_blocks_per_identity: usize,
    group_name_min: usize,
    group_name_max: usize,
    max_active_groups: usize,
    max_group_members: usize,
    max_group_pending_invites: usize,
    max_group_revocations: usize,
    ws_close_device_revoked_code: u16,
    ws_close_device_revoked_reason: String,
    ws_close_session_replaced_reason: String,
    max_voice_blob_bytes: usize,
    voice_blob_ttl_secs: i64,
    max_group_call_participants: usize,
    max_pinned_messages_per_chat: usize,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct GoldenFrameEntry {
    name: String,
    expected_type: String,
    json: Value,
}

fn percorso_contratto_golden() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../protocol/contracts/wire_v4_golden.json")
}

fn carica_contratto_golden() -> WireV4GoldenContract {
    let percorso = percorso_contratto_golden();
    let contenuto = fs::read_to_string(&percorso)
        .unwrap_or_else(|err| panic!("impossibile leggere {}: {err}", percorso.display()));
    serde_json::from_str(&contenuto)
        .unwrap_or_else(|err| panic!("JSON golden contract non valido: {err}"))
}

fn campioni_frame_server() -> Vec<FrameServer> {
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
            tacitus_id: ALICE_ID.to_owned(),
            device_id: Some(DEV1_ID.to_owned()),
            key_bundle: Some("eyJlbmNyeXB0ZWQiOiJ0ZXN0In0".to_owned()),
            vapid_public_key: Some(VAPID_PK.to_owned()),
            blocked_ids: vec![CAROL_ID.to_owned()],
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
            tacitus_id: BOB_ID.to_owned(),
        },
        FrameServer::RichiestaContattoInviata {
            v,
            request_id: Some("req-contact-request".to_owned()),
            tacitus_id: BOB_ID.to_owned(),
        },
        FrameServer::RichiestaContattoRicevuta {
            v,
            tacitus_id: BOB_ID.to_owned(),
            nickname: "bob".to_owned(),
            created_at: 1_740_000_000,
        },
        FrameServer::RichiestaContattoRimossa {
            v,
            request_id: Some("req-contact-request-cancel".to_owned()),
            tacitus_id: BOB_ID.to_owned(),
        },
        FrameServer::ContattoAssociato {
            v,
            tacitus_id: BOB_ID.to_owned(),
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
            tacitus_id: BOB_ID.to_owned(),
            active: true,
        },
        FrameServer::ContattoRimosso {
            v,
            request_id: "req-contact-remove".to_owned(),
            tacitus_id: BOB_ID.to_owned(),
        },
        FrameServer::BloccoConfermato {
            v,
            request_id: "req-contact-block".to_owned(),
            tacitus_id: CAROL_ID.to_owned(),
        },
        FrameServer::SbloccoConfermato {
            v,
            request_id: Some("req-contact-unblock".to_owned()),
            tacitus_id: CAROL_ID.to_owned(),
        },
        FrameServer::PresenzaCambiata {
            v,
            tacitus_id: BOB_ID.to_owned(),
            online: true,
            devices: vec![DEV1_ID.to_owned()],
        },
        FrameServer::HandshakeInviato {
            v,
            request_id: "req-handshake".to_owned(),
        },
        FrameServer::HandshakeRicevuto {
            v,
            from_id: BOB_ID.to_owned(),
            from_device_id: Some(DEV1_ID.to_owned()),
            body: Arc::from("handshake-ciphertext-v3"),
        },
        FrameServer::MessaggioInviato {
            v,
            request_id: "req-message".to_owned(),
            queued: Some(false),
        },
        FrameServer::MessaggioRicevuto {
            v,
            from_id: BOB_ID.to_owned(),
            from_device_id: Some(DEV1_ID.to_owned()),
            body: Arc::from("message-ciphertext-v3"),
        },
        FrameServer::StatoGruppo {
            v,
            request_id: "req-group-join".to_owned(),
            group_id: GROUP_ID.to_owned(),
            group_name: "Core Team".to_owned(),
            creator_id: ALICE_ID.to_owned(),
            members: vec![MembroGruppoWire {
                tacitus_id: ALICE_ID.to_owned(),
                nickname: "alice".to_owned(),
                member_epoch: 1,
                online: true,
                device_ids: vec![DEV1_ID.to_owned()],
            }],
            revocations: vec![RevocaGruppoWire {
                target_id: CAROL_ID.to_owned(),
                epoch: 2,
                revocation_signature: SIG64.to_owned(),
            }],
        },
        FrameServer::MembroGruppoOnline {
            v,
            group_id: GROUP_ID.to_owned(),
            tacitus_id: BOB_ID.to_owned(),
            nickname: "bob".to_owned(),
            member_epoch: 1,
            device_id: Some(DEV1_ID.to_owned()),
            device_ids: vec![DEV1_ID.to_owned()],
        },
        FrameServer::MembroGruppoOffline {
            v,
            group_id: GROUP_ID.to_owned(),
            tacitus_id: BOB_ID.to_owned(),
            device_id: Some(DEV1_ID.to_owned()),
            online: Some(false),
            device_ids: Vec::new(),
        },
        FrameServer::MembroGruppoUscito {
            v,
            group_id: GROUP_ID.to_owned(),
            tacitus_id: BOB_ID.to_owned(),
        },
        FrameServer::MembroGruppoRimosso {
            v,
            request_id: Some("req-group-remove".to_owned()),
            group_id: GROUP_ID.to_owned(),
            target_id: CAROL_ID.to_owned(),
            epoch: 2,
            revocation_signature: SIG64.to_owned(),
        },
        FrameServer::GruppoSciolto {
            v,
            group_id: GROUP_ID.to_owned(),
            dissolution_signature: SIG64_2.to_owned(),
        },
        FrameServer::InvitoGruppoRicevuto {
            v,
            group_id: GROUP_ID.to_owned(),
            group_name: "Core Team".to_owned(),
            creator_id: ALICE_ID.to_owned(),
            creator_nickname: "alice".to_owned(),
            creator_identity_nickname: Some("alice_main".to_owned()),
            creator_public_key: ALICE_PK.to_owned(),
            member_epoch: 1,
            member_signature: SIG64.to_owned(),
        },
        FrameServer::InvitoGruppoInviato {
            v,
            request_id: "req-group-invite".to_owned(),
            group_id: GROUP_ID.to_owned(),
            target_id: BOB_ID.to_owned(),
        },
        FrameServer::InvitoGruppoAnnullato {
            v,
            request_id: Some("req-group-invite-cancel".to_owned()),
            group_id: GROUP_ID.to_owned(),
            target_id: BOB_ID.to_owned(),
        },
        FrameServer::InvitoGruppoAccettato {
            v,
            group_id: GROUP_ID.to_owned(),
            target_id: BOB_ID.to_owned(),
            member_epoch: 1,
        },
        FrameServer::InvitoGruppoRifiutato {
            v,
            request_id: Some("req-group-invite-decline".to_owned()),
            group_id: GROUP_ID.to_owned(),
            target_id: BOB_ID.to_owned(),
        },
        FrameServer::PayloadPairwiseGruppoInviato {
            v,
            request_id: "req-group-pairwise".to_owned(),
            group_id: GROUP_ID.to_owned(),
            to_id: BOB_ID.to_owned(),
            kind: "sender_key",
        },
        FrameServer::PayloadPairwiseGruppoRicevuto {
            v,
            group_id: GROUP_ID.to_owned(),
            from_id: BOB_ID.to_owned(),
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
            from_id: BOB_ID.to_owned(),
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
                device_public_key: DEV1_PK.to_owned(),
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
                signature: SIG64.to_owned(),
            },
        },
        FrameServer::StatoDispositivi {
            v,
            request_id: "req-device-list".to_owned(),
            devices: vec![DispositivoWire {
                device_id: DEV1_ID.to_owned(),
                label: "Laptop".to_owned(),
                device_public_key: DEV1_PK.to_owned(),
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
                signature: SIG64.to_owned(),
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
        FrameServer::NicknameIdentitaAggiornato {
            v,
            request_id: Some("req-nickname-update".to_owned()),
            nickname: "alice_new".to_owned(),
            updated_at: 1_740_000_000_000,
        },
        FrameServer::NicknameContattoAggiornato {
            v,
            tacitus_id: BOB_ID.to_owned(),
            nickname: "bob_new".to_owned(),
            updated_at: 1_740_000_000_000,
        },
        FrameServer::NicknameMembroGruppoAggiornato {
            v,
            group_id: GROUP_ID.to_owned(),
            tacitus_id: BOB_ID.to_owned(),
            nickname: "bob_new".to_owned(),
            updated_at: 1_740_000_000_000,
        },
        FrameServer::ChiamataInviata {
            v,
            request_id: "req-call-invite".to_owned(),
            to_id: BOB_ID.to_owned(),
            call_id: CALL_ID.to_owned(),
        },
        FrameServer::ChiamataInvitata {
            v,
            from_id: BOB_ID.to_owned(),
            from_device_id: Some(DEV1_ID.to_owned()),
            call_id: CALL_ID.to_owned(),
            video: true,
            body: Arc::from("encrypted-sdp-offer"),
        },
        FrameServer::ChiamataAccettata {
            v,
            from_id: BOB_ID.to_owned(),
            from_device_id: Some(DEV1_ID.to_owned()),
            call_id: CALL_ID.to_owned(),
            video: true,
            body: Arc::from("encrypted-sdp-answer"),
        },
        FrameServer::IceChiamataRicevuto {
            v,
            from_id: BOB_ID.to_owned(),
            from_device_id: Some(DEV1_ID.to_owned()),
            call_id: CALL_ID.to_owned(),
            body: Arc::from("encrypted-ice-candidate"),
        },
        FrameServer::ChiamataTerminata {
            v,
            from_id: BOB_ID.to_owned(),
            from_device_id: Some(DEV1_ID.to_owned()),
            call_id: CALL_ID.to_owned(),
            reason: "hangup",
        },
        FrameServer::StatoMediaChiamataRicevuto {
            v,
            from_id: BOB_ID.to_owned(),
            from_device_id: Some(DEV1_ID.to_owned()),
            call_id: CALL_ID.to_owned(),
            body: Arc::from("encrypted-media-state"),
        },
        FrameServer::StatoChiamataGruppo {
            v,
            request_id: Some("req-group-call-join".to_owned()),
            group_id: GROUP_ID.to_owned(),
            participants: vec![PartecipanteChiamataGruppoWire {
                tacitus_id: BOB_ID.to_owned(),
                device_id: Some(DEV1_ID.to_owned()),
                video: true,
            }],
        },
        FrameServer::PartecipanteChiamataGruppoEntrato {
            v,
            group_id: GROUP_ID.to_owned(),
            tacitus_id: BOB_ID.to_owned(),
            device_id: Some(DEV1_ID.to_owned()),
            video: true,
        },
        FrameServer::PartecipanteChiamataGruppoUscito {
            v,
            group_id: GROUP_ID.to_owned(),
            tacitus_id: BOB_ID.to_owned(),
            device_id: Some(DEV1_ID.to_owned()),
        },
        FrameServer::SegnaleChiamataGruppoRicevuto {
            v,
            group_id: GROUP_ID.to_owned(),
            from_id: BOB_ID.to_owned(),
            from_device_id: Some(DEV1_ID.to_owned()),
            signal_kind: "offer",
            body: Arc::from("encrypted-group-signal"),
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
        FrameServer::MembroGruppoOnline { .. } => 19,
        FrameServer::MembroGruppoOffline { .. } => 20,
        FrameServer::MembroGruppoUscito { .. } => 21,
        FrameServer::MembroGruppoRimosso { .. } => 22,
        FrameServer::GruppoSciolto { .. } => 23,
        FrameServer::InvitoGruppoRicevuto { .. } => 24,
        FrameServer::InvitoGruppoInviato { .. } => 25,
        FrameServer::InvitoGruppoAnnullato { .. } => 26,
        FrameServer::InvitoGruppoAccettato { .. } => 27,
        FrameServer::InvitoGruppoRifiutato { .. } => 28,
        FrameServer::PayloadPairwiseGruppoInviato { .. } => 29,
        FrameServer::PayloadPairwiseGruppoRicevuto { .. } => 30,
        FrameServer::MessaggioGruppoInviato { .. } => 31,
        FrameServer::MessaggioGruppoRicevuto { .. } => 32,
        FrameServer::GruppoAbbandonato { .. } => 33,
        FrameServer::GruppoEliminato { .. } => 34,
        FrameServer::PushIscritto { .. } => 35,
        FrameServer::PushDisiscritto { .. } => 36,
        FrameServer::PasskeyRegistrata { .. } => 37,
        FrameServer::DispositivoAutorizzato { .. } => 38,
        FrameServer::DispositivoRevocato { .. } => 39,
        FrameServer::StatoDispositivi { .. } => 40,
        FrameServer::PresenzaDispositivoCambiata { .. } => 41,
        FrameServer::SyncDispositivoInviato { .. } => 42,
        FrameServer::SyncDispositivoRicevuto { .. } => 43,
        FrameServer::NicknameIdentitaAggiornato { .. } => 44,
        FrameServer::NicknameContattoAggiornato { .. } => 45,
        FrameServer::NicknameMembroGruppoAggiornato { .. } => 46,
        FrameServer::ChiamataInviata { .. } => 47,
        FrameServer::ChiamataInvitata { .. } => 48,
        FrameServer::ChiamataAccettata { .. } => 49,
        FrameServer::IceChiamataRicevuto { .. } => 50,
        FrameServer::ChiamataTerminata { .. } => 51,
        FrameServer::StatoMediaChiamataRicevuto { .. } => 52,
        FrameServer::StatoChiamataGruppo { .. } => 53,
        FrameServer::PartecipanteChiamataGruppoEntrato { .. } => 54,
        FrameServer::PartecipanteChiamataGruppoUscito { .. } => 55,
        FrameServer::SegnaleChiamataGruppoRicevuto { .. } => 56,
        FrameServer::Errore { .. } => 57,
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
    assert_eq!(limits.max_blocks_per_identity, MASSIMO_BLOCCHI_PER_IDENTITA);
    assert_eq!(limits.group_name_min, MIN_GROUP_NAME_CHARS);
    assert_eq!(limits.group_name_max, MAX_GROUP_NAME_CHARS);
    assert_eq!(limits.max_active_groups, MASSIMO_GRUPPI_PER_IDENTITA);
    assert_eq!(limits.max_group_members, MASSIMO_MEMBRI_PER_GRUPPO);
    assert_eq!(limits.max_group_pending_invites, MASSIMO_INVITI_PER_GRUPPO);
    assert_eq!(limits.max_group_revocations, MASSIME_REVOCHE_PER_GRUPPO);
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
    let campioni = campioni_frame_server();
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
        tacitus_id: ALICE_ID.parse::<TacitusId>().expect("alice id"),
        device_id: DeviceId::parse(DEV1_ID).expect("device id"),
        key_bundle: Some("eyJlbmNyeXB0ZWQiOiJ0ZXN0In0".to_owned()),
        blocked_ids: vec![CAROL_ID.parse::<TacitusId>().expect("carol id")],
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
