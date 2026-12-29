// The catalogue is drawn locally, including the frames of the looping GIF.
export const createSticker = async (
  symbol: string,
  title: string,
  animated: boolean,
): Promise<File> => {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 192;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('Disegno non disponibile.');
  const paint = (offset: number) => {
    ctx.clearRect(0, 0, 192, 192);
    ctx.fillStyle = '#ffe1a8';
    if (animated) ctx.fillRect(0, 0, 192, 192);
    else {
      ctx.beginPath();
      ctx.roundRect(2, 2, 188, 188, 40);
      ctx.fill();
    }
    ctx.textAlign = 'center';
    ctx.fillStyle = '#261d31';
    ctx.font = '92px sans-serif';
    ctx.fillText(symbol, 96, 109 + offset);
    ctx.font = 'bold 23px sans-serif';
    ctx.fillText(title, 96, 161, 170);
  };
  if (animated) {
    const { GIFEncoder, quantize, applyPalette } = await import('gifenc');
    const gif = GIFEncoder();
    for (let frame = 0; frame < 12; frame++) {
      paint(Math.round(12 * Math.sin((frame * Math.PI) / 6)));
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
  paint(0);
  const png = await new Promise<Blob | null>(resolve =>
    canvas.toBlob(resolve, 'image/png'),
  );
  if (!png) throw new Error('Adesivo non disponibile.');
  return new File([png], 'adesivo-' + title + '.png', { type: 'image/png' });
};
