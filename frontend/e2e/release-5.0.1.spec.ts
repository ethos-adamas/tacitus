import {
  expect,
  test,
  type Browser,
  type BrowserContext,
  type Locator,
  type Page,
} from '@playwright/test';

type Theme = 'light' | 'dark' | 'retro' | 'evangelion';

type Persona = {
  context: BrowserContext;
  page: Page;
  tacitusId: string;
  nickname: string;
  consoleErrors: string[];
};

type PeerConnectionStatsSnapshot = {
  index: number;
  closed: boolean;
  iceConnectionState: RTCIceConnectionState;
  connectionState: RTCPeerConnectionState;
  audioBytesReceived: number;
  audioPacketsReceived: number;
};

type VideoTileSample = {
  videoWidth: number;
  videoHeight: number;
  readyState: number;
  paused: boolean;
  isLoading: boolean;
  maxChannel: number;
  objectFit: string;
};

const isMobileProject = (): boolean =>
  test.info().project.name === 'chromium-mobile';

const settleLayout = async (page: Page): Promise<void> => {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise<void>(resolve =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );
  });
};

const attachConsoleRecorder = (page: Page): string[] => {
  const errors: string[] = [];
  page.on('console', message => {
    if (message.type() === 'error') {
      const text = message.text();
      if (!text.includes('favicon')) {
        errors.push(text);
      }
    }
  });
  page.on('pageerror', error => {
    errors.push(error.message);
  });
  return errors;
};

const installAlertRecorder = async (context: BrowserContext): Promise<void> => {
  await context.addInitScript(() => {
    const win = window as unknown as {
      __tacitusAlerts?: string[];
    };
    win.__tacitusAlerts = [];
    const recordAlert = (node: Node) => {
      if (!(node instanceof Element)) return;
      const alerts = node.matches('[role="alert"]')
        ? [node]
        : Array.from(node.querySelectorAll('[role="alert"]'));
      for (const el of alerts) {
        const text = (el.textContent ?? '').trim();
        if (text) win.__tacitusAlerts?.push(text);
      }
    };
    const startObserver = () => {
      if (!document.body) {
        requestAnimationFrame(startObserver);
        return;
      }
      const observer = new MutationObserver(mutations => {
        for (const mutation of mutations) {
          for (const added of mutation.addedNodes) {
            recordAlert(added);
          }
        }
      });
      observer.observe(document.body, { childList: true, subtree: true });
    };
    startObserver();
  });
};

const installWebRtcAndDisplayMediaHarness = async (
  context: BrowserContext,
): Promise<void> => {
  await context.addInitScript(() => {
    const win = window as unknown as {
      __e2ePeerConnections?: RTCPeerConnection[];
      __e2eGetCallStats?: () => Promise<PeerConnectionStatsSnapshot[]>;
      __e2eDisplayMode?: 'animated' | 'static';
      __e2eDisplayShareCalls?: number;
      RTCPeerConnection: typeof RTCPeerConnection;
    };
    const trackedPcs: RTCPeerConnection[] = [];
    win.__e2ePeerConnections = trackedPcs;
    win.__e2eDisplayMode = 'animated';
    win.__e2eDisplayShareCalls = 0;

    const NativeRTCPeerConnection = win.RTCPeerConnection;
    if (typeof NativeRTCPeerConnection === 'function') {
      win.RTCPeerConnection = new Proxy(NativeRTCPeerConnection, {
        construct: (target, argArray) => {
          const pc = Reflect.construct(
            target,
            argArray,
            target,
          ) as RTCPeerConnection;
          trackedPcs.push(pc);
          return pc;
        },
      });
    }

    win.__e2eGetCallStats = async () => {
      const results: PeerConnectionStatsSnapshot[] = [];
      for (let index = 0; index < trackedPcs.length; index += 1) {
        const pc = trackedPcs[index];
        const snapshot: PeerConnectionStatsSnapshot = {
          index,
          closed:
            pc.signalingState === 'closed' || pc.connectionState === 'closed',
          iceConnectionState: pc.iceConnectionState,
          connectionState: pc.connectionState,
          audioBytesReceived: 0,
          audioPacketsReceived: 0,
        };
        if (!snapshot.closed) {
          try {
            const report = await pc.getStats();
            report.forEach((rawStat: Record<string, unknown>) => {
              if (rawStat.type !== 'inbound-rtp') return;
              const kind =
                typeof rawStat.kind === 'string'
                  ? rawStat.kind
                  : typeof rawStat.mediaType === 'string'
                    ? rawStat.mediaType
                    : '';
              if (kind === 'audio') {
                if (typeof rawStat.bytesReceived === 'number') {
                  snapshot.audioBytesReceived += rawStat.bytesReceived;
                }
                if (typeof rawStat.packetsReceived === 'number') {
                  snapshot.audioPacketsReceived += rawStat.packetsReceived;
                }
              }
            });
          } catch {
            // PeerConnection may close concurrently while reading stats.
          }
        }
        results.push(snapshot);
      }
      return results;
    };

    const createSyntheticDisplayStream = (): MediaStream => {
      win.__e2eDisplayShareCalls = (win.__e2eDisplayShareCalls ?? 0) + 1;
      const callNumber = win.__e2eDisplayShareCalls;
      const staticMode = win.__e2eDisplayMode === 'static';
      const canvas = document.createElement('canvas');
      canvas.width = 640;
      canvas.height = 360;
      const ctx = canvas.getContext('2d');
      let frameTick = 0;

      const drawFrame = () => {
        if (!ctx) return;
        frameTick += 1;
        ctx.fillStyle = staticMode ? '#00c49a' : '#ff6b00';
        ctx.fillRect(0, 0, canvas.width, canvas.height);

        ctx.fillStyle = staticMode ? '#ffe600' : '#00e5ff';
        const stripeWidth = 80;
        const offset = staticMode ? 0 : (frameTick * 6) % (stripeWidth * 2);
        for (
          let x = -stripeWidth * 2;
          x < canvas.width + stripeWidth * 2;
          x += stripeWidth * 2
        ) {
          ctx.fillRect(x + offset, 0, stripeWidth, canvas.height);
        }

        ctx.fillStyle = '#111827';
        ctx.fillRect(110, 120, 420, 120);
        ctx.fillStyle = '#ffffff';
        ctx.font = 'bold 34px monospace';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(
          `SHARE #${callNumber} ${staticMode ? 'STATIC' : `#${frameTick}`}`,
          canvas.width / 2,
          180,
        );
      };

      drawFrame();
      const stream = canvas.captureStream(15);
      // In static mode, emit only a couple of initial frames and stay mostly idle (simulating a static desktop window).
      const timer = window.setInterval(
        () => {
          if (!staticMode || frameTick < 3) {
            drawFrame();
          }
        },
        staticMode ? 200 : 66,
      );
      const cleanup = () => {
        window.clearInterval(timer);
      };

      for (const track of stream.getVideoTracks()) {
        const originalStop = track.stop.bind(track);
        track.stop = () => {
          cleanup();
          originalStop();
        };
        track.addEventListener('ended', cleanup, { once: true });
      }
      return stream;
    };

    if (navigator.mediaDevices) {
      Object.defineProperty(navigator.mediaDevices, 'getDisplayMedia', {
        configurable: true,
        writable: true,
        value: async () => createSyntheticDisplayStream(),
      });
    }
  });
};

const createPersona = async (
  browser: Browser,
  nickname: string,
  options?: {
    webrtcHarness?: boolean;
    grantClipboard?: boolean;
  },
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
  if (options?.grantClipboard) {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  }
  await installAlertRecorder(context);
  if (options?.webrtcHarness) {
    await installWebRtcAndDisplayMediaHarness(context);
  }
  const page = await context.newPage();
  const consoleErrors = attachConsoleRecorder(page);
  await page.goto('/');
  await page.getByLabel('Nickname', { exact: true }).fill(nickname);
  await page.getByRole('button', { name: 'Crea identità' }).click();
  await expect(page.locator('footer.local-identity')).toHaveAttribute(
    'data-connection',
    'online',
    { timeout: 20_000 },
  );

  await page.getByLabel('Impostazioni', { exact: true }).click();
  const tacitusId = (
    await page.locator('.settings-content .identity code').innerText()
  ).trim();
  await page.keyboard.press('Escape');
  await expect(page.locator('.settings-panel')).toHaveCount(0);

  return { context, page, tacitusId, nickname, consoleErrors };
};

const closePersonas = async (...personas: Persona[]): Promise<void> => {
  for (const persona of personas) {
    await persona.context.close().catch(() => {});
  }
};

const ensureConversationListVisible = async (page: Page): Promise<void> => {
  const backButton = page.getByRole('button', {
    name: 'Torna alle conversazioni',
  });
  if (await backButton.isVisible().catch(() => false)) {
    await backButton.click();
    await expect(page.locator('#conversation-list')).toBeVisible();
  }
};

const openChatRow = async (page: Page, name: string): Promise<void> => {
  await ensureConversationListVisible(page);
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const row = page
    .locator('#conversation-list')
    .getByRole('button', { name: new RegExp(`^${escaped}(?:,|$)`) })
    .first();
  await expect(row).toBeVisible({ timeout: 20_000 });
  await row.click();
  await expect(page.locator('.conversation-title h2')).toContainText(name, {
    timeout: 15_000,
  });
};

const addContact = async (page: Page, tacitusId: string): Promise<void> => {
  await ensureConversationListVisible(page);
  await page.locator('.panel-title .add').click();
  await page
    .getByRole('textbox', { name: 'Tacitus ID', exact: true })
    .fill(tacitusId);
  await page.getByRole('button', { name: 'Aggiungi', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
};

const matchContacts = async (alice: Persona, bob: Persona): Promise<void> => {
  await addContact(alice.page, bob.tacitusId);
  await addContact(bob.page, alice.tacitusId);
  await expect(
    alice.page
      .locator('#conversation-list')
      .getByRole('button', { name: new RegExp(`${bob.nickname}, Online`) }),
  ).toBeVisible({ timeout: 20_000 });
  await expect(
    bob.page
      .locator('#conversation-list')
      .getByRole('button', { name: new RegExp(`${alice.nickname}, Online`) }),
  ).toBeVisible({ timeout: 20_000 });
};

const setTheme = async (page: Page, theme: Theme): Promise<void> => {
  await ensureConversationListVisible(page);
  await page.getByLabel('Impostazioni', { exact: true }).click();
  await page.getByLabel('Tema').selectOption(theme);
  await settleLayout(page);
  await page.keyboard.press('Escape');
  await expect(page.locator('.settings-panel')).toHaveCount(0);
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
};

const isConnectedIceState = (state: RTCIceConnectionState): boolean =>
  state === 'connected' || state === 'completed';

const expectConnectedAudioPeers = async (
  page: Page,
  minPeers: number,
  label: string,
  timeout = 30_000,
): Promise<void> => {
  let lastStats: PeerConnectionStatsSnapshot[] = [];
  await expect
    .poll(
      async () => {
        lastStats = await page.evaluate(async () => {
          const win = window as unknown as {
            __e2eGetCallStats?: () => Promise<PeerConnectionStatsSnapshot[]>;
          };
          return typeof win.__e2eGetCallStats === 'function'
            ? win.__e2eGetCallStats()
            : [];
        });
        return lastStats.filter(
          pc =>
            !pc.closed &&
            isConnectedIceState(pc.iceConnectionState) &&
            pc.audioBytesReceived > 0 &&
            pc.audioPacketsReceived > 0,
        ).length;
      },
      {
        timeout,
        message: `${label}: expected >= ${minPeers} connected audio peers`,
      },
    )
    .toBeGreaterThanOrEqual(minPeers);
};

const sampleTileVideo = async (
  tile: Locator,
): Promise<VideoTileSample | null> =>
  tile.evaluate(tileEl => {
    const video = tileEl.querySelector<HTMLVideoElement>('video.call-video');
    if (!video) return null;
    const videoStyle = getComputedStyle(video);
    let maxChannel = 0;
    if (video.videoWidth > 0 && video.videoHeight > 0) {
      const canvas = document.createElement('canvas');
      canvas.width = 24;
      canvas.height = 24;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        try {
          ctx.drawImage(video, 0, 0, 24, 24);
          const data = ctx.getImageData(0, 0, 24, 24).data;
          for (let i = 0; i < data.length; i += 4) {
            if (data[i] > maxChannel) maxChannel = data[i];
            if (data[i + 1] > maxChannel) maxChannel = data[i + 1];
            if (data[i + 2] > maxChannel) maxChannel = data[i + 2];
          }
        } catch {
          // Canvas sampling failed while frame was unavailable.
        }
      }
    }
    return {
      videoWidth: video.videoWidth,
      videoHeight: video.videoHeight,
      readyState: video.readyState,
      paused: video.paused,
      isLoading: video.classList.contains('is-loading'),
      maxChannel,
      objectFit: videoStyle.objectFit,
    };
  });

const expectLiveNonBlackTileVideo = async (
  tile: Locator,
  label: string,
  timeout = 25_000,
): Promise<VideoTileSample> => {
  let last: VideoTileSample | null = null;
  try {
    await expect
      .poll(
        async () => {
          last = await sampleTileVideo(tile);
          return Boolean(
            last &&
            last.videoWidth > 0 &&
            last.videoHeight > 0 &&
            last.readyState >= 2 &&
            !last.paused &&
            !last.isLoading &&
            last.maxChannel > 10,
          );
        },
        { timeout, message: `${label}: expected live non-black video` },
      )
      .toBe(true);
  } catch (error) {
    throw new Error(
      `${label}: tile video not live/non-black, got ${JSON.stringify(last)}`,
      { cause: error },
    );
  }
  return last!;
};

const openTileContextMenu = async (
  tile: Locator,
  mobile: boolean,
): Promise<void> => {
  if (mobile) {
    const trigger = tile.locator('.call-tile-menu-trigger');
    await expect(trigger).toBeVisible({ timeout: 10_000 });
    await trigger.click();
  } else {
    await tile.click({ button: 'right' });
  }
};

const readRecordedAlerts = async (page: Page): Promise<string[]> =>
  page.evaluate(() => {
    const win = window as unknown as { __tacitusAlerts?: string[] };
    return [...(win.__tacitusAlerts ?? [])];
  });

const expectNoAlertsOrConsoleErrors = async (
  personas: readonly Persona[],
  label: string,
): Promise<void> => {
  for (const persona of personas) {
    await expect(
      persona.page.locator('.toast[role="alert"]'),
      `${label}: visible alert toast on ${persona.nickname}`,
    ).toHaveCount(0);
    const alerts = await readRecordedAlerts(persona.page);
    expect(
      alerts,
      `${label}: recorded [role="alert"] on ${persona.nickname}`,
    ).toEqual([]);
    expect(
      persona.consoleErrors,
      `${label}: console errors on ${persona.nickname}`,
    ).toEqual([]);
  }
};

const expectHorizontallyCenteredInViewport = async (
  page: Page,
  locator: Locator,
  label: string,
): Promise<void> => {
  const viewportWidth = await page.evaluate(() => window.innerWidth);
  const box = await locator.boundingBox();
  expect(box, `${label}: boundingBox must exist`).not.toBeNull();
  expect(box!.width, `${label}: width > 0`).toBeGreaterThan(40);
  expect(box!.x, `${label}: left >= 6px`).toBeGreaterThanOrEqual(6);
  expect(
    box!.x + box!.width,
    `${label}: right <= viewport - 6px`,
  ).toBeLessThanOrEqual(viewportWidth - 6);
  const centerX = box!.x + box!.width / 2;
  expect(
    Math.abs(centerX - viewportWidth / 2),
    `${label}: horizontally centered (center=${centerX}, vp/2=${viewportWidth / 2})`,
  ).toBeLessThanOrEqual(4);
};

test.describe('Tacitus 5.0.1 — Live User Bug Regression E2E Suite', () => {
  test('Scenario 1 — Toast and Modal Dialogs Stay Symmetrically Centered and Readable on Mobile and Desktop', async ({
    browser,
  }) => {
    test.setTimeout(90_000);

    // Given: an authenticated user with clipboard permissions
    const alice = await createPersona(browser, 'alice_toast501', {
      grantClipboard: true,
    });

    try {
      // When: user triggers a notice toast via "Copia Tacitus ID" in Settings
      await alice.page.getByLabel('Impostazioni', { exact: true }).click();
      await expect(alice.page.locator('.settings-panel')).toBeVisible();
      await alice.page
        .getByRole('button', { name: 'Copia Tacitus ID', exact: true })
        .click();

      // Then: .toast is visible, readable, and symmetrically centered inside the viewport (never shifted right)
      const noticeToast = alice.page.locator('.toast.success[role="status"]');
      await expect(noticeToast).toBeVisible({ timeout: 5_000 });
      await expect(noticeToast).toContainText('Tacitus ID copiato.');
      await expectHorizontallyCenteredInViewport(
        alice.page,
        noticeToast,
        'notice-toast-centered',
      );

      // When: user opens the central Changelog modal ("Novità e versioni")
      await alice.page.locator('.settings-changelog-button').click();
      const modal = alice.page.locator('.app-modal-dialog');
      await expect(modal).toBeVisible({ timeout: 5_000 });
      await settleLayout(alice.page);

      // Then: .app-modal-dialog is symmetrically centered inside the viewport with zero right-edge clipping
      await expectHorizontallyCenteredInViewport(
        alice.page,
        modal,
        'changelog-modal-centered',
      );

      await alice.page.keyboard.press('Escape');
      await expect(modal).toHaveCount(0);

      expect(alice.consoleErrors).toEqual([]);
    } finally {
      await closePersonas(alice);
    }
  });

  test('Scenario 2 — Incoming Call Banner Has Zero Text/Button Overlap and High Contrast Across Evangelion and All Themes', async ({
    browser,
  }) => {
    test.setTimeout(120_000);

    // Given: Alice and Bob are matched contacts
    const alice = await createPersona(browser, 'alice_banner501', {
      webrtcHarness: true,
    });
    const bob = await createPersona(browser, 'bob_banner501', {
      webrtcHarness: true,
    });

    try {
      await matchContacts(alice, bob);
      await setTheme(bob.page, 'evangelion');
      await openChatRow(alice.page, bob.nickname);

      // When: Alice initiates a video call so Bob sees .incoming-call-banner in Evangelion theme
      await alice.page
        .getByRole('button', { name: 'Avvia videochiamata', exact: true })
        .click();
      await expect(alice.page.locator('.call-stage')).toBeVisible({
        timeout: 15_000,
      });

      const banner = bob.page.locator('.incoming-call-banner');
      await expect(banner).toBeVisible({ timeout: 15_000 });
      await settleLayout(bob.page);

      // Then: banner is symmetrically centered in viewport
      await expectHorizontallyCenteredInViewport(
        bob.page,
        banner,
        'incoming-banner-evangelion',
      );

      // And: .incoming-call-info (caller name + "Chiamata video in arrivo") has ZERO bounding-box overlap with .incoming-call-actions
      const layout = await bob.page.evaluate(() => {
        const bannerEl = document.querySelector<HTMLElement>(
          '.incoming-call-banner',
        );
        const infoEl = document.querySelector<HTMLElement>(
          '.incoming-call-info',
        );
        const subtitleEl = document.querySelector<HTMLElement>(
          '.incoming-call-subtitle',
        );
        const actionsEl = document.querySelector<HTMLElement>(
          '.incoming-call-actions',
        );
        const acceptEl = document.querySelector<HTMLElement>(
          '.incoming-call-accept',
        );
        if (!bannerEl || !infoEl || !subtitleEl || !actionsEl || !acceptEl) {
          return null;
        }
        const b = bannerEl.getBoundingClientRect();
        const i = infoEl.getBoundingClientRect();
        const s = subtitleEl.getBoundingClientRect();
        const a = actionsEl.getBoundingClientRect();
        const acc = acceptEl.getBoundingClientRect();
        const intersects = (r1: DOMRect, r2: DOMRect): boolean =>
          r1.left < r2.right - 1 &&
          r1.right > r2.left + 1 &&
          r1.top < r2.bottom - 1 &&
          r1.bottom > r2.top + 1;
        return {
          infoOverlapsActions: intersects(i, a),
          subtitleOverlapsAccept: intersects(s, acc),
          subtitleInsideBanner:
            s.left >= b.left - 1 &&
            s.right <= b.right + 1 &&
            s.top >= b.top - 1 &&
            s.bottom <= b.bottom + 1,
          actionsInsideBanner:
            a.left >= b.left - 1 &&
            a.right <= b.right + 1 &&
            a.top >= b.top - 1 &&
            a.bottom <= b.bottom + 1,
          bannerBackgroundImage: getComputedStyle(bannerEl).backgroundImage,
          acceptBackground: getComputedStyle(acceptEl).backgroundColor,
          subtitleText: subtitleEl.textContent?.trim() ?? '',
        };
      });

      expect(layout).not.toBeNull();
      expect(layout!.subtitleText).toBe('Chiamata video in arrivo');
      expect(layout!.infoOverlapsActions).toBe(false);
      expect(layout!.subtitleOverlapsAccept).toBe(false);
      expect(layout!.subtitleInsideBanner).toBe(true);
      expect(layout!.actionsInsideBanner).toBe(true);
      // Evangelion [role="alertdialog"] hazard stripes must NOT leak onto .incoming-call-banner
      expect(layout!.bannerBackgroundImage).toBe('none');

      // Decline cleanly and verify no unexpected errors
      await banner
        .getByRole('button', { name: 'Rifiuta', exact: true })
        .click();
      await expect(banner).toHaveCount(0, { timeout: 10_000 });
      await expect(alice.page.locator('.call-stage')).toHaveCount(0, {
        timeout: 15_000,
      });

      const aliceUnexpectedAlerts = (
        await readRecordedAlerts(alice.page)
      ).filter(text => text !== 'Chiamata rifiutata.');
      expect(
        aliceUnexpectedAlerts,
        'S2-Incoming-Banner-Layout: unexpected alerts on Alice',
      ).toEqual([]);
      expect(
        alice.consoleErrors,
        'S2-Incoming-Banner-Layout: console errors on Alice',
      ).toEqual([]);
      await expectNoAlertsOrConsoleErrors([bob], 'S2-Incoming-Banner-Layout');
    } finally {
      await closePersonas(alice, bob);
    }
  });

  test('Scenario 3 — Dual Screen Share Simultaneous Open, Both Close, Re-Open (Static Frame) & Active Button Visual Feedback', async ({
    browser,
  }) => {
    test.setTimeout(150_000);

    // Given: Alice and Bob in a 1:1 call (testing in Evangelion theme where button CSS specificity is strictest)
    const alice = await createPersona(browser, 'alice_scr501', {
      webrtcHarness: true,
    });
    const bob = await createPersona(browser, 'bob_scr501', {
      webrtcHarness: true,
    });

    try {
      await matchContacts(alice, bob);
      await setTheme(alice.page, 'evangelion');
      await setTheme(bob.page, 'evangelion');
      await openChatRow(alice.page, bob.nickname);
      await openChatRow(bob.page, alice.nickname);

      await alice.page
        .getByRole('button', { name: 'Avvia chiamata vocale', exact: true })
        .click();
      await expect(alice.page.locator('.call-stage')).toBeVisible({
        timeout: 15_000,
      });

      const incomingBanner = bob.page.locator('.incoming-call-banner');
      await expect(incomingBanner).toBeVisible({ timeout: 15_000 });
      await incomingBanner
        .getByRole('button', { name: 'Accetta', exact: true })
        .click();
      await expect(bob.page.locator('.call-stage')).toBeVisible({
        timeout: 15_000,
      });

      await expectConnectedAudioPeers(alice.page, 1, 'S3-alice-audio');
      await expectConnectedAudioPeers(bob.page, 1, 'S3-bob-audio');

      const aliceShareBtnOff = alice.page.getByRole('button', {
        name: 'Condividi schermo',
        exact: true,
      });
      const bobShareBtnOff = bob.page.getByRole('button', {
        name: 'Condividi schermo',
        exact: true,
      });
      const aliceShareBtnOn = alice.page.getByRole('button', {
        name: 'Interrompi condivisione schermo',
        exact: true,
      });
      const bobShareBtnOn = bob.page.getByRole('button', {
        name: 'Interrompi condivisione schermo',
        exact: true,
      });

      // Capture inactive background color before sharing
      await expect(aliceShareBtnOff).toHaveAttribute('data-active', 'false');
      await expect(bobShareBtnOff).toHaveAttribute('data-active', 'false');
      const bobInactiveBg = await bobShareBtnOff.evaluate(
        el => getComputedStyle(el).backgroundColor,
      );

      // When: BOTH Alice and Bob open screen share simultaneously
      await Promise.all([aliceShareBtnOff.click(), bobShareBtnOff.click()]);

      // Then: BOTH buttons visibly switch to active state with distinct background color in Evangelion theme
      await expect(aliceShareBtnOn).toHaveAttribute('data-active', 'true', {
        timeout: 15_000,
      });
      await expect(bobShareBtnOn).toHaveAttribute('data-active', 'true', {
        timeout: 15_000,
      });
      await expect(bobShareBtnOn).toHaveClass(/is-active/);
      const bobActiveBg = await bobShareBtnOn.evaluate(async el => {
        // The first frame of the transition still uses the inactive color.
        const transitions = el
          .getAnimations()
          .filter(
            animation => animation.effect?.getTiming().iterations !== Infinity,
          );
        await Promise.all(transitions.map(animation => animation.finished));
        return getComputedStyle(el).backgroundColor;
      });
      expect(
        bobActiveBg,
        'Active screen-share button must visually change background in Evangelion theme',
      ).not.toBe(bobInactiveBg);

      const aliceLocalScreen = alice.page.locator(
        '.call-tile[data-tile-key="local::screen"]',
      );
      const aliceSeesBobScreen = alice.page.locator(
        `.call-tile[data-tile-key="${bob.tacitusId}::screen"]`,
      );
      const bobLocalScreen = bob.page.locator(
        '.call-tile[data-tile-key="local::screen"]',
      );
      const bobSeesAliceScreen = bob.page.locator(
        `.call-tile[data-tile-key="${alice.tacitusId}::screen"]`,
      );

      await expectLiveNonBlackTileVideo(
        aliceLocalScreen,
        'S3-round1-alice-local',
      );
      await expectLiveNonBlackTileVideo(bobLocalScreen, 'S3-round1-bob-local');
      await expectLiveNonBlackTileVideo(
        aliceSeesBobScreen,
        'S3-round1-alice-sees-bob',
      );
      await expectLiveNonBlackTileVideo(
        bobSeesAliceScreen,
        'S3-round1-bob-sees-alice',
      );

      // When: BOTH Alice and Bob stop screen share concurrently
      await Promise.all([aliceShareBtnOn.click(), bobShareBtnOn.click()]);

      await expect(aliceLocalScreen).toHaveCount(0, { timeout: 15_000 });
      await expect(bobLocalScreen).toHaveCount(0, { timeout: 15_000 });
      await expect(aliceSeesBobScreen).toHaveCount(0, { timeout: 15_000 });
      await expect(bobSeesAliceScreen).toHaveCount(0, { timeout: 15_000 });
      await expect(aliceShareBtnOff).toHaveAttribute('data-active', 'false');
      await expect(bobShareBtnOff).toHaveAttribute('data-active', 'false');

      // When: Bob switches synthetic capture to a STATIC screen frame and re-opens screen share
      await bob.page.evaluate(() => {
        (
          window as unknown as { __e2eDisplayMode?: 'animated' | 'static' }
        ).__e2eDisplayMode = 'static';
      });
      await bobShareBtnOff.click();

      // Then: Bob's screen share re-opens reliably and BOTH Bob and Alice render live non-black video!
      await expect(bobShareBtnOn).toHaveAttribute('data-active', 'true', {
        timeout: 15_000,
      });
      await expectLiveNonBlackTileVideo(
        bobLocalScreen,
        'S3-round2-bob-local-static',
      );
      await expectLiveNonBlackTileVideo(
        aliceSeesBobScreen,
        'S3-round2-alice-sees-bob-static',
      );

      // When: Alice ALSO re-opens screen share while Bob is sharing
      await aliceShareBtnOff.click();
      await expect(aliceShareBtnOn).toHaveAttribute('data-active', 'true', {
        timeout: 15_000,
      });
      await expectLiveNonBlackTileVideo(
        aliceLocalScreen,
        'S3-round2-alice-local',
      );
      await expectLiveNonBlackTileVideo(
        bobSeesAliceScreen,
        'S3-round2-bob-sees-alice',
      );

      // Hang up cleanly
      await alice.page
        .getByRole('button', { name: 'Termina chiamata', exact: true })
        .click();
      await expect(alice.page.locator('.call-stage')).toHaveCount(0, {
        timeout: 15_000,
      });
      await expect(bob.page.locator('.call-stage')).toHaveCount(0, {
        timeout: 15_000,
      });

      await expectNoAlertsOrConsoleErrors(
        [alice, bob],
        'S3-Dual-ScreenShare-Reopen',
      );
    } finally {
      await closePersonas(alice, bob);
    }
  });

  test('Scenario 4 — Spotlight Auto-Applies Fit (contain) and Restores Prior Per-Participant Fit on Exit', async ({
    browser,
  }) => {
    test.setTimeout(150_000);
    const mobile = isMobileProject();

    // Given: Alice and Bob in a 1:1 call with both webcams active in default 'cover' mode
    const alice = await createPersona(browser, 'alice_spot501', {
      webrtcHarness: true,
    });
    const bob = await createPersona(browser, 'bob_spot501', {
      webrtcHarness: true,
    });

    try {
      await matchContacts(alice, bob);
      await openChatRow(alice.page, bob.nickname);
      await openChatRow(bob.page, alice.nickname);

      await alice.page
        .getByRole('button', { name: 'Avvia chiamata vocale', exact: true })
        .click();
      await expect(alice.page.locator('.call-stage')).toBeVisible({
        timeout: 15_000,
      });

      const incomingBanner = bob.page.locator('.incoming-call-banner');
      await expect(incomingBanner).toBeVisible({ timeout: 15_000 });
      await incomingBanner
        .getByRole('button', { name: 'Accetta', exact: true })
        .click();
      await expect(bob.page.locator('.call-stage')).toBeVisible({
        timeout: 15_000,
      });

      await expectConnectedAudioPeers(alice.page, 1, 'S4-alice-audio');
      await expectConnectedAudioPeers(bob.page, 1, 'S4-bob-audio');

      await alice.page
        .getByRole('button', { name: 'Attiva fotocamera', exact: true })
        .click();
      await bob.page
        .getByRole('button', { name: 'Attiva fotocamera', exact: true })
        .click();

      const localTile = alice.page.locator('.call-tile[data-tile-key="local"]');
      const remoteTile = alice.page.locator(
        `.call-tile[data-tile-key="${bob.tacitusId}"]`,
      );

      await expectLiveNonBlackTileVideo(localTile, 'S4-local-cam');
      await expectLiveNonBlackTileVideo(remoteTile, 'S4-remote-cam');

      const expectFit = async (
        tile: Locator,
        expected: 'cover' | 'contain',
        label: string,
      ) => {
        const sample = await sampleTileVideo(tile);
        expect(sample, `${label}: video present`).not.toBeNull();
        expect(sample!.objectFit, `${label}: object-fit`).toBe(expected);
      };

      // Initially grid tiles are 'cover'
      await expectFit(remoteTile, 'cover', 'initial-grid-remote');
      await expectFit(localTile, 'cover', 'initial-grid-local');

      // When: Alice clicks Bob's tile to spotlight it
      await remoteTile.locator('.call-tile-trigger').click();
      await expect(remoteTile).toHaveClass(/spotlight/);

      // Then: spotlighted tile automatically renders with 'contain' (not zoomed/cropped) while strip stays 'cover'
      await expectFit(remoteTile, 'contain', 'spotlight-auto-contain');
      await expectFit(localTile, 'cover', 'strip-keeps-cover');

      // When: Alice clicks Bob's tile again to restore grid view
      await remoteTile.locator('.call-tile-trigger').click();
      await expect(remoteTile).not.toHaveClass(/spotlight/);

      // Then: Bob's tile restores to its pre-spotlight setting ('cover')
      await expectFit(remoteTile, 'cover', 'restored-grid-cover');

      // When: Alice explicitly sets Bob's tile to 'Adatta al riquadro' (contain) in grid
      await openTileContextMenu(remoteTile, mobile);
      await alice.page
        .locator('.call-tile-context-menu')
        .getByRole('menuitem', { name: 'Adatta al riquadro', exact: true })
        .click();
      await expectFit(remoteTile, 'contain', 'user-chosen-grid-contain');

      // When: Alice spotlights Bob, temporarily switches to 'Riempi riquadro' inside spotlight, then exits spotlight
      await remoteTile.locator('.call-tile-trigger').click();
      await expect(remoteTile).toHaveClass(/spotlight/);
      await expectFit(remoteTile, 'contain', 'spotlight-with-saved-contain');

      await openTileContextMenu(remoteTile, mobile);
      await alice.page
        .locator('.call-tile-context-menu')
        .getByRole('menuitem', { name: 'Riempi riquadro', exact: true })
        .click();
      await expectFit(remoteTile, 'cover', 'spotlight-ephemeral-cover');

      await remoteTile.locator('.call-tile-trigger').click();
      await expect(remoteTile).not.toHaveClass(/spotlight/);

      // Then: Bob's tile restores to the user's pre-spotlight saved setting ('contain')!
      await expectFit(
        remoteTile,
        'contain',
        'restored-user-chosen-grid-contain',
      );

      await alice.page
        .getByRole('button', { name: 'Termina chiamata', exact: true })
        .click();
      await expect(alice.page.locator('.call-stage')).toHaveCount(0, {
        timeout: 15_000,
      });
      await expect(bob.page.locator('.call-stage')).toHaveCount(0, {
        timeout: 15_000,
      });

      await expectNoAlertsOrConsoleErrors(
        [alice, bob],
        'S4-Spotlight-AutoFit-Restore',
      );
    } finally {
      await closePersonas(alice, bob);
    }
  });

  test('Scenario 5 — 1:1 Call Automatically Hangs Up When the Other Participant Disconnects (Active Call & Incoming Ringing)', async ({
    browser,
  }) => {
    test.setTimeout(120_000);

    // Given: Alice and Bob are in an active 1:1 WebRTC call
    const alice = await createPersona(browser, 'alice_dc501', {
      webrtcHarness: true,
    });
    const bob = await createPersona(browser, 'bob_dc501', {
      webrtcHarness: true,
    });
    const carol = await createPersona(browser, 'carol_dc501', {
      webrtcHarness: true,
    });

    try {
      await matchContacts(alice, bob);
      await matchContacts(alice, carol);
      await openChatRow(alice.page, bob.nickname);
      await openChatRow(bob.page, alice.nickname);

      await alice.page
        .getByRole('button', { name: 'Avvia chiamata vocale', exact: true })
        .click();
      await expect(alice.page.locator('.call-stage')).toBeVisible({
        timeout: 15_000,
      });

      const bobIncoming = bob.page.locator('.incoming-call-banner');
      await expect(bobIncoming).toBeVisible({ timeout: 15_000 });
      await bobIncoming
        .getByRole('button', { name: 'Accetta', exact: true })
        .click();
      await expect(bob.page.locator('.call-stage')).toBeVisible({
        timeout: 15_000,
      });

      await expectConnectedAudioPeers(alice.page, 1, 'S5-alice-audio');
      await expectConnectedAudioPeers(bob.page, 1, 'S5-bob-audio');

      // When: Bob abruptly disconnects (browser tab/context closed without clicking Hang Up)
      await bob.context.close();

      // Then: Alice's 1:1 call automatically terminates promptly
      await expect(alice.page.locator('.call-stage')).toHaveCount(0, {
        timeout: 10_000,
      });
      await expect(alice.page.locator('.mini-call-bar')).toHaveCount(0, {
        timeout: 5_000,
      });

      // When: Carol calls Alice (incoming ringing), then Carol abruptly disconnects before Alice answers
      await openChatRow(carol.page, alice.nickname);
      await carol.page
        .getByRole('button', { name: 'Avvia chiamata vocale', exact: true })
        .click();
      const aliceIncoming = alice.page.locator('.incoming-call-banner');
      await expect(aliceIncoming).toBeVisible({ timeout: 15_000 });

      await carol.context.close();

      // Then: Alice's incoming call banner disappears automatically
      await expect(aliceIncoming).toHaveCount(0, { timeout: 10_000 });

      const allowedDisconnectAlerts = new Set([
        'Chiamata terminata: contatto disconnesso.',
        'Chiamata terminata: connessione persa.',
      ]);
      const unexpectedAlerts = (await readRecordedAlerts(alice.page)).filter(
        text => !allowedDisconnectAlerts.has(text),
      );
      expect(
        unexpectedAlerts,
        'S5-Direct-Call-Disconnect-Hangup: unexpected alerts on Alice',
      ).toEqual([]);
      expect(
        alice.consoleErrors,
        'S5-Direct-Call-Disconnect-Hangup: console errors on Alice',
      ).toEqual([]);
    } finally {
      await closePersonas(alice, bob, carol);
    }
  });
});
