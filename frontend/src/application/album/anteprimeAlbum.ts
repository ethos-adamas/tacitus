import { isAnyOf } from '@reduxjs/toolkit';
import type { GroupId } from '../../domain/gruppi';
import type { TacitusId } from '../../domain/tacitusId';
import { MAX_IMAGES, prepareImages } from '../../infrastructure/album/album';
import { toBase64Url } from '../../infrastructure/encoding/base64Url';
import {
  anteprimaAlbumAggiornata,
  anteprimaAlbumEliminata,
  anteprimeAlbumSvuotate,
  invioAlbumRifiutato,
  type AnteprimaAlbumMeta,
} from '../store/albumSlice';
import {
  contattoBloccato,
  contattoRimosso,
  gruppoSciolto,
  membroGruppoRimosso,
} from '../store/eventi';
import { erroreMostrato } from '../store/feedbackSlice';
import {
  gruppoEliminatoLocalmente,
  gruppoStatoCambiato,
} from '../store/gruppiSlice';
import { identitaLocaleAssente } from '../store/identitaLocaleSlice';
import type { StartListening } from '../store/listenerMiddleware';
import type { AppStore, RootState } from '../store/rootReducer';
import { inviaAlbum } from './trasferimentiAlbum';
import { inviaAlbumGruppo } from './trasferimentiAlbumGruppo';

export type SavePersonalAlbum = (
  images: Uint8Array[],
  caption?: string,
) => Promise<boolean>;
export type AlbumScope = 'contatto' | 'gruppo' | SavePersonalAlbum;
type AlbumScopeId = TacitusId | GroupId;
type FotoAnteprima = {
  id: string;
  bytes: Uint8Array;
  src: string;
  isObjectUrl: boolean;
};
type RecordAnteprima = {
  foto: FotoAnteprima[];
  view: readonly { id: string; src: string }[];
  preparazione?: symbol;
  pending?: File[];
  batchSize?: number;
  invio?: symbol;
};

const anteprime = new Map<AlbumScopeId, RecordAnteprima>();
const fotoVuote: readonly { id: string; src: string }[] = [];
let appStore: Pick<AppStore, 'dispatch' | 'getState'> | undefined;

const revokePhoto = (foto: FotoAnteprima): void => {
  if (
    foto.isObjectUrl &&
    typeof URL !== 'undefined' &&
    typeof URL.revokeObjectURL === 'function'
  ) {
    URL.revokeObjectURL(foto.src);
  }
};

const revokePhotos = (fotos: readonly FotoAnteprima[]): void => {
  for (const foto of fotos) {
    revokePhoto(foto);
  }
};

const setRecordPhotos = (
  record: RecordAnteprima,
  fotos: FotoAnteprima[],
): void => {
  record.foto = fotos;
  record.view =
    fotos.length === 0 ? fotoVuote : fotos.map(({ id, src }) => ({ id, src }));
};

// ponytail: memoria proporzionale alle anteprime per Contatto o Gruppo, senza espulsione automatica; un budget globale richiede una decisione di prodotto.

const report = (reason: unknown) => {
  appStore?.dispatch(
    erroreMostrato(
      reason instanceof Error
        ? reason.message
        : 'Operazione foto non riuscita.',
    ),
  );
};

const metadata = (record: RecordAnteprima): AnteprimaAlbumMeta => ({
  fotoIds: record.foto.map(foto => foto.id),
  preparazione: record.preparazione !== undefined,
  invio: record.invio !== undefined,
});

const publish = (scopeId: AlbumScopeId, record: RecordAnteprima) => {
  if (!record.foto.length && !record.preparazione && !record.invio) {
    anteprime.delete(scopeId);
    appStore?.dispatch(anteprimaAlbumEliminata(scopeId));
    return;
  }
  appStore?.dispatch(
    anteprimaAlbumAggiornata({
      tacitusId: scopeId,
      anteprima: metadata(record),
    }),
  );
};

const requireStore = (): Pick<AppStore, 'dispatch' | 'getState'> => {
  if (!appStore) throw new Error('Anteprima album non registrata.');
  return appStore;
};

const currentRecord = (scopeId: AlbumScopeId) => anteprime.get(scopeId);

const requireScopeReady = (
  state: RootState,
  scopeId: AlbumScopeId,
  scope: AlbumScope,
): void => {
  if (typeof scope === 'function') {
    if (
      state.identitaLocale.stato !== 'pronta' ||
      state.identitaLocale.identita.tacitusId !== scopeId
    )
      throw new Error('Identità non pronta.');
    return;
  }
  if (scope === 'gruppo') {
    const gruppo = state.gruppi.perGruppo[scopeId as GroupId];
    if (!gruppo || gruppo.stato !== 'attivo') {
      throw new Error('Il gruppo non è attivo.');
    }
    if (
      state.connessioneRelay === 'online'
        ? state.gruppi.prontiPerGruppo[scopeId as GroupId] !== true
        : Object.keys(gruppo.membri).length < 2
    ) {
      throw new Error('Nessun altro membro pronto a ricevere nel gruppo.');
    }
    return;
  }
  if (!state.relazioni.contatti[scopeId as TacitusId]) {
    throw new Error('Contatto non disponibile.');
  }
  const offlineCapable =
    state.relazioni.relazioni[scopeId as TacitusId]?.offlineCapable;
  if (
    !offlineCapable &&
    state.sessioniSicure[scopeId as TacitusId] !== 'pronta'
  ) {
    throw new Error('Connessione protetta non pronta.');
  }
  if (
    state.presenzeContatti[scopeId as TacitusId] !== 'online' &&
    !offlineCapable
  ) {
    throw new Error('Questo contatto deve essere online per ricevere le foto.');
  }
};

const preflight = (
  state: RootState,
  scopeId: AlbumScopeId,
  files: File[],
  scope: AlbumScope,
): RecordAnteprima => {
  if (state.identitaLocale.stato !== 'pronta') {
    throw new Error('Identità non pronta.');
  }
  requireScopeReady(state, scopeId, scope);
  if (state.album.progresso[scopeId]) {
    throw new Error('Album in trasferimento.');
  }
  const record = currentRecord(scopeId);
  if (record?.preparazione) {
    throw new Error('Attendi la preparazione delle foto.');
  }
  if (record?.invio) {
    throw new Error('Attendi la fine dell’album in uscita.');
  }
  if (record && record.foto.length + files.length > MAX_IMAGES) {
    const remaining = MAX_IMAGES - record.foto.length;
    if (remaining > 0) {
      throw new Error(`Puoi aggiungere ancora ${remaining} foto.`);
    }
    throw new Error(`L’album può contenere al massimo ${MAX_IMAGES} foto.`);
  }
  return record ?? { foto: [], view: fotoVuote };
};

const addPhotoRecord = (bytes: Uint8Array): FotoAnteprima => {
  if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
    try {
      const blobBytes =
        bytes.buffer instanceof ArrayBuffer
          ? (bytes as Uint8Array<ArrayBuffer>)
          : new Uint8Array(bytes);
      const objectUrl = URL.createObjectURL(
        new Blob([blobBytes], { type: 'image/webp' }),
      );
      if (typeof objectUrl === 'string' && objectUrl.length > 0) {
        return {
          id: crypto.randomUUID(),
          bytes,
          src: objectUrl,
          isObjectUrl: true,
        };
      }
    } catch {
      // Fallback to data URL in environments where Blob/createObjectURL mismatch (e.g. jsdom).
    }
  }
  const encoded = toBase64Url(bytes).replace(/-/g, '+').replace(/_/g, '/');
  return {
    id: crypto.randomUUID(),
    bytes,
    src: `data:image/webp;base64,${encoded}`,
    isObjectUrl: false,
  };
};

export const aggiungiFoto = async (
  scopeId: AlbumScopeId,
  files: File[],
  scope: AlbumScope = 'contatto',
): Promise<void> => {
  if (!files.length) return;
  const active = currentRecord(scopeId);
  if (active?.preparazione) {
    const queued = active.pending ?? [];
    if (
      active.foto.length +
        (active.batchSize ?? 0) +
        queued.length +
        files.length >
      MAX_IMAGES
    ) {
      report(new Error('L’album può contenere al massimo 10 foto.'));
    } else active.pending = [...queued, ...files];
    return;
  }
  let record: RecordAnteprima;
  try {
    const store = requireStore();
    record = preflight(store.getState(), scopeId, files, scope);
  } catch (reason) {
    report(reason);
    return;
  }
  const token = Symbol('preparazione');
  const nextRecord = record === currentRecord(scopeId) ? record : { ...record };
  nextRecord.preparazione = token;
  anteprime.set(scopeId, nextRecord);
  publish(scopeId, nextRecord);
  try {
    let batch: File[] | undefined = files;
    while (batch?.length) {
      nextRecord.batchSize = batch.length;
      try {
        const prepared = await prepareImages(batch);
        if (
          anteprime.get(scopeId) !== nextRecord ||
          nextRecord.preparazione !== token
        )
          return;
        setRecordPhotos(nextRecord, [
          ...nextRecord.foto,
          ...prepared.map(addPhotoRecord),
        ]);
      } catch (reason) {
        if (
          anteprime.get(scopeId) !== nextRecord ||
          nextRecord.preparazione !== token
        )
          return;
        report(reason);
      }
      batch = nextRecord.pending;
      delete nextRecord.pending;
    }
  } finally {
    if (
      anteprime.get(scopeId) === nextRecord &&
      nextRecord.preparazione === token
    ) {
      delete nextRecord.preparazione;
      delete nextRecord.batchSize;
      publish(scopeId, nextRecord);
    }
  }
};

export const sostituisciFoto = (
  scopeId: AlbumScopeId,
  id: string,
  bytes: Uint8Array,
): void => {
  const record = currentRecord(scopeId);
  if (!record || record.preparazione || record.invio) return;
  const previous = record.foto.find(item => item.id === id);
  if (!previous) return;
  const replacement = addPhotoRecord(bytes);
  setRecordPhotos(
    record,
    record.foto.map(item => (item === previous ? replacement : item)),
  );
  revokePhoto(previous);
  publish(scopeId, record);
};

export const rimuoviFoto = (scopeId: AlbumScopeId, fotoId: string): void => {
  const record = currentRecord(scopeId);
  if (!record || record.preparazione || record.invio) return;
  const removed = record.foto.find(item => item.id === fotoId);
  if (!removed) return;
  revokePhoto(removed);
  setRecordPhotos(
    record,
    record.foto.filter(item => item.id !== fotoId),
  );
  publish(scopeId, record);
};

export const annullaAnteprima = (scopeId: AlbumScopeId): void => {
  const record = currentRecord(scopeId);
  if (!record || record.invio) return;
  revokePhotos(record.foto);
  anteprime.delete(scopeId);
  requireStore().dispatch(anteprimaAlbumEliminata(scopeId));
};

export const inviaAnteprima = async (
  scopeId: AlbumScopeId,
  scope: AlbumScope = 'contatto',
  caption?: string,
): Promise<void> => {
  const store = requireStore();
  const record = currentRecord(scopeId);
  try {
    if (!record?.foto.length) throw new Error('Scegli da 1 a 10 foto.');
    if (record.preparazione) {
      throw new Error('Attendi la preparazione delle foto.');
    }
    if (record.invio) {
      throw new Error('Attendi la fine dell’album in uscita.');
    }
    requireScopeReady(store.getState(), scopeId, scope);
    if (store.getState().album.progresso[scopeId]) {
      throw new Error('Album in trasferimento.');
    }
    if ([...anteprime.values()].some(item => item.invio !== undefined)) {
      throw new Error('Attendi la fine dell’album in uscita.');
    }
    const token = Symbol('invio');
    record.invio = token;
    publish(scopeId, record);
    const bytes = record.foto.map(foto => foto.bytes);
    const options: [string] | [] = caption ? [caption] : [];
    const completed =
      typeof scope === 'function'
        ? await scope(bytes, caption)
        : scope === 'gruppo'
          ? await inviaAlbumGruppo(scopeId as GroupId, bytes, ...options)
          : await inviaAlbum(scopeId as TacitusId, bytes, ...options);
    if (
      anteprime.get(scopeId) === record &&
      record.invio === token &&
      completed
    ) {
      revokePhotos(record.foto);
      anteprime.delete(scopeId);
      store.dispatch(anteprimaAlbumEliminata(scopeId));
      return;
    }
  } catch (reason) {
    if (anteprime.get(scopeId) === record) report(reason);
  } finally {
    if (record && anteprime.get(scopeId) === record && record.invio) {
      delete record.invio;
      publish(scopeId, record);
    }
  }
};

export const svuotaAnteprime = (): void => {
  for (const record of anteprime.values()) {
    revokePhotos(record.foto);
  }
  anteprime.clear();
  appStore?.dispatch(anteprimeAlbumSvuotate());
};

export const leggiFotoAnteprima = (
  scopeId: AlbumScopeId,
): readonly { id: string; src: string }[] => {
  const record = currentRecord(scopeId);
  if (!record) return fotoVuote;
  const meta = appStore?.getState().album.anteprime[scopeId];
  if (
    !meta ||
    meta.fotoIds.length !== record.foto.length ||
    meta.fotoIds.some((id, index) => id !== record.foto[index]?.id)
  ) {
    throw new Error('Metadati anteprima album incoerenti.');
  }
  return record.view;
};

const cleanupScope = (scopeId: AlbumScopeId) => {
  const record = anteprime.get(scopeId);
  if (!record) return;
  revokePhotos(record.foto);
  anteprime.delete(scopeId);
  appStore?.dispatch(anteprimaAlbumEliminata(scopeId));
};

export const registerAnteprimeAlbum = (
  startListening: StartListening,
  store: Pick<AppStore, 'dispatch' | 'getState'>,
): void => {
  appStore = store;
  startListening({
    actionCreator: invioAlbumRifiutato,
    effect: ({ payload: peer }) => {
      if (currentRecord(peer)?.invio) cleanupScope(peer);
    },
  });
  startListening({
    matcher: isAnyOf(
      contattoRimosso,
      contattoBloccato,
      gruppoEliminatoLocalmente,
      gruppoSciolto,
    ),
    effect: action => {
      if (
        contattoRimosso.match(action) ||
        contattoBloccato.match(action) ||
        gruppoEliminatoLocalmente.match(action) ||
        gruppoSciolto.match(action)
      ) {
        cleanupScope(action.payload);
      }
    },
  });
  startListening({
    actionCreator: gruppoStatoCambiato,
    effect: ({ payload }) => {
      if (payload.stato !== 'attivo') cleanupScope(payload.groupId);
    },
  });
  startListening({
    actionCreator: membroGruppoRimosso,
    effect: ({ payload }) => {
      if (payload.targetId === payload.proprioTacitusId) {
        cleanupScope(payload.groupId);
      }
    },
  });
  startListening({
    actionCreator: identitaLocaleAssente,
    effect: () => svuotaAnteprime(),
  });
};
