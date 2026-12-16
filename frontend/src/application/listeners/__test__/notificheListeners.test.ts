import { configureStore, createListenerMiddleware } from '@reduxjs/toolkit';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  chiaveChatContatto,
  chiaveChatGruppo,
} from '../../../domain/elencoChat';
import { parseGroupId } from '../../../domain/gruppi';
import { parseTacitusId } from '../../../domain/tacitusId';
import {
  chatArchiviataAlternata,
  chatArchiviateReducer,
} from '../../store/chatArchiviateSlice';
import {
  notificaGruppoRichiesta,
  notificaMenzioneGruppoRichiesta,
  notificaMessaggioRichiesta,
} from '../../store/eventi';
import { feedbackReducer } from '../../store/feedbackSlice';
import { gruppiReducer } from '../../store/gruppiSlice';
import type { StartListening } from '../../store/listenerMiddleware';
import {
  notificheConfigurate,
  notificheReducer,
} from '../../store/notificheSlice';
import { registerNotificheListeners } from '../notificheListeners';

const {
  playNotificationSoundMock,
  showGroupNotificationMock,
  showMessageNotificationMock,
} = vi.hoisted(() => ({
  playNotificationSoundMock: vi.fn(),
  showGroupNotificationMock: vi.fn(),
  showMessageNotificationMock: vi.fn(),
}));

vi.mock('../../../infrastructure/notifications/notificationSound', () => ({
  playNotificationSound: playNotificationSoundMock,
}));

vi.mock('../../../infrastructure/notifications/notifications', async () => {
  const actual = await vi.importActual<
    typeof import('../../../infrastructure/notifications/notifications')
  >('../../../infrastructure/notifications/notifications');
  return {
    ...actual,
    showGroupNotification: showGroupNotificationMock,
    showMessageNotification: showMessageNotificationMock,
  };
});

const ALICE_ID = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');
const GROUP_ID = parseGroupId('5G5DX-6P175-0PJ6E-Q37T0-Q94YJC');

const setupStore = () => {
  const middleware = createListenerMiddleware();
  registerNotificheListeners(middleware.startListening as StartListening);
  return configureStore({
    reducer: {
      chatArchiviate: chatArchiviateReducer,
      feedback: feedbackReducer,
      gruppi: gruppiReducer,
      notifiche: notificheReducer,
    },
    middleware: getDefaultMiddleware =>
      getDefaultMiddleware().prepend(middleware.middleware),
  });
};

describe('listener delle notifiche', () => {
  beforeEach(() => {
    playNotificationSoundMock.mockReset();
    showGroupNotificationMock.mockReset();
    showGroupNotificationMock.mockResolvedValue(undefined);
    showMessageNotificationMock.mockReset();
    showMessageNotificationMock.mockResolvedValue(undefined);
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: 'hidden',
    });
    vi.spyOn(document, 'hasFocus').mockReturnValue(false);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('riproduce il suono solo quando scatta la notifica desktop e suonoAbilitato è attivo', async () => {
    // Given
    const store = setupStore();
    store.dispatch(
      notificheConfigurate({
        abilitate: true,
        permesso: 'granted',
        suonoAbilitato: true,
      }),
    );

    // When
    store.dispatch(notificaMessaggioRichiesta(ALICE_ID));
    await Promise.resolve();

    // Then
    expect(showMessageNotificationMock).toHaveBeenCalledTimes(1);
    expect(playNotificationSoundMock).toHaveBeenCalledTimes(1);
  });

  it('non riproduce il suono quando suonoAbilitato è false', async () => {
    // Given
    const store = setupStore();
    store.dispatch(
      notificheConfigurate({
        abilitate: true,
        permesso: 'granted',
        suonoAbilitato: false,
      }),
    );

    // When
    store.dispatch(notificaMessaggioRichiesta(ALICE_ID));
    await Promise.resolve();

    // Then
    expect(showMessageNotificationMock).toHaveBeenCalledTimes(1);
    expect(playNotificationSoundMock).not.toHaveBeenCalled();
  });

  it('non riproduce il suono quando la finestra è visibile e in primo piano', async () => {
    // Given
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: 'visible',
    });
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    const store = setupStore();
    store.dispatch(
      notificheConfigurate({
        abilitate: true,
        permesso: 'granted',
        suonoAbilitato: true,
      }),
    );

    // When
    store.dispatch(notificaMessaggioRichiesta(ALICE_ID));
    await Promise.resolve();

    // Then
    expect(showMessageNotificationMock).not.toHaveBeenCalled();
    expect(playNotificationSoundMock).not.toHaveBeenCalled();
  });

  it('notifica e riproduce il suono per notificaGruppoRichiesta quando abilitato', async () => {
    // Given
    const store = setupStore();
    store.dispatch(
      notificheConfigurate({
        abilitate: true,
        permesso: 'granted',
        suonoAbilitato: true,
      }),
    );

    // When
    store.dispatch(notificaGruppoRichiesta(GROUP_ID));
    await Promise.resolve();

    // Then
    expect(showGroupNotificationMock).toHaveBeenCalledTimes(1);
    expect(playNotificationSoundMock).toHaveBeenCalledTimes(1);
  });

  it('sopprime notifiche desktop e suono per contatti, gruppi e menzioni ancora archiviati', async () => {
    // Given: contatto e gruppo sono in chatArchiviate.chiavi
    const store = setupStore();
    store.dispatch(
      notificheConfigurate({
        abilitate: true,
        permesso: 'granted',
        suonoAbilitato: true,
      }),
    );
    store.dispatch(chatArchiviataAlternata(chiaveChatContatto(ALICE_ID)));
    store.dispatch(chatArchiviataAlternata(chiaveChatGruppo(GROUP_ID)));

    // When
    store.dispatch(notificaMessaggioRichiesta(ALICE_ID));
    store.dispatch(notificaGruppoRichiesta(GROUP_ID));
    store.dispatch(notificaMenzioneGruppoRichiesta(GROUP_ID));
    await Promise.resolve();

    // Then: nessuna notifica desktop e nessun suono
    expect(showMessageNotificationMock).not.toHaveBeenCalled();
    expect(showGroupNotificationMock).not.toHaveBeenCalled();
    expect(playNotificationSoundMock).not.toHaveBeenCalled();
  });
});
