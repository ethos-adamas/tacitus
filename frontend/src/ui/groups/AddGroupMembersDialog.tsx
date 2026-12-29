import { useId, useMemo, useRef, useState, type FormEvent } from 'react';
import { MAX_GROUP_PENDING_INVITES } from '../../domain/gruppi';
import {
  haNicknameLocale,
  nomeVisualizzatoContatto,
  type Contatto,
} from '../../domain/relazioni';
import type { TacitusId } from '../../domain/tacitusId';
import { Button } from '../kit/Button';
import { CheckboxField } from '../kit/Fields';
import { Modal } from '../kit/Modal';

type ContactOptionRowProps = {
  contatto: Contatto;
  checked: boolean;
  disabled: boolean;
  onToggle: (tacitusId: TacitusId, checked: boolean) => void;
};

const ContactOptionRow = ({
  checked,
  contatto,
  disabled,
  onToggle,
}: ContactOptionRowProps) => {
  const displayName = nomeVisualizzatoContatto(contatto);
  const isRenamed = haNicknameLocale(contatto);
  const handleCheckedChange = (nextChecked: boolean) =>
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
      onCheckedChange={handleCheckedChange}
    />
  );
};

export type AddGroupMembersDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCloseAutoFocus?: (event: Event) => void;
  eligibleContacts: readonly Contatto[];
  pendingInvitesCount: number;
  onInvite: (targetId: TacitusId) => Promise<boolean | void>;
};

const AddGroupMembersDialogBody = ({
  eligibleContacts,
  onCloseAutoFocus,
  onInvite,
  onOpenChange,
  open,
  pendingInvitesCount,
}: AddGroupMembersDialogProps) => {
  const formId = useId();
  const [selectedMap, setSelectedMap] = useState<
    Partial<Record<TacitusId, boolean>>
  >({});
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string>();
  const submittingRef = useRef(false);

  const remainingSlots = Math.max(
    0,
    MAX_GROUP_PENDING_INVITES - pendingInvitesCount,
  );

  const effectiveSelectedIds = useMemo(
    () =>
      eligibleContacts
        .map(contatto => contatto.tacitusId)
        .filter(id => selectedMap[id] === true)
        .slice(0, remainingSlots),
    [eligibleContacts, remainingSlots, selectedMap],
  );

  const effectiveSelectedSet = useMemo(
    () => new Set(effectiveSelectedIds),
    [effectiveSelectedIds],
  );

  const limitReached = effectiveSelectedIds.length >= remainingSlots;

  const handleToggleContact = (tacitusId: TacitusId, checked: boolean) => {
    if (submittingRef.current) return;
    const nextMap: Partial<Record<TacitusId, boolean>> = {};
    for (const id of effectiveSelectedIds) {
      nextMap[id] = true;
    }
    if (checked) {
      if (
        !nextMap[tacitusId] &&
        effectiveSelectedIds.length >= remainingSlots
      ) {
        return;
      }
      nextMap[tacitusId] = true;
    } else {
      delete nextMap[tacitusId];
    }
    setSelectedMap(nextMap);
    if (submitError) {
      setSubmitError(undefined);
    }
  };

  const closeDialog = () => {
    setSelectedMap({});
    setSubmitError(undefined);
    onOpenChange(false);
  };

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen && !submittingRef.current) {
      closeDialog();
    }
  };

  const handleCancel = () => {
    if (!submittingRef.current) {
      closeDialog();
    }
  };

  const submitDisabled =
    remainingSlots <= 0 ||
    effectiveSelectedIds.length === 0 ||
    effectiveSelectedIds.length > remainingSlots ||
    submitting;

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submittingRef.current || submitDisabled) return;

    submittingRef.current = true;
    setSubmitting(true);
    setSubmitError(undefined);

    const failedMap: Partial<Record<TacitusId, boolean>> = {};
    let firstErrorMessage: string | undefined;

    for (const id of effectiveSelectedIds) {
      try {
        const result = await onInvite(id);
        if (result === false) {
          failedMap[id] = true;
          if (!firstErrorMessage) {
            firstErrorMessage =
              'Invio di uno o più inviti non riuscito. Riprova.';
          }
        }
      } catch (reason) {
        failedMap[id] = true;
        if (!firstErrorMessage) {
          firstErrorMessage =
            reason instanceof Error
              ? reason.message
              : 'Invio invito non riuscito.';
        }
      }
    }

    submittingRef.current = false;
    setSubmitting(false);

    if (firstErrorMessage) {
      setSelectedMap(failedMap);
      setSubmitError(firstErrorMessage);
      return;
    }

    closeDialog();
  };

  const submitLabel =
    effectiveSelectedIds.length > 0
      ? `Invita (${effectiveSelectedIds.length})`
      : 'Invita selezionati';

  return (
    <Modal
      open={open}
      onOpenChange={handleOpenChange}
      onCloseAutoFocus={onCloseAutoFocus}
      priority="high"
      closeDisabled={submitting}
      title="Aggiungi membri"
      description="Seleziona uno o più contatti dalla rubrica da invitare nel gruppo."
      footer={
        <div className="dialog-actions">
          <Button type="button" onClick={handleCancel} disabled={submitting}>
            Annulla
          </Button>
          <Button
            type="submit"
            form={formId}
            variant="primary"
            disabled={submitDisabled}>
            {submitLabel}
          </Button>
        </div>
      }>
      <form
        id={formId}
        className="add-group-members-form"
        onSubmit={handleSubmit}
        noValidate>
        {eligibleContacts.length === 0 ? (
          <p className="contact-settings-description">
            Nessun altro contatto disponibile da invitare.
          </p>
        ) : remainingSlots === 0 ? (
          <p className="contact-settings-description">
            Hai raggiunto il limite di inviti in attesa per questo gruppo.
          </p>
        ) : (
          <>
            <fieldset className="group-member-picker">
              <legend className="field-legend">Contatti disponibili</legend>
              {eligibleContacts.map(contatto => {
                const checked = effectiveSelectedSet.has(contatto.tacitusId);
                return (
                  <ContactOptionRow
                    key={contatto.tacitusId}
                    contatto={contatto}
                    checked={checked}
                    disabled={submitting || (!checked && limitReached)}
                    onToggle={handleToggleContact}
                  />
                );
              })}
            </fieldset>
            {remainingSlots < eligibleContacts.length && (
              <p className="settings-help">
                Puoi invitare ancora al massimo {remainingSlots}{' '}
                {remainingSlots === 1 ? 'contatto' : 'contatti'}.
              </p>
            )}
          </>
        )}
        {submitError && <p role="alert">{submitError}</p>}
      </form>
    </Modal>
  );
};

export const AddGroupMembersDialog = (props: AddGroupMembersDialogProps) => {
  if (!props.open) return null;
  return <AddGroupMembersDialogBody {...props} />;
};

export default AddGroupMembersDialog;
