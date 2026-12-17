import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { initProtocolForTest } from '../../protocol/initProtocolForTest';
import {
  CRYPTO_SUITE_V5,
  HYBRID_PUBLIC_KEY_BYTES,
  HYBRID_SIGNATURE_BYTES,
  MLDSA65_SEED_BYTES,
  deriveIdentitySummary,
  verifyNicknameUpdate,
} from '../../protocol/protocolAdapter';
import { parseTacitusId } from '../../../domain/tacitusId';
import { toBase64Url } from '../../encoding/base64Url';
import { loadIdentity, saveIdentity } from '../../persistence/localPersistence';
import {
  decryptPairingKeyBundle,
  encryptPairingKeyBundle,
} from '../../security/deviceSyncCrypto';
import {
  authenticationSignature,
  canExportIdentityKey,
  createIdentity,
  createPendingDevicePairing,
  createSymmetricIdentityFromKeyBundle,
  ensureIdentityDeviceMetadata,
  identityDocument,
  signNicknameUpdate,
  unsealIdentityMaterial,
  updateStoredIdentityNickname,
  type BrowserIdentity,
} from '../identityProvider';

describe('identityProvider — identità ibrida Suite 0x05 & handoff PQ zero-trust', () => {
  beforeAll(() => {
    initProtocolForTest();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('crea un’identità browser ibrida (2018 B) sigillando {v:5, p256Pkcs8, mldsa65Seed} in AES-GCM', async () => {
    // Given / When
    const created = (await createIdentity('alice')) as BrowserIdentity;

    // Then
    expect(created.provider).toBe('browser');
    expect(created.deviceId).toBeDefined();
    expect(created.deviceId).not.toBe('primary');
    expect(created.label).toBeDefined();
    expect(created.identityNickname).toBe('alice');
    expect(created.publicKey.length).toBe(HYBRID_PUBLIC_KEY_BYTES);
    expect(created.publicKey[0]).toBe(CRYPTO_SUITE_V5);
    expect(canExportIdentityKey(created)).toBe(true);

    const material = await unsealIdentityMaterial(created);
    expect(material.p256Pkcs8.length).toBeGreaterThan(32);
    expect(material.mldsa65Seed.length).toBe(MLDSA65_SEED_BYTES);
    const reimported = await crypto.subtle.importKey(
      'pkcs8',
      new Uint8Array(material.p256Pkcs8).buffer,
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['sign'],
    );
    expect(reimported.type).toBe('private');
  });

  it('trasferisce l’identità condivisa via key_bundle PQ su un secondo nodo paritario e rifiuta tacitusId falsificati', async () => {
    // Given: dispositivo A esistente e dispositivo B in attesa di accoppiamento PQ
    const aliceA = (await createIdentity('alice')) as BrowserIdentity;
    const pairingB = await createPendingDevicePairing(
      aliceA.tacitusId,
      'Tablet',
    );
    const materialA = await unsealIdentityMaterial(aliceA);

    // When: A cifra il key_bundle PQ e B lo decifra ricostruendo un'identità paritaria Suite 0x05
    const bundleJson = encryptPairingKeyBundle({
      tacitusId: aliceA.tacitusId,
      identityNickname: aliceA.identityNickname ?? aliceA.nickname,
      nickname: 'alice_nuovo',
      identityPkcs8: materialA.p256Pkcs8,
      identityMldsa65Seed: materialA.mldsa65Seed,
      deviceId: pairingB.deviceId,
      peerEphKemEkB64: pairingB.ephKemEkB64,
    });
    const opened = decryptPairingKeyBundle({
      ephKemSkB64: pairingB.ephKemSkB64,
      tacitusId: pairingB.tacitusId,
      deviceId: pairingB.deviceId,
      keyBundleJson: bundleJson,
    });
    const openedCopyPkcs8 = new Uint8Array(opened.identityPkcs8);
    const openedCopySeed = new Uint8Array(opened.identityMldsa65Seed);
    const aliceB = await createSymmetricIdentityFromKeyBundle({
      pkcs8: opened.identityPkcs8,
      mldsa65Seed: opened.identityMldsa65Seed,
      tacitusId: opened.tacitusId,
      identityNickname: opened.identityNickname,
      nickname: opened.nickname,
      deviceId: pairingB.deviceId,
      label: pairingB.label,
    });

    // Then: B possiede identità simmetrica Suite 0x05 indipendente, stessa chiave pubblica/ID, firma 3374 B
    expect(aliceB.tacitusId).toBe(aliceA.tacitusId);
    expect(aliceB.publicKey).toEqual(aliceA.publicKey);
    expect(aliceB.deviceId).toBe(pairingB.deviceId);
    expect(aliceB.label).toBe('Tablet');
    expect(aliceB.identityNickname).toBe('alice');
    expect(aliceB.nickname).toBe('alice_nuovo');
    expect(canExportIdentityKey(aliceB)).toBe(true);
    const aliceBDoc = identityDocument(aliceB);
    try {
      expect(
        deriveIdentitySummary(aliceBDoc.nickname, aliceB.publicKey).tacitusId,
      ).toBe(aliceA.tacitusId);
    } finally {
      aliceBDoc.free();
    }
    const authSig = await authenticationSignature(
      aliceB,
      toBase64Url(new Uint8Array(32).fill(5)),
    );
    expect(authSig.length).toBe(HYBRID_SIGNATURE_BYTES);
    expect(authSig[0]).toBe(CRYPTO_SUITE_V5);

    // And: zero-trust rifiuta tacitusId non corrispondente alla chiave nel key_bundle
    const wrongId = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');
    await expect(
      createSymmetricIdentityFromKeyBundle({
        pkcs8: openedCopyPkcs8,
        mldsa65Seed: openedCopySeed,
        tacitusId: wrongId,
        identityNickname: opened.identityNickname,
        nickname: 'Mallory',
        deviceId: pairingB.deviceId,
        label: 'Browser',
      }),
    ).rejects.toThrow();
  });

  it('normalizza i metadati di un’identità priva di sealedIdentityKey sostituendo primary ma mantenendo canExportIdentityKey false', () => {
    // Given
    const pk = new Uint8Array(HYBRID_PUBLIC_KEY_BYTES);
    pk[0] = CRYPTO_SUITE_V5;
    const withoutSealed = {
      provider: 'browser' as const,
      nickname: 'legacy_alice',
      tacitusId: parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC'),
      deviceId: 'primary',
      publicKey: pk,
      privateKey: {} as CryptoKey,
      storageKey: {} as CryptoKey,
    } satisfies BrowserIdentity;

    // When
    const { identity, changed } = ensureIdentityDeviceMetadata(withoutSealed);

    // Then
    expect(changed).toBe(true);
    expect(identity.deviceId).toBeDefined();
    expect(identity.deviceId).not.toBe('primary');
    expect(identity.label).toBeDefined();
    expect(identity.identityNickname).toBe('legacy_alice');
    expect(canExportIdentityKey(identity)).toBe(false);
  });

  it('firma nicknameUpdatePayload con firma ibrida Suite 0x05 verificabile via WASM e rifiuta firme manomesse', async () => {
    // Given: identità browser Suite 0x05
    const alice = (await createIdentity('alice_orig')) as BrowserIdentity;

    // When
    const signature = await signNicknameUpdate(alice, '  Alice_Nuova ', 1_234);

    // Then: verifica WASM conferma il nickname normalizzato e identityDocument mantiene identityNickname
    expect(signature.length).toBe(HYBRID_SIGNATURE_BYTES);
    expect(
      verifyNicknameUpdate(
        alice.tacitusId,
        'alice_nuova',
        1_234n,
        alice.publicKey,
        signature,
      ),
    ).toBe('alice_nuova');
    const tampered = new Uint8Array(signature);
    tampered[tampered.length - 1] ^= 0xff;
    expect(() =>
      verifyNicknameUpdate(
        alice.tacitusId,
        'alice_nuova',
        1_234n,
        alice.publicKey,
        tampered,
      ),
    ).toThrow();
    const doc = identityDocument({ ...alice, nickname: 'alice_nuova' });
    expect(doc.nickname).toBe('alice_orig');
    expect(parseTacitusId(doc.id)).toBe(alice.tacitusId);
    doc.free();
  });

  it('updateStoredIdentityNickname aggiorna solo nickname in IndexedDB senza toccare chiavi o identità', async () => {
    // Given
    const stores = new Map<string, Map<IDBValidKey, unknown>>();
    const ensureStore = (name: string) => {
      let map = stores.get(name);
      if (!map) {
        map = new Map();
        stores.set(name, map);
      }
      return map;
    };
    vi.stubGlobal('indexedDB', {
      open: () => {
        const openReq: {
          result?: unknown;
          onupgradeneeded?: () => void;
          onsuccess?: () => void;
        } = {};
        const db = {
          objectStoreNames: { contains: (name: string) => stores.has(name) },
          createObjectStore: (name: string) => {
            ensureStore(name);
          },
          close: () => undefined,
          transaction: () => {
            const tx: {
              oncomplete?: () => void;
              objectStore: (name: string) => unknown;
            } = {
              objectStore: (name: string) => {
                const map = ensureStore(name);
                return {
                  get: (key: IDBValidKey) => {
                    const req: { result?: unknown; onsuccess?: () => void } =
                      {};
                    queueMicrotask(() => {
                      req.result = map.get(key);
                      req.onsuccess?.();
                    });
                    return req;
                  },
                  put: (value: unknown, key: IDBValidKey) => {
                    map.set(key, value);
                    queueMicrotask(() => tx.oncomplete?.());
                  },
                };
              },
            };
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
    });
    const alice = (await createIdentity('alice_base')) as BrowserIdentity;
    await saveIdentity(alice);

    // When
    const updated = await updateStoredIdentityNickname('  Alice_Display ');
    const reloaded = (await loadIdentity()) as BrowserIdentity;

    // Then: solo nickname cambia; identityNickname, chiavi e metadati dispositivo restano intatti
    expect(updated?.nickname).toBe('alice_display');
    expect(reloaded.nickname).toBe('alice_display');
    expect(reloaded.identityNickname).toBe('alice_base');
    expect(reloaded.tacitusId).toBe(alice.tacitusId);
    expect(reloaded.deviceId).toBe(alice.deviceId);
    expect(reloaded.publicKey).toEqual(alice.publicKey);
    expect(reloaded.privateKey).toBe(alice.privateKey);
    expect(reloaded.storageKey).toBe(alice.storageKey);
    expect(reloaded.sealedIdentityKey).toEqual(alice.sealedIdentityKey);
  });
});
