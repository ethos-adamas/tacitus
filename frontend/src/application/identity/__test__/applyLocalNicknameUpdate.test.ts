import { configureStore } from '@reduxjs/toolkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseGroupId } from '../../../domain/gruppi';
import { parseTacitusId } from '../../../domain/tacitusId';
import {
  leggiIdentitaLocale,
  memorizzaIdentitaLocale,
  rimuoviIdentitaLocale,
} from '../../../infrastructure/identity/identitaLocaleCorrente';
import type { LocalIdentity } from '../../../infrastructure/identity/identityProvider';
import { gruppiReducer, gruppoCreato } from '../../store/gruppiSlice';
import {
  identitaLocaleDisponibile,
  identitaLocaleReducer,
} from '../../store/identitaLocaleSlice';
import { applyLocalNicknameUpdate } from '../applyLocalNicknameUpdate';

const { saveIdentityMock, updateStoredIdentityNicknameMock } = vi.hoisted(
  () => ({
    saveIdentityMock: vi.fn(async () => undefined),
    updateStoredIdentityNicknameMock: vi.fn(async () => undefined),
  }),
);

vi.mock('../../../infrastructure/identity/identityProvider', () => ({
  updateStoredIdentityNickname: updateStoredIdentityNicknameMock,
}));

vi.mock('../../../infrastructure/persistence/localPersistence', () => ({
  saveIdentity: saveIdentityMock,
}));

const ALICE_ID = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');
const GROUP_ID = parseGroupId('5G5DX-6P175-0PJ6E-Q37T0-Q94YJC');

const makeStore = (nickname = 'alice', nicknameUpdatedAt?: number) => {
  const store = configureStore({
    reducer: {
      identitaLocale: identitaLocaleReducer,
      gruppi: gruppiReducer,
    },
  });
  store.dispatch(
    identitaLocaleDisponibile({
      nickname,
      tacitusId: ALICE_ID,
      ...(nicknameUpdatedAt !== undefined ? { nicknameUpdatedAt } : {}),
    }),
  );
  store.dispatch(
    gruppoCreato({
      groupId: GROUP_ID,
      nome: 'Team',
      creatoreId: ALICE_ID,
      stato: 'attivo',
      epocaCorrente: 1,
      certificatoMembro: {
        creatoreNickname: nickname,
        creatoreIdentityNickname: 'alice',
        creatorePublicKey: 'pk',
        epoca: 1,
        firma: 'sig',
      },
      membri: {
        [ALICE_ID]: { tacitusId: ALICE_ID, nickname, epoca: 1 },
      },
      invitatiInAttesa: {},
      revoche: {},
      messaggi: [],
      bozza: '',
      nonLetti: 0,
    }),
  );
  return store;
};

const makeIdentity = (
  overrides: Partial<LocalIdentity> = {},
): LocalIdentity => ({
  provider: 'browser',
  nickname: 'alice',
  identityNickname: 'alice',
  tacitusId: ALICE_ID,
  publicKey: new Uint8Array(65),
  privateKey: {} as CryptoKey,
  storageKey: {} as CryptoKey,
  ...overrides,
});

describe('applyLocalNicknameUpdate', () => {
  afterEach(() => {
    rimuoviIdentitaLocale();
    saveIdentityMock.mockReset();
    updateStoredIdentityNicknameMock.mockReset();
  });

  it('aggiorna in modo coordinato IndexedDB, memoria locale, identitaLocale e gruppi con awaitPersistence', async () => {
    // Given
    const store = makeStore('alice', 1_000);
    memorizzaIdentitaLocale(makeIdentity({ identityNickname: undefined }));

    // When
    const applied = await applyLocalNicknameUpdate({
      dispatch: store.dispatch,
      getState: store.getState,
      nickname: 'alice_nuova',
      aggiornatoIl: 2_000,
      awaitPersistence: true,
    });

    // Then
    expect(applied).toBe(true);
    expect(updateStoredIdentityNicknameMock).toHaveBeenCalledWith(
      'alice_nuova',
    );
    expect(leggiIdentitaLocale().nickname).toBe('alice_nuova');
    expect(leggiIdentitaLocale().identityNickname).toBe('alice');
    expect(store.getState().identitaLocale).toMatchObject({
      stato: 'pronta',
      identita: { nickname: 'alice_nuova' },
      nicknameUpdatedAt: 2_000,
    });
    expect(
      store.getState().gruppi.perGruppo[GROUP_ID].membri[ALICE_ID].nickname,
    ).toBe('alice_nuova');
  });

  it('ignora aggiornamenti remoti obsoleti o non validi quando validateRemote è true', async () => {
    // Given
    const store = makeStore('alice_corrente', 5_000);
    memorizzaIdentitaLocale(makeIdentity({ nickname: 'alice_corrente' }));

    // When
    const stale = await applyLocalNicknameUpdate({
      dispatch: store.dispatch,
      getState: store.getState,
      nickname: 'alice_vecchia',
      aggiornatoIl: 4_000,
      validateRemote: true,
    });
    const invalid = await applyLocalNicknameUpdate({
      dispatch: store.dispatch,
      getState: store.getState,
      nickname: 'a!',
      aggiornatoIl: 6_000,
      validateRemote: true,
    });

    // Then
    expect(stale).toBe(false);
    expect(invalid).toBe(false);
    expect(updateStoredIdentityNicknameMock).not.toHaveBeenCalled();
    expect(leggiIdentitaLocale().nickname).toBe('alice_corrente');
  });

  it('persiste l’intera identità quando auth.ready valorizza identityNickname mancante', async () => {
    // Given
    const store = makeStore('alice');
    memorizzaIdentitaLocale(makeIdentity({ identityNickname: undefined }));

    // When
    await applyLocalNicknameUpdate({
      dispatch: store.dispatch,
      getState: store.getState,
      nickname: 'alice_display',
      identityNickname: 'alice_orig',
    });

    // Then
    expect(leggiIdentitaLocale().identityNickname).toBe('alice_orig');
    expect(leggiIdentitaLocale().nickname).toBe('alice_display');
    expect(saveIdentityMock).toHaveBeenCalledWith(
      expect.objectContaining({
        nickname: 'alice_display',
        identityNickname: 'alice_orig',
      }),
    );
    expect(updateStoredIdentityNicknameMock).not.toHaveBeenCalled();
  });
});
