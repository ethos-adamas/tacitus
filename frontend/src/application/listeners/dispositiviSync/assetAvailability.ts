import type {
  AssetStatus,
  SyncedAssetKind,
} from '../../../infrastructure/media/assetSyncBridge';
import { getPeerSyncKey } from '../../../infrastructure/security/deviceSyncCrypto';
import {
  getOnlineSiblingDevices,
  sendEncryptedEnvelope,
  type DispositiviSyncContext,
} from './shared';

// A missed response is unknown. A timeout, a revoked peer or an older client
// must never be treated as evidence that the peer lost its copy.
export const createAssetAvailability = (ctx: DispositiviSyncContext) => {
  const waiting = new Map<
    string,
    { deviceId: string; finish: (available?: boolean) => void }
  >();
  const checkAsset = async (
    assetKind: SyncedAssetKind,
    scopeId: string,
    assetId: string,
  ): Promise<AssetStatus[]> => {
    const state = ctx.getLatestState();
    if (!state || state.connessioneRelay !== 'online' || waiting.size)
      return [];
    const peers = getOnlineSiblingDevices(state).filter(peer =>
      getPeerSyncKey(peer.deviceId),
    );
    const replies = await Promise.all(
      peers.map(
        ({ deviceId }) =>
          new Promise<AssetStatus | undefined>(resolve => {
            const requestId = crypto.randomUUID();
            const finish = (available?: boolean) => {
              clearTimeout(timeout);
              waiting.delete(requestId);
              resolve(
                available === undefined ? undefined : { deviceId, available },
              );
            };
            const timeout = setTimeout(finish, 8000);
            waiting.set(requestId, { deviceId, finish });
            void sendEncryptedEnvelope(ctx, deviceId, {
              kind: 'sync.asset_check',
              assetKind,
              scopeId,
              assetId,
              requestId,
            }).then(sent => {
              if (!sent) finish();
            });
          }),
      ),
    );
    return replies.filter(reply => reply !== undefined);
  };
  const receive = (deviceId: string, requestId: string, available: boolean) => {
    const pending = waiting.get(requestId);
    if (pending?.deviceId === deviceId) pending.finish(available);
  };
  const cancel = (deviceId?: string) => {
    for (const pending of waiting.values())
      if (!deviceId || pending.deviceId === deviceId) pending.finish();
  };
  return { checkAsset, receive, cancel };
};
