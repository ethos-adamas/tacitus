import { instrument, captureProfile, rtc } from './callProbe550.js';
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
      const opening = await watchDialog(mobile);
      await button(mobile, 'Dispositivi audio e video').tap();
      const dialog = mobile.getByRole('dialog');
      await expect(dialog.getByRole('button').first()).toBeVisible();
      await onScreen(dialog);
      await mobile.keyboard.press('Escape');
      await expect(dialog).toHaveCount(0);
      expect(await opening.evaluate(stop => stop())).toEqual([]);
      await opening.dispose();
    }
    await button(mobile, 'Disattiva fotocamera').tap();
    await button(mobile, 'Attiva fotocamera').tap();
    await button(mobile, 'Riduci schermata chiamata').tap();
    await button(mobile, 'Espandi schermata chiamata').tap();
  });
});

const lenses = [
  'Fotocamera anteriore',
  'Fotocamera posteriore',
  'Fotocamera ultra-grandangolare posteriore',
  'Fotocamera teleobiettivo posteriore',
  'Fotocamera doppia posteriore',
  'Fotocamera tripla posteriore',
  'Fotocamera TrueDepth anteriore',
];

const simulateCameras = async (page: Page) => {
  await page.addInitScript(labels => {
    const devices = navigator.mediaDevices;
    const enumerate = devices.enumerateDevices.bind(devices);
    const acquire = devices.getUserMedia.bind(devices);
    const cameras = labels.map((label, index) => {
      const facingMode = label.endsWith('anteriore') ? 'user' : 'environment';
      const data = {
        kind: 'videoinput',
        label,
        groupId: facingMode,
        deviceId: 'camera-' + index,
      };
      return { data, facingMode };
    });
    devices.enumerateDevices = async () => [
      ...(await enumerate()).filter(d => d.kind !== 'videoinput'),
      ...cameras.map(
        ({ data, facingMode }) =>
          ({
            ...data,
            toJSON: () => data,
            getCapabilities: () => ({ facingMode: [facingMode] }),
          }) as InputDeviceInfo,
      ),
    ];
    const value = (constraint?: ConstrainDOMString) => {
      const preferred =
        typeof constraint === 'object' && !Array.isArray(constraint)
          ? (constraint.exact ?? constraint.ideal)
          : constraint;
      return Array.isArray(preferred) ? preferred[0] : preferred;
    };
    devices.getUserMedia = async (options = {}) => {
      if (!options.video) return acquire(options);
      const { facingMode, deviceId, ...constraints } =
        options.video === true ? {} : options.video;
      const wanted = value(deviceId);
      const camera = cameras.find(c =>
        wanted
          ? c.data.deviceId === wanted
          : c.facingMode === (value(facingMode) ?? 'user'),
      );
      if (!camera)
        throw new DOMException('Unknown lens', 'OverconstrainedError');
      const stream = await acquire({ ...options, video: constraints });
      const track = stream.getVideoTracks()[0];
      const settings = track.getSettings.bind(track);
      Object.defineProperty(track, 'label', { value: camera.data.label });
      track.getSettings = () => ({
        ...settings(),
        deviceId: camera.data.deviceId,
        groupId: camera.data.groupId,
        facingMode: camera.facingMode,
      });
      return stream;
    };
  }, lenses);
};

const liveLens = (page: Page) =>
  region(page)
    .locator('video')
    .evaluateAll(videos =>
      videos.flatMap(video => {
        const stream = (video as HTMLVideoElement).srcObject;
        if (!(stream instanceof MediaStream)) return [];
        return stream
          .getVideoTracks()
          .filter(track => track.readyState === 'live')
          .map(track => track.getSettings().facingMode)
          .filter(Boolean);
      }),
    );

// Read the public dialog bounds on every animation frame, including as the device list grows.
const watchDialog = async (page: Page) =>
  page.evaluateHandle(() => {
    const overruns: {
      left: number;
      top: number;
      right: number;
      bottom: number;
    }[] = [];
    let frame: number;
    const sample = () => {
      const dialog = document.querySelector('[role="dialog"], dialog[open]');
      if (
        dialog &&
        dialog.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })
      ) {
        const { left, top, right, bottom } = dialog.getBoundingClientRect();
        if (left < 0 || top < 0 || right > innerWidth || bottom > innerHeight) {
          overruns.push({ left, top, right, bottom });
        }
      }
      frame = requestAnimationFrame(sample);
    };
    sample();
    return async () => {
      await new Promise(resolve =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      );
      cancelAnimationFrame(frame);
      return overruns;
    };
  });

test('#11 · iPhone consente di alternare due direzioni, desktop mantiene tutti gli obiettivi', async ({
  browser,
}) => {
  // Given identical seven-lens rigs and real synthetic media tracks on both peers.
  await videoCall(
    browser,
    async (mobile, desktop) => {
      // When both users open the device selector.
      await button(desktop, 'Dispositivi audio e video').click();
      const boundsDuringOpening = await watchDialog(mobile);
      await button(mobile, 'Dispositivi audio e video').click();
      const laptop = desktop.getByRole('dialog');
      const phone = mobile.getByRole('dialog');
      // Then desktop keeps each device, while the phone presents just the two directions.
      for (const name of lenses)
        await expect(
          laptop.getByRole('button', { name, exact: true }),
        ).toBeVisible();
      const choices = phone
        .getByRole('button')
        .filter({ hasNotText: /audio/i });
      await expect(choices).toHaveCount(2);
      await onScreen(phone);
      await mobile.keyboard.press('Escape');
      await expect(phone).toBeHidden();
      await expect(button(mobile, 'Dispositivi audio e video')).toBeFocused();
      await button(mobile, 'Dispositivi audio e video').tap();
      await expect(choices).toHaveCount(2);
      await onScreen(phone);
      expect(await boundsDuringOpening.evaluate(stop => stop())).toEqual([]);
      await boundsDuringOpening.dispose();
      await expect.poll(() => liveLens(mobile)).toEqual(['user']);
      await phone.getByRole('button', { name: /posteriore/i }).tap();
      await expect.poll(() => liveLens(mobile)).toEqual(['environment']);
      if (!(await phone.isVisible()))
        await button(mobile, 'Dispositivi audio e video').tap();
      await phone.getByRole('button', { name: /frontal|anteriore/i }).tap();
      await expect.poll(() => liveLens(mobile)).toEqual(['user']);
      await mobile.keyboard.press('Escape');
      await desktop.keyboard.press('Escape');
    },
    async (...pages) => {
      await Promise.all(pages.map(simulateCameras));
    },
  );
});

test('#14 · chi riceve una condivisione mantiene la sua webcam e recupera il profilo iniziale', async ({
  browser,
}) => {
  // Given a sharing peer on desktop and a phone publishing its camera.
  await videoCall(
    browser,
    async (mobile, desktop) => {
      await expect
        .poll(async () => (await captureProfile(mobile)).length)
        .toBe(1);
      const initial = await captureProfile(mobile);
      // When the desktop shares and the phone receives the extra feed.
      await button(desktop, 'Condividi schermo').click();
      await expect(region(mobile).locator('video')).toHaveCount(3);
      await expect
        .poll(
          async () =>
            (await rtc(mobile, 'inbound-rtp')).filter(v => v.frames > 5).length,
          { timeout: 10_000 },
        )
        .toBe(2);
      const active = await captureProfile(mobile);
      await button(desktop, 'Interrompi condivisione schermo').click();
      // Then the phone kept its camera, reduced its load, and restored the original settings.
      await expect(region(mobile).locator('video')).toHaveCount(2);
      await expect.poll(() => captureProfile(mobile)).toEqual(initial);
      expect(active.map(track => track.source)).toEqual(['camera']);
      expect(active[0].width * active[0].height * active[0].fps).toBeLessThan(
        initial[0].width * initial[0].height * initial[0].fps,
      );
    },
    async (...pages) => {
      await Promise.all(pages.map(instrument));
    },
  );
});

test('#14 · la fotocamera riattivata a condivisione in corso resta nel profilo ridotto', async ({
  browser,
}) => {
  // Given an active phone camera, switch it off before sharing.
  await videoCall(
    browser,
    async (mobile, desktop) => {
      await expect
        .poll(async () => (await captureProfile(mobile)).length)
        .toBe(1);
      const before = await captureProfile(mobile);
      await button(mobile, 'Disattiva fotocamera').tap();
      // When the phone shares and turns its camera back on.
      await button(mobile, 'Condividi schermo').tap();
      await button(mobile, 'Interrompi condivisione schermo').waitFor();
      await button(mobile, 'Attiva fotocamera').tap();
      await expect(region(desktop).locator('video')).toHaveCount(3);
      await expect
        .poll(async () => (await captureProfile(mobile)).length)
        .toBe(2);
      const active = await captureProfile(mobile);
      await button(mobile, 'Interrompi condivisione schermo').tap();
      // Then both sources work within budget and the camera returns to its initial profile.
      await expect.poll(() => captureProfile(mobile)).toEqual(before);
      expect(
        active.reduce((sum, v) => sum + (v.width * v.height * v.fps) / 1e6, 0),
      ).toBeLessThan(60);
    },
    async (...pages) => {
      await Promise.all(pages.map(instrument));
    },
  );
});
