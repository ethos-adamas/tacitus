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
  nickname: string;
  page: Page;
  tacitusId: string;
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

const backToListIfVisible = async (page: Page): Promise<void> => {
  const backButton = page.getByRole('button', {
    name: 'Torna alle conversazioni',
  });
  if (await backButton.isVisible()) {
    await backButton.click();
  }
};

const leaveActiveConversation = async (page: Page): Promise<void> => {
  const backButton = page.getByRole('button', {
    name: 'Torna alle conversazioni',
  });
  if (await backButton.isVisible()) {
    await backButton.click();
    return;
  }
  await page
    .locator('footer.local-identity')
    .getByRole('button', { name: /^Messaggi salvati/ })
    .click();
  await expect(page.locator('.conversation-title')).toContainText(
    'Messaggi salvati',
  );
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

const createPng = async (
  page: Page,
  color: string,
  width = 800,
  height = 600,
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

const triggerTouchScrollDrag = async (
  page: Page,
  target: Locator,
): Promise<void> => {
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
    await session.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [{ id: 1, x, y: y - 40 }],
    });
    await new Promise(resolve => setTimeout(resolve, 480));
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
    await triggerLongPress(page, touchTarget ?? messageBubble.locator('time'));
    return;
  }
  await messageBubble.click({ button: 'right' });
  await expect(page.locator('.message-context-popover')).toBeVisible();
};

const sendText = async (page: Page, text: string): Promise<void> => {
  await page.getByLabel('Messaggio', { exact: true }).fill(text);
  await page.getByRole('button', { name: 'Invia', exact: true }).click();
};

test.describe('Tacitus 2.1.0 — Risposte, Reazioni, Foto di Gruppo & Mobile UX', () => {
  test('flusso 1-a-1 desktop: risposta citata, reazione, badge non letti, salto al messaggio e top-6 adattiva dal picker completo', async ({
    browser,
  }) => {
    test.skip(
      test.info().project.name !== 'chromium-desktop',
      'Flusso desktop con tasto destro.',
    );
    test.setTimeout(90_000);

    // Given: Alice matches Bob and Carol, sends a target message and filler messages so the chat scrolls
    const alice = await createPersona(browser, 'alice_210d');
    const bob = await createPersona(browser, 'bob_210d');
    const carol = await createPersona(browser, 'carol_210d');
    await matchContacts(alice, bob);
    await matchContacts(alice, carol);

    await alice.page.getByRole('button', { name: /bob_210d/ }).click();
    await sendText(alice.page, 'Messaggio originale da citare');
    for (let index = 1; index <= 10; index += 1) {
      await sendText(
        alice.page,
        `Messaggio di riempimento ${index}\nSeconda riga\nTerza riga`,
      );
    }

    await bob.page.getByRole('button', { name: /alice_210d/ }).click();
    await expect(
      bob.page.getByText('Messaggio originale da citare', { exact: true }),
    ).toBeVisible({ timeout: 15_000 });
    await expect(bob.page.getByText(/Messaggio di riempimento 10/)).toBeVisible(
      { timeout: 15_000 },
    );

    // Switch Alice away from Bob's chat so Bob's reply and reaction generate sidebar unread counts
    await alice.page.getByRole('button', { name: /carol_210d/ }).click();

    // When: Bob right-clicks Alice's original message to reply and to react
    const bobOriginalMessage = bob.page.locator('article.message', {
      has: bob.page.locator('p', {
        hasText: /^Messaggio originale da citare$/,
      }),
    });
    await openMessageContextMenu(bob.page, bobOriginalMessage);

    const bobPopover = bob.page.locator('.message-context-popover');
    await expect(bobPopover.locator('.reaction-bar-emoji')).toHaveCount(6);
    const bobActions = bobPopover.locator('.message-context-actions button');
    await expect(bobActions).toHaveText([
      'Rispondi',
      'Copia testo',
      'Inoltra',
      'Salva nei messaggi salvati',
      'Seleziona',
      'Fissa messaggio',
    ]);

    await bobActions.filter({ hasText: 'Rispondi' }).click();
    await expect(bob.page.locator('.reply-banner')).toContainText(
      'Rispondi a alice_210d',
    );
    await expect(bob.page.locator('.reply-banner')).toContainText(
      'Messaggio originale da citare',
    );

    await sendText(bob.page, 'Ecco la risposta mirata');
    const bobReplyMessage = bob.page.locator('article.message', {
      hasText: 'Ecco la risposta mirata',
    });
    await expect(bobReplyMessage.locator('.reply-quote')).toContainText(
      'alice_210d',
    );
    await expect(bobReplyMessage.locator('.reply-quote')).toContainText(
      'Messaggio originale da citare',
    );

    await openMessageContextMenu(bob.page, bobOriginalMessage);
    await bob.page.getByRole('button', { name: 'Reagisci con 👍' }).click();
    await expect(
      bobOriginalMessage.locator('.reaction-pill', { hasText: '👍' }),
    ).toHaveAttribute('aria-pressed', 'true');

    // Then: Alice sees the sidebar unread badge (1 reply + 1 reaction), opens Bob's chat, and sees quote, pill, and jump button
    const bobSidebarButton = alice.page.getByRole('button', {
      name: /bob_210d, Online/,
    });
    await expect(bobSidebarButton.locator('.unread')).toHaveText('2', {
      timeout: 15_000,
    });

    await bobSidebarButton.click();
    await expect(bobSidebarButton.locator('.unread')).toHaveCount(0);

    const aliceReplyMessage = alice.page.locator('article.message', {
      hasText: 'Ecco la risposta mirata',
    });
    await expect(aliceReplyMessage).toBeVisible();
    await expect(aliceReplyMessage.locator('.reply-quote')).toContainText('Tu');
    await expect(aliceReplyMessage.locator('.reply-quote')).toContainText(
      'Messaggio originale da citare',
    );

    const aliceOriginalMessage = alice.page.locator('article.message', {
      has: alice.page.locator('p', {
        hasText: /^Messaggio originale da citare$/,
      }),
    });
    await expect(
      aliceOriginalMessage.locator('.reaction-pill', { hasText: '👍' }),
    ).toBeVisible();

    const jumpButton = alice.page.getByRole('button', {
      name: 'Vai al messaggio con nuova reazione',
    });
    await expect(jumpButton).toBeVisible();
    await expect(jumpButton.locator('.unread-reaction-count')).toHaveText('1');

    // When: Alice clicks the jump button
    await jumpButton.click();

    // Then: original message scrolls into view with highlight and unread reaction queue clears
    await expect(aliceOriginalMessage).toBeInViewport();
    await expect(aliceOriginalMessage).toHaveClass(/message-highlighted/);
    await expect(jumpButton).toHaveCount(0);

    // And: Alice clicks the reply quote to jump back to the original message as well
    await aliceReplyMessage.scrollIntoViewIfNeeded();
    await aliceReplyMessage.locator('.reply-quote').click();
    await expect(aliceOriginalMessage).toBeInViewport();
    await expect(aliceOriginalMessage).toHaveClass(/message-highlighted/);

    // When: Alice reacts to Bob's reply using the full emoji picker
    await openMessageContextMenu(alice.page, aliceReplyMessage);
    const alicePopover = alice.page.locator('.message-context-popover');
    await expect(
      alicePopover.locator('.reaction-bar-emoji').first(),
    ).toHaveText('👍');

    await alice.page.getByRole('button', { name: 'Altre emoji' }).click();
    const picker = alice.page.locator('.message-context-picker emoji-picker');
    await expect(picker.locator('.emoji-menu').first()).toBeVisible();
    await picker.getByRole('combobox').fill('rocket');
    await picker.locator('#search-results button', { hasText: /^🚀$/ }).click();

    // Then: menu closes, both peers see 🚀 pill, and next menu open shows 🚀 first in adaptive top-6
    await expect(alicePopover).toHaveCount(0);
    await expect(
      aliceReplyMessage.locator('.reaction-pill', { hasText: /^🚀$/ }),
    ).toHaveAttribute('aria-pressed', 'true');
    await expect(
      bobReplyMessage.locator('.reaction-pill', { hasText: /^🚀$/ }),
    ).toBeVisible({ timeout: 15_000 });

    await openMessageContextMenu(alice.page, aliceReplyMessage);
    await expect(
      alice.page.locator('.message-context-picker emoji-picker'),
    ).toHaveCount(0);
    await expect(alicePopover.locator('.reaction-bar-emoji')).toHaveCount(6);
    await expect(
      alicePopover.locator('.reaction-bar-emoji').first(),
    ).toHaveText(/^🚀$/);

    await closePersonas(alice, bob, carol);
  });

  test('flusso di Gruppo: invio album foto nel Gruppo, PhotoViewer, risposta citata all’album e reazione con salto', async ({
    browser,
  }) => {
    test.setTimeout(90_000);

    // Given: Alice and Bob form a group and exchange Sender Keys
    const alice = await createPersona(browser, 'alice_grp210');
    const bob = await createPersona(browser, 'bob_grp210');
    await matchContacts(alice, bob);

    await alice.page
      .getByRole('button', { name: 'Crea gruppo', exact: true })
      .click();
    await alice.page.getByLabel('Nome del gruppo').fill('Gruppo Album 210');
    await alice.page.getByRole('checkbox', { name: 'bob_grp210' }).check();
    await alice.page
      .getByRole('dialog')
      .getByRole('button', { name: 'Crea gruppo' })
      .click();

    const bobInvite = bob.page.locator('.group-invite', {
      hasText: 'Gruppo Album 210',
    });
    await expect(bobInvite).toBeVisible({ timeout: 15_000 });
    await bobInvite.getByRole('button', { name: 'Accetta' }).click();
    await openGroupIfClosed(bob.page, 'Gruppo Album 210');

    await expect(
      alice.page.locator('.conversation-title').getByText('2 online'),
    ).toBeVisible({ timeout: 15_000 });
    await expect(
      bob.page.locator('.conversation-title').getByText('2 online'),
    ).toBeVisible({ timeout: 15_000 });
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

    // When: Alice sends a 2-photo album in the group
    const files = [
      {
        name: 'gruppo-foto-1.png',
        mimeType: 'image/png',
        buffer: Buffer.from(
          await createPng(alice.page, '#2f8f67', 800, 600),
          'base64',
        ),
      },
      {
        name: 'gruppo-foto-2.png',
        mimeType: 'image/png',
        buffer: Buffer.from(
          await createPng(alice.page, '#8f2f5f', 600, 800),
          'base64',
        ),
      },
    ];
    await alice.page.getByLabel('Scegli foto').setInputFiles(files);
    await alice.page.getByRole('button', { name: 'Invia album' }).click();

    // Then: Bob receives and renders AlbumGallery and can inspect photos in PhotoViewer
    await expect(bob.page.locator('.album-gallery img')).toHaveCount(2, {
      timeout: 30_000,
    });
    await expect(alice.page.locator('.album-gallery img')).toHaveCount(2, {
      timeout: 15_000,
    });

    await bob.page.getByRole('button', { name: 'Apri foto 1' }).click();
    const viewer = bob.page.getByRole('dialog');
    await expect(viewer.locator('.photo-viewer-image')).toHaveAttribute(
      'alt',
      'Foto 1',
    );
    await expect(viewer.locator('.photo-viewer-count')).toHaveText('1 / 2');
    await viewer.getByRole('button', { name: 'Chiudi' }).click();
    await expect(viewer).toHaveCount(0);

    // When: Alice leaves the group chat before Bob replies to the group album and reacts to it
    await leaveActiveConversation(alice.page);

    const bobAlbumMessage = bob.page.locator('article.message', {
      has: bob.page.locator('.album-gallery'),
    });
    await openMessageContextMenu(
      bob.page,
      bobAlbumMessage,
      bobAlbumMessage.locator('time'),
    );
    await bob.page
      .getByRole('button', { name: 'Rispondi', exact: true })
      .click();
    await expect(bob.page.locator('.reply-banner')).toContainText(
      'Rispondi a alice_grp210',
    );
    await expect(bob.page.locator('.reply-banner')).toContainText(
      'Album (2 foto)',
    );
    await sendText(bob.page, 'Foto ricevute nel gruppo!');

    await openMessageContextMenu(
      bob.page,
      bobAlbumMessage,
      bobAlbumMessage.locator('time'),
    );
    await bob.page.getByRole('button', { name: 'Reagisci con ❤️' }).click();

    // Then: Alice sees the unread badge (1 reply + 1 reaction), reopens the group, and sees the quote, ❤️ pill, and jump button
    const aliceGroupButton = alice.page.getByRole('button', {
      name: /^Gruppo Album 210,/,
    });
    await expect(aliceGroupButton.locator('.unread')).toHaveText('2', {
      timeout: 15_000,
    });
    await aliceGroupButton.click();

    const aliceReply = alice.page.locator('article.message', {
      hasText: 'Foto ricevute nel gruppo!',
    });
    await expect(aliceReply).toBeVisible({ timeout: 15_000 });
    await expect(aliceReply.locator('.reply-quote')).toContainText('Tu');
    await expect(aliceReply.locator('.reply-quote')).toContainText(
      'Album (2 foto)',
    );

    const aliceAlbumMessage = alice.page.locator('article.message', {
      has: alice.page.locator('.album-gallery'),
    });
    await expect(
      aliceAlbumMessage.locator('.reaction-pill', { hasText: '❤️' }),
    ).toBeVisible({ timeout: 15_000 });

    const jumpButton = alice.page.getByRole('button', {
      name: 'Vai al messaggio con nuova reazione',
    });
    await expect(jumpButton).toBeVisible();
    await expect(jumpButton.locator('.unread-reaction-count')).toHaveText('1');
    await jumpButton.click();
    await expect(aliceAlbumMessage).toHaveClass(/message-highlighted/);
    await expect(jumpButton).toHaveCount(0);

    await closePersonas(alice, bob);
  });

  test('flusso mobile: viewport anti-zoom, font >= 16px, contrasto ::selection, overlay Telegram sfocato e scroll tastiera', async ({
    browser,
  }) => {
    test.skip(
      test.info().project.name !== 'chromium-mobile',
      'Verifica viewport touch e overlay mobile.',
    );
    test.setTimeout(90_000);

    const { viewport, isMobile, hasTouch, deviceScaleFactor, userAgent } =
      test.info().project.use;

    // Given: landing viewport meta locks zoom and landing input has >= 16px computed font-size
    const aliceContext = await browser.newContext({
      viewport,
      isMobile,
      hasTouch,
      deviceScaleFactor,
      userAgent,
    });
    const alicePage = await aliceContext.newPage();
    await alicePage.goto('/');

    const viewportContent = await alicePage
      .locator('meta[name="viewport"]')
      .getAttribute('content');
    expect(viewportContent).toContain('maximum-scale=1.0');
    expect(viewportContent).toContain('user-scalable=no');

    const landingInputFontSize = await alicePage
      .getByLabel('Nickname', { exact: true })
      .evaluate(el => Number.parseFloat(getComputedStyle(el).fontSize));
    expect(landingInputFontSize).toBeGreaterThanOrEqual(16);

    await alicePage
      .getByLabel('Nickname', { exact: true })
      .fill('alice_mob210');
    await alicePage.getByRole('button', { name: 'Crea identità' }).click();
    await expect(alicePage.locator('footer.local-identity')).toHaveAttribute(
      'data-connection',
      'online',
      { timeout: 15_000 },
    );

    // Check <select> font-size >= 16px in Settings before matching
    await alicePage.getByLabel('Impostazioni', { exact: true }).click();
    const selectFontSize = await alicePage
      .getByLabel('Tema')
      .evaluate(el => Number.parseFloat(getComputedStyle(el).fontSize));
    expect(selectFontSize).toBeGreaterThanOrEqual(16);
    const aliceTacitusId = await alicePage
      .locator('.settings-content .identity code')
      .innerText();
    await alicePage.keyboard.press('Escape');

    const alice: Persona = {
      context: aliceContext,
      nickname: 'alice_mob210',
      page: alicePage,
      tacitusId: aliceTacitusId,
    };
    const bob = await createPersona(browser, 'bob_mob210');
    await matchContacts(alice, bob);

    await alice.page.getByRole('button', { name: /bob_mob210/ }).click();
    await bob.page.getByRole('button', { name: /alice_mob210/ }).click();

    const composerFontSize = await alice.page
      .getByLabel('Messaggio', { exact: true })
      .evaluate(el => Number.parseFloat(getComputedStyle(el).fontSize));
    expect(composerFontSize).toBeGreaterThanOrEqual(16);

    // Send enough messages so mobile chat overflows vertically
    for (let index = 1; index <= 12; index += 1) {
      await sendText(
        alice.page,
        `Messaggio mobile ${index}\nSeconda riga\nTerza riga`,
      );
    }
    await sendText(bob.page, 'Ultimo messaggio visibile');
    const lastMessage = alice.page.locator('.messages .message').last();
    await expect(lastMessage).toContainText('Ultimo messaggio visibile', {
      timeout: 15_000,
    });

    // Then: ::selection token & background differ from --outgoing bubble background
    const selectionCheck = await alice.page.evaluate(() => {
      const rootStyle = getComputedStyle(document.documentElement);
      const outgoing = rootStyle.getPropertyValue('--outgoing').trim();
      const selectionBg = rootStyle.getPropertyValue('--selection-bg').trim();
      const selectionInk = rootStyle.getPropertyValue('--selection-ink').trim();
      const probe = document.createElement('span');
      probe.style.backgroundColor = 'var(--selection-bg)';
      document.body.append(probe);
      const resolvedSelectionBg = getComputedStyle(probe).backgroundColor;
      probe.remove();
      const outgoingParagraph = document.querySelector('.message.outgoing p')!;
      const bubbleBg = getComputedStyle(outgoingParagraph).backgroundColor;
      const selectionPseudoBg = getComputedStyle(
        outgoingParagraph,
        '::selection',
      ).backgroundColor;
      return {
        outgoing,
        selectionBg,
        selectionInk,
        resolvedSelectionBg,
        bubbleBg,
        selectionPseudoBg,
      };
    });
    expect(selectionCheck.outgoing).not.toBe('');
    expect(selectionCheck.selectionBg).not.toBe('');
    expect(selectionCheck.selectionInk).not.toBe('');
    expect(selectionCheck.selectionBg).not.toBe(selectionCheck.outgoing);
    expect(selectionCheck.selectionPseudoBg).toBe(
      selectionCheck.resolvedSelectionBg,
    );
    expect(selectionCheck.selectionPseudoBg).not.toBe(selectionCheck.bubbleBg);

    // When: touch scrolling (>10px move) does NOT open the long-press overlay
    await triggerTouchScrollDrag(alice.page, lastMessage.locator('p'));
    await expect(
      alice.page.locator('.message-context-backdrop.mobile'),
    ).toHaveCount(0);

    // When: touch long-press opens the blurred Telegram overlay
    await triggerLongPress(alice.page, lastMessage.locator('p'));

    const mobileBackdrop = alice.page.locator(
      '.message-context-backdrop.mobile',
    );
    await expect(mobileBackdrop).toBeVisible();
    const backdropFilter = await mobileBackdrop.evaluate(el => {
      const style = getComputedStyle(el);
      return (
        style.backdropFilter ||
        (style as CSSStyleDeclaration & { webkitBackdropFilter?: string })
          .webkitBackdropFilter ||
        ''
      );
    });
    expect(backdropFilter).toContain('blur(12px)');

    const isolatedBubble = alice.page.locator(
      '.message-context-preview .message',
    );
    await expect(isolatedBubble).not.toHaveAttribute('data-selectable', 'true');
    await expect(isolatedBubble.locator('p')).toHaveAttribute(
      'data-selectable',
      'true',
    );
    await expect(isolatedBubble).toHaveCSS('user-select', 'none');
    await expect(isolatedBubble.locator('time')).toHaveCSS(
      'user-select',
      'none',
    );
    await expect(alice.page.locator('.message-context-actions')).toHaveCSS(
      'user-select',
      'none',
    );
    const selectability = await alice.page.evaluate(() => {
      const isolated = document.querySelector(
        '.message-context-preview .message p',
      )!;
      const behind = document.querySelector('.messages .message p')!;
      return {
        isolatedUserSelect: getComputedStyle(isolated).userSelect,
        behindUserSelect: getComputedStyle(behind).userSelect,
      };
    });
    expect(selectability.isolatedUserSelect).toBe('text');
    expect(selectability.behindUserSelect).toBe('none');

    const mobileActions = alice.page.locator('.message-context-actions button');
    for (const action of await mobileActions.all())
      await expect(action).toHaveCSS('user-select', 'none');
    await expect(mobileActions).toHaveText([
      'Rispondi',
      'Copia testo',
      'Inoltra',
      'Salva nei messaggi salvati',
      'Seleziona',
      'Fissa messaggio',
    ]);
    for (const forbidden of [
      'Elimina',
      'Copy',
      'Pin',
      'Forward',
      'Delete',
      'Select',
    ]) {
      await expect(
        alice.page.locator('.message-context-sheet').getByText(forbidden),
      ).toHaveCount(0);
    }

    // Dismiss overlay cleanly via Escape and scroll to top to test keyboard focus scroll-to-bottom
    await alice.page.keyboard.press('Escape');
    await expect(mobileBackdrop).toHaveCount(0);

    await alice.page.locator('.messages').evaluate(el => {
      el.scrollTop = 0;
    });
    const scrolledTop = await alice.page
      .locator('.messages')
      .evaluate(el => el.scrollTop);
    expect(scrolledTop).toBe(0);

    // When: focusing the composer and shrinking viewport (virtual keyboard opening)
    await alice.page.getByLabel('Messaggio', { exact: true }).focus();
    await alice.page.setViewportSize({ width: 412, height: 480 });

    // Then: last message stays scrolled into view at the bottom above the composer
    await expect
      .poll(() =>
        alice.page
          .locator('.messages')
          .evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop),
      )
      .toBeLessThanOrEqual(2);

    const messagesBox = await alice.page.locator('.messages').boundingBox();
    const lastMessageBox = await lastMessage.boundingBox();
    expect(messagesBox).toBeTruthy();
    expect(lastMessageBox).toBeTruthy();
    expect(lastMessageBox!.y + lastMessageBox!.height).toBeLessThanOrEqual(
      messagesBox!.y + messagesBox!.height + 2,
    );
    await expect(lastMessage).toBeInViewport();

    await closePersonas(alice, bob);
  });
});

test.describe('Tacitus 2.2.0 — UX Polish, Smart Scroll, Reazioni Gruppo & Stabilità Mobile', () => {
  test('sidebar desktop: invito di gruppo visibile a barra ridotta, espansione al clic e impostazioni contatto dal titolo 1-a-1', async ({
    browser,
  }) => {
    test.skip(
      test.info().project.name !== 'chromium-desktop',
      'La sidebar desktop riducibile è attiva sopra 720px.',
    );
    test.setTimeout(90_000);

    // Given: Alice and Bob match; Bob collapses his sidebar before Alice creates a group inviting him
    const alice = await createPersona(browser, 'alice_220hdr');
    const bob = await createPersona(browser, 'bob_220hdr');
    await matchContacts(alice, bob);

    await bob.page
      .getByRole('button', { name: 'Riduci contatti', exact: true })
      .click();
    await expect(
      bob.page.getByRole('button', { name: 'Espandi contatti', exact: true }),
    ).toHaveAttribute('aria-expanded', 'false');

    // When: Alice opens Bob's 1-to-1 chat and clicks Bob's name in the conversation header
    await alice.page
      .locator('#conversation-list')
      .getByRole('button', { name: /bob_220hdr/ })
      .click();
    await alice.page
      .locator('.conversation-title')
      .getByRole('button', { name: 'bob_220hdr', exact: true })
      .click();

    // Then: Contact settings dialog opens with Bob's details
    const contactSettingsDialog = alice.page.getByRole('dialog', {
      name: 'Impostazioni del contatto',
    });
    await expect(contactSettingsDialog).toBeVisible();
    await expect(contactSettingsDialog.getByText(bob.tacitusId)).toBeVisible();
    await alice.page.keyboard.press('Escape');
    await expect(contactSettingsDialog).toHaveCount(0);

    // When: Alice creates a group inviting Bob while Bob's sidebar is collapsed
    await alice.page
      .getByRole('button', { name: 'Crea gruppo', exact: true })
      .click();
    await alice.page.getByLabel('Nome del gruppo').fill('Gruppo Barra 220');
    await alice.page.getByRole('checkbox', { name: 'bob_220hdr' }).check();
    await alice.page
      .getByRole('dialog')
      .getByRole('button', { name: 'Crea gruppo' })
      .click();

    // Then: Bob sees a visible invite button with the '!' badge in the collapsed sidebar
    const collapsedInviteButton = bob.page
      .locator('#conversation-list')
      .getByRole('button', {
        name: 'Invito al gruppo Gruppo Barra 220 da alice_220hdr, espandi per rispondere',
      });
    await expect(collapsedInviteButton).toBeVisible({ timeout: 15_000 });
    const inviteBadge = collapsedInviteButton.locator('.invite-badge');
    await expect(inviteBadge).toBeVisible();
    await expect(inviteBadge).toHaveText('!');

    // When: Bob clicks the collapsed invite indicator
    await collapsedInviteButton.click();

    // Then: the sidebar expands and reveals Accetta and Rifiuta buttons
    await expect(
      bob.page.getByRole('button', { name: 'Riduci contatti', exact: true }),
    ).toHaveAttribute('aria-expanded', 'true');
    const expandedInvite = bob.page.locator('.group-invite', {
      hasText: 'Gruppo Barra 220',
    });
    await expect(
      expandedInvite.getByRole('button', { name: 'Accetta', exact: true }),
    ).toBeVisible();
    await expect(
      expandedInvite.getByRole('button', { name: 'Rifiuta', exact: true }),
    ).toBeVisible();

    await closePersonas(alice, bob);
  });

  test('scroll intelligente 1-a-1: mantiene posizione se scrollato in alto, mostra «Nuovi messaggi» (1) e scorre in fondo al clic', async ({
    browser,
  }) => {
    test.setTimeout(90_000);

    // Given: Alice matches Bob and Carol, opens Bob's 1-to-1 chat with enough messages to overflow vertically
    const alice = await createPersona(browser, 'alice_scr220');
    const bob = await createPersona(browser, 'bob_scr220');
    const carol = await createPersona(browser, 'carol_scr220');
    await matchContacts(alice, bob);
    await matchContacts(alice, carol);

    await alice.page
      .locator('#conversation-list')
      .getByRole('button', { name: /bob_scr220/ })
      .click();
    await bob.page
      .locator('#conversation-list')
      .getByRole('button', { name: /alice_scr220/ })
      .click();

    await expect(
      alice.page.getByLabel('Messaggio', { exact: true }),
    ).toHaveAttribute('enterkeyhint', 'send');

    await alice.page
      .locator('.conversation-title')
      .getByRole('button', { name: 'bob_scr220', exact: true })
      .click();
    const contactSettingsDialog = alice.page.getByRole('dialog', {
      name: 'Impostazioni del contatto',
    });
    await expect(contactSettingsDialog).toBeVisible();
    await alice.page.keyboard.press('Escape');
    await expect(contactSettingsDialog).toHaveCount(0);

    for (let index = 1; index <= 14; index += 1) {
      await sendText(
        alice.page,
        `Messaggio storico ${index}\nSeconda riga\nTerza riga`,
      );
    }
    await expect(bob.page.getByText(/Messaggio storico 14/)).toBeVisible({
      timeout: 15_000,
    });

    // Scroll Alice up to read older messages (well above the 80px near-bottom threshold)
    const messagesBox = alice.page.locator('.messages');
    await expect
      .poll(() => messagesBox.evaluate(el => el.scrollHeight - el.clientHeight))
      .toBeGreaterThan(200);
    await messagesBox.evaluate(el => {
      el.scrollTop = 120;
      el.dispatchEvent(new Event('scroll'));
    });
    await expect
      .poll(() => messagesBox.evaluate(el => el.scrollTop))
      .toBeGreaterThanOrEqual(118);

    // Then: even before any new message arrives, «Torna in fondo» button appears without a badge
    const returnToBottom = alice.page.getByRole('button', {
      name: 'Torna in fondo',
    });
    await expect(returnToBottom).toBeVisible();
    await expect(returnToBottom.locator('.new-messages-count')).toHaveCount(0);

    // When: Alice switches to Carol's chat and returns to Bob's chat (full unmount & remount)
    await backToListIfVisible(alice.page);
    await alice.page
      .locator('#conversation-list')
      .getByRole('button', { name: /carol_scr220/ })
      .click();
    await expect(
      alice.page
        .locator('.conversation-title')
        .getByRole('button', { name: 'carol_scr220', exact: true }),
    ).toBeVisible();
    await backToListIfVisible(alice.page);
    await alice.page
      .locator('#conversation-list')
      .getByRole('button', { name: /bob_scr220/ })
      .click();

    // Then: Bob's chat stays at the exact scroll position (~120) with «Torna in fondo» still visible
    await expect
      .poll(() => messagesBox.evaluate(el => el.scrollTop))
      .toBeGreaterThanOrEqual(115);
    expect(await messagesBox.evaluate(el => el.scrollTop)).toBeLessThanOrEqual(
      125,
    );
    await expect(returnToBottom).toBeVisible();

    // And: position also persists locally across page reload when returning to the same chat
    await alice.page.reload();
    await expect(alice.page.locator('footer.local-identity')).toHaveAttribute(
      'data-connection',
      'online',
      { timeout: 15_000 },
    );
    await alice.page
      .locator('#conversation-list')
      .getByRole('button', { name: /bob_scr220/ })
      .click();
    await expect
      .poll(() => messagesBox.evaluate(el => el.scrollTop))
      .toBeGreaterThanOrEqual(115);
    await expect(returnToBottom).toBeVisible();

    // When: Bob sends a new incoming message while Alice is scrolled up
    await sendText(bob.page, 'Nuovo messaggio mentre leggi sopra');
    await expect(
      alice.page.getByText('Nuovo messaggio mentre leggi sopra', {
        exact: true,
      }),
    ).toBeVisible({ timeout: 15_000 });

    // Then: Alice's scrollTop stays put and the floating jump button shows count 1
    const jumpNewMessages = alice.page.getByRole('button', {
      name: 'Vai ai nuovi messaggi',
    });
    await expect(jumpNewMessages).toBeVisible();
    await expect(jumpNewMessages.locator('.new-messages-count')).toHaveText(
      '1',
    );
    const preservedScrollTop = await messagesBox.evaluate(el => el.scrollTop);
    expect(preservedScrollTop).toBeGreaterThanOrEqual(115);
    expect(preservedScrollTop).toBeLessThanOrEqual(125);

    // When: Alice clicks «Nuovi messaggi»
    await jumpNewMessages.click();

    // Then: view scrolls to the bottom and clears the button
    await expect(jumpNewMessages).toHaveCount(0);
    await expect(returnToBottom).toHaveCount(0);
    await expect
      .poll(() =>
        messagesBox.evaluate(
          el => el.scrollHeight - el.clientHeight - el.scrollTop,
        ),
      )
      .toBeLessThanOrEqual(2);
    await expect(
      alice.page.getByText('Nuovo messaggio mentre leggi sopra', {
        exact: true,
      }),
    ).toBeInViewport();

    // And: after jumping to bottom, switching away and back keeps Bob's chat at the bottom
    await backToListIfVisible(alice.page);
    await alice.page
      .locator('#conversation-list')
      .getByRole('button', { name: /carol_scr220/ })
      .click();
    await backToListIfVisible(alice.page);
    await alice.page
      .locator('#conversation-list')
      .getByRole('button', { name: /bob_scr220/ })
      .click();
    await expect
      .poll(() =>
        messagesBox.evaluate(
          el => el.scrollHeight - el.clientHeight - el.scrollTop,
        ),
      )
      .toBeLessThanOrEqual(2);
    await expect(returnToBottom).toHaveCount(0);

    await closePersonas(alice, bob, carol);
  });

  test('reazioni 1-a-1 vs Gruppo (Opzione A): toggle diretto 1-a-1 e popover con nomi autori e toggle interno nel Gruppo', async ({
    browser,
  }) => {
    test.setTimeout(90_000);

    // Given: Alice and Bob exchange a 1-to-1 message and Bob reacts with 👍
    const alice = await createPersona(browser, 'alice_rx220');
    const bob = await createPersona(browser, 'bob_rx220');
    await matchContacts(alice, bob);

    await alice.page
      .locator('#conversation-list')
      .getByRole('button', { name: /bob_rx220/ })
      .click();
    await bob.page
      .locator('#conversation-list')
      .getByRole('button', { name: /alice_rx220/ })
      .click();

    await sendText(alice.page, 'Messaggio 1a1 reazione diretta');
    const bobDirectMsg = bob.page.locator('article.message', {
      hasText: 'Messaggio 1a1 reazione diretta',
    });
    await expect(bobDirectMsg).toBeVisible({ timeout: 15_000 });

    await leaveActiveConversation(alice.page);
    await openMessageContextMenu(
      bob.page,
      bobDirectMsg,
      bobDirectMsg.locator('p'),
    );
    await bob.page.getByRole('button', { name: 'Reagisci con 👍' }).click();

    // When: Alice reopens Bob's chat, verifies the unread-reaction button does not overlap the reaction pill, clears it, and clicks the pill
    const bobSidebarButton = alice.page
      .locator('#conversation-list')
      .getByRole('button', { name: /bob_rx220/ });
    await expect(bobSidebarButton.locator('.unread')).toHaveText('1', {
      timeout: 15_000,
    });
    await bobSidebarButton.click();

    const aliceDirectMsg = alice.page.locator('article.message', {
      hasText: 'Messaggio 1a1 reazione diretta',
    });
    const aliceDirectPill = aliceDirectMsg.locator('.reaction-pill', {
      hasText: '👍',
    });
    await expect(aliceDirectPill).toBeVisible({ timeout: 15_000 });
    const unreadReactionJump = alice.page.getByRole('button', {
      name: 'Vai al messaggio con nuova reazione',
    });
    await expect(unreadReactionJump).toBeVisible();
    const pillBox = await aliceDirectPill.boundingBox();
    const jumpBox = await unreadReactionJump.boundingBox();
    expect(pillBox).toBeTruthy();
    expect(jumpBox).toBeTruthy();
    const overlaps =
      pillBox!.x < jumpBox!.x + jumpBox!.width &&
      pillBox!.x + pillBox!.width > jumpBox!.x &&
      pillBox!.y < jumpBox!.y + jumpBox!.height &&
      pillBox!.y + pillBox!.height > jumpBox!.y;
    expect(overlaps).toBe(false);

    await unreadReactionJump.click();
    await aliceDirectPill.click();

    // Then: 1-to-1 click toggles reaction directly without opening any details popover
    await expect(alice.page.locator('.reaction-details-popover')).toHaveCount(
      0,
    );
    await expect(aliceDirectPill).toHaveAttribute('aria-pressed', 'true');
    await expect(aliceDirectPill.locator('.reaction-count')).toHaveText('2');
    await aliceDirectPill.click();
    await expect(aliceDirectPill).toHaveAttribute('aria-pressed', 'false');

    // When: Bob reacts while Alice is already viewing the message in real time -> pill appears WITHOUT the heart button
    await openMessageContextMenu(
      bob.page,
      bobDirectMsg,
      bobDirectMsg.locator('p'),
    );
    await bob.page.getByRole('button', { name: 'Reagisci con ❤️' }).click();
    await expect(
      aliceDirectMsg.locator('.reaction-pill', { hasText: '❤️' }),
    ).toBeVisible({ timeout: 15_000 });
    await expect(unreadReactionJump).toHaveCount(0);

    // When: Bob sends a message of his own and reacts to it -> Alice sees the pill WITHOUT the heart button
    await sendText(bob.page, 'Messaggio di Bob senza cuore');
    const bobOwnMsg = bob.page.locator('article.message', {
      hasText: 'Messaggio di Bob senza cuore',
    });
    await expect(bobOwnMsg).toBeVisible({ timeout: 15_000 });
    await openMessageContextMenu(bob.page, bobOwnMsg, bobOwnMsg.locator('p'));
    await bob.page.getByRole('button', { name: 'Reagisci con 😂' }).click();

    const aliceReceivedBobMsg = alice.page.locator('article.message', {
      hasText: 'Messaggio di Bob senza cuore',
    });
    await expect(
      aliceReceivedBobMsg.locator('.reaction-pill', { hasText: '😂' }),
    ).toBeVisible({ timeout: 15_000 });
    await expect(unreadReactionJump).toHaveCount(0);

    // Given: Alice and Bob form a group and Bob reacts with ❤️ to Alice's group message while Alice is viewing it live
    await backToListIfVisible(alice.page);
    await backToListIfVisible(bob.page);

    await alice.page
      .getByRole('button', { name: 'Crea gruppo', exact: true })
      .click();
    await alice.page.getByLabel('Nome del gruppo').fill('Gruppo Reazioni 220');
    await alice.page.getByRole('checkbox', { name: 'bob_rx220' }).check();
    await alice.page
      .getByRole('dialog')
      .getByRole('button', { name: 'Crea gruppo' })
      .click();

    const bobInvite = bob.page.locator('.group-invite', {
      hasText: 'Gruppo Reazioni 220',
    });
    await expect(bobInvite).toBeVisible({ timeout: 15_000 });
    await bobInvite.getByRole('button', { name: 'Accetta' }).click();
    await openGroupIfClosed(bob.page, 'Gruppo Reazioni 220');

    await expect(
      alice.page.locator('.conversation-title').getByText('2 online'),
    ).toBeVisible({ timeout: 15_000 });
    await expect(
      bob.page.locator('.conversation-title').getByText('2 online'),
    ).toBeVisible({ timeout: 15_000 });
    await expect(
      alice.page.getByLabel('Messaggio', { exact: true }),
    ).toBeEnabled({ timeout: 15_000 });
    await expect(bob.page.getByLabel('Messaggio', { exact: true })).toBeEnabled(
      { timeout: 15_000 },
    );

    await sendText(alice.page, 'Messaggio di gruppo per reazioni');
    const bobGroupMsg = bob.page.locator('article.message', {
      hasText: 'Messaggio di gruppo per reazioni',
    });
    await expect(bobGroupMsg).toBeVisible({ timeout: 15_000 });
    await openMessageContextMenu(
      bob.page,
      bobGroupMsg,
      bobGroupMsg.locator('p'),
    );
    await bob.page.getByRole('button', { name: 'Reagisci con ❤️' }).click();

    const aliceGroupMsg = alice.page.locator('article.message', {
      hasText: 'Messaggio di gruppo per reazioni',
    });
    const aliceGroupPill = aliceGroupMsg.locator('.reaction-pill', {
      hasText: '❤️',
    });
    await expect(aliceGroupPill).toBeVisible({ timeout: 15_000 });
    await expect(unreadReactionJump).toHaveCount(0);

    // When: Alice clicks the group reaction pill
    await aliceGroupPill.click();

    // Then: popover opens listing Bob's name and lets Alice react from inside without prior toggle
    const detailsPopover = alice.page.locator('.reaction-details-popover');
    await expect(detailsPopover).toBeVisible();
    await expect(
      detailsPopover.locator('.reaction-details-authors'),
    ).toContainText('bob_rx220');
    await expect(aliceGroupPill).toHaveAttribute('aria-pressed', 'false');

    await detailsPopover
      .getByRole('button', { name: 'Reagisci con ❤️', exact: true })
      .click();
    await expect(detailsPopover).toHaveCount(0);
    await expect(aliceGroupPill).toHaveAttribute('aria-pressed', 'true');
    await expect(aliceGroupPill.locator('.reaction-count')).toHaveText('2');

    // When: Alice opens the group reaction popover again and removes her reaction from inside
    await aliceGroupPill.click();
    await expect(detailsPopover).toBeVisible();
    await expect(
      detailsPopover.locator('.reaction-details-authors'),
    ).toContainText('Tu');
    await expect(
      detailsPopover.locator('.reaction-details-authors'),
    ).toContainText('bob_rx220');

    await detailsPopover
      .getByRole('button', { name: 'Rimuovi la tua reazione', exact: true })
      .click();

    // Then: popover closes and Alice's reaction is removed
    await expect(detailsPopover).toHaveCount(0);
    await expect(aliceGroupPill).toHaveAttribute('aria-pressed', 'false');
    await expect(aliceGroupPill.locator('.reaction-count')).toHaveCount(0);

    await closePersonas(alice, bob);
  });

  test('mobile: modale Aggiungi contatto resta visibile sotto bordo superiore al ridursi del viewport e body resta fisso', async ({
    browser,
  }) => {
    test.skip(
      test.info().project.name !== 'chromium-mobile',
      'Verifica blocco body e ancoraggio modale su viewport mobile.',
    );
    test.setTimeout(60_000);

    // Given: an authenticated mobile session with fixed body
    const alice = await createPersona(browser, 'alice_mob220');
    expect(
      await alice.page.evaluate(() => getComputedStyle(document.body).position),
    ).toBe('fixed');

    // When: Alice opens Aggiungi contatto and viewport height shrinks (simulating virtual keyboard)
    await alice.page.locator('.panel-title .add').click();
    const addDialog = alice.page.getByRole('dialog', {
      name: 'Aggiungi contatto',
    });
    await expect(addDialog).toBeVisible();

    await alice.page.setViewportSize({ width: 412, height: 380 });

    // Then: modal stays cleanly below top edge (y >= 0) inside the reduced height and body stays fixed
    await expect
      .poll(async () => (await addDialog.boundingBox())?.y ?? -1)
      .toBeGreaterThanOrEqual(0);
    const box = await addDialog.boundingBox();
    expect(box).toBeTruthy();
    expect(box!.y).toBeGreaterThanOrEqual(0);
    expect(box!.y + box!.height).toBeLessThanOrEqual(380);
    await expect(
      addDialog.getByRole('textbox', { name: 'Tacitus ID', exact: true }),
    ).toBeVisible();
    expect(
      await alice.page.evaluate(() => ({
        htmlPosition: getComputedStyle(document.documentElement).position,
        scrollY: window.scrollY,
      })),
    ).toEqual({ htmlPosition: 'fixed', scrollY: 0 });

    await addDialog
      .getByRole('button', { name: 'Annulla', exact: true })
      .click();
    await expect(addDialog).toHaveCount(0);
    expect(
      await alice.page.evaluate(() => getComputedStyle(document.body).position),
    ).toBe('fixed');

    await closePersonas(alice);
  });
});
