import type { TacitusId } from './tacitusId';

export type Tema = 'light' | 'dark' | 'retro' | 'evangelion';
export type SceltaTema = Tema | 'system';

export type PermessoNotifiche =
  'default' | 'granted' | 'denied' | 'unsupported';

export type MuteChat = number | 'sempre';

export const isChatSilenziata = (
  mute: MuteChat | undefined,
  now = Date.now(),
): boolean => mute === 'sempre' || (mute !== undefined && mute > now);

export type PreferenzeChat = {
  silenziaContatti: Record<TacitusId, MuteChat>;
  ultraPrivacy: boolean;
  anteprimaUltimoMessaggio: boolean;
  ricercaGifOnline?: boolean;
};
