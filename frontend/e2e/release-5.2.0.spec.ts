import {
  expect,
  test,
  type Browser,
  type BrowserContext,
  type Page,
} from '@playwright/test';

type Theme = 'light' | 'dark' | 'retro' | 'evangelion';

const THEMES: readonly Theme[] = ['light', 'dark', 'retro', 'evangelion'];

type BoxMetrics = {
  x: number;
  y: number;
  width: number;
  height: number;
};

type Persona = {
  context: BrowserContext;
  page: Page;
  tacitusId: string;
  nickname: string;
  consoleErrors: string[];
};

const selectThemeAndWaitForFonts = async (
  page: Page,
  theme: Theme,
): Promise<void> => {
  await page.getByLabel('Impostazioni', { exact: true }).click();
  await expect(page.locator('.settings-panel')).toBeVisible();
  await page.getByLabel('Tema').selectOption(theme);
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
  await page.keyboard.press('Escape');
  await expect(page.locator('.settings-panel')).toHaveCount(0);

  if (theme === 'evangelion') {
    await page.waitForFunction(
      () => {
        const heading = document.querySelector('.panel-title h1');
        if (!heading) return false;
        const radiusPanel = getComputedStyle(document.documentElement)
          .getPropertyValue('--radius-panel')
          .trim();
        const faces = Array.from(document.fonts);
        const hasLoaded = (family: string) =>
          faces.some(
            face =>
              face.family.replace(/^["']|["']$/g, '') === family &&
              face.status === 'loaded',
          );
        return (
          radiusPanel === '0px' &&
          getComputedStyle(heading).textTransform === 'uppercase' &&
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
        return hasLoaded('VT323') && hasLoaded('JetBrains Mono Variable');
      },
      undefined,
      { timeout: 10_000 },
    );
  } else {
    await page.evaluate(() => document.fonts.ready);
  }

  await page.evaluate(
    () =>
      new Promise<void>(resolve =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
};

const readBoxMetrics = async (
  page: Page,
  selector: string,
): Promise<BoxMetrics> => {
  const locator = page.locator(selector);
  await expect(locator).toBeVisible({ timeout: 10_000 });
  const box = await locator.boundingBox();
  expect(box, `Expected bounding box for ${selector}`).not.toBeNull();
  return box!;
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

test.describe('Tacitus 5.2.0 — Onboarding, Frictionless Contact Exchange & Stability', () => {
  test('Scenario 1 — Malformed #add=% resilience, trailing-space nickname, actionable empty state, share-text paste & auto-open chat on accept', async ({
    browser,
  }, testInfo) => {
    test.setTimeout(90_000);
    const bob = await createPersona(browser, 'bob_520');
    const { viewport, isMobile, hasTouch, deviceScaleFactor, userAgent } =
      testInfo.project.use;
    const aliceContext = await browser.newContext({
      viewport,
      isMobile,
      hasTouch,
      deviceScaleFactor,
      userAgent,
    });
    const alicePage = await aliceContext.newPage();
    const aliceErrors = attachConsoleRecorder(alicePage);

    try {
      // Given: a brand-new user lands on a malformed #add=% URL (must NEVER crash React)
      await alicePage.goto('/#add=%E0%A4%A');
      await expect(
        alicePage.getByLabel('Nickname', { exact: true }),
      ).toBeVisible({
        timeout: 15_000,
      });

      // When: she creates an identity with a mobile-keyboard trailing space
      await alicePage
        .getByLabel('Nickname', { exact: true })
        .fill('alice_520 ');
      await alicePage.getByRole('button', { name: 'Crea identità' }).click();

      // Then: the malformed #add=% URL produces an explicit error alert toast (never crashes React)
      await expect(alicePage.locator('.toast[role="alert"]')).toContainText(
        'Link di contatto non valido.',
        { timeout: 15_000 },
      );
      await expect(alicePage.locator('footer.local-identity')).toHaveAttribute(
        'data-connection',
        'online',
        { timeout: 20_000 },
      );

      // Then: desktop shows a single primary "Condividi il mio link" CTA inside .conversation-welcome (hidden in sidebar), while mobile shows quick actions inside #conversation-list
      const sidebarQuickActions = alicePage.locator(
        '#conversation-list .conversation-list-empty .empty-quick-actions',
      );
      const welcomeQuickActions = alicePage.locator(
        '.conversation-welcome .empty-quick-actions',
      );
      const emptyActions = isMobile ? sidebarQuickActions : welcomeQuickActions;
      const shareCta = emptyActions.getByRole('button', {
        name: 'Condividi il mio link',
      });
      const addCta = emptyActions.getByRole('button', {
        name: 'Aggiungi contatto',
      });
      await expect(shareCta).toBeVisible();
      await expect(addCta).toBeVisible();
      if (isMobile) {
        await expect(welcomeQuickActions).toBeHidden();
      } else {
        await expect(sidebarQuickActions).toBeHidden();
        await expect(
          alicePage.getByRole('button', { name: 'Condividi il mio link' }),
        ).toHaveCount(1);
      }

      // When: she clicks the visible 1-click "Aggiungi contatto" CTA and pastes messy share-sheet text containing Bob's link
      await addCta.click();
      const dialog = alicePage.getByRole('dialog');
      await expect(dialog).toBeVisible();
      await dialog
        .getByRole('textbox', { name: 'Tacitus ID', exact: true })
        .fill(
          `Aggiungimi su Tacitus (bob_520) https://tacitus.ethos-adamas.it/#add=${bob.tacitusId}!`,
        );
      await dialog
        .getByRole('button', { name: 'Aggiungi', exact: true })
        .click();
      await expect(dialog).toHaveCount(0, { timeout: 15_000 });

      // Then: Alice gets a confirmation toast with zero toast overlap (prior error alert dismissed) and Bob sees the incoming contact request
      await expect(alicePage.locator('.toast.success')).toContainText(
        'Richiesta di contatto inviata.',
        { timeout: 10_000 },
      );
      await expect(alicePage.locator('.toast[role="alert"]')).toHaveCount(0);
      const requestCard = bob.page.locator('.contact-request');
      await expect(requestCard).toContainText('alice_520', {
        timeout: 15_000,
      });

      // When: Bob clicks "Accetta"
      await requestCard
        .getByRole('button', { name: 'Accetta', exact: true })
        .click();

      // Then: Bob's chat with alice_520 auto-opens immediately without an extra click and E2EE messaging works
      await expect(bob.page.locator('.conversation-title h2')).toContainText(
        'alice_520',
        { timeout: 15_000 },
      );
      const bobInput = bob.page.getByLabel('Messaggio', { exact: true });
      await expect(bobInput).toBeEnabled({ timeout: 15_000 });
      await bobInput.fill('Benvenuta senza attriti su 5.2.0!');
      await bob.page
        .getByRole('button', { name: 'Invia', exact: true })
        .click();

      await alicePage
        .locator('#conversation-list')
        .getByRole('button', { name: /bob_520/ })
        .first()
        .click({ timeout: 15_000 });
      await expect(
        alicePage.getByText('Benvenuta senza attriti su 5.2.0!'),
      ).toBeVisible({ timeout: 15_000 });

      expect(aliceErrors).toEqual([]);
      expect(bob.consoleErrors).toEqual([]);
    } finally {
      await Promise.all([aliceContext.close(), bob.context.close()]);
    }
  });

  test('Scenario 2 — Pending contact request badge on mobile Back button while chatting & ConfirmDialog on Blocca', async ({
    browser,
  }, testInfo) => {
    test.setTimeout(90_000);
    const alice = await createPersona(browser, 'alice_mob52');
    const bob = await createPersona(browser, 'bob_mob52');
    const carol = await createPersona(browser, 'carol_mob52');

    try {
      // Given: Alice and Bob are connected and Bob has Alice's chat open
      await alice.page.locator('.panel-title .add').click();
      await alice.page
        .getByRole('textbox', { name: 'Tacitus ID', exact: true })
        .fill(bob.tacitusId);
      await alice.page
        .getByRole('button', { name: 'Aggiungi', exact: true })
        .click();
      await expect(bob.page.locator('.contact-request')).toContainText(
        'alice_mob52',
        { timeout: 15_000 },
      );
      await bob.page
        .locator('.contact-request')
        .getByRole('button', { name: 'Accetta', exact: true })
        .click();
      await expect(bob.page.locator('.conversation-title h2')).toContainText(
        'alice_mob52',
        { timeout: 15_000 },
      );

      // When: Carol sends a contact request while Bob is inside Alice's chat
      await carol.page.locator('.panel-title .add').click();
      await carol.page
        .getByRole('textbox', { name: 'Tacitus ID', exact: true })
        .fill(bob.tacitusId);
      await carol.page
        .getByRole('button', { name: 'Aggiungi', exact: true })
        .click();

      // Then: on mobile Bob sees the pending request badge on Back button and can return to block with confirmation
      if (testInfo.project.use.isMobile) {
        const backButton = bob.page.getByRole('button', {
          name: 'Torna alle conversazioni',
        });
        await expect(backButton.locator('.back-requests-badge')).toHaveText(
          '1',
          { timeout: 15_000 },
        );
        await backButton.click();
      }

      const carolReq = bob.page.locator('.contact-request');
      await expect(carolReq).toContainText('carol_mob52', { timeout: 15_000 });
      await carolReq
        .getByRole('button', { name: 'Blocca', exact: true })
        .click();
      await expect(
        bob.page.getByRole('button', {
          name: 'Blocca definitivamente',
          exact: true,
        }),
      ).toBeVisible();
      await bob.page
        .getByRole('button', { name: 'Blocca definitivamente', exact: true })
        .click();
      await expect(carolReq).toHaveCount(0);

      expect(alice.consoleErrors).toEqual([]);
      expect(bob.consoleErrors).toEqual([]);
      expect(carol.consoleErrors).toEqual([]);
    } finally {
      await Promise.all([
        alice.context.close(),
        bob.context.close(),
        carol.context.close(),
      ]);
    }
  });

  test('Scenario 3 — Zero layout shift on empty state across all 4 themes (light, dark, retro, evangelion)', async ({
    browser,
  }, testInfo) => {
    test.setTimeout(90_000);
    const isMobile = Boolean(testInfo.project.use.isMobile);
    const alice = await createPersona(browser, 'alice_theme52');

    try {
      const listEmptyBoxes = new Map<Theme, BoxMetrics>();
      const welcomeBoxes = new Map<Theme, BoxMetrics>();

      // When: switching through all 4 themes on the empty state and recording geometry
      for (const theme of THEMES) {
        await selectThemeAndWaitForFonts(alice.page, theme);
        listEmptyBoxes.set(
          theme,
          await readBoxMetrics(
            alice.page,
            '#conversation-list .conversation-list-empty',
          ),
        );
        if (!isMobile) {
          welcomeBoxes.set(
            theme,
            await readBoxMetrics(alice.page, '.conversation-welcome'),
          );
        }
      }

      // Then: .conversation-list-empty keeps identical height, x, y, and width across all 4 themes (<= 1px)
      const listBaseline = listEmptyBoxes.get('light')!;
      for (const theme of THEMES) {
        const current = listEmptyBoxes.get(theme)!;
        for (const prop of ['x', 'y', 'width', 'height'] as const) {
          expect(
            Math.abs(current[prop] - listBaseline[prop]),
            `.conversation-list-empty ${prop} shifted on ${theme}: ${current[prop]} vs ${listBaseline[prop]}`,
          ).toBeLessThanOrEqual(1);
        }
      }

      // Then: on desktop, .conversation-welcome keeps identical horizontal geometry (x, width) across all 4 themes and identical box between light & dark
      if (!isMobile) {
        const welcomeBaseline = welcomeBoxes.get('light')!;
        for (const theme of THEMES) {
          const current = welcomeBoxes.get(theme)!;
          for (const prop of ['x', 'width'] as const) {
            expect(
              Math.abs(current[prop] - welcomeBaseline[prop]),
              `.conversation-welcome ${prop} shifted on ${theme}: ${current[prop]} vs ${welcomeBaseline[prop]}`,
            ).toBeLessThanOrEqual(1);
          }
        }
        const darkWelcome = welcomeBoxes.get('dark')!;
        for (const prop of ['x', 'y', 'width', 'height'] as const) {
          expect(
            Math.abs(darkWelcome[prop] - welcomeBaseline[prop]),
            `.conversation-welcome ${prop} shifted on dark: ${darkWelcome[prop]} vs ${welcomeBaseline[prop]}`,
          ).toBeLessThanOrEqual(1);
        }
      }

      expect(alice.consoleErrors).toEqual([]);
    } finally {
      await alice.context.close();
    }
  });

  test('Scenario 4 — SettingsPopover focuses dialog container, restores focus on Escape, blocks tap-through on Nickname, and matches authenticated AppHeader', async ({
    page,
  }, testInfo) => {
    test.setTimeout(60_000);
    const consoleErrors = attachConsoleRecorder(page);

    // Given: a visitor lands on the unauthenticated IdentitySetup screen with a resolved theme
    await page.goto('/');
    const nicknameInput = page.getByLabel('Nickname', { exact: true });
    await expect(nicknameInput).toBeVisible({
      timeout: 15_000,
    });
    await expect(page.locator('html')).toHaveAttribute(
      'data-theme',
      /^(?:light|dark|retro|evangelion)$/,
    );
    const initialTheme = await page.locator('html').getAttribute('data-theme');
    const settingsTrigger = page.getByRole('button', {
      name: 'Impostazioni Tacitus',
      exact: true,
    });

    // When: the visitor opens "Impostazioni Tacitus"
    await settingsTrigger.click();

    // Then: dialog "Impostazioni Tacitus" is visible and focused, NOT the Tema <select>
    const panel = page.getByRole('dialog', { name: 'Impostazioni Tacitus' });
    const temaSelect = panel.getByRole('combobox', {
      name: 'Tema',
      exact: true,
    });
    await expect(panel).toBeVisible();
    await expect(temaSelect).toBeVisible();
    await expect(panel).toBeFocused();
    await expect(temaSelect).not.toBeFocused();
    const activeFocusState = await page.evaluate(() => {
      const active = document.activeElement;
      return {
        isPanel: Boolean(active?.classList.contains('settings-panel')),
        isSelect: active?.tagName === 'SELECT',
      };
    });
    expect(activeFocusState).toEqual({ isPanel: true, isSelect: false });

    // When: the visitor presses Tab to move focus into the Tema <select> and selects a theme
    await page.keyboard.press('Tab');
    await expect(temaSelect).toBeFocused();
    const targetTheme: Theme = initialTheme === 'dark' ? 'light' : 'dark';
    await temaSelect.selectOption(targetTheme);

    // Then: the selected theme is applied cleanly
    await expect(page.locator('html')).toHaveAttribute(
      'data-theme',
      targetTheme,
    );
    await expect(temaSelect).toHaveValue(targetTheme);

    // When: the visitor presses Escape
    await page.keyboard.press('Escape');

    // Then: .settings-panel closes cleanly and restores focus to the trigger button
    await expect(panel).toHaveCount(0);
    await expect(settingsTrigger).toBeFocused();

    // When: the visitor re-opens Impostazioni Tacitus and taps/clicks the coordinates of Nickname underneath (outside .settings-panel)
    await settingsTrigger.click();
    await expect(panel).toBeVisible();
    await expect(panel).toBeFocused();
    const nicknameBox = await nicknameInput.boundingBox();
    const panelBox = await panel.boundingBox();
    expect(nicknameBox).not.toBeNull();
    expect(panelBox).not.toBeNull();
    const tapX = nicknameBox!.x + nicknameBox!.width / 2;
    const tapY = nicknameBox!.y + nicknameBox!.height / 2;
    const overlapsPanel =
      tapX >= panelBox!.x &&
      tapX <= panelBox!.x + panelBox!.width &&
      tapY >= panelBox!.y &&
      tapY <= panelBox!.y + panelBox!.height;
    expect(overlapsPanel).toBe(false);

    if (testInfo.project.use.hasTouch) {
      await page.touchscreen.tap(tapX, tapY);
    } else {
      await page.mouse.click(tapX, tapY);
    }

    // Then: .settings-panel closes AND Nickname is NOT focused (zero iOS tap-through)
    await expect(panel).toHaveCount(0);
    await expect(nicknameInput).not.toBeFocused();

    // When: the visitor creates an identity and opens authenticated AppHeader's Impostazioni
    await nicknameInput.fill('alice_pop521');
    await page.getByRole('button', { name: 'Crea identità' }).click();
    await expect(page.locator('footer.local-identity')).toHaveAttribute(
      'data-connection',
      'online',
      { timeout: 20_000 },
    );
    const headerSettingsTrigger = page.getByLabel('Impostazioni', {
      exact: true,
    });
    await headerSettingsTrigger.click();

    // Then: authenticated AppHeader's SettingsPopover dialog receives focus, NOT any child select or button
    const authPanel = page.getByRole('dialog', {
      name: 'Impostazioni Tacitus',
    });
    await expect(authPanel).toBeVisible();
    await expect(authPanel).toBeFocused();
    const authFocusState = await page.evaluate(() => {
      const active = document.activeElement;
      return {
        isPanel: Boolean(active?.classList.contains('settings-panel')),
        isSelect: active?.tagName === 'SELECT',
        isButton: active?.tagName === 'BUTTON',
      };
    });
    expect(authFocusState).toEqual({
      isPanel: true,
      isSelect: false,
      isButton: false,
    });

    await page.keyboard.press('Escape');
    await expect(authPanel).toHaveCount(0);
    await expect(headerSettingsTrigger).toBeFocused();

    // And: re-opening and clicking the Impostazioni trigger again toggles it closed cleanly (trigger cutout active)
    await headerSettingsTrigger.click();
    await expect(authPanel).toBeVisible();
    await headerSettingsTrigger.click();
    await expect(authPanel).toHaveCount(0);
    expect(consoleErrors).toEqual([]);
  });
});
