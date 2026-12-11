import { act, cleanup, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { Provider } from 'react-redux';
import { afterEach, describe, expect, it } from 'vitest';
import { parseTacitusId } from '../../../domain/tacitusId';
import {
  dispositivoLocaleImpostato,
  operazioneSyncLocaleAccodata,
} from '../../store/dispositiviSlice';
import { createTestStore } from '../../store/store';
import { useDispositivi } from '../useDispositivi';

const BOB_ID = parseTacitusId('3G3DX-6P175-0PJ6E-Q37T0-Q94YJC');

describe('useDispositivi hook', () => {
  afterEach(() => {
    cleanup();
  });

  it('non ri-renderizza quando cambiano soltanto logSync, vettoreSync o hlc', () => {
    // Given
    const store = createTestStore();
    store.dispatch(dispositivoLocaleImpostato('dev_a1'));
    const wrapper = ({ children }: { children: ReactNode }) => (
      <Provider store={store}>{children}</Provider>
    );
    let renderCount = 0;
    const { result } = renderHook(
      () => {
        renderCount += 1;
        return useDispositivi();
      },
      { wrapper },
    );
    const initialRenders = renderCount;

    // When: vengono accodate operazioni nel log CRDT (aggiornando logSync, vettoreSync, hlc)
    act(() => {
      for (let i = 1; i <= 5; i += 1) {
        store.dispatch(
          operazioneSyncLocaleAccodata({
            op: {
              kind: 'lettura.avanza',
              scopeKind: 'contatto',
              scopeId: BOB_ID,
              lettoFinoA: 1_000 + i,
            },
            nowMs: 1_000 + i,
          }),
        );
      }
    });

    // Then: nessun re-render superfluo
    expect(renderCount).toBe(initialRenders);
    expect(result.current.deviceIdLocale).toBe('dev_a1');
  });
});
