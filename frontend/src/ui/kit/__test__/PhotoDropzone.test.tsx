import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { PhotoDropzone } from '../PhotoDropzone';
import { usePhotoDropProtection } from '../photoDropPolicy';

const DropProtection = () => {
  usePhotoDropProtection();
  return <div>pagina</div>;
};

type TestItem = {
  kind: string;
  getAsFile?: () => File | null;
  webkitGetAsEntry?: () => { isDirectory: boolean };
};

const dataTransferFor = (
  files: File[],
  items: TestItem[] = files.map(file => ({
    kind: 'file',
    getAsFile: () => file,
  })),
) => ({
  files,
  items,
  types: items.some(item => item.kind === 'file') ? ['Files'] : ['text/plain'],
});

afterEach(cleanup);

it('consegna tutti i file nel loro ordine senza filtrarli localmente', async () => {
  // Given
  const onFiles = vi.fn();
  const first = new File(['a'], 'a.png', { type: 'image/png' });
  const second = new File(['b'], 'b.txt', { type: 'text/plain' });
  render(
    <PhotoDropzone disabled={false} onFiles={onFiles} onFilesError={vi.fn()}>
      <textarea aria-label="Messaggio" />
    </PhotoDropzone>,
  );

  // When
  fireEvent.drop(screen.getByRole('presentation'), {
    dataTransfer: dataTransferFor([first, second]),
  });

  // Then
  await waitFor(() => expect(onFiles).toHaveBeenCalledWith([first, second]));
  expect(onFiles).toHaveBeenCalledTimes(1);
});

it('mostra lo stato attivo e lo rimuove al rilascio', async () => {
  // Given
  const file = new File(['a'], 'a.png', { type: 'image/png' });
  render(
    <PhotoDropzone disabled={false} onFiles={vi.fn()} onFilesError={vi.fn()}>
      <textarea aria-label="Messaggio" />
    </PhotoDropzone>,
  );
  const transfer = dataTransferFor([file]);
  const root = screen.getByRole('presentation');

  // When
  fireEvent.dragEnter(root, { dataTransfer: transfer });

  // Then
  await waitFor(() =>
    expect(
      screen.getByText("Rilascia le foto per aggiungerle all'album"),
    ).toBeDefined(),
  );
  fireEvent.drop(root, { dataTransfer: transfer });
  await waitFor(() =>
    expect(
      screen.queryByText("Rilascia le foto per aggiungerle all'album"),
    ).toBeNull(),
  );
});

it('non intercetta il trascinamento del solo testo', () => {
  // Given
  const onFiles = vi.fn();
  render(
    <PhotoDropzone disabled={false} onFiles={onFiles} onFilesError={vi.fn()}>
      <textarea aria-label="Messaggio" />
    </PhotoDropzone>,
  );
  const root = screen.getByRole('presentation');
  const event = new Event('drop', { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'dataTransfer', {
    value: dataTransferFor([], [{ kind: 'string' }]),
  });

  // When
  fireEvent(root, event);

  // Then
  expect(event.defaultPrevented).toBe(false);
  expect(onFiles).not.toHaveBeenCalled();
});

it('cancella il drop ma segnala che il compositore è disabilitato', () => {
  // Given
  const onFilesError = vi.fn();
  const file = new File(['a'], 'a.png', { type: 'image/png' });
  render(
    <PhotoDropzone disabled onFiles={vi.fn()} onFilesError={onFilesError}>
      <textarea aria-label="Messaggio" />
    </PhotoDropzone>,
  );
  const root = screen.getByRole('presentation');

  // When
  const event = new Event('drop', { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'dataTransfer', {
    value: dataTransferFor([file]),
  });
  fireEvent(root, event);

  // Then
  expect(event.defaultPrevented).toBe(true);
  expect(onFilesError).toHaveBeenCalledOnce();
  expect(onFilesError).toHaveBeenCalledWith(
    new Error('Non è possibile inviare allegati in questo momento.'),
  );
});

it('rifiuta una cartella senza consegnare la foto accodata', async () => {
  // Given
  const onFiles = vi.fn();
  const onFilesError = vi.fn();
  const file = new File(['a'], 'a.png', { type: 'image/png' });
  const directoryItem = {
    kind: 'file',
    getAsFile: () => file,
    webkitGetAsEntry: () => ({ isDirectory: true }),
  };
  render(
    <PhotoDropzone
      disabled={false}
      onFiles={onFiles}
      onFilesError={onFilesError}>
      <textarea aria-label="Messaggio" />
    </PhotoDropzone>,
  );

  // When
  fireEvent.drop(screen.getByRole('presentation'), {
    dataTransfer: dataTransferFor([file], [directoryItem]),
  });

  // Then
  await waitFor(() => expect(onFilesError).toHaveBeenCalledOnce());
  expect(onFiles).not.toHaveBeenCalled();
});

it('protegge la pagina dai file rilasciati fuori dal compositore', () => {
  // Given
  render(<DropProtection />);
  const file = new File(['a'], 'a.png', { type: 'image/png' });
  const event = new Event('drop', { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'dataTransfer', {
    value: dataTransferFor([file]),
  });

  // When
  fireEvent(document.body, event);

  // Then
  expect(event.defaultPrevented).toBe(true);
});

it('instrada file generici e immagini rilasciate nella zona Invia come file originale verso onFile', async () => {
  // Given
  const onFiles = vi.fn();
  const onFile = vi.fn();
  const rawImage = new File(['raw-png'], 'originale.png', {
    type: 'image/png',
  });
  const pdf = new File(['pdf-bytes'], 'contratto.pdf', {
    type: 'application/pdf',
  });
  render(
    <PhotoDropzone
      disabled={false}
      onFiles={onFiles}
      onFile={onFile}
      onFilesError={vi.fn()}>
      <textarea aria-label="Messaggio" />
    </PhotoDropzone>,
  );
  const root = screen.getByRole('presentation');

  // When: si trascina sulla zona Invia come file originale e si rilascia un'immagine originale
  fireEvent.dragEnter(root, { dataTransfer: dataTransferFor([rawImage]) });
  expect(await screen.findByText('Invia come foto')).toBeDefined();
  const fileZone = screen.getByText('Invia come file originale');
  fireEvent.dragEnter(fileZone, { dataTransfer: dataTransferFor([rawImage]) });
  fireEvent.drop(fileZone, { dataTransfer: dataTransferFor([rawImage]) });

  // Then: l'immagine viene inviata come file originale tramite onFile
  await waitFor(() => expect(onFile).toHaveBeenCalledWith(rawImage));
  expect(onFiles).not.toHaveBeenCalled();

  // When: si rilascia un PDF direttamente sul contenitore
  fireEvent.drop(root, { dataTransfer: dataTransferFor([pdf]) });

  // Then: il PDF viene instradato a onFile automaticamente
  await waitFor(() => expect(onFile).toHaveBeenCalledWith(pdf));
});

it('mantiene attivo lo stato drag attraversando figli annidati e lo disattiva uscendo dal contenitore', () => {
  // Given: dropzone con elemento figlio annidato e un elemento esterno
  const file = new File(['a'], 'a.png', { type: 'image/png' });
  const transfer = dataTransferFor([file]);
  render(
    <div>
      <button type="button">Fuori</button>
      <PhotoDropzone disabled={false} onFiles={vi.fn()} onFilesError={vi.fn()}>
        <textarea aria-label="Messaggio" />
      </PhotoDropzone>
    </div>,
  );
  const root = screen.getByRole('presentation');
  const child = screen.getByLabelText('Messaggio');
  const outside = screen.getByRole('button', { name: 'Fuori' });

  // When: si entra sul contenitore, poi sul figlio annidato e si lascia il contenitore verso il figlio
  fireEvent.dragEnter(root, { dataTransfer: transfer });
  fireEvent.dragEnter(child, { dataTransfer: transfer });
  fireEvent.dragLeave(root, { dataTransfer: transfer, relatedTarget: child });

  // Then: lo stato drag resta attivo perché il cursore è ancora dentro il contenitore
  expect(
    screen.getByText("Rilascia le foto per aggiungerle all'album"),
  ).toBeDefined();

  // When: si lascia il figlio senza relatedTarget una prima volta (profondità > 0 dopo rientro)
  fireEvent.dragEnter(child, { dataTransfer: transfer });
  fireEvent.dragLeave(child, { dataTransfer: transfer });

  // Then: il contatore di profondità mantiene attivo lo stato
  expect(
    screen.getByText("Rilascia le foto per aggiungerle all'album"),
  ).toBeDefined();

  // When: si esce definitivamente verso un nodo esterno al contenitore
  fireEvent.dragLeave(child, {
    dataTransfer: transfer,
    relatedTarget: outside,
  });

  // Then: lo stato attivo viene rimosso immediatamente
  expect(
    screen.queryByText("Rilascia le foto per aggiungerle all'album"),
  ).toBeNull();
});
