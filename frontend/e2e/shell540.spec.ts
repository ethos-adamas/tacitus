import {
  expect,
  test,
  type Page,
} from '@playwright/test';

const conversations = (page: Page) =>
  page.getByRole('complementary', { name: 'Conversazioni' });
const settingsButton = (page: Page) =>
  page.getByRole('button', { name: 'Impostazioni', exact: true });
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
