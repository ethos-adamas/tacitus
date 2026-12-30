import {
  backToSettings,
  enterCategory,
  openCategory,
  readTacitusId,
} from './settingsNavigation.js';
import {
  expect,
  test,
  type Browser,
  type Locator,
  type Page,
} from '@playwright/test';

const conversations = (page: Page) =>
  page.getByRole('complementary', { name: 'Conversazioni' });
const settingsButton = (page: Page) =>
  page.getByRole('button', { name: 'Impostazioni', exact: true });
const composer = (page: Page) =>
  page.getByRole('textbox', { name: 'Messaggio', exact: true });

const createIdentity = async (page: Page) => {
  const name = 'shell_' + crypto.randomUUID().replaceAll('-', '').slice(0, 12);
  await page.goto('/');
  await page.getByRole('textbox', { name: 'Nickname' }).fill(name);
  await page.getByRole('button', { name: 'Crea identità' }).click();
  await expect(conversations(page)).toBeVisible();
  return name;
};

test('GitHub rimane nella barra principale e scompare dalle impostazioni', async ({
  page,
}) => {
  // Given
  await createIdentity(page);
  const project = page.getByRole('main').getByRole('link', { name: /GitHub/i });
  await expect(project).toBeVisible();
  await expect(project).toHaveAttribute(
    'href',
    'https://github.com/ethos-adamas/tacitus',
  );

  // When
  await settingsButton(page).click();
  const settings = page.getByRole('dialog', { name: /Impostazioni/ });

  // Then
  await expect(settings).toBeVisible();
  await expect(settings.getByRole('link', { name: /GitHub/i })).toHaveCount(0);
  await expect(settings.getByRole('button', { name: /GitHub/i })).toHaveCount(
    0,
  );
});

const readId = async (page: Page) => {
  return readTacitusId(page);
};

const invite = async (page: Page, id: string) => {
  await conversations(page)
    .getByRole('button', { name: 'Aggiungi contatto' })
    .first()
    .click();
  await page.getByRole('textbox', { name: /Tacitus ID/ }).fill(id);
  await page.getByRole('button', { name: 'Aggiungi', exact: true }).click();
};

const addContact = async (page: Page, browser: Browser) => {
  const friend = await browser.newPage();
  const name = await createIdentity(friend);
  const contact = conversations(page).getByRole('button', {
    name: new RegExp(name),
  });
  await invite(page, await readId(friend));
  await invite(friend, await readId(page));
  await expect(contact).toHaveAccessibleName(/Online/);
  return { name, contact, friend };
};

const center = async (target: Locator) => {
  await expect(target).toBeVisible();
  const bounds = await target.boundingBox();
  if (!bounds) throw new Error('Riga del contatto non visibile');
  return { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 };
};

const hold = async (page: Page, target: Locator, touch: boolean) => {
  const point = await center(target);
  if (touch) {
    const input = await page.context().newCDPSession(page);
    await input.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [point],
    });
    await page.waitForTimeout(800);
    await input.send('Input.dispatchTouchEvent', {
      type: 'touchEnd',
      touchPoints: [],
    });
    await input.detach();
  } else {
    await page.mouse.move(point.x, point.y);
    await page.mouse.down();
    await page.waitForTimeout(800);
    await page.mouse.up();
  }
};

const activate = (target: Locator, touch: boolean) =>
  touch ? target.tap() : target.click();

test('Una pressione prolungata seleziona più chat senza aprirle', async ({
  page,
  browser,
  hasTouch,
}) => {
  // Given
  await createIdentity(page);
  const first = await addContact(page, browser);
  const second = await addContact(page, browser);
  const bar = conversations(page).getByRole('toolbar', {
    name: /chat selezionate/,
  });
  await expect
    .soft(conversations(page).getByRole('button', { name: 'Seleziona chat' }))
    .toHaveCount(0, { timeout: 500 });

  // When
  await hold(page, first.contact, hasTouch);

  // Then
  await expect(bar).toBeVisible({ timeout: 2000 });
  await expect(
    bar.getByRole('heading', { name: '1 selezionata' }),
  ).toBeVisible();
  await expect(composer(page)).toBeHidden();
  await activate(second.contact, hasTouch);
  await expect(
    bar.getByRole('heading', { name: '2 selezionate' }),
  ).toBeVisible();
  await expect(composer(page)).toBeHidden();
  await activate(
    bar.getByRole('button', { name: 'Annulla selezione' }),
    hasTouch,
  );
  await expect(bar).toBeHidden();
  await activate(first.contact, hasTouch);
  await expect(composer(page)).toBeVisible();
});

const preferences = async (page: Page, privacy: boolean) => {
  await openCategory(page, 'Aspetto e chat');
  await page
    .getByRole('checkbox', { name: 'Anteprima ultimo messaggio' })
    .check();
  await backToSettings(page);
  await enterCategory(page, 'Privacy e sicurezza');
  await page
    .getByRole('checkbox', { name: 'Ultra Privacy' })
    .setChecked(privacy);
  await page.keyboard.press('Escape');
};

const send = async (page: Page, text: string) => {
  await composer(page).fill(text);
  await page.getByRole('button', { name: 'Invia', exact: true }).click();
  await expect(composer(page)).toHaveValue('');
};

test('Ultra Privacy lascia leggibili identità, contatti, anteprime, titolo e bozza', async ({
  page,
  browser,
  hasTouch,
}) => {
  // Given
  const self = await createIdentity(page);
  const { name, contact, friend } = await addContact(page, browser);
  await preferences(page, false);
  await conversations(friend)
    .getByRole('button', { name: new RegExp(self) })
    .click();
  const preview = 'La passeggiata di domani';
  await send(friend, preview);
  await expect(contact).toContainText(preview);
  await page.mouse.move(0, 0);
  const before = await contact.screenshot();

  // When
  await preferences(page, true);

  // Keep the pointer clear of the row after closing the category.
  await page.mouse.move(0, 0);
  // Then
  await expect
    .soft(page.getByRole('button', { name: new RegExp(self) }))
    .toBeVisible({ timeout: 1000 });
  await expect(contact).toBeVisible({ timeout: 1000 });
  await expect(contact).toContainText(preview);
  await expect
    .poll(async () => before.equals(await contact.screenshot()))
    .toBe(true);
  await activate(contact, hasTouch);
  await expect(page.getByRole('heading', { name })).toBeVisible();
  await composer(page).fill('Mia bozza');
  await composer(page).blur();
  await expect(composer(page)).toHaveValue('Mia bozza');
});

test('Ultra Privacy copre soltanto il contenuto con pulviscolo animato e svela un messaggio alla volta', async ({
  page,
  browser,
  hasTouch,
}) => {
  // Given
  const self = await createIdentity(page);
  const { contact, friend } = await addContact(page, browser);
  await conversations(friend)
    .getByRole('button', { name: new RegExp(self) })
    .click();
  const incoming = 'Pomeriggio al parco';
  const outgoing = 'Ci vediamo al cancello';
  await send(friend, incoming);
  await activate(contact, hasTouch);
  await send(page, outgoing);
  const messages = page.getByRole('article');
  const first = messages.first();
  const last = messages.last();
  await expect(messages).toHaveCount(2);
  await expect(first.getByRole('paragraph')).toHaveText(incoming);
  await expect(last.getByRole('paragraph')).toHaveText(outgoing);
  if (hasTouch)
    await page.getByRole('button', { name: 'Torna alle conversazioni' }).tap();

  // When
  await preferences(page, true);
  if (hasTouch) await activate(contact, true);
  await page.mouse.move(0, 0);

  // Then
  await expect(first.getByRole('paragraph')).toBeHidden();
  await expect(last.getByRole('paragraph')).toBeHidden();
  await expect(first.getByRole('time')).toBeVisible({ timeout: 1000 });
  const frame = await first.screenshot({ animations: 'allow' });
  await expect
    .poll(
      async () => frame.equals(await first.screenshot({ animations: 'allow' })),
      { timeout: 1600 },
    )
    .toBe(false);
  if (!hasTouch) {
    await first.hover();
    await page.waitForTimeout(500);
    await expect(first.getByRole('paragraph')).toBeHidden();
  }
  await activate(first, hasTouch);
  await page.mouse.move(0, 0);
  await expect(first.getByRole('paragraph')).toHaveText(incoming);
  await expect(last.getByRole('paragraph')).toBeHidden();
  await activate(last, hasTouch);
  await expect(last.getByRole('paragraph')).toHaveText(outgoing);
  await expect(first.getByRole('paragraph')).toBeHidden();
});
