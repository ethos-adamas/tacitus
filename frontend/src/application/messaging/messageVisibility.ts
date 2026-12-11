export type MessageVisibilityPort = Readonly<{
  isMessageVisibleInViewport: (
    isActiveChat: boolean,
    targetMessageId: string,
  ) => boolean;
}>;

export const createDomMessageVisibilityPort = (): MessageVisibilityPort => ({
  isMessageVisibleInViewport: (isActiveChat, targetMessageId) => {
    if (!isActiveChat) return false;
    if (
      typeof document === 'undefined' ||
      document.visibilityState !== 'visible'
    ) {
      return false;
    }
    const container = document.querySelector<HTMLElement>('.messages');
    if (!container) return true;
    let target: HTMLElement | undefined;
    for (const node of container.querySelectorAll<HTMLElement>(
      '[data-message-id]',
    )) {
      if (node.dataset.messageId === targetMessageId) {
        target = node;
        break;
      }
    }
    if (!target) return false;
    const containerRect = container.getBoundingClientRect();
    if (containerRect.height <= 0) return true;
    const nodeRect = target.getBoundingClientRect();
    return (
      nodeRect.bottom > containerRect.top && nodeRect.top < containerRect.bottom
    );
  },
});

const defaultPort = createDomMessageVisibilityPort();
let activePort: MessageVisibilityPort = defaultPort;

export const setMessageVisibilityPort = (
  port?: MessageVisibilityPort,
): void => {
  activePort = port ?? defaultPort;
};

export const isMessageVisibleInRealtime = (
  isActiveChat: boolean,
  targetMessageId: string,
): boolean =>
  activePort.isMessageVisibleInViewport(isActiveChat, targetMessageId);
