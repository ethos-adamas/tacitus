import {
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type PointerEvent,
} from 'react';
import { RotateCw, Undo2 } from 'lucide-react';
import { encodeAlbumCanvas } from '../../infrastructure/album/album';
import { Button } from '../kit/Button';
import { SelectField } from '../kit/Fields';
import { Modal } from '../kit/Modal';

type Props = {
  src: string;
  onClose: () => void;
  onApply: (bytes: Uint8Array) => void;
};
type Point = { x: number; y: number };
type Stroke = { color: string; points: Point[] };
type Framing = { turn: number; zoom: number; x: number; y: number };

const renderPhoto = (
  canvas: HTMLCanvasElement,
  image: HTMLImageElement,
  frame: Framing,
  lines: readonly Stroke[],
) => {
  const { turn, zoom, x, y } = frame;
  const w = Math.max(1, Math.round(image.naturalWidth / zoom));
  const h = Math.max(1, Math.round(image.naturalHeight / zoom));
  canvas.width = turn % 2 ? h : w;
  canvas.height = turn % 2 ? w : h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.save();
  ctx.translate(canvas.width / 2, canvas.height / 2);
  ctx.rotate((turn * Math.PI) / 2);
  ctx.drawImage(
    image,
    (image.naturalWidth - w) * x,
    (image.naturalHeight - h) * y,
    w,
    h,
    -w / 2,
    -h / 2,
    w,
    h,
  );
  ctx.restore();
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.lineWidth = Math.max(2, Math.max(w, h) / 140);
  for (const stroke of lines) {
    ctx.strokeStyle = stroke.color;
    ctx.beginPath();
    for (const p of stroke.points)
      ctx.lineTo(p.x * canvas.width, p.y * canvas.height);
    ctx.stroke();
  }
};
const point = (e: PointerEvent<HTMLCanvasElement>) => {
  const rect = e.currentTarget.getBoundingClientRect();
  return {
    x: (e.clientX - rect.x) / rect.width,
    y: (e.clientY - rect.y) / rect.height,
  };
};

const PhotoEditor = ({ src, onClose, onApply }: Props) => {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [image, setImage] = useState<HTMLImageElement>();
  const [frame, setFrame] = useState<Framing>({
    turn: 0,
    zoom: 1,
    x: 0.5,
    y: 0.5,
  });
  const [lines, setLines] = useState<Stroke[]>([]);
  const [quality, setQuality] = useState(0.85);
  const [color, setColor] = useState('#db302d');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const drawing = useRef<number | undefined>(undefined);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    const photo = new Image();
    photo.onload = () => setImage(photo);
    photo.onerror = () => setError('Foto non disponibile.');
    photo.src = src;
    return () => {
      photo.onload = photo.onerror = null;
      mounted.current = false;
    };
  }, [src]);
  useEffect(() => {
    if (canvas.current && image)
      renderPhoto(canvas.current, image, frame, lines);
  }, [image, frame, lines]);
  const rotate = () => setFrame({ ...frame, turn: (frame.turn + 1) % 4 });
  const adjust = (e: ChangeEvent<HTMLInputElement>) =>
    setFrame({
      ...frame,
      [e.currentTarget.name]: Number(e.currentTarget.value),
    });
  const changeColor = (e: ChangeEvent<HTMLInputElement>) =>
    setColor(e.currentTarget.value);
  const changeQuality = (e: ChangeEvent<HTMLSelectElement>) =>
    setQuality(Number(e.currentTarget.value));
  const start = (e: PointerEvent<HTMLCanvasElement>) => {
    if (!e.isPrimary || busy || !image) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    drawing.current = e.pointerId;
    const p = point(e);
    setLines(old => [...old, { color, points: [p, p] }]);
  };
  const move = (e: PointerEvent<HTMLCanvasElement>) => {
    if (e.pointerId !== drawing.current) return;
    const p = point(e);
    setLines(old => {
      const last = old.at(-1);
      if (!last) return old;
      return [...old.slice(0, -1), { ...last, points: [...last.points, p] }];
    });
  };
  const finish = () => {
    drawing.current = undefined;
  };
  const undo = () => setLines(old => old.slice(0, -1));
  const submit = async () => {
    const element = canvas.current;
    const ctx = element?.getContext('2d');
    if (!element || !ctx || busy || !image) return;
    setBusy(true);
    try {
      const bytes = await encodeAlbumCanvas(element, ctx, quality);
      if (mounted.current) {
        onApply(bytes);
        onClose();
      }
    } catch {
      setError(
        'Impossibile elaborare la foto. Prova con una qualità inferiore.',
      );
    } finally {
      setBusy(false);
    }
  };
  const locked = lines.length > 0 || busy;
  return (
    <Modal
      title="Modifica foto"
      open
      onOpenChange={onClose}
      footer={null}
      closeDisabled={busy}>
      <div data-private>
        <canvas
          ref={canvas}
          className="photo-editor"
          aria-label="Disegna sulla foto"
          onPointerDown={start}
          onPointerMove={move}
          onLostPointerCapture={finish}
        />
      </div>
      <div className="media-actions">
        <Button variant="secondary" onClick={rotate} disabled={locked}>
          <RotateCw size={16} />
          Ruota
        </Button>
        <input
          type="color"
          value={color}
          aria-label="Colore della penna"
          onChange={changeColor}
        />
        <Button variant="ghost" disabled={!lines.length || busy} onClick={undo}>
          <Undo2 size={16} />
          Annulla tratto
        </Button>
      </div>
      <small>
        Regola il ritaglio, poi disegna sulla foto. Annulla i tratti per
        cambiare inquadratura.
      </small>
      <label className="crop-slide">
        Ritaglio
        <input
          type="range"
          min="1"
          max="4"
          step="0.05"
          name="zoom"
          disabled={locked}
          value={frame.zoom}
          onChange={adjust}
        />
      </label>
      {frame.zoom > 1 && (
        <>
          <label className="crop-slide">
            Orizzontale
            <input
              type="range"
              min="0"
              max="1"
              step="0.01"
              name="x"
              disabled={locked}
              value={frame.x}
              onChange={adjust}
            />
          </label>
          <label className="crop-slide">
            Verticale
            <input
              type="range"
              min="0"
              max="1"
              step="0.01"
              name="y"
              disabled={locked}
              value={frame.y}
              onChange={adjust}
            />
          </label>
        </>
      )}
      <SelectField label="Qualità" value={quality} onChange={changeQuality}>
        <option value="0.53">Risparmio dati</option>
        <option value="0.85">Standard</option>
        <option value="0.97">Alta</option>
      </SelectField>
      {error && <p role="alert">{error}</p>}
      <Button disabled={!image || busy} onClick={submit}>
        Applica modifiche
      </Button>
    </Modal>
  );
};
export default PhotoEditor;
