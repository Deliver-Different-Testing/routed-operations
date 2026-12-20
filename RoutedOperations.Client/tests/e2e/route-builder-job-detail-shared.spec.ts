import { test, expect, type Page, type Route } from '@playwright/test';
import { applyUserOverride, mockEverything } from './fixtures/npSession';

// Part 6 R2, spec test 25: job detail looks the same on Route Builder and
// Route Viewer, and the Route Builder actions still work. Why: dispatchers
// move between the two pages all day; a second layout for the same job is
// where they misread a pickup for a delivery.
//
// SCOPE. Every /api call is intercepted; no map key, so no Google SDK.
// Written for M16, not yet run (preamble: no Playwright). Assumes the
// cockpit's default layout shows the Detail box; if it does not, open it
// from the layout menu before selecting the row.

const env = { messageId: 'x', success: true, messages: [] };
const json = (r: Route, data: unknown) =>
  r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(data) });

const job = (id: number, over: Record<string, unknown> = {}) => ({
  bulkJobId: id, jobNumber: `J-${id}`, bookDate: '2031-01-01', bookTime: '09:00:00', jobStatus: 0,
  clientId: 1, clientCode: 'EXMPL', amount: 0, speed: 3, speedName: 'Standard',
  fromCompany: null, fromAddress: 'Depot', fromSuburb: 'Wiri', fromPostCode: 2022,
  toCompany: null, toAddress: `${id} Sample Street`, toSuburb: 'Otahuhu', toPostCode: 1062,
  size: 0, qty: 1, weight: 0, courierId: null, courierName: null, clientRefa: 'REF-A', clientRefb: null,
  ourRef: null, notes: null, pickUpLatitude: '-36.80', pickUpLongitude: '174.70',
  deliveryLatitude: null, deliveryLongitude: null, prebookJob: false, onHold: false,
  void: false, done: false,
  bulkRunId: null, runName: null, runOrder: null, multiboxParentId: null, parentId: null, regionId: null,
  barcode: null, okToLeave: null, contact: null, deliverToContact: null, deliverToPhone: null,
  trackingEmail: null, trackingMobile: null, proofOfDeliveryEmail: null, proofOfDeliveryMobile: null,
  scheduleId: null, scheduleName: null, scheduleWindowStart: null, scheduleWindowEnd: null, jobCubicM3: null,
  maxJobsPerRun: null, applyPickupCutoff: null, pickupCutoffHours: null, prefixRunName: null,
  postCodeMergeTo: null, runSequence: 0, bulkJobRunId: 0, stopKind: null,
  piecesTotal: 0, piecesDocked: 0, dockedManualAt: null, customerConfirmedDate: null,
  ...over,
});

async function open(page: Page) {
  await applyUserOverride(page, { googleMapsKey: null });
  await mockEverything(page);
  await page.route(/\/api\/regions(\?.*)?$/, (r) => json(r, []));
  await page.route(/\/api\/speeds(\?.*)?$/, (r) => json(r, []));
  await page.route(/\/api\/fleets$/, (r) => json(r, { ...env, fleets: [] }));
  await page.route(/\/api\/couriers$/, (r) => json(r, { ...env, potentialCouriers: [] }));
  await page.route(/\/api\/jobs\/filters\/clients/, (r) => json(r, { ...env, response: { clients: [] } }));
  await page.route(/\/api\/jobs\/filters\/refs/, (r) => json(r, { ...env, ourRefs: [] }));
  await page.route(/\/api\/vehicle-sizes$/, (r) => json(r, { ...env, response: [] }));
  await page.route(/\/api\/runs(\?.*)?$/, (r) => json(r, { ...env, response: [], maxJsonLength: 0 }));
  await page.route(/\/api\/jobs\/7\/detail$/, (r) => json(r, {
    bulkJobId: 7, notes: null, trackingEmail: null, trackingMobile: null,
    proofOfDeliveryEmail: null, proofOfDeliveryMobile: null,
  }));
  await page.route(/\/api\/jobs(\?.*)?$/, (r) => json(r, { ...env, bulkJobs: [job(7)], maxJsonLength: 0 }));
  await page.goto('/routes');
  await page.getByRole('row').filter({ hasText: 'J-7' }).click();
  await expect(page.getByText('Detail for Job J-7')).toBeVisible();
}

test('spec 25: Route Builder detail uses the Route Viewer cards and header actions', async ({ page }) => {
  await open(page);
  // Same blue / green address cards as RvJobDetail; red border on the leg with no GPS.
  await expect(page.getByTestId('address-card-pickup')).toHaveAttribute('data-missing-coord', 'false');
  await expect(page.getByTestId('address-card-delivery')).toHaveAttribute('data-missing-coord', 'true');
  // Actions sit in the header as icons, like RunViewer.
  for (const name of ['Fix GPS', 'Print', 'Send']) {
    await expect(page.getByRole('button', { name, exact: true })).toBeVisible();
  }
});

test('spec 25: Fix GPS and Send still open their dialogs from the detail header', async ({ page }) => {
  await open(page);
  await page.getByRole('button', { name: 'Fix GPS', exact: true }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);

  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Send 1 job to Live' })).toBeVisible();
});

test('spec 25: an info row edit saves the tblBulkJob field', async ({ page }) => {
  const bodies: unknown[] = [];
  await open(page);
  // jobService.updateDetail: PATCH /api/jobs/{id} { jobId, field, value }.
  // Registered after open(): Playwright tries routes newest first, so a route
  // added before mockEverything's /api/ catch-all would never see the PATCH.
  await page.route(/\/api\/jobs\/7$/, async (r) => {
    if (r.request().method() !== 'PATCH') return r.fallback();
    bodies.push(r.request().postDataJSON());
    await json(r, { ...env, response: 'Success' });
  });
  await page.getByText('REF-A', { exact: true }).click();
  const input = page.locator('input[value="REF-A"]');
  await input.fill('REF-Z');
  // Not input.press: after fill the value attribute reads REF-Z, so the
  // REF-A locator no longer matches. The edit input still has focus.
  await page.keyboard.press('Enter');
  await expect.poll(() => bodies).toContainEqual({ jobId: 7, field: 'ClientRefa', value: 'REF-Z' });
});
