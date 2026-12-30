// URL <-> filter state for the Schedules lists, so a filtered view survives
// opening a modal, a refresh and sharing a link. Pure helpers; no React.
//
// One set of keys serves every list (Schedules, Schedule Bundles, Zone groups,
// Recurring routes); each list reads only the keys it supports. The Schedules
// page clears all of them when the tab changes, so one tab's filters never
// leak into another. Defaults are never written.
//
//   type     all | default | shared | overrides        (Schedules)
//   q        search text, `*` is a wildcard              (all lists)
//   depot    repeated, depot name                        (Schedules, Zone groups, Routes)
//   clients  CSV of client ids                           (Schedules, Zone groups)
//   active   inactive | all; absent = active             (Schedules, Routes)
//   speeds   CSV of speed ids                            (Schedules)
//   allclients 1 = also show All clients schedules       (Schedules, view as)
//   page     1-based page, absent = 1                    (Schedules)
//   view     zones; absent = groups                      (Zone groups sub-view)
//   scope    client | default; absent = both             (NZ postcode groups)

export type ScheduleTypeFilter = 'all' | 'default' | 'shared' | 'overrides';
export type ActiveFilter = 'active' | 'inactive' | 'all';
export type ZoneGroupsViewFilter = 'groups' | 'zones';
export type ScopeFilter = 'any' | 'client' | 'default';

export interface ScheduleFilters {
  type: ScheduleTypeFilter;
  q: string;
  depots: string[];
  clientIds: number[];
  active: ActiveFilter;
  speedIds: number[];
  showAllClients: boolean;
  /** 0-based page index. */
  page: number;
  view: ZoneGroupsViewFilter;
  scope: ScopeFilter;
}

const TYPES: ScheduleTypeFilter[] = ['all', 'default', 'shared', 'overrides'];
const ACTIVES: ActiveFilter[] = ['active', 'inactive', 'all'];
const SCOPES: ScopeFilter[] = ['any', 'client', 'default'];

/** Every key this module owns. */
export const FILTER_KEYS = ['type', 'q', 'depot', 'clients', 'active', 'speeds', 'allclients', 'page', 'view', 'scope'] as const;

export const EMPTY_FILTERS: ScheduleFilters = {
  type: 'all',
  q: '',
  depots: [],
  clientIds: [],
  active: 'active',
  speedIds: [],
  showAllClients: false,
  page: 0,
  view: 'groups',
  scope: 'any',
};

function parseIds(raw: string | null): number[] {
  const ids = (raw ?? '')
    .split(',')
    .map((s) => Number(s))
    .filter((n) => Number.isInteger(n) && n > 0);
  return Array.from(new Set(ids));
}

function pick<T extends string>(raw: string | null, allowed: readonly T[], fallback: T): T {
  return allowed.includes(raw as T) ? (raw as T) : fallback;
}

export function parseFilters(params: URLSearchParams): ScheduleFilters {
  const rawPage = Number(params.get('page'));
  return {
    type: pick(params.get('type'), TYPES, 'all'),
    q: params.get('q') ?? '',
    depots: params.getAll('depot').filter((d) => d !== ''),
    clientIds: parseIds(params.get('clients')),
    active: pick(params.get('active'), ACTIVES, 'active'),
    speedIds: parseIds(params.get('speeds')),
    showAllClients: params.get('allclients') === '1',
    page: Number.isInteger(rawPage) && rawPage > 1 ? rawPage - 1 : 0,
    view: params.get('view') === 'zones' ? 'zones' : 'groups',
    scope: pick(params.get('scope'), SCOPES, 'any'),
  };
}

/** Returns a copy of `params` with the filter keys replaced; other keys (tab, edit, run) are kept. */
export function writeFilters(params: URLSearchParams, f: ScheduleFilters): URLSearchParams {
  const next = new URLSearchParams(params);
  for (const k of FILTER_KEYS) next.delete(k);
  if (f.type !== 'all') next.set('type', f.type);
  const q = f.q.trim();
  if (q) next.set('q', q);
  for (const d of f.depots) next.append('depot', d);
  if (f.clientIds.length > 0) next.set('clients', f.clientIds.join(','));
  if (f.active !== 'active') next.set('active', f.active);
  if (f.speedIds.length > 0) next.set('speeds', f.speedIds.join(','));
  if (f.showAllClients) next.set('allclients', '1');
  if (f.page > 0) next.set('page', String(f.page + 1));
  if (f.view !== 'groups') next.set('view', f.view);
  if (f.scope !== 'any') next.set('scope', f.scope);
  return next;
}

/**
 * Patch helper: any change other than the page itself goes back to page 1
 * (brief: changing any filter returns to the first page).
 */
export function patchFilterParams(params: URLSearchParams, patch: Partial<ScheduleFilters>): URLSearchParams {
  const current = parseFilters(params);
  const merged = { ...current, ...patch };
  if (!('page' in patch)) merged.page = 0;
  return writeFilters(params, merged);
}

/**
 * True when a filter that can hide rows is set. `active` counts only when it
 * is not the default view, `view` and `page` never count.
 */
export function hasActiveFilters(f: Pick<ScheduleFilters, 'type' | 'q' | 'depots' | 'clientIds'> & Partial<ScheduleFilters>): boolean {
  return (
    f.type !== 'all' ||
    f.q.trim() !== '' ||
    f.depots.length > 0 ||
    f.clientIds.length > 0 ||
    (f.active != null && f.active !== 'active') ||
    (f.speedIds?.length ?? 0) > 0 ||
    (f.scope != null && f.scope !== 'any')
  );
}
