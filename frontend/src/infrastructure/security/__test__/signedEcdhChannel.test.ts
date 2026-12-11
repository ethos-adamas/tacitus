import { describe, expect, it } from 'vitest';
import { toBase64Url } from '../../encoding/base64Url';
import {
  createMonotonicTimestampGenerator,
  createReplayGuard,
  deriveEcdhAesGcmKey,
  generateEcdhP256KeyPair,
  generateHandshakeNonce,
  isValidNonceB64,
  isValidSignatureB64,
  isValidUncompressedP256B64,
  openAesGcmBytes,
  sealAesGcmBytes,
  verifyEcdsaP256Signature,
} from '../signedEcdhChannel';

describe('signedEcdhChannel', () => {
  it('deriva la stessa chiave simmetrica AES-256-GCM da due coppie ECDH P-256 e cifra/decifra con AAD vincolato', async () => {
    // Given
    const alice = await generateEcdhP256KeyPair();
    const bob = await generateEcdhP256KeyPair();
    const salt = new TextEncoder().encode('tacitus/test-salt/v1');
    const info = new TextEncoder().encode('tacitus/test-info/v1');
    const aad = new TextEncoder().encode('tacitus/test-aad/v1');
    const wrongAad = new TextEncoder().encode('tacitus/wrong-aad/v1');

    // When
    const aliceKey = await deriveEcdhAesGcmKey({
      ownPrivateKey: alice.privateKey,
      peerPublicKeyRaw: bob.publicKeyRaw,
      salt,
      info,
    });
    const bobKey = await deriveEcdhAesGcmKey({
      ownPrivateKey: bob.privateKey,
      peerPublicKeyRaw: alice.publicKeyRaw,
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
    expect(isValidUncompressedP256B64(alice.publicKeyB64)).toBe(true);
    expect(isValidUncompressedP256B64(bob.publicKeyB64)).toBe(true);
    expect(new TextDecoder().decode(opened)).toBe('messaggio segreto');
    await expect(
      openAesGcmBytes(bobKey, sealed.iv, sealed.ciphertext, wrongAad),
    ).rejects.toThrow();
  });

  it('verifica firme ECDSA P-256 valide e rifiuta payload manomessi', async () => {
    // Given
    const keyPair = await crypto.subtle.generateKey(
      { name: 'ECDSA', namedCurve: 'P-256' },
      true,
      ['sign', 'verify'],
    );
    const publicKeyRaw = new Uint8Array(
      await crypto.subtle.exportKey('raw', keyPair.publicKey),
    );
    const payload = new TextEncoder().encode('handshake-payload');
    const signature = new Uint8Array(
      await crypto.subtle.sign(
        { name: 'ECDSA', hash: 'SHA-256' },
        keyPair.privateKey,
        payload,
      ),
    );

    // When / Then
    expect(isValidSignatureB64(toBase64Url(signature))).toBe(true);
    expect(
      await verifyEcdsaP256Signature(publicKeyRaw, payload, signature),
    ).toBe(true);
    expect(
      await verifyEcdsaP256Signature(
        publicKeyRaw,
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
