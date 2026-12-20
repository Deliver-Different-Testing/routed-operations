// Part 4 R4: Optimise Sequence on each stop's own coordinates.
//
// A pickup job is one stop at its pickup address. A "both" job is two stops,
// pickup then delivery. A run still stores ONE order per job
// (tblBulkJobRun.PickRunOrder), so after sequencing the job takes the place
// of its delivery stop; its pickup half is implied earlier in the run. The
// stop list itself (with the pickup before its delivery) is what the Part 3
// ETA will walk.
//
// HERE findsequence2 may support pickup/drop constraints, RouteSavvy has
// none, so the pickup-before-delivery rule is enforced after sequencing for
// both optimisers.

import {
  deliveryPoint, pickupPoint, stopKindOf,
  type StopKind, type StopKindJobShape,
} from './stopKind';

export interface PlannedStop {
  /** Unique waypoint name sent to the optimiser. */
  name: string;
  bulkJobId: number;
  side: 'pickup' | 'delivery';
  lat: number;
  lng: number;
}

/** Suffix that marks the pickup half of a "both" job in a waypoint name. */
export const PICKUP_SUFFIX = '#P';

/**
 * Stops for a run's jobs, in the given job order. Jobs without a coordinate
 * for their stop are left out (the caller warns). `nameOf` gives the
 * waypoint name the optimiser echoes back; the pickup half of a "both" job
 * gets PICKUP_SUFFIX so the two names stay unique.
 */
export function buildPlannedStops<J extends StopKindJobShape>(
  jobs: readonly J[],
  kinds: ReadonlyMap<number, StopKind> | undefined,
  nameOf: (job: J) => string,
): PlannedStop[] {
  const out: PlannedStop[] = [];
  for (const j of jobs) {
    const kind = stopKindOf(j, kinds);
    const name = nameOf(j);
    if (kind === 'pickup') {
      const p = pickupPoint(j);
      if (p) out.push({ name, bulkJobId: j.bulkJobId, side: 'pickup', ...p });
      continue;
    }
    if (kind === 'both') {
      const p = pickupPoint(j);
      if (p) out.push({ name: name + PICKUP_SUFFIX, bulkJobId: j.bulkJobId, side: 'pickup', ...p });
    }
    const d = deliveryPoint(j);
    if (d) out.push({ name, bulkJobId: j.bulkJobId, side: 'delivery', ...d });
  }
  return out;
}

/**
 * Move the pickup half of any job whose delivery comes first to just before
 * that delivery. Everything else keeps its optimised order. Pure.
 */
export function enforcePickupBeforeDelivery<S extends Pick<PlannedStop, 'bulkJobId' | 'side'>>(
  order: readonly S[],
): S[] {
  const out = [...order];
  const deliveryIdx = new Map<number, number>();
  out.forEach((s, i) => { if (s.side === 'delivery') deliveryIdx.set(s.bulkJobId, i); });

  for (let i = 0; i < out.length; i++) {
    const s = out[i];
    if (s.side !== 'pickup') continue;
    const d = deliveryIdx.get(s.bulkJobId);
    if (d == null || d > i) continue;
    // Pickup at i comes after its delivery at d: lift it out and put it at d.
    out.splice(i, 1);
    out.splice(d, 0, s);
    // Indices from d to i shifted by one; rebuild the delivery map.
    deliveryIdx.clear();
    out.forEach((x, k) => { if (x.side === 'delivery') deliveryIdx.set(x.bulkJobId, k); });
  }
  return out;
}

/**
 * One order per job from the stop order: each job sits where its last stop
 * is (its delivery, or its only stop). Returns bulkJobId -> 1-based order.
 */
export function jobOrderFromStops(order: readonly Pick<PlannedStop, 'bulkJobId'>[]): Map<number, number> {
  const lastIdx = new Map<number, number>();
  order.forEach((s, i) => lastIdx.set(s.bulkJobId, i));
  const ids = [...lastIdx.entries()].sort((a, b) => a[1] - b[1]).map(([id]) => id);
  return new Map(ids.map((id, i) => [id, i + 1]));
}
