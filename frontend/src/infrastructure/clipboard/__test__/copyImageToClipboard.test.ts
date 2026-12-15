import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { copyImageToClipboard } from '../copyImageToClipboard';

class FakeClipboardItem {
  readonly items: Record<string, Blob | PromiseLike<Blob>>;

  constructor(items: Record<string, Blob | PromiseLike<Blob>>) {
    this.items = items;
  }
}

type FakeImageBehavior = {
  fail?: boolean;
  naturalWidth?: number;
  naturalHeight?: number;
  onCreated?: (image: FakeImage) => void;
};

class FakeImage {
  crossOrigin: string | null = null;
  decoding = '';
  naturalWidth: number;
  naturalHeight: number;
  width: number;
  height: number;
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  private currentSrc = '';
  private readonly fail: boolean;

  constructor(behavior: FakeImageBehavior) {
    this.naturalWidth = behavior.naturalWidth ?? 320;
    this.naturalHeight = behavior.naturalHeight ?? 240;
    this.width = this.naturalWidth;
    this.height = this.naturalHeight;
    this.fail = behavior.fail ?? false;
    behavior.onCreated?.(this);
  }

  get src(): string {
    return this.currentSrc;
  }

  set src(value: string) {
    this.currentSrc = value;
    queueMicrotask(() => {
      if (this.fail) {
        this.onerror?.();
      } else {
        this.onload?.();
      }
    });
  }
}

const installImageMock = (behavior: FakeImageBehavior = {}) => {
  const created: FakeImage[] = [];
  class MockedImage extends FakeImage {
    constructor() {
      super({
        ...behavior,
        onCreated: image => {
          created.push(image);
          behavior.onCreated?.(image);
        },
      });
    }
  }
  vi.stubGlobal('Image', MockedImage);
  return created;
};

describe('copyImageToClipboard', () => {
  const originalClipboard = navigator.clipboard;
  const originalCreateElement = document.createElement.bind(document);

  beforeEach(() => {
    vi.stubGlobal('ClipboardItem', FakeClipboardItem);
  });

  afterEach(() => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: originalClipboard,
    });
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('converte un blob WebP in PNG tramite Image + canvas e scrive ClipboardItem negli appunti', async () => {
    // Given
    const write = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { write },
    });
    const createdImages = installImageMock({
      naturalWidth: 640,
      naturalHeight: 480,
    });
    const pngBlob = new Blob([new Uint8Array([137, 80, 78, 71])], {
      type: 'image/png',
    });
    const drawImage = vi.fn();
    const toBlob = vi.fn((callback: BlobCallback, mimeType?: string) => {
      expect(mimeType).toBe('image/png');
      callback(pngBlob);
    });
    const fakeCanvas = {
      width: 0,
      height: 0,
      getContext: vi.fn(() => ({ drawImage })),
      toBlob,
    } as unknown as HTMLCanvasElement;
    vi.spyOn(document, 'createElement').mockImplementation(((tag: string) => {
      if (tag === 'canvas') return fakeCanvas;
      return originalCreateElement(tag);
    }) as typeof document.createElement);

    // When
    await copyImageToClipboard('blob:https://tacitus.example/photo-webp-1');

    // Then
    expect(createdImages).toHaveLength(1);
    expect(createdImages[0].crossOrigin).toBeNull();
    expect(fakeCanvas.width).toBe(640);
    expect(fakeCanvas.height).toBe(480);
    expect(drawImage).toHaveBeenCalledWith(createdImages[0], 0, 0, 640, 480);
    expect(write).toHaveBeenCalledTimes(1);
    const [clipboardItems] = write.mock.calls[0] as [FakeClipboardItem[]];
    expect(clipboardItems).toHaveLength(1);
    expect(clipboardItems[0]).toBeInstanceOf(FakeClipboardItem);
    expect(clipboardItems[0].items['image/png']).toBe(pngBlob);
  });

  it('imposta crossOrigin anonymous per URL remoti e converte in PNG', async () => {
    // Given
    const write = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { write },
    });
    const createdImages = installImageMock({
      naturalWidth: 100,
      naturalHeight: 50,
    });
    const pngBlob = new Blob([new Uint8Array([1, 2, 3])], {
      type: 'image/png',
    });
    const fakeCanvas = {
      width: 0,
      height: 0,
      getContext: vi.fn(() => ({ drawImage: vi.fn() })),
      toBlob: vi.fn((callback: BlobCallback) => callback(pngBlob)),
    } as unknown as HTMLCanvasElement;
    vi.spyOn(document, 'createElement').mockImplementation(((tag: string) => {
      if (tag === 'canvas') return fakeCanvas;
      return originalCreateElement(tag);
    }) as typeof document.createElement);

    // When
    await copyImageToClipboard('https://cdn.tacitus.example/photo.webp');

    // Then
    expect(createdImages[0].crossOrigin).toBe('anonymous');
    expect(write).toHaveBeenCalledTimes(1);
  });

  it('usa il fallback fetch se la conversione canvas fallisce ma la sorgente è già un Blob PNG', async () => {
    // Given
    const write = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { write },
    });
    installImageMock({ fail: true });
    const pngBlob = new Blob([new Uint8Array([137, 80, 78, 71])], {
      type: 'image/png',
    });
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      blob: () => Promise.resolve(pngBlob),
    });
    vi.stubGlobal('fetch', fetchMock);

    // When
    await copyImageToClipboard('blob:https://tacitus.example/direct-png');

    // Then
    expect(fetchMock).toHaveBeenCalledWith(
      'blob:https://tacitus.example/direct-png',
    );
    expect(write).toHaveBeenCalledTimes(1);
    const [clipboardItems] = write.mock.calls[0] as [FakeClipboardItem[]];
    expect(clipboardItems[0].items['image/png']).toBe(pngBlob);
  });

  it('rifiuta con errore chiaro se la conversione fallisce e il fallback fetch non è PNG', async () => {
    // Given
    const write = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { write },
    });
    installImageMock({ fail: true });
    const webpBlob = new Blob([new Uint8Array([82, 73, 70, 70])], {
      type: 'image/webp',
    });
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        blob: () => Promise.resolve(webpBlob),
      }),
    );

    // When / Then
    await expect(
      copyImageToClipboard('blob:https://tacitus.example/broken-webp'),
    ).rejects.toThrow('Impossibile convertire l’immagine per gli appunti.');
    expect(write).not.toHaveBeenCalled();
  });

  it('rifiuta subito con errore italiano se la sorgente è vuota', async () => {
    // Given
    const write = vi.fn();
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { write },
    });

    // When / Then
    await expect(copyImageToClipboard('   ')).rejects.toThrow(
      'Immagine non disponibile per la copia.',
    );
    expect(write).not.toHaveBeenCalled();
  });

  it('rifiuta con errore italiano se Clipboard API o ClipboardItem non sono supportati', async () => {
    // Given: navigator.clipboard.write assente
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {},
    });

    // When / Then
    await expect(
      copyImageToClipboard('data:image/webp;base64,AAAA'),
    ).rejects.toThrow(
      'La copia delle immagini negli appunti non è supportata da questo browser.',
    );

    // Given: ClipboardItem assente ma clipboard.write presente
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { write: vi.fn() },
    });
    vi.stubGlobal('ClipboardItem', undefined);

    // When / Then
    await expect(
      copyImageToClipboard('data:image/webp;base64,AAAA'),
    ).rejects.toThrow(
      'La copia delle immagini negli appunti non è supportata da questo browser.',
    );
  });

  it('rifiuta con errore italiano chiaro se navigator.clipboard.write fallisce', async () => {
    // Given
    const write = vi.fn().mockRejectedValue(new Error('Permission denied'));
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { write },
    });
    installImageMock({ naturalWidth: 64, naturalHeight: 64 });
    const pngBlob = new Blob([new Uint8Array([1, 2, 3])], {
      type: 'image/png',
    });
    const fakeCanvas = {
      width: 0,
      height: 0,
      getContext: vi.fn(() => ({ drawImage: vi.fn() })),
      toBlob: vi.fn((callback: BlobCallback) => callback(pngBlob)),
    } as unknown as HTMLCanvasElement;
    vi.spyOn(document, 'createElement').mockImplementation(((tag: string) => {
      if (tag === 'canvas') return fakeCanvas;
      return originalCreateElement(tag);
    }) as typeof document.createElement);

    // When / Then
    await expect(
      copyImageToClipboard('data:image/webp;base64,AAAA'),
    ).rejects.toThrow('Impossibile copiare l’immagine negli appunti.');
  });
});
