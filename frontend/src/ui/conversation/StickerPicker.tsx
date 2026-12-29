import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
} from 'react';
import type { Tema } from '../../domain/preferenze';
import { EMOJI_DATA_SOURCE } from '../emoji/emoji';
import { StickerBrowser } from '../emoji/StickerBrowser';
import type { MediaTab } from '../emoji/stickerCatalog';
import { Button } from '../kit/Button';
import EmojiPicker from '../kit/EmojiPicker';
import { Modal } from '../kit/Modal';

type Tab = 'Emoji' | MediaTab;
const tabs: Tab[] = ['Emoji', 'Sticker', 'GIF'];
type Props = {
  onClose: () => void;
  onChoose?: (file: File) => void;
} & (
  | { initialTab: Tab; theme: Tema; onEmoji: (emoji: string) => void }
  | { initialTab?: never; theme?: never; onEmoji?: never }
);

export const StickerPicker = ({
  onClose,
  onChoose,
  initialTab = 'Sticker',
  onEmoji,
  theme,
}: Props) => {
  const [tab, setTab] = useState<Tab>(initialTab);
  const panelId = useId();
  const panel = useRef<HTMLDivElement>(null);
  const embedded = Boolean(onEmoji);
  const options = embedded ? tabs : tabs.slice(1);
  useLayoutEffect(() => {
    const node = panel.current;
    if (!node || !embedded) return;
    const resize = () => {
      const viewport = window.visualViewport;
      const available =
        node.parentElement!.getBoundingClientRect().top -
        (viewport?.offsetTop ?? 0) -
        20;
      if (available > 0) node.style.maxHeight = available + 'px';
    };
    resize();
    const observer =
      typeof ResizeObserver === 'undefined'
        ? undefined
        : new ResizeObserver(resize);
    observer?.observe(node.parentElement!);
    window.addEventListener('resize', resize);
    window.visualViewport?.addEventListener('resize', resize);
    window.visualViewport?.addEventListener('scroll', resize);
    node
      .querySelector<HTMLElement>('[aria-selected="true"]')
      ?.focus({ preventScroll: true });
    return () => {
      window.removeEventListener('resize', resize);
      window.visualViewport?.removeEventListener('resize', resize);
      window.visualViewport?.removeEventListener('scroll', resize);
      observer?.disconnect();
    };
  }, [embedded]);

  const handleEscape = (event: KeyboardEvent) => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    onClose();
  };
  const changeTab = (event: KeyboardEvent) => {
    const index = options.indexOf(tab);
    const next =
      event.key === 'ArrowRight'
        ? (index + 1) % options.length
        : event.key === 'ArrowLeft'
          ? (index + options.length - 1) % options.length
          : event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? options.length - 1
              : undefined;
    if (next === undefined) return;
    event.preventDefault();
    setTab(options[next]);
    panel.current
      ?.querySelectorAll<HTMLButtonElement>('[role="tab"]')
      [next]?.focus();
  };
  const picker = (
    <div
      ref={panel}
      className={
        onEmoji ? 'emoji-picker-panel sticker-picker' : 'sticker-picker'
      }
      role={onEmoji ? 'dialog' : undefined}
      aria-label={onEmoji ? 'Emoji, sticker e GIF' : undefined}
      onKeyDown={handleEscape}>
      <div role="tablist" aria-label="Tipo di contenuto" onKeyDown={changeTab}>
        {options.map(name => {
          const choose = () => setTab(name);
          return (
            <Button
              key={name}
              id={panelId + name}
              variant="ghost"
              role="tab"
              aria-selected={tab === name}
              aria-controls={panelId}
              tabIndex={tab === name ? 0 : -1}
              onClick={choose}>
              {name}
            </Button>
          );
        })}
      </div>
      <div role="tabpanel" id={panelId} aria-labelledby={panelId + tab}>
        {tab === 'Emoji' ? (
          onEmoji && (
            <EmojiPicker
              embedded
              theme={theme}
              dataSource={EMOJI_DATA_SOURCE}
              onChoose={onEmoji}
            />
          )
        ) : (
          <StickerBrowser
            key={tab}
            tab={tab}
            onTab={setTab}
            onChoose={onChoose}
          />
        )}
      </div>
    </div>
  );

  return onEmoji ? (
    picker
  ) : (
    <Modal title="Adesivi e GIF" open onOpenChange={onClose} footer={null}>
      {picker}
    </Modal>
  );
};
