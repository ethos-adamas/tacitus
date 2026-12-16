export type SyncedAssetKind = 'album' | 'file' | 'voice';

export type AssetSyncRequester = {
  requestAsset: (
    assetKind: SyncedAssetKind,
    scopeId: string,
    assetId: string,
  ) => Promise<boolean>;
  announceLocalAsset: (
    assetKind: SyncedAssetKind,
    scopeId: string,
    assetId: string,
  ) => Promise<void>;
  isAssetSyncInFlight: (
    assetKind: SyncedAssetKind,
    scopeId: string,
    assetId: string,
  ) => boolean;
};

let activeRequester: AssetSyncRequester | undefined;

export const registerAssetSyncRequester = (
  requester: AssetSyncRequester | undefined,
): void => {
  activeRequester = requester;
};

export const requestMissingSyncedAsset = (
  assetKind: SyncedAssetKind,
  scopeId: string,
  assetId: string,
): Promise<boolean> => {
  if (!activeRequester) return Promise.resolve(false);
  return activeRequester.requestAsset(assetKind, scopeId, assetId);
};

export const announceLocalSyncedAsset = (
  assetKind: SyncedAssetKind,
  scopeId: string,
  assetId: string,
): Promise<void> => {
  if (!activeRequester) return Promise.resolve();
  return activeRequester.announceLocalAsset(assetKind, scopeId, assetId);
};

export const isSyncedAssetInFlight = (
  assetKind: SyncedAssetKind,
  scopeId: string,
  assetId: string,
): boolean =>
  activeRequester?.isAssetSyncInFlight(assetKind, scopeId, assetId) ?? false;
