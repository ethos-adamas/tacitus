import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { Provider } from 'react-redux';
import { createTestStore } from '../../../application/store/store';
import { identitaLocaleDisponibile } from '../../../application/store/identitaLocaleSlice';
import { relayConnesso } from '../../../application/store/eventi';
import {
  notificheConfigurate,
  pushSincronizzazioneCompletata,
  pushSincronizzazioneFallita,
} from '../../../application/store/notificheSlice';
import type { PermessoNotifiche } from '../../../domain/preferenze';
import { parseTacitusId } from '../../../domain/tacitusId';
import { toBase64Url } from '../../../infrastructure/encoding/base64Url';
import {
  registraRelay,
  rimuoviRelay,
} from '../../../infrastructure/relay/relayAttivo';
import type { RelayCommands } from '../../../infrastructure/relay/relayConnection';
import { version } from '../../../../package.json';
import AppHeader from '../AppHeader';

const {
  notificationSoundEnabled,
  notificationSoundSupported,
  playNotificationSound,
  requestNotificationPermission,
  saveNotificationSoundEnabled,
  saveNotificationsEnabled,
} = vi.hoisted(() => ({
  notificationSoundEnabled: vi.fn(() => false),
  notificationSoundSupported: vi.fn(() => true),
  playNotificationSound: vi.fn(),
  requestNotificationPermission: vi.fn(),
  saveNotificationSoundEnabled: vi.fn(),
  saveNotificationsEnabled: vi.fn(),
}));
vi.mock('../../../infrastructure/notifications/notifications', () => ({
  listenForNotificationClicks: vi.fn(),
  notificationPermission: vi.fn(),
  notificationSoundSupported,
  notificationsEnabled: vi.fn(),
  requestNotificationPermission,
  saveNotificationsEnabled,
}));
vi.mock('../../../infrastructure/notifications/notificationSound', () => ({
  notificationSoundEnabled,
  playNotificationSound,
  saveNotificationSoundEnabled,
}));

afterEach(cleanup);

const tacitusId = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');

const originalNavigatorDescriptors = new Map<
  string,
  PropertyDescriptor | undefined
>();

const setNavigatorProperty = (key: string, value: unknown): void => {
  if (!originalNavigatorDescriptors.has(key)) {
    originalNavigatorDescriptors.set(
      key,
      Object.getOwnPropertyDescriptor(navigator, key),
    );
  }
  Object.defineProperty(navigator, key, {
    configurable: true,
    value,
  });
};

const restoreNavigatorProperties = (): void => {
  for (const [key, descriptor] of originalNavigatorDescriptors.entries()) {
    if (descriptor) {
      Object.defineProperty(navigator, key, descriptor);
    } else {
      Reflect.deleteProperty(navigator, key);
    }
  }
  originalNavigatorDescriptors.clear();
};

let activeTestRelay: RelayCommands | undefined;

const makeRelayDouble = (): RelayCommands => {
  const relay: RelayCommands = {
    abbandonaGruppo: vi.fn(),
    aggiungiContatto: vi.fn(),
    annullaIntento: vi.fn(),
    annullaInvitoGruppo: vi.fn(),
    annullaRichiestaContatto: vi.fn(),
    bloccaContatto: vi.fn(),
    disiscriviPush: vi.fn(),
    eliminaGruppo: vi.fn(),
    inviaHandshake: vi.fn(),
    inviaInvitoGruppo: vi.fn(),
    inviaMessaggio: vi.fn(),
    inviaMessaggioGruppo: vi.fn(),
    inviaPairwiseGruppo: vi.fn(),
    inviaRichiestaContatto: vi.fn(),
    iscriviPush: vi.fn(),
    rimuoviContatto: vi.fn(),
    rimuoviMembroGruppo: vi.fn(),
    rispondiInvitoGruppo: vi.fn(),
    rispondiRichiestaContatto: vi.fn(),
    sbloccaContatto: vi.fn(),
    sincronizzaRiconnessioni: vi.fn(),
    uniscitiAlGruppo: vi.fn(),
  };
  activeTestRelay = relay;
  registraRelay(relay);
  return relay;
};

const renderHeader = (
  notifications: {
    abilitate: boolean;
    permesso: PermessoNotifiche;
    suonoAbilitato?: boolean;
  } = {
    abilitate: false,
    permesso: 'default',
  },
  vapidPublicKey?: string,
) => {
  const store = createTestStore();
  store.dispatch(identitaLocaleDisponibile({ nickname: 'alice', tacitusId }));
  store.dispatch(notificheConfigurate(notifications));
  if (vapidPublicKey) {
    store.dispatch(relayConnesso({ vapidPublicKey }));
  }
  render(
    <Provider store={store}>
      <AppHeader />
    </Provider>,
  );
  fireEvent.click(
    screen.getByLabelText('Impostazioni Tacitus', { exact: true }),
  );
  return store;
};

afterEach(() => {
  if (activeTestRelay) {
    rimuoviRelay(activeTestRelay);
    activeTestRelay = undefined;
  }
  restoreNavigatorProperties();
  vi.unstubAllGlobals();
  notificationSoundEnabled.mockReset();
  notificationSoundEnabled.mockReturnValue(false);
  notificationSoundSupported.mockReset();
  notificationSoundSupported.mockReturnValue(true);
  playNotificationSound.mockReset();
  requestNotificationPermission.mockReset();
  saveNotificationSoundEnabled.mockReset();
  saveNotificationsEnabled.mockReset();
});

it('mantiene il brand visibile e raccoglie ID, organizzazione e versione nelle impostazioni', () => {
  // Given
  const store = createTestStore();
  store.dispatch(
    identitaLocaleDisponibile({
      nickname: 'alice',
      tacitusId: parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC'),
    }),
  );
  // When
  render(
    <Provider store={store}>
      <AppHeader />
    </Provider>,
  );
  // Then
  expect(screen.getByText('TACITUS')).toBeDefined();
  expect(screen.queryByText(tacitusId)).toBeNull();
  expect(screen.queryByText(`Tacitus v${version} · ethos-adamas`)).toBeNull();

  // When
  fireEvent.click(
    screen.getByLabelText('Impostazioni Tacitus', { exact: true }),
  );

  // Then
  expect(screen.getByText(tacitusId)).toBeDefined();
  expect(screen.getByText(`Tacitus v${version} · ethos-adamas`)).toBeDefined();
});

it('mostra due checkbox con aiuto senza chiedere permessi all’apertura', () => {
  // Given
  renderHeader();

  // When / Then
  expect(
    screen.getByRole('checkbox', { name: 'Ricevi dati (foto e file)' }),
  ).toBeDefined();
  expect(
    screen
      .getByRole('checkbox', { name: 'Notifiche' })
      .getAttribute('aria-describedby'),
  ).toBe('notifications-help');
  expect(
    screen.getByText(
      'Attivando Notifiche, il browser può chiedere il permesso.',
    ),
  ).toBeDefined();
  expect(requestNotificationPermission).not.toHaveBeenCalled();
});

it('impedisce una seconda richiesta mentre il permesso è pendente', async () => {
  // Given
  let resolvePermission: ((permission: 'granted') => void) | undefined;
  requestNotificationPermission.mockReturnValue(
    new Promise(resolve => {
      resolvePermission = resolve;
    }),
  );
  renderHeader();
  const checkbox = screen.getByRole('checkbox', {
    name: 'Notifiche',
  }) as HTMLButtonElement;

  // When
  fireEvent.click(checkbox);
  fireEvent.click(checkbox);

  // Then
  expect(requestNotificationPermission).toHaveBeenCalledTimes(1);
  expect(checkbox.disabled).toBe(true);
  expect(screen.getByText('Richiesta del permesso…')).toBeDefined();

  // When
  resolvePermission?.('granted');

  // Then
  await waitFor(() =>
    expect(checkbox.getAttribute('data-state')).toBe('checked'),
  );
  expect(checkbox.disabled).toBe(false);
});

it('mostra il motivo e disabilita le notifiche negate', () => {
  // Given
  renderHeader({ abilitate: false, permesso: 'denied' });

  // When / Then
  const checkbox = screen.getByRole('checkbox', {
    name: 'Notifiche',
  });
  expect((checkbox as HTMLButtonElement).disabled).toBe(true);
  expect(
    screen.getByText(
      'Notifiche bloccate: consentile nelle impostazioni del browser.',
    ),
  ).toBeDefined();
  expect(requestNotificationPermission).not.toHaveBeenCalled();
});

it('disabilita le notifiche e spiega l’ambiente non supportato', () => {
  // Given
  renderHeader({ abilitate: false, permesso: 'unsupported' });

  // When / Then
  const checkbox = screen.getByRole('checkbox', {
    name: 'Notifiche',
  });
  expect((checkbox as HTMLButtonElement).disabled).toBe(true);
  expect(
    screen.getByText('Notifiche non supportate in questo ambiente.'),
  ).toBeDefined();
  expect(requestNotificationPermission).not.toHaveBeenCalled();
});

it('segnala un errore e libera il controllo se la richiesta fallisce', async () => {
  // Given
  requestNotificationPermission.mockRejectedValue(new Error('negato'));
  const store = renderHeader();
  const checkbox = screen.getByRole('checkbox', {
    name: 'Notifiche',
  }) as HTMLButtonElement;

  // When
  fireEvent.click(checkbox);

  // Then
  await waitFor(() =>
    expect(store.getState().feedback.errore).toBe(
      'Configurazione delle notifiche non riuscita.',
    ),
  );
  expect(checkbox.disabled).toBe(false);
  expect(checkbox.getAttribute('data-state')).toBe('unchecked');
  expect(store.getState().notifiche.abilitate).toBe(false);
});

it('disattiva una preferenza già concessa senza un nuovo prompt', async () => {
  // Given
  const store = renderHeader({ abilitate: true, permesso: 'granted' });
  const checkbox = screen.getByRole('checkbox', {
    name: 'Notifiche',
  });

  // When
  fireEvent.click(checkbox);

  // Then
  await waitFor(() => expect(store.getState().notifiche.abilitate).toBe(false));
  expect(requestNotificationPermission).not.toHaveBeenCalled();
  expect(saveNotificationsEnabled).toHaveBeenCalledWith(false);
});

it('mostra Suono notifiche su desktop e lo disabilita finché Notifiche è spento o bloccato', () => {
  // Given: Notifiche disabilitate
  renderHeader({ abilitate: false, permesso: 'default' });

  // When
  const soundCheckbox = screen.getByRole('checkbox', {
    name: 'Suono notifiche',
  }) as HTMLButtonElement;

  // Then
  expect(soundCheckbox.disabled).toBe(true);
  expect(soundCheckbox.getAttribute('aria-describedby')).toBe(
    'notifications-sound-help',
  );
  expect(
    screen.getByText(
      'Riproduce un segnale acustico su PC quando arriva una notifica.',
    ),
  ).toBeDefined();

  // Given: Notifiche negate
  cleanup();
  renderHeader({ abilitate: false, permesso: 'denied' });

  // Then
  expect(
    (
      screen.getByRole('checkbox', {
        name: 'Suono notifiche',
      }) as HTMLButtonElement
    ).disabled,
  ).toBe(true);

  // Given: Notifiche non supportate
  cleanup();
  renderHeader({ abilitate: false, permesso: 'unsupported' });

  // Then
  expect(
    (
      screen.getByRole('checkbox', {
        name: 'Suono notifiche',
      }) as HTMLButtonElement
    ).disabled,
  ).toBe(true);
});

it('attiva Suono notifiche, salva la preferenza e riproduce l’anteprima solo all’attivazione', () => {
  // Given
  const store = renderHeader({
    abilitate: true,
    permesso: 'granted',
    suonoAbilitato: false,
  });
  const soundCheckbox = screen.getByRole('checkbox', {
    name: 'Suono notifiche',
  }) as HTMLButtonElement;
  expect(soundCheckbox.disabled).toBe(false);

  // When: attivazione
  fireEvent.click(soundCheckbox);

  // Then
  expect(store.getState().notifiche.suonoAbilitato).toBe(true);
  expect(saveNotificationSoundEnabled).toHaveBeenCalledWith(true);
  expect(playNotificationSound).toHaveBeenCalledTimes(1);

  // When: disattivazione
  fireEvent.click(soundCheckbox);

  // Then
  expect(store.getState().notifiche.suonoAbilitato).toBe(false);
  expect(saveNotificationSoundEnabled).toHaveBeenCalledWith(false);
  expect(playNotificationSound).toHaveBeenCalledTimes(1);
});

it('nasconde Suono notifiche su piattaforma Tauri mobile', () => {
  // Given
  notificationSoundSupported.mockReturnValue(false);

  // When
  renderHeader({ abilitate: true, permesso: 'granted' });

  // Then
  expect(
    screen.queryByRole('checkbox', { name: 'Suono notifiche' }),
  ).toBeNull();
  expect(
    screen.queryByText(
      'Riproduce un segnale acustico su PC quando arriva una notifica.',
    ),
  ).toBeNull();
});

it('mostra la guida iOS per Aggiungi alla schermata Home su iOS Safari non standalone', () => {
  // Given
  setNavigatorProperty(
    'userAgent',
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1',
  );
  setNavigatorProperty('platform', 'iPhone');
  setNavigatorProperty('maxTouchPoints', 5);
  setNavigatorProperty('standalone', false);
  vi.stubGlobal(
    'matchMedia',
    vi.fn(() => ({ matches: false })),
  );

  // When
  renderHeader({ abilitate: false, permesso: 'unsupported' });

  // Then
  const checkbox = screen.getByRole('checkbox', {
    name: 'Notifiche',
  }) as HTMLButtonElement;
  expect(checkbox.disabled).toBe(true);
  expect(
    screen.getByText(
      'Su iPhone/iPad, aggiungi Tacitus alla schermata Home (Condividi → Aggiungi alla schermata Home) per attivare le notifiche push.',
    ),
  ).toBeDefined();
});

it('iscrive e disiscrive Web Push al toggle di Notifiche quando vapidPublicKey è presente', async () => {
  // Given
  const vapidKeyBytes = new Uint8Array(65);
  vapidKeyBytes[0] = 0x04;
  vapidKeyBytes.fill(0x19, 1);
  const vapidPublicKey = toBase64Url(vapidKeyBytes);
  const p256dhBytes = new Uint8Array(65);
  p256dhBytes[0] = 0x04;
  p256dhBytes.fill(0x2b, 1);
  const authBytes = new Uint8Array(16).fill(0x3c);

  const unsubscribe = vi.fn(async () => true);
  const subscription = {
    endpoint: 'https://push.example.test/app-header-sub',
    options: { applicationServerKey: vapidKeyBytes.buffer },
    getKey: vi.fn((name: 'p256dh' | 'auth') =>
      name === 'p256dh' ? p256dhBytes.buffer : authBytes.buffer,
    ),
    unsubscribe,
  };
  let activeSub: typeof subscription | null = null;
  const registration = {
    pushManager: {
      getSubscription: vi.fn(async () => activeSub),
      subscribe: vi.fn(async () => {
        activeSub = subscription;
        return subscription;
      }),
    },
  };
  setNavigatorProperty('serviceWorker', {
    register: vi.fn(async () => registration),
    getRegistration: vi.fn(async () => registration),
    ready: Promise.resolve(registration),
  });
  vi.stubGlobal('PushManager', function FakePushManager() {});
  vi.stubGlobal('Notification', { permission: 'default' });
  requestNotificationPermission.mockResolvedValue('granted');

  const relay = makeRelayDouble();
  const store = renderHeader(
    { abilitate: false, permesso: 'default' },
    vapidPublicKey,
  );
  const checkbox = screen.getByRole('checkbox', {
    name: 'Notifiche',
  }) as HTMLButtonElement;

  // When: attiva Notifiche
  fireEvent.click(checkbox);

  // Then: esegue push.subscribe sul relay e resta in sincronizzazione fino a push.subscribed
  await waitFor(() => expect(relay.iscriviPush).toHaveBeenCalledTimes(1));
  expect(relay.iscriviPush).toHaveBeenCalledWith(
    'https://push.example.test/app-header-sub',
    {
      p256dh: toBase64Url(p256dhBytes),
      auth: toBase64Url(authBytes),
    },
  );
  expect(store.getState().notifiche.pushStato).toBe('sincronizzazione');
  expect(
    screen.getByText('Attivazione notifiche push in corso…'),
  ).toBeDefined();

  // When: il relay conferma push.subscribed
  act(() => {
    store.dispatch(pushSincronizzazioneCompletata());
  });

  // Then
  expect(store.getState().notifiche.pushStato).toBe('attiva');
  expect(
    screen.getByText(
      'Notifiche push attive anche quando l’applicazione è chiusa.',
    ),
  ).toBeDefined();

  // When: disattiva Notifiche
  fireEvent.click(checkbox);

  // Then: esegue push.unsubscribe sul relay e revoca la subscription locale
  await waitFor(() => expect(relay.disiscriviPush).toHaveBeenCalledTimes(1));
  expect(relay.disiscriviPush).toHaveBeenCalledWith(
    'https://push.example.test/app-header-sub',
  );
  expect(unsubscribe).toHaveBeenCalledTimes(1);
  expect(store.getState().notifiche.abilitate).toBe(false);
  expect(store.getState().notifiche.pushStato).toBe('inattiva');
});

it('mostra lo stato e il messaggio di errore push nelle impostazioni quando pushStato è errore', () => {
  // Given
  const store = renderHeader({ abilitate: true, permesso: 'granted' });

  // When
  act(() => {
    store.dispatch(
      pushSincronizzazioneFallita('Server temporaneamente non disponibile.'),
    );
  });

  // Then
  expect(store.getState().notifiche.pushStato).toBe('errore');
  expect(
    screen.getByText('Server temporaneamente non disponibile.'),
  ).toBeDefined();
});

it('chiude il pannello impostazioni quando apre una sotto-modale come Blocco con Passcode', () => {
  // Given
  renderHeader();
  expect(screen.getByText('Impostazioni Tacitus')).toBeDefined();

  // When
  fireEvent.click(screen.getByRole('button', { name: /Blocco con Passcode/i }));

  // Then: la modale Blocco con Passcode si apre e il pannello impostazioni sottostante si chiude
  expect(
    screen.getByRole('heading', { name: /Blocco con Passcode/i }),
  ).toBeDefined();
  expect(screen.queryByText('Impostazioni Tacitus')).toBeNull();
});
