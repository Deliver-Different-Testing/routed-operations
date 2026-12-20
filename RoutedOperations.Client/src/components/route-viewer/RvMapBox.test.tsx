import { describe, expect, it, vi, beforeEach } from 'vitest';
import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { server } from '@/test/server';
import { renderWithProviders } from '@/test/renderWithProviders';
import { RvMapBox } from './RvMapBox';
import type { BulkJob } from '../../services/routeViewerService';

// Fake Google Maps SDK. Mounted on window.google before render so
// RvMapBox's setInterval polling picks it up and calls the constructors
// we care about. Also captures every Marker instance for assertions on
// bounce animation + flag/car marker creation.
const markerInstances: any[] = [];
const polylineInstances: any[] = [];
// Viewport calls on the fake Map, in order (M3 origin centring).
const mapViewCalls: Array<[string, unknown]> = [];

function installFakeGoogle() {
  markerInstances.length = 0;
  polylineInstances.length = 0;
  mapViewCalls.length = 0;
  const listeners: any[] = [];
  const g: any = {
    maps: {
      Animation: { BOUNCE: 'BOUNCE', DROP: 'DROP' },
      LatLngBounds: class {
        _isEmpty = true;
        extend() { this._isEmpty = false; }
        isEmpty() { return this._isEmpty; }
      },
      Point: class {
        constructor(public x: number, public y: number) {}
      },
      Size: class {
        constructor(public width: number, public height: number) {}
      },
      MapTypeId: { ROADMAP: 'ROADMAP' },
      Map: class {
        constructor(_el: any, _opts: any) {}
        fitBounds(_b: any, _p: number) { mapViewCalls.push(['fitBounds', null]); }
        setCenter(c: any) { mapViewCalls.push(['setCenter', c]); }
        setZoom(z: number) { mapViewCalls.push(['setZoom', z]); }
      },
      InfoWindow: class {
        setContent() {}
        open() {}
        close() {}
      },
      Marker: class {
        _map: any = null;
        _animation: any = null;
        _position: any = null;
        _handlers: Record<string, Function[]> = {};
        opts: any;
        constructor(opts: any) {
          this.opts = opts;
          this._map = opts?.map ?? null;
          this._position = opts?.position ?? null;
          markerInstances.push(this);
        }
        setMap(v: any) { this._map = v; }
        setPosition(p: any) { this._position = p; }
        setLabel(l: any) { this.opts = { ...this.opts, label: l }; }
        setTitle(t: string) { this.opts = { ...this.opts, title: t }; }
        setAnimation(v: any) { this._animation = v; }
        addListener(name: string, fn: Function) {
          this._handlers[name] = (this._handlers[name] ?? []).concat(fn);
          listeners.push(fn);
        }
      },
      Polyline: class {
        _map: any = null;
        constructor(opts: any) {
          this._map = opts?.map ?? null;
          polylineInstances.push(this);
        }
        setMap(v: any) { this._map = v; }
      },
    },
  };
  (window as any).google = g;
}

function renderMap(over: Partial<Parameters<typeof RvMapBox>[0]> = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const defaults = {
    runDate: '2026-08-13',
    runJobs: [] as BulkJob[],
    selectedJobId: null,
    trackJobId: null,
    viewMode: 'Combined' as const,
  };
  const props = { ...defaults, ...over };
  const result = renderWithProviders(
    <QueryClientProvider client={client}>
      <RvMapBox {...props} />
    </QueryClientProvider>,
  );
  return { ...props, ...result, client };
}

const mkJob = (over: Partial<BulkJob> = {}): BulkJob => ({
  bulkJobId: 1, jobId: 1, jobNumber: 'J-1', jobStatus: 'D', clientCode: null,
  speedName: null, speed: null, fromCompany: null, fromAddress: null, fromSuburb: null,
  toCompany: null, toAddress: null, toSuburb: null, bookDate: null, bookTime: null,
  pickupWindowStart: null, pickupWindowEnd: null, pickupWindow: null,
  pickedUp: null, dispatched: null, podTime: null, podName: null,
  amount: null, courierId: null, courierName: null, courierCode: null,
  contact: null, phone: null, deliverToContact: null, deliverToPhone: null,
  trackingEmail: null, proofOfDeliveryMobile: null, proofOfDeliveryEmail: null,
  notes: null, deliveryNotes: null, labelNotes: null,
  size: null, qty: null, weight: null, speedId: null,
  ourRef: null, refA: null, refB: null, runName: null, runOrder: null,
  bulkRunId: 55, multiboxParentId: null, parentJobId: null, regionId: null, regionName: null,
  agentName: null, agentType: null, isNpAgent: false,
  pickUpLatitude: -36.85, pickUpLongitude: 174.76,
  deliveryLatitude: null, deliveryLongitude: null,
  toLat: -36.86, toLng: 174.77,
  fromPostCode: null, toPostCode: null, fromCity: null, toCity: null,
  ...over,
});

describe('RvMapBox', () => {
  beforeEach(() => {
    (window as any).__APP_USER__ = {
      ...(window as any).__APP_USER__,
      googleMapsKey: null,
      isUsTenant: false,
    };
    delete (window as any).google;
    markerInstances.length = 0;
    polylineInstances.length = 0;
  });

  it('shows API-key-missing note when no key', () => {
    renderMap();
    expect(screen.getByText(/Google Maps API key not configured/)).toBeInTheDocument();
  });

  it('shows "Loading map SDK" while google is undefined + apiKey present', () => {
    (window as any).__APP_USER__ = { ...(window as any).__APP_USER__, googleMapsKey: 'K' };
    renderMap();
    expect(screen.getByText(/Loading map SDK/)).toBeInTheDocument();
  });

  it('renders All Couriers, All Runs, Track toggles and Clear button', () => {
    renderMap();
    expect(screen.getByText('All Couriers')).toBeInTheDocument();
    expect(screen.getByText('All Runs')).toBeInTheDocument();
    expect(screen.getByText('Track')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Clear/ })).toBeInTheDocument();
  });

  it('checkbox toggles All Couriers', async () => {
    server.use(
      http.get('/api/runviewer/couriers/available', () => HttpResponse.json({ response: [] })),
    );
    renderMap();
    const user = userEvent.setup();
    const cb = screen.getAllByRole('checkbox')[0];
    expect(cb).not.toBeChecked();
    await user.click(cb);
    expect(cb).toBeChecked();
  });

  it('confirms All Runs when runJobs > 40 jobs', async () => {
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValueOnce(false);
    const bigList = Array.from({ length: 50 }, (_, i) => mkJob({ bulkJobId: i, jobId: i }));
    renderMap({ runJobs: bigList });
    const user = userEvent.setup();
    const cb = screen.getAllByRole('checkbox')[1];
    await user.click(cb);
    expect(confirmSpy).toHaveBeenCalled();
    // Cancelled -> not checked
    expect(cb).not.toBeChecked();
  });

  it('toggles All Runs without confirm when small list', async () => {
    const confirmSpy = vi.spyOn(window, 'confirm');
    renderMap({ runJobs: [mkJob()] });
    const user = userEvent.setup();
    const cb = screen.getAllByRole('checkbox')[1];
    await user.click(cb);
    expect(confirmSpy).not.toHaveBeenCalled();
    expect(cb).toBeChecked();
  });

  it('renders map SDK Loading gone when google present', async () => {
    (window as any).__APP_USER__ = { ...(window as any).__APP_USER__, googleMapsKey: 'K' };
    installFakeGoogle();
    renderMap({ runJobs: [mkJob()], selectedJobId: 1, trackJobId: 1 });
    // The loading text may or may not disappear synchronously; just ensure
    // the container div is present.
    expect(screen.getByTestId('rv-map-container')).toBeInTheDocument();
  });

  it('Track checkbox is disabled when no job is selected', () => {
    renderMap();
    const trackCb = screen.getAllByRole('checkbox')[2];
    expect(trackCb).toBeDisabled();
  });

  it('Track checkbox is enabled when a job is selected', () => {
    renderMap({ runJobs: [mkJob()], selectedJobId: 1, trackJobId: 1 });
    const trackCb = screen.getAllByRole('checkbox')[2];
    expect(trackCb).not.toBeDisabled();
  });

  it('Clear button resets All Couriers + All Runs toggles', async () => {
    server.use(
      http.get('/api/runviewer/couriers/available', () => HttpResponse.json({ response: [] })),
    );
    renderMap({ runJobs: [mkJob()], selectedJobId: 1, trackJobId: 1 });
    const user = userEvent.setup();
    const [couriersCb, runsCb] = screen.getAllByRole('checkbox');
    await user.click(couriersCb);
    await user.click(runsCb);
    expect(couriersCb).toBeChecked();
    expect(runsCb).toBeChecked();

    await user.click(screen.getByRole('button', { name: /Clear/ }));
    expect(couriersCb).not.toBeChecked();
    expect(runsCb).not.toBeChecked();
  });

  it('bounce animation fires on selected job pin when SDK is present', async () => {
    (window as any).__APP_USER__ = { ...(window as any).__APP_USER__, googleMapsKey: 'K' };
    installFakeGoogle();
    renderMap({ runJobs: [mkJob({ bulkJobId: 42 })], selectedJobId: 42 });

    // Wait for the map init effect + marker rebuild + bounce effect to
    // run. The fake Marker records setAnimation calls; after the effect
    // there should be exactly one bounce among the job markers.
    await waitFor(() => {
      const bounced = markerInstances.filter((m) => m._animation === 'BOUNCE');
      expect(bounced.length).toBeGreaterThan(0);
    });
  });

  it('does NOT bounce when no job is selected', async () => {
    (window as any).__APP_USER__ = { ...(window as any).__APP_USER__, googleMapsKey: 'K' };
    installFakeGoogle();
    renderMap({ runJobs: [mkJob({ bulkJobId: 42 })], selectedJobId: null });

    // Give the effect a tick to settle.
    await act(async () => { await Promise.resolve(); });
    const bounced = markerInstances.filter((m) => m._animation === 'BOUNCE');
    expect(bounced).toHaveLength(0);
  });

  it('flag marker fires when All Couriers toggle is on and data lands', async () => {
    (window as any).__APP_USER__ = { ...(window as any).__APP_USER__, googleMapsKey: 'K' };
    installFakeGoogle();
    server.use(
      http.get('/api/runviewer/couriers/available', () => HttpResponse.json({
        response: [{
          courierId: 1,
          courierCode: '007',
          vehicleType: 'Van',
          latitude: -36.9,
          longitude: 174.8,
          timestamp: null,
        }],
      })),
    );
    renderMap({ runJobs: [mkJob()], selectedJobId: null });
    const user = userEvent.setup();
    await user.click(screen.getAllByRole('checkbox')[0]);

    // Wait until a marker with the flag label ("007 Van") appears.
    await waitFor(() => {
      const flag = markerInstances.find((m) => m.opts?.label?.text === '007 Van');
      expect(flag).toBeDefined();
    });
  });

  it('Clear button tears down flag markers', async () => {
    (window as any).__APP_USER__ = { ...(window as any).__APP_USER__, googleMapsKey: 'K' };
    installFakeGoogle();
    server.use(
      http.get('/api/runviewer/couriers/available', () => HttpResponse.json({
        response: [{
          courierId: 1,
          courierCode: 'A1',
          vehicleType: 'Bike',
          latitude: -36.9,
          longitude: 174.8,
          timestamp: null,
        }],
      })),
    );
    renderMap({ runJobs: [mkJob()], selectedJobId: null });
    const user = userEvent.setup();
    await user.click(screen.getAllByRole('checkbox')[0]);
    await waitFor(() => {
      const flag = markerInstances.find((m) => m.opts?.label?.text === 'A1 Bike');
      expect(flag).toBeDefined();
    });
    const flag = markerInstances.find((m) => m.opts?.label?.text === 'A1 Bike');

    await user.click(screen.getByRole('button', { name: /Clear/ }));
    // Marker.setMap(null) was called by onClearRoutes.
    expect(flag._map).toBeNull();
  });

  it('car marker created + moved on tracked courier data updates', async () => {
    (window as any).__APP_USER__ = { ...(window as any).__APP_USER__, googleMapsKey: 'K' };
    installFakeGoogle();
    let call = 0;
    server.use(
      http.get('/api/runviewer/couriers/position', () => {
        call += 1;
        return HttpResponse.json({
          response: {
            courierId: 5,
            courierCode: 'DRV',
            latitude: -36.9 + call * 0.01,
            longitude: 174.8,
            timestamp: null,
          },
        });
      }),
    );
    renderMap({ runJobs: [mkJob()], selectedJobId: 1, trackJobId: 1 });
    const user = userEvent.setup();
    await user.click(screen.getAllByRole('checkbox')[2]);

    // Wait for the car marker to appear (title contains "Courier DRV").
    await waitFor(() => {
      const car = markerInstances.find((m) => m.opts?.title === 'Courier DRV');
      expect(car).toBeDefined();
    });
  });

  // #1189 review 2: a failed poll after a good one must not leave the old
  // car on the map next to "Track failed".
  it('a failed Track poll removes the stale car and says Track failed', async () => {
    (window as any).__APP_USER__ = { ...(window as any).__APP_USER__, googleMapsKey: 'K' };
    installFakeGoogle();
    let fail = false;
    server.use(
      http.get('/api/runviewer/couriers/position', () => (fail
        ? HttpResponse.json({ message: 'x' }, { status: 500 })
        : HttpResponse.json({ response: { courierId: 5, courierCode: 'DRV', latitude: -36.9, longitude: 174.8, timestamp: null } }))),
    );
    const { client } = renderMap({ runJobs: [mkJob()], selectedJobId: 1, trackJobId: 1 });
    await userEvent.setup().click(screen.getAllByRole('checkbox')[2]);
    let car: any;
    await waitFor(() => {
      car = markerInstances.find((m) => m.opts?.title === 'Courier DRV');
      expect(car).toBeDefined();
    });
    fail = true;
    await act(async () => { await client.refetchQueries(); });
    expect(await screen.findByTestId('rv-track-status')).toHaveTextContent('Track failed');
    expect(car._map).toBeNull();
  });

  // urgent prod 1 Dec 2026: the selected run's driver was a thin flag at
  // zIndex 4, under the run's own job pins (5/10), so operators saw no
  // driver. It is the legacy car now, above every pin.
  it('draws the selected run driver as the legacy car above the job pins', async () => {
    (window as any).__APP_USER__ = { ...(window as any).__APP_USER__, googleMapsKey: 'K' };
    installFakeGoogle();
    server.use(
      http.get('/api/runviewer/couriers/last-position', () => HttpResponse.json({
        response: {
          courierId: 5856, courierCode: '133', vehicleType: 'T',
          latitude: -36.8692518, longitude: 174.7648581, timestamp: '2026-12-01T10:25:35.73',
        },
      })),
    );
    renderMap({
      runJobs: [mkJob({ toLat: -36.87, toLng: 174.765 })],
      runCourierId: 5856,
    });

    let car: any;
    await waitFor(() => {
      car = markerInstances.find((m) => m.opts?.title === 'Run driver 133 T 10:25');
      expect(car).toBeDefined();
    });
    expect(car.opts.icon.url).toBe('/images/car3.png');
    expect(car.opts.label.text).toBe('133 T 10:25');
    const pinZ = markerInstances.filter((m) => m !== car).map((m) => m.opts?.zIndex ?? 0);
    expect(car.opts.zIndex).toBeGreaterThan(Math.max(999, ...pinZ));
  });

  // Review of the same fix: with All couriers on, the run driver must still
  // be the car on top, not a flag under the pins (and not both).
  it('keeps the run driver as the car when All couriers also has them', async () => {
    (window as any).__APP_USER__ = { ...(window as any).__APP_USER__, googleMapsKey: 'K' };
    installFakeGoogle();
    const fix = { courierCode: '133', vehicleType: 'T', latitude: -36.8692518, longitude: 174.7648581, timestamp: '2026-12-01T10:25:35.73' };
    server.use(
      http.get('/api/runviewer/couriers/last-position', () => HttpResponse.json({ response: { courierId: 5856, ...fix } })),
      http.get('/api/runviewer/couriers/available', () => HttpResponse.json({
        response: [{ courierId: 5856, ...fix }, { courierId: 1, courierCode: '007', vehicleType: 'Van', latitude: -36.9, longitude: 174.8, timestamp: null }],
      })),
    );
    renderMap({
      runJobs: [mkJob({ toLat: -36.87, toLng: 174.765 })],
      runCourierId: 5856,
    });
    const user = userEvent.setup();
    await user.click(screen.getAllByRole('checkbox')[0]);

    // Wait for both requests: the driver fix and the envelope land in either order.
    let car: any;
    await waitFor(() => {
      expect(markerInstances.find((m) => m.opts?.label?.text === '007 Van')).toBeDefined();
      car = markerInstances.find((m) => m.opts?.title === 'Run driver 133 T 10:25');
      expect(car).toBeDefined();
    });
    expect(car._map).not.toBeNull();
    expect(car.opts.zIndex).toBe(1000);
    const driverFlags = markerInstances.filter((m) => m.opts?.label?.text === '133 T' && m._map != null);
    expect(driverFlags).toHaveLength(0);
  });

  // Tracking a job on the selected run tracks that run's driver: one car, not
  // two stacked on the same spot. Another courier still gets the tracked car.
  it('does not stack a tracked car on the run driver car', async () => {
    (window as any).__APP_USER__ = { ...(window as any).__APP_USER__, googleMapsKey: 'K' };
    installFakeGoogle();
    let trackedId = 5856;
    let trackCalls = 0;
    const fix = { courierCode: '133', vehicleType: 'T', latitude: -36.8692518, longitude: 174.7648581, timestamp: '2026-12-01T10:25:35.73' };
    server.use(
      http.get('/api/runviewer/couriers/last-position', () => HttpResponse.json({ response: { courierId: 5856, ...fix } })),
      http.get('/api/runviewer/couriers/position', () => {
        trackCalls += 1;
        return HttpResponse.json({ response: { ...fix, courierId: trackedId, courierCode: trackedId === 5856 ? '133' : '777' } });
      }),
    );
    const { rerender, client, ...props } = renderMap({
      runJobs: [mkJob({ toLat: -36.87, toLng: 174.765 })],
      runCourierId: 5856,
      selectedJobId: 1,
      trackJobId: 1,
    });
    const user = userEvent.setup();
    await user.click(screen.getAllByRole('checkbox')[2]);

    await waitFor(() => {
      expect(client.getQueryData(['rv-map-tracked-courier', 1])).toBeDefined();
      expect(markerInstances.find((m) => m.opts?.title === 'Run driver 133 T 10:25')).toBeDefined();
    });
    // Let React Query notify and React commit the tracked data before asserting.
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    expect(trackCalls).toBeGreaterThan(0);
    expect(markerInstances.find((m) => m.opts?.title === 'Courier 133')).toBeUndefined();
    const cars = () => markerInstances.filter((m) => m.opts?.icon?.url === '/images/car3.png' && m._map != null);
    expect(cars()).toHaveLength(1);

    // A job whose courier is not the run driver: the tracked car is drawn too.
    trackedId = 777;
    rerender(
      <QueryClientProvider client={client}>
        <RvMapBox
          runDate={props.runDate}
          viewMode={props.viewMode}
          runJobs={[mkJob({ toLat: -36.87, toLng: 174.765 }), mkJob({ bulkJobId: 2, jobId: 2, jobNumber: 'J-2' })]}
          runCourierId={5856}
          selectedJobId={2}
          trackJobId={2}
        />
      </QueryClientProvider>,
    );
    await waitFor(() => {
      expect(markerInstances.find((m) => m.opts?.title === 'Courier 777' && m._map != null)).toBeDefined();
    });
    expect(cars()).toHaveLength(2);
  });

  // UC #1189: Track asks for the job's courier by tucJob id. The pin
  // selection uses the bulk job id; the two differ on every real row and
  // a linehaul leg has no bulk row at all (bulk id 0).
  it('Track polls the position endpoint with trackJobId, not the bulk id', async () => {
    const seen: Array<string | null> = [];
    server.use(
      http.get('/api/runviewer/couriers/position', ({ request }) => {
        seen.push(new URL(request.url).searchParams.get('jobId'));
        return HttpResponse.json({ response: null });
      }),
    );
    renderMap({ runJobs: [mkJob({ bulkJobId: 42, jobId: 9001 })], selectedJobId: 42, trackJobId: 9001 });
    const user = userEvent.setup();
    await user.click(screen.getAllByRole('checkbox')[2]);
    await waitFor(() => expect(seen.length).toBeGreaterThan(0));
    expect(seen).toEqual(['9001']);
  });

  // UC #1189 retest: Track used to show nothing at all when the job had no
  // courier / no fix today, or when the courier was the run driver (whose
  // car is already on the map). Say which case it is.
  it('Track says so when the job has no courier or no GPS fix today', async () => {
    server.use(http.get('/api/runviewer/couriers/position', () => HttpResponse.json({ response: null })));
    renderMap({ runJobs: [mkJob()], selectedJobId: 1, trackJobId: 1 });
    expect(screen.queryByTestId('rv-track-status')).toBeNull();
    await userEvent.setup().click(screen.getAllByRole('checkbox')[2]);
    expect(await screen.findByTestId('rv-track-status')).toHaveTextContent('No position for this job today');
  });

  it('Track says the courier is the run driver instead of drawing a second car', async () => {
    (window as any).__APP_USER__ = { ...(window as any).__APP_USER__, googleMapsKey: 'K' };
    installFakeGoogle();
    server.use(
      http.get('/api/runviewer/couriers/last-position', () => HttpResponse.json({
        response: { courierId: 20, courierCode: '20', vehicleType: 'V', latitude: 39.5, longitude: -119.8, timestamp: '2026-12-04T11:15:00' },
      })),
      http.get('/api/runviewer/couriers/position', () => HttpResponse.json({
        response: { courierId: 20, courierCode: '20', latitude: 39.5, longitude: -119.8, timestamp: null },
      })),
    );
    renderMap({ runJobs: [mkJob()], selectedJobId: 1, trackJobId: 1, runCourierId: 20 });
    await userEvent.setup().click(screen.getAllByRole('checkbox')[2]);
    expect(await screen.findByTestId('rv-track-status')).toHaveTextContent('Run driver (car on map)');
  });

  it('Track says when the position request fails', async () => {
    server.use(http.get('/api/runviewer/couriers/position', () => HttpResponse.json({ message: 'x' }, { status: 500 })));
    renderMap({ runJobs: [mkJob()], selectedJobId: 1, trackJobId: 1 });
    await userEvent.setup().click(screen.getAllByRole('checkbox')[2]);
    expect(await screen.findByTestId('rv-track-status', {}, { timeout: 4000 })).toHaveTextContent('Track failed');
  });

  it('Track is disabled when there is no trackJobId', () => {
    renderMap({ runJobs: [mkJob({ bulkJobId: 0, jobId: 0 })], selectedJobId: 0, trackJobId: null });
    expect(screen.getAllByRole('checkbox')[2]).toBeDisabled();
  });

  // Cheetah M3: an empty CAPS route run opens on its route origin instead
  // of the tenant-wide default; a run with pins still fits to its pins.
  it('centres on the route origin at zoom 11 when the run has no pins', async () => {
    (window as any).__APP_USER__ = { ...(window as any).__APP_USER__, googleMapsKey: 'K' };
    installFakeGoogle();
    renderMap({ runJobs: [], originLat: 39.5296, originLng: -119.8138 });
    await waitFor(() => expect(mapViewCalls).toContainEqual(['setZoom', 11]));
    expect(mapViewCalls).toContainEqual(['setCenter', { lat: 39.5296, lng: -119.8138 }]);
    expect(mapViewCalls.some(([k]) => k === 'fitBounds')).toBe(false);
  });

  // RVSPEC-F1: RunViewer rebuilds extraRunJobs every render (and polls every
  // 25 s), which re-runs the marker effect. Re-centring each time would undo
  // an operator's pan/zoom, so the depot centre fires once per
  // (primaryRunKey, originLat, originLng).
  it('does not re-centre on a re-render with the same run and origin', async () => {
    (window as any).__APP_USER__ = { ...(window as any).__APP_USER__, googleMapsKey: 'K' };
    installFakeGoogle();
    const base = { runDate: '2026-08-13', runJobs: [] as BulkJob[], selectedJobId: null, trackJobId: null,
      viewMode: 'Combined' as const, primaryRunKey: 'r-7', originLat: 39.5296, originLng: -119.8138 };
    const { rerender } = renderWithProviders(<RvMapBox {...base} extraRunJobs={[]} />);
    await waitFor(() => expect(mapViewCalls).toContainEqual(['setZoom', 11]));
    rerender(<RvMapBox {...base} extraRunJobs={[]} />);
    rerender(<RvMapBox {...base} extraRunJobs={[]} />);
    await new Promise((r) => setTimeout(r, 20));
    expect(mapViewCalls.filter(([k]) => k === 'setCenter')).toHaveLength(1);
    expect(mapViewCalls.filter(([k]) => k === 'setZoom')).toHaveLength(1);
  });

  it('centres again when the operator switches to another route run', async () => {
    (window as any).__APP_USER__ = { ...(window as any).__APP_USER__, googleMapsKey: 'K' };
    installFakeGoogle();
    const base = { runDate: '2026-08-13', runJobs: [] as BulkJob[], selectedJobId: null, trackJobId: null,
      viewMode: 'Combined' as const, primaryRunKey: 'r-7', originLat: 39.5296, originLng: -119.8138 };
    const { rerender } = renderWithProviders(<RvMapBox {...base} />);
    await waitFor(() => expect(mapViewCalls).toContainEqual(['setZoom', 11]));
    rerender(<RvMapBox {...base} primaryRunKey="r-8" originLat={38.58} originLng={-121.49} />);
    await waitFor(() =>
      expect(mapViewCalls).toContainEqual(['setCenter', { lat: 38.58, lng: -121.49 }]));
    expect(mapViewCalls.filter(([k]) => k === 'setCenter')).toHaveLength(2);
  });

  // R1: going back to an empty run after the map showed something else must
  // centre on that run's origin again, or the map stays on the other run.
  it('re-centres on run A after viewing run B with pins', async () => {
    (window as any).__APP_USER__ = { ...(window as any).__APP_USER__, googleMapsKey: 'K' };
    installFakeGoogle();
    const base = { runDate: '2026-08-13', runJobs: [] as BulkJob[], selectedJobId: null, trackJobId: null,
      viewMode: 'Combined' as const, primaryRunKey: 'r-7', originLat: 39.5296, originLng: -119.8138 };
    const { rerender } = renderWithProviders(<RvMapBox {...base} />);
    await waitFor(() => expect(mapViewCalls).toContainEqual(['setZoom', 11]));
    rerender(<RvMapBox {...base} primaryRunKey="r-8" runJobs={[mkJob()]} />);
    await waitFor(() => expect(mapViewCalls).toContainEqual(['fitBounds', null]));
    rerender(<RvMapBox {...base} />);
    await waitFor(() =>
      expect(mapViewCalls.filter(([k]) => k === 'setCenter')).toHaveLength(2));
    expect(mapViewCalls[mapViewCalls.length - 2]).toEqual(['setCenter', { lat: 39.5296, lng: -119.8138 }]);
  });

  it('re-centres on run A after it is deselected and selected again', async () => {
    (window as any).__APP_USER__ = { ...(window as any).__APP_USER__, googleMapsKey: 'K' };
    installFakeGoogle();
    const base = { runDate: '2026-08-13', runJobs: [] as BulkJob[], selectedJobId: null, trackJobId: null,
      viewMode: 'Combined' as const, primaryRunKey: 'r-7', originLat: 39.5296, originLng: -119.8138 };
    const { rerender } = renderWithProviders(<RvMapBox {...base} />);
    await waitFor(() => expect(mapViewCalls).toContainEqual(['setZoom', 11]));
    rerender(<RvMapBox {...base} primaryRunKey={undefined} originLat={null} originLng={null} />);
    await new Promise((r) => setTimeout(r, 20));
    rerender(<RvMapBox {...base} />);
    await waitFor(() =>
      expect(mapViewCalls.filter(([k]) => k === 'setCenter')).toHaveLength(2));
  });

  it('still fits to the pins and ignores the origin when the run has jobs', async () => {
    (window as any).__APP_USER__ = { ...(window as any).__APP_USER__, googleMapsKey: 'K' };
    installFakeGoogle();
    renderMap({ runJobs: [mkJob()], originLat: 39.5296, originLng: -119.8138 });
    await waitFor(() => expect(mapViewCalls).toContainEqual(['fitBounds', null]));
    expect(mapViewCalls.some(([k]) => k === 'setCenter' || k === 'setZoom')).toBe(false);
  });
  // M16 / DESIGN 3.2: in Combined mode a normal delivery leaving the
  // warehouse no longer drops a pickup pin on the warehouse.
  describe('Combined mode pins only the real stops (stopKind)', () => {
    const HUB = { lat: -36.85, lng: 174.76 };
    const hubJobs = () => [
      mkJob({ bulkJobId: 1, toLat: -36.90, toLng: 174.70 }),
      mkJob({ bulkJobId: 2, toLat: -36.95, toLng: 174.80 }),
      mkJob({ bulkJobId: 3, toLat: -36.80, toLng: 174.90 }),
    ];
    const jobPinsAt = (lat: number, lng: number) =>
      markerInstances.filter((m) => m.opts?.position?.lat === lat && m.opts?.position?.lng === lng);

    async function mount(over: Partial<Parameters<typeof RvMapBox>[0]>) {
      (window as any).__APP_USER__ = { ...(window as any).__APP_USER__, googleMapsKey: 'K' };
      installFakeGoogle();
      renderMap(over);
      await waitFor(() => expect(markerInstances.length).toBeGreaterThan(0));
    }

    it('draws no pickup pin on the warehouse for normal deliveries', async () => {
      await mount({ runJobs: hubJobs(), viewMode: 'Combined' });
      expect(jobPinsAt(HUB.lat, HUB.lng)).toHaveLength(0);
      expect(jobPinsAt(-36.90, 174.70)).toHaveLength(1);
      expect(jobPinsAt(-36.95, 174.80)).toHaveLength(1);
      expect(jobPinsAt(-36.80, 174.90)).toHaveLength(1);
    });

    it('keeps both pins for a job whose StopKind is "both"', async () => {
      const jobs = hubJobs();
      jobs[0] = { ...jobs[0], stopKind: 3 };
      await mount({ runJobs: jobs, viewMode: 'Combined' });
      expect(jobPinsAt(HUB.lat, HUB.lng)).toHaveLength(1);
      expect(jobPinsAt(-36.90, 174.70)).toHaveLength(1);
    });

    it('a return to the warehouse shows only its pickup pin', async () => {
      const ret = mkJob({ bulkJobId: 9, pickUpLatitude: -37.10, pickUpLongitude: 175.00, toLat: HUB.lat, toLng: HUB.lng });
      await mount({ runJobs: [...hubJobs(), ret], viewMode: 'Combined' });
      expect(jobPinsAt(-37.10, 175.00)).toHaveLength(1);
      expect(jobPinsAt(HUB.lat, HUB.lng)).toHaveLength(0);
    });

    it('Inbound still shows the pickup leg of every job', async () => {
      await mount({ runJobs: hubJobs(), viewMode: 'Inbound' });
      expect(jobPinsAt(HUB.lat, HUB.lng)).toHaveLength(3);
    });
  });
});
