declare module 'gifenc' {
  type Palette = number[][];
  export const GIFEncoder: () => {
    writeFrame: (
      index: Uint8Array,
      width: number,
      height: number,
      options: { palette: Palette; delay: number; repeat: number },
    ) => void;
    finish: () => void;
    bytes: () => Uint8Array;
  };
  export const quantize: (data: Uint8ClampedArray, colors: number) => Palette;
  export const applyPalette: (
    data: Uint8ClampedArray,
    palette: Palette,
  ) => Uint8Array;
}
