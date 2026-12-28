import Tacitus.Constants

/-!
# Tacitus Hybrid Logical Clock (HLC), Vector-Clock Idempotent Delta Sync, Pairing v3 & Device Revocation

Models:
1. Hybrid Logical Clock `(wallMs, logical, deviceId)` with strict total order and
   bounded remote clock drift (`MAX_HLC_DRIFT_MS`).
2. Single-delta application with a local clock sample. As in
   `frontend/src/domain/sincronizzazioneDispositivi.ts`, clamp the remote clock, reset its
   counter only if the wall time changes, then sort by HLC before trimming the log.
   The idempotency proof assumes an explicit per-origin maximum evicted sequence.
   The client infers its cutoff from the full log and vector clock. Equivalence of that
   inference and batched application to the single-delta model is outside this proof.
3. Pairing v3 SHA-256 commitment binding (`frontend/src/infrastructure/devices/pairingUri.ts`).
4. Monotonic device authorization & revocation (`backend/src/application/relay/stato/dispositivi.rs`),
   preventing lower-epoch device certificate rollback and lower-epoch revocations from evicting
   higher-epoch active devices or rolling back revocation epochs.

Proves:
1. `hlc_irrefl`, `hlc_asymm`, `hlc_trans`, `hlc_trichotomy` (strict total order!)
2. `hlc_local_advance_strictly_monotone`
3. `hlc_merge_bounded_drift` (and `hlc_merge_strictly_advances_local`)
4. `delta_apply_idempotent`, `delta_apply_inbound_wall_ms_clamped`, `delta_clamp_counter_at_drift_limit`,
   `delta_apply_preserves_hlc_order`, `delta_apply_accepts_out_of_order_above_eviction_floor`,
   `delta_apply_log_bounded`
5. `pairing_v3_commitment_binding`
6. `device_authorization_no_epoch_rollback`, `device_revocation_monotone`
-/

namespace Tacitus.PairingHlc

open Tacitus.Constants

/-- Maximum tolerated forward wall-clock skew for incoming remote HLC timestamps
    (5 minutes = 300,000 ms, matching `frontend/src/domain/sincronizzazioneDispositivi.ts`). -/
def MAX_HLC_DRIFT_MS : Nat := 300000

/-- Maximum retained entries in the bounded client sync delta log (`sincronizzazioneDispositivi.ts`). -/
def MAX_SYNC_LOG_ENTRIES : Nat := 500

/-! ## 1. Hybrid Logical Clock (`Hlc`) & Strict Total Order -/

/-- Hybrid Logical Clock timestamp `(wallMs, logical, deviceId)`. -/
structure Hlc where
  wallMs : Nat
  logical : Nat
  deviceId : Nat
  deriving DecidableEq, Repr

/-- Strict lexicographic order matching `confrontaHlc` in `sincronizzazioneDispositivi.ts`. -/
def hlcLt (a b : Hlc) : Prop :=
  a.wallMs < b.wallMs ∨
  (a.wallMs = b.wallMs ∧ (a.logical < b.logical ∨ (a.logical = b.logical ∧ a.deviceId < b.deviceId)))

instance (a b : Hlc) : Decidable (hlcLt a b) := by
  unfold hlcLt
  infer_instance

theorem hlc_irrefl (a : Hlc) : ¬ hlcLt a a := by
  unfold hlcLt
  omega

theorem hlc_asymm (a b : Hlc) (hab : hlcLt a b) : ¬ hlcLt b a := by
  unfold hlcLt at hab ⊢
  omega

theorem hlc_trans (a b c : Hlc) (hab : hlcLt a b) (hbc : hlcLt b c) : hlcLt a c := by
  unfold hlcLt at hab hbc ⊢
  omega

theorem hlc_trichotomy (a b : Hlc) : hlcLt a b ∨ a = b ∨ hlcLt b a := by
  cases a with
  | mk wa la da =>
      cases b with
      | mk wb lb db =>
          unfold hlcLt
          dsimp only
          by_cases hw : wa < wb
          · exact Or.inl (Or.inl hw)
          · by_cases hw' : wb < wa
            · exact Or.inr (Or.inr (Or.inl hw'))
            · have hweq : wa = wb := by omega
              subst hweq
              by_cases hl : la < lb
              · exact Or.inl (Or.inr ⟨rfl, Or.inl hl⟩)
              · by_cases hl' : lb < la
                · exact Or.inr (Or.inr (Or.inr ⟨rfl, Or.inl hl'⟩))
                · have hleq : la = lb := by omega
                  subst hleq
                  by_cases hd : da < db
                  · exact Or.inl (Or.inr ⟨rfl, Or.inr ⟨rfl, hd⟩⟩)
                  · by_cases hd' : db < da
                    · exact Or.inr (Or.inr (Or.inr ⟨rfl, Or.inr ⟨rfl, hd'⟩⟩))
                    · have hdeq : da = db := by omega
                      subst hdeq
                      exact Or.inr (Or.inl rfl)

/-- Local HLC advance matching `avanzaHlc`. -/
def hlcAdvance (cur : Hlc) (nowMs : Nat) (dev : Nat) : Hlc :=
  if nowMs > cur.wallMs then
    { wallMs := nowMs, logical := 0, deviceId := dev }
  else
    { wallMs := cur.wallMs, logical := cur.logical + 1, deviceId := dev }

/-- Local HLC advance is ALWAYS strictly monotone under `hlcLt`. -/
theorem hlc_local_advance_strictly_monotone (cur : Hlc) (nowMs dev : Nat) :
    hlcLt cur (hlcAdvance cur nowMs dev) := by
  unfold hlcAdvance hlcLt
  split <;> dsimp only <;> omega

/-- Clamps a remote peer's claimed wall-clock time within `[0, nowMs + MAX_HLC_DRIFT_MS]`. -/
def clampRemoteWall (remoteWall nowMs : Nat) : Nat :=
  min remoteWall (nowMs + MAX_HLC_DRIFT_MS)

/-- Incoming HLC shared by clock merge and delta application when a local time is supplied. -/
def clampRemoteHlc (remote : Hlc) (nowMs : Nat) : Hlc :=
  let wall := clampRemoteWall remote.wallMs nowMs
  { remote with wallMs := wall, logical := if wall = remote.wallMs then remote.logical else 0 }

/-- Merges a remote HLC with bounded drift clamping (`fondiHlc` in `sincronizzazioneDispositivi.ts`). -/
def hlcMerge (cur remote : Hlc) (nowMs dev : Nat) : Hlc :=
  let clamped := clampRemoteHlc remote nowMs
  let rWall := clamped.wallMs
  let maxWall := max (max nowMs cur.wallMs) rWall
  let remoteCounter := clamped.logical
  if maxWall = cur.wallMs ∧ maxWall = rWall then
    { wallMs := maxWall, logical := max cur.logical remoteCounter + 1, deviceId := dev }
  else if maxWall = cur.wallMs then
    { wallMs := maxWall, logical := cur.logical + 1, deviceId := dev }
  else if maxWall = rWall then
    { wallMs := maxWall, logical := remoteCounter + 1, deviceId := dev }
  else
    { wallMs := maxWall, logical := 0, deviceId := dev }

/-- Remote HLC merge is ALWAYS clamped within `MAX_HLC_DRIFT_MS` of local wall-clock time
    (whenever `cur` is itself within the drift bound, and in general `≤ max cur.wallMs (nowMs + MAX_HLC_DRIFT_MS)`). -/
theorem hlc_merge_bounded_drift (cur remote : Hlc) (nowMs dev : Nat) :
    (hlcMerge cur remote nowMs dev).wallMs ≤ max cur.wallMs (nowMs + MAX_HLC_DRIFT_MS) ∧
    (cur.wallMs ≤ nowMs + MAX_HLC_DRIFT_MS →
      (hlcMerge cur remote nowMs dev).wallMs ≤ nowMs + MAX_HLC_DRIFT_MS) := by
  unfold hlcMerge clampRemoteHlc clampRemoteWall
  dsimp only
  split
  · dsimp only; omega
  · split
    · dsimp only; omega
    · split
      · dsimp only; omega
      · dsimp only; omega

/-- Merging any remote HLC also strictly advances the local HLC under `hlcLt`. -/
theorem hlc_merge_strictly_advances_local (cur remote : Hlc) (nowMs dev : Nat) :
    hlcLt cur (hlcMerge cur remote nowMs dev) := by
  unfold hlcMerge clampRemoteHlc clampRemoteWall hlcLt
  dsimp only
  split
  · dsimp only; omega
  · split
    · dsimp only; omega
    · split
      · dsimp only; omega
      · dsimp only; omega

/-! ## 2. Eviction-Floor Gated, Drift-Clamped, Idempotent Delta Application -/

/-- A single multi-device CRDT delta log entry. -/
structure DeltaEntry where
  origin : Nat
  seq : Nat
  hlc : Hlc
  deriving DecidableEq, Repr

/-- Stable ordering by the adjusted HLC, matching `confrontaHlc` on a device ID order embedding. -/
def deltaHlcLe (a b : DeltaEntry) : Bool :=
  decide (¬ hlcLt b.hlc a.hlc)

/-- Local sync state tracking:
    - `vectorClock`: highest seen `seq` per origin device (for peer gap detection),
    - `evictedFloor`: highest evicted `seq` per origin device (monotonic floor; entries with
      `seq ≤ evictedFloor[origin]` were already applied and evicted from the bounded log),
    - `log`: bounded retained delta log (`≤ MAX_SYNC_LOG_ENTRIES`),
    - `appliedCount`: total distinct deltas applied. -/
structure SyncLogState where
  vectorClock : Nat → Nat
  evictedFloor : Nat → Nat
  log : List DeltaEntry
  appliedCount : Nat

/-- Models `clampEntryHlc` for inbound deltas with a local clock sample. -/
def clampDeltaEntry (entry : DeltaEntry) (nowMs : Nat) : DeltaEntry :=
  { entry with hlc := clampRemoteHlc entry.hlc nowMs }

/-- At the drift limit the entire HLC survives. Beyond it, the logical counter starts at zero
    on the adjusted wall clock, preserving the origin, sequence and device. -/
theorem delta_clamp_counter_at_drift_limit (entry : DeltaEntry) (nowMs : Nat) :
    (entry.hlc.wallMs ≤ nowMs + MAX_HLC_DRIFT_MS → clampDeltaEntry entry nowMs = entry) ∧
    (nowMs + MAX_HLC_DRIFT_MS < entry.hlc.wallMs →
      clampDeltaEntry entry nowMs =
        { entry with hlc := { entry.hlc with wallMs := nowMs + MAX_HLC_DRIFT_MS, logical := 0 } }) := by
  constructor
  · intro h
    simp [clampDeltaEntry, clampRemoteHlc, clampRemoteWall, Nat.min_eq_left h]
  · intro h
    simp [clampDeltaEntry, clampRemoteHlc, clampRemoteWall, Nat.min_eq_right (Nat.le_of_lt h),
      Nat.ne_of_lt h]

/-- Computes the maximum `seq` for `origin` across a list of evicted delta entries, starting at `base`. -/
def maxSeqForOriginAux (origin : Nat) : Nat → List DeltaEntry → Nat
  | acc, [] => acc
  | acc, e :: rest =>
      let acc' := if e.origin = origin then max acc e.seq else acc
      maxSeqForOriginAux origin acc' rest

private theorem maxSeqForOriginAux_ge_base (origin : Nat) :
    ∀ (base : Nat) (xs : List DeltaEntry), base ≤ maxSeqForOriginAux origin base xs := by
  intro base xs
  induction xs generalizing base with
  | nil => exact Nat.le_refl _
  | cons e rest ih =>
      simp only [maxSeqForOriginAux]
      have hStep : base ≤ (if e.origin = origin then max base e.seq else base) := by
        split
        · exact Nat.le_max_left _ _
        · exact Nat.le_refl _
      exact Nat.le_trans hStep (ih _)

private theorem maxSeqForOriginAux_ge_mem (origin : Nat) :
    ∀ (base : Nat) (xs : List DeltaEntry) (e : DeltaEntry),
      e ∈ xs → e.origin = origin → e.seq ≤ maxSeqForOriginAux origin base xs := by
  intro base xs
  induction xs generalizing base with
  | nil =>
      intro e he
      cases he
  | cons hd tl ih =>
      intro e he hOrig
      simp only [maxSeqForOriginAux]
      simp only [List.mem_cons] at he
      cases he with
      | inl hEq =>
          subst hEq
          simp only [hOrig, ↓reduceIte]
          exact Nat.le_trans (Nat.le_max_right base e.seq) (maxSeqForOriginAux_ge_base origin _ tl)
      | inr hTail =>
          exact ih _ e hTail hOrig

/-- Applies a remote delta entry guarded by the monotonic eviction floor + retained-log dedup,
    while clamping inbound `entry.hlc.wallMs` to `min entry.hlc.wallMs (nowMs + MAX_HLC_DRIFT_MS)`:
    - `entry.seq ≤ st.evictedFloor entry.origin` is ALWAYS a no-op (even after log eviction).
    - `(entry.origin, entry.seq)` already present in `st.log` is ALWAYS a no-op.
    - Out-of-order entries with `st.evictedFloor entry.origin < entry.seq` (even if `< vectorClock[origin]`)
      are accepted when absent from `st.log`. -/
def applyDelta (st : SyncLogState) (entry : DeltaEntry) (nowMs : Nat) : SyncLogState :=
  if entry.seq ≤ st.evictedFloor entry.origin then
    st
  else if st.log.any (fun e => e.origin == entry.origin && e.seq == entry.seq) then
    st
  else
    let clamped := clampDeltaEntry entry nowMs
    let ordered := (st.log ++ [clamped]).mergeSort deltaHlcLe
    let dropCount := ordered.length - MAX_SYNC_LOG_ENTRIES
    let evicted := ordered.take dropCount
    let trimmed := ordered.drop dropCount
    { vectorClock := fun dev =>
        if dev = entry.origin then max (st.vectorClock dev) entry.seq else st.vectorClock dev
      evictedFloor := fun dev => maxSeqForOriginAux dev (st.evictedFloor dev) evicted
      log := trimmed
      appliedCount := st.appliedCount + 1 }

/-- Idempotency and eviction-floor monotonicity of `applyDelta`:
    1. Any delta at or below `evictedFloor[origin]` is never re-applied (even after eviction);
    2. Any delta already retained in `log` is never re-applied;
    3. Applying any delta twice (at arbitrary `nowMs`, `nowMs2`) is strictly idempotent;
    4. `evictedFloor` is monotonically non-decreasing for every origin device. -/
theorem delta_apply_idempotent (st : SyncLogState) (entry : DeltaEntry) (nowMs nowMs2 : Nat) :
    (entry.seq ≤ st.evictedFloor entry.origin → applyDelta st entry nowMs = st) ∧
    (st.log.any (fun e => e.origin == entry.origin && e.seq == entry.seq) = true →
      applyDelta st entry nowMs = st) ∧
    applyDelta (applyDelta st entry nowMs) entry nowMs2 = applyDelta st entry nowMs ∧
    (∀ d, st.evictedFloor d ≤ (applyDelta st entry nowMs).evictedFloor d) := by
  refine ⟨?_, ?_, ?_, ?_⟩
  · intro hLe
    simp [applyDelta, hLe]
  · intro hAny
    unfold applyDelta
    by_cases hLe : entry.seq ≤ st.evictedFloor entry.origin
    · simp [hLe]
    · simp [hLe, hAny]
  · unfold applyDelta
    by_cases hLe : entry.seq ≤ st.evictedFloor entry.origin
    · simp [hLe]
    · by_cases hAny : st.log.any (fun e => e.origin == entry.origin && e.seq == entry.seq) = true
      · simp [hLe, hAny]
      · simp only [hLe, hAny, ↓reduceIte, Bool.false_eq_true]
        let clamped := clampDeltaEntry entry nowMs
        let ordered := (st.log ++ [clamped]).mergeSort deltaHlcLe
        let dropCount := ordered.length - MAX_SYNC_LOG_ENTRIES
        have hInApp : clamped ∈ ordered :=
          List.mem_mergeSort.mpr (List.mem_append_right st.log (List.Mem.head []))
        have hSplit : ordered.take dropCount ++ ordered.drop dropCount = ordered :=
          List.take_append_drop dropCount ordered
        rw [← hSplit, List.mem_append] at hInApp
        cases hInApp with
        | inl hInEvicted =>
            have hFloor : entry.seq ≤ maxSeqForOriginAux entry.origin (st.evictedFloor entry.origin)
                (ordered.take dropCount) :=
              maxSeqForOriginAux_ge_mem entry.origin (st.evictedFloor entry.origin)
                (ordered.take dropCount) clamped hInEvicted rfl
            change (if entry.seq ≤ maxSeqForOriginAux entry.origin (st.evictedFloor entry.origin)
                (ordered.take dropCount) then _ else _) = _
            simp only [hFloor, ↓reduceIte]
        | inr hInTrimmed =>
            have hAnyNew : (ordered.drop dropCount).any
                (fun e => e.origin == entry.origin && e.seq == entry.seq) = true :=
              List.any_eq_true.mpr ⟨clamped, hInTrimmed, by simp [clamped, clampDeltaEntry]⟩
            change (if entry.seq ≤ maxSeqForOriginAux entry.origin (st.evictedFloor entry.origin)
                (ordered.take dropCount) then _ else
              if (ordered.drop dropCount).any
                (fun e => e.origin == entry.origin && e.seq == entry.seq) then _ else _) = _
            by_cases hFloor :
                entry.seq ≤ maxSeqForOriginAux entry.origin (st.evictedFloor entry.origin)
                  (ordered.take dropCount)
            · simp only [hFloor, ↓reduceIte]
            · simp only [hFloor, hAnyNew, ↓reduceIte]
  · intro d
    unfold applyDelta
    by_cases hLe : entry.seq ≤ st.evictedFloor entry.origin
    · simp [hLe]
    · by_cases hAny : st.log.any (fun e => e.origin == entry.origin && e.seq == entry.seq) = true
      · simp [hLe, hAny]
      · simp only [hLe, hAny, ↓reduceIte, Bool.false_eq_true]
        exact maxSeqForOriginAux_ge_base d (st.evictedFloor d) _

/-- Inbound `wallMs` drift clamping: every newly inserted delta entry has its `hlc.wallMs` clamped
    to `min entry.hlc.wallMs (nowMs + MAX_HLC_DRIFT_MS) ≤ nowMs + MAX_HLC_DRIFT_MS`, preserving any
    upper bound `bound ≥ nowMs + MAX_HLC_DRIFT_MS` across the entire retained log. -/
theorem delta_apply_inbound_wall_ms_clamped (st : SyncLogState) (entry : DeltaEntry)
    (nowMs bound : Nat)
    (hLog : ∀ e ∈ st.log, e.hlc.wallMs ≤ bound)
    (hNow : nowMs + MAX_HLC_DRIFT_MS ≤ bound) :
    (clampDeltaEntry entry nowMs).hlc.wallMs ≤ nowMs + MAX_HLC_DRIFT_MS ∧
    ∀ e ∈ (applyDelta st entry nowMs).log, e.hlc.wallMs ≤ bound := by
  constructor
  · simp only [clampDeltaEntry, clampRemoteHlc, clampRemoteWall]
    omega
  · intro e he
    unfold applyDelta at he
    by_cases hLe : entry.seq ≤ st.evictedFloor entry.origin
    · simp only [hLe, ↓reduceIte] at he
      exact hLog e he
    · by_cases hAny : st.log.any (fun x => x.origin == entry.origin && x.seq == entry.seq) = true
      · simp only [hLe, hAny, ↓reduceIte] at he
        exact hLog e he
      · simp only [hLe, hAny, ↓reduceIte, Bool.false_eq_true] at he
        have hMemApp : e ∈ st.log ++ [clampDeltaEntry entry nowMs] :=
          List.mem_mergeSort.mp (List.mem_of_mem_drop he)
        rw [List.mem_append] at hMemApp
        cases hMemApp with
        | inl hOld => exact hLog e hOld
        | inr hSing =>
            simp only [List.mem_singleton] at hSing
            subst hSing
            simp only [clampDeltaEntry, clampRemoteHlc, clampRemoteWall]
            omega

/-- Sorting the adjusted entries before eviction retains the newest HLC suffix. -/
theorem delta_apply_preserves_hlc_order (st : SyncLogState) (entry : DeltaEntry) (nowMs : Nat)
    (hSorted : st.log.Pairwise (fun a b => deltaHlcLe a b)) :
    (applyDelta st entry nowMs).log.Pairwise (fun a b => deltaHlcLe a b) := by
  unfold applyDelta
  split
  · exact hSorted
  split
  · exact hSorted
  apply List.Pairwise.drop
  apply List.pairwise_mergeSort
  · intro a b c
    simp only [deltaHlcLe, decide_eq_true_eq]
    unfold hlcLt
    omega
  · intro a b
    simp only [deltaHlcLe, Bool.or_eq_true, decide_eq_true_eq]
    unfold hlcLt
    omega

/-- Out-of-order acceptance above the eviction floor: an unseen delta with
    `st.evictedFloor entry.origin < entry.seq` is accepted even when `entry.seq < st.vectorClock entry.origin`. -/
theorem delta_apply_accepts_out_of_order_above_eviction_floor (st : SyncLogState)
    (entry : DeltaEntry) (nowMs : Nat)
    (hAboveFloor : st.evictedFloor entry.origin < entry.seq)
    (hNotInLog : st.log.any (fun e => e.origin == entry.origin && e.seq == entry.seq) = false) :
    (applyDelta st entry nowMs).appliedCount = st.appliedCount + 1 := by
  unfold applyDelta
  have hNotLe : ¬ entry.seq ≤ st.evictedFloor entry.origin := by omega
  simp [hNotLe, hNotInLog]

/-- Retained sync log size remains bounded by `MAX_SYNC_LOG_ENTRIES`. -/
theorem delta_apply_log_bounded (st : SyncLogState) (entry : DeltaEntry) (nowMs : Nat)
    (hLen : st.log.length ≤ MAX_SYNC_LOG_ENTRIES) :
    (applyDelta st entry nowMs).log.length ≤ MAX_SYNC_LOG_ENTRIES := by
  unfold applyDelta
  by_cases hLe : entry.seq ≤ st.evictedFloor entry.origin
  · simp [hLe, hLen]
  · by_cases hAny : st.log.any (fun e => e.origin == entry.origin && e.seq == entry.seq) = true
    · simp [hLe, hAny, hLen]
    · simp only [hLe, hAny, ↓reduceIte, Bool.false_eq_true]
      rw [List.length_drop]
      omega

/-! ## 3. Pairing v3 SHA-256 Commitment Binding -/

/-- Pairing v3 pre-key bundle published to the relay and fetched by the primary device. -/
structure PairingBundleV3 where
  version : Nat
  tacitusId : Nat
  deviceId : Nat
  devicePublicKey : Nat
  ephKemEk : Nat
  deriving DecidableEq, Repr

/-- Commitment check performed by the primary device before sealing the Suite `0x05` key bundle
    (`frontend/src/application/hooks/useDispositivi.ts`). -/
def verifyPairingV3 (sha256 : PairingBundleV3 → Nat) (qrCommitment : Nat)
    (fetched : PairingBundleV3) : Prop :=
  fetched.version = 3 ∧ sha256 fetched = qrCommitment

/-- Under SHA-256 collision resistance (injectivity of `sha256` on serialized bundles),
    a fetched bundle matching the out-of-band QR commitment `sha256 authentic` is guaranteed
    to equal `authentic` in every field (no MITM substitution of `devicePublicKey` or `ephKemEk`). -/
theorem pairing_v3_commitment_binding
    (sha256 : PairingBundleV3 → Nat)
    (hCollisionResistant : ∀ b₁ b₂, sha256 b₁ = sha256 b₂ → b₁ = b₂)
    (authentic fetched : PairingBundleV3)
    (hVerify : verifyPairingV3 sha256 (sha256 authentic) fetched) :
    fetched = authentic ∧
    fetched.devicePublicKey = authentic.devicePublicKey ∧
    fetched.ephKemEk = authentic.ephKemEk ∧
    fetched.tacitusId = authentic.tacitusId ∧
    fetched.deviceId = authentic.deviceId := by
  have hEq : fetched = authentic := hCollisionResistant fetched authentic hVerify.2
  subst hEq
  exact ⟨rfl, rfl, rfl, rfl, rfl⟩

/-! ## 4. Monotonic Multi-Device Revocation -/

/-- Relay device registry tracking active authorized device epochs and monotonic revocation epochs. -/
structure DeviceRegistry where
  active : Nat → Option Nat
  revoked : Nat → Option Nat

/-- Authorizes a device at `epoch` only if `epoch > 0`, strictly greater than any recorded
    revocation (`revE < epoch`), and never rolling back an active device's epoch (`activeE ≤ epoch`). -/
def authorizeDevice (reg : DeviceRegistry) (dev epoch : Nat) : Option DeviceRegistry :=
  if epoch = 0 then
    none
  else
    let blockedByRev :=
      match reg.revoked dev with
      | some revE => decide (revE ≥ epoch)
      | none => false
    let rollbackActive :=
      match reg.active dev with
      | some activeE => decide (activeE > epoch)
      | none => false
    if blockedByRev || rollbackActive then
      none
    else
      some { reg with active := fun d => if d = dev then some epoch else reg.active d }

/-- Replaying a lower-epoch device certificate (`epoch < activeE`) against an active device
    is ALWAYS rejected (`none`), preventing epoch/public-key rollback and stale-revocation eviction. -/
theorem device_authorization_no_epoch_rollback (reg : DeviceRegistry) (dev activeE epoch : Nat)
    (hAct : reg.active dev = some activeE) (hLt : epoch < activeE) :
    authorizeDevice reg dev epoch = none := by
  unfold authorizeDevice
  by_cases hZero : epoch = 0
  · simp [hZero]
  · simp [hZero, hAct, hLt]

/-- Revokes `target` at `epoch`.
    CRITICAL MONOTONICITY RULES:
    - Rejects `epoch = 0`;
    - Rejects any lower-epoch revocation against a higher-epoch active device (`epoch < activeE`);
    - Never rolls back an already recorded higher revocation epoch (`max oldRev epoch`). -/
def revokeDevice (reg : DeviceRegistry) (target epoch : Nat) : Option DeviceRegistry :=
  if epoch = 0 then
    none
  else
    let staleAgainstActive :=
      match reg.active target with
      | some activeE => decide (epoch < activeE)
      | none => false
    if staleAgainstActive then
      none
    else
      let nextRev :=
        match reg.revoked target with
        | some oldRev => max oldRev epoch
        | none => epoch
      some
        { active := fun d => if d = target then none else reg.active d
          revoked := fun d => if d = target then some nextRev else reg.revoked d }

/-- Monotonicity of multi-device revocation:
    1. A lower-epoch revocation (`epoch < activeE`) is ALWAYS rejected (`none`), preserving the active device;
    2. A valid revocation never rolls back any revocation epoch (`oldRev ≤ newRev`) and removes `target`
       from `active`;
    3. After revocation at `revE`, any re-authorization at `newEpoch ≤ revE` is rejected. -/
theorem device_revocation_monotone (reg : DeviceRegistry) (target epoch : Nat) :
    (∀ activeE, reg.active target = some activeE → epoch < activeE →
      revokeDevice reg target epoch = none) ∧
    (∀ reg', revokeDevice reg target epoch = some reg' →
      reg'.active target = none ∧
      (∀ d oldRev, reg.revoked d = some oldRev →
        ∃ newRev, reg'.revoked d = some newRev ∧ oldRev ≤ newRev) ∧
      (∀ newEpoch, newEpoch ≤ epoch → authorizeDevice reg' target newEpoch = none)) := by
  refine ⟨?_, ?_⟩
  · intro activeE hAct hLt
    unfold revokeDevice
    by_cases hZero : epoch = 0
    · simp [hZero]
    · simp [hZero, hAct, hLt]
  · intro reg' hRev
    unfold revokeDevice at hRev
    by_cases hZero : epoch = 0
    · simp [hZero] at hRev
    · simp only [hZero, ↓reduceIte] at hRev
      by_cases hStale : (match reg.active target with | some activeE => decide (epoch < activeE) | none => false) = true
      · simp [hStale] at hRev
      · simp only [hStale] at hRev
        injection hRev with hEq
        subst hEq
        refine ⟨by simp, ?_, ?_⟩
        · intro d oldRev hOld
          dsimp only
          by_cases hd : d = target
          · subst hd
            simp only [↓reduceIte, hOld]
            exact ⟨max oldRev epoch, rfl, Nat.le_max_left _ _⟩
          · simp only [hd, ↓reduceIte]
            exact ⟨oldRev, hOld, Nat.le_refl _⟩
        · intro newEpoch hLe
          unfold authorizeDevice
          by_cases hNewZero : newEpoch = 0
          · simp [hNewZero]
          · simp only [hNewZero, ↓reduceIte]
            cases hOldRev : reg.revoked target with
            | none =>
                have hGe : epoch ≥ newEpoch := hLe
                simp [hGe]
            | some oldRev =>
                have hGe : max oldRev epoch ≥ newEpoch := Nat.le_trans hLe (Nat.le_max_right _ _)
                simp [hGe]

end Tacitus.PairingHlc
