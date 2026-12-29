import { ChartNoAxesColumn, CheckCircle2, Circle } from 'lucide-react';
import { useDispatch } from '../../application/store/hooks';
import { votoRichiesto } from '../../application/store/modifiche';
import type { GroupId, MessaggioGruppo } from '../../domain/gruppi';
import type { TacitusId } from '../../domain/tacitusId';
import { Button } from '../kit/Button';

type Props = {
  message: MessaggioGruppo;
  groupId: GroupId;
  ownId?: TacitusId;
  disabled: boolean;
};

type ChoiceProps = {
  label: string;
  index: number;
  count: number;
  total: number;
  selected: boolean;
  disabled: boolean;
  onVote: (index: number) => void;
};

const PollChoice = ({
  label,
  index,
  count,
  total,
  selected,
  disabled,
  onVote,
}: ChoiceProps) => {
  const vote = () => onVote(index);
  const percent = total ? Math.round((count * 100) / total) : 0;
  const Icon = selected ? CheckCircle2 : Circle;
  return (
    <Button
      className="poll-choice"
      type="button"
      variant="ghost"
      aria-pressed={selected}
      disabled={disabled}
      onClick={vote}>
      <Icon aria-hidden="true" size={17} />
      <span className="poll-option-label">{label}</span>
      <span className="poll-count">
        {count} · {percent}%
      </span>
      <span aria-hidden="true" className="poll-bar">
        <span style={{ width: `${percent}%` }} />
      </span>
    </Button>
  );
};

export const PollBubble = ({ message, groupId, ownId, disabled }: Props) => {
  const dispatch = useDispatch();
  const poll = message.sondaggio;
  if (!poll) return null;
  const votes = Object.values(poll.voti);
  const counts = poll.opzioni.map(() => 0);
  for (const voto of votes) counts[voto.scelta]++;
  const selected = ownId && poll.voti[ownId]?.scelta;
  const vote = (scelta: number) => {
    if (disabled || !ownId || selected === scelta) return;
    dispatch(votoRichiesto({ groupId, messageId: message.id, scelta }));
  };

  return (
    <section className="poll-bubble" aria-label="Sondaggio">
      <strong>{message.testo}</strong>
      <div role="group" aria-label={message.testo}>
        {poll.opzioni.map((label, index) => (
          <PollChoice
            key={label}
            label={label}
            index={index}
            count={counts[index]}
            total={votes.length}
            selected={selected === index}
            disabled={disabled || !ownId}
            onVote={vote}
          />
        ))}
      </div>
      <div className="poll-total" aria-live="polite">
        <ChartNoAxesColumn size={15} aria-hidden="true" />
        <span>
          {votes.length} {votes.length === 1 ? 'voto' : 'voti'}
        </span>
        {selected !== undefined && !disabled && <span>Puoi cambiare voto</span>}
      </div>
    </section>
  );
};
