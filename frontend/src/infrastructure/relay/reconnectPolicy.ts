const DEFAULT_BASE_DELAY_MS = 1_000;
const DEFAULT_BACKOFF_FACTOR = 2;
const DEFAULT_MAX_DELAY_MS = 30_000;
const DEFAULT_JITTER_RATIO = 0.25;
const DEFAULT_FAILURES_FOR_ERROR = 3;

export type ReconnectBackoffOptions = {
  baseDelayMs?: number;
  factor?: number;
  maxDelayMs?: number;
  jitterRatio?: number;
  failuresForError?: number;
  random?: () => number;
};

export type ReconnectBackoffPolicy = {
  nextDelayMs: () => number;
  recordFailure: (canReportError: boolean) => boolean;
  reset: () => void;
  resetAttempts: () => void;
  getAttempt: () => number;
  getConsecutiveFailures: () => number;
};

export const computeReconnectDelayMs = (
  attempt: number,
  random: () => number,
  options?: Pick<
    ReconnectBackoffOptions,
    'baseDelayMs' | 'factor' | 'maxDelayMs' | 'jitterRatio'
  >,
): number => {
  const baseDelayMs = options?.baseDelayMs ?? DEFAULT_BASE_DELAY_MS;
  const factor = options?.factor ?? DEFAULT_BACKOFF_FACTOR;
  const maxDelayMs = options?.maxDelayMs ?? DEFAULT_MAX_DELAY_MS;
  const jitterRatio = options?.jitterRatio ?? DEFAULT_JITTER_RATIO;
  const base = Math.min(
    maxDelayMs,
    baseDelayMs * factor ** Math.max(0, attempt),
  );
  const jittered = base * (1 + (random() * 2 - 1) * jitterRatio);
  return Math.round(Math.min(maxDelayMs, Math.max(0, jittered)));
};

export const createReconnectBackoffPolicy = (
  options?: ReconnectBackoffOptions,
): ReconnectBackoffPolicy => {
  const random = options?.random ?? Math.random;
  const failuresForError =
    options?.failuresForError ?? DEFAULT_FAILURES_FOR_ERROR;
  let attempt = 0;
  let consecutiveFailures = 0;
  let reportedError = false;

  return {
    nextDelayMs: () => {
      const delay = computeReconnectDelayMs(attempt, random, options);
      attempt += 1;
      return delay;
    },
    recordFailure: (canReportError: boolean) => {
      consecutiveFailures += 1;
      if (
        consecutiveFailures >= failuresForError &&
        !reportedError &&
        canReportError
      ) {
        reportedError = true;
        return true;
      }
      return false;
    },
    reset: () => {
      attempt = 0;
      consecutiveFailures = 0;
      reportedError = false;
    },
    resetAttempts: () => {
      attempt = 0;
    },
    getAttempt: () => attempt,
    getConsecutiveFailures: () => consecutiveFailures,
  };
};
