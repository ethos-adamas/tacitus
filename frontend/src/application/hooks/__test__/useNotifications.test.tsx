import { cleanup, render, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { Provider } from 'react-redux';
import {
  chiaveChatContatto,
  chiaveChatGruppo,
} from '../../../domain/elencoChat';
import { parseGroupId } from '../../../domain/gruppi';
import { parseTacitusId } from '../../../domain/tacitusId';
import { chatArchiviataAlternata } from '../../store/chatArchiviateSlice';
import {
  contattoAssociato,
  messaggioGruppoRicevuto,
  messaggioRicevuto,
} from '../../store/eventi';
import { gruppoCreato } from '../../store/gruppiSlice';
import { toBase64Url } from '../../../infrastructure/encoding/base64Url';
import {
  registraRelay,
  rimuoviRelay,
} from '../../../infrastructure/relay/relayAttivo';
import type { RelayCommands } from '../../../infrastructure/relay/relayConnection';
import { relayConnesso, relayDisconnesso } from '../../store/eventi';
import {
  notificheDisabilitate,
  pushSincronizzazioneCompletata,
} from '../../store/notificheSlice';
import { createTestStore } from '../../store/store';
import {
  useImpostazioniNotifiche,
  useNotifications,
} from '../useNotifications';

const {
  listenForServiceWorkerNotificationClicksMock,
  notificationPermissionMock,
  notificationSoundEnabledMock,
  notificationsEnabledMock,
  requestNotificationPermissionMock,
} = vi.hoisted(() => ({
  listenForServiceWorkerNotificationClicksMock: vi.fn<
    (onNotificationClick: () => void) => () => void
  >(() => () => undefined),
  notificationPermissionMock: vi.fn(),
  notificationSoundEnabledMock: vi.fn(),
  notificationsEnabledMock: vi.fn(),
  requestNotificationPermissionMock: vi.fn(),
}));

vi.mock('../../../infrastructure/notifications/notifications', () => ({
  listenForServiceWorkerNotificationClicks:
    listenForServiceWorkerNotificationClicksMock,
  notificationPermission: notificationPermissionMock,
  notificationsEnabled: notificationsEnabledMock,
  requestNotificationPermission: requestNotificationPermissionMock,
  saveNotificationsEnabled: vi.fn(),
}));

vi.mock('../../../infrastructure/notifications/notificationSound', () => ({
  notificationSoundEnabled: notificationSoundEnabledMock,
  playNotificationSound: vi.fn(),
  saveNotificationSoundEnabled: vi.fn(),
}));

const Probe = () => {
  useNotifications();
  return null;
};

const makeRelayDouble = (iscriviPush = vi.fn()): RelayCommands => ({
  abbandonaGruppo: vi.fn(),
  aggiungiContatto: vi.fn(),
  annullaIntento: vi.fn(),
  annullaInvitoGruppo: vi.fn(),
  annullaRichiestaContatto: vi.fn(),
  bloccaContatto: vi.fn(),
  disiscriviPush: vi.fn(),
  eliminaGruppo: vi.fn(),
  inviaHandshake: vi.fn(),
  inviaInvitoGruppo: vi.fn(),
  inviaMessaggio: vi.fn(),
  inviaMessaggioGruppo: vi.fn(),
  inviaPairwiseGruppo: vi.fn(),
  inviaRichiestaContatto: vi.fn(),
  iscriviPush,
  rimuoviContatto: vi.fn(),
  rimuoviMembroGruppo: vi.fn(),
  rispondiInvitoGruppo: vi.fn(),
  rispondiRichiestaContatto: vi.fn(),
  sbloccaContatto: vi.fn(),
  sincronizzaRiconnessioni: vi.fn(),
  uniscitiAlGruppo: vi.fn(),
});

const makeVapidAndKeys = (fill: number) => {
  const vapidKeyBytes = new Uint8Array(65);
  vapidKeyBytes[0] = 0x04;
  vapidKeyBytes.fill(fill, 1);
  const p256dhBytes = new Uint8Array(65);
  p256dhBytes[0] = 0x04;
  p256dhBytes.fill(fill + 1, 1);
  const authBytes = new Uint8Array(16).fill(fill + 2);
  return {
    vapidKeyBytes,
    vapidPublicKey: toBase64Url(vapidKeyBytes),
    p256dhBytes,
    authBytes,
  };
};

describe('inizializzazione notifiche', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.resetAllMocks();
  });

  it('carica abilitazione notifiche e suono da localStorage su desktop', async () => {
    // Given
    notificationPermissionMock.mockResolvedValue('granted');
    notificationsEnabledMock.mockReturnValue(true);
    notificationSoundEnabledMock.mockReturnValue(true);
    const store = createTestStore();

    // When
    render(
      <Provider store={store}>
        <Probe />
      </Provider>,
    );

    // Then
    await waitFor(() =>
      expect(store.getState().notifiche).toEqual({
        abilitate: true,
        permesso: 'granted',
        suonoAbilitato: true,
        vapidPublicKey: null,
        pushStato: 'inattiva',
        pushErrore: null,
      }),
    );
  });

  it('risincronizza automaticamente la Web Push subscription su relayConnesso e riconnessione attendendo la conferma server', async () => {
    // Given
    const { vapidKeyBytes, vapidPublicKey, p256dhBytes, authBytes } =
      makeVapidAndKeys(0x21);
    const subscription = {
      endpoint: 'https://push.example.test/reconnect',
      options: { applicationServerKey: vapidKeyBytes.buffer },
      getKey: vi.fn((name: 'p256dh' | 'auth') =>
        name === 'p256dh' ? p256dhBytes.buffer : authBytes.buffer,
      ),
      unsubscribe: vi.fn(async () => true),
    };
    const registration = {
      pushManager: {
        getSubscription: vi.fn(async () => subscription),
        subscribe: vi.fn(),
      },
    };
    const originalServiceWorker = Object.getOwnPropertyDescriptor(
      navigator,
      'serviceWorker',
    );
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: {
        register: vi.fn(async () => registration),
        getRegistration: vi.fn(async () => registration),
        ready: Promise.resolve(registration),
      },
    });
    vi.stubGlobal('PushManager', function FakePushManager() {});
    vi.stubGlobal('Notification', { permission: 'granted' });

    const iscriviPush = vi.fn();
    const relay = makeRelayDouble(iscriviPush);
    registraRelay(relay);

    notificationPermissionMock.mockResolvedValue('granted');
    notificationsEnabledMock.mockReturnValue(true);
    notificationSoundEnabledMock.mockReturnValue(false);
    const store = createTestStore();

    render(
      <Provider store={store}>
        <Probe />
      </Provider>,
    );

    await waitFor(() =>
      expect(store.getState().notifiche.abilitate).toBe(true),
    );

    try {
      // When: prima connessione con vapidPublicKey
      store.dispatch(relayConnesso({ vapidPublicKey }));

      // Then: resta in sincronizzazione fino al frame push.subscribed
      await waitFor(() => expect(iscriviPush).toHaveBeenCalledTimes(1));
      expect(iscriviPush).toHaveBeenCalledWith(
        'https://push.example.test/reconnect',
        {
          p256dh: toBase64Url(p256dhBytes),
          auth: toBase64Url(authBytes),
        },
      );
      expect(store.getState().notifiche.pushStato).toBe('sincronizzazione');

      // When: arriva push.subscribed dal relay
      store.dispatch(pushSincronizzazioneCompletata());

      // Then
      expect(store.getState().notifiche.pushStato).toBe('attiva');

      // When: disconnessione e successiva riconnessione
      store.dispatch(relayDisconnesso());
      store.dispatch(relayConnesso({ vapidPublicKey }));

      // Then
      await waitFor(() => expect(iscriviPush).toHaveBeenCalledTimes(2));
      expect(store.getState().notifiche.pushStato).toBe('sincronizzazione');
      store.dispatch(pushSincronizzazioneCompletata());
      expect(store.getState().notifiche.pushStato).toBe('attiva');
    } finally {
      rimuoviRelay(relay);
      if (originalServiceWorker) {
        Object.defineProperty(
          navigator,
          'serviceWorker',
          originalServiceWorker,
        );
      } else {
        Reflect.deleteProperty(navigator, 'serviceWorker');
      }
    }
  });

  it('non invia iscriviPush e annulla la nuova subscription se disabilitato o disconnesso prima della fine di subscribe', async () => {
    // Given
    const { vapidKeyBytes, vapidPublicKey, p256dhBytes, authBytes } =
      makeVapidAndKeys(0x31);
    const unsubscribe = vi.fn(async () => true);
    const newSubscription = {
      endpoint: 'https://push.example.test/cancelled',
      options: { applicationServerKey: vapidKeyBytes.buffer },
      getKey: vi.fn((name: 'p256dh' | 'auth') =>
        name === 'p256dh' ? p256dhBytes.buffer : authBytes.buffer,
      ),
      unsubscribe,
    };
    let resolveSubscribe!: (sub: typeof newSubscription) => void;
    const subscribe = vi.fn(
      () =>
        new Promise<typeof newSubscription>(resolve => {
          resolveSubscribe = resolve;
        }),
    );
    const registration = {
      pushManager: {
        getSubscription: vi.fn(async () => null),
        subscribe,
      },
    };
    const originalServiceWorker = Object.getOwnPropertyDescriptor(
      navigator,
      'serviceWorker',
    );
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: {
        register: vi.fn(async () => registration),
        getRegistration: vi.fn(async () => registration),
        ready: Promise.resolve(registration),
      },
    });
    vi.stubGlobal('PushManager', function FakePushManager() {});
    vi.stubGlobal('Notification', { permission: 'granted' });

    const iscriviPush = vi.fn();
    const relay = makeRelayDouble(iscriviPush);
    registraRelay(relay);

    notificationPermissionMock.mockResolvedValue('granted');
    notificationsEnabledMock.mockReturnValue(true);
    notificationSoundEnabledMock.mockReturnValue(false);
    const store = createTestStore();

    render(
      <Provider store={store}>
        <Probe />
      </Provider>,
    );
    await waitFor(() =>
      expect(store.getState().notifiche.abilitate).toBe(true),
    );

    try {
      // When: avvia la sincronizzazione e disabilita le notifiche prima che subscribe risolva
      store.dispatch(relayConnesso({ vapidPublicKey }));
      await waitFor(() => expect(subscribe).toHaveBeenCalledTimes(1));
      store.dispatch(notificheDisabilitate());
      resolveSubscribe(newSubscription);
      await waitFor(() => expect(unsubscribe).toHaveBeenCalledTimes(1));

      // Then: nessuna chiamata a iscriviPush e stato push resta inattiva
      expect(iscriviPush).not.toHaveBeenCalled();
      expect(store.getState().notifiche.pushStato).toBe('inattiva');
    } finally {
      rimuoviRelay(relay);
      if (originalServiceWorker) {
        Object.defineProperty(
          navigator,
          'serviceWorker',
          originalServiceWorker,
        );
      } else {
        Reflect.deleteProperty(navigator, 'serviceWorker');
      }
    }
  });

  it('legge vapidPublicKey e connessioneRelay aggiornati dopo requestNotificationPermission in cambiaNotifiche', async () => {
    // Given
    const { vapidKeyBytes, vapidPublicKey, p256dhBytes, authBytes } =
      makeVapidAndKeys(0x41);
    const subscription = {
      endpoint: 'https://push.example.test/fresh-state',
      options: { applicationServerKey: vapidKeyBytes.buffer },
      getKey: vi.fn((name: 'p256dh' | 'auth') =>
        name === 'p256dh' ? p256dhBytes.buffer : authBytes.buffer,
      ),
      unsubscribe: vi.fn(async () => true),
    };
    const registration = {
      pushManager: {
        getSubscription: vi.fn(async () => subscription),
        subscribe: vi.fn(),
      },
    };
    const originalServiceWorker = Object.getOwnPropertyDescriptor(
      navigator,
      'serviceWorker',
    );
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: {
        register: vi.fn(async () => registration),
        getRegistration: vi.fn(async () => registration),
        ready: Promise.resolve(registration),
      },
    });
    vi.stubGlobal('PushManager', function FakePushManager() {});
    vi.stubGlobal('Notification', { permission: 'default' });

    const iscriviPush = vi.fn();
    const relay = makeRelayDouble(iscriviPush);
    registraRelay(relay);

    let resolvePermission!: (perm: 'granted') => void;
    requestNotificationPermissionMock.mockReturnValue(
      new Promise<'granted'>(resolve => {
        resolvePermission = resolve;
      }),
    );

    const store = createTestStore();
    const wrapper = ({ children }: { children: ReactNode }) => (
      <Provider store={store}>{children}</Provider>
    );
    const { result } = renderHook(() => useImpostazioniNotifiche(), {
      wrapper,
    });

    try {
      // When: cambiaNotifiche inizia mentre relay è ancora offline/senza vapidPublicKey,
      // poi il relay si connette mentre il prompt del browser è aperto
      const togglePromise = result.current.cambiaNotifiche();
      store.dispatch(relayConnesso({ vapidPublicKey }));
      resolvePermission('granted');
      await togglePromise;

      // Then: usa la vapidPublicKey fresca letta dallo store dopo il prompt
      expect(iscriviPush).toHaveBeenCalledTimes(1);
      expect(store.getState().notifiche.pushStato).toBe('sincronizzazione');
    } finally {
      rimuoviRelay(relay);
      if (originalServiceWorker) {
        Object.defineProperty(
          navigator,
          'serviceWorker',
          originalServiceWorker,
        );
      } else {
        Reflect.deleteProperty(navigator, 'serviceWorker');
      }
    }
  });

  it('seleziona la conversazione o il gruppo con non letti più recente quando arriva il click da Service Worker', async () => {
    // Given
    const aliceId = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');
    const groupId = parseGroupId('5G5DX-6P175-0PJ6E-Q37T0-Q94YJC');
    let swClickHandler: (() => void) | undefined;
    notificationPermissionMock.mockResolvedValue('granted');
    notificationsEnabledMock.mockReturnValue(true);
    notificationSoundEnabledMock.mockReturnValue(false);
    listenForServiceWorkerNotificationClicksMock.mockImplementation(
      (handler: () => void) => {
        swClickHandler = handler;
        return () => undefined;
      },
    );

    const store = createTestStore();
    store.dispatch(
      contattoAssociato({
        tacitusId: aliceId,
        nickname: 'alice',
        online: true,
      }),
    );
    store.dispatch(
      gruppoCreato({
        groupId,
        nome: 'Team',
        creatoreId: aliceId,
        stato: 'attivo',
        epocaCorrente: 1,
        certificatoMembro: {
          creatoreNickname: 'alice',
          creatorePublicKey: 'pk',
          epoca: 1,
          firma: 'sig',
        },
        membri: {},
        invitatiInAttesa: {},
        revoche: {},
        messaggi: [],
        bozza: '',
        nonLetti: 0,
      }),
    );
    store.dispatch(
      messaggioRicevuto({
        tacitusId: aliceId,
        messaggio: {
          id: 'm-1',
          direzione: 'ricevuto',
          testo: 'ciao',
          creatoIl: 100,
        },
      }),
    );
    store.dispatch(
      messaggioGruppoRicevuto({
        groupId,
        messaggio: {
          id: 'gm-1',
          mittenteId: aliceId,
          mittenteNickname: 'alice',
          direzione: 'ricevuto',
          testo: 'ciao gruppo',
          creatoIl: 200,
        },
      }),
    );

    render(
      <Provider store={store}>
        <Probe />
      </Provider>,
    );
    await waitFor(() => expect(swClickHandler).toBeDefined());

    // When: l'utente clicca la notifica Web Push gestita dal Service Worker
    swClickHandler!();

    // Then: apre il gruppo perché il suo messaggio non letto (200) è più recente della chat 1-a-1 (100)
    await waitFor(() =>
      expect(store.getState().gruppi.idGruppoAttivo).toBe(groupId),
    );
    expect(
      store.getState().conversazioni.idConversazioneAttiva,
    ).toBeUndefined();
  });

  it('trovaChatNonLettaPiuRecente preferisce le chat non archiviate e ricorre alle archiviate solo in assenza di altri non letti', async () => {
    // Given: un gruppo archiviato con messaggio più recente (500) e un contatto principale con messaggio (100)
    const aliceId = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');
    const groupId = parseGroupId('5G5DX-6P175-0PJ6E-Q37T0-Q94YJC');
    let swClickHandler: (() => void) | undefined;
    notificationPermissionMock.mockResolvedValue('granted');
    notificationsEnabledMock.mockReturnValue(true);
    notificationSoundEnabledMock.mockReturnValue(false);
    listenForServiceWorkerNotificationClicksMock.mockImplementation(
      (handler: () => void) => {
        swClickHandler = handler;
        return () => undefined;
      },
    );

    const store = createTestStore();
    store.dispatch(
      contattoAssociato({
        tacitusId: aliceId,
        nickname: 'alice',
        online: true,
      }),
    );
    store.dispatch(
      gruppoCreato({
        groupId,
        nome: 'Archiviato',
        creatoreId: aliceId,
        stato: 'attivo',
        epocaCorrente: 1,
        certificatoMembro: {
          creatoreNickname: 'alice',
          creatorePublicKey: 'pk',
          epoca: 1,
          firma: 'sig',
        },
        membri: {},
        invitatiInAttesa: {},
        revoche: {},
        messaggi: [],
        bozza: '',
        nonLetti: 0,
      }),
    );
    store.dispatch(chatArchiviataAlternata(chiaveChatGruppo(groupId)));
    store.dispatch(
      messaggioRicevuto({
        tacitusId: aliceId,
        messaggio: {
          id: 'm-main',
          direzione: 'ricevuto',
          testo: 'principale',
          creatoIl: 100,
        },
      }),
    );
    store.dispatch(
      messaggioGruppoRicevuto({
        groupId,
        messaggio: {
          id: 'gm-arch',
          mittenteId: aliceId,
          mittenteNickname: 'alice',
          direzione: 'ricevuto',
          testo: 'archiviato più recente',
          creatoIl: 500,
        },
      }),
    );

    render(
      <Provider store={store}>
        <Probe />
      </Provider>,
    );
    await waitFor(() => expect(swClickHandler).toBeDefined());

    // When: scatta il click su notifica
    swClickHandler!();

    // Then: apre la chat principale (Alice) anche se il gruppo archiviato ha timestamp più alto
    await waitFor(() =>
      expect(store.getState().conversazioni.idConversazioneAttiva).toBe(
        aliceId,
      ),
    );
    expect(store.getState().gruppi.idGruppoAttivo).toBeUndefined();

    // When: ora anche Alice ha 0 non letti (selezionata sopra) e resta solo il gruppo archiviato non letto
    store.dispatch(chatArchiviataAlternata(chiaveChatContatto(aliceId)));
    swClickHandler!();

    // Then: fallback sul gruppo archiviato non letto
    await waitFor(() =>
      expect(store.getState().gruppi.idGruppoAttivo).toBe(groupId),
    );
  });
});
