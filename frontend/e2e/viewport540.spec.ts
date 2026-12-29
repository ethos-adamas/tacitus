import { expect, test, type Locator, type Page } from '@playwright/test';

// iPhone portrait, 1179 × 2556 at 3×. The chat extends from the status
// area at y ≈ 177 to the browser bar at y ≈ 1308 while typing.
const layout = { width: 393, height: 700 };
const typingHeight = 377;
const iphoneSafari =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1';

test.use({
  viewport: layout,
  screen: { width: 393, height: 852 },
  deviceScaleFactor: 3,
  isMobile: true,
  hasTouch: true,
  userAgent: iphoneSafari,
});

const openChat = async (page: Page) => {
  await page.goto('/');
  await page
    .getByRole('textbox', { name: 'Nickname' })
    .fill('test_' + crypto.randomUUID().slice(0, 8));
  await page.getByRole('button', { name: 'Crea identità' }).tap();
  await page.getByRole('button', { name: /Messaggi salvati/ }).tap();
  const field = page.getByRole('textbox', { name: 'Messaggio', exact: true });
  const voice = page.getByRole('button', { name: 'Registra messaggio vocale' });
  const heading = page.getByRole('heading', { name: 'Messaggi salvati' });
  for (let n = 1; n <= 8; n++) {
    await field.fill('Nota ' + n + '\nRiga intermedia\nUltima riga');
    await page.getByRole('button', { name: 'Invia', exact: true }).tap();
  }
  await field.blur();
  const last = page.getByRole('article').last();
  await expect(last).toContainText('Nota 8');
  return { field, voice, heading, last };
};

const box = async (control: Locator) => {
  const rect = await control.boundingBox();
  if (!rect) throw new Error('Controllo non visibile');
  return { ...rect, bottom: rect.y + rect.height };
};

// Mobile emulation does not open a software keyboard. Reproduce only
// the browser's VisualViewport signals, keeping the layout width fixed.
const viewport = async (
  page: Page,
  height: number,
  offsetTop: number,
  event: 'resize' | 'scroll' | null,
) => {
  await page.evaluate(
    ({ height, offsetTop, event }) => {
      const viewport = window.visualViewport!;
      Object.defineProperties(viewport, {
        height: { configurable: true, value: height },
        offsetTop: { configurable: true, value: offsetTop },
        pageTop: { configurable: true, value: offsetTop + window.scrollY },
      });
      if (event) viewport.dispatchEvent(new Event(event));
    },
    { height, offsetTop, event },
  );
};

test('iPhone mantiene visibili campo, microfono e ultimo messaggio quando compare e scompare la tastiera', async ({
  page,
}) => {
  // Given
  const { field, voice, heading, last } = await openChat(page);
  const initialField = await box(field);
  const initialVoice = await box(voice);
  const initialTitle = await box(heading);
  const offset = 28;
  const visible = async (height: number, top: number) => {
    const [input, mic, title, tail] = await Promise.all(
      [field, voice, heading, last].map(box),
    );
    expect(input.height).toBe(initialField.height);
    expect(mic.height).toBe(initialVoice.height);
    expect(input.bottom).toBeLessThanOrEqual(top + height - 4);
    expect(mic.bottom).toBeLessThanOrEqual(top + height - 4);
    expect(input.bottom).toBeGreaterThanOrEqual(top + height - 24);
    expect(title.y - top).toBeCloseTo(initialTitle.y, 0);
    expect(tail.y).toBeGreaterThanOrEqual(title.bottom);
    expect(tail.bottom).toBeLessThanOrEqual(input.y);
  };
  await expect(() => visible(layout.height, 0)).toPass({ timeout: 2000 });

  // When
  await field.tap();
  await expect(field).toBeFocused();
  await viewport(page, 487, 0, 'resize');
  await page.waitForTimeout(140);
  await viewport(page, 397, offset, 'scroll');
  await page.waitForTimeout(530);
  // Browser chrome finishes moving after the final resize notification.
  await viewport(page, 397, offset, 'resize');
  await page.waitForTimeout(75);
  await viewport(page, typingHeight, offset, null);

  // Then
  await expect(() => visible(typingHeight, offset)).toPass({ timeout: 1800 });
  await field.fill('Una nuova bozza');
  const send = page.getByRole('button', { name: 'Invia', exact: true });
  expect((await box(send)).bottom).toBeLessThanOrEqual(
    offset + typingHeight - 4,
  );
  await field.clear();
  await field.blur();
  await viewport(page, 556, 0, 'scroll');
  await viewport(page, layout.height, 0, 'resize');
  await expect(() => visible(layout.height, 0)).toPass({ timeout: 1800 });
  expect((await box(field)).bottom).toBeCloseTo(initialField.bottom, 0);
});

test('La tastiera lascia al fondo la nota più recente dopo il ritorno alla chat intera', async ({
  page,
}) => {
  // Given
  const { field, voice, last } = await openChat(page);
  const before = await Promise.all([field, voice, last].map(box));
  const offset = 28;

  // When
  await field.tap();
  await viewport(page, typingHeight, offset, 'resize');
  await expect(async () => {
    const [input, mic, tail] = await Promise.all([field, voice, last].map(box));
    expect(input.bottom).toBeLessThanOrEqual(typingHeight + offset - 4);
    expect(mic.bottom).toBeLessThanOrEqual(typingHeight + offset - 4);
    expect(tail.bottom).toBeLessThanOrEqual(input.y);
    expect(tail.y).toBeGreaterThan(offset);
  }).toPass({ timeout: 2000 });
  await field.blur();
  await viewport(page, typingHeight, 0, 'scroll');
  await page.waitForTimeout(100);
  await viewport(page, layout.height, 0, 'resize');

  // Then
  await expect(async () => {
    const after = await Promise.all([field, voice, last].map(box));
    const [input, mic, tail] = after;
    expect(input).toEqual(before[0]);
    expect(mic).toEqual(before[1]);
    expect(tail.height).toBe(before[2].height);
    // The final note remains fully visible and anchored within the same line.
    expect(Math.abs(tail.bottom - before[2].bottom)).toBeLessThan(8);
    expect(tail.bottom).toBeLessThanOrEqual(input.y);
  }).toPass({ timeout: 2000 });
});
