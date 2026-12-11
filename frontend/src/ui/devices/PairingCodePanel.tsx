import type { ReactNode } from 'react';
import { Copy } from 'lucide-react';
import { Button } from '../kit/Button';
import { QrCode } from '../kit/QrCode';

type PairingCodePanelProps = {
  instruction: ReactNode;
  instructionClassName: string;
  pairingCode: string;
  codeTestId: string;
  qrLabel: string;
  copyAriaLabel: string;
  status?: string;
  busy: boolean;
  confirmLabel: string;
  cancelLabel: string;
  onCopy: () => void;
  onConfirm: () => void;
  onCancel: () => void;
};

export const PairingCodePanel = ({
  busy,
  cancelLabel,
  codeTestId,
  confirmLabel,
  copyAriaLabel,
  instruction,
  instructionClassName,
  onCancel,
  onConfirm,
  onCopy,
  pairingCode,
  qrLabel,
  status,
}: PairingCodePanelProps) => (
  <div className="device-pair-form">
    <p className={instructionClassName}>{instruction}</p>
    <QrCode
      value={pairingCode}
      ecc="L"
      label={qrLabel}
      cardClassName="device-qr-card"
    />
    <div className="device-generated-code">
      <code data-testid={codeTestId}>{pairingCode}</code>
      <Button
        type="button"
        variant="ghost"
        onClick={onCopy}
        aria-label={copyAriaLabel}>
        <Copy size={16} aria-hidden="true" />
      </Button>
    </div>
    {status && (
      <p className={instructionClassName} role="status">
        {status}
      </p>
    )}
    <Button type="button" variant="primary" disabled={busy} onClick={onConfirm}>
      {confirmLabel}
    </Button>
    <Button type="button" variant="ghost" disabled={busy} onClick={onCancel}>
      {cancelLabel}
    </Button>
  </div>
);

export default PairingCodePanel;
