import { type RefObject, useCallback, useEffect, useRef } from 'react';

const NEAR_BOTTOM_THRESHOLD_PX = 80;
const COMPOSER_SELECTOR = '.conversation-composer, .composer';

const isElementInComposer = (element: Element | null): boolean =>
  element instanceof HTMLElement && element.closest(COMPOSER_SELECTOR) !== null;

const isNearBottom = (
  container: HTMLElement,
  previousHeight: number,
): boolean => {
  const effectiveHeight =
    previousHeight > 0 ? previousHeight : container.clientHeight;
  return (
    container.scrollHeight - effectiveHeight - container.scrollTop <=
    NEAR_BOTTOM_THRESHOLD_PX
  );
};

export const useScrollToBottomOnKeyboard = (
  messagesRef: RefObject<HTMLDivElement | null>,
): { scrollToBottom: () => void; handleComposerFocus: () => void } => {
  const focusFrameRef = useRef<number | undefined>(undefined);
  const viewportFrameRef = useRef<number | undefined>(undefined);
  const focusedViaHandlerRef = useRef(false);
  const focusedElementRef = useRef<Element | null>(null);
  const prevHeightRef = useRef(0);

  const scrollToBottom = useCallback(() => {
    const container = messagesRef.current;
    if (!container) return;
    container.scrollTop = container.scrollHeight;
  }, [messagesRef]);

  const isComposerFocused = useCallback((): boolean => {
    const active = document.activeElement;
    if (isElementInComposer(active)) return true;
    if (!focusedViaHandlerRef.current) return false;
    return (
      active === null ||
      active === document.body ||
      active === focusedElementRef.current
    );
  }, []);

  const handleComposerFocus = useCallback(() => {
    focusedViaHandlerRef.current = true;
    focusedElementRef.current = document.activeElement;
    scrollToBottom();
    if (focusFrameRef.current !== undefined) {
      cancelAnimationFrame(focusFrameRef.current);
    }
    focusFrameRef.current = requestAnimationFrame(() => {
      focusFrameRef.current = undefined;
      scrollToBottom();
    });
  }, [scrollToBottom]);

  useEffect(() => {
    const container = messagesRef.current;
    if (!container) return undefined;

    prevHeightRef.current = container.clientHeight;
    let prevViewportHeight =
      window.visualViewport?.height ?? window.innerHeight;

    const handleHeightChange = (nextHeight: number) => {
      const prevHeight = prevHeightRef.current;
      prevHeightRef.current = nextHeight;
      if (prevHeight <= 0 || nextHeight >= prevHeight) return;
      if (isComposerFocused() || isNearBottom(container, prevHeight)) {
        scrollToBottom();
      }
    };

    const handleFocusIn = (event: FocusEvent) => {
      if (
        event.target instanceof Element &&
        !isElementInComposer(event.target) &&
        event.target !== focusedElementRef.current
      ) {
        focusedViaHandlerRef.current = false;
        focusedElementRef.current = null;
      }
    };

    const handleFocusOut = (event: FocusEvent) => {
      const nextTarget =
        event.relatedTarget instanceof Element ? event.relatedTarget : null;
      if (!isElementInComposer(nextTarget)) {
        focusedViaHandlerRef.current = false;
        focusedElementRef.current = null;
      }
    };

    const observer =
      typeof ResizeObserver === 'undefined'
        ? undefined
        : new ResizeObserver(entries => {
            const entry =
              entries.find(item => item.target === container) ?? entries[0];
            const measuredHeight = entry?.contentRect?.height;
            const nextHeight =
              typeof measuredHeight === 'number' && measuredHeight > 0
                ? measuredHeight
                : container.clientHeight;
            handleHeightChange(nextHeight);
          });
    observer?.observe(container);

    const handleViewportResize = () => {
      const viewport = window.visualViewport;
      if (!viewport) return;
      const nextViewportHeight = viewport.height;
      const viewportShrank = nextViewportHeight < prevViewportHeight;
      prevViewportHeight = nextViewportHeight;
      if (!viewportShrank) return;
      const prevHeight = prevHeightRef.current;
      if (container.clientHeight < prevHeight) {
        handleHeightChange(container.clientHeight);
        return;
      }
      if (isComposerFocused() || isNearBottom(container, prevHeight)) {
        if (viewportFrameRef.current !== undefined) {
          cancelAnimationFrame(viewportFrameRef.current);
        }
        viewportFrameRef.current = requestAnimationFrame(() => {
          viewportFrameRef.current = undefined;
          if (container.clientHeight < prevHeightRef.current) {
            handleHeightChange(container.clientHeight);
          } else {
            scrollToBottom();
          }
        });
      }
    };

    document.addEventListener('focusin', handleFocusIn);
    document.addEventListener('focusout', handleFocusOut);
    window.visualViewport?.addEventListener('resize', handleViewportResize);

    return () => {
      observer?.disconnect();
      document.removeEventListener('focusin', handleFocusIn);
      document.removeEventListener('focusout', handleFocusOut);
      window.visualViewport?.removeEventListener(
        'resize',
        handleViewportResize,
      );
      if (focusFrameRef.current !== undefined) {
        cancelAnimationFrame(focusFrameRef.current);
        focusFrameRef.current = undefined;
      }
      if (viewportFrameRef.current !== undefined) {
        cancelAnimationFrame(viewportFrameRef.current);
        viewportFrameRef.current = undefined;
      }
    };
  }, [isComposerFocused, messagesRef, scrollToBottom]);

  return { scrollToBottom, handleComposerFocus };
};
