import type { RecurringRoute } from '../services/recurringRouteService';
import { anyFieldMatches } from './wildcardMatch';

/** Fields a dispatcher can search a route by: name, area, depot, master booking, default target and schedule names. */
function searchFields(r: RecurringRoute): Array<string | null | undefined> {
  return [
    r.name,
    r.area,
    r.depotName,
    r.masterBookingLabel,
    r.defaultTargetName,
    ...r.schedules.map((s) => s.name),
  ];
}

/** Routes matching the list search rule (lib/wildcardMatch anyFieldMatches). */
export function filterRoutes(routes: RecurringRoute[], query: string): RecurringRoute[] {
  return routes.filter((r) => anyFieldMatches(searchFields(r), query));
}
