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
  receivedFrames: Array<{ type?: string; queued?: boolean }>;
  tacitusId: string;
};

declare global {
  interface Window {
    __tacitus20Notifications?: string[];
    __tacitus20SoundOscillators?: number;
  }
}

const readTacitusId = async (page: Page): Promise<string> => {
  await page.getByLabel('Impostazioni', { exact: true }).click();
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
  const receivedFrames: Array<{ type?: string; queued?: boolean }> = [];
  page.on('websocket', ws => {
    ws.on('framereceived', event => {
      if (typeof event.payload !== 'string') return;
      try {
        receivedFrames.push(
          JSON.parse(event.payload) as { type?: string; queued?: boolean },
        );
      } catch {
        // Ignore non-JSON frames.
      }
    });
  });
  await page.goto('/');
  await page.getByLabel('Nickname', { exact: true }).fill(nickname);
  await page.getByRole('button', { name: 'Crea identità' }).click();
  await expect(page.locator('footer.local-identity')).toHaveAttribute(
    'data-connection',
    'online',
    { timeout: 15_000 },
  );
  const tacitusId = await readTacitusId(page);
  return { context, nickname, page, receivedFrames, tacitusId };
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
      name: new RegExp(`${bob.nickname}, Online`),
    }),
  ).toBeVisible({ timeout: 15_000 });
  await expect(
    bob.page.getByRole('button', {
      name: new RegExp(`${alice.nickname}, Online`),
    }),
  ).toBeVisible({ timeout: 15_000 });
};

const closePersonas = async (...personas: Persona[]): Promise<void> => {
  await Promise.all(personas.map(persona => persona.context.close()));
};

const ensureConversationListVisible = async (page: Page): Promise<void> => {
  const back = page.getByRole('button', { name: 'Torna alle conversazioni' });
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

const hasPersistedSecureSession = async (
  page: Page,
  peerId: string,
): Promise<boolean> =>
  page.evaluate(async targetId => {
    const path = '/src/infrastructure/persistence/localPersistence.ts';
    const { loadIdentity, loadState } = await import(path);
    const identity = await loadIdentity();
    if (!identity) return false;
    const state = await loadState(identity);
    const hasSession = Object.keys(state?.sessioniSicure ?? {}).some(
      key => key === targetId || key.startsWith(`${targetId}::`),
    );
    return (
      hasSession &&
      state?.relazioni.relazioni[
        targetId as keyof typeof state.relazioni.relazioni
      ]?.offlineCapable === true
    );
  }, peerId);

const hasPersistedGroupSession = async (
  page: Page,
  expectedPeers: number,
): Promise<boolean> =>
  page.evaluate(async minPeers => {
    const path = '/src/infrastructure/persistence/localPersistence.ts';
    const { loadIdentity, loadState } = await import(path);
    const identity = await loadIdentity();
    if (!identity) return false;
    const state = await loadState(identity);
    const sessions = Object.values(
      (state?.sessioniGruppo ?? {}) as Record<
        string,
        {
          senderKey?: unknown;
          pairwise: Record<string, unknown>;
          distributedKeyIds: Record<string, unknown>;
          receiverKeys: Record<string, unknown>;
        }
      >,
    );
    return sessions.some(
      session =>
        session.senderKey !== undefined &&
        Object.keys(session.pairwise).length >= minPeers &&
        Object.keys(session.distributedKeyIds).length >= minPeers &&
        Object.keys(session.receiverKeys).length >= minPeers,
    );
  }, expectedPeers);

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
    await alice.page
      .getByLabel('Messaggio', { exact: true })
      .fill('prima della disconnessione');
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
    await expect(alice.page.locator('footer.local-identity')).toHaveAttribute(
      'data-connection',
      'online',
      { timeout: 15_000 },
    );
    await expect(
      alice.page.getByRole('button', {
        name: /bob_autoreconn, Offline/,
      }),
    ).toBeVisible({ timeout: 15_000 });
    await alice.page.getByRole('button', { name: /bob_autoreconn/ }).click();
    await expect(
      alice.page.getByRole('button', { name: 'Riattiva', exact: true }),
    ).toHaveCount(0);

    await bob.page.goto('/');

    // Then: both automatically reach Online without clicking Riattiva
    await expect(
      alice.page.getByLabel('Messaggio', { exact: true }),
    ).toBeEnabled({
      timeout: 15_000,
    });
    await expect(
      bob.page.getByRole('button', {
        name: /alice_autoreconn, Online/,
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
      .getByLabel('Messaggio', { exact: true })
      .fill('dopo riconnessione automatica');
    await bob.page.getByRole('button', { name: 'Invia', exact: true }).click();
    await expect(
      alice.page.getByText('dopo riconnessione automatica', { exact: true }),
    ).toBeVisible();

    // And: reloading while peer stays online also restores Online immediately
    await alice.page.reload();
    await expect(
      alice.page.getByRole('button', {
        name: /bob_autoreconn, Online/,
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
    await alice.page.getByLabel('Impostazioni', { exact: true }).click();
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
      alice.page.getByRole('button', { name: /bob_sound, Online/ }),
    ).toBeVisible({ timeout: 15_000 });
    await alice.page.getByLabel('Impostazioni', { exact: true }).click();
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

    await bob.page
      .getByLabel('Messaggio', { exact: true })
      .fill('messaggio con suono');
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
    await alice.page.getByLabel('Impostazioni', { exact: true }).click();
    await alice.page
      .getByRole('checkbox', { name: 'Suono notifiche', exact: true })
      .uncheck();
    await alice.page.keyboard.press('Escape');

    await bob.page
      .getByLabel('Messaggio', { exact: true })
      .fill('messaggio silenzioso');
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
      name: 'Ridimensiona elenco conversazioni',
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
    await expect(alice.page.locator('footer.local-identity')).toHaveAttribute(
      'data-connection',
      'online',
      { timeout: 15_000 },
    );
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
      .getByRole('button', { name: 'Torna alle conversazioni' })
      .click();
    await expect(sidebar).toBeVisible();
    await expect(conversation).toBeHidden();

    await closePersonas(alice, bob);
  });

  test('ciclo completo Gruppo E2EE con 3 contesti: inviti, tab Creatore, consegna offline, rimozione, re-invito e scioglimento', async ({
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
      .getByRole('button', { name: 'Crea gruppo', exact: true })
      .click();
    await alice.page.getByLabel('Nome del gruppo').fill('Studio Olivetti');
    await alice.page.getByRole('checkbox', { name: 'bob_grp' }).check();
    await alice.page.getByRole('checkbox', { name: 'carol_grp' }).check();
    await alice.page
      .getByRole('dialog')
      .getByRole('button', { name: 'Crea gruppo' })
      .click();

    // Then: Creator modal shows ONLY pending invitees when 0 members have joined
    await expect(
      alice.page
        .locator('.conversation-title')
        .getByRole('button', { name: 'Studio Olivetti', exact: true }),
    ).toBeVisible();
    await alice.page
      .getByRole('button', { name: 'Impostazioni del gruppo', exact: true })
      .click();
    const aliceDialog = alice.page.getByRole('dialog', {
      name: 'Impostazioni del gruppo',
    });
    await expect(
      aliceDialog.getByRole('tablist', { name: 'Membri e inviti del gruppo' }),
    ).toHaveCount(0);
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
    await expect(bob.page.getByLabel('Messaggio', { exact: true })).toBeEnabled(
      {
        timeout: 15_000,
      },
    );

    // Then: Creator modal shows both Aggiunti (1) and In attesa (1)
    await expect(
      alice.page.locator('.conversation-title').getByText('2 online'),
    ).toBeVisible({
      timeout: 15_000,
    });
    await alice.page
      .getByRole('button', { name: 'Impostazioni del gruppo', exact: true })
      .click();
    await expect(
      aliceDialog.getByRole('tablist', { name: 'Membri e inviti del gruppo' }),
    ).toBeVisible();
    await expect(
      aliceDialog.getByRole('tab', { name: 'Aggiunti (1)' }),
    ).toBeVisible();
    const pendingOneTab = aliceDialog.getByRole('tab', {
      name: 'In attesa (1)',
    });
    await expect(pendingOneTab).toBeVisible();
    await expect(
      aliceDialog.getByRole('tabpanel', { name: 'Aggiunti (1)' }),
    ).toContainText('bob_grp');
    await pendingOneTab.click();
    await expect(
      aliceDialog.getByRole('tabpanel', { name: 'In attesa (1)' }),
    ).toContainText('carol_grp');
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
    await expect(
      carol.page.getByLabel('Messaggio', { exact: true }),
    ).toBeEnabled({
      timeout: 15_000,
    });

    // Then: In attesa (0) remains visible and displays 'Nessun invito in attesa'
    await expect(
      alice.page.locator('.conversation-title').getByText('3 online'),
    ).toBeVisible({
      timeout: 15_000,
    });
    await alice.page
      .getByRole('button', { name: 'Impostazioni del gruppo', exact: true })
      .click();
    await expect(
      aliceDialog.getByRole('tab', { name: 'Aggiunti (2)' }),
    ).toBeVisible();
    const pendingZeroTab = aliceDialog.getByRole('tab', {
      name: 'In attesa (0)',
    });
    await expect(pendingZeroTab).toBeVisible();
    await pendingZeroTab.click();
    await expect(
      aliceDialog.getByText('Nessun invito in attesa'),
    ).toBeVisible();
    await aliceDialog.getByRole('button', { name: 'Chiudi' }).last().click();

    // And: Non-creator sees Creatore badge without pending invites or creator controls
    await carol.page
      .getByRole('button', { name: 'Impostazioni del gruppo', exact: true })
      .click();
    const carolDialog = carol.page.getByRole('dialog', {
      name: 'Impostazioni del gruppo',
    });
    await expect(
      carolDialog.getByRole('tablist', { name: 'Membri e inviti del gruppo' }),
    ).toHaveCount(0);
    await expect(carolDialog.getByText('Creatore')).toBeVisible();
    await expect(carolDialog.getByText(/In attesa/)).toHaveCount(0);
    await carolDialog
      .getByRole('tab', { name: 'Impostazioni', exact: true })
      .click();
    await expect(
      carolDialog.getByRole('button', { name: 'Elimina gruppo' }),
    ).toHaveCount(0);
    await expect(
      carolDialog.getByRole('button', { name: 'Esci dal gruppo', exact: true }),
    ).toBeVisible();
    await carolDialog.getByRole('button', { name: 'Chiudi' }).last().click();

    // When: Carol goes offline while Alice and Bob exchange encrypted group messages
    await expect.poll(() => hasPersistedGroupSession(carol.page, 2)).toBe(true);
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
    await expect(
      alice.page.getByLabel('Messaggio', { exact: true }),
    ).toBeEnabled({
      timeout: 15_000,
    });
    await expect(bob.page.getByLabel('Messaggio', { exact: true })).toBeEnabled(
      {
        timeout: 15_000,
      },
    );

    await alice.page
      .getByLabel('Messaggio', { exact: true })
      .fill('messaggio mentre carol offline');
    await alice.page
      .getByRole('button', { name: 'Invia', exact: true })
      .click();
    await expect(
      bob.page.getByText('messaggio mentre carol offline', { exact: true }),
    ).toBeVisible({ timeout: 15_000 });

    await bob.page
      .getByLabel('Messaggio', { exact: true })
      .fill('risposta solo per presenti');
    await bob.page.getByRole('button', { name: 'Invia', exact: true }).click();
    await expect(
      alice.page.getByText('risposta solo per presenti', { exact: true }),
    ).toBeVisible({ timeout: 15_000 });

    // When: Carol reconnects to the group
    await carol.page.goto('/');
    await expect(carol.page.locator('footer.local-identity')).toHaveAttribute(
      'data-connection',
      'online',
      { timeout: 15_000 },
    );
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
    await expect(
      alice.page.getByLabel('Messaggio', { exact: true }),
    ).toBeEnabled({
      timeout: 15_000,
    });
    await expect(
      carol.page.getByLabel('Messaggio', { exact: true }),
    ).toBeEnabled({
      timeout: 15_000,
    });

    // Then: Carol automatically receives and decrypts the messages queued while offline, plus subsequent ones
    await expect(
      carol.page.getByText('messaggio mentre carol offline', { exact: true }),
    ).toBeVisible({ timeout: 15_000 });
    await expect(
      carol.page.getByText('risposta solo per presenti', { exact: true }),
    ).toBeVisible({ timeout: 15_000 });

    await alice.page
      .getByLabel('Messaggio', { exact: true })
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
      .getByRole('button', { name: 'Impostazioni del gruppo', exact: true })
      .click();
    await aliceDialog
      .getByRole('button', { name: 'Rimuovi carol_grp', exact: true })
      .click();
    await alice.page
      .getByRole('button', { name: 'Rimuovi dal gruppo', exact: true })
      .click();
    await aliceDialog.getByRole('button', { name: 'Chiudi' }).last().click();

    // Then: Carol enters read-only state preserving local history
    await expect(
      carol.page.getByText(
        'Sei stato rimosso dal gruppo: puoi solo leggere i messaggi.',
      ),
    ).toBeVisible({ timeout: 15_000 });
    await expect(carol.page.getByPlaceholder('Solo lettura')).toBeDisabled();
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
      .getByRole('button', { name: 'Impostazioni del gruppo', exact: true })
      .click();
    await aliceDialog
      .getByRole('button', { name: 'Aggiungi membro', exact: true })
      .click();
    const addMembersDialog = alice.page.getByRole('dialog', {
      name: 'Aggiungi membri',
    });
    await expect(addMembersDialog).toBeVisible();
    await addMembersDialog
      .getByRole('checkbox', { name: 'carol_grp', exact: true })
      .check();
    await addMembersDialog
      .getByRole('button', { name: 'Invita (1)', exact: true })
      .click();
    await expect(addMembersDialog).toHaveCount(0);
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
    await expect(
      carol.page.getByLabel('Messaggio', { exact: true }),
    ).toBeEnabled({
      timeout: 15_000,
    });
    await expect(
      carol.page.getByText('messaggio dopo rientro carol', { exact: true }),
    ).toBeVisible();
    await carol.page
      .getByLabel('Messaggio', { exact: true })
      .fill('carol rientrata nel gruppo');
    await carol.page
      .getByRole('button', { name: 'Invia', exact: true })
      .click();
    await expect(
      alice.page.getByText('carol rientrata nel gruppo', { exact: true }),
    ).toBeVisible({ timeout: 15_000 });
    await expect(
      bob.page.getByText('carol rientrata nel gruppo', { exact: true }),
    ).toBeVisible({ timeout: 15_000 });

    // When: Creator dissolves the Group globally via Elimina gruppo
    await alice.page
      .getByRole('button', { name: 'Impostazioni del gruppo', exact: true })
      .click();
    await aliceDialog
      .getByRole('tab', { name: 'Impostazioni', exact: true })
      .click();
    await aliceDialog
      .getByRole('button', { name: 'Elimina gruppo', exact: true })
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
        'Il gruppo è stato eliminato: puoi solo leggere i messaggi.',
      ),
    ).toBeVisible({ timeout: 15_000 });
    await expect(bob.page.getByPlaceholder('Solo lettura')).toBeDisabled();
    await expect(
      bob.page.getByText('carol rientrata nel gruppo', { exact: true }),
    ).toBeVisible();
    await expect(
      carol.page.getByText(
        'Il gruppo è stato eliminato: puoi solo leggere i messaggi.',
      ),
    ).toBeVisible({ timeout: 15_000 });

    await closePersonas(alice, bob, carol);
  });

  test('PWA manifest.webmanifest e Service Worker sw.js sono serviti correttamente e registrabili', async ({
    page,
  }) => {
    // Given: the app loads from the root origin
    await page.goto('/');
    await expect(page.locator('link[rel="manifest"]')).toHaveAttribute(
      'href',
      '/manifest.webmanifest',
    );
    await expect(page.locator('link[rel="apple-touch-icon"]')).toHaveAttribute(
      'href',
      '/icons/apple-touch-icon.png',
    );

    // When: requesting /manifest.webmanifest, /sw.js, and PWA icons
    const manifestResponse = await page.request.get('/manifest.webmanifest');
    const swResponse = await page.request.get('/sw.js');
    const appleIconResponse = await page.request.get(
      '/icons/apple-touch-icon.png',
    );

    // Then: manifest.webmanifest returns HTTP 200 with valid PWA fields and 192x192 & 512x512 icons
    expect(manifestResponse.status()).toBe(200);
    const manifest = (await manifestResponse.json()) as {
      name?: string;
      short_name?: string;
      display?: string;
      start_url?: string;
      icons?: Array<{ src?: string; sizes?: string; purpose?: string }>;
    };
    expect(manifest.name).toBe('Tacitus');
    expect(manifest.short_name).toBe('Tacitus');
    expect(manifest.display).toBe('standalone');
    expect(manifest.start_url).toBe('/');
    const iconSizes = (manifest.icons ?? []).map(icon => icon.sizes);
    expect(iconSizes).toContain('192x192');
    expect(iconSizes).toContain('512x512');
    for (const icon of manifest.icons ?? []) {
      expect(icon.src).toBeTruthy();
      const iconResponse = await page.request.get(icon.src!);
      expect(iconResponse.status()).toBe(200);
    }
    expect(appleIconResponse.status()).toBe(200);

    // And: /sw.js returns HTTP 200 with JavaScript content and registers cleanly
    expect(swResponse.status()).toBe(200);
    expect(swResponse.headers()['content-type'] ?? '').toMatch(/javascript/);
    const swSource = await swResponse.text();
    expect(swSource).toContain('showNotification');
    expect(swSource).toContain('Hai ricevuto un nuovo messaggio');

    const swRegistered = await page.evaluate(async () => {
      if (!('serviceWorker' in navigator)) return false;
      const registration = await navigator.serviceWorker.register('/sw.js');
      return Boolean(registration && typeof registration.scope === 'string');
    });
    expect(swRegistered).toBe(true);
  });

  test('consegna offline 1-a-1: Bob chiude la pagina, Alice invia testo con foto abilitate e Bob decifra al rientro senza riassociare', async ({
    browser,
  }) => {
    // Given: Alice and Bob match online and persist their offline_capable Double Ratchet state
    const alice = await createPersona(browser, 'alice_off1');
    const bob = await createPersona(browser, 'bob_off1');
    await matchContacts(alice, bob);

    await expect
      .poll(() => hasPersistedSecureSession(alice.page, bob.tacitusId))
      .toBe(true);
    await expect
      .poll(() => hasPersistedSecureSession(bob.page, alice.tacitusId))
      .toBe(true);

    await alice.page.getByRole('button', { name: /bob_off1/ }).click();

    // When: Bob closes his page completely while keeping his BrowserContext (IndexedDB + localStorage)
    await bob.page.close();

    // Then: Alice sees Bob offline, text composer remains enabled with placeholder, and Aggiungi foto is enabled
    await expect(
      alice.page.locator('.conversation-title .contact-state'),
    ).toHaveText('Offline', { timeout: 15_000 });
    const aliceComposer = alice.page.getByLabel('Messaggio', { exact: true });
    await expect(aliceComposer).toBeEnabled();
    await expect(aliceComposer).toHaveAttribute(
      'placeholder',
      'Scrivi un messaggio…',
    );
    const isMobile = Boolean(test.info().project.use.isMobile);
    const attachButton = alice.page.getByRole('button', { name: 'Allega' });
    const openAttachments = async (): Promise<void> => {
      if (isMobile) {
        await attachButton.click();
      } else {
        await attachButton.hover();
      }
    };
    await expect(attachButton).toBeEnabled();
    await openAttachments();
    const photoButton = alice.page.getByRole('menuitem', {
      name: 'Aggiungi foto',
    });
    await expect(photoButton).toBeEnabled();
    await expect(
      alice.page.getByRole('menuitem', { name: 'Allega file' }),
    ).toBeEnabled();

    // When: Alice sends a text message while Bob is completely offline, then Bob opens a new page
    const frameIndexBeforeSend = alice.receivedFrames.length;
    await aliceComposer.fill('messaggio 1a1 mentre bob offline');
    await alice.page
      .getByRole('button', { name: 'Invia', exact: true })
      .click();
    await expect(
      alice.page.getByText('messaggio 1a1 mentre bob offline', { exact: true }),
    ).toBeVisible();
    await expect
      .poll(() =>
        alice.receivedFrames
          .slice(frameIndexBeforeSend)
          .some(
            frame => frame.type === 'message.sent' && frame.queued === true,
          ),
      )
      .toBe(true);

    bob.page = await bob.context.newPage();
    await bob.page.goto('/');

    // Then: Bob reconnects automatically and decrypts Alice's queued message without manual re-add or re-handshake
    await expect(bob.page.locator('footer.local-identity')).toHaveAttribute(
      'data-connection',
      'online',
      { timeout: 15_000 },
    );
    await expect(
      bob.page.getByRole('button', {
        name: /alice_off1, Online/,
      }),
    ).toBeVisible({ timeout: 15_000 });
    await expect(
      bob.page.getByRole('button', { name: 'Riattiva', exact: true }),
    ).toHaveCount(0);

    await bob.page.getByRole('button', { name: /alice_off1/ }).click();
    await expect(
      bob.page.getByText('messaggio 1a1 mentre bob offline', { exact: true }),
    ).toBeVisible({ timeout: 15_000 });

    // And: photo button re-enables online and bidirectional encrypted messaging continues seamlessly
    await openAttachments();
    await expect(photoButton).toBeEnabled({ timeout: 15_000 });
    await bob.page
      .getByLabel('Messaggio', { exact: true })
      .fill('risposta di bob dopo rientro');
    await bob.page.getByRole('button', { name: 'Invia', exact: true }).click();
    await expect(
      alice.page.getByText('risposta di bob dopo rientro', { exact: true }),
    ).toBeVisible({ timeout: 15_000 });

    await closePersonas(alice, bob);
  });

  test('consegna offline di Gruppo: Carol chiude la pagina, Bob riceve dal vivo e Carol decifra al rientro', async ({
    browser,
  }) => {
    // Given: Alice creates a group with Bob and Carol, all join online and persist Sender Keys
    const alice = await createPersona(browser, 'alice_offgrp');
    const bob = await createPersona(browser, 'bob_offgrp');
    const carol = await createPersona(browser, 'carol_offgrp');
    await matchContacts(alice, bob);
    await matchContacts(alice, carol);

    await alice.page
      .getByRole('button', { name: 'Crea gruppo', exact: true })
      .click();
    await alice.page.getByLabel('Nome del gruppo').fill('Gruppo Asincrono');
    await alice.page.getByRole('checkbox', { name: 'bob_offgrp' }).check();
    await alice.page.getByRole('checkbox', { name: 'carol_offgrp' }).check();
    await alice.page
      .getByRole('dialog')
      .getByRole('button', { name: 'Crea gruppo' })
      .click();

    const bobInvite = bob.page.locator('.group-invite', {
      hasText: 'Gruppo Asincrono',
    });
    await expect(bobInvite).toBeVisible({ timeout: 15_000 });
    await bobInvite.getByRole('button', { name: 'Accetta' }).click();
    await openGroupIfClosed(bob.page, 'Gruppo Asincrono');

    const carolInvite = carol.page.locator('.group-invite', {
      hasText: 'Gruppo Asincrono',
    });
    await expect(carolInvite).toBeVisible({ timeout: 15_000 });
    await carolInvite.getByRole('button', { name: 'Accetta' }).click();
    await openGroupIfClosed(carol.page, 'Gruppo Asincrono');

    await expect(
      alice.page.locator('.conversation-title').getByText('3 online'),
    ).toBeVisible({ timeout: 15_000 });
    await expect(
      bob.page.locator('.conversation-title').getByText('3 online'),
    ).toBeVisible({ timeout: 15_000 });
    await expect(
      carol.page.locator('.conversation-title').getByText('3 online'),
    ).toBeVisible({ timeout: 15_000 });
    await expect(
      alice.page.getByLabel('Messaggio', { exact: true }),
    ).toBeEnabled({
      timeout: 15_000,
    });

    await expect.poll(() => hasPersistedGroupSession(alice.page, 2)).toBe(true);
    await expect.poll(() => hasPersistedGroupSession(bob.page, 2)).toBe(true);
    await expect.poll(() => hasPersistedGroupSession(carol.page, 2)).toBe(true);

    // When: Carol closes her page completely and Alice sends a group message
    await carol.page.close();
    await expect(
      alice.page.locator('.conversation-title').getByText('2 online'),
    ).toBeVisible({ timeout: 15_000 });
    await expect(
      bob.page.locator('.conversation-title').getByText('2 online'),
    ).toBeVisible({ timeout: 15_000 });

    await alice.page
      .getByLabel('Messaggio', { exact: true })
      .fill('messaggio gruppo con carol chiusa');
    await alice.page
      .getByRole('button', { name: 'Invia', exact: true })
      .click();

    // Then: Bob receives the group message live while Carol is offline
    await expect(
      bob.page.getByText('messaggio gruppo con carol chiusa', { exact: true }),
    ).toBeVisible({ timeout: 15_000 });

    // When: Carol opens a new page in her BrowserContext
    carol.page = await carol.context.newPage();
    await carol.page.goto('/');
    await expect(carol.page.locator('footer.local-identity')).toHaveAttribute(
      'data-connection',
      'online',
      { timeout: 15_000 },
    );
    await carol.page
      .getByRole('button', { name: /^Gruppo Asincrono,/ })
      .click();

    // Then: Carol automatically receives and decrypts Alice's group message upon reopening
    await expect(
      carol.page.getByText('messaggio gruppo con carol chiusa', {
        exact: true,
      }),
    ).toBeVisible({ timeout: 15_000 });
    await expect(
      carol.page.locator('.conversation-title').getByText('3 online'),
    ).toBeVisible({ timeout: 15_000 });

    await closePersonas(alice, bob, carol);
  });

  test('scroll su mobile nel pannello Impostazioni e nelle modali aperte', async ({
    browser,
  }) => {
    // Given: utente su viewport mobile compatta
    const context = await browser.newContext({
      viewport: { width: 390, height: 560 },
      isMobile: true,
      hasTouch: true,
    });
    const alice = await createPersonaInContext(context, 'alice_scroll');

    // When: apre il pannello Impostazioni
    await alice.page.getByLabel('Impostazioni', { exact: true }).click();
    const settingsPanel = alice.page.locator('.settings-panel');
    await expect(settingsPanel).toBeVisible();

    // Then: il pannello resta dentro il viewport ed è effettivamente scrollabile fino in fondo
    const settingsMetrics = await settingsPanel.evaluate(el => {
      const rect = el.getBoundingClientRect();
      el.scrollTop = el.scrollHeight;
      return {
        bottom: rect.bottom,
        viewportHeight: window.innerHeight,
        scrollHeight: el.scrollHeight,
        clientHeight: el.clientHeight,
        scrollTopAfter: el.scrollTop,
        overflowY: getComputedStyle(el).overflowY,
      };
    });
    expect(settingsMetrics.overflowY).toBe('auto');
    expect(settingsMetrics.bottom).toBeLessThanOrEqual(
      settingsMetrics.viewportHeight + 1,
    );
    expect(settingsMetrics.scrollHeight).toBeGreaterThan(
      settingsMetrics.clientHeight,
    );
    expect(settingsMetrics.scrollTopAfter).toBeGreaterThan(0);

    // When: apre la modale Dispositivi
    await settingsPanel
      .getByRole('button', { name: 'Dispositivi', exact: true })
      .click();

    // Then: il pannello impostazioni si chiude e la modale aperta resta entro il viewport con scroll abilitato
    await expect(settingsPanel).toHaveCount(0);
    const modal = alice.page.locator('.app-modal-dialog');
    await expect(modal).toBeVisible();
    const modalMetrics = await modal.evaluate(el => {
      const rect = el.getBoundingClientRect();
      const canScroll = el.scrollHeight > el.clientHeight;
      el.scrollTop = el.scrollHeight;
      return {
        bottom: rect.bottom,
        viewportHeight: window.innerHeight,
        canScroll,
        scrollTopAfter: el.scrollTop,
        overflowY: getComputedStyle(el).overflowY,
      };
    });
    expect(modalMetrics.overflowY).toBe('auto');
    expect(modalMetrics.bottom).toBeLessThanOrEqual(
      modalMetrics.viewportHeight + 1,
    );
    if (modalMetrics.canScroll) {
      expect(modalMetrics.scrollTopAfter).toBeGreaterThan(0);
    }

    await closePersonas(alice);
  });

  test('multi-device da login: un nuovo dispositivo si collega al Tacitus ID esistente e sincronizza le chat in E2EE', async ({
    browser,
  }) => {
    // Given: Alice sul portatile ha già messaggi salvati e una chat attiva con Bob
    const laptop = await createPersona(browser, 'alice_md1');
    const bob = await createPersona(browser, 'bob_md1');
    await matchContacts(laptop, bob);

    await laptop.page.getByRole('button', { name: /bob_md1/ }).click();
    await laptop.page
      .getByLabel('Messaggio', { exact: true })
      .fill('ciao bob dal portatile');
    await laptop.page
      .getByRole('button', { name: 'Invia', exact: true })
      .click();
    await expect(
      laptop.page.getByText('ciao bob dal portatile', { exact: true }),
    ).toBeVisible();
    await bob.page.getByRole('button', { name: /alice_md1/ }).click();
    await expect(
      bob.page.getByText('ciao bob dal portatile', { exact: true }),
    ).toBeVisible({ timeout: 15_000 });

    await ensureConversationListVisible(laptop.page);
    await laptop.page
      .getByRole('button', { name: 'Crea gruppo', exact: true })
      .click();
    await laptop.page.getByLabel('Nome del gruppo').fill('Gruppo MultiDevice');
    await laptop.page.getByRole('checkbox', { name: 'bob_md1' }).check();
    await laptop.page
      .getByRole('dialog')
      .getByRole('button', { name: 'Crea gruppo' })
      .click();

    await ensureConversationListVisible(bob.page);
    const bobGroupInvite = bob.page.locator('.group-invite', {
      hasText: 'Gruppo MultiDevice',
    });
    await expect(bobGroupInvite).toBeVisible({ timeout: 15_000 });
    await bobGroupInvite.getByRole('button', { name: 'Accetta' }).click();
    await openGroupIfClosed(bob.page, 'Gruppo MultiDevice');
    await expect(
      laptop.page.locator('.conversation-title').getByText('2 online'),
    ).toBeVisible({ timeout: 15_000 });
    await laptop.page
      .getByLabel('Messaggio', { exact: true })
      .fill('ciao gruppo dal portatile');
    await laptop.page
      .getByRole('button', { name: 'Invia', exact: true })
      .click();
    await expect(
      bob.page.getByText('ciao gruppo dal portatile', { exact: true }),
    ).toBeVisible({ timeout: 15_000 });

    await ensureConversationListVisible(laptop.page);
    await laptop.page
      .locator('footer.local-identity')
      .getByRole('button', { name: /^Messaggi salvati/ })
      .click();
    await laptop.page
      .getByLabel('Messaggio', { exact: true })
      .fill('nota dal portatile');
    await laptop.page
      .getByRole('button', { name: 'Invia', exact: true })
      .click();
    await expect(
      laptop.page.getByText('nota dal portatile', { exact: true }),
    ).toBeVisible();

    // When: un dispositivo nuovo apre la schermata iniziale e sceglie "Aggiungi dispositivo"
    const { viewport, isMobile, hasTouch, deviceScaleFactor, userAgent } =
      test.info().project.use;
    const phoneContext = await browser.newContext({
      viewport,
      isMobile,
      hasTouch,
      deviceScaleFactor,
      userAgent,
    });
    const phonePage = await phoneContext.newPage();
    await phonePage.goto('/');
    await phonePage.getByRole('tab', { name: 'Aggiungi dispositivo' }).click();
    await phonePage.getByLabel(/Tacitus ID \(o link\)/i).fill(laptop.tacitusId);
    await phonePage.getByLabel(/Nome di questo dispositivo/i).fill('Telefono');
    await phonePage
      .getByRole('button', { name: 'Genera codice', exact: true })
      .click();
    const pairingCode = await phonePage
      .getByTestId('login-pairing-code')
      .innerText();
    expect(pairingCode).toMatch(/^tacitus-pair:\/\/v3\//);

    // And: Alice sul portatile approva il codice del telefono
    await ensureConversationListVisible(laptop.page);
    await laptop.page.getByLabel('Impostazioni', { exact: true }).click();
    await laptop.page
      .getByRole('button', { name: 'Dispositivi', exact: true })
      .click();
    await laptop.page
      .getByLabel('Codice dispositivo', { exact: true })
      .fill(pairingCode);
    await laptop.page
      .getByRole('button', { name: 'Aggiungi dispositivo', exact: true })
      .click();
    await expect(
      laptop.page.getByText('Telefono', { exact: true }),
    ).toBeVisible({ timeout: 10_000 });
    await laptop.page.keyboard.press('Escape');

    // And: il telefono completa il collegamento (o si connette automaticamente)
    const connectNowBtn = phonePage.getByRole('button', {
      name: 'Connetti ora',
      exact: true,
    });
    if (await connectNowBtn.isVisible().catch(() => false)) {
      await connectNowBtn.click().catch(() => undefined);
    }

    // Then: il telefono entra con lo stesso nickname/Tacitus ID e riceve in E2EE sia Messaggi salvati sia chat con Bob
    await expect(phonePage.locator('footer.local-identity')).toHaveAttribute(
      'data-connection',
      'online',
      { timeout: 15_000 },
    );
    await expect(phonePage.locator('.identity-summary strong')).toHaveText(
      'alice_md1',
      { timeout: 15_000 },
    );
    await phonePage
      .locator('footer.local-identity')
      .getByRole('button', { name: /^Messaggi salvati/ })
      .click();
    await expect(
      phonePage.getByText('nota dal portatile', { exact: true }),
    ).toBeVisible({ timeout: 15_000 });

    await ensureConversationListVisible(phonePage);
    await phonePage.getByRole('button', { name: /bob_md1/ }).click();
    await expect(
      phonePage.getByText('ciao bob dal portatile', { exact: true }),
    ).toBeVisible({ timeout: 15_000 });

    // And: il telefono può inviare un messaggio a Bob tramite cifratura E2EE coordinata
    await phonePage
      .getByLabel('Messaggio', { exact: true })
      .fill('saluto dal telefono');
    await phonePage.getByRole('button', { name: 'Invia', exact: true }).click();
    await ensureConversationListVisible(bob.page);
    await bob.page.getByRole('button', { name: /alice_md1/ }).click();
    await expect(
      bob.page.getByText('saluto dal telefono', { exact: true }),
    ).toBeVisible({ timeout: 15_000 });
    await expect(
      phonePage.getByText('saluto dal telefono', { exact: true }),
    ).toBeVisible({ timeout: 15_000 });

    // And: il Gruppo sincronizzato è ATTIVO sul telefono (con presenze online, non "Rimosso" né "Connessione sicura…") e può inviare messaggi di gruppo
    await ensureConversationListVisible(phonePage);
    const phoneGroupRow = phonePage.getByRole('button', {
      name: /^Gruppo MultiDevice,/,
    });
    await expect(phoneGroupRow).toBeVisible({ timeout: 15_000 });
    await expect(phoneGroupRow).not.toContainText('Rimosso');
    await expect(phoneGroupRow).toContainText('2 online', { timeout: 15_000 });
    await phoneGroupRow.click();
    await expect(
      phonePage.getByText('ciao gruppo dal portatile', { exact: true }),
    ).toBeVisible({ timeout: 15_000 });
    await phonePage
      .getByLabel('Messaggio', { exact: true })
      .fill('saluto al gruppo dal telefono');
    await phonePage.getByRole('button', { name: 'Invia', exact: true }).click();
    await expect(
      phonePage.getByText('saluto al gruppo dal telefono', { exact: true }),
    ).toBeVisible({ timeout: 15_000 });
    await ensureConversationListVisible(bob.page);
    await openGroupIfClosed(bob.page, 'Gruppo MultiDevice');
    await expect(
      bob.page.getByText('saluto al gruppo dal telefono', { exact: true }),
    ).toBeVisible({ timeout: 15_000 });

    // Regressione: chiudendo e riaprendo il telefono più volte, NÉ portatile NÉ telefono perdono o si rubano il Gruppo
    await phonePage.close();
    const phoneReopened = await phoneContext.newPage();
    await phoneReopened.goto('/');
    await ensureConversationListVisible(phoneReopened);
    const reopenedGroupRow = phoneReopened.getByRole('button', {
      name: /^Gruppo MultiDevice,/,
    });
    await expect(reopenedGroupRow).toBeVisible({ timeout: 15_000 });
    await expect(reopenedGroupRow).not.toContainText('Rimosso');
    await expect(reopenedGroupRow).toContainText('2 online', {
      timeout: 15_000,
    });

    await ensureConversationListVisible(laptop.page);
    const laptopGroupRow = laptop.page.getByRole('button', {
      name: /^Gruppo MultiDevice,/,
    });
    await expect(laptopGroupRow).toBeVisible({ timeout: 15_000 });
    await expect(laptopGroupRow).not.toContainText('Rimosso');
    await expect(laptopGroupRow).toContainText('2 online', { timeout: 15_000 });

    await reopenedGroupRow.click();
    await phoneReopened
      .getByLabel('Messaggio', { exact: true })
      .fill('dopo riapertura telefono');
    await phoneReopened
      .getByRole('button', { name: 'Invia', exact: true })
      .click();
    await expect(
      bob.page.getByText('dopo riapertura telefono', { exact: true }),
    ).toBeVisible({ timeout: 15_000 });

    await phoneContext.close();
    await closePersonas(laptop, bob);
  });

  test('fusione di due dispositivi con Tacitus ID diversi: unisce le chat di entrambi senza perdere messaggi', async ({
    browser,
  }) => {
    // Given: Portatile (ID A) e Telefono (ID B) hanno chat diverse con Piero e note salvate diverse
    const pc = await createPersona(browser, 'daniele_pc');
    const phone = await createPersona(browser, 'daniele_ph');
    const piero = await createPersona(browser, 'piero_merge');
    await matchContacts(pc, piero);
    await matchContacts(phone, piero);

    // Chat PC <-> Piero
    await pc.page.getByRole('button', { name: /piero_merge/ }).click();
    await pc.page
      .getByLabel('Messaggio', { exact: true })
      .fill('messaggio da PC a Piero');
    await pc.page.getByRole('button', { name: 'Invia', exact: true }).click();
    await expect(
      pc.page.getByText('messaggio da PC a Piero', { exact: true }),
    ).toBeVisible();
    await ensureConversationListVisible(pc.page);
    await pc.page
      .locator('footer.local-identity')
      .getByRole('button', { name: /^Messaggi salvati/ })
      .click();
    await pc.page
      .getByLabel('Messaggio', { exact: true })
      .fill('nota solo su PC');
    await pc.page.getByRole('button', { name: 'Invia', exact: true }).click();
    await expect(
      pc.page.getByText('nota solo su PC', { exact: true }),
    ).toBeVisible();

    // Chat Telefono <-> Piero
    await phone.page.getByRole('button', { name: /piero_merge/ }).click();
    await phone.page
      .getByLabel('Messaggio', { exact: true })
      .fill('messaggio da Telefono a Piero');
    await phone.page
      .getByRole('button', { name: 'Invia', exact: true })
      .click();
    await expect(
      phone.page.getByText('messaggio da Telefono a Piero', { exact: true }),
    ).toBeVisible();
    await ensureConversationListVisible(phone.page);
    await phone.page
      .locator('footer.local-identity')
      .getByRole('button', { name: /^Messaggi salvati/ })
      .click();
    await phone.page
      .getByLabel('Messaggio', { exact: true })
      .fill('nota solo su Telefono');
    await phone.page
      .getByRole('button', { name: 'Invia', exact: true })
      .click();
    await expect(
      phone.page.getByText('nota solo su Telefono', { exact: true }),
    ).toBeVisible();

    // When: l'utente sceglie di tenere il Tacitus ID del PC e avvia l'unione dal Telefono
    await ensureConversationListVisible(phone.page);
    await phone.page.getByLabel('Impostazioni', { exact: true }).click();
    await phone.page
      .getByRole('button', { name: 'Dispositivi', exact: true })
      .click();
    await phone.page.getByRole('tab', { name: 'Passa a un altro ID' }).click();
    await phone.page
      .getByRole('textbox', { name: /Tacitus ID da mantenere/i })
      .fill(pc.tacitusId);
    await phone.page
      .getByLabel(/Nome di questo dispositivo/i)
      .fill('Telefono unito');
    await phone.page
      .getByRole('button', { name: 'Genera codice', exact: true })
      .click();
    const mergeCode = await phone.page
      .getByTestId('merge-pairing-code')
      .innerText();
    expect(mergeCode).toMatch(/^tacitus-pair:\/\/v3\//);

    // And: il PC autorizza il Telefono
    await ensureConversationListVisible(pc.page);
    await pc.page.getByLabel('Impostazioni', { exact: true }).click();
    await pc.page
      .getByRole('button', { name: 'Dispositivi', exact: true })
      .click();
    await pc.page
      .getByLabel('Codice dispositivo', { exact: true })
      .fill(mergeCode);
    await pc.page
      .getByRole('button', { name: 'Aggiungi dispositivo', exact: true })
      .click();
    await expect(
      pc.page.getByText('Telefono unito', { exact: true }),
    ).toBeVisible({ timeout: 10_000 });
    await pc.page.keyboard.press('Escape');

    // And: il Telefono completa la migrazione
    const completeMergeBtn = phone.page.getByRole('button', {
      name: 'Completa unione',
      exact: true,
    });
    if (await completeMergeBtn.isVisible().catch(() => false)) {
      await completeMergeBtn.click().catch(() => undefined);
    }

    // Then: entrambi i dispositivi hanno l'identità unica del PC e TUTTI i messaggi di entrambi (zero perdite)
    await expect(phone.page.locator('.identity-summary strong')).toHaveText(
      'daniele_pc',
      { timeout: 15_000 },
    );

    await pc.page
      .locator('footer.local-identity')
      .getByRole('button', { name: /^Messaggi salvati/ })
      .click();
    await expect(
      pc.page.getByText('nota solo su PC', { exact: true }),
    ).toBeVisible({ timeout: 15_000 });
    await expect(
      pc.page.getByText('nota solo su Telefono', { exact: true }),
    ).toBeVisible({ timeout: 15_000 });

    await ensureConversationListVisible(pc.page);
    await pc.page.getByRole('button', { name: /piero_merge/ }).click();
    await expect(
      pc.page.getByText('messaggio da PC a Piero', { exact: true }),
    ).toBeVisible({ timeout: 15_000 });
    await expect(
      pc.page.getByText('messaggio da Telefono a Piero', { exact: true }),
    ).toBeVisible({ timeout: 15_000 });

    await ensureConversationListVisible(phone.page);
    await phone.page.getByRole('button', { name: /piero_merge/ }).click();
    await expect(
      phone.page.getByText('messaggio da PC a Piero', { exact: true }),
    ).toBeVisible({ timeout: 15_000 });
    await expect(
      phone.page.getByText('messaggio da Telefono a Piero', { exact: true }),
    ).toBeVisible({ timeout: 15_000 });

    await closePersonas(pc, phone, piero);
  });

  test('più schede aperte sullo stesso browser: rileva la seconda scheda e disconnette automaticamente la prima', async ({
    browser,
  }) => {
    // Given: Alice è connessa nella scheda 1
    const alice = await createPersona(browser, 'alice_tabs');

    // When: apre una seconda scheda nello stesso browser (stesso BrowserContext)
    const secondTab = await alice.context.newPage();
    await secondTab.goto('/');

    // Then: la scheda 2 diventa online e la scheda 1 viene disconnessa automaticamente senza ping-pong
    await expect(secondTab.locator('footer.local-identity')).toHaveAttribute(
      'data-connection',
      'online',
      { timeout: 15_000 },
    );
    await expect(
      alice.page.getByRole('heading', {
        name: /Tacitus è aperto in un’altra scheda/i,
      }),
    ).toBeVisible({ timeout: 10_000 });

    // When: l'utente clicca "Usa Tacitus in questa scheda" sulla scheda 1
    await alice.page
      .getByRole('button', { name: /Usa Tacitus in questa scheda/i })
      .click();

    // Then: la scheda 1 torna online e la scheda 2 viene disconnessa
    await expect(alice.page.locator('footer.local-identity')).toHaveAttribute(
      'data-connection',
      'online',
      { timeout: 15_000 },
    );
    await expect(
      secondTab.getByRole('heading', {
        name: /Tacitus è aperto in un’altra scheda/i,
      }),
    ).toBeVisible({ timeout: 10_000 });

    await closePersonas(alice);
  });
});

test('Gruppo con due nuove identità, nomina amministratore, trasferimento di proprietà e voto in un sondaggio cifrato', async ({
  browser,
}) => {
  test.setTimeout(60_000);
  // Given due nuove Identità locali entrano nello stesso Gruppo
  const [alice, bob] = await Promise.all([
    createPersona(browser, 'alice_ruoli'),
    createPersona(browser, 'bob_ruoli'),
  ]);
  const button = (person: Persona, name: string) =>
    person.page.getByRole('button', { name, exact: true });
  const group = 'Gruppo del fine settimana';
  const question = 'Quando ci vediamo al parco?';
  const poll = (person: Persona) =>
    person.page.getByRole('group', { name: question, exact: true });
  try {
    await matchContacts(alice, bob);
    await button(alice, 'Crea gruppo').click();
    await alice.page.getByLabel('Nome del gruppo').fill(group);
    await alice.page.getByRole('checkbox', { name: bob.nickname }).check();
    await alice.page
      .getByRole('dialog')
      .getByRole('button', { name: 'Crea gruppo' })
      .click();
    await bob.page
      .locator('.group-invite', { hasText: group })
      .getByRole('button', { name: 'Accetta' })
      .click();
    await openGroupIfClosed(bob.page, group);
    for (const person of [alice, bob]) {
      await expect(
        person.page.locator('.conversation-title').getByText('2 online'),
      ).toBeVisible({ timeout: 15_000 });
      await button(person, 'Impostazioni del gruppo').click();
    }

    // When Alice nomina Bob Amministratore
    await button(alice, `Nomina amministratore ${bob.nickname}`).click();
    await button(alice, 'Nomina amministratore').click();

    // Then Bob può gestire gli inviti ma non assegnare ruoli
    await expect(
      button(alice, `Revoca amministratore ${bob.nickname}`),
    ).toBeVisible();
    await expect(button(bob, 'Aggiungi membro')).toBeVisible();
    await expect(
      button(bob, `Trasferisci proprietà a ${alice.nickname}`),
    ).toHaveCount(0);

    // When Alice trasferisce la proprietà a Bob
    await button(alice, `Trasferisci proprietà a ${bob.nickname}`).click();
    await button(alice, 'Trasferisci proprietà').click();

    // Then solo Bob ha i comandi del Proprietario
    await expect(
      button(bob, `Trasferisci proprietà a ${alice.nickname}`),
    ).toBeVisible();
    await expect(
      alice.page.getByText('Proprietario', { exact: true }),
    ).toBeVisible();
    await expect(button(alice, 'Aggiungi membro')).toHaveCount(0);
    await Promise.all([
      alice.page.keyboard.press('Escape'),
      bob.page.keyboard.press('Escape'),
    ]);

    // When il nuovo Proprietario crea un sondaggio e Alice vota
    await button(bob, 'Allega').click();
    await bob.page.getByRole('menuitem', { name: 'Sondaggio' }).click();
    await bob.page.getByLabel('Domanda').fill(question);
    await bob.page.getByLabel('Opzione 1').fill('Sabato sera');
    await bob.page.getByLabel('Opzione 2').fill('Domenica sera');
    await button(bob, 'Invia sondaggio').click();
    const choice = poll(alice).getByRole('button', { name: /Domenica sera/ });
    await choice.click();

    // Then Bob riceve il voto e sul relay transitano solo buste cifrate
    await expect(choice).toHaveAttribute('aria-pressed', 'true');
    await expect(
      poll(bob).getByRole('button', { name: /Domenica sera/ }),
    ).toContainText('1 · 100%', { timeout: 15_000 });
    for (const person of [alice, bob]) {
      const messages = person.receivedFrames.filter(
        frame => frame.type === 'group.message.received',
      );
      expect(messages).toContainEqual(
        expect.objectContaining({
          body: expect.stringContaining('"ciphertext"'),
        }),
      );
      expect(JSON.stringify(messages)).not.toMatch(
        /group\.(poll|vote)|Quando ci vediamo|Sabato sera|Domenica sera/,
      );
    }
  } finally {
    await closePersonas(alice, bob);
  }
});
