import { act, cleanup, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { Provider } from 'react-redux';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { parseTacitusId } from '../../../domain/tacitusId';
import { creaCodiceAccoppiamento } from '../../../infrastructure/devices/pairingUri';
import { fromBase64Url } from '../../../infrastructure/encoding/base64Url';
import {
  memorizzaIdentitaLocale,
  rimuoviIdentitaLocale,
} from '../../../infrastructure/identity/identitaLocaleCorrente';
import {
  createIdentity,
  createPendingDevicePairing,
  createSymmetricIdentityFromKeyBundle,
} from '../../../infrastructure/identity/identityProvider';
import { initProtocolForTest } from '../../../infrastructure/protocol/initProtocolForTest';
import {
  DeviceAuthProof,
  verifyDeviceCertificate,
} from '../../../infrastructure/protocol/protocolAdapter';
import {
  registraRelay,
  rimuoviRelay,
} from '../../../infrastructure/relay/relayAttivo';
import type {
  AutorizzaDispositivoPayload,
  RelayCommands,
} from '../../../infrastructure/relay/relayConnection';
import { decryptPairingKeyBundle } from '../../../infrastructure/security/deviceSyncCrypto';
import {
  dispositivoLocaleImpostato,
  operazioneSyncLocaleAccodata,
} from '../../store/dispositiviSlice';
import { identitaLocaleDisponibile } from '../../store/identitaLocaleSlice';
import { createTestStore } from '../../store/store';
import { useDispositivi } from '../useDispositivi';

const BOB_ID = parseTacitusId('3G3DX-6P175-0PJ6E-Q37T0-Q94YJC');

describe('useDispositivi hook', () => {
  let activeRelay: RelayCommands | undefined;

  beforeAll(() => {
    initProtocolForTest();
  });

  afterEach(() => {
    cleanup();
    if (activeRelay) {
      rimuoviRelay(activeRelay);
      activeRelay = undefined;
    }
    rimuoviIdentitaLocale();
  });

  it('non ri-renderizza quando cambiano soltanto logSync, vettoreSync o hlc', () => {
    // Given
    const store = createTestStore();
    store.dispatch(dispositivoLocaleImpostato('dev_a1'));
    const wrapper = ({ children }: { children: ReactNode }) => (
      <Provider store={store}>{children}</Provider>
    );
    let renderCount = 0;
    const { result } = renderHook(
      () => {
        renderCount += 1;
        return useDispositivi();
      },
      { wrapper },
    );
    const initialRenders = renderCount;

    // When: vengono accodate operazioni nel log CRDT (aggiornando logSync, vettoreSync, hlc)
    act(() => {
      for (let i = 1; i <= 5; i += 1) {
        store.dispatch(
          operazioneSyncLocaleAccodata({
            op: {
              kind: 'lettura.avanza',
              scopeKind: 'contatto',
              scopeId: BOB_ID,
              lettoFinoA: 1_000 + i,
            },
            nowMs: 1_000 + i,
          }),
        );
      }
    });

    // Then: nessun re-render superfluo
    expect(renderCount).toBe(initialRenders);
    expect(result.current.deviceIdLocale).toBe('dev_a1');
  });

  it('completa il pairing PQ commitment-gated (tacitus-pair://v3) e rifiuta bundle manomessi con commitment non corrispondente', async () => {
    // Given: dispositivo A con identità Suite 0x05 e dispositivo B in attesa di accoppiamento PQ
    const aliceA = await createIdentity('alice_pq');
    const pairingB = await createPendingDevicePairing(
      aliceA.tacitusId,
      'Tablet',
    );
    const qrCode = creaCodiceAccoppiamento({
      v: 3,
      tacitusId: pairingB.tacitusId,
      deviceId: pairingB.deviceId,
      label: pairingB.label,
      commitment: pairingB.commitment,
    });
    const autorizzaMock =
      vi.fn<(payload: AutorizzaDispositivoPayload) => void>();
    const recuperaMock = vi.fn(async () => ({
      deviceId: pairingB.deviceId,
      bundle: pairingB.prekeyBundleJson,
      commitment: pairingB.commitment,
      expiresAt: 1_740_000_600,
    }));
    activeRelay = {
      autorizzaDispositivo: autorizzaMock,
      recuperaPrekeyPairing: recuperaMock,
    } as unknown as RelayCommands;
    registraRelay(activeRelay);
    memorizzaIdentitaLocale(aliceA);

    const store = createTestStore();
    store.dispatch(
      identitaLocaleDisponibile({
        nickname: aliceA.nickname,
        tacitusId: aliceA.tacitusId,
        appLockAttivo: false,
      }),
    );
    const wrapper = ({ children }: { children: ReactNode }) => (
      <Provider store={store}>{children}</Provider>
    );
    const { result } = renderHook(() => useDispositivi(), { wrapper });

    // When: A autorizza il codice tacitus-pair://v3
    await act(async () => {
      await result.current.autorizzaDispositivoDaCodice(qrCode);
    });

    // Then: A ha recuperato il prekey bundle, verificato il commitment, firmato il certificato Suite 0x05 e sigillato keyBundle PQ
    expect(recuperaMock).toHaveBeenCalledWith(pairingB.deviceId);
    expect(autorizzaMock).toHaveBeenCalledTimes(1);
    const authPayload = autorizzaMock.mock.calls[0][0];
    const validProof = DeviceAuthProof.direct(
      fromBase64Url(authPayload.signature),
    );
    try {
      expect(() =>
        verifyDeviceCertificate(
          aliceA.tacitusId,
          aliceA.publicKey,
          authPayload.deviceId,
          fromBase64Url(authPayload.devicePublicKey),
          authPayload.label,
          BigInt(authPayload.epoch),
          validProof,
        ),
      ).not.toThrow();
    } finally {
      validProof.free();
    }
    const tamperedSigBytes = fromBase64Url(authPayload.signature);
    tamperedSigBytes[10] ^= 0xff;
    const tamperedProof = DeviceAuthProof.direct(tamperedSigBytes);
    try {
      expect(() =>
        verifyDeviceCertificate(
          aliceA.tacitusId,
          aliceA.publicKey,
          authPayload.deviceId,
          fromBase64Url(authPayload.devicePublicKey),
          authPayload.label,
          BigInt(authPayload.epoch),
          tamperedProof,
        ),
      ).toThrow();
    } finally {
      tamperedProof.free();
    }
    const opened = decryptPairingKeyBundle({
      ephKemSkB64: pairingB.ephKemSkB64,
      tacitusId: pairingB.tacitusId,
      deviceId: pairingB.deviceId,
      keyBundleJson: authPayload.keyBundle!,
    });
    const aliceB = await createSymmetricIdentityFromKeyBundle({
      pkcs8: opened.identityPkcs8,
      mldsa65Seed: opened.identityMldsa65Seed,
      tacitusId: opened.tacitusId,
      identityNickname: opened.identityNickname,
      nickname: opened.nickname,
      deviceId: pairingB.deviceId,
      label: pairingB.label,
    });
    expect(aliceB.publicKey).toEqual(aliceA.publicKey);
    expect(aliceB.tacitusId).toBe(aliceA.tacitusId);

    // When: il relay restituisce un bundle manomesso (MITM) il cui SHA-256 non corrisponde al commitment del QR
    autorizzaMock.mockClear();
    recuperaMock.mockResolvedValueOnce({
      deviceId: pairingB.deviceId,
      bundle: pairingB.prekeyBundleJson.replace('Tablet', 'EvilDev'),
      commitment: pairingB.commitment,
      expiresAt: 1_740_000_600,
    });

    // Then: autorizzaDispositivoDaCodice rifiuta immediatamente senza inviare device.authorize
    await expect(
      result.current.autorizzaDispositivoDaCodice(qrCode),
    ).rejects.toThrow('impronta non corrispondente');
    expect(autorizzaMock).not.toHaveBeenCalled();
  });
});
