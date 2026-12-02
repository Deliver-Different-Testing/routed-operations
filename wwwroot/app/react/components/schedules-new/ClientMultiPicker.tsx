import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { DropdownPortal } from '../common/DropdownPortal';
import { scheduleService } from '../../services/scheduleService';
import { TextInput } from '@mantine/core';
import { Button } from '../common/Button';

// Async-loaded multi-select client picker for the Schedules NEW page.
// Powers the "View as" filter (multi-client union) + the Attach
// Clients modal (single schedule's client set).
//
// Behaviour Kevin asked for:
//   - Opens showing the first 50 clients alphabetically.
//   - Live server-side search when the operator types (250ms
//     debounce). Backend endpoint /api/schedules/clients caps at 50
//     rows per response.
//   - Checkbox per row; ticked = in the selection set.
//   - Selection persists across searches (a picked client stays in
//     the "selected" set even when it drops out of the current
//     search hits).
//   - Trigger button reports "N selected" or the plural label.
//   - Optional per-row disabled-with-hint (e.g. "already attached",
//     "has own override #1051") for the Attach Clients modal use.

export interface ClientOption {
  id: number;
  name: string;
}

export interface ClientHint {
  /** When set, disables the row and renders the text after the name. */
  disabled?: boolean;
  hint?: string;
  /** When true, the row starts pre-checked. Used by Attach modal to
   *  show already-attached clients. */
  preChecked?: boolean;
}

interface Props {
  /** Currently selected client ids. Controlled by parent. */
  selected: number[];
  onChange: (ids: number[]) => void;
  /** Trigger button text when nothing is selected. */
  placeholder?: string;
  /** Extra per-client hints (already attached, has override, etc). */
  hintsById?: Map<number, ClientHint>;
  /** Fixed width for the trigger button (Tailwind class). */
  triggerWidth?: string;
  /** Label rendered inside the panel header. */
  panelTitle?: string;
  /** When true, renders the trigger button at DepotMultiPicker's compact
   *  shape (text-xs / py-1) so a toolbar row that mixes both pickers
   *  reads as one visual band. Off by default so existing callers keep
   *  the standard py-1.5 / text-sm size. (Steve toolbar-alignment note
   *  2026-09-24.) */
  compact?: boolean;
  /** S3: also list inactive accounts (labelled "(inactive)" by the server).
   *  On for the schedule modals, off for the list's "View as" filter. */
  includeInactive?: boolean;
  /** F3 (Marcus, 16 Nov release): the whole picker is off, not just the
   *  caller's submit button. The trigger cannot open the panel. */
  disabled?: boolean;
  /** Id of the element that explains the picker's state (F3: the empty
   *  bundle notice), wired to the trigger as aria-describedby. */
  describedBy?: string;
}

export function ClientMultiPicker({
  selected,
  onChange,
  placeholder = 'All clients',
  hintsById,
  triggerWidth = 'w-56',
  panelTitle,
  compact = false,
  includeInactive = false,
  disabled = false,
  describedBy,
}: Props) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [debounced, setDebounced] = useState('');
  // Client details cached by id so the trigger label + hint list can
  // resolve names even after the current search evicts a row.
  const [known, setKnown] = useState<Map<number, ClientOption>>(new Map());
  const wrapperRef = useRef<HTMLDivElement>(null);

  // Debounce the search input so we don't fire a fetch per keystroke.
  useEffect(() => {
    const t = window.setTimeout(() => setDebounced(search.trim()), 250);
    return () => window.clearTimeout(t);
  }, [search]);

  // Load first-50 on open + on every debounced-search change.
  const q = useQuery({
    queryKey: ['schedules-v2-client-picker', debounced, includeInactive],
    queryFn: () => scheduleService.searchClients(debounced, 50, includeInactive).then((r) => r.response),
    enabled: open,
    staleTime: 30_000,
  });

  // Merge new results into the "known" cache so labels stay resolved.
  useEffect(() => {
    if (!q.data) return;
    setKnown((prev) => {
      const next = new Map(prev);
      for (const o of q.data!) next.set(o.id, o);
      return next;
    });
  }, [q.data]);

  const selectedSet = useMemo(() => new Set(selected), [selected]);
  const toggle = (id: number) => {
    if (selectedSet.has(id)) onChange(selected.filter((v) => v !== id));
    else onChange([...selected, id]);
  };
  const clearAll = () => onChange([]);

  // Trigger label: N selected, or the first name + overflow.
  const triggerLabel = useMemo(() => {
    if (selected.length === 0) return placeholder;
    if (selected.length === 1) {
      const first = known.get(selected[0]);
      return first?.name ?? `#${selected[0]}`;
    }
    return `${selected.length} clients`;
  }, [selected, known, placeholder]);

  const options = q.data ?? [];

  return (
    <div ref={wrapperRef} className={`relative ${triggerWidth}`}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        disabled={disabled}
        aria-describedby={describedBy}
        className={
          (disabled ? 'opacity-50 cursor-not-allowed ' : '') + (compact
            ? 'w-full flex items-center justify-between pl-2 pr-1 py-1 text-xs border border-[color:var(--dd-outline-variant)] rounded bg-[color:var(--dd-surface-container)] text-left focus:outline-none focus:ring-2 focus:ring-[color:var(--mantine-primary-color-filled)]'
            : 'w-full flex items-center justify-between pl-3 pr-2 py-1.5 text-sm border border-[color:var(--dd-outline-variant)] rounded bg-[color:var(--dd-surface-container)] text-left focus:outline-none focus:ring-2 focus:ring-[color:var(--mantine-primary-color-filled)]')
        }
      >
        <span className={selected.length === 0 ? 'text-[color:var(--mantine-color-dimmed)]' : 'text-[color:var(--mantine-color-text)]'}>
          {triggerLabel}
        </span>
        <span className="text-[color:var(--mantine-color-dimmed)] text-xs">▼</span>
      </button>

      <DropdownPortal
        anchorRef={wrapperRef}
        open={open && !disabled}
        onDismiss={() => setOpen(false)}
        width={320}
        data-testid="client-multi-picker-panel"
      >
        <>
          {panelTitle && (
            <div className="shrink-0 px-3 pt-3 pb-2 text-xs uppercase tracking-wide text-[color:var(--mantine-color-dimmed)]">
              {panelTitle}
            </div>
          )}
          <div className="shrink-0 p-2 border-b border-[color:var(--dd-outline-variant)]">
            <TextInput className="w-full"
              type="search"
              autoFocus
              placeholder="Search clients..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>

          {/* flex-1 min-h-0 rather than a fixed max-h: the portal caps
              the panel to the space actually available. */}
          <div className="flex-1 min-h-0 overflow-y-auto">
            {q.isLoading && (
              <div className="p-3 text-xs text-[color:var(--mantine-color-dimmed)] text-center">Loading...</div>
            )}
            {!q.isLoading && options.length === 0 && (
              <div className="p-3 text-xs text-[color:var(--mantine-color-dimmed)] text-center">No clients match.</div>
            )}
            {options.map((c) => {
              const hint = hintsById?.get(c.id);
              const isDisabled = hint?.disabled ?? false;
              const isChecked = selectedSet.has(c.id) || (hint?.preChecked ?? false);
              return (
                <label
                  key={c.id}
                  className={`flex items-center gap-2 px-3 py-2 text-sm border-b border-[color:var(--dd-outline-variant)] last:border-b-0 ${
                    isDisabled ? 'opacity-50 cursor-not-allowed' : 'hover:bg-[color:var(--dd-surface)] cursor-pointer'
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={isChecked}
                    disabled={isDisabled}
                    onChange={() => !isDisabled && toggle(c.id)}
                    className="accent-[color:var(--mantine-primary-color-filled)]"
                  />
                  <span className="flex-1 text-[color:var(--mantine-color-text)]">{c.name}</span>
                  {hint?.hint && (
                    <span className="text-[10px] text-[color:var(--mantine-color-dimmed)]">{hint.hint}</span>
                  )}
                </label>
              );
            })}
          </div>

          <div className="shrink-0 flex items-center justify-between px-3 py-2 border-t border-[color:var(--dd-outline-variant)] bg-[color:var(--dd-surface)] text-xs">
            <span className="text-[color:var(--mantine-color-dimmed)]">
              {selected.length === 0 ? 'Nothing selected' : `${selected.length} selected`}
            </span>
            <div className="flex gap-2">
              {selected.length > 0 && (
                <Button variant="ghost" size="sm"
                  type="button"
                  onClick={clearAll}
                >
                  Clear
                </Button>
              )}
              <Button variant="ghost" size="sm"
                type="button"
                onClick={() => setOpen(false)}
              >
                Done
              </Button>
            </div>
          </div>
        </>
      </DropdownPortal>
    </div>
  );
}
