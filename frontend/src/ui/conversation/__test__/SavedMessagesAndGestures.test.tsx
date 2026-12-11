import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from '@testing-library/react';
import { Provider } from 'react-redux';
import { afterEach, describe, expect, it } from 'vitest';
import {
  conversazioneSelezionata,
  conversazioniCaricate,
} from '../../../application/store/conversazioniSlice';
import {
  contattoAssociato,
  sessioneSicuraStabilita,
} from '../../../application/store/eventi';
import { identitaLocaleDisponibile } from '../../../application/store/identitaLocaleSlice';
import { messaggiSalvatiCaricati } from '../../../application/store/messaggiSalvatiSlice';
import { navigazioneMessaggioRichiesta } from '../../../application/store/navigazioneSlice';
import { createTestStore } from '../../../application/store/store';
import { parseTacitusId } from '../../../domain/tacitusId';
import AuthenticatedApplication from '../../shell/AuthenticatedApplication';

const aliceId = parseTacitusId('1A1CW-5N064-ZNH5D-P26S0-P83XHB');
const bobId = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');

const setupAuthenticatedApp = () => {
  const store = createTestStore();
  store.dispatch(
    identitaLocaleDisponibile({ nickname: 'daniele', tacitusId: aliceId }),
  );
  store.dispatch(
    contattoAssociato({
      tacitusId: bobId,
      nickname: 'Bob',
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
              id: 'm1',
              direzione: 'ricevuto',
              testo: 'Ciao da Bob',
              creatoIl: 1_700_000_000_000,
            },
          ],
        },
      },
    }),
  );
  const view = render(
    <Provider store={store}>
      <AuthenticatedApplication />
    </Provider>,
  );
  return { store, ...view };
};

describe('Messaggi salvati e gesture swipe PWA su mobile', () => {
  const originalWidth = window.innerWidth;

  afterEach(() => {
    cleanup();
    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      writable: true,
      value: originalWidth,
    });
  });

  it('apre Messaggi salvati cliccando sulla propria identità e salva note con link cliccabili anche offline', () => {
    // Given: app autenticata (anche con relay offline)
    const { store } = setupAuthenticatedApp();

    // When: clicca sul pulsante della propria identità in basso a sinistra
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Messaggi salvati (daniele), Offline',
      }),
    );

    // Then: si apre lo spazio Messaggi salvati con sottotitolo calmo (nessun pallino telemetry)
    expect(store.getState().messaggiSalvati.aperta).toBe(true);
    expect(
      screen.getByRole('button', {
        name: 'Messaggi salvati (daniele), Offline',
        pressed: true,
      }),
    ).toBeDefined();
    const subtitle = screen.getByText('Appunti personali');
    expect(subtitle.className).toBe('conversation-subtitle');
    expect(screen.queryByText(/Solo su questo dispositivo/)).toBeNull();

    // When: scrive una nota con un link e la salva
    const composer = screen.getByPlaceholderText('Scrivi una nota salvata…');
    fireEvent.change(composer, {
      target: { value: 'Controlla https://tacitus.app domani' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Invia' }));

    // Then: la nota è salvata nello store e il link è cliccabile
    expect(store.getState().messaggiSalvati.dati.messaggi).toHaveLength(1);
    const link = screen.getByRole('link', { name: 'https://tacitus.app' });
    expect(link.getAttribute('href')).toBe('https://tacitus.app/');
  });

  it('su mobile permette swipe a destra per uscire dalla chat e swipe a sinistra per rientrarci', () => {
    // Given: viewport mobile con conversazione di Bob aperta
    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      writable: true,
      value: 390,
    });
    const { container, store } = setupAuthenticatedApp();
    act(() => {
      store.dispatch(conversazioneSelezionata(bobId));
    });
    expect(store.getState().conversazioni.idConversazioneAttiva).toBe(bobId);

    const shell = container.querySelector('main.app-shell')!;

    // When: swipe verticale -> non deve chiudere la chat
    fireEvent.touchStart(shell, {
      touches: [{ clientX: 120, clientY: 200 }],
    });
    fireEvent.touchMove(shell, {
      touches: [{ clientX: 130, clientY: 360 }],
    });
    fireEvent.touchEnd(shell, {
      changedTouches: [{ clientX: 130, clientY: 360 }],
    });
    expect(store.getState().conversazioni.idConversazioneAttiva).toBe(bobId);

    // When: swipe orizzontale verso destra -> chiude la chat
    fireEvent.touchStart(shell, {
      touches: [{ clientX: 40, clientY: 200 }],
    });
    fireEvent.touchMove(shell, {
      touches: [{ clientX: 180, clientY: 205 }],
    });
    fireEvent.touchEnd(shell, {
      changedTouches: [{ clientX: 180, clientY: 205 }],
    });
    expect(
      store.getState().conversazioni.idConversazioneAttiva,
    ).toBeUndefined();

    // When: swipe orizzontale verso sinistra sulla lista -> riapre l'ultima chat
    fireEvent.touchStart(shell, {
      touches: [{ clientX: 300, clientY: 200 }],
    });
    fireEvent.touchMove(shell, {
      touches: [{ clientX: 150, clientY: 205 }],
    });
    fireEvent.touchEnd(shell, {
      changedTouches: [{ clientX: 150, clientY: 205 }],
    });
    expect(store.getState().conversazioni.idConversazioneAttiva).toBe(bobId);
  });

  it('usa nextBoundaryMessage in Messaggi salvati per non mostrare un timestamp spurio sul bordo della finestra', () => {
    // Given: 100 messaggi salvati e navigazione verso il primo messaggio (finestra centrata con hasNewer=true)
    const store = createTestStore();
    store.dispatch(
      identitaLocaleDisponibile({ nickname: 'daniele', tacitusId: aliceId }),
    );
    const messages = Array.from({ length: 100 }, (_, index) => ({
      id: `saved-${index}`,
      direzione: 'inviato' as const,
      testo: `Nota numero ${index}`,
      creatoIl: 1_700_000_000_000 + index * 1_000,
    }));
    store.dispatch(messaggiSalvatiCaricati({ bozza: '', messaggi: messages }));
    store.dispatch(
      navigazioneMessaggioRichiesta({ scopeId: aliceId, messageId: 'saved-0' }),
    );

    const { container } = render(
      <Provider store={store}>
        <AuthenticatedApplication />
      </Provider>,
    );

    // When: apre Messaggi salvati con finestra non ancorata alla coda
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Messaggi salvati (daniele), Offline',
      }),
    );

    // Then: esistono messaggi successivi oltre il bordo della finestra e l'ultimo visibile non mostra <time>
    const renderedArticles = container.querySelectorAll(
      'article[data-message-id]',
    );
    expect(renderedArticles.length).toBeLessThan(100);
    const lastVisible = renderedArticles[renderedArticles.length - 1];
    expect(lastVisible.getAttribute('data-message-id')).not.toBe('saved-99');
    expect(lastVisible.querySelector('time')).toBeNull();
  });
});
