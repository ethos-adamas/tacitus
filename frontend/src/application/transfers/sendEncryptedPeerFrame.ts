import type { TacitusId } from '../../domain/tacitusId';
import { leggiRelay } from '../../infrastructure/relay/relayAttivo';
import type { RelayCommands } from '../../infrastructure/relay/relayConnection';
import { LEGACY_DEVICE_ID } from '../../infrastructure/secure-session/compositePeerKey';
import type { GestoreSessioniSicure } from '../../infrastructure/secure-session/sessioniSicure';
import { sessioniSicureAttive } from '../../infrastructure/secure-session/sessioniSicureAttive';

export type PeerDeliveryState = {
  presenzeContatti?: Partial<Record<TacitusId, 'online' | 'offline'>>;
  relazioni?: {
    dispositiviOnlinePerContatto?: Partial<Record<TacitusId, string[]>>;
    relazioni?: Partial<Record<TacitusId, { offlineCapable?: boolean }>>;
  };
};

export type SendEncryptedPeerFrameParams = Readonly<{
  state?: PeerDeliveryState;
  peer: TacitusId;
  sessioni: Pick<GestoreSessioniSicure, 'dispositiviPronti'>;
  relay: Pick<RelayCommands, 'inviaMessaggio'>;
  encryptForDevice: (deviceId?: string) => string;
  includeOfflineCapableDevices?: boolean;
}>;

export const sendEncryptedPeerFrame = ({
  state,
  peer,
  sessioni,
  relay,
  encryptForDevice,
  includeOfflineCapableDevices = false,
}: SendEncryptedPeerFrameParams): string[] => {
  const readyDevices = sessioni.dispositiviPronti?.(peer) ?? [];
  if (
    readyDevices.length === 0 ||
    (readyDevices.length === 1 && readyDevices[0] === LEGACY_DEVICE_ID)
  ) {
    const body = encryptForDevice();
    const requestId = relay.inviaMessaggio(peer, body);
    return typeof requestId === 'string' ? [requestId] : [];
  }
  const peerOnline = state?.presenzeContatti?.[peer] === 'online';
  const onlineDevices =
    state?.relazioni?.dispositiviOnlinePerContatto?.[peer] ?? [];
  const onlineReady =
    peerOnline &&
    onlineDevices.length > 0 &&
    !(onlineDevices.length === 1 && onlineDevices[0] === LEGACY_DEVICE_ID)
      ? readyDevices.filter(dev => onlineDevices.includes(dev))
      : [];
  const offlineCapable =
    includeOfflineCapableDevices &&
    state?.relazioni?.relazioni?.[peer]?.offlineCapable === true;
  const targets = offlineCapable
    ? Array.from(new Set([...onlineReady, ...readyDevices]))
    : onlineReady.length > 0
      ? onlineReady
      : readyDevices;
  const requests: string[] = [];
  for (const deviceId of targets) {
    const body =
      deviceId === LEGACY_DEVICE_ID
        ? encryptForDevice()
        : encryptForDevice(deviceId);
    const requestId =
      deviceId === LEGACY_DEVICE_ID
        ? relay.inviaMessaggio(peer, body)
        : relay.inviaMessaggio(peer, body, deviceId);
    if (typeof requestId === 'string') {
      requests.push(requestId);
    }
  }
  return requests;
};

export const sendEncryptedPeerContentFrame = (params: {
  state?: PeerDeliveryState;
  peer: TacitusId;
  payload: string;
  nowMs?: number;
  sessioni?: Pick<
    GestoreSessioniSicure,
    'cifraContenuto' | 'dispositiviPronti'
  >;
  relay?: Pick<RelayCommands, 'inviaMessaggio'>;
  includeOfflineCapableDevices?: boolean;
}): string[] => {
  const nowMs = params.nowMs ?? Date.now();
  const sessioni = params.sessioni ?? sessioniSicureAttive;
  const relay = params.relay ?? leggiRelay();
  return sendEncryptedPeerFrame({
    state: params.state,
    peer: params.peer,
    sessioni,
    relay,
    includeOfflineCapableDevices: params.includeOfflineCapableDevices,
    encryptForDevice: deviceId =>
      deviceId !== undefined
        ? sessioni.cifraContenuto(
            params.peer,
            params.payload,
            nowMs,
            undefined,
            deviceId,
          )
        : sessioni.cifraContenuto(params.peer, params.payload, nowMs),
  });
};
