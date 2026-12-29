// The same short loop is shared by all bubbles. Prime dimensions keep the
// pattern out of step with common line lengths and media tile heights.
const width = 509;
const height = 53;
const density = 0.19;
const frameCount = 10;
const turn = Math.PI * 2;

export const installMessageDust = () => {
  const tile = document.createElement('canvas');
  tile.width = width;
  tile.height = height;
  const context = tile.getContext('2d');
  if (!context) return;

  const dots = Array.from(
    { length: Math.round(width * height * density) },
    () => ({
      x: Math.random() * width,
      y: Math.random() * height,
      size: 0.8 + 1.7 * Math.random() ** 1.8,
      drift: 0.6 + Math.random() * 1.8,
      phase: turn * Math.random(),
      direction: Math.random() > 0.5 ? 1 : -1,
    }),
  );

  const draw = (frame: number) => {
    context.clearRect(0, 0, width, height);
    const angle = (frame * turn) / frameCount;
    for (const { x, y, phase, size, drift, direction } of dots) {
      const t = phase + direction * angle;
      context.globalAlpha = 0.28 + 0.133 * Math.sin(2 * t);
      context.fillRect(
        (x + drift * Math.cos(t) + width) % width,
        (y + drift * Math.sin(t) + height) % height,
        size,
        size,
      );
    }
  };

  const motion = window.matchMedia?.('(prefers-reduced-motion: reduce)');
  let frames: string[] = [];
  const clearFrames = () => {
    document.body.removeAttribute('data-dust-ready');
    frames.forEach((url, index) => {
      document.body.style.removeProperty('--dust-' + (index + 1));
      URL.revokeObjectURL(url);
    });
    frames = [];
  };

  const render = () => {
    clearFrames();
    context.fillStyle = getComputedStyle(document.documentElement).color;
    draw(0);
    document.body.style.setProperty('--dust-size', 'auto');
    document.body.style.setProperty(
      '--dust-0',
      'url(' + tile.toDataURL() + ')',
    );
    if (motion?.matches) return;

    // Show a static mask immediately. Encode one frame at a time off the
    // initial render path and discard any callbacks from a previous theme.
    const current = frames;
    const encodeNext = () => {
      draw(current.length + 1);
      tile.toBlob(blob => {
        if (!blob || current !== frames) return;
        current.push(URL.createObjectURL(blob));
        if (current.length < frameCount - 1) {
          encodeNext();
          return;
        }
        current.forEach((url, index) => {
          document.body.style.setProperty(
            '--dust-' + (index + 1),
            'url(' + url + ')',
          );
        });
        document.body.setAttribute('data-dust-ready', '');
      });
    };
    encodeNext();
  };

  render();
  const theme = new MutationObserver(render);
  theme.observe(document.documentElement, { attributeFilter: ['data-theme'] });
  motion?.addEventListener('change', render);
  return () => {
    theme.disconnect();
    motion?.removeEventListener('change', render);
    clearFrames();
    document.body.style.removeProperty('--dust-size');
    document.body.style.removeProperty('--dust-0');
  };
};
