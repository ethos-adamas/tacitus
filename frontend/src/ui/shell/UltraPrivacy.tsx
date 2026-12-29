import { useLayoutEffect } from 'react';
import { useSelector } from '../../application/store/hooks';
import { installMessageDust } from './messageDust';

const messageSelector = '.messages .message[data-message-id]';
const revealLabel = 'Contenuto nascosto. Premi Invio per mostrarlo.';
const revealDuration = 12_000;

const protectMessages = () => {
  let revealed: HTMLElement | null = null;
  let timeout: number | undefined;
  const viewport =
    typeof IntersectionObserver === 'undefined'
      ? undefined
      : new IntersectionObserver(entries => {
          for (const entry of entries) {
            entry.target.toggleAttribute('data-in-view', entry.isIntersecting);
          }
        });

  const cover = (item: HTMLElement) => {
    const content = item.querySelector<HTMLElement>('.message-content');
    if (!content) return;
    item.removeAttribute('data-revealed');
    item.setAttribute('aria-label', revealLabel);
    item.tabIndex = 0;
    content.inert = true;
    content.setAttribute('aria-hidden', 'true');
    content.querySelectorAll('video').forEach(video => {
      if (!video.paused) video.pause();
    });
  };

  const uncover = (item: HTMLElement) => {
    item.removeAttribute('aria-label');
    const content = item.querySelector<HTMLElement>('.message-content');
    if (!content) return;
    content.inert = false;
    content.removeAttribute('aria-hidden');
  };

  const hide = () => {
    window.clearTimeout(timeout);
    if (revealed) cover(revealed);
    revealed = null;
  };

  const register = (item: HTMLElement) => {
    if (item === revealed) return;
    cover(item);
    if (viewport) viewport.observe(item);
    else item.setAttribute('data-in-view', '');
  };

  const guard = (event: Event) => {
    if (!(event.target instanceof Element)) return;
    const item = event.target.closest<HTMLElement>(messageSelector);
    if (item === revealed) return;
    hide();
    if (!item || event.target.closest('.message-selection')) return;

    // A covered link, photo or reply must never receive the revealing gesture.
    event.stopPropagation();
    if (event.type === 'pointerdown') return;
    event.preventDefault();
    if (event.type === 'contextmenu') return;
    revealed = item;
    uncover(item);
    item.setAttribute('data-revealed', '');
    timeout = window.setTimeout(hide, revealDuration);
  };

  const keyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape') hide();
    else if (
      (event.key === 'Enter' || event.key === ' ') &&
      event.target instanceof Element &&
      event.target.matches(messageSelector)
    ) {
      guard(event);
    }
  };

  document.body.setAttribute('data-ultra-privacy', '');
  document.querySelectorAll<HTMLElement>(messageSelector).forEach(register);

  // Observe only mounted rows. Removed rows may already have lost their
  // .messages ancestor when the window slides or a conversation closes.
  const observer = new MutationObserver(changes => {
    for (const change of changes) {
      if (change.type === 'attributes') {
        if (change.target === revealed) hide();
        continue;
      }
      change.removedNodes.forEach(node => {
        if (!(node instanceof HTMLElement)) return;
        if (revealed && node.contains(revealed)) hide();
        if (!viewport) return;
        if (node.matches('.message[data-message-id]')) viewport.unobserve(node);
        node
          .querySelectorAll('.message[data-message-id]')
          .forEach(row => viewport.unobserve(row));
      });
      change.addedNodes.forEach(node => {
        if (!(node instanceof HTMLElement)) return;
        if (node.matches(messageSelector)) register(node);
        node.querySelectorAll<HTMLElement>(messageSelector).forEach(register);
      });
    }
  });
  observer.observe(document.body, {
    subtree: true,
    childList: true,
    attributeFilter: ['data-private', 'data-message-id'],
  });
  document.addEventListener('pointerdown', guard, true);
  document.addEventListener('click', guard, true);
  document.addEventListener('contextmenu', guard, true);
  document.addEventListener('keydown', keyDown, true);
  document.addEventListener('visibilitychange', hide);
  window.addEventListener('blur', hide);
  window.addEventListener('pagehide', hide);
  return () => {
    observer.disconnect();
    viewport?.disconnect();
    hide();
    document.querySelectorAll<HTMLElement>(messageSelector).forEach(item => {
      uncover(item);
      item.removeAttribute('tabindex');
      item.removeAttribute('data-in-view');
    });
    document.body.removeAttribute('data-ultra-privacy');
    document.removeEventListener('pointerdown', guard, true);
    document.removeEventListener('click', guard, true);
    document.removeEventListener('contextmenu', guard, true);
    document.removeEventListener('keydown', keyDown, true);
    document.removeEventListener('visibilitychange', hide);
    window.removeEventListener('blur', hide);
    window.removeEventListener('pagehide', hide);
  };
};

export const UltraPrivacy = () => {
  const enabled = useSelector(state => state.preferenzeChat.ultraPrivacy);
  useLayoutEffect(() => (enabled ? protectMessages() : undefined), [enabled]);
  useLayoutEffect(
    () => (enabled ? installMessageDust() : undefined),
    [enabled],
  );
  return null;
};
