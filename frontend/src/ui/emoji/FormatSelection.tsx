import { formats } from './textFormats';
import type { PointerEvent } from 'react';
import { Button } from '../kit/Button';

export const FormatSelection = ({
  apply,
}: {
  apply: (marker: string) => void;
}) => {
  const preserve = (event: PointerEvent<HTMLDivElement>) =>
    event.preventDefault();
  return (
    <div
      className="format-selection"
      role="toolbar"
      aria-label="Formatta la selezione"
      onPointerDown={preserve}>
      {formats.map(({ key, marker, label, icon: Icon }) => {
        const choose = () => apply(marker);
        return (
          <Button
            key={key}
            variant="ghost"
            aria-label={label}
            title={label + ' (Ctrl+' + key.toUpperCase() + ')'}
            onClick={choose}>
            <Icon size={16} />
          </Button>
        );
      })}
    </div>
  );
};
