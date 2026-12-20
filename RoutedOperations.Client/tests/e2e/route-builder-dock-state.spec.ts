import { test, expect, type Page, type Route } from '@playwright/test';
import { applyUserOverride, mockEverything } from './fixtures/npSession';

// Part 5 (job status pin / dot), spec tests 18-22. Why: the dispatcher plans
// the next day from these colours; a job shown green that the customer never
// confirmed, or grey when it is sitting on the dock, sends a driver out wrong.
// Test 23 (sequence number + run outline on a coloured pin) is pinned by
// GoogleMap.test.tsx 'fills by status and outlines with the run colour'.
//
// SCOPE. Fake window.google records every marker's icon; every /api call is
// intercepted. Written for M13, not yet run (card testing policy).

const env = { messageId: 'x', success: true, messages: [] };
const json = (r: Route, data: unknown) =>
  r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(data) });

// Colours from styles/mantineTheme.ts jobDockStateColors (TODO(RB-D5)).
const GREY = '#3F4350';
const AMBER_PART = '#F2B84B';
const AMBER = '#F59F00';
const GREEN = '#2F9E44';

const job = (id: number, over: Record<string, unknown> = {}) => ({
  bulkJobId: id, jobNumber: `J-${id}`, bookDate: '2031-01-01', bookTime: '09:00:00', jobStatus: 0,
  clientId: 1, clientCode: 'EXMPL', amount: 0, speed: 3, speedName: 'Standard',
  fromCompany: null, fromAddress: 'Depot', fromSuburb: 'Wiri', fromPostCode: 2022,
  toCompany: null, toAddress: `${id} Sample Street`, toSuburb: 'Otahuhu', toPostCode: 1062,
  size: 0, qty: 1, weight: 0, courierId: null, courierName: null, clientRefa: null, clientRefb: null,
  ourRef: null, notes: null, pickUpLatitude: '-36.80', pickUpLongitude: '174.70',
  deliveryLatitude: String(-36.9 - id / 100), deliveryLongitude: '174.8', prebookJob: false, onHold: false,
  void: false, done: false,
  bulkRunId: null, runName: null, runOrder: null, multiboxParentId: null, parentId: null, regionId: null,
  barcode: null, okToLeave: null, contact: null, deliverToContact: null, deliverToPhone: null,
  trackingEmail: null, trackingMobile: null, proofOfDeliveryEmail: null, proofOfDeliveryMobile: null,
  scheduleId: null, scheduleName: null, scheduleWindowStart: null, scheduleWindowEnd: null, jobCubicM3: null,
  maxJobsPerRun: null, applyPickupCutoff: null, pickupCutoffHours: null, prefixRunName: null,
  postCodeMergeTo: null, runSequence: 0, bulkJobRunId: 0, stopKind: null,
  piecesTotal: 2, piecesDocked: 0, dockedManualAt: null, customerConfirmedDate: null,
  ...over,
});

async function fakeGoogleMaps(page: Page) {
  await page.addInitScript(() => {
    const w = window as any;
    w.__markers = [];
    const handle = function (this: any, rec: any) {
      this.setMap = () => {};
      this.setAnimation = () => {};
      this.addListener = () => ({ remove: () => {} });
      this.getPosition = () => ({ lat: () => 0, lng: () => 0 });
      this.setPosition = () => {};
      this.setIcon = (icon: any) => { rec.icon = decodeURIComponent(icon?.url ?? ''); };
      this.setTitle = (t: string) => { rec.title = t; };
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
          const rec = { title: opts.title, icon: decodeURIComponent(opts.icon?.url ?? '') };
          w.__markers.push(rec);
          handle.call(this, rec);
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

async function open(page: Page, jobs: () => unknown[]) {
  await applyUserOverride(page, { googleMapsKey: 'e2e-fake-key' });
  await fakeGoogleMaps(page);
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
  await page.goto('/routes');
}

/** Latest icon of the marker for a job number (markers are updated in place). */
const iconOf = (page: Page, jobNumber: string) => page.evaluate((jn) => {
  const ms = (window as any).__markers as { title: string; icon: string }[];
  return ms.filter((m) => m.title.includes(jn)).map((m) => m.icon).pop() ?? '';
}, jobNumber);

const row = (page: Page, jobNumber: string) => page.getByRole('row').filter({ hasText: jobNumber });

test('spec 18: a job with no scans is grey on the map and in the list', async ({ page }) => {
  await open(page, () => [job(1)]);
  await expect.poll(() => iconOf(page, 'J-1')).toContain(`fill="${GREY}"`);
  await expect(row(page, 'J-1').getByRole('img', { name: 'Not on dock' })).toBeVisible();
});

test('spec 19: one of two pieces scanned is part docked; Mark on dock turns it amber', async ({ page }) => {
  let marked = false;
  const bodies: unknown[] = [];
  await open(page, () => [job(2, { piecesDocked: 1, dockedManualAt: marked ? '2031-01-01T08:00:00' : null })]);
  await expect.poll(() => iconOf(page, 'J-2')).toContain(`fill="${AMBER_PART}"`);

  await page.route(/\/api\/jobs\/2\/dock$/, async (r) => {
    bodies.push(r.request().postDataJSON());
    marked = true;
    await json(r, { ...env, response: 'Success' });
  });
  await row(page, 'J-2').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Mark on dock' }).click();
  await expect.poll(() => bodies).toEqual([{ docked: true }]);
  await expect.poll(() => iconOf(page, 'J-2')).toContain(`fill="${AMBER}"`);
});

test('spec 20: Confirmed with customer for the viewed date turns the pin green', async ({ page }) => {
  let confirmed: string | null = null;
  const bodies: { date: string }[] = [];
  await open(page, () => [job(3, { piecesDocked: 2, customerConfirmedDate: confirmed })]);
  await expect.poll(() => iconOf(page, 'J-3')).toContain(`fill="${AMBER}"`);

  await page.route(/\/api\/jobs\/3\/customer-confirmed$/, async (r) => {
    const body = r.request().postDataJSON() as { date: string };
    bodies.push(body);
    confirmed = body.date;
    await json(r, { ...env, response: 'Success' });
  });
  await row(page, 'J-3').click({ button: 'right' });
  await page.getByRole('menuitem', { name: /^Confirmed with customer for / }).click();
  await expect.poll(() => bodies.length).toBe(1);
  // The date sent is the cockpit's viewed date, not "today".
  expect(bodies[0].date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  await expect.poll(() => iconOf(page, 'J-3')).toContain(`fill="${GREEN}"`);
});

test('spec 21: an on-hold job shows the on-hold style (H)', async ({ page }) => {
  await open(page, () => [job(4, { onHold: true, piecesDocked: 2 })]);
  await expect.poll(() => iconOf(page, 'J-4')).toContain('>H</text>');
  await expect(row(page, 'J-4').getByRole('img', { name: 'On hold' })).toBeVisible();
});

test('spec 22: "On dock" + "Unconfirmed" shows only on-dock unconfirmed rows', async ({ page }) => {
  await open(page, () => [
    job(5),                                    // not on dock
    job(6, { piecesDocked: 2 }),               // on dock, unconfirmed
    job(7, { piecesDocked: 2, customerConfirmedDate: '2099-01-01' }), // confirmed (other date)
    job(8, { customerConfirmedDate: '2031-01-01' }), // confirmed, freight not arrived
  ]);
  await expect(row(page, 'J-6')).toBeVisible();
  // The chips sit behind a collapsed toggle so they never cover the map type control.
  await page.getByRole('button', { name: 'Status filter', exact: true }).click();
  const chips = page.getByRole('group', { name: 'Job status filter' });
  // Expanded, the chips wrap under the button inside the box's max-width and
  // leave the map's top-right corner (Google's Map/Satellite control) clear.
  // Google's control takes about 178px from the right edge (measured on the
  // real map, 18 Dec); the stub map here has none, so check the room left.
  const room = await chips.evaluate((el) => {
    const box = el.closest('[class*="dockFilter"]') as HTMLElement;
    const map = box.offsetParent as HTMLElement;
    const labels = [...el.querySelectorAll('label')];
    if (labels.length === 0) return null;
    const right = Math.max(...labels.map((l) => l.getBoundingClientRect().right));
    return map.getBoundingClientRect().right - right;
  });
  expect(room).not.toBeNull();
  expect(room as number).toBeGreaterThanOrEqual(178);
  await chips.getByText('On dock', { exact: true }).click();
  await chips.getByText('Unconfirmed', { exact: true }).click();
  await expect(row(page, 'J-6')).toBeVisible();
  await expect(row(page, 'J-5')).toHaveCount(0);
  await expect(row(page, 'J-7')).toHaveCount(0);
  await expect(row(page, 'J-8')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Status filter (2)' })).toBeVisible();
});

// Spec rev 6 Part 5 R1: green = docked AND confirmed. A job confirmed for the
// viewed date whose freight is still in transit must stay the not-docked
// colour, so Dallin does not load freight that has not arrived.
test('spec 20b: confirmed for the viewed date but not on dock is not green', async ({ page }) => {
  let confirmed: string | null = null;
  await open(page, () => [job(9, { customerConfirmedDate: confirmed })]);
  await expect.poll(() => iconOf(page, 'J-9')).toContain(`fill="${GREY}"`);

  await page.route(/\/api\/jobs\/9\/customer-confirmed$/, async (r) => {
    confirmed = (r.request().postDataJSON() as { date: string }).date;
    await json(r, { ...env, response: 'Success' });
  });
  await row(page, 'J-9').click({ button: 'right' });
  await page.getByRole('menuitem', { name: /^Confirmed with customer for / }).click();
  await expect(row(page, 'J-9').getByRole('img', { name: 'Not on dock, confirmed for this date' })).toBeVisible();
  const icon = await iconOf(page, 'J-9');
  expect(icon).toContain(`fill="${GREY}"`);
  expect(icon).not.toContain(`fill="${GREEN}"`);
  expect(icon).toContain(`stroke="${GREEN}"`);
});
