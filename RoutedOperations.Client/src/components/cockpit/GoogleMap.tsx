import { UnstyledButton, Box, Chip, Group } from '@mantine/core';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { BulkJob, Run } from '../../types';
import { Panel } from '../common/Panel';
import { Button } from '../common/Button';
import { useAuth } from '../../context/AuthContext';
import { tenantMapCentre } from '../../lib/mapDefaults';
import { routeService } from '../../services/routeService';
import type { MapContextTarget } from './MapContextMenu';
import { diffPins, pinKey, routeKey, routeStops, type Pin } from './mapPinDiff';
import { classifyStopKinds, deliveryPoint, pickupPoint, stopKindOf, type StopKind } from '../../lib/stopKind';
import {
  DOCK_FILTER_GROUPS,
  DOCK_FILTER_LABEL,
  CONFIRM_RING_LABEL,
  JOB_DOCK_STATE_LABEL,
  JOB_DOCK_STATES,
  jobDockStatusLabel,
  type DockFilterChip,
  type JobDockStatus,
} from '../../lib/jobDockState';
import { jobDockStateColors } from '../../styles/mantineTheme';
import classes from './GoogleMap.module.css';

interface Props {
  jobs: BulkJob[];
  selectedRun: Run | null;
  selectedJobId?: number | null;
  // All runs currently multi-selected in the Run List. Legacy colours pins
  // for these runs in a rotating palette (#ff9000/#00a3ff/#ffff00/#b13cff)
  // so operators can eyeball which pins belong to which run at a glance.
  multiSelectedRuns?: Run[];
  onPinClick?: (jobId: number) => void;
  onPinContextMenu?: (target: MapContextTarget) => void;
  // L2.P2.3 Legacy HereMap.tpl:177-184 addGreyClickHandler wired a plain
  // click on an UNASSIGNED (grey) pin to `addToRunFromMap(...)` - one
  // click adds the job to the currently active run. Right-click still
  // opens the full menu (multi-run picker). We call this from the marker
  // click handler ONLY when kind === 'unassigned' AND a selectedRun is
  // present. Absence of this callback preserves the pre-existing (right-
  // click-only) flow, so callers that don't wire it stay unchanged.
  onAddToRunFromMap?: (jobId: number, runId: number) => void;
  // Part 4: stop kind per job, worked out by the page from ALL loaded jobs
  // (the hub test needs the whole day, not just the filtered list). When
  // absent the map classifies the jobs it was given.
  stopKinds?: ReadonlyMap<number, StopKind>;
  // Part 5: job status per bulkJobId (lib/jobDockState.ts). When given, the
  // pin fill shows the status and the outline the run colour, and the
  // status legend + filter chips appear over the map.
  dockStates?: ReadonlyMap<number, JobDockStatus>;
  dockFilter?: ReadonlySet<DockFilterChip>;
  onDockFilterChange?: (next: Set<DockFilterChip>) => void;
}

// Legacy runList palette for multi-selected runs (HereMap.tpl line ~230).
// Exported so RunList.tsx can tint multi-selected rows with the SAME palette
// (L2.P3.1) - operators visually cross-reference selected rows to their pin
// clusters on the map. Keep this list in sync with buildPins() below.
export const MULTI_RUN_COLOURS = ['#ff9000', '#00a3ff', '#ffff00', '#b13cff', '#3cffb1', '#ff3cff'];

/**
 * Google Maps cockpit surface. Direct port of the legacy HereMap.tpl which
 * despite the filename actually ran Google Maps via the GMaps.js wrapper.
 * Pin colours + right-click actions match legacy exactly:
 *   green (#b0f26f) - route start
 *   blue  (#6fb4f0) - route end
 *   grey  (#c7c7c7) - unassigned / potential delivery
 *   orange - stops on the currently selected run
 *
 * Right-clicking a marker opens the shared MapContextMenu with:
 *   - Assigned pin: Select / Remove from run / Transfer to run
 *   - Unassigned pin: Select / Add to run
 * Legacy analogue: addClickHandler + addGreyClickHandler in HereMap.tpl.
 */
export function GoogleMap({
  jobs, selectedRun, selectedJobId, multiSelectedRuns, onPinClick, onPinContextMenu, onAddToRunFromMap, stopKinds,
  dockStates, dockFilter, onDockFilterChange,
}: Props) {
  const user = useAuth();
  const mapContainerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<any>(null);
  // The markers on the map by pinKey (bulkJobId, plus ":P" for a pickup
  // end, so a "both" job has two), and the pin each one shows. #1018 C3:
  // a change adds, removes or updates only the markers whose pin changed.
  // Also lets `highlightPin`-style bouncing (fired when the operator clicks a
  // job in a list) find the marker in O(1).
  const markersByJobIdRef = useRef<Map<string, any>>(new Map());
  const pinsByJobIdRef = useRef<Map<string, Pin>>(new Map());
  // Multiple polylines when the route was chunked into 23-stop Google
  // Directions batches (P1.12, legacy drawDirectionsMoreThan23Waypoints).
  // Kept as an array so we tear all of them down on the next render.
  const polylinesRef = useRef<any[]>([]);
  const infoWindowRef = useRef<any>(null);
  // Latest request token so an in-flight Directions call for a stale run
  // gets discarded when the operator moves to another run mid-fetch.
  const directionsTokenRef = useRef<number>(0);
  const [ready, setReady] = useState(false);
  // Legacy Auto Zoom control: when true (default) the map re-fits its bounds
  // to the current pin cluster on every render. Operators sometimes want the
  // map to hold its position (zoomed out review of the whole day), so this
  // toggle sits top-left of the map surface.
  const [autoZoom, setAutoZoom] = useState(true);
  // P2.1 Map-background context menu. Legacy HereMap.tpl:61-70 opened a small
  // one-item menu ("Centre here") on right-click of the map itself (as opposed
  // to a marker). We stash the click coordinates + latLng here and render a
  // tiny fixed-position popup below.
  const [mapMenu, setMapMenu] = useState<{ clientX: number; clientY: number; lat: number; lng: number } | null>(null);

  // #1018. CockpitPage re-renders on every state change and passes fresh
  // arrays and callbacks each time, which used to clear and rebuild every
  // marker and POST a new route polyline. The marker effect now runs only
  // when the pins themselves change. The click handlers read the run and
  // callbacks from this ref, so they still act on the latest render.
  const latestRef = useRef({ selectedRun, onPinClick, onPinContextMenu, onAddToRunFromMap });
  latestRef.current = { selectedRun, onPinClick, onPinContextMenu, onAddToRunFromMap };
  const pins = useMemo(
    () => buildPins(jobs, selectedRun, multiSelectedRuns ?? [], stopKinds ?? classifyStopKinds(jobs), dockStates),
    [jobs, selectedRun, multiSelectedRuns, stopKinds, dockStates]
  );
  const pinsKey = `${selectedRun?.id ?? ''}|${JSON.stringify(pins)}`;
  const lineKey = routeKey(pins);

  const apiKey = user.googleMapsKey;
  const google = typeof window !== 'undefined' ? (window as any).google : undefined;

  // Poll for the async-loaded SDK. Legacy layout also races the load, so we
  // recheck every 200ms until google.maps shows up (or 20s times out).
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

  // Init the Google Map once the SDK is ready.
  useEffect(() => {
    if (!ready || !mapContainerRef.current || mapRef.current) return;
    const g = (window as any).google;
    if (!g?.maps) return;

    const map = new g.maps.Map(mapContainerRef.current, {
      // Tenant-aware fallback; setMapBounds below jumps to the real cluster
      // once markers land. Auckland on NZ, San Francisco on US.
      center: tenantMapCentre(user.isUsTenant),
      zoom: 4,
      mapTypeId: g.maps.MapTypeId.ROADMAP,
      gestureHandling: 'greedy',
      styles: [
        { featureType: 'poi', elementType: 'labels', stylers: [{ visibility: 'off' }] },
        { featureType: 'transit.station', elementType: 'labels', stylers: [{ visibility: 'off' }] },
      ],
      // Suppress the browser's native menu on right-click of the map itself
      // so the marker's own right-click context menu is the only surface the
      // operator sees.
      disableDefaultUI: false,
      // Map/Satellite top-right, beside the fullscreen button (Google lays out
      // controls sharing a position side by side), so its hover submenus and
      // narrow-map dropdown never open under the dock filter at top-left.
      // `?.`: the Playwright Google fakes have no ControlPosition.
      mapTypeControlOptions: { position: g.maps.ControlPosition?.TOP_RIGHT },
      clickableIcons: false,
    });
    mapRef.current = map;
    infoWindowRef.current = new g.maps.InfoWindow();

    // P2.1 Legacy "Centre here" (HereMap.tpl:61-70). Right-click on the map
    // background opens a mini one-item menu; picking it re-centres. We prefer
    // a menu over a direct setCenter so accidental right-clicks don't teleport
    // the map away from the operator's current view, matching the legacy UX.
    map.addListener('rightclick', (e: any) => {
      const dom = e?.domEvent as MouseEvent | undefined;
      if (!e?.latLng) return;
      setMapMenu({
        clientX: dom?.clientX ?? 0,
        clientY: dom?.clientY ?? 0,
        lat: e.latLng.lat(),
        lng: e.latLng.lng(),
      });
    });

    return () => {
      markersByJobIdRef.current.forEach((m) => m.setMap(null));
      markersByJobIdRef.current.clear();
      pinsByJobIdRef.current.clear();
      polylinesRef.current.forEach((p) => p.setMap(null));
      polylinesRef.current = [];
      mapRef.current = null;
    };
  }, [ready]);

  // Sync the markers with the pins (see pinsKey above). #1018 C3: only the
  // markers whose pin changed are touched, so a background reload that brings
  // back the same pins as new objects leaves the map alone.
  useEffect(() => {
    if (!mapRef.current) return;
    const g = (window as any).google;
    if (!g?.maps) return;

    const markers = markersByJobIdRef.current;
    const shown = pinsByJobIdRef.current;
    const { add, remove, update } = diffPins(shown, pins);

    remove.forEach((key) => {
      markers.get(key)?.setMap(null);
      markers.delete(key);
      shown.delete(key);
    });

    update.forEach((p) => {
      const marker = markers.get(pinKey(p));
      marker.setPosition({ lat: p.lat, lng: p.lng });
      marker.setIcon(makeIcon(g, p));
      marker.setTitle(p.label);
      shown.set(pinKey(p), p);
    });

    add.forEach((p) => {
      const id = p.bulkJobId;
      const key = pinKey(p);
      const marker = new g.maps.Marker({
        position: { lat: p.lat, lng: p.lng },
        map: mapRef.current,
        icon: makeIcon(g, p),
        // Sequence number is baked directly into makeIcon's SVG so it
        // bounces together with the pin during `highlightPin` animation
        // (Google's Marker.label is a separate DOM element that stays
        // stationary during BOUNCE with path-based Symbol icons).
        title: p.label,
      });

      // The handlers outlive this pin (an update keeps the marker), so they
      // read the pin the marker shows now.
      marker.addListener('click', () => {
        const cur = pinsByJobIdRef.current.get(key);
        if (!cur) return;
        // L2.P2.3 Legacy grey-pin one-click add. When the operator has
        // a run selected AND the pin is unassigned (grey) AND the run is
        // still editable (not locked, not the Void Jobs run), fire the
        // add directly instead of the standard select. The context menu
        // is still available on right-click for multi-run picking.
        const { selectedRun: run, onAddToRunFromMap, onPinClick } = latestRef.current;
        if (
          cur.kind === 'unassigned'
          && onAddToRunFromMap
          && run
          && !run.isVoidRun
          && (run.status ?? 0) === 0
        ) {
          onAddToRunFromMap(id, run.id);
          return;
        }
        if (onPinClick) onPinClick(id);
        // Legacy bounce animation on select (HereMap.tpl:522-525 sets
        // Animation.BOUNCE for 1000ms).
        try {
          marker.setAnimation(g.maps.Animation.BOUNCE);
          setTimeout(() => marker.setAnimation(null), 1000);
        } catch { /* older SDK - non-fatal */ }
      });

      // Legacy right-click behaviour: fire the shared context menu at the
      // mouse pointer. The browser MouseEvent is in domEvent for Google.
      marker.addListener('rightclick', (e: any) => {
        const cur = pinsByJobIdRef.current.get(key);
        const { onPinContextMenu } = latestRef.current;
        if (!cur || !onPinContextMenu) return;
        const dom = e?.domEvent as MouseEvent | undefined;
        onPinContextMenu({
          bulkJobId: id,
          jobNumber: cur.jobNumber,
          kind: cur.kind === 'pickup' || cur.side === 'pickup' ? 'pickup' : 'delivery',
          runId: cur.runId,
          clientX: dom?.clientX ?? 0,
          clientY: dom?.clientY ?? 0,
        });
      });

      // One marker per pin: a "both" job has a pickup and a delivery marker.
      markers.set(key, marker);
      shown.set(key, p);
    });

    // Fit bounds to the plotted pins so the operator lands on the actual area
    // instead of the San Francisco fallback. Skipped when the operator has
    // toggled auto-zoom off, matching legacy HereMap.tpl:634-636.
    if (autoZoom && pins.length > 0) {
      const bounds = new g.maps.LatLngBounds();
      pins.forEach((p) => bounds.extend({ lat: p.lat, lng: p.lng }));
      if (!bounds.isEmpty()) mapRef.current.fitBounds(bounds);
    }
    // pins is read through pinsKey, which changes exactly when the pins (or
    // the selected run) do; the handlers are read through latestRef.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, pinsKey, autoZoom]);

  // Route line through the selected run's stops.
  //
  // P1.12: legacy HereMap.tpl:908-1066 (drawDirectionsMoreThan23Waypoints)
  // chunked the run into 23-waypoint slices for Google Directions; HERE now
  // takes the whole run in one request (see drawRunPolyline). #1018 C3: the
  // line is redrawn (and HERE asked again) only when lineKey changes, that is
  // when the run's stops, their order or their positions change, not on every
  // background reload. Start + end pins are included so the line covers the
  // first and last legs too.
  useEffect(() => {
    if (!mapRef.current) return;
    const g = (window as any).google;
    if (!g?.maps) return;

    // Clear the previous line. Bump the token so an in-flight fetch for the
    // previous route resolves into a no-op.
    polylinesRef.current.forEach((p) => p.setMap(null));
    polylinesRef.current = [];
    directionsTokenRef.current += 1;
    if (!lineKey) return;
    drawRunPolyline(g, mapRef.current, routeStops(pins), polylinesRef, directionsTokenRef.current, directionsTokenRef);
    // pins is read through lineKey, which changes exactly when the stops do.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, lineKey]);

  // P2.1 close-the-map-menu wiring. Mirrors MapContextMenu's Escape + outside-
  // click pattern. Deliberately NOT listening for contextmenu (a second right-
  // click just replaces the menu target via the rightclick handler above).
  useEffect(() => {
    if (!mapMenu) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setMapMenu(null); };
    const onClick = () => setMapMenu(null);
    document.addEventListener('keydown', onKey);
    document.addEventListener('click', onClick);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('click', onClick);
    };
  }, [mapMenu]);

  // highlightPin(job) equivalent: whenever the operator selects a job (from
  // the Jobs list, the Run Builder pane, the group list, wherever) look up
  // the corresponding marker and bounce it for ~1s. Legacy analogue:
  // homeControl.js selectJob(...) -> highlightPin(currentJob) which finds the
  // marker by lat/lng match and calls setAnimation(BOUNCE). Same effect here
  // but O(1) via the bulkJobId map instead of coord matching.
  useEffect(() => {
    if (selectedJobId == null) return;
    const g = (window as any).google;
    if (!g?.maps) return;
    // Bounce the delivery pin, or the pickup pin for a pickup-only stop.
    const marker = markersByJobIdRef.current.get(String(selectedJobId))
      ?? markersByJobIdRef.current.get(`${selectedJobId}:P`);
    if (!marker) return;
    try {
      marker.setAnimation(g.maps.Animation.BOUNCE);
      const timer = setTimeout(() => marker.setAnimation(null), 1400);
      return () => {
        clearTimeout(timer);
        marker.setAnimation(null);
      };
    } catch { /* older SDK - non-fatal */ }
  }, [selectedJobId]);

  if (!apiKey || !ready) {
    const reason = !apiKey
      ? 'Google Maps API key is not set (GoogleMapsKey env var).'
      : 'Google Maps SDK still loading...';
    return (
      <Panel title="Map">
        <Box h="100%" w="100%" display="grid" className={classes.c1}>
          <Box ta="center" className={classes.c2}>
            <Box fz="sm">Map unavailable</Box>
            <Box mt={8} fz="xs">{reason}</Box>
            <Box mt={8} fz="xs">
              {selectedRun ? `Would render run "${selectedRun.name}"` : `${jobs.length} jobs to plot`}
            </Box>
          </Box>
        </Box>
      </Panel>
    );
  }

  return (
    <Panel
      title={selectedRun ? `Map - Run: ${selectedRun.name}` : `Map - ${jobs.length} jobs`}
      actions={
        <Button
          variant="neutral"
          size="sm"
          active={autoZoom}
          onClick={() => setAutoZoom((v) => !v)}
          title={autoZoom
            ? 'Auto zoom is on - map re-fits to the pin cluster on every update. Click to disable.'
            : 'Auto zoom is off - map holds its position. Click to enable.'}
        >
          Auto Zoom: {autoZoom ? 'On' : 'Off'}
        </Button>
      }
    >
      <Box pos="relative" h="100%" w="100%">
        <Box ref={mapContainerRef} h="100%" w="100%" />
        <PinLegend withDockStates={dockStates != null} />
        {dockStates && onDockFilterChange && (
          <DockFilterChips active={dockFilter ?? new Set()} onChange={onDockFilterChange} />
        )}
      </Box>
      {mapMenu && (
        <ul
          className={classes.c3}
          style={{ top: mapMenu.clientY, left: mapMenu.clientX }}
          onClick={(e) => e.stopPropagation()}
          onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); }}
        >
          <li className={classes.c4}>
            {mapMenu.lat.toFixed(5)}, {mapMenu.lng.toFixed(5)}
          </li>
          <li>
            <UnstyledButton
              type="button"
              onClick={() => {
                const g = (window as any).google;
                if (g?.maps && mapRef.current) {
                  mapRef.current.setCenter({ lat: mapMenu.lat, lng: mapMenu.lng });
                }
                setMapMenu(null);
              }}
              w="100%" ta="left" px="sm" py={6} className={classes.c5}
            >
              Centre here
            </UnstyledButton>
          </li>
        </ul>
      )}
    </Panel>
  );
}

// Part 4 R2: pin legend. Same colours as makeIcon below; pickup blue is
// Route Viewer's pickup colour (RvMapBox) so dispatchers learn one legend.
const LEGEND: ReadonlyArray<{ label: string; fill: string; glyph?: string }> = [
  { label: 'Unassigned', fill: '#c7c7c7' },
  { label: 'Selected run', fill: '#F2994A' },
  { label: 'Run start', fill: '#b0f26f' },
  { label: 'Run end', fill: '#6fb4f0' },
  { label: 'Delivery (other run)', fill: '#EF4444' },
  { label: 'Pickup', fill: '#43C7F4', glyph: 'P' },
];

// Part 5 R1: status legend. Fill = status, outline = the run colours above.
function PinLegend({ withDockStates }: { withDockStates: boolean }) {
  if (withDockStates) {
    return (
      <Box className={classes.legend} aria-label="Map legend" role="group">
        {JOB_DOCK_STATES.map((s) => (
          <Box key={s} className={classes.legendRow}>
            <Box
              component="span"
              className={classes.legendSwatch}
              style={{ backgroundColor: jobDockStateColors[s].fill, color: jobDockStateColors[s].text }}
            >
              {s === 'onHold' ? 'H' : null}
            </Box>
            {JOB_DOCK_STATE_LABEL[s]}
          </Box>
        ))}
        <Box className={classes.legendRow}>
          <Box
            component="span"
            className={classes.legendSwatch}
            style={{ backgroundColor: jobDockStateColors.pickup.fill, color: jobDockStateColors.pickup.text }}
          >
            P
          </Box>
          Pickup (ring = status)
        </Box>
        <Box className={classes.legendRow}>
          <Box
            component="span"
            className={classes.legendSwatchRing}
            style={{ borderColor: jobDockStateColors.confirmedToday.fill, backgroundColor: jobDockStateColors.notDocked.fill }}
          />
          Inner ring = {CONFIRM_RING_LABEL.confirmedToday}, not yet on dock
        </Box>
        <Box className={classes.legendRow}>
          <Box component="span" className={classes.legendSwatchRing} style={{ borderColor: '#F2994A' }} />
          Outline = run colour
        </Box>
      </Box>
    );
  }
  return (
    <Box className={classes.legend} aria-label="Map legend" role="group">
      {LEGEND.map((e) => (
        <Box key={e.label} className={classes.legendRow}>
          <Box component="span" className={classes.legendSwatch} style={{ backgroundColor: e.fill }}>
            {e.glyph}
          </Box>
          {e.label}
        </Box>
      ))}
      <Box className={classes.legendRow}>
        <Box component="span" className={classes.legendSwatch} style={{ backgroundColor: '#c7c7c7' }}>P</Box>
        Unassigned pickup
      </Box>
    </Box>
  );
}

/**
 * Part 5 filter chips (DESIGN 4.2): OR within a group, AND across groups
 * (lib/jobDockState.ts matchesDockFilter). The page owns the set so the jobs
 * list and the map filter together. Collapsed behind a "Status filter (n)"
 * toggle by default, and when expanded the chips wrap under the button inside
 * the CSS max-width, so they never cover Google's Map/Satellite control.
 */
export function DockFilterChips({
  active, onChange,
}: { active: ReadonlySet<DockFilterChip>; onChange: (next: Set<DockFilterChip>) => void }) {
  const [open, setOpen] = useState(false);
  const toggle = (chip: DockFilterChip) => {
    const next = new Set(active);
    if (next.has(chip)) next.delete(chip);
    else next.add(chip);
    onChange(next);
  };
  return (
    <Group className={classes.dockFilter} gap={4} wrap="wrap" align="flex-start">
      <Button
        variant="neutral"
        size="sm"
        active={active.size > 0}
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        Status filter{active.size > 0 ? ` (${active.size})` : ''}
      </Button>
      {open && (
        <Group gap={4} wrap="wrap" w="100%" role="group" aria-label="Job status filter">
          {DOCK_FILTER_GROUPS.flat().map((chip) => (
            <Chip key={chip} size="xs" checked={active.has(chip)} onChange={() => toggle(chip)}>
              {DOCK_FILTER_LABEL[chip]}
            </Chip>
          ))}
        </Group>
      )}
    </Group>
  );
}

/**
 * Polyline drawer backed by HERE Routing v8 (via /api/routes/polyline).
 *
 * Previously used google.maps.DirectionsService with a 23-waypoint chunking
 * dance to work around Google's 25-waypoint cap. HERE v8 accepts 90+
 * waypoints per request and the chunking now lives server-side, so the
 * frontend collapses to a single fetch.
 *
 * Behaviour preserved from the Google-based version:
 *   - Straight-line placeholder rendered immediately so the map doesn't
 *     flash empty during the (few hundred ms) fetch.
 *   - Stale-token check so a mid-fetch run switch discards the reply
 *     rather than drawing over the new selection.
 *   - On any failure (network, empty response) the placeholder stays and
 *     the operator gets straight-line segments - "any line is better than
 *     no line" matches the legacy fallback.
 */
function drawRunPolyline(
  g: any,
  map: any,
  seqPins: Pin[],
  polylinesRef: React.MutableRefObject<any[]>,
  ownToken: number,
  currentTokenRef: React.MutableRefObject<number>
) {
  // Placeholder straight line - kept visible until (or unless) HERE responds.
  const placeholder = new g.maps.Polyline({
    path: seqPins.map((p) => ({ lat: p.lat, lng: p.lng })),
    geodesic: true,
    strokeColor: '#606DB4',
    strokeOpacity: 0.35,
    strokeWeight: 2,
    map,
  });
  polylinesRef.current.push(placeholder);

  const stops = seqPins.map((p) => ({
    name: p.jobNumber ?? `stop-${p.bulkJobId}`,
    lat: p.lat,
    lng: p.lng,
  }));

  routeService.polyline(stops)
    .then((res) => {
      // Stale request check - discard if the operator has moved on.
      if (currentTokenRef.current !== ownToken) return;
      const points = res?.points ?? [];
      if (points.length < 2) return; // keep the placeholder
      const line = new g.maps.Polyline({
        path: points.map((pt) => ({ lat: pt.lat, lng: pt.lng })),
        geodesic: true,
        strokeColor: '#606DB4',
        strokeOpacity: 0.9,
        strokeWeight: 3,
        map,
      });
      placeholder.setMap(null);
      const idx = polylinesRef.current.indexOf(placeholder);
      if (idx >= 0) polylinesRef.current.splice(idx, 1);
      polylinesRef.current.push(line);
    })
    .catch(() => {
      // Silent - the placeholder straight-line stays visible on failure.
    });
}

/**
 * Part 4: each job plots at its stop (lib/stopKind.ts):
 *   delivery - one pin at the delivery address (today's pin);
 *   pickup   - one pin at the PICKUP address with a "P" (an EFW return shows
 *              at the customer's home, not stacked on the depot; a pickup-only
 *              row with no delivery coordinates is no longer dropped);
 *   both     - the delivery pin plus a blue "P" pin at the pickup address.
 * Colour still comes from the run state; a pickup assigned to another run is
 * blue (Route Viewer's pickup colour) instead of the red delivery pin.
 */
export function buildPins(
  jobs: BulkJob[],
  selectedRun: Run | null,
  multiSelectedRuns: Run[],
  stopKinds?: ReadonlyMap<number, StopKind>,
  dockStates?: ReadonlyMap<number, JobDockStatus>,
): Pin[] {
  const out: Pin[] = [];
  const inRun = selectedRun ? new Set(selectedRun.jobs.map((j) => j.bulkJobId)) : null;
  const sequenceByJobId = new Map<number, number>();
  if (selectedRun) {
    selectedRun.jobs.forEach((rj, idx) => {
      sequenceByJobId.set(rj.bulkJobId, rj.builderIndex ?? idx + 1);
    });
  }

  // Build a lookup from bulkJobId -> multi-run colour so any pin whose owner
  // run is multi-selected gets tinted. Skip the currently-selected run so its
  // sequence colouring wins.
  const multiRunColourByJobId = new Map<number, string>();
  multiSelectedRuns.forEach((run, idx) => {
    if (selectedRun && run.id === selectedRun.id) return;
    const colour = MULTI_RUN_COLOURS[idx % MULTI_RUN_COLOURS.length];
    run.jobs.forEach((rj) => multiRunColourByJobId.set(rj.bulkJobId, colour));
  });

  jobs.forEach((j) => {
    const label = j.jobNumber ?? String(j.bulkJobId);
    const stopKind = stopKindOf(j, stopKinds);
    const drop = deliveryPoint(j);
    const pick = stopKind === 'delivery' ? null : pickupPoint(j);
    if (stopKind === 'pickup' ? pick == null : drop == null) return;

    // Legacy colour rules (see HereMap.tpl createPin() + drawDirections):
    //   in the selected run           -> orange stop marker w/ sequence label
    //   in another multi-selected run -> palette-tinted marker (see MULTI_RUN_COLOURS)
    //   assigned to a *different* run -> plain delivery pin
    //   unassigned to any run         -> grey (matches legacy potentialJobs)
    let kind: Pin['kind'];
    let colour: string | undefined;
    if (inRun && inRun.has(j.bulkJobId)) {
      kind = 'sequenced';
    } else if (multiRunColourByJobId.has(j.bulkJobId)) {
      kind = 'multiRun';
      colour = multiRunColourByJobId.get(j.bulkJobId);
    } else if (j.bulkRunId != null) {
      kind = 'delivery';
    } else {
      kind = 'unassigned';
    }

    const seqLabel = kind === 'sequenced' ? 'Stop ' + sequenceByJobId.get(j.bulkJobId) + ' - ' : '';
    // Part 5: status fill. Undefined keeps the Part 4 look (no states given).
    const status = dockStates?.get(j.bulkJobId);
    const stateLabel = status ? ` (${jobDockStatusLabel(status)})` : '';
    const stateProps: Pick<Pin, 'state' | 'confirmRing'> = status
      ? { state: status.state, ...(status.confirmRing ? { confirmRing: status.confirmRing } : {}) }
      : {};

    if (stopKind === 'pickup') {
      // The pickup IS the stop: it carries the run state (sequence, grey,
      // multi-run tint); only "assigned to another run" turns blue.
      out.push({
        lat: pick!.lat, lng: pick!.lng,
        label: `${seqLabel}Pickup - ${label}${stateLabel}`,
        kind: kind === 'delivery' ? 'pickup' : kind,
        sequence: kind === 'sequenced' ? sequenceByJobId.get(j.bulkJobId) : undefined,
        bulkJobId: j.bulkJobId,
        jobNumber: j.jobNumber,
        runId: j.bulkRunId,
        colour,
        side: 'pickup',
        ...stateProps,
      });
      return;
    }

    out.push({
      lat: drop!.lat, lng: drop!.lng,
      label: `${seqLabel}${label}${stateLabel}`,
      kind,
      sequence: kind === 'sequenced' ? sequenceByJobId.get(j.bulkJobId) : undefined,
      bulkJobId: j.bulkJobId,
      jobNumber: j.jobNumber,
      runId: j.bulkRunId,
      colour,
      ...stateProps,
    });

    // "both": the pickup half. Not a sequenced stop of its own (a run stores
    // one order per job), so it stays out of the route line; grey while
    // unassigned, tinted with a multi-selected run, blue otherwise.
    if (stopKind === 'both' && pick) {
      out.push({
        lat: pick.lat, lng: pick.lng,
        label: `Pickup - ${label}${stateLabel}`,
        kind: kind === 'unassigned' || kind === 'multiRun' ? kind : 'pickup',
        bulkJobId: j.bulkJobId,
        jobNumber: j.jobNumber,
        runId: j.bulkRunId,
        colour,
        side: 'pickup',
        ...stateProps,
      });
    }
  });

  // Legacy also puts a green start pin at the first stop and a blue end pin
  // at the last stop of the selected run. Replay that when a run is selected
  // and has 2+ sequenced pins.
  if (selectedRun && inRun) {
    const seq = out
      .filter((p) => p.kind === 'sequenced')
      .sort((a, b) => (a.sequence ?? 0) - (b.sequence ?? 0));
    if (seq.length > 0) {
      seq[0].kind = 'start';
      if (seq.length > 1) seq[seq.length - 1].kind = 'end';
    }
  }
  return out;
}

/**
 * Legacy createPin() shape - a raindrop-style icon Google Maps renders from
 * an inline SVG data URI. Colours per legacy: green start, blue end, grey
 * unassigned, orange run-stop, red delivery (fallback).
 *
 * The sequence number is baked into the SVG itself (as a <text> element)
 * rather than passed via the Marker.label prop. Reason: Google's bounce
 * animation only animates the icon element; when the label is a separate
 * DOM element (path-based Symbol icons + Marker.label), the number stays
 * stationary while the pin bounces - operators see the label desynced.
 * URL-based icons with embedded text bounce as a single unit.
 */
function makeIcon(g: any, p: Pin) {
  if (p.state) return makeStateIcon(g, p);
  const fill = p.kind === 'multiRun' && p.colour ? p.colour
    : p.kind === 'start' ? '#b0f26f'
    : p.kind === 'end' ? '#6fb4f0'
    : p.kind === 'sequenced' ? '#F2994A'
    : p.kind === 'unassigned' ? '#c7c7c7'
    : p.kind === 'completed' ? '#c7c7c7'   // Route Viewer P8: finished job (muted)
    : p.kind === 'voided' ? '#eab308'      // Route Viewer P8: voided job (yellow)
    : p.kind === 'pickup' ? '#43C7F4'
    : '#EF4444';
  const seqText = (p.kind === 'sequenced' || p.kind === 'start' || p.kind === 'end') && p.sequence != null
    ? String(p.sequence)
    : '';
  // Part 4: pickup pins carry a "P" (before the stop number when sequenced),
  // so an unassigned grey pickup is still told apart from a delivery.
  const text = p.side === 'pickup' ? 'P' + seqText : seqText;
  const fontSize = text.length <= 2 ? 12 : text.length === 3 ? 10 : 8;
  // Path y-range: 0 (tip, bottom) up to -44 (top of ball), with a radius-11
  // circle centered at (0, -33). Add a little padding on top so the stroke
  // isn't clipped: viewBox spans y = -46..0 (height 46), x = -12..+12 (width
  // 24). Anchor in the returned Point() below is in image pixel coordinates
  // (top-left origin), so (12, 46) is bottom-center - the raindrop tip.
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="46" viewBox="-12 -46 24 46">`
    + `<path d="M 0,0 C -2.2,-22 -11,-24.2 -11,-33 A 11,11 0 1,1 11,-33 C 11,-24.2 2.2,-22 0,0 z" `
    + `fill="${fill}" stroke="#14152D" stroke-width="1.5"/>`
    + (text
        ? `<text x="0" y="-29" font-size="${fontSize}" font-weight="700" text-anchor="middle" `
          + `fill="#14152D" font-family="system-ui,-apple-system,Segoe UI,Roboto,sans-serif">`
          + `${text}</text>`
        : '')
    + `</svg>`;
  return {
    url: 'data:image/svg+xml;charset=UTF-8,' + encodeURIComponent(svg),
    size: new g.maps.Size(24, 46),
    scaledSize: new g.maps.Size(24, 46),
    anchor: new g.maps.Point(12, 46),
  };
}

/** Run colour shown as the pin outline when the fill carries the job status. */
export function runOutline(p: Pin): { colour: string; width: number } {
  if (p.kind === 'multiRun' && p.colour) return { colour: p.colour, width: 3 };
  if (p.kind === 'start') return { colour: '#5FAF1F', width: 3 };
  if (p.kind === 'end') return { colour: '#2B7FD0', width: 3 };
  if (p.kind === 'sequenced') return { colour: '#F2994A', width: 3 };
  if (p.kind === 'pickup' || p.kind === 'delivery') return { colour: '#EF4444', width: 3 };
  return { colour: '#14152D', width: 1.5 }; // unassigned: thin dark edge, as today
}

/**
 * Part 5 pin: fill = job status, outline = run colour, sequence number kept
 * (spec test 23). On hold adds an "H". A pickup keeps its blue fill with "P"
 * and shows the status as an inner ring. Two px wider than the Part 4 pin so
 * the thicker outline is not clipped.
 */
function makeStateIcon(g: any, p: Pin) {
  const state = p.state!;
  const isPickup = p.side === 'pickup';
  const palette = isPickup ? jobDockStateColors.pickup : jobDockStateColors[state];
  const outline = runOutline(p);
  const seqText = (p.kind === 'sequenced' || p.kind === 'start' || p.kind === 'end') && p.sequence != null
    ? String(p.sequence)
    : '';
  const text = (isPickup ? 'P' : state === 'onHold' ? 'H' : '') + seqText;
  const fontSize = text.length <= 2 ? 12 : text.length === 3 ? 10 : 8;
  // Pickup: the ring is the status (the fill is pickup blue). Other pins: the
  // ring is "confirmed but not fully on dock" (Part 5 R1), in the confirmed
  // colour. A pickup that is also confirmed-not-docked shows the status ring
  // only; the tooltip label still says confirmed.
  const ringColour = isPickup
    ? jobDockStateColors[state].fill
    : p.confirmRing ? jobDockStateColors[p.confirmRing].fill : null;
  const ring = ringColour
    ? `<circle cx="0" cy="-33" r="8.5" fill="none" stroke="${ringColour}" stroke-width="3"/>`
    : '';
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="26" height="48" viewBox="-13 -47 26 48">`
    + `<path d="M 0,0 C -2.2,-22 -11,-24.2 -11,-33 A 11,11 0 1,1 11,-33 C 11,-24.2 2.2,-22 0,0 z" `
    + `fill="${palette.fill}" stroke="${outline.colour}" stroke-width="${outline.width}"/>`
    + ring
    + (text
        ? `<text x="0" y="-29" font-size="${fontSize}" font-weight="700" text-anchor="middle" `
          + `fill="${palette.text}" font-family="system-ui,-apple-system,Segoe UI,Roboto,sans-serif">`
          + `${text}</text>`
        : '')
    + `</svg>`;
  return {
    url: 'data:image/svg+xml;charset=UTF-8,' + encodeURIComponent(svg),
    size: new g.maps.Size(26, 48),
    scaledSize: new g.maps.Size(26, 48),
    anchor: new g.maps.Point(13, 47),
  };
}
