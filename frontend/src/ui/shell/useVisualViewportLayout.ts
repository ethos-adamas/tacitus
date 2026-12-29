import { useEffect, useState } from 'react';

export const MOBILE_MAX_WIDTH_PX = 720;
const KEYBOARD_HEIGHT_THRESHOLD_PX = 100;
const KEYBOARD_TRANSITION_MS = 450;

const isEditableElement = (target: EventTarget | null): boolean =>
  target instanceof HTMLElement &&
  (target.tagName === 'TEXTAREA' ||
    target.tagName === 'INPUT' ||
    target.isContentEditable);

const preventPinchZoomOutsideLightbox = (event: Event): void => {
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

export const useVisualViewportLayout = (): number => {
  const [viewportWidth, setViewportWidth] = useState(() => window.innerWidth);

  useEffect(() => {
    const viewport = window.visualViewport;
    let previousKeyboardOpen = false;
    let transitionFrame: number | undefined;
    let transitionUntil = 0;
    let lastHeightProp = '';
    let lastTopProp = '';
    let lastScrollResetOffset: number | undefined;

    const isViewportUnzoomed = () =>
      Math.abs((viewport?.scale ?? 1) - 1) < 0.05;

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
        layoutHeight - viewport.height > KEYBOARD_HEIGHT_THRESHOLD_PX;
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
        if (keyboardToggled)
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
      if (window.innerWidth > MOBILE_MAX_WIDTH_PX || !isViewportUnzoomed()) {
        return;
      }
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

    const handleViewportChange = () => {
      const keyboardToggled = updateViewport();
      // Safari's toolbar can settle after its last resize or scroll event,
      // even when the keyboard has already finished opening.
      if (
        keyboardToggled ||
        previousKeyboardOpen ||
        transitionFrame !== undefined
      ) {
        trackViewportTransition();
      }
    };

    const handleFocusIn = (event: FocusEvent) => {
      if (window.innerWidth > MOBILE_MAX_WIDTH_PX || !isViewportUnzoomed()) {
        return;
      }
      if (!isEditableElement(event.target)) return;
      updateViewport();
      trackViewportTransition();
    };

    const handleFocusOut = () => {
      if (window.innerWidth > MOBILE_MAX_WIDTH_PX || !isViewportUnzoomed()) {
        return;
      }
      lastScrollResetOffset = undefined;
      window.scrollTo(0, 0);
      updateViewport();
      // iOS Safari animates visualViewport.height/offsetTop over ~300ms when dismissing the keyboard.
      trackViewportTransition();
    };

    const updateWindowWidth = () => {
      setViewportWidth(window.innerWidth);
    };

    handleViewportChange();
    viewport?.addEventListener('resize', handleViewportChange);
    viewport?.addEventListener('scroll', handleViewportChange);
    window.addEventListener('resize', handleViewportChange);
    window.addEventListener('resize', updateWindowWidth);
    document.addEventListener('focusin', handleFocusIn);
    document.addEventListener('focusout', handleFocusOut);
    document.addEventListener('gesturestart', preventPinchZoomOutsideLightbox, {
      passive: false,
    });
    document.addEventListener(
      'gesturechange',
      preventPinchZoomOutsideLightbox,
      {
        passive: false,
      },
    );
    return () => {
      viewport?.removeEventListener('resize', handleViewportChange);
      viewport?.removeEventListener('scroll', handleViewportChange);
      window.removeEventListener('resize', handleViewportChange);
      window.removeEventListener('resize', updateWindowWidth);
      document.removeEventListener('focusin', handleFocusIn);
      document.removeEventListener('focusout', handleFocusOut);
      document.removeEventListener(
        'gesturestart',
        preventPinchZoomOutsideLightbox,
      );
      document.removeEventListener(
        'gesturechange',
        preventPinchZoomOutsideLightbox,
      );
      stopTransitionTracking();
      clearViewportMetrics();
    };
  }, []);

  return viewportWidth;
};
