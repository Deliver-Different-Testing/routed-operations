// Polygon boolean operation wrappers.
//
// Backed by mfogel/polygon-clipping (Martinez-Rueda-Feito algorithm),
// which Turf.js also switched to for its own union/intersection/difference.
// ~40KB gzipped, handles GeoJSON Polygon + MultiPolygon, returns
// MultiPolygon always, tolerates self-intersecting rings + holes.
//
// Coordinate space: we treat lat/lng as planar (x=lng, y=lat) floats.
// polygon-clipping does 2D boolean ops in whatever coordinate space you
// hand it. For coverage polygons at city/region scale (never crossing
// the dateline, never within a few degrees of the pole) planar math
// gives visually identical results to true geodesic ops. This matches
// what most Google-Maps-plus-boolean-ops apps ship with.
//
// Output shape: every op returns LatLng[][] (an array of rings, in the
// order polygon-clipping produced them). Ring 0 is the first piece's
// outer ring; subsequent CCW rings start new pieces; CW rings are
// holes of the preceding outer. Google Maps Polygon.setPaths() reads
// this convention directly.

import polygonClipping, {
  type Pair,
  type Ring,
  type Polygon as ClipPolygon,
  type MultiPolygon as ClipMultiPolygon,
} from 'polygon-clipping';
// polygon-splitter ships no TS defs (v0.0.11); ambient shim lives at
// RoutedOperations.Client/src/types/polygon-splitter.d.ts. Purpose-built for
// splitting a GeoJSON Polygon / MultiPolygon with a LineString, returns
// a GeoJSON MultiPolygon Feature.
import polygonSplitter from 'polygon-splitter';

export interface LatLng { lat: number; lng: number; }

// ─── Coordinate translation ────────────────────────────────────────────

/** Convert one ring of LatLng into a polygon-clipping ring (Pair[]).
 *  Auto-closes the ring if the last vertex isn't already the first. */
function ringToGeoJson(ring: LatLng[]): Ring {
  const out: [number, number][] = ring.map((p) => [p.lng, p.lat]);
  if (out.length === 0) return out;
  const first = out[0];
  const last = out[out.length - 1];
  if (first[0] !== last[0] || first[1] !== last[1]) {
    out.push([first[0], first[1]]);
  }
  return out;
}

/** Signed area of a ring via shoelace. Positive = CCW (outer), negative
 *  = CW (hole). Uses (lng, lat) as (x, y) - planar approximation is
 *  fine for winding detection at city / region scale. */
export function signedRingArea(ring: LatLng[]): number {
  let sum = 0;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    sum += (b.lng - a.lng) * (b.lat + a.lat);
  }
  return -sum / 2;
}

/** Convert a LatLng[][] shape (rings, first is outer, rest are holes)
 *  into a polygon-clipping single Polygon. Only valid when caller
 *  guarantees the input is one piece + its holes (not multi-piece). */
export function latLngRingsToPolygon(rings: LatLng[][]): ClipPolygon {
  return rings.map(ringToGeoJson);
}

/** Convert a LatLng[][] shape - which may encode a MultiPolygon via
 *  winding order (CCW = new outer piece, CW = hole of preceding outer) -
 *  into a polygon-clipping MultiPolygon. This is what boolean ops must
 *  use for target/subject inputs so pieces don't get silently merged
 *  or dropped mid-op. Bug pre-2026-08-06: latLngRingsToPolygon was
 *  used, which folded a 2-piece target into "piece 1 outer + piece 2
 *  hole" and lost coverage on the next Add / Cut / Clip. */
export function latLngRingsToMultiPolygon(rings: LatLng[][]): ClipMultiPolygon {
  const pieces: ClipPolygon[] = [];
  for (const ring of rings) {
    if (ring.length < 3) continue;
    const ccw = signedRingArea(ring) > 0;
    if (pieces.length === 0 || ccw) {
      // First ring always starts a piece (even if it's mis-wound - we
      // trust the caller's intent that it's an outer). Subsequent CCW
      // rings start new pieces.
      pieces.push([ringToGeoJson(ring)]);
    } else {
      // CW ring = hole of the current piece.
      pieces[pieces.length - 1].push(ringToGeoJson(ring));
    }
  }
  return pieces;
}

/** Convert an array of LatLng[][] shapes (each shape is one polygon
 *  with its own outer + holes) into a polygon-clipping MultiPolygon -
 *  i.e. multiple disjoint pieces. Used when unioning several separate
 *  polygons where each one is a valid polygon in its own right (e.g.
 *  zip boundaries). */
export function shapesToMultiPolygon(shapes: LatLng[][][]): ClipMultiPolygon {
  return shapes.map((rings) => rings.map(ringToGeoJson));
}

/** Convert a polygon-clipping MultiPolygon output back into LatLng[][]
 *  form. Flattens all pieces + rings into a single ring array; ring
 *  order carries the winding-encoded topology so Google Maps'
 *  Polygon.setPaths() reproduces it faithfully. Drops the trailing
 *  duplicate closing vertex on each ring - RoutedOperations storage
 *  doesn't include the closer (auto-closed at WKT-build time). */
export function multiPolygonToLatLngRings(mp: ClipMultiPolygon): LatLng[][] {
  const rings: LatLng[][] = [];
  for (const piece of mp) {
    for (const ring of piece) {
      if (ring.length < 4) continue; // < 4 means < 3 unique vertices after close.
      // Strip the closing duplicate. polygon-clipping always closes rings.
      const stripped = ring.slice(0, ring.length - 1);
      rings.push(stripped.map((pair: Pair) => ({ lat: pair[1], lng: pair[0] })));
    }
  }
  return rings;
}

// ─── Boolean ops (all return LatLng[][] rings-of-a-multipolygon) ───────

/** Union all given shapes. If input is a single shape with holes, output
 *  is that shape normalised. If input is multiple disjoint shapes that
 *  touch or overlap, output merges them into fewer / one piece; if they
 *  don't touch, output is a MultiPolygon with N disjoint pieces (each
 *  becomes its own outer ring in the returned list). Empty input
 *  returns []. */
export function unionShapes(shapes: LatLng[][][]): LatLng[][] {
  if (shapes.length === 0) return [];
  // polygon-clipping.union takes 1+ Polygon or MultiPolygon args; we
  // pass every shape as its own single-Polygon geometry so overlapping /
  // touching pieces get merged and disjoint ones survive as separate
  // pieces in the returned MultiPolygon.
  const geoms = shapes.map((rings) => latLngRingsToPolygon(rings));
  const [head, ...tail] = geoms;
  const out = tail.length === 0
    ? polygonClipping.union(head)
    : polygonClipping.union(head, ...tail);
  return multiPolygonToLatLngRings(out);
}

/** Grow the target polygon to include the drawn region.
 *  Target is passed as MultiPolygon so multi-piece polygons keep every
 *  piece intact through the union. Drawn is one ring (Polygon of one
 *  outer, no holes). */
export function addRegion(target: LatLng[][], drawn: LatLng[]): LatLng[][] {
  const out = polygonClipping.union(
    latLngRingsToMultiPolygon(target),
    latLngRingsToPolygon([drawn]),
  );
  return multiPolygonToLatLngRings(out);
}

/** Subtract the drawn region from the target polygon. Result may split
 *  the polygon into multiple disjoint pieces (each becomes an outer ring
 *  in the returned list) or introduce holes (CW rings after the outer). */
export function cutRegion(target: LatLng[][], drawn: LatLng[]): LatLng[][] {
  const out = polygonClipping.difference(
    latLngRingsToMultiPolygon(target),
    latLngRingsToPolygon([drawn]),
  );
  return multiPolygonToLatLngRings(out);
}

/** Keep only the parts of the target polygon that fall inside the drawn
 *  region. If they don't overlap, result is [] - caller should surface
 *  a toast + skip applying. */
export function keepRegion(target: LatLng[][], drawn: LatLng[]): LatLng[][] {
  const out = polygonClipping.intersection(
    latLngRingsToMultiPolygon(target),
    latLngRingsToPolygon([drawn]),
  );
  return multiPolygonToLatLngRings(out);
}

/** Split the target polygon by a polyline. Line must cross the polygon
 *  boundary at 2+ points; otherwise returns the target unchanged with
 *  wasSplit=false so callers can toast + no-op. Backed by the
 *  polygon-splitter npm package (rowanwins, ~10KB, purpose-built for
 *  exactly this - handles concave polygons, holes, MultiPolygon input).
 *  A line that crosses multiple pieces of a multi-piece polygon will
 *  split each crossed piece independently.  */
export function splitByLine(
  target: LatLng[][],
  line: LatLng[],
): { rings: LatLng[][]; wasSplit: boolean } {
  if (target.length === 0 || line.length < 2) {
    return { rings: target, wasSplit: false };
  }
  // Assemble the target as a GeoJSON MultiPolygon so multi-piece inputs
  // survive the split with untouched pieces preserved.
  const targetMp = latLngRingsToMultiPolygon(target);
  const targetGeom = {
    type: 'MultiPolygon' as const,
    coordinates: targetMp.map((piece) => piece.map((ring) => ring.map((pair) => [pair[0], pair[1]]))),
  };
  const lineGeom = {
    type: 'LineString' as const,
    coordinates: line.map((p) => [p.lng, p.lat] as [number, number]),
  };

  let result;
  try {
    result = polygonSplitter(targetGeom, lineGeom);
  } catch {
    // polygon-splitter throws on degenerate input (zero-length line,
    // fully-outside line, etc.). Surface as no-op to the caller.
    return { rings: target, wasSplit: false };
  }

  // Convert result MultiPolygon coordinates back to LatLng[][] rings.
  const outRings: LatLng[][] = [];
  const coords = result?.geometry?.coordinates;
  if (!Array.isArray(coords)) return { rings: target, wasSplit: false };
  for (const piece of coords) {
    if (!Array.isArray(piece)) continue;
    for (const ring of piece) {
      if (!Array.isArray(ring) || ring.length < 4) continue;
      // polygon-splitter closes rings; strip the closing duplicate to
      // match our storage convention.
      const stripped = ring.slice(0, ring.length - 1);
      outRings.push(stripped.map((pair) => ({ lat: pair[1], lng: pair[0] })));
    }
  }
  if (outRings.length === 0) return { rings: target, wasSplit: false };
  moveCutPointsOntoArcs(outRings, target, line);

  // Count original vs result outer pieces (CCW rings) to decide whether
  // the operation actually split anything. If the counts match, the line
  // didn't produce a new piece (didn't cross the boundary at 2+ points
  // for any piece) - flag as wasSplit=false so caller can toast.
  const countCcw = (rings: LatLng[][]) => {
    let n = 0;
    for (const r of rings) {
      // Shoelace, positive = CCW = outer piece.
      let sum = 0;
      for (let i = 0; i < r.length; i++) {
        const a = r[i];
        const b = r[(i + 1) % r.length];
        sum += (b.lng - a.lng) * (b.lat + a.lat);
      }
      if (-sum / 2 > 0) n++;
    }
    return n;
  };
  const wasSplit = countCcw(outRings) > countCcw(target);
  return { rings: outRings, wasSplit };
}

// ─── Housekeeping ──────────────────────────────────────────────────────

/** Total vertex count across all rings. Used to gate auto-simplification
 *  when boolean ops produce vertex-explosion results. */
export function totalVertexCount(rings: LatLng[][]): number {
  let n = 0;
  for (const r of rings) n += r.length;
  return n;
}

// ─── Snap-to-boundary (custom-polygons spec 3.6) ────────────────────
//
// Adjacent shapes in a zone group must share a boundary rather than overlap,
// because two different zones claiming one point is a pricing question that
// cannot be answered after the fact. Overlap is prevented where the shapes
// are drawn; the server's "Add to zone" shared-area check (touching is fine,
// real overlap is refused) is the backstop, not the first line of defence.
//
// Where a snapped point LANDS must follow the server's geometry, not the
// map's straight lines. SQL Server geography draws every edge as a
// great-circle arc, which bows towards the pole between its ends: about
// 24 m on a 40 km east-west edge at lat -38, growing with the square of the
// edge length. A point placed on the straight lng/lat line between two
// vertices is off the real edge by that much, and a shape snapped along a
// long neighbour edge overlaps it by a sliver the server can refuse (review
// C3, 2026-12-10). So every point put on an existing edge goes through
// closestPointOnGreatCircle. Which edge is nearest, and how far away, is
// still measured in the flat local frame below: at the scale of a snap
// (tens of metres) that error is far below the tolerance.

/** Metres per degree of latitude. Close enough everywhere; longitude is
 *  scaled by cos(lat) at the point of interest. Used for distances only,
 *  never to place a point on an edge. */
const METRES_PER_DEG_LAT = 111_320;

function metresBetween(a: LatLng, b: LatLng): number {
  const latScale = METRES_PER_DEG_LAT;
  const lngScale = METRES_PER_DEG_LAT * Math.cos((a.lat * Math.PI) / 180);
  const dy = (a.lat - b.lat) * latScale;
  const dx = (a.lng - b.lng) * lngScale;
  return Math.sqrt(dx * dx + dy * dy);
}

type Vec3 = [number, number, number];
const DEG = Math.PI / 180;

function toVec(p: LatLng): Vec3 {
  const cosLat = Math.cos(p.lat * DEG);
  return [cosLat * Math.cos(p.lng * DEG), cosLat * Math.sin(p.lng * DEG), Math.sin(p.lat * DEG)];
}

function fromVec(v: Vec3): LatLng {
  const len = Math.hypot(v[0], v[1], v[2]);
  return { lat: Math.asin(v[2] / len) / DEG, lng: Math.atan2(v[1], v[0]) / DEG };
}

function cross(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

function dot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

/**
 * Closest point to `p` on the great-circle arc `a`-`b` (the shorter one),
 * which is the edge SQL Server geography draws between two vertices. The
 * true spherical foot of the perpendicular, clamped to the arc: past
 * either end it returns that end, exactly. A zero-length edge returns `a`.
 *
 * On a 1 km edge this differs from a straight-line foot by under 2 cm; on a
 * 40 km edge by up to 24 m, which is why it exists (see the section note).
 */
export function closestPointOnGreatCircle(p: LatLng, a: LatLng, b: LatLng): LatLng {
  const va = toVec(a);
  const vb = toVec(b);
  const n = cross(va, vb);
  const nLen = Math.hypot(n[0], n[1], n[2]);
  if (nLen < 1e-15) return { lat: a.lat, lng: a.lng };
  const vp = toVec(p);
  // Drop p onto the plane of the great circle; normalising puts it back on
  // the sphere, on the circle, at the foot of the perpendicular.
  const h = dot(vp, n) / (nLen * nLen);
  const f: Vec3 = [vp[0] - h * n[0], vp[1] - h * n[1], vp[2] - h * n[2]];
  if (Math.hypot(f[0], f[1], f[2]) < 1e-15) return { lat: a.lat, lng: a.lng };
  // On the arc when a -> f and f -> b both turn the same way as a -> b. A
  // foot within 1e-12 rad (about 6 micrometres) of an end is that end, so
  // a point on a vertex comes back as the vertex itself, not a near copy.
  const endEps = 1e-12 * nLen;
  if (dot(cross(va, f), n) <= endEps || dot(cross(f, vb), n) <= endEps) {
    return dot(vp, va) >= dot(vp, vb) ? { lat: a.lat, lng: a.lng } : { lat: b.lat, lng: b.lng };
  }
  return fromVec(f);
}

/** Flat-frame distance in metres from `p` to the straight lng/lat segment
 *  `a`-`b`. Only for recognising a point polygon-splitter put on that
 *  segment; never used to place a point. */
function metresToStraightSegment(p: LatLng, a: LatLng, b: LatLng): number {
  const k = Math.cos(p.lat * DEG);
  const dx = (b.lng - a.lng) * k, dy = b.lat - a.lat;
  const lenSq = dx * dx + dy * dy;
  let t = lenSq === 0 ? 0 : (((p.lng - a.lng) * k) * dx + (p.lat - a.lat) * dy) / lenSq;
  t = Math.max(0, Math.min(1, t));
  return metresBetween(p, { lat: a.lat + t * dy, lng: a.lng + (t * dx) / k });
}

/** A cut point closer than this to a target edge's straight line was put
 *  there by polygon-splitter (its rounding is well under a millimetre). */
const CUT_ON_EDGE_METRES = 0.05;

/**
 * polygon-splitter cuts in flat lng/lat, so where the line crosses one of
 * the target's edges it adds a point on the straight line between that
 * edge's vertices, off the great-circle edge SQL Server draws (up to 24 m on
 * a 40 km edge, review C3). Moves each such point onto the arc, in place.
 * Both pieces carry the same input point, so they get the same output point
 * and stay joined. Points that are target or line vertices are untouched.
 */
function moveCutPointsOntoArcs(rings: LatLng[][], target: LatLng[][], line: LatLng[]): void {
  const key = (p: LatLng) => `${p.lat},${p.lng}`;
  const known = new Set<string>();
  for (const r of target) for (const p of r) known.add(key(p));
  for (const p of line) known.add(key(p));
  for (const ring of rings) {
    for (let k = 0; k < ring.length; k++) {
      const p = ring[k];
      if (known.has(key(p))) continue;
      let best: LatLng | null = null;
      let bestD = CUT_ON_EDGE_METRES;
      for (const r of target) {
        for (let i = 0; i < r.length; i++) {
          const a = r[i];
          const b = r[(i + 1) % r.length];
          const d = metresToStraightSegment(p, a, b);
          if (d < bestD) {
            bestD = d;
            best = closestPointOnGreatCircle(p, a, b);
          }
        }
      }
      if (best) ring[k] = best;
    }
  }
}

/** The point a fraction `f` (0..1) of the way along the great-circle arc
 *  `a`-`b`. Used to sample a long edge where it really runs. */
export function pointOnGreatCircle(a: LatLng, b: LatLng, f: number): LatLng {
  if (f <= 0) return { lat: a.lat, lng: a.lng };
  if (f >= 1) return { lat: b.lat, lng: b.lng };
  const va = toVec(a);
  const vb = toVec(b);
  const omega = Math.acos(Math.max(-1, Math.min(1, dot(va, vb))));
  if (omega < 1e-12) return { lat: a.lat, lng: a.lng };
  const s = Math.sin(omega);
  const k1 = Math.sin((1 - f) * omega) / s;
  const k2 = Math.sin(f * omega) / s;
  return fromVec([k1 * va[0] + k2 * vb[0], k1 * va[1] + k2 * vb[1], k1 * va[2] + k2 * vb[2]]);
}

/** Where "Click to insert a vertex here" puts the new vertex on edge `a`-`b`:
 *  halfway along the great-circle arc, so a vertex added to an edge shared
 *  with a neighbour stays on that neighbour's edge. */
export function edgeMidpoint(a: LatLng, b: LatLng): LatLng {
  return pointOnGreatCircle(a, b, 0.5);
}

// ─── Follow boundary (Polygon Builder, 2026-11-12) ──────────────────
//
// When two consecutive clicks in point-by-point drawing both snap to the
// same ring (a postcode boundary or another saved polygon), the new polygon
// should run along that ring between the two clicks instead of cutting a
// straight chord. A position on a ring is a fractional index: vertex i is
// `i`, a point on the edge from vertex i to vertex i+1 is `i + t` with
// 0 < t < 1. Rings are closed implicitly (last vertex joins the first).

/** Total length in metres of a chain of points, in order. */
export function chainLengthMetres(points: LatLng[]): number {
  let total = 0;
  for (let i = 1; i < points.length; i++) total += metresBetween(points[i - 1], points[i]);
  return total;
}

/**
 * Vertices of `ring` strictly between two positions, going the shorter way
 * round. Endpoints are NOT included (the caller already has the snapped
 * points). Both candidate directions are measured through `fromPoint` and
 * `toPoint` so that a pair of positions on the same edge, or on neighbouring
 * vertices, yields an empty list rather than the whole ring.
 */
export function boundaryArc(
  ring: LatLng[],
  fromPos: number,
  toPos: number,
  fromPoint: LatLng,
  toPoint: LatLng,
): LatLng[] {
  const arcs = boundaryArcCandidates(ring, fromPos, toPos);
  if (!arcs) return [];
  const forwardLen = chainLengthMetres([fromPoint, ...arcs.forward, toPoint]);
  const backwardLen = chainLengthMetres([fromPoint, ...arcs.backward, toPoint]);
  return forwardLen <= backwardLen ? arcs.forward : arcs.backward;
}

/** Both ways round `ring` between two positions (endpoints excluded), or
 *  null when the positions coincide or the ring is degenerate. */
function boundaryArcCandidates(
  ring: LatLng[],
  fromPos: number,
  toPos: number,
): { forward: LatLng[]; backward: LatLng[] } | null {
  // WKT rings (postcode boundaries) repeat the first vertex at the end.
  // Drop that closing copy so an arc across the seam does not emit the
  // same point twice. Positions stay valid: vertex n-1 (the copy) maps to
  // vertex 0 through mod, and edge n-2 -> n-1 becomes edge n-2 -> 0.
  const last = ring[ring.length - 1];
  const closed = ring.length > 1 && last.lat === ring[0].lat && last.lng === ring[0].lng;
  const pts = closed ? ring.slice(0, -1) : ring;
  const n = pts.length;
  if (n < 2) return null;
  const mod = (x: number) => ((x % n) + n) % n;

  // Forward (increasing index) distance from fromPos to toPos, in index units.
  const forwardSpan = mod(toPos - fromPos);
  const backwardSpan = n - forwardSpan;

  const forward: LatLng[] = [];
  if (forwardSpan > 0) {
    // First integer strictly after fromPos.
    let k = Math.floor(fromPos) + 1;
    let offset = k - fromPos;
    while (offset < forwardSpan - 1e-9) {
      forward.push(pts[mod(k)]);
      k += 1;
      offset += 1;
    }
  }

  const backward: LatLng[] = [];
  if (backwardSpan > 0 && backwardSpan < n) {
    // First integer strictly before fromPos.
    let k = Math.ceil(fromPos) - 1;
    let offset = fromPos - k;
    while (offset < backwardSpan - 1e-9) {
      backward.push(pts[mod(k)]);
      k -= 1;
      offset += 1;
    }
  } else if (backwardSpan >= n) {
    // forwardSpan is 0: same position both ends. Nothing to follow.
    return null;
  }

  return { forward, backward };
}

/** Where a snapped click sits: which ring (by key) and the fractional
 *  position on it. */
export interface RingPosition { key: string; path: LatLng[]; pos: number; }

/**
 * Vertices to append after the last drawn vertex so the CLOSING edge of a
 * point-by-point polygon (last click back to the first) follows a ring that
 * both ends are snapped to (2026-11-17, Steve: start on a neighbour, draw the
 * shape, attach back to the neighbour; the join must run along the neighbour,
 * not straight across it).
 *
 * `snaps` has one entry per click, in order: the ring that click snapped to,
 * or null. Returns [] (plain straight close) unless the first and last
 * clicks are on the same ring AND some click in between left it. When every
 * click sat on that ring the drawn path already runs along it, and following
 * it again on the way back would give a shape with no area.
 */
export function closingArc(vertices: LatLng[], snaps: Array<RingPosition | null>): LatLng[] {
  if (vertices.length < 2 || snaps.length < 2) return [];
  const first = snaps[0];
  const last = snaps[snaps.length - 1];
  if (!first || !last || first.key !== last.key) return [];
  if (snaps.every((s) => s?.key === first.key)) return [];
  // Pick the way round by AREA, not length (Kevin review, 2026-11-18). The
  // two arcs together are the whole neighbour ring, so the two candidate
  // shapes differ by exactly the neighbour: the smaller one is the shape
  // that sits beside it. Shorter-way-round picked the wrong side whenever
  // the drawn shape wrapped round a neighbour (shared edge longer than the
  // rest of its ring) and the new polygon swallowed the neighbour whole.
  const arcs = boundaryArcCandidates(last.path, last.pos, first.pos);
  if (!arcs) return [];
  const area = (arc: LatLng[]) => Math.abs(signedRingArea([...vertices, ...arc]));
  return area(arcs.forward) <= area(arcs.backward) ? arcs.forward : arcs.backward;
}

/**
 * Snap a dragged vertex onto the nearest edge of any neighbouring shape,
 * when one is within `toleranceMetres`.
 *
 * Returns null when nothing is close enough, so the caller can leave the
 * vertex exactly where the operator put it. Snapping silently at a large
 * radius would be worse than overlapping: it moves work the operator did not
 * ask to move.
 *
 * `others` is every OTHER polygon's rings. The caller decides what counts as
 * a neighbour; the spec says shapes in the same zone group, which is the set
 * whose overlap the server would refuse anyway.
 */
export function snapToNearestEdge(
  point: LatLng,
  others: LatLng[][][],
  toleranceMetres: number,
): LatLng | null {
  if (toleranceMetres <= 0) return null;
  let best: LatLng | null = null;
  let bestDist = Number.POSITIVE_INFINITY;

  for (const rings of others) {
    for (const ring of rings) {
      if (ring.length < 2) continue;
      for (let i = 0; i < ring.length; i++) {
        // Rings are closed implicitly: the last vertex joins the first.
        const a = ring[i];
        const b = ring[(i + 1) % ring.length];
        const candidate = closestPointOnGreatCircle(point, a, b);
        const d = metresBetween(point, candidate);
        if (d < bestDist) {
          bestDist = d;
          best = candidate;
        }
      }
    }
  }

  return bestDist <= toleranceMetres ? best : null;
}
