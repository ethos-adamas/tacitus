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

const THEMES: readonly Theme[] = ['light', 'dark', 'retro', 'evangelion'];

const readTacitusId = async (page: Page): Promise<string> => {
  await page.getByLabel('Impostazioni', { exact: true }).click();
  const tacitusId = await page
    .locator('.settings-content .identity code')
    .innerText();
  await page.keyboard.press('Escape');
  return tacitusId;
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

const settleElementAnimations = async (locator: Locator): Promise<void> => {
  await locator.evaluate(async element => {
    const animations = element.getAnimations();
    await Promise.all(animations.map(animation => animation.finished));
    await new Promise<void>(resolve =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );
  });
};

const selectTheme = async (page: Page, theme: Theme): Promise<void> => {
  await ensureConversationListVisible(page);
  await page.getByLabel('Impostazioni', { exact: true }).click();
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

const openSavedMessages = async (page: Page): Promise<void> => {
  await ensureConversationListVisible(page);
  await page.getByRole('button', { name: /^Messaggi salvati/ }).click();
  await expect(page.locator('.conversation-title')).toContainText(
    'Messaggi salvati',
    { timeout: 15_000 },
  );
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

const readComposerLeftButtons = async (page: Page): Promise<string[]> =>
  page.locator('.composer').evaluate(composer => {
    const textarea = composer.querySelector('textarea[aria-label="Messaggio"]');
    if (!textarea) return [];
    const buttons = Array.from(composer.querySelectorAll('button'));
    return buttons
      .filter(button =>
        Boolean(
          button.compareDocumentPosition(textarea) &
          Node.DOCUMENT_POSITION_FOLLOWING,
        ),
      )
      .map(button => button.getAttribute('aria-label') ?? '');
  });

const openAttachmentMenu = async (
  page: Page,
  isMobile: boolean,
): Promise<{ attachButton: Locator; menu: Locator }> => {
  const attachButton = page.getByRole('button', {
    name: 'Allega',
    exact: true,
  });
  await expect(attachButton).toBeEnabled();
  if (isMobile) {
    await attachButton.tap();
  } else {
    await attachButton.hover();
  }
  const menu = page.getByRole('menu', { name: 'Opzioni allegato' });
  await expect(menu).toBeVisible();
  await settleElementAnimations(menu);
  return { attachButton, menu };
};

const expectVerticalAttachmentMenu = async (
  attachButton: Locator,
  menu: Locator,
  expectedLabels: readonly string[],
): Promise<void> => {
  const items = menu.getByRole('menuitem');
  await expect(items).toHaveCount(expectedLabels.length);

  const triggerBox = await attachButton.boundingBox();
  const menuBox = await menu.boundingBox();
  expect(triggerBox).not.toBeNull();
  expect(menuBox).not.toBeNull();
  expect(menuBox!.y + menuBox!.height).toBeLessThanOrEqual(triggerBox!.y + 0.5);

  const itemBoxes: Array<{
    label: string;
    top: number;
    bottom: number;
  }> = [];

  for (let index = 0; index < expectedLabels.length; index += 1) {
    const label = expectedLabels[index];
    const item = items.nth(index);
    await expect(item).toHaveAttribute('aria-label', label);
    const box = await item.boundingBox();
    expect(box, `menuitem ${label} bounding box`).not.toBeNull();
    itemBoxes.push({
      label,
      top: box!.y,
      bottom: box!.y + box!.height,
    });
  }

  for (let index = 0; index < itemBoxes.length - 1; index += 1) {
    const current = itemBoxes[index];
    const next = itemBoxes[index + 1];
    expect(
      current.bottom,
      `${current.label} must sit strictly above ${next.label}`,
    ).toBeLessThanOrEqual(next.top + 0.5);
  }
};

test.describe('Tacitus — Menu allegati del composer e Condividi un contatto', () => {
  test('composer con 2 soli bottoni a sinistra, menu allegati verticale (hover desktop / tap mobile), zero collisione EmojiPicker e Messaggi salvati senza Contatto', async ({
    browser,
  }) => {
    const isMobile = Boolean(test.info().project.use.isMobile);

    // Given: Alice e Bob sono associati in una chat 1:1 e Alice apre la conversazione
    const [alice, bob] = await Promise.all([
      createPersona(browser, 'alice_att'),
      createPersona(browser, 'bob_att'),
    ]);

    try {
      await matchContacts(alice, bob);
      await openChatRow(alice.page, 'bob_att');

      // Then: .composer espone esattamente 2 bottoni a sinistra prima della textarea (Allega + Scegli un’emoji)
      await expect
        .poll(async () => readComposerLeftButtons(alice.page))
        .toEqual(['Allega', 'Scegli un’emoji']);
      await expect(alice.page.locator('.composer .icon-button')).toHaveCount(2);

      const attachButton = alice.page.getByRole('button', {
        name: 'Allega',
        exact: true,
      });
      const emojiButton = alice.page.getByRole('button', {
        name: 'Scegli un’emoji',
        exact: true,
      });
      const menu = alice.page.getByRole('menu', { name: 'Opzioni allegato' });
      const emojiPanel = alice.page.locator('.emoji-picker-panel');

      if (!isMobile) {
        // When (desktop): Alice passa col mouse su Allega
        await attachButton.hover();

        // Then: il menu verticale si apre sopra Allega con Foto, File, Contatto impilati verticalmente
        await expect(menu).toBeVisible();
        await settleElementAnimations(menu);
        await expectVerticalAttachmentMenu(attachButton, menu, [
          'Aggiungi foto',
          'Allega file',
          'Video',
          'Fotocamera',
          'Adesivi e GIF',
          'Condividi contatto',
        ]);

        // When (desktop): il puntatore attraversa l'hover-bridge fino a "Allega file" dentro il popover
        const triggerBox = await attachButton.boundingBox();
        const menuBox = await menu.boundingBox();
        const fileItem = menu.getByRole('menuitem', {
          name: 'Allega file',
          exact: true,
        });
        const fileBox = await fileItem.boundingBox();
        expect(triggerBox).not.toBeNull();
        expect(menuBox).not.toBeNull();
        expect(fileBox).not.toBeNull();

        const bridgeX = triggerBox!.x + triggerBox!.width / 2;
        const bridgeY = (menuBox!.y + menuBox!.height + triggerBox!.y) / 2;
        await alice.page.mouse.move(bridgeX, bridgeY, { steps: 6 });
        await alice.page.waitForTimeout(200);
        await expect(menu).toBeVisible();

        await alice.page.mouse.move(
          fileBox!.x + fileBox!.width / 2,
          fileBox!.y + fileBox!.height / 2,
          { steps: 8 },
        );
        await alice.page.waitForTimeout(220);

        // Then: il menu resta aperto grazie all'hover-bridge
        await expect(menu).toBeVisible();
        await expect(fileItem).toBeVisible();

        // When (desktop): il puntatore si allontana sull'header della conversazione
        const headerBox = await alice.page
          .locator('.conversation-title')
          .boundingBox();
        expect(headerBox).not.toBeNull();
        await alice.page.mouse.move(
          headerBox!.x + headerBox!.width / 2,
          headerBox!.y + headerBox!.height / 2,
        );

        // Then: il menu si chiude automaticamente trascorso il grace delay
        await expect(menu).toBeHidden();
        await expect(attachButton).toHaveAttribute('aria-expanded', 'false');

        // When (desktop): Alice apre Scegli un’emoji e poi passa col mouse su Allega
        await emojiButton.click();
        await expect(emojiPanel).toBeVisible();
        await attachButton.hover();

        // Then: EmojiPicker si chiude e il menu allegati si apre senza sovrapposizioni
        await expect(emojiPanel).toBeHidden();
        await expect(menu).toBeVisible();

        // Cleanup: riporta il cursore fuori dal menu prima di passare a Messaggi salvati
        await alice.page.mouse.move(
          headerBox!.x + headerBox!.width / 2,
          headerBox!.y + headerBox!.height / 2,
        );
        await expect(menu).toBeHidden();
      } else {
        // When (mobile): Alice tocca Allega
        await attachButton.tap();

        // Then: il menu verticale si apre sopra Allega con Foto, File, Contatto impilati verticalmente
        await expect(menu).toBeVisible();
        await settleElementAnimations(menu);
        await expectVerticalAttachmentMenu(attachButton, menu, [
          'Aggiungi foto',
          'Allega file',
          'Video',
          'Fotocamera',
          'Adesivi e GIF',
          'Condividi contatto',
        ]);

        // When (mobile): Alice tocca fuori dal menu (header della conversazione)
        await alice.page.locator('.conversation-title').tap();

        // Then: il menu si chiude
        await expect(menu).toBeHidden();

        // When (mobile): Alice tocca Allega per riaprirlo e di nuovo Allega per chiuderlo
        await attachButton.tap();
        await expect(menu).toBeVisible();
        await attachButton.tap();

        // Then: il secondo tap chiude il menu
        await expect(menu).toBeHidden();

        // When (mobile): Alice apre Scegli un’emoji e poi tocca Allega
        await emojiButton.tap();
        await expect(emojiPanel).toBeVisible();
        await attachButton.tap();

        // Then: EmojiPicker si chiude e il menu allegati si apre senza sovrapposizioni
        await expect(emojiPanel).toBeHidden();
        await expect(menu).toBeVisible();

        // Cleanup: chiude il menu allegati
        await attachButton.tap();
        await expect(menu).toBeHidden();
      }

      // When: Alice apre Messaggi salvati e apre il menu Allega
      await openSavedMessages(alice.page);
      await expect
        .poll(async () => readComposerLeftButtons(alice.page))
        .toEqual(['Allega', 'Scegli un’emoji']);
      const savedAttachment = await openAttachmentMenu(alice.page, isMobile);

      // Then: Messaggi salvati mostra Foto e File impilati verticalmente e omette Condividi contatto
      await expectVerticalAttachmentMenu(
        savedAttachment.attachButton,
        savedAttachment.menu,
        [
          'Aggiungi foto',
          'Allega file',
          'Video',
          'Fotocamera',
          'Adesivi e GIF',
        ],
      );
      await expect(
        savedAttachment.menu.getByRole('menuitem', {
          name: 'Condividi contatto',
        }),
      ).toHaveCount(0);
    } finally {
      await closePersonas(alice, bob);
    }
  });

  test('Condividi un contatto: apertura dal menu Allega, layout senza overlap su tutti i 4 temi e invio reale della card contatto', async ({
    browser,
  }) => {
    test.setTimeout(180_000);
    const isMobile = Boolean(test.info().project.use.isMobile);

    // Given: Alice ha 6 contatti (bob_share + 5 contatti rinominati con nome locale su 3 righe)
    const shareSpecs = [
      { nickname: 'contatto_uno', localName: 'Alessandro Rossi' },
      { nickname: 'contatto_due', localName: 'Beatrice Conti' },
      { nickname: 'contatto_tre', localName: 'Cristiano Ferri' },
      { nickname: 'contatto_qua', localName: 'Debora Galli' },
      { nickname: 'contatto_cin', localName: 'Edoardo Moretti' },
    ] as const;

    const [alice, bob, ...shareContacts] = await Promise.all([
      createPersona(browser, 'alice_share'),
      createPersona(browser, 'bob_share'),
      ...shareSpecs.map(spec => createPersona(browser, spec.nickname)),
    ]);

    try {
      await matchContacts(alice, bob);
      for (const peer of shareContacts) {
        await matchContacts(alice, peer);
      }

      for (const spec of shareSpecs) {
        await setLocalNickname(alice.page, spec.nickname, spec.localName);
      }

      const shareDialog = alice.page.getByRole('dialog', {
        name: 'Condividi un contatto',
      });

      // When: su ciascuno dei 4 temi Alice apre la chat con bob_share, apre Allega e clicca Condividi contatto
      for (const theme of THEMES) {
        await selectTheme(alice.page, theme);
        await openChatRow(alice.page, 'bob_share');

        const { menu } = await openAttachmentMenu(alice.page, isMobile);
        await menu
          .getByRole('menuitem', { name: 'Condividi contatto', exact: true })
          .click();

        // Then: il popover Allega si chiude e si apre la modale "Condividi un contatto" con le 5 righe su 3 linee
        await expect(menu).toBeHidden();
        await expect(shareDialog).toBeVisible();

        const memberList = shareDialog.locator('.group-member-list');
        await expect(memberList.locator('.group-member-row')).toHaveCount(5);
        await expect(
          memberList.locator('.shared-contact-original'),
        ).toHaveCount(5);
        await expect(memberList.locator('.contact-request-code')).toHaveCount(
          5,
        );
        await expect(
          memberList.getByRole('button', { name: /^Inoltra / }),
        ).toHaveCount(5);

        await settleLayout(alice.page);

        // And: zero overlap tra .group-member-row consecutive, .group-member-meta contenuta,
        // bottoni Inoltra separati (>= 4px) e lista scrollabile
        const geometry = await memberList.evaluate(listEl => {
          const rows = Array.from(
            listEl.querySelectorAll<HTMLElement>('.group-member-row'),
          );
          const rowBoxes = rows.map(row => {
            const rowRect = row.getBoundingClientRect();
            const meta = row.querySelector<HTMLElement>('.group-member-meta');
            const metaRect = meta?.getBoundingClientRect();
            const button = row.querySelector<HTMLElement>(
              ':scope > .ui-button',
            );
            const buttonRect = button?.getBoundingClientRect();
            return {
              label:
                row.querySelector('.group-member-name strong')?.textContent ??
                '',
              top: rowRect.top,
              bottom: rowRect.bottom,
              metaTop: metaRect?.top ?? Number.NaN,
              metaBottom: metaRect?.bottom ?? Number.NaN,
              buttonTop: buttonRect?.top ?? Number.NaN,
              buttonBottom: buttonRect?.bottom ?? Number.NaN,
            };
          });

          const rowOverlaps: string[] = [];
          for (let index = 0; index < rowBoxes.length - 1; index += 1) {
            const current = rowBoxes[index];
            const next = rowBoxes[index + 1];
            if (current.bottom > next.top + 0.5) {
              rowOverlaps.push(
                `Row ${index} (${current.label}) bottom=${current.bottom.toFixed(2)} > Row ${index + 1} (${next.label}) top=${next.top.toFixed(2)}`,
              );
            }
          }

          const metaOutOfBounds: string[] = [];
          for (let index = 0; index < rowBoxes.length; index += 1) {
            const row = rowBoxes[index];
            if (
              !Number.isFinite(row.metaTop) ||
              !Number.isFinite(row.metaBottom) ||
              row.metaTop < row.top ||
              row.metaBottom > row.bottom + 0.5
            ) {
              metaOutOfBounds.push(
                `Row ${index} (${row.label}) meta=[${row.metaTop.toFixed(2)}, ${row.metaBottom.toFixed(2)}] outside row=[${row.top.toFixed(2)}, ${row.bottom.toFixed(2)}]`,
              );
            }
          }

          const buttonCollisions: string[] = [];
          for (let index = 0; index < rowBoxes.length - 1; index += 1) {
            const current = rowBoxes[index];
            const next = rowBoxes[index + 1];
            if (
              !Number.isFinite(current.buttonBottom) ||
              !Number.isFinite(next.buttonTop) ||
              current.buttonBottom + 4 > next.buttonTop
            ) {
              buttonCollisions.push(
                `Button ${index} (${current.label}) bottom=${current.buttonBottom.toFixed(2)} too close to Button ${index + 1} (${next.label}) top=${next.buttonTop.toFixed(2)}`,
              );
            }
          }

          return {
            rowCount: rowBoxes.length,
            scrollHeight: listEl.scrollHeight,
            clientHeight: listEl.clientHeight,
            rowOverlaps,
            metaOutOfBounds,
            buttonCollisions,
          };
        });

        expect(geometry.rowCount, `${theme} share contact rows`).toBe(5);
        expect(
          geometry.scrollHeight,
          `${theme} .group-member-list must overflow vertically and scroll`,
        ).toBeGreaterThan(geometry.clientHeight);
        expect(
          geometry.rowOverlaps,
          `${theme} consecutive .group-member-row vertical overlaps`,
        ).toEqual([]);
        expect(
          geometry.metaOutOfBounds,
          `${theme} .group-member-meta containment inside .group-member-row`,
        ).toEqual([]);
        expect(
          geometry.buttonCollisions,
          `${theme} consecutive Inoltra button vertical separation (>= 4px)`,
        ).toEqual([]);

        if (theme !== THEMES[THEMES.length - 1]) {
          await shareDialog
            .getByRole('button', { name: 'Chiudi' })
            .last()
            .click();
          await expect(shareDialog).toBeHidden();
        }
      }

      // When: Alice clicca Inoltra sul primo contatto condivisibile
      const sharedSpec = shareSpecs[0];
      const sharedPersona = shareContacts[0];
      await shareDialog
        .getByRole('button', {
          name: `Inoltra ${sharedSpec.localName}`,
          exact: true,
        })
        .click();

      // Then: la modale si chiude e la card del contatto condiviso appare nella chat di Alice e di Bob
      await expect(shareDialog).toBeHidden();

      const aliceCard = alice.page.locator('.shared-contact-card').last();
      await expect(aliceCard).toBeVisible({ timeout: 15_000 });
      await expect(aliceCard).toContainText(sharedSpec.localName);
      await expect(aliceCard).toContainText(
        `originale: ${sharedSpec.nickname}`,
      );
      await expect(aliceCard).toContainText(sharedPersona.tacitusId);

      await openChatRow(bob.page, alice.nickname);
      const bobCard = bob.page.locator('.shared-contact-card').last();
      await expect(bobCard).toBeVisible({ timeout: 15_000 });
      await expect(bobCard).toContainText(sharedSpec.nickname);
      await expect(bobCard).toContainText(sharedPersona.tacitusId);
      await expect(
        bobCard.getByRole('button', { name: 'Aggiungi contatto', exact: true }),
      ).toBeVisible();
    } finally {
      await closePersonas(alice, bob, ...shareContacts);
    }
  });
});

test('5.3 modifica con Freccia Su, salva con provenienza e riapre una checklist dopo il riavvio', async ({
  browser,
}) => {
  test.setTimeout(60_000);
  // Given
  const alice = await createPersona(browser, 'alice_edit');
  const bob = await createPersona(browser, 'bob_edit');
  try {
    await matchContacts(alice, bob);
    await openChatRow(alice.page, bob.nickname);
    await openChatRow(bob.page, alice.nickname);
    const field = alice.page.getByLabel('Messaggio', { exact: true });
    await field.fill('Nota da correggere');
    await field.press('Enter');
    await expect(bob.page.locator('.messages')).toContainText(
      'Nota da correggere',
    );
    // When
    await field.press('ArrowUp');
    await expect(
      alice.page.getByRole('region', { name: 'Modifica messaggio' }),
    ).toBeVisible();
    await field.fill('Nota **corretta**');
    await field.press('Enter');
    const remote = bob.page.locator('.messages article');
    await expect(remote.locator('strong')).toHaveText('corretta');
    await expect(remote).toHaveCount(1);
    await remote.click({ button: 'right' });
    await bob.page
      .getByRole('button', { name: 'Salva nei messaggi salvati' })
      .click();
    await openSavedMessages(bob.page);
    const saved = bob.page.getByRole('article').filter({ hasText: 'corretta' });
    await expect(
      saved.getByRole('button', { name: /alice_edit/ }),
    ).toBeVisible();
    await saved.click({ button: 'right' });
    await bob.page
      .getByRole('dialog', { name: 'Azioni messaggio' })
      .getByRole('button', { name: 'Organizza nota' })
      .click();
    await bob.page.getByLabel('Etichette', { exact: true }).fill('Spesa');
    await bob.page.getByLabel('Lista di controllo').fill('Pane\nLatte');
    await bob.page.getByRole('button', { name: 'Salva modifiche' }).click();
    await bob.page.getByRole('checkbox', { name: 'Pane' }).click();
    await bob.page.waitForTimeout(600);
    await bob.page.reload();
    await openSavedMessages(bob.page);
    // Then
    await expect(
      bob.page.getByRole('checkbox', { name: 'Pane' }),
    ).toBeChecked();
    await expect(
      bob.page.getByRole('checkbox', { name: 'Latte' }),
    ).not.toBeChecked();
    await saved.getByRole('button', { name: /alice_edit/ }).click();
    await expect(bob.page.locator('.message-highlighted')).toContainText(
      'corretta',
    );
  } finally {
    await closePersonas(alice, bob);
  }
});

test('5.3 recapita un file a un destinatario offline quando il mittente ha già chiuso', async ({
  browser,
}) => {
  test.setTimeout(60_000);
  // Given
  const alice = await createPersona(browser, 'alice_async');
  const bob = await createPersona(browser, 'bob_async');
  try {
    await matchContacts(alice, bob);
    await openChatRow(alice.page, bob.nickname);
    await bob.page.waitForTimeout(550);
    await bob.page.close();
    await expect(alice.page.locator('.conversation-title')).toContainText(
      'Offline',
    );
    // When
    const data = Buffer.alloc(1_100_000, 42);
    await alice.page.getByLabel('Scegli file', { exact: true }).setInputFiles({
      name: 'progetto.dat',
      mimeType: 'application/octet-stream',
      buffer: data,
    });
    await expect(alice.page.locator('.messages')).toContainText(
      'progetto.dat',
      { timeout: 15_000 },
    );
    await alice.page.close();
    const back = await bob.context.newPage();
    await back.goto('/');
    await openChatRow(back, alice.nickname);
    await expect(
      back.getByRole('button', { name: 'Scarica progetto.dat' }),
    ).toBeVisible({ timeout: 15000 });
    await expect(
      back.getByRole('button', { name: 'Accetta file' }),
    ).toHaveCount(0);
    // Then
    const pending = back.waitForEvent('download');
    await back.getByRole('button', { name: 'Scarica progetto.dat' }).click();
    const file = await pending;
    expect(file.suggestedFilename()).toBe('progetto.dat');
    const stream = await file.createReadStream();
    const chunks: Buffer[] = [];
    for await (const chunk of stream) chunks.push(chunk);
    expect(Buffer.concat(chunks).equals(data)).toBe(true);
  } finally {
    await closePersonas(alice, bob);
  }
});

test('5.3 fotocamera e catalogo locale producono foto modificate, GIF e video riproducibili', async ({
  browser,
}) => {
  test.setTimeout(70_000);
  const mobile = Boolean(test.info().project.use.isMobile);
  // Given
  const alice = await createPersona(browser, 'alice_video');
  const bob = await createPersona(browser, 'bob_video');
  try {
    await matchContacts(alice, bob);
    await openChatRow(alice.page, bob.nickname);
    await openChatRow(bob.page, alice.nickname);
    const attach = async (name: string) => {
      const { menu } = await openAttachmentMenu(alice.page, mobile);
      await menu.getByRole('menuitem', { name }).click();
    };
    // When
    await attach('Fotocamera');
    await alice.page.getByRole('button', { name: 'Scatta' }).click();
    await alice.page.getByRole('button', { name: 'Modifica foto 1' }).click();
    await alice.page.getByRole('button', { name: 'Ruota' }).click();
    await alice.page
      .getByLabel('Qualità')
      .selectOption({ label: 'Risparmio dati' });
    await alice.page.getByRole('button', { name: 'Applica modifiche' }).click();
    await alice.page.getByLabel('Didascalia foto').fill('Paesaggio');
    await alice.page.getByRole('button', { name: 'Invia album' }).click();
    await bob.page.getByRole('button', { name: 'Accetta foto' }).click();
    await expect(bob.page.locator('.messages')).toContainText('Paesaggio');
    await attach('Adesivi e GIF');
    await alice.page.getByRole('tab', { name: 'GIF', exact: true }).click();
    await alice.page.getByRole('button', { name: 'Invia Ciao' }).click();
    const gif = bob.page.getByRole('img', { name: 'GIF', exact: true });
    await expect(gif).toBeVisible({ timeout: 12000 });
    const gifMessage = bob.page
      .locator('.messages article')
      .filter({ has: gif });
    await expect(
      gifMessage.getByRole('button', { name: /Scarica/ }),
    ).toHaveCount(0);
    await attach('Fotocamera');
    await alice.page.getByRole('button', { name: 'Registra video' }).click();
    const stop = alice.page.getByRole('button', {
      name: 'Ferma registrazione',
    });
    await expect(stop).toBeVisible();
    await alice.page.waitForTimeout(1200);
    await stop.click();
    await alice.page
      .getByLabel('Didascalia', { exact: true })
      .fill('Video di prova');
    await alice.page
      .getByRole('dialog', { name: 'Invia video' })
      .getByRole('button', { name: 'Invia', exact: true })
      .click();
    // Then
    await expect(bob.page.locator('.messages')).toContainText('Video di prova');
    await bob.page.getByRole('button', { name: 'Riproduci video' }).click();
    const video = bob.page.locator('.messages video');
    await expect(video).toBeVisible();
    await expect(video).toHaveJSProperty('playsInline', true);
    await expect
      .poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime))
      .toBeGreaterThan(0.1);
    await expect
      .poll(() => video.evaluate((v: HTMLVideoElement) => v.videoWidth))
      .toBeGreaterThan(0);
  } finally {
    await closePersonas(alice, bob);
  }
});

test('5.3 seleziona, copia e inoltra più messaggi in ordine senza cancellare la bozza', async ({
  browser,
}) => {
  test.setTimeout(60_000);
  // Given
  const alice = await createPersona(browser, 'alice_batch');
  const bob = await createPersona(browser, 'bob_batch');
  try {
    await bob.context.grantPermissions(['clipboard-write', 'clipboard-read']);
    await matchContacts(alice, bob);
    await openChatRow(alice.page, bob.nickname);
    await openChatRow(bob.page, alice.nickname);
    const input = alice.page.getByLabel('Messaggio', { exact: true });
    const messages = ['Primo testo', 'Secondo testo'];
    for (const text of messages) {
      await input.fill(text);
      await input.press('Enter');
      await expect(bob.page.locator('.messages')).toContainText(text);
    }
    const bobInput = bob.page.getByLabel('Messaggio', { exact: true });
    await bobInput.fill('Appunto personale');
    const select = async () => {
      const rows = bob.page.locator('.messages article');
      await rows.nth(1).click({ button: 'right' });
      await bob.page
        .getByRole('button', { name: 'Seleziona', exact: true })
        .click();
      await rows
        .first()
        .getByRole('button', { name: 'Seleziona messaggio' })
        .click();
      return bob.page.getByRole('toolbar', { name: 'Messaggi selezionati' });
    };
    // When
    await (await select()).getByRole('button', { name: 'Copia testo' }).click();
    await expect
      .poll(() => bob.page.evaluate(() => navigator.clipboard.readText()))
      .toBe(messages.join('\n'));
    await (await select()).getByRole('button', { name: 'Inoltra' }).click();
    await bob.page
      .getByRole('dialog')
      .getByRole('button', { name: /alice_batch/ })
      .click();
    // Then
    await expect(alice.page.locator('.messages article.incoming p')).toHaveText(
      messages,
    );
    await expect(bobInput).toHaveValue('Appunto personale');
  } finally {
    await closePersonas(alice, bob);
  }
});

test('5.3 apre un PDF locale e scarica più allegati solo dopo la conferma dello ZIP in chiaro', async ({
  browser,
}) => {
  // Given
  const { unzipSync } = await import('fflate');
  const alice = await createPersona(browser, 'alice_pdf');
  const { page } = alice;
  try {
    await openSavedMessages(page);
    const doc = await alice.context.newPage();
    await doc.setContent('<p>Promemoria di prova</p>');
    const pdf = await doc.pdf();
    await doc.close();
    const picker = page.getByLabel('Scegli file', { exact: true });
    await picker.setInputFiles({
      name: 'nota.pdf',
      mimeType: 'application/pdf',
      buffer: pdf,
    });
    await page.getByRole('button', { name: 'Anteprima PDF' }).click();
    await expect
      .poll(() =>
        page
          .locator('.file-preview canvas')
          .evaluate((node: HTMLCanvasElement) => node.width),
      )
      .toBeGreaterThan(300);
    await page.getByRole('button', { name: 'Chiudi anteprima' }).click();
    await picker.setInputFiles({
      name: 'appunto.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('Seconda nota'),
    });
    // When
    const rows = page.locator('.messages article');
    await expect(rows).toHaveCount(2);
    await rows.last().click({ button: 'right' });
    await page.getByRole('button', { name: 'Seleziona', exact: true }).click();
    await rows
      .first()
      .getByRole('button', { name: 'Seleziona messaggio' })
      .click();
    await page.getByRole('button', { name: 'Scarica allegati in ZIP' }).click();
    await expect(page.getByRole('alertdialog')).toContainText(
      'copie in chiaro',
    );
    const pending = page.waitForEvent('download');
    await page
      .getByRole('button', { name: 'Scarica ZIP', exact: true })
      .click();
    // Then
    const file = await pending;
    const chunks: Buffer[] = [];
    for await (const part of await file.createReadStream()) chunks.push(part);
    const archive = unzipSync(Buffer.concat(chunks));
    expect(Object.keys(archive)).toEqual(['1-nota.pdf', '2-appunto.txt']);
    expect(Buffer.from(archive['1-nota.pdf']).equals(pdf)).toBe(true);
    expect(Buffer.from(archive['2-appunto.txt']).toString()).toBe(
      'Seconda nota',
    );
  } finally {
    await closePersonas(alice);
  }
});
