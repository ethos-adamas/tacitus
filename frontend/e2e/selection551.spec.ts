import { expect, test, type Page } from '@playwright/test';
import { composer, register, saved, startChat } from './input550-user.js';
import { group } from './group-user551.js';

test.use({ viewport: { width: 1450, height: 900 }, locale: 'it-IT' });

const short = 'Arrivo';
const long = 'Ho preparato la torta per la festa. '.repeat(7).trim();
const own = 'Grazie!';
const articles = (page: Page) => page.getByRole('article');
const checks = (page: Page) =>
  articles(page).getByRole('button', {
    name: 'Seleziona messaggio',
    exact: true,
  });
const send = async (page: Page, text: string) => {
  await composer(page).fill(text);
  await page.getByRole('button', { name: 'Invia', exact: true }).click();
  await expect(composer(page)).toHaveValue('');
};

const selectPair = async (page: Page) => {
  await articles(page)
    .getByText(short, { exact: true })
    .click({ button: 'right' });
  await page.getByRole('button', { name: 'Seleziona', exact: true }).click();
  await checks(page).nth(1).click();
  await expect(
    page.getByRole('toolbar', { name: 'Messaggi selezionati' }),
  ).toContainText('2');
};

const assertColumn = async (page: Page) => {
  await expect(checks(page)).toHaveCount(3);
  const centers = [];
  for (const article of await articles(page).all()) {
    // The full message is clickable. Measure the visible check mark, independently of its hit area.
    const icon = article
      .getByRole('button', { name: 'Seleziona messaggio' })
      .locator('svg');
    await icon.scrollIntoViewIfNeeded();
    await expect(icon).toBeInViewport({ ratio: 1 });
    const mark = await icon.boundingBox();
    if (!mark) throw new Error('Casella di selezione non visibile');
    const bubble = await article
      .getByRole('paragraph')
      .or(article.getByText('promemoria.txt', { exact: true }))
      .first()
      .evaluate(text => {
        for (let node: Element | null = text; node; node = node.parentElement) {
          const color = getComputedStyle(node).backgroundColor;
          if (color !== 'rgba(0, 0, 0, 0)' && color !== 'transparent')
            return node.getBoundingClientRect().right;
          if (node.tagName === 'ARTICLE') break;
        }
        return text.getBoundingClientRect().right;
      });
    expect
      .soft(mark.x, 'La casella resta fuori dalla bolla')
      .toBeGreaterThanOrEqual(bubble);
    centers.push(mark.x + mark.width / 2);
  }
  expect(
    Math.max(...centers) - Math.min(...centers),
    'Centri delle caselle ' + centers.join(', '),
  ).toBeLessThanOrEqual(1);
};

for (const kind of ['Messaggi salvati', 'chat privata', 'gruppo']) {
  test(
    'le caselle occupano una colonna a destra in ' + kind,
    async ({ page, browser }) => {
      test.setTimeout(60_000);
      // Given a short and a long message from the same person, plus one personal message
      const party =
        kind === 'gruppo' ? await group(page, browser, 3) : undefined;
      if (!party) await register(page, 'scrivente');
      const peer = party?.member ?? (await startChat(page, browser));
      try {
        await send(peer, short);
        await send(peer, long);
        await expect(articles(page)).toHaveCount(2);
        if (kind === 'Messaggi salvati') {
          await selectPair(page);
          await page
            .getByRole('button', { name: 'Salva nei messaggi salvati' })
            .click();
          await expect(
            page.getByRole('toolbar', { name: 'Messaggi selezionati' }),
          ).toBeHidden();
          await saved(page).click();
          await expect(articles(page)).toHaveCount(2);
        }
        await send(page, own);
        await expect(articles(page)).toHaveCount(3);
        // When selecting received messages on both narrow and wide screens
        for (const viewport of [
          { width: 390, height: 844 },
          { width: 1450, height: 900 },
        ]) {
          await page.setViewportSize(viewport);
          await selectPair(page);
          // Then checked and unchecked circles are aligned outside the messages and individually operable
          await assertColumn(page);
          await checks(page).last().locator('svg').click();
          await expect(
            page.getByRole('toolbar', { name: 'Messaggi selezionati' }),
          ).toContainText('3');
          await checks(page).first().locator('svg').click();
          await expect(
            page.getByRole('toolbar', { name: 'Messaggi selezionati' }),
          ).toContainText('2');
          await assertColumn(page);
          await page.getByRole('button', { name: 'Annulla selezione' }).click();
          await expect(checks(page)).toHaveCount(0);
        }
      } finally {
        if (party) await party.close();
        else await peer.close();
      }
    },
  );
}

test('le caselle di note e allegati restano allineate anche su schermi stretti', async ({
  page,
}) => {
  // Given a real file and two short personal notes in saved messages
  await register(page, 'scrivente');
  await saved(page).click();
  await send(page, short);
  await page.getByRole('button', { name: 'Allega', exact: true }).click();
  const request = page.waitForEvent('filechooser');
  await page.getByRole('menuitem', { name: 'Allega file' }).click();
  await (
    await request
  ).setFiles({
    name: 'promemoria.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('Lista di cose da comprare'),
  });
  await expect(
    articles(page).getByText('promemoria.txt', { exact: true }),
  ).toBeVisible();
  await send(page, own);
  // When the selection includes both a note and an attachment
  await selectPair(page);
  // Then every rendered mark stays outside its bubble on a common right edge
  for (const width of [320, 390, 768, 920]) {
    await page.setViewportSize({ width, height: 844 });
    await assertColumn(page);
  }
});
