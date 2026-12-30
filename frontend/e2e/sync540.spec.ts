import { openCategory, readSharedId } from './settingsNavigation.js';
import { resolve } from 'node:path';
import { test } from './compiledApp.js';
import {
  chromium,
  expect,
  type Browser,
  type Locator,
  type Page,
} from '@playwright/test';

const alice = 'alice_rosa';
const bea = 'bea_verde';
const message = 'Partiamo da Roma';
const personalNote = 'Prenota il treno';

test('11 · foto profilo locale, invio, recupero dopo assenza e rimozione', async ({
  browser,
  page,
}) => {
  // Given
  await register(page, alice);
  await openProfile(page);
  // When
  await choosePhoto(page);
  // Then
  await expectOwnPhoto(page);
  await restart(page);
  await expectOwnPhoto(page);

  // Given
  const other = await pairDevice(browser, page);
  const contact = await addRecipient(browser, page);
  await expectOwnPhoto(other);
  await openChat(page, bea);
  await sendMessage(page, 'Buongiorno');
  await expectNote(contact, 'Buongiorno');
  await expectContactPhoto(contact, alice);

  // When
  await goOffline(contact);
  await goOffline(other);
  await backToList(page);
  await openProfile(page);
  await removePhoto(page);
  await expectNoOwnPhoto(page);
  await reconnect(contact);
  await reconnect(other);

  // Then
  await expectNoContactPhoto(contact, alice);
  await expectNoOwnPhoto(other);
  await restart(page);
  await expectNoOwnPhoto(page);
});

test('9 · il secondo dispositivo conserva la provenienza dei messaggi salvati dopo il riavvio', async ({
  browser,
  page,
}) => {
  // Given
  await register(page, alice);
  const sender = await addRecipient(browser, page);
  const other = await pairDevice(browser, page);
  await sendMessage(sender, message);

  // When
  await saveChatMessage(page);
  await openSaved(page);
  await expectSource(page);
  await openSaved(other);
  await expectNote(other, message);

  // Then
  await expectSource(other);
  await restart(other);
  await openSaved(other);
  await expectSource(other);
  await jumpToOriginal(other);
});

test('10 · nome e avatar della fonte a sinistra, nota personale a destra e ritorno al messaggio originale', async ({
  browser,
  page,
}) => {
  // Given
  await register(page, alice);
  const sender = await addRecipient(browser, page);
  await sendMessage(sender, message);

  // When
  await saveChatMessage(page);
  await openSaved(page);
  await sendMessage(page, personalNote);

  // Then
  await expectSource(page);
  await expectReceivedLayout(page);
  await jumpToOriginal(page);
});

const register = async (page: Page, nickname: string) => {
  await page.goto('/');
  await page.getByRole('textbox', { name: 'Nickname' }).fill(nickname);
  await page.getByRole('button', { name: 'Crea identità' }).click();
  await expect(
    page.getByRole('button', { name: /Messaggi salvati/ }),
  ).toBeVisible();
};

const profile = (page: Page) =>
  page.getByRole('dialog', { name: 'Identità', exact: true });
const openProfile = async (page: Page) => {
  if (!(await profile(page).isVisible())) await openCategory(page, 'Identità');
  await expect(profile(page)).toBeVisible();
};

const choosePhoto = async (page: Page, invert = false) => {
  const change = profile(page).getByRole('button', {
    name: /^(Aggiungi|Cambia) foto$/,
  });
  await expect(change).toBeVisible({ timeout: 2_500 });
  const choose = page.waitForEvent('filechooser');
  await change.click();
  // Due colori riconoscibili anche dopo il ridimensionamento e la ricompressione.
  const png = await page.evaluate(invert => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 96;
    const brush = canvas.getContext('2d')!;
    brush.fillStyle = invert ? '#1023ff' : '#fa1510';
    brush.fillRect(0, 0, 48, 96);
    brush.fillStyle = invert ? '#fa1510' : '#1023ff';
    brush.fillRect(48, 0, 48, 96);
    return canvas.toDataURL('image/png').split(',')[1];
  }, invert);
  await (
    await choose
  ).setFiles({
    name: 'profilo.png',
    mimeType: 'image/png',
    buffer: Buffer.from(png, 'base64'),
  });
  const preview = page.getByRole('dialog', { name: 'Foto profilo' });
  await expect(preview.getByRole('img', { name: /Anteprima/ })).toBeVisible();
  await preview.getByRole('button', { name: 'Salva foto' }).click();
  await expect(preview).toBeHidden();
};

const readPixels = async (page: Page, screenshot: Buffer) =>
  page.evaluate(async png => {
    const image = await createImageBitmap(
      new Blob([Uint8Array.from(atob(png), c => c.charCodeAt(0))], {
        type: 'image/png',
      }),
    );
    const { width, height } = image;
    const screen = new OffscreenCanvas(width, height).getContext('2d')!;
    screen.drawImage(image, 0, 0);
    image.close();
    return {
      pixels: Array.from(screen.getImageData(0, 0, width, height).data),
      width,
    };
  }, screenshot.toString('base64'));

const portrait = async (target: Locator) => {
  const { pixels, width } = await readPixels(
    target.page(),
    await target.screenshot({ scale: 'css' }),
  );
  let sumRed = 0;
  let sumBlue = 0;
  let red = 0;
  let blue = 0;
  for (let i = 0; i < pixels.length; i += 4) {
    // I contatti offline sono attenuati. Conta la dominante, non la luminosità.
    const r = pixels[i];
    const g = pixels[i + 1];
    const b = pixels[i + 2];
    if (r > g + 60 && r > b + 60) {
      red++;
      sumRed += (i / 4) % width;
    }
    if (b > r + 60 && b > g + 60) {
      blue++;
      sumBlue += (i / 4) % width;
    }
  }
  if (red <= 70 || blue <= 70) return 'none';
  return sumRed / red < sumBlue / blue ? 'red-blue' : 'blue-red';
};

const newClient = (browser: Browser) => {
  const { viewport, isMobile, hasTouch, userAgent, deviceScaleFactor } =
    test.info().project.use;
  return browser.newPage({
    viewport,
    isMobile,
    hasTouch,
    userAgent,
    deviceScaleFactor,
  });
};

const restart = async (page: Page) => {
  await page.reload();
  await expect(
    page.getByRole('button', { name: /Messaggi salvati/ }),
  ).toBeVisible();
};

const backToList = async (page: Page) => {
  if (await profile(page).isVisible()) await page.keyboard.press('Escape');
  const back = page.getByRole('button', { name: 'Torna alle conversazioni' });
  if (await back.isVisible()) await back.click();
};

const readId = async (page: Page) => {
  await backToList(page);
  return readSharedId(page);
};

const addContact = async (page: Page, id: string) => {
  await page.getByRole('button', { name: 'Aggiungi contatto' }).first().click();
  const modal = page.getByRole('dialog', { name: 'Aggiungi contatto' });
  await modal.getByRole('textbox', { name: 'Tacitus ID' }).fill(id);
  await modal.getByRole('button', { name: 'Aggiungi', exact: true }).click();
  await expect(modal).toBeHidden();
};

const addRecipient = async (browser: Browser, page: Page) => {
  const contact = await newClient(browser);
  await register(contact, bea);
  await backToList(page);
  const contactId = await readId(contact);
  await addContact(page, contactId);
  await contact.getByRole('button', { name: 'Accetta', exact: true }).click();
  await openChat(page, bea);
  await openChat(contact, alice);
  return contact;
};

const expectOwnPhoto = async (page: Page, present = true) => {
  await backToList(page);
  const avatar = page.getByRole('button', { name: /^Messaggi salvati / });
  await expect(avatar).toBeVisible();
  await expect.poll(() => portrait(avatar)).toBe(present ? 'red-blue' : 'none');
  await openProfile(page);
  const action = present ? 'Rimuovi foto' : 'Aggiungi foto';
  await expect(
    profile(page).getByRole('button', { name: action }),
  ).toBeVisible();
  await page.keyboard.press('Escape');
};

const expectNoOwnPhoto = (page: Page) => expectOwnPhoto(page, false);

const removePhoto = async (page: Page) => {
  await profile(page).getByRole('button', { name: 'Rimuovi foto' }).click();
  const confirm = page.getByRole('alertdialog');
  await confirm.getByRole('button', { name: 'Rimuovi foto' }).click();
  await expect(confirm).toBeHidden();
};

const reconnect = async (page: Page) => {
  await page.context().setOffline(false);
  await restart(page);
};

const expectContactPhoto = async (page: Page, name: string, present = true) => {
  await backToList(page);
  const contact = page
    .getByRole('complementary')
    .getByRole('button', { name: new RegExp('^' + name) });
  await expect(contact).toBeVisible();
  await expect
    .poll(() => portrait(contact))
    .toBe(present ? 'red-blue' : 'none');
};

const expectNoContactPhoto = (page: Page, name: string) =>
  expectContactPhoto(page, name, false);

const pairDevice = async (browser: Browser, page: Page, initialURL = '/') => {
  const other = await newClient(browser);
  await other.goto(initialURL);
  const id = await readId(page);
  await other.getByRole('tab', { name: 'Aggiungi dispositivo' }).click();
  await other.getByRole('textbox', { name: /Tacitus ID/ }).fill(id);
  await other
    .getByRole('textbox', { name: 'Nome di questo dispositivo' })
    .fill('Tablet');
  await other.getByRole('button', { name: 'Genera codice' }).click();
  const invitation = await other.getByRole('code').innerText();
  await page.getByLabel('Impostazioni', { exact: true }).click();
  await page.getByRole('button', { name: 'Dispositivi', exact: true }).click();
  await page
    .getByRole('textbox', { name: 'Codice dispositivo' })
    .fill(invitation);
  await page.getByRole('button', { name: 'Aggiungi dispositivo' }).click();
  await expect(
    page.getByRole('button', { name: 'Rimuovi Tablet' }),
  ).toBeVisible();
  await page.keyboard.press('Escape');
  const connect = other.getByRole('button', { name: 'Connetti ora' });
  if (await connect.isVisible()) await connect.click();
  await expect(
    other.getByRole('button', { name: /Messaggi salvati/ }),
  ).toBeVisible();
  return other;
};

const openChat = async (page: Page, name: string) => {
  const heading = page.getByRole('heading', { name, exact: true });
  if (!(await heading.isVisible())) {
    await backToList(page);
    await page
      .getByRole('complementary', { name: 'Conversazioni' })
      .getByRole('button', { name: new RegExp('^' + name) })
      .click();
  }
  await expect(heading).toBeVisible();
};

const note = (page: Page, text = message) =>
  page.getByRole('article').filter({ hasText: text });
const source = (page: Page) =>
  note(page).getByRole('button', { name: new RegExp(bea) });

const sendMessage = async (page: Page, text: string) => {
  await page
    .getByRole('textbox', { name: 'Messaggio', exact: true })
    .fill(text);
  await page.getByRole('button', { name: 'Invia', exact: true }).click();
  await expectNote(page, text);
};

const saveChatMessage = async (page: Page) => {
  await openChat(page, bea);
  await note(page).click({ button: 'right' });
  await page
    .getByRole('button', { name: 'Salva nei messaggi salvati' })
    .click();
  await expect(
    page.getByRole('dialog', { name: 'Azioni messaggio' }),
  ).toBeHidden();
};

const openSaved = async (page: Page) => {
  await backToList(page);
  await page.getByRole('button', { name: /^Messaggi salvati \(/ }).click();
  await expect(
    page.getByRole('heading', { name: 'Messaggi salvati' }),
  ).toBeVisible();
};

const expectNote = async (page: Page, text: string) => {
  await expect(note(page, text)).toBeVisible();
};

const expectSource = async (page: Page) => {
  await expectNote(page, message);
  await expect(source(page)).toBeVisible();
};

const jumpToOriginal = async (page: Page) => {
  await source(page).click();
  await expect(
    page.getByRole('heading', { name: bea, exact: true }),
  ).toBeVisible();
  await expect(note(page)).toBeInViewport();
  await expect(
    page.getByRole('button', { name: 'Torna alla posizione precedente' }),
  ).toBeVisible();
};

const expectReceivedLayout = async (page: Page) => {
  const from = await source(page).boundingBox();
  const received = await note(page).getByRole('paragraph').boundingBox();
  const own = await note(page, personalNote)
    .getByRole('paragraph')
    .boundingBox();
  if (!received || !from || !own)
    throw new Error('Messaggi salvati non visibili');
  expect(received.x + received.width).toBeLessThan(own.x);
  expect(from.y).toBeLessThan(received.y);
  // L'avatar è decorativo. Verifica visivamente che un disco sia presente a sinistra della bolla.
  const bubble = await note(page).boundingBox();
  if (!bubble) throw new Error('Messaggio non visibile');
  const clip = {
    x: Math.max(0, bubble.x - 52),
    y: bubble.y + bubble.height - 44,
    width: 48,
    height: 44,
  };
  const { pixels } = await readPixels(
    page,
    await page.screenshot({ clip, scale: 'css' }),
  );
  let ink = 0;
  for (let i = 0; i < pixels.length; i += 4) {
    const delta =
      Math.abs(pixels[i] - pixels[0]) +
      Math.abs(pixels[i + 1] - pixels[1]) +
      Math.abs(pixels[i + 2] - pixels[2]);
    if (delta > 90) ink++;
  }
  expect(ink).toBeGreaterThan(240);
};

test('9a · un nuovo dispositivo riceve la cronologia con la fonte delle note preesistenti', async ({
  browser,
  page,
}) => {
  // Given
  await register(page, alice);
  const sender = await addRecipient(browser, page);
  await sendMessage(sender, message);
  await saveChatMessage(page);
  await openSaved(page);
  await expectSource(page);

  // When
  const other = await pairDevice(browser, page);
  await openSaved(other);
  await expectNote(other, message);

  // Then
  await expectSource(other);
  await restart(other);
  await openSaved(other);
  await expectSource(other);
  await jumpToOriginal(other);
});

test('9b · il dispositivo offline recupera il messaggio salvato e il suo collegamento', async ({
  browser,
  page,
}) => {
  // Given
  await register(page, alice);
  const sender = await addRecipient(browser, page);
  const other = await pairDevice(browser, page);
  await goOffline(other);

  // When
  await sendMessage(sender, message);
  await saveChatMessage(page);
  await openSaved(page);
  await expectSource(page);
  await reconnect(other);
  await openSaved(other);
  await expectNote(other, message);

  // Then
  await expectSource(other);
  await restart(other);
  await openSaved(other);
  await expectSource(other);
  await jumpToOriginal(other);
});

const goOffline = async (page: Page) => {
  await page.context().setOffline(true);
  await page.reload();
  await expect(
    page.getByRole('button', { name: /Messaggi salvati.*Offline/ }),
  ).toBeVisible();
};

test('9c · la fonte di un proprio messaggio salvato è disponibile anche sul secondo dispositivo', async ({
  browser,
  page,
}) => {
  // Given
  await register(page, alice);
  await addRecipient(browser, page);
  const other = await pairDevice(browser, page);
  await openChat(page, bea);
  await sendMessage(page, message);

  // When
  await saveChatMessage(page);
  await openSaved(page);
  await expectSource(page);
  await openSaved(other);
  await expectNote(other, message);

  // Then
  await expectSource(other);
  await restart(other);
  await openSaved(other);
  await expectSource(other);
  await jumpToOriginal(other);
});

test('9d · salvare offline e riconnettersi conserva il collegamento su entrambi i dispositivi', async ({
  browser,
  page,
}) => {
  // Given
  await register(page, alice);
  const sender = await addRecipient(browser, page);
  const other = await pairDevice(browser, page);
  await sendMessage(sender, message);
  await openChat(page, bea);
  await expectNote(page, message);
  await goOffline(page);

  // When
  await saveChatMessage(page);
  await openSaved(page);
  await expectSource(page);
  await reconnect(page);
  await openSaved(other);
  await expectNote(other, message);

  // Then
  await expectSource(other);
  await restart(other);
  await openSaved(other);
  await expectSource(other);
  await jumpToOriginal(other);
});

test('9e · due messaggi salvati insieme, uno modificato, conservano entrambe le fonti', async ({
  browser,
  page,
}) => {
  // Given
  await register(page, alice);
  const sender = await addRecipient(browser, page);
  const second = 'Il 27 gennaio';
  const first = 'Partiamo da Napoli';
  await sendMessage(sender, first);
  await note(sender, first).click({ button: 'right' });
  await sender.getByRole('button', { name: 'Modifica', exact: true }).click();
  await sender.getByRole('textbox', { name: 'Messaggio' }).fill(message);
  await sender.getByRole('button', { name: 'Salva modifica' }).click();
  await expectNote(page, message);
  await sendMessage(sender, second);
  await expectNote(page, second);

  // When
  await note(page).click({ button: 'right' });
  await page.getByRole('button', { name: 'Seleziona', exact: true }).click();
  await note(page, second)
    .getByRole('button', { name: 'Seleziona messaggio' })
    .click();
  await page
    .getByRole('button', { name: 'Salva nei messaggi salvati' })
    .click();
  await openSaved(page);
  await expectSource(page);
  await expect(
    note(page, second).getByRole('button', { name: new RegExp(bea) }),
  ).toBeVisible();
  await restart(page);
  const other = await pairDevice(browser, page);
  await openSaved(other);
  await expectNote(other, second);

  // Then
  await restart(other);
  await openSaved(other);
  await expectSource(other);
  await expect(
    note(other, second).getByRole('button', { name: new RegExp(bea) }),
  ).toBeVisible();
  await jumpToOriginal(other);
});

test('9f · due dispositivi salvano lo stesso messaggio prima di riconnettersi', async ({
  browser,
  page,
}) => {
  // Given
  await register(page, alice);
  const sender = await addRecipient(browser, page);
  const other = await pairDevice(browser, page);
  await sendMessage(sender, message);
  for (const device of [page, other]) {
    await openChat(device, bea);
    await expectNote(device, message);
    await goOffline(device);
  }

  // When
  for (const device of [page, other]) {
    await saveChatMessage(device);
    await openSaved(device);
    await expectSource(device);
  }
  await reconnect(page);
  await reconnect(other);
  await openChat(page, bea);
  await sendMessage(page, 'Riconnessa');
  await openChat(other, bea);
  await expectNote(other, 'Riconnessa');

  // Then
  for (const device of [page, other]) {
    await restart(device);
    await openSaved(device);
    await expect(note(device).first()).toBeVisible();
    await expect(source(device)).toHaveCount(await note(device).count());
  }
});

test('9g · il nuovo dispositivo conserva la nota quando il contatto è stato rimosso', async ({
  browser,
  page,
}) => {
  // Given
  await register(page, alice);
  const sender = await addRecipient(browser, page);
  const alias = 'Bea Viaggi';
  await page.getByRole('button', { name: 'Impostazioni del contatto' }).click();
  await page.getByRole('button', { name: 'Imposta nome locale' }).click();
  await page.getByRole('textbox', { name: 'Nome locale' }).fill(alias);
  await page.getByRole('button', { name: 'Salva', exact: true }).click();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('heading', { name: alias })).toBeVisible();
  await sendMessage(sender, message);
  await note(page).click({ button: 'right' });
  await page
    .getByRole('button', { name: 'Salva nei messaggi salvati' })
    .click();
  await openSaved(page);
  const byAlias = (device: Page) =>
    note(device).getByRole('button', { name: new RegExp(alias) });
  await expect(byAlias(page)).toBeVisible();

  // When
  await openChat(page, alias);
  await page.getByRole('button', { name: 'Impostazioni del contatto' }).click();
  await page.getByRole('tab', { name: 'Gestione' }).click();
  await page.getByRole('button', { name: 'Rimuovi contatto' }).click();
  await page.getByRole('button', { name: 'Rimuovi definitivamente' }).click();
  await expect(page.getByRole('alertdialog')).toBeHidden();
  const other = await pairDevice(browser, page);

  // Then
  await openSaved(page);
  await openSaved(other);
  await expectNote(other, message);
  await expect(note(page)).toContainText(/Bea Viaggi|Contatto non disponibile/);
  await expect(note(other)).toContainText(
    /Bea Viaggi|Contatto non disponibile/,
  );
  await restart(other);
  await openSaved(other);
  await expect(note(other)).toContainText(
    /Bea Viaggi|Contatto non disponibile/,
  );
});

// Copiare le dist pubblicate in <cartella>/5.2.3 e <cartella>/5.3.0.
// Da frontend, TACITUS_RELEASES_DIR=<cartella> npx playwright test e2e/sync540.spec.ts -g '9h ·'
const releases = process.env.TACITUS_RELEASES_DIR;
if (releases) {
  test('9h · recupera il nome e il collegamento già presenti sull’altro dispositivo', async ({
    browser,
    page,
    app,
    otherApp,
    bundle,
  }) => {
    test.setTimeout(100_000);
    const showVersion = async (device: Page, version: string) => {
      await backToList(device);
      if (version === 'candidate') await openProfile(device);
      else await device.getByLabel('Impostazioni', { exact: true }).click();
      const marker =
        version === 'candidate'
          ? profile(device).getByRole('group', { name: 'Foto profilo' })
          : device
              .getByRole('dialog', { name: 'Impostazioni Tacitus' })
              .getByRole('button', { name: new RegExp(version) });
      await expect(marker).toBeVisible({ timeout: 1_000 });
      await device.keyboard.press('Escape');
    };
    const waitUpdated = async (device: Page, version: string) => {
      await expect(async () => {
        await restart(device);
        await showVersion(device, version);
      }).toPass({ timeout: 18_000 });
    };

    // Given
    await otherApp.publish(resolve(releases, '5.2.3'));
    await app.publish(resolve(releases, '5.3.0'));
    await register(page, alice);
    const sender = await addRecipient(browser, page);
    const other = await pairDevice(browser, page, otherApp.url);
    await showVersion(other, '5.2.3');
    await sendMessage(sender, message);
    await saveChatMessage(page);
    await openSaved(page);
    await expectSource(page);
    await openSaved(other);
    await expectNote(other, message);
    await otherApp.publish(resolve(releases, '5.3.0'));
    await waitUpdated(other, '5.3.0');
    await restart(page);
    await openSaved(page);
    await expectSource(page);
    await openSaved(other);
    await expectNote(other, message);

    // When
    await expect(source(other)).toHaveCount(0);
    await otherApp.publish(bundle);
    await app.publish(bundle);
    await waitUpdated(other, 'candidate');
    await waitUpdated(page, 'candidate');
    await openSaved(page);
    await expectSource(page);
    await openSaved(other);

    // Then
    await expectNote(other, message);
    await expectSource(other);
    await restart(other);
    await openSaved(other);
    await expectSource(other);
    await jumpToOriginal(other);
  });
}

test('11a · contatto e dispositivo assenti ricevono la nuova foto al rientro', async ({
  browser,
  page,
}) => {
  // Given
  await register(page, alice);
  const contact = await addRecipient(browser, page);
  const other = await pairDevice(browser, page);
  await expectNoContactPhoto(contact, alice);
  await expectNoOwnPhoto(other);
  await goOffline(contact);
  await goOffline(other);

  // When
  await openProfile(page);
  await choosePhoto(page);
  await expectOwnPhoto(page);
  await reconnect(contact);
  await reconnect(other);

  // Then
  await expectContactPhoto(contact, alice);
  await expectOwnPhoto(other);
  await goOffline(other);
  await expectOwnPhoto(other);
});

test('11b · due modifiche offline convergono sulla stessa foto anche dopo un nuovo avvio', async ({
  browser,
  page,
}) => {
  // Given
  await register(page, alice);
  const other = await pairDevice(browser, page);
  const mine = (device: Page) =>
    device.getByRole('button', { name: /^Messaggi salvati / });
  await goOffline(page);
  await goOffline(other);
  await openProfile(page);
  await choosePhoto(page);
  await expectOwnPhoto(page);
  await openProfile(other);
  await choosePhoto(other, true);
  await backToList(other);
  await expect.poll(() => portrait(mine(other))).toBe('blue-red');

  // When
  await reconnect(page);
  await reconnect(other);

  // Then
  const both = async () => [
    await portrait(mine(page)),
    await portrait(mine(other)),
  ];
  await expect
    .poll(both)
    .toMatchObject([
      expect.stringMatching(/red/),
      expect.stringMatching(/red/),
    ]);
  await expect.poll(async () => new Set(await both()).size).toBe(1);
  const [chosen] = await both();
  expect(chosen).not.toBe('none');
  await restart(other);
  await restart(page);
  await expect.poll(both).toEqual([chosen, chosen]);
});

test('11c · la foto di un contatto sopravvive alla chiusura del browser e al riavvio offline', async ({
  page,
  baseURL,
}) => {
  test.setTimeout(32_000);
  page.setDefaultTimeout(4_000);
  // Given
  const { viewport, isMobile, hasTouch, userAgent, deviceScaleFactor } =
    test.info().project.use;
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = await mkdtemp(join(tmpdir(), 'tacitus-profilo-'));
  const launch = (offline: boolean) =>
    chromium.launchPersistentContext(dir, {
      baseURL,
      viewport,
      isMobile,
      hasTouch,
      userAgent,
      deviceScaleFactor,
      offline,
    });
  let context = await launch(false);
  try {
    await register(page, alice);
    const recipient = context.pages()[0];
    recipient.setDefaultTimeout(4_000);
    await register(recipient, bea);
    await addContact(page, await readId(recipient));
    await recipient
      .getByRole('button', { name: 'Accetta', exact: true })
      .click();
    await expect(
      recipient.getByRole('heading', { name: alice, exact: true }),
    ).toBeVisible();
    await openChat(page, bea);
    await backToList(page);
    await openProfile(page);
    await choosePhoto(page);
    await expectOwnPhoto(page);
    await expectContactPhoto(recipient, alice);
    await openChat(recipient, alice);
    await sendMessage(recipient, 'Ho visto la tua foto');
    await openChat(page, bea);
    await expectNote(page, 'Ho visto la tua foto');
    await openSaved(recipient);
    await sendMessage(recipient, personalNote);
    await expectContactPhoto(recipient, alice);

    // When
    await context.close();
    await goOffline(page);
    await expectOwnPhoto(page);
    context = await launch(true);
    const reopened = context.pages()[0];
    reopened.setDefaultTimeout(4_000);
    await reopened.goto('/');

    // Then
    await expect(
      reopened.getByRole('button', { name: /Messaggi salvati.*Offline/ }),
    ).toBeVisible();
    await openSaved(reopened);
    await expectNote(reopened, personalNote);
    await expectContactPhoto(reopened, alice);
    await openChat(reopened, alice);
    await reopened
      .getByRole('button', { name: 'Impostazioni del contatto' })
      .click();
    await expect
      .poll(() => portrait(reopened.getByRole('dialog')))
      .toBe('red-blue');
    await reopened.keyboard.press('Escape');
    await reconnect(reopened);
    await expectContactPhoto(reopened, alice);
  } finally {
    await context.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('4 · un video salvato interrotto si recupera al rientro del dispositivo di origine', async ({
  browser,
  page,
}) => {
  test.setTimeout(150_000);
  // Given
  await register(page, alice);
  const other = await pairDevice(browser, page);
  await openSaved(page);
  await openSaved(other);
  const originalContext = page.context();
  const item = other
    .getByRole('article')
    .filter({ hasText: 'Viaggio in treno' });
  const play = item.getByRole('button', { name: /Riproduci video/ });
  const retry = item.getByRole('button', { name: /riprova|scarica|recupera/i });

  // Produce un breve filmato e aggiunge 24 MiB di padding WebM (elemento EBML Void).
  // La ricezione resta in corso abbastanza a lungo da poter chiudere il primo dispositivo.
  const clip = await page.evaluate(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 224;
    canvas.height = 144;
    const paint = canvas.getContext('2d')!;
    const stream = canvas.captureStream(12);
    const recorder = new MediaRecorder(stream, {
      mimeType: 'video/webm;codecs=vp8',
    });
    const chunks: Blob[] = [];
    recorder.ondataavailable = ({ data }) => chunks.push(data);
    const finished = new Promise<void>(resolve => {
      recorder.onstop = () => resolve();
    });
    recorder.start();
    for (let i = 0; i < 12; i++) {
      paint.fillStyle = `hsl(${i * 20}deg 90% 50%)`;
      paint.fillRect(0, 0, canvas.width, canvas.height);
      await new Promise(resolve => setTimeout(resolve, 90));
    }
    recorder.stop();
    await finished;
    stream.getTracks().forEach(track => track.stop());
    return Array.from(new Uint8Array(await new Blob(chunks).arrayBuffer()));
  });
  const video = Buffer.concat([
    Buffer.from(clip),
    Buffer.from([0xec, 0x11, 0x80, 0, 0]),
    Buffer.alloc(24 * 1024 * 1024),
  ]);

  // When
  await page.getByLabel('Scegli video', { exact: true }).setInputFiles({
    name: 'viaggio.webm',
    mimeType: 'video/webm',
    buffer: video,
  });
  await page
    .getByRole('textbox', { name: 'Didascalia' })
    .fill('Viaggio in treno');
  await page.getByRole('button', { name: 'Salva', exact: true }).click();
  await expect(item).toContainText(/Sincronizzazione…/, { timeout: 10_000 });
  await page.close();
  await expect(item).not.toContainText(/Sincronizzazione…/, {
    timeout: 35_000,
  });
  await expect(retry).toBeVisible();
  const back = await originalContext.newPage();
  await back.goto('/');
  await expect(
    back.getByRole('button', {
      name: `Messaggi salvati (${alice})`,
      exact: true,
    }),
  ).toBeVisible({ timeout: 15_000 });
  await openSaved(back);
  await expect(
    back.getByRole('button', { name: /Riproduci video/ }),
  ).toBeVisible();

  // Then
  await expect(play.or(retry).first()).toBeVisible({ timeout: 25_000 });
  if (!(await play.isVisible())) await retry.first().click();
  // A 24 MiB la sincronizzazione può richiedere più di 40 secondi.
  await expect(play).toBeVisible({ timeout: 75_000 });
  await play.click();
  await expect
    .poll(() =>
      item
        .getByLabel('Video', { exact: true })
        .evaluate((video: HTMLVideoElement) => video.currentTime),
    )
    .toBeGreaterThan(0.1);
});
