import { openCategory, readTacitusId } from './settingsNavigation.js';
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
  nickname: string;
  page: Page;
  tacitusId: string;
};

type ContactRowMetrics = Record<string, { top: number; height: number }>;

const THEMES: readonly Theme[] = ['light', 'dark', 'retro', 'evangelion'];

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

const closePersonas = async (...personas: Persona[]): Promise<void> => {
  await Promise.all(personas.map(persona => persona.context.close()));
};

const ensureConversationListVisible = async (page: Page): Promise<void> => {
  const back = page.getByRole('button', { name: 'Torna alle conversazioni' });
  if (await back.isVisible()) {
    await back.click();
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

const matchContacts = async (alice: Persona, peer: Persona): Promise<void> => {
  await addContact(alice.page, peer.tacitusId);
  await addContact(peer.page, alice.tacitusId);
  await expect(
    alice.page
      .locator('#conversation-list')
      .getByRole('button', { name: new RegExp(`${peer.nickname}, Online`) }),
  ).toBeVisible({ timeout: 15_000 });
  await expect(
    peer.page
      .locator('#conversation-list')
      .getByRole('button', { name: new RegExp(`${alice.nickname}, Online`) }),
  ).toBeVisible({ timeout: 15_000 });
};

const settleLayout = async (page: Page): Promise<void> => {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise<void>(resolve =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );
  });
};

const selectTheme = async (page: Page, theme: Theme): Promise<void> => {
  await ensureConversationListVisible(page);
  await openCategory(page, 'Aspetto e chat');
  await page.getByLabel('Tema').selectOption(theme);
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
  await page.keyboard.press('Escape');
  await settleLayout(page);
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
};

const sendMessage = async (page: Page, text: string): Promise<void> => {
  await page.getByLabel('Messaggio', { exact: true }).fill(text);
  await page.getByRole('button', { name: 'Invia', exact: true }).click();
  await expect(page.getByText(text, { exact: true })).toBeVisible({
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
  await creator.page.getByLabel('Nome del gruppo').fill(groupName);
  for (const member of members) {
    await creator.page
      .getByRole('checkbox', { name: member.nickname, exact: true })
      .check();
  }
  await creator.page
    .getByRole('dialog')
    .getByRole('button', { name: 'Crea gruppo' })
    .click();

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

const setLocalNickname = async (
  page: Page,
  originalNickname: string,
  localNickname: string,
): Promise<void> => {
  await openChatRow(page, originalNickname);
  await page
    .getByRole('button', { name: 'Impostazioni del contatto', exact: true })
    .click();
  const dialog = page.getByRole('dialog', {
    name: 'Impostazioni del contatto',
  });
  await expect(dialog).toBeVisible();
  await dialog
    .getByRole('button', { name: 'Imposta nome locale', exact: true })
    .click();
  await dialog.getByLabel('Nome locale', { exact: true }).fill(localNickname);
  await dialog.getByRole('button', { name: 'Salva', exact: true }).click();
  await dialog.getByRole('button', { name: 'Chiudi' }).last().click();
  await expect(dialog).toBeHidden();
};

const readChatListOrder = async (
  page: Page,
): Promise<{ pinned: string[]; unpinned: string[]; all: string[] }> => {
  await ensureConversationListVisible(page);
  return page.evaluate(() => {
    const extractNames = (elements: NodeListOf<HTMLElement>): string[] =>
      Array.from(elements).map(el => {
        const title = el.querySelector<HTMLElement>(
          '.contact-name-title, .group-row-title',
        );
        return (title?.textContent ?? '').trim();
      });

    const pinned = extractNames(
      document.querySelectorAll<HTMLElement>(
        '#conversation-list .pinned-chat-list .pinned-chat-item [data-chat-row]',
      ),
    );
    const unpinned = extractNames(
      document.querySelectorAll<HTMLElement>(
        '#conversation-list > [data-chat-row]',
      ),
    );
    const all = extractNames(
      document.querySelectorAll<HTMLElement>(
        '#conversation-list [data-chat-row]',
      ),
    );
    return { pinned, unpinned, all };
  });
};

const readTranslateY = async (locator: Locator): Promise<number> =>
  locator.evaluate(element => {
    const transform = getComputedStyle(element).transform;
    if (!transform || transform === 'none') return 0;
    const matrix2d = transform.match(/^matrix\(([^)]+)\)$/);
    if (matrix2d) {
      const values = matrix2d[1].split(',').map(part => Number(part.trim()));
      return Number.isFinite(values[5]) ? values[5] : 0;
    }
    const matrix3d = transform.match(/^matrix3d\(([^)]+)\)$/);
    if (matrix3d) {
      const values = matrix3d[1].split(',').map(part => Number(part.trim()));
      return Number.isFinite(values[13]) ? values[13] : 0;
    }
    return 0;
  });

const readContactRowMetrics = async (page: Page): Promise<ContactRowMetrics> =>
  page.evaluate(() => {
    const rows = document.querySelectorAll<HTMLElement>(
      '#conversation-list [data-chat-row]',
    );
    const metrics: ContactRowMetrics = {};
    for (const row of Array.from(rows)) {
      const key = row.getAttribute('data-chat-row');
      if (!key) continue;
      const rect = row.getBoundingClientRect();
      metrics[key] = { top: rect.top, height: rect.height };
    }
    return metrics;
  });

const waitForIndexedDbFlush = async (page: Page): Promise<void> => {
  await expect(
    page.locator('.pinned-chat-item[data-settling="true"]'),
  ).toHaveCount(0);
  await page.evaluate(
    () =>
      new Promise<void>(resolve => {
        setTimeout(resolve, 250);
      }),
  );
};

const dragPinnedItemZeroPastOne = async (
  page: Page,
  isMobile: boolean,
): Promise<void> => {
  const pinnedItems = page.locator('.pinned-chat-list .pinned-chat-item');
  const firstItem = pinnedItems.nth(0);
  const secondItem = pinnedItems.nth(1);
  await expect(firstItem).toBeVisible();
  await expect(secondItem).toBeVisible();

  const secondBox = await secondItem.boundingBox();
  if (!secondBox) {
    throw new Error('Missing bounding box for second pinned item');
  }
  const targetY = secondBox.y + secondBox.height * 0.8;

  if (!isMobile) {
    const firstBox = await firstItem.boundingBox();
    if (!firstBox) {
      throw new Error('Missing bounding box for first pinned item');
    }
    const startX = firstBox.x + firstBox.width / 2;
    const startY = firstBox.y + firstBox.height / 2;

    await page.mouse.move(startX, startY);
    await page.mouse.down();
    await page.mouse.move(startX, targetY, { steps: 12 });

    await expect(firstItem).toHaveAttribute('data-dragging', 'true');
    await expect
      .poll(async () => {
        const transform = await secondItem.evaluate(
          el => getComputedStyle(el).transform,
        );
        const ty = await readTranslateY(secondItem);
        return transform.startsWith('matrix') && Math.abs(ty) > 1;
      })
      .toBe(true);

    await page.mouse.up();
    return;
  }

  const handle = firstItem.locator('.pinned-drag-handle');
  await expect(handle).toBeVisible();
  const handleBox = await handle.boundingBox();
  if (!handleBox) {
    throw new Error('Missing bounding box for mobile pinned drag handle');
  }
  const startX = handleBox.x + handleBox.width / 2;
  const startY = handleBox.y + handleBox.height / 2;

  const cdp = await page.context().newCDPSession(page);
  try {
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [{ x: startX, y: startY, id: 1 }],
    });

    const steps = 12;
    for (let step = 1; step <= steps; step += 1) {
      const y = startY + ((targetY - startY) * step) / steps;
      await cdp.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: [{ x: startX, y, id: 1 }],
      });
      await page.evaluate(
        () =>
          new Promise<void>(resolve => requestAnimationFrame(() => resolve())),
      );
    }

    await expect(firstItem).toHaveAttribute('data-dragging', 'true');
    await expect
      .poll(async () => {
        const transform = await secondItem.evaluate(
          el => getComputedStyle(el).transform,
        );
        const ty = await readTranslateY(secondItem);
        return transform.startsWith('matrix') && Math.abs(ty) > 1;
      })
      .toBe(true);

    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchEnd',
      touchPoints: [],
    });
  } finally {
    await cdp.detach();
  }
};

test.describe('Tacitus — Impostazioni gruppo, ordinamento cronologico e chat fissate', () => {
  test('regressione Impostazioni del gruppo: 5 membri rinominati (3 righe) senza overlap e con scroll su tutti i 4 temi', async ({
    browser,
  }) => {
    test.setTimeout(150_000);

    // Given: Alice crea un gruppo con 5 contatti e assegna a ciascuno un nome locale
    // così ogni riga in Impostazioni del gruppo mostra 3 righe (nome locale + originale + stato + Rimuovi)
    const memberSpecs = [
      { nickname: 'membro_uno', localName: 'Alessandro Rossi' },
      { nickname: 'membro_due', localName: 'Beatrice Conti' },
      { nickname: 'membro_tre', localName: 'Cristiano Ferri' },
      { nickname: 'membro_qua', localName: 'Debora Galli' },
      { nickname: 'membro_cin', localName: 'Edoardo Moretti' },
    ] as const;

    const [alice, ...members] = await Promise.all([
      createPersona(browser, 'alice_grp'),
      ...memberSpecs.map(spec => createPersona(browser, spec.nickname)),
    ]);

    try {
      for (const member of members) {
        await matchContacts(alice, member);
      }

      await createGroupWithMembers(alice, 'Gruppo Membri', members);

      for (const spec of memberSpecs) {
        await setLocalNickname(alice.page, spec.nickname, spec.localName);
      }

      // When: Alice ispeziona Impostazioni del gruppo su ciascuno dei 4 temi (light, dark, retro, evangelion)
      for (const theme of THEMES) {
        await selectTheme(alice.page, theme);
        await openChatRow(alice.page, 'Gruppo Membri');
        await alice.page
          .getByRole('button', {
            name: 'Impostazioni del gruppo',
            exact: true,
          })
          .click();

        const groupDialog = alice.page.getByRole('dialog', {
          name: 'Impostazioni del gruppo',
        });
        await expect(groupDialog).toBeVisible();
        await expect(
          groupDialog.getByRole('tab', { name: 'Aggiunti (5)' }),
        ).toBeVisible({ timeout: 15_000 });

        const memberList = groupDialog.locator(
          '[role="tabpanel"].group-member-list',
        );
        await expect(memberList.locator('.group-member-row')).toHaveCount(5);
        await expect(memberList.locator('.group-member-original')).toHaveCount(
          5,
        );
        await expect(
          memberList.locator('.group-member-row .contact-state'),
        ).toHaveCount(5);
        await expect(
          memberList.getByRole('button', { name: /^Rimuovi / }),
        ).toHaveCount(5);

        await settleLayout(alice.page);

        // Then: la lista scrolla correttamente, zero overlap verticale tra righe consecutive
        // e ogni .group-member-meta resta interamente dentro la propria .group-member-row
        const geometry = await memberList.evaluate(listEl => {
          const rows = Array.from(
            listEl.querySelectorAll<HTMLElement>('.group-member-row'),
          );
          const rowBoxes = rows.map(row => {
            const rowRect = row.getBoundingClientRect();
            const meta = row.querySelector<HTMLElement>('.group-member-meta');
            const metaRect = meta?.getBoundingClientRect();
            return {
              label:
                row.querySelector('.group-member-name strong')?.textContent ??
                '',
              top: rowRect.top,
              bottom: rowRect.bottom,
              metaTop: metaRect?.top ?? Number.NaN,
              metaBottom: metaRect?.bottom ?? Number.NaN,
            };
          });

          const overlaps: string[] = [];
          for (let i = 0; i < rowBoxes.length - 1; i += 1) {
            const current = rowBoxes[i];
            const next = rowBoxes[i + 1];
            if (current.bottom > next.top + 0.5) {
              overlaps.push(
                `Row ${i} (${current.label}) bottom=${current.bottom.toFixed(2)} > Row ${i + 1} (${next.label}) top=${next.top.toFixed(2)}`,
              );
            }
          }

          const metaOutOfBounds: string[] = [];
          for (let i = 0; i < rowBoxes.length; i += 1) {
            const row = rowBoxes[i];
            if (
              !Number.isFinite(row.metaTop) ||
              !Number.isFinite(row.metaBottom) ||
              row.metaTop < row.top ||
              row.metaBottom > row.bottom + 0.5
            ) {
              metaOutOfBounds.push(
                `Row ${i} (${row.label}) meta=[${row.metaTop.toFixed(2)}, ${row.metaBottom.toFixed(2)}] outside row=[${row.top.toFixed(2)}, ${row.bottom.toFixed(2)}]`,
              );
            }
          }

          return {
            rowCount: rowBoxes.length,
            scrollHeight: listEl.scrollHeight,
            clientHeight: listEl.clientHeight,
            overlaps,
            metaOutOfBounds,
          };
        });

        expect(geometry.rowCount, `${theme} member rows`).toBe(5);
        expect(
          geometry.scrollHeight,
          `${theme} .group-member-list must overflow vertically and scroll`,
        ).toBeGreaterThan(geometry.clientHeight);
        expect(geometry.overlaps, `${theme} vertical row overlaps`).toEqual([]);
        expect(
          geometry.metaOutOfBounds,
          `${theme} .group-member-meta containment`,
        ).toEqual([]);

        const viewport = alice.page.viewportSize()!;
        for (const height of [viewport.height, 600]) {
          await alice.page.setViewportSize({ ...viewport, height });
          await settleLayout(alice.page);
          // The list alone should scroll. Its controls stay fixed inside the panel.
          const tab = groupDialog.getByRole('tab', { name: 'Aggiunti (5)' });
          const top = await tab.evaluate(el => el.getBoundingClientRect().top);
          expect(
            await groupDialog.evaluate(el => el.scrollHeight - el.clientHeight),
          ).toBeLessThanOrEqual(1);
          const remove = memberList.getByRole('button', { name: /^Rimuovi / });
          await remove.last().scrollIntoViewIfNeeded();
          await expect(remove.last()).toBeInViewport({ ratio: 1 });
          expect(await memberList.evaluate(el => el.scrollTop)).toBeGreaterThan(
            0,
          );
          await expect(tab).toBeInViewport({ ratio: 1 });
          expect(
            await tab.evaluate(el => el.getBoundingClientRect().top),
          ).toBeCloseTo(top, 1);
          await remove.first().scrollIntoViewIfNeeded();
          await expect(remove.first()).toBeInViewport({ ratio: 1 });
        }
        await alice.page.setViewportSize(viewport);
        await settleLayout(alice.page);

        await groupDialog
          .getByRole('button', { name: 'Chiudi' })
          .last()
          .click();
        await expect(groupDialog).toBeHidden();
      }
    } finally {
      await closePersonas(alice, ...members);
    }
  });

  test('ordinamento cronologico unificato (contatti 1:1 e gruppi) su messaggi inviati/ricevuti e persistenza al reload', async ({
    browser,
  }) => {
    test.setTimeout(120_000);

    // Given: Alice è connessa con Bob, Carol e un gruppo condiviso con Bob
    const [alice, bob, carol] = await Promise.all([
      createPersona(browser, 'alice_ord'),
      createPersona(browser, 'bob_ord'),
      createPersona(browser, 'carol_ord'),
    ]);

    try {
      await matchContacts(alice, bob);
      await matchContacts(alice, carol);
      await createGroupWithMembers(alice, 'Gruppo Ordine', [bob]);

      // When: Alice invia un messaggio a Bob
      await openChatRow(alice.page, 'bob_ord');
      await sendMessage(alice.page, 'messaggio uno per bob');

      // Then: Bob sale in cima alle chat recenti non fissate
      await expect
        .poll(async () => (await readChatListOrder(alice.page)).unpinned[0])
        .toBe('bob_ord');

      // When: Alice invia un messaggio nel Gruppo Ordine
      await openChatRow(alice.page, 'Gruppo Ordine');
      await sendMessage(alice.page, 'messaggio due nel gruppo');

      // Then: Gruppo Ordine sale sopra Bob
      await expect
        .poll(async () =>
          (await readChatListOrder(alice.page)).unpinned.slice(0, 2),
        )
        .toEqual(['Gruppo Ordine', 'bob_ord']);

      // When: Carol invia un messaggio ad Alice (messaggio ricevuto)
      await openChatRow(carol.page, 'alice_ord');
      await sendMessage(carol.page, 'messaggio tre ricevuto da carol');

      // Then: Carol sale automaticamente in cima sopra Gruppo Ordine e Bob
      await expect
        .poll(async () => (await readChatListOrder(alice.page)).unpinned, {
          timeout: 15_000,
        })
        .toEqual(['carol_ord', 'Gruppo Ordine', 'bob_ord']);

      // When: Alice ricarica la pagina
      await waitForIndexedDbFlush(alice.page);
      await alice.page.reload();
      await expect(alice.page.locator('footer.local-identity')).toHaveAttribute(
        'data-connection',
        'online',
        { timeout: 15_000 },
      );

      // Then: l'esatto ordine cronologico (Carol, Gruppo Ordine, Bob) è preservato al reload
      await expect
        .poll(async () => (await readChatListOrder(alice.page)).unpinned, {
          timeout: 15_000,
        })
        .toEqual(['carol_ord', 'Gruppo Ordine', 'bob_ord']);
    } finally {
      await closePersonas(alice, bob, carol);
    }
  });

  test('chat fissate: pin, drag-and-drop animato, persistenza al reload, zero layout shift tra temi e unpin', async ({
    browser,
  }, testInfo) => {
    test.setTimeout(150_000);
    const isMobile = Boolean(testInfo.project.use.isMobile);

    // Given: Alice, Bob, Carol e Gruppo Pin con ordine cronologico iniziale [carol_pin, Gruppo Pin, bob_pin]
    const [alice, bob, carol] = await Promise.all([
      createPersona(browser, 'alice_pin'),
      createPersona(browser, 'bob_pin'),
      createPersona(browser, 'carol_pin'),
    ]);

    try {
      await matchContacts(alice, bob);
      await matchContacts(alice, carol);
      await createGroupWithMembers(alice, 'Gruppo Pin', [bob]);

      await openChatRow(alice.page, 'bob_pin');
      await sendMessage(alice.page, 'init bob');

      await openChatRow(alice.page, 'Gruppo Pin');
      await sendMessage(alice.page, 'init gruppo');

      await openChatRow(carol.page, 'alice_pin');
      await sendMessage(carol.page, 'init carol');

      await expect
        .poll(async () => (await readChatListOrder(alice.page)).unpinned, {
          timeout: 15_000,
        })
        .toEqual(['carol_pin', 'Gruppo Pin', 'bob_pin']);

      // When: Alice fissa Bob in alto (menu contestuale su desktop, impostazioni contatto su mobile)
      if (!isMobile) {
        const bobRow = alice.page
          .locator('#conversation-list [data-chat-row]')
          .filter({ hasText: 'bob_pin' });
        await bobRow.click({ button: 'right' });
        const menu = alice.page.getByRole('menu');
        await expect(menu).toBeVisible();
        await menu
          .getByRole('menuitem', { name: 'Fissa in alto', exact: true })
          .click();
      } else {
        await openChatRow(alice.page, 'bob_pin');
        await alice.page
          .getByRole('button', {
            name: 'Impostazioni del contatto',
            exact: true,
          })
          .click();
        const contactDialog = alice.page.getByRole('dialog', {
          name: 'Impostazioni del contatto',
        });
        await expect(contactDialog).toBeVisible();
        await contactDialog
          .getByRole('checkbox', { name: 'Fissa chat in alto', exact: true })
          .check();
        await contactDialog
          .getByRole('button', { name: 'Chiudi' })
          .last()
          .click();
        await expect(contactDialog).toBeHidden();
      }

      // Then: Bob appare in .pinned-chat-list sopra Carol e Gruppo Pin
      await expect
        .poll(async () => readChatListOrder(alice.page))
        .toEqual({
          pinned: ['bob_pin'],
          unpinned: ['carol_pin', 'Gruppo Pin'],
          all: ['bob_pin', 'carol_pin', 'Gruppo Pin'],
        });

      // When: Alice apre Impostazioni del gruppo -> scheda Impostazioni e attiva "Fissa chat in alto"
      await openChatRow(alice.page, 'Gruppo Pin');
      await alice.page
        .getByRole('button', { name: 'Impostazioni del gruppo', exact: true })
        .click();
      const groupDialog = alice.page.getByRole('dialog', {
        name: 'Impostazioni del gruppo',
      });
      await expect(groupDialog).toBeVisible();
      await groupDialog
        .getByRole('tab', { name: 'Impostazioni', exact: true })
        .click();
      await groupDialog
        .getByRole('checkbox', { name: 'Fissa chat in alto', exact: true })
        .check();
      await groupDialog.getByRole('button', { name: 'Chiudi' }).last().click();
      await expect(groupDialog).toBeHidden();

      // Then: Gruppo Pin viene fissato in cima a .pinned-chat-list ([Gruppo Pin, bob_pin])
      await expect
        .poll(async () => readChatListOrder(alice.page))
        .toEqual({
          pinned: ['Gruppo Pin', 'bob_pin'],
          unpinned: ['carol_pin'],
          all: ['Gruppo Pin', 'bob_pin', 'carol_pin'],
        });

      // When: Carol (non fissata) invia un nuovo messaggio ad Alice
      await sendMessage(carol.page, 'nuovo messaggio carol non fissata');
      await ensureConversationListVisible(alice.page);
      await expect(
        alice.page
          .locator('#conversation-list > [data-chat-row]')
          .filter({ hasText: 'carol_pin' })
          .locator('.unread'),
      ).toBeVisible({ timeout: 15_000 });

      // Then: le chat fissate [Gruppo Pin, bob_pin] restano strettamente sopra Carol
      await expect
        .poll(async () => readChatListOrder(alice.page))
        .toEqual({
          pinned: ['Gruppo Pin', 'bob_pin'],
          unpinned: ['carol_pin'],
          all: ['Gruppo Pin', 'bob_pin', 'carol_pin'],
        });

      // When: Alice trascina Gruppo Pin (indice 0) verso il basso oltre bob_pin (indice 1)
      // verificando durante il drag data-dragging="true" e la transform animata del fratello
      await dragPinnedItemZeroPastOne(alice.page, isMobile);

      // Then: l'ordine nel DOM di .pinned-chat-list si inverte a [bob_pin, Gruppo Pin]
      await expect
        .poll(async () => readChatListOrder(alice.page))
        .toEqual({
          pinned: ['bob_pin', 'Gruppo Pin'],
          unpinned: ['carol_pin'],
          all: ['bob_pin', 'Gruppo Pin', 'carol_pin'],
        });

      // When: Alice ricarica la pagina
      await waitForIndexedDbFlush(alice.page);
      await alice.page.reload();
      await expect(alice.page.locator('footer.local-identity')).toHaveAttribute(
        'data-connection',
        'online',
        { timeout: 15_000 },
      );

      // Then: ordine fissate [bob_pin, Gruppo Pin] e non fissate [carol_pin] persistono da IndexedDB v4
      await expect
        .poll(async () => readChatListOrder(alice.page), { timeout: 15_000 })
        .toEqual({
          pinned: ['bob_pin', 'Gruppo Pin'],
          unpinned: ['carol_pin'],
          all: ['bob_pin', 'Gruppo Pin', 'carol_pin'],
        });

      // And (desktop): zero layout shift delle righe .contact su tutti i 4 temi con chat fissate visibili
      if (!isMobile) {
        await alice.page.setViewportSize({ width: 1280, height: 800 });
        await selectTheme(alice.page, 'light');
        const baselineRows = await readContactRowMetrics(alice.page);
        const rowKeys = Object.keys(baselineRows);
        expect(rowKeys.length).toBe(3);

        for (const nextTheme of [
          'dark',
          'retro',
          'evangelion',
          'light',
        ] as const) {
          await selectTheme(alice.page, nextTheme);
          const currentRows = await readContactRowMetrics(alice.page);
          for (const key of rowKeys) {
            expect(
              Math.abs(currentRows[key].top - baselineRows[key].top),
              `${nextTheme} row ${key} top shift`,
            ).toBeLessThanOrEqual(1);
            expect(
              Math.abs(currentRows[key].height - baselineRows[key].height),
              `${nextTheme} row ${key} height shift`,
            ).toBeLessThanOrEqual(1);
          }
        }
      }

      // When: Alice rimuove Bob dai fissati (menu contestuale su desktop, impostazioni contatto su mobile)
      if (!isMobile) {
        const pinnedBobRow = alice.page
          .locator('.pinned-chat-list [data-chat-row]')
          .filter({ hasText: 'bob_pin' });
        await pinnedBobRow.click({ button: 'right' });
        const menu = alice.page.getByRole('menu');
        await expect(menu).toBeVisible();
        await menu
          .getByRole('menuitem', { name: 'Rimuovi dai fissati', exact: true })
          .click();
      } else {
        await openChatRow(alice.page, 'bob_pin');
        await alice.page
          .getByRole('button', {
            name: 'Impostazioni del contatto',
            exact: true,
          })
          .click();
        const contactDialog = alice.page.getByRole('dialog', {
          name: 'Impostazioni del contatto',
        });
        await expect(contactDialog).toBeVisible();
        await contactDialog
          .getByRole('checkbox', { name: 'Fissa chat in alto', exact: true })
          .uncheck();
        await contactDialog
          .getByRole('button', { name: 'Chiudi' })
          .last()
          .click();
        await expect(contactDialog).toBeHidden();
      }

      // Then: Bob lascia le fissate e torna nel proprio slot cronologico sotto Carol
      await expect
        .poll(async () => readChatListOrder(alice.page))
        .toEqual({
          pinned: ['Gruppo Pin'],
          unpinned: ['carol_pin', 'bob_pin'],
          all: ['Gruppo Pin', 'carol_pin', 'bob_pin'],
        });
    } finally {
      await closePersonas(alice, bob, carol);
    }
  });
});
