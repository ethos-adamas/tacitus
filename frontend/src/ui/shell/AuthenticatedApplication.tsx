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
import { usePhotoDropProtection } from '../kit/photoDropHelpers';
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
  const autoLockMinutes = useSelector(state =>
    state.identitaLocale.stato === 'pronta' &&
    state.identitaLocale.appLockAttivo
      ? state.identitaLocale.autoLockMinutes
      : 0,
  );
  const lastActivityRef = useRef(0);
  const shellRef = useRef<HTMLElement | null>(null);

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
  } = useMobileSwipeNavigation({
    activeScope,
    targetRef: shellRef,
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
    let transitionFrame: number | undefined;
    let transitionUntil = 0;
    let lastHeightProp = '';
    let lastTopProp = '';
    let lastScrollResetOffset: number | undefined;
    const KEYBOARD_TRANSITION_MS = 450;

    const isViewportUnzoomed = () =>
      Math.abs((viewport?.scale ?? 1) - 1) < 0.05;

    const isEditableElement = (target: EventTarget | null): boolean =>
      target instanceof HTMLElement &&
      (target.tagName === 'TEXTAREA' ||
        target.tagName === 'INPUT' ||
        target.isContentEditable);

    const setRootProp = (
      name: '--viewport-height' | '--viewport-top',
      value: string,
    ) => {
      if (name === '--viewport-height') {
        if (lastHeightProp === value) return;
        lastHeightProp = value;
      } else {
        if (lastTopProp === value) return;
        lastTopProp = value;
      }
      if (value) {
        document.documentElement.style.setProperty(name, value);
      } else {
        document.documentElement.style.removeProperty(name);
      }
    };

    const clearViewportMetrics = () => {
      setRootProp('--viewport-height', '');
      setRootProp('--viewport-top', '');
      delete document.documentElement.dataset.keyboardOpen;
    };

    const stopTransitionTracking = () => {
      if (transitionFrame !== undefined) {
        cancelAnimationFrame(transitionFrame);
        transitionFrame = undefined;
      }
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
      const keyboardToggled = keyboardOpen !== previousKeyboardOpen;
      previousKeyboardOpen = keyboardOpen;

      const rawOffsetTop = viewport?.offsetTop ?? 0;
      if (
        isUnzoomed &&
        (keyboardToggled ||
          window.scrollX !== 0 ||
          window.scrollY !== 0 ||
          (rawOffsetTop !== 0 && rawOffsetTop !== lastScrollResetOffset))
      ) {
        // Reset layout scroll BEFORE reading the final visualViewport.offsetTop so --viewport-top
        // never contradicts a just-executed window.scrollTo(0, 0) on iOS Safari.
        window.scrollTo(0, 0);
        lastScrollResetOffset = viewport?.offsetTop ?? 0;
      } else if (rawOffsetTop === 0) {
        lastScrollResetOffset = undefined;
      }

      if (keyboardOpen && viewport) {
        setRootProp('--viewport-height', `${Math.round(viewport.height)}px`);
        setRootProp(
          '--viewport-top',
          `${Math.max(0, Math.round(viewport.offsetTop))}px`,
        );
        document.documentElement.dataset.keyboardOpen = 'true';
      } else if (isUnzoomed && viewport && viewport.offsetTop > 0) {
        // Keep the fixed shell pinned to the visual viewport if iOS Safari briefly pans offsetTop
        // before visualViewport.height crosses the keyboard threshold.
        setRootProp('--viewport-height', '');
        setRootProp(
          '--viewport-top',
          `${Math.max(0, Math.round(viewport.offsetTop))}px`,
        );
        delete document.documentElement.dataset.keyboardOpen;
      } else {
        clearViewportMetrics();
      }

      return keyboardToggled;
    };

    const trackViewportTransition = () => {
      if (window.innerWidth > 720 || !isViewportUnzoomed()) return;
      transitionUntil = performance.now() + KEYBOARD_TRANSITION_MS;
      if (transitionFrame !== undefined) return;
      const step = () => {
        transitionFrame = undefined;
        updateViewport();
        if (performance.now() < transitionUntil) {
          transitionFrame = requestAnimationFrame(step);
        }
      };
      transitionFrame = requestAnimationFrame(step);
    };

    const handleViewportResize = () => {
      const toggled = updateViewport();
      if (toggled) {
        trackViewportTransition();
      }
    };

    const handleViewportScroll = () => {
      updateViewport();
    };

    const handleFocusIn = (event: FocusEvent) => {
      if (window.innerWidth > 720 || !isViewportUnzoomed()) return;
      if (!isEditableElement(event.target)) return;
      updateViewport();
      trackViewportTransition();
    };

    const handleFocusOut = () => {
      if (window.innerWidth > 720 || !isViewportUnzoomed()) return;
      lastScrollResetOffset = undefined;
      window.scrollTo(0, 0);
      updateViewport();
      // iOS Safari animates visualViewport.height/offsetTop over ~300ms when dismissing the keyboard.
      trackViewportTransition();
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
    viewport?.addEventListener('resize', handleViewportResize);
    viewport?.addEventListener('scroll', handleViewportScroll);
    window.addEventListener('resize', handleViewportResize);
    window.addEventListener('resize', updateWindowWidth);
    document.addEventListener('focusin', handleFocusIn);
    document.addEventListener('focusout', handleFocusOut);
    document.addEventListener('gesturestart', preventPinchZoom, {
      passive: false,
    });
    document.addEventListener('gesturechange', preventPinchZoom, {
      passive: false,
    });
    return () => {
      viewport?.removeEventListener('resize', handleViewportResize);
      viewport?.removeEventListener('scroll', handleViewportScroll);
      window.removeEventListener('resize', handleViewportResize);
      window.removeEventListener('resize', updateWindowWidth);
      document.removeEventListener('focusin', handleFocusIn);
      document.removeEventListener('focusout', handleFocusOut);
      document.removeEventListener('gesturestart', preventPinchZoom);
      document.removeEventListener('gesturechange', preventPinchZoom);
      stopTransitionTracking();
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
    const nextWidth = clampSidebarWidth(
      drag.startWidth + (event.clientX - drag.startX),
      window.innerWidth,
    );
    drag.currentWidth = nextWidth;
    shellRef.current?.style.setProperty('--sidebar-width', `${nextWidth}px`);
    event.currentTarget.setAttribute('aria-valuenow', String(nextWidth));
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
      shellRef.current?.style.setProperty(
        '--sidebar-width',
        `${drag.startWidth}px`,
      );
      event.currentTarget.setAttribute(
        'aria-valuenow',
        String(drag.startWidth),
      );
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
  } as CSSProperties;

  return (
    <main
      ref={shellRef}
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
            aria-label="Ridimensiona elenco conversazioni"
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
