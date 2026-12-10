import { useEffect, useMemo, useRef, useState } from 'react';
import { useAuth } from '../context/AuthContext';
import { tenantMapCentre } from '../lib/mapDefaults';
import { postcodeLabel } from '../lib/tenantLabels';
import { useToast } from '../context/ToastContext';
import { useConfirm } from '../context/ConfirmContext';
import {
  recurringRouteService,
  type ZipcodeLookup,
  type ZipPolygonShape,
} from '../services/recurringRouteService';
import {
  bulkPolygonService,
  parsePartiallyIncludedZips,
  splitTouchedZips,
  splitFocusSelection,
  savedZipsToastTrailer,
  type BulkPolygon,
  type PolygonAppCode,
  type PolygonPoint,
} from '../services/bulkPolygonService';
import { ZonesDrawer } from '../components/polygon/ZonesDrawer';
import { PolygonFilterBar } from '../components/polygon/PolygonFilterBar';
import { confirmPerimeterChange } from '../components/polygon/PolygonUsedBy';
import { PolygonMapLegend } from '../components/polygon/PolygonBulkHeader';
import { zoneService, type RatingZoneDepot } from '../services/zoneService';
import {
  unionShapes, addRegion, cutRegion, keepRegion, splitByLine, snapToNearestEdge, closestPointOnGreatCircle,
  edgeMidpoint,
} from '../lib/polygonOps';
import { BoundaryNetworkCache, followBoundary, closingPath, type BoundaryRing } from '../lib/boundaryNetwork';
import { layerNames, polygonColour } from '../lib/polygonLayers';
import {
  APP_META, appsOf, filterPolygons, isPerimeter, loadFilters, saveFilters, withApp,
  PERIMETER_CONFIRM_TEXT, PERIMETER_REMOVE_TITLE, PERIMETER_RESHAPE_TITLE,
  type PolygonFilterState,
} from '../lib/polygonFilters';
import { PolygonCard } from '../components/polygon/PolygonCard';
import { MarkerClusterer, SuperClusterAlgorithm } from '@googlemaps/markerclusterer';
import {
  POLYGON_PALETTE, SNAP_PIXELS, FADED_STROKE, ZIP_TO_COVERAGE_MAX_VERTICES, SNAP_TOLERANCE_METRES,
  MAX_EDIT_HANDLE_VERTICES, INDIVIDUAL_PILL_MIN_ZOOM, VIEWPORT_SYNC_DEBOUNCE_MS, MAX_VIEWPORT_MARKERS,
  MAX_AUTO_SHAPES_IN_VIEWPORT, AUTO_SHAPE_FETCH_BATCH_SIZE, CIRCLE_APPROX_SIDES,
} from '../components/polygon-builder/constants';
import type { Mode, SnapRing, LatLng, ContextMenuState } from '../components/polygon-builder/types';
import {
  parseWktPolygon, pointsToLatLngRings, polygonCentroid, signedRingArea, buildClusterRenderer,
  zipLabelIcon, simplifyToMax, formatAuditDate, projectPointOnSegment, segmentT,
} from '../components/polygon-builder/geometry';
import { SaveNewPolygonModal, SaveAsRouteModal } from '../components/polygon-builder/SaveModals';
import { PolygonContextMenu } from '../components/polygon-builder/PolygonContextMenu';
import { PolygonToolbar } from '../components/polygon-builder/PolygonToolbar';
import { PolygonSidebar } from '../components/polygon-builder/PolygonSidebar';
import { Box, Stack, Group } from '@mantine/core';


/**
 * Polygon Builder page (Stage 3 - bulk polygon storage + zip-to-coverage flow).
 *
 * TWO features share the same map:
 *   1. Zip picker (existing) - search a real ZipPolygon row, load its
 *      shape, click to select. Save-as-route writes a Route + RouteZipcodes
 *      entry via the shipped recurring-route API. Source ZIP data is
 *      READ-ONLY per Steve's spec KEVIN-ZIP-POLYGON-TO-CUSTOM-COVERAGE-FLOW.
 *   2. Bulk coverage polygon (Stage 3) - operator draws or "converts" a
 *      loaded ZIP shape into an editable operational-coverage polygon
 *      stored in tblBulkRunPolygon + tblBulkRunPolygonPoint. Attaches to
 *      Routes via a M:N junction and participates in the prebook
 *      auto-assign geometry fallback.
 *
 * The "Use as starting shape" button on each selected zip is the one-click
 * conversion Steve wants: it copies the loaded ZIP's vertices into a new
 * bulk polygon (sourceType=1, sourceCode=zip) then auto-enters edit mode
 * so the operator can trim / extend the shape for real-world dispatch
 * without ever mutating the ZIP source table.
 */
export default function PolygonBuilder() {
  const user = useAuth();
  const toast = useToast();
  const askConfirm = useConfirm();
  const zipShortLower = postcodeLabel(user.isUsTenant, true).toLowerCase();
  const zipLongLower = postcodeLabel(user.isUsTenant, false).toLowerCase();

  const mapContainerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<any>(null);
  const zipOverlaysRef = useRef<Map<number, any>>(new Map());
  const polygonOverlaysRef = useRef<Map<number, any>>(new Map());
  const drawPreviewPolyRef = useRef<any>(null);
  const drawPreviewMarkersRef = useRef<any[]>([]);
  const editHandlesRef = useRef<any[]>([]);
  const editMidpointsRef = useRef<any[]>([]);
  const editPolyRef = useRef<any>(null);
  const snapHintRef = useRef<any>(null);
  const projectionHelperRef = useRef<any>(null);
  const [ready, setReady] = useState(false);

  // ── PERF: state mirror refs ──────────────────────────────────────────
  // The drawing hot-path (snapTo, mousemove listener) reads loadedShapes,
  // polygons, and drawingVertices on every event fire. If we let the
  // drawing effect depend on those state atoms, every zip-shape auto-load
  // or vertex click tears down + re-adds the map click/mousemove listeners
  // (many times/second during draw). Mirror the three state atoms into
  // refs so the drawing effect stays mounted with `[mode]` deps only, and
  // snapTo() reads the current values from refs.
  const loadedShapesRef = useRef<ZipPolygonShape[]>([]);
  const polygonsListRef = useRef<BulkPolygon[]>([]);
  const drawingVerticesRef = useRef<LatLng[]>([]);
  /** Latest finishDraw, for map / marker listeners bound in effects. */
  const finishDrawRef = useRef<(straight?: boolean) => void>(() => {});
  const modeRef = useRef<Mode>('view');

  // ── PERF: pre-parsed snap-target cache ───────────────────────────────
  // Vertex draw was the laggiest tool because snapTo() parsed every WKT
  // string on every mousemove (300 shapes x ~100 vertices = ~30k
  // parseFloat calls per event, at 60Hz). The parsed geometry only
  // changes when loadedShapes or polygons change, so cache it in refs
  // and rebuild on those state deltas via a dedicated effect (see
  // below). snapTo now iterates cached LatLng[][] arrays with zero
  // parsing on the hot path.
  // Each entry carries a stable `key` so follow-boundary (2026-11-12) can
  // tell whether two consecutive clicks landed on the same ring. Zip rings
  // key on zipPolygonId, coverage rings on polygonId + ring index.
  const parsedZipShapesRef = useRef<{ key: string; path: LatLng[] }[]>([]);
  const parsedCoverageShapesRef = useRef<{ id: number; key: string; path: LatLng[] }[]>([]);

  // ── Filters (perimeter spec 4.4, replaced the eye toggles) ─────────────
  // Per-browser preference: Used by / Layer filters, how non-matching
  // shapes are drawn (Others: faded or hidden) and whether postcode
  // boundaries auto-load. The search is not persisted. Filters only change
  // what is drawn and listed: snapping, Add, Cut and Clip still see every
  // polygon. Persisted to localStorage per origin (polygonBuilder.filters.v1).
  const [filters, setFilters] = useState<PolygonFilterState>(() =>
    loadFilters(typeof window !== 'undefined' ? window.localStorage : null));
  const showPostcodesRef = useRef(filters.showPostcodes);
  showPostcodesRef.current = filters.showPostcodes;
  useEffect(() => {
    saveFilters(typeof window !== 'undefined' ? window.localStorage : null, filters);
  }, [filters]);
  // Inline "move to layer" editor on a sidebar row: polygonId + draft text.
  const [layerEditing, setLayerEditing] = useState<{ polygonId: number; value: string } | null>(null);

  // Zip picker state.
  const [loadedShapes, setLoadedShapes] = useState<ZipPolygonShape[]>([]);
  const [selected, setSelected] = useState<ZipcodeLookup[]>([]);
  // Selected zips that a coverage polygon only partly covers (touched
  // postcodes spec 4.3). Drawn lighter than fully covered ones; set by
  // "Show on map", cleared by any other focus or by Clear.
  const [partialZipIds, setPartialZipIds] = useState<Set<number>>(new Set());
  const [zipSearch, setZipSearch] = useState('');
  const [zipResults, setZipResults] = useState<ZipcodeLookup[]>([]);

  // Bulk polygon state (Stage 3).
  const [polygons, setPolygons] = useState<BulkPolygon[]>([]);
  // The latest polygons, for edit-mode handlers. A handle's listeners close
  // over the polygons of the render that drew it, and a handle can outlive a
  // save, so the shape save and its revert read the saved shape from here
  // (Kevin 2026-11-24, review N1). commitShape also writes the server's
  // answer here straight away, before React re-renders.
  const polygonsRef = useRef<BulkPolygon[]>(polygons);
  polygonsRef.current = polygons;
  const [mode, setMode] = useState<Mode>('view');
  const [drawingVertices, setDrawingVertices] = useState<LatLng[]>([]);
  // Point-by-point drawing bookkeeping (2026-11-12). One entry per click:
  // how many vertices that click added (1, or 1 + the followed boundary
  // vertices) and which ring it snapped to, so the next click can follow
  // the same ring and Undo removes a whole click at a time.
  const drawingClicksRef = useRef<Array<{ count: number; snap: SnapRing | null }>>([]);
  /** Follow-boundary across shapes (spec 4.4b): shared-vertex network of every
   *  ring the snap can hit. The cache rebuilds only when that ring set changes
   *  (postcodes keep loading while drawing). */
  const boundaryNetRef = useRef(new BoundaryNetworkCache());
  const [selectedPolygons, setSelectedPolygons] = useState<Set<number>>(new Set());
  // Polygons that pass the filter bar (search -> Used by -> Layer).
  const matchingPolygons = useMemo(() => filterPolygons(polygons, filters), [polygons, filters]);
  const matchingIds = useMemo(() => new Set(matchingPolygons.map((p) => p.polygonId)), [matchingPolygons]);
  // Dashed outlines for City boundary (PERIMETER) polygons, keyed on
  // polygonId. Google Maps polygons cannot dash their stroke, so the
  // outline is a dashed polyline per ring over a near-empty fill.
  const perimeterLinesRef = useRef<Map<number, any[]>>(new Map());
  // Bulk "Used by: Set..." in flight.
  const [bulkAppsBusy, setBulkAppsBusy] = useState(false);
  // Polygon whose Used by toggles are saving.
  const [appsSavingId, setAppsSavingId] = useState<number | null>(null);
  // Polygon card (review C6): the one polygon whose card is open over the
  // map, or null. Only shown in view mode.
  const [openCardId, setOpenCardId] = useState<number | null>(null);
  // Close the card when its polygon is removed or the filter hides it, and
  // whenever the page leaves view mode (drawing, editing, boolean ops).
  useEffect(() => {
    if (openCardId == null) return;
    if (mode !== 'view' || !matchingIds.has(openCardId)) setOpenCardId(null);
  }, [openCardId, mode, matchingIds]);
  // Close the card from its x or Escape, and give focus back to the
  // polygon's row name in the list, if the row is still there, so keyboard
  // focus does not drop to the page body (review N4).
  const closeCard = () => {
    const id = openCardId;
    setOpenCardId(null);
    if (id == null) return;
    // Leave focus alone if the operator is typing in a box (review N6).
    const active = document.activeElement as HTMLElement | null;
    if (active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA'
      || active.tagName === 'SELECT' || active.isContentEditable)) return;
    document.querySelector<HTMLButtonElement>(`[data-pb-row-name="${id}"]`)?.focus();
  };

  const [zipSaveOpen, setZipSaveOpen] = useState(false);
  const [polygonSaveOpen, setPolygonSaveOpen] = useState(false);

  // Draft polygon awaiting operator review before save. When drawing
  // finishes (mouseup / auto-close / +Finish), rings land here and mode
  // switches to 'pending' - the polygon becomes editable in place with
  // the SAME toolbar as edit-mode (Shape picker + Add / Cut / Clip /
  // Split + Undo). The save-name modal only opens when the operator
  // explicitly clicks "Finish drawing" (which sets openSaveModal true).
  //
  // Shape: LatLng[][] to match saved polygons (multi-ring, winding-
  // order encoded: CCW = new piece, CW = hole). Fresh draws land as a
  // single ring `[ring]`; subsequent Cut / Split ops may grow the array.
  // 2026-08-06 (user request): unified with edit-mode so operators see
  // the same tools whether the shape is new or saved.
  const [pendingPolygon, setPendingPolygon] = useState<LatLng[][] | null>(null);
  const [openSaveModal, setOpenSaveModal] = useState(false);
  // Refs for the pending-polygon editable overlay + handles (parallel set
  // to the edit-mode refs above so pending edits don't interfere with a
  // concurrent saved-polygon edit).
  const pendingPolyRef = useRef<any>(null);
  const pendingHandlesRef = useRef<any[]>([]);
  const pendingMidpointsRef = useRef<any[]>([]);
  // ZIP-to-coverage conversion in progress (source zip we seeded from).
  const [converting, setConverting] = useState<ZipcodeLookup | null>(null);

  // Stage 4: cached full-tenant zip centroid list. Fetched once on mount,
  // used to drive the viewport marker layer. Ref (not state) because we
  // don't need re-renders on the cache itself - marker sync reads from it
  // directly during bounds_changed.
  const zipCentroidsRef = useRef<ZipcodeLookup[]>([]);
  const [zipCentroidsReady, setZipCentroidsReady] = useState(false);
  const centroidMarkersRef = useRef<Map<number, any>>(new Map());
  const clustererRef = useRef<MarkerClusterer | null>(null);
  const [visibleCentroidCount, setVisibleCentroidCount] = useState(0);
  const [currentZoom, setCurrentZoom] = useState(11);

  // Auto-shape-load tracking. Auto-loaded shapes render on the map by
  // default but are NOT added to the "selected" set - they are read-only
  // boundaries the operator can see, click, or use as a starting shape.
  // Refs (not state) so bounds_changed can dedupe against in-flight ids
  // without re-renders churning the effect chain.
  const inFlightShapeIdsRef = useRef<Set<number>>(new Set());
  const shapeAutoLoadFailedRef = useRef<Set<number>>(new Set());
  // Tracks the previous selected-count so the zip overlay sync effect
  // only fitBounds when the operator explicitly added a selection
  // (search / marker click). Auto-loaded shapes grow loadedShapes
  // without growing selected, so their arrival must not fit-bounds and
  // wipe out the operator's current pan/zoom.
  const prevSelectedCountRef = useRef<number>(0);
  // Flag consumed by the zip overlay effect on the next render: when set,
  // fitBounds fires unconditionally against the current `selected` shapes
  // (bypasses the "selection just grew" gate). Used by the "click a zone
  // to focus" affordances in ZonesDrawer and coverage polygon rows, which
  // REPLACE the selection wholesale (may shrink it) but still want the map
  // to snap to the new shapes.
  const pendingFocusRef = useRef<boolean>(false);

  // Stage 4: right-click context menu (see ContextMenuState type).
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);

  // View Zones drawer open state. Fetches lazily on first open (see
  // ZonesDrawer). Keeps state at the page level so re-opens after a
  // save/reshape read the same cached payload.
  const [zonesDrawerOpen, setZonesDrawerOpen] = useState(false);
  // 2026-08-05 (George feedback): prefetch the zones payload in the
  // background right after the page settles so the first click on
  // "View Zones" opens the drawer with data already in hand instead
  // of showing a "Fetching…" spinner. Fetch fires from the map's
  // first idle so it competes with nothing on the critical path.
  const [prefetchedZones, setPrefetchedZones] = useState<RatingZoneDepot[] | null>(null);
  // Inline "Add to zone" editor (custom-polygons spec 3.2). Holds the polygon
  // being placed plus the two picks; null when the editor is closed.
  const [zonePlacing, setZonePlacing] = useState<
    { polygonId: number; groupId: number | null; zone: number | null } | null>(null);
  const [zonePlaceError, setZonePlaceError] = useState<string | null>(null);
  const zonesPrefetchStartedRef = useRef(false);

  // Stage 4: freehand lasso in-progress buffer + live polyline ref.
  const lassoBufferRef = useRef<LatLng[]>([]);

  // ── Edit-mode boolean-op state (2026-08-06 Add / Cut / Keep) ────────
  // When the operator clicks Add / Cut / Keep from the edit-mode
  // toolbar, we capture the pending op + the polygon being edited into
  // this ref, then flip mode to 'lassoing' so the operator can trace
  // the region on the map. The lasso's finishStroke consults this ref:
  // if set, it applies the boolean op (via polygon-clipping) instead of
  // creating a fresh pending polygon.
  //
  // Sentinel for the pending (unsaved) polygon. applyBooleanOp +
  // undoLastBooleanOp branch on this to skip the server round-trip
  // (pendingPolygon lives in local state only until Save).
  const PENDING_ID = -1;
  const pendingBooleanOpRef = useRef<{
    op: 'add' | 'cut' | 'keep' | 'split';
    // Which drawing tool the operator picked to specify the region /
    // line for this op. Freehand for lasso, rect for rectangle, circle
    // for circle. Split always uses freehand (rect / circle don't yield
    // a polyline that can meaningfully split a polygon).
    shape: 'freehand' | 'rect' | 'circle';
    polygonId: number;
  } | null>(null);
  // Which drawing tool the boolean-op buttons use in edit mode. Persists
  // across ops so an operator carving multiple rectangular chunks picks
  // "Rectangle" once and keeps clicking Cut. Freehand is the default -
  // it's the most flexible and covers the widest range of shapes.
  const [editShapeInput, setEditShapeInput] = useState<'freehand' | 'rect' | 'circle'>('freehand');
  // Multi-step undo STACK: pushes a snapshot of the polygon's ring set
  // BEFORE each edit op (vertex drag / midpoint insert / vertex delete /
  // Add / Cut / Clip). Undo pops the top entry and restores it, so
  // repeated Undo clicks walk backwards through the whole edit session
  // one step at a time. Capped at MAX_UNDO_STACK to bound memory (a
  // large multi-ring polygon can be ~50KB per snapshot); when the cap
  // is hit, the OLDEST entry is dropped rather than refusing new ops.
  // Cleared on stopEdit - undo is a within-session concept only.
  const MAX_UNDO_STACK = 20;
  const editUndoStackRef = useRef<Array<{ polygonId: number; rings: LatLng[][] }>>([]);
  // The City boundary polygon whose vertex edits were already OK-ed in this
  // edit session (Kevin 2026-11-24: ask once per session). Cleared whenever
  // the edit session ends; see the effect below.
  const perimeterOkEditRef = useRef<number | null>(null);
  useEffect(() => {
    // The boolean-op drawing modes (lassoing / rectangling / circling) are
    // part of an edit session when a boolean op targets the edited polygon,
    // so they keep it; any other mode or a different polygon ends it.
    if (typeof mode === 'object') {
      if (perimeterOkEditRef.current !== mode.edit) perimeterOkEditRef.current = null;
    } else if (!(pendingBooleanOpRef.current && (mode === 'lassoing' || mode === 'rectangling' || mode === 'circling'))) {
      perimeterOkEditRef.current = null;
    }
  }, [mode]);
  // Version counter to force re-render of the Undo button's disabled
  // state when the stack changes. The ref itself doesn't trigger
  // renders; bumping this on every push / pop does.
  const [undoVersion, setUndoVersion] = useState(0);
  const lassoPreviewRef = useRef<any>(null);
  const lassoRafRef = useRef<number | null>(null);
  // Rectangle drawing in-progress refs.
  const rectStartRef = useRef<LatLng | null>(null);
  const rectPreviewRef = useRef<any>(null);
  // Circle drawing in-progress refs (radius stored in degrees, cheap flat approx).
  const circleCentreRef = useRef<LatLng | null>(null);
  const circlePreviewRef = useRef<any>(null);

  const apiKey = user.googleMapsKey;
  const google = typeof window !== 'undefined' ? (window as any).google : undefined;

  useEffect(() => {
    if (!apiKey) return;
    if (google && google.maps) { setReady(true); return; }
    const started = Date.now();
    const t = setInterval(() => {
      const g = (window as any).google;
      if (g && g.maps) { setReady(true); clearInterval(t); }
      else if (Date.now() - started > 20000) { clearInterval(t); }
    }, 200);
    return () => clearInterval(t);
  }, [apiKey, google]);

  useEffect(() => {
    if (!ready || !mapContainerRef.current || mapRef.current) return;
    const g = (window as any).google;
    const map = new g.maps.Map(mapContainerRef.current, {
      center: tenantMapCentre(user.isUsTenant),
      zoom: 11,
      mapTypeId: g.maps.MapTypeId.ROADMAP,
      gestureHandling: 'greedy',
      clickableIcons: false,
    });
    mapRef.current = map;

    class ProjectionHelper extends g.maps.OverlayView {
      onAdd() { /* no DOM */ }
      onRemove() { /* no DOM */ }
      draw() { /* no draw */ }
    }
    const helper = new ProjectionHelper();
    helper.setMap(map);
    projectionHelperRef.current = helper;

    // MarkerClusterer for zip centroids. supercluster-backed spatial
    // index scales to tens of thousands of points without slowing pan.
    // Custom renderer styles cluster bubbles for multi-marker clusters
    // (single-marker "clusters" render the underlying pill natively per
    // MarkerClusterer's built-in behaviour).
    clustererRef.current = new MarkerClusterer({
      map,
      algorithm: new SuperClusterAlgorithm({ radius: 60, maxZoom: INDIVIDUAL_PILL_MIN_ZOOM - 1 }),
      renderer: buildClusterRenderer(),
    });

    // Defer marker population until the map has fired its first `idle`
    // event. Without this, MarkerClusterer's render() short-circuits
    // because map.getProjection() returns null until the initial tile
    // load completes - and the markers get added to the clusterer's
    // list but never make it to the DOM even though onAdd's idleListener
    // fires later. Doing the add AFTER idle guarantees the projection
    // exists at addMarkers-time.
    g.maps.event.addListenerOnce(map, 'idle', () => {
      if (zipCentroidsRef.current.length > 0) {
        // Clear the stale marker ref (cleanup nulled them on unmount) so
        // ensureAll's "already built" guard doesn't short-circuit.
        centroidMarkersRef.current.clear();
        ensureAllCentroidMarkers();
        syncCentroidMarkersToViewport();
        // PERF: intentionally do NOT call autoLoadShapesInViewport()
        // here. WKT body fetch + parse + Polygon render for the first
        // viewport was the biggest single load-lag contributor on NZ
        // Urgent Staging (George feedback 2026-08-05). Shape auto-load
        // now waits for the user's first pan / zoom - the bounds
        // `idle` listener below picks it up naturally.
      }
    });

    // Testing hook: Playwright + manual browser sessions can call
    // google.maps.event.trigger(window.__pbMap, 'click', { latLng: ... })
    // to drive the draw / edit flow without a source change.
    (window as any).__pbMap = map;

    // Track zoom for the centroid-marker gate.
    setCurrentZoom(map.getZoom() ?? 11);
    const zoomListener = map.addListener('zoom_changed', () => {
      setCurrentZoom(map.getZoom() ?? 11);
    });

    // Viewport sync for zip centroid markers + auto-loaded postal polygon
    // shapes. PERF: fires on `idle` (Google's recommended event for
    // heavy overlay work - fires once when the user stops panning /
    // zooming, versus `bounds_changed` which fires on every frame during
    // an active drag). Kept a small debounce as an extra safety net for
    // rapid zoom-in / zoom-out sequences that fire idle back-to-back.
    // See https://developers.google.com/maps/optimization-guide.
    //
    // PERF: skip the first idle event entirely. The addListenerOnce
    // above (marker population) already handles the first idle for
    // centroid rendering; scheduling ANOTHER sync + shape-load on the
    // same first idle just duplicates work and pulls WKT bodies before
    // the user has expressed intent to look at the map. From the second
    // idle onwards (any user pan / zoom), the full sync runs normally.
    let firstIdleSeen = false;
    let syncTimer: ReturnType<typeof setTimeout> | null = null;
    const scheduleSync = () => {
      if (!firstIdleSeen) { firstIdleSeen = true; return; }
      if (syncTimer) clearTimeout(syncTimer);
      syncTimer = setTimeout(() => {
        syncCentroidMarkersToViewport();
        autoLoadShapesInViewport();
      }, VIEWPORT_SYNC_DEBOUNCE_MS);
    };
    const boundsListener = map.addListener('idle', scheduleSync);

    // Right-click on the map background opens the "New polygon / Lasso" menu.
    const rcListener = map.addListener('rightclick', (e: any) => {
      if (!e.domEvent) return;
      setContextMenu({
        x: (e.domEvent as MouseEvent).clientX,
        y: (e.domEvent as MouseEvent).clientY,
        target: { kind: 'mapBackground' },
      });
    });

    return () => {
      if (syncTimer) clearTimeout(syncTimer);
      g.maps.event.removeListener(zoomListener);
      g.maps.event.removeListener(boundsListener);
      g.maps.event.removeListener(rcListener);
      // Detach + CLEAR every overlay ref so React StrictMode's double-mount
      // doesn't cause the resync effects to re-use dead Polygon/Marker
      // instances (whose map was nulled here but the ref kept the pointer,
      // so the sync would reuse the detached instance without reattaching).
      zipOverlaysRef.current.forEach((p) => p.setMap(null));
      zipOverlaysRef.current.clear();
      polygonOverlaysRef.current.forEach((p) => p.setMap(null));
      polygonOverlaysRef.current.clear();
      clustererRef.current?.clearMarkers();
      // MarkerClusterer extends OverlayView which has setMap, but the TS
      // types on @googlemaps/markerclusterer don't expose it. Cast to
      // sidestep the type gap - runtime call is correct.
      (clustererRef.current as any)?.setMap(null);
      clustererRef.current = null;
      centroidMarkersRef.current.forEach((m) => m.setMap(null));
      centroidMarkersRef.current.clear();
      clearDrawPreview();
      clearEditHandles();
      clearLassoPreview();
      snapHintRef.current?.setMap(null);
      helper.setMap(null);
      mapRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready]);

  // ── PERF: mirror state into refs on every render so the drawing
  // hot-path can read current values without triggering listener re-wire.
  loadedShapesRef.current = loadedShapes;
  polygonsListRef.current = polygons;
  drawingVerticesRef.current = drawingVertices;
  modeRef.current = mode;

  // ── PERF: rebuild the pre-parsed snap-target cache when either input
  // dataset changes. This runs O(N vertices) once per dataset change
  // instead of once per mousemove (~60Hz). The cache is the single
  // biggest reason vertex draw feels laggy without this - before caching,
  // each mousemove was parsing 300 WKT strings and re-materialising
  // ~30k LatLng objects.
  useEffect(() => {
    const parsed: { key: string; path: LatLng[] }[] = [];
    loadedShapes.forEach((s) => {
      const p = parseWktPolygon(s.wkt);
      if (p && p.length >= 3) parsed.push({ key: `zip:${s.zipPolygonId}`, path: p });
    });
    parsedZipShapesRef.current = parsed;
  }, [loadedShapes]);

  useEffect(() => {
    // Cache flattens multi-ring polygons into per-ring entries so snap
    // targets include holes and disjoint pieces, not just the outer.
    // Same `id` may repeat if a polygon has multiple rings - snapTo
    // treats them all as candidate snap targets against the current
    // cursor, which is what we want. Every polygon is a snap target,
    // including ones the filter fades or hides (spec 4.4.1): a new shape
    // must still meet its neighbours.
    parsedCoverageShapesRef.current = polygons
      .flatMap((poly) =>
        pointsToLatLngRings(poly.points)
          .filter((ring) => ring.length >= 3)
          .map((path, ringIndex) => ({ id: poly.polygonId, key: `poly:${poly.polygonId}:${ringIndex}`, path })),
      );
  }, [polygons]);

  // Load bulk polygons on mount.
  useEffect(() => {
    void reloadPolygons();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ── PERF: prefetch View Zones data in the background so the drawer
  // opens instantly when the operator clicks View Zones. Fires 800ms
  // after mount to yield the critical path to the map load + centroid
  // fetch + polygon list. The ref stops a second start while the timer is
  // pending; the cleanup clears it again so a StrictMode remount in dev
  // can restart the prefetch the first cleanup cancelled.
  useEffect(() => {
    if (zonesPrefetchStartedRef.current) return;
    zonesPrefetchStartedRef.current = true;
    const t = setTimeout(() => {
      void (async () => {
        try {
          const res = await zoneService.getRatingZones();
          setPrefetchedZones(res.response ?? []);
        } catch {
          // Silent - the drawer will fall back to its own on-open fetch
          // and surface the error via toast at that point.
        }
      })();
    }, 800);
    // Reset the guard with the timer: under StrictMode the first mount's
    // cleanup cancels the timer, and the remount must be free to start it
    // again or the zone picker never gets its list in dev.
    return () => { clearTimeout(t); zonesPrefetchStartedRef.current = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Load ALL zip centroids on mount (one call, cached in ref).
  // Mount-guard prevents "window is not defined" unhandled rejections
  // in vitest: the fetch can resolve AFTER the test tears down jsdom,
  // at which point toast.show -> setState -> React scheduler tries to
  // read `window` and blows up. Bailing out early on unmount also
  // avoids a React "set state on unmounted component" warning under
  // StrictMode.
  useEffect(() => {
    let mounted = true;
    void (async () => {
      try {
        const res = await recurringRouteService.getAllZipcodeCentroids();
        if (!mounted) return;
        zipCentroidsRef.current = res.response ?? [];
        setZipCentroidsReady(true);
      } catch (e) {
        if (!mounted) return;
        toast.show((e as Error).message, 'error');
      }
    })();
    return () => { mounted = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Build all markers + do initial counter sync when both centroids +
  // map are ready. Also wait for the map to be idle so the clusterer's
  // projection is available (see the idle listener in map-init above
  // for why this matters).
  //
  // PERF: intentionally does NOT call autoLoadShapesInViewport() on the
  // first paint. Loading the WKT bodies for every zip in the initial
  // viewport was the biggest single contributor to "click Polygon
  // Builder -> sits there for seconds" - one batch of 50 shapes can
  // pull 250KB-2.5MB of coordinate strings, then each has to be parsed
  // + rendered as a Google Maps Polygon. Now the first shape batch
  // fires on the first `idle` after the user pans / zooms (the
  // boundsListener wired up in map-init already handles this), which
  // (a) gets the operator onto the page immediately and (b) means the
  // shape load happens in the background while they orient themselves.
  useEffect(() => {
    const g = (window as any).google;
    if (!ready || !zipCentroidsReady || !mapRef.current || !g?.maps) return;
    const map = mapRef.current;
    const run = () => {
      ensureAllCentroidMarkers();
      syncCentroidMarkersToViewport();
    };
    if (map.getProjection()) { run(); }
    else { g.maps.event.addListenerOnce(map, 'idle', run); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, zipCentroidsReady]);

  // Each list request takes a number; only the latest one may write the
  // list, so a slow older response cannot undo a newer one (review C10).
  const reloadSeqRef = useRef(0);
  const reloadPolygons = async () => {
    const seq = ++reloadSeqRef.current;
    try {
      const res = await bulkPolygonService.list();
      if (seq !== reloadSeqRef.current) return;
      setPolygons(res.response ?? []);
    } catch (e) {
      if (seq !== reloadSeqRef.current) return;
      toast.show((e as Error).message, 'error');
    }
  };

  /** Move a polygon to a layer (blank = no layer). Name is sent unchanged;
   *  the meta endpoint carries both. */
  const commitLayer = async (p: BulkPolygon, value: string) => {
    const layer = value.trim();
    try {
      const res = await bulkPolygonService.updateMeta(p.polygonId, {
        name: p.name, layer: layer.length === 0 ? null : layer,
      });
      setPolygons((prev) => prev.map((x) => (x.polygonId === p.polygonId ? res.response : x)));
      setLayerEditing(null);
      toast.show(layer.length === 0
        ? `"${p.name}" removed from its layer.`
        : `"${p.name}" moved to layer "${layer}".`, 'success');
    } catch (e) { toast.show((e as Error).message, 'error'); }
  };

  /** Panel "Used by" toggle (spec 4.4.3): save the polygon's new app list
   *  through PUT /api/bulk-polygons/{id}. Turning City boundary on or off
   *  asks first because it changes distance-rated prices. */
  const togglePolygonApp = async (p: BulkPolygon, app: PolygonAppCode, on: boolean) => {
    if (app === 'PERIMETER' && !(await confirmPerimeterChange(askConfirm))) return;
    const apps = withApp(appsOf(p), app, on);
    setAppsSavingId(p.polygonId);
    try {
      const res = await bulkPolygonService.updateMeta(p.polygonId, {
        name: p.name, layer: p.layer ?? null, apps,
      });
      setPolygons((prev) => prev.map((x) => (x.polygonId === p.polygonId ? res.response : x)));
      toast.show(`"${p.name}" ${on ? 'now used by' : 'no longer used by'} ${APP_META[app].label}.`, 'success');
    } catch (e) { toast.show((e as Error).message, 'error'); }
    finally { setAppsSavingId(null); }
  };

  /** Bulk "Used by: Set..." (spec 4.4.2): tick adds the app to every
   *  selected polygon the filter shows, untick removes it. Ticked rows the
   *  filter hides are left alone (review C3); the header says how many. */
  const setAppOnSelected = async (app: PolygonAppCode, on: boolean) => {
    const ids = Array.from(selectedPolygons).filter((id) => matchingIds.has(id));
    if (ids.length === 0) return;
    if (app === 'PERIMETER' && !(await confirmPerimeterChange(askConfirm))) return;
    setBulkAppsBusy(true);
    try {
      const res = await bulkPolygonService.setAppsBulk(ids, on ? [app] : [], on ? [] : [app]);
      await reloadPolygons();
      const n = res.response?.updated ?? 0;
      toast.show(`${APP_META[app].label} ${on ? 'added to' : 'removed from'} ${n} polygon${n === 1 ? '' : 's'}.`, 'success');
    } catch (e) { toast.show((e as Error).message, 'error'); }
    finally { setBulkAppsBusy(false); }
  };

  /** Zoom to results: fit the map to every polygon that passes the filter. */
  const zoomToMatching = () => {
    const g = (window as any).google;
    if (!mapRef.current || !g?.maps) return;
    const bounds = new g.maps.LatLngBounds();
    let n = 0;
    matchingPolygons.forEach((p) => p.points.forEach((pt) => { bounds.extend({ lat: pt.lat, lng: pt.lng }); n++; }));
    if (n > 0) mapRef.current.fitBounds(bounds);
  };

  // Sync zip overlays.
  useEffect(() => {
    const g = (window as any).google;
    if (!mapRef.current || !g?.maps) return;
    const selectedSet = new Set(selected.map((s) => s.zipPolygonId));
    const loadedIds = new Set(loadedShapes.map((s) => s.zipPolygonId));

    // Postcode boundaries switched off (2026-11-12): take every boundary
    // off the map and draw none. The shapes stay in loadedShapes so
    // switching back on is instant, and the snap cache still lists them
    // only while they are shown (see parsedZipShapesRef below).
    if (!filters.showPostcodes) {
      zipOverlaysRef.current.forEach((poly) => poly.setMap(null));
      zipOverlaysRef.current.clear();
      return;
    }

    zipOverlaysRef.current.forEach((poly, id) => {
      if (!loadedIds.has(id)) { poly.setMap(null); zipOverlaysRef.current.delete(id); }
    });

    const bounds = new g.maps.LatLngBounds();
    let boundsCount = 0;
    loadedShapes.forEach((s) => {
      const path = parseWktPolygon(s.wkt);
      if (!path || path.length < 3) return;
      const isSelected = selectedSet.has(s.zipPolygonId);
      // Shown-only partly covered zip; clicking it selects it (dark orange).
      const isPartial = !isSelected && partialZipIds.has(s.zipPolygonId);
      let poly = zipOverlaysRef.current.get(s.zipPolygonId);
      if (!poly) {
        poly = new g.maps.Polygon({
          paths: path,
          geodesic: true,
          strokeColor: '#00A3FF', strokeOpacity: 0.9, strokeWeight: 1.5,
          fillColor: '#00A3FF', fillOpacity: 0.15,
          map: mapRef.current, clickable: mode === 'view',
        });
        poly.addListener('click', () => toggleZip(s));
        poly.addListener('rightclick', (e: any) => {
          if (!e.domEvent) return;
          setContextMenu({
            x: (e.domEvent as MouseEvent).clientX,
            y: (e.domEvent as MouseEvent).clientY,
            target: { kind: 'zipShape', shape: s },
          });
        });
        zipOverlaysRef.current.set(s.zipPolygonId, poly);
      }
      poly.setOptions({
        clickable: mode === 'view',
        ...(isPartial
          ? { strokeColor: '#F2994A', fillColor: '#F2994A', fillOpacity: 0.12, strokeWeight: 1.5 }
          : isSelected
          ? { strokeColor: '#F2994A', fillColor: '#F2994A', fillOpacity: 0.4, strokeWeight: 2 }
          : { strokeColor: '#00A3FF', fillColor: '#00A3FF', fillOpacity: 0.15, strokeWeight: 1.5 }),
      });
      path.forEach((pt) => { bounds.extend(pt); boundsCount++; });
    });
    // Fit-bounds triggers when the operator either just added a selection
    // (search / centroid click) OR explicitly clicked a "focus this zone /
    // polygon" affordance that sets pendingFocusRef. The focus flag is a
    // one-shot: pending overrides the growth check and always refits.
    const selectionJustGrew = selected.length > prevSelectedCountRef.current;
    const focusRequested = pendingFocusRef.current;
    prevSelectedCountRef.current = selected.length;
    if (focusRequested) pendingFocusRef.current = false;
    // An explicit focus ("Show on map") always refits; the 15-zip cap only
    // guards the passive grow-the-selection case. Touched-postcode lists
    // (every zip a polygon touches, not just >= 10%) regularly exceed 15.
    if (((selectionJustGrew && selected.length <= 15) || focusRequested)
        && boundsCount > 0
        && (selected.length > 0 || (focusRequested && partialZipIds.size > 0))) {
      const selectedBounds = new g.maps.LatLngBounds();
      let selectedBoundsCount = 0;
      loadedShapes.forEach((s) => {
        if (!selectedSet.has(s.zipPolygonId) && !partialZipIds.has(s.zipPolygonId)) return;
        const path = parseWktPolygon(s.wkt);
        if (!path || path.length < 3) return;
        path.forEach((pt) => { selectedBounds.extend(pt); selectedBoundsCount++; });
      });
      if (selectedBoundsCount > 0) mapRef.current.fitBounds(selectedBounds);
    }
    // BUGFIX 2026-08-05 (George): `mode` MUST be in the deps so this effect
    // re-runs when the operator switches from 'view' to 'drawing' /
    // 'lasso' / 'circling' / 'edit'. The `clickable: mode === 'view'`
    // update at the poly.setOptions call above only lands on existing
    // overlays if the effect re-fires. Without this dep, zip polygons
    // kept their `clickable: true` from creation-time, so Google Maps
    // consumed the vertex-add click at the polygon layer (firing
    // toggleZip) and the map's click handler never received it -> user
    // couldn't add a vertex when the cursor was over an existing zip
    // polygon. Coverage-polygon effect below already has `mode` in deps
    // and works correctly; this is the counterpart fix for zip overlays.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadedShapes, selected, partialZipIds, mode, filters.showPostcodes]);

  // Sync coverage-polygon overlays.
  useEffect(() => {
    const g = (window as any).google;
    if (!mapRef.current || !g?.maps) return;
    const editingId = typeof mode === 'object' ? mode.edit : null;
    // Filters (spec 4.4.1): matching polygons draw as normal. The rest
    // draw as thin grey outlines that cannot be clicked (Others: Faded)
    // or not at all (Others: Hidden). The one being edited is always shown
    // by the edit-mode overlay instead.
    const shown = filters.others === 'hidden'
      ? polygons.filter((p) => matchingIds.has(p.polygonId))
      : polygons;
    const activeIds = new Set(shown.map((p) => p.polygonId));

    polygonOverlaysRef.current.forEach((poly, id) => {
      if (!activeIds.has(id) || id === editingId) {
        poly.setMap(null);
        polygonOverlaysRef.current.delete(id);
      }
    });
    // Dashed City boundary outlines are cheap and few: rebuild them each run.
    perimeterLinesRef.current.forEach((lines) => lines.forEach((l) => l.setMap(null)));
    perimeterLinesRef.current.clear();

    shown.forEach((p) => {
      if (p.polygonId === editingId) return;
      // Multi-ring aware: setPaths accepts LatLng[][] for both single- and
      // multi-piece polygons (Google Maps infers hole vs new piece from
      // winding order). Single-ring polygons come out as [outer].
      const rings = pointsToLatLngRings(p.points);
      if (rings.length === 0 || rings[0].length < 3) return;
      // Colour keyed on the polygon, not its position in the list, so a
      // shape keeps its colour when others are added, removed or filtered.
      const color = polygonColour(p, POLYGON_PALETTE);
      const isSelected = selectedPolygons.has(p.polygonId);
      const matches = matchingIds.has(p.polygonId);
      const perimeter = isPerimeter(p);
      const clickable = mode === 'view' && matches;
      let poly = polygonOverlaysRef.current.get(p.polygonId);
      if (!poly) {
        // geodesic: SQL geography stores every edge as a great circle, so the
        // map must draw it that way too or a long edge sits up to ~24 m off
        // the real border (and off a vertex snapped onto it, review N-3).
        poly = new g.maps.Polygon({
          paths: rings, map: mapRef.current, clickable, geodesic: true,
        });
        // Clicking a shape only opens its card (review C6). Selection is
        // left to the list checkboxes (Kevin 2026-11-24). The overlay is only
        // clickable in view mode on a matching polygon, so drawing / editing
        // clicks never reach here.
        poly.addListener('click', () => {
          setOpenCardId(p.polygonId);
        });
        poly.addListener('rightclick', (e: any) => {
          if (!e.domEvent) return;
          setContextMenu({
            x: (e.domEvent as MouseEvent).clientX,
            y: (e.domEvent as MouseEvent).clientY,
            target: { kind: 'polygon', polygon: p },
          });
        });
        polygonOverlaysRef.current.set(p.polygonId, poly);
      } else {
        poly.setPaths(rings);
      }
      const lineColour = matches ? APP_META.PERIMETER.colour : FADED_STROKE;
      if (!matches) {
        poly.setOptions({
          clickable: false,
          strokeColor: FADED_STROKE,
          strokeOpacity: perimeter ? 0 : 0.8,
          strokeWeight: 1,
          fillColor: FADED_STROKE,
          fillOpacity: 0,
          zIndex: 0,
        });
      } else if (perimeter) {
        // City boundary: dashed outline, almost no fill (spec 4.4.4).
        poly.setOptions({
          clickable,
          strokeColor: lineColour,
          strokeOpacity: 0,
          strokeWeight: isSelected ? 3 : 2,
          fillColor: lineColour,
          fillOpacity: isSelected ? 0.1 : 0.03,
          zIndex: 1,
        });
      } else {
        poly.setOptions({
          clickable,
          strokeColor: color,
          strokeOpacity: isSelected ? 1 : 0.85,
          strokeWeight: isSelected ? 3 : 2,
          fillColor: color,
          fillOpacity: isSelected ? 0.35 : 0.18,
          zIndex: 2,
        });
      }
      if (perimeter) {
        const lines = rings.filter((r) => r.length >= 2).map((ring) => new g.maps.Polyline({
          path: [...ring, ring[0]],
          map: mapRef.current,
          clickable: false,
          geodesic: true,
          strokeOpacity: 0,
          icons: [{
            icon: {
              path: 'M 0,-1 0,1',
              strokeOpacity: matches ? 1 : 0.8,
              strokeColor: lineColour,
              scale: matches ? (isSelected ? 3 : 2) : 1,
            },
            offset: '0',
            repeat: '10px',
          }],
        }));
        perimeterLinesRef.current.set(p.polygonId, lines);
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [polygons, selectedPolygons, mode, matchingIds, filters.others]);

  const toggleZip = (shape: ZipPolygonShape) => {
    setSelected((prev) =>
      prev.some((z) => z.zipPolygonId === shape.zipPolygonId)
        ? prev.filter((z) => z.zipPolygonId !== shape.zipPolygonId)
        : [...prev, {
            zipPolygonId: shape.zipPolygonId, zip: shape.zip,
            latitude: shape.latitude, longitude: shape.longitude,
          }]);
  };

  /** No-op kept for the load-effect signature; markers are created lazily
   *  by syncCentroidMarkersToViewport on the first pan/zoom event so the
   *  clusterer only ever holds in-viewport instances (creating 33k
   *  Marker objects up-front proved too heavy in practice). */
  const ensureAllCentroidMarkers = () => {
    syncCentroidMarkersToViewport();
  };

  /** Sync the centroid marker layer to the current viewport. Runs after
   *  bounds_changed (debounced), zoom changes, or centroid cache load.
   *  Creates Marker instances for centroids that entered the viewport,
   *  removes ones that left. Feeds through MarkerClusterer so clusters
   *  form at low zoom + individual pills show at high zoom.
   *
   *  When more than MAX_VIEWPORT_MARKERS centroids are in the viewport
   *  (continental zoom), uses a spatial STRIDE to pick a uniform sample
   *  across the viewport (NOT the alphabetical first N, which is why
   *  earlier versions only ever showed New England US zips). Counter
   *  still reflects the TRUE in-view total. */
  const syncCentroidMarkersToViewport = () => {
    const map = mapRef.current;
    const g = (window as any).google;
    const clusterer = clustererRef.current;
    if (!map || !g?.maps || !clusterer) return;
    const bounds = map.getBounds();
    if (!bounds) { setVisibleCentroidCount(0); return; }

    const selectedIds = new Set(selected.map((z) => z.zipPolygonId));
    const loadedIds = new Set(loadedShapes.map((s) => s.zipPolygonId));

    // Filter centroids to those in the current viewport.
    const inViewport: ZipcodeLookup[] = [];
    for (const c of zipCentroidsRef.current) {
      if (c.latitude == null || c.longitude == null) continue;
      if (bounds.contains(new g.maps.LatLng(c.latitude, c.longitude))) inViewport.push(c);
    }
    // Counter reflects the true total (not the sampled count).
    setVisibleCentroidCount(inViewport.length);

    // Uniform-stride sample when over the cap so the visible markers are
    // spread across the whole viewport, not clustered at one alphabetical
    // corner (previous bug: alphabetical cap = 00xxx-01xxx = New England).
    let sample = inViewport;
    if (inViewport.length > MAX_VIEWPORT_MARKERS) {
      const stride = Math.ceil(inViewport.length / MAX_VIEWPORT_MARKERS);
      sample = inViewport.filter((_, i) => i % stride === 0);
    }

    // Diff against currently-rendered markers.
    const wantedIds = new Set(sample.map((c) => c.zipPolygonId));
    const toRemove: any[] = [];
    centroidMarkersRef.current.forEach((marker, id) => {
      if (!wantedIds.has(id)) {
        toRemove.push(marker);
        centroidMarkersRef.current.delete(id);
      }
    });
    if (toRemove.length > 0) clusterer.removeMarkers(toRemove, true);

    const toAdd: any[] = [];
    for (const c of sample) {
      let marker = centroidMarkersRef.current.get(c.zipPolygonId);
      const isSelected = selectedIds.has(c.zipPolygonId);
      const isLoaded = loadedIds.has(c.zipPolygonId);
      const colour = isSelected ? '#F2994A' : isLoaded ? '#606db4' : '#00A3FF';
      const icon = zipLabelIcon(c.zip, colour, isSelected);
      if (!marker) {
        marker = new g.maps.Marker({
          position: { lat: Number(c.latitude), lng: Number(c.longitude) },
          title: c.zip,
          icon,
          zIndex: isSelected ? 30 : isLoaded ? 25 : 20,
          clickable: mode === 'view',
        });
        marker.addListener('click', () => { void loadZip(c); });
        marker.addListener('rightclick', (e: any) => {
          if (!e.domEvent) return;
          setContextMenu({
            x: (e.domEvent as MouseEvent).clientX,
            y: (e.domEvent as MouseEvent).clientY,
            target: { kind: 'zipCentroid', zip: c },
          });
        });
        centroidMarkersRef.current.set(c.zipPolygonId, marker);
        toAdd.push(marker);
      } else {
        marker.setIcon(icon);
        marker.setZIndex(isSelected ? 30 : isLoaded ? 25 : 20);
        marker.setClickable(mode === 'view');
      }
    }
    if (toAdd.length > 0) clusterer.addMarkers(toAdd, true);
    // Single cluster redraw after batched add/remove.
    clusterer.render();
  };

  /** Auto-load postal polygon SHAPES for postcodes in the current
   *  viewport so operators see boundaries by default without clicking
   *  each centroid. Only fires when zoom is high enough for individual
   *  pills (below that, we're showing cluster bubbles and shapes would
   *  overwhelm the map). Skips when the viewport contains more than
   *  MAX_AUTO_SHAPES_IN_VIEWPORT postcodes to protect memory / render
   *  budget. Failed fetches are quarantined so we don't retry-storm. */
  const autoLoadShapesInViewport = () => {
    const map = mapRef.current;
    const g = (window as any).google;
    if (!map || !g?.maps) return;
    // Postcode boundaries switched off: no auto-load, so a pan does not
    // pull WKT bodies the operator has asked not to see.
    if (!showPostcodesRef.current) return;
    if (currentZoom < INDIVIDUAL_PILL_MIN_ZOOM) return;
    const bounds = map.getBounds();
    if (!bounds) return;

    const alreadyLoaded = new Set(loadedShapes.map((s) => s.zipPolygonId));
    const wanted: number[] = [];
    for (const c of zipCentroidsRef.current) {
      if (c.latitude == null || c.longitude == null) continue;
      if (alreadyLoaded.has(c.zipPolygonId)) continue;
      if (inFlightShapeIdsRef.current.has(c.zipPolygonId)) continue;
      if (shapeAutoLoadFailedRef.current.has(c.zipPolygonId)) continue;
      if (!bounds.contains(new g.maps.LatLng(c.latitude, c.longitude))) continue;
      wanted.push(c.zipPolygonId);
      if (wanted.length > MAX_AUTO_SHAPES_IN_VIEWPORT) return;
    }
    if (wanted.length === 0) return;

    const batch = wanted.slice(0, AUTO_SHAPE_FETCH_BATCH_SIZE);
    batch.forEach((id) => inFlightShapeIdsRef.current.add(id));
    void (async () => {
      try {
        const res = await recurringRouteService.getPolygonShapes(batch);
        const shapes = res.response ?? [];
        setLoadedShapes((prev) => {
          const map = new Map(prev.map((s) => [s.zipPolygonId, s]));
          shapes.forEach((s) => map.set(s.zipPolygonId, s));
          return Array.from(map.values());
        });
      } catch {
        batch.forEach((id) => shapeAutoLoadFailedRef.current.add(id));
      } finally {
        batch.forEach((id) => inFlightShapeIdsRef.current.delete(id));
      }
    })();
  };

  /** Update icons for markers whose selection / loaded state changed.
   *  Runs when `selected` or `loadedShapes` diff. */
  const refreshCentroidMarkerIcons = () => {
    const g = (window as any).google;
    if (!g?.maps || centroidMarkersRef.current.size === 0) return;
    const selectedIds = new Set(selected.map((z) => z.zipPolygonId));
    const loadedIds = new Set(loadedShapes.map((s) => s.zipPolygonId));
    centroidMarkersRef.current.forEach((marker, id) => {
      const isSelected = selectedIds.has(id);
      const isLoaded = loadedIds.has(id);
      const colour = isSelected ? '#F2994A' : isLoaded ? '#606db4' : '#00A3FF';
      const zip = marker.getTitle?.() ?? '';
      marker.setIcon(zipLabelIcon(zip, colour, isSelected));
      marker.setZIndex(isSelected ? 30 : isLoaded ? 25 : 20);
      marker.setClickable(mode === 'view');
    });
  };

  /** Post-save toast trailer: every touched postcode, same counts as the panel
   *  (see savedZipsToastTrailer). */
  const derivedZipsToastTrailer = (polygon: BulkPolygon): string => savedZipsToastTrailer(polygon);

  const clearLassoPreview = () => {
    lassoBufferRef.current = [];
    lassoPreviewRef.current?.setMap(null);
    lassoPreviewRef.current = null;
    if (lassoRafRef.current != null) {
      cancelAnimationFrame(lassoRafRef.current);
      lassoRafRef.current = null;
    }
  };
  const clearRectPreview = () => {
    rectStartRef.current = null;
    rectPreviewRef.current?.setMap(null);
    rectPreviewRef.current = null;
  };
  const clearCirclePreview = () => {
    circleCentreRef.current = null;
    circlePreviewRef.current?.setMap(null);
    circlePreviewRef.current = null;
  };

  // Recolour centroid markers when selection / loaded set changes.
  // Sync-counter recomputes cheaply on zoom change.
  useEffect(() => {
    if (ready && zipCentroidsReady && mapRef.current) refreshCentroidMarkerIcons();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected, loadedShapes, mode]);
  useEffect(() => {
    if (ready && zipCentroidsReady && mapRef.current) {
      syncCentroidMarkersToViewport();
      autoLoadShapesInViewport();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentZoom]);

  const togglePolygonSelected = (id: number) => {
    setSelectedPolygons((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  };

  useEffect(() => {
    if (!zipSearch.trim()) { setZipResults([]); return; }
    const t = setTimeout(async () => {
      try {
        const res = await recurringRouteService.searchZipcodes(zipSearch.trim(), 15);
        setZipResults(res.response ?? []);
      } catch { /* silent */ }
    }, 250);
    return () => clearTimeout(t);
  }, [zipSearch]);

  const loadZip = async (z: ZipcodeLookup) => {
    setZipSearch('');
    setZipResults([]);
    try {
      const res = await recurringRouteService.getPolygonShapes([z.zipPolygonId]);
      const shapes = res.response ?? [];
      setLoadedShapes((prev) => {
        const map = new Map(prev.map((s) => [s.zipPolygonId, s]));
        shapes.forEach((s) => map.set(s.zipPolygonId, s));
        return Array.from(map.values());
      });
      setSelected((prev) =>
        prev.some((x) => x.zipPolygonId === z.zipPolygonId) ? prev : [...prev, z]);
    } catch (e) { toast.show((e as Error).message, 'error'); }
  };

  /** Load the ZipPolygon shapes for a set of zip strings onto the map,
   *  highlighting them in the "selected" orange colour so they visually
   *  pop against the ~200 blue auto-loaded viewport shapes. Reused by:
   *    - "Show on map" on a coverage polygon's sidebar entry (from
   *      PartiallyIncludedZips)
   *    - a click on a zone row inside the VIEW Zones drawer
   *
   *  Selection is REPLACED wholesale (not merged) so each click is a
   *  clean "focus my attention on these zips" gesture and previously-
   *  highlighted zips fall back to the default blue. pendingFocusRef is
   *  set so the overlay effect refits bounds even when the new selection
   *  is smaller than the previous. Side effect: the highlighted zips
   *  count toward the "Save as Route (N)" button, which is the natural
   *  next step for both flows. */
  const showZipStringsOnMap = async (
    zipStrings: string[], contextLabel: string, partialZips: string[] = [],
  ) => {
    if (zipStrings.length === 0) {
      toast.show(`${contextLabel} has no zips to show.`, 'error');
      return;
    }
    const zipToLookup = new Map<string, ZipcodeLookup>();
    for (const c of zipCentroidsRef.current) {
      if (c.zip) zipToLookup.set(c.zip, c);
    }
    const resolved: ZipcodeLookup[] = [];
    const missing: string[] = [];
    for (const zs of zipStrings) {
      const hit = zipToLookup.get(zs);
      if (hit) resolved.push(hit);
      else missing.push(zs);
    }
    if (resolved.length === 0) {
      toast.show(`Couldn’t resolve any of the ${zipStrings.length} zip(s) to shapes.`, 'error');
      return;
    }
    try {
      const res = await recurringRouteService.getPolygonShapes(
        resolved.map((z) => z.zipPolygonId));
      const shapes = res.response ?? [];
      setLoadedShapes((prev) => {
        const map = new Map(prev.map((s) => [s.zipPolygonId, s]));
        shapes.forEach((s) => map.set(s.zipPolygonId, s));
        return Array.from(map.values());
      });
      // Replace selection wholesale + request an unconditional fitBounds
      // so the map snaps to the clicked zone even when the new selection
      // is smaller than the previous one.
      // Partly covered zips are drawn only, never selected, so they do not
      // count toward "Save as Route (N)".
      pendingFocusRef.current = true;
      const { selected: toSelect, shownOnly } = splitFocusSelection(resolved, partialZips);
      setSelected(toSelect);
      setPartialZipIds(new Set(shownOnly.map((z) => z.zipPolygonId)));
      const partlyNote = shownOnly.length > 0
        ? ` ${shownOnly.length} partly covered shown only, not selected.`
        : '';
      const msg = missing.length > 0
        ? `Focused ${shapes.length} zip(s) on the map.${partlyNote} ${missing.length} zip(s) could not be resolved.`
        : `Focused ${shapes.length} zip(s) on the map.${partlyNote}`;
      toast.show(msg, 'success');
    } catch (e) { toast.show((e as Error).message, 'error'); }
  };

  /** Every touched postcode when the polygon carries BulkRunPolygonZip rows
   *  (partly covered ones shaded lighter); the packed >= 10% list otherwise. */
  const showIncludedZipsOnMap = (polygon: BulkPolygon) => {
    const { full, partial } = splitTouchedZips(polygon.touchedZips);
    const partialZips = partial.map((z) => z.zip);
    return full.length + partialZips.length > 0
      ? showZipStringsOnMap([...full, ...partialZips], `Coverage polygon "${polygon.name}"`, partialZips)
      : showZipStringsOnMap(
          parsePartiallyIncludedZips(polygon.partiallyIncludedZips),
          `Coverage polygon "${polygon.name}"`);
  };

  const removeSelection = (id: number) => {
    setSelected((prev) => prev.filter((z) => z.zipPolygonId !== id));
  };

  const clearAll = () => {
    setSelected([]);
    setPartialZipIds(new Set());
    setSelectedPolygons(new Set());
    setLoadedShapes([]);
    zipOverlaysRef.current.forEach((p) => p.setMap(null));
    zipOverlaysRef.current.clear();
  };

  /** ZIP-to-coverage conversion. Copies the loaded ZIP shape into a new
   *  bulk polygon (SourceType=1) and auto-enters edit mode. Source ZIP
   *  polygon is not touched. */
  const useZipAsStartingShape = async (z: ZipcodeLookup) => {
    const shape = loadedShapes.find((s) => s.zipPolygonId === z.zipPolygonId);
    if (!shape || !shape.wkt) {
      toast.show(`No shape loaded for ${zipShortLower} ${z.zip}.`, 'error');
      return;
    }
    const path = parseWktPolygon(shape.wkt);
    if (!path || path.length < 3) {
      toast.show(`${zipShortLower} ${z.zip} has no usable boundary.`, 'error');
      return;
    }
    setConverting(z);
    try {
      // Simplify the raw ZIP outline before saving. Coastal ZIPs often have
      // hundreds of vertices tracing every rock; that shape kills edit-mode
      // performance (one draggable Marker per vertex + midpoint). Coverage
      // polygons are dispatch geometry, not cartography, so knock the vertex
      // count down to something an operator can actually manipulate.
      const simplifiedPath = simplifyToMax(path, ZIP_TO_COVERAGE_MAX_VERTICES);
      if (simplifiedPath.length < path.length) {
        toast.show(
          `Simplified ${path.length} -> ${simplifiedPath.length} vertices for editability.`,
          'success',
        );
      }
      const points: PolygonPoint[] = simplifiedPath.map((pt, i) => ({
        ringIndex: 0, orderIndex: i, lat: pt.lat, lng: pt.lng,
      }));
      const centroid = polygonCentroid(path);
      const res = await bulkPolygonService.create({
        name: `Zip ${z.zip} copy`,
        centroidLatitude: centroid.lat,
        centroidLongitude: centroid.lng,
        points,
        sourceType: 1,
        sourceCode: z.zip,
      });
      setPolygons((prev) => [...prev, res.response]);
      setMode({ edit: res.response.polygonId });
      toast.show(
        `Coverage polygon created from ${zipShortLower} ${z.zip}. Drag to reshape.${derivedZipsToastTrailer(res.response)}`,
        'success');
    } catch (e) { toast.show((e as Error).message, 'error'); }
    finally { setConverting(null); }
  };

  /** Combine {N} selected zip polygons into a single coverage shape and
   *  drop the operator into edit mode on the result. Adjacent zips union
   *  into one merged piece; disjoint zips produce a multi-piece shape
   *  (persisted via the RingIndex column added 2026-08-06). Requires
   *  all selected zip shapes to be loaded in `loadedShapes` (auto-
   *  loaded when they enter the viewport at high zoom, or clicked).
   *  Any selected zips without a loaded WKT get skipped with a toast
   *  telling the operator to pan to them first. */
  const [combining, setCombining] = useState(false);
  const combineSelectedAsShape = async () => {
    if (selected.length < 2) return;

    // Gather rings from loaded shapes; each zip becomes [outerRing] (a
    // single-ring shape passed to unionShapes as one item).
    const shapes: LatLng[][][] = [];
    const missing: string[] = [];
    for (const z of selected) {
      const loaded = loadedShapes.find((s) => s.zipPolygonId === z.zipPolygonId);
      const path = loaded ? parseWktPolygon(loaded.wkt) : null;
      if (!path || path.length < 3) {
        missing.push(z.zip);
        continue;
      }
      shapes.push([path]);
    }
    if (shapes.length < 2) {
      toast.show(
        missing.length > 0
          ? `Load shapes for ${missing.join(', ')} first (pan to them at zoom ${INDIVIDUAL_PILL_MIN_ZOOM}+).`
          : `Need at least 2 loaded ${zipShortLower} shapes to combine.`,
        'error',
      );
      return;
    }
    if (missing.length > 0) {
      toast.show(
        `Skipped ${missing.length} ${missing.length === 1 ? zipShortLower : `${zipShortLower}s`} without a loaded shape (${missing.slice(0, 3).join(', ')}${missing.length > 3 ? '…' : ''}). Combining the remaining ${shapes.length}.`,
        'error',
      );
    }

    setCombining(true);
    try {
      // Union all loaded zip shapes. Adjacent ones merge; disjoint stay
      // as separate pieces in the returned ring list (encoded via
      // winding order that Google Maps + our RingIndex storage both
      // consume directly).
      const unionedRings = unionShapes(shapes);
      if (unionedRings.length === 0 || unionedRings[0].length < 3) {
        toast.show('Union produced an empty shape - selected zips do not overlap or touch cleanly.', 'error');
        return;
      }

      // Simplify each ring if over the edit-mode vertex cap. Coastal
      // zips can have 500+ vertices tracing every rock; the union
      // inherits all of them and edit-mode falls over.
      const simplifiedRings = unionedRings.map((ring) =>
        ring.length > ZIP_TO_COVERAGE_MAX_VERTICES
          ? simplifyToMax(ring, ZIP_TO_COVERAGE_MAX_VERTICES)
          : ring,
      );
      const totalVertsBefore = unionedRings.reduce((n, r) => n + r.length, 0);
      const totalVertsAfter = simplifiedRings.reduce((n, r) => n + r.length, 0);
      if (totalVertsAfter < totalVertsBefore) {
        toast.show(
          `Simplified ${totalVertsBefore} -> ${totalVertsAfter} vertices for editability.`,
          'success',
        );
      }

      // Flatten rings to the single PolygonPoint[] the API expects, with
      // ringIndex encoding piece / hole membership.
      const points: PolygonPoint[] = [];
      simplifiedRings.forEach((ring, ringIndex) => {
        ring.forEach((pt, orderIndex) => {
          points.push({ ringIndex, orderIndex, lat: pt.lat, lng: pt.lng });
        });
      });
      // Centroid stamped from the first (outer) ring - accurate enough
      // for the map centre pin and matches the single-ring convention.
      const centroid = polygonCentroid(simplifiedRings[0]);

      const zipsSummary = selected.length <= 4
        ? selected.map((z) => z.zip).join(', ')
        : `${selected.length} ${zipShortLower}s`;
      const res = await bulkPolygonService.create({
        name: `Combined ${zipsSummary}`,
        centroidLatitude: centroid.lat,
        centroidLongitude: centroid.lng,
        points,
        sourceType: 0, // Manual - not a single-zip copy.
        sourceCode: null,
      });
      setPolygons((prev) => [...prev, res.response]);
      setSelected([]); // Clear selection - the operator is now editing the combined shape.
      setMode({ edit: res.response.polygonId });
      const pieceCount = simplifiedRings.filter((r, i) =>
        i === 0 || signedRingArea(r) > 0,
      ).length;
      toast.show(
        `Combined ${shapes.length} ${zipShortLower}s into ${pieceCount === 1 ? 'a single shape' : `${pieceCount} disjoint pieces`}. Drag the handles to refine.${derivedZipsToastTrailer(res.response)}`,
        'success',
      );
    } catch (e) {
      toast.show((e as Error).message, 'error');
    } finally {
      setCombining(false);
    }
  };

  // ── Edit-mode Add / Cut / Keep tools (2026-08-06) ────────────────────
  // Each button captures the target polygon + the pending op into
  // pendingBooleanOpRef, then flips mode to 'lassoing'. The lasso
  // finishStroke below consults the ref and routes to applyBooleanOp
  // when set; otherwise falls back to the normal "new pending polygon"
  // flow. Escape / cancel-lasso clears the ref so a stray Esc doesn't
  // leak an op into the operator's next lasso.
  /** After a boolean-op stroke completes (or cancels), return to the
   *  source mode that started the op. Saved polygons resume edit; the
   *  pending draft resumes pending. Centralized so every finish-stroke
   *  / cancel-stroke site routes identically. */
  const returnToTargetMode = (polygonId: number) => {
    if (polygonId === PENDING_ID) setMode('pending');
    else setMode({ edit: polygonId });
  };

  const startBooleanOp = (op: 'add' | 'cut' | 'keep' | 'split') => {
    // Boolean ops fire from either edit mode (saved polygon) or pending
    // mode (unsaved draft). Route to the correct target via the
    // PENDING_ID sentinel; downstream applyBooleanOp branches on it.
    const editingId = typeof mode === 'object' ? mode.edit : null;
    const targetId = editingId ?? (mode === 'pending' ? PENDING_ID : null);
    if (targetId == null) return;
    // Split always uses freehand - a rectangle or circle doesn't
    // produce a polyline that can split a polygon into two pieces.
    const shape = op === 'split' ? 'freehand' : editShapeInput;
    pendingBooleanOpRef.current = { op, shape, polygonId: targetId };
    if (shape === 'freehand') setMode('lassoing');
    else if (shape === 'rect') setMode('rectangling');
    else setMode('circling');
  };

  /** Apply a boolean op (union / difference / intersection) to the
   *  polygon being edited, PUT the new shape, snapshot the prior state
   *  for undo, and re-enter edit mode. */
  const applyBooleanOp = async (
    op: 'add' | 'cut' | 'keep' | 'split',
    polygonId: number,
    drawn: LatLng[],
  ) => {
    // Two flavours: saved (polygonId > 0, hits the server) vs pending
    // (polygonId === PENDING_ID, local state only). Snapshot source
    // rings differs; everything downstream (ops, undo, toast) is shared.
    const isPending = polygonId === PENDING_ID;
    let currentRings: LatLng[][];
    let targetIsPerimeter = false;
    if (isPending) {
      if (!pendingPolygon || pendingPolygon.length === 0) {
        toast.show('No pending shape to modify.', 'error');
        return;
      }
      currentRings = pendingPolygon.map((r) => r.map((p) => ({ lat: p.lat, lng: p.lng })));
    } else {
      const target = polygons.find((p) => p.polygonId === polygonId);
      if (!target) {
        toast.show('Target polygon vanished mid-op.', 'error');
        return;
      }
      currentRings = pointsToLatLngRings(target.points);
      targetIsPerimeter = isPerimeter(target);
    }
    if (currentRings.length === 0 || currentRings[0].length < 3) {
      toast.show('Target polygon has no valid geometry to modify.', 'error');
      return;
    }
    // Split needs 2+ points (a polyline); the other ops need 3+ (a
    // closed region). Enforce per-op so a short freehand split line
    // doesn't get rejected as "region too small".
    if (op === 'split' ? drawn.length < 2 : drawn.length < 3) {
      toast.show(
        op === 'split'
          ? 'Split line too short - drag across the polygon boundary.'
          : 'Drawn region too small.',
        'error',
      );
      return;
    }

    let resultRings: LatLng[][];
    try {
      if (op === 'add') resultRings = addRegion(currentRings, drawn);
      else if (op === 'cut') resultRings = cutRegion(currentRings, drawn);
      else if (op === 'keep') resultRings = keepRegion(currentRings, drawn);
      else {
        const split = splitByLine(currentRings, drawn);
        if (!split.wasSplit) {
          toast.show(
            'Split line must cross the polygon boundary at 2+ points. Try again.',
            'error',
          );
          return;
        }
        resultRings = split.rings;
      }
    } catch (e) {
      toast.show(`Boolean op failed: ${(e as Error).message}`, 'error');
      return;
    }

    if (resultRings.length === 0 || resultRings[0].length < 3) {
      toast.show(
        op === 'keep'
          ? 'Clip region does not overlap the polygon - no change applied.'
          : op === 'cut'
          ? 'Cut region would erase the entire polygon - no change applied.'
          : op === 'split'
          ? 'Split produced no valid geometry - no change applied.'
          : 'Add op produced an empty result - no change applied.',
        'error',
      );
      return;
    }

    // A City boundary's new shape moves distance prices (review C4): ask
    // first. Cancel saves nothing and pushes no undo step; the caller's
    // finally() puts the operator back in edit mode on the saved shape.
    if (targetIsPerimeter && !(await confirmPerimeterChange(askConfirm, PERIMETER_RESHAPE_TITLE))) return;

    // Push the PRIOR shape onto the undo stack BEFORE we mutate. Same
    // stack for pending + saved (keyed by polygonId or PENDING_ID). Cap
    // at MAX_UNDO_STACK; oldest entry drops when full so ops never fail
    // because of undo storage.
    pushUndoSnapshot({ polygonId, rings: currentRings });

    // Cap vertex explosion. Boolean ops can double or triple the vertex
    // count on complex shapes. Simplify per-ring to keep edit handles
    // sane. Toast when simplification actually kicks in.
    const totalBefore = resultRings.reduce((n, r) => n + r.length, 0);
    const simplifiedRings = resultRings.map((r) =>
      r.length > MAX_EDIT_HANDLE_VERTICES
        ? simplifyToMax(r, MAX_EDIT_HANDLE_VERTICES)
        : r,
    );
    const totalAfter = simplifiedRings.reduce((n, r) => n + r.length, 0);
    if (totalAfter < totalBefore) {
      toast.show(
        `Simplified ${totalBefore} -> ${totalAfter} vertices for editability.`,
        'success',
      );
    }

    const pieceCount = simplifiedRings.filter((r) => signedRingArea(r) > 0).length;
    const opLabel =
      op === 'add'
        ? 'Added to'
        : op === 'cut'
        ? 'Cut from'
        : op === 'split'
        ? 'Split'
        : 'Clipped';

    if (isPending) {
      // Pending mode: update local state only, no server round-trip
      // (the polygon doesn't exist server-side yet). Derived-zip
      // trailer is only meaningful after save, so omit it here.
      setPendingPolygon(simplifiedRings.map((r) => r.map((p) => ({ lat: p.lat, lng: p.lng }))));
      toast.show(
        `${opLabel} shape. ${pieceCount === 1 ? '1 piece' : `${pieceCount} pieces`}. Save when ready.`,
        'success',
      );
      return;
    }

    const points: PolygonPoint[] = [];
    simplifiedRings.forEach((ring, ringIndex) => {
      ring.forEach((pt, orderIndex) => {
        points.push({ ringIndex, orderIndex, lat: pt.lat, lng: pt.lng });
      });
    });
    const centroid = polygonCentroid(simplifiedRings[0]);

    try {
      const res = await bulkPolygonService.updateShape(polygonId, {
        centroidLatitude: centroid.lat,
        centroidLongitude: centroid.lng,
        points,
      });
      setPolygons((prev) => prev.map((p) =>
        p.polygonId === polygonId ? res.response : p,
      ));
      toast.show(
        `${opLabel} shape. ${pieceCount === 1 ? '1 piece' : `${pieceCount} pieces`}${derivedZipsToastTrailer(res.response)}`,
        'success',
      );
    } catch (e) {
      // Roll back the client-side undo snapshot on server failure - the
      // op didn't actually happen so we shouldn't offer an undo of a
      // change that never landed.
      popUndoSnapshot();
      toast.show(`Save failed: ${(e as Error).message}`, 'error');
    }
  };

  /** Push a new snapshot onto the undo stack. Enforces the depth cap by
   *  dropping the oldest entry when full - never refuses a snapshot,
   *  since refusing would silently break future undos. */
  const pushUndoSnapshot = (snap: { polygonId: number; rings: LatLng[][] }) => {
    editUndoStackRef.current.push(snap);
    if (editUndoStackRef.current.length > MAX_UNDO_STACK) {
      editUndoStackRef.current.shift();
    }
    setUndoVersion((v) => v + 1);
  };

  /** Pop the top snapshot without applying it. Used to roll back an
   *  undo push after the server rejected the op. */
  const popUndoSnapshot = () => {
    editUndoStackRef.current.pop();
    setUndoVersion((v) => v + 1);
  };

  /** Revert the polygon one step by popping the top snapshot and
   *  applying it. Repeatable - click multiple times to walk all the way
   *  back to the state at edit-mode / pending-mode entry. */
  const undoLastBooleanOp = async () => {
    // Same routing as startBooleanOp: saved (editingId > 0) or pending
    // (PENDING_ID). Undo stack entries carry their target polygonId so
    // orphans from a prior target are discarded harmlessly.
    const editingId = typeof mode === 'object' ? mode.edit : null;
    const targetId = editingId ?? (mode === 'pending' ? PENDING_ID : null);
    if (targetId == null) return;

    // Discard any orphan snapshots pointing at a different polygon (can
    // happen if the operator hops between edit targets in one session).
    while (editUndoStackRef.current.length > 0
        && editUndoStackRef.current[editUndoStackRef.current.length - 1].polygonId !== targetId) {
      editUndoStackRef.current.pop();
    }
    // Undo puts an older shape back on a saved polygon, so for a City
    // boundary it moves prices too (review C4): ask before taking the step
    // off the stack, so Cancel leaves both the shape and the stack as they are.
    const top = editUndoStackRef.current[editUndoStackRef.current.length - 1];
    if (top && top.polygonId !== PENDING_ID) {
      const target = polygons.find((p) => p.polygonId === top.polygonId);
      if (target && isPerimeter(target)
          && !(await confirmPerimeterChange(askConfirm, PERIMETER_RESHAPE_TITLE))) return;
    }
    const snap = editUndoStackRef.current.pop();
    setUndoVersion((v) => v + 1);
    if (!snap) return;

    // Pending undo: local state only, no server round-trip.
    if (snap.polygonId === PENDING_ID) {
      setPendingPolygon(snap.rings.map((r) => r.map((p) => ({ lat: p.lat, lng: p.lng }))));
      const remaining = editUndoStackRef.current.length;
      toast.show(
        remaining > 0
          ? `Reverted one step. ${remaining} more step${remaining === 1 ? '' : 's'} available.`
          : 'Reverted to the start of this drawing session.',
        'success',
      );
      return;
    }

    const points: PolygonPoint[] = [];
    snap.rings.forEach((ring, ringIndex) => {
      ring.forEach((pt, orderIndex) => {
        points.push({ ringIndex, orderIndex, lat: pt.lat, lng: pt.lng });
      });
    });
    const centroid = polygonCentroid(snap.rings[0]);

    try {
      const res = await bulkPolygonService.updateShape(snap.polygonId, {
        centroidLatitude: centroid.lat,
        centroidLongitude: centroid.lng,
        points,
      });
      setPolygons((prev) => prev.map((p) =>
        p.polygonId === snap.polygonId ? res.response : p,
      ));
      const remaining = editUndoStackRef.current.length;
      toast.show(
        remaining > 0
          ? `Reverted one step. ${remaining} more step${remaining === 1 ? '' : 's'} available.`
          : 'Reverted to the start of this edit session.',
        'success',
      );
    } catch (e) {
      // Put the snapshot back so the operator can retry.
      editUndoStackRef.current.push(snap);
      setUndoVersion((v) => v + 1);
      toast.show(`Undo failed: ${(e as Error).message}`, 'error');
    }
  };

  // ─── Snap helpers ────────────────────────────────────────────────────
  const latLngToPixel = (lat: number, lng: number): { x: number; y: number } | null => {
    const g = (window as any).google;
    const helper = projectionHelperRef.current;
    const proj = helper?.getProjection?.();
    if (!proj || !g?.maps) return null;
    const p = proj.fromLatLngToContainerPixel(new g.maps.LatLng(lat, lng));
    return p ? { x: p.x, y: p.y } : null;
  };

  /** Keyed rings the snap can hit; the follow-boundary network is built from
   *  exactly this set so the two never drift apart. Zip boundaries only while
   *  shown; every saved polygon, faded or hidden ones included (spec 4.4.1 /
   *  4.4b), except the one being edited so it does not snap to itself. */
  const snapRings = (editingId: number | null): BoundaryRing[] => {
    const out: BoundaryRing[] = [];
    if (showPostcodesRef.current) {
      for (const entry of parsedZipShapesRef.current) out.push(entry);
    }
    for (const entry of parsedCoverageShapesRef.current) {
      if (entry.id === editingId) continue;
      out.push({ key: entry.key, path: entry.path });
    }
    return out;
  };
  const currentNetwork = () => {
    const currentMode = modeRef.current;
    return boundaryNetRef.current.get(snapRings(typeof currentMode === 'object' ? currentMode.edit : null));
  };

  const snapTo = (raw: LatLng): { point: LatLng; kind: 'vertex' | 'edge' | null; ring: SnapRing | null } => {
    const clickPx = latLngToPixel(raw.lat, raw.lng);
    if (!clickPx) return { point: raw, kind: null, ring: null };

    // PERF: read PRE-PARSED shapes from the cache refs. WKT parsing +
    // point-to-LatLng conversion happens once per state change in the
    // cache-build effects above, not per mousemove event. This is the
    // biggest single win for vertex-draw smoothness on tenants with
    // many loaded zip boundaries in the viewport.
    const currentDrawingVertices = drawingVerticesRef.current;
    const currentMode = modeRef.current;
    const editingId = typeof currentMode === 'object' ? currentMode.edit : null;

    // Every candidate ring carries a key so follow-boundary can tell
    // whether two clicks hit the same ring. The in-progress polygon has
    // no key: snapping back onto it closes the loop, it is never followed.
    const shapes: { key: string | null; path: LatLng[] }[] = [...snapRings(editingId)];
    // In-progress polygon vertices are snap targets too (close-the-loop).
    if (currentDrawingVertices.length > 0) shapes.push({ key: null, path: currentDrawingVertices });

    const ringAt = (s: { key: string | null; path: LatLng[] }, pos: number): SnapRing | null =>
      s.key ? { key: s.key, path: s.path, pos } : null;

    for (const s of shapes) {
      for (let i = 0; i < s.path.length; i++) {
        const v = s.path[i];
        const px = latLngToPixel(v.lat, v.lng);
        if (!px) continue;
        const d = Math.hypot(px.x - clickPx.x, px.y - clickPx.y);
        if (d < SNAP_PIXELS) return { point: v, kind: 'vertex', ring: ringAt(s, i) };
      }
    }
    if (currentDrawingVertices.length >= 3) {
      const first = currentDrawingVertices[0];
      const px = latLngToPixel(first.lat, first.lng);
      if (px) {
        const d = Math.hypot(px.x - clickPx.x, px.y - clickPx.y);
        if (d < SNAP_PIXELS) return { point: first, kind: 'vertex', ring: null };
      }
    }

    let best: { point: LatLng; dist: number; ring: SnapRing | null } | null = null;
    for (const s of shapes) {
      const ring = s.path;
      for (let i = 0; i < ring.length; i++) {
        const a = ring[i];
        const b = ring[(i + 1) % ring.length];
        const aPx = latLngToPixel(a.lat, a.lng);
        const bPx = latLngToPixel(b.lat, b.lng);
        if (!aPx || !bPx) continue;
        const proj = projectPointOnSegment(clickPx, aPx, bPx);
        const d = Math.hypot(clickPx.x - proj.x, clickPx.y - proj.y);
        if (d < SNAP_PIXELS && (!best || d < best.dist)) {
          // Pixels pick the edge; the point goes on its great-circle arc,
          // where SQL Server draws it (review C3). `t` only places it in
          // the ring.
          const t = segmentT(aPx, bPx, proj);
          best = { point: closestPointOnGreatCircle(raw, a, b), dist: d, ring: ringAt(s, i + t) };
        }
      }
    }
    if (best) return { point: best.point, kind: 'edge', ring: best.ring };
    return { point: raw, kind: null, ring: null };
  };

  // Freehand lasso: mousedown starts recording, mousemove appends (RAF-
  // throttled), mouseup OR approach-back-to-start closes the ring,
  // simplifies, opens save modal.
  useEffect(() => {
    const map = mapRef.current;
    const g = (window as any).google;
    if (!map || !g?.maps || mode !== 'lassoing') return;

    // Prevent map from panning during a lasso stroke.
    map.setOptions({ draggable: false, disableDoubleClickZoom: true });

    // Pixel distance from the start point at which the stroke auto-closes.
    // Only kicks in after the stroke has some length so a jitter on the
    // first pixel doesn't close it instantly.
    const AUTO_CLOSE_PX = 18;
    const MIN_LEN_BEFORE_AUTOCLOSE = 20;
    let recording = false;
    let startPx: { x: number; y: number } | null = null;

    const finishStroke = () => {
      recording = false;
      const raw = lassoBufferRef.current.slice();
      clearLassoPreview();

      // Boolean-op sub-flow: the operator entered lasso via an Add /
      // Cut / Keep / Split button while editing a polygon. Route to
      // applyBooleanOp, then re-enter edit mode. Clearing the pending ref
      // FIRST so a failure in applyBooleanOp doesn't leave a stale op
      // queued for the operator's next lasso stroke.
      const pendingOp = pendingBooleanOpRef.current;
      if (pendingOp) {
        pendingBooleanOpRef.current = null;
        // Split needs at least 2 points (a line); Add / Cut / Clip need
        // 3+ (a closed region).
        const minPts = pendingOp.op === 'split' ? 2 : 3;
        if (raw.length < minPts) {
          toast.show(
            pendingOp.op === 'split'
              ? 'Split line too short - drag across the polygon boundary.'
              : 'Region too small - needs at least a few points.',
            'error',
          );
          returnToTargetMode(pendingOp.polygonId);
          return;
        }
        // Simplify the drawn stroke before feeding polygon-clipping /
        // polygon-splitter. Douglas-Peucker is fine on polylines too.
        const simplifiedDrawn = simplifyToMax(raw, ZIP_TO_COVERAGE_MAX_VERTICES);
        void applyBooleanOp(pendingOp.op, pendingOp.polygonId, simplifiedDrawn)
          .finally(() => returnToTargetMode(pendingOp.polygonId));
        return;
      }

      if (raw.length < 3) {
        toast.show('Lasso stroke too short - needs at least a few points.', 'error');
        setMode('view');
        return;
      }
      const simplified = simplifyToMax(raw, ZIP_TO_COVERAGE_MAX_VERTICES);
      // Wrap the single drawn ring in [ring] to match the multi-ring
      // pendingPolygon shape. Cut / Split in pending mode may grow this
      // into multiple pieces later.
      setPendingPolygon([simplified]);
      setMode('pending');
    };

    const startListener = map.addListener('mousedown', (e: any) => {
      recording = true;
      clearLassoPreview();
      const start = { lat: e.latLng.lat(), lng: e.latLng.lng() };
      lassoBufferRef.current = [start];
      startPx = latLngToPixel(start.lat, start.lng);
      lassoPreviewRef.current = new g.maps.Polyline({
        path: lassoBufferRef.current,
        map,
        strokeColor: '#f2994a', strokeOpacity: 0.9, strokeWeight: 2,
      });
    });
    const moveListener = map.addListener('mousemove', (e: any) => {
      if (!recording) return;
      if (lassoRafRef.current != null) return;
      const latLng = { lat: e.latLng.lat(), lng: e.latLng.lng() };
      lassoRafRef.current = requestAnimationFrame(() => {
        lassoRafRef.current = null;
        lassoBufferRef.current.push(latLng);
        lassoPreviewRef.current?.setPath(lassoBufferRef.current);
        // Auto-close when the pen approaches the start point (after
        // enough vertices so a jitter on entry doesn't fire this).
        // Skipped when the pending op is 'split' - split needs an OPEN
        // polyline, so returning near the start must not close-and-finish
        // the stroke as a polygon.
        const pendingOp = pendingBooleanOpRef.current;
        if (
          pendingOp?.op !== 'split'
          && lassoBufferRef.current.length >= MIN_LEN_BEFORE_AUTOCLOSE
          && startPx
        ) {
          const curPx = latLngToPixel(latLng.lat, latLng.lng);
          if (curPx) {
            const d = Math.hypot(curPx.x - startPx.x, curPx.y - startPx.y);
            if (d < AUTO_CLOSE_PX) finishStroke();
          }
        }
      });
    });
    const endListener = map.addListener('mouseup', () => {
      if (!recording) return;
      finishStroke();
    });
    // Fallback: mouse released outside the map (over toolbar / rail) still
    // ends the stroke. Otherwise the user's next click would re-enter draw.
    const docMouseUp = () => { if (recording) finishStroke(); };
    document.addEventListener('mouseup', docMouseUp);

    return () => {
      map.setOptions({ draggable: true, disableDoubleClickZoom: false });
      g.maps.event.removeListener(startListener);
      g.maps.event.removeListener(moveListener);
      g.maps.event.removeListener(endListener);
      document.removeEventListener('mouseup', docMouseUp);
      clearLassoPreview();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode]);

  // Rectangle: mousedown records first corner, mousemove live-previews via
  // google.maps.Rectangle, mouseup converts bounds to a 4-vertex polygon.
  useEffect(() => {
    const map = mapRef.current;
    const g = (window as any).google;
    if (!map || !g?.maps || mode !== 'rectangling') return;
    map.setOptions({ draggable: false, disableDoubleClickZoom: true });

    let recording = false;
    const startListener = map.addListener('mousedown', (e: any) => {
      recording = true;
      clearRectPreview();
      rectStartRef.current = { lat: e.latLng.lat(), lng: e.latLng.lng() };
      rectPreviewRef.current = new g.maps.Rectangle({
        bounds: { north: rectStartRef.current.lat, south: rectStartRef.current.lat, east: rectStartRef.current.lng, west: rectStartRef.current.lng },
        map,
        strokeColor: '#f2994a', strokeOpacity: 0.9, strokeWeight: 2,
        fillColor: '#f2994a', fillOpacity: 0.15,
        clickable: false,
      });
    });
    const moveListener = map.addListener('mousemove', (e: any) => {
      if (!recording || !rectStartRef.current || !rectPreviewRef.current) return;
      const s = rectStartRef.current;
      const cur = { lat: e.latLng.lat(), lng: e.latLng.lng() };
      rectPreviewRef.current.setBounds({
        north: Math.max(s.lat, cur.lat), south: Math.min(s.lat, cur.lat),
        east: Math.max(s.lng, cur.lng),  west: Math.min(s.lng, cur.lng),
      });
    });
    const endListener = map.addListener('mouseup', (e: any) => {
      if (!recording || !rectStartRef.current) return;
      recording = false;
      const s = rectStartRef.current;
      const cur = { lat: e.latLng.lat(), lng: e.latLng.lng() };
      clearRectPreview();
      const n = Math.max(s.lat, cur.lat), sLat = Math.min(s.lat, cur.lat);
      const eLng = Math.max(s.lng, cur.lng), wLng = Math.min(s.lng, cur.lng);
      // Boolean-op sub-flow: if the operator entered rectangle mode via
      // an Add / Cut / Clip button while editing, route the rectangle
      // into applyBooleanOp instead of opening the save modal. Clear
      // the pending ref FIRST so a failure doesn't leak into the next
      // stroke.
      const pendingOp = pendingBooleanOpRef.current;
      if (pendingOp) {
        pendingBooleanOpRef.current = null;
        if (n === sLat || eLng === wLng) {
          toast.show('Rectangle needs some width and height. Try again.', 'error');
          returnToTargetMode(pendingOp.polygonId);
          return;
        }
        const pts: LatLng[] = [
          { lat: n,    lng: wLng },
          { lat: n,    lng: eLng },
          { lat: sLat, lng: eLng },
          { lat: sLat, lng: wLng },
        ];
        void applyBooleanOp(pendingOp.op, pendingOp.polygonId, pts)
          .finally(() => returnToTargetMode(pendingOp.polygonId));
        return;
      }
      if (n === sLat || eLng === wLng) {
        toast.show('Rectangle needs some width and height. Try again.', 'error');
        return;
      }
      const pts: LatLng[] = [
        { lat: n,    lng: wLng }, // NW
        { lat: n,    lng: eLng }, // NE
        { lat: sLat, lng: eLng }, // SE
        { lat: sLat, lng: wLng }, // SW
      ];
      setPendingPolygon([pts]);
      setMode('pending');
    });

    return () => {
      map.setOptions({ draggable: true, disableDoubleClickZoom: false });
      g.maps.event.removeListener(startListener);
      g.maps.event.removeListener(moveListener);
      g.maps.event.removeListener(endListener);
      clearRectPreview();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode]);

  // Circle: mousedown records centre, mousemove live-previews via
  // google.maps.Circle (radius = flat-approx distance to cursor in metres),
  // mouseup approximates to a CIRCLE_APPROX_SIDES-vertex polygon.
  useEffect(() => {
    const map = mapRef.current;
    const g = (window as any).google;
    if (!map || !g?.maps || mode !== 'circling') return;
    map.setOptions({ draggable: false, disableDoubleClickZoom: true });

    let recording = false;
    const flatMetres = (a: LatLng, b: LatLng) => {
      // Small-distance flat approximation. 111,320m per degree lat; longitude
      // shrinks by cos(lat). Good enough for a drawn coverage circle.
      const dLat = (b.lat - a.lat) * 111320;
      const dLng = (b.lng - a.lng) * 111320 * Math.cos((a.lat * Math.PI) / 180);
      return Math.hypot(dLat, dLng);
    };
    const startListener = map.addListener('mousedown', (e: any) => {
      recording = true;
      clearCirclePreview();
      circleCentreRef.current = { lat: e.latLng.lat(), lng: e.latLng.lng() };
      circlePreviewRef.current = new g.maps.Circle({
        center: circleCentreRef.current, radius: 1, map,
        strokeColor: '#f2994a', strokeOpacity: 0.9, strokeWeight: 2,
        fillColor: '#f2994a', fillOpacity: 0.15,
        clickable: false,
      });
    });
    const moveListener = map.addListener('mousemove', (e: any) => {
      if (!recording || !circleCentreRef.current || !circlePreviewRef.current) return;
      const r = flatMetres(circleCentreRef.current, { lat: e.latLng.lat(), lng: e.latLng.lng() });
      circlePreviewRef.current.setRadius(Math.max(r, 1));
    });
    const endListener = map.addListener('mouseup', (e: any) => {
      if (!recording || !circleCentreRef.current) return;
      recording = false;
      const centre = circleCentreRef.current;
      const radiusM = flatMetres(centre, { lat: e.latLng.lat(), lng: e.latLng.lng() });
      clearCirclePreview();
      // Boolean-op sub-flow: if entered via Add / Cut / Clip in edit
      // mode, route the circle-approximated polygon into applyBooleanOp
      // and re-enter edit mode. Clear the pending ref FIRST.
      const pendingOp = pendingBooleanOpRef.current;
      if (pendingOp) {
        pendingBooleanOpRef.current = null;
        if (radiusM < 50) {
          toast.show('Circle radius too small (< 50m). Drag further from the centre.', 'error');
          returnToTargetMode(pendingOp.polygonId);
          return;
        }
        const radiusLatDeg = radiusM / 111320;
        const radiusLngDeg = radiusM / (111320 * Math.cos((centre.lat * Math.PI) / 180));
        const pts: LatLng[] = [];
        for (let i = 0; i < CIRCLE_APPROX_SIDES; i++) {
          const t = (i / CIRCLE_APPROX_SIDES) * 2 * Math.PI;
          pts.push({
            lat: centre.lat + Math.sin(t) * radiusLatDeg,
            lng: centre.lng + Math.cos(t) * radiusLngDeg,
          });
        }
        void applyBooleanOp(pendingOp.op, pendingOp.polygonId, pts)
          .finally(() => returnToTargetMode(pendingOp.polygonId));
        return;
      }
      if (radiusM < 50) {
        toast.show('Circle radius too small (< 50m). Drag further from the centre.', 'error');
        return;
      }
      // Convert metres back to a per-axis degree offset for the polygon
      // approximation. Same flat approx as above, reversed.
      const radiusLatDeg = radiusM / 111320;
      const radiusLngDeg = radiusM / (111320 * Math.cos((centre.lat * Math.PI) / 180));
      const pts: LatLng[] = [];
      for (let i = 0; i < CIRCLE_APPROX_SIDES; i++) {
        const t = (i / CIRCLE_APPROX_SIDES) * 2 * Math.PI;
        pts.push({
          lat: centre.lat + Math.sin(t) * radiusLatDeg,
          lng: centre.lng + Math.cos(t) * radiusLngDeg,
        });
      }
      setPendingPolygon([pts]);
      setMode('pending');
    });

    return () => {
      map.setOptions({ draggable: true, disableDoubleClickZoom: false });
      g.maps.event.removeListener(startListener);
      g.maps.event.removeListener(moveListener);
      g.maps.event.removeListener(endListener);
      clearCirclePreview();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode]);

  useEffect(() => {
    const map = mapRef.current;
    const g = (window as any).google;
    if (!map || !g?.maps || mode !== 'drawing') return;

    // PERF: reuse a single hint marker across mousemove events. Prior
    // impl destroyed + reallocated the Marker on every event (~60Hz
    // during active drawing), which starved the main thread on lower-
    // spec devices. Now the marker lives for the entire draw session and
    // just moves via setPosition + setMap(null|map) toggles.
    let lastKind: 'vertex' | 'edge' | null = null;

    // PERF: rAF-throttle the snap work. Google Maps mousemove fires very
    // frequently (per pointer sample - up to 240Hz on high-refresh mice /
    // trackpads). Snap logic, even with the pre-parsed cache, projects
    // every candidate vertex to pixels to test proximity - 300 shapes x
    // 100 vertices = 30k projections per call. Storing only the latest
    // event and processing it inside a scheduled rAF collapses N events
    // per frame into a single snap query, capped at the display refresh
    // rate (60-120Hz). The visible cursor hint still tracks smoothly
    // because rAF fires just before paint.
    let pendingRaw: LatLng | null = null;
    let rafId: number | null = null;

    const updateSnapHint = () => {
      rafId = null;
      const raw = pendingRaw;
      pendingRaw = null;
      if (!raw) return;
      const snap = snapTo(raw);
      if (!snap.kind) {
        if (snapHintRef.current) snapHintRef.current.setMap(null);
        lastKind = null;
        return;
      }
      if (!snapHintRef.current) {
        snapHintRef.current = new g.maps.Marker({
          position: snap.point, map,
          icon: {
            path: g.maps.SymbolPath.CIRCLE,
            scale: 8, strokeColor: snap.kind === 'vertex' ? '#ef4444' : '#f59e0b',
            fillColor: '#fff', fillOpacity: 1, strokeWeight: 3,
          },
          clickable: false, zIndex: 999,
        });
        lastKind = snap.kind;
      } else {
        snapHintRef.current.setPosition(snap.point);
        snapHintRef.current.setMap(map);
        // Icon changes are relatively expensive (allocates a new symbol
        // options object). Only re-set when the snap kind actually flips
        // between vertex and edge, not on every event.
        if (snap.kind !== lastKind) {
          snapHintRef.current.setIcon({
            path: g.maps.SymbolPath.CIRCLE,
            scale: 8, strokeColor: snap.kind === 'vertex' ? '#ef4444' : '#f59e0b',
            fillColor: '#fff', fillOpacity: 1, strokeWeight: 3,
          });
          lastKind = snap.kind;
        }
      }
    };

    const clickListener = map.addListener('click', (e: any) => {
      // Click MUST snap synchronously (the vertex we commit needs to
      // reflect the current snap target). Only mousemove is rAF-throttled.
      const raw = { lat: e.latLng.lat(), lng: e.latLng.lng() };
      const snap = snapTo(raw);
      // Follow boundary (2026-11-12): when this click and the previous one
      // both snapped to the same ring, run the new polygon along that ring
      // between them (shorter way round) instead of a straight chord. Alt
      // held = straight chord on purpose.
      const prev = drawingClicksRef.current[drawingClicksRef.current.length - 1];
      const prevVertex = drawingVerticesRef.current[drawingVerticesRef.current.length - 1];
      const altHeld = Boolean((e.domEvent as MouseEvent | undefined)?.altKey);
      // Clicking the first point again closes the shape, exactly like Finish
      // (Kevin review 2026-11-18, Steve's intended behaviour): the closing
      // edge follows the shared boundary the same way, Alt keeps it straight.
      // A click that snaps onto the first vertex lands here; a click on the
      // first point's own marker is handled by that marker's listener.
      const firstVertex = drawingVerticesRef.current[0];
      if (drawingVerticesRef.current.length >= 3 && firstVertex
        && snap.point.lat === firstVertex.lat && snap.point.lng === firstVertex.lng) {
        finishDrawRef.current(altHeld);
        return;
      }
      const ring: SnapRing | null = snap.ring;
      let added: LatLng[] = [snap.point];
      // Across shapes (spec 4.4b): when the two clicks snapped to different
      // rings, follow the shortest path through the shared-vertex network;
      // the same ring keeps the single-ring path. No path / > 3x = straight.
      if (!altHeld && prev?.snap && ring && prevVertex) {
        const arc = followBoundary(currentNetwork(), prev.snap, ring, prevVertex, snap.point);
        added = [...arc, snap.point];
      }
      drawingClicksRef.current.push({ count: added.length, snap: ring });
      setDrawingVertices((p) => [...p, ...added]);
    });
    const moveListener = map.addListener('mousemove', (e: any) => {
      pendingRaw = { lat: e.latLng.lat(), lng: e.latLng.lng() };
      if (rafId === null) rafId = window.requestAnimationFrame(updateSnapHint);
    });
    return () => {
      g.maps.event.removeListener(clickListener);
      g.maps.event.removeListener(moveListener);
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      snapHintRef.current?.setMap(null);
      snapHintRef.current = null;
    };
    // PERF: deps intentionally narrowed to [mode]. Prior deps
    // (drawingVertices + loadedShapes + polygons) caused the listeners
    // to unmount + remount on every vertex click and every zip auto-load
    // during a draw session. snapTo now reads those atoms from mirror
    // refs, so this effect only fires when the user enters / leaves
    // drawing mode.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode]);

  useEffect(() => {
    const g = (window as any).google;
    if (!mapRef.current || !g?.maps || mode !== 'drawing') {
      clearDrawPreview();
      return;
    }
    clearDrawPreview();
    if (drawingVertices.length === 0) return;

    if (drawingVertices.length >= 2) {
      drawPreviewPolyRef.current = new g.maps.Polyline({
        path: drawingVertices, map: mapRef.current, geodesic: true,
        // Not clickable: a clickable preview line swallowed clicks on itself,
        // so a click on any drawn point (the first one, to close) never
        // reached the map's click listener (Kevin review 2026-11-18).
        clickable: false,
        strokeColor: '#3bc7f4', strokeOpacity: 0.9, strokeWeight: 2,
        icons: [{ icon: { path: 'M 0,-1 0,1', strokeOpacity: 1, scale: 3 }, offset: '0', repeat: '10px' }],
      });
    }
    drawingVertices.forEach((v, i) => {
      // The first point is the close target once there is a shape to close:
      // clickable (so a click on the dot itself is not swallowed by the
      // marker) and above the snap hint, and clicking it finishes.
      const closeTarget = i === 0 && drawingVertices.length >= 3;
      const m = new g.maps.Marker({
        position: v, map: mapRef.current,
        icon: {
          path: g.maps.SymbolPath.CIRCLE, scale: 5,
          fillColor: '#3bc7f4', fillOpacity: 1, strokeColor: '#0d0c2c', strokeWeight: 2,
        },
        title: closeTarget ? 'Click to close the shape' : `Point ${i + 1}`,
        clickable: closeTarget,
        ...(closeTarget ? { cursor: 'pointer', zIndex: 1000 } : {}),
      });
      if (closeTarget) {
        m.addListener('click', (ev: any) => finishDrawRef.current(Boolean(ev?.domEvent?.altKey)));
      }
      drawPreviewMarkersRef.current.push(m);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, drawingVertices]);

  const clearDrawPreview = () => {
    drawPreviewPolyRef.current?.setMap(null);
    drawPreviewPolyRef.current = null;
    drawPreviewMarkersRef.current.forEach((m) => m.setMap(null));
    drawPreviewMarkersRef.current = [];
  };

  // Point-by-point drawing. Removed from the toolbar 2026-08-05 (George:
  // slower than the drag tools), brought back 2026-11-12 (Steve) because
  // it is the only tool that snaps to existing boundaries, and now also
  // follows them between clicks (see the click listener above). Finishing
  // lands in pending mode like every other tool, so the draft gets the
  // same Add / Cut / Clip / Split + Undo before it is named and saved.
  const startPoints = () => {
    boundaryNetRef.current.clear();
    drawingClicksRef.current = [];
    setDrawingVertices([]);
    setMode('drawing');
  };
  const cancelDraw = () => {
    drawingClicksRef.current = [];
    setDrawingVertices([]);
    setMode('view');
  };
  /** Undo one CLICK, not one vertex: a click that followed a boundary added
   *  several vertices and they go together. */
  const undoVertex = () => {
    const last = drawingClicksRef.current.pop();
    const count = last?.count ?? 1;
    setDrawingVertices((p) => p.slice(0, Math.max(0, p.length - count)));
  };
  /** Finish closes the shape. When the first and last clicks are on the
   *  same boundary the closing edge follows it (2026-11-17); `straight`
   *  (Alt held) keeps the plain chord. */
  const finishDraw = (straight = false) => {
    if (drawingVertices.length < 3) {
      toast.show('A polygon needs at least 3 points.', 'error');
      return;
    }
    // Clicking the first point again to close leaves a copy of it as the
    // last vertex; the ring closes implicitly, so drop the copy rather than
    // keep a zero-length edge (two stacked handles in edit mode).
    const a = drawingVertices[0];
    const z = drawingVertices[drawingVertices.length - 1];
    const vertices = drawingVertices.length > 3 && a.lat === z.lat && a.lng === z.lng
      ? drawingVertices.slice(0, -1)
      : drawingVertices;
    const closing = straight
      ? []
      : closingPath(currentNetwork(), vertices, drawingClicksRef.current.map((c) => c.snap));
    drawingClicksRef.current = [];
    setPendingPolygon([[...vertices, ...closing]]);
    setDrawingVertices([]);
    setMode('pending');
  };
  finishDrawRef.current = finishDraw;

  // Stage 4 - lasso mode entry/exit.
  const startLasso = () => { setDrawingVertices([]); setMode('lassoing'); };
  const cancelLasso = () => {
    clearLassoPreview();
    // If the operator was mid-Add/Cut/Keep, bounce back to edit mode
    // instead of view. Clear the pending op so it doesn't leak into a
    // subsequent fresh lasso.
    const pendingOp = pendingBooleanOpRef.current;
    pendingBooleanOpRef.current = null;
    if (pendingOp) returnToTargetMode(pendingOp.polygonId);
    else setMode('view');
  };
  const startRect = () => { setDrawingVertices([]); setMode('rectangling'); };
  const cancelRect = () => {
    clearRectPreview();
    // Same bounce-back-to-edit rule as cancelLasso: if the operator was
    // mid-Add / Cut / Clip via the Rectangle input tool, Escape should
    // land them back in edit mode - not the view mode which would drop
    // them out of the polygon they were reshaping.
    const pendingOp = pendingBooleanOpRef.current;
    pendingBooleanOpRef.current = null;
    if (pendingOp) returnToTargetMode(pendingOp.polygonId);
    else setMode('view');
  };
  const startCircle = () => { setDrawingVertices([]); setMode('circling'); };
  const cancelCircle = () => {
    clearCirclePreview();
    const pendingOp = pendingBooleanOpRef.current;
    pendingBooleanOpRef.current = null;
    if (pendingOp) returnToTargetMode(pendingOp.polygonId);
    else setMode('view');
  };

  // Stage 4 - keyboard shortcuts. Bound at window level; skips input/textarea
  // targets so search + name-input fields still get their raw keystrokes.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      const tag = t?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || t?.isContentEditable) return;
      const editingId = typeof mode === 'object' ? mode.edit : null;

      if (e.key === 'Escape') {
        if (contextMenu) { setContextMenu(null); return; }
        if (openSaveModal) { setOpenSaveModal(false); return; }
        if (mode === 'drawing') { cancelDraw(); return; }
        if (mode === 'lassoing') { cancelLasso(); return; }
        if (mode === 'rectangling') { cancelRect(); return; }
        if (mode === 'circling') { cancelCircle(); return; }
        if (mode === 'pending') { discardPending(); return; }
        if (editingId != null) { stopEdit(); return; }
        if (openCardId != null) { closeCard(); return; }
      }
      if (e.key === 'Enter' && mode === 'pending') {
        e.preventDefault();
        openSaveForPending();
        return;
      }
      if (e.key === 'Enter' && mode === 'drawing') {
        e.preventDefault();
        finishDraw(e.altKey);
        return;
      }
      if ((e.key === 'Delete' || e.key === 'Backspace') && mode === 'drawing') {
        e.preventDefault();
        undoVertex();
        return;
      }
      if (e.key === 'z' && (e.ctrlKey || e.metaKey) && mode === 'drawing') {
        e.preventDefault();
        undoVertex();
        return;
      }
      // Tool shortcuts.
      // View mode: L / R / C start a new polygon in that drawing mode.
      // Edit mode: L / R / C flip the boolean-op input shape (picker) -
      // they do NOT drop the operator into a fresh-polygon session,
      // which was the confusing pre-2026-08-06 behaviour.
      // 'P' (point-by-point polygon) was removed 2026-08-05 and brought
      // back 2026-11-12: it is the one tool that snaps to and follows
      // existing boundaries.
      if (mode === 'view') {
        if (e.key === 'l' || e.key === 'L') { e.preventDefault(); startLasso(); return; }
        if (e.key === 'r' || e.key === 'R') { e.preventDefault(); startRect(); return; }
        if (e.key === 'c' || e.key === 'C') { e.preventDefault(); startCircle(); return; }
        if (e.key === 'p' || e.key === 'P') { e.preventDefault(); startPoints(); return; }
      } else if (editingId != null) {
        if (e.key === 'l' || e.key === 'L') { e.preventDefault(); setEditShapeInput('freehand'); return; }
        if (e.key === 'r' || e.key === 'R') { e.preventDefault(); setEditShapeInput('rect'); return; }
        if (e.key === 'c' || e.key === 'C') { e.preventDefault(); setEditShapeInput('circle'); return; }
      }
      if (mode === 'view' || editingId != null) {
        if (e.key === '/') {
          e.preventDefault();
          document.querySelector<HTMLInputElement>('input[placeholder^="Type a"]')?.focus();
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, contextMenu, drawingVertices, openCardId]);

  // Pending polygon mode: renders the draft polygon on the map with
  // draggable vertex + midpoint handles so the operator can refine it
  // before saving. Same visual + edit UX as edit mode, but writes back
  // to pendingPolygon state (no server call) instead of updateShape.
  // 2026-08-06: multi-ring support so boolean-op splits (Cut / Split)
  // performed in pending mode keep every piece drawn + editable, and
  // toolbar reuses the same tools as edit mode.
  useEffect(() => {
    const g = (window as any).google;
    const map = mapRef.current;
    if (!map || !g?.maps) return;
    // Clean up prior overlays.
    pendingPolyRef.current?.setMap(null);
    pendingPolyRef.current = null;
    pendingHandlesRef.current.forEach((h) => h.setMap(null));
    pendingHandlesRef.current = [];
    pendingMidpointsRef.current.forEach((h) => h.setMap(null));
    pendingMidpointsRef.current = [];
    if (mode !== 'pending' || !pendingPolygon || pendingPolygon.length === 0) return;

    // Deep-clone rings into a mutable working set. All drag / insert /
    // delete handlers mutate workingRings then push a fresh snapshot
    // to pendingPolygon state.
    const workingRings: LatLng[][] = pendingPolygon
      .filter((r) => r.length >= 3)
      .map((r) => r.map((p) => ({ lat: p.lat, lng: p.lng })));
    if (workingRings.length === 0) return;

    const color = '#8b5cf6'; // purple to distinguish from saved polygons
    const currentPaths = (): LatLng[][] => workingRings;

    pendingPolyRef.current = new g.maps.Polygon({
      paths: currentPaths(), map, geodesic: true,
      strokeColor: color, strokeOpacity: 1, strokeWeight: 2,
      fillColor: color, fillOpacity: 0.25,
      clickable: false,
    });

    // Guard against handle-storm on a huge multi-ring shape. Same cap
    // as edit mode - drawing thousands of draggable Markers freezes
    // the browser.
    const totalVerts = workingRings.reduce((n, r) => n + r.length, 0);
    if (totalVerts > MAX_EDIT_HANDLE_VERTICES) {
      toast.show(
        `${totalVerts} vertices across ${workingRings.length} ring${workingRings.length === 1 ? '' : 's'} is too many to edit safely. Use Cut / Clip to shrink first, or discard + re-draw.`,
        'error',
      );
      return;
    }

    const commitPending = () => {
      // Push a fresh deep-clone into state so pendingPolygon.length dep
      // fires and React re-renders anything watching the ring count.
      setPendingPolygon(
        workingRings.map((r) => r.map((p) => ({ lat: p.lat, lng: p.lng }))),
      );
    };

    const renderHandles = () => {
      pendingHandlesRef.current.forEach((h) => h.setMap(null));
      pendingMidpointsRef.current.forEach((h) => h.setMap(null));
      pendingHandlesRef.current = [];
      pendingMidpointsRef.current = [];

      workingRings.forEach((ring, ri) => {
        ring.forEach((pt, vi) => {
          const handle = new g.maps.Marker({
            position: pt, map, draggable: true,
            icon: {
              path: 'M -6 -6 L 6 -6 L 6 6 L -6 6 Z',
              fillColor: color, fillOpacity: 1,
              strokeColor: '#fff', strokeWeight: 2, scale: 1,
            },
            title: workingRings.length > 1
              ? `Ring ${ri + 1} vertex ${vi + 1} - drag to move, right-click to delete`
              : `Vertex ${vi + 1} - drag to move, right-click to delete`,
            zIndex: 500,
          });
          handle.addListener('dragstart', () => {
            map.setOptions({ draggable: false, disableDoubleClickZoom: true });
            pendingMidpointsRef.current.forEach((m) => m.setMap(null));
            pendingMidpointsRef.current = [];
          });
          handle.addListener('drag', (e: any) => {
            workingRings[ri][vi] = { lat: e.latLng.lat(), lng: e.latLng.lng() };
            pendingPolyRef.current?.setPaths(currentPaths());
          });
          handle.addListener('dragend', () => {
            map.setOptions({ draggable: true, disableDoubleClickZoom: false });
            pushPendingUndoSnapshot();
            commitPending();
            renderHandles();
          });
          handle.addListener('rightclick', () => {
            if (workingRings[ri].length <= 3) {
              // Would leave THIS ring with < 3 verts. Drop the whole
              // ring if there are others; block if it's the only ring
              // (an empty pending polygon has no meaning).
              if (workingRings.length > 1) {
                pushPendingUndoSnapshot();
                workingRings.splice(ri, 1);
                pendingPolyRef.current?.setPaths(currentPaths());
                commitPending();
                renderHandles();
                return;
              }
              toast.show('A polygon must keep at least 3 vertices.', 'error');
              return;
            }
            pushPendingUndoSnapshot();
            workingRings[ri].splice(vi, 1);
            pendingPolyRef.current?.setPaths(currentPaths());
            commitPending();
            renderHandles();
          });
          pendingHandlesRef.current.push(handle);
        });
      });

      workingRings.forEach((ring, ri) => {
        ring.forEach((a, vi) => {
          const b = ring[(vi + 1) % ring.length];
          const mid = edgeMidpoint(a, b);
          const marker = new g.maps.Marker({
            position: mid, map,
            icon: {
              path: g.maps.SymbolPath.CIRCLE, scale: 6,
              fillColor: '#fff', fillOpacity: 1,
              strokeColor: color, strokeWeight: 2,
            },
            title: 'Click to insert a vertex here',
            zIndex: 400,
          });
          marker.addListener('click', () => {
            pushPendingUndoSnapshot();
            workingRings[ri].splice(vi + 1, 0, mid);
            pendingPolyRef.current?.setPaths(currentPaths());
            commitPending();
            renderHandles();
          });
          pendingMidpointsRef.current.push(marker);
        });
      });
    };

    /** Snapshot the PRE-mutation ring set onto the shared undo stack
     *  under the PENDING_ID sentinel. Callers invoke this before any
     *  destructive edit (drag / insert / delete) so Undo can walk back
     *  through the whole session. */
    const pushPendingUndoSnapshot = () => {
      pushUndoSnapshot({
        polygonId: PENDING_ID,
        rings: workingRings.map((r) => r.map((p) => ({ lat: p.lat, lng: p.lng }))),
      });
    };

    renderHandles();

    return () => {
      pendingPolyRef.current?.setMap(null);
      pendingPolyRef.current = null;
      pendingHandlesRef.current.forEach((h) => h.setMap(null));
      pendingHandlesRef.current = [];
      pendingMidpointsRef.current.forEach((h) => h.setMap(null));
      pendingMidpointsRef.current = [];
    };
    // Structural signature only: total vertex count + ring count. Drags
    // mutate vertex positions in place (workingRings) without changing
    // either, so this dep skips the effect on drag - saving handle
    // recreation churn on every dragend. Fires on insert / delete /
    // Add / Cut / Clip / Split / Undo which DO change the structure.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    mode,
    (pendingPolygon ?? []).length,
    (pendingPolygon ?? []).reduce((n, r) => n + r.length, 0),
  ]);

  // ─── Edit mode ───────────────────────────────────────────────────────
  const startEdit = (id: number) => {
    setDrawingVertices([]);
    setMode({ edit: id });
    // 2026-08-06 (George): auto-zoom the map to the polygon so the
    // operator doesn't have to hunt for it after clicking Edit shape.
    // fitBounds fires ASYNC via requestAnimationFrame so it lands
    // AFTER the edit-mode overlay renders (rings are drawn on the
    // effect fire that comes from the setMode above); without the RAF
    // the fit sometimes measured against the pre-edit polygon and
    // undershot on multi-piece shapes.
    const p = polygons.find((x) => x.polygonId === id);
    if (p) requestAnimationFrame(() => zoomToPolygon(p));
  };
  const stopEdit = () => {
    // Discard the whole undo stack when the operator exits edit mode -
    // undo is a within-session concept only.
    editUndoStackRef.current = [];
    setUndoVersion((v) => v + 1);
    setMode('view');
  };

  useEffect(() => {
    const g = (window as any).google;
    if (!mapRef.current || !g?.maps) return;
    clearEditHandles();
    if (typeof mode !== 'object') return;

    const polygon = polygons.find((p) => p.polygonId === mode.edit);
    if (!polygon) return;
    // 2026-08-06 (George): ALL rings editable. `workingRings` holds
    // every ring's mutable vertex list; handles + midpoints are
    // generated per-ring per-vertex. Each handler knows its
    // (ringIndex, vertexIndex) so drag / insert / delete mutates the
    // right ring without touching the others. commitShape(id, rings)
    // then sends the whole ring set back to the server so every piece
    // stays intact through the round-trip.
    const workingRings: LatLng[][] = pointsToLatLngRings(polygon.points)
      .filter((r) => r.length >= 3)
      .map((r) => r.map((p) => ({ lat: p.lat, lng: p.lng })));
    if (workingRings.length === 0) return;
    const color = POLYGON_PALETTE[
      polygons.findIndex((p) => p.polygonId === mode.edit) % POLYGON_PALETTE.length
    ];

    // Helper: current paths for the overlay = every ring, in order.
    const currentPaths = (): LatLng[][] => workingRings;
    // Save the working rings; if the operator cancels the City boundary
    // confirm (review C4) or the save fails, put the saved shape back on
    // screen so it matches the server. Edit mode stays open either way.
    const saveOrRevert = async () => {
      if (await commitShape(mode.edit, workingRings)) return;
      // The latest saved shape, not the `polygon` this effect run started
      // from: an earlier save in this session may have changed it (N1).
      const latest = polygonsRef.current.find((p) => p.polygonId === mode.edit) ?? polygon;
      const saved = pointsToLatLngRings(latest.points)
        .filter((r) => r.length >= 3)
        .map((r) => r.map((p) => ({ lat: p.lat, lng: p.lng })));
      workingRings.splice(0, workingRings.length, ...saved);
      editPolyRef.current?.setPaths(currentPaths());
    };

    editPolyRef.current = new g.maps.Polygon({
      paths: currentPaths(), map: mapRef.current, geodesic: true,
      strokeColor: color, strokeOpacity: 1, strokeWeight: 2,
      fillColor: color, fillOpacity: 0.3,
      clickable: false,
    });

    // Guard: drawing thousands of draggable Markers freezes the browser.
    // Sum across ALL rings against the cap so multi-piece polygons don't
    // sneak past by having each piece under-cap.
    const totalVerts = workingRings.reduce((n, r) => n + r.length, 0);
    if (totalVerts > MAX_EDIT_HANDLE_VERTICES) {
      toast.show(
        `${totalVerts} vertices across ${workingRings.length} ring${workingRings.length === 1 ? '' : 's'} is too many to edit safely. Use Cut / Clip to shrink first, or delete + re-create the polygon.`,
        'error',
      );
      return;
    }

    const renderHandles = () => {
      editHandlesRef.current.forEach((h) => h.setMap(null));
      editMidpointsRef.current.forEach((h) => h.setMap(null));
      editHandlesRef.current = [];
      editMidpointsRef.current = [];

      // Vertex handles - one per ring per vertex, keyed by (ri, vi) in
      // the closures so mutations land on the right ring.
      workingRings.forEach((ring, ri) => {
        ring.forEach((pt, vi) => {
          const handle = new g.maps.Marker({
            position: pt, map: mapRef.current, draggable: true,
            icon: {
              path: 'M -6 -6 L 6 -6 L 6 6 L -6 6 Z',
              fillColor: color, fillOpacity: 1,
              strokeColor: '#fff', strokeWeight: 2, scale: 1,
            },
            title: workingRings.length > 1
              ? `Ring ${ri + 1} vertex ${vi + 1} - drag to move, right-click to delete`
              : `Vertex ${vi + 1} - drag to move, right-click to delete`,
            zIndex: 500,
          });
          handle.addListener('dragstart', () => {
            mapRef.current.setOptions({ draggable: false, disableDoubleClickZoom: true });
            editMidpointsRef.current.forEach((m) => m.setMap(null));
            editMidpointsRef.current = [];
          });
          handle.addListener('drag', (e: any) => {
            workingRings[ri][vi] = { lat: e.latLng.lat(), lng: e.latLng.lng() };
            editPolyRef.current?.setPaths(currentPaths());
          });
          handle.addListener('dragend', async () => {
            mapRef.current.setOptions({ draggable: true, disableDoubleClickZoom: false });
            // Snap-to-boundary (custom-polygons spec 3.6). A vertex dropped
            // within SNAP_TOLERANCE_METRES of a neighbouring shape's edge
            // lands ON that edge, so adjacent shapes share a boundary instead
            // of overlapping by a metre nobody can see. The server still
            // refuses a real overlap on save; this is what stops the operator
            // creating one by hand in the first place.
            //
            // Only snaps when something is genuinely close: moving a vertex
            // the operator did not ask to move would be worse than the
            // overlap it prevents.
            // Every polygon counts, including ones the filter fades or
            // hides (spec 4.4.1).
            const neighbours = polygons
              .filter((other) => other.polygonId !== mode.edit && other.active)
              .map((other) => pointsToLatLngRings(other.points));
            const snapped = snapToNearestEdge(
              workingRings[ri][vi], neighbours, SNAP_TOLERANCE_METRES);
            if (snapped) {
              workingRings[ri][vi] = snapped;
              editPolyRef.current?.setPaths(currentPaths());
            }
            await saveOrRevert();
            renderHandles();
          });
          handle.addListener('rightclick', async () => {
            if (workingRings[ri].length <= 3) {
              // Would leave this ring with < 3 verts. If it's not the
              // only ring, drop the whole ring instead of blocking; if
              // it IS the only ring, block (a polygon needs 3 verts).
              if (workingRings.length > 1) {
                workingRings.splice(ri, 1);
                editPolyRef.current?.setPaths(currentPaths());
                await saveOrRevert();
                renderHandles();
                return;
              }
              toast.show('A polygon must keep at least 3 vertices.', 'error');
              return;
            }
            workingRings[ri].splice(vi, 1);
            editPolyRef.current?.setPaths(currentPaths());
            await saveOrRevert();
            renderHandles();
          });
          editHandlesRef.current.push(handle);
        });
      });

      // Testing hook - Playwright grabs the current handle array and
      // triggers events (dragend / rightclick) via
      // google.maps.event.trigger(handle, 'dragend'). Cheap enough at
      // runtime that we don't bother stripping in prod builds.
      (window as any).__pbEditHandles = editHandlesRef.current;
      (window as any).__pbEditMidpoints = editMidpointsRef.current;

      // Midpoint insert markers - between each consecutive vertex pair
      // in each ring. Click inserts a new vertex at the midpoint.
      workingRings.forEach((ring, ri) => {
        ring.forEach((a, vi) => {
          const b = ring[(vi + 1) % ring.length];
          const mid = edgeMidpoint(a, b);
          const marker = new g.maps.Marker({
            position: mid, map: mapRef.current,
            icon: {
              path: g.maps.SymbolPath.CIRCLE, scale: 6,
              fillColor: '#fff', fillOpacity: 1,
              strokeColor: color, strokeWeight: 2,
            },
            title: 'Click to insert a vertex here',
            zIndex: 400,
          });
          marker.addListener('click', async () => {
            workingRings[ri].splice(vi + 1, 0, mid);
            editPolyRef.current?.setPaths(currentPaths());
            await saveOrRevert();
            renderHandles();
          });
          editMidpointsRef.current.push(marker);
        });
      });
    };

    renderHandles();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    mode,
    // BUGFIX 2026-08-06 (George): re-fire the edit effect whenever the
    // polygon being edited gets a server-side shape update. Undo /
    // Add / Cut / Clip all round-trip to the server and set a fresh
    // lastModifiedUtc via bulkPolygonService.updateShape. Without this
    // dep the edit-mode effect kept the stale `working` ring + handles
    // from the initial mount, so an Undo would land on the server + in
    // React state but leave the visible edit overlay unchanged. Note:
    // vertex-drag / midpoint-insert / vertex-delete ALSO trigger this
    // via commitShape -> setPolygons; the manual renderHandles() calls
    // in those handlers become redundant but stay in place as a safety
    // net so an in-flight PUT failure still leaves handles usable.
    typeof mode === 'object'
      ? polygons.find((p) => p.polygonId === mode.edit)?.lastModifiedUtc
      : null,
  ]);

  /** Persist a full ring set for the polygon under edit. 2026-08-06:
   *  signature widened from single ring (LatLng[]) to all rings
   *  (LatLng[][]) so multi-piece polygons round-trip through vertex
   *  edits without losing pieces. Caller passes workingRings which
   *  already includes every editable ring; commitShape flattens to
   *  the PolygonPointDto structure the API expects, snapshots the
   *  prior state onto the undo stack after server-accept, and updates
   *  local polygon state from the response. */
  const commitShape = async (id: number, workingRings: LatLng[][]): Promise<boolean> => {
    // Snapshot the current state BEFORE the API round-trip so Undo can
    // revert the change (single stack entry per commit, across all
    // ops - vertex drag / midpoint insert / vertex delete / boolean).
    // Read from polygonsRef, not `polygons`: a vertex handle can call this
    // through a closure from before an earlier save (review N1).
    let current = polygonsRef.current.find((p) => p.polygonId === id);
    // A City boundary's new shape moves distance prices (review C4): ask
    // first, once per edit session (Kevin 2026-11-24): after Continue, later
    // vertex saves on the same polygon in this session do not ask again.
    // Returns false on Cancel so the caller puts the saved shape back.
    let okJustGiven = false;
    if (current && isPerimeter(current) && perimeterOkEditRef.current !== id) {
      if (!(await confirmPerimeterChange(askConfirm, PERIMETER_RESHAPE_TITLE))) return false;
      perimeterOkEditRef.current = id;
      okJustGiven = true;
      // The dialog may have been open a while: snapshot the shape as it is now.
      current = polygonsRef.current.find((p) => p.polygonId === id);
    }
    const currentRings = current ? pointsToLatLngRings(current.points) : [];
    const priorSnapshot = currentRings.length > 0
      ? { polygonId: id, rings: currentRings }
      : null;

    try {
      const points: PolygonPoint[] = [];
      workingRings.forEach((ring, ringIndex) => {
        ring.forEach((pt, orderIndex) => {
          points.push({ ringIndex, orderIndex, lat: pt.lat, lng: pt.lng });
        });
      });
      // Centroid stamped from ring 0 - accurate enough for the map
      // centre pin and matches the single-outer-ring convention.
      const centroid = polygonCentroid(workingRings[0]);
      const res = await bulkPolygonService.updateShape(id, {
        points, centroidLatitude: centroid.lat, centroidLongitude: centroid.lng,
      });
      polygonsRef.current = polygonsRef.current.map((p) =>
        p.polygonId === id ? res.response : p);
      setPolygons((prev) => prev.map((p) =>
        p.polygonId === id ? res.response : p));
      // Push the pre-op snapshot onto the undo stack only after the
      // server accepted the change - a failure below leaves the prior
      // undo state intact.
      if (priorSnapshot) {
        pushUndoSnapshot(priorSnapshot);
      }
      toast.show(`Shape saved.${derivedZipsToastTrailer(res.response)}`, 'success');
    } catch (e) {
      // The server kept the old shape: return false so the caller puts it
      // back on screen, the same as Cancel. No undo step was pushed. An OK
      // given for this save does not count once it failed, so the retry
      // asks again (Kevin 2026-11-24, review N3).
      if (okJustGiven) perimeterOkEditRef.current = null;
      toast.show((e as Error).message, 'error');
      return false;
    }
    return true;
  };

  const clearEditHandles = () => {
    editHandlesRef.current.forEach((h) => h.setMap(null));
    editHandlesRef.current = [];
    editMidpointsRef.current.forEach((h) => h.setMap(null));
    editMidpointsRef.current = [];
    editPolyRef.current?.setMap(null);
    editPolyRef.current = null;
  };

  // simplifyPolygonInPlace + the "Simplify shape" affordances removed
  // 2026-08-06 (George). The Douglas-Peucker simplification flattens
  // every ring's outer path but treats the polygon as one shape, so
  // multi-piece coverage polygons produced by Combine {N} or by a
  // Cut-that-split lost every piece beyond ring 0 whenever the operator
  // tried to simplify. Auto-simplification on ingest still runs (the
  // Combine flow caps rings to ZIP_TO_COVERAGE_MAX_VERTICES at create
  // time), so operators shouldn't need this manual button in practice.
  // If a legacy pre-cap polygon needs shrinking, delete + re-create it.

  /** Pan + fit the map to a coverage polygon's bounds. Used when the
   *  operator clicks a polygon name in the right rail, or "Zoom to fit"
   *  from the context menu. Guarded when points list is empty. */
  const zoomToPolygon = (p: BulkPolygon) => {
    const g = (window as any).google;
    if (!mapRef.current || !g?.maps || p.points.length === 0) return;
    const bounds = new g.maps.LatLngBounds();
    p.points.forEach((pt) => bounds.extend({ lat: pt.lat, lng: pt.lng }));
    mapRef.current.fitBounds(bounds);
  };

  const removePolygon = async (p: BulkPolygon) => {
    const msg = p.attachedRouteCount > 0
      ? `"${p.name}" is attached to ${p.attachedRouteCount} active route(s). Remove anyway?`
      : `Remove "${p.name}"?`;
    // A City boundary moves distance prices when it goes (review C4): one
    // dialog that says so. Other polygons keep the plain remove dialog.
    const perimeter = isPerimeter(p);
    if (!(await askConfirm({
      title: perimeter ? PERIMETER_REMOVE_TITLE : 'Remove coverage polygon',
      message: perimeter ? `${msg} ${PERIMETER_CONFIRM_TEXT}` : msg,
      confirmLabel: 'Remove',
      danger: true,
    }))) return;
    try {
      await bulkPolygonService.remove(p.polygonId);
      setPolygons((prev) => prev.filter((x) => x.polygonId !== p.polygonId));
      setSelectedPolygons((prev) => {
        const next = new Set(prev);
        next.delete(p.polygonId);
        return next;
      });
      toast.show('Coverage polygon removed.', 'success');
    } catch (e) { toast.show((e as Error).message, 'error'); }
  };

  const onPolygonCreated = (created: BulkPolygon) => {
    setPolygons((prev) => [...prev, created]);
    setPendingPolygon(null);
    setOpenSaveModal(false);
    // Clear the pending draft's undo stack - the session is over.
    editUndoStackRef.current = editUndoStackRef.current.filter(
      (s) => s.polygonId !== PENDING_ID,
    );
    setUndoVersion((v) => v + 1);
    setMode('view');
  };

  // Explicit "Finish drawing" click from pending mode -> open save modal.
  const openSaveForPending = () => {
    if (!pendingPolygon || pendingPolygon.length === 0 || pendingPolygon[0].length < 3) {
      toast.show('Nothing to finish - draw a shape first.', 'error');
      return;
    }
    setOpenSaveModal(true);
  };
  const discardPending = () => {
    setPendingPolygon(null);
    setOpenSaveModal(false);
    // Wipe pending undo entries so the next new-draft session starts clean.
    editUndoStackRef.current = editUndoStackRef.current.filter(
      (s) => s.polygonId !== PENDING_ID,
    );
    setUndoVersion((v) => v + 1);
    setMode('view');
  };

  if (!apiKey) {
    return (
      <Box h="100%" p={24}>
        <Box c="red" fz="sm">
          Google Maps API key is not set (GoogleMapsKey env var).
        </Box>
      </Box>
    );
  }

  const editingId = typeof mode === 'object' ? mode.edit : null;
  const selectedPolygonList = polygons.filter((p) => selectedPolygons.has(p.polygonId));

  return (
    <Stack gap={0} h="100%">
      <PolygonToolbar
        PENDING_ID={PENDING_ID}
        cancelCircle={cancelCircle}
        cancelDraw={cancelDraw}
        cancelLasso={cancelLasso}
        cancelRect={cancelRect}
        clearAll={clearAll}
        combineSelectedAsShape={combineSelectedAsShape}
        combining={combining}
        currentZoom={currentZoom}
        discardPending={discardPending}
        drawingVertices={drawingVertices}
        editShapeInput={editShapeInput}
        editUndoStackRef={editUndoStackRef}
        editingId={editingId}
        finishDraw={finishDraw}
        loadedShapes={loadedShapes}
        mode={mode}
        openSaveForPending={openSaveForPending}
        pendingPolygon={pendingPolygon}
        polygons={polygons}
        selected={selected}
        selectedPolygons={selectedPolygons}
        setEditShapeInput={setEditShapeInput}
        setPolygonSaveOpen={setPolygonSaveOpen}
        setZipSaveOpen={setZipSaveOpen}
        setZonesDrawerOpen={setZonesDrawerOpen}
        startBooleanOp={startBooleanOp}
        startCircle={startCircle}
        startLasso={startLasso}
        startPoints={startPoints}
        startRect={startRect}
        stopEdit={stopEdit}
        undoLastBooleanOp={undoLastBooleanOp}
        undoVersion={undoVersion}
        undoVertex={undoVertex}
        visibleCentroidCount={visibleCentroidCount}
        zipCentroidsReady={zipCentroidsReady}
        zipCentroidsRef={zipCentroidsRef}
        zipLongLower={zipLongLower}
        zipShortLower={zipShortLower}
      />

      {/* Filter bar (perimeter spec 4.4.1, Design B). Replaces the layer /
          polygon eye toggles and the Hide / Show postcode boundaries button. */}
      <PolygonFilterBar
        polygons={polygons}
        filters={filters}
        onChange={setFilters}
        matchCount={matchingPolygons.length}
        onZoomToResults={zoomToMatching}
        zipShortLower={zipShortLower}
      />

      <Group gap={0} align="stretch" wrap="nowrap" flex={1} mih={0}>
        <PolygonSidebar
        bulkAppsBusy={bulkAppsBusy}
        commitLayer={commitLayer}
        converting={converting}
        editingId={editingId}
        layerEditing={layerEditing}
        loadZip={loadZip}
        matchingIds={matchingIds}
        matchingPolygons={matchingPolygons}
        mode={mode}
        openCardId={openCardId}
        polygons={polygons}
        prefetchedZones={prefetchedZones}
        reloadPolygons={reloadPolygons}
        removePolygon={removePolygon}
        removeSelection={removeSelection}
        selected={selected}
        selectedPolygonList={selectedPolygonList}
        selectedPolygons={selectedPolygons}
        setAppOnSelected={setAppOnSelected}
        setFilters={setFilters}
        setLayerEditing={setLayerEditing}
        setOpenCardId={setOpenCardId}
        setSelectedPolygons={setSelectedPolygons}
        setZipSearch={setZipSearch}
        setZonePlaceError={setZonePlaceError}
        setZonePlacing={setZonePlacing}
        showIncludedZipsOnMap={showIncludedZipsOnMap}
        startEdit={startEdit}
        stopEdit={stopEdit}
        togglePolygonSelected={togglePolygonSelected}
        useZipAsStartingShape={useZipAsStartingShape}
        zipLongLower={zipLongLower}
        zipResults={zipResults}
        zipSearch={zipSearch}
        zipShortLower={zipShortLower}
        zonePlaceError={zonePlaceError}
        zonePlacing={zonePlacing}
        zoomToPolygon={zoomToPolygon}
      />

        <Box flex={1} pos="relative">
          <Box ref={mapContainerRef} h="100%" w="100%" />
          <PolygonMapLegend />
          {(() => {
            // Polygon card (review C6). The close effect clears openCardId
            // when the polygon goes, is filtered out, or the mode changes;
            // the guards here only cover the render before it runs.
            const p = mode === 'view' && openCardId != null && matchingIds.has(openCardId)
              ? polygons.find((x) => x.polygonId === openCardId)
              : undefined;
            if (!p) return null;
            return (
              <PolygonCard
                polygon={p}
                colour={polygonColour(p, POLYGON_PALETTE)}
                updatedText={p.lastModifiedUtc
                  ? `Updated ${formatAuditDate(p.lastModifiedUtc)}`
                  : `Created ${formatAuditDate(p.createdUtc)}`}
                updatedTitle={p.lastModifiedUtc
                  ? `Last updated by ${p.updatedBy ?? '(unknown)'}`
                  : `Created by ${p.createdBy}`}
                saving={appsSavingId === p.polygonId}
                editDisabledReason={p.points.length > MAX_EDIT_HANDLE_VERTICES
                  ? 'Too many vertices - use Cut/Add/Clip in edit mode instead' : undefined}
                onToggleApp={(app, on) => { void togglePolygonApp(p, app, on); }}
                onEditShape={() => startEdit(p.polygonId)}
                onZoom={() => zoomToPolygon(p)}
                onClose={closeCard}
              />
            );
          })()}
        </Box>
      </Group>

      {contextMenu && (
        <PolygonContextMenu
          state={contextMenu}
          onClose={() => setContextMenu(null)}
          onSelectZipShape={(s) => { toggleZip(s); setContextMenu(null); }}
          onUseZipAsStartingShape={(z) => { setContextMenu(null); void useZipAsStartingShape(z); }}
          onLoadZip={(z) => { setContextMenu(null); void loadZip(z); }}
          onZoomToShape={(s) => {
            const path = parseWktPolygon(s.wkt);
            if (!path || !mapRef.current) return;
            const g = (window as any).google;
            const b = new g.maps.LatLngBounds();
            path.forEach((p) => b.extend(p));
            mapRef.current.fitBounds(b);
            setContextMenu(null);
          }}
          onZoomToPolygon={(p) => { setContextMenu(null); zoomToPolygon(p); }}
          onEditPolygon={(p) => { setContextMenu(null); startEdit(p.polygonId); }}
          onRemovePolygon={(p) => { setContextMenu(null); void removePolygon(p); }}
          onStartLasso={() => { setContextMenu(null); startLasso(); }}
          onStartRect={() => { setContextMenu(null); startRect(); }}
          onStartCircle={() => { setContextMenu(null); startCircle(); }}
          onStartPoints={() => { setContextMenu(null); startPoints(); }}
          maxEditVertices={MAX_EDIT_HANDLE_VERTICES}
        />
      )}

      {openSaveModal && pendingPolygon && pendingPolygon.length > 0 && (
        <SaveNewPolygonModal rings={pendingPolygon}
          layers={layerNames(polygons)}
          onCancel={() => setOpenSaveModal(false)}
          onCreated={onPolygonCreated} />
      )}

      {zipSaveOpen && (
        <SaveAsRouteModal
          zipSelection={selected} polygonSelection={[]}
          onClose={() => setZipSaveOpen(false)}
          onSaved={() => {
            setZipSaveOpen(false);
            toast.show('Route saved. Manage it under Recurring Routes.', 'success');
            clearAll();
          }}
        />
      )}

      {polygonSaveOpen && (
        <SaveAsRouteModal
          zipSelection={[]} polygonSelection={selectedPolygonList}
          onClose={() => setPolygonSaveOpen(false)}
          onSaved={() => {
            setPolygonSaveOpen(false);
            toast.show('Route saved. Manage it under Recurring Routes.', 'success');
            setSelectedPolygons(new Set());
          }}
        />
      )}

      <ZonesDrawer
        open={zonesDrawerOpen}
        onClose={() => setZonesDrawerOpen(false)}
        onShowZipsOnMap={(zips, ctx) => showZipStringsOnMap(zips, ctx)}
        prefetchedDepots={prefetchedZones}
      />
    </Stack>
  );
}
