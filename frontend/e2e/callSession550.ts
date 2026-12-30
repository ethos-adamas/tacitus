import { expect, devices, type Browser, type Page } from '@playwright/test';
export const mediaArgs = [
  '--use-fake-device-for-media-stream=fps=30',
  '--use-fake-ui-for-media-stream',
  '--auto-select-desktop-capture-source=Entire screen',
];

export const button = (page: Page, name: string | RegExp) =>
  page.getByRole('button', { name, exact: true });
export const region = (page: Page) =>
  page.getByRole('region', { name: /Chiamata con/ });
const register = async (page: Page, name: string) => {
  await page.goto('/');
  await page.getByRole('textbox', { name: 'Nickname' }).fill(name);
  await button(page, 'Crea identità').click();
  await button(page, 'Condividi il tuo contatto').waitFor();
};

const connect = async (mobile: Page, desktop: Page) => {
  await Promise.all([
    register(mobile, 'alice_phone'),
    register(desktop, 'bob_desk'),
  ]);
  await button(desktop, 'Condividi il tuo contatto').click();
  const id = await desktop.getByRole('dialog').getByRole('code').innerText();
  await button(desktop, 'Chiudi').first().click();
  await button(mobile, 'Aggiungi contatto').first().click();
  await mobile.getByRole('textbox', { name: 'Tacitus ID' }).fill(id);
  await button(mobile, 'Aggiungi').click();
  await button(desktop, 'Accetta').click();
  await button(mobile, /^bob_desk, Online/).click();
  await button(mobile, 'Avvia videochiamata').click();
  await button(desktop, 'Accetta videochiamata').click();
  await button(mobile, 'Espandi schermata chiamata').tap();
  for (const page of [mobile, desktop]) {
    await expect(region(page).getByRole('time')).toHaveText(/\d+:\d+/, {
      timeout: 15_000,
    });
  }
};

type PeerSetup = (mobile: Page, desktop: Page) => Promise<void>;
export const videoCall = async (
  browser: Browser,
  exercise: PeerSetup,
  setup?: PeerSetup,
) => {
  const mobile = await browser.newPage({
    ...devices['iPhone SE'],
    deviceScaleFactor: 1,
  });
  const desktop = await browser.newPage({
    ...devices['Desktop Chrome'],
    viewport: { width: 1280, height: 800 },
  });
  for (const page of [mobile, desktop]) page.setDefaultTimeout(7_500);
  try {
    await setup?.(mobile, desktop);
    await connect(mobile, desktop);
    await exercise(mobile, desktop);
    await button(mobile, 'Termina chiamata').tap();
    await expect(region(desktop)).toBeHidden({ timeout: 10_000 });
  } finally {
    await Promise.all([mobile.close(), desktop.close()]);
  }
};
