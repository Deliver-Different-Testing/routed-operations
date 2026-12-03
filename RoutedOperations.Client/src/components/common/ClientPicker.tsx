import { useEffect, useMemo, useRef, useState } from 'react';
import { Loader, Select } from '@mantine/core';
import { scheduleService, type LookupItem } from '../../services/scheduleService';

interface Props {
  value: number | null;
  onChange: (clientId: number | null, label: string | null) => void;
  /** Label for the "no client" option, e.g. "Default" or "All clients". */
  defaultLabel: string;
  testId?: string;
  /** Accessible name of the combobox; "Client" unless the caller says otherwise. */
  label?: string;
}

const DEFAULT_VALUE = '__default__';
const CAP_VALUE = '__capped__';
const CAP = 200;

/**
 * Pick a client by searching, not by scrolling.
 *
 * `/api/schedules/clients` caps at 200 rows (`Take(Math.Clamp(limit, 1, 200))`),
 * so a plain dropdown silently cannot reach a client whose code sorts past the
 * first 200. On Urgent that already hides Woop, which is one of the busiest.
 * This control searches on what the operator types (server side) and says when
 * the list is capped.
 *
 * `/api/clients` is the wrong source here. It scopes to the signed-in user's
 * own clients and returns nothing at all for a staff login, which is what
 * Client Overrides found first.
 *
 * Built on Mantine Select: the first option goes back to the default, the box
 * shows the picked client's name, and the options come from the server rather
 * than from Select's own client-side filter.
 */
export function ClientPicker({ value, onChange, defaultLabel, testId, label = 'Client' }: Props) {
  const [q, setQ] = useState('');
  const [results, setResults] = useState<LookupItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [capped, setCapped] = useState(false);
  /** Kept so the picked client's name survives the search moving on. */
  const selectedRef = useRef<LookupItem | null>(null);

  useEffect(() => {
    let cancelled = false;
    const query = q.trim();
    const t = setTimeout(async () => {
      setLoading(true);
      try {
        const res = await scheduleService.searchClients(query, CAP);
        if (cancelled) return;
        const rows = res.response ?? [];
        setResults(rows);
        setCapped(rows.length >= CAP);
      } catch {
        if (!cancelled) { setResults([]); setCapped(false); }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }, query ? 250 : 0);
    return () => { cancelled = true; clearTimeout(t); };
  }, [q]);

  const data = useMemo(() => {
    const rows = [...results];
    if (value != null && !rows.some((r) => r.id === value)) {
      const kept = selectedRef.current?.id === value ? selectedRef.current : null;
      rows.unshift(kept ?? ({ id: value, name: `Client #${value}` } as LookupItem));
    }
    return [
      { value: DEFAULT_VALUE, label: defaultLabel },
      ...rows.map((r) => ({ value: String(r.id), label: r.name })),
      ...(capped ? [{ value: CAP_VALUE, label: 'Showing the first 200 - type to narrow the search', disabled: true }] : []),
    ];
  }, [results, value, defaultLabel, capped]);

  return (
    <Select
      size="xs"
      w={288}
      aria-label={label}
      data-testid={testId}
      data={data}
      value={value == null ? DEFAULT_VALUE : String(value)}
      onChange={(v) => {
        if (v == null || v === CAP_VALUE) return;
        if (v === DEFAULT_VALUE) {
          selectedRef.current = null;
          onChange(null, null);
          return;
        }
        const item = results.find((r) => String(r.id) === v) ?? null;
        selectedRef.current = item;
        onChange(Number(v), item?.name ?? null);
      }}
      searchable
      allowDeselect={false}
      filter={({ options }) => options}
      onSearchChange={setQ}
      onDropdownOpen={() => setQ('')}
      rightSection={loading ? <Loader size={12} /> : undefined}
      nothingFoundMessage={q.trim() ? `No client matches "${q.trim()}".` : 'No clients.'}
      comboboxProps={{ withinPortal: true }}
    />
  );
}
