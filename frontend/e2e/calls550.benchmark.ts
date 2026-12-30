import {
  sampleFlows,
  instrument,
  captureProfile,
  type MeteredWindow,
  type VideoSample,
} from './callProbe550.js';
import { test, expect, type Browser, type Page } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { button, region, mediaArgs, videoCall } from './callSession550.js';
test.use({ launchOptions: { args: mediaArgs } });
test.describe.configure({ timeout: 65_000 });
const measureCall = async (browser: Browser, mobile: Page, desktop: Page) => {
  const target = await mobile.context().newCDPSession(mobile);
  const process = await browser.newBrowserCDPSession();
  await target.send('Performance.enable');
  const load = async () => {
    const [{ metrics }, { processInfo }] = await Promise.all([
      target.send('Performance.getMetrics'),
      process.send('SystemInfo.getProcessInfo'),
    ]);
    const metric = (name: string) => metrics.find(m => m.name === name)!.value;
    return {
      stamp: metric('Timestamp'),
      main: metric('TaskDuration'),
      script: metric('ScriptDuration'),
      cpu: processInfo.reduce((seconds, item) => seconds + item.cpuTime, 0),
    };
  };
  await expect
    .poll(async () => (await sampleFlows(mobile, desktop)).map(v => v.length), {
      timeout: 15_000,
    })
    .toEqual([2, 2]);
  await mobile.waitForTimeout(4_000); // Allow the codecs to converge before timing.
  const capture = await captureProfile(mobile);
  const start = await load();
  const started = await mobile.evaluate(() => performance.now());
  const samples = [await sampleFlows(mobile, desktop)];
  const latency: number[] = [];
  const t0 = performance.now();
  for (let i = 0; i < 10; i++) {
    await mobile.waitForTimeout(
      Math.max(0, t0 + i * 1_000 + 400 - performance.now()),
    );
    const toggle = ['Disattiva microfono', 'Attiva microfono'];
    const before = performance.now();
    await button(mobile, toggle[i % 2]).tap();
    await button(mobile, toggle[(i + 1) % 2]).waitFor();
    await mobile.evaluate(
      () =>
        new Promise(resolve =>
          requestAnimationFrame(() => requestAnimationFrame(resolve)),
        ),
    );
    latency.push(performance.now() - before);
    await mobile.waitForTimeout(
      Math.max(0, t0 + (i + 1) * 1_000 - performance.now()),
    );
    samples.push(await sampleFlows(mobile, desktop));
  }
  const end = await load();
  const tasks = await mobile.evaluate(
    stamp =>
      (window as unknown as MeteredWindow).callProbe.tasks
        .filter(task => task.startTime >= stamp)
        .map(task => task.duration),
    started,
  );
  await target.detach();
  await process.detach();
  const duration = end.stamp - start.stamp;
  const videos = samples[0][0].map(first => {
    const flow = (direction: number) =>
      samples.map(sample => {
        const video = sample[direction].find(r => r.ssrc === first.ssrc);
        if (!video) throw Error('A video flow disappeared during the call');
        return video;
      });
    const sent = flow(0);
    const received = flow(1);
    const rates = (sequence: VideoSample[]) => {
      const first = sequence[0];
      const last = sequence[sequence.length - 1];
      const dt = (last.stamp - first.stamp) / 1_000;
      let megapixels = 0;
      const frameCounts = sequence.slice(1).map((v, i) => {
        const frames = v.frames - sequence[i].frames;
        megapixels += (frames * v.width * v.height) / 1e6;
        return frames;
      });
      return {
        width: last.width,
        height: last.height,
        fps: (last.frames - first.frames) / dt,
        kbps: (8 * (last.bytes - first.bytes)) / dt / 1_000,
        mpxPerSec: megapixels / dt,
        minFramesPerInterval: Math.min(...frameCounts),
        freezes: last.freezes - first.freezes,
        dropped: last.dropped - first.dropped,
        encoderMsPerSecond:
          ((last.encodeSeconds - first.encodeSeconds) * 1_000) / dt,
      };
    };
    return {
      source: first.source,
      sender: rates(sent),
      receiver: rates(received),
    };
  });
  const report = {
    chromium: browser.version(),
    duration,
    videos,
    capture,
    configuredMpxPerSec: capture.reduce(
      (sum, v) => sum + (v.width * v.height * v.fps) / 1e6,
      0,
    ),
    sentMpxPerSec: videos.reduce(
      (sum, video) => sum + video.sender.mpxPerSec,
      0,
    ),
    browserCpuPercentOneCore: ((end.cpu - start.cpu) / duration) * 100,
    mobileBusyPercent: ((end.main - start.main) / duration) * 100,
    mobileScriptPercent: ((end.script - start.script) / duration) * 100,
    longTasksMs: tasks,
    commandLatencyMs: latency,
    commandP90Ms: [...latency].sort((a, b) => a - b)[8],
  };
  const payload = JSON.stringify(report, null, 2);
  await test
    .info()
    .attach('webrtc.json', { body: payload, contentType: 'application/json' });
  return { report, samples };
};

test('#14 · video e schermo restano fluidi con un carico video limitato', async ({
  browser,
}) => {
  // Given two connected peers and synthetic Chromium sources capable of 30 fps.
  await videoCall(
    browser,
    async (mobile, desktop) => {
      // When the mobile participant shares the display and repeatedly mutes/unmutes.
      await expect
        .poll(async () => (await captureProfile(mobile)).length)
        .toBe(1);
      const before = await captureProfile(mobile);
      await button(mobile, 'Condividi schermo').tap();
      await button(mobile, 'Interrompi condivisione schermo').waitFor();
      const { report, samples } = await measureCall(browser, mobile, desktop);
      const data = JSON.stringify({ ...report, samples }, null, 2);
      await writeFile(test.info().outputPath('webrtc.json'), data);
      console.table({
        webRTC: {
          configuredMpxPerSec: report.configuredMpxPerSec,
          sentMpxPerSec: report.sentMpxPerSec,
          browserCpuPercentOneCore: report.browserCpuPercentOneCore,
          mobileBusyPercent: report.mobileBusyPercent,
          commandP90Ms: report.commandP90Ms,
        },
      });
      if (process.env.CALL_METRICS) {
        await mkdir(process.env.CALL_METRICS, { recursive: true });
        const name = `calls-${process.env.CALL_RUN ?? 'run'}-${test.info().repeatEachIndex}.json`;
        await writeFile(join(process.env.CALL_METRICS, name), data);
      }
      await expect(region(desktop).locator('video')).toHaveCount(3);
      await button(mobile, 'Interrompi condivisione schermo').tap();
      await button(mobile, 'Condividi schermo').waitFor();
      await expect(region(desktop).locator('video')).toHaveCount(2, {
        timeout: 10_000,
      });
      await expect
        .poll(() => captureProfile(mobile), { timeout: 10_000 })
        .toEqual(before);
      // Then both sources actually reached the other peer and controls stayed responsive.
      expect(report.videos.map(v => v.source).sort()).toEqual([
        'camera',
        'screen',
      ]);
      expect(report.capture.map(v => v.source).sort()).toEqual([
        'camera',
        'screen',
      ]);
      for (const { receiver, source } of report.videos) {
        expect(receiver.minFramesPerInterval).toBeGreaterThan(0);
        expect(receiver.fps).toBeGreaterThan(5);
        expect(receiver.kbps).toBeGreaterThan(0);
        expect(receiver.height).toBeGreaterThanOrEqual(
          source === 'screen' ? 360 : 144,
        );
      }
      expect(report.commandP90Ms).toBeLessThan(500);
      // Raw 720p + 1080p at 30 fps is ~90 MP/s. Reserve a third of that budget.
      expect(report.configuredMpxPerSec).toBeLessThan(60);
      expect(report.sentMpxPerSec).toBeLessThan(60);
    },
    async (...pages) => {
      await Promise.all(pages.map(instrument));
    },
  );
});
