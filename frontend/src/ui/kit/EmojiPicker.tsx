import { useEffect, useEffectEvent, useRef } from 'react';
import type PickerElement from 'emoji-picker-element/picker';
import italian from 'emoji-picker-element/i18n/it';
import type { Tema } from '../../domain/preferenze';

type EmojiPickerProps = {
  theme: Tema;
  dataSource: string;
  onChoose: (unicode: string) => void;
  embedded?: boolean;
};

const EmojiPicker = ({
  dataSource,
  onChoose,
  theme,
  embedded,
}: EmojiPickerProps) => {
  const pickerRef = useRef<HTMLDivElement>(null);
  const chooseEmoji = useEffectEvent(onChoose);

  useEffect(() => {
    let cancelled = false;
    let picker: PickerElement | undefined;
    void import('emoji-picker-element/picker').then(({ default: Picker }) => {
      if (cancelled || !pickerRef.current) return;
      picker = new Picker({ dataSource, locale: 'en', i18n: italian });
      picker.className = theme === 'light' ? 'light' : 'dark';
      const choose = (event: Event) => {
        if (!(event instanceof CustomEvent)) return;
        const unicode = event.detail?.unicode;
        if (typeof unicode === 'string' && unicode) chooseEmoji(unicode);
      };
      picker.addEventListener('emoji-click', choose);
      pickerRef.current.replaceChildren(picker);
    });
    return () => {
      cancelled = true;
      picker?.remove();
    };
  }, [dataSource, theme]);

  return (
    <div
      className={embedded ? 'picker-emoji' : 'emoji-picker-panel'}
      ref={pickerRef}
    />
  );
};

export default EmojiPicker;
