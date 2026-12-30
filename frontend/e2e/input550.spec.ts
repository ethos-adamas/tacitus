import { openCategory } from './settingsNavigation.js';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { writeFile } from 'node:fs/promises';
import {
  composer,
  format,
  register,
  saved,
  share,
  startChat,
} from './input550-user.js';

const themes = ['Chiaro', 'Scuro', 'Rétro', 'Evangelion'];
test.use({ locale: 'it-IT' });
test.beforeEach(async ({ page, isMobile }) => {
  await page.setViewportSize(
    isMobile ? { width: 390, height: 844 } : { width: 1450, height: 850 },
  );
});

const evidence = async (name: string, value: unknown) => {
  const info = test.info();
  const path = info.outputPath(name + '.json');
  await writeFile(path, JSON.stringify(value, null, 2));
  await info.attach(name, { path, contentType: 'application/json' });
};

const setTheme = async (page: Page, label: string) => {
  await openCategory(page, 'Aspetto e chat');
  const theme = page.getByRole('combobox', { name: 'Tema' });
  await theme.selectOption({ label });
  await page.keyboard.press('Escape');
  await expect(theme).toBeHidden();
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
};

const box = async (element: Locator) => {
  const bounds = await element.boundingBox();
  if (!bounds) throw new Error('Elemento non visibile ' + element);
  return bounds;
};

const profile = async (page: Page) => {
  const me = saved(page);
  const qr = share(page);
  return {
    row: await box(me.locator('..')),
    profile: await box(me),
    avatar: await box(me.locator('> *').first()),
    nickname: await box(me.getByText('scrivente', { exact: true })),
    qr: await box(qr),
    qrIcon: await box(qr.locator('svg')),
  };
};

const clip = (page: Page) =>
  page.getByRole('button', { name: 'Allega', exact: true });
const emoji = (page: Page) =>
  page.getByRole('button', { name: /Scegli un.emoji/ });
const send = (page: Page) =>
  page.getByRole('button', { name: 'Invia', exact: true });

const geometry = async (page: Page, last: Locator) => {
  const input = composer(page);
  return {
    field: await box(input),
    // A native textarea exposes character offsets but no DOM Range. Measure its first line's origin.
    text: await input.evaluate((field: HTMLTextAreaElement) => {
      const rect = field.getBoundingClientRect();
      const style = getComputedStyle(field);
      return {
        x:
          rect.x +
          field.clientLeft +
          parseFloat(style.paddingLeft) -
          field.scrollLeft,
        y:
          rect.y +
          field.clientTop +
          parseFloat(style.paddingTop) -
          field.scrollTop,
        font: style.font,
        lineHeight: style.lineHeight,
      };
    }),
    clip: await box(clip(page)),
    clipIcon: await box(clip(page).locator('svg')),
    emoji: await box(emoji(page)),
    emojiIcon: await box(emoji(page).locator('svg')),
    send: await box(send(page)),
    sendIcon: await box(send(page).locator('svg')),
    last: await box(last),
  };
};

const selectDraft = async (page: Page, last: Locator, drag: boolean) => {
  const field = composer(page);
  const text = drag ? 'prima seconda' : 'lkj';
  // Given a focused draft and the most recent message on screen
  await field.fill(text);
  await expect(format(page)).toBeHidden();
  await expect(last).toBeInViewport();
  const before = await geometry(page, last);
  // When the user selects the whole draft or drags over the first word
  if (drag) {
    const y = before.field.y + before.field.height / 2;
    await page.mouse.move(before.text.x, y);
    await page.mouse.down();
    await page.mouse.move(before.text.x + 30, y, { steps: 6 });
    await page.mouse.up();
  } else {
    await field.press('Control+a');
  }
  await expect(format(page)).toBeVisible();
  const after = await geometry(page, last);
  const toolbar = await box(format(page));
  const selected = await field.evaluate((element: HTMLTextAreaElement) =>
    element.value.substring(element.selectionStart, element.selectionEnd),
  );
  await evidence(drag ? 'drag' : 'select-all', {
    before,
    after,
    toolbar,
    selected,
  });

  // Then the selection remains editable and no control moves under the toolbar
  if (drag) {
    expect(selected.length).toBeGreaterThan(0);
    expect(selected.length).toBeLessThan(text.length);
    expect(text.startsWith(selected)).toBeTruthy();
  } else {
    expect(selected).toBe(text);
  }
  expect(after).toEqual(before);
  await expect(format(page)).toBeInViewport({ ratio: 1 });
  expect(toolbar.y + toolbar.height).toBeLessThanOrEqual(
    Math.min(after.field.y, after.clip.y, after.emoji.y, after.send.y),
  );
  const previous = after.last;
  expect(
    toolbar.x + toolbar.width <= previous.x ||
      previous.x + previous.width <= toolbar.x ||
      toolbar.y + toolbar.height <= previous.y ||
      previous.y + previous.height <= toolbar.y,
  ).toBeTruthy();
  await format(page).getByRole('button', { name: 'Grassetto' }).click();
  await expect(field).toHaveValue(
    '**' + selected + '**' + text.slice(selected.length),
  );
  await expect(format(page)).toBeHidden();
  // Let the browser render the formatted draft and restore its caret before
  // the next keyboard action. The layout assertions above run immediately.
  await field.evaluate(
    () => new Promise(resolve => requestAnimationFrame(resolve)),
  );
};

for (const theme of themes) {
  test('la selezione mantiene ferma la barra in ' + theme, async ({ page }) => {
    // Given a saved conversation containing one note
    await register(page, 'scrivente');
    await setTheme(page, theme);
    await saved(page).click();
    await composer(page).fill('Ultima nota');
    await send(page).click();
    const last = page
      .getByRole('article')
      .getByText('Ultima nota', { exact: true });
    // When selecting all and dragging a partial selection, then the layout and formatting stay usable
    await selectDraft(page, last, false);
    await selectDraft(page, last, true);
    await composer(page).press('Control+a');
    await expect(format(page)).toBeVisible();
    await clip(page).click();
    await expect(
      page.getByRole('menu', { name: 'Opzioni allegato' }),
    ).toBeVisible();
    await page.keyboard.press('Escape');
    await composer(page).press('Control+a');
    await expect(format(page)).toBeVisible();
    await emoji(page).click();
    await expect(page.getByRole('dialog', { name: /Emoji/ })).toBeVisible();
  });
}

test('la selezione non copre il messaggio ricevuto', async ({
  page,
  browser,
}) => {
  // Given the peer has just sent a short message
  await register(page, 'scrivente');
  const friend = await startChat(page, browser);
  try {
    await composer(friend).fill('Ciao');
    await send(friend).click();
    const last = page.getByRole('article').getByText('Ciao', { exact: true });
    // When selecting the draft, then the received message remains visible
    await selectDraft(page, last, false);
  } finally {
    await friend.close();
  }
});

test('dopo il cambio di chat la bozza resta leggibile e parte per intero', async ({
  page,
  browser,
  isMobile,
}) => {
  // Given two participants and a native field whose length limit and initial height are visible
  await register(page, 'scrivente');
  const friend = await startChat(page, browser);
  try {
    const input = composer(page);
    const oneLine = await box(input);
    const limit = await input.evaluate(
      (field: HTMLTextAreaElement) => field.maxLength,
    );
    const line =
      'Domani prendiamo il treno da Firenze e ci vediamo al bar alle nove.\n';
    const long =
      line.repeat(Math.ceil(limit / line.length)).slice(0, limit - 6) + 'Fine.';
    const back = page.getByRole('button', { name: 'Torna alle conversazioni' });
    const contact = page
      .getByRole('complementary')
      .getByRole('button', { name: /amica/ });

    for (const draft of ['Ci sentiamo domani.', long]) {
      // When the user leaves a freshly edited draft and returns from saved messages
      await input.fill(draft.slice(0, -1));
      await input.press('End');
      await page.keyboard.type(draft.slice(-1));
      const original = await box(input);
      if (isMobile) await back.click();
      await saved(page).click();
      await expect(input).toHaveValue('');
      if (isMobile) await back.click();
      await contact.click();

      // Then the exact draft fits the same field and can scroll from the beginning to the end
      await expect(input).toHaveValue(draft);
      await expect.poll(() => box(input)).toEqual(original);
      if (draft === long) {
        expect(original.height).toBeGreaterThan(oneLine.height);
        await input.press('Control+Home');
        await expect
          .poll(() => input.evaluate(field => field.scrollTop))
          .toBe(0);
        await input.press('Control+End');
        await expect
          .poll(() => input.evaluate(field => field.scrollTop))
          .toBeGreaterThan(0);
        const visible = await input.evaluate(field => ({
          top: field.scrollTop,
          total: field.scrollHeight,
          height: field.clientHeight,
          bottomPadding: parseFloat(getComputedStyle(field).paddingBottom),
          lineHeight: parseFloat(getComputedStyle(field).lineHeight),
        }));
        await evidence('bozza', {
          oneLine,
          original,
          visible,
          length: draft.length,
        });
        // The browser may leave bottom padding and the last line's leading below the caret.
        expect(
          visible.total - visible.top - visible.height - visible.bottomPadding,
        ).toBeLessThan(visible.lineHeight / 2);
        await expect(send(page)).toBeInViewport({ ratio: 1 });
      }
      await send(page).click();
      await expect(input).toHaveValue('');
      await expect.poll(() => box(input)).toEqual(oneLine);
      await expect(friend.getByRole('article').last()).toContainText(draft);
    }
    // When collapsing a multiline draft by replacement, then the field returns to one row
    await input.fill(long);
    await input.press('Control+a');
    await page.keyboard.type('ok');
    await expect(input).toHaveValue('ok');
    await expect.poll(() => box(input)).toEqual(oneLine);
    await expect(format(page)).toBeHidden();
  } finally {
    await friend.close();
  }
});

test('il profilo resta centrato fino al margine inferiore in tutti i temi', async ({
  page,
  browser,
  isMobile,
}) => {
  const height = page.viewportSize()!.height;
  // Given the current profile and a visible contact
  await register(page, 'scrivente');
  const friend = await startChat(page, browser);
  try {
    if (isMobile)
      await page
        .getByRole('button', { name: 'Torna alle conversazioni' })
        .click();
    const contact = page
      .getByRole('complementary')
      .getByRole('button', { name: /^amica,/ });
    const initial = await profile(page);
    // When switching themes
    for (const label of themes) {
      await setTheme(page, label);
      const current = await profile(page);
      const { row, avatar, nickname, qrIcon } = current;
      const peer = await box(contact.locator('> *').first());
      const peerName = await box(contact.getByText('amica', { exact: true }));
      await evidence(label, { current, peer, peerName });
      // Then controls remain vertically centered, aligned with the conversation list, and stable across themes
      expect(current).toEqual({
        ...initial,
        nickname: { ...initial.nickname, width: nickname.width },
      });
      expect(nickname.x + nickname.width).toBeLessThanOrEqual(current.qr.x);
      for (const element of [
        avatar,
        nickname,
        qrIcon,
        current.profile,
        current.qr,
      ]) {
        expect(
          Math.abs(element.y + element.height / 2 - (row.y + height) / 2),
        ).toBeLessThanOrEqual(1);
        expect(element.y + element.height).toBeLessThanOrEqual(height);
      }
      expect(avatar.x + avatar.width / 2).toEqual(peer.x + peer.width / 2);
      expect(nickname.x).toEqual(peerName.x);
      expect(
        Math.abs(
          avatar.x - row.x - (row.x + row.width - qrIcon.x - qrIcon.width),
        ),
      ).toBeLessThanOrEqual(2);
    }
  } finally {
    await friend.close();
  }
});
