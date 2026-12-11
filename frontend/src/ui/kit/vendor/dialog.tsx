import * as DialogPrimitive from 'radix-ui';
import { forwardRef, type ComponentProps } from 'react';
import { cn } from '../classNames';

export const Dialog = DialogPrimitive.Dialog.Root;

export const DialogTrigger = DialogPrimitive.Dialog.Trigger;

export const DialogPortal = DialogPrimitive.Dialog.Portal;

export const DialogOverlay = forwardRef<
  React.ElementRef<typeof DialogPrimitive.Dialog.Overlay>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Dialog.Overlay>
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Dialog.Overlay
    ref={ref}
    className={cn('app-dialog-overlay', className)}
    {...props}
  />
));
DialogOverlay.displayName = DialogPrimitive.Dialog.Overlay.displayName;

export const DialogContent = forwardRef<
  React.ElementRef<typeof DialogPrimitive.Dialog.Content>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Dialog.Content>
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Dialog.Content
    ref={ref}
    className={cn('app-modal-dialog', className)}
    {...props}
  />
));
DialogContent.displayName = DialogPrimitive.Dialog.Content.displayName;

export const DialogTitle = DialogPrimitive.Dialog.Title;
export const DialogDescription = DialogPrimitive.Dialog.Description;
export const DialogClose = DialogPrimitive.Dialog.Close;

export const DialogHeader = ({
  className,
  ...props
}: ComponentProps<'div'>) => (
  <div className={cn('dialog-title', className)} {...props} />
);

export const DialogFooter = ({
  className,
  ...props
}: ComponentProps<'div'>) => (
  <div className={cn('dialog-actions', className)} {...props} />
);
