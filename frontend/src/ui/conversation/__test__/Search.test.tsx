import { ultraPrivacyImpostata } from '../../../application/store/preferenzeChatSlice';
import { StrictMode } from 'react';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from '@testing-library/react';
import { Provider } from 'react-redux';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  conversazioneSelezionata,
  conversazioniCaricate,
} from '../../../application/store/conversazioniSlice';
import {
  contattoAssociato,
  gruppoSelezionato,
  messaggiSalvatiSelezionati,
  relayConnesso,
  sessioneSicuraStabilita,
} from '../../../application/store/eventi';
import {
  gruppoCreato,
  membroGruppoNicknameAggiornato,
  prontezzaGruppoCambiata,
} from '../../../application/store/gruppiSlice';
import { identitaLocaleDisponibile } from '../../../application/store/identitaLocaleSlice';
import { messaggiSalvatiCaricati } from '../../../application/store/messaggiSalvatiSlice';
import { pannelloContattiImpostato } from '../../../application/store/navigazioneSlice';
import {
  contattoNicknameAggiornato,
  contattoNicknameLocaleImpostato,
} from '../../../application/store/relazioniSlice';
import { createTestStore } from '../../../application/store/store';
import type { GroupId, Gruppo } from '../../../domain/gruppi';
import { parseTacitusId } from '../../../domain/tacitusId';
import AuthenticatedApplication from '../../shell/AuthenticatedApplication';

const aliceId = parseTacitusId('1A1CW-5N064-ZNH5D-P26S0-P83XHB');
const bobId = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');
const carolId = parseTacitusId('3H3EY-7Q286-1QK7F-R48V1-R05ZKD');
const groupId = '6M6H1-AT5B9-4TP0J-V7BX4-V382PG' as GroupId;

const setupAppWithChats = () => {
  const store = createTestStore();
  store.dispatch(
    identitaLocaleDisponibile({ nickname: 'alice', tacitusId: aliceId }),
  );
  store.dispatch(relayConnesso());
  store.dispatch(
    contattoAssociato({
      tacitusId: bobId,
      nickname: 'bob',
      online: true,
      peerFeatures: ['reconnect_receipt', 'groups', 'offline_delivery'],
    }),
  );
  store.dispatch(
    contattoAssociato({
      tacitusId: carolId,
      nickname: 'carol',
      online: true,
      peerFeatures: ['reconnect_receipt', 'groups', 'offline_delivery'],
    }),
  );
  store.dispatch(sessioneSicuraStabilita(bobId));
  store.dispatch(sessioneSicuraStabilita(carolId));
  store.dispatch(
    conversazioniCaricate({
      perContatto: {
        [bobId]: {
          tacitusId: bobId,
          bozza: '',
          nonLetti: 0,
          messaggi: [
            {
              id: 'bob-1',
              direzione: 'ricevuto',
              testo: 'Primo messaggio sulla ricetta segreta della focaccia',
              creatoIl: 1_700_000_001_000,
            },
            {
              id: 'bob-2',
              direzione: 'inviato',
              testo: 'Perfetto, la focaccia è ottima!',
              creatoIl: 1_700_000_002_000,
            },
          ],
        },
        [carolId]: {
          tacitusId: carolId,
          bozza: '',
          nonLetti: 0,
          messaggi: [
            {
              id: 'carol-1',
              direzione: 'ricevuto',
              testo: 'Appuntamento in città venerdì',
              creatoIl: 1_700_000_003_000,
            },
          ],
        },
      },
    }),
  );
  const gruppo: Gruppo = {
    groupId,
    nome: 'Olivetti',
    creatoreId: aliceId,
    stato: 'attivo',
    epocaCorrente: 1,
    certificatoMembro: {
      creatoreNickname: 'alice',
      creatorePublicKey: 'pk-alice',
      epoca: 1,
      firma: 'sig',
    },
    membri: {
      [aliceId]: { tacitusId: aliceId, nickname: 'alice', epoca: 1 },
      [bobId]: { tacitusId: bobId, nickname: 'bob', epoca: 1 },
    },
    invitatiInAttesa: {},
    revoche: {},
    messaggi: [
      {
        id: 'grp-1',
        direzione: 'ricevuto',
        mittenteId: bobId,
        mittenteNickname: 'bob',
        testo: 'Riunione di architettura domani mattina',
        creatoIl: 1_700_000_004_000,
      },
    ],
    bozza: '',
    nonLetti: 0,
  };
  store.dispatch(gruppoCreato(gruppo));
  store.dispatch(prontezzaGruppoCambiata({ groupId, pronto: true }));
  return {
    store,
    ...render(
      <Provider store={store}>
        <AuthenticatedApplication />
      </Provider>,
    ),
  };
};

describe('Ricerca globale e ricerca in-chat', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('Ultra Privacy protegge le bolle ma lascia leggibili titolo e risultati di ricerca', async () => {
    // Given
    const { store, container } = setupAppWithChats();
    act(() => {
      store.dispatch(ultraPrivacyImpostata(true));
      store.dispatch(conversazioneSelezionata(bobId));
    });
    const first = container.querySelector('[data-message-id="bob-1"]')!;
    const second = container.querySelector('[data-message-id="bob-2"]')!;
    expect(
      container.querySelector('.conversation-heading')?.textContent,
    ).toContain('bob');
    expect(
      container
        .querySelector('.conversation-heading')
        ?.getAttribute('aria-label'),
    ).not.toBe('Contenuto nascosto');
    fireEvent.pointerOver(first, { pointerType: 'mouse' });
    expect(first.hasAttribute('data-revealed')).toBe(false);
    fireEvent.click(first);
    expect(first.hasAttribute('data-revealed')).toBe(true);
    fireEvent.click(second);
    expect(first.hasAttribute('data-revealed')).toBe(false);

    // When
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    const search = screen.getByRole('searchbox', {
      name: 'Cerca in tutte le chat',
    });
    fireEvent.change(search, { target: { value: 'architettra' } });
    await Promise.resolve();
    const result = screen.getByRole('button', {
      name: /Olivetti.*architettura/i,
    });
    fireEvent.click(result);

    // Then
    expect(store.getState().gruppi.idGruppoAttivo).toBe(groupId);
    const target = container.querySelector('[data-message-id="grp-1"]')!;
    expect(target.hasAttribute('data-revealed')).toBe(false);
    fireEvent.click(target);
    expect(target.hasAttribute('data-revealed')).toBe(true);
    fireEvent.keyDown(target, { key: 'Escape' });
    expect(target.hasAttribute('data-revealed')).toBe(false);
  });

  it('cerca globalmente su chat 1-a-1 e gruppi (anche con Ctrl+K espandendo la sidebar) e apre il messaggio selezionato', () => {
    // Given: app con sidebar ridotta, due chat 1-a-1 e un gruppo
    const { store } = setupAppWithChats();
    act(() => {
      store.dispatch(pannelloContattiImpostato(true));
    });
    expect(store.getState().navigazione.contattiRidotti).toBe(true);

    // When: Ctrl+K apre la ricerca globale ed espande la sidebar
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    expect(store.getState().navigazione.contattiRidotti).toBe(false);

    const globalInput = screen.getByRole('searchbox', {
      name: 'Cerca in tutte le chat',
    }) as HTMLInputElement;

    // When: cerca un messaggio del gruppo con un refuso ("architettra")
    fireEvent.change(globalInput, { target: { value: 'architettra' } });

    // Then: trova il messaggio del gruppo Olivetti
    const groupHitButton = screen.getByRole('button', {
      name: /Olivetti.*architettura/i,
    });
    expect(groupHitButton).toBeDefined();

    // When: clicca sul risultato -> apre il gruppo e salta al messaggio grp-1
    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;
    fireEvent.click(groupHitButton);

    // Then: il gruppo Olivetti è attivo e grp-1 è evidenziato
    expect(store.getState().gruppi.idGruppoAttivo).toBe(groupId);
    expect(scrollIntoView).toHaveBeenCalled();
    expect(
      document
        .querySelector('[data-message-id="grp-1"]')
        ?.classList.contains('message-highlighted'),
    ).toBe(true);
  });

  it('cerca dentro una chat specifica con evidenziazione inline, conteggio e navigazione Su/Giù', () => {
    // Given: conversazione con Bob aperta con 2 match per "focaccia"
    const { store } = setupAppWithChats();
    act(() => {
      store.dispatch(conversazioneSelezionata(bobId));
    });
    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;

    // When: Ctrl+F apre la barra di ricerca in-chat e cerca "focaccia"
    fireEvent.keyDown(window, { key: 'f', ctrlKey: true });
    const chatSearchInput = screen.getByRole('searchbox', {
      name: 'Cerca nella conversazione',
    }) as HTMLInputElement;
    fireEvent.change(chatSearchInput, { target: { value: 'focaccia' } });

    // Then: mostra "1 / 2", evidenzia i termini con <mark> e salta al match più recente (bob-2)
    expect(screen.getByText('1 / 2')).toBeDefined();
    expect(document.querySelectorAll('mark.search-highlight')).toHaveLength(2);
    expect(
      document
        .querySelector('[data-message-id="bob-2"]')
        ?.classList.contains('message-highlighted'),
    ).toBe(true);

    // When: preme "Risultato precedente" -> passa a "2 / 2" (bob-1)
    fireEvent.click(
      screen.getByRole('button', { name: 'Risultato precedente' }),
    );
    expect(screen.getByText('2 / 2')).toBeDefined();
    expect(
      document
        .querySelector('[data-message-id="bob-1"]')
        ?.classList.contains('message-highlighted'),
    ).toBe(true);

    // When: Escape chiude la ricerca e rimuove le evidenziazioni inline
    fireEvent.keyDown(chatSearchInput, { key: 'Escape' });
    expect(
      screen.queryByRole('searchbox', { name: 'Cerca nella conversazione' }),
    ).toBeNull();
    expect(document.querySelectorAll('mark.search-highlight')).toHaveLength(0);
  });

  it('aggiorna i risultati della ricerca globale quando cambia il nickname di un contatto o membro di gruppo', () => {
    // Given: ricerca globale aperta su "focaccia" e poi "architettura"
    const { store } = setupAppWithChats();
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    const globalInput = screen.getByRole('searchbox', {
      name: 'Cerca in tutte le chat',
    }) as HTMLInputElement;
    fireEvent.change(globalInput, { target: { value: 'focaccia' } });
    expect(
      screen.getAllByRole('button', { name: /bob.*focaccia/i }),
    ).toHaveLength(2);

    // When: Bob cambia nickname in "roberto_2" sia nei contatti sia nel gruppo
    act(() => {
      store.dispatch(
        contattoNicknameAggiornato({ tacitusId: bobId, nickname: 'roberto_2' }),
      );
      store.dispatch(
        membroGruppoNicknameAggiornato({
          groupId,
          tacitusId: bobId,
          nickname: 'roberto_2',
        }),
      );
    });

    // Then: i risultati 1-a-1 mostrano il nuovo titolo "roberto_2"
    expect(
      screen.getAllByRole('button', { name: /roberto_2.*focaccia/i }),
    ).toHaveLength(2);

    // When: cerca il messaggio del gruppo inviato da Bob ("architettura") e il titolo del contatto
    fireEvent.change(globalInput, { target: { value: 'architettura' } });
    expect(
      screen.getByRole('button', { name: /roberto_2:.*architettura/i }),
    ).toBeDefined();

    fireEvent.change(globalInput, { target: { value: 'roberto_2' } });
    expect(
      screen.getByRole('button', { name: /roberto_2\s*Contatto/i }),
    ).toBeDefined();
  });

  it('trova un contatto rinominato sia per nome locale sia per nickname originale e mostra icona e originale', () => {
    // Given: Bob ha un nome locale "Roberto lavoro"
    const { store } = setupAppWithChats();
    act(() => {
      store.dispatch(
        contattoNicknameLocaleImpostato({
          tacitusId: bobId,
          nicknameLocale: 'Roberto lavoro',
        }),
      );
    });
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    const globalInput = screen.getByRole('searchbox', {
      name: 'Cerca in tutte le chat',
    }) as HTMLInputElement;

    // When: cerca per nome locale
    fireEvent.change(globalInput, { target: { value: 'Roberto lavoro' } });

    // Then: trova il contatto con titolo locale, icona rinominato e sottotitolo originale
    const localMatch = screen.getByRole('button', {
      name: /Roberto lavoro\s*Contatto · originale: bob/i,
    });
    expect(
      localMatch.querySelector('.contact-name-row .contact-name-title')
        ?.textContent,
    ).toBe('Roberto lavoro');
    expect(
      localMatch.querySelector('.contact-name-row .contact-renamed-icon'),
    ).not.toBeNull();

    // When: cerca per nickname originale
    fireEvent.change(globalInput, { target: { value: 'bob' } });

    // Then: trova comunque lo stesso contatto mostrando il nome locale e il riferimento originale
    const originalMatch = screen.getByRole('button', {
      name: /Roberto lavoro\s*Contatto · originale: bob/i,
    });
    expect(
      originalMatch.querySelector('.contact-name-row .contact-renamed-icon'),
    ).not.toBeNull();
  });

  it('non invoca jumpToMessage due volte in StrictMode durante la navigazione Su/Giù della ricerca in-chat (1:1, gruppo e salvati)', () => {
    // Given: store con almeno 2 risultati per chat 1:1, gruppo e messaggi salvati montato in StrictMode
    const store = createTestStore();
    store.dispatch(
      identitaLocaleDisponibile({ nickname: 'alice', tacitusId: aliceId }),
    );
    store.dispatch(relayConnesso());
    store.dispatch(
      contattoAssociato({
        tacitusId: bobId,
        nickname: 'bob',
        online: true,
        peerFeatures: ['reconnect_receipt', 'groups', 'offline_delivery'],
      }),
    );
    store.dispatch(sessioneSicuraStabilita(bobId));
    store.dispatch(
      conversazioniCaricate({
        perContatto: {
          [bobId]: {
            tacitusId: bobId,
            bozza: '',
            nonLetti: 0,
            messaggi: [
              {
                id: 'c-1',
                direzione: 'ricevuto',
                testo: 'alpha uno',
                creatoIl: 1_700_000_001_000,
              },
              {
                id: 'c-2',
                direzione: 'inviato',
                testo: 'alpha due',
                creatoIl: 1_700_000_002_000,
              },
            ],
          },
        },
      }),
    );
    store.dispatch(
      gruppoCreato({
        groupId,
        nome: 'Olivetti',
        creatoreId: aliceId,
        stato: 'attivo',
        epocaCorrente: 1,
        certificatoMembro: {
          creatoreNickname: 'alice',
          creatorePublicKey: 'pk-alice',
          epoca: 1,
          firma: 'sig',
        },
        membri: {
          [aliceId]: { tacitusId: aliceId, nickname: 'alice', epoca: 1 },
          [bobId]: { tacitusId: bobId, nickname: 'bob', epoca: 1 },
        },
        invitatiInAttesa: {},
        revoche: {},
        messaggi: [
          {
            id: 'g-1',
            direzione: 'ricevuto',
            mittenteId: bobId,
            mittenteNickname: 'bob',
            testo: 'alpha gruppo uno',
            creatoIl: 1_700_000_003_000,
          },
          {
            id: 'g-2',
            direzione: 'inviato',
            mittenteId: aliceId,
            mittenteNickname: 'alice',
            testo: 'alpha gruppo due',
            creatoIl: 1_700_000_004_000,
          },
        ],
        bozza: '',
        nonLetti: 0,
      }),
    );
    store.dispatch(prontezzaGruppoCambiata({ groupId, pronto: true }));
    store.dispatch(
      messaggiSalvatiCaricati({
        bozza: '',
        messaggi: [
          {
            id: 's-1',
            direzione: 'inviato',
            testo: 'alpha nota uno',
            creatoIl: 1_700_000_005_000,
          },
          {
            id: 's-2',
            direzione: 'inviato',
            testo: 'alpha nota due',
            creatoIl: 1_700_000_006_000,
          },
        ],
      }),
    );

    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;

    render(
      <StrictMode>
        <Provider store={store}>
          <AuthenticatedApplication />
        </Provider>
      </StrictMode>,
    );

    const assertSingleJumpOnNavigation = (openView: () => void) => {
      act(() => {
        openView();
      });
      fireEvent.keyDown(window, { key: 'f', ctrlKey: true });
      const searchInput = screen.getByRole('searchbox', {
        name: 'Cerca nella conversazione',
      });
      fireEvent.change(searchInput, { target: { value: 'alpha' } });
      expect(screen.getByText('1 / 2')).toBeDefined();

      // When: clic su Risultato precedente e Risultato successivo sotto StrictMode
      scrollIntoView.mockClear();
      fireEvent.click(
        screen.getByRole('button', { name: 'Risultato precedente' }),
      );
      // Then: un solo jump per clic (nessuna doppia invocazione da state updater impuro)
      expect(scrollIntoView).toHaveBeenCalledTimes(1);

      scrollIntoView.mockClear();
      fireEvent.click(
        screen.getByRole('button', { name: 'Risultato successivo' }),
      );
      expect(scrollIntoView).toHaveBeenCalledTimes(1);

      fireEvent.keyDown(searchInput, { key: 'Escape' });
    };

    assertSingleJumpOnNavigation(() =>
      store.dispatch(conversazioneSelezionata(bobId)),
    );
    assertSingleJumpOnNavigation(() =>
      store.dispatch(gruppoSelezionato(groupId)),
    );
    assertSingleJumpOnNavigation(() =>
      store.dispatch(messaggiSalvatiSelezionati(true)),
    );
  });
});
