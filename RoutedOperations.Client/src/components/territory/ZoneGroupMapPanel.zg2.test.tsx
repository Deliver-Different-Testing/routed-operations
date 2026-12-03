import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import type { ReactNode } from 'react';
import { renderWithProviders } from '../../test/renderWithProviders';
import { server } from '../../test/server';
import { ZoneGroupMapPanel } from './ZoneGroupMapPanel';

// ZG2: a click on a drawn shape picks that postcode. Google is not loaded in
// tests, so the map library is replaced by pass-throughs and google.maps by a
// recorder of the polygons the overlay asks for.

vi.mock('@vis.gl/react-google-maps', () => ({
  APIProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
  Map: ({ children }: { children: ReactNode }) => <>{children}</>,
  useMap: () => ({ fitBounds: () => {} }),
}));

interface FakePolygon { opts: Record<string, unknown>; click?: () => void }
let polygons: FakePolygon[] = [];

const square = (lng: number) =>
  `POLYGON((${lng} -36.8, ${lng + 0.05} -36.8, ${lng + 0.05} -36.85, ${lng} -36.85, ${lng} -36.8))`;

beforeEach(() => {
  polygons = [];
  (window as unknown as { __APP_USER__: unknown }).__APP_USER__ = {
    ...((window as unknown as { __APP_USER__?: object }).__APP_USER__ ?? {}),
    googleMapsKey: 'test-key',
  };
  (globalThis as unknown as { google: unknown }).google = {
    maps: {
      Polygon: function (this: FakePolygon & { setMap: () => void; addListener: unknown }, opts: Record<string, unknown>) {
        this.opts = opts;
        this.setMap = () => {};
        this.addListener = (_: string, fn: () => void) => { this.click = fn; return { remove: () => {} }; };
        polygons.push(this);
      },
      Marker: function (this: { setMap: () => void }) { this.setMap = () => {}; },
      LatLngBounds: function (this: { extend: () => void }) { this.extend = () => {}; },
      event: { clearInstanceListeners: () => {} },
    },
  };
  server.use(
    http.get('/api/territory/postcode-groups/62/map', () => HttpResponse.json({
      response: {
        postcodeGroupId: 62, postcodeGroupName: 'AKL', depotId: null, depotName: null,
        depotLatitude: null, depotLongitude: null, codesWithNoShape: [],
        shapes: [
          { zone: 1, code: '1021', zipPolygonId: 1, latitude: null, longitude: null, wkt: square(174.7) },
          { zone: 2, code: '2112', zipPolygonId: 2, latitude: null, longitude: null, wkt: square(174.8) },
        ],
      },
    })),
  );
});

afterEach(() => {
  // Unmount first: the overlay's cleanup still calls google.maps.
  cleanup();
  delete (globalThis as unknown as { google?: unknown }).google;
});

// The overlay draws in a passive effect, which can land after the select
// renders, so wait for the shapes themselves rather than for the DOM.
const drawn = async () => {
  await waitFor(() => expect(polygons.length).toBeGreaterThanOrEqual(2));
  return polygons.slice(-2);
};

describe('ZoneGroupMapPanel - ZG2 editing from the map', () => {
  it('hands back the code and zone of a clicked shape', async () => {
    const onPickCode = vi.fn();
    renderWithProviders(
      <ZoneGroupMapPanel postcodeGroupId={62} memberWord="postcode" onPickCode={onPickCode} />,
    );
    await screen.findByTestId('zone-map-pick');

    const [first, second] = await drawn();
    expect(first.opts.clickable).toBe(true);
    act(() => second.click?.());
    expect(onPickCode).toHaveBeenCalledWith('2112', 2);
  });

  it('fades every zone but the selected one and outlines the picked shape', async () => {
    renderWithProviders(
      <ZoneGroupMapPanel
        postcodeGroupId={62}
        memberWord="postcode"
        selectedZone={2}
        onSelectZone={() => {}}
        onPickCode={() => {}}
        pickedCode="1021"
      />,
    );
    await screen.findByTestId('zone-map-pick');

    const [z1, z2] = await drawn();
    expect(z2.opts.fillOpacity).toBeGreaterThan(z1.opts.fillOpacity as number);
    expect(z1.opts.strokeWeight).toBe(3);
    expect(z1.opts.zIndex).toBe(3);
    expect(z2.opts.zIndex).toBe(2);
  });

  it('offers every zone of the group as a target, even one with nothing drawn', async () => {
    // Found in the browser: a zone whose postcodes have no boundary on file
    // (or an empty zone) was missing from the legend, so nothing could be
    // moved into it.
    const onSelectZone = vi.fn();
    renderWithProviders(
      <ZoneGroupMapPanel postcodeGroupId={62} memberWord="postcode" zones={[1, 2, 5]}
        onSelectZone={onSelectZone} onPickCode={() => {}} />,
    );
    const five = await screen.findByTestId('zone-map-legend-5');
    act(() => five.click());
    expect(onSelectZone).toHaveBeenCalledWith(5);
  });

  it('lets a postcode with no boundary on file be picked from the list', async () => {
    // Found in the browser: the list only held drawn codes, so a postcode
    // with no boundary could not be moved or removed from the map at all.
    const onPickCode = vi.fn();
    renderWithProviders(
      <ZoneGroupMapPanel postcodeGroupId={62} memberWord="postcode" onPickCode={onPickCode}
        members={[{ code: '1021', zone: 1 }, { code: '2112', zone: 2 }, { code: '8051', zone: 5 }]} />,
    );
    const pick = await screen.findByTestId('zone-map-pick') as HTMLSelectElement;
    expect([...pick.options].map((o) => o.text)).toContain('8051 (zone 5, not drawn)');
    fireEvent.change(pick, { target: { value: '8051' } });
    expect(onPickCode).toHaveBeenCalledWith('8051', 5);
  });

  it('draws shapes that cannot be clicked where the map may not edit (US)', async () => {
    renderWithProviders(<ZoneGroupMapPanel postcodeGroupId={62} memberWord="zip" />);
    await screen.findByTestId('zone-map-legend-1');

    expect((await drawn()).every((p) => p.opts.clickable === false && p.click == null)).toBe(true);
    expect(screen.queryByTestId('zone-map-pick')).toBeNull();
  });
});
