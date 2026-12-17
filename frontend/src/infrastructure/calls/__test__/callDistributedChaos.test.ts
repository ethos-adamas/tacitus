import { configureStore } from '@reduxjs/toolkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createReduxCallStateSink } from '../../../application/calls/reduxCallStateSink';
import { chiamateReducer } from '../../../application/store/chiamateSlice';
import {
  dispositiviReducer,
  dispositivoLocaleImpostato,
} from '../../../application/store/dispositiviSlice';
import {
  chiavePartecipanteChiamata,
  type PartecipanteGruppoOnlineChiamata,
} from '../../../domain/chiamate';
import { parseGroupId, type GroupId } from '../../../domain/gruppi';
import { parseTacitusId, type TacitusId } from '../../../domain/tacitusId';
import type {
  AccettaChiamataPayload,
  GroupCallSignalKind,
  InviaIceChiamataPayload,
  InviaInvitoChiamataPayload,
  InviaSegnaleChiamataGruppoPayload,
  InviaStatoMediaChiamataPayload,
  RelayCommands,
  TerminaChiamataPayload,
} from '../../relay/relayConnection';
import type { CallRingtoneController } from '../callRingtone';
import {
  createCallCoordinator,
  type CallCoordinator,
  type CallCryptoPort,
} from '../callCoordinator';
import type {
  SiblingCallReceiver,
  SiblingCallTransport,
} from '../siblingCallBridge';
import type {
  SFrameTransformHandle,
  WebRtcAdapter,
  WebRtcPeerConnectionPort,
} from '../webrtcAdapter';

const ALICE_ID = parseTacitusId('01234-56789-ABCDE-FGHJK-MNPQR0');
const BOB_ID = parseTacitusId('11234-56789-ABCDE-FGHJK-MNPQR1');
const CAROL_ID = parseTacitusId('21234-56789-ABCDE-FGHJK-MNPQR2');
const DAVE_ID = parseTacitusId('31234-56789-ABCDE-FGHJK-MNPQR3');
const GROUP_ID = parseGroupId('41234-56789-ABCDE-FGHJK-MNPQR4');

const makeFingerprint = (hexByte: string): string =>
  `sha-256 ${Array.from({ length: 16 }, () => hexByte.toUpperCase()).join(':')}`;

type FakeTrack = MediaStreamTrack & {
  stopped: boolean;
  contentHint: string;
};

const createFakeTrack = (kind: 'audio' | 'video', id: string): FakeTrack => {
  const track = {
    id,
    kind,
    enabled: true,
    readyState: 'live',
    stopped: false,
    contentHint: '',
    onunmute: null as ((ev: Event) => unknown) | null,
    onended: null as ((ev: Event) => unknown) | null,
    stop: vi.fn(() => {
      track.stopped = true;
      track.readyState = 'ended';
    }),
  };
  return track as unknown as FakeTrack;
};

const createFakeStream = (initialTracks: FakeTrack[]): MediaStream => {
  const tracks = [...initialTracks];
  return {
    id: `stream-${Math.random().toString(36).slice(2, 8)}`,
    active: true,
    getTracks: () => [...tracks],
    getAudioTracks: () => tracks.filter(t => t.kind === 'audio'),
    getVideoTracks: () => tracks.filter(t => t.kind === 'video'),
    addTrack: (track: MediaStreamTrack) => {
      if (!tracks.includes(track as FakeTrack)) {
        tracks.push(track as FakeTrack);
      }
    },
    removeTrack: (track: MediaStreamTrack) => {
      const idx = tracks.indexOf(track as FakeTrack);
      if (idx >= 0) tracks.splice(idx, 1);
    },
  } as unknown as MediaStream;
};

type TransceiverSnapshot = {
  mid: string | null;
  direction: RTCRtpTransceiverDirection;
  currentDirection: RTCRtpTransceiverDirection | null;
  stopped: boolean;
  existedBeforeOffer: boolean;
};

type MockTransceiver = RTCRtpTransceiver & {
  kind: 'audio' | 'video';
  mid: string | null;
  direction: RTCRtpTransceiverDirection;
  currentDirection: RTCRtpTransceiverDirection | null;
  stopped: boolean;
  sender: RTCRtpSender & {
    track: MediaStreamTrack | null;
    replaceTrack: ReturnType<typeof vi.fn>;
  };
  receiver: RTCRtpReceiver & {
    track: FakeTrack;
  };
};

type ParsedMediaLine = {
  kind: 'audio' | 'video';
  mid: string;
  direction: RTCRtpTransceiverDirection;
};

const parseSdpMediaLines = (sdp: string): ParsedMediaLine[] => {
  const lines = sdp.split(/\r?\n/);
  const result: ParsedMediaLine[] = [];
  let current: ParsedMediaLine | undefined;
  let autoMid = 0;

  for (const raw of lines) {
    const line = raw.trim();
    if (line.startsWith('m=audio ') || line.startsWith('m=video ')) {
      const kind = line.startsWith('m=video ') ? 'video' : 'audio';
      current = {
        kind,
        mid: String(autoMid),
        direction: 'sendrecv',
      };
      autoMid += 1;
      result.push(current);
      continue;
    }
    if (!current) continue;
    if (line.startsWith('a=mid:')) {
      current.mid = line.slice(6).trim();
    } else if (
      line === 'a=sendrecv' ||
      line === 'a=sendonly' ||
      line === 'a=recvonly' ||
      line === 'a=inactive'
    ) {
      current.direction = line.slice(2) as RTCRtpTransceiverDirection;
    }
  }
  return result;
};

const negotiateAnswerDirection = (
  remoteOfferDir: RTCRtpTransceiverDirection,
  localDesiredDir: RTCRtpTransceiverDirection,
): RTCRtpTransceiverDirection => {
  const remoteCanSend =
    remoteOfferDir === 'sendrecv' || remoteOfferDir === 'sendonly';
  const remoteCanRecv =
    remoteOfferDir === 'sendrecv' || remoteOfferDir === 'recvonly';
  const localCanSend =
    localDesiredDir === 'sendrecv' || localDesiredDir === 'sendonly';
  const localCanRecv =
    localDesiredDir === 'sendrecv' || localDesiredDir === 'recvonly';

  const send = localCanSend && remoteCanRecv;
  const recv = localCanRecv && remoteCanSend;
  if (send && recv) return 'sendrecv';
  if (send) return 'sendonly';
  if (recv) return 'recvonly';
  return 'inactive';
};

const flipDirectionForOfferer = (
  answerDir: RTCRtpTransceiverDirection,
): RTCRtpTransceiverDirection => {
  if (answerDir === 'sendonly') return 'recvonly';
  if (answerDir === 'recvonly') return 'sendonly';
  return answerDir;
};

type StatefulUnifiedPlanPcHarness = {
  port: WebRtcPeerConnectionPort;
  transceivers: MockTransceiver[];
  localDescriptions: RTCSessionDescriptionInit[];
  remoteDescriptions: RTCSessionDescriptionInit[];
  iceCandidatesAdded: RTCIceCandidateInit[];
  closed: boolean;
  emitIceCandidate: (candidate: RTCIceCandidateInit) => void;
  emitConnectionState: (state: RTCPeerConnectionState) => void;
};

const createStatefulUnifiedPlanPc = (
  nodeTag: string,
  localFingerprint: string,
): StatefulUnifiedPlanPcHarness => {
  const transceivers: MockTransceiver[] = [];
  let rollbackSnapshots: Map<MockTransceiver, TransceiverSnapshot> | undefined;
  let lastOfferedMediaLines: ParsedMediaLine[] = [];
  let lastRemoteOfferMediaLines: ParsedMediaLine[] = [];
  let signalingState: RTCSignalingState = 'stable';
  let connectionState: RTCPeerConnectionState = 'new';
  let iceGeneration = 1;
  let nextTrackSeq = 1;
  let iceCb: ((c: RTCIceCandidateInit) => void) | undefined;
  let trackCb:
    | ((
        t: MediaStreamTrack,
        s: readonly MediaStream[],
        r?: RTCRtpReceiver,
        tx?: RTCRtpTransceiver,
      ) => void)
    | undefined;
  let connCb: ((s: RTCPeerConnectionState) => void) | undefined;

  const createTransceiver = (
    kind: 'audio' | 'video',
    direction: RTCRtpTransceiverDirection,
    initialTrack: MediaStreamTrack | null,
    mid: string | null = null,
  ): MockTransceiver => {
    const sender = {
      track: initialTrack,
      replaceTrack: vi.fn(async (next: MediaStreamTrack | null) => {
        sender.track = next;
      }),
    };
    const remoteTrack = createFakeTrack(
      kind,
      `${nodeTag}-rx-${kind}-${nextTrackSeq++}`,
    );
    const receiver = { track: remoteTrack };
    const transceiver: MockTransceiver = {
      kind,
      mid,
      direction,
      currentDirection: null,
      stopped: false,
      sender,
      receiver,
      stop: () => {
        transceiver.stopped = true;
        transceiver.direction = 'stopped';
        transceiver.currentDirection = 'stopped';
      },
    } as unknown as MockTransceiver;
    transceivers.push(transceiver);
    return transceiver;
  };

  const buildSdp = (
    mediaLines: ParsedMediaLine[],
    type: 'offer' | 'answer',
  ): string => {
    const header = [
      'v=0',
      `o=- 42 ${iceGeneration} IN IP4 127.0.0.1`,
      `s=${nodeTag}-${type}`,
      `a=fingerprint:${localFingerprint}`,
      `a=ice-ufrag:ufrag-${nodeTag}-${iceGeneration}`,
    ];
    for (const m of mediaLines) {
      if (m.kind === 'audio') {
        header.push('m=audio 9 UDP/TLS/RTP/SAVPF 111');
        header.push(`a=mid:${m.mid}`);
        header.push('a=rtpmap:111 opus/48000/2');
        header.push(`a=${m.direction}`);
      } else {
        header.push('m=video 9 UDP/TLS/RTP/SAVPF 102 96');
        header.push(`a=mid:${m.mid}`);
        header.push('a=rtpmap:102 H264/90000');
        header.push('a=rtpmap:96 VP8/90000');
        header.push(`a=${m.direction}`);
      }
    }
    return `${header.join('\r\n')}\r\n`;
  };

  const harness: StatefulUnifiedPlanPcHarness = {
    transceivers,
    localDescriptions: [],
    remoteDescriptions: [],
    iceCandidatesAdded: [],
    closed: false,
    emitIceCandidate: c => iceCb?.(c),
    emitConnectionState: next => {
      connectionState = next;
      connCb?.(next);
    },
    port: {
      createOffer: vi.fn(async (options?: RTCOfferOptions) => {
        if (signalingState === 'closed') {
          throw new Error('InvalidStateError: PC is closed');
        }
        if (options?.iceRestart) {
          iceGeneration += 1;
        }
        let nextMid = transceivers.reduce((max, t) => {
          const parsed = t.mid !== null ? Number(t.mid) : -1;
          return Number.isFinite(parsed) && parsed >= max ? parsed + 1 : max;
        }, 0);
        const mediaLines: ParsedMediaLine[] = [];
        for (const t of transceivers) {
          if (t.stopped || t.direction === 'stopped') continue;
          const mid = t.mid ?? String(nextMid++);
          mediaLines.push({ kind: t.kind, mid, direction: t.direction });
        }
        return {
          type: 'offer' as const,
          sdp: buildSdp(mediaLines, 'offer'),
        };
      }),

      createAnswer: vi.fn(async () => {
        if (signalingState !== 'have-remote-offer') {
          throw new Error(
            `InvalidStateError: createAnswer in state ${signalingState}`,
          );
        }
        // RFC 3264: answer MUST contain exact same m-lines as remote offer!
        const answerLines: ParsedMediaLine[] = lastRemoteOfferMediaLines.map(
          remoteLine => {
            const t = transceivers.find(
              item => !item.stopped && item.mid === remoteLine.mid,
            );
            const desired = t ? t.direction : 'inactive';
            const negotiated = negotiateAnswerDirection(
              remoteLine.direction,
              desired,
            );
            return {
              kind: remoteLine.kind,
              mid: remoteLine.mid,
              direction: negotiated,
            };
          },
        );
        return {
          type: 'answer' as const,
          sdp: buildSdp(answerLines, 'answer'),
        };
      }),

      setLocalDescription: vi.fn(async desc => {
        if (!desc) return;
        harness.localDescriptions.push(desc);

        if (desc.type === 'rollback') {
          if (
            signalingState !== 'have-local-offer' &&
            signalingState !== 'have-remote-offer'
          ) {
            throw new Error(
              `InvalidStateError: rollback in state ${signalingState}`,
            );
          }
          if (rollbackSnapshots) {
            for (const t of transceivers) {
              const snap = rollbackSnapshots.get(t);
              if (!snap || !snap.existedBeforeOffer) {
                t.stopped = true;
                t.direction = 'stopped';
                t.currentDirection = 'stopped';
                t.mid = null;
              } else {
                t.mid = snap.mid;
                t.direction = snap.direction;
                t.currentDirection = snap.currentDirection;
                t.stopped = snap.stopped;
              }
            }
            rollbackSnapshots = undefined;
          }
          signalingState = 'stable';
          return;
        }

        if (desc.type === 'offer') {
          if (
            signalingState !== 'stable' &&
            signalingState !== 'have-local-offer'
          ) {
            throw new Error(
              `InvalidStateError: setLocalDescription(offer) in ${signalingState}`,
            );
          }
          rollbackSnapshots = new Map();
          for (const t of transceivers) {
            rollbackSnapshots.set(t, {
              mid: t.mid,
              direction: t.direction,
              currentDirection: t.currentDirection,
              stopped: t.stopped,
              existedBeforeOffer: t.currentDirection !== null,
            });
          }
          const lines = parseSdpMediaLines(desc.sdp ?? '');
          lastOfferedMediaLines = lines;
          const active = transceivers.filter(
            t => !t.stopped && t.direction !== 'stopped',
          );
          lines.forEach((line, idx) => {
            if (active[idx]) {
              active[idx].mid = line.mid;
            }
          });
          signalingState = 'have-local-offer';
          iceCb?.({
            candidate: `candidate:${nodeTag}-offer-${iceGeneration} 1 udp 100 10.0.0.1 5000 typ host`,
            sdpMid: lines[0]?.mid ?? '0',
            sdpMLineIndex: 0,
          });
          return;
        }

        if (desc.type === 'answer') {
          if (signalingState !== 'have-remote-offer') {
            throw new Error(
              `InvalidStateError: setLocalDescription(answer) in ${signalingState}`,
            );
          }
          const answerLines = parseSdpMediaLines(desc.sdp ?? '');
          for (const line of answerLines) {
            const t = transceivers.find(
              item => !item.stopped && item.mid === line.mid,
            );
            if (t) {
              t.currentDirection = line.direction;
            }
          }
          rollbackSnapshots = undefined;
          signalingState = 'stable';
          iceCb?.({
            candidate: `candidate:${nodeTag}-answer-${iceGeneration} 1 udp 100 10.0.0.2 5001 typ host`,
            sdpMid: answerLines[0]?.mid ?? '0',
            sdpMLineIndex: 0,
          });
        }
      }),

      setRemoteDescription: vi.fn(async desc => {
        harness.remoteDescriptions.push(desc);
        const remoteLines = parseSdpMediaLines(desc.sdp ?? '');

        if (desc.type === 'offer') {
          if (signalingState !== 'stable') {
            throw new Error(
              `InvalidStateError: setRemoteDescription(offer) in ${signalingState}`,
            );
          }
          lastRemoteOfferMediaLines = remoteLines;
          const tracksToEmit: MockTransceiver[] = [];

          for (const line of remoteLines) {
            let t = transceivers.find(
              item => !item.stopped && item.mid === line.mid,
            );
            if (!t) {
              // JSEP §5.9: match unassociated sendrecv/sendonly transceiver of same kind
              t = transceivers.find(
                item =>
                  !item.stopped &&
                  item.mid === null &&
                  item.kind === line.kind &&
                  (item.direction === 'sendrecv' ||
                    item.direction === 'sendonly'),
              );
              if (t) {
                t.mid = line.mid;
              }
            }
            if (!t) {
              t = createTransceiver(line.kind, 'recvonly', null, line.mid);
            }
            if (
              line.direction === 'sendrecv' ||
              line.direction === 'sendonly'
            ) {
              tracksToEmit.push(t);
            }
          }

          signalingState = 'have-remote-offer';
          for (const t of tracksToEmit) {
            trackCb?.(t.receiver.track, [], t.receiver, t);
          }
          return;
        }

        if (desc.type === 'answer') {
          if (signalingState !== 'have-local-offer') {
            throw new Error(
              `InvalidStateError: setRemoteDescription(answer) in ${signalingState}`,
            );
          }
          if (remoteLines.length !== lastOfferedMediaLines.length) {
            throw new Error(
              `InvalidAccessError: answer m-lines (${remoteLines.length}) != offer m-lines (${lastOfferedMediaLines.length})`,
            );
          }
          const tracksToEmit: MockTransceiver[] = [];
          for (const line of remoteLines) {
            const t = transceivers.find(
              item => !item.stopped && item.mid === line.mid,
            );
            if (!t) continue;
            const effectiveDir = flipDirectionForOfferer(line.direction);
            const prevDir = t.currentDirection;
            t.currentDirection = effectiveDir;
            const nowReceiving =
              effectiveDir === 'sendrecv' || effectiveDir === 'recvonly';
            const wasReceiving =
              prevDir === 'sendrecv' || prevDir === 'recvonly';
            if (nowReceiving && !wasReceiving) {
              tracksToEmit.push(t);
            }
          }
          rollbackSnapshots = undefined;
          signalingState = 'stable';
          for (const t of tracksToEmit) {
            trackCb?.(t.receiver.track, [], t.receiver, t);
          }
        }
      }),

      addIceCandidate: vi.fn(async candidate => {
        harness.iceCandidatesAdded.push(candidate);
      }),

      addTrack: vi.fn((track: MediaStreamTrack) => {
        const t = createTransceiver(
          track.kind === 'video' ? 'video' : 'audio',
          'sendrecv',
          track,
          null,
        );
        return t.sender;
      }),

      addTransceiver: vi.fn(
        (
          trackOrKind: MediaStreamTrack | 'audio' | 'video',
          init?: RTCRtpTransceiverInit,
        ) => {
          const isTrack = typeof trackOrKind !== 'string';
          const kind: 'audio' | 'video' = isTrack
            ? trackOrKind.kind === 'video'
              ? 'video'
              : 'audio'
            : trackOrKind;
          return createTransceiver(
            kind,
            init?.direction ?? 'sendrecv',
            isTrack ? trackOrKind : null,
            null,
          );
        },
      ),

      removeTrack: vi.fn((sender: RTCRtpSender) => {
        const t = transceivers.find(item => item.sender === sender);
        if (t) {
          t.sender.track = null;
        }
      }),

      getSenders: () => transceivers.filter(t => !t.stopped).map(t => t.sender),
      getReceivers: () =>
        transceivers.filter(t => !t.stopped).map(t => t.receiver),
      getTransceivers: () => [...transceivers],
      restartIce: vi.fn(() => {
        iceGeneration += 1;
      }),
      getStats: vi.fn(
        async () =>
          new Map<string, Record<string, unknown>>([
            [
              'audio-in',
              {
                type: 'inbound-rtp',
                kind: 'audio',
                bytesReceived: 2_048,
                packetsReceived: 40,
              },
            ],
            [
              'pair',
              {
                type: 'candidate-pair',
                nominated: true,
                state:
                  connectionState === 'connected' ? 'succeeded' : 'in-progress',
              },
            ],
          ]) as unknown as RTCStatsReport,
      ),
      getConnectionState: () => connectionState,
      getSignalingState: () => signalingState,
      onIceCandidate: cb => {
        iceCb = cb;
      },
      onTrack: cb => {
        trackCb = cb;
      },
      onConnectionStateChange: cb => {
        connCb = cb;
      },
      onNegotiationNeeded: () => {},
      close: vi.fn(() => {
        signalingState = 'closed';
        connectionState = 'closed';
        harness.closed = true;
      }),
    },
  };
  return harness;
};

type SFrameSpyRecord = {
  senderKeys: Array<{ secret: Uint8Array; keyId: number }>;
  receiverKeys: Array<{ secret: Uint8Array; keyId: number }>;
  rawReceiverRefs: Uint8Array[];
  videoCodecs: string[];
  attachedSenders: Set<RTCRtpSender>;
  attachedReceivers: Set<RTCRtpReceiver>;
  keyFrameRequests: number;
  passthrough: boolean;
  closed: boolean;
};

type ScheduledEnvelope = {
  fromNodeKey: string;
  toNodeKey: string;
  label: string;
  deliver: () => Promise<void> | void;
};

type ChaosNode = {
  name: string;
  tacitusId: TacitusId;
  deviceId: string;
  key: string;
  fingerprint: string;
  store: ReturnType<typeof createNodeStore>;
  manager: CallCoordinator;
  peerConnections: StatefulUnifiedPlanPcHarness[];
  sframeRecords: SFrameSpyRecord[];
  lastScreenTrack?: FakeTrack;
  sent1to1Ice: InviaIceChiamataPayload[];
  sentGroupJoinCalls: Array<{ groupId: GroupId; video: boolean }>;
  pairwiseRepairRequests: Array<{
    groupId: GroupId;
    peerId: TacitusId;
    deviceId?: string;
  }>;
  siblingReceiver?: SiblingCallReceiver;
  dispose: () => void;
};

const createNodeStore = (deviceId: string) => {
  const store = configureStore({
    reducer: {
      chiamate: chiamateReducer,
      dispositivi: dispositiviReducer,
    },
  });
  store.dispatch(dispositivoLocaleImpostato(deviceId));
  return store;
};

const createDistributedChaosNetwork = () => {
  const nodes = new Map<string, ChaosNode>();
  const nodesByTacitusId = new Map<TacitusId, ChaosNode[]>();
  const groupRoomMembers = new Map<
    GroupId,
    Map<string, PartecipanteGruppoOnlineChiamata>
  >();
  const queue: ScheduledEnvelope[] = [];
  let holdDeliveries = false;
  let now = 50_000;
  let callCounter = 1;

  // Programmable chaos policies
  const blockedPairwiseEdges = new Set<string>();
  const failMediaKeyEdges = new Set<string>();
  const heldSignalKinds = new Set<string>();

  const edgeId = (fromKey: string, toKey: string): string =>
    `${fromKey}->${toKey}`;

  const isPairwiseBlocked = (fromKey: string, toKey: string): boolean =>
    blockedPairwiseEdges.has(edgeId(fromKey, toKey)) ||
    blockedPairwiseEdges.has(edgeId(toKey, fromKey));

  const enqueue = (envelope: ScheduledEnvelope) => {
    queue.push(envelope);
    if (!holdDeliveries && !heldSignalKinds.has(envelope.label)) {
      // Deliver asynchronously in FIFO order on microtask / drainNetwork
    }
  };

  const drain = async (maxSteps = 500): Promise<void> => {
    let steps = 0;
    while (steps < maxSteps) {
      const idx = queue.findIndex(item => !heldSignalKinds.has(item.label));
      if (idx === -1) break;
      const [next] = queue.splice(idx, 1);
      steps += 1;
      await next.deliver();
    }
    if (steps >= maxSteps) {
      throw new Error('Chaos network drain exceeded maxSteps (possible loop)');
    }
  };

  const deliverHeldByLabel = async (label: string): Promise<void> => {
    heldSignalKinds.delete(label);
    await drain();
  };

  const markAllPeersConnected = () => {
    for (const node of nodes.values()) {
      for (const pc of node.peerConnections) {
        if (!pc.closed && pc.port.getSignalingState() === 'stable') {
          pc.emitConnectionState('connected');
        }
      }
    }
  };

  const addNode = (params: {
    name: string;
    tacitusId: TacitusId;
    deviceId: string;
    fingerprint: string;
    supportsDisplayMedia?: boolean;
    failGetUserMediaAudio?: boolean;
  }): ChaosNode => {
    const key = chiavePartecipanteChiamata(params.tacitusId, params.deviceId);
    const store = createNodeStore(params.deviceId);
    const peerConnections: StatefulUnifiedPlanPcHarness[] = [];
    const sframeRecords: SFrameSpyRecord[] = [];
    const sent1to1Ice: InviaIceChiamataPayload[] = [];
    const sentGroupJoinCalls: Array<{ groupId: GroupId; video: boolean }> = [];
    const pairwiseRepairRequests: Array<{
      groupId: GroupId;
      peerId: TacitusId;
      deviceId?: string;
    }> = [];
    let trackSeq = 1;
    let seed = (nodes.size + 1) * 0x10;

    let nodeRef!: ChaosNode;

    const webrtc: WebRtcAdapter = {
      supportsSFrame: () => true,
      supportsDisplayMedia: () => params.supportsDisplayMedia ?? true,
      createPeerConnection: () => {
        const pc = createStatefulUnifiedPlanPc(params.name, params.fingerprint);
        peerConnections.push(pc);
        return pc.port;
      },
      createSFrameTransform: () => {
        const record: SFrameSpyRecord = {
          senderKeys: [],
          receiverKeys: [],
          rawReceiverRefs: [],
          videoCodecs: [],
          attachedSenders: new Set(),
          attachedReceivers: new Set(),
          keyFrameRequests: 0,
          passthrough: false,
          closed: false,
        };
        sframeRecords.push(record);
        const handle: SFrameTransformHandle = {
          setSenderKey: (secret, keyId) => {
            record.senderKeys.push({ secret: new Uint8Array(secret), keyId });
          },
          setReceiverKey: (secret, keyId) => {
            record.rawReceiverRefs.push(secret);
            record.receiverKeys.push({ secret: new Uint8Array(secret), keyId });
          },
          setPassthrough: enabled => {
            record.passthrough = enabled;
          },
          setVideoCodec: codec => {
            record.videoCodecs.push(codec);
          },
          requestKeyFrame: () => {
            record.keyFrameRequests += 1;
          },
          attachToSender: sender => {
            record.attachedSenders.add(sender);
            return true;
          },
          attachToReceiver: receiver => {
            record.attachedReceivers.add(receiver);
            return true;
          },
          close: () => {
            record.closed = true;
          },
        };
        return handle;
      },
      getUserMedia: async constraints => {
        if (constraints.audio && params.failGetUserMediaAudio) {
          const err = new Error('Microphone not found');
          err.name = 'NotFoundError';
          throw err;
        }
        const tracks: FakeTrack[] = [];
        if (constraints.audio) {
          tracks.push(
            createFakeTrack('audio', `${params.name}-mic-${trackSeq++}`),
          );
        }
        if (constraints.video) {
          tracks.push(
            createFakeTrack('video', `${params.name}-cam-${trackSeq++}`),
          );
        }
        return createFakeStream(tracks);
      },
      getDisplayMedia: async () => {
        const screenTrack = createFakeTrack(
          'video',
          `${params.name}-screen-${trackSeq++}`,
        );
        nodeRef.lastScreenTrack = screenTrack;
        return createFakeStream([screenTrack]);
      },
      enumerateDevices: async () => ({
        audioInputs: [
          { deviceId: 'mic-1', label: 'Mic 1', kind: 'audioinput' },
        ],
        videoInputs: [
          { deviceId: 'cam-1', label: 'Cam 1', kind: 'videoinput' },
        ],
      }),
      createSpeakingMonitor: () => () => {},
    };

    const crypto: CallCryptoPort = {
      encrypt1to1: (_peerId, payload) => `enc1:${payload}`,
      decrypt1to1: (_peerId, body) => {
        if (!body.startsWith('enc1:')) throw new Error('Bad 1:1 ciphertext');
        return body.slice(5);
      },
      encryptGroupSignal: (_groupId, peerId, peerDeviceId, payload) => {
        const targetKey = chiavePartecipanteChiamata(peerId, peerDeviceId);
        if (isPairwiseBlocked(key, targetKey)) {
          throw new Error(
            'Canale cifrato del gruppo non pronto per questo partecipante.',
          );
        }
        const parsed = JSON.parse(payload) as { kind?: string };
        if (
          parsed.kind === 'media_key' &&
          failMediaKeyEdges.has(edgeId(key, targetKey))
        ) {
          throw new Error(
            'Canale cifrato del gruppo non pronto per questo partecipante.',
          );
        }
        return `encg:${key}->${targetKey}:${payload}`;
      },
      decryptGroupSignal: (_groupId, peerId, peerDeviceId, body) => {
        const senderKey = chiavePartecipanteChiamata(peerId, peerDeviceId);
        if (isPairwiseBlocked(senderKey, key)) {
          throw new Error(
            'Canale cifrato del gruppo non pronto per questo partecipante.',
          );
        }
        const prefix = `encg:${senderKey}->${key}:`;
        if (!body.startsWith(prefix)) {
          throw new Error('Bad group ciphertext');
        }
        return body.slice(prefix.length);
      },
    };

    const resolveTargets = (
      toId: TacitusId,
      toDeviceId?: string,
    ): ChaosNode[] => {
      if (toDeviceId) {
        const exact = nodes.get(chiavePartecipanteChiamata(toId, toDeviceId));
        return exact ? [exact] : [];
      }
      return nodesByTacitusId.get(toId) ?? [];
    };

    const relay = {
      inviaInvitoChiamata: (payload: InviaInvitoChiamataPayload) => {
        for (const target of resolveTargets(payload.toId)) {
          enqueue({
            fromNodeKey: key,
            toNodeKey: target.key,
            label: 'call.invite',
            deliver: () => {
              target.manager.gestisciChiamataRicevuta({
                fromId: params.tacitusId,
                fromDeviceId: params.deviceId,
                callId: payload.callId,
                video: payload.video,
                body: payload.body,
              });
            },
          });
        }
      },
      accettaChiamata: (payload: AccettaChiamataPayload) => {
        for (const target of resolveTargets(payload.toId, payload.toDeviceId)) {
          enqueue({
            fromNodeKey: key,
            toNodeKey: target.key,
            label: 'call.accept',
            deliver: () =>
              target.manager.gestisciChiamataAccettata({
                fromId: params.tacitusId,
                fromDeviceId: params.deviceId,
                callId: payload.callId,
                video: payload.video,
                body: payload.body,
              }),
          });
        }
      },
      inviaIceChiamata: (payload: InviaIceChiamataPayload) => {
        sent1to1Ice.push(payload);
        for (const target of resolveTargets(payload.toId, payload.toDeviceId)) {
          enqueue({
            fromNodeKey: key,
            toNodeKey: target.key,
            label: 'call.ice',
            deliver: () =>
              target.manager.gestisciIceRicevuto({
                fromId: params.tacitusId,
                fromDeviceId: params.deviceId,
                callId: payload.callId,
                body: payload.body,
              }),
          });
        }
      },
      inviaStatoMediaChiamata: (payload: InviaStatoMediaChiamataPayload) => {
        for (const target of resolveTargets(payload.toId, payload.toDeviceId)) {
          enqueue({
            fromNodeKey: key,
            toNodeKey: target.key,
            label: 'call.media_state',
            deliver: () =>
              target.manager.gestisciStatoMediaRicevuto({
                fromId: params.tacitusId,
                fromDeviceId: params.deviceId,
                callId: payload.callId,
                body: payload.body,
              }),
          });
        }
      },
      terminaChiamata: (payload: TerminaChiamataPayload) => {
        for (const target of resolveTargets(payload.toId, payload.toDeviceId)) {
          enqueue({
            fromNodeKey: key,
            toNodeKey: target.key,
            label: 'call.end',
            deliver: () => {
              target.manager.gestisciChiamataTerminata({
                fromId: params.tacitusId,
                fromDeviceId: params.deviceId,
                callId: payload.callId,
                reason: payload.reason,
              });
            },
          });
        }
      },
      entraChiamataGruppo: (groupId: GroupId, video: boolean) => {
        sentGroupJoinCalls.push({ groupId, video });
        let room = groupRoomMembers.get(groupId);
        if (!room) {
          room = new Map();
          groupRoomMembers.set(groupId, room);
        }
        const wasPresent = room.has(key);
        const participant: PartecipanteGruppoOnlineChiamata = {
          tacitusId: params.tacitusId,
          deviceId: params.deviceId,
          video,
        };
        room.set(key, participant);
        const snapshot = Array.from(room.values());

        if (!wasPresent) {
          enqueue({
            fromNodeKey: 'relay',
            toNodeKey: key,
            label: 'group.call.state',
            deliver: () =>
              nodeRef.manager.gestisciStatoChiamataGruppo({
                groupId,
                participants: snapshot,
              }),
          });
        }

        for (const memberKey of room.keys()) {
          if (memberKey === key) continue;
          const memberNode = nodes.get(memberKey);
          if (!memberNode) continue;
          enqueue({
            fromNodeKey: key,
            toNodeKey: memberKey,
            label: 'group.call.participant_joined',
            deliver: () =>
              memberNode.manager.gestisciPartecipanteGruppoEntrato({
                groupId,
                tacitusId: params.tacitusId,
                deviceId: params.deviceId,
                video,
              }),
          });
        }
      },
      esciChiamataGruppo: (groupId: GroupId) => {
        const room = groupRoomMembers.get(groupId);
        if (!room) return;
        room.delete(key);
        for (const memberKey of room.keys()) {
          const memberNode = nodes.get(memberKey);
          if (!memberNode) continue;
          enqueue({
            fromNodeKey: key,
            toNodeKey: memberKey,
            label: 'group.call.participant_left',
            deliver: () =>
              memberNode.manager.gestisciPartecipanteGruppoUscito({
                groupId,
                tacitusId: params.tacitusId,
                deviceId: params.deviceId,
              }),
          });
        }
      },
      inviaSegnaleChiamataGruppo: (
        payload: InviaSegnaleChiamataGruppoPayload,
      ) => {
        for (const target of resolveTargets(payload.toId, payload.toDeviceId)) {
          enqueue({
            fromNodeKey: key,
            toNodeKey: target.key,
            label: `group.signal.${payload.signalKind}`,
            deliver: () =>
              target.manager.gestisciSegnaleChiamataGruppo({
                groupId: payload.groupId,
                fromId: params.tacitusId,
                fromDeviceId: params.deviceId,
                signalKind: payload.signalKind as GroupCallSignalKind,
                body: payload.body,
              }),
          });
        }
      },
    } as unknown as RelayCommands;

    const ringtone: CallRingtoneController = {
      startIncoming: vi.fn(),
      startOutgoing: vi.fn(),
      stop: vi.fn(),
    };

    let registeredSiblingReceiver: SiblingCallReceiver | undefined;

    const siblingTransport: SiblingCallTransport = {
      sendControl: async (envelope, toDeviceId) => {
        const siblings = (nodesByTacitusId.get(params.tacitusId) ?? []).filter(
          candidate =>
            candidate.deviceId !== params.deviceId &&
            (toDeviceId === undefined || candidate.deviceId === toDeviceId),
        );
        for (const sibling of siblings) {
          enqueue({
            fromNodeKey: key,
            toNodeKey: sibling.key,
            label: `sibling.${envelope.kind}`,
            deliver: () =>
              sibling.siblingReceiver?.onControlEnvelope(
                params.deviceId,
                envelope,
              ),
          });
        }
      },
      sendWebRtcSignal: async (toDeviceId, signalKind, payload) => {
        const sibling = (nodesByTacitusId.get(params.tacitusId) ?? []).find(
          candidate => candidate.deviceId === toDeviceId,
        );
        if (!sibling) return;
        enqueue({
          fromNodeKey: key,
          toNodeKey: sibling.key,
          label: `sibling.${signalKind}`,
          deliver: () =>
            sibling.siblingReceiver?.onWebRtcSignal(
              params.deviceId,
              signalKind,
              payload,
            ),
        });
      },
    };

    const manager = createCallCoordinator({
      stateSink: createReduxCallStateSink(store.dispatch, store.getState),
      getIdentity: () => ({
        tacitusId: params.tacitusId,
        deviceId: params.deviceId,
      }),
      getRelay: () => relay,
      crypto,
      webrtc,
      ringtone,
      clock: () => now,
      generateCallId: () => `chaos-call-${callCounter++}`,
      generateRandomBytes: len => {
        seed += 1;
        return new Uint8Array(len).fill(seed);
      },
      onRequestPairwiseRepair: (groupId, peerId, deviceId) => {
        pairwiseRepairRequests.push({
          groupId,
          peerId,
          ...(deviceId ? { deviceId } : {}),
        });
      },
      siblingTransport,
      registerSiblingReceiver: receiver => {
        registeredSiblingReceiver = receiver;
        if (nodeRef) {
          nodeRef.siblingReceiver = receiver;
        }
      },
    });

    nodeRef = {
      name: params.name,
      tacitusId: params.tacitusId,
      deviceId: params.deviceId,
      key,
      fingerprint: params.fingerprint,
      store,
      manager,
      peerConnections,
      sframeRecords,
      sent1to1Ice,
      sentGroupJoinCalls,
      pairwiseRepairRequests,
      siblingReceiver: registeredSiblingReceiver,
      dispose: () => manager.dispose(),
    };

    nodes.set(key, nodeRef);
    const list = nodesByTacitusId.get(params.tacitusId) ?? [];
    list.push(nodeRef);
    nodesByTacitusId.set(params.tacitusId, list);
    return nodeRef;
  };

  const simulateNodeDisconnectFromGroup = (
    groupId: GroupId,
    node: ChaosNode,
  ) => {
    const room = groupRoomMembers.get(groupId);
    if (!room) return;
    room.delete(node.key);
    for (const memberKey of room.keys()) {
      const memberNode = nodes.get(memberKey);
      if (!memberNode) continue;
      enqueue({
        fromNodeKey: node.key,
        toNodeKey: memberKey,
        label: 'group.call.participant_left',
        deliver: () =>
          memberNode.manager.gestisciPartecipanteGruppoUscito({
            groupId,
            tacitusId: node.tacitusId,
            deviceId: node.deviceId,
          }),
      });
    }
  };

  return {
    addNode,
    drain,
    queue,
    blockedPairwiseEdges,
    failMediaKeyEdges,
    heldSignalKinds,
    edgeId,
    setHoldDeliveries: (value: boolean) => {
      holdDeliveries = value;
    },
    deliverHeldByLabel,
    markAllPeersConnected,
    simulateNodeDisconnectFromGroup,
    advanceClock: (ms: number) => {
      now += ms;
    },
    disposeAll: () => {
      for (const node of nodes.values()) {
        node.dispose();
      }
    },
  };
};

describe('Layer 1 — Distributed Multi-Node Call Chaos Simulator', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('1. 1:1 Audio -> entrambi i peer attivano la webcam mid-call (recvonly -> sendrecv, SFrame idempotente, rinegoziazione bidirezionale)', async () => {
    // Given: Alice e Bob connessi in chiamata 1:1 solo audio
    const net = createDistributedChaosNetwork();
    const alice = net.addNode({
      name: 'alice',
      tacitusId: ALICE_ID,
      deviceId: 'dev-a',
      fingerprint: makeFingerprint('AA'),
    });
    const bob = net.addNode({
      name: 'bob',
      tacitusId: BOB_ID,
      deviceId: 'dev-b',
      fingerprint: makeFingerprint('BB'),
    });

    await alice.manager.avviaChiamataContatto(BOB_ID, { video: false });
    await net.drain();
    await bob.manager.accettaChiamataInArrivo({ video: false });
    await net.drain();
    net.markAllPeersConnected();

    expect(alice.peerConnections[0].port.getSignalingState()).toBe('stable');
    expect(bob.peerConnections[0].port.getSignalingState()).toBe('stable');

    // When: Alice attiva la webcam per prima -> Bob riceve un video transceiver recvonly
    await alice.manager.alternaWebcam();
    await net.drain();

    const bobVideoTransceiverBefore = bob.peerConnections[0].transceivers.find(
      t => t.kind === 'video' && !t.stopped,
    );
    expect(bobVideoTransceiverBefore).toBeDefined();
    expect(bobVideoTransceiverBefore!.direction).toBe('recvonly');
    expect(bobVideoTransceiverBefore!.currentDirection).toBe('recvonly');
    expect(
      bob.manager.getRemoteStream(alice.key)?.getVideoTracks(),
    ).toHaveLength(1);

    // When: ora anche Bob attiva la webcam -> deve promuovere recvonly -> sendrecv, agganciare SFrame e rinegoziare con Alice
    await bob.manager.alternaWebcam();
    await net.drain();

    // Then: entrambi sono stable con video sendrecv bidirezionale, SFrame agganciato a sender/receiver e video codec H264 notificato
    const aliceVideoTx = alice.peerConnections[0].transceivers.find(
      t => t.kind === 'video' && !t.stopped,
    );
    const bobVideoTx = bob.peerConnections[0].transceivers.find(
      t => t.kind === 'video' && !t.stopped,
    );

    expect(alice.peerConnections[0].port.getSignalingState()).toBe('stable');
    expect(bob.peerConnections[0].port.getSignalingState()).toBe('stable');
    expect(aliceVideoTx?.direction).toBe('sendrecv');
    expect(aliceVideoTx?.currentDirection).toBe('sendrecv');
    expect(bobVideoTx?.direction).toBe('sendrecv');
    expect(bobVideoTx?.currentDirection).toBe('sendrecv');

    expect(
      alice.sframeRecords[0].attachedSenders.has(aliceVideoTx!.sender),
    ).toBe(true);
    expect(bob.sframeRecords[0].attachedSenders.has(bobVideoTx!.sender)).toBe(
      true,
    );
    expect(alice.sframeRecords[0].videoCodecs).toContain('H264');
    expect(bob.sframeRecords[0].videoCodecs).toContain('H264');
    expect(alice.store.getState().chiamate.chiamataAttiva?.modalitaE2ee).toBe(
      'sframe-dtls',
    );
    expect(bob.store.getState().chiamate.chiamataAttiva?.modalitaE2ee).toBe(
      'sframe-dtls',
    );
    expect(
      alice.manager.getRemoteStream(bob.key)?.getVideoTracks(),
    ).toHaveLength(1);
    expect(
      bob.manager.getRemoteStream(alice.key)?.getVideoTracks(),
    ).toHaveLength(1);

    net.disposeAll();
  });

  it('2. Chiamata 1:1 audio-only accettata CON video -> answer RFC-3264 solo audio seguita da rinegoziazione video automatica', async () => {
    // Given: Alice avvia chiamata 1:1 solo audio (SDP senza m=video)
    const net = createDistributedChaosNetwork();
    const alice = net.addNode({
      name: 'alice',
      tacitusId: ALICE_ID,
      deviceId: 'dev-a',
      fingerprint: makeFingerprint('A2'),
    });
    const bob = net.addNode({
      name: 'bob',
      tacitusId: BOB_ID,
      deviceId: 'dev-b',
      fingerprint: makeFingerprint('B2'),
    });

    await alice.manager.avviaChiamataContatto(BOB_ID, { video: false });
    await net.drain();

    // When: Bob accetta CON video
    const accepted = await bob.manager.accettaChiamataInArrivo({ video: true });
    expect(accepted).toBe(true);
    await net.drain();

    // Then: la prima answer di Bob è RFC-3264 solo audio (zero InvalidAccessError su Alice),
    // seguita automaticamente dalla rinegoziazione video di Bob così Alice riceve il video di Bob!
    expect(bob.peerConnections[0].localDescriptions[0].type).toBe('answer');
    expect(bob.peerConnections[0].localDescriptions[0].sdp).not.toContain(
      'm=video',
    );
    expect(bob.peerConnections[0].localDescriptions[1].type).toBe('offer');
    expect(bob.peerConnections[0].localDescriptions[1].sdp).toContain(
      'm=video',
    );

    expect(alice.peerConnections[0].port.getSignalingState()).toBe('stable');
    expect(bob.peerConnections[0].port.getSignalingState()).toBe('stable');
    expect(
      alice.manager.getRemoteStream(bob.key)?.getVideoTracks(),
    ).toHaveLength(1);
    expect(
      alice.store.getState().chiamate.chiamataAttiva?.partecipanti[bob.key]
        ?.video,
    ).toBe(true);

    net.disposeAll();
  });

  it('3. Glare simultaneo 1:1 (entrambi attivano webcam allo stesso tick) -> rollback polite + ri-negoziazione video -> entrambi stable bidirezionali', async () => {
    // Given: Alice (impolite, ALICE < BOB) e Bob (polite) in chiamata 1:1 solo audio attiva
    const net = createDistributedChaosNetwork();
    const alice = net.addNode({
      name: 'alice',
      tacitusId: ALICE_ID,
      deviceId: 'dev-a',
      fingerprint: makeFingerprint('A3'),
    });
    const bob = net.addNode({
      name: 'bob',
      tacitusId: BOB_ID,
      deviceId: 'dev-b',
      fingerprint: makeFingerprint('B3'),
    });

    await alice.manager.avviaChiamataContatto(BOB_ID, { video: false });
    await net.drain();
    await bob.manager.accettaChiamataInArrivo({ video: false });
    await net.drain();

    // When: blocchiamo i frame media_state così entrambi creano la propria offerta video in parallelo (glare puro!)
    net.heldSignalKinds.add('call.media_state');
    await Promise.all([
      alice.manager.alternaWebcam(),
      bob.manager.alternaWebcam(),
    ]);
    expect(alice.peerConnections[0].port.getSignalingState()).toBe(
      'have-local-offer',
    );
    expect(bob.peerConnections[0].port.getSignalingState()).toBe(
      'have-local-offer',
    );

    // When: rilasciamo i frame in collisione
    await net.deliverHeldByLabel('call.media_state');

    // Then: Bob (polite) ha eseguito rollback, ha accettato Alice e ha ri-negoziato il proprio video; entrambi sono stable con video sendrecv
    expect(
      bob.peerConnections[0].localDescriptions.some(d => d.type === 'rollback'),
    ).toBe(true);
    expect(
      alice.peerConnections[0].localDescriptions.some(
        d => d.type === 'rollback',
      ),
    ).toBe(false);

    expect(alice.peerConnections[0].port.getSignalingState()).toBe('stable');
    expect(bob.peerConnections[0].port.getSignalingState()).toBe('stable');

    const aliceVideoTx = alice.peerConnections[0].transceivers.find(
      t => t.kind === 'video' && !t.stopped,
    );
    const bobVideoTx = bob.peerConnections[0].transceivers.find(
      t => t.kind === 'video' && !t.stopped,
    );
    expect(aliceVideoTx?.currentDirection).toBe('sendrecv');
    expect(bobVideoTx?.currentDirection).toBe('sendrecv');
    expect(
      alice.manager.getRemoteStream(bob.key)?.getVideoTracks(),
    ).toHaveLength(1);
    expect(
      bob.manager.getRemoteStream(alice.key)?.getVideoTracks(),
    ).toHaveLength(1);

    net.disposeAll();
  });

  it('4. Buffering ICE iniziale del callee (zero candidate persi) + flush ICE caller multi-dispositivo SOLO verso il deviceId vincente (RC-5, RC-11)', async () => {
    // Given: Alice chiama Bob che ha due dispositivi online (phone e laptop)
    const net = createDistributedChaosNetwork();
    const alice = net.addNode({
      name: 'alice',
      tacitusId: ALICE_ID,
      deviceId: 'dev-alice',
      fingerprint: makeFingerprint('A4'),
    });
    const bobPhone = net.addNode({
      name: 'bob-phone',
      tacitusId: BOB_ID,
      deviceId: 'dev-bob-phone',
      fingerprint: makeFingerprint('B4'),
    });
    const bobLaptop = net.addNode({
      name: 'bob-laptop',
      tacitusId: BOB_ID,
      deviceId: 'dev-bob-laptop',
      fingerprint: makeFingerprint('B5'),
    });

    // When: Alice avvia la chiamata e genera 3 candidati ICE mentre sta squillando
    await alice.manager.avviaChiamataContatto(BOB_ID, { video: false });
    alice.peerConnections[0].emitIceCandidate({
      candidate: 'candidate:alice-ring-2 1 udp 100 10.0.0.1 5100 typ host',
    });
    alice.peerConnections[0].emitIceCandidate({
      candidate: 'candidate:alice-ring-3 1 udp 100 10.0.0.1 5101 typ host',
    });
    await net.drain();

    // Then: ZERO inviaIceChiamata inviati durante lo squillo (nessun consumo Double Ratchet su bob-laptop!)
    expect(alice.sent1to1Ice).toHaveLength(0);
    expect(bobPhone.store.getState().chiamate.chiamataInArrivo).toBeDefined();
    expect(bobLaptop.store.getState().chiamate.chiamataInArrivo).toBeDefined();

    // When: bob-phone accetta (generando candidato ICE durante setLocalDescription PRIMA di call.accept!)
    await bobPhone.manager.accettaChiamataInArrivo({ video: false });
    await net.drain();

    // Then: il candidato ICE del callee emesso durante setLocalDescription NON è andato perso ed è arrivato ad Alice
    expect(bobPhone.sent1to1Ice.length).toBeGreaterThanOrEqual(1);
    expect(
      alice.peerConnections[0].iceCandidatesAdded.some(c =>
        c.candidate?.includes('bob-phone-answer'),
      ),
    ).toBe(true);

    // And: TUTTI i 3 candidati ICE del caller sono stati inviati ESCLUSIVAMENTE a dev-bob-phone (mai a dev-bob-laptop!)
    expect(alice.sent1to1Ice).toHaveLength(3);
    expect(
      alice.sent1to1Ice.every(item => item.toDeviceId === 'dev-bob-phone'),
    ).toBe(true);
    expect(bobPhone.peerConnections[0].iceCandidatesAdded).toHaveLength(3);
    expect(bobLaptop.peerConnections).toHaveLength(0);

    net.disposeAll();
  });

  it('5. Mesh di gruppo a 4 nodi con pairwise parzialmente non pronto (Carol <-> Alice) + buffering segnali in ingresso + convergenza completa a 12 canali diretti (RC-3)', async () => {
    // Given: 4 nodi (Alice, Bob, Carol, Dave) dove il pairwise Alice <-> Carol è inizialmente NON pronto
    const net = createDistributedChaosNetwork();
    const alice = net.addNode({
      name: 'alice',
      tacitusId: ALICE_ID,
      deviceId: 'dev-a',
      fingerprint: makeFingerprint('A5'),
    });
    const bob = net.addNode({
      name: 'bob',
      tacitusId: BOB_ID,
      deviceId: 'dev-b',
      fingerprint: makeFingerprint('B5'),
    });
    const carol = net.addNode({
      name: 'carol',
      tacitusId: CAROL_ID,
      deviceId: 'dev-c',
      fingerprint: makeFingerprint('C5'),
    });
    const dave = net.addNode({
      name: 'dave',
      tacitusId: DAVE_ID,
      deviceId: 'dev-d',
      fingerprint: makeFingerprint('D5'),
    });

    net.blockedPairwiseEdges.add(net.edgeId(alice.key, carol.key));

    // When: tutti e 4 entrano nella chiamata di gruppo
    await alice.manager.entraChiamataGruppo(GROUP_ID, { video: false });
    await bob.manager.entraChiamataGruppo(GROUP_ID, { video: false });
    await carol.manager.entraChiamataGruppo(GROUP_ID, { video: false });
    await dave.manager.entraChiamataGruppo(GROUP_ID, { video: false });
    await net.drain();

    // Then: Alice ha COMUNQUE connesso subito Bob e Dave (il fallimento di Carol non ha abortito il loop!),
    // NON ha lasciato un peer avvelenato per Carol e ha richiesto la riparazione pairwise per Carol!
    const aliceStablePeersBefore = alice.peerConnections.filter(
      pc => !pc.closed && pc.port.getSignalingState() === 'stable',
    );
    expect(aliceStablePeersBefore).toHaveLength(2);
    expect(
      alice.pairwiseRepairRequests.some(
        req => req.groupId === GROUP_ID && req.peerId === CAROL_ID,
      ),
    ).toBe(true);

    // And: Carol silenzia il microfono e invia un media_state precoce ad Alice mentre il pairwise è ancora bloccato -> Alice lo bufferizza
    await carol.manager.alternaMicrofono();
    await net.drain();
    await alice.manager.gestisciSegnaleChiamataGruppo({
      groupId: GROUP_ID,
      fromId: CAROL_ID,
      fromDeviceId: 'dev-c',
      signalKind: 'media_state',
      body: `encg:${carol.key}->${alice.key}:${JSON.stringify({
        kind: 'media_state',
        video: false,
        screenShare: false,
        audioMuto: true,
      })}`,
    });
    expect(
      alice.store.getState().chiamate.chiamataAttiva?.partecipanti[carol.key]
        ?.audioMuto,
    ).toBe(false);

    // When: il pairwise Alice <-> Carol diventa pronto e notifichiamo entrambi i nodi
    net.blockedPairwiseEdges.delete(net.edgeId(alice.key, carol.key));
    alice.manager.notificaSessioneCrittograficaPronta();
    carol.manager.notificaSessioneCrittograficaPronta();
    // Flush async wakeup drain + network signaling
    await new Promise(resolve => setTimeout(resolve, 10));
    await net.drain();
    await new Promise(resolve => setTimeout(resolve, 10));
    await net.drain();

    // Then: tutti e 4 i nodi convergono alla mesh completa (6 archi bidirezionali = 12 canali diretti stable!)
    const allNodes = [alice, bob, carol, dave];
    let totalDirectedChannels = 0;
    for (const node of allNodes) {
      const openStablePcs = node.peerConnections.filter(
        pc => !pc.closed && pc.port.getSignalingState() === 'stable',
      );
      expect(openStablePcs).toHaveLength(3);
      totalDirectedChannels += openStablePcs.length;

      const participants =
        node.store.getState().chiamate.chiamataAttiva?.partecipanti ?? {};
      expect(Object.keys(participants)).toHaveLength(3);
    }
    expect(totalDirectedChannels).toBe(12);

    // And: il media_state precoce bufferizzato di Carol è stato drenato e applicato su Alice
    expect(
      alice.store.getState().chiamate.chiamataAttiva?.partecipanti[carol.key]
        ?.audioMuto,
    ).toBe(true);

    net.disposeAll();
  });

  it('6. media_key fuori ordine prima di offer + fallimento invio media_key su un peer NON desincronizza la sender key (RC-7)', async () => {
    // Part A: media_key(keyId: 1) arriva su Bob PRIMA che esista il peer di Alice (prima dell'offer)
    const net = createDistributedChaosNetwork();
    const alice = net.addNode({
      name: 'alice',
      tacitusId: ALICE_ID,
      deviceId: 'dev-a',
      fingerprint: makeFingerprint('A6'),
    });
    const bob = net.addNode({
      name: 'bob',
      tacitusId: BOB_ID,
      deviceId: 'dev-b',
      fingerprint: makeFingerprint('B6'),
    });
    const carol = net.addNode({
      name: 'carol',
      tacitusId: CAROL_ID,
      deviceId: 'dev-c',
      fingerprint: makeFingerprint('C6'),
    });
    const dave = net.addNode({
      name: 'dave',
      tacitusId: DAVE_ID,
      deviceId: 'dev-d',
      fingerprint: makeFingerprint('D6'),
    });

    await bob.manager.entraChiamataGruppo(GROUP_ID, { video: false });
    await net.drain();

    // Inject an out-of-order media_key(keyId: 1) from Alice BEFORE Alice's offer reaches Bob
    const earlyKey1 = new Uint8Array(32).fill(0x9a);
    const earlyKey1B64 = btoa(String.fromCharCode(...earlyKey1))
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/u, '');
    await bob.manager.gestisciSegnaleChiamataGruppo({
      groupId: GROUP_ID,
      fromId: ALICE_ID,
      fromDeviceId: 'dev-a',
      signalKind: 'media_key',
      body: `encg:${alice.key}->${bob.key}:${JSON.stringify({
        kind: 'media_key',
        sframeKey: earlyKey1B64,
        keyId: 1,
      })}`,
    });

    // When: ora Alice entra nella chiamata e invia offer(keyId: 0) a Bob
    await alice.manager.entraChiamataGruppo(GROUP_ID, { video: false });
    await net.drain();

    // Then: Bob ha installato prima la chiave dell'offer(0) e poi la media_key(1) bufferizzata, azzerando i buffer!
    const bobAliceSFrame = bob.sframeRecords[0];
    expect(bobAliceSFrame.receiverKeys.map(k => k.keyId)).toEqual([0, 1]);
    expect(bobAliceSFrame.receiverKeys[1].secret).toEqual(earlyKey1);
    expect(
      bobAliceSFrame.rawReceiverRefs.every(buf => buf.every(b => b === 0)),
    ).toBe(true);

    // Part B: Carol entra e si connette; poi Dave entra scatenando ratchet su Alice,
    // ma l'invio di media_key verso Carol fallisce temporaneamente!
    await carol.manager.entraChiamataGruppo(GROUP_ID, { video: false });
    await net.drain();

    // Record Carol's SFrame sender key index on Alice before Dave joins
    const aliceCarolSFrameIdx = alice.sframeRecords.length - 1;
    const carolSenderKeyIdBefore =
      alice.sframeRecords[aliceCarolSFrameIdx].senderKeys.at(-1)?.keyId;
    expect(carolSenderKeyIdBefore).toBeDefined();

    // Inject media_key delivery failure ONLY on edge Alice -> Carol
    net.failMediaKeyEdges.add(net.edgeId(alice.key, carol.key));

    await dave.manager.entraChiamataGruppo(GROUP_ID, { video: false });
    await net.drain();

    // Then: Bob ha ricevuto il nuovo media_key e la sua senderKey su Alice è avanzata,
    // mentre Carol (il cui invio media_key è fallito!) NON ha la senderKey avanzata prematuramente!
    const nextKeyId = alice.sframeRecords[0].senderKeys.at(-1)?.keyId;
    expect(nextKeyId).toBe((carolSenderKeyIdBefore! + 1) & 7);
    expect(
      alice.sframeRecords[aliceCarolSFrameIdx].senderKeys.at(-1)?.keyId,
    ).toBe(carolSenderKeyIdBefore);

    // When: il canale Alice -> Carol si riprende e notifichiamo la prontezza crittografica
    net.failMediaKeyEdges.delete(net.edgeId(alice.key, carol.key));
    alice.manager.notificaSessioneCrittograficaPronta();
    await new Promise(resolve => setTimeout(resolve, 10));
    await net.drain();

    // Then: Alice invia media_key a Carol e SOLO DOPO aggiorna la senderKey di Carol su Alice (matching esatto!)
    const aliceCarolLatestSender =
      alice.sframeRecords[aliceCarolSFrameIdx].senderKeys.at(-1);
    expect(aliceCarolLatestSender?.keyId).toBe(nextKeyId);
    // In room order [bob, alice, carol], carol.sframeRecords[0] is Bob and carol.sframeRecords[1] is Alice
    const carolAliceLatestReceiver = carol.sframeRecords[1].receiverKeys.at(-1);
    expect(carolAliceLatestReceiver?.keyId).toBe(nextKeyId);
    expect(carolAliceLatestReceiver?.secret).toEqual(
      aliceCarolLatestSender?.secret,
    );

    net.disposeAll();
  });

  it('7. Screen Share start, switch a fotocamera, e stop esterno tramite track.onended in chiamate 1:1 e di gruppo', async () => {
    // Given: chiamata 1:1 attiva tra Alice e Bob
    const net = createDistributedChaosNetwork();
    const alice = net.addNode({
      name: 'alice',
      tacitusId: ALICE_ID,
      deviceId: 'dev-a',
      fingerprint: makeFingerprint('A7'),
    });
    const bob = net.addNode({
      name: 'bob',
      tacitusId: BOB_ID,
      deviceId: 'dev-b',
      fingerprint: makeFingerprint('B7'),
    });

    await alice.manager.avviaChiamataContatto(BOB_ID, { video: false });
    await net.drain();
    await bob.manager.accettaChiamataInArrivo({ video: false });
    await net.drain();

    // When: Alice avvia la condivisione schermo (con fotocamera spenta)
    expect(alice.manager.supportsDisplayMedia()).toBe(true);
    await alice.manager.alternaCondivisioneSchermo();
    await net.drain();

    // Then: contentHint === 'detail', stato locale e remoto riflettono videoLocale: false + condivisioneSchermoLocale: true e Bob riceve lo schermo su remoteScreenStream
    const firstScreenTrack = alice.lastScreenTrack!;
    expect(firstScreenTrack.contentHint).toBe('detail');
    expect(alice.store.getState().chiamate.chiamataAttiva).toMatchObject({
      videoLocale: false,
      condivisioneSchermoLocale: true,
    });
    expect(
      bob.store.getState().chiamate.chiamataAttiva?.partecipanti[alice.key],
    ).toMatchObject({
      video: false,
      condivisioneSchermo: true,
    });
    expect(
      bob.manager.getRemoteScreenStream(alice.key)?.getVideoTracks(),
    ).toHaveLength(1);
    expect(
      bob.manager.getRemoteStream(alice.key)?.getVideoTracks(),
    ).toHaveLength(0);

    // When: Alice clicca Fotocamera mentre sta condividendo lo schermo -> entrambi webcam E schermo sono attivi contemporaneamente (#33)!
    await alice.manager.alternaWebcam();
    await net.drain();
    expect(firstScreenTrack.stopped).toBe(false);
    expect(alice.store.getState().chiamate.chiamataAttiva).toMatchObject({
      videoLocale: true,
      condivisioneSchermoLocale: true,
    });
    expect(
      bob.store.getState().chiamate.chiamataAttiva?.partecipanti[alice.key],
    ).toMatchObject({
      video: true,
      condivisioneSchermo: true,
    });
    expect(
      bob.manager.getRemoteStream(alice.key)?.getVideoTracks(),
    ).toHaveLength(1);
    expect(
      bob.manager.getRemoteScreenStream(alice.key)?.getVideoTracks(),
    ).toHaveLength(1);

    // When: l'utente clicca "Interrompi condivisione" nella barra nativa del browser (onended) -> ferma SOLO lo schermo, preserva la fotocamera!
    firstScreenTrack.onended?.(new Event('ended'));
    await new Promise(resolve => setTimeout(resolve, 10));
    await net.drain();

    // Then: condivisione schermo spenta e fotocamera ancora accesa sia localmente sia su Bob
    expect(alice.store.getState().chiamate.chiamataAttiva).toMatchObject({
      videoLocale: true,
      condivisioneSchermoLocale: false,
    });
    expect(
      bob.store.getState().chiamate.chiamataAttiva?.partecipanti[alice.key],
    ).toMatchObject({
      video: true,
      condivisioneSchermo: false,
    });

    // When: Alice spegne anche la fotocamera
    await alice.manager.alternaWebcam();
    await net.drain();
    expect(alice.store.getState().chiamate.chiamataAttiva).toMatchObject({
      videoLocale: false,
      condivisioneSchermoLocale: false,
    });
    expect(
      bob.store.getState().chiamate.chiamataAttiva?.partecipanti[alice.key],
    ).toMatchObject({
      video: false,
      condivisioneSchermo: false,
    });

    alice.manager.terminaChiamata('hangup');
    await net.drain();

    // Given: chiamata di gruppo a 3 nodi (Alice con webcam ON, Bob, Carol)
    const carol = net.addNode({
      name: 'carol',
      tacitusId: CAROL_ID,
      deviceId: 'dev-c',
      fingerprint: makeFingerprint('C7'),
    });
    await alice.manager.entraChiamataGruppo(GROUP_ID, { video: true });
    await bob.manager.entraChiamataGruppo(GROUP_ID, { video: false });
    await carol.manager.entraChiamataGruppo(GROUP_ID, { video: false });
    await net.drain();

    // When: Alice avvia condivisione schermo mantenendo webcam ON nel gruppo -> Bob e Carol ricevono sia camera sia schermo
    await alice.manager.alternaCondivisioneSchermo();
    await net.drain();
    expect(
      bob.store.getState().chiamate.chiamataAttiva?.partecipanti[alice.key],
    ).toMatchObject({ video: true, condivisioneSchermo: true });
    expect(
      carol.store.getState().chiamate.chiamataAttiva?.partecipanti[alice.key],
    ).toMatchObject({ video: true, condivisioneSchermo: true });
    expect(
      bob.manager.getRemoteStream(alice.key)?.getVideoTracks(),
    ).toHaveLength(1);
    expect(
      bob.manager.getRemoteScreenStream(alice.key)?.getVideoTracks(),
    ).toHaveLength(1);
    expect(
      carol.manager.getRemoteStream(alice.key)?.getVideoTracks(),
    ).toHaveLength(1);
    expect(
      carol.manager.getRemoteScreenStream(alice.key)?.getVideoTracks(),
    ).toHaveLength(1);

    // When: Alice spegne la fotocamera mantenendo attivo lo schermo
    await alice.manager.alternaWebcam();
    await net.drain();
    expect(
      bob.store.getState().chiamate.chiamataAttiva?.partecipanti[alice.key],
    ).toMatchObject({ video: false, condivisioneSchermo: true });
    expect(
      carol.store.getState().chiamate.chiamataAttiva?.partecipanti[alice.key],
    ).toMatchObject({ video: false, condivisioneSchermo: true });

    // When: Alice ferma anche la condivisione schermo
    await alice.manager.alternaCondivisioneSchermo();
    await net.drain();
    expect(
      bob.store.getState().chiamate.chiamataAttiva?.partecipanti[alice.key],
    ).toMatchObject({ video: false, condivisioneSchermo: false });
    expect(
      carol.store.getState().chiamate.chiamataAttiva?.partecipanti[alice.key],
    ).toMatchObject({ video: false, condivisioneSchermo: false });

    net.disposeAll();
  });

  it('8. Disconnessione WebSocket mobile e auto-rejoin chiamata di gruppo -> ricostruzione pulita della mesh senza stato zombie (RC-9)', async () => {
    // Given: mesh di gruppo a 3 nodi attiva (Alice, Bob, Carol)
    const net = createDistributedChaosNetwork();
    const alice = net.addNode({
      name: 'alice',
      tacitusId: ALICE_ID,
      deviceId: 'dev-a',
      fingerprint: makeFingerprint('A8'),
    });
    const bob = net.addNode({
      name: 'bob',
      tacitusId: BOB_ID,
      deviceId: 'dev-b',
      fingerprint: makeFingerprint('B8'),
    });
    const carol = net.addNode({
      name: 'carol',
      tacitusId: CAROL_ID,
      deviceId: 'dev-c',
      fingerprint: makeFingerprint('C8'),
    });

    await alice.manager.entraChiamataGruppo(GROUP_ID, { video: true });
    await bob.manager.entraChiamataGruppo(GROUP_ID, { video: false });
    await carol.manager.entraChiamataGruppo(GROUP_ID, { video: false });
    await net.drain();

    const originalAliceStream = alice.manager.getLocalStream()!;
    const originalAlicePcs = [...alice.peerConnections];
    expect(originalAlicePcs).toHaveLength(2);

    // When: la WS di Alice cade (il server rimuove Alice dalla stanza) e poi si riconnette invocando gestisciRiconnessioneGruppo
    net.simulateNodeDisconnectFromGroup(GROUP_ID, alice);
    await net.drain();

    alice.sentGroupJoinCalls.length = 0;
    alice.manager.gestisciRiconnessioneGruppo(GROUP_ID);
    await net.drain();

    // Then: vecchie PC di Alice chiuse, localStream preservato attivo, group.call.join reinviato con video: true,
    // e tutti e 3 i nodi convergono di nuovo a 2 peer stable ciascuno senza zombie!
    expect(originalAlicePcs.every(pc => pc.closed)).toBe(true);
    expect(alice.manager.getLocalStream()).toBe(originalAliceStream);
    expect(
      originalAliceStream.getTracks().every(t => t.readyState === 'live'),
    ).toBe(true);
    expect(alice.sentGroupJoinCalls).toEqual([
      { groupId: GROUP_ID, video: true },
    ]);

    for (const node of [alice, bob, carol]) {
      const openStable = node.peerConnections.filter(
        pc => !pc.closed && pc.port.getSignalingState() === 'stable',
      );
      expect(openStable).toHaveLength(2);
      expect(
        Object.keys(
          node.store.getState().chiamate.chiamataAttiva?.partecipanti ?? {},
        ),
      ).toHaveLength(2);
    }

    net.disposeAll();
  });

  it('9. Offerta iniziale di gruppo persa in transito -> watchdog anti-entropia recupera automaticamente sia peer polite sia impolite', async () => {
    // Given: timer finti e rete caos che lascia cadere la prima offerta di gruppo Alice -> Bob
    const realSetTimeout = globalThis.setTimeout;
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'],
    });
    const net = createDistributedChaosNetwork();
    try {
      const alice = net.addNode({
        name: 'alice',
        tacitusId: ALICE_ID,
        deviceId: 'dev-a',
        fingerprint: makeFingerprint('A9'),
      });
      const bob = net.addNode({
        name: 'bob',
        tacitusId: BOB_ID,
        deviceId: 'dev-b',
        fingerprint: makeFingerprint('B9'),
      });

      net.heldSignalKinds.add('group.signal.offer');
      await alice.manager.entraChiamataGruppo(GROUP_ID, { video: false });
      await bob.manager.entraChiamataGruppo(GROUP_ID, { video: false });
      await net.drain();

      // Drop the initial offer from Alice -> Bob to simulate silent packet/WS loss
      const droppedOffers = net.queue.filter(
        item => item.label === 'group.signal.offer',
      );
      expect(droppedOffers.length).toBeGreaterThanOrEqual(1);
      for (let i = net.queue.length - 1; i >= 0; i -= 1) {
        if (net.queue[i].label === 'group.signal.offer') {
          net.queue.splice(i, 1);
        }
      }
      net.heldSignalKinds.delete('group.signal.offer');

      // Alice è ferma in have-local-offer e Bob (polite) è fermo in stable senza remote description né audio
      expect(alice.peerConnections[0].port.getSignalingState()).toBe(
        'have-local-offer',
      );
      expect(bob.peerConnections[0].port.getSignalingState()).toBe('stable');
      expect(
        bob.manager.getRemoteStream(alice.key)?.getAudioTracks() ?? [],
      ).toHaveLength(0);

      const drainWithAsyncTasks = async () => {
        for (let round = 0; round < 5; round += 1) {
          await new Promise<void>(resolve => realSetTimeout(resolve, 10));
          await net.drain();
        }
      };

      // When: scatta il watchdog impolite (2s) che ritrasmette l'offerta iniziale senza rollback distruttivo
      await vi.advanceTimersByTimeAsync(2_100);
      await drainWithAsyncTasks();

      // Then: entrambi i peer convergono a stable con tracce audio bidirezionali attive
      expect(alice.peerConnections[0].port.getSignalingState()).toBe('stable');
      expect(bob.peerConnections[0].port.getSignalingState()).toBe('stable');
      expect(
        alice.manager.getRemoteStream(bob.key)?.getAudioTracks() ?? [],
      ).toHaveLength(1);
      expect(
        bob.manager.getRemoteStream(alice.key)?.getAudioTracks() ?? [],
      ).toHaveLength(1);

      // Given (caso 9b): Carol (polite rispetto ad Alice) vede Alice nella stanza ma Alice ha perso il participant_joined di Carol
      const carol = net.addNode({
        name: 'carol',
        tacitusId: CAROL_ID,
        deviceId: 'dev-c',
        fingerprint: makeFingerprint('C9'),
      });
      net.heldSignalKinds.add('group.call.participant_joined');
      await carol.manager.entraChiamataGruppo(GROUP_ID, { video: false });
      await net.drain();
      // Drop participant_joined destinato ad Alice (Alice non sa ancora che Carol è entrata)
      for (let i = net.queue.length - 1; i >= 0; i -= 1) {
        if (
          net.queue[i].label === 'group.call.participant_joined' &&
          net.queue[i].toNodeKey === alice.key
        ) {
          net.queue.splice(i, 1);
        }
      }
      net.heldSignalKinds.delete('group.call.participant_joined');
      await net.drain();

      // Carol ha peer verso Alice fermo in stable senza remote description, Alice non ha ancora peer verso Carol
      expect(
        carol.manager.getRemoteStream(alice.key)?.getAudioTracks() ?? [],
      ).toHaveLength(0);

      // When: scatta il watchdog polite su Carol (3.5s) che invia offerta fallback ad Alice
      await vi.advanceTimersByTimeAsync(3_600);
      await drainWithAsyncTasks();

      // Then: anche il canale Alice <-> Carol converge a stable con tracce audio bidirezionali
      expect(
        alice.manager.getRemoteStream(carol.key)?.getAudioTracks() ?? [],
      ).toHaveLength(1);
      expect(
        carol.manager.getRemoteStream(alice.key)?.getAudioTracks() ?? [],
      ).toHaveLength(1);
    } finally {
      net.disposeAll();
      vi.useRealTimers();
    }
  });

  it('10. Joiner audio-only in chiamata di gruppo riceve il video del partecipante esistente al PRIMO round-trip (recvonly) e promuove lo stesso transceiver accendendo la webcam (B3, B4)', async () => {
    // Given: Bob è già in chiamata di gruppo con video ON; Alice (ALICE_ID < BOB_ID -> offerer!) entra solo audio
    const net = createDistributedChaosNetwork();
    const bob = net.addNode({
      name: 'bob',
      tacitusId: BOB_ID,
      deviceId: 'dev-b',
      fingerprint: makeFingerprint('B0'),
    });
    const alice = net.addNode({
      name: 'alice',
      tacitusId: ALICE_ID,
      deviceId: 'dev-a',
      fingerprint: makeFingerprint('A0'),
    });

    await bob.manager.entraChiamataGruppo(GROUP_ID, { video: true });
    await net.drain();

    // When: Alice entra con video: false -> la sua prima offerta include m=video recvonly
    await alice.manager.entraChiamataGruppo(GROUP_ID, { video: false });
    await net.drain();

    // Then: 1 solo offer/answer round-trip (zero rinegoziazioni extra!), Alice vede già il video di Bob!
    expect(alice.peerConnections).toHaveLength(1);
    expect(alice.peerConnections[0].localDescriptions).toHaveLength(1);
    expect(alice.peerConnections[0].port.getSignalingState()).toBe('stable');
    expect(bob.peerConnections[0].port.getSignalingState()).toBe('stable');
    expect(
      alice.manager.getRemoteStream(bob.key)?.getVideoTracks() ?? [],
    ).toHaveLength(1);
    const aliceVideoTxBefore = alice.peerConnections[0].transceivers.find(
      t => t.kind === 'video',
    );
    expect(aliceVideoTxBefore).toBeDefined();
    expect(aliceVideoTxBefore!.currentDirection).toBe('recvonly');
    // SFrame è stato agganciato proattivamente anche al sender del transceiver recvonly
    expect(
      alice.sframeRecords[0].attachedSenders.has(aliceVideoTxBefore!.sender),
    ).toBe(true);

    // When: Alice accende la webcam mid-call -> riusa lo stesso transceiver (stesso mid, zero duplicati)
    await alice.manager.alternaWebcam();
    await net.drain();

    // Then: entrambi ricevono video bidirezionale sullo stesso mid senza transceiver video duplicati
    const aliceVideoTransceivers = alice.peerConnections[0].transceivers.filter(
      t => t.kind === 'video' && !t.stopped,
    );
    expect(aliceVideoTransceivers).toHaveLength(1);
    expect(aliceVideoTransceivers[0].mid).toBe(aliceVideoTxBefore!.mid);
    expect(aliceVideoTransceivers[0].currentDirection).toBe('sendrecv');
    expect(
      bob.manager.getRemoteStream(alice.key)?.getVideoTracks() ?? [],
    ).toHaveLength(1);

    net.disposeAll();
  });

  it('11. Chiamata 1:1 Teams-style: Companion senza mic + sibling WebRTC PC + camera handoff + device_leave + Transfer su 3° dispositivo + hangup finale', async () => {
    // Given: Alice Phone, Alice Laptop (senza microfono -> fallback receive-only), Alice Tablet, e Bob Desktop
    const net = createDistributedChaosNetwork();
    const alicePhone = net.addNode({
      name: 'alice-phone',
      tacitusId: ALICE_ID,
      deviceId: 'dev-phone',
      fingerprint: makeFingerprint('A1'),
    });
    const aliceLaptop = net.addNode({
      name: 'alice-laptop',
      tacitusId: ALICE_ID,
      deviceId: 'dev-laptop',
      fingerprint: makeFingerprint('A2'),
      failGetUserMediaAudio: true,
    });
    const aliceTablet = net.addNode({
      name: 'alice-tablet',
      tacitusId: ALICE_ID,
      deviceId: 'dev-tablet',
      fingerprint: makeFingerprint('A3'),
    });
    const bobDesktop = net.addNode({
      name: 'bob-desktop',
      tacitusId: BOB_ID,
      deviceId: 'dev-bob',
      fingerprint: makeFingerprint('B1'),
    });

    // When: Alice Phone chiama Bob Desktop (con supporto multi-dispositivo)
    await alicePhone.manager.avviaChiamataContatto(BOB_ID, { video: false });
    await net.drain();
    await bobDesktop.manager.accettaChiamataInArrivo({ video: false });
    await net.drain();
    net.markAllPeersConnected();

    // Then: Alice Laptop ha ricevuto call.sibling_state da Alice Phone
    expect(
      aliceLaptop.store.getState().chiamate.chiamateAltriDispositivi[
        'dev-phone'
      ],
    ).toMatchObject({
      scopeKind: 'contatto',
      scopeId: BOB_ID,
      remoteSupportsMultiDevice: true,
      remotePeerDevices: ['dev-bob'],
    });

    // When: Alice Laptop si unisce come Companion (senza mic -> receive-only)
    const joinedCompanion =
      await aliceLaptop.manager.uniscitiChiamataAltroDispositivo(
        'dev-phone',
        'companion',
      );
    expect(joinedCompanion).toBe(true);
    await net.drain();
    net.markAllPeersConnected();

    // Then: Alice Laptop è muto, connesso sia a Bob Desktop sia ad Alice Phone via sibling WebRTC PC
    expect(
      aliceLaptop.store.getState().chiamate.chiamataAttiva?.audioMuto,
    ).toBe(true);
    expect(
      aliceLaptop.manager.getRemoteStream(bobDesktop.key)?.getAudioTracks() ??
        [],
    ).toHaveLength(1);
    expect(
      Object.keys(
        bobDesktop.store.getState().chiamate.chiamataAttiva?.partecipanti ?? {},
      ),
    ).toHaveLength(2);

    // When: Alice Phone accende la webcam -> sia Bob sia Alice Laptop ricevono il video di Alice Phone
    net.advanceClock(1_000);
    await alicePhone.manager.alternaWebcam();
    await net.drain();

    expect(
      bobDesktop.manager.getRemoteStream(alicePhone.key)?.getVideoTracks() ??
        [],
    ).toHaveLength(1);
    expect(
      aliceLaptop.manager.getRemoteStream(alicePhone.key)?.getVideoTracks() ??
        [],
    ).toHaveLength(1);

    // When: Alice Laptop accende la webcam più tardi -> camera handoff spegne Alice Phone e invia video a Bob + Alice Phone
    net.advanceClock(1_000);
    await aliceLaptop.manager.alternaWebcam();
    await net.drain();

    expect(
      alicePhone.store.getState().chiamate.chiamataAttiva?.videoLocale,
    ).toBe(false);
    expect(
      aliceLaptop.store.getState().chiamate.chiamataAttiva?.videoLocale,
    ).toBe(true);
    expect(
      bobDesktop.manager.getRemoteStream(aliceLaptop.key)?.getVideoTracks() ??
        [],
    ).toHaveLength(1);
    expect(
      alicePhone.manager.getRemoteStream(aliceLaptop.key)?.getVideoTracks() ??
        [],
    ).toHaveLength(1);

    // When: Alice Phone lascia la chiamata -> invia call.device_leave (Bob e Alice Laptop restano in chiamata!)
    alicePhone.manager.terminaChiamata('hangup');
    await net.drain();

    expect(alicePhone.store.getState().chiamate.chiamataAttiva).toBeUndefined();
    expect(bobDesktop.store.getState().chiamate.chiamataAttiva).toBeDefined();
    expect(aliceLaptop.store.getState().chiamate.chiamataAttiva).toBeDefined();
    expect(
      Object.keys(
        bobDesktop.store.getState().chiamate.chiamataAttiva?.partecipanti ?? {},
      ),
    ).toEqual([aliceLaptop.key]);

    // When: Alice Tablet trasferisce la chiamata da Alice Laptop -> Laptop riceve transfer_request ed esce via device_leave
    aliceLaptop.siblingReceiver?.onSiblingDeviceReady('dev-tablet');
    await net.drain();
    const transferred =
      await aliceTablet.manager.uniscitiChiamataAltroDispositivo(
        'dev-laptop',
        'transfer',
      );
    expect(transferred).toBe(true);
    await net.drain();

    expect(
      aliceLaptop.store.getState().chiamate.chiamataAttiva,
    ).toBeUndefined();
    expect(aliceTablet.store.getState().chiamate.chiamataAttiva).toBeDefined();
    expect(bobDesktop.store.getState().chiamate.chiamataAttiva).toBeDefined();
    expect(
      Object.keys(
        bobDesktop.store.getState().chiamate.chiamataAttiva?.partecipanti ?? {},
      ),
    ).toEqual([aliceTablet.key]);

    // When: Alice Tablet (ultimo dispositivo) riaggancia -> Bob termina completamente la chiamata
    aliceTablet.manager.terminaChiamata('hangup');
    await net.drain();

    expect(
      aliceTablet.store.getState().chiamate.chiamataAttiva,
    ).toBeUndefined();
    expect(bobDesktop.store.getState().chiamate.chiamataAttiva).toBeUndefined();

    net.disposeAll();
  });

  it('12. Glare di condivisione schermo simultanea (Alice + Bob condividono schermo nello stesso istante con webcam accese) -> rollback polite preserva entrambi i flussi (#33)', async () => {
    // Given: videochiamata 1:1 attiva con entrambe le webcam già accese
    const net = createDistributedChaosNetwork();
    const alice = net.addNode({
      name: 'alice',
      tacitusId: ALICE_ID,
      deviceId: 'dev-a',
      fingerprint: makeFingerprint('AC'),
    });
    const bob = net.addNode({
      name: 'bob',
      tacitusId: BOB_ID,
      deviceId: 'dev-b',
      fingerprint: makeFingerprint('BC'),
    });

    await alice.manager.avviaChiamataContatto(BOB_ID, { video: true });
    await net.drain();
    await bob.manager.accettaChiamataInArrivo({ video: true });
    await net.drain();
    net.markAllPeersConnected();

    // When: Alice e Bob avviano la condivisione schermo simultaneamente (glare di rinegoziazione)
    await Promise.all([
      alice.manager.alternaCondivisioneSchermo(),
      bob.manager.alternaCondivisioneSchermo(),
    ]);
    await net.drain();

    // Then: entrambi i nodi convergono a stable con webcam + schermo ricevuti su stream separati
    expect(alice.store.getState().chiamate.chiamataAttiva).toMatchObject({
      videoLocale: true,
      condivisioneSchermoLocale: true,
    });
    expect(bob.store.getState().chiamate.chiamataAttiva).toMatchObject({
      videoLocale: true,
      condivisioneSchermoLocale: true,
    });
    expect(
      alice.store.getState().chiamate.chiamataAttiva?.partecipanti[bob.key],
    ).toMatchObject({ video: true, condivisioneSchermo: true });
    expect(
      bob.store.getState().chiamate.chiamataAttiva?.partecipanti[alice.key],
    ).toMatchObject({ video: true, condivisioneSchermo: true });
    expect(
      alice.manager.getRemoteStream(bob.key)?.getVideoTracks(),
    ).toHaveLength(1);
    expect(
      alice.manager.getRemoteScreenStream(bob.key)?.getVideoTracks(),
    ).toHaveLength(1);
    expect(
      bob.manager.getRemoteStream(alice.key)?.getVideoTracks(),
    ).toHaveLength(1);
    expect(
      bob.manager.getRemoteScreenStream(alice.key)?.getVideoTracks(),
    ).toHaveLength(1);

    net.disposeAll();
  });

  it('13. Companion multi-dispositivo per sorgente: Alice Phone webcam + Alice Laptop schermo simultanei senza conflitto (#33)', async () => {
    // Given: chiamata 1:1 attiva tra Alice Phone (webcam ON) e Bob Desktop; Alice Laptop si aggiunge come companion
    const net = createDistributedChaosNetwork();
    const alicePhone = net.addNode({
      name: 'alice-phone',
      tacitusId: ALICE_ID,
      deviceId: 'dev-phone',
      fingerprint: makeFingerprint('A1'),
    });
    const aliceLaptop = net.addNode({
      name: 'alice-laptop',
      tacitusId: ALICE_ID,
      deviceId: 'dev-laptop',
      fingerprint: makeFingerprint('A2'),
    });
    const bobDesktop = net.addNode({
      name: 'bob-desktop',
      tacitusId: BOB_ID,
      deviceId: 'dev-bob',
      fingerprint: makeFingerprint('B1'),
    });

    await alicePhone.manager.avviaChiamataContatto(BOB_ID, { video: true });
    await net.drain();
    await bobDesktop.manager.accettaChiamataInArrivo({ video: false });
    await net.drain();
    net.markAllPeersConnected();

    const joined = await aliceLaptop.manager.uniscitiChiamataAltroDispositivo(
      'dev-phone',
      'companion',
    );
    expect(joined).toBe(true);
    await net.drain();
    net.markAllPeersConnected();

    // When: Alice Laptop avvia la condivisione schermo (source: 'screen') mentre Alice Phone tiene accesa la webcam (source: 'camera')
    net.advanceClock(1_000);
    await aliceLaptop.manager.alternaCondivisioneSchermo();
    await net.drain();

    // Then: Alice Phone mantiene webcam ON (non ceduta!), Alice Laptop mantiene screen share ON, e Bob riceve entrambi i flussi
    expect(alicePhone.store.getState().chiamate.chiamataAttiva).toMatchObject({
      videoLocale: true,
      condivisioneSchermoLocale: false,
    });
    expect(aliceLaptop.store.getState().chiamate.chiamataAttiva).toMatchObject({
      videoLocale: false,
      condivisioneSchermoLocale: true,
    });
    expect(
      bobDesktop.store.getState().chiamate.chiamataAttiva?.partecipanti[
        alicePhone.key
      ],
    ).toMatchObject({ video: true, condivisioneSchermo: false });
    expect(
      bobDesktop.store.getState().chiamate.chiamataAttiva?.partecipanti[
        aliceLaptop.key
      ],
    ).toMatchObject({ video: false, condivisioneSchermo: true });
    expect(
      bobDesktop.manager.getRemoteStream(alicePhone.key)?.getVideoTracks(),
    ).toHaveLength(1);
    expect(
      bobDesktop.manager
        .getRemoteScreenStream(aliceLaptop.key)
        ?.getVideoTracks(),
    ).toHaveLength(1);

    net.disposeAll();
  });

  it('14. Dual screen-share close -> re-open (Alice & Bob aprono entrambi -> chiudono entrambi -> Bob riapre -> Alice riapre) con keyframe su riuso e ricevitore', async () => {
    // Given: chiamata 1:1 connessa tra Alice e Bob con supporto display media
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const net = createDistributedChaosNetwork();
      const alice = net.addNode({
        name: 'alice',
        tacitusId: ALICE_ID,
        deviceId: 'dev-a',
        fingerprint: makeFingerprint('A1'),
      });
      const bob = net.addNode({
        name: 'bob',
        tacitusId: BOB_ID,
        deviceId: 'dev-b',
        fingerprint: makeFingerprint('B1'),
      });

      await alice.manager.avviaChiamataContatto(BOB_ID, { video: false });
      await net.drain();
      await bob.manager.accettaChiamataInArrivo({ video: false });
      await net.drain();
      net.markAllPeersConnected();

      // When: entrambi aprono condivisione schermo
      await alice.manager.alternaCondivisioneSchermo();
      await net.drain();
      await bob.manager.alternaCondivisioneSchermo();
      await net.drain();

      expect(
        alice.store.getState().chiamate.chiamataAttiva?.partecipanti[bob.key]
          ?.condivisioneSchermo,
      ).toBe(true);
      expect(
        bob.store.getState().chiamate.chiamataAttiva?.partecipanti[alice.key]
          ?.condivisioneSchermo,
      ).toBe(true);
      expect(
        alice.manager.getRemoteScreenStream(bob.key)?.getVideoTracks(),
      ).toHaveLength(1);
      expect(
        bob.manager.getRemoteScreenStream(alice.key)?.getVideoTracks(),
      ).toHaveLength(1);

      // When: entrambi chiudono condivisione schermo
      await alice.manager.alternaCondivisioneSchermo();
      await net.drain();
      await bob.manager.alternaCondivisioneSchermo();
      await net.drain();

      expect(
        alice.store.getState().chiamate.chiamataAttiva
          ?.condivisioneSchermoLocale,
      ).toBe(false);
      expect(
        bob.store.getState().chiamate.chiamataAttiva?.condivisioneSchermoLocale,
      ).toBe(false);
      expect(
        alice.store.getState().chiamate.chiamataAttiva?.partecipanti[bob.key]
          ?.condivisioneSchermo,
      ).toBe(false);
      expect(
        bob.store.getState().chiamate.chiamataAttiva?.partecipanti[alice.key]
          ?.condivisioneSchermo,
      ).toBe(false);

      const aliceKfBefore = alice.sframeRecords[0].keyFrameRequests;
      const bobKfBefore = bob.sframeRecords[0].keyFrameRequests;

      // When: Bob riapre condivisione schermo (riuso track), poi Alice riapre condivisione schermo (riuso track)
      await bob.manager.alternaCondivisioneSchermo();
      await net.drain();
      await vi.advanceTimersByTimeAsync(200);

      await alice.manager.alternaCondivisioneSchermo();
      await net.drain();
      await vi.advanceTimersByTimeAsync(200);

      // Then: entrambi sono di nuovo in sharing stabile, entrambi vedono lo schermo remoto, e i keyframe (sender immediato + 180ms + receiver PLI) sono stati richiesti
      expect(alice.peerConnections[0].port.getSignalingState()).toBe('stable');
      expect(bob.peerConnections[0].port.getSignalingState()).toBe('stable');
      expect(
        alice.store.getState().chiamate.chiamataAttiva
          ?.condivisioneSchermoLocale,
      ).toBe(true);
      expect(
        bob.store.getState().chiamate.chiamataAttiva?.condivisioneSchermoLocale,
      ).toBe(true);
      expect(
        alice.store.getState().chiamate.chiamataAttiva?.partecipanti[bob.key]
          ?.condivisioneSchermo,
      ).toBe(true);
      expect(
        bob.store.getState().chiamate.chiamataAttiva?.partecipanti[alice.key]
          ?.condivisioneSchermo,
      ).toBe(true);
      expect(
        alice.manager.getRemoteScreenStream(bob.key)?.getVideoTracks(),
      ).toHaveLength(1);
      expect(
        bob.manager.getRemoteScreenStream(alice.key)?.getVideoTracks(),
      ).toHaveLength(1);
      // Sender: 1 immediato + 1 dopo 180ms; Receiver: 1 su transizione false->true => >= 3 richieste per ciascun peer!
      expect(
        bob.sframeRecords[0].keyFrameRequests - bobKfBefore,
      ).toBeGreaterThanOrEqual(3);
      expect(
        alice.sframeRecords[0].keyFrameRequests - aliceKfBefore,
      ).toBeGreaterThanOrEqual(3);

      net.disposeAll();
    } finally {
      vi.useRealTimers();
    }
  });

  it('15. Glare simultaneo screen-share: impedisce metadata poisoning sull impolite, pulisce rollback e ignora offerSeq stantie', async () => {
    // Given: chiamata 1:1 stabilita tra Alice (impolite) e Bob (polite)
    const net = createDistributedChaosNetwork();
    const alice = net.addNode({
      name: 'alice',
      tacitusId: ALICE_ID,
      deviceId: 'dev-a',
      fingerprint: makeFingerprint('A2'),
    });
    const bob = net.addNode({
      name: 'bob',
      tacitusId: BOB_ID,
      deviceId: 'dev-b',
      fingerprint: makeFingerprint('B2'),
    });

    await alice.manager.avviaChiamataContatto(BOB_ID, { video: false });
    await net.drain();
    await bob.manager.accettaChiamataInArrivo({ video: false });
    await net.drain();
    net.markAllPeersConnected();
    const callId = alice.store.getState().chiamate.chiamataAttiva!.callId;

    // When: entrambi avviano screen-share nello stesso istante mentre i frame call.media_state sono trattenuti (glare reale)
    net.heldSignalKinds.add('call.media_state');
    await alice.manager.alternaCondivisioneSchermo();
    await bob.manager.alternaCondivisioneSchermo();

    expect(alice.peerConnections[0].port.getSignalingState()).toBe(
      'have-local-offer',
    );
    expect(bob.peerConnections[0].port.getSignalingState()).toBe(
      'have-local-offer',
    );

    // Consegna l'offerta collidente di Bob ad Alice (impolite): Alice deve ignorarla SENZA inquinare metadata/partecipante
    const bobOfferToAliceIdx = net.queue.findIndex(
      e =>
        e.label === 'call.media_state' &&
        e.fromNodeKey === bob.key &&
        e.toNodeKey === alice.key,
    );
    expect(bobOfferToAliceIdx).toBeGreaterThanOrEqual(0);
    const [bobOfferEnvelope] = net.queue.splice(bobOfferToAliceIdx, 1);
    await bobOfferEnvelope.deliver();
    expect(
      alice.store.getState().chiamate.chiamataAttiva?.partecipanti[bob.key]
        ?.condivisioneSchermo,
    ).toBe(false);

    // Ora rilascia tutti i segnali: Bob (polite) esegue rollback, accetta offerta Alice e rinegozia il proprio schermo
    await net.deliverHeldByLabel('call.media_state');

    // Then: entrambi convergono a stable e ricevono reciprocamente gli schermi
    expect(alice.peerConnections[0].port.getSignalingState()).toBe('stable');
    expect(bob.peerConnections[0].port.getSignalingState()).toBe('stable');
    expect(
      bob.peerConnections[0].localDescriptions.some(d => d.type === 'rollback'),
    ).toBe(true);
    expect(
      alice.store.getState().chiamate.chiamataAttiva?.partecipanti[bob.key]
        ?.condivisioneSchermo,
    ).toBe(true);
    expect(
      bob.store.getState().chiamate.chiamataAttiva?.partecipanti[alice.key]
        ?.condivisioneSchermo,
    ).toBe(true);

    // When: iniettiamo un'offerta stantia (offerSeq inferiore) su Alice
    const staleOfferSdp = `v=0\r\no=- 1 1 IN IP4 127.0.0.1\r\ns=stale\r\na=fingerprint:${bob.fingerprint}\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=mid:0\r\na=sendrecv\r\n`;
    const aliceRemoteDescBefore =
      alice.peerConnections[0].remoteDescriptions.length;
    await alice.manager.gestisciStatoMediaRicevuto({
      fromId: BOB_ID,
      fromDeviceId: 'dev-b',
      callId,
      body: `enc1:${JSON.stringify({
        kind: 'call.media_state',
        video: false,
        cameraVideo: false,
        screenShare: false,
        audioMuto: false,
        dualVideoSupported: true,
        renegotiateOfferSdp: staleOfferSdp,
        dtlsFingerprint: bob.fingerprint,
        offerSeq: 1,
      })}`,
    });
    // L'offerta post-rollback di Bob aveva offerSeq: 2 -> offerSeq: 1 DEVE essere ignorata
    expect(alice.peerConnections[0].remoteDescriptions.length).toBe(
      aliceRemoteDescBefore,
    );
    expect(
      alice.store.getState().chiamate.chiamataAttiva?.partecipanti[bob.key]
        ?.condivisioneSchermo,
    ).toBe(true);

    // Inietta anche una risposta stantia con offerSeq errato mentre Alice e in have-local-offer
    net.heldSignalKinds.add('call.media_state');
    await alice.manager.alternaWebcam();
    expect(alice.peerConnections[0].port.getSignalingState()).toBe(
      'have-local-offer',
    );
    await alice.manager.gestisciStatoMediaRicevuto({
      fromId: BOB_ID,
      fromDeviceId: 'dev-b',
      callId,
      body: `enc1:${JSON.stringify({
        kind: 'call.media_state',
        video: false,
        cameraVideo: false,
        screenShare: true,
        audioMuto: false,
        dualVideoSupported: true,
        renegotiateAnswerSdp: staleOfferSdp,
        dtlsFingerprint: bob.fingerprint,
        offerSeq: 1,
      })}`,
    });
    // Risposta con offerSeq=1 viene ignorata (Alice resta in have-local-offer in attesa dell'answer corrente)
    expect(alice.peerConnections[0].port.getSignalingState()).toBe(
      'have-local-offer',
    );
    await net.deliverHeldByLabel('call.media_state');
    expect(alice.peerConnections[0].port.getSignalingState()).toBe('stable');

    net.disposeAll();
  });
});
