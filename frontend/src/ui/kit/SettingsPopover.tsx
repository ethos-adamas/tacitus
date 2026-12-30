import {
  useEffect,
  useId,
  useRef,
  useState,
  type ComponentProps,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type ReactElement,
  type ReactNode,
} from 'react';
import {
  Popover,
  PopoverContent,
  PopoverHeader,
  PopoverPortal,
  PopoverTrigger,
} from './vendor/popover';

type SettingsPopoverProps = {
  trigger: ReactElement;
  children: ReactNode;
  labelledBy?: string;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
};

type PointerDownOutsideEvent = Parameters<
  NonNullable<ComponentProps<typeof PopoverContent>['onPointerDownOutside']>
>[0];

const TABBABLE_SELECTOR = [
  'a[href]',
  'button:not(:disabled)',
  'input:not(:disabled):not([type="hidden"])',
  'select:not(:disabled)',
  'textarea:not(:disabled)',
  '[tabindex]:not([tabindex="-1"]):not([disabled])',
].join(', ');

const hasAriaHiddenWithin = (
  element: HTMLElement,
  container: HTMLElement,
): boolean => {
  let current: HTMLElement | null = element;
  while (current && current !== container) {
    if (current.getAttribute('aria-hidden') === 'true') {
      return true;
    }
    current = current.parentElement;
  }
  return false;
};

const isElementHidden = (
  element: HTMLElement,
  container: HTMLElement,
): boolean => {
  if (getComputedStyle(element).visibility === 'hidden') {
    return true;
  }
  let current: HTMLElement | null = element;
  while (current && current !== container) {
    if (
      current.hidden ||
      current.getAttribute('aria-hidden') === 'true' ||
      getComputedStyle(current).display === 'none'
    ) {
      return true;
    }
    current = current.parentElement;
  }
  return false;
};

const getVisibleTabbableDescendants = (
  container: HTMLElement,
): HTMLElement[] => {
  const canUseCheckVisibility =
    typeof container.checkVisibility === 'function' &&
    container.checkVisibility({ checkVisibilityCSS: true });
  return Array.from(
    container.querySelectorAll<HTMLElement>(TABBABLE_SELECTOR),
  ).filter(element => {
    if (element.hasAttribute('disabled') || element.tabIndex < 0) {
      return false;
    }
    if (canUseCheckVisibility) {
      return (
        !hasAriaHiddenWithin(element, container) &&
        element.checkVisibility({ checkVisibilityCSS: true })
      );
    }
    return !isElementHidden(element, container);
  });
};

const buildTriggerCutoutClipPath = (
  triggerElement: Element | null,
): string | undefined => {
  if (!triggerElement) {
    return undefined;
  }
  const rect = triggerElement.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) {
    return undefined;
  }
  const left = Math.max(0, Math.floor(rect.left));
  const top = Math.max(0, Math.floor(rect.top));
  const right = Math.max(left, Math.ceil(rect.right));
  const bottom = Math.max(top, Math.ceil(rect.bottom));
  return `polygon(evenodd, 0 0, 100% 0, 100% 100%, 0 100%, 0 0, ${left}px ${top}px, ${right}px ${top}px, ${right}px ${bottom}px, ${left}px ${bottom}px, ${left}px ${top}px)`;
};

const findControlledTrigger = (
  contentElement: HTMLElement | null,
): Element | null => {
  const contentId = contentElement?.id;
  if (!contentId) {
    return null;
  }
  const escapedId =
    typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
      ? CSS.escape(contentId)
      : contentId.replace(/["\\]/g, '\\$&');
  return document.querySelector(`[aria-controls="${escapedId}"]`);
};

export const SettingsPopover = ({
  children,
  labelledBy,
  onOpenChange,
  open: controlledOpen,
  trigger,
}: SettingsPopoverProps) => {
  const headingId = useId();
  const contentRef = useRef<HTMLDivElement | null>(null);
  const backdropRef = useRef<HTMLDivElement | null>(null);
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
  const open = controlledOpen ?? uncontrolledOpen;

  const syncBackdropClipPath = () => {
    const backdropElement = backdropRef.current;
    if (!backdropElement) {
      return;
    }
    const triggerElement = findControlledTrigger(contentRef.current);
    backdropElement.style.clipPath =
      buildTriggerCutoutClipPath(triggerElement) ?? '';
  };

  const setBackdropRef = (node: HTMLDivElement | null) => {
    backdropRef.current = node;
    if (node) {
      syncBackdropClipPath();
    }
  };

  const setContentRef = (node: HTMLDivElement | null) => {
    contentRef.current = node;
    if (node) {
      syncBackdropClipPath();
    }
  };

  useEffect(() => {
    if (!open) {
      return;
    }
    syncBackdropClipPath();
    window.addEventListener('resize', syncBackdropClipPath);
    const visualViewport = window.visualViewport;
    visualViewport?.addEventListener('resize', syncBackdropClipPath);
    visualViewport?.addEventListener('scroll', syncBackdropClipPath);
    return () => {
      window.removeEventListener('resize', syncBackdropClipPath);
      visualViewport?.removeEventListener('resize', syncBackdropClipPath);
      visualViewport?.removeEventListener('scroll', syncBackdropClipPath);
    };
  }, [open]);
  const handleOpenChange = (nextOpen: boolean) => {
    if (controlledOpen === undefined) {
      setUncontrolledOpen(nextOpen);
    }
    onOpenChange?.(nextOpen);
  };
  const handleOpenAutoFocus = (event: Event) => {
    event.preventDefault();
    contentRef.current?.focus({ preventScroll: true });
  };
  const handleBackdropPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
  };
  const handleBackdropMouseDown = (event: MouseEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
  };
  const handleBackdropClick = (event: MouseEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    handleOpenChange(false);
  };
  const handlePointerDownOutside = (event: PointerDownOutsideEvent) => {
    if (
      event.target instanceof Element &&
      event.target.closest('.settings-popover-backdrop')
    ) {
      event.preventDefault();
    }
  };
  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (
      event.key !== 'Tab' ||
      !event.shiftKey ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      !contentRef.current ||
      document.activeElement !== contentRef.current
    ) {
      return;
    }
    const tabbables = getVisibleTabbableDescendants(contentRef.current);
    const lastTabbable = tabbables.at(-1);
    if (!lastTabbable) {
      return;
    }
    event.preventDefault();
    lastTabbable.focus();
  };
  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      {open && (
        <PopoverPortal>
          <div
            ref={setBackdropRef}
            className="settings-popover-backdrop"
            aria-hidden="true"
            onPointerDown={handleBackdropPointerDown}
            onMouseDown={handleBackdropMouseDown}
            onClick={handleBackdropClick}
          />
        </PopoverPortal>
      )}
      <PopoverPortal>
        <PopoverContent
          ref={setContentRef}
          tabIndex={-1}
          aria-labelledby={labelledBy ?? headingId}
          onOpenAutoFocus={handleOpenAutoFocus}
          onPointerDownOutside={handlePointerDownOutside}
          onKeyDown={handleKeyDown}
          align="end"
          className="settings-panel"
          sideOffset={8}
          collisionPadding={16}>
          {!labelledBy && (
            <PopoverHeader id={headingId} className="settings-heading">
              Impostazioni Tacitus
            </PopoverHeader>
          )}
          {children}
        </PopoverContent>
      </PopoverPortal>
    </Popover>
  );
};
