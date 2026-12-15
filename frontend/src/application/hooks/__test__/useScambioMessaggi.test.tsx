import { act, cleanup, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { Provider } from 'react-redux';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MessaggioVocale } from '../../../domain/messaggi';
import { parseTacitusId } from '../../../domain/tacitusId';
import * as localIdentityModule from '../../../infrastructure/identity/identitaLocaleCorrente';
import type { LocalIdentity } from '../../../infrastructure/identity/localIdentityTypes';
import type { RecordedVoiceClip } from '../../../infrastructure/media/voiceRecorder';
import * as voiceMessagingModule from '../../media/voiceMessaging';
import {
  contattoAssociato,
  messaggioRicevuto,
  messaggioVocaleRichiesto,
  reazioneApplicata,
  reazioneRichiesta,
} from '../../store/eventi';
import { createTestStore } from '../../store/store';
import { useScambioMessaggi } from '../useScambioMessaggi';

const ALICE_ID = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');
const BOB_ID = parseTacitusId('3G3DX-6P175-0PJ6E-Q37T0-Q94YJC');

describe('useScambioMessaggi hook', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('espone aggiornaBozza, invia, impostaRisposta, reagisci e visitaReazione', () => {
    // Given
    const store = createTestStore();
    store.dispatch(
      contattoAssociato({
        tacitusId: ALICE_ID,
        nickname: 'alice',
        online: true,
      }),
    );
    store.dispatch(
      messaggioRicevuto({
        tacitusId: ALICE_ID,
        messaggio: {
          id: 'msg-1',
          direzione: 'ricevuto',
          testo: 'ciao',
          creatoIl: 1_000,
        },
      }),
    );
    store.dispatch(
      reazioneApplicata({
        tacitusId: ALICE_ID,
        targetMessageId: 'msg-1',
        autoreId: ALICE_ID,
        emoji: '👍',
        ricevuta: true,
      }),
    );
    const dispatchSpy = vi.spyOn(store, 'dispatch');
    const wrapper = ({ children }: { children: ReactNode }) => (
      <Provider store={store}>{children}</Provider>
    );
    const { result } = renderHook(() => useScambioMessaggi(ALICE_ID), {
      wrapper,
    });
    const replyRef = {
      messageId: 'msg-1',
      senderId: BOB_ID,
      excerpt: 'ciao',
    };

    // When
    act(() => {
      result.current.aggiornaBozza('bozza nuova');
      result.current.impostaRisposta(replyRef);
    });

    // Then
    expect(store.getState().conversazioni.perContatto[ALICE_ID].bozza).toBe(
      'bozza nuova',
    );
    expect(
      store.getState().conversazioni.perContatto[ALICE_ID].rispostaInCorso,
    ).toEqual(replyRef);

    // When
    act(() => {
      result.current.reagisci('msg-1', '❤️');
      result.current.visitaReazione('msg-1');
      result.current.invia();
    });

    // Then
    expect(dispatchSpy).toHaveBeenCalledWith(
      reazioneRichiesta({
        tacitusId: ALICE_ID,
        targetMessageId: 'msg-1',
        emoji: '❤️',
      }),
    );
    expect(
      store.getState().conversazioni.perContatto[ALICE_ID].reazioniNonLette,
    ).toBeUndefined();
  });

  it('inviaMessaggioVocale prepara/carica il clip e dispatcha messaggioVocaleRichiesto', async () => {
    // Given
    const store = createTestStore();
    const dispatchSpy = vi.spyOn(store, 'dispatch');
    const fakeIdentity = {
      tacitusId: BOB_ID,
      nickname: 'bob',
    } as LocalIdentity;
    vi.spyOn(localIdentityModule, 'leggiIdentitaLocale').mockReturnValue(
      fakeIdentity,
    );
    const vocale: MessaggioVocale = {
      blobId: 'hook_voice_blob_0123456789abcdef',
      key: 'A'.repeat(43),
      iv: 'B'.repeat(16),
      sha256: 'C'.repeat(43),
      mimeType: 'audio/webm;codecs=opus',
      durationMs: 2_200,
      sizeBytes: 3_072,
      waveform: [15, 55, 80, 25],
    };
    const uploadSpy = vi
      .spyOn(voiceMessagingModule, 'prepareAndUploadVoiceMessage')
      .mockResolvedValue(vocale);
    const clip: RecordedVoiceClip = {
      bytes: new Uint8Array([1, 2, 3, 4]),
      mimeType: 'audio/webm;codecs=opus',
      durationMs: 2_200,
      waveform: [15, 55, 80, 25],
    };
    const wrapper = ({ children }: { children: ReactNode }) => (
      <Provider store={store}>{children}</Provider>
    );
    const { result } = renderHook(() => useScambioMessaggi(ALICE_ID), {
      wrapper,
    });

    // When
    await act(async () => {
      await result.current.inviaMessaggioVocale(clip);
    });

    // Then
    expect(uploadSpy).toHaveBeenCalledWith(fakeIdentity, clip);
    expect(dispatchSpy).toHaveBeenCalledWith(
      messaggioVocaleRichiesto({ tacitusId: ALICE_ID, vocale }),
    );
  });
});
