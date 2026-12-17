import { beforeAll, describe, expect, it } from 'vitest';
import { parseGroupId } from '../../../domain/gruppi';
import { fromBase64Url, toBase64Url } from '../../encoding/base64Url';
import {
  createIdentity,
  sign,
  type LocalIdentity,
} from '../../identity/identityProvider';
import { initProtocolForTest } from '../initProtocolForTest';
import {
  CRYPTO_SUITE_V5,
  HYBRID_KEM_CT_BYTES,
  HYBRID_KEM_EK_BYTES,
  HYBRID_PUBLIC_KEY_BYTES,
  HYBRID_SHARED_SECRET_BYTES,
  HYBRID_SIGNATURE_BYTES,
  MLDSA65_SEED_BYTES,
  composeHybridPublicKeyB64,
  composeHybridSignatureB64,
  decapsulateHybridKemB64,
  deriveIdentitySummary,
  encapsulateHybridKem,
  generateGroupId,
  generateHybridKemKeypair,
  generateHybridKeypair,
  generateMldsa65SeedB64,
  groupDissolvePayload,
  groupMemberPayload,
  groupRevokePayload,
  pqOpenPairingBundle,
  pqSealPairingBundle,
  reconnectReceiptPayload,
  signMldsa65WithSeedB64,
  validateHybridPublicKey,
  verifyGroupDissolveCertificate,
  verifyGroupMemberCertificate,
  verifyGroupRevocationCertificate,
  verifyHybridSignature,
  verifyHybridSignatureB64,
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

  it('espone tutte le primitive Suite 0x05 (Hybrid Signing, Hybrid KEM e PQ Pairing Bundle) e rifiuta manomissioni', async () => {
    // Given: coppia ibrida generata da WASM e coppia composta via WebCrypto P-256 + seed ML-DSA-65
    const generated = generateHybridKeypair();
    const generatedPk = fromBase64Url(generated.publicKeyB64);
    expect(generatedPk.length).toBe(HYBRID_PUBLIC_KEY_BYTES);
    expect(generatedPk[0]).toBe(CRYPTO_SUITE_V5);
    expect(() => validateHybridPublicKey(generatedPk)).not.toThrow();

    const p256Pair = await crypto.subtle.generateKey(
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['sign', 'verify'],
    );
    const p256Pub = new Uint8Array(
      await crypto.subtle.exportKey('raw', p256Pair.publicKey),
    );
    const mldsaSeedB64 = generateMldsa65SeedB64();
    expect(fromBase64Url(mldsaSeedB64).length).toBe(MLDSA65_SEED_BYTES);

    const composedPkB64 = composeHybridPublicKeyB64(
      toBase64Url(p256Pub),
      mldsaSeedB64,
    );
    const composedPk = fromBase64Url(composedPkB64);
    expect(composedPk.length).toBe(HYBRID_PUBLIC_KEY_BYTES);

    // When: firma ibrida P-256 + ML-DSA-65 su dominio + payload
    const domain = new TextEncoder().encode('tacitus/test/v5\0');
    const payload = new TextEncoder().encode('post-quantum-payload');
    const combined = new Uint8Array(domain.length + payload.length);
    combined.set(domain, 0);
    combined.set(payload, domain.length);
    const p256Sig = new Uint8Array(
      await crypto.subtle.sign(
        { name: 'ECDSA', hash: 'SHA-256' },
        p256Pair.privateKey,
        combined,
      ),
    );
    const mldsaSigB64 = signMldsa65WithSeedB64(mldsaSeedB64, combined);
    const hybridSigB64 = composeHybridSignatureB64(
      toBase64Url(p256Sig),
      mldsaSigB64,
    );
    const hybridSig = fromBase64Url(hybridSigB64);

    // Then: verifica ibrida valida riesce e manomissione fallisce
    expect(hybridSig.length).toBe(HYBRID_SIGNATURE_BYTES);
    expect(() =>
      verifyHybridSignature(composedPk, domain, payload, hybridSig),
    ).not.toThrow();
    expect(() =>
      verifyHybridSignatureB64(composedPkB64, domain, payload, hybridSigB64),
    ).not.toThrow();
    const tamperedSig = new Uint8Array(hybridSig);
    tamperedSig[100] ^= 0x01;
    expect(() =>
      verifyHybridSignature(composedPk, domain, payload, tamperedSig),
    ).toThrow();

    // When: Hybrid KEM encapsulate / decapsulate (X25519 + ML-KEM-768)
    const kem = generateHybridKemKeypair();
    expect(fromBase64Url(kem.ekB64).length).toBe(HYBRID_KEM_EK_BYTES);
    const ctxB64 = toBase64Url(new TextEncoder().encode('kem-context-v5'));
    const { ctB64, ssB64 } = encapsulateHybridKem(kem.ekB64, ctxB64);
    expect(fromBase64Url(ctB64).length).toBe(HYBRID_KEM_CT_BYTES);
    expect(fromBase64Url(ssB64).length).toBe(HYBRID_SHARED_SECRET_BYTES);
    const decappedB64 = decapsulateHybridKemB64(kem.skB64, ctB64, ctxB64);
    expect(decappedB64).toBe(ssB64);

    // When: pqSealPairingBundle / pqOpenPairingBundle
    const aad = 'tacitus/device-pair/v5|test';
    const sealed = pqSealPairingBundle(
      kem.ekB64,
      JSON.stringify({ secret: 'quantum-safe' }),
      aad,
    );
    expect(pqOpenPairingBundle(kem.skB64, sealed, aad)).toBe(
      JSON.stringify({ secret: 'quantum-safe' }),
    );
    expect(() => pqOpenPairingBundle(kem.skB64, sealed, 'wrong-aad')).toThrow();
  });
});
