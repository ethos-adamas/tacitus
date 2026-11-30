import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Provider } from 'react-redux';
import {
  conversazioneSelezionata,
  conversazioniCaricate,
} from '../../../application/store/conversazioniSlice';
import {
  contattoAssociato,
  invioMessaggioRichiesto,
  messaggioInviato,
  messaggioRicevuto,
  presenzaContattoCambiata,
  reazioneRichiesta,
  relayConnesso,
  relayDisconnesso,
  sessioneSicuraStabilita,
} from '../../../application/store/eventi';
import { identitaLocaleDisponibile } from '../../../application/store/identitaLocaleSlice';
import { createTestStore } from '../../../application/store/store';
import { parseTacitusId } from '../../../domain/tacitusId';
import { REACTION_FREQUENCY_KEY } from '../../../infrastructure/emoji/reactionFrequency';
import Conversation from '../Conversation';

const aliceId = parseTacitusId('1A1CW-5N064-ZNH5D-P26S0-P83XHB');
const bobId = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');

const renderConversation = (options: {
  relayOnline: boolean;
  contactOnline: boolean;
  offlineCapable: boolean;
  ready: boolean;
  withLocalIdentity?: boolean;
}) => {
  const store = createTestStore();
  if (options.withLocalIdentity) {
    store.dispatch(
      identitaLocaleDisponibile({ nickname: 'alice', tacitusId: aliceId }),
    );
  }
  if (options.relayOnline) {
    store.dispatch(relayConnesso());
  } else {
    store.dispatch(relayDisconnesso());
  }
  store.dispatch(
    contattoAssociato({
      tacitusId: bobId,
      nickname: 'bob',
      online: true,
      peerFeatures: options.offlineCapable
        ? ['reconnect_receipt', 'groups', 'offline_delivery']
        : ['reconnect_receipt'],
    }),
  );
  if (options.ready) {
    store.dispatch(sessioneSicuraStabilita(bobId));
  }
  if (!options.contactOnline) {
    store.dispatch(
      presenzaContattoCambiata({
        tacitusId: bobId,
        online: false,
        offlineCapable: options.offlineCapable,
      }),
    );
  }
  store.dispatch(conversazioneSelezionata(bobId));
  return {
    store,
    ...render(
      <Provider store={store}>
        <Conversation />
      </Provider>,
    ),
  };
};

describe('Conversation offline UX', () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it('abilita il compositore testuale con placeholder offline e disabilita il bottone foto per un Contatto offlineCapable offline', () => {
    // Given / When
    const { store } = renderConversation({
      relayOnline: true,
      contactOnline: false,
      offlineCapable: true,
      ready: true,
    });

    // Then
    expect(screen.getByText('Offline')).toBeDefined();
    const textarea = screen.getByLabelText('Messaggio') as HTMLTextAreaElement;
    expect(textarea.disabled).toBe(false);
    expect(textarea.placeholder).toContain(
      'verrà consegnato quando torna online',
    );
    const photoButton = screen.getByRole('button', {
      name: 'Aggiungi foto',
    }) as HTMLButtonElement;
    expect(photoButton.disabled).toBe(true);
    expect(photoButton.title).toContain('online');

    // When: digita nel compositore abilitato
    fireEvent.change(textarea, { target: { value: 'ciao offline' } });
    expect(store.getState().conversazioni.perContatto[bobId].bozza).toBe(
      'ciao offline',
    );

    // When: incolla un'immagine mentre il Contatto è offline -> ignorata senza errore né anteprima
    fireEvent.paste(textarea, {
      clipboardData: {
        files: [new File(['webp'], 'foto.webp', { type: 'image/webp' })],
        items: [],
      },
    });
    expect(store.getState().album.anteprime[bobId]).toBeUndefined();
    expect(store.getState().feedback.errore).toBeUndefined();
  });

  it('mantiene disabilitato il compositore per un peer 1.4.0 offline e quando il relay non è online', () => {
    // Given / When: peer 1.4.0 offline
    renderConversation({
      relayOnline: true,
      contactOnline: false,
      offlineCapable: false,
      ready: false,
    });

    // Then
    const legacyTextarea = screen.getByLabelText(
      'Messaggio',
    ) as HTMLTextAreaElement;
    expect(legacyTextarea.disabled).toBe(true);
    expect(legacyTextarea.placeholder).toBe('Il Contatto deve essere online');

    cleanup();

    // Given / When: peer 2.0.0 con sessione ripristinata ma relay offline
    renderConversation({
      relayOnline: false,
      contactOnline: false,
      offlineCapable: true,
      ready: true,
    });

    // Then
    const disconnectedTextarea = screen.getByLabelText(
      'Messaggio',
    ) as HTMLTextAreaElement;
    expect(disconnectedTextarea.disabled).toBe(true);
  });
});

describe('Conversation risposte, reazioni, salto e menu contestuale', () => {
  beforeEach(() => {
    const storage = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
      clear: () => storage.clear(),
    });
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('apre menu contestuale su tasto destro, imposta risposta con focus al compositore, invia e evidenzia al click su ReplyQuote', () => {
    // Given
    vi.useFakeTimers();
    const { store } = renderConversation({
      relayOnline: true,
      contactOnline: true,
      offlineCapable: true,
      ready: true,
      withLocalIdentity: true,
    });
    act(() => {
      store.dispatch(
        messaggioRicevuto({
          tacitusId: bobId,
          messaggio: {
            id: 'msg-bob-1',
            direzione: 'ricevuto',
            testo: 'Messaggio originale di Bob',
            creatoIl: 1000,
          },
        }),
      );
    });
    const scrollIntoView = vi.fn();
    const targetArticle = document.querySelector(
      '[data-message-id="msg-bob-1"]',
    ) as HTMLElement;
    targetArticle.scrollIntoView = scrollIntoView;
    const dispatchSpy = vi.spyOn(store, 'dispatch');

    // When: tasto destro sul messaggio e click su Rispondi
    fireEvent.contextMenu(screen.getByText('Messaggio originale di Bob'), {
      clientX: 120,
      clientY: 160,
    });
    fireEvent.click(screen.getByRole('button', { name: 'Rispondi' }));

    // Then: ReplyBanner visibile e textarea a fuoco
    expect(screen.getByText('Rispondi a bob')).toBeDefined();
    expect(
      store.getState().conversazioni.perContatto[bobId].rispostaInCorso,
    ).toEqual({
      messageId: 'msg-bob-1',
      senderId: bobId,
      excerpt: 'Messaggio originale di Bob',
    });
    const textarea = screen.getByLabelText('Messaggio') as HTMLTextAreaElement;
    expect(document.activeElement).toBe(textarea);

    // When: digita e invia la risposta
    fireEvent.change(textarea, { target: { value: 'Risposta ad hoc' } });
    fireEvent.click(screen.getByRole('button', { name: 'Invia' }));

    // Then
    expect(dispatchSpy).toHaveBeenCalledWith(invioMessaggioRichiesto(bobId));

    // When: arriva/viene salvato il messaggio con rispostaA e si clicca ReplyQuote
    act(() => {
      store.dispatch(
        messaggioInviato({
          tacitusId: bobId,
          messaggio: {
            id: 'msg-alice-2',
            direzione: 'inviato',
            testo: 'Risposta ad hoc',
            creatoIl: 2000,
            rispostaA: {
              messageId: 'msg-bob-1',
              senderId: bobId,
              excerpt: 'Messaggio originale di Bob',
            },
          },
        }),
      );
    });
    const quoteButton = document.querySelector('.reply-quote')!;
    fireEvent.click(quoteButton);

    // Then: scorre ed evidenzia il target per 1.2s
    expect(scrollIntoView).toHaveBeenCalledWith({
      behavior: 'smooth',
      block: 'center',
    });
    expect(targetArticle.classList.contains('message-highlighted')).toBe(true);
    act(() => {
      vi.advanceTimersByTime(1200);
    });
    expect(targetArticle.classList.contains('message-highlighted')).toBe(false);
  });

  it('mostra pillole reazioni raggruppate, fa toggle con frequenza e gestisce UnreadReactionButton saltando ID mancanti', () => {
    // Given
    vi.useFakeTimers();
    const { store } = renderConversation({
      relayOnline: true,
      contactOnline: true,
      offlineCapable: true,
      ready: true,
      withLocalIdentity: true,
    });
    const dispatchSpy = vi.spyOn(store, 'dispatch');
    act(() => {
      store.dispatch(
        conversazioniCaricate({
          perContatto: {
            [bobId]: {
              tacitusId: bobId,
              bozza: '',
              nonLetti: 0,
              reazioniNonLette: ['missing-id', 'msg-target'],
              messaggi: [
                {
                  id: 'msg-target',
                  direzione: 'inviato',
                  testo: 'Foto del prototipo',
                  creatoIl: 1000,
                  reazioni: { [bobId]: '👍', [aliceId]: '👍' },
                },
              ],
            },
          },
        }),
      );
      store.dispatch(conversazioneSelezionata(bobId));
    });
    const targetArticle = document.querySelector(
      '[data-message-id="msg-target"]',
    ) as HTMLElement;
    const scrollIntoView = vi.fn();
    targetArticle.scrollIntoView = scrollIntoView;

    // Then: pillola raggruppata "👍 2" attiva e pulsante salto visibile con badge 2
    const reactionPill = screen.getByRole('button', { name: '👍 2' });
    expect(reactionPill.getAttribute('aria-pressed')).toBe('true');
    const jumpButton = screen.getByRole('button', {
      name: 'Vai al messaggio con nuova reazione',
    });
    expect(jumpButton.textContent).toContain('2');

    // When: clicca la propria pillola -> rimuove con null senza registrare frequenza
    fireEvent.click(reactionPill);
    expect(dispatchSpy).toHaveBeenCalledWith(
      reazioneRichiesta({
        tacitusId: bobId,
        targetMessageId: 'msg-target',
        emoji: null,
      }),
    );
    expect(localStorage.getItem(REACTION_FREQUENCY_KEY)).toBeNull();

    // When: clicca UnreadReactionButton -> salta al target, evidenzia e svuota coda
    fireEvent.click(jumpButton);
    expect(scrollIntoView).toHaveBeenCalledWith({
      behavior: 'smooth',
      block: 'center',
    });
    expect(targetArticle.classList.contains('message-highlighted')).toBe(true);
    expect(
      screen.queryByRole('button', {
        name: 'Vai al messaggio con nuova reazione',
      }),
    ).toBeNull();
  });

  it('disabilita menu contestuale e toggle pillole quando l’invio non è consentito e scorre al focus del compositore', () => {
    // Given: relay offline (sola lettura)
    const { store } = renderConversation({
      relayOnline: false,
      contactOnline: false,
      offlineCapable: false,
      ready: false,
      withLocalIdentity: true,
    });
    act(() => {
      store.dispatch(
        messaggioRicevuto({
          tacitusId: bobId,
          messaggio: {
            id: 'msg-ro',
            direzione: 'ricevuto',
            testo: 'Solo lettura',
            creatoIl: 1000,
            reazioni: { [bobId]: '❤️' },
          },
        }),
      );
    });

    // When: tasto destro sul messaggio
    fireEvent.contextMenu(screen.getByText('Solo lettura'), {
      clientX: 50,
      clientY: 60,
    });

    // Then: menu chiuso e pillola disabilitata
    expect(document.querySelector('.message-context-popover')).toBeNull();
    const pill = screen.getByRole('button', {
      name: '❤️',
    }) as HTMLButtonElement;
    expect(pill.disabled).toBe(true);

    // When: focus sul compositore con chat online aggiorna scrollTop
    cleanup();
    const active = renderConversation({
      relayOnline: true,
      contactOnline: true,
      offlineCapable: true,
      ready: true,
    });
    const messagesContainer = active.container.querySelector(
      '.messages',
    ) as HTMLDivElement;
    Object.defineProperty(messagesContainer, 'scrollHeight', {
      configurable: true,
      value: 900,
    });
    messagesContainer.scrollTop = 100;
    fireEvent.focus(screen.getByLabelText('Messaggio'));
    expect(messagesContainer.scrollTop).toBe(900);
  });
});
