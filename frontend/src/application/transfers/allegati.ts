import { isAnyOf } from '@reduxjs/toolkit';
import type { GroupId } from '../../domain/gruppi';
import { ASYNC_ATTACHMENTS_FEATURE } from '../../domain/relazioni';
import {
  MAX_GROUP_FILE_BYTES,
  requiresMediaConsent,
  type FileKind,
  type Messaggio,
} from '../../domain/messaggi';
import type { TacitusId } from '../../domain/tacitusId';
import {
  defaultApplicationPorts,
  requireIdentity,
  type ApplicationPorts,
} from '../runtime/applicationPorts';
import { isAttachmentTransferError } from '../../infrastructure/media/attachmentTransport';
import { MAX_SYNC_BLOB_PLAINTEXT_BYTES } from '../../infrastructure/media/syncBlobClient';
import {
  ATTACHMENT_TTL_MS,
  attachmentSize,
} from '../../infrastructure/messaging/attachmentManifest';
import type {
  AttachmentCheckpoint,
  AttachmentTarget,
} from '../../infrastructure/persistence/attachmentCheckpoints';
import {
  consensoFotoCambiato,
  invioAlbumRifiutato,
  messaggioAlbumRifiutato,
  preferenzeAlbumCaricate,
  offertaAlbumChiusa,
  offertaAlbumRicevuta,
  offertaFileChiusa,
  offertaFileRicevuta,
  progressoAlbumCambiato,
  ricezioneFotoCambiata,
} from '../store/albumSlice';
import {
  assetSincronizzato,
  codaDrenata,
  contattoAssociato,
  contattoBloccato,
  contattoRimosso,
  gruppoSciolto,
  membroGruppoRimosso,
  membroGruppoUscitoRicevuto,
  membroGruppoOnlineRicevuto,
  revocheGruppoApplicate,
  messaggioGruppoInviato,
  messaggioGruppoRicevuto,
  messaggioInviato,
  messaggioRicevuto,
  notificaGruppoRichiesta,
  notificaMessaggioRichiesta,
  presenzaContattoCambiata,
  relazioneDisattivata,
  relayConnesso,
  relayDisconnesso,
  relayInConnessione,
  sessioneSicuraStabilita,
  statoApplicazioneBloccato,
  statoGruppoApplicato,
} from '../store/eventi';
import { erroreMostrato } from '../store/feedbackSlice';
import { statoDispositiviResettato } from '../store/dispositiviSlice';
import {
  gruppoEliminatoLocalmente,
  gruppoStatoCambiato,
  prontezzaGruppoCambiata,
  membroGruppoRimossoLocalmente,
} from '../store/gruppiSlice';
import {
  identitaLocaleAssente,
  identitaLocaleDisponibile,
  identitaLocaleBloccata,
  identitaLocaleSostituitaDaAltraScheda,
} from '../store/identitaLocaleSlice';
import type { StartListening } from '../store/listenerMiddleware';
import type { AppStore, RootState } from '../store/rootReducer';
import { createAttachmentDelivery } from './attachmentDelivery';
import { attachmentConsent } from './attachmentConsent';
import {
  browserAttachmentPort,
  type IncomingAttachment,
} from './attachmentPort';
export type { AttachmentInbox } from './attachmentPort';
type Store = Pick<AppStore, 'getState' | 'dispatch'>;
type ScopeId = TacitusId | GroupId;
type Transfer = {
  data: AttachmentCheckpoint;
  notify: boolean;
  running?: AbortController;
  paused?: boolean;
  saving?: boolean;
  cancelled?: boolean;
  live?: boolean;
  consent?: (accepted: boolean) => void;
  decision?: boolean;
  resolve?: (completed: boolean) => void;
  expires?: ReturnType<typeof setTimeout>;
  retryTimer?: ReturnType<typeof setTimeout>;
  attempts?: number;
};

export const MAX_TRANSFERS = 32;
export const MAX_PENDING_BYTES = 128 * 1024 * 1024;

const acceptedForDownload = (
  state: RootState,
  job: IncomingAttachment | AttachmentCheckpoint,
): boolean => attachmentConsent(state, job, job.manifest.file) === 'allow';

export const createAttachmentTransfers = (
  store: Store,
  ports: ApplicationPorts,
) => {
  // Only progress and prompts enter Redux. Keys stay in this store's controller
  // while unlocked and in the encrypted checkpoint at rest.
  const jobs = new Map<string, Transfer>();
  const io = ports.attachments ?? browserAttachmentPort;
  const { registerAttachmentAcks, sendConsent, deliverAttachment } =
    createAttachmentDelivery(ports);
  let active = true;
  let epoch = 0;
  let loading: Promise<void> | undefined;
  let ready = false;
  let awaitHistorySave: (() => Promise<boolean>) | undefined;
  let staging:
    | {
        target: AttachmentTarget;
        controller: AbortController;
        bytes: number;
        foreground: boolean;
      }
    | undefined;

  const progress = (tacitusId: ScopeId, testo?: string, paused = false) => {
    store.dispatch(progressoAlbumCambiato({ tacitusId, testo, paused }));
  };
  const report = (message: string) => {
    store.dispatch(erroreMostrato(message));
  };
  const current = (task: Transfer) => jobs.get(task.data.manifest.id) === task;
  const admitted = (state: RootState, job: AttachmentCheckpoint): boolean => {
    if (state.identitaLocale.stato !== 'pronta') return false;
    const own = state.identitaLocale.identita.tacitusId;
    if (job.upload && job.fromId !== own) return false;
    const consent = attachmentConsent(state, job, job.manifest.file);
    if (consent === 'block' || (job.accepted && consent !== 'allow'))
      return false;
    if (job.scope === 'contatto') {
      if (job.scopeId === own) return !!job.replica && job.fromId === own;
      return job.upload || !!job.replica || job.fromId === job.scopeId;
    }
    return Boolean(
      attachmentSize(job.manifest) <= MAX_GROUP_FILE_BYTES &&
      (!job.upload || job.groupAudience === audience(state, job)),
    );
  };

  const audience = (
    state: RootState,
    target: AttachmentTarget,
  ): string | undefined => {
    if (target.scope === 'contatto') return undefined;
    const group = state.gruppi.perGruppo[target.scopeId];
    return (
      group &&
      Object.values(group.membri)
        .map(m => m.tacitusId + '/' + m.epoca)
        .sort()
        .join(',')
    );
  };

  const legacyPeer = (state: RootState, peer: TacitusId): boolean => {
    const features = state.relazioni.peerFeatures[peer];
    return (
      features !== undefined && !features.includes(ASYNC_ATTACHMENTS_FEATURE)
    );
  };

  const canSend = (state: RootState, target: AttachmentTarget): boolean => {
    if (target.scope === 'gruppo')
      return (
        state.gruppi.perGruppo[target.scopeId]?.stato === 'attivo' &&
        state.gruppi.prontiPerGruppo[target.scopeId] &&
        ports.groupSessions.pronto(target.scopeId)
      );
    const peer = target.scopeId;
    const relation = state.relazioni.relazioni[peer];
    return Boolean(
      !legacyPeer(state, peer) &&
      state.relazioni.contatti[peer] &&
      !state.relazioni.blocchi[peer] &&
      relation?.stato === 'attiva' &&
      (state.presenzeContatti[peer] === 'online' || relation?.offlineCapable) &&
      ports.secureSessions.pronta(peer),
    );
  };

  const exists = (state: RootState, job: AttachmentCheckpoint) => {
    if (
      job.replica &&
      job.scope === 'contatto' &&
      state.identitaLocale.stato === 'pronta' &&
      job.scopeId === state.identitaLocale.identita.tacitusId
    )
      return state.messaggiSalvati.dati.messaggi.some(
        m => m.album?.id === job.manifest.id,
      );
    const messages =
      job.scope === 'gruppo'
        ? state.gruppi.perGruppo[job.scopeId]?.messaggi
        : state.conversazioni.perContatto[job.scopeId]?.messaggi;
    return messages?.some(message => message.id === job.manifest.id);
  };

  const attachmentForSync = (scopeId: string, id: string) => {
    const job = jobs.get(id)?.data;
    if (job?.scopeId === scopeId && job.stored && !job.replica)
      return job.manifest;
  };

  const isDownloading = (scopeId: string, id: string): boolean => {
    const job = jobs.get(id)?.data;
    return job?.scopeId === scopeId && !job.upload && job.accepted;
  };

  const hasCapacity = (bytes: number, includeStaging = true) => {
    const reserved = includeStaging && staging;
    if (jobs.size + (reserved ? 1 : 0) >= MAX_TRANSFERS) return false;
    if (reserved) bytes += reserved.bytes;
    for (const { data } of jobs.values())
      bytes += attachmentSize(data.manifest);
    return bytes <= MAX_PENDING_BYTES;
  };

  const closeOffer = (job: AttachmentCheckpoint) => {
    if (job.scope !== 'contatto' || job.upload) return;
    const state = store.getState().album;
    if (state.offerteFile[job.scopeId]?.id === job.manifest.id)
      store.dispatch(offertaFileChiusa(job.scopeId));
    if (state.offerte[job.scopeId]?.id === job.manifest.id)
      store.dispatch(offertaAlbumChiusa(job.scopeId));
  };

  const add = (task: Transfer) => {
    jobs.set(task.data.manifest.id, task);
    task.expires = setTimeout(
      () => {
        if (current(task)) {
          if (task.data.accepted)
            report('Trasferimento scaduto. Invia di nuovo l’allegato.');
          remove(task, false);
        }
      },
      Math.max(0, task.data.expires - ports.clock()),
    );
  };

  const remove = (task: Transfer, completed: boolean) => {
    if (!current(task)) return;
    const { data } = task;
    jobs.delete(data.manifest.id);
    task.cancelled = !completed;
    clearTimeout(task.expires);
    clearTimeout(task.retryTimer);
    task.running?.abort();
    task.consent?.(false);
    closeOffer(data);
    if (
      data.accepted &&
      ![...jobs.values()].some(
        other =>
          other.data.scopeId === data.scopeId &&
          (other.running || other.paused),
      )
    )
      progress(data.scopeId);
    if (data.stored && !completed)
      void io
        .deleteContactAlbums(data.scopeId, data.manifest.id)
        .catch(() => undefined);
    if (completed && awaitHistorySave) {
      const generation = epoch;
      void awaitHistorySave()
        .then(saved => {
          if (saved && generation === epoch) return io.deleteAttachment(data);
        })
        .catch(() => undefined);
    } else void io.deleteAttachment(data).catch(() => undefined);
    task.resolve?.(completed);
    queueMicrotask(schedule);
  };

  const showOffer = (job: AttachmentCheckpoint) => {
    if (job.scope !== 'contatto') return;
    const { scopeId: tacitusId, manifest } = job;
    const album = store.getState().album;
    if (album.offerte[tacitusId] || album.offerteFile[tacitusId]) return;
    if (manifest.file)
      store.dispatch(
        offertaFileRicevuta({
          tacitusId,
          id: manifest.id,
          name: manifest.file.name,
          size: manifest.file.size,
        }),
      );
    else
      store.dispatch(
        offertaAlbumRicevuta({
          tacitusId,
          id: manifest.id,
          count: manifest.sizes.length,
        }),
      );
  };

  const recordMessage = (task: Transfer) => {
    const { data: job } = task;
    const { manifest } = job;
    const own = requireIdentity(ports).tacitusId;
    const message: Messaggio = {
      id: manifest.id,
      creatoIl: job.created,
      testo: manifest.caption,
      direzione: job.fromId === own ? 'inviato' : 'ricevuto',
      ...(manifest.file
        ? { file: manifest.file }
        : { album: { id: manifest.id, count: manifest.sizes.length } }),
    };
    if (job.scope === 'gruppo') {
      const action = job.upload
        ? messaggioGruppoInviato
        : messaggioGruppoRicevuto;
      store.dispatch(
        action({
          groupId: job.scopeId,
          messaggio: {
            ...message,
            mittenteId: job.fromId,
            mittenteNickname: job.nickname,
          },
        }),
      );
      if (task.notify) store.dispatch(notificaGruppoRichiesta(job.scopeId));
    } else {
      const action = job.upload ? messaggioInviato : messaggioRicevuto;
      store.dispatch(action({ tacitusId: job.scopeId, messaggio: message }));
      if (task.notify) store.dispatch(notificaMessaggioRichiesta(job.scopeId));
    }
    if (
      !job.upload &&
      job.fromId !== own &&
      attachmentSize(manifest) <= MAX_SYNC_BLOB_PLAINTEXT_BYTES
    )
      void io.announceLocalSyncedAsset(
        manifest.file ? 'file' : 'album',
        job.scopeId,
        manifest.id,
      );
  };

  const awaitLiveConsent = (task: Transfer): Promise<boolean> => {
    if (task.decision !== undefined) return Promise.resolve(task.decision);
    if (!task.live) return Promise.resolve(true);
    progress(task.data.scopeId, 'In attesa del consenso…');
    return new Promise(resolve => {
      const timer = setTimeout(() => finish(true), 120_000);
      const finish = (accepted: boolean) => {
        clearTimeout(timer);
        task.consent = undefined;
        resolve(accepted);
      };
      task.consent = finish;
    });
  };

  const retry = (task: Transfer, reason: unknown) => {
    const status = isAttachmentTransferError(reason)
      ? reason.attachmentStatus
      : undefined;
    const transient =
      reason instanceof TypeError ||
      (reason instanceof DOMException && reason.name === 'TimeoutError') ||
      status === 429 ||
      (status !== undefined && status >= 500 && status !== 507);
    const attempts = task.attempts ?? 0;
    if (!transient || attempts >= 3) return;
    task.attempts = attempts + 1;
    const delay =
      (status === 429 ? 60_000 : 2000 * 2 ** attempts) +
      Math.floor(Math.random() * 500);
    task.retryTimer = setTimeout(() => {
      if (!current(task) || !ready) return;
      task.paused = false;
      schedule();
    }, delay);
  };

  const run = async (task: Transfer) => {
    const { data: job } = task;
    const controller = new AbortController();
    task.running = controller;
    const { signal } = controller;
    try {
      const identity = requireIdentity(ports);
      await io.transferBlocks(identity, job, signal, label =>
        progress(job.scopeId, label),
      );
      signal.throwIfAborted();
      if (!admitted(store.getState(), job)) return remove(task, false);
      await io.storeCompletedAttachment(identity, job, signal);
      signal.throwIfAborted();
      if (job.upload && !job.announced) {
        if (!admitted(store.getState(), job)) return remove(task, false);
        if (!canSend(store.getState(), job))
          throw new Error('Sessione non pronta.');
        task.live =
          job.scope === 'contatto' &&
          store.getState().presenzeContatti[job.scopeId] === 'online';
        await deliverAttachment(store, job, signal);
        signal.throwIfAborted();
        job.announced = true;
        await io.commitAttachment(identity, job);
        signal.throwIfAborted();
        if (
          requiresMediaConsent(job.manifest.file) &&
          !(await awaitLiveConsent(task))
        ) {
          if (current(task)) {
            if (job.scope === 'contatto' && !job.manifest.file)
              store.dispatch(invioAlbumRifiutato(job.scopeId));
            report(
              job.manifest.file
                ? 'File rifiutato dal contatto.'
                : messaggioAlbumRifiutato,
            );
            remove(task, false);
          }
          return;
        }
      }
      signal.throwIfAborted();
      if (!admitted(store.getState(), job)) return remove(task, false);
      if (exists(store.getState(), job)) {
        // A history delta may already have mounted the gallery. Saving the
        // bytes alone does not wake it, and replaying the message duplicates
        // unread notifications.
        store.dispatch(
          assetSincronizzato({
            assetKind: job.manifest.file ? 'file' : 'album',
            scopeId: job.scopeId,
            assetId: job.manifest.id,
          }),
        );
      } else if (job.replica) {
        return remove(task, false);
      } else recordMessage(task);
      remove(task, true);
    } catch (reason) {
      if (!current(task)) {
        if (job.stored && task.cancelled)
          void io
            .deleteContactAlbums(job.scopeId, job.manifest.id)
            .catch(() => undefined);
        return;
      }
      if (
        !job.upload &&
        reason instanceof DOMException &&
        reason.name === 'DataError'
      ) {
        report('Allegato ricevuto non valido.');
        remove(task, false);
        return;
      }
      if (isAttachmentTransferError(reason)) {
        if (reason.attachmentStatus === 404 && !job.upload) {
          report(reason.message);
          remove(task, false);
          return;
        }
        if (reason.attachmentStatus === 507 || reason.attachmentStatus === 429)
          report(reason.message);
      }
      task.running = undefined;
      task.paused = !signal.aborted || !ready;
      if (ready && task.paused) retry(task, reason);
      progress(
        job.scopeId,
        'Trasferimento in pausa · ' +
          Math.floor((job.next * 100) / job.manifest.blocks.length) +
          '%',
        true,
      );
      if (
        reason instanceof DOMException &&
        reason.name === 'QuotaExceededError'
      )
        report('Spazio locale esaurito. Libera spazio per riprendere.');
      task.resolve?.(true);
      task.resolve = undefined;
      schedule();
    }
  };

  const schedule = () => {
    if (!active || store.getState().identitaLocale.stato !== 'pronta') return;
    const busy = new Set<ScopeId>();
    let workers = 0;
    if (staging) busy.add(staging.target.scopeId);
    for (const task of jobs.values()) {
      if (task.running) workers++;
      if (task.running || task.paused || task.saving)
        busy.add(task.data.scopeId);
    }
    for (const task of jobs.values()) {
      const job = task.data;
      const state = store.getState();
      if (!admitted(state, job) || job.expires <= ports.clock()) {
        remove(task, false);
        continue;
      }
      if (task.running || busy.has(job.scopeId)) continue;
      if (!job.accepted) {
        showOffer(job);
        continue;
      }
      // Keep FIFO within each chat, including when its first transfer is
      // waiting for an updated peer or for a secure session.
      busy.add(job.scopeId);
      if (
        job.scope === 'contatto' &&
        job.upload &&
        legacyPeer(state, job.scopeId)
      ) {
        progress(job.scopeId, 'Il contatto deve aggiornare Tacitus.');
        continue;
      }
      if (
        workers >= 2 ||
        !ready ||
        !io.mediaReady() ||
        state.connessioneRelay !== 'online' ||
        (job.upload && !canSend(state, job))
      ) {
        if (!state.album.progresso[job.scopeId])
          progress(job.scopeId, 'In attesa della connessione…');
        continue;
      }
      workers++;
      void run(task);
    }
  };

  const restore = (): Promise<void> => {
    const generation = epoch;
    if (!loading)
      loading = (async () => {
        const identity = requireIdentity(ports);
        const checkpoints = await io.pendingAttachments(identity);
        if (generation !== epoch) return;
        for (const job of checkpoints) {
          if (generation !== epoch) return;
          if (jobs.has(job.manifest.id)) continue;
          if (!job.upload)
            job.accepted = acceptedForDownload(store.getState(), job);
          if (
            exists(store.getState(), job) &&
            (job.upload ||
              job.stored ||
              (await io.hasLocalAttachment(identity, job)))
          )
            await io.deleteAttachment(job);
          else add({ data: job, notify: false });
        }
      })().catch(() => {
        if (generation === epoch) {
          loading = undefined;
          report('Ripristino allegati non riuscito.');
        }
      });
    return loading;
  };

  const MAX_LEGACY_FILE_BYTES = 10 * 1024 * 1024;
  const usaAllegatiAsincroni = (
    peer?: TacitusId,
    caption?: string,
    fileSize = 0,
  ) => {
    if (!active) return false;
    const state = store.getState();
    if (state.connessioneRelay !== 'online')
      return state.identitaLocale.stato === 'pronta';
    if (
      peer &&
      state.presenzeContatti[peer] === 'online' &&
      legacyPeer(state, peer) &&
      !caption &&
      fileSize <= MAX_LEGACY_FILE_BYTES
    )
      return false;
    return io.mediaReady();
  };

  const canQueue = (target: AttachmentTarget) => {
    const state = store.getState();
    if (target.scope === 'contatto') {
      const peer = target.scopeId;
      return Boolean(
        state.relazioni.contatti[peer] &&
        !state.relazioni.blocchi[peer] &&
        state.relazioni.relazioni[peer]?.offlineCapable,
      );
    }
    const group = state.gruppi.perGruppo[target.scopeId];
    return group?.stato === 'attivo' && Object.keys(group.membri).length > 1;
  };

  const inviaAllegato = async (
    target: AttachmentTarget,
    input: File | Uint8Array[],
    caption = '',
    kind?: FileKind,
  ): Promise<boolean> => {
    const foreground = !store.getState().album.progresso[target.scopeId];
    const queued = [...jobs.values()].filter(
      task => task.data.scopeId === target.scopeId && task.data.accepted,
    );
    if (staging || (!foreground && !queued.length)) {
      report('Attendi la fine del trasferimento.');
      return false;
    }
    if (!canQueue(target) && !canSend(store.getState(), target)) {
      report('Connessione protetta non pronta.');
      return false;
    }
    const controller = new AbortController();
    const bytes = Array.isArray(input)
      ? input.reduce((size, image) => size + image.byteLength, 0)
      : input.size;
    staging = { target, controller, bytes, foreground };
    const groupAudience = audience(store.getState(), target);
    if (foreground)
      progress(
        target.scopeId,
        Array.isArray(input) ? 'Preparazione album…' : 'Preparazione file…',
      );
    let job: AttachmentCheckpoint;
    try {
      await restore();
      controller.signal.throwIfAborted();
      if (!hasCapacity(bytes, false)) {
        report(
          'Troppi allegati in attesa. Completa o annulla un trasferimento e riprova.',
        );
        return false;
      }
      job = await io.stageUpload(
        requireIdentity(ports),
        target,
        input,
        caption,
        controller.signal,
        groupAudience,
        () =>
          Math.max(
            ports.clock(),
            ...queued
              .filter(task => task.data.upload)
              .map(task => task.data.created + 1),
          ),
        kind,
      );
      if (
        controller.signal.aborted ||
        !admitted(store.getState(), job) ||
        !hasCapacity(attachmentSize(job.manifest), false)
      ) {
        await io.deleteAttachment(job);
        if (!controller.signal.aborted)
          report('Trasferimento non disponibile. Riprova più tardi.');
        return false;
      }
    } catch (reason) {
      if (!controller.signal.aborted)
        report(
          reason instanceof DOMException && reason.name === 'QuotaExceededError'
            ? reason.message
            : reason instanceof Error && !(reason instanceof DOMException)
              ? reason.message
              : 'Impossibile preparare l’allegato.',
        );
      return false;
    } finally {
      if (staging?.controller === controller) {
        staging = undefined;
        if (foreground) progress(target.scopeId);
        queueMicrotask(schedule);
      }
    }
    return new Promise(resolve => {
      const task: Transfer = { data: job, notify: false, resolve };
      add(task);
      schedule();
      // The video draft can stage the next clip once the encrypted checkpoint
      // is durable. The scheduler still delivers one attachment per chat.
      if (
        !task.running ||
        kind === 'video' ||
        (kind === 'document' &&
          job.manifest.file?.mimeType.startsWith('video/'))
      )
        resolve(true);
    });
  };

  const riceviAllegato = async (input: IncomingAttachment): Promise<void> => {
    if (!active || store.getState().identitaLocale.stato !== 'pronta') return;
    const generation = epoch;
    const identity = requireIdentity(ports);
    await restore();
    if (generation !== epoch) return;
    const state = store.getState();
    const { manifest, fromId } = input;
    const job: AttachmentCheckpoint = {
      ...(input.scope === 'contatto'
        ? { scope: input.scope, scopeId: input.scopeId }
        : { scope: input.scope, scopeId: input.scopeId }),
      fromId,
      nickname:
        input.nickname ?? state.relazioni.contatti[fromId]?.nickname ?? '',
      manifest,
      created: input.creatoIl,
      expires: Math.min(ports.clock(), input.creatoIl) + ATTACHMENT_TTL_MS,
      upload: false,
      next: 0,
      accepted: acceptedForDownload(state, input),
      ...(input.replica && { replica: true }),
    };
    if (jobs.has(manifest.id)) return;
    const recorded = exists(state, job);
    if (job.replica && !recorded) return;
    if (recorded && (await io.hasLocalAttachment(identity, job))) return;
    if (generation !== epoch || jobs.has(manifest.id)) return;
    if (
      !admitted(store.getState(), job) ||
      job.expires <= ports.clock() ||
      !hasCapacity(attachmentSize(manifest))
    ) {
      if (!job.replica && job.scope === 'contatto')
        sendConsent(store, job.scopeId, job, false);
      return;
    }
    const task: Transfer = {
      data: job,
      notify: input.notify && job.accepted,
      saving: true,
    };
    add(task);
    try {
      await io.commitAttachment(identity, job);
      if (!current(task)) return;
      task.saving = false;
      if (!job.replica && job.scope === 'contatto') {
        if (job.accepted) sendConsent(store, job.scopeId, job, true);
        else if (input.notify)
          store.dispatch(notificaMessaggioRichiesta(job.scopeId));
      }
      schedule();
    } catch {
      if (current(task)) {
        remove(task, false);
        report('Impossibile salvare la proposta di allegato.');
      }
    }
  };

  const rispondiAllegato = (
    peer: TacitusId,
    file: boolean,
    accepted: boolean,
  ): boolean => {
    if (!active) return false;
    const album = store.getState().album;
    const offer = file ? album.offerteFile[peer] : album.offerte[peer];
    const task = offer && jobs.get(offer.id);
    if (!task || task.data.upload || task.data.scopeId !== peer) return false;
    closeOffer(task.data);
    if (!accepted || !admitted(store.getState(), task.data)) {
      if (!task.data.replica) sendConsent(store, peer, task.data, false);
      remove(task, false);
      store.dispatch(
        consensoFotoCambiato({ tacitusId: peer, consenso: 'block' }),
      );
      return true;
    }
    store.dispatch(
      consensoFotoCambiato({ tacitusId: peer, consenso: 'allow' }),
    );
    return true;
  };

  const controlloAllegato = (
    peer: TacitusId,
    id: string,
    decision: boolean | 'cancel',
  ): boolean => {
    const task = jobs.get(id);
    if (!task || task.data.scope !== 'contatto' || task.data.scopeId !== peer)
      return false;
    if (decision === 'cancel') {
      if (!task.data.upload) remove(task, false);
    } else if (task.data.upload) {
      task.decision = decision;
      task.consent?.(decision);
    }
    return true;
  };

  const annullaAllegato = (scopeId: ScopeId): boolean => {
    if (staging?.target.scopeId === scopeId && staging.foreground) {
      staging.controller.abort();
      return true;
    }
    for (const task of jobs.values()) {
      if (task.data.scopeId !== scopeId || !task.data.accepted) continue;
      if (task.data.upload && task.live && task.data.scope === 'contatto')
        sendConsent(store, task.data.scopeId, task.data, 'cancel');
      remove(task, false);
      return true;
    }
    return false;
  };

  const resume = (task: Transfer) => {
    clearTimeout(task.retryTimer);
    task.attempts = 0;
    task.paused = false;
  };

  const riprendiAllegato = (scopeId: ScopeId) => {
    for (const task of jobs.values())
      if (task.data.scopeId === scopeId) resume(task);
    schedule();
  };

  const reset = () => {
    epoch++;
    ready = false;
    loading = undefined;
    staging?.controller.abort();
    staging = undefined;
    for (const task of jobs.values()) {
      task.running?.abort();
      clearTimeout(task.expires);
      clearTimeout(task.retryTimer);
      task.consent?.(true);
      task.resolve?.(true);
    }
    jobs.clear();
  };

  const registerListeners = (
    startListening: StartListening,
    awaitSave?: () => Promise<boolean>,
  ) => {
    awaitHistorySave = awaitSave;
    registerAttachmentAcks(startListening);
    startListening({
      actionCreator: identitaLocaleDisponibile,
      effect: async () => {
        if (!active || !io.canRestore()) return;
        const generation = epoch;
        await restore();
        if (active && generation === epoch) schedule();
      },
    });
    startListening({
      matcher: isAnyOf(
        statoDispositiviResettato,
        identitaLocaleAssente,
        identitaLocaleBloccata,
        statoApplicazioneBloccato,
        identitaLocaleSostituitaDaAltraScheda,
      ),
      effect: () => {
        if (active) reset();
      },
    });
    startListening({
      matcher: isAnyOf(relayInConnessione, relayDisconnesso),
      effect: () => {
        if (!active) return;
        ready = false;
        for (const task of jobs.values()) {
          task.live = false;
          clearTimeout(task.retryTimer);
          task.consent?.(true);
          task.running?.abort();
        }
        schedule();
      },
    });
    startListening({
      actionCreator: relayConnesso,
      effect: () => {
        if (
          !active ||
          !io.mediaReady() ||
          store.getState().identitaLocale.stato !== 'pronta'
        )
          return;
        ready = false;
        void restore();
      },
    });
    startListening({
      actionCreator: codaDrenata,
      effect: async () => {
        if (
          !active ||
          !io.mediaReady() ||
          store.getState().identitaLocale.stato !== 'pronta'
        )
          return;
        const generation = epoch;
        await restore();
        if (!active || generation !== epoch) return;
        ready = true;
        for (const task of jobs.values()) resume(task);
        schedule();
      },
    });
    startListening({
      matcher: isAnyOf(
        contattoAssociato,
        sessioneSicuraStabilita,
        prontezzaGruppoCambiata,
        presenzaContattoCambiata,
        statoGruppoApplicato,
        gruppoSciolto,
        gruppoEliminatoLocalmente,
        gruppoStatoCambiato,
        membroGruppoRimosso,
        membroGruppoUscitoRicevuto,
        membroGruppoOnlineRicevuto,
        revocheGruppoApplicate,
        membroGruppoRimossoLocalmente,
        contattoBloccato,
        contattoRimosso,
        relazioneDisattivata,
        ricezioneFotoCambiata,
        consensoFotoCambiato,
        preferenzeAlbumCaricate,
      ),
      effect: async action => {
        if (!active) return;
        for (const task of jobs.values()) {
          const job = task.data;
          if (
            !admitted(store.getState(), job) ||
            (relazioneDisattivata.match(action) &&
              job.scopeId === action.payload)
          ) {
            remove(task, false);
            continue;
          }
          if (
            presenzaContattoCambiata.match(action) &&
            !action.payload.online &&
            action.payload.tacitusId === job.scopeId
          ) {
            task.live = false;
            task.consent?.(true);
          }
          if (
            (consensoFotoCambiato.match(action) ||
              preferenzeAlbumCaricate.match(action)) &&
            job.scope === 'contatto' &&
            store.getState().album.preferenze.contatti[job.scopeId] ===
              'allow' &&
            !job.upload &&
            !job.accepted
          ) {
            job.accepted = true;
            task.saving = true;
            closeOffer(job);
            try {
              await io.commitAttachment(requireIdentity(ports), job);
              if (!current(task)) continue;
              if (!job.replica) sendConsent(store, job.scopeId, job, true);
              task.saving = false;
            } catch {
              if (current(task)) remove(task, false);
            }
          }
        }
        schedule();
      },
    });
  };

  return {
    registerListeners,
    attachmentForSync,
    isDownloading,
    riceviAllegato,
    controlloAllegato,
    usaAllegatiAsincroni,
    inviaAllegato,
    rispondiAllegato,
    annullaAllegato,
    riprendiAllegato,
    dispose: () => {
      active = false;
      reset();
    },
  };
};

type AttachmentTransfers = ReturnType<typeof createAttachmentTransfers>;

// Only the browser's imperative composer actions use this binding. Core
// listeners receive the controller associated with their own Redux store.
let ui: AttachmentTransfers | undefined;

export const registerAllegati = (
  startListening: StartListening,
  store: Store,
  awaitSave?: () => Promise<boolean>,
  controller = createAttachmentTransfers(store, defaultApplicationPorts),
) => {
  ui?.dispose();
  ui = controller;
  ui.registerListeners(startListening, awaitSave);
  return ui;
};

export const usaAllegatiAsincroni: AttachmentTransfers['usaAllegatiAsincroni'] =
  (...args) => ui?.usaAllegatiAsincroni(...args) ?? false;
export const inviaAllegato: AttachmentTransfers['inviaAllegato'] = (...args) =>
  ui?.inviaAllegato(...args) ?? Promise.resolve(false);
export const rispondiAllegato: AttachmentTransfers['rispondiAllegato'] = (
  ...args
) => ui?.rispondiAllegato(...args) ?? false;
export const annullaAllegato: AttachmentTransfers['annullaAllegato'] = (
  ...args
) => ui?.annullaAllegato(...args) ?? false;
export const riprendiAllegato: AttachmentTransfers['riprendiAllegato'] = (
  ...args
) => ui?.riprendiAllegato(...args);
