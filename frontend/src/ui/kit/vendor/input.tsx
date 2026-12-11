import { forwardRef, type ComponentProps } from 'react';
import { cn } from '../classNames';

export const Input = forwardRef<HTMLInputElement, ComponentProps<'input'>>(
  ({ className, ...props }, ref) => (
    <input ref={ref} className={cn('ui-field', className)} {...props} />
  ),
);
Input.displayName = 'Input';
