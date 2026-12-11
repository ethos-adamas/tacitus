import { type CSSProperties, useCallback, useMemo, useRef } from 'react';
import { conversazioneSelezionata } from '../../application/store/conversazioniSlice';
import {
  gruppoSelezionato,
  messaggiSalvatiSelezionati,
} from '../../application/store/eventi';
import { useGestioneIdentitaLocale } from '../../application/hooks/useIdentitaLocale';
import {
  useDispatch,
  useSelector,
  useStore,
} from '../../application/store/hooks';
import Conversation from '../conversation/Conversation';
import SavedMessagesConversation from '../conversation/SavedMessagesConversation';
import ConversationList from '../contacts/ConversationList';
import Feedback from '../feedback/Feedback';
import GroupConversation from '../groups/GroupConversation';
import { usePhotoDropProtection } from '../kit/photoDropHelpers';
import AppHeader from './AppHeader';
import { useAutoLockTimer } from './useAutoLockTimer';
import {
  useMobileSwipeNavigation,
  type MobileChatScope,
} from './useMobileSwipeNavigation';
import { useSidebarResizer } from './useSidebarResizer';
import { useVisualViewportLayout } from './useVisualViewportLayout';

const AuthenticatedApplication = () => {
  usePhotoDropProtection();
  const dispatch = useDispatch();
  const store = useStore();
  const { blocca } = useGestioneIdentitaLocale();
  const autoLockMinutes = useSelector(state =>
    state.identitaLocale.stato === 'pronta' &&
    state.identitaLocale.appLockAttivo
      ? state.identitaLocale.autoLockMinutes
      : 0,
  );
  const shellRef = useRef<HTMLElement | null>(null);

  useAutoLockTimer(autoLockMinutes, blocca);
  const viewportWidth = useVisualViewportLayout();
  const resizer = useSidebarResizer({ shellRef, viewportWidth });

  const activeConversationId = useSelector(
    state => state.conversazioni.idConversazioneAttiva,
  );
  const activeGroupId = useSelector(state =>
    state.gruppi.idGruppoAttivo !== undefined &&
    state.gruppi.perGruppo[state.gruppi.idGruppoAttivo] !== undefined
      ? state.gruppi.idGruppoAttivo
      : undefined,
  );
  const savedMessagesOpen = useSelector(state => state.messaggiSalvati.aperta);
  const activeConversationOpen = activeConversationId !== undefined;
  const activeGroupOpen = activeGroupId !== undefined;
  const conversationOpen =
    activeConversationOpen || activeGroupOpen || savedMessagesOpen;
  const activeScope = useMemo<MobileChatScope | undefined>(() => {
    if (savedMessagesOpen) return { kind: 'salvati' };
    if (activeGroupId) return { kind: 'gruppo', id: activeGroupId };
    if (activeConversationId)
      return { kind: 'contatto', id: activeConversationId };
    return undefined;
  }, [activeConversationId, activeGroupId, savedMessagesOpen]);

  const handleCloseActiveChat = useCallback(() => {
    if (savedMessagesOpen) {
      dispatch(messaggiSalvatiSelezionati(false));
    } else if (activeGroupOpen) {
      dispatch(gruppoSelezionato(undefined));
    } else if (activeConversationOpen) {
      dispatch(conversazioneSelezionata(undefined));
    }
  }, [activeConversationOpen, activeGroupOpen, dispatch, savedMessagesOpen]);

  const handleReopenChat = useCallback(
    (scope: MobileChatScope) => {
      if (scope.kind === 'salvati') {
        dispatch(messaggiSalvatiSelezionati(true));
        return;
      }
      const state = store.getState();
      if (scope.kind === 'gruppo') {
        if (state.gruppi.perGruppo[scope.id]) {
          dispatch(gruppoSelezionato(scope.id));
        }
        return;
      }
      if (state.conversazioni.perContatto[scope.id]) {
        dispatch(conversazioneSelezionata(scope.id));
      }
    },
    [dispatch, store],
  );

  const {
    handleTouchCancel,
    handleTouchEnd,
    handleTouchMove,
    handleTouchStart,
  } = useMobileSwipeNavigation({
    activeScope,
    targetRef: shellRef,
    onClose: handleCloseActiveChat,
    onReopen: handleReopenChat,
  });

  const contactsCollapsed = useSelector(
    state => state.navigazione.contattiRidotti,
  );

  const shellStyle = {
    '--sidebar-width': `${resizer.effectiveSidebarWidth}px`,
  } as CSSProperties;

  return (
    <main
      ref={shellRef}
      className={`app-shell ${conversationOpen ? 'conversation-open' : ''} ${contactsCollapsed ? 'sidebar-collapsed' : ''} ${resizer.isDragging ? 'resizing-sidebar' : ''}`}
      style={shellStyle}
      onTouchStart={handleTouchStart}
      onTouchMove={handleTouchMove}
      onTouchEnd={handleTouchEnd}
      onTouchCancel={handleTouchCancel}>
      <AppHeader />
      <Feedback />
      <section
        className={`layout ${conversationOpen ? 'conversation-open' : ''}`}>
        <ConversationList />
        {!contactsCollapsed && (
          <div
            role="separator"
            tabIndex={0}
            aria-orientation="vertical"
            aria-label="Ridimensiona elenco conversazioni"
            aria-controls="conversation-list"
            aria-valuemin={resizer.minWidth}
            aria-valuemax={resizer.maxWidth}
            aria-valuenow={resizer.effectiveSidebarWidth}
            className="sidebar-resizer"
            data-dragging={resizer.isDragging ? 'true' : undefined}
            onPointerDown={resizer.handlePointerDown}
            onPointerMove={resizer.handlePointerMove}
            onPointerUp={resizer.handlePointerUp}
            onPointerCancel={resizer.handlePointerCancel}
            onDoubleClick={resizer.handleDoubleClick}
            onKeyDown={resizer.handleKeyDown}
          />
        )}
        {savedMessagesOpen ? (
          <SavedMessagesConversation />
        ) : activeGroupOpen ? (
          <GroupConversation />
        ) : (
          <Conversation />
        )}
      </section>
    </main>
  );
};

export default AuthenticatedApplication;
