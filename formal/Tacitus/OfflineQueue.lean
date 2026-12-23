import Tacitus.Constants

/-!
# Tacitus Offline Queue Capacity, FIFO Ordering, TTL Expiry & Causal Drain Safety

Models the SQLite offline delivery queue (`backend/src/infrastructure/storage/sqlite/coda_offline.rs`)
with per-kind ceilings (`message`: 200, `control`: 64, `sync`: 200), monotonic row IDs,
TTL expiration (`expires_at <= now`), and the serialized per-peer client drain scheduler
(`frontend/src/application/listeners/sessioniSicureListeners.ts`).

Proves:
1. `queue_capacity_invariant`: Every `QueueKind` count stays `≤ kind.cap` across all enqueue,
   drain, and batch-ack transitions.
2. `fifo_order_preserved`: Strictly ascending row IDs are preserved across enqueue, TTL purge,
   drain, and ack.
3. `expired_never_delivered`: No entry with `expiresAt ≤ now` is ever returned by `drain`.
4. `causal_handshake_before_message_safety`: When `Confirm(sid)` is enqueued before
   `Ciphertext(sid, msgId)` and neither is expired, FIFO drain + serialized execution guarantees
   `Confirm(sid)` executes before `Ciphertext(sid, msgId)` so the message decrypts cleanly.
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

/-- Single row in `offline_queue` ordered by autoincrement `id`. -/
structure QueueEntry where
  id : Nat
  kind : QueueKind
  payloadBytes : Nat
  createdAt : Nat
  expiresAt : Nat
  frame : QueuedFrame
  deriving DecidableEq, Repr

/-- Per-recipient/device offline queue state. -/
structure OfflineQueueState where
  nextId : Nat
  entries : List QueueEntry
  deriving DecidableEq, Repr

def OfflineQueueState.empty : OfflineQueueState :=
  { nextId := 1, entries := [] }

/-- Removes all entries with `expiresAt ≤ now` (`DELETE FROM offline_queue WHERE expires_at <= ?now`). -/
def purgeExpired (entries : List QueueEntry) (now : Nat) : List QueueEntry :=
  entries.filter (fun e => decide (now < e.expiresAt))

/-- Counts active entries of a specific `QueueKind`. -/
def countKind (entries : List QueueEntry) (k : QueueKind) : Nat :=
  (entries.filter (fun e => decide (e.kind = k))).length

/-- Enqueues a payload respecting payload size ceiling, TTL purge, per-kind capacity, and FIFO ID order. -/
def enqueue (st : OfflineQueueState) (k : QueueKind) (payloadBytes : Nat) (now : Nat)
    (frame : QueuedFrame) : Option OfflineQueueState :=
  if payloadBytes > MAX_OFFLINE_PAYLOAD_BYTES then
    none
  else
    let alive := purgeExpired st.entries now
    if countKind alive k ≥ k.cap then
      none
    else
      let entry : QueueEntry :=
        { id := st.nextId
          kind := k
          payloadBytes := payloadBytes
          createdAt := now
          expiresAt := now + OFFLINE_QUEUE_TTL_SECS
          frame := frame }
      some { nextId := st.nextId + 1, entries := alive ++ [entry] }

/-- Purges expired items and returns remaining items in ascending FIFO ID order. -/
def drain (st : OfflineQueueState) (now : Nat) : List QueueEntry × OfflineQueueState :=
  let alive := purgeExpired st.entries now
  (alive, { st with entries := alive })

/-- Deletes acknowledged IDs from the queue while preserving FIFO order of unacked entries. -/
def ackBatch (st : OfflineQueueState) (ackIds : List Nat) : OfflineQueueState :=
  { st with entries := st.entries.filter (fun e => !(ackIds.contains e.id)) }

/-- Strictly ascending `id` ordering predicate (`ORDER BY id ASC`). -/
def StrictlySortedIds (entries : List QueueEntry) : Prop :=
  entries.Pairwise (fun a b => a.id < b.id)

/-- Reachable queue transition relation. -/
inductive QueueStep : OfflineQueueState → OfflineQueueState → Prop where
  | enqueue {st st' : OfflineQueueState} (k : QueueKind) (sz now : Nat) (f : QueuedFrame) :
      enqueue st k sz now f = some st' → QueueStep st st'
  | drain (st : OfflineQueueState) (now : Nat) :
      QueueStep st (drain st now).2
  | ack (st : OfflineQueueState) (ids : List Nat) :
      QueueStep st (ackBatch st ids)

inductive QueueReach : OfflineQueueState → Prop where
  | init : QueueReach OfflineQueueState.empty
  | step {s₁ s₂ : OfflineQueueState} : QueueReach s₁ → QueueStep s₁ s₂ → QueueReach s₂

/-! ## Helper Lemmas -/

private theorem filter_preserves_pairwise {α : Type} {R : α → α → Prop} (p : α → Bool) :
    ∀ {xs : List α}, xs.Pairwise R → (xs.filter p).Pairwise R := by
  intro xs hpw
  induction hpw with
  | nil => simp
  | cons hhead htail ih =>
      rename_i a l
      simp only [List.filter_cons]
      split
      · apply List.Pairwise.cons
        · intro b hb
          exact hhead b (List.mem_filter.mp hb).1
        · exact ih
      · exact ih

private theorem append_singleton_pairwise {α : Type} {R : α → α → Prop}
    {xs : List α} {x : α} (hpw : xs.Pairwise R) (hAll : ∀ a ∈ xs, R a x) :
    (xs ++ [x]).Pairwise R := by
  induction hpw with
  | nil => simp
  | cons hhead htail ih =>
      rename_i a l
      simp only [List.cons_append]
      apply List.Pairwise.cons
      · intro b hb
        rw [List.mem_append] at hb
        cases hb with
        | inl hl => exact hhead b hl
        | inr hr =>
            simp only [List.mem_singleton] at hr
            subst hr
            exact hAll a (List.Mem.head _)
      · exact ih (fun y hy => hAll y (List.Mem.tail _ hy))

private theorem countKind_filter_le (xs : List QueueEntry) (p : QueueEntry → Bool) (k : QueueKind) :
    countKind (xs.filter p) k ≤ countKind xs k := by
  unfold countKind
  induction xs with
  | nil => simp
  | cons x rest ih =>
      simp only [List.filter_cons]
      by_cases hpx : p x = true
      · simp only [hpx, ↓reduceIte, List.filter_cons]
        cases decide (x.kind = k) <;> simp only [↓reduceIte, Bool.false_eq_true, List.length_cons] <;> omega
      · have hpxF : p x = false := Bool.eq_false_iff.mpr hpx
        simp only [hpxF, Bool.false_eq_true, ↓reduceIte]
        cases decide (x.kind = k) <;> simp only [↓reduceIte, Bool.false_eq_true, List.length_cons] <;> omega

private theorem countKind_append_singleton (xs : List QueueEntry) (e : QueueEntry) (k : QueueKind) :
    countKind (xs ++ [e]) k = countKind xs k + (if e.kind = k then 1 else 0) := by
  unfold countKind
  rw [List.filter_append, List.length_append]
  by_cases h : e.kind = k
  · simp [h]
  · simp [h]

/-! ## Inductive Queue Invariant -/

structure QueueInv (st : OfflineQueueState) : Prop where
  capsRespected : ∀ k : QueueKind, countKind st.entries k ≤ k.cap
  sortedIds : StrictlySortedIds st.entries
  idsLtNext : ∀ e ∈ st.entries, e.id < st.nextId
  payloadBounded : ∀ e ∈ st.entries, e.payloadBytes ≤ MAX_OFFLINE_PAYLOAD_BYTES

private theorem empty_queue_inv : QueueInv OfflineQueueState.empty := by
  refine ⟨?_, by simp [StrictlySortedIds, OfflineQueueState.empty], ?_, ?_⟩
  · intro k; simp [countKind, OfflineQueueState.empty]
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
        by_cases hFull : countKind (purgeExpired s₁.entries now) k ≥ k.cap
        · simp [hFull] at hEnq
        · simp only [hFull, ↓reduceIte] at hEnq
          injection hEnq with hEq
          subst hEq
          have hAliveSorted : StrictlySortedIds (purgeExpired s₁.entries now) :=
            filter_preserves_pairwise _ hInv.sortedIds
          have hAliveLt : ∀ e ∈ purgeExpired s₁.entries now, e.id < s₁.nextId :=
            fun e he => hInv.idsLtNext e (List.mem_filter.mp he).1
          refine ⟨?_, ?_, ?_, ?_⟩
          · intro k'
            dsimp only
            rw [countKind_append_singleton]
            by_cases hk : k = k'
            · subst hk
              simp only [↓reduceIte]
              omega
            · simp only [hk, ↓reduceIte, Nat.add_zero]
              exact Nat.le_trans (countKind_filter_le _ _ _) (hInv.capsRespected k')
          · exact append_singleton_pairwise hAliveSorted (fun a ha => hAliveLt a ha)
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
  | drain now =>
      refine ⟨?_, filter_preserves_pairwise _ hInv.sortedIds, ?_, ?_⟩
      · intro k
        exact Nat.le_trans (countKind_filter_le _ _ _) (hInv.capsRespected k)
      · intro e he
        exact hInv.idsLtNext e (List.mem_filter.mp he).1
      · intro e he
        exact hInv.payloadBounded e (List.mem_filter.mp he).1
  | ack ids =>
      refine ⟨?_, filter_preserves_pairwise _ hInv.sortedIds, ?_, ?_⟩
      · intro k
        exact Nat.le_trans (countKind_filter_le _ _ _) (hInv.capsRespected k)
      · intro e he
        exact hInv.idsLtNext e (List.mem_filter.mp he).1
      · intro e he
        exact hInv.payloadBounded e (List.mem_filter.mp he).1

theorem queueReach_inv {st : OfflineQueueState} (hReach : QueueReach st) : QueueInv st := by
  induction hReach with
  | init => exact empty_queue_inv
  | step _ hStep ih => exact queueStep_preserves_inv ih hStep

/-! ## Core Offline Queue Theorems -/

/-- 1. Every reachable offline queue respects the per-kind capacity ceilings (`message ≤ 200`,
    `control ≤ 64`, `sync ≤ 200`). -/
theorem queue_capacity_invariant {st : OfflineQueueState} (hReach : QueueReach st)
    (k : QueueKind) :
    countKind st.entries k ≤ k.cap :=
  (queueReach_inv hReach).capsRespected k

/-- 2. Draining any reachable queue preserves strictly ascending FIFO row IDs (`ORDER BY id ASC`). -/
theorem fifo_order_preserved {st : OfflineQueueState} (hReach : QueueReach st) (now : Nat) :
    StrictlySortedIds (drain st now).1 ∧ StrictlySortedIds (drain st now).2.entries := by
  have hSorted := filter_preserves_pairwise (fun e => decide (now < e.expiresAt))
    (queueReach_inv hReach).sortedIds
  exact ⟨hSorted, hSorted⟩

/-- 3. Expired entries (`e.expiresAt ≤ now`) are NEVER delivered by `drain`. -/
theorem expired_never_delivered (st : OfflineQueueState) (now : Nat) (e : QueueEntry)
    (hDeliv : e ∈ (drain st now).1) :
    now < e.expiresAt ∧ ¬ (e.expiresAt ≤ now) := by
  have hFilt := (List.mem_filter.mp hDeliv).2
  have hLt : now < e.expiresAt := of_decide_eq_true hFilt
  exact ⟨hLt, by omega⟩

/-! ## 4. Serialized Per-Peer Client Drain Scheduler & Causal Safety -/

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

/-- 4. Causal handshake-before-message safety:
    If a reachable offline queue holds `Confirm(sid)` with `eConfirm.id < eCipher.id` before
    `Ciphertext(sid, msgId)` and neither is expired at `now` (and no conflicting session confirm
    intervenes), then FIFO drain + serialized execution guarantees `Confirm(sid)` establishes
    `readySession = some sid` BEFORE `Ciphertext(sid, msgId)` executes, delivering `(sid, msgId)`
    with zero decryption failure at that step. -/
theorem causal_handshake_before_message_safety
    {st : OfflineQueueState} (hReach : QueueReach st)
    (now sid msgId : Nat) (eConfirm eCipher : QueueEntry) (cs0 : ClientDrainState)
    (hConfMem : eConfirm ∈ (drain st now).1)
    (hCiphMem : eCipher ∈ (drain st now).1)
    (hConfFrame : eConfirm.frame = .handshakeConfirm sid)
    (hCiphFrame : eCipher.frame = .ciphertext sid msgId)
    (hOrder : eConfirm.id < eCipher.id)
    (hNoConf : NoConflictingConfirm sid ((drain st now).1.map QueueEntry.frame)) :
    let final := drainSerialized cs0 ((drain st now).1.map QueueEntry.frame)
    (sid, msgId) ∈ final.delivered ∧ final.readySession = some sid := by
  intro final
  have hSorted := (fifo_order_preserved hReach now).1
  obtain ⟨pre, mid, post, hEqList⟩ := sorted_lt_implies_precedes hSorted hConfMem hCiphMem hOrder
  have hMapEq : (drain st now).1.map QueueEntry.frame =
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
