import {
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
} from 'react';
import { storageChats } from '../../application/storage/storageReport';
import { useStore } from '../../application/store/hooks';
import {
  openHistory,
  sealHistory,
  MAX_ARCHIVE_BYTES,
  MIN_PASSWORD_LENGTH,
  type HistoryChat,
} from '../../infrastructure/security/historyArchive';
import { Button, DownloadLink } from '../kit/Button';
import { SelectField, TextInput } from '../kit/Fields';

const windowSize = 50;
export const HistoryReader = ({ history }: { history: HistoryChat[] }) => {
  const [index, setIndex] = useState(0);
  const [offset, setOffset] = useState(0);
  const changeChat = (event: ChangeEvent<HTMLSelectElement>) => {
    setIndex(Number(event.currentTarget.value));
    setOffset(0);
  };
  const earlier = () => setOffset(offset - windowSize);
  const later = () => setOffset(offset + windowSize);
  if (!history.length) return <p>Archivio vuoto.</p>;
  const { messages } = history[index];
  return (
    <section className="storage-section">
      <SelectField
        data-private
        label="Chat nell’archivio"
        value={index}
        onChange={changeChat}>
        {history.map((item, i) => (
          <option key={i} value={i}>
            {item.title}
          </option>
        ))}
      </SelectField>
      <ul className="storage-list">
        {messages.slice(offset, offset + windowSize).map((message, i) => (
          <li data-private key={offset + i}>
            <strong>{message.sender}</strong> ·{' '}
            {new Date(message.time).toLocaleString('it-IT')}
            <div className="archive-message">{message.text}</div>
          </li>
        ))}
      </ul>
      {messages.length > windowSize && (
        <div className="dialog-actions">
          <Button disabled={!offset} onClick={earlier}>
            Precedenti
          </Button>
          <Button
            disabled={offset + windowSize >= messages.length}
            onClick={later}>
            Successivi
          </Button>
        </div>
      )}
    </section>
  );
};

export type ArchiveMode = 'export' | 'read';

export const HistoryArchive = ({
  mode,
  scope,
  onBack,
}: {
  mode: ArchiveMode;
  scope: string;
  onBack: () => void;
}) => {
  const store = useStore();
  const password = useRef<HTMLInputElement>(null);
  const confirmation = useRef<HTMLInputElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const task = useRef<AbortController | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [history, setHistory] = useState<HistoryChat[]>();
  const [url, setUrl] = useState('');
  const exporting = mode === 'export';
  useEffect(
    () => () => {
      task.current?.abort();
    },
    [],
  );
  useEffect(
    () => () => {
      if (url) URL.revokeObjectURL(url);
    },
    [url],
  );
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const pass = password.current?.value;
    if (!pass || task.current) return;
    const controller = new AbortController();
    task.current = controller;
    setError('');
    setBusy(true);
    try {
      if (pass.trim().length < MIN_PASSWORD_LENGTH)
        throw new Error('Scegli una password di almeno 12 caratteri.');
      if (exporting) {
        if (pass !== confirmation.current?.value)
          throw new Error('Le password non coincidono.');
        const chats = storageChats(store.getState()).filter(
          chat => (!scope || chat.key === scope) && chat.messages.length,
        );
        if (!chats.length) throw new Error('Nessun messaggio da esportare.');
        const encrypted = await sealHistory(chats, pass);
        if (!controller.signal.aborted)
          setUrl(
            URL.createObjectURL(
              new Blob([encrypted], { type: 'application/octet-stream' }),
            ),
          );
      } else {
        const selected = file.current?.files?.[0];
        if (!selected || selected.size > MAX_ARCHIVE_BYTES)
          throw new Error('Seleziona un archivio Tacitus fino a 32 MB.');
        const encrypted = new Uint8Array(await selected.arrayBuffer());
        controller.signal.throwIfAborted();
        const opened = await openHistory(encrypted, pass);
        if (!controller.signal.aborted) setHistory(opened);
      }
    } catch (reason) {
      if (!controller.signal.aborted)
        setError(
          reason instanceof Error && !(reason instanceof DOMException)
            ? reason.message
            : 'Impossibile elaborare l’archivio.',
        );
    } finally {
      if (password.current) password.current.value = '';
      if (confirmation.current) confirmation.current.value = '';
      task.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  };
  return (
    <>
      <Button onClick={onBack}>Indietro</Button>
      {history ? (
        <HistoryReader history={history} />
      ) : url ? (
        <DownloadLink href={url} download="cronologia.tacitus">
          Scarica archivio
        </DownloadLink>
      ) : (
        <form className="storage-section" onSubmit={submit} autoComplete="off">
          {exporting ? (
            <p className="settings-help">
              Esporta {scope ? 'la chat scelta' : 'tutte le chat'} per la sola
              lettura. Include testi, didascalie e nomi dei file. Esclude
              allegati, chiavi e identità. Scegli una password diversa dal
              codice di sblocco, di almeno 12 caratteri. Se la perdi, non potrai
              leggere l’archivio.
            </p>
          ) : (
            <>
              <p className="settings-help">
                L’archivio rimane aperto solo in questa finestra. Le tue chat
                non cambiano.
              </p>
              <label className="field-label">
                Archivio cifrato
                <TextInput
                  ref={file}
                  type="file"
                  accept=".tacitus"
                  required
                  disabled={busy}
                />
              </label>
            </>
          )}
          <label className="field-label">
            Password archivio
            <TextInput
              ref={password}
              type="password"
              autoComplete={exporting ? 'new-password' : 'off'}
              required
              minLength={MIN_PASSWORD_LENGTH}
              maxLength={256}
              disabled={busy}
            />
          </label>
          {exporting && (
            <label className="field-label">
              Ripeti password
              <TextInput
                ref={confirmation}
                type="password"
                autoComplete="new-password"
                required
                maxLength={256}
                disabled={busy}
              />
            </label>
          )}
          {error && <p role="alert">{error}</p>}
          <Button type="submit" variant="primary" disabled={busy}>
            {busy
              ? 'Attendi…'
              : exporting
                ? 'Crea archivio cifrato'
                : 'Leggi cronologia'}
          </Button>
        </form>
      )}
    </>
  );
};
