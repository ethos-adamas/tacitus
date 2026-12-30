import {
  test,
  expect,
  devices,
  type Browser,
  type Page,
  type Locator,
} from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const mediaArgs = [
  '--use-fake-device-for-media-stream=fps=30',
  '--use-fake-ui-for-media-stream',
  '--auto-select-desktop-capture-source=Entire screen',
];

test.use({ launchOptions: { args: mediaArgs } });
test.describe.configure({ mode: 'default', timeout: 65_000 });

const button = (page: Page, name: string | RegExp) =>
  page.getByRole('button', { name, exact: true });
const region = (page: Page) =>
  page.getByRole('region', { name: /Chiamata con/ });
const register = async (page: Page, name: string) => {
  await page.goto('/');
  await page.getByRole('textbox', { name: 'Nickname' }).fill(name);
  await button(page, 'Crea identità').click();
  await button(page, 'Condividi il tuo contatto').waitFor();
};

const addContact = async (mobile: Page, desktop: Page) => {
  await button(desktop, 'Condividi il tuo contatto').click();
  const id = await desktop.getByRole('dialog').getByRole('code').innerText();
  await button(desktop, 'Chiudi').first().click();
  await button(mobile, 'Aggiungi contatto').first().click();
  await mobile.getByRole('textbox', { name: 'Tacitus ID' }).fill(id);
  await button(mobile, 'Aggiungi').click();
  await button(desktop, 'Accetta').click();
};

const startCall = async (mobile: Page, desktop: Page, third?: Page) => {
  await addContact(mobile, desktop);
  if (third) {
    await addContact(mobile, third);
    await button(mobile, 'Crea gruppo').click();
    const dialog = mobile.getByRole('dialog');
    await dialog
      .getByRole('textbox', { name: 'Nome del gruppo' })
      .fill('Studio');
    for (const name of ['bob_desk', 'carol_desk']) {
      await dialog.getByRole('checkbox', { name }).check();
    }
    await dialog.getByRole('button', { name: 'Crea gruppo' }).click();
    for (const member of [desktop, third])
      await button(member, 'Accetta').click();
    await mobile
      .getByText('3 online', { exact: true })
      .filter({ visible: true })
      .first()
      .waitFor();
    await button(mobile, 'Avvia videochiamata di gruppo').click();
    for (const member of [desktop, third]) {
      await button(member, /^Studio, .*chiamata attiva/).click();
      await button(member, 'Con video').click();
    }
    return;
  }
  await button(mobile, /^bob_desk, Online/).click();
  await button(mobile, 'Avvia videochiamata').click();
  await button(desktop, 'Accetta videochiamata').click();
};

const videoCall = async (
  browser: Browser,
  exercise: (mobile: Page, desktop: Page) => Promise<void>,
  count = 2,
) => {
  const mobile = await browser.newPage({
    ...devices['iPhone SE'],
    deviceScaleFactor: 1,
  });
  const desktop = await browser.newPage({
    ...devices['Desktop Chrome'],
    viewport: { width: 1280, height: 800 },
  });
  const peers = [mobile, desktop];
  if (count === 3)
    peers.push(await browser.newPage({ ...devices['Desktop Chrome'] }));
  for (const page of peers) page.setDefaultTimeout(10_000);
  try {
    const names = ['alice_phone', 'bob_desk', 'carol_desk'];
    await Promise.all(peers.map((peer, i) => register(peer, names[i])));
    await startCall(mobile, desktop, peers[2]);
    await button(mobile, 'Espandi schermata chiamata').tap();
    await expect(tiles(mobile)).toHaveCount(count);
    await waitForVideo(mobile, count);
    await exercise(mobile, desktop);
    await button(mobile, 'Termina chiamata').tap();
    await expect(region(mobile)).toBeHidden();
  } finally {
    await Promise.all(peers.map(page => page.close()));
  }
};

const waitForVideo = async (page: Page, count: number) => {
  await expect
    .poll(
      () =>
        region(page)
          .locator('video')
          .evaluateAll(
            videos =>
              videos.filter(
                v =>
                  (v as HTMLVideoElement).currentTime > 0.1 &&
                  (v as HTMLVideoElement).videoWidth > 0,
              ).length,
          ),
      { timeout: 15_000 },
    )
    .toBe(count);
};

const rect = async (control: Locator) => {
  const box = await control.boundingBox();
  if (!box) throw new Error('Missing geometry for ' + control);
  return box;
};
type Rect = Awaited<ReturnType<typeof rect>>;
const tiles = (page: Page) =>
  region(page).getByRole('button', { name: /^Metti in evidenza/ });
const collect = async (page: Page, name: string) => {
  const zone = region(page);
  await zone.getByRole('toolbar').waitFor();
  // Rotation can switch to the desktop sidebar. Wait for its width transition to settle.
  await zone.evaluate(async element => {
    let previous = '';
    let unchanged = 0;
    for (let frame = 0; frame < 60 && unchanged < 3; frame++) {
      await new Promise(resolve => requestAnimationFrame(resolve));
      const { x, y, width, height } = element.getBoundingClientRect();
      const bounds = [x, y, width, height].join('/');
      unchanged = previous === bounds ? unchanged + 1 : 0;
      previous = bounds;
    }
  });
  const getRects = async (selector: Locator) =>
    Promise.all((await selector.all()).map(rect));
  const result = {
    viewport: page.viewportSize()!,
    call: await rect(zone),
    toggle: await rect(
      zone.getByRole('button', {
        name: /^(Espandi|Riduci) schermata chiamata/,
      }),
    ),
    toolbar: await rect(zone.getByRole('toolbar')),
    buttons: await getRects(zone.getByRole('toolbar').getByRole('button')),
    tiles: await getRects(tiles(page)),
    video: await getRects(zone.locator('video')),
  };
  if (process.env.CALL_METRICS) {
    await mkdir(process.env.CALL_METRICS, { recursive: true });
    const path = join(
      process.env.CALL_METRICS,
      `calls-${process.env.CALL_RUN}-${name}`,
    );
    await writeFile(path + '.json', JSON.stringify(result, null, 2));
    await page.screenshot({ path: path + '.png' });
  }
  return result;
};

const right = (box: Rect) => box.x + box.width;
const bottom = (box: Rect) => box.y + box.height;
const overlaps = (a: Rect, b: Rect) =>
  a.x < right(b) && b.x < right(a) && a.y < bottom(b) && b.y < bottom(a);

const checkControls = async (page: Page) => {
  const controls = region(page).getByRole('toolbar').getByRole('button');
  await expect(controls).toHaveCount(5);
  const hits = await controls.evaluateAll(buttons =>
    buttons.map(button => {
      const box = button.getBoundingClientRect();
      const hit = document.elementFromPoint(
        box.x + box.width / 2,
        box.y + box.height / 2,
      );
      return button.contains(hit);
    }),
  );
  expect
    .soft(hits, 'All five controls can be tapped without scrolling')
    .toEqual(Array(5).fill(true));
};

const checkGrid = async (page: Page, name: string, count: number) => {
  const {
    call,
    toggle,
    toolbar,
    viewport,
    tiles: boxes,
    video,
    buttons,
  } = await collect(page, name);
  expect(boxes).toHaveLength(count);
  expect(video).toHaveLength(count);
  // In a short landscape chat the expand button shares the bottom row with the toolbar.
  const compact = bottom(toggle) > toolbar.y;
  const availableTop = compact ? call.y : bottom(toggle);
  const rows: Rect[][] = [];
  for (const [index, box] of boxes.entries()) {
    expect
      .soft(Math.abs(box.width - box.height), name + ' square tile')
      .toBeLessThanOrEqual(2);
    expect.soft(box.x).toBeGreaterThanOrEqual(0);
    expect.soft(right(box)).toBeLessThanOrEqual(viewport.width);
    expect.soft(box.y).toBeGreaterThanOrEqual(availableTop);
    expect.soft(overlaps(box, toggle)).toBe(false);
    expect.soft(bottom(box)).toBeLessThanOrEqual(toolbar.y);
    expect
      .soft(boxes.slice(index + 1).some(other => overlaps(box, other)))
      .toBe(false);
    expect
      .soft(
        video.some(
          v =>
            Math.abs(v.x - box.x) <= 2 &&
            Math.abs(v.y - box.y) <= 2 &&
            Math.abs(v.width - box.width) <= 2 &&
            Math.abs(v.height - box.height) <= 2,
        ),
      )
      .toBe(true);
    const row = rows.find(row => Math.abs(row[0].y - box.y) <= 2);
    if (row) row.push(box);
    else rows.push([box]);
  }
  for (const row of rows) {
    const center =
      (Math.min(...row.map(b => b.x)) + Math.max(...row.map(right))) / 2;
    expect
      .soft(
        Math.abs(center - (call.x + call.width / 2)),
        name + ' centered row',
      )
      .toBeLessThanOrEqual(6);
  }
  const centerY =
    (Math.min(...boxes.map(b => b.y)) + Math.max(...boxes.map(bottom))) / 2;
  expect
    .soft(
      Math.abs(centerY - (availableTop + toolbar.y) / 2),
      name + ' vertical center',
    )
    .toBeLessThanOrEqual(6);
  for (const [index, control] of buttons.entries()) {
    expect
      .soft(buttons.slice(index + 1).some(other => overlaps(control, other)))
      .toBe(false);
  }
  await checkControls(page);
};

const checkMenu = async (page: Page, participant: string) => {
  const trigger = button(page, 'Opzioni riquadro di ' + participant);
  await trigger.tap();
  await expect(page.getByRole('menu')).toBeInViewport({ ratio: 1 });
  await page.getByRole('menuitem', { name: 'Adatta al riquadro' }).tap();
  await trigger.tap();
  await page.getByRole('menuitem', { name: 'Riempi riquadro' }).tap();
};

const phones = [
  [390, 844],
  [844, 390],
  [320, 568],
  [568, 320],
];

test('#4 · due partecipanti in riquadri quadrati centrati in entrambi gli orientamenti', async ({
  browser,
}) => {
  // Given two participants speaking on a phone in the expanded call view.
  await videoCall(browser, async mobile => {
    // When the user rotates a small or standard phone.
    for (const [width, height] of phones) {
      await mobile.setViewportSize({ width, height });
      // Then the live video tiles are square, centered and distinct from the controls.
      await checkGrid(mobile, 'expanded-' + width, 2);
      await checkMenu(mobile, 'bob_desk');
    }
  });
});

test('#4 · la chiamata nella chat lascia i comandi raggiungibili', async ({
  browser,
}) => {
  // Given an active video call.
  await videoCall(browser, async mobile => {
    // When the caller returns to the conversation and rotates the phone.
    await button(mobile, 'Riduci schermata chiamata').tap();
    for (const [width, height] of phones) {
      await mobile.setViewportSize({ width, height });
      // Then the composer covers neither the videos nor the controls.
      await checkGrid(mobile, 'inline-' + width, 2);
    }
    await button(mobile, 'Espandi schermata chiamata').tap();
    await button(mobile, 'Disattiva microfono').tap();
    await button(mobile, 'Attiva microfono').tap();
  });
});

test('#4 · una chiamata di gruppo centra anche la riga incompleta', async ({
  browser,
}) => {
  // Given three live participants in a group call.
  await videoCall(
    browser,
    async mobile => {
      for (const [width, height] of [
        [320, 568],
        [568, 320],
      ]) {
        // When the user alternates between the expanded view and the chat.
        await mobile.setViewportSize({ width, height });
        // Then the last participant is centered and can still open their tile menu.
        await checkGrid(mobile, 'group-' + width, 3);
        await checkMenu(mobile, 'carol_desk');
        await button(mobile, 'Riduci schermata chiamata').tap();
        await checkGrid(mobile, 'group-inline-' + width, 3);
        await button(mobile, 'Espandi schermata chiamata').tap();
      }
    },
    3,
  );
});

const checkScreen = async (page: Page, name: string) => {
  const overlay = button(
    page,
    /^(Riduci riquadro di|Metti in evidenza) Schermo di bob_desk/,
  );
  await expect(overlay).toBeInViewport({ ratio: 1 });
  await collect(page, name);
  const bounds = await rect(overlay);
  const fit = await region(page)
    .locator('video')
    .evaluateAll((videos, tile) => {
      const screen = videos.find(video => {
        const area = video.getBoundingClientRect();
        return Math.abs(area.x - tile.x) <= 2 && Math.abs(area.y - tile.y) <= 2;
      });
      return screen && getComputedStyle(screen).objectFit;
    }, bounds);
  expect(fit).toBe('contain');
  await checkControls(page);
};

test('#4 · lo schermo condiviso resta intero in evidenza e nella griglia', async ({
  browser,
}) => {
  // Given a video call with a second participant on desktop.
  await videoCall(browser, async (mobile, desktop) => {
    // When the desktop shares its screen and the phone toggles the spotlight.
    await button(desktop, 'Condividi schermo').click();
    await waitForVideo(mobile, 3);
    await checkScreen(mobile, 'screen-focus');
    await button(mobile, 'Riduci riquadro di Schermo di bob_desk').tap();
    await checkScreen(mobile, 'screen-grid');
    await mobile.setViewportSize({ width: 568, height: 320 });
    await checkScreen(mobile, 'screen-wide');
    // Then the full screen stays visible and stopping sharing restores the camera grid.
    await button(desktop, 'Interrompi condivisione schermo').click();
    await waitForVideo(mobile, 2);
    await checkGrid(mobile, 'after-share', 2);
  });
});
