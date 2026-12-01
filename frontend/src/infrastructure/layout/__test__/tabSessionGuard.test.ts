import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseTacitusId } from '../../../domain/tacitusId';
import { startTabSessionGuard } from '../tabSessionGuard';

const ID_ALICE = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');
const ID_BOB = parseTacitusId('3H3EY-7Q286-1QK7F-R48V1-R05ZKD');

class FakeBroadcastChannel {
  static instances = new Set<FakeBroadcastChannel>();
  onmessage: ((event: MessageEvent) => void) | null = null;
  readonly name: string;

  constructor(name: string) {
    this.name = name;
    FakeBroadcastChannel.instances.add(this);
  }

  postMessage(data: unknown) {
    for (const peer of FakeBroadcastChannel.instances) {
      if (peer !== this && peer.name === this.name) {
        peer.onmessage?.({ data } as MessageEvent);
      }
    }
  }

  close() {
    FakeBroadcastChannel.instances.delete(this);
  }
}

afterEach(() => {
  FakeBroadcastChannel.instances.clear();
  vi.unstubAllGlobals();
});

describe('tabSessionGuard', () => {
  it('rileva immediatamente l apertura di una seconda scheda sullo stesso Tacitus ID e disconnette la prima', () => {
    // Given
    vi.stubGlobal('BroadcastChannel', FakeBroadcastChannel);
    const firstSuperseded = vi.fn();
    const secondSuperseded = vi.fn();
    const stopFirst = startTabSessionGuard({
      tacitusId: ID_ALICE,
      onSuperseded: firstSuperseded,
    });

    // When: una seconda scheda apre la stessa identità
    const stopSecond = startTabSessionGuard({
      tacitusId: ID_ALICE,
      onSuperseded: secondSuperseded,
    });

    // Then: la prima scheda viene notificata una sola volta e la seconda resta attiva
    expect(firstSuperseded).toHaveBeenCalledTimes(1);
    expect(secondSuperseded).not.toHaveBeenCalled();

    stopFirst();
    stopSecond();
  });

  it('ignora schede con Tacitus ID diverso e supporta il fallback via storage event', () => {
    // Given: ambiente senza BroadcastChannel
    vi.stubGlobal('BroadcastChannel', undefined);
    const onSuperseded = vi.fn();
    const stop = startTabSessionGuard({
      tacitusId: ID_ALICE,
      onSuperseded,
    });

    // When: arriva uno storage event di un altro Tacitus ID
    window.dispatchEvent(
      new StorageEvent('storage', {
        key: 'tacitus.active-tab.v1',
        newValue: JSON.stringify({
          type: 'claim',
          tabId: 'other-tab-bob',
          tacitusId: ID_BOB,
          claimedAt: Date.now(),
        }),
      }),
    );
    expect(onSuperseded).not.toHaveBeenCalled();

    // When: arriva uno storage event dallo stesso Tacitus ID da un'altra scheda
    window.dispatchEvent(
      new StorageEvent('storage', {
        key: 'tacitus.active-tab.v1',
        newValue: JSON.stringify({
          type: 'claim',
          tabId: 'other-tab-alice',
          tacitusId: ID_ALICE,
          claimedAt: Date.now(),
        }),
      }),
    );

    // Then
    expect(onSuperseded).toHaveBeenCalledTimes(1);
    stop();
  });
});
