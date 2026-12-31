import type { RecurringRoute, UpsertRouteBody } from '../../services/recurringRouteService';

/** PUT body for Pause / Resume on the Routes list: the route as loaded with
 *  only `active` flipped. Direction, depot and origin go back as they are,
 *  or the server refuses the body (no direction) or would move a final-mile
 *  route's origin. Polygons, the tote master and linked-only are left out
 *  on purpose: omitted means "leave it alone" on the server, while sending
 *  the list's copy could clear what it does not show (inactive polygons). */
export function routeToggleActiveBody(r: RecurringRoute): UpsertRouteBody {
  return {
    name: r.name,
    area: r.area,
    defaultTargetType: r.defaultTargetType,
    defaultTargetId: r.defaultTargetId,
    scheduleIds: r.schedules.map((s) => s.scheduleId),
    active: !r.active,
    zipPolygonIds: r.zipcodes.map((z) => z.zipPolygonId),
    direction: r.direction,
    depotId: r.depotId,
    origin: r.origin,
  };
}
