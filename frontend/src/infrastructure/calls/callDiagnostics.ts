import type {
  DiagnosticaChiamata,
  DiagnosticaPeerChiamata,
} from '../../domain/chiamate';
import type { CallRuntimeContext } from './callPorts';
import { isRecord, toFiniteNumber } from './callSignals';

export const collectCallDiagnostics = async (
  ctx: CallRuntimeContext,
): Promise<DiagnosticaChiamata | undefined> => {
  const active = ctx.stateSink.getState().chiamataAttiva;
  if (!active) return undefined;

  const peerList = Array.from(ctx.peers.values());
  const peerDiagnostics: DiagnosticaPeerChiamata[] = await Promise.all(
    peerList.map(async peer => {
      const signalingState = peer.pc.getSignalingState();
      const connectionState = peer.pc.getConnectionState();
      let iceConnectionState: string = connectionState;
      let audioBytesReceived = 0;
      let audioPacketsReceived = 0;
      let videoFramesDecoded = 0;
      let videoFrameWidth = 0;
      let videoFrameHeight = 0;
      let videoBytesSent = 0;
      let audioBytesSent = 0;

      if (typeof peer.pc.getStats === 'function') {
        try {
          const report = await peer.pc.getStats();
          report.forEach((rawStat: unknown) => {
            if (!isRecord(rawStat)) return;
            const statType = rawStat.type;
            const kind =
              typeof rawStat.kind === 'string'
                ? rawStat.kind
                : typeof rawStat.mediaType === 'string'
                  ? rawStat.mediaType
                  : undefined;
            if (statType === 'inbound-rtp') {
              if (kind === 'audio') {
                audioBytesReceived += toFiniteNumber(rawStat.bytesReceived);
                audioPacketsReceived += toFiniteNumber(rawStat.packetsReceived);
              } else if (kind === 'video') {
                videoFramesDecoded += toFiniteNumber(rawStat.framesDecoded);
                videoFrameWidth = Math.max(
                  videoFrameWidth,
                  toFiniteNumber(rawStat.frameWidth),
                );
                videoFrameHeight = Math.max(
                  videoFrameHeight,
                  toFiniteNumber(rawStat.frameHeight),
                );
              }
            } else if (statType === 'outbound-rtp') {
              if (kind === 'audio') {
                audioBytesSent += toFiniteNumber(rawStat.bytesSent);
              } else if (kind === 'video') {
                videoBytesSent += toFiniteNumber(rawStat.bytesSent);
              }
            } else if (statType === 'candidate-pair') {
              if (
                rawStat.selected === true ||
                rawStat.nominated === true ||
                rawStat.state === 'succeeded'
              ) {
                if (rawStat.state === 'succeeded') {
                  iceConnectionState = 'connected';
                } else if (rawStat.state === 'in-progress') {
                  iceConnectionState = 'checking';
                } else if (rawStat.state === 'failed') {
                  iceConnectionState = 'failed';
                }
              }
            }
          });
        } catch {
          // Return basic peer diagnostics if getStats rejects on a closing PC.
        }
      }

      return {
        chiave: peer.key,
        tacitusId: peer.tacitusId,
        ...(peer.deviceId ? { deviceId: peer.deviceId } : {}),
        signalingState,
        iceConnectionState,
        connectionState,
        sframeActive: peer.sframeActive,
        audioBytesReceived,
        audioPacketsReceived,
        videoFramesDecoded,
        videoFrameWidth,
        videoFrameHeight,
        videoBytesSent,
        audioBytesSent,
      };
    }),
  );

  return {
    callId: active.callId,
    scopeKind: active.scopeKind,
    scopeId: active.scopeId,
    stato: active.stato,
    videoLocale: active.videoLocale,
    condivisioneSchermoLocale: active.condivisioneSchermoLocale === true,
    peers: peerDiagnostics,
  };
};
