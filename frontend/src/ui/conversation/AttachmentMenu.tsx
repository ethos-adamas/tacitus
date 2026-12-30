import {
  useCallback,
  useEffect,
  useId,
  useImperativeHandle,
  useRef,
  useState,
  type ChangeEvent,
  type FocusEvent as ReactFocusEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from 'react';
import {
  Camera,
  Video,
  Sticker,
  ChartNoAxesColumn,
  FileText,
  ImagePlus,
  Paperclip,
  UserPlus,
} from 'lucide-react';
import type { GroupId } from '../../domain/gruppi';
import { pickerFileKind } from '../../domain/sticker';
import type { TacitusId } from '../../domain/tacitusId';
import { PHOTO_TYPES } from '../../infrastructure/album/album';
import { Button } from '../kit/Button';
import {
  MAX_GROUP_FILE_BYTES,
  MAX_FILE_BYTES,
  type FileKind,
} from '../../domain/messaggi';
import { useOpenStickers } from '../emoji/openStickers';
import { CameraCapture } from './CameraCapture';
import { VideoDraft } from './VideoDraft';
import { StickerPicker } from './StickerPicker';
import { PollDialog } from './PollDialog';
import { ShareContactPicker } from './SharedContactCard';

const HOVER_CLOSE_DELAY_MS = 140;

export type SendAttachment = (
  file: File,
  caption?: string,
  kind?: FileKind,
) => void | Promise<boolean>;

export type PreviewVideoDrop = (files: File[], asDocument: boolean) => boolean;

type VideoSelection = { files: File[]; asDocument: boolean };

const videoFile = (file: File) => {
  // iOS exports and some desktop file pickers omit the MIME for QuickTime files.
  if (
    /\.mov$/i.test(file.name) &&
    ['', 'application/octet-stream', 'video/mov', 'video/x-quicktime'].includes(
      file.type,
    )
  )
    return new File([file], file.name, {
      type: 'video/quicktime',
      lastModified: file.lastModified,
    });
  return file;
};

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
  videoDropRef?: RefObject<PreviewVideoDrop | null>;
  onFiles: (files: File[]) => void;
  filesDisabled: boolean;
  fileTitle?: string;
  onFile: SendAttachment;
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
  videoDropRef,
}: AttachmentMenuProps) => {
  const menuId = useId();
  const [open, setOpen] = useState(false);
  const videoInputRef = useRef<HTMLInputElement>(null);
  const [media, setMedia] = useState<VideoSelection | 'camera' | 'stickers'>();
  const showStickers = useOpenStickers();
  const maxBytes =
    shareContact?.scope === 'gruppo' ? MAX_GROUP_FILE_BYTES : MAX_FILE_BYTES;
  const [pollOpen, setPollOpen] = useState(false);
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

  const openPoll = () => {
    closeMenu();
    setPollOpen(true);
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

  const closeMedia = () => setMedia(undefined);
  const chooseVideo = () => {
    closeMenu();
    videoInputRef.current?.click();
  };
  const openCamera = () => {
    closeMenu();
    setMedia('camera');
  };
  const openStickers = () => {
    closeMenu();
    if (showStickers) showStickers();
    else setMedia('stickers');
  };
  const capturePhoto = (photos: File[]) => {
    closeMedia();
    onFiles(photos);
  };
  const chooseSticker = (file: File) => {
    closeMedia();
    onFile(file, undefined, pickerFileKind(file.type));
  };
  const addVideos = useCallback((files: File[], asDocument = false) => {
    setMedia(previous =>
      typeof previous === 'object'
        ? { ...previous, files: [...previous.files, ...files] }
        : { files, asDocument },
    );
  }, []);
  useImperativeHandle(
    videoDropRef,
    () => (files, asDocument) => {
      const videos = files.map(videoFile);
      if (!videos.every(file => file.type.startsWith('video/'))) return false;
      closeMenu();
      addVideos(videos, asDocument);
      return true;
    },
    [addVideos, closeMenu],
  );
  const captureVideo = (file: File) => addVideos([file]);
  const changeVideos = (files: File[]) => {
    if (typeof media === 'object') setMedia({ ...media, files });
  };
  const handleVideoInputChange = (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.currentTarget.files ?? [], videoFile);
    event.currentTarget.value = '';
    if (!files.length || filesDisabled) return;
    addVideos(files);
  };
  const handleFileInputChange = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file || filesDisabled) return;
    const picked = videoFile(file);
    if (picked.type.startsWith('video/')) captureVideo(picked);
    else onFile(picked);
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
          <Button
            variant="ghost"
            className="attachment-menu-item"
            role="menuitem"
            disabled={filesDisabled}
            aria-label="Video"
            onClick={chooseVideo}>
            <Video size={18} />
            <span>Video</span>
          </Button>
          <Button
            variant="ghost"
            className="attachment-menu-item"
            role="menuitem"
            disabled={photosDisabled || filesDisabled}
            aria-label="Fotocamera"
            onClick={openCamera}>
            <Camera size={18} />
            <span>Fotocamera</span>
          </Button>
          <Button
            variant="ghost"
            className="attachment-menu-item"
            role="menuitem"
            disabled={filesDisabled}
            aria-label="Adesivi e GIF"
            onClick={openStickers}>
            <Sticker size={18} />
            <span>Adesivi e GIF</span>
          </Button>
          {shareContact?.scope === 'gruppo' && (
            <Button
              variant="ghost"
              className="attachment-menu-item"
              role="menuitem"
              disabled={shareDisabled}
              aria-label="Sondaggio"
              onClick={openPoll}>
              <ChartNoAxesColumn size={18} />
              <span>Sondaggio</span>
            </Button>
          )}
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
        ref={videoInputRef}
        className="photo-picker-input"
        aria-label="Scegli video"
        type="file"
        accept="video/mp4,video/webm,video/quicktime,video/ogg,.mov"
        multiple
        onChange={handleVideoInputChange}
        disabled={filesDisabled}
      />
      {media === 'camera' && !filesDisabled && !photosDisabled && (
        <CameraCapture
          onClose={closeMedia}
          maxBytes={maxBytes}
          onPhoto={capturePhoto}
          onVideo={captureVideo}
        />
      )}
      {media === 'stickers' && !filesDisabled && (
        <StickerPicker onClose={closeMedia} onChoose={chooseSticker} />
      )}
      {typeof media === 'object' && (
        <VideoDraft
          files={media.files}
          initiallyAsDocument={media.asDocument}
          onFilesChange={changeVideos}
          onAdd={chooseVideo}
          maxBytes={maxBytes}
          onCloseAutoFocus={handleShareCloseAutoFocus}
          onClose={closeMedia}
          onSend={onFile}
          disabled={filesDisabled}
          personal={!shareContact}
        />
      )}
      <input
        ref={activePhotoInputRef}
        className="photo-picker-input"
        aria-label="Scegli foto"
        type="file"
        accept={PHOTO_TYPES.join(',')}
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
      {shareContact?.scope === 'gruppo' && !shareDisabled && (
        <PollDialog
          groupId={shareContact.targetId}
          open={pollOpen}
          onOpenChange={setPollOpen}
          onCloseAutoFocus={handleShareCloseAutoFocus}
        />
      )}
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
