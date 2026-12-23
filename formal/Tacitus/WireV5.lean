import Tacitus.Constants

/-!
# Tacitus Wire V5 Envelope, Suite 0x05 Lengths, and Padding Soundness

Proves:
1. Exact Suite `0x05` hybrid public-key, signature, and KEM byte-length equations.
2. Strict envelope ceiling hierarchy (`MAX_CONTENT_BYTES < MAX_RELAY_BODY_BYTES < MAX_OFFLINE_PAYLOAD_BYTES < MAX_WS_FRAME_BYTES`).
3. Padding bucket monotonicity, completeness, minimality, and soundness (`≥ len + 27` and `≥ len + 4`) for every `len ≤ MAX_CONTENT_BYTES`.
4. Strict Wire V5 version and Suite `0x05` prefix gates.
-/

namespace Tacitus.WireV5

open Tacitus.Constants

/-- Maximum UTF-8 byte length of structured message content (`protocol/src/ratchet/envelope.rs`). -/
def MAX_CONTENT_BYTES : Nat := 32000

/-- Fixed binary header length inside padded plaintext:
    `version (1 B) + created_at (8 B) + message_id (16 B) + text_len (2 B) = 27 B`. -/
def PLAINTEXT_HEADER_BYTES : Nat := 27

/-- AES-256-GCM-SIV authentication tag length in bytes. -/
def AEAD_TAG_BYTES : Nat := 16

/-- Base64url unpadded encoded length (matches Rust `bytes.div_ceil(3) * 4`). -/
def b64UrlLen (bytes : Nat) : Nat := ((bytes + 2) / 3) * 4

/-- Selects the smallest padding bucket in `PADDING_BUCKETS` that fits `required` bytes. -/
def selectBucket (required : Nat) : Option Nat :=
  PADDING_BUCKETS.find? (fun b => decide (required <= b))

/-- Selects the padding bucket for a message payload of `len` bytes including its 27-byte header. -/
def selectBucketForPayload (len : Nat) : Option Nat :=
  selectBucket (len + PLAINTEXT_HEADER_BYTES)

/-- Strict Wire V5 protocol version gate (`backend/src/infrastructure/wire/codec.rs`). -/
def validateWireVersion (v : Nat) : Bool :=
  decide (v = WIRE_VERSION)

/-- Strict cryptographic suite `0x05` prefix gate (`protocol/src/pqc.rs`). -/
def validateSuitePrefix (prefixByte : Nat) : Bool :=
  decide (prefixByte = CRYPTO_SUITE_V5)

/-! ## 1. Suite 0x05 Hybrid Key, Signature & KEM Length Equations -/

theorem hybrid_public_key_len_eq :
    1 + P256_PUBLIC_KEY_LEN + MLDSA65_VERIFYING_KEY_LEN = HYBRID_PUBLIC_KEY_LEN ∧
    HYBRID_PUBLIC_KEY_LEN = 2018 := by
  decide

theorem hybrid_signature_len_eq :
    1 + P256_SIGNATURE_LEN + MLDSA65_SIGNATURE_LEN = HYBRID_SIGNATURE_LEN ∧
    HYBRID_SIGNATURE_LEN = 3374 := by
  decide

theorem hybrid_kem_ek_len_eq :
    1 + X25519_PUBLIC_KEY_LEN + MLKEM768_EK_LEN = HYBRID_KEM_EK_LEN ∧
    HYBRID_KEM_EK_LEN = 1217 := by
  decide

theorem hybrid_kem_ct_len_eq :
    1 + X25519_PUBLIC_KEY_LEN + MLKEM768_CT_LEN = HYBRID_KEM_CT_LEN ∧
    HYBRID_KEM_CT_LEN = 1121 := by
  decide

theorem hybrid_kem_sk_len_eq :
    32 + MLKEM768_SEED_LEN = HYBRID_KEM_SK_LEN ∧
    HYBRID_KEM_SK_LEN = 96 := by
  decide

/-! ## 2. Envelope Ceiling Hierarchy -/

theorem envelope_ceiling_hierarchy :
    MAX_CONTENT_BYTES < MAX_RELAY_BODY_BYTES ∧
    MAX_RELAY_BODY_BYTES < MAX_OFFLINE_PAYLOAD_BYTES ∧
    MAX_OFFLINE_PAYLOAD_BYTES < MAX_WS_FRAME_BYTES := by
  decide

theorem pairing_and_blob_ceilings_coherent :
    MAX_PAIRING_PREKEY_BYTES < MAX_PAIRING_KEY_BUNDLE_BYTES ∧
    MAX_PAIRING_KEY_BUNDLE_BYTES < MAX_RELAY_BODY_BYTES ∧
    MAX_VOICE_BLOB_BYTES < MAX_VOICE_STORE_BYTES ∧
    MAX_SYNC_BLOB_BYTES < MAX_SYNC_STORE_BYTES := by
  decide

/-- Worst-case ciphertext (`32_768 B bucket + 16 B tag`) encoded in base64url plus
    PQ ratchet header (`EK + CT` in base64url + JSON overhead) stays strictly inside `MAX_RELAY_BODY_BYTES`. -/
theorem worst_case_pq_envelope_fits_relay_body :
    b64UrlLen (32768 + AEAD_TAG_BYTES) + b64UrlLen HYBRID_KEM_EK_LEN +
      b64UrlLen HYBRID_KEM_CT_LEN + 512 < MAX_RELAY_BODY_BYTES := by
  decide

/-! ## 3. Padding Bucket Soundness & Minimality -/

theorem padding_buckets_nonempty_and_strictly_increasing :
    PADDING_BUCKETS = [256, 512, 1024, 2048, 4096, 8192, 16384, 32768] ∧
    256 < 512 ∧ 512 < 1024 ∧ 1024 < 2048 ∧ 2048 < 4096 ∧
    4096 < 8192 ∧ 8192 < 16384 ∧ 16384 < 32768 := by
  decide

private theorem find?_eq_some_spec {α : Type} (p : α → Bool) :
    ∀ (xs : List α) (b : α),
      xs.find? p = some b →
      b ∈ xs ∧ p b = true := by
  intro xs
  induction xs with
  | nil =>
      intro b h
      simp [List.find?] at h
  | cons x rest ih =>
      intro b h
      simp only [List.find?] at h
      cases hpx : p x with
      | true =>
          rw [hpx] at h
          injection h with hxb
          subst hxb
          exact ⟨List.Mem.head _, hpx⟩
      | false =>
          rw [hpx] at h
          have ⟨hmem, hpb⟩ := ih b h
          exact ⟨List.Mem.tail _ hmem, hpb⟩

private theorem find?_le_all_satisfying :
    ∀ (xs : List Nat) (required b : Nat),
      xs.Pairwise (· ≤ ·) →
      xs.find? (fun x => decide (required ≤ x)) = some b →
      ∀ b' ∈ xs, required ≤ b' → b ≤ b' := by
  intro xs
  induction xs with
  | nil =>
      intro _ _ _ h
      simp [List.find?] at h
  | cons x rest ih =>
      intro required b hpw hfind b' hb' hreq
      cases hpw with
      | cons hle hrest =>
          simp only [List.find?] at hfind
          by_cases hrx : required ≤ x
          · have hdec : decide (required ≤ x) = true := decide_eq_true hrx
            rw [hdec] at hfind
            injection hfind with hxb
            subst hxb
            cases hb' with
            | head => exact Nat.le_refl _
            | tail _ hmem => exact hle b' hmem
          · have hdec : decide (required ≤ x) = false := decide_eq_false hrx
            rw [hdec] at hfind
            cases hb' with
            | head => exact False.elim (hrx hreq)
            | tail _ hmem => exact ih required b hrest hfind b' hmem hreq

theorem padding_buckets_pairwise_le : PADDING_BUCKETS.Pairwise (· ≤ ·) := by
  decide

theorem selectBucket_exists_of_le_max (required : Nat) (h : required ≤ 32768) :
    ∃ b, selectBucket required = some b ∧ b ∈ PADDING_BUCKETS ∧ required ≤ b := by
  unfold selectBucket PADDING_BUCKETS
  by_cases h1 : required ≤ 256
  · exact ⟨256, by simp [List.find?, h1], by simp, h1⟩
  · by_cases h2 : required ≤ 512
    · exact ⟨512, by simp [List.find?, h1, h2], by simp, h2⟩
    · by_cases h3 : required ≤ 1024
      · exact ⟨1024, by simp [List.find?, h1, h2, h3], by simp, h3⟩
      · by_cases h4 : required ≤ 2048
        · exact ⟨2048, by simp [List.find?, h1, h2, h3, h4], by simp, h4⟩
        · by_cases h5 : required ≤ 4096
          · exact ⟨4096, by simp [List.find?, h1, h2, h3, h4, h5], by simp, h5⟩
          · by_cases h6 : required ≤ 8192
            · exact ⟨8192, by simp [List.find?, h1, h2, h3, h4, h5, h6], by simp, h6⟩
            · by_cases h7 : required ≤ 16384
              · exact ⟨16384, by simp [List.find?, h1, h2, h3, h4, h5, h6, h7], by simp, h7⟩
              · exact ⟨32768, by simp [List.find?, h1, h2, h3, h4, h5, h6, h7, h], by simp, h⟩

/-- Every payload up to `MAX_CONTENT_BYTES` (32,000 B) selects an authentic bucket in
    `PADDING_BUCKETS` that fits the full 27-byte plaintext header (and therefore strictly `≥ len + 4`). -/
theorem selectBucket_sound (len : Nat) (hlen : len ≤ MAX_CONTENT_BYTES) :
    ∃ b,
      selectBucketForPayload len = some b ∧
      b ∈ PADDING_BUCKETS ∧
      b ≥ len + PLAINTEXT_HEADER_BYTES ∧
      b ≥ len + 4 := by
  have hreq : len + PLAINTEXT_HEADER_BYTES ≤ 32768 := by
    unfold MAX_CONTENT_BYTES PLAINTEXT_HEADER_BYTES at *
    omega
  obtain ⟨b, hsel, hmem, hge⟩ := selectBucket_exists_of_le_max (len + PLAINTEXT_HEADER_BYTES) hreq
  refine ⟨b, hsel, hmem, hge, ?_⟩
  unfold PLAINTEXT_HEADER_BYTES at hge
  omega

/-- `selectBucket` always returns the minimal valid bucket in `PADDING_BUCKETS`. -/
theorem selectBucket_minimal (required b : Nat) (hsel : selectBucket required = some b) :
    b ∈ PADDING_BUCKETS ∧ required ≤ b ∧ ∀ b' ∈ PADDING_BUCKETS, required ≤ b' → b ≤ b' := by
  have ⟨hmem, hdec⟩ := find?_eq_some_spec (fun x => decide (required ≤ x)) PADDING_BUCKETS b hsel
  have hle : required ≤ b := of_decide_eq_true hdec
  have hmin := find?_le_all_satisfying PADDING_BUCKETS required b padding_buckets_pairwise_le hsel
  exact ⟨hmem, hle, hmin⟩

/-! ## 4. Strict Wire V5 & Suite 0x05 Gates -/

theorem wire_version_gate_strict (v : Nat) :
    validateWireVersion v = true ↔ v = WIRE_VERSION := by
  unfold validateWireVersion
  exact decide_eq_true_iff

theorem suite_v5_gate_strict (prefixByte : Nat) :
    validateSuitePrefix prefixByte = true ↔ prefixByte = CRYPTO_SUITE_V5 := by
  unfold validateSuitePrefix
  exact decide_eq_true_iff

end Tacitus.WireV5
