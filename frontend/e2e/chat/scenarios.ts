import { expect, test as base, type Page } from '@playwright/test';

export { expect };

export const test = base.extend<{ peer: Page }>({
  peer: async ({ browser }, provide) => {
    const peer = await browser.newPage({
      viewport: { width: 1200, height: 800 },
    });
    try {
      await provide(peer);
    } finally {
      await peer.context().close();
    }
  },
});

export const button = (page: Page, name: string | RegExp) =>
  page.getByRole('button', { name, exact: typeof name === 'string' });

export const identity = async (page: Page, prefix: string) => {
  const name =
    prefix + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  await page.goto('/');
  await page.getByRole('textbox', { name: 'Nickname' }).fill(name);
  await button(page, 'Crea identità').click();
  await expect(button(page, /^Messaggi salvati/)).toBeVisible();
  return name;
};

export const contacts = async (page: Page, peer: Page) => {
  const [creator, guest] = await Promise.all([
    identity(page, 'alba'),
    identity(peer, 'luna'),
  ]);
  await button(peer, 'Condividi il tuo contatto').click();
  const id = await peer.getByRole('dialog').getByRole('code').innerText();
  await peer.keyboard.press('Escape');
  await button(page, 'Aggiungi contatto').first().click();
  await page.getByRole('textbox', { name: 'Tacitus ID' }).fill(id);
  await button(page, 'Aggiungi').click();
  await button(peer, 'Accetta').click();
  await button(page, new RegExp('^' + guest + ',')).click();
  await expect(page.getByRole('heading', { name: guest })).toBeVisible();
  await expect(peer.getByRole('heading', { name: creator })).toBeVisible();
  return { creator, guest };
};

export const sendMessage = async (page: Page, message: string) => {
  await page.getByRole('textbox', { name: 'Messaggio' }).fill(message);
  await button(page, 'Invia').click();
};

export const chooseAttachment = async (page: Page, name: string) => {
  await button(page, 'Allega').click();
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.getByRole('menuitem', { name }).click(),
  ]);
  return chooser;
};
