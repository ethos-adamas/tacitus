import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import type { ChiaveChat } from '../../domain/elencoChat';

const ROW_DRAG_THRESHOLD_PX = 6;
const HANDLE_DRAG_THRESHOLD_PX = 3;
const SHIFT_TRANSITION = 'transform 200ms cubic-bezier(0.22, 1, 0.36, 1)';
const SETTLE_TRANSITION = 'transform 160ms cubic-bezier(0.22, 1, 0.36, 1)';
const SETTLE_FALLBACK_MS = 190;
const CLICK_SUPPRESS_FALLBACK_MS = 250;
const DRAG_HANDLE_SELECTOR = '.pinned-drag-handle';
const SCROLL_CONTAINER_SELECTOR = '.conversation-list';

type MeasuredSlot = {
  chiave: ChiaveChat;
  element: HTMLElement;
  top: number;
  bottom: number;
  height: number;
  center: number;
};

type ActiveDragSession = {
  chiave: ChiaveChat;
  pointerId: number;
  startY: number;
  lastClientY: number;
  fromHandle: boolean;
  threshold: number;
  captureTarget: HTMLElement;
  scrollContainer: HTMLElement | null;
  startScrollTop: number;
  active: boolean;
  fromIndex: number;
  targetIndex: number;
  currentDeltaY: number;
  draggedPitch: number;
  minDeltaY: number;
  maxDeltaY: number;
  hasMeasuredLayout: boolean;
  reducedMotion: boolean;
  slots: MeasuredSlot[];
};

type PendingSettle = {
  chiave: ChiaveChat;
  invertDeltaY: number;
};

type UsePinnedChatDragOptions = {
  keys: readonly ChiaveChat[];
  disabled?: boolean;
  onReorder: (chiave: ChiaveChat, nuovoIndice: number) => void;
  onDragStart?: () => void;
};

const prefersReducedMotion = (): boolean =>
  typeof window !== 'undefined' &&
  typeof window.matchMedia === 'function' &&
  window.matchMedia('(prefers-reduced-motion: reduce)').matches;

const clamp = (value: number, min: number, max: number): number =>
  Math.min(Math.max(value, min), max);

const sameKeySequence = (
  left: readonly ChiaveChat[],
  right: readonly ChiaveChat[],
): boolean =>
  left.length === right.length &&
  left.every((item, index) => item === right[index]);

const clearElementInlineTransform = (element: HTMLElement): void => {
  element.style.transition = '';
  element.style.transform = '';
  element.removeAttribute('data-dragging');
  element.removeAttribute('data-settling');
};

const releaseCaptureSafely = (target: HTMLElement, pointerId: number): void => {
  try {
    if (target.hasPointerCapture?.(pointerId)) {
      target.releasePointerCapture(pointerId);
    }
  } catch {
    // Synthetic or jsdom pointer events may not hold native capture.
  }
};

const setCaptureSafely = (target: HTMLElement, pointerId: number): void => {
  try {
    target.setPointerCapture?.(pointerId);
  } catch {
    // Synthetic or jsdom pointer events may not support native capture.
  }
};

const computeTargetIndex = (
  slots: readonly MeasuredSlot[],
  fromIndex: number,
  clampedDeltaY: number,
): number => {
  const dragged = slots[fromIndex];
  if (!dragged) return fromIndex;

  if (clampedDeltaY > 0) {
    const leadingEdge = dragged.bottom + clampedDeltaY;
    let target = fromIndex;
    for (let i = fromIndex + 1; i < slots.length; i += 1) {
      if (leadingEdge >= slots[i].center) {
        target = i;
      }
    }
    return target;
  }

  if (clampedDeltaY < 0) {
    const leadingEdge = dragged.top + clampedDeltaY;
    let target = fromIndex;
    for (let i = fromIndex - 1; i >= 0; i -= 1) {
      if (leadingEdge <= slots[i].center) {
        target = i;
      }
    }
    return target;
  }

  return fromIndex;
};

const computeSettledDeltaY = (
  slots: readonly MeasuredSlot[],
  fromIndex: number,
  targetIndex: number,
): number => {
  const fromSlot = slots[fromIndex];
  const targetSlot = slots[targetIndex];
  if (!fromSlot || !targetSlot || fromIndex === targetIndex) return 0;
  return targetIndex > fromIndex
    ? targetSlot.bottom - fromSlot.bottom
    : targetSlot.top - fromSlot.top;
};

export const usePinnedChatDrag = ({
  disabled = false,
  keys,
  onDragStart,
  onReorder,
}: UsePinnedChatDragOptions) => {
  const [announcement, setAnnouncement] = useState('');
  const listRef = useRef<HTMLDivElement>(null);
  const itemRefs = useRef<Map<ChiaveChat, HTMLElement>>(new Map());
  const keysRef = useRef(keys);
  const disabledRef = useRef(disabled);
  const onReorderRef = useRef(onReorder);
  const onDragStartRef = useRef(onDragStart);
  const prevDragDepsRef = useRef<{
    keys: readonly ChiaveChat[];
    disabled: boolean;
  }>({ keys, disabled });
  const sessionRef = useRef<ActiveDragSession | undefined>(undefined);
  const pendingSettleRef = useRef<PendingSettle | undefined>(undefined);
  const pendingFocusRestoreRef = useRef<
    { chiave: ChiaveChat; focusHandle: boolean } | undefined
  >(undefined);
  const settleCleanupRef = useRef<(() => void) | undefined>(undefined);
  const detachWindowListenersRef = useRef<(() => void) | undefined>(undefined);
  const detachScrollListenerRef = useRef<(() => void) | undefined>(undefined);
  const suppressClickRef = useRef(false);
  const suppressClickTimerRef = useRef<
    ReturnType<typeof setTimeout> | undefined
  >(undefined);

  useLayoutEffect(() => {
    keysRef.current = keys;
    disabledRef.current = disabled;
    onReorderRef.current = onReorder;
    onDragStartRef.current = onDragStart;
  });

  const detachActiveListeners = useCallback(() => {
    detachWindowListenersRef.current?.();
    detachWindowListenersRef.current = undefined;
    detachScrollListenerRef.current?.();
    detachScrollListenerRef.current = undefined;
  }, []);

  const cancelActiveSettle = useCallback(() => {
    pendingSettleRef.current = undefined;
    settleCleanupRef.current?.();
    settleCleanupRef.current = undefined;
  }, []);

  const animateElementSettle = useCallback(
    (element: HTMLElement, fromDeltaY: number) => {
      cancelActiveSettle();
      if (prefersReducedMotion() || Math.abs(fromDeltaY) < 0.5) {
        clearElementInlineTransform(element);
        return;
      }

      element.setAttribute('data-settling', 'true');
      element.style.transition = 'none';
      element.style.transform = `translate3d(0, ${fromDeltaY}px, 0)`;
      // Flush inverted transform style before scheduling the transition frame.
      void element.getBoundingClientRect();

      let finished = false;
      let rafId: number | undefined;
      let timerId: ReturnType<typeof setTimeout> | undefined;

      const finish = () => {
        if (finished) return;
        finished = true;
        if (rafId !== undefined) cancelAnimationFrame(rafId);
        if (timerId !== undefined) clearTimeout(timerId);
        element.removeEventListener('transitionend', handleTransitionEnd);
        clearElementInlineTransform(element);
        if (settleCleanupRef.current === finish) {
          settleCleanupRef.current = undefined;
        }
      };

      const handleTransitionEnd = (event: TransitionEvent) => {
        if (event.target === element && event.propertyName === 'transform') {
          finish();
        }
      };

      settleCleanupRef.current = finish;
      element.addEventListener('transitionend', handleTransitionEnd);

      rafId = requestAnimationFrame(() => {
        rafId = undefined;
        if (finished) return;
        void element.getBoundingClientRect();
        element.style.transition = SETTLE_TRANSITION;
        element.style.transform = 'translate3d(0, 0, 0)';
        timerId = setTimeout(finish, SETTLE_FALLBACK_MS);
      });
    },
    [cancelActiveSettle],
  );

  const cancelDragSession = useCallback(
    (animateBack: boolean) => {
      const session = sessionRef.current;
      sessionRef.current = undefined;
      pendingSettleRef.current = undefined;
      detachActiveListeners();
      if (!session || !session.active) return;

      releaseCaptureSafely(session.captureTarget, session.pointerId);
      listRef.current?.removeAttribute('data-reordering');

      const draggedSlot = session.slots[session.fromIndex];
      const shouldAnimateBack =
        animateBack &&
        !session.reducedMotion &&
        session.hasMeasuredLayout &&
        draggedSlot !== undefined;

      for (let i = 0; i < session.slots.length; i += 1) {
        const el = session.slots[i].element;
        el.removeAttribute('data-dragging');
        if (i !== session.fromIndex) {
          clearElementInlineTransform(el);
        }
      }

      if (shouldAnimateBack && Math.abs(session.currentDeltaY) > 0.5) {
        animateElementSettle(draggedSlot.element, session.currentDeltaY);
      } else if (draggedSlot) {
        clearElementInlineTransform(draggedSlot.element);
      }
    },
    [animateElementSettle, detachActiveListeners],
  );

  // Abort any in-flight drag when disabled flips or keys mutate externally, then run FLIP settle/focus restore.
  useLayoutEffect(() => {
    const prev = prevDragDepsRef.current;
    const keysChanged = !sameKeySequence(prev.keys, keys);
    const disabledChanged = prev.disabled !== disabled;
    prevDragDepsRef.current = { keys, disabled };

    if (sessionRef.current && (disabled || keysChanged || disabledChanged)) {
      cancelDragSession(false);
    }

    const pendingSettle = pendingSettleRef.current;
    if (pendingSettle) {
      pendingSettleRef.current = undefined;
      const element = itemRefs.current.get(pendingSettle.chiave);
      if (element) {
        animateElementSettle(element, pendingSettle.invertDeltaY);
      }
    }

    const pendingFocus = pendingFocusRestoreRef.current;
    if (pendingFocus) {
      pendingFocusRestoreRef.current = undefined;
      const item = itemRefs.current.get(pendingFocus.chiave);
      const focusTarget = pendingFocus.focusHandle
        ? item?.querySelector<HTMLElement>(DRAG_HANDLE_SELECTOR)
        : item?.querySelector<HTMLElement>('.contact');
      focusTarget?.focus({ preventScroll: true });
    }
  }, [animateElementSettle, cancelDragSession, disabled, keys]);

  const clearClickSuppression = useCallback(() => {
    suppressClickRef.current = false;
    if (suppressClickTimerRef.current !== undefined) {
      clearTimeout(suppressClickTimerRef.current);
      suppressClickTimerRef.current = undefined;
    }
  }, []);

  const armClickSuppression = useCallback(() => {
    clearClickSuppression();
    suppressClickRef.current = true;
    suppressClickTimerRef.current = setTimeout(() => {
      suppressClickRef.current = false;
      suppressClickTimerRef.current = undefined;
    }, CLICK_SUPPRESS_FALLBACK_MS);
  }, [clearClickSuppression]);

  useEffect(() => {
    const handleWindowClick = (event: MouseEvent) => {
      if (!suppressClickRef.current) return;
      clearClickSuppression();
      if (
        event.target instanceof Node &&
        listRef.current?.contains(event.target)
      ) {
        event.preventDefault();
        event.stopPropagation();
      }
    };
    const handleWindowInterrupt = () => {
      if (suppressClickRef.current) {
        clearClickSuppression();
      }
    };
    window.addEventListener('click', handleWindowClick, true);
    window.addEventListener('contextmenu', handleWindowInterrupt, true);
    return () => {
      window.removeEventListener('click', handleWindowClick, true);
      window.removeEventListener('contextmenu', handleWindowInterrupt, true);
      detachActiveListeners();
      cancelActiveSettle();
      clearClickSuppression();
    };
  }, [cancelActiveSettle, clearClickSuppression, detachActiveListeners]);

  const registerItemRef = useCallback(
    (chiave: ChiaveChat, element: HTMLElement | null) => {
      if (element) {
        itemRefs.current.set(chiave, element);
      } else {
        itemRefs.current.delete(chiave);
      }
    },
    [],
  );

  const isDragging = useCallback(() => sessionRef.current?.active === true, []);

  const applySiblingTransforms = useCallback(
    (session: ActiveDragSession, nextTargetIndex: number) => {
      const { draggedPitch, fromIndex, slots } = session;
      for (let i = 0; i < slots.length; i += 1) {
        if (i === fromIndex) continue;
        let shiftY = 0;
        if (nextTargetIndex > fromIndex) {
          if (i > fromIndex && i <= nextTargetIndex) {
            shiftY = -draggedPitch;
          }
        } else if (nextTargetIndex < fromIndex) {
          if (i >= nextTargetIndex && i < fromIndex) {
            shiftY = draggedPitch;
          }
        }
        slots[i].element.style.transform =
          shiftY === 0
            ? 'translate3d(0, 0, 0)'
            : `translate3d(0, ${shiftY}px, 0)`;
      }
    },
    [],
  );

  const updateDragPosition = useCallback(
    (session: ActiveDragSession, clientY: number) => {
      session.lastClientY = clientY;
      const scrollDelta = session.scrollContainer
        ? session.scrollContainer.scrollTop - session.startScrollTop
        : 0;
      const rawDeltaY = clientY - session.startY + scrollDelta;
      const clampedDeltaY = session.hasMeasuredLayout
        ? clamp(rawDeltaY, session.minDeltaY, session.maxDeltaY)
        : rawDeltaY;
      session.currentDeltaY = clampedDeltaY;

      const draggedSlot = session.slots[session.fromIndex];
      if (draggedSlot) {
        draggedSlot.element.style.transform = `translate3d(0, ${clampedDeltaY}px, 0)`;
      }

      if (session.hasMeasuredLayout) {
        const nextTargetIndex = computeTargetIndex(
          session.slots,
          session.fromIndex,
          clampedDeltaY,
        );
        if (nextTargetIndex !== session.targetIndex) {
          session.targetIndex = nextTargetIndex;
          applySiblingTransforms(session, nextTargetIndex);
        }
      }
    },
    [applySiblingTransforms],
  );

  const resetAllSlots = useCallback((slots: readonly MeasuredSlot[]) => {
    listRef.current?.removeAttribute('data-reordering');
    for (const slot of slots) {
      clearElementInlineTransform(slot.element);
    }
  }, []);

  const commitDragSession = useCallback(() => {
    const session = sessionRef.current;
    sessionRef.current = undefined;
    detachActiveListeners();
    if (!session || !session.active) return;

    releaseCaptureSafely(session.captureTarget, session.pointerId);
    armClickSuppression();

    const {
      chiave,
      currentDeltaY,
      fromIndex,
      hasMeasuredLayout,
      reducedMotion,
      slots,
      targetIndex,
    } = session;
    const settledDeltaY = computeSettledDeltaY(slots, fromIndex, targetIndex);
    const invertDeltaY = currentDeltaY - settledDeltaY;

    resetAllSlots(slots);

    if (targetIndex !== fromIndex) {
      if (!reducedMotion && hasMeasuredLayout && Math.abs(invertDeltaY) > 0.5) {
        pendingSettleRef.current = { chiave, invertDeltaY };
      }
      setAnnouncement(
        `Chat spostata in posizione ${targetIndex + 1} di ${slots.length}`,
      );
      onReorderRef.current(chiave, targetIndex);
    } else if (
      !reducedMotion &&
      hasMeasuredLayout &&
      Math.abs(currentDeltaY) > 0.5
    ) {
      const draggedSlot = slots[fromIndex];
      if (draggedSlot) {
        animateElementSettle(draggedSlot.element, currentDeltaY);
      }
    }
  }, [
    animateElementSettle,
    armClickSuppression,
    detachActiveListeners,
    resetAllSlots,
  ]);

  const activateDragSession = useCallback(
    (session: ActiveDragSession): boolean => {
      const currentKeys = keysRef.current;
      const fromIndex = currentKeys.indexOf(session.chiave);
      if (fromIndex === -1 || currentKeys.length < 2) return false;

      const slots: MeasuredSlot[] = [];
      for (const key of currentKeys) {
        const element = itemRefs.current.get(key);
        if (!element) continue;
        const rect = element.getBoundingClientRect();
        slots.push({
          chiave: key,
          element,
          top: rect.top,
          bottom: rect.bottom,
          height: rect.height,
          center: rect.top + rect.height / 2,
        });
      }

      const resolvedFromIndex = slots.findIndex(
        slot => slot.chiave === session.chiave,
      );
      if (resolvedFromIndex === -1 || slots.length < 2) return false;

      const hasMeasuredLayout = slots.some(slot => slot.height > 0);
      const gap =
        slots.length >= 2 ? Math.max(0, slots[1].top - slots[0].bottom) : 0;
      const draggedSlot = slots[resolvedFromIndex];
      const reducedMotion = prefersReducedMotion();
      const scrollContainer =
        listRef.current?.closest<HTMLElement>(SCROLL_CONTAINER_SELECTOR) ??
        null;

      session.active = true;
      session.slots = slots;
      session.fromIndex = resolvedFromIndex;
      session.targetIndex = resolvedFromIndex;
      session.scrollContainer = scrollContainer;
      session.startScrollTop = scrollContainer?.scrollTop ?? 0;
      session.hasMeasuredLayout = hasMeasuredLayout;
      session.reducedMotion = reducedMotion;
      session.draggedPitch = draggedSlot.height + gap;
      session.minDeltaY = hasMeasuredLayout
        ? slots[0].top - draggedSlot.top
        : -Infinity;
      session.maxDeltaY = hasMeasuredLayout
        ? slots[slots.length - 1].bottom - draggedSlot.bottom
        : Infinity;

      cancelActiveSettle();
      onDragStartRef.current?.();
      setCaptureSafely(session.captureTarget, session.pointerId);
      listRef.current?.setAttribute('data-reordering', 'true');
      draggedSlot.element.setAttribute('data-dragging', 'true');
      draggedSlot.element.style.transition = 'none';

      for (let i = 0; i < slots.length; i += 1) {
        if (i === resolvedFromIndex) continue;
        slots[i].element.style.transition = reducedMotion
          ? 'none'
          : SHIFT_TRANSITION;
      }

      if (scrollContainer) {
        const handleScroll = () => {
          const current = sessionRef.current;
          if (!current || !current.active) return;
          updateDragPosition(current, current.lastClientY);
        };
        scrollContainer.addEventListener('scroll', handleScroll, {
          passive: true,
        });
        detachScrollListenerRef.current = () => {
          scrollContainer.removeEventListener('scroll', handleScroll);
        };
      }

      return true;
    },
    [cancelActiveSettle, updateDragPosition],
  );

  const handleItemPointerDown = useCallback(
    (chiave: ChiaveChat, event: ReactPointerEvent<HTMLElement>) => {
      if (disabledRef.current || keysRef.current.length < 2) return;
      if (event.isPrimary === false) return;
      if (event.pointerType !== 'touch' && event.button !== 0) return;

      const fromHandle =
        event.target instanceof Element &&
        event.target.closest(DRAG_HANDLE_SELECTOR) !== null;
      if (event.pointerType === 'touch' && !fromHandle) return;

      clearClickSuppression();
      cancelActiveSettle();
      if (sessionRef.current) {
        cancelDragSession(false);
      }

      const captureTarget = event.currentTarget;
      const session: ActiveDragSession = {
        chiave,
        pointerId: event.pointerId,
        startY: event.clientY,
        lastClientY: event.clientY,
        fromHandle,
        threshold: fromHandle
          ? HANDLE_DRAG_THRESHOLD_PX
          : ROW_DRAG_THRESHOLD_PX,
        captureTarget,
        scrollContainer: null,
        startScrollTop: 0,
        active: false,
        fromIndex: -1,
        targetIndex: -1,
        currentDeltaY: 0,
        draggedPitch: 0,
        minDeltaY: 0,
        maxDeltaY: 0,
        hasMeasuredLayout: false,
        reducedMotion: false,
        slots: [],
      };
      sessionRef.current = session;

      const handlePointerMove = (moveEvent: PointerEvent) => {
        const current = sessionRef.current;
        if (!current || moveEvent.pointerId !== current.pointerId) return;
        const rawDeltaY = moveEvent.clientY - current.startY;
        if (!current.active) {
          if (Math.abs(rawDeltaY) < current.threshold) return;
          if (!activateDragSession(current)) {
            cancelDragSession(false);
            return;
          }
        }
        updateDragPosition(current, moveEvent.clientY);
      };

      const handlePointerUp = (upEvent: PointerEvent) => {
        if (sessionRef.current?.pointerId !== upEvent.pointerId) return;
        commitDragSession();
      };

      const handlePointerCancel = (cancelEvent: PointerEvent) => {
        if (sessionRef.current?.pointerId !== cancelEvent.pointerId) return;
        cancelDragSession(true);
      };

      const handleWindowKeyDown = (keyEvent: KeyboardEvent) => {
        if (keyEvent.key !== 'Escape' || !sessionRef.current?.active) return;
        keyEvent.preventDefault();
        keyEvent.stopPropagation();
        cancelDragSession(true);
      };

      const handleWindowBlur = () => {
        if (sessionRef.current) {
          cancelDragSession(false);
        }
      };

      const handleWindowContextMenu = (contextEvent: MouseEvent) => {
        const current = sessionRef.current;
        if (!current) return;
        if (current.active) {
          contextEvent.preventDefault();
          contextEvent.stopPropagation();
          cancelDragSession(true);
        } else {
          cancelDragSession(false);
        }
      };

      const handleLostPointerCapture = (lostEvent: Event) => {
        if (lostEvent.target !== captureTarget) return;
        const current = sessionRef.current;
        if (!current || !current.active) return;
        const pointerId = (lostEvent as PointerEvent).pointerId;
        if (pointerId !== undefined && pointerId !== current.pointerId) return;
        cancelDragSession(false);
      };

      window.addEventListener('pointermove', handlePointerMove);
      window.addEventListener('pointerup', handlePointerUp);
      window.addEventListener('pointercancel', handlePointerCancel);
      window.addEventListener('keydown', handleWindowKeyDown, true);
      window.addEventListener('blur', handleWindowBlur);
      window.addEventListener('contextmenu', handleWindowContextMenu, true);
      captureTarget.addEventListener(
        'lostpointercapture',
        handleLostPointerCapture,
      );

      detachWindowListenersRef.current = () => {
        window.removeEventListener('pointermove', handlePointerMove);
        window.removeEventListener('pointerup', handlePointerUp);
        window.removeEventListener('pointercancel', handlePointerCancel);
        window.removeEventListener('keydown', handleWindowKeyDown, true);
        window.removeEventListener('blur', handleWindowBlur);
        window.removeEventListener(
          'contextmenu',
          handleWindowContextMenu,
          true,
        );
        captureTarget.removeEventListener(
          'lostpointercapture',
          handleLostPointerCapture,
        );
      };
    },
    [
      activateDragSession,
      cancelActiveSettle,
      cancelDragSession,
      clearClickSuppression,
      commitDragSession,
      updateDragPosition,
    ],
  );

  const handleItemKeyDown = useCallback(
    (chiave: ChiaveChat, event: ReactKeyboardEvent<HTMLElement>) => {
      if (disabledRef.current) return;
      const currentKeys = keysRef.current;
      if (currentKeys.length < 2) return;
      if (event.ctrlKey || event.metaKey || event.shiftKey) return;

      const onHandle =
        event.target instanceof Element &&
        event.target.closest(DRAG_HANDLE_SELECTOR) !== null;
      const isReorderGesture = event.altKey || onHandle;
      if (!isReorderGesture) return;

      let delta = 0;
      if (event.key === 'ArrowUp') delta = -1;
      else if (event.key === 'ArrowDown') delta = 1;
      else return;

      const currentIndex = currentKeys.indexOf(chiave);
      if (currentIndex === -1) return;

      const targetIndex = clamp(
        currentIndex + delta,
        0,
        currentKeys.length - 1,
      );
      event.preventDefault();
      if (targetIndex === currentIndex) return;

      pendingFocusRestoreRef.current = { chiave, focusHandle: onHandle };
      setAnnouncement(
        `Chat spostata in posizione ${targetIndex + 1} di ${currentKeys.length}`,
      );
      onReorderRef.current(chiave, targetIndex);
    },
    [],
  );

  return {
    announcement,
    handleItemKeyDown,
    handleItemPointerDown,
    isDragging,
    listRef,
    registerItemRef,
  };
};
