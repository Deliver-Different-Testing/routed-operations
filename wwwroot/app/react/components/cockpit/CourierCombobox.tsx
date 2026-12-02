import { useEffect, useMemo, useRef, useState } from 'react';
import { TextInput } from '@mantine/core';
import type { Courier } from '../../types';

interface Props {
  value: number | null;
  couriers: Courier[];
  onChange: (courierId: number | null) => void;
  disabled?: boolean;
  /** Label shown when `value` is set but that courier is not in `couriers`
   *  (e.g. inactive), so an assigned run never reads as unassigned. */
  fallbackLabel?: string | null;
}

/**
 * Compact typeahead courier picker for the RunList Courier column. Replaces
 * the raw `<select>` which forced operators to scroll a 100+-row native
 * dropdown to find a courier. Filters client-side against the already-loaded
 * `couriers` prop (no server call).
 *
 * Behaviour:
 *   - Input shows the currently-assigned courier's `code + displayName`
 *   - Focus opens a dropdown of all couriers; typing narrows the list
 *   - Match on `code` and `displayName` (case-insensitive)
 *   - Click / Enter selects, Escape closes without change
 *   - Backspace-empty then Enter unassigns (or click the "-" row)
 *   - List capped at 50 rows to keep the popover snappy
 */
export function CourierCombobox({ value, couriers, onChange, disabled, fallbackLabel }: Props) {
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [hi, setHi] = useState(0);
  // Viewport position of the popover. The list is `position: fixed` so the
  // RunList panel's horizontal-scroll container cannot clip it on narrow
  // layouts (an `absolute` list was cut off at the panel edge).
  const [pos, setPos] = useState<{ top: number; left: number; minWidth: number } | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const selected = value != null ? couriers.find((c) => c.courierId === value) ?? null : null;
  const selectedLabel = selected ? selected.displayName : value != null ? fallbackLabel ?? '' : '';

  useEffect(() => {
    if (!open) return;
    const onDocClick = (e: MouseEvent) => {
      if (!containerRef.current) return;
      if (!containerRef.current.contains(e.target as Node)) {
        setOpen(false);
        setQuery('');
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, [open]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return couriers.slice(0, 50);
    return couriers.filter((c) =>
      (c.code ?? '').toLowerCase().includes(q)
      || (c.displayName ?? '').toLowerCase().includes(q)
      || (c.firstName ?? '').toLowerCase().includes(q)
    ).slice(0, 50);
  }, [query, couriers]);

  useEffect(() => { setHi(0); }, [query, open]);

  useEffect(() => {
    if (!open) { setPos(null); return; }
    const place = () => {
      const r = inputRef.current?.getBoundingClientRect();
      if (!r) return;
      const minWidth = Math.max(160, r.width);
      // Keep the list on screen when the input sits near the right edge.
      const left = Math.max(0, Math.min(r.left, window.innerWidth - minWidth - 4));
      setPos({ top: r.bottom + 2, left, minWidth });
    };
    place();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [open]);

  const commit = (courierId: number | null) => {
    onChange(courierId);
    setQuery('');
    setOpen(false);
    inputRef.current?.blur();
  };

  const displayValue = open ? query : selectedLabel;

  return (
    <div ref={containerRef} className="relative min-w-24">
      <TextInput
        ref={inputRef}
        size="xs"
        styles={{ input: { height: 24, minHeight: 24, paddingInline: 4 } }}
        type="text"
        disabled={disabled}
        value={displayValue}
        placeholder={selected || (value != null && fallbackLabel) ? '' : 'Assign courier...'}
        onFocus={() => setOpen(true)}
        onChange={(e) => {
          if (!open) setOpen(true);
          setQuery(e.currentTarget.value);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Escape') { setOpen(false); setQuery(''); inputRef.current?.blur(); return; }
          if (e.key === 'ArrowDown') { e.preventDefault(); setHi((i) => Math.min(i + 1, filtered.length)); return; }
          if (e.key === 'ArrowUp') { e.preventDefault(); setHi((i) => Math.max(i - 1, 0)); return; }
          if (e.key === 'Enter') {
            e.preventDefault();
            // Row 0 = "-" (unassign), rows 1..N = filtered[i-1]
            if (hi === 0) commit(null);
            else {
              const pick = filtered[hi - 1];
              if (pick) commit(pick.courierId);
            }
          }
        }}
        title="Type to filter couriers"
        aria-autocomplete="list"
        aria-expanded={open}
      />
      {open && (
        <ul
          role="listbox"
          className="z-50 max-h-64 overflow-auto bg-[color:var(--dd-surface-container)] border border-[color:var(--dd-outline-variant)] rounded shadow-lg text-xs"
          style={{ position: 'fixed', ...(pos ? { top: pos.top, left: pos.left, minWidth: pos.minWidth } : {}) }}
          onMouseDown={(e) => e.preventDefault()}
        >
          <li
            role="option"
            aria-selected={value == null}
            onMouseDown={(e) => { e.preventDefault(); commit(null); }}
            className={`px-2 py-1 cursor-pointer italic text-[color:var(--mantine-color-dimmed)] ${
              hi === 0 ? 'bg-[color:var(--mantine-primary-color-light)]' : 'hover:bg-[color:var(--mantine-primary-color-light)]'
            }`}
          >
            - unassign
          </li>
          {filtered.length === 0 && (
            <li className="px-2 py-1 text-[color:var(--mantine-color-dimmed)]">No matching couriers.</li>
          )}
          {filtered.map((c, idx) => (
            <li
              key={c.courierId}
              role="option"
              aria-selected={value === c.courierId}
              onMouseDown={(e) => { e.preventDefault(); commit(c.courierId); }}
              className={`px-2 py-1 cursor-pointer ${
                hi === idx + 1 ? 'bg-[color:var(--mantine-primary-color-light)]'
                  : value === c.courierId ? 'bg-[color:var(--mantine-primary-color-light)]'
                  : 'hover:bg-[color:var(--mantine-primary-color-light)]'
              }`}
            >
              {c.displayName}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
