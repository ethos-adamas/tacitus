import { configureStore, createListenerMiddleware } from '@reduxjs/toolkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseGroupId, type Gruppo } from '../../../domain/gruppi';
import { parseTacitusId } from '../../../domain/tacitusId';
import {
  memorizzaIdentitaLocale,
  rimuoviIdentitaLocale,
} from '../../../infrastructure/identity/identitaLocaleCorrente';
import type { RelayCommands } from '../../../infrastructure/relay/relayConnection';
import { albumReducer, ricezioneFotoCambiata } from '../../store/albumSlice';
import { connessioneRelayReducer } from '../../store/connessioneRelaySlice';
import {
  dispositiviReducer,
  dispositivoLocaleImpostato,
} from '../../store/dispositiviSlice';
import { notificaGruppoRichiesta, relayConnesso } from '../../store/eventi';
import { feedbackReducer } from '../../store/feedbackSlice';
import { gruppiReducer, gruppoCreato } from '../../store/gruppiSlice';
import {
  identitaLocaleDisponibile,
  identitaLocaleReducer,
} from '../../store/identitaLocaleSlice';
import type { StartListening } from '../../store/listenerMiddleware';
import { relazioniReducer } from '../../store/relazioniSlice';
import {
  createGroupBroadcastTransferController,
  type GroupSessionSender,
} from '../groupBroadcastTransferController';

const ALICE_ID = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');
const BOB_ID = parseTacitusId('3G3DX-6P175-0PJ6E-Q37T0-Q94YJC');
const GROUP_ID = parseGroupId('5G5DX-6P175-0PJ6E-Q37T0-Q94YJC');

type TestFrame =
  | {
      type: 'group.file.start';
      id: string;
      name: string;
      mimeType: string;
      size: number;
    }
  | { type: 'group.file.chunk'; id: string; offset: number; data: string }
  | { type: 'group.file.cancel'; id: string };

const setupController = () => {
  memorizzaIdentitaLocale({
    provider: 'browser',
    nickname: 'alice',
    tacitusId: ALICE_ID,
    deviceId: 'dev_alpha',
    publicKey: new Uint8Array(65),
    privateKey: {} as CryptoKey,
    storageKey: {} as CryptoKey,
  });

  const savedCalls: Array<{
    groupId: string;
    id: string;
    isOwnSibling?: boolean;
  }> = [];
  const notifications: string[] = [];

  const controller = createGroupBroadcastTransferController<
    { id: string },
    { id: string },
    { id: string; chunks: string[] },
    TestFrame
  >({
    maxIncomingTransfers: 4,
    messages: {
      notRegistered: 'err',
      busy: 'err',
      offline: 'err',
      inactiveGroup: 'err',
      notReady: 'err',
      interrupted: 'err',
      timeout: 'err',
      sendFallback: 'err',
      quotaExceeded: 'err',
      genericFallback: 'err',
    },
    prepareOutgoing: input => input,
    preparingProgressText: () => 'prep',
    saveOutgoing: async () => undefined,
    buildStartFrame: p => ({
      type: 'group.file.start',
      id: p.id,
      name: 'a.txt',
      mimeType: 'text/plain',
      size: 1,
    }),
    buildCancelFrame: id => ({ type: 'group.file.cancel', id }),
    iterateOutgoingChunks: () => [],
    buildSentMessage: (p, id, creatoIl) => ({
      id: p.id,
      mittenteId: id.tacitusId,
      mittenteNickname: id.nickname,
      direzione: 'inviato',
      testo: '',
      creatoIl,
    }),
    classifyFrame: f =>
      f.type === 'group.file.start'
        ? 'start'
        : f.type === 'group.file.chunk'
          ? 'chunk'
          : 'cancel',
    createIncomingState: f => ({ id: f.id, chunks: [] }),
    startProgressText: () => 'recv',
    applyIncomingChunk: async (state, frame) => {
      if (frame.type !== 'group.file.chunk') return { aborted: true };
      state.chunks.push(frame.data);
      return { completed: true, progressText: 'done' };
    },
    saveIncoming: async (_identity, groupId, state, isOwnSibling) => {
      savedCalls.push({ groupId, id: state.id, isOwnSibling });
    },
    buildReceivedMessage: (state, fromId, nickname, creatoIl) => ({
      id: state.id,
      mittenteId: fromId,
      mittenteNickname: nickname,
      direzione: 'ricevuto',
      testo: '',
      creatoIl,
      file: { id: state.id, name: 'a.txt', mimeType: 'text/plain', size: 1 },
    }),
    cleanupStorage: async () => undefined,
  });

  const middleware = createListenerMiddleware();
  middleware.startListening({
    actionCreator: notificaGruppoRichiesta,
    effect: ({ payload }) => {
      notifications.push(payload);
    },
  });

  const store = configureStore({
    reducer: {
      album: albumReducer,
      connessioneRelay: connessioneRelayReducer,
      dispositivi: dispositiviReducer,
      feedback: feedbackReducer,
      gruppi: gruppiReducer,
      identitaLocale: identitaLocaleReducer,
      relazioni: relazioniReducer,
    },
    middleware: getDefault => getDefault().prepend(middleware.middleware),
  });

  store.dispatch(
    identitaLocaleDisponibile({ nickname: 'alice', tacitusId: ALICE_ID }),
  );
  store.dispatch(dispositivoLocaleImpostato('dev_alpha'));
  const group: Gruppo = {
    groupId: GROUP_ID,
    nome: 'Team',
    creatoreId: ALICE_ID,
    stato: 'attivo',
    epocaCorrente: 1,
    certificatoMembro: {
      creatoreNickname: 'alice',
      creatorePublicKey: 'pk',
      epoca: 1,
      firma: 'sig',
    },
    membri: {
      [ALICE_ID]: { tacitusId: ALICE_ID, nickname: 'alice', epoca: 1 },
      [BOB_ID]: { tacitusId: BOB_ID, nickname: 'bob', epoca: 1 },
    },
    invitatiInAttesa: {},
    revoche: {},
    messaggi: [],
    bozza: '',
    nonLetti: 0,
  };
  store.dispatch(gruppoCreato(group));

  const sessioni: GroupSessionSender = {
    cifraContenuto: vi.fn(() => 'cipher'),
    pronto: vi.fn(() => true),
  };
  const relay = {
    inviaMessaggioGruppo: vi.fn(() => 'req-1'),
  } as unknown as RelayCommands;

  controller.registerListeners(
    middleware.startListening as StartListening,
    store,
    sessioni,
    () => relay,
  );

  return { controller, store, relay, sessioni, savedCalls, notifications };
};

afterEach(() => {
  rimuoviIdentitaLocale();
  vi.restoreAllMocks();
});

describe('groupBroadcastTransferController — own-sibling media frames', () => {
  it('accetta frame foto/file di gruppo da dispositivo gemello (fromId === ownId && fromDeviceId !== localDeviceId) salvando con direzione inviato e senza notifica', async () => {
    // Given
    const { controller, store, savedCalls, notifications } = setupController();
    // Anche con ricezione foto di terzi disabilitata, il proprio dispositivo gemello deve sincronizzare
    store.dispatch(ricezioneFotoCambiata(false));
    const siblingAssetId = crypto.randomUUID();

    // When: dispositivo gemello dev_beta invia start + chunk
    await controller.receive(
      GROUP_ID,
      ALICE_ID,
      'alice',
      {
        type: 'group.file.start',
        id: siblingAssetId,
        name: 'a.txt',
        mimeType: 'text/plain',
        size: 1,
      },
      false,
      'dev_beta',
    );
    await controller.receive(
      GROUP_ID,
      ALICE_ID,
      'alice',
      { type: 'group.file.chunk', id: siblingAssetId, offset: 0, data: 'AA' },
      false,
      'dev_beta',
    );

    // Then: salvato in ASSET_STORE con isOwnSibling = true, messaggio registrato come 'inviato', nonLetti = 0, zero notifiche
    expect(savedCalls).toEqual([
      { groupId: GROUP_ID, id: siblingAssetId, isOwnSibling: true },
    ]);
    const groupState = store.getState().gruppi.perGruppo[GROUP_ID];
    expect(groupState.messaggi).toHaveLength(1);
    expect(groupState.messaggi[0].direzione).toBe('inviato');
    expect(groupState.nonLetti).toBe(0);
    expect(notifications).toEqual([]);
  });

  it('rifiuta echo dal proprio stesso dispositivo (fromDeviceId === localDeviceId) o senza fromDeviceId', async () => {
    // Given
    const { controller, store, savedCalls } = setupController();

    // When: echo da dev_alpha oppure senza fromDeviceId
    for (const devId of ['dev_alpha', undefined, 'legacy']) {
      const id = crypto.randomUUID();
      await controller.receive(
        GROUP_ID,
        ALICE_ID,
        'alice',
        {
          type: 'group.file.start',
          id,
          name: 'a.txt',
          mimeType: 'text/plain',
          size: 1,
        },
        false,
        devId,
      );
      await controller.receive(
        GROUP_ID,
        ALICE_ID,
        'alice',
        { type: 'group.file.chunk', id, offset: 0, data: 'AA' },
        false,
        devId,
      );
    }

    // Then: tutti scartati
    expect(savedCalls).toEqual([]);
    expect(store.getState().gruppi.perGruppo[GROUP_ID].messaggi).toHaveLength(
      0,
    );
  });

  it('trasmette il frame di annullamento al gruppo quando cancel(groupId) interrompe un invio attivo dopo il primo frame', async () => {
    // Given: un invio di gruppo attivo che ha già trasmesso il frame start in attesa di conferma dal relay
    const { controller, store, relay, sessioni } = setupController();
    store.dispatch(relayConnesso());
    const sentFrames: TestFrame[] = [];
    vi.mocked(sessioni.cifraContenuto).mockImplementation((_gid, content) => {
      sentFrames.push(JSON.parse(content) as TestFrame);
      return content;
    });

    const transferId = crypto.randomUUID();
    const sendPromise = controller.send(GROUP_ID, { id: transferId });
    await vi.waitFor(() =>
      expect(sentFrames.some(f => f.type === 'group.file.start')).toBe(true),
    );

    // When: cancel(GROUP_ID) interrompe il trasferimento in uscita
    controller.cancel(GROUP_ID);
    const completed = await sendPromise;

    // Then: invia effettivamente group.file.cancel al gruppo (invece di saltarlo silenziosamente)
    expect(completed).toBe(false);
    expect(sentFrames).toContainEqual({
      type: 'group.file.cancel',
      id: transferId,
    });
    expect(relay.inviaMessaggioGruppo).toHaveBeenCalledTimes(2);
  });
});
