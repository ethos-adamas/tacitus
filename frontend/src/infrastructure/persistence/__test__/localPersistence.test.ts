import { describe, expect, it, vi } from 'vitest';
import {
  clearLocalData,
  decryptSnapshot,
  encryptSnapshot,
  parsePersistedState,
} from '../localPersistence';

const ALICE_ID = '2G2DX-6P175-0PJ6E-Q37T0-Q94YJC';

describe('snapshot locale cifrato', () => {
  it('rifiuta uno snapshot manomesso', async () => {
    // Given
    const key = await crypto.subtle.generateKey(
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt'],
    );
    const encrypted = await encryptSnapshot(key, { value: 'segreto' });

    // When
    const decrypted = await decryptSnapshot(key, encrypted);
    encrypted.ciphertext[0] ^= 1;

    // Then
    expect(decrypted).toEqual({ value: 'segreto' });
    await expect(decryptSnapshot(key, encrypted)).rejects.toThrow();
  });

  it('accetta soltanto uno snapshot conforme al modello persistito', () => {
    // Given
    const snapshot = {
      conversazioni: {
        idConversazioneAttiva: ALICE_ID,
        perContatto: {
          [ALICE_ID]: {
            tacitusId: ALICE_ID,
            bozza: '',
            messaggi: [],
            nonLetti: 0,
          },
        },
      },
      relazioni: {
        intenti: {},
        contatti: {
          [ALICE_ID]: { tacitusId: ALICE_ID, nickname: 'alice' },
        },
        relazioni: {
          [ALICE_ID]: { tacitusId: ALICE_ID, stato: 'attiva' },
        },
      },
    };

    // When
    const parsed = parsePersistedState(snapshot);
    const parseInvalid = () =>
      parsePersistedState({
        ...snapshot,
        conversazioni: {
          perContatto: {
            [ALICE_ID]: {
              ...snapshot.conversazioni.perContatto[ALICE_ID],
              nonLetti: -1,
            },
          },
        },
      });

    // Then
    expect(parsed.conversazioni).toEqual({
      perContatto: snapshot.conversazioni.perContatto,
    });
    expect(parseInvalid).toThrow('Dati locali non validi.');
  });

  it('rimuove le chiavi di preferenza suono e larghezza sidebar durante clearLocalData', async () => {
    // Given
    const storage = new Map<string, string>([
      ['tacitus.v3.notifications.sound', 'true'],
      ['tacitus.v3.sidebar.width', '420'],
    ]);
    const removeItem = vi.fn((key: string) => storage.delete(key));
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem,
      clear: () => storage.clear(),
    });
    vi.stubGlobal('indexedDB', {
      deleteDatabase: () => {
        const request: { onsuccess?: () => void; onerror?: () => void } = {};
        queueMicrotask(() => request.onsuccess?.());
        return request;
      },
    });

    // When
    await clearLocalData();

    // Then
    expect(removeItem).toHaveBeenCalledWith('tacitus.v3.notifications.sound');
    expect(removeItem).toHaveBeenCalledWith('tacitus.v3.sidebar.width');
    expect(storage.get('tacitus.v3.notifications.sound')).toBeUndefined();
    expect(storage.get('tacitus.v3.sidebar.width')).toBeUndefined();
    vi.unstubAllGlobals();
  });
});
