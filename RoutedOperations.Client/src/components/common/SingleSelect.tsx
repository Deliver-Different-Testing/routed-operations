import { useEffect, useMemo, useRef, useState } from 'react';
import { Paper, Text, TextInput, UnstyledButton } from '@mantine/core';
import dropdown from '../../styles/dropdownSurface.module.css';
import { Button } from './Button';

// Single-select dropdown that visually matches MultiSelect so the two
// affordances read as a set. Used where downstream logic requires
// exactly one selection (Route Viewer Region + Courier per pickDate
// spec) but the operator still expects the same trigger, search, and
// dropdown panel as the multi-select siblings on the same row.
export interface SingleSelectOption { value: string; label: string; }

interface Props {
  label: string;
  options: SingleSelectOption[];
  selected: string | null;
  onChange: (value: string | null) => void;
  /** Text for the "no selection" affordance at the top of the list
   *  (e.g. "All regions" / "All couriers"). Also used as the trigger
   *  title when nothing is selected. */
  clearLabel?: string;
  /** Optional min-width tweak. Defaults to 8rem (matches MultiSelect). */
  minWidth?: string;
}

export function SingleSelect({
  label,
  options,
  selected,
  onChange,
  clearLabel,
  minWidth = '8rem',
}: Props) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const wrapperRef = useRef<HTMLDivElement>(null);

  const filtered = useMemo(() => {
    const needle = search.trim().toLowerCase();
    if (!needle) return options;
    return options.filter((o) => o.label.toLowerCase().includes(needle));
  }, [options, search]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (wrapperRef.current && !wrapperRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const pick = (v: string | null) => {
    onChange(v);
    setOpen(false);
    setSearch('');
  };

  const selectedOption = options.find((o) => o.value === selected) ?? null;
  const triggerLabel = selectedOption
    ? `${label}: ${selectedOption.label}`
    : label;
  // Default plural: append 's' unless the label already ends in one. Any
  // ambiguous case (Fleet -> Fleets vs Company -> Companies) can pass an
  // explicit clearLabel.
  const defaultClear = `All ${label.toLowerCase()}${label.toLowerCase().endsWith('s') ? '' : 's'}`;
  const clearText = clearLabel ?? defaultClear;

  return (
    <div style={{ position: 'relative' }} ref={wrapperRef}>
      <Button
        variant="neutral"
        size="sm"
        active={selected != null}
        onClick={() => setOpen((v) => !v)}
        style={{ minWidth }}
        title={selectedOption ? selectedOption.label : clearText}
      >
        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{triggerLabel}</span>
        <Text component="span" fz="xs" c="dimmed" ml={8}>{open ? '▲' : '▼'}</Text>
      </Button>

      {open && (
        <Paper
          className={dropdown.dropdown}
          shadow="md"
          radius="sm"
          withBorder
          fz="sm"
          style={{ position: 'absolute', zIndex: 300, marginTop: 4, minWidth: '16rem', maxWidth: '24rem' }}
        >
          <div style={{ padding: 8, borderBottom: '1px solid var(--dd-outline-variant)' }}>
            <TextInput
              size="xs"
              autoFocus
              value={search}
              onChange={(e) => setSearch(e.currentTarget.value)}
              placeholder={`Search ${label.toLowerCase()}...`}
            />
          </div>

          <ul style={{ maxHeight: 256, overflowY: 'auto', margin: 0, padding: 0, listStyle: 'none' }}>
            <li>
              <UnstyledButton
                onClick={() => pick(null)}
                fz="xs"
                px="sm"
                py={6}
                w="100%"
                fw={selected == null ? 500 : undefined}
                c={selected == null ? undefined : 'dimmed'}
                bg={selected == null ? 'var(--mantine-primary-color-light)' : undefined}
                style={{ textAlign: 'left' }}
              >
                {clearText}
              </UnstyledButton>
            </li>
            {filtered.length === 0 && (
              <li style={{ padding: '8px 12px' }}>
                <Text fs="italic" c="dimmed">{options.length === 0 ? 'No options.' : 'No matches.'}</Text>
              </li>
            )}
            {filtered.map((o) => (
              <li key={o.value}>
                <UnstyledButton
                  onClick={() => pick(o.value)}
                  px="sm"
                  py={6}
                  w="100%"
                  fw={selected === o.value ? 500 : undefined}
                  bg={selected === o.value ? 'var(--mantine-primary-color-light)' : undefined}
                  style={{ textAlign: 'left' }}
                >
                  <span style={{ display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={o.label}>{o.label}</span>
                </UnstyledButton>
              </li>
            ))}
          </ul>
        </Paper>
      )}
    </div>
  );
}
