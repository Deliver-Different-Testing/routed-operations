import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '@/test/server';
import { renderWithProviders } from '@/test/renderWithProviders';
import { FixGpsModal, type FixGpsJob } from './FixGpsModal';

// Part 6 R3: one GPS modal. Route Viewer uses FixGpsModal with
// `editableAddress`, which adds Address line / Suburb / Postcode inputs. Route
// Builder (no prop) must stay exactly as it was: no inputs, Apply only after
// the pin moves, onSave called with the original five arguments. The address
// inputs are the only place Route Viewer can correct a stored address, so the
// edited values (not the HERE search label) are what must reach the save.

const markers: any[] = [];
const g = {
  maps: {
    Map: vi.fn(function (this: any) {
      this.setCenter = vi.fn();
      this.setZoom = vi.fn();
      this.addListener = vi.fn(() => ({ remove: vi.fn() }));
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

beforeEach(() => {
  (window as any).__APP_USER__ = {
    ...(window as any).__APP_USER__,
    googleMapsKey: 'fake-key',
    isUsTenant: false,
  };
  (window as any).google = g;
  markers.length = 0;
  vi.clearAllMocks();
});
afterEach(() => {
  delete (window as any).google;
});

const job = (over: Partial<FixGpsJob> = {}): FixGpsJob => ({
  bulkJobId: 42,
  jobNumber: 'JOB-42',
  fromAddress: '1 Sender St',
  fromSuburb: 'CBD',
  fromPostCode: 1010,
  toAddress: '99 Recipient Rd',
  toSuburb: 'Ponsonby',
  toPostCode: 1011,
  pickUpLatitude: '-36.85',
  pickUpLongitude: '174.76',
  deliveryLatitude: '-36.86',
  deliveryLongitude: '174.77',
  ...over,
});

const input = (label: string) => screen.getByLabelText(label) as HTMLInputElement;
const type = (label: string, value: string) => fireEvent.change(input(label), { target: { value } });

describe('FixGpsModal editableAddress (Route Viewer mode)', () => {
  it('seeds the inputs from the delivery leg, re-seeds on a leg toggle and on reopen', () => {
    const props = { job: job(), editableAddress: true, onClose: vi.fn(), onSave: vi.fn(async () => {}) };
    const { rerender } = renderWithProviders(<FixGpsModal open {...props} />);
    expect(input('Address line').value).toBe('99 Recipient Rd');
    expect(input('Suburb').value).toBe('Ponsonby');
    expect(input('Postcode').value).toBe('1011');

    fireEvent.click(screen.getByLabelText('Pickup'));
    expect(input('Address line').value).toBe('1 Sender St');
    expect(input('Suburb').value).toBe('CBD');
    expect(input('Postcode').value).toBe('1010');

    // An edit that is never saved must not survive a close + reopen.
    type('Suburb', 'Typo');
    rerender(<FixGpsModal open={false} {...props} />);
    rerender(<FixGpsModal open {...props} />);
    expect(input('Suburb').value).toBe('Ponsonby');
  });

  it('opens on the leg the caller asks for', () => {
    renderWithProviders(
      <FixGpsModal open job={job()} defaultLeg="FromAddress" editableAddress onClose={vi.fn()} onSave={vi.fn(async () => {})} />,
    );
    expect(screen.getByLabelText('Pickup')).toBeChecked();
    expect(input('Address line').value).toBe('1 Sender St');
  });

  it('saves the edited address, suburb and postcode on the current pin without moving it', async () => {
    const onSave = vi.fn(async () => {});
    const onClose = vi.fn();
    renderWithProviders(<FixGpsModal open job={job()} editableAddress onClose={onClose} onSave={onSave} />);
    type('Address line', '7 Fixed Lane');
    type('Suburb', 'Grey Lynn');
    type('Postcode', '1021');
    fireEvent.click(screen.getByRole('button', { name: 'Apply to delivery' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave).toHaveBeenCalledWith(42, 'ToAddress', '-36.86', '174.77', '1021',
      { address: '7 Fixed Lane', suburb: 'Grey Lynn', postCode: '1021' });
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it('a moved pin saves its coordinates with the typed postcode, not the HERE one', async () => {
    server.use(
      http.get('/api/address/reverse-geocode', () =>
        HttpResponse.json({ found: true, formattedAddress: '5 Other St, Auckland', postCode: '0600' })),
    );
    const onSave = vi.fn(async () => {});
    renderWithProviders(<FixGpsModal open job={job()} editableAddress onClose={vi.fn()} onSave={onSave} />);
    type('Suburb', 'Grey Lynn');
    const pin = markers[markers.length - 1];
    act(() => { pin.listeners.dragend({ latLng: { lat: () => -36.9, lng: () => 174.8 } }); });
    await screen.findByText(/5 Other St, Auckland/);
    fireEvent.click(screen.getByRole('button', { name: 'Apply to delivery' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith(42, 'ToAddress', '-36.9', '174.8', '1011',
      { address: '99 Recipient Rd', suburb: 'Grey Lynn', postCode: '1011' }));
  });

  it('Apply stays disabled when the leg has no pin and none was picked', () => {
    // Moved from RvGpsEditModal: "Save button disabled without lat/lng".
    renderWithProviders(
      <FixGpsModal open job={job({ pickUpLatitude: null, pickUpLongitude: null })} defaultLeg="FromAddress"
        editableAddress onClose={vi.fn()} onSave={vi.fn(async () => {})} />,
    );
    expect(screen.getByRole('button', { name: 'Apply to pickup' })).toBeDisabled();
  });

  it('shows the missing Google Maps key note', () => {
    // Moved from RvGpsEditModal: "shows API-key-missing note".
    (window as any).__APP_USER__ = { ...(window as any).__APP_USER__, googleMapsKey: null };
    renderWithProviders(<FixGpsModal open job={job()} editableAddress onClose={vi.fn()} onSave={vi.fn(async () => {})} />);
    expect(screen.getByText(/Google Maps API key is not set/)).toBeInTheDocument();
  });
});

describe('FixGpsModal without editableAddress (Route Builder, unchanged)', () => {
  it('renders no address inputs and does not save the current pin unmoved', () => {
    renderWithProviders(<FixGpsModal open job={job()} onClose={vi.fn()} onSave={vi.fn(async () => {})} />);
    expect(screen.queryByLabelText('Address line')).toBeNull();
    expect(screen.queryByLabelText('Suburb')).toBeNull();
    expect(screen.queryByLabelText('Postcode')).toBeNull();
    expect(screen.getByRole('button', { name: 'Apply to delivery' })).toBeDisabled();
  });

  it('calls onSave with the original five arguments and the HERE postcode', async () => {
    server.use(
      http.get('/api/address/forward-geocode', () =>
        HttpResponse.json({ found: true, lat: -36.87, lng: 174.78, formattedAddress: 'Somewhere, Auckland', postCode: '1023' })),
    );
    const onSave = vi.fn(async () => {});
    renderWithProviders(<FixGpsModal open job={job()} onClose={vi.fn()} onSave={onSave} />);
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    const apply = screen.getByRole('button', { name: 'Apply to delivery' });
    await waitFor(() => expect(apply).toBeEnabled());
    fireEvent.click(apply);
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave.mock.calls[0]).toEqual([42, 'ToAddress', '-36.87', '174.78', '1023']);
  });
});
