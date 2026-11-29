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
    GroupReceiverKey, GroupSenderKey, IdentityDocument, PeerSession, authentication_payload,
    format_group_id, format_tacitus_id, generate_group_id, group_dissolve_payload,
    group_member_payload, group_revoke_payload, normalize_group_name, parse_group_id,
    parse_tacitus_id, reconnect_receipt_payload, verify_authentication, verify_group_dissolve,
    verify_group_member, verify_group_revoke, verify_reconnect_receipt,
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
