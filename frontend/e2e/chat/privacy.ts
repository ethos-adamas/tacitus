import type { Page } from '@playwright/test';
import { button, expect, identity, sendMessage, test } from './scenarios.js';

// Read only the PNG frames. Group adjacent physical pixels by their position
// inside a CSS pixel. Upscaling a low-resolution mask introduces a repeating
// pattern of sharp and interpolated columns, even when the PNG itself is 3x.
const measureMask = async (page: Page, frames: Buffer[], dpr: number) =>
  page.evaluate(
    async ({ pngs, scale }) => {
      const [frame, next] = await Promise.all(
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
      const { width, height, data } = frame;
      const columns = Array.from({ length: scale }, () => ({
        n: 0,
        slope: 0,
        curvature: 0,
      }));
      let changed = 0;
      let borderChanges = 0;
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const i = 4 * (y * width + x);
          const different = Math.abs(data[i] - next.data[i]) > 4;
          if (x < 4 * scale || x >= width - 4 * scale || y < 4 * scale) {
            if (different) borderChanges++;
          }
          // Exclude the rounded bubble edge, margins and timestamp.
          if (
            x < 18 * scale ||
            x >= width - 18 * scale ||
            y < 15 * scale ||
            y >= height - 45 * scale
          )
            continue;
          if (different) changed++;
          const col = columns[x % scale];
          col.n++;
          col.slope += (data[i] - data[i - 4]) ** 2;
          col.curvature += (2 * data[i] - data[i - 4] - data[i + 4]) ** 2;
        }
      }
      const slope = columns.map(col => Math.sqrt(col.slope / col.n));
      const curvature = columns.map(col => Math.sqrt(col.curvature / col.n));
      const uniformity = (values: number[]) =>
        Math.min(...values) / Math.max(...values);
      return {
        width,
        height,
        borderChanges,
        slope,
        curvature,
        movingFraction:
          changed / columns.reduce((total, col) => total + col.n, 0),
        uniformity: Math.min(uniformity(slope), uniformity(curvature)),
      };
    },
    { pngs: frames.map(frame => frame.toString('base64')), scale: dpr },
  );

for (const dpr of [2, 3]) {
  test.describe('Ultra Privacy ' + dpr + '×', () => {
    test.use({
      viewport: { width: 390, height: 844 },
      deviceScaleFactor: dpr,
      reducedMotion: 'no-preference',
    });

    test('#1 · il velo ha dettagli alla densità dello schermo, resta nei bordi e scopre una nota alla volta', async ({
      page,
    }, info) => {
      // Given
      await identity(page, 'neve');
      await button(page, 'Impostazioni').click();
      await page.getByRole('checkbox', { name: 'Ultra Privacy' }).check();
      await page.keyboard.press('Escape');
      await button(page, /^Messaggi salvati/).click();
      await sendMessage(page, 'Prima nota riservata');
      await sendMessage(
        page,
        Array.from(
          { length: 6 },
          (_, index) => 'Nota ' + index + ' per la riunione',
        ).join('\n'),
      );
      const hidden = page.getByRole('article', { name: /Contenuto nascosto/ });
      await expect(hidden).toHaveCount(2);
      const notes = page.getByRole('article');
      const box = await notes.last().boundingBox();

      // When
      const first = await notes.last().screenshot({ scale: 'device' });
      await page.waitForTimeout(280);
      const second = await notes.last().screenshot({ scale: 'device' });
      await info.attach('velo-prima', {
        body: first,
        contentType: 'image/png',
      });
      await info.attach('velo-dopo', {
        body: second,
        contentType: 'image/png',
      });
      const metrics = await measureMask(page, [first, second], dpr);
      await info.attach('dettagli-fisici', {
        body: JSON.stringify(metrics),
        contentType: 'application/json',
      });

      // Then
      expect(metrics.width).toBeGreaterThanOrEqual(
        Math.floor(box!.width * dpr),
      );
      expect(metrics.movingFraction).toBeGreaterThan(0.03);
      expect(metrics.borderChanges).toBe(0);
      expect
        .soft(metrics.uniformity, JSON.stringify(metrics))
        .toBeGreaterThan(0.85);

      // When
      await notes.first().click();
      await expect(
        notes.first().getByText('Prima nota riservata'),
      ).toBeVisible();
      await expect(hidden).toHaveCount(1);
      await notes.last().click();

      // Then
      await expect(
        notes.last().getByText(/Nota 0 per la riunione/),
      ).toBeVisible();
      await expect(notes.first()).toHaveAccessibleName(/Contenuto nascosto/);
      await expect(hidden).toHaveCount(1);
    });
  });
}
