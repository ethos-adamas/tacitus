import { readTacitusId } from './settingsNavigation.js';
import { randomUUID } from 'node:crypto';
import { crc32 } from 'node:zlib';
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

const saved = async (page: Page) => {
  await identity(page);
  await button(page, /Messaggi salvati/i).click();
  await expect(page.getByRole('textbox', { name: 'Messaggio' })).toBeVisible();
};

const picker = (page: Page) => button(page, /emoji/i).first();
const category = (page: Page, name: RegExp) =>
  page
    .getByRole('dialog', { name: /emoji.*sticker.*gif/i })
    .getByRole('tab', { name });

const expressive = async (page: Page, name: RegExp) => {
  await picker(page).click();
  await category(page, name).click();
};

const sticker = /^(stickers?|adesivi)$/i;
const gif = /^gifs?$/i;
const noDownload = async (page: Page) => {
  const messages = page.getByRole('article');
  await expect(
    messages.getByRole('button', { name: /scarica|download/i }),
  ).toHaveCount(0, { timeout: 2000 });
  await expect(
    messages.getByRole('link', { name: /scarica|download/i }),
  ).toHaveCount(0);
};

const access = async (page: Page) => {
  const name = await identity(page);
  const id = await readTacitusId(page);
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

const sampleClips = async (blank: Page) =>
  Promise.all(
    ['primo', 'secondo', 'terzo'].map(async (name, index) => {
      const video = await sampleVideo(blank, 120 * index);
      return { ...video, name: name + '.webm' };
    }),
  );

const sendThree = async (page: Page, clips: Upload[]) => {
  const chooser = await menu(page, /^video$/i);
  expect(chooser.isMultiple()).toBe(true);
  await chooser.setFiles(clips.slice(0, 2));
  const preview = page.getByRole('dialog');
  await expect(
    preview.getByRole('checkbox', { name: /documento/i }),
  ).toBeVisible();
  const next = page.waitForEvent('filechooser');
  await preview.getByRole('button', { name: /^Aggiungi/i }).click();
  await (await next).setFiles(clips.slice(2));
  await expect(preview).toHaveAccessibleName(/3 video/i);
  await preview.getByRole('button', { name: /^(Invia|Salva)$/i }).click();
};

const checkClips = async (page: Page, count: number) => {
  const messages = page.getByRole('article');
  await expect(messages).toHaveCount(count);
  await expect(
    messages.getByRole('button', { name: /apri video/i }),
  ).toHaveCount(0, { timeout: 2000 });
  for (let i = 0; i < count; i++) {
    const message = messages.nth(i);
    await message.scrollIntoViewIfNeeded();
    const play = message.getByRole('button', { name: /^riproduci video$/i });
    const player = message.getByLabel(/^video$/i);
    await expect(play).toBeVisible({ timeout: 5000 });
    await expect(player).toBeVisible();
    await play.click();
    const box = await player.boundingBox();
    if (!box || box.width < 40 || box.height < 40)
      throw new Error('Il lettore non è visibile');
    // Compare moving pixels in the frame, away from timestamps and playback controls.
    const clip = {
      x: box.x + box.width / 3,
      y: box.y + box.height / 3,
      width: 10,
      height: 10,
    };
    const visibleFrame = async () =>
      (await page.screenshot({ clip })).toString('base64');
    const firstFrame = await visibleFrame();
    await expect.poll(visibleFrame, { timeout: 1800 }).not.toEqual(firstFrame);
    const nextFrame = await visibleFrame();
    await expect.poll(visibleFrame, { timeout: 1800 }).not.toEqual(nextFrame);
    await expect(page.getByRole('dialog')).toHaveCount(0);
  }
  await noDownload(page);
};

// A stored ZIP with local headers and a directory, built only from synthetic images.
const pack = (entries: Upload[]): Upload => {
  const members: Buffer[] = [];
  const directory: Buffer[] = [];
  let offset = 0;
  for (const { name, buffer } of entries) {
    const file = Buffer.from(name);
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(0x21, 12);
    header.writeUInt32LE(crc32(buffer), 14);
    header.writeUInt32LE(buffer.length, 18);
    header.writeUInt32LE(buffer.length, 22);
    header.writeUInt16LE(file.length, 26);
    members.push(header, file, buffer);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50);
    entry.writeUInt16LE(20, 4);
    header.copy(entry, 6, 4);
    entry.writeUInt32LE(offset, 42);
    directory.push(entry, file);
    offset += header.length + file.length + buffer.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(Buffer.concat(directory).length, 12);
  end.writeUInt32LE(offset, 16);
  return {
    name: 'Colori.zip',
    mimeType: 'application/zip',
    buffer: Buffer.concat([...members, ...directory, end]),
  };
};

// Two single-pixel frames alternating cyan and red every 200 ms.
const animated = (): Upload => ({
  name: 'Arcobaleno.gif',
  mimeType: 'image/gif',
  buffer: Buffer.from([
    ...Buffer.from('GIF89a'),
    1,
    0,
    1,
    0,
    128,
    0,
    0,
    0,
    255,
    255,
    255,
    0,
    0,
    33,
    255,
    11,
    ...Buffer.from('NETSCAPE2.0'),
    3,
    1,
    0,
    0,
    0,
    ...[68, 76].flatMap(color => [
      33,
      249,
      4,
      0,
      20,
      0,
      0,
      0,
      44,
      0,
      0,
      0,
      0,
      1,
      0,
      1,
      0,
      0,
      2,
      2,
      color,
      1,
      0,
    ]),
    59,
  ]),
});

test('01 · Emoji, sticker e GIF si scelgono nello stesso pannello', async ({
  page,
}) => {
  // Given
  await saved(page);
  // When
  await picker(page).click();
  // Then
  await expect(category(page, sticker)).toBeVisible({ timeout: 3000 });
  await expect(category(page, /^gifs?$/i)).toBeVisible();
  await expect(category(page, /^emoji$/i)).toBeVisible();
});

test('01 · la ricerca filtra gli adesivi e offre l’importazione di pacchetti', async ({
  page,
}) => {
  // Given
  await saved(page);
  await expressive(page, sticker);
  // When
  const search = page.getByRole('searchbox', { name: /cerca sticker/i });
  await search.fill('Ciao', { timeout: 3000 });
  // Then
  await expect(button(page, /^Invia Ciao/i)).toBeVisible();
  await expect(button(page, /^Invia Grazie/i)).toHaveCount(0);
  await button(page, /^Gestisci pacchetti$/i).click();
  await expect(button(page, /^Importa da file$/i)).toBeVisible();
});

test('01 · la ricerca GIF rimane aperta mentre si riceve uno sticker', async ({
  page,
  receiver,
}) => {
  // Given
  await pair(page, receiver);
  await expressive(receiver, gif);
  const search = receiver.getByRole('searchbox', { name: /cerca GIF/i });
  const expectBothResults = async () => {
    await expect(button(receiver, /^Invia Ciao$/i)).toBeVisible();
    await expect(button(receiver, /^Invia Ciao!$/i)).toBeVisible();
  };
  // Wait for the automatic search as well as the immediate local result.
  const response = receiver.waitForResponse(r =>
    r.url().endsWith('/media/gif/search'),
  );
  await search.fill('Ciao');
  expect((await response).ok()).toBe(true);
  await expectBothResults();
  // When
  await expressive(page, sticker);
  await button(page, /^Invia Ciao/i).click();
  await expect(receiver.getByRole('article').getByRole('img')).toBeVisible({
    timeout: 5000,
  });
  // Then
  await expect(
    receiver.getByRole('tab', { name: /^GIF$/i, selected: true }),
  ).toBeVisible({ timeout: 2000 });
  await expect(search).toHaveValue('Ciao');
  await expectBothResults();
});

test('01 · importa un pacchetto ZIP e invia sticker e GIF al contatto', async ({
  page,
  receiver,
}) => {
  // Given
  const photo = await samplePhoto(page);
  const zip = pack([{ ...photo, name: 'Oceano.png' }, animated()]);
  await pair(page, receiver);
  await expressive(page, sticker);
  await button(page, /^Gestisci pacchetti$/i).click();
  // When
  const importing = page.waitForEvent('filechooser');
  await button(page, /^Importa da file$/i).click();
  await (await importing).setFiles(zip);
  await expect(
    page.getByRole('textbox', { name: /nome pacchetto/i }),
  ).toHaveValue('Colori');
  await button(page, /^Aggiungi$/i).click();
  // Then
  await expect(button(page, /^Colori$/i)).toBeVisible();
  await button(page, /^Invia Oceano$/i).click();
  const messages = receiver.getByRole('article');
  await expect(messages.getByRole('img', { name: sticker })).toBeVisible({
    timeout: 6000,
  });
  await expressive(page, gif);
  await page.getByRole('searchbox', { name: /cerca GIF/i }).fill('Arcobaleno');
  await button(page, /^Invia Arcobaleno$/i).click();
  await expect(messages.getByRole('img', { name: gif })).toBeVisible({
    timeout: 6000,
  });
  await expect(messages).toHaveCount(2);
  await expect(button(receiver, /accetta|autorizza/i)).toHaveCount(0);
  await noDownload(receiver);
});

for (const [label, group] of [
  ['adesivo', sticker],
  ['GIF', gif],
] as const) {
  test(`02 · ${label} visibile al contatto senza approvazione`, async ({
    page,
    receiver,
  }) => {
    // Given
    await pair(page, receiver);
    // When
    await expressive(page, group);
    await button(page, /^Invia Ciao/i).click();
    // Then
    await expect(
      receiver.getByRole('article').getByRole('img', { name: group }),
    ).toBeVisible({ timeout: 5000 });
    await expect(button(receiver, /accetta|autorizza/i)).toHaveCount(0);
    await noDownload(receiver);
  });
}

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
    if (kind === 'video') await checkClips(receiver, 1);
    else
      await expect(
        receiver.getByRole('article').getByRole('img').first(),
      ).toBeVisible();
  });
}

for (const kind of ['foto', 'video'] as const) {
  test(`02 · anche ${kind} come documento richiede il consenso`, async ({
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
      kind === 'video' ? /^video$/i : /allega file/i,
    );
    await chooser.setFiles(media);
    if (kind === 'video') {
      await page.getByRole('checkbox', { name: /documento/i }).check();
      await button(page, /^Invia$/i).click();
    }
    // Then
    const accept = button(receiver, /^accetta/i);
    await expect(accept).toBeVisible({ timeout: 6000 });
    await expect(receiver.getByRole('article').getByRole('img')).toHaveCount(0);
    await expect(button(receiver, /scarica|riproduci video/i)).toHaveCount(0);
    await accept.click();
    await expect(receiver.getByRole('article')).toBeVisible({ timeout: 6000 });
    await expect(button(receiver, /scarica .*colore/i)).toBeVisible({
      timeout: 5000,
    });
  });
}

for (const [label, group] of [
  ['adesivo', sticker],
  ['GIF', gif],
] as const) {
  test(`03 · ${label} in chat senza scheda di download`, async ({ page }) => {
    // Given
    await saved(page);
    // When
    await expressive(page, group);
    await button(page, /^Invia Ciao/i).click();
    // Then
    await expect(
      page.getByRole('article').getByRole('img', { name: group }),
    ).toBeVisible();
    await noDownload(page);
  });
}

test('04 · riproduzione del video direttamente nel messaggio', async ({
  page,
}) => {
  // Given
  const video = await sampleVideo(page);
  await saved(page);
  // When
  const chooser = await menu(page, /^video$/i);
  await chooser.setFiles(video);
  await button(page, /^(Invia|Salva)( video)?$/i)
    .first()
    .click();
  // Then
  await checkClips(page, 1);
});

test('07 · più video da un solo invio, anche aggiunti in anteprima', async ({
  page,
}) => {
  // Given
  const clips = await sampleClips(page);
  await saved(page);
  // When
  await sendThree(page, clips);
  // Then
  await checkClips(page, 3);
});

test('07 · si può inviare il video come documento', async ({ page }) => {
  // Given
  const video = await sampleVideo(page);
  await saved(page);
  const chooser = await menu(page, /^video$/i);
  await chooser.setFiles(video);
  // When
  const option = page.getByRole('checkbox', { name: /documento/i });
  await option.check({ timeout: 3000 });
  await expect(option).toBeChecked();
  await button(page, /^(Invia|Salva)/i)
    .first()
    .click();
  // Then
  await expect(page.getByRole('article')).toContainText(video.name);
});

test('07 · un contatto riceve tre video dopo il consenso e li può riprodurre tutti', async ({
  page,
  receiver,
}) => {
  // Given
  const clips = await sampleClips(page);
  await pair(page, receiver);
  // When
  await sendThree(page, clips);
  // Then
  const accept = button(receiver, /^accetta/i);
  await expect(accept).toBeVisible({ timeout: 6000 });
  await expect(button(receiver, /^riproduci video$/i)).toHaveCount(0);
  await accept.click();
  await checkClips(receiver, 3);
});

test('07 · il comando per rimuovere una clip resta visibile scrivendo la didascalia a 360 × 488', async ({
  page,
}) => {
  // Given
  await page.setViewportSize({ width: 360, height: 760 });
  const clips = await sampleClips(page);
  await saved(page);
  const chooser = await menu(page, /^video$/i);
  await chooser.setFiles(clips.slice(0, 2));
  const preview = page.getByRole('dialog');
  const remove = preview
    .getByRole('button', { name: /rimuovi video/i })
    .first();
  await expect(remove).toBeVisible();
  // When
  const caption = preview.getByRole('textbox', { name: /didascalia/i });
  await caption.click({ timeout: 3500 });
  await page.setViewportSize({ width: 360, height: 488 });
  await page.keyboard.type('I due filmati');
  // Then
  await expect(caption).toBeFocused();
  await expect(remove).toBeInViewport({ ratio: 1, timeout: 2000 });
  await remove.click();
  await expect(preview).toHaveAccessibleName(/^Salva video$/i);
});

const mergeIdentity = async (target: Page, device: Page) => {
  const { id } = await access(target);
  const back = button(device, /torna alle conversazioni/i);
  if (await back.isVisible()) await back.click();
  for (const client of [target, device]) {
    await button(client, /^Impostazioni$/i).click();
    await button(client, /^Dispositivi$/i).click();
  }
  await device.getByRole('tab', { name: /Passa a un altro ID/i }).click();
  await device.getByRole('textbox', { name: /ID da mantenere/i }).fill(id);
  await device
    .getByRole('textbox', { name: /Nome di questo dispositivo/i })
    .fill('Tavoletta');
  await button(device, /^Genera codice$/i).click();
  const code = await device.getByRole('dialog').getByRole('code').innerText();
  await target.getByRole('textbox', { name: /Codice dispositivo/i }).fill(code);
  await button(target, /^Aggiungi dispositivo$/i).click();
  await expect(button(target, /Rimuovi Tavoletta/i)).toBeVisible();
  await button(device, /^Completa unione$/i).click();
  await expect(
    device.getByRole('status').filter({ hasText: /unione completata/i }),
  ).toBeVisible();
};

const expectRecent = async (page: Page, name: string) => {
  await expressive(page, sticker);
  await button(page, /^Recenti$/i).click();
  const panel = page.getByRole('tabpanel', { name: sticker });
  await expect(panel.getByRole('strong').first()).toHaveText('Recenti', {
    timeout: 3000,
  });
  await expect(
    panel.getByRole('button', { name: /^Invia /i }).first(),
  ).toHaveAccessibleName('Invia ' + name);
};

const importPack = async (page: Page, png: Upload, name: string) => {
  await expressive(page, sticker);
  await button(page, /^Gestisci pacchetti$/i).click();
  const importing = page.waitForEvent('filechooser');
  await button(page, /^Importa da file$/i).click();
  await (await importing).setFiles(pack([{ ...png, name: name + '.png' }]));
  await button(page, /^Aggiungi$/i).click();
  await expect(button(page, /^Colori$/i)).toBeVisible({ timeout: 3000 });
};

const openNotes = async (page: Page) => {
  if (!(await page.getByRole('textbox', { name: 'Messaggio' }).isVisible())) {
    await button(page, /Messaggi salvati/i)
      .first()
      .click();
  }
  await expect(page.getByRole('textbox', { name: 'Messaggio' })).toBeVisible();
};

for (const restart of [false, true]) {
  const stage = restart ? 'dopo la riapertura' : 'subito dopo l’unione';
  test(`01 · con una nuova identità, nuovi pacchetti e recenti ${stage}`, async ({
    page,
    receiver,
  }) => {
    // Given
    const png = await samplePhoto(page);
    await saved(page);
    await expressive(page, sticker);
    await button(page, /^Invia Ciao$/i).click();
    const messages = page.getByRole('article');
    await expect(messages.getByRole('img', { name: sticker })).toBeVisible();
    // When
    await mergeIdentity(receiver, page);
    if (restart) await page.reload();
    await openNotes(page);
    await expect(messages).toHaveCount(1);
    await importPack(page, png, 'Oceano');
    // Then
    await button(page, /^Invia Oceano$/i).click();
    await expect(messages).toHaveCount(2);
    await expectRecent(page, 'Oceano');
  });
}

test('01 · i recenti restano aggiornabili dopo un cambio di identità con un pacchetto già importato', async ({
  page,
  receiver,
}) => {
  // Given
  const png = await samplePhoto(page);
  await saved(page);
  await importPack(page, png, 'Mare');
  await page.keyboard.press('Escape');
  // When
  await mergeIdentity(receiver, page);
  await openNotes(page);
  await expressive(page, sticker);
  await button(page, /^Invia Forza!/i).click();
  await expect(
    page.getByRole('article').getByRole('img', { name: sticker }),
  ).toBeVisible();
  // Then
  await expectRecent(page, 'Forza!');
  await page.reload();
  await openNotes(page);
  await expectRecent(page, 'Forza!');
});

test('01 · lo sticker salvato prima del cambio di identità resta visibile dopo l’unione', async ({
  page,
  receiver,
}) => {
  // Given
  await saved(page);
  await expressive(page, sticker);
  await button(page, /^Invia Ciao$/i).click();
  const original = page
    .getByRole('article')
    .getByRole('img', { name: sticker });
  await expect(original).toBeVisible();
  // When
  await mergeIdentity(receiver, page);
  await openNotes(page);
  // Then
  await expect(original).toBeVisible({ timeout: 9000 });
  await page.reload();
  await openNotes(page);
  await expect(original).toBeVisible({ timeout: 9000 });
});

test('07 · il trascinamento di due video richiede conferma per entrambi', async ({
  page,
}) => {
  // Given
  const clips = (await sampleClips(page)).slice(0, 2);
  await saved(page);
  // When
  await page.getByRole('textbox', { name: 'Messaggio' }).drop({ files: clips });
  // Then
  const preview = page.getByRole('dialog', { name: /2 video/i });
  await expect(preview).toBeVisible({ timeout: 3000 });
  await expect(page.getByRole('article')).toHaveCount(0);
  await preview.getByRole('button', { name: /^Salva$/i }).click();
  await checkClips(page, 2);
});

test('07 · il trascinamento fra contatti attende conferma dei due video prima del consenso', async ({
  page,
  receiver,
}) => {
  // Given
  const clips = (await sampleClips(page)).slice(0, 2);
  await pair(page, receiver);
  // When
  await page.getByRole('textbox', { name: 'Messaggio' }).drop({ files: clips });
  // Then
  const preview = page.getByRole('dialog', { name: /2 video/i });
  await expect(preview).toBeVisible({ timeout: 3000 });
  const accept = button(receiver, /^accetta/i);
  await expect(accept).toHaveCount(0);
  await expect(receiver.getByRole('article')).toHaveCount(0);
  await preview.getByRole('button', { name: /^Invia$/i }).click();
  await expect(accept).toBeVisible({ timeout: 6000 });
  await accept.click();
  await checkClips(receiver, 2);
});
