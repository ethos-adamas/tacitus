import * as PopoverPrimitive from 'radix-ui';
import { forwardRef, type ComponentProps } from 'react';
import { cn } from '../classNames';

export const Popover = PopoverPrimitive.Popover.Root;
export const PopoverTrigger = PopoverPrimitive.Popover.Trigger;
export const PopoverPortal = PopoverPrimitive.Popover.Portal;

export const PopoverContent = forwardRef<
  React.ElementRef<typeof PopoverPrimitive.Popover.Content>,
  React.ComponentPropsWithoutRef<typeof PopoverPrimitive.Popover.Content>
>(({ className, ...props }, ref) => (
  <PopoverPrimitive.Popover.Content
    ref={ref}
    className={cn('ui-popover-content', className)}
    {...props}
  />
));
PopoverContent.displayName = PopoverPrimitive.Popover.Content.displayName;

export const PopoverClose = PopoverPrimitive.Popover.Close;

export const PopoverHeader = ({
  className,
  ...props
}: ComponentProps<'div'>) => (
  <div className={cn('ui-popover-header', className)} {...props} />
);
