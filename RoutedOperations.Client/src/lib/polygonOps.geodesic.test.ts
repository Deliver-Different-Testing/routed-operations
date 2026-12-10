import { describe, expect, it } from 'vitest';
import { type LatLng, closestPointOnGreatCircle, snapToNearestEdge, splitByLine } from './polygonOps';
import { buildBoundaryNetwork } from './boundaryNetwork';

// Review C3 (Kevin, 2026-12-10): SQL Server geography draws every edge as a
// great-circle arc. A 40 km east-west edge at lat -38 bows about 24.4 m
// towards the pole between its ends, so a vertex snapped onto the straight
// lng/lat line sits up to 24.4 m off the real edge, and a shape snapped along
// it overlaps its neighbour by a sliver "Add to zone" can refuse (65 ha in
// ZoneOverlapSqlServerTests.T7b). Every point placed on an existing edge must
// therefore land on the arc. The cross-track distance below is computed here,
// independently of the code under test.

const R = 6_371_008.8; // mean Earth radius, metres
const RAD = Math.PI / 180;
type V = [number, number, number];
const vec = (p: LatLng): V => [
  Math.cos(p.lat * RAD) * Math.cos(p.lng * RAD),
  Math.cos(p.lat * RAD) * Math.sin(p.lng * RAD),
  Math.sin(p.lat * RAD),
];
const cross = (a: V, b: V): V => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a: V, b: V) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
/** Metres from `p` to the great circle through `a` and `b`. */
const crossTrackMetres = (p: LatLng, a: LatLng, b: LatLng) => {
  const n = cross(vec(a), vec(b));
  const len = Math.hypot(...n);
  return Math.abs(Math.asin(dot(vec(p), n) / len)) * R;
};
/** Great-circle distance in metres. */
const gcMetres = (p: LatLng, q: LatLng) => Math.acos(Math.min(1, dot(vec(p), vec(q)))) * R;

// The 40 km east-west edge at lat -38 used by the SQL Server test.
const A: LatLng = { lat: -38, lng: 175.5 };
const B: LatLng = { lat: -38, lng: 175.95598929754675 };
const onChord = (t: number): LatLng => ({ lat: -38, lng: A.lng + t * (B.lng - A.lng) });

describe('closestPointOnGreatCircle', () => {
  it('the edge really is 40 km and bows more than 20 m off the straight lng/lat line (why planar is not enough)', () => {
    expect(gcMetres(A, B)).toBeGreaterThan(39_900);
    expect(gcMetres(A, B)).toBeLessThan(40_100);
    expect(crossTrackMetres(onChord(0.5), A, B)).toBeGreaterThan(20);
  });

  it('puts the snapped point on the great circle within 1 cm along a 40 km edge at lat -38', () => {
    for (const t of [0.05, 0.25, 0.5, 0.75, 0.95]) {
      for (const offsetDeg of [-0.003, 0, 0.003]) {
        const p = { lat: onChord(t).lat + offsetDeg, lng: onChord(t).lng };
        const f = closestPointOnGreatCircle(p, A, B);
        expect(crossTrackMetres(f, A, B)).toBeLessThan(0.01);
        // Between the ends, not past them.
        expect(gcMetres(A, f) + gcMetres(f, B)).toBeCloseTo(gcMetres(A, B), 2);
      }
    }
  });

  it('is the closest point on the arc (true foot), not just a point on it', () => {
    const p = { lat: -37.997, lng: 175.61 };
    const f = closestPointOnGreatCircle(p, A, B);
    const d = gcMetres(p, f);
    // Brute force along the arc with spherical interpolation.
    const a = vec(A);
    const b = vec(B);
    const omega = Math.acos(dot(a, b));
    let best = Number.POSITIVE_INFINITY;
    for (let i = 0; i <= 4000; i++) {
      const s = i / 4000;
      const k1 = Math.sin((1 - s) * omega) / Math.sin(omega);
      const k2 = Math.sin(s * omega) / Math.sin(omega);
      const v: V = [k1 * a[0] + k2 * b[0], k1 * a[1] + k2 * b[1], k1 * a[2] + k2 * b[2]];
      const q = { lat: Math.asin(v[2]) / RAD, lng: Math.atan2(v[1], v[0]) / RAD };
      best = Math.min(best, gcMetres(p, q));
    }
    expect(d).toBeLessThanOrEqual(best + 1e-3);
  });

  it('clamps to the nearer end instead of running past it, returning that end exactly', () => {
    const beforeA = { lat: -38.001, lng: 175.49 };
    const afterB = { lat: -37.999, lng: 175.97 };
    expect(closestPointOnGreatCircle(beforeA, A, B)).toEqual(A);
    expect(closestPointOnGreatCircle(afterB, A, B)).toEqual(B);
    // On an end: that end, exactly.
    expect(closestPointOnGreatCircle(A, A, B)).toEqual(A);
    expect(closestPointOnGreatCircle(B, A, B)).toEqual(B);
  });

  it('returns the start for a zero-length edge', () => {
    const p = { lat: -38.01, lng: 175.6 };
    expect(closestPointOnGreatCircle(p, A, { ...A })).toEqual(A);
  });

  it('agrees with the old planar foot on a short edge (sub-millimetre)', () => {
    // A 1.1 km edge: the bow is about 2 cm at most, so nothing visible changes.
    const a = { lat: -36.85, lng: 174.76 };
    const b = { lat: -36.85, lng: 174.772 };
    const f = closestPointOnGreatCircle({ lat: -36.8499, lng: 174.766 }, a, b);
    expect(Math.abs(f.lng - 174.766)).toBeLessThan(1e-8);
    expect(Math.abs(f.lat - -36.85)).toBeLessThan(2e-7);
  });
});

describe('snapToNearestEdge on a long edge', () => {
  it('snaps a dragged vertex onto the arc, within 1 cm of the great circle', () => {
    // Neighbour whose south side is the 40 km edge; the vertex is dragged to
    // 5 m south of the straight line in the middle, 19 m north of the arc.
    const neighbour: LatLng[][] = [[A, B, { lat: -37.99, lng: (A.lng + B.lng) / 2 }]];
    const dragged = { lat: -38.000045, lng: (A.lng + B.lng) / 2 };
    const snapped = snapToNearestEdge(dragged, [neighbour], 50);
    expect(snapped).not.toBeNull();
    expect(crossTrackMetres(snapped!, A, B)).toBeLessThan(0.01);
  });
});

describe('boundaryNetwork T-junction on a long edge', () => {
  it('joins a vertex snapped onto the arc of a 40 km edge to that edge', () => {
    const big: LatLng[] = [A, B, { lat: -37.99, lng: B.lng }, { lat: -37.99, lng: A.lng }];
    // Small shape to the south whose north-east corner is snapped onto the
    // middle of big's south edge (24 m south of the straight line).
    const mid = closestPointOnGreatCircle(onChord(0.5), A, B);
    const small: LatLng[] = [
      { lat: -38.01, lng: onChord(0.4).lng }, { lat: -38.01, lng: mid.lng }, mid,
      closestPointOnGreatCircle(onChord(0.4), A, B),
    ];
    const net = buildBoundaryNetwork([{ key: 'big', path: big }, { key: 'small', path: small }]);
    const southEdgeStops = net.rings.get('big')!.stops[0];
    const midNode = net.rings.get('small')!.nodeOf[2];
    expect(southEdgeStops.map((s) => s.node)).toContain(midNode);
  });
});

describe('splitByLine on a long edge', () => {
  it('puts the cut point on the arc of the edge it cuts, the same point in both pieces', () => {
    const target: LatLng[][] = [[A, B, { lat: -37.9, lng: B.lng }, { lat: -37.9, lng: A.lng }]];
    const cutLng = onChord(0.5).lng;
    const { rings, wasSplit } = splitByLine(target, [{ lat: -37.85, lng: cutLng }, { lat: -38.05, lng: cutLng }]);
    expect(wasSplit).toBe(true);
    // The new vertices on the south edge (not A or B, south of lat -37.95).
    const cuts = rings.flat().filter((p) => p.lat < -37.95 && p !== A && p !== B
      && !(p.lat === A.lat && p.lng === A.lng) && !(p.lat === B.lat && p.lng === B.lng));
    expect(cuts.length).toBe(2); // one in each piece
    for (const c of cuts) expect(crossTrackMetres(c, A, B)).toBeLessThan(0.01);
    expect(cuts[0]).toEqual(cuts[1]);
  });
});
