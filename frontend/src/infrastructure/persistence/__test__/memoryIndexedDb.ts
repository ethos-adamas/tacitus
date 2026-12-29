export const createMemoryIndexedDb = () => {
  const stores = new Map<string, Map<IDBValidKey, unknown>>();
  const ensureStore = (name: string) => {
    let map = stores.get(name);
    if (!map) {
      map = new Map();
      stores.set(name, map);
    }
    return map;
  };
  const makeRequest = <T>(executor: () => T): IDBRequest<T> => {
    const req: {
      result?: T;
      error?: DOMException | null;
      onsuccess?: () => void;
      onerror?: () => void;
    } = {};
    queueMicrotask(() => {
      try {
        req.result = executor();
        req.onsuccess?.();
      } catch (err) {
        req.error = err as DOMException;
        req.onerror?.();
      }
    });
    return req as unknown as IDBRequest<T>;
  };

  return {
    stores,
    indexedDB: {
      open: () => {
        const openReq: {
          result?: unknown;
          error?: DOMException | null;
          onupgradeneeded?: () => void;
          onsuccess?: () => void;
          onerror?: () => void;
        } = {};
        const db = {
          objectStoreNames: {
            contains: (name: string) => stores.has(name),
          },
          createObjectStore: (name: string) => {
            ensureStore(name);
          },
          close: () => undefined,
          transaction: (storeNames: string | string[]) => {
            let completeScheduled = false;
            let aborted = false;
            const scheduleComplete = () => {
              if (completeScheduled || aborted) return;
              completeScheduled = true;
              queueMicrotask(() => {
                if (!aborted) tx.oncomplete?.();
              });
            };
            const tx: {
              error?: DOMException | null;
              oncomplete?: () => void;
              onabort?: () => void;
              objectStore: (name: string) => unknown;
            } = {
              objectStore: (name: string) => {
                const map = ensureStore(name);
                return {
                  get: (key: IDBValidKey) => makeRequest(() => map.get(key)),
                  getAllKeys: () => makeRequest(() => [...map.keys()]),
                  put: (value: unknown, key: IDBValidKey) => {
                    map.set(key, value);
                    scheduleComplete();
                  },
                  add: (value: unknown, key: IDBValidKey) => {
                    if (map.has(key)) {
                      aborted = true;
                      tx.error = new DOMException(
                        'Duplicate',
                        'ConstraintError',
                      );
                      queueMicrotask(() => tx.onabort?.());
                      return;
                    }
                    map.set(key, value);
                    scheduleComplete();
                  },
                  delete: (key: IDBValidKey) => {
                    map.delete(key);
                    scheduleComplete();
                  },
                };
              },
            };
            void storeNames;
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
      deleteDatabase: () => {
        const request: { onsuccess?: () => void; onerror?: () => void } = {};
        queueMicrotask(() => request.onsuccess?.());
        return request;
      },
    },
  };
};
