import Tacitus.Constants

/-!
# Tacitus Contact Relations, Mutual Consent, Blocks & Tombstones

Models the relay contact relationship state machine (`backend/src/application/relay/stato/relazioni.rs`),
including unordered active relations, intents, contact requests, directional blocks,
block tombstones, offline queues, and group invites.

Proves:
1. `blocked_peer_total_isolation`: A blocked peer is rejected on every intent, contact request,
   acceptance, reconnect sync, message route, and group invite.
2. `block_purge_completeness`: Blocking atomically clears the active relation, bidirectional
   intents, bidirectional requests, queued offline payloads, and pending group invites between the pair.
3. `unblock_never_restores_relation`: Unblocking keeps the relation inactive and installs a
   block tombstone that prevents stale re-block hydration from resurrecting the block.
4. `active_relation_requires_mutual_consent`: Every reachable active relation has a witness of
   mutual consent from both peers (never unilateral).
-/

namespace Tacitus.Relations

open Tacitus.Constants

abbrev PeerId := Nat

/-- Canonical unordered contact pair (`Relazione::new` in `backend/src/domain/relazioni.rs`). -/
structure Pair where
  lo : PeerId
  hi : PeerId
  deriving DecidableEq, Repr

def mkPair (u v : PeerId) : Pair :=
  if u ≤ v then ⟨u, v⟩ else ⟨v, u⟩

theorem mkPair_symm (u v : PeerId) : mkPair u v = mkPair v u := by
  unfold mkPair
  by_cases h1 : u ≤ v
  · by_cases h2 : v ≤ u
    · have hEq : u = v := Nat.le_antisymm h1 h2
      subst hEq
      simp
    · simp [h1, h2]
  · have h2 : v ≤ u := Nat.le_of_not_ge h1
    simp [h1, h2]

/-- Directed peer pair `(fromPeer -> toPeer)` used for intents, requests, and blocks. -/
structure Directed where
  fromPeer : PeerId
  toPeer : PeerId
  deriving DecidableEq, Repr

/-- Queued offline payload between a sender and recipient. -/
structure QueuedPayload where
  sender : PeerId
  recipient : PeerId
  payloadId : Nat
  deriving DecidableEq, Repr

/-- Pending group invite between an inviter and invitee. -/
structure GroupInvite where
  inviter : PeerId
  invitee : PeerId
  groupId : Nat
  deriving DecidableEq, Repr

/-- Block tombstone recording when `blocker` unblocked `blocked`. -/
structure BlockTombstone where
  edge : Directed
  unblockedAt : Nat
  deriving DecidableEq, Repr

/-- Witness recording how mutual consent was established for a pair `(u, v)`. -/
inductive MutualConsent where
  | reciprocalIntents (u v : PeerId) (hne : u ≠ v)
  | requestAccepted (requester acceptor : PeerId) (hne : requester ≠ acceptor)
  | verifiedReconnectReceipt (beneficiary signer : PeerId) (hne : beneficiary ≠ signer)
  deriving DecidableEq, Repr

def MutualConsent.pair : MutualConsent → Pair
  | .reciprocalIntents u v _ => mkPair u v
  | .requestAccepted u v _ => mkPair u v
  | .verifiedReconnectReceipt u v _ => mkPair u v

/-- Complete relay contact/relation state. -/
structure RelayRelations where
  relations : List Pair
  intents : List Directed
  requests : List Directed
  blocks : List Directed
  tombstones : List BlockTombstone
  offlineQueue : List QueuedPayload
  groupInvites : List GroupInvite
  consentLog : List MutualConsent
  deriving DecidableEq, Repr

def RelayRelations.empty : RelayRelations :=
  { relations := []
    intents := []
    requests := []
    blocks := []
    tombstones := []
    offlineQueue := []
    groupInvites := []
    consentLog := [] }

/-- True iff EITHER peer has blocked the other (`Relay::esiste_blocco`). -/
def isBlocked (st : RelayRelations) (u v : PeerId) : Bool :=
  st.blocks.contains ⟨u, v⟩ || st.blocks.contains ⟨v, u⟩

theorem isBlocked_symm (st : RelayRelations) (u v : PeerId) :
    isBlocked st u v = isBlocked st v u := by
  unfold isBlocked
  exact Bool.or_comm _ _

/-- True iff `u` and `v` have an active relation. -/
def hasRelation (st : RelayRelations) (u v : PeerId) : Bool :=
  st.relations.contains (mkPair u v)

/-- Predicate identifying any payload or invite strictly between unordered peers `{u, v}`. -/
def betweenPeers (u v a b : PeerId) : Bool :=
  (a == u && b == v) || (a == v && b == u)

/-! ## Relay Operations -/

/-- `crea_intento`: registers unilateral intent, or activates relation if reciprocal intent/request exists. -/
def createIntent (st : RelayRelations) (fromP toP : PeerId) : Option RelayRelations :=
  if hEq : fromP = toP then
    none
  else if isBlocked st fromP toP then
    none
  else if hasRelation st fromP toP then
    some st
  else if st.intents.contains ⟨toP, fromP⟩ || st.requests.contains ⟨toP, fromP⟩ then
    let p := mkPair fromP toP
    let witness : MutualConsent :=
      if st.requests.contains ⟨toP, fromP⟩ then
        .requestAccepted toP fromP (Ne.symm hEq)
      else
        .reciprocalIntents fromP toP hEq
    some
      { st with
        relations := p :: st.relations
        intents := st.intents.filter (fun d => !betweenPeers fromP toP d.fromPeer d.toPeer)
        requests := st.requests.filter (fun d => !betweenPeers fromP toP d.fromPeer d.toPeer)
        consentLog := witness :: st.consentLog }
  else
    some { st with intents := ⟨fromP, toP⟩ :: st.intents }

/-- `invia_richiesta_contatto`: requires valid PoW and non-blocked pair; auto-matches on mutual request/intent. -/
def sendContactRequest (st : RelayRelations) (fromP toP : PeerId) (powValid : Bool) :
    Option RelayRelations :=
  if fromP = toP || !powValid then
    none
  else if isBlocked st fromP toP then
    none
  else if hasRelation st fromP toP then
    some st
  else if st.requests.contains ⟨toP, fromP⟩ || st.intents.contains ⟨toP, fromP⟩ then
    let p := mkPair fromP toP
    if h : fromP ≠ toP then
      let witness : MutualConsent := .requestAccepted toP fromP h.symm
      some
        { st with
          relations := p :: st.relations
          intents := st.intents.filter (fun d => !betweenPeers fromP toP d.fromPeer d.toPeer)
          requests := st.requests.filter (fun d => !betweenPeers fromP toP d.fromPeer d.toPeer)
          consentLog := witness :: st.consentLog }
    else
      none
  else
    some { st with requests := ⟨fromP, toP⟩ :: st.requests }

/-- `rispondi_richiesta_contatto(Accetta)`: activates relation only if a pending request exists and not blocked. -/
def acceptContactRequest (st : RelayRelations) (acceptor requester : PeerId) :
    Option RelayRelations :=
  if acceptor = requester then
    none
  else if isBlocked st acceptor requester then
    none
  else if !st.requests.contains ⟨requester, acceptor⟩ then
    none
  else if h : requester ≠ acceptor then
    let p := mkPair acceptor requester
    some
      { st with
        relations := p :: st.relations
        intents := st.intents.filter (fun d => !betweenPeers acceptor requester d.fromPeer d.toPeer)
        requests := st.requests.filter (fun d => !betweenPeers acceptor requester d.fromPeer d.toPeer)
        consentLog := (.requestAccepted requester acceptor h) :: st.consentLog }
  else
    none

/-- `sincronizza_riconnessioni`: activates relation only with a cryptographically verified reconnect receipt and no block. -/
def syncReconnect (st : RelayRelations) (beneficiary signer : PeerId) (receiptValid : Bool) :
    Option RelayRelations :=
  if beneficiary = signer || !receiptValid then
    none
  else if isBlocked st beneficiary signer then
    none
  else if hasRelation st beneficiary signer then
    some st
  else if h : beneficiary ≠ signer then
    let p := mkPair beneficiary signer
    some
      { st with
        relations := p :: st.relations
        consentLog := (.verifiedReconnectReceipt beneficiary signer h) :: st.consentLog }
  else
    none

/-- `instrada`: routes or enqueues a direct encrypted message only when active relation exists and not blocked. -/
def routeMessage (st : RelayRelations) (sender recipient : PeerId) (payloadId : Nat)
    (queueOffline : Bool) : Option RelayRelations :=
  if isBlocked st sender recipient || !hasRelation st sender recipient then
    none
  else if queueOffline then
    some { st with offlineQueue := ⟨sender, recipient, payloadId⟩ :: st.offlineQueue }
  else
    some st

/-- `invita_membro_gruppo`: rejects inviting a peer if either party has blocked the other. -/
def sendGroupInvite (st : RelayRelations) (inviter invitee : PeerId) (groupId : Nat) :
    Option RelayRelations :=
  if inviter = invitee || isBlocked st inviter invitee then
    none
  else
    some { st with groupInvites := ⟨inviter, invitee, groupId⟩ :: st.groupInvites }

/-- `blocca`: atomically installs a block and purges active relation, intents, requests,
    queued offline payloads, and pending group invites between `(blocker, target)`. -/
def blockPeer (st : RelayRelations) (blocker target : PeerId) : Option RelayRelations :=
  if blocker = target then
    none
  else
    let edge : Directed := ⟨blocker, target⟩
    let pair := mkPair blocker target
    some
      { st with
        relations := st.relations.filter (fun p => p != pair)
        intents := st.intents.filter (fun d => !betweenPeers blocker target d.fromPeer d.toPeer)
        requests := st.requests.filter (fun d => !betweenPeers blocker target d.fromPeer d.toPeer)
        blocks := edge :: st.blocks.filter (fun b => b != edge)
        tombstones := st.tombstones.filter (fun t => t.edge != edge)
        offlineQueue := st.offlineQueue.filter (fun q => !betweenPeers blocker target q.sender q.recipient)
        groupInvites := st.groupInvites.filter (fun i => !betweenPeers blocker target i.inviter i.invitee) }

/-- `sblocca`: removes the directional block and installs a tombstone; NEVER touches `relations`. -/
def unblockPeer (st : RelayRelations) (blocker target : PeerId) (now : Nat) : RelayRelations :=
  let edge : Directed := ⟨blocker, target⟩
  { st with
    blocks := st.blocks.filter (fun b => b != edge)
    tombstones := ⟨edge, now⟩ :: st.tombstones.filter (fun t => t.edge != edge) }

/-- Hydrates a block list from an offline client, ignoring stale blocks superseded by a tombstone. -/
def mergeStaleClientBlock (st : RelayRelations) (blocker target : PeerId) (syncedAt : Nat) :
    RelayRelations :=
  let edge : Directed := ⟨blocker, target⟩
  let superseded := st.tombstones.any (fun t => t.edge == edge && syncedAt ≤ t.unblockedAt)
  if blocker = target || superseded then
    st
  else
    { st with blocks := edge :: st.blocks.filter (fun b => b != edge) }

/-- Reachable transition relation over `RelayRelations`. -/
inductive RelStep : RelayRelations → RelayRelations → Prop where
  | intent {st st' : RelayRelations} (u v : PeerId) :
      createIntent st u v = some st' → RelStep st st'
  | request {st st' : RelayRelations} (u v : PeerId) (pow : Bool) :
      sendContactRequest st u v pow = some st' → RelStep st st'
  | accept {st st' : RelayRelations} (u v : PeerId) :
      acceptContactRequest st u v = some st' → RelStep st st'
  | reconnect {st st' : RelayRelations} (u v : PeerId) (ok : Bool) :
      syncReconnect st u v ok = some st' → RelStep st st'
  | route {st st' : RelayRelations} (u v pid : PeerId) (q : Bool) :
      routeMessage st u v pid q = some st' → RelStep st st'
  | groupInvite {st st' : RelayRelations} (u v gid : PeerId) :
      sendGroupInvite st u v gid = some st' → RelStep st st'
  | block {st st' : RelayRelations} (u v : PeerId) :
      blockPeer st u v = some st' → RelStep st st'
  | unblock (st : RelayRelations) (u v now : Nat) :
      RelStep st (unblockPeer st u v now)
  | mergeStale (st : RelayRelations) (u v ts : Nat) :
      RelStep st (mergeStaleClientBlock st u v ts)

inductive RelReach : RelayRelations → Prop where
  | init : RelReach RelayRelations.empty
  | step {s₁ s₂ : RelayRelations} : RelReach s₁ → RelStep s₁ s₂ → RelReach s₂

/-! ## Core Security Theorems -/

/-- Whenever a block exists in either direction between `u` and `v`, EVERY interaction
    (intent, contact request, acceptance, reconnect, message routing, group invite) is rejected. -/
theorem blocked_peer_total_isolation (st : RelayRelations) (u v : PeerId)
    (hBlk : isBlocked st u v = true)
    (powValid receiptValid queueOffline : Bool) (pid gid : Nat) :
    createIntent st u v = none ∧
    sendContactRequest st u v powValid = none ∧
    acceptContactRequest st u v = none ∧
    syncReconnect st u v receiptValid = none ∧
    routeMessage st u v pid queueOffline = none ∧
    sendGroupInvite st u v gid = none := by
  refine ⟨?_, ?_, ?_, ?_, ?_, ?_⟩
  · unfold createIntent
    split
    · rfl
    · simp
  · unfold sendContactRequest
    split
    · rfl
    · simp
  · unfold acceptContactRequest
    split
    · rfl
    · simp
  · unfold syncReconnect
    split
    · rfl
    · simp
  · simp [routeMessage, hBlk]
  · simp [sendGroupInvite, hBlk]

/-- Blocking atomically isolates the pair AND purges active relation, bidirectional intents,
    bidirectional requests, offline queue payloads, and pending group invites between them. -/
theorem block_purge_completeness (st st' : RelayRelations) (u v : PeerId)
    (hBlock : blockPeer st u v = some st') :
    isBlocked st' u v = true ∧
    mkPair u v ∉ st'.relations ∧
    ⟨u, v⟩ ∉ st'.intents ∧
    ⟨v, u⟩ ∉ st'.intents ∧
    ⟨u, v⟩ ∉ st'.requests ∧
    ⟨v, u⟩ ∉ st'.requests ∧
    (∀ q ∈ st'.offlineQueue, ¬ ((q.sender = u ∧ q.recipient = v) ∨ (q.sender = v ∧ q.recipient = u))) ∧
    (∀ inv ∈ st'.groupInvites, ¬ ((inv.inviter = u ∧ inv.invitee = v) ∨ (inv.inviter = v ∧ inv.invitee = u))) := by
  unfold blockPeer at hBlock
  by_cases hEq : u = v
  · simp [hEq] at hBlock
  · simp only [hEq, ↓reduceIte] at hBlock
    injection hBlock with hSt
    subst hSt
    refine ⟨?_, ?_, ?_, ?_, ?_, ?_, ?_, ?_⟩
    · simp [isBlocked]
    · intro hMem
      have h := (List.mem_filter.mp hMem).2
      simp at h
    · intro hMem
      have h := (List.mem_filter.mp hMem).2
      simp [betweenPeers] at h
    · intro hMem
      have h := (List.mem_filter.mp hMem).2
      simp [betweenPeers] at h
    · intro hMem
      have h := (List.mem_filter.mp hMem).2
      simp [betweenPeers] at h
    · intro hMem
      have h := (List.mem_filter.mp hMem).2
      simp [betweenPeers] at h
    · intro q hq hPair
      have h := (List.mem_filter.mp hq).2
      rcases hPair with ⟨h1, h2⟩ | ⟨h1, h2⟩ <;> simp [betweenPeers, h1, h2] at h
    · intro inv hinv hPair
      have h := (List.mem_filter.mp hinv).2
      rcases hPair with ⟨h1, h2⟩ | ⟨h1, h2⟩ <;> simp [betweenPeers, h1, h2] at h

/-- Unblocking never restores a previously cleared relation, installs a block tombstone at `now`,
    and prevents any stale re-block (`syncedAt ≤ now`) from resurrecting the block. -/
theorem unblock_never_restores_relation (st : RelayRelations) (u v now syncedAt : Nat)
    (hNoRel : mkPair u v ∉ st.relations) (hStale : syncedAt ≤ now) :
    let st1 := unblockPeer st u v now
    let st2 := mergeStaleClientBlock st1 u v syncedAt
    mkPair u v ∉ st1.relations ∧
    ⟨⟨u, v⟩, now⟩ ∈ st1.tombstones ∧
    ⟨u, v⟩ ∉ st1.blocks ∧
    ⟨u, v⟩ ∉ st2.blocks := by
  intro st1 st2
  have hNotBlk1 : ⟨u, v⟩ ∉ st1.blocks := by
    intro hMem
    have h := (List.mem_filter.mp hMem).2
    simp at h
  have hTomb : ⟨⟨u, v⟩, now⟩ ∈ st1.tombstones := List.Mem.head _
  have hSup : st1.tombstones.any (fun t => t.edge == ⟨u, v⟩ && syncedAt ≤ t.unblockedAt) = true := by
    apply List.any_eq_true.mpr
    exact ⟨⟨⟨u, v⟩, now⟩, hTomb, by simp [hStale]⟩
  have hSt2Eq : st2 = st1 := by
    simp [st2, mergeStaleClientBlock, hSup]
  refine ⟨hNoRel, hTomb, hNotBlk1, ?_⟩
  rw [hSt2Eq]
  exact hNotBlk1

/-- Inductive invariant: every active relation in `st.relations` is backed by a `MutualConsent`
    witness recorded in `st.consentLog`. -/
def MutualConsentInv (st : RelayRelations) : Prop :=
  ∀ p ∈ st.relations, ∃ w ∈ st.consentLog, w.pair = p

private theorem relStep_preserves_consent_inv {s₁ s₂ : RelayRelations}
    (hInv : MutualConsentInv s₁) (hStep : RelStep s₁ s₂) : MutualConsentInv s₂ := by
  cases hStep with
  | intent u v h =>
      unfold createIntent at h
      split at h
      · cases h
      · split at h
        · cases h
        · split at h
          · injection h with hEq; subst hEq; exact hInv
          · split at h
            · injection h with hEq; subst hEq
              intro p hp
              simp only [List.mem_cons] at hp
              cases hp with
              | inl hEqP =>
                  subst hEqP
                  refine ⟨_, List.Mem.head _, ?_⟩
                  split
                  · simp [MutualConsent.pair, mkPair_symm]
                  · simp [MutualConsent.pair]
              | inr hOld =>
                  obtain ⟨w, hw, hwp⟩ := hInv p hOld
                  exact ⟨w, List.Mem.tail _ hw, hwp⟩
            · injection h with hEq; subst hEq; exact hInv
  | request u v pow h =>
      unfold sendContactRequest at h
      split at h
      · cases h
      · split at h
        · cases h
        · split at h
          · injection h with hEq; subst hEq; exact hInv
          · split at h
            · split at h
              · injection h with hEq; subst hEq
                intro p hp
                simp only [List.mem_cons] at hp
                cases hp with
                | inl hEqP =>
                    subst hEqP
                    exact ⟨_, List.Mem.head _, by simp [MutualConsent.pair, mkPair_symm]⟩
                | inr hOld =>
                    obtain ⟨w, hw, hwp⟩ := hInv p hOld
                    exact ⟨w, List.Mem.tail _ hw, hwp⟩
              · cases h
            · injection h with hEq; subst hEq; exact hInv
  | accept u v h =>
      unfold acceptContactRequest at h
      split at h
      · cases h
      · split at h
        · cases h
        · split at h
          · cases h
          · split at h
            · injection h with hEq; subst hEq
              intro p hp
              simp only [List.mem_cons] at hp
              cases hp with
              | inl hEqP =>
                  subst hEqP
                  exact ⟨_, List.Mem.head _, by simp [MutualConsent.pair, mkPair_symm]⟩
              | inr hOld =>
                  obtain ⟨w, hw, hwp⟩ := hInv p hOld
                  exact ⟨w, List.Mem.tail _ hw, hwp⟩
            · cases h
  | reconnect u v ok h =>
      unfold syncReconnect at h
      split at h
      · cases h
      · split at h
        · cases h
        · split at h
          · injection h with hEq; subst hEq; exact hInv
          · split at h
            · injection h with hEq; subst hEq
              intro p hp
              simp only [List.mem_cons] at hp
              cases hp with
              | inl hEqP =>
                  subst hEqP
                  exact ⟨_, List.Mem.head _, rfl⟩
              | inr hOld =>
                  obtain ⟨w, hw, hwp⟩ := hInv p hOld
                  exact ⟨w, List.Mem.tail _ hw, hwp⟩
            · cases h
  | route u v pid q h =>
      unfold routeMessage at h
      split at h
      · cases h
      · split at h <;> (injection h with hEq; subst hEq; exact hInv)
  | groupInvite u v gid h =>
      unfold sendGroupInvite at h
      split at h
      · cases h
      · injection h with hEq; subst hEq; exact hInv
  | block u v h =>
      unfold blockPeer at h
      split at h
      · cases h
      · injection h with hEq; subst hEq
        intro p hp
        exact hInv p (List.mem_filter.mp hp).1
  | unblock _ _ _ => exact hInv
  | mergeStale _ _ _ =>
      unfold mergeStaleClientBlock
      dsimp only
      split <;> exact hInv

/-- Every active contact relation in any reachable relay state requires mutual consent
    (never established unilaterally). -/
theorem active_relation_requires_mutual_consent {st : RelayRelations} (hReach : RelReach st) :
    ∀ p ∈ st.relations, ∃ w ∈ st.consentLog, w.pair = p := by
  induction hReach with
  | init =>
      intro p hp
      simp [RelayRelations.empty] at hp
  | step _ hStep ih =>
      exact relStep_preserves_consent_inv ih hStep

end Tacitus.Relations
