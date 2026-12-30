type AudioDecoderContextLike = {
  decodeAudioData: (audioData: ArrayBuffer) => Promise<AudioBuffer>;
  close: () => Promise<void> | void;
  readonly state?: string;
};

type AudioContextConstructorLike = new () => AudioDecoderContextLike;

export const getAudioContextConstructor = ():
  AudioContextConstructorLike | undefined => {
  const AudioCtx =
    globalThis.AudioContext ??
    (
      globalThis as unknown as {
        webkitAudioContext?: AudioContextConstructorLike;
      }
    ).webkitAudioContext;
  return typeof AudioCtx === 'function'
    ? (AudioCtx as unknown as AudioContextConstructorLike)
    : undefined;
};

const clampNumber = (value: number, min: number, max: number): number =>
  Math.max(min, Math.min(max, value));

const writeWavAscii = (view: DataView, offset: number, text: string): void => {
  for (let i = 0; i < text.length; i += 1) {
    view.setUint8(offset + i, text.charCodeAt(i));
  }
};

const encodePcmWav = (audioBuffer: AudioBuffer): Uint8Array<ArrayBuffer> => {
  const numChannels = Math.max(1, audioBuffer.numberOfChannels);
  const sampleRate = Math.max(8_000, Math.round(audioBuffer.sampleRate));
  const frameCount = Math.max(0, audioBuffer.length);
  const bitsPerSample = 16;
  const blockAlign = numChannels * 2;
  const byteRate = sampleRate * blockAlign;
  const dataSize = frameCount * blockAlign;

  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  writeWavAscii(view, 0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeWavAscii(view, 8, 'WAVE');
  writeWavAscii(view, 12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitsPerSample, true);
  writeWavAscii(view, 36, 'data');
  view.setUint32(40, dataSize, true);

  const channels = Array.from({ length: numChannels }, (_, index) =>
    audioBuffer.getChannelData(index),
  );
  let writeOffset = 44;
  for (let frame = 0; frame < frameCount; frame += 1) {
    for (let ch = 0; ch < numChannels; ch += 1) {
      const sample = clampNumber(channels[ch][frame] ?? 0, -1, 1);
      const pcm =
        sample < 0 ? Math.round(sample * 0x8000) : Math.round(sample * 0x7fff);
      view.setInt16(writeOffset, pcm, true);
      writeOffset += 2;
    }
  }

  return new Uint8Array(buffer);
};

export const decodeAudioBytesToWav = async (
  bytes: Uint8Array,
  AudioCtx: AudioContextConstructorLike,
): Promise<Blob> => {
  const context = new AudioCtx();
  try {
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const decoded = await context.decodeAudioData(copy.buffer);
    const wavBytes = encodePcmWav(decoded);
    return new Blob([wavBytes], { type: 'audio/wav' });
  } finally {
    if (context.state !== 'closed') {
      try {
        const closeResult = context.close();
        if (closeResult && typeof closeResult.catch === 'function') {
          void closeResult.catch(() => undefined);
        }
      } catch {
        // Ignore close errors on temporary AudioContext.
      }
    }
  }
};
