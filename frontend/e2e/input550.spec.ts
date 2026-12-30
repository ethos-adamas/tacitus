import { expect, test, type Locator, type Page } from '@playwright/test';
import { writeFile } from 'node:fs/promises';
import {
  composer,
  format,
  register,
  saved,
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
  await page.getByRole('button', { name: 'Impostazioni', exact: true }).click();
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
