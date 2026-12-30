import { enterCategory } from './settingsNavigation.js';
import { readFileSync } from 'node:fs';
import {
  expect,
  test,
  type Browser,
  type BrowserContext,
  type Locator,
  type Page,
} from '@playwright/test';

const GITHUB_REPO_URL = 'https://github.com/ethos-adamas/tacitus';
const CHANGELOG_STORAGE_KEY = 'tacitus.v3.changelog.lastReadVersion';
const CURRENT_VERSION = (
  JSON.parse(
    readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
  ) as { version: string }
).version;
const PREVIOUS_VERSION = '3.3.0';
const FORBIDDEN_TECHNICAL_TERMS = [
  'IndexedDB',
  'Redux',
  'ECDH',
  'CRDT',
  'PBKDF2',
  'WebAuthn',
] as const;

type Theme = 'light' | 'dark' | 'retro' | 'evangelion';

type RectSnapshot = {
  top: number;
  height: number;
};

type ConversationGlassSnapshot = {
  headerBackdrop: string;
  headerBackground: string;
  headerBackgroundAlpha: number;
  headerTop: number;
  headerBottom: number;
  messagesGridRowStart: string;
  messagesGridRowEnd: string;
  messagesAreaTop: number;
  messagesAreaBottom: number;
  composerAreaBottom: number;
  composerBeforeBackdrop: string;
};

const createIsolatedContext = async (
  browser: Browser,
): Promise<BrowserContext> => {
  const { viewport, isMobile, hasTouch, deviceScaleFactor, userAgent } =
    test.info().project.use;
  return browser.newContext({
    viewport,
    isMobile,
    hasTouch,
    deviceScaleFactor,
    userAgent,
  });
};

const createAuthenticatedPage = async (
  context: BrowserContext,
  nickname: string,
): Promise<Page> => {
  const page = await context.newPage();
  await page.goto('/');
  await page.getByLabel('Nickname', { exact: true }).fill(nickname);
  await page.getByRole('button', { name: 'Crea identità' }).click();
  await expect(page.locator('footer.local-identity')).toHaveAttribute(
    'data-connection',
    'online',
    { timeout: 15_000 },
  );
  return page;
};

const settleLayout = async (page: Page): Promise<void> => {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise<void>(resolve =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );
  });
};

const ensureConversationListVisible = async (page: Page): Promise<void> => {
  const back = page.getByRole('button', { name: 'Torna alle conversazioni' });
  if (await back.isVisible()) {
    await back.click();
    await settleLayout(page);
  }
};

const openSavedMessages = async (page: Page): Promise<void> => {
  const header = page.locator('.conversation-title');
  if (!(await header.isVisible())) {
    await page.locator('footer.local-identity .local-identity-trigger').click();
    await expect(header).toBeVisible();
    await settleLayout(page);
  }
};

const selectTheme = async (page: Page, theme: Theme): Promise<void> => {
  await ensureConversationListVisible(page);
  await page.getByLabel('Impostazioni', { exact: true }).click();
  await expect(page.locator('.settings-panel')).toBeVisible();
  await enterCategory(page, 'Aspetto e chat');
  await page.getByLabel('Tema').selectOption(theme);
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
  await page.keyboard.press('Escape');
  await expect(page.locator('.settings-panel')).toHaveCount(0);
  await settleLayout(page);
};

const readSettingsPanelBackdrop = async (page: Page): Promise<string> => {
  await ensureConversationListVisible(page);
  await page.getByLabel('Impostazioni', { exact: true }).click();
  await expect(page.locator('.settings-panel')).toBeVisible();
  await settleLayout(page);
  const backdropFilter = await page.evaluate(() => {
    const panel = document.querySelector<HTMLElement>('.settings-panel');
    if (!panel) {
      throw new Error('Missing .settings-panel element');
    }
    const style = getComputedStyle(panel);
    return (
      style.backdropFilter ||
      style.getPropertyValue('-webkit-backdrop-filter') ||
      'none'
    );
  });
  await page.keyboard.press('Escape');
  await expect(page.locator('.settings-panel')).toHaveCount(0);
  await settleLayout(page);
  return backdropFilter;
};

const readConversationGlassSnapshot = async (
  page: Page,
): Promise<ConversationGlassSnapshot> =>
  page.evaluate(() => {
    const parseColorAlpha = (color: string): number => {
      const normalized = color.trim().toLowerCase();
      if (normalized === 'transparent') return 0;
      const rgbaMatch = normalized.match(
        /^rgba\(\s*[\d.]+%?\s*,\s*[\d.]+%?\s*,\s*[\d.]+%?\s*,\s*([\d.]+)(%?)\s*\)$/,
      );
      if (rgbaMatch) {
        const value = Number(rgbaMatch[1]);
        return rgbaMatch[2] === '%' ? value / 100 : value;
      }
      const slashAlphaMatch = normalized.match(/\/\s*([\d.]+)(%?)\s*\)$/);
      if (slashAlphaMatch) {
        const value = Number(slashAlphaMatch[1]);
        return slashAlphaMatch[2] === '%' ? value / 100 : value;
      }
      return 1;
    };

    const header = document.querySelector<HTMLElement>('.conversation-title');
    const messagesArea = document.querySelector<HTMLElement>('.messages-area');
    const composerArea = document.querySelector<HTMLElement>(
      '.conversation-composer',
    );
    const composer = document.querySelector<HTMLElement>('.composer');

    if (!header || !messagesArea || !composerArea || !composer) {
      throw new Error(
        'Missing conversation glass elements (.conversation-title, .messages-area, .conversation-composer, .composer)',
      );
    }

    const headerStyle = getComputedStyle(header);
    const messagesAreaStyle = getComputedStyle(messagesArea);
    const composerBeforeStyle = getComputedStyle(composer, '::before');

    const headerRect = header.getBoundingClientRect();
    const messagesAreaRect = messagesArea.getBoundingClientRect();
    const composerAreaRect = composerArea.getBoundingClientRect();

    return {
      headerBackdrop:
        headerStyle.backdropFilter ||
        headerStyle.getPropertyValue('-webkit-backdrop-filter') ||
        'none',
      headerBackground: headerStyle.backgroundColor,
      headerBackgroundAlpha: parseColorAlpha(headerStyle.backgroundColor),
      headerTop: headerRect.top,
      headerBottom: headerRect.bottom,
      messagesGridRowStart: messagesAreaStyle.gridRowStart,
      messagesGridRowEnd: messagesAreaStyle.gridRowEnd,
      messagesAreaTop: messagesAreaRect.top,
      messagesAreaBottom: messagesAreaRect.bottom,
      composerAreaBottom: composerAreaRect.bottom,
      composerBeforeBackdrop:
        composerBeforeStyle.backdropFilter ||
        composerBeforeStyle.getPropertyValue('-webkit-backdrop-filter') ||
        'none',
    };
  });

const assertSeeThroughScrolling = async (page: Page): Promise<void> => {
  const scrollCheck = await page.evaluate(async () => {
    const messages = document.querySelector<HTMLElement>('.messages');
    const header = document.querySelector<HTMLElement>('.conversation-title');
    const composerArea = document.querySelector<HTMLElement>(
      '.conversation-composer',
    );
    if (!messages || !header || !composerArea) {
      throw new Error('Missing scrollable conversation elements');
    }

    const maxScroll = messages.scrollHeight - messages.clientHeight;
    if (maxScroll <= 0) {
      return {
        scrollable: false,
        maxScroll,
        overlapsHeader: false,
        overlapsComposer: false,
      };
    }

    messages.scrollTop = Math.floor(maxScroll / 2);
    await new Promise<void>(resolve =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );

    const headerRect = header.getBoundingClientRect();
    const composerRect = composerArea.getBoundingClientRect();
    const bubbles = Array.from(
      messages.querySelectorAll<HTMLElement>('.message'),
    );

    const overlapsHeader = bubbles.some(bubble => {
      const rect = bubble.getBoundingClientRect();
      return rect.top < headerRect.bottom && rect.bottom > headerRect.top;
    });
    const overlapsComposer = bubbles.some(bubble => {
      const rect = bubble.getBoundingClientRect();
      return rect.top < composerRect.bottom && rect.bottom > composerRect.top;
    });

    return {
      scrollable: true,
      maxScroll,
      overlapsHeader,
      overlapsComposer,
    };
  });

  expect(scrollCheck.scrollable, '.messages should be scrollable').toBe(true);
  expect(
    scrollCheck.overlapsHeader,
    'scrolled messages should visibly pass behind .conversation-title',
  ).toBe(true);
  expect(
    scrollCheck.overlapsComposer,
    'scrolled messages should visibly pass behind .conversation-composer',
  ).toBe(true);
};

const readLayoutMetrics = async (
  page: Page,
  selectors: readonly string[],
): Promise<Record<string, RectSnapshot>> =>
  page.evaluate(targets => {
    const result: Record<string, RectSnapshot> = {};
    for (const selector of targets) {
      const el = document.querySelector<HTMLElement>(selector);
      if (!el) throw new Error(`Missing element for selector ${selector}`);
      const rect = el.getBoundingClientRect();
      result[selector] = { top: rect.top, height: rect.height };
    }
    return result;
  }, selectors);

const assertNoLayoutShift = (
  baseline: Record<string, RectSnapshot>,
  current: Record<string, RectSnapshot>,
  selectors: readonly string[],
  label: string,
): void => {
  for (const selector of selectors) {
    expect(
      Math.abs(current[selector].top - baseline[selector].top),
      `${label} ${selector} top shift`,
    ).toBeLessThanOrEqual(1);
    expect(
      Math.abs(current[selector].height - baseline[selector].height),
      `${label} ${selector} height shift`,
    ).toBeLessThanOrEqual(1);
  }
};

const assertGitHubLink = async (link: Locator): Promise<void> => {
  await expect(link).toBeVisible();
  await expect(link).toHaveAttribute('href', GITHUB_REPO_URL);
  await expect(link).toHaveAttribute('target', '_blank');
  const rel = (await link.getAttribute('rel')) ?? '';
  expect(rel).toMatch(/\bnoopener\b/);
  expect(rel).toMatch(/\bnoreferrer\b/);
};

test.describe('Tacitus 3.4.0 — Liquid Glass, Changelog & GitHub Link', () => {
  test('vetro satinato su light/dark con scorrimento dietro header e composer, retro/evangelion opachi, zero layout shift e header pulito a 240px', async ({
    browser,
  }, testInfo) => {
    test.setTimeout(90_000);

    // Given: un utente autenticato apre Messaggi salvati e invia messaggi sufficienti per scorrere la cronologia
    const context = await createIsolatedContext(browser);
    const page = await createAuthenticatedPage(context, 'alice_glass');
    const isMobile = Boolean(testInfo.project.use.isMobile);

    if (!isMobile) {
      await page.setViewportSize({ width: 1280, height: 800 });
    }

    await openSavedMessages(page);

    const messageInput = page.getByLabel('Messaggio', { exact: true });
    const sendButton = page.getByRole('button', { name: 'Invia', exact: true });
    const messageCount = 16;

    for (let i = 1; i <= messageCount; i += 1) {
      await messageInput.fill(
        `Messaggio vetro ${i}: contenuto di prova per verificare lo scorrimento fluido sotto le superfici satinate.`,
      );
      await sendButton.click();
    }

    await expect(
      page.getByText(
        `Messaggio vetro ${messageCount}: contenuto di prova per verificare lo scorrimento fluido sotto le superfici satinate.`,
        { exact: true },
      ),
    ).toBeVisible();

    // When / Then: su tema light il vetro satinato è attivo e i messaggi scorrono dietro header e composer
    await selectTheme(page, 'light');
    const lightSettingsBackdrop = await readSettingsPanelBackdrop(page);
    expect(lightSettingsBackdrop).toContain('blur(');

    const lightSidebarMetrics = isMobile
      ? await readLayoutMetrics(page, ['.app-shell', '.local-identity'])
      : undefined;

    await openSavedMessages(page);
    const lightGlass = await readConversationGlassSnapshot(page);
    expect(lightGlass.headerBackdrop).toContain('blur(');
    expect(lightGlass.headerBackgroundAlpha).toBeGreaterThan(0);
    expect(lightGlass.headerBackgroundAlpha).toBeLessThan(1);
    expect(lightGlass.messagesGridRowStart).toBe('1');
    expect(lightGlass.messagesGridRowEnd).toBe('4');
    expect(
      Math.abs(lightGlass.messagesAreaTop - lightGlass.headerTop),
    ).toBeLessThanOrEqual(1);
    expect(
      Math.abs(lightGlass.messagesAreaBottom - lightGlass.composerAreaBottom),
    ).toBeLessThanOrEqual(1);
    expect(lightGlass.composerBeforeBackdrop).toContain('blur(');
    await assertSeeThroughScrolling(page);

    const desktopSelectors = [
      '.app-shell',
      '.local-identity',
      '.conversation-title',
    ] as const;
    const mobileChatSelectors = ['.app-shell', '.conversation-title'] as const;
    const lightChatMetrics = await readLayoutMetrics(
      page,
      isMobile ? mobileChatSelectors : desktopSelectors,
    );

    // When / Then: su tema dark il vetro satinato resta attivo con scorrimento reale dietro header e composer e zero layout shift
    await selectTheme(page, 'dark');
    const darkSettingsBackdrop = await readSettingsPanelBackdrop(page);
    expect(darkSettingsBackdrop).toContain('blur(');

    if (isMobile && lightSidebarMetrics) {
      const darkSidebarMetrics = await readLayoutMetrics(page, [
        '.app-shell',
        '.local-identity',
      ]);
      assertNoLayoutShift(
        lightSidebarMetrics,
        darkSidebarMetrics,
        ['.app-shell', '.local-identity'],
        'mobile dark sidebar',
      );
    }

    await openSavedMessages(page);
    const darkGlass = await readConversationGlassSnapshot(page);
    expect(darkGlass.headerBackdrop).toContain('blur(');
    expect(darkGlass.headerBackgroundAlpha).toBeGreaterThan(0);
    expect(darkGlass.headerBackgroundAlpha).toBeLessThan(1);
    expect(darkGlass.messagesGridRowStart).toBe('1');
    expect(darkGlass.messagesGridRowEnd).toBe('4');
    expect(darkGlass.composerBeforeBackdrop).toContain('blur(');
    await assertSeeThroughScrolling(page);

    const darkChatMetrics = await readLayoutMetrics(
      page,
      isMobile ? mobileChatSelectors : desktopSelectors,
    );
    assertNoLayoutShift(
      lightChatMetrics,
      darkChatMetrics,
      isMobile ? mobileChatSelectors : desktopSelectors,
      'dark',
    );

    // When / Then: su retro ed evangelion nessun backdrop-filter, .messages-area resta opaco nella propria riga e zero layout shift
    for (const opaqueTheme of ['retro', 'evangelion'] as const) {
      await selectTheme(page, opaqueTheme);
      const opaqueSettingsBackdrop = await readSettingsPanelBackdrop(page);
      expect(opaqueSettingsBackdrop, `${opaqueTheme} .settings-panel`).toBe(
        'none',
      );

      if (isMobile && lightSidebarMetrics) {
        const opaqueSidebarMetrics = await readLayoutMetrics(page, [
          '.app-shell',
          '.local-identity',
        ]);
        assertNoLayoutShift(
          lightSidebarMetrics,
          opaqueSidebarMetrics,
          ['.app-shell', '.local-identity'],
          `mobile ${opaqueTheme} sidebar`,
        );
      }

      await openSavedMessages(page);
      const opaqueGlass = await readConversationGlassSnapshot(page);
      expect(opaqueGlass.headerBackdrop, `${opaqueTheme} header`).toBe('none');
      expect(
        opaqueGlass.composerBeforeBackdrop,
        `${opaqueTheme} .composer::before`,
      ).toBe('none');
      expect(
        opaqueGlass.messagesGridRowStart === '1' &&
          opaqueGlass.messagesGridRowEnd === '4',
        `${opaqueTheme} .messages-area must not span 1 / 4`,
      ).toBe(false);
      expect(
        opaqueGlass.messagesAreaTop,
        `${opaqueTheme} .messages-area starts below .conversation-title`,
      ).toBeGreaterThanOrEqual(opaqueGlass.headerBottom - 1);

      const opaqueChatMetrics = await readLayoutMetrics(
        page,
        isMobile ? mobileChatSelectors : desktopSelectors,
      );
      assertNoLayoutShift(
        lightChatMetrics,
        opaqueChatMetrics,
        isMobile ? mobileChatSelectors : desktopSelectors,
        opaqueTheme,
      );
    }

    // When / Then: il ritorno finale a light mantiene esattamente le stesse coordinate (<= 1px)
    await selectTheme(page, 'light');
    if (isMobile && lightSidebarMetrics) {
      const finalSidebarMetrics = await readLayoutMetrics(page, [
        '.app-shell',
        '.local-identity',
      ]);
      assertNoLayoutShift(
        lightSidebarMetrics,
        finalSidebarMetrics,
        ['.app-shell', '.local-identity'],
        'mobile return-to-light sidebar',
      );
    }
    await openSavedMessages(page);
    const finalChatMetrics = await readLayoutMetrics(
      page,
      isMobile ? mobileChatSelectors : desktopSelectors,
    );
    assertNoLayoutShift(
      lightChatMetrics,
      finalChatMetrics,
      isMobile ? mobileChatSelectors : desktopSelectors,
      'return-to-light',
    );

    // And (desktop): con barra laterale stretta a 240px, .app-header non ha overflow né sovrapposizioni in nessuno dei 4 temi
    if (!isMobile) {
      const sidebar = page.getByRole('complementary', {
        name: 'Conversazioni',
      });
      const resizer = page.getByRole('separator', {
        name: 'Ridimensiona elenco conversazioni',
      });
      await resizer.focus();
      for (let i = 0; i < 7; i += 1) {
        await page.keyboard.press('ArrowLeft');
      }
      await expect
        .poll(async () => Math.round((await sidebar.boundingBox())?.width ?? 0))
        .toBe(240);

      for (const theme of ['light', 'dark', 'retro', 'evangelion'] as const) {
        await selectTheme(page, theme);
        const headerLayout = await page.evaluate(() => {
          const header =
            document.querySelector<HTMLElement>('header.app-header');
          const brand = header?.querySelector<HTMLElement>('.brand');
          const actions = header?.querySelector<HTMLElement>(
            '.app-header-actions',
          );
          if (!header || !brand || !actions) {
            throw new Error(
              'Missing header.app-header, .brand, or .app-header-actions',
            );
          }
          const headerRect = header.getBoundingClientRect();
          const brandRect = brand.getBoundingClientRect();
          const actionsRect = actions.getBoundingClientRect();
          return {
            brandRight: brandRect.right,
            actionsLeft: actionsRect.left,
            actionsRight: actionsRect.right,
            headerRight: headerRect.right,
            scrollWidth: header.scrollWidth,
            clientWidth: header.clientWidth,
          };
        });

        expect(
          headerLayout.brandRight,
          `240px ${theme}: .brand must not overlap .app-header-actions`,
        ).toBeLessThanOrEqual(headerLayout.actionsLeft + 1);
        expect(
          headerLayout.actionsRight,
          `240px ${theme}: .app-header-actions must stay inside header.app-header`,
        ).toBeLessThanOrEqual(headerLayout.headerRight + 1);
        expect(
          headerLayout.scrollWidth,
          `240px ${theme}: header.app-header must not overflow horizontally`,
        ).toBeLessThanOrEqual(headerLayout.clientWidth + 1);
      }
    }

    await context.close();
  });

  test('link GitHub cliccabile, cronologia versioni leggibile, stato non letto/letto persistente e notifica su aggiornamento versione', async ({
    browser,
  }) => {
    test.setTimeout(90_000);

    // Given: un nuovo profilo apre la schermata iniziale senza changelog ancora letto
    const context = await createIsolatedContext(browser);
    const page = await context.newPage();
    await page.goto('/');
    await expect(
      page.getByRole('button', { name: 'Crea identità' }),
    ).toBeVisible();

    // Then: sulla landing page sono visibili il link GitHub sicuro e l'indicatore di novità non lette
    await assertGitHubLink(
      page.locator(`a[href="${GITHUB_REPO_URL}"]`).first(),
    );
    const landingChangelogBtn = page.locator(
      'button.changelog-trigger[data-unread="true"]',
    );
    await expect(landingChangelogBtn).toBeVisible();
    await expect(
      landingChangelogBtn.locator('.changelog-unread-dot'),
    ).toBeVisible();

    // When: l'utente crea la propria identità e accede all'applicazione
    await page.getByLabel('Nickname', { exact: true }).fill('alice_notes');
    await page.getByRole('button', { name: 'Crea identità' }).click();
    await expect(page.locator('footer.local-identity')).toHaveAttribute(
      'data-connection',
      'online',
      { timeout: 15_000 },
    );

    // Then: nell'intestazione autenticata appaiono il link GitHub e il pulsante novità non lette
    await assertGitHubLink(
      page.locator(`header.app-header a[href="${GITHUB_REPO_URL}"]`),
    );
    const headerChangelogBtn = page.locator(
      'header.app-header button.changelog-trigger',
    );
    await expect(headerChangelogBtn).toBeVisible();
    await expect(headerChangelogBtn).toHaveAttribute('data-unread', 'true');
    await expect(
      headerChangelogBtn.locator('.changelog-unread-dot'),
    ).toBeVisible();

    // And: nelle Impostazioni la versione segnala "Novità" e GitHub resta in intestazione
    await page.getByLabel('Impostazioni', { exact: true }).click();
    const settingsChangelogBtn = page.locator('.settings-changelog-button');
    await expect(settingsChangelogBtn).toBeVisible();
    await expect(settingsChangelogBtn).toHaveAttribute('data-unread', 'true');
    await expect(settingsChangelogBtn).toContainText(
      `Tacitus v${CURRENT_VERSION}`,
    );
    await expect(settingsChangelogBtn).toContainText('Novità');
    await expect(
      page.locator('.settings-panel a[href*="github.com"]'),
    ).toHaveCount(0);
    await expect(page.locator(`a[href="${GITHUB_REPO_URL}"]`)).toHaveCount(1);
    await page.keyboard.press('Escape');
    await expect(page.locator('.settings-panel')).toHaveCount(0);

    // When: l'utente apre il dialogo Novità e versioni dal pulsante nell'intestazione
    await headerChangelogBtn.click();
    const dialog = page.getByRole('dialog', { name: 'Novità e versioni' });
    await expect(dialog).toBeVisible();

    // Then: il dialogo mostra l'ultima versione espansa con badge "Nuova", nessuna descrizione ridondante e nessun link GitHub nel footer
    await expect(dialog).toContainText(`v${CURRENT_VERSION}`);
    await expect(dialog.locator('.changelog-release-new').first()).toHaveText(
      'Nuova',
    );
    await expect(
      dialog.getByText('Cosa è cambiato in Tacitus versione dopo versione.'),
    ).toHaveCount(0);
    await expect(dialog.locator(`a[href="${GITHUB_REPO_URL}"]`)).toHaveCount(0);
    await expect(dialog.locator('.changelog-dialog-status')).toContainText(
      /novità lette ora|già letta/i,
    );

    // And: l'ultima versione parte espansa mentre v3.4.0 parte chiusa nell'accordion e si espande al clic
    const currentToggle = dialog.locator('.changelog-release-toggle', {
      hasText: `v${CURRENT_VERSION}`,
    });
    await expect(currentToggle).toHaveAttribute('aria-expanded', 'true');
    const v340Toggle = dialog.locator('.changelog-release-toggle', {
      hasText: 'v3.4.0',
    });
    await expect(v340Toggle).toBeVisible();
    if (CURRENT_VERSION !== '3.4.0') {
      await expect(v340Toggle).toHaveAttribute('aria-expanded', 'false');
      await v340Toggle.click();
      await expect(v340Toggle).toHaveAttribute('aria-expanded', 'true');
    }
    await expect(dialog).toContainText(
      'Vetro satinato sui temi Chiaro e Scuro',
    );
    await expect(dialog).toContainText('Link diretto al progetto su GitHub');

    // And: nessun termine tecnico o architetturale trapela nel testo mostrato all'utente
    const dialogText = await dialog.innerText();
    for (const term of FORBIDDEN_TECHNICAL_TERMS) {
      expect(dialogText, `Dialog must not contain "${term}"`).not.toContain(
        term,
      );
    }

    // When: l'utente chiude il dialogo
    await dialog
      .getByRole('button', { name: 'Chiudi', exact: true })
      .last()
      .click();
    await expect(dialog).toHaveCount(0);

    // Then: il pallino non letto sparisce e localStorage registra la versione 3.4.0 letta
    await expect(headerChangelogBtn).toHaveAttribute('data-unread', 'false');
    await expect(
      headerChangelogBtn.locator('.changelog-unread-dot'),
    ).toHaveCount(0);
    const savedReadVersion = await page.evaluate(
      key => localStorage.getItem(key),
      CHANGELOG_STORAGE_KEY,
    );
    expect(savedReadVersion).toBe(CURRENT_VERSION);

    // And: aprendo Impostazioni il pulsante versione mostra ora "Letto"
    await page.getByLabel('Impostazioni', { exact: true }).click();
    await expect(settingsChangelogBtn).toHaveAttribute('data-unread', 'false');
    await expect(settingsChangelogBtn).toContainText(
      `Tacitus v${CURRENT_VERSION}`,
    );
    await expect(settingsChangelogBtn).toContainText('Letto');
    await page.keyboard.press('Escape');
    await expect(page.locator('.settings-panel')).toHaveCount(0);

    // When: la pagina viene ricaricata
    await page.reload();
    await expect(page.locator('footer.local-identity')).toHaveAttribute(
      'data-connection',
      'online',
      { timeout: 15_000 },
    );

    // Then: la cronologia resta segnata come già letta
    await expect(headerChangelogBtn).toHaveAttribute('data-unread', 'false');
    await expect(
      headerChangelogBtn.locator('.changelog-unread-dot'),
    ).toHaveCount(0);

    // When: si simula un aggiornamento client da 3.3.0 a 3.4.0 tramite localStorage e reload
    await page.evaluate(
      ([key, value]) => {
        localStorage.setItem(key, value);
      },
      [CHANGELOG_STORAGE_KEY, PREVIOUS_VERSION] as const,
    );
    await page.reload();
    await expect(page.locator('footer.local-identity')).toHaveAttribute(
      'data-connection',
      'online',
      { timeout: 15_000 },
    );

    // Then: l'indicatore di novità riappare immediatamente per segnalare la nuova versione 3.4.0
    await expect(headerChangelogBtn).toHaveAttribute('data-unread', 'true');
    await expect(
      headerChangelogBtn.locator('.changelog-unread-dot'),
    ).toBeVisible();

    await context.close();
  });
});
