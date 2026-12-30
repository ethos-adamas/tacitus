import { expect, type Browser, type Page } from '@playwright/test';

export const composer = (page: Page) =>
  page.getByRole('textbox', { name: 'Messaggio', exact: true });
export const saved = (page: Page) =>
  page.getByRole('button', { name: /^Messaggi salvati \(/ });
export const share = (page: Page) =>
  page.getByRole('button', { name: 'Condividi il tuo contatto' });
export const format = (page: Page) =>
  page.getByRole('toolbar', { name: 'Formatta la selezione' });

export const register = async (page: Page, nickname: string) => {
  await page.goto('/');
  await page.getByRole('textbox', { name: 'Nickname' }).fill(nickname);
  await page.getByRole('button', { name: 'Crea identità' }).click();
  await expect(saved(page)).toBeVisible();
};

export const startChat = async (
  page: Page,
  browser: Browser,
  nickname = 'amica',
) => {
  const friend = await browser.newPage({
    baseURL: page.url(),
    locale: 'it-IT',
  });
  await register(friend, nickname);
  await share(page).click();
  const id = await page.getByRole('dialog').getByRole('code').innerText();
  await page.keyboard.press('Escape');
  const sidebar = friend.getByRole('complementary', { name: 'Conversazioni' });
  await sidebar
    .getByRole('button', { name: 'Aggiungi contatto' })
    .first()
    .click();
  await friend.getByRole('textbox', { name: 'Tacitus ID' }).fill(id);
  await friend.getByRole('button', { name: 'Aggiungi', exact: true }).click();
  await page
    .getByRole('button', { name: 'Accetta', exact: true })
    .click({ timeout: 15_000 });
  await sidebar
    .getByRole('button', { name: /^scrivente,/ })
    .click({ timeout: 15_000 });
  await expect(composer(page)).toBeVisible();
  await expect(composer(friend)).toBeVisible();
  return friend;
};
