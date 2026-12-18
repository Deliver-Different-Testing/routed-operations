import { describe, expect, it } from 'vitest';
import { buildPlannedStops, enforcePickupBeforeDelivery, jobOrderFromStops, PICKUP_SUFFIX } from './stopSequence';
import type { StopKind, StopKindJobShape } from './stopKind';

// Part 4 R4 / spec test 16. Why it matters: the optimiser only sees points.
// A driver cannot deliver what they have not picked up yet, so a "both"
// job's pickup must come before its delivery whatever order RouteSavvy or
// HERE hands back, and a return must be sequenced at the customer's home,
// not at the depot.

const j = (id: number, from: [number, number] | null, to: [number, number] | null): StopKindJobShape => ({
  bulkJobId: id,
  pickUpLatitude: from ? String(from[0]) : null,
  pickUpLongitude: from ? String(from[1]) : null,
  deliveryLatitude: to ? String(to[0]) : null,
  deliveryLongitude: to ? String(to[1]) : null,
});

const DEPOT: [number, number] = [41.88, -87.62];

describe('buildPlannedStops', () => {
  it('pickup at its pickup address, both as two stops (pickup first), delivery as today', () => {
    const jobs = [j(1, DEPOT, [41.9, -87.7]), j(2, [41.95, -87.71], DEPOT), j(3, [41.7, -87.6], [41.8, -87.5])];
    const kinds = new Map<number, StopKind>([[1, 'delivery'], [2, 'pickup'], [3, 'both']]);
    const stops = buildPlannedStops(jobs, kinds, (x) => `J${x.bulkJobId}`);
    expect(stops.map((s) => [s.name, s.side, s.lat])).toEqual([
      ['J1', 'delivery', 41.9],
      ['J2', 'pickup', 41.95],
      ['J3' + PICKUP_SUFFIX, 'pickup', 41.7],
      ['J3', 'delivery', 41.8],
    ]);
  });

  it('leaves out a job with no coordinate for its stop', () => {
    const stops = buildPlannedStops([j(1, DEPOT, null)], new Map([[1, 'delivery']]), () => 'J1');
    expect(stops).toEqual([]);
  });
});

describe('enforcePickupBeforeDelivery', () => {
  const s = (bulkJobId: number, side: 'pickup' | 'delivery') => ({ bulkJobId, side });

  it('moves a pickup that came after its delivery to just before it', () => {
    const order = [s(1, 'delivery'), s(3, 'delivery'), s(2, 'delivery'), s(3, 'pickup'), s(4, 'delivery')];
    expect(enforcePickupBeforeDelivery(order)).toEqual([
      s(1, 'delivery'), s(3, 'pickup'), s(3, 'delivery'), s(2, 'delivery'), s(4, 'delivery'),
    ]);
  });

  it('leaves an already valid order alone', () => {
    const order = [s(3, 'pickup'), s(1, 'delivery'), s(3, 'delivery')];
    expect(enforcePickupBeforeDelivery(order)).toEqual(order);
  });

  it('handles two "both" jobs out of order at once', () => {
    const order = [s(5, 'delivery'), s(6, 'delivery'), s(6, 'pickup'), s(5, 'pickup')];
    const out = enforcePickupBeforeDelivery(order);
    for (const id of [5, 6]) {
      const p = out.findIndex((x) => x.bulkJobId === id && x.side === 'pickup');
      const d = out.findIndex((x) => x.bulkJobId === id && x.side === 'delivery');
      expect(p).toBeLessThan(d);
    }
    expect(out).toHaveLength(4);
  });

  it('a pickup-only stop (no delivery half) never moves', () => {
    const order = [s(1, 'delivery'), s(2, 'pickup')];
    expect(enforcePickupBeforeDelivery(order)).toEqual(order);
  });
});

describe('jobOrderFromStops', () => {
  it('a both job takes the place of its delivery stop', () => {
    const order = [{ bulkJobId: 3 }, { bulkJobId: 1 }, { bulkJobId: 3 }, { bulkJobId: 2 }];
    expect([...jobOrderFromStops(order).entries()]).toEqual([[1, 1], [3, 2], [2, 3]]);
  });
});
