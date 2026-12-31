import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { scheduleService } from '../../services/scheduleService';
import { CheckMultiSelect } from '../common/CheckMultiSelect';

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
//   - The input summarises picks as "A, B +3" (CheckMultiSelect).
//   - "Select all shown" needs a search and ticks only its loaded hits;
//     while searching, Clear also acts only on the hits.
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
  /** Fixed width for the trigger button (CSS class). */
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
  triggerWidth,
  panelTitle,
  compact = false,
  includeInactive = false,
  disabled = false,
  describedBy,
}: Props) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [debounced, setDebounced] = useState('');
  // Client details cached by id so selected pills can resolve names even
  // after the current search evicts a row.
  const [known, setKnown] = useState<Map<number, ClientOption>>(new Map());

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

  useEffect(() => {
    if (!q.data) return;
    setKnown((prev) => {
      const next = new Map(prev);
      for (const o of q.data!) next.set(o.id, o);
      return next;
    });
  }, [q.data]);

  const preChecked = useMemo(
    () => [...(hintsById?.entries() ?? [])].filter(([, h]) => h.preChecked).map(([id]) => id),
    [hintsById],
  );
  const value = useMemo(
    () => [...new Set([...selected, ...preChecked])].map(String),
    [selected, preChecked],
  );

  const data = useMemo(() => {
    const byId = new Map<number, ClientOption>();
    for (const o of q.data ?? []) byId.set(o.id, o);
    for (const id of value.map(Number)) if (!byId.has(id)) byId.set(id, known.get(id) ?? { id, name: `#${id}` });
    return [...byId.values()].map((c) => {
      const hint = hintsById?.get(c.id);
      return {
        value: String(c.id),
        label: hint?.hint ? `${c.name} - ${hint.hint}` : c.name,
        summary: c.name,
        disabled: hint?.disabled ?? false,
      };
    });
  }, [q.data, value, known, hintsById]);

  // While a search is showing, Select all / Clear act only on its hits, and
  // only once those hits are loaded (picks that do not match stay put).
  const searching = search.trim() !== '';
  const hitsReady = searching && debounced === search.trim() && !q.isFetching && q.data != null;
  const bulkRows = useMemo(() => {
    if (!searching) return undefined;
    if (!hitsReady) return [];
    const hits = new Set((q.data ?? []).map((o) => String(o.id)));
    return data.filter((o) => hits.has(o.value));
  }, [searching, hitsReady, q.data, data]);

  const width = triggerWidth ? undefined : 224;

  return (
    <CheckMultiSelect
      size={compact ? 'xs' : 'sm'}
      w={width}
      aria-label={panelTitle ?? 'Clients'}
      describedBy={describedBy}
      data={data}
      value={value}
      onChange={(vals) => {
        // Rows that are disabled (already attached etc.) are shown ticked but
        // are never part of the caller's selection.
        const ids = vals.map(Number).filter((id) => !(hintsById?.get(id)?.disabled ?? false));
        onChange(ids);
      }}
      placeholder={placeholder}
      disabled={disabled}
      searchValue={search}
      onSearchChange={setSearch}
      serverFiltered
      selectAllLabel="Select all shown"
      selectAllNeedsSearch
      bulkRows={bulkRows}
      onDropdownOpen={() => setOpen(true)}
      onDropdownClose={() => { setOpen(false); setSearch(''); }}
      loading={q.isFetching}
      nothingFoundMessage={q.isLoading ? 'Loading...' : 'No clients match.'}
      data-testid="client-multi-picker"
    />
  );
}
