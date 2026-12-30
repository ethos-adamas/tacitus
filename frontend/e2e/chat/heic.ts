import { devices } from '@playwright/test';
import { readFileSync } from 'node:fs';
import {
  button,
  chooseAttachment,
  contacts,
  expect,
  test,
} from './scenarios.js';

const { viewport, userAgent, hasTouch, isMobile, deviceScaleFactor } =
  devices['iPhone 13'];

for (const mobile of [false, true]) {
  test.describe(mobile ? 'Galleria iPhone 13' : 'Galleria desktop', () => {
    if (mobile)
      test.use({ viewport, userAgent, hasTouch, isMobile, deviceScaleFactor });

    test('#4 · una foto HEIC si vede in anteprima e nella chat del destinatario', async ({
      page,
      peer,
    }) => {
      // Given
      await contacts(page, peer);
      const gallery = await chooseAttachment(page, 'Aggiungi foto');
      const formats = await gallery.element().getAttribute('accept');
      const buffer = readFileSync(new URL('./gallery.heic', import.meta.url));

      // When
      await gallery.setFiles({
        name: 'IMG_5001.HEIC',
        mimeType: 'image/heic',
        buffer,
      });

      // Then
      expect.soft(formats).toMatch(/image\/(?:heic|\*)|\.heic/i);
      const preview = page.getByRole('img', { name: 'Anteprima 1' });
      await preview
        .or(page.getByRole('alert'))
        .first()
        .waitFor({ timeout: 12_000 });
      await expect(page.getByRole('alert')).toHaveCount(0);
      await expect(preview).toBeVisible();

      // When
      await button(page, 'Invia album').click();
      await button(peer, 'Accetta foto').click();

      // Then
      await button(peer, 'Apri foto 1').click();
      const photo = peer
        .getByRole('dialog')
        .getByRole('img', { name: 'Foto 1' });
      await expect(photo).toBeVisible();
      await expect
        .poll(() => photo.evaluate((img: HTMLImageElement) => img.naturalWidth))
        .toBeGreaterThan(0);
      const photoBox = await photo.boundingBox();
      expect(photoBox!.width / photoBox!.height).toBeCloseTo(4 / 3, 1);
    });
  });
}
