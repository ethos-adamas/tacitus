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
  relazioneDisattivata,
  relayConnesso,
  relayDisconnesso,
  sessioneSicuraStabilita,
} from '../../../application/store/eventi';
import { identitaLocaleDisponibile } from '../../../application/store/identitaLocaleSlice';
import { contattoNicknameLocaleImpostato } from '../../../application/store/relazioniSlice';
import {
  selectConversazioneAttiva,
  selectElencoConversazioni,
} from '../../../application/store/selectors';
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
    expect(textarea.placeholder).toBe('Scrivi un messaggio…');
    const attachButton = screen.getByRole('button', {
      name: 'Allega',
    }) as HTMLButtonElement;
    expect(attachButton.disabled).toBe(false);
    fireEvent.click(attachButton);
    const photoButton = screen.getByRole('menuitem', {
      name: 'Aggiungi foto',
    }) as HTMLButtonElement;
    expect(photoButton.disabled).toBe(true);
    expect(photoButton.title).toContain('online');
    expect(
      (
        screen.getByRole('menuitem', {
          name: 'Condividi contatto',
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(false);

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

  it('mantiene abilitato il compositore locale per relazioni attive offline e lo disabilita solo se la relazione non è attiva', () => {
    // Given / When: peer offline senza sessione pronta
    renderConversation({
      relayOnline: true,
      contactOnline: false,
      offlineCapable: false,
      ready: false,
    });

    // Then: compositore locale resta abilitato per accodamento nell'outbox
    const offlinePeerTextarea = screen.getByLabelText(
      'Messaggio',
    ) as HTMLTextAreaElement;
    expect(offlinePeerTextarea.disabled).toBe(false);
    expect(offlinePeerTextarea.placeholder).toBe('Scrivi un messaggio…');
    const offlineAttachButton = screen.getByRole('button', {
      name: 'Allega',
    }) as HTMLButtonElement;
    expect(offlineAttachButton.disabled).toBe(false);
    fireEvent.click(offlineAttachButton);
    expect(
      (
        screen.getByRole('menuitem', {
          name: 'Aggiungi foto',
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);

    cleanup();

    // Given / When: relay offline ma relazione attiva -> compositore ancora abilitato
    const { store } = renderConversation({
      relayOnline: false,
      contactOnline: false,
      offlineCapable: true,
      ready: true,
    });

    const disconnectedTextarea = screen.getByLabelText(
      'Messaggio',
    ) as HTMLTextAreaElement;
    expect(disconnectedTextarea.disabled).toBe(false);
    expect(disconnectedTextarea.placeholder).toBe('Scrivi un messaggio…');

    // When: la relazione diventa non attiva (da-riattivare) -> compositore disabilitato
    act(() => {
      store.dispatch(relazioneDisattivata(bobId));
    });

    expect(disconnectedTextarea.disabled).toBe(true);
    expect(disconnectedTextarea.placeholder).toBe(
      'Riattiva il contatto per scrivere',
    );
    expect(
      (screen.getByRole('button', { name: 'Allega' }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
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
    // Given: relazione in sola lettura (da riattivare)
    const { store } = renderConversation({
      relayOnline: false,
      contactOnline: false,
      offlineCapable: false,
      ready: false,
      withLocalIdentity: true,
    });
    act(() => {
      store.dispatch(relazioneDisattivata(bobId));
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

  it('non rifocalizza il compositore né trascina lo scroll in fondo alla chiusura del menu contestuale', () => {
    // Given: conversazione attiva con messaggi e compositore inizialmente a fuoco, poi utente scrollato in alto
    vi.useFakeTimers();
    const { container, store } = renderConversation({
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
            id: 'msg-scroll-1',
            direzione: 'ricevuto',
            testo: 'Messaggio in alto',
            creatoIl: 1000,
          },
        }),
      );
    });
    const messagesContainer = container.querySelector(
      '.messages',
    ) as HTMLDivElement;
    Object.defineProperty(messagesContainer, 'scrollHeight', {
      configurable: true,
      value: 1200,
    });
    const textarea = screen.getByLabelText('Messaggio') as HTMLTextAreaElement;
    act(() => {
      textarea.focus();
      vi.runAllTimers();
    });
    expect(messagesContainer.scrollTop).toBe(1200);

    messagesContainer.scrollTop = 200;

    // When: apre menu desktop sul messaggio, reagisce e chiude
    const bubbleText = screen.getByText('Messaggio in alto');
    fireEvent.contextMenu(bubbleText, { clientX: 80, clientY: 120 });
    expect(document.activeElement).not.toBe(textarea);
    fireEvent.click(screen.getByRole('button', { name: 'Reagisci con 👍' }));
    act(() => {
      vi.runAllTimers();
    });

    // Then: né il compositore riprende focus né lo scroll torna in fondo
    expect(document.activeElement).not.toBe(textarea);
    expect(messagesContainer.scrollTop).toBe(200);

    // When: rifocalizza il compositore, riscrolla in alto, apre menu e chiude con Escape
    act(() => {
      textarea.focus();
      vi.runAllTimers();
    });
    expect(messagesContainer.scrollTop).toBe(1200);
    messagesContainer.scrollTop = 200;
    fireEvent.contextMenu(bubbleText, { clientX: 80, clientY: 120 });
    fireEvent.keyDown(document, { key: 'Escape' });
    act(() => {
      vi.runAllTimers();
    });

    // Then
    expect(document.activeElement).not.toBe(textarea);
    expect(messagesContainer.scrollTop).toBe(200);

    // When: rifocalizza il compositore, riscrolla in alto, apre menu e chiude con click fuori (pointerdown esterno)
    act(() => {
      textarea.focus();
      vi.runAllTimers();
    });
    messagesContainer.scrollTop = 200;
    fireEvent.contextMenu(bubbleText, { clientX: 80, clientY: 120 });
    fireEvent.pointerDown(messagesContainer);
    act(() => {
      vi.runAllTimers();
    });

    // Then
    expect(document.activeElement).not.toBe(textarea);
    expect(messagesContainer.scrollTop).toBe(200);

    // When: rifocalizza il compositore, riscrolla in alto, apre menu mobile via long-press e chiude sul backdrop
    class TouchPointerEvent extends MouseEvent {
      readonly pointerId: number;
      readonly pointerType: string;
      readonly isPrimary: boolean;
      constructor(
        type: string,
        init: MouseEventInit & {
          pointerId?: number;
          pointerType?: string;
          isPrimary?: boolean;
        } = {},
      ) {
        super(type, init);
        this.pointerId = init.pointerId ?? 1;
        this.pointerType = init.pointerType ?? 'mouse';
        this.isPrimary = init.isPrimary ?? true;
      }
    }
    vi.stubGlobal('PointerEvent', TouchPointerEvent);
    act(() => {
      textarea.focus();
      vi.runAllTimers();
    });
    messagesContainer.scrollTop = 200;
    const bubbleArticle = document.querySelector(
      '[data-message-id="msg-scroll-1"]',
    ) as HTMLElement;
    fireEvent.pointerDown(bubbleArticle, {
      pointerId: 11,
      pointerType: 'touch',
      clientX: 80,
      clientY: 120,
    });
    act(() => {
      vi.advanceTimersByTime(420);
    });
    const mobileBackdrop = document.querySelector(
      '.message-context-backdrop.mobile',
    ) as HTMLElement;
    expect(mobileBackdrop).not.toBeNull();
    fireEvent.pointerUp(bubbleArticle, {
      pointerId: 11,
      pointerType: 'touch',
    });
    fireEvent.pointerDown(mobileBackdrop, {
      pointerId: 12,
      pointerType: 'touch',
    });
    fireEvent.click(mobileBackdrop);
    act(() => {
      vi.runAllTimers();
    });

    // Then
    expect(
      document.querySelector('.message-context-backdrop.mobile'),
    ).toBeNull();
    expect(document.activeElement).not.toBe(textarea);
    expect(messagesContainer.scrollTop).toBe(200);
  });

  it('non attribuisce a "Tu" una citazione con senderId sconosciuto o spoofato nella chat 1-a-1', () => {
    // Given
    const spoofedId = parseTacitusId('3H3EY-7Q286-1QK7F-R48V1-R05ZKD');
    const { store } = renderConversation({
      relayOnline: true,
      contactOnline: true,
      offlineCapable: true,
      ready: true,
      withLocalIdentity: true,
    });
    act(() => {
      store.dispatch(
        conversazioniCaricate({
          perContatto: {
            [bobId]: {
              tacitusId: bobId,
              bozza: '',
              nonLetti: 0,
              messaggi: [
                {
                  id: 'msg-from-bob',
                  direzione: 'ricevuto',
                  testo: 'Originale di Bob',
                  creatoIl: 1000,
                },
                {
                  id: 'msg-from-alice',
                  direzione: 'inviato',
                  testo: 'Originale mio',
                  creatoIl: 2000,
                },
                {
                  id: 'msg-spoof-bob',
                  direzione: 'ricevuto',
                  testo: 'Replica su Bob con senderId estraneo',
                  creatoIl: 3000,
                  rispostaA: {
                    messageId: 'msg-from-bob',
                    senderId: spoofedId,
                    excerpt: 'Originale di Bob',
                  },
                },
                {
                  id: 'msg-spoof-missing',
                  direzione: 'ricevuto',
                  testo: 'Replica su target mancante con senderId estraneo',
                  creatoIl: 4000,
                  rispostaA: {
                    messageId: 'missing-id',
                    senderId: spoofedId,
                    excerpt: 'Testo citato',
                  },
                },
                {
                  id: 'msg-spoof-alice',
                  direzione: 'ricevuto',
                  testo: 'Replica su mio messaggio con senderId estraneo',
                  creatoIl: 5000,
                  rispostaA: {
                    messageId: 'msg-from-alice',
                    senderId: spoofedId,
                    excerpt: 'Originale mio',
                  },
                },
              ],
            },
          },
        }),
      );
      store.dispatch(conversazioneSelezionata(bobId));
    });

    // When
    const quotes = Array.from(
      document.querySelectorAll('.reply-quote .reply-quote-author'),
    ).map(node => node.textContent);

    // Then: usa direzione locale o fallback 'Contatto', mai 'Tu' per senderId ignoto su target ricevuto/assente
    expect(quotes).toEqual(['bob', 'Contatto', 'Tu']);
  });

  it('apre Impostazioni del contatto cliccando sia il nome del contatto nell’intestazione sia il pulsante 3 puntini', async () => {
    // Given
    const { container } = renderConversation({
      relayOnline: true,
      contactOnline: true,
      offlineCapable: true,
      ready: true,
    });
    expect(container.querySelector('h2.group-title-heading')).not.toBeNull();

    // When: click sul nome del Contatto
    fireEvent.click(screen.getByRole('button', { name: 'bob' }));

    // Then
    expect(await screen.findByRole('dialog')).toBeDefined();
    expect(screen.getByText('Impostazioni del contatto')).toBeDefined();

    // When: chiude e clicca i 3 puntini
    fireEvent.click(screen.getAllByRole('button', { name: 'Chiudi' }).at(-1)!);
    expect(screen.queryByRole('dialog')).toBeNull();

    fireEvent.click(
      screen.getByRole('button', { name: 'Impostazioni del contatto' }),
    );

    // Then
    expect(await screen.findByRole('dialog')).toBeDefined();
    expect(screen.getByText('Impostazioni del contatto')).toBeDefined();
  });

  it('mantiene lo scroll fermo quando scrollato in alto, impila NewMessagesButton sotto UnreadReactionButton e scorre in fondo al click o invio proprio', () => {
    // Given
    const { container, store } = renderConversation({
      relayOnline: true,
      contactOnline: true,
      offlineCapable: true,
      ready: true,
      withLocalIdentity: true,
    });
    act(() => {
      store.dispatch(
        conversazioniCaricate({
          perContatto: {
            [bobId]: {
              tacitusId: bobId,
              bozza: '',
              nonLetti: 0,
              reazioniNonLette: ['msg-1'],
              messaggi: [
                {
                  id: 'msg-1',
                  direzione: 'inviato',
                  testo: 'Primo messaggio',
                  creatoIl: 1000,
                  reazioni: { [bobId]: '❤️' },
                },
              ],
            },
          },
        }),
      );
      store.dispatch(conversazioneSelezionata(bobId));
    });
    const messagesBox = container.querySelector('.messages') as HTMLDivElement;
    Object.defineProperty(messagesBox, 'clientHeight', {
      configurable: true,
      value: 500,
    });
    Object.defineProperty(messagesBox, 'scrollHeight', {
      configurable: true,
      value: 1000,
    });
    messagesBox.scrollTop = 100;
    fireEvent.scroll(messagesBox);

    // When: arriva un messaggio in ingresso mentre l'utente è scrollato in alto
    Object.defineProperty(messagesBox, 'scrollHeight', {
      configurable: true,
      value: 1120,
    });
    act(() => {
      store.dispatch(
        messaggioRicevuto({
          tacitusId: bobId,
          messaggio: {
            id: 'msg-2',
            direzione: 'ricevuto',
            testo: 'Nuovo messaggio in arrivo',
            creatoIl: 2000,
          },
        }),
      );
    });

    // Then: scrollTop non salta, e .chat-jump-stack impila UnreadReactionButton sopra NewMessagesButton
    expect(messagesBox.scrollTop).toBe(100);
    const jumpStack = container.querySelector('.chat-jump-stack')!;
    expect(jumpStack).not.toBeNull();
    const stackButtons = Array.from(jumpStack.querySelectorAll('button'));
    expect(
      stackButtons.map(button => button.getAttribute('aria-label')),
    ).toEqual(['Vai al messaggio con nuova reazione', 'Vai ai nuovi messaggi']);
    expect(stackButtons[1].textContent).toContain('1');

    // When: click su NewMessagesButton
    fireEvent.click(
      screen.getByRole('button', { name: 'Vai ai nuovi messaggi' }),
    );

    // Then: scorre in fondo e nasconde NewMessagesButton
    expect(messagesBox.scrollTop).toBe(1120);
    expect(
      screen.queryByRole('button', { name: 'Vai ai nuovi messaggi' }),
    ).toBeNull();

    // When: torna in alto, arriva un messaggio in ingresso e poi l'utente invia un proprio messaggio
    messagesBox.scrollTop = 100;
    fireEvent.scroll(messagesBox);
    Object.defineProperty(messagesBox, 'scrollHeight', {
      configurable: true,
      value: 1220,
    });
    act(() => {
      store.dispatch(
        messaggioRicevuto({
          tacitusId: bobId,
          messaggio: {
            id: 'msg-3',
            direzione: 'ricevuto',
            testo: 'Altro in ingresso',
            creatoIl: 3000,
          },
        }),
      );
    });
    expect(
      screen.getByRole('button', { name: 'Vai ai nuovi messaggi' }).textContent,
    ).toContain('1');

    Object.defineProperty(messagesBox, 'scrollHeight', {
      configurable: true,
      value: 1340,
    });
    act(() => {
      store.dispatch(
        messaggioInviato({
          tacitusId: bobId,
          messaggio: {
            id: 'msg-4',
            direzione: 'inviato',
            testo: 'Mio messaggio',
            creatoIl: 4000,
          },
        }),
      );
    });

    // Then: invio proprio scorre in fondo e azzera il contatore
    expect(messagesBox.scrollTop).toBe(1340);
    expect(
      screen.queryByRole('button', { name: 'Vai ai nuovi messaggi' }),
    ).toBeNull();
  });

  it('mostra nome locale, icona e riferimento originale nell’intestazione e usa il nome locale nelle citazioni di risposta', () => {
    // Given
    const { container, store } = renderConversation({
      relayOnline: true,
      contactOnline: true,
      offlineCapable: true,
      ready: true,
      withLocalIdentity: true,
    });
    act(() => {
      store.dispatch(
        contattoNicknameLocaleImpostato({
          tacitusId: bobId,
          nicknameLocale: 'Roberto lavoro',
        }),
      );
      store.dispatch(
        messaggioRicevuto({
          tacitusId: bobId,
          messaggio: {
            id: 'msg-bob-orig',
            direzione: 'ricevuto',
            testo: 'Ci sentiamo alle 15',
            creatoIl: 1000,
          },
        }),
      );
      store.dispatch(
        messaggioInviato({
          tacitusId: bobId,
          messaggio: {
            id: 'msg-alice-reply',
            direzione: 'inviato',
            testo: 'Perfetto!',
            creatoIl: 2000,
            rispostaA: {
              messageId: 'msg-bob-orig',
              senderId: bobId,
              excerpt: 'Ci sentiamo alle 15',
            },
          },
        }),
      );
    });

    // Then: intestazione con nome locale, avatar, icona e originale discreto
    const titleBar = container.querySelector('.conversation-title')!;
    expect(titleBar.querySelector('.avatar')?.textContent).toBe('R');
    const titleButton = screen.getByRole('button', { name: 'Roberto lavoro' });
    expect(titleButton.getAttribute('title')).toBe(
      'Impostazioni di Roberto lavoro (nickname originale: bob)',
    );
    expect(
      titleButton.querySelector('.conversation-title-name')?.textContent,
    ).toBe('Roberto lavoro');
    expect(titleButton.querySelector('.contact-renamed-icon')).not.toBeNull();
    expect(
      titleBar.querySelector('.contact-original-hint')?.textContent,
    ).toContain('originale: bob');

    // Then: la citazione di risposta usa il nome locale
    expect(
      container.querySelector('.reply-quote .reply-quote-author')?.textContent,
    ).toBe('Roberto lavoro');

    // When: apre il menu contestuale sul messaggio di Bob e clicca Rispondi
    const bobMessage = container.querySelector(
      '[data-message-id="msg-bob-orig"]',
    ) as HTMLElement;
    fireEvent.contextMenu(bobMessage, {
      clientX: 100,
      clientY: 120,
    });
    fireEvent.click(screen.getByRole('button', { name: 'Rispondi' }));

    // Then: il banner di risposta usa il nome locale
    expect(screen.getByText('Rispondi a Roberto lavoro')).toBeDefined();
  });
});

describe('Conversation render isolation', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  const renderConversationWithHistory = (count: number) => {
    const { store, ...view } = renderConversation({
      relayOnline: true,
      contactOnline: true,
      offlineCapable: true,
      ready: true,
      withLocalIdentity: true,
    });
    const messaggi = Array.from({ length: count }, (_, index) => ({
      id: `hist-${index}`,
      direzione: (index % 2 === 0 ? 'inviato' : 'ricevuto') as
        'inviato' | 'ricevuto',
      testo: `Messaggio storico ${index}`,
      creatoIl: 1_700_000_000_000 + index * 1000,
    }));
    act(() => {
      store.dispatch(
        conversazioniCaricate({
          perContatto: {
            [bobId]: {
              tacitusId: bobId,
              messaggi,
              bozza: '',
              nonLetti: 0,
            },
          },
        }),
      );
      store.dispatch(conversazioneSelezionata(bobId));
    });
    return { store, ...view };
  };

  it('non ri-renderizza la cronologia messaggi né ricalcola i selector della chat mentre si digita nel compositore', () => {
    // Given: una Conversazione con 20 messaggi alternati in cronologia
    const timeSpy = vi.spyOn(Date.prototype, 'toISOString');
    const { store } = renderConversationWithHistory(20);
    expect(timeSpy).toHaveBeenCalledTimes(20);

    const activeBefore = selectConversazioneAttiva(store.getState());
    const listBefore = selectElencoConversazioni(store.getState());
    timeSpy.mockClear();

    // When: l'utente digita 5 caratteri nel compositore
    const textarea = screen.getByLabelText('Messaggio') as HTMLTextAreaElement;
    for (const draft of ['c', 'ci', 'cia', 'ciao', 'ciao!']) {
      fireEvent.change(textarea, { target: { value: draft } });
    }

    // Then: la bozza si aggiorna nel compositore e in Redux, ma 0 messaggi vengono ri-renderizzati
    expect(textarea.value).toBe('ciao!');
    expect(store.getState().conversazioni.perContatto[bobId].bozza).toBe(
      'ciao!',
    );
    expect(timeSpy).toHaveBeenCalledTimes(0);
    expect(selectConversazioneAttiva(store.getState())).toBe(activeBefore);
    expect(selectElencoConversazioni(store.getState())).toBe(listBefore);
  });

  it('ri-renderizza soltanto il nuovo messaggio senza ri-renderizzare la cronologia esistente', () => {
    // Given: una Conversazione con 20 messaggi alternati (l'ultimo è ricevuto)
    const timeSpy = vi.spyOn(Date.prototype, 'toISOString');
    const { store } = renderConversationWithHistory(20);
    expect(timeSpy).toHaveBeenCalledTimes(20);
    timeSpy.mockClear();

    // When: arriva un nuovo messaggio con direzione diversa dall'ultimo
    act(() => {
      store.dispatch(
        messaggioInviato({
          tacitusId: bobId,
          messaggio: {
            id: 'hist-20',
            direzione: 'inviato',
            testo: 'Nuovo messaggio',
            creatoIl: 1_700_000_030_000,
          },
        }),
      );
    });

    // Then: soltanto il nuovo messaggio viene renderizzato
    expect(timeSpy).toHaveBeenCalledTimes(1);
  });

  it('mostra i messaggi di stato vuoto in sentence-case e usa contatto minuscolo a metà frase', () => {
    // Given: nessuna conversazione selezionata
    const store = createTestStore();
    store.dispatch(
      identitaLocaleDisponibile({ nickname: 'alice', tacitusId: aliceId }),
    );
    const { rerender } = render(
      <Provider store={store}>
        <Conversation />
      </Provider>,
    );

    // Then: stato vuoto senza maiuscole improprie
    expect(screen.getByText('Scegli una conversazione.')).toBeDefined();

    // When: apre una conversazione vuota con Bob
    act(() => {
      store.dispatch(
        contattoAssociato({
          tacitusId: bobId,
          nickname: 'bob',
          online: true,
          peerFeatures: ['reconnect_receipt'],
        }),
      );
      store.dispatch(conversazioneSelezionata(bobId));
    });
    rerender(
      <Provider store={store}>
        <Conversation />
      </Provider>,
    );

    // Then
    expect(screen.getByText('La conversazione è vuota.')).toBeDefined();
  });
});
