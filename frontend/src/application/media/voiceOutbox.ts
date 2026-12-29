import { avvisoMostrato } from '../store/feedbackSlice';
import { isAnyOf } from '@reduxjs/toolkit';
import type { GroupId } from '../../domain/gruppi';
import type { MessaggioVocale } from '../../domain/messaggi';
import {
  isQueuedRecording,
  type RegistrazioneInAttesa,
} from '../../domain/persistenza';
import type { TacitusId } from '../../domain/tacitusId';
import type { LocalIdentity } from '../../infrastructure/identity/localIdentityTypes';
import { leggiMediaToken } from '../../infrastructure/media/mediaSessionToken';
import type { RecordedVoiceClip } from '../../infrastructure/media/voiceRecorder';
import {
  deleteQueuedVoiceBlob,
  loadQueuedVoiceBlob,
  saveQueuedVoiceBlob,
} from '../../infrastructure/persistence/voiceCache';
import { generaMessaggioId } from '../../infrastructure/secure-session/sessioniSicure';
import { buildPersistedState } from '../listeners/persistenzaListeners';
import {
  defaultApplicationPorts,
  type ApplicationPorts,
} from '../runtime/applicationPorts';
import {
  contattoAssociato,
  messaggioVocaleGruppoRichiesto,
  messaggioVocaleRichiesto,
  relayConnesso,
  relayDisconnesso,
  relayInConnessione,
  statoApplicazioneBloccato,
} from '../store/eventi';
import {
  identitaLocaleAssente,
  identitaLocaleBloccata,
} from '../store/identitaLocaleSlice';
import type { StartListening } from '../store/listenerMiddleware';
import {
  OUTBOX_FULL_MESSAGE,
  spazioInOutbox,
  outboxAccodata,
  outboxCaricata,
  outboxContattoPulita,
  outboxGruppoPulita,
  outboxRimossa,
} from '../store/outboxSlice';
import type { AppDispatch, RootState } from '../store/rootReducer';
import {
  prepareAndUploadVoiceMessage,
  VoiceUploadError,
} from './voiceMessaging';

type VoiceTarget = { contattoId: TacitusId } | { groupId: GroupId };

const canRecord = (state: RootState, target: VoiceTarget) =>
  'contattoId' in target
    ? !!state.relazioni.contatti[target.contattoId] &&
      !state.relazioni.blocchi[target.contattoId] &&
      state.relazioni.relazioni[target.contattoId]?.stato === 'attiva'
    : state.gruppi.perGruppo[target.groupId]?.stato === 'attivo';

const deliver = (
  target: VoiceTarget,
  vocale: MessaggioVocale,
  dispatch: AppDispatch,
  recording?: RegistrazioneInAttesa,
) => {
  const details = recording
    ? { messageId: recording.id, creatoIl: recording.creatoIl }
    : {};
  if ('contattoId' in target) {
    dispatch(
      messaggioVocaleRichiesto({
        tacitusId: target.contattoId,
        vocale,
        ...details,
      }),
    );
  } else {
    dispatch(
      messaggioVocaleGruppoRichiesto({
        groupId: target.groupId,
        vocale,
        ...details,
      }),
    );
  }
};

const saveState = (
  ports: ApplicationPorts,
  identity: LocalIdentity,
  state: RootState,
) =>
  ports.persistence.enqueueStateSave(
    identity,
    buildPersistedState(state, ports.secureSessions, ports.groupSessions),
  );

export const sendVoiceMessage = async (
  identity: LocalIdentity,
  target: VoiceTarget,
  clip: RecordedVoiceClip,
  dispatch: AppDispatch,
  active = () => true,
): Promise<void> => {
  const ports = defaultApplicationPorts;
  const ensureActive = () => {
    if (!active() || ports.getIdentity()?.storageKey !== identity.storageKey)
      throw new Error('Invio del vocale interrotto.');
  };
  try {
    const vocale = await prepareAndUploadVoiceMessage(identity, clip);
    ensureActive();
    deliver(target, vocale, dispatch);
  } catch (error) {
    if (!(error instanceof VoiceUploadError)) throw error;
    ensureActive();
    const id = generaMessaggioId();
    const { mimeType, waveform, durationMs } = clip;
    const details = {
      id,
      creatoIl: ports.clock(),
      mimeType,
      waveform,
      durationMs,
    };
    const item: RegistrazioneInAttesa =
      'contattoId' in target
        ? {
            ...details,
            kind: 'contatto.registrazione',
            contattoId: target.contattoId,
          }
        : { ...details, kind: 'gruppo.registrazione', groupId: target.groupId };
    await saveQueuedVoiceBlob(identity, id, clip.bytes);
    try {
      await dispatch(async (send, getState) => {
        ensureActive();
        if (!canRecord(getState(), target))
          throw new Error('La conversazione non è più attiva.');
        if (!spazioInOutbox(getState().outbox, id))
          throw new Error(OUTBOX_FULL_MESSAGE);
        send(outboxAccodata(item));
        await saveState(ports, identity, getState());
        if (
          active() &&
          getState().outbox.items.some(pending => pending.id === id)
        )
          send(
            avvisoMostrato(
              'Vocale salvato sul dispositivo. Invio automatico alla riconnessione.',
            ),
          );
      });
    } catch (reason) {
      dispatch(outboxRimossa(id));
      await deleteQueuedVoiceBlob(identity, id);
      throw reason;
    }
  }
};

type VoiceDrain = { upload?: { id: string; controller: AbortController } };
const VOICE_RETRY_DELAY_MS = 30_000;

export const registerVoiceQueue = (
  startListening: StartListening,
  ports: ApplicationPorts = defaultApplicationPorts,
) => {
  let current: VoiceDrain | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;

  startListening({
    matcher: isAnyOf(
      statoApplicazioneBloccato,
      identitaLocaleAssente,
      identitaLocaleBloccata,
      relayDisconnesso,
      relayInConnessione,
    ),
    effect: () => {
      current?.upload?.controller.abort();
      current = undefined;
      clearTimeout(retry);
    },
  });

  startListening({
    matcher: isAnyOf(outboxContattoPulita, outboxGruppoPulita, outboxRimossa),
    effect: async (_, api) => {
      const previous = api
        .getOriginalState()
        .outbox.items.filter(
          item =>
            isQueuedRecording(item) ||
            item.kind === 'contatto.vocale' ||
            item.kind === 'gruppo.vocale',
        );
      if (!previous.length) return;
      const identity = ports.getIdentity();
      if (!identity) return;
      const ids = new Set(api.getState().outbox.items.map(item => item.id));
      const removed = previous.filter(item => !ids.has(item.id));
      if (!removed.length) return;
      if (current?.upload && !ids.has(current.upload.id))
        current.upload.controller.abort();
      // Delete the pinned local audio only once the relay confirmation
      // (or explicit cancellation) has reached the encrypted snapshot.
      const state = api.getState();
      if (
        state.identitaLocale.stato !== 'pronta' ||
        ports.getIdentity()?.storageKey !== identity.storageKey
      )
        return;
      try {
        await saveState(ports, identity, state);
        for (const item of removed)
          await deleteQueuedVoiceBlob(identity, item.id);
      } catch {
        // Persistence reports the failure and the last durable snapshot still needs the recording.
      }
    },
  });

  startListening({
    matcher: isAnyOf(
      relayConnesso,
      outboxCaricata,
      outboxAccodata,
      contattoAssociato,
    ),
    effect: async (action, { getState, dispatch }) => {
      if (outboxAccodata.match(action) && !isQueuedRecording(action.payload))
        return;
      const flush = async () => {
        if (
          current ||
          getState().connessioneRelay !== 'online' ||
          !getState().outbox.items.some(isQueuedRecording)
        )
          return;
        const identity = ports.getIdentity();
        if (!identity || !leggiMediaToken()) return;
        clearTimeout(retry);
        const run: VoiceDrain = {};
        current = run;
        const active = (item: RegistrazioneInAttesa) => {
          const state = getState();
          return (
            current === run &&
            state.connessioneRelay === 'online' &&
            state.identitaLocale.stato === 'pronta' &&
            ports.getIdentity()?.storageKey === identity.storageKey &&
            state.outbox.items.includes(item) &&
            canRecord(state, item)
          );
        };
        try {
          const attempted = new Set<string>();
          while (current === run) {
            const item = getState()
              .outbox.items.filter(isQueuedRecording)
              .find(entry => !attempted.has(entry.id) && active(entry));
            if (!item) break;
            attempted.add(item.id);
            try {
              const bytes = await loadQueuedVoiceBlob(identity, item.id);
              if (!bytes || !active(item)) continue;
              const { mimeType, durationMs, waveform } = item;
              const controller = new AbortController();
              run.upload = { id: item.id, controller };
              const vocale = await prepareAndUploadVoiceMessage(
                identity,
                { bytes, mimeType, durationMs, waveform },
                { clientOptions: { signal: controller.signal } },
              );
              run.upload = undefined;
              if (!active(item)) continue;
              // The voice listener replaces this recording under the same ID.
              // Until the relay acknowledges it the pinned recording stays available.
              deliver(item, vocale, dispatch, item);
            } catch {
              run.upload = undefined;
              // The encrypted local recording remains available for another attempt.
            }
          }
        } finally {
          if (current === run) {
            if (getState().outbox.items.filter(isQueuedRecording).some(active))
              retry = setTimeout(flush, VOICE_RETRY_DELAY_MS);
            current = undefined;
          }
        }
      };
      await flush();
    },
  });
};
