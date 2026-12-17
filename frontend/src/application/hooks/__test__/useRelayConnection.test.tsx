import { cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Provider } from 'react-redux';
import { parseGroupId } from '../../../domain/gruppi';
import { parseTacitusId } from '../../../domain/tacitusId';
import { toBase64Url } from '../../../infrastructure/encoding/base64Url';
import {
  leggiIdentitaLocale,
  memorizzaIdentitaLocale,
  rimuoviIdentitaLocale,
} from '../../../infrastructure/identity/identitaLocaleCorrente';
import {
  azzeraMediaToken,
  leggiMediaToken,
} from '../../../infrastructure/media/mediaSessionToken';
import { leggiRelay } from '../../../infrastructure/relay/relayAttivo';
import { sessioniGruppoAttive } from '../../../infrastructure/secure-session/sessioniGruppoAttive';
import { chiamataAvviata } from '../../store/chiamateSlice';
import { contattoAssociato, contattoBloccato } from '../../store/eventi';
import { gruppoCreato } from '../../store/gruppiSlice';
import { identitaLocaleDisponibile } from '../../store/identitaLocaleSlice';
import {
  notificheConfigurate,
  pushSincronizzazioneAvviata,
} from '../../store/notificheSlice';
import { createTestStore } from '../../store/store';
import { getRegisteredCallManager } from '../useChiamate';
import { useRelayConnection } from '../useRelayConnection';

const { updateStoredIdentityNicknameMock } = vi.hoisted(() => ({
  updateStoredIdentityNicknameMock: vi.fn(async () => undefined),
}));

vi.mock('../../../infrastructure/identity/identityProvider', () => ({
  authenticationSignature: vi.fn(async () => new Uint8Array([3])),
  updateStoredIdentityNickname: updateStoredIdentityNicknameMock,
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
    azzeraMediaToken();
    rimuoviIdentitaLocale();
    vi.unstubAllGlobals();
    FakeWebSocket.instances = [];
    updateStoredIdentityNicknameMock.mockClear();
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
      provider: 'browser',
      nickname: 'alice',
      publicKey: new Uint8Array(32).fill(1),
      privateKey: {} as CryptoKey,
      storageKey: {} as CryptoKey,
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
        v: 5,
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
        v: 5,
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
        v: 5,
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
      'Servizio temporaneamente non disponibile.',
    );
    expect(store.getState().feedback.errore).toBeUndefined();
  });

  it('sincronizza nickname su auth.ready, identity.nickname.updated, contact.nickname.updated e group.member.nickname.updated', async () => {
    // Given
    vi.stubGlobal('WebSocket', FakeWebSocket);
    vi.stubGlobal('location', { host: 'localhost:5173', protocol: 'http:' });
    const bobId = parseTacitusId('3G3DX-6P175-0PJ6E-Q37T0-Q94YJC');
    const carolId = parseTacitusId('4H4EY-7Q286-1QK7F-R48V1-R05ZKD');
    const groupId = parseGroupId('5G5DX-6P175-0PJ6E-Q37T0-Q94YJC');

    memorizzaIdentitaLocale({
      provider: 'browser',
      nickname: 'alice',
      identityNickname: 'alice',
      publicKey: new Uint8Array(32).fill(1),
      privateKey: {} as CryptoKey,
      storageKey: {} as CryptoKey,
      tacitusId: aliceId,
    });
    const store = createTestStore();
    store.dispatch(
      identitaLocaleDisponibile({ nickname: 'alice', tacitusId: aliceId }),
    );
    store.dispatch(
      contattoAssociato({ tacitusId: bobId, nickname: 'bob', online: true }),
    );
    store.dispatch(
      gruppoCreato({
        groupId,
        nome: 'Squadra',
        creatoreId: aliceId,
        stato: 'attivo',
        epocaCorrente: 1,
        certificatoMembro: {
          creatoreNickname: 'alice',
          creatoreIdentityNickname: 'alice',
          creatorePublicKey: 'pk',
          epoca: 1,
          firma: 'sig',
        },
        membri: {
          [aliceId]: { tacitusId: aliceId, nickname: 'alice', epoca: 1 },
          [bobId]: { tacitusId: bobId, nickname: 'bob', epoca: 1 },
        },
        invitatiInAttesa: {},
        revoche: {},
        messaggi: [],
        bozza: '',
        nonLetti: 0,
      }),
    );

    render(
      <Provider store={store}>
        <RelayProbe />
      </Provider>,
    );
    const socket = FakeWebSocket.instances[0];

    // When: auth.ready restituisce un nickname più recente dal server
    socket.onmessage?.({
      data: JSON.stringify({
        v: 5,
        type: 'auth.ready',
        nickname: 'alice_server',
        identity_nickname: 'alice',
        tacitus_id: aliceId,
      }),
    });
    await flushEvents();

    // Then: Redux, gruppi, identità in memoria e IndexedDB aggiornati
    expect(store.getState().identitaLocale).toMatchObject({
      stato: 'pronta',
      identita: { nickname: 'alice_server' },
    });
    expect(leggiIdentitaLocale().nickname).toBe('alice_server');
    expect(leggiIdentitaLocale().identityNickname).toBe('alice');
    expect(updateStoredIdentityNicknameMock).toHaveBeenCalledWith(
      'alice_server',
    );
    expect(
      store.getState().gruppi.perGruppo[groupId].membri[aliceId].nickname,
    ).toBe('alice_server');

    // When: arriva richiesta di contatto in entrata e poi identity.nickname.updated / contact.nickname.updated / group.member.nickname.updated
    socket.onmessage?.({
      data: JSON.stringify({
        v: 5,
        type: 'contact.request.received',
        tacitus_id: carolId,
        nickname: 'carol',
        created_at: 100,
      }),
    });
    socket.onmessage?.({
      data: JSON.stringify({
        v: 5,
        type: 'identity.nickname.updated',
        nickname: 'alice_gemello',
        updated_at: 9_000,
      }),
    });
    socket.onmessage?.({
      data: JSON.stringify({
        v: 5,
        type: 'contact.nickname.updated',
        tacitus_id: bobId,
        nickname: 'bobby',
        updated_at: 9_100,
      }),
    });
    socket.onmessage?.({
      data: JSON.stringify({
        v: 5,
        type: 'contact.nickname.updated',
        tacitus_id: carolId,
        nickname: 'carol_new',
        updated_at: 9_150,
      }),
    });
    socket.onmessage?.({
      data: JSON.stringify({
        v: 5,
        type: 'group.member.nickname.updated',
        group_id: groupId,
        tacitus_id: bobId,
        nickname: 'bobby',
        updated_at: 9_200,
      }),
    });
    await flushEvents();

    // Then
    expect(store.getState().identitaLocale).toMatchObject({
      stato: 'pronta',
      identita: { nickname: 'alice_gemello' },
      nicknameUpdatedAt: 9_000,
    });
    expect(leggiIdentitaLocale().nickname).toBe('alice_gemello');
    expect(updateStoredIdentityNicknameMock).toHaveBeenCalledWith(
      'alice_gemello',
    );
    expect(store.getState().relazioni.contatti[bobId].nickname).toBe('bobby');
    expect(store.getState().relazioni.richiesteRicevute[carolId].nickname).toBe(
      'carol_new',
    );
    expect(
      store.getState().gruppi.perGruppo[groupId].membri[aliceId].nickname,
    ).toBe('alice_gemello');
    expect(
      store.getState().gruppi.perGruppo[groupId].membri[bobId].nickname,
    ).toBe('bobby');
  });

  it('propaga blocked_ids e nickname_updated_at da auth.ready, gestisce contact.unblocked e aggiorna creatoreNickname', async () => {
    // Given
    vi.stubGlobal('WebSocket', FakeWebSocket);
    vi.stubGlobal('location', { host: 'localhost:5173', protocol: 'http:' });
    const bobId = parseTacitusId('3G3DX-6P175-0PJ6E-Q37T0-Q94YJC');
    const carolId = parseTacitusId('4H4EY-7Q286-1QK7F-R48V1-R05ZKD');
    const groupId = parseGroupId('5G5DX-6P175-0PJ6E-Q37T0-Q94YJC');

    memorizzaIdentitaLocale({
      provider: 'browser',
      nickname: 'alice',
      identityNickname: 'alice_originale',
      publicKey: new Uint8Array(32).fill(1),
      privateKey: {} as CryptoKey,
      storageKey: {} as CryptoKey,
      tacitusId: aliceId,
    });
    const store = createTestStore();
    store.dispatch(
      identitaLocaleDisponibile({ nickname: 'alice', tacitusId: aliceId }),
    );
    store.dispatch(contattoBloccato(carolId));
    store.dispatch(
      gruppoCreato({
        groupId,
        nome: 'Squadra',
        creatoreId: aliceId,
        stato: 'attivo',
        epocaCorrente: 1,
        certificatoMembro: {
          creatoreNickname: 'alice',
          creatoreIdentityNickname: 'alice_originale',
          creatorePublicKey: 'pk',
          epoca: 1,
          firma: 'sig',
        },
        membri: {
          [aliceId]: { tacitusId: aliceId, nickname: 'alice', epoca: 1 },
          [bobId]: { tacitusId: bobId, nickname: 'bob', epoca: 1 },
        },
        invitatiInAttesa: {},
        revoche: {},
        messaggi: [],
        bozza: '',
        nonLetti: 0,
      }),
    );

    render(
      <Provider store={store}>
        <RelayProbe />
      </Provider>,
    );
    const socket = FakeWebSocket.instances[0];

    // When: auth.ready porta blocked_ids e nickname_updated_at dal servizio
    socket.onmessage?.({
      data: JSON.stringify({
        v: 5,
        type: 'auth.ready',
        nickname: 'alice_sync',
        identity_nickname: 'alice_originale',
        nickname_updated_at: 77_000,
        tacitus_id: aliceId,
        blocked_ids: [bobId],
      }),
    });
    await flushEvents();

    // Then: carol viene rimosso da blocchi, bob viene aggiunto, nicknameUpdatedAt e creatoreNickname si aggiornano preservando creatoreIdentityNickname
    expect(Object.keys(store.getState().relazioni.blocchi)).toEqual([bobId]);
    expect(store.getState().identitaLocale).toMatchObject({
      stato: 'pronta',
      identita: { nickname: 'alice_sync' },
      nicknameUpdatedAt: 77_000,
    });
    const gruppo = store.getState().gruppi.perGruppo[groupId];
    expect(gruppo.certificatoMembro.creatoreNickname).toBe('alice_sync');
    expect(gruppo.certificatoMembro.creatoreIdentityNickname).toBe(
      'alice_originale',
    );

    // When: arriva broadcast contact.unblocked da un altro dispositivo per bob
    socket.onmessage?.({
      data: JSON.stringify({
        v: 5,
        type: 'contact.unblocked',
        tacitus_id: bobId,
      }),
    });
    await flushEvents();

    // Then: bob viene rimosso dai contatti bloccati
    expect(store.getState().relazioni.blocchi[bobId]).toBeUndefined();
  });

  it('imposta mediaToken e iceServers su auth.ready, registra CallManager, instrada i frame V4 di chiamata e ripulisce su disconnessione e unmount', async () => {
    // Given: identità pronta e store connesso a Relay V4
    vi.stubGlobal('WebSocket', FakeWebSocket);
    vi.stubGlobal('location', { host: 'localhost:5173', protocol: 'http:' });
    const bobId = parseTacitusId('3G3DX-6P175-0PJ6E-Q37T0-Q94YJC');
    const groupId = parseGroupId('5G5DX-6P175-0PJ6E-Q37T0-Q94YJC');

    memorizzaIdentitaLocale({
      provider: 'browser',
      nickname: 'alice',
      publicKey: new Uint8Array(32).fill(1),
      privateKey: {} as CryptoKey,
      storageKey: {} as CryptoKey,
      tacitusId: aliceId,
    });
    const store = createTestStore();
    store.dispatch(
      identitaLocaleDisponibile({ nickname: 'alice', tacitusId: aliceId }),
    );

    const { unmount } = render(
      <Provider store={store}>
        <RelayProbe />
      </Provider>,
    );
    const socket = FakeWebSocket.instances[0];
    expect(getRegisteredCallManager()).toBeDefined();

    // When: arriva auth.ready con media_token e ice_servers
    socket.onmessage?.({
      data: JSON.stringify({
        v: 5,
        type: 'auth.ready',
        nickname: 'alice',
        tacitus_id: aliceId,
        media_token: 'tok-v4-session',
        ice_servers: [
          {
            urls: ['stun:stun.tacitus.test:3478'],
            username: 'u1',
            credential: 'p1',
          },
        ],
      }),
    });
    await flushEvents();

    // Then: mediaSessionToken e slice chiamate vengono aggiornati
    expect(leggiMediaToken()).toBe('tok-v4-session');
    expect(store.getState().chiamate.iceServers).toEqual([
      {
        urls: ['stun:stun.tacitus.test:3478'],
        username: 'u1',
        credential: 'p1',
      },
    ]);

    // When: arrivano i frame di chiamata 1:1 e di gruppo V4
    socket.onmessage?.({
      data: JSON.stringify({
        v: 5,
        type: 'call.invited',
        from_id: bobId,
        from_device_id: 'dev-bob',
        call_id: 'call-in-42',
        video: true,
        body: 'enc-offer',
      }),
    });
    socket.onmessage?.({
      data: JSON.stringify({
        v: 5,
        type: 'group.call.state',
        group_id: groupId,
        participants: [
          { tacitus_id: bobId, device_id: 'dev-bob', video: false },
        ],
      }),
    });
    socket.onmessage?.({
      data: JSON.stringify({
        v: 5,
        type: 'group.call.participant_joined',
        group_id: groupId,
        tacitus_id: aliceId,
        video: true,
      }),
    });
    await flushEvents();

    // Then: CallManager popola chiamataInArrivo e chiamateGruppoAttive nello store
    expect(store.getState().chiamate.chiamataInArrivo).toMatchObject({
      callId: 'call-in-42',
      fromId: bobId,
      fromDeviceId: 'dev-bob',
      video: true,
    });
    expect(store.getState().chiamate.chiamateGruppoAttive[groupId]).toEqual([
      { tacitusId: bobId, deviceId: 'dev-bob', video: false },
      { tacitusId: aliceId, video: true },
    ]);

    // When: arriva call.ended e group.call.participant_left
    socket.onmessage?.({
      data: JSON.stringify({
        v: 5,
        type: 'call.ended',
        from_id: bobId,
        call_id: 'call-in-42',
        reason: 'hangup',
      }),
    });
    socket.onmessage?.({
      data: JSON.stringify({
        v: 5,
        type: 'group.call.participant_left',
        group_id: groupId,
        tacitus_id: bobId,
        device_id: 'dev-bob',
      }),
    });
    await flushEvents();

    // Then: chiamataInArrivo viene azzerata e il partecipante esce dalla stanza
    expect(store.getState().chiamate.chiamataInArrivo).toBeUndefined();
    expect(store.getState().chiamate.chiamateGruppoAttive[groupId]).toEqual([
      { tacitusId: aliceId, video: true },
    ]);

    // When: un call.invite inviato riceve errore server contact_unavailable
    store.dispatch(
      chiamataAvviata({
        callId: 'call-out-1',
        scopeKind: 'contatto',
        scopeId: bobId,
        stato: 'in-uscita',
        videoLocale: false,
        audioMuto: false,
        parlandoLocale: false,
        modalitaE2ee: 'sframe-dtls',
        epocaChiave: 0,
        iniziataIl: 1_000,
        partecipanti: {},
        vistaEspansaMobile: false,
      }),
    );
    leggiRelay().inviaInvitoChiamata?.({
      toId: bobId,
      callId: 'call-out-1',
      video: false,
      body: 'enc-offer',
    });
    const inviteReqId = JSON.parse(socket.sent.at(-1) ?? '{}').request_id;
    socket.onmessage?.({
      data: JSON.stringify({
        v: 5,
        type: 'error',
        request_id: inviteReqId,
        code: 'contact_unavailable',
      }),
    });
    await flushEvents();

    // Then: la chiamata fallita viene chiusa e l'errore viene registrato
    expect(store.getState().chiamate.chiamataAttiva).toBeUndefined();
    expect(store.getState().chiamate.erroreChiamata).toBe(
      'Il contatto non è disponibile.',
    );

    // When: la socket si disconnette
    socket.onclose?.();
    await flushEvents();

    // Then: mediaToken e presenze chiamate di gruppo vengono azzerati
    expect(leggiMediaToken()).toBeUndefined();
    expect(store.getState().chiamate.chiamateGruppoAttive).toEqual({});

    // When: il componente si smonta
    unmount();

    // Then: CallManager viene deregistrato
    expect(getRegisteredCallManager()).toBeUndefined();
  });

  it('collega onRequestPairwiseRepair, risveglia notificaSessioneCrittograficaPronta su pairwise/stato gruppo e auto-rientra in chiamata di gruppo dopo riconnessione WebSocket (RC-3, RC-9)', async () => {
    // Given: identità pronta, gruppo attivo e chiamata di gruppo in corso
    vi.stubGlobal('WebSocket', FakeWebSocket);
    vi.stubGlobal('location', { host: 'localhost:5173', protocol: 'http:' });
    const bobId = parseTacitusId('3G3DX-6P175-0PJ6E-Q37T0-Q94YJC');
    const groupId = parseGroupId('5G5DX-6P175-0PJ6E-Q37T0-Q94YJC');

    memorizzaIdentitaLocale({
      provider: 'browser',
      nickname: 'alice',
      publicKey: new Uint8Array(32).fill(1),
      privateKey: {} as CryptoKey,
      storageKey: {} as CryptoKey,
      tacitusId: aliceId,
      deviceId: 'dev-alice',
    });
    const store = createTestStore();
    store.dispatch(
      identitaLocaleDisponibile({ nickname: 'alice', tacitusId: aliceId }),
    );

    const riparaSpy = vi
      .spyOn(sessioniGruppoAttive, 'riparaPairwise')
      .mockReturnValue(true);
    let decryptReady = false;
    const decifraSpy = vi
      .spyOn(sessioniGruppoAttive, 'decifraSegnalePairwise')
      .mockImplementation(() => {
        if (!decryptReady) {
          throw new Error(
            'Canale cifrato del gruppo non pronto per questo partecipante.',
          );
        }
        return JSON.stringify({
          kind: 'media_state',
          video: true,
          screenShare: false,
          audioMuto: false,
        });
      });

    render(
      <Provider store={store}>
        <RelayProbe />
      </Provider>,
    );
    const socket = FakeWebSocket.instances[0];
    socket.onmessage?.({
      data: JSON.stringify({
        v: 5,
        type: 'auth.ready',
        nickname: 'alice',
        tacitus_id: aliceId,
      }),
    });
    await flushEvents();

    store.dispatch(
      chiamataAvviata({
        callId: 'call-group-reconnect',
        scopeKind: 'gruppo',
        scopeId: groupId,
        stato: 'attiva',
        videoLocale: true,
        condivisioneSchermoLocale: false,
        audioMuto: false,
        parlandoLocale: false,
        modalitaE2ee: 'sframe-dtls',
        epocaChiave: 0,
        iniziataIl: 1_000,
        connessaIl: 1_000,
        partecipanti: {},
        vistaEspansaMobile: false,
      }),
    );

    // When: arriva un group.call.signal mentre il pairwise di Bob non è ancora pronto
    socket.onmessage?.({
      data: JSON.stringify({
        v: 5,
        type: 'group.call.signal',
        group_id: groupId,
        from_id: bobId,
        from_device_id: 'dev-bob',
        signal_kind: 'media_state',
        body: 'ct-early-signal',
      }),
    });
    await flushEvents();

    // Then: onRequestPairwiseRepair invoca sessioniGruppoAttive.riparaPairwise(..., force=true)
    expect(riparaSpy).toHaveBeenCalledWith(
      expect.objectContaining({ tacitusId: aliceId }),
      groupId,
      bobId,
      'dev-bob',
      true,
    );

    // When: la sessione pairwise diventa pronta e arriva un frame group.pairwise -> notificaSessioneCrittograficaPronta drena il buffer
    decryptReady = true;
    const manager = getRegisteredCallManager()!;
    const notifySpy = vi.spyOn(manager, 'notificaSessioneCrittograficaPronta');
    socket.onmessage?.({
      data: JSON.stringify({
        v: 5,
        type: 'group.pairwise.received',
        group_id: groupId,
        from_id: bobId,
        from_device_id: 'dev-bob',
        kind: 'handshake',
        body: 'confirm-body',
      }),
    });
    await flushEvents();
    expect(notifySpy).toHaveBeenCalled();
    expect(decifraSpy.mock.calls.length).toBeGreaterThanOrEqual(2);

    // When: la WebSocket si disconnette durante la chiamata di gruppo e poi si riconnette aprendo una nuova socket e ricevendo group.state
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      socket.onclose?.();
      await vi.advanceTimersByTimeAsync(2_500);
    } finally {
      vi.useRealTimers();
    }
    await flushEvents();

    const reconnectedSocket = FakeWebSocket.instances.at(-1)!;
    expect(reconnectedSocket).not.toBe(socket);
    reconnectedSocket.sent.length = 0;
    reconnectedSocket.onmessage?.({
      data: JSON.stringify({
        v: 5,
        type: 'auth.ready',
        nickname: 'alice',
        tacitus_id: aliceId,
      }),
    });
    reconnectedSocket.onmessage?.({
      data: JSON.stringify({
        v: 5,
        type: 'group.state',
        request_id: 'req-gstate-1',
        group_id: groupId,
        group_name: 'Squadra',
        creator_id: aliceId,
        members: [],
        revocations: [],
      }),
    });
    await flushEvents();

    // Then: gestisciRiconnessioneGruppo re-invia group.call.join mantenendo video: true sulla nuova socket
    const sentFrames = reconnectedSocket.sent.map(raw => JSON.parse(raw));
    expect(
      sentFrames.some(
        f =>
          f.type === 'group.call.join' &&
          f.group_id === groupId &&
          f.video === true,
      ),
    ).toBe(true);

    riparaSpy.mockRestore();
    decifraSpy.mockRestore();
  });

  it('imposta associatoIl numerico quando arriva il frame contact.matched (contatto-associato)', async () => {
    // Given
    vi.stubGlobal('WebSocket', FakeWebSocket);
    vi.stubGlobal('location', { host: 'localhost:5173', protocol: 'http:' });
    const bobId = parseTacitusId('3G3DX-6P175-0PJ6E-Q37T0-Q94YJC');

    memorizzaIdentitaLocale({
      provider: 'browser',
      nickname: 'alice',
      publicKey: new Uint8Array(32).fill(1),
      privateKey: {} as CryptoKey,
      storageKey: {} as CryptoKey,
      tacitusId: aliceId,
    });
    const store = createTestStore();
    store.dispatch(
      identitaLocaleDisponibile({ nickname: 'alice', tacitusId: aliceId }),
    );
    const dispatchSpy = vi.spyOn(store, 'dispatch');

    render(
      <Provider store={store}>
        <RelayProbe />
      </Provider>,
    );
    const socket = FakeWebSocket.instances[0];

    // When: il relay notifica contact.matched per Bob
    const before = Date.now();
    socket.onmessage?.({
      data: JSON.stringify({
        v: 5,
        type: 'contact.matched',
        tacitus_id: bobId,
        nickname: 'bob',
        online: true,
        devices: ['dev-bob-1'],
      }),
    });
    await flushEvents();
    const after = Date.now();

    // Then: contattoAssociato viene emesso con associatoIl valido e salvato nello store
    const linkedCall = dispatchSpy.mock.calls.find(
      ([action]) =>
        typeof action === 'object' &&
        action !== null &&
        'type' in action &&
        action.type === contattoAssociato.type,
    );
    expect(linkedCall).toBeDefined();
    const payload = (linkedCall![0] as ReturnType<typeof contattoAssociato>)
      .payload;
    expect(payload.tacitusId).toBe(bobId);
    expect(payload.associatoIl).toBeGreaterThanOrEqual(before);
    expect(payload.associatoIl).toBeLessThanOrEqual(after);
    expect(store.getState().relazioni.contatti[bobId]?.aggiuntoIl).toBe(
      payload.associatoIl,
    );
    dispatchSpy.mockRestore();
  });

  it('invoca callCoordinator.gestisciContattoOffline quando presence.changed segnala online: false e termina la chiamata 1:1 attiva', async () => {
    // Given: Alice connessa al relay con una chiamata 1:1 attiva verso Bob
    vi.stubGlobal('WebSocket', FakeWebSocket);
    vi.stubGlobal('location', { host: 'localhost:5173', protocol: 'http:' });
    const bobId = parseTacitusId('3G3DX-6P175-0PJ6E-Q37T0-Q94YJC');

    memorizzaIdentitaLocale({
      provider: 'browser',
      nickname: 'alice',
      publicKey: new Uint8Array(32).fill(1),
      privateKey: {} as CryptoKey,
      storageKey: {} as CryptoKey,
      tacitusId: aliceId,
    });
    const store = createTestStore();
    store.dispatch(
      identitaLocaleDisponibile({ nickname: 'alice', tacitusId: aliceId }),
    );
    store.dispatch(
      contattoAssociato({ tacitusId: bobId, nickname: 'bob', online: true }),
    );

    render(
      <Provider store={store}>
        <RelayProbe />
      </Provider>,
    );
    const socket = FakeWebSocket.instances[0];
    socket.onmessage?.({
      data: JSON.stringify({
        v: 5,
        type: 'auth.ready',
        nickname: 'alice',
        tacitus_id: aliceId,
      }),
    });
    await flushEvents();

    store.dispatch(
      chiamataAvviata({
        callId: 'call-offline-1to1',
        scopeKind: 'contatto',
        scopeId: bobId,
        stato: 'attiva',
        videoLocale: false,
        condivisioneSchermoLocale: false,
        audioMuto: false,
        parlandoLocale: false,
        modalitaE2ee: 'sframe-dtls',
        epocaChiave: 0,
        iniziataIl: 1_000,
        connessaIl: 1_000,
        partecipanti: {},
        vistaEspansaMobile: false,
      }),
    );

    const manager = getRegisteredCallManager()!;
    const offlineSpy = vi.spyOn(manager, 'gestisciContattoOffline');

    // When: il relay notifica presence.changed con online: true -> non chiude la chiamata
    socket.onmessage?.({
      data: JSON.stringify({
        v: 5,
        type: 'presence.changed',
        tacitus_id: bobId,
        online: true,
        devices: ['dev-bob-1'],
      }),
    });
    await flushEvents();
    expect(offlineSpy).not.toHaveBeenCalled();
    expect(store.getState().chiamate.chiamataAttiva?.callId).toBe(
      'call-offline-1to1',
    );

    // When: il relay notifica presence.changed con online: false per Bob
    socket.onmessage?.({
      data: JSON.stringify({
        v: 5,
        type: 'presence.changed',
        tacitus_id: bobId,
        online: false,
        devices: [],
      }),
    });
    await flushEvents();

    // Then: gestisciContattoOffline(bobId) viene invocato e la chiamata 1:1 viene terminata
    expect(offlineSpy).toHaveBeenCalledWith(bobId);
    expect(store.getState().chiamate.chiamataAttiva).toBeUndefined();
    expect(store.getState().chiamate.erroreChiamata).toBe(
      'Chiamata terminata: contatto disconnesso.',
    );

    offlineSpy.mockRestore();
  });
});
