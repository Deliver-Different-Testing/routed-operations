import { useMemo, useRef, useState } from 'react';
import { Checkbox, Popover, UnstyledButton } from '@mantine/core';
import type { Lookup } from '../../services/routeViewerService';

// Minimal chip-style multi-select for the Route Viewer pickDate filter.
// Legacy RunViewer used AngularJS md-select with checkbox rows; the React
// port keeps the same UX intent (compact popover, checkbox rows, chip
// summary) without pulling in a heavy component library. If we grow into
// grouped options or typeahead search here, swap for downshift/react-select
// - the pickDate box is the only current caller and its option counts are
// small (<50).

interface Props {
  label: string;
  options: Lookup[];
  selected: number[];
  onChange: (ids: number[]) => void;
  emptyText?: string;
  className?: string;
}

export function MultiSelectPill({
  label,
  options,
  selected,
  onChange,
  emptyText = 'All',
  className = '',
}: Props) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  const summary = useMemo(() => {
    if (selected.length === 0) return emptyText;
    if (selected.length === 1) {
      const one = options.find((o) => o.id === selected[0]);
      return one?.label ?? '1 selected';
    }
    return `${selected.length} selected`;
  }, [selected, options, emptyText]);

  const toggle = (id: number) => {
    if (selected.includes(id)) onChange(selected.filter((v) => v !== id));
    else onChange([...selected, id]);
  };

  const clearAll = () => onChange([]);

  return (
    <div className={`relative inline-block ${className}`} ref={ref}>
      <Popover opened={open} onChange={setOpen} position="bottom-start" shadow="md">
        <Popover.Target>
          <UnstyledButton
            type="button"
            onClick={() => setOpen((v) => !v)}
            className="border border-[color:var(--mantine-color-default-border)] bg-[color:var(--mantine-color-body)] text-[color:var(--mantine-color-text)] rounded-md px-2 py-1 text-xs flex items-center gap-1 min-w-[8rem]"
          >
            <span className="text-[color:var(--mantine-color-dimmed)]">{label}:</span>
            <span className="truncate">{summary}</span>
            <span className="ml-auto text-[color:var(--mantine-color-dimmed)]">{open ? '▲' : '▼'}</span>
          </UnstyledButton>
        </Popover.Target>
        <Popover.Dropdown p={0} className="max-h-72 overflow-auto min-w-[12rem]">
          {options.length > 0 && (
            <UnstyledButton
              type="button"
              onClick={clearAll}
              className="w-full text-left px-3 py-1.5 text-xs text-[color:var(--mantine-color-dimmed)] hover:bg-[color:var(--dd-surface-container)] border-b border-[color:var(--mantine-color-default-border)]"
            >
              Clear
            </UnstyledButton>
          )}
          {options.length === 0 && (
            <div className="px-3 py-2 text-xs text-[color:var(--mantine-color-dimmed)]">No options</div>
          )}
          {options.map((opt) => (
            <Checkbox
              key={opt.id}
              size="xs"
              label={opt.label}
              checked={selected.includes(opt.id)}
              onChange={() => toggle(opt.id)}
              className="px-3 py-1.5 hover:bg-[color:var(--dd-surface-container)]"
            />
          ))}
        </Popover.Dropdown>
      </Popover>
    </div>
  );
}
