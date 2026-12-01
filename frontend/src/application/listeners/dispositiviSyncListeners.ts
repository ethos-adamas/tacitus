import { isAnyOf } from '@reduxjs/toolkit';
import { solveContactRequestPow } from '../../generated/tacitus_protocol';
import type {
  CertificatoMembroGruppo,
  GroupId,
  InvitoGruppoInviato,
  MembroGruppo,
  MessaggioGruppo,
  MuteGruppo,
  RevocaGruppo,
  StatoGruppo,
} from '../../domain/gruppi';
import type { Messaggio, RiferimentoRisposta } from '../../domain/messaggi';
import {
  calcolaContattiDaRichiedere,
  type BundleMigrazione,
  type ContattoMigrazione,
} from '../../domain/mergeIdentita';
import {
  applicaDeltaIdempotente,
  calcolaDeltaMancante,
  PRIMARY_DEVICE_ID,
  type EventoLogSync,
  type OperazioneSync,
  type VettoreStatoSync,
} from '../../domain/sincronizzazioneDispositivi';
import type { TacitusId } from '../../domain/tacitusId';
import { leggiIdentitaLocale } from '../../infrastructure/identity/identitaLocaleCorrente';
import { serializeContenutoMessaggio } from '../../infrastructure/messaging/contenutiMessaggio';
import {
  deletePendingMigration,
  loadPendingMigration,
} from '../../infrastructure/persistence/localPersistence';
import { leggiRelay } from '../../infrastructure/relay/relayAttivo';
import {
  createSignedSyncHandshake,
  decryptSyncPayload,
  encryptSyncPayload,
  getPeerSyncKey,
  parseSyncHandshake,
  resetDeviceSyncCrypto,
  verifyAndEstablishPeerSyncKey,
  type SyncHandshakeMessage,
} from '../../infrastructure/security/deviceSyncCrypto';
import { generaMessaggioId } from '../../infrastructure/secure-session/sessioniSicure';
import { sessioniGruppoAttive } from '../../infrastructure/secure-session/sessioniGruppoAttive';
import { sessioniSicureAttive } from '../../infrastructure/secure-session/sessioniSicureAttive';
import {
  bozzaAggiornata,
  messaggiConversazioneUniti,
  reazioneSincronizzataApplicata,
  rispostaImpostata,
} from '../store/conversazioniSlice';
import {
  deltaSyncRemotoApplicato,
  operazioneSyncLocaleAccodata,
  presenzaDispositivoAggiornata,
  statoDispositiviAggiornato,
  statoDispositiviResettato,
} from '../store/dispositiviSlice';
import {
  codaDrenata,
  invioRemotoDispositivoRichiesto,
  invioRemotoGruppoDispositivoRichiesto,
  messaggioGruppoInviato,
  messaggioGruppoRicevuto,
  messaggioInviato,
  messaggioRicevuto,
  reazioneApplicata,
  reazioneGruppoApplicata,
  relayDisconnesso,
  sessioneSicuraAzzerata,
  sessioneSicuraStabilita,
  sincronizzazioneManualeRichiesta,
  statoApplicazioneBloccato,
  statoGruppoApplicato,
  syncDispositivoRicevuto,
} from '../store/eventi';
import { avvisoMostrato, erroreMostrato } from '../store/feedbackSlice';
import {
  bozzaGruppoAggiornata,
  gruppoCreato,
  gruppoSincronizzatoUnito,
  gruppoStatoCambiato,
  muteGruppoAggiornato,
  muteGruppoSincronizzatoApplicato,
  prontezzaGruppoCambiata,
  reazioneGruppoSincronizzataApplicata,
  rispostaGruppoImpostata,
} from '../store/gruppiSlice';
import type { StartListening } from '../store/listenerMiddleware';
import {
  messaggiSalvatiUniti,
  messaggioSalvatoAggiunto,
  reazioneSalvataApplicata,
  reazioneSalvataSincronizzataApplicata,
} from '../store/messaggiSalvatiSlice';
import { contattiSincronizzatiUniti } from '../store/relazioniSlice';
import type { RootState } from '../store/store';

type DeviceSyncEnvelope =
  | { kind: 'sync.vector'; vector: VettoreStatoSync }
  | { kind: 'sync.delta'; entries: EventoLogSync[] }
  | { kind: 'sync.snapshot_request' }
  | { kind: 'sync.snapshot_contacts'; contatti: ContattoMigrazione[] }
  | {
      kind: 'sync.snapshot_conv';
      tacitusId: TacitusId;
      messaggi: Messaggio[];
    }
  | {
      kind: 'sync.snapshot_group';
      groupId: GroupId;
      nome: string;
      creatoreId: TacitusId;
      stato?: StatoGruppo;
      epocaCorrente?: number;
      certificatoMembro?: CertificatoMembroGruppo;
      membri?: Record<TacitusId, MembroGruppo>;
      invitatiInAttesa?: Record<TacitusId, InvitoGruppoInviato>;
      revoche?: Record<TacitusId, RevocaGruppo>;
      messaggi: MessaggioGruppo[];
      silenziatoFinoA?: MuteGruppo;
      notificaMenzioniQuandoSilenziato?: boolean;
    }
  | { kind: 'sync.snapshot_saved'; messaggi: Messaggio[] }
  | { kind: 'sync.snapshot_ready_contacts'; contatti: TacitusId[] }
  | { kind: 'sync.snapshot_ready_groups'; gruppi: GroupId[] }
  | { kind: 'sync.migration_contacts'; contatti: ContattoMigrazione[] }
  | {
      kind: 'sync.migration_conv';
      tacitusId: TacitusId;
      messaggi: Messaggio[];
    }
  | {
      kind: 'sync.migration_group';
      groupId: GroupId;
      nome: string;
      creatoreId: TacitusId;
      messaggi: MessaggioGruppo[];
      silenziatoFinoA?: MuteGruppo;
    }
  | { kind: 'sync.migration_saved'; messaggi: Messaggio[] }
  | {
      kind: 'sync.migration_done';
      sorgenteTacitusId: TacitusId;
      contatti: ContattoMigrazione[];
    }
  | { kind: 'sync.migration_ack' }
  | {
      kind: 'sync.remote_send_1to1';
      tacitusId: TacitusId;
      testo: string;
      rispostaA?: RiferimentoRisposta;
    }
  | {
      kind: 'sync.remote_send_group';
      groupId: GroupId;
      testo: string;
      rispostaA?: RiferimentoRisposta;
      menzioni?: TacitusId[];
    };

const MAX_CHUNK_ITEMS = 25;
const MAX_PLAINTEXT_CHARS = 24_000;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const parseDecryptedEnvelope = (
  value: unknown,
): DeviceSyncEnvelope | undefined => {
  if (!isRecord(value) || typeof value.kind !== 'string') return undefined;
  return value as DeviceSyncEnvelope;
};

const getOnlineSiblingDevices = (state: RootState) =>
  state.dispositivi.dispositivi.filter(
    d => d.deviceId !== state.dispositivi.deviceIdLocale && d.online,
  );

const sendEncryptedEnvelope = async (
  targetDeviceId: string,
  envelope: DeviceSyncEnvelope,
): Promise<boolean> => {
  const key = getPeerSyncKey(targetDeviceId);
  if (!key) return false;
  try {
    const encrypted = await encryptSyncPayload(key, envelope);
    if (encrypted.length > 56_000) return false;
    leggiRelay().inviaSyncDispositivo?.('delta', encrypted, targetDeviceId);
    return true;
  } catch {
    return false;
  }
};

const sendChunkedItems = async <T>(
  targetDeviceId: string,
  items: readonly T[],
  buildEnvelope: (chunk: T[]) => DeviceSyncEnvelope,
): Promise<void> => {
  if (items.length === 0) return;
  let batch: T[] = [];
  for (const item of items) {
    const candidate = [...batch, item];
    const fitsCount = candidate.length <= MAX_CHUNK_ITEMS;
    const fitsSize =
      JSON.stringify(buildEnvelope(candidate)).length <= MAX_PLAINTEXT_CHARS;
    if (fitsCount && fitsSize) {
      batch = candidate;
    } else {
      if (batch.length > 0) {
        await sendEncryptedEnvelope(targetDeviceId, buildEnvelope(batch));
      }
      batch = [item];
    }
  }
  if (batch.length > 0) {
    await sendEncryptedEnvelope(targetDeviceId, buildEnvelope(batch));
  }
};

const sendFullSnapshotToPeer = async (
  state: RootState,
  targetDeviceId: string,
): Promise<void> => {
  const contatti: ContattoMigrazione[] = Object.values(
    state.relazioni.contatti,
  ).map(c => ({ tacitusId: c.tacitusId, nickname: c.nickname }));
  if (contatti.length > 0) {
    await sendEncryptedEnvelope(targetDeviceId, {
      kind: 'sync.snapshot_contacts',
      contatti,
    });
  }
  for (const tacitusId of Object.keys(
    state.conversazioni.perContatto,
  ) as TacitusId[]) {
    const conv = state.conversazioni.perContatto[tacitusId];
    if (!conv) continue;
    await sendChunkedItems(targetDeviceId, conv.messaggi, chunk => ({
      kind: 'sync.snapshot_conv',
      tacitusId,
      messaggi: chunk,
    }));
  }
  for (const groupId of Object.keys(state.gruppi.perGruppo) as GroupId[]) {
    const gruppo = state.gruppi.perGruppo[groupId];
    if (!gruppo) continue;
    const groupMeta = {
      groupId,
      nome: gruppo.nome,
      creatoreId: gruppo.creatoreId,
      stato: gruppo.stato,
      epocaCorrente: gruppo.epocaCorrente,
      certificatoMembro: gruppo.certificatoMembro,
      membri: gruppo.membri,
      invitatiInAttesa: gruppo.invitatiInAttesa,
      revoche: gruppo.revoche,
      ...(gruppo.silenziatoFinoA !== undefined
        ? { silenziatoFinoA: gruppo.silenziatoFinoA }
        : {}),
      ...(gruppo.notificaMenzioniQuandoSilenziato !== undefined
        ? {
            notificaMenzioniQuandoSilenziato:
              gruppo.notificaMenzioniQuandoSilenziato,
          }
        : {}),
    };
    if (gruppo.messaggi.length === 0) {
      await sendEncryptedEnvelope(targetDeviceId, {
        kind: 'sync.snapshot_group',
        ...groupMeta,
        messaggi: [],
      });
    } else {
      await sendChunkedItems(targetDeviceId, gruppo.messaggi, chunk => ({
        kind: 'sync.snapshot_group',
        ...groupMeta,
        messaggi: chunk,
      }));
    }
  }
  if (state.messaggiSalvati.dati.messaggi.length > 0) {
    await sendChunkedItems(
      targetDeviceId,
      state.messaggiSalvati.dati.messaggi,
      chunk => ({
        kind: 'sync.snapshot_saved',
        messaggi: chunk,
      }),
    );
  }
  const readyContacts = (
    Object.entries(state.sessioniSicure) as Array<[TacitusId, string]>
  )
    .filter(
      ([tacitusId, status]) =>
        status === 'pronta' && sessioniSicureAttive.pronta(tacitusId),
    )
    .map(([tacitusId]) => tacitusId);
  if (readyContacts.length > 0) {
    await sendEncryptedEnvelope(targetDeviceId, {
      kind: 'sync.snapshot_ready_contacts',
      contatti: readyContacts,
    });
  }
  const readyGroups = (
    Object.keys(state.gruppi.prontiPerGruppo) as GroupId[]
  ).filter(
    groupId =>
      state.gruppi.prontiPerGruppo[groupId] === true &&
      sessioniGruppoAttive.pronto(groupId),
  );
  if (readyGroups.length > 0) {
    await sendEncryptedEnvelope(targetDeviceId, {
      kind: 'sync.snapshot_ready_groups',
      gruppi: readyGroups,
    });
  }
};

const sendMigrationBundleToPeer = async (
  bundle: BundleMigrazione,
  targetDeviceId: string,
): Promise<void> => {
  if (bundle.contatti.length > 0) {
    await sendEncryptedEnvelope(targetDeviceId, {
      kind: 'sync.migration_contacts',
      contatti: bundle.contatti,
    });
  }
  for (const [tacitusId, messaggi] of Object.entries(
    bundle.conversazioni,
  ) as Array<[TacitusId, Messaggio[]]>) {
    await sendChunkedItems(targetDeviceId, messaggi, chunk => ({
      kind: 'sync.migration_conv',
      tacitusId,
      messaggi: chunk,
    }));
  }
  for (const groupId of Object.keys(bundle.gruppi) as GroupId[]) {
    const gruppo = bundle.gruppi[groupId];
    if (!gruppo) continue;
    await sendChunkedItems(targetDeviceId, gruppo.messaggi, chunk => ({
      kind: 'sync.migration_group',
      groupId,
      nome: gruppo.nome,
      creatoreId: gruppo.creatoreId,
      messaggi: chunk,
      ...(gruppo.mute !== undefined ? { silenziatoFinoA: gruppo.mute } : {}),
    }));
  }
  if (bundle.messaggiSalvati.length > 0) {
    await sendChunkedItems(targetDeviceId, bundle.messaggiSalvati, chunk => ({
      kind: 'sync.migration_saved',
      messaggi: chunk,
    }));
  }
  await sendEncryptedEnvelope(targetDeviceId, {
    kind: 'sync.migration_done',
    sorgenteTacitusId: bundle.sorgenteTacitusId,
    contatti: bundle.contatti,
  });
};

export const registerDispositiviSyncListeners = (
  startListening: StartListening,
): void => {
  const handshakeSentToPeer = new Set<string>();
  const pendingHandshakes = new Map<string, SyncHandshakeMessage>();
  const migrationSendingToPeer = new Set<string>();

  const resetSyncSessionState = () => {
    handshakeSentToPeer.clear();
    pendingHandshakes.clear();
    migrationSendingToPeer.clear();
    resetDeviceSyncCrypto();
  };

  const initiateHandshakeWithPeer = async (
    state: RootState,
    peerDeviceId: string,
    force = false,
  ) => {
    if (state.connessioneRelay !== 'online') return;
    if (state.identitaLocale.stato !== 'pronta') return;
    if (!force && handshakeSentToPeer.has(peerDeviceId)) return;
    try {
      const localIdentity = leggiIdentitaLocale();
      const handshake = await createSignedSyncHandshake(
        localIdentity,
        state.dispositivi.deviceIdLocale,
      );
      handshakeSentToPeer.add(peerDeviceId);
      leggiRelay().inviaSyncDispositivo?.(
        'handshake',
        JSON.stringify(handshake),
        peerDeviceId,
      );
    } catch {
      handshakeSentToPeer.delete(peerDeviceId);
    }
  };

  const runPostHandshakeSync = async (
    getState: () => unknown,
    peerDeviceId: string,
  ) => {
    const state = getState() as RootState;
    if (state.connessioneRelay !== 'online') return;
    if (state.identitaLocale.stato !== 'pronta') return;
    try {
      const localIdentity = leggiIdentitaLocale();
      if (!migrationSendingToPeer.has(peerDeviceId)) {
        const pendingMigration = await loadPendingMigration(
          localIdentity,
        ).catch(() => undefined);
        if (pendingMigration) {
          migrationSendingToPeer.add(peerDeviceId);
          await sendMigrationBundleToPeer(pendingMigration, peerDeviceId);
        }
      }
    } catch {
      // Ignore storage read failure; normal sync continues.
    }
    const latest = getState() as RootState;
    await sendEncryptedEnvelope(peerDeviceId, {
      kind: 'sync.vector',
      vector: latest.dispositivi.vettoreSync,
    });
    await sendEncryptedEnvelope(peerDeviceId, {
      kind: 'sync.snapshot_request',
    });
  };

  const processPeerHandshake = async (
    getState: () => unknown,
    fromDeviceId: string,
    handshake: SyncHandshakeMessage,
  ) => {
    const state = getState() as RootState;
    if (state.identitaLocale.stato !== 'pronta') return;
    const peerDevice = state.dispositivi.dispositivi.find(
      d => d.deviceId === fromDeviceId,
    );
    if (!peerDevice) {
      pendingHandshakes.set(fromDeviceId, handshake);
      try {
        leggiRelay().elencaDispositivi?.();
      } catch {
        // Ignore if disconnected.
      }
      return;
    }
    pendingHandshakes.delete(fromDeviceId);
    try {
      await verifyAndEstablishPeerSyncKey({
        tacitusId: state.identitaLocale.identita.tacitusId,
        peerDeviceId: fromDeviceId,
        peerIdentityPublicKeyB64: peerDevice.devicePublicKey,
        handshake,
      });
    } catch {
      return;
    }
    await initiateHandshakeWithPeer(state, fromDeviceId, false);
    await runPostHandshakeSync(getState, fromDeviceId);
  };

  startListening({
    matcher: isAnyOf(
      relayDisconnesso,
      statoApplicazioneBloccato,
      statoDispositiviResettato,
    ),
    effect: () => {
      resetSyncSessionState();
    },
  });

  startListening({
    actionCreator: codaDrenata,
    effect: (_action, { getState }) => {
      const state = getState() as RootState;
      if (state.identitaLocale.stato !== 'pronta') return;
      try {
        leggiRelay().elencaDispositivi?.();
      } catch {
        // Best-effort device directory refresh.
      }
    },
  });

  startListening({
    actionCreator: sincronizzazioneManualeRichiesta,
    effect: async (_action, { dispatch, getState }) => {
      const state = getState() as RootState;
      if (state.connessioneRelay !== 'online') return;
      try {
        leggiRelay().elencaDispositivi?.();
      } catch {
        return;
      }
      const siblings = getOnlineSiblingDevices(state);
      for (const peer of siblings) {
        if (getPeerSyncKey(peer.deviceId)) {
          await runPostHandshakeSync(getState, peer.deviceId);
        } else {
          await initiateHandshakeWithPeer(state, peer.deviceId, true);
        }
      }
      dispatch(
        avvisoMostrato(
          siblings.length > 0
            ? 'Sincronizzazione E2EE avviata con i tuoi dispositivi online.'
            : 'Nessun altro dispositivo online al momento. Si sincronizzerà automaticamente appena torna online.',
        ),
      );
    },
  });

  startListening({
    matcher: isAnyOf(statoDispositiviAggiornato, presenzaDispositivoAggiornata),
    effect: async (action, { dispatch, getState }) => {
      const state = getState() as RootState;
      if (presenzaDispositivoAggiornata.match(action)) {
        if (action.payload.deviceId === state.dispositivi.deviceIdLocale) {
          return;
        }
        if (action.payload.online) {
          const known = state.dispositivi.dispositivi.some(
            d => d.deviceId === action.payload.deviceId,
          );
          if (!known) {
            try {
              leggiRelay().elencaDispositivi?.();
            } catch {
              // Ignore.
            }
          }
          handshakeSentToPeer.delete(action.payload.deviceId);
          await initiateHandshakeWithPeer(state, action.payload.deviceId, true);
        } else {
          handshakeSentToPeer.delete(action.payload.deviceId);
          migrationSendingToPeer.delete(action.payload.deviceId);
          const localIdentity = (() => {
            try {
              return leggiIdentitaLocale();
            } catch {
              return undefined;
            }
          })();
          if (
            localIdentity?.provider === 'linked-device' &&
            getOnlineSiblingDevices(state).length === 0
          ) {
            for (const tacitusId of Object.keys(
              state.sessioniSicure,
            ) as TacitusId[]) {
              if (!sessioniSicureAttive.pronta(tacitusId)) {
                dispatch(sessioneSicuraAzzerata(tacitusId));
              }
            }
            for (const groupId of Object.keys(
              state.gruppi.prontiPerGruppo,
            ) as GroupId[]) {
              if (!sessioniGruppoAttive.pronto(groupId)) {
                dispatch(prontezzaGruppoCambiata({ groupId, pronto: false }));
              }
            }
          }
        }
        return;
      }

      for (const [fromId, pending] of [...pendingHandshakes.entries()]) {
        await processPeerHandshake(getState, fromId, pending);
      }
      for (const peer of getOnlineSiblingDevices(state)) {
        if (getPeerSyncKey(peer.deviceId)) {
          await runPostHandshakeSync(getState, peer.deviceId);
        } else {
          await initiateHandshakeWithPeer(state, peer.deviceId, false);
        }
      }
    },
  });

  startListening({
    actionCreator: sessioneSicuraStabilita,
    effect: async (_action, { getState }) => {
      const state = getState() as RootState;
      const localIdentity = (() => {
        try {
          return leggiIdentitaLocale();
        } catch {
          return undefined;
        }
      })();
      if (!localIdentity || localIdentity.provider === 'linked-device') return;
      const readyContacts = (
        Object.entries(state.sessioniSicure) as Array<[TacitusId, string]>
      )
        .filter(
          ([tacitusId, status]) =>
            status === 'pronta' && sessioniSicureAttive.pronta(tacitusId),
        )
        .map(([tacitusId]) => tacitusId);
      if (readyContacts.length === 0) return;
      for (const peer of getOnlineSiblingDevices(state)) {
        await sendEncryptedEnvelope(peer.deviceId, {
          kind: 'sync.snapshot_ready_contacts',
          contatti: readyContacts,
        });
      }
    },
  });

  startListening({
    matcher: isAnyOf(
      gruppoCreato,
      statoGruppoApplicato,
      gruppoStatoCambiato,
      prontezzaGruppoCambiata,
    ),
    effect: async (_action, { getState }) => {
      const state = getState() as RootState;
      const localIdentity = (() => {
        try {
          return leggiIdentitaLocale();
        } catch {
          return undefined;
        }
      })();
      if (!localIdentity || localIdentity.provider === 'linked-device') return;
      const peers = getOnlineSiblingDevices(state);
      if (peers.length === 0) return;
      const readyGroups = (
        Object.keys(state.gruppi.prontiPerGruppo) as GroupId[]
      ).filter(
        groupId =>
          state.gruppi.prontiPerGruppo[groupId] === true &&
          sessioniGruppoAttive.pronto(groupId),
      );
      for (const peer of peers) {
        for (const groupId of Object.keys(
          state.gruppi.perGruppo,
        ) as GroupId[]) {
          const gruppo = state.gruppi.perGruppo[groupId];
          if (!gruppo) continue;
          await sendEncryptedEnvelope(peer.deviceId, {
            kind: 'sync.snapshot_group',
            groupId,
            nome: gruppo.nome,
            creatoreId: gruppo.creatoreId,
            stato: gruppo.stato,
            epocaCorrente: gruppo.epocaCorrente,
            certificatoMembro: gruppo.certificatoMembro,
            membri: gruppo.membri,
            invitatiInAttesa: gruppo.invitatiInAttesa,
            revoche: gruppo.revoche,
            messaggi: [],
            ...(gruppo.silenziatoFinoA !== undefined
              ? { silenziatoFinoA: gruppo.silenziatoFinoA }
              : {}),
            ...(gruppo.notificaMenzioniQuandoSilenziato !== undefined
              ? {
                  notificaMenzioniQuandoSilenziato:
                    gruppo.notificaMenzioniQuandoSilenziato,
                }
              : {}),
          });
        }
        if (readyGroups.length > 0) {
          await sendEncryptedEnvelope(peer.deviceId, {
            kind: 'sync.snapshot_ready_groups',
            gruppi: readyGroups,
          });
        }
      }
    },
  });

  startListening({
    actionCreator: invioRemotoGruppoDispositivoRichiesto,
    effect: async ({ payload }, { dispatch, getState }) => {
      const state = getState() as RootState;
      const siblings = getOnlineSiblingDevices(state);
      const primary =
        siblings.find(d => d.deviceId === PRIMARY_DEVICE_ID) ?? siblings[0];
      if (!primary || !getPeerSyncKey(primary.deviceId)) {
        dispatch(
          erroreMostrato(
            'Per inviare nel Gruppo da questo dispositivo collegato, tieni online il dispositivo principale per completare la cifratura E2EE.',
          ),
        );
        return;
      }
      const sent = await sendEncryptedEnvelope(primary.deviceId, {
        kind: 'sync.remote_send_group',
        groupId: payload.groupId,
        testo: payload.testo,
        ...(payload.rispostaA ? { rispostaA: payload.rispostaA } : {}),
        ...(payload.menzioni && payload.menzioni.length > 0
          ? { menzioni: payload.menzioni }
          : {}),
      });
      if (!sent) {
        dispatch(
          erroreMostrato(
            'Invio nel Gruppo tramite dispositivo principale non riuscito.',
          ),
        );
        return;
      }
      dispatch(bozzaGruppoAggiornata({ groupId: payload.groupId, bozza: '' }));
      dispatch(
        rispostaGruppoImpostata({
          groupId: payload.groupId,
          rispostaA: undefined,
        }),
      );
    },
  });

  startListening({
    actionCreator: invioRemotoDispositivoRichiesto,
    effect: async ({ payload }, { dispatch, getState }) => {
      const state = getState() as RootState;
      const siblings = getOnlineSiblingDevices(state);
      const primary =
        siblings.find(d => d.deviceId === PRIMARY_DEVICE_ID) ?? siblings[0];
      if (!primary || !getPeerSyncKey(primary.deviceId)) {
        dispatch(
          erroreMostrato(
            'Per inviare da questo dispositivo collegato, tieni online il dispositivo principale per completare la cifratura E2EE.',
          ),
        );
        return;
      }
      const sent = await sendEncryptedEnvelope(primary.deviceId, {
        kind: 'sync.remote_send_1to1',
        tacitusId: payload.tacitusId,
        testo: payload.testo,
        ...(payload.rispostaA ? { rispostaA: payload.rispostaA } : {}),
      });
      if (!sent) {
        dispatch(
          erroreMostrato('Invio tramite dispositivo principale non riuscito.'),
        );
        return;
      }
      dispatch(bozzaAggiornata({ tacitusId: payload.tacitusId, bozza: '' }));
      dispatch(
        rispostaImpostata({
          tacitusId: payload.tacitusId,
          rispostaA: undefined,
        }),
      );
    },
  });

  startListening({
    matcher: isAnyOf(
      messaggioInviato,
      messaggioRicevuto,
      messaggioGruppoInviato,
      messaggioGruppoRicevuto,
      messaggioSalvatoAggiunto,
      muteGruppoAggiornato,
      reazioneApplicata,
      reazioneGruppoApplicata,
      reazioneSalvataApplicata,
    ),
    effect: async (action, { dispatch, getState }) => {
      const state = getState() as RootState;
      if (state.identitaLocale.stato !== 'pronta') return;

      let op: OperazioneSync | undefined;
      if (messaggioInviato.match(action) || messaggioRicevuto.match(action)) {
        op = {
          kind: 'messaggio.contatto',
          contattoId: action.payload.tacitusId,
          messaggio: action.payload.messaggio,
        };
      } else if (
        messaggioGruppoInviato.match(action) ||
        messaggioGruppoRicevuto.match(action)
      ) {
        op = {
          kind: 'messaggio.gruppo',
          groupId: action.payload.groupId,
          messaggio: action.payload.messaggio,
        };
      } else if (messaggioSalvatoAggiunto.match(action)) {
        op = {
          kind: 'messaggio.salvato',
          messaggio: action.payload,
        };
      } else if (muteGruppoAggiornato.match(action)) {
        op = {
          kind: 'gruppo.mute',
          groupId: action.payload.groupId,
          silenziatoFinoA: action.payload.silenziatoFinoA,
          notificaMenzioniQuandoSilenziato:
            action.payload.notificaMenzioniQuandoSilenziato,
        };
      } else if (reazioneApplicata.match(action)) {
        op = {
          kind: 'reazione.imposta',
          scopeKind: 'contatto',
          scopeId: action.payload.tacitusId,
          targetMessageId: action.payload.targetMessageId,
          autoreId: action.payload.autoreId,
          emoji: action.payload.emoji,
        };
      } else if (reazioneGruppoApplicata.match(action)) {
        op = {
          kind: 'reazione.imposta',
          scopeKind: 'gruppo',
          scopeId: action.payload.groupId,
          targetMessageId: action.payload.targetMessageId,
          autoreId: action.payload.autoreId,
          emoji: action.payload.emoji,
        };
      } else if (reazioneSalvataApplicata.match(action)) {
        op = {
          kind: 'reazione.imposta',
          scopeKind: 'salvati',
          scopeId: 'salvati',
          targetMessageId: action.payload.targetMessageId,
          autoreId: action.payload.autoreId,
          emoji: action.payload.emoji,
        };
      }

      if (!op) return;
      dispatch(operazioneSyncLocaleAccodata({ op, nowMs: Date.now() }));
      const nextState = getState() as RootState;
      const latest = nextState.dispositivi.logSync.at(-1);
      if (!latest) return;
      for (const peer of getOnlineSiblingDevices(nextState)) {
        await sendEncryptedEnvelope(peer.deviceId, {
          kind: 'sync.delta',
          entries: [latest],
        });
      }
    },
  });

  startListening({
    actionCreator: syncDispositivoRicevuto,
    effect: async ({ payload }, { dispatch, getState }) => {
      if (payload.syncKind === 'handshake') {
        const handshake = parseSyncHandshake(payload.body);
        if (!handshake) return;
        await processPeerHandshake(getState, payload.fromDeviceId, handshake);
        return;
      }
      if (payload.syncKind !== 'delta') return;

      const peerKey = getPeerSyncKey(payload.fromDeviceId);
      if (!peerKey) {
        const state = getState() as RootState;
        await initiateHandshakeWithPeer(state, payload.fromDeviceId, true);
        return;
      }

      let decrypted: unknown;
      try {
        decrypted = await decryptSyncPayload(peerKey, payload.body);
      } catch {
        return;
      }
      const envelope = parseDecryptedEnvelope(decrypted);
      if (!envelope) return;

      const state = getState() as RootState;

      switch (envelope.kind) {
        case 'sync.vector': {
          const missing = calcolaDeltaMancante(
            state.dispositivi.logSync,
            envelope.vector,
          );
          await sendChunkedItems(payload.fromDeviceId, missing, entries => ({
            kind: 'sync.delta',
            entries,
          }));
          return;
        }
        case 'sync.snapshot_request': {
          await sendFullSnapshotToPeer(state, payload.fromDeviceId);
          return;
        }
        case 'sync.snapshot_contacts':
        case 'sync.migration_contacts': {
          dispatch(contattiSincronizzatiUniti(envelope.contatti));
          return;
        }
        case 'sync.snapshot_conv':
        case 'sync.migration_conv': {
          dispatch(
            messaggiConversazioneUniti({
              tacitusId: envelope.tacitusId,
              messaggi: envelope.messaggi,
            }),
          );
          return;
        }
        case 'sync.snapshot_group': {
          dispatch(
            gruppoSincronizzatoUnito({
              groupId: envelope.groupId,
              nome: envelope.nome,
              creatoreId: envelope.creatoreId,
              ...(envelope.stato !== undefined
                ? { stato: envelope.stato }
                : {}),
              ...(envelope.epocaCorrente !== undefined
                ? { epocaCorrente: envelope.epocaCorrente }
                : {}),
              ...(envelope.certificatoMembro !== undefined
                ? { certificatoMembro: envelope.certificatoMembro }
                : {}),
              ...(envelope.membri !== undefined
                ? { membri: envelope.membri }
                : {}),
              ...(envelope.invitatiInAttesa !== undefined
                ? { invitatiInAttesa: envelope.invitatiInAttesa }
                : {}),
              ...(envelope.revoche !== undefined
                ? { revoche: envelope.revoche }
                : {}),
              messaggi: envelope.messaggi,
              ...(envelope.silenziatoFinoA !== undefined
                ? { silenziatoFinoA: envelope.silenziatoFinoA }
                : {}),
              ...(envelope.notificaMenzioniQuandoSilenziato !== undefined
                ? {
                    notificaMenzioniQuandoSilenziato:
                      envelope.notificaMenzioniQuandoSilenziato,
                  }
                : {}),
            }),
          );
          return;
        }
        case 'sync.migration_group': {
          dispatch(
            gruppoSincronizzatoUnito({
              groupId: envelope.groupId,
              nome: envelope.nome,
              creatoreId: envelope.creatoreId,
              messaggi: envelope.messaggi,
              ...(envelope.silenziatoFinoA !== undefined
                ? { silenziatoFinoA: envelope.silenziatoFinoA }
                : {}),
            }),
          );
          return;
        }
        case 'sync.snapshot_saved':
        case 'sync.migration_saved': {
          dispatch(messaggiSalvatiUniti(envelope.messaggi));
          return;
        }
        case 'sync.snapshot_ready_contacts': {
          const localIdentity = (() => {
            try {
              return leggiIdentitaLocale();
            } catch {
              return undefined;
            }
          })();
          if (localIdentity?.provider !== 'linked-device') return;
          for (const tacitusId of envelope.contatti) {
            if (state.relazioni.relazioni[tacitusId]?.stato === 'attiva') {
              dispatch(sessioneSicuraStabilita(tacitusId));
            }
          }
          return;
        }
        case 'sync.snapshot_ready_groups': {
          const localIdentity = (() => {
            try {
              return leggiIdentitaLocale();
            } catch {
              return undefined;
            }
          })();
          if (localIdentity?.provider !== 'linked-device') return;
          for (const groupId of envelope.gruppi) {
            if (state.gruppi.perGruppo[groupId]?.stato === 'attivo') {
              dispatch(prontezzaGruppoCambiata({ groupId, pronto: true }));
            }
          }
          return;
        }
        case 'sync.migration_done': {
          if (state.identitaLocale.stato !== 'pronta') return;
          const localTacitusId = state.identitaLocale.identita.tacitusId;
          const daRichiedere = calcolaContattiDaRichiedere(
            state.relazioni.contatti,
            state.relazioni.blocchi,
            localTacitusId,
            { contatti: envelope.contatti },
          );
          dispatch(contattiSincronizzatiUniti(envelope.contatti));
          for (const targetId of daRichiedere) {
            try {
              const nonce = solveContactRequestPow(localTacitusId, targetId);
              leggiRelay().inviaRichiestaContatto(targetId, nonce);
            } catch {
              // Best-effort contact request for migrated-only contacts.
            }
          }
          await sendEncryptedEnvelope(payload.fromDeviceId, {
            kind: 'sync.migration_ack',
          });
          await sendFullSnapshotToPeer(
            getState() as RootState,
            payload.fromDeviceId,
          );
          dispatch(
            avvisoMostrato(
              daRichiedere.length > 0
                ? `Chat unite senza perdite! Inviata richiesta di contatto a ${daRichiedere.length} ${daRichiedere.length === 1 ? 'nuovo contatto' : 'nuovi contatti'} migrati.`
                : 'Chat dell’altro dispositivo unite e sincronizzate senza perdite!',
            ),
          );
          return;
        }
        case 'sync.migration_ack': {
          migrationSendingToPeer.delete(payload.fromDeviceId);
          await deletePendingMigration().catch(() => undefined);
          dispatch(
            avvisoMostrato(
              'Unione completata: entrambi i dispositivi condividono lo stesso Tacitus ID e tutte le chat.',
            ),
          );
          return;
        }
        case 'sync.remote_send_1to1': {
          if (!sessioniSicureAttive.pronta(envelope.tacitusId)) return;
          const creatoIl = Date.now();
          const messageId = generaMessaggioId();
          const body = envelope.rispostaA
            ? sessioniSicureAttive.cifraContenuto(
                envelope.tacitusId,
                serializeContenutoMessaggio({
                  type: 'chat.reply',
                  text: envelope.testo,
                  replyTo: envelope.rispostaA,
                }),
                creatoIl,
                messageId,
              )
            : sessioniSicureAttive.cifra(
                envelope.tacitusId,
                envelope.testo,
                creatoIl,
                messageId,
              );
          try {
            leggiRelay().inviaMessaggio(envelope.tacitusId, body);
          } catch {
            return;
          }
          dispatch(
            messaggioInviato({
              tacitusId: envelope.tacitusId,
              messaggio: {
                id: messageId,
                direzione: 'inviato',
                testo: envelope.testo,
                creatoIl,
                ...(envelope.rispostaA
                  ? { rispostaA: envelope.rispostaA }
                  : {}),
              },
            }),
          );
          return;
        }
        case 'sync.remote_send_group': {
          if (!sessioniGruppoAttive.pronto(envelope.groupId)) return;
          const localIdentity = (() => {
            try {
              return leggiIdentitaLocale();
            } catch {
              return undefined;
            }
          })();
          if (!localIdentity) return;
          const creatoIl = Date.now();
          const messageId = generaMessaggioId();
          const menzioni = envelope.menzioni ?? [];
          const body = envelope.rispostaA
            ? sessioniGruppoAttive.cifraContenuto(
                envelope.groupId,
                serializeContenutoMessaggio({
                  type: 'chat.reply',
                  text: envelope.testo,
                  replyTo: envelope.rispostaA,
                  ...(menzioni.length > 0 ? { mentions: menzioni } : {}),
                }),
                creatoIl,
                messageId,
              )
            : menzioni.length > 0
              ? sessioniGruppoAttive.cifraContenuto(
                  envelope.groupId,
                  serializeContenutoMessaggio({
                    type: 'chat.mention',
                    text: envelope.testo,
                    mentions: menzioni,
                  }),
                  creatoIl,
                  messageId,
                )
              : sessioniGruppoAttive.cifraMessaggio(
                  envelope.groupId,
                  envelope.testo,
                  creatoIl,
                  messageId,
                );
          try {
            leggiRelay().inviaMessaggioGruppo(envelope.groupId, body);
          } catch {
            return;
          }
          dispatch(
            messaggioGruppoInviato({
              groupId: envelope.groupId,
              messaggio: {
                id: messageId,
                mittenteId: localIdentity.tacitusId,
                mittenteNickname: localIdentity.nickname,
                direzione: 'inviato',
                testo: envelope.testo,
                creatoIl,
                ...(envelope.rispostaA
                  ? { rispostaA: envelope.rispostaA }
                  : {}),
                ...(menzioni.length > 0 ? { menzioni } : {}),
              },
            }),
          );
          return;
        }
        case 'sync.delta': {
          const { nuoviEventi } = applicaDeltaIdempotente(
            state.dispositivi.logSync,
            state.dispositivi.vettoreSync,
            envelope.entries,
          );
          if (nuoviEventi.length === 0) return;

          dispatch(
            deltaSyncRemotoApplicato({
              delta: nuoviEventi,
              nowMs: Date.now(),
            }),
          );

          for (const entry of nuoviEventi) {
            const { op } = entry;
            if (op.kind === 'messaggio.contatto') {
              dispatch(
                messaggiConversazioneUniti({
                  tacitusId: op.contattoId,
                  messaggi: [op.messaggio],
                }),
              );
            } else if (op.kind === 'messaggio.gruppo') {
              const latest = getState() as RootState;
              const existingGroup = latest.gruppi.perGruppo[op.groupId];
              if (existingGroup) {
                dispatch(
                  gruppoSincronizzatoUnito({
                    groupId: op.groupId,
                    nome: existingGroup.nome,
                    creatoreId: existingGroup.creatoreId,
                    messaggi: [op.messaggio],
                  }),
                );
              }
            } else if (op.kind === 'messaggio.salvato') {
              dispatch(messaggiSalvatiUniti([op.messaggio]));
            } else if (op.kind === 'gruppo.mute') {
              dispatch(
                muteGruppoSincronizzatoApplicato({
                  groupId: op.groupId,
                  silenziatoFinoA: op.silenziatoFinoA,
                  notificaMenzioniQuandoSilenziato:
                    op.notificaMenzioniQuandoSilenziato,
                }),
              );
            } else if (op.kind === 'reazione.imposta') {
              if (op.scopeKind === 'contatto') {
                dispatch(
                  reazioneSincronizzataApplicata({
                    tacitusId: op.scopeId as TacitusId,
                    targetMessageId: op.targetMessageId,
                    autoreId: op.autoreId,
                    emoji: op.emoji,
                  }),
                );
              } else if (op.scopeKind === 'gruppo') {
                dispatch(
                  reazioneGruppoSincronizzataApplicata({
                    groupId: op.scopeId as GroupId,
                    targetMessageId: op.targetMessageId,
                    autoreId: op.autoreId,
                    emoji: op.emoji,
                  }),
                );
              } else if (op.scopeKind === 'salvati') {
                dispatch(
                  reazioneSalvataSincronizzataApplicata({
                    targetMessageId: op.targetMessageId,
                    autoreId: op.autoreId,
                    emoji: op.emoji,
                  }),
                );
              }
            }
          }
          return;
        }
      }
    },
  });
};
