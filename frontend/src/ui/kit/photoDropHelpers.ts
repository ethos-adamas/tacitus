import { useEffect } from 'react';

type FileDropEvent = {
  type?: string;
  dataTransfer?: DataTransfer | null;
};

export const contieneFile = (
  dataTransfer: DataTransfer | null | undefined,
): boolean =>
  Boolean(
    dataTransfer &&
    (Array.from(dataTransfer.types ?? []).includes('Files') ||
      Array.from(dataTransfer.items ?? []).some(item => item.kind === 'file')),
  );

export const getFilesFromEvent = (
  event: FileDropEvent,
): Promise<Array<File | DataTransferItem>> => {
  try {
    const dataTransfer = event.dataTransfer ?? undefined;
    if (!dataTransfer) return Promise.resolve([]);
    const eventType = event.type ?? '';
    if (eventType !== 'drop') {
      return Promise.resolve(
        Array.from(dataTransfer.items ?? []).filter(
          item => item.kind === 'file',
        ),
      );
    }
    const hasDirectory = Array.from(dataTransfer.items ?? []).some(item => {
      const entry = item.webkitGetAsEntry?.();
      return entry?.isDirectory === true;
    });
    if (hasDirectory) {
      return Promise.reject(new Error('Trascina file, non cartelle.'));
    }
    return Promise.resolve(Array.from(dataTransfer.files ?? []));
  } catch (reason) {
    return Promise.reject(reason);
  }
};

export const usePhotoDropProtection = (): void => {
  useEffect(() => {
    const protectFileDrag = (event: globalThis.DragEvent) => {
      if (!contieneFile(event.dataTransfer)) return;
      event.preventDefault();
      if (event.type === 'dragover' && event.dataTransfer) {
        const target = event.target;
        const dropzone =
          target instanceof Element
            ? target.closest<HTMLElement>('[data-photo-dropzone]')
            : null;
        event.dataTransfer.dropEffect =
          dropzone?.dataset.disabled === 'false' ? 'copy' : 'none';
      }
    };
    window.addEventListener('dragover', protectFileDrag);
    window.addEventListener('drop', protectFileDrag);
    return () => {
      window.removeEventListener('dragover', protectFileDrag);
      window.removeEventListener('drop', protectFileDrag);
    };
  }, []);
};
