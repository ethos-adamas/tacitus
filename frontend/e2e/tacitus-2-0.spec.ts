import {
  expect,
  test,
  type Browser,
  type BrowserContext,
  type Page,
} from '@playwright/test';

type Persona = {
  context: BrowserContext;
  nickname: string;
  page: Page;
  tacitusId: string;
};

declare global {
  interface Window {
    __tacitus20Notifications?: string[];
    __tacitus20SoundOscillators?: number;
  }
}

const readTacitusId = async (page: Page): Promise<string> => {
  await page.getByLabel('Impostazioni Tacitus', { exact: true }).click();
  const tacitusId = await page
    .locator('.settings-content .identity code')
    .innerText();
  await page.keyboard.press('Escape');
  return tacitusId;
};

const createPersonaInContext = async (
  context: BrowserContext,
  nickname: string,
): Promise<Persona> => {
  const page = await context.newPage();
  await page.goto('/');
  await page.getByLabel('Nickname immutabile').fill(nickname);
  await page.getByRole('button', { name: 'Crea Identità' }).click();
  await expect(page.locator('.connection')).toHaveText('online', {
    timeout: 15_000,
  });
  const tacitusId = await readTacitusId(page);
  return { context, nickname, page, tacitusId };
};

const createPersona = async (
  browser: Browser,
  nickname: string,
): Promise<Persona> => {
  const { viewport, isMobile, hasTouch, deviceScaleFactor, userAgent } =
    test.info().project.use;
  const context = await browser.newContext({
    viewport,
    isMobile,
    hasTouch,
    deviceScaleFactor,
    userAgent,
  });
  return createPersonaInContext(context, nickname);
};

const addContact = async (page: Page, tacitusId: string): Promise<void> => {
  await page.locator('.panel-title .add').click();
  await page
    .getByRole('textbox', { name: 'Tacitus ID', exact: true })
    .fill(tacitusId);
  await page.getByRole('button', { name: 'Aggiungi', exact: true }).click();
};

const matchContacts = async (alice: Persona, bob: Persona): Promise<void> => {
  await addContact(alice.page, bob.tacitusId);
  await addContact(bob.page, alice.tacitusId);
  await expect(
    alice.page.getByRole('button', {
      name: new RegExp(`${bob.nickname}, Sessione sicura`),
    }),
  ).toBeVisible({ timeout: 15_000 });
  await expect(
    bob.page.getByRole('button', {
      name: new RegExp(`${alice.nickname}, Sessione sicura`),
    }),
  ).toBeVisible({ timeout: 15_000 });
};

const closePersonas = async (...personas: Persona[]): Promise<void> => {
  await Promise.all(personas.map(persona => persona.context.close()));
};

const ensureConversationListVisible = async (page: Page): Promise<void> => {
  const back = page.getByRole('button', { name: 'Torna alle Conversazioni' });
  if (await back.isVisible()) await back.click();
};

const openGroupIfClosed = async (
  page: Page,
  groupName: string,
): Promise<void> => {
  const heading = page
    .locator('.conversation-title')
    .getByRole('button', { name: groupName, exact: true });
  if (!(await heading.isVisible())) {
    await page
      .getByRole('button', { name: new RegExp(`^${groupName},`) })
      .click();
  }
};

const hasSavedReconnectReceipt = async (
  page: Page,
  peerId: string,
): Promise<boolean> =>
  page.evaluate(async targetId => {
    const path = '/src/infrastructure/persistence/localPersistence.ts';
    const { loadIdentity, loadState } = await import(path);
    const identity = await loadIdentity();
    if (!identity) return false;
    const state = await loadState(identity);
    return (
      state?.relazioni.contatti[
        targetId as keyof typeof state.relazioni.contatti
      ]?.ricevutaRiconnessione !== undefined
    );
  }, peerId);

test.describe('Tacitus 2.0.0', () => {
  test('i Contatti 2.0.0 si riattivano automaticamente dopo la scadenza del relay senza premere Riattiva', async ({
    browser,
  }) => {
    test.setTimeout(90_000);
    // Given: two 2.0.0 peers match and exchange signed reconnect receipts
    const alice = await createPersona(browser, 'alice_autoreconn');
    const bob = await createPersona(browser, 'bob_autoreconn');
    await matchContacts(alice, bob);

    await expect
      .poll(() => hasSavedReconnectReceipt(alice.page, bob.tacitusId))
      .toBe(true);
    await expect
      .poll(() => hasSavedReconnectReceipt(bob.page, alice.tacitusId))
      .toBe(true);

    await alice.page.getByRole('button', { name: /bob_autoreconn/ }).click();
    await alice.page.getByLabel('Messaggio').fill('prima della disconnessione');
    await alice.page
      .getByRole('button', { name: 'Invia', exact: true })
      .click();
    await bob.page.getByRole('button', { name: /alice_autoreconn/ }).click();
    await expect(
      bob.page.getByText('prima della disconnessione', { exact: true }),
    ).toBeVisible();

    // When: both disconnect past the 30-second relay grace period, then reconnect sequentially
    await Promise.all([
      alice.page.goto('about:blank'),
      bob.page.goto('about:blank'),
    ]);
    await new Promise(resolve => setTimeout(resolve, 31_000));

    await alice.page.goto('/');
    await expect(alice.page.locator('.connection')).toHaveText('online', {
      timeout: 15_000,
    });
    await expect(
      alice.page.getByRole('button', {
        name: /bob_autoreconn, In attesa del Contatto/,
      }),
    ).toBeVisible({ timeout: 15_000 });
    await alice.page.getByRole('button', { name: /bob_autoreconn/ }).click();
    await expect(
      alice.page.getByRole('button', { name: 'Riattiva', exact: true }),
    ).toHaveCount(0);

    await bob.page.goto('/');

    // Then: both automatically reach Sessione sicura without clicking Riattiva
    await expect(alice.page.getByLabel('Messaggio')).toBeEnabled({
      timeout: 15_000,
    });
    await expect(
      bob.page.getByRole('button', {
        name: /alice_autoreconn, Sessione sicura/,
      }),
    ).toBeVisible({ timeout: 15_000 });
    await expect(
      bob.page.getByRole('button', { name: 'Riattiva', exact: true }),
    ).toHaveCount(0);

    await bob.page.getByRole('button', { name: /alice_autoreconn/ }).click();
    await expect(
      bob.page.getByText('prima della disconnessione', { exact: true }),
    ).toBeVisible();
    await bob.page
      .getByLabel('Messaggio')
      .fill('dopo riconnessione automatica');
    await bob.page.getByRole('button', { name: 'Invia', exact: true }).click();
    await expect(
      alice.page.getByText('dopo riconnessione automatica', { exact: true }),
    ).toBeVisible();

    // And: reloading while peer stays online also restores Sessione sicura immediately
    await alice.page.reload();
    await expect(
      alice.page.getByRole('button', {
        name: /bob_autoreconn, Sessione sicura/,
      }),
    ).toBeVisible({ timeout: 15_000 });

    await closePersonas(alice, bob);
  });

  test('Suono notifiche nelle Impostazioni si abilita con Notifiche, persiste al reload e suona solo su notifica desktop', async ({
    browser,
  }) => {
    // Given
    const { viewport, isMobile, hasTouch, deviceScaleFactor, userAgent } =
      test.info().project.use;
    const aliceContext = await browser.newContext({
      viewport,
      isMobile,
      hasTouch,
      deviceScaleFactor,
      userAgent,
    });
    await aliceContext.addInitScript(() => {
      const PERMISSION_STORAGE_KEY = '__tacitus20MockNotificationPermission';
      window.__tacitus20Notifications = [];
      window.__tacitus20SoundOscillators = 0;

      class FakeNotification {
        static get permission(): NotificationPermission {
          const stored = sessionStorage.getItem(PERMISSION_STORAGE_KEY);
          return stored === 'granted' || stored === 'denied'
            ? stored
            : 'default';
        }
        static requestPermission =
          async (): Promise<NotificationPermission> => {
            sessionStorage.setItem(PERMISSION_STORAGE_KEY, 'granted');
            return 'granted';
          };
        onclick: (() => void) | null = null;
        constructor(_title: string, options?: NotificationOptions) {
          window.__tacitus20Notifications?.push(options?.body ?? '');
        }
        close = () => undefined;
      }

      class FakeAudioContext {
        state: AudioContextState = 'running';
        currentTime = 0;
        destination = {};
        resume = async () => {
          this.state = 'running';
        };
        createOscillator = () => ({
          type: 'sine' as OscillatorType,
          frequency: { setValueAtTime: () => undefined },
          connect: () => undefined,
          start: () => {
            window.__tacitus20SoundOscillators =
              (window.__tacitus20SoundOscillators ?? 0) + 1;
          },
          stop: () => undefined,
        });
        createGain = () => ({
          gain: {
            setValueAtTime: () => undefined,
            linearRampToValueAtTime: () => undefined,
            exponentialRampToValueAtTime: () => undefined,
          },
          connect: () => undefined,
        });
      }

      Object.defineProperty(window, 'Notification', {
        configurable: true,
        value: FakeNotification,
      });
      Object.defineProperty(window, 'AudioContext', {
        configurable: true,
        value: FakeAudioContext,
      });
      Object.defineProperty(document, 'hasFocus', {
        configurable: true,
        value: () => false,
      });
    });

    const alice = await createPersonaInContext(aliceContext, 'alice_sound');
    const bob = await createPersona(browser, 'bob_sound');
    await matchContacts(alice, bob);

    await bob.page.getByRole('button', { name: /alice_sound/ }).click();

    // When: opening Settings before enabling Notifiche
    await alice.page
      .getByLabel('Impostazioni Tacitus', { exact: true })
      .click();
    const notifyCheckbox = alice.page.getByRole('checkbox', {
      name: 'Notifiche',
      exact: true,
    });
    const soundCheckbox = alice.page.getByRole('checkbox', {
      name: 'Suono notifiche',
      exact: true,
    });

    // Then: Suono notifiche is visible, unchecked, and disabled while Notifiche is off
    await expect(notifyCheckbox).not.toBeChecked();
    await expect(soundCheckbox).toBeVisible();
    await expect(soundCheckbox).not.toBeChecked();
    await expect(soundCheckbox).toBeDisabled();

    // When: enabling Notifiche and then Suono notifiche
    await notifyCheckbox.check();
    await expect(soundCheckbox).toBeEnabled();
    await soundCheckbox.check();

    // Then: preference is stored and preview chime plays immediately
    await expect(soundCheckbox).toBeChecked();
    expect(
      await alice.page.evaluate(() =>
        localStorage.getItem('tacitus.v3.notifications.sound'),
      ),
    ).toBe('true');
    await expect
      .poll(() =>
        alice.page.evaluate(() => window.__tacitus20SoundOscillators ?? 0),
      )
      .toBeGreaterThanOrEqual(2);

    // When: reloading and receiving an unfocused desktop notification
    await alice.page.reload();
    await expect(
      alice.page.getByRole('button', { name: /bob_sound, Sessione sicura/ }),
    ).toBeVisible({ timeout: 15_000 });
    await alice.page
      .getByLabel('Impostazioni Tacitus', { exact: true })
      .click();
    await expect(
      alice.page.getByRole('checkbox', { name: 'Notifiche', exact: true }),
    ).toBeChecked();
    await expect(
      alice.page.getByRole('checkbox', {
        name: 'Suono notifiche',
        exact: true,
      }),
    ).toBeChecked();
    await alice.page.keyboard.press('Escape');

    await bob.page.getByLabel('Messaggio').fill('messaggio con suono');
    await bob.page.getByRole('button', { name: 'Invia', exact: true }).click();

    // Then: desktop notification and chime both fire
    await expect
      .poll(() =>
        alice.page.evaluate(() => window.__tacitus20Notifications?.length ?? 0),
      )
      .toBe(1);
    await expect
      .poll(() =>
        alice.page.evaluate(() => window.__tacitus20SoundOscillators ?? 0),
      )
      .toBeGreaterThanOrEqual(2);
    const soundCountAfterNotify = await alice.page.evaluate(
      () => window.__tacitus20SoundOscillators ?? 0,
    );

    // When: turning Suono notifiche off, notifications stay active without sound
    await alice.page
      .getByLabel('Impostazioni Tacitus', { exact: true })
      .click();
    await alice.page
      .getByRole('checkbox', { name: 'Suono notifiche', exact: true })
      .uncheck();
    await alice.page.keyboard.press('Escape');

    await bob.page.getByLabel('Messaggio').fill('messaggio silenzioso');
    await bob.page.getByRole('button', { name: 'Invia', exact: true }).click();

    // Then
    await expect
      .poll(() =>
        alice.page.evaluate(() => window.__tacitus20Notifications?.length ?? 0),
      )
      .toBe(2);
    await alice.page.evaluate(
      () => new Promise(resolve => setTimeout(resolve, 25)),
    );
    expect(
      await alice.page.evaluate(() => window.__tacitus20SoundOscillators ?? 0),
    ).toBe(soundCountAfterNotify);

    await closePersonas(alice, bob);
  });

  test('la maniglia della sidebar aggiorna --sidebar-width su desktop e persiste; su mobile è nascosta con vista singola', async ({
    browser,
  }) => {
    // Given
    const aliceContext = await browser.newContext({
      viewport: { width: 1280, height: 800 },
    });
    const alice = await createPersonaInContext(aliceContext, 'alice_sidebar');
    const bob = await createPersona(browser, 'bob_sidebar');
    await matchContacts(alice, bob);

    const shell = alice.page.locator('.app-shell');
    const resizer = alice.page.getByRole('separator', {
      name: 'Ridimensiona elenco Conversazioni',
    });

    await expect(resizer).toBeVisible();
    expect(
      await shell.evaluate(el =>
        (el as HTMLElement).style.getPropertyValue('--sidebar-width'),
      ),
    ).toBe('340px');

    // When: dragging the desktop resize handle right by 90px
    const handleBox = await resizer.boundingBox();
    expect(handleBox).toBeTruthy();
    const startX = handleBox!.x + handleBox!.width / 2;
    const startY = handleBox!.y + handleBox!.height / 2;
    await alice.page.mouse.move(startX, startY);
    await alice.page.mouse.down();
    await alice.page.mouse.move(startX + 90, startY, { steps: 5 });
    await alice.page.mouse.up();

    // Then: --sidebar-width updates live, matches DOM width, and persists across reload
    const updatedWidth = await shell.evaluate(el =>
      (el as HTMLElement).style.getPropertyValue('--sidebar-width'),
    );
    const numericWidth = Number.parseInt(updatedWidth, 10);
    expect(numericWidth).toBeGreaterThanOrEqual(420);
    expect(numericWidth).toBeLessThanOrEqual(440);
    expect(await resizer.getAttribute('aria-valuenow')).toBe(
      String(numericWidth),
    );
    expect(
      await alice.page.evaluate(() =>
        localStorage.getItem('tacitus.v3.sidebar.width'),
      ),
    ).toBe(String(numericWidth));
    const listBox = await alice.page
      .getByRole('complementary', { name: 'Conversazioni' })
      .boundingBox();
    expect(Math.abs(listBox!.width - numericWidth)).toBeLessThanOrEqual(2);

    await alice.page.reload();
    await expect(alice.page.locator('.connection')).toHaveText('online', {
      timeout: 15_000,
    });
    expect(
      await shell.evaluate(el =>
        (el as HTMLElement).style.getPropertyValue('--sidebar-width'),
      ),
    ).toBe(updatedWidth);

    // When: switching to a mobile viewport (<= 720px)
    await alice.page.setViewportSize({ width: 390, height: 844 });

    // Then: resize handle is hidden and single-view navigation stays intact
    await expect(resizer).toBeHidden();
    const sidebar = alice.page.getByRole('complementary', {
      name: 'Conversazioni',
    });
    const conversation = alice.page.locator('section.conversation');
    await expect(sidebar).toBeVisible();
    await expect(conversation).toBeHidden();

    await alice.page.getByRole('button', { name: /bob_sidebar/ }).click();
    await expect(conversation).toBeVisible();
    await expect(sidebar).toBeHidden();

    await alice.page
      .getByRole('button', { name: 'Torna alle Conversazioni' })
      .click();
    await expect(sidebar).toBeVisible();
    await expect(conversation).toBeHidden();

    await closePersonas(alice, bob);
  });

  test('ciclo completo Gruppo E2EE con 3 contesti: inviti, tab Creatore, online-only, rimozione, re-invito e scioglimento', async ({
    browser,
  }) => {
    test.setTimeout(120_000);
    // Given: Alice matches Bob and Carol in 1-to-1 Contatti (Bob and Carol are not 1-to-1 contacts)
    const alice = await createPersona(browser, 'alice_grp');
    const bob = await createPersona(browser, 'bob_grp');
    const carol = await createPersona(browser, 'carol_grp');
    await matchContacts(alice, bob);
    await matchContacts(alice, carol);

    // When: Alice creates a Group inviting Bob and Carol
    await alice.page
      .getByRole('button', { name: 'Crea Gruppo', exact: true })
      .click();
    await alice.page.getByLabel('Nome del Gruppo').fill('Studio Olivetti');
    await alice.page.getByRole('checkbox', { name: 'bob_grp' }).check();
    await alice.page.getByRole('checkbox', { name: 'carol_grp' }).check();
    await alice.page
      .getByRole('dialog')
      .getByRole('button', { name: 'Crea Gruppo' })
      .click();

    // Then: Creator modal shows ONLY pending invitees when 0 members have joined
    await expect(
      alice.page
        .locator('.conversation-title')
        .getByRole('button', { name: 'Studio Olivetti', exact: true }),
    ).toBeVisible();
    await alice.page
      .getByRole('button', { name: 'Impostazioni del Gruppo', exact: true })
      .click();
    const aliceDialog = alice.page.getByRole('dialog');
    await expect(aliceDialog.getByRole('tablist')).toHaveCount(0);
    await expect(
      aliceDialog.getByRole('tab', { name: /Aggiunti/ }),
    ).toHaveCount(0);
    await expect(
      aliceDialog.getByRole('heading', { name: 'In attesa (2)' }),
    ).toBeVisible();
    await expect(aliceDialog.getByText('bob_grp')).toBeVisible();
    await expect(aliceDialog.getByText('carol_grp')).toBeVisible();
    await aliceDialog.getByRole('button', { name: 'Chiudi' }).last().click();

    // When: Bob accepts the invite
    const bobInvite = bob.page.locator('.group-invite', {
      hasText: 'Studio Olivetti',
    });
    await expect(bobInvite).toBeVisible({ timeout: 15_000 });
    await bobInvite.getByRole('button', { name: 'Accetta' }).click();
    await openGroupIfClosed(bob.page, 'Studio Olivetti');
    await expect(
      bob.page.locator('.conversation-title').getByText('2 online'),
    ).toBeVisible({
      timeout: 15_000,
    });
    await expect(bob.page.getByLabel('Messaggio')).toBeEnabled({
      timeout: 15_000,
    });

    // Then: Creator modal shows both Aggiunti (1) and In attesa (1)
    await expect(
      alice.page.locator('.conversation-title').getByText('2 online'),
    ).toBeVisible({
      timeout: 15_000,
    });
    await alice.page
      .getByRole('button', { name: 'Impostazioni del Gruppo', exact: true })
      .click();
    await expect(aliceDialog.getByRole('tablist')).toBeVisible();
    await expect(
      aliceDialog.getByRole('tab', { name: 'Aggiunti (1)' }),
    ).toBeVisible();
    const pendingOneTab = aliceDialog.getByRole('tab', {
      name: 'In attesa (1)',
    });
    await expect(pendingOneTab).toBeVisible();
    await expect(aliceDialog.getByRole('tabpanel')).toContainText('bob_grp');
    await pendingOneTab.click();
    await expect(aliceDialog.getByRole('tabpanel')).toContainText('carol_grp');
    await aliceDialog.getByRole('button', { name: 'Chiudi' }).last().click();

    // When: Carol accepts the invite
    const carolInvite = carol.page.locator('.group-invite', {
      hasText: 'Studio Olivetti',
    });
    await expect(carolInvite).toBeVisible({ timeout: 15_000 });
    await carolInvite.getByRole('button', { name: 'Accetta' }).click();
    await openGroupIfClosed(carol.page, 'Studio Olivetti');
    await expect(
      carol.page.locator('.conversation-title').getByText('3 online'),
    ).toBeVisible({
      timeout: 15_000,
    });
    await expect(carol.page.getByLabel('Messaggio')).toBeEnabled({
      timeout: 15_000,
    });

    // Then: In attesa (0) remains visible and displays '0 contatti in attesa'
    await expect(
      alice.page.locator('.conversation-title').getByText('3 online'),
    ).toBeVisible({
      timeout: 15_000,
    });
    await alice.page
      .getByRole('button', { name: 'Impostazioni del Gruppo', exact: true })
      .click();
    await expect(
      aliceDialog.getByRole('tab', { name: 'Aggiunti (2)' }),
    ).toBeVisible();
    const pendingZeroTab = aliceDialog.getByRole('tab', {
      name: 'In attesa (0)',
    });
    await expect(pendingZeroTab).toBeVisible();
    await pendingZeroTab.click();
    await expect(aliceDialog.getByText('0 contatti in attesa')).toBeVisible();
    await aliceDialog.getByRole('button', { name: 'Chiudi' }).last().click();

    // And: Non-creator sees Creatore badge without pending invites or creator controls
    await carol.page
      .getByRole('button', { name: 'Impostazioni del Gruppo', exact: true })
      .click();
    const carolDialog = carol.page.getByRole('dialog');
    await expect(carolDialog.getByRole('tablist')).toHaveCount(0);
    await expect(carolDialog.getByText('Creatore')).toBeVisible();
    await expect(carolDialog.getByText(/In attesa/)).toHaveCount(0);
    await expect(
      carolDialog.getByRole('button', { name: 'Elimina Gruppo' }),
    ).toHaveCount(0);
    await carolDialog.getByRole('button', { name: 'Chiudi' }).last().click();

    // When: Carol goes offline while Alice and Bob exchange encrypted group messages
    await carol.page.goto('about:blank');
    await expect(
      alice.page.locator('.conversation-title').getByText('2 online'),
    ).toBeVisible({
      timeout: 15_000,
    });
    await expect(
      bob.page.locator('.conversation-title').getByText('2 online'),
    ).toBeVisible({
      timeout: 15_000,
    });
    await expect(alice.page.getByLabel('Messaggio')).toBeEnabled({
      timeout: 15_000,
    });
    await expect(bob.page.getByLabel('Messaggio')).toBeEnabled({
      timeout: 15_000,
    });

    await alice.page
      .getByLabel('Messaggio')
      .fill('messaggio mentre carol offline');
    await alice.page
      .getByRole('button', { name: 'Invia', exact: true })
      .click();
    await expect(
      bob.page.getByText('messaggio mentre carol offline', { exact: true }),
    ).toBeVisible({ timeout: 15_000 });

    await bob.page.getByLabel('Messaggio').fill('risposta solo per presenti');
    await bob.page.getByRole('button', { name: 'Invia', exact: true }).click();
    await expect(
      alice.page.getByText('risposta solo per presenti', { exact: true }),
    ).toBeVisible({ timeout: 15_000 });

    // When: Carol reconnects to the group
    await carol.page.goto('/');
    await expect(carol.page.locator('.connection')).toHaveText('online', {
      timeout: 15_000,
    });
    await carol.page.getByRole('button', { name: /^Studio Olivetti,/ }).click();
    await expect(
      carol.page.locator('.conversation-title').getByText('3 online'),
    ).toBeVisible({
      timeout: 15_000,
    });
    await expect(
      alice.page.locator('.conversation-title').getByText('3 online'),
    ).toBeVisible({
      timeout: 15_000,
    });
    await expect(
      bob.page.locator('.conversation-title').getByText('3 online'),
    ).toBeVisible({
      timeout: 15_000,
    });
    await expect(alice.page.getByLabel('Messaggio')).toBeEnabled({
      timeout: 15_000,
    });
    await expect(carol.page.getByLabel('Messaggio')).toBeEnabled({
      timeout: 15_000,
    });

    // Then: Carol does NOT see missed messages, only subsequent ones
    await expect(
      carol.page.getByText('messaggio mentre carol offline', { exact: true }),
    ).toHaveCount(0);
    await expect(
      carol.page.getByText('risposta solo per presenti', { exact: true }),
    ).toHaveCount(0);

    await alice.page
      .getByLabel('Messaggio')
      .fill('messaggio dopo rientro carol');
    await alice.page
      .getByRole('button', { name: 'Invia', exact: true })
      .click();
    await expect(
      carol.page.getByText('messaggio dopo rientro carol', { exact: true }),
    ).toBeVisible({ timeout: 15_000 });
    await expect(
      bob.page.getByText('messaggio dopo rientro carol', { exact: true }),
    ).toBeVisible({ timeout: 15_000 });

    // When: Creator removes Carol
    await alice.page
      .getByRole('button', { name: 'Impostazioni del Gruppo', exact: true })
      .click();
    await aliceDialog
      .getByRole('button', { name: 'Rimuovi carol_grp', exact: true })
      .click();
    await alice.page
      .getByRole('button', { name: 'Rimuovi dal Gruppo', exact: true })
      .click();
    await aliceDialog.getByRole('button', { name: 'Chiudi' }).last().click();

    // Then: Carol enters read-only state preserving local history
    await expect(
      carol.page.getByText(
        'Sei stato rimosso dal Gruppo — cronologia locale in sola lettura.',
      ),
    ).toBeVisible({ timeout: 15_000 });
    await expect(
      carol.page.getByPlaceholder('Cronologia in sola lettura'),
    ).toBeDisabled();
    await expect(
      carol.page.getByText('messaggio dopo rientro carol', { exact: true }),
    ).toBeVisible();
    await expect(
      alice.page.locator('.conversation-title').getByText('2 online'),
    ).toBeVisible({
      timeout: 15_000,
    });
    await expect(
      bob.page.locator('.conversation-title').getByText('2 online'),
    ).toBeVisible({
      timeout: 15_000,
    });

    // When: Creator re-invites Carol and Carol accepts
    await ensureConversationListVisible(carol.page);
    await alice.page
      .getByRole('button', { name: 'Impostazioni del Gruppo', exact: true })
      .click();
    await aliceDialog
      .getByRole('button', { name: 'Invita carol_grp', exact: true })
      .click();
    await expect(
      aliceDialog.getByRole('tab', { name: 'In attesa (1)' }),
    ).toBeVisible({ timeout: 10_000 });
    await aliceDialog.getByRole('button', { name: 'Chiudi' }).last().click();

    await expect(carolInvite).toBeVisible({ timeout: 15_000 });
    await carolInvite.getByRole('button', { name: 'Accetta' }).click();
    await openGroupIfClosed(carol.page, 'Studio Olivetti');

    // Then: Carol returns active with local history intact and exchanges encrypted messages
    await expect(
      carol.page.locator('.conversation-title').getByText('3 online'),
    ).toBeVisible({
      timeout: 15_000,
    });
    await expect(carol.page.getByLabel('Messaggio')).toBeEnabled({
      timeout: 15_000,
    });
    await expect(
      carol.page.getByText('messaggio dopo rientro carol', { exact: true }),
    ).toBeVisible();
    await carol.page.getByLabel('Messaggio').fill('carol rientrata nel gruppo');
    await carol.page
      .getByRole('button', { name: 'Invia', exact: true })
      .click();
    await expect(
      alice.page.getByText('carol rientrata nel gruppo', { exact: true }),
    ).toBeVisible({ timeout: 15_000 });
    await expect(
      bob.page.getByText('carol rientrata nel gruppo', { exact: true }),
    ).toBeVisible({ timeout: 15_000 });

    // When: Creator dissolves the Group globally via Elimina Gruppo
    await alice.page
      .getByRole('button', { name: 'Impostazioni del Gruppo', exact: true })
      .click();
    await aliceDialog
      .getByRole('button', { name: 'Elimina Gruppo', exact: true })
      .click();
    await alice.page
      .getByRole('button', { name: 'Elimina definitivamente', exact: true })
      .click();

    // Then: Creator loses local group; online members switch to read-only dissolved state
    await expect(
      alice.page.getByRole('button', { name: /^Studio Olivetti,/ }),
    ).toHaveCount(0);
    await expect(
      bob.page.getByText(
        'Il Gruppo è stato eliminato dal Creatore — cronologia locale in sola lettura.',
      ),
    ).toBeVisible({ timeout: 15_000 });
    await expect(
      bob.page.getByPlaceholder('Cronologia in sola lettura'),
    ).toBeDisabled();
    await expect(
      bob.page.getByText('carol rientrata nel gruppo', { exact: true }),
    ).toBeVisible();
    await expect(
      carol.page.getByText(
        'Il Gruppo è stato eliminato dal Creatore — cronologia locale in sola lettura.',
      ),
    ).toBeVisible({ timeout: 15_000 });

    await closePersonas(alice, bob, carol);
  });
});
