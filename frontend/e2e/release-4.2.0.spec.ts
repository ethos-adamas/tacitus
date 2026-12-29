import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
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
  signalingState: RTCSignalingState;
  audioBytesReceived: number;
  audioPacketsReceived: number;
  videoFramesDecoded: number;
  videoFrameWidth: number;
  videoFrameHeight: number;
};

type VideoFrameSample = {
  className: string;
  videoWidth: number;
  videoHeight: number;
  readyState: number;
  paused: boolean;
  isLoading: boolean;
  opacity: number;
  maxChannel: number;
  pixelVariance: number;
};

type RectSnapshot = {
  top: number;
  height: number;
};

const THEMES: readonly Theme[] = ['light', 'dark', 'retro', 'evangelion'];
const DESKTOP_VIEWPORT = { width: 1280, height: 800 } as const;
const MOBILE_VIEWPORT = { width: 390, height: 844 } as const;
const SCRATCH_DIR = process.env.TACITUS_E2E_SCREENSHOT_DIR;
const EXIF_SENTINEL = 'TACITUS_SECRET_GPS_45_999';
const EXIF_SENTINEL_PREFIX = 'TACITUS_SECRET_GPS';

const isMobileProject = (): boolean =>
  test.info().project.name === 'chromium-mobile';

const modeSlug = (): 'mobile' | 'desktop' =>
  isMobileProject() ? 'mobile' : 'desktop';

const saveScreenshot = async (page: Page, filename: string): Promise<void> => {
  if (!SCRATCH_DIR) return;
  mkdirSync(SCRATCH_DIR, { recursive: true });
  await page.screenshot({ path: join(SCRATCH_DIR, filename) });
};

const settleLayout = async (page: Page): Promise<void> => {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise<void>(resolve =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );
  });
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

const installWebRtcHarness = async (context: BrowserContext): Promise<void> => {
  await context.addInitScript(() => {
    const win = window as unknown as {
      __e2ePeerConnections?: RTCPeerConnection[];
      __e2eWsLog?: Array<Record<string, unknown>>;
      __e2eGetCallStats?: () => Promise<PeerConnectionStatsSnapshot[]>;
      RTCPeerConnection: typeof RTCPeerConnection;
      WebSocket: typeof WebSocket;
    };

    const trackedPcs: RTCPeerConnection[] = [];
    win.__e2ePeerConnections = trackedPcs;

    const wsLog: Array<Record<string, unknown>> = [];
    win.__e2eWsLog = wsLog;
    const recordWs = (dir: 'tx' | 'rx', raw: unknown) => {
      if (typeof raw !== 'string') return;
      try {
        const parsed = JSON.parse(raw) as Record<string, unknown>;
        const type = typeof parsed.type === 'string' ? parsed.type : '';
        if (parsed.signal_kind === 'ice') return;
        if (
          type.startsWith('group.call') ||
          type.startsWith('group.pairwise') ||
          type.startsWith('device.') ||
          type === 'error'
        ) {
          wsLog.push({
            t: Math.round(performance.now()),
            dir,
            type,
            signalKind: parsed.signal_kind,
            kind: parsed.kind,
            video: parsed.video,
            fromDev: parsed.from_device_id,
            toDev: parsed.to_device_id,
            participants: Array.isArray(parsed.participants)
              ? parsed.participants.map(p => ({
                  dev: (p as Record<string, unknown>).device_id,
                  video: (p as Record<string, unknown>).video,
                }))
              : undefined,
          });
          if (wsLog.length > 150) wsLog.shift();
        }
      } catch {
        // Non-JSON WS frame
      }
    };
    const NativeWebSocket = win.WebSocket;
    if (typeof NativeWebSocket === 'function') {
      win.WebSocket = new Proxy(NativeWebSocket, {
        construct: (target, argArray) => {
          const ws = Reflect.construct(target, argArray, target) as WebSocket;
          if (ws.url.endsWith('/ws')) {
            const origSend = ws.send.bind(ws);
            ws.send = (data: Parameters<WebSocket['send']>[0]) => {
              recordWs('tx', data);
              return origSend(data);
            };
            ws.addEventListener('message', ev => recordWs('rx', ev.data));
          }
          return ws;
        },
      });
    }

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
          signalingState: pc.signalingState,
          audioBytesReceived: 0,
          audioPacketsReceived: 0,
          videoFramesDecoded: 0,
          videoFrameWidth: 0,
          videoFrameHeight: 0,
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
              } else if (kind === 'video') {
                if (typeof rawStat.framesDecoded === 'number') {
                  snapshot.videoFramesDecoded += rawStat.framesDecoded;
                }
                if (
                  typeof rawStat.frameWidth === 'number' &&
                  rawStat.frameWidth > snapshot.videoFrameWidth
                ) {
                  snapshot.videoFrameWidth = rawStat.frameWidth;
                }
                if (
                  typeof rawStat.frameHeight === 'number' &&
                  rawStat.frameHeight > snapshot.videoFrameHeight
                ) {
                  snapshot.videoFrameHeight = rawStat.frameHeight;
                }
              }
            });
          } catch {
            // PeerConnection may have closed concurrently while reading stats.
          }
        }
        results.push(snapshot);
      }
      return results;
    };
  });
};

const readRecordedAlerts = async (page: Page): Promise<string[]> =>
  page.evaluate(() => {
    const win = window as unknown as { __tacitusAlerts?: string[] };
    return [...(win.__tacitusAlerts ?? [])];
  });

const expectNoAlerts = async (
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
      `${label}: recorded [role="alert"] entries on ${persona.nickname}`,
    ).toEqual([]);
  }
};

const readCallStats = async (
  page: Page,
): Promise<PeerConnectionStatsSnapshot[]> =>
  page.evaluate(async () => {
    const win = window as unknown as {
      __e2eGetCallStats?: () => Promise<PeerConnectionStatsSnapshot[]>;
    };
    if (typeof win.__e2eGetCallStats !== 'function') return [];
    return win.__e2eGetCallStats();
  });

const isConnectedIceState = (state: RTCIceConnectionState): boolean =>
  state === 'connected' || state === 'completed';

const expectConnectedAudioPeers = async (
  page: Page,
  minPeers: number,
  label: string,
  timeout = 30_000,
): Promise<void> => {
  let lastStats: PeerConnectionStatsSnapshot[] = [];
  try {
    await expect
      .poll(
        async () => {
          lastStats = await readCallStats(page);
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
          message: `${label}: expected at least ${minPeers} connected audio peers`,
        },
      )
      .toBeGreaterThanOrEqual(minPeers);
  } catch (error) {
    throw new Error(
      `${label}: expected at least ${minPeers} connected audio peers, got stats=${JSON.stringify(lastStats)}`,
      { cause: error },
    );
  }
};

const expectDecodingVideoPeers = async (
  page: Page,
  minVideoPeers: number,
  label: string,
  timeout = 30_000,
): Promise<void> => {
  let lastStats: PeerConnectionStatsSnapshot[] = [];
  try {
    await expect
      .poll(
        async () => {
          lastStats = await readCallStats(page);
          return lastStats.filter(
            pc =>
              !pc.closed &&
              isConnectedIceState(pc.iceConnectionState) &&
              pc.videoFramesDecoded > 0 &&
              pc.videoFrameWidth > 0 &&
              pc.videoFrameHeight > 0,
          ).length;
        },
        {
          timeout,
          message: `${label}: expected at least ${minVideoPeers} video-decoding peers`,
        },
      )
      .toBeGreaterThanOrEqual(minVideoPeers);
  } catch (error) {
    throw new Error(
      `${label}: expected at least ${minVideoPeers} video-decoding peers, got stats=${JSON.stringify(lastStats)}`,
      { cause: error },
    );
  }
};

const expectLiveNonBlackVideos = async (
  page: Page,
  expectedCount: number,
  label: string,
  selector = 'video.call-video',
  timeout = 25_000,
): Promise<VideoFrameSample[]> => {
  let lastSamples: VideoFrameSample[] = [];
  try {
    await expect
      .poll(
        async () => {
          lastSamples = await page.evaluate(videoSelector => {
            const videos = Array.from(
              document.querySelectorAll<HTMLVideoElement>(videoSelector),
            );
            const canvas = document.createElement('canvas');
            canvas.width = 64;
            canvas.height = 64;
            const ctx = canvas.getContext('2d', { willReadFrequently: true });
            return videos.map(video => {
              let maxChannel = 0;
              let pixelVariance = 0;
              if (
                ctx &&
                video.videoWidth > 0 &&
                video.videoHeight > 0 &&
                video.readyState >= 2
              ) {
                try {
                  ctx.clearRect(0, 0, canvas.width, canvas.height);
                  ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
                  const data = ctx.getImageData(
                    0,
                    0,
                    canvas.width,
                    canvas.height,
                  ).data;
                  let sum = 0;
                  let sumSq = 0;
                  const count = data.length / 4;
                  for (let i = 0; i < data.length; i += 4) {
                    const r = data[i];
                    const g = data[i + 1];
                    const b = data[i + 2];
                    const brightest = Math.max(r, g, b);
                    if (brightest > maxChannel) {
                      maxChannel = brightest;
                    }
                    const luma = 0.299 * r + 0.587 * g + 0.114 * b;
                    sum += luma;
                    sumSq += luma * luma;
                  }
                  const mean = sum / count;
                  pixelVariance = Math.max(0, sumSq / count - mean * mean);
                } catch {
                  maxChannel = 0;
                  pixelVariance = 0;
                }
              }
              return {
                className: video.className,
                videoWidth: video.videoWidth,
                videoHeight: video.videoHeight,
                readyState: video.readyState,
                paused: video.paused,
                isLoading: video.classList.contains('is-loading'),
                opacity: Number(getComputedStyle(video).opacity),
                maxChannel,
                pixelVariance,
              };
            });
          }, selector);

          return (
            lastSamples.length === expectedCount &&
            lastSamples.every(
              sample =>
                sample.videoWidth > 0 &&
                sample.videoHeight > 0 &&
                sample.readyState >= 2 &&
                !sample.isLoading &&
                sample.opacity === 1 &&
                sample.maxChannel > 25 &&
                sample.pixelVariance > 0,
            )
          );
        },
        {
          timeout,
          message: `${label}: expected ${expectedCount} live non-black videos matching ${selector}`,
        },
      )
      .toBe(true);
  } catch (error) {
    const diag = await page
      .evaluate(() => {
        const win = window as unknown as {
          __e2eWsLog?: Array<Record<string, unknown>>;
          __e2ePeerConnections?: RTCPeerConnection[];
        };
        const tiles = Array.from(
          document.querySelectorAll<HTMLElement>('.call-tile'),
        ).map(el => ({
          className: el.className,
          text: el.textContent?.trim(),
        }));
        const pcs = (win.__e2ePeerConnections ?? []).map(pc => ({
          sig: pc.signalingState,
          ice: pc.iceConnectionState,
          rxTracks: pc.getReceivers().map(r => ({
            kind: r.track?.kind,
            state: r.track?.readyState,
            muted: r.track?.muted,
          })),
        }));
        return {
          tiles,
          pcs,
          wsLogTail: (win.__e2eWsLog ?? []).slice(-40),
        };
      })
      .catch(() => ({}));
    throw new Error(
      `${label}: expected ${expectedCount} live non-black videos (opacity=1, videoWidth>0, pixelVariance>0) matching ${selector}, got=${JSON.stringify(lastSamples)}, diag=${JSON.stringify(diag)}`,
      { cause: error },
    );
  }
  return lastSamples;
};

const createViewportContext = async (
  browser: Browser,
  mode: 'desktop' | 'mobile',
): Promise<BrowserContext> => {
  const isMobile = mode === 'mobile';
  const context = await browser.newContext({
    viewport: isMobile ? MOBILE_VIEWPORT : DESKTOP_VIEWPORT,
    isMobile,
    hasTouch: isMobile,
    deviceScaleFactor: isMobile ? 2 : 1,
    acceptDownloads: true,
    permissions: ['microphone', 'camera', 'clipboard-read', 'clipboard-write'],
  });
  await installAlertRecorder(context);
  await installWebRtcHarness(context);
  return context;
};

const createProjectContext = async (
  browser: Browser,
): Promise<BrowserContext> => createViewportContext(browser, modeSlug());

const ensureConversationListVisible = async (page: Page): Promise<void> => {
  const chatBackButton = page.locator(
    '.conversation-title button[aria-label="Torna alle conversazioni"]',
  );
  if (await chatBackButton.isVisible()) {
    await chatBackButton.click();
    await settleLayout(page);
  }
};

const readTacitusId = async (page: Page): Promise<string> => {
  await ensureConversationListVisible(page);
  await page.getByLabel('Impostazioni', { exact: true }).click();
  const tacitusId = (
    await page.locator('.settings-panel .identity code').innerText()
  ).trim();
  await page.keyboard.press('Escape');
  await expect(page.locator('.settings-panel')).toHaveCount(0);
  return tacitusId;
};

const attachConsoleRecorder = (page: Page): string[] => {
  const consoleErrors: string[] = [];
  page.on('console', msg => {
    if (msg.type() === 'error') {
      consoleErrors.push(msg.text());
    }
  });
  page.on('pageerror', error => {
    consoleErrors.push(`pageerror: ${error.message}`);
  });
  return consoleErrors;
};

const createPersona = async (
  browser: Browser,
  nickname: string,
  mode?: 'desktop' | 'mobile',
): Promise<Persona> => {
  const context = mode
    ? await createViewportContext(browser, mode)
    : await createProjectContext(browser);
  const page = await context.newPage();
  const consoleErrors = attachConsoleRecorder(page);
  await page.goto('/');
  await page.getByLabel('Nickname', { exact: true }).fill(nickname);
  await page.getByRole('button', { name: 'Crea identità' }).click();
  await expect(page.locator('footer.local-identity')).toHaveAttribute(
    'data-connection',
    'online',
    { timeout: 15_000 },
  );
  const tacitusId = await readTacitusId(page);
  return { context, page, tacitusId, nickname, consoleErrors };
};

const pairLinkedDevice = async (
  browser: Browser,
  primary: Persona,
  deviceLabel: string,
  mode?: 'desktop' | 'mobile',
): Promise<Persona> => {
  const context = mode
    ? await createViewportContext(browser, mode)
    : await createProjectContext(browser);
  const page = await context.newPage();
  const consoleErrors = attachConsoleRecorder(page);
  await page.goto('/');
  await page.getByRole('tab', { name: 'Aggiungi dispositivo' }).click();
  await page.getByLabel(/Tacitus ID \(o link\)/i).fill(primary.tacitusId);
  await page.getByLabel(/Nome di questo dispositivo/i).fill(deviceLabel);
  await page
    .getByRole('button', { name: 'Genera codice', exact: true })
    .click();
  const pairingCode = (
    await page.getByTestId('login-pairing-code').innerText()
  ).trim();
  expect(pairingCode).toMatch(/^tacitus-pair:\/\/v3\//);

  await ensureConversationListVisible(primary.page);
  await primary.page.getByLabel('Impostazioni', { exact: true }).click();
  await primary.page
    .getByRole('button', { name: 'Dispositivi', exact: true })
    .click();
  await primary.page
    .getByLabel('Codice dispositivo', { exact: true })
    .fill(pairingCode);
  await primary.page
    .getByRole('button', { name: 'Aggiungi dispositivo', exact: true })
    .click();
  await expect(
    primary.page.getByText(deviceLabel, { exact: true }),
  ).toBeVisible({ timeout: 15_000 });
  await primary.page.keyboard.press('Escape');
  await expect(primary.page.locator('.settings-panel')).toHaveCount(0);

  const connectNowBtn = page.getByRole('button', {
    name: 'Connetti ora',
    exact: true,
  });
  if (await connectNowBtn.isVisible().catch(() => false)) {
    await connectNowBtn.click().catch(() => undefined);
  }

  await expect(page.locator('footer.local-identity')).toHaveAttribute(
    'data-connection',
    'online',
    { timeout: 20_000 },
  );

  return {
    context,
    page,
    tacitusId: primary.tacitusId,
    nickname: primary.nickname,
    consoleErrors,
  };
};

const closePersonas = async (...personas: Persona[]): Promise<void> => {
  for (const persona of personas) {
    await persona.context.close();
  }
};

const addContact = async (page: Page, tacitusId: string): Promise<void> => {
  await ensureConversationListVisible(page);
  await page.locator('.panel-title .add').click();
  await page
    .getByRole('textbox', { name: 'Tacitus ID', exact: true })
    .fill(tacitusId);
  await page.getByRole('button', { name: 'Aggiungi', exact: true }).click();
};

const matchContacts = async (
  first: Persona,
  second: Persona,
): Promise<void> => {
  await addContact(first.page, second.tacitusId);
  await addContact(second.page, first.tacitusId);
  await expect(
    first.page
      .locator('#conversation-list')
      .getByRole('button', { name: new RegExp(`${second.nickname}, Online`) }),
  ).toBeVisible({ timeout: 15_000 });
  await expect(
    second.page
      .locator('#conversation-list')
      .getByRole('button', { name: new RegExp(`${first.nickname}, Online`) }),
  ).toBeVisible({ timeout: 15_000 });
};

const openChatRow = async (page: Page, name: string): Promise<void> => {
  await ensureConversationListVisible(page);
  const row = page
    .locator('#conversation-list [data-chat-row]')
    .filter({
      has: page.locator('.contact-name-title, .group-row-title', {
        hasText: name,
      }),
    })
    .first();
  await expect(row).toBeVisible({ timeout: 15_000 });
  await row.click();
  await expect(page.locator('.conversation-title')).toContainText(name, {
    timeout: 15_000,
  });
};

const sendText = async (page: Page, text: string): Promise<void> => {
  const input = page.getByLabel('Messaggio', { exact: true });
  await expect(input).toBeEnabled({ timeout: 15_000 });
  await input.fill(text);
  await page.getByRole('button', { name: 'Invia', exact: true }).click();
  await expect(input).toHaveValue('');
};

const createGroupWithMembers = async (
  creator: Persona,
  groupName: string,
  members: readonly Persona[],
): Promise<void> => {
  await ensureConversationListVisible(creator.page);
  await creator.page
    .getByRole('button', { name: 'Crea gruppo', exact: true })
    .click();
  const dialog = creator.page.getByRole('dialog', { name: 'Crea gruppo' });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel('Nome del gruppo').fill(groupName);
  for (const member of members) {
    await dialog
      .getByRole('checkbox', { name: member.nickname, exact: true })
      .check();
  }
  await dialog.getByRole('button', { name: 'Crea gruppo' }).click();

  await Promise.all(
    members.map(async member => {
      await ensureConversationListVisible(member.page);
      const invite = member.page.locator('.group-invite', {
        hasText: groupName,
      });
      await expect(invite).toBeVisible({ timeout: 15_000 });
      await invite
        .getByRole('button', { name: 'Accetta', exact: true })
        .click();
    }),
  );

  await expect(
    creator.page
      .locator('.conversation-title')
      .getByText(`${members.length + 1} online`),
  ).toBeVisible({ timeout: 20_000 });
};

const readMainChatNames = async (page: Page): Promise<string[]> => {
  await ensureConversationListVisible(page);
  return page.evaluate(() =>
    Array.from(
      document.querySelectorAll<HTMLElement>(
        '#conversation-list [data-chat-row]',
      ),
    ).map(el =>
      (
        el.querySelector<HTMLElement>('.contact-name-title, .group-row-title')
          ?.textContent ?? ''
      ).trim(),
    ),
  );
};

const selectTheme = async (page: Page, theme: Theme): Promise<void> => {
  await ensureConversationListVisible(page);
  await page.getByLabel('Impostazioni', { exact: true }).click();
  await page.getByLabel('Tema').selectOption(theme);
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
  await page.keyboard.press('Escape');
  await expect(page.locator('.settings-panel')).toHaveCount(0);
  await settleLayout(page);
};

const triggerTouchLongPress = async (
  page: Page,
  target: Locator,
  menuLocator: Locator,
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
    await expect(menuLocator).toBeVisible({ timeout: 3_000 });
    await session.send('Input.dispatchTouchEvent', {
      type: 'touchEnd',
      touchPoints: [],
    });
  } finally {
    await session.detach();
  }
};

const archiveContact = async (
  page: Page,
  contactName: string,
  mobile: boolean,
): Promise<void> => {
  await ensureConversationListVisible(page);
  if (!mobile) {
    const row = page
      .locator('#conversation-list [data-chat-row]')
      .filter({
        has: page.locator('.contact-name-title', { hasText: contactName }),
      })
      .first();
    await expect(row).toBeVisible({ timeout: 15_000 });
    await row.click({ button: 'right' });
    const menu = page.getByRole('menu', { name: `Azioni per ${contactName}` });
    await expect(menu).toBeVisible();
    await menu
      .getByRole('menuitem', { name: 'Archivia chat', exact: true })
      .click();
    await expect(menu).toHaveCount(0);
    return;
  }

  await openChatRow(page, contactName);
  await page
    .getByRole('button', { name: 'Impostazioni del contatto', exact: true })
    .click();
  const dialog = page.getByRole('dialog', {
    name: 'Impostazioni del contatto',
  });
  await expect(dialog).toBeVisible();
  await dialog
    .getByRole('checkbox', { name: 'Archivia chat', exact: true })
    .check();
  await dialog.getByRole('button', { name: 'Chiudi' }).last().click();
  await expect(dialog).toHaveCount(0);
  await ensureConversationListVisible(page);
};

const setLocalNickname = async (
  page: Page,
  originalNickname: string,
  localNickname: string,
): Promise<void> => {
  await openChatRow(page, originalNickname);
  await page
    .getByRole('button', { name: 'Impostazioni del contatto', exact: true })
    .click();
  const dialog = page.getByRole('dialog', {
    name: 'Impostazioni del contatto',
  });
  await expect(dialog).toBeVisible();
  await dialog
    .getByRole('button', { name: 'Imposta nome locale', exact: true })
    .click();
  await dialog.getByLabel('Nome locale', { exact: true }).fill(localNickname);
  await dialog.getByRole('button', { name: 'Salva', exact: true }).click();
  await dialog.getByRole('button', { name: 'Chiudi' }).last().click();
  await expect(dialog).toHaveCount(0);
};

const pullDownConversationList = async (page: Page): Promise<void> => {
  const list = page.locator('#conversation-list');
  await expect(list).toBeVisible();
  await list.evaluate(el => {
    el.scrollTop = 0;
  });
  const box = await list.boundingBox();
  expect(box).toBeTruthy();

  const startX = box!.x + box!.width / 2;
  const startY = box!.y + 96;
  const pullDistance = 140;

  const cdp = await page.context().newCDPSession(page);
  try {
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [{ id: 1, x: startX, y: startY }],
    });
    const steps = 10;
    for (let step = 1; step <= steps; step += 1) {
      const y = startY + (pullDistance * step) / steps;
      await cdp.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: [{ id: 1, x: startX, y }],
      });
      await page.evaluate(
        () =>
          new Promise<void>(resolve => requestAnimationFrame(() => resolve())),
      );
    }
    await expect(
      page.locator('.archived-pull-slot[data-ready="true"]'),
    ).toBeVisible({ timeout: 3_000 });
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchEnd',
      touchPoints: [],
    });
  } finally {
    await cdp.detach();
  }
};

const assertSidebarAndArchiveGeometry = async (
  page: Page,
  label: string,
): Promise<Record<string, RectSnapshot>> => {
  await settleLayout(page);
  const result = await page.evaluate(() => {
    const doc = document.documentElement;
    const issues: string[] = [];
    if (doc.scrollWidth > doc.clientWidth + 1) {
      issues.push(
        `document scrollWidth=${doc.scrollWidth} > clientWidth=${doc.clientWidth}`,
      );
    }
    const list = document.getElementById('conversation-list');
    if (!list) {
      throw new Error('Missing #conversation-list');
    }
    const listRect = list.getBoundingClientRect();
    if (list.scrollWidth > list.clientWidth + 2) {
      issues.push(
        `#conversation-list overflow scrollWidth=${list.scrollWidth} > clientWidth=${list.clientWidth}`,
      );
    }
    const archiveRow = list.querySelector<HTMLElement>('.archived-chats-row');
    if (!archiveRow) {
      throw new Error('Missing .archived-chats-row');
    }
    const archiveRect = archiveRow.getBoundingClientRect();
    if (archiveRect.right > listRect.right + 1) {
      issues.push(
        `.archived-chats-row right=${archiveRect.right.toFixed(1)} > list right=${listRect.right.toFixed(1)}`,
      );
    }

    const targets = [
      '.app-shell',
      '.panel-title',
      '.archived-chats-row',
      '#conversation-list [data-chat-row]',
      '.local-identity',
    ];
    const metrics: Record<string, RectSnapshot> = {};
    for (const selector of targets) {
      const el = document.querySelector<HTMLElement>(selector);
      if (!el) throw new Error(`Missing element for selector ${selector}`);
      const r = el.getBoundingClientRect();
      metrics[selector] = { top: r.top, height: r.height };
    }
    return { issues, metrics };
  });

  expect(result.issues, `Overflow check (${label})`).toEqual([]);
  return result.metrics;
};

const createJpegWithExifSentinel = async (
  page: Page,
  color: string,
  width = 320,
  height = 240,
): Promise<Buffer> => {
  const baseJpegBase64 = await page.evaluate(
    ({ fill, w, h }) => {
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d')!;
      ctx.fillStyle = fill;
      ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = '#f8fafc';
      ctx.fillRect(
        Math.round(w / 4),
        Math.round(h / 4),
        Math.round(w / 2),
        Math.round(h / 2),
      );
      return canvas.toDataURL('image/jpeg', 0.9).split(',')[1];
    },
    { fill: color, w: width, h: height },
  );
  const rawJpeg = Buffer.from(baseJpegBase64, 'base64');
  expect(rawJpeg[0]).toBe(0xff);
  expect(rawJpeg[1]).toBe(0xd8);

  const exifPayload = Buffer.concat([
    Buffer.from('Exif\0\0', 'latin1'),
    Buffer.from([0x4d, 0x4d, 0x00, 0x2a, 0x00, 0x00, 0x00, 0x08, 0x00, 0x00]),
    Buffer.from(EXIF_SENTINEL, 'latin1'),
  ]);
  const app1Len = exifPayload.length + 2;
  const app1Header = Buffer.from([
    0xff,
    0xe1,
    (app1Len >> 8) & 0xff,
    app1Len & 0xff,
  ]);
  const jpegWithExif = Buffer.concat([
    rawJpeg.subarray(0, 2),
    app1Header,
    exifPayload,
    rawJpeg.subarray(2),
  ]);
  expect(jpegWithExif.includes(Buffer.from(EXIF_SENTINEL, 'latin1'))).toBe(
    true,
  );
  return jpegWithExif;
};

const hangUpAll = async (personas: readonly Persona[]): Promise<void> => {
  for (const persona of personas) {
    const hangupBtn = persona.page.getByRole('button', {
      name: 'Termina chiamata',
      exact: true,
    });
    if (await hangupBtn.isVisible().catch(() => false)) {
      await hangupBtn.click();
    }
  }
  for (const persona of personas) {
    await expect(persona.page.locator('.call-stage')).toHaveCount(0, {
      timeout: 15_000,
    });
  }
};

test.describe('Tacitus 4.2.0 — E2E Release Verification (Desktop & Mobile)', () => {
  test('Scenario 1 — New Contact Lands at Top + Telegram-Style Archived Chats (Auto-Unarchive, Collapse/Pull-Down, 4 Themes)', async ({
    browser,
  }) => {
    test.setTimeout(150_000);
    const mobile = isMobileProject();

    // Given: Alice, Bob, and Carol exist; Alice & Bob connect and exchange a message
    const [alice, bob, carol] = await Promise.all([
      createPersona(browser, 'alice_a42'),
      createPersona(browser, 'bob_a42'),
      createPersona(browser, 'carol_a42'),
    ]);

    try {
      await matchContacts(alice, bob);
      await openChatRow(alice.page, bob.nickname);
      await sendText(alice.page, 'Ciao Bob prima di Carol');
      await openChatRow(bob.page, alice.nickname);
      await expect(
        bob.page.getByText('Ciao Bob prima di Carol', { exact: true }),
      ).toBeVisible({ timeout: 15_000 });

      // Ensure Carol's match timestamp is strictly newer than Bob's message
      await alice.page.waitForTimeout(80);

      // When: Alice & Carol connect via intent exchange
      await matchContacts(alice, carol);

      // Then: Carol appears ABOVE Bob in the main conversation list (new contact lands at top!)
      await expect
        .poll(async () => readMainChatNames(alice.page), { timeout: 15_000 })
        .toEqual([carol.nickname, bob.nickname]);

      // When: Alice archives Carol
      await archiveContact(alice.page, carol.nickname, mobile);

      // Then: "Chat archiviate" row appears at top of sidebar with Carol preview; Carol disappears from main list
      const archiveRow = alice.page.locator('.archived-chats-row');
      await expect(archiveRow).toBeVisible({ timeout: 10_000 });
      await expect(archiveRow.locator('.archived-chats-title')).toHaveText(
        'Chat archiviate',
      );
      await expect(archiveRow.locator('.archived-chats-preview')).toContainText(
        carol.nickname,
      );
      await expect
        .poll(async () => readMainChatNames(alice.page))
        .toEqual([bob.nickname]);

      // When: With default checkbox ON ("Rimuovi dall'archivio all'arrivo di un messaggio"), Carol sends a message
      await openChatRow(carol.page, alice.nickname);
      await sendText(carol.page, 'Messaggio auto-unarchive 4.2');

      // Then: Carol automatically unarchives and reappears in the main list above Bob
      await expect(archiveRow).toHaveCount(0, { timeout: 15_000 });
      await expect
        .poll(async () => readMainChatNames(alice.page), { timeout: 15_000 })
        .toEqual([carol.nickname, bob.nickname]);

      // Alice reads Carol's auto-unarchived message so unread counter resets to 0, then switches away from Carol before re-archiving
      await openChatRow(alice.page, carol.nickname);
      await expect(
        alice.page.getByText('Messaggio auto-unarchive 4.2', { exact: true }),
      ).toBeVisible({ timeout: 15_000 });
      await openChatRow(alice.page, bob.nickname);
      await ensureConversationListVisible(alice.page);

      // When: Alice archives Carol again, opens "Chat archiviate", unchecks auto-unarchive, and goes back
      await archiveContact(alice.page, carol.nickname, mobile);
      await expect(archiveRow).toBeVisible({ timeout: 10_000 });
      await archiveRow.click();

      const archivePanel = alice.page.locator(
        'aside#conversation-list[aria-label="Chat archiviate"]',
      );
      await expect(archivePanel).toBeVisible();
      const autoUnarchiveCheckbox = archivePanel.getByRole('checkbox', {
        name: "Rimuovi dall'archivio all'arrivo di un messaggio",
        exact: true,
      });
      await expect(autoUnarchiveCheckbox).toBeChecked();
      await autoUnarchiveCheckbox.uncheck();
      await expect(autoUnarchiveCheckbox).not.toBeChecked();

      await archivePanel.locator('.archive-back').click();
      await expect(
        alice.page.locator(
          'aside#conversation-list[aria-label="Conversazioni"]',
        ),
      ).toBeVisible();
      await expect(archiveRow).toBeVisible();

      // When: Carol sends a message while auto-unarchive is OFF
      await sendText(carol.page, 'Messaggio che resta in archivio 4.2');

      // Then: Carol stays archived and "Chat archiviate" shows unread badge 1
      await expect(archiveRow.locator('.unread.muted')).toHaveText('1', {
        timeout: 15_000,
      });
      await expect
        .poll(async () => readMainChatNames(alice.page))
        .toEqual([bob.nickname]);

      await saveScreenshot(
        alice.page,
        `release-4.2.0-${modeSlug()}-archived-unread.png`,
      );

      // Desktop collapse / restore OR Mobile hide / touch pull-down reveal
      if (!mobile) {
        // When: Desktop right-click "Chat archiviate" -> "Riduci in alto"
        await archiveRow.click({ button: 'right' });
        const archiveMenu = alice.page.getByRole('menu', {
          name: 'Azioni per Chat archiviate',
        });
        await expect(archiveMenu).toBeVisible();
        await archiveMenu
          .getByRole('menuitem', { name: 'Riduci in alto', exact: true })
          .click();

        // Then: Compact 36px strip renders with unread badge 1
        const strip = alice.page.locator('.archived-chats-strip');
        await expect(strip).toBeVisible();
        await expect(archiveRow).toHaveCount(0);
        await expect(strip.locator('.archived-chats-strip-badge')).toHaveText(
          '1',
        );
        const stripBox = await strip.boundingBox();
        expect(stripBox).toBeTruthy();
        expect(Math.round(stripBox!.height)).toBe(36);

        // When: Right-click strip -> "Mostra nell'elenco principale"
        await strip.click({ button: 'right' });
        const restoreMenu = alice.page.getByRole('menu', {
          name: 'Azioni per Chat archiviate',
        });
        await expect(restoreMenu).toBeVisible();
        await restoreMenu
          .getByRole('menuitem', {
            name: "Mostra nell'elenco principale",
            exact: true,
          })
          .click();

        // Then: Full "Chat archiviate" row is restored
        await expect(archiveRow).toBeVisible();
        await expect(strip).toHaveCount(0);
      } else {
        // When: Mobile long-press "Chat archiviate" -> "Nascondi dall'elenco"
        const archiveMenu = alice.page.getByRole('menu', {
          name: 'Azioni per Chat archiviate',
        });
        await triggerTouchLongPress(alice.page, archiveRow, archiveMenu);
        await archiveMenu
          .getByRole('menuitem', {
            name: "Nascondi dall'elenco",
            exact: true,
          })
          .click();

        // Then: "Chat archiviate" row hides and pull slot is mounted
        await expect(archiveRow).toHaveCount(0);
        await expect(alice.page.locator('.archived-pull-slot')).toHaveCount(1);

        // When: Touch pull-down gesture on #conversation-list past threshold (scrollTop === 0, dy > 120)
        await pullDownConversationList(alice.page);

        // Then: "Chat archiviate" row reveals!
        await expect(archiveRow).toBeVisible({ timeout: 5_000 });
        await expect(archiveRow.locator('.unread.muted')).toHaveText('1');

        // Restore permanently so it stays visible across theme checks
        await triggerTouchLongPress(alice.page, archiveRow, archiveMenu);
        await archiveMenu
          .getByRole('menuitem', {
            name: "Mostra nell'elenco principale",
            exact: true,
          })
          .click();
        await expect(archiveRow).toBeVisible();
      }

      // Then: 4-theme stability (light, dark, retro, evangelion) while "Chat archiviate" is visible
      await selectTheme(alice.page, 'light');
      const lightMetrics = await assertSidebarAndArchiveGeometry(
        alice.page,
        `S1-light-${modeSlug()}`,
      );
      const trackedSelectors = Object.keys(lightMetrics);

      for (const theme of THEMES.slice(1)) {
        await selectTheme(alice.page, theme);
        const currentMetrics = await assertSidebarAndArchiveGeometry(
          alice.page,
          `S1-${theme}-${modeSlug()}`,
        );
        for (const selector of trackedSelectors) {
          expect(
            Math.abs(currentMetrics[selector].top - lightMetrics[selector].top),
            `${theme} ${selector} top shift`,
          ).toBeLessThanOrEqual(1);
          expect(
            Math.abs(
              currentMetrics[selector].height - lightMetrics[selector].height,
            ),
            `${theme} ${selector} height shift`,
          ).toBeLessThanOrEqual(1);
        }
      }

      await expectNoAlerts([alice, bob, carol], 'S1-complete');
    } finally {
      await closePersonas(alice, bob, carol);
    }
  });

  test('Scenario 2 — Group Invite Accepted During Active Call + Laptop/Desktop Webcam Preview', async ({
    browser,
  }) => {
    test.setTimeout(180_000);

    // Given: Alice & Bob are in a group, and Alice also has Carol as a contact
    const [alice, bob, carol] = await Promise.all([
      createPersona(browser, 'alice_g42'),
      createPersona(browser, 'bob_g42'),
      createPersona(browser, 'carol_g42'),
    ]);

    try {
      await matchContacts(alice, bob);
      await matchContacts(alice, carol);

      await createGroupWithMembers(alice, 'Gruppo Call 4.2', [bob]);
      await openChatRow(alice.page, 'Gruppo Call 4.2');
      await openChatRow(bob.page, 'Gruppo Call 4.2');
      await sendText(alice.page, 'Pronti per videochiamata di gruppo 4.2');
      await expect(
        bob.page.getByText('Pronti per videochiamata di gruppo 4.2', {
          exact: true,
        }),
      ).toBeVisible({ timeout: 15_000 });

      // When: Alice & Bob both join the group call with webcam ON
      const startGroupVideo = alice.page.getByRole('button', {
        name: 'Avvia videochiamata di gruppo',
        exact: true,
      });
      await expect(startGroupVideo).toBeEnabled({ timeout: 15_000 });
      await startGroupVideo.click();
      await expect(alice.page.locator('.call-stage')).toBeVisible({
        timeout: 15_000,
      });

      const bobActiveBar = bob.page.locator('.group-call-active-bar');
      await expect(bobActiveBar).toBeVisible({ timeout: 20_000 });
      await bobActiveBar
        .getByRole('button', { name: 'Con video', exact: true })
        .click();
      await expect(bob.page.locator('.call-stage')).toBeVisible({
        timeout: 20_000,
      });

      await Promise.all([
        expectConnectedAudioPeers(alice.page, 1, 'S2-alice-audio'),
        expectConnectedAudioPeers(bob.page, 1, 'S2-bob-audio'),
        expectDecodingVideoPeers(alice.page, 1, 'S2-alice-decodes-bob'),
        expectDecodingVideoPeers(bob.page, 1, 'S2-bob-decodes-alice'),
        expectLiveNonBlackVideos(alice.page, 2, 'S2-alice-2-videos'),
        expectLiveNonBlackVideos(bob.page, 2, 'S2-bob-2-videos'),
      ]);

      // When: Alice invites Carol while the group call is ALREADY active
      await alice.page
        .getByRole('button', { name: 'Impostazioni del gruppo', exact: true })
        .click();
      const groupSettingsDialog = alice.page.getByRole('dialog', {
        name: 'Impostazioni del gruppo',
      });
      await expect(groupSettingsDialog).toBeVisible();
      await groupSettingsDialog
        .getByRole('button', { name: 'Aggiungi membro', exact: true })
        .click();

      const addMembersDialog = alice.page.getByRole('dialog', {
        name: 'Aggiungi membri',
      });
      await expect(addMembersDialog).toBeVisible();
      await addMembersDialog
        .getByRole('checkbox', { name: carol.nickname, exact: true })
        .check();
      await addMembersDialog
        .getByRole('button', { name: 'Invita (1)', exact: true })
        .click();
      await expect(addMembersDialog).toHaveCount(0);
      await alice.page.keyboard.press('Escape');
      await expect(groupSettingsDialog).toHaveCount(0);

      // When: Carol accepts the group invite (NO page refresh!)
      await ensureConversationListVisible(carol.page);
      const carolInvite = carol.page.locator('.group-invite', {
        hasText: 'Gruppo Call 4.2',
      });
      await expect(carolInvite).toBeVisible({ timeout: 15_000 });
      await carolInvite
        .getByRole('button', { name: 'Accetta', exact: true })
        .click();

      // Open group chat on Carol if not already focused
      const carolTitle = carol.page.locator('.conversation-title');
      if (
        !(await carolTitle.isVisible().catch(() => false)) ||
        !(await carolTitle
          .innerText()
          .then(text => text.includes('Gruppo Call 4.2'))
          .catch(() => false))
      ) {
        await openChatRow(carol.page, 'Gruppo Call 4.2');
      }

      // Then: Carol IMMEDIATELY sees GroupCallActiveBar showing 2 participants without refreshing
      const carolActiveBar = carol.page.locator('.group-call-active-bar');
      await expect(carolActiveBar).toBeVisible({ timeout: 20_000 });
      await expect(carolActiveBar).toContainText(
        'Chiamata vocale attiva · 2 partecipanti',
      );

      // When: Carol joins the group call audio-only
      await carolActiveBar
        .getByRole('button', { name: 'Unisciti', exact: true })
        .click();
      await expect(carol.page.locator('.call-stage')).toBeVisible({
        timeout: 20_000,
      });

      // Then: Carol immediately sees BOTH Alice's and Bob's tiles and live non-black <video> (opacity: 1, videoWidth > 0)
      await expect(carol.page.locator('.call-stage .call-tile')).toHaveCount(
        3,
        { timeout: 25_000 },
      );
      await expect(carol.page.locator('.call-stage-count')).toContainText('3');
      await expect(
        carol.page.locator('.call-tile-name', { hasText: alice.nickname }),
      ).toBeVisible();
      await expect(
        carol.page.locator('.call-tile-name', { hasText: bob.nickname }),
      ).toBeVisible();

      await expectConnectedAudioPeers(carol.page, 2, 'S2-carol-2-audio');
      await expectDecodingVideoPeers(carol.page, 2, 'S2-carol-decodes-2-video');
      await expectLiveNonBlackVideos(
        carol.page,
        2,
        'S2-carol-sees-alice-and-bob-video',
      );

      // When: Carol turns webcam ON
      await carol.page
        .getByRole('button', { name: 'Attiva fotocamera', exact: true })
        .click();

      // Then: Carol's local <video> preview renders live (opacity: 1, videoWidth > 0, pixel variance > 0)
      await expectLiveNonBlackVideos(
        carol.page,
        1,
        'S2-carol-local-webcam-preview',
        'video.call-video.local-mirror',
      );
      await expectLiveNonBlackVideos(
        carol.page,
        3,
        'S2-carol-all-3-live-videos',
      );
      await Promise.all([
        expectLiveNonBlackVideos(alice.page, 3, 'S2-alice-all-3-live-videos'),
        expectLiveNonBlackVideos(bob.page, 3, 'S2-bob-all-3-live-videos'),
      ]);

      await saveScreenshot(
        carol.page,
        `release-4.2.0-${modeSlug()}-group-invite-mid-call.png`,
      );

      await expectNoAlerts([alice, bob, carol], 'S2-complete');
      await hangUpAll([alice, bob, carol]);
    } finally {
      await closePersonas(alice, bob, carol);
    }
  });

  test('Scenario 3 — Teams-Style Multi-Device Call (Companion Muted/Cam-Off, Zero Duplicate Tiles, Exclusive Camera Handoff, Transfer)', async ({
    browser,
  }) => {
    test.setTimeout(210_000);

    // Given: Alice (Device 1) & Bob are in a group, and Alice pairs Device 2 via real linked-device flow
    const alice1 = await createPersona(browser, 'alice_md42');
    const bob = await createPersona(browser, 'bob_md42');
    let alice2: Persona | undefined;

    try {
      await matchContacts(alice1, bob);
      await createGroupWithMembers(alice1, 'Gruppo MultiCall 4.2', [bob]);
      await openChatRow(alice1.page, 'Gruppo MultiCall 4.2');
      await openChatRow(bob.page, 'Gruppo MultiCall 4.2');
      await sendText(
        alice1.page,
        'Setup gruppo per chiamata multi-dispositivo',
      );
      await expect(
        bob.page.getByText('Setup gruppo per chiamata multi-dispositivo', {
          exact: true,
        }),
      ).toBeVisible({ timeout: 15_000 });

      alice2 = await pairLinkedDevice(browser, alice1, 'Dispositivo 2');

      // Wait for Device 2 to sync the group before starting the call
      await openChatRow(alice2.page, 'Gruppo MultiCall 4.2');
      await expect(
        alice2.page.getByText('Setup gruppo per chiamata multi-dispositivo', {
          exact: true,
        }),
      ).toBeVisible({ timeout: 20_000 });

      // When: Alice (Device 1) starts group video call and Bob joins audio-only
      await openChatRow(alice1.page, 'Gruppo MultiCall 4.2');
      const startGroupVideo = alice1.page.getByRole('button', {
        name: 'Avvia videochiamata di gruppo',
        exact: true,
      });
      await expect(startGroupVideo).toBeEnabled({ timeout: 15_000 });
      await startGroupVideo.click();
      await expect(alice1.page.locator('.call-stage')).toBeVisible({
        timeout: 15_000,
      });

      const bobActiveBar = bob.page.locator('.group-call-active-bar');
      await expect(bobActiveBar).toBeVisible({ timeout: 20_000 });
      await bobActiveBar
        .getByRole('button', { name: 'Unisciti', exact: true })
        .click();
      await expect(bob.page.locator('.call-stage')).toBeVisible({
        timeout: 20_000,
      });

      await Promise.all([
        expectConnectedAudioPeers(alice1.page, 1, 'S3-alice1-bob-audio'),
        expectConnectedAudioPeers(bob.page, 1, 'S3-bob-alice1-audio'),
        expectLiveNonBlackVideos(
          alice1.page,
          1,
          'S3-alice1-local-cam',
          'video.call-video.local-mirror',
        ),
        expectLiveNonBlackVideos(bob.page, 1, 'S3-bob-sees-alice1-cam'),
      ]);

      // Then: Alice (Device 2) sees SiblingCallBanner with both "Trasferisci su questo dispositivo" and "Aggiungi questo dispositivo"
      const siblingBanner = alice2.page.locator('.sibling-call-banner');
      await expect(siblingBanner).toBeVisible({ timeout: 20_000 });
      const transferBtn = siblingBanner.getByRole('button', {
        name: 'Trasferisci su questo dispositivo',
        exact: true,
      });
      const companionBtn = siblingBanner.getByRole('button', {
        name: 'Aggiungi questo dispositivo',
        exact: true,
      });
      await expect(transferBtn).toBeVisible();
      await expect(companionBtn).toBeVisible();
      await expect(companionBtn).toBeEnabled({ timeout: 15_000 });

      // When: Device 2 clicks "Aggiungi questo dispositivo" (Companion mode)
      await companionBtn.click();
      await expect(alice2.page.locator('.call-stage')).toBeVisible({
        timeout: 20_000,
      });

      // Then: Device 2 joins with mic MUTED and webcam OFF
      await expect(
        alice2.page.getByRole('button', {
          name: 'Attiva microfono',
          exact: true,
        }),
      ).toHaveAttribute('aria-pressed', 'true');
      await expect(
        alice2.page.getByRole('button', {
          name: 'Attiva fotocamera',
          exact: true,
        }),
      ).toHaveAttribute('aria-pressed', 'false');
      await expect(
        alice2.page.locator('video.call-video.local-mirror'),
      ).toHaveCount(0);

      // And: ZERO duplicate Alice tiles on Device 1, Device 2, or Bob (participant count stays 2!)
      for (const participant of [alice1, alice2, bob]) {
        await expect(
          participant.page.locator('.call-stage .call-tile'),
          `Tile count on ${participant.nickname}`,
        ).toHaveCount(2, { timeout: 20_000 });
        await expect(
          participant.page.locator('.call-stage-count'),
        ).toContainText('2');
      }

      // And: Device 2 sees Device 1's live video on Alice's tile (not local mirror)
      await expectDecodingVideoPeers(
        alice2.page,
        1,
        'S3-alice2-decodes-alice1',
      );
      await expectLiveNonBlackVideos(
        alice2.page,
        1,
        'S3-alice2-sees-alice1-video-on-alice-tile',
      );
      await expect(
        alice2.page
          .locator('.call-tile', { hasText: `${alice1.nickname} (Tu)` })
          .locator('video.call-video'),
      ).toHaveCount(1);

      await saveScreenshot(
        alice2.page,
        `release-4.2.0-${modeSlug()}-companion-joined.png`,
      );

      // When: Device 2 clicks camera ON -> Exclusive Camera Handoff!
      await alice2.page
        .getByRole('button', { name: 'Attiva fotocamera', exact: true })
        .click();

      // Then: Device 2's local camera renders live, and Device 1's local camera automatically stops (videoLocale = false)
      await expect(
        alice2.page.getByRole('button', {
          name: 'Disattiva fotocamera',
          exact: true,
        }),
      ).toHaveAttribute('aria-pressed', 'true', { timeout: 15_000 });
      await expectLiveNonBlackVideos(
        alice2.page,
        1,
        'S3-alice2-local-cam-takeover',
        'video.call-video.local-mirror',
      );

      await expect(
        alice1.page.getByRole('button', {
          name: 'Attiva fotocamera',
          exact: true,
        }),
      ).toHaveAttribute('aria-pressed', 'false', { timeout: 20_000 });
      await expect(
        alice1.page.locator('video.call-video.local-mirror'),
      ).toHaveCount(0, { timeout: 15_000 });

      // And: Bob STILL sees Alice's live video with zero duplicate tiles
      await expect(bob.page.locator('.call-stage .call-tile')).toHaveCount(2);
      await expectLiveNonBlackVideos(bob.page, 1, 'S3-bob-sees-alice2-cam');

      // When: Device 2 hangs up
      await alice2.page
        .getByRole('button', { name: 'Termina chiamata', exact: true })
        .click();
      await expect(alice2.page.locator('.call-stage')).toHaveCount(0, {
        timeout: 15_000,
      });

      // Then: Alice (Device 1) and Bob stay connected cleanly
      await expect(alice1.page.locator('.call-stage')).toBeVisible();
      await expect(bob.page.locator('.call-stage')).toBeVisible();
      await expect(alice1.page.locator('.call-stage .call-tile')).toHaveCount(
        2,
      );
      await expect(bob.page.locator('.call-stage .call-tile')).toHaveCount(2);
      await expectConnectedAudioPeers(alice1.page, 1, 'S3-after-companion-a1');
      await expectConnectedAudioPeers(bob.page, 1, 'S3-after-companion-bob');

      // When: Device 2 sees SiblingCallBanner again and clicks "Trasferisci su questo dispositivo"
      await expect(siblingBanner).toBeVisible({ timeout: 15_000 });
      await expect(transferBtn).toBeEnabled({ timeout: 15_000 });
      await transferBtn.click();

      // Then: Call transfers cleanly to Device 2 and Device 1 leaves the call!
      await expect(alice2.page.locator('.call-stage')).toBeVisible({
        timeout: 20_000,
      });
      await expect(alice1.page.locator('.call-stage')).toHaveCount(0, {
        timeout: 20_000,
      });
      await expect(alice2.page.locator('.call-stage .call-tile')).toHaveCount(
        2,
        { timeout: 20_000 },
      );
      await expect(bob.page.locator('.call-stage .call-tile')).toHaveCount(2, {
        timeout: 20_000,
      });
      await expectConnectedAudioPeers(alice2.page, 1, 'S3-transfer-alice2-bob');
      await expectConnectedAudioPeers(bob.page, 1, 'S3-transfer-bob-alice2');

      await expectNoAlerts([alice1, alice2, bob], 'S3-complete');
      await hangUpAll([alice1, alice2, bob]);
    } finally {
      if (alice2) {
        await closePersonas(alice1, alice2, bob);
      } else {
        await closePersonas(alice1, bob);
      }
    }
  });

  test('Scenario 4 — Full Multi-Device Sync (EXIF-Stripped Photo & File, Voice Message, Local Nickname & Archived Chats)', async ({
    browser,
  }) => {
    test.setTimeout(180_000);
    const mobile = isMobileProject();

    // Given: Alice (Device 1) has contacts Bob & Carol, and Alice (Device 2) is paired and online
    const alice1 = await createPersona(browser, 'alice_s42');
    const bob = await createPersona(browser, 'bob_s42');
    const carol = await createPersona(browser, 'carol_s42');
    let alice2: Persona | undefined;

    try {
      await matchContacts(alice1, bob);
      await matchContacts(alice1, carol);
      alice2 = await pairLinkedDevice(browser, alice1, 'Device Sync 4.2');

      // Wait for Device 2 to have both contacts synced before mutating state on Device 1
      await expect
        .poll(async () => readMainChatNames(alice2!.page), { timeout: 20_000 })
        .toEqual(expect.arrayContaining([bob.nickname, carol.nickname]));

      // Build a real JPEG file containing embedded EXIF/GPS sentinel bytes
      const exifJpeg = await createJpegWithExifSentinel(
        alice1.page,
        '#2563eb',
        320,
        240,
      );

      // When: On Device 1, open 1:1 chat with Bob and send the EXIF JPEG as a PHOTO album
      await openChatRow(alice1.page, bob.nickname);
      await openChatRow(bob.page, alice1.nickname);

      await alice1.page.getByLabel('Scegli foto').setInputFiles([
        {
          name: 'vacanza-exif.jpg',
          mimeType: 'image/jpeg',
          buffer: exifJpeg,
        },
      ]);
      await alice1.page.getByRole('button', { name: 'Invia album' }).click();

      await bob.page
        .getByRole('button', { name: 'Accetta foto' })
        .click({ timeout: 15_000 });
      await expect(bob.page.locator('.album-gallery img')).toHaveCount(1, {
        timeout: 20_000,
      });
      await expect(alice1.page.locator('.album-gallery img')).toHaveCount(1, {
        timeout: 20_000,
      });

      // Then: Photo received by Bob contains ZERO TACITUS_SECRET_GPS bytes
      const bobPhotoSrc = await bob.page
        .locator('.album-gallery img')
        .first()
        .getAttribute('src');
      expect(bobPhotoSrc).toMatch(/^data:image\/webp;base64,/);
      const bobPhotoBytes = Buffer.from(
        bobPhotoSrc!.slice('data:image/webp;base64,'.length),
        'base64',
      );
      expect(
        bobPhotoBytes.includes(Buffer.from(EXIF_SENTINEL_PREFIX, 'latin1')),
      ).toBe(false);

      // When: On Device 1, send the SAME EXIF JPEG as a FILE attachment to Bob
      await alice1.page.getByLabel('Scegli file').setInputFiles([
        {
          name: 'allegato-exif.jpg',
          mimeType: 'image/jpeg',
          buffer: exifJpeg,
        },
      ]);

      const acceptFileBtn = bob.page.getByRole('button', {
        name: 'Accetta file',
      });
      if (
        await acceptFileBtn.isVisible({ timeout: 3_000 }).catch(() => false)
      ) {
        await acceptFileBtn.click();
      }
      const bobFileCard = bob.page.locator('.file-attachment', {
        hasText: 'allegato-exif.jpg',
      });
      await expect(bobFileCard).toBeVisible({ timeout: 20_000 });

      // Then: Downloaded file on Bob is a valid JPEG containing ZERO TACITUS_SECRET_GPS bytes
      const bobDownloadPromise = bob.page.waitForEvent('download');
      await bobFileCard
        .getByRole('button', { name: 'Scarica allegato-exif.jpg', exact: true })
        .click();
      const bobDownload = await bobDownloadPromise;
      const bobDownloadPath = await bobDownload.path();
      expect(bobDownloadPath).toBeTruthy();
      const bobFileBytes = readFileSync(bobDownloadPath!);
      expect(bobFileBytes[0]).toBe(0xff);
      expect(bobFileBytes[1]).toBe(0xd8);
      expect(bobFileBytes[bobFileBytes.length - 2]).toBe(0xff);
      expect(bobFileBytes[bobFileBytes.length - 1]).toBe(0xd9);
      expect(
        bobFileBytes.includes(Buffer.from(EXIF_SENTINEL_PREFIX, 'latin1')),
      ).toBe(false);

      // When: On Device 1, record and send a real voice message to Bob
      const micButton = alice1.page.getByRole('button', {
        name: 'Registra messaggio vocale',
        exact: true,
      });
      await expect(micButton).toBeVisible({ timeout: 10_000 });
      if (!mobile) {
        const box = await micButton.boundingBox();
        expect(box).toBeTruthy();
        const cx = box!.x + box!.width / 2;
        const cy = box!.y + box!.height / 2;
        await alice1.page.mouse.move(cx, cy);
        await alice1.page.mouse.down();
        await expect(alice1.page.locator('.voice-recorder-bar')).toBeVisible({
          timeout: 10_000,
        });
        await alice1.page.mouse.move(cx, cy - 80, { steps: 6 });
        await alice1.page.mouse.up();
      } else {
        await micButton.focus();
        await alice1.page.keyboard.press('Enter');
      }

      const recorderBar = alice1.page.locator(
        '.voice-recorder-bar[data-locked="true"]',
      );
      await expect(recorderBar).toBeVisible({ timeout: 10_000 });
      await expect(recorderBar.locator('.voice-recorder-timer')).not.toHaveText(
        '0:00',
        { timeout: 5_000 },
      );

      const voiceUploadPromise = alice1.page.waitForResponse(
        response =>
          response.url().includes('/ws/media/voice') &&
          response.request().method() === 'POST',
        { timeout: 20_000 },
      );
      await recorderBar
        .getByRole('button', { name: 'Invia messaggio vocale', exact: true })
        .click();
      const voiceUploadResp = await voiceUploadPromise;
      expect(voiceUploadResp.status()).toBe(201);
      await expect(alice1.page.locator('.voice-player.outgoing')).toBeVisible({
        timeout: 15_000,
      });

      // When: On Device 1, set a local nickname for Bob and archive Carol
      const localBobName = 'Roberto VIP';
      await setLocalNickname(alice1.page, bob.nickname, localBobName);
      await archiveContact(alice1.page, carol.nickname, mobile);

      // Then: On Device 2, local nickname for Bob AND archived state for Carol sync!
      await ensureConversationListVisible(alice2.page);
      await expect
        .poll(async () => readMainChatNames(alice2!.page), { timeout: 25_000 })
        .toEqual([localBobName]);

      const device2ArchiveRow = alice2.page.locator('.archived-chats-row');
      await expect(device2ArchiveRow).toBeVisible({ timeout: 25_000 });
      await expect(
        device2ArchiveRow.locator('.archived-chats-preview'),
      ).toContainText(carol.nickname);

      // When: Device 2 opens the chat with Bob ("Roberto VIP")
      await openChatRow(alice2.page, localBobName);

      // Then: Synced photo renders an actual <img> (NOT "Foto non disponibili.") with zero EXIF sentinel
      const device2PhotoImg = alice2.page.locator('.album-gallery img').first();
      await expect(device2PhotoImg).toBeVisible({ timeout: 25_000 });
      await expect(
        alice2.page.getByText('Foto non disponibili.', { exact: true }),
      ).toHaveCount(0);
      await expect
        .poll(
          () =>
            device2PhotoImg.evaluate(
              (img: HTMLImageElement) => img.complete && img.naturalWidth > 0,
            ),
          { timeout: 15_000 },
        )
        .toBe(true);
      const device2PhotoSrc = await device2PhotoImg.getAttribute('src');
      expect(device2PhotoSrc).toMatch(/^data:image\/webp;base64,/);
      const device2PhotoBytes = Buffer.from(
        device2PhotoSrc!.slice('data:image/webp;base64,'.length),
        'base64',
      );
      expect(
        device2PhotoBytes.includes(Buffer.from(EXIF_SENTINEL_PREFIX, 'latin1')),
      ).toBe(false);

      // And: Synced file attachment downloads cleanly on Device 2 with zero EXIF sentinel
      const device2FileCard = alice2.page.locator('.file-attachment', {
        hasText: 'allegato-exif.jpg',
      });
      await expect(device2FileCard).toBeVisible({ timeout: 25_000 });
      const device2DownloadPromise = alice2.page.waitForEvent('download');
      await device2FileCard
        .getByRole('button', { name: 'Scarica allegato-exif.jpg', exact: true })
        .click();
      const device2Download = await device2DownloadPromise;
      const device2DownloadPath = await device2Download.path();
      expect(device2DownloadPath).toBeTruthy();
      const device2FileBytes = readFileSync(device2DownloadPath!);
      expect(device2FileBytes[0]).toBe(0xff);
      expect(device2FileBytes[1]).toBe(0xd8);
      expect(
        device2FileBytes.includes(Buffer.from(EXIF_SENTINEL_PREFIX, 'latin1')),
      ).toBe(false);

      // And: Synced voice message player renders & is playable on Device 2!
      const device2Audio = alice2.page.locator('audio[data-voice-playback]');
      const device2VoicePlayer = alice2.page.locator('.voice-player').first();
      await expect(device2VoicePlayer).toBeVisible({ timeout: 25_000 });
      await device2VoicePlayer
        .getByRole('button', {
          name: 'Riproduci messaggio vocale',
          exact: true,
        })
        .click();

      await expect
        .poll(
          () =>
            device2Audio.evaluate((audio: HTMLAudioElement) => ({
              src: audio.getAttribute('src') ?? '',
              error: audio.error?.code ?? null,
            })),
          { timeout: 15_000 },
        )
        .toMatchObject({
          src: expect.stringMatching(/^blob:/),
          error: null,
        });
      await expect(device2VoicePlayer).not.toHaveAttribute(
        'data-state',
        'error',
      );
      await expect(
        device2VoicePlayer.locator('.voice-player-error'),
      ).toHaveCount(0);

      await saveScreenshot(
        alice2.page,
        `release-4.2.0-${modeSlug()}-multidevice-full-sync.png`,
      );

      await expectNoAlerts([alice1, alice2, bob, carol], 'S4-complete');
    } finally {
      if (alice2) {
        await closePersonas(alice1, alice2, bob, carol);
      } else {
        await closePersonas(alice1, bob, carol);
      }
    }
  });
});
