import {
  act,
  cleanup,
  createEvent,
  fireEvent,
  render,
  screen,
} from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as clipboardAdapter from '../../../infrastructure/clipboard/copyImageToClipboard';
import PhotoViewer, { type Photo } from '../PhotoViewer';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const photos: readonly Photo[] = [
  {
    src: 'data:image/webp;base64,AAAA',
    alt: 'Foto 1',
    downloadName: 'foto-1.webp',
  },
  {
    src: 'data:image/webp;base64,BBBB',
    alt: 'Foto 2',
    downloadName: 'foto-2.webp',
  },
  {
    src: 'data:image/webp;base64,CCCC',
    alt: 'Foto 3',
    downloadName: 'foto-3.webp',
  },
];

const Harness = ({ initial }: { initial: number | undefined }) => {
  const [index, setIndex] = useState(initial);
  const close = () => setIndex(undefined);
  return (
    <PhotoViewer
      photos={photos}
      index={index}
      onIndexChange={setIndex}
      onClose={close}
    />
  );
};

const wheel = (
  target: Element,
  init: { deltaY: number; ctrlKey?: boolean },
  timeStamp: number,
) => {
  const event = createEvent.wheel(target, init);
  Object.defineProperty(event, 'timeStamp', { value: timeStamp });
  fireEvent(target, event);
};

const shownPhoto = () =>
  screen.getByRole('dialog').querySelector('img')?.getAttribute('alt');

it('mostra soltanto foto, contatore, copia, download e chiusura senza istruzioni', () => {
  // Given / When
  render(<Harness initial={0} />);

  // Then
  expect(shownPhoto()).toBe('Foto 1');
  const dialog = screen.getByRole('dialog');
  expect(dialog.classList.contains('photo-viewer')).toBe(true);
  expect(dialog.classList.contains('app-modal-dialog')).toBe(false);
  expect(screen.getByText('1 / 3')).toBeDefined();
  const download = screen.getByRole('link', { name: 'Scarica foto' });
  expect(download.getAttribute('download')).toBe('foto-1.webp');
  expect(screen.getAllByRole('button')).toHaveLength(2);
  expect(screen.getByRole('button', { name: 'Copia immagine' })).toBeDefined();
  expect(screen.getByRole('button', { name: 'Chiudi' })).toBeDefined();
  expect(screen.queryByText(/rotellina/i, { ignore: '.sr-only' })).toBeNull();
});

it('la rotellina senza Ctrl scorre la galleria, con Ctrl resta allo zoom', () => {
  // Given
  render(<Harness initial={0} />);
  const dialog = screen.getByRole('dialog');

  // When
  wheel(dialog, { deltaY: 100 }, 1_000);

  // Then
  expect(shownPhoto()).toBe('Foto 2');

  // When: the rest of the same gesture and a Ctrl+wheel zoom
  wheel(dialog, { deltaY: 100 }, 1_050);
  wheel(dialog, { deltaY: 100, ctrlKey: true }, 2_000);

  // Then
  expect(shownPhoto()).toBe('Foto 2');

  // When: a new gesture upwards
  wheel(dialog, { deltaY: -100 }, 3_000);

  // Then
  expect(shownPhoto()).toBe('Foto 1');
});

it('le frecce scorrono la galleria senza oltrepassarne i limiti', () => {
  // Given
  render(<Harness initial={2} />);
  const dialog = screen.getByRole('dialog');

  // When
  fireEvent.keyDown(dialog, { key: 'ArrowRight' });

  // Then
  expect(shownPhoto()).toBe('Foto 3');

  // When
  fireEvent.keyDown(dialog, { key: 'ArrowLeft' });

  // Then
  expect(shownPhoto()).toBe('Foto 2');
});

it('lo scorrimento orizzontale con un dito cambia foto su mobile', () => {
  // Given
  render(<Harness initial={0} />);
  const stage = screen
    .getByRole('dialog')
    .querySelector('.photo-viewer-stage')!;

  // When
  const start = [{ clientX: 300, clientY: 400 }];
  const end = [{ clientX: 150, clientY: 410 }];
  fireEvent.touchStart(stage, { touches: start, changedTouches: start });
  fireEvent.touchEnd(stage, { touches: [], changedTouches: end });

  // Then
  expect(shownPhoto()).toBe('Foto 2');
});

it('chiude con il pulsante e col click primario fuori dalla foto, ma ignora i pulsanti secondari', () => {
  // Given
  const { unmount } = render(<Harness initial={0} />);

  // When: click con tasto destro o centrale sullo sfondo
  const stage = screen
    .getByRole('dialog')
    .querySelector('.photo-viewer-stage')!;
  fireEvent.click(stage, { button: 2 });
  fireEvent.click(stage, { button: 1 });

  // Then: resta aperto
  expect(screen.queryByRole('dialog')).not.toBeNull();

  // When: chiude col pulsante Chiudi
  fireEvent.click(screen.getByRole('button', { name: 'Chiudi' }));

  // Then
  expect(screen.queryByRole('dialog')).toBeNull();
  unmount();

  // Given
  render(<Harness initial={0} />);

  // When: click primario (button: 0) sullo sfondo
  fireEvent.click(
    screen.getByRole('dialog').querySelector('.photo-viewer-stage')!,
    { button: 0 },
  );

  // Then
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('copia la foto corrente col pulsante Copia immagine e mostra conferma per 2 secondi', async () => {
  // Given
  vi.useFakeTimers();
  const copySpy = vi
    .spyOn(clipboardAdapter, 'copyImageToClipboard')
    .mockResolvedValue(undefined);
  render(<Harness initial={1} />);
  const copyButton = screen.getByRole('button', { name: 'Copia immagine' });

  // When
  await act(async () => {
    fireEvent.click(copyButton);
    await Promise.resolve();
  });

  // Then
  expect(copySpy).toHaveBeenCalledWith('data:image/webp;base64,BBBB');
  expect(copyButton.getAttribute('data-copied')).toBe('true');
  const status = screen.getByRole('status');
  expect(status.textContent).toBe('Immagine copiata.');
  expect(status.parentElement?.getAttribute('aria-live')).toBe('polite');

  // When: trascorrono 2 secondi
  act(() => {
    vi.advanceTimersByTime(2_000);
  });

  // Then: la conferma rientra allo stato normale
  expect(copyButton.getAttribute('data-copied')).toBeNull();
  expect(screen.queryByText('Immagine copiata.')).toBeNull();
});

it('supporta Ctrl+C e Cmd+C per copiare la foto corrente e mostra errore se la copia fallisce', async () => {
  // Given
  const copySpy = vi
    .spyOn(clipboardAdapter, 'copyImageToClipboard')
    .mockResolvedValueOnce(undefined)
    .mockRejectedValueOnce(new Error('Permesso appunti negato.'));
  render(<Harness initial={0} />);
  const dialog = screen.getByRole('dialog');

  // When: Ctrl+C
  const ctrlCEvent = createEvent.keyDown(dialog, { key: 'c', ctrlKey: true });
  await act(async () => {
    fireEvent(dialog, ctrlCEvent);
    await Promise.resolve();
  });

  // Then
  expect(ctrlCEvent.defaultPrevented).toBe(true);
  expect(copySpy).toHaveBeenNthCalledWith(1, 'data:image/webp;base64,AAAA');
  expect(screen.getByText('Immagine copiata.')).toBeDefined();

  // When: passa alla foto 2 e preme Cmd+C con errore
  fireEvent.keyDown(dialog, { key: 'ArrowRight' });
  expect(shownPhoto()).toBe('Foto 2');
  const cmdCEvent = createEvent.keyDown(dialog, { key: 'C', metaKey: true });
  await act(async () => {
    fireEvent(dialog, cmdCEvent);
    await Promise.resolve();
  });

  // Then: errore visibile in role="alert" e viewer ancora aperto
  expect(cmdCEvent.defaultPrevented).toBe(true);
  expect(copySpy).toHaveBeenNthCalledWith(2, 'data:image/webp;base64,BBBB');
  expect(screen.getByRole('alert').textContent).toBe(
    'Permesso appunti negato.',
  );
  expect(screen.getByRole('dialog')).toBeDefined();
});

it('consente il menu contestuale nativo con tasto destro su .photo-viewer-image senza chiudere o intercettare panning', () => {
  // Given
  const outerContextMenu = vi.fn();
  render(
    <div onContextMenu={outerContextMenu}>
      <Harness initial={0} />
    </div>,
  );
  const image = screen
    .getByRole('dialog')
    .querySelector('img.photo-viewer-image')!;

  // When: mousedown col tasto destro (button: 2) e contextmenu sull'immagine
  const rightMouseDown = createEvent.mouseDown(image, {
    button: 2,
    bubbles: true,
    cancelable: true,
  });
  fireEvent(image, rightMouseDown);

  const contextMenuEvent = createEvent.contextMenu(image, {
    button: 2,
    bubbles: true,
    cancelable: true,
  });
  fireEvent(image, contextMenuEvent);

  // Then: nessun preventDefault (menu nativo libero), nessuna propagazione esterna, viewer aperto
  expect(rightMouseDown.defaultPrevented).toBe(false);
  expect(contextMenuEvent.defaultPrevented).toBe(false);
  expect(outerContextMenu).not.toHaveBeenCalled();
  expect(screen.getByRole('dialog')).toBeDefined();
});

it('mantiene la chiusura disponibile e nasconde Copia immagine quando la foto non è decodificabile', () => {
  // Given
  render(<Harness initial={0} />);

  // When
  fireEvent.error(screen.getByRole('dialog').querySelector('img')!);

  // Then
  expect(screen.getByRole('alert').textContent).toContain(
    'Impossibile visualizzare questa foto.',
  );
  expect(screen.queryByRole('button', { name: 'Copia immagine' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Chiudi' }));
  expect(screen.queryByRole('dialog')).toBeNull();
});

describe('Configurazione media di produzione (nginx.conf e vite.config.ts)', () => {
  const loadFrontendFile = async (fileName: string): Promise<string> => {
    const fsSpecifier = 'node:fs';
    const pathSpecifier = 'node:path';
    const fs = (await import(/* @vite-ignore */ fsSpecifier)) as {
      existsSync: (filePath: string) => boolean;
      readFileSync: (filePath: string, encoding: 'utf8') => string;
    };
    const path = (await import(/* @vite-ignore */ pathSpecifier)) as {
      resolve: (...segments: string[]) => string;
    };
    const cwd = (
      globalThis as unknown as { process: { cwd: () => string } }
    ).process.cwd();
    const candidates = [
      path.resolve(cwd, fileName),
      path.resolve(cwd, 'frontend', fileName),
    ];
    const targetPath = candidates.find(candidate => fs.existsSync(candidate));
    expect(
      targetPath,
      `Impossibile trovare ${fileName} da ${cwd}`,
    ).toBeDefined();
    return fs.readFileSync(targetPath ?? '', 'utf8');
  };

  it('serve il worker PDF come modulo JavaScript anche con nosniff', async () => {
    // Given
    const config = await loadFrontendFile('nginx.conf');
    // When
    const worker = config
      .slice(config.indexOf('location ~* \\.mjs$'))
      .split('location ~* \\.webmanifest$')[0];
    // Then
    expect(worker).toContain('application/javascript mjs;');
    expect(worker).toContain('try_files $uri =404;');
  });

  it('abilita camera=(self), microphone=(self) e media-src blob:/data: in tutti e 5 i blocchi di frontend/nginx.conf', async () => {
    // Given
    const nginxConfig = await loadFrontendFile('nginx.conf');

    // When
    const cspHeaders = [
      ...nginxConfig.matchAll(
        /add_header\s+Content-Security-Policy\s+"([^"]+)"/g,
      ),
    ].map(match => match[1]);
    const permissionsHeaders = [
      ...nginxConfig.matchAll(/add_header\s+Permissions-Policy\s+"([^"]+)"/g),
    ].map(match => match[1]);

    // Then: tutti e 5 i blocchi includono media-src 'self' blob: data: e camera=(self), microphone=(self)
    expect(cspHeaders).toHaveLength(5);
    expect(permissionsHeaders).toHaveLength(5);
    for (const policy of cspHeaders) {
      const mediaSrcMatch = policy.match(/(?:^|;\s*)media-src\s+([^;]+)/);
      expect(mediaSrcMatch).not.toBeNull();
      const sources = (mediaSrcMatch?.[1] ?? '').trim().split(/\s+/);
      expect(sources).toContain("'self'");
      expect(sources).toContain('blob:');
      expect(sources).toContain('data:');
    }
    for (const header of permissionsHeaders) {
      expect(header).toBe('camera=(self), microphone=(self), geolocation=()');
    }
  });

  it('configura il proxy dev Vite per /ws (HTTP + WebSocket) e /api verso http://localhost:3000', async () => {
    // Given
    const viteConfig = await loadFrontendFile('vite.config.ts');

    // When / Then
    expect(viteConfig).toMatch(
      /'\/ws':\s*\{\s*target:\s*'http:\/\/localhost:3000',\s*ws:\s*true\s*\}/,
    );
    expect(viteConfig).toMatch(
      /'\/api':\s*\{\s*target:\s*'http:\/\/localhost:3000'\s*\}/,
    );
  });
});
