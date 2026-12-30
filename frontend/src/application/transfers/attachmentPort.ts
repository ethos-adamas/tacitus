import type { TacitusId } from '../../domain/tacitusId';
import type { AttachmentManifest } from '../../infrastructure/messaging/attachmentManifest';
import { announceLocalSyncedAsset } from '../../infrastructure/media/assetSyncBridge';
import { leggiMediaToken } from '../../infrastructure/media/mediaSessionToken';
import {
  commitAttachment,
  deleteAttachment,
  pendingAttachments,
  type AttachmentTarget,
} from '../../infrastructure/persistence/attachmentCheckpoints';
import { deleteContactAlbums } from '../../infrastructure/persistence/localPersistence';
import {
  stageUpload,
  transferBlocks,
  hasLocalAttachment,
  storeCompletedAttachment,
} from './attachmentBlocks';

export type IncomingAttachment = AttachmentTarget & {
  fromId: TacitusId;
  nickname?: string;
  manifest: AttachmentManifest;
  creatoIl: number;
  notify: boolean;
  replica?: true;
};

export type AttachmentInbox = Readonly<{
  // Only available while publishing a completed transfer. Its keys must
  // never travel through a Redux action or the replicated history log.
  attachmentForSync?: (
    scopeId: string,
    id: string,
  ) => AttachmentManifest | undefined;
  isDownloading?: (scopeId: string, id: string) => boolean;
  riceviAllegato: (input: IncomingAttachment) => Promise<void>;
  controlloAllegato: (
    peer: TacitusId,
    id: string,
    decision: boolean | 'cancel',
  ) => boolean;
}>;

// Each store supplies its own transfer storage and authenticated media channel.
// The PWA adapter coordinates local checkpoint writes with the app lock.
export type AttachmentPort = Readonly<{
  canRestore: () => boolean;
  mediaReady: () => boolean;
  pendingAttachments: typeof pendingAttachments;
  commitAttachment: typeof commitAttachment;
  deleteAttachment: typeof deleteAttachment;
  deleteContactAlbums: typeof deleteContactAlbums;
  announceLocalSyncedAsset: typeof announceLocalSyncedAsset;
  stageUpload: typeof stageUpload;
  transferBlocks: typeof transferBlocks;
  hasLocalAttachment: typeof hasLocalAttachment;
  storeCompletedAttachment: typeof storeCompletedAttachment;
}>;

export const browserAttachmentPort: AttachmentPort = {
  canRestore: () => typeof indexedDB !== 'undefined',
  mediaReady: () => Boolean(leggiMediaToken()),
  pendingAttachments,
  commitAttachment,
  deleteAttachment,
  deleteContactAlbums: (...args) => deleteContactAlbums(...args),
  announceLocalSyncedAsset: (...args) => announceLocalSyncedAsset(...args),
  stageUpload,
  transferBlocks,
  hasLocalAttachment,
  storeCompletedAttachment,
};
