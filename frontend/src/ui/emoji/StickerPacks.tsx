import { useRef, useState, type ChangeEvent } from 'react';
import { ArrowLeft, FileUp, Trash2 } from 'lucide-react';
import type { StickerPack } from '../../domain/sticker';
import {
  importStickerPack,
  type StickerDraft,
} from '../../infrastructure/media/stickerImport';
import { Button } from '../kit/Button';
import { TextInput } from '../kit/Fields';
import { StickerImage } from './StickerImage';

type Props = {
  packs: StickerPack[];
  target?: StickerPack;
  onBack: () => void;
  onAdd: (draft: StickerDraft) => Promise<void>;
  onRemove: (id: string) => Promise<void>;
  onChoose?: (file: File) => void;
};

export const StickerPacks = ({
  packs,
  target,
  onAdd,
  onBack,
  onRemove,
  onChoose,
}: Props) => {
  const input = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState<StickerDraft>();
  const [removing, setRemoving] = useState(target);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const pickFiles = () => input.current?.click();
  const select = async (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? []);
    event.target.value = '';
    if (!files.length) return;
    setError('');
    setBusy(true);
    try {
      setDraft(await importStickerPack(files));
    } catch (reason) {
      setError(
        reason instanceof Error && reason.cause === 'sticker-pack'
          ? reason.message
          : 'Impossibile leggere il pacchetto. Controlla i file scelti.',
      );
    } finally {
      setBusy(false);
    }
  };

  const rename = (event: ChangeEvent<HTMLInputElement>) => {
    if (draft)
      setDraft({ ...draft, pack: { ...draft.pack, name: event.target.value } });
  };
  const cancel = () => {
    setError('');
    if (target || (!draft && !removing)) onBack();
    setRemoving(undefined);
    setDraft(undefined);
  };
  const apply = async () => {
    setError('');
    setBusy(true);
    try {
      if (draft)
        await onAdd({
          ...draft,
          pack: { ...draft.pack, name: draft.pack.name.trim() },
        });
      else if (removing) await onRemove(removing.id);
      onBack();
    } catch (reason) {
      setError(
        reason instanceof Error && reason.cause === 'sticker-pack'
          ? reason.message
          : 'Impossibile aggiornare i pacchetti sul dispositivo.',
      );
    } finally {
      setBusy(false);
    }
  };
  const send = () => {
    const file = draft?.files.get(draft.pack.items[0].id);
    if (file) onChoose?.(file);
  };

  return (
    <div className="sticker-management">
      <header>
        <Button
          variant="ghost"
          aria-label="Indietro"
          onClick={cancel}
          disabled={busy}>
          <ArrowLeft size={18} />
        </Button>
        <strong>
          {draft
            ? 'Anteprima pacchetto'
            : removing
              ? 'Rimuovi pacchetto'
              : 'Gestisci pacchetti'}
        </strong>
      </header>
      <div className="sticker-scroll">
        {removing ? (
          <p>
            Rimuovere «{removing.name}» dal dispositivo? I messaggi inviati
            resteranno nelle chat.
          </p>
        ) : draft ? (
          <>
            <TextInput
              value={draft.pack.name}
              maxLength={64}
              aria-label="Nome pacchetto"
              placeholder="Nome pacchetto"
              onChange={rename}
            />
            <div className="sticker-grid">
              {draft.pack.items.map(item => (
                <StickerImage
                  key={item.id}
                  item={item}
                  draft={draft.files.get(item.id)}
                />
              ))}
            </div>
          </>
        ) : (
          <>
            <Button onClick={pickFiles} disabled={busy}>
              <FileUp size={18} /> Importa da file
            </Button>
            <input
              ref={input}
              hidden
              multiple
              type="file"
              aria-label="Importa pacchetto"
              accept=".zip,.png,.webp,.gif,application/zip,image/png,image/webp,image/gif"
              onChange={select}
            />
            <p>
              Scegli immagini PNG, WebP o GIF, anche in un pacchetto ZIP
              esportato da Telegram.
            </p>
            <p>
              Fino a 120 immagini e 32 MiB. Gli sticker animati TGS e WebM non
              sono supportati.
            </p>
            {packs.map(pack => {
              const remove = () => {
                setError('');
                setRemoving(pack);
              };
              return (
                <div className="sticker-pack-row" key={pack.id}>
                  <StickerImage item={pack.items[0]} />
                  <strong>{pack.name}</strong>
                  <Button
                    variant="ghost"
                    aria-label={'Rimuovi ' + pack.name}
                    disabled={busy}
                    onClick={remove}>
                    <Trash2 size={18} />
                  </Button>
                </div>
              );
            })}
          </>
        )}
        {busy && <p role="status">Operazione in corso…</p>}
      </div>
      {error && <p role="alert">{error}</p>}
      {(removing || draft) && (
        <footer>
          <Button variant="ghost" onClick={cancel} disabled={busy}>
            Annulla
          </Button>
          {draft?.pack.items.length === 1 && (
            <Button onClick={send} disabled={busy || !onChoose}>
              Invia
            </Button>
          )}
          <Button
            variant={removing ? 'danger' : 'primary'}
            disabled={busy || Boolean(draft && !draft.pack.name.trim())}
            onClick={apply}>
            {removing ? 'Rimuovi' : 'Aggiungi'}
          </Button>
        </footer>
      )}
    </div>
  );
};
