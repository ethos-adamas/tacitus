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
import { pannelloContattiImpostato } from '../../../application/store/navigazioneSlice';
import {
  relayConnesso,
  relayDisconnesso,
} from '../../../application/store/eventi';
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
import { CHANGELOG_LAST_READ_VERSION_KEY } from '../../../infrastructure/version/changelogStorage';
import { version } from '../../../../package.json';
import AppHeader from '../AppHeader';
import { GITHUB_REPO_URL } from '../GitHubLink';

const {
  notificationSoundEnabled,
  playNotificationSound,
  requestNotificationPermission,
  saveNotificationSoundEnabled,
  saveNotificationsEnabled,
} = vi.hoisted(() => ({
  notificationSoundEnabled: vi.fn(() => false),
  playNotificationSound: vi.fn(),
  requestNotificationPermission: vi.fn(),
  saveNotificationSoundEnabled: vi.fn(),
  saveNotificationsEnabled: vi.fn(),
}));
vi.mock('../../../infrastructure/notifications/notifications', () => ({
  notificationPermission: vi.fn(),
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

const category = (name: string) =>
  fireEvent.click(screen.getByRole('button', { name }));
const backToCategories = () =>
  fireEvent.click(screen.getByRole('button', { name: /Indietro/i }));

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
  fireEvent.click(screen.getByLabelText('Impostazioni', { exact: true }));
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
  playNotificationSound.mockReset();
  requestNotificationPermission.mockReset();
  saveNotificationSoundEnabled.mockReset();
  saveNotificationsEnabled.mockReset();
});

it('mantiene il brand visibile e raccoglie ID, azioni e versione pulita nelle impostazioni', () => {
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
  expect(screen.queryByText(`Tacitus v${version}`)).toBeNull();

  // When
  fireEvent.click(screen.getByLabelText('Impostazioni', { exact: true }));

  // Then
  expect(screen.queryByText(tacitusId)).toBeNull();
  expect(screen.getByRole('button', { name: 'Dispositivi' })).toBeDefined();
  expect(screen.getByText(`Tacitus v${version}`)).toBeDefined();
  expect(screen.queryByText(/ethos-adamas/i)).toBeNull();
  category('Identità');
  expect(screen.getByText(tacitusId)).toBeDefined();
  expect(
    screen.getByRole('button', { name: 'Mostra QR e link' }),
  ).toBeDefined();
  expect(screen.getByRole('button', { name: 'Cambia nickname' })).toBeDefined();
  backToCategories();
  category('Privacy e sicurezza');
  expect(
    screen.getByRole('button', { name: 'Blocco con passcode' }),
  ).toBeDefined();
});

it('mostra le opzioni senza testo di aiuto ridondante nello stato predefinito', () => {
  // Given
  renderHeader();
  category('Dati e archiviazione');

  // When / Then
  expect(
    screen.getByRole('checkbox', { name: 'Ricevi foto e file' }),
  ).toBeDefined();
  backToCategories();
  category('Notifiche');
  expect(
    screen
      .getByRole('checkbox', { name: 'Notifiche' })
      .getAttribute('aria-describedby'),
  ).toBeNull();
  expect(document.getElementById('notifications-help')).toBeNull();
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
  category('Notifiche');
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
  category('Notifiche');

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
  category('Notifiche');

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
  category('Notifiche');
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
  category('Notifiche');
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

it('mostra Suono notifiche su desktop senza testo ridondante e lo disabilita finché Notifiche è spento o bloccato', () => {
  // Given: Notifiche disabilitate
  renderHeader({ abilitate: false, permesso: 'default' });
  category('Notifiche');

  // When
  const soundCheckbox = screen.getByRole('checkbox', {
    name: 'Suono notifiche',
  }) as HTMLButtonElement;

  // Then
  expect(soundCheckbox.disabled).toBe(true);
  expect(soundCheckbox.getAttribute('aria-describedby')).toBeNull();
  expect(document.getElementById('notifications-sound-help')).toBeNull();

  // Given: Notifiche negate
  cleanup();
  renderHeader({ abilitate: false, permesso: 'denied' });
  category('Notifiche');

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
  category('Notifiche');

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
  category('Notifiche');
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
  category('Notifiche');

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
  category('Notifiche');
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
    screen.getByText('Notifiche attive anche ad app chiusa.'),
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
  category('Notifiche');

  // When
  act(() => {
    store.dispatch(
      pushSincronizzazioneFallita('Servizio temporaneamente non disponibile.'),
    );
  });

  // Then
  expect(store.getState().notifiche.pushStato).toBe('errore');
  expect(
    screen.getByText('Servizio temporaneamente non disponibile.'),
  ).toBeDefined();
});

it('chiude il pannello impostazioni quando apre una sotto-modale come Blocco con Passcode', async () => {
  // Given
  renderHeader();
  expect(screen.getByText('Impostazioni Tacitus')).toBeDefined();

  // When
  category('Privacy e sicurezza');
  fireEvent.click(screen.getByRole('button', { name: /Blocco con passcode/i }));

  // Then: la modale Blocco con passcode si apre e il pannello impostazioni sottostante si chiude
  expect(
    await screen.findByRole('heading', { name: /Blocco con passcode/i }),
  ).toBeDefined();
  expect(screen.queryByText('Impostazioni Tacitus')).toBeNull();
});

it('apre Cambia nickname chiudendo il pannello impostazioni e mostra .connection su footer solo quando offline o connecting', async () => {
  // Given: connessione offline -> footer mostra data-connection="offline", span.identity-summary e aria-label descrittivo
  const store = createTestStore();
  store.dispatch(identitaLocaleDisponibile({ nickname: 'alice', tacitusId }));
  store.dispatch(relayDisconnesso());
  const { container } = render(
    <Provider store={store}>
      <AppHeader />
    </Provider>,
  );
  const footer = container.querySelector('footer.local-identity')!;
  const trigger = footer.querySelector(
    'button.local-identity-trigger',
  ) as HTMLButtonElement;
  const summary = trigger.querySelector('.identity-summary')!;
  expect(summary.tagName.toLowerCase()).toBe('span');
  expect(trigger.querySelector('div')).toBeNull();
  expect(trigger.getAttribute('aria-label')).toBe(
    'Messaggi salvati (alice), Offline',
  );
  expect(trigger.getAttribute('title')).toBe('Apri messaggi salvati');
  expect(footer.getAttribute('data-connection')).toBe('offline');
  expect(footer.querySelector('.connection')?.textContent).toBe('Offline');

  // When: connessione in corso -> footer mostra "Connessione…" e aria-label aggiornato
  act(() => {
    store.dispatch({ type: 'relay/inConnessione' });
  });
  expect(footer.getAttribute('data-connection')).toBe('connecting');
  expect(footer.querySelector('.connection')?.textContent).toBe('Connessione…');
  expect(trigger.getAttribute('aria-label')).toBe(
    'Messaggi salvati (alice), Connessione in corso',
  );

  // When: connessione online -> data-connection="online", aria-label con nickname ma nessun badge .connection perpetuo
  act(() => {
    store.dispatch(relayConnesso());
  });
  expect(footer.getAttribute('data-connection')).toBe('online');
  expect(footer.querySelector('.connection')).toBeNull();
  expect(trigger.getAttribute('aria-label')).toBe('Messaggi salvati (alice)');
  expect(screen.queryByText('online')).toBeNull();

  // When: apre Impostazioni e clicca "Cambia nickname"
  const settingsButton = screen.getByLabelText('Impostazioni', { exact: true });
  fireEvent.click(settingsButton);
  category('Identità');
  fireEvent.click(screen.getByRole('button', { name: 'Cambia nickname' }));

  // Then: il pannello impostazioni si chiude e si apre la modale Cambia nickname
  expect(screen.queryByText('Impostazioni Tacitus')).toBeNull();
  expect(
    await screen.findByRole('heading', { name: 'Cambia nickname' }),
  ).toBeDefined();

  // When: chiude la modale Cambia nickname
  fireEvent.click(screen.getByRole('button', { name: 'Annulla' }));

  // Then: il focus ritorna sul pulsante Impostazioni e non cade su document.body
  await waitFor(() => expect(document.activeElement).toBe(settingsButton));
});

it('ripristina il focus su Impostazioni alla chiusura di ShareIdentityDialog, AppLockSettingsDialog e LinkedDevicesDialog', async () => {
  // Given
  const store = createTestStore();
  store.dispatch(identitaLocaleDisponibile({ nickname: 'alice', tacitusId }));
  store.dispatch(relayConnesso());
  render(
    <Provider store={store}>
      <AppHeader />
    </Provider>,
  );
  const settingsButton = screen.getByLabelText('Impostazioni', { exact: true });

  // When: apre e chiude "Mostra QR e link"
  fireEvent.click(settingsButton);
  category('Identità');
  fireEvent.click(screen.getByRole('button', { name: 'Mostra QR e link' }));
  expect(
    await screen.findByRole('heading', { name: 'Il tuo contatto Tacitus' }),
  ).toBeDefined();
  fireEvent.click(screen.getAllByRole('button', { name: 'Chiudi' }).at(-1)!);

  // Then: focus sul pulsante Impostazioni
  await waitFor(() => expect(document.activeElement).toBe(settingsButton));

  // When: apre e chiude "Blocco con passcode"
  fireEvent.click(settingsButton);
  category('Privacy e sicurezza');
  fireEvent.click(screen.getByRole('button', { name: /Blocco con passcode/i }));
  expect(
    await screen.findByRole('heading', { name: /Blocco con passcode/i }),
  ).toBeDefined();
  fireEvent.click(screen.getByRole('button', { name: 'Chiudi' }));

  // Then: focus sul pulsante Impostazioni
  await waitFor(() => expect(document.activeElement).toBe(settingsButton));

  // When: apre e chiude "Dispositivi"
  fireEvent.click(settingsButton);
  fireEvent.click(screen.getByRole('button', { name: 'Dispositivi' }));
  expect(
    await screen.findByRole('heading', { name: 'Dispositivi' }),
  ).toBeDefined();
  fireEvent.click(screen.getAllByRole('button', { name: 'Chiudi' }).at(-1)!);

  // Then: focus sul pulsante Impostazioni
  await waitFor(() => expect(document.activeElement).toBe(settingsButton));
});

const stubMemoryLocalStorage = (initialEntries?: Record<string, string>) => {
  const storage = new Map<string, string>(
    initialEntries ? Object.entries(initialEntries) : [],
  );
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
    clear: () => storage.clear(),
  });
  return storage;
};

it('mostra il badge non letto sul pulsante Novità e il link GitHub, apre la cronologia e persiste la lettura in localStorage', async () => {
  // Given: client nuovo senza ultima versione letta in localStorage
  const storage = stubMemoryLocalStorage();
  const store = createTestStore();
  store.dispatch(identitaLocaleDisponibile({ nickname: 'alice', tacitusId }));

  // When
  render(
    <Provider store={store}>
      <AppHeader />
    </Provider>,
  );

  // Then: link GitHub presente e pulsante Novità in stato non letto con puntino
  const githubLink = screen.getByRole('link', {
    name: 'Apri Tacitus su GitHub',
  });
  expect(githubLink.getAttribute('href')).toBe(GITHUB_REPO_URL);
  expect(githubLink.getAttribute('href')).toBe(
    'https://github.com/ethos-adamas/tacitus',
  );
  expect(githubLink.getAttribute('target')).toBe('_blank');
  expect(githubLink.getAttribute('rel')).toBe('noopener noreferrer');

  const changelogButton = screen.getByRole('button', {
    name: 'Novità della versione (nuove da leggere)',
  });
  expect(changelogButton.getAttribute('data-unread')).toBe('true');
  expect(changelogButton.querySelector('.changelog-unread-dot')).not.toBeNull();

  const settingsButton = screen.getByLabelText('Impostazioni', { exact: true });
  expect(settingsButton.querySelector('.changelog-unread-dot')).toBeNull();

  // When: clicca il pulsante Novità nell'intestazione
  fireEvent.click(changelogButton);

  // Then: si apre ChangelogDialog con v3.4.0 dal CHANGELOG reale, versione corrente espansa e marcata Nuova, versioni precedenti chiuse, senza link GitHub né descrizione ridondante
  expect(
    await screen.findByRole('heading', { name: 'Novità e versioni' }),
  ).toBeDefined();
  expect(
    screen.queryByText('Cosa è cambiato in Tacitus versione dopo versione.'),
  ).toBeNull();
  expect(document.querySelector('.changelog-footer a')).toBeNull();
  const v340Heading = await screen.findByRole('heading', {
    name: /^v3\.4\.0\b/,
  });
  expect(
    v340Heading
      .querySelector('button.changelog-release-toggle')
      ?.getAttribute('aria-expanded'),
  ).toBe('false');
  const currentHeading = screen.getByRole('heading', {
    name: new RegExp(`^v${version.replaceAll('.', '\\.')}\\b`),
  });
  expect(
    currentHeading
      .querySelector('button.changelog-release-toggle')
      ?.getAttribute('aria-expanded'),
  ).toBe('true');
  const currentReleaseArticle = currentHeading.closest(
    'article.changelog-release',
  );
  expect(
    currentReleaseArticle?.querySelector('.changelog-release-new')?.textContent,
  ).toBe('Nuova');
  expect(storage.get(CHANGELOG_LAST_READ_VERSION_KEY)).toBe(version);
  expect(changelogButton.getAttribute('data-unread')).toBe('false');
  expect(changelogButton.getAttribute('aria-label')).toBe(
    'Novità e cronologia delle versioni',
  );
  expect(changelogButton.querySelector('.changelog-unread-dot')).toBeNull();

  // When: chiude la modale Novità dal pulsante Chiudi nel footer
  const closeButton = document.querySelector(
    '.changelog-footer button',
  ) as HTMLButtonElement;
  fireEvent.click(closeButton);

  // Then: il focus ritorna sul pulsante Novità nell'intestazione
  await waitFor(() => expect(document.activeElement).toBe(changelogButton));
});

it('mostra "Novità" nel footer delle Impostazioni prima della lettura e "Letto" dopo, con GitHub solo in intestazione', async () => {
  // Given: client aggiornato da una versione precedente (3.3.0)
  const storage = stubMemoryLocalStorage({
    [CHANGELOG_LAST_READ_VERSION_KEY]: '3.3.0',
  });
  const store = createTestStore();
  store.dispatch(identitaLocaleDisponibile({ nickname: 'alice', tacitusId }));
  render(
    <Provider store={store}>
      <AppHeader />
    </Provider>,
  );
  const settingsButton = screen.getByLabelText('Impostazioni', { exact: true });

  // When: apre Impostazioni prima di leggere le novità
  fireEvent.click(settingsButton);

  // Then: il footer mostra il pulsante Novità, il link GitHub resta solo nell’intestazione
  const settingsChangelogButton = document.querySelector(
    '.settings-changelog-button',
  ) as HTMLButtonElement;
  expect(settingsChangelogButton).not.toBeNull();
  expect(settingsChangelogButton.getAttribute('data-unread')).toBe('true');
  expect(settingsChangelogButton.textContent).toContain(`Tacitus v${version}`);
  expect(
    settingsChangelogButton.querySelector('.changelog-status-badge')
      ?.textContent,
  ).toBe('Novità');

  expect(
    document.querySelector('.settings-panel a[href*="github.com"]'),
  ).toBeNull();
  const links = document.querySelectorAll(`a[href="${GITHUB_REPO_URL}"]`);
  expect(links).toHaveLength(1);
  expect(links[0].closest('.app-header')).not.toBeNull();
  expect(links[0].getAttribute('target')).toBe('_blank');
  expect(links[0].getAttribute('rel')).toBe('noopener noreferrer');

  // When: clicca il pulsante nel footer per aprire le novità
  fireEvent.click(settingsChangelogButton);

  // Then: Impostazioni si chiude, ChangelogDialog si apre e persiste la versione corrente
  expect(document.querySelector('.settings-panel')).toBeNull();
  expect(
    await screen.findByRole('heading', { name: 'Novità e versioni' }),
  ).toBeDefined();
  expect(storage.get(CHANGELOG_LAST_READ_VERSION_KEY)).toBe(version);

  // When: chiude ChangelogDialog e riapre Impostazioni
  const closeButton = document.querySelector(
    '.changelog-footer button',
  ) as HTMLButtonElement;
  fireEvent.click(closeButton);
  await waitFor(() => expect(document.activeElement).toBe(settingsButton));
  fireEvent.click(settingsButton);

  // Then: il footer ora mostra badge "Letto" e data-unread="false"
  const updatedFooterButton = document.querySelector(
    '.settings-changelog-button',
  ) as HTMLButtonElement;
  expect(updatedFooterButton.getAttribute('data-unread')).toBe('false');
  expect(
    updatedFooterButton.querySelector('.changelog-status-badge.read')
      ?.textContent,
  ).toBe('Letto');
});

it('mostra il puntino non letto sul pulsante Impostazioni quando la barra laterale è ridotta', () => {
  // Given: client con novità non lette e barra laterale ridotta
  stubMemoryLocalStorage();
  const store = createTestStore();
  store.dispatch(identitaLocaleDisponibile({ nickname: 'alice', tacitusId }));
  store.dispatch(pannelloContattiImpostato(true));

  // When
  render(
    <Provider store={store}>
      <AppHeader />
    </Provider>,
  );

  // Then: Impostazioni resta visibile (senza classe changelog-trigger) e mostra .changelog-unread-dot
  const settingsButton = screen.getByLabelText('Impostazioni', { exact: true });
  expect(settingsButton.classList.contains('changelog-trigger')).toBe(false);
  expect(settingsButton.querySelector('.changelog-unread-dot')).not.toBeNull();
});

it('attiva Ultra Privacy e anteprime separatamente solo su richiesta', () => {
  // Given
  renderHeader();
  const privacy = () => screen.getByRole('checkbox', { name: 'Ultra Privacy' });
  const preview = () =>
    screen.getByRole('checkbox', { name: 'Anteprima ultimo messaggio' });
  category('Privacy e sicurezza');
  expect(privacy().getAttribute('aria-checked')).toBe('false');

  // When
  fireEvent.click(privacy());
  expect(privacy().getAttribute('aria-checked')).toBe('true');
  backToCategories();
  category('Aspetto e chat');
  expect(preview().getAttribute('aria-checked')).toBe('false');
  fireEvent.click(preview());
  backToCategories();
  category('Privacy e sicurezza');
  fireEvent.click(privacy());

  // Then
  expect(privacy().getAttribute('aria-checked')).toBe('false');
  backToCategories();
  category('Aspetto e chat');
  expect(preview().getAttribute('aria-checked')).toBe('true');
});
