import { Button } from '../kit/Button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogOverlay,
  DialogPortal,
  DialogTitle,
} from '../kit/vendor/dialog';

type UpdateRequiredDialogProps = {
  open: boolean;
  onReload: () => void;
};

const preventDismiss = (event: Event) => {
  event.preventDefault();
};

export const UpdateRequiredDialog = ({
  onReload,
  open,
}: UpdateRequiredDialogProps) => (
  <Dialog open={open}>
    <DialogPortal>
      <DialogOverlay className="z-[90]" />
      <DialogContent
        className="z-[90]"
        onEscapeKeyDown={preventDismiss}
        onPointerDownOutside={preventDismiss}
        onInteractOutside={preventDismiss}>
        <DialogHeader>
          <DialogTitle>Nuova versione disponibile</DialogTitle>
        </DialogHeader>
        <DialogDescription className="modal-description">
          È disponibile una versione aggiornata di Tacitus. Aggiorna per
          continuare; le conversazioni e i dati locali resteranno al sicuro.
        </DialogDescription>
        <DialogFooter>
          <Button variant="primary" onClick={onReload}>
            Aggiorna ora
          </Button>
        </DialogFooter>
      </DialogContent>
    </DialogPortal>
  </Dialog>
);

export default UpdateRequiredDialog;
