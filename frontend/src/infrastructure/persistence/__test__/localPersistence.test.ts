import { fotoProfiloReducer } from '../../../application/store/fotoProfiloSlice';
import { createMemoryIndexedDb } from './memoryIndexedDb';
import { configureStore, createListenerMiddleware } from '@reduxjs/toolkit';
import {
  commitAttachment,
  deleteAttachment,
  loadAttachmentBlock,
  pendingAttachments,
  type AttachmentCheckpoint,
} from '../attachmentCheckpoints';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  flushPendingPersistence,
  registerPersistenzaListeners,
} from '../../../application/listeners/persistenzaListeners';
import { albumReducer } from '../../../application/store/albumSlice';
import {
  bozzaAggiornata,
  conversazioniReducer,
} from '../../../application/store/conversazioniSlice';
import {
  contattoAssociato,
  messaggioRicevuto,
} from '../../../application/store/eventi';
import { feedbackReducer } from '../../../application/store/feedbackSlice';
import {
  identitaLocaleDisponibile,
  identitaLocaleReducer,
} from '../../../application/store/identitaLocaleSlice';
import type { StartListening } from '../../../application/store/listenerMiddleware';
import { relazioniReducer } from '../../../application/store/relazioniSlice';
import {
  chiaveChatContatto,
  chiaveChatGruppo,
} from '../../../domain/elencoChat';
import { parseGroupId } from '../../../domain/gruppi';
import { parseTacitusId } from '../../../domain/tacitusId';
import { toBase64Url } from '../../encoding/base64Url';
import { REACTION_FREQUENCY_KEY } from '../../emoji/reactionFrequency';
import {
  CRYPTO_SUITE_V5,
  HYBRID_PUBLIC_KEY_BYTES,
  HYBRID_SIGNATURE_BYTES,
} from '../../protocol/protocolAdapter';
import {
  clearActiveLockKey,
  createAppLock,
  isLockWrappedSnapshot,
  setActiveLockKey,
  unlockAppLock,
} from '../../security/appLock';
import {
  clearLocalData,
  decryptSnapshot,
  deleteAppLockRecord,
  deleteContactAlbums,
  encryptSnapshot,
  enqueueStateSave,
  isStoredStateLocked,
  loadAlbum,
  loadFile,
  loadIdentity,
  loadState,
  parsePersistedState,
  resetDatabaseConnection,
  rewrapEncryptedState,
  saveAlbum,
  saveAppLockRecord,
  saveFile,
  saveIdentity,
  savePendingMigration,
  saveState,
  updateStoredIdentityNickname,
  type PersistedState,
} from '../localPersistence';
import {
  isLockWrappedVoiceRecord,
  loadCachedVoiceBlob,
  resetVoiceCacheConnection,
  saveCachedVoiceBlob,
  VOICE_CACHE_DB,
  VOICE_CACHE_STORE,
} from '../voiceCache';

const makeValidHybridPublicKey = (): Uint8Array => {
  const bytes = new Uint8Array(HYBRID_PUBLIC_KEY_BYTES);
  bytes[0] = CRYPTO_SUITE_V5;
  bytes.fill(1, 1);
  return bytes;
};
const makeValidHybridSignature = (): Uint8Array => {
  const bytes = new Uint8Array(HYBRID_SIGNATURE_BYTES);
  bytes[0] = CRYPTO_SUITE_V5;
  bytes.fill(2, 1);
  return bytes;
};

const ALICE_ID = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');
const GROUP_ID = parseGroupId('5G5DX-6P175-0PJ6E-Q37T0-Q94YJC');
const VALID_PUBLIC_KEY = toBase64Url(makeValidHybridPublicKey());
const VALID_SIGNATURE = toBase64Url(makeValidHybridSignature());

describe('snapshot locale cifrato', () => {
  afterEach(() => {
    clearActiveLockKey();
    resetDatabaseConnection();
    vi.restoreAllMocks();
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
      publicKey: makeValidHybridPublicKey(),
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
      publicKey: makeValidHybridPublicKey(),
      privateKey: pair.privateKey,
      storageKey,
    };

    // When: clearLocalData termina con successo; un salvataggio tardivo prima di una nuova identità viene respinto senza riaprire il DB
    const openSpy = vi.spyOn(mem.indexedDB, 'open');
    await clearLocalData();
    openSpy.mockClear();
    await expect(
      enqueueStateSave(identity, {
        conversazioni: { perContatto: {} },
        relazioni: { intenti: {}, blocchi: {}, contatti: {}, relazioni: {} },
      }),
    ).rejects.toThrow('Cancellazione dati in corso.');
    expect(openSpy).not.toHaveBeenCalled();

    // And: salvando una nuova identità la persistenza viene riabilitata sullo stesso runtime
    await saveIdentity(identity);
    const reloaded = await loadIdentity();

    // Then: la nuova identità è salvata e ricaricata correttamente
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
      publicKey: makeValidHybridPublicKey(),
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
          if (storeName === 'partitions') {
            const origPut = store.put as (
              value: unknown,
              key: IDBValidKey,
            ) => void;
            store.put = (value: unknown, key: IDBValidKey) => {
              if (key === 'meta') snapshotWrites += 1;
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
      publicKey: makeValidHybridPublicKey(),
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
      publicKey: makeValidHybridPublicKey(),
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
          if (storeName === 'partitions') {
            const origPut = store.put as (
              value: unknown,
              key: IDBValidKey,
            ) => void;
            store.put = (value: unknown, key: IDBValidKey) => {
              if (key === 'meta') {
                mem.stores.get('partitions')?.set(key, value);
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
      publicKey: makeValidHybridPublicKey(),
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
      publicKey: makeValidHybridPublicKey(),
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

  const createTestIdentity = async () => {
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
    return {
      provider: 'browser' as const,
      nickname: 'alice',
      tacitusId: ALICE_ID,
      publicKey: makeValidHybridPublicKey(),
      privateKey: pair.privateKey,
      storageKey,
    };
  };

  const CONTACT_A = parseTacitusId('1A1CW-5N064-ZNH5D-P26S0-P83XHB');
  it('riprende un allegato dopo il riavvio, rispettando il blocco e la cancellazione', async () => {
    // Given
    const { indexedDB, stores } = createMemoryIndexedDb();
    vi.stubGlobal('indexedDB', indexedDB);
    const identity = await createTestIdentity();
    await saveIdentity(identity);
    const id = crypto.randomUUID();
    const checkpoint: AttachmentCheckpoint = {
      scope: 'contatto',
      scopeId: CONTACT_A,
      fromId: CONTACT_A,
      nickname: 'bob',
      created: Date.now(),
      expires: Date.now() + 10000,
      upload: false,
      accepted: true,
      next: 1,
      manifest: {
        type: 'chat.attachment',
        id,
        caption: 'riservato',
        file: { id, name: 'referto.pdf', mimeType: 'application/pdf', size: 1 },
        blocks: [
          { sha256: 'g'.repeat(43), key: 'k'.repeat(43), iv: 'i'.repeat(16) },
        ],
      },
    };
    const block = new Uint8Array(17).fill(42);
    await commitAttachment(identity, checkpoint, [{ index: 0, bytes: block }]);
    // When
    resetDatabaseConnection();
    const { lockKey } = await createAppLock('4321', 5);
    await rewrapEncryptedState(identity, undefined, lockKey);
    // Then
    const raw = JSON.stringify([...(stores.get('snapshot')?.values() ?? [])]);
    expect(raw).not.toContain('referto.pdf');
    expect(raw).not.toContain('riservato');
    expect(raw).not.toContain('k'.repeat(43));
    await expect(pendingAttachments(identity)).rejects.toThrow();
    setActiveLockKey(lockKey);
    expect(await pendingAttachments(identity)).toEqual([checkpoint]);
    expect(await loadAttachmentBlock(identity, id, 0)).toEqual(block);
    await deleteAttachment(checkpoint);
    expect(await pendingAttachments(identity)).toEqual([]);
    await expect(loadAttachmentBlock(identity, id, 0)).rejects.toThrow();
    await rewrapEncryptedState(identity, lockKey, undefined);
  });
  const CONTACT_B = parseTacitusId('3H3EY-7Q286-1QK7F-R48V1-R05ZKD');
  const CONTACT_C = parseTacitusId('4J4FZ-8R397-2RM8G-S59W2-S160ME');
  const CONTACT_D = parseTacitusId('5K5G0-9S4A8-3SN9H-T6AX3-T271NF');
  const GROUP_1 = GROUP_ID;
  const GROUP_2 = parseGroupId('6M6H1-AT5B9-4TP0J-V7BY4-V382PG');

  const createMultiPartitionState = (): PersistedState => ({
    album: { abilitate: true, contatti: { [CONTACT_A]: 'allow' } },
    conversazioni: {
      perContatto: {
        [CONTACT_A]: {
          tacitusId: CONTACT_A,
          bozza: 'bozza-a',
          nonLetti: 0,
          messaggi: [
            {
              id: 'm-a-1',
              direzione: 'ricevuto',
              testo: 'ciao da A',
              creatoIl: 1001,
            },
          ],
        },
        [CONTACT_B]: {
          tacitusId: CONTACT_B,
          bozza: '',
          nonLetti: 2,
          messaggi: [
            {
              id: 'm-b-1',
              direzione: 'inviato',
              testo: 'ciao B',
              creatoIl: 1002,
            },
          ],
        },
        [CONTACT_C]: {
          tacitusId: CONTACT_C,
          bozza: '',
          nonLetti: 0,
          messaggi: [
            {
              id: 'm-c-1',
              direzione: 'ricevuto',
              testo: 'ciao da C',
              creatoIl: 1003,
            },
          ],
        },
        [CONTACT_D]: {
          tacitusId: CONTACT_D,
          bozza: '',
          nonLetti: 0,
          messaggi: [
            {
              id: 'm-d-1',
              direzione: 'inviato',
              testo: 'ciao D',
              creatoIl: 1004,
            },
          ],
        },
      },
    },
    gruppi: {
      perGruppo: {
        [GROUP_1]: {
          groupId: GROUP_1,
          nome: 'Gruppo Uno',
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
              id: 'g1-m1',
              mittenteId: ALICE_ID,
              mittenteNickname: 'alice',
              direzione: 'inviato',
              testo: 'messaggio gruppo 1',
              creatoIl: 2001,
            },
          ],
          bozza: '',
          nonLetti: 0,
        },
        [GROUP_2]: {
          groupId: GROUP_2,
          nome: 'Gruppo Due',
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
              id: 'g2-m1',
              mittenteId: ALICE_ID,
              mittenteNickname: 'alice',
              direzione: 'inviato',
              testo: 'messaggio gruppo 2',
              creatoIl: 2002,
            },
          ],
          bozza: 'bozza g2',
          nonLetti: 1,
        },
      },
    },
    messaggiSalvati: {
      bozza: 'nota',
      messaggi: [
        {
          id: 'saved-1',
          direzione: 'inviato',
          testo: 'appunto segreto',
          creatoIl: 3001,
        },
      ],
    },
    outbox: [
      {
        id: 'out-1',
        kind: 'contatto.messaggio',
        contattoId: CONTACT_A,
        testo: 'in coda',
        creatoIl: 4001,
      },
    ],
    relazioni: {
      blocchi: {},
      intenti: {},
      contatti: {
        [CONTACT_A]: { tacitusId: CONTACT_A, nickname: 'alfa' },
        [CONTACT_B]: { tacitusId: CONTACT_B, nickname: 'bravo' },
        [CONTACT_C]: { tacitusId: CONTACT_C, nickname: 'charlie' },
        [CONTACT_D]: { tacitusId: CONTACT_D, nickname: 'delta' },
      },
      relazioni: {
        [CONTACT_A]: {
          tacitusId: CONTACT_A,
          stato: 'attiva',
          offlineCapable: true,
        },
        [CONTACT_B]: { tacitusId: CONTACT_B, stato: 'attiva' },
        [CONTACT_C]: { tacitusId: CONTACT_C, stato: 'da-riattivare' },
        [CONTACT_D]: { tacitusId: CONTACT_D, stato: 'attiva' },
      },
    },
    sessioniSicure: {
      [CONTACT_A]: JSON.stringify({ version: 1, ratchet: 'a' }),
    },
    sessioniGruppo: {
      [GROUP_1]: {
        pairwise: { [CONTACT_A]: JSON.stringify({ version: 1, pw: '1' }) },
        senderKey: JSON.stringify({ version: 1, sk: '1' }),
        distributedKeyIds: { [CONTACT_A]: 'k1' },
        receiverKeys: {
          [CONTACT_A]: { k1: JSON.stringify({ version: 1, rk: '1' }) },
        },
        lastSyncedPeers: [CONTACT_A],
      },
    },
    syncDispositivi: {
      vettoreSync: { dev1: 3 },
      logSync: [],
      ultimoSyncIl: 5000,
    },
    nicknameUpdatedAt: 6000,
  });

  it('carica trasparentemente uno snapshot monolitico legacy v3 sotto DB v4 e lo migra a partizioni v4 al successivo saveState rimuovendo il blob legacy', async () => {
    // Given: un database con uno snapshot monolitico v3 in snapshot['current'] e nessuna partizione v4
    const mem = createMemoryIndexedDb();
    vi.stubGlobal('indexedDB', mem.indexedDB);
    const identity = await createTestIdentity();
    const legacyState = createMultiPartitionState();
    const encryptedLegacy = await encryptSnapshot(
      identity.storageKey,
      legacyState,
    );
    mem.stores.set('snapshot', new Map([['current', encryptedLegacy]]));

    // When: loadState legge lo snapshot legacy v3
    const loadedFromLegacy = await loadState(identity);

    // Then: tutti i dati legacy vengono caricati integralmente senza perdita
    expect(loadedFromLegacy).toEqual(legacyState);
    expect(mem.stores.get('snapshot')?.has('current')).toBe(true);
    expect(mem.stores.get('partitions')?.size ?? 0).toBe(0);

    // When: il successivo saveState salva lo stato
    await saveState(identity, loadedFromLegacy!);

    // Then: i dati sono ora partizionati in 'partitions', il blob monolitico legacy è rimosso e il reload restituisce dati identici
    expect(mem.stores.get('snapshot')?.has('current')).toBe(false);
    const partitionKeys = [...(mem.stores.get('partitions')?.keys() ?? [])];
    expect(partitionKeys).toEqual(
      expect.arrayContaining([
        'meta',
        `conv:${CONTACT_A}`,
        `conv:${CONTACT_B}`,
        `conv:${CONTACT_C}`,
        `conv:${CONTACT_D}`,
        `group:${GROUP_1}`,
        `group:${GROUP_2}`,
        'saved',
      ]),
    );
    resetDatabaseConnection();
    const reloadedV4 = await loadState(identity);
    expect(reloadedV4).toEqual(legacyState);
  });

  it('aggiorna i ruoli cifrati di un gruppo precedente conservando identità, contatti e cronologia', async () => {
    // Given
    const mem = createMemoryIndexedDb();
    vi.stubGlobal('indexedDB', mem.indexedDB);
    const identity = await createTestIdentity();
    const before = createMultiPartitionState();
    await saveState(identity, before);
    const groups = before.gruppi!.perGruppo;
    const first = groups[GROUP_1];
    // When
    const ruoli = {
      revisione: 1,
      proprietarioId: ALICE_ID,
      documenti: {
        [ALICE_ID]: {
          id: ALICE_ID,
          nickname: 'alice',
          publicKey: VALID_PUBLIC_KEY,
        },
        [CONTACT_B]: {
          id: CONTACT_B,
          nickname: 'bob',
          publicKey: VALID_PUBLIC_KEY,
        },
      },
      amministratori: { [CONTACT_B]: 1 },
      ultimeEpoche: { [CONTACT_B]: 1 },
    };
    const after = {
      ...before,
      gruppi: { perGruppo: { ...groups, [GROUP_1]: { ...first, ruoli } } },
    };
    await saveState(identity, after);
    resetDatabaseConnection();
    // Then
    const restored = await loadState(identity);
    expect(restored).toEqual(after);
    expect(restored?.gruppi?.perGruppo[GROUP_1].certificatoMembro).toEqual(
      first.certificatoMembro,
    );
    expect(restored?.conversazioni).toEqual(before.conversazioni);
  });

  it('elimina la write amplification cifrando e scrivendo soltanto le partizioni modificate', async () => {
    // Given: stato v4 salvato con 4 contatti, 2 gruppi e messaggi salvati
    const mem = createMemoryIndexedDb();
    const writtenPartitionKeys: IDBValidKey[] = [];
    const baseOpen = mem.indexedDB.open.bind(mem.indexedDB);
    mem.indexedDB.open = () => {
      const req = baseOpen();
      const db = req.result as {
        transaction: (names: string | string[]) => {
          objectStore: (storeName: string) => Record<string, unknown>;
        };
      };
      const origTx = db.transaction.bind(db);
      db.transaction = (names: string | string[]) => {
        const tx = origTx(names);
        const origStore = tx.objectStore.bind(tx);
        tx.objectStore = (storeName: string) => {
          const store = origStore(storeName);
          if (storeName === 'partitions') {
            const origPut = store.put as (
              value: unknown,
              key: IDBValidKey,
            ) => void;
            store.put = (value: unknown, key: IDBValidKey) => {
              writtenPartitionKeys.push(key);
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
    const identity = await createTestIdentity();
    const initialState = createMultiPartitionState();
    await saveState(identity, initialState);

    // When: si aggiunge 1 messaggio al solo Contatto A senza toccare metadati né altri contatti/gruppi/salvati
    writtenPartitionKeys.length = 0;
    const encryptSpy = vi.spyOn(crypto.subtle, 'encrypt');
    const stateAfterMessageToA: PersistedState = {
      ...initialState,
      conversazioni: {
        perContatto: {
          ...initialState.conversazioni.perContatto,
          [CONTACT_A]: {
            ...initialState.conversazioni.perContatto[CONTACT_A],
            messaggi: [
              ...initialState.conversazioni.perContatto[CONTACT_A].messaggi,
              {
                id: 'm-a-2',
                direzione: 'inviato',
                testo: 'nuovo messaggio per A',
                creatoIl: 1010,
              },
            ],
          },
        },
      },
    };
    await saveState(identity, stateAfterMessageToA);

    // Then: cifrata e scritta SOLO la partizione conv:<A> (0 scritture per meta, B-D, gruppi 1-2, saved)
    expect(encryptSpy).toHaveBeenCalledTimes(1);
    expect(writtenPartitionKeys).toEqual([`conv:${CONTACT_A}`]);

    // When: si aggiunge 1 messaggio al Contatto A aggiornando anche nonLetti (metadata modificato)
    writtenPartitionKeys.length = 0;
    encryptSpy.mockClear();
    const stateAfterUnreadUpdate: PersistedState = {
      ...stateAfterMessageToA,
      conversazioni: {
        perContatto: {
          ...stateAfterMessageToA.conversazioni.perContatto,
          [CONTACT_A]: {
            ...stateAfterMessageToA.conversazioni.perContatto[CONTACT_A],
            nonLetti: 1,
            messaggi: [
              ...stateAfterMessageToA.conversazioni.perContatto[CONTACT_A]
                .messaggi,
              {
                id: 'm-a-3',
                direzione: 'ricevuto',
                testo: 'risposta da A',
                creatoIl: 1011,
              },
            ],
          },
        },
      },
    };
    await saveState(identity, stateAfterUnreadUpdate);

    // Then: cifrate e scritte SOLO meta e conv:<A>, 0 scritture per contatti B-D, gruppi 1-2 o saved
    expect(encryptSpy).toHaveBeenCalledTimes(2);
    expect(writtenPartitionKeys.sort()).toEqual([`conv:${CONTACT_A}`, 'meta']);
    expect(writtenPartitionKeys).not.toContain(`conv:${CONTACT_B}`);
    expect(writtenPartitionKeys).not.toContain(`conv:${CONTACT_C}`);
    expect(writtenPartitionKeys).not.toContain(`conv:${CONTACT_D}`);
    expect(writtenPartitionKeys).not.toContain(`group:${GROUP_1}`);
    expect(writtenPartitionKeys).not.toContain(`group:${GROUP_2}`);
    expect(writtenPartitionKeys).not.toContain('saved');

    // Then: il ricaricamento completo restituisce tutti i dati aggiornati e invariati
    const reloaded = await loadState(identity);
    expect(reloaded).toEqual(stateAfterUnreadUpdate);
  });

  it('rimuove le partizioni conv:<id>, group:<id> e saved quando contatti, gruppi o salvati vengono eliminati', async () => {
    // Given
    const mem = createMemoryIndexedDb();
    vi.stubGlobal('indexedDB', mem.indexedDB);
    const identity = await createTestIdentity();
    const initialState = createMultiPartitionState();
    await saveState(identity, initialState);
    expect(mem.stores.get('partitions')?.has(`conv:${CONTACT_B}`)).toBe(true);
    expect(mem.stores.get('partitions')?.has(`group:${GROUP_2}`)).toBe(true);
    expect(mem.stores.get('partitions')?.has('saved')).toBe(true);

    // When: si rimuovono Contatto B, Gruppo 2 e i Messaggi salvati
    const remainingContacts = { ...initialState.conversazioni.perContatto };
    delete remainingContacts[CONTACT_B];
    const remainingContactRecords = { ...initialState.relazioni.contatti };
    delete remainingContactRecords[CONTACT_B];
    const remainingRelations = { ...initialState.relazioni.relazioni };
    delete remainingRelations[CONTACT_B];
    const remainingGroups = { ...initialState.gruppi!.perGruppo };
    delete remainingGroups[GROUP_2];
    const prunedState: PersistedState = {
      ...initialState,
      conversazioni: { perContatto: remainingContacts },
      gruppi: { perGruppo: remainingGroups },
      messaggiSalvati: undefined,
      relazioni: {
        ...initialState.relazioni,
        contatti: remainingContactRecords,
        relazioni: remainingRelations,
      },
    };
    await saveState(identity, prunedState);

    // Then: le partizioni eliminate sono state rimosse da IndexedDB e non ricompaiono al reload
    expect(mem.stores.get('partitions')?.has(`conv:${CONTACT_B}`)).toBe(false);
    expect(mem.stores.get('partitions')?.has(`group:${GROUP_2}`)).toBe(false);
    expect(mem.stores.get('partitions')?.has('saved')).toBe(false);
    expect(mem.stores.get('partitions')?.has(`conv:${CONTACT_A}`)).toBe(true);
    expect(mem.stores.get('partitions')?.has(`group:${GROUP_1}`)).toBe(true);

    resetDatabaseConnection();
    const reloaded = await loadState(identity);
    expect(reloaded?.conversazioni.perContatto[CONTACT_B]).toBeUndefined();
    expect(reloaded?.gruppi?.perGruppo[GROUP_2]).toBeUndefined();
    expect(reloaded?.messaggiSalvati).toBeUndefined();
    expect(reloaded?.conversazioni.perContatto[CONTACT_A].messaggi).toEqual(
      initialState.conversazioni.perContatto[CONTACT_A].messaggi,
    );
  });

  it('supporta il ciclo completo App Lock con isStoredStateLocked e rewrapEncryptedState su partizioni v4 e asset', async () => {
    // Given: stato v4 partizionato + un album cifrato salvati senza App Lock
    const mem = createMemoryIndexedDb();
    vi.stubGlobal('indexedDB', mem.indexedDB);
    const identity = await createTestIdentity();
    const initialState = createMultiPartitionState();
    const webp = new Uint8Array([
      0x52, 0x49, 0x46, 0x46, 18, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50,
      0x38, 0x4c, 5, 0, 0, 0, 0x2f, 0, 0, 0, 0, 0,
    ]);
    const albumId = crypto.randomUUID();
    await saveIdentity(identity);
    await saveState(identity, initialState);
    await saveAlbum(identity, CONTACT_A, albumId, [webp]);
    expect(await isStoredStateLocked()).toBe(false);

    // When: attiva App Lock e ricifra atomicamente tutte le partizioni e gli asset
    const { record, lockKey } = await createAppLock('passcode-v4', 5);
    await rewrapEncryptedState(identity, undefined, lockKey);
    setActiveLockKey(lockKey);
    await saveAppLockRecord(record);

    // Then: lo stato salvato risulta bloccato e senza chiave in memoria non può essere aperto
    expect(await isStoredStateLocked()).toBe(true);
    clearActiveLockKey();
    await expect(loadState(identity)).rejects.toThrow(
      'App bloccata: inserisci il codice di sblocco.',
    );
    await expect(loadAlbum(identity, CONTACT_A, albumId)).rejects.toThrow(
      'App bloccata: inserisci il codice di sblocco.',
    );

    // When: sblocca con passcode e ricarica da DB pulito
    resetDatabaseConnection();
    const unlockedKey = await unlockAppLock(record, 'passcode-v4');
    setActiveLockKey(unlockedKey);
    const reloadedLocked = await loadState(identity);
    const reloadedAlbum = await loadAlbum(identity, CONTACT_A, albumId);

    // Then: tutti i dati partizionati e l'album sono integri
    expect(reloadedLocked).toEqual(initialState);
    expect(reloadedAlbum).toHaveLength(1);

    // When: disattiva App Lock con rewrapEncryptedState e ricarica senza chiave attiva
    await rewrapEncryptedState(identity, unlockedKey, undefined);
    clearActiveLockKey();
    await deleteAppLockRecord();
    resetDatabaseConnection();

    // Then: stato non più bloccato e leggibile senza lockKey
    expect(await isStoredStateLocked()).toBe(false);
    const reloadedUnlocked = await loadState(identity);
    const reloadedAlbumUnlocked = await loadAlbum(identity, CONTACT_A, albumId);
    expect(reloadedUnlocked).toEqual(initialState);
    expect(reloadedAlbumUnlocked).toHaveLength(1);
  });

  it('cifra solo la partizione di gruppo o salvati modificata, salta scritture no-op e rifiuta partizioni scambiate o mancanti', async () => {
    // Given
    const mem = createMemoryIndexedDb();
    const writtenPartitionKeys: IDBValidKey[] = [];
    const baseOpen = mem.indexedDB.open.bind(mem.indexedDB);
    mem.indexedDB.open = () => {
      const req = baseOpen();
      const db = req.result as {
        transaction: (names: string | string[]) => {
          objectStore: (storeName: string) => Record<string, unknown>;
        };
      };
      const origTx = db.transaction.bind(db);
      db.transaction = (names: string | string[]) => {
        const tx = origTx(names);
        const origStore = tx.objectStore.bind(tx);
        tx.objectStore = (storeName: string) => {
          const store = origStore(storeName);
          if (storeName === 'partitions') {
            const origPut = store.put as (
              value: unknown,
              key: IDBValidKey,
            ) => void;
            store.put = (value: unknown, key: IDBValidKey) => {
              writtenPartitionKeys.push(key);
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
    const identity = await createTestIdentity();
    const state1 = createMultiPartitionState();
    await saveState(identity, state1);

    // When: ri-salva stato identico senza modifiche
    writtenPartitionKeys.length = 0;
    const encryptSpy = vi.spyOn(crypto.subtle, 'encrypt');
    await saveState(identity, state1);

    // Then: 0 cifrature e 0 scritture
    expect(encryptSpy).not.toHaveBeenCalled();
    expect(writtenPartitionKeys).toEqual([]);

    // When: aggiunge 1 messaggio al solo Gruppo 1
    const state2: PersistedState = {
      ...state1,
      gruppi: {
        perGruppo: {
          ...state1.gruppi!.perGruppo,
          [GROUP_1]: {
            ...state1.gruppi!.perGruppo[GROUP_1],
            messaggi: [
              ...state1.gruppi!.perGruppo[GROUP_1].messaggi,
              {
                id: 'g1-m2',
                mittenteId: ALICE_ID,
                mittenteNickname: 'alice',
                direzione: 'inviato',
                testo: 'nuovo messaggio gruppo 1',
                creatoIl: 2010,
              },
            ],
          },
        },
      },
    };
    await saveState(identity, state2);

    // Then: scritta solo group:<GROUP_1>
    expect(encryptSpy).toHaveBeenCalledTimes(1);
    expect(writtenPartitionKeys).toEqual([`group:${GROUP_1}`]);

    // When: aggiunge 1 messaggio ai Messaggi salvati
    writtenPartitionKeys.length = 0;
    encryptSpy.mockClear();
    const state3: PersistedState = {
      ...state2,
      messaggiSalvati: {
        ...state2.messaggiSalvati!,
        messaggi: [
          ...state2.messaggiSalvati!.messaggi,
          {
            id: 'saved-2',
            direzione: 'inviato',
            testo: 'secondo appunto',
            creatoIl: 3002,
          },
        ],
      },
    };
    await saveState(identity, state3);

    // Then: scritta solo 'saved'
    expect(encryptSpy).toHaveBeenCalledTimes(1);
    expect(writtenPartitionKeys).toEqual(['saved']);

    // When / Then: scambio illecito di ciphertext tra due partizioni contatto viene rifiutato
    const partitionsStore = mem.stores.get('partitions')!;
    const savedA = partitionsStore.get(`conv:${CONTACT_A}`);
    const savedB = partitionsStore.get(`conv:${CONTACT_B}`);
    partitionsStore.set(`conv:${CONTACT_B}`, savedA);
    await expect(loadState(identity)).rejects.toThrow(
      'Dati salvati non validi.',
    );

    // When / Then: rimozione illecita di una partizione elencata nel manifest viene rifiutata
    partitionsStore.set(`conv:${CONTACT_B}`, savedB);
    partitionsStore.delete(`conv:${CONTACT_C}`);
    await expect(loadState(identity)).rejects.toThrow(
      'Dati salvati non validi.',
    );
  });

  it('supporta rewrapEncryptedState e isStoredStateLocked anche su snapshot legacy v3 non ancora migrato', async () => {
    // Given: snapshot legacy v3 in snapshot['current'] senza partizioni v4
    const mem = createMemoryIndexedDb();
    vi.stubGlobal('indexedDB', mem.indexedDB);
    const identity = await createTestIdentity();
    const legacyState = createMultiPartitionState();
    const encryptedLegacy = await encryptSnapshot(
      identity.storageKey,
      legacyState,
    );
    mem.stores.set('snapshot', new Map([['current', encryptedLegacy]]));
    expect(await isStoredStateLocked()).toBe(false);

    // When: attiva App Lock prima ancora che avvenga un saveState v4
    const { lockKey } = await createAppLock('legacy-pin', 5);
    await rewrapEncryptedState(identity, undefined, lockKey);

    // Then: isStoredStateLocked rileva il blocco sul record legacy e il load sbloccato funziona
    expect(await isStoredStateLocked()).toBe(true);
    await expect(loadState(identity)).rejects.toThrow(
      'App bloccata: inserisci il codice di sblocco.',
    );
    setActiveLockKey(lockKey);
    expect(await loadState(identity)).toEqual(legacyState);
  });

  it('persiste chatFissate nella sola partizione meta v4 con retrocompatibilità 3.5.0 e validazione rigorosa', async () => {
    // Given: stato v4 senza chatFissate (snapshot 3.5.0)
    const mem = createMemoryIndexedDb();
    const writtenPartitionKeys: IDBValidKey[] = [];
    const baseOpen = mem.indexedDB.open.bind(mem.indexedDB);
    mem.indexedDB.open = () => {
      const req = baseOpen();
      const db = req.result as {
        transaction: (names: string | string[]) => {
          objectStore: (storeName: string) => Record<string, unknown>;
        };
      };
      const origTx = db.transaction.bind(db);
      db.transaction = (names: string | string[]) => {
        const tx = origTx(names);
        const origStore = tx.objectStore.bind(tx);
        tx.objectStore = (storeName: string) => {
          const store = origStore(storeName);
          if (storeName === 'partitions') {
            const origPut = store.put as (
              value: unknown,
              key: IDBValidKey,
            ) => void;
            store.put = (value: unknown, key: IDBValidKey) => {
              writtenPartitionKeys.push(key);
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
    const identity = await createTestIdentity();
    const baseState = createMultiPartitionState();
    await saveState(identity, baseState);

    // Then: snapshot 3.5.0 privo di chatFissate carica senza errori
    resetDatabaseConnection();
    const loadedV35 = await loadState(identity);
    expect(loadedV35?.chatFissate).toBeUndefined();

    // When: aggiorna solo chatFissate sullo stato caricato -> cifra e riscrive soltanto 'meta'
    writtenPartitionKeys.length = 0;
    const encryptSpy = vi.spyOn(crypto.subtle, 'encrypt');
    const pinnedState: PersistedState = {
      ...loadedV35!,
      chatFissate: {
        ordine: [chiaveChatGruppo(GROUP_1), chiaveChatContatto(CONTACT_A)],
        aggiornatoIl: 42_000,
      },
    };
    await saveState(identity, pinnedState);

    // Then: 1 sola cifratura e 1 sola scrittura su 'meta'
    expect(encryptSpy).toHaveBeenCalledTimes(1);
    expect(writtenPartitionKeys).toEqual(['meta']);

    // When: ri-salva stato identico -> no-op
    writtenPartitionKeys.length = 0;
    encryptSpy.mockClear();
    await saveState(identity, pinnedState);
    expect(encryptSpy).not.toHaveBeenCalled();
    expect(writtenPartitionKeys).toEqual([]);

    // When: ricarica da DB pulito
    resetDatabaseConnection();
    const reloaded = await loadState(identity);

    // Then: chatFissate integro
    expect(reloaded?.chatFissate).toEqual({
      ordine: [chiaveChatGruppo(GROUP_1), chiaveChatContatto(CONTACT_A)],
      aggiornatoIl: 42_000,
    });

    // When / Then: logSync con operazione chat.fissate fa round-trip valido
    const parsedWithPinOp = parsePersistedState({
      ...baseState,
      syncDispositivi: {
        vettoreSync: { dev_a: 1 },
        logSync: [
          {
            originDeviceId: 'dev_a',
            seq: 1,
            hlc: { wallMs: 42_000, counter: 0, deviceId: 'dev_a' },
            op: {
              kind: 'chat.fissate',
              ordine: [chiaveChatContatto(CONTACT_A)],
              aggiornatoIl: 42_000,
            },
          },
        ],
      },
    });
    expect(parsedWithPinOp.syncDispositivi?.logSync[0].op).toEqual({
      kind: 'chat.fissate',
      ordine: [chiaveChatContatto(CONTACT_A)],
      aggiornatoIl: 42_000,
    });

    // When / Then: rifiuta chatFissate malformati in parsePersistedState
    expect(() =>
      parsePersistedState({
        ...baseState,
        chatFissate: { ordine: ['chiave:invalida'], aggiornatoIl: 10 },
      }),
    ).toThrow('Dati salvati non validi.');
    expect(() =>
      parsePersistedState({
        ...baseState,
        chatFissate: {
          ordine: [chiaveChatContatto(CONTACT_A)],
          aggiornatoIl: 0,
        },
      }),
    ).toThrow('Dati salvati non validi.');
    expect(() =>
      parsePersistedState({
        ...baseState,
        chatFissate: 'invalid',
      }),
    ).toThrow('Dati salvati non validi.');
  });

  it('persiste e ripristina nicknameContestoGruppo su IntentoDiContatto con retrocompatibilità e validazione rigorosa', async () => {
    // Given: uno stato con un intento originato da gruppo (con nicknameContestoGruppo) e uno manuale (senza)
    const mem = createMemoryIndexedDb();
    vi.stubGlobal('indexedDB', mem.indexedDB);
    const identity = await createTestIdentity();
    const baseState = createMultiPartitionState();
    const stateWithIntents: PersistedState = {
      ...baseState,
      relazioni: {
        ...baseState.relazioni,
        intenti: {
          [CONTACT_A]: {
            tacitusId: CONTACT_A,
            nicknameContestoGruppo: 'Carol Studio',
          },
          [CONTACT_B]: {
            tacitusId: CONTACT_B,
          },
        },
      },
    };

    // When: salva e ricarica da IndexedDB
    await saveState(identity, stateWithIntents);
    resetDatabaseConnection();
    const reloaded = await loadState(identity);

    // Then: entrambi gli intenti vengono ripristinati fedelmente senza aggiungere proprietà assenti
    expect(reloaded?.relazioni.intenti[CONTACT_A]).toEqual({
      tacitusId: CONTACT_A,
      nicknameContestoGruppo: 'Carol Studio',
    });
    expect(reloaded?.relazioni.intenti[CONTACT_B]).toEqual({
      tacitusId: CONTACT_B,
    });
    expect(
      'nicknameContestoGruppo' in reloaded!.relazioni.intenti[CONTACT_B],
    ).toBe(false);

    // When / Then: rifiuta nicknameContestoGruppo malformati (vuoto, spazi, >64 char, caratteri di controllo, tipo errato)
    for (const invalidValue of [
      '',
      '   ',
      'a'.repeat(65),
      'Carol\nX',
      'Carol\u007fX',
      123,
    ]) {
      expect(() =>
        parsePersistedState({
          ...baseState,
          relazioni: {
            ...baseState.relazioni,
            intenti: {
              [CONTACT_A]: {
                tacitusId: CONTACT_A,
                nicknameContestoGruppo: invalidValue,
              },
            },
          },
        }),
      ).toThrow('Dati salvati non validi.');
    }
  });

  it('persiste e valida messaggiFissati (1:1, gruppo, salvati), vocale nei messaggi, outbox pin e operazione sync messaggio.fissa', async () => {
    // Given: uno stato con messaggi fissati su 1:1, gruppo e salvati, più un messaggio vocale valido
    const mem = createMemoryIndexedDb();
    vi.stubGlobal('indexedDB', mem.indexedDB);
    const identity = await createTestIdentity();
    const baseState = createMultiPartitionState();
    const validVoice = {
      blobId: 'voiceBlobId12345678',
      key: 'A'.repeat(43),
      iv: 'B'.repeat(16),
      sha256: 'C'.repeat(43),
      mimeType: 'audio/webm;codecs=opus',
      durationMs: 3_500,
      sizeBytes: 9_800,
      waveform: [15, 60, 90, 25],
    };
    const stateWithPinsAndVoice: PersistedState = {
      ...baseState,
      conversazioni: {
        perContatto: {
          ...baseState.conversazioni.perContatto,
          [CONTACT_A]: {
            ...baseState.conversazioni.perContatto[CONTACT_A],
            messaggi: [
              ...baseState.conversazioni.perContatto[CONTACT_A].messaggi,
              {
                id: 'm-a-voice',
                direzione: 'inviato',
                testo: '',
                creatoIl: 1_500,
                vocale: validVoice,
              },
            ],
            messaggiFissati: [
              { messageId: 'm-a-1', fissatoIl: 1_100, fissatoDa: CONTACT_A },
              {
                messageId: 'm-a-voice',
                fissatoIl: 1_600,
                fissatoDa: CONTACT_A,
              },
            ],
          },
        },
      },
      gruppi: {
        perGruppo: {
          ...baseState.gruppi!.perGruppo,
          [GROUP_1]: {
            ...baseState.gruppi!.perGruppo[GROUP_1],
            messaggi: [
              ...baseState.gruppi!.perGruppo[GROUP_1].messaggi,
              {
                id: 'g1-voice',
                mittenteId: CONTACT_A,
                mittenteNickname: 'alice',
                direzione: 'ricevuto',
                testo: '',
                creatoIl: 2_500,
                vocale: validVoice,
              },
            ],
            messaggiFissati: [
              { messageId: 'g1-1', fissatoIl: 2_200, fissatoDa: CONTACT_A },
            ],
          },
        },
      },
      messaggiSalvati: {
        ...baseState.messaggiSalvati!,
        messaggiFissati: [
          { messageId: 'sv-1', fissatoIl: 3_300, fissatoDa: CONTACT_A },
        ],
      },
      outbox: [
        {
          id: 'pin-out-1',
          kind: 'contatto.pin',
          contattoId: CONTACT_A,
          messageId: 'm-a-1',
          pinned: true,
          pinnedAt: 1_100,
          creatoIl: 1_100,
        },
        {
          id: 'pin-out-2',
          kind: 'gruppo.pin',
          groupId: GROUP_1,
          messageId: 'g1-1',
          pinned: false,
          pinnedAt: 2_300,
          creatoIl: 2_300,
        },
        {
          id: 'voice-out-1',
          kind: 'contatto.vocale',
          contattoId: CONTACT_A,
          vocale: validVoice,
          creatoIl: 2_400,
        },
        {
          id: 'voice-out-2',
          kind: 'gruppo.vocale',
          groupId: GROUP_1,
          vocale: validVoice,
          creatoIl: 2_500,
        },
      ],
      syncDispositivi: {
        vettoreSync: { dev_a: 1 },
        logSync: [
          {
            originDeviceId: 'dev_a',
            seq: 1,
            hlc: { wallMs: 3_300, counter: 0, deviceId: 'dev_a' },
            op: {
              kind: 'messaggio.fissa',
              scopeKind: 'salvati',
              scopeId: 'salvati',
              targetMessageId: 'sv-1',
              fissato: true,
              fissatoIl: 3_300,
              fissatoDa: CONTACT_A,
            },
          },
        ],
      },
    };

    // When: salva su IndexedDB e ricarica da zero
    await saveState(identity, stateWithPinsAndVoice);
    resetDatabaseConnection();
    const reloaded = await loadState(identity);

    // Then: tutti i messaggi fissati, i vocali, outbox pin e logSync messaggio.fissa fanno round-trip identico
    expect(reloaded).toEqual(stateWithPinsAndVoice);

    // When: aggiorna solo messaggiFissati in memoria e risalva -> la partizione meta viene marcata dirty e persistita
    const stateAfterUnpin: PersistedState = {
      ...stateWithPinsAndVoice,
      messaggiSalvati: {
        bozza: stateWithPinsAndVoice.messaggiSalvati!.bozza,
        messaggi: stateWithPinsAndVoice.messaggiSalvati!.messaggi,
      },
    };
    await saveState(identity, stateAfterUnpin);
    resetDatabaseConnection();
    const reloadedAfterUnpin = await loadState(identity);
    expect(
      reloadedAfterUnpin?.messaggiSalvati?.messaggiFissati,
    ).toBeUndefined();

    // Then: rifiuta messaggiFissati malformati o superiori a 25 e vocale malformato
    expect(() =>
      parsePersistedState({
        ...baseState,
        messaggiSalvati: {
          ...baseState.messaggiSalvati!,
          messaggiFissati: [
            { messageId: '', fissatoIl: 1, fissatoDa: CONTACT_A },
          ],
        },
      }),
    ).toThrow('Dati salvati non validi.');
    expect(() =>
      parsePersistedState({
        ...baseState,
        conversazioni: {
          perContatto: {
            ...baseState.conversazioni.perContatto,
            [CONTACT_A]: {
              ...baseState.conversazioni.perContatto[CONTACT_A],
              messaggi: [
                {
                  id: 'bad-voice',
                  direzione: 'inviato',
                  testo: '',
                  creatoIl: 100,
                  vocale: { ...validVoice, mimeType: 'image/png' },
                },
              ],
            },
          },
        },
      }),
    ).toThrow('Dati salvati non validi.');
    expect(() =>
      parsePersistedState({
        ...baseState,
        outbox: [
          {
            id: 'bad-voice-outbox',
            kind: 'contatto.vocale',
            contattoId: CONTACT_A,
            vocale: { ...validVoice, blobId: 'short' },
            creatoIl: 100,
          },
        ],
      }),
    ).toThrow('Dati salvati non validi.');
  });

  it('cancella il database della cache vocale cifrata durante clearLocalData (H7)', async () => {
    // Given: un blob vocale cifrato salvato nella cache IndexedDB dedicata
    const mem = createMemoryIndexedDb();
    const deletedDatabases: string[] = [];
    const trackedIndexedDb = {
      ...mem.indexedDB,
      deleteDatabase: (name: string) => {
        deletedDatabases.push(name);
        if (name === VOICE_CACHE_DB) {
          mem.stores.get('blobs')?.clear();
        }
        return mem.indexedDB.deleteDatabase();
      },
    };
    vi.stubGlobal('indexedDB', trackedIndexedDb);
    const storage = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
      clear: () => storage.clear(),
    });
    resetVoiceCacheConnection();
    const identity = await createTestIdentity();
    const voicePayload = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 1, 2, 3, 4]);
    await saveCachedVoiceBlob(identity, 'voiceBlobIdLogout1234', voicePayload);
    expect(
      await loadCachedVoiceBlob(identity, 'voiceBlobIdLogout1234'),
    ).toEqual(voicePayload);

    // When: l'utente esegue logout / reset dati locali
    await clearLocalData();

    // Then: anche VOICE_CACHE_DB viene eliminato e il blob vocale non è più recuperabile
    expect(deletedDatabases).toContain(VOICE_CACHE_DB);
    expect(
      await loadCachedVoiceBlob(identity, 'voiceBlobIdLogout1234'),
    ).toBeUndefined();
    resetVoiceCacheConnection();
  });

  it('aggiorna solo i metadati cifrati con Ultra Privacy, anteprima e silenziamento locale', async () => {
    // Given
    const mem = createMemoryIndexedDb();
    vi.stubGlobal('indexedDB', mem.indexedDB);
    const identity = await createTestIdentity();
    const legacy = createMultiPartitionState();
    await saveState(identity, legacy);
    expect((await loadState(identity))?.preferenzeChat).toBeUndefined();
    const preferenzeChat = {
      ultraPrivacy: true,
      anteprimaUltimoMessaggio: false,
      silenziaContatti: { [CONTACT_A]: 3000000 },
    };
    const encrypt = vi.spyOn(crypto.subtle, 'encrypt');

    // When
    await saveState(identity, { ...legacy, preferenzeChat });
    const updated = await loadState(identity);

    // Then
    expect(encrypt).toHaveBeenCalledTimes(1);
    expect(updated?.preferenzeChat).toEqual(preferenzeChat);
    expect(updated?.conversazioni).toEqual(legacy.conversazioni);
    expect(() =>
      parsePersistedState({
        ...legacy,
        preferenzeChat: { ...preferenzeChat, ultraPrivacy: 'false' },
      }),
    ).toThrow();
    expect(() =>
      parsePersistedState({
        ...legacy,
        preferenzeChat: {
          ...preferenzeChat,
          silenziaContatti: { [CONTACT_A]: -2 },
        },
      }),
    ).toThrow();
  });

  it('persiste e valida chatArchiviate, Contatto.aggiuntoIl, Gruppo.creatoIl e le nuove OperazioneSync in partizioni', async () => {
    // Given
    const mem = createMemoryIndexedDb();
    vi.stubGlobal('indexedDB', mem.indexedDB);
    const identity = await createTestIdentity();
    const baseState = createMultiPartitionState();
    const stateWithArchiveAndTimestamps: PersistedState = {
      ...baseState,
      chatArchiviate: {
        chiavi: [chiaveChatGruppo(GROUP_1), chiaveChatContatto(CONTACT_A)],
        rimuoviAllArrivoMessaggio: false,
        aggiornatoIl: 55_000,
      },
      relazioni: {
        ...baseState.relazioni,
        contatti: {
          ...baseState.relazioni.contatti,
          [CONTACT_A]: {
            ...baseState.relazioni.contatti[CONTACT_A],
            aggiuntoIl: 12_345,
          },
        },
      },
      gruppi: baseState.gruppi
        ? {
            perGruppo: {
              ...baseState.gruppi.perGruppo,
              [GROUP_1]: {
                ...baseState.gruppi.perGruppo[GROUP_1],
                creatoIl: 23_456,
              },
            },
          }
        : undefined,
      syncDispositivi: {
        vettoreSync: { dev_a: 3 },
        logSync: [
          {
            originDeviceId: 'dev_a',
            seq: 1,
            hlc: { wallMs: 55_000, counter: 0, deviceId: 'dev_a' },
            op: {
              kind: 'chat.archiviate',
              chiavi: [chiaveChatContatto(CONTACT_A)],
              rimuoviAllArrivoMessaggio: false,
              aggiornatoIl: 55_000,
            },
          },
          {
            originDeviceId: 'dev_a',
            seq: 2,
            hlc: { wallMs: 55_100, counter: 0, deviceId: 'dev_a' },
            op: {
              kind: 'contatto.nickname_locale',
              contattoId: CONTACT_A,
              nicknameLocale: 'Alice Lavoro',
              aggiornatoIl: 55_100,
            },
          },
          {
            originDeviceId: 'dev_a',
            seq: 3,
            hlc: { wallMs: 55_200, counter: 0, deviceId: 'dev_a' },
            op: {
              kind: 'preferenze.aggiorna',
              tema: 'dark',
              albumAbilitate: true,
              consensoFotoContatti: { [CONTACT_A]: 'allow' },
              suonoNotifiche: false,
              rimuoviArchivioSuMessaggio: false,
              aggiornatoIl: 55_200,
            },
          },
        ],
      },
    };

    // When: salva e ricarica da DB pulito
    await saveState(identity, stateWithArchiveAndTimestamps);
    resetDatabaseConnection();
    const reloaded = await loadState(identity);

    // Then: tutti i campi nuovi fanno round-trip identico
    expect(reloaded?.chatArchiviate).toEqual({
      chiavi: [chiaveChatGruppo(GROUP_1), chiaveChatContatto(CONTACT_A)],
      rimuoviAllArrivoMessaggio: false,
      aggiornatoIl: 55_000,
    });
    expect(reloaded?.relazioni.contatti[CONTACT_A].aggiuntoIl).toBe(12_345);
    expect(reloaded?.gruppi?.perGruppo[GROUP_1].creatoIl).toBe(23_456);
    expect(reloaded?.syncDispositivi?.logSync.map(e => e.op)).toEqual(
      stateWithArchiveAndTimestamps.syncDispositivi?.logSync.map(e => e.op),
    );

    // When / Then: rifiuta payload malformati in parsePersistedState
    expect(() =>
      parsePersistedState({
        ...baseState,
        chatArchiviate: {
          chiavi: ['chiave:invalida'],
          rimuoviAllArrivoMessaggio: true,
        },
      }),
    ).toThrow('Dati salvati non validi.');
    expect(() =>
      parsePersistedState({
        ...baseState,
        chatArchiviate: {
          chiavi: [chiaveChatContatto(CONTACT_A)],
          rimuoviAllArrivoMessaggio: 'yes',
        },
      }),
    ).toThrow('Dati salvati non validi.');
    expect(() =>
      parsePersistedState({
        ...baseState,
        relazioni: {
          ...baseState.relazioni,
          contatti: {
            ...baseState.relazioni.contatti,
            [CONTACT_A]: {
              ...baseState.relazioni.contatti[CONTACT_A],
              aggiuntoIl: 0,
            },
          },
        },
      }),
    ).toThrow('Dati salvati non validi.');
    expect(() =>
      parsePersistedState({
        ...baseState,
        syncDispositivi: {
          vettoreSync: { dev_a: 1 },
          logSync: [
            {
              originDeviceId: 'dev_a',
              seq: 1,
              hlc: { wallMs: 55_200, counter: 0, deviceId: 'dev_a' },
              op: {
                kind: 'preferenze.aggiorna',
                tema: 'neon-invalid',
                aggiornatoIl: 55_200,
              },
            },
          ],
        },
      }),
    ).toThrow('Dati salvati non validi.');
  });

  it('salva i file grandi a blocchi cifrati e rimuove tutte le parti del solo file selezionato', async () => {
    // Given
    const mem = createMemoryIndexedDb();
    vi.stubGlobal('indexedDB', mem.indexedDB);
    const identity = await createTestIdentity();
    await saveIdentity(identity);
    const file = {
      id: crypto.randomUUID(),
      name: 'dati.bin',
      mimeType: 'application/octet-stream',
      size: 1024 * 1024 + 1,
    };
    const other = { ...file, id: crypto.randomUUID(), size: 3 };
    const bytes = new Uint8Array(file.size).fill(17);
    bytes[file.size - 1] = 94;
    await saveFile(identity, CONTACT_B, other, bytes.subarray(0, 3));
    // When
    await saveFile(identity, CONTACT_A, file, bytes);
    resetDatabaseConnection();
    // Then
    const assets = mem.stores.get('assets')!;
    expect(assets.size).toBeGreaterThan(2);
    expect((await loadFile(identity, CONTACT_A, file.id)).bytes).toEqual(bytes);
    await expect(loadFile(identity, CONTACT_B, file.id)).rejects.toThrow();
    await deleteContactAlbums(CONTACT_A, file.id);
    expect([...assets.keys()]).toEqual([other.id]);
    expect((await loadFile(identity, CONTACT_B, other.id)).bytes).toEqual(
      bytes.subarray(0, 3),
    );
  });

  it('preserva l immutabilità write-once su ASSET_STORE rifiutando sovrascritture con ConstraintError', async () => {
    // Given: un album e un file già salvati in IndexedDB
    const mem = createMemoryIndexedDb();
    vi.stubGlobal('indexedDB', mem.indexedDB);
    const identity = await createTestIdentity();
    const albumId = crypto.randomUUID();
    const fileId = crypto.randomUUID();
    const webp = new Uint8Array([
      0x52, 0x49, 0x46, 0x46, 18, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50,
      0x38, 0x4c, 5, 0, 0, 0, 0x2f, 0, 0, 0, 0, 0,
    ]);
    const fileBytes = new Uint8Array([1, 2, 3, 4, 5]);
    const fileMeta = {
      id: fileId,
      name: 'doc.bin',
      mimeType: 'application/octet-stream',
      size: fileBytes.length,
    };

    await saveAlbum(identity, CONTACT_A, albumId, [webp]);
    await saveFile(identity, CONTACT_A, fileMeta, fileBytes);

    // When / Then: una seconda scrittura con lo stesso id viene rifiutata con ConstraintError senza sovrascrivere
    await expect(
      saveAlbum(identity, CONTACT_A, albumId, [webp]),
    ).rejects.toThrow();
    await expect(
      saveFile(identity, CONTACT_A, fileMeta, new Uint8Array([9, 9, 9])),
    ).rejects.toThrow();

    const loadedAlbum = await loadAlbum(identity, CONTACT_A, albumId);
    expect(loadedAlbum).toHaveLength(1);
  });

  it('esegue il cutover pulito da identità legacy v4 (65 B) azzerando il DB e consentendo subito una nuova identità v5', async () => {
    // Given: un'identità legacy pre-v5 con chiave pubblica P-256 da 65 byte in IndexedDB
    const mem = createMemoryIndexedDb();
    const deleteDatabaseSpy = vi.fn(() => {
      mem.stores.clear();
      const request: { onsuccess?: () => void; onerror?: () => void } = {};
      queueMicrotask(() => request.onsuccess?.());
      return request;
    });
    vi.stubGlobal('indexedDB', {
      ...mem.indexedDB,
      deleteDatabase: deleteDatabaseSpy,
    });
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
    mem.stores.set(
      'identity',
      new Map([
        [
          'current',
          {
            provider: 'browser',
            nickname: 'legacy_alice',
            tacitusId: ALICE_ID,
            publicKey: new Uint8Array([4, ...new Array(64).fill(1)]),
            privateKey: keyPair.privateKey,
            storageKey,
          },
        ],
      ]),
    );

    // When: loadIdentity rileva l'identità v4 legacy al boot
    const loadedLegacy = await loadIdentity();

    // Then: cancella i dati legacy, restituisce undefined e rilascia il latch permettendo subito il salvataggio v5
    expect(loadedLegacy).toBeUndefined();
    expect(deleteDatabaseSpy).toHaveBeenCalled();

    const freshV5Identity = {
      provider: 'browser' as const,
      nickname: 'v5_alice',
      tacitusId: ALICE_ID,
      publicKey: makeValidHybridPublicKey(),
      privateKey: keyPair.privateKey,
      storageKey,
    };
    await saveIdentity(freshV5Identity);
    const reloaded = await loadIdentity();
    expect(reloaded?.nickname).toBe('v5_alice');
    expect(reloaded?.publicKey.length).toBe(HYBRID_PUBLIC_KEY_BYTES);
  });

  it('mantiene tutte le partizioni cifrate con la lockKey catturata quando flushPendingPersistence è seguito subito da clearActiveLockKey (race blocca())', async () => {
    // Given: App Lock attivo con partizioni cifrate e un salvataggio pendente nel listener di persistenza
    const mem = createMemoryIndexedDb();
    vi.stubGlobal('indexedDB', mem.indexedDB);
    const identity = await createTestIdentity();
    await saveIdentity(identity);
    const { record, lockKey } = await createAppLock('passcode-blocca-race', 5);
    setActiveLockKey(lockKey);
    await saveAppLockRecord(record);

    const savePromises: Promise<void>[] = [];
    const middleware = createListenerMiddleware();
    registerPersistenzaListeners(
      middleware.startListening as StartListening,
      undefined,
      undefined,
      {
        getIdentity: () => identity,
        persistence: {
          enqueueStateSave: (id, state) => {
            const op = enqueueStateSave(id, state);
            savePromises.push(op);
            return op;
          },
          loadPendingMigration: async () => undefined,
          deletePendingMigration: async () => undefined,
          updateStoredIdentityNickname: async () => undefined,
        },
      },
    );

    const store = configureStore({
      reducer: {
        album: albumReducer,
        conversazioni: conversazioniReducer,
        feedback: feedbackReducer,
        fotoProfilo: fotoProfiloReducer,
        identitaLocale: identitaLocaleReducer,
        relazioni: relazioniReducer,
      },
      middleware: getDefault => getDefault().prepend(middleware.middleware),
    });
    store.dispatch(
      identitaLocaleDisponibile({
        tacitusId: identity.tacitusId,
        nickname: identity.nickname,
        appLockAttivo: true,
        autoLockMinutes: 5,
      }),
    );
    store.dispatch(
      contattoAssociato({
        tacitusId: CONTACT_A,
        nickname: 'bob',
        online: true,
      }),
    );
    await Promise.all(savePromises.splice(0));

    store.dispatch(
      messaggioRicevuto({
        tacitusId: CONTACT_A,
        messaggio: {
          id: 'msg-before-lock',
          direzione: 'ricevuto',
          testo: 'segreto prima del blocco',
          creatoIl: 1_700_000_000_000,
        },
      }),
    );
    store.dispatch(
      bozzaAggiornata({ tacitusId: CONTACT_A, bozza: 'bozza segreta' }),
    );

    // When: replica esatta della sequenza blocca(): flushPendingPersistence() seguito sincronicamente da clearActiveLockKey()
    flushPendingPersistence();
    clearActiveLockKey();
    await Promise.all(savePromises);

    // Then: ogni partizione scritta su IndexedDB è ancora lock-wrapped (mai in chiaro senza App Lock)
    const partitions = mem.stores.get('partitions');
    expect(partitions).toBeDefined();
    expect(partitions!.size).toBeGreaterThanOrEqual(2);
    for (const value of partitions!.values()) {
      expect(isLockWrappedSnapshot(value)).toBe(true);
    }
    expect(await isStoredStateLocked()).toBe(true);
    await expect(loadState(identity)).rejects.toThrow(
      'App bloccata: inserisci il codice di sblocco.',
    );

    // And: sbloccando con la lockKey il messaggio e la bozza salvati al momento del blocco sono integri
    setActiveLockKey(lockKey);
    const unlocked = await loadState(identity);
    expect(unlocked?.conversazioni.perContatto[CONTACT_A].bozza).toBe(
      'bozza segreta',
    );
    expect(
      unlocked?.conversazioni.perContatto[CONTACT_A].messaggi.map(m => m.id),
    ).toContain('msg-before-lock');
  });

  it('rifiuta scritture senza lockKey quando App Lock è attivo in IndexedDB senza mai sovrascrivere partizioni non cifrate', async () => {
    // Given: App Lock attivo su IndexedDB e chiave attiva già azzerata
    const mem = createMemoryIndexedDb();
    vi.stubGlobal('indexedDB', mem.indexedDB);
    const identity = await createTestIdentity();
    const initialState = createMultiPartitionState();
    await saveIdentity(identity);
    const { record, lockKey } = await createAppLock('passcode-defense', 5);
    setActiveLockKey(lockKey);
    await saveAppLockRecord(record);
    await saveState(identity, initialState);
    clearActiveLockKey();
    resetDatabaseConnection();

    // When / Then: sia saveState sia enqueueStateSave senza lockKey vengono rifiutati
    await expect(saveState(identity, initialState)).rejects.toThrow(
      'App bloccata: inserisci il codice di sblocco.',
    );
    await expect(enqueueStateSave(identity, initialState)).rejects.toThrow(
      'App bloccata: inserisci il codice di sblocco.',
    );

    // And: tutte le partizioni restano lock-wrapped su disco
    expect(await isStoredStateLocked()).toBe(true);
    const partitions = mem.stores.get('partitions');
    for (const value of partitions!.values()) {
      expect(isLockWrappedSnapshot(value)).toBe(true);
    }
  });

  it('mantiene cifratura App Lock e integrità di asset-scope-index quando blocca() azzera lockKey durante saveAlbum/saveFile (B1)', async () => {
    // Given: App Lock attivo con un album già salvato e indicizzato per CONTACT_A
    const mem = createMemoryIndexedDb();
    vi.stubGlobal('indexedDB', mem.indexedDB);
    const identity = await createTestIdentity();
    await saveIdentity(identity);
    const { record, lockKey } = await createAppLock('passcode-assets-b1', 5);
    setActiveLockKey(lockKey);
    await saveAppLockRecord(record);

    const webp = new Uint8Array([
      0x52, 0x49, 0x46, 0x46, 18, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50,
      0x38, 0x4c, 5, 0, 0, 0, 0x2f, 0, 0, 0, 0, 0,
    ]);
    const existingAlbumId = crypto.randomUUID();
    await saveAlbum(identity, CONTACT_A, existingAlbumId, [webp]);

    // When: avvia saveAlbum e saveFile per CONTACT_B e azzera immediatamente la lockKey (simulando blocca() mid-flight)
    const inflightAlbumId = crypto.randomUUID();
    const inflightFileId = crypto.randomUUID();
    const fileBytes = new Uint8Array([10, 20, 30, 40, 50]);
    const albumOp = saveAlbum(identity, CONTACT_B, inflightAlbumId, [webp]);
    const fileOp = saveFile(
      identity,
      CONTACT_B,
      {
        id: inflightFileId,
        name: 'segreto.bin',
        mimeType: 'application/octet-stream',
        size: fileBytes.length,
      },
      fileBytes,
    );
    clearActiveLockKey();
    await Promise.all([albumOp, fileOp]);

    // Then: tutti gli asset e asset-scope-index sono rimasti lock-wrapped su IndexedDB
    const assetsStore = mem.stores.get('assets')!;
    expect(assetsStore.size).toBe(3);
    for (const value of assetsStore.values()) {
      expect(isLockWrappedSnapshot(value)).toBe(true);
    }
    const storedIndex = mem.stores.get('snapshot')?.get('asset-scope-index');
    expect(isLockWrappedSnapshot(storedIndex)).toBe(true);

    // And: ulteriori scritture o cancellazioni da sessione bloccata (anche dopo resetDatabaseConnection) vengono rifiutate senza corrompere asset-scope-index
    resetDatabaseConnection();
    await expect(
      saveAlbum(identity, CONTACT_B, crypto.randomUUID(), [webp]),
    ).rejects.toThrow('App bloccata: inserisci il codice di sblocco.');
    await expect(
      saveFile(
        identity,
        CONTACT_B,
        {
          id: crypto.randomUUID(),
          name: 'blocked.bin',
          mimeType: 'application/octet-stream',
          size: 3,
        },
        new Uint8Array([1, 2, 3]),
      ),
    ).rejects.toThrow('App bloccata: inserisci il codice di sblocco.');
    await expect(deleteContactAlbums(CONTACT_A)).rejects.toThrow(
      'App bloccata: inserisci il codice di sblocco.',
    );
    expect(
      isLockWrappedSnapshot(
        mem.stores.get('snapshot')?.get('asset-scope-index'),
      ),
    ).toBe(true);

    // When: sblocca la sessione e cancella gli asset di CONTACT_A tramite indice
    setActiveLockKey(lockKey);
    await deleteContactAlbums(CONTACT_A);

    // Then: CONTACT_A è stato rimosso dall'indice intatto, mentre album e file di CONTACT_B sono ancora leggibili
    await expect(
      loadAlbum(identity, CONTACT_A, existingAlbumId),
    ).rejects.toThrow('Foto non disponibili su questo dispositivo.');
    await expect(
      loadAlbum(identity, CONTACT_B, inflightAlbumId),
    ).resolves.toHaveLength(1);
    const loadedFile = await loadFile(identity, CONTACT_B, inflightFileId);
    expect(Array.from(loadedFile.bytes)).toEqual(Array.from(fileBytes));
  });

  it('salta snapshot accodati prima di rewrapEncryptedState (disattivaPasscode / attivaPasscode) evitando partizioni cifrate stantie o errori spuri (I2)', async () => {
    // Given: stato cifrato con App Lock attivo
    const mem = createMemoryIndexedDb();
    vi.stubGlobal('indexedDB', mem.indexedDB);
    const identity = await createTestIdentity();
    const initialState = createMultiPartitionState();
    await saveIdentity(identity);
    const { record, lockKey } = await createAppLock('passcode-i2-race', 5);
    setActiveLockKey(lockKey);
    await saveAppLockRecord(record);
    await saveState(identity, initialState);

    // When: avvia disattivaPasscode (rewrapEncryptedState -> undefined) e durante il rewrap arriva un enqueueStateSave con vecchia lockKey
    const stateDuringDisable: PersistedState = {
      ...initialState,
      conversazioni: {
        perContatto: {
          ...initialState.conversazioni.perContatto,
          [CONTACT_A]: {
            ...initialState.conversazioni.perContatto[CONTACT_A],
            bozza: 'bozza-pre-disable',
          },
        },
      },
    };
    const rewrapDisablePromise = rewrapEncryptedState(
      identity,
      lockKey,
      undefined,
    );
    const staleDuringDisable = enqueueStateSave(identity, stateDuringDisable);
    await rewrapDisablePromise;
    clearActiveLockKey();
    await deleteAppLockRecord();
    await expect(staleDuringDisable).resolves.toBeUndefined();

    // Then: nessuna partizione è stata riscritta con la vecchia lockKey dopo lo sblocco
    expect(await isStoredStateLocked()).toBe(false);
    resetDatabaseConnection();
    await expect(loadState(identity)).resolves.toBeDefined();

    // When: ora avvia attivaPasscode (rewrapEncryptedState -> nextLockKey) e durante il rewrap arriva un enqueueStateSave senza lockKey
    const { record: nextRecord, lockKey: nextLockKey } = await createAppLock(
      'passcode-i2-enable',
      5,
    );
    const stateDuringEnable: PersistedState = {
      ...initialState,
      conversazioni: {
        perContatto: {
          ...initialState.conversazioni.perContatto,
          [CONTACT_A]: {
            ...initialState.conversazioni.perContatto[CONTACT_A],
            bozza: 'bozza-pre-enable',
          },
        },
      },
    };
    const rewrapEnablePromise = rewrapEncryptedState(
      identity,
      undefined,
      nextLockKey,
    );
    const staleDuringEnable = enqueueStateSave(identity, stateDuringEnable);
    await rewrapEnablePromise;
    setActiveLockKey(nextLockKey);
    await saveAppLockRecord(nextRecord);

    // Then: lo snapshot pre-rewrap viene saltato pulitamente (nessun reject / toast errore) e tutte le partizioni restano lock-wrapped
    await expect(staleDuringEnable).resolves.toBeUndefined();
    expect(await isStoredStateLocked()).toBe(true);
    for (const value of mem.stores.get('partitions')!.values()) {
      expect(isLockWrappedSnapshot(value)).toBe(true);
    }
  });

  it('rifiuta savePendingMigration senza lockKey quando il record app-lock è presente in IndexedDB (I2)', async () => {
    // Given: App Lock salvato in IndexedDB ma sessione bloccata dopo reset connessione
    const mem = createMemoryIndexedDb();
    vi.stubGlobal('indexedDB', mem.indexedDB);
    const identity = await createTestIdentity();
    await saveIdentity(identity);
    const { record, lockKey } = await createAppLock('passcode-mig-i2', 5);
    setActiveLockKey(lockKey);
    await saveAppLockRecord(record);
    clearActiveLockKey();
    resetDatabaseConnection();

    // When / Then: savePendingMigration verifica IDB app-lock e rifiuta senza scrivere in snapshot
    await expect(
      savePendingMigration(identity, {
        version: 1,
        creatoIl: 1_700_000_000_000,
        sorgenteTacitusId: ALICE_ID,
        contatti: [],
        conversazioni: {},
        gruppi: {},
        messaggiSalvati: [],
      }),
    ).rejects.toThrow('App bloccata: inserisci il codice di sblocco.');
    expect(mem.stores.get('snapshot')?.has('pending-migration')).toBeFalsy();
  });

  it('protegge voiceCache con App Lock e ricifra i vocali in rewrapEncryptedState (I1)', async () => {
    // Given: un vocale salvato in cache prima dell'attivazione del passcode
    const mem = createMemoryIndexedDb();
    vi.stubGlobal('indexedDB', mem.indexedDB);
    resetVoiceCacheConnection();
    const identity = await createTestIdentity();
    const initialState = createMultiPartitionState();
    await saveIdentity(identity);
    await saveState(identity, initialState);
    const blobId = 'voiceBlobRewrapTest1234';
    const audioBytes = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 7, 8, 9, 10]);
    await saveCachedVoiceBlob(identity, blobId, audioBytes);

    // When: attiva App Lock e ricifra tutto lo storage locale incluso voiceCache
    const { record, lockKey } = await createAppLock('passcode-voice-i1', 5);
    await rewrapEncryptedState(identity, undefined, lockKey);
    setActiveLockKey(lockKey);
    await saveAppLockRecord(record);

    // Then: il record vocale su IndexedDB è lock-wrapped e leggibile quando sbloccato
    const voiceStore = mem.stores.get(VOICE_CACHE_STORE)!;
    const wrappedRecord = voiceStore.get(`${identity.tacitusId}:${blobId}`);
    expect(isLockWrappedVoiceRecord(wrappedRecord)).toBe(true);
    expect(await loadCachedVoiceBlob(identity, blobId)).toEqual(audioBytes);

    // When: la sessione viene bloccata
    clearActiveLockKey();
    resetDatabaseConnection();

    // Then: né lettura né scrittura su voiceCache riescono da sessione bloccata, e il blob resta intatto
    await expect(loadCachedVoiceBlob(identity, blobId)).rejects.toThrow(
      'App bloccata: inserisci il codice di sblocco.',
    );
    await expect(
      saveCachedVoiceBlob(identity, 'voiceBlobBlockedWrite123', audioBytes),
    ).rejects.toThrow('App bloccata: inserisci il codice di sblocco.');
    expect(voiceStore.has(`${identity.tacitusId}:${blobId}`)).toBe(true);

    // When: disattiva App Lock con rewrapEncryptedState
    await rewrapEncryptedState(identity, lockKey, undefined);
    await deleteAppLockRecord();
    resetDatabaseConnection();

    // Then: il blob vocale è nuovamente decifrato (non lock-wrapped) e leggibile senza lockKey
    const unwrappedRecord = voiceStore.get(`${identity.tacitusId}:${blobId}`);
    expect(isLockWrappedVoiceRecord(unwrappedRecord)).toBe(false);
    expect(await loadCachedVoiceBlob(identity, blobId)).toEqual(audioBytes);
  });

  it('non sovrascrive mai asset-scope-index se la decifratura fallisce e rifiuta saveAlbum pre-rewrap con lockKey stantia (B1)', async () => {
    // Given: un album e un asset-scope-index esistenti
    const mem = createMemoryIndexedDb();
    vi.stubGlobal('indexedDB', mem.indexedDB);
    const identity = await createTestIdentity();
    await saveIdentity(identity);
    const webp = new Uint8Array([
      0x52, 0x49, 0x46, 0x46, 18, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50,
      0x38, 0x4c, 5, 0, 0, 0, 0x2f, 0, 0, 0, 0, 0,
    ]);
    const albumA = crypto.randomUUID();
    await saveAlbum(identity, CONTACT_A, albumA, [webp]);

    // When: avvia rewrapEncryptedState verso App Lock e nel frattempo accoda un saveAlbum senza lockKey
    const { lockKey } = await createAppLock('passcode-asset-rewrap', 5);
    const rewrapPromise = rewrapEncryptedState(identity, undefined, lockKey);
    const staleAlbumId = crypto.randomUUID();
    const staleAssetOp = saveAlbum(identity, CONTACT_B, staleAlbumId, [webp]);
    await rewrapPromise;

    // Then: il saveAlbum accodato pre-rewrap viene rifiutato senza scrivere un asset non protetto da App Lock
    await expect(staleAssetOp).rejects.toThrow(
      'Aggiornamento cifratura locale in corso.',
    );
    expect(mem.stores.get('assets')?.has(staleAlbumId)).toBe(false);

    // When: con App Lock attivo, corrompe un byte di asset-scope-index (decifratura fallisce) e tenta saveAlbum
    setActiveLockKey(lockKey);
    const originalIndex = mem.stores
      .get('snapshot')
      ?.get('asset-scope-index') as Uint8Array;
    const tamperedIndex = new Uint8Array(originalIndex);
    tamperedIndex[tamperedIndex.length - 1] ^= 0xff;
    mem.stores.get('snapshot')?.set('asset-scope-index', tamperedIndex);

    await expect(
      saveAlbum(identity, CONTACT_B, crypto.randomUUID(), [webp]),
    ).rejects.toThrow();

    // Then: asset-scope-index non è stato sovrascritto da un rebuild silenzioso
    expect(mem.stores.get('snapshot')?.get('asset-scope-index')).toBe(
      tamperedIndex,
    );
  });
});
