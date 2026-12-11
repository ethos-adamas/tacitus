import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseGroupId } from '../../../domain/gruppi';
import { parseTacitusId } from '../../../domain/tacitusId';
import { toBase64Url } from '../../encoding/base64Url';
import { REACTION_FREQUENCY_KEY } from '../../emoji/reactionFrequency';
import {
  clearLocalData,
  decryptSnapshot,
  deleteContactAlbums,
  encryptSnapshot,
  enqueueStateSave,
  loadAlbum,
  loadIdentity,
  loadState,
  parsePersistedState,
  saveAlbum,
  saveFile,
  saveIdentity,
  updateStoredIdentityNickname,
  type PersistedState,
} from '../localPersistence';

const ALICE_ID = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');
const GROUP_ID = parseGroupId('5G5DX-6P175-0PJ6E-Q37T0-Q94YJC');
const VALID_PUBLIC_KEY = toBase64Url(
  new Uint8Array([4, ...new Array(64).fill(1)]),
);
const VALID_SIGNATURE = toBase64Url(new Uint8Array(64).fill(2));

const createMemoryIndexedDb = () => {
  const stores = new Map<string, Map<IDBValidKey, unknown>>();
  const ensureStore = (name: string) => {
    let map = stores.get(name);
    if (!map) {
      map = new Map();
      stores.set(name, map);
    }
    return map;
  };
  const makeRequest = <T>(executor: () => T): IDBRequest<T> => {
    const req: {
      result?: T;
      error?: DOMException | null;
      onsuccess?: () => void;
      onerror?: () => void;
    } = {};
    queueMicrotask(() => {
      try {
        req.result = executor();
        req.onsuccess?.();
      } catch (err) {
        req.error = err as DOMException;
        req.onerror?.();
      }
    });
    return req as unknown as IDBRequest<T>;
  };

  return {
    stores,
    indexedDB: {
      open: () => {
        const openReq: {
          result?: unknown;
          error?: DOMException | null;
          onupgradeneeded?: () => void;
          onsuccess?: () => void;
          onerror?: () => void;
        } = {};
        const db = {
          objectStoreNames: {
            contains: (name: string) => stores.has(name),
          },
          createObjectStore: (name: string) => {
            ensureStore(name);
          },
          close: () => undefined,
          transaction: (storeName: string) => {
            const tx: {
              error?: DOMException | null;
              oncomplete?: () => void;
              onabort?: () => void;
              objectStore: (name: string) => unknown;
            } = {
              objectStore: (name: string) => {
                const map = ensureStore(name);
                return {
                  get: (key: IDBValidKey) => makeRequest(() => map.get(key)),
                  getAllKeys: () => makeRequest(() => [...map.keys()]),
                  put: (value: unknown, key: IDBValidKey) => {
                    map.set(key, value);
                    queueMicrotask(() => tx.oncomplete?.());
                  },
                  add: (value: unknown, key: IDBValidKey) => {
                    if (map.has(key)) {
                      tx.error = new DOMException(
                        'Duplicate',
                        'ConstraintError',
                      );
                      queueMicrotask(() => tx.onabort?.());
                      return;
                    }
                    map.set(key, value);
                    queueMicrotask(() => tx.oncomplete?.());
                  },
                  delete: (key: IDBValidKey) => {
                    map.delete(key);
                    queueMicrotask(() => tx.oncomplete?.());
                  },
                };
              },
            };
            void storeName;
            return tx;
          },
        };
        openReq.result = db;
        queueMicrotask(() => {
          openReq.onupgradeneeded?.();
          openReq.onsuccess?.();
        });
        return openReq;
      },
      deleteDatabase: () => {
        const request: { onsuccess?: () => void; onerror?: () => void } = {};
        queueMicrotask(() => request.onsuccess?.());
        return request;
      },
    },
  };
};

describe('snapshot locale cifrato', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });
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
    expect(
      parsed.relazioni.contatti[ALICE_ID].ricevutaRiconnessione,
    ).toBeUndefined();
    expect(parseInvalid).toThrow('Dati salvati non validi.');
  });

  it('conserva ricevutaRiconnessione nello snapshot cifrato e scarta ricevute malformate o peerFeatures', async () => {
    // Given
    const key = await crypto.subtle.generateKey(
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt'],
    );
    const ricevuta = {
      nickname: 'alice',
      publicKey: VALID_PUBLIC_KEY,
      signature: VALID_SIGNATURE,
    };
    const snapshot = {
      conversazioni: {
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
        blocchi: {},
        intenti: {},
        contatti: {
          [ALICE_ID]: {
            tacitusId: ALICE_ID,
            nickname: 'alice',
            ricevutaRiconnessione: ricevuta,
          },
        },
        relazioni: {
          [ALICE_ID]: { tacitusId: ALICE_ID, stato: 'attiva' },
        },
        peerFeatures: {
          [ALICE_ID]: ['reconnect_receipt'],
        },
      },
    };

    // When
    const encrypted = await encryptSnapshot(key, snapshot);
    const parsed = parsePersistedState(await decryptSnapshot(key, encrypted));
    const parseBadKey = () =>
      parsePersistedState({
        ...snapshot,
        relazioni: {
          ...snapshot.relazioni,
          contatti: {
            [ALICE_ID]: {
              tacitusId: ALICE_ID,
              nickname: 'alice',
              ricevutaRiconnessione: {
                ...ricevuta,
                publicKey: 'AAAA',
              },
            },
          },
        },
      });
    const parseBadSignature = () =>
      parsePersistedState({
        ...snapshot,
        relazioni: {
          ...snapshot.relazioni,
          contatti: {
            [ALICE_ID]: {
              tacitusId: ALICE_ID,
              nickname: 'alice',
              ricevutaRiconnessione: {
                ...ricevuta,
                signature: 'AAAA',
              },
            },
          },
        },
      });

    // Then
    expect(parsed.relazioni.contatti[ALICE_ID]).toEqual({
      tacitusId: ALICE_ID,
      nickname: 'alice',
      ricevutaRiconnessione: ricevuta,
    });
    expect('peerFeatures' in parsed.relazioni).toBe(false);
    expect(parseBadKey).toThrow('Dati salvati non validi.');
    expect(parseBadSignature).toThrow('Dati salvati non validi.');
  });

  it('persiste gruppi.perGruppo nello snapshot cifrato escludendo campi volatili e validando i dati', async () => {
    // Given
    const key = await crypto.subtle.generateKey(
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt'],
    );
    const groupId = '5G5DX-6P175-0PJ6E-Q37T0-Q94YJC';
    const snapshot = {
      conversazioni: { perContatto: {} },
      relazioni: { blocchi: {}, intenti: {}, contatti: {}, relazioni: {} },
      gruppi: {
        idGruppoAttivo: groupId,
        presenzePerGruppo: { [groupId]: { [ALICE_ID]: true } },
        prontiPerGruppo: { [groupId]: true },
        invitiRicevuti: {},
        perGruppo: {
          [groupId]: {
            groupId,
            nome: 'Squadra',
            creatoreId: ALICE_ID,
            stato: 'attivo',
            epocaCorrente: 2,
            certificatoMembro: {
              creatoreNickname: 'alice',
              creatorePublicKey: VALID_PUBLIC_KEY,
              epoca: 1,
              firma: VALID_SIGNATURE,
            },
            membri: {
              [ALICE_ID]: { tacitusId: ALICE_ID, nickname: 'alice', epoca: 1 },
            },
            invitatiInAttesa: {},
            revoche: {},
            messaggi: [
              {
                id: 'msg-1',
                mittenteId: ALICE_ID,
                mittenteNickname: 'alice',
                direzione: 'inviato',
                testo: 'salve',
                creatoIl: 42,
              },
            ],
            bozza: 'in corso',
            nonLetti: 1,
          },
        },
      },
    };

    // When
    const encrypted = await encryptSnapshot(key, snapshot);
    const parsed = parsePersistedState(await decryptSnapshot(key, encrypted));
    const parseBadEpoch = () =>
      parsePersistedState({
        ...snapshot,
        gruppi: {
          perGruppo: {
            [groupId]: {
              ...snapshot.gruppi.perGruppo[groupId],
              epocaCorrente: 0,
            },
          },
        },
      });

    // Then
    expect(parsed.gruppi).toEqual({
      perGruppo: snapshot.gruppi.perGruppo,
    });
    expect(parseBadEpoch).toThrow('Dati salvati non validi.');
  });

  it('persiste sessioniSicure, sessioniGruppo e offlineCapable nello snapshot cifrato e rifiuta dati malformati', async () => {
    // Given
    const key = await crypto.subtle.generateKey(
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt'],
    );
    const groupId = '5G5DX-6P175-0PJ6E-Q37T0-Q94YJC';
    const sessionJson = JSON.stringify({ version: 1, sample: 'peer-ratchet' });
    const senderJson = JSON.stringify({ version: 1, sample: 'sender-key' });
    const receiverJson = JSON.stringify({ version: 1, sample: 'receiver-key' });
    const snapshot = {
      conversazioni: { perContatto: {} },
      relazioni: {
        blocchi: {},
        intenti: {},
        contatti: {
          [ALICE_ID]: { tacitusId: ALICE_ID, nickname: 'alice' },
        },
        relazioni: {
          [ALICE_ID]: {
            tacitusId: ALICE_ID,
            stato: 'attiva',
            offlineCapable: true,
          },
        },
      },
      sessioniSicure: {
        [ALICE_ID]: sessionJson,
      },
      sessioniGruppo: {
        [groupId]: {
          pairwise: { [ALICE_ID]: sessionJson },
          senderKey: senderJson,
          distributedKeyIds: { [ALICE_ID]: 'key-1' },
          receiverKeys: { [ALICE_ID]: { 'key-1': receiverJson } },
          lastSyncedPeers: [ALICE_ID],
        },
      },
    };

    // When
    const encrypted = await encryptSnapshot(key, snapshot);
    const parsed = parsePersistedState(await decryptSnapshot(key, encrypted));
    const parseBadSession = () =>
      parsePersistedState({
        ...snapshot,
        sessioniSicure: { [ALICE_ID]: 'not-json' },
      });
    const parseBadOfflineCapable = () =>
      parsePersistedState({
        ...snapshot,
        relazioni: {
          ...snapshot.relazioni,
          relazioni: {
            [ALICE_ID]: {
              tacitusId: ALICE_ID,
              stato: 'attiva',
              offlineCapable: 'yes',
            },
          },
        },
      });

    // Then
    expect(parsed.relazioni.relazioni[ALICE_ID]).toEqual({
      tacitusId: ALICE_ID,
      stato: 'attiva',
      offlineCapable: true,
    });
    expect(parsed.sessioniSicure).toEqual({ [ALICE_ID]: sessionJson });
    expect(parsed.sessioniGruppo).toEqual(snapshot.sessioniGruppo);
    expect(parseBadSession).toThrow('Dati salvati non validi.');
    expect(parseBadOfflineCapable).toThrow('Dati salvati non validi.');
  });

  it('carica snapshot legacy 2.0.0 e fa round-trip 2.1.0 per risposte, reazioni, reazioniNonLette e album di gruppo scartando rispostaInCorso', async () => {
    // Given
    const key = await crypto.subtle.generateKey(
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt'],
    );
    const albumId = crypto.randomUUID();
    const snapshot200 = {
      conversazioni: {
        perContatto: {
          [ALICE_ID]: {
            tacitusId: ALICE_ID,
            bozza: '',
            messaggi: [
              {
                id: 'legacy-1',
                direzione: 'ricevuto',
                testo: 'messaggio 2.0.0',
                creatoIl: 1,
              },
            ],
            nonLetti: 0,
          },
        },
      },
      relazioni: { blocchi: {}, intenti: {}, contatti: {}, relazioni: {} },
      gruppi: {
        perGruppo: {
          [GROUP_ID]: {
            groupId: GROUP_ID,
            nome: 'Squadra',
            creatoreId: ALICE_ID,
            stato: 'attivo',
            epocaCorrente: 1,
            certificatoMembro: {
              creatoreNickname: 'alice',
              creatorePublicKey: VALID_PUBLIC_KEY,
              epoca: 1,
              firma: VALID_SIGNATURE,
            },
            membri: {
              [ALICE_ID]: { tacitusId: ALICE_ID, nickname: 'alice', epoca: 1 },
            },
            invitatiInAttesa: {},
            revoche: {},
            messaggi: [
              {
                id: 'legacy-g-1',
                mittenteId: ALICE_ID,
                mittenteNickname: 'alice',
                direzione: 'ricevuto',
                testo: 'gruppo 2.0.0',
                creatoIl: 2,
              },
            ],
            bozza: '',
            nonLetti: 0,
          },
        },
      },
    };
    const snapshot210 = {
      conversazioni: {
        perContatto: {
          [ALICE_ID]: {
            tacitusId: ALICE_ID,
            bozza: 'bozza',
            nonLetti: 1,
            rispostaInCorso: {
              messageId: 'm-1',
              senderId: ALICE_ID,
              excerpt: 'non persistere',
            },
            reazioniNonLette: ['m-1'],
            messaggi: [
              {
                id: 'm-1',
                direzione: 'inviato',
                testo: 'ciao',
                creatoIl: 10,
                rispostaA: {
                  messageId: 'm-0',
                  senderId: ALICE_ID,
                  excerpt: 'citazione',
                },
                reazioni: { [ALICE_ID]: '❤️' },
              },
              {
                id: 'm-2',
                direzione: 'ricevuto',
                testo: 'senza mittente',
                creatoIl: 20,
                rispostaA: { messageId: 'm-old', excerpt: 'estratto' },
              },
            ],
          },
        },
      },
      relazioni: { blocchi: {}, intenti: {}, contatti: {}, relazioni: {} },
      gruppi: {
        perGruppo: {
          [GROUP_ID]: {
            ...snapshot200.gruppi.perGruppo[GROUP_ID],
            rispostaInCorso: { messageId: 'gm-1', excerpt: 'volatile' },
            reazioniNonLette: [],
            messaggi: [
              {
                id: albumId,
                mittenteId: ALICE_ID,
                mittenteNickname: 'alice',
                direzione: 'ricevuto',
                testo: '',
                creatoIl: 30,
                album: { id: albumId, count: 2 },
                rispostaA: {
                  messageId: 'gm-0',
                  senderId: ALICE_ID,
                  excerpt: 'Foto',
                },
                reazioni: { [ALICE_ID]: '👍' },
              },
            ],
          },
        },
      },
    };

    // When
    const parsedLegacy = parsePersistedState(snapshot200);
    const encrypted210 = await encryptSnapshot(key, snapshot210);
    const parsed210 = parsePersistedState(
      await decryptSnapshot(key, encrypted210),
    );

    // Then
    expect(
      parsedLegacy.conversazioni.perContatto[ALICE_ID].messaggi[0],
    ).toEqual(snapshot200.conversazioni.perContatto[ALICE_ID].messaggi[0]);
    expect(
      parsed210.conversazioni.perContatto[ALICE_ID].rispostaInCorso,
    ).toBeUndefined();
    expect(
      parsed210.conversazioni.perContatto[ALICE_ID].reazioniNonLette,
    ).toEqual(['m-1']);
    expect(
      parsed210.conversazioni.perContatto[ALICE_ID].messaggi[0].rispostaA,
    ).toEqual({
      messageId: 'm-0',
      senderId: ALICE_ID,
      excerpt: 'citazione',
    });
    expect(
      parsed210.conversazioni.perContatto[ALICE_ID].messaggi[0].reazioni,
    ).toEqual({ [ALICE_ID]: '❤️' });
    expect(
      parsed210.gruppi?.perGruppo[GROUP_ID].rispostaInCorso,
    ).toBeUndefined();
    expect(
      parsed210.gruppi?.perGruppo[GROUP_ID].reazioniNonLette,
    ).toBeUndefined();
    expect(parsed210.gruppi?.perGruppo[GROUP_ID].messaggi[0].album).toEqual({
      id: albumId,
      count: 2,
    });
    expect(parsed210.gruppi?.perGruppo[GROUP_ID].messaggi[0].reazioni).toEqual({
      [ALICE_ID]: '👍',
    });

    // Malformed 2.1.0 fields rejected
    for (const badMsg of [
      { rispostaA: { messageId: '', excerpt: 'x' } },
      { rispostaA: { messageId: 'm-1', senderId: 'bad', excerpt: 'x' } },
      { rispostaA: { messageId: 'm-1', excerpt: 'x'.repeat(161) } },
      { reazioni: { 'bad-id': '👍' } },
      { reazioni: { [ALICE_ID]: '' } },
      { reazioni: { [ALICE_ID]: 'a'.repeat(33) } },
      { reazioni: ['👍'] },
    ]) {
      expect(() =>
        parsePersistedState({
          ...snapshot200,
          conversazioni: {
            perContatto: {
              [ALICE_ID]: {
                ...snapshot200.conversazioni.perContatto[ALICE_ID],
                messaggi: [
                  {
                    ...snapshot200.conversazioni.perContatto[ALICE_ID]
                      .messaggi[0],
                    ...badMsg,
                  },
                ],
              },
            },
          },
        }),
      ).toThrow('Dati salvati non validi.');
    }
    expect(() =>
      parsePersistedState({
        ...snapshot200,
        conversazioni: {
          perContatto: {
            [ALICE_ID]: {
              ...snapshot200.conversazioni.perContatto[ALICE_ID],
              reazioniNonLette: [''],
            },
          },
        },
      }),
    ).toThrow('Dati salvati non validi.');
    expect(() =>
      parsePersistedState({
        ...snapshot200,
        gruppi: {
          perGruppo: {
            [GROUP_ID]: {
              ...snapshot200.gruppi.perGruppo[GROUP_ID],
              messaggi: [
                {
                  ...snapshot200.gruppi.perGruppo[GROUP_ID].messaggi[0],
                  album: { id: 'not-uuid', count: 1 },
                },
              ],
            },
          },
        },
      }),
    ).toThrow('Dati salvati non validi.');
  });

  it('salva, carica ed elimina album associati sia a TacitusId che a GroupId', async () => {
    // Given
    const memDb = createMemoryIndexedDb();
    vi.stubGlobal('indexedDB', memDb.indexedDB);
    const keyPair = await crypto.subtle.generateKey(
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['sign', 'verify'],
    );
    const storageKey = await crypto.subtle.generateKey(
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt'],
    );
    const identity = {
      provider: 'browser' as const,
      nickname: 'alice',
      tacitusId: ALICE_ID,
      publicKey: new Uint8Array(65),
      privateKey: keyPair.privateKey,
      storageKey,
    };
    await saveIdentity(identity);
    // Minimal 1x1 VP8L WebP bitstream matching validateWebP.
    const webp = new Uint8Array([
      0x52, 0x49, 0x46, 0x46, 18, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50,
      0x38, 0x4c, 5, 0, 0, 0, 0x2f, 0, 0, 0, 0, 0,
    ]);
    const groupAlbumId = crypto.randomUUID();
    const contactAlbumId = crypto.randomUUID();

    // When
    await saveAlbum(identity, GROUP_ID, groupAlbumId, [webp]);
    await saveAlbum(identity, ALICE_ID, contactAlbumId, [webp]);
    const loadedGroupAlbum = await loadAlbum(identity, GROUP_ID, groupAlbumId);
    const loadedContactAlbum = await loadAlbum(
      identity,
      ALICE_ID,
      contactAlbumId,
    );

    // Then
    expect(loadedGroupAlbum).toHaveLength(1);
    expect(loadedGroupAlbum[0].startsWith('data:image/webp;base64,')).toBe(
      true,
    );
    expect(loadedContactAlbum).toHaveLength(1);
    await expect(loadAlbum(identity, ALICE_ID, groupAlbumId)).rejects.toThrow(
      'Dati salvati non validi.',
    );

    // When: elimina solo gli album del gruppo
    await deleteContactAlbums(GROUP_ID);

    // Then: album del gruppo rimosso, album contatto intatto
    await expect(loadAlbum(identity, GROUP_ID, groupAlbumId)).rejects.toThrow(
      'Foto non disponibili su questo dispositivo.',
    );
    await expect(
      loadAlbum(identity, ALICE_ID, contactAlbumId),
    ).resolves.toHaveLength(1);

    // When: elimina album contatto specifico e verifica retrocompatibilità record { tacitusId }
    const legacyId = crypto.randomUUID();
    const legacyEncrypted = await encryptSnapshot(storageKey, {
      tacitusId: ALICE_ID,
      id: legacyId,
      images: [toBase64Url(webp)],
    });
    memDb.stores.get('assets')?.set(legacyId, legacyEncrypted);
    await expect(loadAlbum(identity, ALICE_ID, legacyId)).resolves.toHaveLength(
      1,
    );
    await deleteContactAlbums(ALICE_ID, contactAlbumId);
    await expect(loadAlbum(identity, ALICE_ID, contactAlbumId)).rejects.toThrow(
      'Foto non disponibili su questo dispositivo.',
    );
    await deleteContactAlbums(ALICE_ID, legacyId);
    await expect(loadAlbum(identity, ALICE_ID, legacyId)).rejects.toThrow(
      'Foto non disponibili su questo dispositivo.',
    );
    await expect(
      saveAlbum(identity, 'bad-scope' as never, crypto.randomUUID(), [webp]),
    ).rejects.toThrow('Dati salvati non validi.');
  });

  it('rimuove le chiavi di preferenza suono, larghezza sidebar e frequenza emoji durante clearLocalData', async () => {
    // Given
    const storage = new Map<string, string>([
      ['tacitus.v3.notifications.sound', 'true'],
      ['tacitus.v3.sidebar.width', '420'],
      [REACTION_FREQUENCY_KEY, '{"🔥":3}'],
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
    expect(removeItem).toHaveBeenCalledWith(REACTION_FREQUENCY_KEY);
    expect(storage.get('tacitus.v3.notifications.sound')).toBeUndefined();
    expect(storage.get('tacitus.v3.sidebar.width')).toBeUndefined();
    expect(storage.get(REACTION_FREQUENCY_KEY)).toBeUndefined();
  });

  it('valida e preserva outbox, stato CRDT dispositivi e sessioni composite tacitusId::deviceId in parsePersistedState', () => {
    // Given
    const bobId = parseTacitusId('1A1CW-5N064-ZNH5D-P26S0-P83XHB');
    const rawSnapshot = {
      relazioni: {
        blocchi: {},
        contatti: {
          [bobId]: {
            tacitusId: bobId,
            nickname: 'bob',
            aggiuntoIl: 1000,
          },
        },
        intenti: {},
        relazioni: {
          [bobId]: {
            tacitusId: bobId,
            stato: 'attiva',
            offlineCapable: true,
          },
        },
      },
      conversazioni: {
        perContatto: {
          [bobId]: {
            tacitusId: bobId,
            messaggi: [],
            nonLetti: 0,
            bozza: '',
          },
        },
      },
      sessioniSicure: {
        [`${bobId}::dev_b1`]: '{"version":1,"dev":"b1"}',
        [`${bobId}::dev_b2`]: '{"version":1,"dev":"b2"}',
      },
      outbox: [
        {
          id: 'out-msg-1',
          kind: 'contatto.messaggio',
          contattoId: bobId,
          testo: 'accodato 1:1',
          creatoIl: 2000,
        },
        {
          id: 'out-grp-1',
          kind: 'gruppo.messaggio',
          groupId: GROUP_ID,
          testo: 'accodato gruppo',
          creatoIl: 2001,
        },
        {
          id: 'out-react-1',
          kind: 'contatto.reazione',
          contattoId: bobId,
          messageId: 'm-1',
          emoji: null,
          creatoIl: 2002,
        },
      ],
      syncDispositivi: {
        vettoreSync: { dev_a1: 7 },
        logSync: [
          {
            originDeviceId: 'dev_a1',
            seq: 7,
            hlc: { wallMs: 3000, counter: 2, deviceId: 'dev_a1' },
            op: {
              kind: 'lettura.avanza',
              scopeKind: 'contatto',
              scopeId: bobId,
              lettoFinoA: 2500,
            },
          },
        ],
        hlc: { wallMs: 3000, counter: 2, deviceId: 'dev_a1' },
        ultimoSyncIl: 3000,
      },
    };

    // When
    const parsed = parsePersistedState(rawSnapshot);

    // Then
    expect(parsed.sessioniSicure).toEqual({
      [`${bobId}::dev_b1`]: '{"version":1,"dev":"b1"}',
      [`${bobId}::dev_b2`]: '{"version":1,"dev":"b2"}',
    });
    expect(parsed.outbox).toHaveLength(3);
    expect(parsed.outbox?.[2]).toMatchObject({
      kind: 'contatto.reazione',
      emoji: null,
    });
    expect(parsed.syncDispositivi?.vettoreSync).toEqual({ dev_a1: 7 });
    expect(parsed.syncDispositivi?.ultimoSyncIl).toBe(3000);
    expect(parsed.syncDispositivi?.logSync).toHaveLength(1);
  });

  it('autoripara uno snapshot con contatti migrati privi di conversazione o relazione in perContatto', () => {
    // Given: snapshot salvato dopo sync.migration_contacts senza conversazione per un contatto a 0 messaggi
    const rawSnapshot = {
      conversazioni: { perContatto: {} },
      relazioni: {
        blocchi: {},
        intenti: {},
        contatti: {
          [ALICE_ID]: { tacitusId: ALICE_ID, nickname: 'erica' },
        },
        relazioni: {},
      },
    };

    // When
    const parsed = parsePersistedState(rawSnapshot);

    // Then: conversazione vuota e relazione da-riattivare vengono ripristinate senza errori
    expect(parsed.conversazioni.perContatto[ALICE_ID]).toEqual({
      tacitusId: ALICE_ID,
      messaggi: [],
      bozza: '',
      nonLetti: 0,
    });
    expect(parsed.relazioni.relazioni[ALICE_ID]).toEqual({
      tacitusId: ALICE_ID,
      stato: 'da-riattivare',
    });
  });

  it('persiste e valida nicknameLocale dei contatti garantendo retrocompatibilità e rifiutando valori malformati', async () => {
    // Given
    const key = await crypto.subtle.generateKey(
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt'],
    );
    const baseSnapshot = {
      conversazioni: {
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
        blocchi: {},
        intenti: {},
        contatti: {
          [ALICE_ID]: {
            tacitusId: ALICE_ID,
            nickname: 'alice',
          },
        },
        relazioni: {
          [ALICE_ID]: { tacitusId: ALICE_ID, stato: 'attiva' },
        },
      },
    };
    const renamedSnapshot = {
      ...baseSnapshot,
      relazioni: {
        ...baseSnapshot.relazioni,
        contatti: {
          [ALICE_ID]: {
            tacitusId: ALICE_ID,
            nickname: 'alice',
            nicknameLocale: '  Alice   Lavoro  ',
          },
        },
      },
    };
    const sameAsCanonicalSnapshot = {
      ...baseSnapshot,
      relazioni: {
        ...baseSnapshot.relazioni,
        contatti: {
          [ALICE_ID]: {
            tacitusId: ALICE_ID,
            nickname: 'alice',
            nicknameLocale: 'alice',
          },
        },
      },
    };

    // When
    const parsedLegacy = parsePersistedState(baseSnapshot);
    const encryptedRenamed = await encryptSnapshot(key, renamedSnapshot);
    const parsedRenamed = parsePersistedState(
      await decryptSnapshot(key, encryptedRenamed),
    );
    const parsedSameAsCanonical = parsePersistedState(sameAsCanonicalSnapshot);

    // Then: snapshot legacy privo di nicknameLocale e round-trip valido
    expect(parsedLegacy.relazioni.contatti[ALICE_ID]).toEqual({
      tacitusId: ALICE_ID,
      nickname: 'alice',
    });
    expect('nicknameLocale' in parsedLegacy.relazioni.contatti[ALICE_ID]).toBe(
      false,
    );
    expect(parsedRenamed.relazioni.contatti[ALICE_ID]).toEqual({
      tacitusId: ALICE_ID,
      nickname: 'alice',
      nicknameLocale: 'Alice Lavoro',
    });
    expect(parsedSameAsCanonical.relazioni.contatti[ALICE_ID]).toEqual({
      tacitusId: ALICE_ID,
      nickname: 'alice',
    });
    expect(
      'nicknameLocale' in parsedSameAsCanonical.relazioni.contatti[ALICE_ID],
    ).toBe(false);

    // Then: valori non stringa, con caratteri di controllo o troppo lunghi vengono rifiutati al confine
    for (const invalidLocale of [
      123,
      null,
      'alice\u0000bad',
      'alice\nbad',
      'alice\u007fbad',
      'a'.repeat(33),
    ]) {
      expect(() =>
        parsePersistedState({
          ...baseSnapshot,
          relazioni: {
            ...baseSnapshot.relazioni,
            contatti: {
              [ALICE_ID]: {
                tacitusId: ALICE_ID,
                nickname: 'alice',
                nicknameLocale: invalidLocale,
              },
            },
          },
        }),
      ).toThrow('Dati salvati non validi.');
    }
  });

  it('ripristina clearing = false al termine di clearLocalData consentendo nuovi salvataggi sullo stesso runtime', async () => {
    // Given
    const mem = createMemoryIndexedDb();
    vi.stubGlobal('indexedDB', mem.indexedDB);
    const storage = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
      clear: () => storage.clear(),
    });
    const pair = await crypto.subtle.generateKey(
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['sign', 'verify'],
    );
    const storageKey = await crypto.subtle.generateKey(
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt'],
    );
    const identity = {
      provider: 'browser' as const,
      nickname: 'alice',
      tacitusId: ALICE_ID,
      publicKey: new Uint8Array([4, ...new Array(64).fill(1)]),
      privateKey: pair.privateKey,
      storageKey,
    };

    // When: clearLocalData termina con successo e poi viene salvata una nuova identità
    await clearLocalData();
    await saveIdentity(identity);
    const reloaded = await loadIdentity();

    // Then: il flag clearing è stato resettato in finally e la persistenza funziona di nuovo
    expect(reloaded?.tacitusId).toBe(ALICE_ID);
    expect(reloaded?.nickname).toBe('alice');
  });

  it('riusa un singolo handle IDBDatabase in cache tra letture e scritture consecutive', async () => {
    // Given
    const mem = createMemoryIndexedDb();
    const openSpy = vi.spyOn(mem.indexedDB, 'open');
    vi.stubGlobal('indexedDB', mem.indexedDB);
    const pair = await crypto.subtle.generateKey(
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['sign', 'verify'],
    );
    const storageKey = await crypto.subtle.generateKey(
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt'],
    );
    const identity = {
      provider: 'browser' as const,
      nickname: 'alice',
      tacitusId: ALICE_ID,
      publicKey: new Uint8Array([4, ...new Array(64).fill(1)]),
      privateKey: pair.privateKey,
      storageKey,
    };
    const state: PersistedState = {
      conversazioni: { perContatto: {} },
      relazioni: { blocchi: {}, intenti: {}, contatti: {}, relazioni: {} },
    };

    // When
    await saveIdentity(identity);
    await loadIdentity();
    await enqueueStateSave(identity, state);
    await loadState(identity);

    // Then: un'unica chiamata a indexedDB.open
    expect(openSpy).toHaveBeenCalledTimes(1);
  });

  it('coalesce 10 enqueueStateSave ravvicinati in al massimo 2 scritture cifrate salvando l’ultimo stato', async () => {
    // Given
    const mem = createMemoryIndexedDb();
    let snapshotWrites = 0;
    const baseOpen = mem.indexedDB.open.bind(mem.indexedDB);
    mem.indexedDB.open = () => {
      const req = baseOpen();
      const db = req.result as {
        transaction: (name: string) => {
          objectStore: (storeName: string) => Record<string, unknown>;
        };
      };
      const origTx = db.transaction.bind(db);
      db.transaction = (name: string) => {
        const tx = origTx(name);
        const origStore = tx.objectStore.bind(tx);
        tx.objectStore = (storeName: string) => {
          const store = origStore(storeName);
          if (storeName === 'snapshot') {
            const origPut = store.put as (
              value: unknown,
              key: IDBValidKey,
            ) => void;
            store.put = (value: unknown, key: IDBValidKey) => {
              if (key === 'current') snapshotWrites += 1;
              origPut(value, key);
            };
          }
          return store;
        };
        return tx;
      };
      return req;
    };
    vi.stubGlobal('indexedDB', mem.indexedDB);
    const pair = await crypto.subtle.generateKey(
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['sign', 'verify'],
    );
    const storageKey = await crypto.subtle.generateKey(
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt'],
    );
    const identity = {
      provider: 'browser' as const,
      nickname: 'alice',
      tacitusId: ALICE_ID,
      publicKey: new Uint8Array([4, ...new Array(64).fill(1)]),
      privateKey: pair.privateKey,
      storageKey,
    };

    const makeState = (draft: string): PersistedState => ({
      conversazioni: {
        perContatto: {
          [ALICE_ID]: {
            tacitusId: ALICE_ID,
            bozza: draft,
            messaggi: [],
            nonLetti: 0,
          },
        },
      },
      relazioni: { blocchi: {}, intenti: {}, contatti: {}, relazioni: {} },
    });

    // When: 10 salvataggi ravvicinati senza await intermedi
    const promises: Promise<void>[] = [];
    for (let i = 1; i <= 10; i += 1) {
      promises.push(enqueueStateSave(identity, makeState(`draft-${i}`)));
    }
    await Promise.all(promises);
    const loaded = await loadState(identity);

    // Then: al massimo 2 scritture e ultimo snapshot persistito
    expect(snapshotWrites).toBeLessThanOrEqual(2);
    expect(loaded?.conversazioni.perContatto[ALICE_ID].bozza).toBe('draft-10');
  });

  it('usa l’indice cifrato degli scope in deleteContactAlbums senza decifrare gli asset di altri scope e mantiene fallback legacy', async () => {
    // Given
    const bobId = parseTacitusId('1A1CW-5N064-ZNH5D-P26S0-P83XHB');
    const mem = createMemoryIndexedDb();
    const assetReads: IDBValidKey[] = [];
    const baseOpen = mem.indexedDB.open.bind(mem.indexedDB);
    mem.indexedDB.open = () => {
      const req = baseOpen();
      const db = req.result as {
        transaction: (name: string) => {
          objectStore: (storeName: string) => Record<string, unknown>;
        };
      };
      const origTx = db.transaction.bind(db);
      db.transaction = (name: string) => {
        const tx = origTx(name);
        const origStore = tx.objectStore.bind(tx);
        tx.objectStore = (storeName: string) => {
          const store = origStore(storeName);
          if (storeName === 'assets') {
            const origGet = store.get as (key: IDBValidKey) => IDBRequest;
            store.get = (key: IDBValidKey) => {
              assetReads.push(key);
              return origGet(key);
            };
          }
          return store;
        };
        return tx;
      };
      return req;
    };
    vi.stubGlobal('indexedDB', mem.indexedDB);
    const pair = await crypto.subtle.generateKey(
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['sign', 'verify'],
    );
    const storageKey = await crypto.subtle.generateKey(
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt'],
    );
    const identity = {
      provider: 'browser' as const,
      nickname: 'alice',
      tacitusId: ALICE_ID,
      publicKey: new Uint8Array([4, ...new Array(64).fill(1)]),
      privateKey: pair.privateKey,
      storageKey,
    };
    await saveIdentity(identity);
    const webp = new Uint8Array([
      0x52, 0x49, 0x46, 0x46, 18, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50,
      0x38, 0x4c, 5, 0, 0, 0, 0x2f, 0, 0, 0, 0, 0,
    ]);
    const aliceAlbumId = crypto.randomUUID();
    const bobAlbumId = crypto.randomUUID();
    const bobFileId = crypto.randomUUID();
    await saveAlbum(identity, ALICE_ID, aliceAlbumId, [webp]);
    await saveAlbum(identity, bobId, bobAlbumId, [webp]);
    await saveFile(
      identity,
      bobId,
      {
        id: bobFileId,
        name: 'doc.txt',
        mimeType: 'text/plain',
        size: 4,
      },
      new Uint8Array([1, 2, 3, 4]),
    );

    // When: elimina tutti gli asset di ALICE_ID
    assetReads.length = 0;
    await deleteContactAlbums(ALICE_ID);

    // Then: gli asset di bobId NON vengono nemmeno letti/decifrati, ma aliceAlbumId è rimosso
    expect(assetReads).not.toContain(bobAlbumId);
    expect(assetReads).not.toContain(bobFileId);
    await expect(loadAlbum(identity, ALICE_ID, aliceAlbumId)).rejects.toThrow(
      'Foto non disponibili su questo dispositivo.',
    );
    await expect(loadAlbum(identity, bobId, bobAlbumId)).resolves.toHaveLength(
      1,
    );

    // When: database legacy senza indice -> fallback a scansione completa rimuove comunque gli asset di bobId
    mem.stores.get('snapshot')?.delete('asset-scope-index');
    await deleteContactAlbums(bobId);

    // Then
    await expect(loadAlbum(identity, bobId, bobAlbumId)).rejects.toThrow(
      'Foto non disponibili su questo dispositivo.',
    );
    expect(mem.stores.get('assets')?.has(bobFileId)).toBe(false);
  });

  it('esegue saveAlbum su coda dedicata senza bloccarsi dietro una scrittura snapshot lenta', async () => {
    // Given
    const mem = createMemoryIndexedDb();
    let releaseSnapshotWrite: (() => void) | undefined;
    const baseOpen = mem.indexedDB.open.bind(mem.indexedDB);
    mem.indexedDB.open = () => {
      const req = baseOpen();
      const db = req.result as {
        transaction: (name: string) => {
          objectStore: (storeName: string) => Record<string, unknown>;
        };
      };
      const origTx = db.transaction.bind(db);
      db.transaction = (name: string) => {
        const tx = origTx(name) as {
          oncomplete?: () => void;
          objectStore: (storeName: string) => Record<string, unknown>;
        };
        const origStore = tx.objectStore.bind(tx);
        tx.objectStore = (storeName: string) => {
          const store = origStore(storeName);
          if (storeName === 'snapshot') {
            const origPut = store.put as (
              value: unknown,
              key: IDBValidKey,
            ) => void;
            store.put = (value: unknown, key: IDBValidKey) => {
              if (key === 'current') {
                mem.stores.get('snapshot')?.set(key, value);
                releaseSnapshotWrite = () => tx.oncomplete?.();
                return;
              }
              origPut(value, key);
            };
          }
          return store;
        };
        return tx;
      };
      return req;
    };
    vi.stubGlobal('indexedDB', mem.indexedDB);
    const pair = await crypto.subtle.generateKey(
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['sign', 'verify'],
    );
    const storageKey = await crypto.subtle.generateKey(
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt'],
    );
    const identity = {
      provider: 'browser' as const,
      nickname: 'alice',
      tacitusId: ALICE_ID,
      publicKey: new Uint8Array([4, ...new Array(64).fill(1)]),
      privateKey: pair.privateKey,
      storageKey,
    };
    const webp = new Uint8Array([
      0x52, 0x49, 0x46, 0x46, 18, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50,
      0x38, 0x4c, 5, 0, 0, 0, 0x2f, 0, 0, 0, 0, 0,
    ]);
    const state: PersistedState = {
      conversazioni: { perContatto: {} },
      relazioni: { blocchi: {}, intenti: {}, contatti: {}, relazioni: {} },
    };

    // When: uno snapshot resta bloccato in scrittura e nel frattempo viene salvato un album
    const slowSnapshot = enqueueStateSave(identity, state);
    await vi.waitFor(() => expect(releaseSnapshotWrite).toBeDefined());
    const albumId = crypto.randomUUID();
    let albumFinishedWhileSnapshotPending = false;
    await saveAlbum(identity, ALICE_ID, albumId, [webp]);
    albumFinishedWhileSnapshotPending = true;

    // Then: saveAlbum si è completato prima che la scrittura snapshot terminasse
    expect(albumFinishedWhileSnapshotPending).toBe(true);
    releaseSnapshotWrite?.();
    await slowSnapshot;
  });

  it('serializza saveIdentity e updateStoredIdentityNickname nella stessa coda senza perdere aggiornamenti concorrenti', async () => {
    // Given
    const mem = createMemoryIndexedDb();
    vi.stubGlobal('indexedDB', mem.indexedDB);
    const pair = await crypto.subtle.generateKey(
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['sign', 'verify'],
    );
    const storageKey = await crypto.subtle.generateKey(
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt'],
    );
    const identity = {
      provider: 'browser' as const,
      nickname: 'alice_base',
      tacitusId: ALICE_ID,
      publicKey: new Uint8Array([4, ...new Array(64).fill(1)]),
      privateKey: pair.privateKey,
      storageKey,
    };

    // When: saveIdentity e due updateStoredIdentityNickname partono concorrentemente
    const savePromise = saveIdentity(identity);
    const nick1Promise = updateStoredIdentityNickname('alice_step1');
    const nick2Promise = updateStoredIdentityNickname('  Alice_Final ');
    const [, first, second] = await Promise.all([
      savePromise,
      nick1Promise,
      nick2Promise,
    ]);
    const loaded = await loadIdentity();

    // Then: ogni aggiornamento vede lo stato coerente precedente e vince l’ultimo in ordine FIFO
    expect(first?.nickname).toBe('alice_step1');
    expect(first?.identityNickname).toBe('alice_base');
    expect(second?.nickname).toBe('alice_final');
    expect(second?.identityNickname).toBe('alice_base');
    expect(loaded?.nickname).toBe('alice_final');
    expect(loaded?.identityNickname).toBe('alice_base');
  });
});
