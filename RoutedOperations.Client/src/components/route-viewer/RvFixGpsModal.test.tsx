import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '@/test/server';
import { renderWithProviders } from '@/test/renderWithProviders';
import { RvFixGpsModal, toFixGpsJob } from './RvFixGpsModal';
import type { BulkJob } from '../../services/routeViewerService';

// Part 6 R3: Route Viewer "Update GPS..." now opens FixGpsModal through
// RvFixGpsModal. The save must send POST /api/runviewer/jobs/gps with the
// same body RvGpsEditModal sent for the same job, because that endpoint
// (RVW_stpUpdateBulkJobPickupAddress / ...DeliveryAddress) is the only place
// Route Viewer persists an address correction.
//
// FIXTURE. One row of GET /api/runviewer/runs/{id}/jobs as the API sends it:
// RouteViewerRunService.MapRawBulkJobRowToDto fills PickUpLatitude /
// PickUpLongitude and ToLat / ToLng (decimals, so JSON numbers) and
// From/ToPostCode (int). BulkJobDto has no DeliveryLatitude, so the key is
// absent from the row, and the delivery pin is only in toLat / toLng.
const runJobsRow = {
  jobId: 5512345,
  bulkJobId: 881234,
  parentJobId: null,
  jobNumber: '5512345',
  clientCode: 'ACME',
  clientId: 100,
  fromAddress: '1 A St',
  toAddress: '2 B St',
  fromSuburb: 'Ponsonby',
  toSuburb: 'Grey Lynn',
  pickUpLatitude: -36.851234,
  pickUpLongitude: 174.761234,
  toLat: -36.861234,
  toLng: 174.771234,
  fromPostCode: 1011,
  toPostCode: 1021,
  speed: 'CORT',
  speedID: 1,
  courierId: null,
  courierCode: null,
  courierName: null,
} as unknown as BulkJob;

const markers: any[] = [];
const g = {
  maps: {
    Map: vi.fn(function (this: any) {
      this.setCenter = vi.fn();
      this.setZoom = vi.fn();
      this.setOptions = vi.fn();
      this.addListener = vi.fn(() => ({ remove: vi.fn() }));
    }),
    Marker: vi.fn(function (this: any, opts: any) {
      this.opts = opts;
      this.setMap = vi.fn();
      this.setPosition = vi.fn();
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

let bodies: unknown[] = [];
beforeEach(() => {
  (window as any).__APP_USER__ = { ...(window as any).__APP_USER__, googleMapsKey: 'fake-key', isUsTenant: false };
  (window as any).google = g;
  markers.length = 0;
  bodies = [];
  vi.clearAllMocks();
  server.use(
    http.post('/api/runviewer/jobs/gps', async ({ request }) => {
      bodies.push(await request.json());
      return HttpResponse.json({ response: 'ok' });
    }),
    http.get('/api/address/reverse-geocode', () => HttpResponse.json({ found: false })),
  );
});
afterEach(() => {
  delete (window as any).google;
});

async function saveNewModal(leg: 'pickup' | 'delivery') {
  const onSaved = vi.fn();
  const view = renderWithProviders(<RvFixGpsModal job={runJobsRow} leg={leg} onClose={vi.fn()} onSaved={onSaved} />);
  fireEvent.click(screen.getByRole('button', { name: leg === 'pickup' ? 'Apply to pickup' : 'Apply to delivery' }));
  await waitFor(() => expect(onSaved).toHaveBeenCalled());
  view.unmount();
  return bodies.pop();
}

describe('RvFixGpsModal', () => {
  // Expected bodies = what RvGpsEditModal.save() sent for this row with no
  // edits (stored address / suburb, parseInt postcode, stored pin as
  // numbers, toLat / toLng for delivery). Before RvGpsEditModal was deleted
  // this test rendered both modals and compared the two captured bodies; it
  // passed for both legs (scratch m17_vitest_parity_vs_old_modal.txt).
  it.each([
    ['pickup', { bulkJobId: 881234, leg: 'pickup', address: '1 A St', suburb: 'Ponsonby', postCode: 1011, latitude: -36.851234, longitude: 174.761234 }],
    ['delivery', { bulkJobId: 881234, leg: 'delivery', address: '2 B St', suburb: 'Grey Lynn', postCode: 1021, latitude: -36.861234, longitude: 174.771234 }],
  ] as const)('saves the same body as the old modal for a %s leg', async (leg, expected) => {
    expect(await saveNewModal(leg)).toEqual(expected);
  });

  it('maps the run-jobs row onto the FixGpsModal job (delivery pin from toLat / toLng)', () => {
    expect(toFixGpsJob(runJobsRow)).toEqual({
      bulkJobId: 881234,
      jobNumber: '5512345',
      fromAddress: '1 A St', fromSuburb: 'Ponsonby', fromPostCode: 1011,
      toAddress: '2 B St', toSuburb: 'Grey Lynn', toPostCode: 1021,
      pickUpLatitude: '-36.851234', pickUpLongitude: '174.761234',
      deliveryLatitude: '-36.861234', deliveryLongitude: '174.771234',
    });
  });

  // Moved from RvGpsEditModal: the "Pickup" / "Delivery" title tests and
  // "populates pickup / delivery leg fields".
  it.each([
    ['pickup', 'Pickup', '1 A St', 'Ponsonby', '1011'],
    ['delivery', 'Delivery', '2 B St', 'Grey Lynn', '1021'],
  ] as const)('opens on the %s leg that was right-clicked, with that leg in the inputs', (leg, label, address, suburb, postCode) => {
    renderWithProviders(<RvFixGpsModal job={runJobsRow} leg={leg} onClose={vi.fn()} onSaved={vi.fn()} />);
    expect(screen.getByText('Fix GPS - 5512345')).toBeInTheDocument();
    expect(screen.getByLabelText(label)).toBeChecked();
    expect(screen.getByLabelText('Address line')).toHaveValue(address);
    expect(screen.getByLabelText('Suburb')).toHaveValue(suburb);
    expect(screen.getByLabelText('Postcode')).toHaveValue(postCode);
  });

  // Covers RvGpsEditModal's "lets operator edit address text" and goes
  // further: the edit must reach the request body.
  it('sends the edited suburb, address and postcode with a moved pin', async () => {
    const onSaved = vi.fn();
    renderWithProviders(<RvFixGpsModal job={runJobsRow} leg="delivery" onClose={vi.fn()} onSaved={onSaved} />);
    fireEvent.change(screen.getByLabelText('Address line'), { target: { value: '99 New Rd' } });
    fireEvent.change(screen.getByLabelText('Suburb'), { target: { value: 'Westmere' } });
    fireEvent.change(screen.getByLabelText('Postcode'), { target: { value: '1022' } });
    const pin = markers[markers.length - 1];
    act(() => { pin.listeners.dragend({ latLng: { lat: () => -36.87, lng: () => 174.72 } }); });
    await screen.findByText(/-36\.870000, 174\.720000/);
    fireEvent.click(screen.getByRole('button', { name: 'Apply to delivery' }));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(bodies).toEqual([{
      bulkJobId: 881234, leg: 'delivery', address: '99 New Rd', suburb: 'Westmere',
      postCode: 1022, latitude: -36.87, longitude: 174.72,
    }]);
  });

  it('a blank or non-numeric postcode is sent as null, as before', async () => {
    const onSaved = vi.fn();
    renderWithProviders(<RvFixGpsModal job={runJobsRow} leg="pickup" onClose={vi.fn()} onSaved={onSaved} />);
    fireEvent.change(screen.getByLabelText('Postcode'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Apply to pickup' }));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect((bodies[0] as { postCode: unknown }).postCode).toBeNull();
  });

  it('shows the server error inline and does not refresh', async () => {
    // Moved from RvGpsEditModal: "shows inline error on 500".
    server.use(
      http.post('/api/runviewer/jobs/gps', () =>
        HttpResponse.json({ messages: [{ message: 'gps boom' }] }, { status: 500 })),
    );
    const onSaved = vi.fn();
    renderWithProviders(<RvFixGpsModal job={runJobsRow} leg="pickup" onClose={vi.fn()} onSaved={onSaved} />);
    fireEvent.click(screen.getByRole('button', { name: 'Apply to pickup' }));
    expect(await screen.findByText(/gps boom/)).toBeInTheDocument();
    expect(onSaved).not.toHaveBeenCalled();
  });

  it('Apply is disabled without lat/lng, so a blank pin is never saved', () => {
    // Restored from RvGpsEditModal "Save button disabled without lat/lng" (M19).
    // A job with no pin and no picked candidate has nothing to save; sending
    // it would write 0/0 or blanks over the stored address.
    const noPin = { ...runJobsRow, pickUpLatitude: null, pickUpLongitude: null } as unknown as BulkJob;
    renderWithProviders(<RvFixGpsModal job={noPin} leg="pickup" onClose={vi.fn()} onSaved={vi.fn()} />);
    const apply = screen.getByRole('button', { name: 'Apply to pickup' });
    expect(apply).toBeDisabled();
    fireEvent.click(apply);
    expect(bodies).toEqual([]);
  });

  it('Cancel calls onClose', () => {
    // Moved from RvGpsEditModal: "cancel triggers onClose".
    const onClose = vi.fn();
    renderWithProviders(<RvFixGpsModal job={runJobsRow} leg="pickup" onClose={onClose} onSaved={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onClose).toHaveBeenCalled();
  });
});
