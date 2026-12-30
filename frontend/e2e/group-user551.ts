import { expect, type Browser, type Page } from '@playwright/test';
import { register, startChat } from './input550-user.js';

export const group = async (page: Page, browser: Browser, people: number) => {
  await register(page, 'scrivente');
  const peers: Page[] = [];
  for (let i = 1; i < people; i++)
    peers.push(await startChat(page, browser, 'socio_' + i));
  await page.getByRole('button', { name: 'Crea gruppo' }).click();
  const dialog = page.getByRole('dialog', { name: 'Crea gruppo' });
  await dialog
    .getByRole('textbox', { name: 'Nome del gruppo' })
    .fill('Viaggio');
  for (let i = 1; i < people; i++)
    await dialog.getByRole('checkbox', { name: 'socio_' + i }).check();
  await dialog.getByRole('button', { name: 'Crea gruppo' }).click();
  for (const peer of peers)
    await peer
      .getByRole('button', { name: 'Accetta', exact: true })
      .click({ timeout: 15_000 });
  await expect(
    page.getByRole('button', { name: 'Viaggio, ' + people + ' online' }),
  ).toBeVisible({ timeout: 15_000 });
  const member = peers[0];
  await member
    .getByRole('complementary')
    .getByRole('button', { name: /^Viaggio,/ })
    .click();
  await expect(member.getByRole('heading', { name: 'Viaggio' })).toBeVisible();
  return {
    member,
    close: async () => {
      await Promise.all(peers.map(peer => peer.close()));
    },
  };
};
