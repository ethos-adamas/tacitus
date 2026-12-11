import { describe, expect, it } from 'vitest';
import { createSerialKeyedQueue } from '../serialKeyedQueue';

describe('serialKeyedQueue', () => {
  it('esegue in ordine strettamente seriale i task della stessa chiave e in parallelo chiavi distinte', async () => {
    // Given
    const queue = createSerialKeyedQueue();
    const events: string[] = [];
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>(resolve => {
      releaseFirst = resolve;
    });

    // When
    const p1 = queue.enqueue('peer-a', async () => {
      events.push('a1:start');
      await firstGate;
      events.push('a1:end');
    });
    const p2 = queue.enqueue('peer-a', async () => {
      events.push('a2:start');
      events.push('a2:end');
    });
    const pOther = queue.enqueue('peer-b', async () => {
      events.push('b1:run');
    });

    await pOther;
    expect(queue.hasPending('peer-a')).toBe(true);
    expect(events).toEqual(['a1:start', 'b1:run']);

    releaseFirst();
    await Promise.all([p1, p2]);

    // Then
    expect(events).toEqual([
      'a1:start',
      'b1:run',
      'a1:end',
      'a2:start',
      'a2:end',
    ]);
    expect(queue.hasPending('peer-a')).toBe(false);
    expect(queue.hasPending('peer-b')).toBe(false);
  });

  it('isola gli errori di un task permettendo ai task successivi della stessa chiave di proseguire', async () => {
    // Given
    const queue = createSerialKeyedQueue();
    const ran: string[] = [];

    // When
    const failing = queue.enqueue('peer-a', async () => {
      ran.push('fail');
      throw new Error('boom');
    });
    const succeeding = queue.enqueue('peer-a', async () => {
      ran.push('ok');
      return 42;
    });

    // Then
    await expect(failing).rejects.toThrow('boom');
    await expect(succeeding).resolves.toBe(42);
    expect(ran).toEqual(['fail', 'ok']);
    expect(queue.hasPending('peer-a')).toBe(false);
  });

  it('supporta clear() senza interferire con i task enqueued successivamente', async () => {
    // Given
    const queue = createSerialKeyedQueue();
    let release!: () => void;
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    const oldTask = queue.enqueue('peer-a', async () => {
      await gate;
    });
    expect(queue.hasPending('peer-a')).toBe(true);

    // When
    queue.clear();
    expect(queue.hasPending('peer-a')).toBe(false);

    let releaseNew!: () => void;
    const newGate = new Promise<void>(resolve => {
      releaseNew = resolve;
    });
    const newTask = queue.enqueue('peer-a', async () => {
      await newGate;
    });
    release();
    await oldTask;

    // Then: il completamento del vecchio task non rimuove la coda del nuovo task
    expect(queue.hasPending('peer-a')).toBe(true);
    releaseNew();
    await newTask;
    expect(queue.hasPending('peer-a')).toBe(false);
  });
});
