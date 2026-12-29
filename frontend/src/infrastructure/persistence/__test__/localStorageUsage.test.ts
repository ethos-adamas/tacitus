import { saveAppLockRecord } from '../localPersistence';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseTacitusId } from '../../../domain/tacitusId';
import type { LocalIdentity } from '../../identity/localIdentityTypes';
import {
  clearActiveLockKey,
  createAppLock,
  setActiveLockKey,
} from '../../security/appLock';
import {
  loadAlbum,
  loadFile,
  saveAlbum,
  saveFile,
} from '../encryptedAssetStore';
import { resetDatabaseConnection } from '../idbConnection';
import {
  saveCachedVoiceBlob,
  saveQueuedVoiceBlob,
  loadCachedVoiceBlob,
  loadQueuedVoiceBlob,
} from '../voiceCache';
import { measureStorage, removeLocalCopies } from '../localStorageUsage';
import { createMemoryIndexedDb } from './memoryIndexedDb';

const scopeId = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');
const otherId = parseTacitusId('1A1CW-5N064-ZNH5D-P26S0-P83XHB');
const webp = new Uint8Array([
  0x52, 0x49, 0x46, 0x46, 18, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38,
  0x4c, 5, 0, 0, 0, 0x2f, 0, 0, 0, 0, 0,
]);

const setup = async () => {
  const { indexedDB, stores } = createMemoryIndexedDb();
  vi.stubGlobal('indexedDB', indexedDB);
  const identity: LocalIdentity = {
    provider: 'browser',
    nickname: 'alice',
    tacitusId: otherId,
    publicKey: new Uint8Array(),
    privateKey: (
      await crypto.subtle.generateKey(
        { name: 'ECDSA', namedCurve: 'P-256' },
        false,
        ['sign', 'verify'],
      )
    ).privateKey,
    storageKey: await crypto.subtle.generateKey(
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt'],
    ),
  };
  return { identity, stores };
};

describe('Dati e archiviazione', () => {
  afterEach(() => {
    clearActiveLockKey();
    resetDatabaseConnection();
    vi.unstubAllGlobals();
  });
  it('rimuove solo le copie confermate insieme a tutti i loro blocchi, preservando altre chat e trasferimenti', async () => {
    // Given
    const { identity, stores } = await setup();
    const file = {
      id: crypto.randomUUID(),
      size: 1024 * 1024 + 1,
      name: 'documento.pdf',
      mimeType: 'application/pdf',
    };
    const pending = crypto.randomUUID();
    const other = crypto.randomUUID();
    await saveFile(identity, scopeId, file, new Uint8Array(file.size));
    await saveAlbum(identity, scopeId, pending, [webp]);
    await saveAlbum(identity, otherId, other, [webp]);
    stores.get('snapshot')!.set('transfer:' + pending, {});

    // When
    await removeLocalCopies(identity, [
      { assetKind: 'file', scopeId, assetId: file.id },
      { assetKind: 'album', scopeId, assetId: pending },
      { assetKind: 'album', scopeId, assetId: other },
    ]);

    // Then
    await expect(loadFile(identity, scopeId, file.id)).rejects.toThrow(
      'non disponibile',
    );
    await expect(loadAlbum(identity, scopeId, pending)).resolves.toHaveLength(
      1,
    );
    await expect(loadAlbum(identity, otherId, other)).resolves.toHaveLength(1);
    await saveFile(identity, scopeId, file, new Uint8Array(file.size));
    await expect(loadFile(identity, scopeId, file.id)).resolves.toMatchObject({
      name: 'documento.pdf',
    });
  });
  it('mantiene le registrazioni in coda anche a parità di identificativo', async () => {
    // Given
    const { identity } = await setup();
    const assetId = crypto.randomUUID();
    const bytes = new Uint8Array([5, 6]);
    await saveQueuedVoiceBlob(identity, assetId, bytes);
    await saveCachedVoiceBlob(identity, assetId, bytes, { strict: true });

    // When
    await removeLocalCopies(identity, [
      { scopeId, assetKind: 'voice', assetId },
    ]);

    // Then
    await expect(
      loadCachedVoiceBlob(identity, assetId),
    ).resolves.toBeUndefined();
    await expect(loadQueuedVoiceBlob(identity, assetId)).resolves.toEqual(
      bytes,
    );
  });
  it('misura una copia per allegato, senza decifrare le foto o includere blocchi e vocali in attesa', async () => {
    // Given
    const { identity, stores } = await setup();
    const album = crypto.randomUUID();
    const file = {
      id: crypto.randomUUID(),
      size: 1024 * 1024 + 1,
      name: 'film.mp4',
      mimeType: 'video/mp4',
    };
    const voice = crypto.randomUUID();
    const pending = crypto.randomUUID();
    await saveAlbum(identity, scopeId, album, [webp]);
    await saveFile(identity, scopeId, file, new Uint8Array(file.size));
    await saveCachedVoiceBlob(identity, voice, new Uint8Array([5, 6]), {
      strict: true,
    });
    await saveQueuedVoiceBlob(identity, pending, new Uint8Array([5, 6]));
    await saveAlbum(identity, scopeId, pending, [webp]);
    stores.get('snapshot')!.set('transfer:' + pending, {});

    // When
    const usage = await measureStorage(identity);

    // Then
    expect(usage.assets.size).toBe(2);
    expect(usage.assets.get(album)?.bytes).toBeGreaterThan(webp.length);
    expect(usage.assets.get(file.id)?.bytes).toBeGreaterThan(file.size);
    expect(usage.voices).toEqual(new Map([[voice, 30]]));
  });
  it('blocca lettura e cancellazione dopo il blocco, poi aggiorna l’indice cifrato senza perdere altre copie', async () => {
    // Given
    const { identity } = await setup();
    const { record, lockKey } = await createAppLock('codice-locale', 5);
    await saveAppLockRecord(record);
    setActiveLockKey(lockKey);
    const assetId = crypto.randomUUID();
    const other = crypto.randomUUID();
    await saveAlbum(identity, scopeId, assetId, [webp]);
    await saveAlbum(identity, scopeId, other, [webp]);
    const remove = () =>
      removeLocalCopies(identity, [{ scopeId, assetKind: 'album', assetId }]);

    // When
    clearActiveLockKey();

    // Then
    await expect(measureStorage(identity)).rejects.toThrow('bloccata');
    await expect(remove()).rejects.toThrow('bloccata');
    setActiveLockKey(lockKey);
    expect((await measureStorage(identity)).assets.size).toBe(2);
    await remove();
    expect([...(await measureStorage(identity)).assets.keys()]).toEqual([
      other,
    ]);
    await expect(loadAlbum(identity, scopeId, other)).resolves.toHaveLength(1);
  });

  it('misura anche gli allegati precedenti all’indice cifrato', async () => {
    // Given
    const { identity, stores } = await setup();
    const id = crypto.randomUUID();
    await saveAlbum(identity, scopeId, id, [webp]);
    stores.get('snapshot')!.delete('asset-scope-index');

    // When
    const usage = await measureStorage(identity);

    // Then
    expect(usage.assets.get(id)?.scopeId).toBe(scopeId);
    await expect(loadAlbum(identity, scopeId, id)).resolves.toHaveLength(1);
  });
  it('misura i nuovi allegati senza leggere gli oggetti multimediali, anche dopo aver riaperto il database', async () => {
    // Given
    const { identity, stores } = await setup();
    const id = crypto.randomUUID();
    await saveAlbum(identity, scopeId, id, [webp]);
    resetDatabaseConnection();
    const read = vi.spyOn(stores.get('assets')!, 'get');

    // When
    const result = await measureStorage(identity);

    // Then
    expect(result.assets.get(id)?.bytes).toBeGreaterThan(webp.length);
    expect(read).not.toHaveBeenCalled();
  });
});
