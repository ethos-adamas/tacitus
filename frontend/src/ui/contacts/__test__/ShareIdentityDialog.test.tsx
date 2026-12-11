import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { Provider } from 'react-redux';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createTestStore } from '../../../application/store/store';
import { parseTacitusId } from '../../../domain/tacitusId';
import ShareIdentityDialog from '../ShareIdentityDialog';

const { encodeSpy } = vi.hoisted(() => ({ encodeSpy: vi.fn() }));

vi.mock('uqr', async () => {
  const actual = await vi.importActual<typeof import('uqr')>('uqr');
  return {
    ...actual,
    encode: (...args: Parameters<typeof actual.encode>) => {
      encodeSpy(...args);
      return actual.encode(...args);
    },
  };
});

const ALICE_ID = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');

describe('ShareIdentityDialog', () => {
  afterEach(() => {
    cleanup();
    encodeSpy.mockClear();
    vi.restoreAllMocks();
  });

  it('mostra QR SVG accessibile, nickname, Tacitus ID e copia link e ID negli appunti', async () => {
    // Given
    const store = createTestStore();
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });
    Object.defineProperty(navigator, 'share', {
      configurable: true,
      value: undefined,
    });
    const onClose = vi.fn();

    // When
    render(
      <Provider store={store}>
        <ShareIdentityDialog
          open
          onClose={onClose}
          nickname="alice"
          tacitusId={ALICE_ID}
        />
      </Provider>,
    );

    // Then
    const qr = screen.getByRole('img', {
      name: 'Codice QR per aggiungere alice',
    });
    expect(qr.tagName.toLowerCase()).toBe('svg');
    expect(qr.querySelector('path')?.getAttribute('d')).toBeTruthy();
    expect(screen.getByText('alice')).toBeDefined();
    expect(screen.getByText(ALICE_ID)).toBeDefined();
    expect(
      screen.getByText(
        'Chi scansiona il QR o apre il link può aggiungerti ai contatti.',
      ),
    ).toBeDefined();
    expect(screen.queryByText(/offline/i)).toBeNull();

    // When: copia link
    fireEvent.click(screen.getByRole('button', { name: 'Copia link' }));

    // Then
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith(
        `${window.location.origin}/#add=${ALICE_ID}`,
      );
    });
    expect(store.getState().feedback.avviso).toBe('Link di contatto copiato.');

    // When: copia Tacitus ID
    fireEvent.click(screen.getByRole('button', { name: 'Copia Tacitus ID' }));

    // Then
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith(ALICE_ID);
    });
    expect(store.getState().feedback.avviso).toBe('Tacitus ID copiato.');
  });

  it('usa navigator.share quando disponibile su browser compatibili', async () => {
    // Given
    const store = createTestStore();
    const share = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'share', {
      configurable: true,
      value: share,
    });

    // When
    render(
      <Provider store={store}>
        <ShareIdentityDialog
          open
          onClose={vi.fn()}
          nickname="alice"
          tacitusId={ALICE_ID}
        />
      </Provider>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Condividi link' }));

    // Then
    await waitFor(() => {
      expect(share).toHaveBeenCalledWith({
        title: 'Tacitus · alice',
        text: 'Aggiungimi su Tacitus (alice)',
        url: `${window.location.origin}/#add=${ALICE_ID}`,
      });
    });
    expect(store.getState().feedback.avviso).toBe(
      'Link di contatto condiviso.',
    );
  });

  it('quando è chiuso (open=false) non calcola il codice QR con uqr.encode', () => {
    // Given
    const store = createTestStore();

    // When
    render(
      <Provider store={store}>
        <ShareIdentityDialog
          open={false}
          onClose={vi.fn()}
          nickname="alice"
          tacitusId={ALICE_ID}
        />
      </Provider>,
    );

    // Then
    expect(encodeSpy).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
