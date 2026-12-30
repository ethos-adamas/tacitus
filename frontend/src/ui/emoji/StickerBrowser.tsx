import {
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type KeyboardEvent,
} from 'react';
import {
  Clock3,
  Globe,
  Hand,
  Heart,
  PartyPopper,
  Search,
  Settings,
  Smile,
  Star,
  ThumbsDown,
  ThumbsUp,
  X,
} from 'lucide-react';
import { useGifLibrary } from '../../application/hooks/useGifLibrary';
import { useGifSearch } from '../../application/hooks/useGifSearch';
import { useStickerLibrary } from '../../application/hooks/useStickerLibrary';
import { MAX_FAVORITE_GIFS } from '../../domain/gif';
import { isGif, type StickerPack } from '../../domain/sticker';
import type { StickerDraft } from '../../infrastructure/media/stickerImport';
import { Button } from '../kit/Button';
import { TextInput } from '../kit/Fields';
import {
  gifMetadata,
  stickerShelves,
  type Choice,
  type MediaTab,
  type Shelf,
} from './stickerCatalog';
import { readPickerFile } from './stickerSelection';
import { GifConsent } from './GifConsent';
import { StickerImage } from './StickerImage';
import { StickerPacks } from './StickerPacks';

const reactions = [
  ['Amore', Heart],
  ['Sì', ThumbsUp],
  ['No', ThumbsDown],
  ['Festa', PartyPopper],
  ['Ciao', Hand],
  ['Sorrisi', Smile],
] as const;

type Props = {
  tab: MediaTab;
  onTab: (tab: MediaTab) => void;
  onChoose?: (file: File) => void;
};

const Tiles = ({
  pack,
  gif,
  favorites,
  onFavorite,
  busy,
  onPick,
  onRemove,
}: {
  pack: Shelf;
  gif: boolean;
  favorites: ReadonlySet<string>;
  onFavorite: (item: Choice) => void;
  busy: boolean;
  onPick?: (item: Choice) => void;
  onRemove: (id: string) => void;
}) => {
  const remove = () => onRemove(pack.id);
  return (
    <section data-pack={pack.id}>
      <header>
        <strong>{pack.name}</strong>
        {pack.removable && (
          <Button
            variant="ghost"
            aria-label={'Rimuovi ' + pack.name}
            onClick={remove}
            disabled={busy}>
            <X size={17} />
          </Button>
        )}
      </header>
      <div className={gif ? 'gif-grid' : 'sticker-grid'}>
        {pack.items.map(item => {
          const choose = () => onPick?.(item);
          const toggleFavorite = () => onFavorite(item);
          const saved = favorites.has(item.id);
          const pending = 'source' in item && item.source === 'pending';
          const label = saved
            ? 'Rimuovi ' + item.title + ' dalle preferite'
            : 'Aggiungi ' + item.title + ' alle preferite';
          const ratio = Math.min(2, Math.max(0.65, item.width / item.height));
          const tile = (
            <Button
              key={item.id}
              variant="ghost"
              aria-label={'Invia ' + item.title}
              title={item.title}
              onClick={choose}
              aria-description={
                pending ? 'In attesa di sincronizzazione' : undefined
              }
              disabled={busy || !onPick || pending}>
              {pending ? (
                <span className="gif-waiting">
                  <strong>{item.title}</strong>
                  In attesa di sincronizzazione
                </span>
              ) : (
                <StickerImage item={item} />
              )}
            </Button>
          );
          if (!gif) return tile;
          return (
            <div
              className="gif-tile"
              key={item.id}
              style={{
                flexBasis: pending ? '100%' : ratio * 92,
                flexGrow: ratio,
              }}>
              {tile}
              <Button
                variant="ghost"
                aria-pressed={saved}
                aria-label={label}
                title={label}
                onClick={toggleFavorite}
                disabled={busy}>
                <Star size={16} fill={saved ? 'currentColor' : 'none'} />
              </Button>
            </div>
          );
        })}
      </div>
    </section>
  );
};

export const StickerBrowser = ({ tab, onTab, onChoose }: Props) => {
  const { library, unavailable, remember, add, remove } = useStickerLibrary();
  const gifs = useGifLibrary();
  const online = useGifSearch(tab === 'GIF');
  const favorites = useMemo(
    () => new Set(gifs.favorites.map(item => item.id)),
    [gifs.favorites],
  );
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('');
  const [active, setActive] = useState('');
  const [management, setManagement] = useState<true | StickerPack>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const scroller = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const destination = useRef<{
    onChoose: Props['onChoose'];
    onTab: Props['onTab'];
  } | null>(null);
  const onlyFavorites = active === 'favorites';
  const shelves = useMemo(
    () =>
      stickerShelves(
        library,
        tab,
        query,
        filter,
        tab === 'GIF'
          ? {
              recent: gifs.recent,
              favorites: gifs.favorites,
              pendingFavorites: gifs.pendingFavorites,
              cached: online.cached,
              online: online.results.items,
              onlyFavorites,
            }
          : undefined,
      ),
    [
      library,
      tab,
      query,
      filter,
      gifs.recent,
      gifs.favorites,
      gifs.pendingFavorites,
      online.cached,
      online.results.items,
      onlyFavorites,
    ],
  );
  const allPacks = useMemo(
    () =>
      stickerShelves(library, tab, '', '').filter(pack => pack.id !== 'recent'),
    [library, tab],
  );
  useLayoutEffect(() => {
    destination.current = { onChoose, onTab };
    return () => {
      destination.current = null;
    };
  }, [onChoose, onTab]);
  const search = (event: ChangeEvent<HTMLInputElement>) => {
    online.reset();
    setError('');
    setQuery(event.target.value);
    setFilter('');
    setActive('');
    if (scroller.current) scroller.current.scrollTop = 0;
  };
  const clear = () => {
    online.reset();
    setError('');
    setQuery('');
    setFilter('');
    setActive('');
    if (scroller.current) scroller.current.scrollTop = 0;
  };
  const request = () => {
    online.request(query);
    if (scroller.current) scroller.current.scrollTop = 0;
  };
  const submit = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== 'Enter' || event.nativeEvent.isComposing || tab !== 'GIF')
      return;
    event.preventDefault();
    event.stopPropagation();
    if (query.trim() && !online.results.loading) request();
  };
  const accept = () => {
    online.accept(query);
    input.current?.focus({ preventScroll: true });
  };
  const disable = () => {
    online.disable();
    input.current?.focus({ preventScroll: true });
  };
  const manage = () => {
    online.disable();
    setManagement(true);
  };
  const removePack = (id: string) => {
    online.disable();
    setManagement(library.packs.find(pack => pack.id === id));
  };
  const back = () => {
    setManagement(undefined);
    clear();
  };
  const install = async (draft: StickerDraft) => {
    await add(draft);
    if (!draft.pack.items.some(item => isGif(item) === (tab === 'GIF')))
      destination.current?.onTab(tab === 'GIF' ? 'Sticker' : 'GIF');
  };
  const choose = async (item: Choice) => {
    if (busy) return;
    setError('');
    setBusy(true);
    try {
      const file = await readPickerFile(item);
      if (!destination.current?.onChoose) return;
      const gif = gifMetadata(item);
      if (gif) gifs.remember(gif, item.symbol ? undefined : file);
      else if (!('source' in item)) remember(item);
      destination.current.onChoose(file);
    } catch {
      setError('Impossibile preparare il file da inviare.');
    } finally {
      if (destination.current) setBusy(false);
    }
  };

  const toggleFavorite = async (item: Choice) => {
    const gif = gifMetadata(item);
    if (busy || !gif) return;
    const saved = favorites.has(item.id);
    if (!saved && favorites.size >= MAX_FAVORITE_GIFS) {
      setError(
        'Puoi salvare fino a ' +
          MAX_FAVORITE_GIFS +
          ' GIF. Rimuovi una preferita per aggiungerne un’altra.',
      );
      return;
    }
    setBusy(true);
    setError('');
    try {
      const file =
        saved || item.symbol ? undefined : await readPickerFile(item);
      if (destination.current) await gifs.toggleFavorite(gif, file);
    } catch {
      setError('Impossibile aggiornare le GIF preferite.');
    } finally {
      if (destination.current) setBusy(false);
    }
  };

  const jump = (id: string) => {
    clear();
    setActive(id);
    requestAnimationFrame(() => {
      const container = scroller.current;
      if (!container) return;
      const section = container.querySelector<HTMLElement>(
        '[data-pack="' + id + '"]',
      );
      container.scrollTop = section?.offsetTop ?? 0;
    });
  };
  const recent = () => jump('recent');
  const showFavorites = () => {
    clear();
    if (!onlyFavorites) setActive('favorites');
  };
  const trackScroll = () => {
    const node = scroller.current;
    if (!node || query || filter || onlyFavorites) return;
    if (
      node.scrollTop > 0 &&
      node.scrollHeight - node.clientHeight - node.scrollTop <= 1
    ) {
      setActive(shelves.at(-1)?.id ?? '');
      return;
    }
    let current = shelves[0]?.id;
    for (const section of Array.from(
      node.querySelectorAll<HTMLElement>('[data-pack]'),
    )) {
      if (section.offsetTop > node.scrollTop + 12) break;
      if (section.dataset.pack) current = section.dataset.pack;
    }
    setActive(current);
  };

  if (management)
    return (
      <StickerPacks
        packs={library.packs}
        target={management === true ? undefined : management}
        onBack={back}
        onAdd={install}
        onRemove={remove}
        onChoose={onChoose}
      />
    );

  const selected = active || shelves[0]?.id;
  return (
    <div className="sticker-browser">
      <div className="sticker-search">
        <Search size={17} aria-hidden="true" />
        <TextInput
          ref={input}
          aria-label={tab === 'GIF' ? 'Cerca GIF' : 'Cerca sticker'}
          type="search"
          placeholder="Cerca"
          autoComplete="off"
          spellCheck={false}
          autoCorrect="off"
          value={query}
          onChange={search}
          onKeyDown={submit}
          maxLength={80}
        />
        {query ? (
          <Button variant="ghost" aria-label="Cancella ricerca" onClick={clear}>
            <X size={18} />
          </Button>
        ) : (
          <div className="sticker-filters">
            {reactions.map(([name, Icon]) => {
              const toggle = () => {
                clear();
                if (filter !== name) setFilter(name);
              };
              return (
                <Button
                  key={name}
                  variant="ghost"
                  aria-label={name}
                  title={name}
                  aria-pressed={name === filter}
                  onClick={toggle}>
                  <Icon size={20} />
                </Button>
              );
            })}
          </div>
        )}
      </div>
      {tab === 'GIF' && online.consent !== 'asking' && (
        <div className="gif-search-actions">
          <Button
            variant="ghost"
            onClick={request}
            disabled={
              online.results.loading ||
              (online.consent === 'on' && !query.trim())
            }>
            <Globe size={16} /> Cerca online
          </Button>
          {online.consent === 'on' && (
            <Button
              variant="ghost"
              aria-label="Disattiva ricerca online"
              onClick={disable}>
              Disattiva
            </Button>
          )}
        </div>
      )}
      <div className="sticker-scroll" ref={scroller} onScroll={trackScroll}>
        {online.consent === 'asking' ? (
          <GifConsent
            hasQuery={!!query.trim()}
            onAccept={accept}
            onCancel={disable}
          />
        ) : (
          <>
            {online.results.loading && <p role="status">Ricerca online…</p>}
            {online.results.message && (
              <p role="status">{online.results.message}</p>
            )}
            {unavailable && (
              <p role="alert">Pacchetti personali non disponibili.</p>
            )}
            {active === 'recent' && shelves[0]?.id !== 'recent' && (
              <p role="status">Nessun elemento recente</p>
            )}
            {!shelves.length &&
              !online.results.loading &&
              !online.results.message && (
                <p role="status">
                  {onlyFavorites ? 'Nessuna GIF preferita' : 'Nessun risultato'}
                </p>
              )}
            {shelves.map(pack => (
              <Tiles
                key={pack.id}
                pack={pack}
                gif={tab === 'GIF'}
                busy={busy}
                favorites={favorites}
                onFavorite={toggleFavorite}
                onPick={onChoose && choose}
                onRemove={removePack}
              />
            ))}
          </>
        )}
      </div>
      {error && <p role="alert">{error}</p>}
      <footer>
        <Button
          variant="ghost"
          title="Gestisci pacchetti"
          aria-label="Gestisci pacchetti"
          onClick={manage}
          disabled={busy}>
          <Settings size={21} />
        </Button>
        <Button
          variant="ghost"
          aria-label="Recenti"
          title="Recenti"
          onClick={recent}
          aria-pressed={selected === 'recent'}>
          <Clock3 size={21} />
        </Button>
        {tab === 'GIF' && (
          <Button
            variant="ghost"
            aria-label="Preferite"
            title="Preferite"
            onClick={showFavorites}
            aria-pressed={onlyFavorites}>
            <Star size={21} />
          </Button>
        )}
        <div className="sticker-packs">
          {allPacks.map(pack => {
            const navigate = () => jump(pack.id);
            return (
              <Button
                variant="ghost"
                key={pack.id}
                onClick={navigate}
                aria-label={pack.name}
                title={pack.name}
                aria-pressed={selected === pack.id}>
                <StickerImage item={pack.items[0]} />
              </Button>
            );
          })}
        </div>
      </footer>
    </div>
  );
};
