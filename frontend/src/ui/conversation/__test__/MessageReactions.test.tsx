import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseTacitusId, type TacitusId } from '../../../domain/tacitusId';
import MessageReactions from '../MessageReactions';

const ownId = parseTacitusId('1A1CW-5N064-ZNH5D-P26S0-P83XHB');
const marcoId = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');
const saraId = parseTacitusId('3H3EY-7Q286-1QK7F-R48V1-R05ZKD');

const resolveAuthorName = (id: TacitusId): string => {
  if (id === ownId) return 'Tu';
  if (id === marcoId) return 'Marco';
  if (id === saraId) return 'Sara';
  return 'Membro';
};

describe('MessageReactions', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('in chat 1-a-1 (senza resolveAuthorName) cliccare la pillola esegue il toggle diretto e rispetta disabled', () => {
    // Given
    const onToggle = vi.fn();
    const { rerender } = render(
      <MessageReactions
        messageId="m1"
        reactions={{ [marcoId]: '👍', [ownId]: '👍' }}
        ownId={ownId}
        onToggle={onToggle}
      />,
    );

    // When
    const pill = screen.getByRole('button', {
      name: '👍 2',
    }) as HTMLButtonElement;
    expect(pill.disabled).toBe(false);
    fireEvent.click(pill);

    // Then
    expect(onToggle).toHaveBeenCalledTimes(1);
    expect(onToggle).toHaveBeenCalledWith('m1', '👍');

    // When: disabilitato in 1-a-1
    rerender(
      <MessageReactions
        messageId="m1"
        reactions={{ [marcoId]: '👍' }}
        ownId={ownId}
        disabled
        onToggle={onToggle}
      />,
    );

    // Then
    expect(
      (screen.getByRole('button', { name: '👍' }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
  });

  it('nei gruppi (con resolveAuthorName) apre il popover con emoji e autori e fa toggle dal pulsante interno', () => {
    // Given
    const onToggle = vi.fn();
    render(
      <MessageReactions
        messageId="gm-1"
        reactions={{ [marcoId]: '👍', [ownId]: '👍', [saraId]: '❤️' }}
        ownId={ownId}
        resolveAuthorName={resolveAuthorName}
        onToggle={onToggle}
      />,
    );

    // When: clicca la pillola 👍 2
    fireEvent.click(screen.getByRole('button', { name: '👍 2' }));

    // Then: NON fa toggle diretto, apre il popover con tutte le emoji e gli autori
    expect(onToggle).not.toHaveBeenCalled();
    expect(screen.getByText('Marco')).toBeDefined();
    expect(screen.getByText('Tu')).toBeDefined();
    expect(screen.getByText('Sara')).toBeDefined();

    // When: clicca il pulsante di toggle nel popover (propria reazione -> rimuove)
    const removeButton = screen.getByRole('button', {
      name: 'Rimuovi la tua reazione',
    });
    expect(screen.getByText('Marco').hasAttribute('data-private')).toBe(true);
    fireEvent.click(removeButton);

    // Then: chiama onToggle e chiude il popover
    expect(onToggle).toHaveBeenCalledWith('gm-1', '👍');
    expect(screen.queryByText('Marco')).toBeNull();

    // When: clicca la pillola ❤️ dove l'utente non ha ancora reagito
    onToggle.mockClear();
    fireEvent.click(screen.getByRole('button', { name: '❤️' }));

    // Then: offre il pulsante per reagire con ❤️ e al click chiama onToggle
    const addButton = screen.getByRole('button', {
      name: 'Reagisci con ❤️',
    });
    fireEvent.click(addButton);
    expect(onToggle).toHaveBeenCalledWith('gm-1', '❤️');
  });

  it('in gruppo in sola lettura (disabled=true) permette di aprire il popover ma disabilita il toggle interno', () => {
    // Given
    const onToggle = vi.fn();
    render(
      <MessageReactions
        messageId="gm-ro"
        reactions={{ [marcoId]: '👍', [ownId]: '👍' }}
        ownId={ownId}
        disabled
        resolveAuthorName={resolveAuthorName}
        onToggle={onToggle}
      />,
    );

    // Then: la pillola trigger non è disabilitata
    const pill = screen.getByRole('button', {
      name: '👍 2',
    }) as HTMLButtonElement;
    expect(pill.disabled).toBe(false);

    // When: clicca la pillola in sola lettura
    fireEvent.click(pill);

    // Then: il popover si apre mostrando chi ha reagito, mentre il pulsante di toggle è disabilitato
    expect(onToggle).not.toHaveBeenCalled();
    expect(screen.getByText('Marco')).toBeDefined();
    expect(screen.getByText('Tu')).toBeDefined();
    const toggleButton = screen.getByRole('button', {
      name: 'Rimuovi la tua reazione',
    }) as HTMLButtonElement;
    expect(toggleButton.disabled).toBe(true);
  });

  it('non invoca resolveAuthorName finché il popover dei dettagli reazioni resta chiuso', () => {
    // Given: una reazione di gruppo con spy su resolveAuthorName
    const resolveSpy = vi.fn(resolveAuthorName);

    // When: monta le pillole di reazione senza aprire il popover
    render(
      <MessageReactions
        messageId="gm-closed"
        reactions={{ [marcoId]: '👍', [ownId]: '👍', [saraId]: '❤️' }}
        ownId={ownId}
        resolveAuthorName={resolveSpy}
        onToggle={vi.fn()}
      />,
    );

    // Then: nessuna risoluzione autore eseguita a popover chiuso
    expect(resolveSpy).not.toHaveBeenCalled();

    // When: apre il popover della pillola 👍 2
    fireEvent.click(screen.getByRole('button', { name: '👍 2' }));

    // Then: gli autori vengono risolti solo ora
    expect(resolveSpy).toHaveBeenCalled();
    expect(screen.getByText('Marco')).toBeDefined();
    expect(screen.getByText('Sara')).toBeDefined();
  });
});
