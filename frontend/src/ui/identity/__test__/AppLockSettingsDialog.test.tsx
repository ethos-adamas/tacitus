import { cleanup, fireEvent, render, screen } from '@testing-library/react';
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

  it('valida AutoLockMinutes tramite allowlist esplicita ignorando valori fuori elenco', () => {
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
    expect(impostaAutoLockMock).toHaveBeenCalledTimes(1);
    expect(impostaAutoLockMock).toHaveBeenCalledWith(15);
  });
});
