import { useMemo, type ReactElement } from 'react';
import { Copy, Link2, Share2 } from 'lucide-react';
import { encode } from 'uqr';
import {
  avvisoMostrato,
  erroreMostrato,
} from '../../application/store/feedbackSlice';
import { useDispatch } from '../../application/store/hooks';
import type { TacitusId } from '../../domain/tacitusId';
import { copyTacitusId } from '../../infrastructure/clipboard/clipboard';
import {
  buildContactLink,
  canNativeShare,
  copyTextToClipboard,
  shareContactLink,
} from '../../infrastructure/contacts/contactLink';
import { Button } from '../kit/Button';
import { Modal } from '../kit/Modal';

type ShareIdentityDialogProps = {
  open: boolean;
  onClose: () => void;
  onCloseAutoFocus?: (event: Event) => void;
  trigger?: ReactElement;
  nickname: string;
  tacitusId: TacitusId;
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

const ShareIdentityDialogBody = ({
  nickname,
  onClose,
  onCloseAutoFocus,
  open,
  tacitusId,
  trigger,
}: ShareIdentityDialogProps) => {
  const dispatch = useDispatch();
  const contactLink = useMemo(() => buildContactLink(tacitusId), [tacitusId]);
  const qr = useMemo(() => {
    const encoded = encode(contactLink, { ecc: 'M', border: 2 });
    return {
      size: encoded.size,
      path: buildQrSvgPath(encoded.data),
    };
  }, [contactLink]);
  const nativeShareAvailable = canNativeShare();

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen) onClose();
  };

  const handleShareLink = async () => {
    try {
      const outcome = await shareContactLink(nickname, tacitusId);
      if (outcome === 'copied') {
        dispatch(avvisoMostrato('Link di contatto copiato.'));
      } else if (outcome === 'shared') {
        dispatch(avvisoMostrato('Link di contatto condiviso.'));
      }
    } catch {
      dispatch(erroreMostrato('Condivisione del link non riuscita.'));
    }
  };

  const handleCopyLink = async () => {
    try {
      await copyTextToClipboard(contactLink);
      dispatch(avvisoMostrato('Link di contatto copiato.'));
    } catch {
      dispatch(erroreMostrato('Copia del link non riuscita.'));
    }
  };

  const handleCopyId = async () => {
    try {
      await copyTacitusId(tacitusId);
      dispatch(avvisoMostrato('Tacitus ID copiato.'));
    } catch {
      dispatch(erroreMostrato('Copia del Tacitus ID non riuscita.'));
    }
  };

  return (
    <Modal
      open={open}
      onOpenChange={handleOpenChange}
      onCloseAutoFocus={onCloseAutoFocus}
      trigger={trigger}
      title="Il tuo contatto Tacitus"
      description="Chi scansiona il QR o apre il link può aggiungerti ai contatti."
      footer={
        <div className="dialog-actions">
          <Button type="button" onClick={onClose}>
            Chiudi
          </Button>
        </div>
      }>
      <div className="share-identity-body">
        <div className="share-qr-card">
          <svg
            className="share-qr-svg"
            viewBox={`0 0 ${qr.size} ${qr.size}`}
            shapeRendering="crispEdges"
            role="img"
            aria-label={`Codice QR per aggiungere ${nickname}`}>
            <rect width={qr.size} height={qr.size} fill="#ffffff" />
            <path d={qr.path} fill="#111111" />
          </svg>
        </div>
        <div className="share-identity-meta">
          <strong>{nickname}</strong>
          <code className="share-identity-code">{tacitusId}</code>
        </div>
        <div className="share-identity-actions">
          <Button type="button" variant="primary" onClick={handleShareLink}>
            {nativeShareAvailable ? (
              <Share2 size={18} aria-hidden="true" />
            ) : (
              <Link2 size={18} aria-hidden="true" />
            )}
            {nativeShareAvailable ? 'Condividi link' : 'Copia link'}
          </Button>
          {nativeShareAvailable && (
            <Button type="button" onClick={handleCopyLink}>
              <Link2 size={18} aria-hidden="true" />
              Copia link
            </Button>
          )}
          <Button type="button" onClick={handleCopyId}>
            <Copy size={18} aria-hidden="true" />
            Copia Tacitus ID
          </Button>
        </div>
      </div>
    </Modal>
  );
};

const ShareIdentityDialog = (props: ShareIdentityDialogProps) => {
  const handleClosedOpenChange = (nextOpen: boolean) => {
    if (!nextOpen) props.onClose();
  };

  if (!props.open) {
    if (!props.trigger) return null;
    return (
      <Modal
        open={false}
        onOpenChange={handleClosedOpenChange}
        onCloseAutoFocus={props.onCloseAutoFocus}
        trigger={props.trigger}
        title="Il tuo contatto Tacitus">
        {null}
      </Modal>
    );
  }
  return <ShareIdentityDialogBody {...props} />;
};

export default ShareIdentityDialog;
