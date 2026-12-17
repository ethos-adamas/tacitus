import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { Provider } from 'react-redux';
import { createTestStore } from '../../../application/store/store';
import { parseCodiceAccoppiamento } from '../../../infrastructure/devices/pairingUri';
import type { PendingDevicePairing } from '../../../infrastructure/identity/identityProvider';
import { initProtocolForTest } from '../../../infrastructure/protocol/initProtocolForTest';
import IdentitySetup from '../IdentitySetup';

const { creaMock, collegaDispositivoMock, publishMock } = vi.hoisted(() => ({
  creaMock: vi.fn(async () => undefined),
  collegaDispositivoMock: vi.fn(async () => undefined),
  publishMock: vi.fn(async (pairing: PendingDevicePairing) => ({
    commitment: pairing.commitment,
    expiresAt: 1_740_000_600,
  })),
}));

vi.mock('../../../application/hooks/useIdentitaLocale', () => ({
  useGestioneIdentitaLocale: () => ({
    crea: creaMock,
    collegaDispositivo: collegaDispositivoMock,
  }),
}));

vi.mock('../../../infrastructure/relay/relayConnection', async () => {
  const actual = await vi.importActual<
    typeof import('../../../infrastructure/relay/relayConnection')
  >('../../../infrastructure/relay/relayConnection');
  return {
    ...actual,
    publishPairingPrekeyBundle: publishMock,
  };
});

beforeAll(() => {
  initProtocolForTest();
});

afterEach(() => {
  cleanup();
  creaMock.mockClear();
  collegaDispositivoMock.mockClear();
  publishMock.mockClear();
});

it('spiega il formato del nickname, preserva il testo digitato senza spostare il cursore e normalizza al submit', async () => {
  // Given
  const store = createTestStore();
  render(
    <Provider store={store}>
      <IdentitySetup />
    </Provider>,
  );
  const input = screen.getByLabelText('Nickname') as HTMLInputElement;

  // When
  fireEvent.change(input, { target: { value: 'Mario_Rossi' } });

  // Then: valore non riscritto durante la digitazione (cursore preservato) e valido per pattern HTML
  expect(input.value).toBe('Mario_Rossi');
  expect(input.checkValidity()).toBe(true);
  expect(
    document.getElementById(input.getAttribute('aria-describedby') ?? '')
      ?.textContent,
  ).toContain('3–24 caratteri');
  expect(input.getAttribute('autocapitalize')).toBe('none');

  // When: invia il form
  fireEvent.submit(input.closest('form')!);

  // Then: normalizza in minuscolo alla creazione dell'identità
  await waitFor(() => expect(creaMock).toHaveBeenCalledWith('mario_rossi'));
});

it('permette di generare un codice di accoppiamento v3 nella scheda Aggiungi dispositivo senza gergo tecnico', async () => {
  // Given
  const store = createTestStore();
  render(
    <Provider store={store}>
      <IdentitySetup />
    </Provider>,
  );
  expect(
    screen.getByText('Crea una nuova identità o aggiungi questo dispositivo.'),
  ).toBeDefined();

  // When: passa alla scheda Aggiungi dispositivo, inserisce un Tacitus ID valido e genera il codice
  fireEvent.click(screen.getByRole('tab', { name: 'Aggiungi dispositivo' }));
  fireEvent.change(
    screen.getByLabelText('Tacitus ID (o link) dell’altro dispositivo'),
    {
      target: { value: '2G2DX-6P175-0PJ6E-Q37T0-Q94YJC' },
    },
  );
  fireEvent.change(screen.getByLabelText('Nome di questo dispositivo'), {
    target: { value: 'Laptop' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Genera codice' }));

  // Then: genera un codice v3 compatto con commitment SHA-256 e senza gergo tecnico legacy
  const codeEl = await waitFor(() => screen.getByTestId('login-pairing-code'));
  const parsed = parseCodiceAccoppiamento(codeEl.textContent ?? '');
  expect(parsed.v).toBe(3);
  expect(parsed.label).toBe('Laptop');
  expect(parsed.commitment).toMatch(/^[0-9a-f]{64}$/);
  expect(
    screen.queryByText(/Passkey|principale|E2EE|ethos-adamas/i),
  ).toBeNull();
});
