import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Messaggio, MessaggioFissato } from '../../../domain/messaggi';
import { parseTacitusId } from '../../../domain/tacitusId';
import PinnedMessageBanner from '../PinnedMessageBanner';

const ALICE_ID = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');

const makeMessage = (
  id: string,
  testo: string,
  creatoIl: number,
  direzione: 'inviato' | 'ricevuto' = 'ricevuto',
): Messaggio => ({
  id,
  direzione,
  testo,
  creatoIl,
});

const toMap = (messages: readonly Messaggio[]) =>
  new Map(messages.map(message => [message.id, message]));

describe('PinnedMessageBanner (catena stile Telegram) e PinnedMessagesDialog', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('mostra il messaggio fissato più recente e cicla a catena all’indietro (#3 -> #2 -> #1 -> #3) saltando al messaggio ad ogni click', () => {
    // Given: tre messaggi fissati in ordine crescente di fissatoIl
    const messages = [
      makeMessage('m1', 'Primo annuncio importante', 1_000),
      makeMessage('m2', 'Secondo aggiornamento', 2_000),
      makeMessage('m3', 'Terzo messaggio più recente', 3_000),
    ];
    const pins: MessaggioFissato[] = [
      { messageId: 'm1', fissatoIl: 100, fissatoDa: ALICE_ID },
      { messageId: 'm2', fissatoIl: 200, fissatoDa: ALICE_ID },
      { messageId: 'm3', fissatoIl: 300, fissatoDa: ALICE_ID },
    ];
    const onJumpToMessage = vi.fn();
    const onUnpin = vi.fn();

    const { container } = render(
      <PinnedMessageBanner
        headerField={2}
        pinnedMessages={pins}
        messagesById={toMap(messages)}
        onJumpToMessage={onJumpToMessage}
        onUnpin={onUnpin}
      />,
    );

    // Then: parte dal più recente (#3/3) con 3 tacche verticali e la 3ª attiva
    expect(screen.getByText('Messaggio fissato #3/3')).toBeDefined();
    expect(screen.getByText('Terzo messaggio più recente')).toBeDefined();
    const barsInitial = container.querySelectorAll('.pinned-banner-bar');
    expect(barsInitial).toHaveLength(3);
    expect(barsInitial[2].classList.contains('active')).toBe(true);

    const bannerMain = container.querySelector(
      '.pinned-banner-main',
    ) as HTMLButtonElement;

    // When: 1º click -> salta a m3 e avanza la vista al precedente (#2/3)
    fireEvent.click(bannerMain);
    expect(onJumpToMessage).toHaveBeenNthCalledWith(1, 'm3');
    expect(screen.getByText('Messaggio fissato #2/3')).toBeDefined();
    expect(screen.getByText('Secondo aggiornamento')).toBeDefined();

    // When: 2º click -> salta a m2 e avanza a #1/3
    fireEvent.click(bannerMain);
    expect(onJumpToMessage).toHaveBeenNthCalledWith(2, 'm2');
    expect(screen.getByText('Messaggio fissato #1/3')).toBeDefined();
    expect(screen.getByText('Primo annuncio importante')).toBeDefined();

    // When: 3º click -> salta a m1 e richiude il ciclo su #3/3
    fireEvent.click(bannerMain);
    expect(onJumpToMessage).toHaveBeenNthCalledWith(3, 'm1');
    expect(screen.getByText('Messaggio fissato #3/3')).toBeDefined();
    expect(screen.getByText('Terzo messaggio più recente')).toBeDefined();
  });

  it('avanza automaticamente al nuovo messaggio fissato, clampa su rimozione, filtra ID assenti e limita a 4 segmenti visibili', () => {
    // Given: 5 messaggi in cronologia, 2 inizialmente fissati più un ID fantasma non presente in cronologia
    const messages = Array.from({ length: 5 }, (_, idx) =>
      makeMessage(`m${idx + 1}`, `Messaggio ${idx + 1}`, (idx + 1) * 1_000),
    );
    const messagesById = toMap(messages);
    const initialPins: MessaggioFissato[] = [
      { messageId: 'ghost-deleted', fissatoIl: 50, fissatoDa: ALICE_ID },
      { messageId: 'm1', fissatoIl: 100, fissatoDa: ALICE_ID },
      { messageId: 'm2', fissatoIl: 200, fissatoDa: ALICE_ID },
    ];
    const onJumpToMessage = vi.fn();
    const onUnpin = vi.fn();

    const { container, rerender } = render(
      <PinnedMessageBanner
        pinnedMessages={initialPins}
        messagesById={messagesById}
        onJumpToMessage={onJumpToMessage}
        onUnpin={onUnpin}
      />,
    );

    // Then: ghost-deleted è ignorato -> 2 elementi visibili (#2/2)
    expect(screen.getByText('Messaggio fissato #2/2')).toBeDefined();
    expect(screen.getByText('Messaggio 2')).toBeDefined();

    // When: cicla a #1/2 e poi arriva un nuovo pin m3, m4, m5 (totale 5 > 4)
    fireEvent.click(
      container.querySelector('.pinned-banner-main') as HTMLButtonElement,
    );
    expect(screen.getByText('Messaggio fissato #1/2')).toBeDefined();

    const fivePins: MessaggioFissato[] = [
      { messageId: 'm1', fissatoIl: 100, fissatoDa: ALICE_ID },
      { messageId: 'm2', fissatoIl: 200, fissatoDa: ALICE_ID },
      { messageId: 'm3', fissatoIl: 300, fissatoDa: ALICE_ID },
      { messageId: 'm4', fissatoIl: 400, fissatoDa: ALICE_ID },
      { messageId: 'm5', fissatoIl: 500, fissatoDa: ALICE_ID },
    ];
    rerender(
      <PinnedMessageBanner
        pinnedMessages={fivePins}
        messagesById={messagesById}
        onJumpToMessage={onJumpToMessage}
        onUnpin={onUnpin}
      />,
    );

    // Then: avanza automaticamente al nuovo fissato #5/5 con al massimo 4 segmenti verticali
    expect(screen.getByText('Messaggio fissato #5/5')).toBeDefined();
    expect(screen.getByText('Messaggio 5')).toBeDefined();
    expect(container.querySelectorAll('.pinned-banner-bar')).toHaveLength(4);

    // When: si rimuove il messaggio attivo (m5) -> clampa in sicurezza su #4/4
    rerender(
      <PinnedMessageBanner
        pinnedMessages={fivePins.slice(0, 4)}
        messagesById={messagesById}
        onJumpToMessage={onJumpToMessage}
        onUnpin={onUnpin}
      />,
    );

    // Then
    expect(screen.getByText('Messaggio fissato #4/4')).toBeDefined();
    expect(screen.getByText('Messaggio 4')).toBeDefined();

    // When: si rimuovono tutti i messaggi fissati -> banner non renderizzato
    rerender(
      <PinnedMessageBanner
        pinnedMessages={[]}
        messagesById={messagesById}
        onJumpToMessage={onJumpToMessage}
        onUnpin={onUnpin}
      />,
    );

    // Then
    expect(container.querySelector('.pinned-message-banner')).toBeNull();
  });

  it('apre PinnedMessagesDialog in ordine più recente prima, consente salto, rimozione rapida e nasconde unpin quando disabled', () => {
    // Given
    const messages = [
      makeMessage('m1', 'Vecchio pin', 1_000, 'ricevuto'),
      makeMessage('m2', 'Nuovo pin', 2_000, 'inviato'),
    ];
    const pins: MessaggioFissato[] = [
      { messageId: 'm1', fissatoIl: 100, fissatoDa: ALICE_ID },
      { messageId: 'm2', fissatoIl: 200, fissatoDa: ALICE_ID },
    ];
    const onJumpToMessage = vi.fn();
    const onUnpin = vi.fn();

    const { rerender } = render(
      <PinnedMessageBanner
        pinnedMessages={pins}
        messagesById={toMap(messages)}
        onJumpToMessage={onJumpToMessage}
        onUnpin={onUnpin}
        resolveAuthorName={m => (m.direzione === 'inviato' ? 'Tu' : 'Bob')}
      />,
    );

    // When: clicca X per rimozione rapida del messaggio attualmente mostrato (m2)
    fireEvent.click(
      screen.getByRole('button', { name: 'Rimuovi messaggio fissato' }),
    );
    expect(onUnpin).toHaveBeenCalledWith('m2');

    // When: apre il dialogo con tutti i messaggi fissati
    fireEvent.click(
      screen.getByRole('button', { name: 'Mostra tutti i messaggi fissati' }),
    );

    // Then: dialogo mostra tutti i messaggi in ordine più recente prima (m2 prima di m1)
    expect(screen.getByText('Messaggi fissati (2)')).toBeDefined();
    const rows = document.querySelectorAll('.pinned-dialog-excerpt');
    expect(Array.from(rows).map(node => node.textContent)).toEqual([
      'Nuovo pin',
      'Vecchio pin',
    ]);

    // When: rimuove m1 dal dialogo
    const unpinButtons = screen.getAllByRole('button', {
      name: 'Rimuovi dai fissati',
    });
    fireEvent.click(unpinButtons[1]);
    expect(onUnpin).toHaveBeenLastCalledWith('m1');

    // When: clicca sul primo messaggio nel dialogo -> salta a m2 e chiude il dialogo
    const dialog = screen.getByRole('dialog');
    fireEvent.click(within(dialog).getByText('Nuovo pin'));
    expect(onJumpToMessage).toHaveBeenCalledWith('m2');
    expect(screen.queryByText('Messaggi fissati (2)')).toBeNull();

    // When: banner in modalità disabled -> il pulsante di rimozione rapida viene nascosto
    rerender(
      <PinnedMessageBanner
        pinnedMessages={pins}
        messagesById={toMap(messages)}
        disabled={true}
        onJumpToMessage={onJumpToMessage}
        onUnpin={onUnpin}
      />,
    );
    expect(
      screen.queryByRole('button', { name: 'Rimuovi messaggio fissato' }),
    ).toBeNull();
  });
});
