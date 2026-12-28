import Tacitus.Constants

/-!
# Tacitus Offline Queue Capacity, FIFO Ordering, TTL Expiry & Causal Drain Safety

Models the SQLite offline delivery queue (`backend/src/infrastructure/storage/sqlite/coda_offline.rs`)
for valid decoded frames with per-target, per-kind ceilings (`message`: 200, `control`: 64, `sync`: 200), monotonic row IDs,
TTL expiration (`expires_at <= now`), and the serialized per-peer client drain scheduler
(`frontend/src/application/listeners/sessioniSicureListeners.ts`).

Proves:
1. `queue_capacity_invariant`: Each target and kind count stays `≤ kind.cap` across all enqueue,
   drain, and batch-ack transitions.
2. `fifo_order_preserved`: Strictly ascending row IDs are preserved across enqueue, TTL purge,
   drain, and ack.
3. `expired_never_delivered`: No entry with `expiresAt ≤ now` is ever returned by `drain`.
4. `device_drain_exact`: A device sees exactly the unexpired shared or matching rows.
5. `causal_handshake_before_message_safety`: When `Confirm(sid)` is enqueued before
   `Ciphertext(sid, msgId)`, both are selected and there is no conflicting confirmation,
   the serialized scheduler processes the confirmation before the message.
-/

namespace Tacitus.OfflineQueue

open Tacitus.Constants

/-- Offline queue lane matching `QueueKind` in `coda_offline.rs`. -/
inductive QueueKind where
  | message
  | control
  | sync
  deriving DecidableEq, Repr

/-- Exact per-kind queue ceiling mirrored from `Constants.lean` / `coda_offline.rs`. -/
def QueueKind.cap : QueueKind → Nat
  | .message => MAX_OFFLINE_MESSAGES_PER_RECIPIENT
  | .control => MAX_OFFLINE_CONTROL_PER_RECIPIENT
  | .sync => MAX_OFFLINE_SYNC_PER_DEVICE

theorem queue_kind_caps_exact :
    QueueKind.message.cap = 200 ∧
    QueueKind.control.cap = 64 ∧
    QueueKind.sync.cap = 200 := by
  decide

/-- Queued frame classification for causal handshake-before-ciphertext drain verification. -/
inductive QueuedFrame where
  | handshakeConfirm (sid : Nat)
  | ciphertext (sid : Nat) (msgId : Nat)
  | otherControl
  deriving DecidableEq, Repr

/-- SQLite counts each kind separately for a given recipient and optional target device.
    The shared rows (`target_device_id IS NULL`) have their own capacity. -/
structure QueueLane where
  kind : QueueKind
  targetDeviceId : Option Nat
  deriving DecidableEq, Repr

/-- Single row in `offline_queue` ordered by autoincrement `id`. -/
structure QueueEntry where
  id : Nat
  lane : QueueLane
  payloadBytes : Nat
  createdAt : Nat
  expiresAt : Nat
  frame : QueuedFrame
  deriving DecidableEq, Repr

/-- One recipient, including all devices and shared rows in a single FIFO order. -/
structure OfflineQueueState where
  nextId : Nat
  entries : List QueueEntry
  deriving DecidableEq, Repr

def OfflineQueueState.empty : OfflineQueueState :=
  { nextId := 1, entries := [] }

/-- Removes all entries with `expiresAt ≤ now` (`DELETE FROM offline_queue WHERE expires_at <= ?now`). -/
def purgeExpired (entries : List QueueEntry) (now : Nat) : List QueueEntry :=
  entries.filter (fun e => decide (now < e.expiresAt))

/-- Counts active entries of the same kind for the same optional target. -/
def countLane (entries : List QueueEntry) (k : QueueLane) : Nat :=
  (entries.filter (fun e => decide (e.lane = k))).length

/-- Enqueues a payload respecting payload size ceiling, TTL purge, per-lane capacity, and FIFO ID order. -/
def enqueue (st : OfflineQueueState) (k : QueueLane) (payloadBytes : Nat) (now : Nat)
    (frame : QueuedFrame) : Option OfflineQueueState :=
  if payloadBytes > MAX_OFFLINE_PAYLOAD_BYTES then
    none
  else
    let alive := purgeExpired st.entries now
    if countLane alive k ≥ k.kind.cap then
      none
    else
      let entry : QueueEntry :=
        { id := st.nextId
          lane := k
          payloadBytes := payloadBytes
          createdAt := now
          expiresAt := now + OFFLINE_QUEUE_TTL_SECS
          frame := frame }
      some { nextId := st.nextId + 1, entries := alive ++ [entry] }

/-- With no device filter, SQLite selects all rows of the recipient. -/
def visibleTo (device : Option Nat) (entry : QueueEntry) : Bool :=
  match device with
  | none => true
  | some d => decide (entry.lane.targetDeviceId = none ∨ entry.lane.targetDeviceId = some d)

/-- Purge expired rows for the entire recipient. Select visible rows without removing unacked ones. -/
def drain (st : OfflineQueueState) (now : Nat) (device : Option Nat) :
    List QueueEntry × OfflineQueueState :=
  let alive := purgeExpired st.entries now
  (alive.filter (visibleTo device), { st with entries := alive })

/-- Deletes acknowledged IDs from the queue while preserving FIFO order of unacked entries. -/
def ackBatch (st : OfflineQueueState) (ackIds : List Nat) : OfflineQueueState :=
  { st with entries := st.entries.filter (fun e => !(ackIds.contains e.id)) }

/-- Strictly ascending `id` ordering predicate (`ORDER BY id ASC`). -/
def StrictlySortedIds (entries : List QueueEntry) : Prop :=
  entries.Pairwise (fun a b => a.id < b.id)

/-- Reachable queue transition relation. -/
inductive QueueStep : OfflineQueueState → OfflineQueueState → Prop where
  | enqueue {st st' : OfflineQueueState} (k : QueueLane) (sz now : Nat) (f : QueuedFrame) :
      enqueue st k sz now f = some st' → QueueStep st st'
  | drain (st : OfflineQueueState) (now : Nat) (device : Option Nat) :
      QueueStep st (drain st now device).2
  | ack (st : OfflineQueueState) (ids : List Nat) :
      QueueStep st (ackBatch st ids)

inductive QueueReach : OfflineQueueState → Prop where
  | init : QueueReach OfflineQueueState.empty
  | step {s₁ s₂ : OfflineQueueState} : QueueReach s₁ → QueueStep s₁ s₂ → QueueReach s₂

/-! ## Helper Lemmas -/

private theorem countLane_filter_le (xs : List QueueEntry) (p : QueueEntry → Bool) (k : QueueLane) :
    countLane (xs.filter p) k ≤ countLane xs k := by
  exact (List.Sublist.filter (fun e : QueueEntry => decide (e.lane = k)) List.filter_sublist).length_le

private theorem countLane_append_singleton (xs : List QueueEntry) (e : QueueEntry) (k : QueueLane) :
    countLane (xs ++ [e]) k = countLane xs k + (if e.lane = k then 1 else 0) := by
  unfold countLane
  rw [List.filter_append, List.length_append]
  by_cases h : e.lane = k
  · simp [h]
  · simp [h]

/-! ## Inductive Queue Invariant -/

structure QueueInv (st : OfflineQueueState) : Prop where
  capsRespected : ∀ k : QueueLane, countLane st.entries k ≤ k.kind.cap
  sortedIds : StrictlySortedIds st.entries
  idsLtNext : ∀ e ∈ st.entries, e.id < st.nextId
  payloadBounded : ∀ e ∈ st.entries, e.payloadBytes ≤ MAX_OFFLINE_PAYLOAD_BYTES

private theorem empty_queue_inv : QueueInv OfflineQueueState.empty := by
  refine ⟨?_, by simp [StrictlySortedIds, OfflineQueueState.empty], ?_, ?_⟩
  · intro k; simp [countLane, OfflineQueueState.empty]
  · intro e he; simp [OfflineQueueState.empty] at he
  · intro e he; simp [OfflineQueueState.empty] at he

private theorem queueStep_preserves_inv {s₁ s₂ : OfflineQueueState}
    (hInv : QueueInv s₁) (hStep : QueueStep s₁ s₂) : QueueInv s₂ := by
  cases hStep with
  | enqueue k sz now frame hEnq =>
      unfold enqueue at hEnq
      by_cases hBig : sz > MAX_OFFLINE_PAYLOAD_BYTES
      · simp [hBig] at hEnq
      · simp only [hBig, ↓reduceIte] at hEnq
        by_cases hFull : countLane (purgeExpired s₁.entries now) k ≥ k.kind.cap
        · simp [hFull] at hEnq
        · simp only [hFull, ↓reduceIte] at hEnq
          injection hEnq with hEq
          subst hEq
          have hAliveSorted : StrictlySortedIds (purgeExpired s₁.entries now) :=
            List.Pairwise.filter _ hInv.sortedIds
          have hAliveLt : ∀ e ∈ purgeExpired s₁.entries now, e.id < s₁.nextId :=
            fun e he => hInv.idsLtNext e (List.mem_filter.mp he).1
          refine ⟨?_, ?_, ?_, ?_⟩
          · intro k'
            dsimp only
            rw [countLane_append_singleton]
            by_cases hk : k = k'
            · subst hk
              simp only [↓reduceIte]
              omega
            · simp only [hk, ↓reduceIte, Nat.add_zero]
              exact Nat.le_trans (countLane_filter_le _ _ _) (hInv.capsRespected k')
          · apply List.pairwise_append.mpr
            exact ⟨hAliveSorted, by simp, by simpa using hAliveLt⟩
          · intro e he
            dsimp only at he ⊢
            rw [List.mem_append] at he
            cases he with
            | inl hl =>
                have hlt := hAliveLt e hl
                omega
            | inr hr =>
                simp only [List.mem_singleton] at hr
                subst hr
                dsimp only
                omega
          · intro e he
            dsimp only at he
            rw [List.mem_append] at he
            cases he with
            | inl hl => exact hInv.payloadBounded e (List.mem_filter.mp hl).1
            | inr hr =>
                simp only [List.mem_singleton] at hr
                subst hr
                dsimp only
                omega
  | drain now device =>
      refine ⟨?_, List.Pairwise.filter _ hInv.sortedIds, ?_, ?_⟩
      · intro k
        exact Nat.le_trans (countLane_filter_le _ _ _) (hInv.capsRespected k)
      · intro e he
        exact hInv.idsLtNext e (List.mem_filter.mp he).1
      · intro e he
        exact hInv.payloadBounded e (List.mem_filter.mp he).1
  | ack ids =>
      refine ⟨?_, List.Pairwise.filter _ hInv.sortedIds, ?_, ?_⟩
      · intro k
        exact Nat.le_trans (countLane_filter_le _ _ _) (hInv.capsRespected k)
      · intro e he
        exact hInv.idsLtNext e (List.mem_filter.mp he).1
      · intro e he
        exact hInv.payloadBounded e (List.mem_filter.mp he).1

theorem queueReach_inv {st : OfflineQueueState} (hReach : QueueReach st) : QueueInv st := by
  induction hReach with
  | init => exact empty_queue_inv
  | step _ hStep ih => exact queueStep_preserves_inv ih hStep

/-! ## Core Offline Queue Theorems -/

/-- 1. Every reachable offline queue respects the per-lane capacity ceilings (`message ≤ 200`,
    `control ≤ 64`, `sync ≤ 200`). -/
theorem queue_capacity_invariant {st : OfflineQueueState} (hReach : QueueReach st)
    (k : QueueLane) :
    countLane st.entries k ≤ k.kind.cap :=
  (queueReach_inv hReach).capsRespected k

/-- 2. Draining any reachable queue preserves strictly ascending FIFO row IDs (`ORDER BY id ASC`). -/
theorem fifo_order_preserved {st : OfflineQueueState} (hReach : QueueReach st) (now : Nat)
    (device : Option Nat) :
    StrictlySortedIds (drain st now device).1 ∧ StrictlySortedIds (drain st now device).2.entries := by
  have hSorted := List.Pairwise.filter (fun e => decide (now < e.expiresAt))
    (queueReach_inv hReach).sortedIds
  exact ⟨List.Pairwise.filter (visibleTo device) hSorted, hSorted⟩

/-- 3. Expired entries (`e.expiresAt ≤ now`) are NEVER delivered by `drain`. -/
theorem expired_never_delivered (st : OfflineQueueState) (now : Nat) (device : Option Nat)
    (e : QueueEntry)
    (hDeliv : e ∈ (drain st now device).1) :
    now < e.expiresAt ∧ ¬ (e.expiresAt ≤ now) := by
  have hFilt := (List.mem_filter.mp (List.mem_filter.mp hDeliv).1).2
  have hLt : now < e.expiresAt := of_decide_eq_true hFilt
  exact ⟨hLt, by omega⟩

/-- 4. A device receives exactly its own and shared live rows. All live rows remain until ack. -/
theorem device_drain_exact (st : OfflineQueueState) (now device : Nat) (e : QueueEntry) :
    (e ∈ (drain st now (some device)).1 ↔
      e ∈ st.entries ∧ now < e.expiresAt ∧
        (e.lane.targetDeviceId = none ∨ e.lane.targetDeviceId = some device)) ∧
    (e ∈ (drain st now (some device)).2.entries ↔ e ∈ st.entries ∧ now < e.expiresAt) := by
  simp [drain, visibleTo, purgeExpired, and_comm]

/-! ## 5. Serialized Per-Peer Client Drain Scheduler & Causal Safety -/

/-- Client-side per-peer state updated sequentially during offline queue drain. -/
structure ClientDrainState where
  readySession : Option Nat
  delivered : List (Nat × Nat)
  failedDecrypts : Nat
  deriving DecidableEq, Repr

/-- Executes a single drained frame in order (serialized per-peer scheduler). -/
def execFrame (cs : ClientDrainState) (f : QueuedFrame) : ClientDrainState :=
  match f with
  | .handshakeConfirm sid =>
      { cs with readySession := some sid }
  | .ciphertext sid mid =>
      if cs.readySession = some sid then
        { cs with delivered := cs.delivered ++ [(sid, mid)] }
      else
        { cs with failedDecrypts := cs.failedDecrypts + 1 }
  | .otherControl => cs

/-- Runs all drained frames strictly sequentially (`handshakeQueue` chain in `sessioniSicureListeners.ts`). -/
def drainSerialized (cs : ClientDrainState) (frames : List QueuedFrame) : ClientDrainState :=
  frames.foldl execFrame cs

/-- Predicate asserting no frame in `frames` overwrites `readySession` with a different session ID. -/
def NoConflictingConfirm (sid : Nat) (frames : List QueuedFrame) : Prop :=
  ∀ f ∈ frames, ∀ sid', f = .handshakeConfirm sid' → sid' = sid

private theorem drainSerialized_preserves_ready (sid : Nat) :
    ∀ (frames : List QueuedFrame) (cs : ClientDrainState),
      cs.readySession = some sid →
      NoConflictingConfirm sid frames →
      (drainSerialized cs frames).readySession = some sid ∧
      ∀ p ∈ cs.delivered, p ∈ (drainSerialized cs frames).delivered := by
  intro frames
  induction frames with
  | nil =>
      intro cs hReady _
      exact ⟨hReady, fun _ hp => hp⟩
  | cons f rest ih =>
      intro cs hReady hNoConf
      have hRestNoConf : NoConflictingConfirm sid rest :=
        fun g hg sid' hEq => hNoConf g (List.Mem.tail _ hg) sid' hEq
      have hStepReady : (execFrame cs f).readySession = some sid := by
        cases f with
        | handshakeConfirm sid' =>
            have hEq := hNoConf (.handshakeConfirm sid') (List.Mem.head _) sid' rfl
            simp [execFrame, hEq]
        | ciphertext sid' mid =>
            simp only [execFrame]
            split <;> exact hReady
        | otherControl =>
            simpa [execFrame] using hReady
      have hStepDeliv : ∀ p ∈ cs.delivered, p ∈ (execFrame cs f).delivered := by
        intro p hp
        cases f with
        | handshakeConfirm _ => simpa [execFrame] using hp
        | ciphertext sid' mid =>
            simp only [execFrame]
            split
            · exact List.mem_append.mpr (Or.inl hp)
            · exact hp
        | otherControl => simpa [execFrame] using hp
      have ⟨hEndReady, hEndDeliv⟩ := ih (execFrame cs f) hStepReady hRestNoConf
      exact ⟨hEndReady, fun p hp => hEndDeliv p (hStepDeliv p hp)⟩

/-- Helper lemma: in any strictly ID-sorted list containing `e1` and `e2` with `e1.id < e2.id`,
    `e1` strictly precedes `e2` in list order (`xs = pre ++ e1 :: mid ++ e2 :: post`). -/
private theorem sorted_lt_implies_precedes :
    ∀ {xs : List QueueEntry} {e1 e2 : QueueEntry},
      StrictlySortedIds xs →
      e1 ∈ xs →
      e2 ∈ xs →
      e1.id < e2.id →
      ∃ pre mid post, xs = pre ++ e1 :: mid ++ e2 :: post := by
  intro xs
  induction xs with
  | nil =>
      intro _ _ _ h1 _ _
      cases h1
  | cons x rest ih =>
      intro e1 e2 hSorted h1 h2 hlt
      cases hSorted with
      | cons hHead hTail =>
          cases h1 with
          | head =>
              cases h2 with
              | head => omega
              | tail _ h2Rest =>
                  obtain ⟨mid, post, hSplit⟩ := List.append_of_mem h2Rest
                  exact ⟨[], mid, post, by simp [hSplit]⟩
          | tail _ h1Rest =>
              cases h2 with
              | head =>
                  have hContra : x.id < e1.id := hHead e1 h1Rest
                  omega
              | tail _ h2Rest =>
                  obtain ⟨pre, mid, post, hSplit⟩ := ih hTail h1Rest h2Rest hlt
                  exact ⟨x :: pre, mid, post, by simp [hSplit]⟩

/-- 5. Causal handshake-before-message safety:
    If a reachable offline queue holds `Confirm(sid)` with `eConfirm.id < eCipher.id` before
    `Ciphertext(sid, msgId)` and both are selected at `now` (and no conflicting session confirm
    intervenes), then FIFO drain + serialized execution guarantees `Confirm(sid)` establishes
    `readySession = some sid` BEFORE `Ciphertext(sid, msgId)` executes, delivering `(sid, msgId)`
    with zero decryption failure at that step. -/
theorem causal_handshake_before_message_safety
    {st : OfflineQueueState} (hReach : QueueReach st)
    (device : Option Nat) (now sid msgId : Nat) (eConfirm eCipher : QueueEntry) (cs0 : ClientDrainState)
    (hConfMem : eConfirm ∈ (drain st now device).1)
    (hCiphMem : eCipher ∈ (drain st now device).1)
    (hConfFrame : eConfirm.frame = .handshakeConfirm sid)
    (hCiphFrame : eCipher.frame = .ciphertext sid msgId)
    (hOrder : eConfirm.id < eCipher.id)
    (hNoConf : NoConflictingConfirm sid ((drain st now device).1.map QueueEntry.frame)) :
    let final := drainSerialized cs0 ((drain st now device).1.map QueueEntry.frame)
    (sid, msgId) ∈ final.delivered ∧ final.readySession = some sid := by
  intro final
  have hSorted := (fifo_order_preserved hReach now device).1
  obtain ⟨pre, mid, post, hEqList⟩ := sorted_lt_implies_precedes hSorted hConfMem hCiphMem hOrder
  have hMapEq : (drain st now device).1.map QueueEntry.frame =
      pre.map QueueEntry.frame ++
      [.handshakeConfirm sid] ++
      mid.map QueueEntry.frame ++
      [.ciphertext sid msgId] ++
      post.map QueueEntry.frame := by
    rw [hEqList]
    simp [hConfFrame, hCiphFrame, List.append_assoc]
  have hNoConfMid : NoConflictingConfirm sid (mid.map QueueEntry.frame) := by
    intro f hf sid' hEq
    apply hNoConf f _ sid' hEq
    rw [hMapEq]
    simp [hf]
  have hNoConfPost : NoConflictingConfirm sid (post.map QueueEntry.frame) := by
    intro f hf sid' hEq
    apply hNoConf f _ sid' hEq
    rw [hMapEq]
    simp [hf]
  dsimp only [final, drainSerialized]
  rw [hMapEq]
  simp only [List.foldl_append, List.foldl_cons, List.foldl_nil]
  let csAfterPre := (pre.map QueueEntry.frame).foldl execFrame cs0
  have hReadyAfterConf : (execFrame csAfterPre (.handshakeConfirm sid)).readySession = some sid := rfl
  have ⟨hReadyAfterMid, _⟩ :=
    drainSerialized_preserves_ready sid (mid.map QueueEntry.frame)
      (execFrame csAfterPre (.handshakeConfirm sid)) hReadyAfterConf hNoConfMid
  let csBeforeCipher := (mid.map QueueEntry.frame).foldl execFrame
    (execFrame csAfterPre (.handshakeConfirm sid))
  have hBeforeReady : csBeforeCipher.readySession = some sid := hReadyAfterMid
  have hExecCipherReady : (execFrame csBeforeCipher (.ciphertext sid msgId)).readySession = some sid := by
    simp [execFrame, hBeforeReady]
  have hExecCipherDeliv : (sid, msgId) ∈ (execFrame csBeforeCipher (.ciphertext sid msgId)).delivered := by
    simp [execFrame, hBeforeReady]
  have ⟨hFinalReady, hFinalDeliv⟩ :=
    drainSerialized_preserves_ready sid (post.map QueueEntry.frame)
      (execFrame csBeforeCipher (.ciphertext sid msgId)) hExecCipherReady hNoConfPost
  exact ⟨hFinalDeliv (sid, msgId) hExecCipherDeliv, hFinalReady⟩

end Tacitus.OfflineQueue
