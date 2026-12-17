import { beforeAll, describe, expect, it } from 'vitest';
import { toBase64Url } from '../../encoding/base64Url';
import { createIdentity, sign } from '../../identity/identityProvider';
import { initProtocolForTest } from '../../protocol/initProtocolForTest';
import {
  createMonotonicTimestampGenerator,
  createReplayGuard,
  decapsulateHybridAesGcmKey,
  encapsulateHybridAesGcmKey,
  generateHandshakeNonce,
  generateHybridKemPair,
  isValidHybridKemCtB64,
  isValidHybridKemEkB64,
  isValidHybridPublicKeyB64,
  isValidHybridSignatureB64,
  isValidNonceB64,
  openAesGcmBytes,
  sealAesGcmBytes,
  verifyHybridIdentitySignature,
} from '../signedEcdhChannel';

describe('signedEcdhChannel (PQ Hybrid Suite 0x05)', () => {
  beforeAll(() => {
    initProtocolForTest();
  });

  it('deriva la stessa chiave simmetrica AES-256-GCM via Hybrid KEM (X25519 + ML-KEM-768) e cifra/decifra con AAD vincolato', async () => {
    // Given
    const aliceKem = generateHybridKemPair();
    const salt = new TextEncoder().encode('tacitus/test-salt/v5');
    const info = new TextEncoder().encode('tacitus/test-info/v5');
    const aad = new TextEncoder().encode('tacitus/test-aad/v5');
    const wrongAad = new TextEncoder().encode('tacitus/wrong-aad/v5');

    // When
    const { ctB64, aesKey: bobKey } = await encapsulateHybridAesGcmKey({
      peerEkB64: aliceKem.ekB64,
      salt,
      info,
    });
    const aliceKey = await decapsulateHybridAesGcmKey({
      ownSkB64: aliceKem.skB64,
      peerCtB64: ctB64,
      salt,
      info,
    });
    const sealed = await sealAesGcmBytes(
      aliceKey,
      new TextEncoder().encode('messaggio segreto'),
      aad,
    );
    const opened = await openAesGcmBytes(
      bobKey,
      sealed.iv,
      sealed.ciphertext,
      aad,
    );

    // Then
    expect(isValidHybridKemEkB64(aliceKem.ekB64)).toBe(true);
    expect(isValidHybridKemCtB64(ctB64)).toBe(true);
    expect(new TextDecoder().decode(opened)).toBe('messaggio segreto');
    await expect(
      openAesGcmBytes(bobKey, sealed.iv, sealed.ciphertext, wrongAad),
    ).rejects.toThrow();
  });

  it('verifica firme ibride Suite 0x05 (ECDSA P-256 + ML-DSA-65) valide e rifiuta payload manomessi', async () => {
    // Given
    const identity = await createIdentity('alice');
    const payload = new TextEncoder().encode('handshake-payload');
    const signature = await sign(identity, payload);

    // When / Then
    expect(isValidHybridPublicKeyB64(toBase64Url(identity.publicKey))).toBe(
      true,
    );
    expect(isValidHybridSignatureB64(toBase64Url(signature))).toBe(true);
    expect(
      verifyHybridIdentitySignature(identity.publicKey, payload, signature),
    ).toBe(true);
    expect(
      verifyHybridIdentitySignature(
        identity.publicKey,
        new TextEncoder().encode('tampered'),
        signature,
      ),
    ).toBe(false);
  });

  it('genera timestamp strettamente monotoni e applica replay guard FIFO con limite 2048', () => {
    // Given
    let fakeNow = 1_000;
    const nextTs = createMonotonicTimestampGenerator(() => fakeNow);
    const guard = createReplayGuard(3);
    const nonce = generateHandshakeNonce();

    // When: chiamate multiple allo stesso millisecondo o clock arretrato
    const t1 = nextTs.next();
    const t2 = nextTs.next();
    fakeNow = 500;
    const t3 = nextTs.next();

    // Then: sempre strettamente crescenti
    expect(isValidNonceB64(nonce.b64)).toBe(true);
    expect(t1).toBe(1_000);
    expect(t2).toBe(1_001);
    expect(t3).toBe(1_002);

    // Given / When: replay guard su nonce FIFO (cap 3) e timestamp per peer
    guard.recordNonce('p1:n1');
    guard.recordNonce('p1:n2');
    guard.recordNonce('p1:n3');
    expect(guard.hasNonce('p1:n1')).toBe(true);
    guard.recordNonce('p1:n4');

    // Then: il più vecchio (n1) è stato espulso FIFO
    expect(guard.hasNonce('p1:n1')).toBe(false);
    expect(guard.hasNonce('p1:n2')).toBe(true);
    expect(guard.hasNonce('p1:n4')).toBe(true);

    // Timestamp monotonicità per peer
    expect(guard.isTimestampFresh('p1', 100)).toBe(true);
    guard.recordTimestamp('p1', 100);
    expect(guard.isTimestampFresh('p1', 100)).toBe(false);
    expect(guard.isTimestampFresh('p1', 99)).toBe(false);
    expect(guard.isTimestampFresh('p1', 101)).toBe(true);

    guard.clear();
    expect(guard.hasNonce('p1:n4')).toBe(false);
    expect(guard.isTimestampFresh('p1', 50)).toBe(true);
  });
});
