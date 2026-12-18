import { test, expect, type Page, type Route } from '@playwright/test';
import { applyUserOverride } from './fixtures/npSession';

// Bug 1 (card kevin-route-builder-gps-print-2026-12-18): in Route Builder the
// Fix GPS map was blank on every open after the first until a page refresh.
// The modal body sits in a Mantine Portal that attaches after the opening
// commit; the map init effect saw a null container and never re-ran.
//
// SCOPE. Same fake window.google as route-builder-map-redraw.spec.ts, extended
// to record which maps and markers belong to the Fix GPS dialog. A built map
// appends a marker <div data-testid="fake-map"> to its container, so "the map
// rendered" is a visible element inside the dialog. Every /api call is
// intercepted: a 503 catch-all first, then the stubs the cockpit reads.

const env = { messageId: 'x', success: true, messages: [] };
const json = (r: Route, data: unknown) =>
  r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(data) });

const job = (id: number, lat: string, lng: string) => ({
  bulkJobId: id, jobNumber: `J-${id}`, bookDate: '2031-01-01', bookTime: '09:00:00', jobStatus: 0,
  clientId: 1, clientCode: 'EXMPL', amount: 0, speed: 3, speedName: 'Standard',
  fromCompany: null, fromAddress: null, fromSuburb: null, fromPostCode: null,
  toCompany: null, toAddress: `${id} Sample Street`, toSuburb: 'Otahuhu', toPostCode: 1062,
  size: 0, qty: 1, weight: 0, courierId: null, courierName: null, clientRefa: null, clientRefb: null,
  ourRef: null, notes: null, pickUpLatitude: null, pickUpLongitude: null,
  deliveryLatitude: lat, deliveryLongitude: lng, prebookJob: false, onHold: false, void: false, done: false,
  bulkRunId: null, runName: null, runOrder: null, multiboxParentId: null, parentId: null, regionId: null,
  barcode: null, okToLeave: null, contact: null, deliverToContact: null, deliverToPhone: null,
  trackingEmail: null, trackingMobile: null, proofOfDeliveryEmail: null, proofOfDeliveryMobile: null,
  scheduleId: null, scheduleName: null, scheduleWindowStart: null, scheduleWindowEnd: null, jobCubicM3: null,
  maxJobsPerRun: null, applyPickupCutoff: null, pickupCutoffHours: null, prefixRunName: null,
  postCodeMergeTo: null, runSequence: 0, bulkJobRunId: 0,
});

async function fakeGoogleMaps(page: Page) {
  await page.addInitScript(() => {
    const w = window as any;
    w.__dialogMaps = [];
    w.__dialogMarkers = [];
    const listeners = (self: any) => {
      self.listeners = {};
      self.addListener = (name: string, fn: unknown) => { self.listeners[name] = fn; return { remove: () => {} }; };
    };
    w.google = {
      maps: {
        Map: function (this: any, el: HTMLElement) {
          this.setCenter = () => {};
          this.fitBounds = () => {};
          this.setZoom = () => {};
          listeners(this);
          this.inDialog = !!el.closest('[role="dialog"]');
          if (this.inDialog) {
            w.__dialogMaps.push({ connected: el.isConnected });
            const canvas = document.createElement('div');
            canvas.setAttribute('data-testid', 'fake-map');
            canvas.textContent = 'map';
            el.appendChild(canvas);
          }
        },
        Marker: function (this: any, opts: any) {
          this.position = opts?.position;
          this.onMap = true;
          this.setMap = (m: unknown) => { this.onMap = m != null; };
          this.setAnimation = () => {};
          this.getPosition = () => ({ lat: () => 0, lng: () => 0 });
          this.setPosition = () => {};
          this.setIcon = () => {};
          this.setTitle = () => {};
          listeners(this);
          if (opts?.map?.inDialog) w.__dialogMarkers.push(this);
        },
        Polyline: function (this: any) { this.setMap = () => {}; },
        LatLngBounds: function (this: any) { this.extend = () => {}; this.isEmpty = () => false; },
        InfoWindow: function () {},
        MapTypeId: { ROADMAP: 'ROADMAP' },
        Size: function () {},
        Point: function () {},
        Animation: { BOUNCE: 'BOUNCE' },
        event: { clearInstanceListeners: () => {} },
      },
    };
  });
}

/** Positions of the Fix GPS markers still on the dialog map. */
const liveDialogPins = (page: Page) =>
  page.evaluate(() => (window as any).__dialogMarkers.filter((m: any) => m.onMap).map((m: any) => m.position));

const dialog = (page: Page) => page.getByRole('dialog');

async function openFixGps(page: Page, jobNumber: string) {
  await page.getByRole('row').filter({ hasText: jobNumber }).click({ button: 'right' });
  await page.getByText('Fix GPS...', { exact: true }).click();
  await expect(dialog(page).getByText(`Fix GPS - ${jobNumber}`)).toBeVisible();
}

test('Fix GPS renders its map on every open, and reopens on the saved pin', async ({ page }) => {
  await applyUserOverride(page, { googleMapsKey: 'e2e-fake-key' });
  await fakeGoogleMaps(page);

  // Catch-all first: anything the stubs below do not cover fails loudly.
  await page.route('**/api/**', (r) => r.fulfill({ status: 503, body: 'not stubbed' }));
  await page.route(/\/api\/regions(\?.*)?$/, (r) => json(r, []));
  await page.route(/\/api\/speeds(\?.*)?$/, (r) => json(r, []));
  await page.route(/\/api\/fleets$/, (r) => json(r, { ...env, fleets: [] }));
  await page.route(/\/api\/couriers$/, (r) => json(r, { ...env, potentialCouriers: [] }));
  await page.route(/\/api\/jobs\/filters\/clients/, (r) => json(r, { ...env, response: { clients: [] } }));
  await page.route(/\/api\/jobs\/filters\/refs/, (r) => json(r, { ...env, ourRefs: [] }));
  await page.route(/\/api\/vehicle-sizes$/, (r) => json(r, { ...env, response: [] }));
  await page.route(/\/api\/runs(\?.*)?$/, (r) => json(r, { ...env, response: [], maxJsonLength: 0 }));
  let saved = false;
  await page.route(/\/api\/jobs(\?.*)?$/, (r) =>
    json(r, { ...env, bulkJobs: [job(1, '-36.90', '174.80'), job(2, saved ? '-36.97' : '-36.91', saved ? '174.87' : '174.81')] }));
  await page.route(/\/api\/address\/reverse-geocode/, (r) => json(r, { found: false }));
  const gpsPatches: unknown[] = [];
  await page.route(/\/api\/jobs\/2\/gps$/, (r) => {
    gpsPatches.push(r.request().postDataJSON());
    saved = true;
    return json(r, { response: 'Success' });
  });

  await page.goto('/routes');
  await expect(page.getByRole('row').filter({ hasText: 'J-2' })).toBeVisible();

  // First open: the map renders (this worked before the fix too).
  await openFixGps(page, 'J-1');
  await expect(dialog(page).getByTestId('fake-map')).toBeVisible();
  await dialog(page).getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog(page)).toHaveCount(0);

  // Second open, another job, no refresh: the bug left this map blank.
  await openFixGps(page, 'J-2');
  await expect(dialog(page).getByTestId('fake-map')).toBeVisible();
  // It opens on job 2's current pin (one marker); the pin alone does not enable Apply.
  await expect.poll(() => liveDialogPins(page)).toEqual([{ lat: -36.91, lng: 174.81 }]);
  await expect(dialog(page).getByRole('button', { name: 'Apply to delivery' })).toBeDisabled();

  // Drag the pin, Apply. The stored postcode rides along (HERE found nothing).
  await page.evaluate(() => {
    const w = window as any;
    const live = w.__dialogMarkers.filter((m: any) => m.onMap);
    live[live.length - 1].listeners.dragend({ latLng: { lat: () => -36.97, lng: () => 174.87 } });
  });
  const apply = dialog(page).getByRole('button', { name: 'Apply to delivery' });
  await expect(apply).toBeEnabled();
  await apply.click();
  await expect(dialog(page)).toHaveCount(0);
  expect(gpsPatches).toEqual([{ jobId: 2, address: 'ToAddress', lat: '-36.97', lng: '174.87', postCode: '1062' }]);

  // Third open, same job after the save: map renders on the new pin.
  await openFixGps(page, 'J-2');
  await expect(dialog(page).getByTestId('fake-map')).toBeVisible();
  await expect.poll(() => liveDialogPins(page)).toEqual([{ lat: -36.97, lng: 174.87 }]);
  // __dialogMaps.length is deliberately not asserted: the e2e server is a Vite
  // dev build under React StrictMode (src/index.tsx), which runs the init
  // effect twice and builds two maps per open (one torn down at once). Exact
  // per-open build counts are covered by FixGpsModal.reopen.test.tsx.
  expect(await page.evaluate(() => (window as any).__dialogMaps.every((m: any) => m.connected))).toBe(true);
});
