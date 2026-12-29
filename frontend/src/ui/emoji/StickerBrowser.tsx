import {
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
} from 'react';
import {
  Clock3,
  Hand,
  Heart,
  PartyPopper,
  Search,
  Settings,
  Smile,
  ThumbsDown,
  ThumbsUp,
  X,
} from 'lucide-react';
import {
  readStickerFile,
  useStickerLibrary,
} from '../../application/hooks/useStickerLibrary';
import { isGif, type StickerPack } from '../../domain/sticker';
import { createSticker } from '../../infrastructure/media/sticker';
import type { StickerDraft } from '../../infrastructure/media/stickerImport';
import { Button } from '../kit/Button';
import { TextInput } from '../kit/Fields';
import {
  stickerShelves,
  type Choice,
  type MediaTab,
  type Shelf,
} from './stickerCatalog';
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
  busy,
  onPick,
  onRemove,
}: {
  pack: Shelf;
  gif: boolean;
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
          const ratio = Math.min(2, Math.max(0.65, item.width / item.height));
          return (
            <Button
              key={item.id}
              variant="ghost"
              aria-label={'Invia ' + item.title}
              title={item.title}
              onClick={choose}
              disabled={busy || !onPick}
              style={
                gif ? { flexBasis: ratio * 92, flexGrow: ratio } : undefined
              }>
              <StickerImage item={item} />
            </Button>
          );
        })}
      </div>
    </section>
  );
};

export const StickerBrowser = ({ tab, onTab, onChoose }: Props) => {
  const { library, unavailable, remember, add, remove } = useStickerLibrary();
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('');
  const [active, setActive] = useState('');
  const [management, setManagement] = useState<true | StickerPack>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const scroller = useRef<HTMLDivElement>(null);
  const destination = useRef<{
    onChoose: Props['onChoose'];
    onTab: Props['onTab'];
  } | null>(null);
  const shelves = useMemo(
    () => stickerShelves(library, tab, query, filter),
    [library, tab, query, filter],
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
    setQuery(event.target.value);
    setFilter('');
    setActive('');
    if (scroller.current) scroller.current.scrollTop = 0;
  };
  const clear = () => {
    setQuery('');
    setFilter('');
    setActive('');
    if (scroller.current) scroller.current.scrollTop = 0;
  };
  const manage = () => setManagement(true);
  const removePack = (id: string) =>
    setManagement(library.packs.find(pack => pack.id === id));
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
      const file = item.symbol
        ? await createSticker(item.symbol, item.title, isGif(item))
        : await readStickerFile(item);
      if (!destination.current?.onChoose) return;
      remember(item);
      destination.current.onChoose(file);
    } catch {
      setError('Impossibile preparare il file da inviare.');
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
  const trackScroll = () => {
    const node = scroller.current;
    if (!node || query || filter) return;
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
          aria-label={tab === 'GIF' ? 'Cerca GIF' : 'Cerca sticker'}
          type="search"
          placeholder="Cerca"
          autoComplete="off"
          value={query}
          onChange={search}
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
      <div className="sticker-scroll" ref={scroller} onScroll={trackScroll}>
        {unavailable && (
          <p role="alert">Pacchetti personali non disponibili.</p>
        )}
        {active === 'recent' && shelves[0]?.id !== 'recent' && (
          <p role="status">Nessun elemento recente</p>
        )}
        {shelves.length === 0 && <p role="status">Nessun risultato</p>}
        {shelves.map(pack => (
          <Tiles
            key={pack.id}
            pack={pack}
            gif={tab === 'GIF'}
            busy={busy}
            onPick={onChoose && choose}
            onRemove={removePack}
          />
        ))}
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
