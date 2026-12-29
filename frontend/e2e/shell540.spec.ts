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
  await settingsButton(page).click();
  const settings = page.getByRole('dialog', { name: /Impostazioni/ });
  const id = await settings.getByRole('code').innerText();
  await page.keyboard.press('Escape');
  return id;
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
