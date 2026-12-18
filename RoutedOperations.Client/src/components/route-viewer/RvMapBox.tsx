import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { LoadingState } from '../common/LoadingState';
import { Checkbox, Group, Box, Text } from '@mantine/core';
import { useQuery } from '@tanstack/react-query';
import { useAuth } from '../../context/AuthContext';
import { tenantMapCentre } from '../../lib/mapDefaults';
import { decideRvMapView } from '../../lib/rvMapView';
import { flagLayerCouriers, mapPollInterval, runDriverMarker } from '../../lib/runDriverMarker';
import { classifyStopKind, findHubs, type StopKindJobShape } from '../../lib/stopKind';
import { routeViewerService, type BulkJob } from '../../services/routeViewerService';
import { Button } from '../common/Button';
import { RvBox } from './RvBox';
import classes from './RvMapBox.module.css';

// Route Viewer map surface (master Section 7.12). Renders pins for:
//   - the currently drilled run (delivery pins in green, pickup blue,
//     completed grey, voided yellow)
//   - additional runs when the operator selects >1 in the Run List:
//     each run gets its own colour from runColorMap and pins carry
//     that colour so operators can match pins to Run List rows
//   - a polyline through delivery pins ordered by runOrder for each
//     drilled run (Tier-2 item 8)
//   - runOrder label baked into the pin SVG (Tier-2 item 8)
//   - info window on completed jobs (podName / podTime) (Tier-2 item 8)
//   - available couriers with a flag+label marker (code + vehicleType)
//     if "All Couriers" is ticked (Tier-3 item 1, legacy map.js:424-455)
//   - all-runs overlay if "All Runs" is ticked, gated by a confirm
//     for >200 pins (Tier-2 item 8)
//   - the selected run's driver as the legacy car (/images/car3.png)
//     above the job pins, so it is not buried in the run's own pins
//     (legacy map.js refreshCourierLocation drew it the same way)
//   - live car marker for a tracked courier, polled at 15s (Tier-3 item
//     2, legacy map.js:485-503 refreshCourierLocation)
//   - bounce animation on the selected job's pin for ~1.5s so the
//     operator eye-tracks the selection (Tier-3 item 4, legacy
//     homeControl.js:5325 highlightPin)
//
// A "Clear" button in the header (Tier-3 item 3, legacy
// homeView.html:149 clearRoutes) resets the toggles + tracked-courier
// state; the underlying data stays put so the map re-populates on the
// next toggle flip.

interface MapPin {
  /** Run List row key (lib/runViewerSelection runRowKey). Two courier
   *  rows of one split run are separate groups (#311/#326). */
  runKey: string;
  bulkJobId: number;
  lat: number;
  lng: number;
  status: string | null;
  jobNumber: string | null;
  runOrder: number | null;
  podName: string | null;
  podTime: string | null;
  kind: 'pickup' | 'delivery';
}

interface Props {
  runDate: string;
  runJobs: BulkJob[];        // currently drilled run's jobs
  selectedJobId: number | null;
  /** tucJob id (ucjbID) of the job shown in the Detail panel, incl. a
   *  linehaul sibling tab. Track sends this to /couriers/position, which
   *  looks the courier up on tucJob. Not the bulk id: legs have no bulk
   *  row and a bulk id read as a tucJob id finds an unrelated job (#1189). */
  trackJobId: number | null;
  /** Same viewMode that drives the Run List. Controls which side(s) of
   *  each job produce a pin: Combined = both, Inbound = pickup only,
   *  Outbound = delivery only. */
  viewMode: 'Combined' | 'Inbound' | 'Outbound';
  /** Tier-2 item 15 palette. When 2+ runs selected, pins for each run
   *  use the mapped colour instead of the default pickup/delivery
   *  blue/green. */
  runColorMap?: Record<string, string>;
  /** Row key of the drilled run (runJobs). */
  primaryRunKey?: string;
  /** Only populated when 2+ runs are selected. Full runJobs from every
   *  additional run so we can pin all of them together (Tier-2 item
   *  15 + item 8 multi-run overlay). */
  extraRunJobs?: Array<{ runKey: string; jobs: BulkJob[] }>;
  /** Route origin of the single selected run (synthetic route runs
   *  only). Used to centre the map when that run has no job pins
   *  (Cheetah M3). Primitives, not an object, so the marker effect does
   *  not re-run on every parent render. */
  originLat?: number | null;
  originLng?: number | null;
  /** Driver of the single selected run (Cheetah R3). Shown at their last
   *  fix even when "All couriers" is off or does not include them. */
  runCourierId?: number | null;
}

export function RvMapBox({ runDate, runJobs, selectedJobId, trackJobId, viewMode, runColorMap, primaryRunKey, extraRunJobs, originLat, originLng, runCourierId }: Props) {
  const user = useAuth();
  const [allCouriers, setAllCouriers] = useState(false);
  const [allRuns, setAllRuns] = useState(false);
  const [trackCourier, setTrackCourier] = useState(false);
  const [mapReady, setMapReady] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<any>(null);
  const markersRef = useRef<any[]>([]);
  const flagMarkersRef = useRef<any[]>([]);
  const polylinesRef = useRef<any[]>([]);
  const carMarkerRef = useRef<any>(null);
  const driverMarkerRef = useRef<any>(null);
  const infoWindowRef = useRef<any>(null);
  const bounceTimeoutRef = useRef<number | null>(null);
  // Last (primaryRunKey, origin) the map was centred on; see the marker effect.
  const lastCentreKeyRef = useRef<string | null>(null);

  // Available couriers with a GPS ping. Uses the envelope endpoint so
  // we get lat/lng + vehicleType together for the flag+label render.
  // Wide bounds so we don't miss couriers outside the current viewport;
  // the SP already caps to today's active fleet so payload is small.
  const couriersQ = useQuery({
    queryKey: ['rv-map-couriers-available'],
    queryFn: () => routeViewerService.getAvailableCouriers({
      minLng: -180, minLat: -90, maxLng: 180, maxLat: 90,
    }),
    enabled: allCouriers,
    staleTime: 30_000,
    // Cheetah F5: after an error poll every 2 min instead of stopping for
    // good; back to 30 s on success. Errors here never toast.
    refetchInterval: (q) => mapPollInterval(allCouriers, q.state.status),
  });

  // Cheetah R3: the selected run's driver at their last fix, polled like
  // the envelope set and with the same back-off after an error.
  const runDriverEnabled = runCourierId != null && runCourierId > 0;
  const runDriverQ = useQuery({
    queryKey: ['rv-map-run-driver', runCourierId],
    queryFn: () => routeViewerService.getCourierLastPosition(runCourierId!),
    enabled: runDriverEnabled,
    staleTime: 30_000,
    refetchInterval: (q) => mapPollInterval(runDriverEnabled, q.state.status),
  });
  const runDriver = useMemo(
    () => (runDriverEnabled ? runDriverMarker(runDriverQ.data) : null),
    [runDriverEnabled, runDriverQ.data],
  );
  const runDriverCourierId = runDriver?.courierId ?? null;

  // Tracked-courier GPS poll. Tied to the selected job's tucJob id, the
  // same id type legacy $scope.refreshLocation sent to
  // MAP_stpCourierGPS_LastPositionToday_ByJobID (legacy polled the last
  // job of the drilled run on its own; here the operator picks the job).
  // 15s cadence per task spec; disabled unless "Track" is ticked.
  const trackedQ = useQuery({
    queryKey: ['rv-map-tracked-courier', trackJobId],
    queryFn: () => routeViewerService.getCourierPosition(trackJobId!),
    enabled: trackCourier && trackJobId != null,
    staleTime: 10_000,
    refetchInterval: trackCourier && trackJobId != null ? 15_000 : false,
  });

  const apiKey = user.googleMapsKey;
  const google = typeof window !== 'undefined' ? (window as any).google : undefined;

  // Wait for Google Maps SDK (loaded by the Razor host).
  useEffect(() => {
    if (google?.maps) { setMapReady(true); return; }
    const started = Date.now();
    const t = setInterval(() => {
      const g = (window as any).google;
      if (g?.maps) { setMapReady(true); clearInterval(t); }
      else if (Date.now() - started > 20_000) clearInterval(t);
    }, 200);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [apiKey]);

  // Init the map once.
  useEffect(() => {
    if (!mapReady || !containerRef.current || mapRef.current) return;
    const g = (window as any).google;
    mapRef.current = new g.maps.Map(containerRef.current, {
      center: tenantMapCentre(user.isUsTenant),
      zoom: 5,
      mapTypeId: g.maps.MapTypeId.ROADMAP,
      gestureHandling: 'greedy',
    });
    infoWindowRef.current = new g.maps.InfoWindow();
  }, [mapReady, user.isUsTenant]);

  // Numeric coercion helper - lat/lng can arrive as number OR string.
  const num = (v: unknown): number | null => {
    if (v == null || v === '') return null;
    const n = typeof v === 'number' ? v : parseFloat(String(v));
    return Number.isFinite(n) && n !== 0 ? n : null;
  };

  const pinsPayload = useMemo<MapPin[]>(() => {
    const out: MapPin[] = [];
    const wantPickup = viewMode !== 'Outbound';
    const wantDelivery = viewMode !== 'Inbound';

    // Combined mode (M16, DESIGN 3.2): pin only the leg(s) that are real
    // stops, so a normal delivery no longer drops a pickup pin on the
    // warehouse. Hubs come from every job on the map. Inbound / Outbound
    // keep showing their one leg for every job.
    // TODO(RB-D4): classification is lib/stopKind (explicit StopKind first,
    // geometry fallback). If Steve drops the geometry fallback, only jobs
    // with StopKind set change here; no edit needed in this file.
    const combined = wantPickup && wantDelivery;
    const asStopJob = (j: BulkJob): StopKindJobShape => ({
      ...j,
      deliveryLatitude: j.toLat ?? j.deliveryLatitude,
      deliveryLongitude: j.toLng ?? j.deliveryLongitude,
    });
    const hubs = combined
      ? findHubs([...runJobs, ...(extraRunJobs ?? []).flatMap((g) => g.jobs)].map(asStopJob))
      : [];

    // Primary run: drilled runJobs.
    const primaryKey = primaryRunKey ?? String(runJobs[0]?.bulkRunId ?? 0);
    const pushGroup = (runKey: string, jobs: BulkJob[]) => {
      for (const j of jobs) {
        const kind = combined ? classifyStopKind(asStopJob(j), hubs) : null;
        if (wantDelivery && kind !== 'pickup') {
          const lat = num(j.toLat ?? j.deliveryLatitude);
          const lng = num(j.toLng ?? j.deliveryLongitude);
          if (lat != null && lng != null) {
            out.push({
              runKey,
              bulkJobId: j.bulkJobId,
              lat, lng,
              status: j.jobStatus,
              jobNumber: j.jobNumber ?? null,
              runOrder: (j as any).runOrder ?? null,
              podName: (j as any).podName ?? null,
              podTime: (j as any).podTime ?? null,
              kind: 'delivery',
            });
          }
        }
        if (wantPickup && kind !== 'delivery') {
          const plat = num(j.pickUpLatitude);
          const plng = num(j.pickUpLongitude);
          if (plat != null && plng != null) {
            out.push({
              runKey,
              bulkJobId: j.bulkJobId,
              lat: plat, lng: plng,
              status: j.jobStatus,
              jobNumber: j.jobNumber ?? null,
              runOrder: (j as any).runOrder ?? null,
              podName: null,
              podTime: null,
              kind: 'pickup',
            });
          }
        }
      }
    };
    pushGroup(primaryKey, runJobs);
    for (const group of extraRunJobs ?? []) pushGroup(group.runKey, group.jobs);
    return out;
  }, [runJobs, primaryRunKey, extraRunJobs, viewMode]);

  // Build the delivery-side polylines. One polyline per run ordered by
  // runOrder. Only draws when we have >= 2 delivery pins for the run
  // (a single pin has no polyline). Matches legacy behaviour.
  const polylineData = useMemo(() => {
    const byRun: Record<string, MapPin[]> = {};
    for (const p of pinsPayload) {
      if (p.kind !== 'delivery') continue;
      if (!byRun[p.runKey]) byRun[p.runKey] = [];
      byRun[p.runKey].push(p);
    }
    const paths: Array<{ runKey: string; path: Array<{ lat: number; lng: number }>; colour: string }> = [];
    for (const [runKey, pins] of Object.entries(byRun)) {
      if (pins.length < 2) continue;
      const sorted = pins.slice().sort((a, b) => (a.runOrder ?? 999) - (b.runOrder ?? 999));
      paths.push({
        runKey,
        path: sorted.map((p) => ({ lat: p.lat, lng: p.lng })),
        colour: runColorMap?.[runKey] ?? '#16a34a',
      });
    }
    return paths;
  }, [pinsPayload, runColorMap]);

  // Rebuild job markers + polylines whenever pin data changes. Kept
  // separate from the flag / car marker effects so a courier-toggle
  // flip does not tear down + rebuild every job pin (which lost the
  // bounce animation on selection change before this split).
  useEffect(() => {
    if (!mapReady || !mapRef.current) return;
    const g = (window as any).google;
    markersRef.current.forEach((m) => m.setMap(null));
    markersRef.current = [];
    polylinesRef.current.forEach((p) => p.setMap(null));
    polylinesRef.current = [];

    const bounds = new g.maps.LatLngBounds();

    for (const p of pinsPayload) {
      const isSel = selectedJobId === p.bulkJobId;
      // Multi-run tint takes priority for delivery pins so operators
      // can match pins to Run List rows. Pickup still renders blue so
      // the pickup/delivery distinction stays legible, unless the whole
      // pin group has been tinted.
      let colour: string;
      const runTint = runColorMap?.[p.runKey];
      if (p.status === 'C') colour = '#c7c7c7';
      else if (p.status === 'V') colour = '#eab308';
      else if (runTint) colour = runTint;
      else colour = p.kind === 'pickup' ? '#43C7F4' : '#16a34a';

      const marker = new g.maps.Marker({
        position: { lat: p.lat, lng: p.lng },
        map: mapRef.current,
        title: (p.jobNumber ?? String(p.bulkJobId)) + ` (${p.kind})`,
        icon: teardropIcon(g, colour, isSel),
        label: p.runOrder != null && p.runOrder > 0
          ? { text: String(p.runOrder), color: '#fff', fontSize: '10px', fontWeight: 'bold' }
          : undefined,
        zIndex: isSel ? 999 : (p.kind === 'delivery' ? 10 : 5),
      });
      (marker as any).__bulkJobId = p.bulkJobId;

      // Info window on completed jobs (Tier-2 item 8).
      if (p.status === 'C' && (p.podName || p.podTime) && p.kind === 'delivery') {
        marker.addListener('click', () => {
          const html = `<div style="font-size:12px;line-height:1.4">
            <div><b>Job ${p.jobNumber ?? p.bulkJobId}</b></div>
            ${p.podName ? `<div>Received by: ${escapeHtml(p.podName)}</div>` : ''}
            ${p.podTime ? `<div>Received at: ${escapeHtml(p.podTime)}</div>` : ''}
          </div>`;
          infoWindowRef.current?.setContent(html);
          infoWindowRef.current?.open(mapRef.current, marker);
        });
      }

      markersRef.current.push(marker);
      bounds.extend({ lat: p.lat, lng: p.lng });
    }

    // Draw route polylines through delivery pins (Tier-2 item 8).
    for (const line of polylineData) {
      const polyline = new g.maps.Polyline({
        path: line.path,
        strokeColor: line.colour,
        strokeOpacity: 0.7,
        strokeWeight: 3,
        map: mapRef.current,
      });
      polylinesRef.current.push(polyline);
    }

    const view = decideRvMapView(markersRef.current.length, originLat, originLng);
    if (view.kind !== 'centre') {
      // The map is showing something else now, so the next centre (even on
      // the same run) must fire again.
      lastCentreKeyRef.current = null;
    }
    if (view.kind === 'fit' && !bounds.isEmpty()) {
      mapRef.current.fitBounds(bounds, 40);
    } else if (view.kind === 'centre') {
      // This effect re-runs on every parent render and the 25 s poll. Centre
      // once per (run, origin) so an operator's pan/zoom is not undone.
      const centreKey = `${primaryRunKey ?? ''}|${view.lat}|${view.lng}`;
      if (lastCentreKeyRef.current !== centreKey) {
        lastCentreKeyRef.current = centreKey;
        mapRef.current.setCenter({ lat: view.lat, lng: view.lng });
        mapRef.current.setZoom(view.zoom);
      }
    }
  }, [mapReady, pinsPayload, polylineData, selectedJobId, runColorMap, originLat, originLng, primaryRunKey]);

  // Tier-3 item 4: bounce the selected job's pin for ~1.5s in addition
  // to the +25% scale bump the icon already gets. Cleared on unmount +
  // on selection change. Legacy homeControl.js:5325 fired both scale
  // and BOUNCE together.
  useEffect(() => {
    if (!mapReady || selectedJobId == null) return;
    const g = (window as any).google;
    const marker = markersRef.current.find((m: any) => m.__bulkJobId === selectedJobId);
    if (!marker || !g?.maps?.Animation) return;
    marker.setAnimation(g.maps.Animation.BOUNCE);
    if (bounceTimeoutRef.current != null) window.clearTimeout(bounceTimeoutRef.current);
    bounceTimeoutRef.current = window.setTimeout(() => {
      try { marker.setAnimation(null); } catch { /* marker gone */ }
      bounceTimeoutRef.current = null;
    }, 1500);
    return () => {
      if (bounceTimeoutRef.current != null) {
        window.clearTimeout(bounceTimeoutRef.current);
        bounceTimeoutRef.current = null;
      }
      try { marker.setAnimation(null); } catch { /* marker gone */ }
    };
  }, [mapReady, selectedJobId, pinsPayload]);

  // Tier-3 item 1: flag + label markers for the All-Couriers layer.
  // Rebuilt independently of job pins so a courier refresh does not
  // disturb the run polylines / selection bounce. The selected run's
  // driver is left out while their car is drawn (flagLayerCouriers): a
  // flag at zIndex 3 sits under the job pins, which hid the driver.
  useEffect(() => {
    if (!mapReady || !mapRef.current) return;
    const g = (window as any).google;
    flagMarkersRef.current.forEach((m) => m.setMap(null));
    flagMarkersRef.current = [];
    if (!allCouriers || !couriersQ.data) return;
    for (const c of flagLayerCouriers(couriersQ.data, runDriverCourierId)) {
      const lat = num(c.latitude);
      const lng = num(c.longitude);
      if (lat == null || lng == null) continue;
      const label = [c.courierCode, c.vehicleType].filter(Boolean).join(' ');
      const marker = new g.maps.Marker({
        position: { lat, lng },
        map: mapRef.current,
        title: label || `Courier ${c.courierId}`,
        icon: flagIcon(g),
        label: label
          ? { text: label, color: '#111', fontSize: '10px', fontWeight: 'bold', className: 'rv-flag-label' }
          : undefined,
        zIndex: 3,
      });
      flagMarkersRef.current.push(marker);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mapReady, allCouriers, couriersQ.data, runDriverCourierId]);

  // Cheetah R3: run driver marker, drawn whenever the driver has a fix,
  // also with All couriers on (that layer then skips this courier). Drawn
  // as the legacy car above every job pin: as a thin flag at zIndex 4 it
  // sat under the run's own pins (5/10), which crowd where the driver is.
  useEffect(() => {
    if (!mapReady || !mapRef.current) return;
    const g = (window as any).google;
    const m = runDriver;
    if (!m) {
      if (driverMarkerRef.current) {
        driverMarkerRef.current.setMap(null);
        driverMarkerRef.current = null;
      }
      return;
    }
    const pos = { lat: m.lat, lng: m.lng };
    const label = { text: m.label, color: '#111', fontSize: '11px', fontWeight: 'bold', className: 'rv-car-label' };
    if (driverMarkerRef.current) {
      driverMarkerRef.current.setPosition(pos);
      driverMarkerRef.current.setLabel(label);
      driverMarkerRef.current.setTitle(`Run driver ${m.label}`);
    } else {
      driverMarkerRef.current = new g.maps.Marker({
        position: pos,
        map: mapRef.current,
        title: `Run driver ${m.label}`,
        icon: carIcon(g),
        label,
        zIndex: CAR_Z_INDEX,
      });
    }
  }, [mapReady, runDriver]);

  // Tier-3 item 2: live car marker for the tracked courier. Position
  // is refreshed by the 15s useQuery poll; this effect just mirrors the
  // latest data onto a single Marker instance (create once, move on
  // updates, tear down on stop). Not drawn when the tracked courier is
  // the selected run's driver, whose labelled car is already on the map
  // at the same spot.
  useEffect(() => {
    if (!mapReady || !mapRef.current) return;
    const g = (window as any).google;
    if (!trackCourier || !trackedQ.data || trackedQ.isError || trackedQ.data.courierId === runDriverCourierId) {
      if (carMarkerRef.current) {
        carMarkerRef.current.setMap(null);
        carMarkerRef.current = null;
      }
      return;
    }
    const lat = num(trackedQ.data.latitude);
    const lng = num(trackedQ.data.longitude);
    if (lat == null || lng == null) {
      if (carMarkerRef.current) {
        carMarkerRef.current.setMap(null);
        carMarkerRef.current = null;
      }
      return;
    }
    const pos = { lat, lng };
    if (carMarkerRef.current) {
      carMarkerRef.current.setPosition(pos);
    } else {
      carMarkerRef.current = new g.maps.Marker({
        position: pos,
        map: mapRef.current,
        title: `Courier ${trackedQ.data.courierCode ?? trackedQ.data.courierId}`,
        icon: carIcon(g),
        zIndex: CAR_Z_INDEX,
      });
    }
  }, [mapReady, trackCourier, trackedQ.data, trackedQ.isError, runDriverCourierId]);

  // Cleanup: drop every marker + polyline + timer on unmount so a
  // remount does not leak Google Maps overlays into a stale map ref.
  useEffect(() => () => {
    markersRef.current.forEach((m) => { try { m.setMap(null); } catch { /* noop */ } });
    flagMarkersRef.current.forEach((m) => { try { m.setMap(null); } catch { /* noop */ } });
    polylinesRef.current.forEach((p) => { try { p.setMap(null); } catch { /* noop */ } });
    if (carMarkerRef.current) { try { carMarkerRef.current.setMap(null); } catch { /* noop */ } }
    if (driverMarkerRef.current) { try { driverMarkerRef.current.setMap(null); } catch { /* noop */ } }
    if (bounceTimeoutRef.current != null) window.clearTimeout(bounceTimeoutRef.current);
  }, []);

  // Tier-2 item 8 All-Runs toggle: warn before we fetch every run's
  // pins on a busy day. Master spec puts the threshold at 200 pins.
  const onToggleAllRuns = (checked: boolean) => {
    if (checked && (runJobs.length ?? 0) > 40) {
      const proceed = window.confirm(
        'Show pins from EVERY run for the day? This can render 500+ pins on a busy day and may slow the map. Continue?'
      );
      if (!proceed) return;
    }
    setAllRuns(checked);
  };

  // Tier-3 item 3: Clear button. Turns off both layer toggles + the
  // tracked-courier state, tears down flag + car overlays, and closes
  // any open info window. Job pins + polylines stay (they mirror the
  // drilled run data - clearing them would misrepresent selection).
  const onClearRoutes = useCallback(() => {
    setAllCouriers(false);
    setAllRuns(false);
    setTrackCourier(false);
    flagMarkersRef.current.forEach((m) => { try { m.setMap(null); } catch { /* noop */ } });
    flagMarkersRef.current = [];
    if (carMarkerRef.current) {
      try { carMarkerRef.current.setMap(null); } catch { /* noop */ }
      carMarkerRef.current = null;
    }
    infoWindowRef.current?.close?.();
  }, []);

  // UC #1189: say why Track draws no car instead of showing nothing. The
  // endpoint returns null when the job has no courier, the courier has no
  // fix today, or the job is outside the caller's branches, so the text
  // names no reason. On a failed poll the old car is removed (it is stale).
  const trackStatus: string | null = !trackCourier || trackJobId == null
    ? null
    : trackedQ.isError
      ? 'Track failed'
      : trackedQ.data === null
          || (trackedQ.data && (num(trackedQ.data.latitude) == null || num(trackedQ.data.longitude) == null))
        ? 'No position for this job today'
        : trackedQ.data && trackedQ.data.courierId === runDriverCourierId
          ? 'Run driver (car on map)'
          : null;

  return (
    <RvBox
      title="Map"
      actions={
        <Group gap={8} wrap="nowrap" className={classes.c1}>
          <Checkbox
            size="xs"
            label="All Couriers"
            checked={allCouriers}
            onChange={(e) => setAllCouriers(e.target.checked)}
          />
          <Checkbox
            size="xs"
            label="All Runs"
            checked={allRuns}
            onChange={(e) => onToggleAllRuns(e.target.checked)}
            title="Show pins from every run (busy days can render 500+ pins - use sparingly)"
          />
          <Checkbox
            size="xs"
            label="Track"
            checked={trackCourier}
            onChange={(e) => setTrackCourier(e.target.checked)}
            disabled={trackJobId == null}
            title={trackJobId == null
              ? 'Select a job to track its courier'
              : 'Poll the selected job courier GPS every 15s'}
          />
          {trackStatus && (
            <Text component="span" fz="xs" className={classes.c3} data-testid="rv-track-status">
              {trackStatus}
            </Text>
          )}
          <Button
            variant="neutral"
            size="sm"
            onClick={onClearRoutes}
            title="Clear couriers + tracked courier + open info windows"
          >
            Clear
          </Button>
        </Group>
      }
    >
      {!apiKey && (
        <Box p="md" fz="xs" className={classes.c3}>
          Google Maps API key not configured for this tenant.
        </Box>
      )}
      {apiKey && !mapReady && (
        <LoadingState>Loading map SDK...</LoadingState>
      )}
      <Box ref={containerRef} data-testid="rv-map-container" w="100%" h="100%" className={classes.c4} />
    </RvBox>
  );
}

// Legacy-exact teardrop marker. Copies the SVG path + anchor + scale
// verbatim from legacy `map.js:245-258` (displayAllRoutePoints /
// displayRoutePoints) so the pin shape reads identically to the legacy
// RunViewer. Selected pins pop by scaling up 25%; colour is chosen by
// the caller per pickup/delivery side (blue vs green) and status
// overrides (C=grey, V=yellow) - or a run tint for multi-run mode.
function teardropIcon(g: any, fill: string, isSel: boolean) {
  return {
    path: 'M 12,2 C 8.1340068,2 5,5.1340068 5,9 c 0,5.25 7,13 7,13 0,0 7,-7.75 7,-13 0,-3.8659932 -3.134007,-7 -7,-7 z',
    anchor: new g.maps.Point(12, 22),
    labelOrigin: new g.maps.Point(12, 9),
    fillOpacity: 1,
    fillColor: fill,
    strokeWeight: 2,
    strokeColor: '#000',
    scale: isSel ? 2.5 : 2,
  };
}

// Legacy flagpole marker for the All-Couriers layer. Mirrors legacy
// map.js:424-455 `drawItem` which used `/images/flagpole.png` + a Label
// overlay bound to marker.display. Rendered as an SVG path here so the
// icon travels with the bundle and gets Google Maps' native label
// placement (labelOrigin) instead of a separate DOM overlay. The label
// text (courier code + vehicle type) is provided by the caller.
function flagIcon(g: any) {
  return {
    // Simple flagpole: vertical staff + triangular pennant. Origin at
    // the base so the flag "plants" on the coordinate.
    path: 'M 0,-24 L 0,0 M 0,-24 L 12,-20 L 0,-16',
    anchor: new g.maps.Point(0, 0),
    labelOrigin: new g.maps.Point(14, -22),
    strokeColor: '#003CA1',
    strokeWeight: 2,
    fillColor: '#003CA1',
    fillOpacity: 1,
    scale: 1,
  };
}

// Above every job pin (selected pin is 999) so the driver is never hidden.
const CAR_Z_INDEX = 1000;

// Car marker for the run driver and the tracked courier: the legacy Run
// Viewer image (map.js:412-424 `refreshCourierLocation`, /images/car3.png,
// 32x24), centred on the fix with the label underneath.
function carIcon(g: any) {
  return {
    url: '/images/car3.png',
    size: new g.maps.Size(32, 24),
    scaledSize: new g.maps.Size(32, 24),
    anchor: new g.maps.Point(16, 12),
    labelOrigin: new g.maps.Point(16, 32),
  };
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
