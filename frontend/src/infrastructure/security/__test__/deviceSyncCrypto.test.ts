import { afterEach, describe, expect, it } from 'vitest';
import { parseTacitusId } from '../../../domain/tacitusId';
import { toBase64Url } from '../../encoding/base64Url';
import type { LocalIdentity } from '../../identity/identityProvider';
import {
  createSignedSyncHandshake,
  decryptSyncPayload,
  encryptSyncPayload,
  resetDeviceSyncCrypto,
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
  resetDeviceSyncCrypto();
});

describe('deviceSyncCrypto', () => {
  it('negozia una chiave AES-256-GCM verificata via ECDH P-256 firmato e cifra i payload sync', async () => {
    // Given
    const tid = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');
    const primary = await makeTestBrowserIdentity(tid, 'alice');
    const secondary = await makeTestBrowserIdentity(tid, 'alice');

    // When: entrambi generano un handshake firmato con la propria chiave autenticata
    const hsPrimary = await createSignedSyncHandshake(primary, 'primary');
    const keyOnSecondary = await verifyAndEstablishPeerSyncKey({
      tacitusId: tid,
      peerDeviceId: 'primary',
      peerIdentityPublicKeyB64: toBase64Url(primary.publicKey),
      handshake: hsPrimary,
    });
    const encrypted = await encryptSyncPayload(keyOnSecondary, {
      kind: 'sync.snapshot_saved',
      messaggi: [{ id: '1', testo: 'segreto' }],
    });
    const decrypted = await decryptSyncPayload(keyOnSecondary, encrypted);

    // Then: il ciphertext non contiene testo in chiaro e decifra esattamente il payload
    expect(encrypted).not.toContain('segreto');
    expect(decrypted).toEqual({
      kind: 'sync.snapshot_saved',
      messaggi: [{ id: '1', testo: 'segreto' }],
    });

    // Then: una firma di un altro dispositivo viene rifiutata
    await expect(
      verifyAndEstablishPeerSyncKey({
        tacitusId: tid,
        peerDeviceId: 'dev-other',
        peerIdentityPublicKeyB64: toBase64Url(secondary.publicKey),
        handshake: hsPrimary,
      }),
    ).rejects.toThrow();
  });
});
