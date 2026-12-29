import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useState } from 'react';
import { Provider } from 'react-redux';
import { createTestStore } from '../../../application/store/store';
import { contattoAssociato } from '../../../application/store/eventi';
import { ricezioneFotoCambiata } from '../../../application/store/albumSlice';
import { contattoNicknameLocaleImpostato } from '../../../application/store/relazioniSlice';
import { chiaveChatContatto } from '../../../domain/elencoChat';
import { parseTacitusId } from '../../../domain/tacitusId';
import ContactSettingsDialog from '../ContactSettingsDialog';

const { bloccaContatto, impostaNicknameLocale, rimuoviContatto } = vi.hoisted(
  () => ({
    bloccaContatto: vi.fn(),
    impostaNicknameLocale: vi.fn(),
    rimuoviContatto: vi.fn(),
  }),
);
vi.mock('../../../application/hooks/useRelazioni', () => ({
  useRelazioni: () => ({
    bloccaContatto,
    impostaNicknameLocale,
    rimuoviContatto,
  }),
}));

afterEach(() => {
  cleanup();
  bloccaContatto.mockReset();
  impostaNicknameLocale.mockReset();
  rimuoviContatto.mockReset();
});

const tacitusId = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');

const renderDialog = () => {
  const store = createTestStore();
  store.dispatch(
    contattoAssociato({ tacitusId, nickname: 'alice', online: true }),
  );
  render(
    <Provider store={store}>
      <ContactSettingsDialog tacitusId={tacitusId} nickname="alice" />
    </Provider>,
  );
  return store;
};

it('aggiorna il consenso subito e lo conserva alla riapertura', () => {
  // Given
  const store = renderDialog();
  fireEvent.click(
    screen.getByRole('button', { name: 'Impostazioni del contatto' }),
  );

  // When
  fireEvent.change(screen.getByLabelText('Foto e file da questo contatto'), {
    target: { value: 'allow' },
  });

  // Then
  expect(store.getState().album.preferenze.contatti[tacitusId]).toBe('allow');
  expect(
    (
      screen.getByLabelText(
        'Foto e file da questo contatto',
      ) as HTMLSelectElement
    ).value,
  ).toBe('allow');

  // When
  fireEvent.click(screen.getAllByRole('button', { name: 'Chiudi' }).at(-1)!);
  fireEvent.click(
    screen.getByRole('button', { name: 'Impostazioni del contatto' }),
  );

  // Then
  expect(
    (
      screen.getByLabelText(
        'Foto e file da questo contatto',
      ) as HTMLSelectElement
    ).value,
  ).toBe('allow');
});

it('mostra l’avviso quando la ricezione globale è disattivata', () => {
  // Given
  const store = renderDialog();
  store.dispatch(ricezioneFotoCambiata(false));

  // When
  fireEvent.click(
    screen.getByRole('button', { name: 'Impostazioni del contatto' }),
  );

  // Then
  expect(screen.getByRole('status').textContent).toContain(
    'disattivata nelle impostazioni generali',
  );
});

it('richiede una seconda conferma per rimuovere e bloccare dal tab Gestione', () => {
  // Given
  renderDialog();
  fireEvent.click(
    screen.getByRole('button', { name: 'Impostazioni del contatto' }),
  );
  expect(screen.queryByRole('button', { name: 'Rimuovi contatto' })).toBeNull();

  // When: passa al tab Gestione e interagisce con Rimuovi e Blocca
  fireEvent.click(screen.getByRole('tab', { name: 'Gestione' }));
  fireEvent.click(screen.getByRole('button', { name: 'Rimuovi contatto' }));
  fireEvent.click(screen.getByRole('button', { name: 'Annulla' }));
  fireEvent.click(screen.getByRole('button', { name: 'Blocca contatto' }));
  fireEvent.click(
    screen.getByRole('button', { name: 'Blocca definitivamente' }),
  );

  // Then
  expect(rimuoviContatto).not.toHaveBeenCalled();
  expect(bloccaContatto).toHaveBeenCalledTimes(1);
  expect(bloccaContatto).toHaveBeenCalledWith(tacitusId);
});

it('supporta apertura e chiusura controllate tramite open e onOpenChange', () => {
  // Given
  const store = createTestStore();
  store.dispatch(
    contattoAssociato({ tacitusId, nickname: 'alice', online: true }),
  );
  const ControlledHarness = () => {
    const [open, setOpen] = useState(false);
    const openExternally = () => setOpen(true);
    return (
      <Provider store={store}>
        <button type="button" onClick={openExternally}>
          Apri esterno
        </button>
        <ContactSettingsDialog
          tacitusId={tacitusId}
          nickname="alice"
          open={open}
          onOpenChange={setOpen}
        />
      </Provider>
    );
  };
  render(<ControlledHarness />);

  // When: apre tramite stato esterno
  fireEvent.click(screen.getByRole('button', { name: 'Apri esterno' }));

  // Then
  expect(screen.getByRole('dialog')).toBeDefined();

  // When: chiude tramite pulsante Chiudi
  fireEvent.click(screen.getAllByRole('button', { name: 'Chiudi' }).at(-1)!);

  // Then
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('permette di impostare un nome locale inline con validazione, annullamento e salvataggio', () => {
  // Given
  renderDialog();
  fireEvent.click(
    screen.getByRole('button', { name: 'Impostazioni del contatto' }),
  );
  expect(document.querySelector('.contact-renamed-icon')).toBeNull();
  expect(document.querySelector('.contact-original-nickname')).toBeNull();

  // When: apre l’editor inline del nome locale
  fireEvent.click(screen.getByRole('button', { name: 'Imposta nome locale' }));
  const input = screen.getByLabelText('Nome locale') as HTMLInputElement;
  const saveButton = screen.getByRole('button', {
    name: 'Salva',
  }) as HTMLButtonElement;

  // Then: Salva è disabilitato se invariato o uguale al nickname originale
  expect(saveButton.disabled).toBe(true);
  fireEvent.change(input, { target: { value: 'alice' } });
  expect(saveButton.disabled).toBe(true);

  // When: inserisce un valore oltre 32 caratteri e invia il form
  fireEvent.change(input, { target: { value: 'a'.repeat(33) } });
  expect(saveButton.disabled).toBe(false);
  fireEvent.click(saveButton);

  // Then: mostra errore di validazione, rifocalizza l’input e non salva
  expect(screen.getByRole('alert').textContent).toContain('massimo 32');
  expect(document.activeElement).toBe(input);
  expect(impostaNicknameLocale).not.toHaveBeenCalled();

  // When: annulla e riapre l’editor inline
  fireEvent.click(screen.getByRole('button', { name: 'Annulla' }));
  expect(screen.queryByLabelText('Nome locale')).toBeNull();

  // When: riapre, inserisce un nome locale valido e salva
  fireEvent.click(screen.getByRole('button', { name: 'Imposta nome locale' }));
  fireEvent.change(screen.getByLabelText('Nome locale'), {
    target: { value: 'Alice lavoro' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Salva' }));

  // Then: chiama impostaNicknameLocale e richiude il form inline
  expect(impostaNicknameLocale).toHaveBeenCalledTimes(1);
  expect(impostaNicknameLocale).toHaveBeenCalledWith(tacitusId, 'Alice lavoro');
  expect(screen.queryByLabelText('Nome locale')).toBeNull();
});

it('mostra nome locale, nickname originale e ripristino quando il contatto è rinominato nello store', () => {
  // Given
  const store = renderDialog();
  act(() => {
    store.dispatch(
      contattoNicknameLocaleImpostato({
        tacitusId,
        nicknameLocale: 'Alice lavoro',
      }),
    );
  });

  // Then: il pulsante trigger espone il nome visualizzato aggiornato
  const trigger = screen.getByRole('button', {
    name: 'Impostazioni del contatto',
  });
  expect(trigger.getAttribute('title')).toBe('Opzioni di Alice lavoro');

  // When: apre le impostazioni del contatto
  fireEvent.click(trigger);

  // Then: mostra nome locale, icona rinominato e nickname originale
  expect(document.querySelector('.contact-identity-name')?.textContent).toBe(
    'Alice lavoro',
  );
  expect(document.querySelector('.contact-renamed-icon')).not.toBeNull();
  const originalLine = document.querySelector('.contact-original-nickname');
  expect(originalLine?.textContent).toBe('Nickname originale: alice');

  // When: passa a Gestione e apre il dialog di conferma rimozione -> usa il nome visualizzato
  fireEvent.click(screen.getByRole('tab', { name: 'Gestione' }));
  fireEvent.click(screen.getByRole('button', { name: 'Rimuovi contatto' }));
  expect(
    screen.getByText(
      'Rimuovere Alice lavoro e cancellare messaggi, foto e file?',
    ),
  ).toBeDefined();
  fireEvent.click(screen.getByRole('button', { name: 'Annulla' }));

  // When: torna a Generali e apre la modifica del nome locale -> precompilato e con Ripristina originale
  fireEvent.click(screen.getByRole('tab', { name: 'Generali' }));
  fireEvent.click(screen.getByRole('button', { name: 'Modifica nome locale' }));
  const input = screen.getByLabelText('Nome locale') as HTMLInputElement;
  expect(input.value).toBe('Alice lavoro');
  expect(
    (screen.getByRole('button', { name: 'Salva' }) as HTMLButtonElement)
      .disabled,
  ).toBe(true);

  // When: chiude il dialog con l’editor aperto e lo riapre -> l’editor è stato resettato
  fireEvent.click(screen.getAllByRole('button', { name: 'Chiudi' }).at(-1)!);
  fireEvent.click(trigger);
  expect(screen.queryByLabelText('Nome locale')).toBeNull();

  // When: riapre l’editor e clicca Ripristina originale
  fireEvent.click(screen.getByRole('button', { name: 'Modifica nome locale' }));
  fireEvent.click(screen.getByRole('button', { name: 'Ripristina originale' }));

  // Then: chiama impostaNicknameLocale con stringa vuota e richiude il form
  expect(impostaNicknameLocale).toHaveBeenCalledTimes(1);
  expect(impostaNicknameLocale).toHaveBeenCalledWith(tacitusId, '');
  expect(screen.queryByLabelText('Nome locale')).toBeNull();
});

it('permette di fissare e rimuovere dai fissati la chat del contatto tramite la casella Fissa chat in alto', () => {
  // Given
  const store = renderDialog();
  const chatKey = chiaveChatContatto(tacitusId);
  fireEvent.click(
    screen.getByRole('button', { name: 'Impostazioni del contatto' }),
  );
  const checkbox = screen.getByRole('checkbox', { name: 'Fissa chat in alto' });
  expect(checkbox.getAttribute('aria-checked')).toBe('false');
  expect(store.getState().chatFissate.ordine).toEqual([]);

  // When: attiva Fissa chat in alto
  fireEvent.click(checkbox);

  // Then: il contatto è fissato in Redux
  expect(checkbox.getAttribute('aria-checked')).toBe('true');
  expect(store.getState().chatFissate.ordine).toEqual([chatKey]);

  // When: disattiva Fissa chat in alto e verifica i pulsanti di gestione nel tab Gestione
  fireEvent.click(checkbox);

  // Then: rimosso dai fissati
  expect(checkbox.getAttribute('aria-checked')).toBe('false');
  expect(store.getState().chatFissate.ordine).toEqual([]);

  // When: seleziona il tab Gestione
  fireEvent.click(screen.getByRole('tab', { name: 'Gestione' }));

  // Then: i pulsanti di gestione restano affiancati nel contenitore responsive
  const managementActions = document.querySelector(
    '.contact-management .contact-management-actions',
  );
  expect(managementActions).not.toBeNull();
  expect(managementActions?.querySelectorAll('button')).toHaveLength(2);
});

it('organizza le impostazioni del contatto nei tab Generali, Media e Gestione montando Media solo quando attivo', () => {
  // Given
  renderDialog();
  const trigger = screen.getByRole('button', {
    name: 'Impostazioni del contatto',
  });

  // When: apre il dialog
  fireEvent.click(trigger);

  // Then: mostra intestazione compatta e tablist con Generali selezionato, senza montare Media né Gestione
  const tablist = screen.getByRole('tablist', {
    name: 'Sezioni impostazioni contatto',
  });
  expect(tablist).toBeDefined();
  const generalTab = screen.getByRole('tab', { name: 'Generali' });
  const mediaTab = screen.getByRole('tab', { name: 'Media' });
  const managementTab = screen.getByRole('tab', { name: 'Gestione' });
  expect(generalTab.getAttribute('aria-selected')).toBe('true');
  expect(mediaTab.getAttribute('aria-selected')).toBe('false');
  expect(managementTab.getAttribute('aria-selected')).toBe('false');
  expect(document.querySelector('.chat-media-section')).toBeNull();
  expect(document.querySelector('.contact-management')).toBeNull();

  // When: naviga al tab Media
  fireEvent.click(mediaTab);

  // Then: monta la sezione Media e nasconde Generali
  expect(mediaTab.getAttribute('aria-selected')).toBe('true');
  expect(document.querySelector('.chat-media-section')).not.toBeNull();
  expect(
    screen.getByText('Nessuna foto condivisa in questa conversazione.'),
  ).toBeDefined();
  expect(
    screen.queryByRole('checkbox', { name: 'Fissa chat in alto' }),
  ).toBeNull();

  // When: naviga al tab Gestione con tastiera
  mediaTab.focus();
  fireEvent.keyDown(mediaTab, { key: 'ArrowRight' });

  // Then: monta Gestione e smonta Media
  expect(managementTab.getAttribute('aria-selected')).toBe('true');
  expect(document.activeElement).toBe(managementTab);
  expect(document.querySelector('.chat-media-section')).toBeNull();
  expect(document.querySelector('.contact-management')).not.toBeNull();

  // When: chiude e riapre il dialog
  fireEvent.click(screen.getAllByRole('button', { name: 'Chiudi' }).at(-1)!);
  fireEvent.click(trigger);

  // Then: torna automaticamente al tab predefinito Generali
  expect(
    screen.getByRole('tab', { name: 'Generali' }).getAttribute('aria-selected'),
  ).toBe('true');
});

it('non ruba il focus dal tab Generali al rientro da tastiera mentre l’editor del nome locale è aperto', async () => {
  // Given: apre le impostazioni contatto e apre l'editor nome locale
  renderDialog();
  fireEvent.click(
    screen.getByRole('button', { name: 'Impostazioni del contatto' }),
  );
  fireEvent.click(screen.getByRole('button', { name: 'Imposta nome locale' }));

  const input = screen.getByLabelText('Nome locale');
  await vi.waitFor(() => expect(document.activeElement).toBe(input));

  // When: sposta il focus sui tab, va su Media con ArrowRight e torna su Generali con ArrowLeft
  const generalTab = screen.getByRole('tab', { name: 'Generali' });
  const mediaTab = screen.getByRole('tab', { name: 'Media' });
  generalTab.focus();
  fireEvent.keyDown(generalTab, { key: 'ArrowRight' });
  expect(document.activeElement).toBe(mediaTab);

  fireEvent.keyDown(mediaTab, { key: 'ArrowLeft' });

  // Then: il focus resta sul tab Generali e non viene sottratto dall'input rimontato
  expect(document.activeElement).toBe(generalTab);
  expect(screen.getByLabelText('Nome locale')).toBeDefined();
});

it('permette di archiviare e rimuovere dall archivio la chat del contatto tramite la casella Archivia chat', () => {
  // Given
  const store = renderDialog();
  const chatKey = chiaveChatContatto(tacitusId);
  fireEvent.click(
    screen.getByRole('button', { name: 'Impostazioni del contatto' }),
  );
  const checkbox = screen.getByRole('checkbox', { name: 'Archivia chat' });
  expect(checkbox.getAttribute('aria-checked')).toBe('false');
  expect(store.getState().chatArchiviate.chiavi).toEqual([]);

  // When: attiva Archivia chat
  fireEvent.click(checkbox);

  // Then: la chat è archiviata in Redux
  expect(checkbox.getAttribute('aria-checked')).toBe('true');
  expect(store.getState().chatArchiviate.chiavi).toEqual([chatKey]);

  // When: disattiva Archivia chat
  fireEvent.click(checkbox);

  // Then: rimossa dall'archivio
  expect(checkbox.getAttribute('aria-checked')).toBe('false');
  expect(store.getState().chatArchiviate.chiavi).toEqual([]);
});

it('silenzia un contatto per otto ore e riattiva le notifiche su richiesta', () => {
  // Given
  const store = renderDialog();
  fireEvent.click(
    screen.getByRole('button', { name: 'Impostazioni del contatto' }),
  );
  const select = screen.getByLabelText(
    'Notifiche del contatto',
  ) as HTMLSelectElement;
  const before = Date.now();

  // When
  fireEvent.change(select, { target: { value: '8h' } });

  // Then
  const until = store.getState().preferenzeChat.silenziaContatti[tacitusId];
  expect(until).toBeGreaterThanOrEqual(before + 28_800_000);
  expect(until).toBeLessThanOrEqual(Date.now() + 28_800_000);
  expect(select.value).toBe('temporaneo');
  fireEvent.change(select, { target: { value: 'attive' } });
  expect(
    store.getState().preferenzeChat.silenziaContatti[tacitusId],
  ).toBeUndefined();
});
