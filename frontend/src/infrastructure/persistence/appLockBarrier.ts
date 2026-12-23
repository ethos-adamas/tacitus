import {
  IDENTITY_STORE,
  idbRead,
  onDatabaseConnectionReset,
  openDatabase,
} from './idbConnection';

export const APP_LOCKED_ERROR_MESSAGE =
  'App bloccata: inserisci il codice di sblocco.';

let knownAppLockEnabled = false;
let rewrapGeneration = 0;
let activeRewrapPromise: Promise<void> | undefined;

onDatabaseConnectionReset(() => {
  knownAppLockEnabled = false;
});

export const isAppLockKnownEnabled = (): boolean => knownAppLockEnabled;

export const setAppLockKnownEnabled = (enabled: boolean): void => {
  knownAppLockEnabled = enabled;
};

export const getRewrapGeneration = (): number => rewrapGeneration;

export const incrementRewrapGeneration = (): number => {
  rewrapGeneration += 1;
  return rewrapGeneration;
};

export const getActiveRewrapPromise = (): Promise<void> | undefined =>
  activeRewrapPromise;

export const setActiveRewrapPromise = (
  promise: Promise<void> | undefined,
): void => {
  activeRewrapPromise = promise;
};

export const awaitActiveRewrap = async (): Promise<void> => {
  await activeRewrapPromise?.catch(() => undefined);
};

export const assertNoAppLockRecordInDb = async (
  database: IDBDatabase,
): Promise<void> => {
  if (knownAppLockEnabled) {
    throw new Error(APP_LOCKED_ERROR_MESSAGE);
  }
  const storedAppLock = await idbRead(database, IDENTITY_STORE, 'app-lock');
  if (storedAppLock !== undefined) {
    knownAppLockEnabled = true;
    throw new Error(APP_LOCKED_ERROR_MESSAGE);
  }
};

export const isAppLockRecordPresentInMainDb = async (): Promise<boolean> => {
  if (knownAppLockEnabled) return true;
  const factory = globalThis.indexedDB;
  if (!factory || typeof factory.open !== 'function') {
    return false;
  }
  const database = await openDatabase();
  const storedAppLock = await idbRead(database, IDENTITY_STORE, 'app-lock');
  if (storedAppLock !== undefined) {
    knownAppLockEnabled = true;
    return true;
  }
  return false;
};
