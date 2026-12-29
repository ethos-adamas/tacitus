import { isGif, type Sticker, type StickerLibrary } from '../../domain/sticker';

export type Choice = Sticker & { symbol?: string; tags?: string };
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
const normalize = (text: string) =>
  text.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '');

export const stickerShelves = (
  library: StickerLibrary,
  tab: MediaTab,
  query: string,
  filter: string,
): Shelf[] => {
  const personal = library.packs.map(pack => ({
    ...pack,
    removable: true,
    items: pack.items.filter(item => isGif(item) === (tab === 'GIF')),
  }));
  const shelves = [...personal, ...catalogs[tab]].filter(
    pack => pack.items.length,
  );
  const search = normalize(query.trim());
  if (search || filter) {
    return shelves
      .map(pack => ({
        ...pack,
        items: pack.items.filter((item: Choice) => {
          const label = normalize(
            [item.title, item.symbol, item.tags, pack.name].join(' '),
          );
          return (
            label.includes(search) &&
            (!filter || label.split(/\s+/).includes(normalize(filter)))
          );
        }),
      }))
      .filter(pack => pack.items.length);
  }
  const byId = new Map(
    shelves.flatMap(pack => pack.items.map(item => [item.id, item] as const)),
  );
  const recent = library.recent.flatMap(id => byId.get(id) ?? []);
  return recent.length
    ? [{ id: 'recent', name: 'Recenti', items: recent }, ...shelves]
    : shelves;
};
