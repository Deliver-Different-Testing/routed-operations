import { useEffect, useMemo, useRef, useState } from 'react';
import { scheduleService, type LookupItem } from '../../services/scheduleService';
import { ActionIcon, Checkbox, TextInput, Box, Text, Group } from '@mantine/core';
import styles from './ClientMultiPicker.module.css';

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
  const abortRef = useRef<AbortController | null>(null);
  const debounceRef = useRef<number | null>(null);

  useEffect(() => {
    // Cancel any in-flight request when a new keystroke arrives.
    if (debounceRef.current !== null) window.clearTimeout(debounceRef.current);
    if (abortRef.current) abortRef.current.abort();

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
        setResults(res.response ?? []);
      } catch (e) {
        setError((e as Error).message);
        setResults([]);
      } finally {
        setLoading(false);
      }
    }, debounceMs);

    return () => {
      if (debounceRef.current !== null) window.clearTimeout(debounceRef.current);
    };
  }, [filter, initialList, debounceMs]);

  const shown = useMemo(() => results.slice(0, maxRender), [results, maxRender]);

  const codeFromLabel = (label: string): string => {
    const trimmed = (label ?? '').trim();
    const space = trimmed.indexOf(' ');
    return space > 0 ? trimmed.slice(0, space) : trimmed;
  };

  return (
    <div>
      <TextInput w="100%" mb={8}
        type="text"
        value={filter}
        onChange={(e) => setFilter(e.target.value)}
        placeholder={placeholder}
      />
      <Box mah={224} bdrs="sm" bd="1px solid var(--dd-outline-variant)" className={styles.s1}>
        {loading && (
          <Box p="sm" fs="italic" className={styles.s2}>Searching...</Box>
        )}
        {error && (
          <Box p="sm" fs="italic" className={styles.s3}>{error}</Box>
        )}
        {!loading && !error && shown.length === 0 && (
          <Box p="sm" fs="italic" className={styles.s2}>
            {filter.trim() ? 'No clients match.' : 'Type to search clients.'}
          </Box>
        )}
        {!loading && !error && shown.map((c) => {
          const code = codeFromLabel(c.name);
          const checked = selectedCodes.has(code);
          return (
            <label
              key={c.id}
              className={`${styles.row} ${checked ? styles.rowOn : ''}`}
            >
              <Checkbox size="xs" checked={checked}
                onChange={() => onToggle(code)} />
              <Text component="span" fz="xs">{c.name}</Text>
            </label>
          );
        })}
        {!loading && results.length > maxRender && (
          <Box p={8} ta="center" fs="italic" className={styles.s4}>
            Showing first {maxRender} of {results.length}. Refine the search to narrow.
          </Box>
        )}
      </Box>
      {selectedCodes.size > 0 && (
        <Group gap={4} align="stretch" mt={8}>
          {Array.from(selectedCodes).sort().map((c) => (
            <Text key={c} component="span" display="inline-flex" px={6} py={2} fw={500} className={styles.s5}>
              {c}
              <ActionIcon variant="subtle" color="gray" size="xs" type="button" onClick={() => onToggle(c)}>x</ActionIcon>
            </Text>
          ))}
        </Group>
      )}
    </div>
  );
}
