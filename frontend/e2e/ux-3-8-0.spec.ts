import {
  expect,
  test,
  type Browser,
  type BrowserContext,
  type Locator,
  type Page,
} from '@playwright/test';

type Persona = {
  context: BrowserContext;
  page: Page;
  tacitusId: string;
  nickname: string;
};

type ParsedRgb = {
  r: number;
  g: number;
  b: number;
};

const parseCssRgb = (raw: string): ParsedRgb => {
  const srgbMatch = raw.match(
    /color\(srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)(?:\s*\/\s*[\d.]+)?\)/i,
  );
  if (srgbMatch) {
    return {
      r: Math.round(Number(srgbMatch[1]) * 255),
      g: Math.round(Number(srgbMatch[2]) * 255),
      b: Math.round(Number(srgbMatch[3]) * 255),
    };
  }
  const rgbMatch = raw.match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/i);
  if (rgbMatch) {
    return {
      r: Math.round(Number(rgbMatch[1])),
      g: Math.round(Number(rgbMatch[2])),
      b: Math.round(Number(rgbMatch[3])),
    };
  }
  throw new Error(`Impossibile interpretare il colore CSS: "${raw}"`);
};

const expectRedBackground = (rawColor: string, label: string): void => {
  const { r, g, b } = parseCssRgb(rawColor);
  expect(r, `${label} red channel (${rawColor})`).toBeGreaterThanOrEqual(180);
  expect(g, `${label} green channel (${rawColor})`).toBeLessThanOrEqual(80);
  expect(b, `${label} blue channel (${rawColor})`).toBeLessThanOrEqual(80);
};

const createProjectContext = async (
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

const openChatRow = async (page: Page, name: string): Promise<void> => {
  await ensureConversationListVisible(page);
  const row = page
    .locator('#conversation-list [data-chat-row]')
    .filter({ hasText: name })
    .first();
  await expect(row).toBeVisible({ timeout: 15_000 });
  await row.click();
  await expect(page.locator('.conversation-title')).toContainText(name, {
    timeout: 15_000,
  });
};

const createPersona = async (
  browser: Browser,
  nickname: string,
): Promise<Persona> => {
  const context = await createProjectContext(browser);
  const page = await context.newPage();
  await page.goto('/');
  await page.getByLabel('Nickname', { exact: true }).fill(nickname);
  await page.getByRole('button', { name: 'Crea identità' }).click();
  await expect(page.locator('footer.local-identity')).toHaveAttribute(
    'data-connection',
    'online',
    { timeout: 15_000 },
  );
  await page.getByLabel('Impostazioni', { exact: true }).click();
  const tacitusId = (
    await page.locator('.settings-panel .identity code').innerText()
  ).trim();
  await page.keyboard.press('Escape');
  await expect(page.locator('.settings-panel')).toHaveCount(0);
  return { context, page, tacitusId, nickname };
};

const closePersonas = async (...personas: Persona[]): Promise<void> => {
  for (const persona of personas) {
    await persona.context.close();
  }
};

const addContact = async (page: Page, tacitusId: string): Promise<void> => {
  await ensureConversationListVisible(page);
  await page.locator('.panel-title .add').click();
  await page.getByLabel('Tacitus ID').fill(tacitusId);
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

const createGroupWithMembers = async (
  creator: Persona,
  groupName: string,
  members: Persona[],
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

const selectTheme = async (
  page: Page,
  theme: 'light' | 'dark',
): Promise<void> => {
  await ensureConversationListVisible(page);
  await page.getByLabel('Impostazioni', { exact: true }).click();
  await page.getByLabel('Tema').selectOption(theme);
  await page.keyboard.press('Escape');
  await expect(page.locator('.settings-panel')).toHaveCount(0);
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
  await settleLayout(page);
};

const sendText = async (page: Page, text: string): Promise<void> => {
  const input = page.getByLabel('Messaggio', { exact: true });
  await expect(input).toBeEnabled({ timeout: 15_000 });
  await input.fill(text);
  await page.getByRole('button', { name: 'Invia', exact: true }).click();
  await expect(input).toHaveValue('');
};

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
  if (test.info().project.name === 'chromium-mobile') {
    await triggerLongPress(page, touchTarget ?? messageBubble.locator('p'));
    return;
  }
  await messageBubble.click({ button: 'right' });
  await expect(page.locator('.message-context-popover')).toBeVisible();
};

const pinContactChat = async (
  page: Page,
  contactNickname: string,
): Promise<void> => {
  await openChatRow(page, contactNickname);
  await page
    .getByRole('button', { name: 'Impostazioni del contatto', exact: true })
    .click();
  const dialog = page.getByRole('dialog', {
    name: 'Impostazioni del contatto',
  });
  await expect(dialog).toBeVisible();
  await dialog
    .getByRole('checkbox', { name: 'Fissa chat in alto', exact: true })
    .check();
  await dialog.getByRole('button', { name: 'Chiudi' }).last().click();
  await expect(dialog).toBeHidden();
};

test.describe('Tacitus 3.8.0 — UX, Menzioni, Emoji Frequency, Reazioni, Pin & Impostazioni a schede', () => {
  test('Light theme contrast, composer focus outline, @ menzioni da tastiera ed emoji :shortcode frequency boost (:moon -> 🌚)', async ({
    browser,
  }) => {
    test.setTimeout(120_000);

    // Given: Alice, Bob e Carol condividono un gruppo attivo e Alice usa il tema Chiaro
    const [alice, bob, carol] = await Promise.all([
      createPersona(browser, 'alice_ux1'),
      createPersona(browser, 'bob_ux1'),
      createPersona(browser, 'carol_ux1'),
    ]);

    try {
      await matchContacts(alice, bob);
      await matchContacts(alice, carol);
      await createGroupWithMembers(alice, 'Gruppo UX 380', [bob, carol]);
      await selectTheme(alice.page, 'light');

      // When: Alice apre le Impostazioni in tema Chiaro
      await ensureConversationListVisible(alice.page);
      await alice.page.getByLabel('Impostazioni', { exact: true }).click();
      const qrButton = alice.page.getByRole('button', {
        name: 'Mostra QR e link',
        exact: true,
      });
      await expect(qrButton).toBeVisible();

      // Then: il pulsante primario "Mostra QR e link" usa testo bianco nitido su sfondo rosso
      await expect(qrButton).toHaveCSS('color', 'rgb(255, 255, 255)');
      const qrBg = await qrButton.evaluate(
        button => getComputedStyle(button).backgroundColor,
      );
      expectRedBackground(qrBg, 'Mostra QR e link');

      await alice.page.keyboard.press('Escape');
      await expect(alice.page.locator('.settings-panel')).toHaveCount(0);

      // When: Alice apre il gruppo, digita testo e mette a fuoco la textarea del composer
      await openChatRow(alice.page, 'Gruppo UX 380');
      const input = alice.page.getByLabel('Messaggio', { exact: true });
      await expect(input).toBeEnabled({ timeout: 15_000 });
      await input.fill('contrasto');
      await input.focus();
      await settleLayout(alice.page);

      // Then: il pulsante .send abilitato usa inchiostro bianco su rosso e il focus ring sta su .composer::before (non su .composer)
      const sendButton = alice.page.locator('.composer button.send');
      await expect(sendButton).toBeEnabled();
      await expect(sendButton).toHaveCSS('color', 'rgb(255, 255, 255)');
      await expect
        .poll(async () => {
          const bg = await sendButton.evaluate(
            button => getComputedStyle(button).backgroundColor,
          );
          const { r, g, b } = parseCssRgb(bg);
          return r >= 180 && g <= 80 && b <= 80;
        })
        .toBe(true);

      const focusOutlines = await input.evaluate(textarea => {
        const composer = textarea.closest('.composer')!;
        return {
          composerOutline: getComputedStyle(composer).outlineStyle,
          composerBeforeOutline: getComputedStyle(composer, '::before')
            .outlineStyle,
          textareaOutline: getComputedStyle(textarea).outlineStyle,
        };
      });
      expect(focusOutlines.composerOutline).toBe('none');
      expect(focusOutlines.composerBeforeOutline).toBe('solid');
      expect(focusOutlines.textareaOutline).toBe('none');

      // When: Alice digita "@" nel gruppo e naviga le menzioni con ArrowDown / ArrowUp / Tab
      await input.fill('@');
      const mentionListbox = alice.page.locator('.mention-suggestions');
      await expect(mentionListbox).toBeVisible();
      const mentionOptions = mentionListbox.getByRole('option');
      await expect(mentionOptions).toHaveCount(3);
      await expect(mentionOptions.nth(0)).toHaveAttribute(
        'aria-selected',
        'true',
      );
      await expect(input).toHaveAttribute(
        'aria-activedescendant',
        'mention-suggestion-0',
      );

      await input.press('ArrowDown');
      await expect(mentionOptions.nth(0)).toHaveAttribute(
        'aria-selected',
        'false',
      );
      await expect(mentionOptions.nth(1)).toHaveAttribute(
        'aria-selected',
        'true',
      );
      await expect(input).toHaveAttribute(
        'aria-activedescendant',
        'mention-suggestion-1',
      );

      await input.press('ArrowDown');
      await expect(mentionOptions.nth(2)).toHaveAttribute(
        'aria-selected',
        'true',
      );

      await input.press('ArrowUp');
      await expect(mentionOptions.nth(1)).toHaveAttribute(
        'aria-selected',
        'true',
      );
      const firstMemberNickname = (
        await mentionOptions.nth(1).locator('span').nth(1).innerText()
      ).trim();

      await input.press('Tab');

      // Then: Tab autocompleta @<nickname> con spazio finale e chiude il listbox
      await expect(mentionListbox).toHaveCount(0);
      await expect(input).toHaveValue(`@${firstMemberNickname} `);
      await expect(input).toBeFocused();

      // When: Alice verifica anche l'autocompletamento con Enter (senza inviare il messaggio)
      await input.fill('ciao @');
      await expect(mentionListbox).toBeVisible();
      await input.press('ArrowDown');
      await input.press('ArrowDown');
      await expect(mentionOptions.nth(2)).toHaveAttribute(
        'aria-selected',
        'true',
      );
      const secondMemberNickname = (
        await mentionOptions.nth(2).locator('span').nth(1).innerText()
      ).trim();
      await input.press('Enter');

      // Then: Enter inserisce la menzione senza inviare il messaggio
      await expect(mentionListbox).toHaveCount(0);
      await expect(input).toHaveValue(`ciao @${secondMemberNickname} `);

      // When: Alice riapre le menzioni e preme Escape
      await input.fill('@');
      await expect(mentionListbox).toBeVisible();
      await input.press('Escape');

      // Then: Escape chiude la tendina menzioni preservando il testo
      await expect(mentionListbox).toHaveCount(0);
      await expect(input).toHaveValue('@');

      // When: Alice verifica il ranking iniziale di :moon, poi seleziona 🌚 da :new_moon_with_face e invia
      await input.fill(':moon');
      const emojiListbox = alice.page.locator('.emoji-suggestions');
      await expect(emojiListbox).toBeVisible({ timeout: 15_000 });
      await expect(emojiListbox.getByRole('option').first()).not.toContainText(
        '🌚',
      );

      await input.fill(':new_moon_with_face');
      await expect(emojiListbox).toBeVisible({ timeout: 15_000 });
      const newMoonFaceOption = emojiListbox
        .getByRole('option')
        .filter({ hasText: '🌚' })
        .first();
      await expect(newMoonFaceOption).toBeVisible();
      await newMoonFaceOption.click();
      await expect(input).toHaveValue('🌚');
      await sendButton.click();
      await expect(input).toHaveValue('');

      // When: Alice digita nuovamente :moon dopo aver usato 🌚
      await input.fill(':moon');
      await expect(emojiListbox).toBeVisible({ timeout: 15_000 });

      // Then: 🌚 (:new_moon_with_face:) viene promossa al 1° posto assoluto in .emoji-suggestions
      const topMoonOption = emojiListbox.getByRole('option').first();
      await expect(topMoonOption).toContainText('🌚');
      await expect(topMoonOption).toContainText(':new_moon_with_face:');
    } finally {
      await closePersonas(alice, bob, carol);
    }
  });

  test('reazioni compatte subito sotto la bolla sopra <time> e maniglia drag chat fissate a piena altezza senza gap', async ({
    browser,
  }) => {
    test.setTimeout(120_000);

    // Given: Alice è connessa con Bob e Carol e invia un messaggio a Bob
    const [alice, bob, carol] = await Promise.all([
      createPersona(browser, 'alice_ux2'),
      createPersona(browser, 'bob_ux2'),
      createPersona(browser, 'carol_ux2'),
    ]);

    try {
      await matchContacts(alice, bob);
      await matchContacts(alice, carol);

      await openChatRow(alice.page, 'bob_ux2');
      await openChatRow(bob.page, 'alice_ux2');
      await sendText(alice.page, 'Messaggio verifica reazione compatta');

      const aliceMessage = alice.page.locator('article.message', {
        hasText: 'Messaggio verifica reazione compatta',
      });
      await expect(aliceMessage).toBeVisible({ timeout: 15_000 });

      // When: Alice aggiunge una reazione emoji al messaggio
      await openMessageContextMenu(
        alice.page,
        aliceMessage,
        aliceMessage.locator('p'),
      );
      await alice.page.getByRole('button', { name: 'Reagisci con 👍' }).click();

      const reactionsBar = aliceMessage.locator('.message-reactions');
      await expect(reactionsBar.locator('.reaction-pill')).toBeVisible({
        timeout: 15_000,
      });
      await settleLayout(alice.page);

      // Then: .message-reactions aderisce sotto la bolla (<= 8px) e resta strettamente sopra <time>
      const bubbleBox = await aliceMessage.locator('p').boundingBox();
      const reactionsBox = await reactionsBar.boundingBox();
      const timeBox = await aliceMessage.locator('time').boundingBox();
      expect(bubbleBox).toBeTruthy();
      expect(reactionsBox).toBeTruthy();
      expect(timeBox).toBeTruthy();

      const bubbleBottom = bubbleBox!.y + bubbleBox!.height;
      const reactionsGap = reactionsBox!.y - bubbleBottom;
      expect(reactionsGap).toBeGreaterThanOrEqual(-1);
      expect(reactionsGap).toBeLessThanOrEqual(8);
      expect(reactionsBox!.y + reactionsBox!.height).toBeLessThanOrEqual(
        timeBox!.y + 1,
      );

      // When: Alice fissa in alto sia Bob sia Carol
      await pinContactChat(alice.page, 'bob_ux2');
      await pinContactChat(alice.page, 'carol_ux2');
      await ensureConversationListVisible(alice.page);
      await settleLayout(alice.page);

      // Then: entrambe le righe in .pinned-chat-list hanno .pinned-drag-handle alta quanto .contact e gap zero
      const pinnedItems = alice.page.locator(
        '.pinned-chat-list .pinned-chat-item',
      );
      await expect(pinnedItems).toHaveCount(2);

      for (let index = 0; index < 2; index += 1) {
        const item = pinnedItems.nth(index);
        const contact = item.locator('.contact');
        const handle = item.locator('.pinned-drag-handle');
        await expect(contact).toBeVisible();
        await expect(handle).toBeVisible();

        const contactBox = await contact.boundingBox();
        const handleBox = await handle.boundingBox();
        expect(contactBox).toBeTruthy();
        expect(handleBox).toBeTruthy();

        expect(
          Math.abs(handleBox!.height - contactBox!.height),
          `pinned item ${index} handle height matches .contact height`,
        ).toBeLessThanOrEqual(1);
        expect(
          Math.abs(handleBox!.y - contactBox!.y),
          `pinned item ${index} handle aligns vertically with .contact`,
        ).toBeLessThanOrEqual(1);
        expect(
          Math.abs(handleBox!.x - (contactBox!.x + contactBox!.width)),
          `pinned item ${index} zero horizontal gap between .contact and .pinned-drag-handle`,
        ).toBeLessThanOrEqual(1);

        const itemGap = await item.evaluate(el => getComputedStyle(el).gap);
        expect(itemGap === '0px' || itemGap === 'normal').toBe(true);
      }
    } finally {
      await closePersonas(alice, bob, carol);
    }
  });

  test('Changelog accordion, Impostazioni contatto/gruppo a schede, Aggiungi membro multi-selezione e Aggiungi contatto mancante dal gruppo', async ({
    browser,
  }) => {
    test.setTimeout(150_000);

    // Given: Alice è connessa con Bob, Carol e Dave (Carol NON ha Bob in rubrica)
    const [alice, bob, carol, dave] = await Promise.all([
      createPersona(browser, 'alice_ux3'),
      createPersona(browser, 'bob_ux3'),
      createPersona(browser, 'carol_ux3'),
      createPersona(browser, 'dave_ux3'),
    ]);

    try {
      await matchContacts(alice, bob);
      await matchContacts(alice, carol);
      await matchContacts(alice, dave);

      // When: Alice apre "Novità e versioni"
      await ensureConversationListVisible(alice.page);
      await alice.page
        .locator('header.app-header button.changelog-trigger')
        .click();
      const changelogDialog = alice.page.getByRole('dialog', {
        name: 'Novità e versioni',
      });
      await expect(changelogDialog).toBeVisible();

      // Then: nessuna descrizione ridondante, nessun link GitHub nel dialogo, ultima versione espansa e precedente chiusa
      await expect(
        changelogDialog.getByText(
          'Cosa è cambiato in Tacitus versione dopo versione.',
        ),
      ).toHaveCount(0);
      await expect(
        changelogDialog.locator('a[href*="github.com"]'),
      ).toHaveCount(0);

      const releaseToggles = changelogDialog.locator(
        '.changelog-release-toggle',
      );
      const latestToggle = releaseToggles.nth(0);
      const olderToggle = releaseToggles.nth(1);
      await expect(latestToggle).toHaveAttribute('aria-expanded', 'true');
      await expect(olderToggle).toHaveAttribute('aria-expanded', 'false');

      // When: Alice clicca il toggle di una versione precedente
      await olderToggle.click();

      // Then: la versione precedente si espande mostrando le sue note
      await expect(olderToggle).toHaveAttribute('aria-expanded', 'true');
      const olderPanelId = await olderToggle.getAttribute('aria-controls');
      expect(olderPanelId).toBeTruthy();
      await expect(
        changelogDialog.locator(`[id="${olderPanelId}"]`),
      ).toBeVisible();

      await changelogDialog
        .getByRole('button', { name: 'Chiudi', exact: true })
        .last()
        .click();
      await expect(changelogDialog).toHaveCount(0);

      // When: Alice apre "Impostazioni del contatto" per Bob e naviga le 3 schede
      await openChatRow(alice.page, 'bob_ux3');
      await alice.page
        .getByRole('button', { name: 'Impostazioni del contatto', exact: true })
        .click();
      const contactDialog = alice.page.getByRole('dialog', {
        name: 'Impostazioni del contatto',
      });
      await expect(contactDialog).toBeVisible();

      // Then: Generali è attiva di default; Media mostra la sezione media; Gestione ospita Rimuovi e Blocca
      const generaliTab = contactDialog.getByRole('tab', {
        name: 'Generali',
        exact: true,
      });
      const mediaTab = contactDialog.getByRole('tab', {
        name: 'Media',
        exact: true,
      });
      const gestioneTab = contactDialog.getByRole('tab', {
        name: 'Gestione',
        exact: true,
      });
      await expect(generaliTab).toHaveAttribute('aria-selected', 'true');
      await expect(
        contactDialog.getByRole('checkbox', {
          name: 'Fissa chat in alto',
          exact: true,
        }),
      ).toBeVisible();
      await expect(
        contactDialog.getByRole('button', { name: 'Rimuovi contatto' }),
      ).toHaveCount(0);
      await expect(
        contactDialog.getByRole('button', { name: 'Blocca contatto' }),
      ).toHaveCount(0);

      await mediaTab.click();
      await expect(mediaTab).toHaveAttribute('aria-selected', 'true');
      await expect(contactDialog.locator('.chat-media-section')).toBeVisible();

      await gestioneTab.click();
      await expect(gestioneTab).toHaveAttribute('aria-selected', 'true');
      await expect(
        contactDialog.getByRole('button', {
          name: 'Rimuovi contatto',
          exact: true,
        }),
      ).toBeVisible();
      await expect(
        contactDialog.getByRole('button', {
          name: 'Blocca contatto',
          exact: true,
        }),
      ).toBeVisible();

      await contactDialog
        .getByRole('button', { name: 'Chiudi' })
        .last()
        .click();
      await expect(contactDialog).toHaveCount(0);

      // When: Alice crea un gruppo con il solo Bob e apre "Impostazioni del gruppo"
      await createGroupWithMembers(alice, 'Gruppo Multi 380', [bob]);
      await openChatRow(alice.page, 'Gruppo Multi 380');
      await alice.page
        .getByRole('button', { name: 'Impostazioni del gruppo', exact: true })
        .click();
      const aliceGroupDialog = alice.page.getByRole('dialog', {
        name: 'Impostazioni del gruppo',
      });
      await expect(aliceGroupDialog).toBeVisible();

      // Then: le 3 schede Membri / Media / Impostazioni funzionano e non esiste più alcuna sezione inline "Invita contatto"
      const groupMembersTab = aliceGroupDialog.getByRole('tab', {
        name: 'Membri',
        exact: true,
      });
      const groupMediaTab = aliceGroupDialog.getByRole('tab', {
        name: 'Media',
        exact: true,
      });
      const groupSettingsTab = aliceGroupDialog.getByRole('tab', {
        name: 'Impostazioni',
        exact: true,
      });
      await expect(groupMembersTab).toHaveAttribute('aria-selected', 'true');
      await expect(aliceGroupDialog.getByText(/Invita contatto/i)).toHaveCount(
        0,
      );
      await expect(
        aliceGroupDialog.getByRole('button', { name: /^Invita / }),
      ).toHaveCount(0);

      await groupMediaTab.click();
      await expect(groupMediaTab).toHaveAttribute('aria-selected', 'true');
      await expect(
        aliceGroupDialog.locator('.chat-media-section'),
      ).toBeVisible();

      await groupSettingsTab.click();
      await expect(groupSettingsTab).toHaveAttribute('aria-selected', 'true');
      await expect(
        aliceGroupDialog.getByRole('checkbox', {
          name: 'Fissa chat in alto',
          exact: true,
        }),
      ).toBeVisible();
      await expect(
        aliceGroupDialog.getByRole('button', {
          name: 'Elimina gruppo',
          exact: true,
        }),
      ).toBeVisible();

      // When: Alice torna su Membri, apre "Aggiungi membro" e seleziona sia Carol sia Dave
      await groupMembersTab.click();
      await aliceGroupDialog
        .getByRole('button', { name: 'Aggiungi membro', exact: true })
        .click();
      const addMembersDialog = alice.page.getByRole('dialog', {
        name: 'Aggiungi membri',
      });
      await expect(addMembersDialog).toBeVisible();
      await expect(
        addMembersDialog.getByRole('button', {
          name: 'Invita selezionati',
          exact: true,
        }),
      ).toBeDisabled();

      await addMembersDialog
        .getByRole('checkbox', { name: 'carol_ux3', exact: true })
        .check();
      await addMembersDialog
        .getByRole('checkbox', { name: 'dave_ux3', exact: true })
        .check();
      await addMembersDialog
        .getByRole('button', { name: 'Invita (2)', exact: true })
        .click();

      // Then: la modale di invito si chiude, entrambi risultano in attesa e accettano l'invito
      await expect(addMembersDialog).toHaveCount(0);
      await expect(
        aliceGroupDialog.getByRole('tab', { name: 'In attesa (2)' }),
      ).toBeVisible({ timeout: 10_000 });
      await aliceGroupDialog
        .getByRole('button', { name: 'Chiudi' })
        .last()
        .click();
      await expect(aliceGroupDialog).toHaveCount(0);

      await Promise.all(
        [carol, dave].map(async member => {
          await ensureConversationListVisible(member.page);
          const invite = member.page.locator('.group-invite', {
            hasText: 'Gruppo Multi 380',
          });
          await expect(invite).toBeVisible({ timeout: 15_000 });
          await invite
            .getByRole('button', { name: 'Accetta', exact: true })
            .click();
        }),
      );

      await openChatRow(carol.page, 'Gruppo Multi 380');
      await expect(
        carol.page.locator('.conversation-title').getByText('4 online'),
      ).toBeVisible({ timeout: 20_000 });

      // When: Carol (senza Bob tra i contatti) apre "Impostazioni del gruppo" e clicca "Aggiungi" sulla riga di Bob
      await carol.page
        .getByRole('button', { name: 'Impostazioni del gruppo', exact: true })
        .click();
      const carolGroupDialog = carol.page.getByRole('dialog', {
        name: 'Impostazioni del gruppo',
      });
      await expect(carolGroupDialog).toBeVisible();

      const addBobButton = carolGroupDialog.getByRole('button', {
        name: 'Aggiungi contatto bob_ux3',
        exact: true,
      });
      await expect(addBobButton).toBeVisible();
      await expect(addBobButton).toContainText('Aggiungi');
      await expect(
        carolGroupDialog.getByRole('button', {
          name: 'Aggiungi contatto alice_ux3',
          exact: true,
        }),
      ).toHaveCount(0);

      await addBobButton.click();

      // Then: la riga di Bob passa a "Richiesta inviata" e Bob riceve la richiesta di contatto da Carol
      const bobRow = carolGroupDialog.locator('.group-member-row', {
        hasText: 'bob_ux3',
      });
      await expect(bobRow.locator('.group-member-request-sent')).toContainText(
        'Richiesta inviata',
        { timeout: 10_000 },
      );

      await carolGroupDialog
        .getByRole('button', { name: 'Chiudi' })
        .last()
        .click();

      await ensureConversationListVisible(bob.page);
      const bobIncomingRequest = bob.page.locator('.contact-request', {
        hasText: 'carol_ux3',
      });
      await expect(bobIncomingRequest).toBeVisible({ timeout: 15_000 });
      await expect(bobIncomingRequest).toContainText('Richiesta di contatto');
    } finally {
      await closePersonas(alice, bob, carol, dave);
    }
  });
});
