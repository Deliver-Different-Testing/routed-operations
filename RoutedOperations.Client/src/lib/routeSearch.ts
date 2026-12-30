import type { RecurringRoute } from '../services/recurringRouteService';
import { anyFieldMatches, hasWildcard } from './wildcardMatch';

/** Fields a dispatcher can search a route by: name, area, master booking, default target and schedule names. */
function searchFields(r: RecurringRoute): Array<string | null | undefined> {
  return [
    r.name,
    r.area,
    r.masterBookingLabel,
    r.defaultTargetName,
    ...r.schedules.map((s) => s.name),
  ];
}

function searchText(r: RecurringRoute): string {
  return searchFields(r).filter(Boolean).join(' ').toLowerCase();
}

/**
 * Routes matching every word in the query, in any order. An empty query matches everything.
 * With `*` the query is one wildcard pattern (lib/wildcardMatch, same rule as the
 * Schedules server search) matched against each field; a query of only `*` matches all.
 */
export function filterRoutes(routes: RecurringRoute[], query: string): RecurringRoute[] {
  if (hasWildcard(query)) {
    const needle = query.trim();
    return routes.filter((r) => anyFieldMatches(searchFields(r), needle));
  }
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return routes;
  return routes.filter((r) => {
    const text = searchText(r);
    return words.every((w) => text.includes(w));
  });
}
