import Tacitus.Constants

/-!
# Tacitus Group Membership Certificates, Monotonic Revocations & Sender Key Secrecy

The original V5 subsystem models creator-signed certificates before delegation, terminal dissolution,
online presence coherence, and post-removal Sender Key epoch rotation
(`protocol/src/groups.rs` and `backend/src/application/relay/stato/gruppi/`).

Proves:
1. `creator_only_authority`: Before delegation non-creators cannot issue valid membership, revocation,
   or dissolution certificates.
2. `peer_membership_requires_creator_cert`: No peer enters the active roster without
   a valid creator-signed certificate whose epoch strictly exceeds any revocation epoch.
3. `revocation_epoch_monotone_and_online_coherence`:
   - Revocation epochs are monotonically non-decreasing;
   - A stale lower-epoch revocation NEVER evicts a higher-epoch active member from
     membership or online routing;
   - A valid dominating revocation atomically removes BOTH membership and online presence;
   - Every reachable online peer is an active verified member.
4. `dissolution_is_terminal`: Once dissolved, no operation can restore membership,
   online presence, or flip `dissolved` back to `false`.
5. `removed_member_post_rotation_secrecy`: After a member is validly removed and the
   group rotates its Sender Key (`epoch' > epoch`), the removed member is excluded from
   the new distribution set.
-/

namespace Tacitus.GroupMembership

open Tacitus.Constants

abbrev PeerId := Nat
abbrev GroupId := Nat
abbrev Epoch := Nat

/-- Creator-signed group membership certificate (`protocol/src/groups.rs::verify_group_member`). -/
structure MemberCert where
  groupId : GroupId
  creatorId : PeerId
  memberId : PeerId
  epoch : Epoch
  signer : PeerId
  sigValid : Bool
  deriving DecidableEq, Repr

/-- Creator-signed group revocation certificate (`protocol/src/groups.rs::verify_group_revoke`). -/
structure RevokeCert where
  groupId : GroupId
  creatorId : PeerId
  targetId : PeerId
  epoch : Epoch
  signer : PeerId
  sigValid : Bool
  deriving DecidableEq, Repr

/-- Creator-signed group dissolution certificate (`protocol/src/groups.rs::verify_group_dissolve`). -/
structure DissolveCert where
  groupId : GroupId
  creatorId : PeerId
  signer : PeerId
  sigValid : Bool
  deriving DecidableEq, Repr

def ValidMemberCert (gid creator : Nat) (c : MemberCert) : Prop :=
  c.groupId = gid ∧ c.creatorId = creator ∧ c.signer = creator ∧ c.epoch > 0 ∧ c.sigValid = true

def ValidRevokeCert (gid creator : Nat) (r : RevokeCert) : Prop :=
  r.groupId = gid ∧ r.creatorId = creator ∧ r.signer = creator ∧
  r.targetId ≠ creator ∧ r.epoch > 0 ∧ r.sigValid = true

def ValidDissolveCert (gid creator : Nat) (d : DissolveCert) : Prop :=
  d.groupId = gid ∧ d.creatorId = creator ∧ d.signer = creator ∧ d.sigValid = true

def checkMemberCert (gid creator : Nat) (c : MemberCert) : Bool :=
  decide (c.groupId = gid) && decide (c.creatorId = creator) &&
  decide (c.signer = creator) && decide (c.epoch > 0) && c.sigValid

def checkRevokeCert (gid creator : Nat) (r : RevokeCert) : Bool :=
  decide (r.groupId = gid) && decide (r.creatorId = creator) &&
  decide (r.signer = creator) && decide (r.targetId ≠ creator) &&
  decide (r.epoch > 0) && r.sigValid

def checkDissolveCert (gid creator : Nat) (d : DissolveCert) : Bool :=
  decide (d.groupId = gid) && decide (d.creatorId = creator) &&
  decide (d.signer = creator) && d.sigValid

theorem checkMemberCert_iff (gid creator : Nat) (c : MemberCert) :
    checkMemberCert gid creator c = true ↔ ValidMemberCert gid creator c := by
  unfold checkMemberCert ValidMemberCert
  simp only [Bool.and_eq_true, decide_eq_true_eq, and_assoc]

theorem checkRevokeCert_iff (gid creator : Nat) (r : RevokeCert) :
    checkRevokeCert gid creator r = true ↔ ValidRevokeCert gid creator r := by
  unfold checkRevokeCert ValidRevokeCert
  simp only [Bool.and_eq_true, decide_eq_true_eq, and_assoc]

theorem checkDissolveCert_iff (gid creator : Nat) (d : DissolveCert) :
    checkDissolveCert gid creator d = true ↔ ValidDissolveCert gid creator d := by
  unfold checkDissolveCert ValidDissolveCert
  simp only [Bool.and_eq_true, decide_eq_true_eq, and_assoc]

/-- Functional state of a Tacitus group on the relay + Sender Key distribution epoch. -/
structure GroupState where
  groupId : GroupId
  creatorId : PeerId
  dissolved : Bool
  members : PeerId → Option Epoch
  certs : PeerId → Option MemberCert
  online : PeerId → Bool
  revocations : PeerId → Option Epoch
  senderKeyEpoch : Epoch
  senderKeyRecipients : PeerId → Bool

/-- Initial group state containing only the group creator with a valid epoch-1 self-certificate. -/
def GroupState.init (gid creator : Nat) : GroupState :=
  let creatorCert : MemberCert :=
    { groupId := gid, creatorId := creator, memberId := creator,
      epoch := 1, signer := creator, sigValid := true }
  { groupId := gid
    creatorId := creator
    dissolved := false
    members := fun p => if p = creator then some 1 else none
    certs := fun p => if p = creator then some creatorCert else none
    online := fun p => decide (p = creator)
    revocations := fun _ => none
    senderKeyEpoch := 1
    senderKeyRecipients := fun p => decide (p = creator) }

/-- Joins or refreshes a peer's membership using a creator-signed certificate. -/
def joinGroup (g : GroupState) (cert : MemberCert) : Option GroupState :=
  if g.dissolved then
    none
  else if !checkMemberCert g.groupId g.creatorId cert then
    none
  else
    let revokedDominating :=
      match g.revocations cert.memberId with
      | some revE => decide (revE ≥ cert.epoch)
      | none => false
    if revokedDominating then
      none
    else
      let keepExisting :=
        match g.members cert.memberId with
        | some oldE => decide (oldE > cert.epoch)
        | none => false
      let effEpoch := if keepExisting then (g.members cert.memberId).getD cert.epoch else cert.epoch
      let effCert := if keepExisting then g.certs cert.memberId else some cert
      some
        { g with
          members := fun p => if p = cert.memberId then some effEpoch else g.members p
          certs := fun p => if p = cert.memberId then effCert else g.certs p
          online := fun p => if p = cert.memberId then true else g.online p }

/-- Applies a creator-signed revocation certificate.
    CRITICAL SAFETY RULE:
    - Revocation epoch advances monotonically (`max oldRev r.epoch`);
    - Evicts membership AND online presence ONLY when `mEpoch ≤ r.epoch`
      (a stale lower-epoch revocation NEVER evicts a higher-epoch active member!). -/
def applyRevocation (g : GroupState) (rev : RevokeCert) : Option GroupState :=
  if g.dissolved then
    none
  else if !checkRevokeCert g.groupId g.creatorId rev then
    none
  else
    let nextRevEpoch :=
      match g.revocations rev.targetId with
      | some oldRev => max oldRev rev.epoch
      | none => rev.epoch
    let shouldEvict :=
      match g.members rev.targetId with
      | some mEpoch => decide (mEpoch ≤ rev.epoch)
      | none => false
    some
      { g with
        revocations := fun p => if p = rev.targetId then some nextRevEpoch else g.revocations p
        members := fun p => if p = rev.targetId && shouldEvict then none else g.members p
        certs := fun p => if p = rev.targetId && shouldEvict then none else g.certs p
        online := fun p => if p = rev.targetId && shouldEvict then false else g.online p }

/-- Marks a peer offline without altering membership or revocations. -/
def disconnectMember (g : GroupState) (peer : PeerId) : GroupState :=
  { g with online := fun p => if p = peer then false else g.online p }

/-- Rotates the group's Sender Key to a strictly higher epoch, distributing ONLY to active members. -/
def rotateSenderKey (g : GroupState) : Option GroupState :=
  if g.dissolved then
    none
  else
    some
      { g with
        senderKeyEpoch := g.senderKeyEpoch + 1
        senderKeyRecipients := fun p => (g.members p).isSome }

/-- Permanently dissolves the group upon creator-signed dissolution certificate. -/
def dissolveGroup (g : GroupState) (cert : DissolveCert) : Option GroupState :=
  if g.dissolved then
    none
  else if !checkDissolveCert g.groupId g.creatorId cert then
    none
  else
    some
      { g with
        dissolved := true
        members := fun _ => none
        certs := fun _ => none
        online := fun _ => false
        senderKeyRecipients := fun _ => false }

/-- Reachable transition relation over `GroupState`. -/
inductive GroupStep : GroupState → GroupState → Prop where
  | join {g g' : GroupState} (c : MemberCert) : joinGroup g c = some g' → GroupStep g g'
  | revoke {g g' : GroupState} (r : RevokeCert) : applyRevocation g r = some g' → GroupStep g g'
  | disconnect (g : GroupState) (p : PeerId) : GroupStep g (disconnectMember g p)
  | rotate {g g' : GroupState} : rotateSenderKey g = some g' → GroupStep g g'
  | dissolve {g g' : GroupState} (d : DissolveCert) : dissolveGroup g d = some g' → GroupStep g g'

inductive GroupReach (gid creator : Nat) : GroupState → Prop where
  | init : GroupReach gid creator (GroupState.init gid creator)
  | step {g₁ g₂ : GroupState} : GroupReach gid creator g₁ → GroupStep g₁ g₂ → GroupReach gid creator g₂

/-! ## Core Group Security Theorems -/

/-- 1. Creator-only authority: non-creators are unconditionally rejected on join, revoke, and dissolve. -/
theorem creator_only_authority (g : GroupState) (mc : MemberCert) (rc : RevokeCert) (dc : DissolveCert) :
    (mc.signer ≠ g.creatorId → joinGroup g mc = none) ∧
    (rc.signer ≠ g.creatorId → applyRevocation g rc = none) ∧
    (dc.signer ≠ g.creatorId → dissolveGroup g dc = none) := by
  refine ⟨?_, ?_, ?_⟩
  · intro hNe
    have hChk : checkMemberCert g.groupId g.creatorId mc = false := by
      unfold checkMemberCert
      simp [hNe]
    unfold joinGroup
    split
    · rfl
    · simp [hChk]
  · intro hNe
    have hChk : checkRevokeCert g.groupId g.creatorId rc = false := by
      unfold checkRevokeCert
      simp [hNe]
    unfold applyRevocation
    split
    · rfl
    · simp [hChk]
  · intro hNe
    have hChk : checkDissolveCert g.groupId g.creatorId dc = false := by
      unfold checkDissolveCert
      simp [hNe]
    unfold dissolveGroup
    split
    · rfl
    · simp [hChk]

/-- Inductive group safety invariant capturing certification, revocation dominance,
    online coherence, and terminal dissolution. -/
structure GroupInv (gid creator : Nat) (g : GroupState) : Prop where
  idFixed : g.groupId = gid ∧ g.creatorId = creator
  memberCertified : ∀ p e, g.members p = some e →
    ∃ c, g.certs p = some c ∧ ValidMemberCert gid creator c ∧ c.memberId = p ∧ c.epoch = e
  memberExceedsRevocation : ∀ p e revE, g.members p = some e → g.revocations p = some revE → e > revE
  onlineCoherent : ∀ p, g.online p = true → (g.members p).isSome = true
  dissolvedEmpty : g.dissolved = true →
    (∀ p, g.members p = none ∧ g.online p = false ∧ g.senderKeyRecipients p = false)

private theorem init_group_inv (gid creator : Nat) :
    GroupInv gid creator (GroupState.init gid creator) := by
  refine ⟨⟨rfl, rfl⟩, ?_, ?_, ?_, ?_⟩
  · intro p e hMem
    dsimp [GroupState.init] at hMem ⊢
    by_cases hpc : p = creator
    · subst hpc
      simp only [↓reduceIte] at hMem ⊢
      injection hMem with hEq
      subst hEq
      exact ⟨_, rfl, ⟨rfl, rfl, rfl, Nat.zero_lt_one, rfl⟩, rfl, rfl⟩
    · simp [hpc] at hMem
  · intro p _ _ _ hRev
    simp [GroupState.init] at hRev
  · intro p hOn
    dsimp [GroupState.init] at hOn ⊢
    have hpc : p = creator := of_decide_eq_true hOn
    simp [hpc]
  · intro hDis
    simp [GroupState.init] at hDis

private theorem groupStep_preserves_inv {gid creator : Nat} {g₁ g₂ : GroupState}
    (hInv : GroupInv gid creator g₁) (hStep : GroupStep g₁ g₂) : GroupInv gid creator g₂ := by
  cases hStep with
  | join cert hJoin =>
      unfold joinGroup at hJoin
      by_cases hDis : g₁.dissolved = true
      · simp [hDis] at hJoin
      · have hDisF : g₁.dissolved = false := Bool.eq_false_iff.mpr hDis
        simp only [hDisF, Bool.false_eq_true, ↓reduceIte] at hJoin
        by_cases hChk : checkMemberCert g₁.groupId g₁.creatorId cert = true
        · simp only [hChk, Bool.not_true, Bool.false_eq_true, ↓reduceIte] at hJoin
          have hValid : ValidMemberCert gid creator cert := by
            rw [← hInv.idFixed.1, ← hInv.idFixed.2]
            exact (checkMemberCert_iff _ _ _).mp hChk
          by_cases hRevDom : (match g₁.revocations cert.memberId with | some revE => decide (revE ≥ cert.epoch) | none => false) = true
          · simp [hRevDom] at hJoin
          · simp only [hRevDom] at hJoin
            injection hJoin with hEq
            subst hEq
            have hRevBound : ∀ revE, g₁.revocations cert.memberId = some revE → cert.epoch > revE := by
              intro revE hRev
              have hNotGe : ¬ revE ≥ cert.epoch := by
                intro hge
                apply hRevDom
                simp [hRev, hge]
              exact Nat.lt_of_not_ge hNotGe
            refine ⟨hInv.idFixed, ?_, ?_, ?_, ?_⟩
            · intro p e hMem
              dsimp only at hMem ⊢
              by_cases hp : p = cert.memberId
              · subst hp
                simp only [↓reduceIte] at hMem ⊢
                injection hMem with hEff
                cases hOld : g₁.members cert.memberId with
                | none =>
                    simp only [hOld, Bool.false_eq_true, ↓reduceIte] at hEff ⊢
                    exact ⟨cert, rfl, hValid, rfl, hEff⟩
                | some oldE =>
                    simp only [hOld] at hEff ⊢
                    by_cases hgt : oldE > cert.epoch
                    · simp only [decide_eq_true hgt, ↓reduceIte, Option.getD_some] at hEff ⊢
                      obtain ⟨cOld, hcOld, hValidOld, hMidOld, hEpOld⟩ :=
                        hInv.memberCertified cert.memberId oldE hOld
                      exact ⟨cOld, hcOld, hValidOld, hMidOld, hEpOld.trans hEff⟩
                    · simp only [decide_eq_false hgt, Bool.false_eq_true, ↓reduceIte] at hEff ⊢
                      exact ⟨cert, rfl, hValid, rfl, hEff⟩
              · simp only [hp, ↓reduceIte] at hMem ⊢
                exact hInv.memberCertified p e hMem
            · intro p e revE hMem hRev
              dsimp only at hMem hRev
              by_cases hp : p = cert.memberId
              · subst hp
                simp only [↓reduceIte] at hMem
                injection hMem with hEff
                have hCertGt : cert.epoch > revE := hRevBound revE hRev
                cases hOld : g₁.members cert.memberId with
                | none =>
                    simp only [hOld, Bool.false_eq_true, ↓reduceIte] at hEff
                    rw [← hEff]
                    exact hCertGt
                | some oldE =>
                    simp only [hOld] at hEff
                    by_cases hgt : oldE > cert.epoch
                    · simp only [decide_eq_true hgt, ↓reduceIte, Option.getD_some] at hEff
                      rw [← hEff]
                      exact Nat.lt_trans hCertGt hgt
                    · simp only [decide_eq_false hgt, Bool.false_eq_true, ↓reduceIte] at hEff
                      rw [← hEff]
                      exact hCertGt
              · simp only [hp, ↓reduceIte] at hMem
                exact hInv.memberExceedsRevocation p e revE hMem hRev
            · intro p hOn
              dsimp only at hOn ⊢
              by_cases hp : p = cert.memberId
              · simp [hp]
              · simp only [hp, ↓reduceIte] at hOn ⊢
                exact hInv.onlineCoherent p hOn
            · intro hDis2
              simp at hDis2
        · have hChkF : checkMemberCert g₁.groupId g₁.creatorId cert = false :=
            Bool.eq_false_iff.mpr hChk
          simp [hChkF] at hJoin
  | revoke rev hRev =>
      unfold applyRevocation at hRev
      by_cases hDis : g₁.dissolved = true
      · simp [hDis] at hRev
      · have hDisF : g₁.dissolved = false := Bool.eq_false_iff.mpr hDis
        simp only [hDisF, Bool.false_eq_true, ↓reduceIte] at hRev
        by_cases hChk : checkRevokeCert g₁.groupId g₁.creatorId rev = true
        · simp only [hChk, Bool.not_true, Bool.false_eq_true, ↓reduceIte] at hRev
          injection hRev with hEq
          subst hEq
          refine ⟨hInv.idFixed, ?_, ?_, ?_, ?_⟩
          · intro p e hMem
            dsimp only at hMem ⊢
            by_cases hp : p = rev.targetId
            · subst hp
              cases hEv : (match g₁.members rev.targetId with | some mEpoch => decide (mEpoch ≤ rev.epoch) | none => false) with
              | true => simp [hEv] at hMem
              | false =>
                  simp only [hEv, decide_true, Bool.and_false, Bool.false_eq_true, ↓reduceIte] at hMem ⊢
                  exact hInv.memberCertified rev.targetId e hMem
            · simp only [decide_eq_false hp, Bool.false_and, Bool.false_eq_true, ↓reduceIte] at hMem ⊢
              exact hInv.memberCertified p e hMem
          · intro p e revE hMem hRevP
            dsimp only at hMem hRevP
            by_cases hp : p = rev.targetId
            · subst hp
              simp only [↓reduceIte] at hRevP
              injection hRevP with hMax
              cases hOldMem : g₁.members rev.targetId with
              | none => simp [hOldMem] at hMem
              | some mEpoch =>
                  by_cases hle : mEpoch ≤ rev.epoch
                  · simp [hOldMem, hle] at hMem
                  · simp only [hOldMem, decide_eq_false hle, decide_true, Bool.and_false,
                      Bool.false_eq_true, ↓reduceIte] at hMem
                    injection hMem with hEqE
                    subst hEqE
                    cases hOldRev : g₁.revocations rev.targetId with
                    | none =>
                        simp only [hOldRev] at hMax
                        rw [← hMax]
                        exact Nat.lt_of_not_ge hle
                    | some oldRev =>
                        simp only [hOldRev] at hMax
                        have hGtOld := hInv.memberExceedsRevocation rev.targetId mEpoch oldRev hOldMem hOldRev
                        rw [← hMax]
                        exact Nat.max_lt.mpr ⟨hGtOld, Nat.lt_of_not_ge hle⟩
            · simp only [hp, ↓reduceIte] at hRevP
              simp only [decide_eq_false hp, Bool.false_and, Bool.false_eq_true, ↓reduceIte] at hMem
              exact hInv.memberExceedsRevocation p e revE hMem hRevP
          · intro p hOn
            dsimp only at hOn ⊢
            by_cases hp : p = rev.targetId
            · subst hp
              cases hEv : (match g₁.members rev.targetId with | some mEpoch => decide (mEpoch ≤ rev.epoch) | none => false) with
              | true => simp [hEv] at hOn
              | false =>
                  simp only [hEv, decide_true, Bool.and_false, Bool.false_eq_true, ↓reduceIte] at hOn ⊢
                  exact hInv.onlineCoherent rev.targetId hOn
            · simp only [decide_eq_false hp, Bool.false_and, Bool.false_eq_true, ↓reduceIte] at hOn ⊢
              exact hInv.onlineCoherent p hOn
          · intro hDis2
            simp at hDis2
        · have hChkF : checkRevokeCert g₁.groupId g₁.creatorId rev = false :=
            Bool.eq_false_iff.mpr hChk
          simp [hChkF] at hRev
  | disconnect peer =>
      refine ⟨hInv.idFixed, hInv.memberCertified, hInv.memberExceedsRevocation, ?_, ?_⟩
      · intro p hOn
        dsimp [disconnectMember] at hOn ⊢
        by_cases hp : p = peer
        · simp [hp] at hOn
        · simp only [hp, ↓reduceIte] at hOn
          exact hInv.onlineCoherent p hOn
      · intro hDis p
        obtain ⟨hm, hon, hsk⟩ := hInv.dissolvedEmpty hDis p
        refine ⟨hm, ?_, hsk⟩
        dsimp [disconnectMember]
        split <;> simp [hon]
  | rotate hRot =>
      unfold rotateSenderKey at hRot
      split at hRot
      · cases hRot
      · rename_i hNotDis
        injection hRot with hEq
        subst hEq
        refine ⟨hInv.idFixed, hInv.memberCertified, hInv.memberExceedsRevocation,
                hInv.onlineCoherent, ?_⟩
        intro hDis
        exact False.elim (hNotDis hDis)
  | dissolve cert hDis =>
      unfold dissolveGroup at hDis
      split at hDis
      · cases hDis
      · split at hDis
        · cases hDis
        · injection hDis with hEq
          subst hEq
          refine ⟨hInv.idFixed, ?_, ?_, ?_, ?_⟩
          · intro _ _ hMem; cases hMem
          · intro _ _ _ hMem; cases hMem
          · intro _ hOn; cases hOn
          · intro _ _; exact ⟨rfl, rfl, rfl⟩

theorem groupReach_inv {gid creator : Nat} {g : GroupState}
    (hReach : GroupReach gid creator g) : GroupInv gid creator g := by
  induction hReach with
  | init => exact init_group_inv gid creator
  | step _ hStep ih => exact groupStep_preserves_inv ih hStep

/-- 2. Every active member in any reachable group state holds a creator-signed certificate
    whose epoch strictly exceeds any recorded revocation epoch for that peer. -/
theorem peer_membership_requires_creator_cert {gid creator : Nat} {g : GroupState}
    (hReach : GroupReach gid creator g) (p : PeerId) (e : Epoch) (hMem : g.members p = some e) :
    (∃ c, g.certs p = some c ∧ ValidMemberCert gid creator c ∧ c.memberId = p ∧ c.epoch = e) ∧
    (∀ revE, g.revocations p = some revE → e > revE) := by
  have hInv := groupReach_inv hReach
  exact ⟨hInv.memberCertified p e hMem, fun revE hRev => hInv.memberExceedsRevocation p e revE hMem hRev⟩

/-- 3. Revocation monotonicity and online routing coherence:
    (A) Revocation epochs never decrease;
    (B) A stale lower-epoch revocation (`rev.epoch < mEpoch`) NEVER evicts a higher-epoch
        active member from membership OR online routing;
    (C) A valid dominating revocation (`mEpoch ≤ rev.epoch`) removes BOTH membership AND online presence;
    (D) Online routing roster is always a subset of verified members on reachable states. -/
theorem revocation_epoch_monotone_and_online_coherence
    {gid creator : Nat} {g g' : GroupState} (hReach : GroupReach gid creator g)
    (rev : RevokeCert) (hApply : applyRevocation g rev = some g') :
    (∀ p oldRev, g.revocations p = some oldRev →
      ∃ newRev, g'.revocations p = some newRev ∧ oldRev ≤ newRev) ∧
    (∀ mEpoch, g.members rev.targetId = some mEpoch → g.online rev.targetId = true →
      rev.epoch < mEpoch →
      g'.members rev.targetId = some mEpoch ∧ g'.online rev.targetId = true) ∧
    (∀ mEpoch, g.members rev.targetId = some mEpoch →
      mEpoch ≤ rev.epoch →
      g'.members rev.targetId = none ∧ g'.online rev.targetId = false) ∧
    (∀ p, g'.online p = true → (g'.members p).isSome = true) := by
  have hReach' : GroupReach gid creator g' := GroupReach.step hReach (GroupStep.revoke rev hApply)
  have hInv' := groupReach_inv hReach'
  unfold applyRevocation at hApply
  split at hApply
  · cases hApply
  · split at hApply
    · cases hApply
    · injection hApply with hEq
      subst hEq
      refine ⟨?_, ?_, ?_, hInv'.onlineCoherent⟩
      · intro p oldRev hOld
        dsimp only
        by_cases hp : p = rev.targetId
        · subst hp
          simp only [↓reduceIte, hOld]
          exact ⟨max oldRev rev.epoch, rfl, Nat.le_max_left _ _⟩
        · simp only [hp, ↓reduceIte]
          exact ⟨oldRev, hOld, Nat.le_refl _⟩
      · intro mEpoch hMem hOn hStale
        have hNotLe : ¬ mEpoch ≤ rev.epoch := Nat.not_le.mpr hStale
        dsimp only
        simp [hMem, hNotLe, hOn]
      · intro mEpoch hMem hDom
        dsimp only
        simp [hMem, hDom]

/-- 4. Dissolution is terminal: once `g.dissolved = true`, no transition can succeed or
    clear `dissolved`, and every peer remains absent from membership and online presence. -/
theorem dissolution_is_terminal {gid creator : Nat} {g : GroupState}
    (hReach : GroupReach gid creator g) (hDis : g.dissolved = true)
    (mc : MemberCert) (rc : RevokeCert) (dc : DissolveCert) :
    joinGroup g mc = none ∧
    applyRevocation g rc = none ∧
    rotateSenderKey g = none ∧
    dissolveGroup g dc = none ∧
    (∀ p, g.members p = none ∧ g.online p = false ∧ g.senderKeyRecipients p = false) := by
  have hInv := groupReach_inv hReach
  exact ⟨by simp [joinGroup, hDis],
         by simp [applyRevocation, hDis],
         by simp [rotateSenderKey, hDis],
         by simp [dissolveGroup, hDis],
         hInv.dissolvedEmpty hDis⟩

/-- 5. Post-removal Sender Key rotation secrecy: after a member is validly removed (`mEpoch ≤ rev.epoch`)
    and the Sender Key rotates to `epoch' > epoch`, the removed member is excluded from the new
    Sender Key distribution set. -/
theorem removed_member_post_rotation_secrecy
    (g gRev gRot : GroupState) (rev : RevokeCert) (mEpoch : Epoch)
    (hMem : g.members rev.targetId = some mEpoch)
    (hDom : mEpoch ≤ rev.epoch)
    (hRev : applyRevocation g rev = some gRev)
    (hRot : rotateSenderKey gRev = some gRot) :
    gRot.senderKeyEpoch > gRev.senderKeyEpoch ∧
    gRot.senderKeyRecipients rev.targetId = false := by
  have hRemoved : gRev.members rev.targetId = none := by
    unfold applyRevocation at hRev
    split at hRev
    · cases hRev
    · split at hRev
      · cases hRev
      · injection hRev with hEq
        subst hEq
        simp [hMem, hDom]
  unfold rotateSenderKey at hRot
  split at hRot
  · cases hRot
  · injection hRot with hEq
    subst hEq
    refine ⟨Nat.lt_succ_self _, ?_⟩
    simp [hRemoved]

/-! ## Delegated V5 groups

After the first signed role change, admission certificates are immutable records.
Rejoining checks the original admission. The current owner controls roles and
dissolution independently of who signed an admission. An administrator's grant
is bound to the membership epoch and never passes to a later admission.
-/

structure Roles where
  owner : PeerId
  revision : Nat
  grants : PeerId → Option Epoch

inductive RoleAction
  | promote
  | demote
  | transfer
  deriving DecidableEq

structure RoleChange where
  groupId : GroupId
  signer : PeerId
  target : PeerId
  memberEpoch : Epoch
  revision : Nat
  action : RoleAction
  sigValid : Bool

def admin (g : GroupState) (r : Roles) (p : PeerId) : Bool :=
  match g.members p with
  | some e => decide (r.grants p = some e)
  | none => false

def canRemove (g : GroupState) (r : Roles) (sender target : PeerId) : Bool :=
  !g.dissolved && decide (target ≠ r.owner) && decide (target ≠ sender) &&
  (decide (sender = r.owner) || (admin g r sender && !admin g r target && (g.members target).isSome))

def applyRoleChange (g : GroupState) (r : Roles) (c : RoleChange) : Option Roles :=
  if !g.dissolved && c.sigValid && decide (g.groupId = c.groupId) &&
      decide (c.signer = r.owner) && (g.members r.owner).isSome &&
      decide (c.target ≠ r.owner) && decide (g.members c.target = some c.memberEpoch) &&
      decide (c.revision = r.revision + 1) && decide (c.revision ≤ MASSIMI_CAMBI_RUOLO) &&
      (decide (c.action = .transfer) || decide (admin g r c.target = decide (c.action = .demote)))
  then
    some {
      owner := if c.action = .transfer then c.target else r.owner
      revision := c.revision
      grants := fun p => if p = c.target then
                (if c.action = .promote then some c.memberEpoch else none)
              else r.grants p }
  else none

theorem owner_only_roles (g : GroupState) (r : Roles) (c : RoleChange)
    (h : c.signer ≠ r.owner) : applyRoleChange g r c = none := by
  simp [applyRoleChange, h]

theorem stale_revision_rejected (g : GroupState) (r : Roles) (c : RoleChange)
    (h : c.revision ≤ r.revision) : applyRoleChange g r c = none := by
  have hn : c.revision ≠ r.revision + 1 := by omega
  simp [applyRoleChange, hn]

theorem transfer_changes_authority (g : GroupState) (r r' : Roles) (c : RoleChange)
    (ht : c.action = .transfer) (h : applyRoleChange g r c = some r') :
    r'.owner = c.target ∧ r'.grants c.target = none ∧ r'.revision = c.revision := by
  unfold applyRoleChange at h
  split at h
  · injection h with he
    subst r'
    simp [ht]
  · cases h

theorem owner_is_protected (g : GroupState) (r : Roles) (sender : PeerId) :
    canRemove g r sender r.owner = false := by
  simp [canRemove]

theorem admins_cannot_remove_each_other (g : GroupState) (r : Roles) (sender target : PeerId)
    (hn : sender ≠ r.owner) (ha : admin g r target = true) :
    canRemove g r sender target = false := by
  simp [canRemove, hn, ha]

theorem readmission_drops_grant (g : GroupState) (r : Roles) (p : PeerId) (old fresh : Epoch)
    (ha : r.grants p = some old) (hm : g.members p = some fresh) (hn : old < fresh) :
    admin g r p = false := by
  simp [admin, hm, ha, Nat.ne_of_lt hn]

end Tacitus.GroupMembership
