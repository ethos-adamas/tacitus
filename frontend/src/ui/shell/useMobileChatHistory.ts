import { useLayoutEffect, useRef } from 'react';
import type { MobileChatScope } from './useMobileSwipeNavigation';

const CHAT_ENTRY = 'tacitus:mobile-chat';

type MobileChatHistoryParams = {
  mobile: boolean;
  activeScope?: MobileChatScope;
  onClose: () => void;
  onReopen: (scope: MobileChatScope) => void;
};

export const useMobileChatHistory = ({
  mobile,
  activeScope,
  onClose,
  onReopen,
}: MobileChatHistoryParams) => {
  const returningToList = useRef(false);
  const forwardScope = useRef<MobileChatScope | undefined>(undefined);
  useLayoutEffect(() => {
    const { history } = window;
    const showChat = mobile && activeScope !== undefined;
    // Keep chat identifiers in memory only, never in the URL or history.state.
    if (showChat) forwardScope.current = activeScope;

    const syncHistory = () => {
      if (returningToList.current) return;
      if (showChat && history.state !== CHAT_ENTRY) {
        history.pushState(CHAT_ENTRY, '');
      } else if (!showChat && history.state === CHAT_ENTRY) {
        returningToList.current = true;
        history.back();
      }
    };

    const handlePopState = (event: PopStateEvent) => {
      // The app's Back action is asynchronous. A new chat may already be open.
      if (returningToList.current) {
        returningToList.current = false;
        syncHistory();
      } else if (showChat && event.state !== CHAT_ENTRY) {
        onClose();
      } else if (mobile && event.state === CHAT_ENTRY && forwardScope.current) {
        onReopen(forwardScope.current);
      }
    };
    window.addEventListener('popstate', handlePopState);
    syncHistory();
    return () => window.removeEventListener('popstate', handlePopState);
  }, [mobile, activeScope, onClose, onReopen]);
};
