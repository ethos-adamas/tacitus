import type { ChangeEvent } from 'react';
import { useDispatch, useSelector } from '../../application/store/hooks';
import { muteContattiAggiornato } from '../../application/store/preferenzeChatSlice';
import { useMuteStatus } from './useMuteStatus';
import type { MuteChat } from '../../domain/preferenze';
import type { TacitusId } from '../../domain/tacitusId';
import { formatMessageTime } from '../conversation/formatMessageTime';
import { SelectField } from '../kit/Fields';

type ChatMuteProps = {
  label: string;
  until?: MuteChat;
  multiple?: boolean;
  onChange: (until?: MuteChat) => void;
};

export const ChatMute = ({
  label,
  until,
  multiple,
  onChange,
}: ChatMuteProps) => {
  const muted = useMuteStatus(until);
  const current = multiple
    ? ''
    : !muted
      ? 'attive'
      : until === 'sempre'
        ? 'sempre'
        : 'temporaneo';
  const change = (event: ChangeEvent<HTMLSelectElement>) => {
    switch (event.currentTarget.value) {
      case 'attive':
        onChange();
        break;
      case '1h':
        onChange(Date.now() + 3_600_000);
        break;
      case '8h':
        onChange(Date.now() + 28_800_000);
        break;
      case '24h':
        onChange(Date.now() + 86_400_000);
        break;
      case 'sempre':
        onChange('sempre');
        break;
    }
  };

  return (
    <SelectField label={label} value={current} onChange={change}>
      {multiple && (
        <option value="" disabled>
          Scegli durata
        </option>
      )}
      <option value="attive">Notifiche attive</option>
      {muted && typeof until === 'number' && (
        <option value="temporaneo">
          Silenziato fino alle {formatMessageTime(until)}
        </option>
      )}
      <option value="1h">Silenzia per 1 ora</option>
      <option value="8h">Silenzia per 8 ore</option>
      <option value="24h">Silenzia per 24 ore</option>
      <option value="sempre">Silenzia sempre</option>
    </SelectField>
  );
};

export const ContactMute = ({ tacitusId }: { tacitusId: TacitusId }) => {
  const dispatch = useDispatch();
  const until = useSelector(
    state => state.preferenzeChat.silenziaContatti[tacitusId],
  );
  const change = (finoA?: MuteChat) =>
    dispatch(muteContattiAggiornato({ contatti: [tacitusId], finoA }));
  return (
    <ChatMute label="Notifiche del contatto" until={until} onChange={change} />
  );
};
