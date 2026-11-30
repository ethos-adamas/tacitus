import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import UpdateRequiredDialog from '../UpdateRequiredDialog';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('UpdateRequiredDialog', () => {
  it('non renderizza la modale quando open è false', () => {
    // Given / When
    render(<UpdateRequiredDialog open={false} onReload={vi.fn()} />);

    // Then
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('mostra la modale bloccante con titolo e azione Aggiorna ora e ignora Escape', () => {
    // Given
    const onReload = vi.fn();
    render(<UpdateRequiredDialog open onReload={onReload} />);
    const dialog = screen.getByRole('dialog');

    // When: tentativo di chiusura con Escape
    fireEvent.keyDown(dialog, { key: 'Escape' });

    // Then: resta visibile e mostra titolo e pulsante
    expect(screen.getByRole('dialog')).toBeDefined();
    expect(
      screen.getByRole('heading', { name: 'Nuova versione disponibile' }),
    ).toBeDefined();

    // When: click su Aggiorna ora
    fireEvent.click(screen.getByRole('button', { name: 'Aggiorna ora' }));

    // Then
    expect(onReload).toHaveBeenCalledTimes(1);
  });
});
