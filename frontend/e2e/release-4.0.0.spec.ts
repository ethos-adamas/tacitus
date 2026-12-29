import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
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

const THEMES: readonly Theme[] = ['light', 'dark', 'retro', 'evangelion'];
const DESKTOP_VIEWPORT = { width: 1280, height: 800 } as const;
const MOBILE_VIEWPORT = { width: 390, height: 844 } as const;
const SCRATCH_DIR = process.env.TACITUS_E2E_SCREENSHOT_DIR;

const saveScreenshot = async (page: Page, filename: string): Promise<void> => {
  if (!SCRATCH_DIR) return;
  mkdirSync(SCRATCH_DIR, { recursive: true });
  await page.screenshot({ path: join(SCRATCH_DIR, filename) });
};

const isMobileProject = (): boolean =>
  test.info().project.name === 'chromium-mobile';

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

const readRecordedAlerts = async (page: Page): Promise<string[]> =>
  page.evaluate(() => {
    const win = window as unknown as { __tacitusAlerts?: string[] };
    return [...(win.__tacitusAlerts ?? [])];
  });

const createViewportContext = async (
  browser: Browser,
  mode: 'desktop' | 'mobile',
): Promise<BrowserContext> => {
  const isMobile = mode === 'mobile';
  const context = await browser.newContext({
    viewport: isMobile ? MOBILE_VIEWPORT : DESKTOP_VIEWPORT,
    isMobile,
    hasTouch: isMobile,
    deviceScaleFactor: isMobile ? 2 : 1,
    permissions: ['microphone', 'camera', 'clipboard-read', 'clipboard-write'],
  });
  await installAlertRecorder(context);
  return context;
};

const createProjectContext = async (
  browser: Browser,
): Promise<BrowserContext> =>
  createViewportContext(browser, isMobileProject() ? 'mobile' : 'desktop');

const settleLayout = async (page: Page): Promise<void> => {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise<void>(resolve =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );
  });
};

const ensureConversationListVisible = async (page: Page): Promise<void> => {
  const backButton = page.getByRole('button', {
    name: 'Torna alle conversazioni',
  });
  if (await backButton.isVisible()) {
    await backButton.click();
    await settleLayout(page);
  }
};

const readTacitusId = async (page: Page): Promise<string> => {
  await ensureConversationListVisible(page);
  await page.getByLabel('Impostazioni', { exact: true }).click();
  const tacitusId = (
    await page.locator('.settings-panel .identity code').innerText()
  ).trim();
  await page.keyboard.press('Escape');
  await expect(page.locator('.settings-panel')).toHaveCount(0);
  return tacitusId;
};

const createPersonaInContext = async (
  context: BrowserContext,
  nickname: string,
): Promise<Persona> => {
  const page = await context.newPage();
  const consoleErrors: string[] = [];
  page.on('console', msg => {
    if (msg.type() === 'error') {
      consoleErrors.push(msg.text());
    }
  });
  page.on('pageerror', error => {
    consoleErrors.push(`pageerror: ${error.message}`);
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
  return { context, page, tacitusId, nickname, consoleErrors };
};

const createPersona = async (
  browser: Browser,
  nickname: string,
  mode?: 'desktop' | 'mobile',
): Promise<Persona> => {
  const context = mode
    ? await createViewportContext(browser, mode)
    : await createProjectContext(browser);
  return createPersonaInContext(context, nickname);
};

const closePersonas = async (...personas: Persona[]): Promise<void> => {
  for (const persona of personas) {
    await persona.context.close();
  }
};

const addContact = async (page: Page, tacitusId: string): Promise<void> => {
  await ensureConversationListVisible(page);
  await page.locator('.panel-title .add').click();
  await page
    .getByRole('textbox', { name: 'Tacitus ID', exact: true })
    .fill(tacitusId);
  await page.getByRole('button', { name: 'Aggiungi', exact: true }).click();
};

const matchContacts = async (
  first: Persona,
  second: Persona,
): Promise<void> => {
  await addContact(first.page, second.tacitusId);
  await addContact(second.page, first.tacitusId);
  await expect(
    first.page
      .locator('#conversation-list')
      .getByRole('button', { name: new RegExp(`${second.nickname}, Online`) }),
  ).toBeVisible({ timeout: 15_000 });
  await expect(
    second.page
      .locator('#conversation-list')
      .getByRole('button', { name: new RegExp(`${first.nickname}, Online`) }),
  ).toBeVisible({ timeout: 15_000 });
};

const openChatRow = async (page: Page, name: string): Promise<void> => {
  await ensureConversationListVisible(page);
  const row = page
    .locator('#conversation-list [data-chat-row]')
    .filter({
      has: page.locator('.contact-name-title, .group-row-title', {
        hasText: name,
      }),
    })
    .first();
  await expect(row).toBeVisible({ timeout: 15_000 });
  await row.click();
  await expect(page.locator('.conversation-title')).toContainText(name, {
    timeout: 15_000,
  });
};

const createGroupWithMembers = async (
  creator: Persona,
  groupName: string,
  members: readonly Persona[],
): Promise<void> => {
  await ensureConversationListVisible(creator.page);
  await creator.page
    .getByRole('button', { name: 'Crea gruppo', exact: true })
    .click();
  const dialog = creator.page.getByRole('dialog', { name: 'Crea gruppo' });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel('Nome del gruppo').fill(groupName);
  for (const member of members) {
    await dialog
      .getByRole('checkbox', { name: member.nickname, exact: true })
      .check();
  }
  await dialog.getByRole('button', { name: 'Crea gruppo' }).click();

  await Promise.all(
    members.map(async member => {
      await ensureConversationListVisible(member.page);
      const invite = member.page.locator('.group-invite', {
        hasText: groupName,
      });
      await expect(invite).toBeVisible({ timeout: 15_000 });
      await invite
        .getByRole('button', { name: 'Accetta', exact: true })
        .click();
    }),
  );

  await expect(
    creator.page
      .locator('.conversation-title')
      .getByText(`${members.length + 1} online`),
  ).toBeVisible({ timeout: 20_000 });
};

const selectTheme = async (page: Page, theme: Theme): Promise<void> => {
  await ensureConversationListVisible(page);
  await page.getByLabel('Impostazioni', { exact: true }).click();
  await page.getByLabel('Tema').selectOption(theme);
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
  await page.keyboard.press('Escape');
  await expect(page.locator('.settings-panel')).toHaveCount(0);
  await settleLayout(page);
};

const sendText = async (page: Page, text: string): Promise<void> => {
  const input = page.getByLabel('Messaggio', { exact: true });
  await expect(input).toBeEnabled({ timeout: 15_000 });
  await input.fill(text);
  await page.getByRole('button', { name: 'Invia', exact: true }).click();
  await expect(input).toHaveValue('');
};

const createPngBase64 = async (
  page: Page,
  color: string,
  width = 400,
  height = 300,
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

const triggerLongPress = async (page: Page, target: Locator): Promise<void> => {
  await target.scrollIntoViewIfNeeded();
  const box = await target.boundingBox();
  expect(box).toBeTruthy();
  const x = box!.x + box!.width / 2;
  const y = box!.y + box!.height / 2;
  const session = await page.context().newCDPSession(page);
  try {
    await session.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [{ id: 1, x, y }],
    });
    await expect(page.locator('.message-context-backdrop.mobile')).toBeVisible({
      timeout: 3_000,
    });
    await session.send('Input.dispatchTouchEvent', {
      type: 'touchEnd',
      touchPoints: [],
    });
  } finally {
    await session.detach();
  }
};

const openMessageContextMenu = async (
  page: Page,
  messageBubble: Locator,
  touchTarget?: Locator,
): Promise<void> => {
  await messageBubble.scrollIntoViewIfNeeded();
  if (isMobileProject()) {
    await triggerLongPress(page, touchTarget ?? messageBubble.locator('p'));
    return;
  }
  await messageBubble.click({ button: 'right' });
  await expect(page.locator('.message-context-popover')).toBeVisible();
};

const pinMessageViaMenu = async (
  page: Page,
  messageText: string,
): Promise<void> => {
  const bubble = page
    .locator('article.message', {
      has: page.locator('p', { hasText: messageText }),
    })
    .first();
  await expect(bubble).toBeVisible({ timeout: 15_000 });
  await openMessageContextMenu(page, bubble);
  await page
    .locator('.message-context-actions button', { hasText: 'Fissa messaggio' })
    .click();
  await expect(
    page.locator('.message-context-popover, .message-context-sheet'),
  ).toHaveCount(0);
};

const assertZeroHorizontalOverflow = async (
  page: Page,
  label: string,
): Promise<void> => {
  await settleLayout(page);
  const overflow = await page.evaluate(() => {
    const doc = document.documentElement;
    const issues: string[] = [];
    if (doc.scrollWidth > doc.clientWidth + 1) {
      issues.push(
        `document scrollWidth=${doc.scrollWidth} > clientWidth=${doc.clientWidth}`,
      );
    }
    const selectors = [
      '.conversation-title',
      '.pinned-message-banner',
      '.group-call-active-bar',
      '.composer',
      '.voice-recorder-bar',
      '.call-stage',
      '.call-controls',
      '.voice-player',
    ];
    const vw = window.innerWidth;
    for (const selector of selectors) {
      const elements = Array.from(
        document.querySelectorAll<HTMLElement>(selector),
      );
      for (const el of elements) {
        const style = getComputedStyle(el);
        if (style.display === 'none' || style.visibility === 'hidden') continue;
        const rect = el.getBoundingClientRect();
        if (rect.width === 0 || rect.height === 0) continue;
        if (rect.right > vw + 1) {
          issues.push(
            `${selector} right=${rect.right.toFixed(1)} > viewport=${vw}`,
          );
        }
        if (rect.left < -1) {
          issues.push(`${selector} left=${rect.left.toFixed(1)} < 0`);
        }
        if (
          style.overflowX !== 'auto' &&
          style.overflowX !== 'scroll' &&
          el.scrollWidth > el.clientWidth + 2
        ) {
          issues.push(
            `${selector} internal overflow scrollWidth=${el.scrollWidth} > clientWidth=${el.clientWidth}`,
          );
        }
      }
    }

    const header = document.querySelector<HTMLElement>('.conversation-title');
    if (header) {
      const headerRect = header.getBoundingClientRect();
      const buttons = Array.from(
        header.querySelectorAll<HTMLElement>('button'),
      ).filter(btn => {
        const s = getComputedStyle(btn);
        const r = btn.getBoundingClientRect();
        return s.display !== 'none' && s.visibility !== 'hidden' && r.width > 0;
      });
      buttons.sort(
        (a, b) =>
          a.getBoundingClientRect().left - b.getBoundingClientRect().left,
      );
      for (let i = 0; i < buttons.length; i += 1) {
        const rect = buttons[i].getBoundingClientRect();
        if (rect.right > headerRect.right + 1.5) {
          issues.push(
            `header button "${buttons[i].getAttribute('aria-label') ?? buttons[i].textContent?.trim()}" clipped right (${rect.right.toFixed(1)} > ${headerRect.right.toFixed(1)})`,
          );
        }
        if (i > 0) {
          const prev = buttons[i - 1].getBoundingClientRect();
          if (prev.right > rect.left + 1.5) {
            issues.push(
              `header buttons overlap: "${buttons[i - 1].getAttribute('aria-label') ?? buttons[i - 1].textContent?.trim()}" right=${prev.right.toFixed(1)} > "${buttons[i].getAttribute('aria-label') ?? buttons[i].textContent?.trim()}" left=${rect.left.toFixed(1)}`,
            );
          }
        }
      }
    }

    const callControls = document.querySelector<HTMLElement>('.call-controls');
    if (callControls) {
      const containerRect = callControls.getBoundingClientRect();
      const ctrlButtons = Array.from(
        callControls.querySelectorAll<HTMLElement>('button'),
      ).filter(btn => btn.getBoundingClientRect().width > 0);
      ctrlButtons.sort(
        (a, b) =>
          a.getBoundingClientRect().left - b.getBoundingClientRect().left,
      );
      for (let i = 0; i < ctrlButtons.length; i += 1) {
        const r = ctrlButtons[i].getBoundingClientRect();
        if (r.right > containerRect.right + 1.5) {
          issues.push(
            `call control "${ctrlButtons[i].getAttribute('aria-label')}" clipped right`,
          );
        }
        if (
          i > 0 &&
          ctrlButtons[i - 1].getBoundingClientRect().right > r.left + 1.5
        ) {
          issues.push(`call controls overlap at index ${i}`);
        }
      }
    }

    return issues;
  });

  expect(overflow, `Layout overflow/clipping check (${label})`).toEqual([]);
};

test.describe('Tacitus 4.0.0 — E2E Release Verification (Desktop & Mobile)', () => {
  test('Scenario 1 — Multi-Device PC + Mobile Connect: zero "Richiesta non valida." error toasts', async ({
    browser,
  }, testInfo) => {
    test.skip(
      testInfo.project.name !== 'chromium-desktop',
      'Scenario 1 pairs explicit 1280x800 PC + 390x844 Mobile contexts in a single run.',
    );
    test.setTimeout(120_000);

    // Given: PC Device A (1280x800) has contacts (Bob, Carol), a 1:1 chat, and a shared Group
    const pcAlice = await createPersona(browser, 'alice_md4', 'desktop');
    const bob = await createPersona(browser, 'bob_md4', 'desktop');
    const carol = await createPersona(browser, 'carol_md4', 'desktop');

    await matchContacts(pcAlice, bob);
    await matchContacts(pcAlice, carol);

    await openChatRow(pcAlice.page, bob.nickname);
    await sendText(pcAlice.page, 'Messaggio 1:1 prima del pairing PC+Mobile');
    await openChatRow(bob.page, pcAlice.nickname);
    await expect(
      bob.page.getByText('Messaggio 1:1 prima del pairing PC+Mobile', {
        exact: true,
      }),
    ).toBeVisible({ timeout: 15_000 });

    await createGroupWithMembers(pcAlice, 'Gruppo Multi 4.0', [bob, carol]);
    await sendText(pcAlice.page, 'Messaggio gruppo prima del pairing');
    await openChatRow(bob.page, 'Gruppo Multi 4.0');
    await expect(
      bob.page.getByText('Messaggio gruppo prima del pairing', { exact: true }),
    ).toBeVisible({ timeout: 15_000 });

    // When: Mobile Device B (390x844) pairs onto the same Tacitus ID
    const mobileContext = await createViewportContext(browser, 'mobile');
    const mobilePage = await mobileContext.newPage();
    await mobilePage.goto('/');
    await mobilePage.getByRole('tab', { name: 'Aggiungi dispositivo' }).click();
    await mobilePage
      .getByLabel(/Tacitus ID \(o link\)/i)
      .fill(pcAlice.tacitusId);
    await mobilePage
      .getByLabel(/Nome di questo dispositivo/i)
      .fill('Telefono 4.0');
    await mobilePage
      .getByRole('button', { name: 'Genera codice', exact: true })
      .click();
    const pairingCode = (
      await mobilePage.getByTestId('login-pairing-code').innerText()
    ).trim();
    expect(pairingCode).toMatch(/^tacitus-pair:\/\/v3\//);

    await ensureConversationListVisible(pcAlice.page);
    await pcAlice.page.getByLabel('Impostazioni', { exact: true }).click();
    await pcAlice.page
      .getByRole('button', { name: 'Dispositivi', exact: true })
      .click();
    await pcAlice.page
      .getByLabel('Codice dispositivo', { exact: true })
      .fill(pairingCode);
    await pcAlice.page
      .getByRole('button', { name: 'Aggiungi dispositivo', exact: true })
      .click();
    await expect(
      pcAlice.page.getByText('Telefono 4.0', { exact: true }),
    ).toBeVisible({ timeout: 15_000 });
    await pcAlice.page.keyboard.press('Escape');

    const connectNowBtn = mobilePage.getByRole('button', {
      name: 'Connetti ora',
      exact: true,
    });
    if (await connectNowBtn.isVisible().catch(() => false)) {
      await connectNowBtn.click().catch(() => undefined);
    }

    await expect(mobilePage.locator('footer.local-identity')).toHaveAttribute(
      'data-connection',
      'online',
      { timeout: 20_000 },
    );

    // Then: Mobile receives contacts, group, and history cleanly
    await openChatRow(mobilePage, bob.nickname);
    await expect(
      mobilePage.getByText('Messaggio 1:1 prima del pairing PC+Mobile', {
        exact: true,
      }),
    ).toBeVisible({ timeout: 20_000 });

    await openChatRow(mobilePage, 'Gruppo Multi 4.0');
    await expect(
      mobilePage.getByText('Messaggio gruppo prima del pairing', {
        exact: true,
      }),
    ).toBeVisible({ timeout: 20_000 });

    // Reconnect both PC and Mobile concurrently to catch any handshake/sync invalid_request
    await Promise.all([pcAlice.page.reload(), mobilePage.reload()]);
    await Promise.all([
      expect(pcAlice.page.locator('footer.local-identity')).toHaveAttribute(
        'data-connection',
        'online',
        { timeout: 20_000 },
      ),
      expect(mobilePage.locator('footer.local-identity')).toHaveAttribute(
        'data-connection',
        'online',
        { timeout: 20_000 },
      ),
    ]);

    // Exchange live message after simultaneous PC+Mobile connect
    await openChatRow(mobilePage, bob.nickname);
    await sendText(mobilePage, 'Saluto live dal Mobile 4.0');
    await openChatRow(bob.page, pcAlice.nickname);
    await expect(
      bob.page.getByText('Saluto live dal Mobile 4.0', { exact: true }),
    ).toBeVisible({ timeout: 15_000 });

    await openChatRow(pcAlice.page, bob.nickname);
    await expect(
      pcAlice.page.getByText('Saluto live dal Mobile 4.0', { exact: true }),
    ).toBeVisible({ timeout: 15_000 });

    // Allow any trailing async frame errors to surface if present
    await pcAlice.page.waitForTimeout(800);

    const pcAlerts = await readRecordedAlerts(pcAlice.page);
    const mobileAlerts = await readRecordedAlerts(mobilePage);
    expect(
      pcAlerts.filter(a => a.includes('Richiesta non valida')),
      `PC alerts observed: ${JSON.stringify(pcAlerts)}`,
    ).toEqual([]);
    expect(
      mobileAlerts.filter(a => a.includes('Richiesta non valida')),
      `Mobile alerts observed: ${JSON.stringify(mobileAlerts)}`,
    ).toEqual([]);
    await expect(pcAlice.page.locator('.toast[role="alert"]')).toHaveCount(0);
    await expect(mobilePage.locator('.toast[role="alert"]')).toHaveCount(0);

    await mobileContext.close();
    await closePersonas(pcAlice, bob, carol);
  });

  test('Scenario 2 — Double-click to reply & Telegram-style pinned messages chain (1:1 and Group)', async ({
    browser,
  }) => {
    test.setTimeout(120_000);
    const mobile = isMobileProject();

    // Given: Alice and Bob match for 1:1 and create a shared Group
    const alice = await createPersona(browser, 'alice_pin4');
    const bob = await createPersona(browser, 'bob_pin4');
    await matchContacts(alice, bob);

    // --- Part A: 1:1 Chat ---
    await openChatRow(alice.page, bob.nickname);
    await openChatRow(bob.page, alice.nickname);

    await sendText(alice.page, 'Pin 1 uno');
    await sendText(alice.page, 'Pin 2 due');
    await sendText(alice.page, 'Pin 3 tre');
    await expect(bob.page.getByText('Pin 3 tre', { exact: true })).toBeVisible({
      timeout: 15_000,
    });

    // When: Bob double-clicks Alice's first message to reply
    const bobMsg1 = bob.page
      .locator('article.message', {
        has: bob.page.locator('p', { hasText: 'Pin 1 uno' }),
      })
      .first();
    await bobMsg1.locator('p').dblclick();

    // Then: Reply preview banner opens and focuses composer
    await expect(bob.page.locator('.reply-banner')).toBeVisible();
    await expect(bob.page.locator('.reply-banner')).toContainText('Pin 1 uno');
    await expect(
      bob.page.getByLabel('Messaggio', { exact: true }),
    ).toBeFocused();

    await sendText(bob.page, 'Risposta con doppio clic 1:1');
    await expect(
      alice.page.getByText('Risposta con doppio clic 1:1', { exact: true }),
    ).toBeVisible({ timeout: 15_000 });
    await expect(
      alice.page
        .locator('article.message', { hasText: 'Risposta con doppio clic 1:1' })
        .locator('.reply-quote'),
    ).toContainText('Pin 1 uno');

    // When: Alice pins 3 distinct messages in order
    await pinMessageViaMenu(alice.page, 'Pin 1 uno');
    await pinMessageViaMenu(alice.page, 'Pin 2 due');
    await pinMessageViaMenu(alice.page, 'Pin 3 tre');

    // Then: Both Alice and Bob see .pinned-message-banner showing newest (3/3)
    for (const page of [alice.page, bob.page]) {
      const banner = page.locator('.pinned-message-banner');
      await expect(banner).toBeVisible({ timeout: 15_000 });
      await expect(banner.locator('.pinned-banner-label')).toHaveText(
        'Messaggio fissato #3/3',
      );
      await expect(banner.locator('.pinned-banner-excerpt')).toContainText(
        'Pin 3 tre',
      );
    }

    await saveScreenshot(
      alice.page,
      `release-4.0.0-${mobile ? 'mobile' : 'desktop'}-pinned-banner.png`,
    );

    // When: Bob clicks pinned banner 3 times -> cycles #3 -> #2 -> #1 -> #3 and highlights each
    const bobBannerMain = bob.page.locator('.pinned-banner-main');
    const bobBannerLabel = bob.page.locator('.pinned-banner-label');
    const bobBannerExcerpt = bob.page.locator('.pinned-banner-excerpt');

    await bobBannerMain.click();
    await expect(
      bob.page.locator('article.message.message-highlighted'),
    ).toContainText('Pin 3 tre');
    await expect(bobBannerLabel).toHaveText('Messaggio fissato #2/3');
    await expect(bobBannerExcerpt).toContainText('Pin 2 due');

    await bobBannerMain.click();
    await expect(
      bob.page.locator('article.message.message-highlighted'),
    ).toContainText('Pin 2 due');
    await expect(bobBannerLabel).toHaveText('Messaggio fissato #1/3');
    await expect(bobBannerExcerpt).toContainText('Pin 1 uno');

    await bobBannerMain.click();
    await expect(
      bob.page.locator('article.message.message-highlighted'),
    ).toContainText('Pin 1 uno');
    await expect(bobBannerLabel).toHaveText('Messaggio fissato #3/3');
    await expect(bobBannerExcerpt).toContainText('Pin 3 tre');

    // When: Alice opens PinnedMessagesDialog, verifies all 3, and unpins "Pin 2 due"
    await alice.page
      .getByRole('button', { name: 'Mostra tutti i messaggi fissati' })
      .click();
    const pinnedDialog = alice.page.getByRole('dialog', {
      name: 'Messaggi fissati (3)',
    });
    await expect(pinnedDialog).toBeVisible();
    await expect(pinnedDialog.locator('.pinned-dialog-item')).toHaveCount(3);

    await pinnedDialog
      .locator('.pinned-dialog-item', { hasText: 'Pin 2 due' })
      .getByRole('button', { name: 'Rimuovi dai fissati' })
      .click();

    await expect(
      alice.page.getByRole('dialog', { name: 'Messaggi fissati (2)' }),
    ).toBeVisible();
    await expect(alice.page.locator('.pinned-dialog-item')).toHaveCount(2);
    await alice.page.keyboard.press('Escape');

    // Then: Both Alice and Bob banner updates to 2 pinned messages
    for (const page of [alice.page, bob.page]) {
      await expect(page.locator('.pinned-banner-label')).toContainText('/2', {
        timeout: 15_000,
      });
    }

    // --- Part B: Group Chat ---
    await createGroupWithMembers(alice, 'Gruppo Pin 4.0', [bob]);
    await openChatRow(bob.page, 'Gruppo Pin 4.0');

    await sendText(alice.page, 'Gruppo Pin A');
    await sendText(alice.page, 'Gruppo Pin B');
    await sendText(alice.page, 'Gruppo Pin C');
    await expect(
      bob.page.getByText('Gruppo Pin C', { exact: true }),
    ).toBeVisible({ timeout: 15_000 });

    // Double-click to reply in Group
    await bob.page
      .locator('article.message', {
        has: bob.page.locator('p', { hasText: 'Gruppo Pin A' }),
      })
      .first()
      .locator('p')
      .dblclick();
    await expect(bob.page.locator('.reply-banner')).toContainText(
      'Gruppo Pin A',
    );
    await expect(
      bob.page.getByLabel('Messaggio', { exact: true }),
    ).toBeFocused();
    await sendText(bob.page, 'Risposta doppio clic gruppo');
    await expect(
      alice.page.getByText('Risposta doppio clic gruppo', { exact: true }),
    ).toBeVisible({ timeout: 15_000 });

    // Pin 3 messages in Group & verify Telegram chain on peer
    await pinMessageViaMenu(alice.page, 'Gruppo Pin A');
    await pinMessageViaMenu(alice.page, 'Gruppo Pin B');
    await pinMessageViaMenu(alice.page, 'Gruppo Pin C');

    for (const page of [alice.page, bob.page]) {
      await expect(page.locator('.pinned-banner-label')).toHaveText(
        'Messaggio fissato #3/3',
        { timeout: 15_000 },
      );
      await expect(page.locator('.pinned-banner-excerpt')).toContainText(
        'Gruppo Pin C',
      );
    }

    await bob.page.locator('.pinned-banner-main').click();
    await expect(bob.page.locator('.pinned-banner-label')).toHaveText(
      'Messaggio fissato #2/3',
    );
    await bob.page.locator('.pinned-banner-main').click();
    await expect(bob.page.locator('.pinned-banner-label')).toHaveText(
      'Messaggio fissato #1/3',
    );
    await bob.page.locator('.pinned-banner-main').click();
    await expect(bob.page.locator('.pinned-banner-label')).toHaveText(
      'Messaggio fissato #3/3',
    );

    await alice.page
      .getByRole('button', { name: 'Mostra tutti i messaggi fissati' })
      .click();
    await expect(
      alice.page.getByRole('dialog', { name: 'Messaggi fissati (3)' }),
    ).toBeVisible();
    await alice.page
      .locator('.pinned-dialog-item', { hasText: 'Gruppo Pin B' })
      .getByRole('button', { name: 'Rimuovi dai fissati' })
      .click();
    await expect(
      alice.page.getByRole('dialog', { name: 'Messaggi fissati (2)' }),
    ).toBeVisible();
    await alice.page.keyboard.press('Escape');
    await expect(bob.page.locator('.pinned-banner-label')).toContainText('/2', {
      timeout: 15_000,
    });

    await closePersonas(alice, bob);
  });

  test('Scenario 3 — Direct image copy from chat context menu & PhotoViewer', async ({
    browser,
  }) => {
    test.setTimeout(90_000);

    // Given: Alice sends a photo album to Bob in 1:1 chat and Bob accepts
    const alice = await createPersona(browser, 'alice_img4');
    const bob = await createPersona(browser, 'bob_img4');
    await matchContacts(alice, bob);

    await openChatRow(alice.page, bob.nickname);
    await openChatRow(bob.page, alice.nickname);

    const pngBuffer = Buffer.from(
      await createPngBase64(alice.page, '#3b82f6', 400, 300),
      'base64',
    );
    await alice.page.getByLabel('Scegli foto').setInputFiles([
      {
        name: 'prova-copia.png',
        mimeType: 'image/png',
        buffer: pngBuffer,
      },
    ]);
    await alice.page.getByRole('button', { name: 'Invia album' }).click();

    await bob.page
      .getByRole('button', { name: 'Accetta foto' })
      .click({ timeout: 15_000 });
    await expect(bob.page.locator('.album-gallery img')).toHaveCount(1, {
      timeout: 20_000,
    });
    await expect(alice.page.locator('.album-gallery img')).toHaveCount(1, {
      timeout: 20_000,
    });

    // When: Context menu is opened on the album bubble in chat
    const bobAlbumBubble = bob.page
      .locator('article.message', {
        has: bob.page.locator('.album-gallery'),
      })
      .first();
    await openMessageContextMenu(
      bob.page,
      bobAlbumBubble,
      bobAlbumBubble.locator('time'),
    );

    // Then: "Copia immagine" action is present and clickable
    const copyAction = bob.page.locator('.message-context-actions button', {
      hasText: 'Copia immagine',
    });
    await expect(copyAction).toBeVisible();
    await copyAction.click();
    await expect(bob.page.locator('.toast.success')).toContainText(
      'Immagine copiata negli appunti.',
      { timeout: 10_000 },
    );

    // When: PhotoViewer is opened
    await bob.page.getByRole('button', { name: 'Apri foto 1' }).click();
    const viewer = bob.page.locator('.photo-viewer');
    await expect(viewer).toBeVisible();

    // Then: "Copia immagine" button is visible and clickable inside .photo-viewer-bar
    const viewerCopyBtn = viewer.locator(
      '.photo-viewer-bar button[aria-label="Copia immagine"]',
    );
    await expect(viewerCopyBtn).toBeVisible();
    await viewerCopyBtn.click();
    await expect(viewerCopyBtn).toHaveAttribute('data-copied', 'true', {
      timeout: 10_000,
    });
    await expect(viewer.locator('.photo-viewer-feedback')).toContainText(
      'Immagine copiata.',
    );

    // And: Right-clicking the <img> inside PhotoViewer reaches the <img> (not pointer-events: none) and does NOT close the viewer or throw errors
    const viewerImg = viewer.locator('.photo-viewer-image');
    const imgPointerEvents = await viewerImg.evaluate(
      el => getComputedStyle(el).pointerEvents,
    );
    expect(
      imgPointerEvents,
      'PhotoViewer <img> must accept pointer events for native right-click copy',
    ).not.toBe('none');
    await viewerImg.click({ button: 'right' });
    await expect(viewer).toBeVisible();
    await expect(viewer.locator('.photo-viewer-feedback.error')).toHaveCount(0);

    await viewer.getByRole('button', { name: 'Chiudi' }).click();
    await expect(viewer).toHaveCount(0);

    await closePersonas(alice, bob);
  });

  test('Scenario 4 — Group-only nickname on outgoing "Richiesta inviata" vs manual Tacitus ID', async ({
    browser,
  }) => {
    test.setTimeout(90_000);

    // Given: Alice matches Bob and Carol; Bob does NOT have Carol or Dave in contacts
    const alice = await createPersona(browser, 'alice_grp4');
    const bob = await createPersona(browser, 'bob_grp4');
    const carol = await createPersona(browser, 'carol_grp4');
    const dave = await createPersona(browser, 'dave_ext4');

    await matchContacts(alice, bob);
    await matchContacts(alice, carol);

    await createGroupWithMembers(alice, 'Gruppo Scoperta 4.0', [bob, carol]);
    await openChatRow(bob.page, 'Gruppo Scoperta 4.0');

    // When: Bob opens Group Settings and clicks "Aggiungi" on Carol
    await bob.page
      .getByRole('button', { name: 'Impostazioni del gruppo', exact: true })
      .click();
    const settingsDialog = bob.page.getByRole('dialog', {
      name: 'Impostazioni del gruppo',
    });
    await expect(settingsDialog).toBeVisible();
    await settingsDialog
      .getByRole('button', { name: `Aggiungi contatto ${carol.nickname}` })
      .click();
    await expect(
      settingsDialog
        .locator('.group-member-row', { hasText: carol.nickname })
        .getByText('Richiesta inviata'),
    ).toBeVisible({ timeout: 10_000 });
    await bob.page.keyboard.press('Escape');
    await expect(settingsDialog).toHaveCount(0);

    // Then: Sidebar outgoing intent row for Carol shows Carol's group nickname
    await ensureConversationListVisible(bob.page);
    const carolIntentRow = bob.page.locator('.contact.contact-intent', {
      hasText: carol.tacitusId,
    });
    await expect(carolIntentRow).toBeVisible({ timeout: 15_000 });
    await expect(carolIntentRow.locator('strong')).toHaveText(carol.nickname);
    await expect(carolIntentRow.locator('small')).toHaveText(
      'Richiesta inviata · In attesa',
    );

    // When: Bob manually adds unknown valid Tacitus ID (Dave) via AddContactDialog
    await addContact(bob.page, dave.tacitusId);

    // Then: Sidebar row for Dave shows generic "Richiesta inviata" WITHOUT Dave's nickname
    const daveIntentRow = bob.page.locator('.contact.contact-intent', {
      hasText: dave.tacitusId,
    });
    await expect(daveIntentRow).toBeVisible({ timeout: 15_000 });
    await expect(daveIntentRow.locator('strong')).toHaveText(
      'Richiesta inviata',
    );
    await expect(daveIntentRow.locator('small')).toHaveText(
      'In attesa di risposta',
    );
    await expect(daveIntentRow).not.toContainText(dave.nickname);

    await closePersonas(alice, bob, carol, dave);
  });

  test('Scenario 5 — Real E2EE Voice Message (Fake Mic + Live Waveform + Backend /ws/media/voice)', async ({
    browser,
  }) => {
    test.setTimeout(120_000);
    const mobile = isMobileProject();

    // Given: Alice and Bob have an active 1:1 E2EE session
    const alice = await createPersona(browser, 'alice_vox4');
    const bob = await createPersona(browser, 'bob_vox4');
    await matchContacts(alice, bob);

    await openChatRow(alice.page, bob.nickname);
    await openChatRow(bob.page, alice.nickname);

    // Then: Mic button shown when composer is empty; switches to Send when text is typed
    const composerInput = alice.page.getByLabel('Messaggio', { exact: true });
    const micButton = alice.page.getByRole('button', {
      name: 'Registra messaggio vocale',
      exact: true,
    });
    const sendButton = alice.page.getByRole('button', {
      name: 'Invia',
      exact: true,
    });

    await expect(micButton).toBeVisible();
    await expect(sendButton).toHaveCount(0);

    await composerInput.fill('Prova toggle invia');
    await expect(sendButton).toBeVisible();
    await expect(micButton).toHaveCount(0);

    await composerInput.fill('');
    await expect(micButton).toBeVisible();
    await expect(sendButton).toHaveCount(0);

    // When: Alice locks voice recording (pointer slide-up on desktop, keyboard lock on mobile)
    if (!mobile) {
      const box = await micButton.boundingBox();
      expect(box).toBeTruthy();
      const cx = box!.x + box!.width / 2;
      const cy = box!.y + box!.height / 2;
      await alice.page.mouse.move(cx, cy);
      await alice.page.mouse.down();
      await expect(alice.page.locator('.voice-recorder-bar')).toBeVisible({
        timeout: 10_000,
      });
      await alice.page.mouse.move(cx, cy - 80, { steps: 6 });
      await alice.page.mouse.up();
    } else {
      await micButton.focus();
      await alice.page.keyboard.press('Enter');
    }

    // Then: Textarea transforms into locked live acoustic waveform bar
    const recorderBar = alice.page.locator(
      '.voice-recorder-bar[data-locked="true"]',
    );
    await expect(recorderBar).toBeVisible({ timeout: 10_000 });
    await expect(composerInput).toHaveCount(0);
    await expect(recorderBar.locator('.voice-recorder-bar-item')).toHaveCount(
      36,
    );

    // Wait for timer to advance at least 1 second
    await expect(recorderBar.locator('.voice-recorder-timer')).not.toHaveText(
      '0:00',
      { timeout: 5_000 },
    );
    await assertZeroHorizontalOverflow(
      alice.page,
      `voice-recording-${mobile ? 'mobile' : 'desktop'}`,
    );
    await saveScreenshot(
      alice.page,
      `release-4.0.0-${mobile ? 'mobile' : 'desktop'}-voice-waveform.png`,
    );

    // When: Alice sends the encrypted voice message
    const uploadResponsePromise = alice.page.waitForResponse(
      response =>
        response.url().includes('/ws/media/voice') &&
        response.request().method() === 'POST',
      { timeout: 20_000 },
    );
    await recorderBar
      .getByRole('button', { name: 'Invia messaggio vocale', exact: true })
      .click();

    // Then: Backend returns 201 Created with 7-day expiry metadata
    const uploadResponse = await uploadResponsePromise;
    expect(uploadResponse.status()).toBe(201);
    const uploadJson = (await uploadResponse.json()) as {
      blob_id: string;
      expires_at: number;
      size_bytes: number;
    };
    expect(uploadJson.blob_id).toMatch(/^[A-Za-z0-9_-]{16,128}$/);
    expect(uploadJson.size_bytes).toBeGreaterThan(0);
    const sixDaysSec = 6 * 24 * 60 * 60;
    expect(uploadJson.expires_at).toBeGreaterThan(
      Math.floor(Date.now() / 1_000) + sixDaysSec,
    );

    // Both Alice (outgoing) and Bob (incoming) render VoiceMessagePlayer
    await expect(alice.page.locator('.voice-player.outgoing')).toBeVisible({
      timeout: 15_000,
    });
    const bobPlayer = bob.page.locator('.voice-player.incoming');
    await expect(bobPlayer).toBeVisible({ timeout: 20_000 });
    await assertZeroHorizontalOverflow(
      bob.page,
      `voice-player-${mobile ? 'mobile' : 'desktop'}`,
    );

    // When: Bob clicks Play -> downloads encrypted blob via GET /ws/media/voice/{blobId} and decrypts
    const downloadResponsePromise = bob.page.waitForResponse(
      response =>
        response.url().includes(`/ws/media/voice/${uploadJson.blob_id}`) &&
        response.request().method() === 'GET',
      { timeout: 20_000 },
    );
    await bobPlayer
      .getByRole('button', { name: 'Riproduci messaggio vocale', exact: true })
      .click();

    const downloadResponse = await downloadResponsePromise;
    expect(downloadResponse.status()).toBe(200);

    // Verify playback loads valid decrypted blob URL without entering error state
    await expect
      .poll(
        () =>
          bob.page
            .locator('audio[data-voice-playback]')
            .evaluate((audio: HTMLAudioElement) => ({
              src: audio.getAttribute('src') ?? '',
              error: audio.error?.code ?? null,
            })),
        { timeout: 10_000 },
      )
      .toMatchObject({
        src: expect.stringMatching(/^blob:/),
        error: null,
      });
    await expect(bobPlayer).not.toHaveAttribute('data-state', 'error');
    await expect(bobPlayer.locator('.voice-player-error')).toHaveCount(0);

    // Verify playback rate toggle works cleanly
    const speedButton = bobPlayer.getByRole('button', {
      name: 'Velocità di riproduzione',
      exact: true,
    });
    await expect(speedButton).toHaveText('1x');
    await speedButton.click();
    await expect(speedButton).toHaveText('1.5x');

    await expect(alice.page.locator('.toast[role="alert"]')).toHaveCount(0);
    await expect(bob.page.locator('.toast[role="alert"]')).toHaveCount(0);

    await closePersonas(alice, bob);
  });

  test('Scenario 6a — Real E2EE 1:1 Video Call (CallStage, Expand, Mute/Camera, MiniCallBar, Hangup)', async ({
    browser,
  }) => {
    test.setTimeout(120_000);
    const mobile = isMobileProject();

    // Given: Alice and Bob have an active 1:1 chat
    const alice = await createPersona(browser, 'alice_call4');
    const bob = await createPersona(browser, 'bob_call4');
    await matchContacts(alice, bob);

    await openChatRow(alice.page, bob.nickname);
    await openChatRow(bob.page, alice.nickname);
    await sendText(alice.page, 'Pronto per la chiamata 4.0');
    await expect(
      bob.page.getByText('Pronto per la chiamata 4.0', { exact: true }),
    ).toBeVisible({ timeout: 15_000 });

    // When: Alice starts a 1:1 Video Call
    const startVideoBtn = alice.page.getByRole('button', {
      name: 'Avvia videochiamata',
      exact: true,
    });
    await expect(startVideoBtn).toBeEnabled({ timeout: 15_000 });
    await startVideoBtn.click();

    // Then: Bob sees IncomingCallBanner (primary "Accetta videochiamata", secondary "Solo audio") and accepts with Video
    const incomingBanner = bob.page.locator('.incoming-call-banner');
    await expect(incomingBanner).toBeVisible({ timeout: 15_000 });
    await expect(incomingBanner).toContainText(alice.nickname);
    await expect(
      incomingBanner.getByRole('button', { name: 'Solo audio', exact: true }),
    ).toBeVisible();
    await incomingBanner
      .getByRole('button', { name: 'Accetta videochiamata', exact: true })
      .click();

    // Then: Both Alice and Bob see docked CallStage without E2EE badge & with live local video track
    for (const page of [alice.page, bob.page]) {
      const stage = page.locator('.call-stage');
      await expect(stage).toBeVisible({ timeout: 20_000 });
      await expect(stage.locator('.call-e2ee-badge')).toHaveCount(0);
      await expect(stage.locator('.call-tile')).toHaveCount(2, {
        timeout: 20_000,
      });
      await expect(stage.locator('.call-stage-count')).toContainText('2');
      await expect
        .poll(
          () =>
            stage
              .locator('video.call-video.local-mirror')
              .evaluate((video: HTMLVideoElement) => {
                const stream = video.srcObject as MediaStream | null;
                return (
                  stream
                    ?.getVideoTracks()
                    .some(track => track.readyState === 'live') ?? false
                );
              }),
          { timeout: 15_000 },
        )
        .toBe(true);
    }

    await assertZeroHorizontalOverflow(
      alice.page,
      `1to1-call-docked-${mobile ? 'mobile' : 'desktop'}`,
    );
    await saveScreenshot(
      alice.page,
      `release-4.0.0-${mobile ? 'mobile' : 'desktop'}-call-stage${mobile ? '-docked' : ''}.png`,
    );

    // Ensure docked .call-stage-header is NOT hidden behind .conversation-title
    const callHeaderGeometry = await alice.page.evaluate(() => {
      const titleRect = document
        .querySelector<HTMLElement>('.conversation-title')!
        .getBoundingClientRect();
      const stageHeaderRect = document
        .querySelector<HTMLElement>('.call-stage-header')!
        .getBoundingClientRect();
      return {
        titleBottom: titleRect.bottom,
        stageHeaderTop: stageHeaderRect.top,
      };
    });
    expect(
      callHeaderGeometry.stageHeaderTop,
      `.call-stage-header top (${callHeaderGeometry.stageHeaderTop}) must sit at or below .conversation-title bottom (${callHeaderGeometry.titleBottom})`,
    ).toBeGreaterThanOrEqual(callHeaderGeometry.titleBottom - 1);

    // Check expanded CallStage on mobile (and desktop)
    await alice.page
      .getByRole('button', { name: 'Espandi schermata chiamata', exact: true })
      .click();
    await expect(alice.page.locator('.call-stage.expanded')).toBeVisible();
    await assertZeroHorizontalOverflow(
      alice.page,
      `1to1-call-expanded-${mobile ? 'mobile' : 'desktop'}`,
    );
    if (mobile) {
      await saveScreenshot(
        alice.page,
        'release-4.0.0-mobile-call-stage-expanded.png',
      );
    }
    await alice.page
      .getByRole('button', { name: 'Riduci schermata chiamata', exact: true })
      .click();
    await expect(alice.page.locator('.call-stage.expanded')).toHaveCount(0);

    // Mute & Webcam toggles work cleanly
    const muteBtn = alice.page.getByRole('button', {
      name: 'Disattiva microfono',
      exact: true,
    });
    await muteBtn.click();
    await expect(
      alice.page.getByRole('button', {
        name: 'Attiva microfono',
        exact: true,
      }),
    ).toHaveAttribute('aria-pressed', 'true');
    await alice.page
      .getByRole('button', { name: 'Attiva microfono', exact: true })
      .click();
    await expect(
      alice.page.getByRole('button', {
        name: 'Disattiva microfono',
        exact: true,
      }),
    ).toHaveAttribute('aria-pressed', 'false');

    const camOffBtn = alice.page.getByRole('button', {
      name: 'Disattiva fotocamera',
      exact: true,
    });
    await camOffBtn.click();
    await expect(
      alice.page.getByRole('button', {
        name: 'Attiva fotocamera',
        exact: true,
      }),
    ).toHaveAttribute('aria-pressed', 'false');
    await expect(
      alice.page.locator('video.call-video.local-mirror'),
    ).toHaveCount(0);
    await alice.page
      .getByRole('button', { name: 'Attiva fotocamera', exact: true })
      .click();
    await expect(
      alice.page.locator('video.call-video.local-mirror'),
    ).toHaveCount(1, { timeout: 10_000 });

    // When: Alice switches to Saved Messages -> MiniCallBar appears -> "Torna alla chiamata" returns
    await ensureConversationListVisible(alice.page);
    await alice.page.getByRole('button', { name: /^Messaggi salvati/ }).click();
    const miniBar = alice.page.locator('.mini-call-bar');
    await expect(miniBar).toBeVisible({ timeout: 10_000 });
    await expect(miniBar).toContainText(bob.nickname);
    await expect(alice.page.locator('audio.call-remote-audio')).toHaveCount(1);
    await miniBar
      .getByRole('button', {
        name: new RegExp(`^Torna alla chiamata: ${bob.nickname}$`),
      })
      .click();
    await expect(alice.page.locator('.call-stage')).toBeVisible({
      timeout: 10_000,
    });
    await expect(miniBar).toHaveCount(0);

    // When: Alice hangs up -> both sides tear down cleanly
    await alice.page
      .getByRole('button', { name: 'Termina chiamata', exact: true })
      .click();
    await expect(alice.page.locator('.call-stage')).toHaveCount(0, {
      timeout: 15_000,
    });
    await expect(bob.page.locator('.call-stage')).toHaveCount(0, {
      timeout: 15_000,
    });

    await expect(alice.page.locator('.toast[role="alert"]')).toHaveCount(0);
    await expect(bob.page.locator('.toast[role="alert"]')).toHaveCount(0);

    await closePersonas(alice, bob);
  });

  test('Scenario 6b — Real E2EE Group Call (Sidebar indicator, GroupCallActiveBar, Join) & 4-Theme Layout Integrity', async ({
    browser,
  }) => {
    test.setTimeout(120_000);
    const mobile = isMobileProject();

    // Given: Alice and Bob have a 1:1 chat and a shared Group
    const alice = await createPersona(browser, 'alice_gcall');
    const bob = await createPersona(browser, 'bob_gcall');
    await matchContacts(alice, bob);
    await openChatRow(alice.page, bob.nickname);
    await sendText(alice.page, 'Messaggio verifica layout 4 temi');
    await createGroupWithMembers(alice, 'Gruppo Voce 4.0', [bob]);
    await openChatRow(alice.page, 'Gruppo Voce 4.0');

    // Keep Bob on sidebar first so we verify live call indicator in sidebar!
    await ensureConversationListVisible(bob.page);

    await alice.page
      .getByRole('button', {
        name: 'Avvia chiamata vocale di gruppo',
        exact: true,
      })
      .click();
    await expect(alice.page.locator('.call-stage')).toBeVisible({
      timeout: 15_000,
    });

    // Then: Bob sees live call indicator in sidebar
    const bobGroupRow = bob.page
      .locator('#conversation-list [data-chat-row]')
      .filter({ hasText: 'Gruppo Voce 4.0' })
      .first();
    await expect(bobGroupRow.locator('.group-call-active-icon')).toBeVisible({
      timeout: 15_000,
    });
    await expect(bobGroupRow).toHaveAttribute(
      'aria-label',
      /chiamata attiva \(1\)/,
    );

    // And: Opening the group shows GroupCallActiveBar -> check not occluded by .conversation-title -> Bob clicks "Unisciti"
    await bobGroupRow.click();
    const activeBar = bob.page.locator('.group-call-active-bar');
    await expect(activeBar).toBeVisible({ timeout: 15_000 });
    await expect(activeBar).toContainText(
      'Chiamata vocale attiva · 1 partecipante',
    );
    await saveScreenshot(
      bob.page,
      `release-4.0.0-${mobile ? 'mobile' : 'desktop'}-group-call-active-bar.png`,
    );
    await assertZeroHorizontalOverflow(
      bob.page,
      `group-call-active-bar-${mobile ? 'mobile' : 'desktop'}`,
    );

    const activeBarGeometry = await bob.page.evaluate(() => {
      const titleRect = document
        .querySelector<HTMLElement>('.conversation-title')!
        .getBoundingClientRect();
      const barRect = document
        .querySelector<HTMLElement>('.group-call-active-bar')!
        .getBoundingClientRect();
      return {
        titleBottom: titleRect.bottom,
        barTop: barRect.top,
      };
    });
    expect(
      activeBarGeometry.barTop,
      `.group-call-active-bar top (${activeBarGeometry.barTop}) must sit at or below .conversation-title bottom (${activeBarGeometry.titleBottom})`,
    ).toBeGreaterThanOrEqual(activeBarGeometry.titleBottom - 1);

    await activeBar.getByRole('button', { name: 'Unisciti' }).click();

    // Then: Both Alice and Bob are in CallStage with 2 participants
    for (const page of [alice.page, bob.page]) {
      await expect(page.locator('.call-stage')).toBeVisible({
        timeout: 20_000,
      });
      await expect(page.locator('.call-stage .call-tile')).toHaveCount(2, {
        timeout: 20_000,
      });
      await expect(page.locator('.call-stage-count')).toContainText('2');
    }

    // Both leave cleanly
    await bob.page
      .getByRole('button', { name: 'Termina chiamata', exact: true })
      .click();
    await alice.page
      .getByRole('button', { name: 'Termina chiamata', exact: true })
      .click();
    await expect(alice.page.locator('.call-stage')).toHaveCount(0, {
      timeout: 15_000,
    });
    await expect(bob.page.locator('.call-stage')).toHaveCount(0, {
      timeout: 15_000,
    });

    await expect(alice.page.locator('.toast[role="alert"]')).toHaveCount(0);
    await expect(bob.page.locator('.toast[role="alert"]')).toHaveCount(0);

    await closePersonas(alice, bob);
  });

  test('Scenario 6c — 4-Theme Visual Integrity & Zero Layout Shift (Desktop & Mobile)', async ({
    browser,
  }) => {
    test.setTimeout(90_000);
    const mobile = isMobileProject();

    // Given: Alice and Bob have an active 1:1 chat with a pinned message
    const alice = await createPersona(browser, 'alice_thm4');
    const bob = await createPersona(browser, 'bob_thm4');
    await matchContacts(alice, bob);
    await openChatRow(alice.page, bob.nickname);
    await sendText(alice.page, 'Messaggio verifica layout 4 temi');
    await pinMessageViaMenu(alice.page, 'Messaggio verifica layout 4 temi');
    await expect(alice.page.locator('.pinned-message-banner')).toBeVisible({
      timeout: 10_000,
    });

    const baselineMetrics: Record<
      Theme,
      { headerHeight: number; headerTop: number; composerHeight: number }
    > = {} as Record<
      Theme,
      { headerHeight: number; headerTop: number; composerHeight: number }
    >;

    for (const theme of THEMES) {
      await selectTheme(alice.page, theme);
      await openChatRow(alice.page, bob.nickname);
      await assertZeroHorizontalOverflow(
        alice.page,
        `theme-${theme}-${mobile ? 'mobile' : 'desktop'}`,
      );
      baselineMetrics[theme] = await alice.page.evaluate(() => {
        const header = document
          .querySelector<HTMLElement>('.conversation-title')!
          .getBoundingClientRect();
        const composer = document
          .querySelector<HTMLElement>('.composer')!
          .getBoundingClientRect();
        return {
          headerHeight: Math.round(header.height),
          headerTop: Math.round(header.top),
          composerHeight: Math.round(composer.height),
        };
      });
      if (mobile && theme === 'evangelion') {
        await saveScreenshot(
          alice.page,
          'release-4.0.0-mobile-header-evangelion.png',
        );
      }
    }

    const ref = baselineMetrics.light;
    for (const theme of ['dark', 'retro', 'evangelion'] as const) {
      expect(
        Math.abs(baselineMetrics[theme].headerHeight - ref.headerHeight),
        `${theme} .conversation-title height shift vs light (${baselineMetrics[theme].headerHeight} vs ${ref.headerHeight})`,
      ).toBeLessThanOrEqual(1);
      expect(
        Math.abs(baselineMetrics[theme].headerTop - ref.headerTop),
        `${theme} .conversation-title top shift vs light (${baselineMetrics[theme].headerTop} vs ${ref.headerTop})`,
      ).toBeLessThanOrEqual(1);
      expect(
        Math.abs(baselineMetrics[theme].composerHeight - ref.composerHeight),
        `${theme} .composer height shift vs light (${baselineMetrics[theme].composerHeight} vs ${ref.composerHeight})`,
      ).toBeLessThanOrEqual(1);
    }

    await expect(alice.page.locator('.toast[role="alert"]')).toHaveCount(0);
    await expect(bob.page.locator('.toast[role="alert"]')).toHaveCount(0);

    await closePersonas(alice, bob);
  });
});
