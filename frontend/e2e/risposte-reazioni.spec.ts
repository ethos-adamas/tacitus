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
  await page.getByLabel('Impostazioni Tacitus', { exact: true }).click();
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
  await page.getByLabel('Nickname immutabile').fill(nickname);
  await page.getByRole('button', { name: 'Crea Identità' }).click();
  await expect(page.locator('.connection')).toHaveText('online', {
    timeout: 15_000,
  });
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
      name: new RegExp(`${bob.nickname}, Sessione sicura`),
    }),
  ).toBeVisible({ timeout: 15_000 });
  await expect(
    bob.page.getByRole('button', {
      name: new RegExp(`${alice.nickname}, Sessione sicura`),
    }),
  ).toBeVisible({ timeout: 15_000 });
};

const closePersonas = async (...personas: Persona[]): Promise<void> => {
  await Promise.all(personas.map(persona => persona.context.close()));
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
    await expect(bobActions).toHaveCount(1);
    await expect(bobActions).toHaveText('Rispondi');

    await bobActions.click();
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
      name: /bob_210d, Sessione sicura/,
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
      .getByRole('button', { name: 'Crea Gruppo', exact: true })
      .click();
    await alice.page.getByLabel('Nome del Gruppo').fill('Gruppo Album 210');
    await alice.page.getByRole('checkbox', { name: 'bob_grp210' }).check();
    await alice.page
      .getByRole('dialog')
      .getByRole('button', { name: 'Crea Gruppo' })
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

    await bob.page.getByRole('button', { name: 'Apri Foto 1' }).click();
    const viewer = bob.page.getByRole('dialog');
    await expect(viewer.locator('.photo-viewer-image')).toHaveAttribute(
      'alt',
      'Foto 1',
    );
    await expect(viewer.locator('.photo-viewer-count')).toHaveText('1 / 2');
    await viewer.getByRole('button', { name: 'Chiudi' }).click();
    await expect(viewer).toHaveCount(0);

    // When: Bob replies to the group album and reacts to it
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

    // Then: Alice sees the reply quoting 'Album (2 foto)', the ❤️ reaction pill, and the jump button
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
      .getByLabel('Nickname immutabile')
      .evaluate(el => Number.parseFloat(getComputedStyle(el).fontSize));
    expect(landingInputFontSize).toBeGreaterThanOrEqual(16);

    await alicePage.getByLabel('Nickname immutabile').fill('alice_mob210');
    await alicePage.getByRole('button', { name: 'Crea Identità' }).click();
    await expect(alicePage.locator('.connection')).toHaveText('online', {
      timeout: 15_000,
    });

    // Check <select> font-size >= 16px in Settings before matching
    await alicePage.getByLabel('Impostazioni Tacitus', { exact: true }).click();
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
    await expect(isolatedBubble).toHaveAttribute('data-selectable', 'true');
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
    await expect(mobileActions).toHaveCount(1);
    await expect(mobileActions).toHaveText('Rispondi');
    for (const forbidden of [
      'Copia',
      'Fissa',
      'Inoltra',
      'Elimina',
      'Seleziona',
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
