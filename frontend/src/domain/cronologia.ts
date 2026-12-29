import type { Messaggio } from './messaggi';

type Voce = Pick<Messaggio, 'id' | 'direzione' | 'creatoIl'> & {
  mittenteId?: string;
};
const sameDay = (a: Date, b: Date) =>
  a.getFullYear() === b.getFullYear() &&
  a.getMonth() === b.getMonth() &&
  a.getDate() === b.getDate();
const dataEstesa = new Intl.DateTimeFormat('it-IT', { dateStyle: 'long' });

export const stessoBlocco = (a: Voce | undefined, b: Voce | undefined) =>
  !!a &&
  !!b &&
  a.direzione === b.direzione &&
  a.mittenteId === b.mittenteId &&
  Math.abs(a.creatoIl - b.creatoIl) <= 300_000 &&
  sameDay(new Date(a.creatoIl), new Date(b.creatoIl));

export const intestazioneGiorno = (time: number, now = new Date()) => {
  const day = new Date(time);
  if (sameDay(day, now)) return 'Oggi';
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  return sameDay(day, yesterday) ? 'Ieri' : dataEstesa.format(day);
};

export const primoNonLetto = ({
  messaggi,
  nonLetti,
  reazioniNelContatore = 0,
}: {
  messaggi: readonly Voce[];
  nonLetti: number;
  reazioniNelContatore?: number;
}) => {
  nonLetti -= reazioniNelContatore;
  if (nonLetti <= 0) return undefined;
  for (let i = messaggi.length - 1; i >= 0; i--) {
    const item = messaggi[i];
    if (item.direzione === 'ricevuto' && --nonLetti === 0) return item.id;
  }
  return undefined;
};

export const disposizioneMessaggio = (
  prev: Voce | undefined,
  current: Voce,
  next: Voce | undefined,
  unreadId?: string,
) => ({
  dayLabel:
    !prev || !sameDay(new Date(prev.creatoIl), new Date(current.creatoIl))
      ? intestazioneGiorno(current.creatoIl)
      : undefined,
  firstUnread: current.id === unreadId,
  showTimestamp:
    !stessoBlocco(current, next) || (next?.id === unreadId && !!unreadId),
});
