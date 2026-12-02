import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Checkbox, UnstyledButton, Box, Text } from '@mantine/core';
import classes from './FilterDropdown.module.css';

interface FilterDropdownProps {
  /** Small uppercase caption before the value, e.g. "Used by". */
  caption: string;
  /** Current value text, e.g. "Any app". */
  value: string;
  /** Set filters turn the pill cyan (spec 4.4.1). */
  active?: boolean;
  /** Accessible name for the pill button. */
  ariaLabel?: string;
  /** Popover content. Receives close() so an item can dismiss it. */
  children: (close: () => void) => ReactNode;
  /** Popover min width in px. */
  width?: number;
  testId?: string;
}

/** Pill button with a popover underneath (Design B dropdowns). Closes on an
 *  outside click or Esc. The popover content is only mounted while open,
 *  so its tick boxes do not crowd the page's accessible tree. */
export function FilterDropdown({ caption, value, active = false, ariaLabel, children, width = 260, testId }: FilterDropdownProps) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.stopPropagation(); setOpen(false); }
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey, true);
    };
  }, [open]);

  return (
    <Box ref={rootRef} pos="relative" display="inline-block" data-testid={testId}>
      <UnstyledButton type="button"
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="true" aria-expanded={open}
        aria-label={ariaLabel ?? `${caption}: ${value}`}
        className={`${classes.c3} ${
          active
            ? classes.c1
            : classes.c2}`}>
        <Text component="span" tt="uppercase" className={classes.c4}>{caption}:</Text>
        <Text component="span" fw={600} truncate className={classes.c5}>{value}</Text>
        <Text aria-hidden="true" component="span" className={classes.c6}>▾</Text>
      </UnstyledButton>
      {open && (
        <Box role="dialog" aria-label={caption}
          pos="absolute" left={0} mt={4} bdrs="sm" bd="1px solid var(--dd-outline-variant)" py={4} fz="xs" className={classes.c7}
          style={{ minWidth: width }}>
          {children(() => setOpen(false))}
        </Box>
      )}
    </Box>
  );
}

interface DropdownCheckRowProps {
  label: string;
  checked: boolean;
  onChange: () => void;
  count?: number;
  hint?: string;
  colour?: string;
  indeterminate?: boolean;
}

/** One tick-box row inside a FilterDropdown: label, optional colour dot,
 *  one-line hint and a right-aligned count. */
export function DropdownCheckRow({ label, checked, onChange, count, hint, colour, indeterminate = false }: DropdownCheckRowProps) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => { if (ref.current) ref.current.indeterminate = indeterminate && !checked; }, [indeterminate, checked]);
  return (
    <label className={classes.c8}>
      <Checkbox ref={ref} size="xs" checked={checked} onChange={onChange} mt={2} aria-label={label} />
      <Text component="span" flex={1} miw={0}>
        <Text component="span" display="flex" className={classes.c9}>
          {colour && <Text aria-hidden="true" component="span" w={8} h={8} bdrs="xs" className={classes.c10} style={{ background: colour }} />}
          <Text component="span" className={classes.c11}>{label}</Text>
        </Text>
        {hint && <Text component="span" display="block" lh={1.25} className={classes.c12}>{hint}</Text>}
      </Text>
      {count != null && <Text component="span" className={classes.c13}>{count}</Text>}
    </label>
  );
}
