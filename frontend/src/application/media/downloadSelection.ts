import type { Messaggio } from '../../domain/messaggi';
import { leggiIdentitaLocale } from '../../infrastructure/identity/identitaLocaleCorrente';
import { decodeAlbumDataUrl } from '../../infrastructure/album/albumDataUrl';
import {
  loadAlbum,
  loadFile,
} from '../../infrastructure/persistence/localPersistence';
import type { ChatTarget } from '../messaging/inoltro';
import { loadAndDecryptVoiceMessage } from './voiceMessaging';

export const scaricaAllegati = async (
  source: ChatTarget,
  items: readonly Messaggio[],
) => {
  const { zipSync } = await import('fflate');
  const files: Record<string, Uint8Array> = {};
  let size = 0;
  let index = 0;
  const add = (name: string, bytes: Uint8Array) => {
    size += bytes.byteLength;
    if (size > 96 * 1024 * 1024)
      throw new Error(
        'Scegli meno allegati per volta. Il limite per archivio è 96 MB.',
      );
    files[++index + '-' + name.replace(/[\\/\p{Cc}:]/gu, '_')] = bytes;
  };
  const identity = leggiIdentitaLocale();
  for (const item of items) {
    if (leggiIdentitaLocale().tacitusId !== identity.tacitusId) return;
    if (item.file)
      add(
        item.file.name,
        (await loadFile(identity, source.id, item.file.id)).bytes,
      );
    if (item.album)
      for (const url of await loadAlbum(identity, source.id, item.album.id))
        add('foto.webp', decodeAlbumDataUrl(url));
    if (item.vocale)
      add(
        item.vocale.mimeType.includes('mp4')
          ? 'vocale.m4a'
          : item.vocale.mimeType.includes('ogg')
            ? 'vocale.ogg'
            : 'vocale.webm',
        await loadAndDecryptVoiceMessage(identity, item.vocale, {
          scopeId: source.id,
        }),
      );
  }
  if (!index || leggiIdentitaLocale().tacitusId !== identity.tacitusId) return;
  const archive = zipSync(files, { level: 0 });
  const href = URL.createObjectURL(
    new Blob([new Uint8Array(archive)], { type: 'application/zip' }),
  );
  const anchor = document.createElement('a');
  anchor.href = href;
  anchor.download = 'allegati.zip';
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(href), 30000);
};
