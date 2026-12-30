import { test, expect, type Locator, type Page } from '@playwright/test';
import { button, region, mediaArgs, videoCall } from './callSession550.js';
test.use({ launchOptions: { args: mediaArgs } });
test.describe.configure({ timeout: 65_000 });
const bounds = async (control: Locator) => {
  await expect(control).toBeVisible();
  const box = await control.boundingBox();
  if (!box) throw Error('Control disappeared');
  return box;
};
const center = async (control: Locator) => {
  const box = await bounds(control);
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
};
const onScreen = async (control: Locator) => {
  const box = await bounds(control);
  const viewport = control.page().viewportSize()!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
  expect(box.y + box.height).toBeLessThanOrEqual(viewport.height);
};

const hold = async (page: Page, control: Locator) => {
  const session = await page.context().newCDPSession(page);
  const point = await center(control);
  await session.send('Input.dispatchTouchEvent', {
    type: 'touchStart',
    touchPoints: [point],
  });
  try {
    await page.waitForTimeout(850);
    expect(await page.evaluate(() => getSelection()?.toString())).toBe('');
  } finally {
    await session.send('Input.dispatchTouchEvent', {
      type: 'touchEnd',
      touchPoints: [],
    });
    await session.detach();
  }
};

test('#9 · tenere premuto e trascinare in chiamata non seleziona i riquadri', async ({
  browser,
}) => {
  // Given the caller's expanded phone view and two live participants.
  await videoCall(browser, async mobile => {
    const timer = region(mobile).getByRole('time');
    const trigger = button(mobile, 'Opzioni riquadro di bob_desk');
    const item = mobile.getByRole('menuitem', { name: 'Adatta al riquadro' });
    // When the user holds the timer and the active menu.
    await hold(mobile, timer);
    await trigger.tap();
    await hold(mobile, item);
    if (!(await mobile.getByRole('menu').isVisible())) await trigger.tap();

    // Chromium touch emulation doesn't draw iOS handles. Also try a real drag selection.
    const from = await center(timer);
    const to = await center(mobile.getByRole('menuitem'));
    await mobile.mouse.move(from.x, from.y);
    await mobile.mouse.down();
    await mobile.mouse.move(to.x, to.y, { steps: 12 });
    await mobile.mouse.up();
    // Then no label, timer or tile is selected, even across control boundaries.
    expect(await mobile.evaluate(() => getSelection()?.toString())).toBe('');
    await trigger.tap();
    if (!(await mobile.getByRole('menu').isVisible())) await trigger.tap();
    await expect(mobile.getByRole('menuitem')).toHaveCSS('user-select', 'none');
    await mobile.keyboard.press('Escape');
  });
});

test('#9 · orientamento, menu e comandi restano utilizzabili', async ({
  browser,
}) => {
  // Given an active phone call.
  await videoCall(browser, async mobile => {
    for (const [width, height] of [
      [320, 568],
      [568, 320],
      [390, 844],
    ]) {
      // When the phone is rotated and either participant menu is opened.
      await mobile.setViewportSize({ width, height });
      const toolbar = region(mobile).getByRole('toolbar');
      const controls = toolbar.getByRole('button');
      await expect(controls).toHaveCount(5);
      const positions = [];
      for (const control of await controls.all()) {
        await onScreen(control);
        positions.push(await bounds(control));
      }
      // Then controls remain disjoint, menus stay inside the viewport and commands take effect.
      positions.sort((a, b) => a.x - b.x);
      for (let i = 1; i < positions.length; i++) {
        expect(positions[i - 1].x + positions[i - 1].width).toBeLessThanOrEqual(
          positions[i].x,
        );
      }
      for (const participant of ['alice_phone (Tu)', 'bob_desk']) {
        const trigger = button(mobile, 'Opzioni riquadro di ' + participant);
        await trigger.tap();
        await onScreen(mobile.getByRole('menu'));
        await mobile
          .getByRole('menuitem', { name: 'Adatta al riquadro' })
          .tap();
        await trigger.tap();
        await onScreen(mobile.getByRole('menu'));
        await mobile.getByRole('menuitem', { name: 'Riempi riquadro' }).tap();
      }
      await button(mobile, 'Disattiva microfono').tap();
      await button(mobile, 'Attiva microfono').tap();
      await button(mobile, 'Dispositivi audio e video').tap();
      await onScreen(mobile.getByRole('dialog'));
      await mobile.keyboard.press('Escape');
    }
    await button(mobile, 'Disattiva fotocamera').tap();
    await button(mobile, 'Attiva fotocamera').tap();
    await button(mobile, 'Riduci schermata chiamata').tap();
    await button(mobile, 'Espandi schermata chiamata').tap();
  });
});
