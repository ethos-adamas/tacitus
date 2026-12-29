// The catalogue is drawn locally, including the frames of the looping GIF.
export const paintSticker = (
  ctx: CanvasRenderingContext2D,
  symbol: string,
  title: string,
  animated: boolean,
  offset = 0,
) => {
  ctx.clearRect(0, 0, 192, 192);
  ctx.save();
  if (animated) {
    const backgrounds = ['#ffe1a8', '#cdf2da', '#c4e5ff', '#ffd6da', '#f4e3ff'];
    ctx.fillStyle = backgrounds[title.length % backgrounds.length];
    ctx.fillRect(0, 0, 192, 192);
  }
  ctx.translate(96, 96);
  ctx.rotate(-0.06 + offset * 0.008);
  ctx.textAlign = 'center';
  ctx.font = '114px sans-serif';
  ctx.fillText(symbol, 0, 27 + offset);
  ctx.lineWidth = 12;
  ctx.lineJoin = 'round';
  ctx.strokeStyle = '#fff';
  ctx.fillStyle = '#231e2b';
  ctx.font = 'italic 900 34px sans-serif';
  ctx.strokeText(title, 0, 72, 172);
  ctx.fillText(title, 0, 72, 172);
  ctx.restore();
};

export const createSticker = async (
  symbol: string,
  title: string,
  animated: boolean,
): Promise<File> => {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 192;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('Disegno non disponibile.');
  if (animated) {
    const { GIFEncoder, quantize, applyPalette } = await import('gifenc');
    const gif = GIFEncoder();
    for (let frame = 0; frame < 12; frame++) {
      paintSticker(
        ctx,
        symbol,
        title,
        true,
        Math.round(12 * Math.sin((frame * Math.PI) / 6)),
      );
      const { data } = ctx.getImageData(0, 0, 192, 192);
      const palette = quantize(data, 64);
      gif.writeFrame(applyPalette(data, palette), 192, 192, {
        palette,
        delay: 90,
        repeat: 0,
      });
    }
    gif.finish();
    return new File(
      [new Uint8Array(gif.bytes())],
      'adesivo-' + title + '.gif',
      { type: 'image/gif' },
    );
  }
  paintSticker(ctx, symbol, title, false);
  const png = await new Promise<Blob | null>(resolve =>
    canvas.toBlob(resolve, 'image/png'),
  );
  if (!png) throw new Error('Adesivo non disponibile.');
  return new File([png], 'adesivo-' + title + '.png', { type: 'image/png' });
};
