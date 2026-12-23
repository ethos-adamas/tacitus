import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type ChangeEvent,
  type FocusEvent as ReactFocusEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from 'react';
import { FileText, ImagePlus, Paperclip, UserPlus } from 'lucide-react';
import type { GroupId } from '../../domain/gruppi';
import type { TacitusId } from '../../domain/tacitusId';
import { Button } from '../kit/Button';
import { ShareContactPicker } from './SharedContactCard';

const HOVER_CLOSE_DELAY_MS = 140;

export type ShareContactAttachmentConfig = (
  | { scope: 'contatto'; targetId: TacitusId }
  | { scope: 'gruppo'; targetId: GroupId }
) & {
  disabled: boolean;
  title?: string;
};

type AttachmentMenuProps = {
  photosDisabled: boolean;
  photoTitle?: string;
  photoInputRef?: RefObject<HTMLInputElement | null>;
  onFiles: (files: File[]) => void;
  filesDisabled: boolean;
  fileTitle?: string;
  onFile: (file: File) => void;
  shareContact?: ShareContactAttachmentConfig;
};

const getEnabledMenuItems = (
  container: HTMLDivElement | null,
): HTMLButtonElement[] => {
  if (!container) return [];
  return Array.from(
    container.querySelectorAll<HTMLButtonElement>(
      '[role="menuitem"]:not(:disabled)',
    ),
  );
};

const AttachmentMenu = ({
  fileTitle,
  filesDisabled,
  onFile,
  onFiles,
  photoInputRef,
  photoTitle,
  photosDisabled,
  shareContact,
}: AttachmentMenuProps) => {
  const menuId = useId();
  const [open, setOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const internalPhotoInputRef = useRef<HTMLInputElement>(null);
  const activePhotoInputRef = photoInputRef ?? internalPhotoInputRef;
  const fileInputRef = useRef<HTMLInputElement>(null);
  const closeTimerRef = useRef<number | undefined>(undefined);
  const openedByHoverRef = useRef(false);
  const pinnedOpenRef = useRef(false);
  const lastTriggerPointerTypeRef = useRef<string | undefined>(undefined);
  const pendingFocusRef = useRef<'first' | 'last' | undefined>(undefined);

  const shareDisabled = !shareContact || shareContact.disabled;
  const allDisabled = photosDisabled && filesDisabled && shareDisabled;
  const [prevAllDisabled, setPrevAllDisabled] = useState(allDisabled);
  if (prevAllDisabled !== allDisabled) {
    setPrevAllDisabled(allDisabled);
    if (allDisabled && open) {
      setOpen(false);
    }
  }
  const [prevShareDisabled, setPrevShareDisabled] = useState(shareDisabled);
  if (prevShareDisabled !== shareDisabled) {
    setPrevShareDisabled(shareDisabled);
    if (shareDisabled && shareOpen) {
      setShareOpen(false);
    }
  }
  const menuOpen = open && !allDisabled;
  const effectiveShareOpen = shareOpen && !shareDisabled;

  const clearCloseTimer = useCallback(() => {
    if (closeTimerRef.current !== undefined) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = undefined;
    }
  }, []);

  const closeMenu = useCallback(() => {
    clearCloseTimer();
    openedByHoverRef.current = false;
    pinnedOpenRef.current = false;
    pendingFocusRef.current = undefined;
    setOpen(false);
  }, [clearCloseTimer]);

  const scheduleHoverClose = useCallback(() => {
    clearCloseTimer();
    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = undefined;
      openedByHoverRef.current = false;
      pinnedOpenRef.current = false;
      setOpen(false);
    }, HOVER_CLOSE_DELAY_MS);
  }, [clearCloseTimer]);

  const focusMenuItem = useCallback((position: 'first' | 'last') => {
    const items = getEnabledMenuItems(menuRef.current);
    if (items.length === 0) return;
    const target = position === 'first' ? items[0] : items[items.length - 1];
    target.focus({ preventScroll: true });
  }, []);

  useEffect(() => clearCloseTimer, [clearCloseTimer]);

  useEffect(() => {
    if (!allDisabled) return;
    clearCloseTimer();
    openedByHoverRef.current = false;
    pinnedOpenRef.current = false;
    pendingFocusRef.current = undefined;
  }, [allDisabled, clearCloseTimer]);

  useEffect(() => {
    if (!menuOpen || !pendingFocusRef.current) return;
    const target = pendingFocusRef.current;
    pendingFocusRef.current = undefined;
    focusMenuItem(target);
  }, [focusMenuItem, menuOpen]);

  useEffect(() => {
    if (!menuOpen) return undefined;

    const handleOutsidePointerDown = (event: PointerEvent) => {
      if (
        event.target instanceof Node &&
        !containerRef.current?.contains(event.target)
      ) {
        closeMenu();
      }
    };

    const handleDocumentKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      const focusInsideMenu =
        document.activeElement instanceof Node &&
        Boolean(containerRef.current?.contains(document.activeElement));
      event.preventDefault();
      event.stopPropagation();
      closeMenu();
      if (focusInsideMenu) {
        triggerRef.current?.focus({ preventScroll: true });
      }
    };

    document.addEventListener('pointerdown', handleOutsidePointerDown, true);
    document.addEventListener('keydown', handleDocumentKeyDown, true);
    return () => {
      document.removeEventListener(
        'pointerdown',
        handleOutsidePointerDown,
        true,
      );
      document.removeEventListener('keydown', handleDocumentKeyDown, true);
    };
  }, [closeMenu, menuOpen]);

  const handlePointerEnter = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.pointerType !== 'mouse' || allDisabled) return;
    clearCloseTimer();
    if (!menuOpen) {
      openedByHoverRef.current = true;
      pinnedOpenRef.current = false;
      setOpen(true);
    }
  };

  const handlePointerLeave = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.pointerType !== 'mouse') return;
    if (!menuOpen || pinnedOpenRef.current) return;
    if (
      document.activeElement instanceof Node &&
      menuRef.current?.contains(document.activeElement)
    ) {
      return;
    }
    scheduleHoverClose();
  };

  const handleContainerFocus = () => {
    clearCloseTimer();
  };

  const handleContainerBlur = (event: ReactFocusEvent<HTMLDivElement>) => {
    if (
      menuOpen &&
      event.relatedTarget instanceof Node &&
      !containerRef.current?.contains(event.relatedTarget)
    ) {
      closeMenu();
    }
  };

  const handleTriggerPointerDown = (
    event: ReactPointerEvent<HTMLButtonElement>,
  ) => {
    lastTriggerPointerTypeRef.current = event.pointerType;
  };

  const handleTriggerClick = () => {
    const pointerType = lastTriggerPointerTypeRef.current;
    lastTriggerPointerTypeRef.current = undefined;
    if (allDisabled) return;
    if (menuOpen) {
      if (openedByHoverRef.current && pointerType !== 'touch') {
        clearCloseTimer();
        openedByHoverRef.current = false;
        pinnedOpenRef.current = true;
        return;
      }
      closeMenu();
      return;
    }
    clearCloseTimer();
    openedByHoverRef.current = false;
    pinnedOpenRef.current = true;
    setOpen(true);
  };

  const handleTriggerKeyDown = (
    event: ReactKeyboardEvent<HTMLButtonElement>,
  ) => {
    if (allDisabled) return;
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      if (menuOpen) {
        closeMenu();
      } else {
        clearCloseTimer();
        openedByHoverRef.current = false;
        pinnedOpenRef.current = true;
        setOpen(true);
      }
      return;
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (menuOpen) {
        focusMenuItem('first');
      } else {
        clearCloseTimer();
        openedByHoverRef.current = false;
        pinnedOpenRef.current = true;
        pendingFocusRef.current = 'first';
        setOpen(true);
      }
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (menuOpen) {
        focusMenuItem('last');
      } else {
        clearCloseTimer();
        openedByHoverRef.current = false;
        pinnedOpenRef.current = true;
        pendingFocusRef.current = 'last';
        setOpen(true);
      }
      return;
    }
    if (event.key === 'Home' && menuOpen) {
      event.preventDefault();
      focusMenuItem('first');
      return;
    }
    if (event.key === 'End' && menuOpen) {
      event.preventDefault();
      focusMenuItem('last');
    }
  };

  const handleMenuKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const items = getEnabledMenuItems(menuRef.current);
    if (items.length === 0) return;

    const activeIndex = items.findIndex(
      item => item === document.activeElement,
    );

    if (event.key === 'ArrowDown') {
      event.preventDefault();
      const nextIndex = activeIndex < 0 ? 0 : (activeIndex + 1) % items.length;
      items[nextIndex].focus({ preventScroll: true });
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      const nextIndex = activeIndex <= 0 ? items.length - 1 : activeIndex - 1;
      items[nextIndex].focus({ preventScroll: true });
    } else if (event.key === 'Home') {
      event.preventDefault();
      items[0].focus({ preventScroll: true });
    } else if (event.key === 'End') {
      event.preventDefault();
      items[items.length - 1].focus({ preventScroll: true });
    }
  };

  const handleChoosePhoto = () => {
    if (photosDisabled) return;
    closeMenu();
    activePhotoInputRef.current?.click();
  };

  const handleChooseFile = () => {
    if (filesDisabled) return;
    closeMenu();
    fileInputRef.current?.click();
  };

  const handleOpenShareContact = () => {
    if (shareDisabled) return;
    closeMenu();
    setShareOpen(true);
  };

  const handleShareCloseAutoFocus = (event: Event) => {
    event.preventDefault();
    triggerRef.current?.focus({ preventScroll: true });
  };

  const handlePhotoInputChange = (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? []);
    event.target.value = '';
    if (files.length) onFiles(files);
  };

  const handleFileInputChange = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (file) onFile(file);
  };

  return (
    <div
      ref={containerRef}
      className="attachment-menu"
      onPointerEnter={handlePointerEnter}
      onPointerLeave={handlePointerLeave}
      onFocus={handleContainerFocus}
      onBlur={handleContainerBlur}>
      <Button
        ref={triggerRef}
        type="button"
        variant="ghost"
        className="icon-button attachment-menu-trigger"
        disabled={allDisabled}
        aria-label="Allega"
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        aria-controls={menuOpen ? menuId : undefined}
        title="Allega"
        onPointerDown={handleTriggerPointerDown}
        onClick={handleTriggerClick}
        onKeyDown={handleTriggerKeyDown}>
        <Paperclip size={20} aria-hidden="true" />
      </Button>

      {menuOpen && (
        <div
          ref={menuRef}
          id={menuId}
          role="menu"
          aria-label="Opzioni allegato"
          className="attachment-menu-popover"
          onKeyDown={handleMenuKeyDown}>
          <Button
            type="button"
            variant="ghost"
            role="menuitem"
            className="attachment-menu-item"
            disabled={photosDisabled}
            aria-label="Aggiungi foto"
            title={photoTitle ?? 'Aggiungi foto'}
            onClick={handleChoosePhoto}>
            <ImagePlus size={18} aria-hidden="true" />
            <span>Foto</span>
          </Button>
          <Button
            type="button"
            variant="ghost"
            role="menuitem"
            className="attachment-menu-item"
            disabled={filesDisabled}
            aria-label="Allega file"
            title={fileTitle ?? 'Allega file'}
            onClick={handleChooseFile}>
            <FileText size={18} aria-hidden="true" />
            <span>File</span>
          </Button>
          {shareContact && (
            <Button
              type="button"
              variant="ghost"
              role="menuitem"
              className="attachment-menu-item"
              disabled={shareContact.disabled}
              aria-label="Condividi contatto"
              title={shareContact.title ?? 'Condividi un contatto'}
              onClick={handleOpenShareContact}>
              <UserPlus size={18} aria-hidden="true" />
              <span>Contatto</span>
            </Button>
          )}
        </div>
      )}

      <input
        ref={activePhotoInputRef}
        className="photo-picker-input"
        aria-label="Scegli foto"
        type="file"
        accept="image/jpeg,image/png,image/webp"
        multiple
        disabled={photosDisabled}
        onChange={handlePhotoInputChange}
      />
      <input
        ref={fileInputRef}
        className="photo-picker-input"
        aria-label="Scegli file"
        type="file"
        disabled={filesDisabled}
        onChange={handleFileInputChange}
      />
      {shareContact && (
        <ShareContactPicker
          {...(shareContact.scope === 'gruppo'
            ? { scope: 'gruppo', targetId: shareContact.targetId }
            : { scope: 'contatto', targetId: shareContact.targetId })}
          disabled={shareContact.disabled}
          title={shareContact.title}
          open={effectiveShareOpen}
          onOpenChange={setShareOpen}
          onCloseAutoFocus={handleShareCloseAutoFocus}
          trigger={null}
        />
      )}
    </div>
  );
};

export default AttachmentMenu;
