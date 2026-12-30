import type { Gif } from '../../domain/gif';
import {
  isGif,
  RECENT_PER_TYPE,
  type Sticker,
  type StickerLibrary,
} from '../../domain/sticker';
import type { GifPreview } from '../../infrastructure/media/gifProxy';

export type Choice = (
  | Sticker
  | (Gif & { source: 'saved' | 'cache' | 'pending' })
  | (Gif & { source: 'online'; file: File })
) & { symbol?: string; tags?: string };

export const gifMetadata = ({
  id,
  title,
  mimeType,
  width,
  height,
  size,
}: Choice): Gif | undefined =>
  mimeType === 'image/gif' || mimeType === 'video/mp4'
    ? { id, title, mimeType, width, height, size }
    : undefined;
export type Shelf = {
  id: string;
  name: string;
  items: Choice[];
  removable?: boolean;
};
export type MediaTab = 'Sticker' | 'GIF';

const collections: [string, string, [string, string, string][]][] = [
  [
    'reactions',
    'Reazioni',
    [
      ['👋', 'Ciao', 'saluti mano hello wave'],
      ['😍', 'Adoro', 'amore cuore love'],
      ['🤝', 'Affare fatto', 'bravo ok sì'],
      ['🤔', 'Mmm…', 'dubbio non so'],
      ['🥳', 'Evviva!', 'festa auguri party'],
      ['💪', 'Forza!', 'bravo successo sì'],
      ['🫶', 'Grazie', 'cuore amore grazie thanks'],
      ['😴', 'Buonanotte', 'ciao sonno notte'],
      ['☕', 'Pausa?', 'caffè buongiorno'],
      ['🙅', 'No!', 'disaccordo no grazie'],
    ],
  ],
  [
    'cats',
    'Gatti',
    [
      ['😹', 'Ahah!', 'sorrisi riso ridere lol'],
      ['🙀', 'Aiuto!', 'paura sorpresa no'],
      ['😻', 'Che bello!', 'amore cuore love'],
      ['😿', 'Sob', 'triste tristezza lacrime no'],
      ['😼', 'Lo sapevo', 'ironia sì'],
      ['😸', 'Ehilà!', 'sorrisi felice ciao'],
      ['😾', 'Uffa!', 'rabbia arrabbiato no'],
      ['😺', 'Sì!', 'sorrisi ok bravo'],
      ['😽', 'Baci', 'amore cuore ciao'],
      ['🐱', 'Miao!', 'saluti ciao'],
    ],
  ],
  [
    'party',
    'Festa',
    [
      ['🎉', 'Auguri!', 'festa compleanno party'],
      ['🎂', 'Esprimi un desiderio', 'festa compleanno torta'],
      ['💝', 'Per te', 'cuore amore regalo love'],
      ['🎈', 'Si vola!', 'festa palloncino'],
      ['🏆', 'Grande!', 'bravo primo sì'],
      ['🎊', 'Sorpresa!', 'festa coriandoli'],
      ['🥂', 'Cin cin!', 'festa brindisi'],
      ['🪩', 'Si balla!', 'festa musica danza'],
      ['🎁', 'Tanti auguri', 'festa regalo'],
      ['🎸', 'Rock!', 'musica bravo sì'],
    ],
  ],
];

const builtIn = (gif: boolean): Shelf[] =>
  collections.map(([id, name, designs]) => ({
    id,
    name,
    items: designs.map(([symbol, title, tags], index) => ({
      id: (gif ? 'gif-' : 'sticker-') + id + '-' + index,
      title,
      symbol,
      tags,
      mimeType: gif ? 'image/gif' : 'image/png',
      width: 192,
      height: 192,
      size: 0,
    })),
  }));

const catalogs = { Sticker: builtIn(false), GIF: builtIn(true) };
const illustrations = new Map(
  catalogs.GIF.flatMap(pack =>
    pack.items.map(item => [item.id, item] as const),
  ),
);
const savedChoice = (item: Gif): Choice | [] =>
  item.size === 0
    ? (illustrations.get(item.id) ?? [])
    : { ...item, source: 'saved' };

type GifShelves = {
  favorites: Gif[];
  pendingFavorites: ReadonlySet<string>;
  recent: Gif[];
  cached: Gif[];
  online: GifPreview[];
  onlyFavorites: boolean;
};
const normalize = (text: string) =>
  text.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '');

const gifResults = (
  matches: Shelf[],
  previews: Choice[],
  search: string,
): Shelf[] => {
  // Keep the first local match in place and mix in the ranked suggestions.
  // A favorite, cached copy and suggestion can all refer to the same GIF.
  const direct: Choice[] = [];
  const related: Choice[] = [];
  for (const pack of matches) {
    for (const item of pack.items) {
      if (normalize(item.title).includes(search)) direct.push(item);
      else related.push(item);
    }
  }
  const local = [...direct, ...related];
  const items = new Map<string, Choice>();
  for (let i = 0; i < Math.max(local.length, previews.length); i++) {
    if (local[i]) items.set(local[i].id, local[i]);
    if (previews[i]) items.set(previews[i].id, previews[i]);
  }
  return items.size
    ? [{ id: 'results', name: 'Risultati GIF', items: [...items.values()] }]
    : [];
};

const gifKeywords = (item: Choice, pack: Shelf) => {
  if (pack.id === 'cats' || item.id === 'tc-gatto')
    return 'gatto gatti cat cats';
  if (item.id === 'tc-cane') return 'cane cani dog dogs';
  return item.id.startsWith('tc-') ? item.id.slice(3) : '';
};

export const stickerShelves = (
  library: StickerLibrary,
  tab: MediaTab,
  query: string,
  filter: string,
  gifs?: GifShelves,
): Shelf[] => {
  const favorites: Choice[] =
    gifs?.favorites.map(item => {
      if (
        gifs.pendingFavorites.has(item.id) ||
        (!item.size && !illustrations.has(item.id))
      )
        return { ...item, source: 'pending' };
      return illustrations.get(item.id) ?? { ...item, source: 'saved' };
    }) ?? [];
  if (gifs?.onlyFavorites)
    return favorites.length
      ? [{ id: 'favorites', name: 'Preferite', items: favorites }]
      : [];
  const personal = library.packs.map(pack => ({
    ...pack,
    removable: true,
    items: pack.items.filter(item => isGif(item) === (tab === 'GIF')),
  }));
  const shelves: Shelf[] = [...personal, ...catalogs[tab]].filter(
    pack => pack.items.length,
  );
  const byId = new Map(
    shelves.flatMap(pack => pack.items.map(item => [item.id, item] as const)),
  );
  const recent = gifs?.recent.flatMap(savedChoice) ?? [];
  const recentIds = new Set(recent.map(item => item.id));
  for (const id of library.recent) {
    const item = byId.get(id);
    if (item && !recentIds.has(id) && recent.length < RECENT_PER_TYPE)
      recent.push(item);
  }
  const online = new Map(
    gifs?.online.map(
      ({ item, file }) =>
        [item.id, { ...item, source: 'online' as const, file }] as const,
    ),
  );
  const local = new Map<string, Choice>();
  if (gifs) {
    for (const item of gifs.cached)
      if (!online.has(item.id))
        local.set(item.id, { ...item, source: 'cache' });
    for (const item of [...favorites, ...recent]) {
      if ('source' in item && item.source === 'pending') continue;
      if (!byId.has(item.id) && !online.has(item.id)) local.set(item.id, item);
    }
    if (local.size)
      shelves.push({
        id: 'local',
        name: 'Altre GIF',
        items: [...local.values()],
      });
  }
  const search = normalize(query.trim());
  if (search || filter) {
    const matches = shelves
      .map(pack => ({
        ...pack,
        items: pack.items.filter((item: Choice) => {
          const label = normalize(
            [
              item.title,
              item.symbol,
              item.tags,
              pack.name,
              tab === 'GIF' ? gifKeywords(item, pack) : '',
            ].join(' '),
          );
          return (
            label.includes(search) &&
            (!filter || label.split(/\s+/).includes(normalize(filter)))
          );
        }),
      }))
      .filter(pack => pack.items.length);
    if (tab === 'GIF') return gifResults(matches, [...online.values()], search);
    return matches;
  }
  return recent.length
    ? [{ id: 'recent', name: 'Recenti', items: recent }, ...shelves]
    : shelves;
};
