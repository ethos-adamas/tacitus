import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  IdentityDocument,
  initSync,
  verifyNicknameUpdate,
} from '../../../generated/tacitus_protocol';
import { parseTacitusId } from '../../../domain/tacitusId';
import { fromBase64Url, toBase64Url } from '../../encoding/base64Url';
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
  unsealIdentityPkcs8,
  updateStoredIdentityNickname,
  type BrowserIdentity,
  type NativeIdentity,
} from '../identityProvider';

const { invokeMock, isTauriMock } = vi.hoisted(() => ({
  invokeMock: vi.fn(),
  isTauriMock: vi.fn(() => false),
}));

vi.mock('@tauri-apps/api/core', () => ({
  invoke: invokeMock,
  isTauri: isTauriMock,
}));

const loadWasmBytes = (): Uint8Array => {
  const proc = (
    globalThis as {
      process?: {
        cwd: () => string;
        getBuiltinModule: (id: string) => {
          existsSync: (path: string) => boolean;
          readFileSync: (path: string) => Uint8Array;
        };
      };
    }
  ).process;
  if (!proc) throw new Error('Node process unavailable in test.');
  const fs = proc.getBuiltinModule('node:fs');
  const localPath = `${proc.cwd()}/src/generated/tacitus_protocol_bg.wasm`;
  const wasmPath = fs.existsSync(localPath)
    ? localPath
    : `${proc.cwd()}/frontend/src/generated/tacitus_protocol_bg.wasm`;
  return new Uint8Array(fs.readFileSync(wasmPath));
};

describe('identityProvider — identità simmetrica sigillata & handoff v2 zero-trust', () => {
  beforeAll(() => {
    initSync({ module: loadWasmBytes() });
  });

  afterEach(() => {
    isTauriMock.mockReturnValue(false);
    invokeMock.mockReset();
    vi.unstubAllGlobals();
  });

  it('crea un’identità browser sigillando la chiave condivisa in AES-GCM e assegnando deviceId univoco', async () => {
    // Given / When
    const created = (await createIdentity('alice')) as BrowserIdentity;

    // Then
    expect(created.provider).toBe('browser');
    expect(created.deviceId).toBeDefined();
    expect(created.deviceId).not.toBe('primary');
    expect(created.label).toBeDefined();
    expect(created.identityNickname).toBe('alice');
    expect(canExportIdentityKey(created)).toBe(true);

    const pkcs8 = await unsealIdentityPkcs8(created);
    expect(pkcs8.length).toBeGreaterThan(32);
    const reimported = await crypto.subtle.importKey(
      'pkcs8',
      new Uint8Array(pkcs8).buffer,
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['sign'],
    );
    expect(reimported.type).toBe('private');
  });

  it('trasferisce l’identità condivisa via key_bundle v2 su un secondo nodo paritario e rifiuta tacitusId falsificati', async () => {
    // Given: dispositivo A esistente e dispositivo B in attesa di accoppiamento
    const aliceA = (await createIdentity('alice')) as BrowserIdentity;
    const pairingB = await createPendingDevicePairing(
      aliceA.tacitusId,
      'Tablet',
    );
    const pkcs8A = await unsealIdentityPkcs8(aliceA);

    // When: A cifra il key_bundle e B lo decifra ricostruendo un'identità paritaria
    const bundleJson = await encryptPairingKeyBundle({
      tacitusId: aliceA.tacitusId,
      identityNickname: aliceA.identityNickname ?? aliceA.nickname,
      nickname: 'alice_nuovo',
      identityPkcs8: pkcs8A,
      deviceId: pairingB.deviceId,
      peerEphPublicKeyB64: toBase64Url(pairingB.ephPublicKey),
    });
    const opened = await decryptPairingKeyBundle({
      ephPrivateKey: pairingB.ephPrivateKey,
      tacitusId: pairingB.tacitusId,
      deviceId: pairingB.deviceId,
      keyBundleJson: bundleJson,
    });
    const aliceB = await createSymmetricIdentityFromKeyBundle({
      pkcs8: opened.identityPkcs8,
      tacitusId: opened.tacitusId,
      identityNickname: opened.identityNickname,
      nickname: opened.nickname,
      deviceId: pairingB.deviceId,
      label: pairingB.label,
    });

    // Then: B possiede identità simmetrica indipendente, stessa chiave pubblica/ID, diverso deviceId, esportabile
    expect(aliceB.tacitusId).toBe(aliceA.tacitusId);
    expect(aliceB.publicKey).toEqual(aliceA.publicKey);
    expect(aliceB.deviceId).toBe(pairingB.deviceId);
    expect(aliceB.label).toBe('Tablet');
    expect(aliceB.identityNickname).toBe('alice');
    expect(aliceB.nickname).toBe('alice_nuovo');
    expect(canExportIdentityKey(aliceB)).toBe(true);
    expect(
      parseTacitusId(
        new IdentityDocument(
          identityDocument(aliceB).nickname,
          aliceB.publicKey,
        ).id,
      ),
    ).toBe(aliceA.tacitusId);
    const authSig = await authenticationSignature(
      aliceB,
      toBase64Url(new Uint8Array(32).fill(5)),
    );
    expect(authSig.length).toBe(64);

    // And: zero-trust rifiuta tacitusId non corrispondente alla chiave nel key_bundle
    const wrongId = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');
    await expect(
      createSymmetricIdentityFromKeyBundle({
        pkcs8: opened.identityPkcs8,
        tacitusId: wrongId,
        identityNickname: opened.identityNickname,
        nickname: 'Mallory',
        deviceId: pairingB.deviceId,
        label: 'Browser',
      }),
    ).rejects.toThrow();
  });

  it('normalizza i metadati di un’identità legacy sostituendo primary ma mantenendo canExportIdentityKey false', () => {
    // Given
    const legacy = {
      provider: 'browser' as const,
      nickname: 'legacy_alice',
      tacitusId: parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC'),
      deviceId: 'primary',
      publicKey: new Uint8Array(65).fill(4),
      privateKey: {} as CryptoKey,
      storageKey: {} as CryptoKey,
    } satisfies BrowserIdentity;

    // When
    const { identity, changed } = ensureIdentityDeviceMetadata(legacy);

    // Then
    expect(changed).toBe(true);
    expect(identity.deviceId).toBeDefined();
    expect(identity.deviceId).not.toBe('primary');
    expect(identity.label).toBeDefined();
    expect(identity.identityNickname).toBe('legacy_alice');
    expect(canExportIdentityKey(identity)).toBe(false);
  });

  it('firma nicknameUpdatePayload per browser simmetrico, browser legacy e nativo Tauri verificabile via WASM', async () => {
    // Given: identità browser simmetrica
    const alice = (await createIdentity('alice_orig')) as BrowserIdentity;

    // When
    const signature = await signNicknameUpdate(alice, '  Alice_Nuova ', 1_234);

    // Then: verifica WASM conferma il nickname normalizzato e identityDocument mantiene identityNickname
    expect(
      verifyNicknameUpdate(
        alice.tacitusId,
        'alice_nuova',
        1_234n,
        alice.publicKey,
        signature,
      ),
    ).toBe('alice_nuova');
    const doc = identityDocument({ ...alice, nickname: 'alice_nuova' });
    expect(doc.nickname).toBe('alice_orig');
    expect(parseTacitusId(doc.id)).toBe(alice.tacitusId);
    doc.free();

    // Given: identità browser legacy (senza sealedIdentityKey)
    const legacy: BrowserIdentity = {
      provider: 'browser',
      nickname: 'alice_nuova',
      identityNickname: 'alice_orig',
      tacitusId: alice.tacitusId,
      publicKey: alice.publicKey,
      privateKey: alice.privateKey,
      storageKey: alice.storageKey,
    };
    const legacySig = await signNicknameUpdate(legacy, 'legacy_2', 1_235);
    expect(
      verifyNicknameUpdate(
        legacy.tacitusId,
        'legacy_2',
        1_235n,
        legacy.publicKey,
        legacySig,
      ),
    ).toBe('legacy_2');

    // Given: identità nativa Tauri
    isTauriMock.mockReturnValue(true);
    invokeMock.mockImplementation(
      async (command: string, args: { payload: { value: string } }) => {
        if (command === 'plugin:identity|sign') {
          const payloadBytes = fromBase64Url(args.payload.value);
          const sigBytes = new Uint8Array(
            await crypto.subtle.sign(
              { name: 'ECDSA', hash: 'SHA-256' },
              alice.privateKey,
              new Uint8Array(payloadBytes),
            ),
          );
          return { value: toBase64Url(sigBytes) };
        }
        throw new Error(`Unexpected command ${command}`);
      },
    );
    const nativeId: NativeIdentity = {
      provider: 'native',
      nickname: 'alice_orig',
      identityNickname: 'alice_orig',
      tacitusId: alice.tacitusId,
      deviceId: 'dev_nat1',
      label: 'Android',
      publicKey: alice.publicKey,
    };
    const nativeSig = await signNicknameUpdate(nativeId, 'Alice_Mob', 2_000);
    expect(
      verifyNicknameUpdate(
        nativeId.tacitusId,
        'alice_mob',
        2_000n,
        nativeId.publicKey,
        nativeSig,
      ),
    ).toBe('alice_mob');
  });

  it('updateStoredIdentityNickname aggiorna solo nickname in IndexedDB senza toccare chiavi o chiamare get_or_create', async () => {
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
    expect(invokeMock).not.toHaveBeenCalled();
  });
});
