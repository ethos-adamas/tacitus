import { isAnyOf } from '@reduxjs/toolkit';
import type { TacitusId } from '../../domain/tacitusId';
import { serializeContenutoMessaggio } from '../../infrastructure/messaging/contenutiMessaggio';
import type { AttachmentCheckpoint } from '../../infrastructure/persistence/attachmentCheckpoints';
import type { ApplicationPorts } from '../runtime/applicationPorts';
import { generaMessaggioId } from '../../infrastructure/secure-session/sessioniSicure';
import {
  erroreMessaggioGruppoRelayRicevuto,
  erroreMessaggioRelayRicevuto,
  messaggioConfermatoRelay,
  messaggioGruppoConfermatoRelay,
  statoCrittograficoAggiornato,
} from '../store/eventi';
import type { StartListening } from '../store/listenerMiddleware';
import type { AppStore } from '../store/rootReducer';
import { sendEncryptedPeerContentFrame } from './sendEncryptedPeerFrame';

type DeliveryStore = Pick<AppStore, 'getState' | 'dispatch'>;
export const createAttachmentDelivery = (ports: ApplicationPorts) => {
  const requests = new Map<string, (ok: boolean) => void>();

  const registerAttachmentAcks = (startListening: StartListening) => {
    startListening({
      matcher: isAnyOf(
        messaggioConfermatoRelay,
        messaggioGruppoConfermatoRelay,
      ),
      effect: action => {
        if (
          messaggioConfermatoRelay.match(action) ||
          messaggioGruppoConfermatoRelay.match(action)
        )
          requests.get(action.payload)?.(true);
      },
    });
    startListening({
      matcher: isAnyOf(
        erroreMessaggioRelayRicevuto,
        erroreMessaggioGruppoRelayRicevuto,
      ),
      effect: action => {
        if (
          erroreMessaggioGruppoRelayRicevuto.match(action) ||
          erroreMessaggioRelayRicevuto.match(action)
        )
          requests.get(action.payload.richiesta)?.(false);
      },
    });
  };

  // The encrypted manifest is a single ordinary offline-capable chat message.
  // Retrying it can produce another envelope but the same attachment ID.
  const deliverAttachment = (
    store: DeliveryStore,
    checkpoint: AttachmentCheckpoint,
    signal: AbortSignal,
  ): Promise<void> => {
    const { manifest, created } = checkpoint;
    const payload = serializeContenutoMessaggio(manifest);
    const sent: string[] = [];
    try {
      if (checkpoint.scope === 'contatto') {
        sent.push(
          ...sendEncryptedPeerContentFrame({
            state: store.getState(),
            sessioni: ports.secureSessions,
            relay: ports.getRelay(),
            peer: checkpoint.scopeId,
            payload,
            nowMs: created,
            includeOfflineCapableDevices: true,
          }),
        );
      } else {
        const body = ports.groupSessions.cifraContenuto(
          checkpoint.scopeId,
          payload,
          created,
          generaMessaggioId(),
        );
        const request = ports
          .getRelay()
          .inviaMessaggioGruppo(checkpoint.scopeId, body);
        if (typeof request === 'string') sent.push(request);
      }
    } finally {
      store.dispatch(statoCrittograficoAggiornato());
    }
    if (!sent.length) return Promise.resolve();
    return new Promise((resolve, reject) => {
      let remaining = sent.length;
      const finish = (ok: boolean) => {
        clearTimeout(timer);
        signal.removeEventListener('abort', cancel);
        for (const request of sent) requests.delete(request);
        if (ok) resolve();
        else reject(new Error('Consegna non confermata.'));
      };
      const cancel = () => finish(false);
      const timer = setTimeout(cancel, 30_000);
      signal.addEventListener('abort', cancel, { once: true });
      for (const request of sent)
        requests.set(request, ok => {
          requests.delete(request);
          if (ok || --remaining === 0) finish(ok);
        });
    });
  };

  // Reuse the authenticated consent/cancel controls for live peers. An offline
  // recipient can accept and download without ever reconnecting to the sender.
  const sendConsent = (
    store: DeliveryStore,
    peer: TacitusId,
    job: AttachmentCheckpoint,
    decision: 'cancel' | boolean,
  ) => {
    if (store.getState().presenzeContatti[peer] !== 'online') return;
    const prefix = job.manifest.file ? 'file' : 'album';
    const frame =
      decision === 'cancel'
        ? { type: prefix + '.cancel', id: job.manifest.id }
        : { type: prefix + '.answer', id: job.manifest.id, accepted: decision };
    try {
      sendEncryptedPeerContentFrame({
        state: store.getState(),
        sessioni: ports.secureSessions,
        relay: ports.getRelay(),
        peer,
        payload: JSON.stringify(frame),
        nowMs: ports.clock(),
      });
    } catch {
      // Consent remains local if the live peer has disconnected.
    } finally {
      store.dispatch(statoCrittograficoAggiornato());
    }
  };

  return { registerAttachmentAcks, deliverAttachment, sendConsent };
};
