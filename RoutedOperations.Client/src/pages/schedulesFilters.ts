// URL <-> filter state for the Schedules tab, so a filtered view survives
// opening a modal, a refresh and sharing a link. Pure helpers; no React.

export type ScheduleTypeFilter = 'all' | 'default' | 'shared' | 'overrides';

export interface ScheduleFilters {
  type: ScheduleTypeFilter;
  q: string;
  depots: string[];
  clientIds: number[];
}

const TYPES: ScheduleTypeFilter[] = ['all', 'default', 'shared', 'overrides'];

export const EMPTY_FILTERS: ScheduleFilters = { type: 'all', q: '', depots: [], clientIds: [] };

export function parseFilters(params: URLSearchParams): ScheduleFilters {
  const rawType = params.get('type');
  const type = TYPES.includes(rawType as ScheduleTypeFilter) ? (rawType as ScheduleTypeFilter) : 'all';
  const clientIds = (params.get('clients') ?? '')
    .split(',')
    .map((s) => Number(s))
    .filter((n) => Number.isInteger(n) && n > 0);
  return {
    type,
    q: params.get('q') ?? '',
    depots: params.getAll('depot').filter((d) => d !== ''),
    clientIds: Array.from(new Set(clientIds)),
  };
}

/** Returns a copy of `params` with the filter keys replaced; other keys (tab, edit) are kept. */
export function writeFilters(params: URLSearchParams, f: ScheduleFilters): URLSearchParams {
  const next = new URLSearchParams(params);
  next.delete('type');
  next.delete('q');
  next.delete('depot');
  next.delete('clients');
  if (f.type !== 'all') next.set('type', f.type);
  const q = f.q.trim();
  if (q) next.set('q', q);
  for (const d of f.depots) next.append('depot', d);
  if (f.clientIds.length > 0) next.set('clients', f.clientIds.join(','));
  return next;
}

export function hasActiveFilters(f: ScheduleFilters): boolean {
  return f.type !== 'all' || f.q.trim() !== '' || f.depots.length > 0 || f.clientIds.length > 0;
}
