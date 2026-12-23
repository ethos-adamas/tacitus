import {
  expect,
  test,
  type Browser,
  type BrowserContext,
  type Locator,
  type Page,
} from '@playwright/test';

type Theme = 'light' | 'dark' | 'retro' | 'evangelion';

type Persona = {
  context: BrowserContext;
  page: Page;
  tacitusId: string;
  nickname: string;
  consoleErrors: string[];
};

type BoxMetrics = Readonly<{
  width: number;
  height: number;
  x: number;
  y: number;
}>;

type DockAndComposerMetrics = Readonly<{
  dock: BoxMetrics;
  composer: BoxMetrics;
}>;

const THEMES: readonly Theme[] = ['light', 'dark', 'retro', 'evangelion'];

const isMobileProject = (): boolean =>
  test.info().project.name === 'chromium-mobile';

const settleLayout = async (page: Page): Promise<void> => {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise<void>(resolve =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );
  });
};

const settleFiniteTransitions = async (locator: Locator): Promise<void> => {
  await locator.evaluate(async element => {
    const animations = element.getAnimations({ subtree: true });
    const finite = animations.filter(animation => {
      const timing = animation.effect?.getComputedTiming();
      return timing?.iterations !== Infinity;
    });
    await Promise.allSettled(finite.map(animation => animation.finished));
    await new Promise<void>(resolve =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );
  });
};

const attachConsoleRecorder = (page: Page): string[] => {
  const errors: string[] = [];
  page.on('console', message => {
    if (message.type() === 'error') {
      const text = message.text();
      if (!text.includes('favicon')) {
        errors.push(text);
      }
    }
  });
  page.on('pageerror', error => {
    errors.push(error.message);
  });
  return errors;
};

const installAlertRecorder = async (context: BrowserContext): Promise<void> => {
  await context.addInitScript(() => {
    const win = window as unknown as {
      __tacitusAlerts?: string[];
    };
    win.__tacitusAlerts = [];
    const recordAlert = (node: Node) => {
      if (!(node instanceof Element)) return;
      const alerts = node.matches('[role="alert"]')
        ? [node]
        : Array.from(node.querySelectorAll('[role="alert"]'));
      for (const el of alerts) {
        const text = (el.textContent ?? '').trim();
        if (text) win.__tacitusAlerts?.push(text);
      }
    };
    const startObserver = () => {
      if (!document.body) {
        requestAnimationFrame(startObserver);
        return;
      }
      const observer = new MutationObserver(mutations => {
        for (const mutation of mutations) {
          for (const added of mutation.addedNodes) {
            recordAlert(added);
          }
        }
      });
      observer.observe(document.body, { childList: true, subtree: true });
    };
    startObserver();
  });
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
  await installAlertRecorder(context);
  const page = await context.newPage();
  const consoleErrors = attachConsoleRecorder(page);
  await page.goto('/');
  await page.getByLabel('Nickname', { exact: true }).fill(nickname);
  await page.getByRole('button', { name: 'Crea identità' }).click();
  await expect(page.locator('footer.local-identity')).toHaveAttribute(
    'data-connection',
    'online',
    { timeout: 20_000 },
  );

  await page.getByLabel('Impostazioni', { exact: true }).click();
  const tacitusId = (
    await page.locator('.settings-content .identity code').innerText()
  ).trim();
  await page.keyboard.press('Escape');
  await expect(page.locator('.settings-panel')).toHaveCount(0);

  return { context, page, tacitusId, nickname, consoleErrors };
};

const closePersonas = async (...personas: Persona[]): Promise<void> => {
  for (const persona of personas) {
    await persona.context.close().catch(() => {});
  }
};

const ensureConversationListVisible = async (page: Page): Promise<void> => {
  const backButton = page.getByRole('button', {
    name: 'Torna alle conversazioni',
  });
  if (await backButton.isVisible().catch(() => false)) {
    await backButton.click();
    await expect(page.locator('#conversation-list')).toBeVisible();
  }
};

const openChatRow = async (page: Page, name: string): Promise<void> => {
  await ensureConversationListVisible(page);
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const row = page
    .locator('#conversation-list')
    .getByRole('button', { name: new RegExp(`^${escaped}(?:,|$)`) })
    .first();
  await expect(row).toBeVisible({ timeout: 20_000 });
  await row.click();
  await expect(page.locator('.conversation-title h2')).toContainText(name, {
    timeout: 15_000,
  });
};

const addContact = async (page: Page, tacitusId: string): Promise<void> => {
  await ensureConversationListVisible(page);
  await page.locator('.panel-title .add').click();
  await page
    .getByRole('textbox', { name: 'Tacitus ID', exact: true })
    .fill(tacitusId);
  await page.getByRole('button', { name: 'Aggiungi', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
};

const matchContacts = async (alice: Persona, bob: Persona): Promise<void> => {
  await addContact(alice.page, bob.tacitusId);
  await addContact(bob.page, alice.tacitusId);
  await expect(
    alice.page
      .locator('#conversation-list')
      .getByRole('button', { name: new RegExp(`${bob.nickname}, Online`) }),
  ).toBeVisible({ timeout: 20_000 });
  await expect(
    bob.page
      .locator('#conversation-list')
      .getByRole('button', { name: new RegExp(`${alice.nickname}, Online`) }),
  ).toBeVisible({ timeout: 20_000 });
};

const sendTextMessage = async (page: Page, text: string): Promise<void> => {
  const input = page.getByLabel('Messaggio', { exact: true });
  await expect(input).toBeEnabled({ timeout: 15_000 });
  await input.fill(text);
  await page.getByRole('button', { name: 'Invia', exact: true }).click();
};

const createPngBase64 = async (
  page: Page,
  color: string,
  width = 160,
  height = 120,
): Promise<string> =>
  page.evaluate(
    ({ fill, w, h }) => {
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d')!;
      ctx.fillStyle = fill;
      ctx.fillRect(0, 0, w, h);
      return canvas.toDataURL('image/png').split(',')[1];
    },
    { fill: color, w: width, h: height },
  );

const setThemePreservingChat = async (
  page: Page,
  theme: Theme,
  peerNickname: string,
): Promise<void> => {
  const settingsButton = page.getByLabel('Impostazioni', { exact: true });
  let leftChat = false;
  if (!(await settingsButton.isVisible().catch(() => false))) {
    await ensureConversationListVisible(page);
    leftChat = true;
  }
  await settingsButton.click();
  await expect(page.locator('.settings-panel')).toBeVisible();
  await page.getByLabel('Tema').selectOption(theme);
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
  await page.keyboard.press('Escape');
  await expect(page.locator('.settings-panel')).toHaveCount(0);
  if (leftChat) {
    await openChatRow(page, peerNickname);
  }
  await expect(page.locator('.album-dock')).toBeVisible({ timeout: 10_000 });
  if (theme === 'evangelion') {
    await page.waitForFunction(
      () => {
        const dock = document.querySelector('.album-dock');
        if (!dock) return false;
        const dockStyle = getComputedStyle(dock);
        const faces = Array.from(document.fonts);
        const hasLoaded = (family: string) =>
          faces.some(
            face =>
              face.family.replace(/^["']|["']$/g, '') === family &&
              face.status === 'loaded',
          );
        return (
          dockStyle.borderRadius === '0px' &&
          dockStyle.backgroundColor === 'rgb(18, 9, 10)' &&
          hasLoaded('Barlow Condensed') &&
          hasLoaded('Share Tech Mono')
        );
      },
      undefined,
      { timeout: 10_000 },
    );
  } else if (theme === 'retro') {
    await page.waitForFunction(
      () => {
        const faces = Array.from(document.fonts);
        const hasLoaded = (family: string) =>
          faces.some(
            face =>
              face.family.replace(/^["']|["']$/g, '') === family &&
              face.status === 'loaded',
          );
        return (
          getComputedStyle(document.documentElement)
            .getPropertyValue('--ui')
            .trim() === '1.2' &&
          hasLoaded('VT323') &&
          hasLoaded('JetBrains Mono Variable')
        );
      },
      undefined,
      { timeout: 10_000 },
    );
  } else {
    await page.waitForFunction(
      () => {
        const dock = document.querySelector('.album-dock');
        if (!dock) return false;
        return getComputedStyle(dock).backdropFilter !== 'none';
      },
      undefined,
      { timeout: 10_000 },
    );
  }
  await settleLayout(page);
};

const readRecordedAlerts = async (page: Page): Promise<string[]> =>
  page.evaluate(() => {
    const win = window as unknown as { __tacitusAlerts?: string[] };
    return [...(win.__tacitusAlerts ?? [])];
  });

const expectNoAlertsOrConsoleErrors = async (
  personas: readonly Persona[],
  label: string,
): Promise<void> => {
  for (const persona of personas) {
    await expect(
      persona.page.locator('.toast[role="alert"]'),
      `${label}: visible alert toast on ${persona.nickname}`,
    ).toHaveCount(0);
    const alerts = await readRecordedAlerts(persona.page);
    expect(
      alerts,
      `${label}: recorded [role="alert"] on ${persona.nickname}`,
    ).toEqual([]);
    expect(
      persona.consoleErrors,
      `${label}: console errors on ${persona.nickname}`,
    ).toEqual([]);
  }
};

const readElementBox = async (
  page: Page,
  target: Locator,
  label: string,
): Promise<BoxMetrics> => {
  await settleFiniteTransitions(target);
  await settleLayout(page);
  const box = await target.boundingBox();
  expect(box, `Expected ${label} boundingBox to exist`).not.toBeNull();
  return box!;
};

const readDockBox = async (page: Page, dock: Locator): Promise<BoxMetrics> =>
  readElementBox(page, dock, '.album-dock');

const expectMessageAboveDock = async (
  page: Page,
  dock: Locator,
  message: Locator,
  stateLabel: string,
): Promise<BoxMetrics> => {
  const messages = page.locator('.messages');
  await settleFiniteTransitions(dock);
  await settleFiniteTransitions(messages);
  await messages.evaluate(element => {
    element.scrollTop = element.scrollHeight;
  });
  await settleLayout(page);

  const dockBox = await readDockBox(page, dock);
  await expect(message).toBeVisible();
  const messageBox = await message.boundingBox();
  expect(
    messageBox,
    `${stateLabel}: expected incoming .message boundingBox to exist`,
  ).not.toBeNull();
  expect(
    messageBox!.y + messageBox!.height,
    `${stateLabel}: incoming .message bottom (${messageBox!.y + messageBox!.height}) overlaps .album-dock top (${dockBox.y})`,
  ).toBeLessThanOrEqual(dockBox.y + 1);

  const timestamp = message.locator('time');
  await expect(timestamp).toBeVisible();
  const timeBox = await timestamp.boundingBox();
  expect(
    timeBox,
    `${stateLabel}: expected incoming <time> boundingBox to exist`,
  ).not.toBeNull();
  expect(
    timeBox!.y + timeBox!.height,
    `${stateLabel}: incoming <time> bottom (${timeBox!.y + timeBox!.height}) overlaps .album-dock top (${dockBox.y})`,
  ).toBeLessThanOrEqual(dockBox.y + 1);

  return dockBox;
};

test.describe('Tacitus 5.1.0 — Floating Photo Dock Accordion Regression Suite', () => {
  test('Scenario 1 — Photo Staging, Auto-Collapsing Sending Accordion, Expand/Collapse Inspection & Clean Abort', async ({
    browser,
  }) => {
    test.setTimeout(90_000);
    const mobile = isMobileProject();

    // Given: Alice and Bob have an active 1:1 E2EE session with prior messages visible
    const alice = await createPersona(browser, 'alice_dock510');
    const bob = await createPersona(browser, 'bob_dock510');

    try {
      await matchContacts(alice, bob);
      await openChatRow(alice.page, bob.nickname);
      await openChatRow(bob.page, alice.nickname);

      const priorMessageText = 'Messaggio visibile sopra la dock foto';
      await sendTextMessage(alice.page, priorMessageText);
      await expect(
        bob.page.getByText(priorMessageText, { exact: true }),
      ).toBeVisible({ timeout: 15_000 });
      const priorMessage = alice.page.getByText(priorMessageText, {
        exact: true,
      });
      await expect(priorMessage).toBeVisible();

      const incomingMessageText =
        'Messaggio in arrivo a sinistra sopra la dock';
      await sendTextMessage(bob.page, incomingMessageText);
      const incomingMessage = alice.page
        .locator('.message:not(.outgoing)')
        .filter({ hasText: incomingMessageText })
        .last();
      await expect(incomingMessage).toBeVisible({ timeout: 15_000 });
      await expect(incomingMessage.locator('time')).toBeVisible();

      // When: Alice stages 2 photos in the composer
      const [pngOne, pngTwo] = await Promise.all([
        createPngBase64(alice.page, '#2f8f67', 160, 120),
        createPngBase64(alice.page, '#3b6ea5', 160, 120),
      ]);
      await alice.page.getByLabel('Scegli foto').setInputFiles([
        {
          name: 'dock-photo-1.png',
          mimeType: 'image/png',
          buffer: Buffer.from(pngOne, 'base64'),
        },
        {
          name: 'dock-photo-2.png',
          mimeType: 'image/png',
          buffer: Buffer.from(pngTwo, 'base64'),
        },
      ]);

      const preview = alice.page.locator('.album-preview');
      const dock = preview.locator('.album-dock');
      const toggle = preview.locator('.album-dock-toggle');
      const bodyWrap = preview.locator('.album-dock-body-wrap');
      const addMore = preview.getByRole('button', {
        name: 'Aggiungi altre foto',
        exact: true,
      });

      // Then: staging dock opens expanded, shows 2 thumbnails + add-more tile, stays compact, and does not overlap Bob's incoming message + timestamp
      await expect(preview).toBeVisible({ timeout: 10_000 });
      await expect(preview).toHaveAttribute('data-collapsed', 'false');
      await expect(preview).toHaveAttribute('data-sending', 'false');
      await expect(toggle).toHaveAttribute('aria-expanded', 'true');
      await expect(preview.locator('.album-dock-count')).toHaveText(
        '2/10 foto',
      );
      await expect(preview.locator('.album-preview-list figure')).toHaveCount(
        2,
      );
      await expect(addMore).toBeVisible();
      await expect(preview.locator('.album-dock-mini-thumb')).toHaveCount(0);

      const stagingExpandedBox = await expectMessageAboveDock(
        alice.page,
        dock,
        incomingMessage,
        'Expanded staging state',
      );
      expect(stagingExpandedBox.height).toBeLessThanOrEqual(mobile ? 175 : 140);
      if (!mobile) {
        expect(stagingExpandedBox.width).toBeLessThanOrEqual(640);
      }

      // When: Alice manually collapses and re-expands the dock while staging
      await toggle.click();

      // Then: dock collapses to compact floating pill and expands cleanly on second click
      await expect(preview).toHaveAttribute('data-collapsed', 'true');
      await expect(toggle).toHaveAttribute('aria-expanded', 'false');
      await expect(bodyWrap).toHaveAttribute('aria-hidden', 'true');
      await expect(preview.locator('.album-dock-mini-thumb')).toHaveCount(1);
      await expect
        .poll(async () => (await readDockBox(alice.page, dock)).height, {
          timeout: 5_000,
        })
        .toBeLessThanOrEqual(46);
      const stagingCollapsedBox = await readDockBox(alice.page, dock);
      expect(stagingCollapsedBox.width).toBeLessThanOrEqual(290);

      await toggle.click();
      await expect(preview).toHaveAttribute('data-collapsed', 'false');
      await expect(toggle).toHaveAttribute('aria-expanded', 'true');
      await expect(bodyWrap).toHaveAttribute('aria-hidden', 'false');
      await expect(preview.locator('.album-dock-mini-thumb')).toHaveCount(0);

      // When: Alice clicks "Invia album" (transfer stays active waiting for Bob's consent)
      await preview
        .getByRole('button', { name: 'Invia album', exact: true })
        .click();

      await expect(
        bob.page.getByRole('button', { name: 'Accetta foto', exact: true }),
      ).toBeVisible({ timeout: 15_000 });

      // Then: .album-preview auto-collapses into compact sending pill with zero duplicate TransferStatusIndicator, no premature active thumbnail, and unobstructed incoming message
      await expect(preview).toHaveAttribute('data-sending', 'true');
      await expect(preview).toHaveAttribute('data-collapsed', 'true');
      await expect(toggle).toHaveAttribute('aria-expanded', 'false');
      await expect(bodyWrap).toHaveAttribute('aria-hidden', 'true');
      await expect(preview.locator('.album-dock-mini-thumb')).toHaveCount(1);
      await expect(preview.locator('.album-dock-status-text')).toBeVisible();
      await expect(preview.locator('.album-dock-status-text')).toContainText(
        'In attesa del consenso',
      );
      await expect(preview.locator('.album-dock-progress-track')).toBeVisible();
      await expect(
        alice.page.locator('.composer .transfer-status-trigger'),
      ).toHaveCount(0);
      await expect(
        preview.locator(
          '.album-preview-list figure[data-sending-state="active"]',
        ),
      ).toHaveCount(0);

      await expect
        .poll(async () => (await readDockBox(alice.page, dock)).height, {
          timeout: 5_000,
        })
        .toBeLessThanOrEqual(46);
      const sendingCollapsedBox = await expectMessageAboveDock(
        alice.page,
        dock,
        incomingMessage,
        'Collapsed sending state',
      );
      expect(sendingCollapsedBox.height).toBeLessThanOrEqual(46);
      expect(sendingCollapsedBox.width).toBeLessThanOrEqual(290);

      await expect(priorMessage).toBeVisible();
      const priorMessageBox = await priorMessage.boundingBox();
      expect(priorMessageBox).not.toBeNull();
      expect(priorMessageBox!.y + priorMessageBox!.height).toBeLessThanOrEqual(
        sendingCollapsedBox.y + 1,
      );

      // When: Alice clicks .album-dock-toggle to lift and inspect the active transfer
      await toggle.click();

      // Then: accordion expands showing thumbnails without remove buttons, no active state while awaiting consent, zero duplicate trigger, unobstructed incoming message, and exposing "Interrompi album"
      await expect(preview).toHaveAttribute('data-collapsed', 'false');
      await expect(toggle).toHaveAttribute('aria-expanded', 'true');
      await expect(bodyWrap).toHaveAttribute('aria-hidden', 'false');
      await expect(preview.locator('.album-preview-list figure')).toHaveCount(
        2,
      );
      await expect(preview.locator('.album-thumb-remove')).toHaveCount(0);
      await expect(
        preview.locator(
          '.album-preview-list figure[data-sending-state="active"]',
        ),
      ).toHaveCount(0);
      await expect(
        alice.page.locator('.composer .transfer-status-trigger'),
      ).toHaveCount(0);
      const abortButton = preview.getByRole('button', {
        name: 'Interrompi album',
        exact: true,
      });
      await expect(abortButton).toBeVisible();

      await expectMessageAboveDock(
        alice.page,
        dock,
        incomingMessage,
        'Expanded sending state',
      );

      // When: Alice collapses the sending dock back down
      await toggle.click();

      // Then: dock returns to compact pill height
      await expect(preview).toHaveAttribute('data-collapsed', 'true');
      await expect(toggle).toHaveAttribute('aria-expanded', 'false');
      await expect
        .poll(async () => (await readDockBox(alice.page, dock)).height, {
          timeout: 5_000,
        })
        .toBeLessThanOrEqual(46);

      // When: Alice expands again and clicks "Interrompi album"
      await toggle.click();
      await expect(abortButton).toBeVisible();
      await abortButton.click();

      // Then: transfer aborts cleanly (Bob's offer disappears) and dock auto-expands with both photos retained for retry
      await expect(
        bob.page.getByRole('button', { name: 'Accetta foto', exact: true }),
      ).toHaveCount(0, { timeout: 15_000 });
      await expect(preview).toHaveAttribute('data-sending', 'false', {
        timeout: 10_000,
      });
      await expect(preview).toHaveAttribute('data-collapsed', 'false');
      await expect(toggle).toHaveAttribute('aria-expanded', 'true');
      await expect(preview.locator('.album-preview-list figure')).toHaveCount(
        2,
      );
      await expect(preview.locator('.album-dock-count')).toHaveText(
        '2/10 foto',
      );
      await expect(
        preview.getByRole('button', { name: 'Invia album', exact: true }),
      ).toBeEnabled();

      const aliceAlerts = await readRecordedAlerts(alice.page);
      expect(
        aliceAlerts.filter(text => text !== 'Trasferimento album interrotto.'),
        'Scenario 1: unexpected alerts on Alice',
      ).toEqual([]);
      expect(alice.consoleErrors).toEqual([]);
      await expectNoAlertsOrConsoleErrors([bob], 'Scenario 1');
    } finally {
      await closePersonas(alice, bob);
    }
  });

  test('Scenario 2 — Zero Layout Shift Across All 4 Themes (light, dark, retro, evangelion) in Expanded & Collapsed States', async ({
    browser,
  }) => {
    test.setTimeout(90_000);
    const mobile = isMobileProject();

    // Given: Alice and Bob have an active 1:1 chat and Alice stages a photo
    const alice = await createPersona(browser, 'alice_theme510');
    const bob = await createPersona(browser, 'bob_theme510');

    try {
      await matchContacts(alice, bob);
      await openChatRow(alice.page, bob.nickname);

      const png = await createPngBase64(alice.page, '#d97706', 160, 120);
      await alice.page.getByLabel('Scegli foto').setInputFiles({
        name: 'theme-stability.png',
        mimeType: 'image/png',
        buffer: Buffer.from(png, 'base64'),
      });

      const preview = alice.page.locator('.album-preview');
      const dock = preview.locator('.album-dock');
      const composer = alice.page.locator('.composer');
      const toggle = preview.locator('.album-dock-toggle');
      await expect(preview).toBeVisible({ timeout: 10_000 });

      const expandedMetrics = new Map<Theme, DockAndComposerMetrics>();
      const collapsedMetrics = new Map<Theme, DockAndComposerMetrics>();

      // When: switching through light, dark, retro, and evangelion and measuring expanded & collapsed .album-dock and .composer bounds
      for (const theme of THEMES) {
        await setThemePreservingChat(alice.page, theme, bob.nickname);
        await expect(preview).toBeVisible({ timeout: 10_000 });

        if ((await preview.getAttribute('data-collapsed')) === 'true') {
          await toggle.click();
          await expect(preview).toHaveAttribute('data-collapsed', 'false');
        }
        const expandedDockBox = await readDockBox(alice.page, dock);
        expect(expandedDockBox.height).toBeLessThanOrEqual(mobile ? 175 : 140);
        const expandedComposerBox = await readElementBox(
          alice.page,
          composer,
          '.composer',
        );
        expandedMetrics.set(theme, {
          dock: expandedDockBox,
          composer: expandedComposerBox,
        });

        await toggle.click();
        await expect(preview).toHaveAttribute('data-collapsed', 'true');
        await expect
          .poll(async () => (await readDockBox(alice.page, dock)).height, {
            timeout: 5_000,
          })
          .toBeLessThanOrEqual(46);
        const collapsedDockBox = await readDockBox(alice.page, dock);
        const collapsedComposerBox = await readElementBox(
          alice.page,
          composer,
          '.composer',
        );
        collapsedMetrics.set(theme, {
          dock: collapsedDockBox,
          composer: collapsedComposerBox,
        });
      }

      // Then: .album-dock and .composer width, height, x, and y stay within <= 1px across all 4 themes in both expanded and collapsed states
      const baselineExpanded = expandedMetrics.get('light');
      const baselineCollapsed = collapsedMetrics.get('light');
      expect(baselineExpanded).toBeDefined();
      expect(baselineCollapsed).toBeDefined();

      const assertWithinOnePx = (
        actual: BoxMetrics,
        baseline: BoxMetrics,
        label: string,
      ) => {
        for (const prop of ['width', 'height', 'x', 'y'] as const) {
          expect(
            Math.abs(actual[prop] - baseline[prop]),
            `${label} ${prop} shift: ${actual[prop]} vs ${baseline[prop]}`,
          ).toBeLessThanOrEqual(1);
        }
      };

      for (const theme of THEMES) {
        const expanded = expandedMetrics.get(theme);
        const collapsed = collapsedMetrics.get(theme);
        expect(expanded).toBeDefined();
        expect(collapsed).toBeDefined();

        assertWithinOnePx(
          expanded!.dock,
          baselineExpanded!.dock,
          `Expanded .album-dock on ${theme}`,
        );
        assertWithinOnePx(
          expanded!.composer,
          baselineExpanded!.composer,
          `Expanded .composer on ${theme}`,
        );
        assertWithinOnePx(
          collapsed!.dock,
          baselineCollapsed!.dock,
          `Collapsed .album-dock on ${theme}`,
        );
        assertWithinOnePx(
          collapsed!.composer,
          baselineCollapsed!.composer,
          `Collapsed .composer on ${theme}`,
        );
      }

      await expectNoAlertsOrConsoleErrors(
        [alice, bob],
        'Scenario 2 — Theme Stability',
      );
    } finally {
      await closePersonas(alice, bob);
    }
  });
});
