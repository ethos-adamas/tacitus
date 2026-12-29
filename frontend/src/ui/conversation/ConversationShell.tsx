import {
  lazy,
  Suspense,
  useCallback,
  useContext,
  useEffect,
  useId,
  useSyncExternalStore,
  type ReactNode,
  type RefObject,
} from 'react';
import { ArrowLeft, Search, Undo2 } from 'lucide-react';
import { ReactReduxContext } from 'react-redux';
import type { RootState } from '../../application/store/rootReducer';
import type { MessaggioGruppo } from '../../domain/gruppi';
import type { Messaggio, RiferimentoRisposta } from '../../domain/messaggi';
import type { Tema } from '../../domain/preferenze';
import type { Photo } from '../kit/PhotoViewer';
import { Button } from '../kit/Button';
import ChatSearchBar from './ChatSearchBar';
import { SelectionBar, ForwardDialog } from './MessageActions';
import type { MessageActions } from './useMessageActions';
import MessageContextMenu from './MessageContextMenu';
import NewMessagesButton from './NewMessagesButton';
import UnreadReactionButton from './UnreadReactionButton';
import type { MessageContextTarget } from './useMessageContextTrigger';

const PhotoViewer = lazy(() => import('../kit/PhotoViewer'));

const usePendingContactRequestsCount = (): number => {
  const context = useContext(ReactReduxContext);
  const store = context?.store;
  const subscribe = useCallback(
    (onStoreChange: () => void) =>
      store ? store.subscribe(onStoreChange) : () => undefined,
    [store],
  );
  const getSnapshot = useCallback(() => {
    if (!store) return 0;
    const state = store.getState() as Partial<RootState>;
    return Object.keys(state.relazioni?.richiesteRicevute ?? {}).length;
  }, [store]);
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
};

export type ConversationShellTimeline = {
  actions?: MessageActions;
  messagesRef: RefObject<HTMLDivElement | null>;
  searchOpen: boolean;
  searchQuery: string;
  searchHitsCount: number;
  boundedSearchIndex: number;
  searchFocusTrigger: number;
  openSearch: () => void;
  closeSearch: () => void;
  handleSearchQueryChange: (value: string) => void;
  handleSearchPrevious: () => void;
  handleSearchNext: () => void;
  hasOlder: boolean;
  hasNewer: boolean;
  loadOlder: () => void;
  loadNewer: () => void;
  showScrollToBottom: boolean;
  newMessagesCount: number;
  jumpToBottom: () => void;
  returnToPosition?: () => void;
  activeTarget?: MessageContextTarget;
  focusedPhotoIndex?: number;
  handleCopyFocusedImage?: (src: string) => void;
  registerReplyHandler?: (
    handler: ((message: Messaggio | MessaggioGruppo) => void) | undefined,
  ) => void;
  closeMenu: () => void;
  handleBackdropClick: (isTrusted: boolean) => void;
  photos: readonly Photo[];
  selectedIndex: number;
  showPhoto: (index: number) => void;
  closePhoto: () => void;
};

export type ConversationShellContextMenu = {
  message?: Messaggio | MessaggioGruppo;
  senderLabel?: string;
  replyQuote?: { replyTo: RiferimentoRisposta; authorName: string };
  albumImages?: readonly string[];
  ownReaction?: string;
  theme: Tema;
  onReact: (messageId: string, emoji: string | null) => void;
  onReply: (message: Messaggio | MessaggioGruppo) => void;
  onCopyImage?: (src: string) => void;
  isPinned?: boolean;
  pinDisabled?: boolean;
  onTogglePin?: (message: Messaggio | MessaggioGruppo) => void;
};

type ConversationShellProps = {
  headerField: number;
  onBack: () => void;
  avatar: ReactNode;
  titleTrigger: ReactNode;
  subtitle: ReactNode;
  headerExtraActions?: ReactNode;
  settingsTrigger: ReactNode;
  settingsDialog?: ReactNode;
  callStage?: ReactNode;
  pinnedBanner?: ReactNode;
  emptyText: string;
  isEmpty: boolean;
  timeline: ConversationShellTimeline;
  history: ReactNode;
  pendingRequestsCount?: number;
  unreadReactionCount?: number;
  onJumpUnreadReaction?: () => void;
  contextMenu: ConversationShellContextMenu;
  composerPrefix?: ReactNode;
  composer: ReactNode;
};

export const ConversationShell = ({
  avatar,
  callStage,
  composer,
  composerPrefix,
  contextMenu,
  emptyText,
  headerExtraActions,
  headerField,
  history,
  isEmpty,
  onBack,
  onJumpUnreadReaction,
  pendingRequestsCount,
  pinnedBanner,
  settingsDialog,
  settingsTrigger,
  subtitle,
  timeline,
  titleTrigger,
  unreadReactionCount = 0,
}: ConversationShellProps) => {
  const { registerReplyHandler } = timeline;
  const pendingBadgeDescId = useId();
  const storePendingRequestsCount = usePendingContactRequestsCount();
  const effectivePendingRequestsCount =
    pendingRequestsCount ?? storePendingRequestsCount;
  const backTitle =
    effectivePendingRequestsCount > 0
      ? `Torna alle conversazioni (${effectivePendingRequestsCount} ${effectivePendingRequestsCount === 1 ? 'richiesta di contatto' : 'richieste di contatto'})`
      : 'Torna alle conversazioni';

  useEffect(() => {
    registerReplyHandler?.(contextMenu.onReply);
    return () => {
      registerReplyHandler?.(undefined);
    };
  }, [contextMenu.onReply, registerReplyHandler]);

  return (
    <>
      <div className="conversation-title" data-field={headerField}>
        <Button
          variant="ghost"
          className="back icon-button"
          onClick={onBack}
          aria-label="Torna alle conversazioni"
          aria-describedby={
            effectivePendingRequestsCount > 0 ? pendingBadgeDescId : undefined
          }
          title={backTitle}>
          <ArrowLeft size={22} aria-hidden="true" />
          {effectivePendingRequestsCount > 0 && (
            <span className="back-requests-badge" aria-hidden="true">
              {effectivePendingRequestsCount}
            </span>
          )}
        </Button>
        {effectivePendingRequestsCount > 0 && (
          <span id={pendingBadgeDescId} className="sr-only">
            {backTitle}
          </span>
        )}
        <span data-private className="avatar" aria-hidden="true">
          {avatar}
        </span>
        <div data-private className="conversation-heading">
          <h2 className="group-title-heading">{titleTrigger}</h2>
          {subtitle}
        </div>
        {headerExtraActions}
        <Button
          type="button"
          variant="ghost"
          className="chat-search-trigger icon-button"
          onClick={timeline.openSearch}
          aria-label="Cerca nella conversazione"
          title="Cerca nella conversazione (Ctrl+F)">
          <Search size={20} aria-hidden="true" />
        </Button>
        {settingsTrigger}
        {settingsDialog}
      </div>

      <div className="messages-area">
        {callStage}
        {pinnedBanner}
        {timeline.actions?.batch && <SelectionBar actions={timeline.actions} />}
        {timeline.searchOpen && (
          <ChatSearchBar
            query={timeline.searchQuery}
            totalMatches={timeline.searchHitsCount}
            activeIndex={timeline.boundedSearchIndex}
            focusTrigger={timeline.searchFocusTrigger}
            onQueryChange={timeline.handleSearchQueryChange}
            onPrevious={timeline.handleSearchPrevious}
            onNext={timeline.handleSearchNext}
            onClose={timeline.closeSearch}
          />
        )}
        <div className="messages" ref={timeline.messagesRef}>
          {isEmpty && <p className="empty">{emptyText}</p>}
          {timeline.hasOlder && (
            <div className="history-window-control">
              <Button
                type="button"
                variant="ghost"
                onClick={timeline.loadOlder}>
                Carica messaggi precedenti
              </Button>
            </div>
          )}
          {history}
          {timeline.hasNewer && (
            <div className="history-window-control">
              <Button
                type="button"
                variant="ghost"
                onClick={timeline.loadNewer}>
                Carica messaggi successivi
              </Button>
            </div>
          )}
        </div>
        {(timeline.returnToPosition ||
          unreadReactionCount > 0 ||
          timeline.showScrollToBottom) && (
          <div className="chat-jump-stack">
            {timeline.returnToPosition && (
              <Button
                variant="ghost"
                type="button"
                className="new-messages-jump"
                aria-label="Torna alla posizione precedente"
                title="Torna alla posizione precedente"
                onClick={timeline.returnToPosition}>
                <Undo2 size={20} />
              </Button>
            )}
            {unreadReactionCount > 0 && onJumpUnreadReaction && (
              <UnreadReactionButton
                count={unreadReactionCount}
                onClick={onJumpUnreadReaction}
              />
            )}
            <NewMessagesButton
              count={timeline.newMessagesCount}
              visible={timeline.showScrollToBottom}
              onClick={timeline.jumpToBottom}
            />
          </div>
        )}
      </div>

      {timeline.actions?.forward && (
        <ForwardDialog actions={timeline.actions} />
      )}
      <MessageContextMenu
        actions={
          contextMenu.message && timeline.actions?.menu(contextMenu.message)
        }
        target={timeline.activeTarget}
        message={contextMenu.message}
        senderLabel={contextMenu.senderLabel}
        replyQuote={contextMenu.replyQuote}
        albumImages={contextMenu.albumImages}
        clickedPhotoIndex={timeline.focusedPhotoIndex}
        ownReaction={contextMenu.ownReaction}
        theme={contextMenu.theme}
        onReact={contextMenu.onReact}
        onReply={contextMenu.onReply}
        onCopyImage={contextMenu.onCopyImage ?? timeline.handleCopyFocusedImage}
        isPinned={contextMenu.isPinned}
        pinDisabled={contextMenu.pinDisabled}
        onTogglePin={contextMenu.onTogglePin}
        onClose={timeline.closeMenu}
        onBackdropDismiss={timeline.handleBackdropClick}
      />

      {timeline.selectedIndex !== -1 && (
        <Suspense fallback={null}>
          <PhotoViewer
            photos={timeline.photos}
            index={timeline.selectedIndex}
            onIndexChange={timeline.showPhoto}
            onClose={timeline.closePhoto}
          />
        </Suspense>
      )}

      <div className="conversation-composer">
        {composerPrefix}
        {composer}
      </div>
    </>
  );
};

export default ConversationShell;
