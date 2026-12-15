import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from '@testing-library/react';
import { Provider } from 'react-redux';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as voiceMessagingModule from '../../../application/media/voiceMessaging';
import * as localIdentityModule from '../../../infrastructure/identity/identitaLocaleCorrente';
import type { LocalIdentity } from '../../../infrastructure/identity/localIdentityTypes';
import * as voiceRecorderModule from '../../../infrastructure/media/voiceRecorder';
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
    vi.restoreAllMocks();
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

    // When: doppio click sul testo della nota salvata
    fireEvent.doubleClick(screen.getByText(/Controlla/));

    // Then: imposta la risposta nei Messaggi salvati e mette a fuoco il compositore
    expect(screen.getByText('Rispondi a te stesso')).toBeDefined();
    expect(store.getState().messaggiSalvati.dati.rispostaInCorso).toEqual({
      messageId: store.getState().messaggiSalvati.dati.messaggi[0].id,
      senderId: aliceId,
      excerpt: 'Controlla https://tacitus.app domani',
    });
    expect(document.activeElement).toBe(composer);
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

  it('permette di fissare, ciclare a catena e rimuovere messaggi fissati in Messaggi salvati anche offline', () => {
    // Given: Messaggi salvati offline con due note salvate
    const store = createTestStore();
    store.dispatch(
      identitaLocaleDisponibile({ nickname: 'daniele', tacitusId: aliceId }),
    );
    store.dispatch(
      messaggiSalvatiCaricati({
        bozza: '',
        messaggi: [
          {
            id: 'sv-pin-1',
            direzione: 'inviato',
            testo: 'Prima nota fissata',
            creatoIl: 1_000,
          },
          {
            id: 'sv-pin-2',
            direzione: 'inviato',
            testo: 'Seconda nota fissata',
            creatoIl: 2_000,
          },
        ],
      }),
    );

    render(
      <Provider store={store}>
        <AuthenticatedApplication />
      </Provider>,
    );

    fireEvent.click(
      screen.getByRole('button', {
        name: 'Messaggi salvati (daniele), Offline',
      }),
    );

    // When: fissa entrambe le note dal menu contestuale (sempre abilitato anche offline)
    fireEvent.contextMenu(
      document.querySelector('[data-message-id="sv-pin-1"]') as HTMLElement,
      { clientX: 80, clientY: 80 },
    );
    fireEvent.click(screen.getByRole('button', { name: 'Fissa messaggio' }));

    fireEvent.contextMenu(
      document.querySelector('[data-message-id="sv-pin-2"]') as HTMLElement,
      { clientX: 80, clientY: 80 },
    );
    fireEvent.click(screen.getByRole('button', { name: 'Fissa messaggio' }));

    // Then: banner mostra #2/2 e cicla a #1/2 al click
    expect(screen.getByText('Messaggio fissato #2/2')).toBeDefined();
    fireEvent.click(
      document.querySelector('.pinned-banner-main') as HTMLButtonElement,
    );
    expect(screen.getByText('Messaggio fissato #1/2')).toBeDefined();

    // When: rimuove il messaggio corrente dal banner
    fireEvent.click(
      screen.getByRole('button', { name: 'Rimuovi messaggio fissato' }),
    );

    // Then: resta 1 solo messaggio fissato in stato Redux e nel banner
    expect(store.getState().messaggiSalvati.dati.messaggiFissati).toHaveLength(
      1,
    );
    expect(screen.getByText('Messaggio fissato')).toBeDefined();
  });

  it('permette di registrare un vocale offline nei Messaggi salvati e lo renderizza in MessageBubbleRow con VoiceMessagePlayer', async () => {
    // Given: Messaggi salvati offline con identità locale e sessione registrazione mockata
    const { store } = setupAuthenticatedApp();
    const fakeIdentity = {
      tacitusId: aliceId,
      nickname: 'daniele',
    } as LocalIdentity;
    vi.spyOn(localIdentityModule, 'leggiIdentitaLocale').mockReturnValue(
      fakeIdentity,
    );
    const savedVocale = {
      blobId: 'saved_offline_voice_blob_0123456',
      key: 'A'.repeat(43),
      iv: 'B'.repeat(16),
      sha256: 'C'.repeat(43),
      mimeType: 'audio/webm;codecs=opus',
      durationMs: 4_000,
      sizeBytes: 2_048,
      waveform: [15, 50, 85, 35],
    };
    const prepareSavedSpy = vi
      .spyOn(voiceMessagingModule, 'prepareSavedVoiceMessage')
      .mockResolvedValue(savedVocale);
    const loadVoiceSpy = vi
      .spyOn(voiceMessagingModule, 'loadAndDecryptVoiceMessage')
      .mockResolvedValue(new Uint8Array([1, 2, 3, 4]));
    const sampleClip: voiceRecorderModule.RecordedVoiceClip = {
      bytes: new Uint8Array([1, 2, 3, 4]),
      mimeType: 'audio/webm;codecs=opus',
      durationMs: 4_000,
      waveform: [15, 50, 85, 35],
    };
    vi.spyOn(
      voiceRecorderModule,
      'createVoiceRecordingSession',
    ).mockResolvedValue({
      stop: vi.fn().mockResolvedValue(sampleClip),
      cancel: vi.fn(),
    });
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:saved-voice-url');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);

    fireEvent.click(
      screen.getByRole('button', {
        name: 'Messaggi salvati (daniele), Offline',
      }),
    );

    // When: avvia registrazione bloccata da tastiera e clicca Invia
    await act(async () => {
      fireEvent.keyDown(
        screen.getByRole('button', { name: 'Registra messaggio vocale' }),
        { key: 'Enter' },
      );
    });
    await act(async () => {
      fireEvent.click(
        screen.getByRole('button', { name: 'Invia messaggio vocale' }),
      );
    });

    // Then: nota vocale salvata e renderizzata con VoiceMessagePlayer dentro MessageBubbleRow
    expect(prepareSavedSpy).toHaveBeenCalledWith(fakeIdentity, sampleClip);
    expect(store.getState().messaggiSalvati.dati.messaggi).toHaveLength(1);
    expect(store.getState().messaggiSalvati.dati.messaggi[0].vocale).toEqual(
      savedVocale,
    );
    const playButton = screen.getByRole('button', {
      name: 'Riproduci messaggio vocale',
    });
    const audio = document.querySelector('audio') as HTMLAudioElement;
    vi.spyOn(audio, 'play').mockResolvedValue(undefined);

    // When: clicca Play sulla bolla vocale -> decifra/carica via loadAndDecryptVoiceMessage
    await act(async () => {
      fireEvent.click(playButton);
    });

    // Then
    expect(loadVoiceSpy).toHaveBeenCalledWith(fakeIdentity, savedVocale);
  });
});
