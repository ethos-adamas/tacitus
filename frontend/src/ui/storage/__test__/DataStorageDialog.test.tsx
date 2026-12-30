import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { Provider } from 'react-redux';
import { afterEach, it, expect, vi } from 'vitest';
import { createTestStore } from '../../../application/store/store';
import { identitaLocaleDisponibile } from '../../../application/store/identitaLocaleSlice';
import { contattoAssociato } from '../../../application/store/eventi';
import { parseTacitusId } from '../../../domain/tacitusId';
import {
  memorizzaIdentitaLocale,
  rimuoviIdentitaLocale,
} from '../../../infrastructure/identity/identitaLocaleCorrente';
import {
  saveFile,
  loadFile,
} from '../../../infrastructure/persistence/encryptedAssetStore';
import { resetDatabaseConnection } from '../../../infrastructure/persistence/idbConnection';
import { createMemoryIndexedDb } from '../../../infrastructure/persistence/__test__/memoryIndexedDb';
import AppHeader from '../../shell/AppHeader';

const own = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');
const bob = parseTacitusId('1A1CW-5N064-ZNH5D-P26S0-P83XHB');
const setup = async () => {
  vi.stubGlobal('indexedDB', createMemoryIndexedDb().indexedDB);
  const identity = {
    provider: 'browser' as const,
    nickname: 'alice',
    tacitusId: own,
    publicKey: new Uint8Array(),
    privateKey: {} as CryptoKey,
    storageKey: await crypto.subtle.generateKey(
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt'],
    ),
  };
  memorizzaIdentitaLocale(identity);
  const file = {
    id: crypto.randomUUID(),
    size: 3,
    name: 'note.txt',
    mimeType: 'text/plain',
  };
  const video = {
    ...file,
    id: crypto.randomUUID(),
    name: 'vacanze.mp4',
    mimeType: 'video/mp4',
  };
  const messages = [file, video].map(asset => ({
    id: asset.id,
    testo: 'Appunti',
    direzione: 'ricevuto' as const,
    creatoIl: 123,
    file: asset,
  }));
  const store = createTestStore({
    conversazioni: {
      perContatto: {
        [bob]: { tacitusId: bob, bozza: '', nonLetti: 0, messaggi: messages },
      },
    },
  });
  store.dispatch(
    identitaLocaleDisponibile({ nickname: identity.nickname, tacitusId: own }),
  );
  store.dispatch(
    contattoAssociato({ nickname: 'bob', tacitusId: bob, online: false }),
  );
  await saveFile(identity, bob, file, new Uint8Array(3));
  await saveFile(identity, bob, video, new Uint8Array(3));
  render(
    <Provider store={store}>
      <AppHeader />
    </Provider>,
  );
  fireEvent.click(screen.getByLabelText('Impostazioni'));
  fireEvent.click(
    await screen.findByRole('button', { name: 'Dati e archiviazione' }),
  );
  fireEvent.click(
    await screen.findByRole('button', { name: 'Gestisci spazio' }),
  );
  await screen.findByText('vacanze.mp4');
  return { store, file, video, identity };
};
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  rimuoviIdentitaLocale();
  resetDatabaseConnection();
  vi.unstubAllGlobals();
});

it('mostra spazio totale e per chat e conferma la rimozione dei soli video conservando file, messaggi e contatti', async () => {
  // Given
  const { store, file, video, identity } = await setup();
  expect(screen.getByRole('option', { name: /bob · \d+ B/ })).toBeDefined();
  expect(screen.getByText('Spazio occupato')).toBeDefined();

  // When
  fireEvent.click(screen.getByRole('checkbox', { name: /Video/ }));
  fireEvent.click(screen.getByRole('button', { name: /Libera/ }));
  expect(screen.getByRole('alertdialog').textContent).toContain(
    'solo da questo dispositivo',
  );
  await expect(loadFile(identity, bob, video.id)).resolves.toBeDefined();
  fireEvent.click(screen.getByRole('button', { name: 'Rimuovi copie locali' }));

  // Then
  await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
  await expect(loadFile(identity, bob, video.id)).rejects.toThrow();
  await expect(loadFile(identity, bob, file.id)).resolves.toBeDefined();
  expect(store.getState().conversazioni.perContatto[bob].messaggi).toHaveLength(
    2,
  );
  expect(store.getState().relazioni.contatti[bob].nickname).toBe('bob');
});

it('esporta, legge localmente i messaggi e torna alle impostazioni senza importare dati', async () => {
  // Given
  const { store } = await setup();
  const passphrase = 'password diversa dal codice';
  const save = vi
    .spyOn(URL, 'createObjectURL')
    .mockReturnValue('blob:archivio');
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
  const state = store.getState();
  fireEvent.click(screen.getByText('Esporta cronologia'));
  fireEvent.change(screen.getByLabelText('Password archivio'), {
    target: { value: passphrase },
  });
  fireEvent.change(screen.getByLabelText('Ripeti password'), {
    target: { value: passphrase },
  });

  // When
  fireEvent.click(screen.getByText('Crea archivio cifrato'));
  const link = await screen.findByText('Scarica archivio');
  expect(link.getAttribute('download')).toBe('cronologia.tacitus');
  const file = save.mock.calls[0][0];
  fireEvent.click(screen.getByText('Indietro'));
  fireEvent.click(screen.getByText('Apri archivio'));
  fireEvent.change(screen.getByLabelText('Archivio cifrato'), {
    target: { files: [file] },
  });
  fireEvent.change(screen.getByLabelText('Password archivio'), {
    target: { value: passphrase },
  });
  fireEvent.submit(screen.getByText('Leggi cronologia').closest('form')!);

  // Then
  expect(await screen.findAllByText(/Appunti/)).toHaveLength(2);
  expect(store.getState()).toBe(state);
  fireEvent.click(screen.getByText('Indietro'));
  expect(screen.queryAllByText(/Appunti/)).toHaveLength(0);
});
