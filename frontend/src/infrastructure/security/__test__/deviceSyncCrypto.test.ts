import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseTacitusId } from '../../../domain/tacitusId';
import { toBase64Url } from '../../encoding/base64Url';
import type { LocalIdentity } from '../../identity/identityProvider';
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
  const pair = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign', 'verify'],
  );
  const publicKey = new Uint8Array(
    await crypto.subtle.exportKey('raw', pair.publicKey),
  );
  const storageKey = await crypto.subtle.generateKey(
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
  return {
    provider: 'browser',
    nickname,
    tacitusId,
    publicKey,
    privateKey: pair.privateKey,
    storageKey,
  };
};

afterEach(() => {
  vi.restoreAllMocks();
  resetDeviceSyncCrypto();
});

describe('deviceSyncCrypto', () => {
  it('negozia una chiave AES-256-GCM verificata via ECDH P-256 firmato e cifra i payload sync', async () => {
    // Given
    const tid = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');
    const deviceA = await makeTestBrowserIdentity(tid, 'alice');
    const deviceB = await makeTestBrowserIdentity(tid, 'alice');

    // When: entrambi generano un handshake firmato con la propria chiave autenticata
    const hsA = await createSignedSyncHandshake(deviceA, 'deviceA', 'deviceB');
    const hsB = await createSignedSyncHandshake(deviceB, 'deviceB', 'deviceA');
    const keyOnB = await verifyAndEstablishPeerSyncKey({
      tacitusId: tid,
      localDeviceId: 'deviceB',
      peerDeviceId: 'deviceA',
      peerIdentityPublicKeyB64: toBase64Url(deviceA.publicKey),
      handshake: hsA,
    });
    const keyOnA = await verifyAndEstablishPeerSyncKey({
      tacitusId: tid,
      localDeviceId: 'deviceA',
      peerDeviceId: 'deviceB',
      peerIdentityPublicKeyB64: toBase64Url(deviceB.publicKey),
      handshake: hsB,
    });
    const encrypted = await encryptSyncPayload(keyOnA, {
      kind: 'sync.snapshot_saved',
      messaggi: [{ id: '1', testo: 'segreto' }],
    });
    const decrypted = await decryptSyncPayload(keyOnB, encrypted);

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
        localDeviceId: 'dev-other',
        peerDeviceId: 'deviceA',
        peerIdentityPublicKeyB64: toBase64Url(deviceB.publicKey),
        handshake: hsA,
      }),
    ).rejects.toThrow();
  });

  it('rifiuta replay di handshake con stesso handshakeNonce o sessionTimestamp non crescente anche dopo reset sessione', async () => {
    // Given
    const tid = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');
    const deviceA = await makeTestBrowserIdentity(tid, 'alice');
    const deviceB = await makeTestBrowserIdentity(tid, 'alice');
    await createSignedSyncHandshake(deviceB, 'deviceB', 'deviceA');
    const hs1 = await createSignedSyncHandshake(deviceA, 'deviceA', 'deviceB');
    const hs2 = await createSignedSyncHandshake(deviceA, 'deviceA', 'deviceB');
    await verifyAndEstablishPeerSyncKey({
      tacitusId: tid,
      localDeviceId: 'deviceB',
      peerDeviceId: 'deviceA',
      peerIdentityPublicKeyB64: toBase64Url(deviceA.publicKey),
      handshake: hs2,
    });

    // When / Then: replay esatto dello stesso handshake viene rifiutato
    await expect(
      verifyAndEstablishPeerSyncKey({
        tacitusId: tid,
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
        localDeviceId: 'deviceB',
        peerDeviceId: 'deviceA',
        peerIdentityPublicKeyB64: toBase64Url(deviceA.publicKey),
        handshake: hs2,
      }),
    ).rejects.toThrow();
    await expect(
      verifyAndEstablishPeerSyncKey({
        tacitusId: tid,
        localDeviceId: 'deviceB',
        peerDeviceId: 'deviceA',
        peerIdentityPublicKeyB64: toBase64Url(deviceA.publicKey),
        handshake: hs1,
      }),
    ).rejects.toThrow();
  });

  it('cifra e decifra il key_bundle di accoppiamento legandolo a tacitusId e deviceId', async () => {
    // Given: dispositivo B con coppia ECDH effimera e dispositivo A con chiave PKCS#8
    const tid = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');
    const deviceBId = '12345-6789A-BCDEF-GHJKM-NPQRS1';
    const ephB = await crypto.subtle.generateKey(
      { name: 'ECDH', namedCurve: 'P-256' },
      false,
      ['deriveBits'],
    );
    const ephBPubRaw = new Uint8Array(
      await crypto.subtle.exportKey('raw', ephB.publicKey),
    );
    const pkcs8Secret = new Uint8Array([10, 20, 30, 40, 50, 60, 70, 80]);

    // When
    const bundleJson = await encryptPairingKeyBundle({
      tacitusId: tid,
      identityNickname: 'alice_id',
      nickname: 'Alice',
      nicknameUpdatedAt: 9_876_543,
      identityPkcs8: pkcs8Secret,
      deviceId: deviceBId,
      peerEphPublicKeyB64: toBase64Url(ephBPubRaw),
    });
    const decrypted = await decryptPairingKeyBundle({
      ephPrivateKey: ephB.privateKey,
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

    // And: rifiuta contesto (deviceId o tacitusId) diverso via HKDF + AAD
    await expect(
      decryptPairingKeyBundle({
        ephPrivateKey: ephB.privateKey,
        tacitusId: tid,
        deviceId: '99999-99999-99999-99999-999999',
        keyBundleJson: bundleJson,
      }),
    ).rejects.toThrow();
  });

  it('rimuove dalla cache la promise rigettata di generateKey consentendo un nuovo tentativo', async () => {
    // Given: la prima generazione ECDH fallisce in modo transitorio
    const tid = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');
    const deviceA = await makeTestBrowserIdentity(tid, 'alice');
    const generateKeySpy = vi
      .spyOn(crypto.subtle, 'generateKey')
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

    // Then: il secondo tentativo riesce senza restare bloccato sulla promise rigettata
    expect(generateKeySpy).toHaveBeenCalledTimes(2);
    expect(retryHandshake.kind).toBe('sync.ecdh');
    expect(retryHandshake.ephemeralPublicKey.length).toBeGreaterThan(0);
  });

  it('deriva accountSyncKey via HKDF-SHA256 e cifra/decifra payload offline v: acct1 con AAD legato a tacitusId|fromDeviceId|toDeviceId', async () => {
    // Given
    const tid = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');
    const otherTid = parseTacitusId('3G3DX-6P175-0PJ6E-Q37T0-Q94YJC');
    const pkcs8 = new Uint8Array(64).fill(0x42);

    // When
    const key1 = await deriveAccountSyncKey(pkcs8, tid);
    const key2 = await deriveAccountSyncKey(pkcs8, tid);
    const otherKey = await deriveAccountSyncKey(pkcs8, otherTid);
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

    // And: AAD mismatch su fromDeviceId/toDeviceId o tacitusId diverso fallisce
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
  });
});
