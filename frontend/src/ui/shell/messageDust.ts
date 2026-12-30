// All bubbles share the same loop. These prime dimensions are in CSS pixels.
// Ten decoded frames at 3x take about 4.2 MiB, independent of chat length.
const width = 263;
const height = 47;
const density = 0.245;
const frameCount = 10;
const turn = Math.PI * 2;

// Supersample even on a 1x screen. Only change resolution at whole steps
// during pinch zoom, with a ceiling for large magnifications.
const pixelScale = () =>
  Math.min(
    4,
    Math.max(
      2,
      Math.ceil(window.devicePixelRatio * (window.visualViewport?.scale ?? 1)),
    ),
  );

export const installMessageDust = () => {
  const tile = document.createElement('canvas');
  const context = tile.getContext('2d');
  if (!context) return;

  const dots = Array.from(
    { length: Math.round(width * height * density) },
    () => ({
      x: Math.random() * width,
      y: Math.random() * height,
      radius: 0.34 + 0.71 * Math.random() ** 1.35,
      drift: 0.6 + Math.random() * 1.8,
      phase: turn * Math.random(),
      direction: Math.random() > 0.5 ? 1 : -1,
    }),
  );

  const dot = (x: number, y: number, radius: number) => {
    context.beginPath();
    context.arc(x, y, radius, 0, turn);
    context.fill();
  };

  const draw = (frame: number) => {
    context.clearRect(0, 0, width, height);
    const angle = (frame * turn) / frameCount;
    for (const { x, y, phase, radius, drift, direction } of dots) {
      const t = phase + direction * angle;
      context.globalAlpha = 0.34 + 0.16 * Math.sin(2 * t);
      const cx = (x + drift * Math.cos(t) + width) % width;
      const cy = (y + drift * Math.sin(t) + height) % height;
      dot(cx, cy, radius);
      // Continue partial circles across the seam of the repeating tile.
      const dx = cx < radius ? width : cx > width - radius ? -width : 0;
      const dy = cy < radius ? height : cy > height - radius ? -height : 0;
      if (dx) dot(cx + dx, cy, radius);
      if (dy) dot(cx, cy + dy, radius);
      if (dx && dy) dot(cx + dx, cy + dy, radius);
    }
  };

  const motion = window.matchMedia?.('(prefers-reduced-motion: reduce)');
  let scale = pixelScale();
  let still: string | undefined;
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
    tile.width = width * scale;
    tile.height = height * scale;
    context.scale(scale, scale);
    context.fillStyle = getComputedStyle(document.documentElement).color;

    // Keep the last still visible while replacing it. Encode one frame at a
    // time and discard callbacks from previous themes or resolutions.
    const current = frames;
    const encode = (frame: number) => {
      draw(frame);
      tile.toBlob(blob => {
        if (!blob || current !== frames) return;
        const url = URL.createObjectURL(blob);
        if (frame === 0) {
          if (still) URL.revokeObjectURL(still);
          still = url;
          document.body.style.setProperty(
            '--dust-size',
            `${width}px ${height}px`,
          );
          document.body.style.setProperty('--dust-0', `url(${url})`);
          if (motion?.matches) return;
        } else {
          current.push(url);
        }
        if (frame + 1 < frameCount) {
          encode(frame + 1);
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
    encode(0);
  };

  const syncScale = () => {
    const next = pixelScale();
    if (next === scale) return;
    scale = next;
    render();
  };
  let screen: MediaQueryList | undefined;
  const watchScreen = () => {
    screen?.removeEventListener('change', watchScreen);
    screen = window.matchMedia?.(
      `(resolution: ${window.devicePixelRatio}dppx)`,
    );
    screen?.addEventListener('change', watchScreen);
    syncScale();
  };

  render();
  watchScreen();
  window.addEventListener('resize', syncScale);
  window.visualViewport?.addEventListener('resize', syncScale);
  const theme = new MutationObserver(render);
  theme.observe(document.documentElement, { attributeFilter: ['data-theme'] });
  motion?.addEventListener('change', render);
  return () => {
    screen?.removeEventListener('change', watchScreen);
    window.removeEventListener('resize', syncScale);
    window.visualViewport?.removeEventListener('resize', syncScale);
    theme.disconnect();
    motion?.removeEventListener('change', render);
    clearFrames();
    if (still) URL.revokeObjectURL(still);
    document.body.style.removeProperty('--dust-size');
    document.body.style.removeProperty('--dust-0');
  };
};
