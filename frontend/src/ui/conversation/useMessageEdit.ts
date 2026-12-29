import type { KeyboardEvent } from 'react';
import {
  useDispatch,
  useSelector,
  useStore,
} from '../../application/store/hooks';
import { modificaIniziata } from '../../application/store/modificaSlice';
import type { EditTarget } from '../../application/store/modifiche';
import { isEditableMessage, type Messaggio } from '../../domain/messaggi';

const stessoDestinatario = (a: EditTarget, b: EditTarget): boolean => {
  switch (a.scope) {
    case 'salvati':
      return b.scope === 'salvati';
    case 'gruppo':
      return b.scope === 'gruppo' && b.groupId === a.groupId;
    case 'contatto':
      return b.scope === 'contatto' && b.tacitusId === a.tacitusId;
  }
};

export const useStartMessageEdit = (target: EditTarget | undefined) => {
  const dispatch = useDispatch();
  return (message: Messaggio) => {
    if (!target || !isEditableMessage(message)) return;
    dispatch(
      modificaIniziata({
        target,
        messageId: message.id,
        originale: message.testo,
        testo: message.testo,
      }),
    );
  };
};

export const useMessageEdit = (
  target: EditTarget | undefined,
  disabled: boolean,
) => {
  const store = useStore();
  const start = useStartMessageEdit(target);
  const current = useSelector(state =>
    target &&
    state.modifica &&
    stessoDestinatario(target, state.modifica.target)
      ? state.modifica
      : null,
  );

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): boolean => {
    if (
      disabled ||
      !target ||
      current ||
      event.key !== 'ArrowUp' ||
      event.currentTarget.value ||
      event.shiftKey ||
      event.altKey ||
      event.metaKey ||
      event.ctrlKey ||
      event.nativeEvent.isComposing ||
      event.defaultPrevented
    )
      return false;

    // Only read history on this shortcut. Opening the composer or typing
    // must not scan or subscribe to all the messages.
    const state = store.getState();
    const chat =
      target.scope === 'salvati'
        ? state.messaggiSalvati.dati
        : target.scope === 'gruppo'
          ? state.gruppi.perGruppo[target.groupId]
          : state.conversazioni.perContatto[target.tacitusId];
    const last = chat?.messaggi.findLast(isEditableMessage);
    if (!last) return false;
    event.preventDefault();
    start(last);
    return true;
  };

  return { current, onKeyDown };
};
