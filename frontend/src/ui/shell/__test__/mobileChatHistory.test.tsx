import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { Provider } from 'react-redux';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  contattoAssociato,
  messaggiSalvatiSelezionati,
} from '../../../application/store/eventi';
import { identitaLocaleDisponibile } from '../../../application/store/identitaLocaleSlice';
import { createTestStore } from '../../../application/store/store';
import { parseTacitusId } from '../../../domain/tacitusId';
import AuthenticatedApplication from '../AuthenticatedApplication';

const aliceId = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');
const bobId = parseTacitusId('3G3DX-6P175-0PJ6E-Q37T0-Q94YJC');

const renderShell = (width = 390) => {
  vi.stubGlobal('innerWidth', width);
  const store = createTestStore();
  store.dispatch(
    identitaLocaleDisponibile({ nickname: 'alice', tacitusId: aliceId }),
  );
  store.dispatch(
    contattoAssociato({ tacitusId: bobId, nickname: 'Bob', online: true }),
  );
  const view = render(
    <Provider store={store}>
      <AuthenticatedApplication />
    </Provider>,
    { reactStrictMode: true },
  );
  return { store, ...view };
};

const nextPopState = () =>
  new Promise<void>(resolve => {
    window.addEventListener('popstate', () => resolve(), { once: true });
  });

const navigateHistory = async (direction: 'back' | 'forward') => {
  await act(async () => {
    const navigated = nextPopState();
    window.history[direction]();
    await navigated;
  });
};

describe('cronologia del browser nella vista mobile', () => {
  beforeEach(() => {
    window.history.pushState({ pagina: 'precedente' }, '');
    window.history.pushState({ elenco: true }, '');
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    window.history.replaceState(null, '');
  });

  it('Indietro del browser torna dalla Conversazione all’elenco senza lasciare Tacitus', async () => {
    // Given
    const { container, store } = renderShell();
    fireEvent.click(screen.getByRole('button', { name: /^Bob,/ }));
    expect(container.querySelector('.conversation-open')).not.toBeNull();
    expect(JSON.stringify(window.history.state)).not.toContain(bobId);
    expect(window.location.href).not.toContain(bobId);

    // When
    await navigateHistory('back');

    // Then
    expect(window.history.state).toEqual({ elenco: true });
    expect(container.querySelector('.conversation-open')).toBeNull();
    expect(
      store.getState().conversazioni.idConversazioneAttiva,
    ).toBeUndefined();
    await navigateHistory('back');
    expect(window.history.state).toEqual({ pagina: 'precedente' });
  });

  it('Avanti riapre solo l’ultima chat dopo un cambio di Conversazione', async () => {
    // Given
    const { store } = renderShell();
    fireEvent.click(screen.getByRole('button', { name: /^Bob,/ }));
    act(() => {
      store.dispatch(messaggiSalvatiSelezionati(true));
    });

    // When
    await navigateHistory('back');
    expect(window.history.state).toEqual({ elenco: true });
    expect(store.getState().messaggiSalvati.aperta).toBe(false);
    await navigateHistory('forward');

    // Then
    expect(store.getState().messaggiSalvati.aperta).toBe(true);
    await navigateHistory('back');
    expect(window.history.state).toEqual({ elenco: true });
  });

  it('la freccia di Messaggi salvati ripristina la voce originale dell’elenco', async () => {
    // Given
    renderShell();
    fireEvent.click(screen.getByRole('button', { name: /^Messaggi salvati/ }));

    // When
    fireEvent.click(
      screen.getByRole('button', { name: 'Torna alle conversazioni' }),
    );

    // Then
    await waitFor(() => expect(window.history.state).toEqual({ elenco: true }));
  });

  it('mantiene aperta la chat riaperta prima del termine dello swipe di chiusura', async () => {
    // Given
    const { store } = renderShell();
    const saved = screen.getByRole('button', { name: /^Messaggi salvati/ });
    const shell = screen.getByRole('main');
    fireEvent.click(saved);

    // When
    const returned = nextPopState();
    fireEvent.touchStart(shell, { touches: [{ clientX: 20, clientY: 100 }] });
    fireEvent.touchEnd(shell, {
      changedTouches: [{ clientX: 140, clientY: 100 }],
    });
    fireEvent.click(saved);
    await act(async () => {
      await returned;
    });

    // Then
    expect(store.getState().messaggiSalvati.aperta).toBe(true);
    await navigateHistory('back');
    expect(store.getState().messaggiSalvati.aperta).toBe(false);
    expect(window.history.state).toEqual({ elenco: true });
  });

  it('mantiene la chat aperta e la cronologia originale passando a desktop', async () => {
    // Given
    const { store } = renderShell(721);
    fireEvent.click(screen.getByRole('button', { name: /^Messaggi salvati/ }));
    expect(window.history.state).toEqual({ elenco: true });

    // When
    vi.stubGlobal('innerWidth', 720);
    fireEvent(window, new Event('resize'));
    expect(window.history.state).not.toEqual({ elenco: true });
    vi.stubGlobal('innerWidth', 721);
    fireEvent(window, new Event('resize'));

    // Then
    await waitFor(() => expect(window.history.state).toEqual({ elenco: true }));
    expect(store.getState().messaggiSalvati.aperta).toBe(true);
  });
});
