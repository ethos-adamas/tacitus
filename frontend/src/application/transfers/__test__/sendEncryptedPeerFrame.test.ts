import { describe, expect, it, vi } from 'vitest';
import { parseTacitusId } from '../../../domain/tacitusId';
import { LEGACY_DEVICE_ID } from '../../../infrastructure/secure-session/compositePeerKey';
import {
  sendEncryptedPeerContentFrame,
  sendEncryptedPeerFrame,
} from '../sendEncryptedPeerFrame';

const BOB_ID = parseTacitusId('3G3DX-6P175-0PJ6E-Q37T0-Q94YJC');

describe('sendEncryptedPeerFrame', () => {
  it('invia al canale legacy quando nessun dispositivo multi-device è pronto', () => {
    // Given
    const relay = { inviaMessaggio: vi.fn(() => 'req-legacy') };
    const sessioni = { dispositiviPronti: vi.fn(() => [LEGACY_DEVICE_ID]) };
    const encryptForDevice = vi.fn(() => 'cipher-legacy');

    // When
    const requests = sendEncryptedPeerFrame({
      peer: BOB_ID,
      sessioni,
      relay,
      encryptForDevice,
    });

    // Then
    expect(requests).toEqual(['req-legacy']);
    expect(encryptForDevice).toHaveBeenCalledWith();
    expect(relay.inviaMessaggio).toHaveBeenCalledWith(BOB_ID, 'cipher-legacy');
  });

  it('invia solo ai dispositivi pronti online per trasferimenti online-only e a tutti i pronti quando offlineCapable e includeOfflineCapableDevices sono attivi', () => {
    // Given
    const state = {
      presenzeContatti: { [BOB_ID]: 'online' as const },
      relazioni: {
        dispositiviOnlinePerContatto: { [BOB_ID]: ['dev-phone'] },
        relazioni: { [BOB_ID]: { offlineCapable: true } },
      },
    };
    const sessioni = {
      dispositiviPronti: vi.fn(() => ['dev-phone', 'dev-laptop']),
    };

    // When: online-only (album/file)
    const onlineRelay = { inviaMessaggio: vi.fn(() => 'req-online') };
    const onlineRequests = sendEncryptedPeerFrame({
      state,
      peer: BOB_ID,
      sessioni,
      relay: onlineRelay,
      encryptForDevice: dev => `enc:${dev}`,
      includeOfflineCapableDevices: false,
    });

    // Then: solo dev-phone
    expect(onlineRequests).toEqual(['req-online']);
    expect(onlineRelay.inviaMessaggio).toHaveBeenCalledTimes(1);
    expect(onlineRelay.inviaMessaggio).toHaveBeenCalledWith(
      BOB_ID,
      'enc:dev-phone',
      'dev-phone',
    );

    // When: offline-capable async messaging
    const asyncRelay = {
      inviaMessaggio: vi.fn((_peer, _body, dev) => `req:${dev}`),
    };
    const asyncRequests = sendEncryptedPeerFrame({
      state,
      peer: BOB_ID,
      sessioni,
      relay: asyncRelay,
      encryptForDevice: dev => `enc:${dev}`,
      includeOfflineCapableDevices: true,
    });

    // Then: fan-out su entrambi i dispositivi pronti (online prima)
    expect(asyncRequests).toEqual(['req:dev-phone', 'req:dev-laptop']);
    expect(asyncRelay.inviaMessaggio).toHaveBeenCalledTimes(2);
  });

  it('cifra e inoltra contenuti strutturati tramite sendEncryptedPeerContentFrame', () => {
    // Given
    const relay = { inviaMessaggio: vi.fn(() => 'req-content') };
    const sessioni = {
      dispositiviPronti: vi.fn(() => ['dev-a']),
      cifraContenuto: vi.fn(
        (_peer, payload, _now, _msgId, dev) => `${dev}:${payload}`,
      ),
    };

    // When
    const requests = sendEncryptedPeerContentFrame({
      peer: BOB_ID,
      payload: '{"type":"file.offer"}',
      nowMs: 1234,
      sessioni,
      relay,
    });

    // Then
    expect(requests).toEqual(['req-content']);
    expect(sessioni.cifraContenuto).toHaveBeenCalledWith(
      BOB_ID,
      '{"type":"file.offer"}',
      1234,
      undefined,
      'dev-a',
    );
    expect(relay.inviaMessaggio).toHaveBeenCalledWith(
      BOB_ID,
      'dev-a:{"type":"file.offer"}',
      'dev-a',
    );
  });
});
