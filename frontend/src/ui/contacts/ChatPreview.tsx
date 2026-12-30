import { useSelector } from '../../application/store/hooks';
import type { GroupId } from '../../domain/gruppi';
import {
  estrattoRisposta,
  fileKind,
  type Messaggio,
} from '../../domain/messaggi';
import type { TacitusId } from '../../domain/tacitusId';
import { formatMessageTime } from '../conversation/formatMessageTime';

type ChatPreviewProps = {
  source: { tacitusId: TacitusId } | { groupId: GroupId };
  draft: string;
  status: string;
  stateClass: string;
};

const previewText = (message: Messaggio): string => {
  const kind = message.file && fileKind(message.file);
  if (kind === 'video') return 'Video';
  if (kind === 'gif') return 'GIF';
  if (kind === 'sticker') return 'Sticker';
  return estrattoRisposta(message);
};

export const ChatPreview = ({
  draft,
  source,
  status,
  stateClass,
}: ChatPreviewProps) => {
  // Select the tail only when visible. Never touch IndexedDB for a preview.
  const last = useSelector(state => {
    if (!state.preferenzeChat.anteprimaUltimoMessaggio) return undefined;
    return 'tacitusId' in source
      ? state.conversazioni.perContatto[source.tacitusId]?.messaggi.at(-1)
      : state.gruppi.perGruppo[source.groupId]?.messaggi.at(-1);
  });
  const text = draft || (last && previewText(last));
  if (!text)
    return <small className={'contact-state ' + stateClass}>{status}</small>;
  return (
    <small className={'contact-state chat-preview ' + stateClass}>
      <span>
        {draft && (
          <>
            <b className="draft-label">Bozza</b> ·{' '}
          </>
        )}
        <bdi>{text}</bdi>
      </span>
      {last && <time>{formatMessageTime(last.creatoIl)}</time>}
    </small>
  );
};
