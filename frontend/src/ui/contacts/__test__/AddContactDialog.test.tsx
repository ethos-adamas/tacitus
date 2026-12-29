import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useState } from 'react';
import { Provider } from 'react-redux';
import type { ConnessioneRelay } from '../../../application/store/connessioneRelaySlice';
import { createTestStore } from '../../../application/store/store';
import AddContactDialog from '../AddContactDialog';

const { creaIntento } = vi.hoisted(() => ({ creaIntento: vi.fn() }));
vi.mock('../../../application/hooks/useRelazioni', () => ({
  useRelazioni: () => ({ creaIntento }),
}));

afterEach(() => {
  cleanup();
  creaIntento.mockReset();
  vi.restoreAllMocks();
});

const renderDialog = ({
  connection = 'online',
  initialOpen = false,
  initialTacitusId,
  onClose = vi.fn(),
}: {
  connection?: ConnessioneRelay;
  initialOpen?: boolean;
  initialTacitusId?: string;
  onClose?: () => void;
} = {}) => {
  const store = createTestStore({ connessioneRelay: connection });
  const Harness = () => {
    const [open, setOpen] = useState(initialOpen);
    const close = () => {
      setOpen(false);
      onClose();
    };
    const openDialog = () => setOpen(true);
    return (
      <Provider store={store}>
        <AddContactDialog
          open={open}
          onClose={close}
          initialTacitusId={initialTacitusId}
          trigger={
            <button type="button" onClick={openDialog}>
              Apri
            </button>
          }
        />
      </Provider>
    );
  };
  return { ...render(<Harness />), store };
};

it('invia un Tacitus ID valido, mostra conferma in feedback.avviso e chiude la modale', async () => {
  // Given
  const onClose = vi.fn();
  const { store } = renderDialog({ onClose });
  fireEvent.click(screen.getByRole('button', { name: 'Apri' }));
  expect(
    screen.getByText('Inserisci un Tacitus ID o incolla un link di contatto.'),
  ).toBeDefined();
  expect(screen.queryByText(/offline|massimo 5 richieste/i)).toBeNull();
  const input = screen.getByRole('textbox', { name: 'Tacitus ID' });

  // When
  fireEvent.change(input, {
    target: { value: '2G2DX-6P175-0PJ6E-Q37T0-Q94YJC' },
  });
  fireEvent.submit(input.closest('form')!);

  // Then
  expect(creaIntento).toHaveBeenCalledWith('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');
  await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  expect(store.getState().feedback.avviso).toBe(
    'Richiesta di contatto inviata.',
  );
});

it('mantiene aperta la modale per un ID errato senza duplicare l’errore nel toast globale e svuota il campo alla riapertura', async () => {
  // Given
  creaIntento.mockImplementation(() => {
    throw new Error('Tacitus ID non valido.');
  });
  const { store } = renderDialog();
  fireEvent.click(screen.getByRole('button', { name: 'Apri' }));
  const input = screen.getByRole('textbox', { name: 'Tacitus ID' });

  // When
  fireEvent.change(input, { target: { value: 'errato' } });
  fireEvent.submit(input.closest('form')!);

  // Then: errore inline nella modale e nessun duplicato nel toast globale
  expect((await screen.findByRole('alert')).textContent).toContain(
    'Tacitus ID non valido.',
  );
  expect(store.getState().feedback.errore).toBeUndefined();
  expect(screen.getByRole('dialog')).toBeDefined();

  // When
  fireEvent.click(screen.getByRole('button', { name: 'Annulla' }));
  fireEvent.click(screen.getByRole('button', { name: 'Apri' }));

  // Then
  await waitFor(() =>
    expect(
      (screen.getByRole('textbox', { name: 'Tacitus ID' }) as HTMLInputElement)
        .value,
    ).toBe(''),
  );
});

it('valida il campo vuoto con noValidate, espone aria-invalid e collega errore/stato via aria-describedby', async () => {
  // Given
  const { store } = renderDialog({ initialOpen: true });
  const input = screen.getByRole('textbox', {
    name: 'Tacitus ID',
  }) as HTMLInputElement;
  const form = input.closest('form')!;
  expect(form.noValidate).toBe(true);
  expect(input.getAttribute('aria-invalid')).toBe('false');

  // When: invia con campo vuoto
  fireEvent.submit(form);

  // Then: mostra errore inline accessibile senza invocare creaIntento
  const alert = await screen.findByRole('alert');
  expect(alert.textContent).toBe(
    'Inserisci un Tacitus ID o un link di contatto.',
  );
  expect(creaIntento).not.toHaveBeenCalled();
  expect(input.getAttribute('aria-invalid')).toBe('true');
  expect(input.getAttribute('aria-describedby')).toBe(alert.id);
  expect(store.getState().feedback.errore).toBeUndefined();
});

it('disabilita l’invio mentre la connessione è in corso, blocca input/chiusura durante la PoW e non mostra toast post-chiusura', async () => {
  // Given: dialogo aperto da link di contatto mentre la connessione è ancora in corso
  let resolvePow!: () => void;
  creaIntento.mockImplementation(
    () =>
      new Promise<void>(resolve => {
        resolvePow = resolve;
      }),
  );
  const onClose = vi.fn();
  const { store, unmount } = renderDialog({
    connection: 'connecting',
    initialOpen: true,
    initialTacitusId: '2G2DX-6P175-0PJ6E-Q37T0-Q94YJC',
    onClose,
  });

  // Then: usa descrizione contestuale senza banner ridondante, collega lo stato di connessione e disabilita Aggiungi
  expect(
    screen.getByText(
      'Hai aperto un link di contatto: conferma per inviare la richiesta.',
    ),
  ).toBeDefined();
  expect(document.querySelector('.add-contact-invite-hint')).toBeNull();
  expect(screen.queryByText(/link di invito/i)).toBeNull();
  const statusEl = screen.getByText('Connessione in corso…');
  const input = screen.getByRole('textbox', {
    name: 'Tacitus ID',
  }) as HTMLInputElement;
  expect(input.getAttribute('aria-describedby')).toBe(statusEl.id);
  const submitButton = screen.getByRole('button', {
    name: 'Aggiungi',
  }) as HTMLButtonElement;
  expect(submitButton.disabled).toBe(true);

  // When: la connessione diventa online e l'utente invia
  act(() => {
    store.dispatch({ type: 'relay/connesso' });
  });
  expect(screen.queryByText('Connessione in corso…')).toBeNull();
  expect(submitButton.disabled).toBe(false);

  fireEvent.click(submitButton);

  // Then: input, Annulla, Chiudi e pulsante primario risultano disabilitati durante la PoW
  await waitFor(() =>
    expect(
      (screen.getByRole('button', { name: 'Invio…' }) as HTMLButtonElement)
        .disabled,
    ).toBe(true),
  );
  expect(input.disabled).toBe(true);
  expect(
    (screen.getByRole('button', { name: 'Annulla' }) as HTMLButtonElement)
      .disabled,
  ).toBe(true);
  expect(
    (screen.getByRole('button', { name: 'Chiudi' }) as HTMLButtonElement)
      .disabled,
  ).toBe(true);

  // When: il dialog viene smontato mentre la PoW è ancora in corso e poi la promise si risolve
  unmount();
  await act(async () => {
    resolvePow();
    await Promise.resolve();
  });

  // Then: nessun toast né onClose vengono emessi dopo la chiusura
  expect(store.getState().feedback.avviso).toBeUndefined();
  expect(onClose).not.toHaveBeenCalled();
});

it('offre il pulsante Incolla nella riga etichetta sopra un campo Tacitus ID a tutta larghezza ed estrae il Tacitus ID dal testo condiviso', async () => {
  // Given
  const readText = vi
    .fn()
    .mockResolvedValue(
      'Aggiungimi su Tacitus (alice) https://tacitus.ethos-adamas.it/#add=2G2DX-6P175-0PJ6E-Q37T0-Q94YJC!',
    );
  const originalClipboard = navigator.clipboard;
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { readText },
  });

  try {
    renderDialog({ initialOpen: true });

    // Then: struttura .add-contact-field con .add-contact-label-row e input a tutta larghezza
    const field = document.querySelector('.add-contact-field');
    expect(field).not.toBeNull();
    expect(field?.querySelector('.add-contact-label-row')).not.toBeNull();
    expect(document.querySelector('.add-contact-input-row')).toBeNull();
    const pasteButton = screen.getByRole('button', {
      name: 'Incolla dagli appunti',
    });
    expect(pasteButton.textContent).toContain('Incolla');

    // When
    fireEvent.click(pasteButton);

    // Then: estrae il Tacitus ID pulito mantenendo il nome accessibile esatto del campo
    await waitFor(() =>
      expect(
        (
          screen.getByRole('textbox', {
            name: 'Tacitus ID',
          }) as HTMLInputElement
        ).value,
      ).toBe('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC'),
    );
  } finally {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: originalClipboard,
    });
  }
});

it('scansiona un QR di contatto, spegne la fotocamera e aspetta la conferma', async () => {
  // Given
  const stop = vi.fn();
  const camera = await import('../../../infrastructure/devices/qrScanner');
  vi.spyOn(camera, 'startQrScanner').mockImplementation((_video, receive) => {
    receive(
      'https://tacitus.ethos-adamas.it/#add=2G2DX-6P175-0PJ6E-Q37T0-Q94YJC',
    );
    return stop;
  });
  renderDialog({ initialOpen: true });
  // When
  fireEvent.click(screen.getByRole('button', { name: 'Scansiona codice QR' }));
  // Then
  expect(
    (screen.getByRole('textbox', { name: 'Tacitus ID' }) as HTMLInputElement)
      .value,
  ).toBe('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');
  expect(stop).toHaveBeenCalledOnce();
  expect(creaIntento).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Aggiungi' }));
  await waitFor(() =>
    expect(creaIntento).toHaveBeenCalledWith('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC'),
  );
});
