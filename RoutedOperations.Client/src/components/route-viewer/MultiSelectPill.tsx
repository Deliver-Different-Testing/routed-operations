import { useMemo, useRef, useState } from 'react';
import { Checkbox, Popover, UnstyledButton, Text, Box } from '@mantine/core';
import type { Lookup } from '../../services/routeViewerService';
import classes from './MultiSelectPill.module.css';
import { DropdownChevron } from '../common/DropdownChevron';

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
    <div className={`${classes.c1} ${className}`} ref={ref}>
      <Popover opened={open} onChange={setOpen} position="bottom-start" shadow="md">
        <Popover.Target>
          <UnstyledButton
            type="button"
            onClick={() => setOpen((v) => !v)}
            bd="1px solid var(--dd-outline-variant)" bdrs="sm" px={8} py={4} fz="xs" display="flex" className={classes.c2}
          >
            <Text component="span" className={classes.c3}>{label}:</Text>
            <Text component="span" truncate>{summary}</Text>
            <Text component="span" ml="auto" display="inline-flex" className={classes.c3}><DropdownChevron open={open} size={14} /></Text>
          </UnstyledButton>
        </Popover.Target>
        <Popover.Dropdown p={0} className={classes.c4}>
          {options.length > 0 && (
            <UnstyledButton
              type="button"
              onClick={clearAll}
              w="100%" ta="left" px="sm" py={6} fz="xs" className={classes.c5}
            >
              Clear
            </UnstyledButton>
          )}
          {options.length === 0 && (
            <Box px="sm" py={8} fz="xs" className={classes.c3}>No options</Box>
          )}
          {options.map((opt) => (
            <Checkbox
              key={opt.id}
              size="xs"
              label={opt.label}
              checked={selected.includes(opt.id)}
              onChange={() => toggle(opt.id)}
              px="sm" py={6} className={classes.c6}
            />
          ))}
        </Popover.Dropdown>
      </Popover>
    </div>
  );
}
