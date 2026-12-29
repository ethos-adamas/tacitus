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
  source,
  status,
  stateClass,
}: ChatPreviewProps) => {
  // Select the tail only when visible. Never touch IndexedDB for a preview.
  const chat = useSelector(state => {
    if (!state.preferenzeChat.anteprimaUltimoMessaggio) return undefined;
    return 'tacitusId' in source
      ? state.conversazioni.perContatto[source.tacitusId]
      : state.gruppi.perGruppo[source.groupId];
  });
  const photos = useSelector(state =>
    state.preferenzeChat.anteprimaUltimoMessaggio
      ? state.album.anteprime[
          'tacitusId' in source ? source.tacitusId : source.groupId
        ]?.fotoIds.length
      : undefined,
  );
  const last = chat?.messaggi.at(-1);
  const draft = chat?.bozza.trim();
  const draftText = [draft, photos ? photos + ' foto' : undefined]
    .filter(Boolean)
    .join(' · ');
  const text = draftText ? 'Bozza · ' + draftText : last && previewText(last);
  if (!text)
    return <small className={'contact-state ' + stateClass}>{status}</small>;
  return (
    <small className={'contact-state chat-preview ' + stateClass}>
      <span dir="auto">{text}</span>
      {last && <time>{formatMessageTime(last.creatoIl)}</time>}
    </small>
  );
};
