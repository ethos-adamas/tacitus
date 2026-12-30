import { resolve } from 'node:path';
import { readFile } from 'node:fs/promises';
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

test('6 e 12 · una sola accettazione sul telefono rende entrambe le foto disponibili sul desktop collegato', async ({
  browser,
  page,
}) => {
  // Given
  const phone = await startChat(browser, page);
  const desktop = await linkDesktop(browser, phone);
  await openChat(desktop, author);
  await openChat(phone, author);

  // When
  await sendAlbum(page, dawn);
  await accept(phone);

  // Then
  await expectAlbum(phone, dawn);
  await expectAlbum(desktop, dawn);
  await expectNoPendingPhotos(desktop);
  await expectSameAfterRestart(desktop, [dawn]);
});

test('6 e 12 · il desktop riaperto recupera due album diversi, anche se il telefono ha chiuso la chat', async ({
  browser,
  page,
}) => {
  // Given
  const phone = await startChat(browser, page);
  const desktop = await linkDesktop(browser, phone);
  const session = desktop.context();
  await desktop.close();
  await openChat(phone, author);
  for (const album of [dawn, dusk]) {
    await sendAlbum(page, album);
    if (album === dawn) await accept(phone);
    await expectAlbum(phone, album);
  }

  // When
  await phone.close();
  const back = await session.newPage();
  await back.goto('/');
  await openChat(back, author);

  // Then
  await expectAlbum(back, dawn);
  await expectAlbum(back, dusk);
  await expectNoPendingPhotos(back);
  await expectSameAfterRestart(back, [dawn, dusk]);
});

test('6 e 12 · un nuovo dispositivo recupera le foto già accettate e le conserva senza rete', async ({
  browser,
  page,
}) => {
  // Given
  const phone = await startChat(browser, page);
  await sendAlbum(page, dawn);
  await accept(phone);
  await expectAlbum(phone, dawn);

  // When
  const desktop = await linkDesktop(browser, phone);
  await openChat(desktop, author);
  await expectAlbum(desktop, dawn);
  await desktop.context().setOffline(true);

  // Then
  await expectSameAfterRestart(desktop, [dawn]);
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

const linkDesktop = async (browser: Browser, phone: Page) => {
  const PC = await browser.newContext({
    viewport: { width: 1300, height: 900 },
    isMobile: false,
    hasTouch: false,
    deviceScaleFactor: 1,
  });
  const desktop = await PC.newPage();
  await desktop.goto('/');
  const back = button(phone, 'Torna alle conversazioni');
  if (await back.isVisible()) await back.click();
  const id = await readId(phone);
  await desktop.getByRole('tab', { name: 'Aggiungi dispositivo' }).click();
  await desktop.getByRole('textbox', { name: /Tacitus ID/ }).fill(id);
  await desktop
    .getByRole('textbox', { name: 'Nome di questo dispositivo' })
    .fill('Postazione');
  await button(desktop, 'Genera codice').click();
  const invitation = await desktop.getByRole('code').innerText();
  await button(phone, 'Impostazioni').click();
  await button(phone, 'Dispositivi').click();
  await phone
    .getByRole('textbox', { name: 'Codice dispositivo' })
    .fill(invitation);
  await button(phone, 'Aggiungi dispositivo').click();
  await expect(button(phone, 'Rimuovi Postazione')).toBeVisible();
  await phone.keyboard.press('Escape');
  const connect = button(desktop, 'Connetti ora');
  if (await connect.isVisible()) await connect.click();
  await expect(
    desktop
      .getByRole('complementary')
      .getByRole('button', { name: /^mia_sassi,/ }),
  ).toBeVisible();
  return desktop;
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

const sendAlbum = async (sender: Page, album: Album) => {
  await compose(sender, album);
  await submit(sender);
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

const expectSameAfterRestart = async (desktop: Page, albums: Album[]) => {
  await desktop.reload();
  await openChat(desktop, author);
  for (const album of albums) await expectAlbum(desktop, album);
  await expect(desktop.getByRole('article')).toHaveCount(albums.length);
  await expectNoPendingPhotos(desktop);
};

const trip: Album = {
  caption: 'Sentieri da ricordare',
  photos: [
    'red',
    'green',
    'blue',
    'yellow',
    'purple',
    'cyan',
    'orange',
    'brown',
    'pink',
  ],
  large: true,
};

test('6 e 12 · album oltre 5 MiB consegnato al telefono mentre il desktop è chiuso', async ({
  browser,
  page,
}) => {
  test.setTimeout(180_000);
  // Given
  const phone = await startChat(browser, page);
  const desktop = await linkDesktop(browser, phone);
  const session = desktop.context();
  await desktop.close();
  await openChat(phone, author);

  // When
  await sendAlbum(page, trip);
  await accept(phone);
  await expectAlbum(phone, trip);
  await phone.close();
  const back = await session.newPage();
  await back.goto('/');
  await openChat(back, author);

  // Then
  await expectAlbum(back, trip);
  await expectNoPendingPhotos(back);
  await expectSameAfterRestart(back, [trip]);
});

test('6 e 12 · il desktop riaperto può scaricare tutte le foto con mittente e telefono entrambi chiusi', async ({
  browser,
  page,
}) => {
  test.setTimeout(180_000);
  // Given
  const phone = await startChat(browser, page);
  const desktop = await linkDesktop(browser, phone);
  const session = desktop.context();
  await desktop.close();
  await openChat(phone, author);
  await sendAlbum(page, trip);
  await accept(phone);
  await expectAlbum(phone, trip);

  // When
  await page.context().close();
  await phone.context().close();
  const back = await session.newPage();
  await back.goto('/');
  await openChat(back, author);

  // Then
  await expectAlbum(back, trip);
  await expectNoPendingPhotos(back);
  await back.context().setOffline(true);
  await expectSameAfterRestart(back, [trip]);
});

// Provide <TACITUS_RELEASES_DIR>/5.4.0 with the original release bundle.
const releases = process.env.TACITUS_RELEASES_DIR;

if (releases) {
  for (const scenario of ['insieme', 'separati', 'interruzione']) {
    const together = scenario === 'insieme';
    const interrupted = scenario === 'interruzione';
    const mode = interrupted
      ? 'dopo una temporanea interruzione del download'
      : together
        ? 'con i due dispositivi online insieme'
        : 'con i due dispositivi online in momenti diversi';
    test(`6 e 12 · dopo l’aggiornamento il desktop recupera un album già rimasto senza immagini in 5.4.0, ${mode}`, async ({
      browser,
      page,
      app,
      bundle,
    }) => {
      test.setTimeout(240_000);
      const previous = resolve(releases, '5.4.0');
      const manifest = async (
        dir: string,
      ): Promise<{ version: string; buildId: string }> =>
        JSON.parse(await readFile(resolve(dir, 'version.json'), 'utf8'));
      const candidate = await manifest(bundle);
      const baseline = await manifest(previous);
      expect(baseline.version).toBe('5.4.0');
      expect(candidate.buildId).not.toBe(baseline.buildId);
      const verifyVersion = async (
        client: Page,
        { version, buildId }: { version: string; buildId: string },
      ) => {
        await expect
          .poll(
            () =>
              client.evaluate(async () =>
                (await caches.keys()).filter(key =>
                  key.startsWith('tacitus-shell-'),
                ),
              ),
            { timeout: 20_000 },
          )
          .toEqual(['tacitus-shell-' + buildId]);
        await expect(async () => {
          await client.reload();
          await button(client, 'Impostazioni').click({ timeout: 2_500 });
          await expect(
            client
              .getByRole('dialog')
              .getByRole('button', { name: 'Tacitus v' + version }),
          ).toBeVisible({ timeout: 1_500 });
          await client.keyboard.press('Escape');
        }).toPass({ timeout: 20_000 });
      };
      const reopen = async (session: ReturnType<Page['context']>) => {
        const client = await session.newPage();
        await client.goto('/');
        await verifyVersion(client, candidate);
        await openChat(client, author);
        return client;
      };

      // Given
      await app.publish(previous);
      const phone = await startChat(browser, page);
      if (!together) await setPhotoPolicy(phone, 'Accetta automaticamente');
      const desktop = await linkDesktop(browser, phone);
      const phoneSession = phone.context();
      const desktopSession = desktop.context();
      await verifyVersion(desktop, baseline);
      await desktop.close();
      await openChat(phone, author);
      await sendAlbum(page, trip);
      if (together) await accept(phone);
      const bytesOnPhone = await expectAlbum(phone, trip);
      await phone.close();
      await page.context().close();
      const before = await desktopSession.newPage();
      let attempts = 0;
      if (interrupted) {
        // Only the old desktop temporarily loses access to attachment downloads.
        // Closing this page restores normal connectivity without changing any files.
        await before.route(
          /\/(?:ws|api\/v5)\/media\/attachment\/[^/]+$/,
          route => {
            if (route.request().method() !== 'GET') return route.continue();
            attempts++;
            return route.abort('connectionreset');
          },
        );
      }
      await before.goto('/');
      await openChat(before, author);
      const missing = albumMessage(before, trip);
      await expect(missing).toHaveCount(1);
      await expect(
        missing.getByRole('button', { name: /^Apri foto / }),
      ).toHaveCount(0);
      await expect(
        missing
          .getByRole('button', { name: /^Apri foto / })
          .first()
          .waitFor({ state: 'visible', timeout: 3_000 }),
      ).rejects.toThrow(/Timeout/);
      if (interrupted) expect(attempts).toBeGreaterThan(0);
      await before.close();

      // When
      await app.publish(bundle);
      let updated = await reopen(desktopSession);
      await expect(albumMessage(updated, trip)).toHaveCount(1);
      // A newer desktop can already display local images hidden by 5.4.0.
      if (!together) await updated.close();
      const source = await reopen(phoneSession);
      if (together) {
        expect(await expectAlbum(source, trip)).toBe(bytesOnPhone);
      } else {
        await expect(
          source.getByRole('button', { name: /^Apri foto / }),
        ).toHaveCount(trip.photos.length);
        // The phone is online for 15 seconds while the computer is closed.
        await source.waitForTimeout(15_000);
        await source.close();
        updated = await reopen(desktopSession);
      }

      // Then
      expect(await expectAlbum(updated, trip)).toBe(bytesOnPhone);
      await expectNoPendingPhotos(updated);
      if (together) await source.close();
      await updated.context().setOffline(true);
      await updated.reload();
      await openChat(updated, author);
      expect(await expectAlbum(updated, trip)).toBe(bytesOnPhone);
      await expect(updated.getByRole('article')).toHaveCount(1);
      await expectNoPendingPhotos(updated);
    });
  }
}

// A stricter local preference must survive a device going offline.
const club = 'Sentieri del nord';
const privacyPhotos = { caption: dawn.caption, photos: ['red', 'blue'] };
const automatic = 'Accetta automaticamente';
const ask = 'Chiedi per foto e video';
const block = 'Blocca tutti gli allegati';
const marker = 'Il gruppo parte domenica';
const verifyPolicy = async (client: Page, label: string) => {
  await button(client, 'Impostazioni del contatto').click();
  const select = client.getByRole('combobox', {
    name: 'Foto e file da questo contatto',
  });
  await expect(
    select.getByRole('option', { name: label, selected: true }),
  ).toHaveCount(1);
  await client.keyboard.press('Escape');
};

const registerWithAutomaticPhotos = async (
  browser: Browser,
  page: Page,
  group: boolean,
) => {
  const phone = await startChat(browser, page);
  await setPhotoPolicy(phone, automatic);
  if (group) {
    const back = button(page, 'Torna alle conversazioni');
    if (await back.isVisible()) await back.click();
    await button(page, 'Crea gruppo').click();
    await page.getByRole('textbox', { name: 'Nome del gruppo' }).fill(club);
    await page.getByRole('checkbox', { name: recipient }).check();
    await button(page.getByRole('dialog'), 'Crea gruppo').click();
    await button(phone, 'Torna alle conversazioni').click();
    await button(phone, 'Accetta').click();
    await expect(
      phone
        .getByRole('complementary')
        .getByRole('button', { name: new RegExp('^' + club + ',') }),
    ).toBeVisible();
    await expect(namedChat(page, club)).toBeVisible();
  }
  const desktop = await linkDesktop(browser, phone);
  if (group)
    await expect(
      desktop
        .getByRole('complementary')
        .getByRole('button', { name: new RegExp('^' + club + ',') }),
    ).toBeVisible();
  await openChat(desktop, author);
  await verifyPolicy(desktop, automatic);
  await openChat(phone, group ? club : author);
  return { phone, desktop };
};

const restrictWhileOffline = async (desktop: Page, preference: string) => {
  await desktop.context().setOffline(true);
  await desktop.reload();
  await expect(
    desktop.getByRole('button', { name: /Messaggi salvati.*Offline/ }),
  ).toBeVisible();
  await openChat(desktop, author);
  await setPhotoPolicy(desktop, preference);
  await desktop.reload();
  await openChat(desktop, author);
  await verifyPolicy(desktop, preference);
  await desktop.close();
};

const receiveOnPhoneAndReopenDesktop = async (
  page: Page,
  phone: Page,
  desktop: Page,
  conversation: string,
) => {
  await sendAlbum(page, privacyPhotos);
  await expectAlbum(phone, privacyPhotos);
  await page
    .getByRole('textbox', { name: 'Messaggio', exact: true })
    .fill(marker);
  await button(page, 'Invia').click();
  await expect(
    phone.getByRole('article').filter({ hasText: marker }),
  ).toBeVisible();
  await phone.close();
  const session = desktop.context();
  await session.setOffline(false);
  const back = await session.newPage();
  await back.goto('/');
  await openChat(back, conversation);
  await expect(
    back.getByRole('article').filter({ hasText: marker }),
  ).toBeVisible();
  return back;
};

const expectImagesPrivate = async (desktop: Page) => {
  await expect(
    desktop.getByRole('article').filter({ hasText: marker }),
  ).toBeVisible();
  const photos = desktop.getByRole('button', { name: /^Apri foto / });
  // Allow for a late media delivery after the text marker.
  await expect(
    photos.first().waitFor({ state: 'visible', timeout: 3000 }),
  ).rejects.toThrow(/Timeout/);
  await expect(photos).toHaveCount(0);
  await expect(desktop.getByRole('article').getByRole('img')).toHaveCount(0);
};

test('Privacy · l’autorizzazione richiesta sul desktop resta necessaria per un album già ricevuto sul telefono', async ({
  browser,
  page,
}) => {
  test.setTimeout(60_000);
  // Given
  const { phone, desktop } = await registerWithAutomaticPhotos(
    browser,
    page,
    false,
  );
  await restrictWhileOffline(desktop, ask);

  // When
  const back = await receiveOnPhoneAndReopenDesktop(
    page,
    phone,
    desktop,
    author,
  );

  // Then
  await verifyPolicy(back, ask);
  await expectImagesPrivate(back);
  await accept(back);
  await expectAlbum(back, privacyPhotos);
  await back.reload();
  await openChat(back, author);
  await expectAlbum(back, privacyPhotos);
});

test('Privacy · nel gruppo il blocco degli allegati di un autore prevale sul vecchio consenso del telefono', async ({
  browser,
  page,
}) => {
  test.setTimeout(60_000);
  // Given
  const { phone, desktop } = await registerWithAutomaticPhotos(
    browser,
    page,
    true,
  );
  await restrictWhileOffline(desktop, block);

  // When
  const back = await receiveOnPhoneAndReopenDesktop(page, phone, desktop, club);

  // Then
  await expectImagesPrivate(back);
  await openChat(back, author);
  await verifyPolicy(back, block);
  await openChat(back, club);
  await expectImagesPrivate(back);
  await expect(button(back, 'Accetta foto')).toBeHidden();
  await back.reload();
  await openChat(back, club);
  await expectImagesPrivate(back);
});
