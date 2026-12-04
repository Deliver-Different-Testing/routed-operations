import { useEffect, useMemo, useRef, useState } from 'react';
import { scheduleService, type LookupItem } from '../../services/scheduleService';
import { Loader, MultiSelect } from '@mantine/core';

interface Props {
  /** Currently-selected client codes. Kept as a Set of code strings
   *  because operators identify clients by code, not id. */
  selectedCodes: Set<string>;
  onToggle: (code: string) => void;
  /** Optional. If provided, used as the initial browse list before the
   *  operator types anything (typically lookups.clients from the
   *  ScheduleLookups bundle). Falls back to the first server hits. */
  initialList?: LookupItem[];
  /** Debounce ms for the search input. Default 250. */
  debounceMs?: number;
  placeholder?: string;
  /** Cap the visible list. Server-side search returns up to 50 by
   *  default; keep the local render capped so the browser doesn't
   *  paint a 200-item list on a fresh browse either. */
  maxRender?: number;
}

/**
 * Multi-select client picker with server-side search. Solves the
 * "operator types a client code and gets no results" bug that came
 * from filtering the lookups-bundle client list client-side - the
 * bundle is capped at 500 alphabetically and misses codes past the
 * cutoff on any large tenant.
 *
 * Behaviour:
 *   * Debounced (250ms) search hits /api/schedules/clients?q=X
 *   * Empty query = show initialList (or the first server hits)
 *   * Selected codes render as chips below the picker with click-to-remove
 *
 * Code extraction: the LookupItem.name field is "CODE Name" per the
 * ScheduleService projection. First space split isolates the code.
 */
export function ClientMultiPicker({
  selectedCodes,
  onToggle,
  initialList,
  debounceMs = 250,
  placeholder = 'Filter clients by code / name...',
  maxRender = 100,
}: Props) {
  const [filter, setFilter] = useState('');
  const [results, setResults] = useState<LookupItem[]>(() => initialList ?? []);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const debounceRef = useRef<number | null>(null);

  useEffect(() => {
    // A newer keystroke makes this run's response stale; `cancelled` drops it.
    let cancelled = false;
    if (debounceRef.current !== null) window.clearTimeout(debounceRef.current);

    // Empty query: fall back to the initial list (or hit server for a
    // browse if no initial list was supplied). No debounce needed for
    // the initial list case.
    if (!filter.trim() && initialList) {
      setResults(initialList);
      setError(null);
      return;
    }

    debounceRef.current = window.setTimeout(async () => {
      setLoading(true);
      setError(null);
      try {
        const res = await scheduleService.searchClients(filter.trim());
        if (cancelled) return;
        setResults(res.response ?? []);
      } catch (e) {
        if (cancelled) return;
        setError((e as Error).message);
        setResults([]);
      } finally {
        if (!cancelled) setLoading(false);
      }
    }, debounceMs);

    return () => {
      cancelled = true;
      if (debounceRef.current !== null) window.clearTimeout(debounceRef.current);
    };
  }, [filter, initialList, debounceMs]);

  const codeFromLabel = (label: string): string => {
    const trimmed = (label ?? '').trim();
    const space = trimmed.indexOf(' ');
    return space > 0 ? trimmed.slice(0, space) : trimmed;
  };

  // Selected codes stay in `data` even when they drop out of the current
  // search hits, so their pills keep rendering.
  const data = useMemo(() => {
    const seen = new Set<string>();
    const rows: { value: string; label: string }[] = [];
    for (const c of results.slice(0, maxRender)) {
      const code = codeFromLabel(c.name);
      if (!code || seen.has(code)) continue;
      seen.add(code);
      rows.push({ value: code, label: c.name });
    }
    for (const code of selectedCodes) {
      if (!seen.has(code)) rows.push({ value: code, label: code });
    }
    return rows;
  }, [results, maxRender, selectedCodes]);

  return (
    <MultiSelect
      size="xs"
      w="100%"
      aria-label="Clients"
      placeholder={placeholder}
      data={data}
      value={Array.from(selectedCodes).sort()}
      onChange={(next) => {
        const nextSet = new Set(next);
        for (const c of selectedCodes) if (!nextSet.has(c)) onToggle(c);
        for (const c of next) if (!selectedCodes.has(c)) onToggle(c);
      }}
      searchable
      searchValue={filter}
      onSearchChange={setFilter}
      filter={({ options }) => options}
      hidePickedOptions={false}
      rightSection={loading ? <Loader size={12} /> : undefined}
      nothingFoundMessage={error ?? (filter.trim() ? 'No clients match.' : 'Type to search clients.')}
      comboboxProps={{ withinPortal: true }}
      maxDropdownHeight={224}
    />
  );
}
