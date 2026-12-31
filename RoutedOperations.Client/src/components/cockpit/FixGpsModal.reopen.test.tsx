import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { http, HttpResponse } from 'msw';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';
import { MantineProvider } from '@mantine/core';
import { server } from '@/test/server';
import { AuthProvider } from '@/context/AuthContext';
import { dfrntCssVariablesResolver, dfrntTheme } from '@/styles/mantineTheme';
import { tenantMapCentre } from '@/lib/mapDefaults';
import { addressService, type ReverseGeocodeResponse } from '@/services/addressService';
import { FixGpsModal } from './FixGpsModal';
import type { BulkJob } from '@/types';

// Bug 1 (card kevin-route-builder-gps-print-2026-12-18): the Fix GPS map was
// blank on every open after the first. The modal body lives in a Mantine
// Portal that attaches its node after the opening commit, so the map init
// effect saw a null container and never re-ran.
//
// WHY A PRODUCTION-ENV PROVIDER. renderWithProviders and the global setup use
// MantineProvider env="test", which renders modal content inline with no
// Portal and no Transition. Under that env the ref is always set and these
// tests stay green on the broken code. The default env below brings the real
// Portal + Transition back; it is the inner provider, so it wins.

const maps: any[] = [];
const markers: any[] = [];
const g = {
  maps: {
    Map: vi.fn(function (this: any, el: HTMLElement, opts: any) {
      this.el = el;
      this.connected = el.isConnected;
      this.opts = opts;
      this.setCenter = vi.fn();
      this.setZoom = vi.fn();
      this.listeners = {} as Record<string, (e: unknown) => void>;
      this.addListener = vi.fn((name: string, fn: (e: unknown) => void) => {
        this.listeners[name] = fn;
        return { remove: vi.fn() };
      });
      maps.push(this);
    }),
    Marker: vi.fn(function (this: any, opts: any) {
      this.opts = opts;
      this.setMap = vi.fn();
      this.listeners = {} as Record<string, (e: unknown) => void>;
      this.addListener = vi.fn((name: string, fn: (e: unknown) => void) => {
        this.listeners[name] = fn;
        return { remove: vi.fn() };
      });
      markers.push(this);
    }),
    MapTypeId: { ROADMAP: 'ROADMAP' },
    event: { clearInstanceListeners: vi.fn() },
  },
};

/** Markers still on the map (never had setMap(null) called). */
const liveMarkers = () => markers.filter((m) => !m.setMap.mock.calls.some((c: unknown[]) => c[0] === null));
const lastMap = () => maps[maps.length - 1];
const latLng = (lat: number, lng: number) => ({ latLng: { lat: () => lat, lng: () => lng } });

beforeEach(() => {
  (window as any).__APP_USER__ = {
    ...(window as any).__APP_USER__,
    googleMapsKey: 'fake-key',
    isUsTenant: false,
  };
  (window as any).google = g;
  maps.length = 0;
  markers.length = 0;
  vi.clearAllMocks();
});
afterEach(() => {
  delete (window as any).google;
});

function ProdEnv({ children }: { children?: ReactNode }) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return (
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <AuthProvider>
          <MantineProvider theme={dfrntTheme} forceColorScheme="light" cssVariablesResolver={dfrntCssVariablesResolver}>
            {children}
          </MantineProvider>
        </AuthProvider>
      </MemoryRouter>
    </QueryClientProvider>
  );
}

function makeJob(id: number, over: Partial<BulkJob> = {}): BulkJob {
  return {
    bulkJobId: id, jobNumber: `JOB-${id}`, bookDate: '2026-08-13', bookTime: '09:30:00', jobStatus: 0,
    clientId: 100, clientCode: 'ACME', amount: 0, speed: 10, speedName: null,
    fromCompany: null, fromAddress: '1 Sender St', fromSuburb: 'CBD', fromPostCode: 1010,
    toCompany: null, toAddress: `${id} Recipient Rd`, toSuburb: 'Ponsonby', toPostCode: 1011,
    size: 0, qty: 0, weight: 0, courierId: null, courierName: null, clientRefa: null, clientRefb: null,
    ourRef: null, notes: null,
    pickUpLatitude: '-36.84', pickUpLongitude: '174.76',
    deliveryLatitude: '-36.9', deliveryLongitude: '174.8',
    prebookJob: false, onHold: false, void: false, done: false,
    bulkRunId: null, runName: null, runOrder: null, multiboxParentId: null, parentId: null, regionId: null,
    barcode: null, okToLeave: null, contact: null, deliverToContact: null, deliverToPhone: null,
    trackingEmail: null, trackingMobile: null, proofOfDeliveryEmail: null, proofOfDeliveryMobile: null,
    scheduleId: null, scheduleName: null, scheduleWindowStart: null, scheduleWindowEnd: null, jobCubicM3: null,
    maxJobsPerRun: null, applyPickupCutoff: null, pickupCutoffHours: null, prefixRunName: null,
    postCodeMergeTo: null, runSequence: 0, bulkJobRunId: 0,
    ...over,
  };
}

/** CockpitPage.tsx:2004-2008 shape: open={gpsFixJob != null}, job nulled on close. */
function cockpitShape(job: BulkJob | null, onSave = vi.fn(async () => {}), defaultLeg?: 'ToAddress' | 'FromAddress') {
  return <FixGpsModal open={job != null} job={job} defaultLeg={defaultLeg} onClose={vi.fn()} onSave={onSave} />;
}

async function expectMapCount(n: number) {
  await waitFor(() => expect(maps.length).toBe(n));
  // Every map was built on a container that was in the document.
  expect(maps.every((m) => m.connected)).toBe(true);
}

describe('FixGpsModal re-open (production Mantine env)', () => {
  it('builds a map on every open: job A -> close -> job B -> close -> job B again', async () => {
    const a = makeJob(1);
    const b = makeJob(2, { deliveryLatitude: '-36.95', deliveryLongitude: '174.85' });
    const { rerender } = render(cockpitShape(a), { wrapper: ProdEnv });
    await expectMapCount(1);

    rerender(cockpitShape(null));
    rerender(cockpitShape(b));
    await expectMapCount(2);
    // The second map shows job B's pin, not a blank canvas.
    await waitFor(() => expect(liveMarkers().map((m) => m.opts.position)).toEqual([{ lat: -36.95, lng: 174.85 }]));

    rerender(cockpitShape(null));
    rerender(cockpitShape(b));
    await expectMapCount(3);
    // No duplicate construction once the open has settled.
    await new Promise((r) => setTimeout(r, 300));
    expect(maps.length).toBe(3);
  });

  it('five opens in a row with no refresh build five maps', async () => {
    const { rerender } = render(cockpitShape(null), { wrapper: ProdEnv });
    for (let i = 1; i <= 5; i++) {
      rerender(cockpitShape(makeJob(i)));
      await expectMapCount(i);
      rerender(cockpitShape(null));
    }
    await new Promise((r) => setTimeout(r, 300));
    expect(maps.length).toBe(5);
  });

  it('builds a map on reopen when the job is kept and only open toggles (transition path)', async () => {
    const job = makeJob(1);
    const props = { job, onClose: vi.fn(), onSave: vi.fn(async () => {}) };
    const { rerender } = render(<FixGpsModal open {...props} />, { wrapper: ProdEnv });
    await expectMapCount(1);
    rerender(<FixGpsModal open={false} {...props} />);
    // Let the 200 ms exit transition unmount the body.
    await new Promise((r) => setTimeout(r, 400));
    rerender(<FixGpsModal open {...props} />);
    await expectMapCount(2);
  });

  it('opens on the delivery pin at zoom 15 with one draggable marker', async () => {
    render(cockpitShape(makeJob(1)), { wrapper: ProdEnv });
    await waitFor(() => expect(liveMarkers()).toHaveLength(1));
    const marker = liveMarkers()[0];
    expect(marker.opts.position).toEqual({ lat: -36.9, lng: 174.8 });
    expect(marker.opts.draggable).toBe(true);
    expect(lastMap().setCenter).toHaveBeenLastCalledWith({ lat: -36.9, lng: 174.8 });
    expect(lastMap().setZoom).toHaveBeenLastCalledWith(15);
  });

  it('defaultLeg FromAddress opens on the pickup pin', async () => {
    render(cockpitShape(makeJob(1), undefined, 'FromAddress'), { wrapper: ProdEnv });
    await waitFor(() => expect(liveMarkers().map((m) => m.opts.position)).toEqual([{ lat: -36.84, lng: 174.76 }]));
    expect(lastMap().setCenter).toHaveBeenLastCalledWith({ lat: -36.84, lng: 174.76 });
  });

  it.each([
    ['null', null],
    ['empty', ''],
    ['zero', '0'],
  ])('a job with %s delivery coordinates opens on the tenant centre with no marker', async (_label, coord) => {
    render(cockpitShape(makeJob(1, { deliveryLatitude: coord, deliveryLongitude: coord })), { wrapper: ProdEnv });
    await expectMapCount(1);
    await new Promise((r) => setTimeout(r, 100));
    expect(markers).toHaveLength(0);
    expect(lastMap().opts.zoom).toBe(3);
    expect(lastMap().opts.center).toEqual(tenantMapCentre(false, (window as any).__APP_USER__.countryCode));
    expect(lastMap().setCenter).not.toHaveBeenCalled();
  });

  // Product decision: the current pin alone does not enable Apply, so an
  // untouched Apply cannot re-save the same coordinates. Moving the pin does.
  // The moved pin keeps the job's stored postcode unless HERE returns one, so
  // Apply never writes ParsePostCode('') = 0 over it (M0 report I-6).
  it.each([
    ['drag, HERE has no postcode', '1011', 'drag', { found: true, formattedAddress: 'Dragged', postCode: null }],
    ['drag, HERE not found', '1011', 'drag', { found: false }],
    ['drag, HERE returns a postcode', '1012', 'drag', { found: true, formattedAddress: 'Dragged', postCode: '1012' }],
    ['right-click, HERE not found', '1011', 'rightclick', { found: false }],
  ])('%s: Apply is disabled on the current pin, enabled after the move, saves postcode %s', async (_l, expectedPostCode, how, here) => {
    server.use(http.get('/api/address/reverse-geocode', () => HttpResponse.json(here)));
    const onSave = vi.fn(async () => {});
    render(cockpitShape(makeJob(42), onSave), { wrapper: ProdEnv });
    await waitFor(() => expect(liveMarkers()).toHaveLength(1));
    const apply = () => screen.getByRole('button', { name: /Apply to delivery/ });
    expect(apply()).toBeDisabled();

    act(() => {
      if (how === 'drag') liveMarkers()[0].listeners.dragend(latLng(-36.95, 174.85));
      else lastMap().listeners.rightclick(latLng(-36.95, 174.85));
    });
    await waitFor(() => expect(apply()).toBeEnabled());
    // The candidate marker replaced the current-pin marker: one marker. The
    // marker is swapped in an effect, which can run after Apply is enabled.
    await waitFor(() => expect(liveMarkers().map((m) => m.opts.position)).toEqual([{ lat: -36.95, lng: 174.85 }]));

    fireEvent.click(apply());
    await waitFor(() => expect(onSave).toHaveBeenCalledWith(42, 'ToAddress', '-36.95', '174.85', expectedPostCode));
  });

  it('right-click on a job with no pin, HERE found but no postcode: saves the stored postcode, not empty', async () => {
    server.use(http.get('/api/address/reverse-geocode', () =>
      HttpResponse.json({ found: true, formattedAddress: 'New build lot', postCode: null })));
    const onSave = vi.fn(async () => {});
    render(cockpitShape(makeJob(42, { deliveryLatitude: null, deliveryLongitude: null }), onSave), { wrapper: ProdEnv });
    await expectMapCount(1);
    act(() => { lastMap().listeners.rightclick(latLng(-36.95, 174.85)); });
    const apply = screen.getByRole('button', { name: /Apply to delivery/ });
    await waitFor(() => expect(apply).toBeEnabled());
    fireEvent.click(apply);
    await waitFor(() => expect(onSave).toHaveBeenCalledWith(42, 'ToAddress', '-36.95', '174.85', '1011'));
  });

  it('resets the leg on every open: a pickup fix does not leak into the next context-menu open', async () => {
    const job = makeJob(1);
    const { rerender } = render(cockpitShape(job, undefined, 'FromAddress'), { wrapper: ProdEnv });
    await waitFor(() => expect((screen.getByRole('radio', { name: 'Pickup' }) as HTMLInputElement).checked).toBe(true));
    rerender(cockpitShape(null));
    rerender(cockpitShape(job));
    await waitFor(() => expect((screen.getByRole('radio', { name: 'Delivery' }) as HTMLInputElement).checked).toBe(true));
    expect(screen.getByRole('button', { name: /Apply to delivery/ })).toBeInTheDocument();
  });

  it('with defaultLeg set, the operator can still switch legs while open', async () => {
    render(cockpitShape(makeJob(1), undefined, 'FromAddress'), { wrapper: ProdEnv });
    const delivery = await screen.findByRole('radio', { name: 'Delivery' });
    fireEvent.click(delivery);
    await new Promise((r) => setTimeout(r, 100));
    expect((screen.getByRole('radio', { name: 'Delivery' }) as HTMLInputElement).checked).toBe(true);
    // And the map follows the leg to the delivery pin.
    await waitFor(() => expect(liveMarkers().map((m) => m.opts.position)).toEqual([{ lat: -36.9, lng: 174.8 }]));
  });

  it('clears Google Maps listeners on the map when the modal closes', async () => {
    const { rerender } = render(cockpitShape(makeJob(1)), { wrapper: ProdEnv });
    await expectMapCount(1);
    const built = lastMap();
    rerender(cockpitShape(null));
    await waitFor(() => expect(g.maps.event.clearInstanceListeners).toHaveBeenCalledWith(built));
  });
});

// Review C-1: a HERE answer that arrives after the operator moved on (leg
// toggle, close, another job) must not become the candidate, or Apply writes
// the old leg's / old job's coordinates onto the new one.
describe('FixGpsModal stale geocode responses (production Mantine env)', () => {
  const spies: Array<{ mockRestore: () => void }> = [];
  afterEach(() => { spies.splice(0).forEach((s) => s.mockRestore()); });

  function deferred<T>() {
    let resolve!: (v: T) => void;
    const promise = new Promise<T>((r) => { resolve = r; });
    return { promise, resolve };
  }
  function deferReverse() {
    const d = deferred<ReverseGeocodeResponse>();
    const spy = vi.spyOn(addressService, 'reverseGeocode').mockImplementation(() => d.promise);
    spies.push(spy);
    return d;
  }
  const settle = async (resolve: () => void) => {
    await act(async () => { resolve(); await new Promise((r) => setTimeout(r, 50)); });
  };
  const draggedAt = () => liveMarkers().filter((m) => m.opts.position.lat === -36.95 && m.opts.position.lng === 174.85);

  it('drag the delivery pin, flip to Pickup before HERE answers: the late answer is dropped', async () => {
    const here = deferReverse();
    render(cockpitShape(makeJob(1)), { wrapper: ProdEnv });
    await waitFor(() => expect(liveMarkers()).toHaveLength(1));
    act(() => { liveMarkers()[0].listeners.dragend(latLng(-36.95, 174.85)); });
    fireEvent.click(screen.getByRole('radio', { name: 'Pickup' }));
    await waitFor(() => expect(liveMarkers().map((m) => m.opts.position)).toEqual([{ lat: -36.84, lng: 174.76 }]));

    await settle(() => here.resolve({ found: true, formattedAddress: 'Dragged', postCode: '1012' }));
    expect(screen.getByRole('button', { name: /Apply to pickup/ })).toBeDisabled();
    expect(draggedAt()).toHaveLength(0);
  });

  it('CockpitPage shape: drag on J-1, close, open J-2, then HERE answers: Apply stays disabled on J-2', async () => {
    const here = deferReverse();
    const { rerender } = render(cockpitShape(makeJob(1)), { wrapper: ProdEnv });
    await waitFor(() => expect(liveMarkers()).toHaveLength(1));
    act(() => { liveMarkers()[0].listeners.dragend(latLng(-36.95, 174.85)); });
    rerender(cockpitShape(null));
    rerender(cockpitShape(makeJob(2, { deliveryLatitude: '-36.97', deliveryLongitude: '174.87' })));
    await expectMapCount(2);
    await waitFor(() => expect(liveMarkers().map((m) => m.opts.position)).toEqual([{ lat: -36.97, lng: 174.87 }]));

    await settle(() => here.resolve({ found: true, formattedAddress: 'Dragged on J-1', postCode: '1012' }));
    expect(screen.getByRole('button', { name: /Apply to delivery/ })).toBeDisabled();
    expect(draggedAt()).toHaveLength(0);
  });

  it('search, close and reopen before HERE answers: no candidate, and Search is not stuck', async () => {
    const here = deferred<ReverseGeocodeResponse>();
    spies.push(vi.spyOn(addressService, 'forwardGeocode').mockImplementation(() => here.promise));
    const job = makeJob(1);
    const { rerender } = render(cockpitShape(job), { wrapper: ProdEnv });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Search' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    expect(screen.getByRole('button', { name: 'Searching...' })).toBeDisabled();

    rerender(cockpitShape(null));
    rerender(cockpitShape(job));
    // The new open is usable before the old search answers.
    await waitFor(() => expect(screen.getByRole('button', { name: 'Search' })).toBeEnabled());

    await settle(() => here.resolve({ found: true, lat: -36.95, lng: 174.85, formattedAddress: 'Searched', postCode: '1012' }));
    expect(screen.queryByText('Found:')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Apply to delivery/ })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Search' })).toBeEnabled();
    expect(draggedAt()).toHaveLength(0);
  });

  // Review D-3: proves the drag postcode fix without the current-pin marker.
  // The dragged marker is a right-click candidate that already holds HERE's
  // '1012'; the job's stored postcode is 1011, so '1012' also proves the drag
  // kept the candidate's postcode rather than falling back to the job's.
  it.each([
    ['empty string', ''],
    ['null', null],
  ])('no pin: right-click (HERE 1012) then drag (HERE postcode %s) saves 1012, not empty', async (_l, dragPostCode) => {
    const spy = vi.spyOn(addressService, 'reverseGeocode')
      .mockResolvedValueOnce({ found: true, formattedAddress: 'Lot 1', postCode: '1012' })
      .mockResolvedValueOnce({ found: true, formattedAddress: 'Lot 2', postCode: dragPostCode });
    spies.push(spy);
    const onSave = vi.fn(async () => {});
    render(cockpitShape(makeJob(42, { deliveryLatitude: null, deliveryLongitude: null }), onSave), { wrapper: ProdEnv });
    await expectMapCount(1);
    act(() => { lastMap().listeners.rightclick(latLng(-36.95, 174.85)); });
    await waitFor(() => expect(liveMarkers().map((m) => m.opts.position)).toEqual([{ lat: -36.95, lng: 174.85 }]));

    act(() => { liveMarkers()[0].listeners.dragend(latLng(-36.96, 174.86)); });
    await waitFor(() => expect(liveMarkers().map((m) => m.opts.position)).toEqual([{ lat: -36.96, lng: 174.86 }]));
    expect(spy).toHaveBeenCalledTimes(2);

    fireEvent.click(screen.getByRole('button', { name: /Apply to delivery/ }));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith(42, 'ToAddress', '-36.96', '174.86', '1012'));
  });
});
