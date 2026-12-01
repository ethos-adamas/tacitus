import { useState, type ReactElement, type ReactNode } from 'react';
import {
  Popover,
  PopoverContent,
  PopoverHeader,
  PopoverPortal,
  PopoverTrigger,
} from './vendor/popover';

type SettingsPopoverProps = {
  trigger: ReactElement;
  children: ReactNode;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
};

export const SettingsPopover = ({
  children,
  onOpenChange,
  open: controlledOpen,
  trigger,
}: SettingsPopoverProps) => {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
  const open = controlledOpen ?? uncontrolledOpen;
  const handleOpenChange = (nextOpen: boolean) => {
    if (controlledOpen === undefined) {
      setUncontrolledOpen(nextOpen);
    }
    onOpenChange?.(nextOpen);
  };
  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      <PopoverPortal>
        <PopoverContent
          align="end"
          className="settings-panel"
          sideOffset={8}
          collisionPadding={16}>
          <PopoverHeader className="settings-heading">
            Impostazioni Tacitus
          </PopoverHeader>
          {children}
        </PopoverContent>
      </PopoverPortal>
    </Popover>
  );
};
