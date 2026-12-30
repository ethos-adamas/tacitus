import type { Page } from '@playwright/test';

export type VideoSample = {
  source: string;
  ssrc: number;
  frames: number;
  bytes: number;
  width: number;
  height: number;
  stamp: number;
  freezes: number;
  dropped: number;
  encodeSeconds: number;
};
type Capture = {
  source: string;
  width: number;
  height: number;
  fps: number;
};
type Probe = {
  read: (direction: string) => Promise<VideoSample[]>;
  capture: () => Capture[];
  tasks: PerformanceEntry[];
};
export type MeteredWindow = Window & { callProbe: Probe };

// Observe browser-owned RTC objects only. Keep the actual screen capture and codec pipeline.
export const instrument = async (page: Page) => {
  await page.addInitScript(() => {
    const pcs = new Set<RTCPeerConnection>();
    window.RTCPeerConnection = new Proxy(window.RTCPeerConnection, {
      construct(target, args) {
        const pc = new target(...args);
        pcs.add(pc);
        return pc;
      },
    });
    let screen = '';
    const devices = navigator.mediaDevices;
    const capture = devices.getDisplayMedia.bind(devices);
    devices.getDisplayMedia = async (options = {}) => {
      // The headless display defaults to 320x240. Fill in missing preferences only.
      const constraints =
        typeof options.video === 'object' ? options.video : {};
      const stream = await capture({
        ...options,
        video: { width: 1920, height: 1080, ...constraints },
      });
      screen = stream.getVideoTracks()[0].id;
      return stream;
    };
    const tasks: PerformanceEntry[] = [];
    new PerformanceObserver(entries =>
      tasks.push(...entries.getEntries()),
    ).observe({ type: 'longtask' });
    const read = async (direction: string) => {
      const samples: VideoSample[] = [];
      for (const pc of pcs) {
        if (pc.connectionState !== 'connected') continue;
        const stats = await pc.getStats();
        stats.forEach(s => {
          if (s.type !== direction || s.kind !== 'video' || !s.frameWidth)
            return;
          const source = stats.get(s.mediaSourceId);
          samples.push({
            source: source?.trackIdentifier === screen ? 'screen' : 'camera',
            ssrc: s.ssrc,
            stamp: s.timestamp,
            frames: s.framesEncoded ?? s.framesDecoded,
            bytes: s.bytesSent ?? s.bytesReceived,
            width: s.frameWidth,
            height: s.frameHeight,
            dropped: s.framesDropped ?? 0,
            freezes: s.freezeCount ?? 0,
            encodeSeconds: s.totalEncodeTime ?? 0,
          });
        });
      }
      return samples;
    };
    const inputs = () =>
      [...pcs].flatMap(pc =>
        pc.getSenders().flatMap(({ track }) => {
          if (!track || track.kind !== 'video' || track.readyState !== 'live')
            return [];
          const { width, height, frameRate } = track.getSettings();
          if (!width || !height || !frameRate)
            throw Error('Missing browser track settings');
          return [
            {
              source: track.id === screen ? 'screen' : 'camera',
              width,
              height,
              fps: frameRate,
            },
          ];
        }),
      );
    (window as unknown as MeteredWindow).callProbe = {
      tasks,
      read,
      capture: inputs,
    };
  });
};

export const rtc = (page: Page, direction: 'outbound-rtp' | 'inbound-rtp') =>
  page.evaluate(
    kind => (window as unknown as MeteredWindow).callProbe.read(kind),
    direction,
  );

export const sampleFlows = (mobile: Page, desktop: Page) =>
  Promise.all([rtc(mobile, 'outbound-rtp'), rtc(desktop, 'inbound-rtp')]);

export const captureProfile = (page: Page) =>
  page.evaluate(() => (window as unknown as MeteredWindow).callProbe.capture());
