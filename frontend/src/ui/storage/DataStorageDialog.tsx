import { HistoryArchive, type ArchiveMode } from './HistoryArchive';
import { useEffect, useState, type ChangeEvent } from 'react';
import { useSelector, useStore } from '../../application/store/hooks';
import {
  storageChats,
  storageReport,
  categories,
  type Category,
  type StorageItem,
} from '../../application/storage/storageReport';
import { formatFileSize } from '../../domain/messaggi';
import { leggiIdentitaLocale } from '../../infrastructure/identity/identitaLocaleCorrente';
import {
  measureStorage,
  removeLocalCopies,
} from '../../infrastructure/persistence/localStorageUsage';
import { estimateStorage } from '../../infrastructure/persistence/storageEstimate';
import {
  checkSyncedAsset,
  type AssetStatus,
} from '../../infrastructure/media/assetSyncBridge';
import { Button } from '../kit/Button';
import { CheckboxField, SelectField } from '../kit/Fields';
import { ConfirmDialog } from '../kit/ConfirmDialog';
import { Modal } from '../kit/Modal';
import './storage.css';

type Report = ReturnType<typeof storageReport>;
type Props = { onClose: () => void; onCloseAutoFocus?: (event: Event) => void };
type Estimate = Awaited<ReturnType<typeof estimateStorage>>;

const sumBytes = (items: StorageItem[]) =>
  items.reduce((sum, item) => sum + item.bytes, 0);

const Choice = ({
  category,
  bytes,
  selected,
  onToggle,
}: {
  category: Category;
  bytes: number;
  selected: boolean;
  onToggle: (category: Category) => void;
}) => {
  const toggle = () => onToggle(category);
  return (
    <CheckboxField
      label={category + ' · ' + formatFileSize(bytes)}
      checked={selected}
      onCheckedChange={toggle}
      disabled={!bytes}
    />
  );
};

const Cleanup = ({
  items,
  scope,
  onRefresh,
}: {
  items: StorageItem[];
  scope: string;
  onRefresh: () => void;
}) => {
  const [selected, setSelected] = useState<Category[]>([]);
  const eligible = items.filter(
    item => item.bytes && (!scope || item.owners.size === 1),
  );
  const targets = eligible.filter(item => selected.includes(item.category));
  const toggle = (category: Category) =>
    setSelected(current =>
      current.includes(category)
        ? current.filter(value => value !== category)
        : [...current, category],
    );
  const remove = async () => {
    try {
      await removeLocalCopies(leggiIdentitaLocale(), targets);
    } catch {
      throw new Error(
        'Rimozione incompleta. Aggiorna il riepilogo prima di riprovare.',
      );
    }
    onRefresh();
  };
  if (!eligible.length)
    return (
      <p className="settings-help">
        Nessuna copia locale da rimuovere per questa selezione.
      </p>
    );
  const size = formatFileSize(sumBytes(targets));
  return (
    <section className="storage-section">
      <strong>Libera spazio</strong>
      <div className="storage-choices">
        {categories.map(category => (
          <Choice
            key={category}
            category={category}
            bytes={sumBytes(
              eligible.filter(item => item.category === category),
            )}
            selected={selected.includes(category)}
            onToggle={toggle}
          />
        ))}
      </div>
      {scope && items.some(item => item.owners.size > 1) && (
        <p className="settings-help">
          Le copie condivise da più chat restano disponibili.
        </p>
      )}
      <ConfirmDialog
        trigger={<Button disabled={!targets.length}>Libera {size}</Button>}
        title={`Rimuovere ${size} di allegati?`}
        description={`${selected.join(', ')}. Rimuovi le copie solo da questo dispositivo${scope ? ' nella chat scelta' : ' in tutte le chat'}. Messaggi e contatti resteranno. Gli allegati potrebbero tornare con la sincronizzazione. Se non hai altre copie, potresti perderli per sempre.`}
        confirmLabel="Rimuovi copie locali"
        onConfirm={remove}
      />
    </section>
  );
};

const pageSize = 10;

const Attachments = ({ items }: { items: StorageItem[] }) => {
  const [page, setPage] = useState(0);
  const [checking, setChecking] = useState<StorageItem>();
  const [result, setResult] = useState<{
    item: StorageItem;
    replies: AssetStatus[];
  }>();
  const { dispositivi, deviceIdLocale } = useSelector(
    state => state.dispositivi,
  );
  const siblings = dispositivi.filter(
    device => device.deviceId !== deviceIdLocale,
  );
  const connected =
    useSelector(state => state.connessioneRelay === 'online') &&
    siblings.some(device => device.online);
  const verify = async (event: React.MouseEvent<HTMLButtonElement>) => {
    const item = items[Number(event.currentTarget.value)];
    setResult(undefined);
    setChecking(item);
    const replies = await checkSyncedAsset(
      item.assetKind,
      item.scopeId,
      item.assetId,
    ).catch(() => []);
    setResult({ item, replies });
    setChecking(undefined);
  };
  const prev = () => setPage(page - 1);
  const next = () => setPage(page + 1);
  if (!items.length) return null;
  return (
    <section className="storage-section">
      <strong>Allegati dal più pesante</strong>
      <p className="settings-help">
        {!siblings.length
          ? 'Nessun altro dispositivo collegato.'
          : connected
            ? 'Verifica le copie sui dispositivi collegati senza scaricarle.'
            : 'Per verificare le copie, connetti almeno due dispositivi.'}
      </p>
      <ul className="storage-list">
        {items.slice(page * pageSize, (page + 1) * pageSize).map((item, i) => (
          <li key={item.scopeId + item.assetKind + item.assetId}>
            <div className="storage-row">
              <div className="storage-label" data-private>
                <bdi>{item.label}</bdi>
                <small>
                  {item.chat} ·{' '}
                  {new Date(item.date).toLocaleDateString('it-IT')}
                </small>
              </div>
              <span>
                {item.bytes ? formatFileSize(item.bytes) : 'Assente qui'}
              </span>
              {siblings.length > 0 && (
                <Button
                  variant="ghost"
                  value={page * pageSize + i}
                  onClick={verify}
                  disabled={!connected || !!checking}>
                  {checking === item ? 'Attendi…' : 'Verifica'}
                </Button>
              )}
            </div>
            {result?.item === item && (
              <p role="status" data-private className="settings-help">
                {siblings
                  .map(device => {
                    const reply = result.replies.find(
                      row => row.deviceId === device.deviceId,
                    );
                    return (
                      device.label +
                      ' · ' +
                      (reply
                        ? reply.available
                          ? 'Disponibile'
                          : 'Copia non trovata'
                        : 'Non verificato')
                    );
                  })
                  .join(' · ')}
              </p>
            )}
          </li>
        ))}
      </ul>
      {items.length > pageSize && (
        <div className="dialog-actions">
          <Button disabled={!page} onClick={prev}>
            Precedenti
          </Button>
          <Button
            disabled={(page + 1) * pageSize >= items.length}
            onClick={next}>
            Successivi
          </Button>
        </div>
      )}
    </section>
  );
};

const Overview = ({
  report,
  estimate,
  onRefresh,
}: {
  report: Report;
  estimate: Estimate;
  onRefresh: () => void;
}) => {
  const [scope, setScope] = useState('');
  const [mode, setMode] = useState<ArchiveMode>();
  const exportHistory = () => setMode('export');
  const readHistory = () => setMode('read');
  const back = () => setMode(undefined);
  if (mode) return <HistoryArchive mode={mode} scope={scope} onBack={back} />;
  const changeScope = (e: ChangeEvent<HTMLSelectElement>) =>
    setScope(e.currentTarget.value);
  const items = scope
    ? report.attachments.filter(item => item.owners.has(scope))
    : report.attachments;
  return (
    <>
      <section className="storage-section">
        <div className="storage-row">
          <strong>Spazio occupato</strong>
          <strong>{formatFileSize(estimate?.usage ?? report.total)}</strong>
        </div>
        <p className="settings-help">
          {estimate
            ? `Stima del browser per Tacitus. Restano ${formatFileSize(estimate.available)}.`
            : 'Totale delle conversazioni e degli allegati locali misurati.'}
        </p>
        <SelectField
          data-private
          label="Conversazione"
          value={scope}
          onChange={changeScope}>
          <option value="">
            Tutte le chat · {formatFileSize(report.total)}
          </option>
          {report.conversations.map(chat => (
            <option key={chat.key} value={chat.key}>
              {chat.title} · {formatFileSize(chat.bytes)}
            </option>
          ))}
        </SelectField>
        <p className="settings-help">
          Le dimensioni per chat includono messaggi e allegati cifrati.
          Trasferimenti e registrazioni in attesa sono esclusi.
        </p>
      </section>
      <Button onClick={onRefresh}>Aggiorna riepilogo</Button>
      <Cleanup
        key={'cleanup' + scope}
        items={items}
        scope={scope}
        onRefresh={onRefresh}
      />
      <section className="storage-section">
        <strong>Cronologia cifrata</strong>
        <div className="storage-row">
          <Button onClick={exportHistory}>Esporta cronologia</Button>
          <Button onClick={readHistory}>Apri archivio</Button>
        </div>
      </section>
      <Attachments key={'attachments' + scope} items={items} />
    </>
  );
};

const DataStorageDialog = ({ onClose, onCloseAutoFocus }: Props) => {
  const store = useStore();
  const [view, setView] = useState<{ report: Report; estimate: Estimate }>();
  const [failed, setFailed] = useState(false);
  const [revision, setRevision] = useState(0);
  const refresh = () => {
    setView(undefined);
    setFailed(false);
    setRevision(n => n + 1);
  };
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const load = async () => {
      try {
        const identity = leggiIdentitaLocale();
        const [inventory, estimate] = await Promise.all([
          measureStorage(identity, signal),
          estimateStorage(),
        ]);
        if (!signal.aborted && identity === leggiIdentitaLocale())
          setView({
            report: storageReport(storageChats(store.getState()), inventory),
            estimate,
          });
      } catch {
        if (!signal.aborted) setFailed(true);
      }
    };
    void load();
    return () => controller.abort();
  }, [store, revision]);
  const changeOpen = (open: boolean) => {
    if (!open) onClose();
  };
  return (
    <Modal
      open
      onOpenChange={changeOpen}
      onCloseAutoFocus={onCloseAutoFocus}
      title="Dati e archiviazione">
      {view ? (
        <Overview
          report={view.report}
          estimate={view.estimate}
          onRefresh={refresh}
        />
      ) : failed ? (
        <p role="alert">Impossibile leggere lo spazio occupato.</p>
      ) : (
        <p role="status">Calcolo dello spazio…</p>
      )}
      {failed && <Button onClick={refresh}>Aggiorna riepilogo</Button>}
    </Modal>
  );
};
export default DataStorageDialog;
