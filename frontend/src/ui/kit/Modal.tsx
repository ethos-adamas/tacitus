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
  children: ReactNode;
  footer?: ReactNode;
};

export const Modal = ({
  children,
  description,
  footer,
  onOpenChange,
  open,
  title,
  trigger,
}: ModalProps) => (
  <Dialog open={open} onOpenChange={onOpenChange}>
    {trigger && <DialogTrigger asChild>{trigger}</DialogTrigger>}
    <DialogPortal>
      <DialogOverlay />
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogClose asChild>
            <Button variant="ghost" className="icon-button" aria-label="Chiudi">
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
              <Button>Chiudi</Button>
            </DialogClose>
          </DialogFooter>
        )}
      </DialogContent>
    </DialogPortal>
  </Dialog>
);
