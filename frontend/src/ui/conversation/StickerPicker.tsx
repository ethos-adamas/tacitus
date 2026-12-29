import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import { createSticker } from '../../infrastructure/media/sticker';
import { Button } from '../kit/Button';
import { Modal } from '../kit/Modal';

const designs = [
  ['👋', 'Ciao'],
  ['😍', 'Adoro'],
  ['🤝', 'Affare fatto'],
  ['🤔', 'Mmm…'],
  ['🥳', 'Evviva!'],
  ['💪', 'Forza!'],
  ['🫶', 'Grazie'],
  ['😴', 'Buonanotte'],
  ['☕', 'Pausa?'],
];
type Props = { onClose: () => void; onChoose: (file: File) => void };
export const StickerPicker = ({ onClose, onChoose }: Props) => {
  const [gif, setGif] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const input = useRef<HTMLInputElement>(null);
  const importFile = () => input.current?.click();
  const stickers = () => setGif(false);
  const animations = () => setGif(true);
  const chooseFile = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    if (
      gif
        ? file.type !== 'image/gif'
        : !['image/webp', 'image/png'].includes(file.type)
    ) {
      setError('Seleziona un file compatibile.');
      return;
    }
    onChoose(
      new File([file], 'adesivo-personale.' + file.type.split('/')[1], {
        type: file.type,
      }),
    );
  };
  return (
    <Modal title="Adesivi e GIF" open onOpenChange={onClose} footer={null}>
      <div className="media-actions">
        <Button variant="ghost" aria-pressed={!gif} onClick={stickers}>
          Adesivi
        </Button>
        <Button variant="ghost" aria-pressed={gif} onClick={animations}>
          GIF
        </Button>
      </div>
      <div className="sticker-list" data-animated={gif}>
        {designs.map(([symbol, title]) => {
          const choose = async () => {
            if (busy) return;
            setBusy(true);
            try {
              const file = await createSticker(symbol, title, gif);
              if (mounted.current) onChoose(file);
            } catch {
              setError('Impossibile creare l’adesivo.');
            } finally {
              setBusy(false);
            }
          };
          return (
            <Button
              key={title}
              variant="ghost"
              onClick={choose}
              disabled={busy}
              aria-label={'Invia ' + title}>
              <span aria-hidden="true">{symbol}</span>
              {title}
            </Button>
          );
        })}
      </div>
      <input
        hidden
        ref={input}
        type="file"
        accept={gif ? 'image/gif' : 'image/webp,image/png'}
        onChange={chooseFile}
      />
      <Button variant="secondary" disabled={busy} onClick={importFile}>
        {gif ? 'Invia una GIF locale' : 'Invia un adesivo PNG o WebP'}
      </Button>
      {error && <p role="alert">{error}</p>}
    </Modal>
  );
};
