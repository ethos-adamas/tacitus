import { isAnyOf } from '@reduxjs/toolkit';
import { fotoGiaAccodata } from '../../domain/fotoProfilo';
import type { TacitusId } from '../../domain/tacitusId';
import {
  formatCompositePeerKey,
  LEGACY_DEVICE_ID,
} from '../../infrastructure/secure-session/compositePeerKey';
import type { ApplicationPorts } from '../runtime/applicationPorts';
import {
  codaDrenata,
  contattoAssociato,
  contattoBloccato,
  contattoRimosso,
  erroreMessaggioRelayRicevuto,
  messaggioConfermatoRelay,
  presenzaContattoCambiata,
  relazioneDisattivata,
  relayDisconnesso,
  statoApplicazioneBloccato,
  statoCrittograficoAggiornato,
} from '../store/eventi';
import {
  fotoProfiloSalvata,
  fotoProfiloAccodata,
  supportoFotoProfiloRicevuto,
} from '../store/fotoProfiloSlice';
import { statoDispositiviResettato } from '../store/dispositiviSlice';
import type { StartListening } from '../store/listenerMiddleware';
import type { AppDispatch, RootState } from '../store/rootReducer';
import { erroreConsegnaTemporaneo } from './ritentiMessaggi';

type StoreAccess = { getState: () => RootState; dispatch: AppDispatch };
type Consegna = {
  peer: TacitusId;
  deviceId: string;
  id: string;
  tentativo: number;
};

export const contattoAbilitato = (state: RootState, peer: TacitusId): boolean =>
  state.identitaLocale.stato === 'pronta' &&
  peer !== state.identitaLocale.identita.tacitusId &&
  Boolean(state.relazioni.contatti[peer]) &&
  !state.relazioni.blocchi[peer] &&
  state.relazioni.relazioni[peer]?.stato === 'attiva';

export const registraFotoContatti = (
  startListening: StartListening,
  ports: ApplicationPorts,
  annuncia: (
    peer: TacitusId,
    getState: StoreAccess['getState'],
    dispatch: AppDispatch,
  ) => Promise<void>,
  drenaggioInCorso: () => boolean,
) => {
  const richieste = new Map<string, Consegna>();
  const ritenti = new Map<string, ReturnType<typeof setTimeout>>();
  const annullaInvii = (peer?: TacitusId) => {
    for (const [id, invio] of richieste)
      if (!peer || invio.peer === peer) richieste.delete(id);
    for (const [key, timer] of ritenti) {
      if (peer && !key.startsWith(peer)) continue;
      clearTimeout(timer);
      ritenti.delete(key);
    }
  };

  const riprova = (store: StoreAccess, invio: Consegna) => {
    if (invio.tentativo >= 3) return;
    const key = formatCompositePeerKey(invio.peer, invio.deviceId);
    if (ritenti.has(key)) return;
    const wait = 2_000 * 2 ** invio.tentativo + Math.random() * 500;
    ritenti.set(
      key,
      setTimeout(() => {
        ritenti.delete(key);
        invia(store, { ...invio, tentativo: invio.tentativo + 1 });
      }, wait),
    );
  };

  const invia = (store: StoreAccess, invio: Consegna) => {
    const state = store.getState();
    const { peer, deviceId, id } = invio;
    if (
      state.identitaLocale.stato !== 'pronta' ||
      state.connessioneRelay !== 'online' ||
      drenaggioInCorso() ||
      !contattoAbilitato(state, peer) ||
      !state.fotoProfilo.archivio.dispositiviAbilitati[peer]?.includes(
        deviceId,
      ) ||
      !ports.secureSessions.pronta(peer, deviceId)
    )
      return;
    const ownId = state.identitaLocale.identita.tacitusId;
    const foto = state.fotoProfilo.archivio.perIdentita[ownId];
    if (!foto || foto.id !== id || state.fotoProfilo.inAttesa[ownId]) return;
    if (
      !state.relazioni.relazioni[peer].offlineCapable &&
      !state.relazioni.dispositiviOnlinePerContatto[peer]?.includes(deviceId)
    )
      return;

    // The target must have opted in on this exact session, including when
    // another device of the same identity runs a version without profiles.
    const target = deviceId === LEGACY_DEVICE_ID ? undefined : deviceId;
    try {
      const body = ports.secureSessions.cifraContenuto(
        peer,
        JSON.stringify({ type: 'profile.photo', foto }),
        ports.clock(),
        undefined,
        target,
      );
      const richiesta = ports.getRelay().inviaMessaggio(peer, body, target);
      if (richieste.size >= 256)
        richieste.delete(richieste.keys().next().value!);
      if (typeof richiesta === 'string') richieste.set(richiesta, invio);
    } catch {
      riprova(store, invio);
    } finally {
      store.dispatch(statoCrittograficoAggiornato());
    }
  };

  const pubblica = (
    store: StoreAccess,
    peer: TacitusId,
    deviceId?: string,
    nota?: string | null,
  ) => {
    const { identitaLocale, fotoProfilo } = store.getState();
    if (identitaLocale.stato !== 'pronta') return;
    const foto =
      fotoProfilo.archivio.perIdentita[identitaLocale.identita.tacitusId];
    if (!foto || foto.id === nota) return;
    const devices = deviceId
      ? [deviceId]
      : (fotoProfilo.archivio.dispositiviAbilitati[peer] ?? []);
    for (const device of devices) {
      if (
        nota === undefined &&
        fotoGiaAccodata(fotoProfilo.archivio, peer, device, foto.id)
      )
        continue;
      invia(store, { peer, deviceId: device, id: foto.id, tentativo: 0 });
    }
  };

  startListening({
    actionCreator: fotoProfiloSalvata,
    effect: ({ payload }, store) => {
      const { identitaLocale, fotoProfilo } = store.getState();
      if (
        identitaLocale.stato !== 'pronta' ||
        payload.ownerId !== identitaLocale.identita.tacitusId
      )
        return;
      annullaInvii();
      for (const peer of Object.keys(
        fotoProfilo.archivio.dispositiviAbilitati,
      ) as TacitusId[]) {
        pubblica(store, peer);
      }
    },
  });
  startListening({
    actionCreator: supportoFotoProfiloRicevuto,
    effect: ({ payload }, store) => {
      const { identitaLocale, fotoProfilo } = store.getState();
      if (identitaLocale.stato !== 'pronta') return;
      const ownerId = identitaLocale.identita.tacitusId;
      if (
        payload.nota &&
        fotoProfilo.archivio.perIdentita[ownerId]?.id === payload.nota
      ) {
        store.dispatch(
          fotoProfiloAccodata({
            ownerId,
            peer: payload.peer,
            deviceId: payload.deviceId,
            id: payload.nota,
          }),
        );
        return;
      }
      if (payload.nota !== undefined)
        pubblica(store, payload.peer, payload.deviceId, payload.nota);
    },
  });
  const riconnetti = async (store: StoreAccess, peer: TacitusId) => {
    const state = store.getState();
    if (!contattoAbilitato(state, peer) || !ports.secureSessions.pronta(peer))
      return;
    // A changed photo may have been committed locally without a connection.
    // Do not rely on a reciprocal presence event for this first delivery.
    pubblica(store, peer);
    if (state.presenzeContatti[peer] === 'online')
      await annuncia(peer, store.getState, store.dispatch);
  };
  startListening({
    actionCreator: codaDrenata,
    effect: async (_, store) => {
      // Let the message listener leave the pre-drain phase first.
      await Promise.resolve();
      const contacts = Object.keys(
        store.getState().relazioni.contatti,
      ) as TacitusId[];
      for (const peer of contacts) await riconnetti(store, peer);
    },
  });
  startListening({
    matcher: isAnyOf(contattoAssociato, presenzaContattoCambiata),
    effect: (action, store) => {
      if (
        (contattoAssociato.match(action) ||
          presenzaContattoCambiata.match(action)) &&
        action.payload.online &&
        !drenaggioInCorso()
      )
        return riconnetti(store, action.payload.tacitusId);
    },
  });
  startListening({
    actionCreator: messaggioConfermatoRelay,
    effect: ({ payload }, { getState, dispatch }) => {
      const invio = richieste.get(payload);
      richieste.delete(payload);
      const state = getState();
      if (
        !invio ||
        state.identitaLocale.stato !== 'pronta' ||
        !contattoAbilitato(state, invio.peer)
      )
        return;
      const { peer, deviceId, id } = invio;
      dispatch(
        fotoProfiloAccodata({
          ownerId: state.identitaLocale.identita.tacitusId,
          peer,
          deviceId,
          id,
        }),
      );
    },
  });
  startListening({
    actionCreator: erroreMessaggioRelayRicevuto,
    effect: ({ payload }, store) => {
      const invio = richieste.get(payload.richiesta);
      richieste.delete(payload.richiesta);
      if (invio && erroreConsegnaTemporaneo(payload.codice))
        riprova(store, invio);
    },
  });
  startListening({
    matcher: isAnyOf(contattoBloccato, contattoRimosso, relazioneDisattivata),
    effect: action => {
      if (
        contattoBloccato.match(action) ||
        contattoRimosso.match(action) ||
        relazioneDisattivata.match(action)
      )
        annullaInvii(action.payload);
    },
  });
  startListening({
    matcher: isAnyOf(
      relayDisconnesso,
      statoApplicazioneBloccato,
      statoDispositiviResettato,
    ),
    effect: () => annullaInvii(),
  });
};
