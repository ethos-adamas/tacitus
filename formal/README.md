# Tacitus Formal Verification Suite (Lean 4)

Machine-checked formal specifications and security proofs for the Tacitus V5 hybrid post-quantum protocol (`FIPS 203 ML-KEM-768 + FIPS 204 ML-DSA-65 + ECDSA P-256 + X25519 + SFrame AES-256-GCM`), relay state machines, offline queue, and multi-device CRDT/HLC synchronization.

Built with **pure Lean 4 (`Init` / `Std` only — zero Mathlib)**, `-DwarningAsError=true`, **zero `sorry`**, **zero `admit`**, and **zero custom `axiom`**.

---

## Quick Start / Avvio rapido

### Verify all Lean 4 proofs / Verificare tutte le prove Lean 4

```bash
cd formal
lake build
```

### Verify Rust ↔ Lean constant drift & proof hygiene / Verificare sincronizzazione Rust ↔ Lean

```bash
cargo test -p tacitus-backend --test lean_contract_drift
```

---

## Verified Modules / Moduli verificati

| Module | Scope | Key Machine-Checked Theorems |
| --- | --- | --- |
| [`Tacitus/Constants.lean`](Tacitus/Constants.lean) | 1:1 mirror of live Rust constants (`tacitus-protocol` + `tacitus-backend`) and `PADDING_BUCKETS` | Bijectively checked in CI by `backend/tests/lean_contract_drift.rs` |
| [`Tacitus/WireV5.lean`](Tacitus/WireV5.lean) | Suite `0x05` byte lengths, envelope ceilings, padding buckets, Wire V5 gate | `hybrid_public_key_len_eq`, `hybrid_signature_len_eq`, `hybrid_kem_ek_len_eq`, `hybrid_kem_ct_len_eq`, `envelope_ceiling_hierarchy`, `selectBucket_sound`, `selectBucket_minimal`, `wire_version_gate_strict` |
| [`Tacitus/SigmaPQ.lean`](Tacitus/SigmaPQ.lean) | SIGMA-I PQ 3-message handshake, dual hybrid signatures, UI status FSM, staged offers | `session_fsm_valid_reachability`, `transcript_role_separation`, `identity_and_session_binding`, `wrong_sid_non_poisoning`, `non_destructive_offer_on_ready` |
| [`Tacitus/HybridRatchet.lean`](Tacitus/HybridRatchet.lean) | Hybrid PQ Double Ratchet (`recvChain : Option Nat`), `MAX_SKIP = 64`, SFrame 128-frame anti-replay window | `uninitialized_recv_chain_rejects_same_epoch`, `uninitialized_recv_chain_rejects_nonzero_prev_chain_len`, `skipped_cache_bounded`, `no_replay_ever`, `sent_counter_strictly_monotone`, `sframe_replay_window_sound`, `sframe_set_epoch_key_idempotent`, `sframe_set_epoch_key_previous_idempotent` |
| [`Tacitus/Relations.lean`](Tacitus/Relations.lean) | Relay contact relations, mutual consent, directional blocks, atomic purges, tombstones | `blocked_peer_total_isolation`, `block_purge_completeness`, `unblock_never_restores_relation`, `active_relation_requires_mutual_consent` |
| [`Tacitus/GroupMembership.lean`](Tacitus/GroupMembership.lean) | V5 membership certs, monotonic revocations, delegated roles, owner transfer, dissolution, Sender Keys | `creator_only_authority`, `peer_membership_requires_creator_cert`, `revocation_epoch_monotone_and_online_coherence`, `dissolution_is_terminal`, `removed_member_post_rotation_secrecy`, `owner_only_roles`, `stale_revision_rejected`, `transfer_changes_authority`, `owner_is_protected`, `admins_cannot_remove_each_other`, `readmission_drops_grant` |
| [`Tacitus/OfflineQueue.lean`](Tacitus/OfflineQueue.lean) | SQLite offline queue with per-kind and per-target caps, FIFO selection of shared and device rows, TTL expiry, serialized causal drain | `queue_capacity_invariant`, `fifo_order_preserved`, `expired_never_delivered`, `device_drain_exact`, `causal_handshake_before_message_safety` |
| [`Tacitus/PairingHlc.lean`](Tacitus/PairingHlc.lean) | HLC strict total order, bounded drift merge, ordered single-delta sync with an explicit eviction floor, Pairing v3 commitment, device auth & revocation | `hlc_irrefl`, `hlc_asymm`, `hlc_trans`, `hlc_local_advance_strictly_monotone`, `hlc_merge_bounded_drift`, `delta_apply_idempotent`, `delta_apply_inbound_wall_ms_clamped`, `delta_clamp_counter_at_drift_limit`, `delta_apply_preserves_hlc_order`, `delta_apply_accepts_out_of_order_above_eviction_floor`, `pairing_v3_commitment_binding`, `device_authorization_no_epoch_rollback`, `device_revocation_monotone` |
