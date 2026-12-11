import { useRef, type KeyboardEvent } from 'react';
import { cn } from './classNames';

export type SegmentedTabOption<T extends string> = Readonly<{
  value: T;
  label: string;
  tabId?: string;
  panelId?: string;
}>;

type SegmentedTabButtonProps<T extends string> = {
  option: SegmentedTabOption<T>;
  selected: boolean;
  index: number;
  registerRef: (index: number, node: HTMLButtonElement | null) => void;
  onSelect: (value: T) => void;
  onNavigate: (index: number, event: KeyboardEvent<HTMLButtonElement>) => void;
};

const SegmentedTabButton = <T extends string>({
  index,
  onNavigate,
  onSelect,
  option,
  registerRef,
  selected,
}: SegmentedTabButtonProps<T>) => {
  const handleRef = (node: HTMLButtonElement | null) => {
    registerRef(index, node);
  };
  const handleClick = () => onSelect(option.value);
  const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    onNavigate(index, event);
  };

  return (
    <button
      ref={handleRef}
      type="button"
      role="tab"
      id={option.tabId}
      className="group-tab"
      aria-selected={selected}
      aria-controls={option.panelId}
      tabIndex={selected ? 0 : -1}
      onClick={handleClick}
      onKeyDown={handleKeyDown}>
      {option.label}
    </button>
  );
};

type SegmentedTabsProps<T extends string> = {
  options: readonly SegmentedTabOption<T>[];
  value: T;
  onChange: (value: T) => void;
  ariaLabel: string;
  className?: string;
};

export const SegmentedTabs = <T extends string>({
  ariaLabel,
  className,
  onChange,
  options,
  value,
}: SegmentedTabsProps<T>) => {
  const buttonRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const registerRef = (index: number, node: HTMLButtonElement | null) => {
    buttonRefs.current[index] = node;
  };

  const handleNavigate = (
    currentIndex: number,
    event: KeyboardEvent<HTMLButtonElement>,
  ) => {
    if (options.length === 0) return;
    let nextIndex: number | undefined;
    if (event.key === 'ArrowRight') {
      nextIndex = (currentIndex + 1) % options.length;
    } else if (event.key === 'ArrowLeft') {
      nextIndex = (currentIndex - 1 + options.length) % options.length;
    } else if (event.key === 'Home') {
      nextIndex = 0;
    } else if (event.key === 'End') {
      nextIndex = options.length - 1;
    }
    if (nextIndex === undefined) return;
    event.preventDefault();
    const targetOption = options[nextIndex];
    if (!targetOption) return;
    onChange(targetOption.value);
    buttonRefs.current[nextIndex]?.focus();
  };

  return (
    <div
      className={cn('group-tabs', className)}
      role="tablist"
      aria-label={ariaLabel}>
      {options.map((option, index) => (
        <SegmentedTabButton
          key={option.value}
          option={option}
          index={index}
          selected={option.value === value}
          registerRef={registerRef}
          onSelect={onChange}
          onNavigate={handleNavigate}
        />
      ))}
    </div>
  );
};

export default SegmentedTabs;
