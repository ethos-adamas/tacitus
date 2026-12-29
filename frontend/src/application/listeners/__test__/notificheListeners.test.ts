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
  conversazioneSelezionata,
  conversazioniReducer,
} from '../../store/conversazioniSlice';
import {
  contattoAssociato,
  gruppoSelezionato,
  messaggiSalvatiSelezionati,
  notificaGruppoRichiesta,
  notificaMenzioneGruppoRichiesta,
  notificaMessaggioRichiesta,
  notificaRichiestaContattoRichiesta,
} from '../../store/eventi';
import {
  muteContattiAggiornato,
  preferenzeChatReducer,
} from '../../store/preferenzeChatSlice';
import { feedbackReducer } from '../../store/feedbackSlice';
import { gruppiReducer } from '../../store/gruppiSlice';
import type { StartListening } from '../../store/listenerMiddleware';
import { messaggiSalvatiReducer } from '../../store/messaggiSalvatiSlice';
import {
  navigazioneReducer,
  pannelloContattiImpostato,
  vistaArchivioImpostata,
} from '../../store/navigazioneSlice';
import {
  notificheConfigurate,
  notificheReducer,
} from '../../store/notificheSlice';
import { registerNotificheListeners } from '../notificheListeners';

const {
  playNotificationSoundMock,
  showContactRequestNotificationMock,
  showGroupNotificationMock,
  showMessageNotificationMock,
} = vi.hoisted(() => ({
  playNotificationSoundMock: vi.fn(),
  showContactRequestNotificationMock: vi.fn(),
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
    showContactRequestNotification: showContactRequestNotificationMock,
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
      conversazioni: conversazioniReducer,
      feedback: feedbackReducer,
      gruppi: gruppiReducer,
      messaggiSalvati: messaggiSalvatiReducer,
      navigazione: navigazioneReducer,
      notifiche: notificheReducer,
      preferenzeChat: preferenzeChatReducer,
    },
    middleware: getDefaultMiddleware =>
      getDefaultMiddleware().prepend(middleware.middleware),
  });
};

describe('listener delle notifiche', () => {
  beforeEach(() => {
    playNotificationSoundMock.mockReset();
    showContactRequestNotificationMock.mockReset();
    showContactRequestNotificationMock.mockResolvedValue(undefined);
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

  it('sospende avviso e suono per il solo contatto silenziato fino alla scadenza', async () => {
    // Given
    const store = setupStore();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1000);
    store.dispatch(
      notificheConfigurate({
        abilitate: true,
        permesso: 'granted',
        suonoAbilitato: true,
      }),
    );
    store.dispatch(
      muteContattiAggiornato({ contatti: [ALICE_ID], finoA: 2000 }),
    );

    // When
    store.dispatch(notificaMessaggioRichiesta(ALICE_ID));
    await Promise.resolve();
    expect(showMessageNotificationMock).not.toHaveBeenCalled();
    expect(playNotificationSoundMock).not.toHaveBeenCalled();
    store.dispatch(
      notificaMessaggioRichiesta(
        parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJA'),
      ),
    );
    clock.mockReturnValue(2000);
    store.dispatch(notificaMessaggioRichiesta(ALICE_ID));
    await Promise.resolve();

    // Then
    expect(showMessageNotificationMock).toHaveBeenCalledTimes(2);
    expect(playNotificationSoundMock).toHaveBeenCalledTimes(2);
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

  it('usa showContactRequestNotification dedicata per notificaRichiestaContattoRichiesta e al click rivela l’elenco contatti chiudendo chat attiva e archivio', async () => {
    // Given
    const store = setupStore();
    store.dispatch(
      notificheConfigurate({
        abilitate: true,
        permesso: 'granted',
        suonoAbilitato: true,
      }),
    );
    store.dispatch(
      contattoAssociato({
        tacitusId: ALICE_ID,
        nickname: 'alice',
        online: true,
      }),
    );
    store.dispatch(conversazioneSelezionata(ALICE_ID));
    store.dispatch(pannelloContattiImpostato(true));
    store.dispatch(vistaArchivioImpostata(true));

    // When
    store.dispatch(notificaRichiestaContattoRichiesta(ALICE_ID));
    await Promise.resolve();

    // Then
    expect(showContactRequestNotificationMock).toHaveBeenCalledTimes(1);
    expect(showMessageNotificationMock).not.toHaveBeenCalled();
    expect(playNotificationSoundMock).toHaveBeenCalledTimes(1);

    // When: l’utente clicca la notifica di richiesta di contatto
    const onClick = showContactRequestNotificationMock.mock
      .calls[0]?.[0] as () => void;
    onClick();

    // Then: espande la sidebar, esce dall’archivio e chiude la chat attiva per mostrare la richiesta in arrivo
    expect(store.getState().navigazione.contattiRidotti).toBe(false);
    expect(store.getState().navigazione.archivioAperto).toBe(false);
    expect(
      store.getState().conversazioni.idConversazioneAttiva,
    ).toBeUndefined();
    expect(store.getState().gruppi.idGruppoAttivo).toBeUndefined();
    expect(store.getState().messaggiSalvati.aperta).toBe(false);

    // When: anche Messaggi salvati o un gruppo erano aperti e viene cliccata la notifica
    store.dispatch(messaggiSalvatiSelezionati(true));
    store.dispatch(gruppoSelezionato(undefined));
    onClick();

    // Then
    expect(store.getState().messaggiSalvati.aperta).toBe(false);
  });
});
