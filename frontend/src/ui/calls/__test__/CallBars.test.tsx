import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  ChiamataAttiva,
  ChiamataInArrivo,
} from '../../../domain/chiamate';
import { parseTacitusId } from '../../../domain/tacitusId';
import GroupCallActiveBar from '../GroupCallActiveBar';
import IncomingCallBanner from '../IncomingCallBanner';
import MiniCallBar from '../MiniCallBar';

const ALICE_ID = parseTacitusId('01234-56789-ABCDE-FGHJK-MNPQR0');
const BOB_ID = parseTacitusId('11234-56789-ABCDE-FGHJK-MNPQR1');
const CAROL_ID = parseTacitusId('21234-56789-ABCDE-FGHJK-MNPQR2');

const buildActiveCall = (
  overrides: Partial<ChiamataAttiva> = {},
): ChiamataAttiva => ({
  callId: 'call-mini-1',
  scopeKind: 'contatto',
  scopeId: BOB_ID,
  stato: 'attiva',
  videoLocale: false,
  audioMuto: false,
  parlandoLocale: false,
  modalitaE2ee: 'sframe-dtls',
  epocaChiave: 0,
  iniziataIl: 1_000,
  connessaIl: 1_000,
  partecipanti: {},
  vistaEspansaMobile: false,
  ...overrides,
});

describe('MiniCallBar, IncomingCallBanner & GroupCallActiveBar', () => {
  afterEach(() => {
    cleanup();
  });

  it('renderizza MiniCallBar con durata live, Torna alla chiamata e controlli rapidi', () => {
    // Given: chiamata attiva con Bob durata 1m 24s
    const onReturnToCall = vi.fn();
    const onToggleMute = vi.fn();
    const onToggleVideo = vi.fn();
    const onHangUp = vi.fn();

    // When: monta MiniCallBar
    render(
      <MiniCallBar
        chiamata={buildActiveCall()}
        titolo="Bob"
        onReturnToCall={onReturnToCall}
        onToggleMute={onToggleMute}
        onToggleVideo={onToggleVideo}
        onHangUp={onHangUp}
        nowMs={85_000}
      />,
    );

    // Then: mostra sommario compatto con durata, un solo trigger di ritorno senza pulsante duplicato e controlli rapidi
    expect(screen.getByText(/In chiamata · Bob ·/)).toBeTruthy();
    expect(screen.getByText('01:24')).toBeTruthy();
    expect(document.querySelector('.mini-call-return-button')).toBeNull();

    fireEvent.click(
      screen.getByRole('button', { name: 'Torna alla chiamata: Bob' }),
    );
    fireEvent.click(
      screen.getByRole('button', { name: 'Disattiva microfono' }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Attiva fotocamera' }));
    fireEvent.click(screen.getByRole('button', { name: 'Termina chiamata' }));

    expect(onReturnToCall).toHaveBeenCalledTimes(1);
    expect(onToggleMute).toHaveBeenCalledTimes(1);
    expect(onToggleVideo).toHaveBeenCalledTimes(1);
    expect(onHangUp).toHaveBeenCalledTimes(1);
  });

  it('renderizza IncomingCallBanner video-first quando video=true e audio-first quando video=false', () => {
    // Given: una chiamata video in arrivo da Alice
    const incomingVideo: ChiamataInArrivo = {
      callId: 'call-in-1',
      fromId: ALICE_ID,
      video: true,
      body: 'cipher',
      ricevutaIl: 5_000,
    };
    const onAcceptAudio = vi.fn();
    const onAcceptVideo = vi.fn();
    const onDecline = vi.fn();

    // When: renderizza IncomingCallBanner per videochiamata
    const { rerender } = render(
      <IncomingCallBanner
        chiamataInArrivo={incomingVideo}
        nomeChiamante="Alice"
        onAcceptAudio={onAcceptAudio}
        onAcceptVideo={onAcceptVideo}
        onDecline={onDecline}
      />,
    );

    // Then: il pulsante primario verde accetta con video, il secondario è "Solo audio"
    const dialog = screen.getByRole('alertdialog', {
      name: 'Chiamata in arrivo',
    });
    expect(dialog.textContent).toContain('Alice');
    expect(dialog.textContent).toContain('Chiamata video in arrivo');

    const primaryVideoAccept = screen.getByRole('button', {
      name: 'Accetta videochiamata',
    });
    expect(primaryVideoAccept.className).toContain('incoming-call-accept');
    fireEvent.click(primaryVideoAccept);
    fireEvent.click(screen.getByRole('button', { name: 'Solo audio' }));
    fireEvent.click(screen.getByRole('button', { name: 'Rifiuta' }));

    expect(onAcceptVideo).toHaveBeenCalledTimes(1);
    expect(onAcceptAudio).toHaveBeenCalledTimes(1);
    expect(onDecline).toHaveBeenCalledTimes(1);

    // When: arriva una chiamata solo vocale (video: false)
    rerender(
      <IncomingCallBanner
        chiamataInArrivo={{ ...incomingVideo, video: false }}
        nomeChiamante="Alice"
        onAcceptAudio={onAcceptAudio}
        onAcceptVideo={onAcceptVideo}
        onDecline={onDecline}
      />,
    );

    // Then: il pulsante primario verde è "Accetta" (solo audio) e il secondario è "Video"
    expect(dialog.textContent).toContain('Chiamata vocale in arrivo');
    const primaryAudioAccept = screen.getByRole('button', { name: 'Accetta' });
    expect(primaryAudioAccept.className).toContain('incoming-call-accept');
    fireEvent.click(primaryAudioAccept);
    fireEvent.click(screen.getByRole('button', { name: 'Video' }));

    expect(onAcceptAudio).toHaveBeenCalledTimes(2);
    expect(onAcceptVideo).toHaveBeenCalledTimes(2);
  });

  it('renderizza GroupCallActiveBar con conteggio singolare/plurale, si nasconde se vuota e collega Unisciti / Con video', () => {
    // Given: lista vuota -> non renderizza nulla
    const onJoinAudio = vi.fn();
    const onJoinVideo = vi.fn();
    const { container, rerender } = render(
      <GroupCallActiveBar
        partecipanti={[]}
        onJoinAudio={onJoinAudio}
        onJoinVideo={onJoinVideo}
      />,
    );
    expect(container.firstChild).toBeNull();

    // When: c'è 1 partecipante attivo
    rerender(
      <GroupCallActiveBar
        partecipanti={[{ tacitusId: ALICE_ID, video: false }]}
        onJoinAudio={onJoinAudio}
        onJoinVideo={onJoinVideo}
      />,
    );
    expect(
      screen.getByText('Chiamata vocale attiva · 1 partecipante'),
    ).toBeTruthy();

    // When: ci sono 3 partecipanti attivi e si clicca Unisciti / Con video
    rerender(
      <GroupCallActiveBar
        partecipanti={[
          { tacitusId: ALICE_ID, video: false },
          { tacitusId: BOB_ID, video: true },
          { tacitusId: CAROL_ID, video: false },
        ]}
        onJoinAudio={onJoinAudio}
        onJoinVideo={onJoinVideo}
      />,
    );
    expect(
      screen.getByText('Chiamata vocale attiva · 3 partecipanti'),
    ).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Unisciti' }));
    fireEvent.click(screen.getByRole('button', { name: 'Con video' }));

    // Then: entrambi i pulsanti invocano i rispettivi callback
    expect(onJoinAudio).toHaveBeenCalledTimes(1);
    expect(onJoinVideo).toHaveBeenCalledTimes(1);
  });
});
