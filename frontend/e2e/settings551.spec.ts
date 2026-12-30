import { expect, test } from '@playwright/test';
import { register } from './input550-user.js';
import { openSettings, settings } from './settingsNavigation.js';

const categories = [
  'Identità',
  'Aspetto e chat',
  'Notifiche',
  'Privacy e sicurezza',
  'Dati e archiviazione',
];

for (const viewport of [
  { width: 1450, height: 850 },
  { width: 390, height: 844 },
]) {
  test.describe('impostazioni ' + viewport.width, () => {
    test.use({ viewport, locale: 'it-IT' });

    test('la schermata iniziale raccoglie le categorie e separa le singole opzioni', async ({
      page,
    }) => {
      // Given the profile and chat list are visible
      await register(page, 'scrivente');
      // When the user opens settings
      await openSettings(page);
      const home = settings(page);
      // Then the user can navigate by topic without scrolling through unrelated controls
      const size = await home.evaluate(element => ({
        height: element.clientHeight,
        total: element.scrollHeight,
      }));
      expect(size.total).toBeLessThanOrEqual(size.height + 1);
      await expect(home).toBeInViewport({ ratio: 1 });
      await expect(
        home.getByRole('button', { name: 'Cancella dati' }),
      ).toBeHidden();
      await expect(
        home.getByRole('checkbox', { name: 'Suono notifiche' }),
      ).toBeHidden();
      await expect(home.getByRole('combobox', { name: 'Tema' })).toBeHidden();
      for (const name of [...categories, 'Dispositivi']) {
        await expect(
          home.getByRole('button', { name, exact: true }),
        ).toBeInViewport({ ratio: 1 });
      }
    });

    test('si entra nelle sezioni e si torna all’indice senza perdere il punto di navigazione', async ({
      page,
    }) => {
      // Given a keyboard user on the settings index
      await register(page, 'scrivente');
      await openSettings(page);
      const home = settings(page);
      // When entering and leaving each category
      for (const name of categories) {
        const category = home.getByRole('button', { name, exact: true });
        await category.press('Enter');
        const detail = page.getByRole('dialog', { name, exact: true });
        const back = detail.getByRole('button', { name: 'Indietro' });
        // Then the relevant controls are reachable, and back returns to the same category
        await expect(back).toBeFocused();
        if (name === 'Identità') {
          await expect(
            detail.getByRole('button', { name: 'Mostra QR e link' }),
          ).toBeVisible();
          await expect(
            detail.getByRole('button', { name: 'Cambia nickname' }),
          ).toBeVisible();
        } else if (name === 'Aspetto e chat') {
          await expect(
            detail.getByRole('combobox', { name: 'Tema' }),
          ).toBeVisible();
          await detail
            .getByRole('checkbox', { name: 'Anteprima ultimo messaggio' })
            .check();
        } else if (name === 'Notifiche') {
          await expect(
            detail.getByRole('checkbox', { name: 'Notifiche', exact: true }),
          ).toBeVisible();
          await expect(
            detail.getByRole('checkbox', { name: 'Suono notifiche' }),
          ).toBeVisible();
        } else if (name === 'Privacy e sicurezza') {
          await expect(
            detail.getByRole('checkbox', { name: 'Ultra Privacy' }),
          ).toBeVisible();
          await expect(
            detail.getByRole('button', { name: 'Blocco con passcode' }),
          ).toBeVisible();
        } else {
          await expect(
            detail.getByRole('checkbox', { name: 'Ricevi foto e file' }),
          ).toBeVisible();
          await expect(
            detail.getByRole('button', { name: 'Gestisci spazio' }),
          ).toBeVisible();
          await expect(
            detail.getByRole('button', { name: 'Cancella dati' }),
          ).toBeVisible();
        }
        await back.press('Enter');
        await expect(category).toBeFocused();
      }
      await home.getByRole('button', { name: 'Aspetto e chat' }).click();
      await expect(
        page.getByRole('checkbox', { name: 'Anteprima ultimo messaggio' }),
      ).toBeChecked();
      await page.keyboard.press('Escape');
      await expect(page.getByRole('dialog')).toBeHidden();
      await openSettings(page);
      await home.getByRole('button', { name: 'Dispositivi' }).click();
      const devices = page.getByRole('dialog', {
        name: 'Dispositivi',
        exact: true,
      });
      await expect(devices).toBeVisible();
      await devices.getByRole('button', { name: 'Chiudi' }).first().click();
      await expect(devices).toBeHidden();
    });
  });
}
