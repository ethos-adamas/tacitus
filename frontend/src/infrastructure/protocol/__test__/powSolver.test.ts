import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { parseTacitusId } from '../../../domain/tacitusId';
import { initProtocolForTest } from '../initProtocolForTest';
import { verifyContactRequestPow } from '../protocolAdapter';
import {
  solveContactRequestPowAsync,
  terminatePowWorkerForTest,
  type PowWorkerRequest,
  type PowWorkerResponse,
} from '../powSolver';

const ALICE_ID = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');
const BOB_ID = parseTacitusId('1A1CW-5N064-ZNH5D-P26S0-P83XHB');
const CHARLIE_ID = parseTacitusId('3H3EY-7Q286-1QK7F-R48V1-R05ZKD');

type FakeWorkerInstance = {
  scriptUrl: URL | string;
  options: WorkerOptions | undefined;
  posted: PowWorkerRequest[];
  terminated: boolean;
  emitMessage: (data: PowWorkerResponse) => void;
  emitError: () => void;
  addEventListener: (type: string, listener: EventListener) => void;
  removeEventListener: (type: string, listener: EventListener) => void;
  postMessage: (message: PowWorkerRequest) => void;
  terminate: () => void;
};

const createFakeWorkerFactory = () => {
  const instances: FakeWorkerInstance[] = [];

  class FakeWorker {
    readonly scriptUrl: URL | string;
    readonly options: WorkerOptions | undefined;
    readonly posted: PowWorkerRequest[] = [];
    terminated = false;
    private readonly listeners = new Map<string, Set<EventListener>>();

    constructor(scriptUrl: URL | string, options?: WorkerOptions) {
      this.scriptUrl = scriptUrl;
      this.options = options;
      instances.push(this);
    }

    addEventListener(type: string, listener: EventListener): void {
      let set = this.listeners.get(type);
      if (!set) {
        set = new Set();
        this.listeners.set(type, set);
      }
      set.add(listener);
    }

    removeEventListener(type: string, listener: EventListener): void {
      this.listeners.get(type)?.delete(listener);
    }

    postMessage(message: PowWorkerRequest): void {
      this.posted.push(message);
    }

    terminate(): void {
      this.terminated = true;
    }

    emitMessage(data: PowWorkerResponse): void {
      const event = { data } as MessageEvent<PowWorkerResponse>;
      for (const listener of this.listeners.get('message') ?? []) {
        listener(event);
      }
    }

    emitError(): void {
      const event = {
        preventDefault: vi.fn(),
      } as unknown as Event;
      for (const listener of this.listeners.get('error') ?? []) {
        listener(event);
      }
    }
  }

  return { FakeWorker, instances };
};

describe('powSolver (Proof-of-Work off-main-thread Web Worker)', () => {
  beforeAll(() => {
    initProtocolForTest();
  });

  afterEach(() => {
    terminatePowWorkerForTest();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('risolve un nonce PoW reale e verificabile tramite fallback sincrono quando Worker non è disponibile', async () => {
    // Given: ambiente senza global Worker (es. jsdom o browser ristretto)
    vi.stubGlobal('Worker', undefined);

    // When
    const nonce = await solveContactRequestPowAsync(ALICE_ID, BOB_ID);

    // Then: il nonce restituito supera verifyContactRequestPow
    expect(typeof nonce).toBe('number');
    expect(Number.isSafeInteger(nonce)).toBe(true);
    expect(verifyContactRequestPow(ALICE_ID, BOB_ID, nonce)).toBe(true);
  });

  it('inoltra richieste { id, fromId, toId } al Web Worker riusandolo in lazy init e correla risposte concorrenti fuori ordine', async () => {
    // Given
    const { FakeWorker, instances } = createFakeWorkerFactory();
    vi.stubGlobal('Worker', FakeWorker);

    // When: avvia due richieste PoW concorrenti e risponde fuori ordine (prima id 2, poi id 1)
    const firstPromise = solveContactRequestPowAsync(ALICE_ID, BOB_ID);
    const secondPromise = solveContactRequestPowAsync(BOB_ID, CHARLIE_ID);

    expect(instances).toHaveLength(1);
    const worker = instances[0];
    expect(worker.options).toEqual({ type: 'module' });
    expect(worker.posted).toEqual([
      { id: 1, fromId: ALICE_ID, toId: BOB_ID },
      { id: 2, fromId: BOB_ID, toId: CHARLIE_ID },
    ]);

    worker.emitMessage({ id: 2, nonce: 9002 });
    worker.emitMessage({ id: 1, nonce: 9001 });

    const [firstNonce, secondNonce] = await Promise.all([
      firstPromise,
      secondPromise,
    ]);

    // Then
    expect(firstNonce).toBe(9001);
    expect(secondNonce).toBe(9002);
  });

  it('esegue fallback trasparente al calcolo sincrono quando il Worker risponde con { id, error }', async () => {
    // Given
    const { FakeWorker, instances } = createFakeWorkerFactory();
    vi.stubGlobal('Worker', FakeWorker);

    // When
    const promise = solveContactRequestPowAsync(ALICE_ID, BOB_ID);
    const worker = instances[0];
    worker.emitMessage({ id: worker.posted[0].id, error: 'WASM init failed' });
    const nonce = await promise;

    // Then
    expect(verifyContactRequestPow(ALICE_ID, BOB_ID, nonce)).toBe(true);
  });

  it('termina il Worker su evento error, completa tutte le richieste in volo via fallback sincrono e ricrea un nuovo Worker alla chiamata successiva', async () => {
    // Given
    const { FakeWorker, instances } = createFakeWorkerFactory();
    vi.stubGlobal('Worker', FakeWorker);

    // When: due richieste in volo e il Worker va in crash con evento error
    const firstPromise = solveContactRequestPowAsync(ALICE_ID, BOB_ID);
    const secondPromise = solveContactRequestPowAsync(BOB_ID, CHARLIE_ID);
    const crashedWorker = instances[0];
    crashedWorker.emitError();

    const [firstNonce, secondNonce] = await Promise.all([
      firstPromise,
      secondPromise,
    ]);

    // Then: Worker terminato e entrambe le richieste risolte con PoW valido via fallback
    expect(crashedWorker.terminated).toBe(true);
    expect(verifyContactRequestPow(ALICE_ID, BOB_ID, firstNonce)).toBe(true);
    expect(verifyContactRequestPow(BOB_ID, CHARLIE_ID, secondNonce)).toBe(true);

    // When: chiamata successiva crea un nuovo Worker funzionante
    const thirdPromise = solveContactRequestPowAsync(ALICE_ID, CHARLIE_ID);
    expect(instances).toHaveLength(2);
    const freshWorker = instances[1];
    expect(freshWorker.terminated).toBe(false);
    freshWorker.emitMessage({ id: freshWorker.posted[0].id, nonce: 4242 });

    // Then
    await expect(thirdPromise).resolves.toBe(4242);
  });

  it('esegue fallback sincrono se il costruttore Worker lancia eccezione (es. CSP restrittiva)', async () => {
    // Given
    let attempts = 0;
    class ThrowingWorker {
      constructor() {
        attempts += 1;
        throw new Error('Blocked by CSP');
      }
    }
    vi.stubGlobal('Worker', ThrowingWorker);

    // When
    const nonce = await solveContactRequestPowAsync(ALICE_ID, BOB_ID);

    // Then
    expect(attempts).toBe(1);
    expect(verifyContactRequestPow(ALICE_ID, BOB_ID, nonce)).toBe(true);
  });
});
