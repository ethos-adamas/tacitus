import { configureStore, createListenerMiddleware } from '@reduxjs/toolkit';
import { afterEach, expect, it, vi } from 'vitest';
import { removeLocalCopies } from '../../../infrastructure/persistence/localStorageUsage';
import { enqueueStateSave } from '../../../infrastructure/persistence/localPersistence';
import { parseTacitusId } from '../../../domain/tacitusId';
import { rootReducer } from '../../store/rootReducer';
import { identitaLocaleDisponibile } from '../../store/identitaLocaleSlice';
import {
  anteprimaImpostata,
  ultraPrivacyImpostata,
} from '../../store/preferenzeChatSlice';
import { contattoAssociato, messaggioRicevuto } from '../../store/eventi';
import { eliminaCronologie } from '../../messaging/eliminaCronologie';
import type { StartListening } from '../../store/listenerMiddleware';
import { registerPersistenzaListeners } from '../persistenzaListeners';

vi.mock('../../../infrastructure/identity/identitaLocaleCorrente', () => ({
  leggiIdentitaLocale: () => ({ provider: 'browser', tacitusId: 'locale' }),
}));
vi.mock('../../../infrastructure/persistence/localPersistence', () => ({
  enqueueStateSave: vi.fn(async () => {}),
}));
vi.mock('../../../infrastructure/persistence/localStorageUsage', () => ({
  removeLocalCopies: vi.fn(async () => {}),
}));

const bob = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');
const carol = parseTacitusId('3H3EY-7Q286-1QK7F-R48V1-R05ZKD');
const setup = () => {
  const middleware = createListenerMiddleware();
  registerPersistenzaListeners(middleware.startListening as StartListening);
  const store = configureStore({
    reducer: rootReducer,
    middleware: defaults => defaults().prepend(middleware.middleware),
  });
  store.dispatch(
    identitaLocaleDisponibile({ tacitusId: carol, nickname: 'carol' }),
  );
  store.dispatch(
    contattoAssociato({ tacitusId: bob, nickname: 'bob', online: true }),
  );
  store.dispatch(
    contattoAssociato({ tacitusId: carol, nickname: 'carol', online: true }),
  );
  return store;
};
afterEach(() => {
  vi.clearAllMocks();
});

it('scrive le preferenze nello snapshot appena cambiano e le rimuove al ripristino dei valori iniziali', () => {
  // Given
  const store = setup();

  // When
  store.dispatch(ultraPrivacyImpostata(true));
  store.dispatch(anteprimaImpostata(true));

  // Then
  expect(
    vi.mocked(enqueueStateSave).mock.lastCall?.[1].preferenzeChat,
  ).toMatchObject({ ultraPrivacy: true, anteprimaUltimoMessaggio: true });
  store.dispatch(ultraPrivacyImpostata(false));
  store.dispatch(anteprimaImpostata(false));
  expect(
    vi.mocked(enqueueStateSave).mock.lastCall?.[1].preferenzeChat,
  ).toBeUndefined();
});

it('rimuove le sole copie non più usate dopo il salvataggio della cronologia svuotata', async () => {
  // Given
  const store = setup();
  const vocale = {
    blobId: 'audio',
    key: 'key',
    iv: 'iv',
    sha256: 'hash',
    mimeType: 'audio/webm',
    durationMs: 3000,
    sizeBytes: 3000,
    waveform: [1],
  };
  for (const tacitusId of [bob, carol]) {
    store.dispatch(
      messaggioRicevuto({
        tacitusId,
        messaggio: {
          id: 'm1',
          direzione: 'ricevuto',
          creatoIl: 1,
          testo: '',
          vocale,
        },
      }),
    );
  }
  store.dispatch(
    messaggioRicevuto({
      tacitusId: bob,
      messaggio: {
        id: 'm2',
        direzione: 'ricevuto',
        creatoIl: 2,
        testo: '',
        album: { id: 'foto', count: 1 },
      },
    }),
  );
  let resolveSave!: () => void;
  const pending = new Promise<void>(resolve => {
    resolveSave = resolve;
  });
  vi.mocked(enqueueStateSave).mockReturnValueOnce(pending);

  // When
  store.dispatch(eliminaCronologie({ contatti: [bob], gruppi: [] }));
  await Promise.resolve();
  expect(removeLocalCopies).not.toHaveBeenCalled();
  resolveSave();

  // Then
  await vi.waitFor(() =>
    expect(removeLocalCopies).toHaveBeenCalledWith(expect.anything(), [
      { assetKind: 'album', assetId: 'foto', scopeId: bob },
    ]),
  );
  expect(
    vi.mocked(enqueueStateSave).mock.lastCall?.[1].conversazioni.perContatto[
      bob
    ].messaggi,
  ).toEqual([]);
});
