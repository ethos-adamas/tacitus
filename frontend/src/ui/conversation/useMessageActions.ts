import { useCallback, useState } from 'react';
import { scaricaAllegati } from '../../application/media/downloadSelection';
import {
  inoltraMessaggi,
  testoSelezione,
  type ChatTarget,
} from '../../application/messaging/inoltro';
import {
  avvisoMostrato,
  erroreMostrato,
} from '../../application/store/feedbackSlice';
import { useDispatch, useStore } from '../../application/store/hooks';
import type { Messaggio } from '../../domain/messaggi';
import type { TacitusId } from '../../domain/tacitusId';
import type { GroupId } from '../../domain/gruppi';
import type { SearchChatKind } from '../../infrastructure/search/messageSearchIndex';
import { useStartMessageEdit } from './useMessageEdit';

type Options = {
  scopeId: TacitusId | GroupId;
  kind: SearchChatKind;
  ownId?: TacitusId;
  messages: readonly Messaggio[];
  disabled: boolean;
};
export const useMessageActions = ({
  scopeId,
  kind,
  ownId,
  messages,
  disabled,
}: Options) => {
  const dispatch = useDispatch();
  const store = useStore();
  const source: ChatTarget =
    kind === 'gruppo'
      ? { tipo: kind, id: scopeId as GroupId }
      : { tipo: kind, id: scopeId as TacitusId };
  const target =
    source.tipo === 'gruppo'
      ? { scope: source.tipo, groupId: source.id }
      : source.tipo === 'contatto'
        ? { scope: source.tipo, tacitusId: source.id }
        : { scope: source.tipo };
  const edit = useStartMessageEdit(target);
  const [selected, setSelected] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [forward, setForward] = useState<readonly Messaggio[]>();
  const [organizing, setOrganizing] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [scope, setScope] = useState(scopeId);
  if (scope !== scopeId) {
    setScope(scopeId);
    setSelected(new Set());
    setForward(undefined);
    setOrganizing(undefined);
  }
  const toggle = useCallback((id: string) => {
    setSelected(old => {
      const next = new Set(old);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }, []);
  const cancel = () => {
    setSelected(new Set());
    setForward(undefined);
  };
  const perform = async (task: () => Promise<unknown>, done?: string) => {
    if (busy) return;
    setBusy(true);
    try {
      await task();
      cancel();
      if (done) dispatch(avvisoMostrato(done));
    } catch (error) {
      dispatch(
        erroreMostrato(
          error instanceof Error && error.name === 'Error'
            ? error.message
            : 'Operazione non riuscita.',
        ),
      );
    } finally {
      setBusy(false);
    }
  };
  const send = (items: readonly Messaggio[], dest: ChatTarget) => {
    const active = () => {
      const state = store.getState();
      return (
        state.identitaLocale.stato === 'pronta' &&
        state.identitaLocale.identita.tacitusId === ownId
      );
    };
    return perform(
      async () => {
        const accepted = new Set<string>();
        try {
          await inoltraMessaggi(source, dest, items, dispatch, active, id =>
            accepted.add(id),
          );
        } catch (reason) {
          if (accepted.size && active()) {
            setSelected(
              previous =>
                new Set([...previous].filter(id => !accepted.has(id))),
            );
            setForward(previous => previous?.filter(m => !accepted.has(m.id)));
          }
          throw reason;
        }
      },
      dest.tipo === 'salvati' ? 'Aggiunto ai Messaggi salvati.' : undefined,
    );
  };
  const forItems = (items: readonly Messaggio[]) => ({
    copy: () =>
      perform(
        () => navigator.clipboard.writeText(testoSelezione(items)),
        'Testo copiato.',
      ),
    forward: () => setForward(items),
    save:
      ownId && kind !== 'salvati'
        ? () => send(items, { tipo: 'salvati', id: ownId })
        : undefined,
    download: items.some(m => m.file || m.album || m.vocale)
      ? () => perform(() => scaricaAllegati(source, items))
      : undefined,
  });
  return {
    selected,
    toggle,
    busy,
    forward,
    organizing,
    organize: setOrganizing,
    cancel,
    menu: (message: Messaggio) => ({
      ...forItems([message]),
      select: () => toggle(message.id),
      organize:
        kind === 'salvati' ? () => setOrganizing(message.id) : undefined,
      edit: disabled ? undefined : () => edit(message),
    }),
    batch: selected.size
      ? forItems(messages.filter(m => selected.has(m.id)))
      : undefined,
    dismissForward: () => setForward(undefined),
    sendForward: (dest: ChatTarget) => {
      if (forward) void send(forward, dest);
    },
  };
};
export type MessageActions = ReturnType<typeof useMessageActions>;
