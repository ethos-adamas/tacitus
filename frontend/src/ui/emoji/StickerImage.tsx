import { useEffect, useRef, useState } from 'react';
import { ImageOff } from 'lucide-react';
import { readStickerFile } from '../../application/hooks/useStickerLibrary';
import { isGif } from '../../domain/sticker';
import { paintSticker } from '../../infrastructure/media/sticker';
import type { Choice } from './stickerCatalog';

const callbacks = new WeakMap<Element, (visible: boolean) => void>();
let observer: IntersectionObserver | undefined;
const onVisible = (node: Element, render: (visible: boolean) => void) => {
  if (typeof IntersectionObserver === 'undefined') {
    render(true);
    return;
  }
  observer ??= new IntersectionObserver(entries => {
    for (const entry of entries)
      callbacks.get(entry.target)?.(entry.isIntersecting);
  });
  callbacks.set(node, render);
  observer.observe(node);
  return () => {
    observer?.unobserve(node);
    callbacks.delete(node);
  };
};

const IllustratedSticker = ({
  item,
  symbol,
}: {
  item: Choice;
  symbol: string;
}) => {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const ctx = ref.current?.getContext('2d');
    if (!ctx) return;
    paintSticker(ctx, symbol, item.title, isGif(item));
    if (
      !isGif(item) ||
      !window.matchMedia?.('(prefers-reduced-motion: no-preference)').matches
    )
      return;
    let timer: number | undefined;
    const stop = () => window.clearInterval(timer);
    const clean = onVisible(ctx.canvas, visible => {
      stop();
      if (!visible) return;
      let frame = 0;
      timer = window.setInterval(() => {
        frame = (frame + 1) % 12;
        paintSticker(
          ctx,
          symbol,
          item.title,
          true,
          Math.round(12 * Math.sin((frame * Math.PI) / 6)),
        );
      }, 90);
    });
    return () => {
      clean?.();
      stop();
    };
  }, [item, symbol]);
  return <canvas aria-hidden="true" ref={ref} width={192} height={192} />;
};

const ImportedSticker = ({ item, draft }: { item: Choice; draft?: File }) => {
  const ref = useRef<HTMLSpanElement>(null);
  const [visible, setVisible] = useState(false);
  const [src, setSrc] = useState<string>();
  const [failed, setFailed] = useState(false);
  useEffect(() => onVisible(ref.current!, setVisible), []);
  useEffect(() => {
    if (!visible) return;
    let active = true;
    let url: string | undefined;
    const show = (file: File) => {
      if (!active) return;
      url = URL.createObjectURL(file);
      setFailed(false);
      setSrc(url);
    };
    if (draft) show(draft);
    else
      void readStickerFile(item)
        .then(show)
        .catch(() => {
          if (active) setFailed(true);
        });
    return () => {
      active = false;
      if (url) URL.revokeObjectURL(url);
      setSrc(undefined);
    };
  }, [item, draft, visible]);
  return (
    <span ref={ref} className="sticker-image">
      {visible && src && <img alt="" src={src} draggable={false} />}
      {failed && <ImageOff size={20} aria-label="Anteprima non disponibile" />}
    </span>
  );
};

export const StickerImage = ({
  item,
  draft,
}: {
  item: Choice;
  draft?: File;
}) =>
  item.symbol ? (
    <IllustratedSticker item={item} symbol={item.symbol} />
  ) : (
    <ImportedSticker item={item} draft={draft} />
  );
