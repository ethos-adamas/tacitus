import {
  expect,
  test,
  type Browser,
  type BrowserContext,
  type Page,
} from '@playwright/test';

type Persona = {
  context: BrowserContext;
  page: Page;
  tacitusId: string;
};

const readTacitusId = async (page: Page) => {
  await page.getByLabel('Impostazioni', { exact: true }).click();
  const tacitusId = await page
    .locator('.settings-content .identity code')
    .innerText();
  await page.keyboard.press('Escape');
  return tacitusId;
};

const newProjectContext = async (browser: Browser) => {
  const { viewport, isMobile, hasTouch, deviceScaleFactor, userAgent } =
    test.info().project.use;
  return browser.newContext({
    viewport,
    isMobile,
    hasTouch,
    deviceScaleFactor,
    userAgent,
  });
};

const createPersona = async (
  browser: Browser,
  nickname: string,
): Promise<Persona> => {
  const context = await newProjectContext(browser);
  const page = await context.newPage();
  await page.goto('/');
  await page.getByLabel('Nickname', { exact: true }).fill(nickname);
  await page.getByRole('button', { name: 'Crea identità' }).click();
  await expect(page.locator('footer.local-identity')).toHaveAttribute(
    'data-connection',
    'online',
    { timeout: 15_000 },
  );
  const tacitusId = await readTacitusId(page);
  return { context, page, tacitusId };
};

const addContact = async (page: Page, input: string) => {
  await page.locator('.panel-title .add').click();
  await page
    .getByRole('textbox', { name: 'Tacitus ID', exact: true })
    .fill(input);
  await page.getByRole('button', { name: 'Aggiungi', exact: true }).click();
};

const closePersonas = async (...personas: Persona[]) => {
  await Promise.all(personas.map(persona => persona.context.close()));
};

test.describe('Link fisso, QR code e richieste di contatto asincrone (2.3.0)', () => {
  test('condivide QR/link, accetta richiesta asincrona a destinatario offline e avvia chat cifrata', async ({
    browser,
  }, testInfo) => {
    // Given: Bob crea Identità e apre il proprio QR code / link di contatto
    const bob = await createPersona(browser, 'bob_qr');
    await bob.page
      .getByRole('button', { name: 'Condividi il tuo contatto', exact: true })
      .click();
    const shareDialog = bob.page.getByRole('dialog', {
      name: 'Il tuo contatto Tacitus',
    });
    await expect(shareDialog).toBeVisible();
    await expect(
      shareDialog.getByRole('img', {
        name: 'Codice QR per aggiungere bob_qr',
      }),
    ).toBeVisible();
    await expect(shareDialog.getByText(bob.tacitusId)).toBeVisible();
    await shareDialog
      .getByRole('button', { name: 'Chiudi', exact: true })
      .last()
      .click();
    await expect(shareDialog).toBeHidden();

    // Given: Bob va offline chiudendo la scheda (mantiene l'identità nello storage)
    await bob.page.close();

    // When: Alice (nuovo utente senza Identità) apre il deep link #add=<bob.tacitusId>
    const aliceContext = await newProjectContext(browser);
    const alicePage = await aliceContext.newPage();
    await alicePage.goto(`/#add=${bob.tacitusId}`);
    await expect(
      alicePage.getByText('Hai aperto un link di contatto', { exact: false }),
    ).toBeVisible();

    await alicePage.getByLabel('Nickname', { exact: true }).fill('alice_link');
    await alicePage.getByRole('button', { name: 'Crea identità' }).click();
    await expect(alicePage.locator('footer.local-identity')).toHaveAttribute(
      'data-connection',
      'online',
      { timeout: 15_000 },
    );

    // Then: il dialog Aggiungi contatto si apre automaticamente precompilato
    const addDialog = alicePage.getByRole('dialog', {
      name: 'Aggiungi contatto',
    });
    await expect(addDialog).toBeVisible();
    await expect(
      addDialog.getByRole('textbox', { name: 'Tacitus ID', exact: true }),
    ).toHaveValue(bob.tacitusId);

    // When: Alice invia la richiesta mentre Bob è offline
    await addDialog
      .getByRole('button', { name: 'Aggiungi', exact: true })
      .click();
    await expect(addDialog).toBeHidden();
    await expect(
      alicePage.getByRole('button', { name: 'Annulla richiesta' }),
    ).toHaveCount(1);

    // When: Bob torna online
    const bobPage = await bob.context.newPage();
    await bobPage.goto('/');
    await expect(bobPage.locator('footer.local-identity')).toHaveAttribute(
      'data-connection',
      'online',
      { timeout: 15_000 },
    );

    // Then: Bob vede la richiesta di contatto in ingresso da alice_link
    const requestCard = bobPage.locator('.contact-request');
    await expect(requestCard).toBeVisible({ timeout: 15_000 });
    await expect(requestCard).toContainText('alice_link');
    await expect(requestCard).toContainText('Richiesta di contatto');

    // Desktop: controlla badge ! nella sidebar ridotta e ripristino al click
    if (!testInfo.project.use.isMobile) {
      await bobPage
        .getByRole('button', { name: 'Riduci contatti', exact: true })
        .click();
      const collapsedReq = bobPage.getByRole('button', {
        name: 'Richiesta di contatto da alice_link, espandi per rispondere',
      });
      await expect(collapsedReq).toBeVisible();
      await expect(collapsedReq.locator('.unread.invite-badge')).toHaveText(
        '!',
      );
      await collapsedReq.click();
      await expect(
        bobPage.getByRole('button', { name: 'Riduci contatti', exact: true }),
      ).toBeVisible();
    }

    // When: Bob accetta la richiesta
    await bobPage.getByRole('button', { name: 'Accetta', exact: true }).click();

    // Then: la chat con alice_link si apre automaticamente su Bob e raggiunge Online su entrambi
    await expect(bobPage.locator('.conversation-title h2')).toContainText(
      'alice_link',
      { timeout: 15_000 },
    );
    await expect(bobPage.getByLabel('Messaggio', { exact: true })).toBeEnabled({
      timeout: 15_000,
    });
    await expect(
      alicePage
        .locator('#conversation-list')
        .getByRole('button', { name: /bob_qr, Online/ }),
    ).toBeVisible({
      timeout: 15_000,
    });

    await bobPage
      .getByLabel('Messaggio', { exact: true })
      .fill('Benvenuta su Tacitus 2.3!');
    await bobPage.getByRole('button', { name: 'Invia', exact: true }).click();

    await alicePage.getByRole('button', { name: /bob_qr/ }).click();
    await expect(alicePage.getByText('Benvenuta su Tacitus 2.3!')).toBeVisible({
      timeout: 15_000,
    });

    await Promise.all([aliceContext.close(), bob.context.close()]);
  });

  test('incolla URL #add= completo, gestisce Rifiuta e Blocca su richieste in ingresso', async ({
    browser,
  }) => {
    // Given
    const carol = await createPersona(browser, 'carol_req');
    const dave = await createPersona(browser, 'dave_req');

    // When: Carol incolla l'URL completo di contatto di Dave
    await addContact(
      carol.page,
      `https://tacitus.ethos-adamas.it/#add=${dave.tacitusId}`,
    );
    await expect(
      carol.page.getByRole('button', { name: 'Annulla richiesta' }),
    ).toHaveCount(1);

    // Then: Dave riceve la richiesta e la rifiuta
    await expect(dave.page.locator('.contact-request')).toContainText(
      'carol_req',
      { timeout: 15_000 },
    );
    await dave.page
      .getByRole('button', { name: 'Rifiuta', exact: true })
      .click();
    await expect(dave.page.locator('.contact-request')).toHaveCount(0);
    await expect(
      carol.page.getByRole('button', { name: 'Annulla richiesta' }),
    ).toHaveCount(0, { timeout: 15_000 });

    // When: Carol invia una seconda richiesta e Dave la blocca
    await addContact(carol.page, dave.tacitusId);
    await expect(dave.page.locator('.contact-request')).toContainText(
      'carol_req',
      { timeout: 15_000 },
    );
    await dave.page
      .getByRole('button', { name: 'Blocca', exact: true })
      .click();
    await dave.page
      .getByRole('button', { name: 'Blocca definitivamente', exact: true })
      .click();

    // Then: Carol finisce nelle Identità bloccate di Dave e future richieste non vengono recapitate
    await expect(dave.page.locator('.contact-request')).toHaveCount(0);
    await expect(dave.page.locator('.blocked-identities')).toContainText(
      carol.tacitusId,
    );

    // When: Carol tenta di inviare una nuova richiesta
    await addContact(carol.page, dave.tacitusId);
    await expect(carol.page.getByRole('alert')).toContainText(
      'Il contatto non è disponibile.',
      { timeout: 15_000 },
    );
    await expect(dave.page.locator('.contact-request')).toHaveCount(0);

    await closePersonas(carol, dave);
  });
});
