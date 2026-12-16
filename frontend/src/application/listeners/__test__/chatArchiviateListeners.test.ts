import { configureStore, createListenerMiddleware } from '@reduxjs/toolkit';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  chiaveChatContatto,
  chiaveChatGruppo,
} from '../../../domain/elencoChat';
import { parseGroupId, type Gruppo } from '../../../domain/gruppi';
import { parseTacitusId } from '../../../domain/tacitusId';
import {
  chatArchiviataAlternata,
  chatArchiviateReducer,
  rimuoviArchivioSuMessaggioImpostato,
} from '../../store/chatArchiviateSlice';
import {
  conversazioniReducer,
  messaggiConversazioneUniti,
} from '../../store/conversazioniSlice';
import {
  contattoAssociato,
  messaggioGruppoRicevuto,
  messaggioRicevuto,
  notificaGruppoRichiesta,
  notificaMenzioneGruppoRichiesta,
  notificaMessaggioRichiesta,
  reazioneApplicata,
  reazioneGruppoApplicata,
} from '../../store/eventi';
import { feedbackReducer } from '../../store/feedbackSlice';
import {
  gruppiReducer,
  gruppoCreato,
  gruppoSincronizzatoUnito,
} from '../../store/gruppiSlice';
import {
  identitaLocaleDisponibile,
  identitaLocaleReducer,
} from '../../store/identitaLocaleSlice';
import type { StartListening } from '../../store/listenerMiddleware';
import {
  notificheConfigurate,
  notificheReducer,
} from '../../store/notificheSlice';
import { relazioniReducer } from '../../store/relazioniSlice';
import { registerChatArchiviateListeners } from '../chatArchiviateListeners';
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
const BOB_ID = parseTacitusId('3G3DX-6P175-0PJ6E-Q37T0-Q94YJC');
const GROUP_ID = parseGroupId('5G5DX-6P175-0PJ6E-Q37T0-Q94YJC');

const buildGroup = (overrides: Partial<Gruppo> = {}): Gruppo => ({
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
  ...overrides,
});

const setupStore = () => {
  const middleware = createListenerMiddleware();
  registerChatArchiviateListeners(middleware.startListening as StartListening);
  registerNotificheListeners(middleware.startListening as StartListening);
  const store = configureStore({
    reducer: {
      chatArchiviate: chatArchiviateReducer,
      conversazioni: conversazioniReducer,
      feedback: feedbackReducer,
      gruppi: gruppiReducer,
      identitaLocale: identitaLocaleReducer,
      notifiche: notificheReducer,
      relazioni: relazioniReducer,
    },
    middleware: getDefaultMiddleware =>
      getDefaultMiddleware().prepend(middleware.middleware),
  });
  store.dispatch(
    identitaLocaleDisponibile({ tacitusId: ALICE_ID, nickname: 'alice' }),
  );
  store.dispatch(
    notificheConfigurate({
      abilitate: true,
      permesso: 'granted',
      suonoAbilitato: true,
    }),
  );
  store.dispatch(
    contattoAssociato({ tacitusId: BOB_ID, nickname: 'bob', online: true }),
  );
  return store;
};

describe('chatArchiviateListeners', () => {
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

  it('disarchivia una chat contatto su messaggioRicevuto ricevuto e reazione ricevuta non nulla, ignorando direzioni inviate e merge snapshot', () => {
    // Given: Bob è archiviato con rimuoviAllArrivoMessaggio = true
    const store = setupStore();
    const kBob = chiaveChatContatto(BOB_ID);
    store.dispatch(
      chatArchiviataAlternata({ chiave: kBob, aggiornatoIl: 100 }),
    );

    // When: arriva un merge bulk di cronologia snapshot
    store.dispatch(
      messaggiConversazioneUniti({
        tacitusId: BOB_ID,
        messaggi: [
          {
            id: 'hist-1',
            direzione: 'ricevuto',
            testo: 'vecchio',
            creatoIl: 50,
          },
        ],
      }),
    );
    // Then: resta archiviata
    expect(store.getState().chatArchiviate.chiavi).toEqual([kBob]);

    // When: arriva un messaggio con direzione 'inviato' (es. eco proprio) o reazione propria/rimossa
    store.dispatch(
      messaggioRicevuto({
        tacitusId: BOB_ID,
        messaggio: {
          id: 'own-1',
          direzione: 'inviato',
          testo: 'mio',
          creatoIl: 120,
        },
      }),
    );
    store.dispatch(
      reazioneApplicata({
        tacitusId: BOB_ID,
        targetMessageId: 'own-1',
        autoreId: ALICE_ID,
        emoji: '🔥',
        ricevuta: false,
      }),
    );
    store.dispatch(
      reazioneApplicata({
        tacitusId: BOB_ID,
        targetMessageId: 'own-1',
        autoreId: BOB_ID,
        emoji: null,
        ricevuta: true,
      }),
    );
    // Then: resta archiviata
    expect(store.getState().chatArchiviate.chiavi).toEqual([kBob]);

    // When: arriva un messaggio ricevuto da Bob
    store.dispatch(
      messaggioRicevuto({
        tacitusId: BOB_ID,
        messaggio: {
          id: 'rx-1',
          direzione: 'ricevuto',
          testo: 'ciao!',
          creatoIl: 200,
        },
      }),
    );
    // Then: viene rimossa dall'archivio
    expect(store.getState().chatArchiviate.chiavi).toEqual([]);

    // Given: ri-archivia Bob e riceve una reazione da Bob
    store.dispatch(
      chatArchiviataAlternata({ chiave: kBob, aggiornatoIl: 300 }),
    );
    store.dispatch(
      reazioneApplicata({
        tacitusId: BOB_ID,
        targetMessageId: 'own-1',
        autoreId: BOB_ID,
        emoji: '👍',
        ricevuta: true,
      }),
    );
    // Then: viene rimossa dall'archivio
    expect(store.getState().chatArchiviate.chiavi).toEqual([]);
  });

  it('rispetta silenziamento gruppo e menzioni su messaggioGruppoRicevuto, reazioneGruppoApplicata e merge snapshot', () => {
    // Given: un gruppo silenziato e archiviato (menzioni attive di default)
    const store = setupStore();
    const kGroup = chiaveChatGruppo(GROUP_ID);
    store.dispatch(gruppoCreato(buildGroup({ silenziatoFinoA: 'sempre' })));
    store.dispatch(
      chatArchiviataAlternata({ chiave: kGroup, aggiornatoIl: 100 }),
    );

    // When: arriva un merge snapshot o un messaggio normale o una reazione su gruppo silenziato
    store.dispatch(
      gruppoSincronizzatoUnito({
        groupId: GROUP_ID,
        nome: 'Team',
        creatoreId: ALICE_ID,
        messaggi: [
          {
            id: 'gh-1',
            mittenteId: BOB_ID,
            mittenteNickname: 'bob',
            direzione: 'ricevuto',
            testo: 'storico',
            creatoIl: 80,
          },
        ],
      }),
    );
    store.dispatch(
      messaggioGruppoRicevuto({
        groupId: GROUP_ID,
        messaggio: {
          id: 'gm-1',
          mittenteId: BOB_ID,
          mittenteNickname: 'bob',
          direzione: 'ricevuto',
          testo: 'senza menzione',
          creatoIl: 200,
        },
      }),
    );
    store.dispatch(
      reazioneGruppoApplicata({
        groupId: GROUP_ID,
        targetMessageId: 'gm-1',
        autoreId: BOB_ID,
        emoji: '❤️',
        ricevuta: true,
      }),
    );
    store.dispatch(notificaGruppoRichiesta(GROUP_ID));

    // Then: resta archiviato perché il gruppo è silenziato e non c'è menzione
    expect(store.getState().chatArchiviate.chiavi).toEqual([kGroup]);

    // When: arriva un messaggio con menzione diretta ad Alice
    store.dispatch(
      messaggioGruppoRicevuto({
        groupId: GROUP_ID,
        messaggio: {
          id: 'gm-2',
          mittenteId: BOB_ID,
          mittenteNickname: 'bob',
          direzione: 'ricevuto',
          testo: 'ehi @alice controlla',
          menzioni: [ALICE_ID],
          creatoIl: 250,
        },
      }),
    );

    // Then: viene disarchiviato
    expect(store.getState().chatArchiviate.chiavi).toEqual([]);

    // Given: gruppo silenziato con notificaMenzioniQuandoSilenziato = false
    const storeNoMentions = setupStore();
    storeNoMentions.dispatch(
      gruppoCreato(
        buildGroup({
          silenziatoFinoA: 'sempre',
          notificaMenzioniQuandoSilenziato: false,
        }),
      ),
    );
    storeNoMentions.dispatch(
      chatArchiviataAlternata({ chiave: kGroup, aggiornatoIl: 100 }),
    );

    // When: arriva una menzione e notificaMenzioneGruppoRichiesta
    storeNoMentions.dispatch(
      messaggioGruppoRicevuto({
        groupId: GROUP_ID,
        messaggio: {
          id: 'gm-3',
          mittenteId: BOB_ID,
          mittenteNickname: 'bob',
          direzione: 'ricevuto',
          testo: '@alice',
          menzioni: [ALICE_ID],
          creatoIl: 300,
        },
      }),
    );
    storeNoMentions.dispatch(notificaMenzioneGruppoRichiesta(GROUP_ID));

    // Then: resta archiviato perché le menzioni sono disattivate sul gruppo silenziato
    expect(storeNoMentions.getState().chatArchiviate.chiavi).toEqual([kGroup]);
  });

  it('ordina il listener prima di notificheListeners: notifica quando rimuoviAllArrivoMessaggio è true e sopprime quando è false', async () => {
    // Given: Bob è archiviato e rimuoviAllArrivoMessaggio è true
    const store = setupStore();
    const kBob = chiaveChatContatto(BOB_ID);
    store.dispatch(
      chatArchiviataAlternata({ chiave: kBob, aggiornatoIl: 100 }),
    );

    // When: arriva notificaMessaggioRichiesta
    store.dispatch(notificaMessaggioRichiesta(BOB_ID));
    await Promise.resolve();

    // Then: Bob è stato prima disarchiviato e quindi la notifica + suono scattano
    expect(store.getState().chatArchiviate.chiavi).toEqual([]);
    expect(showMessageNotificationMock).toHaveBeenCalledTimes(1);
    expect(playNotificationSoundMock).toHaveBeenCalledTimes(1);

    // Given: ri-archivia Bob e imposta rimuoviAllArrivoMessaggio = false
    showMessageNotificationMock.mockClear();
    playNotificationSoundMock.mockClear();
    store.dispatch(
      chatArchiviataAlternata({ chiave: kBob, aggiornatoIl: 200 }),
    );
    store.dispatch(
      rimuoviArchivioSuMessaggioImpostato({
        valore: false,
        aggiornatoIl: 250,
      }),
    );

    // When: arrivano messaggio e notifica per Bob
    store.dispatch(
      messaggioRicevuto({
        tacitusId: BOB_ID,
        messaggio: {
          id: 'rx-silent',
          direzione: 'ricevuto',
          testo: 'silenzioso',
          creatoIl: 300,
        },
      }),
    );
    store.dispatch(notificaMessaggioRichiesta(BOB_ID));
    await Promise.resolve();

    // Then: Bob resta archiviato e sia notifica desktop che suono sono soppressi
    expect(store.getState().chatArchiviate.chiavi).toEqual([kBob]);
    expect(showMessageNotificationMock).not.toHaveBeenCalled();
    expect(playNotificationSoundMock).not.toHaveBeenCalled();
  });
});
