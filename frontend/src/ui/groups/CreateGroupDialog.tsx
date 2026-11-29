import {
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
  type ReactElement,
} from 'react';
import { useGruppi } from '../../application/hooks/useGruppi';
import { useSelector } from '../../application/store/hooks';
import { selectContatti } from '../../application/store/selectors';
import {
  MAX_GROUP_NAME_LENGTH,
  MAX_GROUP_PENDING_INVITES,
  parseNomeGruppo,
} from '../../domain/gruppi';
import type { Contatto } from '../../domain/relazioni';
import type { TacitusId } from '../../domain/tacitusId';
import { Button } from '../kit/Button';
import { CheckboxField, TextInput } from '../kit/Fields';
import { Modal } from '../kit/Modal';

type ContactCheckboxRowProps = {
  contatto: Contatto;
  checked: boolean;
  disabled: boolean;
  onToggle: (tacitusId: TacitusId, checked: boolean) => void;
};

const ContactCheckboxRow = ({
  checked,
  contatto,
  disabled,
  onToggle,
}: ContactCheckboxRowProps) => {
  const handleChange = (nextChecked: boolean) =>
    onToggle(contatto.tacitusId, nextChecked);
  return (
    <CheckboxField
      label={contatto.nickname}
      checked={checked}
      disabled={disabled}
      onCheckedChange={handleChange}
    />
  );
};

type CreateGroupDialogProps = {
  open: boolean;
  onClose: () => void;
  trigger: ReactElement;
};

const CreateGroupDialog = ({
  open,
  onClose,
  trigger,
}: CreateGroupDialogProps) => {
  const { creaGruppo } = useGruppi();
  const contatti = useSelector(selectContatti);
  const [nomeInserito, setNomeInserito] = useState('');
  const [selectedIds, setSelectedIds] = useState<
    Partial<Record<TacitusId, boolean>>
  >({});
  const [submitError, setSubmitError] = useState<string>();
  const [pending, setPending] = useState(false);
  const pendingRef = useRef(false);

  const selectedCount = contatti.filter(
    contatto => selectedIds[contatto.tacitusId] === true,
  ).length;

  const changeNome = (event: ChangeEvent<HTMLInputElement>) => {
    setNomeInserito(event.target.value);
    if (submitError) setSubmitError(undefined);
  };

  const toggleContatto = (tacitusId: TacitusId, checked: boolean) => {
    setSelectedIds(current => ({ ...current, [tacitusId]: checked }));
    if (submitError) setSubmitError(undefined);
  };

  const close = () => {
    setNomeInserito('');
    setSelectedIds({});
    setSubmitError(undefined);
    onClose();
  };

  const changeOpen = (nextOpen: boolean) => {
    if (!nextOpen && !pendingRef.current) close();
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (pendingRef.current || contatti.length === 0) return;
    try {
      const nome = parseNomeGruppo(nomeInserito);
      const selected = contatti
        .map(contatto => contatto.tacitusId)
        .filter(id => selectedIds[id] === true);
      if (selected.length === 0) {
        throw new Error(
          'Seleziona almeno un Contatto in rubrica per creare un Gruppo.',
        );
      }
      if (selected.length > MAX_GROUP_PENDING_INVITES) {
        throw new Error(
          `Puoi invitare al massimo ${MAX_GROUP_PENDING_INVITES} Contatti per Gruppo.`,
        );
      }
      pendingRef.current = true;
      setPending(true);
      setSubmitError(undefined);
      await creaGruppo(nome, selected);
      pendingRef.current = false;
      setPending(false);
      close();
    } catch (reason) {
      pendingRef.current = false;
      setPending(false);
      setSubmitError(
        reason instanceof Error
          ? reason.message
          : 'Creazione del Gruppo non riuscita.',
      );
    }
  };

  return (
    <Modal
      open={open}
      onOpenChange={changeOpen}
      trigger={trigger}
      title="Crea Gruppo"
      description="Scegli un nome (3–32 caratteri) e almeno un Contatto dalla rubrica. I messaggi sono solo testuali e cifrati tra i membri online."
      footer={
        <div className="dialog-actions">
          <Button type="button" onClick={close} disabled={pending}>
            Annulla
          </Button>
          <Button
            type="submit"
            form="create-group-form"
            variant="primary"
            disabled={contatti.length === 0 || pending}>
            Crea Gruppo
          </Button>
        </div>
      }>
      <form id="create-group-form" onSubmit={submit} noValidate>
        <label className="field-label">
          Nome del Gruppo
          <TextInput
            value={nomeInserito}
            onChange={changeNome}
            maxLength={MAX_GROUP_NAME_LENGTH}
            placeholder="Es. Studio Olivetti"
            disabled={contatti.length === 0 || pending}
            required
            autoFocus
          />
        </label>
        {contatti.length === 0 ? (
          <p className="contact-settings-description">
            Aggiungi prima almeno un Contatto per creare un Gruppo.
          </p>
        ) : (
          <fieldset className="group-member-picker">
            <legend className="field-legend">Contatti da invitare</legend>
            {contatti.map(contatto => {
              const checked = selectedIds[contatto.tacitusId] === true;
              const limitReached =
                !checked && selectedCount >= MAX_GROUP_PENDING_INVITES;
              return (
                <ContactCheckboxRow
                  key={contatto.tacitusId}
                  contatto={contatto}
                  checked={checked}
                  disabled={pending || limitReached}
                  onToggle={toggleContatto}
                />
              );
            })}
          </fieldset>
        )}
        {submitError && <p role="alert">{submitError}</p>}
      </form>
    </Modal>
  );
};

export default CreateGroupDialog;
