import { createSlice, type PayloadAction } from '@reduxjs/toolkit';
import {
  chiavePartecipanteChiamata,
  clampVolumePartecipante,
  type AdattamentoVideoChiamata,
  type ChiamataAltroDispositivo,
  type ChiamataAttiva,
  type ChiamataInArrivo,
  type IceServerChiamata,
  type ModalitaE2eeMedia,
  type PartecipanteChiamata,
  type PartecipanteGruppoOnlineChiamata,
  type StatoChiamata,
} from '../../domain/chiamate';
import type { GroupId } from '../../domain/gruppi';
import type { TacitusId } from '../../domain/tacitusId';
import {
  dispositivoRevocatoRegistrato,
  presenzaDispositivoAggiornata,
} from './dispositiviSlice';
import { relayDisconnesso } from './eventi';

export type ChiamateState = {
  chiamataAttiva?: ChiamataAttiva;
  chiamataInArrivo?: ChiamataInArrivo;
  chiamateGruppoAttive: Record<GroupId, PartecipanteGruppoOnlineChiamata[]>;
  chiamateAltriDispositivi: Record<string, ChiamataAltroDispositivo>;
  iceServers: IceServerChiamata[];
  volumiPartecipanti: Record<string, number>;
  adattamentoVideoPartecipanti: Record<string, AdattamentoVideoChiamata>;
  erroreChiamata?: string;
};

export const INITIAL_CHIAMATE_STATE: ChiamateState = {
  chiamateGruppoAttive: {} as Record<
    GroupId,
    PartecipanteGruppoOnlineChiamata[]
  >,
  chiamateAltriDispositivi: {},
  iceServers: [],
  volumiPartecipanti: {},
  adattamentoVideoPartecipanti: {},
};

const deduplicateGroupParticipants = (
  participants: readonly PartecipanteGruppoOnlineChiamata[],
): PartecipanteGruppoOnlineChiamata[] => {
  const byKey = new Map<string, PartecipanteGruppoOnlineChiamata>();
  for (const participant of participants) {
    byKey.set(
      chiavePartecipanteChiamata(participant.tacitusId, participant.deviceId),
      {
        tacitusId: participant.tacitusId,
        ...(participant.deviceId !== undefined
          ? { deviceId: participant.deviceId }
          : {}),
        video: participant.video,
      },
    );
  }
  return Array.from(byKey.values());
};

const chiamateSlice = createSlice({
  name: 'chiamate',
  initialState: INITIAL_CHIAMATE_STATE,
  reducers: {
    chiamataAvviata: (state, { payload }: PayloadAction<ChiamataAttiva>) => {
      if (state.chiamataAttiva?.callId !== payload.callId) {
        state.volumiPartecipanti = {};
        state.adattamentoVideoPartecipanti = {};
      }
      state.chiamataAttiva = {
        ...payload,
        condivisioneSchermoLocale: payload.condivisioneSchermoLocale ?? false,
      };
      state.erroreChiamata = undefined;
      if (state.chiamataInArrivo?.callId === payload.callId) {
        state.chiamataInArrivo = undefined;
      }
    },
    statoChiamataAggiornato: (
      state,
      {
        payload,
      }: PayloadAction<{
        callId?: string;
        stato: StatoChiamata;
        connessaIl?: number;
        peerDeviceId?: string;
        remoteSupportsMultiDevice?: boolean;
        modalitaE2ee?: ModalitaE2eeMedia;
        epocaChiave?: number;
      }>,
    ) => {
      const active = state.chiamataAttiva;
      if (!active) return;
      if (payload.callId !== undefined && active.callId !== payload.callId) {
        return;
      }
      active.stato = payload.stato;
      if (payload.connessaIl !== undefined && active.connessaIl === undefined) {
        active.connessaIl = payload.connessaIl;
      }
      if (payload.peerDeviceId !== undefined) {
        active.peerDeviceId = payload.peerDeviceId;
      }
      if (payload.remoteSupportsMultiDevice !== undefined) {
        active.remoteSupportsMultiDevice = payload.remoteSupportsMultiDevice;
      }
      if (payload.modalitaE2ee !== undefined) {
        active.modalitaE2ee = payload.modalitaE2ee;
      }
      if (payload.epocaChiave !== undefined) {
        active.epocaChiave = payload.epocaChiave;
      }
    },
    mediaLocaleAggiornato: (
      state,
      {
        payload,
      }: PayloadAction<{
        videoLocale?: boolean;
        condivisioneSchermoLocale?: boolean;
        audioMuto?: boolean;
        parlandoLocale?: boolean;
      }>,
    ) => {
      const active = state.chiamataAttiva;
      if (!active) return;
      if (payload.videoLocale !== undefined) {
        active.videoLocale = payload.videoLocale;
      }
      if (payload.condivisioneSchermoLocale !== undefined) {
        active.condivisioneSchermoLocale = payload.condivisioneSchermoLocale;
      }
      if (payload.audioMuto !== undefined) {
        active.audioMuto = payload.audioMuto;
      }
      if (payload.parlandoLocale !== undefined) {
        active.parlandoLocale = payload.parlandoLocale;
      }
    },
    epocaChiaveAggiornata: (
      state,
      {
        payload,
      }: PayloadAction<{
        epocaChiave: number;
        modalitaE2ee?: ModalitaE2eeMedia;
      }>,
    ) => {
      const active = state.chiamataAttiva;
      if (!active) return;
      active.epocaChiave = payload.epocaChiave;
      if (payload.modalitaE2ee !== undefined) {
        active.modalitaE2ee = payload.modalitaE2ee;
      }
    },
    partecipanteChiamataAggiornato: (
      state,
      {
        payload,
      }: PayloadAction<
        Partial<PartecipanteChiamata> & {
          chiave: string;
          tacitusId: TacitusId;
        }
      >,
    ) => {
      const active = state.chiamataAttiva;
      if (!active) return;
      const existing = active.partecipanti[payload.chiave];
      active.partecipanti[payload.chiave] = {
        chiave: payload.chiave,
        tacitusId: payload.tacitusId,
        deviceId: payload.deviceId ?? existing?.deviceId,
        video: payload.video ?? existing?.video ?? false,
        condivisioneSchermo:
          payload.condivisioneSchermo ?? existing?.condivisioneSchermo ?? false,
        audioMuto: payload.audioMuto ?? existing?.audioMuto ?? false,
        parlando: payload.parlando ?? existing?.parlando ?? false,
        connesso: payload.connesso ?? existing?.connesso ?? false,
      };
    },
    partecipanteChiamataRimosso: (
      state,
      { payload }: PayloadAction<string>,
    ) => {
      const active = state.chiamataAttiva;
      if (!active) return;
      delete active.partecipanti[payload];
    },
    volumePartecipanteImpostato: (
      state,
      { payload }: PayloadAction<{ chiave: string; volume: number }>,
    ) => {
      state.volumiPartecipanti[payload.chiave] = clampVolumePartecipante(
        payload.volume,
      );
    },
    adattamentoVideoPartecipanteImpostato: (
      state,
      {
        payload,
      }: PayloadAction<{
        chiave: string;
        adattamento: AdattamentoVideoChiamata;
      }>,
    ) => {
      state.adattamentoVideoPartecipanti[payload.chiave] = payload.adattamento;
    },
    vistaEspansaMobileImpostata: (
      state,
      { payload }: PayloadAction<boolean>,
    ) => {
      const active = state.chiamataAttiva;
      if (!active) return;
      active.vistaEspansaMobile = payload;
    },
    chiamataTerminata: (
      state,
      { payload }: PayloadAction<string | undefined>,
    ) => {
      if (payload === undefined || state.chiamataAttiva?.callId === payload) {
        state.chiamataAttiva = undefined;
        state.volumiPartecipanti = {};
        state.adattamentoVideoPartecipanti = {};
      }
      if (payload !== undefined && state.chiamataInArrivo?.callId === payload) {
        state.chiamataInArrivo = undefined;
      }
    },
    chiamataInArrivoImpostata: (
      state,
      { payload }: PayloadAction<ChiamataInArrivo>,
    ) => {
      state.chiamataInArrivo = payload;
    },
    chiamataInArrivoAzzerata: (
      state,
      { payload }: PayloadAction<string | undefined>,
    ) => {
      if (payload === undefined || state.chiamataInArrivo?.callId === payload) {
        state.chiamataInArrivo = undefined;
      }
    },
    statoChiamataGruppoImpostato: (
      state,
      {
        payload,
      }: PayloadAction<{
        groupId: GroupId;
        participants: PartecipanteGruppoOnlineChiamata[];
      }>,
    ) => {
      const unique = deduplicateGroupParticipants(payload.participants);
      if (unique.length === 0) {
        delete state.chiamateGruppoAttive[payload.groupId];
        return;
      }
      state.chiamateGruppoAttive[payload.groupId] = unique;
    },
    partecipanteChiamataGruppoEntrato: (
      state,
      {
        payload,
      }: PayloadAction<{
        groupId: GroupId;
        participant: PartecipanteGruppoOnlineChiamata;
      }>,
    ) => {
      const current = state.chiamateGruppoAttive[payload.groupId] ?? [];
      state.chiamateGruppoAttive[payload.groupId] =
        deduplicateGroupParticipants([...current, payload.participant]);
    },
    partecipanteChiamataGruppoUscito: (
      state,
      {
        payload,
      }: PayloadAction<{
        groupId: GroupId;
        tacitusId: TacitusId;
        deviceId?: string;
      }>,
    ) => {
      const current = state.chiamateGruppoAttive[payload.groupId];
      if (!current) return;
      const targetKey = chiavePartecipanteChiamata(
        payload.tacitusId,
        payload.deviceId,
      );
      const remaining = current.filter(
        item =>
          chiavePartecipanteChiamata(item.tacitusId, item.deviceId) !==
          targetKey,
      );
      if (remaining.length === 0) {
        delete state.chiamateGruppoAttive[payload.groupId];
        return;
      }
      state.chiamateGruppoAttive[payload.groupId] = remaining;
    },
    iceServersImpostati: (
      state,
      { payload }: PayloadAction<IceServerChiamata[]>,
    ) => {
      state.iceServers = payload.map(server => ({
        urls: [...server.urls],
        ...(server.username !== undefined ? { username: server.username } : {}),
        ...(server.credential !== undefined
          ? { credential: server.credential }
          : {}),
      }));
    },
    erroreChiamataImpostato: (
      state,
      { payload }: PayloadAction<string | undefined>,
    ) => {
      state.erroreChiamata = payload;
    },
    chiamataAltroDispositivoAggiornata: (
      state,
      {
        payload,
      }: PayloadAction<
        | (ChiamataAltroDispositivo & { active?: true })
        | { ownerDeviceId: string; active: false; callId?: string }
      >,
    ) => {
      if (payload.active === false) {
        const existing = state.chiamateAltriDispositivi[payload.ownerDeviceId];
        if (
          !existing ||
          (payload.callId !== undefined && existing.callId !== payload.callId)
        ) {
          return;
        }
        delete state.chiamateAltriDispositivi[payload.ownerDeviceId];
        return;
      }
      state.chiamateAltriDispositivi[payload.ownerDeviceId] = {
        ownerDeviceId: payload.ownerDeviceId,
        callId: payload.callId,
        scopeKind: payload.scopeKind,
        scopeId: payload.scopeId,
        ...(payload.remotePeerDevices !== undefined
          ? { remotePeerDevices: [...payload.remotePeerDevices] }
          : {}),
        ...(payload.remoteSupportsMultiDevice !== undefined
          ? { remoteSupportsMultiDevice: payload.remoteSupportsMultiDevice }
          : {}),
        videoActive: payload.videoActive,
        ...(payload.screenShareActive !== undefined
          ? { screenShareActive: payload.screenShareActive }
          : {}),
        iniziataIl: payload.iniziataIl,
        ...(payload.connessaIl !== undefined
          ? { connessaIl: payload.connessaIl }
          : {}),
      };
    },
    chiamateAltroDispositivoRipulite: (
      state,
      { payload }: PayloadAction<string | undefined>,
    ) => {
      if (payload !== undefined) {
        delete state.chiamateAltriDispositivi[payload];
        return;
      }
      state.chiamateAltriDispositivi = {};
    },
    statoChiamateAzzerato: state => {
      state.chiamataAttiva = undefined;
      state.chiamataInArrivo = undefined;
      state.chiamateGruppoAttive = {} as Record<
        GroupId,
        PartecipanteGruppoOnlineChiamata[]
      >;
      state.chiamateAltriDispositivi = {};
      state.volumiPartecipanti = {};
      state.adattamentoVideoPartecipanti = {};
      state.erroreChiamata = undefined;
    },
  },
  extraReducers: builder => {
    builder
      .addCase(presenzaDispositivoAggiornata, (state, { payload }) => {
        if (!payload.online) {
          delete state.chiamateAltriDispositivi[payload.deviceId];
        }
      })
      .addCase(dispositivoRevocatoRegistrato, (state, { payload }) => {
        delete state.chiamateAltriDispositivi[payload.targetDeviceId];
      })
      .addCase(relayDisconnesso, state => {
        state.chiamateGruppoAttive = {} as Record<
          GroupId,
          PartecipanteGruppoOnlineChiamata[]
        >;
        state.chiamateAltriDispositivi = {};
        state.chiamataInArrivo = undefined;
      });
  },
});

export const {
  adattamentoVideoPartecipanteImpostato,
  chiamataAltroDispositivoAggiornata,
  chiamataAvviata,
  chiamataInArrivoAzzerata,
  chiamataInArrivoImpostata,
  chiamataTerminata,
  chiamateAltroDispositivoRipulite,
  epocaChiaveAggiornata,
  erroreChiamataImpostato,
  iceServersImpostati,
  mediaLocaleAggiornato,
  partecipanteChiamataAggiornato,
  partecipanteChiamataGruppoEntrato,
  partecipanteChiamataGruppoUscito,
  partecipanteChiamataRimosso,
  statoChiamataAggiornato,
  statoChiamataGruppoImpostato,
  statoChiamateAzzerato,
  vistaEspansaMobileImpostata,
  volumePartecipanteImpostato,
} = chiamateSlice.actions;

export const chiamateReducer = chiamateSlice.reducer;
