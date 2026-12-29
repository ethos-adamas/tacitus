import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseTacitusId } from '../../../domain/tacitusId';
import ChatMediaSection, { type MediaMessage } from '../ChatMediaSection';

const { loadAlbum, loadFile } = vi.hoisted(() => ({
  loadAlbum: vi.fn(),
  loadFile: vi.fn(),
}));

vi.mock('../../../infrastructure/persistence/localPersistence', () => ({
  loadAlbum,
  loadFile,
}));
vi.mock('../../../infrastructure/identity/identitaLocaleCorrente', () => ({
  leggiIdentitaLocale: vi.fn(() => ({ provider: 'browser' })),
}));

const bobId = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');

describe('ChatMediaSection', () => {
  afterEach(() => {
    cleanup();
    loadAlbum.mockReset();
    loadFile.mockReset();
    vi.restoreAllMocks();
  });

  it('separa foto, video, documenti, link e vocali e cerca per mese, mittente o nome', async () => {
    // Given
    const jump = vi.fn();
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:clip');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    loadFile.mockResolvedValue({
      name: 'clip.mp4',
      mimeType: 'video/mp4',
      bytes: new Uint8Array(45),
    });
    const base = {
      creatoIl: new Date(2026, 1, 1).getTime(),
      direzione: 'ricevuto' as const,
      mittenteNickname: 'Luca',
    };
    const messages = [
      {
        ...base,
        id: 'a',
        file: {
          id: 'f',
          name: 'rapporti.pdf',
          mimeType: 'application/pdf',
          size: 24,
        },
      },
      { ...base, id: 'b', testo: 'Ecco https://example.org/riunione' },
      {
        ...base,
        id: 'c',
        file: { id: 'v', name: 'clip.mp4', mimeType: 'video/mp4', size: 45 },
      },
    ];
    render(
      <ChatMediaSection
        scopeId={bobId}
        messages={messages}
        open
        onJumpToMessage={jump}
      />,
    );
    expect(
      await screen.findByRole('button', { name: 'Riproduci video' }),
    ).toBeDefined();
    expect(loadFile).toHaveBeenCalledExactlyOnceWith(
      { provider: 'browser' },
      bobId,
      'v',
    );
    fireEvent.change(screen.getByLabelText('Cerca nei media'), {
      target: { value: 'clip.mp4' },
    });
    expect(
      await screen.findByRole('button', { name: 'Riproduci video' }),
    ).toBeDefined();
    fireEvent.change(screen.getByLabelText('Cerca nei media'), {
      target: { value: '' },
    });
    expect(screen.getByText(/febbraio 2026/i)).toBeDefined();
    // When
    fireEvent.click(screen.getByRole('button', { name: 'File' }));
    expect(screen.getByText('rapporti.pdf')).toBeDefined();
    expect(
      screen.queryByRole('button', { name: 'Riproduci video' }),
    ).toBeNull();
    fireEvent.change(screen.getByLabelText('Cerca nei media'), {
      target: { value: 'no-match' },
    });
    expect(screen.queryByText('rapporti.pdf')).toBeNull();
    fireEvent.change(screen.getByLabelText('Cerca nei media'), {
      target: { value: 'luca' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Link' }));
    fireEvent.click(screen.getByRole('button', { name: 'Mostra nella chat' }));
    // Then
    expect(jump).toHaveBeenCalledWith('b');
    expect(screen.getByRole('link').getAttribute('href')).toBe(
      'https://example.org/riunione',
    );
    expect(screen.getByRole('button', { name: 'Vocali' })).toBeDefined();
    expect(loadAlbum).not.toHaveBeenCalled();
  });

  it('mostra lo stato vuoto senza caricare nulla quando non ci sono foto', () => {
    // Given / When
    render(
      <ChatMediaSection
        scopeId={bobId}
        messages={[
          {
            id: 'm1',
            creatoIl: 1_700_000_000_000,
            direzione: 'ricevuto',
          },
        ]}
        contactName="Bob"
        open={true}
      />,
    );

    // Then
    const heading = screen.getByRole('heading', { name: 'Media' });
    expect(heading).toBeDefined();
    expect(heading.querySelector('svg')).toBeNull();
    expect(
      screen.getByText('Nessuna foto condivisa in questa conversazione.'),
    ).toBeDefined();
    expect(loadAlbum).not.toHaveBeenCalled();
  });

  it('carica le foto solo quando aperto, le ordina dalla più recente, apre PhotoViewer e permette di saltare al messaggio', async () => {
    // Given: due album nella conversazione (uno vecchio di Bob, uno recente tuo)
    const messages: MediaMessage[] = [
      {
        id: 'm-old',
        creatoIl: 1_700_000_000_000,
        direzione: 'ricevuto',
        album: { id: 'album-old', count: 1 },
      },
      {
        id: 'm-new',
        creatoIl: 1_700_000_500_000,
        direzione: 'inviato',
        album: { id: 'album-new', count: 2 },
      },
    ];
    loadAlbum.mockImplementation(
      async (_identity: unknown, _scope: unknown, albumId: string) =>
        albumId === 'album-new'
          ? ['data:image/webp;base64,NEW1', 'data:image/webp;base64,NEW2']
          : ['data:image/webp;base64,OLD1'],
    );
    const onJump = vi.fn();

    // When: montato chiuso -> nessun caricamento IndexedDB
    const { rerender } = render(
      <ChatMediaSection
        scopeId={bobId}
        messages={messages}
        contactName="Bob"
        open={false}
        onJumpToMessage={onJump}
      />,
    );
    expect(loadAlbum).not.toHaveBeenCalled();

    // When: si apre il pannello impostazioni
    rerender(
      <ChatMediaSection
        scopeId={bobId}
        messages={messages}
        contactName="Bob"
        open={true}
        onJumpToMessage={onJump}
      />,
    );

    // Then: mostra il conteggio totale (3) e carica tutte le miniature in ordine più recente prima
    expect(screen.getByText('Media (3)')).toBeDefined();
    await waitFor(() => {
      const imgs = screen.getAllByRole('img');
      expect(imgs).toHaveLength(3);
      expect(imgs[0].getAttribute('src')).toBe('data:image/webp;base64,NEW1');
      expect(imgs[1].getAttribute('src')).toBe('data:image/webp;base64,NEW2');
      expect(imgs[2].getAttribute('src')).toBe('data:image/webp;base64,OLD1');
    });

    // When: clicca sulla prima foto -> apre PhotoViewer
    fireEvent.click(screen.getByRole('button', { name: /Foto 1 di Tu/ }));
    expect(await screen.findByText('1 / 3')).toBeDefined();

    // When: chiude PhotoViewer e clicca Mostra nella chat sull'album vecchio di Bob
    fireEvent.click(screen.getByRole('button', { name: 'Chiudi' }));
    fireEvent.click(
      screen.getByRole('button', { name: 'Mostra foto di Bob nella chat' }),
    );
    expect(onJump).toHaveBeenCalledWith('m-old');

    // Then: la griglia è racchiusa nel container scrollabile dedicato (evita compressione righe)
    const scrollWrapper = document.querySelector('.chat-media-scroll');
    expect(scrollWrapper).not.toBeNull();
    expect(scrollWrapper?.querySelector('.chat-media-grid')).not.toBeNull();
  });

  it('carica gli album a batch incrementali e rilascia le immagini alla chiusura del pannello', async () => {
    // Given: 18 album (oltre il primo batch di 12)
    const messages: MediaMessage[] = Array.from({ length: 18 }, (_, index) => ({
      id: `m-${index}`,
      creatoIl: 1_700_000_000_000 + index * 1000,
      direzione: index % 2 === 0 ? 'ricevuto' : 'inviato',
      album: { id: `album-${index}`, count: 1 },
    }));
    loadAlbum.mockImplementation(
      async (_identity: unknown, _scope: unknown, albumId: string) => [
        `data:image/webp;base64,${albumId}`,
      ],
    );

    // When: si apre il pannello media
    const { rerender } = render(
      <ChatMediaSection
        scopeId={bobId}
        messages={messages}
        contactName="Bob"
        open={true}
      />,
    );

    // Then: carica solo il primo batch (12 album), non tutti i 18 subito
    expect(screen.getByText('Media (18)')).toBeDefined();
    await waitFor(() => {
      expect(screen.getAllByRole('img')).toHaveLength(12);
    });
    expect(loadAlbum).toHaveBeenCalledTimes(12);

    // When: clicca su "Carica altre foto"
    fireEvent.click(screen.getByRole('button', { name: 'Carica altre foto' }));

    // Then: carica i rimanenti 6 album e mostra ogni singola foto individualmente
    await waitFor(() => {
      expect(screen.getAllByRole('img')).toHaveLength(18);
    });
    expect(loadAlbum).toHaveBeenCalledTimes(18);

    // When: apre una foto specifica (la 15ª)
    const thumbs =
      document.querySelectorAll<HTMLButtonElement>('.chat-media-thumb');
    expect(thumbs).toHaveLength(18);
    fireEvent.click(thumbs[14]);
    expect(await screen.findByText('15 / 18')).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: 'Chiudi' }));

    // When: si chiude la modale -> rilascia dalla memoria le immagini caricate
    rerender(
      <ChatMediaSection
        scopeId={bobId}
        messages={messages}
        contactName="Bob"
        open={false}
      />,
    );
    expect(screen.queryAllByRole('img')).toHaveLength(0);
  });

  it('quando è chiuso (open=false) non esegue scansioni O(N) sui messaggi e non monta il corpo Media', () => {
    // Given: un array di messaggi con spy su filter
    const messages: MediaMessage[] = Array.from({ length: 50 }, (_, index) => ({
      id: `m-${index}`,
      creatoIl: 1_700_000_000_000 + index * 1000,
      direzione: 'ricevuto',
      album: { id: `album-${index}`, count: 1 },
    }));
    const filterSpy = vi.spyOn(messages, 'filter');

    // When: renderizzato chiuso
    const { container } = render(
      <ChatMediaSection
        scopeId={bobId}
        messages={messages}
        contactName="Bob"
        open={false}
      />,
    );

    // Then: nessuna scansione filter sui messaggi e nessun DOM interno montato
    expect(filterSpy).not.toHaveBeenCalled();
    expect(container.querySelector('.chat-media-section')).toBeNull();
    expect(loadAlbum).not.toHaveBeenCalled();
  });

  it('mantiene aperta la foto scelta se nel frattempo arriva un album più recente', async () => {
    // Given
    const messages: MediaMessage[] = [
      {
        id: 'm1',
        creatoIl: 1000,
        direzione: 'ricevuto',
        album: { id: 'originale', count: 2 },
      },
    ];
    loadAlbum
      .mockResolvedValueOnce(['prima', 'seconda'])
      .mockResolvedValueOnce(['nuova']);
    const { rerender } = render(
      <ChatMediaSection scopeId={bobId} messages={messages} open />,
    );
    fireEvent.click(await screen.findByRole('button', { name: /Foto 2 di/ }));
    const viewer = within(await screen.findByRole('dialog'));
    expect(viewer.getByRole('img').getAttribute('src')).toBe('seconda');

    // When
    rerender(
      <ChatMediaSection
        scopeId={bobId}
        messages={[
          ...messages,
          {
            ...messages[0],
            id: 'm2',
            creatoIl: 2000,
            album: { id: 'recente', count: 1 },
          },
        ]}
        open
      />,
    );

    // Then
    expect(await viewer.findByText('3 / 3')).toBeDefined();
    expect(viewer.getByRole('img').getAttribute('src')).toBe('seconda');
    expect(
      viewer
        .getByRole('link', { name: 'Scarica foto' })
        .getAttribute('download'),
    ).toBe('foto-originale-2.webp');
    expect(loadAlbum).toHaveBeenCalledTimes(2);
  });

  it('chiude il visualizzatore e rilascia le foto uscite dal batch anche senza cambiare pagina', async () => {
    // Given
    const messages: MediaMessage[] = Array.from({ length: 13 }, (_, i) => ({
      id: `m${i}`,
      creatoIl: i + 1,
      direzione: 'ricevuto',
      album: { id: `album-${i}`, count: 1 },
    }));
    loadAlbum.mockImplementation(
      async (_identity: unknown, _scope: unknown, id: string) => [id],
    );
    const page = (list: MediaMessage[]) => (
      <ChatMediaSection scopeId={bobId} messages={list} open />
    );
    const original = messages.slice(0, 12);
    const { rerender } = render(page(original));
    const thumbs = await screen.findAllByRole('img');
    fireEvent.click(thumbs[11]);
    expect(await screen.findByRole('dialog')).toBeDefined();

    // When
    rerender(page(messages));
    await waitFor(() =>
      expect(document.querySelector('img[src="album-12"]')).not.toBeNull(),
    );
    expect(screen.queryByRole('dialog')).toBeNull();
    rerender(page(original));

    // Then
    await waitFor(() =>
      expect(document.querySelector('img[src="album-0"]')).not.toBeNull(),
    );
    expect(loadAlbum).toHaveBeenCalledTimes(14);
    expect(loadAlbum.mock.calls.at(-1)?.[2]).toBe('album-0');
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
