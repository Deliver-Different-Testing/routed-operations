import { useMemo, useState } from 'react';
import { Anchor, Checkbox, Group, Popover, Text, TextInput } from '@mantine/core';
import dropdown from '../../styles/dropdownSurface.module.css';
import { Button } from './Button';
import { DropdownChevron } from './DropdownChevron';

// Shared checkbox multi-select dropdown used by both the Route Builder
// cockpit (FiltersBar) and the Route Viewer filter row so the two
// operator surfaces feel identical. Extracted from FiltersBar in 2026
// -08-08 when Kevin asked for the Route Viewer filters to match Routes'.
//
// Trigger: button. Empty selection shows the plural label
//   ("Regions"). Any selection shows "Regions (N)" plus the active
//   tint so operators can spot filters at a glance.
// Panel: search input at top, Select all / Clear affordances, checkbox
//   row per option, "N of M selected" footer.
// Close: click outside, Escape, or click the trigger again.
export interface MultiSelectOption { value: string; label: string; }

interface Props {
  label: string;
  options: MultiSelectOption[];
  selected: string[];
  onChange: (values: string[]) => void;
  /** Optional min-width tweak. Defaults to 8rem (matches Routes). */
  minWidth?: string;
}

const KEYLINE = '1px solid var(--dd-outline-variant)';

export function MultiSelect({ label, options, selected, onChange, minWidth = '8rem' }: Props) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const selectedSet = useMemo(() => new Set(selected), [selected]);

  const filtered = useMemo(() => {
    const needle = search.trim().toLowerCase();
    if (!needle) return options;
    return options.filter((o) => o.label.toLowerCase().includes(needle));
  }, [options, search]);

  const toggle = (v: string) => {
    if (selectedSet.has(v)) onChange(selected.filter((s) => s !== v));
    else onChange([...selected, v]);
  };
  const selectAll = () => onChange(filtered.map((o) => o.value));
  const clearAll = () => onChange([]);

  const triggerLabel = selected.length === 0 ? label : `${label} (${selected.length})`;

  return (
    <Popover opened={open} onChange={setOpen} position="bottom-start" shadow="md" radius="sm" withinPortal transitionProps={{ duration: 0 }}>
      <Popover.Target>
      <Button
        variant="neutral"
        size="sm"
        rightSection={<DropdownChevron open={open} />}
        active={selected.length > 0}
        onClick={() => setOpen((v) => !v)}
        style={{ minWidth }}
        title={selected.length
          ? selected.map((v) => options.find((o) => o.value === v)?.label ?? v).join(', ')
          : `All ${label.toLowerCase()}`}
      >
        <span>{triggerLabel}</span>
      </Button>
      </Popover.Target>
      <Popover.Dropdown p={0} className={dropdown.dropdown} fz="sm" miw="16rem" maw="24rem">
          <div style={{ padding: 8, borderBottom: KEYLINE }}>
            <TextInput
              size="xs"
              autoFocus
              value={search}
              onChange={(e) => setSearch(e.currentTarget.value)}
              placeholder={`Search ${label.toLowerCase()}...`}
            />
          </div>

          <Group gap="xs" px={8} py={4} fz="xs" style={{ borderBottom: KEYLINE, background: 'var(--dd-surface)' }}>
            <Anchor
              component="button"
              type="button"
              fz="xs"
              onClick={selectAll}
              disabled={filtered.length === 0}
              style={filtered.length === 0 ? { color: 'var(--mantine-color-dimmed)', textDecoration: 'none' } : undefined}
            >
              Select all{search.trim() ? ' (visible)' : ''}
            </Anchor>
            <Anchor
              component="button"
              type="button"
              fz="xs"
              c={selected.length === 0 ? 'dimmed' : 'red'}
              ml="auto"
              onClick={clearAll}
              disabled={selected.length === 0}
              style={selected.length === 0 ? { textDecoration: 'none' } : undefined}
            >
              Clear
            </Anchor>
          </Group>

          <ul style={{ maxHeight: 256, overflowY: 'auto', margin: 0, padding: 0, listStyle: 'none' }}>
            {filtered.length === 0 && (
              <li style={{ padding: '8px 12px' }}>
                <Text fs="italic" c="dimmed">{options.length === 0 ? 'No options.' : 'No matches.'}</Text>
              </li>
            )}
            {filtered.map((o) => (
              <li key={o.value} style={{ padding: '6px 12px' }}>
                <Checkbox
                  checked={selectedSet.has(o.value)}
                  onChange={() => toggle(o.value)}
                  label={<span style={{ display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={o.label}>{o.label}</span>}
                />
              </li>
            ))}
          </ul>

          {selected.length > 0 && (
            <Text fz="xs" c="dimmed" px="sm" py={6} style={{ borderTop: KEYLINE, background: 'var(--dd-surface)' }}>
              {selected.length} of {options.length} selected
            </Text>
          )}
      </Popover.Dropdown>
    </Popover>
  );
}
