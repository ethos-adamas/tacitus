import type { TacitusId } from './tacitusId';

export const MAX_FOTO_PROFILO_BYTES = 16_000;
export const MAX_FOTO_PROFILO_LATO = 192;

export type FotoProfilo = {
  epoca: number;
  numero: number;
  id: string;
  webp: string | null;
};

export type ArchivioFotoProfilo = {
  perIdentita: Record<TacitusId, FotoProfilo>;
  dispositiviAbilitati: Record<TacitusId, string[]>;
  consegne?: Record<TacitusId, Array<{ deviceId: string; id: string }>>;
};

export const fotoGiaAccodata = (
  archivio: ArchivioFotoProfilo,
  peer: TacitusId,
  deviceId: string,
  id: string,
): boolean =>
  archivio.consegne?.[peer]?.some(
    entry => entry.deviceId === deviceId && entry.id === id,
  ) === true;

// Removing advances the epoch. Even many offline replacements based on the
// previous epoch cannot bring a removed photo back. A fresh upload can.
export const nuovaFotoProfilo = (
  precedente: FotoProfilo | undefined,
  webp: string | null,
  id: string,
): FotoProfilo => ({
  epoca: (precedente?.epoca ?? 0) + (webp === null ? 1 : 0),
  numero: webp === null ? 0 : (precedente?.numero ?? 0) + 1,
  id,
  webp,
});

export const fotoPiuRecente = (
  prossima: FotoProfilo,
  corrente?: FotoProfilo,
): boolean => {
  if (!corrente) return true;
  if (prossima.epoca !== corrente.epoca) return prossima.epoca > corrente.epoca;
  if (prossima.numero !== corrente.numero)
    return prossima.numero > corrente.numero;
  return prossima.id > corrente.id;
};
