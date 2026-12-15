import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseGroupId } from '../../../domain/gruppi';
import { parseTacitusId } from '../../../domain/tacitusId';
import {
  memorizzaIdentitaLocale,
  rimuoviIdentitaLocale,
} from '../../../infrastructure/identity/identitaLocaleCorrente';
import { sessioniGruppoAttive } from '../../../infrastructure/secure-session/sessioniGruppoAttive';
import { sessioniSicureAttive } from '../../../infrastructure/secure-session/sessioniSicureAttive';
import { createDefaultCallCryptoPort } from '../useChiamate';

const aliceId = parseTacitusId('1A1CW-5N064-ZNH5D-P26S0-P83XHB');
const bobId = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');
const groupId = parseGroupId('6M6H1-AT5B9-4TP0J-V7BX4-V382PG');

const setLocalDevice = (deviceId?: string) => {
  memorizzaIdentitaLocale({
    provider: 'browser',
    nickname: 'bob',
    publicKey: new Uint8Array(32).fill(1),
    privateKey: {} as CryptoKey,
    storageKey: {} as CryptoKey,
    tacitusId: bobId,
    ...(deviceId !== undefined ? { deviceId } : {}),
  });
};

describe('createDefaultCallCryptoPort', () => {
  afterEach(() => {
    rimuoviIdentitaLocale();
    vi.restoreAllMocks();
  });

  it('cifra e decifra chiamate 1:1 su singolo dispositivo e notifica onCryptoStateMutated', () => {
    // Given
    const onCryptoStateMutated = vi.fn();
    const dispositiviProntiSpy = vi
      .spyOn(sessioniSicureAttive, 'dispositiviPronti')
      .mockReturnValue(['dev-bob-1']);
    const cifraSpy = vi
      .spyOn(sessioniSicureAttive, 'cifraContenuto')
      .mockReturnValue('single-ciphertext');
    const decifraSpy = vi
      .spyOn(sessioniSicureAttive, 'decifra')
      .mockReturnValue({
        message_id: 'm1',
        created_at: 1_000,
        text: '',
        content: '{"kind":"call.offer"}',
      });
    const port = createDefaultCallCryptoPort({ onCryptoStateMutated });

    // When: peerDeviceId omesso con 1 solo dispositivo pronto
    const encryptedInvite = port.encrypt1to1(bobId, '{"kind":"call.offer"}');
    // And: peerDeviceId esplicito
    const encryptedIce = port.encrypt1to1(
      bobId,
      '{"kind":"call.ice"}',
      'dev-bob-1',
    );
    // And: decifra diretto (non multi-device)
    const decrypted = port.decrypt1to1(
      aliceId,
      'single-ciphertext',
      'dev-alice-1',
    );

    // Then
    expect(dispositiviProntiSpy).toHaveBeenCalledTimes(1);
    expect(encryptedInvite).toBe('single-ciphertext');
    expect(encryptedIce).toBe('single-ciphertext');
    expect(cifraSpy).toHaveBeenNthCalledWith(
      1,
      bobId,
      '{"kind":"call.offer"}',
      expect.any(Number),
    );
    expect(cifraSpy).toHaveBeenNthCalledWith(
      2,
      bobId,
      '{"kind":"call.ice"}',
      expect.any(Number),
      undefined,
      'dev-bob-1',
    );
    expect(decifraSpy).toHaveBeenCalledWith(
      aliceId,
      'single-ciphertext',
      'dev-alice-1',
    );
    expect(decrypted).toBe('{"kind":"call.offer"}');
    expect(onCryptoStateMutated).toHaveBeenCalledTimes(3);
  });

  it('incapsula call.invite multi-dispositivo per ogni dispositivo pronto e decifra la busta del dispositivo locale', () => {
    // Given: Bob ha due dispositivi pronti dev-phone e dev-laptop
    const onCryptoStateMutated = vi.fn();
    vi.spyOn(sessioniSicureAttive, 'dispositiviPronti').mockReturnValue([
      'dev-phone',
      'dev-laptop',
    ]);
    vi.spyOn(sessioniSicureAttive, 'cifraContenuto').mockImplementation(
      (_peerId, payload, _now, _msgId, deviceId) =>
        `enc:${deviceId}:${payload}`,
    );
    const decifraSpy = vi
      .spyOn(sessioniSicureAttive, 'decifra')
      .mockImplementation((_peerId, body) => ({
        message_id: 'm-md',
        created_at: 2_000,
        text: '',
        content: body.replace(/^enc:[^:]+:/, ''),
      }));
    const port = createDefaultCallCryptoPort({ onCryptoStateMutated });

    // When: Alice cifra un call.invite senza peerDeviceId (fan-out)
    const wrappedBody = port.encrypt1to1(
      bobId,
      '{"kind":"call.offer"}',
    ) as string;
    const parsed = JSON.parse(wrappedBody);

    // Then: busta multi-dispositivo v1 contenente un ciphertext per ogni dispositivo pronto
    expect(parsed).toEqual({
      v: 1,
      tacitusMultiDeviceCall: true,
      envelopes: {
        'dev-phone': 'enc:dev-phone:{"kind":"call.offer"}',
        'dev-laptop': 'enc:dev-laptop:{"kind":"call.offer"}',
      },
    });
    expect(onCryptoStateMutated).toHaveBeenCalledTimes(1);

    // When: Bob riceve l'invito sul dispositivo locale dev-laptop
    setLocalDevice('dev-laptop');
    const decrypted = port.decrypt1to1(aliceId, wrappedBody, 'dev-alice-1');

    // Then: decifra esattamente la busta di dev-laptop e notifica la mutazione ratchet
    expect(decifraSpy).toHaveBeenCalledTimes(1);
    expect(decifraSpy).toHaveBeenCalledWith(
      aliceId,
      'enc:dev-laptop:{"kind":"call.offer"}',
      'dev-alice-1',
    );
    expect(decrypted).toBe('{"kind":"call.offer"}');
    expect(onCryptoStateMutated).toHaveBeenCalledTimes(2);
  });

  it('tenta le buste multi-dispositivo di fallback quando il deviceId locale non è presente come chiave diretta', () => {
    // Given: identità locale con deviceId non presente direttamente nella busta, ma la seconda chiave decifra
    setLocalDevice('dev-unmatched');
    const onCryptoStateMutated = vi.fn();
    vi.spyOn(sessioniSicureAttive, 'decifra').mockImplementation(
      (_peerId, body) => {
        if (body !== 'ct-good') {
          throw new Error('chiave errata');
        }
        return {
          message_id: 'm-fb',
          created_at: 3_000,
          text: '',
          content: '{"kind":"call.offer","video":false}',
        };
      },
    );
    const port = createDefaultCallCryptoPort({ onCryptoStateMutated });
    const wrapped = JSON.stringify({
      v: 1,
      tacitusMultiDeviceCall: true,
      envelopes: {
        'dev-other-1': 'ct-bad',
        'dev-other-2': 'ct-good',
      },
    });

    // When
    const decrypted = port.decrypt1to1(aliceId, wrapped, 'dev-alice-1');

    // Then
    expect(decrypted).toBe('{"kind":"call.offer","video":false}');
    expect(onCryptoStateMutated).toHaveBeenCalledTimes(1);
  });

  it('usa cifraSegnalePairwise e decifraSegnalePairwise per i segnali di chiamata di gruppo senza toccare SenderKey', () => {
    // Given
    const onCryptoStateMutated = vi.fn();
    const senderKeyEncryptSpy = vi.spyOn(
      sessioniGruppoAttive,
      'cifraContenuto',
    );
    const senderKeyDecryptSpy = vi.spyOn(
      sessioniGruppoAttive,
      'decifraMessaggio',
    );
    const pairwiseEncryptSpy = vi
      .spyOn(sessioniGruppoAttive, 'cifraSegnalePairwise')
      .mockReturnValue('pairwise-signal-ct');
    const pairwiseDecryptSpy = vi
      .spyOn(sessioniGruppoAttive, 'decifraSegnalePairwise')
      .mockReturnValue('{"kind":"media_key","keyId":1}');
    const port = createDefaultCallCryptoPort({ onCryptoStateMutated });

    // When
    const ct = port.encryptGroupSignal(
      groupId,
      bobId,
      'dev-bob-1',
      '{"kind":"offer"}',
    );
    const pt = port.decryptGroupSignal(
      groupId,
      bobId,
      'dev-bob-1',
      'pairwise-signal-ct',
    );

    // Then
    expect(ct).toBe('pairwise-signal-ct');
    expect(pt).toBe('{"kind":"media_key","keyId":1}');
    expect(pairwiseEncryptSpy).toHaveBeenCalledWith(
      groupId,
      bobId,
      '{"kind":"offer"}',
      'dev-bob-1',
    );
    expect(pairwiseDecryptSpy).toHaveBeenCalledWith(
      groupId,
      bobId,
      'pairwise-signal-ct',
      'dev-bob-1',
    );
    expect(senderKeyEncryptSpy).not.toHaveBeenCalled();
    expect(senderKeyDecryptSpy).not.toHaveBeenCalled();
    expect(onCryptoStateMutated).toHaveBeenCalledTimes(2);
  });
});
