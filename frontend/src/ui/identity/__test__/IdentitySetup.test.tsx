import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { Provider } from 'react-redux';
import { createTestStore } from '../../../application/store/store';
import { clearPendingContactLink } from '../../../infrastructure/contacts/contactLink';
import { parseCodiceAccoppiamento } from '../../../infrastructure/devices/pairingUri';
import type { PendingDevicePairing } from '../../../infrastructure/identity/identityProvider';
import { initProtocolForTest } from '../../../infrastructure/protocol/initProtocolForTest';
import IdentitySetup from '../IdentitySetup';

const { creaMock, collegaDispositivoMock, probeMock, publishMock } = vi.hoisted(
  () => ({
    creaMock: vi.fn(async () => undefined),
    collegaDispositivoMock: vi.fn(async () => undefined),
    probeMock: vi.fn(async () => ({
      authorized: false as const,
      reason: 'In attesa di conferma dall’altro dispositivo…',
    })),
    publishMock: vi.fn(async (pairing: PendingDevicePairing) => ({
      commitment: pairing.commitment,
      expiresAt: 1_740_000_600,
    })),
  }),
);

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
    probeLinkedDeviceAuthorization: probeMock,
    publishPairingPrekeyBundle: publishMock,
  };
});

beforeAll(() => {
  initProtocolForTest();
});

afterEach(() => {
  cleanup();
  clearPendingContactLink();
  window.history.replaceState(null, '', '/');
  creaMock.mockReset();
  creaMock.mockResolvedValue(undefined);
  collegaDispositivoMock.mockClear();
  probeMock.mockReset();
  probeMock.mockResolvedValue({
    authorized: false as const,
    reason: 'In attesa di conferma dall’altro dispositivo…',
  });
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

it('permette di generare un codice di accoppiamento v3 con tabpanel accessibili, stati occupati e istruzioni non duplicate', async () => {
  // Given
  let resolvePublish!: (value: {
    commitment: string;
    expiresAt: number;
  }) => void;
  publishMock.mockImplementationOnce(
    (pairing: PendingDevicePairing) =>
      new Promise(resolve => {
        resolvePublish = resolve;
        void pairing;
      }),
  );
  let resolveProbe!: (value: { authorized: false; reason: string }) => void;
  probeMock.mockImplementationOnce(
    () =>
      new Promise(resolve => {
        resolveProbe = resolve;
      }),
  );

  const store = createTestStore();
  render(
    <Provider store={store}>
      <IdentitySetup />
    </Provider>,
  );

  // Then: intestazione h1 non ripete il solo brand e il tabpanel iniziale è collegato al tab attivo
  expect(
    screen.getByRole('heading', { level: 1, name: 'Benvenuto su Tacitus' }),
  ).toBeDefined();
  expect(
    screen.getByText('Crea una nuova identità o aggiungi questo dispositivo.'),
  ).toBeDefined();
  const createTab = screen.getByRole('tab', { name: 'Nuova identità' });
  const createPanel = screen.getByRole('tabpanel', { name: 'Nuova identità' });
  expect(createTab.getAttribute('aria-controls')).toBe(createPanel.id);
  expect(createPanel.getAttribute('aria-labelledby')).toBe(createTab.id);

  // When: passa alla scheda Aggiungi dispositivo, inserisce un Tacitus ID valido e avvia la generazione
  const linkTab = screen.getByRole('tab', { name: 'Aggiungi dispositivo' });
  fireEvent.click(linkTab);
  const linkPanel = screen.getByRole('tabpanel', {
    name: 'Aggiungi dispositivo',
  });
  expect(linkTab.getAttribute('aria-controls')).toBe(linkPanel.id);
  expect(linkPanel.getAttribute('aria-labelledby')).toBe(linkTab.id);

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

  // Then: mostra stato occupato Generazione… finché publishPairingPrekeyBundle non termina
  const generatingButton = (await screen.findByRole('button', {
    name: 'Generazione…',
  })) as HTMLButtonElement;
  expect(generatingButton.disabled).toBe(true);

  await waitFor(() => expect(publishMock).toHaveBeenCalledTimes(1));
  const publishedPairing = publishMock.mock
    .calls[0]?.[0] as PendingDevicePairing;
  await act(async () => {
    resolvePublish({
      commitment: publishedPairing.commitment,
      expiresAt: 1_740_000_600,
    });
    await Promise.resolve();
  });

  // Then: genera un codice v3 compatto, senza duplicare le istruzioni nel testo di stato
  const codeEl = await waitFor(() => screen.getByTestId('login-pairing-code'));
  const parsed = parseCodiceAccoppiamento(codeEl.textContent ?? '');
  expect(parsed.v).toBe(3);
  expect(parsed.label).toBe('Laptop');
  expect(parsed.commitment).toMatch(/^[0-9a-f]{64}$/);
  expect(
    screen.queryByText(/Passkey|principale|E2EE|ethos-adamas/i),
  ).toBeNull();
  expect(screen.queryByText(/1\.\s+Sull’altro dispositivo/)).toBeNull();
  expect(
    screen.getByText('In attesa di conferma dall’altro dispositivo…'),
  ).toBeDefined();

  // When: clicca Connetti ora mentre la verifica è pendente
  fireEvent.click(screen.getByRole('button', { name: 'Connetti ora' }));

  // Then: il pulsante mostra Verifica… ed è disabilitato
  const verifyingButton = (await screen.findByRole('button', {
    name: 'Verifica…',
  })) as HTMLButtonElement;
  expect(verifyingButton.disabled).toBe(true);

  await act(async () => {
    resolveProbe({
      authorized: false,
      reason: 'In attesa di conferma dall’altro dispositivo…',
    });
    await Promise.resolve();
  });
});

it('accetta spazi finali da tastiera mobile, blocca doppi invii durante la creazione e distingue errori di storage dalla validazione', async () => {
  // Given: creazione asincrona controllata da una promise manuale
  let resolveCrea!: () => void;
  creaMock.mockImplementationOnce(
    () =>
      new Promise<undefined>(resolve => {
        resolveCrea = () => resolve(undefined);
      }),
  );
  const store = createTestStore();
  render(
    <Provider store={store}>
      <IdentitySetup />
    </Provider>,
  );
  const input = screen.getByLabelText('Nickname') as HTMLInputElement;
  const form = input.closest('form')!;
  expect(form.noValidate).toBe(true);

  // When: digita un nickname con spazio finale e invia due volte rapidamente
  fireEvent.change(input, { target: { value: 'marco ' } });
  fireEvent.submit(form);
  fireEvent.submit(form);

  // Then: crea è chiamata una sola volta con 'marco' e il pulsante mostra lo stato occupato
  await waitFor(() => expect(creaMock).toHaveBeenCalledTimes(1));
  expect(creaMock).toHaveBeenCalledWith('marco');
  const busyButton = screen.getByRole('button', {
    name: 'Creazione…',
  }) as HTMLButtonElement;
  expect(busyButton.disabled).toBe(true);

  await act(async () => {
    resolveCrea();
    await Promise.resolve();
  });

  // When: crea fallisce per un errore di archiviazione locale
  creaMock.mockRejectedValueOnce(
    new Error('Archiviazione locale non disponibile.'),
  );
  fireEvent.submit(form);

  // Then: mostra l'errore reale e non accusa il formato del nickname
  const alert = await screen.findByRole('alert');
  expect(alert.textContent).toBe('Archiviazione locale non disponibile.');
  expect(alert.textContent).not.toContain('3–24 caratteri');
});

it('reagisce a hashchange #add= preservando il link e adatta il suggerimento alla scheda attiva', () => {
  // Given: onboarding aperto senza link iniziale
  const targetId = '2G2DX-6P175-0PJ6E-Q37T0-Q94YJC';
  const store = createTestStore();
  render(
    <Provider store={store}>
      <IdentitySetup />
    </Provider>,
  );
  expect(screen.queryByText(/Hai aperto un link di contatto/)).toBeNull();
  expect(
    screen.getByText(
      'Nessun account, nessuna email o numero: le tue chat restano cifrate solo sui tuoi dispositivi.',
    ),
  ).toBeDefined();

  // When: arriva un deep link #add= tramite hashchange
  act(() => {
    window.history.replaceState(null, '', `/#add=${targetId}`);
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  });

  // Then: mostra il suggerimento per nuova identità e lascia intatto l'hash nell'URL
  expect(
    screen.getByText(
      'Hai aperto un link di contatto: crea la tua identità per inviare subito la richiesta.',
    ),
  ).toBeDefined();
  expect(window.location.hash).toBe(`#add=${targetId}`);

  // When: passa alla scheda Aggiungi dispositivo
  fireEvent.click(screen.getByRole('tab', { name: 'Aggiungi dispositivo' }));

  // Then: adatta il suggerimento alla scheda di collegamento
  expect(
    screen.getByText(
      'Hai aperto un link di contatto: collega questo dispositivo per inviare subito la richiesta.',
    ),
  ).toBeDefined();
});
