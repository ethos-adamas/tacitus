import { openCategory, readTacitusId } from './settingsNavigation.js';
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
  videoFramesDecoded: number;
  videoFrameWidth: number;
  videoFrameHeight: number;
};

type VideoTileSample = {
  videoWidth: number;
  videoHeight: number;
  readyState: number;
  paused: boolean;
  isLoading: boolean;
  maxChannel: number;
  objectFit: string;
  videoBackground: string;
  tileBackground: string;
};

type WsFrameRecord = {
  dir: 'tx' | 'rx';
  v?: number;
  type?: string;
};

type FirefoxMutationRecord = {
  blocksCleared: number;
  durationZeroed: boolean;
  byteLength: number;
};

const THEMES: readonly Theme[] = ['light', 'dark', 'retro', 'evangelion'];
const BACKEND_HEALTH_URL = 'http://127.0.0.1:3000/health';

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

const installWsV5Recorder = async (context: BrowserContext): Promise<void> => {
  await context.addInitScript(() => {
    const win = window as unknown as {
      __e2eWsFrames?: WsFrameRecord[];
      WebSocket: typeof WebSocket;
    };
    const frames: WsFrameRecord[] = [];
    win.__e2eWsFrames = frames;

    const record = (dir: 'tx' | 'rx', raw: unknown) => {
      if (typeof raw !== 'string') return;
      try {
        const parsed = JSON.parse(raw) as Record<string, unknown>;
        frames.push({
          dir,
          v: typeof parsed.v === 'number' ? parsed.v : undefined,
          type: typeof parsed.type === 'string' ? parsed.type : undefined,
        });
        if (frames.length > 300) frames.shift();
      } catch {
        // Ignore non-JSON frames.
      }
    };

    const NativeWebSocket = win.WebSocket;
    if (typeof NativeWebSocket === 'function') {
      win.WebSocket = new Proxy(NativeWebSocket, {
        construct: (target, argArray) => {
          const ws = Reflect.construct(target, argArray, target) as WebSocket;
          let isRelay = false;
          try {
            isRelay = new URL(ws.url).pathname === '/ws';
          } catch {
            isRelay = ws.url.endsWith('/ws');
          }
          if (isRelay) {
            const origSend = ws.send.bind(ws);
            ws.send = (data: Parameters<WebSocket['send']>[0]) => {
              record('tx', data);
              return origSend(data);
            };
            ws.addEventListener('message', ev => record('rx', ev.data));
          }
          return ws;
        },
      });
    }
  });
};

const installFirefoxWebmReceiverMutator = async (
  context: BrowserContext,
): Promise<void> => {
  await context.addInitScript(() => {
    const win = window as unknown as {
      __e2eReceiverFirefoxMutations?: FirefoxMutationRecord[];
    };
    const records: FirefoxMutationRecord[] = [];
    win.__e2eReceiverFirefoxMutations = records;

    const readElementId = (
      bytes: Uint8Array,
      offset: number,
      limit: number,
    ): { id: number; length: number } | undefined => {
      if (offset >= limit) return undefined;
      const first = bytes[offset];
      if ((first & 0xf0) === 0) return undefined;
      if ((first & 0x80) !== 0) {
        return first === 0xff ? undefined : { id: first, length: 1 };
      }
      if ((first & 0x40) !== 0) {
        if (offset + 2 > limit) return undefined;
        const id = (first << 8) | bytes[offset + 1];
        return id === 0x7fff ? undefined : { id, length: 2 };
      }
      if ((first & 0x20) !== 0) {
        if (offset + 3 > limit) return undefined;
        const id = (first << 16) | (bytes[offset + 1] << 8) | bytes[offset + 2];
        return id === 0x3fffff ? undefined : { id, length: 3 };
      }
      if (offset + 4 > limit) return undefined;
      const id =
        ((first << 24) |
          (bytes[offset + 1] << 16) |
          (bytes[offset + 2] << 8) |
          bytes[offset + 3]) >>>
        0;
      return id === 0x1fffffff ? undefined : { id, length: 4 };
    };

    const readVint = (
      bytes: Uint8Array,
      offset: number,
      limit: number,
    ): { value: number; length: number; unknownSize: boolean } | undefined => {
      if (offset >= limit) return undefined;
      const first = bytes[offset];
      if (first === 0) return undefined;
      let mask = 0x80;
      let length = 1;
      while (length <= 8 && (first & mask) === 0) {
        mask >>= 1;
        length += 1;
      }
      if (length > 8 || offset + length > limit) return undefined;
      const dataMask = mask - 1;
      let value = first & dataMask;
      let allOnes = value === dataMask;
      for (let i = 1; i < length; i += 1) {
        const byte = bytes[offset + i];
        if (byte !== 0xff) allOnes = false;
        value = value * 256 + byte;
      }
      if (allOnes) return { value: 0, length, unknownSize: true };
      return { value, length, unknownSize: false };
    };

    const encodeVintSize = (size: number): Uint8Array => {
      if (size < 0x7f) return new Uint8Array([0x80 | size]);
      if (size < 0x3fff) {
        return new Uint8Array([0x40 | ((size >> 8) & 0x3f), size & 0xff]);
      }
      if (size < 0x1fffff) {
        return new Uint8Array([
          0x20 | ((size >> 16) & 0x1f),
          (size >> 8) & 0xff,
          size & 0xff,
        ]);
      }
      return new Uint8Array([
        0x10 | ((size >>> 24) & 0x0f),
        (size >> 16) & 0xff,
        (size >> 8) & 0xff,
        size & 0xff,
      ]);
    };

    const concat = (
      ...parts: readonly Uint8Array[]
    ): Uint8Array<ArrayBuffer> => {
      let total = 0;
      for (const p of parts) total += p.byteLength;
      const out = new Uint8Array(total);
      let cursor = 0;
      for (const p of parts) {
        out.set(p, cursor);
        cursor += p.byteLength;
      }
      return out;
    };

    const LEVEL1_IDS = new Set([
      0x1f43b675, 0x114d9b74, 0x1549a966, 0x1654ae6b, 0x1c53bb6b, 0x1941a469,
      0x1043a770, 0x1254c367, 0x1a45dfa3, 0x18538067,
    ]);

    const convertToFirefoxBrokenWebm = (
      input: Uint8Array,
    ): {
      bytes: Uint8Array;
      blocksCleared: number;
      durationZeroed: boolean;
    } => {
      if (
        input.byteLength < 16 ||
        input[0] !== 0x1a ||
        input[1] !== 0x45 ||
        input[2] !== 0xdf ||
        input[3] !== 0xa3
      ) {
        return { bytes: input, blocksCleared: 0, durationZeroed: false };
      }

      const ebmlId = readElementId(input, 0, input.length);
      if (!ebmlId) {
        return { bytes: input, blocksCleared: 0, durationZeroed: false };
      }
      const ebmlSize = readVint(input, ebmlId.length, input.length);
      if (!ebmlSize || ebmlSize.unknownSize) {
        return { bytes: input, blocksCleared: 0, durationZeroed: false };
      }
      const segStart = ebmlId.length + ebmlSize.length + ebmlSize.value;
      const segId = readElementId(input, segStart, input.length);
      if (!segId || segId.id !== 0x18538067) {
        return { bytes: input, blocksCleared: 0, durationZeroed: false };
      }
      const segSize = readVint(input, segStart + segId.length, input.length);
      if (!segSize) {
        return { bytes: input, blocksCleared: 0, durationZeroed: false };
      }
      const segDataStart = segStart + segId.length + segSize.length;
      const segEnd = segSize.unknownSize
        ? input.length
        : Math.min(input.length, segDataStart + segSize.value);

      // Pass 1: find Info element and either zero its Duration or inject Duration=0.0f32.
      let working = input.slice();
      let durationZeroed = false;
      let cursor = segDataStart;
      while (cursor < segEnd) {
        const childId = readElementId(working, cursor, segEnd);
        if (!childId) break;
        const childSize = readVint(working, cursor + childId.length, segEnd);
        if (!childSize) break;
        const dataStart = cursor + childId.length + childSize.length;
        const dataEnd = childSize.unknownSize
          ? segEnd
          : Math.min(segEnd, dataStart + childSize.value);

        if (childId.id === 0x1549a966 && !childSize.unknownSize) {
          let infoOffset = dataStart;
          let foundDuration = false;
          while (infoOffset < dataEnd) {
            const iId = readElementId(working, infoOffset, dataEnd);
            if (!iId) break;
            const iSize = readVint(working, infoOffset + iId.length, dataEnd);
            if (!iSize || iSize.unknownSize) break;
            const iDataStart = infoOffset + iId.length + iSize.length;
            const iDataEnd = iDataStart + iSize.value;
            if (iId.id === 0x4489 && (iSize.value === 4 || iSize.value === 8)) {
              for (let k = iDataStart; k < iDataEnd; k += 1) {
                working[k] = 0;
              }
              foundDuration = true;
              durationZeroed = true;
            }
            infoOffset = iDataEnd;
          }
          if (!foundDuration) {
            const zeroDurationEl = new Uint8Array([
              0x44, 0x89, 0x84, 0x00, 0x00, 0x00, 0x00,
            ]);
            const oldPayload = working.subarray(dataStart, dataEnd);
            const newPayload = concat(oldPayload, zeroDurationEl);
            const infoHeader = concat(
              new Uint8Array([0x15, 0x49, 0xa9, 0x66]),
              encodeVintSize(newPayload.byteLength),
            );
            const newInfo = concat(infoHeader, newPayload);
            const beforeInfo = working.subarray(segDataStart, cursor);
            const afterInfo = working.subarray(dataEnd, segEnd);
            const newSegPayload = concat(beforeInfo, newInfo, afterInfo);
            const segHeader = segSize.unknownSize
              ? working.subarray(segStart, segDataStart)
              : concat(
                  new Uint8Array([0x18, 0x53, 0x80, 0x67]),
                  encodeVintSize(newSegPayload.byteLength),
                );
            working = concat(
              working.subarray(0, segStart),
              segHeader,
              newSegPayload,
              working.subarray(segEnd),
            );
            durationZeroed = true;
          }
          break;
        }
        if (childSize.unknownSize) break;
        cursor = dataEnd;
      }

      // Pass 2: clear keyframe bit (0x80 -> 0x00) on all SimpleBlock elements inside Clusters.
      let blocksCleared = 0;
      const segId2 = readElementId(working, segStart, working.length);
      const segSize2 = segId2
        ? readVint(working, segStart + segId2.length, working.length)
        : undefined;
      if (segId2 && segSize2) {
        const start2 = segStart + segId2.length + segSize2.length;
        const end2 = segSize2.unknownSize
          ? working.length
          : Math.min(working.length, start2 + segSize2.value);
        let pos = start2;
        while (pos < end2) {
          const elId = readElementId(working, pos, end2);
          if (!elId) break;
          const elSize = readVint(working, pos + elId.length, end2);
          if (!elSize) break;
          const elDataStart = pos + elId.length + elSize.length;
          const elDataEnd = elSize.unknownSize
            ? end2
            : Math.min(end2, elDataStart + elSize.value);

          if (elId.id === 0x1f43b675) {
            let cPos = elDataStart;
            while (cPos < elDataEnd) {
              if (elSize.unknownSize) {
                const peek = readElementId(working, cPos, elDataEnd);
                if (!peek || LEVEL1_IDS.has(peek.id)) break;
              }
              const cId = readElementId(working, cPos, elDataEnd);
              if (!cId) break;
              const cSize = readVint(working, cPos + cId.length, elDataEnd);
              if (!cSize || cSize.unknownSize) break;
              const cDataStart = cPos + cId.length + cSize.length;
              const cDataEnd = cDataStart + cSize.value;
              if (cId.id === 0xa3) {
                const trackVint = readVint(working, cDataStart, cDataEnd);
                if (trackVint && !trackVint.unknownSize) {
                  const flagsPos = cDataStart + trackVint.length + 2;
                  if (flagsPos < cDataEnd) {
                    working[flagsPos] = working[flagsPos] & ~0x80;
                    blocksCleared += 1;
                  }
                }
              }
              cPos = cDataEnd;
            }
            pos = cPos;
          } else {
            if (elSize.unknownSize) break;
            pos = elDataEnd;
          }
        }
      }

      return { bytes: working, blocksCleared, durationZeroed };
    };

    const originalDecrypt = SubtleCrypto.prototype.decrypt;
    SubtleCrypto.prototype.decrypt = async function (
      this: SubtleCrypto,
      algorithm: Parameters<SubtleCrypto['decrypt']>[0],
      key: Parameters<SubtleCrypto['decrypt']>[1],
      data: Parameters<SubtleCrypto['decrypt']>[2],
    ): Promise<ArrayBuffer> {
      const result = await originalDecrypt.call(this, algorithm, key, data);
      const view = new Uint8Array(result);
      if (
        view.byteLength >= 16 &&
        view[0] === 0x1a &&
        view[1] === 0x45 &&
        view[2] === 0xdf &&
        view[3] === 0xa3
      ) {
        const mutated = convertToFirefoxBrokenWebm(view);
        records.push({
          blocksCleared: mutated.blocksCleared,
          durationZeroed: mutated.durationZeroed,
          byteLength: mutated.bytes.byteLength,
        });
        const out = new ArrayBuffer(mutated.bytes.byteLength);
        new Uint8Array(out).set(mutated.bytes);
        return out;
      }
      return result;
    };
  });
};

const installWebRtcAndDisplayMediaHarness = async (
  context: BrowserContext,
): Promise<void> => {
  await context.addInitScript(() => {
    const win = window as unknown as {
      __e2ePeerConnections?: RTCPeerConnection[];
      __e2eGetCallStats?: () => Promise<PeerConnectionStatsSnapshot[]>;
      RTCPeerConnection: typeof RTCPeerConnection;
    };
    const trackedPcs: RTCPeerConnection[] = [];
    win.__e2ePeerConnections = trackedPcs;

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
            // PeerConnection may close concurrently while reading stats.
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
        ctx.fillRect(140, 120, 360, 120);
        ctx.fillStyle = '#ffffff';
        ctx.font = 'bold 40px monospace';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(`SCREEN 5.0 #${frameTick}`, canvas.width / 2, 180);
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

const createProjectContext = async (
  browser: Browser,
  options?: {
    recordWsV5?: boolean;
    firefoxReceiverWebm?: boolean;
    webrtcHarness?: boolean;
  },
): Promise<BrowserContext> => {
  const { viewport, isMobile, hasTouch, deviceScaleFactor, userAgent } =
    test.info().project.use;
  const context = await browser.newContext({
    viewport,
    isMobile,
    hasTouch,
    deviceScaleFactor,
    userAgent,
  });
  await installAlertRecorder(context);
  if (options?.recordWsV5) {
    await installWsV5Recorder(context);
  }
  if (options?.firefoxReceiverWebm) {
    await installFirefoxWebmReceiverMutator(context);
  }
  if (options?.webrtcHarness) {
    await installWebRtcAndDisplayMediaHarness(context);
  }
  return context;
};

const createPersona = async (
  browser: Browser,
  nickname: string,
  options?: {
    recordWsV5?: boolean;
    firefoxReceiverWebm?: boolean;
    webrtcHarness?: boolean;
  },
): Promise<Persona> => {
  const context = await createProjectContext(browser, options);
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
  const tacitusId = await readTacitusId(page);
  return { context, page, tacitusId, nickname, consoleErrors };
};

const closePersonas = async (...personas: Persona[]): Promise<void> => {
  for (const persona of personas) {
    await persona.context.close();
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

const sendTextMessage = async (page: Page, text: string): Promise<void> => {
  const input = page.getByLabel('Messaggio', { exact: true });
  await expect(input).toBeEnabled({ timeout: 15_000 });
  await input.fill(text);
  await page.getByRole('button', { name: 'Invia', exact: true }).click();
};

const createGroupWithMembers = async (
  creator: Persona,
  groupName: string,
  members: readonly Persona[],
): Promise<void> => {
  await ensureConversationListVisible(creator.page);
  await creator.page.getByRole('button', { name: 'Crea gruppo' }).click();
  await creator.page
    .getByLabel('Nome del gruppo', { exact: true })
    .fill(groupName);
  for (const member of members) {
    await creator.page
      .getByRole('checkbox', { name: new RegExp(member.nickname) })
      .check();
  }
  await creator.page
    .getByRole('button', { name: 'Crea gruppo', exact: true })
    .click();
  await expect(creator.page.getByRole('dialog')).toHaveCount(0);

  await Promise.all(
    members.map(async member => {
      await ensureConversationListVisible(member.page);
      const invite = member.page.locator('.group-invite', {
        hasText: groupName,
      });
      await expect(invite).toBeVisible({ timeout: 20_000 });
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

const isConnectedIceState = (state: RTCIceConnectionState): boolean =>
  state === 'connected' || state === 'completed';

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
        { timeout, message: `${label}: expected >= ${minPeers} audio peers` },
      )
      .toBeGreaterThanOrEqual(minPeers);
  } catch (error) {
    throw new Error(
      `${label}: expected >= ${minPeers} audio peers, got ${JSON.stringify(lastStats)}`,
      { cause: error },
    );
  }
};

const sampleTileVideo = async (
  tile: Locator,
): Promise<VideoTileSample | null> =>
  tile.evaluate(tileEl => {
    const video = tileEl.querySelector<HTMLVideoElement>('video.call-video');
    if (!video) return null;
    const videoStyle = getComputedStyle(video);
    const tileStyle = getComputedStyle(tileEl);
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
      videoBackground: videoStyle.backgroundColor,
      tileBackground: tileStyle.backgroundColor,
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

const switchThemeDuringCall = async (
  page: Page,
  theme: Theme,
  contactName: string,
  mobile: boolean,
): Promise<void> => {
  if (mobile) {
    await ensureConversationListVisible(page);
    await openCategory(page, 'Aspetto e chat');
    await page.getByLabel('Tema').selectOption(theme);
    await settleLayout(page);
    await page.keyboard.press('Escape');
    await expect(page.locator('.settings-panel')).toHaveCount(0);
    const returnButton = page.locator('.mini-call-return-trigger');
    if (await returnButton.isVisible().catch(() => false)) {
      await returnButton.click();
    } else {
      await openChatRow(page, contactName);
    }
    await expect(page.locator('.call-stage')).toBeVisible({ timeout: 15_000 });
    return;
  }

  await openCategory(page, 'Aspetto e chat');
  await page.getByLabel('Tema').selectOption(theme);
  await settleLayout(page);
  await page.keyboard.press('Escape');
  await expect(page.locator('.settings-panel')).toHaveCount(0);
};

const hangUpAll = async (personas: readonly Persona[]): Promise<void> => {
  for (const persona of personas) {
    const hangup = persona.page.getByRole('button', {
      name: 'Termina chiamata',
      exact: true,
    });
    if (await hangup.isVisible().catch(() => false)) {
      await hangup.click();
    }
  }
  for (const persona of personas) {
    await expect(persona.page.locator('.call-stage')).toHaveCount(0, {
      timeout: 15_000,
    });
  }
};

const decodeBase64UrlJson = (encoded: string): Record<string, unknown> => {
  const normalized = encoded.replace(/-/g, '+').replace(/_/g, '/');
  const padding = (4 - (normalized.length % 4)) % 4;
  const decoded = Buffer.from(
    `${normalized}${'='.repeat(padding)}`,
    'base64',
  ).toString('utf8');
  return JSON.parse(decoded) as Record<string, unknown>;
};

test.describe('Tacitus 5.0.0 — Full Stack E2E Verification (#30, #31, #32, #33, #34)', () => {
  test('Scenario 1 (#30) — Wire v5 /health, PQ Hybrid 1:1 & Group E2EE, and Commitment-Gated PQ Pairing v3 (< 300 chars)', async ({
    browser,
    request,
  }) => {
    test.setTimeout(150_000);

    // Given: real tacitus-backend serving Wire v5
    const healthResponse = await request.get(BACKEND_HEALTH_URL);
    expect(healthResponse.status()).toBe(200);
    const healthJson = (await healthResponse.json()) as {
      status: string;
      protocol: number;
    };
    expect(healthJson).toEqual({ status: 'ok', protocol: 5 });

    const alice = await createPersona(browser, 'alice_pq5', {
      recordWsV5: true,
    });
    const bob = await createPersona(browser, 'bob_pq5', { recordWsV5: true });
    const carol = await createPersona(browser, 'carol_pq5');
    const pairedPersonas: Persona[] = [];

    try {
      // Verify live WebSocket authentication negotiated Wire v5
      const aliceFrames = await alice.page.evaluate(() => {
        const win = window as unknown as { __e2eWsFrames?: WsFrameRecord[] };
        return win.__e2eWsFrames ?? [];
      });
      expect(
        aliceFrames.some(
          frame =>
            frame.dir === 'rx' && frame.type === 'auth.ready' && frame.v === 5,
        ),
      ).toBe(true);
      expect(
        aliceFrames.every(frame => frame.v === undefined || frame.v === 5),
      ).toBe(true);

      // When: Alice and Bob establish a PQ hybrid 1:1 E2EE session and exchange messages
      await matchContacts(alice, bob);
      await openChatRow(alice.page, bob.nickname);
      await openChatRow(bob.page, alice.nickname);

      await sendTextMessage(alice.page, 'Messaggio PQ 5.0 da Alice');
      await expect(
        bob.page.getByText('Messaggio PQ 5.0 da Alice', { exact: true }),
      ).toBeVisible({ timeout: 20_000 });

      await sendTextMessage(bob.page, 'Risposta PQ 5.0 da Bob');
      await expect(
        alice.page.getByText('Risposta PQ 5.0 da Bob', { exact: true }),
      ).toBeVisible({ timeout: 20_000 });

      // And: Alice, Bob, and Carol exchange PQ E2EE group messages
      await matchContacts(alice, carol);
      await matchContacts(bob, carol);
      await createGroupWithMembers(alice, 'Gruppo PQ 5.0', [bob, carol]);
      await openChatRow(alice.page, 'Gruppo PQ 5.0');
      await openChatRow(bob.page, 'Gruppo PQ 5.0');
      await openChatRow(carol.page, 'Gruppo PQ 5.0');

      await sendTextMessage(alice.page, 'Messaggio gruppo PQ 5.0');
      for (const peer of [bob, carol]) {
        await expect(
          peer.page.getByText('Messaggio gruppo PQ 5.0', { exact: true }),
        ).toBeVisible({ timeout: 20_000 });
      }

      // And: Alice authorizes a second device via commitment-gated PQ pairing v3
      const secondContext = await createProjectContext(browser, {
        recordWsV5: true,
      });
      const secondPage = await secondContext.newPage();
      const secondErrors = attachConsoleRecorder(secondPage);
      const alice2: Persona = {
        context: secondContext,
        page: secondPage,
        tacitusId: alice.tacitusId,
        nickname: alice.nickname,
        consoleErrors: secondErrors,
      };
      pairedPersonas.push(alice2);

      await secondPage.goto('/');
      await secondPage
        .getByRole('tab', { name: 'Aggiungi dispositivo' })
        .click();
      await secondPage
        .getByLabel(/Tacitus ID \(o link\)/i)
        .fill(alice.tacitusId);
      await secondPage
        .getByLabel(/Nome di questo dispositivo/i)
        .fill('Dispositivo PQ 5.0');
      await secondPage
        .getByRole('button', { name: 'Genera codice', exact: true })
        .click();

      const pairingCode = (
        await secondPage.getByTestId('login-pairing-code').innerText()
      ).trim();

      // Then: pairing URI uses v3 commitment-gated format and stays compact (< 300 chars)
      expect(pairingCode).toMatch(/^tacitus-pair:\/\/v3\//);
      expect(pairingCode.length).toBeLessThan(300);

      const decodedPairing = decodeBase64UrlJson(
        pairingCode.slice('tacitus-pair://v3/'.length),
      );
      expect(decodedPairing.v).toBe(3);
      expect(decodedPairing.tacitusId).toBe(alice.tacitusId);
      expect(decodedPairing.label).toBe('Dispositivo PQ 5.0');
      expect(decodedPairing.commitment).toMatch(/^[0-9a-f]{64}$/);

      // Primary Alice approves the commitment-gated PQ pairing code
      await ensureConversationListVisible(alice.page);
      await alice.page.getByLabel('Impostazioni', { exact: true }).click();
      await alice.page
        .getByRole('button', { name: 'Dispositivi', exact: true })
        .click();
      await alice.page
        .getByLabel('Codice dispositivo', { exact: true })
        .fill(pairingCode);
      await alice.page
        .getByRole('button', { name: 'Aggiungi dispositivo', exact: true })
        .click();
      await expect(
        alice.page.getByText('Dispositivo PQ 5.0', { exact: true }),
      ).toBeVisible({ timeout: 20_000 });
      await alice.page.keyboard.press('Escape');
      await expect(alice.page.locator('.settings-panel')).toHaveCount(0);

      const connectNow = secondPage.getByRole('button', {
        name: 'Connetti ora',
        exact: true,
      });
      if (await connectNow.isVisible().catch(() => false)) {
        await connectNow.click().catch(() => undefined);
      }

      // Then: second device connects online over Wire v5 and receives E2EE synced chats
      await expect(secondPage.locator('footer.local-identity')).toHaveAttribute(
        'data-connection',
        'online',
        { timeout: 25_000 },
      );

      await openChatRow(secondPage, bob.nickname);
      await expect(
        secondPage.getByText('Messaggio PQ 5.0 da Alice', { exact: true }),
      ).toBeVisible({ timeout: 25_000 });
      await expect(
        secondPage.getByText('Risposta PQ 5.0 da Bob', { exact: true }),
      ).toBeVisible({ timeout: 25_000 });

      await openChatRow(secondPage, 'Gruppo PQ 5.0');
      await expect(
        secondPage.getByText('Messaggio gruppo PQ 5.0', { exact: true }),
      ).toBeVisible({ timeout: 25_000 });

      await expectNoAlertsOrConsoleErrors(
        [alice, bob, carol, ...pairedPersonas],
        'S1-PQ-WireV5',
      );
    } finally {
      await closePersonas(alice, bob, carol, ...pairedPersonas);
    }
  });

  test('Scenario 2 (#31) — Voice Multi-Replay (1st, 2nd, 3rd Play + Waveform Scrub) on Firefox-Style WebM (flags=0x00, Duration=0.0)', async ({
    browser,
  }) => {
    test.setTimeout(120_000);
    const mobile = isMobileProject();

    // Given: Alice and Bob with active 1:1 session; Bob receives un-repaired Firefox-style WebM
    // (SimpleBlock flags=0x00, Duration=0.0) directly into VoiceMessagePlayer
    const alice = await createPersona(browser, 'alice_vox5');
    const bob = await createPersona(browser, 'bob_vox5', {
      firefoxReceiverWebm: true,
    });

    try {
      await matchContacts(alice, bob);
      await openChatRow(alice.page, bob.nickname);
      await openChatRow(bob.page, alice.nickname);

      const micButton = alice.page.getByRole('button', {
        name: 'Registra messaggio vocale',
        exact: true,
      });
      await expect(micButton).toBeVisible();

      // Start locked voice recording (~1.1s real audio/webm;codecs=opus clip)
      if (!mobile) {
        const box = await micButton.boundingBox();
        expect(box).toBeTruthy();
        const cx = box!.x + box!.width / 2;
        const cy = box!.y + box!.height / 2;
        await alice.page.mouse.move(cx, cy);
        await alice.page.mouse.down();
        await expect(alice.page.locator('.voice-recorder-bar')).toBeVisible({
          timeout: 10_000,
        });
        await alice.page.mouse.move(cx, cy - 80, { steps: 6 });
        await alice.page.mouse.up();
      } else {
        await micButton.focus();
        await alice.page.keyboard.press('Enter');
      }

      const recorderBar = alice.page.locator(
        '.voice-recorder-bar[data-locked="true"]',
      );
      await expect(recorderBar).toBeVisible({ timeout: 10_000 });
      await expect(recorderBar.locator('.voice-recorder-timer')).not.toHaveText(
        '0:00',
        { timeout: 5_000 },
      );

      await recorderBar
        .getByRole('button', { name: 'Invia messaggio vocale', exact: true })
        .click();

      const bobPlayer = bob.page.locator('.voice-player.incoming');
      await expect(bobPlayer).toBeVisible({ timeout: 20_000 });

      // Track real HTMLAudioElement 'ended' and 'error' events on Bob's player
      const releasedBlobs = await bob.page.evaluateHandle(() => {
        const win = window as unknown as {
          __e2eVoiceEndedCount?: number;
          __e2eVoiceErrorEvents?: number;
        };
        const finished = new Set<string>();
        const revoked = new Set<string>();
        const revoke = URL.revokeObjectURL.bind(URL);
        URL.revokeObjectURL = (url: string) => {
          revoke(url);
          revoked.add(url);
        };
        win.__e2eVoiceEndedCount = 0;
        win.__e2eVoiceErrorEvents = 0;
        document.addEventListener(
          'ended',
          event => {
            if (!(event.target instanceof HTMLAudioElement)) return;
            const url = event.target.currentSrc;
            if (url.startsWith('blob:')) finished.add(url);
            if (event.target.error)
              win.__e2eVoiceErrorEvents = (win.__e2eVoiceErrorEvents ?? 0) + 1;
            win.__e2eVoiceEndedCount = (win.__e2eVoiceEndedCount ?? 0) + 1;
          },
          true,
        );
        document.addEventListener(
          'error',
          event => {
            if (!(event.target instanceof HTMLAudioElement)) return;
            win.__e2eVoiceErrorEvents = (win.__e2eVoiceErrorEvents ?? 0) + 1;
          },
          true,
        );
        return () => [...finished].filter(url => revoked.has(url)).length;
      });

      // The shared audio element survives the end of playback, with no loaded source.
      const expectReleased = async (count: number) => {
        await expect
          .poll(() => releasedBlobs.evaluate(countReleased => countReleased()))
          .toBe(count);
        await expect(
          bob.page.getByRole('region', { name: 'Lettore vocale' }),
        ).toHaveCount(0);
        const sharedAudio = bob.page.locator('audio[data-voice-playback]');
        await expect(sharedAudio).toHaveCount(1);
        await expect
          .poll(() =>
            sharedAudio.evaluate((audio: HTMLAudioElement) => ({
              paused: audio.paused,
              source: audio.getAttribute('src'),
              // Chromium can retain a historical currentSrc even with NETWORK_EMPTY.
              empty: audio.networkState === audio.NETWORK_EMPTY,
              unloaded: audio.readyState === audio.HAVE_NOTHING,
              noDuration: Number.isNaN(audio.duration),
              buffered: audio.buffered.length,
              currentTime: audio.currentTime,
              hasStream: audio.srcObject !== null,
              sources: audio.querySelectorAll('source').length,
              error: audio.error?.code ?? null,
            })),
          )
          .toEqual({
            paused: true,
            source: null,
            empty: true,
            unloaded: true,
            noDuration: true,
            buffered: 0,
            currentTime: 0,
            hasStream: false,
            sources: 0,
            error: null,
          });
      };

      const playButton = bobPlayer.locator('.voice-player-play');

      // When: 1st playback -> Bob decrypts Firefox-style WebM, repairs container, plays to ended
      await playButton.click();

      await expect
        .poll(
          () =>
            bob.page.evaluate(() => {
              const win = window as unknown as {
                __e2eReceiverFirefoxMutations?: FirefoxMutationRecord[];
              };
              return win.__e2eReceiverFirefoxMutations ?? [];
            }),
          { timeout: 15_000 },
        )
        .toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              durationZeroed: true,
              blocksCleared: expect.any(Number),
            }),
          ]),
        );

      const mutationRecord = await bob.page.evaluate(() => {
        const win = window as unknown as {
          __e2eReceiverFirefoxMutations?: FirefoxMutationRecord[];
        };
        return win.__e2eReceiverFirefoxMutations?.[0];
      });
      expect(mutationRecord?.blocksCleared ?? 0).toBeGreaterThan(0);

      await expect
        .poll(
          () =>
            bob.page.evaluate(() => {
              const win = window as unknown as {
                __e2eVoiceEndedCount?: number;
              };
              return win.__e2eVoiceEndedCount ?? 0;
            }),
          { timeout: 15_000, message: '1st voice playback should reach ended' },
        )
        .toBeGreaterThanOrEqual(1);

      await expect(bobPlayer).toHaveAttribute('data-state', 'idle', {
        timeout: 5_000,
      });
      await expect(bobPlayer.locator('.voice-player-error')).toHaveCount(0);
      await expectReleased(1);

      // When: 2nd playback (replays cleanly after ended reset)
      await playButton.click();
      await expect
        .poll(
          () =>
            bob.page.evaluate(() => {
              const win = window as unknown as {
                __e2eVoiceEndedCount?: number;
              };
              return win.__e2eVoiceEndedCount ?? 0;
            }),
          { timeout: 15_000, message: '2nd voice playback should reach ended' },
        )
        .toBeGreaterThanOrEqual(2);

      await expect(bobPlayer).toHaveAttribute('data-state', 'idle', {
        timeout: 5_000,
      });
      await expect(bobPlayer.locator('.voice-player-error')).toHaveCount(0);
      await expectReleased(2);

      // When: 3rd playback + scrub waveform -> still zero errors and reaches ended cleanly
      await playButton.click();
      await expect(bobPlayer).toHaveAttribute('data-state', 'playing', {
        timeout: 10_000,
      });

      const waveform = bobPlayer.locator('.voice-player-waveform');
      const waveBox = await waveform.boundingBox();
      expect(waveBox).toBeTruthy();
      const scrubStartX = waveBox!.x + waveBox!.width * 0.25;
      const scrubEndX = waveBox!.x + waveBox!.width * 0.45;
      const scrubY = waveBox!.y + waveBox!.height / 2;

      if (!mobile) {
        await bob.page.mouse.move(scrubStartX, scrubY);
        await bob.page.mouse.down();
        await bob.page.mouse.move(scrubEndX, scrubY, { steps: 4 });
        await bob.page.mouse.up();
      } else {
        await waveform.dispatchEvent('pointerdown', {
          pointerId: 1,
          pointerType: 'touch',
          clientX: scrubStartX,
          clientY: scrubY,
        });
        await waveform.dispatchEvent('pointermove', {
          pointerId: 1,
          pointerType: 'touch',
          clientX: scrubEndX,
          clientY: scrubY,
        });
        await waveform.dispatchEvent('pointerup', {
          pointerId: 1,
          pointerType: 'touch',
          clientX: scrubEndX,
          clientY: scrubY,
        });
      }

      await expect
        .poll(
          () =>
            bob.page.evaluate(() => {
              const win = window as unknown as {
                __e2eVoiceEndedCount?: number;
              };
              return win.__e2eVoiceEndedCount ?? 0;
            }),
          {
            timeout: 15_000,
            message: '3rd voice playback after waveform scrub should end',
          },
        )
        .toBeGreaterThanOrEqual(3);

      // Then: zero .voice-player-error, audio.error === null, and zero native error events
      await expect(bobPlayer.locator('.voice-player-error')).toHaveCount(0);
      await expect(bobPlayer).not.toHaveAttribute('data-state', 'error');
      await expectReleased(3);
      await releasedBlobs.dispose();
      const errors = await bob.page.evaluate(
        () =>
          (window as unknown as { __e2eVoiceErrorEvents: number })
            .__e2eVoiceErrorEvents,
      );
      expect(errors).toBe(0);

      await expectNoAlertsOrConsoleErrors([alice, bob], 'S2-Voice-MultiReplay');
    } finally {
      await closePersonas(alice, bob);
    }
  });

  test('Scenario 3 (#32) — Compact Transfer Indicator Inside Composer (Hover/Focus Desktop, Tap Mobile, Abort Cleanly)', async ({
    browser,
  }) => {
    test.setTimeout(90_000);
    const mobile = isMobileProject();

    // Given: Alice and Bob have an active 1:1 E2EE session with prior messages visible
    const alice = await createPersona(browser, 'alice_tr5');
    const bob = await createPersona(browser, 'bob_tr5');

    try {
      await matchContacts(alice, bob);
      await openChatRow(alice.page, bob.nickname);
      await openChatRow(bob.page, alice.nickname);

      await sendTextMessage(alice.page, 'Messaggio visibile sopra il composer');
      await expect(
        bob.page.getByText('Messaggio visibile sopra il composer', {
          exact: true,
        }),
      ).toBeVisible({ timeout: 15_000 });

      // When: a photo sent as a document still waits for Bob's consent.
      const photo = await alice.page.evaluate(() => {
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 8;
        return canvas.toDataURL('image/png').split(',')[1];
      });
      await alice.page.getByLabel('Scegli file').setInputFiles({
        name: 'report-5.0.png',
        mimeType: 'image/png',
        buffer: Buffer.from(photo, 'base64'),
      });

      // Wait until Bob receives the file offer so the transfer is genuinely active end-to-end
      await expect(
        bob.page.getByRole('button', { name: 'Accetta file', exact: true }),
      ).toBeVisible({ timeout: 15_000 });

      // Then: NO tall .album-transfer-status progress card covers Alice's messages
      await expect(alice.page.locator('.album-transfer-status')).toHaveCount(0);
      await expect(
        alice.page.getByText('Messaggio visibile sopra il composer', {
          exact: true,
        }),
      ).toBeVisible();

      // And: compact .transfer-status-trigger renders INSIDE .composer
      const trigger = alice.page.locator('.composer .transfer-status-trigger');
      await expect(trigger).toBeVisible({ timeout: 10_000 });
      const triggerBox = await trigger.boundingBox();
      expect(triggerBox).toBeTruthy();
      expect(triggerBox!.height).toBeLessThanOrEqual(48);
      expect(triggerBox!.width).toBeLessThanOrEqual(48);

      const popover = alice.page.locator('.transfer-status-popover');
      await expect(popover).toHaveCount(0);

      // When: hover/focus on desktop (or tap on mobile) expands .transfer-status-popover
      const cancelButton = popover.locator('.transfer-status-cancel');
      if (!mobile) {
        await trigger.hover();
        await expect(popover).toBeVisible({ timeout: 5_000 });
        await expect(popover.locator('.transfer-status-text')).toContainText(
          'In attesa del consenso',
        );
        await expect(cancelButton).toBeVisible();
        await expect(cancelButton).toHaveText('Interrompi trasferimento');

        // Move away so hover popover closes, then verify keyboard focus also opens it
        await alice.page.mouse.move(10, 10);
        await expect(popover).toHaveCount(0, { timeout: 5_000 });

        await trigger.focus();
        await expect(popover).toBeVisible({ timeout: 5_000 });
      } else {
        await trigger.tap();
        await expect(popover).toBeVisible({ timeout: 5_000 });
        await expect(popover.locator('.transfer-status-text')).toContainText(
          'In attesa del consenso',
        );
        await expect(cancelButton).toBeVisible();
        await expect(cancelButton).toHaveText('Interrompi trasferimento');
      }

      // When: clicking cancel inside popover aborts the active file transfer cleanly
      await cancelButton.click();

      // Then: popover & compact trigger vanish and Bob's pending consent offer is cancelled
      await expect(popover).toHaveCount(0, { timeout: 10_000 });
      await expect(trigger).toHaveCount(0, { timeout: 10_000 });
      await expect(
        bob.page.getByRole('button', { name: 'Accetta file', exact: true }),
      ).toHaveCount(0, { timeout: 15_000 });

      const aliceAlerts = await readRecordedAlerts(alice.page);
      expect(
        aliceAlerts.filter(
          text =>
            text !== 'Trasferimento file interrotto.' &&
            text !== 'Trasferimento album interrotto.',
        ),
        'S3-Compact-Transfer-Indicator: unexpected alerts on Alice',
      ).toEqual([]);
      expect(alice.consoleErrors).toEqual([]);
      await expectNoAlertsOrConsoleErrors(
        [bob],
        'S3-Compact-Transfer-Indicator',
      );
    } finally {
      await closePersonas(alice, bob);
    }
  });

  test('Scenario 4 (#33) — Simultaneous Webcam + Screen Share in 1:1 WebRTC Call & Independent Toggles', async ({
    browser,
  }) => {
    test.setTimeout(150_000);

    // Given: Alice and Bob establish a real 1:1 WebRTC call with fake camera + mocked displayMedia
    const alice = await createPersona(browser, 'alice_dual5', {
      webrtcHarness: true,
    });
    const bob = await createPersona(browser, 'bob_dual5', {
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

      const aliceLocalCameraTile = alice.page.locator(
        '.call-tile[data-tile-key="local"]',
      );
      const aliceLocalScreenTile = alice.page.locator(
        '.call-tile[data-tile-key="local::screen"]',
      );
      const bobRemoteCameraTile = bob.page.locator(
        `.call-tile[data-tile-key="${alice.tacitusId}"]`,
      );
      const bobRemoteScreenTile = bob.page.locator(
        `.call-tile[data-tile-key="${alice.tacitusId}::screen"]`,
      );

      // When: Alice enables BOTH webcam AND screen share simultaneously
      await alice.page
        .getByRole('button', { name: 'Attiva fotocamera', exact: true })
        .click();
      await expectLiveNonBlackTileVideo(
        aliceLocalCameraTile,
        'S4-alice-camera-initial',
      );
      await expectLiveNonBlackTileVideo(
        bobRemoteCameraTile,
        'S4-bob-sees-alice-camera-initial',
      );

      await alice.page
        .getByRole('button', { name: 'Condividi schermo', exact: true })
        .click();

      // Then: BOTH camera tile AND screen tile are visible & rendering live frames on BOTH peers
      await expect(aliceLocalCameraTile).toBeVisible({ timeout: 15_000 });
      await expect(aliceLocalScreenTile).toBeVisible({ timeout: 15_000 });
      await expect(bobRemoteCameraTile).toBeVisible({ timeout: 15_000 });
      await expect(bobRemoteScreenTile).toBeVisible({ timeout: 15_000 });

      await expectLiveNonBlackTileVideo(
        aliceLocalCameraTile,
        'S4-alice-camera-simultaneous',
      );
      await expectLiveNonBlackTileVideo(
        aliceLocalScreenTile,
        'S4-alice-screen-simultaneous',
      );
      await expectLiveNonBlackTileVideo(
        bobRemoteCameraTile,
        'S4-bob-camera-simultaneous',
      );
      await expectLiveNonBlackTileVideo(
        bobRemoteScreenTile,
        'S4-bob-screen-simultaneous',
      );

      await expect(
        alice.page.getByRole('button', {
          name: 'Disattiva fotocamera',
          exact: true,
        }),
      ).toHaveAttribute('aria-pressed', 'true');
      await expect(
        alice.page.getByRole('button', {
          name: 'Interrompi condivisione schermo',
          exact: true,
        }),
      ).toHaveAttribute('aria-pressed', 'true');

      // When: Alice turns screen share OFF -> webcam stays active on both sides
      await alice.page
        .getByRole('button', {
          name: 'Interrompi condivisione schermo',
          exact: true,
        })
        .click();

      await expect(aliceLocalScreenTile).toHaveCount(0, { timeout: 15_000 });
      await expect(bobRemoteScreenTile).toHaveCount(0, { timeout: 15_000 });
      await expectLiveNonBlackTileVideo(
        aliceLocalCameraTile,
        'S4-alice-camera-persists',
      );
      await expectLiveNonBlackTileVideo(
        bobRemoteCameraTile,
        'S4-bob-camera-persists',
      );

      // When: Alice re-enables screen share, then turns webcam OFF -> screen share stays active
      await alice.page
        .getByRole('button', { name: 'Condividi schermo', exact: true })
        .click();
      await expectLiveNonBlackTileVideo(
        aliceLocalScreenTile,
        'S4-alice-screen-reenabled',
      );
      await expectLiveNonBlackTileVideo(
        bobRemoteScreenTile,
        'S4-bob-screen-reenabled',
      );

      await alice.page
        .getByRole('button', { name: 'Disattiva fotocamera', exact: true })
        .click();

      await expect(
        aliceLocalCameraTile.locator('video.call-video'),
      ).toHaveCount(0, { timeout: 15_000 });
      await expect(bobRemoteCameraTile.locator('video.call-video')).toHaveCount(
        0,
        { timeout: 15_000 },
      );
      await expectLiveNonBlackTileVideo(
        aliceLocalScreenTile,
        'S4-alice-screen-persists',
      );
      await expectLiveNonBlackTileVideo(
        bobRemoteScreenTile,
        'S4-bob-screen-persists',
      );

      await hangUpAll([alice, bob]);
      await expectNoAlertsOrConsoleErrors(
        [alice, bob],
        'S4-Simultaneous-DualStream',
      );
    } finally {
      await closePersonas(alice, bob);
    }
  });

  test('Scenario 5 (#34) — Participant Video Fit Context Menu (Local & Remote, Spotlight, Fullscreen Stacking, All 4 Themes)', async ({
    browser,
  }) => {
    test.setTimeout(150_000);
    const mobile = isMobileProject();

    // Given: Alice and Bob in a 1:1 WebRTC call with BOTH webcams active
    const alice = await createPersona(browser, 'alice_fit5', {
      webrtcHarness: true,
    });
    const bob = await createPersona(browser, 'bob_fit5', {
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

      await expectConnectedAudioPeers(alice.page, 1, 'S5-alice-audio');
      await expectConnectedAudioPeers(bob.page, 1, 'S5-bob-audio');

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

      await expectLiveNonBlackTileVideo(localTile, 'S5-local-video');
      await expectLiveNonBlackTileVideo(remoteTile, 'S5-remote-video');

      const expectTileFit = async (
        tile: Locator,
        expectedFit: 'cover' | 'contain',
        label: string,
      ) => {
        const sample = await sampleTileVideo(tile);
        expect(sample, `${label}: tile must render <video>`).not.toBeNull();
        expect(sample!.objectFit, `${label}: object-fit`).toBe(expectedFit);
        if (expectedFit === 'contain') {
          expect(sample!.videoBackground, `${label}: video letterbox`).toBe(
            'rgb(0, 0, 0)',
          );
          expect(sample!.tileBackground, `${label}: tile letterbox`).toBe(
            'rgb(0, 0, 0)',
          );
          await expect(tile).toHaveClass(/video-fit-contain/);
        } else {
          await expect(tile).not.toHaveClass(/video-fit-contain/);
        }
      };

      const expectMenuVisibleAboveVideo = async (
        stage: Locator,
        tile: Locator,
        label: string,
      ) => {
        const menu = stage.locator('.call-tile-context-menu');
        await expect(menu, `${label}: context menu visible`).toBeVisible({
          timeout: 5_000,
        });
        const geometry = await alice.page.evaluate(
          ({ stageEl, menuEl, tileEl }) => {
            const stageBox = stageEl.getBoundingClientRect();
            const menuBox = menuEl.getBoundingClientRect();
            const videoEl = tileEl.querySelector('video.call-video');
            const menuZ = Number(getComputedStyle(menuEl).zIndex) || 0;
            const videoZ = videoEl
              ? Number(getComputedStyle(videoEl).zIndex) || 0
              : 0;
            const centerX = menuBox.left + menuBox.width / 2;
            const centerY = menuBox.top + menuBox.height / 2;
            const topEl = document.elementFromPoint(centerX, centerY);
            const hitMenu = Boolean(
              topEl && (topEl === menuEl || menuEl.contains(topEl)),
            );
            return {
              insideStage:
                menuBox.left >= stageBox.left - 1 &&
                menuBox.top >= stageBox.top - 1 &&
                menuBox.right <= stageBox.right + 1 &&
                menuBox.bottom <= stageBox.bottom + 1,
              menuWidth: menuBox.width,
              menuHeight: menuBox.height,
              menuZ,
              videoZ,
              hitMenu,
            };
          },
          {
            stageEl: (await stage.elementHandle())!,
            menuEl: (await menu.elementHandle())!,
            tileEl: (await tile.elementHandle())!,
          },
        );
        expect(geometry.menuWidth, `${label}: width`).toBeGreaterThan(100);
        expect(geometry.menuHeight, `${label}: height`).toBeGreaterThan(30);
        expect(geometry.insideStage, `${label}: inside stage`).toBe(true);
        expect(geometry.menuZ, `${label}: zIndex > video`).toBeGreaterThan(
          geometry.videoZ,
        );
        expect(geometry.hitMenu, `${label}: stacked above video`).toBe(true);
        return menu;
      };

      // Initially both camera tiles use object-fit: cover
      await expectTileFit(localTile, 'cover', 'initial-local');
      await expectTileFit(remoteTile, 'cover', 'initial-remote');

      // When: open context menu on LOCAL tile and select "Adatta al riquadro"
      const dockedStage = alice.page.locator('.call-stage');
      await openTileContextMenu(localTile, mobile);
      const localMenu = await expectMenuVisibleAboveVideo(
        dockedStage,
        localTile,
        'docked-local-menu',
      );
      await localMenu
        .getByRole('menuitem', { name: 'Adatta al riquadro', exact: true })
        .click();
      await expectTileFit(localTile, 'contain', 'local-contain');

      // When: open context menu on REMOTE tile and select "Adatta al riquadro"
      await openTileContextMenu(remoteTile, mobile);
      const remoteMenu = await expectMenuVisibleAboveVideo(
        dockedStage,
        remoteTile,
        'docked-remote-menu',
      );
      await remoteMenu
        .getByRole('menuitem', { name: 'Adatta al riquadro', exact: true })
        .click();
      await expectTileFit(remoteTile, 'contain', 'remote-contain');

      // When: toggle Spotlight on remote tile -> contain persists on BOTH spotlight & strip tiles
      await remoteTile.locator('.call-tile-trigger').click();
      await expect(remoteTile).toHaveClass(/spotlight/);
      await expectTileFit(remoteTile, 'contain', 'spotlight-remote-contain');
      await expectTileFit(localTile, 'contain', 'spotlight-local-contain');

      // When: toggle Expanded Fullscreen -> contain STILL persists
      await alice.page
        .getByRole('button', {
          name: 'Espandi schermata chiamata',
          exact: true,
        })
        .click();
      const expandedStage = alice.page.locator('.call-stage.expanded');
      await expect(expandedStage).toBeVisible({ timeout: 10_000 });
      await expectTileFit(remoteTile, 'contain', 'fullscreen-remote-contain');
      await expectTileFit(localTile, 'contain', 'fullscreen-local-contain');

      // When: open context menu IN FULLSCREEN -> menu renders above video, Riempi riquadro restores cover
      await openTileContextMenu(remoteTile, mobile);
      const fullscreenMenu = await expectMenuVisibleAboveVideo(
        expandedStage,
        remoteTile,
        'fullscreen-remote-menu',
      );
      await fullscreenMenu
        .getByRole('menuitem', { name: 'Riempi riquadro', exact: true })
        .click();
      await expectTileFit(remoteTile, 'cover', 'fullscreen-remote-restored');

      // Re-apply contain in fullscreen, exit fullscreen & spotlight -> contain persists
      await openTileContextMenu(remoteTile, mobile);
      const fullscreenMenu2 = await expectMenuVisibleAboveVideo(
        expandedStage,
        remoteTile,
        'fullscreen-remote-menu-reapply',
      );
      await fullscreenMenu2
        .getByRole('menuitem', { name: 'Adatta al riquadro', exact: true })
        .click();
      await expectTileFit(remoteTile, 'contain', 'fullscreen-remote-reapplied');

      await alice.page
        .getByRole('button', {
          name: 'Riduci schermata chiamata',
          exact: true,
        })
        .click();
      await expect(alice.page.locator('.call-stage.expanded')).toHaveCount(0);
      await expectTileFit(remoteTile, 'contain', 'post-fullscreen-contain');

      // Exit spotlight back to grid
      await remoteTile.locator('.call-tile-trigger').click();
      await expect(remoteTile).not.toHaveClass(/spotlight/);
      await expectTileFit(remoteTile, 'contain', 'post-spotlight-contain');

      // Verify across ALL 4 themes (light, dark, retro, evangelion)
      for (const theme of THEMES) {
        await switchThemeDuringCall(alice.page, theme, bob.nickname, mobile);
        await expect(alice.page.locator('html')).toHaveAttribute(
          'data-theme',
          theme,
        );

        const stage = alice.page.locator('.call-stage');
        await expectTileFit(remoteTile, 'contain', `theme-${theme}-contain`);

        await openTileContextMenu(remoteTile, mobile);
        const menuCover = await expectMenuVisibleAboveVideo(
          stage,
          remoteTile,
          `theme-${theme}-menu-cover`,
        );
        await menuCover
          .getByRole('menuitem', { name: 'Riempi riquadro', exact: true })
          .click();
        await expectTileFit(remoteTile, 'cover', `theme-${theme}-cover`);

        if (theme !== THEMES[THEMES.length - 1]) {
          await openTileContextMenu(remoteTile, mobile);
          const menuContain = await expectMenuVisibleAboveVideo(
            stage,
            remoteTile,
            `theme-${theme}-menu-contain`,
          );
          await menuContain
            .getByRole('menuitem', { name: 'Adatta al riquadro', exact: true })
            .click();
          await expectTileFit(
            remoteTile,
            'contain',
            `theme-${theme}-recontain`,
          );
        }
      }

      await hangUpAll([alice, bob]);
      await expectNoAlertsOrConsoleErrors(
        [alice, bob],
        'S5-Participant-Video-Fit',
      );
    } finally {
      await closePersonas(alice, bob);
    }
  });
});
