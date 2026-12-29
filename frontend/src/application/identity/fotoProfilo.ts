import { nuovaFotoProfilo, type FotoProfilo } from '../../domain/fotoProfilo';
import type { TacitusId } from '../../domain/tacitusId';
import { codificaFotoProfilo } from '../../infrastructure/identity/fotoProfiloCodec';
import { fotoProfiloRicevuta } from '../store/fotoProfiloSlice';
import type { AppDispatch, RootState } from '../store/rootReducer';

const anteprime = new WeakMap<FotoProfilo, string>();

export const profiloVisibile = (state: RootState, id: TacitusId): boolean =>
  state.identitaLocale.stato === 'pronta' &&
  (id === state.identitaLocale.identita.tacitusId ||
    (Boolean(state.relazioni.contatti[id]) && !state.relazioni.blocchi[id]));

export const selectFotoProfilo = (
  state: RootState,
  tacitusId?: string,
): string | undefined => {
  if (state.identitaLocale.stato !== 'pronta') return;
  const id = (tacitusId ??
    state.identitaLocale.identita.tacitusId) as TacitusId;
  if (!profiloVisibile(state, id)) return;
  const foto = state.fotoProfilo.archivio.perIdentita[id];
  if (!foto?.webp) return;
  const esistente = anteprime.get(foto);
  if (esistente) return esistente;
  const url = `data:image/webp;base64,${foto.webp}`;
  anteprime.set(foto, url);
  return url;
};

export const impostaFotoProfilo =
  (bytes: Uint8Array | null) =>
  (dispatch: AppDispatch, getState: () => RootState): void => {
    const { identitaLocale, fotoProfilo } = getState();
    if (identitaLocale.stato !== 'pronta')
      throw new Error('Identità locale non disponibile.');
    const ownerId = identitaLocale.identita.tacitusId;
    const precedente =
      fotoProfilo.inAttesa[ownerId] ??
      fotoProfilo.archivio.perIdentita[ownerId];
    const webp = bytes === null ? null : codificaFotoProfilo(bytes);
    const foto = nuovaFotoProfilo(precedente, webp, crypto.randomUUID());
    dispatch(fotoProfiloRicevuta({ ownerId, foto }));
  };
