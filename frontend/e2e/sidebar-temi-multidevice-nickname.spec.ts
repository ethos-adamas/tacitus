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

type RectSnapshot = {
  top: number;
  height: number;
};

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
  await page.goto('/');
  await page.getByLabel('Nickname', { exact: true }).fill(nickname);
  await page.getByRole('button', { name: 'Crea identità' }).click();
  await expect(page.locator('footer.local-identity')).toHaveAttribute(
    'data-connection',
    'online',
    { timeout: 15_000 },
  );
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
    alice.page
      .locator('#conversation-list')
      .getByRole('button', { name: new RegExp(`${bob.nickname}, Online`) }),
  ).toBeVisible({ timeout: 15_000 });
  await expect(
    bob.page
      .locator('#conversation-list')
      .getByRole('button', { name: new RegExp(`${alice.nickname}, Online`) }),
  ).toBeVisible({ timeout: 15_000 });
};

const closePersonas = async (...personas: Persona[]): Promise<void> => {
  await Promise.all(personas.map(persona => persona.context.close()));
};

const ensureConversationListVisible = async (page: Page): Promise<void> => {
  const back = page.getByRole('button', { name: 'Torna alle conversazioni' });
  if (await back.isVisible()) {
    await back.click();
  }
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

const settleLayout = async (page: Page): Promise<void> => {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise<void>(resolve =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );
  });
};

const selectTheme = async (
  page: Page,
  theme: 'light' | 'dark' | 'retro' | 'evangelion',
): Promise<void> => {
  await page.getByLabel('Impostazioni', { exact: true }).click();
  await page.getByLabel('Tema').selectOption(theme);
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
  await page.keyboard.press('Escape');
  await settleLayout(page);
};

const assertSidebarNonOverlap = async (
  page: Page,
  expectPanelTitleVisible: boolean,
): Promise<void> => {
  await settleLayout(page);
  const geometry = await page.evaluate(checkTitle => {
    const aside = document.getElementById('conversation-list')!;
    const asideRect = aside.getBoundingClientRect();
    const rows = [...aside.querySelectorAll<HTMLElement>('.contact')];
    const rowRects = rows.map(row => {
      const r = row.getBoundingClientRect();
      return {
        className: row.className,
        top: r.top,
        bottom: r.bottom,
        left: r.left,
        right: r.right,
        height: r.height,
      };
    });
    const overlaps: string[] = [];
    for (let i = 1; i < rowRects.length; i += 1) {
      const prev = rowRects[i - 1];
      const curr = rowRects[i];
      if (prev.bottom > curr.top + 1) {
        overlaps.push(
          `Row ${i - 1} (${prev.className}) bottom=${prev.bottom.toFixed(1)} overlaps Row ${i} (${curr.className}) top=${curr.top.toFixed(1)}`,
        );
      }
    }
    const rightOverflows = rowRects
      .filter(r => r.right > asideRect.right + 1)
      .map(
        r =>
          `${r.className} right=${r.right.toFixed(1)} > ${asideRect.right.toFixed(1)}`,
      );

    let titleOverlaps: string[] = [];
    if (checkTitle) {
      const h1 = aside.querySelector<HTMLElement>('.panel-title h1');
      const buttons = [
        ...aside.querySelectorAll<HTMLElement>('.panel-title > button'),
      ].filter(btn => getComputedStyle(btn).display !== 'none');
      if (h1) {
        const h1Rect = h1.getBoundingClientRect();
        titleOverlaps = buttons
          .map(btn => ({
            label: btn.getAttribute('aria-label') ?? 'button',
            rect: btn.getBoundingClientRect(),
          }))
          .filter(item => h1Rect.right > item.rect.left + 1)
          .map(
            item =>
              `h1 right=${h1Rect.right.toFixed(1)} overlaps ${item.label} left=${item.rect.left.toFixed(1)}`,
          );
      }
    }

    const footer = document.querySelector<HTMLElement>('footer.local-identity');
    const footerRect = footer?.getBoundingClientRect();
    const footerOverlap =
      footerRect && footerRect.top + 1 < asideRect.bottom
        ? `aside bottom=${asideRect.bottom.toFixed(1)} overlaps footer top=${footerRect.top.toFixed(1)}`
        : undefined;

    return {
      rowCount: rowRects.length,
      overlaps,
      rightOverflows,
      titleOverlaps,
      footerOverlap,
      hasIntentAboveGroupOrContact:
        rows.length >= 3 &&
        rows[0].classList.contains('contact-intent') &&
        !rows[1].classList.contains('contact-intent'),
    };
  }, expectPanelTitleVisible);

  expect(geometry.rowCount).toBeGreaterThanOrEqual(3);
  expect(geometry.hasIntentAboveGroupOrContact).toBe(true);
  expect(geometry.overlaps).toEqual([]);
  expect(geometry.rightOverflows).toEqual([]);
  expect(geometry.titleOverlaps).toEqual([]);
  expect(geometry.footerOverlap).toBeUndefined();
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

test.describe('Tacitus 3.x — Sidebar Geometry, Zero-Layout-Shift, Symmetric Multi-Device & Mutable Nickname', () => {
  test('sidebar non-overlap (340px, 240px, 76px, mobile) con IntentRow sopra GroupRow/ConversationRow e zero layout shift tra temi light/dark/retro/evangelion', async ({
    browser,
  }, testInfo) => {
    test.setTimeout(90_000);

    // Given: Alice matches Bob, creates a shared group with Bob, and adds a pending contact intent
    // so IntentRow (con Tacitus ID lungo) si trova subito sopra GroupRow e ConversationRow
    const alice = await createPersona(browser, 'alice_geom');
    const bob = await createPersona(browser, 'bob_geom');
    await matchContacts(alice, bob);

    await alice.page
      .getByRole('button', { name: 'Crea gruppo', exact: true })
      .click();
    await alice.page.getByLabel('Nome del gruppo').fill('Gruppo Geometria');
    await alice.page.getByRole('checkbox', { name: 'bob_geom' }).check();
    await alice.page
      .getByRole('dialog')
      .getByRole('button', { name: 'Crea gruppo' })
      .click();

    const bobInvite = bob.page.locator('.group-invite', {
      hasText: 'Gruppo Geometria',
    });
    await expect(bobInvite).toBeVisible({ timeout: 15_000 });
    await bobInvite.getByRole('button', { name: 'Accetta' }).click();
    await ensureConversationListVisible(alice.page);

    await addContact(alice.page, '00000-00000-00000-00000-000001');
    await expect(alice.page.locator('.contact-intent')).toBeVisible();
    await expect(alice.page.locator('#conversation-list .contact')).toHaveCount(
      3,
    );

    if (!testInfo.project.use.isMobile) {
      await alice.page.setViewportSize({ width: 1280, height: 800 });
      await alice.page
        .locator('#conversation-list')
        .getByRole('button', { name: /bob_geom, Online/ })
        .click();

      const sidebar = alice.page.getByRole('complementary', {
        name: 'Conversazioni',
      });

      // Then: 340px default desktop width has zero overlaps
      await expect
        .poll(async () => Math.round((await sidebar.boundingBox())?.width ?? 0))
        .toBe(340);
      await assertSidebarNonOverlap(alice.page, true);

      // When: resizing sidebar to narrow 240px width via resizer keyboard control
      const resizer = alice.page.getByRole('separator', {
        name: 'Ridimensiona elenco conversazioni',
      });
      await resizer.focus();
      for (let i = 0; i < 7; i += 1) {
        await alice.page.keyboard.press('ArrowLeft');
      }
      await expect
        .poll(async () => Math.round((await sidebar.boundingBox())?.width ?? 0))
        .toBe(240);

      // Then: 240px narrow sidebar has zero overlaps
      await assertSidebarNonOverlap(alice.page, true);

      // When: collapsing sidebar to 76px
      await alice.page
        .getByRole('button', { name: 'Riduci contatti', exact: true })
        .click();
      await expect
        .poll(async () => Math.round((await sidebar.boundingBox())?.width ?? 0))
        .toBe(76);

      // Then: 76px collapsed rail has zero overlaps
      await assertSidebarNonOverlap(alice.page, false);

      // When: restoring desktop sidebar and checking zero layout shift across light -> dark -> retro -> evangelion -> light
      await alice.page
        .getByRole('button', { name: 'Espandi contatti', exact: true })
        .click();
      await resizer.focus();
      await alice.page.keyboard.press('Home');
      await expect
        .poll(async () => Math.round((await sidebar.boundingBox())?.width ?? 0))
        .toBe(340);

      const desktopSelectors = [
        '.app-shell',
        '.panel-title',
        '.local-identity',
        '.conversation-title',
      ] as const;

      await selectTheme(alice.page, 'light');
      const lightMetrics = await readLayoutMetrics(
        alice.page,
        desktopSelectors,
      );

      for (const nextTheme of [
        'dark',
        'retro',
        'evangelion',
        'light',
      ] as const) {
        await selectTheme(alice.page, nextTheme);
        if (nextTheme === 'evangelion') {
          const conversationRadius = await alice.page.evaluate(() => {
            const el = document.querySelector<HTMLElement>('.conversation');
            if (!el) {
              throw new Error('Missing element for selector .conversation');
            }
            return getComputedStyle(el).borderRadius;
          });
          expect(conversationRadius).toBe('0px');
        }
        const currentMetrics = await readLayoutMetrics(
          alice.page,
          desktopSelectors,
        );
        for (const selector of desktopSelectors) {
          expect(
            Math.abs(currentMetrics[selector].top - lightMetrics[selector].top),
            `${nextTheme} ${selector} top shift`,
          ).toBeLessThanOrEqual(1);
          expect(
            Math.abs(
              currentMetrics[selector].height - lightMetrics[selector].height,
            ),
            `${nextTheme} ${selector} height shift`,
          ).toBeLessThanOrEqual(1);
        }
      }

      // And: mobile viewport (390x844) also renders without overlap
      await alice.page.setViewportSize({ width: 390, height: 844 });
      await ensureConversationListVisible(alice.page);
      await assertSidebarNonOverlap(alice.page, true);
    } else {
      // Mobile project: verify non-overlap on sidebar and theme stability on both sidebar and chat header
      await alice.page.setViewportSize({ width: 390, height: 844 });
      await ensureConversationListVisible(alice.page);
      await assertSidebarNonOverlap(alice.page, true);

      const sidebarSelectors = [
        '.app-shell',
        '.panel-title',
        '.local-identity',
      ] as const;
      await selectTheme(alice.page, 'light');
      const lightSidebarMetrics = await readLayoutMetrics(
        alice.page,
        sidebarSelectors,
      );

      for (const nextTheme of [
        'dark',
        'retro',
        'evangelion',
        'light',
      ] as const) {
        await selectTheme(alice.page, nextTheme);
        const currentMetrics = await readLayoutMetrics(
          alice.page,
          sidebarSelectors,
        );
        for (const selector of sidebarSelectors) {
          expect(
            Math.abs(
              currentMetrics[selector].top - lightSidebarMetrics[selector].top,
            ),
            `mobile ${nextTheme} ${selector} top shift`,
          ).toBeLessThanOrEqual(1);
          expect(
            Math.abs(
              currentMetrics[selector].height -
                lightSidebarMetrics[selector].height,
            ),
            `mobile ${nextTheme} ${selector} height shift`,
          ).toBeLessThanOrEqual(1);
        }
      }

      await alice.page
        .locator('#conversation-list')
        .getByRole('button', { name: /bob_geom, Online/ })
        .click();
      await settleLayout(alice.page);
      const lightHeaderMetrics = await readLayoutMetrics(alice.page, [
        '.app-shell',
        '.conversation-title',
      ]);

      for (const nextTheme of [
        'dark',
        'retro',
        'evangelion',
        'light',
      ] as const) {
        await ensureConversationListVisible(alice.page);
        await selectTheme(alice.page, nextTheme);
        await alice.page
          .locator('#conversation-list')
          .getByRole('button', { name: /bob_geom, Online/ })
          .click();
        await settleLayout(alice.page);
        const currentHeader = await readLayoutMetrics(alice.page, [
          '.app-shell',
          '.conversation-title',
        ]);
        for (const selector of ['.app-shell', '.conversation-title'] as const) {
          expect(
            Math.abs(
              currentHeader[selector].top - lightHeaderMetrics[selector].top,
            ),
            `mobile chat ${nextTheme} ${selector} top shift`,
          ).toBeLessThanOrEqual(1);
          expect(
            Math.abs(
              currentHeader[selector].height -
                lightHeaderMetrics[selector].height,
            ),
            `mobile chat ${nextTheme} ${selector} height shift`,
          ).toBeLessThanOrEqual(1);
        }
      }
    }

    await closePersonas(alice, bob);
  });

  test('la scansione del QR generato da un altro dispositivo richiede conferma prima di collegarlo', async ({
    browser,
    page,
  }) => {
    // Given il QR mostrato dal nuovo dispositivo e la fotocamera puntata su di esso
    const alice = await createPersona(browser, 'alice_qr');
    try {
      await page.goto('/');
      await page.getByRole('tab', { name: 'Aggiungi dispositivo' }).click();
      await page.getByLabel(/Tacitus ID \(o link\)/i).fill(alice.tacitusId);
      await page.getByLabel(/Nome di questo dispositivo/i).fill('Tablet QR');
      await page.getByRole('button', { name: 'Genera codice' }).click();
      const qr = await page
        .getByRole('img', { name: 'QR codice di collegamento dispositivo' })
        .screenshot();
      const codice = await page.getByTestId('login-pairing-code').innerText();
      await alice.page.evaluate(async png => {
        const immagine = new Image();
        immagine.src = 'data:image/png;base64,' + png;
        await immagine.decode();
        const getUserMedia = async () => {
          const canvas = document.createElement('canvas');
          canvas.width = canvas.height = 640;
          const video = canvas.captureStream(10);
          const ctx = canvas.getContext('2d')!;
          ctx.fillStyle = 'white';
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          const fotogrammi = setInterval(() => {
            if (!video.active) return clearInterval(fotogrammi);
            ctx.drawImage(immagine, 64, 64, 512, 512);
          }, 100);
          return video;
        };
        Object.defineProperty(navigator, 'mediaDevices', {
          value: { getUserMedia },
        });
      }, qr.toString('base64'));

      // When Alice scansiona il QR in Dispositivi
      await alice.page.getByLabel('Impostazioni', { exact: true }).click();
      await alice.page
        .getByRole('button', { name: 'Dispositivi', exact: true })
        .click();
      const scansione = alice.page.getByRole('button', {
        name: 'Scansiona codice QR',
      });
      await expect(scansione).toBeVisible();
      await scansione.click();

      // Then la scansione compila il campo e Alice deve confermare il collegamento
      await expect(
        alice.page.getByLabel('Codice dispositivo', { exact: true }),
      ).toHaveValue(codice);
      await expect(alice.page.getByRole('status')).toContainText('Tablet QR');
      const rimuovi = alice.page.getByRole('button', {
        name: 'Rimuovi Tablet QR',
      });
      await expect(rimuovi).toBeHidden();
      await alice.page
        .getByRole('button', { name: 'Aggiungi dispositivo', exact: true })
        .click();
      await expect(rimuovi).toBeVisible();
      await expect(page.locator('footer.local-identity')).toHaveAttribute(
        'data-connection',
        'online',
        { timeout: 15_000 },
      );
      expect(await readTacitusId(page)).toBe(alice.tacitusId);
    } finally {
      await closePersonas(alice);
    }
  });

  test('multi-device paritario: Device B invia e riceve 1:1 e Gruppo con Device A chiuso, poi Device A converge alla riapertura', async ({
    browser,
  }) => {
    test.setTimeout(120_000);

    // Given: Device A (Alice) e Bob stabiliscono chat 1:1 e gruppo condiviso
    const deviceA = await createPersona(browser, 'alice_peer');
    const bob = await createPersona(browser, 'bob_peer');
    await matchContacts(deviceA, bob);

    await deviceA.page
      .locator('#conversation-list')
      .getByRole('button', { name: /bob_peer/ })
      .click();
    await deviceA.page
      .getByLabel('Messaggio', { exact: true })
      .fill('ciao iniziale da A');
    await deviceA.page
      .getByRole('button', { name: 'Invia', exact: true })
      .click();

    await bob.page
      .locator('#conversation-list')
      .getByRole('button', { name: /alice_peer/ })
      .click();
    await expect(
      bob.page.getByText('ciao iniziale da A', { exact: true }),
    ).toBeVisible({ timeout: 15_000 });

    await ensureConversationListVisible(deviceA.page);
    await deviceA.page
      .getByRole('button', { name: 'Crea gruppo', exact: true })
      .click();
    await deviceA.page.getByLabel('Nome del gruppo').fill('Gruppo Paritario');
    await deviceA.page.getByRole('checkbox', { name: 'bob_peer' }).check();
    await deviceA.page
      .getByRole('dialog')
      .getByRole('button', { name: 'Crea gruppo' })
      .click();

    await ensureConversationListVisible(bob.page);
    const bobInvite = bob.page.locator('.group-invite', {
      hasText: 'Gruppo Paritario',
    });
    await expect(bobInvite).toBeVisible({ timeout: 15_000 });
    await bobInvite.getByRole('button', { name: 'Accetta' }).click();
    await openGroupIfClosed(bob.page, 'Gruppo Paritario');
    await expect(
      deviceA.page.locator('.conversation-title').getByText('2 online'),
    ).toBeVisible({ timeout: 15_000 });
    await deviceA.page
      .getByLabel('Messaggio', { exact: true })
      .fill('gruppo iniziale da A');
    await deviceA.page
      .getByRole('button', { name: 'Invia', exact: true })
      .click();
    await expect(
      bob.page.getByText('gruppo iniziale da A', { exact: true }),
    ).toBeVisible({ timeout: 15_000 });

    // When: Device B si abbina sullo stesso Tacitus ID via key_bundle v2
    const { viewport, isMobile, hasTouch, deviceScaleFactor, userAgent } =
      test.info().project.use;
    const contextB = await browser.newContext({
      viewport,
      isMobile,
      hasTouch,
      deviceScaleFactor,
      userAgent,
    });
    const pageB = await contextB.newPage();
    await pageB.goto('/');
    await pageB.getByRole('tab', { name: 'Aggiungi dispositivo' }).click();
    await pageB.getByLabel(/Tacitus ID \(o link\)/i).fill(deviceA.tacitusId);
    await pageB.getByLabel(/Nome di questo dispositivo/i).fill('Device B');
    await pageB
      .getByRole('button', { name: 'Genera codice', exact: true })
      .click();
    const pairingCode = await pageB
      .getByTestId('login-pairing-code')
      .innerText();
    expect(pairingCode).toMatch(/^tacitus-pair:\/\/v3\//);

    await ensureConversationListVisible(deviceA.page);
    await deviceA.page.getByLabel('Impostazioni', { exact: true }).click();
    await deviceA.page
      .getByRole('button', { name: 'Dispositivi', exact: true })
      .click();
    await expect(deviceA.page.getByRole('dialog')).not.toContainText(
      /principale|secondario/i,
    );
    await deviceA.page
      .getByLabel('Codice dispositivo', { exact: true })
      .fill(pairingCode);
    await deviceA.page
      .getByRole('button', { name: 'Aggiungi dispositivo', exact: true })
      .click();
    await expect(
      deviceA.page.getByText('Device B', { exact: true }),
    ).toBeVisible({ timeout: 10_000 });
    await deviceA.page.keyboard.press('Escape');

    const connectNowBtn = pageB.getByRole('button', {
      name: 'Connetti ora',
      exact: true,
    });
    if (await connectNowBtn.isVisible().catch(() => false)) {
      await connectNowBtn.click().catch(() => undefined);
    }

    await expect(pageB.locator('footer.local-identity')).toHaveAttribute(
      'data-connection',
      'online',
      { timeout: 15_000 },
    );

    // Then: Device B riceve in background chat 1:1 e gruppo senza errori "principale"
    await pageB
      .locator('#conversation-list')
      .getByRole('button', { name: /bob_peer/ })
      .click();
    await expect(
      pageB.getByText('ciao iniziale da A', { exact: true }),
    ).toBeVisible({ timeout: 15_000 });

    await ensureConversationListVisible(pageB);
    await pageB
      .locator('#conversation-list')
      .getByRole('button', { name: /^Gruppo Paritario,/ })
      .click();
    await expect(
      pageB.getByText('gruppo iniziale da A', { exact: true }),
    ).toBeVisible({ timeout: 15_000 });

    // Background sync while both are open
    await pageB
      .getByLabel('Messaggio', { exact: true })
      .fill('sync dal vivo B->A');
    await pageB.getByRole('button', { name: 'Invia', exact: true }).click();
    await deviceA.page
      .locator('#conversation-list')
      .getByRole('button', { name: /^Gruppo Paritario,/ })
      .click();
    await expect(
      deviceA.page.getByText('sync dal vivo B->A', { exact: true }),
    ).toBeVisible({ timeout: 15_000 });

    // When: Device A viene chiuso completamente!
    await deviceA.page.close();

    // Then: Device B continua a inviare e ricevere 1:1 e Gruppo in totale autonomia, senza blocchi né errori "principale"
    await ensureConversationListVisible(pageB);
    await pageB
      .locator('#conversation-list')
      .getByRole('button', { name: /bob_peer, Online/ })
      .click();
    await pageB
      .getByLabel('Messaggio', { exact: true })
      .fill('messaggio 1a1 con A chiuso');
    await pageB.getByRole('button', { name: 'Invia', exact: true }).click();
    await expect(pageB.getByRole('alert')).toHaveCount(0);

    await ensureConversationListVisible(bob.page);
    await bob.page
      .locator('#conversation-list')
      .getByRole('button', { name: /alice_peer/ })
      .click();
    await expect(
      bob.page.getByText('messaggio 1a1 con A chiuso', { exact: true }),
    ).toBeVisible({ timeout: 15_000 });
    await bob.page
      .getByLabel('Messaggio', { exact: true })
      .fill('risposta Bob solo a B');
    await bob.page.getByRole('button', { name: 'Invia', exact: true }).click();
    await expect(
      pageB.getByText('risposta Bob solo a B', { exact: true }),
    ).toBeVisible({ timeout: 15_000 });

    await ensureConversationListVisible(pageB);
    await pageB
      .locator('#conversation-list')
      .getByRole('button', { name: /^Gruppo Paritario,/ })
      .click();
    await expect(
      pageB.locator('.conversation-title').getByText('2 online'),
    ).toBeVisible({ timeout: 15_000 });
    await pageB
      .getByLabel('Messaggio', { exact: true })
      .fill('gruppo da B con A chiuso');
    await pageB.getByRole('button', { name: 'Invia', exact: true }).click();
    await expect(pageB.getByRole('alert')).toHaveCount(0);

    await ensureConversationListVisible(bob.page);
    await openGroupIfClosed(bob.page, 'Gruppo Paritario');
    await expect(
      bob.page.getByText('gruppo da B con A chiuso', { exact: true }),
    ).toBeVisible({ timeout: 15_000 });
    await bob.page
      .getByLabel('Messaggio', { exact: true })
      .fill('risposta gruppo Bob con A chiuso');
    await bob.page.getByRole('button', { name: 'Invia', exact: true }).click();
    await expect(
      pageB.getByText('risposta gruppo Bob con A chiuso', { exact: true }),
    ).toBeVisible({ timeout: 15_000 });

    // When: Device A viene riaperto
    const reopenedA = await deviceA.context.newPage();
    await reopenedA.goto('/');
    await expect(reopenedA.locator('footer.local-identity')).toHaveAttribute(
      'data-connection',
      'online',
      { timeout: 15_000 },
    );

    // Then: Device A converge in background su entrambi gli storici 1:1 e Gruppo
    await reopenedA
      .locator('#conversation-list')
      .getByRole('button', { name: /bob_peer/ })
      .click();
    await expect(
      reopenedA.getByText('messaggio 1a1 con A chiuso', { exact: true }),
    ).toBeVisible({ timeout: 20_000 });
    await expect(
      reopenedA.getByText('risposta Bob solo a B', { exact: true }),
    ).toBeVisible({ timeout: 20_000 });

    await ensureConversationListVisible(reopenedA);
    await reopenedA
      .locator('#conversation-list')
      .getByRole('button', { name: /^Gruppo Paritario,/ })
      .click();
    await expect(
      reopenedA.getByText('gruppo da B con A chiuso', { exact: true }),
    ).toBeVisible({ timeout: 20_000 });
    await expect(
      reopenedA.getByText('risposta gruppo Bob con A chiuso', { exact: true }),
    ).toBeVisible({ timeout: 20_000 });

    await contextB.close();
    await closePersonas(deviceA, bob);
  });

  test('nickname mutabile: aggiornamento in Impostazioni propaga subito a contatti 1:1, gruppo e messaggi successivi', async ({
    browser,
  }) => {
    test.setTimeout(90_000);

    // Given: Alice e Bob stabiliscono contatto 1:1 e gruppo condiviso
    const alice = await createPersona(browser, 'alice_orig');
    const bob = await createPersona(browser, 'bob_nick');
    await matchContacts(alice, bob);

    await alice.page
      .getByRole('button', { name: 'Crea gruppo', exact: true })
      .click();
    await alice.page.getByLabel('Nome del gruppo').fill('Gruppo Nickname');
    await alice.page.getByRole('checkbox', { name: 'bob_nick' }).check();
    await alice.page
      .getByRole('dialog')
      .getByRole('button', { name: 'Crea gruppo' })
      .click();

    const bobInvite = bob.page.locator('.group-invite', {
      hasText: 'Gruppo Nickname',
    });
    await expect(bobInvite).toBeVisible({ timeout: 15_000 });
    await bobInvite.getByRole('button', { name: 'Accetta' }).click();
    await openGroupIfClosed(bob.page, 'Gruppo Nickname');
    await expect(
      bob.page.locator('.conversation-title').getByText('2 online'),
    ).toBeVisible({ timeout: 15_000 });

    await alice.page
      .getByLabel('Messaggio', { exact: true })
      .fill('prima del cambio nome');
    await alice.page
      .getByRole('button', { name: 'Invia', exact: true })
      .click();
    await expect(
      bob.page.getByText('prima del cambio nome', { exact: true }),
    ).toBeVisible({ timeout: 15_000 });

    // Also keep Bob viewing Alice's 1:1 chat first to check live header + sidebar update
    await ensureConversationListVisible(bob.page);
    await bob.page
      .locator('#conversation-list')
      .getByRole('button', { name: /alice_orig/ })
      .click();

    // When: Alice cambia nickname in Impostazioni -> Cambia nickname
    await ensureConversationListVisible(alice.page);
    await alice.page.getByLabel('Impostazioni', { exact: true }).click();
    await alice.page
      .getByRole('button', { name: 'Cambia nickname', exact: true })
      .click();
    const nicknameDialog = alice.page.getByRole('dialog', {
      name: 'Cambia nickname',
    });
    await expect(nicknameDialog).toBeVisible();
    await nicknameDialog
      .getByLabel('Nuovo nickname', { exact: true })
      .fill('alice_nuova');
    await nicknameDialog
      .getByRole('button', { name: 'Salva', exact: true })
      .click();
    await expect(nicknameDialog).toHaveCount(0);

    // Then: identità locale di Alice aggiornata subito con lo stesso Tacitus ID
    await expect(alice.page.locator('.identity-summary strong')).toHaveText(
      'alice_nuova',
    );
    expect(await readTacitusId(alice.page)).toBe(alice.tacitusId);

    // And: Bob online vede subito alice_nuova nella header 1:1 e nella sidebar
    await expect(
      bob.page
        .locator('.conversation-title')
        .getByRole('button', { name: 'alice_nuova', exact: true }),
    ).toBeVisible({ timeout: 15_000 });
    await ensureConversationListVisible(bob.page);
    await expect(
      bob.page
        .locator('#conversation-list')
        .getByRole('button', { name: /alice_nuova, Online/ }),
    ).toBeVisible({ timeout: 15_000 });
    await expect(
      bob.page
        .locator('#conversation-list')
        .getByRole('button', { name: /alice_orig/ }),
    ).toHaveCount(0);

    // And: Bob vede alice_nuova anche dentro il gruppo condiviso (mittente + impostazioni gruppo)
    await bob.page
      .locator('#conversation-list')
      .getByRole('button', { name: /^Gruppo Nickname,/ })
      .click();
    await expect(
      bob.page.locator('.group-message-sender', { hasText: 'alice_nuova' }),
    ).toBeVisible({ timeout: 15_000 });
    await bob.page
      .getByRole('button', { name: 'Impostazioni del gruppo', exact: true })
      .click();
    const bobGroupDialog = bob.page.getByRole('dialog', {
      name: 'Impostazioni del gruppo',
    });
    await expect(bobGroupDialog).toContainText('alice_nuova');
    await expect(bobGroupDialog).not.toContainText('alice_orig');
    await bobGroupDialog.getByRole('button', { name: 'Chiudi' }).last().click();

    // And: messaggi cifrati 1:1 e di gruppo continuano a funzionare dopo il cambio nickname
    await ensureConversationListVisible(alice.page);
    await alice.page
      .locator('#conversation-list')
      .getByRole('button', { name: /bob_nick/ })
      .click();
    await alice.page
      .getByLabel('Messaggio', { exact: true })
      .fill('1a1 dopo cambio nickname');
    await alice.page
      .getByRole('button', { name: 'Invia', exact: true })
      .click();

    await ensureConversationListVisible(bob.page);
    await bob.page
      .locator('#conversation-list')
      .getByRole('button', { name: /alice_nuova/ })
      .click();
    await expect(
      bob.page.getByText('1a1 dopo cambio nickname', { exact: true }),
    ).toBeVisible({ timeout: 15_000 });

    await ensureConversationListVisible(alice.page);
    await alice.page
      .locator('#conversation-list')
      .getByRole('button', { name: /^Gruppo Nickname,/ })
      .click();
    await alice.page
      .getByLabel('Messaggio', { exact: true })
      .fill('gruppo dopo cambio nickname');
    await alice.page
      .getByRole('button', { name: 'Invia', exact: true })
      .click();

    await ensureConversationListVisible(bob.page);
    await bob.page
      .locator('#conversation-list')
      .getByRole('button', { name: /^Gruppo Nickname,/ })
      .click();
    await expect(
      bob.page.getByText('gruppo dopo cambio nickname', { exact: true }),
    ).toBeVisible({ timeout: 15_000 });

    await closePersonas(alice, bob);
  });

  test('unione da dispositivo con gruppi e contatti (anche senza messaggi) verso dispositivo nuovo vuoto: nessun crash al reload e richieste automatiche inviate', async ({
    browser,
  }) => {
    test.setTimeout(120_000);
    // Given: Laptop con 2 contatti (uno con messaggi, uno senza messaggi) e 1 gruppo; Telefono nuovo e vuoto
    const laptop = await createPersona(browser, 'daniele_lap');
    const toblavoro = await createPersona(browser, 'toblavoro_m');
    const erica = await createPersona(browser, 'erica_m');
    const phone = await createPersona(browser, 'daniele_ph');
    const phoneErrors: string[] = [];
    phone.page.on('pageerror', error => phoneErrors.push(error.message));

    await matchContacts(laptop, toblavoro);
    await matchContacts(laptop, erica);

    // Crea gruppo CUP su Laptop con toblavoro
    await ensureConversationListVisible(laptop.page);
    await laptop.page.getByRole('button', { name: 'Crea gruppo' }).click();
    await laptop.page.getByLabel('Nome del gruppo').fill('CUP');
    await laptop.page.getByRole('checkbox', { name: /toblavoro_m/ }).click();
    await laptop.page
      .getByRole('button', { name: 'Crea gruppo', exact: true })
      .click();
    await ensureConversationListVisible(toblavoro.page);
    await toblavoro.page
      .locator('.group-invite')
      .getByRole('button', { name: 'Accetta', exact: true })
      .click();
    await ensureConversationListVisible(laptop.page);
    await expect(
      laptop.page.locator('#conversation-list').getByRole('button', {
        name: /^CUP,/,
      }),
    ).toBeVisible({ timeout: 15_000 });

    // Invia un messaggio solo a toblavoro (erica resta con 0 messaggi!)
    await laptop.page
      .locator('#conversation-list')
      .getByRole('button', { name: /toblavoro_m, Online/ })
      .click();
    await laptop.page
      .getByLabel('Messaggio', { exact: true })
      .fill('messaggio pre-unione');
    await laptop.page
      .getByRole('button', { name: 'Invia', exact: true })
      .click();
    await expect(
      laptop.page.getByText('messaggio pre-unione', { exact: true }),
    ).toBeVisible();

    // When: Laptop passa al Tacitus ID del Telefono vuoto
    await ensureConversationListVisible(laptop.page);
    await laptop.page.getByLabel('Impostazioni', { exact: true }).click();
    await laptop.page
      .getByRole('button', { name: 'Dispositivi', exact: true })
      .click();
    await laptop.page.getByRole('tab', { name: 'Passa a un altro ID' }).click();
    await laptop.page
      .getByRole('textbox', { name: /Tacitus ID da mantenere/i })
      .fill(phone.tacitusId);
    await laptop.page
      .getByLabel(/Nome di questo dispositivo/i)
      .fill('Portatile');
    await laptop.page
      .getByRole('button', { name: 'Genera codice', exact: true })
      .click();
    const mergeCode = await laptop.page
      .getByTestId('merge-pairing-code')
      .innerText();

    await ensureConversationListVisible(phone.page);
    await phone.page.getByLabel('Impostazioni', { exact: true }).click();
    await phone.page
      .getByRole('button', { name: 'Dispositivi', exact: true })
      .click();
    await phone.page
      .getByLabel('Codice dispositivo', { exact: true })
      .fill(mergeCode);
    await phone.page
      .getByRole('button', { name: 'Aggiungi dispositivo', exact: true })
      .click();
    await expect(
      phone.page.getByText('Portatile', { exact: true }),
    ).toBeVisible({ timeout: 10_000 });
    await phone.page.keyboard.press('Escape');

    await expect(
      laptop.page.getByRole('dialog', { name: 'Dispositivi' }),
    ).toBeHidden({ timeout: 15_000 });

    // Then: Telefono mostra tutti i contatti (inclusa erica senza messaggi) e il gruppo senza crash, anche dopo reload
    await expect(
      phone.page.locator('#conversation-list').getByRole('button', {
        name: /toblavoro_m/,
      }),
    ).toBeVisible({ timeout: 15_000 });
    await expect(
      phone.page.locator('#conversation-list').getByRole('button', {
        name: /erica_m/,
      }),
    ).toBeVisible({ timeout: 15_000 });
    await expect(
      phone.page.locator('#conversation-list').getByRole('button', {
        name: /^CUP,/,
      }),
    ).toBeVisible({ timeout: 15_000 });
    await expect(
      phone.page.getByText('Tacitus non può essere visualizzato.'),
    ).toHaveCount(0);

    await phone.page.reload();
    await expect(
      phone.page.locator('#conversation-list').getByRole('button', {
        name: /erica_m/,
      }),
    ).toBeVisible({ timeout: 15_000 });
    await expect(
      phone.page.getByText('Tacitus non può essere visualizzato.'),
    ).toHaveCount(0);

    // And: entrambi i contatti migrati ricevono la richiesta automatica e accettandola tornano Online su entrambi i dispositivi
    await ensureConversationListVisible(toblavoro.page);
    const reqToblavoro = toblavoro.page
      .locator('.contact-request')
      .filter({ hasText: 'daniele_ph' });
    await expect(reqToblavoro).toBeVisible({ timeout: 15_000 });
    await ensureConversationListVisible(erica.page);
    await expect(
      erica.page.locator('.contact-request').filter({ hasText: 'daniele_ph' }),
    ).toBeVisible({ timeout: 15_000 });

    await reqToblavoro
      .getByRole('button', { name: 'Accetta', exact: true })
      .click();
    await expect(
      laptop.page.locator('#conversation-list').getByRole('button', {
        name: /toblavoro_m, Online/,
      }),
    ).toBeVisible({ timeout: 15_000 });
    await expect(
      phone.page.locator('#conversation-list').getByRole('button', {
        name: /toblavoro_m, Online/,
      }),
    ).toBeVisible({ timeout: 15_000 });

    await laptop.page
      .locator('#conversation-list')
      .getByRole('button', { name: /toblavoro_m, Online/ })
      .click();
    await expect(
      laptop.page.getByText('messaggio pre-unione', { exact: true }),
    ).toBeVisible();
    await laptop.page
      .getByLabel('Messaggio', { exact: true })
      .fill('funziona dopo unione');
    await laptop.page
      .getByRole('button', { name: 'Invia', exact: true })
      .click();
    await expect(
      toblavoro.page.locator('.conversation-title h2'),
    ).toContainText('daniele_ph', { timeout: 15_000 });
    await expect(
      toblavoro.page.getByText('funziona dopo unione', { exact: true }),
    ).toBeVisible({ timeout: 15_000 });
    expect(phoneErrors).toEqual([]);

    await closePersonas(laptop, phone, toblavoro, erica);
  });

  test('nickname locale contatto: visibile solo localmente con evidenziazione e originale tracciabile, persistente al reload, zero layout shift e ripristinabile', async ({
    browser,
  }, testInfo) => {
    test.setTimeout(120_000);

    // Given: Alice (alice_loc) e Bob (bob_orig) stabiliscono contatto 1:1 e gruppo condiviso con messaggi
    const alice = await createPersona(browser, 'alice_loc');
    const bob = await createPersona(browser, 'bob_orig');
    await matchContacts(alice, bob);

    await alice.page
      .getByRole('button', { name: 'Crea gruppo', exact: true })
      .click();
    await alice.page.getByLabel('Nome del gruppo').fill('Gruppo Alias');
    await alice.page.getByRole('checkbox', { name: 'bob_orig' }).check();
    await alice.page
      .getByRole('dialog')
      .getByRole('button', { name: 'Crea gruppo' })
      .click();

    const bobInvite = bob.page.locator('.group-invite', {
      hasText: 'Gruppo Alias',
    });
    await expect(bobInvite).toBeVisible({ timeout: 15_000 });
    await bobInvite.getByRole('button', { name: 'Accetta' }).click();
    await openGroupIfClosed(bob.page, 'Gruppo Alias');
    await expect(
      bob.page.locator('.conversation-title').getByText('2 online'),
    ).toBeVisible({ timeout: 15_000 });

    await bob.page
      .getByLabel('Messaggio', { exact: true })
      .fill('ciao dal gruppo');
    await bob.page.getByRole('button', { name: 'Invia', exact: true }).click();
    await openGroupIfClosed(alice.page, 'Gruppo Alias');
    await expect(
      alice.page.getByText('ciao dal gruppo', { exact: true }),
    ).toBeVisible({ timeout: 15_000 });

    await ensureConversationListVisible(bob.page);
    await bob.page
      .locator('#conversation-list')
      .getByRole('button', { name: /alice_loc, Online/ })
      .click();
    await bob.page.getByLabel('Messaggio', { exact: true }).fill('ciao 1a1');
    await bob.page.getByRole('button', { name: 'Invia', exact: true }).click();

    // When: Alice apre la chat 1:1 con Bob e imposta il nome locale "Marco Ufficio"
    await ensureConversationListVisible(alice.page);
    await alice.page
      .locator('#conversation-list')
      .getByRole('button', { name: /bob_orig, Online/ })
      .click();
    await expect(alice.page.getByText('ciao 1a1', { exact: true })).toBeVisible(
      { timeout: 15_000 },
    );

    await alice.page
      .getByRole('button', { name: 'Impostazioni del contatto', exact: true })
      .click();
    const contactDialog = alice.page.getByRole('dialog', {
      name: 'Impostazioni del contatto',
    });
    await expect(contactDialog).toBeVisible();
    await contactDialog
      .getByRole('button', { name: 'Imposta nome locale', exact: true })
      .click();
    await contactDialog
      .getByLabel('Nome locale', { exact: true })
      .fill('Marco Ufficio');
    await contactDialog
      .getByRole('button', { name: 'Salva', exact: true })
      .click();
    await contactDialog.getByRole('button', { name: 'Chiudi' }).last().click();
    await expect(contactDialog).toBeHidden();

    // Then: intestazione chat 1:1 di Alice mostra nome locale, icona e hint originale
    const header = alice.page.locator('.conversation-title');
    await expect(header).toContainText('Marco Ufficio');
    await expect(header.locator('.contact-renamed-icon')).toBeVisible();
    await expect(header).toContainText('originale: bob_orig');

    // And: sidebar mostra "Marco Ufficio" con icona e tooltip con originale; su desktop zero layout shift tra tutti i temi
    const renamedSidebarRow = alice.page
      .locator('#conversation-list button.contact')
      .filter({ hasText: 'Marco Ufficio' });

    if (!testInfo.project.use.isMobile) {
      await expect(renamedSidebarRow).toBeVisible();
      await expect(
        renamedSidebarRow.locator('.contact-renamed-icon'),
      ).toBeVisible();
      await expect(renamedSidebarRow).toHaveAttribute(
        'title',
        /originale: bob_orig/,
      );

      await alice.page.setViewportSize({ width: 1280, height: 800 });
      await selectTheme(alice.page, 'light');
      const lightHeaderMetrics = await readLayoutMetrics(alice.page, [
        '.conversation-title',
      ]);

      for (const nextTheme of [
        'dark',
        'retro',
        'evangelion',
        'light',
      ] as const) {
        await selectTheme(alice.page, nextTheme);
        const currentHeaderMetrics = await readLayoutMetrics(alice.page, [
          '.conversation-title',
        ]);
        expect(
          Math.abs(
            currentHeaderMetrics['.conversation-title'].height -
              lightHeaderMetrics['.conversation-title'].height,
          ),
          `${nextTheme} .conversation-title height shift with local nickname`,
        ).toBeLessThanOrEqual(1);
      }
    } else {
      await ensureConversationListVisible(alice.page);
      await expect(renamedSidebarRow).toBeVisible();
      await expect(
        renamedSidebarRow.locator('.contact-renamed-icon'),
      ).toBeVisible();
      await expect(renamedSidebarRow).toHaveAttribute(
        'title',
        /originale: bob_orig/,
      );
      await renamedSidebarRow.click();
    }

    // And: riaprendo Impostazioni del contatto resta visibile il nickname originale
    await alice.page
      .getByRole('button', { name: 'Impostazioni del contatto', exact: true })
      .click();
    await expect(contactDialog).toBeVisible();
    await expect(contactDialog).toContainText('Nickname originale: bob_orig');
    await contactDialog.getByRole('button', { name: 'Chiudi' }).last().click();
    await expect(contactDialog).toBeHidden();

    // And: nel gruppo condiviso il mittente mostra "Marco Ufficio" con icona di rinomina
    await ensureConversationListVisible(alice.page);
    await alice.page
      .locator('#conversation-list')
      .getByRole('button', { name: /^Gruppo Alias,/ })
      .click();
    await expect(
      alice.page.getByText('ciao dal gruppo', { exact: true }),
    ).toBeVisible();
    const groupSender = alice.page.locator('.group-message-sender', {
      hasText: 'Marco Ufficio',
    });
    await expect(groupSender).toBeVisible({ timeout: 15_000 });
    await expect(groupSender.locator('.contact-renamed-icon')).toBeVisible();

    // And: la ricerca globale trova la chat sia cercando l'originale (bob_orig) sia il nome locale (Marco Ufficio)
    await ensureConversationListVisible(alice.page);
    await alice.page
      .getByRole('button', { name: 'Cerca in tutte le chat', exact: true })
      .click();
    const globalSearch = alice.page.getByRole('search', {
      name: 'Ricerca globale',
    });
    const globalSearchInput = globalSearch.getByRole('searchbox', {
      name: 'Cerca in tutte le chat',
    });

    await globalSearchInput.fill('bob_orig');
    await expect(
      globalSearch
        .locator('.global-search-chat-row')
        .filter({ hasText: 'Marco Ufficio' }),
    ).toBeVisible();

    await globalSearchInput.fill('Marco Ufficio');
    await expect(
      globalSearch
        .locator('.global-search-chat-row')
        .filter({ hasText: 'Marco Ufficio' }),
    ).toBeVisible();

    await globalSearch
      .getByRole('button', { name: 'Chiudi ricerca globale', exact: true })
      .click();
    await expect(globalSearch).toHaveCount(0);

    // And: ricaricando la pagina di Alice il nome locale persiste dallo storage cifrato
    await alice.page.reload();
    await expect(alice.page.locator('footer.local-identity')).toHaveAttribute(
      'data-connection',
      'online',
      { timeout: 15_000 },
    );
    await expect(renamedSidebarRow).toBeVisible({ timeout: 15_000 });
    await expect(
      renamedSidebarRow.locator('.contact-renamed-icon'),
    ).toBeVisible();
    await expect(renamedSidebarRow).toHaveAttribute(
      'title',
      /originale: bob_orig/,
    );

    // And: isolamento stretto lato Bob — "Marco Ufficio" non compare mai sul dispositivo di Bob
    await expect(bob.page.locator('body')).not.toContainText('Marco Ufficio');
    await expect(bob.page.locator('.conversation-title')).toContainText(
      'alice_loc',
    );
    await ensureConversationListVisible(bob.page);
    await expect(bob.page.locator('.identity-summary strong')).toHaveText(
      'bob_orig',
    );
    await expect(
      bob.page
        .locator('#conversation-list button.contact')
        .filter({ hasText: 'alice_loc' }),
    ).toBeVisible();
    await expect(bob.page.locator('body')).not.toContainText('Marco Ufficio');

    // When: Alice ripristina il nickname originale da Impostazioni del contatto
    await renamedSidebarRow.click();
    await expect(header).toContainText('Marco Ufficio');
    await alice.page
      .getByRole('button', { name: 'Impostazioni del contatto', exact: true })
      .click();
    await expect(contactDialog).toBeVisible();
    await contactDialog
      .getByRole('button', { name: 'Modifica nome locale', exact: true })
      .click();
    await contactDialog
      .getByRole('button', { name: 'Ripristina originale', exact: true })
      .click();
    await contactDialog.getByRole('button', { name: 'Chiudi' }).last().click();
    await expect(contactDialog).toBeHidden();

    // Then: header e sidebar tornano a bob_orig senza icona né hint originale
    await expect(header).toContainText('bob_orig');
    await expect(header).not.toContainText('Marco Ufficio');
    await expect(header).not.toContainText('originale:');
    await expect(header.locator('.contact-renamed-icon')).toHaveCount(0);

    await ensureConversationListVisible(alice.page);
    const restoredSidebarRow = alice.page
      .locator('#conversation-list button.contact')
      .filter({ hasText: 'bob_orig' });
    await expect(restoredSidebarRow).toBeVisible();
    await expect(
      restoredSidebarRow.locator('.contact-renamed-icon'),
    ).toHaveCount(0);
    const restoredTitle = await restoredSidebarRow.getAttribute('title');
    expect(restoredTitle ?? '').not.toContain('originale:');
    await expect(renamedSidebarRow).toHaveCount(0);

    await closePersonas(alice, bob);
  });
});
