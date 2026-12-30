import { randomUUID } from 'node:crypto';
import { test as base } from './compiledApp.js';
import { expect, type Page, type Route } from '@playwright/test';

const button = (page: Page, name: string | RegExp) =>
  page.getByRole('button', { name, exact: true });
const panel = (page: Page) => page.getByRole('tabpanel', { name: 'GIF' });
const field = (page: Page) =>
  panel(page).getByRole('searchbox', { name: /Cerca GIF/i });
const showGIF = async (page: Page) => {
  await button(page, /emoji/i).click();
  await page.getByRole('tab', { name: 'GIF', exact: true }).click();
  await expect(field(page)).toBeVisible();
};
const saved = async (page: Page) =>
  button(page, /^Messaggi salvati \(/).click();
const register = async (page: Page) => {
  const name = 'gif_' + randomUUID().slice(0, 8);
  await page.goto('/');
  await page.getByRole('textbox', { name: 'Nickname' }).fill(name);
  await button(page, 'Crea identità').click();
  await expect(button(page, `Messaggi salvati (${name})`)).toBeVisible();
};
const openSearch = async (page: Page) => {
  await register(page);
  await saved(page);
  await showGIF(page);
};

const cat = {
  id: 'wm-182639-abcdef0011223344556677889900aabbccddeeff',
  title: 'Gatti al sole',
};
const dog = {
  id: 'wm-182640-fdecba0011223344556677889900aabbccddeeff',
  title: 'Cani al parco',
};
const gif = Buffer.from(
  '47494638396101000100800000000000ffffff21ff0b4e45545343415045322e300301000000' +
    '21f90400050000002c000000000100010000020244010021f90400050000002c00000000010001000002024c01003b',
  'hex',
);
const result = (page: Page, title: string) =>
  panel(page).getByRole('button', { name: `Invia ${title}`, exact: true });
const expectCat = async (page: Page) => {
  const image = result(page, cat.title).locator('img');
  await expect(image).toBeVisible();
  await expect
    .poll(() => image.evaluate((img: HTMLImageElement) => img.naturalWidth))
    .toBeGreaterThan(0);
};

type Catalogue = {
  queries: string[];
  downloads: string[];
  search: (route: Route, query: string) => Promise<void>;
  content: (route: Route, id: string) => Promise<void>;
};
const test = base.extend<{ catalogue: Catalogue }>({
  catalogue: [
    async ({ page, baseURL }, provide) => {
      if (!baseURL) throw new Error('Definire baseURL per Tacitus');
      const origin = new URL(baseURL).origin;
      const outside = new Set<string>();
      const catalogue: Catalogue = {
        queries: [],
        downloads: [],
        search: (route, query) =>
          route.fulfill({
            json: { results: query === 'gatti' ? [cat] : [dog] },
          }),
        content: route =>
          route.fulfill({ contentType: 'image/gif', body: gif }),
      };
      await page.context().route(/^https?:/, route => {
        const req = route.request();
        const url = new URL(req.url());
        if (url.origin !== origin) {
          outside.add(url.origin);
          return route.abort();
        }
        if (!url.pathname.includes('/media/gif/')) return route.continue();
        expect(req.method()).toBe('POST');
        expect(url.search).toBe('');
        const body = req.postDataJSON();
        if (url.pathname.endsWith('/search')) {
          expect(body).toEqual({ query: expect.any(String) });
          catalogue.queries.push(body.query);
          return catalogue.search(route, body.query);
        }
        expect(url.pathname).toMatch(/\/content$/);
        expect(body).toEqual({ id: expect.any(String) });
        catalogue.downloads.push(body.id);
        return catalogue.content(route, body.id);
      });
      await page.context().routeWebSocket(
        url => url.host !== new URL(origin).host,
        socket => {
          outside.add(new URL(socket.url()).origin);
          return socket.close();
        },
      );
      await provide(catalogue);
      expect([...outside], 'Richieste del browser verso terzi').toEqual([]);
    },
    { auto: true },
  ],
});

// L'attesa copre la pausa di digitazione e permette di intercettare richieste differite indesiderate.
const afterTyping = async (page: Page) => page.waitForTimeout(800);
const gate = () => {
  let release!: () => void;
  const wait = new Promise<void>(resolve => {
    release = resolve;
  });
  return { release, wait };
};

test('GIF • una sola casella combina pacchetti e risultati remoti dopo una pausa', async ({
  page,
  catalogue,
}) => {
  // Given
  await openSearch(page);

  // When
  await field(page).pressSequentially('gatti', { delay: 50 });

  // Then
  await expect(panel(page).getByRole('searchbox')).toHaveCount(1);
  await expect(
    panel(page).getByRole('button', { name: /online/i }),
  ).toHaveCount(0);
  await expect(result(page, 'Ahah!')).toBeVisible();
  await expectCat(page);
  await expect(panel(page)).not.toContainText(
    /proxy|online|Wikimedia|sul dispositivo/i,
  );
  expect(catalogue.queries).toEqual(['gatti']);
  expect(catalogue.downloads).toEqual([cat.id]);
});

test('GIF • Invio completa una sola ricerca e permette di inviare la GIF ottenuta', async ({
  page,
  catalogue,
}) => {
  // Given
  await openSearch(page);

  // When
  await field(page).fill('gatti');
  await field(page).press('Enter');
  await expectCat(page);
  await afterTyping(page);
  await result(page, cat.title).click();

  // Then
  await expect(
    page.getByRole('article').getByRole('img', { name: 'GIF' }),
  ).toBeVisible();
  expect(catalogue.queries).toEqual(['gatti']);
  expect(catalogue.downloads).toEqual([cat.id]);
});

test('GIF • bozze, spazi, composizione e ricerche annullate non escono dal dispositivo', async ({
  page,
  catalogue,
  browserName,
}) => {
  // Given
  await register(page);
  await saved(page);
  const draft = page.getByRole('textbox', { name: 'Messaggio', exact: true });
  await draft.fill('Bozza privata');
  await showGIF(page);

  // When
  await field(page).fill('   ');
  await afterTyping(page);
  if (browserName === 'chromium') {
    const keyboard = await page.context().newCDPSession(page);
    await field(page).focus();
    await keyboard.send('Input.imeSetComposition', {
      text: 'ねこ',
      selectionStart: 2,
      selectionEnd: 2,
    });
    await afterTyping(page);
    await keyboard.send('Input.imeSetComposition', {
      text: '',
      selectionStart: 0,
      selectionEnd: 0,
    });
    await keyboard.detach();
  }
  await field(page).fill('gatti');
  await button(page, 'Cancella ricerca').click();
  await afterTyping(page);
  await field(page).fill('cani');
  await button(page, /emoji/i).click();
  await afterTyping(page);

  // Then
  await expect(panel(page)).toHaveCount(0);
  await expect(draft).toHaveValue('Bozza privata');
  expect(catalogue.queries).toEqual([]);
  expect(catalogue.downloads).toEqual([]);
});

test('GIF • una risposta tardiva non sostituisce i risultati della nuova ricerca', async ({
  page,
  catalogue,
}) => {
  // Given
  const first = gate();
  const respond = catalogue.search;
  catalogue.search = async (route, query) => {
    if (query === 'gatti') await first.wait;
    await respond(route, query);
  };
  await openSearch(page);
  await field(page).fill('gatti');

  // When
  try {
    await expect.poll(() => catalogue.queries).toEqual(['gatti']);
    await expect(result(page, 'Ahah!')).toBeVisible();
    await field(page).fill('cani');
    await expect(result(page, dog.title)).toBeVisible();
  } finally {
    first.release();
  }

  // Then
  await afterTyping(page);
  await expect(result(page, dog.title)).toBeVisible();
  await expect(result(page, cat.title)).toHaveCount(0);
  expect(catalogue.queries).toEqual(['gatti', 'cani']);
  expect(catalogue.downloads).toEqual([dog.id]);
});

test('GIF • con il servizio indisponibile la ricerca gatti rimane utilizzabile', async ({
  page,
  catalogue,
}) => {
  // Given
  catalogue.search = route => route.fulfill({ status: 502 });
  await openSearch(page);
  const response = page.waitForResponse(res =>
    res.url().endsWith('/media/gif/search'),
  );

  // When
  await field(page).fill('gatti');
  expect((await response).status()).toBe(502);

  // Then
  await afterTyping(page);
  await expect(panel(page)).not.toContainText(
    /non disponibile|riprova più tardi|proxy|502/i,
  );
  await result(page, 'Ahah!').click();
  await expect(
    page.getByRole('article').getByRole('img', { name: 'GIF' }),
  ).toBeVisible();
  expect(catalogue.queries).toEqual(['gatti']);
  expect(catalogue.downloads).toEqual([]);
});

test('GIF • la cache mantiene i risultati già scaricati dopo la riapertura senza rete', async ({
  page,
  catalogue,
}) => {
  // Given
  await openSearch(page);
  await field(page).fill('gatti');
  await expectCat(page);

  // When
  await page.reload();
  await saved(page);
  await page.context().setOffline(true);
  await showGIF(page);
  await field(page).fill('gatti');
  await afterTyping(page);

  // Then
  await expectCat(page);
  await expect(result(page, 'Ahah!')).toBeVisible();
  await expect(panel(page)).not.toContainText(
    /non disponibile|riprova più tardi/i,
  );
  expect(catalogue.queries).toEqual(['gatti']);
  expect(catalogue.downloads).toEqual([cat.id]);
});

test('GIF • disattivare la ricerca remota mantiene la preferenza dopo la riapertura', async ({
  page,
  catalogue,
}) => {
  // Given
  await register(page);
  await button(page, 'Impostazioni').click();
  await button(page, /Privacy e sicurezza/i).click();
  const online = page.getByRole('checkbox', { name: /Ricerca GIF online/i });
  await expect(online).toBeChecked();

  // When
  await online.uncheck();
  await expect(online).not.toBeChecked();
  await page.reload();
  await saved(page);
  await showGIF(page);
  await field(page).fill('gatti');
  await field(page).press('Enter');
  await afterTyping(page);

  // Then
  await expect(result(page, 'Ahah!')).toBeVisible();
  expect(catalogue.queries).toEqual([]);
  expect(catalogue.downloads).toEqual([]);
});

test('GIF • un limite temporaneo del servizio non provoca ricerche ripetute', async ({
  page,
  catalogue,
}) => {
  // Given
  catalogue.search = route =>
    route.fulfill({ status: 429, headers: { 'Retry-After': '60' } });
  await openSearch(page);

  // When
  await field(page).fill('gatti');
  await expect.poll(() => catalogue.queries).toEqual(['gatti']);
  await afterTyping(page);
  await field(page).fill('miao');
  await afterTyping(page);

  // Then
  await expect(result(page, 'Miao!')).toBeVisible();
  expect(catalogue.queries).toEqual(['gatti']);
  expect(catalogue.downloads).toEqual([]);
});

test('GIF • Invio dopo il completamento non ripete la ricerca né invia messaggi', async ({
  page,
  catalogue,
}) => {
  // Given
  await openSearch(page);
  await field(page).fill('gatti');
  await expectCat(page);

  // When
  await field(page).press('Enter');
  await afterTyping(page);

  // Then
  await expectCat(page);
  await expect(page.getByRole('article')).toHaveCount(0);
  expect(catalogue.queries).toEqual(['gatti']);
  expect(catalogue.downloads).toEqual([cat.id]);
});

test('GIF • cancellare una ricerca in corso impedisce la comparsa di risultati tardivi', async ({
  page,
  catalogue,
}) => {
  // Given
  const pause = gate();
  const respond = catalogue.search;
  catalogue.search = async (route, query) => {
    await pause.wait;
    await respond(route, query);
  };
  await openSearch(page);

  // When
  try {
    await field(page).fill('gatti');
    await expect.poll(() => catalogue.queries).toEqual(['gatti']);
    await button(page, 'Cancella ricerca').click();
  } finally {
    pause.release();
  }
  await afterTyping(page);

  // Then
  await expect(field(page)).toHaveValue('');
  await expect(result(page, cat.title)).toHaveCount(0);
  expect(catalogue.downloads).toEqual([]);
});

test('GIF • una risposta parziale lascia visibili le GIF che si sono caricate', async ({
  page,
  catalogue,
}) => {
  // Given
  const missing = {
    id: 'wm-182641-adef0011223344556677889900aabbccddeeff00',
    title: 'Gatti al mare',
  };
  const original = catalogue.content;
  catalogue.search = route =>
    route.fulfill({ json: { results: [missing, cat] } });
  catalogue.content = (route, id) =>
    id === missing.id ? route.fulfill({ status: 502 }) : original(route, id);
  await openSearch(page);

  // When
  await field(page).fill('gatti');
  await expectCat(page);

  // Then
  await expect(result(page, 'Ahah!')).toBeVisible();
  await expect(result(page, missing.title)).toHaveCount(0);
  await expect(panel(page)).not.toContainText(
    /non disponibile|riprova più tardi|proxy|502/i,
  );
  expect(catalogue.queries).toEqual(['gatti']);
  expect(catalogue.downloads.sort()).toEqual([cat.id, missing.id].sort());
});
test('GIF • il testo cercato fra gli sticker non diventa una richiesta GIF', async ({
  page,
  catalogue,
}) => {
  // Given
  await register(page);
  await saved(page);
  await button(page, /emoji/i).click();
  await page.getByRole('tab', { name: 'Sticker', exact: true }).click();
  const sticker = page.getByRole('tabpanel', { name: 'Sticker', exact: true });
  await sticker.getByRole('searchbox').fill('adesivo privato');

  // When
  await page.getByRole('tab', { name: 'GIF', exact: true }).click();
  await afterTyping(page);

  // Then
  expect(catalogue.queries).toEqual([]);
  expect(catalogue.downloads).toEqual([]);
});
test('GIF • tornare alle emoji interrompe una ricerca GIF in corso', async ({
  page,
  catalogue,
}) => {
  // Given
  const pause = gate();
  const respond = catalogue.search;
  catalogue.search = async (route, query) => {
    await pause.wait;
    await respond(route, query);
  };
  await openSearch(page);

  // When
  try {
    await field(page).fill('gatti');
    await expect.poll(() => catalogue.queries).toEqual(['gatti']);
    await page.getByRole('tab', { name: 'Emoji', exact: true }).click();
  } finally {
    pause.release();
  }

  // Then
  await afterTyping(page);
  expect(catalogue.downloads).toEqual([]);
});
