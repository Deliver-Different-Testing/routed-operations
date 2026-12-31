import { request } from './api';

/** Feature 5.1 `Routes.Direction`. Numbers, not a string union, because the
 *  column is tinyint and `CK_Routes_Direction` is the authority on what is
 *  valid. */
export const RouteDirection = {
  /** Collect from the customer. Every route that existed before Feature 5. */
  FirstMile: 1,
  /** Fan out from one origin to the drop. */
  FinalMile: 2,
} as const;
export type RouteDirectionValue = (typeof RouteDirection)[keyof typeof RouteDirection];

/** Where a final-mile route fans out from when the origin is an ADDRESS
 *  rather than a depot. Grouped because the six fields move together:
 *  a final-mile route needs a depot OR a complete coordinate pair, so
 *  "has an address origin" is one decision rather than six.
 *
 *  `radiusM` is METRES. Null means the resolver applies its own 5000 m
 *  default. */
export interface RouteOrigin {
  name: string | null;
  address: string | null;
  zip: string | null;
  latitude: number | null;
  longitude: number | null;
  radiusM: number | null;
}

/** K6: one suggestion for the final-mile origin address box, built from
 *  pickup addresses this tenant has actually used in the last 180 days.
 *
 *  Coordinates are from the most recent job at that address, not an average:
 *  the same company + zip carries several distinct points in the data because
 *  a linehaul child leg stores its own leg's pickup point. Picking a
 *  suggestion therefore fills the origin AND locates it, with no geocode
 *  round-trip. */
export interface PickupAddressSuggestion {
  label: string;
  company: string | null;
  address: string | null;
  city: string | null;
  zip: string | null;
  latitude: number | null;
  longitude: number | null;
  usageCount: number;
  lastUsedUtc: string | null;
}

export interface RouteZipcode {
  zipPolygonId: number;
  zip: string;
}

export interface RouteScheduleRef {
  /** Bound DAY-ROW id (what tblRouteSchedule stores). */
  scheduleId: number;
  name: string;
  window: string;
  days: number[];
  /** Schedule header the day row belongs to. Compare this, not scheduleId,
   *  against a header id. */
  headerId: number;
}

export interface RecurringRoute {
  routeId: number;
  name: string;
  area: string;
  defaultTargetType: number | null;   // 1=Courier, 2=Agent, 3=NetworkPartner
  defaultTargetId: number | null;
  defaultTargetName: string;
  /** @deprecated Legacy 1:1 pointer. Use `schedules` for the full bound list.
   *  Retained for readback of the primary (first) schedule. */
  scheduleId: number | null;
  /** @deprecated Legacy display; falls back to the primary schedule's name. */
  scheduleName: string;
  /** @deprecated Legacy display; falls back to the primary schedule's window. */
  scheduleWindow: string;
  /** Full M:N list of bound schedules (may be empty). */
  schedules: RouteScheduleRef[];
  active: boolean;
  /** The route only takes jobs booked on its linked schedules. */
  linkedSchedulesOnly?: boolean;
  zipcodes: RouteZipcode[];
  bulkPolygons: RouteBulkPolygonRef[];
  rosterEntryCount: number;
  /** Live recurring bookings currently bound to this route. */
  bookingCount: number;
  /** Materialised jobs currently bound to this route (Mapped Stops count). */
  mappedStopsCount: number;
  createdAt: string;
  updatedAt: string | null;
  /** Part F: signed-in email of whoever made / last saved the route. */
  createdBy?: string | null;
  updatedBy?: string | null;
  /** Feature 5.1. 1 = first mile, 2 = final mile. Every pre-existing route
   *  reads 1 because the column defaults to it. */
  direction: RouteDirectionValue;
  /** Depot a final-mile route fans out from (tblBulkRegion.BulkRegionId).
   *  Null on a first-mile route and on a final-mile route with an address
   *  origin. */
  depotId: number | null;
  /** Resolved depot name, empty string when depotId is null. */
  depotName: string;
  /** Null when the route carries no address origin at all. */
  origin: RouteOrigin | null;
  /** Final-mile tote scanning. The booking whose realised job the driver opens
   *  to scan totes on and off. Null until a master is set, and only ever set
   *  on a final-mile route. */
  masterBookingId?: number | null;
  /** "P5372BIO - Burbank to Lab" style label for the picker's selected state,
   *  so the editor does not refetch the booking to render it. */
  masterBookingLabel?: string | null;
  /** 1 = the lab accepts sealed totes, 2 = every item is scanned out. Lives on
   *  the master booking; reads 1 when the route has no master yet. */
  finalMileDeliveryMode?: FinalMileDeliveryModeValue;
}

export const FinalMileDeliveryMode = {
  /** Scan the tote, every shipment inside it is delivered. */
  SealedTotes: 1,
  /** Scan the tote, then every item out of it. */
  ScanEachItem: 2,
} as const;
export type FinalMileDeliveryModeValue =
  (typeof FinalMileDeliveryMode)[keyof typeof FinalMileDeliveryMode];

/** One booking the final-mile master picker can offer.
 *
 *  Deliberately NOT the same list as `getBookings`, which returns bookings
 *  already bound to the route. A master has to be found and promoted before it
 *  carries a routeId, and on Medical no booking carries route 15 at all, so a
 *  picker fed from that list would be empty on the one route this exists for. */
export interface RouteLinkableBooking {
  bookingId: number;
  jobNumber: string;
  jobName: string | null;
  clientName: string | null;
  pickupSummary: string | null;
  deliverySummary: string | null;
  /** The route this booking is already the final-mile master of, if any. */
  linkedRouteId: number | null;
  isMaster: boolean;
  linkedToThisRoute: boolean;
  /** True when it is a LINEHAUL master. Promoting it would take it off its
   *  run, so the server refuses and the picker says so first. */
  isLinehaulMasterElsewhere: boolean;
}

/** One live recurring booking bound to a route. Populated by
 *  `recurringRouteService.getBookings(routeId)` - lazy-loaded on
 *  expand of the "Bookings on this route" section in the edit modal. */
export interface RouteBooking {
  id: number;
  clientName: string;
  pickupWindow: string;
  days: string;
  nextDue: string | null;
}

export interface UpsertRouteBody {
  name: string;
  area: string;
  defaultTargetType: number | null;
  defaultTargetId: number | null;
  /** M:N bound schedules. Empty array clears every binding. */
  scheduleIds: number[];
  active: boolean;
  /** Omit to leave it as it is. */
  linkedSchedulesOnly?: boolean;
  zipPolygonIds: number[];
  /** Optional. Omit to keep existing bulk polygons untouched; empty array clears them. */
  bulkPolygonIds?: number[];
  /** Feature 5.1. Omit to create a first-mile route, which is what every
   *  caller did before this existed. */
  direction?: RouteDirectionValue;
  /** Only meaningful with direction = FinalMile. */
  depotId?: number | null;
  /** Only meaningful with direction = FinalMile. The server clears every
   *  origin field when direction is FirstMile, so a route flipped back to
   *  first mile cannot silently inherit an old address later. */
  origin?: RouteOrigin | null;
  /** Final-mile master. Omit or send null to LEAVE IT ALONE, so an unrelated
   *  route save cannot demote a master by omission; send 0 to clear it. */
  masterBookingId?: number | null;
  /** Omit or send null to leave it alone. Only written when the route has a
   *  master to write it to, because the column lives on the booking. */
  finalMileDeliveryMode?: FinalMileDeliveryModeValue | null;
}

/** Body of PUT /recurring-routes/{id}/master-booking. 0 clears the master. */
export interface SetRouteMasterBookingBody {
  /** The master the caller saw; null when the route had none. */
  expectedMasterBookingId: number | null;
  masterBookingId: number;
  finalMileDeliveryMode: FinalMileDeliveryModeValue | null;
}

export interface RouteBulkPolygonRef {
  polygonId: number;
  name: string;
  centroidLatitude: number;
  centroidLongitude: number;
}

export interface CopyRouteBody {
  name: string;
  defaultTargetType?: number | null;
  defaultTargetId?: number | null;
  /** Null = inherit source's schedules; empty array = start with none;
   *  non-empty = start with those. */
  scheduleIds?: number[] | null;
  copyZipcodes: boolean;
}

export interface ZipcodeLookup {
  zipPolygonId: number;
  zip: string;
  latitude: number | null;
  longitude: number | null;
}

export interface CoverageLookup {
  /** 'postcode' or 'polygon'. Decides which chip style the modal renders
   *  and which collection the pick lands in on save. */
  kind: 'postcode' | 'polygon';
  /** ZipPolygonId for a postcode, PolygonId for a polygon. */
  id: number;
  label: string;
  /** The polygon's own colour, so a polygon chip is visibly not a postcode.
   *  Null for postcodes. */
  colorHex: string | null;
  latitude: number | null;
  longitude: number | null;
}

export interface ZipPolygonShape {
  zipPolygonId: number;
  zip: string;
  latitude: number | null;
  longitude: number | null;
  wkt: string;
}

export type AssignTargetType = 'Courier' | 'Agent' | 'NetworkPartner';

export interface AssignableTarget {
  id: number;
  name: string;
  hint: string;
}

export interface AssignableTargets {
  couriers: AssignableTarget[];
  agents: AssignableTarget[];
  nps: AssignableTarget[];
}

export interface RouteRosterEntry {
  routeRosterId: number;
  routeId: number;
  targetType: number | null;
  targetId: number | null;
  targetName: string;
  rosterDate: string | null;
  dayOfWeek: number | null;
  isActive: boolean;
  createdAt: string;
}

export interface UpsertRosterBody {
  targetType: number;
  targetId: number;
  rosterDate?: string | null;
  dayOfWeek?: number | null;
}

/** One entry per live schedule header. `id` is a DAY-ROW id and is the value
 *  to submit; `headerId` is for display and matching only. */
export interface ScheduleLookup {
  id: number;
  name: string;
  startTime: string;
  endTime: string;
  days: number[];
  headerId: number;
  isActive: boolean;
  clientCodes: string[];
}

export interface CoverageMatchBody {
  direction: number;
  zipPolygonIds: number[];
  bulkPolygonIds: number[];
}

/** `scheduleId` is the same day-row id the lookup returns as `id`. */
export interface CoverageMatchRow {
  scheduleId: number;
  headerId: number;
  matchedCount: number;
  depotWide: boolean;
}

export interface CoverageMatchResponse {
  routePostcodeCount: number;
  rows: CoverageMatchRow[];
}

/**
 * Whether to OFFER a permanent delete on this route.
 *
 * Read entirely from the row the list already returned - no extra query,
 * and in particular no probe of tucJob / tucJobBooking / tblBulkJob,
 * which are the big operational tables and would be scanned once per
 * route on every page load. tblBulkJob has no index on RouteId at all.
 *
 * This is a HINT, deliberately not the authority:
 *   * Two of the six counts are filtered server-side - BookingCount is
 *     active-only, MappedStopsCount is non-void - so a route
 *     whose only references are cancelled rows reads as clear here.
 *   * It cannot see tucJob or tblLinehaulTote at all.
 *
 * Both gaps fail in the safe direction: the button may be offered on a
 * route that then refuses. The server re-counts all eight inside the
 * delete transaction and returns 409 naming what it found, which is what
 * actually protects the data.
 */
export function mayOfferHardDelete(r: RecurringRoute): boolean {
  return (r.zipcodes?.length ?? 0) === 0
    && (r.bulkPolygons?.length ?? 0) === 0
    && (r.schedules?.length ?? 0) === 0
    && (r.rosterEntryCount ?? 0) === 0
    && (r.bookingCount ?? 0) === 0
    && (r.mappedStopsCount ?? 0) === 0;
}

export const recurringRouteService = {
  list: () => request<{ response: RecurringRoute[] }>('/recurring-routes'),
  get: (id: number) => request<{ response: RecurringRoute }>(`/recurring-routes/${id}`),
  create: (body: UpsertRouteBody) =>
    request<{ response: RecurringRoute }>('/recurring-routes', {
      method: 'POST', body: JSON.stringify(body),
    }),
  /** jobsUpdated / jobsPending are present only when the default target or Active changed. */
  update: (id: number, body: UpsertRouteBody) =>
    request<{ response: RecurringRoute; jobsUpdated?: number | null; jobsPending?: number | null }>(`/recurring-routes/${id}`, {
      method: 'PUT', body: JSON.stringify(body),
    }),
  /**
   * Changes only the tote master + delivery mode of a final-mile route. 409
   * when the route's master is no longer `expectedMasterBookingId`, 400 for a
   * first-mile route or a linehaul master.
   */
  setMasterBooking: (id: number, body: SetRouteMasterBookingBody) =>
    request<{ response: RecurringRoute }>(`/recurring-routes/${id}/master-booking`, {
      method: 'PUT', body: JSON.stringify(body),
    }),
  copy:(sourceId: number, body: CopyRouteBody) =>
    request<{ response: RecurringRoute }>(`/recurring-routes/${sourceId}/copy`, {
      method: 'POST', body: JSON.stringify(body),
    }),
  /** Deactivate. The route stays in the table and stops driving prebook. */
  remove: (id: number) =>
    request<{ response: string }>(`/recurring-routes/${id}`, { method: 'DELETE' }),

  /** Remove permanently. Rejects with the server's reason (409) when the
   *  route picked up a reference since the list was loaded. */
  hardRemove: (id: number) =>
    request<{ response: string }>(`/recurring-routes/${id}/hard`, { method: 'DELETE' }),

  getBookings: (routeId: number) =>
    request<{ response: RouteBooking[] }>(`/recurring-routes/${routeId}/bookings`),

  /** Text search for a booking to promote to final-mile master. Two characters
   *  minimum, matching the linehaul picker; the server returns [] below that
   *  rather than the whole table. */
  getLinkableBookings: (routeId: number, q: string) =>
    request<{ response: RouteLinkableBooking[] }>(
      `/recurring-routes/${routeId}/linkable-bookings?q=${encodeURIComponent(q)}`),

  // #1168: active rows only unless asked (the Routes tab modal's "show inactive").
  getRoster: (routeId: number, includeInactive = false) =>
    request<{ response: RouteRosterEntry[] }>(
      `/recurring-routes/${routeId}/roster${includeInactive ? '?includeInactive=true' : ''}`),
  addRoster: (routeId: number, body: UpsertRosterBody) =>
    request<{ response: RouteRosterEntry; jobsUpdated?: number | null; jobsPending?: number | null }>(`/recurring-routes/${routeId}/roster`, {
      method: 'POST', body: JSON.stringify(body),
    }),
  removeRoster: (routeId: number, rosterId: number) =>
    request<{ response: string; jobsUpdated?: number | null; jobsPending?: number | null }>(`/recurring-routes/${routeId}/roster/${rosterId}`, {
      method: 'DELETE',
    }),

  /** One typeahead over postcodes AND custom polygons (polygons spec part 1).
   *  The modal used to have a postcode box plus a read-only polygon list,
   *  which were two inputs for one question: what ground does this route
   *  cover. */
  searchCoverage: (q: string, max = 25) =>
    request<{ response: CoverageLookup[] }>(`/recurring-routes/coverage/lookup?q=${encodeURIComponent(q)}&max=${max}`),

  searchZipcodes: (q: string, max = 25) =>
    request<{ response: ZipcodeLookup[] }>(`/recurring-routes/zipcodes/search?q=${encodeURIComponent(q)}&max=${max}`),
  /** Every zip's id + code + centroid, no shape data. Used to seed the
   *  on-map marker layer at Polygon Builder load. Cache client-side; the
   *  per-zip WKT still comes on demand from getPolygonShapes. */
  getAllZipcodeCentroids: () =>
    request<{ response: ZipcodeLookup[] }>('/recurring-routes/zipcodes/centroids'),
  getPolygonShapes: (zipPolygonIds: number[]) =>
    request<{ response: ZipPolygonShape[] }>('/recurring-routes/zipcodes/shapes', {
      method: 'POST', body: JSON.stringify(zipPolygonIds),
    }),
  getAssignableTargets: () =>
    request<{ response: AssignableTargets }>('/recurring-routes/assignable-targets'),

  /** K6 autocomplete for the final-mile origin address. `q` filters on
   *  company / city / zip; empty returns the most-used recent addresses. */
  getPickupAddressSuggestions: (q?: string, max = 15) =>
    request<{ response: PickupAddressSuggestion[] }>(
      `/recurring-routes/pickup-address-suggestions?q=${encodeURIComponent(q ?? '')}&max=${max}`,
    ),

  getSchedules: () =>
    request<{ response: ScheduleLookup[] }>('/recurring-routes/schedules/lookup'),

  /** Which live schedules deliver to at least one of the route's postcodes
   *  (final-mile route setup spec 4.2). Rows only for schedules with an
   *  overlap; an empty coverage or a first-mile route returns no rows. */
  matchScheduleCoverage: (body: CoverageMatchBody) =>
    request<{ response: CoverageMatchResponse }>('/recurring-routes/schedules/coverage-match', {
      method: 'POST', body: JSON.stringify(body),
    }),
};
