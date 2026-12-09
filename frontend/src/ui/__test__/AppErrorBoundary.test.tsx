import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import AppErrorBoundary from '../AppErrorBoundary';

const ThrowRenderError = () => {
  throw new Error('boom');
};

describe('AppErrorBoundary', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('mostra il componente Brand e un messaggio chiaro senza gergo tecnico locale in caso di errore', () => {
    // Given
    vi.spyOn(console, 'error').mockImplementation(() => undefined);

    // When
    const { container } = render(
      <AppErrorBoundary>
        <ThrowRenderError />
      </AppErrorBoundary>,
    );

    // Then
    const brandStrong = container.querySelector('.brand strong');
    expect(brandStrong?.textContent).toBe('TACITUS');
    expect(
      screen.getByRole('heading', {
        name: 'Tacitus non può essere visualizzato.',
      }),
    ).toBeDefined();
    expect(
      screen.getByText(
        'Ricarica l’applicazione. I tuoi messaggi non verranno cancellati.',
      ),
    ).toBeDefined();
    expect(screen.queryByText(/dati locali/i)).toBeNull();
  });
});
