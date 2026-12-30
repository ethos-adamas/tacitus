import type { Page } from '@playwright/test';
import { button, contacts, expect, test } from './scenarios.js';

const group = async (page: Page, peer: Page) => {
  const members = await contacts(page, peer);
  await button(page, 'Crea gruppo').click();
  const form = page.getByRole('dialog', { name: 'Crea gruppo' });
  await form
    .getByRole('textbox', { name: 'Nome del gruppo' })
    .fill('Pausa pranzo');
  await form.getByRole('checkbox', { name: members.guest }).check();
  await form.getByRole('button', { name: 'Crea gruppo' }).click();
  await button(peer, 'Accetta').click();
  await button(peer, /^Pausa pranzo,/).click();
  await expect(
    page.getByRole('heading', { name: 'Pausa pranzo' }),
  ).toBeVisible();
  await expect(
    peer.getByRole('heading', { name: 'Pausa pranzo' }),
  ).toBeVisible();
  await expect(button(page, /^Pausa pranzo, 2 online/)).toBeVisible();
  return members;
};

const composePoll = async (page: Page) => {
  await button(page, 'Allega').click();
  await page.getByRole('menuitem', { name: 'Sondaggio' }).click();
  await page.getByRole('textbox', { name: 'Domanda' }).fill('Dove mangiamo?');
  await page.getByRole('textbox', { name: 'Opzione 1' }).fill('Parco');
  await page.getByRole('textbox', { name: 'Opzione 2' }).fill('Centro');
  return page.getByRole('checkbox', { name: 'Consenti più risposte' });
};

const poll = (page: Page) => page.getByRole('region', { name: /Sondaggio/ });
const choice = (page: Page, answer: string) =>
  poll(page).getByRole('button', { name: new RegExp('^' + answer) });

// On the second device, follow only the widest horizontal strip of changed
// pixels. This excludes the focus ring, checkmark and percentage text.
const barProgress = (page: Page, frames: Buffer[]) =>
  page.evaluate(
    async pngs => {
      const images = await Promise.all(
        pngs.map(async png => {
          const image = new Image();
          image.src = 'data:image/png;base64,' + png;
          await image.decode();
          const canvas = document.createElement('canvas');
          canvas.width = image.width;
          canvas.height = image.height;
          const context = canvas.getContext('2d')!;
          context.drawImage(image, 0, 0);
          return context.getImageData(0, 0, image.width, image.height);
        }),
      );
      const { width, height, data: start } = images[0];
      const end = images[images.length - 1].data;
      const distance = (
        a: Uint8ClampedArray,
        b: Uint8ClampedArray,
        i: number,
      ) =>
        Math.abs(a[i] - b[i]) +
        Math.abs(a[i + 1] - b[i + 1]) +
        Math.abs(a[i + 2] - b[i + 2]);
      let bar: number[] = [];
      for (let y = 0; y < height; y++) {
        const row = [];
        for (let x = 0; x < width; x++) {
          const i = (y * width + x) * 4;
          if (distance(start, end, i) > 60) row.push(i);
        }
        if (row.length > bar.length) bar = row;
      }
      if (bar.length < width / 2) return [];
      return images.map(
        ({ data }) =>
          bar.filter(i => distance(end, data, i) < distance(start, data, i))
            .length / bar.length,
      );
    },
    frames.map(frame => frame.toString('base64')),
  );

test.describe('Sondaggi di gruppo', () => {
  test.use({
    reducedMotion: 'no-preference',
    isMobile: false,
    hasTouch: false,
    deviceScaleFactor: 1,
    viewport: { width: 1200, height: 800 },
  });

  test('#2 · una risposta sostituisce la precedente nel sondaggio singolo', async ({
    page,
    peer,
  }) => {
    // Given
    await group(page, peer);
    await composePoll(page);
    await button(page, 'Invia sondaggio').click();

    // When
    await choice(peer, 'Parco').click();
    await expect(choice(page, 'Parco')).toContainText('100%');
    await choice(peer, 'Centro').click();

    // Then
    await expect(choice(page, 'Centro')).toContainText('100%');
    await expect(choice(page, 'Parco')).toContainText(/\b0%/);
    await expect(choice(peer, 'Centro')).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(choice(peer, 'Parco')).toHaveAttribute(
      'aria-pressed',
      'false',
    );
  });

  test('#2 · la barra dei risultati si riempie progressivamente al voto', async ({
    page,
    peer,
  }, info) => {
    // Given
    await group(page, peer);
    await composePoll(page);
    await button(page, 'Invia sondaggio').click();
    const result = choice(page, 'Parco');
    await expect(choice(peer, 'Parco')).toBeVisible();
    await expect(result).toBeVisible();
    const capture = () => result.screenshot({ scale: 'css' });
    const frames = [await capture()];

    // When
    await choice(peer, 'Parco').click();
    const until = Date.now() + 900;
    while (Date.now() < until) frames.push(await capture());

    // Then
    await expect(result).toContainText('100%');
    const progress = await barProgress(page, frames);
    await info.attach('riempimento-barra', {
      contentType: 'application/json',
      body: JSON.stringify(progress),
    });
    expect(
      progress.some(fraction => fraction > 0.02 && fraction < 0.98),
      JSON.stringify(progress),
    ).toBe(true);
  });

  test('#2 · due votanti vedono le scelte di ciascuno, anche con più risposte', async ({
    page,
    peer,
  }) => {
    // Given
    const { creator, guest } = await group(page, peer);
    const multiple = await composePoll(page);
    await expect(multiple).not.toBeChecked();
    await multiple.check();
    await button(page, 'Invia sondaggio').click();

    // When
    await choice(peer, 'Parco').click();
    await expect(choice(page, 'Parco')).toContainText('100%');
    await choice(peer, 'Centro').click();
    await expect(choice(page, 'Centro')).toContainText('100%');
    await choice(page, 'Parco').click();

    // Then
    await expect(choice(peer, 'Parco')).toHaveAttribute('aria-pressed', 'true');
    await expect(choice(peer, 'Centro')).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(choice(peer, 'Parco')).toContainText('100%');
    await expect(choice(peer, 'Centro')).toContainText('50%');
    await button(peer, /Chi ha votato/).click();
    const park = poll(peer).getByRole('list', { name: 'Parco' });
    const downtown = poll(peer).getByRole('list', { name: 'Centro' });
    await expect(park.getByText(creator, { exact: true })).toBeVisible();
    await expect(park.getByText('Tu', { exact: true })).toBeVisible();
    await expect(downtown.getByText('Tu', { exact: true })).toBeVisible();
    await expect(downtown.getByRole('listitem')).toHaveCount(1);
    await button(page, /Chi ha votato/).click();
    await expect(poll(page).getByText(guest, { exact: true })).toHaveCount(2);

    // When
    await choice(peer, 'Parco').click();

    // Then
    await expect(choice(page, 'Parco')).toContainText('50%');
    await expect(choice(page, 'Centro')).toContainText('50%');
    await expect(choice(peer, 'Parco')).toHaveAttribute(
      'aria-pressed',
      'false',
    );
    await expect(choice(peer, 'Centro')).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(park.getByRole('listitem')).toHaveCount(1);
    await expect(park.getByText(creator, { exact: true })).toBeVisible();
    await expect(poll(page).getByText(guest, { exact: true })).toHaveCount(1);
  });
});
