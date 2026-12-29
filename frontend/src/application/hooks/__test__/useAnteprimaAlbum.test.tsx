import { act, cleanup, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { Provider } from 'react-redux';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseGroupId } from '../../../domain/gruppi';
import { parseTacitusId } from '../../../domain/tacitusId';
import {
  anteprimaAlbumAggiornata,
  progressoAlbumCambiato,
} from '../../store/albumSlice';
import { createTestStore } from '../../store/store';
import { useAnteprimaAlbum } from '../useAnteprimaAlbum';

const {
  aggiungiFotoMock,
  annullaAnteprimaMock,
  inviaAnteprimaMock,
  leggiFotoAnteprimaMock,
  rimuoviFotoMock,
} = vi.hoisted(() => ({
  aggiungiFotoMock: vi.fn(),
  annullaAnteprimaMock: vi.fn(),
  inviaAnteprimaMock: vi.fn(),
  leggiFotoAnteprimaMock: vi.fn(() => [
    { id: 'f1', src: 'data:image/webp;base64,AAAA' },
  ]),
  rimuoviFotoMock: vi.fn(),
}));

vi.mock('../../album/anteprimeAlbum', () => ({
  aggiungiFoto: aggiungiFotoMock,
  annullaAnteprima: annullaAnteprimaMock,
  inviaAnteprima: inviaAnteprimaMock,
  leggiFotoAnteprima: leggiFotoAnteprimaMock,
  registerAnteprimeAlbum: vi.fn(),
  rimuoviFoto: rimuoviFotoMock,
}));

const PEER_ID = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');
const GROUP_ID = parseGroupId('5G5DX-6P175-0PJ6E-Q37T0-Q94YJC');

describe('useAnteprimaAlbum hook', () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it('propaga scope contatto e gruppo ad aggiungiFoto e inviaAnteprima e rispetta progresso', () => {
    // Given
    const store = createTestStore();
    store.dispatch(
      anteprimaAlbumAggiornata({
        tacitusId: GROUP_ID,
        anteprima: { fotoIds: ['f1'], preparazione: false, invio: false },
      }),
    );
    const wrapper = ({ children }: { children: ReactNode }) => (
      <Provider store={store}>{children}</Provider>
    );
    const groupHook = renderHook(
      () => useAnteprimaAlbum(GROUP_ID, false, 'gruppo'),
      { wrapper },
    );
    const contactHook = renderHook(() => useAnteprimaAlbum(PEER_ID, false), {
      wrapper,
    });
    const file = new File(['a'], 'a.png', { type: 'image/png' });

    // When
    act(() => {
      groupHook.result.current.onFiles([file]);
      groupHook.result.current.onSend();
      contactHook.result.current.onFiles([file]);
      contactHook.result.current.onSend('Il mare');
    });

    // Then
    expect(aggiungiFotoMock).toHaveBeenNthCalledWith(
      1,
      GROUP_ID,
      [file],
      'gruppo',
    );
    expect(inviaAnteprimaMock).toHaveBeenNthCalledWith(1, GROUP_ID, 'gruppo');
    expect(aggiungiFotoMock).toHaveBeenNthCalledWith(
      2,
      PEER_ID,
      [file],
      'contatto',
    );
    expect(inviaAnteprimaMock).toHaveBeenNthCalledWith(
      2,
      PEER_ID,
      'contatto',
      'Il mare',
    );

    // When: progresso attivo sul gruppo -> disabilita foto e invio
    act(() => {
      store.dispatch(
        progressoAlbumCambiato({ tacitusId: GROUP_ID, testo: 'Invio…' }),
      );
    });
    expect(groupHook.result.current.photosDisabled).toBe(true);
    expect(groupHook.result.current.sendDisabled).toBe(true);
  });
});
