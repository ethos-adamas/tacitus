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
  onOpenChange?: (open: boolean) => void;
  trigger?: ReactElement;
  title: string;
  description?: string;
  closeDisabled?: boolean;
  dismissible?: boolean;
  priority?: 'normal' | 'high';
  onCloseAutoFocus?: (event: Event) => void;
  children?: ReactNode;
  footer?: ReactNode;
};

const preventDismiss = (event: Event) => {
  event.preventDefault();
};

export const Modal = ({
  children,
  closeDisabled = false,
  description,
  dismissible = true,
  footer,
  onCloseAutoFocus,
  onOpenChange,
  open,
  priority = 'normal',
  title,
  trigger,
}: ModalProps) => {
  const priorityClassName =
    priority === 'high' ? 'modal-priority-top' : undefined;

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen && (closeDisabled || !dismissible)) return;
    onOpenChange?.(nextOpen);
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      {trigger && <DialogTrigger asChild>{trigger}</DialogTrigger>}
      <DialogPortal>
        <DialogOverlay className={priorityClassName} />
        <DialogContent
          className={priorityClassName}
          onCloseAutoFocus={onCloseAutoFocus}
          onEscapeKeyDown={dismissible ? undefined : preventDismiss}
          onPointerDownOutside={dismissible ? undefined : preventDismiss}
          onInteractOutside={dismissible ? undefined : preventDismiss}>
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            {dismissible && (
              <DialogClose asChild>
                <Button
                  variant="ghost"
                  className="icon-button"
                  aria-label="Chiudi"
                  disabled={closeDisabled}>
                  <X size={22} aria-hidden="true" />
                </Button>
              </DialogClose>
            )}
          </DialogHeader>
          {description && (
            <DialogDescription className="modal-description">
              {description}
            </DialogDescription>
          )}
          {children !== undefined && children !== null && (
            <div className="modal-body">{children}</div>
          )}
          {footer !== undefined ? (
            footer
          ) : dismissible ? (
            <DialogFooter>
              <DialogClose asChild>
                <Button disabled={closeDisabled}>Chiudi</Button>
              </DialogClose>
            </DialogFooter>
          ) : null}
        </DialogContent>
      </DialogPortal>
    </Dialog>
  );
};
