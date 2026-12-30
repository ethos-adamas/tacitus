import type { AllegatoFile } from '../../domain/messaggi';

// Only infer a type from the name when the file picker supplied no MIME.
// In particular, never hand a playlist or an unrelated document to <audio>.
const byExtension = new Map([
  ['mp3', 'audio/mpeg'],
  ['wav', 'audio/wav'],
  ['m4a', 'audio/mp4'],
  ['aac', 'audio/aac'],
  ['ogg', 'audio/ogg'],
  ['oga', 'audio/ogg'],
  ['opus', 'audio/ogg'],
  ['flac', 'audio/flac'],
  ['weba', 'audio/webm'],
  ['aiff', 'audio/aiff'],
  ['aif', 'audio/aiff'],
]);

const aliases = new Map([
  ['audio/mp3', 'audio/mpeg'],
  ['audio/x-mp3', 'audio/mpeg'],
  ['audio/x-m4a', 'audio/mp4'],
  ['audio/m4a', 'audio/mp4'],
  ['audio/x-wav', 'audio/wav'],
  ['audio/wave', 'audio/wav'],
  ['audio/vnd.wave', 'audio/wav'],
  ['audio/x-flac', 'audio/flac'],
  ['audio/x-aac', 'audio/aac'],
  ['audio/x-aiff', 'audio/aiff'],
  ['audio/opus', 'audio/ogg'],
  ['application/ogg', 'audio/ogg'],
]);
const playable = new Set([...byExtension.values(), 'audio/3gpp', 'audio/amr']);

export const audioFileType = ({ mimeType, name }: AllegatoFile) => {
  const type = mimeType.toLowerCase();
  if (!type || type === 'application/octet-stream') {
    const extension = /\.([a-z0-9]+)$/i.exec(name)?.[1];
    return extension && byExtension.get(extension.toLowerCase());
  }
  return playable.has(type) ? type : aliases.get(type);
};
