import type { ScopeChiamata } from '../../domain/chiamate';
import type { GroupId } from '../../domain/gruppi';
import type { TacitusId } from '../../domain/tacitusId';

export type SiblingCallControlEnvelope =
  | {
      kind: 'call.sibling_state';
      active: boolean;
      callId: string;
      scopeKind: ScopeChiamata;
      scopeId: TacitusId | GroupId;
      remotePeerDevices?: string[];
      remoteSupportsMultiDevice?: boolean;
      videoActive: boolean;
      screenShareActive?: boolean;
      iniziataIl: number;
      connessaIl?: number;
    }
  | {
      kind: 'call.sibling_transfer_request';
      callId: string;
      scopeKind: ScopeChiamata;
      scopeId: TacitusId | GroupId;
    }
  | {
      kind: 'call.sibling_camera_claim';
      callId: string;
      scopeKind: ScopeChiamata;
      scopeId: TacitusId | GroupId;
      source: 'camera' | 'screen';
      claimedAt: number;
    }
  | {
      kind: 'call.sibling_media_state';
      callId: string;
      video: boolean;
      cameraVideo?: boolean;
      screenShare?: boolean;
      audioMuto: boolean;
    };

export type SiblingCallWebRtcSignalKind =
  'webrtc.offer' | 'webrtc.answer' | 'webrtc.ice';

export type SiblingCallTransport = {
  sendControl: (
    envelope: SiblingCallControlEnvelope,
    toDeviceId?: string,
  ) => Promise<void>;
  sendWebRtcSignal: (
    toDeviceId: string,
    signalKind: SiblingCallWebRtcSignalKind,
    payload: unknown,
  ) => Promise<void>;
};

export type SiblingCallReceiver = {
  onControlEnvelope: (
    fromDeviceId: string,
    envelope: SiblingCallControlEnvelope,
  ) => Promise<void> | void;
  onWebRtcSignal: (
    fromDeviceId: string,
    signalKind: SiblingCallWebRtcSignalKind,
    payload: unknown,
  ) => Promise<void> | void;
  onSiblingDeviceReady: (peerDeviceId: string) => void;
};

let activeTransport: SiblingCallTransport | undefined;
let activeReceiver: SiblingCallReceiver | undefined;

export const registerSiblingCallTransport = (
  transport: SiblingCallTransport | undefined,
): void => {
  activeTransport = transport;
};

export const getSiblingCallTransport = (): SiblingCallTransport | undefined =>
  activeTransport;

export const registerSiblingCallReceiver = (
  receiver: SiblingCallReceiver | undefined,
): void => {
  activeReceiver = receiver;
};

export const getSiblingCallReceiver = (): SiblingCallReceiver | undefined =>
  activeReceiver;

export const isSiblingCallControlKind = (
  kind: unknown,
): kind is SiblingCallControlEnvelope['kind'] =>
  kind === 'call.sibling_state' ||
  kind === 'call.sibling_transfer_request' ||
  kind === 'call.sibling_camera_claim' ||
  kind === 'call.sibling_media_state';
