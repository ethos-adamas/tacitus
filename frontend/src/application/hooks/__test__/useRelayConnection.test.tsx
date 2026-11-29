import { cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Provider } from 'react-redux';
import { parseTacitusId } from '../../../domain/tacitusId';
import { toBase64Url } from '../../../infrastructure/encoding/base64Url';
import {
  memorizzaIdentitaLocale,
  rimuoviIdentitaLocale,
} from '../../../infrastructure/identity/identitaLocaleCorrente';
import { leggiRelay } from '../../../infrastructure/relay/relayAttivo';
import { identitaLocaleDisponibile } from '../../store/identitaLocaleSlice';
import {
  notificheConfigurate,
  pushSincronizzazioneAvviata,
} from '../../store/notificheSlice';
import { createTestStore } from '../../store/store';
import { useRelayConnection } from '../useRelayConnection';

vi.mock('@tauri-apps/api/core', () => ({ isTauri: () => false }));
vi.mock('../../../infrastructure/identity/identityProvider', () => ({
  authenticationSignature: vi.fn(async () => new Uint8Array([3])),
}));

class FakeWebSocket {
  static readonly OPEN = 1;
  static instances: FakeWebSocket[] = [];
  onclose?: () => void;
  onerror?: () => void;
  onmessage?: (event: { data: string }) => void;
  readyState = FakeWebSocket.OPEN;
  sent: string[] = [];

  constructor(_url: string) {
    FakeWebSocket.instances.push(this);
  }

  close = () => {
    this.readyState = 3;
  };
  send = (body: string) => {
    this.sent.push(body);
  };
}

const aliceId = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');

const RelayProbe = () => {
  useRelayConnection();
  return null;
};

const flushEvents = () => new Promise(resolve => setTimeout(resolve));

describe('useRelayConnection Web Push integration', () => {
  afterEach(() => {
    cleanup();
    rimuoviIdentitaLocale();
    vi.unstubAllGlobals();
    FakeWebSocket.instances = [];
  });

  it('aggiorna pushStato su push.subscribed e instrada gli errori push.subscribe su pushErrore senza toast globale', async () => {
    // Given
    vi.stubGlobal('WebSocket', FakeWebSocket);
    vi.stubGlobal('location', { host: 'localhost:5173', protocol: 'http:' });
    const vapidKeyBytes = new Uint8Array(65);
    vapidKeyBytes[0] = 0x04;
    vapidKeyBytes.fill(0x41, 1);
    const vapidPublicKey = toBase64Url(vapidKeyBytes);

    memorizzaIdentitaLocale({
      provider: 'native',
      nickname: 'alice',
      publicKey: new Uint8Array(32).fill(1),
      tacitusId: aliceId,
    });
    const store = createTestStore();
    store.dispatch(
      identitaLocaleDisponibile({ nickname: 'alice', tacitusId: aliceId }),
    );
    store.dispatch(
      notificheConfigurate({ abilitate: true, permesso: 'granted' }),
    );

    render(
      <Provider store={store}>
        <RelayProbe />
      </Provider>,
    );

    const socket = FakeWebSocket.instances[0];
    socket.onmessage?.({
      data: JSON.stringify({
        v: 3,
        type: 'auth.ready',
        nickname: 'alice',
        tacitus_id: aliceId,
        vapid_public_key: vapidPublicKey,
      }),
    });
    await flushEvents();
    expect(store.getState().notifiche.vapidPublicKey).toBe(vapidPublicKey);

    // When: client sends push.subscribe and server acknowledges push.subscribed
    store.dispatch(pushSincronizzazioneAvviata());
    leggiRelay().iscriviPush('https://push.example.test/ok', {
      p256dh: 'p256dh',
      auth: 'auth',
    });
    const okReqId = JSON.parse(socket.sent[0]).request_id;
    socket.onmessage?.({
      data: JSON.stringify({
        v: 3,
        type: 'push.subscribed',
        request_id: okReqId,
      }),
    });

    // Then
    await waitFor(() =>
      expect(store.getState().notifiche.pushStato).toBe('attiva'),
    );

    // When: a subsequent push.subscribe receives a correlated server error
    store.dispatch(pushSincronizzazioneAvviata());
    leggiRelay().iscriviPush('https://push.example.test/fail', {
      p256dh: 'p256dh',
      auth: 'auth',
    });
    const failReqId = JSON.parse(socket.sent[1]).request_id;
    socket.onmessage?.({
      data: JSON.stringify({
        v: 3,
        type: 'error',
        request_id: failReqId,
        code: 'server_unavailable',
      }),
    });

    // Then: pushStato transitions to errore without emitting global feedback toast
    await waitFor(() =>
      expect(store.getState().notifiche.pushStato).toBe('errore'),
    );
    expect(store.getState().notifiche.pushErrore).toBe(
      'Server temporaneamente non disponibile.',
    );
    expect(store.getState().feedback.errore).toBeUndefined();
  });
});
