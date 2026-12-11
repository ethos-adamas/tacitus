import {
  useState,
  type ChangeEvent,
  type FormEvent,
  type ReactElement,
} from 'react';
import { useRelazioni } from '../../application/hooks/useRelazioni';
import { erroreMostrato } from '../../application/store/feedbackSlice';
import { useDispatch } from '../../application/store/hooks';
import { Button } from '../kit/Button';
import { TextInput } from '../kit/Fields';
import { Modal } from '../kit/Modal';

type AddContactDialogProps = {
  open: boolean;
  onClose: () => void;
  trigger?: ReactElement;
  initialTacitusId?: string;
};

const AddContactDialogBody = ({
  initialTacitusId,
  onClose,
  open,
  trigger,
}: AddContactDialogProps) => {
  const dispatch = useDispatch();
  const { creaIntento } = useRelazioni();
  const [tacitusIdInserito, setTacitusIdInserito] = useState(
    initialTacitusId ?? '',
  );
  const [submitError, setSubmitError] = useState<string>();
  const [submitting, setSubmitting] = useState(false);

  const changeTacitusId = (event: ChangeEvent<HTMLInputElement>) => {
    setTacitusIdInserito(event.target.value);
  };

  const close = () => {
    setTacitusIdInserito('');
    setSubmitError(undefined);
    onClose();
  };

  const changeOpen = (nextOpen: boolean) => {
    if (!nextOpen) close();
  };

  const submitContact = async () => {
    if (submitting) return;
    setSubmitting(true);
    setSubmitError(undefined);
    try {
      await creaIntento(tacitusIdInserito);
      close();
    } catch (reason) {
      const message =
        reason instanceof Error ? reason.message : 'Tacitus ID non valido.';
      setSubmitError(message);
      dispatch(erroreMostrato(message));
    } finally {
      setSubmitting(false);
    }
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    void submitContact();
  };

  return (
    <Modal
      open={open}
      onOpenChange={changeOpen}
      trigger={trigger}
      title="Aggiungi contatto"
      description="Inserisci un Tacitus ID o incolla un link di contatto."
      footer={
        <div className="dialog-actions">
          <Button type="button" onClick={close}>
            Annulla
          </Button>
          <Button
            type="submit"
            form="add-contact-form"
            variant="primary"
            disabled={submitting}>
            Aggiungi
          </Button>
        </div>
      }>
      <form id="add-contact-form" onSubmit={submit}>
        <label className="field-label">
          Tacitus ID
          <TextInput
            value={tacitusIdInserito}
            onChange={changeTacitusId}
            placeholder="00000-00000-00000-00000-000000 o link"
            required
            autoFocus
          />
        </label>
        {submitError && <p role="alert">{submitError}</p>}
      </form>
    </Modal>
  );
};

const AddContactDialog = (props: AddContactDialogProps) => {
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
        title="Aggiungi contatto">
        {null}
      </Modal>
    );
  }
  return <AddContactDialogBody {...props} />;
};

export default AddContactDialog;
