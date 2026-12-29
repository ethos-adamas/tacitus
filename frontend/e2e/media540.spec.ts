import { randomUUID } from 'node:crypto';
import { expect, test as base, type Page } from '@playwright/test';

const test = base.extend<{ receiver: Page }>({
  receiver: async ({ browser }, provide) => {
    const receiver = await browser.newPage();
    try {
      await provide(receiver);
    } finally {
      await receiver.close();
    }
  },
});

const button = (page: Page, name: RegExp) => page.getByRole('button', { name });
const identity = async (page: Page) => {
  const name = 'media_' + randomUUID().slice(0, 8);
  await page.goto('/');
  await page.getByRole('textbox', { name: /nickname/i }).fill(name);
  await button(page, /^Crea identità$/i).click();
  await expect(button(page, /Messaggi salvati/i)).toBeVisible();
  return name;
};

const access = async (page: Page) => {
  const name = await identity(page);
  await button(page, /^Impostazioni$/i).click();
  const id = await page.getByRole('dialog').getByRole('code').innerText();
  await page.keyboard.press('Escape');
  return { name, id };
};

const connect = async (page: Page, id: string) => {
  await button(page, /^Aggiungi contatto$/i)
    .first()
    .click();
  await page.getByRole('textbox', { name: /Tacitus ID/i }).fill(id);
  await button(page, /^Aggiungi$/i).click();
};

const chat = async (page: Page, name: string) => {
  await button(page, new RegExp(name, 'i')).first().click();
  await expect(page.getByRole('textbox', { name: 'Messaggio' })).toBeVisible();
};

const pair = async (sender: Page, receiver: Page) => {
  const [a, b] = await Promise.all([access(sender), access(receiver)]);
  await connect(sender, b.id);
  await connect(receiver, a.id);
  await Promise.all([chat(sender, b.name), chat(receiver, a.name)]);
};

type Upload = { name: string; mimeType: string; buffer: Buffer };
const samplePhoto = async (blank: Page): Promise<Upload> => {
  const png = await blank.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 96;
    const paint = canvas.getContext('2d')!;
    paint.fillStyle = '#0086cb';
    paint.fillRect(0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/png').split(',')[1]!;
  });
  return {
    name: 'colore.png',
    mimeType: 'image/png',
    buffer: Buffer.from(png, 'base64'),
  };
};

const sampleVideo = async (blank: Page, hue = 0): Promise<Upload> => {
  // Synthetic media produced on a blank page before visiting the app.
  const bytes = await blank.evaluate(async start => {
    const canvas = document.createElement('canvas');
    canvas.width = 224;
    canvas.height = 144;
    const paint = canvas.getContext('2d')!;
    const stream = canvas.captureStream(12);
    const recorder = new MediaRecorder(stream, {
      mimeType: 'video/webm;codecs=vp8',
    });
    const clips: Blob[] = [];
    recorder.ondataavailable = ({ data }) => clips.push(data);
    const finished = new Promise<void>(resolve => {
      recorder.onstop = () => resolve();
    });
    recorder.start();
    for (let frame = 0; frame < 32; frame++) {
      paint.fillStyle = `hsl(${start + frame * 11}deg 90% 50%)`;
      paint.fillRect(0, 0, canvas.width, canvas.height);
      await new Promise(resolve => setTimeout(resolve, 85));
    }
    recorder.stop();
    await finished;
    stream.getTracks().forEach(track => track.stop());
    return Array.from(new Uint8Array(await new Blob(clips).arrayBuffer()));
  }, hue);
  return {
    name: 'colore.webm',
    mimeType: 'video/webm',
    buffer: Buffer.from(bytes),
  };
};

const menu = async (page: Page, name: RegExp) => {
  await button(page, /^Allega$/).click();
  const selecting = page.waitForEvent('filechooser');
  await page.getByRole('menuitem', { name }).click();
  return selecting;
};

test('02 · un documento di testo arriva senza conferma', async ({
  page,
  receiver,
}) => {
  // Given
  const file = {
    name: 'impegni.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('Riunione alle 19'),
  };
  await pair(page, receiver);
  // When
  const chooser = await menu(page, /allega file/i);
  await chooser.setFiles(file);
  // Then
  await expect(button(receiver, /scarica .*impegni/i)).toBeVisible({
    timeout: 5000,
  });
  await expect(button(receiver, /accetta|autorizza/i)).toHaveCount(0);
});

for (const kind of ['foto', 'video'] as const) {
  test(`02 · ${kind} richiede il consenso al primo invio`, async ({
    page,
    receiver,
  }) => {
    // Given
    const media =
      kind === 'foto' ? await samplePhoto(page) : await sampleVideo(page);
    await pair(page, receiver);
    // When
    const chooser = await menu(
      page,
      kind === 'foto' ? /aggiungi foto/i : /^video$/i,
    );
    await chooser.setFiles(media);
    await button(page, /^Invia/i)
      .first()
      .click({ timeout: 4000 });
    // Then
    const accept = button(receiver, /^accetta/i);
    await expect(accept).toBeVisible({ timeout: 6000 });
    await expect(receiver.getByRole('article').getByRole('img')).toHaveCount(0);
    await expect(button(receiver, /^riproduci video$/i)).toHaveCount(0);
    await accept.click();
    await expect(receiver.getByRole('article')).toBeVisible({ timeout: 6000 });
  });
}
