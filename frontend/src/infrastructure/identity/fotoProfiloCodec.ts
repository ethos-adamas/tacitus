import {
  MAX_FOTO_PROFILO_BYTES,
  MAX_FOTO_PROFILO_LATO,
  type ArchivioFotoProfilo,
  type FotoProfilo,
} from '../../domain/fotoProfilo';
import { parseTacitusId } from '../../domain/tacitusId';
import { validateWebP } from '../album/album';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export const codificaFotoProfilo = (bytes: Uint8Array): string => {
  if (bytes.length > MAX_FOTO_PROFILO_BYTES)
    throw new Error('Foto del profilo troppo grande.');
  validateWebP(bytes, {
    allowIccp: false,
    maxSide: MAX_FOTO_PROFILO_LATO,
    square: true,
  });
  return btoa(String.fromCharCode(...bytes));
};

const isCounter = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

export const isFotoProfiloId = (id: unknown): id is string =>
  typeof id === 'string' &&
  /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id);

const isDeviceId = (id: unknown): id is string =>
  typeof id === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(id);

export const parseFotoProfilo = (value: unknown): FotoProfilo | undefined => {
  if (!isRecord(value)) return;
  const { epoca, numero, id, webp } = value;
  if (!isCounter(epoca) || !isCounter(numero) || !isFotoProfiloId(id)) return;
  if (webp === null)
    return epoca > 0 && numero === 0 ? { epoca, numero, id, webp } : undefined;
  if (
    numero === 0 ||
    typeof webp !== 'string' ||
    webp.length > 4 * Math.ceil(MAX_FOTO_PROFILO_BYTES / 3)
  )
    return;
  try {
    const bytes = Uint8Array.from(atob(webp), char => char.charCodeAt(0));
    if (codificaFotoProfilo(bytes) === webp) return { epoca, numero, id, webp };
  } catch {
    // An invalid image must never invalidate a conversation or a sync batch.
  }
};

export const parseArchivioFotoProfilo = (
  value: unknown,
): ArchivioFotoProfilo | undefined => {
  if (
    !isRecord(value) ||
    !isRecord(value.perIdentita) ||
    !isRecord(value.dispositiviAbilitati)
  )
    return;
  const archivio: ArchivioFotoProfilo = {
    perIdentita: {},
    dispositiviAbilitati: {},
  };
  for (const [id, raw] of Object.entries(value.perIdentita)) {
    try {
      const ownerId = parseTacitusId(id);
      const foto = parseFotoProfilo(raw);
      if (foto) archivio.perIdentita[ownerId] = foto;
    } catch {
      continue;
    }
  }
  for (const [id, devices] of Object.entries(value.dispositiviAbilitati)) {
    if (
      !Array.isArray(devices) ||
      devices.length > 5 ||
      !devices.every(isDeviceId)
    )
      continue;
    try {
      archivio.dispositiviAbilitati[parseTacitusId(id)] = devices;
    } catch {
      continue;
    }
  }
  if (isRecord(value.consegne)) {
    archivio.consegne = {};
    for (const [id, entries] of Object.entries(value.consegne)) {
      if (!Array.isArray(entries) || entries.length > 5) continue;
      try {
        archivio.consegne[parseTacitusId(id)] = entries.flatMap(entry =>
          isRecord(entry) &&
          isDeviceId(entry.deviceId) &&
          isFotoProfiloId(entry.id)
            ? [{ deviceId: entry.deviceId, id: entry.id }]
            : [],
        );
      } catch {
        continue;
      }
    }
  }
  return archivio;
};
