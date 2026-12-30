import { useId, useState } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  Circle,
  Square,
  SquareCheck,
} from 'lucide-react';
import { useDispatch } from '../../application/store/hooks';
import { votoRichiesto } from '../../application/store/modifiche';
import type { GroupId, MessaggioGruppo } from '../../domain/gruppi';
import { scelteDelVoto } from '../../domain/sondaggi';
import type { TacitusId } from '../../domain/tacitusId';
import { contactField } from '../contacts/contactField';
import { ProfilePhoto } from '../identity/ProfilePhoto';
import { Button } from '../kit/Button';

type Props = {
  message: MessaggioGruppo;
  groupId: GroupId;
  ownId?: TacitusId;
  disabled: boolean;
  resolveVoterName?: (id: TacitusId) => string;
};

type ChoiceProps = {
  label: string;
  index: number;
  count: number;
  total: number;
  selected: boolean;
  multiple: boolean;
  disabled: boolean;
  onVote: (index: number) => void;
};

const PollChoice = ({
  label,
  index,
  count,
  total,
  selected,
  multiple,
  disabled,
  onVote,
}: ChoiceProps) => {
  const vote = () => onVote(index);
  const fraction = total ? count / total : 0;
  const percent = Math.round(fraction * 100);
  const Icon = multiple
    ? selected
      ? SquareCheck
      : Square
    : selected
      ? CheckCircle2
      : Circle;
  return (
    <Button
      className="poll-choice"
      type="button"
      variant="ghost"
      aria-pressed={selected}
      aria-description={`${count} ${count === 1 ? 'voto' : 'voti'}, ${percent}% dei votanti`}
      disabled={disabled}
      onClick={vote}>
      <Icon aria-hidden="true" size={18} />
      <span className="poll-option-label">{label}</span>
      <span className="poll-count" aria-hidden="true">
        {count} · {percent}%
      </span>
      <span aria-hidden="true" className="poll-bar">
        <span style={{ transform: `scaleX(${fraction})` }} />
      </span>
    </Button>
  );
};

const Voter = ({ id, name }: { id: TacitusId; name: string }) => (
  <li data-private>
    <span className="avatar" data-field={contactField(id)} aria-hidden="true">
      <ProfilePhoto tacitusId={id} name={name} />
    </span>
    <span>{name}</span>
  </li>
);

export const PollBubble = ({
  message,
  groupId,
  ownId,
  disabled,
  resolveVoterName,
}: Props) => {
  const dispatch = useDispatch();
  const instructionsId = useId();
  const resultsId = useId();
  const [expanded, setExpanded] = useState(false);
  const poll = message.sondaggio;
  if (!poll) return null;
  const voters = Object.keys(poll.voti) as TacitusId[];
  const byOption = poll.opzioni.map((): TacitusId[] => []);
  for (const id of voters) {
    for (const index of scelteDelVoto(poll.voti[id])) byOption[index].push(id);
  }
  const total = voters.length;
  const totalLabel = poll.multipla
    ? total === 1
      ? 'votante'
      : 'votanti'
    : total === 1
      ? 'voto'
      : 'voti';
  const selected = ownId && poll.voti[ownId];
  const choices = selected ? scelteDelVoto(selected) : [];
  const vote = (scelta: number) => {
    if (disabled || !ownId || (!poll.multipla && selected?.scelta === scelta))
      return;
    dispatch(votoRichiesto({ groupId, messageId: message.id, scelta }));
  };
  const toggleResults = () => setExpanded(open => !open);
  const showResults = expanded && total > 0;
  const voterName = (id: TacitusId) =>
    id === ownId ? 'Tu' : (resolveVoterName?.(id) ?? 'Membro');

  return (
    <section className="poll-bubble" aria-label="Sondaggio">
      <strong>{message.testo}</strong>
      <span id={instructionsId} className="poll-instructions">
        {poll.multipla ? 'Puoi scegliere più risposte.' : 'Una sola risposta.'}{' '}
        I membri del gruppo vedono il tuo voto.
      </span>
      <div
        role="group"
        aria-label={message.testo}
        aria-describedby={instructionsId}>
        {poll.opzioni.map((label, index) => (
          <PollChoice
            key={label}
            label={label}
            index={index}
            count={byOption[index].length}
            total={total}
            multiple={!!poll.multipla}
            selected={choices.includes(index)}
            disabled={disabled || !ownId}
            onVote={vote}
          />
        ))}
      </div>
      <div className="poll-total">
        <span aria-live="polite" aria-atomic="true">
          {total} {totalLabel}
        </span>
        <Button
          className="poll-details"
          variant="ghost"
          aria-expanded={showResults}
          aria-controls={resultsId}
          disabled={!total}
          onClick={toggleResults}>
          Chi ha votato
          <ChevronDown size={16} aria-hidden="true" />
        </Button>
      </div>
      <div id={resultsId} className="poll-voters" hidden={!showResults}>
        {showResults &&
          poll.opzioni.map(
            (label, index) =>
              byOption[index].length > 0 && (
                <div key={label}>
                  <strong>{label}</strong>
                  <ul aria-label={label}>
                    {byOption[index].map(id => (
                      <Voter key={id} id={id} name={voterName(id)} />
                    ))}
                  </ul>
                </div>
              ),
          )}
      </div>
    </section>
  );
};
