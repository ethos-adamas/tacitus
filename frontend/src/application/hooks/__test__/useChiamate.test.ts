import { configureStore } from '@reduxjs/toolkit';
import { act, cleanup, render } from '@testing-library/react';
import { createElement, type ComponentType } from 'react';
import { Provider } from 'react-redux';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DiagnosticaChiamata } from '../../../domain/chiamate';
import { parseGroupId } from '../../../domain/gruppi';
import { parseTacitusId } from '../../../domain/tacitusId';
import * as callAudioMixer from '../../../infrastructure/calls/callAudioMixer';
import type { CallCoordinator } from '../../../infrastructure/calls/callCoordinator';
import {
  memorizzaIdentitaLocale,
  rimuoviIdentitaLocale,
} from '../../../infrastructure/identity/identitaLocaleCorrente';
import { sessioniGruppoAttive } from '../../../infrastructure/secure-session/sessioniGruppoAttive';
import { sessioniSicureAttive } from '../../../infrastructure/secure-session/sessioniSicureAttive';
import {
  chiamataAltroDispositivoAggiornata,
  chiamateReducer,
} from '../../store/chiamateSlice';
import {
  CallManagerContext,
  createDefaultCallCryptoPort,
  useChiamate,
} from '../useChiamate';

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

describe('useChiamate hook contract', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('espone volumiPartecipanti, impostaVolumePartecipante, alternaCondivisioneSchermo, supportsScreenShare, ottieniDiagnosticaChiamata e sblocca AudioContext sui gesti di chiamata', async () => {
    // Given: uno store con chiamateReducer e un CallManager mock con il contratto pubblico 4.1.0
    const store = configureStore({
      reducer: { chiamate: chiamateReducer },
    });
    const fakeDiag: DiagnosticaChiamata = {
      callId: 'call-diag-1',
      scopeKind: 'contatto',
      scopeId: bobId,
      stato: 'attiva',
      videoLocale: true,
      condivisioneSchermoLocale: true,
      peers: [],
    };
    const fakeLocalScreen = { id: 'local-screen-stream' } as MediaStream;
    const fakeRemoteScreen = { id: 'remote-screen-stream' } as MediaStream;
    const mockManager = {
      avviaChiamataContatto: vi.fn(async () => true),
      accettaChiamataInArrivo: vi.fn(async () => true),
      rifiutaChiamataInArrivo: vi.fn(),
      entraChiamataGruppo: vi.fn(async () => true),
      uniscitiChiamataAltroDispositivo: vi.fn(async () => true),
      alternaMicrofono: vi.fn(async () => {}),
      alternaWebcam: vi.fn(async () => {}),
      alternaCondivisioneSchermo: vi.fn(async () => {}),
      supportsDisplayMedia: vi.fn(() => true),
      ottieniDiagnosticaChiamata: vi.fn(async () => fakeDiag),
      cambiaDispositivoAudio: vi.fn(async () => {}),
      cambiaDispositivoVideo: vi.fn(async () => {}),
      elencaDispositivi: vi.fn(async () => ({
        audioInputs: [],
        videoInputs: [],
      })),
      impostaVistaEspansaMobile: vi.fn(),
      terminaChiamata: vi.fn(),
      subscribeStreams: vi.fn(() => () => {}),
      getStreamsVersion: vi.fn(() => 0),
      getLocalStream: vi.fn(() => undefined),
      getLocalScreenStream: vi.fn(() => fakeLocalScreen),
      getRemoteStream: vi.fn(() => undefined),
      getRemoteScreenStream: vi.fn((key: string) =>
        key === `${bobId}::dev-1` ? fakeRemoteScreen : undefined,
      ),
    } as unknown as CallCoordinator;

    const resumeAudioSpy = vi
      .spyOn(callAudioMixer, 'resumeSharedAudioContext')
      .mockResolvedValue(true);

    let captured!: ReturnType<typeof useChiamate>;
    const Probe = () => {
      captured = useChiamate();
      return null;
    };

    const tree = createElement(
      CallManagerContext.Provider,
      { value: mockManager },
      createElement(Probe),
    );
    const StoreProvider = Provider as unknown as ComponentType<{
      store: typeof store;
    }>;
    render(createElement(StoreProvider, { store }, tree));

    // When: impostiamo il volume di un partecipante (con clamping 0..200), condividiamo schermo, leggiamo diagnostica, avviamo chiamate e trasferiamo/aggiungiamo dispositivo
    act(() => {
      captured.impostaVolumePartecipante(`${bobId}::dev-1`, 175);
      captured.impostaVolumePartecipante(`${aliceId}::dev-2`, 999);
      captured.impostaAdattamentoVideoPartecipante(bobId, 'contain');
      captured.impostaAdattamentoVideoPartecipante(`${bobId}::screen`, 'cover');
      store.dispatch(
        chiamataAltroDispositivoAggiornata({
          ownerDeviceId: 'dev-phone',
          callId: 'call-sibling-1',
          scopeKind: 'contatto',
          scopeId: bobId,
          remotePeerDevices: ['dev-bob-1'],
          remoteSupportsMultiDevice: true,
          videoActive: false,
          iniziataIl: 5_000,
        }),
      );
    });
    await captured.alternaCondivisioneSchermo();
    const diag = await captured.ottieniDiagnosticaChiamata();
    await captured.avviaChiamataContatto(bobId, { video: false });
    await captured.accettaChiamataInArrivo({ video: true });
    await captured.entraChiamataGruppo(groupId, {
      video: false,
      initialAudioMuted: true,
      mode: 'companion',
    });
    await captured.trasferisciChiamataSuQuestoDispositivo('dev-phone');
    await captured.aggiungiQuestoDispositivoAChiamata('dev-phone');

    // Then: contratto pienamente rispettato, chiamateAltriDispositivi esposto e AudioContext ripreso sui 5 gesti
    expect(captured.supportsScreenShare).toBe(true);
    expect(captured.volumiPartecipanti).toEqual({
      [`${bobId}::dev-1`]: 175,
      [`${aliceId}::dev-2`]: 200,
    });
    expect(captured.adattamentoVideoPartecipanti).toEqual({
      [bobId]: 'contain',
      [`${bobId}::screen`]: 'cover',
    });
    expect(captured.localScreenStream).toBe(fakeLocalScreen);
    expect(captured.getRemoteScreenStream(`${bobId}::dev-1`)).toBe(
      fakeRemoteScreen,
    );
    expect(captured.chiamateAltriDispositivi['dev-phone']).toMatchObject({
      ownerDeviceId: 'dev-phone',
      callId: 'call-sibling-1',
      remoteSupportsMultiDevice: true,
    });
    expect(mockManager.entraChiamataGruppo).toHaveBeenCalledWith(groupId, {
      video: false,
      initialAudioMuted: true,
      mode: 'companion',
    });
    expect(
      mockManager.uniscitiChiamataAltroDispositivo,
    ).toHaveBeenNthCalledWith(1, 'dev-phone', 'transfer');
    expect(
      mockManager.uniscitiChiamataAltroDispositivo,
    ).toHaveBeenNthCalledWith(2, 'dev-phone', 'companion');
    expect(mockManager.alternaCondivisioneSchermo).toHaveBeenCalledTimes(1);
    expect(diag).toEqual(fakeDiag);
    expect(resumeAudioSpy).toHaveBeenCalledTimes(5);
  });
});
