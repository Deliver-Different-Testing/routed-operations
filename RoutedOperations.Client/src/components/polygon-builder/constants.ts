
export const DAYS_OF_WEEK = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
export const POLYGON_PALETTE = ['#f2994a', '#3bc7f4', '#606db4', '#10b981', '#ef4444', '#8b5cf6', '#eab308'];
export const SNAP_PIXELS = 14;
/** Outline colour for polygons that do not match the filter (Others: Faded). */
export const FADED_STROKE = '#9ca3af';
/** Target max vertex count when converting a raw ZIP polygon to editable
 *  coverage. Real coastline ZIPs can have 1000+ vertices which freezes the
 *  browser when we render one draggable Marker per vertex + midpoint. 120
 *  keeps the shape recognisable while staying under the Google Maps handle
 *  budget. */
export const ZIP_TO_COVERAGE_MAX_VERTICES = 120;
/** Absolute cap on how many vertices we'll render draggable handles for.
 *  Above this, edit mode shows a "Simplify shape" prompt instead of handles
 *  to protect the browser. */
/** How close a dragged vertex has to come to a neighbouring polygon's edge
 *  before it snaps onto it (custom-polygons spec 3.6). 15 m is roughly a
 *  road width: close enough that the operator clearly meant to meet the
 *  boundary, far enough that an intentional small gap survives. */
export const SNAP_TOLERANCE_METRES = 15;

export const MAX_EDIT_HANDLE_VERTICES = 200;
/** Zoom threshold at which we render INDIVIDUAL zip pills. Below this,
 *  MarkerClusterer collapses them into count bubbles so the operator
 *  always sees "how many zips are here" even at continental zoom. */
export const INDIVIDUAL_PILL_MIN_ZOOM = 10;
/** Debounce for viewport marker sync on bounds_changed. Google Maps fires
 *  this event continuously during pan; 300ms feels responsive without
 *  churning marker objects. */
export const VIEWPORT_SYNC_DEBOUNCE_MS = 300;
/** Hard cap on how many centroid markers we hand to the clusterer per
 *  viewport. Guards very-low-zoom "whole tenant" views where the viewport
 *  contains 33k+ centroids - the clusterer itself is fast (supercluster
 *  spatial index) but Marker construction is not. Cluster count still
 *  reflects the ACTUAL viewport population separately. */
export const MAX_VIEWPORT_MARKERS = 2000;
/** Cap on how many postal-polygon SHAPES we auto-load into the map at
 *  once. Each WKT can be 100KB+ and rendering a Google Maps Polygon per
 *  postcode is expensive; above this cap we skip auto-load and let the
 *  operator click individual centroids instead. */
export const MAX_AUTO_SHAPES_IN_VIEWPORT = 300;
/** Batch size for the per-viewport shape fetch. Kept small enough that a
 *  single response stays under a few MB even on tenants with rich WKT. */
export const AUTO_SHAPE_FETCH_BATCH_SIZE = 50;

/** Vertex count used to approximate a drawn circle as a polygon. 32 is
 *  smooth enough to read as a circle at typical dispatch zoom levels. */
export const CIRCLE_APPROX_SIDES = 32;
