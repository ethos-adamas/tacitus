import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { Provider } from 'react-redux';
import { createTestStore } from '../../../application/store/store';
import { parseCodiceAccoppiamento } from '../../../domain/sincronizzazioneDispositivi';
import IdentitySetup from '../IdentitySetup';

const { creaMock, collegaDispositivoMock } = vi.hoisted(() => ({
  creaMock: vi.fn(async () => undefined),
  collegaDispositivoMock: vi.fn(async () => undefined),
}));

vi.mock('../../../application/hooks/useIdentitaLocale', () => ({
  useGestioneIdentitaLocale: () => ({
    crea: creaMock,
    collegaDispositivo: collegaDispositivoMock,
  }),
}));

afterEach(() => {
  cleanup();
  creaMock.mockClear();
  collegaDispositivoMock.mockClear();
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

it('permette di generare un codice di accoppiamento v2 nella scheda Aggiungi dispositivo senza gergo tecnico', async () => {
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

  // Then: genera un codice v2 leggibile e non mostra gergo tecnico legacy
  const codeEl = await waitFor(() => screen.getByTestId('login-pairing-code'));
  const parsed = parseCodiceAccoppiamento(codeEl.textContent ?? '');
  if (!('v' in parsed)) {
    throw new Error('Atteso codice accoppiamento v2.');
  }
  expect(parsed.v).toBe(2);
  expect(parsed.label).toBe('Laptop');
  expect(parsed.ephPublicKey.length).toBeGreaterThan(10);
  expect(
    screen.queryByText(/Passkey|principale|E2EE|ethos-adamas/i),
  ).toBeNull();
});
