import { openCategory, readSharedId } from './settingsNavigation.js';
import { resolve } from 'node:path';
import { test as base } from './compiledApp.js';
import { randomUUID } from 'node:crypto';
import {
  expect,
  type BrowserContext,
  type Page,
  type Request,
  type Locator,
} from '@playwright/test';

const proxy = /\/(?:ws|api\/v5)\/media\/gif\/(search|content)$/;
const reaction = { id: 'tc-festa', title: 'Tanti auguri!' };
const external = {
  id: 'wm-88742-abcdef0011223344556677889900aabbccddeeff',
  title: 'Aquilone verde',
};
const tinyGif = Buffer.from(
  'R0lGODlhAQABAIAAAAAAAP///yH5BAAAAAAALAAAAAABAAEAAAIBRAA7',
  'base64',
);
const nickname = () => 'gif_' + randomUUID().slice(0, 8);
const button = (page: Page, name: string | RegExp) =>
  page.getByRole('button', { name, exact: true });
const gifPanel = (page: Page) => page.getByRole('tabpanel', { name: 'GIF' });
const search = (page: Page) =>
  gifPanel(page).getByRole('searchbox', { name: /Cerca GIF/ });
const openPicker = async (page: Page) => {
  await button(page, /emoji/i).click();
  await page.getByRole('tab', { name: 'GIF', exact: true }).click();
  await expect(search(page)).toBeVisible();
};

const monitor = async (context: BrowserContext, baseURL: string) => {
  const origin = new URL(baseURL).origin;
  const thirdParties = new Set<string>();
  const gifRequests: Request[] = [];
  const forbidden = new Set([
    'ftypisom',
    'ftypmp4',
    'GIF89a',
    'R0lGODlhAQABA',
    reaction.id,
    reaction.title,
    external.id,
    external.title,
  ]);
  const leaks = new Set<string>();
  const checkPublicTraffic = (bytes: string | Buffer, transport: string) => {
    const data = bytes.toString();
    if ([...forbidden].some(value => data.includes(value)))
      leaks.add(transport);
  };

  context.on('request', request => {
    if (proxy.test(new URL(request.url()).pathname)) gifRequests.push(request);
  });
  await context.route(/^https?:/, route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin) {
      thirdParties.add(url.origin);
      return route.abort();
    }
    if (proxy.test(url.pathname)) {
      // Simuliamo il catalogo e la GIF esterna. Il relay locale fornisce il vero MP4.
      if (url.pathname.endsWith('/search')) {
        return route.fulfill({ json: { results: [reaction, external] } });
      }
      if (request.postDataJSON().id === external.id) {
        return route.fulfill({ contentType: 'image/gif', body: tinyGif });
      }
      if (request.postDataJSON().id !== reaction.id) return route.abort();
    } else {
      checkPublicTraffic(url.href, 'URL');
      const body = request.postDataBuffer();
      if (body) checkPublicTraffic(body, 'HTTP');
    }
    return route.continue();
  });
  await context.routeWebSocket(
    url => url.host !== new URL(origin).host,
    socket => {
      thirdParties.add(new URL(socket.url()).origin);
      return socket.close();
    },
  );
  const page = await context.newPage();
  page.on('websocket', socket => {
    socket.on('framesent', ({ payload }) =>
      checkPublicTraffic(payload, 'WebSocket'),
    );
  });
  await page.goto(baseURL);
  return { page, gifRequests, forbidden, thirdParties, leaks };
};

type Device = Awaited<ReturnType<typeof monitor>>;
const test = base.extend<{ device: (url?: string) => Promise<Device> }>({
  device: async ({ browser, baseURL }, provide) => {
    const devices: Device[] = [];
    if (!baseURL)
      throw new Error(
        'Impostare baseURL sulla pagina di Tacitus per le prove GIF.',
      );
    await provide(async (url = baseURL) => {
      const context = await browser.newContext({
        locale: 'it-IT',
        serviceWorkers: 'block',
      });
      const current = await monitor(context, url);
      devices.push(current);
      return current;
    });
    for (const current of devices) {
      await current.page.context().close();
      expect.soft([...current.thirdParties], 'Contatti con terzi').toEqual([]);
      expect
        .soft([...current.leaks], 'Contenuti in chiaro fuori dal proxy GIF')
        .toEqual([]);
    }
  },
});

const register = async (page: Page) => {
  const name = nickname();
  await page.getByRole('textbox', { name: 'Nickname' }).fill(name);
  await button(page, 'Crea identità').click();
  await expect(button(page, `Messaggi salvati (${name})`)).toBeVisible();
  return name;
};

const saved = async (page: Page) => {
  const back = button(page, 'Torna alle conversazioni');
  if (await back.isVisible()) await back.click();
  await button(page, /^Messaggi salvati \(/).click();
};
const pair = async (first: Page, second: Page) => {
  const id = await readSharedId(first);
  await button(first, 'Impostazioni').click();
  await button(first, 'Dispositivi').click();
  await second.getByRole('tab', { name: 'Aggiungi dispositivo' }).click();
  await second.getByRole('textbox', { name: /Tacitus ID/ }).fill(id);
  await second.getByRole('textbox', { name: /Nome di questo/ }).fill('Tablet');
  await button(second, 'Genera codice').click();
  await first
    .getByRole('textbox', { name: 'Codice dispositivo' })
    .fill(await second.getByRole('code').innerText());
  await button(first, 'Aggiungi dispositivo').click();
  await expect(button(first, 'Rimuovi Tablet')).toBeVisible();
  await button(first, 'Chiudi').first().click();
  await expect(button(second, /^Messaggi salvati \(/)).toBeVisible({
    timeout: 15_000,
  });
};
const contact = async (first: Page, second: Page, localOnly = false) => {
  const sender = await register(first);
  if (localOnly) await disableOnlineSearch(first);
  const recipient = await register(second);
  const id = await readSharedId(second);
  await first
    .getByRole('complementary')
    .getByTitle('Aggiungi contatto', { exact: true })
    .click();
  await first.getByRole('textbox', { name: 'Tacitus ID' }).fill(id);
  await button(first, 'Aggiungi').click();
  await button(second, 'Accetta').click();
  await first
    .getByRole('complementary')
    .getByRole('button', { name: new RegExp(recipient) })
    .click();
  await expect(first.getByRole('heading', { name: recipient })).toBeVisible();
  await expect(second.getByRole('heading', { name: sender })).toBeVisible();
};

const disableOnlineSearch = async (page: Page) => {
  await openCategory(page, 'Privacy e sicurezza');
  const toggle = page.getByRole('checkbox', { name: 'Ricerca GIF online' });
  await expect(toggle).toBeChecked();
  await toggle.uncheck();
  await expect(toggle).not.toBeChecked();
  await page.keyboard.press('Escape');
};

const expectPlayback = async (video: Locator) => {
  await expect(video).toBeVisible();
  await expect(video).toHaveJSProperty('muted', true);
  await expect(video).toHaveJSProperty('loop', true);
  await expect(video).toHaveJSProperty('paused', false);
  const time = () => video.evaluate((el: HTMLVideoElement) => el.currentTime);
  const start = await time();
  await expect.poll(time).not.toBe(start);
};
const expectImage = async (locator: Locator) => {
  await expect(locator).toBeVisible();
  await expect
    .poll(() => locator.evaluate((el: HTMLImageElement) => el.naturalWidth))
    .toBeGreaterThan(0);
};

test('GIF • ricerca locale sempre disponibile quando la ricerca online è disattivata', async ({
  device,
}) => {
  // Given
  const { page, gifRequests, forbidden } = await device();
  await register(page);
  await disableOnlineSearch(page);
  await saved(page);
  await openPicker(page);
  const privateQuery = nickname();
  forbidden.add(privateQuery);

  // When
  await search(page).fill(privateQuery);
  await search(page).press('Enter');
  await page.waitForTimeout(800);
  await expect(
    gifPanel(page).getByRole('button', { name: /^Invia / }),
  ).toHaveCount(0);
  await page.context().setOffline(true);
  await search(page).fill('miao');

  // Then
  await expect(button(page, 'Invia Miao!')).toBeVisible();
  expect(gifRequests.length).toBe(0);
});

test('GIF • la GIF locale arriva nella chat del destinatario senza interrogare il proxy', async ({
  device,
}) => {
  // Given
  const first = await device();
  const second = await device();
  await contact(first.page, second.page, true);
  await openPicker(first.page);

  // When
  await search(first.page).fill('miao');
  await button(first.page, 'Invia Miao!').click();

  // Then
  const message = second.page.getByRole('article');
  await expect(message).toBeVisible();
  await expectImage(message.getByRole('img', { name: 'GIF' }));
  expect(first.gifRequests.length).toBe(0);
  expect(second.gifRequests.length).toBe(0);
});

test('GIF • Recenti si aggiorna sul dispositivo collegato dopo l’invio', async ({
  device,
}) => {
  // Given
  const first = await device();
  const second = await device();
  await register(first.page);
  await pair(first.page, second.page);
  await saved(first.page);
  await saved(second.page);

  // When
  await openPicker(first.page);
  await search(first.page).fill('miao');
  await button(first.page, 'Invia Miao!').click();

  // Then
  await expect(second.page.getByRole('article')).toBeVisible({
    timeout: 15_000,
  });
  await openPicker(second.page);
  await button(second.page, 'Recenti').click();
  await expect(
    gifPanel(second.page).getByText('Nessun elemento recente'),
  ).toHaveCount(0);
  await expect(button(second.page, 'Invia Miao!')).toHaveCount(2);
  expect(second.gifRequests.length).toBe(0);
});

test('GIF • ricerca automatica, invio e riproduzione automatica MP4 silenziosa in ciclo', async ({
  device,
  browserName,
}) => {
  // Given
  const { page, gifRequests } = await device();
  const second = await device();
  await contact(page, second.page);
  await openPicker(page);
  expect(gifRequests).toHaveLength(0);

  // When
  await search(page).fill('festa');
  await expect(
    gifPanel(page).getByRole('button', { name: /online/i }),
  ).toHaveCount(0);
  const send = button(page, `Invia ${reaction.title}`);
  await expectPlayback(send.locator('video'));
  await expect(button(page, `Invia ${external.title}`)).toBeVisible();
  await send.click();

  // Then
  const video = second.page.getByRole('article').locator('video');
  await expectPlayback(video);
  if (browserName === 'chromium') {
    const tracks = await video.evaluate(
      (el: HTMLVideoElement & { captureStream(): MediaStream }) =>
        el.captureStream().getAudioTracks().length,
    );
    expect(tracks).toBe(0);
  }
  expect(second.gifRequests.length).toBe(0);
  const sent = gifRequests.map(request => {
    const url = new URL(request.url());
    expect(request.method()).toBe('POST');
    expect(url.search).toBe('');
    return {
      route: url.pathname.split('/').pop(),
      body: request.postDataJSON(),
    };
  });
  expect(sent).toHaveLength(3);
  expect(sent).toEqual(
    expect.arrayContaining([
      { route: 'search', body: { query: 'festa' } },
      { route: 'content', body: { id: reaction.id } },
      { route: 'content', body: { id: external.id } },
    ]),
  );
  const mp4 = gifRequests.find(
    request => request.postDataJSON().id === reaction.id,
  );
  const response = await mp4?.response();
  expect(response?.headers()['cache-control']).toContain('no-store');
  expect(response?.headers()['content-type']).toBe('video/mp4');
});

test('GIF • anche un risultato non inviato né preferito è ricercabile offline dopo la riapertura', async ({
  device,
}) => {
  // Given
  const { page, gifRequests } = await device();
  await register(page);
  await saved(page);
  await openPicker(page);
  await search(page).fill('festa');
  await expectImage(button(page, `Invia ${external.title}`).locator('img'));
  await expectPlayback(
    button(page, `Invia ${reaction.title}`).locator('video'),
  );
  const onlineCount = gifRequests.length;

  // When
  await page.reload();
  await saved(page);
  await page.context().setOffline(true);
  await openPicker(page);
  await search(page).fill('aquilone');

  // Then
  await expectImage(button(page, `Invia ${external.title}`).locator('img'));
  await search(page).fill('tanti auguri');
  await expectPlayback(
    button(page, `Invia ${reaction.title}`).locator('video'),
  );
  expect(gifRequests.length).toBe(onlineCount);
});

test('GIF • preferite aggiunte e rimosse su dispositivi diversi', async ({
  device,
}) => {
  // Given
  const first = await device();
  const second = await device();
  await register(first.page);
  await disableOnlineSearch(first.page);
  await pair(first.page, second.page);
  await saved(first.page);
  await saved(second.page);

  // When
  await openPicker(first.page);
  await search(first.page).fill('miao');
  await button(first.page, 'Aggiungi Miao! alle preferite').click();

  // Then
  await openPicker(second.page);
  await button(second.page, 'Preferite').click();
  const remove = 'Rimuovi Miao! dalle preferite';
  await expect(button(second.page, remove).first()).toBeVisible({
    timeout: 15_000,
  });
  await button(second.page, remove).first().click();
  await expect(
    button(first.page, 'Aggiungi Miao! alle preferite').first(),
  ).toBeVisible({ timeout: 15_000 });
  expect(first.gifRequests.length).toBe(0);
  expect(second.gifRequests.length).toBe(0);
});

test('GIF • la preferita remota è riproducibile anche offline sul secondo dispositivo', async ({
  device,
}) => {
  // Given
  const first = await device();
  const second = await device();
  await register(first.page);
  await pair(first.page, second.page);
  await saved(first.page);
  await saved(second.page);
  await openPicker(first.page);
  await search(first.page).fill('festa');

  // When
  await button(first.page, `Aggiungi ${reaction.title} alle preferite`).click();
  await openPicker(second.page);
  await button(second.page, 'Preferite').click();
  const favorite = button(second.page, `Invia ${reaction.title}`)
    .first()
    .locator('video');
  await expect(favorite).toBeVisible({ timeout: 15_000 });
  await expectPlayback(favorite);
  await second.page.reload();
  await saved(second.page);
  await second.page.context().setOffline(true);
  await openPicker(second.page);
  await button(second.page, 'Preferite').click();

  // Then
  await expectPlayback(favorite);
  expect(second.gifRequests.length).toBe(0);
});

test('GIF • il catalogo locale resta disponibile dopo un errore e la disattivazione vale anche cambiando chat', async ({
  device,
}) => {
  // Given
  const { page, gifRequests } = await device();
  const other = await device();
  await contact(page, other.page);
  await page.route('**/media/gif/search', route =>
    route.fulfill({ status: 503 }),
  );
  await openPicker(page);
  const pending = page.waitForResponse(response =>
    response.url().endsWith('/media/gif/search'),
  );
  await search(page).fill('festa');
  expect((await pending).status()).toBe(503);
  await expect(gifPanel(page)).not.toContainText(/proxy|503|non disponibile/i);
  await expect(button(page, 'Invia Miao!')).toHaveCount(0);

  // When
  await search(page).fill('miao');
  await expect(button(page, 'Invia Miao!')).toBeVisible();
  await page.keyboard.press('Escape');
  const back = button(page, 'Torna alle conversazioni');
  if (await back.isVisible()) await back.click();
  await disableOnlineSearch(page);
  const count = gifRequests.length;
  await saved(page);
  await openPicker(page);
  await search(page).fill('miao');
  await search(page).press('Enter');
  await page.waitForTimeout(800);

  // Then
  await expect(button(page, 'Invia Miao!')).toBeVisible();
  await expect(
    gifPanel(page).getByRole('button', { name: /online/i }),
  ).toHaveCount(0);
  expect(gifRequests).toHaveLength(count);
  expect(other.gifRequests).toHaveLength(0);
});

const releases = process.env.TACITUS_RELEASES_DIR;
if (releases) {
  const textMessage = async (page: Page, text: string) => {
    const field = page.getByRole('textbox', { name: 'Messaggio', exact: true });
    await field.fill(text);
    await field.press('Enter');
  };
  for (const mode of ['contatto', 'dispositivo collegato']) {
    test(`GIF • reazione video e testi su Tacitus 5.4.0, ${mode}`, async ({
      device,
      otherApp,
    }) => {
      // Given
      await otherApp.publish(resolve(releases, '5.4.0'));
      const { page } = await device();
      const { page: old } = await device(otherApp.url);
      if (mode === 'contatto') {
        await contact(page, old);
      } else {
        await register(page);
        await pair(page, old);
        await saved(page);
        await saved(old);
      }
      const before = 'Saluto prima del video';
      const after = 'Saluto dopo il video';
      await textMessage(page, before);
      await expect(old.getByText(before, { exact: true })).toBeVisible();

      // When
      await openPicker(page);
      await search(page).fill('festa');
      await button(page, `Invia ${reaction.title}`).click();
      await expectPlayback(page.getByRole('article').locator('video'));
      await textMessage(page, after);
      await expect(old.getByText(after, { exact: true })).toBeVisible();

      // Then
      const accept = button(old, 'Accetta file');
      const play = button(old, 'Riproduci video');
      if (mode === 'contatto') await accept.click();
      else await expect(accept).toHaveCount(0);
      await play.click();
      const messages = old.getByRole('article');
      await expect(messages).toHaveCount(3);
      await expect(messages.first()).toContainText(before);
      await expect(old.getByText(after, { exact: true })).toBeVisible();
      await expect
        .poll(() =>
          messages
            .locator('video')
            .evaluate((v: HTMLVideoElement) => v.currentTime),
        )
        .toBeGreaterThan(0.1);
      await expect(old.getByText('Messaggio ricevuto non valido.')).toHaveCount(
        0,
      );
    });
  }
}

test('GIF • rimozione di una preferita in attesa di sincronizzazione', async ({
  device,
}) => {
  // Given
  const first = await device();
  const second = await device();
  await register(first.page);
  await pair(first.page, second.page);
  await saved(first.page);
  await saved(second.page);
  await openPicker(first.page);
  await search(first.page).fill('festa');
  await second.page.route(/\/media\/sync\//, route => route.abort());

  // When
  await button(first.page, `Aggiungi ${reaction.title} alle preferite`).click();
  await openPicker(second.page);
  await button(second.page, 'Preferite').click();

  // Then
  const pending = button(second.page, `Invia ${reaction.title}`);
  await expect(pending).toBeDisabled();
  await expect(pending).toContainText('In attesa di sincronizzazione');
  await button(
    second.page,
    `Rimuovi ${reaction.title} dalle preferite`,
  ).click();
  await expect(pending).toHaveCount(0);
  await expect(
    button(first.page, `Aggiungi ${reaction.title} alle preferite`).first(),
  ).toBeVisible();
  expect(second.gifRequests.length).toBe(0);
});

test('GIF • lo stesso MP4 allegato come video richiede il consenso e la riproduzione manuale', async ({
  device,
}) => {
  // Given
  const { page, gifRequests } = await device();
  const recipient = await device();
  await contact(page, recipient.page);
  await openPicker(page);
  await search(page).fill('festa');
  await expectPlayback(
    button(page, `Invia ${reaction.title}`).locator('video'),
  );
  const request = gifRequests.find(
    req => req.postDataJSON().id === reaction.id,
  );
  const response = await request?.response();
  if (!response) throw new Error('Il catalogo non ha fornito il video');
  const buffer = await response.body();

  // When
  await button(page, /emoji/).click();
  await button(page, 'Allega').click();
  const choose = page.waitForEvent('filechooser');
  await page.getByRole('menuitem', { name: 'Video' }).click();
  await (
    await choose
  ).setFiles({ name: 'festa.mp4', mimeType: 'video/mp4', buffer });
  await button(page, 'Invia').click();

  // Then
  await button(recipient.page, 'Accetta file').click();
  const video = recipient.page.getByRole('article').locator('video');
  await expect(video).toHaveJSProperty('paused', true);
  await button(recipient.page, 'Riproduci video').click();
  await expect
    .poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime))
    .toBeGreaterThan(0);
});

for (const width of [390, 1280]) {
  test(`GIF • anteprima intera e comandi indipendenti a ${width} px`, async ({
    device,
  }) => {
    // Given
    const { page } = await device();
    await page.setViewportSize({ width, height: 800 });
    await register(page);
    await saved(page);
    await openPicker(page);
    await search(page).fill('festa');

    // When
    const send = button(page, `Invia ${reaction.title}`);
    const star = button(page, `Aggiungi ${reaction.title} alle preferite`);
    const movie = send.locator('video');
    await expectPlayback(movie);

    // Then
    await expect(movie).toBeInViewport({ ratio: 0.99 });
    const fullFrame = await movie.evaluate((video: HTMLVideoElement) => {
      const { width, height } = video.getBoundingClientRect();
      const proportional =
        Math.abs(width - (height * video.videoWidth) / video.videoHeight) <= 1;
      return (
        proportional ||
        ['contain', 'scale-down'].includes(getComputedStyle(video).objectFit)
      );
    });
    expect(
      fullFrame,
      'Il fotogramma deve conservare le proporzioni senza ritagli',
    ).toBe(true);
    const frame = await movie.boundingBox();
    const control = await star.boundingBox();
    if (!frame || !control) throw new Error('Anteprima o stella non visibile');
    const separate =
      frame.x + frame.width <= control.x ||
      control.x + control.width <= frame.x ||
      frame.y + frame.height <= control.y ||
      control.y + control.height <= frame.y;
    expect(separate, 'La stella non deve coprire il video').toBe(true);
    await star.click();
    await expect(
      button(page, `Rimuovi ${reaction.title} dalle preferite`).first(),
    ).toBeVisible();
    await expect(page.getByRole('article')).toHaveCount(0);
    await send.first().click();
    await expectPlayback(page.getByRole('article').locator('video'));
  });
}
