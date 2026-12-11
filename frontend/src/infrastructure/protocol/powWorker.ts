import { initProtocol, solveContactRequestPow } from './protocolAdapter';

type PowWorkerRequestMessage = {
  id: number;
  fromId: string;
  toId: string;
};

type PowWorkerResponseMessage =
  { id: number; nonce: number } | { id: number; error: string };

type PowWorkerGlobalScope = {
  addEventListener: (
    type: 'message',
    listener: (event: MessageEvent<unknown>) => void,
  ) => void;
  postMessage: (message: PowWorkerResponseMessage) => void;
};

const workerScope = globalThis as unknown as PowWorkerGlobalScope;

let protocolInitPromise: Promise<unknown> | undefined;

const ensureProtocolInitialized = (): Promise<unknown> => {
  if (!protocolInitPromise) {
    protocolInitPromise = initProtocol().catch(reason => {
      protocolInitPromise = undefined;
      throw reason;
    });
  }
  return protocolInitPromise;
};

const isPowWorkerRequest = (
  value: unknown,
): value is PowWorkerRequestMessage => {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.id === 'number' &&
    Number.isSafeInteger(candidate.id) &&
    typeof candidate.fromId === 'string' &&
    typeof candidate.toId === 'string'
  );
};

const handleWorkerMessage = (event: MessageEvent<unknown>): void => {
  const request = event.data;
  if (!isPowWorkerRequest(request)) return;
  void (async () => {
    try {
      await ensureProtocolInitialized();
      const nonce = solveContactRequestPow(request.fromId, request.toId);
      workerScope.postMessage({ id: request.id, nonce });
    } catch (reason) {
      const error =
        reason instanceof Error
          ? reason.message
          : 'Calcolo Proof-of-Work non riuscito.';
      workerScope.postMessage({ id: request.id, error });
    }
  })();
};

workerScope.addEventListener('message', handleWorkerMessage);
