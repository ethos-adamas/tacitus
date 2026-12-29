import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from '@testing-library/react';
import { Provider } from 'react-redux';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestStore } from '../../../application/store/store';
import type { GroupId, MessaggioGruppo } from '../../../domain/gruppi';
import type { Messaggio } from '../../../domain/messaggi';
import { parseTacitusId } from '../../../domain/tacitusId';
import * as clipboardAdapter from '../../../infrastructure/clipboard/copyImageToClipboard';
import * as identitaLocaleCorrente from '../../../infrastructure/identity/identitaLocaleCorrente';
import * as localPersistence from '../../../infrastructure/persistence/localPersistence';
import ConversationShell from '../ConversationShell';
import MessageBubbleRow from '../MessageBubbleRow';
import { useConversationTimeline } from '../useConversationTimeline';

const aliceId = parseTacitusId('1A1CW-5N064-ZNH5D-P26S0-P83XHB');
const bobId = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');
const groupId = '11111111-1111-4111-8111-111111111111' as GroupId;

class FakePointerEvent extends MouseEvent {
  readonly pointerId: number;
  readonly pointerType: string;
  readonly isPrimary: boolean;

  constructor(
    type: string,
    init: MouseEventInit & {
      pointerId?: number;
      pointerType?: string;
      isPrimary?: boolean;
    } = {},
  ) {
    super(type, init);
    this.pointerId = init.pointerId ?? 1;
    this.pointerType = init.pointerType ?? 'mouse';
    this.isPrimary = init.isPrimary ?? true;
  }
}

type TimelineHarnessProps<T extends Messaggio | MessaggioGruppo> = {
  scopeId: typeof bobId | GroupId;
  kind: 'contatto' | 'gruppo';
  messages: readonly T[];
  contextDisabled?: boolean;
  replyDisabled?: boolean;
  onReplyDirect?: (message: T) => void;
  onReplyFromMenu?: (message: Messaggio | MessaggioGruppo) => void;
};

const TimelineHarness = <T extends Messaggio | MessaggioGruppo>({
  contextDisabled = false,
  kind,
  messages,
  onReplyDirect,
  onReplyFromMenu = vi.fn(),
  replyDisabled,
  scopeId,
}: TimelineHarnessProps<T>) => {
  const timeline = useConversationTimeline({
    scopeId,
    kind,
    title: 'Test',
    messages,
    ownId: aliceId,
    contextDisabled,
    replyDisabled,
    onReact: vi.fn(),
    onReply: onReplyDirect,
  });

  return (
    <ConversationShell
      headerField={1}
      onBack={vi.fn()}
      avatar="T"
      titleTrigger={<button type="button">Test</button>}
      subtitle={<small>Online</small>}
      settingsTrigger={<button type="button">Opzioni</button>}
      emptyText="Vuoto"
      isEmpty={messages.length === 0}
      timeline={timeline}
      history={timeline.visibleMessages.map(message => (
        <MessageBubbleRow
          key={message.id}
          message={message}
          scopeId={scopeId}
          ownId={aliceId}
          defaultReplyAuthor="Contatto"
          showTimestamp={true}
          highlighted={false}
          reactionsDisabled={false}
          selected={timeline.actions?.selected.has(message.id)}
          onSelect={
            timeline.actions?.selected.size
              ? timeline.actions.toggle
              : undefined
          }
          handlers={timeline.bubbleHandlers}
        />
      ))}
      contextMenu={{
        message: timeline.focusedMessage,
        albumImages: timeline.focusedAlbumImages,
        ownReaction: timeline.focusedOwnReaction,
        theme: 'light',
        onReact: vi.fn(),
        onReply: onReplyFromMenu,
      }}
      composer={<div>Compositore</div>}
    />
  );
};

describe('useConversationTimeline — doppio click risposta e copia foto da menu contestuale', () => {
  beforeEach(() => {
    vi.stubGlobal('PointerEvent', FakePointerEvent);
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('seleziona dal menu e copia più messaggi in ordine cronologico', async () => {
    // Given
    const copy = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', {
      ...navigator,
      clipboard: { writeText: copy },
    });
    const messages: Messaggio[] = ['primo', 'secondo'].map((testo, i) => ({
      id: testo,
      direzione: 'ricevuto',
      creatoIl: i + 1,
      testo,
    }));
    render(
      <Provider store={createTestStore()}>
        <TimelineHarness kind="contatto" scopeId={bobId} messages={messages} />
      </Provider>,
    );
    // When
    fireEvent.contextMenu(screen.getByText('secondo'));
    fireEvent.click(screen.getByRole('button', { name: 'Seleziona' }));
    fireEvent.click(
      screen.getAllByRole('button', { name: 'Seleziona messaggio' })[0],
    );
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Copia testo' }));
    });
    // Then
    expect(copy).toHaveBeenCalledExactlyOnceWith('primo\nsecondo');
    expect(
      screen.queryByRole('toolbar', { name: 'Messaggi selezionati' }),
    ).toBeNull();
  });

  it('risponde con lo swipe sulla bolla e lascia il bordo e lo scorrimento verticale alla navigazione', () => {
    // Given
    const onReply = vi.fn();
    const message: Messaggio = {
      id: 'touch',
      direzione: 'ricevuto',
      testo: 'Scorri qui',
      creatoIl: 42,
    };
    render(
      <Provider store={createTestStore()}>
        <TimelineHarness
          kind="contatto"
          scopeId={bobId}
          messages={[message]}
          onReplyDirect={onReply}
        />
      </Provider>,
    );
    const text = screen.getByText('Scorri qui');
    const swipe = (x: number, dy: number) => {
      const start = { pointerType: 'touch', clientX: x, clientY: 120 };
      fireEvent.pointerDown(text, start);
      const end = { ...start, clientX: x + 90, clientY: 120 + dy };
      fireEvent.pointerMove(text, end);
      fireEvent.pointerUp(text, end);
    };
    // When
    swipe(10, 0);
    swipe(65, 150);
    swipe(65, 2);
    // Then
    expect(onReply).toHaveBeenCalledExactlyOnceWith(message);
  });

  it('attiva la risposta con doppio click su messaggi 1:1 e di gruppo, pulendo la selezione testo', () => {
    // Given: conversazione di gruppo con un messaggio ricevuto
    const store = createTestStore();
    const removeAllRanges = vi.fn();
    vi.spyOn(window, 'getSelection').mockReturnValue({
      toString: () => 'Ciao',
      removeAllRanges,
    } as unknown as Selection);
    const onReply = vi.fn();
    const groupMessage: MessaggioGruppo = {
      id: 'grp-msg-1',
      mittenteId: bobId,
      mittenteNickname: 'Bob',
      direzione: 'ricevuto',
      testo: 'Ciao dal gruppo',
      creatoIl: 1_700_000_000_000,
    };

    render(
      <Provider store={store}>
        <TimelineHarness
          scopeId={groupId}
          kind="gruppo"
          messages={[groupMessage]}
          onReplyFromMenu={onReply}
        />
      </Provider>,
    );

    // When: doppio click sul testo del messaggio
    fireEvent.doubleClick(screen.getByText('Ciao dal gruppo'));

    // Then: pulisce la selezione e invoca il reply handler registrato con il messaggio esatto
    expect(removeAllRanges).toHaveBeenCalledTimes(1);
    expect(onReply).toHaveBeenCalledWith(groupMessage);
  });

  it('non attiva la risposta con doppio click quando replyDisabled o contextDisabled è true', () => {
    // Given
    const store = createTestStore();
    const onReply = vi.fn();
    const message: Messaggio = {
      id: 'msg-disabled',
      direzione: 'ricevuto',
      testo: 'Messaggio solo lettura',
      creatoIl: 1_700_000_000_000,
    };

    const { rerender } = render(
      <Provider store={store}>
        <TimelineHarness
          scopeId={bobId}
          kind="contatto"
          messages={[message]}
          contextDisabled={true}
          onReplyDirect={onReply}
        />
      </Provider>,
    );

    // When: doppio click con contextDisabled=true
    fireEvent.doubleClick(screen.getByText('Messaggio solo lettura'));

    // Then
    expect(onReply).not.toHaveBeenCalled();

    // When: contextDisabled=false ma replyDisabled=true
    rerender(
      <Provider store={store}>
        <TimelineHarness
          scopeId={bobId}
          kind="contatto"
          messages={[message]}
          contextDisabled={false}
          replyDisabled={true}
          onReplyDirect={onReply}
        />
      </Provider>,
    );
    fireEvent.doubleClick(screen.getByText('Messaggio solo lettura'));

    // Then
    expect(onReply).not.toHaveBeenCalled();
  });

  it('ignora il doppio click sui discendenti interattivi dentro la bolla', () => {
    // Given: una bolla che espone gli handler della timeline con figli interattivi di ogni tipo
    const store = createTestStore();
    const onReply = vi.fn();
    const message: Messaggio = {
      id: 'msg-interactive',
      direzione: 'ricevuto',
      testo: 'Contenuto con controlli',
      creatoIl: 1_700_000_000_000,
    };

    const InteractiveProbe = () => {
      const timeline = useConversationTimeline({
        scopeId: bobId,
        kind: 'contatto',
        title: 'Bob',
        messages: [message],
        ownId: aliceId,
        contextDisabled: false,
        onReact: vi.fn(),
        onReply,
      });

      return (
        <article
          className="message incoming"
          data-message-id={message.id}
          onDoubleClick={timeline.bubbleHandlers.onDoubleClick}>
          <p data-testid="plain-text">Testo libero</p>
          <button type="button" data-testid="child-button">
            Bottone
          </button>
          <a href="https://tacitus.app" data-testid="child-link">
            Link
          </a>
          <input data-testid="child-input" />
          <textarea data-testid="child-textarea" />
          <select data-testid="child-select">
            <option>A</option>
          </select>
          <audio data-testid="child-audio" />
          <video data-testid="child-video" />
          <div className="reply-quote">
            <span data-testid="child-reply-quote">Citazione</span>
          </div>
          <div className="message-reactions">
            <span data-testid="child-reactions">👍</span>
          </div>
          <div className="album-photo">
            <img src="blob:x" alt="Foto" data-testid="child-album-photo" />
          </div>
          <div className="file-attachment">
            <span data-testid="child-file-attachment">doc.pdf</span>
          </div>
          <div className="file-attachment-card">
            <span data-testid="child-file-card">doc2.pdf</span>
          </div>
          <div className="shared-contact-card">
            <span data-testid="child-contact-card">Contatto</span>
          </div>
          <div className="voice-player">
            <span data-testid="child-voice-player">0:08</span>
          </div>
        </article>
      );
    };

    render(
      <Provider store={store}>
        <InteractiveProbe />
      </Provider>,
    );

    // When: doppio click su ciascun discendente interattivo
    const ignoredTestIds = [
      'child-button',
      'child-link',
      'child-input',
      'child-textarea',
      'child-select',
      'child-audio',
      'child-video',
      'child-reply-quote',
      'child-reactions',
      'child-album-photo',
      'child-file-attachment',
      'child-file-card',
      'child-contact-card',
      'child-voice-player',
    ];
    for (const testId of ignoredTestIds) {
      fireEvent.doubleClick(screen.getByTestId(testId));
    }

    // Then: nessuna risposta attivata dai discendenti interattivi
    expect(onReply).not.toHaveBeenCalled();

    // When: doppio click sul testo libero
    fireEvent.doubleClick(screen.getByTestId('plain-text'));

    // Then: risposta attivata esattamente una volta
    expect(onReply).toHaveBeenCalledTimes(1);
    expect(onReply).toHaveBeenCalledWith(message);
  });

  it('copia la foto cliccata con tasto destro o long-press da un album e mostra avviso o errore in Redux', async () => {
    // Given: messaggio album con 2 foto caricate da IndexedDB
    const store = createTestStore();
    vi.spyOn(identitaLocaleCorrente, 'leggiIdentitaLocale').mockReturnValue({
      tacitusId: aliceId,
    } as ReturnType<typeof identitaLocaleCorrente.leggiIdentitaLocale>);
    vi.spyOn(localPersistence, 'loadAlbum').mockResolvedValue([
      'blob:album-photo-1',
      'blob:album-photo-2',
    ]);
    const copySpy = vi
      .spyOn(clipboardAdapter, 'copyImageToClipboard')
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('Appunti non disponibili.'));

    const albumMessage: Messaggio = {
      id: 'msg-album-1',
      direzione: 'ricevuto',
      testo: '',
      creatoIl: 1_700_000_000_000,
      album: { id: 'album-1', count: 2 },
    };

    render(
      <Provider store={store}>
        <TimelineHarness
          scopeId={bobId}
          kind="contatto"
          messages={[albumMessage]}
        />
      </Provider>,
    );

    const secondPhotoImg = await screen.findByAltText('Foto 2');
    const article = document.querySelector(
      'article[data-message-id="msg-album-1"]',
    )!;

    // When: tasto destro sulla seconda foto -> Copia immagine
    fireEvent.contextMenu(secondPhotoImg, { clientX: 120, clientY: 140 });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Copia immagine' }));
      await Promise.resolve();
    });

    // Then: copia la seconda foto e dispaccia avvisoMostrato
    expect(copySpy).toHaveBeenNthCalledWith(1, 'blob:album-photo-2');
    expect(store.getState().feedback.avviso).toBe(
      'Immagine copiata negli appunti.',
    );

    // When: tasto destro sul margine della bolla (fuori da .album-photo) -> copia la prima foto
    fireEvent.contextMenu(article, { clientX: 100, clientY: 100 });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Copia immagine' }));
      await Promise.resolve();
    });

    // Then
    expect(copySpy).toHaveBeenNthCalledWith(2, 'blob:album-photo-1');

    // When: long-press mobile sulla seconda foto con errore clipboard
    vi.useFakeTimers();
    fireEvent.pointerDown(secondPhotoImg, {
      pointerId: 3,
      pointerType: 'touch',
      clientX: 100,
      clientY: 200,
    });
    act(() => {
      vi.advanceTimersByTime(420);
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Copia immagine' }));
      await Promise.resolve();
    });

    // Then: tenta copia della seconda foto e dispaccia erroreMostrato
    expect(copySpy).toHaveBeenNthCalledWith(3, 'blob:album-photo-2');
    expect(store.getState().feedback.errore).toBe('Appunti non disponibili.');
  });
});
