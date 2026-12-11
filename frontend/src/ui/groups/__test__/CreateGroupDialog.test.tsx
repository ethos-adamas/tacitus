import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useState } from 'react';
import { Provider } from 'react-redux';
import { contattoAssociato } from '../../../application/store/eventi';
import { createTestStore } from '../../../application/store/store';
import { parseTacitusId } from '../../../domain/tacitusId';
import CreateGroupDialog from '../CreateGroupDialog';

const { creaGruppo } = vi.hoisted(() => ({ creaGruppo: vi.fn() }));
vi.mock('../../../application/hooks/useGruppi', () => ({
  useAzioniGruppi: () => ({ creaGruppo }),
}));

const bobId = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');
const carolId = parseTacitusId('3H3EY-7Q286-1QK7F-R48V1-R05ZKD');

const renderDialog = (options?: {
  contacts?: Array<{ tacitusId: typeof bobId; nickname: string }>;
  onClose?: () => void;
}) => {
  const onClose = options?.onClose ?? vi.fn();
  const store = createTestStore();
  options?.contacts?.forEach(contact => {
    store.dispatch(
      contattoAssociato({
        tacitusId: contact.tacitusId,
        nickname: contact.nickname,
        online: true,
      }),
    );
  });

  const Harness = () => {
    const [open, setOpen] = useState(false);
    const openDialog = () => setOpen(true);
    const close = () => {
      setOpen(false);
      onClose();
    };
    return (
      <Provider store={store}>
        <CreateGroupDialog
          open={open}
          onClose={close}
          trigger={
            <button type="button" onClick={openDialog}>
              Apri
            </button>
          }
        />
      </Provider>
    );
  };

  render(<Harness />);
  fireEvent.click(screen.getByRole('button', { name: 'Apri' }));
  return { onClose, store };
};

describe('CreateGroupDialog', () => {
  beforeEach(() => {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe = vi.fn();
        unobserve = vi.fn();
        disconnect = vi.fn();
      },
    );
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    creaGruppo.mockReset();
  });

  it('richiede un nome del gruppo valido e almeno un contatto selezionato dalla rubrica', async () => {
    // Given
    creaGruppo.mockResolvedValue('5G5DX-6P175-0PJ6E-Q37T0-Q94YJC');
    const { onClose } = renderDialog({
      contacts: [
        { tacitusId: bobId, nickname: 'bob' },
        { tacitusId: carolId, nickname: 'carol' },
      ],
    });
    const nameInput = screen.getByLabelText('Nome del gruppo');
    const form = nameInput.closest('form')!;

    // When: nome troppo corto
    fireEvent.change(nameInput, { target: { value: 'ab' } });
    fireEvent.submit(form);

    // Then
    expect((await screen.findByRole('alert')).textContent).toContain('3–32');
    expect(creaGruppo).not.toHaveBeenCalled();

    // When: nome valido ma nessun contatto selezionato
    fireEvent.change(nameInput, { target: { value: 'Olivetti' } });
    fireEvent.submit(form);

    // Then
    expect((await screen.findByRole('alert')).textContent).toContain(
      'Seleziona almeno un contatto',
    );
    expect(creaGruppo).not.toHaveBeenCalled();

    // When: seleziona un Contatto e invia
    fireEvent.click(screen.getByRole('checkbox', { name: 'bob' }));
    fireEvent.submit(form);

    // Then
    await waitFor(() =>
      expect(creaGruppo).toHaveBeenCalledWith('Olivetti', [bobId]),
    );
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });

  it('mostra un messaggio chiaro e disabilita il pulsante Crea quando non ci sono Contatti in rubrica', () => {
    // Given / When
    renderDialog({ contacts: [] });

    // Then
    expect(
      screen.getByText(
        'Aggiungi prima almeno un contatto per creare un gruppo.',
      ),
    ).toBeDefined();
    expect(
      (screen.getByRole('button', { name: 'Crea gruppo' }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
  });

  it('mantiene aperta la modale se creaGruppo fallisce e svuota i campi alla riapertura', async () => {
    // Given
    creaGruppo.mockRejectedValue(
      new Error('Puoi partecipare al massimo a 16 Gruppi attivi.'),
    );
    const { onClose } = renderDialog({
      contacts: [{ tacitusId: bobId, nickname: 'bob' }],
    });
    const nameInput = screen.getByLabelText('Nome del gruppo');
    fireEvent.change(nameInput, { target: { value: 'Studio' } });
    fireEvent.click(screen.getByRole('checkbox', { name: 'bob' }));

    // When
    fireEvent.submit(nameInput.closest('form')!);

    // Then
    expect((await screen.findByRole('alert')).textContent).toContain(
      '16 Gruppi attivi',
    );
    expect(screen.getByRole('dialog')).toBeDefined();
    expect(onClose).not.toHaveBeenCalled();

    // When: chiude e riapre
    fireEvent.click(screen.getByRole('button', { name: 'Annulla' }));
    fireEvent.click(screen.getByRole('button', { name: 'Apri' }));

    // Then
    await waitFor(() =>
      expect(
        (screen.getByLabelText('Nome del gruppo') as HTMLInputElement).value,
      ).toBe(''),
    );
    expect(
      screen.getByRole('checkbox', { name: 'bob' }).getAttribute('data-state'),
    ).toBe('unchecked');
  });
});
