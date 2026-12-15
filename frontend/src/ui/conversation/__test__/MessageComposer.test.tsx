import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { Provider } from 'react-redux';
import { createTestStore } from '../../../application/store/store';
import {
  offertaAlbumRicevuta,
  progressoAlbumCambiato,
} from '../../../application/store/albumSlice';
import type { GroupId } from '../../../domain/gruppi';
import { parseTacitusId } from '../../../domain/tacitusId';
import MessageComposer from '../MessageComposer';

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
  album.foto = [{ id: 'foto-1', src: 'data:image/webp;base64,AAAA' }];
  vi.clearAllMocks();
});

const tacitusId = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');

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

it('mostra il progresso nel gruppo annullabile del trasferimento', () => {
  // Given
  album.foto = [];
  const store = createTestStore();
  store.dispatch(
    progressoAlbumCambiato({
      tacitusId,
      testo: 'Invio foto 1 di 2…',
    }),
  );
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
  fireEvent.click(screen.getByRole('button', { name: 'Interrompi album' }));

  // Then
  expect(screen.getByRole('status').className).toContain('album-progress');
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
  expect(menuItems.map(item => item.getAttribute('aria-label'))).toEqual([
    'Aggiungi foto',
    'Allega file',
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

it('supporta scope="gruppo" per useAnteprimaAlbum e annullaAlbumGruppo', () => {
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
  render(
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

  // When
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
