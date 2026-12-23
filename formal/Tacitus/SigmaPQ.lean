import Tacitus.Constants

/-!
# Tacitus V5 SIGMA-I Hybrid Post-Quantum Handshake

Models the 3-message SIGMA-I PQ handshake (`Offer -> Response -> Confirm`)
from `protocol/src/ratchet/handshake.rs` and the client-side session manager
(`UiSessionStatus`: `assente | negoziazione | pronta` + pending offer staging).

Proves:
1. `session_fsm_valid_reachability`: `Ready` (`pronta`) is reachable only via a
   mutually authenticated dual-signature handshake over a single matching transcript.
2. `transcript_role_separation`: A responder signature (`'R'`) can never validate as
   an initiator signature (`'I'`), and vice versa.
3. `identity_and_session_binding`: Initiator and responder reaching `Ready` over the
   same transcript bind identical `sessionId`, swapped `(own, peer)` identities, and KEM inputs.
4. `wrong_sid_non_poisoning`: A frame with an unexpected `sessionId` leaves waiting
   handshake states intact and never transitions them to `poisoned`.
5. `non_destructive_offer_on_ready`: An unauthenticated `Offer` arriving on a `Ready`
   session stages a `pending` handshake without destroying the active session until
   an authenticated `Confirm` completes.
-/

namespace Tacitus.SigmaPQ

open Tacitus.Constants

abbrev IdentityId := Nat
abbrev SessionId := Nat
abbrev KeyId := Nat

/-- Handshake role tag matching `b'I'` (73) and `b'R'` (82) in `role_signature_payload`. -/
inductive HandshakeRole where
  | initiator
  | responder
  deriving DecidableEq, Repr

/-- Exact ASCII byte appended to the handshake transcript for role separation. -/
def HandshakeRole.tagByte : HandshakeRole → Nat
  | .initiator => 73 -- 'I'
  | .responder => 82 -- 'R'

/-- Frontend Redux UI projection of a peer secure session (`StatoSessioneSicura`). -/
inductive UiSessionStatus where
  | assente
  | negoziazione
  | pronta
  deriving DecidableEq, Repr

/-- Canonical SIGMA-I handshake transcript (`protocol/src/ratchet/handshake.rs`). -/
structure Transcript where
  sessionId : SessionId
  initiator : IdentityId
  responder : IdentityId
  offerEk : KeyId
  hybridKemCt : KeyId
  responderRatchetEk : KeyId
  deriving DecidableEq, Repr

/-- Extra KEM fields signed by the initiator in `Confirm`. -/
structure ConfirmExtra where
  initiatorRatchetCt : KeyId
  initiatorNextEk : KeyId
  deriving DecidableEq, Repr

/-- Exact domain-separated payload signed by each handshake party (`role_signature_payload`). -/
structure RoleSignInput where
  transcript : Transcript
  role : HandshakeRole
  confirmExtra : Option ConfirmExtra
  deriving DecidableEq, Repr

/-- Suite `0x05` composite signature verification outcome (`ECDSA P-256 AND ML-DSA-65`). -/
structure HybridSignature where
  suite : Nat
  p256Valid : Bool
  mldsa65Valid : Bool
  signer : IdentityId
  signedInput : RoleSignInput
  deriving DecidableEq, Repr

/-- Strict logical AND hybrid signature predicate (`protocol/src/pqc.rs::verify_hybrid_signature`). -/
def ValidHybridSig (expectedSigner : IdentityId) (expectedInput : RoleSignInput)
    (sig : HybridSignature) : Prop :=
  sig.suite = CRYPTO_SUITE_V5 ∧
  sig.p256Valid = true ∧
  sig.mldsa65Valid = true ∧
  sig.signer = expectedSigner ∧
  sig.signedInput = expectedInput

/-- Decidable check mirroring `ValidHybridSig`. -/
def checkHybridSig (expectedSigner : IdentityId) (expectedInput : RoleSignInput)
    (sig : HybridSignature) : Bool :=
  decide (sig.suite = CRYPTO_SUITE_V5) &&
  sig.p256Valid &&
  sig.mldsa65Valid &&
  decide (sig.signer = expectedSigner) &&
  decide (sig.signedInput = expectedInput)

theorem checkHybridSig_iff (expectedSigner : IdentityId) (expectedInput : RoleSignInput)
    (sig : HybridSignature) :
    checkHybridSig expectedSigner expectedInput sig = true ↔
    ValidHybridSig expectedSigner expectedInput sig := by
  unfold checkHybridSig ValidHybridSig
  simp only [Bool.and_eq_true, decide_eq_true_eq, and_assoc]

/-- Protocol handshake state machine (`protocol/src/ratchet/mod.rs::SessionState`). -/
inductive ProtoSessionState where
  | absent
  | initiatorWaiting (own peer : IdentityId) (sid : SessionId) (offerEk : KeyId)
  | initiatorSigning (own peer : IdentityId) (sid : SessionId) (tr : Transcript)
      (respSig : HybridSignature)
  | responderSigning (own peer : IdentityId) (sid : SessionId) (tr : Transcript)
  | responderWaiting (own peer : IdentityId) (sid : SessionId) (tr : Transcript)
      (respSig : HybridSignature)
  | ready (role : HandshakeRole) (own peer : IdentityId) (sid : SessionId) (tr : Transcript)
      (respSig initSig : HybridSignature)
  | poisoned
  deriving DecidableEq, Repr

/-- Projection from protocol state to UI session badge status. -/
def uiStatusOf : ProtoSessionState → UiSessionStatus
  | .absent => .assente
  | .poisoned => .assente
  | .initiatorWaiting .. => .negoziazione
  | .initiatorSigning .. => .negoziazione
  | .responderSigning .. => .negoziazione
  | .responderWaiting .. => .negoziazione
  | .ready .. => .pronta

/-- Well-formedness and authentication transition relation for a single SIGMA-I PQ session. -/
inductive ProtoStep : ProtoSessionState → ProtoSessionState → Prop where
  | startInitiator (own peer : IdentityId) (sid : SessionId) (offerEk : KeyId)
      (hne : own ≠ peer) :
      ProtoStep .absent (.initiatorWaiting own peer sid offerEk)
  | receiveOfferResponder (own peer : IdentityId) (sid : SessionId)
      (offerEk kemCt respRatchetEk : KeyId) (hne : own ≠ peer) :
      ProtoStep .absent
        (.responderSigning own peer sid
          ⟨sid, peer, own, offerEk, kemCt, respRatchetEk⟩)
  | responderCompleteSig (own peer : IdentityId) (sid : SessionId) (tr : Transcript)
      (respSig : HybridSignature)
      (hvalid : ValidHybridSig own ⟨tr, .responder, none⟩ respSig) :
      ProtoStep (.responderSigning own peer sid tr)
        (.responderWaiting own peer sid tr respSig)
  | initiatorReceiveResponse (own peer : IdentityId) (sid : SessionId) (offerEk : KeyId)
      (kemCt respRatchetEk : KeyId) (respSig : HybridSignature)
      (hvalid : ValidHybridSig peer
        ⟨⟨sid, own, peer, offerEk, kemCt, respRatchetEk⟩, .responder, none⟩ respSig) :
      ProtoStep (.initiatorWaiting own peer sid offerEk)
        (.initiatorSigning own peer sid
          ⟨sid, own, peer, offerEk, kemCt, respRatchetEk⟩ respSig)
  | initiatorCompleteSig (own peer : IdentityId) (sid : SessionId) (tr : Transcript)
      (respSig initSig : HybridSignature) (ce : ConfirmExtra)
      (hvalid : ValidHybridSig own ⟨tr, .initiator, some ce⟩ initSig) :
      ProtoStep (.initiatorSigning own peer sid tr respSig)
        (.ready .initiator own peer sid tr respSig initSig)
  | responderReceiveConfirm (own peer : IdentityId) (sid : SessionId) (tr : Transcript)
      (respSig initSig : HybridSignature) (ce : ConfirmExtra)
      (hvalid : ValidHybridSig peer ⟨tr, .initiator, some ce⟩ initSig) :
      ProtoStep (.responderWaiting own peer sid tr respSig)
        (.ready .responder own peer sid tr respSig initSig)
  | authFailurePoison (st : ProtoSessionState) :
      (match st with
       | .initiatorWaiting .. | .responderWaiting .. => True
       | _ => False) →
      ProtoStep st .poisoned

/-- Reflexive-transitive reachability from `.absent`. -/
inductive ProtoReach : ProtoSessionState → Prop where
  | init : ProtoReach .absent
  | step {s₁ s₂ : ProtoSessionState} : ProtoReach s₁ → ProtoStep s₁ s₂ → ProtoReach s₂

/-! ## 1. Dual-Signature & Role-Separation Theorems -/

theorem valid_hybrid_sig_requires_both_components (signer : IdentityId)
    (inp : RoleSignInput) (sig : HybridSignature)
    (h : ValidHybridSig signer inp sig) :
    sig.suite = CRYPTO_SUITE_V5 ∧ sig.p256Valid = true ∧ sig.mldsa65Valid = true :=
  ⟨h.1, h.2.1, h.2.2.1⟩

/-- Responder role byte `'R'` and initiator role byte `'I'` are strictly distinct. -/
theorem role_tag_bytes_distinct :
    HandshakeRole.responder.tagByte ≠ HandshakeRole.initiator.tagByte := by
  decide

/-- A signature created for Responder (`'R'`) can never validate as an Initiator (`'I'`)
    signature, even over the exact same transcript and signer identity. -/
theorem transcript_role_separation (signer : IdentityId) (tr : Transcript)
    (ceR ceI : Option ConfirmExtra) (sig : HybridSignature)
    (hResp : ValidHybridSig signer ⟨tr, .responder, ceR⟩ sig) :
    ¬ ValidHybridSig signer ⟨tr, .initiator, ceI⟩ sig := by
  intro hInit
  have hEq : RoleSignInput.mk tr .responder ceR = RoleSignInput.mk tr .initiator ceI :=
    hResp.2.2.2.2.symm.trans hInit.2.2.2.2
  cases hEq

/-! ## 2. Session FSM Reachability & Mutual Authentication Invariant -/

/-- Structural safety invariant holding on every reachable `ProtoSessionState`. -/
def StateInv : ProtoSessionState → Prop
  | .absent => True
  | .poisoned => True
  | .initiatorWaiting own peer _ _ => own ≠ peer
  | .initiatorSigning own peer sid tr respSig =>
      own ≠ peer ∧
      tr.sessionId = sid ∧
      tr.initiator = own ∧
      tr.responder = peer ∧
      ValidHybridSig peer ⟨tr, .responder, none⟩ respSig
  | .responderSigning own peer sid tr =>
      own ≠ peer ∧
      tr.sessionId = sid ∧
      tr.initiator = peer ∧
      tr.responder = own
  | .responderWaiting own peer sid tr respSig =>
      own ≠ peer ∧
      tr.sessionId = sid ∧
      tr.initiator = peer ∧
      tr.responder = own ∧
      ValidHybridSig own ⟨tr, .responder, none⟩ respSig
  | .ready role own peer sid tr respSig initSig =>
      own ≠ peer ∧
      tr.sessionId = sid ∧
      match role with
      | .initiator =>
          tr.initiator = own ∧
          tr.responder = peer ∧
          ValidHybridSig peer ⟨tr, .responder, none⟩ respSig ∧
          ∃ ce, ValidHybridSig own ⟨tr, .initiator, some ce⟩ initSig
      | .responder =>
          tr.initiator = peer ∧
          tr.responder = own ∧
          ValidHybridSig own ⟨tr, .responder, none⟩ respSig ∧
          ∃ ce, ValidHybridSig peer ⟨tr, .initiator, some ce⟩ initSig

private theorem protoStep_preserves_inv {s₁ s₂ : ProtoSessionState}
    (hInv : StateInv s₁) (hStep : ProtoStep s₁ s₂) : StateInv s₂ := by
  cases hStep with
  | startInitiator _ _ _ _ hne => exact hne
  | receiveOfferResponder _ _ _ _ _ _ hne => exact ⟨hne, rfl, rfl, rfl⟩
  | responderCompleteSig _ _ _ _ _ hvalid =>
      obtain ⟨hne, hsid, hinit, hresp⟩ := hInv
      exact ⟨hne, hsid, hinit, hresp, hvalid⟩
  | initiatorReceiveResponse _ _ _ _ _ _ _ hvalid =>
      exact ⟨hInv, rfl, rfl, rfl, hvalid⟩
  | initiatorCompleteSig _ _ _ _ _ _ ce hvalid =>
      obtain ⟨hne, hsid, hinit, hresp, hrespSig⟩ := hInv
      exact ⟨hne, hsid, hinit, hresp, hrespSig, ce, hvalid⟩
  | responderReceiveConfirm _ _ _ _ _ _ ce hvalid =>
      obtain ⟨hne, hsid, hinit, hresp, hrespSig⟩ := hInv
      exact ⟨hne, hsid, hinit, hresp, hrespSig, ce, hvalid⟩
  | authFailurePoison _ _ => trivial

theorem protoReach_inv {st : ProtoSessionState} (hReach : ProtoReach st) : StateInv st := by
  induction hReach with
  | init => trivial
  | step _ hStep ih => exact protoStep_preserves_inv ih hStep

/-- `Ready` (`UiSessionStatus.pronta`) is reachable ONLY via mutually authenticated
    both-side dual hybrid signatures bound to a single matching transcript and `sessionId`. -/
theorem session_fsm_valid_reachability (role : HandshakeRole) (own peer : IdentityId)
    (sid : SessionId) (tr : Transcript) (respSig initSig : HybridSignature)
    (hReach : ProtoReach (.ready role own peer sid tr respSig initSig)) :
    uiStatusOf (.ready role own peer sid tr respSig initSig) = .pronta ∧
    own ≠ peer ∧
    tr.sessionId = sid ∧
    ValidHybridSig tr.responder ⟨tr, .responder, none⟩ respSig ∧
    ∃ ce, ValidHybridSig tr.initiator ⟨tr, .initiator, some ce⟩ initSig := by
  have hInv := protoReach_inv hReach
  cases role with
  | initiator =>
      obtain ⟨hne, hsid, hinit, hresp, hrespSig, ce, hinitSig⟩ := hInv
      refine ⟨rfl, hne, hsid, ?_, ce, ?_⟩
      · simpa [hresp] using hrespSig
      · simpa [hinit] using hinitSig
  | responder =>
      obtain ⟨hne, hsid, hinit, hresp, hrespSig, ce, hinitSig⟩ := hInv
      refine ⟨rfl, hne, hsid, ?_, ce, ?_⟩
      · simpa [hresp] using hrespSig
      · simpa [hinit] using hinitSig

/-- If initiator and responder both reach `Ready` over the same transcript `tr`,
    their identities, roles, and `sessionId` are uniquely and mutually bound. -/
theorem identity_and_session_binding
    (ownI peerI ownR peerR : IdentityId) (sidI sidR : SessionId) (tr : Transcript)
    (respSigI initSigI respSigR initSigR : HybridSignature)
    (hI : ProtoReach (.ready .initiator ownI peerI sidI tr respSigI initSigI))
    (hR : ProtoReach (.ready .responder ownR peerR sidR tr respSigR initSigR)) :
    sidI = sidR ∧ ownI = peerR ∧ peerI = ownR ∧ ownI ≠ peerI := by
  have hInvI := protoReach_inv hI
  have hInvR := protoReach_inv hR
  obtain ⟨hneI, hsidI, hinitI, hrespI, _, _⟩ := hInvI
  obtain ⟨_, hsidR, hinitR, hrespR, _, _⟩ := hInvR
  exact ⟨hsidI.symm.trans hsidR, hinitI.symm.trans hinitR, hrespI.symm.trans hrespR, hneI⟩

/-! ## 3. Wrong-Session-ID Non-Poisoning -/

/-- Incoming Response frame delivered to `InitiatorWaiting`. -/
structure ResponseFrame where
  sessionId : SessionId
  hybridKemCt : KeyId
  responderRatchetEk : KeyId
  signature : HybridSignature
  deriving DecidableEq, Repr

/-- Incoming Confirm frame delivered to `ResponderWaiting`. -/
structure ConfirmFrame where
  sessionId : SessionId
  extra : ConfirmExtra
  signature : HybridSignature
  deriving DecidableEq, Repr

/-- Processes a `Response` frame on `ProtoSessionState`.
    A mismatched `sessionId` is ignored cleanly without poisoning the waiting handshake. -/
def handleResponse (st : ProtoSessionState) (frame : ResponseFrame) : ProtoSessionState :=
  match st with
  | .initiatorWaiting own peer sid offerEk =>
      if frame.sessionId != sid then
        -- Non-poisoning: stale/cross-session frame leaves waiting state untouched.
        st
      else
        let tr : Transcript := ⟨sid, own, peer, offerEk, frame.hybridKemCt, frame.responderRatchetEk⟩
        if checkHybridSig peer ⟨tr, .responder, none⟩ frame.signature then
          .initiatorSigning own peer sid tr frame.signature
        else
          .poisoned
  | other => other

/-- Processes a `Confirm` frame on `ProtoSessionState`.
    A mismatched `sessionId` is ignored cleanly without poisoning the waiting handshake. -/
def handleConfirm (st : ProtoSessionState) (frame : ConfirmFrame) : ProtoSessionState :=
  match st with
  | .responderWaiting own peer sid tr respSig =>
      if frame.sessionId != sid then
        -- Non-poisoning: stale/cross-session frame leaves waiting state untouched.
        st
      else
        if checkHybridSig peer ⟨tr, .initiator, some frame.extra⟩ frame.signature then
          .ready .responder own peer sid tr respSig frame.signature
        else
          .poisoned
  | other => other

/-- A `Response` or `Confirm` carrying a wrong `session_id` leaves any waiting handshake
    completely intact and NEVER transitions the state to `poisoned`. -/
theorem wrong_sid_non_poisoning
    (own peer : IdentityId) (sid : SessionId) (offerEk : KeyId)
    (tr : Transcript) (respSig : HybridSignature)
    (rf : ResponseFrame) (cf : ConfirmFrame)
    (hNeR : rf.sessionId ≠ sid) (hNeC : cf.sessionId ≠ sid) :
    handleResponse (.initiatorWaiting own peer sid offerEk) rf =
      .initiatorWaiting own peer sid offerEk ∧
    handleResponse (.initiatorWaiting own peer sid offerEk) rf ≠ .poisoned ∧
    handleConfirm (.responderWaiting own peer sid tr respSig) cf =
      .responderWaiting own peer sid tr respSig ∧
    handleConfirm (.responderWaiting own peer sid tr respSig) cf ≠ .poisoned := by
  have hBneR : (rf.sessionId != sid) = true := bne_iff_ne.mpr hNeR
  have hBneC : (cf.sessionId != sid) = true := bne_iff_ne.mpr hNeC
  simp [handleResponse, handleConfirm, hBneR, hBneC]

/-! ## 4. Non-Destructive Offer Staging on a Ready Session -/

/-- Incoming unauthenticated `Offer` frame. -/
structure OfferFrame where
  sessionId : SessionId
  offerEk : KeyId
  deriving DecidableEq, Repr

/-- Per-peer session slot supporting staged re-keying without tearing down an active `Ready` session. -/
structure PeerSessionManager where
  active : ProtoSessionState
  pending : Option ProtoSessionState
  deriving DecidableEq, Repr

/-- Receives an unauthenticated `Offer`. If `active` is already `Ready`, stages the responder
    handshake in `pending` and leaves `active` completely intact. -/
def receiveOfferOnManager (mgr : PeerSessionManager) (own peer : IdentityId)
    (offer : OfferFrame) (kemCt respRatchetEk : KeyId) (respSig : HybridSignature) :
    PeerSessionManager :=
  let tr : Transcript := ⟨offer.sessionId, peer, own, offer.offerEk, kemCt, respRatchetEk⟩
  let staged := ProtoSessionState.responderWaiting own peer offer.sessionId tr respSig
  match mgr.active with
  | .ready .. =>
      { active := mgr.active, pending := some staged }
  | _ =>
      { active := staged, pending := none }

/-- Promotes `pending` to `active` ONLY upon receiving an authenticated `Confirm` matching
    the pending responder handshake; otherwise leaves `active` untouched. -/
def promotePendingOnConfirm (mgr : PeerSessionManager) (cf : ConfirmFrame) :
    PeerSessionManager :=
  match mgr.pending with
  | some (.responderWaiting own peer sid tr respSig) =>
      if cf.sessionId = sid ∧ checkHybridSig peer ⟨tr, .initiator, some cf.extra⟩ cf.signature then
        { active := .ready .responder own peer sid tr respSig cf.signature, pending := none }
      else
        mgr
  | _ => mgr

/-- An unauthenticated `Offer` received on a `Ready` session never destroys or downgrades
    the active session, and an unauthenticated `Confirm` can never replace it. -/
theorem non_destructive_offer_on_ready
    (role : HandshakeRole) (own peer : IdentityId) (sid : SessionId) (tr : Transcript)
    (respSig initSig : HybridSignature) (pending0 : Option ProtoSessionState)
    (offer : OfferFrame) (kemCt respRatchetEk : KeyId) (stagedSig : HybridSignature)
    (cf : ConfirmFrame) :
    let activeReady := ProtoSessionState.ready role own peer sid tr respSig initSig
    let mgr0 : PeerSessionManager := ⟨activeReady, pending0⟩
    let mgr1 := receiveOfferOnManager mgr0 own peer offer kemCt respRatchetEk stagedSig
    mgr1.active = activeReady ∧
    uiStatusOf mgr1.active = .pronta ∧
    (¬ ValidHybridSig peer ⟨⟨offer.sessionId, peer, own, offer.offerEk, kemCt, respRatchetEk⟩,
        .initiator, some cf.extra⟩ cf.signature →
      (promotePendingOnConfirm mgr1 cf).active = activeReady) := by
  intro activeReady mgr0 mgr1
  refine ⟨rfl, rfl, ?_⟩
  intro hNotValid
  have hFalse : checkHybridSig peer
      ⟨⟨offer.sessionId, peer, own, offer.offerEk, kemCt, respRatchetEk⟩,
        .initiator, some cf.extra⟩ cf.signature = false := by
    cases hChk : checkHybridSig peer
        ⟨⟨offer.sessionId, peer, own, offer.offerEk, kemCt, respRatchetEk⟩,
          .initiator, some cf.extra⟩ cf.signature with
    | false => rfl
    | true =>
        exact False.elim (hNotValid ((checkHybridSig_iff _ _ _).mp hChk))
  simp [mgr1, mgr0, receiveOfferOnManager, promotePendingOnConfirm, activeReady, hFalse]

end Tacitus.SigmaPQ
