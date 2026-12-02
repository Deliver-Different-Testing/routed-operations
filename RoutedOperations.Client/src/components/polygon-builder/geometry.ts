import type { Renderer } from '@googlemaps/markerclusterer';
import type { PolygonPoint } from '../../services/bulkPolygonService';
import type { LatLng } from './types';

/** Parse WKT "POLYGON((lng lat, ...))" or "MULTIPOLYGON(((lng lat, ...)))" into a lat/lng ring. Used for reading ZipPolygon source shapes. */
export function parseWktPolygon(wkt: string | null): LatLng[] | null {
  if (!wkt) return null;
  const upper = wkt.toUpperCase();
  const start = upper.indexOf('((');
  const end = upper.indexOf('))');
  if (start < 0 || end < 0) return null;
  const body = wkt.substring(start + 2, end);
  const firstRing = body.split(')')[0].replace(/\(/g, '').trim();
  const pairs = firstRing.split(',').map((p) => p.trim());
  const path: LatLng[] = [];
  for (const pair of pairs) {
    const [lng, lat] = pair.split(/\s+/).map(Number);
    if (Number.isFinite(lat) && Number.isFinite(lng)) path.push({ lat, lng });
  }
  return path;
}

/** Convert a bulk polygon's points list into an ordered array of rings,
 *  each ring an ordered LatLng list. Ring 0 is always first. Winding
 *  order distinguishes outer (CCW) from hole (CW); Google Maps'
 *  Polygon.setPaths() consumes this directly. Multi-ring polygons are
 *  handled by grouping on ringIndex. */
export function pointsToLatLngRings(points: PolygonPoint[]): LatLng[][] {
  const byRing = new Map<number, PolygonPoint[]>();
  for (const p of points) {
    const ri = p.ringIndex ?? 0;
    const list = byRing.get(ri);
    if (list) list.push(p);
    else byRing.set(ri, [p]);
  }
  return [...byRing.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, pts]) =>
      pts
        .slice()
        .sort((a, b) => a.orderIndex - b.orderIndex)
        .map((p) => ({ lat: p.lat, lng: p.lng })),
    );
}

/** Backward-compat single-ring accessor. Returns the outer (ring 0) path
 *  only. Multi-ring polygons will have their additional rings ignored by
 *  callers still using this - migrate them to pointsToLatLngRings when the
 *  feature calls for it. */
export function pointsToLatLngPath(points: PolygonPoint[]): LatLng[] {
  const rings = pointsToLatLngRings(points);
  return rings[0] ?? [];
}

export function polygonCentroid(ring: LatLng[]): LatLng {
  const sum = ring.reduce((acc, p) => ({ lat: acc.lat + p.lat, lng: acc.lng + p.lng }), { lat: 0, lng: 0 });
  return { lat: sum.lat / ring.length, lng: sum.lng / ring.length };
}

/** Signed area (shoelace) of a ring. Positive = counter-clockwise
 *  (outer ring in Google Maps convention), negative = clockwise (hole).
 *  Used to count how many disjoint pieces a multi-ring polygon has. */
export function signedRingArea(ring: LatLng[]): number {
  let sum = 0;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    sum += (b.lng - a.lng) * (b.lat + a.lat);
  }
  return -sum / 2;
}

/** MarkerClusterer renderer: emits a pill-shaped marker showing the
 *  cluster count. Colour scales with size (blue -> orange -> red) so
 *  operators can spot the dense areas at a glance. */
export function buildClusterRenderer(): Renderer {
  return {
    render: ({ count, position }) => {
      const g = (window as any).google;
      const label = count.toLocaleString();
      // Colour ramp: 1..49 = brand cyan, 50..199 = brand orange, 200+ = red.
      const fill = count >= 200 ? '#ef4444' : count >= 50 ? '#f2994a' : '#00A3FF';
      const width = Math.max(38, label.length * 8 + 16);
      const height = 22;
      const svg =
        `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">` +
        `<rect x="0.5" y="0.5" width="${width - 1}" height="${height - 1}" rx="10" ry="10"` +
        ` fill="${fill}" fill-opacity="0.92" stroke="#0d0c2c" stroke-width="1.2"/>` +
        `<text x="${width / 2}" y="${height / 2 + 4.5}" text-anchor="middle"` +
        ` font-family="system-ui,-apple-system,Segoe UI,Roboto,sans-serif" font-size="12" font-weight="700" fill="#0d0c2c">${label}</text>` +
        `</svg>`;
      const url = 'data:image/svg+xml;charset=UTF-8,' + encodeURIComponent(svg);
      return new g.maps.Marker({
        position,
        icon: {
          url,
          anchor: new g.maps.Point(width / 2, height / 2),
          scaledSize: new g.maps.Size(width, height),
        },
        // High zIndex so cluster bubbles sit above overlapping polygon fills.
        zIndex: Number(g.maps.Marker.MAX_ZINDEX ?? 1000) + count,
        title: `${label} postcodes here - click to zoom in`,
      });
    },
  };
}

/** Build an inline-SVG pill icon for a zip centroid marker. Shows the zip
 *  code as text inside a rounded rect coloured by selection state. Sized
 *  to accommodate 4-6 char labels (NZ 4-digit + US 5-digit + optional US
 *  ZIP+4 with hyphen).
 *  Returns an object shaped for google.maps.Marker.icon so setIcon works
 *  cleanly on both create + update. Anchor is the centre so the icon sits
 *  on top of the real centroid coordinate. */
export function zipLabelIcon(
  zip: string,
  fillColour: string,
  isSelected: boolean,
): { url: string; anchor: { x: number; y: number } | null; scaledSize: { width: number; height: number } | null } {
  const textColour = isSelected ? '#0d0c2c' : '#0d0c2c';
  const strokeColour = isSelected ? '#0d0c2c' : '#0d0c2c';
  const bgOpacity = isSelected ? 1 : 0.92;
  const label = (zip || '').slice(0, 10);
  // Approx char width at 10px monospace-ish sans = 6px; padding 6px each side.
  const width = Math.max(30, label.length * 6 + 12);
  const height = 16;
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">` +
    `<rect x="0.5" y="0.5" width="${width - 1}" height="${height - 1}" rx="7" ry="7"` +
    ` fill="${fillColour}" fill-opacity="${bgOpacity}" stroke="${strokeColour}" stroke-width="1"/>` +
    `<text x="${width / 2}" y="${height / 2 + 3.5}" text-anchor="middle"` +
    ` font-family="system-ui,-apple-system,Segoe UI,Roboto,sans-serif" font-size="10" font-weight="600" fill="${textColour}">${label}</text>` +
    `</svg>`;
  const url = 'data:image/svg+xml;charset=UTF-8,' + encodeURIComponent(svg);
  const g = (window as any).google;
  // Type-narrow via `any` because google.maps.Size / Point are runtime types.
  return {
    url,
    anchor: g?.maps ? (new g.maps.Point(width / 2, height / 2) as any) : null,
    scaledSize: g?.maps ? (new g.maps.Size(width, height) as any) : null,
  };
}

/** Standard Ramer-Douglas-Peucker line simplification. Tolerance is in
 *  degrees (lat/lng), which is a small distortion at NZ latitudes but fine
 *  for dispatch-scale coverage polygons. Preserves the first + last vertex
 *  (which for a closed ring are typically distinct as we don't repeat the
 *  closing vertex client-side). */
export function douglasPeucker(points: LatLng[], tolerance: number): LatLng[] {
  if (points.length < 3) return points;
  const sqTol = tolerance * tolerance;

  const perpSqDist = (p: LatLng, a: LatLng, b: LatLng): number => {
    let x = a.lng, y = a.lat, dx = b.lng - x, dy = b.lat - y;
    if (dx !== 0 || dy !== 0) {
      const t = ((p.lng - x) * dx + (p.lat - y) * dy) / (dx * dx + dy * dy);
      if (t > 1) { x = b.lng; y = b.lat; }
      else if (t > 0) { x += dx * t; y += dy * t; }
    }
    dx = p.lng - x; dy = p.lat - y;
    return dx * dx + dy * dy;
  };

  // Iterative implementation to avoid stack blow-up on huge inputs.
  const keep = new Array<boolean>(points.length).fill(false);
  keep[0] = true;
  keep[points.length - 1] = true;
  const stack: Array<[number, number]> = [[0, points.length - 1]];
  while (stack.length > 0) {
    const [first, last] = stack.pop()!;
    let maxDist = 0, index = -1;
    for (let i = first + 1; i < last; i++) {
      const d = perpSqDist(points[i], points[first], points[last]);
      if (d > maxDist) { maxDist = d; index = i; }
    }
    if (maxDist > sqTol && index !== -1) {
      keep[index] = true;
      stack.push([first, index], [index, last]);
    }
  }
  return points.filter((_, i) => keep[i]);
}

/** Repeatedly Douglas-Peucker with a growing tolerance until the vertex
 *  count is at or under `maxVertices`. Starts at ~11m tolerance (0.0001 deg
 *  at the equator) and doubles until the target is met or tolerance blows
 *  past a sanity ceiling. Returns the input unchanged if it's already
 *  under the cap. */
export function simplifyToMax(points: LatLng[], maxVertices: number): LatLng[] {
  if (points.length <= maxVertices) return points;
  let tolerance = 0.0001;
  let simplified = points;
  for (let i = 0; i < 24 && tolerance < 1; i++) {
    simplified = douglasPeucker(points, tolerance);
    if (simplified.length <= maxVertices) return simplified;
    tolerance *= 1.6;
  }
  return simplified;
}

/** Compact audit date rendered in the user's local timezone. The API returns
 *  UTC without a timezone marker (e.g. "2026-07-30T00:29:32.02"), which
 *  JavaScript would otherwise misread as local time - so we force a Z suffix
 *  when it's missing before parsing, then let toLocaleString convert to
 *  local zone. Zone abbreviation included so the display is unambiguous. */
export function formatAuditDate(iso: string): string {
  if (!iso) return '';
  const hasTz = /[Zz]|[+-]\d{2}:?\d{2}$/.test(iso);
  const utcIso = hasTz ? iso : iso + 'Z';
  const d = new Date(utcIso);
  if (isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, {
    day: 'numeric', month: 'short', year: 'numeric',
    hour: '2-digit', minute: '2-digit',
    hour12: false,
    timeZoneName: 'short',
  });
}

export function projectPointOnSegment(p: { x: number; y: number }, a: { x: number; y: number }, b: { x: number; y: number }) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  if (len2 === 0) return a;
  let t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  return { x: a.x + t * dx, y: a.y + t * dy };
}

export function segmentT(a: { x: number; y: number }, b: { x: number; y: number }, p: { x: number; y: number }): number {
  const dx = b.x - a.x, dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  if (len2 === 0) return 0;
  return ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2;
}
