import { readTacitusId } from './settingsNavigation.js';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  expect,
  test,
  type Browser,
  type BrowserContext,
  type Page,
} from '@playwright/test';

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
  audioBytesSent: number;
  videoBytesSent: number;
};

type VideoFrameSample = {
  className: string;
  videoWidth: number;
  videoHeight: number;
  readyState: number;
  paused: boolean;
  isLoading: boolean;
  maxChannel: number;
};

const DESKTOP_VIEWPORT = { width: 1280, height: 800 } as const;
const MOBILE_VIEWPORT = { width: 390, height: 844 } as const;
const SCRATCH_DIR = process.env.TACITUS_E2E_SCREENSHOT_DIR;

const saveScreenshot = async (page: Page, filename: string): Promise<void> => {
  if (!SCRATCH_DIR) return;
  mkdirSync(SCRATCH_DIR, { recursive: true });
  await page.evaluate(async () => {
    const videos = Array.from(
      document.querySelectorAll<HTMLVideoElement>('video.call-video'),
    );
    await Promise.race([
      Promise.all(
        videos.map(
          video =>
            new Promise<void>(resolve => {
              const v = video as HTMLVideoElement & {
                requestVideoFrameCallback?: (cb: () => void) => number;
              };
              if (typeof v.requestVideoFrameCallback === 'function') {
                v.requestVideoFrameCallback(() => resolve());
              } else {
                resolve();
              }
            }),
        ),
      ),
      new Promise<void>(resolve => setTimeout(resolve, 400)),
    ]);
    await new Promise<void>(resolve =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );
  });
  await page.screenshot({ path: join(SCRATCH_DIR, filename) });
};

const isMobileProject = (): boolean =>
  test.info().project.name === 'chromium-mobile';

const modeSlug = (): 'mobile' | 'desktop' =>
  isMobileProject() ? 'mobile' : 'desktop';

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
      __e2eWebSockets?: WebSocket[];
      __e2eWsLog?: Array<{
        t: number;
        dir: 'tx' | 'rx' | 'close' | 'open';
        type?: string;
        signalKind?: string;
        from?: string;
        to?: string;
        participants?: number;
        code?: number;
      }>;
      __e2eDropWebSockets?: () => number;
      __e2eGetCallStats?: () => Promise<PeerConnectionStatsSnapshot[]>;
      RTCPeerConnection: typeof RTCPeerConnection;
      WebSocket: typeof WebSocket;
    };

    const trackedPcs: RTCPeerConnection[] = [];
    win.__e2ePeerConnections = trackedPcs;

    const trackedSockets: WebSocket[] = [];
    win.__e2eWebSockets = trackedSockets;

    const wsLog: NonNullable<typeof win.__e2eWsLog> = [];
    win.__e2eWsLog = wsLog;

    const logWsFrame = (dir: 'tx' | 'rx', raw: unknown) => {
      if (typeof raw !== 'string') return;
      try {
        const parsed = JSON.parse(raw) as Record<string, unknown>;
        const type = typeof parsed.type === 'string' ? parsed.type : '';
        if (
          type.startsWith('group.call') ||
          type === 'group.state' ||
          type === 'group.pairwise.receive' ||
          type === 'group.pairwise.send' ||
          type === 'error'
        ) {
          wsLog.push({
            t: Math.round(performance.now()),
            dir,
            type,
            signalKind:
              typeof parsed.signal_kind === 'string'
                ? parsed.signal_kind
                : undefined,
            from:
              typeof parsed.from_id === 'string'
                ? parsed.from_id.slice(0, 8)
                : typeof parsed.tacitus_id === 'string'
                  ? parsed.tacitus_id.slice(0, 8)
                  : undefined,
            to:
              typeof parsed.to_id === 'string'
                ? parsed.to_id.slice(0, 8)
                : undefined,
            participants: Array.isArray(parsed.participants)
              ? parsed.participants.length
              : undefined,
          });
          if (wsLog.length > 200) wsLog.shift();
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
          trackedSockets.push(ws);
          let isRelaySocket = false;
          try {
            isRelaySocket = new URL(ws.url).pathname === '/ws';
          } catch {
            isRelaySocket = ws.url.endsWith('/ws');
          }
          if (isRelaySocket) {
            const origSend = ws.send.bind(ws);
            ws.send = (data: Parameters<WebSocket['send']>[0]) => {
              logWsFrame('tx', data);
              return origSend(data);
            };
            ws.addEventListener('open', () => {
              wsLog.push({ t: Math.round(performance.now()), dir: 'open' });
            });
            ws.addEventListener('close', ev => {
              wsLog.push({
                t: Math.round(performance.now()),
                dir: 'close',
                code: ev.code,
              });
            });
            ws.addEventListener('message', ev => {
              logWsFrame('rx', ev.data);
            });
          }
          return ws;
        },
      });
    }

    win.__e2eDropWebSockets = () => {
      let dropped = 0;
      for (const ws of trackedSockets) {
        let isRelaySocket = false;
        try {
          isRelaySocket = new URL(ws.url).pathname === '/ws';
        } catch {
          isRelaySocket = ws.url.endsWith('/ws');
        }
        if (
          isRelaySocket &&
          (ws.readyState === WebSocket.OPEN ||
            ws.readyState === WebSocket.CONNECTING)
        ) {
          ws.close(3000, 'e2e network drop');
          dropped += 1;
        }
      }
      return dropped;
    };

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
          audioBytesSent: 0,
          videoBytesSent: 0,
        };
        if (!snapshot.closed) {
          try {
            const report = await pc.getStats();
            report.forEach((rawStat: Record<string, unknown>) => {
              const type = rawStat.type;
              const kind =
                typeof rawStat.kind === 'string'
                  ? rawStat.kind
                  : typeof rawStat.mediaType === 'string'
                    ? rawStat.mediaType
                    : '';
              if (type === 'inbound-rtp') {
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
              } else if (type === 'outbound-rtp') {
                if (kind === 'audio') {
                  if (typeof rawStat.bytesSent === 'number') {
                    snapshot.audioBytesSent += rawStat.bytesSent;
                  }
                } else if (kind === 'video') {
                  if (typeof rawStat.bytesSent === 'number') {
                    snapshot.videoBytesSent += rawStat.bytesSent;
                  }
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

    const createSyntheticDisplayStream = (): MediaStream => {
      const canvas = document.createElement('canvas');
      canvas.width = 640;
      canvas.height = 360;
      const ctx = canvas.getContext('2d');
      let frameTick = 0;

      const drawFrame = () => {
        if (!ctx) return;
        frameTick += 1;
        ctx.fillStyle = '#ff6b00';
        ctx.fillRect(0, 0, canvas.width, canvas.height);

        ctx.fillStyle = '#00e5ff';
        const stripeWidth = 80;
        const offset = (frameTick * 6) % (stripeWidth * 2);
        for (
          let x = -stripeWidth * 2;
          x < canvas.width + stripeWidth * 2;
          x += stripeWidth * 2
        ) {
          ctx.fillRect(x + offset, 0, stripeWidth, canvas.height);
        }

        ctx.fillStyle = '#111827';
        ctx.fillRect(150, 120, 340, 120);
        ctx.fillStyle = '#ffffff';
        ctx.font = 'bold 42px monospace';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(`SCREEN #${frameTick}`, canvas.width / 2, 180);
      };

      drawFrame();
      const stream = canvas.captureStream(15);
      const timer = window.setInterval(drawFrame, 66);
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

const readRecordedAlerts = async (page: Page): Promise<string[]> =>
  page.evaluate(() => {
    const win = window as unknown as { __tacitusAlerts?: string[] };
    return [...(win.__tacitusAlerts ?? [])];
  });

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
): Promise<PeerConnectionStatsSnapshot[]> => {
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
      `${label}: expected at least ${minPeers} connected audio peers with audioBytesReceived>0 & audioPacketsReceived>0, got stats=${JSON.stringify(lastStats)}`,
      { cause: error },
    );
  }
  return lastStats.filter(
    pc =>
      !pc.closed &&
      isConnectedIceState(pc.iceConnectionState) &&
      pc.audioBytesReceived > 0 &&
      pc.audioPacketsReceived > 0,
  );
};

const expectDecodingVideoPeers = async (
  page: Page,
  minVideoPeers: number,
  label: string,
  timeout = 30_000,
): Promise<PeerConnectionStatsSnapshot[]> => {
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
      `${label}: expected at least ${minVideoPeers} connected peers decoding video (videoFramesDecoded>0, width>0, height>0), got stats=${JSON.stringify(lastStats)}`,
      { cause: error },
    );
  }
  return lastStats.filter(
    pc =>
      !pc.closed &&
      isConnectedIceState(pc.iceConnectionState) &&
      pc.videoFramesDecoded > 0 &&
      pc.videoFrameWidth > 0 &&
      pc.videoFrameHeight > 0,
  );
};

const expectNonBlackVideos = async (
  page: Page,
  expectedCount: number,
  label: string,
  timeout = 25_000,
): Promise<VideoFrameSample[]> => {
  let lastSamples: VideoFrameSample[] = [];
  try {
    await expect
      .poll(
        async () => {
          lastSamples = await page.evaluate(() => {
            const videos = Array.from(
              document.querySelectorAll<HTMLVideoElement>('video.call-video'),
            );
            const canvas = document.createElement('canvas');
            canvas.width = 64;
            canvas.height = 64;
            const ctx = canvas.getContext('2d', { willReadFrequently: true });
            return videos.map(video => {
              let maxChannel = 0;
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
                  for (let i = 0; i < data.length; i += 4) {
                    const brightest = Math.max(
                      data[i],
                      data[i + 1],
                      data[i + 2],
                    );
                    if (brightest > maxChannel) {
                      maxChannel = brightest;
                    }
                  }
                } catch {
                  maxChannel = 0;
                }
              }
              return {
                className: video.className,
                videoWidth: video.videoWidth,
                videoHeight: video.videoHeight,
                readyState: video.readyState,
                paused: video.paused,
                isLoading: video.classList.contains('is-loading'),
                maxChannel,
              };
            });
          });

          return (
            lastSamples.length === expectedCount &&
            lastSamples.every(
              sample =>
                sample.videoWidth > 0 &&
                sample.videoHeight > 0 &&
                sample.readyState >= 2 &&
                !sample.isLoading &&
                sample.maxChannel > 25,
            )
          );
        },
        {
          timeout,
          message: `${label}: expected ${expectedCount} non-black live videos`,
        },
      )
      .toBe(true);
  } catch (error) {
    throw new Error(
      `${label}: expected ${expectedCount} non-black live video.call-video elements (maxChannel>25, readyState>=2, !is-loading), got=${JSON.stringify(lastSamples)}`,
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
    permissions: ['microphone', 'camera', 'clipboard-read', 'clipboard-write'],
  });
  await installAlertRecorder(context);
  await installWebRtcAndDisplayMediaHarness(context);
  return context;
};

const createProjectContext = async (
  browser: Browser,
): Promise<BrowserContext> => createViewportContext(browser, modeSlug());

const settleLayout = async (page: Page): Promise<void> => {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise<void>(resolve =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );
  });
};

const ensureConversationListVisible = async (page: Page): Promise<void> => {
  const backButton = page.getByRole('button', {
    name: 'Torna alle conversazioni',
  });
  if (await backButton.isVisible()) {
    await backButton.click();
    await settleLayout(page);
  }
};

const readIdFromList = async (page: Page): Promise<string> => {
  await ensureConversationListVisible(page);
  return readTacitusId(page);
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
  const consoleErrors: string[] = [];
  page.on('console', msg => {
    if (msg.type() === 'error') {
      consoleErrors.push(msg.text());
    }
  });
  page.on('pageerror', error => {
    consoleErrors.push(`pageerror: ${error.message}`);
  });
  await page.goto('/');
  await page.getByLabel('Nickname', { exact: true }).fill(nickname);
  await page.getByRole('button', { name: 'Crea identità' }).click();
  await expect(page.locator('footer.local-identity')).toHaveAttribute(
    'data-connection',
    'online',
    { timeout: 15_000 },
  );
  const tacitusId = await readIdFromList(page);
  return { context, page, tacitusId, nickname, consoleErrors };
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

const assertZeroHorizontalOverflow = async (
  page: Page,
  label: string,
): Promise<void> => {
  await settleLayout(page);
  const overflow = await page.evaluate(() => {
    const doc = document.documentElement;
    const issues: string[] = [];
    if (doc.scrollWidth > doc.clientWidth + 1) {
      issues.push(
        `document scrollWidth=${doc.scrollWidth} > clientWidth=${doc.clientWidth}`,
      );
    }
    const selectors = [
      '.conversation-title',
      '.group-call-active-bar',
      '.composer',
      '.call-stage',
      '.call-controls',
    ];
    const vw = window.innerWidth;
    for (const selector of selectors) {
      const elements = Array.from(
        document.querySelectorAll<HTMLElement>(selector),
      );
      for (const el of elements) {
        const style = getComputedStyle(el);
        if (style.display === 'none' || style.visibility === 'hidden') continue;
        const rect = el.getBoundingClientRect();
        if (rect.width === 0 || rect.height === 0) continue;
        if (rect.right > vw + 1) {
          issues.push(
            `${selector} right=${rect.right.toFixed(1)} > viewport=${vw}`,
          );
        }
        if (rect.left < -1) {
          issues.push(`${selector} left=${rect.left.toFixed(1)} < 0`);
        }
        if (
          style.overflowX !== 'auto' &&
          style.overflowX !== 'scroll' &&
          el.scrollWidth > el.clientWidth + 2
        ) {
          issues.push(
            `${selector} internal overflow scrollWidth=${el.scrollWidth} > clientWidth=${el.clientWidth}`,
          );
        }
      }
    }
    return issues;
  });

  expect(overflow, `Layout overflow/clipping check (${label})`).toEqual([]);
};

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

test.describe('Tacitus 4.1.0 — Distributed Multi-Peer WebRTC & Media-Frame Verification', () => {
  test('Distributed Scenario 1 — 1:1 Audio -> Mid-Call Bidirectional Webcam ON/OFF/ON (recvonly Fix)', async ({
    browser,
  }) => {
    test.setTimeout(150_000);

    // Given: Alice and Bob have an active 1:1 E2EE conversation
    const alice = await createPersona(browser, 'alice_d1');
    const bob = await createPersona(browser, 'bob_d1');
    try {
      await matchContacts(alice, bob);
      await openChatRow(alice.page, bob.nickname);
      await openChatRow(bob.page, alice.nickname);
      await sendText(alice.page, 'Pronto per test video bidirezionale 4.1');
      await expect(
        bob.page.getByText('Pronto per test video bidirezionale 4.1', {
          exact: true,
        }),
      ).toBeVisible({ timeout: 15_000 });

      // When: Alice starts a 1:1 audio-only call and Bob accepts audio-only
      const startAudioBtn = alice.page.getByRole('button', {
        name: 'Avvia chiamata vocale',
        exact: true,
      });
      await expect(startAudioBtn).toBeEnabled({ timeout: 15_000 });
      await startAudioBtn.click();

      const incomingBanner = bob.page.locator('.incoming-call-banner');
      await expect(incomingBanner).toBeVisible({ timeout: 15_000 });
      await incomingBanner
        .getByRole('button', { name: 'Accetta', exact: true })
        .click();

      // Then: Both are connected with real RTP audio flowing and zero E2EE badge
      for (const peer of [alice, bob]) {
        const stage = peer.page.locator('.call-stage');
        await expect(stage).toBeVisible({ timeout: 20_000 });
        await expect(stage.locator('.call-e2ee-badge')).toHaveCount(0);
        await expect(stage.locator('.call-tile')).toHaveCount(2, {
          timeout: 15_000,
        });
      }
      await expectConnectedAudioPeers(alice.page, 1, 'S1-alice-audio');
      await expectConnectedAudioPeers(bob.page, 1, 'S1-bob-audio');
      await expect(alice.page.locator('video.call-video')).toHaveCount(0);
      await expect(bob.page.locator('video.call-video')).toHaveCount(0);

      // When: Alice enables webcam mid-call
      await alice.page
        .getByRole('button', { name: 'Attiva fotocamera', exact: true })
        .click();

      // Then: Alice renders local non-black video and Bob decodes & renders Alice's non-black video
      await expectNonBlackVideos(alice.page, 1, 'S1-alice-local-on');
      await expectDecodingVideoPeers(bob.page, 1, 'S1-bob-decodes-alice');
      await expectNonBlackVideos(bob.page, 1, 'S1-bob-sees-alice');

      // When: Bob ALSO enables webcam mid-call (exact recvonly bug fix)
      await bob.page
        .getByRole('button', { name: 'Attiva fotocamera', exact: true })
        .click();

      // Then: Both Alice and Bob decode remote video and render 2 non-black videos (local + remote)
      await expectDecodingVideoPeers(alice.page, 1, 'S1-alice-decodes-bob');
      await expectNonBlackVideos(alice.page, 2, 'S1-alice-2-videos');
      await expectDecodingVideoPeers(bob.page, 1, 'S1-bob-decodes-alice-still');
      await expectNonBlackVideos(bob.page, 2, 'S1-bob-2-videos');

      // When: Both toggle webcam OFF then back ON
      await alice.page
        .getByRole('button', { name: 'Disattiva fotocamera', exact: true })
        .click();
      await bob.page
        .getByRole('button', { name: 'Disattiva fotocamera', exact: true })
        .click();
      await expect(alice.page.locator('video.call-video')).toHaveCount(0, {
        timeout: 15_000,
      });
      await expect(bob.page.locator('video.call-video')).toHaveCount(0, {
        timeout: 15_000,
      });

      await alice.page
        .getByRole('button', { name: 'Attiva fotocamera', exact: true })
        .click();
      await bob.page
        .getByRole('button', { name: 'Attiva fotocamera', exact: true })
        .click();

      // Then: Both again decode & render 2 non-black videos with zero alerts
      await expectDecodingVideoPeers(alice.page, 1, 'S1-alice-re-on');
      await expectDecodingVideoPeers(bob.page, 1, 'S1-bob-re-on');
      await expectNonBlackVideos(alice.page, 2, 'S1-alice-re-on-2-videos');
      await expectNonBlackVideos(bob.page, 2, 'S1-bob-re-on-2-videos');
      await expectNoAlerts([alice, bob], 'S1-complete');

      await hangUpAll([alice, bob]);
    } finally {
      await closePersonas(alice, bob);
    }
  });

  test('Distributed Scenario 2 — 1:1 Audio Call Accepted With Video + Simultaneous Glare Recovery', async ({
    browser,
  }) => {
    test.setTimeout(150_000);

    // Given: Alice and Bob have an active 1:1 chat
    const alice = await createPersona(browser, 'alice_d2');
    const bob = await createPersona(browser, 'bob_d2');
    try {
      await matchContacts(alice, bob);
      await openChatRow(alice.page, bob.nickname);
      await openChatRow(bob.page, alice.nickname);
      await sendText(alice.page, 'Pronto per test glare e accept-with-video');
      await expect(
        bob.page.getByText('Pronto per test glare e accept-with-video', {
          exact: true,
        }),
      ).toBeVisible({ timeout: 15_000 });

      // --- Part A: Audio call accepted with Video ---
      const startAudioBtn = alice.page.getByRole('button', {
        name: 'Avvia chiamata vocale',
        exact: true,
      });
      await expect(startAudioBtn).toBeEnabled({ timeout: 15_000 });
      await startAudioBtn.click();

      const incomingBanner = bob.page.locator('.incoming-call-banner');
      await expect(incomingBanner).toBeVisible({ timeout: 15_000 });
      await incomingBanner
        .getByRole('button', { name: 'Video', exact: true })
        .click();

      await expectConnectedAudioPeers(alice.page, 1, 'S2A-alice-audio');
      await expectConnectedAudioPeers(bob.page, 1, 'S2A-bob-audio');
      await expectDecodingVideoPeers(alice.page, 1, 'S2A-alice-decodes-bob');
      await expectNonBlackVideos(alice.page, 1, 'S2A-alice-sees-bob');
      await expectNonBlackVideos(bob.page, 1, 'S2A-bob-local-video');

      // Hang up Part A cleanly
      await hangUpAll([alice, bob]);
      await expectNoAlerts([alice, bob], 'S2A-complete');

      // --- Part B: Simultaneous Glare Recovery ---
      await expect(startAudioBtn).toBeEnabled({ timeout: 15_000 });
      await startAudioBtn.click();

      await expect(incomingBanner).toBeVisible({ timeout: 15_000 });
      await incomingBanner
        .getByRole('button', { name: 'Accetta', exact: true })
        .click();

      await expectConnectedAudioPeers(alice.page, 1, 'S2B-alice-audio');
      await expectConnectedAudioPeers(bob.page, 1, 'S2B-bob-audio');

      // When: Both click "Attiva fotocamera" simultaneously to induce SDP offer glare
      const aliceCamBtn = alice.page.getByRole('button', {
        name: 'Attiva fotocamera',
        exact: true,
      });
      const bobCamBtn = bob.page.getByRole('button', {
        name: 'Attiva fotocamera',
        exact: true,
      });
      await Promise.all([aliceCamBtn.click(), bobCamBtn.click()]);

      // Then: Glare resolves cleanly and both decode non-black video from each other
      await expectDecodingVideoPeers(alice.page, 1, 'S2B-glare-alice-decodes');
      await expectDecodingVideoPeers(bob.page, 1, 'S2B-glare-bob-decodes');
      await expectNonBlackVideos(alice.page, 2, 'S2B-glare-alice-2-videos');
      await expectNonBlackVideos(bob.page, 2, 'S2B-glare-bob-2-videos');
      await expectNoAlerts([alice, bob], 'S2B-glare-complete');

      await hangUpAll([alice, bob]);
    } finally {
      await closePersonas(alice, bob);
    }
  });

  test('Distributed Scenario 3 — 4-Person Group Call Full-Mesh (12 Audio Edges) + Video + Spotlight + Volume 0-200% + Resize + Fullscreen Escape', async ({
    browser,
  }) => {
    test.setTimeout(210_000);
    const mobile = isMobileProject();

    // Given: 4 personas (Alice, Bob, Carol, Dave) in a shared group
    const alice = await createPersona(browser, 'alice_m4');
    const bob = await createPersona(browser, 'bob_m4');
    const carol = await createPersona(browser, 'carol_m4');
    const dave = await createPersona(browser, 'dave_m4');
    const allPeers = [alice, bob, carol, dave] as const;

    try {
      await matchContacts(alice, bob);
      await matchContacts(alice, carol);
      await matchContacts(alice, dave);

      await createGroupWithMembers(alice, 'Mesh 4.1', [bob, carol, dave]);
      await openChatRow(alice.page, 'Mesh 4.1');
      await openChatRow(bob.page, 'Mesh 4.1');
      await openChatRow(carol.page, 'Mesh 4.1');
      await openChatRow(dave.page, 'Mesh 4.1');

      await sendText(alice.page, 'Avvio mesh 4 partecipanti');
      for (const peer of [bob, carol, dave]) {
        await expect(
          peer.page.getByText('Avvio mesh 4 partecipanti', { exact: true }),
        ).toBeVisible({ timeout: 20_000 });
      }

      // When: Alice starts group audio call and Bob, Carol, Dave join
      const startGroupAudio = alice.page.getByRole('button', {
        name: 'Avvia chiamata vocale di gruppo',
        exact: true,
      });
      await expect(startGroupAudio).toBeEnabled({ timeout: 15_000 });
      await startGroupAudio.click();
      await expect(alice.page.locator('.call-stage')).toBeVisible({
        timeout: 15_000,
      });

      for (const joiner of [bob, carol, dave]) {
        const bar = joiner.page.locator('.group-call-active-bar');
        await expect(bar).toBeVisible({ timeout: 20_000 });
        await bar
          .getByRole('button', { name: 'Unisciti', exact: true })
          .click();
        await expect(joiner.page.locator('.call-stage')).toBeVisible({
          timeout: 20_000,
        });
      }

      // Then: All 4 browsers show 4 tiles, zero E2EE badge, and 3/3 connected audio peers (12/12 directed edges)
      for (const peer of allPeers) {
        await expect(peer.page.locator('.call-stage .call-tile')).toHaveCount(
          4,
          { timeout: 25_000 },
        );
        await expect(peer.page.locator('.call-e2ee-badge')).toHaveCount(0);
        await expect(peer.page.locator('.call-stage-count')).toContainText('4');
      }

      await Promise.all(
        allPeers.map(peer =>
          expectConnectedAudioPeers(
            peer.page,
            3,
            `S3-mesh-${peer.nickname}`,
            45_000,
          ),
        ),
      );

      // When: Carol enables webcam mid-call
      await carol.page
        .getByRole('button', { name: 'Attiva fotocamera', exact: true })
        .click();

      // Then: Carol shows non-black local video and Alice, Bob, Dave ALL decode & render Carol's non-black video
      await expectNonBlackVideos(carol.page, 1, 'S3-carol-local-video');
      await Promise.all(
        [alice, bob, dave].map(async viewer => {
          await expectDecodingVideoPeers(
            viewer.page,
            1,
            `S3-${viewer.nickname}-decodes-carol`,
            35_000,
          );
          await expectNonBlackVideos(
            viewer.page,
            1,
            `S3-${viewer.nickname}-sees-carol`,
            30_000,
          );
        }),
      );

      // --- Spotlight check ---
      await alice.page
        .getByRole('button', {
          name: `Metti in evidenza ${bob.nickname}`,
          exact: true,
        })
        .click();

      const spotlightLayout = alice.page.locator('.call-spotlight-layout');
      await expect(spotlightLayout).toBeVisible();
      await expect(
        alice.page.locator('.call-spotlight-strip .call-tile'),
      ).toHaveCount(3);
      await expectNonBlackVideos(
        alice.page,
        1,
        `S3-spotlight-carol-video-${modeSlug()}`,
      );
      await assertZeroHorizontalOverflow(
        alice.page,
        `S3-spotlight-${modeSlug()}`,
      );

      const spotlightBounds = await alice.page.evaluate(() => {
        const stage = document
          .querySelector<HTMLElement>('.call-stage')!
          .getBoundingClientRect();
        const main = document
          .querySelector<HTMLElement>('.call-spotlight-main')!
          .getBoundingClientRect();
        const strip = document
          .querySelector<HTMLElement>('.call-spotlight-strip')!
          .getBoundingClientRect();
        const controls = document
          .querySelector<HTMLElement>('.call-controls')!
          .getBoundingClientRect();
        return { stage, main, strip, controls };
      });
      expect(
        spotlightBounds.main.height,
        'Spotlight main tile must have positive bounded height',
      ).toBeGreaterThan(40);
      expect(
        spotlightBounds.main.top,
        'Spotlight main top must stay inside .call-stage',
      ).toBeGreaterThanOrEqual(spotlightBounds.stage.top - 1);
      expect(spotlightBounds.main.left).toBeGreaterThanOrEqual(
        spotlightBounds.stage.left - 1,
      );
      expect(spotlightBounds.main.bottom).toBeLessThanOrEqual(
        spotlightBounds.controls.top + 1,
      );
      expect(spotlightBounds.strip.top).toBeGreaterThanOrEqual(
        spotlightBounds.stage.top - 1,
      );
      expect(spotlightBounds.strip.right).toBeLessThanOrEqual(
        spotlightBounds.stage.right + 1,
      );
      expect(spotlightBounds.strip.left).toBeGreaterThanOrEqual(
        spotlightBounds.stage.left - 1,
      );
      expect(spotlightBounds.strip.width).toBeGreaterThan(40);
      expect(spotlightBounds.strip.height).toBeGreaterThan(40);
      if (mobile) {
        expect(
          spotlightBounds.main.right,
          'The highlighted tile must stay to the left of the mobile participant strip',
        ).toBeLessThanOrEqual(spotlightBounds.strip.left + 1);
      } else {
        expect(
          spotlightBounds.main.bottom,
          'Spotlight main bottom must sit above .call-spotlight-strip without overlapping controls',
        ).toBeLessThanOrEqual(spotlightBounds.strip.top + 1);
      }
      expect(
        spotlightBounds.strip.bottom,
        'Spotlight strip bottom must stay above .call-controls',
      ).toBeLessThanOrEqual(spotlightBounds.controls.top + 1);
      expect(
        spotlightBounds.main.right,
        'Spotlight main right must stay inside .call-stage',
      ).toBeLessThanOrEqual(spotlightBounds.stage.right + 1);

      await saveScreenshot(
        alice.page,
        `calls-4.1.0-${modeSlug()}-4peer-spotlight.png`,
      );

      // Exit spotlight by clicking spotlighted tile again
      await alice.page
        .getByRole('button', {
          name: `Riduci riquadro di ${bob.nickname}`,
          exact: true,
        })
        .click();
      await expect(spotlightLayout).toHaveCount(0);
      await expect(alice.page.locator('.call-grid .call-tile')).toHaveCount(4);

      // --- Volume 0%–200% check ---
      const bobVolumeTrigger = alice.page.getByRole('button', {
        name: new RegExp(`^Regola volume di ${bob.nickname}`),
      });
      await bobVolumeTrigger.click();
      const volumePopover = alice.page.locator('.call-volume-popover');
      await expect(volumePopover).toBeVisible();

      const volumeSlider = volumePopover.getByRole('slider', {
        name: `Volume di ${bob.nickname}`,
        exact: true,
      });
      await volumeSlider.fill('160');
      await expect(volumePopover.locator('.call-volume-value')).toHaveText(
        '160%',
      );
      await expect(
        bobVolumeTrigger.locator('.call-tile-volume-badge'),
      ).toHaveText('160%');

      await volumePopover
        .getByRole('button', { name: 'Silenzia', exact: true })
        .click();
      await expect(volumePopover.locator('.call-volume-value')).toHaveText(
        '0%',
      );
      await expect(
        bobVolumeTrigger.locator('.call-tile-volume-badge'),
      ).toHaveText('0%');

      await volumePopover
        .getByRole('button', { name: 'Ripristina 100%', exact: true })
        .click();
      await expect(volumePopover.locator('.call-volume-value')).toHaveText(
        '100%',
      );
      await expect(
        bobVolumeTrigger.locator('.call-tile-volume-badge'),
      ).toHaveCount(0);

      await alice.page.keyboard.press('Escape');
      await expect(volumePopover).toHaveCount(0);

      // --- Docked Resize Handle check ---
      const gridScroll = alice.page.locator('.call-grid-scroll');
      const resizer = alice.page.locator('.call-stage-resizer');
      await expect(resizer).toBeVisible();
      const heightBefore = await gridScroll.evaluate(
        el => el.getBoundingClientRect().height,
      );

      if (!mobile) {
        const handleBox = await resizer.boundingBox();
        expect(handleBox).toBeTruthy();
        const cx = handleBox!.x + handleBox!.width / 2;
        const cy = handleBox!.y + handleBox!.height / 2;
        await alice.page.mouse.move(cx, cy);
        await alice.page.mouse.down();
        await alice.page.mouse.move(cx, cy + 70, { steps: 6 });
        await alice.page.mouse.up();
      } else {
        await resizer.focus();
        const initialValueNow = Number(
          (await resizer.getAttribute('aria-valuenow')) ?? '0',
        );
        for (let step = 1; step <= 4; step += 1) {
          await alice.page.keyboard.press('ArrowDown');
          await expect(resizer).toHaveAttribute(
            'aria-valuenow',
            String(initialValueNow + step * 16),
            { timeout: 3_000 },
          );
        }
      }

      await expect
        .poll(
          () => gridScroll.evaluate(el => el.getBoundingClientRect().height),
          { timeout: 5_000 },
        )
        .toBeGreaterThanOrEqual(heightBefore + 50);
      await assertZeroHorizontalOverflow(
        alice.page,
        `S3-resized-${modeSlug()}`,
      );

      // --- Fullscreen + Popover Z-Index + Escape check ---
      await alice.page
        .getByRole('button', {
          name: 'Espandi schermata chiamata',
          exact: true,
        })
        .click();
      const expandedStage = alice.page.locator('.call-stage.expanded');
      await expect(expandedStage).toBeVisible();
      await expectNonBlackVideos(
        alice.page,
        1,
        `S3-fullscreen-carol-video-${modeSlug()}`,
      );
      await assertZeroHorizontalOverflow(
        alice.page,
        `S3-fullscreen-${modeSlug()}`,
      );
      await saveScreenshot(
        alice.page,
        `calls-4.1.0-${modeSlug()}-4peer-fullscreen.png`,
      );

      await alice.page
        .getByRole('button', { name: 'Dispositivi audio e video', exact: true })
        .click();
      const devicesPopover = alice.page.locator('.call-device-popover');
      await expect(devicesPopover).toBeVisible();

      const popoverLayering = await alice.page.evaluate(() => {
        const stageEl = document.querySelector<HTMLElement>(
          '.call-stage.expanded',
        )!;
        const popoverEl = document.querySelector<HTMLElement>(
          '.call-device-popover',
        )!;
        const stageZ = Number(getComputedStyle(stageEl).zIndex) || 0;
        const popoverZ = Number(getComputedStyle(popoverEl).zIndex) || 0;
        const rect = popoverEl.getBoundingClientRect();
        const topEl = document.elementFromPoint(
          rect.left + rect.width / 2,
          rect.top + rect.height / 2,
        );
        return {
          stageZ,
          popoverZ,
          hitInsidePopover: Boolean(topEl && popoverEl.contains(topEl)),
        };
      });
      expect(
        popoverLayering.popoverZ,
        'Devices popover z-index must be strictly above expanded CallStage',
      ).toBeGreaterThan(popoverLayering.stageZ);
      expect(
        popoverLayering.hitInsidePopover,
        'Devices popover must receive pointer hits above expanded CallStage',
      ).toBe(true);

      // First Escape closes popover only (stays expanded)
      await alice.page.keyboard.press('Escape');
      await expect(devicesPopover).toHaveCount(0);
      await expect(expandedStage).toBeVisible();

      // Second Escape exits fullscreen cleanly (stays in docked call)
      await alice.page.keyboard.press('Escape');
      await expect(expandedStage).toHaveCount(0);
      await expect(alice.page.locator('.call-stage')).toBeVisible();

      await expectNoAlerts(allPeers, 'S3-complete');
      await hangUpAll(allPeers);
    } finally {
      await closePersonas(alice, bob, carol, dave);
    }
  });

  test('Distributed Scenario 4 — Screen Sharing End-to-End (1:1 & Group)', async ({
    browser,
  }) => {
    test.setTimeout(180_000);

    // Given: Alice, Bob, Carol exist; Alice matches Bob & Carol
    const alice = await createPersona(browser, 'alice_ss4');
    const bob = await createPersona(browser, 'bob_ss4');
    const carol = await createPersona(browser, 'carol_ss4');

    try {
      await matchContacts(alice, bob);
      await matchContacts(alice, carol);

      // --- Part A: 1:1 Screen Share ---
      await openChatRow(alice.page, bob.nickname);
      await openChatRow(bob.page, alice.nickname);
      await sendText(alice.page, 'Pronto per condivisione schermo 1:1');
      await expect(
        bob.page.getByText('Pronto per condivisione schermo 1:1', {
          exact: true,
        }),
      ).toBeVisible({ timeout: 15_000 });

      const startAudioBtn = alice.page.getByRole('button', {
        name: 'Avvia chiamata vocale',
        exact: true,
      });
      await expect(startAudioBtn).toBeEnabled({ timeout: 15_000 });
      await startAudioBtn.click();

      const incomingBanner = bob.page.locator('.incoming-call-banner');
      await expect(incomingBanner).toBeVisible({ timeout: 15_000 });
      await incomingBanner
        .getByRole('button', { name: 'Accetta', exact: true })
        .click();

      await expectConnectedAudioPeers(alice.page, 1, 'S4A-alice-audio');
      await expectConnectedAudioPeers(bob.page, 1, 'S4A-bob-audio');

      // When: Alice starts screen sharing (using real animated canvas.captureStream(15))
      await alice.page
        .getByRole('button', { name: 'Condividi schermo', exact: true })
        .click();

      // Then: Alice's <video> has .screen-share without .local-mirror and renders non-black frames
      const aliceScreenVideo = alice.page.locator(
        'video.call-video.screen-share',
      );
      await expect(aliceScreenVideo).toHaveCount(1, { timeout: 15_000 });
      await expect(aliceScreenVideo).not.toHaveClass(/local-mirror/);
      await expectNonBlackVideos(alice.page, 1, 'S4A-alice-screen-local');

      // And: Bob decodes real video frames, renders non-black .call-video.screen-share with object-fit: contain
      await expectDecodingVideoPeers(bob.page, 1, 'S4A-bob-decodes-screen');
      await expectNonBlackVideos(bob.page, 1, 'S4A-bob-sees-screen');
      const bobScreenVideo = bob.page.locator('video.call-video.screen-share');
      await expect(bobScreenVideo).toHaveCount(1, { timeout: 15_000 });
      const bobObjectFit = await bobScreenVideo.evaluate(
        el => getComputedStyle(el).objectFit,
      );
      expect(bobObjectFit).toBe('contain');

      await saveScreenshot(
        bob.page,
        `calls-4.1.0-${modeSlug()}-screenshare-1to1.png`,
      );

      // When: Alice stops screen sharing
      await alice.page
        .getByRole('button', {
          name: 'Interrompi condivisione schermo',
          exact: true,
        })
        .click();

      // Then: Screen share videos disappear cleanly on both sides while audio call continues
      await expect(
        alice.page.locator('video.call-video.screen-share'),
      ).toHaveCount(0, { timeout: 15_000 });
      await expect(
        bob.page.locator('video.call-video.screen-share'),
      ).toHaveCount(0, { timeout: 15_000 });
      await expectConnectedAudioPeers(alice.page, 1, 'S4A-alice-audio-after');
      await expectConnectedAudioPeers(bob.page, 1, 'S4A-bob-audio-after');

      await hangUpAll([alice, bob]);
      await expectNoAlerts([alice, bob], 'S4A-complete');

      // --- Part B: Group Screen Share (3 peers) ---
      await createGroupWithMembers(alice, 'Schermo Gruppo 4.1', [bob, carol]);
      await openChatRow(alice.page, 'Schermo Gruppo 4.1');
      await openChatRow(bob.page, 'Schermo Gruppo 4.1');
      await openChatRow(carol.page, 'Schermo Gruppo 4.1');

      await sendText(alice.page, 'Pronti per schermo condiviso di gruppo');
      for (const peer of [bob, carol]) {
        await expect(
          peer.page.getByText('Pronti per schermo condiviso di gruppo', {
            exact: true,
          }),
        ).toBeVisible({ timeout: 20_000 });
      }

      await alice.page
        .getByRole('button', {
          name: 'Avvia chiamata vocale di gruppo',
          exact: true,
        })
        .click();
      await expect(alice.page.locator('.call-stage')).toBeVisible({
        timeout: 15_000,
      });

      for (const joiner of [bob, carol]) {
        const bar = joiner.page.locator('.group-call-active-bar');
        await expect(bar).toBeVisible({ timeout: 20_000 });
        await bar
          .getByRole('button', { name: 'Unisciti', exact: true })
          .click();
        await expect(joiner.page.locator('.call-stage')).toBeVisible({
          timeout: 20_000,
        });
      }

      await Promise.all(
        [alice, bob, carol].map(peer =>
          expectConnectedAudioPeers(
            peer.page,
            2,
            `S4B-audio-${peer.nickname}`,
            35_000,
          ),
        ),
      );

      // When: Alice shares her screen in the group call
      await alice.page
        .getByRole('button', { name: 'Condividi schermo', exact: true })
        .click();

      // Then: Alice renders non-mirrored screen share; both Bob and Carol decode & render non-black screen share
      const aliceGroupScreen = alice.page.locator(
        'video.call-video.screen-share',
      );
      await expect(aliceGroupScreen).toHaveCount(1, { timeout: 15_000 });
      await expect(aliceGroupScreen).not.toHaveClass(/local-mirror/);
      await expectNonBlackVideos(alice.page, 1, 'S4B-alice-group-screen');

      await Promise.all(
        [bob, carol].map(async viewer => {
          await expectDecodingVideoPeers(
            viewer.page,
            1,
            `S4B-${viewer.nickname}-decodes-group-screen`,
            35_000,
          );
          await expectNonBlackVideos(
            viewer.page,
            1,
            `S4B-${viewer.nickname}-sees-group-screen`,
            30_000,
          );
          const remoteScreen = viewer.page.locator(
            'video.call-video.screen-share',
          );
          await expect(remoteScreen).toHaveCount(1, { timeout: 15_000 });
          const fit = await remoteScreen.evaluate(
            el => getComputedStyle(el).objectFit,
          );
          expect(fit).toBe('contain');
        }),
      );

      // Stop group screen sharing cleanly
      await alice.page
        .getByRole('button', {
          name: 'Interrompi condivisione schermo',
          exact: true,
        })
        .click();
      for (const peer of [alice, bob, carol]) {
        await expect(
          peer.page.locator('video.call-video.screen-share'),
        ).toHaveCount(0, { timeout: 15_000 });
      }

      await expectNoAlerts([alice, bob, carol], 'S4B-complete');
      await hangUpAll([alice, bob, carol]);
    } finally {
      await closePersonas(alice, bob, carol);
    }
  });

  test('Distributed Scenario 5 — Layer 3 Fault Injection: Network Drop & Auto-Rejoin in 3-Person Group Call (CDP)', async ({
    browser,
  }) => {
    test.setTimeout(180_000);

    // Given: 3-person group call (Alice, Bob, Carol) with 6/6 directed audio edges connected
    const alice = await createPersona(browser, 'alice_f5');
    const bob = await createPersona(browser, 'bob_f5');
    const carol = await createPersona(browser, 'carol_f5');
    const allPeers = [alice, bob, carol] as const;

    try {
      await matchContacts(alice, bob);
      await matchContacts(alice, carol);

      await createGroupWithMembers(alice, 'Resilienza 4.1', [bob, carol]);
      await openChatRow(alice.page, 'Resilienza 4.1');
      await openChatRow(bob.page, 'Resilienza 4.1');
      await openChatRow(carol.page, 'Resilienza 4.1');

      await sendText(alice.page, 'Avvio chiamata 3 peer prima del drop CDP');
      for (const peer of [bob, carol]) {
        await expect(
          peer.page.getByText('Avvio chiamata 3 peer prima del drop CDP', {
            exact: true,
          }),
        ).toBeVisible({ timeout: 20_000 });
      }

      await alice.page
        .getByRole('button', {
          name: 'Avvia chiamata vocale di gruppo',
          exact: true,
        })
        .click();
      await expect(alice.page.locator('.call-stage')).toBeVisible({
        timeout: 15_000,
      });

      for (const joiner of [bob, carol]) {
        const bar = joiner.page.locator('.group-call-active-bar');
        await expect(bar).toBeVisible({ timeout: 20_000 });
        await bar
          .getByRole('button', { name: 'Unisciti', exact: true })
          .click();
        await expect(joiner.page.locator('.call-stage')).toBeVisible({
          timeout: 20_000,
        });
      }

      for (const peer of allPeers) {
        await expect(peer.page.locator('.call-stage .call-tile')).toHaveCount(
          3,
          { timeout: 25_000 },
        );
      }

      await Promise.all(
        allPeers.map(peer =>
          expectConnectedAudioPeers(
            peer.page,
            2,
            `S5-pre-drop-${peer.nickname}`,
            35_000,
          ),
        ),
      );

      const preDropCarolStats = await readCallStats(carol.page);
      const preDropMaxPcIndex = Math.max(
        -1,
        ...preDropCarolStats.map(pc => pc.index),
      );

      // When: Carol suffers a 2000ms complete network outage via CDP (plus forced WS TCP drop for loopback fidelity), then network is restored
      const cdp = await carol.context.newCDPSession(carol.page);
      let midDropSnapshot: {
        onLine: boolean;
        dataConnection: string | null;
        droppedSockets: number;
      } = { onLine: true, dataConnection: null, droppedSockets: 0 };
      try {
        await cdp.send('Network.enable');
        await cdp.send('Network.emulateNetworkConditions', {
          offline: true,
          latency: 0,
          downloadThroughput: 0,
          uploadThroughput: 0,
        });
        // Loopback Chromium WS connections can linger past 2s under CDP offline emulation;
        // drop Carol's relay WebSocket right as offline begins so backend evicts her from the room
        // and frontend runs the real disconnect -> offline pause -> online reconnect -> auto-rejoin path.
        const droppedSockets = await carol.page.evaluate(() => {
          const win = window as unknown as {
            __e2eDropWebSockets?: () => number;
          };
          return typeof win.__e2eDropWebSockets === 'function'
            ? win.__e2eDropWebSockets()
            : 0;
        });
        await expect(
          carol.page.locator('footer.local-identity'),
        ).not.toHaveAttribute('data-connection', 'online', { timeout: 10_000 });
        await expect(alice.page.locator('.call-stage .call-tile')).toHaveCount(
          2,
          { timeout: 10_000 },
        );
        await carol.page.waitForTimeout(2_000);
        const stateDuringOutage = await carol.page.evaluate(() => ({
          onLine: navigator.onLine,
          dataConnection:
            document
              .querySelector('footer.local-identity')
              ?.getAttribute('data-connection') ?? null,
        }));
        midDropSnapshot = { ...stateDuringOutage, droppedSockets };
        await cdp.send('Network.emulateNetworkConditions', {
          offline: false,
          latency: 0,
          downloadThroughput: -1,
          uploadThroughput: -1,
        });
      } finally {
        await cdp.detach();
      }
      expect(
        midDropSnapshot.droppedSockets,
        'S5-mid-drop: expected Carol to have an active relay WebSocket dropped',
      ).toBeGreaterThanOrEqual(1);
      expect(
        midDropSnapshot.onLine,
        `S5-mid-drop: expected navigator.onLine=false during CDP offline outage (got ${JSON.stringify(midDropSnapshot)})`,
      ).toBe(false);
      expect(
        midDropSnapshot.dataConnection,
        `S5-mid-drop: expected Carol relay to remain disconnected while offline (got ${JSON.stringify(midDropSnapshot)})`,
      ).not.toBe('online');

      // Then: Carol returns online, stays in the group call (auto-rejoin, no zombie state), and all 3 recover 3 tiles
      await expect(carol.page.locator('footer.local-identity')).toHaveAttribute(
        'data-connection',
        'online',
        { timeout: 25_000 },
      );

      for (const peer of allPeers) {
        await expect(peer.page.locator('.call-stage')).toBeVisible({
          timeout: 25_000,
        });
        await expect(peer.page.locator('.call-stage .call-tile')).toHaveCount(
          3,
          { timeout: 30_000 },
        );
      }

      // Verify Carol genuinely tore down stale PCs and established 2 brand-new connected audio PCs via auto-rejoin
      let carolRejoinedStats: PeerConnectionStatsSnapshot[] = [];
      try {
        await expect
          .poll(
            async () => {
              carolRejoinedStats = await readCallStats(carol.page);
              return carolRejoinedStats.filter(
                pc =>
                  !pc.closed &&
                  pc.index > preDropMaxPcIndex &&
                  isConnectedIceState(pc.iceConnectionState) &&
                  pc.audioBytesReceived > 0 &&
                  pc.audioPacketsReceived > 0,
              ).length;
            },
            {
              timeout: 40_000,
              message:
                'S5-carol-rejoin: expected 2 brand-new connected audio PCs after auto-rejoin',
            },
          )
          .toBeGreaterThanOrEqual(2);
      } catch (error) {
        const diag = await Promise.all(
          allPeers.map(async peer => ({
            nickname: peer.nickname,
            tacitusId: peer.tacitusId.slice(0, 8),
            stats: await readCallStats(peer.page),
            consoleErrors: peer.consoleErrors,
            wsLog: await peer.page.evaluate(
              () =>
                (window as unknown as { __e2eWsLog?: unknown[] }).__e2eWsLog ??
                [],
            ),
          })),
        );
        throw new Error(
          `S5-carol-rejoin: expected >=2 new open connected audio PCs (index > ${preDropMaxPcIndex}) after auto-rejoin, diag=${JSON.stringify(diag)}`,
          { cause: error },
        );
      }

      // And: All 3 peers recover 2 connected audio peers each (6/6 directed edges) with fresh audio bytes actively increasing
      const postRecoveryBaselines = await Promise.all(
        allPeers.map(async peer => {
          const stats = await expectConnectedAudioPeers(
            peer.page,
            2,
            `S5-post-drop-${peer.nickname}`,
            40_000,
          );
          const byIndex = new Map<number, number>();
          for (const pc of stats) {
            byIndex.set(pc.index, pc.audioBytesReceived);
          }
          return { peer, byIndex };
        }),
      );

      for (const { peer, byIndex } of postRecoveryBaselines) {
        let lastSnapshot: PeerConnectionStatsSnapshot[] = [];
        try {
          await expect
            .poll(
              async () => {
                lastSnapshot = await readCallStats(peer.page);
                return lastSnapshot.filter(pc => {
                  if (
                    pc.closed ||
                    !isConnectedIceState(pc.iceConnectionState)
                  ) {
                    return false;
                  }
                  const prev = byIndex.get(pc.index);
                  return prev !== undefined
                    ? pc.audioBytesReceived > prev
                    : pc.audioBytesReceived > 0 && pc.audioPacketsReceived > 0;
                }).length;
              },
              {
                timeout: 20_000,
                message: `S5-fresh-audio-${peer.nickname}: expected 2 peers receiving fresh audio bytes`,
              },
            )
            .toBeGreaterThanOrEqual(2);
        } catch (error) {
          throw new Error(
            `S5-fresh-audio-${peer.nickname}: expected 2 open connected peers receiving fresh audio bytes after network drop, got=${JSON.stringify(lastSnapshot)}`,
            { cause: error },
          );
        }
      }

      // And: Zero permanent error toasts remain visible on any peer
      for (const peer of allPeers) {
        await expect(
          peer.page.locator('.toast[role="alert"]'),
          `S5-post-drop: permanent alert toast on ${peer.nickname}`,
        ).toHaveCount(0, { timeout: 10_000 });
      }

      await hangUpAll(allPeers);
    } finally {
      await closePersonas(alice, bob, carol);
    }
  });
});
