// Part 4 (pickups in Route Builder): is a job a delivery stop, a pickup stop,
// or both? DESIGN.md section 3.1, rule D4.
//
// Every Cheetah bulk job carries BOTH pickup and delivery coordinates (the
// pickup is the shared hub for 203 of 204), so "which coordinates exist"
// alone would call every job "both". The rule therefore works out the hub
// points from the loaded jobs and asks which end sits at a hub:
//
//   1. tblBulkJob.StopKind set            -> use it (import / right-click).
//   2. no delivery coordinates            -> pickup.
//   3. hubs H = pickup points (about 100 m grid) shared by 3+ loaded jobs.
//   4. delivery at a hub, pickup not      -> pickup (EFW-style return).
//   5. neither end at a hub               -> both (pick up at A, deliver to B).
//   6. otherwise                          -> delivery (today's behaviour).
//
// Rule 5 only fires when at least one hub is known: with no hub there is no
// way to tell a depot from a customer, so the job stays a delivery rather
// than drawing two pins for every job on a small day.
//
// TODO(RB-D4): if Steve/Dallin name a job flag that marks returns, or the
// EFW payload field for "return", the import should set StopKind (rule 1)
// from it; rules 2-6 then become the fallback only. If Steve decides there
// is no geometry fallback, drop rules 3-5 and keep 1, 2, 6.

export type StopKind = 'delivery' | 'pickup' | 'both';

/** tblBulkJob.StopKind codes. NULL in the DB = derive (rules 2-6). */
export const STOP_KIND_CODE: Readonly<Record<StopKind, number>> = { delivery: 1, pickup: 2, both: 3 };

export function stopKindFromCode(code: number | null | undefined): StopKind | null {
  if (code === 1) return 'delivery';
  if (code === 2) return 'pickup';
  if (code === 3) return 'both';
  return null;
}

/** Distance (m) within which a point counts as "at" a hub. */
export const HUB_RADIUS_M = 150;
/** Jobs that must share a pickup point before it counts as a hub. */
export const HUB_MIN_JOBS = 3;

export interface LatLng { lat: number; lng: number }

/** The BulkJob fields the rule reads. Raw BulkJob rows satisfy it. */
export interface StopKindJobShape {
  bulkJobId: number;
  stopKind?: number | null;
  pickUpLatitude: string | number | null;
  pickUpLongitude: string | number | null;
  deliveryLatitude: string | number | null;
  deliveryLongitude: string | number | null;
  fromPostCode?: number | null;
  toPostCode?: number | null;
}

/** Same parse as GoogleMap: empty, non-numeric and 0 mean "no coordinate". */
export function parseCoord(raw: string | number | null | undefined): number | null {
  if (raw == null || raw === '') return null;
  const n = Number(raw);
  return Number.isFinite(n) && n !== 0 ? n : null;
}

export function pickupPoint(j: StopKindJobShape): LatLng | null {
  const lat = parseCoord(j.pickUpLatitude);
  const lng = parseCoord(j.pickUpLongitude);
  return lat != null && lng != null ? { lat, lng } : null;
}

export function deliveryPoint(j: StopKindJobShape): LatLng | null {
  const lat = parseCoord(j.deliveryLatitude);
  const lng = parseCoord(j.deliveryLongitude);
  return lat != null && lng != null ? { lat, lng } : null;
}

export function distanceMetres(a: LatLng, b: LatLng): number {
  const R = 6371000;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const s = Math.sin(dLat / 2) ** 2
    + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(s));
}

/**
 * Hub points: pickup coordinates rounded to 3 decimals (about 100 m) that
 * HUB_MIN_JOBS or more jobs share. Returns the mean point of each group.
 * `extra` adds known start points (e.g. a run start once one is stored).
 */
export function findHubs(jobs: readonly StopKindJobShape[], extra: readonly LatLng[] = []): LatLng[] {
  const groups = new Map<string, LatLng[]>();
  for (const j of jobs) {
    const p = pickupPoint(j);
    if (!p) continue;
    const key = `${p.lat.toFixed(3)},${p.lng.toFixed(3)}`;
    const list = groups.get(key) ?? [];
    list.push(p);
    groups.set(key, list);
  }
  const hubs: LatLng[] = [];
  for (const list of groups.values()) {
    if (list.length < HUB_MIN_JOBS) continue;
    const lat = list.reduce((s, p) => s + p.lat, 0) / list.length;
    const lng = list.reduce((s, p) => s + p.lng, 0) / list.length;
    hubs.push({ lat, lng });
  }
  return [...hubs, ...extra];
}

function atHub(p: LatLng, hubs: readonly LatLng[]): boolean {
  return hubs.some((h) => distanceMetres(p, h) <= HUB_RADIUS_M);
}

/** Rules 1-6 for one job against a known hub set. */
export function classifyStopKind(job: StopKindJobShape, hubs: readonly LatLng[]): StopKind {
  const explicit = stopKindFromCode(job.stopKind);
  if (explicit) return explicit;

  const from = pickupPoint(job);
  const to = deliveryPoint(job);
  if (!to) return from ? 'pickup' : 'delivery';
  if (!from || hubs.length === 0) return 'delivery';

  const fromHub = atHub(from, hubs);
  const toHub = atHub(to, hubs);
  if (toHub && !fromHub) return 'pickup';
  if (!toHub && !fromHub) return 'both';
  return 'delivery';
}

/** Classify every loaded job; hubs come from the same list. */
export function classifyStopKinds(jobs: readonly StopKindJobShape[]): Map<number, StopKind> {
  const hubs = findHubs(jobs);
  const out = new Map<number, StopKind>();
  for (const j of jobs) out.set(j.bulkJobId, classifyStopKind(j, hubs));
  return out;
}

/** Kind from a precomputed map, else the explicit column, else delivery. */
export function stopKindOf(job: StopKindJobShape, kinds?: ReadonlyMap<number, StopKind>): StopKind {
  return kinds?.get(job.bulkJobId) ?? stopKindFromCode(job.stopKind) ?? 'delivery';
}

/** Where the stop is: the pickup address for pickups, else the delivery. */
export function stopPoint(job: StopKindJobShape, kind: StopKind): LatLng | null {
  return kind === 'pickup' ? pickupPoint(job) : deliveryPoint(job);
}

/** Postcode the stop sits in, for ZIP grouping (pickup ZIP for pickups). */
export function stopPostcode(job: StopKindJobShape, kind: StopKind): number | null {
  return (kind === 'pickup' ? job.fromPostCode : job.toPostCode) ?? null;
}

export const STOP_KIND_LABEL: Readonly<Record<StopKind, string>> = {
  delivery: 'Delivery',
  pickup: 'Pickup',
  both: 'Pickup + Delivery',
};

/** Short form for the jobs list column. */
export const STOP_KIND_SHORT: Readonly<Record<StopKind, string>> = { delivery: 'D', pickup: 'P', both: 'P+D' };
