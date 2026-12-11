import { Button } from '../kit/Button';
import { Modal } from '../kit/Modal';

type UpdateRequiredDialogProps = {
  open: boolean;
  onReload: () => void;
};

export const UpdateRequiredDialog = ({
  onReload,
  open,
}: UpdateRequiredDialogProps) => (
  <Modal
    open={open}
    dismissible={false}
    priority="high"
    title="Nuova versione disponibile"
    description="È disponibile una versione aggiornata di Tacitus. Aggiorna per continuare: conversazioni e allegati resteranno al sicuro."
    footer={
      <div className="dialog-actions">
        <Button variant="primary" onClick={onReload}>
          Aggiorna ora
        </Button>
      </div>
    }
  />
);

export default UpdateRequiredDialog;
