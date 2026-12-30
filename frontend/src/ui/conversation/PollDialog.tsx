import { useId, useState, type ChangeEvent, type FormEvent } from 'react';
import { Plus, X } from 'lucide-react';
import { useDispatch } from '../../application/store/hooks';
import { sondaggioRichiesto } from '../../application/store/modifiche';
import type { GroupId } from '../../domain/gruppi';
import {
  MAX_POLL_OPTION,
  MAX_POLL_OPTIONS,
  MAX_POLL_QUESTION,
  parseSondaggio,
} from '../../domain/sondaggi';
import { Button } from '../kit/Button';
import { CheckboxField, TextInput } from '../kit/Fields';
import { Modal } from '../kit/Modal';

type Props = {
  groupId: GroupId;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCloseAutoFocus?: (event: Event) => void;
};

type OptionProps = {
  index: number;
  text: string;
  removable: boolean;
  onChange: (index: number, value: string) => void;
  onRemove: (index: number) => void;
};

const OptionInput = ({
  index,
  text,
  removable,
  onChange,
  onRemove,
}: OptionProps) => {
  const change = (event: ChangeEvent<HTMLInputElement>) =>
    onChange(index, event.target.value);
  const remove = () => onRemove(index);
  const label = `Opzione ${index + 1}`;
  return (
    <div className="poll-input">
      <TextInput
        value={text}
        aria-label={label}
        placeholder={label}
        maxLength={MAX_POLL_OPTION}
        onChange={change}
        required
      />
      {removable && (
        <Button
          type="button"
          className="icon-button"
          variant="ghost"
          aria-label={`Rimuovi opzione ${index + 1}`}
          onClick={remove}>
          <X size={18} aria-hidden="true" />
        </Button>
      )}
    </div>
  );
};

const PollForm = ({ groupId, open, onOpenChange, onCloseAutoFocus }: Props) => {
  const dispatch = useDispatch();
  const id = useId();
  const [question, setQuestion] = useState('');
  const [options, setOptions] = useState(['', '']);
  const [multiple, setMultiple] = useState(false);
  const poll = parseSondaggio(question, options, multiple);
  const duplicate =
    !poll && question.trim() && options.every(option => option.trim());
  const close = () => onOpenChange(false);
  const changeQuestion = (event: ChangeEvent<HTMLInputElement>) =>
    setQuestion(event.target.value);
  const add = () => setOptions([...options, '']);
  const change = (index: number, value: string) =>
    setOptions(options.map((text, i) => (i === index ? value : text)));
  const remove = (index: number) =>
    setOptions(options.filter((_, i) => i !== index));
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!poll) return;
    dispatch(sondaggioRichiesto({ groupId, ...poll }));
    close();
  };

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      onCloseAutoFocus={onCloseAutoFocus}
      title="Crea sondaggio"
      description="I membri del gruppo possono vedere chi ha scelto ogni risposta."
      footer={
        <div className="dialog-actions">
          <Button type="button" onClick={close}>
            Annulla
          </Button>
          <Button type="submit" form={id} variant="primary" disabled={!poll}>
            Invia sondaggio
          </Button>
        </div>
      }>
      <form id={id} className="poll-form" onSubmit={submit}>
        <label className="field-label">
          Domanda
          <TextInput
            value={question}
            onChange={changeQuestion}
            placeholder="Es. Quando ci vediamo?"
            maxLength={MAX_POLL_QUESTION}
            required
            autoFocus
          />
        </label>
        <fieldset>
          <legend className="field-legend">Risposte</legend>
          {options.map((text, index) => (
            <OptionInput
              key={index}
              index={index}
              text={text}
              removable={options.length > 2}
              onChange={change}
              onRemove={remove}
            />
          ))}
          {options.length < MAX_POLL_OPTIONS && (
            <Button type="button" variant="ghost" onClick={add}>
              <Plus size={16} aria-hidden="true" />
              Aggiungi opzione
            </Button>
          )}
          {duplicate && (
            <span role="alert">Inserisci risposte diverse tra loro.</span>
          )}
        </fieldset>
        <CheckboxField
          label="Consenti più risposte"
          checked={multiple}
          onCheckedChange={setMultiple}
        />
      </form>
    </Modal>
  );
};

export const PollDialog = (props: Props) =>
  props.open ? <PollForm key={props.groupId} {...props} /> : null;
