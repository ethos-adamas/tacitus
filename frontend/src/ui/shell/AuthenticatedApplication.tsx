import { SavedReminder } from '../conversation/SavedReminder';
import {
  type CSSProperties,
  useCallback,
  useEffect,
  useMemo,
  useRef,
} from 'react';
import { useChiamate } from '../../application/hooks/useChiamate';
import { useGestioneIdentitaLocale } from '../../application/hooks/useIdentitaLocale';
import { conversazioneSelezionata } from '../../application/store/conversazioniSlice';
import {
  gruppoSelezionato,
  messaggiSalvatiSelezionati,
} from '../../application/store/eventi';
import { erroreMostrato } from '../../application/store/feedbackSlice';
import {
  useDispatch,
  useSelector,
  useStore,
} from '../../application/store/hooks';
import { selectChiamateAltriDispositivi } from '../../application/store/selectors';
import type {
  ChiamataAltroDispositivo,
  ChiamataAttiva,
  PartecipanteGruppoOnlineChiamata,
  ScopeChiamata,
} from '../../domain/chiamate';
import type { GroupId } from '../../domain/gruppi';
import { nomeVisualizzatoContatto } from '../../domain/relazioni';
import type { TacitusId } from '../../domain/tacitusId';
import CallAudioHost from '../calls/CallAudioHost';
import IncomingCallBanner from '../calls/IncomingCallBanner';
import MiniCallBar from '../calls/MiniCallBar';
import SiblingCallBanner from '../calls/SiblingCallBanner';
import Conversation from '../conversation/Conversation';
import { VoicePlaybackHost } from '../conversation/VoiceMessagePlayer';
import SavedMessagesConversation from '../conversation/SavedMessagesConversation';
import ConversationList from '../contacts/ConversationList';
import Feedback from '../feedback/Feedback';
import GroupConversation from '../groups/GroupConversation';
import { ProfilePhoto } from '../identity/ProfilePhoto';
import { usePhotoDropProtection } from '../kit/photoDropPolicy';
import AppHeader from './AppHeader';
import { UltraPrivacy } from './UltraPrivacy';
import { useAutoLockTimer } from './useAutoLockTimer';
import { useMobileChatHistory } from './useMobileChatHistory';
import {
  useMobileSwipeNavigation,
  type MobileChatScope,
} from './useMobileSwipeNavigation';
import { useSidebarResizer } from './useSidebarResizer';
import {
  MOBILE_MAX_WIDTH_PX,
  useVisualViewportLayout,
} from './useVisualViewportLayout';

type ActiveSiblingCallSummary = {
  ownerDeviceId: string;
  scopeKind: ScopeChiamata;
  scopeId: TacitusId | GroupId;
};

const findActiveSiblingCall = (
  chiamataAttiva: ChiamataAttiva | undefined,
  chiamateAltriDispositivi: Readonly<Record<string, ChiamataAltroDispositivo>>,
  chiamateGruppoAttive: Readonly<
    Record<GroupId, readonly PartecipanteGruppoOnlineChiamata[]>
  >,
  ownId: TacitusId | undefined,
  localDeviceId: string,
): ActiveSiblingCallSummary | undefined => {
  if (chiamataAttiva !== undefined) return undefined;
  const direct = Object.values(chiamateAltriDispositivi)[0];
  if (direct) {
    return {
      ownerDeviceId: direct.ownerDeviceId,
      scopeKind: direct.scopeKind,
      scopeId: direct.scopeId,
    };
  }
  if (!ownId) return undefined;
  for (const [groupId, roster] of Object.entries(chiamateGruppoAttive)) {
    const ownSibling = roster.find(
      participant =>
        participant.tacitusId === ownId &&
        participant.deviceId !== undefined &&
        participant.deviceId !== localDeviceId,
    );
    if (ownSibling?.deviceId) {
      return {
        ownerDeviceId: ownSibling.deviceId,
        scopeKind: 'gruppo',
        scopeId: groupId as GroupId,
      };
    }
  }
  return undefined;
};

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

  useMobileChatHistory({
    mobile: viewportWidth <= MOBILE_MAX_WIDTH_PX,
    activeScope,
    onClose: handleCloseActiveChat,
    onReopen: handleReopenChat,
  });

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
  const {
    accettaChiamataInArrivo,
    aggiungiQuestoDispositivoAChiamata,
    alternaMicrofono,
    alternaWebcam,
    chiamataAttiva,
    chiamataInArrivo,
    chiamateGruppoAttive,
    chiudiErroreChiamata,
    erroreChiamata,
    rifiutaChiamataInArrivo,
    terminaChiamata,
    trasferisciChiamataSuQuestoDispositivo,
  } = useChiamate();
  useAutoLockTimer(chiamataAttiva ? 0 : autoLockMinutes, blocca);
  const chiamateAltriDispositivi = useSelector(selectChiamateAltriDispositivi);
  const dispositivi = useSelector(state => state.dispositivi.dispositivi);
  const localDeviceId = useSelector(state => state.dispositivi.deviceIdLocale);
  const ownId = useSelector(state =>
    state.identitaLocale.stato === 'pronta'
      ? state.identitaLocale.identita.tacitusId
      : undefined,
  );
  const connection = useSelector(state => state.connessioneRelay);

  useEffect(() => {
    if (!erroreChiamata) return;
    dispatch(erroreMostrato(erroreChiamata));
    chiudiErroreChiamata();
  }, [chiudiErroreChiamata, dispatch, erroreChiamata]);

  const incomingCallerName = useSelector(state => {
    const fromId = state.chiamate?.chiamataInArrivo?.fromId;
    if (!fromId) return undefined;
    const contact = state.relazioni.contatti[fromId];
    return contact ? nomeVisualizzatoContatto(contact) : fromId;
  });

  const activeCallTitle = useSelector(state => {
    const call = state.chiamate?.chiamataAttiva;
    if (!call) return undefined;
    if (call.scopeKind === 'gruppo') {
      return (
        state.gruppi.perGruppo[call.scopeId as GroupId]?.nome ?? call.scopeId
      );
    }
    const contact = state.relazioni.contatti[call.scopeId as TacitusId];
    return contact ? nomeVisualizzatoContatto(contact) : call.scopeId;
  });

  const isViewingCallScope =
    chiamataAttiva !== undefined &&
    !savedMessagesOpen &&
    ((chiamataAttiva.scopeKind === 'gruppo' &&
      activeGroupId === chiamataAttiva.scopeId) ||
      (chiamataAttiva.scopeKind === 'contatto' &&
        !activeGroupOpen &&
        activeConversationId === chiamataAttiva.scopeId));
  const showMiniCallBar = chiamataAttiva !== undefined && !isViewingCallScope;

  const activeSiblingCall = findActiveSiblingCall(
    chiamataAttiva,
    chiamateAltriDispositivi,
    chiamateGruppoAttive,
    ownId,
    localDeviceId,
  );
  const siblingOwnerDeviceId = activeSiblingCall?.ownerDeviceId;
  const siblingScopeKind = activeSiblingCall?.scopeKind;
  const siblingScopeId = activeSiblingCall?.scopeId;

  const siblingCallTitle = useSelector(state => {
    if (!siblingScopeKind || !siblingScopeId) return undefined;
    if (siblingScopeKind === 'gruppo') {
      return (
        state.gruppi.perGruppo[siblingScopeId as GroupId]?.nome ??
        siblingScopeId
      );
    }
    const contact = state.relazioni.contatti[siblingScopeId as TacitusId];
    return contact ? nomeVisualizzatoContatto(contact) : siblingScopeId;
  });

  const siblingCallDeviceName = siblingOwnerDeviceId
    ? dispositivi.find(item => item.deviceId === siblingOwnerDeviceId)?.label
    : undefined;

  const isViewingSiblingCallScope =
    siblingScopeKind !== undefined &&
    siblingScopeId !== undefined &&
    !savedMessagesOpen &&
    ((siblingScopeKind === 'gruppo' && activeGroupId === siblingScopeId) ||
      (siblingScopeKind === 'contatto' &&
        !activeGroupOpen &&
        activeConversationId === siblingScopeId));
  const showGlobalSiblingBanner =
    siblingOwnerDeviceId !== undefined &&
    siblingScopeId !== undefined &&
    !isViewingSiblingCallScope;

  const handleAcceptIncomingAudio = useCallback(() => {
    const fromId = chiamataInArrivo?.fromId;
    void accettaChiamataInArrivo({ video: false }).then(accepted => {
      if (accepted && fromId) {
        dispatch(conversazioneSelezionata(fromId));
      }
    });
  }, [accettaChiamataInArrivo, chiamataInArrivo, dispatch]);

  const handleAcceptIncomingVideo = useCallback(() => {
    const fromId = chiamataInArrivo?.fromId;
    void accettaChiamataInArrivo({ video: true }).then(accepted => {
      if (accepted && fromId) {
        dispatch(conversazioneSelezionata(fromId));
      }
    });
  }, [accettaChiamataInArrivo, chiamataInArrivo, dispatch]);

  const handleDeclineIncoming = useCallback(() => {
    rifiutaChiamataInArrivo();
  }, [rifiutaChiamataInArrivo]);

  const handleReturnToCall = useCallback(() => {
    if (!chiamataAttiva) return;
    if (chiamataAttiva.scopeKind === 'gruppo') {
      dispatch(gruppoSelezionato(chiamataAttiva.scopeId as GroupId));
    } else {
      dispatch(conversazioneSelezionata(chiamataAttiva.scopeId as TacitusId));
    }
  }, [chiamataAttiva, dispatch]);

  const handleToggleCallMute = useCallback(() => {
    void alternaMicrofono();
  }, [alternaMicrofono]);

  const handleToggleCallVideo = useCallback(() => {
    void alternaWebcam();
  }, [alternaWebcam]);

  const handleHangUpCall = useCallback(() => {
    terminaChiamata('hangup');
  }, [terminaChiamata]);

  const navigateToSiblingCallScope = useCallback(
    (call: ActiveSiblingCallSummary) => {
      if (call.scopeKind === 'gruppo') {
        dispatch(gruppoSelezionato(call.scopeId as GroupId));
      } else {
        dispatch(conversazioneSelezionata(call.scopeId as TacitusId));
      }
    },
    [dispatch],
  );

  const handleTransferGlobalSiblingCall = useCallback(() => {
    if (!siblingOwnerDeviceId || !siblingScopeKind || !siblingScopeId) return;
    void trasferisciChiamataSuQuestoDispositivo(siblingOwnerDeviceId).then(
      joined => {
        if (joined) {
          navigateToSiblingCallScope({
            ownerDeviceId: siblingOwnerDeviceId,
            scopeKind: siblingScopeKind,
            scopeId: siblingScopeId,
          });
        }
      },
    );
  }, [
    navigateToSiblingCallScope,
    siblingOwnerDeviceId,
    siblingScopeId,
    siblingScopeKind,
    trasferisciChiamataSuQuestoDispositivo,
  ]);

  const handleJoinGlobalSiblingCallCompanion = useCallback(() => {
    if (!siblingOwnerDeviceId || !siblingScopeKind || !siblingScopeId) return;
    void aggiungiQuestoDispositivoAChiamata(siblingOwnerDeviceId).then(
      joined => {
        if (joined) {
          navigateToSiblingCallScope({
            ownerDeviceId: siblingOwnerDeviceId,
            scopeKind: siblingScopeKind,
            scopeId: siblingScopeId,
          });
        }
      },
    );
  }, [
    aggiungiQuestoDispositivoAChiamata,
    navigateToSiblingCallScope,
    siblingOwnerDeviceId,
    siblingScopeId,
    siblingScopeKind,
  ]);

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
      <UltraPrivacy />
      <AppHeader />
      <Feedback />
      <SavedReminder />
      <CallAudioHost />
      {chiamataInArrivo && (
        <IncomingCallBanner
          Avatar={ProfilePhoto}
          chiamataInArrivo={chiamataInArrivo}
          nomeChiamante={incomingCallerName ?? chiamataInArrivo.fromId}
          onAcceptAudio={handleAcceptIncomingAudio}
          onAcceptVideo={handleAcceptIncomingVideo}
          onDecline={handleDeclineIncoming}
        />
      )}
      {showMiniCallBar && chiamataAttiva && (
        <MiniCallBar
          chiamata={chiamataAttiva}
          titolo={activeCallTitle ?? chiamataAttiva.scopeId}
          onReturnToCall={handleReturnToCall}
          onToggleMute={handleToggleCallMute}
          onToggleVideo={handleToggleCallVideo}
          onHangUp={handleHangUpCall}
        />
      )}
      {showGlobalSiblingBanner && activeSiblingCall && (
        <SiblingCallBanner
          variant="global"
          titoloChat={siblingCallTitle ?? activeSiblingCall.scopeId}
          nomeDispositivo={siblingCallDeviceName}
          disabled={connection !== 'online'}
          onTransfer={handleTransferGlobalSiblingCall}
          onJoinCompanion={handleJoinGlobalSiblingCallCompanion}
        />
      )}
      <VoicePlaybackHost>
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
      </VoicePlaybackHost>
    </main>
  );
};

export default AuthenticatedApplication;
