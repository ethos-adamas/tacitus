export type SerialKeyedQueue = Readonly<{
  enqueue: <T>(key: string, task: () => Promise<T>) => Promise<T>;
  hasPending: (key: string) => boolean;
  clear: () => void;
}>;

export const createSerialKeyedQueue = (): SerialKeyedQueue => {
  const queues = new Map<string, Promise<void>>();

  const enqueue = <T>(key: string, task: () => Promise<T>): Promise<T> => {
    const previous = queues.get(key) ?? Promise.resolve();
    let marker!: Promise<void>;
    const next = previous.then(async () => {
      try {
        return await task();
      } finally {
        if (queues.get(key) === marker) {
          queues.delete(key);
        }
      }
    });
    marker = next.then(
      () => undefined,
      () => undefined,
    );
    queues.set(key, marker);
    return next;
  };

  const hasPending = (key: string): boolean => queues.has(key);

  const clear = (): void => {
    queues.clear();
  };

  return { enqueue, hasPending, clear };
};
