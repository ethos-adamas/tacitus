import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';

test.use({
  viewport: { width: 390, height: 844 },
  isMobile: true,
  hasTouch: true,
  locale: 'it-IT',
});

const login = async (page: Page) => {
  const name = 'suono_' + randomUUID().slice(0, 8);
  await page.goto('/');
  await page.getByRole('textbox', { name: 'Nickname' }).fill(name);
  await page.getByRole('button', { name: 'Crea identità' }).click();
  await expect(
    page.getByRole('heading', { name: 'Conversazioni' }),
  ).toBeVisible();
  return name;
};

const saved = async (page: Page) => {
  await page.getByRole('button', { name: /^Messaggi salvati \(/ }).click();
  await expect(
    page.getByRole('heading', { name: 'Messaggi salvati' }),
  ).toBeVisible();
};

const uploadTone = async (page: Page, name: string) => {
  // Un frame MPEG-2.5 autonomo con tono sintetico di 250 Hz campionato a 8 kHz.
  // Ripetendo il frame di 576 campioni si ottengono 72 secondi senza dipendenze esterne.
  const frame = Buffer.from(
    '/+MYxAAIoo4AALgPQH//8I/EoMjXP//V//8slr/////zhb//1Gf/////EwM/2/6ExBTUU0LjAAAAAAAAAAAAAAAAAAAAAAAA',
    'base64',
  );
  const buffer = Buffer.alloc(frame.length * 1000, frame);
  await page.getByRole('button', { name: 'Allega', exact: true }).click();
  const [dialog] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.getByRole('menuitem', { name: 'Allega file' }).click(),
  ]);
  await dialog.setFiles({ name, mimeType: 'audio/mpeg', buffer });
  await expect(
    page.getByRole('button', { name: 'Riproduci audio ' + name }),
  ).toBeVisible();
};

const record = async (page: Page) => {
  const mic = page.getByRole('button', { name: 'Registra messaggio vocale' });
  const bounds = await mic.boundingBox();
  if (!bounds) throw new Error('Microfono non visibile');
  await page.mouse.move(
    bounds.x + bounds.width / 2,
    bounds.y + bounds.height / 2,
  );
  await page.mouse.down();
  try {
    await expect(
      page.getByRole('img', { name: 'Onda acustica del microfono' }),
    ).toBeVisible();
    await expect(page.getByText('0:06', { exact: true })).toBeVisible({
      timeout: 10_000,
    });
  } finally {
    await page.mouse.up();
  }
  await expect(
    page.getByRole('button', { name: 'Riproduci messaggio vocale' }),
  ).toBeVisible();
};

const playing = (page: Page) =>
  page.evaluate(() =>
    Array.from(document.querySelectorAll('audio'))
      .filter(el => !el.paused && !el.ended)
      .map(el => el.currentTime),
  );

const player = (page: Page) =>
  page.getByRole('region', { name: /^Lettore (audio|vocale)$/ });
const backToList = async (page: Page) => {
  await page.getByRole('button', { name: 'Torna alle conversazioni' }).click();
  await expect(
    page.getByRole('heading', { name: 'Conversazioni' }),
  ).toBeVisible();
};

const clock = async (page: Page) => {
  const times = await playing(page);
  expect(times).toHaveLength(1);
  return times[0];
};

const progressing = async (page: Page, from = 0) => {
  await expect
    .poll(async () => {
      const times = await playing(page);
      return times.length === 1 ? times[0] : 0;
    })
    .toBeGreaterThan(from + 0.3);
};

const play = async (page: Page, title: string) => {
  const label =
    title === 'Messaggio vocale'
      ? 'Riproduci messaggio vocale'
      : 'Riproduci audio ' + title;
  await page
    .getByRole('article')
    .getByRole('button', { name: label, exact: true })
    .click();
  await progressing(page);
};

const expectPlayer = async (page: Page, title: string) => {
  const bar = player(page);
  await expect(bar).toHaveCount(1);
  await expect(bar).toBeInViewport({ ratio: 1 });
  await expect(
    bar.getByRole('button', { name: 'Mostra nella chat, ' + title }),
  ).toHaveText(title);
  await expect(
    bar.getByRole('button', { name: 'Metti in pausa' }),
  ).toBeInViewport();
  await expect(bar.getByRole('slider')).toBeInViewport();
  await expect(
    bar.getByRole('button', { name: /^Chiudi lettore/ }),
  ).toBeInViewport();
  expect((await bar.boundingBox())?.height).toBeLessThanOrEqual(48);
};

const stop = async (page: Page) => {
  await player(page)
    .getByRole('button', { name: /^Chiudi lettore/ })
    .click();
  await expect(player(page)).toHaveCount(0);
  await expect.poll(() => playing(page)).toEqual([]);
};

const connect = async (page: Page, peer: Page) => {
  const peerName = await login(peer);
  await peer.getByRole('button', { name: 'Condividi il tuo contatto' }).click();
  const card = peer.getByRole('dialog', { name: 'Il tuo contatto Tacitus' });
  const contactId = await card.locator('code').innerText();
  await card.getByRole('button', { name: 'Chiudi' }).last().click();
  await page
    .getByRole('complementary', { name: 'Conversazioni' })
    .getByRole('button', { name: 'Aggiungi contatto' })
    .first()
    .click();
  await page.getByRole('textbox', { name: 'Tacitus ID' }).fill(contactId);
  await page.getByRole('button', { name: 'Aggiungi', exact: true }).click();
  await peer.getByRole('button', { name: 'Accetta', exact: true }).click();
  const contact = page.getByRole('button', {
    name: new RegExp('^' + peerName + ','),
  });
  await expect(contact).toBeVisible();
  return { peerName, contact };
};

test('MP3 • comandi a 320 px, elenco, impostazioni e ritorno al messaggio', async ({
  page,
}) => {
  const title = 'Tono di prova.mp3';
  const bar = player(page);
  await test.step('Given un MP3 nei messaggi salvati su uno schermo stretto', async () => {
    await page.setViewportSize({ width: 320, height: 568 });
    await login(page);
    await saved(page);
    await uploadTone(page, title);
    await expect(bar).toHaveCount(0);
  });
  await test.step('When avvio la riproduzione', () => play(page, title));
  await test.step('Then compare subito un lettore sottile con il nome del file', async () => {
    await expectPlayer(page, title);
  });

  await test.step('When metto in pausa e sposto la posizione a metà', async () => {
    await bar.getByRole('button', { name: 'Metti in pausa' }).click();
    await bar.getByRole('slider').click();
  });
  await test.step('Then la posizione cambia anche nella bolla e il suono resta fermo', async () => {
    await expect.poll(() => playing(page)).toEqual([]);
    await expect
      .poll(async () => Number(await bar.getByRole('slider').inputValue()))
      .toBeGreaterThan(30);
    await expect(page.getByRole('article').getByRole('slider')).toHaveValue(
      await bar.getByRole('slider').inputValue(),
    );
  });
  await test.step('When riprendo, torno all’elenco e apro le impostazioni', async () => {
    await bar.getByRole('button', { name: 'Riproduci' }).click();
    await progressing(page, 30);
    await backToList(page);
    await expectPlayer(page, title);
    await page
      .getByRole('button', { name: 'Impostazioni', exact: true })
      .click();
    await expect(
      page.getByRole('dialog', { name: /Impostazioni/ }),
    ).toBeVisible();
  });
  await test.step('Then il tempo continua ad avanzare e il titolo riapre il messaggio', async () => {
    const time = await clock(page);
    expect(time).toBeGreaterThan(30);
    await progressing(page, time);
    await page.keyboard.press('Escape');
    await bar.getByRole('button', { name: /Mostra nella chat/ }).click();
    await expect(page.getByRole('article').getByText(title)).toBeInViewport();
    await progressing(page, time);
    await stop(page);
    await expect(
      page.getByRole('button', { name: 'Riproduci audio ' + title }),
    ).toBeVisible();
  });
});

for (const kind of ['MP3', 'vocale'] as const) {
  test(
    kind + ' • continuità in un’altra chat e sostituzione del brano',
    async ({ browser, page, baseURL }) => {
      const first = kind === 'MP3' ? 'Primo.mp3' : 'Messaggio vocale';
      const second = 'Secondo.mp3';
      const peer = await browser.newPage({ baseURL, locale: 'it-IT' });
      try {
        const { peerName, contact } =
          await test.step('Given un contatto e due chat con audio diversi', async () => {
            await page.setViewportSize({ width: 320, height: 568 });
            await login(page);
            const pair = await connect(page, peer);
            await uploadTone(peer, second);
            await saved(page);
            if (kind === 'MP3') await uploadTone(page, first);
            else await record(page);
            return pair;
          });
        await test.step('When avvio il primo audio', () => play(page, first));
        await test.step('Then compare subito un lettore e i comandi restano dentro la bolla', async () => {
          await expectPlayer(page, first);
          if (kind === 'vocale') {
            const article = page.getByRole('article');
            const speed = article.getByRole('button', {
              name: 'Velocità di riproduzione',
            });
            const right = (el: Element) => el.getBoundingClientRect().right;
            expect(await speed.evaluate(right)).toBeLessThanOrEqual(
              await article.evaluate(right),
            );
          }
        });
        const before = await clock(page);
        await test.step('When torno all’elenco e passo alla chat del contatto', async () => {
          await backToList(page);
          await expectPlayer(page, first);
          await contact.click();
          await expect(
            page.getByRole('heading', { name: peerName }),
          ).toBeVisible();
        });
        await test.step('Then il primo audio continua nella nuova chat', async () => {
          await expectPlayer(page, first);
          expect(await clock(page)).toBeGreaterThanOrEqual(before);
          await progressing(page, await clock(page));
        });
        await test.step('When avvio l’MP3 ricevuto dal contatto', () =>
          play(page, second));
        await test.step('Then il nuovo MP3 sostituisce il primo e si può chiudere', async () => {
          await expectPlayer(page, second);
          await expect(player(page).getByText(first)).toHaveCount(0);
          await progressing(page, await clock(page));
          await stop(page);
        });
      } finally {
        await peer.close();
      }
    },
  );
}

test('MP3 • riproduzione oltre la finestra di 160 messaggi', async ({
  page,
}) => {
  const title = 'Inizio.mp3';
  const original = page.getByRole('article').filter({ hasText: title });
  await test.step('Given un MP3 in riproduzione nella prima nota', async () => {
    await login(page);
    await saved(page);
    await uploadTone(page, title);
    await play(page, title);
  });
  const before = await clock(page);
  await test.step('When oltre 160 messaggi spostano la nota fuori dalla finestra', async () => {
    const composer = page.getByRole('textbox', { name: 'Messaggio' });
    for (let index = 1; index <= 162; index += 1) {
      await composer.fill('Nota ' + index);
      await composer.press('Enter');
    }
    await expect(page.getByText('Nota 162', { exact: true })).toBeInViewport();
    await expect(original).toHaveCount(0);
  });
  await test.step('Then il tempo avanza e il titolo riporta alla nota iniziale', async () => {
    await expectPlayer(page, title);
    await progressing(page, before);
    await player(page)
      .getByRole('button', { name: /Mostra nella chat/ })
      .click();
    await expect(original).toBeInViewport();
    await progressing(page, await clock(page));
    await stop(page);
  });
});

test('MP3 • continuità al cambio di scheda e rilascio del lettore a fine brano', async ({
  page,
}) => {
  const title = 'Fondo.mp3';
  await test.step('Given un brano già avviato', async () => {
    await login(page);
    await saved(page);
    await uploadTone(page, title);
    await play(page, title);
  });
  const before = await clock(page);
  const other =
    await test.step('When porto in primo piano un’altra scheda', async () => {
      const tab = await page.context().newPage();
      await tab.bringToFront();
      return tab;
    });
  await test.step('Then il tempo avanza anche prima del ritorno a Tacitus', async () => {
    const visibility = await page.evaluate(() => document.visibilityState);
    test
      .info()
      .annotations.push({ type: 'visibilityState', description: visibility });
    await progressing(page, before + 0.7);
    const during = await clock(page);
    await other.close();
    await page.bringToFront();
    await expectPlayer(page, title);
    await progressing(page, during);
  });
  await test.step('When raggiungo la fine del brano', async () => {
    await player(page).getByRole('slider').press('End');
  });
  await test.step('Then il lettore si chiude e il messaggio è nuovamente riproducibile', async () => {
    await expect(player(page)).toHaveCount(0);
    await expect.poll(() => playing(page)).toEqual([]);
    await expect(
      page.getByRole('button', { name: 'Riproduci audio ' + title }),
    ).toBeVisible();
  });
});
