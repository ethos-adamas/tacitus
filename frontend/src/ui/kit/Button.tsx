import { forwardRef, type ComponentProps } from 'react';
import { cn } from './classNames';

export { Button, type ButtonVariant } from './vendor/button';

export const DownloadLink = forwardRef<HTMLAnchorElement, ComponentProps<'a'>>(
  ({ className, ...props }, ref) => (
    <a ref={ref} className={cn('download-link', className)} {...props} />
  ),
);
DownloadLink.displayName = 'DownloadLink';
