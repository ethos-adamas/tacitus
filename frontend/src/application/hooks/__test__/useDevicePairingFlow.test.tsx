import type { ReactNode } from 'react';
import { act, renderHook } from '@testing-library/react';
import { Provider } from 'react-redux';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseTacitusId } from '../../../domain/tacitusId';
import type {
  BrowserIdentity,
  PendingDevicePairing,
} from '../../../infrastructure/identity/identityProvider';
import type {
  LinkedDeviceAuthProbe,
  PublishedPairingPrekey,
} from '../../../infrastructure/relay/relayConnection';
import { createTestStore } from '../../store/store';
import { useDevicePairingFlow } from '../useDevicePairingFlow';

const { createPairingMock, publishMock, probeMock } = vi.hoisted(() => ({
  createPairingMock:
    vi.fn<
      (targetId: string, label?: string) => Promise<PendingDevicePairing>
    >(),
  publishMock:
    vi.fn<(pairing: PendingDevicePairing) => Promise<PublishedPairingPrekey>>(),
  probeMock:
    vi.fn<(pairing: PendingDevicePairing) => Promise<LinkedDeviceAuthProbe>>(),
}));

vi.mock('../../../infrastructure/identity/identityProvider', async () => {
  const actual = await vi.importActual<
    typeof import('../../../infrastructure/identity/identityProvider')
  >('../../../infrastructure/identity/identityProvider');
  return {
    ...actual,
    createPendingDevicePairing: createPairingMock,
  };
});

vi.mock('../../../infrastructure/relay/relayConnection', async () => {
  const actual = await vi.importActual<
    typeof import('../../../infrastructure/relay/relayConnection')
  >('../../../infrastructure/relay/relayConnection');
  return {
    ...actual,
    publishPairingPrekeyBundle: publishMock,
    probeLinkedDeviceAuthorization: probeMock,
  };
});

const ALICE_ID = parseTacitusId('1A1CW-5N064-ZNH5D-P26S0-P83XHB');
const BOB_ID = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');
const SAMPLE_COMMITMENT =
  '831d24a08fa6a9f5c8cc93f3225f74f3030c63a3bdcec03db31ecee85489541b';

const makePendingPairing = (): PendingDevicePairing => ({
  tacitusId: BOB_ID,
  deviceId: '01234-56789-ABCDE-FGHJK-MNPQR0',
  label: 'Laptop',
  devicePublicKey: new Uint8Array([5, 1, 2, 3]),
  devicePrivateKey: {} as CryptoKey,
  deviceMldsa65SeedB64: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
  ephKemEkB64: 'BQAAAA',
  ephKemSkB64: 'AAAAAA',
  prekeyBundleJson: '{"v":3}',
  commitment: SAMPLE_COMMITMENT,
});

const makeWrapper = () => {
  const store = createTestStore();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <Provider store={store}>{children}</Provider>
  );
  return { store, wrapper };
};

describe('useDevicePairingFlow', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    createPairingMock.mockResolvedValue(makePendingPairing());
    publishMock.mockResolvedValue({
      commitment: SAMPLE_COMMITMENT,
      expiresAt: 1_740_000_600,
    });
    probeMock.mockResolvedValue({
      authorized: false,
      reason: 'In attesa di approvazione.',
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it('rifiuta Tacitus ID non validi o coincidenti con quello corrente', async () => {
    // Given
    const { wrapper } = makeWrapper();
    const { result } = renderHook(
      () =>
        useDevicePairingFlow({
          currentTacitusId: ALICE_ID,
          invalidTargetError: 'ID non valido',
          sameIdError: 'Stesso ID',
          generatedStatus: 'Codice pronto',
          generateFailureError: 'Errore generazione',
          probeFailureError: 'Errore verifica',
          copySuccessMessage: 'Copiato',
          onAuthorized: vi.fn(async () => undefined),
        }),
      { wrapper },
    );

    // When: inserisce un ID malformato
    await act(async () => {
      await result.current.generate('non-valido', 'Laptop');
    });

    // Then
    expect(result.current.error).toBe('ID non valido');
    expect(result.current.pairingCode).toBeUndefined();

    // When: inserisce il proprio ID corrente
    await act(async () => {
      await result.current.generate(ALICE_ID, 'Laptop');
    });

    // Then
    expect(result.current.error).toBe('Stesso ID');
    expect(createPairingMock).not.toHaveBeenCalled();
  });

  it('esegue il polling ogni 2.5s ma salta le richieste sovrapposte mentre un probe è ancora in volo', async () => {
    // Given: un probe che resta sospeso fino a risoluzione esplicita
    let resolveProbe: ((value: LinkedDeviceAuthProbe) => void) | undefined;
    probeMock.mockImplementation(
      () =>
        new Promise<LinkedDeviceAuthProbe>(resolve => {
          resolveProbe = resolve;
        }),
    );
    const onAuthorized = vi.fn(async () => undefined);
    const { wrapper } = makeWrapper();
    const { result } = renderHook(
      () =>
        useDevicePairingFlow({
          invalidTargetError: 'ID non valido',
          generatedStatus: 'Codice pronto',
          generateFailureError: 'Errore generazione',
          probeFailureError: 'Errore verifica',
          copySuccessMessage: 'Copiato',
          onAuthorized,
        }),
      { wrapper },
    );

    await act(async () => {
      await result.current.generate(BOB_ID, 'Laptop');
    });
    expect(publishMock).toHaveBeenCalledTimes(1);
    expect(result.current.pairingCode).toContain('tacitus-pair://v3/');

    // When: scattano 3 intervalli di polling da 2.5s mentre il primo probe è ancora in volo
    await act(async () => {
      vi.advanceTimersByTime(2_500);
      vi.advanceTimersByTime(2_500);
      vi.advanceTimersByTime(2_500);
    });

    // Then: solo 1 chiamata in volo è stata avviata (in-flight guard attivo)
    expect(probeMock).toHaveBeenCalledTimes(1);

    // When: il probe in volo termina come non autorizzato e scatta un nuovo tick
    await act(async () => {
      resolveProbe?.({ authorized: false, reason: 'In attesa.' });
      await Promise.resolve();
    });
    await act(async () => {
      vi.advanceTimersByTime(2_500);
    });

    // Then: ora parte la seconda verifica
    expect(probeMock).toHaveBeenCalledTimes(2);

    // When: il secondo probe autorizza il dispositivo
    const identity = {
      tacitusId: BOB_ID,
      nickname: 'bob',
    } as BrowserIdentity;
    await act(async () => {
      resolveProbe?.({ authorized: true, identity });
      await Promise.resolve();
    });

    // Then: invoca onAuthorized e azzera il codice pendente
    expect(onAuthorized).toHaveBeenCalledWith(identity);
    expect(result.current.pairingCode).toBeUndefined();
  });

  it('mostra il motivo di attesa su verifica manuale checkNow e consente reset', async () => {
    // Given
    const { wrapper } = makeWrapper();
    const { result } = renderHook(
      () =>
        useDevicePairingFlow({
          invalidTargetError: 'ID non valido',
          generatedStatus: 'Codice pronto',
          generateFailureError: 'Errore generazione',
          probeFailureError: 'Errore verifica',
          copySuccessMessage: 'Copiato',
          onAuthorized: vi.fn(async () => undefined),
        }),
      { wrapper },
    );

    await act(async () => {
      await result.current.generate(BOB_ID, 'Tablet');
    });

    // When: verifica manuale
    await act(async () => {
      result.current.checkNow();
      await Promise.resolve();
    });

    // Then
    expect(result.current.status).toBe('In attesa di approvazione.');

    // When: reset
    act(() => {
      result.current.reset();
    });

    // Then
    expect(result.current.pairingCode).toBeUndefined();
    expect(result.current.status).toBeUndefined();
  });
});
