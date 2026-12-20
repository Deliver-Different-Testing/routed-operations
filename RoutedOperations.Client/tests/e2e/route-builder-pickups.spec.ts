import { test, expect, type Page, type Route } from '@playwright/test';
import { applyUserOverride, mockEverything } from './fixtures/npSession';

// Part 4 (pickups in Route Builder), spec tests 13-15 plus the right-click.
// Why: a customer-home -> depot return used to be drawn and grouped at the
// depot, so the dispatcher could not see where the truck has to collect.
// Test 16 (pickup before delivery after Optimise) is pinned by the pure
// stopSequence.test.ts, since both optimisers are external calls.
//
// SCOPE. Fake window.google records every marker's options; every /api call
// is intercepted. Written for M10, not yet run.

const env = { messageId: 'x', success: true, messages: [] };
const json = (r: Route, data: unknown) =>
  r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(data) });

const DEPOT = { lat: '-36.80', lng: '174.70', zip: 2022 };

const job = (id: number, over: Record<string, unknown> = {}) => ({
  bulkJobId: id, jobNumber: `J-${id}`, bookDate: '2031-01-01', bookTime: '09:00:00', jobStatus: 0,
  clientId: 1, clientCode: 'EXMPL', amount: 0, speed: 3, speedName: 'Standard',
  fromCompany: null, fromAddress: 'Depot', fromSuburb: 'Wiri', fromPostCode: DEPOT.zip,
  toCompany: null, toAddress: `${id} Sample Street`, toSuburb: 'Otahuhu', toPostCode: 1062,
  size: 0, qty: 1, weight: 0, courierId: null, courierName: null, clientRefa: null, clientRefb: null,
  ourRef: null, notes: null, pickUpLatitude: DEPOT.lat, pickUpLongitude: DEPOT.lng,
  deliveryLatitude: String(-36.9 - id / 100), deliveryLongitude: '174.8', prebookJob: false, onHold: false,
  void: false, done: false,
  bulkRunId: null, runName: null, runOrder: null, multiboxParentId: null, parentId: null, regionId: null,
  barcode: null, okToLeave: null, contact: null, deliverToContact: null, deliverToPhone: null,
  trackingEmail: null, trackingMobile: null, proofOfDeliveryEmail: null, proofOfDeliveryMobile: null,
  scheduleId: null, scheduleName: null, scheduleWindowStart: null, scheduleWindowEnd: null, jobCubicM3: null,
  maxJobsPerRun: null, applyPickupCutoff: null, pickupCutoffHours: null, prefixRunName: null,
  postCodeMergeTo: null, runSequence: 0, bulkJobRunId: 0, stopKind: null,
  ...over,
});

// Customer home in 1050 back to the depot: a return.
const returnJob = job(9, {
  jobNumber: 'RET-9', fromAddress: '9 Home Road', fromSuburb: 'CBD', fromPostCode: 1050,
  pickUpLatitude: '-36.95', pickUpLongitude: '174.60',
  toAddress: 'Depot', toSuburb: 'Wiri', toPostCode: DEPOT.zip,
  deliveryLatitude: DEPOT.lat, deliveryLongitude: DEPOT.lng,
});

async function fakeGoogleMaps(page: Page) {
  await page.addInitScript(() => {
    const w = window as any;
    w.__markers = [];
    const handle = function (this: any) {
      this.setMap = () => {};
      this.setAnimation = () => {};
      this.addListener = () => ({ remove: () => {} });
      this.getPosition = () => ({ lat: () => 0, lng: () => 0 });
      this.setPosition = () => {};
      this.setIcon = () => {};
      this.setTitle = () => {};
    };
    w.google = {
      maps: {
        Map: function (this: any) {
          this.setCenter = () => {};
          this.fitBounds = () => {};
          this.setZoom = () => {};
          this.addListener = () => {};
        },
        Marker: function (this: any, opts: any) {
          w.__markers.push({ title: opts.title, position: opts.position, icon: decodeURIComponent(opts.icon?.url ?? '') });
          handle.call(this);
        },
        Polyline: function (this: any) { this.setMap = () => {}; },
        LatLngBounds: function (this: any) { this.extend = () => {}; this.isEmpty = () => false; },
        InfoWindow: function () {},
        MapTypeId: { ROADMAP: 'ROADMAP' },
        Size: function () {},
        Point: function () {},
        Animation: { BOUNCE: 'BOUNCE' },
      },
    };
  });
}

async function mockCockpit(page: Page, jobs: () => unknown[]) {
  await mockEverything(page);
  await page.route(/\/api\/regions(\?.*)?$/, (r) => json(r, []));
  await page.route(/\/api\/speeds(\?.*)?$/, (r) => json(r, []));
  await page.route(/\/api\/fleets$/, (r) => json(r, { ...env, fleets: [] }));
  await page.route(/\/api\/couriers$/, (r) => json(r, { ...env, potentialCouriers: [] }));
  await page.route(/\/api\/jobs\/filters\/clients/, (r) => json(r, { ...env, response: { clients: [] } }));
  await page.route(/\/api\/jobs\/filters\/refs/, (r) => json(r, { ...env, ourRefs: [] }));
  await page.route(/\/api\/vehicle-sizes$/, (r) => json(r, { ...env, response: [] }));
  await page.route(/\/api\/runs(\?.*)?$/, (r) => json(r, { ...env, response: [], maxJsonLength: 0 }));
  await page.route(/\/api\/jobs(\?.*)?$/, (r) => json(r, { ...env, bulkJobs: jobs(), maxJsonLength: 0 }));
}

async function open(page: Page, jobs: () => unknown[]) {
  await applyUserOverride(page, { googleMapsKey: 'e2e-fake-key' });
  await fakeGoogleMaps(page);
  await mockCockpit(page, jobs);
  await page.goto('/routes');
}

const markers = (page: Page) => page.evaluate(() => (window as any).__markers as
  { title: string; position: { lat: number; lng: number }; icon: string }[]);

test('spec 13: a return is a "P" pin at the customer home and a P row in the jobs list', async ({ page }) => {
  await open(page, () => [job(1), job(2), job(3), returnJob]);
  await expect.poll(async () => (await markers(page)).some((m) => m.title.includes('RET-9'))).toBe(true);
  const pin = (await markers(page)).find((m) => m.title.includes('RET-9'))!;
  expect(pin.position).toEqual({ lat: -36.95, lng: 174.6 });
  expect(pin.icon).toContain('>P</text>');

  const row = page.getByRole('row').filter({ hasText: 'RET-9' });
  await expect(row.getByTitle('Pickup')).toHaveText('P');
  await expect(page.getByRole('group', { name: 'Map legend' })).toContainText('Pickup');
});

test('spec 14: a row with no delivery coordinates is plotted at its pickup address', async ({ page }) => {
  await open(page, () => [job(5, { jobNumber: 'PU-5', pickUpLatitude: '-36.70', pickUpLongitude: '174.50',
    deliveryLatitude: null, deliveryLongitude: null })]);
  await expect.poll(async () => (await markers(page)).map((m) => m.position))
    .toContainEqual({ lat: -36.7, lng: 174.5 });
});

test('spec 15: the ZIP group of a return is its pickup ZIP', async ({ page }) => {
  await open(page, () => [job(1), job(2), job(3), returnJob]);
  // The group label is "<ZIP>(<suburbs>)" in one span, so match the group
  // row, not an exact "1050" text node. The suburb tail must be the
  // customer's (CBD), not the depot's (Wiri), and nothing groups at the depot.
  const group = page.getByRole('listitem').filter({ hasText: '1050' });
  await expect(group).toContainText('1050(CBD)');
  await expect(group).toContainText('1 job');
  await expect(page.getByRole('listitem').filter({ hasText: String(DEPOT.zip) })).toHaveCount(0);
});

test('right-click "Treat as both" writes StopKind 3 and reloads', async ({ page }) => {
  const bodies: unknown[] = [];
  let kind: number | null = null;
  await open(page, () => [job(1), job(2), job(3), job(4, { stopKind: kind })]);
  await page.route(/\/api\/jobs\/4\/stop-kind$/, async (r) => {
    bodies.push(r.request().postDataJSON());
    kind = 3;
    await json(r, { ...env, response: 'Success' });
  });

  await page.getByRole('row').filter({ hasText: 'J-4' }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Treat as both' }).click();
  await expect.poll(() => bodies).toEqual([{ stopKind: 3 }]);
  await expect(page.getByRole('row').filter({ hasText: 'J-4' }).getByTitle('Pickup + Delivery')).toHaveText('P+D');
});
