import {
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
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
import {
  clampSidebarWidth,
  DEFAULT_SIDEBAR_WIDTH,
  loadPreferredSidebarWidth,
  maxSidebarWidth,
  MIN_SIDEBAR_WIDTH,
  saveSidebarWidth,
} from '../../infrastructure/layout/sidebarWidth';
import Conversation from '../conversation/Conversation';
import SavedMessagesConversation from '../conversation/SavedMessagesConversation';
import ConversationList from '../contacts/ConversationList';
import Feedback from '../feedback/Feedback';
import GroupConversation from '../groups/GroupConversation';
import { usePhotoDropProtection } from '../kit/PhotoDropzone';
import AppHeader from './AppHeader';
import {
  useMobileSwipeNavigation,
  type MobileChatScope,
} from './useMobileSwipeNavigation';

const SIDEBAR_KEYBOARD_STEP = 16;

type DragState = {
  pointerId: number;
  startX: number;
  startWidth: number;
  currentWidth: number;
};

const AuthenticatedApplication = () => {
  usePhotoDropProtection();
  const dispatch = useDispatch();
  const store = useStore();
  const { blocca } = useGestioneIdentitaLocale();
  const identitaState = useSelector(state => state.identitaLocale);
  const autoLockMinutes =
    identitaState.stato === 'pronta' && identitaState.appLockAttivo
      ? identitaState.autoLockMinutes
      : 0;
  const lastActivityRef = useRef(0);

  useEffect(() => {
    if (autoLockMinutes <= 0) return;
    const timeoutMs = autoLockMinutes * 60_000;
    lastActivityRef.current = Date.now();
    let timer: ReturnType<typeof setTimeout> | undefined;

    const scheduleLock = () => {
      if (timer !== undefined) clearTimeout(timer);
      timer = setTimeout(() => {
        blocca();
      }, timeoutMs);
    };

    const handleActivity = () => {
      lastActivityRef.current = Date.now();
      scheduleLock();
    };

    const handleVisibility = () => {
      if (
        document.visibilityState === 'visible' &&
        Date.now() - lastActivityRef.current >= timeoutMs
      ) {
        blocca();
      }
    };

    scheduleLock();
    window.addEventListener('pointerdown', handleActivity, { passive: true });
    window.addEventListener('keydown', handleActivity);
    window.addEventListener('touchstart', handleActivity, { passive: true });
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      if (timer !== undefined) clearTimeout(timer);
      window.removeEventListener('pointerdown', handleActivity);
      window.removeEventListener('keydown', handleActivity);
      window.removeEventListener('touchstart', handleActivity);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [autoLockMinutes, blocca]);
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
    swipeOffsetX,
  } = useMobileSwipeNavigation({
    activeScope,
    onClose: handleCloseActiveChat,
    onReopen: handleReopenChat,
  });
  const contactsCollapsed = useSelector(
    state => state.navigazione.contattiRidotti,
  );
  const [viewportWidth, setViewportWidth] = useState(() => window.innerWidth);
  const [sidebarWidth, setSidebarWidth] = useState(loadPreferredSidebarWidth);
  const [isDragging, setIsDragging] = useState(false);
  const dragRef = useRef<DragState | null>(null);

  const effectiveSidebarWidth = clampSidebarWidth(sidebarWidth, viewportWidth);
  const maxWidth = maxSidebarWidth(viewportWidth);

  useEffect(() => {
    const viewport = window.visualViewport;
    let previousKeyboardOpen = false;
    let focusOutFrame: number | undefined;
    const isViewportUnzoomed = () =>
      Math.abs((viewport?.scale ?? 1) - 1) < 0.05;
    const clearViewportMetrics = () => {
      document.documentElement.style.removeProperty('--viewport-height');
      document.documentElement.style.removeProperty('--viewport-top');
      delete document.documentElement.dataset.keyboardOpen;
    };
    const updateViewport = () => {
      const layoutHeight = Math.max(
        window.innerHeight,
        document.documentElement.clientHeight,
      );
      const isUnzoomed = isViewportUnzoomed();
      const keyboardOpen =
        viewport !== null &&
        viewport !== undefined &&
        isUnzoomed &&
        layoutHeight - viewport.height > 100;
      if (keyboardOpen) {
        document.documentElement.style.setProperty(
          '--viewport-height',
          `${viewport.height}px`,
        );
        document.documentElement.style.setProperty(
          '--viewport-top',
          `${viewport.offsetTop}px`,
        );
        document.documentElement.dataset.keyboardOpen = 'true';
      } else {
        clearViewportMetrics();
      }
      const keyboardToggled = keyboardOpen !== previousKeyboardOpen;
      previousKeyboardOpen = keyboardOpen;
      if (
        isUnzoomed &&
        (keyboardToggled ||
          window.scrollX !== 0 ||
          window.scrollY !== 0 ||
          (viewport?.offsetTop ?? 0) !== 0)
      ) {
        window.scrollTo(0, 0);
      }
    };
    const handleFocusOut = () => {
      if (window.innerWidth > 720 || !isViewportUnzoomed()) return;
      window.scrollTo(0, 0);
      if (focusOutFrame !== undefined) {
        cancelAnimationFrame(focusOutFrame);
      }
      // iOS Safari can nudge the layout scroll one frame after an input blurs or a modal closes.
      focusOutFrame = requestAnimationFrame(() => {
        focusOutFrame = undefined;
        if (window.scrollX !== 0 || window.scrollY !== 0) {
          window.scrollTo(0, 0);
        }
      });
    };
    const updateWindowWidth = () => {
      setViewportWidth(window.innerWidth);
    };
    const preventPinchZoom = (event: Event) => {
      const target =
        event.target instanceof Element
          ? event.target
          : event.target instanceof Node
            ? event.target.parentElement
            : null;
      if (target?.closest('.photo-viewer')) {
        return;
      }
      event.preventDefault();
    };
    updateViewport();
    viewport?.addEventListener('resize', updateViewport);
    viewport?.addEventListener('scroll', updateViewport);
    window.addEventListener('resize', updateViewport);
    window.addEventListener('resize', updateWindowWidth);
    document.addEventListener('focusout', handleFocusOut);
    document.addEventListener('gesturestart', preventPinchZoom, {
      passive: false,
    });
    document.addEventListener('gesturechange', preventPinchZoom, {
      passive: false,
    });
    return () => {
      viewport?.removeEventListener('resize', updateViewport);
      viewport?.removeEventListener('scroll', updateViewport);
      window.removeEventListener('resize', updateViewport);
      window.removeEventListener('resize', updateWindowWidth);
      document.removeEventListener('focusout', handleFocusOut);
      document.removeEventListener('gesturestart', preventPinchZoom);
      document.removeEventListener('gesturechange', preventPinchZoom);
      if (focusOutFrame !== undefined) {
        cancelAnimationFrame(focusOutFrame);
      }
      clearViewportMetrics();
    };
  }, []);

  const applySidebarWidth = (nextWidth: number, persist: boolean) => {
    const clamped = clampSidebarWidth(nextWidth, window.innerWidth);
    setSidebarWidth(clamped);
    if (persist) saveSidebarWidth(clamped);
    return clamped;
  };

  const handleResizerPointerDown = (
    event: ReactPointerEvent<HTMLDivElement>,
  ) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    event.preventDefault();
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startWidth: effectiveSidebarWidth,
      currentWidth: effectiveSidebarWidth,
    };
    event.currentTarget.setPointerCapture?.(event.pointerId);
    setIsDragging(true);
  };

  const handleResizerPointerMove = (
    event: ReactPointerEvent<HTMLDivElement>,
  ) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const nextWidth = applySidebarWidth(
      drag.startWidth + (event.clientX - drag.startX),
      false,
    );
    drag.currentWidth = nextWidth;
  };

  const finishDrag = (
    event: ReactPointerEvent<HTMLDivElement>,
    commit: boolean,
  ) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      event.currentTarget.releasePointerCapture?.(event.pointerId);
    }
    if (commit) {
      applySidebarWidth(drag.currentWidth, true);
    } else {
      setSidebarWidth(drag.startWidth);
    }
    dragRef.current = null;
    setIsDragging(false);
  };

  const handleResizerPointerUp = (event: ReactPointerEvent<HTMLDivElement>) =>
    finishDrag(event, true);

  const handleResizerPointerCancel = (
    event: ReactPointerEvent<HTMLDivElement>,
  ) => finishDrag(event, false);

  const handleResizerDoubleClick = () => {
    applySidebarWidth(DEFAULT_SIDEBAR_WIDTH, true);
  };

  const handleResizerKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      applySidebarWidth(effectiveSidebarWidth - SIDEBAR_KEYBOARD_STEP, true);
    } else if (event.key === 'ArrowRight') {
      event.preventDefault();
      applySidebarWidth(effectiveSidebarWidth + SIDEBAR_KEYBOARD_STEP, true);
    } else if (event.key === 'Home') {
      event.preventDefault();
      applySidebarWidth(DEFAULT_SIDEBAR_WIDTH, true);
    }
  };

  const shellStyle = {
    '--sidebar-width': `${effectiveSidebarWidth}px`,
    '--swipe-offset-x': `${swipeOffsetX}px`,
  } as CSSProperties;

  return (
    <main
      className={`app-shell ${conversationOpen ? 'conversation-open' : ''} ${contactsCollapsed ? 'sidebar-collapsed' : ''} ${isDragging ? 'resizing-sidebar' : ''}`}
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
            aria-label="Ridimensiona elenco Conversazioni"
            aria-controls="conversation-list"
            aria-valuemin={MIN_SIDEBAR_WIDTH}
            aria-valuemax={maxWidth}
            aria-valuenow={effectiveSidebarWidth}
            className="sidebar-resizer"
            data-dragging={isDragging ? 'true' : undefined}
            onPointerDown={handleResizerPointerDown}
            onPointerMove={handleResizerPointerMove}
            onPointerUp={handleResizerPointerUp}
            onPointerCancel={handleResizerPointerCancel}
            onDoubleClick={handleResizerDoubleClick}
            onKeyDown={handleResizerKeyDown}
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
