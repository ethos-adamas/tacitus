import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { parseTacitusId } from '../../../domain/tacitusId';
import { toBase64Url } from '../../encoding/base64Url';
import {
  createIdentity,
  type LocalIdentity,
} from '../../identity/identityProvider';
import { initProtocolForTest } from '../../protocol/initProtocolForTest';
import { generateHybridKemKeypair } from '../../protocol/protocolAdapter';
import {
  createSignedSyncHandshake,
  decryptAccountSyncPayload,
  decryptPairingKeyBundle,
  decryptSyncPayload,
  deriveAccountSyncKey,
  detectSyncEnvelopeVersion,
  encryptAccountSyncPayload,
  encryptPairingKeyBundle,
  encryptSyncPayload,
  resetDeviceSyncCrypto,
  resetDeviceSyncSession,
  verifyAndEstablishPeerSyncKey,
} from '../deviceSyncCrypto';

const makeTestBrowserIdentity = async (
  tacitusId: ReturnType<typeof parseTacitusId>,
  nickname: string,
): Promise<LocalIdentity> => {
  const identity = await createIdentity(nickname);
  return {
    ...identity,
    tacitusId,
  };
};

beforeAll(() => {
  initProtocolForTest();
});

afterEach(() => {
  vi.restoreAllMocks();
  resetDeviceSyncCrypto();
});

describe('deviceSyncCrypto (Suite 0x05 PQ)', () => {
  it('negozia una chiave AES-256-GCM verificata via Hybrid KEM (X25519 + ML-KEM-768) e firme ibride Suite 0x05', async () => {
    // Given
    const tid = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');
    const deviceA = await makeTestBrowserIdentity(tid, 'alice');
    const deviceB = await makeTestBrowserIdentity(tid, 'alice');

    // When: A invia un offer firmato, B incapsula e risponde con answer firmato, A decapsula
    const offerFromA = await createSignedSyncHandshake(
      deviceA,
      'deviceA',
      'deviceB',
    );
    const resOnB = await verifyAndEstablishPeerSyncKey({
      tacitusId: tid,
      localIdentity: deviceB,
      localDeviceId: 'deviceB',
      peerDeviceId: 'deviceA',
      peerIdentityPublicKeyB64: toBase64Url(deviceA.publicKey),
      handshake: offerFromA,
    });
    expect(resOnB.key).toBeDefined();
    expect(resOnB.reply?.kind).toBe('sync.pq.answer');

    const resOnA = await verifyAndEstablishPeerSyncKey({
      tacitusId: tid,
      localIdentity: deviceA,
      localDeviceId: 'deviceA',
      peerDeviceId: 'deviceB',
      peerIdentityPublicKeyB64: toBase64Url(deviceB.publicKey),
      handshake: resOnB.reply!,
    });
    expect(resOnA.key).toBeDefined();

    const encrypted = await encryptSyncPayload(resOnA.key!, {
      kind: 'sync.snapshot_saved',
      messaggi: [{ id: '1', testo: 'segreto' }],
    });
    const decrypted = await decryptSyncPayload(resOnB.key!, encrypted);

    // Then: il ciphertext non contiene testo in chiaro e entrambi derivano la stessa chiave
    expect(encrypted).not.toContain('segreto');
    expect(decrypted).toEqual({
      kind: 'sync.snapshot_saved',
      messaggi: [{ id: '1', testo: 'segreto' }],
    });

    // Then: una firma di un altro dispositivo viene rifiutata
    await expect(
      verifyAndEstablishPeerSyncKey({
        tacitusId: tid,
        localIdentity: deviceB,
        localDeviceId: 'dev-other',
        peerDeviceId: 'deviceA',
        peerIdentityPublicKeyB64: toBase64Url(deviceB.publicKey),
        handshake: offerFromA,
      }),
    ).rejects.toThrow();
  });

  it('rifiuta replay di handshake con stesso handshakeNonce o sessionTimestamp non crescente anche dopo reset sessione', async () => {
    // Given
    const tid = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');
    const deviceA = await makeTestBrowserIdentity(tid, 'alice');
    const deviceB = await makeTestBrowserIdentity(tid, 'alice');
    const hs1 = await createSignedSyncHandshake(deviceA, 'deviceA', 'deviceB');
    const hs2 = await createSignedSyncHandshake(deviceA, 'deviceA', 'deviceB');
    await verifyAndEstablishPeerSyncKey({
      tacitusId: tid,
      localIdentity: deviceB,
      localDeviceId: 'deviceB',
      peerDeviceId: 'deviceA',
      peerIdentityPublicKeyB64: toBase64Url(deviceA.publicKey),
      handshake: hs2,
    });

    // When / Then: replay esatto dello stesso handshake viene rifiutato
    await expect(
      verifyAndEstablishPeerSyncKey({
        tacitusId: tid,
        localIdentity: deviceB,
        localDeviceId: 'deviceB',
        peerDeviceId: 'deviceA',
        peerIdentityPublicKeyB64: toBase64Url(deviceA.publicKey),
        handshake: hs2,
      }),
    ).rejects.toThrow();

    // And: timestamp più vecchio (sessionTimestamp <= lastAcceptedTimestampByPeer) viene rifiutato
    await expect(
      verifyAndEstablishPeerSyncKey({
        tacitusId: tid,
        localIdentity: deviceB,
        localDeviceId: 'deviceB',
        peerDeviceId: 'deviceA',
        peerIdentityPublicKeyB64: toBase64Url(deviceA.publicKey),
        handshake: hs1,
      }),
    ).rejects.toThrow();

    // And: dopo resetDeviceSyncSession (es. riconnessione), i vecchi handshake continuano a essere bloccati
    resetDeviceSyncSession();
    await expect(
      verifyAndEstablishPeerSyncKey({
        tacitusId: tid,
        localIdentity: deviceB,
        localDeviceId: 'deviceB',
        peerDeviceId: 'deviceA',
        peerIdentityPublicKeyB64: toBase64Url(deviceA.publicKey),
        handshake: hs2,
      }),
    ).rejects.toThrow();
    await expect(
      verifyAndEstablishPeerSyncKey({
        tacitusId: tid,
        localIdentity: deviceB,
        localDeviceId: 'deviceB',
        peerDeviceId: 'deviceA',
        peerIdentityPublicKeyB64: toBase64Url(deviceA.publicKey),
        handshake: hs1,
      }),
    ).rejects.toThrow();
  });

  it('cifra e decifra il key_bundle PQ di accoppiamento legandolo a tacitusId e deviceId', () => {
    // Given: dispositivo B con coppia Hybrid KEM effimera e dispositivo A con materiale ibrido
    const tid = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');
    const deviceBId = '12345-6789A-BCDEF-GHJKM-NPQRS1';
    const kemB = generateHybridKemKeypair();
    const pkcs8Secret = new Uint8Array([10, 20, 30, 40, 50, 60, 70, 80]);
    const mldsaSeed = new Uint8Array(32).fill(0x5a);

    // When
    const bundleJson = encryptPairingKeyBundle({
      tacitusId: tid,
      identityNickname: 'alice_id',
      nickname: 'Alice',
      nicknameUpdatedAt: 9_876_543,
      identityPkcs8: pkcs8Secret,
      identityMldsa65Seed: mldsaSeed,
      deviceId: deviceBId,
      peerEphKemEkB64: kemB.ekB64,
    });
    const decrypted = decryptPairingKeyBundle({
      ephKemSkB64: kemB.skB64,
      tacitusId: tid,
      deviceId: deviceBId,
      keyBundleJson: bundleJson,
    });

    // Then
    expect(bundleJson).not.toContain('alice_id');
    expect(decrypted.tacitusId).toBe(tid);
    expect(decrypted.identityNickname).toBe('alice_id');
    expect(decrypted.nickname).toBe('alice');
    expect(decrypted.nicknameUpdatedAt).toBe(9_876_543);
    expect(decrypted.identityPkcs8).toEqual(pkcs8Secret);
    expect(decrypted.identityMldsa65Seed).toEqual(mldsaSeed);

    // And: rifiuta contesto (deviceId o tacitusId) diverso via HKDF-SHA-384 + AAD
    expect(() =>
      decryptPairingKeyBundle({
        ephKemSkB64: kemB.skB64,
        tacitusId: tid,
        deviceId: '99999-99999-99999-99999-999999',
        keyBundleJson: bundleJson,
      }),
    ).toThrow();
  });

  it('rimuove dalla cache l’offer fallito in caso di errore transitorio di firma consentendo un nuovo tentativo', async () => {
    // Given: la prima firma ECDSA fallisce in modo transitorio
    const tid = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');
    const deviceA = await makeTestBrowserIdentity(tid, 'alice');
    const signSpy = vi
      .spyOn(crypto.subtle, 'sign')
      .mockRejectedValueOnce(new Error('errore transitorio crypto'));

    // When: il primo createSignedSyncHandshake fallisce e il secondo ritenta sullo stesso scope
    await expect(
      createSignedSyncHandshake(deviceA, 'deviceA', 'deviceB'),
    ).rejects.toThrow('errore transitorio crypto');
    const retryHandshake = await createSignedSyncHandshake(
      deviceA,
      'deviceA',
      'deviceB',
    );

    // Then: il secondo tentativo riesce senza restare bloccato sullo stato fallito
    expect(signSpy).toHaveBeenCalledTimes(2);
    expect(retryHandshake.kind).toBe('sync.pq.offer');
    expect(retryHandshake.ephKemEk.length).toBeGreaterThan(0);
  });

  it('deriva accountSyncKey via HKDF-SHA-384 su p256Pkcs8 || mldsa65Seed e cifra/decifra payload offline v: acct1 con AAD vincolato', async () => {
    // Given
    const tid = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');
    const otherTid = parseTacitusId('3G3DX-6P175-0PJ6E-Q37T0-Q94YJC');
    const pkcs8 = new Uint8Array(64).fill(0x42);
    const seed = new Uint8Array(32).fill(0x73);
    const otherSeed = new Uint8Array(32).fill(0x99);

    // When
    const key1 = await deriveAccountSyncKey(pkcs8, seed, tid);
    const key2 = await deriveAccountSyncKey(pkcs8, seed, tid);
    const otherKey = await deriveAccountSyncKey(pkcs8, seed, otherTid);
    const otherSeedKey = await deriveAccountSyncKey(pkcs8, otherSeed, tid);
    const encrypted = await encryptAccountSyncPayload(
      key1,
      { kind: 'sync.delta', entries: [{ seq: 1 }] },
      { tacitusId: tid, fromDeviceId: 'dev_alpha', toDeviceId: 'dev_beta' },
    );

    // Then: detectSyncEnvelopeVersion riconosce 'acct1' e decifra con chiave derivata dallo stesso account + contesto
    expect(detectSyncEnvelopeVersion(encrypted)).toBe('acct1');
    expect(encrypted).not.toContain('sync.delta');
    const decrypted = await decryptAccountSyncPayload(key2, encrypted, {
      tacitusId: tid,
      fromDeviceId: 'dev_alpha',
      toDeviceId: 'dev_beta',
    });
    expect(decrypted).toEqual({ kind: 'sync.delta', entries: [{ seq: 1 }] });

    // And: AAD mismatch, seed ML-DSA-65 diverso o tacitusId diverso falliscono
    await expect(
      decryptAccountSyncPayload(key2, encrypted, {
        tacitusId: tid,
        fromDeviceId: 'dev_alpha',
        toDeviceId: 'dev_wrong',
      }),
    ).rejects.toThrow();
    await expect(
      decryptAccountSyncPayload(otherKey, encrypted, {
        tacitusId: otherTid,
        fromDeviceId: 'dev_alpha',
        toDeviceId: 'dev_beta',
      }),
    ).rejects.toThrow();
    await expect(
      decryptAccountSyncPayload(otherSeedKey, encrypted, {
        tacitusId: tid,
        fromDeviceId: 'dev_alpha',
        toDeviceId: 'dev_beta',
      }),
    ).rejects.toThrow();
  });
});
