import {
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
  type ReactElement,
} from 'react';
import { useAzioniGruppi } from '../../application/hooks/useGruppi';
import { useSelector } from '../../application/store/hooks';
import { selectContatti } from '../../application/store/selectors';
import {
  MAX_GROUP_NAME_LENGTH,
  MAX_GROUP_PENDING_INVITES,
  parseNomeGruppo,
} from '../../domain/gruppi';
import {
  haNicknameLocale,
  nomeVisualizzatoContatto,
  type Contatto,
} from '../../domain/relazioni';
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
  const displayName = nomeVisualizzatoContatto(contatto);
  const isRenamed = haNicknameLocale(contatto);
  const handleChange = (nextChecked: boolean) =>
    onToggle(contatto.tacitusId, nextChecked);
  return (
    <CheckboxField
      privateLabel
      label={
        isRenamed
          ? `${displayName} (originale: ${contatto.nickname})`
          : displayName
      }
      checked={checked}
      disabled={disabled}
      onCheckedChange={handleChange}
    />
  );
};

type CreateGroupDialogProps = {
  open: boolean;
  onClose: () => void;
  trigger?: ReactElement;
};

const CreateGroupDialogBody = ({
  open,
  onClose,
  trigger,
}: CreateGroupDialogProps) => {
  const { creaGruppo } = useAzioniGruppi();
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
          'Seleziona almeno un contatto in rubrica per creare un gruppo.',
        );
      }
      if (selected.length > MAX_GROUP_PENDING_INVITES) {
        throw new Error(
          `Puoi invitare al massimo ${MAX_GROUP_PENDING_INVITES} contatti per gruppo.`,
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
          : 'Creazione del gruppo non riuscita.',
      );
    }
  };

  return (
    <Modal
      open={open}
      onOpenChange={changeOpen}
      trigger={trigger}
      title="Crea gruppo"
      description="Scegli un nome e almeno un contatto da invitare."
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
            Crea gruppo
          </Button>
        </div>
      }>
      <form id="create-group-form" onSubmit={submit} noValidate>
        <label className="field-label">
          Nome del gruppo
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
            Aggiungi prima almeno un contatto per creare un gruppo.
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

const CreateGroupDialog = (props: CreateGroupDialogProps) => {
  const handleClosedOpenChange = (nextOpen: boolean) => {
    if (!nextOpen) props.onClose();
  };

  if (!props.open) {
    if (!props.trigger) return null;
    return (
      <Modal
        open={false}
        onOpenChange={handleClosedOpenChange}
        trigger={props.trigger}
        title="Crea gruppo">
        {null}
      </Modal>
    );
  }
  return <CreateGroupDialogBody {...props} />;
};

export default CreateGroupDialog;
