import { describe, expect, it, vi } from 'vitest';
import { parseTacitusId } from '../../../domain/tacitusId';
import { toBase64Url } from '../../encoding/base64Url';
import {
  clearLocalData,
  decryptSnapshot,
  encryptSnapshot,
  parsePersistedState,
} from '../localPersistence';

const ALICE_ID = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');
const VALID_PUBLIC_KEY = toBase64Url(
  new Uint8Array([4, ...new Array(64).fill(1)]),
);
const VALID_SIGNATURE = toBase64Url(new Uint8Array(64).fill(2));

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
    expect(
      parsed.relazioni.contatti[ALICE_ID].ricevutaRiconnessione,
    ).toBeUndefined();
    expect(parseInvalid).toThrow('Dati locali non validi.');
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
    expect(parseBadKey).toThrow('Dati locali non validi.');
    expect(parseBadSignature).toThrow('Dati locali non validi.');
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
    expect(parseBadEpoch).toThrow('Dati locali non validi.');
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
    expect(parseBadSession).toThrow('Dati locali non validi.');
    expect(parseBadOfflineCapable).toThrow('Dati locali non validi.');
  });
});
