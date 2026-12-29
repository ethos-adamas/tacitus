import { useLayoutEffect } from 'react';
import { useSelector } from '../../application/store/hooks';

const selector = '[data-private]';
const revealLabel = 'Contenuto nascosto. Premi Invio per mostrarlo.';
const privateItem = (target: EventTarget | null) =>
  target instanceof Element ? target.closest<HTMLElement>(selector) : null;

// One document listener per gesture, including dialogs rendered through portals.
// Only the currently revealed node is held strongly, never the message history.
const protectContent = () => {
  let revealed: HTMLElement | null = null;
  let timeout: number | undefined;
  const labels = new WeakMap<
    HTMLElement,
    { title: string | null; label: string | null }
  >();
  const madeFocusable = new WeakSet<HTMLElement>();
  const mask = (item: HTMLElement) => {
    if (item === revealed) return;
    if (
      item.tabIndex < 0 &&
      !item.hasAttribute('tabindex') &&
      item.getAttribute('aria-hidden') !== 'true'
    ) {
      madeFocusable.add(item);
      item.tabIndex = 0;
    }
    const label = item.getAttribute('aria-label');
    const original = labels.get(item);
    labels.set(item, {
      title: item.getAttribute('title') ?? original?.title ?? null,
      label: label === revealLabel ? (original?.label ?? null) : label,
    });
    item.removeAttribute('title');
    if (label !== revealLabel) item.setAttribute('aria-label', revealLabel);
  };
  const restore = (item: HTMLElement) => {
    const original = labels.get(item);
    if (!original) return;
    if (original.title !== null) item.setAttribute('title', original.title);
    if (original.label !== null)
      item.setAttribute('aria-label', original.label);
    else item.removeAttribute('aria-label');
    labels.delete(item);
  };
  const hide = () => {
    window.clearTimeout(timeout);
    if (!revealed) return;
    const item = revealed;
    revealed = null;
    item.removeAttribute('data-revealed');
    mask(item);
  };
  const blur = () => {
    hide();
    document.body.setAttribute('data-privacy-background', '');
  };
  const focus = () => document.body.removeAttribute('data-privacy-background');
  const reveal = (item: HTMLElement) => {
    if (item === revealed) return;
    hide();
    revealed = item;
    restore(item);
    item.setAttribute('data-revealed', '');
  };
  const hover = (event: PointerEvent) => {
    if (event.pointerType !== 'mouse') return;
    const item = privateItem(event.target);
    if (item) reveal(item);
  };
  const leave = (event: PointerEvent | FocusEvent) => {
    if ('pointerType' in event && event.pointerType !== 'mouse') return;
    if (
      revealed &&
      privateItem(event.target) === revealed &&
      privateItem(event.relatedTarget) !== revealed
    )
      hide();
  };
  const guard = (event: Event) => {
    const item = privateItem(event.target);
    if (item === revealed) return;
    hide();
    if (!item) return;
    // Suppress long press, swipe and click on a covered action. Allow scrolling.
    event.stopPropagation();
    if (event.type === 'pointerdown') return;
    event.preventDefault();
    reveal(item);
    timeout = window.setTimeout(hide, 12_000);
  };
  const keyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape') hide();
    else if (event.key === 'Enter' || event.key === ' ') {
      if (privateItem(event.target)) guard(event);
    }
  };

  document.body.setAttribute('data-ultra-privacy', '');
  document.querySelectorAll<HTMLElement>(selector).forEach(mask);
  const observer = new MutationObserver(changes => {
    for (const change of changes) {
      if (
        change.type === 'attributes' &&
        change.target instanceof HTMLElement &&
        change.target.matches(selector)
      )
        mask(change.target);
      change.addedNodes.forEach(node => {
        if (!(node instanceof HTMLElement)) return;
        if (node.matches(selector)) mask(node);
        node.querySelectorAll<HTMLElement>(selector).forEach(mask);
      });
    }
    if (revealed && !revealed.isConnected) hide();
  });
  observer.observe(document.body, {
    subtree: true,
    childList: true,
    attributeFilter: ['title', 'aria-label'],
  });
  document.addEventListener('pointerover', hover, true);
  document.addEventListener('pointerout', leave, true);
  document.addEventListener('focusout', leave, true);
  document.addEventListener('pointerdown', guard, true);
  document.addEventListener('click', guard, true);
  document.addEventListener('contextmenu', guard, true);
  document.addEventListener('keydown', keyDown, true);
  document.addEventListener('visibilitychange', hide);
  window.addEventListener('blur', blur);
  window.addEventListener('focus', focus);
  window.addEventListener('pagehide', hide);
  return () => {
    observer.disconnect();
    hide();
    document.querySelectorAll<HTMLElement>(selector).forEach(item => {
      restore(item);
      if (madeFocusable.has(item)) item.removeAttribute('tabindex');
    });
    document.body.removeAttribute('data-ultra-privacy');
    document.removeEventListener('pointerover', hover, true);
    document.removeEventListener('pointerout', leave, true);
    document.removeEventListener('focusout', leave, true);
    document.removeEventListener('pointerdown', guard, true);
    document.removeEventListener('click', guard, true);
    document.removeEventListener('contextmenu', guard, true);
    document.removeEventListener('keydown', keyDown, true);
    document.removeEventListener('visibilitychange', hide);
    window.removeEventListener('blur', blur);
    window.removeEventListener('focus', focus);
    focus();
    window.removeEventListener('pagehide', hide);
  };
};

export const UltraPrivacy = () => {
  const enabled = useSelector(state => state.preferenzeChat.ultraPrivacy);
  useLayoutEffect(() => (enabled ? protectContent() : undefined), [enabled]);
  return null;
};
