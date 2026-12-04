import type { RecurringRoute } from '../services/recurringRouteService';

/** Text a dispatcher can search a route by: name, area, master booking, default target and schedule names. */
function searchText(r: RecurringRoute): string {
  return [
    r.name,
    r.area,
    r.masterBookingLabel,
    r.defaultTargetName,
    ...r.schedules.map((s) => s.name),
  ].filter(Boolean).join(' ').toLowerCase();
}

/** Routes matching every word in the query, in any order. An empty query matches everything. */
export function filterRoutes(routes: RecurringRoute[], query: string): RecurringRoute[] {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return routes;
  return routes.filter((r) => {
    const text = searchText(r);
    return words.every((w) => text.includes(w));
  });
}
