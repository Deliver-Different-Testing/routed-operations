import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '@/test/server';
import { renderWithProviders } from '@/test/renderWithProviders';
import { GoogleMap, MULTI_RUN_COLOURS } from './GoogleMap';
import type { BulkJob, Run } from '@/types';
import { jobDockStatus } from '@/lib/jobDockState';

const VIEW = '2026-12-22';

// Fake Google Maps SDK. Exposes minimal Map / Marker / LatLngBounds /
// InfoWindow classes so the component's effect body runs. Every constructor
// stores its args; every listener is a no-op that returns a marker handle.
// Rich enough to exercise every branch of buildPins/makeIcon.
const g = {
  maps: {
    Map: vi.fn(function (this: any, _el: any, _opts: any) {
      this.setCenter = vi.fn();
      this.fitBounds = vi.fn();
      this.setZoom = vi.fn();
      this.addListener = vi.fn();
    }),
    Marker: vi.fn(function (this: any, _opts: any) {
      this._map = null;
      this.setMap = vi.fn();
      this.setAnimation = vi.fn();
      this.addListener = vi.fn((_type: string, _cb: any) => ({ remove: vi.fn() }));
      this.getPosition = vi.fn(() => ({ lat: () => 0, lng: () => 0 }));
      this.setPosition = vi.fn();
      this.setIcon = vi.fn();
      this.setTitle = vi.fn();
    }),
    Polyline: vi.fn(function (this: any, _opts: any) {
      this.setMap = vi.fn();
    }),
    LatLngBounds: vi.fn(function (this: any) {
      this.extend = vi.fn();
      this.isEmpty = vi.fn(() => false);
    }),
    InfoWindow: vi.fn(function () {}),
    MapTypeId: { ROADMAP: 'ROADMAP' },
    ControlPosition: { TOP_RIGHT: 'TOP_RIGHT' },
    Size: vi.fn(function (this: any, _w: number, _h: number) {}),
    Point: vi.fn(function (this: any, _x: number, _y: number) {}),
    Animation: { BOUNCE: 'BOUNCE' },
  },
};

beforeEach(() => {
  (window as any).__APP_USER__ = {
    ...(window as any).__APP_USER__,
    googleMapsKey: 'fake-key',
    isUsTenant: false,
  };
  (window as any).google = g;
  vi.clearAllMocks();
  // The polyline-draw effect fires a POST /api/routes/polyline whenever a run
  // with 2+ sequenced pins is selected. Stub it with an empty polyline reply
  // so the placeholder line stays; nothing here needs to inspect the network
  // call, we just want MSW to stop reporting an unhandled request.
  server.use(
    http.post('/api/routes/polyline', () => HttpResponse.json({ points: [] })),
  );
});
afterEach(() => {
  delete (window as any).google;
});

function makeJob(over: Partial<BulkJob> = {}): BulkJob {
  return {
    bulkJobId: 1,
    jobNumber: 'J-1',
    bookDate: '2026-08-13',
    bookTime: '09:30:00',
    jobStatus: 0,
    clientId: 1,
    clientCode: 'ACME',
    amount: 0,
    speed: 10,
    speedName: null,
    fromCompany: null,
    fromAddress: null,
    fromSuburb: null,
    fromPostCode: null,
    toCompany: null,
    toAddress: null,
    toSuburb: 'Ponsonby',
    toPostCode: 1011,
    size: 0,
    qty: 0,
    weight: 0,
    courierId: null,
    courierName: null,
    clientRefa: null,
    clientRefb: null,
    ourRef: null,
    notes: null,
    pickUpLatitude: null,
    pickUpLongitude: null,
    deliveryLatitude: '-36.86',
    deliveryLongitude: '174.76',
    prebookJob: false,
    onHold: false,
    void: false,
    done: false,
    bulkRunId: null,
    runName: null,
    runOrder: null,
    multiboxParentId: null,
    parentId: null,
    regionId: null,
    barcode: null,
    okToLeave: null,
    contact: null,
    deliverToContact: null,
    deliverToPhone: null,
    trackingEmail: null,
    trackingMobile: null,
    proofOfDeliveryEmail: null,
    proofOfDeliveryMobile: null,
    scheduleId: null,
    scheduleName: null,
    scheduleWindowStart: null,
    scheduleWindowEnd: null,
    jobCubicM3: null,
    maxJobsPerRun: null,
    applyPickupCutoff: null,
    pickupCutoffHours: null,
    prefixRunName: null,
    postCodeMergeTo: null,
    runSequence: 0,
    bulkJobRunId: 0,
    ...over,
  };
}

function makeRun(over: Partial<Run> = {}): Run {
  return {
    id: 1,
    name: 'Run 1',
    mins: 0,
    kms: 0,
    courierId: null,
    courierName: null,
    status: 0,
    revenue: null,
    payout: null,
    courierPercentage: null,
    googleRouteResponse: null,
    despatchDateTime: null,
    noReroute: false,
    routingMode: 0,
    finishAtBulkJobId: null,
    isVoidRun: false,
    fleet: null,
    jobs: [],
    ...over,
  };
}

describe('GoogleMap', () => {
  it('shows the fallback message when no API key is set', () => {
    (window as any).__APP_USER__ = { ...(window as any).__APP_USER__, googleMapsKey: null };
    delete (window as any).google;
    renderWithProviders(<GoogleMap jobs={[]} selectedRun={null} />);
    expect(screen.getByText('Map unavailable')).toBeInTheDocument();
    expect(screen.getByText(/Google Maps API key is not set/)).toBeInTheDocument();
  });

  it('exports the multi-run palette with 6 rotating colours', () => {
    expect(MULTI_RUN_COLOURS).toHaveLength(6);
    expect(MULTI_RUN_COLOURS[0]).toBe('#ff9000');
  });

  it('mounts + creates a Google Map instance with tenant-aware centre', () => {
    renderWithProviders(<GoogleMap jobs={[]} selectedRun={null} />);
    // Map ctor called with (element, options).
    expect(g.maps.Map).toHaveBeenCalled();
    expect(g.maps.InfoWindow).toHaveBeenCalled();
  });

  it('puts the Map/Satellite control top-right so it never opens under the dock filter', () => {
    renderWithProviders(<GoogleMap jobs={[]} selectedRun={null} />);
    const opts = g.maps.Map.mock.calls.at(-1)![1];
    expect(opts.mapTypeControlOptions).toEqual({ position: 'TOP_RIGHT' });
  });

  it('plots one Marker per job with lat/lng and the sequence label', () => {
    const jobs = [
      makeJob({ bulkJobId: 1 }),
      makeJob({ bulkJobId: 2, jobNumber: 'J-2' }),
    ];
    renderWithProviders(<GoogleMap jobs={jobs} selectedRun={null} />);
    expect(g.maps.Marker).toHaveBeenCalledTimes(2);
  });

  it('skips jobs with missing coordinates', () => {
    const jobs = [
      makeJob({ bulkJobId: 1 }),
      makeJob({ bulkJobId: 2, deliveryLatitude: null }),
    ];
    renderWithProviders(<GoogleMap jobs={jobs} selectedRun={null} />);
    expect(g.maps.Marker).toHaveBeenCalledTimes(1);
  });

  it('emits polyline draw when a run with 2+ sequenced pins is selected', () => {
    const jobs = [
      makeJob({ bulkJobId: 1 }),
      makeJob({ bulkJobId: 2, jobNumber: 'J-2' }),
    ];
    const run = makeRun({
      jobs: [
        { bulkJobId: 1, builderIndex: 1 } as any,
        { bulkJobId: 2, builderIndex: 2 } as any,
      ],
    });
    renderWithProviders(<GoogleMap jobs={jobs} selectedRun={run} />);
    expect(g.maps.Polyline).toHaveBeenCalled();
  });

  it('toggle Auto Zoom button switches state', () => {
    renderWithProviders(<GoogleMap jobs={[makeJob()]} selectedRun={null} />);
    const btn = screen.getByRole('button', { name: /Auto Zoom: On/ });
    fireEvent.click(btn);
    expect(screen.getByRole('button', { name: /Auto Zoom: Off/ })).toBeInTheDocument();
  });

  it('renders the map surface title with the selected run name', () => {
    const run = makeRun({ id: 5, name: 'Southbound' });
    renderWithProviders(<GoogleMap jobs={[]} selectedRun={run} />);
    expect(screen.getByText(/Map - Run: Southbound/)).toBeInTheDocument();
  });

  it('renders the map surface title with job count when no run is selected', () => {
    renderWithProviders(<GoogleMap jobs={[makeJob(), makeJob({ bulkJobId: 2 })]} selectedRun={null} />);
    expect(screen.getByText(/Map - 2 jobs/)).toBeInTheDocument();
  });

  it('handles multi-selected runs by walking the MULTI_RUN_COLOURS palette', () => {
    const jobs = [
      makeJob({ bulkJobId: 1, bulkRunId: 10 }),
      makeJob({ bulkJobId: 2, bulkRunId: 11, jobNumber: 'J-2' }),
    ];
    const multi = [
      makeRun({ id: 10, jobs: [{ bulkJobId: 1, builderIndex: 1 } as any] }),
      makeRun({ id: 11, jobs: [{ bulkJobId: 2, builderIndex: 1 } as any] }),
    ];
    renderWithProviders(<GoogleMap jobs={jobs} selectedRun={null} multiSelectedRuns={multi} />);
    expect(g.maps.Marker).toHaveBeenCalledTimes(2);
  });

  // #1018. CockpitPage re-renders on every state change (a search keystroke, a
  // toast, a reload that brings back the same jobs) and hands the map fresh
  // arrays and fresh callbacks each time. The map used to clear every marker,
  // rebuild them and POST a new route polyline on each of those renders.
  it('does not rebuild markers or the route line when a re-render brings the same pins', async () => {
    const run = makeRun({
      jobs: [
        { bulkJobId: 1, builderIndex: 1 } as any,
        { bulkJobId: 2, builderIndex: 2 } as any,
      ],
    });
    const jobs = () => [
      makeJob({ bulkJobId: 1, bulkRunId: 1 }),
      makeJob({ bulkJobId: 2, bulkRunId: 1, jobNumber: 'J-2' }),
      makeJob({ bulkJobId: 3, jobNumber: 'J-3' }),
    ];
    let polylinePosts = 0;
    server.use(
      http.post('/api/routes/polyline', () => {
        polylinePosts += 1;
        return HttpResponse.json({ points: [] });
      }),
    );
    const first = vi.fn();
    const { rerender } = renderWithProviders(
      <GoogleMap jobs={jobs()} selectedRun={run} onAddToRunFromMap={first} />
    );
    await waitFor(() => expect(polylinePosts).toBe(1));
    const markersAfterFirst = g.maps.Marker.mock.calls.length;
    expect(markersAfterFirst).toBe(3);

    const latest = vi.fn();
    rerender(<GoogleMap jobs={jobs()} selectedRun={{ ...run, jobs: [...run.jobs] }} onAddToRunFromMap={latest} />);
    await new Promise((r) => setTimeout(r, 20));
    expect(g.maps.Marker.mock.calls.length).toBe(markersAfterFirst);
    expect(polylinePosts).toBe(1);

    // The pins were kept, but a click still reaches the callback from the
    // latest render, not the one the pins were built with.
    const unassigned = g.maps.Marker.mock.instances[2] as any;
    const click = unassigned.addListener.mock.calls.find((c: any[]) => c[0] === 'click')[1];
    click();
    expect(latest).toHaveBeenCalledWith(3, 1);
    expect(first).not.toHaveBeenCalled();
  });

  // #1018 C3: a moved pin is moved, not torn down and rebuilt with the rest.
  it('moves the marker in place when a pin really changes', () => {
    const { rerender } = renderWithProviders(<GoogleMap jobs={[makeJob({ bulkJobId: 1 })]} selectedRun={null} />);
    expect(g.maps.Marker).toHaveBeenCalledTimes(1);
    rerender(<GoogleMap jobs={[makeJob({ bulkJobId: 1, deliveryLatitude: '-36.90' })]} selectedRun={null} />);
    expect(g.maps.Marker).toHaveBeenCalledTimes(1);
    const marker = g.maps.Marker.mock.instances[0] as any;
    expect(marker.setPosition).toHaveBeenCalledWith({ lat: -36.9, lng: expect.any(Number) });
    expect(marker.setMap).not.toHaveBeenCalledWith(null);
  });

  it('removes only the marker of a job that is gone', () => {
    const { rerender } = renderWithProviders(
      <GoogleMap jobs={[makeJob({ bulkJobId: 1 }), makeJob({ bulkJobId: 2, jobNumber: 'J-2' })]} selectedRun={null} />
    );
    const [kept, gone] = g.maps.Marker.mock.instances as any[];
    rerender(<GoogleMap jobs={[makeJob({ bulkJobId: 1 })]} selectedRun={null} />);
    expect(gone.setMap).toHaveBeenCalledWith(null);
    expect(kept.setMap).not.toHaveBeenCalled();
    expect(g.maps.Marker).toHaveBeenCalledTimes(2);
  });
});

// Part 4 (pickups): spec tests 13 and 14. Why: before this, a pickup-only row
// was dropped from the map and a customer return was drawn at the depot, so
// Dallin could not see where the truck has to collect from.
describe('GoogleMap pickups (Part 4)', () => {
  const DEPOT = { pickUpLatitude: '-36.80', pickUpLongitude: '174.70' };
  const depotJob = (id: number) => makeJob({ bulkJobId: id, jobNumber: `J-${id}`, ...DEPOT,
    deliveryLatitude: String(-36.9 - id / 100), deliveryLongitude: '174.80' });
  const iconText = (opts: any) => decodeURIComponent(opts.icon.url);
  const markerOpts = () => g.maps.Marker.mock.calls.map((c: any[]) => c[0]);

  it('draws a customer-home -> depot return as a "P" pin at the customer home, not the depot', () => {
    const ret = makeJob({ bulkJobId: 9, jobNumber: 'RET-9',
      pickUpLatitude: '-36.95', pickUpLongitude: '174.60',
      deliveryLatitude: '-36.80', deliveryLongitude: '174.70' });
    renderWithProviders(<GoogleMap jobs={[depotJob(1), depotJob(2), depotJob(3), ret]} selectedRun={null} />);
    const pin = markerOpts().find((o: any) => o.title.includes('RET-9'));
    expect(pin.position).toEqual({ lat: -36.95, lng: 174.6 });
    expect(iconText(pin)).toContain('>P</text>');
    // Unassigned pickups stay grey, with the P.
    expect(iconText(pin)).toContain('#c7c7c7');
  });

  it('plots a pickup-only row (no delivery coordinates) at its pickup address', () => {
    renderWithProviders(<GoogleMap jobs={[makeJob({ bulkJobId: 5, jobNumber: 'PU-5',
      pickUpLatitude: '-36.7', pickUpLongitude: '174.5', deliveryLatitude: null, deliveryLongitude: null })]}
      selectedRun={null} />);
    expect(g.maps.Marker).toHaveBeenCalledTimes(1);
    expect(markerOpts()[0].position).toEqual({ lat: -36.7, lng: 174.5 });
  });

  it('a pickup assigned to another run is Route Viewer blue', () => {
    renderWithProviders(<GoogleMap jobs={[makeJob({ bulkJobId: 5, bulkRunId: 77, stopKind: 2,
      pickUpLatitude: '-36.7', pickUpLongitude: '174.5' })]} selectedRun={null} />);
    expect(iconText(markerOpts()[0])).toContain('#43C7F4');
  });

  it('a "both" job draws two pins: delivery as today plus a "P" at the pickup', () => {
    renderWithProviders(<GoogleMap jobs={[makeJob({ bulkJobId: 5, stopKind: 3,
      pickUpLatitude: '-36.7', pickUpLongitude: '174.5' })]} selectedRun={null} />);
    expect(g.maps.Marker).toHaveBeenCalledTimes(2);
    const texts = markerOpts().map(iconText);
    expect(texts.filter((t: string) => t.includes('>P</text>'))).toHaveLength(1);
  });

  it('keeps one pin per job for ordinary depot -> customer deliveries', () => {
    renderWithProviders(<GoogleMap jobs={[depotJob(1), depotJob(2), depotJob(3)]} selectedRun={null} />);
    expect(g.maps.Marker).toHaveBeenCalledTimes(3);
  });

  it('shows a legend with the pickup entry', () => {
    renderWithProviders(<GoogleMap jobs={[depotJob(1)]} selectedRun={null} />);
    const legend = screen.getByRole('group', { name: 'Map legend' });
    expect(legend).toHaveTextContent('Pickup');
    expect(legend).toHaveTextContent('Unassigned pickup');
  });
});

// Part 5 (job status pin): spec tests 18-23. Why: the dispatcher plans the
// next day from these colours. The fill must be the status, the outline the
// run (so a selected run still reads as one route), and the stop number must
// survive, or the run order is lost the moment the status layer is on.
describe('GoogleMap job status pins (Part 5)', () => {
  const iconText = (opts: any) => decodeURIComponent(opts.icon.url);
  const markerOpts = () => g.maps.Marker.mock.calls.map((c: any[]) => c[0]);
  const near = { deliveryLatitude: '-36.9', deliveryLongitude: '174.8' };

  it('fills by status and outlines with the run colour, keeping the stop number', () => {
    const job = makeJob({ bulkJobId: 1, jobNumber: 'J-1', bulkRunId: 1, ...near });
    const run = makeRun({ jobs: [{ bulkJobId: 1, builderIndex: 4 } as any] });
    renderWithProviders(<GoogleMap jobs={[job]} selectedRun={run}
      dockStates={new Map([[1, jobDockStatus({ dockedManualAt: 'x', customerConfirmedDate: VIEW }, VIEW)]])} />);
    const svg = iconText(markerOpts()[0]);
    expect(svg).toContain('fill="#2F9E44"');
    // Single sequenced stop is the run start: green outline.
    expect(svg).toContain('stroke="#5FAF1F"');
    expect(svg).toContain('>4</text>');
  });

  it('marks on-hold pins with an H', () => {
    renderWithProviders(<GoogleMap jobs={[makeJob({ bulkJobId: 1, ...near })]} selectedRun={null}
      dockStates={new Map([[1, jobDockStatus({ onHold: true }, VIEW)]])} />);
    expect(iconText(markerOpts()[0])).toContain('>H</text>');
  });

  it('keeps pickups blue and shows the status as a ring', () => {
    renderWithProviders(<GoogleMap jobs={[makeJob({ bulkJobId: 5, stopKind: 2,
      pickUpLatitude: '-36.7', pickUpLongitude: '174.5' })]} selectedRun={null}
      dockStates={new Map([[5, jobDockStatus({ dockedManualAt: 'x' }, VIEW)]])} />);
    const svg = iconText(markerOpts()[0]);
    expect(svg).toContain('fill="#1C7ED6"');
    expect(svg).toContain('<circle cx="0" cy="-33" r="8.5" fill="none" stroke="#F59F00"');
  });

  // Spec rev 6 Part 5 R1: confirmed but still in transit must not read as
  // ready. The fill stays the not-docked colour; the confirmed colour is only
  // an inner ring.
  it('confirmed but not docked keeps the not-docked fill with a confirmed ring', () => {
    renderWithProviders(<GoogleMap jobs={[makeJob({ bulkJobId: 1, ...near })]} selectedRun={null}
      dockStates={new Map([[1, jobDockStatus({ customerConfirmedDate: VIEW }, VIEW)]])} />);
    const svg = iconText(markerOpts()[0]);
    expect(svg).toContain('fill="#3F4350"');
    expect(svg).not.toContain('fill="#2F9E44"');
    expect(svg).toContain('<circle cx="0" cy="-33" r="8.5" fill="none" stroke="#2F9E44"');
  });

  it('without dock states the Part 4 pin is unchanged', () => {
    renderWithProviders(<GoogleMap jobs={[makeJob({ bulkJobId: 1, ...near })]} selectedRun={null} />);
    expect(iconText(markerOpts()[0])).toContain('#c7c7c7');
  });

  it('shows the status legend and toggles a filter chip', () => {
    const onChange = vi.fn();
    renderWithProviders(<GoogleMap jobs={[makeJob({ bulkJobId: 1, ...near })]} selectedRun={null}
      dockStates={new Map([[1, jobDockStatus({}, VIEW)]])} dockFilter={new Set(['onDock'] as const)}
      onDockFilterChange={onChange} />);
    expect(screen.getByRole('group', { name: 'Map legend' })).toHaveTextContent('On dock, unconfirmed');
    // Collapsed by default so it never covers Google's Map/Satellite control;
    // the toggle shows how many chips are on.
    expect(screen.queryByRole('group', { name: 'Job status filter' })).toBeNull();
    const toggle = screen.getByRole('button', { name: 'Status filter (1)' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    const chips = screen.getByRole('group', { name: 'Job status filter' });
    fireEvent.click(within(chips).getByText('Unconfirmed'));
    expect(onChange).toHaveBeenCalledWith(new Set(['onDock', 'unconfirmed']));
  });
});
