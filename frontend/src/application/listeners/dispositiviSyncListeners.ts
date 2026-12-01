import { isAnyOf } from '@reduxjs/toolkit';
import {
  applicaDeltaIdempotente,
  calcolaDeltaMancante,
  type EventoLogSync,
  type OperazioneSync,
  type VettoreStatoSync,
} from '../../domain/sincronizzazioneDispositivi';
import { leggiRelay } from '../../infrastructure/relay/relayAttivo';
import {
  deltaSyncRemotoApplicato,
  operazioneSyncLocaleAccodata,
  presenzaDispositivoAggiornata,
  statoDispositiviAggiornato,
} from '../store/dispositiviSlice';
import {
  codaDrenata,
  messaggioGruppoInviato,
  messaggioGruppoRicevuto,
  messaggioInviato,
  messaggioRicevuto,
  reazioneApplicata,
  reazioneGruppoApplicata,
  syncDispositivoRicevuto,
} from '../store/eventi';
import { muteGruppoAggiornato } from '../store/gruppiSlice';
import type { StartListening } from '../store/listenerMiddleware';
import {
  messaggioSalvatoAggiunto,
  reazioneSalvataApplicata,
} from '../store/messaggiSalvatiSlice';
import type { RootState } from '../store/store';

type DeviceSyncEnvelope =
  | { kind: 'sync.vector'; vector: VettoreStatoSync }
  | { kind: 'sync.delta'; entries: EventoLogSync[] };

const MAX_SYNC_PAYLOAD_CHARS = 32_000;

const serializeSyncEnvelope = (
  envelope: DeviceSyncEnvelope,
): string | undefined => {
  const json = JSON.stringify(envelope);
  if (json.length > MAX_SYNC_PAYLOAD_CHARS) return undefined;
  return json;
};

const parseSyncEnvelope = (raw: string): DeviceSyncEnvelope | undefined => {
  if (raw.length > MAX_SYNC_PAYLOAD_CHARS) return undefined;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (
      typeof parsed !== 'object' ||
      parsed === null ||
      Array.isArray(parsed)
    ) {
      return undefined;
    }
    const item = parsed as Record<string, unknown>;
    if (
      item.kind === 'sync.vector' &&
      typeof item.vector === 'object' &&
      item.vector !== null &&
      !Array.isArray(item.vector)
    ) {
      return {
        kind: 'sync.vector',
        vector: item.vector as VettoreStatoSync,
      };
    }
    if (item.kind === 'sync.delta' && Array.isArray(item.entries)) {
      return {
        kind: 'sync.delta',
        entries: item.entries as EventoLogSync[],
      };
    }
    return undefined;
  } catch {
    return undefined;
  }
};

const hasOnlineSiblingDevices = (state: RootState): boolean =>
  state.dispositivi.dispositivi.some(
    d => d.deviceId !== state.dispositivi.deviceIdLocale && d.online,
  );

const sendVectorToDevice = (state: RootState, targetDeviceId?: string) => {
  if (state.connessioneRelay !== 'online') return;
  const payload = serializeSyncEnvelope({
    kind: 'sync.vector',
    vector: state.dispositivi.vettoreSync,
  });
  if (!payload) return;
  try {
    leggiRelay().inviaSyncDispositivo?.('delta', payload, targetDeviceId);
  } catch {
    // Relay disconnected mid-flight; next reconnect re-triggers anti-entropy.
  }
};

const sendDeltaEntries = (
  entries: readonly EventoLogSync[],
  targetDeviceId?: string,
) => {
  if (entries.length === 0) return;
  const relay = (() => {
    try {
      return leggiRelay();
    } catch {
      return undefined;
    }
  })();
  if (!relay?.inviaSyncDispositivo) return;

  // Chunk delta batches so each frame stays safely below relay payload bounds.
  let batch: EventoLogSync[] = [];
  for (const entry of entries) {
    const candidate = [...batch, entry];
    const encoded = serializeSyncEnvelope({
      kind: 'sync.delta',
      entries: candidate,
    });
    if (encoded) {
      batch = candidate;
    } else {
      if (batch.length > 0) {
        const flushed = serializeSyncEnvelope({
          kind: 'sync.delta',
          entries: batch,
        });
        if (flushed) {
          relay.inviaSyncDispositivo('delta', flushed, targetDeviceId);
        }
      }
      batch = [entry];
    }
  }
  if (batch.length > 0) {
    const flushed = serializeSyncEnvelope({
      kind: 'sync.delta',
      entries: batch,
    });
    if (flushed) {
      relay.inviaSyncDispositivo('delta', flushed, targetDeviceId);
    }
  }
};

export const registerDispositiviSyncListeners = (
  startListening: StartListening,
): void => {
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
    matcher: isAnyOf(statoDispositiviAggiornato, presenzaDispositivoAggiornata),
    effect: (action, { getState }) => {
      const state = getState() as RootState;
      if (presenzaDispositivoAggiornata.match(action)) {
        if (
          action.payload.online &&
          action.payload.deviceId !== state.dispositivi.deviceIdLocale
        ) {
          sendVectorToDevice(state, action.payload.deviceId);
        }
        return;
      }
      if (hasOnlineSiblingDevices(state)) {
        sendVectorToDevice(state);
      }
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
    effect: (action, { dispatch, getState }) => {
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
      if (hasOnlineSiblingDevices(nextState)) {
        const latest = nextState.dispositivi.logSync.at(-1);
        if (latest) {
          sendDeltaEntries([latest]);
        }
      }
    },
  });

  startListening({
    actionCreator: syncDispositivoRicevuto,
    effect: ({ payload }, { dispatch, getState }) => {
      if (payload.syncKind !== 'delta') return;
      const envelope = parseSyncEnvelope(payload.body);
      if (!envelope) return;
      const state = getState() as RootState;

      if (envelope.kind === 'sync.vector') {
        const missing = calcolaDeltaMancante(
          state.dispositivi.logSync,
          envelope.vector,
        );
        sendDeltaEntries(missing, payload.fromDeviceId);
        return;
      }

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
        const latest = getState() as RootState;
        const { op } = entry;
        if (op.kind === 'messaggio.salvato') {
          const exists = latest.messaggiSalvati.dati.messaggi.some(
            item => item.id === op.messaggio.id,
          );
          if (!exists) {
            dispatch(messaggioSalvatoAggiunto(op.messaggio));
          }
        } else if (op.kind === 'gruppo.mute') {
          if (latest.gruppi.perGruppo[op.groupId]) {
            dispatch(
              muteGruppoAggiornato({
                groupId: op.groupId,
                silenziatoFinoA: op.silenziatoFinoA,
                notificaMenzioniQuandoSilenziato:
                  op.notificaMenzioniQuandoSilenziato,
              }),
            );
          }
        }
      }
    },
  });
};
