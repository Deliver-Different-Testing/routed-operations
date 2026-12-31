import { useCallback, useEffect, useMemo, useState } from 'react';
import { useLocation, useSearchParams } from 'react-router';
import { EMPTY_FILTERS, parseFilters, patchFilterParams, type ScheduleFilters } from '../pages/schedulesFilters';

// URL-backed filter state for the Schedules lists. Every write uses
// { replace: true }, so typing and picking never add history entries, and
// keys this hook does not own (tab, edit, run, client, linehaul) are kept.
// The search box is debounced (250 ms) before it reaches the URL and the query.

/**
 * useSearchParams whose new value shows in the same render as the click.
 * React Router 7 applies a URL change inside React.startTransition, so a
 * control that reads its value from the URL kept the old value for a moment;
 * a radio even undid the browser's own tick (FE6, zone-group-delete 184). The
 * written params are shown until the URL has them, and any later URL change
 * (Back, a pasted link) replaces them. Writes use { replace: true }.
 * The location is watched as well as the params: if the URL returns to the same
 * search text before the click has settled, the params keep their identity and
 * only the location (its key) changes.
 */
export function useOptimisticSearchParams() {
  const [searchParams, setSearchParams] = useSearchParams();
  const location = useLocation();
  const [pending, setPending] = useState<URLSearchParams | null>(null);
  useEffect(() => { setPending(null); }, [searchParams, location]);
  const current = pending ?? searchParams;
  const update = useCallback(
    (fn: (prev: URLSearchParams) => URLSearchParams) => {
      const next = fn(new URLSearchParams(current));
      setPending(next);
      setSearchParams(next, { replace: true });
    },
    [current, setSearchParams],
  );
  return [current, update] as const;
}

export function useListFilters() {
  const [searchParams, update] = useOptimisticSearchParams();
  const filters = useMemo(() => parseFilters(searchParams), [searchParams]);
  const patch = useCallback(
    (p: Partial<ScheduleFilters>) => update((prev) => patchFilterParams(prev, p)),
    [update],
  );
  const [q, setQ] = useState(filters.q);
  const [debouncedQ, setDebouncedQ] = useState(filters.q.trim());
  useEffect(() => {
    const t = window.setTimeout(() => setDebouncedQ(q.trim()), 250);
    return () => window.clearTimeout(t);
  }, [q]);
  // Follow the URL when it changes from outside (a pasted link, back/forward, clear).
  useEffect(() => {
    if (filters.q.trim() !== debouncedQ) { setQ(filters.q); setDebouncedQ(filters.q.trim()); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filters.q]);
  // Mirror the settled search text into the URL (this also goes back to page 1).
  useEffect(() => {
    if (debouncedQ !== filters.q.trim()) patch({ q: debouncedQ });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debouncedQ]);
  /** Clears every filter and the search; the sub-view and sort are not filters and stay. */
  const clear = useCallback(() => {
    setQ('');
    setDebouncedQ('');
    update((prev) => {
      const { view, sort, dir } = parseFilters(prev);
      return patchFilterParams(prev, { ...EMPTY_FILTERS, view, sort, dir });
    });
  }, [update]);
  const clearSearch = useCallback(() => {
    setQ('');
    setDebouncedQ('');
    patch({ q: '' });
  }, [patch]);
  return { filters, patch, q, setQ, debouncedQ, clear, clearSearch };
}
