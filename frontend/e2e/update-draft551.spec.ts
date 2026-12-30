import { expect, type Page } from '@playwright/test';
import { test } from './compiledApp.js';

test.use({ viewport: { width: 1440, height: 900 }, locale: 'it-IT' });
import { composer, register, startChat } from './input550-user.js';
import { enablePreviews } from './settingsNavigation.js';
import { group } from './group-user551.js';

const announceUpdate = async (page: Page, waitUntilReady: Promise<void>) => {
  let announced = false;
  await page.route('**/version.json*', async route => {
    if (announced) return route.continue();
    const response = await route.fetch();
    const release = await response.json();
    await waitUntilReady;
    announced = true;
    const version = release.version.replace(/\d+$/, (patch: string) =>
      String(Number(patch) + 1),
    );
    await route.fulfill({
      response,
      json: { ...release, version, buildId: version + '-' + Date.now() },
    });
  });
  return () => announced;
};

test('un aggiornamento automatico preserva anche l’ultimo tasto della bozza', async ({
  page,
  browser,
}) => {
  // Given a conversation and a server announcing a newer build at the next version check
  await register(page, 'scrivente');
  await enablePreviews(page);
  const friend = await startChat(page, browser);
  try {
    const announced = await announceUpdate(page, Promise.resolve());
    await composer(page).fill('Ci vediamo alle ');
    const checked = page.waitForResponse(
      response => response.url().includes('/version.json'),
      { timeout: 5000 },
    );
    const refreshed = page.waitForEvent('load', { timeout: 10_000 });
    // When the app checks for updates as connectivity returns just after the final keystroke
    await page.keyboard.press('9');
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await Promise.all([checked, refreshed]);
    // Then the update really reloaded the page and the same conversation still contains the draft
    expect(announced()).toBeTruthy();
    await page
      .getByRole('complementary')
      .getByRole('button', { name: /amica/ })
      .click();
    await expect(composer(page)).toHaveValue('Ci vediamo alle 9');
  } finally {
    await friend.close();
  }
});

test('la bozza di gruppo include quanto scritto durante il controllo di versione', async ({
  page,
  browser,
}) => {
  // Given an active group and a version request waiting for the server
  const conversation = await group(page, browser, 3);
  try {
    let reply!: () => void;
    const ready = new Promise<void>(resolve => {
      reply = resolve;
    });
    const announced = await announceUpdate(page, ready);
    const input = composer(page);
    await input.fill('Ritrovo ');
    const checking = page.waitForRequest(
      request => request.url().includes('/version.json'),
      { timeout: 5000 },
    );
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await checking;
    // When edits arrive while the check is still pending and the server then announces an update
    await page.keyboard.type('in stazione alle dieci');
    const refreshed = page.waitForEvent('load', { timeout: 10_000 });
    reply();
    await refreshed;
    // Then the group still contains the exact unsent text after the automatic reload
    expect(announced()).toBeTruthy();
    await page
      .getByRole('complementary')
      .getByRole('button', { name: /^Viaggio,/ })
      .click();
    await expect(composer(page)).toHaveValue('Ritrovo in stazione alle dieci');
  } finally {
    await conversation.close();
  }
});
