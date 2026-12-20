import { test, expect, type Page } from '@playwright/test';
import { applyUserOverride } from './fixtures/npSession';
import { RUN_DATE, job, json, mockWillCall, postsTo, routeRun, seedFilters } from './fixtures/willCallMocks';

// Part 6 R3 (card kevin-route-builder-gps-print-2026-12-18): Route Viewer's
// right-click "Update GPS" on a Job Detail address card now opens the Route
// Builder FixGpsModal in editable-address mode (RvFixGpsModal). The save must
// still POST /api/runviewer/jobs/gps with the body the old RvGpsEditModal
// sent: edited address / suburb / postcode plus the moved pin's coordinates.
//
// SCOPE. A fake window.google like route-builder-fix-gps-reopen.spec.ts, with
// the extra no-ops RvMapBox calls, records the markers built inside the
// dialog so the spec can fire the pin's dragend. Every /api call is
// intercepted: a 503 catch-all first, then the Route Viewer stubs.

const RUN = routeRun(-15, 'Burbank to Lab', { jobs: 1 });
const JOB = job(20857, 'E896WILLDEL', -15, 'Burbank to Lab', {
  toAddress: '2 Clinic Rd', toSuburb: 'Aliso Viejo', toPostCode: 92656,
});

async function fakeGoogleMaps(page: Page) {
  await page.addInitScript(() => {
    const w = window as any;
    w.__dialogMarkers = [];
    const base = (self: any) => {
      self.listeners = {};
      self.addListener = (name: string, fn: unknown) => { self.listeners[name] = fn; return { remove: () => {} }; };
      for (const m of ['setCenter', 'fitBounds', 'setZoom', 'setOptions', 'setAnimation', 'setPosition',
        'setIcon', 'setTitle', 'setLabel', 'setZIndex', 'open', 'close', 'setContent', 'setPath']) {
        self[m] = () => {};
      }
    };
    w.google = {
      maps: {
        Map: function (this: any, el: HTMLElement) {
          base(this);
          this.inDialog = !!el.closest('[role="dialog"]');
        },
        Marker: function (this: any, opts: any) {
          base(this);
          this.position = opts?.position;
          this.onMap = true;
          this.setMap = (m: unknown) => { this.onMap = m != null; };
          this.getPosition = () => ({ lat: () => 0, lng: () => 0 });
          if (opts?.map?.inDialog) w.__dialogMarkers.push(this);
        },
        Polyline: function (this: any) { base(this); this.setMap = () => {}; },
        LatLngBounds: function (this: any) { this.extend = () => {}; this.isEmpty = () => false; },
        InfoWindow: function (this: any) { base(this); },
        MapTypeId: { ROADMAP: 'ROADMAP' },
        Size: function () {},
        Point: function () {},
        Animation: { BOUNCE: 'BOUNCE' },
        event: { clearInstanceListeners: () => {} },
      },
    };
  });
}

test.use({ viewport: { width: 1600, height: 1400 } });

test('Update GPS: edit the suburb, move the pin, Save sends the old modal body', async ({ page }) => {
  await applyUserOverride(page, { googleMapsKey: 'e2e-fake-key' });
  await fakeGoogleMaps(page);
  // Catch-all FIRST so any endpoint this spec forgot fails loudly; the
  // specific stubs below win (last registered).
  await page.route('**/api/**', (r) => r.fulfill({ status: 503, contentType: 'application/json', body: '{}' }));
  await seedFilters(page, {});
  const rec = await mockWillCall(page, { runs: [RUN], jobsByRun: { [-15]: [JOB] } });
  await page.route(/\/api\/address\/reverse-geocode/, (r) => json(r, { found: false }));
  await page.route(/\/api\/runviewer\/jobs\/gps$/, (r) => json(r, { response: 'ok' }));

  await page.goto(`/route-viewer?runDate=${RUN_DATE}`);
  await page.getByRole('cell', { name: 'Burbank to Lab', exact: true }).click();
  await page.getByRole('cell', { name: 'E896WILLDEL', exact: true }).click();

  // Right-click the Delivery address card (the "Update GPS" entry point).
  await page.getByTestId('address-card-delivery').click({ button: 'right' });
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText('Fix GPS - E896WILLDEL')).toBeVisible();
  await expect(dialog.getByLabel('Delivery')).toBeChecked();
  await expect(dialog.getByLabel('Address line')).toHaveValue('2 Clinic Rd');
  await expect(dialog.getByLabel('Suburb')).toHaveValue('Aliso Viejo');
  await expect(dialog.getByLabel('Postcode')).toHaveValue('92656');

  await dialog.getByLabel('Suburb').fill('Laguna Hills');

  // Move the pin: fire the dialog marker's dragend (HERE finds nothing).
  await expect.poll(() => page.evaluate(() =>
    (window as any).__dialogMarkers.filter((m: any) => m.onMap).length)).toBe(1);
  await page.evaluate(() => {
    const live = (window as any).__dialogMarkers.filter((m: any) => m.onMap);
    live[live.length - 1].listeners.dragend({ latLng: { lat: () => 33.61, lng: () => -117.71 } });
  });
  await expect(dialog.getByText('33.610000, -117.710000')).toBeVisible();

  await dialog.getByRole('button', { name: 'Apply to delivery' }).click();
  await expect(dialog).toHaveCount(0);

  await expect.poll(() => postsTo(rec, '/api/runviewer/jobs/gps')).toEqual([{
    bulkJobId: JOB.bulkJobId,
    leg: 'delivery',
    address: '2 Clinic Rd',
    suburb: 'Laguna Hills',
    postCode: 92656,
    latitude: 33.61,
    longitude: -117.71,
  }]);
  // Same refresh as before: the run's jobs are fetched again after the save.
  await expect.poll(() => rec.jobFetches.length).toBeGreaterThan(1);
});
