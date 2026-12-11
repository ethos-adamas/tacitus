export const findMessageNode = (
  container: HTMLElement | null,
  messageId: string,
): HTMLElement | undefined => {
  if (!container) return undefined;
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
    return (
      container.querySelector<HTMLElement>(
        `[data-message-id="${CSS.escape(messageId)}"]`,
      ) ?? undefined
    );
  }
  const nodes = container.querySelectorAll<HTMLElement>('[data-message-id]');
  for (const node of nodes) {
    if (node.dataset.messageId === messageId) return node;
  }
  return undefined;
};
