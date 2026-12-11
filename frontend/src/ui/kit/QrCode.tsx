import { useMemo } from 'react';
import { encode } from 'uqr';
import { cn } from './classNames';

export type QrErrorCorrection = 'L' | 'M' | 'Q' | 'H';

type QrCodeProps = {
  value: string;
  label: string;
  ecc?: QrErrorCorrection;
  border?: number;
  className?: string;
  cardClassName?: string;
};

const buildQrSvgPath = (matrix: boolean[][]): string => {
  const segments: string[] = [];
  for (let row = 0; row < matrix.length; row += 1) {
    const line = matrix[row];
    for (let col = 0; col < line.length; col += 1) {
      if (line[col]) {
        segments.push(`M${col},${row}h1v1h-1z`);
      }
    }
  }
  return segments.join('');
};

export const QrCode = ({
  border = 2,
  cardClassName,
  className,
  ecc = 'M',
  label,
  value,
}: QrCodeProps) => {
  const qr = useMemo(() => {
    const encoded = encode(value, { ecc, border });
    return {
      size: encoded.size,
      path: buildQrSvgPath(encoded.data),
    };
  }, [border, ecc, value]);

  return (
    <div className={cn('share-qr-card', cardClassName)}>
      <svg
        className={cn('share-qr-svg', className)}
        viewBox={`0 0 ${qr.size} ${qr.size}`}
        shapeRendering="crispEdges"
        role="img"
        aria-label={label}>
        <rect width={qr.size} height={qr.size} fill="#ffffff" />
        <path d={qr.path} fill="#111111" />
      </svg>
    </div>
  );
};

export default QrCode;
