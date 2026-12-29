import type { AttachmentBlock } from '../messaging/attachmentManifest';
import { leggiMediaToken } from './mediaSessionToken';
import { decryptVoiceBlob } from './voiceCrypto';

const transferError = (status: number): Error => {
  const message =
    status === 404
      ? 'Allegato scaduto o non disponibile.'
      : status === 429
        ? 'Troppe richieste. Nuovo tentativo tra un minuto.'
        : status === 507
          ? 'Archivio temporaneo degli allegati pieno.'
          : 'Trasferimento interrotto.';
  return Object.assign(new Error(message), { attachmentStatus: status });
};

export const isAttachmentTransferError = (
  reason: unknown,
): reason is Error & { attachmentStatus: number } =>
  reason instanceof Error &&
  'attachmentStatus' in reason &&
  typeof reason.attachmentStatus === 'number';

const blockRequest = async (
  block: AttachmentBlock,
  signal: AbortSignal,
  body?: Uint8Array,
) => {
  const token = leggiMediaToken();
  if (!token) throw new Error('Connessione non disponibile.');
  const result = await fetch('/ws/media/attachment/' + block.sha256, {
    method: body ? 'PUT' : 'GET',
    headers: {
      Authorization: 'Bearer ' + token,
      ...(body ? { 'Content-Type': 'application/octet-stream' } : {}),
    },
    ...(body ? { body: new Uint8Array(body) } : {}),
    signal: AbortSignal.any([signal, AbortSignal.timeout(60_000)]),
    credentials: 'omit',
    cache: 'no-store',
    redirect: 'error',
    referrerPolicy: 'no-referrer',
  });
  if (result.status !== (body ? 204 : 200)) {
    throw transferError(result.status);
  }
  return result;
};

export const putAttachmentBlock = async (
  block: AttachmentBlock,
  bytes: Uint8Array,
  signal: AbortSignal,
): Promise<void> => {
  await blockRequest(block, signal, bytes);
};

export const fetchAttachmentBlock = async (
  block: AttachmentBlock,
  size: number,
  signal: AbortSignal,
): Promise<Uint8Array> => {
  const result = await blockRequest(block, signal);
  const reader = result.body?.getReader();
  if (!reader) throw new Error('Allegato vuoto.');
  const bytes = new Uint8Array(size);
  let offset = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value.length > size - offset)
        throw new Error('Blocco allegato troppo grande.');
      bytes.set(value, offset);
      offset += value.length;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  if (offset !== size) throw new Error('Download incompleto.');
  // A checkpoint never advances past a corrupt block.
  const verified = await decryptVoiceBlob(bytes, block);
  verified.fill(0);
  return bytes;
};
