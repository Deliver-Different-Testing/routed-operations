import { describe, expect, it } from 'vitest';
import { type LatLng, edgeMidpoint } from './polygonOps';

// Review round 2 C-1 (Kevin's C3 ruling, 2026-12-10): every point placed on
// an existing edge must sit on the great-circle arc SQL Server geography
// draws. The "Click to insert a vertex here" marker used the planar lng/lat
// midpoint, which on a 40 km east-west edge at lat -38 is about 24 m off the
// real edge, so a reshaped shared edge silently overlaps the neighbour.
// Cross-track distance is computed here, independently of the code under test.

const R = 6_371_008.8;
const RAD = Math.PI / 180;
type V = [number, number, number];
const vec = (p: LatLng): V => [
  Math.cos(p.lat * RAD) * Math.cos(p.lng * RAD),
  Math.cos(p.lat * RAD) * Math.sin(p.lng * RAD),
  Math.sin(p.lat * RAD),
];
const cross = (a: V, b: V): V => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a: V, b: V) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const crossTrackMetres = (p: LatLng, a: LatLng, b: LatLng) => {
  const n = cross(vec(a), vec(b));
  return Math.abs(Math.asin(dot(vec(p), n) / Math.hypot(...n))) * R;
};
/** Haversine distance (stays precise for tiny distances, unlike acos). */
const distMetres = (p: LatLng, q: LatLng) => {
  const h = Math.sin(((q.lat - p.lat) * RAD) / 2) ** 2
    + Math.cos(p.lat * RAD) * Math.cos(q.lat * RAD) * Math.sin(((q.lng - p.lng) * RAD) / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
};

describe('edgeMidpoint', () => {
  // 0.457 deg of longitude at lat -38 is about 40 km.
  const a: LatLng = { lat: -38, lng: 176 };
  const b: LatLng = { lat: -38, lng: 176.457 };

  it('the planar midpoint really is more than 20 m off a 40 km edge (the bug this guards)', () => {
    const planar = { lat: (a.lat + b.lat) / 2, lng: (a.lng + b.lng) / 2 };
    expect(crossTrackMetres(planar, a, b)).toBeGreaterThan(20);
  });

  it('puts the inserted vertex on the great-circle arc of a 40 km edge (< 1 cm)', () => {
    const mid = edgeMidpoint(a, b);
    expect(crossTrackMetres(mid, a, b)).toBeLessThan(0.01);
  });

  it('puts it halfway along the arc', () => {
    const mid = edgeMidpoint(a, b);
    expect(Math.abs(distMetres(a, mid) - distMetres(mid, b))).toBeLessThan(0.01);
  });

  it('returns the point itself for a zero-length edge', () => {
    const mid = edgeMidpoint(a, a);
    expect(Number.isFinite(mid.lat) && Number.isFinite(mid.lng)).toBe(true);
    expect(distMetres(a, mid)).toBeLessThan(0.001);
  });
});
