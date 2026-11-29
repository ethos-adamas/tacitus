import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseTacitusId } from '../../../domain/tacitusId';
import type { LocalIdentity } from '../../identity/identityProvider';

vi.mock('@tauri-apps/api/core', () => ({ isTauri: () => false }));
vi.mock('../../identity/identityProvider', () => ({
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
  readonly url: string;

  constructor(url: string) {
    this.url = url;
    FakeWebSocket.instances.push(this);
  }

  close = () => {
    this.readyState = 3;
  };
  send = (body: string) => {
    this.sent.push(body);
  };
}

const identity: LocalIdentity = {
  provider: 'native',
  nickname: 'alice',
  publicKey: new Uint8Array([1]),
  tacitusId: parseTacitusId('00000-00000-00000-00000-000000'),
};

const flushEvents = () => new Promise(resolve => setTimeout(resolve));

describe('Connessione Relay', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    FakeWebSocket.instances = [];
  });

  it('nasconde WebSocket e frame wire dietro comandi ed eventi tipizzati', async () => {
    // Given
    vi.stubGlobal('WebSocket', FakeWebSocket);
    vi.stubGlobal('location', {
      host: 'localhost:5173',
      protocol: 'http:',
    });
    const states: string[] = [];
    const frames: unknown[] = [];
    const { createRelayConnection } = await import('../relayConnection');
    const relay = createRelayConnection({
      leggiBlocchi: () => [identity.tacitusId],
      onDisconnected: vi.fn(),
      onError: vi.fn(),
      onFrame: frame => frames.push(frame),
      onStateChanged: state => states.push(state),
    });

    // When
    relay.connect(identity);
    const socket = FakeWebSocket.instances[0];
    socket.onmessage?.({
      data: JSON.stringify({
        v: 3,
        type: 'auth.challenge',
        nonce: 'challenge',
      }),
    });
    await flushEvents();
    socket.onmessage?.({
      data: JSON.stringify({
        v: 3,
        type: 'auth.ready',
        nickname: identity.nickname,
        tacitus_id: identity.tacitusId,
      }),
    });
    socket.onmessage?.({
      data: JSON.stringify({
        v: 3,
        type: 'contact.pending',
        tacitus_id: identity.tacitusId,
      }),
    });
    await flushEvents();
    relay.aggiungiContatto(identity.tacitusId);
    relay.bloccaContatto(identity.tacitusId);
    const richiestaBlocco = JSON.parse(socket.sent[3]).request_id;
    socket.onmessage?.({
      data: JSON.stringify({
        v: 3,
        type: 'error',
        request_id: richiestaBlocco,
        code: 'server_busy',
      }),
    });
    await flushEvents();

    // Then
    expect(socket.url).toBe('ws://localhost:5173/ws');
    expect(states).toEqual(['connecting', 'online']);
    expect(frames).toEqual([
      { tipo: 'intento-confermato', tacitusId: identity.tacitusId },
    ]);
    expect(socket.sent.map(value => JSON.parse(value).type)).toEqual([
      'auth.respond',
      'contact.blocks.sync',
      'contact.add',
      'contact.block',
    ]);
    expect(JSON.parse(socket.sent[0])).toMatchObject({
      v: 3,
      type: 'auth.respond',
      features: ['reconnect_receipt', 'groups'],
    });
    expect(JSON.parse(socket.sent[1]).tacitus_ids).toEqual([
      identity.tacitusId,
    ]);
    expect(JSON.parse(socket.sent[2])).toMatchObject({
      v: 3,
      type: 'contact.add',
      tacitus_id: identity.tacitusId,
    });
    expect(socket.readyState).toBe(3);
  });
  it('scarta firma e frame della vecchia connessione dopo la riconnessione', async () => {
    // Given
    vi.stubGlobal('WebSocket', FakeWebSocket);
    const { authenticationSignature } =
      await import('../../identity/identityProvider');
    let complete!: (signature: Uint8Array) => void;
    vi.mocked(authenticationSignature).mockImplementationOnce(
      () =>
        new Promise(resolve => {
          complete = resolve;
        }),
    );
    const { createRelayConnection } = await import('../relayConnection');
    const onFrame = vi.fn();
    const relay = createRelayConnection({
      leggiBlocchi: () => [],
      onDisconnected: vi.fn(),
      onError: vi.fn(),
      onFrame,
      onStateChanged: vi.fn(),
    });
    relay.connect(identity);
    const old = FakeWebSocket.instances[0];
    old.onmessage?.({
      data: JSON.stringify({ v: 3, type: 'auth.challenge', nonce: 'old' }),
    });
    await flushEvents();
    old.onmessage?.({
      data: JSON.stringify({
        v: 3,
        type: 'contact.pending',
        tacitus_id: identity.tacitusId,
      }),
    });
    // When
    relay.connect(identity);
    complete(new Uint8Array([3]));
    await flushEvents();
    // Then
    expect(FakeWebSocket.instances[1].sent).toEqual([]);
    expect(onFrame).not.toHaveBeenCalled();
    relay.close();
  });

  it('invia contact.reconnect.sync con massimo 64 contatti e ignora liste vuote', async () => {
    // Given
    vi.stubGlobal('WebSocket', FakeWebSocket);
    const { createRelayConnection } = await import('../relayConnection');
    const onFrame = vi.fn();
    const onError = vi.fn();
    const relay = createRelayConnection({
      leggiBlocchi: () => [],
      onDisconnected: vi.fn(),
      onError,
      onFrame,
      onStateChanged: vi.fn(),
    });
    relay.connect(identity);
    const socket = FakeWebSocket.instances[0];
    const entries = Array.from({ length: 70 }, (_, index) => ({
      tacitusId: identity.tacitusId,
      nickname: `peer${index}`,
      publicKey: 'pk',
      signature: 'sig',
    }));

    // When
    relay.sincronizzaRiconnessioni([]);
    relay.sincronizzaRiconnessioni(entries);
    const syncFrame = JSON.parse(socket.sent[0]);
    socket.onmessage?.({
      data: JSON.stringify({
        v: 3,
        type: 'contact.reconnect.synced',
        request_id: syncFrame.request_id,
      }),
    });
    await flushEvents();

    // Then
    expect(socket.sent).toHaveLength(1);
    expect(syncFrame.type).toBe('contact.reconnect.sync');
    expect(syncFrame.contacts).toHaveLength(64);
    expect(syncFrame.contacts[0]).toEqual({
      tacitus_id: identity.tacitusId,
      nickname: 'peer0',
      public_key: 'pk',
      signature: 'sig',
    });
    expect(onFrame).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
    relay.close();
  });
});
