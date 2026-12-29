import { fotoGiaAccodata } from '../../../domain/fotoProfilo';
import type { TacitusId } from '../../../domain/tacitusId';
import { profiloVisibile } from '../../identity/fotoProfilo';
import {
  fotoProfiloSalvata,
  fotoProfiloAccodata,
} from '../../store/fotoProfiloSlice';
import { statoDispositiviAggiornato } from '../../store/dispositiviSlice';
import type { StartListening } from '../../store/listenerMiddleware';
import type { RootState } from '../../store/rootReducer';
import {
  getAllSiblingDevices,
  isPeerDeviceRevoked,
  sendChunkedItems,
  sendEncryptedOrAccountEnvelope,
  type DispositiviSyncContext,
} from './shared';

// Profiles are independent registers. An older client can ignore either
// envelope without losing any of the entries in its history delta.
export const inviaFotoAlDispositivo = async (
  ctx: DispositiviSyncContext,
  target: string,
  ownerId: TacitusId,
  nota?: string,
): Promise<boolean> => {
  const state = ctx.getLatestState();
  if (
    !state ||
    !profiloVisibile(state, ownerId) ||
    state.dispositivi.deviceIdLocale === target ||
    isPeerDeviceRevoked(state, target)
  )
    return false;
  const foto = state.fotoProfilo.archivio.perIdentita[ownerId];
  if (!foto || foto.id === nota || state.fotoProfilo.inAttesa[ownerId])
    return false;
  return sendEncryptedOrAccountEnvelope(ctx, state, target, {
    kind: 'sync.snapshot_profile',
    ownerId,
    foto,
  });
};

export const richiediFotoAlDispositivo = async (
  ctx: DispositiviSyncContext,
  target: string,
  state: RootState,
): Promise<void> => {
  if (
    state.identitaLocale.stato !== 'pronta' ||
    isPeerDeviceRevoked(state, target)
  )
    return;
  const ids = [
    state.identitaLocale.identita.tacitusId,
    ...(Object.keys(state.relazioni.contatti) as TacitusId[]),
  ];
  const known = ids
    .filter(id => profiloVisibile(state, id))
    .map(ownerId => ({
      ownerId,
      id: state.fotoProfilo.archivio.perIdentita[ownerId]?.id,
    }));
  await sendChunkedItems(ctx, target, known, chunk => ({
    kind: 'sync.profile_request',
    known: chunk,
  }));
};

export const registraReplicaFoto = (
  ctx: DispositiviSyncContext,
  startListening: StartListening,
) => {
  const replica = (target: string, ownerId: TacitusId) =>
    ctx.enqueuePeerTask(target, async () => {
      const state = ctx.getLatestState();
      const foto = state?.fotoProfilo.archivio.perIdentita[ownerId];
      if (!foto) return;
      const personale =
        state.identitaLocale.stato === 'pronta' &&
        state.identitaLocale.identita.tacitusId === ownerId;
      if (
        personale &&
        fotoGiaAccodata(state.fotoProfilo.archivio, ownerId, target, foto.id)
      )
        return;
      if ((await inviaFotoAlDispositivo(ctx, target, ownerId)) && personale)
        ctx.getLatestDispatch()?.(
          fotoProfiloAccodata({
            ownerId,
            peer: ownerId,
            deviceId: target,
            id: foto.id,
          }),
        );
    });

  startListening({
    actionCreator: fotoProfiloSalvata,
    effect: async ({ payload }, { getState, dispatch }) => {
      if (payload.daDispositivo) {
        const { identitaLocale } = getState();
        if (
          identitaLocale.stato === 'pronta' &&
          identitaLocale.identita.tacitusId === payload.ownerId
        )
          dispatch(
            fotoProfiloAccodata({
              ownerId: payload.ownerId,
              peer: payload.ownerId,
              deviceId: payload.daDispositivo,
              id: payload.foto.id,
            }),
          );
        return;
      }
      ctx.setStoreAccessors(getState, dispatch);
      for (const peer of getAllSiblingDevices(getState()))
        await replica(peer.deviceId, payload.ownerId);
    },
  });

  // An edit may have been committed while the relay was unavailable. The
  // latest value is sufficient even after a crash, including a removal.
  startListening({
    actionCreator: statoDispositiviAggiornato,
    effect: async (_, { getState, dispatch }) => {
      ctx.setStoreAccessors(getState, dispatch);
      const state = getState();
      if (
        state.identitaLocale.stato !== 'pronta' ||
        state.connessioneRelay !== 'online'
      )
        return;
      const ownerId = state.identitaLocale.identita.tacitusId;
      if (!state.fotoProfilo.archivio.perIdentita[ownerId]) return;
      for (const peer of getAllSiblingDevices(state))
        if (!peer.online) await replica(peer.deviceId, ownerId);
    },
  });
};
