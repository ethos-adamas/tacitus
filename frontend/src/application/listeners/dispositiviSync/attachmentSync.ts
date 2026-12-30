import type { OperazioneSync } from '../../../domain/sincronizzazioneDispositivi';
import type { TacitusId } from '../../../domain/tacitusId';
import type { AttachmentInbox } from '../../transfers/attachmentPort';
import type { DeviceSyncEnvelope } from './envelopeCodec';

// Read the manifest synchronously while the transfer controller still owns
// the checkpoint. The history delta already carries the authenticated caption.
export const attachmentForDelta = (
  inbox: AttachmentInbox | undefined,
  op: OperazioneSync,
) => {
  if (op.kind !== 'messaggio.contatto' && op.kind !== 'messaggio.gruppo')
    return;
  const { album, file, id } = op.messaggio;
  if ((album ?? file)?.id !== id) return;
  const scopeId = op.kind === 'messaggio.contatto' ? op.contattoId : op.groupId;
  const manifest = inbox?.attachmentForSync?.(scopeId, id);
  if (manifest) return { ...manifest, caption: '' };
};

// The linked device is an authenticated copy of this identity, never a new
// sender. Download through the normal, resumable transfer queue without
// answering the original contact or publishing a second message.
export const receiveDeltaAttachment = async (
  inbox: AttachmentInbox | undefined,
  ownId: TacitusId | undefined,
  envelope: Extract<DeviceSyncEnvelope, { kind: 'sync.delta' }>,
) => {
  if (!inbox || !ownId || !envelope.attachment) return;
  const op = envelope.entries[0].op;
  if (op.kind !== 'messaggio.contatto' && op.kind !== 'messaggio.gruppo')
    return;
  await inbox.riceviAllegato({
    ...(op.kind === 'messaggio.contatto'
      ? ({
          scope: 'contatto',
          scopeId: op.contattoId,
          fromId: op.messaggio.direzione === 'ricevuto' ? op.contattoId : ownId,
        } as const)
      : ({
          scope: 'gruppo',
          scopeId: op.groupId,
          fromId: op.messaggio.mittenteId,
        } as const)),
    creatoIl: op.messaggio.creatoIl,
    manifest: envelope.attachment,
    replica: true,
    notify: false,
  });
};
