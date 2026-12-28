import { Profiler } from 'react';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Provider } from 'react-redux';
import {
  registerCallManager,
  unregisterCallManager,
} from '../../../application/hooks/useChiamate';
import {
  chiamataAltroDispositivoAggiornata,
  chiamataAvviata,
  chiamataInArrivoImpostata,
  erroreChiamataImpostato,
} from '../../../application/store/chiamateSlice';
import { conversazioneSelezionata } from '../../../application/store/conversazioniSlice';
import { dispositivoCollegatoAggiunto } from '../../../application/store/dispositiviSlice';
import { identitaLocaleDisponibile } from '../../../application/store/identitaLocaleSlice';
import {
  contattoAssociato,
  gruppoSelezionato,
  messaggiSalvatiSelezionati,
  relayConnesso,
} from '../../../application/store/eventi';
import { gruppoCreato } from '../../../application/store/gruppiSlice';
import { pannelloContattiAlternato } from '../../../application/store/navigazioneSlice';
import { contattoNicknameLocaleImpostato } from '../../../application/store/relazioniSlice';
import { createTestStore } from '../../../application/store/store';
import type { GroupId } from '../../../domain/gruppi';
import { parseTacitusId } from '../../../domain/tacitusId';
import type { CallCoordinator } from '../../../infrastructure/calls/callCoordinator';
import { SIDEBAR_WIDTH_KEY } from '../../../infrastructure/layout/sidebarWidth';
import AuthenticatedApplication from '../AuthenticatedApplication';

const aliceId = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');
const originalInnerWidth = Object.getOwnPropertyDescriptor(
  window,
  'innerWidth',
);
const originalInnerHeight = Object.getOwnPropertyDescriptor(
  window,
  'innerHeight',
);
const originalVisualViewport = Object.getOwnPropertyDescriptor(
  window,
  'visualViewport',
);

const restoreWindowProperty = (
  key: 'innerWidth' | 'innerHeight' | 'visualViewport',
  descriptor: PropertyDescriptor | undefined,
) => {
  if (descriptor) {
    Object.defineProperty(window, key, descriptor);
  } else {
    delete (window as unknown as Record<string, unknown>)[key];
  }
};

const renderShell = (viewportWidth = 1440) => {
  Object.defineProperty(window, 'innerWidth', {
    configurable: true,
    value: viewportWidth,
  });
  const store = createTestStore();
  store.dispatch(
    identitaLocaleDisponibile({ nickname: 'alice', tacitusId: aliceId }),
  );
  const view = render(
    <Provider store={store}>
      <AuthenticatedApplication />
    </Provider>,
  );
  return { store, ...view };
};

describe('shell autenticata e sidebar ridimensionabile', () => {
  let scrollToSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    const storage = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
      clear: () => storage.clear(),
    });
    scrollToSpy = vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
  });

  afterEach(() => {
    cleanup();
    unregisterCallManager();
    restoreWindowProperty('innerWidth', originalInnerWidth);
    restoreWindowProperty('innerHeight', originalInnerHeight);
    restoreWindowProperty('visualViewport', originalVisualViewport);
    document.documentElement.style.removeProperty('--viewport-height');
    document.documentElement.style.removeProperty('--viewport-top');
    delete document.documentElement.dataset.keyboardOpen;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('mostra la maniglia accessibile e applica la larghezza iniziale di 340px', () => {
    // Given / When
    const { container } = renderShell(1440);
    const shell = container.querySelector('.app-shell') as HTMLElement;
    const separator = screen.getByRole('separator', {
      name: 'Ridimensiona elenco conversazioni',
    });

    // Then
    expect(shell.style.getPropertyValue('--sidebar-width')).toBe('340px');
    expect(separator.getAttribute('aria-orientation')).toBe('vertical');
    expect(separator.getAttribute('tabindex')).toBe('0');
    expect(separator.getAttribute('aria-valuemin')).toBe('240');
    expect(separator.getAttribute('aria-valuemax')).toBe('520');
    expect(separator.getAttribute('aria-valuenow')).toBe('340');
  });

  it('aggiorna la larghezza in tempo reale durante il drag e la salva in localStorage', () => {
    // Given
    const { container } = renderShell(1440);
    const shell = container.querySelector('.app-shell') as HTMLElement;
    const separator = screen.getByRole('separator', {
      name: 'Ridimensiona elenco conversazioni',
    });
    const setPointerCapture = vi.fn();
    separator.setPointerCapture = setPointerCapture;

    // When
    fireEvent.pointerDown(separator, { pointerId: 1, clientX: 340, button: 0 });
    fireEvent.pointerMove(separator, { pointerId: 1, clientX: 430 });

    // Then
    expect(setPointerCapture).toHaveBeenCalledWith(1);
    expect(shell.style.getPropertyValue('--sidebar-width')).toBe('430px');
    expect(separator.getAttribute('aria-valuenow')).toBe('430');

    // When
    fireEvent.pointerMove(separator, { pointerId: 1, clientX: 700 });
    fireEvent.pointerUp(separator, { pointerId: 1 });

    // Then
    expect(shell.style.getPropertyValue('--sidebar-width')).toBe('520px');
    expect(localStorage.getItem(SIDEBAR_WIDTH_KEY)).toBe('520');
  });

  it('supporta doppio clic, frecce Sinistra/Destra e tasto Home', () => {
    // Given
    const { container } = renderShell(1440);
    const shell = container.querySelector('.app-shell') as HTMLElement;
    const separator = screen.getByRole('separator', {
      name: 'Ridimensiona elenco conversazioni',
    });

    // When: ArrowRight (+16px)
    fireEvent.keyDown(separator, { key: 'ArrowRight' });

    // Then
    expect(shell.style.getPropertyValue('--sidebar-width')).toBe('356px');
    expect(localStorage.getItem(SIDEBAR_WIDTH_KEY)).toBe('356');

    // When: ArrowLeft (-16px)
    fireEvent.keyDown(separator, { key: 'ArrowLeft' });
    fireEvent.keyDown(separator, { key: 'ArrowLeft' });

    // Then
    expect(shell.style.getPropertyValue('--sidebar-width')).toBe('324px');

    // When: Home
    fireEvent.keyDown(separator, { key: 'Home' });

    // Then
    expect(shell.style.getPropertyValue('--sidebar-width')).toBe('340px');
    expect(localStorage.getItem(SIDEBAR_WIDTH_KEY)).toBe('340');

    // When: doppio clic dopo un allargamento
    fireEvent.keyDown(separator, { key: 'ArrowRight' });
    expect(shell.style.getPropertyValue('--sidebar-width')).toBe('356px');
    fireEvent.doubleClick(separator);

    // Then
    expect(shell.style.getPropertyValue('--sidebar-width')).toBe('340px');
    expect(localStorage.getItem(SIDEBAR_WIDTH_KEY)).toBe('340');
  });

  it('ri-clampa la larghezza al ridimensionamento della finestra', () => {
    // Given
    localStorage.setItem(SIDEBAR_WIDTH_KEY, '500');
    const { container } = renderShell(1440);
    const shell = container.querySelector('.app-shell') as HTMLElement;
    expect(shell.style.getPropertyValue('--sidebar-width')).toBe('500px');

    // When
    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      value: 900,
    });
    fireEvent(window, new Event('resize'));

    // Then
    const separator = screen.getByRole('separator', {
      name: 'Ridimensiona elenco conversazioni',
    });
    expect(shell.style.getPropertyValue('--sidebar-width')).toBe('405px');
    expect(separator.getAttribute('aria-valuemax')).toBe('405');
    expect(separator.getAttribute('aria-valuenow')).toBe('405');
  });

  it('preserva la larghezza preferita quando montata su viewport stretto e poi allargata a desktop', () => {
    // Given: avvio su viewport mobile con preferenza desktop di default (340px)
    const { container } = renderShell(412);
    const shell = container.querySelector('.app-shell') as HTMLElement;
    expect(shell.style.getPropertyValue('--sidebar-width')).toBe('240px');

    // When: ridimensionamento della finestra a desktop
    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      value: 1280,
    });
    fireEvent(window, new Event('resize'));

    // Then: ritorna a 340px invece di restare bloccata a 240px
    expect(shell.style.getPropertyValue('--sidebar-width')).toBe('340px');
  });

  it('nasconde la maniglia quando la sidebar è collassata e preserva la larghezza alla riapertura', () => {
    // Given
    localStorage.setItem(SIDEBAR_WIDTH_KEY, '420');
    const { container, store } = renderShell(1440);
    const shell = container.querySelector('.app-shell') as HTMLElement;

    // When
    fireEvent.click(screen.getByRole('button', { name: 'Riduci contatti' }));

    // Then
    expect(store.getState().navigazione.contattiRidotti).toBe(true);
    expect(shell.classList.contains('sidebar-collapsed')).toBe(true);
    expect(
      screen.queryByRole('separator', {
        name: 'Ridimensiona elenco conversazioni',
      }),
    ).toBeNull();

    // When
    fireEvent.click(screen.getByRole('button', { name: 'Espandi contatti' }));

    // Then
    expect(
      screen.getByRole('separator', {
        name: 'Ridimensiona elenco conversazioni',
      }),
    ).toBeDefined();
    expect(shell.style.getPropertyValue('--sidebar-width')).toBe('420px');

    // Sanity check: direct store toggle also hides/shows
    store.dispatch(pannelloContattiAlternato());
  });

  it('apre un Gruppo e torna alla lista sia dal browser sia dalla freccia interna', async () => {
    // Given
    window.history.pushState({ elenco: true }, '');
    const groupId = '6M6H1-AT5B9-4TP0J-V7BX4-V382PG' as GroupId;
    const { container, store } = renderShell(390);
    const shell = container.querySelector('.app-shell') as HTMLElement;
    expect(shell.classList.contains('conversation-open')).toBe(false);

    // When
    act(() => {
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
            firma: 'sig-self',
          },
          membri: {
            [aliceId]: { tacitusId: aliceId, nickname: 'alice', epoca: 1 },
          },
          invitatiInAttesa: {},
          revoche: {},
          messaggi: [],
          bozza: '',
          nonLetti: 0,
        }),
      );
      store.dispatch(gruppoSelezionato(groupId));
    });

    // Then
    expect(shell.classList.contains('conversation-open')).toBe(true);
    expect(screen.getByRole('button', { name: 'Olivetti' })).toBeDefined();
    expect(
      screen.getByRole('button', { name: 'Impostazioni del gruppo' }),
    ).toBeDefined();

    // When
    window.history.back();

    // Then
    await waitFor(() => expect(window.history.state).toEqual({ elenco: true }));
    expect(store.getState().gruppi.idGruppoAttivo).toBeUndefined();
    expect(shell.classList.contains('conversation-open')).toBe(false);

    // When
    act(() => {
      store.dispatch(gruppoSelezionato(groupId));
    });
    fireEvent.click(
      screen.getByRole('button', { name: 'Torna alle conversazioni' }),
    );

    // Then
    await waitFor(() => expect(window.history.state).toEqual({ elenco: true }));
    expect(store.getState().gruppi.idGruppoAttivo).toBeUndefined();
    expect(shell.classList.contains('conversation-open')).toBe(false);
  });

  it('non imposta --viewport-height per piccoli scarti iOS PWA e ridimensiona solo a tastiera aperta', () => {
    // Given: viewport iOS standalone con visualViewport più basso di 59px (tastiera chiusa)
    let resizeHandler: (() => void) | undefined;
    const fakeViewport = {
      height: 793,
      offsetTop: 0,
      addEventListener: vi.fn((event: string, listener: () => void) => {
        if (event === 'resize') resizeHandler = listener;
      }),
      removeEventListener: vi.fn(),
    };
    Object.defineProperty(window, 'innerHeight', {
      configurable: true,
      value: 852,
    });
    Object.defineProperty(window, 'visualViewport', {
      configurable: true,
      value: fakeViewport,
    });

    // When
    renderShell(393);

    // Then: mantiene height 100% evitando la banda vuota inferiore
    expect(
      document.documentElement.style.getPropertyValue('--viewport-height'),
    ).toBe('');

    // When: si apre la tastiera virtuale (scarto > 100px)
    fakeViewport.height = 510;
    fakeViewport.offsetTop = 12;
    resizeHandler?.();

    // Then
    expect(
      document.documentElement.style.getPropertyValue('--viewport-height'),
    ).toBe('510px');
    expect(
      document.documentElement.style.getPropertyValue('--viewport-top'),
    ).toBe('12px');

    // When: la tastiera si richiude
    fakeViewport.height = 793;
    fakeViewport.offsetTop = 0;
    resizeHandler?.();

    // Then
    expect(
      document.documentElement.style.getPropertyValue('--viewport-height'),
    ).toBe('');
  });

  it('non imposta --viewport-height quando visualViewport.scale è diverso da 1 (pinch-zoom)', () => {
    // Given
    let resizeHandler: (() => void) | undefined;
    const fakeViewport = {
      height: 510,
      offsetTop: 20,
      scale: 1.25,
      addEventListener: vi.fn((event: string, listener: () => void) => {
        if (event === 'resize') resizeHandler = listener;
      }),
      removeEventListener: vi.fn(),
    };
    Object.defineProperty(window, 'innerHeight', {
      configurable: true,
      value: 852,
    });
    Object.defineProperty(window, 'visualViewport', {
      configurable: true,
      value: fakeViewport,
    });

    // When
    renderShell(393);
    resizeHandler?.();

    // Then
    expect(
      document.documentElement.style.getPropertyValue('--viewport-height'),
    ).toBe('');
    expect(
      document.documentElement.style.getPropertyValue('--viewport-top'),
    ).toBe('');
    expect(document.documentElement.dataset.keyboardOpen).toBeUndefined();
    expect(scrollToSpy).not.toHaveBeenCalled();
  });

  it('blocca gesturestart e gesturechange fuori da .photo-viewer ma li consente dentro .photo-viewer', () => {
    // Given: una Conversazione di Gruppo aperta con .messages visibile e un PhotoViewer montato nel portal
    const groupId = '6M6H1-AT5B9-4TP0J-V7BX4-V382PG' as GroupId;
    const { container, store } = renderShell(393);
    act(() => {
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
            firma: 'sig-self',
          },
          membri: {
            [aliceId]: { tacitusId: aliceId, nickname: 'alice', epoca: 1 },
          },
          invitatiInAttesa: {},
          revoche: {},
          messaggi: [],
          bozza: '',
          nonLetti: 0,
        }),
      );
      store.dispatch(gruppoSelezionato(groupId));
    });
    const messages = container.querySelector('.messages') as HTMLElement;
    expect(messages).not.toBeNull();
    const viewer = document.createElement('div');
    viewer.className = 'photo-viewer';
    const zoomImage = document.createElement('img');
    const viewerText = document.createTextNode('1 / 2');
    viewer.appendChild(zoomImage);
    viewer.appendChild(viewerText);
    document.body.appendChild(viewer);
    const outsideText = document.createTextNode('fuori');
    messages.appendChild(outsideText);

    try {
      // When: gesturestart su .messages e su un nodo Text fuori da .photo-viewer
      const outsideStart = new Event('gesturestart', {
        bubbles: true,
        cancelable: true,
      });
      messages.dispatchEvent(outsideStart);
      const outsideChange = new Event('gesturechange', {
        bubbles: true,
        cancelable: true,
      });
      messages.dispatchEvent(outsideChange);
      const outsideTextStart = new Event('gesturestart', {
        bubbles: true,
        cancelable: true,
      });
      outsideText.dispatchEvent(outsideTextStart);

      // Then
      expect(outsideStart.defaultPrevented).toBe(true);
      expect(outsideChange.defaultPrevented).toBe(true);
      expect(outsideTextStart.defaultPrevented).toBe(true);

      // When: gesturestart e gesturechange dentro .photo-viewer (incluso nodo Text)
      const insideStart = new Event('gesturestart', {
        bubbles: true,
        cancelable: true,
      });
      zoomImage.dispatchEvent(insideStart);
      const insideChange = new Event('gesturechange', {
        bubbles: true,
        cancelable: true,
      });
      zoomImage.dispatchEvent(insideChange);
      const insideTextStart = new Event('gesturestart', {
        bubbles: true,
        cancelable: true,
      });
      viewerText.dispatchEvent(insideTextStart);

      // Then
      expect(insideStart.defaultPrevented).toBe(false);
      expect(insideChange.defaultPrevented).toBe(false);
      expect(insideTextStart.defaultPrevented).toBe(false);
    } finally {
      outsideText.remove();
      viewer.remove();
    }
  });

  it('imposta data-keyboard-open e resetta window.scrollTo(0, 0) a tastiera aperta, su scroll e alla chiusura/unmount', () => {
    // Given
    const listeners = new Map<string, () => void>();
    const fakeViewport = {
      height: 793,
      offsetTop: 0,
      scale: 1,
      addEventListener: vi.fn((event: string, listener: () => void) => {
        listeners.set(event, listener);
      }),
      removeEventListener: vi.fn(),
    };
    Object.defineProperty(window, 'innerHeight', {
      configurable: true,
      value: 852,
    });
    Object.defineProperty(window, 'visualViewport', {
      configurable: true,
      value: fakeViewport,
    });

    const { unmount } = renderShell(393);
    expect(document.documentElement.dataset.keyboardOpen).toBeUndefined();

    // When: tastiera virtuale aperta (scarto > 100px a scale 1)
    fakeViewport.height = 510;
    fakeViewport.offsetTop = 12;
    listeners.get('resize')?.();

    // Then
    expect(document.documentElement.dataset.keyboardOpen).toBe('true');
    expect(scrollToSpy).toHaveBeenCalledWith(0, 0);

    // When: visualViewport scorre mentre la tastiera è aperta
    scrollToSpy.mockClear();
    fakeViewport.offsetTop = 24;
    listeners.get('scroll')?.();

    // Then
    expect(scrollToSpy).toHaveBeenCalledWith(0, 0);

    // When: la tastiera si chiude
    scrollToSpy.mockClear();
    fakeViewport.height = 793;
    fakeViewport.offsetTop = 0;
    listeners.get('resize')?.();

    // Then
    expect(document.documentElement.dataset.keyboardOpen).toBeUndefined();
    expect(scrollToSpy).toHaveBeenCalledWith(0, 0);

    // When: smonta il componente mentre la tastiera era aperta
    fakeViewport.height = 510;
    listeners.get('resize')?.();
    expect(document.documentElement.dataset.keyboardOpen).toBe('true');
    unmount();

    // Then
    expect(document.documentElement.dataset.keyboardOpen).toBeUndefined();
  });

  it('resetta window.scrollTo(0, 0) su focusout su mobile ma non su desktop', () => {
    // Given: viewport mobile (<= 720px)
    const { container, unmount } = renderShell(393);
    const input = document.createElement('input');
    container.appendChild(input);

    // When
    fireEvent.focusOut(input);

    // Then
    expect(scrollToSpy).toHaveBeenCalledWith(0, 0);
    unmount();

    // Given: viewport desktop (> 720px)
    scrollToSpy.mockClear();
    const desktop = renderShell(1280);
    const desktopInput = document.createElement('input');
    desktop.container.appendChild(desktopInput);

    // When
    fireEvent.focusOut(desktopInput);

    // Then
    expect(scrollToSpy).not.toHaveBeenCalled();
  });

  it('sincronizza --viewport-top dopo window.scrollTo(0, 0) e segue l animazione tastiera iOS su focusin/focusout via rAF', () => {
    // Given: viewport mobile dove window.scrollTo(0, 0) azzera visualViewport.offsetTop come su iOS Safari
    const rafCallbacks: FrameRequestCallback[] = [];
    const rafSpy = vi
      .spyOn(window, 'requestAnimationFrame')
      .mockImplementation(callback => {
        rafCallbacks.push(callback);
        return rafCallbacks.length;
      });
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});

    const fakeViewport = {
      height: 852,
      offsetTop: 0,
      scale: 1,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    };
    scrollToSpy.mockImplementation(() => {
      fakeViewport.offsetTop = 0;
    });
    Object.defineProperty(window, 'innerHeight', {
      configurable: true,
      value: 852,
    });
    Object.defineProperty(window, 'visualViewport', {
      configurable: true,
      value: fakeViewport,
    });

    const { container, unmount } = renderShell(393);
    const textarea = document.createElement('textarea');
    container.appendChild(textarea);

    try {
      // When: la textarea riceve focus su mobile e iOS Safari sposta visualViewport nel frame successivo senza emettere scroll
      fireEvent.focusIn(textarea);
      fakeViewport.height = 470;
      fakeViewport.offsetTop = 340;
      const openTick = rafCallbacks.shift();
      openTick?.(performance.now());

      // Then: window.scrollTo(0, 0) eseguito PRIMA di scrivere --viewport-top evita il salto in alto del compositore
      expect(scrollToSpy).toHaveBeenCalledWith(0, 0);
      expect(
        document.documentElement.style.getPropertyValue('--viewport-height'),
      ).toBe('470px');
      expect(
        document.documentElement.style.getPropertyValue('--viewport-top'),
      ).toBe('0px');
      expect(document.documentElement.dataset.keyboardOpen).toBe('true');

      // When: la textarea perde focus e la tastiera si richiude durante l animazione senza un evento resize immediato
      fireEvent.focusOut(textarea);
      fakeViewport.height = 852;
      fakeViewport.offsetTop = 0;
      const closeTick = rafCallbacks.shift();
      closeTick?.(performance.now());

      // Then: --viewport-height e --viewport-top vengono ripuliti senza lasciare il vuoto nero inferiore
      expect(
        document.documentElement.style.getPropertyValue('--viewport-height'),
      ).toBe('');
      expect(
        document.documentElement.style.getPropertyValue('--viewport-top'),
      ).toBe('');
      expect(document.documentElement.dataset.keyboardOpen).toBeUndefined();
    } finally {
      rafSpy.mockRestore();
      unmount();
    }
  });

  it('aggiorna --sidebar-width e --swipe-offset-x/data-swiping direttamente sul DOM senza ri-render React ad ogni frame', () => {
    // Given: shell desktop montata dentro React Profiler per contare i ri-render
    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      value: 1440,
    });
    const store = createTestStore();
    store.dispatch(
      identitaLocaleDisponibile({ nickname: 'alice', tacitusId: aliceId }),
    );
    const onRender = vi.fn();
    const { container } = render(
      <Profiler id="auth-shell" onRender={onRender}>
        <Provider store={store}>
          <AuthenticatedApplication />
        </Provider>
      </Profiler>,
    );
    const shell = container.querySelector('.app-shell') as HTMLElement;
    const separator = screen.getByRole('separator', {
      name: 'Ridimensiona elenco conversazioni',
    });

    // When: drag della sidebar su più pointerMove
    fireEvent.pointerDown(separator, { pointerId: 1, clientX: 340, button: 0 });
    onRender.mockClear();
    fireEvent.pointerMove(separator, { pointerId: 1, clientX: 380 });
    fireEvent.pointerMove(separator, { pointerId: 1, clientX: 420 });
    fireEvent.pointerMove(separator, { pointerId: 1, clientX: 460 });

    // Then: ZERO ri-render React durante i pointerMove, ma DOM aggiornato subito
    expect(onRender).not.toHaveBeenCalled();
    expect(shell.style.getPropertyValue('--sidebar-width')).toBe('460px');
    expect(separator.getAttribute('aria-valuenow')).toBe('460');
    expect(localStorage.getItem(SIDEBAR_WIDTH_KEY)).toBeNull();

    // When: rilascia il puntatore -> committa lo stato e salva in localStorage
    fireEvent.pointerUp(separator, { pointerId: 1 });
    expect(localStorage.getItem(SIDEBAR_WIDTH_KEY)).toBe('460');

    // Given: passaggio a viewport mobile con un gruppo aperto per verificare data-swiping="true" e --swipe-offset-x
    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      value: 390,
    });
    const groupId = '6M6H1-AT5B9-4TP0J-V7BX4-V382PG' as GroupId;
    act(() => {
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
            firma: 'sig-self',
          },
          membri: {
            [aliceId]: { tacitusId: aliceId, nickname: 'alice', epoca: 1 },
          },
          invitatiInAttesa: {},
          revoche: {},
          messaggi: [],
          bozza: '',
          nonLetti: 0,
        }),
      );
      store.dispatch(gruppoSelezionato(groupId));
    });

    // When: swipe orizzontale parziale verso destra su più touchMove (sotto soglia di commit 45px)
    expect(shell.dataset.swiping).toBeUndefined();
    onRender.mockClear();
    fireEvent.touchStart(shell, {
      touches: [{ clientX: 40, clientY: 200 }],
    });
    fireEvent.touchMove(shell, {
      touches: [{ clientX: 60, clientY: 201 }],
    });
    fireEvent.touchMove(shell, {
      touches: [{ clientX: 70, clientY: 202 }],
    });

    // Then: ZERO ri-render React durante touchMove, ma data-swiping="true" e --swipe-offset-x aggiornati sul DOM
    expect(onRender).not.toHaveBeenCalled();
    expect(shell.dataset.swiping).toBe('true');
    expect(shell.style.getPropertyValue('--swipe-offset-x')).toBe('15px');

    // When: rilascia lo swipe senza superare la soglia di chiusura
    fireEvent.touchEnd(shell, {
      changedTouches: [{ clientX: 70, clientY: 202 }],
    });

    // Then: ripulisce data-swiping e --swipe-offset-x senza ri-render inutili
    expect(onRender).not.toHaveBeenCalled();
    expect(shell.dataset.swiping).toBeUndefined();
    expect(shell.style.getPropertyValue('--swipe-offset-x')).toBe('');
  });

  it('mostra IncomingCallBanner a livello shell con nome visualizzato del contatto e collega Accetta, Video e Rifiuta', async () => {
    // Given: un contatto rinominato localmente e un CallManager mock registrato
    const bobId = parseTacitusId('3G3DX-6P175-0PJ6E-Q37T0-Q94YJC');
    const accettaChiamataInArrivo = vi.fn(async () => true);
    const rifiutaChiamataInArrivo = vi.fn();
    const mockManager = {
      accettaChiamataInArrivo,
      rifiutaChiamataInArrivo,
      alternaMicrofono: vi.fn(async () => undefined),
      alternaWebcam: vi.fn(async () => undefined),
      terminaChiamata: vi.fn(),
      subscribeStreams: () => () => {},
      getStreamsVersion: () => 0,
      getLocalStream: () => undefined,
      getRemoteStream: () => undefined,
    } as unknown as CallCoordinator;
    registerCallManager(mockManager);

    const { store } = renderShell(1440);
    expect(
      screen.queryByRole('alertdialog', { name: 'Chiamata in arrivo' }),
    ).toBeNull();

    // When: arriva una chiamata video da Bob
    act(() => {
      store.dispatch(
        contattoAssociato({ tacitusId: bobId, nickname: 'bob', online: true }),
      );
      store.dispatch(
        contattoNicknameLocaleImpostato({
          tacitusId: bobId,
          nicknameLocale: 'Roberto Ufficio',
        }),
      );
      store.dispatch(
        chiamataInArrivoImpostata({
          callId: 'call-in-1',
          fromId: bobId,
          video: true,
          body: 'enc-offer',
          ricevutaIl: 1_000,
        }),
      );
    });

    // Then: mostra il banner globale con nome locale risolto via nomeVisualizzatoContatto
    const banner = screen.getByRole('alertdialog', {
      name: 'Chiamata in arrivo',
    });
    expect(banner.textContent).toContain('Roberto Ufficio');
    expect(banner.textContent).toContain('Chiamata video in arrivo');

    // When: clicca Rifiuta, Accetta videochiamata (pulsante primario video) e Solo audio
    fireEvent.click(screen.getByRole('button', { name: 'Rifiuta' }));
    expect(rifiutaChiamataInArrivo).toHaveBeenCalledTimes(1);

    await act(async () => {
      fireEvent.click(
        screen.getByRole('button', { name: 'Accetta videochiamata' }),
      );
      await Promise.resolve();
    });
    expect(accettaChiamataInArrivo).toHaveBeenCalledWith({ video: true });
    expect(store.getState().conversazioni.idConversazioneAttiva).toBe(bobId);

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Solo audio' }));
      await Promise.resolve();
    });
    expect(accettaChiamataInArrivo).toHaveBeenCalledWith({ video: false });
  });

  it('mostra MiniCallBar solo fuori dalla chat della chiamata attiva, naviga indietro su Torna alla chiamata e collega mute, video e hangup', () => {
    // Given: chiamata di gruppo attiva e una conversazione diversa aperta su mobile
    const bobId = parseTacitusId('3G3DX-6P175-0PJ6E-Q37T0-Q94YJC');
    const groupId = '6M6H1-AT5B9-4TP0J-V7BX4-V382PG' as GroupId;
    const alternaMicrofono = vi.fn(async () => undefined);
    const alternaWebcam = vi.fn(async () => undefined);
    const terminaChiamata = vi.fn();
    const mockManager = {
      alternaMicrofono,
      alternaWebcam,
      terminaChiamata,
      subscribeStreams: () => () => {},
      getStreamsVersion: () => 0,
      getLocalStream: () => undefined,
      getRemoteStream: () => undefined,
    } as unknown as CallCoordinator;
    registerCallManager(mockManager);

    const { container, store } = renderShell(390);
    const shell = container.querySelector('.app-shell') as HTMLElement;

    act(() => {
      store.dispatch(
        contattoAssociato({ tacitusId: bobId, nickname: 'Bob', online: true }),
      );
      store.dispatch(
        gruppoCreato({
          groupId,
          nome: 'Sala Vocale',
          creatoreId: aliceId,
          stato: 'attivo',
          epocaCorrente: 1,
          certificatoMembro: {
            creatoreNickname: 'alice',
            creatorePublicKey: 'pk-alice',
            epoca: 1,
            firma: 'sig-self',
          },
          membri: {
            [aliceId]: { tacitusId: aliceId, nickname: 'alice', epoca: 1 },
          },
          invitatiInAttesa: {},
          revoche: {},
          messaggi: [],
          bozza: '',
          nonLetti: 0,
        }),
      );
      store.dispatch(
        chiamataAvviata({
          callId: 'group-call-1',
          scopeKind: 'gruppo',
          scopeId: groupId,
          stato: 'attiva',
          videoLocale: false,
          audioMuto: false,
          parlandoLocale: false,
          modalitaE2ee: 'sframe-dtls',
          epocaChiave: 0,
          iniziataIl: 1_000,
          connessaIl: 1_000,
          partecipanti: {},
          vistaEspansaMobile: false,
        }),
      );
      store.dispatch(gruppoSelezionato(groupId));
    });

    // Then: nella chat del gruppo in chiamata MiniCallBar NON appare
    expect(
      screen.queryByRole('region', { name: /Chiamata attiva con Sala Vocale/ }),
    ).toBeNull();

    // When: l'utente si sposta su Messaggi salvati (o torna alla sidebar mobile)
    act(() => {
      store.dispatch(messaggiSalvatiSelezionati(true));
    });

    // Then: MiniCallBar appare con titolo gruppo e controlli collegati
    expect(
      screen.getByRole('region', { name: 'Chiamata attiva con Sala Vocale' }),
    ).toBeDefined();
    fireEvent.click(
      screen.getByRole('button', { name: 'Disattiva microfono' }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Attiva fotocamera' }));
    fireEvent.click(screen.getByRole('button', { name: 'Termina chiamata' }));
    expect(alternaMicrofono).toHaveBeenCalledTimes(1);
    expect(alternaWebcam).toHaveBeenCalledTimes(1);
    expect(terminaChiamata).toHaveBeenCalledWith('hangup');

    // When: chiude la chat su mobile (sidebar visibile) e clicca Torna alla chiamata
    act(() => {
      store.dispatch(messaggiSalvatiSelezionati(false));
    });
    expect(shell.classList.contains('conversation-open')).toBe(false);
    fireEvent.click(
      screen.getByRole('button', { name: 'Torna alla chiamata: Sala Vocale' }),
    );

    // Then: seleziona il gruppo in chiamata, chiude la sidebar mobile e nasconde MiniCallBar
    expect(store.getState().gruppi.idGruppoAttivo).toBe(groupId);
    expect(shell.classList.contains('conversation-open')).toBe(true);
    expect(
      screen.queryByRole('region', { name: 'Chiamata attiva con Sala Vocale' }),
    ).toBeNull();

    // When: c'è una chiamata 1:1 con Bob ma l'utente guarda il gruppo
    act(() => {
      store.dispatch(
        chiamataAvviata({
          callId: 'direct-call-1',
          scopeKind: 'contatto',
          scopeId: bobId,
          stato: 'attiva',
          videoLocale: false,
          audioMuto: false,
          parlandoLocale: false,
          modalitaE2ee: 'sframe-dtls',
          epocaChiave: 0,
          iniziataIl: 2_000,
          connessaIl: 2_000,
          partecipanti: {},
          vistaEspansaMobile: false,
        }),
      );
    });
    expect(
      screen.getByRole('region', { name: 'Chiamata attiva con Bob' }),
    ).toBeDefined();

    // When: clicca Torna alla chiamata
    fireEvent.click(
      screen.getByRole('button', { name: 'Torna alla chiamata: Bob' }),
    );

    // Then: apre la conversazione di Bob e nasconde MiniCallBar
    expect(store.getState().conversazioni.idConversazioneAttiva).toBe(bobId);
    expect(
      screen.queryByRole('region', { name: 'Chiamata attiva con Bob' }),
    ).toBeNull();

    // Sanity check: tornando su un'altra chat ricompare
    act(() => {
      store.dispatch(conversazioneSelezionata(undefined));
    });
    expect(
      screen.getByRole('region', { name: 'Chiamata attiva con Bob' }),
    ).toBeDefined();
  });

  it('mantiene vivo l audio remoto tramite CallAudioHost anche navigando fuori dalla chat in chiamata (Messaggi salvati / sidebar mobile)', () => {
    // Given: una chiamata 1:1 attiva con Bob che ha un stream audio remoto
    const bobId = parseTacitusId('3G3DX-6P175-0PJ6E-Q37T0-Q94YJC');
    const bobKey = `${bobId}:dev-bob`;
    const remoteStream = {
      id: 'remote-bob-audio',
      active: true,
      getTracks: () => [{ kind: 'audio', readyState: 'live', enabled: true }],
      getAudioTracks: () => [
        { kind: 'audio', readyState: 'live', enabled: true },
      ],
      getVideoTracks: () => [],
    } as unknown as MediaStream;
    const playSpy = vi
      .spyOn(HTMLMediaElement.prototype, 'play')
      .mockResolvedValue(undefined);
    const mockManager = {
      alternaMicrofono: vi.fn(async () => undefined),
      alternaWebcam: vi.fn(async () => undefined),
      terminaChiamata: vi.fn(),
      subscribeStreams: () => () => {},
      getStreamsVersion: () => 1,
      getLocalStream: () => undefined,
      getRemoteStream: (key: string) =>
        key === bobKey ? remoteStream : undefined,
    } as unknown as CallCoordinator;
    registerCallManager(mockManager);

    const { container, store } = renderShell(390);
    act(() => {
      store.dispatch(
        contattoAssociato({ tacitusId: bobId, nickname: 'Bob', online: true }),
      );
      store.dispatch(
        chiamataAvviata({
          callId: 'call-persist-audio',
          scopeKind: 'contatto',
          scopeId: bobId,
          stato: 'attiva',
          videoLocale: false,
          audioMuto: false,
          parlandoLocale: false,
          modalitaE2ee: 'sframe-dtls',
          epocaChiave: 0,
          iniziataIl: 1_000,
          connessaIl: 1_000,
          partecipanti: {
            [bobKey]: {
              chiave: bobKey,
              tacitusId: bobId,
              deviceId: 'dev-bob',
              video: false,
              audioMuto: false,
              parlando: false,
              connesso: true,
            },
          },
          vistaEspansaMobile: false,
        }),
      );
      store.dispatch(conversazioneSelezionata(bobId));
    });

    // Then: esattamente UN <audio> remoto montato anche con CallStage aperto (zero duplicati)
    expect(container.querySelectorAll('audio.call-remote-audio')).toHaveLength(
      1,
    );

    // When: naviga su Messaggi salvati (CallStage viene smontato, compare MiniCallBar)
    act(() => {
      store.dispatch(messaggiSalvatiSelezionati(true));
    });

    // Then: l'elemento <audio> remoto resta montato con lo stesso MediaStream
    expect(container.querySelector('.call-stage')).toBeNull();
    const audios = container.querySelectorAll('audio.call-remote-audio');
    expect(audios).toHaveLength(1);
    expect((audios[0] as HTMLAudioElement).srcObject).toBe(remoteStream);
    expect(playSpy).toHaveBeenCalled();

    // When: torna alla sidebar mobile chiudendo la chat
    act(() => {
      store.dispatch(messaggiSalvatiSelezionati(false));
    });
    expect(container.querySelectorAll('audio.call-remote-audio')).toHaveLength(
      1,
    );
  });

  it('inoltra erroreChiamata una sola volta nel toast Feedback e lo azzera nello slice chiamate anche fuori dalle chat', () => {
    // Given: shell autenticata senza conversazioni aperte
    const { store } = renderShell(1440);
    expect(screen.queryByRole('alert')).toBeNull();

    // When: lo slice chiamate registra un errore di permesso microfono
    act(() => {
      store.dispatch(erroreChiamataImpostato('Permesso microfono negato.'));
    });

    // Then: Feedback mostra l'errore esattamente una volta e erroreChiamata viene ripulito
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('Permesso microfono negato.');
    expect(store.getState().feedback.errore).toBe('Permesso microfono negato.');
    expect(store.getState().feedback.erroreSequenza).toBe(1);
    expect(store.getState().chiamate.erroreChiamata).toBeUndefined();
  });

  it('mostra SiblingCallBanner globale in cima alla shell fuori dalla chat della chiamata gemella e naviga nella chat al trasferimento', async () => {
    // Given: chiamata attiva su altro dispositivo "Portatile" con Bob mentre l'utente guarda Messaggi salvati
    const bobId = parseTacitusId('3G3DX-6P175-0PJ6E-Q37T0-Q94YJC');
    const uniscitiChiamataAltroDispositivo = vi.fn(async () => true);
    registerCallManager({
      uniscitiChiamataAltroDispositivo,
      alternaMicrofono: vi.fn(async () => undefined),
      alternaWebcam: vi.fn(async () => undefined),
      terminaChiamata: vi.fn(),
      subscribeStreams: () => () => {},
      getStreamsVersion: () => 0,
      getLocalStream: () => undefined,
      getRemoteStream: () => undefined,
    } as unknown as CallCoordinator);

    const { store } = renderShell(1440);
    act(() => {
      store.dispatch(relayConnesso());
      store.dispatch(
        contattoAssociato({ tacitusId: bobId, nickname: 'Bob', online: true }),
      );
      store.dispatch(
        dispositivoCollegatoAggiunto({
          deviceId: 'dev-laptop',
          label: 'Portatile',
          devicePublicKey: 'pk-laptop',
          epoch: 1,
          online: true,
        }),
      );
      store.dispatch(
        chiamataAltroDispositivoAggiornata({
          ownerDeviceId: 'dev-laptop',
          callId: 'call-global-sibling',
          scopeKind: 'contatto',
          scopeId: bobId,
          videoActive: false,
          iniziataIl: 1_000,
        }),
      );
      store.dispatch(messaggiSalvatiSelezionati(true));
    });

    // Then: il banner globale appare con nome dispositivo e nome contatto
    const globalBanner = screen.getByRole('region', {
      name: 'Chiamata attiva su Portatile con Bob',
    });
    expect(globalBanner.className).toContain('is-global');
    expect(globalBanner.textContent).toContain(
      'Chiamata attiva su Portatile · Bob',
    );

    // When: clicca Trasferisci su questo dispositivo
    await act(async () => {
      fireEvent.click(
        screen.getByRole('button', {
          name: 'Trasferisci su questo dispositivo',
        }),
      );
      await Promise.resolve();
    });

    // Then: chiama il trasferimento e naviga automaticamente nella conversazione di Bob (nascondendo il banner globale duplicato)
    expect(uniscitiChiamataAltroDispositivo).toHaveBeenCalledWith(
      'dev-laptop',
      'transfer',
    );
    expect(store.getState().conversazioni.idConversazioneAttiva).toBe(bobId);
    expect(
      screen.queryByRole('region', {
        name: 'Chiamata attiva su Portatile con Bob',
      }),
    ).toBeNull();
  });

  it('sospende il timer di blocco automatico mentre una chiamata è attiva', () => {
    // Given: App Lock con autoLockMinutes = 1 e una chiamata 1:1 attiva
    vi.useFakeTimers();
    try {
      const bobId = parseTacitusId('3G3DX-6P175-0PJ6E-Q37T0-Q94YJC');
      const store = createTestStore();
      store.dispatch(
        identitaLocaleDisponibile({
          nickname: 'alice',
          tacitusId: aliceId,
          appLockAttivo: true,
          autoLockMinutes: 1,
        }),
      );
      store.dispatch(
        chiamataAvviata({
          callId: 'active-call-autolock',
          scopeKind: 'contatto',
          scopeId: bobId,
          stato: 'attiva',
          videoLocale: false,
          audioMuto: false,
          parlandoLocale: false,
          modalitaE2ee: 'sframe-dtls',
          epocaChiave: 0,
          iniziataIl: 1_000,
          connessaIl: 1_000,
          partecipanti: {},
          vistaEspansaMobile: false,
        }),
      );
      render(
        <Provider store={store}>
          <AuthenticatedApplication />
        </Provider>,
      );

      // When: trascorrono 5 minuti di inattività durante la chiamata attiva
      act(() => {
        vi.advanceTimersByTime(5 * 60_000);
      });

      // Then: l'app NON viene bloccata automaticamente durante la chiamata
      expect(store.getState().identitaLocale.stato).toBe('pronta');
    } finally {
      vi.useRealTimers();
    }
  });

  it('ignora lo swipe mobile di navigazione quando il tocco parte da player vocale, controlli mic/registrazione o call spotlight', () => {
    // Given: viewport mobile con Messaggi salvati aperti
    const { container, store } = renderShell(390);
    act(() => {
      store.dispatch(messaggiSalvatiSelezionati(true));
    });
    const shell = container.querySelector('main.app-shell') as HTMLElement;
    expect(shell.classList.contains('conversation-open')).toBe(true);

    const ignoredClasses = [
      'voice-player-waveform',
      'voice-mic-control',
      'voice-recorder-bar',
      'call-spotlight-strip',
    ];

    for (const className of ignoredClasses) {
      // When: un elemento con la classe ignorata riceve uno swipe orizzontale verso destra
      const target = document.createElement('div');
      target.className = className;
      shell.appendChild(target);
      fireEvent.touchStart(target, {
        touches: [{ clientX: 20, clientY: 200 }],
      });
      fireEvent.touchMove(target, {
        touches: [{ clientX: 140, clientY: 202 }],
      });
      fireEvent.touchEnd(target, {
        changedTouches: [{ clientX: 140, clientY: 202 }],
      });
      shell.removeChild(target);

      // Then: la chat resta aperta e nessuno swipe visuale viene attivato
      expect(store.getState().messaggiSalvati.aperta).toBe(true);
      expect(shell.dataset.swiping).toBeUndefined();
    }
  });
});
