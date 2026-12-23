import Tacitus.Constants

/-!
# Tacitus V5 Hybrid Double Ratchet & SFrame Anti-Replay Window

Models:
- Hybrid PQ Double Ratchet (`protocol/src/ratchet/mod.rs`, `state.rs`) with EXPLICIT
  `recvChain : Option Nat` (prohibiting the uninitialized `[0; 32]` zero-key bug),
  `MAX_SKIP = 64`, bounded skipped-key cache, monotonic send counter, and strict no-replay.
- SFrame V5 media receiver sliding anti-replay window (`SFRAME_REPLAY_WINDOW = 128`)
  and idempotent `setEpochKey` preserving window state (`protocol/src/sframe.rs`).

Proves:
1. `uninitialized_recv_chain_rejects_same_epoch` and `uninitialized_recv_chain_rejects_nonzero_prev_chain_len`
2. `skipped_cache_bounded`
3. `no_replay_ever`
4. `sent_counter_strictly_monotone`
5. `sframe_replay_window_sound`, `sframe_set_epoch_key_idempotent`, and `sframe_set_epoch_key_previous_idempotent`
-/

namespace Tacitus.HybridRatchet

open Tacitus.Constants

/-- Maximum out-of-order messages skipped in a single ratchet step (`protocol/src/ratchet/mod.rs`). -/
def MAX_SKIP : Nat := 64

abbrev EpochId := Nat

/-- Deterministic abstract KDF chain step (`HMAC-SHA-384` chain key + message key derivation). -/
def kdfChain (ck : Nat) : Nat × Nat :=
  (ck * 3 + 2, ck * 3 + 1)

/-- Cached skipped message key indexed by `(epoch, msgNum)`. -/
structure SkippedEntry where
  epoch : EpochId
  msgNum : Nat
  key : Nat
  deriving DecidableEq, Repr

/-- Hybrid PQ Double Ratchet state with explicit `recvChain : Option Nat`.
    `consumed` is a ghost log of every accepted `(epoch, msgNum)` pair used for safety proofs. -/
structure RatchetState where
  peerEpoch : EpochId
  sendChain : Nat
  recvChain : Option Nat
  sent : Nat
  received : Nat
  skipped : List SkippedEntry
  consumed : List (EpochId × Nat)
  deriving DecidableEq, Repr

/-- Initial initiator state right after `Confirm`: has a sending chain,
    NO receiving chain (`recvChain = none`) until the responder's first KEM ratchet message. -/
def RatchetState.initInitiator (initialPeerEpoch sendChain : Nat) : RatchetState :=
  { peerEpoch := initialPeerEpoch
    sendChain := sendChain
    recvChain := none
    sent := 0
    received := 0
    skipped := []
    consumed := [] }

/-- Initial responder state right after verifying `Confirm`: has both sending and receiving chains. -/
def RatchetState.initResponder (initialPeerEpoch sendChain recvChain : Nat) : RatchetState :=
  { peerEpoch := initialPeerEpoch
    sendChain := sendChain
    recvChain := some recvChain
    sent := 0
    received := 0
    skipped := []
    consumed := [] }

/-- Inserts or updates a skipped key while clamping the cache to at most `MAX_SKIP` entries
    (evicting the oldest entries FIFO, matching `Ratchet::store_skipped_key`). -/
def storeSkippedKey (entries : List SkippedEntry) (e : EpochId) (n : Nat) (k : Nat) :
    List SkippedEntry :=
  let deduped := entries.filter (fun x => !(x.epoch == e && x.msgNum == n))
  let appended := deduped ++ [{ epoch := e, msgNum := n, key := k }]
  if appended.length > MAX_SKIP then
    appended.drop (appended.length - MAX_SKIP)
  else
    appended

/-- Advances a live receiving chain by `fuel` steps, caching skipped keys. -/
def advanceRecvChainLoop (peerEpoch : EpochId) (ck : Nat) (curRecv : Nat)
    (skipped : List SkippedEntry) : Nat → Nat × Nat × List SkippedEntry
  | 0 => (ck, curRecv, skipped)
  | fuel + 1 =>
      let (nextCk, msgKey) := kdfChain ck
      let skipped' := storeSkippedKey skipped peerEpoch curRecv msgKey
      advanceRecvChainLoop peerEpoch nextCk (curRecv + 1) skipped' fuel

/-- Skips receiving keys up to `untilNum`.
    CRITICAL SAFETY RULE: when `st.recvChain = none` (uninitialized receiving chain),
    ALWAYS rejects (`none`, matching `protocol/src/ratchet/state.rs:72-74`). -/
def skipReceivingKeys (st : RatchetState) (untilNum : Nat) : Option RatchetState :=
  match st.recvChain with
  | none => none
  | some ck =>
      if untilNum < st.received then
        none
      else
        let skip := untilNum - st.received
        if skip > MAX_SKIP then
          none
        else
          let (nextCk, nextRecv, nextSkipped) :=
            advanceRecvChainLoop st.peerEpoch ck st.received st.skipped skip
          some { st with recvChain := some nextCk, received := nextRecv, skipped := nextSkipped }

/-- Encrypts a message on the current sending chain, strictly advancing `sent`. -/
def encryptMsg (st : RatchetState) : RatchetState × Nat :=
  let (nextSend, msgKey) := kdfChain st.sendChain
  ({ st with sendChain := nextSend, sent := st.sent + 1 }, msgKey)

/-- Decrypts a message using a previously cached skipped key and removes that key atomically. -/
def decryptSkipped (st : RatchetState) (e : EpochId) (msgNum : Nat) : Option RatchetState :=
  match st.skipped.find? (fun x => x.epoch == e && x.msgNum == msgNum) with
  | none => none
  | some _ =>
      let remaining := st.skipped.filter (fun x => !(x.epoch == e && x.msgNum == msgNum))
      some { st with skipped := remaining, consumed := (e, msgNum) :: st.consumed }

/-- Decrypts a message in the current receiving epoch `st.peerEpoch`.
    CRITICAL SAFETY RULE: if `st.recvChain = none`, ALWAYS rejects (`none`). -/
def decryptSameEpoch (st : RatchetState) (msgNum : Nat) : Option RatchetState :=
  match st.recvChain with
  | none => none
  | some ck =>
      if msgNum < st.received then
        none
      else
        let skip := msgNum - st.received
        if skip > MAX_SKIP then
          none
        else
          let (preCk, _, skippedAfter) :=
            advanceRecvChainLoop st.peerEpoch ck st.received st.skipped skip
          let (nextCk, _) := kdfChain preCk
          some
            { st with
              recvChain := some nextCk
              received := msgNum + 1
              skipped := skippedAfter
              consumed := (st.peerEpoch, msgNum) :: st.consumed }

/-- Decrypts the first message of a strictly newer peer KEM ratchet epoch (`newEpoch > st.peerEpoch`).
    CRITICAL SAFETY RULE: when `st.recvChain = none`, requires `prevChainLen = 0`
    (matching `protocol/src/ratchet/mod.rs:344-350`), otherwise returns `none`. -/
def decryptNewEpoch (st : RatchetState) (newEpoch : EpochId) (prevChainLen : Nat)
    (msgNum : Nat) (newRecvChain newSendChain : Nat) : Option RatchetState :=
  if newEpoch ≤ st.peerEpoch then
    none
  else
    let skippedOpt : Option RatchetState :=
      match st.recvChain with
      | none =>
          if prevChainLen = 0 then some st else none
      | some _ =>
          if prevChainLen > st.received then
            skipReceivingKeys st prevChainLen
          else
            some st
    match skippedOpt with
    | none => none
    | some stSkipped =>
        let ratcheted : RatchetState :=
          { stSkipped with
            peerEpoch := newEpoch
            sendChain := newSendChain
            recvChain := some newRecvChain
            sent := 0
            received := 0 }
        decryptSameEpoch ratcheted msgNum

/-- Unified decrypt operation dispatching skipped-key, same-epoch, or new-epoch KEM ratchet paths. -/
inductive DecryptInput where
  | skipped (epoch : EpochId) (msgNum : Nat)
  | sameEpoch (msgNum : Nat)
  | newEpoch (epoch : EpochId) (prevChainLen msgNum newRecvChain newSendChain : Nat)
  deriving DecidableEq, Repr

def decryptStep (st : RatchetState) : DecryptInput → Option RatchetState
  | .skipped e n => decryptSkipped st e n
  | .sameEpoch n => decryptSameEpoch st n
  | .newEpoch e prevLen n rck sck => decryptNewEpoch st e prevLen n rck sck

/-- Target `(epoch, msgNum)` pair accepted by a `DecryptInput`. -/
def DecryptInput.targetPair (st : RatchetState) : DecryptInput → EpochId × Nat
  | .skipped e n => (e, n)
  | .sameEpoch n => (st.peerEpoch, n)
  | .newEpoch e _ n _ _ => (e, n)

/-- Reachable transition relation over `RatchetState`. -/
inductive RatchetStep : RatchetState → RatchetState → Prop where
  | encrypt (st : RatchetState) :
      RatchetStep st (encryptMsg st).1
  | decrypt (st st' : RatchetState) (inp : DecryptInput)
      (h : decryptStep st inp = some st') :
      RatchetStep st st'

/-- Reachability from either valid post-handshake initial state (`initInitiator` or `initResponder`). -/
inductive RatchetReach : RatchetState → Prop where
  | initInitiator (e sc : Nat) : RatchetReach (RatchetState.initInitiator e sc)
  | initResponder (e sc rc : Nat) : RatchetReach (RatchetState.initResponder e sc rc)
  | step {s₁ s₂ : RatchetState} : RatchetReach s₁ → RatchetStep s₁ s₂ → RatchetReach s₂

/-! ## Helper Lemmas for `storeSkippedKey` and `advanceRecvChainLoop` -/

private theorem storeSkippedKey_length_le (entries : List SkippedEntry) (e : EpochId)
    (n k : Nat) :
    (storeSkippedKey entries e n k).length ≤ MAX_SKIP := by
  unfold storeSkippedKey
  dsimp only
  split
  · rw [List.length_drop]
    omega
  · omega

private theorem mem_storeSkippedKey (entries : List SkippedEntry) (e : EpochId) (n k : Nat)
    (x : SkippedEntry) (hx : x ∈ storeSkippedKey entries e n k) :
    x ∈ entries ∨ (x.epoch = e ∧ x.msgNum = n) := by
  unfold storeSkippedKey at hx
  dsimp only at hx
  have hxApp : x ∈ entries.filter (fun y => !(y.epoch == e && y.msgNum == n)) ++
      [{ epoch := e, msgNum := n, key := k }] := by
    split at hx
    · exact List.mem_of_mem_drop hx
    · exact hx
  rw [List.mem_append] at hxApp
  cases hxApp with
  | inl hfilt =>
      left
      exact (List.mem_filter.mp hfilt).1
  | inr hsing =>
      right
      simp only [List.mem_singleton] at hsing
      subst hsing
      exact ⟨rfl, rfl⟩

private theorem advanceRecvChainLoop_spec (peerEpoch : EpochId) :
    ∀ (fuel ck curRecv : Nat) (skipped : List SkippedEntry),
      skipped.length ≤ MAX_SKIP →
      let res := advanceRecvChainLoop peerEpoch ck curRecv skipped fuel
      res.2.1 = curRecv + fuel ∧
      res.2.2.length ≤ MAX_SKIP ∧
      ∀ x ∈ res.2.2,
        x ∈ skipped ∨ (x.epoch = peerEpoch ∧ curRecv ≤ x.msgNum ∧ x.msgNum < curRecv + fuel) := by
  intro fuel
  induction fuel with
  | zero =>
      intro ck curRecv skipped hlen
      refine ⟨by simp [advanceRecvChainLoop], ?_, ?_⟩
      · simpa [advanceRecvChainLoop] using hlen
      · intro x hx
        left
        simpa [advanceRecvChainLoop] using hx
  | succ f ih =>
      intro ck curRecv skipped hlen
      simp only [advanceRecvChainLoop]
      have hlen' : (storeSkippedKey skipped peerEpoch curRecv (kdfChain ck).2).length ≤ MAX_SKIP :=
        storeSkippedKey_length_le skipped peerEpoch curRecv (kdfChain ck).2
      have hrec := ih (kdfChain ck).1 (curRecv + 1)
        (storeSkippedKey skipped peerEpoch curRecv (kdfChain ck).2) hlen'
      obtain ⟨hrecv, hlenRes, hmem⟩ := hrec
      refine ⟨by omega, hlenRes, ?_⟩
      intro x hx
      cases hmem x hx with
      | inl hstore =>
          cases mem_storeSkippedKey skipped peerEpoch curRecv (kdfChain ck).2 x hstore with
          | inl hold => exact Or.inl hold
          | inr hcur =>
              right
              exact ⟨hcur.1, by omega, by omega⟩
      | inr htail =>
          right
          exact ⟨htail.1, by omega, by omega⟩

/-! ## Inductive Ratchet Safety Invariant -/

/-- Core invariant preserved across every ratchet encryption, out-of-order decryption, and KEM ratchet turn. -/
structure RatchetInv (st : RatchetState) : Prop where
  skippedBounded : st.skipped.length ≤ MAX_SKIP
  skippedBoundEpoch : ∀ x ∈ st.skipped,
    x.epoch ≤ st.peerEpoch ∧ (x.epoch = st.peerEpoch → x.msgNum < st.received)
  skippedDisjointConsumed : ∀ x ∈ st.skipped, (x.epoch, x.msgNum) ∉ st.consumed
  consumedBoundEpoch : ∀ p ∈ st.consumed,
    p.1 ≤ st.peerEpoch ∧ (p.1 = st.peerEpoch → p.2 < st.received)

private theorem initInitiator_inv (e sc : Nat) :
    RatchetInv (RatchetState.initInitiator e sc) := by
  refine ⟨by simp [RatchetState.initInitiator, MAX_SKIP], ?_, ?_, ?_⟩
  · intro x hx; simp [RatchetState.initInitiator] at hx
  · intro x hx; simp [RatchetState.initInitiator] at hx
  · intro p hp; simp [RatchetState.initInitiator] at hp

private theorem initResponder_inv (e sc rc : Nat) :
    RatchetInv (RatchetState.initResponder e sc rc) := by
  refine ⟨by simp [RatchetState.initResponder, MAX_SKIP], ?_, ?_, ?_⟩
  · intro x hx; simp [RatchetState.initResponder] at hx
  · intro x hx; simp [RatchetState.initResponder] at hx
  · intro p hp; simp [RatchetState.initResponder] at hp

private theorem skipReceivingKeys_preserves_inv (st st' : RatchetState) (untilNum : Nat)
    (hInv : RatchetInv st) (hSkip : skipReceivingKeys st untilNum = some st') :
    RatchetInv st' ∧ st'.peerEpoch = st.peerEpoch ∧ st'.consumed = st.consumed := by
  unfold skipReceivingKeys at hSkip
  cases hrc : st.recvChain with
  | none =>
      rw [hrc] at hSkip
      cases hSkip
  | some ck =>
      rw [hrc] at hSkip
      by_cases hlt : untilNum < st.received
      · simp [hlt] at hSkip
      · simp only [hlt, ↓reduceIte] at hSkip
        by_cases hgt : untilNum - st.received > MAX_SKIP
        · simp [hgt] at hSkip
        · simp only [hgt, ↓reduceIte] at hSkip
          injection hSkip with hEq
          subst hEq
          have hspec := advanceRecvChainLoop_spec st.peerEpoch (untilNum - st.received) ck
            st.received st.skipped hInv.skippedBounded
          obtain ⟨hrecv, hlen, hmem⟩ := hspec
          refine ⟨⟨hlen, ?_, ?_, ?_⟩, rfl, rfl⟩
          · intro x hx
            dsimp only [Prod.fst, Prod.snd] at hrecv ⊢
            rw [hrecv]
            cases hmem x hx with
            | inl hold =>
                have ⟨he, hn⟩ := hInv.skippedBoundEpoch x hold
                exact ⟨he, fun heq => by have := hn heq; omega⟩
            | inr hnew =>
                exact ⟨Nat.le_of_eq hnew.1, fun _ => by omega⟩
          · intro x hx hcons
            dsimp only at hx hcons
            cases hmem x hx with
            | inl hold => exact hInv.skippedDisjointConsumed x hold hcons
            | inr hnew =>
                have ⟨_, hn⟩ := hInv.consumedBoundEpoch (x.epoch, x.msgNum) hcons
                have hltOld := hn hnew.1
                omega
          · intro p hp
            dsimp only [Prod.fst, Prod.snd] at hrecv hp ⊢
            rw [hrecv]
            have ⟨he, hn⟩ := hInv.consumedBoundEpoch p hp
            exact ⟨he, fun heq => by have := hn heq; omega⟩

private theorem decryptSkipped_preserves_inv (st st' : RatchetState) (e : EpochId) (n : Nat)
    (hInv : RatchetInv st) (hDec : decryptSkipped st e n = some st') :
    RatchetInv st' := by
  unfold decryptSkipped at hDec
  cases hfind : st.skipped.find? (fun x => x.epoch == e && x.msgNum == n) with
  | none =>
      rw [hfind] at hDec
      cases hDec
  | some entry =>
      rw [hfind] at hDec
      injection hDec with hEq
      subst hEq
      have hmemEntry : entry ∈ st.skipped := List.mem_of_find?_eq_some hfind
      have hpredEntry : (entry.epoch == e && entry.msgNum == n) = true :=
        List.find?_some (p := fun (x : SkippedEntry) => x.epoch == e && x.msgNum == n) hfind
      have ⟨heEq, hnEq⟩ : entry.epoch = e ∧ entry.msgNum = n := by
        simpa [Bool.and_eq_true] using hpredEntry
      have hBoundEntry := hInv.skippedBoundEpoch entry hmemEntry
      rw [heEq, hnEq] at hBoundEntry
      refine ⟨?_, ?_, ?_, ?_⟩
      · exact Nat.le_trans (List.length_filter_le _ _) hInv.skippedBounded
      · intro x hx
        exact hInv.skippedBoundEpoch x (List.mem_filter.mp hx).1
      · intro x hx hcons
        have ⟨hxOld, hxNe⟩ := List.mem_filter.mp hx
        simp only [List.mem_cons] at hcons
        cases hcons with
        | inl hEqPair =>
            have h1 : x.epoch = e := congrArg Prod.fst hEqPair
            have h2 : x.msgNum = n := congrArg Prod.snd hEqPair
            simp [h1, h2] at hxNe
        | inr hOldCons =>
            exact hInv.skippedDisjointConsumed x hxOld hOldCons
      · intro p hp
        simp only [List.mem_cons] at hp
        cases hp with
        | inl hEqPair =>
            subst hEqPair
            exact hBoundEntry
        | inr hOldCons =>
            exact hInv.consumedBoundEpoch p hOldCons

private theorem decryptSameEpoch_preserves_inv (st st' : RatchetState) (n : Nat)
    (hInv : RatchetInv st) (hDec : decryptSameEpoch st n = some st') :
    RatchetInv st' := by
  unfold decryptSameEpoch at hDec
  cases hrc : st.recvChain with
  | none =>
      rw [hrc] at hDec
      cases hDec
  | some ck =>
      rw [hrc] at hDec
      by_cases hlt : n < st.received
      · simp [hlt] at hDec
      · simp only [hlt, ↓reduceIte] at hDec
        by_cases hgt : n - st.received > MAX_SKIP
        · simp [hgt] at hDec
        · simp only [hgt, ↓reduceIte] at hDec
          injection hDec with hEq
          subst hEq
          have hspec := advanceRecvChainLoop_spec st.peerEpoch (n - st.received) ck
            st.received st.skipped hInv.skippedBounded
          obtain ⟨_, hlen, hmem⟩ := hspec
          refine ⟨hlen, ?_, ?_, ?_⟩
          · intro x hx
            dsimp only at hx ⊢
            cases hmem x hx with
            | inl hold =>
                have ⟨he, hn⟩ := hInv.skippedBoundEpoch x hold
                exact ⟨he, fun heq => by have := hn heq; omega⟩
            | inr hnew =>
                exact ⟨Nat.le_of_eq hnew.1, fun _ => by omega⟩
          · intro x hx hcons
            dsimp only at hx hcons
            simp only [List.mem_cons] at hcons
            cases hcons with
            | inl hEqPair =>
                have h1 : x.epoch = st.peerEpoch := congrArg Prod.fst hEqPair
                have h2 : x.msgNum = n := congrArg Prod.snd hEqPair
                cases hmem x hx with
                | inl hold =>
                    have ⟨_, hn⟩ := hInv.skippedBoundEpoch x hold
                    have := hn h1
                    omega
                | inr hnew =>
                    omega
            | inr hOldCons =>
                cases hmem x hx with
                | inl hold => exact hInv.skippedDisjointConsumed x hold hOldCons
                | inr hnew =>
                    have ⟨_, hn⟩ := hInv.consumedBoundEpoch (x.epoch, x.msgNum) hOldCons
                    have := hn hnew.1
                    omega
          · intro p hp
            dsimp only at hp ⊢
            simp only [List.mem_cons] at hp
            cases hp with
            | inl hEqPair =>
                subst hEqPair
                exact ⟨Nat.le_refl _, fun _ => by omega⟩
            | inr hOldCons =>
                have ⟨he, hn⟩ := hInv.consumedBoundEpoch p hOldCons
                exact ⟨he, fun heq => by have := hn heq; omega⟩

private theorem decryptNewEpoch_preserves_inv (st st' : RatchetState)
    (newEpoch prevLen n rck sck : Nat)
    (hInv : RatchetInv st)
    (hDec : decryptNewEpoch st newEpoch prevLen n rck sck = some st') :
    RatchetInv st' := by
  unfold decryptNewEpoch at hDec
  by_cases hle : newEpoch ≤ st.peerEpoch
  · simp [hle] at hDec
  · simp only [hle, ↓reduceIte] at hDec
    have hHelper :
        ∀ (stSkipped : RatchetState),
          RatchetInv stSkipped →
          stSkipped.peerEpoch = st.peerEpoch →
          decryptSameEpoch
            { stSkipped with
              peerEpoch := newEpoch
              sendChain := sck
              recvChain := some rck
              sent := 0
              received := 0 } n = some st' →
          RatchetInv st' := by
      intro stSkipped hInvSk hEpSk hSame
      have hStrict : st.peerEpoch < newEpoch := Nat.lt_of_not_ge hle
      have hInvRatcheted : RatchetInv
          { stSkipped with
            peerEpoch := newEpoch
            sendChain := sck
            recvChain := some rck
            sent := 0
            received := 0 } := by
        refine ⟨hInvSk.skippedBounded, ?_, hInvSk.skippedDisjointConsumed, ?_⟩
        · intro x hx
          dsimp only at hx ⊢
          have ⟨he, _⟩ := hInvSk.skippedBoundEpoch x hx
          rw [hEpSk] at he
          have hltX : x.epoch < newEpoch := Nat.lt_of_le_of_lt he hStrict
          exact ⟨Nat.le_of_lt hltX, fun heq => False.elim (Nat.ne_of_lt hltX heq)⟩
        · intro p hp
          dsimp only at hp ⊢
          have ⟨he, _⟩ := hInvSk.consumedBoundEpoch p hp
          rw [hEpSk] at he
          have hltP : p.1 < newEpoch := Nat.lt_of_le_of_lt he hStrict
          exact ⟨Nat.le_of_lt hltP, fun heq => False.elim (Nat.ne_of_lt hltP heq)⟩
      exact decryptSameEpoch_preserves_inv _ st' n hInvRatcheted hSame
    cases hrc : st.recvChain with
    | none =>
        rw [hrc] at hDec
        by_cases hZero : prevLen = 0
        · simp only [hZero, ↓reduceIte] at hDec
          exact hHelper st hInv rfl hDec
        · simp [hZero] at hDec
    | some ck =>
        rw [hrc] at hDec
        by_cases hGt : prevLen > st.received
        · simp only [hGt, ↓reduceIte] at hDec
          cases hSkip : skipReceivingKeys st prevLen with
          | none =>
              rw [hSkip] at hDec
              cases hDec
          | some stSkipped =>
              rw [hSkip] at hDec
              obtain ⟨hInvSk, hEpSk, _⟩ :=
                skipReceivingKeys_preserves_inv st stSkipped prevLen hInv hSkip
              exact hHelper stSkipped hInvSk hEpSk hDec
        · simp only [hGt, ↓reduceIte] at hDec
          exact hHelper st hInv rfl hDec

private theorem ratchetStep_preserves_inv {s₁ s₂ : RatchetState}
    (hInv : RatchetInv s₁) (hStep : RatchetStep s₁ s₂) : RatchetInv s₂ := by
  cases hStep with
  | encrypt =>
      exact ⟨hInv.skippedBounded, hInv.skippedBoundEpoch,
             hInv.skippedDisjointConsumed, hInv.consumedBoundEpoch⟩
  | decrypt _ inp hDec =>
      cases inp with
      | skipped e n => exact decryptSkipped_preserves_inv s₁ s₂ e n hInv hDec
      | sameEpoch n => exact decryptSameEpoch_preserves_inv s₁ s₂ n hInv hDec
      | newEpoch e prevLen n rck sck =>
          exact decryptNewEpoch_preserves_inv s₁ s₂ e prevLen n rck sck hInv hDec

theorem ratchetReach_inv {st : RatchetState} (hReach : RatchetReach st) : RatchetInv st := by
  induction hReach with
  | initInitiator e sc => exact initInitiator_inv e sc
  | initResponder e sc rc => exact initResponder_inv e sc rc
  | step _ hStep ih => exact ratchetStep_preserves_inv ih hStep

/-! ## Core Double Ratchet Theorems -/

/-- When `recvChain = none` (uninitialized receiving chain right after initiator `Confirm`),
    same-epoch decryption AND `skipReceivingKeys` ALWAYS fail (`none`)
    (formally preventing the `[0; 32]` zero-key forgery bug). -/
theorem uninitialized_recv_chain_rejects_same_epoch (st : RatchetState)
    (hNone : st.recvChain = none) (msgNum untilNum : Nat) :
    decryptSameEpoch st msgNum = none ∧
    skipReceivingKeys st untilNum = none := by
  simp [decryptSameEpoch, skipReceivingKeys, hNone]

/-- When `recvChain = none` (uninitialized receiving chain right after initiator `Confirm`),
    any new-epoch ratchet step carrying `prevChainLen ≠ 0` is ALWAYS rejected (`none`),
    matching `protocol/src/ratchet/mod.rs:344-347`. -/
theorem uninitialized_recv_chain_rejects_nonzero_prev_chain_len (st : RatchetState)
    (hNone : st.recvChain = none) (newEpoch prevChainLen msgNum newRecvChain newSendChain : Nat)
    (hNonZero : prevChainLen ≠ 0) :
    decryptNewEpoch st newEpoch prevChainLen msgNum newRecvChain newSendChain = none := by
  unfold decryptNewEpoch
  by_cases hle : newEpoch ≤ st.peerEpoch
  · simp [hle]
  · simp [hle, hNone, hNonZero]

/-- Across every reachable ratchet state, the skipped-key cache never exceeds `MAX_SKIP` (64). -/
theorem skipped_cache_bounded {st : RatchetState} (hReach : RatchetReach st) :
    st.skipped.length ≤ MAX_SKIP :=
  (ratchetReach_inv hReach).skippedBounded

/-- Across every reachable ratchet state, NO `(epoch, msgNum)` pair already in `st.consumed`
    can ever be accepted again via ANY decrypt path (skipped, same-epoch, or new-epoch). -/
theorem no_replay_ever {st : RatchetState} (hReach : RatchetReach st)
    (inp : DecryptInput) (hConsumed : inp.targetPair st ∈ st.consumed) :
    decryptStep st inp = none := by
  have hInv := ratchetReach_inv hReach
  cases inp with
  | skipped e n =>
      simp only [DecryptInput.targetPair] at hConsumed
      simp only [decryptStep, decryptSkipped]
      cases hfind : st.skipped.find? (fun x => x.epoch == e && x.msgNum == n) with
      | none => rfl
      | some entry =>
          have hmem := List.mem_of_find?_eq_some hfind
          have hpred : (entry.epoch == e && entry.msgNum == n) = true :=
            List.find?_some (p := fun (x : SkippedEntry) => x.epoch == e && x.msgNum == n) hfind
          have ⟨he, hn⟩ : entry.epoch = e ∧ entry.msgNum = n := by
            simpa [Bool.and_eq_true] using hpred
          rw [← he, ← hn] at hConsumed
          exact False.elim (hInv.skippedDisjointConsumed entry hmem hConsumed)
  | sameEpoch n =>
      simp only [DecryptInput.targetPair] at hConsumed
      have ⟨_, hlt⟩ := hInv.consumedBoundEpoch (st.peerEpoch, n) hConsumed
      have hlt' : n < st.received := hlt rfl
      simp only [decryptStep, decryptSameEpoch]
      cases st.recvChain with
      | none => rfl
      | some ck => simp [hlt']
  | newEpoch e prevLen n rck sck =>
      simp only [DecryptInput.targetPair] at hConsumed
      have ⟨hle, _⟩ := hInv.consumedBoundEpoch (e, n) hConsumed
      simp [decryptStep, decryptNewEpoch, hle]

/-- Every `encryptMsg` call strictly advances the `sent` counter by `+ 1`. -/
theorem sent_counter_strictly_monotone (st : RatchetState) :
    (encryptMsg st).1.sent = st.sent + 1 ∧ st.sent < (encryptMsg st).1.sent := by
  simp [encryptMsg]

/-! ## SFrame V5 Sliding Anti-Replay Window (`SFRAME_REPLAY_WINDOW = 128`) -/

/-- Exact model of the 128-frame sliding anti-replay window in `protocol/src/sframe.rs`. -/
structure SFrameWindow where
  initialized : Bool
  highest : Nat
  accepted : List Nat
  history : List Nat
  deriving DecidableEq, Repr

def SFrameWindow.empty : SFrameWindow :=
  { initialized := false, highest := 0, accepted := [], history := [] }

/-- Checks whether `counter` is fresh (not already accepted and within the 128-frame sliding window). -/
def SFrameWindow.check (w : SFrameWindow) (counter : Nat) : Bool :=
  if !w.initialized then
    true
  else if counter > w.highest then
    true
  else if w.highest - counter ≥ SFRAME_REPLAY_WINDOW then
    false
  else
    !(w.accepted.contains counter)

/-- Accepts an authenticated SFrame counter, updating `highest` and sliding the 128-frame window. -/
def SFrameWindow.accept (w : SFrameWindow) (counter : Nat) : Option SFrameWindow :=
  if !w.check counter then
    none
  else if !w.initialized then
    some { initialized := true, highest := counter, accepted := [counter], history := [counter] }
  else if counter > w.highest then
    let retained := w.accepted.filter (fun c => decide (counter - c < SFRAME_REPLAY_WINDOW))
    some
      { initialized := true
        highest := counter
        accepted := counter :: retained
        history := counter :: w.history }
  else
    some
      { w with
        accepted := counter :: w.accepted
        history := counter :: w.history }

/-- Inductive invariant of the SFrame sliding window relating `accepted` to the full `history`. -/
structure SFrameWindowInv (w : SFrameWindow) : Prop where
  historyTracked : ∀ c ∈ w.history,
    w.initialized = true ∧
    c ≤ w.highest ∧
    (w.highest - c < SFRAME_REPLAY_WINDOW → c ∈ w.accepted)

theorem sframe_empty_inv : SFrameWindowInv SFrameWindow.empty := by
  refine ⟨?_⟩
  intro c hc
  simp [SFrameWindow.empty] at hc

theorem sframe_accept_preserves_inv (w w' : SFrameWindow) (counter : Nat)
    (hInv : SFrameWindowInv w) (hAcc : w.accept counter = some w') :
    SFrameWindowInv w' := by
  unfold SFrameWindow.accept at hAcc
  by_cases hchk : w.check counter = false
  · simp [hchk] at hAcc
  · have hchkT : w.check counter = true := by
      cases h : w.check counter with
      | true => rfl
      | false => exact False.elim (hchk h)
    simp only [hchkT, Bool.not_true, Bool.false_eq_true, ↓reduceIte] at hAcc
    cases hinit : w.initialized with
    | false =>
        simp only [hinit, Bool.not_false, ↓reduceIte] at hAcc
        injection hAcc with hEq
        subst hEq
        refine ⟨?_⟩
        intro c hc
        simp only [List.mem_singleton] at hc
        subst hc
        exact ⟨rfl, Nat.le_refl _, fun _ => List.Mem.head _⟩
    | true =>
        simp only [hinit, Bool.not_true, Bool.false_eq_true, ↓reduceIte] at hAcc
        by_cases hgt : counter > w.highest
        · simp only [hgt, ↓reduceIte] at hAcc
          injection hAcc with hEq
          subst hEq
          refine ⟨?_⟩
          intro c hc
          dsimp only at hc ⊢
          simp only [List.mem_cons] at hc
          cases hc with
          | inl hEqC =>
              subst hEqC
              exact ⟨rfl, Nat.le_refl _, fun _ => List.Mem.head _⟩
          | inr hOld =>
              obtain ⟨_, hleOld, hInOld⟩ := hInv.historyTracked c hOld
              refine ⟨rfl, by omega, ?_⟩
              intro hDiffNew
              have hDiffOld : w.highest - c < SFRAME_REPLAY_WINDOW := by omega
              have hMemOld : c ∈ w.accepted := hInOld hDiffOld
              apply List.Mem.tail
              exact List.mem_filter.mpr ⟨hMemOld, decide_eq_true hDiffNew⟩
        · simp only [hgt, ↓reduceIte] at hAcc
          injection hAcc with hEq
          subst hEq
          refine ⟨?_⟩
          intro c hc
          dsimp only at hc ⊢
          simp only [List.mem_cons] at hc
          cases hc with
          | inl hEqC =>
              subst hEqC
              exact ⟨rfl, by omega, fun _ => List.Mem.head _⟩
          | inr hOld =>
              obtain ⟨_, hleOld, hInOld⟩ := hInv.historyTracked c hOld
              exact ⟨rfl, hleOld, fun hDiff => List.Mem.tail _ (hInOld hDiff)⟩

/-- Soundness of the 128-frame SFrame anti-replay window:
    1. Any previously accepted counter (`c ∈ w.history`) is rejected (`check = false` and `accept = none`).
    2. Any counter behind the 128-frame window (`w.initialized = true` and `c + 128 ≤ w.highest`,
       equivalently `w.highest ≥ 127 ∧ c < w.highest - 127`) is rejected. -/
theorem sframe_replay_window_sound (w : SFrameWindow) (hInv : SFrameWindowInv w) (c : Nat) :
    (c ∈ w.history → w.check c = false ∧ w.accept c = none) ∧
    (w.initialized = true → w.highest ≥ 127 → c < w.highest - 127 →
      w.check c = false ∧ w.accept c = none) := by
  constructor
  · intro hMem
    obtain ⟨hinit, hle, hInAcc⟩ := hInv.historyTracked c hMem
    have hCheckFalse : w.check c = false := by
      unfold SFrameWindow.check
      have hNotGt : ¬ c > w.highest := by omega
      simp only [hinit, Bool.not_true, Bool.false_eq_true, ↓reduceIte, hNotGt]
      by_cases hDiff : w.highest - c ≥ SFRAME_REPLAY_WINDOW
      · simp [hDiff]
      · simp only [hDiff, ↓reduceIte]
        have hLt : w.highest - c < SFRAME_REPLAY_WINDOW := by omega
        have hIn : c ∈ w.accepted := hInAcc hLt
        simp [hIn]
    exact ⟨hCheckFalse, by simp [SFrameWindow.accept, hCheckFalse]⟩
  · intro hinit hHigh hOld
    have hDiff : w.highest - c ≥ SFRAME_REPLAY_WINDOW := by
      unfold SFRAME_REPLAY_WINDOW
      omega
    have hNotGt : ¬ c > w.highest := by omega
    have hCheckFalse : w.check c = false := by
      simp [SFrameWindow.check, hinit, hNotGt, hDiff]
    exact ⟨hCheckFalse, by simp [SFrameWindow.accept, hCheckFalse]⟩

/-- SFrame receiver slot pairing `(keyId, secret)` with its per-epoch anti-replay window. -/
structure SFrameSlot where
  keyId : Nat
  secret : Nat
  window : SFrameWindow
  deriving DecidableEq, Repr

/-- SFrame receiver state retaining the active slot plus a single previous grace slot. -/
structure SFrameReceiver where
  current : SFrameSlot
  previous : Option SFrameSlot
  deriving DecidableEq, Repr

/-- Installs a new epoch key.
    Idempotence guarantee: re-installing the EXACT same `(keyId % 8, secret)` as EITHER
    `current` or `previous` is a no-op that preserves both slots and their anti-replay windows
    without wiping accepted counters. -/
def SFrameReceiver.setEpochKey (rx : SFrameReceiver) (keyId secret : Nat) : SFrameReceiver :=
  let maskedId := keyId % 8
  if rx.current.keyId == maskedId && rx.current.secret == secret then
    rx
  else if
    match rx.previous with
    | some prev => prev.keyId == maskedId && prev.secret == secret
    | none => false
  then
    rx
  else
    let nextSlot : SFrameSlot := { keyId := maskedId, secret := secret, window := SFrameWindow.empty }
    if rx.current.keyId == maskedId then
      { rx with current := nextSlot }
    else
      { current := nextSlot, previous := some rx.current }

/-- Re-installing the same `(keyId, secret)` as `current` preserves the entire receiver state and its replay window. -/
theorem sframe_set_epoch_key_idempotent (rx : SFrameReceiver) (keyId secret : Nat)
    (hId : rx.current.keyId = keyId % 8) (hSec : rx.current.secret = secret) :
    rx.setEpochKey keyId secret = rx ∧
    (rx.setEpochKey keyId secret).current.window = rx.current.window := by
  simp [SFrameReceiver.setEpochKey, hId, hSec]

/-- Re-delivering the same `(keyId, secret)` as the grace `previous` slot is also a no-op
    that preserves BOTH `current` and `previous` slots and their anti-replay windows. -/
theorem sframe_set_epoch_key_previous_idempotent (rx : SFrameReceiver) (prev : SFrameSlot)
    (keyId secret : Nat)
    (hPrev : rx.previous = some prev)
    (hId : prev.keyId = keyId % 8) (hSec : prev.secret = secret) :
    rx.setEpochKey keyId secret = rx ∧
    (rx.setEpochKey keyId secret).current.window = rx.current.window ∧
    (rx.setEpochKey keyId secret).previous = some prev := by
  unfold SFrameReceiver.setEpochKey
  by_cases hCur : (rx.current.keyId == keyId % 8 && rx.current.secret == secret) = true
  · simp [hCur, hPrev]
  · simp [hCur, hPrev, hId, hSec]

end Tacitus.HybridRatchet
