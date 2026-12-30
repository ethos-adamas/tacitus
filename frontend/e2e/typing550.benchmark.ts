import { expect, test, type Browser, type Page } from '@playwright/test';
import { cpus, availableParallelism, platform, arch, loadavg } from 'node:os';
import { writeFile } from 'node:fs/promises';
import { composer, format, register, startChat } from './input550-user.js';

test.use({
  viewport: { width: 1440, height: 900 },
  locale: 'it-IT',
  colorScheme: 'light',
  trace: 'off',
  video: 'off',
  screenshot: 'off',
});

const historySize = 180;
const repeats = 3;
const delay = 16;
const draft =
  'ci vediamo alle sei alla fermata del tram per andare a cena insieme?';
const cpuRate = Number(process.env.TACITUS_CPU_RATE ?? 1);
const contacts = Number(process.env.TACITUS_CONTACTS ?? 1);
if (!Number.isFinite(cpuRate) || cpuRate < 1)
  throw new Error('TACITUS_CPU_RATE deve essere almeno 1.');
if (!Number.isInteger(contacts) || contacts < 1)
  throw new Error('TACITUS_CONTACTS deve essere un intero positivo.');
const messages = [
  'Ciao, ci vediamo al solito posto questo venerdì?',
  'Ho appena controllato i treni. Il primo parte alle 8:30 e arriva a Firenze alle 10:15. Fammi sapere se preferisci quello successivo.',
  'Sì, perfetto 👍',
  'Porto anche le mappe del sentiero e qualcosa da mangiare per la pausa pranzo.',
  'Ottimo. Possiamo partire dopo colazione, così abbiamo il tempo per fare una passeggiata.',
  'Ci aggiorniamo domani!',
];

const populate = async (page: Page, friend: Page) => {
  for (let i = 0; i < historySize; i++) {
    const [sender, recipient] = i % 2 ? [friend, page] : [page, friend];
    const message = i + 1 + '. ' + messages[i % messages.length];
    await composer(sender).fill(message);
    await composer(sender).press('Enter');
    await expect(
      recipient.getByRole('article').getByText(message, { exact: true }),
    ).toBeVisible();
  }
  await page.bringToFront();
};

const addContacts = async (page: Page, browser: Browser) => {
  await page.getByRole('button', { name: 'Impostazioni', exact: true }).click();
  await page
    .getByRole('checkbox', { name: 'Anteprima ultimo messaggio' })
    .check();
  await page.keyboard.press('Escape');
  for (let i = 1; i < contacts; i++) {
    const friend = await startChat(page, browser, 'collega_' + i);
    try {
      const message =
        'Appuntamento ' + i + ' confermato, ci vediamo al solito posto.';
      await composer(friend).fill(message);
      await composer(friend).press('Enter');
      await expect(
        page.getByRole('article').getByText(message, { exact: true }),
      ).toBeVisible();
    } finally {
      await friend.close();
    }
  }
  await page
    .getByRole('complementary')
    .getByRole('button', { name: /^amica,/ })
    .click();
  await expect(
    page.getByRole('heading', { name: 'amica', exact: true }),
  ).toBeVisible();
};

const percentile = (values: number[], p: number) => {
  const sorted = [...values].sort((a, b) => a - b);
  return Number(sorted[Math.ceil(values.length * p) - 1].toFixed(2));
};
const stats = (values: number[]) => ({
  n: values.length,
  p50: percentile(values, 0.5),
  p95: percentile(values, 0.95),
  max: percentile(values, 1),
});

const sample = async (page: Page, text: string, prefix: string) => {
  const input = composer(page);
  await input.fill(prefix);
  await input.focus();
  if (prefix) await page.keyboard.press('Control+End');
  await expect(format(page)).toBeHidden();

  // Use browser timestamps. A second frame bounds presentation of the preceding frame.
  const recorder = await input.evaluateHandle(target => {
    const keys: number[] = [];
    const inputs: number[] = [];
    const paints: number[] = [];
    const handlers: number[] = [];
    const frames: number[] = [];
    const longTasks: number[] = [];
    const timedKeys = new Map<number, number>();
    const tasks = new PerformanceObserver(entries => {
      for (const entry of entries.getEntries()) longTasks.push(entry.duration);
    });
    tasks.observe({ type: 'longtask' });
    const events = new PerformanceObserver(entries => {
      // A late event from the previous draft must not count towards this sample.
      for (const entry of entries.getEntriesByName('keydown')) {
        const index = keys.findIndex(
          start => Math.abs(start - entry.startTime) < 1,
        );
        if (index >= 0) timedKeys.set(index, entry.duration);
      }
    });
    events.observe({
      type: 'event',
      durationThreshold: 16,
    } as PerformanceObserverInit);
    let previous = 0;
    let frameId = 0;
    const frame = () => {
      const now = performance.now();
      if (previous) frames.push(now - previous);
      previous = now;
      frameId = requestAnimationFrame(frame);
    };
    frameId = requestAnimationFrame(frame);
    const onKey = (event: Event) => {
      keys.push(event.timeStamp);
    };
    const onInput = () => {
      const i = inputs.length;
      inputs.push(performance.now() - keys[i]);
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          paints[i] = performance.now() - keys[i];
        }),
      );
    };
    const afterInput = () => {
      handlers.push(performance.now() - keys[handlers.length]);
    };
    target.addEventListener('keydown', onKey, true);
    target.addEventListener('input', onInput, true);
    window.addEventListener('input', afterInput);
    return async () => {
      await new Promise(resolve =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      );
      cancelAnimationFrame(frameId);
      tasks.disconnect();
      events.disconnect();
      target.removeEventListener('keydown', onKey, true);
      target.removeEventListener('input', onInput, true);
      window.removeEventListener('input', afterInput);
      return {
        keys,
        inputs,
        paints,
        handlers,
        frames,
        longTasks,
        eventTimings: [...timedKeys.values()],
      };
    };
  });
  await page.keyboard.type(text, { delay });
  const { keys, inputs, paints, handlers, frames, longTasks, eventTimings } =
    await recorder.evaluate(stop => stop());
  await recorder.dispose();
  await expect(input).toHaveValue(prefix + text);
  for (const values of [keys, inputs, paints, handlers]) {
    expect(values).toHaveLength(text.length);
    expect(values.every(Number.isFinite)).toBeTruthy();
  }

  const selection = await input.evaluateHandle(target => {
    let start = 0;
    target.addEventListener(
      'keydown',
      event => {
        if ((event as KeyboardEvent).key === 'a') start = event.timeStamp;
      },
      { capture: true, signal: AbortSignal.timeout(1000) },
    );
    return async () => {
      await new Promise(resolve =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      );
      return performance.now() - start;
    };
  });
  await page.keyboard.press('Control+a');
  await expect(format(page)).toBeVisible();
  const selectionMs = await selection.evaluate(finish => finish());
  await selection.dispose();
  await page.keyboard.press('Backspace');
  await expect(input).toHaveValue('');
  return {
    keyToInput: stats(inputs),
    keyToHandlersEnd: stats(handlers),
    keyToPaintUpperBound: stats(paints),
    keyInterval: stats(keys.slice(1).map((key, i) => key - keys[i])),
    frames: stats(frames),
    longTasks,
    blockedMs: longTasks.reduce((sum, duration) => sum + duration - 50, 0),
    slowFrames: frames.filter(frame => frame > 50).length,
    selectionMs,
    eventTimingAbove16ms: eventTimings.length ? stats(eventTimings) : null,
  };
};

const benchmark = async (page: Page, prefix = '') => {
  await page.bringToFront();
  const session = await page.context().newCDPSession(page);
  await session.send('Emulation.setCPUThrottlingRate', { rate: cpuRate });
  try {
    await sample(page, draft.slice(0, 25), prefix);
    const runs: Awaited<ReturnType<typeof sample>>[] = [];
    for (let i = 0; i < repeats; i++)
      runs.push(await sample(page, draft, prefix));
    const median = (get: (run: (typeof runs)[number]) => number) =>
      percentile(runs.map(get), 0.5);
    return {
      prefixLength: prefix.length,
      median: {
        inputP95: median(run => run.keyToInput.p95),
        handlersP95: median(run => run.keyToHandlersEnd.p95),
        paintP95: median(run => run.keyToPaintUpperBound.p95),
        frameP95: median(run => run.frames.p95),
        longTaskCount: median(run => run.longTasks.length),
        blockedMs: median(run => run.blockedMs),
        selectionMs: median(run => run.selectionMs),
      },
      runs,
    };
  } finally {
    await session.send('Emulation.setCPUThrottlingRate', { rate: 1 });
    await session.detach();
  }
};

test('la digitazione resta fluida anche con una conversazione lunga', async ({
  browser,
  page,
}, info) => {
  test.setTimeout(300_000);
  // Given two online participants and an empty conversation
  await register(page, 'scrivente');
  const friend = await startChat(page, browser);
  try {
    const environment = {
      timestamp: new Date().toISOString(),
      browser: browser.version(),
      os: platform(),
      architecture: arch(),
      cpu: cpus()[0].model,
      cores: availableParallelism(),
      cpuRate,
      viewport: page.viewportSize(),
      load: loadavg(),
      delay,
      repeats,
      historySize,
      contacts,
      chars: draft.length,
      warmup: 25,
    };
    // When the same user types the same draft before and after the conversation
    const empty = await benchmark(page);
    await populate(page, friend);
    const populated = await benchmark(page);
    const scenarios = { empty, populated } as Record<string, typeof empty>;
    if (contacts > 1) {
      await addContacts(page, browser);
      const paragraph = messages.join('\n') + '\n';
      const limit = await composer(page).evaluate(
        (box: HTMLTextAreaElement) => box.maxLength,
      );
      const longDraft = paragraph
        .repeat(Math.ceil(limit / paragraph.length))
        .slice(0, limit - draft.length - 1);
      scenarios.preview = await benchmark(page);
      scenarios.multiline = await benchmark(page, paragraph);
      scenarios.nearLimit = await benchmark(page, longDraft);

      await page
        .getByRole('button', { name: 'Impostazioni', exact: true })
        .click();
      await page.getByRole('checkbox', { name: 'Ultra Privacy' }).check();
      await expect(
        page.getByRole('checkbox', { name: 'Anteprima ultimo messaggio' }),
      ).toBeChecked();
      await page.keyboard.press('Escape');
      scenarios.privacyNearLimit = await benchmark(page, longDraft);
    }
    const result = JSON.stringify(
      { environment: { ...environment, endLoad: loadavg() }, ...scenarios },
      null,
      2,
    );
    await writeFile(
      process.env.TACITUS_METRICS ?? info.outputPath('typing.json'),
      result,
    );
    await info.attach('typing.json', {
      body: result,
      contentType: 'application/json',
    });
    console.table(
      Object.fromEntries(
        Object.entries(scenarios).map(([name, scenario]) => [
          name,
          scenario.median,
        ]),
      ),
    );

    // Then input handlers fit in a 60 Hz frame and the paint proxy allows four frames of CI scheduling jitter.
    for (const [label, { median }] of Object.entries(scenarios)) {
      expect.soft(median.handlersP95, label).toBeLessThan(17);
      expect.soft(median.paintP95, label).toBeLessThan(67);
      expect.soft(median.selectionMs, label).toBeLessThan(150);
      expect.soft(median.blockedMs, label).toBeLessThan(50);
    }
    expect(populated.median.paintP95 - empty.median.paintP95).toBeLessThan(17);
  } finally {
    await friend.close();
  }
});
