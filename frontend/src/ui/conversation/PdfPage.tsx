import { useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import {
  getDocument,
  GlobalWorkerOptions,
  type PDFDocumentProxy,
  type RenderTask,
} from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { Button } from '../kit/Button';

GlobalWorkerOptions.workerSrc = workerUrl;

// Only render the page bitmap. Never mount annotations, actions, links or embedded documents.
const PdfPage = ({
  data,
  onFailure,
}: {
  data: Uint8Array;
  onFailure: () => void;
}) => {
  const [pdf, setPdf] = useState<PDFDocumentProxy>();
  const [page, setPage] = useState(1);
  const canvas = useRef<HTMLCanvasElement>(null);
  const failure = useRef(onFailure);
  useEffect(() => {
    failure.current = onFailure;
  }, [onFailure]);
  useEffect(() => {
    let active = true;
    const task = getDocument({
      data: new Uint8Array(data),
      useWasm: false,
      useWorkerFetch: false,
      disableAutoFetch: true,
      disableStream: true,
      disableRange: true,
      disableFontFace: true,
      maxImageSize: 16_000_000,
      canvasMaxAreaInBytes: 16_000_000,
    });
    void task.promise
      .then(doc => {
        if (active) setPdf(doc);
      })
      .catch(() => {
        if (active) failure.current();
      });
    return () => {
      active = false;
      void task.destroy();
    };
  }, [data]);
  useEffect(() => {
    if (!pdf) return;
    let active = true;
    let task: RenderTask | undefined;
    void pdf
      .getPage(page)
      .then(async sheet => {
        if (!active || !canvas.current) return;
        const element = canvas.current;
        const natural = sheet.getViewport({ scale: 1 });
        const scale = Math.min(1100 / natural.width, 1500 / natural.height);
        if (!Number.isFinite(scale) || scale <= 0) {
          failure.current();
          return;
        }
        const viewport = sheet.getViewport({ scale });
        element.width = Math.ceil(viewport.width);
        element.height = Math.ceil(viewport.height);
        task = sheet.render({ canvas: element, viewport });
        await task.promise;
        sheet.cleanup();
      })
      .catch(() => {
        if (active) failure.current();
      });
    return () => {
      active = false;
      task?.cancel();
    };
  }, [page, pdf]);
  const previous = () => setPage(p => Math.max(1, p - 1));
  const next = () => setPage(p => Math.min(p + 1, pdf?.numPages ?? 1));
  return (
    <>
      <canvas ref={canvas} aria-label={'Pagina ' + page} />
      {pdf && (
        <div>
          <Button
            variant="ghost"
            disabled={page === 1}
            onClick={previous}
            aria-label="Pagina precedente">
            <ChevronLeft size={16} />
          </Button>
          {page} / {pdf.numPages}
          <Button
            variant="ghost"
            disabled={page >= pdf.numPages}
            onClick={next}
            aria-label="Pagina successiva">
            <ChevronRight size={16} />
          </Button>
        </div>
      )}
    </>
  );
};
export default PdfPage;
