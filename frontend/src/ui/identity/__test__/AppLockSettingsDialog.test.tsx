import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { Provider } from 'react-redux';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { identitaLocaleDisponibile } from '../../../application/store/identitaLocaleSlice';
import { createTestStore } from '../../../application/store/store';
import { parseTacitusId } from '../../../domain/tacitusId';
import AppLockSettingsDialog from '../AppLockSettingsDialog';

const { impostaAutoLockMock } = vi.hoisted(() => ({
  impostaAutoLockMock: vi.fn(async () => undefined),
}));

vi.mock('../../../application/hooks/useIdentitaLocale', () => ({
  useGestioneIdentitaLocale: () => ({
    attivaPasscode: vi.fn(async () => undefined),
    blocca: vi.fn(),
    cambiaPasscode: vi.fn(async () => undefined),
    disattivaPasscode: vi.fn(async () => undefined),
    impostaAutoLock: impostaAutoLockMock,
  }),
}));

const ALICE_ID = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');

describe('AppLockSettingsDialog', () => {
  afterEach(() => {
    cleanup();
    impostaAutoLockMock.mockClear();
  });

  it('valida AutoLockMinutes tramite allowlist esplicita ignorando valori fuori elenco', async () => {
    // Given: blocco con passcode già attivo su 5 minuti
    const store = createTestStore();
    store.dispatch(
      identitaLocaleDisponibile({
        nickname: 'alice',
        tacitusId: ALICE_ID,
        appLockAttivo: true,
        autoLockMinutes: 5,
      }),
    );
    render(
      <Provider store={store}>
        <AppLockSettingsDialog open onClose={vi.fn()} />
      </Provider>,
    );
    const select = screen.getByLabelText('Blocco automatico');

    // When: il controllo riceve valori non presenti nell'allowlist (es. '999', '', 'abc')
    fireEvent.change(select, { target: { value: '999' } });
    fireEvent.change(select, { target: { value: '' } });
    fireEvent.change(select, { target: { value: 'abc' } });

    // Then: impostaAutoLock non viene invocata con valori non validi
    expect(impostaAutoLockMock).not.toHaveBeenCalled();

    // When: il controllo riceve un valore valido dell'allowlist ('15')
    fireEvent.change(select, { target: { value: '15' } });

    // Then: impostaAutoLock viene invocata con 15
    await waitFor(() => {
      expect(impostaAutoLockMock).toHaveBeenCalledTimes(1);
      expect(impostaAutoLockMock).toHaveBeenCalledWith(15);
    });
  });

  it('mostra l errore nell UI senza unhandled rejection se impostaAutoLock fallisce su IndexedDB', async () => {
    // Given: blocco con passcode attivo e impostaAutoLock che rigetta con errore di salvataggio
    impostaAutoLockMock.mockRejectedValueOnce(
      new Error('Salvataggio configurazione blocco non riuscito.'),
    );
    const store = createTestStore();
    store.dispatch(
      identitaLocaleDisponibile({
        nickname: 'alice',
        tacitusId: ALICE_ID,
        appLockAttivo: true,
        autoLockMinutes: 5,
      }),
    );
    render(
      <Provider store={store}>
        <AppLockSettingsDialog open onClose={vi.fn()} />
      </Provider>,
    );
    const select = screen.getByLabelText('Blocco automatico');

    // When: l'utente cambia l'intervallo di blocco automatico
    fireEvent.change(select, { target: { value: '15' } });

    // Then: l'errore viene catturato e mostrato nell'alert
    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toBe(
        'Salvataggio configurazione blocco non riuscito.',
      );
    });
  });

  it('impedisce chiamate concorrenti a impostaAutoLock tramite stato busy', async () => {
    // Given: impostaAutoLock pendente che resta bloccata finché non viene risolta
    let resolveFirst: (() => void) | undefined;
    impostaAutoLockMock.mockImplementationOnce(
      () =>
        new Promise<undefined>(resolve => {
          resolveFirst = () => resolve(undefined);
        }),
    );
    const store = createTestStore();
    store.dispatch(
      identitaLocaleDisponibile({
        nickname: 'alice',
        tacitusId: ALICE_ID,
        appLockAttivo: true,
        autoLockMinutes: 5,
      }),
    );
    render(
      <Provider store={store}>
        <AppLockSettingsDialog open onClose={vi.fn()} />
      </Provider>,
    );
    const select = screen.getByLabelText(
      'Blocco automatico',
    ) as HTMLSelectElement;

    // When: due cambi ravvicinati mentre il primo salvataggio è ancora in corso
    fireEvent.change(select, { target: { value: '15' } });
    await waitFor(() => {
      expect(select.disabled).toBe(true);
    });
    fireEvent.change(select, { target: { value: '30' } });

    // Then: solo la prima chiamata parte e la seconda viene bloccata finché busy è true
    expect(impostaAutoLockMock).toHaveBeenCalledTimes(1);
    expect(impostaAutoLockMock).toHaveBeenCalledWith(15);

    // When: la prima richiesta si completa
    resolveFirst?.();
    await waitFor(() => {
      expect(select.disabled).toBe(false);
    });
  });
});
