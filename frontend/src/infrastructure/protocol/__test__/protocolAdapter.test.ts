import { beforeAll, describe, expect, it } from 'vitest';
import { parseGroupId } from '../../../domain/gruppi';
import {
  createIdentity,
  sign,
  type LocalIdentity,
} from '../../identity/identityProvider';
import { initProtocolForTest } from '../initProtocolForTest';
import {
  deriveIdentitySummary,
  generateGroupId,
  groupDissolvePayload,
  groupMemberPayload,
  groupRevokePayload,
  reconnectReceiptPayload,
  verifyGroupDissolveCertificate,
  verifyGroupMemberCertificate,
  verifyGroupRevocationCertificate,
  verifyReconnectReceiptSignature,
  withVerifiedCreatorIdentity,
} from '../protocolAdapter';

describe('protocolAdapter', () => {
  let alice: LocalIdentity;
  let bob: LocalIdentity;

  beforeAll(async () => {
    initProtocolForTest();
    alice = await createIdentity('alice_proto');
    bob = await createIdentity('bob_proto');
  });

  it('deriva Tacitus ID e nickname canonico con rilascio automatico del documento WASM', () => {
    // Given / When
    const summary = deriveIdentitySummary('  Alice_Proto ', alice.publicKey);

    // Then
    expect(summary.nickname).toBe('alice_proto');
    expect(summary.tacitusId).toBe(alice.tacitusId);
  });

  it('verifica certificati di appartenenza, revoca e scioglimento del gruppo e rifiuta firme o creatori falsificati', async () => {
    // Given
    const groupId = parseGroupId(generateGroupId());
    const memberSig = await sign(
      alice,
      groupMemberPayload(groupId, alice.tacitusId, bob.tacitusId, 1n, 'Team'),
    );
    const revokeSig = await sign(
      alice,
      groupRevokePayload(groupId, alice.tacitusId, bob.tacitusId, 2n),
    );
    const dissolveSig = await sign(
      alice,
      groupDissolvePayload(groupId, alice.tacitusId),
    );
    const forgedSig = new Uint8Array(64).fill(9);

    // When / Then: verifiche valide
    expect(
      verifyGroupMemberCertificate({
        groupId,
        creatorId: alice.tacitusId,
        creatorNickname: alice.nickname,
        creatorPublicKey: alice.publicKey,
        memberId: bob.tacitusId,
        epoch: 1,
        groupName: 'Team',
        signature: memberSig,
      }),
    ).toBe(true);
    expect(
      verifyGroupRevocationCertificate({
        groupId,
        creatorId: alice.tacitusId,
        creatorNickname: alice.nickname,
        creatorPublicKey: alice.publicKey,
        revokedMemberId: bob.tacitusId,
        epoch: 2,
        signature: revokeSig,
      }),
    ).toBe(true);
    expect(
      verifyGroupDissolveCertificate({
        groupId,
        creatorId: alice.tacitusId,
        creatorNickname: alice.nickname,
        creatorPublicKey: alice.publicKey,
        signature: dissolveSig,
      }),
    ).toBe(true);

    // When / Then: firma falsificata o creatorId non corrispondente restituiscono false / undefined
    expect(
      verifyGroupMemberCertificate({
        groupId,
        creatorId: alice.tacitusId,
        creatorNickname: alice.nickname,
        creatorPublicKey: alice.publicKey,
        memberId: bob.tacitusId,
        epoch: 1,
        groupName: 'Team',
        signature: forgedSig,
      }),
    ).toBe(false);
    expect(
      withVerifiedCreatorIdentity(
        bob.tacitusId,
        alice.nickname,
        alice.publicKey,
        () => true,
      ),
    ).toBeUndefined();
  });

  it('verifica la ricevuta di riconnessione con rilascio automatico e rifiuta firme o identità non corrispondenti', async () => {
    // Given
    const payload = reconnectReceiptPayload(bob.tacitusId, alice.tacitusId);
    const signature = await sign(alice, payload);

    // When
    const verified = verifyReconnectReceiptSignature({
      beneficiaryId: bob.tacitusId,
      signerId: alice.tacitusId,
      signerNickname: alice.nickname,
      signerPublicKey: alice.publicKey,
      signature,
    });

    // Then
    expect(verified).toEqual({ nickname: alice.nickname });
    expect(() =>
      verifyReconnectReceiptSignature({
        beneficiaryId: bob.tacitusId,
        signerId: bob.tacitusId,
        signerNickname: alice.nickname,
        signerPublicKey: alice.publicKey,
        signature,
      }),
    ).toThrow('Ricevuta di riconnessione non valida.');
  });
});
