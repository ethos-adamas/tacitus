import type { ReactElement, ReactNode } from 'react';
import { X } from 'lucide-react';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogOverlay,
  DialogPortal,
  DialogTitle,
  DialogTrigger,
} from './vendor/dialog';
import { Button } from './Button';

type ModalProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  trigger?: ReactElement;
  title: string;
  description?: string;
  closeDisabled?: boolean;
  onCloseAutoFocus?: (event: Event) => void;
  children: ReactNode;
  footer?: ReactNode;
};

export const Modal = ({
  children,
  closeDisabled = false,
  description,
  footer,
  onCloseAutoFocus,
  onOpenChange,
  open,
  title,
  trigger,
}: ModalProps) => {
  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen && closeDisabled) return;
    onOpenChange(nextOpen);
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      {trigger && <DialogTrigger asChild>{trigger}</DialogTrigger>}
      <DialogPortal>
        <DialogOverlay />
        <DialogContent onCloseAutoFocus={onCloseAutoFocus}>
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            <DialogClose asChild>
              <Button
                variant="ghost"
                className="icon-button"
                aria-label="Chiudi"
                disabled={closeDisabled}>
                <X size={22} aria-hidden="true" />
              </Button>
            </DialogClose>
          </DialogHeader>
          {description && (
            <DialogDescription className="modal-description">
              {description}
            </DialogDescription>
          )}
          <div className="modal-body">{children}</div>
          {footer ?? (
            <DialogFooter>
              <DialogClose asChild>
                <Button disabled={closeDisabled}>Chiudi</Button>
              </DialogClose>
            </DialogFooter>
          )}
        </DialogContent>
      </DialogPortal>
    </Dialog>
  );
};
