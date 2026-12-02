import type { ZipcodeLookup, ZipPolygonShape } from '../../services/recurringRouteService';
import type { BulkPolygon } from '../../services/bulkPolygonService';

export type Mode = 'view' | 'drawing' | 'lassoing' | 'rectangling' | 'circling' | 'pending' | { edit: number };
/** Which ring a snapped point sits on and where (fractional index: vertex i
 *  is `i`, a point on edge i -> i+1 is `i + t`). See boundaryArc. */
export interface SnapRing { key: string; path: LatLng[]; pos: number; }
export interface LatLng { lat: number; lng: number; }

/** Right-click context menu state. Rendered at (screenX, screenY) with
 *  actions specific to what was right-clicked (a zip centroid, a loaded
 *  boundary, a coverage polygon, or the map background). */
export type ContextMenuTarget =
  | { kind: 'zipCentroid'; zip: ZipcodeLookup }
  | { kind: 'zipShape'; shape: ZipPolygonShape }
  | { kind: 'polygon'; polygon: BulkPolygon }
  | { kind: 'mapBackground'; };
export interface ContextMenuState {
  x: number;
  y: number;
  target: ContextMenuTarget;
}
