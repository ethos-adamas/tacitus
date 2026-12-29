import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseTacitusId } from '../../../domain/tacitusId';
import { toBase64Url } from '../../encoding/base64Url';
import type { LocalIdentity } from '../../identity/identityProvider';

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
  provider: 'browser',
  nickname: 'alice',
  publicKey: new Uint8Array([1]),
  privateKey: {} as CryptoKey,
  storageKey: {} as CryptoKey,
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
        v: 5,
        type: 'auth.challenge',
        nonce: 'challenge',
      }),
    });
    await flushEvents();
    socket.onmessage?.({
      data: JSON.stringify({
        v: 5,
        type: 'auth.ready',
        nickname: identity.nickname,
        tacitus_id: identity.tacitusId,
      }),
    });
    socket.onmessage?.({
      data: JSON.stringify({
        v: 5,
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
        v: 5,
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
      v: 5,
      type: 'auth.respond',
      features: [
        'reconnect_receipt',
        'groups',
        'offline_delivery',
        'group_roles',
        'async_attachments',
      ],
    });
    expect(JSON.parse(socket.sent[1]).tacitus_ids).toEqual([
      identity.tacitusId,
    ]);
    expect(JSON.parse(socket.sent[2])).toMatchObject({
      v: 5,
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
      data: JSON.stringify({ v: 5, type: 'auth.challenge', nonce: 'old' }),
    });
    await flushEvents();
    old.onmessage?.({
      data: JSON.stringify({
        v: 5,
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
    const syncFrames = socket.sent.map(raw => JSON.parse(raw));
    for (const syncFrame of syncFrames) {
      socket.onmessage?.({
        data: JSON.stringify({
          v: 5,
          type: 'contact.reconnect.synced',
          request_id: syncFrame.request_id,
        }),
      });
    }
    await flushEvents();

    // Then: 70 contatti vengono limitati a 64 e suddivisi in 8 frame da 8 ricevute ciascuno
    expect(syncFrames).toHaveLength(8);
    expect(syncFrames.every(f => f.type === 'contact.reconnect.sync')).toBe(
      true,
    );
    expect(syncFrames.map(f => f.contacts.length)).toEqual([
      8, 8, 8, 8, 8, 8, 8, 8,
    ]);
    expect(syncFrames[0].contacts[0]).toEqual({
      tacitus_id: identity.tacitusId,
      nickname: 'peer0',
      public_key: 'pk',
      signature: 'sig',
    });
    expect(syncFrames[7].contacts[7].nickname).toBe('peer63');
    expect(onFrame).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
    relay.close();
  });

  it('correla request_id dei comandi group.join / group.invite.respond con gli errori group_member_revoked e group_dissolved', async () => {
    // Given
    vi.stubGlobal('WebSocket', FakeWebSocket);
    const { parseGroupId } = await import('../../../domain/gruppi');
    const { createRelayConnection } = await import('../relayConnection');
    const groupId = parseGroupId('5G5DX-6P175-0PJ6E-Q37T0-Q94YJC');
    const onError = vi.fn();
    const onGroupError = vi.fn();
    const relay = createRelayConnection({
      leggiBlocchi: () => [],
      onDisconnected: vi.fn(),
      onError,
      onGroupError,
      onFrame: vi.fn(),
      onStateChanged: vi.fn(),
    });
    relay.connect(identity);
    const socket = FakeWebSocket.instances[0];

    // When
    relay.uniscitiAlGruppo({
      groupId,
      groupName: 'Radio',
      creatorId: identity.tacitusId,
      creatorNickname: 'alice',
      creatorPublicKey: 'pk',
      memberEpoch: 1,
      memberSignature: 'sig',
      revocations: [],
    });
    const joinReqId = JSON.parse(socket.sent[0]).request_id;
    socket.onmessage?.({
      data: JSON.stringify({
        v: 5,
        type: 'error',
        request_id: joinReqId,
        code: 'group_member_revoked',
      }),
    });
    relay.rispondiInvitoGruppo(groupId, true);
    const respondReqId = JSON.parse(socket.sent[1]).request_id;
    socket.onmessage?.({
      data: JSON.stringify({
        v: 5,
        type: 'error',
        request_id: respondReqId,
        code: 'group_dissolved',
      }),
    });
    await flushEvents();

    // Then
    expect(onGroupError).toHaveBeenNthCalledWith(1, {
      codice: 'group_member_revoked',
      groupId,
      azione: 'join',
    });
    expect(onGroupError).toHaveBeenNthCalledWith(2, {
      codice: 'group_dissolved',
      groupId,
      azione: 'invite-respond',
    });
    expect(onError).toHaveBeenCalledTimes(2);
    relay.close();
  });

  it('trasmette vapid_public_key su auth.ready e invia frame canonici push.subscribe / push.unsubscribe', async () => {
    // Given
    vi.stubGlobal('WebSocket', FakeWebSocket);
    const vapidKeyBytes = new Uint8Array(65);
    vapidKeyBytes[0] = 0x04;
    vapidKeyBytes.fill(0x5a, 1);
    const vapidPublicKey = toBase64Url(vapidKeyBytes);
    const stateChanges: Array<{
      state: string;
      vapidPublicKey: string | null | undefined;
    }> = [];
    const frames: unknown[] = [];
    const { createRelayConnection } = await import('../relayConnection');
    const relay = createRelayConnection({
      leggiBlocchi: () => [],
      onDisconnected: vi.fn(),
      onError: vi.fn(),
      onFrame: frame => frames.push(frame),
      onStateChanged: (state, meta) =>
        stateChanges.push({ state, vapidPublicKey: meta?.vapidPublicKey }),
    });

    // When
    relay.connect(identity);
    const socket = FakeWebSocket.instances[0];
    socket.onmessage?.({
      data: JSON.stringify({
        v: 5,
        type: 'auth.ready',
        nickname: identity.nickname,
        tacitus_id: identity.tacitusId,
        vapid_public_key: vapidPublicKey,
      }),
    });
    await flushEvents();
    relay.iscriviPush('https://push.example.test/sub', {
      p256dh: 'p256dh-b64url',
      auth: 'auth-b64url',
    });
    relay.disiscriviPush('https://push.example.test/sub');
    const subFrame = JSON.parse(socket.sent[0]);
    const unsubFrame = JSON.parse(socket.sent[1]);
    socket.onmessage?.({
      data: JSON.stringify({
        v: 5,
        type: 'push.subscribed',
        request_id: subFrame.request_id,
      }),
    });
    socket.onmessage?.({
      data: JSON.stringify({
        v: 5,
        type: 'push.unsubscribed',
        request_id: unsubFrame.request_id,
      }),
    });
    await flushEvents();

    // Then
    expect(stateChanges).toEqual([
      { state: 'connecting', vapidPublicKey: undefined },
      { state: 'online', vapidPublicKey },
    ]);
    expect(subFrame).toMatchObject({
      v: 5,
      type: 'push.subscribe',
      endpoint: 'https://push.example.test/sub',
      keys: {
        p256dh: 'p256dh-b64url',
        auth: 'auth-b64url',
      },
    });
    expect(subFrame.request_id).toEqual(expect.any(String));
    expect(unsubFrame).toMatchObject({
      v: 5,
      type: 'push.unsubscribe',
      endpoint: 'https://push.example.test/sub',
    });
    expect(unsubFrame.request_id).toEqual(expect.any(String));
    expect(frames).toEqual([
      { tipo: 'push-iscritto', richiesta: subFrame.request_id },
      { tipo: 'push-disiscritto', richiesta: unsubFrame.request_id },
    ]);
    relay.close();
  });

  it('correlates push.subscribe error via request_id to onPushError without calling onError and ignores push.unsubscribe errors for onPushError', async () => {
    // Given
    vi.stubGlobal('WebSocket', FakeWebSocket);
    const onError = vi.fn();
    const onPushError = vi.fn();
    const { createRelayConnection } = await import('../relayConnection');
    const relay = createRelayConnection({
      leggiBlocchi: () => [],
      onDisconnected: vi.fn(),
      onError,
      onPushError,
      onFrame: vi.fn(),
      onStateChanged: vi.fn(),
    });
    relay.connect(identity);
    const socket = FakeWebSocket.instances[0];
    relay.iscriviPush('https://push.example.test/sub', {
      p256dh: 'p256dh-b64url',
      auth: 'auth-b64url',
    });
    relay.disiscriviPush('https://push.example.test/sub');
    const subReqId = JSON.parse(socket.sent[0]).request_id;
    const unsubReqId = JSON.parse(socket.sent[1]).request_id;

    // When
    socket.onmessage?.({
      data: JSON.stringify({
        v: 5,
        type: 'error',
        request_id: subReqId,
        code: 'server_unavailable',
      }),
    });
    socket.onmessage?.({
      data: JSON.stringify({
        v: 5,
        type: 'error',
        request_id: unsubReqId,
        code: 'invalid_request',
      }),
    });
    await flushEvents();

    // Then
    expect(onPushError).toHaveBeenCalledTimes(1);
    expect(onPushError).toHaveBeenCalledWith(
      'Servizio temporaneamente non disponibile.',
    );
    expect(onError).not.toHaveBeenCalled();
    relay.close();
  });

  it('inoltra queue.drained e correla offline_queue_full su message.send e group.message.send', async () => {
    // Given
    vi.stubGlobal('WebSocket', FakeWebSocket);
    const { parseGroupId } = await import('../../../domain/gruppi');
    const groupId = parseGroupId('5G5DX-6P175-0PJ6E-Q37T0-Q94YJC');
    const frames: unknown[] = [];
    const errors: string[] = [];
    const messageRejected: Array<{ richiesta: string; codice: string }> = [];
    const groupMessageRejected: Array<{ richiesta: string; codice: string }> =
      [];
    const { createRelayConnection } = await import('../relayConnection');
    const relay = createRelayConnection({
      leggiBlocchi: () => [],
      onDisconnected: vi.fn(),
      onError: msg => errors.push(msg),
      onFrame: frame => frames.push(frame),
      onMessageRejected: (richiesta, codice) =>
        messageRejected.push({ richiesta, codice }),
      onGroupMessageRejected: (richiesta, codice) =>
        groupMessageRejected.push({ richiesta, codice }),
      onStateChanged: vi.fn(),
    });
    relay.connect(identity);
    const socket = FakeWebSocket.instances[0];

    // When
    socket.onmessage?.({
      data: JSON.stringify({ v: 5, type: 'queue.drained' }),
    });
    const req1 = relay.inviaMessaggio(identity.tacitusId, 'cipher-1');
    const req2 = relay.inviaMessaggioGruppo(groupId, 'cipher-2');
    socket.onmessage?.({
      data: JSON.stringify({
        v: 5,
        type: 'error',
        request_id: req1,
        code: 'offline_queue_full',
      }),
    });
    socket.onmessage?.({
      data: JSON.stringify({
        v: 5,
        type: 'error',
        request_id: req2,
        code: 'offline_queue_full',
      }),
    });
    await flushEvents();

    // Then
    expect(frames).toEqual([{ tipo: 'coda-drenata' }]);
    expect(errors).toEqual([
      'Troppi messaggi in attesa per questo contatto. Riprova quando torna online.',
      'Troppi messaggi in attesa per questo contatto. Riprova quando torna online.',
    ]);
    expect(messageRejected).toEqual([
      { richiesta: req1 as string, codice: 'offline_queue_full' },
    ]);
    expect(groupMessageRejected).toEqual([
      { richiesta: req2 as string, codice: 'offline_queue_full' },
    ]);
    relay.close();
  });

  it('sopprime errori transitori su ripresa mobile e notifica solo dopo 3 fallimenti consecutivi', async () => {
    // Given
    vi.useFakeTimers();
    vi.stubGlobal('WebSocket', FakeWebSocket);
    const onError = vi.fn();
    const { createRelayConnection } = await import('../relayConnection');
    const relay = createRelayConnection({
      leggiBlocchi: () => [],
      onDisconnected: vi.fn(),
      onError,
      onFrame: vi.fn(),
      onStateChanged: vi.fn(),
      random: () => 0.5,
    });
    relay.connect(identity);

    // When: 1° e 2° errore/chiusura transitori (es. risveglio PWA da background)
    FakeWebSocket.instances[0].onerror?.();
    FakeWebSocket.instances[0].onclose?.();
    vi.advanceTimersByTime(2_000);
    FakeWebSocket.instances[1].onerror?.();
    FakeWebSocket.instances[1].onclose?.();

    // Then: nessun banner fastidioso nei primi 2 tentativi
    expect(onError).not.toHaveBeenCalled();

    // When: 3° fallimento consecutivo (server effettivamente irraggiungibile)
    vi.advanceTimersByTime(2_000);
    FakeWebSocket.instances[2].onerror?.();
    FakeWebSocket.instances[2].onclose?.();

    // Then: errore mostrato una sola volta
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledWith('Connessione non riuscita.');

    // When: rientro in foreground durante l'attesa del timer riconnette subito
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: 'visible',
    });
    document.dispatchEvent(new Event('visibilitychange'));

    // Then: nuovo socket aperto immediatamente senza attendere i 2 secondi
    expect(FakeWebSocket.instances).toHaveLength(4);
    relay.close();
    vi.useRealTimers();
  });

  it('invia identity.nickname.update, risolve su identity.nickname.updated, rigetta su error o disconnessione e inoltra i broadcast nickname', async () => {
    // Given
    vi.stubGlobal('WebSocket', FakeWebSocket);
    const { parseGroupId } = await import('../../../domain/gruppi');
    const groupId = parseGroupId('5G5DX-6P175-0PJ6E-Q37T0-Q94YJC');
    const frames: unknown[] = [];
    const onError = vi.fn();
    const { createRelayConnection } = await import('../relayConnection');
    const relay = createRelayConnection({
      leggiBlocchi: () => [],
      onDisconnected: vi.fn(),
      onError,
      onFrame: frame => frames.push(frame),
      onStateChanged: vi.fn(),
    });
    relay.connect(identity);
    const socket = FakeWebSocket.instances[0];
    const sig = new Uint8Array(64).fill(7);

    // When: invio riuscito con conferma identity.nickname.updated
    const pendingSuccess = relay.aggiornaNickname!('alice_2', 5_000, sig);
    const sentFrame = JSON.parse(socket.sent[0]);
    expect(sentFrame).toMatchObject({
      v: 5,
      type: 'identity.nickname.update',
      nickname: 'alice_2',
      updated_at: 5_000,
      signature: toBase64Url(sig),
    });
    socket.onmessage?.({
      data: JSON.stringify({
        v: 5,
        type: 'identity.nickname.updated',
        request_id: sentFrame.request_id,
        nickname: 'alice_2',
        updated_at: 5_000,
      }),
    });

    // Then
    await expect(pendingSuccess).resolves.toEqual({
      nickname: 'alice_2',
      updatedAt: 5_000,
    });
    expect(frames).toContainEqual({
      tipo: 'nickname-identita-aggiornato',
      richiesta: sentFrame.request_id,
      nickname: 'alice_2',
      aggiornatoIl: 5_000,
    });

    // When: arrivano broadcast contact.nickname.updated e group.member.nickname.updated
    socket.onmessage?.({
      data: JSON.stringify({
        v: 5,
        type: 'contact.nickname.updated',
        tacitus_id: identity.tacitusId,
        nickname: 'bob_2',
        updated_at: 5_100,
      }),
    });
    socket.onmessage?.({
      data: JSON.stringify({
        v: 5,
        type: 'group.member.nickname.updated',
        group_id: groupId,
        tacitus_id: identity.tacitusId,
        nickname: 'bob_2',
        updated_at: 5_100,
      }),
    });
    await flushEvents();

    // Then
    expect(frames).toContainEqual({
      tipo: 'nickname-contatto-aggiornato',
      tacitusId: identity.tacitusId,
      nickname: 'bob_2',
      aggiornatoIl: 5_100,
    });
    expect(frames).toContainEqual({
      tipo: 'nickname-membro-gruppo-aggiornato',
      groupId,
      tacitusId: identity.tacitusId,
      nickname: 'bob_2',
      aggiornatoIl: 5_100,
    });

    // When: il server rifiuta con error correlato
    const pendingError = relay.aggiornaNickname!('alice_3', 5_001, sig);
    const errReqId = JSON.parse(socket.sent[1]).request_id;
    socket.onmessage?.({
      data: JSON.stringify({
        v: 5,
        type: 'error',
        request_id: errReqId,
        code: 'invalid_request',
      }),
    });

    // Then: la promise rigetta senza toast duplicato
    await expect(pendingError).rejects.toThrow('Richiesta non valida.');
    expect(onError).not.toHaveBeenCalled();

    // When: il socket si chiude mentre una richiesta nickname è pendente
    const pendingDisconnect = relay.aggiornaNickname!('alice_4', 5_002, sig);
    socket.onclose?.();

    // Then
    await expect(pendingDisconnect).rejects.toThrow('Connessione interrotta.');

    // When: scatta il timeout su mancata risposta
    vi.useFakeTimers();
    relay.connect(identity);
    const pendingTimeout = relay.aggiornaNickname!('alice_5', 5_003, sig);
    const timeoutExpectation = expect(pendingTimeout).rejects.toThrow(
      'Tempo scaduto durante l’aggiornamento del nickname.',
    );
    await vi.advanceTimersByTimeAsync(10_000);
    await timeoutExpectation;
    relay.close();
    vi.useRealTimers();
  });

  it('pulisce richiestePushPendenti su push.subscribed e push.unsubscribed senza sopprimere o instradare errori tardivi', async () => {
    // Given
    vi.stubGlobal('WebSocket', FakeWebSocket);
    const onError = vi.fn();
    const onPushError = vi.fn();
    const { createRelayConnection } = await import('../relayConnection');
    const relay = createRelayConnection({
      leggiBlocchi: () => [],
      onDisconnected: vi.fn(),
      onError,
      onPushError,
      onFrame: vi.fn(),
      onStateChanged: vi.fn(),
    });
    relay.connect(identity);
    const socket = FakeWebSocket.instances[0];

    // When: iscriviPush e disiscriviPush vengono confermati da push.subscribed e push.unsubscribed
    relay.iscriviPush('https://push.example.test/sub', {
      p256dh: 'p256dh-b64url',
      auth: 'auth-b64url',
    });
    relay.disiscriviPush('https://push.example.test/sub');
    const subReqId = JSON.parse(socket.sent[0]).request_id;
    const unsubReqId = JSON.parse(socket.sent[1]).request_id;
    socket.onmessage?.({
      data: JSON.stringify({
        v: 5,
        type: 'push.subscribed',
        request_id: subReqId,
      }),
    });
    socket.onmessage?.({
      data: JSON.stringify({
        v: 5,
        type: 'push.unsubscribed',
        request_id: unsubReqId,
      }),
    });
    await flushEvents();

    // When: arrivano successivamente errori con gli stessi request_id già conclusi
    socket.onmessage?.({
      data: JSON.stringify({
        v: 5,
        type: 'error',
        request_id: subReqId,
        code: 'server_unavailable',
      }),
    });
    socket.onmessage?.({
      data: JSON.stringify({
        v: 5,
        type: 'error',
        request_id: unsubReqId,
        code: 'invalid_request',
      }),
    });
    await flushEvents();

    // Then: richiestePushPendenti era già stata svuotata, quindi onPushError non scatta
    expect(onPushError).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledTimes(2);
    relay.close();
  });

  it('tronca contact.blocks.sync al limite di 1024 blocchi lato client', async () => {
    // Given
    vi.stubGlobal('WebSocket', FakeWebSocket);
    const { createRelayConnection } = await import('../relayConnection');
    const troppiBlocchi = Array.from(
      { length: 1_100 },
      () => identity.tacitusId,
    );
    const relay = createRelayConnection({
      leggiBlocchi: () => troppiBlocchi,
      onDisconnected: vi.fn(),
      onError: vi.fn(),
      onFrame: vi.fn(),
      onStateChanged: vi.fn(),
    });

    // When
    relay.connect(identity);
    const socket = FakeWebSocket.instances[0];
    socket.onmessage?.({
      data: JSON.stringify({
        v: 5,
        type: 'auth.challenge',
        nonce: 'challenge',
      }),
    });
    await flushEvents();

    // Then
    const syncFrame = JSON.parse(socket.sent[1]);
    expect(syncFrame.type).toBe('contact.blocks.sync');
    expect(syncFrame.tacitus_ids).toHaveLength(1_024);
    relay.close();
  });

  it('applica backoff esponenziale con jitter sulla riconnessione, azzera su auth.ready e mette in pausa offline', async () => {
    // Given
    vi.useFakeTimers();
    vi.stubGlobal('WebSocket', FakeWebSocket);
    const originalOnline = navigator.onLine;
    Object.defineProperty(navigator, 'onLine', {
      configurable: true,
      value: true,
    });
    const { createRelayConnection } = await import('../relayConnection');
    const relay = createRelayConnection({
      leggiBlocchi: () => [],
      onDisconnected: vi.fn(),
      onError: vi.fn(),
      onFrame: vi.fn(),
      onStateChanged: vi.fn(),
      random: () => 0.5,
    });
    relay.connect(identity);
    expect(FakeWebSocket.instances).toHaveLength(1);

    // When / Then: 1° tentativo a 1000ms, 2° a 2000ms, 3° a 4000ms, 4° a 8000ms, 5° a 16000ms, 6° a 30000ms (cap)
    const expectedDelays = [1_000, 2_000, 4_000, 8_000, 16_000, 30_000, 30_000];
    for (let i = 0; i < expectedDelays.length; i += 1) {
      const delay = expectedDelays[i];
      FakeWebSocket.instances[i].onclose?.();
      vi.advanceTimersByTime(delay - 1);
      expect(FakeWebSocket.instances).toHaveLength(i + 1);
      vi.advanceTimersByTime(1);
      expect(FakeWebSocket.instances).toHaveLength(i + 2);
    }

    // When: auth.ready resetta il contatore backoff
    const currentSocket = FakeWebSocket.instances.at(-1)!;
    currentSocket.onmessage?.({
      data: JSON.stringify({
        v: 5,
        type: 'auth.ready',
        nickname: identity.nickname,
        tacitus_id: identity.tacitusId,
      }),
    });
    await vi.advanceTimersByTimeAsync(0);

    // Then: una disconnessione successiva riparte dal delay base (1000ms)
    const countBeforeClose = FakeWebSocket.instances.length;
    currentSocket.onclose?.();
    vi.advanceTimersByTime(999);
    expect(FakeWebSocket.instances).toHaveLength(countBeforeClose);
    vi.advanceTimersByTime(1);
    expect(FakeWebSocket.instances).toHaveLength(countBeforeClose + 1);

    // When: il browser va offline prima della chiusura
    Object.defineProperty(navigator, 'onLine', {
      configurable: true,
      value: false,
    });
    const offlineSocket = FakeWebSocket.instances.at(-1)!;
    const countWhileOffline = FakeWebSocket.instances.length;
    offlineSocket.onclose?.();
    vi.advanceTimersByTime(60_000);

    // Then: nessuno storm di riconnessioni finché offline
    expect(FakeWebSocket.instances).toHaveLength(countWhileOffline);

    // When: il browser torna online
    Object.defineProperty(navigator, 'onLine', {
      configurable: true,
      value: true,
    });
    window.dispatchEvent(new Event('online'));

    // Then: la riconnessione riparte immediatamente
    expect(FakeWebSocket.instances).toHaveLength(countWhileOffline + 1);

    relay.close();
    Object.defineProperty(navigator, 'onLine', {
      configurable: true,
      value: originalOnline,
    });
    vi.useRealTimers();
  });

  it('applica jitter ±25% al delay di riconnessione', async () => {
    // Given
    vi.useFakeTimers();
    vi.stubGlobal('WebSocket', FakeWebSocket);
    const { createRelayConnection } = await import('../relayConnection');
    const relayMin = createRelayConnection({
      leggiBlocchi: () => [],
      onDisconnected: vi.fn(),
      onError: vi.fn(),
      onFrame: vi.fn(),
      onStateChanged: vi.fn(),
      random: () => 0,
    });
    const relayMax = createRelayConnection({
      leggiBlocchi: () => [],
      onDisconnected: vi.fn(),
      onError: vi.fn(),
      onFrame: vi.fn(),
      onStateChanged: vi.fn(),
      random: () => 1,
    });

    // When
    relayMin.connect(identity);
    relayMax.connect(identity);
    FakeWebSocket.instances[0].onclose?.();
    FakeWebSocket.instances[1].onclose?.();

    // Then: random=0 -> 750ms, random=1 -> 1250ms
    vi.advanceTimersByTime(749);
    expect(FakeWebSocket.instances).toHaveLength(2);
    vi.advanceTimersByTime(1);
    expect(FakeWebSocket.instances).toHaveLength(3);
    vi.advanceTimersByTime(499);
    expect(FakeWebSocket.instances).toHaveLength(3);
    vi.advanceTimersByTime(1);
    expect(FakeWebSocket.instances).toHaveLength(4);

    relayMin.close();
    relayMax.close();
    vi.useRealTimers();
  });

  it('trasmette mediaToken e iceServers da auth.ready v4 tramite onStateChanged', async () => {
    // Given
    vi.stubGlobal('WebSocket', FakeWebSocket);
    const iceServers = [
      { urls: ['stun:stun.tacitus.example:3478'] },
      {
        urls: ['turns:turn.tacitus.example:5349?transport=tcp'],
        username: 'alice',
        credential: 'secret',
      },
    ];
    const metas: unknown[] = [];
    const { createRelayConnection } = await import('../relayConnection');
    const relay = createRelayConnection({
      leggiBlocchi: () => [],
      onDisconnected: vi.fn(),
      onError: vi.fn(),
      onFrame: vi.fn(),
      onStateChanged: (_state, meta) => metas.push(meta),
    });

    // When
    relay.connect(identity);
    const socket = FakeWebSocket.instances[0];
    socket.onmessage?.({
      data: JSON.stringify({
        v: 5,
        type: 'auth.ready',
        nickname: identity.nickname,
        tacitus_id: identity.tacitusId,
        media_token: 'media-token-v4',
        ice_servers: iceServers,
      }),
    });
    await flushEvents();

    // Then
    expect(metas[1]).toEqual({
      vapidPublicKey: null,
      nickname: identity.nickname,
      mediaToken: 'media-token-v4',
      iceServers,
    });
    relay.close();
  });

  it('invia tutti gli 8 comandi call.* / group.call.* v4 e inoltra i 10 frame server di chiamata', async () => {
    // Given
    vi.stubGlobal('WebSocket', FakeWebSocket);
    const { parseGroupId } = await import('../../../domain/gruppi');
    const groupId = parseGroupId('5G5DX-6P175-0PJ6E-Q37T0-Q94YJC');
    const bobId = parseTacitusId('3G3DX-6P175-0PJ6E-Q37T0-Q94YJC');
    const devId = '01040-G2081-040G2-08104-0G2081';
    const frames: unknown[] = [];
    const { createRelayConnection } = await import('../relayConnection');
    const relay = createRelayConnection({
      leggiBlocchi: () => [],
      onDisconnected: vi.fn(),
      onError: vi.fn(),
      onFrame: frame => frames.push(frame),
      onStateChanged: vi.fn(),
    });
    relay.connect(identity);
    const socket = FakeWebSocket.instances[0];

    // When: invia tutti gli 8 comandi di chiamata 1:1 e di gruppo
    const inviteReqId = relay.inviaInvitoChiamata!({
      toId: bobId,
      callId: 'call-1',
      video: true,
      body: 'offer-body',
    });
    const acceptReqId = relay.accettaChiamata!({
      toId: bobId,
      callId: 'call-1',
      video: false,
      body: 'answer-body',
    });
    const iceReqId = relay.inviaIceChiamata!({
      toId: bobId,
      toDeviceId: devId,
      callId: 'call-1',
      body: 'ice-body',
    });
    const endReqId = relay.terminaChiamata!({
      toId: bobId,
      callId: 'call-1',
      reason: 'hangup',
    });
    const mediaStateReqId = relay.inviaStatoMediaChiamata!({
      toId: bobId,
      toDeviceId: devId,
      callId: 'call-1',
      body: 'media-state-body',
    });
    const groupJoinReqId = relay.entraChiamataGruppo!(groupId, true);
    relay.esciChiamataGruppo!(groupId);
    const groupSignalReqId = relay.inviaSegnaleChiamataGruppo!({
      groupId,
      toId: bobId,
      toDeviceId: devId,
      signalKind: 'media_key',
      body: 'sender-media-key',
    });

    // When: il server risponde con i frame di chiamata
    socket.onmessage?.({
      data: JSON.stringify({
        v: 5,
        type: 'call.sent',
        request_id: inviteReqId,
        to_id: bobId,
        call_id: 'call-1',
      }),
    });
    socket.onmessage?.({
      data: JSON.stringify({
        v: 5,
        type: 'group.call.state',
        request_id: groupJoinReqId,
        group_id: groupId,
        participants: [{ tacitus_id: bobId, device_id: devId, video: true }],
      }),
    });
    socket.onmessage?.({
      data: JSON.stringify({
        v: 5,
        type: 'call.ended',
        from_id: bobId,
        call_id: 'call-1',
        reason: 'busy',
      }),
    });
    await flushEvents();

    // Then: tutti gli 8 frame emessi hanno v: 4 e schema wire canonico
    const sent = socket.sent.map(raw => JSON.parse(raw));
    expect(sent).toHaveLength(8);
    expect(sent[0]).toEqual({
      v: 5,
      type: 'call.invite',
      request_id: inviteReqId,
      to_id: bobId,
      call_id: 'call-1',
      video: true,
      body: 'offer-body',
    });
    expect('to_device_id' in sent[0]).toBe(false);
    expect(sent[1]).toEqual({
      v: 5,
      type: 'call.accept',
      request_id: acceptReqId,
      to_id: bobId,
      call_id: 'call-1',
      video: false,
      body: 'answer-body',
    });
    expect(sent[2]).toEqual({
      v: 5,
      type: 'call.ice',
      request_id: iceReqId,
      to_id: bobId,
      to_device_id: devId,
      call_id: 'call-1',
      body: 'ice-body',
    });
    expect(sent[3]).toEqual({
      v: 5,
      type: 'call.hangup',
      request_id: endReqId,
      to_id: bobId,
      call_id: 'call-1',
      reason: 'hangup',
    });
    expect(sent[4]).toEqual({
      v: 5,
      type: 'call.media_state',
      request_id: mediaStateReqId,
      to_id: bobId,
      to_device_id: devId,
      call_id: 'call-1',
      body: 'media-state-body',
    });
    expect(sent[5]).toEqual({
      v: 5,
      type: 'group.call.join',
      request_id: groupJoinReqId,
      group_id: groupId,
      video: true,
    });
    expect(sent[6]).toMatchObject({
      v: 5,
      type: 'group.call.leave',
      group_id: groupId,
    });
    expect(sent[7]).toEqual({
      v: 5,
      type: 'group.call.signal',
      request_id: groupSignalReqId,
      group_id: groupId,
      to_id: bobId,
      to_device_id: devId,
      signal_kind: 'media_key',
      body: 'sender-media-key',
    });
    expect(frames).toEqual([
      {
        tipo: 'chiamata-inviata',
        richiesta: inviteReqId,
        toId: bobId,
        callId: 'call-1',
      },
      {
        tipo: 'stato-chiamata-gruppo',
        richiesta: groupJoinReqId,
        groupId,
        participants: [{ tacitusId: bobId, deviceId: devId, video: true }],
      },
      {
        tipo: 'chiamata-terminata',
        fromId: bobId,
        callId: 'call-1',
        reason: 'busy',
      },
    ]);
    relay.close();
  });

  it('sopprime i toast generici per errori transitori di ICE/hangup/media_state/segnali di gruppo ma notifica onCallError e gli errori di invito', async () => {
    // Given
    vi.stubGlobal('WebSocket', FakeWebSocket);
    const { parseGroupId } = await import('../../../domain/gruppi');
    const groupId = parseGroupId('5G5DX-6P175-0PJ6E-Q37T0-Q94YJC');
    const bobId = parseTacitusId('3G3DX-6P175-0PJ6E-Q37T0-Q94YJC');
    const onError = vi.fn();
    const onCallError = vi.fn();
    const { createRelayConnection } = await import('../relayConnection');
    const relay = createRelayConnection({
      leggiBlocchi: () => [],
      onDisconnected: vi.fn(),
      onError,
      onCallError,
      onFrame: vi.fn(),
      onStateChanged: vi.fn(),
    });
    relay.connect(identity);
    const socket = FakeWebSocket.instances[0];

    // When: richieste transitorie che ricevono contact_unavailable / group_unavailable
    const iceReqId = relay.inviaIceChiamata!({
      toId: bobId,
      callId: 'call-race',
      body: 'cand-1',
    });
    const endReqId = relay.terminaChiamata!({
      toId: bobId,
      callId: 'call-race',
      reason: 'hangup',
    });
    const mediaReqId = relay.inviaStatoMediaChiamata!({
      toId: bobId,
      callId: 'call-race',
      body: 'muted',
    });
    const groupSigReqId = relay.inviaSegnaleChiamataGruppo!({
      groupId,
      toId: bobId,
      signalKind: 'ice',
      body: 'group-ice',
    });
    relay.esciChiamataGruppo!(groupId);
    const groupLeaveReqId = JSON.parse(socket.sent[4]).request_id;
    const inviteReqId = relay.inviaInvitoChiamata!({
      toId: bobId,
      callId: 'call-offline',
      video: false,
      body: 'offer',
    });

    for (const [request_id, code] of [
      [iceReqId, 'contact_unavailable'],
      [endReqId, 'contact_unavailable'],
      [mediaReqId, 'contact_unavailable'],
      [groupSigReqId, 'contact_unavailable'],
      [groupLeaveReqId, 'group_unavailable'],
      [inviteReqId, 'contact_unavailable'],
    ]) {
      socket.onmessage?.({
        data: JSON.stringify({
          v: 5,
          type: 'error',
          request_id,
          code,
        }),
      });
    }
    await flushEvents();

    // Then: solo call.invite mostra il toast generico, mentre onCallError riceve tutte le correlazioni
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledWith('Il contatto non è disponibile.');
    expect(onCallError).toHaveBeenCalledTimes(6);
    expect(onCallError).toHaveBeenNthCalledWith(1, {
      codice: 'contact_unavailable',
      richiesta: iceReqId,
      azione: 'ice',
      callId: 'call-race',
      toId: bobId,
    });
    expect(onCallError).toHaveBeenNthCalledWith(6, {
      codice: 'contact_unavailable',
      richiesta: inviteReqId,
      azione: 'invite',
      callId: 'call-offline',
      toId: bobId,
    });
    relay.close();
  });

  it('pulisce richiesteChiamataPendenti su call.sent così eventuali errori tardivi non vengono soppressi', async () => {
    // Given
    vi.stubGlobal('WebSocket', FakeWebSocket);
    const bobId = parseTacitusId('3G3DX-6P175-0PJ6E-Q37T0-Q94YJC');
    const onError = vi.fn();
    const onCallError = vi.fn();
    const { createRelayConnection } = await import('../relayConnection');
    const relay = createRelayConnection({
      leggiBlocchi: () => [],
      onDisconnected: vi.fn(),
      onError,
      onCallError,
      onFrame: vi.fn(),
      onStateChanged: vi.fn(),
    });
    relay.connect(identity);
    const socket = FakeWebSocket.instances[0];

    // When
    const endReqId = relay.terminaChiamata!({
      toId: bobId,
      callId: 'call-done',
      reason: 'hangup',
    });
    socket.onmessage?.({
      data: JSON.stringify({
        v: 5,
        type: 'call.sent',
        request_id: endReqId,
        to_id: bobId,
        call_id: 'call-done',
      }),
    });
    socket.onmessage?.({
      data: JSON.stringify({
        v: 5,
        type: 'error',
        request_id: endReqId,
        code: 'contact_unavailable',
      }),
    });
    await flushEvents();

    // Then
    expect(onCallError).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledTimes(1);
    relay.close();
  });

  it('non emette mai to_device_id su call.invite rispettando lo schema strict del backend (M2)', async () => {
    // Given
    vi.stubGlobal('WebSocket', FakeWebSocket);
    const bobId = parseTacitusId('3G3DX-6P175-0PJ6E-Q37T0-Q94YJC');
    const { createRelayConnection } = await import('../relayConnection');
    const relay = createRelayConnection({
      leggiBlocchi: () => [],
      onDisconnected: vi.fn(),
      onError: vi.fn(),
      onFrame: vi.fn(),
      onStateChanged: vi.fn(),
    });
    relay.connect(identity);
    const socket = FakeWebSocket.instances[0];

    // When: anche se un chiamante non tipizzato passasse toDeviceId a runtime
    const reqId = relay.inviaInvitoChiamata!({
      toId: bobId,
      callId: 'call-strict-wire',
      video: false,
      body: 'offer-body',
      ...({ toDeviceId: 'unexpected-dev' } as Record<string, unknown>),
    });

    // Then: il frame call.invite contiene solo i campi ammessi dal backend (deny_unknown_fields)
    const sent = JSON.parse(socket.sent[0]);
    expect(sent).toEqual({
      v: 5,
      type: 'call.invite',
      request_id: reqId,
      to_id: bobId,
      call_id: 'call-strict-wire',
      video: false,
      body: 'offer-body',
    });
    expect(Object.keys(sent).sort()).toEqual([
      'body',
      'call_id',
      'request_id',
      'to_id',
      'type',
      'v',
      'video',
    ]);
    relay.close();
  });

  it('suddivide contact.reconnect.sync (20 -> 8+8+4) e revoche group.join (20 -> 16 + 4 via group.revocations.sync)', async () => {
    // Given
    vi.stubGlobal('WebSocket', FakeWebSocket);
    const { parseGroupId } = await import('../../../domain/gruppi');
    const { createRelayConnection } = await import('../relayConnection');
    const groupId = parseGroupId('5G5DX-6P175-0PJ6E-Q37T0-Q94YJC');
    const relay = createRelayConnection({
      leggiBlocchi: () => [],
      onDisconnected: vi.fn(),
      onError: vi.fn(),
      onFrame: vi.fn(),
      onStateChanged: vi.fn(),
    });
    relay.connect(identity);
    const socket = FakeWebSocket.instances[0];

    const twentyContacts = Array.from({ length: 20 }, (_, i) => ({
      tacitusId: identity.tacitusId,
      nickname: `peer${i}`,
      publicKey: 'pk',
      signature: 'sig',
    }));
    const twentyRevocations = Array.from({ length: 20 }, (_, i) => ({
      targetId: identity.tacitusId,
      epoch: i + 1,
      revocationSignature: `sig-${i}`,
    }));

    // When
    relay.sincronizzaRiconnessioni(twentyContacts);
    const reconnectFrames = socket.sent.map(raw => JSON.parse(raw));
    socket.sent.length = 0;

    relay.uniscitiAlGruppo({
      groupId,
      groupName: 'BigGroup',
      creatorId: identity.tacitusId,
      creatorNickname: 'alice',
      creatorPublicKey: 'pk',
      memberEpoch: 1,
      memberSignature: 'sig',
      revocations: twentyRevocations,
    });
    const groupFrames = socket.sent.map(raw => JSON.parse(raw));

    // Then: 20 contatti -> 3 frame da 8, 8, 4
    expect(reconnectFrames.map(f => f.contacts.length)).toEqual([8, 8, 4]);
    expect(reconnectFrames.every(f => f.v === 5)).toBe(true);

    // And: 20 revoche -> group.join (16) + group.revocations.sync (offset 16, 4)
    expect(groupFrames).toHaveLength(2);
    expect(groupFrames[0].type).toBe('group.join');
    expect(groupFrames[0].revocations).toHaveLength(16);
    expect(groupFrames[1].type).toBe('group.revocations.sync');
    expect(groupFrames[1].offset).toBe(16);
    expect(groupFrames[1].revocations).toHaveLength(4);
    relay.close();
  });

  it('supporta pubblicaPrekeyPairing e recuperaPrekeyPairing con correlazione request_id e gestione errori', async () => {
    // Given
    vi.stubGlobal('WebSocket', FakeWebSocket);
    const { createRelayConnection } = await import('../relayConnection');
    const onError = vi.fn();
    const relay = createRelayConnection({
      leggiBlocchi: () => [],
      onDisconnected: vi.fn(),
      onError,
      onFrame: vi.fn(),
      onStateChanged: vi.fn(),
    });
    relay.connect(identity);
    const socket = FakeWebSocket.instances[0];
    const commitment =
      '831d24a08fa6a9f5c8cc93f3225f74f3030c63a3bdcec03db31ecee85489541b';

    // When: pubblica prekey bundle e riceve device.pairing.published
    const publishPromise = relay.pubblicaPrekeyPairing!({
      tacitusId: identity.tacitusId,
      deviceId: '01234-56789-ABCDE-FGHJK-MNPQR0',
      bundle: '{"v":3}',
    });
    const publishFrame = JSON.parse(socket.sent[0]);
    expect(publishFrame).toMatchObject({
      v: 5,
      type: 'device.pairing.publish',
      tacitus_id: identity.tacitusId,
      device_id: '01234-56789-ABCDE-FGHJK-MNPQR0',
      bundle: '{"v":3}',
    });
    socket.onmessage?.({
      data: JSON.stringify({
        v: 5,
        type: 'device.pairing.published',
        request_id: publishFrame.request_id,
        device_id: '01234-56789-ABCDE-FGHJK-MNPQR0',
        commitment,
        expires_at: 1_740_000_600,
      }),
    });
    await expect(publishPromise).resolves.toEqual({
      commitment,
      expiresAt: 1_740_000_600,
    });

    // When: recupera prekey bundle e riceve device.pairing.fetched
    const fetchPromise = relay.recuperaPrekeyPairing!(
      '01234-56789-ABCDE-FGHJK-MNPQR0',
    );
    const fetchFrame = JSON.parse(socket.sent[1]);
    expect(fetchFrame).toMatchObject({
      v: 5,
      type: 'device.pairing.fetch',
      device_id: '01234-56789-ABCDE-FGHJK-MNPQR0',
    });
    socket.onmessage?.({
      data: JSON.stringify({
        v: 5,
        type: 'device.pairing.fetched',
        request_id: fetchFrame.request_id,
        device_id: '01234-56789-ABCDE-FGHJK-MNPQR0',
        bundle: '{"v":3}',
        commitment,
        expires_at: 1_740_000_600,
      }),
    });
    await expect(fetchPromise).resolves.toEqual({
      deviceId: '01234-56789-ABCDE-FGHJK-MNPQR0',
      bundle: '{"v":3}',
      commitment,
      expiresAt: 1_740_000_600,
    });

    // And: errore su device.pairing.fetch rigetta la promise senza toast globale
    const failingFetch = relay.recuperaPrekeyPairing!(
      '99999-99999-99999-99999-999999',
    );
    const badFetchFrame = JSON.parse(socket.sent[2]);
    socket.onmessage?.({
      data: JSON.stringify({
        v: 5,
        type: 'error',
        request_id: badFetchFrame.request_id,
        code: 'invalid_request',
      }),
    });
    await expect(failingFetch).rejects.toThrow();
    expect(onError).not.toHaveBeenCalled();
    relay.close();
  });
});
