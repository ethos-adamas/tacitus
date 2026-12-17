import type { ModalitaAccessoChiamata } from '../../domain/chiamate';
import { fromBase64Url } from '../encoding/base64Url';
import {
  SFRAME_SECRET_LEN,
  type VideoCodecHint,
  type VideoCodecPayloadTypeMap,
} from './sframeCodec';

export type DualVideoSignalMetadata = {
  cameraVideo?: boolean;
  dualVideoSupported?: boolean;
  cameraMid?: string;
  screenMid?: string;
  screenStreamId?: string;
};

export type CallOfferSignal = {
  kind: 'call.offer';
  sdp: string;
  dtlsFingerprint: string;
  sframeKey: string;
  keyId: number;
  video: boolean;
  screenShare?: boolean;
  sframeSupported?: boolean;
  multiDeviceSupported?: boolean;
} & DualVideoSignalMetadata;

export type CallAnswerSignal = {
  kind: 'call.answer';
  sdp: string;
  dtlsFingerprint: string;
  sframeKey: string;
  keyId: number;
  video: boolean;
  screenShare?: boolean;
  sframeSupported?: boolean;
  multiDeviceSupported?: boolean;
} & DualVideoSignalMetadata;

export type CallIceSignal = {
  kind: 'call.ice';
  candidate: RTCIceCandidateInit;
};

export type CallMediaStateSignal = {
  kind: 'call.media_state';
  video: boolean;
  screenShare?: boolean;
  audioMuto: boolean;
  renegotiateOfferSdp?: string;
  renegotiateAnswerSdp?: string;
  dtlsFingerprint?: string;
  offerSeq?: number;
} & DualVideoSignalMetadata;

export type CallDeviceOfferOrAnswerSignal = {
  kind: 'call.device_offer' | 'call.device_answer';
  sdp: string;
  dtlsFingerprint: string;
  sframeKey: string;
  keyId: number;
  video: boolean;
  screenShare?: boolean;
  audioMuto: boolean;
  sframeSupported?: boolean;
  mode?: ModalitaAccessoChiamata;
  offerSeq?: number;
} & DualVideoSignalMetadata;

export type CallDeviceLeaveSignal = {
  kind: 'call.device_leave';
  reason?: 'transfer' | 'leave';
};

export type SiblingWebRtcOfferOrAnswerSignal = {
  kind: 'webrtc.offer' | 'webrtc.answer';
  callId: string;
  sdp: string;
  dtlsFingerprint: string;
  sframeKey: string;
  keyId: number;
  video: boolean;
  screenShare?: boolean;
  audioMuto: boolean;
  sframeSupported?: boolean;
  offerSeq?: number;
} & DualVideoSignalMetadata;

export type SiblingWebRtcIceSignal = {
  kind: 'webrtc.ice';
  callId: string;
  candidate: RTCIceCandidateInit;
};

export type GroupOfferOrAnswerSignal = {
  kind: 'offer' | 'answer';
  sdp: string;
  dtlsFingerprint: string;
  sframeKey: string;
  keyId: number;
  video: boolean;
  screenShare?: boolean;
  audioMuto: boolean;
  sframeSupported?: boolean;
  offerSeq?: number;
} & DualVideoSignalMetadata;

export type GroupIceSignal = {
  kind: 'ice';
  candidate: RTCIceCandidateInit;
};

export type GroupMediaKeySignal = {
  kind: 'media_key';
  sframeKey: string;
  keyId: number;
};

export type GroupMediaStateSignal = {
  kind: 'media_state';
  video: boolean;
  screenShare?: boolean;
  audioMuto: boolean;
} & DualVideoSignalMetadata;

const VIDEO_CODEC_RTPMAP_PATTERN =
  /^a=rtpmap:(\d+)\s+(H264|VP8|VP9|AV1)\/90000(?:\s|$|\/)/i;

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export const isValidKeyId = (value: unknown): value is number =>
  typeof value === 'number' &&
  Number.isInteger(value) &&
  value >= 0 &&
  value <= 7;

export const toFiniteNumber = (value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value) ? value : 0;

export const extractErrorName = (reason: unknown): string =>
  reason instanceof Error
    ? reason.name
    : isRecord(reason) && typeof reason.name === 'string'
      ? reason.name
      : '';

export const decodeValidSFrameSecret = (
  encoded: unknown,
): Uint8Array | undefined => {
  if (typeof encoded !== 'string' || !encoded.trim()) return undefined;
  try {
    const bytes = fromBase64Url(encoded);
    if (bytes.byteLength !== SFRAME_SECRET_LEN) {
      bytes.fill(0);
      return undefined;
    }
    return bytes;
  } catch {
    return undefined;
  }
};

export const isValidEncodedSFrameSecret = (encoded: unknown): boolean => {
  const bytes = decodeValidSFrameSecret(encoded);
  if (!bytes) return false;
  bytes.fill(0);
  return true;
};

export const parseJsonRecord = (
  raw: string,
): Record<string, unknown> | undefined => {
  try {
    const parsed: unknown = JSON.parse(raw);
    return isRecord(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
};

export const extractVideoCodecInfoFromSdp = (
  sdp?: string,
):
  | { codecMap: VideoCodecPayloadTypeMap; primaryCodec?: VideoCodecHint }
  | undefined => {
  if (!sdp) return undefined;
  let inVideoSection = false;
  let preferredPayloadTypes: string[] = [];
  const codecMap: VideoCodecPayloadTypeMap = {};
  const sectionRtpmapByPt = new Map<string, VideoCodecHint>();
  const sectionOrder: VideoCodecHint[] = [];
  let primaryCodec: VideoCodecHint | undefined;

  const finalizeSection = () => {
    if (primaryCodec !== undefined) return;
    for (const pt of preferredPayloadTypes) {
      const codec = sectionRtpmapByPt.get(pt);
      if (codec) {
        primaryCodec = codec;
        return;
      }
    }
    if (sectionOrder.length > 0) {
      primaryCodec = sectionOrder[0];
    }
  };

  for (const rawLine of sdp.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.startsWith('m=')) {
      if (inVideoSection) {
        finalizeSection();
      }
      if (line.startsWith('m=video ')) {
        const parts = line.split(/\s+/);
        const port = Number(parts[1]);
        if (Number.isFinite(port) && port > 0) {
          inVideoSection = true;
          preferredPayloadTypes = parts.slice(3);
          sectionRtpmapByPt.clear();
          sectionOrder.length = 0;
        } else {
          inVideoSection = false;
        }
      } else {
        inVideoSection = false;
      }
      continue;
    }
    if (!inVideoSection) continue;
    const match = VIDEO_CODEC_RTPMAP_PATTERN.exec(line);
    if (match) {
      const pt = match[1];
      const ptNum = Number(pt);
      const codec = match[2].toUpperCase() as VideoCodecHint;
      if (Number.isInteger(ptNum) && ptNum >= 0 && ptNum <= 127) {
        codecMap[ptNum] = codec;
      }
      sectionRtpmapByPt.set(pt, codec);
      sectionOrder.push(codec);
    }
  }
  if (inVideoSection) {
    finalizeSection();
  }
  if (Object.keys(codecMap).length === 0 && primaryCodec === undefined) {
    return undefined;
  }
  return {
    codecMap,
    ...(primaryCodec !== undefined ? { primaryCodec } : {}),
  };
};

export const sdpHasActiveVideoSection = (sdp?: string): boolean => {
  if (!sdp) return false;
  for (const rawLine of sdp.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.startsWith('m=video ')) {
      const parts = line.split(/\s+/);
      const port = Number(parts[1]);
      if (Number.isFinite(port) && port > 0) {
        return true;
      }
    }
  }
  return false;
};

export const resolveRemoteVideoFlags = (signal: {
  video: boolean;
  cameraVideo?: boolean;
  screenShare?: boolean;
}): { video: boolean; condivisioneSchermo: boolean } => {
  if (signal.cameraVideo !== undefined) {
    return {
      video: signal.cameraVideo,
      condivisioneSchermo: signal.screenShare === true,
    };
  }
  const condivisioneSchermo = signal.video && signal.screenShare === true;
  return {
    video: signal.video && !condivisioneSchermo,
    condivisioneSchermo,
  };
};

export const offerHasCameraVideoSlot = (
  offer: {
    video: boolean;
    cameraVideo?: boolean;
    dualVideoSupported?: boolean;
    cameraMid?: string;
    screenMid?: string;
  },
  offerSdp: string,
): boolean => {
  if (offer.dualVideoSupported) {
    if (offer.cameraMid !== undefined) return true;
    if (offer.cameraVideo === true) return true;
    if (offer.screenMid !== undefined) return false;
  }
  return offer.video || sdpHasActiveVideoSection(offerSdp);
};

const parseOptionalTrimmedString = (
  value: unknown,
): { valid: true; value?: string } | { valid: false } => {
  if (value === undefined) return { valid: true };
  if (typeof value !== 'string') return { valid: false };
  const trimmed = value.trim();
  return { valid: true, ...(trimmed ? { value: trimmed } : {}) };
};

const parseOptionalOfferSeq = (
  value: unknown,
): { valid: true; value?: number } | { valid: false } => {
  if (value === undefined) return { valid: true };
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
    return { valid: false };
  }
  return { valid: true, value };
};

const parseDualVideoMetadata = (
  record: Record<string, unknown>,
): DualVideoSignalMetadata | undefined => {
  if (
    (record.cameraVideo !== undefined &&
      typeof record.cameraVideo !== 'boolean') ||
    (record.dualVideoSupported !== undefined &&
      typeof record.dualVideoSupported !== 'boolean')
  ) {
    return undefined;
  }
  const cameraMid = parseOptionalTrimmedString(record.cameraMid);
  const screenMid = parseOptionalTrimmedString(record.screenMid);
  const screenStreamId = parseOptionalTrimmedString(record.screenStreamId);
  if (!cameraMid.valid || !screenMid.valid || !screenStreamId.valid) {
    return undefined;
  }
  return {
    ...(record.cameraVideo !== undefined
      ? { cameraVideo: record.cameraVideo }
      : {}),
    ...(record.dualVideoSupported !== undefined
      ? { dualVideoSupported: record.dualVideoSupported }
      : {}),
    ...(cameraMid.value !== undefined ? { cameraMid: cameraMid.value } : {}),
    ...(screenMid.value !== undefined ? { screenMid: screenMid.value } : {}),
    ...(screenStreamId.value !== undefined
      ? { screenStreamId: screenStreamId.value }
      : {}),
  };
};

export const parse1to1SessionSignal = <K extends 'call.offer' | 'call.answer'>(
  raw: string,
  expectedKind: K,
):
  (K extends 'call.offer' ? CallOfferSignal : CallAnswerSignal) | undefined => {
  const record = parseJsonRecord(raw);
  if (!record || record.kind !== expectedKind) return undefined;
  if (
    typeof record.sdp !== 'string' ||
    !record.sdp.trim() ||
    typeof record.dtlsFingerprint !== 'string' ||
    !record.dtlsFingerprint.trim() ||
    typeof record.sframeKey !== 'string' ||
    !isValidKeyId(record.keyId) ||
    typeof record.video !== 'boolean' ||
    (record.screenShare !== undefined &&
      typeof record.screenShare !== 'boolean') ||
    (record.sframeSupported !== undefined &&
      typeof record.sframeSupported !== 'boolean') ||
    (record.multiDeviceSupported !== undefined &&
      typeof record.multiDeviceSupported !== 'boolean')
  ) {
    return undefined;
  }
  const dualMeta = parseDualVideoMetadata(record);
  if (!dualMeta) return undefined;
  if (!isValidEncodedSFrameSecret(record.sframeKey)) return undefined;
  return {
    kind: expectedKind,
    sdp: record.sdp,
    dtlsFingerprint: record.dtlsFingerprint,
    sframeKey: record.sframeKey,
    keyId: record.keyId,
    video: record.video,
    ...(record.screenShare !== undefined
      ? { screenShare: record.screenShare }
      : {}),
    sframeSupported: record.sframeSupported === true,
    multiDeviceSupported: record.multiDeviceSupported === true,
    ...dualMeta,
  } as K extends 'call.offer' ? CallOfferSignal : CallAnswerSignal;
};

export const parseIceSignal = <K extends 'call.ice' | 'ice'>(
  raw: string,
  expectedKind: K,
): { kind: K; candidate: RTCIceCandidateInit } | undefined => {
  const record = parseJsonRecord(raw);
  if (!record || record.kind !== expectedKind || !isRecord(record.candidate)) {
    return undefined;
  }
  const candidate = record.candidate as RTCIceCandidateInit;
  if (typeof candidate.candidate !== 'string') return undefined;
  return { kind: expectedKind, candidate };
};

export const parse1to1MediaStateSignal = (
  raw: string,
): CallMediaStateSignal | undefined => {
  const record = parseJsonRecord(raw);
  if (!record || record.kind !== 'call.media_state') return undefined;
  if (
    typeof record.video !== 'boolean' ||
    typeof record.audioMuto !== 'boolean' ||
    (record.screenShare !== undefined &&
      typeof record.screenShare !== 'boolean')
  ) {
    return undefined;
  }
  const dualMeta = parseDualVideoMetadata(record);
  const offerSeq = parseOptionalOfferSeq(record.offerSeq);
  if (!dualMeta || !offerSeq.valid) return undefined;
  const renegotiateOfferSdp =
    typeof record.renegotiateOfferSdp === 'string'
      ? record.renegotiateOfferSdp
      : undefined;
  const renegotiateAnswerSdp =
    typeof record.renegotiateAnswerSdp === 'string'
      ? record.renegotiateAnswerSdp
      : undefined;
  const dtlsFingerprint =
    typeof record.dtlsFingerprint === 'string'
      ? record.dtlsFingerprint
      : undefined;
  return {
    kind: 'call.media_state',
    video: record.video,
    ...(record.screenShare !== undefined
      ? { screenShare: record.screenShare }
      : {}),
    audioMuto: record.audioMuto,
    ...(renegotiateOfferSdp !== undefined ? { renegotiateOfferSdp } : {}),
    ...(renegotiateAnswerSdp !== undefined ? { renegotiateAnswerSdp } : {}),
    ...(dtlsFingerprint !== undefined ? { dtlsFingerprint } : {}),
    ...(offerSeq.value !== undefined ? { offerSeq: offerSeq.value } : {}),
    ...dualMeta,
  };
};

export const parse1to1DeviceOfferOrAnswerSignal = (
  record: Record<string, unknown>,
  expectedKind: 'call.device_offer' | 'call.device_answer',
): CallDeviceOfferOrAnswerSignal | undefined => {
  if (record.kind !== expectedKind) return undefined;
  if (
    typeof record.sdp !== 'string' ||
    !record.sdp.trim() ||
    typeof record.dtlsFingerprint !== 'string' ||
    !record.dtlsFingerprint.trim() ||
    typeof record.sframeKey !== 'string' ||
    !isValidKeyId(record.keyId) ||
    typeof record.video !== 'boolean' ||
    typeof record.audioMuto !== 'boolean' ||
    (record.screenShare !== undefined &&
      typeof record.screenShare !== 'boolean') ||
    (record.sframeSupported !== undefined &&
      typeof record.sframeSupported !== 'boolean') ||
    (record.mode !== undefined &&
      record.mode !== 'standard' &&
      record.mode !== 'companion' &&
      record.mode !== 'transfer')
  ) {
    return undefined;
  }
  const dualMeta = parseDualVideoMetadata(record);
  const offerSeq = parseOptionalOfferSeq(record.offerSeq);
  if (!dualMeta || !offerSeq.valid) return undefined;
  if (!isValidEncodedSFrameSecret(record.sframeKey)) return undefined;
  return {
    kind: expectedKind,
    sdp: record.sdp,
    dtlsFingerprint: record.dtlsFingerprint,
    sframeKey: record.sframeKey,
    keyId: record.keyId,
    video: record.video,
    ...(record.screenShare !== undefined
      ? { screenShare: record.screenShare }
      : {}),
    audioMuto: record.audioMuto,
    sframeSupported: record.sframeSupported === true,
    ...(record.mode !== undefined ? { mode: record.mode } : {}),
    ...(offerSeq.value !== undefined ? { offerSeq: offerSeq.value } : {}),
    ...dualMeta,
  };
};

export const parse1to1DeviceLeaveSignal = (
  record: Record<string, unknown>,
): CallDeviceLeaveSignal | undefined => {
  if (record.kind !== 'call.device_leave') return undefined;
  if (
    record.reason !== undefined &&
    record.reason !== 'transfer' &&
    record.reason !== 'leave'
  ) {
    return undefined;
  }
  return {
    kind: 'call.device_leave',
    ...(record.reason !== undefined ? { reason: record.reason } : {}),
  };
};

export const parseSiblingWebRtcOfferOrAnswerSignal = (
  payload: unknown,
  expectedKind: 'webrtc.offer' | 'webrtc.answer',
): SiblingWebRtcOfferOrAnswerSignal | undefined => {
  const record =
    typeof payload === 'string'
      ? parseJsonRecord(payload)
      : isRecord(payload)
        ? payload
        : undefined;
  if (!record || record.kind !== expectedKind) return undefined;
  if (
    typeof record.callId !== 'string' ||
    !record.callId.trim() ||
    typeof record.sdp !== 'string' ||
    !record.sdp.trim() ||
    typeof record.dtlsFingerprint !== 'string' ||
    !record.dtlsFingerprint.trim() ||
    typeof record.sframeKey !== 'string' ||
    !isValidKeyId(record.keyId) ||
    typeof record.video !== 'boolean' ||
    typeof record.audioMuto !== 'boolean' ||
    (record.screenShare !== undefined &&
      typeof record.screenShare !== 'boolean') ||
    (record.sframeSupported !== undefined &&
      typeof record.sframeSupported !== 'boolean')
  ) {
    return undefined;
  }
  const dualMeta = parseDualVideoMetadata(record);
  const offerSeq = parseOptionalOfferSeq(record.offerSeq);
  if (!dualMeta || !offerSeq.valid) return undefined;
  if (!isValidEncodedSFrameSecret(record.sframeKey)) return undefined;
  return {
    kind: expectedKind,
    callId: record.callId,
    sdp: record.sdp,
    dtlsFingerprint: record.dtlsFingerprint,
    sframeKey: record.sframeKey,
    keyId: record.keyId,
    video: record.video,
    ...(record.screenShare !== undefined
      ? { screenShare: record.screenShare }
      : {}),
    audioMuto: record.audioMuto,
    sframeSupported: record.sframeSupported === true,
    ...(offerSeq.value !== undefined ? { offerSeq: offerSeq.value } : {}),
    ...dualMeta,
  };
};

export const parseSiblingWebRtcIceSignal = (
  payload: unknown,
): SiblingWebRtcIceSignal | undefined => {
  const record =
    typeof payload === 'string'
      ? parseJsonRecord(payload)
      : isRecord(payload)
        ? payload
        : undefined;
  if (
    !record ||
    record.kind !== 'webrtc.ice' ||
    typeof record.callId !== 'string' ||
    !record.callId.trim() ||
    !isRecord(record.candidate)
  ) {
    return undefined;
  }
  const candidate = record.candidate as RTCIceCandidateInit;
  if (typeof candidate.candidate !== 'string') return undefined;
  return {
    kind: 'webrtc.ice',
    callId: record.callId,
    candidate,
  };
};

export const parseGroupOfferOrAnswerSignal = (
  raw: string,
  expectedKind: 'offer' | 'answer',
): GroupOfferOrAnswerSignal | undefined => {
  const record = parseJsonRecord(raw);
  if (!record || record.kind !== expectedKind) return undefined;
  if (
    typeof record.sdp !== 'string' ||
    !record.sdp.trim() ||
    typeof record.dtlsFingerprint !== 'string' ||
    !record.dtlsFingerprint.trim() ||
    typeof record.sframeKey !== 'string' ||
    !isValidKeyId(record.keyId) ||
    typeof record.video !== 'boolean' ||
    typeof record.audioMuto !== 'boolean' ||
    (record.screenShare !== undefined &&
      typeof record.screenShare !== 'boolean') ||
    (record.sframeSupported !== undefined &&
      typeof record.sframeSupported !== 'boolean')
  ) {
    return undefined;
  }
  const dualMeta = parseDualVideoMetadata(record);
  const offerSeq = parseOptionalOfferSeq(record.offerSeq);
  if (!dualMeta || !offerSeq.valid) return undefined;
  if (!isValidEncodedSFrameSecret(record.sframeKey)) return undefined;
  return {
    kind: expectedKind,
    sdp: record.sdp,
    dtlsFingerprint: record.dtlsFingerprint,
    sframeKey: record.sframeKey,
    keyId: record.keyId,
    video: record.video,
    ...(record.screenShare !== undefined
      ? { screenShare: record.screenShare }
      : {}),
    audioMuto: record.audioMuto,
    sframeSupported: record.sframeSupported === true,
    ...(offerSeq.value !== undefined ? { offerSeq: offerSeq.value } : {}),
    ...dualMeta,
  };
};

export const parseGroupMediaKeySignal = (
  raw: string,
): GroupMediaKeySignal | undefined => {
  const record = parseJsonRecord(raw);
  if (!record || record.kind !== 'media_key') return undefined;
  if (typeof record.sframeKey !== 'string' || !isValidKeyId(record.keyId)) {
    return undefined;
  }
  if (!isValidEncodedSFrameSecret(record.sframeKey)) return undefined;
  return {
    kind: 'media_key',
    sframeKey: record.sframeKey,
    keyId: record.keyId,
  };
};

export const parseGroupMediaStateSignal = (
  raw: string,
): GroupMediaStateSignal | undefined => {
  const record = parseJsonRecord(raw);
  if (!record || record.kind !== 'media_state') return undefined;
  if (
    typeof record.video !== 'boolean' ||
    typeof record.audioMuto !== 'boolean' ||
    (record.screenShare !== undefined &&
      typeof record.screenShare !== 'boolean')
  ) {
    return undefined;
  }
  const dualMeta = parseDualVideoMetadata(record);
  if (!dualMeta) return undefined;
  return {
    kind: 'media_state',
    video: record.video,
    ...(record.screenShare !== undefined
      ? { screenShare: record.screenShare }
      : {}),
    audioMuto: record.audioMuto,
    ...dualMeta,
  };
};
