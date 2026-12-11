import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { Button } from '../Button';
import { Modal } from '../Modal';

afterEach(cleanup);

it('apre una modale con titolo, descrizione e chiusura accessibile', () => {
  // Given
  const onOpenChange = vi.fn();
  render(
    <Modal
      open={false}
      onOpenChange={onOpenChange}
      trigger={<Button>Apri</Button>}
      title="Titolo"
      description="Descrizione">
      Contenuto
    </Modal>,
  );

  // When
  fireEvent.click(screen.getByRole('button', { name: 'Apri' }));

  // Then
  expect(onOpenChange).toHaveBeenCalledWith(true);
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('mostra il contenuto quando è controllata come aperta e chiude con Escape', () => {
  // Given
  const onOpenChange = vi.fn();
  render(
    <Modal
      open
      onOpenChange={onOpenChange}
      trigger={<Button>Apri</Button>}
      title="Titolo"
      description="Descrizione">
      Contenuto
    </Modal>,
  );

  // When
  fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });

  // Then
  expect(screen.getByRole('heading', { name: 'Titolo' })).toBeDefined();
  expect(screen.getByText('Descrizione')).toBeDefined();
  expect(screen.getByText('Contenuto')).toBeDefined();
  expect(onOpenChange).toHaveBeenCalledWith(false);
});

it('applica la classe semantica app-modal-dialog sulla modale', () => {
  // Given / When
  render(
    <Modal
      open
      onOpenChange={vi.fn()}
      trigger={<Button>Apri</Button>}
      title="Titolo"
      description="Descrizione">
      Contenuto
    </Modal>,
  );

  // Then
  const dialog = screen.getByRole('dialog');
  expect(dialog.classList.contains('app-modal-dialog')).toBe(true);
});

it('blocca la chiusura quando closeDisabled è true e inoltra onCloseAutoFocus', async () => {
  // Given
  const onOpenChange = vi.fn();
  const returnTarget = document.createElement('button');
  document.body.appendChild(returnTarget);
  const onCloseAutoFocus = vi.fn((event: Event) => {
    event.preventDefault();
    returnTarget.focus();
  });
  const { rerender } = render(
    <Modal
      open
      closeDisabled
      onOpenChange={onOpenChange}
      onCloseAutoFocus={onCloseAutoFocus}
      title="Titolo">
      Contenuto
    </Modal>,
  );

  // When: tenta di chiudere con i pulsanti Chiudi o con Escape mentre closeDisabled è attivo
  const closeButtons = screen.getAllByRole('button', {
    name: 'Chiudi',
  }) as HTMLButtonElement[];
  expect(closeButtons.length).toBeGreaterThanOrEqual(1);
  for (const button of closeButtons) {
    expect(button.disabled).toBe(true);
  }
  fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });

  // Then: la chiusura è bloccata
  expect(onOpenChange).not.toHaveBeenCalled();

  // When: la modale viene chiusa una volta riabilitata
  rerender(
    <Modal
      open={false}
      onOpenChange={onOpenChange}
      onCloseAutoFocus={onCloseAutoFocus}
      title="Titolo">
      Contenuto
    </Modal>,
  );

  // Then: il callback onCloseAutoFocus viene invocato e ripristina il focus previsto
  await waitFor(() => expect(onCloseAutoFocus).toHaveBeenCalledTimes(1));
  expect(document.activeElement).toBe(returnTarget);
  returnTarget.remove();
});

it('supporta dismissible=false e priority="high" con classe modal-priority-top senza pulsanti di chiusura', () => {
  // Given
  const onOpenChange = vi.fn();
  render(
    <Modal
      open
      dismissible={false}
      priority="high"
      onOpenChange={onOpenChange}
      title="Aggiornamento richiesto"
      description="Ricarica per continuare."
      footer={
        <div className="dialog-actions">
          <Button variant="primary">Ricarica</Button>
        </div>
      }
    />,
  );
  const dialog = screen.getByRole('dialog');

  // When: si tenta di chiudere con Escape
  fireEvent.keyDown(dialog, { key: 'Escape' });

  // Then: ignora Escape, nasconde i pulsanti Chiudi e applica modal-priority-top
  expect(onOpenChange).not.toHaveBeenCalled();
  expect(screen.queryByRole('button', { name: 'Chiudi' })).toBeNull();
  expect(dialog.classList.contains('modal-priority-top')).toBe(true);
});
