import type { TacitusId } from '../../domain/tacitusId';
import { solveContactRequestPow } from './protocolAdapter';

export type PowWorkerRequest = {
  id: number;
  fromId: TacitusId;
  toId: TacitusId;
};

export type PowWorkerResponse =
  { id: number; nonce: number } | { id: number; error: string };

type PendingPowRequest = {
  fromId: TacitusId;
  toId: TacitusId;
  resolve: (nonce: number) => void;
  reject: (reason: unknown) => void;
};

let workerInstance: Worker | undefined;
let nextRequestId = 1;
const pendingRequests = new Map<number, PendingPowRequest>();

const resolveWithSyncFallback = (request: PendingPowRequest): void => {
  try {
    request.resolve(solveContactRequestPow(request.fromId, request.toId));
  } catch (reason) {
    request.reject(reason);
  }
};

const teardownWorker = (): void => {
  const current = workerInstance;
  workerInstance = undefined;
  if (!current) return;
  current.removeEventListener('message', handleWorkerMessage);
  current.removeEventListener('error', handleWorkerFailure);
  current.removeEventListener('messageerror', handleWorkerFailure);
  try {
    current.terminate();
  } catch {
    // Ignore terminate errors on already-disposed workers.
  }
};

const handleWorkerMessage = (event: Event): void => {
  const data = (event as MessageEvent<unknown>).data;
  if (typeof data !== 'object' || data === null) return;
  const record = data as Record<string, unknown>;
  if (typeof record.id !== 'number') return;
  const pending = pendingRequests.get(record.id);
  if (!pending) return;
  pendingRequests.delete(record.id);
  if (typeof record.nonce === 'number' && Number.isFinite(record.nonce)) {
    pending.resolve(record.nonce);
    return;
  }
  resolveWithSyncFallback(pending);
};

const handleWorkerFailure = (event: Event): void => {
  if (typeof event.preventDefault === 'function') {
    event.preventDefault();
  }
  teardownWorker();
  const inFlight = [...pendingRequests.values()];
  pendingRequests.clear();
  for (const request of inFlight) {
    resolveWithSyncFallback(request);
  }
};

const getOrCreateWorker = (): Worker | undefined => {
  if (workerInstance) return workerInstance;
  if (typeof Worker === 'undefined') return undefined;
  try {
    const worker = new Worker(new URL('./powWorker.ts', import.meta.url), {
      type: 'module',
    });
    worker.addEventListener('message', handleWorkerMessage);
    worker.addEventListener('error', handleWorkerFailure);
    worker.addEventListener('messageerror', handleWorkerFailure);
    workerInstance = worker;
    return worker;
  } catch {
    return undefined;
  }
};

export const solveContactRequestPowAsync = (
  fromId: TacitusId,
  toId: TacitusId,
): Promise<number> => {
  const worker = getOrCreateWorker();
  if (!worker) {
    try {
      return Promise.resolve(solveContactRequestPow(fromId, toId));
    } catch (reason) {
      return Promise.reject(reason);
    }
  }
  return new Promise<number>((resolve, reject) => {
    const id = nextRequestId;
    nextRequestId += 1;
    const pending: PendingPowRequest = { fromId, toId, resolve, reject };
    pendingRequests.set(id, pending);
    try {
      const message: PowWorkerRequest = { id, fromId, toId };
      worker.postMessage(message);
    } catch {
      pendingRequests.delete(id);
      teardownWorker();
      resolveWithSyncFallback(pending);
    }
  });
};

export const terminatePowWorkerForTest = (): void => {
  teardownWorker();
  pendingRequests.clear();
  nextRequestId = 1;
};
