import { request } from './api';

export interface PolygonPoint {
  /** 0 = the polygon's first ring. Multi-ring polygons use 1, 2, ... for
   *  holes and / or disjoint pieces. Winding order distinguishes hole vs
   *  outer (CCW = new outer piece, CW = hole of the preceding outer),
   *  matching Google Maps Polygon.setPaths() interpretation. Legacy
   *  pre-2026-08-06 rows are all ringIndex = 0. */
  ringIndex: number;
  orderIndex: number;
  lat: number;
  lng: number;
}

export interface BulkPolygonAttachedRoute {
  routeId: number;
  routeName: string;
}

export interface PolygonZoneMembership {
  id: number;
  postcodeGroupId: number;
  postcodeGroupName: string;
  depotId: number;
  depotName: string;
  zone: number;
}

export interface BulkPolygon {
  polygonId: number;
  name: string;
  /** The shape's own colour, used by the recurring-route Coverage chip so a
   *  polygon reads as a polygon rather than a postcode. */
  colorHex: string | null;
  /** 0 = Manual draw, 1 = seeded from a ZipPolygon. */
  sourceType: number;
  /** ZIP / postcode code when sourceType === 1; null when Manual. */
  sourceCode: string | null;
  centroidLatitude: number;
  centroidLongitude: number;
  active: boolean;
  points: PolygonPoint[];
  attachedRouteCount: number;
  /** Zone memberships (custom-polygons spec 3.1): which zone number this
   *  shape is in, in which zone group. Empty until ops places it. Defaulted
   *  defensively because older fixtures omit it. */
  zoneMemberships?: PolygonZoneMembership[];
  /** Active routes this polygon is attached to (empty if unattached).
   *  Polygon Builder sidebar renders these as clickable links that
   *  jump into the route editor via `?edit=<routeId>` on the
   *  Recurring Routes page. */
  attachedRoutes: BulkPolygonAttachedRoute[];
  /** Comma-delimited zip list with leading + trailing commas, derived at
   *  save/reshape time by spatial overlay against ZipPolygon. Null when the
   *  overlay found zero intersections OR the polygon predates the feature. */
  partiallyIncludedZips: string | null;
  createdUtc: string;
  createdBy: string;
  lastModifiedUtc: string | null;
  updatedBy: string | null;
  /** Bindings (Phase 5 + 8). Populated on list + get; ignored on create/update. */
  zoneNameId: number | null;
  postcodeGroupId: number | null;
  attachedScheduleNames: string[];
  /** Resolved ZoneName.ZoneName1 for the zoneNameId binding. Null when
   *  unbound or the referenced row was deleted. Prefer this for chip
   *  labels; fall back to `zone #{zoneNameId}` when null but the id is set. */
  zoneNameName: string | null;
  /** Resolved BulkZonePostcodeGroup.Name for the postcodeGroupId binding.
   *  Null when unbound or the referenced row was deleted. */
  postcodeGroupName: string | null;
  /** Polygon Builder layer (2026-11-12). Stored in tblBulkRunPolygon.TagLocation.
   *  Null = no layer. A drawing aid only: groups the sidebar and drives
   *  show / hide; nothing downstream reads it. Optional because older
   *  fixtures omit it. */
  layer?: string | null;
  /** Every postcode the shape touches (dbo.BulkRunPolygonZip, refreshed on
   *  save / reshape). No 10% floor: this is what booking assesses. Optional
   *  because older fixtures omit it; empty when the overlay never ran. */
  touchedZips?: PolygonTouchedZip[];
  /** Apps that list this polygon (tblBulkRunPolygonApp, perimeter spec 4.3),
   *  in POLYGON_APPS order. Empty = used by no app. Optional because older
   *  fixtures omit it. */
  apps?: PolygonAppCode[];
  /** Create / update responses only: the save added or removed PERIMETER,
   *  which changes distance-rated prices. Always false on reads. */
  perimeterChanged?: boolean;
}

/** App codes for "Used by" (perimeter spec 4.2), in display order. */
export const POLYGON_APPS = ['SCHEDULES', 'AUTODISPATCH', 'ROUTES', 'ZONE_RATING', 'PERIMETER', 'RATE_LIMIT'] as const;
export type PolygonAppCode = (typeof POLYGON_APPS)[number];

/** Builder bulk "Used by: Set..." result. updated = polygons whose apps changed. */
export interface BulkPolygonAppsResult {
  updated: number;
  perimeterChanged: boolean;
}

/** One BulkRunPolygonZip row. isFull = at least 99% inside the shape, so it
 *  matches on postcode alone; otherwise the job address is checked against
 *  the line. overlapPct = % of the postcode's own area inside the shape. */
export interface PolygonTouchedZip {
  zip: string;
  isFull: boolean;
  overlapPct: number;
}

/** Split touched postcodes for the panel: fully covered by zip, partly
 *  covered by overlap descending (ties by zip) so the biggest overlaps
 *  read first. */
export function splitTouchedZips(rows: PolygonTouchedZip[] | null | undefined): {
  full: string[];
  partial: PolygonTouchedZip[];
} {
  const list = rows ?? [];
  const full = list.filter((r) => r.isFull).map((r) => r.zip)
    .sort((a, b) => a.localeCompare(b));
  const partial = list.filter((r) => !r.isFull)
    .sort((a, b) => b.overlapPct - a.overlapPct || a.zip.localeCompare(b.zip));
  return { full, partial };
}

/** Post-save toast trailer. Counts every touched postcode (same numbers as
 *  the panel's "Fully covers N · partly covers M"); falls back to the packed
 *  >= 10% list for responses that carry no touched rows. */
export function savedZipsToastTrailer(
  polygon: Pick<BulkPolygon, 'touchedZips' | 'partiallyIncludedZips'>,
): string {
  const { full, partial } = splitTouchedZips(polygon.touchedZips);
  const zips = full.length + partial.length > 0
    ? [...full, ...partial.map((z) => z.zip)]
    : parsePartiallyIncludedZips(polygon.partiallyIncludedZips);
  if (zips.length === 0) return ' (no overlapping postcodes)';
  const head = zips.slice(0, 6).join(', ');
  const tail = zips.length > 6 ? `, +${zips.length - 6} more` : '';
  if (full.length + partial.length === 0) {
    return ` Derived ${zips.length} postcode${zips.length === 1 ? '' : 's'}: ${head}${tail}.`;
  }
  return ` Fully covers ${full.length}, partly covers ${partial.length}: ${head}${tail}.`;
}

/** "Show on map" split: fully covered zips become the selection (they feed
 *  "Save as Route"); partly covered ones are only drawn, so a 0.01% sliver
 *  never lands in a saved route by accident. */
export function splitFocusSelection<T extends { zip: string }>(
  resolved: T[], partialZips: string[],
): { selected: T[]; shownOnly: T[] } {
  const partialSet = new Set(partialZips);
  return {
    selected: resolved.filter((z) => !partialSet.has(z.zip)),
    shownOnly: resolved.filter((z) => partialSet.has(z.zip)),
  };
}

/** "8.31%" / "12.3%" / "0.01%": the stored 2-decimal value without trailing zeros. */
export function formatOverlapPct(pct: number): string {
  return `${Number(pct.toFixed(2))}%`;
}

/** Parse the comma-delimited PartiallyIncludedZips string (with sentinel
 *  leading + trailing commas) into an ordered list. Empty-list-safe. */
export function parsePartiallyIncludedZips(raw: string | null | undefined): string[] {
  if (!raw) return [];
  return raw
    .split(',')
    .map((z) => z.trim())
    .filter((z) => z.length > 0);
}

export interface CreateBulkPolygonBody {
  name: string;
  centroidLatitude: number;
  centroidLongitude: number;
  points: PolygonPoint[];
  sourceType?: number;
  sourceCode?: string | null;
  layer?: string | null;
  /** Omitted = SCHEDULES (server default); [] = no app. */
  apps?: PolygonAppCode[];
}

export interface UpdateBulkPolygonShapeBody {
  centroidLatitude: number;
  centroidLongitude: number;
  points: PolygonPoint[];
}

export interface UpdateBulkPolygonMetaBody {
  name: string;
  /** Blank or null clears the layer. */
  layer?: string | null;
  /** Omitted = leave the apps unchanged; a list (even []) replaces them. */
  apps?: PolygonAppCode[];
}

export const bulkPolygonService = {
  /** No app = every active polygon (the Builder). With apps, only polygons
   *  tagged with ANY of them (perimeter spec 4.3). */
  list: (opts?: { app?: PolygonAppCode[] }) => {
    const qs = (opts?.app ?? []).map((a) => `app=${encodeURIComponent(a)}`).join('&');
    return request<{ response: BulkPolygon[] }>(qs ? `/bulk-polygons?${qs}` : '/bulk-polygons');
  },
  get: (id: number) => request<{ response: BulkPolygon }>(`/bulk-polygons/${id}`),
  create: (body: CreateBulkPolygonBody) =>
    request<{ response: BulkPolygon }>('/bulk-polygons', {
      method: 'POST', body: JSON.stringify(body),
    }),
  updateShape: (id: number, body: UpdateBulkPolygonShapeBody) =>
    request<{ response: BulkPolygon }>(`/bulk-polygons/${id}/shape`, {
      method: 'PUT', body: JSON.stringify(body),
    }),
  updateMeta: (id: number, body: UpdateBulkPolygonMetaBody) =>
    request<{ response: BulkPolygon }>(`/bulk-polygons/${id}`, {
      method: 'PUT', body: JSON.stringify(body),
    }),
  remove: (id: number) =>
    request<{ response: string }>(`/bulk-polygons/${id}`, { method: 'DELETE' }),

  /** Bulk "Used by: Set..." (spec 4.4.2): add then remove apps on every listed polygon. */
  setAppsBulk: (polygonIds: number[], add: PolygonAppCode[] = [], remove: PolygonAppCode[] = []) =>
    request<{ response: BulkPolygonAppsResult }>('/bulk-polygons/apps', {
      method: 'PUT', body: JSON.stringify({ polygonIds, add, remove }),
    }),

  /** Place a shape in a zone of a zone group. The server refuses, naming the
   *  clashing shape, when this would overlap a polygon already in a different
   *  zone of the same group (custom-polygons spec 3.6). */
  addToZone: (polygonId: number, postcodeGroupId: number, zone: number) =>
    request<{ response: PolygonZoneMembership }>(`/bulk-polygons/${polygonId}/zones`, {
      method: 'POST',
      body: JSON.stringify({ postcodeGroupId, zone }),
    }),

  removeFromZone: (membershipId: number) =>
    request<{ response: string }>(`/bulk-polygons/zones/${membershipId}`, { method: 'DELETE' }),

};
