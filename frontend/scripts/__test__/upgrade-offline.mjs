// Run after a production build. Set TACITUS_PREVIOUS_DIST to exercise a previous release.
import { cp, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { test } from 'node:test';
import { preview } from 'vite';
import { chromium, expect } from '@playwright/test';

const origin = 'http://127.0.0.1:4189';
const backend = 'http://127.0.0.1:3189';
const open = async context => {
  const page = await context.newPage();
  await page.goto(origin);
  return page;
};
const entry = page => page.locator('script[type="module"][src]');
const waitForInstalledBuild = async (page, buildId) => {
  // The old worker can already be ready while the new shell is still downloading.
  await expect
    .poll(
      () =>
        page.evaluate(async () => {
          const worker = (await navigator.serviceWorker.getRegistration())
            ?.active;
          if (
            worker?.state !== 'activated' ||
            navigator.serviceWorker.controller !== worker
          )
            return [];
          return (await caches.keys()).filter(key =>
            key.startsWith('tacitus-shell-'),
          );
        }),
      { timeout: 20_000 },
    )
    .toEqual([`tacitus-shell-${buildId}`]);
};
const create = async (context, name) => {
  const page = await open(context);
  await page.getByLabel('Nickname', { exact: true }).fill(name);
  await page.getByRole('button', { name: 'Crea identità' }).click();
  await expect(page.locator('footer.local-identity')).toHaveAttribute(
    'data-connection',
    'online',
    { timeout: 15000 },
  );
  const id = await readId(page);
  return { context, page, id };
};
const readId = async page => {
  await page
    .getByRole('button', { name: 'Condividi il tuo contatto', exact: true })
    .click();
  const value = await page.getByRole('dialog').getByRole('code').innerText();
  await page.keyboard.press('Escape');
  return value;
};
const add = async (page, id) => {
  await page.locator('.panel-title .add').click();
  await page.getByRole('textbox', { name: 'Tacitus ID', exact: true }).fill(id);
  await page.getByRole('button', { name: 'Aggiungi', exact: true }).click();
};
const enter = async (page, name) =>
  page
    .locator('#conversation-list')
    .getByRole('button', { name: new RegExp('^' + name + ',') })
    .click();
const send = async (page, text) => {
  const input = page.locator('.conversation-composer textarea:visible');
  await input.fill(text);
  await input.press('Enter');
};
const sent = async (page, text) =>
  expect(
    page.locator('.messages').getByText(text, { exact: true }),
  ).toBeVisible({ timeout: 20000 });

test(
  'aggiornamento, riapertura senza rete e recupero dei messaggi in uscita',
  { timeout: 110000 },
  async t => {
    // Given two identities with existing local data on the same origin
    const dir = await mkdtemp(join(tmpdir(), 'tacitus-upgrade-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const dist = resolve('dist');
    await cp(resolve(process.env.TACITUS_PREVIOUS_DIST || dist), dir, {
      recursive: true,
    });
    const relay = spawn(
      process.env.TACITUS_BACKEND ?? '../target/debug/tacitus-backend',
      [],
      {
        env: {
          ...process.env,
          PUBLIC_ORIGINS: origin,
          BIND_ADDRESS: '127.0.0.1:3189',
          METRICS_LISTEN_ADDR: '',
          DATABASE_PATH: '',
        },
        stdio: 'inherit',
      },
    );
    t.after(() => {
      relay.kill();
    });
    const server = await preview({
      configFile: false,
      build: { outDir: dir },
      preview: {
        host: '127.0.0.1',
        strictPort: true,
        port: 4189,
        proxy: {
          '/ws': { target: backend, ws: true },
          '/api': { target: backend },
        },
      },
    });
    t.after(() => server.close());
    const profile = await mkdtemp(join(tmpdir(), 'tacitus-profile-'));
    const launch = offline =>
      chromium.launchPersistentContext(profile, {
        offline,
        args: [
          '--use-fake-ui-for-media-stream',
          '--use-fake-device-for-media-stream',
        ],
      });
    let context = await launch(false);
    t.after(async () => {
      await context.close();
      await rm(profile, { recursive: true, force: true });
    });
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const alice = await create(context, 'alice');
    const bob = await create(await browser.newContext(), 'bob');
    await add(alice.page, bob.id);
    await add(bob.page, alice.id);
    await expect(
      alice.page.getByRole('button', { name: /^bob, Online/ }),
    ).toBeVisible({ timeout: 15000 });
    await enter(alice.page, 'bob');
    await enter(bob.page, 'alice');
    await send(alice.page, 'prima della nuova versione');
    await sent(bob.page, 'prima della nuova versione');
    const original = Buffer.from(
      'Documento di prova della versione precedente',
    );
    const saved = page =>
      page.getByRole('button', { name: /^Messaggi salvati/ }).click();
    await saved(alice.page);
    await alice.page.getByLabel('Scegli file', { exact: true }).setInputFiles({
      name: 'archivio.txt',
      mimeType: 'text/plain',
      buffer: original,
    });
    await expect(alice.page.locator('.messages')).toContainText('archivio.txt');
    await alice.page.waitForTimeout(500);
    await alice.page.close();

    // When the new version is installed and the last open window is closed
    await cp(dist, dir, { recursive: true });
    const { buildId } = JSON.parse(
      await readFile(join(dist, 'version.json'), 'utf8'),
    );
    const online = await open(alice.context);
    await expect(online.locator('footer.local-identity')).toHaveAttribute(
      'data-connection',
      'online',
      { timeout: 15000 },
    );
    expect(await readId(online)).toBe(alice.id);
    await waitForInstalledBuild(online, buildId);
    const installedEntry = await entry(online).getAttribute('src');
    expect(installedEntry).toMatch(/^\/assets\/.+\.js$/);
    // Restart the entire browser process. Only this profile survives.
    await context.close();
    context = await launch(true);
    const offline = await open(context);
    expect(await offline.evaluate(() => navigator.onLine)).toBe(false);
    await expect(entry(offline)).toHaveAttribute('src', installedEntry);
    await waitForInstalledBuild(offline, buildId);

    // Then existing contacts and encrypted history can still be read and searched
    await saved(offline);
    const download = offline.waitForEvent('download');
    await offline.getByRole('button', { name: 'Scarica archivio.txt' }).click();
    const file = await download;
    const chunks = [];
    for await (const part of await file.createReadStream()) chunks.push(part);
    expect(Buffer.concat(chunks).equals(original)).toBe(true);
    await enter(offline, 'bob');
    await sent(offline, 'prima della nuova versione');
    await offline
      .getByLabel('Cerca nella conversazione', { exact: true })
      .click();
    await offline.keyboard.type('versione');
    await expect(offline.locator('.messages mark').first()).toBeVisible();
    await offline.keyboard.press('Escape');
    await send(offline, 'scritto senza rete');
    const mic = offline.getByRole('button', {
      name: 'Registra messaggio vocale',
      exact: true,
    });
    await mic.press('Enter');
    const recorder = offline.locator('.voice-recorder-bar[data-locked="true"]');
    await expect(recorder).toBeVisible();
    await expect(recorder.locator('.voice-recorder-timer')).not.toHaveText(
      '0:00',
    );
    await recorder
      .getByRole('button', { name: 'Invia messaggio vocale', exact: true })
      .click();
    await expect(recorder).toHaveCount(0);
    await expect(
      offline.getByText('Vocale salvato sul dispositivo.', { exact: false }),
    ).toBeVisible();
    await context.close();
    context = await launch(true);
    const restored = await open(context);
    expect(await restored.evaluate(() => navigator.onLine)).toBe(false);
    await expect(entry(restored)).toHaveAttribute('src', installedEntry);
    await waitForInstalledBuild(restored, buildId);
    await enter(restored, 'bob');
    await sent(restored, 'scritto senza rete');
    await context.setOffline(false);
    await sent(bob.page, 'scritto senza rete');
    await expect(bob.page.locator('.voice-player.incoming')).toHaveCount(1, {
      timeout: 20000,
    });
    await expect(restored.locator('.voice-player.outgoing')).toHaveCount(1, {
      timeout: 20000,
    });
    expect(await readId(restored)).toBe(alice.id);
  },
);
