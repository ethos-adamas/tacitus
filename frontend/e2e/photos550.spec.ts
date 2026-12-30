import {
  expect,
  type Browser,
  type Page,
  type Locator,
} from '@playwright/test';
import { test } from './compiledApp.js';

const author = 'mia_sassi';
const recipient = 'lino_neve';
const dawn = { caption: 'Alba sul lago', photos: ['red', 'green'] };
const dusk = {
  caption: 'Tramonto in collina',
  photos: ['blue', 'yellow', 'purple'],
};

test('10 · rifiutare un album disattiva il reinvio della stessa anteprima e lascia il motivo leggibile', async ({
  browser,
  page,
}) => {
  // Given
  const phone = await startChat(browser, page);
  await compose(page, dawn);
  await submit(page);

  // When
  await decline(phone);

  // Then
  await expectDeclined(page);
  await expectNoPendingPhotos(phone);

  // When
  await clearDraft(page);
  await setPhotoPolicy(phone, 'Chiedi per foto e video');
  await compose(page, dusk);
  await submit(page);
  await accept(phone);

  // Then
  await expectAlbum(phone, dusk);
});

test('10b · il rifiuto automatico del destinatario blocca anche un allegato già preparato', async ({
  browser,
  page,
}) => {
  // Given
  const phone = await startChat(browser, page);
  await compose(page, dawn);
  await setPhotoPolicy(phone, 'Blocca tutti gli allegati');

  // When
  await submit(page);

  // Then
  await expectDeclined(page);
  await expectNoPendingPhotos(phone);

  // When
  await clearDraft(page);
  await setPhotoPolicy(phone, 'Chiedi per foto e video');
  await compose(page, dusk);
  await submit(page);
  await accept(phone);

  // Then
  await expectAlbum(phone, dusk);
});

type Album = { caption: string; photos: string[]; large?: boolean };

const button = (page: Page | Locator, name: string) =>
  page.getByRole('button', { name, exact: true });
const namedChat = (page: Page, name: string) =>
  page.getByRole('heading', { name, exact: true });
const albumPreview = (page: Page) =>
  page.getByRole('region', { name: 'Anteprima album' });
const albumMessage = (page: Page, album: Album) =>
  page.getByRole('article').filter({ hasText: album.caption });

const register = async (page: Page, nickname: string) => {
  await page.goto('/');
  await page.getByRole('textbox', { name: 'Nickname' }).fill(nickname);
  await button(page, 'Crea identità').click();
  await expect(
    page.getByRole('button', { name: /Messaggi salvati/ }),
  ).toBeVisible();
};

const readId = async (page: Page) => {
  await button(page, 'Impostazioni').click();
  const profile = page.getByRole('dialog', { name: 'Impostazioni Tacitus' });
  const id = await profile.getByRole('code').innerText();
  await page.keyboard.press('Escape');
  return id;
};

const openChat = async (page: Page, name: string) => {
  if (!(await namedChat(page, name).isVisible())) {
    const back = button(page, 'Torna alle conversazioni');
    if (await back.isVisible()) await back.click();
    await page
      .getByRole('complementary', { name: 'Conversazioni' })
      .getByRole('button', { name: new RegExp('^' + name + ',') })
      .click();
  }
  await expect(namedChat(page, name)).toBeVisible();
};

const startChat = async (browser: Browser, sender: Page) => {
  const handheld = await browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    deviceScaleFactor: 1,
  });
  const phone = await handheld.newPage();
  await register(sender, author);
  await register(phone, recipient);
  const id = await readId(phone);
  await button(sender, 'Aggiungi contatto').first().click();
  await sender.getByRole('textbox', { name: 'Tacitus ID' }).fill(id);
  await button(sender, 'Aggiungi').click();
  await button(phone, 'Accetta').click();
  await expect(namedChat(phone, author)).toBeVisible();
  await openChat(sender, recipient);
  return phone;
};

const setPhotoPolicy = async (page: Page, label: string) => {
  await button(page, 'Impostazioni del contatto').click();
  await page
    .getByRole('combobox', { name: 'Foto e file da questo contatto' })
    .selectOption({ label });
  await page.keyboard.press('Escape');
};

const makeImage = async (page: Page, color: string, large = false) => {
  const mimeType = large ? 'image/jpeg' : 'image/png';
  const encoded = await page.evaluate(
    ({ color, large, mimeType }) => {
      const side = large ? 1400 : 360;
      const paper = document.createElement('canvas');
      paper.width = paper.height = side;
      const brush = paper.getContext('2d')!;
      brush.fillStyle = '#e9e9dd';
      brush.fillRect(0, 0, side, side);
      if (large) {
        // Immagine riproducibile con dettagli sufficienti anche dopo la compressione.
        const texture = brush.createImageData(side, side);
        let seed = color.charCodeAt(0) * 31 + color.length;
        for (let i = 0; i < texture.data.length; i += 4) {
          seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
          texture.data[i] = seed >>> 24;
          texture.data[i + 1] = (seed >>> 16) & 255;
          texture.data[i + 2] = (seed >>> 8) & 255;
          texture.data[i + 3] = 255;
        }
        brush.putImageData(texture, 0, 0);
      }
      brush.fillStyle = color;
      brush.fillRect(side * 0.3, side * 0.3, side * 0.4, side * 0.4);
      return paper.toDataURL(mimeType, 0.92).split(',')[1];
    },
    { color, large, mimeType },
  );
  return {
    name: color + (large ? '.jpg' : '.png'),
    mimeType,
    buffer: Buffer.from(encoded, 'base64'),
  };
};

const compose = async (sender: Page, album: Album) => {
  const files = [];
  for (const color of album.photos)
    files.push(await makeImage(sender, color, album.large));
  await sender.getByLabel('Scegli foto', { exact: true }).setInputFiles(files);
  await sender
    .getByRole('textbox', { name: 'Didascalia foto' })
    .fill(album.caption);
  await expect(button(sender, 'Invia album')).toBeEnabled({ timeout: 25_000 });
};

const submit = (page: Page) => button(page, 'Invia album').click();
const accept = (phone: Page) => button(phone, 'Accetta foto').click();
const decline = (phone: Page) => button(phone, 'Rifiuta foto').click();

const clearDraft = async (sender: Page) => {
  const cancel = button(sender, 'Annulla album');
  if (await cancel.isVisible()) await cancel.click();
};

const expectDeclined = async (sender: Page) => {
  await expect(
    sender
      .getByText(/album rifiutato|rifiutato.*album|allegati.*bloccati/i)
      .first(),
  ).toBeVisible();
  await expect
    .poll(
      async () => {
        const action = button(sender, 'Invia album');
        return (await action.isVisible()) && (await action.isEnabled());
      },
      { timeout: 2_500 },
    )
    .toBe(false);
  await expect(
    albumPreview(sender).getByText(/Pronto · premi Invio/),
  ).toBeHidden();
};

const expectNoPendingPhotos = async (page: Page) => {
  await expect(button(page, 'Accetta foto')).toBeHidden();
  await expect(button(page, 'Rifiuta foto')).toBeHidden();
};

const expectPhoto = async (target: Locator, color: string) => {
  await expect
    .poll(async () => {
      const png = (await target.screenshot({ scale: 'css' })).toString(
        'base64',
      );
      return target.page().evaluate(
        async ({ png, color }) => {
          const shot = await createImageBitmap(
            new Blob([Uint8Array.from(atob(png), c => c.charCodeAt(0))], {
              type: 'image/png',
            }),
          );
          const brush = new OffscreenCanvas(1, 1).getContext('2d')!;
          brush.fillStyle = color;
          brush.fillRect(0, 0, 1, 1);
          const expected = brush.getImageData(0, 0, 1, 1).data;
          brush.drawImage(
            shot,
            Math.floor(shot.width / 2),
            Math.floor(shot.height / 2),
            1,
            1,
            0,
            0,
            1,
            1,
          );
          shot.close();
          const pixel = brush.getImageData(0, 0, 1, 1).data;
          return Math.max(
            ...[0, 1, 2].map(channel =>
              Math.abs(pixel[channel] - expected[channel]),
            ),
          );
        },
        { png, color },
      );
    })
    .toBeLessThan(14);
};

const expectAlbum = async (page: Page, album: Album) => {
  const article = albumMessage(page, album);
  await expect(article).toHaveCount(1, {
    timeout: album.large ? 45_000 : 10_000,
  });
  const photos = article.getByRole('button', { name: /^Apri foto / });
  await expect(photos).toHaveCount(album.photos.length, {
    timeout: album.large ? 45_000 : 12_000,
  });
  let bytes = 0;
  for (const [index, color] of album.photos.entries()) {
    await photos.nth(index).click();
    const viewer = page.getByRole('dialog', { name: /^Foto / });
    await expect(viewer).toBeVisible();
    await expectPhoto(viewer.getByRole('img'), color);
    if (album.large) {
      const transfer = page.waitForEvent('download');
      await viewer.getByRole('link', { name: 'Scarica foto' }).click();
      const photo = await transfer;
      const { stat } = await import('node:fs/promises');
      bytes += (await stat(await photo.path())).size;
      await photo.delete();
    }
    await button(viewer, 'Chiudi').click();
    await expect(viewer).toBeHidden();
  }
  if (album.large) {
    console.log('Album consegnato, byte', bytes);
    expect(bytes).toBeGreaterThan(5 * 1024 * 1024);
  }
  return bytes;
};
