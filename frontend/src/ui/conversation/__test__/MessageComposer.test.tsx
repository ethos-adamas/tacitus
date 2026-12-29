import {
  act,
  cleanup,
  createEvent,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { useState } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { Provider } from 'react-redux';
import { createTestStore } from '../../../application/store/store';
import {
  offertaAlbumRicevuta,
  progressoAlbumCambiato,
} from '../../../application/store/albumSlice';
import type { GroupId } from '../../../domain/gruppi';
import { parseTacitusId } from '../../../domain/tacitusId';
import * as voiceRecorderModule from '../../../infrastructure/media/voiceRecorder';
import * as emojiModule from '../../emoji/emoji';
import MessageComposer, { type MentionCandidate } from '../MessageComposer';

const { album, groupTransfers, transfers, useAnteprimaAlbumSpy } = vi.hoisted(
  () => ({
    album: {
      foto: [{ id: 'foto-1', src: 'data:image/webp;base64,AAAA' }],
      preparing: false,
      sending: false,
      photosDisabled: false,
      sendDisabled: false,
      onFiles: vi.fn(),
      onFilesError: vi.fn(),
      onRemove: vi.fn(),
      onCancel: vi.fn(),
      onSend: vi.fn(),
    },
    groupTransfers: {
      annullaAlbumGruppo: vi.fn(),
    },
    transfers: {
      annullaAlbum: vi.fn(),
      rifiutaFoto: vi.fn(),
      rispondiAlbum: vi.fn(),
    },
    useAnteprimaAlbumSpy: vi.fn(),
  }),
);
vi.mock('../../../application/hooks/useAnteprimaAlbum', () => ({
  useAnteprimaAlbum: (...args: unknown[]) => {
    useAnteprimaAlbumSpy(...args);
    return album;
  },
}));
vi.mock(
  '../../../application/album/trasferimentiAlbum',
  async importOriginal => ({
    ...(await importOriginal()),
    ...transfers,
  }),
);
vi.mock(
  '../../../application/album/trasferimentiAlbumGruppo',
  async importOriginal => ({
    ...(await importOriginal()),
    ...groupTransfers,
  }),
);

afterEach(() => {
  cleanup();
  album.photosDisabled = false;
  album.preparing = false;
  album.sending = false;
  album.sendDisabled = false;
  album.foto = [{ id: 'foto-1', src: 'data:image/webp;base64,AAAA' }];
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

const tacitusId = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');
const groupId = '6M6H1-AT5B9-4TP0J-V7BX4-V382PG' as GroupId;
const mentionCandidates: readonly MentionCandidate[] = [
  {
    id: parseTacitusId('1A1CW-5N064-ZNH5D-P26S0-P83XHB'),
    nickname: 'alice',
    displayName: 'Alice Rossi',
  },
  {
    id: parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC'),
    nickname: 'alberto',
  },
  {
    id: parseTacitusId('3H3EY-7Q286-1QK7F-R48V1-R05ZKD'),
    nickname: 'bob',
  },
];

it('conserva il testo e offre rimozione foto con nomi accessibili', () => {
  // Given
  const onChange = vi.fn();
  render(
    <Provider store={createTestStore()}>
      <MessageComposer
        tacitusId={tacitusId}
        value="testo già scritto"
        theme="light"
        disabled={false}
        placeholder="Scrivi"
        maxLength={100}
        onChange={onChange}
        onSend={vi.fn()}
      />
    </Provider>,
  );

  // When
  fireEvent.click(screen.getByRole('button', { name: 'Rimuovi foto 1' }));
  fireEvent.change(screen.getByLabelText('Messaggio'), {
    target: { value: 'testo aggiornato' },
  });

  // Then
  expect(album.onRemove).toHaveBeenCalledWith('foto-1');
  expect(onChange).toHaveBeenCalledWith('testo aggiornato');
});

it('disabilita il percorso foto e invio testo quando la Sessione non è pronta', () => {
  // Given
  album.photosDisabled = true;
  render(
    <Provider store={createTestStore()}>
      <MessageComposer
        tacitusId={tacitusId}
        value=""
        theme="light"
        disabled
        placeholder="Offline"
        maxLength={100}
        onChange={vi.fn()}
        onSend={vi.fn()}
      />
    </Provider>,
  );

  // When / Then
  expect(
    (screen.getByRole('button', { name: 'Allega' }) as HTMLButtonElement)
      .disabled,
  ).toBe(true);
  expect(
    (screen.getByLabelText('Scegli foto') as HTMLInputElement).disabled,
  ).toBe(true);
  expect(
    (screen.getByRole('button', { name: 'Invia' }) as HTMLButtonElement)
      .disabled,
  ).toBe(true);
});

it('non monta un pannello di trasferimento quando non ci sono stati attivi', () => {
  // Given
  album.foto = [];
  render(
    <Provider store={createTestStore()}>
      <MessageComposer
        tacitusId={tacitusId}
        value=""
        theme="light"
        disabled={false}
        placeholder="Scrivi"
        maxLength={100}
        onChange={vi.fn()}
        onSend={vi.fn()}
      />
    </Provider>,
  );

  // When / Then
  expect(screen.queryByRole('status')).toBeNull();
  expect(screen.queryByRole('region', { name: 'Anteprima album' })).toBeNull();
});

it('raggruppa i comandi del trasferimento e conserva i relativi handler', () => {
  // Given
  album.foto = [];
  const store = createTestStore();
  store.dispatch(offertaAlbumRicevuta({ tacitusId, id: 'album-1', count: 2 }));
  render(
    <Provider store={store}>
      <MessageComposer
        tacitusId={tacitusId}
        value=""
        theme="light"
        disabled={false}
        placeholder="Scrivi"
        maxLength={100}
        onChange={vi.fn()}
        onSend={vi.fn()}
      />
    </Provider>,
  );

  // When
  fireEvent.click(screen.getByRole('button', { name: 'Accetta foto' }));
  fireEvent.click(screen.getByRole('button', { name: 'Rifiuta foto' }));

  // Then
  expect(screen.getByRole('status').className).toContain('album-consent');
  expect(
    screen.getByRole('status').querySelector('.album-transfer-actions'),
  ).not.toBeNull();
  expect(transfers.rispondiAlbum).toHaveBeenCalledWith(tacitusId, true);
  expect(transfers.rifiutaFoto).toHaveBeenCalledWith(tacitusId);
});

it('mostra il progresso nell icona compatta dentro il compositore (senza barra ingombrante sopra) e si espande su hover desktop per interrompere (#32)', () => {
  // Given
  class TestPointerEvent extends MouseEvent {
    readonly pointerId: number;
    readonly pointerType: string;
    constructor(
      type: string,
      init: MouseEventInit & { pointerId?: number; pointerType?: string } = {},
    ) {
      super(type, init);
      this.pointerId = init.pointerId ?? 1;
      this.pointerType = init.pointerType ?? 'mouse';
    }
  }
  vi.stubGlobal('PointerEvent', TestPointerEvent);
  vi.useFakeTimers();
  album.foto = [];
  const store = createTestStore();
  store.dispatch(
    progressoAlbumCambiato({
      tacitusId,
      testo: 'Invio foto 1 di 2…',
    }),
  );
  const { container } = render(
    <Provider store={store}>
      <MessageComposer
        tacitusId={tacitusId}
        value=""
        theme="light"
        disabled={false}
        placeholder="Scrivi"
        maxLength={100}
        onChange={vi.fn()}
        onSend={vi.fn()}
      />
    </Provider>,
  );

  // Then: nessuna fascia .album-transfer-status sopra il compositore; solo icona compatta + role="status" accessibile
  expect(container.querySelector('.album-transfer-status')).toBeNull();
  const indicator = container.querySelector('.transfer-status-indicator');
  expect(indicator).not.toBeNull();
  expect(indicator?.closest('.composer-attachment')).not.toBeNull();
  expect(screen.getByRole('status').textContent).toBe('Invio foto 1 di 2…');
  expect(screen.queryByRole('button', { name: 'Interrompi album' })).toBeNull();

  // When: il puntatore mouse entra sull'icona compatta
  fireEvent.pointerEnter(indicator!, { pointerType: 'mouse' });

  // Then: rivela la barra allungata con stato e pulsante Interrompi album
  expect(screen.getByRole('status').className).toContain(
    'transfer-status-popover',
  );
  expect(screen.getByRole('status').className).toContain('album-progress');

  // When: il puntatore esce ma rientra entro 140ms (ponte hover) -> resta aperto
  fireEvent.pointerLeave(indicator!, { pointerType: 'mouse' });
  act(() => {
    vi.advanceTimersByTime(100);
  });
  expect(
    screen.getByRole('button', { name: 'Interrompi album' }),
  ).toBeDefined();
  fireEvent.pointerEnter(indicator!, { pointerType: 'mouse' });
  act(() => {
    vi.advanceTimersByTime(200);
  });
  expect(
    screen.getByRole('button', { name: 'Interrompi album' }),
  ).toBeDefined();

  // When: clicca Interrompi album
  fireEvent.click(screen.getByRole('button', { name: 'Interrompi album' }));

  // Then
  expect(transfers.annullaAlbum).toHaveBeenCalledWith(tacitusId);
});

it('mette la graffetta allegati a sinistra e le emoji dentro il compositore, esponendo Foto, File e Contatto nel menu (#15, #26)', () => {
  // Given
  render(
    <Provider store={createTestStore()}>
      <MessageComposer
        tacitusId={tacitusId}
        value=""
        theme="light"
        disabled={false}
        placeholder="Scrivi"
        maxLength={100}
        onChange={vi.fn()}
        onSend={vi.fn()}
      />
    </Provider>,
  );

  // When
  const composer = document.querySelector('.composer')!;
  const controls = Array.from(
    composer.querySelectorAll('button, textarea'),
  ).map(
    control =>
      control.getAttribute('aria-label') ?? control.textContent?.trim(),
  );

  // Then: a menu chiuso il compositore mostra Allega, Scegli un’emoji, Messaggio, Invia
  expect(controls).toEqual(['Allega', 'Scegli un’emoji', 'Messaggio', 'Invia']);
  const attachButton = screen.getByRole('button', { name: 'Allega' });
  expect(attachButton.textContent).toBe('');
  expect(attachButton.querySelector('svg')).not.toBeNull();

  // When: apre il menu allegati
  fireEvent.click(attachButton);

  // Then: espone Foto, File e Contatto in ordine verticale
  const menuItems = screen.getAllByRole('menuitem');
  expect(
    menuItems.map(item => item.getAttribute('aria-label') ?? item.textContent),
  ).toEqual([
    'Aggiungi foto',
    'Allega file',
    'Video',
    'Fotocamera',
    'Adesivi e GIF',
    'Condividi contatto',
  ]);
});

it('nasconde controllo foto e dropzone quando allowPhotos è false', () => {
  // Given
  const { container } = render(
    <Provider store={createTestStore()}>
      <MessageComposer
        allowPhotos={false}
        value=""
        theme="light"
        disabled={false}
        placeholder="Scrivi"
        maxLength={100}
        onChange={vi.fn()}
        onSend={vi.fn()}
      />
    </Provider>,
  );

  // When / Then
  expect(screen.queryByRole('button', { name: 'Allega' })).toBeNull();
  expect(screen.queryByLabelText('Scegli foto')).toBeNull();
  expect(container.querySelector('[data-photo-dropzone]')).toBeNull();
  expect(
    container
      .querySelector('.composer')
      ?.classList.contains('composer-no-attachment'),
  ).toBe(true);
});

it('mostra ReplyBanner, annulla con × o Escape idle e mette a fuoco su focusSignal', () => {
  // Given
  album.foto = [];
  const onCancelReply = vi.fn();
  const onFocusInput = vi.fn();
  const { rerender } = render(
    <Provider store={createTestStore()}>
      <MessageComposer
        tacitusId={tacitusId}
        value=""
        theme="light"
        disabled={false}
        placeholder="Scrivi"
        maxLength={100}
        replyTo={{ messageId: 'm-1', senderId: tacitusId, excerpt: 'Ciao Bob' }}
        replyAuthor="Bob"
        onCancelReply={onCancelReply}
        onFocusInput={onFocusInput}
        focusSignal={0}
        onChange={vi.fn()}
        onSend={vi.fn()}
      />
    </Provider>,
  );

  // Then
  expect(screen.getByText('Rispondi a Bob')).toBeDefined();
  expect(screen.getByText('Ciao Bob')).toBeDefined();

  // When: clicca ×
  fireEvent.click(screen.getByRole('button', { name: 'Annulla risposta' }));
  expect(onCancelReply).toHaveBeenCalledTimes(1);

  // When: Escape con textarea a riposo
  const textarea = screen.getByLabelText('Messaggio') as HTMLTextAreaElement;
  fireEvent.keyDown(textarea, { key: 'Escape' });
  expect(onCancelReply).toHaveBeenCalledTimes(2);

  // When: focusSignal incrementa
  rerender(
    <Provider store={createTestStore()}>
      <MessageComposer
        tacitusId={tacitusId}
        value=""
        theme="light"
        disabled={false}
        placeholder="Scrivi"
        maxLength={100}
        replyTo={{ messageId: 'm-1', senderId: tacitusId, excerpt: 'Ciao Bob' }}
        replyAuthor="Bob"
        onCancelReply={onCancelReply}
        onFocusInput={onFocusInput}
        focusSignal={1}
        onChange={vi.fn()}
        onSend={vi.fn()}
      />
    </Provider>,
  );

  // Then
  expect(document.activeElement).toBe(textarea);
  expect(onFocusInput).toHaveBeenCalled();
});

it('supporta scope="gruppo" per useAnteprimaAlbum e annullaAlbumGruppo tramite indicatore compatto (#32)', () => {
  // Given
  album.foto = [];
  const groupId = '6M6H1-AT5B9-4TP0J-V7BX4-V382PG' as GroupId;
  const store = createTestStore();
  store.dispatch(
    progressoAlbumCambiato({
      tacitusId: groupId,
      testo: 'Invio foto 1/2 · 50%',
    }),
  );
  const { container } = render(
    <Provider store={store}>
      <MessageComposer
        scope="gruppo"
        tacitusId={groupId}
        value=""
        theme="light"
        disabled={false}
        placeholder="Scrivi"
        maxLength={100}
        onChange={vi.fn()}
        onSend={vi.fn()}
      />
    </Provider>,
  );

  // When: apre l'indicatore compatto (anello determinato 50%) e clicca Interrompi album
  expect(container.querySelector('.album-transfer-status')).toBeNull();
  const arc = container.querySelector('.transfer-status-ring-arc');
  expect(arc?.classList.contains('is-indeterminate')).toBe(false);
  fireEvent.click(screen.getByRole('button', { name: 'Invio foto 1/2 · 50%' }));
  fireEvent.click(screen.getByRole('button', { name: 'Interrompi album' }));

  // Then
  expect(useAnteprimaAlbumSpy).toHaveBeenCalledWith(groupId, false, 'gruppo');
  expect(groupTransfers.annullaAlbumGruppo).toHaveBeenCalledWith(groupId);
});

it('imposta enterKeyHint="send" sulla textarea del compositore', () => {
  // Given / When
  render(
    <Provider store={createTestStore()}>
      <MessageComposer
        tacitusId={tacitusId}
        value=""
        theme="light"
        disabled={false}
        placeholder="Scrivi"
        maxLength={100}
        onChange={vi.fn()}
        onSend={vi.fn()}
      />
    </Provider>,
  );

  // Then
  const textarea = screen.getByLabelText('Messaggio') as HTMLTextAreaElement;
  expect(textarea.getAttribute('enterkeyhint')).toBe('send');
});

it('abilita il pulsante Invia e spedisce l immagine pronta premendo Invio anche senza testo', () => {
  // Given: immagine pronta nell anteprima e nessun testo scritto
  const onSendText = vi.fn();
  render(
    <Provider store={createTestStore()}>
      <MessageComposer
        tacitusId={tacitusId}
        value=""
        theme="light"
        disabled={false}
        placeholder="Scrivi"
        maxLength={100}
        onChange={vi.fn()}
        onSend={onSendText}
      />
    </Provider>,
  );

  // Then: il pulsante Invia principale è abilitato e l anteprima segnala "Pronto · premi Invio"
  const sendButton = screen.getByRole('button', {
    name: 'Invia',
  }) as HTMLButtonElement;
  expect(sendButton.disabled).toBe(false);
  expect(screen.getByText('Pronto · premi Invio')).toBeDefined();

  // When: si preme Invio nella textarea
  fireEvent.keyDown(screen.getByLabelText('Messaggio'), { key: 'Enter' });

  // Then: invia l album pronto senza inviare testo vuoto
  expect(album.onSend).toHaveBeenCalledTimes(1);
  expect(onSendText).not.toHaveBeenCalled();

  // When: si preme Invio anche con il focus fuori dalla textarea (es. dopo drop o selezione file)
  fireEvent.keyDown(document.body, { key: 'Enter' });

  // Then: invia l album pronto
  expect(album.onSend).toHaveBeenCalledTimes(2);
});

it('non stacca e riattacca il listener globale keydown ad ogni tasto digitato mentre l anteprima album è aperta', () => {
  // Given: anteprima album pronta e spy sui listener window keydown
  const onSendText = vi.fn();
  const onChange = vi.fn();
  const store = createTestStore();
  const addSpy = vi.spyOn(window, 'addEventListener');
  const removeSpy = vi.spyOn(window, 'removeEventListener');

  const { rerender } = render(
    <Provider store={store}>
      <MessageComposer
        tacitusId={tacitusId}
        value=""
        theme="light"
        disabled={false}
        placeholder="Scrivi"
        maxLength={100}
        onChange={onChange}
        onSend={onSendText}
      />
    </Provider>,
  );

  const initialKeydownAdds = addSpy.mock.calls.filter(
    call => call[0] === 'keydown',
  ).length;
  expect(initialKeydownAdds).toBe(1);
  addSpy.mockClear();
  removeSpy.mockClear();

  // When: l'utente digita una didascalia carattere per carattere
  for (const nextValue of ['c', 'ci', 'cia', 'ciao']) {
    rerender(
      <Provider store={store}>
        <MessageComposer
          tacitusId={tacitusId}
          value={nextValue}
          theme="light"
          disabled={false}
          placeholder="Scrivi"
          maxLength={100}
          onChange={onChange}
          onSend={onSendText}
        />
      </Provider>,
    );
  }

  // Then: il listener keydown non è mai stato rimosso o ri-aggiunto durante la digitazione
  expect(addSpy.mock.calls.filter(call => call[0] === 'keydown')).toHaveLength(
    0,
  );
  expect(
    removeSpy.mock.calls.filter(call => call[0] === 'keydown'),
  ).toHaveLength(0);

  // And: premendo Invio fuori dalla textarea legge il testo aggiornato via ref e invia sia album sia testo
  fireEvent.keyDown(document.body, { key: 'Enter' });
  expect(album.onSend).toHaveBeenCalledTimes(1);
  expect(onSendText).toHaveBeenCalledTimes(1);
});

it('naviga i suggerimenti @ menzione con ArrowDown, ArrowUp e hover aggiornando ARIA, classe selected e scrollIntoView', () => {
  // Given: compositore di gruppo con suggerimenti @ aperti (all, alice, alberto)
  album.foto = [];
  const scrollIntoViewSpy = vi.fn();
  render(
    <Provider store={createTestStore()}>
      <MessageComposer
        scope="gruppo"
        tacitusId={groupId}
        value="Ciao @al"
        theme="light"
        disabled={false}
        placeholder="Scrivi"
        maxLength={200}
        mentionCandidates={mentionCandidates}
        onChange={vi.fn()}
        onSend={vi.fn()}
      />
    </Provider>,
  );

  const textarea = screen.getByLabelText('Messaggio') as HTMLTextAreaElement;
  const listbox = screen.getByRole('listbox', {
    name: 'Menziona un membro del gruppo',
  });
  const options = screen.getAllByRole('option');
  for (const option of options) {
    option.scrollIntoView = scrollIntoViewSpy;
  }

  // Then: la prima opzione (@all) è evidenziata con id stabile e ARIA combobox collegato
  expect(listbox.id).not.toBe('');
  expect(options).toHaveLength(3);
  expect(options[0].id).toBe('mention-suggestion-0');
  expect(options[0].getAttribute('aria-selected')).toBe('true');
  expect(options[0].className).toBe('mention-suggestion-item selected');
  expect(options[1].id).toBe('mention-suggestion-1');
  expect(options[1].getAttribute('aria-selected')).toBe('false');
  expect(options[1].className).toBe('mention-suggestion-item');
  expect(textarea.getAttribute('role')).toBe('combobox');
  expect(textarea.getAttribute('aria-autocomplete')).toBe('list');
  expect(textarea.getAttribute('aria-controls')).toBe(listbox.id);
  expect(textarea.getAttribute('aria-expanded')).toBe('true');
  expect(textarea.getAttribute('aria-activedescendant')).toBe(
    'mention-suggestion-0',
  );

  // When: ArrowDown sposta la selezione su alice (indice 1)
  const downEvent = createEvent.keyDown(textarea, { key: 'ArrowDown' });
  fireEvent(textarea, downEvent);

  // Then
  expect(downEvent.defaultPrevented).toBe(true);
  expect(options[0].getAttribute('aria-selected')).toBe('false');
  expect(options[1].getAttribute('aria-selected')).toBe('true');
  expect(options[1].className).toBe('mention-suggestion-item selected');
  expect(textarea.getAttribute('aria-activedescendant')).toBe(
    'mention-suggestion-1',
  );
  expect(scrollIntoViewSpy).toHaveBeenCalledWith({ block: 'nearest' });

  // When: ArrowUp torna a 0, e un altro ArrowUp fa wrap sull ultima opzione (indice 2)
  fireEvent.keyDown(textarea, { key: 'ArrowUp' });
  expect(options[0].getAttribute('aria-selected')).toBe('true');
  const wrapUpEvent = createEvent.keyDown(textarea, { key: 'ArrowUp' });
  fireEvent(textarea, wrapUpEvent);

  // Then
  expect(wrapUpEvent.defaultPrevented).toBe(true);
  expect(options[2].getAttribute('aria-selected')).toBe('true');
  expect(textarea.getAttribute('aria-activedescendant')).toBe(
    'mention-suggestion-2',
  );

  // When: ArrowDown dall ultima opzione fa wrap a 0
  fireEvent.keyDown(textarea, { key: 'ArrowDown' });
  expect(options[0].getAttribute('aria-selected')).toBe('true');

  // When: hover col mouse sulla seconda opzione
  fireEvent.mouseEnter(options[1]);
  expect(options[1].getAttribute('aria-selected')).toBe('true');
  expect(textarea.getAttribute('aria-activedescendant')).toBe(
    'mention-suggestion-1',
  );
});

it('completa la menzione evidenziata con Tab e Enter senza inviare, mantiene il focus e azzera l indice al cambio query', () => {
  // Given: compositore con menzioni aperte e album pronto (non deve inviare l album su Enter)
  const onChange = vi.fn();
  const onSend = vi.fn();
  const store = createTestStore();
  const { rerender } = render(
    <Provider store={store}>
      <MessageComposer
        scope="gruppo"
        tacitusId={groupId}
        value="Ciao @al"
        theme="light"
        disabled={false}
        placeholder="Scrivi"
        maxLength={200}
        mentionCandidates={mentionCandidates}
        onChange={onChange}
        onSend={onSend}
      />
    </Provider>,
  );
  const textarea = screen.getByLabelText('Messaggio') as HTMLTextAreaElement;
  textarea.setSelectionRange(8, 8);
  textarea.focus();

  // When: sposta su alice (indice 1) e preme Tab
  fireEvent.keyDown(textarea, { key: 'ArrowDown' });
  const tabEvent = createEvent.keyDown(textarea, { key: 'Tab' });
  fireEvent(textarea, tabEvent);

  // Then: inserisce @alice , previene Tab di default, non invia e mantiene il focus nella textarea
  expect(tabEvent.defaultPrevented).toBe(true);
  expect(onChange).toHaveBeenLastCalledWith('Ciao @alice ');
  expect(onSend).not.toHaveBeenCalled();
  expect(album.onSend).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(textarea);

  // When: Shift+Enter non seleziona la menzione
  const shiftEnterEvent = createEvent.keyDown(textarea, {
    key: 'Enter',
    shiftKey: true,
  });
  fireEvent(textarea, shiftEnterEvent);
  expect(shiftEnterEvent.defaultPrevented).toBe(false);
  expect(onChange).toHaveBeenCalledTimes(1);

  // When: cambia la query da @al a @ali -> l indice torna a 0 (alice)
  rerender(
    <Provider store={store}>
      <MessageComposer
        scope="gruppo"
        tacitusId={groupId}
        value="Ciao @ali"
        theme="light"
        disabled={false}
        placeholder="Scrivi"
        maxLength={200}
        mentionCandidates={mentionCandidates}
        onChange={onChange}
        onSend={onSend}
      />
    </Provider>,
  );
  expect(screen.getAllByRole('option')).toHaveLength(1);
  expect(screen.getByRole('option').getAttribute('aria-selected')).toBe('true');

  // When: torna a @al, seleziona alberto (indice 2) e preme Enter
  rerender(
    <Provider store={store}>
      <MessageComposer
        scope="gruppo"
        tacitusId={groupId}
        value="Ciao @al"
        theme="light"
        disabled={false}
        placeholder="Scrivi"
        maxLength={200}
        mentionCandidates={mentionCandidates}
        onChange={onChange}
        onSend={onSend}
      />
    </Provider>,
  );
  fireEvent.keyDown(textarea, { key: 'ArrowDown' });
  fireEvent.keyDown(textarea, { key: 'ArrowDown' });
  const enterEvent = createEvent.keyDown(textarea, { key: 'Enter' });
  fireEvent(textarea, enterEvent);

  // Then: inserisce @alberto , non invia testo né album e mantiene il focus
  expect(enterEvent.defaultPrevented).toBe(true);
  expect(onChange).toHaveBeenLastCalledWith('Ciao @alberto ');
  expect(onSend).not.toHaveBeenCalled();
  expect(album.onSend).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(textarea);
});

it('chiude il menu @ menzioni con Escape senza annullare la risposta attiva e lo riapre al cambio di query', () => {
  // Given: compositore con risposta attiva e menu @al aperto
  album.foto = [];
  const onCancelReply = vi.fn();
  const onSend = vi.fn();
  const store = createTestStore();
  const renderWithValue = (value: string) => (
    <Provider store={store}>
      <MessageComposer
        scope="gruppo"
        tacitusId={groupId}
        value={value}
        theme="light"
        disabled={false}
        placeholder="Scrivi"
        maxLength={200}
        replyTo={{ messageId: 'm-1', senderId: tacitusId, excerpt: 'Ciao Bob' }}
        replyAuthor="Bob"
        onCancelReply={onCancelReply}
        mentionCandidates={mentionCandidates}
        onChange={vi.fn()}
        onSend={onSend}
      />
    </Provider>
  );

  const { rerender } = render(renderWithValue('Ciao @al'));
  const textarea = screen.getByLabelText('Messaggio') as HTMLTextAreaElement;
  expect(
    screen.getByRole('listbox', { name: 'Menziona un membro del gruppo' }),
  ).toBeDefined();

  // When: primo Escape chiude solo il menu menzioni
  const escapeEvent = createEvent.keyDown(textarea, { key: 'Escape' });
  fireEvent(textarea, escapeEvent);

  // Then: menu chiuso, ARIA combobox rimosso, risposta attiva NON annullata
  expect(escapeEvent.defaultPrevented).toBe(true);
  expect(
    screen.queryByRole('listbox', { name: 'Menziona un membro del gruppo' }),
  ).toBeNull();
  expect(textarea.getAttribute('role')).toBeNull();
  expect(textarea.getAttribute('aria-autocomplete')).toBeNull();
  expect(textarea.getAttribute('aria-controls')).toBeNull();
  expect(textarea.getAttribute('aria-expanded')).toBeNull();
  expect(textarea.getAttribute('aria-activedescendant')).toBeNull();
  expect(onCancelReply).not.toHaveBeenCalled();

  // When: con il menu chiuso Enter invia il messaggio normalmente
  fireEvent.keyDown(textarea, { key: 'Enter' });
  expect(onSend).toHaveBeenCalledTimes(1);

  // When: secondo Escape a menu chiuso annulla la risposta attiva
  fireEvent.keyDown(textarea, { key: 'Escape' });
  expect(onCancelReply).toHaveBeenCalledTimes(1);

  // When: l utente modifica la query (@ali)
  rerender(renderWithValue('Ciao @ali'));

  // Then: il menu si riapre
  expect(
    screen.getByRole('listbox', { name: 'Menziona un membro del gruppo' }),
  ).toBeDefined();

  // When: richiude @ali, cancella il token e poi ridigita @ali nella stessa posizione
  fireEvent.keyDown(textarea, { key: 'Escape' });
  expect(
    screen.queryByRole('listbox', { name: 'Menziona un membro del gruppo' }),
  ).toBeNull();
  rerender(renderWithValue('Ciao '));
  rerender(renderWithValue('Ciao @ali'));

  // Then: il menu torna ad aprirsi
  expect(
    screen.getByRole('listbox', { name: 'Menziona un membro del gruppo' }),
  ).toBeDefined();
});

it('supporta navigazione e completamento @ menzioni anche con allowPhotos=false e allowPhotos=direct', () => {
  // Given: allowPhotos=false
  const onChangeNoPhotos = vi.fn();
  const onSendNoPhotos = vi.fn();
  const { unmount } = render(
    <Provider store={createTestStore()}>
      <MessageComposer
        allowPhotos={false}
        value="@al"
        theme="light"
        disabled={false}
        placeholder="Scrivi"
        maxLength={200}
        mentionCandidates={mentionCandidates}
        onChange={onChangeNoPhotos}
        onSend={onSendNoPhotos}
      />
    </Provider>,
  );

  // When: Tab seleziona @all (indice 0)
  const textareaNoPhotos = screen.getByLabelText('Messaggio');
  fireEvent.keyDown(textareaNoPhotos, { key: 'Tab' });

  // Then
  expect(onChangeNoPhotos).toHaveBeenCalledWith('@all ');
  expect(onSendNoPhotos).not.toHaveBeenCalled();
  unmount();

  // Given: allowPhotos="direct"
  const onChangeDirect = vi.fn();
  const onSendDirect = vi.fn();
  render(
    <Provider store={createTestStore()}>
      <MessageComposer
        allowPhotos="direct"
        value="@al"
        theme="light"
        disabled={false}
        placeholder="Scrivi"
        maxLength={200}
        mentionCandidates={mentionCandidates}
        onDirectPhotos={vi.fn()}
        onDirectFile={vi.fn()}
        tacitusId={tacitusId}
        onChange={onChangeDirect}
        onSend={onSendDirect}
      />
    </Provider>,
  );

  // When: ArrowDown + Enter seleziona @alice
  const textareaDirect = screen.getByLabelText('Messaggio');
  fireEvent.keyDown(textareaDirect, { key: 'ArrowDown' });
  fireEvent.keyDown(textareaDirect, { key: 'Enter' });

  // Then
  expect(onChangeDirect).toHaveBeenCalledWith('@alice ');
  expect(onSendDirect).not.toHaveBeenCalled();
});

it('non invia un album pronto quando si preme Invio dentro emoji-picker (Shadow DOM retarget o discendente)', () => {
  // Given: album pronto e un elemento <emoji-picker> montato nel documento
  const onSendText = vi.fn();
  const { container } = render(
    <Provider store={createTestStore()}>
      <MessageComposer
        tacitusId={tacitusId}
        value="didascalia"
        theme="light"
        disabled={false}
        placeholder="Scrivi"
        maxLength={100}
        onChange={vi.fn()}
        onSend={onSendText}
      />
    </Provider>,
  );
  const pickerElement = document.createElement('emoji-picker');
  const innerNode = document.createElement('div');
  pickerElement.appendChild(innerNode);
  container.appendChild(pickerElement);

  // When: Invio retargettato su <emoji-picker> o su un suo discendente
  const hostEnter = createEvent.keyDown(pickerElement, { key: 'Enter' });
  fireEvent(pickerElement, hostEnter);
  const innerEnter = createEvent.keyDown(innerNode, { key: 'Enter' });
  fireEvent(innerNode, innerEnter);

  // Then: non invia l album né il testo
  expect(hostEnter.defaultPrevented).toBe(false);
  expect(innerEnter.defaultPrevented).toBe(false);
  expect(album.onSend).not.toHaveBeenCalled();
  expect(onSendText).not.toHaveBeenCalled();
});

it('completa una @ menzione a metà testo preservando il suffisso e posizionando il cursore dopo la menzione', () => {
  // Given: compositore controllato con testo dopo la menzione
  album.foto = [];
  const rafCallbacks: FrameRequestCallback[] = [];
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    rafCallbacks.push(cb);
    return rafCallbacks.length;
  });
  const ControlledComposer = () => {
    const [text, setText] = useState('Ciao @al dopo');
    return (
      <Provider store={createTestStore()}>
        <MessageComposer
          scope="gruppo"
          tacitusId={groupId}
          value={text}
          theme="light"
          disabled={false}
          placeholder="Scrivi"
          maxLength={200}
          mentionCandidates={mentionCandidates}
          onChange={setText}
          onSend={vi.fn()}
        />
      </Provider>
    );
  };
  render(<ControlledComposer />);
  const textarea = screen.getByLabelText('Messaggio') as HTMLTextAreaElement;

  // When: posiziona il cursore subito dopo @al (indice 8) e poi digita "i"
  textarea.setSelectionRange(8, 8);
  fireEvent.select(textarea);
  expect(
    screen.getByRole('listbox', { name: 'Menziona un membro del gruppo' }),
  ).toBeDefined();
  fireEvent.change(textarea, {
    target: { value: 'Ciao @ali dopo', selectionStart: 9 },
  });

  // Then: filtra solo @alice sul token al cursore
  expect(screen.getAllByRole('option')).toHaveLength(1);

  // When: preme Invio per completare la menzione
  fireEvent.keyDown(textarea, { key: 'Enter' });
  while (rafCallbacks.length) {
    rafCallbacks.shift()?.(0);
  }

  // Then: sostituisce solo @ali preservando " dopo" e posiziona il cursore subito dopo "@alice "
  expect(textarea.value).toBe('Ciao @alice  dopo');
  expect(textarea.selectionStart).toBe('Ciao @alice '.length);
  expect(textarea.selectionEnd).toBe('Ciao @alice '.length);
  expect(
    screen.queryByRole('listbox', { name: 'Menziona un membro del gruppo' }),
  ).toBeNull();
});

it('valuta :shortcode e @menzione allo stesso cursore evitando collisioni tra i due menu', async () => {
  // Given: compositore con :m seguito da una menzione in coda @alice
  album.foto = [];
  vi.spyOn(emojiModule, 'searchEmoji').mockResolvedValue([
    {
      unicode: '🌚',
      baseUnicode: '🌚',
      shortcode: 'new_moon_with_face',
      annotation: 'new moon face',
    },
  ]);
  vi.spyOn(emojiModule, 'rememberEmoji').mockResolvedValue(undefined);
  const ControlledComposer = () => {
    const [text, setText] = useState('Ciao :m @alice');
    return (
      <Provider store={createTestStore()}>
        <MessageComposer
          scope="gruppo"
          tacitusId={groupId}
          value={text}
          theme="light"
          disabled={false}
          placeholder="Scrivi"
          maxLength={200}
          mentionCandidates={mentionCandidates}
          onChange={setText}
          onSend={vi.fn()}
        />
      </Provider>
    );
  };
  render(<ControlledComposer />);
  const textarea = screen.getByLabelText('Messaggio') as HTMLTextAreaElement;

  // When: digita "o" dentro :mo all indice 8 (mentre @alice è più avanti in coda)
  fireEvent.change(textarea, {
    target: { value: 'Ciao :mo @alice', selectionStart: 8 },
  });

  // Then: si apre solo il menu emoji e NON il menu menzioni
  await waitFor(() => {
    expect(
      screen.getByRole('listbox', { name: 'Suggerimenti emoji' }),
    ).toBeDefined();
  });
  expect(
    screen.queryByRole('listbox', { name: 'Menziona un membro del gruppo' }),
  ).toBeNull();

  // When: preme Invio per scegliere 🌚
  fireEvent.keyDown(textarea, { key: 'Enter' });

  // Then: sostituisce :mo con 🌚 lasciando intatto @alice
  expect(textarea.value).toBe('Ciao 🌚 @alice');

  // When: sposta il cursore in coda su @alice e clicca
  textarea.setSelectionRange(textarea.value.length, textarea.value.length);
  fireEvent.click(textarea);

  // Then: ora si apre il menu menzioni
  expect(
    screen.getByRole('listbox', { name: 'Menziona un membro del gruppo' }),
  ).toBeDefined();
});

it('chiude il menu @ menzioni cliccando fuori da .message-composer ma resta aperto su pointerdown interno', () => {
  // Given: menu menzioni aperto
  album.foto = [];
  class TestPointerEvent extends MouseEvent {
    readonly pointerType: string;
    constructor(
      type: string,
      init: MouseEventInit & { pointerType?: string } = {},
    ) {
      super(type, init);
      this.pointerType = init.pointerType ?? 'mouse';
    }
  }
  vi.stubGlobal('PointerEvent', TestPointerEvent);
  render(
    <Provider store={createTestStore()}>
      <MessageComposer
        scope="gruppo"
        tacitusId={groupId}
        value="Ciao @al"
        theme="light"
        disabled={false}
        placeholder="Scrivi"
        maxLength={200}
        mentionCandidates={mentionCandidates}
        onChange={vi.fn()}
        onSend={vi.fn()}
      />
    </Provider>,
  );
  const textarea = screen.getByLabelText('Messaggio');
  expect(
    screen.getByRole('listbox', { name: 'Menziona un membro del gruppo' }),
  ).toBeDefined();

  // When: pointerdown dentro il compositore
  fireEvent.pointerDown(textarea);

  // Then: il menu resta aperto
  expect(
    screen.getByRole('listbox', { name: 'Menziona un membro del gruppo' }),
  ).toBeDefined();

  // When: pointerdown fuori da .message-composer
  fireEvent.pointerDown(document.body);

  // Then: il menu si chiude
  expect(
    screen.queryByRole('listbox', { name: 'Menziona un membro del gruppo' }),
  ).toBeNull();
});

it('mostra il microfono con bozza vuota quando onSendVoice è fornito, passa a Invia durante la digitazione e trasforma la pillola in waveform durante la registrazione', async () => {
  // Given: nessuna foto in anteprima, sessione di registrazione mockata e PointerEvent di test
  album.foto = [];
  class TestPointerEvent extends MouseEvent {
    readonly pointerId: number;
    readonly pointerType: string;
    constructor(
      type: string,
      init: MouseEventInit & { pointerId?: number; pointerType?: string } = {},
    ) {
      super(type, init);
      this.pointerId = init.pointerId ?? 1;
      this.pointerType = init.pointerType ?? 'touch';
    }
  }
  vi.stubGlobal('PointerEvent', TestPointerEvent);
  const sampleClip: voiceRecorderModule.RecordedVoiceClip = {
    bytes: new Uint8Array([1, 2, 3, 4]),
    mimeType: 'audio/webm;codecs=opus',
    durationMs: 2_000,
    waveform: [20, 60, 90, 40],
  };
  let recordedCallbacks:
    voiceRecorderModule.VoiceRecordingCallbacks | undefined;
  const stop = vi.fn().mockResolvedValue(sampleClip);
  const cancel = vi.fn();
  vi.spyOn(
    voiceRecorderModule,
    'createVoiceRecordingSession',
  ).mockImplementation(async callbacks => {
    recordedCallbacks = callbacks;
    return { stop, cancel };
  });
  const onSendVoice = vi.fn().mockResolvedValue(undefined);
  const store = createTestStore();

  const ControlledComposer = () => {
    const [draft, setDraft] = useState('');
    return (
      <Provider store={store}>
        <MessageComposer
          tacitusId={tacitusId}
          value={draft}
          theme="light"
          disabled={false}
          placeholder="Scrivi"
          maxLength={200}
          onChange={setDraft}
          onSend={vi.fn()}
          onSendVoice={onSendVoice}
        />
      </Provider>
    );
  };

  const { container } = render(<ControlledComposer />);

  // Then: bozza vuota -> mostra il microfono al posto del pulsante Invia
  expect(
    screen.getByRole('button', { name: 'Registra messaggio vocale' }),
  ).toBeDefined();
  expect(screen.queryByRole('button', { name: 'Invia' })).toBeNull();

  // When: l’utente digita testo -> il microfono lascia posto al pulsante Invia
  fireEvent.change(screen.getByLabelText('Messaggio'), {
    target: { value: 'Ciao' },
  });
  expect(screen.getByRole('button', { name: 'Invia' })).toBeDefined();
  expect(
    screen.queryByRole('button', { name: 'Registra messaggio vocale' }),
  ).toBeNull();

  // When: svuota la bozza -> ritorna il microfono
  fireEvent.change(screen.getByLabelText('Messaggio'), {
    target: { value: '' },
  });
  const micButton = screen.getByRole('button', {
    name: 'Registra messaggio vocale',
  });

  // When: tiene premuto il microfono -> .composer assume composer-recording, textarea sostituita da waveform, micButton resta montato (pointer capture continuo)
  await act(async () => {
    fireEvent.pointerDown(micButton, {
      pointerId: 7,
      clientX: 200,
      clientY: 400,
    });
  });
  act(() => {
    recordedCallbacks?.onElapsedMs(1_200);
    recordedCallbacks?.onLevel(75);
  });

  const composerEl = container.querySelector('.composer');
  expect(composerEl?.className).toContain('composer-recording');
  expect(screen.queryByLabelText('Messaggio')).toBeNull();
  expect(
    screen.getByRole('img', { name: 'Onda acustica del microfono' }),
  ).toBeDefined();
  expect(
    screen.getByRole('button', { name: 'Registra messaggio vocale' }),
  ).toBe(micButton);

  // When: scorre verso l’alto di 64px per bloccare la registrazione
  act(() => {
    fireEvent.pointerMove(micButton, {
      pointerId: 7,
      clientX: 200,
      clientY: 336,
    });
  });

  // Then: in modalità bloccata il pulsante microfono lascia spazio ai comandi Elimina + Invia nella barra
  expect(
    screen.queryByRole('button', { name: 'Registra messaggio vocale' }),
  ).toBeNull();
  expect(
    screen.getByRole('button', { name: 'Elimina registrazione' }),
  ).toBeDefined();
  const sendVoiceBtn = screen.getByRole('button', {
    name: 'Invia messaggio vocale',
  });

  // When: clicca Invia nella barra bloccata
  await act(async () => {
    fireEvent.click(sendVoiceBtn);
  });

  // Then: invia il clip e ripristina il compositore testuale
  expect(stop).toHaveBeenCalledTimes(1);
  expect(onSendVoice).toHaveBeenCalledWith(sampleClip);
  expect(screen.getByLabelText('Messaggio')).toBeDefined();
  expect(container.querySelector('.composer')?.className).not.toContain(
    'composer-recording',
  );
});

it('segnala errori di registrazione vocale nello slice feedback se onVoiceError non è fornito', async () => {
  // Given
  album.foto = [];
  vi.spyOn(
    voiceRecorderModule,
    'createVoiceRecordingSession',
  ).mockRejectedValueOnce(new Error('Accesso al microfono negato.'));
  const store = createTestStore();
  render(
    <Provider store={store}>
      <MessageComposer
        allowPhotos={false}
        value=""
        theme="light"
        disabled={false}
        placeholder="Scrivi"
        maxLength={200}
        onChange={vi.fn()}
        onSend={vi.fn()}
        onSendVoice={vi.fn()}
      />
    </Provider>,
  );

  // When
  await act(async () => {
    fireEvent.keyDown(
      screen.getByRole('button', { name: 'Registra messaggio vocale' }),
      { key: 'Enter' },
    );
  });

  // Then
  expect(store.getState().feedback.errore).toBe('Accesso al microfono negato.');
});

it('espande TransferStatusIndicator da tastiera su focus, chiude con Escape ripristinando il focus senza riaprire e supporta tap/outside tap su mobile (#32)', () => {
  // Given: trasferimento foto in ricezione (senza % -> anello indeterminato)
  class TestPointerEvent extends MouseEvent {
    readonly pointerId: number;
    readonly pointerType: string;
    constructor(
      type: string,
      init: MouseEventInit & { pointerId?: number; pointerType?: string } = {},
    ) {
      super(type, init);
      this.pointerId = init.pointerId ?? 1;
      this.pointerType = init.pointerType ?? 'touch';
    }
  }
  vi.stubGlobal('PointerEvent', TestPointerEvent);
  album.foto = [];
  const store = createTestStore();
  store.dispatch(
    progressoAlbumCambiato({
      tacitusId,
      testo: 'Ricezione foto 1/3',
    }),
  );
  const { container } = render(
    <Provider store={store}>
      <MessageComposer
        tacitusId={tacitusId}
        value=""
        theme="light"
        disabled={false}
        placeholder="Scrivi"
        maxLength={100}
        onChange={vi.fn()}
        onSend={vi.fn()}
      />
    </Provider>,
  );

  const indicator = container.querySelector('.transfer-status-indicator')!;
  const trigger = screen.getByRole('button', { name: 'Ricezione foto 1/3' });
  const arc = container.querySelector('.transfer-status-ring-arc');

  // Then: anello indeterminato e chiuso di default
  expect(arc?.classList.contains('is-indeterminate')).toBe(true);
  expect(trigger.getAttribute('aria-expanded')).toBe('false');
  expect(screen.queryByRole('button', { name: 'Interrompi album' })).toBeNull();

  // When: focus da tastiera sul trigger
  fireEvent.focus(trigger);

  // Then: apre la barra espansa con il pulsante di annullamento raggiungibile via Tab
  expect(trigger.getAttribute('aria-expanded')).toBe('true');
  const cancelBtn = screen.getByRole('button', { name: 'Interrompi album' });
  cancelBtn.focus();
  expect(document.activeElement).toBe(cancelBtn);

  // When: preme Escape mentre il focus è dentro il popover
  fireEvent.keyDown(document, { key: 'Escape' });

  // Then: chiude il popover e riporta il focus sul trigger senza riaprirlo
  expect(trigger.getAttribute('aria-expanded')).toBe('false');
  expect(screen.queryByRole('button', { name: 'Interrompi album' })).toBeNull();
  expect(document.activeElement).toBe(trigger);

  // When: su mobile pointerEnter touch viene ignorato; tap apre e tap successivo chiude
  fireEvent.pointerEnter(indicator, { pointerType: 'touch' });
  expect(trigger.getAttribute('aria-expanded')).toBe('false');

  fireEvent.pointerDown(trigger, { pointerType: 'touch' });
  fireEvent.focus(trigger);
  fireEvent.click(trigger);
  expect(trigger.getAttribute('aria-expanded')).toBe('true');
  expect(
    screen.getByRole('button', { name: 'Interrompi album' }),
  ).toBeDefined();

  // When: tap fuori dal contenitore
  fireEvent.pointerDown(document.body, { pointerType: 'touch' });

  // Then: si chiude
  expect(trigger.getAttribute('aria-expanded')).toBe('false');
  expect(screen.queryByRole('button', { name: 'Interrompi album' })).toBeNull();

  // When: riapre con tap e tocca di nuovo il trigger -> richiude
  fireEvent.pointerDown(trigger, { pointerType: 'touch' });
  fireEvent.click(trigger);
  expect(trigger.getAttribute('aria-expanded')).toBe('true');
  fireEvent.pointerDown(trigger, { pointerType: 'touch' });
  fireEvent.click(trigger);
  expect(trigger.getAttribute('aria-expanded')).toBe('false');

  // When: trasferimento file generico (non foto/album) -> etichetta Interrompi trasferimento e stato chiuso al riavvio
  act(() => {
    store.dispatch(progressoAlbumCambiato({ tacitusId, testo: undefined }));
  });
  expect(container.querySelector('.transfer-status-indicator')).toBeNull();
  act(() => {
    store.dispatch(
      progressoAlbumCambiato({ tacitusId, testo: 'Invio report.pdf · 40%' }),
    );
  });
  const fileTrigger = screen.getByRole('button', {
    name: 'Invio report.pdf · 40%',
  });
  expect(fileTrigger.getAttribute('aria-expanded')).toBe('false');
  fireEvent.click(fileTrigger);
  expect(
    screen.getByRole('button', { name: 'Interrompi trasferimento' }),
  ).toBeDefined();
});

it('espande la dock foto in staging con Aggiungi altre foto, supporta collasso manuale/Escape senza perdere la bozza e si riespande aggiungendo altre foto', () => {
  // Given: compositore con una foto pronta e un banner di risposta attivo
  const store = createTestStore();
  const onCancelReply = vi.fn();
  const onSendText = vi.fn();
  const renderComposer = () => (
    <Provider store={store}>
      <MessageComposer
        tacitusId={tacitusId}
        value=""
        theme="light"
        disabled={false}
        placeholder="Scrivi"
        maxLength={100}
        replyTo={{ messageId: 'm-1', senderId: tacitusId, excerpt: 'Ciao' }}
        replyAuthor="Bob"
        onCancelReply={onCancelReply}
        onChange={vi.fn()}
        onSend={onSendText}
      />
    </Provider>
  );

  const { container, rerender } = render(renderComposer());
  const preview = container.querySelector('.album-preview') as HTMLElement;
  const toggle = screen.getByRole('button', {
    name: /Riduci anteprima album, 1 di 10 foto/i,
  }) as HTMLButtonElement;
  const bodyWrap = container.querySelector(
    '.album-dock-body-wrap',
  ) as HTMLElement;

  // Then: parte espansa in staging, espone Aggiungi altre foto, non ha role="status" dentro il button toggle e non mostra la mini-thumb
  expect(preview.getAttribute('data-collapsed')).toBe('false');
  expect(preview.getAttribute('data-sending')).toBe('false');
  expect(toggle.getAttribute('aria-expanded')).toBe('true');
  expect(toggle.getAttribute('aria-controls')).toBe(bodyWrap.id);
  expect(toggle.querySelector('[role="status"]')).toBeNull();
  expect(bodyWrap.getAttribute('aria-hidden')).toBe('false');
  expect(bodyWrap.hasAttribute('inert')).toBe(false);
  expect(container.querySelector('.album-dock-mini-thumb')).toBeNull();
  const addMoreButton = screen.getByRole('button', {
    name: 'Aggiungi altre foto',
  });
  expect(addMoreButton).toBeDefined();

  // When: clicca Aggiungi altre foto -> delega all'input file Scegli foto
  const fileInput = screen.getByLabelText('Scegli foto') as HTMLInputElement;
  const fileInputClickSpy = vi
    .spyOn(fileInput, 'click')
    .mockImplementation(() => {});
  fireEvent.click(addMoreButton);
  expect(fileInputClickSpy).toHaveBeenCalledTimes(1);

  // When: clicca il toggle per collassare la dock
  fireEvent.click(toggle);

  // Then: si riduce con mini-thumb accessibile, body inert + tabIndex=-1 ma resta inviabile via Invio / pulsante Invia
  expect(preview.getAttribute('data-collapsed')).toBe('true');
  expect(
    screen.getByRole('button', {
      name: /Espandi anteprima album, 1 di 10 foto/i,
    }),
  ).toBe(toggle);
  expect(toggle.getAttribute('aria-expanded')).toBe('false');
  expect(bodyWrap.getAttribute('aria-hidden')).toBe('true');
  expect(bodyWrap.hasAttribute('inert')).toBe(true);
  const collapsedButtons = Array.from(bodyWrap.querySelectorAll('button'));
  expect(collapsedButtons.length).toBeGreaterThan(0);
  for (const button of collapsedButtons) {
    expect(button.tabIndex).toBe(-1);
  }
  const miniThumb = container.querySelector(
    '.album-dock-mini-thumb',
  ) as HTMLImageElement | null;
  expect(miniThumb).not.toBeNull();
  expect(miniThumb?.getAttribute('alt')).toBe('');
  expect(miniThumb?.getAttribute('aria-hidden')).toBe('true');

  fireEvent.keyDown(screen.getByLabelText('Messaggio'), { key: 'Enter' });
  expect(album.onSend).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole('button', { name: 'Invia' }));
  expect(album.onSend).toHaveBeenCalledTimes(2);
  expect(onSendText).not.toHaveBeenCalled();

  // When: clicca il toggle per riespandere, mette il focus dentro il corpo e preme Escape
  fireEvent.click(toggle);
  expect(preview.getAttribute('data-collapsed')).toBe('false');
  expect(bodyWrap.hasAttribute('inert')).toBe(false);
  const cancelAlbumButton = screen.getByRole('button', {
    name: 'Annulla album',
  });
  cancelAlbumButton.focus();
  fireEvent.keyDown(cancelAlbumButton, { key: 'Escape' });

  // Then: Escape richiude la dock e riporta il focus sul toggle senza annullare risposta o foto
  expect(preview.getAttribute('data-collapsed')).toBe('true');
  expect(toggle.getAttribute('aria-expanded')).toBe('false');
  expect(document.activeElement).toBe(toggle);
  expect(onCancelReply).not.toHaveBeenCalled();
  expect(album.onCancel).not.toHaveBeenCalled();

  // When: si aggiunge un'altra foto mentre la dock è collassata
  album.foto = [
    { id: 'foto-1', src: 'data:image/webp;base64,AAAA' },
    { id: 'foto-2', src: 'data:image/webp;base64,BBBB' },
  ];
  rerender(renderComposer());

  // Then: la dock si riespande automaticamente mostrando 2/10 foto e aggiornando il nome accessibile del toggle
  expect(preview.getAttribute('data-collapsed')).toBe('false');
  expect(toggle.getAttribute('aria-expanded')).toBe('true');
  expect(
    screen.getByRole('button', {
      name: /Riduci anteprima album, 2 di 10 foto/i,
    }),
  ).toBe(toggle);
  expect(container.querySelector('.album-dock-count')?.textContent).toBe(
    '2/10 foto',
  );

  // When: si raggiunge il limite di 10 foto
  album.foto = Array.from({ length: 10 }, (_, idx) => ({
    id: `foto-${idx + 1}`,
    src: `data:image/webp;base64,IMG${idx}`,
  }));
  rerender(renderComposer());

  // Then: Aggiungi altre foto viene nascosto al raggiungimento di 10 foto
  expect(
    screen.queryByRole('button', { name: 'Aggiungi altre foto' }),
  ).toBeNull();
});

it('collassa automaticamente la dock al passaggio sending: false -> true, sposta il focus sul toggle e mostra progresso live e fallback conforme WAI-ARIA', () => {
  // Given: due foto pronte in staging con focus sul pulsante Invia album
  album.foto = [
    { id: 'foto-1', src: 'data:image/webp;base64,AAAA' },
    { id: 'foto-2', src: 'data:image/webp;base64,BBBB' },
  ];
  const store = createTestStore();
  const renderComposer = () => (
    <Provider store={store}>
      <MessageComposer
        tacitusId={tacitusId}
        value=""
        theme="light"
        disabled={false}
        placeholder="Scrivi"
        maxLength={100}
        onChange={vi.fn()}
        onSend={vi.fn()}
      />
    </Provider>
  );

  const { container, rerender } = render(renderComposer());
  const sendAlbumButton = screen.getByRole('button', { name: 'Invia album' });
  sendAlbumButton.focus();
  expect(document.activeElement).toBe(sendAlbumButton);

  // When: parte l'invio dell'album prima ancora dell'arrivo di un testo di progresso Redux
  album.sending = true;
  album.sendDisabled = true;
  album.photosDisabled = true;
  rerender(renderComposer());

  const preview = container.querySelector('.album-preview') as HTMLElement;
  const toggle = screen.getByRole('button', {
    name: /Espandi stato invio album, Invio 2 foto…/i,
  }) as HTMLButtonElement;
  const bodyWrap = container.querySelector(
    '.album-dock-body-wrap',
  ) as HTMLElement;
  const statusText = container.querySelector(
    '.album-dock-status-text',
  ) as HTMLElement;
  const progressTrack = container.querySelector(
    '.album-dock-progress-track',
  ) as HTMLElement;

  // Then: collassa automaticamente, sposta il focus sul toggle, tiene role="status" fuori dal <button>, rende inert il body e mostra fallback "Invio 2 foto…"
  expect(preview.getAttribute('data-sending')).toBe('true');
  expect(preview.getAttribute('data-collapsed')).toBe('true');
  expect(toggle.getAttribute('aria-expanded')).toBe('false');
  expect(toggle.querySelector('[role="status"]')).toBeNull();
  expect(bodyWrap.getAttribute('aria-hidden')).toBe('true');
  expect(bodyWrap.hasAttribute('inert')).toBe(true);
  const collapsedSendingButtons = Array.from(
    bodyWrap.querySelectorAll('button'),
  );
  expect(collapsedSendingButtons.length).toBeGreaterThan(0);
  for (const button of collapsedSendingButtons) {
    expect(button.tabIndex).toBe(-1);
  }
  expect(document.activeElement).toBe(toggle);
  expect(container.querySelector('.album-dock-mini-thumb')).not.toBeNull();
  expect(statusText.textContent).toBe('Invio 2 foto…');
  expect(progressTrack.classList.contains('is-indeterminate')).toBe(true);

  // When: lo store Redux aggiorna il progresso live in attesa di consenso
  act(() => {
    store.dispatch(
      progressoAlbumCambiato({
        tacitusId,
        testo: 'In attesa del consenso…',
      }),
    );
  });

  // Then: la testata riflette il testo live Redux restando collassata e nessuna foto viene marcata come "active" prima del trasferimento reale
  expect(preview.getAttribute('data-collapsed')).toBe('true');
  expect(
    screen.getByRole('button', {
      name: /Espandi stato invio album, In attesa del consenso…/i,
    }),
  ).toBe(toggle);
  expect(container.querySelector('.album-dock-status-text')?.textContent).toBe(
    'In attesa del consenso…',
  );
  const consentFigures = Array.from(
    container.querySelectorAll('.album-preview-list figure'),
  );
  expect(consentFigures).toHaveLength(2);
  for (const figure of consentFigures) {
    expect(figure.getAttribute('data-sending-state')).toBeNull();
  }
  const consentImages = Array.from(
    container.querySelectorAll('.album-preview-list figure img'),
  );
  expect(consentImages.map(img => img.getAttribute('alt'))).toEqual([
    'Anteprima 1',
    'Anteprima 2',
  ]);
});

it('permette di espandere la dock durante l invio per ispezionare lo stato per foto, resta aperta ai tick di progresso e interrompe 1:1 o gruppo', () => {
  // Given: 3 foto in invio su chat 1:1 con progresso "Invio foto 2/3 · 50%"
  album.foto = [
    { id: 'foto-1', src: 'data:image/webp;base64,AAA1' },
    { id: 'foto-2', src: 'data:image/webp;base64,AAA2' },
    { id: 'foto-3', src: 'data:image/webp;base64,AAA3' },
  ];
  album.sending = true;
  album.sendDisabled = true;
  album.photosDisabled = true;
  const store = createTestStore();
  store.dispatch(
    progressoAlbumCambiato({
      tacitusId,
      testo: 'Invio foto 2/3 · 50%',
    }),
  );

  const { container } = render(
    <Provider store={store}>
      <MessageComposer
        tacitusId={tacitusId}
        value=""
        theme="light"
        disabled={false}
        placeholder="Scrivi"
        maxLength={100}
        onChange={vi.fn()}
        onSend={vi.fn()}
      />
    </Provider>,
  );

  const preview = container.querySelector('.album-preview') as HTMLElement;
  const toggle = screen.getByRole('button', {
    name: /Espandi stato invio album, Invio foto 2\/3 · 50%/i,
  }) as HTMLButtonElement;

  // Then: parte collassata, con barra determinata e zero role="status" dentro il toggle
  expect(preview.getAttribute('data-collapsed')).toBe('true');
  expect(toggle.querySelector('[role="status"]')).toBeNull();
  expect(
    container
      .querySelector('.album-dock-progress-track')
      ?.classList.contains('is-indeterminate'),
  ).toBe(false);

  // When: l'utente espande la dock per ispezionare le foto durante l'invio
  fireEvent.click(toggle);

  // Then: espande senza pulsanti di rimozione, mostra stato sent/active/queued + alt descrittivi e pulsante Interrompi album
  expect(preview.getAttribute('data-collapsed')).toBe('false');
  expect(toggle.getAttribute('aria-expanded')).toBe('true');
  expect(
    screen.getByRole('button', {
      name: /Riduci stato invio album, Invio foto 2\/3 · 50%/i,
    }),
  ).toBe(toggle);
  expect(toggle.getAttribute('title')).toBe('Riduci stato invio album');
  const sendingList = screen.getByRole('group', { name: 'Foto in invio' });
  expect(sendingList.getAttribute('tabindex')).toBe('0');
  expect(container.querySelectorAll('.album-thumb-remove')).toHaveLength(0);
  expect(
    screen.queryByRole('button', { name: 'Aggiungi altre foto' }),
  ).toBeNull();
  const figures = Array.from(
    container.querySelectorAll('.album-preview-list figure'),
  );
  expect(figures.map(fig => fig.getAttribute('data-sending-state'))).toEqual([
    'sent',
    'active',
    'queued',
  ]);
  const images = Array.from(
    container.querySelectorAll('.album-preview-list figure img'),
  );
  expect(images.map(img => img.getAttribute('alt'))).toEqual([
    'Anteprima 1 (inviata)',
    'Anteprima 2 (in invio)',
    'Anteprima 3 (in coda)',
  ]);
  expect(
    screen.getByRole('button', { name: 'Interrompi album' }),
  ).toBeDefined();

  // When: arriva un tick di progresso successivo ("Invio foto 2/3 · 80%")
  act(() => {
    store.dispatch(
      progressoAlbumCambiato({
        tacitusId,
        testo: 'Invio foto 2/3 · 80%',
      }),
    );
  });

  // Then: la dock resta espansa e aggiorna il testo live
  expect(preview.getAttribute('data-collapsed')).toBe('false');
  expect(toggle.getAttribute('aria-expanded')).toBe('true');
  expect(container.querySelector('.album-dock-status-text')?.textContent).toBe(
    'Invio foto 2/3 · 80%',
  );

  // When: l'utente preme Escape dentro la dock durante l'invio
  const abortButton = screen.getByRole('button', { name: 'Interrompi album' });
  abortButton.focus();
  fireEvent.keyDown(abortButton, { key: 'Escape' });

  // Then: si richiude e riporta il focus sul toggle
  expect(preview.getAttribute('data-collapsed')).toBe('true');
  expect(document.activeElement).toBe(toggle);

  // When: l'utente riapre e clicca Interrompi album (1:1)
  fireEvent.click(toggle);
  fireEvent.click(screen.getByRole('button', { name: 'Interrompi album' }));

  // Then: invoca annullaAlbum con tacitusId
  expect(transfers.annullaAlbum).toHaveBeenCalledWith(tacitusId);

  // Given: scenario gruppo in invio
  cleanup();
  const groupStore = createTestStore();
  groupStore.dispatch(
    progressoAlbumCambiato({
      tacitusId: groupId,
      testo: 'Invio foto 1/3 · 25%',
    }),
  );
  render(
    <Provider store={groupStore}>
      <MessageComposer
        scope="gruppo"
        tacitusId={groupId}
        value=""
        theme="light"
        disabled={false}
        placeholder="Scrivi"
        maxLength={100}
        onChange={vi.fn()}
        onSend={vi.fn()}
      />
    </Provider>,
  );

  // When: espande e clicca Interrompi album nella chat di gruppo
  fireEvent.click(
    screen.getByRole('button', {
      name: /Espandi stato invio album, Invio foto 1\/3 · 25%/i,
    }),
  );
  fireEvent.click(screen.getByRole('button', { name: 'Interrompi album' }));

  // Then: invoca annullaAlbumGruppo con groupId
  expect(groupTransfers.annullaAlbumGruppo).toHaveBeenCalledWith(groupId);
});

it('monta collassata se già in invio, si riespande automaticamente su abort/errore con foto conservate e azzera lo stato al cambio chat', () => {
  // Given: compositore montato direttamente con sending: true e 2 foto
  const otherTacitusId = parseTacitusId('3H3EY-7Q286-1QK7F-R48V1-R05ZKD');
  album.foto = [
    { id: 'foto-1', src: 'data:image/webp;base64,AAA1' },
    { id: 'foto-2', src: 'data:image/webp;base64,AAA2' },
  ];
  album.sending = true;
  album.sendDisabled = true;
  album.photosDisabled = true;
  const store = createTestStore();

  const renderFor = (targetId: typeof tacitusId) => (
    <Provider store={store}>
      <MessageComposer
        tacitusId={targetId}
        value=""
        theme="light"
        disabled={false}
        placeholder="Scrivi"
        maxLength={100}
        onChange={vi.fn()}
        onSend={vi.fn()}
      />
    </Provider>
  );

  const { container, rerender } = render(renderFor(tacitusId));
  const preview = container.querySelector('.album-preview') as HTMLElement;
  const toggle = screen.getByRole('button', {
    name: /Espandi stato invio album/i,
  }) as HTMLButtonElement;

  // Then: al mount diretto in invio parte collassata
  expect(preview.getAttribute('data-collapsed')).toBe('true');
  expect(toggle.getAttribute('aria-expanded')).toBe('false');

  // When: l'invio si interrompe o fallisce conservando le 2 foto in staging (sending: true -> false)
  album.sending = false;
  album.sendDisabled = false;
  album.photosDisabled = false;
  rerender(renderFor(tacitusId));

  // Then: si riespande automaticamente pronta per il retry
  expect(preview.getAttribute('data-sending')).toBe('false');
  expect(preview.getAttribute('data-collapsed')).toBe('false');
  expect(toggle.getAttribute('aria-expanded')).toBe('true');
  expect(screen.getByRole('button', { name: 'Invia album' })).toBeDefined();

  // When: l'utente collassa manualmente in chat A e cambia conversazione verso chat B (staging)
  fireEvent.click(toggle);
  expect(preview.getAttribute('data-collapsed')).toBe('true');
  rerender(renderFor(otherTacitusId));

  // Then: il cambio di tacitusId ripristina la dock espansa per la chat in staging
  expect(preview.getAttribute('data-collapsed')).toBe('false');
  expect(toggle.getAttribute('aria-expanded')).toBe('true');

  // When: cambia di nuovo conversazione verso una chat che è già in invio
  album.sending = true;
  album.sendDisabled = true;
  album.photosDisabled = true;
  rerender(renderFor(tacitusId));

  // Then: il cambio scope verso una chat in invio parte collassato
  expect(preview.getAttribute('data-collapsed')).toBe('true');
  expect(toggle.getAttribute('aria-expanded')).toBe('false');
});

it('nasconde Aggiungi altre foto nella dock mentre la registrazione vocale è attiva', async () => {
  // Given: compositore con una foto in staging, sendDisabled true per mostrare il microfono e sessione vocale mockata
  album.foto = [{ id: 'foto-1', src: 'data:image/webp;base64,AAAA' }];
  album.sendDisabled = true;
  album.photosDisabled = false;
  const stop = vi.fn().mockResolvedValue({
    bytes: new Uint8Array([1, 2, 3]),
    mimeType: 'audio/webm;codecs=opus',
    durationMs: 1_500,
    waveform: [30, 60],
  });
  const cancel = vi.fn();
  vi.spyOn(
    voiceRecorderModule,
    'createVoiceRecordingSession',
  ).mockResolvedValue({ stop, cancel });

  render(
    <Provider store={createTestStore()}>
      <MessageComposer
        tacitusId={tacitusId}
        value=""
        theme="light"
        disabled={false}
        placeholder="Scrivi"
        maxLength={100}
        onChange={vi.fn()}
        onSend={vi.fn()}
        onSendVoice={vi.fn()}
      />
    </Provider>,
  );

  // Then: prima della registrazione Aggiungi altre foto è visibile
  expect(
    screen.getByRole('button', { name: 'Aggiungi altre foto' }),
  ).toBeDefined();

  // When: l'utente avvia la registrazione vocale bloccata da tastiera
  await act(async () => {
    fireEvent.keyDown(
      screen.getByRole('button', { name: 'Registra messaggio vocale' }),
      { key: 'Enter' },
    );
  });

  // Then: durante la registrazione vocale Aggiungi altre foto è nascosto
  expect(
    screen.queryByRole('button', { name: 'Aggiungi altre foto' }),
  ).toBeNull();

  // When: l'utente annulla la registrazione vocale
  fireEvent.click(
    screen.getByRole('button', { name: 'Elimina registrazione' }),
  );

  // Then: Aggiungi altre foto torna disponibile
  expect(
    screen.getByRole('button', { name: 'Aggiungi altre foto' }),
  ).toBeDefined();
});

it('sopprime TransferStatusIndicator mentre l album è in invio nella dock e lo mantiene per ricezione album o trasferimenti file', () => {
  // Given: album in uscita attivo (sending: true) con progresso nello store Redux
  album.foto = [
    { id: 'foto-1', src: 'data:image/webp;base64,AAA1' },
    { id: 'foto-2', src: 'data:image/webp;base64,AAA2' },
  ];
  album.sending = true;
  album.sendDisabled = true;
  album.photosDisabled = true;
  const store = createTestStore();
  store.dispatch(
    progressoAlbumCambiato({
      tacitusId,
      testo: 'Invio foto 1/2 · 40%',
    }),
  );

  const renderComposer = () => (
    <Provider store={store}>
      <MessageComposer
        tacitusId={tacitusId}
        value=""
        theme="light"
        disabled={false}
        placeholder="Scrivi"
        maxLength={100}
        onChange={vi.fn()}
        onSend={vi.fn()}
      />
    </Provider>
  );

  const { container, rerender } = render(renderComposer());

  // Then: TransferStatusIndicator è soppresso per evitare telemetria duplicata mentre la dock mostra lo stato
  expect(container.querySelector('.transfer-status-indicator')).toBeNull();
  expect(container.querySelector('.transfer-status-trigger')).toBeNull();
  expect(container.querySelector('.album-dock-status-text')?.textContent).toBe(
    'Invio foto 1/2 · 40%',
  );

  // When: l'invio album termina (sending: false) e parte un trasferimento in ricezione
  album.sending = false;
  album.sendDisabled = false;
  album.photosDisabled = false;
  album.foto = [];
  act(() => {
    store.dispatch(
      progressoAlbumCambiato({
        tacitusId,
        testo: 'Ricezione foto 1/3 · 30%',
      }),
    );
  });
  rerender(renderComposer());

  // Then: TransferStatusIndicator torna a essere montato per la ricezione album
  expect(container.querySelector('.transfer-status-indicator')).not.toBeNull();
  expect(
    screen.getByRole('button', { name: 'Ricezione foto 1/3 · 30%' }),
  ).toBeDefined();

  // When: parte un trasferimento file con sending: false
  act(() => {
    store.dispatch(
      progressoAlbumCambiato({
        tacitusId,
        testo: 'Invio documento.pdf · 60%',
      }),
    );
  });

  // Then: TransferStatusIndicator gestisce anche il trasferimento file
  expect(container.querySelector('.transfer-status-indicator')).not.toBeNull();
  expect(
    screen.getByRole('button', { name: 'Invio documento.pdf · 60%' }),
  ).toBeDefined();
});

it('preserva e recupera il focus senza mai farlo cadere su document.body su rimozione foto, interruzione invio e annullamento album', () => {
  // Given: due foto in staging con focus su Rimuovi foto 1
  album.foto = [
    { id: 'foto-1', src: 'data:image/webp;base64,AAA1' },
    { id: 'foto-2', src: 'data:image/webp;base64,AAA2' },
  ];
  const store = createTestStore();
  const renderComposer = () => (
    <Provider store={store}>
      <MessageComposer
        tacitusId={tacitusId}
        value=""
        theme="light"
        disabled={false}
        placeholder="Scrivi"
        maxLength={100}
        onChange={vi.fn()}
        onSend={vi.fn()}
      />
    </Provider>
  );

  const { rerender } = render(renderComposer());
  const firstRemove = screen.getByRole('button', { name: 'Rimuovi foto 1' });
  firstRemove.focus();
  expect(document.activeElement).toBe(firstRemove);

  // When: l'utente clicca Rimuovi foto 1 e la foto viene rimossa dalla lista
  fireEvent.click(firstRemove);
  album.foto = [{ id: 'foto-2', src: 'data:image/webp;base64,AAA2' }];
  rerender(renderComposer());

  // Then: il focus passa al pulsante di rimozione successivo e non cade mai su document.body
  const remainingRemove = screen.getByRole('button', {
    name: 'Rimuovi foto 1',
  });
  expect(document.activeElement).not.toBe(document.body);
  expect(document.activeElement).toBe(remainingRemove);

  // When: parte l'invio, l'utente espande la dock, mette a fuoco Interrompi album e l'invio si interrompe (sending: true -> false)
  album.sending = true;
  album.sendDisabled = true;
  album.photosDisabled = true;
  rerender(renderComposer());

  const sendingToggle = screen.getByRole('button', {
    name: /Espandi stato invio album/i,
  });
  fireEvent.click(sendingToggle);
  const abortButton = screen.getByRole('button', { name: 'Interrompi album' });
  abortButton.focus();
  expect(document.activeElement).toBe(abortButton);

  fireEvent.click(abortButton);
  album.sending = false;
  album.sendDisabled = false;
  album.photosDisabled = false;
  rerender(renderComposer());

  // Then: il focus viene recuperato sul toggle della dock (mai su document.body)
  expect(document.activeElement).not.toBe(document.body);
  expect(document.activeElement).toBe(sendingToggle);

  // When: l'utente mette a fuoco Annulla album e chiude l'anteprima (visible: true -> false)
  const cancelButton = screen.getByRole('button', { name: 'Annulla album' });
  cancelButton.focus();
  expect(document.activeElement).toBe(cancelButton);
  fireEvent.click(cancelButton);
  album.foto = [];
  rerender(renderComposer());

  // Then: il focus viene ripristinato sulla textarea Messaggio del compositore
  expect(document.activeElement).toBe(screen.getByLabelText('Messaggio'));
});

it('gestisce preparing=true con foto vuote senza lista miniature né mini-thumb da collassata e si riespande su preparing: false -> true', () => {
  // Given: compositore nello stato iniziale di preparazione foto (foto = [], preparing = true)
  album.foto = [];
  album.preparing = true;
  album.sending = false;
  album.sendDisabled = true;
  album.photosDisabled = false;
  const store = createTestStore();
  const renderComposer = () => (
    <Provider store={store}>
      <MessageComposer
        tacitusId={tacitusId}
        value=""
        theme="light"
        disabled={false}
        placeholder="Scrivi"
        maxLength={100}
        onChange={vi.fn()}
        onSend={vi.fn()}
      />
    </Provider>
  );

  const { container, rerender } = render(renderComposer());
  const preview = container.querySelector('.album-preview') as HTMLElement;
  const toggle = screen.getByRole('button', {
    name: /Riduci anteprima album, 0 di 10 foto/i,
  }) as HTMLButtonElement;

  // Then: mostra 0/10 foto e Preparazione foto…, disabilita Invia album, abilita Annulla album e omette lista e Aggiungi altre foto
  expect(preview.getAttribute('data-collapsed')).toBe('false');
  expect(toggle.querySelector('[role="status"]')).toBeNull();
  expect(container.querySelector('.album-dock-count')?.textContent).toBe(
    '0/10 foto',
  );
  expect(screen.getByText('Preparazione foto…')).toBeDefined();
  expect(
    (screen.getByRole('button', { name: 'Invia album' }) as HTMLButtonElement)
      .disabled,
  ).toBe(true);
  expect(
    (screen.getByRole('button', { name: 'Annulla album' }) as HTMLButtonElement)
      .disabled,
  ).toBe(false);
  expect(container.querySelector('.album-preview-list')).toBeNull();
  expect(
    screen.queryByRole('button', { name: 'Aggiungi altre foto' }),
  ).toBeNull();

  // When: l'utente collassa la dock mentre foto è ancora vuota
  fireEvent.click(toggle);

  // Then: nessuna mini-thumb viene renderizzata
  expect(preview.getAttribute('data-collapsed')).toBe('true');
  expect(container.querySelector('.album-dock-mini-thumb')).toBeNull();

  // When: la preparazione termina con una foto, l'utente collassa e poi avvia una nuova preparazione (preparing: false -> true)
  album.preparing = false;
  album.sendDisabled = false;
  album.foto = [{ id: 'foto-1', src: 'data:image/webp;base64,AAAA' }];
  rerender(renderComposer());
  expect(preview.getAttribute('data-collapsed')).toBe('false');

  fireEvent.click(toggle);
  expect(preview.getAttribute('data-collapsed')).toBe('true');

  album.preparing = true;
  album.sendDisabled = true;
  rerender(renderComposer());

  // Then: la transizione preparing: false -> true riespande automaticamente la dock collassata
  expect(preview.getAttribute('data-collapsed')).toBe('false');
  expect(toggle.getAttribute('aria-expanded')).toBe('true');
});

it('ripristina la dock espansa all apertura di una nuova sessione di staging dopo visible: true -> false -> true', () => {
  // Given: compositore con una foto in staging
  album.foto = [{ id: 'foto-1', src: 'data:image/webp;base64,AAA1' }];
  const store = createTestStore();
  const renderComposer = () => (
    <Provider store={store}>
      <MessageComposer
        tacitusId={tacitusId}
        value=""
        theme="light"
        disabled={false}
        placeholder="Scrivi"
        maxLength={100}
        onChange={vi.fn()}
        onSend={vi.fn()}
      />
    </Provider>
  );

  const { container, rerender } = render(renderComposer());
  const initialToggle = screen.getByRole('button', {
    name: /Riduci anteprima album, 1 di 10 foto/i,
  });

  // When: l'utente collassa la dock, annulla l'album (visible: false) e poi prepara una nuova foto (visible: true)
  fireEvent.click(initialToggle);
  expect(
    container.querySelector('.album-preview')?.getAttribute('data-collapsed'),
  ).toBe('true');

  album.foto = [];
  rerender(renderComposer());
  expect(container.querySelector('.album-preview')).toBeNull();

  album.foto = [{ id: 'foto-2', src: 'data:image/webp;base64,AAA2' }];
  rerender(renderComposer());

  // Then: la nuova sessione di staging si apre espansa
  const reopenedPreview = container.querySelector(
    '.album-preview',
  ) as HTMLElement;
  const reopenedToggle = screen.getByRole('button', {
    name: /Riduci anteprima album, 1 di 10 foto/i,
  });
  expect(reopenedPreview.getAttribute('data-collapsed')).toBe('false');
  expect(reopenedToggle.getAttribute('aria-expanded')).toBe('true');
});

it('invia la didascalia con le foto senza spedire la bozza del compositore', () => {
  // Given
  const send = vi.fn();
  render(
    <Provider store={createTestStore()}>
      <MessageComposer
        tacitusId={tacitusId}
        value="bozza privata"
        theme="light"
        disabled={false}
        placeholder="Scrivi"
        maxLength={100}
        onChange={vi.fn()}
        onSend={send}
      />
    </Provider>,
  );
  // When
  fireEvent.change(screen.getByLabelText('Didascalia foto'), {
    target: { value: 'Gita in montagna' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Invia album' }));
  // Then
  expect(album.onSend).toHaveBeenCalledWith('Gita in montagna');
  expect(send).not.toHaveBeenCalled();
});

it('permette didascalia e modifica anche per le foto dei Messaggi salvati', () => {
  // Given
  const save = vi.fn();
  render(
    <Provider store={createTestStore()}>
      <MessageComposer
        allowPhotos="direct"
        tacitusId={tacitusId}
        onDirectPhotos={save}
        onDirectFile={vi.fn()}
        value=""
        disabled={false}
        theme="light"
        placeholder="Scrivi"
        maxLength={100}
        onChange={vi.fn()}
        onSend={vi.fn()}
      />
    </Provider>,
  );
  // When
  const caption = screen.getByLabelText('Didascalia foto');
  fireEvent.change(caption, { target: { value: 'Privato' } });
  fireEvent.click(screen.getByRole('button', { name: 'Salva album' }));
  // Then
  expect(caption.hasAttribute('data-private-edit')).toBe(true);
  expect(useAnteprimaAlbumSpy).toHaveBeenCalledWith(tacitusId, false, save);
  expect(album.onSend).toHaveBeenCalledWith('Privato');
  expect(screen.getByRole('button', { name: 'Modifica foto 1' })).toBeDefined();
});
