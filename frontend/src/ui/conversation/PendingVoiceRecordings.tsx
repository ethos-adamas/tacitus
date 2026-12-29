import { Clock3, X } from 'lucide-react';
import { useDispatch, useSelector } from '../../application/store/hooks';
import { outboxRimossa } from '../../application/store/outboxSlice';
import { isQueuedRecording } from '../../domain/persistenza';
import { formatVoiceDuration } from '../../infrastructure/media/voiceRecorder';
import { Button } from '../kit/Button';

export const PendingVoiceRecordings = ({
  scopeId,
  group = false,
}: {
  scopeId: string;
  group?: boolean;
}) => {
  const dispatch = useDispatch();
  const items = useSelector(state => state.outbox.items);
  const recordings = items
    .filter(isQueuedRecording)
    .filter(item =>
      item.kind === 'gruppo.registrazione'
        ? group && item.groupId === scopeId
        : !group && item.contattoId === scopeId,
    );
  const first = recordings[0];
  if (!first) return null;
  const cancel = () => dispatch(outboxRimossa(first.id));
  const label =
    recordings.length === 1
      ? 'Vocale in attesa di invio'
      : `${recordings.length} vocali in attesa di invio`;
  return (
    <div className="pending-voice-recordings">
      <Clock3 size={15} aria-hidden="true" />
      <span role="status">
        {label} · {formatVoiceDuration(first.durationMs)}
      </span>
      <Button
        type="button"
        variant="ghost"
        aria-label="Annulla invio del primo vocale"
        title="Annulla invio del primo vocale"
        onClick={cancel}>
        <X size={16} aria-hidden="true" />
      </Button>
    </div>
  );
};
