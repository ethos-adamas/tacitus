import type { GroupId } from '../../../domain/gruppi';
import type { OrigineNota } from '../../../domain/messaggiSalvati';
import type { TacitusId } from '../../../domain/tacitusId';
import { computeSha256Base64Url } from '../../../infrastructure/media/syncBlobClient';
import type { RootState } from '../../store/rootReducer';
import { sendChunkedItems, type DispositiviSyncContext } from './shared';

export const fonteDisponibile = (
  state: RootState,
  origine: OrigineNota['origine'],
) => {
  if (origine.tipo === 'gruppo')
    return !!state.gruppi.perGruppo[origine.scopeId as GroupId];
  const id = origine.scopeId as TacitusId;
  return !!state.relazioni.contatti[id] && !state.relazioni.blocchi[id];
};

const originiNote = (state: RootState): OrigineNota[] => {
  const result: OrigineNota[] = [];
  for (const { id, creatoIl, origine, direzione } of state.messaggiSalvati.dati
    .messaggi) {
    if (direzione === 'inviato' && origine && fonteDisponibile(state, origine))
      result.push({ id, creatoIl, origine });
  }
  return result;
};

// 5.2 acknowledged the saved message but discarded its source. Equal log
// vectors can therefore hide missing links. Compare IDs, never message text.
const digest = (origini: OrigineNota[]) =>
  computeSha256Base64Url(
    new TextEncoder().encode(JSON.stringify(origini.map(o => o.id).sort())),
  );

export const improntaOriginiSalvate = (state: RootState) =>
  state.messaggiSalvati.dati.messaggi.some(m => !m.origine)
    ? digest(originiNote(state))
    : undefined;

export const inviaOriginiMancanti = async (
  ctx: DispositiviSyncContext,
  state: RootState,
  peerId: string,
  remoteDigest: string,
): Promise<void> => {
  const origini = originiNote(state);
  if (!origini.length || remoteDigest === (await digest(origini))) return;
  await sendChunkedItems(ctx, peerId, origini, chunk => ({
    kind: 'sync.snapshot_saved',
    messaggi: [],
    origini: chunk,
  }));
};
