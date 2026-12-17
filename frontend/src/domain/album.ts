import type { TacitusId } from './tacitusId';

export type ConsensoFoto = 'ask' | 'allow' | 'block';

export type PreferenzeAlbum = {
  abilitate: boolean;
  contatti: Record<TacitusId, ConsensoFoto>;
};
