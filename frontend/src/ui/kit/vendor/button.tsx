import { Slot } from 'radix-ui';
import { forwardRef, type ComponentProps, type ElementRef } from 'react';
import { cn } from '../classNames';

export type ButtonVariant = 'primary' | 'secondary' | 'danger' | 'ghost';

const BUTTON_VARIANT_CLASS: Record<ButtonVariant, string> = {
  primary: 'ui-button-primary',
  secondary: 'ui-button-secondary',
  danger: 'ui-button-danger',
  ghost: 'ui-button-ghost',
};

type ButtonProps = ComponentProps<'button'> & {
  variant?: ButtonVariant;
  asChild?: boolean;
};

export const Button = forwardRef<ElementRef<'button'>, ButtonProps>(
  (
    {
      asChild = false,
      className,
      type = 'button',
      variant = 'secondary',
      ...props
    },
    ref,
  ) => {
    const Comp = asChild ? Slot.Root : 'button';
    return (
      <Comp
        data-variant={variant}
        className={cn('ui-button', BUTTON_VARIANT_CLASS[variant], className)}
        ref={ref}
        {...(asChild ? props : { ...props, type })}
      />
    );
  },
);
Button.displayName = 'Button';
