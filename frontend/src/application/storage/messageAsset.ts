import type { Messaggio } from '../../domain/messaggi';
import type { StorageReference } from '../../infrastructure/persistence/localStorageUsage';

// A voice is cached once per identity. Photos and files are scoped to a chat.
export const physicalCopyId = ({
  assetKind,
  scopeId,
  assetId,
}: StorageReference) =>
  assetKind === 'voice' ? 'voice:' + assetId : scopeId + ':' + assetId;

export const categories = ['Foto', 'Video', 'File', 'Vocali'] as const;
export type Category = (typeof categories)[number];
export type LabelledAsset = StorageReference & {
  label: string;
  category: Category;
};
export const describeAsset = (
  scopeId: string,
  message: Messaggio,
): LabelledAsset | undefined => {
  const { album, file, vocale } = message;
  if (album)
    return {
      scopeId,
      assetKind: 'album',
      assetId: album.id,
      label: album.count === 1 ? 'Foto' : `Album di ${album.count} foto`,
      category: 'Foto',
    };
  if (file)
    return {
      scopeId,
      assetKind: 'file',
      assetId: file.id,
      label: file.name,
      category: file.mimeType.startsWith('video/')
        ? 'Video'
        : file.mimeType.startsWith('image/')
          ? 'Foto'
          : 'File',
    };
  if (vocale)
    return {
      scopeId,
      assetKind: 'voice',
      assetId: vocale.blobId,
      label: 'Messaggio vocale',
      category: 'Vocali',
    };
};
