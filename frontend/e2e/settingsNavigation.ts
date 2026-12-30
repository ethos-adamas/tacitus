import { expect, type Page } from '@playwright/test';

type SettingsCategory =
  | 'Identità'
  | 'Aspetto e chat'
  | 'Notifiche'
  | 'Dati e archiviazione'
  | 'Privacy e sicurezza';

export const settings = (page: Page) =>
  page.getByRole('dialog', { name: 'Impostazioni Tacitus', exact: true });
export const openSettings = async (page: Page) => {
  await page.getByLabel('Impostazioni', { exact: true }).click();
  await expect(settings(page)).toBeVisible();
};

export const enterCategory = async (page: Page, name: SettingsCategory) => {
  await settings(page).getByRole('button', { name, exact: true }).click();
};

export const openCategory = async (page: Page, name: SettingsCategory) => {
  await openSettings(page);
  await enterCategory(page, name);
};

export const backToSettings = async (page: Page) => {
  await page
    .getByRole('dialog')
    .getByRole('button', { name: /Indietro/i })
    .click();
  await expect(settings(page)).toBeVisible();
};

export const readTacitusId = async (page: Page) => {
  await openCategory(page, 'Identità');
  const id = (
    await page.getByRole('dialog').getByRole('code').innerText()
  ).trim();
  await page.keyboard.press('Escape');
  await expect(page.locator('.settings-panel')).toHaveCount(0);
  return id;
};

// The share dialog is available in all releases used for upgrade scenarios.
export const readSharedId = async (page: Page) => {
  await page
    .getByRole('button', { name: 'Condividi il tuo contatto', exact: true })
    .click();
  const id = await page.getByRole('dialog').getByRole('code').innerText();
  await page.keyboard.press('Escape');
  return id.trim();
};

export const enablePreviews = async (page: Page) => {
  await openCategory(page, 'Aspetto e chat');
  const preview = page.getByRole('checkbox', {
    name: 'Anteprima ultimo messaggio',
  });
  await preview.check();
  await expect(preview).toBeChecked();
  await page.keyboard.press('Escape');
};
