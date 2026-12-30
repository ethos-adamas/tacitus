import { expect, test, type Browser, type Page } from '@playwright/test';
import { composer, register, saved, startChat } from './input550-user.js';
import { enablePreviews } from './settingsNavigation.js';

test.use({ viewport: { width: 1440, height: 900 }, locale: 'it-IT' });

const contact = (page: Page) =>
  page.getByRole('complementary').getByRole('button', { name: /amica/ });
const setup = async (page: Page, browser: Browser) => {
  await register(page, 'scrivente');
  await enablePreviews(page);
  const friend = await startChat(page, browser);
  await composer(friend).fill('Ci vediamo domani');
  await composer(friend).press('Enter');
  await expect(contact(page)).toContainText('Ci vediamo domani');
  return friend;
};

test('la bozza compare solo dopo tre secondi di inattività dall’ultimo tasto', async ({
  page,
  browser,
}) => {
  // Given a conversation with previews enabled and a visible last message
  const friend = await setup(page, browser);
  try {
    const row = contact(page);
    const field = composer(page);
    // When typing resumes after a brief pause
    await field.pressSequentially('Buon');
    await page.waitForTimeout(1200);
    await expect(row).not.toContainText('Bozza', { timeout: 100 });
    await field.pressSequentially(' viaggio');
    // Then the previous message survives the initial deadline and the new draft appears after the second one
    await page.waitForTimeout(2700);
    await expect(row).toContainText('Ci vediamo domani', { timeout: 100 });
    await expect(row).not.toContainText('Bozza', { timeout: 100 });
    await expect(row).toContainText(/Bozza.*Buon viaggio/s, { timeout: 1000 });
  } finally {
    await friend.close();
  }
});

test('solo la parola Bozza è distinta dal testo e scompare non appena si cancella', async ({
  page,
  browser,
}) => {
  // Given the conversation contains a normal received message
  const friend = await setup(page, browser);
  try {
    const row = contact(page);
    const field = composer(page);
    // When the user pauses after editing
    await field.fill('Da finire');
    await expect(row).toContainText(/Bozza.*Da finire/s, { timeout: 4200 });
    // Then the label has its own visual emphasis
    const style = await row.evaluate(element => {
      const appearance = (part: string) => {
        const texts = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
        for (let node = texts.nextNode(); node; node = texts.nextNode()) {
          if (node.textContent?.includes(part) && node.parentElement) {
            const { color, fontWeight, backgroundColor, fontStyle } =
              getComputedStyle(node.parentElement);
            return { color, fontWeight, backgroundColor, fontStyle };
          }
        }
        throw new Error('Testo mancante ' + part);
      };
      return { label: appearance('Bozza'), content: appearance('Da finire') };
    });
    expect(style.label).not.toEqual(style.content);
    await field.press('End');
    await page.keyboard.type(' presto');
    await expect(row).not.toContainText('Bozza', { timeout: 500 });
    await field.clear();
    await expect(row).toContainText('Ci vediamo domani', { timeout: 500 });
    await expect(row).not.toContainText('Bozza');
    await page.waitForTimeout(3300);
    await expect(row).not.toContainText('Bozza');
  } finally {
    await friend.close();
  }
});

test('inviare prima dei tre secondi annulla la bozza in attesa', async ({
  page,
  browser,
}) => {
  // Given an unsent message
  const friend = await setup(page, browser);
  try {
    const row = contact(page);
    await composer(page).fill('Vengo in bici');
    // When the message is sent immediately
    await composer(page).press('Enter');
    // Then the sent message replaces any pending draft and it never reappears
    await expect(composer(page)).toHaveValue('');
    await expect(row).toContainText('Vengo in bici', { timeout: 1000 });
    await expect(row).not.toContainText('Bozza');
    await expect(
      friend.getByRole('article').getByText('Vengo in bici', { exact: true }),
    ).toBeVisible();
    await page.waitForTimeout(3300);
    await expect(row).not.toContainText('Bozza');
  } finally {
    await friend.close();
  }
});

test('la bozza si conserva al cambio chat e al ricaricamento prima dei tre secondi', async ({
  page,
  browser,
}) => {
  // Given a draft that is still being edited
  const friend = await setup(page, browser);
  try {
    await composer(page).fill('Prima riga\nSeconda');
    // When switching to another chat and back before the preview appears
    await saved(page).click();
    await expect(composer(page)).toHaveValue('');
    await contact(page).click();
    // Then the editor restores the full text, including the latest change after a reload
    await expect(composer(page)).toHaveValue('Prima riga\nSeconda');
    await composer(page).press('Control+End');
    await page.keyboard.type(' riga');
    // Allow local encrypted persistence to complete, well before the draft preview deadline.
    await page.waitForTimeout(1000);
    await expect(contact(page)).not.toContainText('Bozza');
    await page.reload();
    await contact(page).click();
    await expect(composer(page)).toHaveValue('Prima riga\nSeconda riga');
  } finally {
    await friend.close();
  }
});

test('una chat meno recente resta al suo posto durante la digitazione', async ({
  page,
  browser,
}) => {
  // Given another conversation is above the one being edited
  const friend = await setup(page, browser);
  const second = await startChat(page, browser, 'bianca');
  try {
    await composer(second).fill('Ultimo appuntamento');
    await composer(second).press('Enter');
    const recent = page
      .getByRole('complementary')
      .getByRole('button', { name: /bianca/ });
    await expect(recent).toContainText('Ultimo appuntamento');
    const older = contact(page);
    await older.click();
    const position = (row: typeof older) =>
      row.evaluate(el => el.getBoundingClientRect().y);
    await expect
      .poll(async () => (await position(older)) - (await position(recent)))
      .toBeGreaterThan(0);
    // When the user types individual characters without pausing
    for (const key of 'treno') {
      await composer(page).press(key);
      // Then the conversation never jumps above the most recent one
      expect(await position(older)).toBeGreaterThan(await position(recent));
      await expect(older).not.toContainText('Bozza');
    }
    await expect(older).toContainText(/Bozza.*treno/s, { timeout: 4200 });
  } finally {
    await second.close();
    await friend.close();
  }
});
