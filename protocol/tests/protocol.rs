use aes_gcm_siv::{
    Aes256GcmSiv, KeyInit, Nonce,
    aead::{Aead, Payload},
};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use hmac::{Hmac, Mac};
use p256::{
    ecdsa::{Signature, SigningKey, signature::Signer},
    elliptic_curve::Generate,
};
use sha2::Sha256;
use tacitus_protocol::{
    GroupReceiverKey, GroupSenderKey, IdentityDocument, MAX_SAFE_INTEGER, PeerSession,
    authentication_payload, format_group_id, format_tacitus_id, generate_group_id,
    group_dissolve_payload, group_member_payload, group_revoke_payload, nickname_update_payload,
    normalize_group_name, normalize_nickname, parse_group_id, parse_tacitus_id,
    reconnect_receipt_payload, verify_authentication, verify_group_dissolve, verify_group_member,
    verify_group_revoke, verify_nickname_update, verify_reconnect_receipt,
};

fn identity(nickname: &str) -> (SigningKey, IdentityDocument) {
    let key = SigningKey::generate();
    let public_key = key.verifying_key().to_sec1_point(false).as_bytes().to_vec();
    (key, IdentityDocument::new(nickname, public_key).unwrap())
}

fn sign(session: &mut PeerSession, key: &SigningKey) {
    let signature: Signature = key.sign(&session.signature_payload().unwrap());
    session
        .complete_signature(signature.to_bytes().as_slice())
        .unwrap();
}

fn connected() -> (PeerSession, PeerSession) {
    let (alice_key, alice) = identity("alice");
    let (bob_key, bob) = identity("bob");
    let mut alice_session = PeerSession::initiator(alice, bob.id()).unwrap();
    let offer = alice_session.take_outbound().unwrap();
    let mut bob_session = PeerSession::responder(bob, alice_session.own_id(), &offer).unwrap();
    sign(&mut bob_session, &bob_key);
    alice_session
        .receive_handshake(&bob_session.take_outbound().unwrap())
        .unwrap();
    sign(&mut alice_session, &alice_key);
    bob_session
        .receive_handshake(&alice_session.take_outbound().unwrap())
        .unwrap();
    assert!(alice_session.is_ready() && bob_session.is_ready());
    (alice_session, bob_session)
}

#[test]
fn tacitus_id_is_a_stable_128_bit_crockford_code() {
    let key = SigningKey::from_slice(&[1_u8; 32]).unwrap();
    let public_key = key.verifying_key().to_sec1_point(false).as_bytes().to_vec();
    let identity = IdentityDocument::new(" Alice ", public_key).unwrap();
    assert_eq!(identity.nickname(), "alice");
    assert_eq!(identity.id().len(), 16);
    assert_eq!(
        format_tacitus_id(identity.id()),
        "2G2DX-6P175-0PJ6E-Q37T0-Q94YJC"
    );
    assert_eq!(
        parse_tacitus_id("2g2dx6p1750pj6eq37t0q94yjc").unwrap(),
        *identity.id()
    );
}

#[test]
fn websocket_authentication_is_bound_to_identity_and_challenge() {
    let (key, identity) = identity("alice");
    let nonce = [7_u8; 32];
    let signature: Signature = key.sign(&authentication_payload(&identity, &nonce).unwrap());
    assert!(verify_authentication(&identity, &nonce, signature.to_bytes().as_slice()).is_ok());
    assert!(
        verify_authentication(&identity, &[8_u8; 32], signature.to_bytes().as_slice()).is_err()
    );
}

#[test]
fn authenticated_handshake_and_double_ratchet_round_trip() {
    let (mut alice, mut bob) = connected();
    let first = alice.encrypt("ciao Bob", 1_777_000_000_000).unwrap();
    assert_eq!(bob.decrypt(&first).unwrap().text, "ciao Bob");
    let reply = bob.encrypt("ciao Alice", 1_777_000_000_001).unwrap();
    assert_eq!(alice.decrypt(&reply).unwrap().text, "ciao Alice");
    let next = alice
        .encrypt("secondo messaggio", 1_777_000_000_002)
        .unwrap();
    assert_eq!(bob.decrypt(&next).unwrap().text, "secondo messaggio");
}

#[test]
fn tampering_replay_and_wrong_identity_are_rejected() {
    let (mut alice, mut bob) = connected();
    let envelope = alice.encrypt("autenticato", 1).unwrap();
    assert!(bob.decrypt(&format!("{envelope}x")).is_err());
    assert_eq!(bob.decrypt(&envelope).unwrap().text, "autenticato");
    assert!(bob.decrypt(&envelope).is_err());

    let (alice_key, alice_id) = identity("alice");
    let (_, mallory) = identity("mallory");
    let (_, bob_id) = identity("bob");
    let mut initiator = PeerSession::initiator(alice_id, bob_id.id()).unwrap();
    let offer = initiator.take_outbound().unwrap();
    let mut imposter = PeerSession::responder(mallory, initiator.own_id(), &offer).unwrap();
    let fake: Signature = alice_key.sign(&imposter.signature_payload().unwrap());
    imposter
        .complete_signature(fake.to_bytes().as_slice())
        .unwrap();
    assert!(
        initiator
            .receive_handshake(&imposter.take_outbound().unwrap())
            .is_err()
    );
}

#[test]
fn plaintext_is_hidden_in_fixed_padding_buckets() {
    let (mut alice, _) = connected();
    let short = alice.encrypt("x", 1).unwrap();
    let medium = alice.encrypt(&"x".repeat(300), 2).unwrap();
    assert_eq!(PeerSession::encrypted_body_len(&short).unwrap(), 256 + 16);
    assert_eq!(PeerSession::encrypted_body_len(&medium).unwrap(), 512 + 16);
    assert!(alice.encrypt(&"😀".repeat(4_001), 3).is_err());
}

#[test]
fn contenuto_album_cifrato_distinto_dal_testo_e_limitato_a_un_chunk() {
    // Given
    let (mut alice, mut bob) = connected();
    let content = format!(
        "{{\"kind\":\"album.chunk\",\"data\":\"{}\"}}",
        "a".repeat(24_000)
    );
    // When
    let encrypted = alice.encrypt_content(&content, 9).unwrap();
    let decrypted = bob.decrypt(&encrypted).unwrap();
    // Then
    assert_eq!(decrypted.content.as_deref(), Some(content.as_str()));
    assert_eq!(decrypted.text, "");
    assert_eq!(
        PeerSession::encrypted_body_len(&encrypted).unwrap(),
        32_768 + 16
    );
    assert!(bob.decrypt(&encrypted).is_err());
    assert!(alice.encrypt_content(&"x".repeat(32_001), 9).is_err());
    let text = alice.encrypt("testo dopo Album", 10).unwrap();
    assert_eq!(bob.decrypt(&text).unwrap().text, "testo dopo Album");
}

#[test]
fn webp_portabile_preserva_i_pixel_e_rifiuta_dimensioni_non_valide() {
    // Given
    let pixels = [255, 0, 0, 255, 0, 0, 255, 128];
    // When
    let encoded = tacitus_protocol::encode_webp(&pixels, 2, 1).unwrap();
    // Then
    assert_eq!(&encoded[8..12], b"WEBP");
    let mut decoder = image_webp::WebPDecoder::new(std::io::Cursor::new(&encoded)).unwrap();
    let mut decoded = vec![0; decoder.output_buffer_size().unwrap()];
    decoder.read_image(&mut decoded).unwrap();
    assert_eq!(decoded, pixels);
    assert!(tacitus_protocol::encode_webp(&pixels, 2049, 1).is_err());
    assert!(tacitus_protocol::encode_webp(&pixels, 2, 0).is_err());
    assert!(tacitus_protocol::encode_webp(&pixels, 1, 1).is_err());
}

#[test]
fn peer_session_exposes_verified_peer_public_key_when_ready() {
    let (alice_key, alice) = identity("alice");
    let (bob_key, bob) = identity("bob");
    let alice_pub = alice.public_key().to_vec();
    let bob_pub = bob.public_key().to_vec();

    let mut alice_session = PeerSession::initiator(alice, bob.id()).unwrap();
    assert!(!alice_session.is_ready());
    assert_eq!(alice_session.peer_public_key(), None);

    let offer = alice_session.take_outbound().unwrap();
    let mut bob_session = PeerSession::responder(bob, alice_session.own_id(), &offer).unwrap();
    assert_eq!(bob_session.peer_public_key(), None);

    sign(&mut bob_session, &bob_key);
    assert_eq!(bob_session.peer_public_key(), None);

    alice_session
        .receive_handshake(&bob_session.take_outbound().unwrap())
        .unwrap();
    assert!(!alice_session.is_ready());
    assert_eq!(alice_session.peer_public_key(), None);

    sign(&mut alice_session, &alice_key);
    assert!(alice_session.is_ready());
    assert_eq!(
        alice_session.peer_public_key().as_deref(),
        Some(bob_pub.as_slice())
    );

    bob_session
        .receive_handshake(&alice_session.take_outbound().unwrap())
        .unwrap();
    assert!(bob_session.is_ready());
    assert_eq!(
        bob_session.peer_public_key().as_deref(),
        Some(alice_pub.as_slice())
    );
}

#[test]
fn reconnect_receipt_verifies_valid_signature_and_rejects_wrong_beneficiary_or_signer() {
    let (_alice_key, alice) = identity("alice");
    let (bob_key, bob) = identity("bob");
    let (_carol_key, carol) = identity("carol");

    let payload = reconnect_receipt_payload(alice.id(), bob.id()).unwrap();
    assert_eq!(&payload[..21], b"tacitus/reconnect/v1\0");
    assert_eq!(&payload[21..37], alice.id());
    assert_eq!(&payload[37..53], bob.id());
    assert_eq!(payload.len(), 53);

    let signature: Signature = bob_key.sign(&payload);
    let sig_bytes = signature.to_bytes();

    assert!(verify_reconnect_receipt(alice.id(), &bob, sig_bytes.as_slice()).is_ok());
    assert!(verify_reconnect_receipt(carol.id(), &bob, sig_bytes.as_slice()).is_err());
    assert!(verify_reconnect_receipt(alice.id(), &carol, sig_bytes.as_slice()).is_err());

    let mut tampered = sig_bytes.to_vec();
    tampered[0] ^= 0xff;
    assert!(verify_reconnect_receipt(alice.id(), &bob, &tampered).is_err());

    assert!(reconnect_receipt_payload(&[1_u8; 15], bob.id()).is_err());
    assert!(reconnect_receipt_payload(alice.id(), alice.id()).is_err());
    assert!(verify_reconnect_receipt(bob.id(), &bob, sig_bytes.as_slice()).is_err());
}

#[test]
fn group_member_revoke_and_dissolve_certificates_verify_with_epoch_rules() {
    let formatted = generate_group_id().unwrap();
    let group_id = parse_group_id(&formatted).unwrap();
    assert_eq!(format_group_id(&group_id), formatted);
    assert!(parse_group_id("invalid").is_err());

    assert_eq!(
        normalize_group_name("  Team Alpha  ").unwrap(),
        "Team Alpha"
    );
    assert_eq!(
        normalize_group_name("Gruppo Caffè 🚀").unwrap(),
        "Gruppo Caffè 🚀"
    );
    assert!(normalize_group_name("ab").is_err());
    assert!(normalize_group_name(&"a".repeat(33)).is_err());
    assert!(normalize_group_name("bad\nname").is_err());
    assert!(normalize_group_name("bad\tname").is_err());

    let (alice_key, alice) = identity("alice");
    let (_bob_key, bob) = identity("bob");
    let (_carol_key, carol) = identity("carol");

    assert!(group_member_payload(&group_id, alice.id(), bob.id(), 0, "Team Alpha").is_err());
    assert!(group_revoke_payload(&group_id, alice.id(), bob.id(), 0).is_err());
    assert!(group_revoke_payload(&group_id, alice.id(), alice.id(), 1).is_err());

    let creator_self_payload =
        group_member_payload(&group_id, alice.id(), alice.id(), 1, "  Team Alpha  ").unwrap();
    assert_eq!(&creator_self_payload[..24], b"tacitus/group-member/v1\0");
    assert_eq!(&creator_self_payload[24..40], &group_id);
    assert_eq!(&creator_self_payload[40..56], alice.id());
    assert_eq!(&creator_self_payload[56..72], alice.id());
    assert_eq!(&creator_self_payload[72..80], &1_u64.to_be_bytes());
    assert_eq!(creator_self_payload[80], 10);
    assert_eq!(&creator_self_payload[81..], b"Team Alpha");

    let creator_self_sig: Signature = alice_key.sign(&creator_self_payload);
    assert!(
        verify_group_member(
            &group_id,
            &alice,
            alice.id(),
            1,
            "Team Alpha",
            creator_self_sig.to_bytes().as_slice(),
        )
        .is_ok()
    );

    let bob_member_payload =
        group_member_payload(&group_id, alice.id(), bob.id(), 1, "Team Alpha").unwrap();
    let bob_member_sig: Signature = alice_key.sign(&bob_member_payload);
    assert!(
        verify_group_member(
            &group_id,
            &alice,
            bob.id(),
            1,
            "Team Alpha",
            bob_member_sig.to_bytes().as_slice(),
        )
        .is_ok()
    );
    assert!(
        verify_group_member(
            &group_id,
            &alice,
            bob.id(),
            0,
            "Team Alpha",
            bob_member_sig.to_bytes().as_slice(),
        )
        .is_err()
    );
    assert!(
        verify_group_member(
            &group_id,
            &alice,
            bob.id(),
            2,
            "Team Alpha",
            bob_member_sig.to_bytes().as_slice(),
        )
        .is_err()
    );
    assert!(
        verify_group_member(
            &group_id,
            &alice,
            carol.id(),
            1,
            "Team Alpha",
            bob_member_sig.to_bytes().as_slice(),
        )
        .is_err()
    );
    assert!(
        verify_group_member(
            &group_id,
            &bob,
            bob.id(),
            1,
            "Team Alpha",
            bob_member_sig.to_bytes().as_slice(),
        )
        .is_err()
    );
    assert!(
        verify_group_member(
            &group_id,
            &alice,
            bob.id(),
            1,
            "Other Team",
            bob_member_sig.to_bytes().as_slice(),
        )
        .is_err()
    );

    let revoke_payload = group_revoke_payload(&group_id, alice.id(), bob.id(), 2).unwrap();
    assert_eq!(&revoke_payload[..24], b"tacitus/group-revoke/v1\0");
    assert_eq!(&revoke_payload[24..40], &group_id);
    assert_eq!(&revoke_payload[40..56], alice.id());
    assert_eq!(&revoke_payload[56..72], bob.id());
    assert_eq!(&revoke_payload[72..80], &2_u64.to_be_bytes());
    let revoke_sig: Signature = alice_key.sign(&revoke_payload);
    assert!(
        verify_group_revoke(
            &group_id,
            &alice,
            bob.id(),
            2,
            revoke_sig.to_bytes().as_slice()
        )
        .is_ok()
    );
    assert!(
        verify_group_revoke(
            &group_id,
            &alice,
            bob.id(),
            0,
            revoke_sig.to_bytes().as_slice()
        )
        .is_err()
    );
    assert!(
        verify_group_revoke(
            &group_id,
            &alice,
            bob.id(),
            3,
            revoke_sig.to_bytes().as_slice()
        )
        .is_err()
    );
    assert!(
        verify_group_revoke(
            &group_id,
            &bob,
            bob.id(),
            2,
            revoke_sig.to_bytes().as_slice()
        )
        .is_err()
    );

    let reinvite_payload =
        group_member_payload(&group_id, alice.id(), bob.id(), 3, "Team Alpha").unwrap();
    let reinvite_sig: Signature = alice_key.sign(&reinvite_payload);
    assert!(
        verify_group_member(
            &group_id,
            &alice,
            bob.id(),
            3,
            "Team Alpha",
            reinvite_sig.to_bytes().as_slice(),
        )
        .is_ok()
    );

    let dissolve_payload = group_dissolve_payload(&group_id, alice.id()).unwrap();
    assert_eq!(&dissolve_payload[..26], b"tacitus/group-dissolve/v1\0");
    assert_eq!(&dissolve_payload[26..42], &group_id);
    assert_eq!(&dissolve_payload[42..58], alice.id());
    let dissolve_sig: Signature = alice_key.sign(&dissolve_payload);
    assert!(verify_group_dissolve(&group_id, &alice, dissolve_sig.to_bytes().as_slice()).is_ok());
    assert!(verify_group_dissolve(&group_id, &bob, dissolve_sig.to_bytes().as_slice()).is_err());
    assert!(
        verify_group_dissolve(&[9_u8; 16], &alice, dissolve_sig.to_bytes().as_slice()).is_err()
    );
}

#[test]
fn group_sender_key_roundtrip_pads_to_buckets_and_advances_chain() {
    let group_id = parse_group_id(&generate_group_id().unwrap()).unwrap();
    let (_, alice) = identity("alice");
    let mut sender = GroupSenderKey::new(&group_id, alice.id()).unwrap();
    let dist = sender.distribution_json().unwrap();

    let mut bob_rx =
        GroupReceiverKey::from_distribution_json(&group_id, alice.id(), &dist).unwrap();
    let mut carol_rx =
        GroupReceiverKey::from_distribution_json(&group_id, alice.id(), &dist).unwrap();
    assert_eq!(bob_rx.key_id(), sender.key_id());
    assert_eq!(carol_rx.key_id(), sender.key_id());

    let short = sender.encrypt("ciao gruppo", 1_777_000_000_000).unwrap();
    let medium = sender.encrypt(&"x".repeat(300), 1_777_000_000_001).unwrap();
    assert_eq!(
        GroupSenderKey::encrypted_body_len(&short).unwrap(),
        256 + 16
    );
    assert_eq!(
        GroupSenderKey::encrypted_body_len(&medium).unwrap(),
        512 + 16
    );

    assert!(sender.encrypt("", 1).is_err());
    assert!(sender.encrypt(&"😀".repeat(4_001), 1).is_err());

    let bob_short = bob_rx.decrypt(&short).unwrap();
    assert_eq!(bob_short.text, "ciao gruppo");
    assert_eq!(bob_short.created_at, 1_777_000_000_000);
    assert_eq!(bob_short.content, None);
    let bob_medium = bob_rx.decrypt(&medium).unwrap();
    assert_eq!(bob_medium.text.len(), 300);

    assert_eq!(carol_rx.decrypt(&short).unwrap().text, "ciao gruppo");
    assert_eq!(carol_rx.decrypt(&medium).unwrap().text.len(), 300);

    // A receiver added later only receives the advanced chain and cannot decrypt past messages.
    let late_dist = sender.distribution_json().unwrap();
    let mut dave_rx =
        GroupReceiverKey::from_distribution_json(&group_id, alice.id(), &late_dist).unwrap();
    assert!(dave_rx.decrypt(&short).is_err());
    assert!(dave_rx.decrypt(&medium).is_err());

    let after_join = sender.encrypt("benvenuto Dave", 1_777_000_000_002).unwrap();
    assert_eq!(dave_rx.decrypt(&after_join).unwrap().text, "benvenuto Dave");
    assert_eq!(bob_rx.decrypt(&after_join).unwrap().text, "benvenuto Dave");
}

#[test]
fn group_receiver_key_rejects_forged_signature_replay_and_excessive_skip() {
    let group_id = parse_group_id(&generate_group_id().unwrap()).unwrap();
    let (_, alice) = identity("alice");
    let (_, bob) = identity("bob");
    let mut sender = GroupSenderKey::new(&group_id, alice.id()).unwrap();
    let dist_json = sender.distribution_json().unwrap();
    let mut bob_rx =
        GroupReceiverKey::from_distribution_json(&group_id, alice.id(), &dist_json).unwrap();

    // Wrong sender/group binding on distribution JSON is rejected.
    assert!(GroupReceiverKey::from_distribution_json(&group_id, bob.id(), &dist_json).is_err());
    assert!(GroupReceiverKey::from_distribution_json(&[3_u8; 16], alice.id(), &dist_json).is_err());

    let msg0 = sender.encrypt("messaggio zero", 10).unwrap();
    assert_eq!(bob_rx.decrypt(&msg0).unwrap().text, "messaggio zero");
    // Replay of iteration 0 must fail.
    assert!(bob_rx.decrypt(&msg0).is_err());

    // Forge a valid AES-GCM-SIV message using Alice's leaked chain_key & key_id from distribution,
    // but signed with an attacker's own P-256 SigningKey (since Alice's SigningKey never leaves GroupSenderKey).
    let dist_value: serde_json::Value = serde_json::from_str(&dist_json).unwrap();
    let chain_bytes: [u8; 32] = URL_SAFE_NO_PAD
        .decode(dist_value["chain_key"].as_str().unwrap())
        .unwrap()
        .try_into()
        .unwrap();
    type HmacSha256 = Hmac<Sha256>;
    let mut next_mac = <HmacSha256 as Mac>::new_from_slice(&chain_bytes).unwrap();
    next_mac.update(&[2]);
    let chain_iter1: [u8; 32] = next_mac.finalize().into_bytes().into();
    let mut msg_mac = <HmacSha256 as Mac>::new_from_slice(&chain_iter1).unwrap();
    msg_mac.update(&[1]);
    let forged_msg_key: [u8; 32] = msg_mac.finalize().into_bytes().into();

    let forged_nonce = [42_u8; 12];
    let mut forged_plaintext = vec![0_u8; 256];
    forged_plaintext[0] = 2;
    forged_plaintext[1..9].copy_from_slice(&20_u64.to_be_bytes());
    forged_plaintext[9..25].copy_from_slice(&[7_u8; 16]);
    forged_plaintext[25..27].copy_from_slice(&6_u16.to_be_bytes());
    forged_plaintext[27..33].copy_from_slice(b"forged");

    let key_id_bytes = URL_SAFE_NO_PAD
        .decode(dist_value["key_id"].as_str().unwrap())
        .unwrap();
    let mut ad = Vec::new();
    ad.extend_from_slice(b"tacitus/group-msg/v1\0");
    ad.extend_from_slice(&group_id);
    ad.extend_from_slice(alice.id());
    ad.extend_from_slice(&key_id_bytes);
    ad.extend_from_slice(&1_u32.to_be_bytes());
    ad.extend_from_slice(&256_u32.to_be_bytes());
    ad.extend_from_slice(&forged_nonce);

    let forged_ct = Aes256GcmSiv::new_from_slice(&forged_msg_key)
        .unwrap()
        .encrypt(
            &Nonce::from(forged_nonce),
            Payload {
                msg: &forged_plaintext,
                aad: &ad,
            },
        )
        .unwrap();
    let attacker_key = SigningKey::generate();
    let mut signed_bytes = ad.clone();
    signed_bytes.extend_from_slice(&forged_ct);
    let forged_sig: Signature = attacker_key.sign(&signed_bytes);
    let forged_envelope = serde_json::json!({
        "header": {
            "group_id": format_group_id(&group_id),
            "sender_id": format_tacitus_id(alice.id()),
            "key_id": dist_value["key_id"],
            "iteration": 1_u32,
            "bucket": 256_u32,
            "nonce": URL_SAFE_NO_PAD.encode(forged_nonce),
        },
        "ciphertext": URL_SAFE_NO_PAD.encode(&forged_ct),
        "signature": URL_SAFE_NO_PAD.encode(forged_sig.to_bytes()),
    })
    .to_string();
    assert!(bob_rx.decrypt(&forged_envelope).is_err());

    // Tampered legitimate body also fails without corrupting bob_rx.
    let msg1 = sender.encrypt("uno", 11).unwrap();
    let mut msg1_json: serde_json::Value = serde_json::from_str(&msg1).unwrap();
    msg1_json["header"]["bucket"] = serde_json::json!(512);
    assert!(bob_rx.decrypt(&msg1_json.to_string()).is_err());

    // Legitimate msg1 still decrypts cleanly.
    assert_eq!(bob_rx.decrypt(&msg1).unwrap().text, "uno");

    // Out-of-order within window 64 (bob_rx currently expects iteration 2).
    let mut msgs = Vec::new();
    for i in 2..=68 {
        msgs.push(sender.encrypt(&format!("m{i}"), 100 + i as u64).unwrap());
    }
    // Index 64 in msgs is iteration 66 -> skip = 66 - 2 = 64 (allowed boundary).
    // Index 65 in msgs is iteration 67 -> skip = 67 - 2 = 65 (> 64, must reject!).
    assert!(bob_rx.decrypt(&msgs[65]).is_err());

    // Exact boundary skip = 64 succeeds, and skipped iteration 2 can still be decrypted once.
    assert_eq!(bob_rx.decrypt(&msgs[64]).unwrap().text, "m66");
    assert_eq!(bob_rx.decrypt(&msgs[0]).unwrap().text, "m2");
    // Replaying consumed skipped message must fail.
    assert!(bob_rx.decrypt(&msgs[0]).is_err());

    // Now bob_rx is at iteration 67; m67 (index 65) and m68 (index 66) succeed in order.
    assert_eq!(bob_rx.decrypt(&msgs[65]).unwrap().text, "m67");
    assert_eq!(bob_rx.decrypt(&msgs[66]).unwrap().text, "m68");

    // Skipped-key window is capped at 64: jumping another 64 steps evicts oldest skipped keys (e.g. m3..=m65).
    let mut later_msgs = Vec::new();
    for i in 69..=133 {
        later_msgs.push(sender.encrypt(&format!("m{i}"), 200 + i as u64).unwrap());
    }
    // bob_rx is at iteration 69; later_msgs[64] is iteration 133 (skip = 64).
    assert_eq!(bob_rx.decrypt(&later_msgs[64]).unwrap().text, "m133");
    // Oldest skipped key m3 (msgs[1]) was evicted when window exceeded 64, while newer skipped key m69 (later_msgs[0]) remains valid.
    assert!(bob_rx.decrypt(&msgs[1]).is_err());
    assert_eq!(bob_rx.decrypt(&later_msgs[0]).unwrap().text, "m69");
}

#[test]
fn peer_session_handles_skipped_messages_across_dh_ratchets_and_rejects_replay_and_excessive_skip()
{
    let (mut alice, mut bob) = connected();

    // Same-chain out-of-order + tampered packet must not consume skipped key + replay rejection.
    let a0 = alice.encrypt("a0", 10).unwrap();
    let a1 = alice.encrypt("a1", 11).unwrap();
    let a2 = alice.encrypt("a2", 12).unwrap();
    assert_eq!(bob.decrypt(&a2).unwrap().text, "a2");

    let mut tampered_a1: serde_json::Value = serde_json::from_str(&a1).unwrap();
    tampered_a1["header"]["bucket"] = serde_json::json!(512);
    assert!(bob.decrypt(&tampered_a1.to_string()).is_err());

    assert_eq!(bob.decrypt(&a0).unwrap().text, "a0");
    assert_eq!(bob.decrypt(&a1).unwrap().text, "a1");
    assert!(bob.decrypt(&a0).is_err());
    assert!(bob.decrypt(&a1).is_err());
    assert!(bob.decrypt(&a2).is_err());

    // Cross-DH-ratchet skipped messages (previous_chain_length + current chain skip).
    let b0 = bob.encrypt("b0", 20).unwrap();
    assert_eq!(alice.decrypt(&b0).unwrap().text, "b0");

    let a3 = alice.encrypt("a3", 21).unwrap();
    let a4 = alice.encrypt("a4", 22).unwrap();
    let a5 = alice.encrypt("a5", 23).unwrap();
    assert_eq!(bob.decrypt(&a3).unwrap().text, "a3");

    // Bob replies, Alice receives and ratchets to a new DH epoch leaving a4, a5 skipped in old epoch.
    let b1 = bob.encrypt("b1", 24).unwrap();
    assert_eq!(alice.decrypt(&b1).unwrap().text, "b1");
    let a6 = alice.encrypt("a6", 25).unwrap();
    let a7 = alice.encrypt("a7", 26).unwrap();

    // Bob receives a7 before a6 (current chain skip) AND before a4, a5 (previous_chain_length skip).
    assert_eq!(bob.decrypt(&a7).unwrap().text, "a7");
    assert_eq!(bob.decrypt(&a4).unwrap().text, "a4");
    assert_eq!(bob.decrypt(&a6).unwrap().text, "a6");
    assert_eq!(bob.decrypt(&a5).unwrap().text, "a5");
    assert!(bob.decrypt(&a4).is_err());
    assert!(bob.decrypt(&a6).is_err());

    // Bounded window MAX_SKIP = 64: skip = 65 must be rejected without mutating ratchet state.
    let mut batch = Vec::new();
    for i in 0..=65 {
        batch.push(
            alice
                .encrypt(&format!("batch-{i}"), 100 + i as u64)
                .unwrap(),
        );
    }
    assert!(bob.decrypt(&batch[65]).is_err());
    // Exact boundary skip = 64 succeeds.
    assert_eq!(bob.decrypt(&batch[64]).unwrap().text, "batch-64");
    assert_eq!(bob.decrypt(&batch[0]).unwrap().text, "batch-0");
    assert!(bob.decrypt(&batch[0]).is_err());
    // Now batch[65] is in-order and decrypts.
    assert_eq!(bob.decrypt(&batch[65]).unwrap().text, "batch-65");

    // Currently skipped keys in batch are 1..=63 (63 entries).
    // Step DH ratchet and skip 4 messages in the new epoch -> 63 + 4 = 67 > 64 -> oldest 3 (batch-1..=3) evicted.
    let b2 = bob.encrypt("b2", 200).unwrap();
    assert_eq!(alice.decrypt(&b2).unwrap().text, "b2");
    let mut next_epoch = Vec::new();
    for i in 0..=4 {
        next_epoch.push(alice.encrypt(&format!("next-{i}"), 300 + i as u64).unwrap());
    }
    assert_eq!(bob.decrypt(&next_epoch[4]).unwrap().text, "next-4");
    assert!(bob.decrypt(&batch[1]).is_err());
    assert!(bob.decrypt(&batch[2]).is_err());
    assert!(bob.decrypt(&batch[3]).is_err());
    assert_eq!(bob.decrypt(&batch[4]).unwrap().text, "batch-4");
    assert_eq!(bob.decrypt(&next_epoch[0]).unwrap().text, "next-0");
    assert_eq!(bob.decrypt(&next_epoch[3]).unwrap().text, "next-3");

    // Excessive previous_chain_length skip (> 64) across a DH ratchet is also rejected cleanly.
    let b3 = bob.encrypt("b3", 400).unwrap();
    assert_eq!(alice.decrypt(&b3).unwrap().text, "b3");
    let mut old_epoch_burst = Vec::new();
    for i in 0..65 {
        old_epoch_burst.push(
            alice
                .encrypt(&format!("burst-{i}"), 500 + i as u64)
                .unwrap(),
        );
    }
    // Alice receives b4 (sent by Bob before decrypting burst), ratcheting to a new epoch with previous_chain_length = 65.
    let b4 = bob.encrypt("b4", 599).unwrap();
    assert_eq!(alice.decrypt(&b4).unwrap().text, "b4");
    let after_burst = alice.encrypt("after-burst", 600).unwrap();
    // Bob hasn't decrypted any of the 65 messages in old_epoch_burst, so skip = 65 > 64 -> must reject.
    assert!(bob.decrypt(&after_burst).is_err());
    // Bob can still decrypt old_epoch_burst[0] because failed decrypt did not mutate Bob's ratchet.
    assert_eq!(bob.decrypt(&old_epoch_burst[0]).unwrap().text, "burst-0");
    // Now previous_chain_length skip is 65 - 1 = 64 <= 64, so after_burst succeeds!
    assert_eq!(bob.decrypt(&after_burst).unwrap().text, "after-burst");
}

#[test]
fn peer_session_exports_and_imports_ready_state_and_rejects_identity_mismatch() {
    let (alice_key, alice_doc) = identity("alice");
    let (bob_key, bob_doc) = identity("bob");
    let (_carol_key, carol_doc) = identity("carol");

    let mut alice = PeerSession::initiator(alice_doc.clone(), bob_doc.id()).unwrap();
    assert!(alice.export_state_json().is_err());
    let offer = alice.take_outbound().unwrap();
    let mut bob = PeerSession::responder(bob_doc.clone(), alice.own_id(), &offer).unwrap();
    assert!(bob.export_state_json().is_err());
    sign(&mut bob, &bob_key);
    assert!(bob.export_state_json().is_err());
    alice
        .receive_handshake(&bob.take_outbound().unwrap())
        .unwrap();
    assert!(alice.export_state_json().is_err());
    sign(&mut alice, &alice_key);
    bob.receive_handshake(&alice.take_outbound().unwrap())
        .unwrap();

    // Advance ratchet and leave one skipped key on Bob.
    let m0 = alice.encrypt("primo", 1000).unwrap();
    let m1 = alice.encrypt("secondo", 1001).unwrap();
    assert_eq!(bob.decrypt(&m1).unwrap().text, "secondo");
    let r0 = bob.encrypt("risposta", 1002).unwrap();
    assert_eq!(alice.decrypt(&r0).unwrap().text, "risposta");

    let alice_json = alice.export_state_json().unwrap();
    let bob_json = bob.export_state_json().unwrap();

    // Reject identity / peer mismatches and malformed snapshots.
    assert!(PeerSession::import_state_json(carol_doc.clone(), bob_doc.id(), &alice_json).is_err());
    assert!(
        PeerSession::import_state_json(alice_doc.clone(), carol_doc.id(), &alice_json).is_err()
    );
    assert!(
        PeerSession::import_state_json(alice_doc.clone(), alice_doc.id(), &alice_json).is_err()
    );

    let mut wrong_version: serde_json::Value = serde_json::from_str(&bob_json).unwrap();
    wrong_version["version"] = serde_json::json!(2);
    assert!(
        PeerSession::import_state_json(bob_doc.clone(), alice_doc.id(), &wrong_version.to_string())
            .is_err()
    );

    let mut extra_field: serde_json::Value = serde_json::from_str(&bob_json).unwrap();
    extra_field["unexpected"] = serde_json::json!(true);
    assert!(
        PeerSession::import_state_json(bob_doc.clone(), alice_doc.id(), &extra_field.to_string())
            .is_err()
    );

    let mut bad_ratchet_pair: serde_json::Value = serde_json::from_str(&bob_json).unwrap();
    bad_ratchet_pair["own_public"] = serde_json::json!(URL_SAFE_NO_PAD.encode([9_u8; 32]));
    assert!(
        PeerSession::import_state_json(
            bob_doc.clone(),
            alice_doc.id(),
            &bad_ratchet_pair.to_string()
        )
        .is_err()
    );

    let mut dup_skipped: serde_json::Value = serde_json::from_str(&bob_json).unwrap();
    let first_skipped = dup_skipped["skipped_keys"][0].clone();
    dup_skipped["skipped_keys"]
        .as_array_mut()
        .unwrap()
        .push(first_skipped);
    assert!(
        PeerSession::import_state_json(bob_doc.clone(), alice_doc.id(), &dup_skipped.to_string())
            .is_err()
    );

    let mut too_many_skipped: serde_json::Value = serde_json::from_str(&bob_json).unwrap();
    let entries = too_many_skipped["skipped_keys"].as_array_mut().unwrap();
    entries.clear();
    for i in 0..65_u32 {
        entries.push(serde_json::json!({
            "ratchet_key": URL_SAFE_NO_PAD.encode([7_u8; 32]),
            "message_number": i,
            "message_key": URL_SAFE_NO_PAD.encode([8_u8; 32]),
        }));
    }
    assert!(
        PeerSession::import_state_json(
            bob_doc.clone(),
            alice_doc.id(),
            &too_many_skipped.to_string()
        )
        .is_err()
    );

    let mut zero_ratchet_skipped: serde_json::Value = serde_json::from_str(&bob_json).unwrap();
    zero_ratchet_skipped["skipped_keys"] = serde_json::json!([{
        "ratchet_key": URL_SAFE_NO_PAD.encode([0_u8; 32]),
        "message_number": 0,
        "message_key": URL_SAFE_NO_PAD.encode([8_u8; 32]),
    }]);
    assert!(
        PeerSession::import_state_json(
            bob_doc.clone(),
            alice_doc.id(),
            &zero_ratchet_skipped.to_string()
        )
        .is_err()
    );

    let mut future_ratchet_skipped: serde_json::Value = serde_json::from_str(&bob_json).unwrap();
    let bob_received = future_ratchet_skipped["received"].as_u64().unwrap();
    let bob_peer_public = future_ratchet_skipped["peer_public"].clone();
    future_ratchet_skipped["skipped_keys"] = serde_json::json!([{
        "ratchet_key": bob_peer_public,
        "message_number": bob_received,
        "message_key": URL_SAFE_NO_PAD.encode([8_u8; 32]),
    }]);
    assert!(
        PeerSession::import_state_json(
            bob_doc.clone(),
            alice_doc.id(),
            &future_ratchet_skipped.to_string()
        )
        .is_err()
    );

    // Valid import restores ready state, skipped keys, and bidirectional ratcheting.
    let mut alice_restored =
        PeerSession::import_state_json(alice_doc.clone(), bob_doc.id(), &alice_json).unwrap();
    let mut bob_restored =
        PeerSession::import_state_json(bob_doc.clone(), alice_doc.id(), &bob_json).unwrap();
    assert!(alice_restored.is_ready());
    assert!(bob_restored.is_ready());
    assert_eq!(alice_restored.peer_nickname(), Some("bob"));
    assert_eq!(bob_restored.peer_nickname(), Some("alice"));
    assert_eq!(
        alice_restored.peer_public_key().as_deref(),
        Some(bob_doc.public_key())
    );
    assert_eq!(
        bob_restored.peer_public_key().as_deref(),
        Some(alice_doc.public_key())
    );

    // Skipped key preserved; replay rejected.
    assert_eq!(bob_restored.decrypt(&m0).unwrap().text, "primo");
    assert!(bob_restored.decrypt(&m0).is_err());
    assert!(bob_restored.decrypt(&m1).is_err());

    let m2 = alice_restored.encrypt("dopo riavvio", 1003).unwrap();
    assert_eq!(bob_restored.decrypt(&m2).unwrap().text, "dopo riavvio");
    let r1 = bob_restored.encrypt("ricevuto!", 1004).unwrap();
    assert_eq!(alice_restored.decrypt(&r1).unwrap().text, "ricevuto!");
}

#[test]
fn group_sender_and_receiver_keys_export_and_import_state_preserving_skipped_keys() {
    let group_id = parse_group_id(&generate_group_id().unwrap()).unwrap();
    let other_group_id = parse_group_id(&generate_group_id().unwrap()).unwrap();
    let (_, alice) = identity("alice");
    let (_, bob) = identity("bob");

    let mut sender = GroupSenderKey::new(&group_id, alice.id()).unwrap();
    let dist = sender.distribution_json().unwrap();
    let mut bob_rx =
        GroupReceiverKey::from_distribution_json(&group_id, alice.id(), &dist).unwrap();

    let m0 = sender.encrypt("msg-0", 1).unwrap();
    let m1 = sender.encrypt("msg-1", 2).unwrap();
    let m2 = sender.encrypt("msg-2", 3).unwrap();
    let m3 = sender.encrypt("msg-3", 4).unwrap();

    assert_eq!(bob_rx.decrypt(&m0).unwrap().text, "msg-0");
    assert_eq!(bob_rx.decrypt(&m3).unwrap().text, "msg-3");
    assert_eq!(bob_rx.iteration(), 4);

    let sender_json = sender.export_state_json().unwrap();
    let receiver_json = bob_rx.export_state_json().unwrap();

    // Reject sender state binding/version/key errors.
    assert!(GroupSenderKey::import_state_json(&other_group_id, alice.id(), &sender_json).is_err());
    assert!(GroupSenderKey::import_state_json(&group_id, bob.id(), &sender_json).is_err());

    let mut bad_sender_ver: serde_json::Value = serde_json::from_str(&sender_json).unwrap();
    bad_sender_ver["version"] = serde_json::json!(2);
    assert!(
        GroupSenderKey::import_state_json(&group_id, alice.id(), &bad_sender_ver.to_string())
            .is_err()
    );

    let mut bad_signing_secret: serde_json::Value = serde_json::from_str(&sender_json).unwrap();
    bad_signing_secret["signing_secret"] = serde_json::json!(URL_SAFE_NO_PAD.encode([0_u8; 32]));
    assert!(
        GroupSenderKey::import_state_json(&group_id, alice.id(), &bad_signing_secret.to_string())
            .is_err()
    );
    bad_signing_secret["signing_secret"] = serde_json::json!(URL_SAFE_NO_PAD.encode([1_u8; 31]));
    assert!(
        GroupSenderKey::import_state_json(&group_id, alice.id(), &bad_signing_secret.to_string())
            .is_err()
    );

    let mut extra_sender_field: serde_json::Value = serde_json::from_str(&sender_json).unwrap();
    extra_sender_field["extra"] = serde_json::json!(1);
    assert!(
        GroupSenderKey::import_state_json(&group_id, alice.id(), &extra_sender_field.to_string())
            .is_err()
    );

    // Reject receiver state binding/version/key/skipped_keys errors.
    assert!(
        GroupReceiverKey::import_state_json(&other_group_id, alice.id(), &receiver_json).is_err()
    );
    assert!(GroupReceiverKey::import_state_json(&group_id, bob.id(), &receiver_json).is_err());

    let mut bad_rx_pub: serde_json::Value = serde_json::from_str(&receiver_json).unwrap();
    bad_rx_pub["signing_public"] = serde_json::json!(URL_SAFE_NO_PAD.encode([2_u8; 33]));
    assert!(
        GroupReceiverKey::import_state_json(&group_id, alice.id(), &bad_rx_pub.to_string())
            .is_err()
    );

    let mut bad_rx_iter: serde_json::Value = serde_json::from_str(&receiver_json).unwrap();
    bad_rx_iter["skipped_keys"]
        .as_array_mut()
        .unwrap()
        .push(serde_json::json!({
            "iteration": 4,
            "message_key": URL_SAFE_NO_PAD.encode([5_u8; 32]),
        }));
    assert!(
        GroupReceiverKey::import_state_json(&group_id, alice.id(), &bad_rx_iter.to_string())
            .is_err()
    );

    let mut dup_rx_iter: serde_json::Value = serde_json::from_str(&receiver_json).unwrap();
    let first_rx_skip = dup_rx_iter["skipped_keys"][0].clone();
    dup_rx_iter["skipped_keys"]
        .as_array_mut()
        .unwrap()
        .push(first_rx_skip);
    assert!(
        GroupReceiverKey::import_state_json(&group_id, alice.id(), &dup_rx_iter.to_string())
            .is_err()
    );

    let mut too_many_rx_skips: serde_json::Value = serde_json::from_str(&receiver_json).unwrap();
    too_many_rx_skips["iteration"] = serde_json::json!(100);
    let rx_entries = too_many_rx_skips["skipped_keys"].as_array_mut().unwrap();
    rx_entries.clear();
    for i in 0..65_u32 {
        rx_entries.push(serde_json::json!({
            "iteration": i,
            "message_key": URL_SAFE_NO_PAD.encode([6_u8; 32]),
        }));
    }
    assert!(
        GroupReceiverKey::import_state_json(&group_id, alice.id(), &too_many_rx_skips.to_string())
            .is_err()
    );

    // Valid import preserves chain, signing key, and skipped keys.
    let mut sender_restored =
        GroupSenderKey::import_state_json(&group_id, alice.id(), &sender_json).unwrap();
    let mut rx_restored =
        GroupReceiverKey::import_state_json(&group_id, alice.id(), &receiver_json).unwrap();

    assert_eq!(sender_restored.key_id(), sender.key_id());
    assert_eq!(sender_restored.iteration(), sender.iteration());
    assert_eq!(rx_restored.key_id(), bob_rx.key_id());
    assert_eq!(rx_restored.iteration(), 4);

    assert_eq!(rx_restored.decrypt(&m1).unwrap().text, "msg-1");
    assert_eq!(rx_restored.decrypt(&m2).unwrap().text, "msg-2");
    assert!(rx_restored.decrypt(&m0).is_err());
    assert!(rx_restored.decrypt(&m1).is_err());

    let m4 = sender_restored.encrypt("msg-4", 5).unwrap();
    assert_eq!(rx_restored.decrypt(&m4).unwrap().text, "msg-4");
    assert_eq!(bob_rx.decrypt(&m4).unwrap().text, "msg-4");
}

#[test]
fn contact_request_pow_binds_sender_and_recipient_and_rejects_invalid_nonces() {
    let (_, alice) = identity("alice");
    let (_, bob) = identity("bob");
    let (_, carol) = identity("carol");

    let nonce = tacitus_protocol::solve_contact_request_pow(
        alice.id(),
        bob.id(),
        tacitus_protocol::CONTACT_REQUEST_POW_BITS,
    )
    .expect("pow nonce");

    assert!(tacitus_protocol::verify_contact_request_pow(
        alice.id(),
        bob.id(),
        u64::from(nonce),
        tacitus_protocol::CONTACT_REQUEST_POW_BITS,
    ));
    // Bound to exact pair direction and identities
    assert!(!tacitus_protocol::verify_contact_request_pow(
        bob.id(),
        alice.id(),
        u64::from(nonce),
        tacitus_protocol::CONTACT_REQUEST_POW_BITS,
    ));
    assert!(!tacitus_protocol::verify_contact_request_pow(
        alice.id(),
        carol.id(),
        u64::from(nonce),
        tacitus_protocol::CONTACT_REQUEST_POW_BITS,
    ));
    assert!(!tacitus_protocol::verify_contact_request_pow(
        alice.id(),
        alice.id(),
        u64::from(nonce),
        tacitus_protocol::CONTACT_REQUEST_POW_BITS,
    ));
    assert!(
        tacitus_protocol::solve_contact_request_pow(
            alice.id(),
            alice.id(),
            tacitus_protocol::CONTACT_REQUEST_POW_BITS,
        )
        .is_err()
    );
}

#[test]
fn nickname_update_payload_and_verify_work_without_changing_tacitus_id() {
    let (alice_key, alice_doc) = identity("alice_origin");
    let (_, bob_doc) = identity("bob");
    let updated_at = 1_777_000_000_000_u64;

    assert_eq!(
        normalize_nickname("  Alice_Display_2 ").unwrap(),
        "alice_display_2"
    );
    assert!(normalize_nickname("ab").is_err());
    assert!(normalize_nickname("bad-name!").is_err());

    let payload = nickname_update_payload(alice_doc.id(), "  Alice_New ", updated_at).unwrap();
    assert_eq!(&payload[..20], b"tacitus/nickname/v1\0");
    assert_eq!(&payload[20..36], alice_doc.id());
    assert_eq!(u16::from_be_bytes([payload[36], payload[37]]), 9);
    assert_eq!(&payload[38..47], b"alice_new");
    assert_eq!(&payload[47..55], &updated_at.to_be_bytes());
    assert_eq!(payload.len(), 55);

    let sig: Signature = alice_key.sign(&payload);
    let verified = verify_nickname_update(
        alice_doc.id(),
        "  ALICE_NEW ",
        updated_at,
        alice_doc.public_key(),
        sig.to_bytes().as_slice(),
    )
    .unwrap();
    assert_eq!(verified, "alice_new");

    // Wrong timestamp, wrong nickname, wrong identity id, or wrong key must fail
    assert!(
        verify_nickname_update(
            alice_doc.id(),
            "alice_new",
            updated_at + 1,
            alice_doc.public_key(),
            sig.to_bytes().as_slice(),
        )
        .is_err()
    );
    assert!(
        verify_nickname_update(
            alice_doc.id(),
            "other_nick",
            updated_at,
            alice_doc.public_key(),
            sig.to_bytes().as_slice(),
        )
        .is_err()
    );
    assert!(
        verify_nickname_update(
            bob_doc.id(),
            "alice_new",
            updated_at,
            alice_doc.public_key(),
            sig.to_bytes().as_slice(),
        )
        .is_err()
    );
    assert!(
        verify_nickname_update(
            alice_doc.id(),
            "alice_new",
            updated_at,
            bob_doc.public_key(),
            sig.to_bytes().as_slice(),
        )
        .is_err()
    );
}

#[test]
fn nickname_update_enforces_positive_js_max_safe_integer_timestamp_bounds() {
    // Given: an identity keypair and boundary timestamps around 1..=MAX_SAFE_INTEGER
    let (alice_key, alice_doc) = identity("alice_bounds");

    // When / Then: 0 and MAX_SAFE_INTEGER + 1 are rejected in both payload builder and verifier
    assert!(nickname_update_payload(alice_doc.id(), "alice_ok", 0).is_err());
    assert!(nickname_update_payload(alice_doc.id(), "alice_ok", MAX_SAFE_INTEGER + 1).is_err());
    assert!(
        verify_nickname_update(
            alice_doc.id(),
            "alice_ok",
            0,
            alice_doc.public_key(),
            &[0_u8; 64],
        )
        .is_err()
    );
    assert!(
        verify_nickname_update(
            alice_doc.id(),
            "alice_ok",
            MAX_SAFE_INTEGER + 1,
            alice_doc.public_key(),
            &[0_u8; 64],
        )
        .is_err()
    );

    // When / Then: inclusive boundaries 1 and MAX_SAFE_INTEGER succeed end-to-end
    for valid_ts in [1_u64, MAX_SAFE_INTEGER] {
        let payload = nickname_update_payload(alice_doc.id(), "alice_ok", valid_ts).unwrap();
        let sig: Signature = alice_key.sign(&payload);
        let verified = verify_nickname_update(
            alice_doc.id(),
            "alice_ok",
            valid_ts,
            alice_doc.public_key(),
            sig.to_bytes().as_slice(),
        )
        .unwrap();
        assert_eq!(verified, "alice_ok");
    }
}

#[test]
fn peer_session_own_id_remains_accessible_after_failed_handshake_poisoning() {
    // Given: an initiator and responder session that fail during receive_handshake
    let (_, alice) = identity("alice");
    let (bob_key, bob) = identity("bob");
    let expected_alice_id = *alice.id();
    let expected_bob_id = *bob.id();
    let mut initiator = PeerSession::initiator(alice, bob.id()).unwrap();
    let offer = initiator.take_outbound().unwrap();
    let mut responder = PeerSession::responder(bob, initiator.own_id(), &offer).unwrap();
    sign(&mut responder, &bob_key);

    // When: both sessions receive invalid handshake frames that transition them to Poisoned
    assert!(initiator.receive_handshake("not-valid-json").is_err());
    assert!(responder.receive_handshake("not-valid-json").is_err());

    // Then: own_id() returns the valid identity ID without panicking and sessions remain not ready
    assert_eq!(initiator.own_id(), &expected_alice_id);
    assert_eq!(responder.own_id(), &expected_bob_id);
    assert!(!initiator.is_ready());
    assert!(!responder.is_ready());
}

fn contains_bytes(haystack: &[u8], needle: &[u8]) -> bool {
    haystack.windows(needle.len()).any(|w| w == needle)
}

fn jpeg_segment(marker: u8, payload: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(4 + payload.len());
    out.push(0xFF);
    out.push(marker);
    out.extend_from_slice(&((payload.len() + 2) as u16).to_be_bytes());
    out.extend_from_slice(payload);
    out
}

fn build_exif_app1(little_endian: bool, orientation: u16, gps_sentinel: &[u8]) -> Vec<u8> {
    let mut payload = Vec::new();
    payload.extend_from_slice(b"Exif\0\0");
    let push_u16 = |buf: &mut Vec<u8>, v: u16| {
        if little_endian {
            buf.extend_from_slice(&v.to_le_bytes());
        } else {
            buf.extend_from_slice(&v.to_be_bytes());
        }
    };
    let push_u32 = |buf: &mut Vec<u8>, v: u32| {
        if little_endian {
            buf.extend_from_slice(&v.to_le_bytes());
        } else {
            buf.extend_from_slice(&v.to_be_bytes());
        }
    };
    payload.extend_from_slice(if little_endian { b"II" } else { b"MM" });
    push_u16(&mut payload, 0x002A);
    push_u32(&mut payload, 8); // IFD0 starts immediately after 8-byte TIFF header
    push_u16(&mut payload, 2); // 2 IFD0 entries: Make (sentinel) + Orientation
    // Entry 0: Make (0x010F), ASCII (2), pointing past IFD0
    let sentinel_offset = 8 + 2 + 2 * 12 + 4;
    push_u16(&mut payload, 0x010F);
    push_u16(&mut payload, 2);
    push_u32(&mut payload, gps_sentinel.len() as u32);
    push_u32(&mut payload, sentinel_offset as u32);
    // Entry 1: Orientation (0x0112), SHORT (3), count=1
    push_u16(&mut payload, 0x0112);
    push_u16(&mut payload, 3);
    push_u32(&mut payload, 1);
    push_u16(&mut payload, orientation);
    push_u16(&mut payload, 0);
    // Next IFD offset = 0
    push_u32(&mut payload, 0);
    payload.extend_from_slice(gps_sentinel);
    jpeg_segment(0xE1, &payload)
}

fn png_chunk(chunk_type: &[u8; 4], data: &[u8]) -> Vec<u8> {
    let mut crc = 0xFFFF_FFFF_u32;
    for &b in chunk_type.iter().chain(data.iter()) {
        crc ^= u32::from(b);
        for _ in 0..8 {
            let mask = (crc & 1).wrapping_neg();
            crc = (crc >> 1) ^ (0xEDB8_8320 & mask);
        }
    }
    let crc = !crc;
    let mut out = Vec::with_capacity(12 + data.len());
    out.extend_from_slice(&(data.len() as u32).to_be_bytes());
    out.extend_from_slice(chunk_type);
    out.extend_from_slice(data);
    out.extend_from_slice(&crc.to_be_bytes());
    out
}

fn webp_chunk(fourcc: &[u8; 4], data: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(8 + data.len() + (data.len() & 1));
    out.extend_from_slice(fourcc);
    out.extend_from_slice(&(data.len() as u32).to_le_bytes());
    out.extend_from_slice(data);
    if (data.len() & 1) == 1 {
        out.push(0);
    }
    out
}

#[test]
fn jpeg_metadata_scrubber_strips_all_metadata_and_reads_exif_orientation() {
    // Given: a JPEG containing JFIF thumbnail, XMP APP1, EXIF APP1 (orientation=6 + GPS sentinel),
    // ICC APP2, IPTC APP13, Adobe APP14 (transform=0), APP15, COM, structural markers,
    // byte-stuffed entropy scan with RST0, EOI, and trailing bytes
    let mut jfif_with_thumb = b"JFIF\0\x01\x01\x01\x00\x48\x00\x48\x02\x01".to_vec();
    jfif_with_thumb.extend_from_slice(b"THMB01"); // 2*1*3 = 6 bytes thumbnail sentinel

    let mut jpeg = Vec::new();
    jpeg.extend_from_slice(&[0xFF, 0xD8]); // SOI
    jpeg.extend_from_slice(&jpeg_segment(0xE0, &jfif_with_thumb));
    jpeg.extend_from_slice(&jpeg_segment(
        0xE1,
        b"http://ns.adobe.com/xap/1.0/\0<x:xmpmeta>SECRET_XMP</x:xmpmeta>",
    ));
    jpeg.extend_from_slice(&build_exif_app1(true, 6, b"GPS_LAT_45_999\0"));
    jpeg.extend_from_slice(&jpeg_segment(0xE2, b"ICC_PROFILE\0SECRET_ICC"));
    jpeg.extend_from_slice(&jpeg_segment(0xED, b"Photoshop 3.0\0SECRET_IPTC"));
    // Adobe APP14 with transform=0 must be stripped
    jpeg.extend_from_slice(&jpeg_segment(0xEE, b"Adobe\x00\x64\x00\x00\x00\x00\x00"));
    jpeg.extend_from_slice(&jpeg_segment(0xEF, b"SECRET_APP15"));
    jpeg.extend_from_slice(&jpeg_segment(0xFE, b"SECRET_COMMENT"));
    // Structural markers
    let dqt = jpeg_segment(0xDB, &[0x00, 0x10, 0x11, 0x12]);
    let sof0 = jpeg_segment(
        0xC0,
        &[0x08, 0x00, 0x01, 0x00, 0x01, 0x01, 0x01, 0x11, 0x00],
    );
    let dht = jpeg_segment(0xC4, &[0x00, 0x01, 0x00, 0x00]);
    let dri = jpeg_segment(0xDD, &[0x00, 0x04]);
    let sos = jpeg_segment(0xDA, &[0x01, 0x01, 0x00, 0x00, 0x3F, 0x00]);
    let scan = [0x12, 0xFF, 0x00, 0x34, 0xFF, 0xD0, 0x56, 0x78];
    jpeg.extend_from_slice(&dqt);
    jpeg.extend_from_slice(&sof0);
    jpeg.extend_from_slice(&dht);
    jpeg.extend_from_slice(&dri);
    jpeg.extend_from_slice(&sos);
    jpeg.extend_from_slice(&scan);
    // Progressive-style COM between scans must also be stripped
    jpeg.extend_from_slice(&jpeg_segment(0xFE, b"MID_SCAN_SECRET"));
    jpeg.extend_from_slice(&sos);
    jpeg.extend_from_slice(&[0x9A, 0xBC]);
    jpeg.extend_from_slice(&[0xFF, 0xD9]); // EOI
    jpeg.extend_from_slice(b"SECRET_TRAILING_PAYLOAD");

    // When: reading EXIF orientation (LE & BE) and stripping metadata
    assert_eq!(tacitus_protocol::read_jpeg_exif_orientation(&jpeg), 6);
    let mut be_jpeg = vec![0xFF, 0xD8];
    be_jpeg.extend_from_slice(&build_exif_app1(false, 8, b"BE_CAMERA\0"));
    be_jpeg.extend_from_slice(&[0xFF, 0xD9]);
    assert_eq!(tacitus_protocol::read_jpeg_exif_orientation(&be_jpeg), 8);

    let stripped = tacitus_protocol::strip_image_metadata(&jpeg).unwrap();

    // Then: ZERO metadata sentinels survive, EXIF orientation resets to 1, structural segments + scan survive
    for sentinel in [
        b"THMB01".as_slice(),
        b"SECRET_XMP",
        b"GPS_LAT_45_999",
        b"SECRET_ICC",
        b"SECRET_IPTC",
        b"Adobe",
        b"SECRET_APP15",
        b"SECRET_COMMENT",
        b"MID_SCAN_SECRET",
        b"SECRET_TRAILING_PAYLOAD",
    ] {
        assert!(
            !contains_bytes(&stripped, sentinel),
            "sentinel {:?} survived JPEG stripping",
            std::str::from_utf8(sentinel)
        );
    }
    assert_eq!(tacitus_protocol::read_jpeg_exif_orientation(&stripped), 1);
    assert_eq!(&stripped[..2], &[0xFF, 0xD8]);
    assert_eq!(&stripped[stripped.len() - 2..], &[0xFF, 0xD9]);
    assert!(contains_bytes(
        &stripped,
        b"JFIF\0\x01\x01\x00\x00\x01\x00\x01\x00\x00"
    ));
    assert!(contains_bytes(&stripped, &dqt));
    assert!(contains_bytes(&stripped, &sof0));
    assert!(contains_bytes(&stripped, &dht));
    assert!(contains_bytes(&stripped, &dri));
    assert!(contains_bytes(&stripped, &scan));

    // Given / When: Adobe APP14 with non-zero transform (e.g. 2 = YCCK)
    let mut cmyk_jpeg = vec![0xFF, 0xD8];
    let adobe_ycck = jpeg_segment(0xEE, b"Adobe\x00\x64\x00\x00\x00\x00\x02");
    cmyk_jpeg.extend_from_slice(&adobe_ycck);
    cmyk_jpeg.extend_from_slice(&sof0);
    cmyk_jpeg.extend_from_slice(&sos);
    cmyk_jpeg.extend_from_slice(&[0x42]);
    cmyk_jpeg.extend_from_slice(&[0xFF, 0xD9]);
    let stripped_cmyk = tacitus_protocol::strip_image_metadata(&cmyk_jpeg).unwrap();

    // Then: non-zero Adobe APP14 is preserved for CMYK/YCCK decoding
    assert!(contains_bytes(&stripped_cmyk, &adobe_ycck));
}

#[test]
fn png_metadata_scrubber_preserves_structural_chunks_and_strips_metadata_and_trailing_bytes() {
    // Given: a PNG containing IHDR, PLTE, tRNS, eXIf, tEXt, iTXt, zTXt, tIME, iCCP, pHYs, IDAT, IEND + trailing bytes
    let ihdr = png_chunk(b"IHDR", &[0, 0, 0, 1, 0, 0, 0, 1, 8, 3, 0, 0, 0]);
    let plte = png_chunk(b"PLTE", &[255, 0, 0, 0, 255, 0]);
    let trns = png_chunk(b"tRNS", &[255, 128]);
    let idat = png_chunk(
        b"IDAT",
        &[0x78, 0x9C, 0x63, 0x60, 0x00, 0x00, 0x00, 0x02, 0x00, 0x01],
    );
    let iend = png_chunk(b"IEND", &[]);

    let mut png = Vec::new();
    png.extend_from_slice(b"\x89PNG\r\n\x1a\n");
    png.extend_from_slice(&ihdr);
    png.extend_from_slice(&png_chunk(b"iCCP", b"SECRET_ICCP_PROFILE"));
    png.extend_from_slice(&png_chunk(b"eXIf", b"II*\0SECRET_PNG_EXIF"));
    png.extend_from_slice(&png_chunk(b"tEXt", b"Author\0SECRET_TEXT"));
    png.extend_from_slice(&png_chunk(
        b"iTXt",
        b"XML:com.adobe.xmp\0\0\0\0\0SECRET_ITXT",
    ));
    png.extend_from_slice(&png_chunk(b"zTXt", b"Comment\0\0SECRET_ZTXT"));
    png.extend_from_slice(&png_chunk(
        b"tIME",
        &[0x07, 0xEA, 0x0C, 0x0F, 0x16, 0x14, 0x00],
    ));
    png.extend_from_slice(&png_chunk(
        b"pHYs",
        &[0, 0, 0x0B, 0x13, 0, 0, 0x0B, 0x13, 1],
    ));
    png.extend_from_slice(&plte);
    png.extend_from_slice(&trns);
    png.extend_from_slice(&idat);
    png.extend_from_slice(&iend);
    png.extend_from_slice(b"SECRET_PNG_TRAILING");

    // When: stripping metadata
    let stripped = tacitus_protocol::strip_image_metadata(&png).unwrap();

    // Then: ONLY IHDR, PLTE, tRNS, IDAT, IEND survive in order with zero metadata or trailing bytes
    let mut expected = Vec::new();
    expected.extend_from_slice(b"\x89PNG\r\n\x1a\n");
    expected.extend_from_slice(&ihdr);
    expected.extend_from_slice(&plte);
    expected.extend_from_slice(&trns);
    expected.extend_from_slice(&idat);
    expected.extend_from_slice(&iend);
    assert_eq!(stripped, expected);
    for sentinel in [
        b"SECRET_ICCP_PROFILE".as_slice(),
        b"SECRET_PNG_EXIF",
        b"SECRET_TEXT",
        b"SECRET_ITXT",
        b"SECRET_ZTXT",
        b"tIME",
        b"pHYs",
        b"SECRET_PNG_TRAILING",
    ] {
        assert!(!contains_bytes(&stripped, sentinel));
    }

    // Given / When: corrupted CRC on IDAT -> Err
    let mut bad_crc_png = expected;
    let last_idat_crc_byte = bad_crc_png.len() - iend.len() - 1;
    bad_crc_png[last_idat_crc_byte] ^= 0xFF;
    assert!(tacitus_protocol::strip_image_metadata(&bad_crc_png).is_err());
}

#[test]
fn webp_metadata_scrubber_strips_metadata_rebuilds_vp8x_and_preserves_pixels() {
    // Given: a real encoded 2x1 RGBA WebP (VP8L) wrapped in an extended VP8X container with ICCP, EXIF, XMP, and trailing bytes
    let pixels = [255, 0, 0, 255, 0, 255, 0, 128];
    let simple_webp = tacitus_protocol::encode_webp(&pixels, 2, 1).unwrap();
    let vp8l_chunk_raw = &simple_webp[12..]; // VP8L chunk + size + payload (+ pad)

    let mut body = Vec::new();
    // VP8X flags = ICCP(0x20) | ALPH(0x10) | EXIF(0x08) | XMP(0x04) = 0x3C, canvas 2x1 -> (1, 0)
    body.extend_from_slice(&webp_chunk(b"VP8X", &[0x3C, 0, 0, 0, 1, 0, 0, 0, 0, 0]));
    body.extend_from_slice(&webp_chunk(b"ICCP", b"SECRET_WEBP_ICCP"));
    body.extend_from_slice(vp8l_chunk_raw);
    body.extend_from_slice(&webp_chunk(b"EXIF", b"SECRET_WEBP_EXIF_GPS"));
    body.extend_from_slice(&webp_chunk(b"XMP ", b"SECRET_WEBP_XMP"));

    let mut extended_vp8l = Vec::new();
    extended_vp8l.extend_from_slice(b"RIFF");
    extended_vp8l.extend_from_slice(&((body.len() + 4) as u32).to_le_bytes());
    extended_vp8l.extend_from_slice(b"WEBP");
    extended_vp8l.extend_from_slice(&body);
    extended_vp8l.extend_from_slice(b"SECRET_WEBP_TRAILING");

    // When: stripping metadata from the extended VP8L WebP (no ALPH/ANIM chunks)
    let stripped_simple = tacitus_protocol::strip_image_metadata(&extended_vp8l).unwrap();

    // Then: VP8X is omitted completely, all metadata/trailing stripped, RIFF size exact, and pixels decode identically
    assert!(!contains_bytes(&stripped_simple, b"VP8X"));
    for sentinel in [
        b"SECRET_WEBP_ICCP".as_slice(),
        b"SECRET_WEBP_EXIF_GPS",
        b"SECRET_WEBP_XMP",
        b"SECRET_WEBP_TRAILING",
    ] {
        assert!(!contains_bytes(&stripped_simple, sentinel));
    }
    let riff_size = u32::from_le_bytes(stripped_simple[4..8].try_into().unwrap()) as usize;
    assert_eq!(riff_size, stripped_simple.len() - 8);
    let mut decoder = image_webp::WebPDecoder::new(std::io::Cursor::new(&stripped_simple)).unwrap();
    let mut decoded = vec![0; decoder.output_buffer_size().unwrap()];
    decoder.read_image(&mut decoded).unwrap();
    assert_eq!(decoded, pixels);

    // Given: an extended WebP WITH ALPH + odd-length VP8  + ICCP + EXIF + XMP
    let mut alph_body = Vec::new();
    // flags = ICCP(0x20) | ALPH(0x10) | EXIF(0x08) | XMP(0x04) = 0x3C
    alph_body.extend_from_slice(&webp_chunk(b"VP8X", &[0x3C, 0, 0, 0, 1, 0, 0, 0, 0, 0]));
    alph_body.extend_from_slice(&webp_chunk(b"ICCP", b"SECRET_ALPH_ICCP"));
    alph_body.extend_from_slice(&webp_chunk(b"ALPH", &[0x00, 0xFF, 0x80]));
    alph_body.extend_from_slice(&webp_chunk(b"VP8 ", &[0x9D, 0x01, 0x2A, 0x01, 0x02]));
    alph_body.extend_from_slice(&webp_chunk(b"EXIF", b"SECRET_ALPH_EXIF"));
    alph_body.extend_from_slice(&webp_chunk(b"XMP ", b"SECRET_ALPH_XMP"));

    let mut extended_alph = Vec::new();
    extended_alph.extend_from_slice(b"RIFF");
    extended_alph.extend_from_slice(&((alph_body.len() + 4) as u32).to_le_bytes());
    extended_alph.extend_from_slice(b"WEBP");
    extended_alph.extend_from_slice(&alph_body);

    // When: stripping metadata
    let stripped_alph = tacitus_protocol::strip_image_metadata(&extended_alph).unwrap();

    // Then: VP8X is rebuilt with flags masked strictly to 0x10 (Alpha only), ALPH + VP8  preserved, RIFF size exact
    assert_eq!(&stripped_alph[12..16], b"VP8X");
    assert_eq!(stripped_alph[20], 0x10);
    assert!(contains_bytes(&stripped_alph, b"ALPH"));
    assert!(contains_bytes(&stripped_alph, b"VP8 "));
    for sentinel in [
        b"SECRET_ALPH_ICCP".as_slice(),
        b"SECRET_ALPH_EXIF",
        b"SECRET_ALPH_XMP",
    ] {
        assert!(!contains_bytes(&stripped_alph, sentinel));
    }
    let alph_riff_size = u32::from_le_bytes(stripped_alph[4..8].try_into().unwrap()) as usize;
    assert_eq!(alph_riff_size, stripped_alph.len() - 8);
}

#[test]
fn gif_metadata_scrubber_strips_comments_and_xmp_while_keeping_animation_and_frames() {
    // Given: a GIF89a with GCT, NETSCAPE2.0 loop ext, XMP AppExt, Comment ext, GCE, Image Descriptor, Plain Text, Trailer + trailing junk
    let mut gif = Vec::new();
    gif.extend_from_slice(b"GIF89a");
    // LSD: 1x1, packed=0x80 (GCT present, 2 entries = 6 bytes), bg=0, aspect=0
    gif.extend_from_slice(&[0x01, 0x00, 0x01, 0x00, 0x80, 0x00, 0x00]);
    // GCT: 2 RGB entries
    gif.extend_from_slice(&[0xFF, 0x00, 0x00, 0x00, 0x00, 0xFF]);
    // NETSCAPE2.0 loop control (must be kept)
    let netscape = [
        0x21, 0xFF, 0x0B, b'N', b'E', b'T', b'S', b'C', b'A', b'P', b'E', b'2', b'.', b'0', 0x03,
        0x01, 0x00, 0x00, 0x00,
    ];
    gif.extend_from_slice(&netscape);
    // Comment Extension (must be stripped)
    gif.extend_from_slice(&[0x21, 0xFE, 14]);
    gif.extend_from_slice(b"SECRET_GIF_COM");
    gif.push(0x00);
    // XMP Application Extension (must be stripped)
    gif.extend_from_slice(&[0x21, 0xFF, 0x0B]);
    gif.extend_from_slice(b"XMP DataXMP");
    gif.push(14);
    gif.extend_from_slice(b"SECRET_GIF_XMP");
    gif.push(0x00);
    // Graphic Control Extension (must be kept)
    let gce = [0x21, 0xF9, 0x04, 0x00, 0x0A, 0x00, 0x00, 0x00];
    gif.extend_from_slice(&gce);
    // Image Descriptor + LZW min code size + 1 sub-block (must be kept)
    let img = [
        0x2C, 0x00, 0x00, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0x02, 0x02, 0x4C, 0x01, 0x00,
    ];
    gif.extend_from_slice(&img);
    // Trailer + trailing junk
    gif.push(0x3B);
    gif.extend_from_slice(b"SECRET_GIF_TRAILING");

    // When: stripping metadata
    let stripped = tacitus_protocol::strip_image_metadata(&gif).unwrap();

    // Then: NETSCAPE2.0, GCE, image data, and trailer survive; Comment, XMP, and trailing bytes are removed
    assert!(contains_bytes(&stripped, &netscape));
    assert!(contains_bytes(&stripped, &gce));
    assert!(contains_bytes(&stripped, &img));
    assert_eq!(*stripped.last().unwrap(), 0x3B);
    for sentinel in [
        b"SECRET_GIF_COM".as_slice(),
        b"SECRET_GIF_XMP",
        b"XMP DataXMP",
        b"SECRET_GIF_TRAILING",
    ] {
        assert!(!contains_bytes(&stripped, sentinel));
    }
}

#[test]
fn image_metadata_scrubber_rejects_unrecognized_or_corrupted_containers() {
    // Given / When / Then: unrecognized or truncated/corrupted inputs always return Err (never pass through silently)
    assert!(tacitus_protocol::strip_image_metadata(b"").is_err());
    assert!(tacitus_protocol::strip_image_metadata(b"NOT_AN_IMAGE_1234").is_err());
    assert!(tacitus_protocol::strip_image_metadata(&[0xFF, 0xD8, 0xFF, 0xD9]).is_err()); // JPEG missing SOF/SOS
    assert!(tacitus_protocol::strip_image_metadata(&[0xFF, 0xD8, 0xFF, 0xE1, 0x00, 0x10]).is_err()); // truncated JPEG
    assert!(tacitus_protocol::strip_image_metadata(b"\x89PNG\r\n\x1a\n").is_err()); // PNG missing chunks
    assert!(tacitus_protocol::strip_image_metadata(b"RIFF\x04\x00\x00\x00WEBP").is_err()); // WebP missing bitstream
    assert!(tacitus_protocol::strip_image_metadata(b"RIFF\xFF\x00\x00\x00WEBP").is_err()); // WebP truncated RIFF
    assert!(
        tacitus_protocol::strip_image_metadata(b"GIF89a\x01\x00\x01\x00\x00\x00\x00\x3B").is_err()
    ); // GIF missing image
    assert_eq!(
        tacitus_protocol::read_jpeg_exif_orientation(b"not-a-jpeg"),
        1
    );
    assert_eq!(
        tacitus_protocol::read_jpeg_exif_orientation(&[0xFF, 0xD8, 0xFF, 0xE1, 0x00, 0x04]),
        1
    );
}
