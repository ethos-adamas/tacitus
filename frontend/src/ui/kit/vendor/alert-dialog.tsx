import * as AlertDialogPrimitive from 'radix-ui';
import { forwardRef } from 'react';
import { cn } from '../classNames';

export const AlertDialog = AlertDialogPrimitive.AlertDialog.Root;
export const AlertDialogTrigger = AlertDialogPrimitive.AlertDialog.Trigger;
export const AlertDialogPortal = AlertDialogPrimitive.AlertDialog.Portal;

export const AlertDialogOverlay = forwardRef<
  React.ElementRef<typeof AlertDialogPrimitive.AlertDialog.Overlay>,
  React.ComponentPropsWithoutRef<
    typeof AlertDialogPrimitive.AlertDialog.Overlay
  >
>(({ className, ...props }, ref) => (
  <AlertDialogPrimitive.AlertDialog.Overlay
    ref={ref}
    className={cn('app-dialog-overlay app-alert-overlay', className)}
    {...props}
  />
));
AlertDialogOverlay.displayName =
  AlertDialogPrimitive.AlertDialog.Overlay.displayName;

export const AlertDialogContent = forwardRef<
  React.ElementRef<typeof AlertDialogPrimitive.AlertDialog.Content>,
  React.ComponentPropsWithoutRef<
    typeof AlertDialogPrimitive.AlertDialog.Content
  >
>(({ className, ...props }, ref) => (
  <AlertDialogPrimitive.AlertDialog.Content
    ref={ref}
    className={cn('app-modal-dialog app-alert-dialog', className)}
    {...props}
  />
));
AlertDialogContent.displayName =
  AlertDialogPrimitive.AlertDialog.Content.displayName;

export const AlertDialogTitle = AlertDialogPrimitive.AlertDialog.Title;
export const AlertDialogDescription =
  AlertDialogPrimitive.AlertDialog.Description;
export const AlertDialogCancel = AlertDialogPrimitive.AlertDialog.Cancel;
export const AlertDialogAction = AlertDialogPrimitive.AlertDialog.Action;
