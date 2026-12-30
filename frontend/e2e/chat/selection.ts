import { devices } from '@playwright/test';
import { button, expect, identity, sendMessage, test } from './scenarios.js';

const { viewport, userAgent, hasTouch, isMobile, deviceScaleFactor } =
  devices['iPhone 13'];

test.describe('Selezione su schermo touch', () => {
  test.use({ viewport, userAgent, hasTouch, isMobile, deviceScaleFactor });

  test('#7 · la prima pressione apre le azioni, la selezione successiva resta nel testo', async ({
    page,
  }) => {
    // Given
    await identity(page, 'sole');
    await button(page, /^Messaggi salvati/).click();
    const message = 'Questa parola è riservata';
    await sendMessage(page, message);
    const bubble = page.getByRole('article').getByText(message);
    await expect(bubble).toBeVisible();
    const rect = await bubble.boundingBox();
    const input = await page.context().newCDPSession(page);
    const selected = () =>
      page.evaluate(() => window.getSelection()?.toString().trim());
    const actions = page.getByRole('dialog', { name: 'Azioni messaggio' });

    // When
    await input.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [{ x: rect!.x + 15, y: rect!.y + rect!.height / 2 }],
    });
    await page.waitForTimeout(850);
    expect(await selected()).toBe('');
    await input.send('Input.dispatchTouchEvent', {
      type: 'touchEnd',
      touchPoints: [],
    });

    // Then
    await expect(actions).toBeVisible();
    expect(await selected()).toBe('');

    // When
    const text = actions.getByText(message);
    await text.dblclick({ position: { x: 68, y: 9 } });

    // Then
    await expect.poll(selected).toBe('parola');

    // When
    const from = await text.boundingBox();
    const to = await actions.getByRole('button').last().boundingBox();
    await page.mouse.move(from!.x + 1, from!.y + from!.height / 2);
    await page.mouse.down();
    await page.mouse.move(to!.x + to!.width / 2, to!.y + to!.height / 2, {
      steps: 12,
    });
    await page.mouse.up();

    // Then
    expect(await selected()).toBe(message);
  });
});
