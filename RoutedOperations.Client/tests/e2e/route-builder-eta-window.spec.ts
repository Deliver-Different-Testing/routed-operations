import { test, expect, type Page, type Route } from '@playwright/test';
import { applyUserOverride, mockEverything } from './fixtures/npSession';

// Part 3 (estimated delivery window per stop), spec tests 7-10. Why: the
// dispatcher promises customers a window off these numbers; a stop shown
// on time that the run cannot reach, or a time shifted into the operator's
// browser zone, is a wrong promise.
//
// The arithmetic of test 7 (Basic 7 / White Glove 30 / Threshold 15 from the
// rate's WaitTimeIncluded) is pinned server side by
// StopEtaCalculatorTests.Spec_test_7_*, and per-half service minutes by
// StopEtaCalculatorTests.Both_kind_job_*. Here the server is mocked and the
// page must show what it returns, label where it came from, refresh it after
// each change, flag it, and not move it with the browser clock.
//
// SCOPE. Every /api call is intercepted; HERE is never called. The US override keys
// (isUsTenant / countryCode) are unverified against the fixture.

const env = { messageId: 'x', success: true, messages: [] };
const json = (r: Route, data: unknown) =>
  r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(data) });

const job = (id: number, over: Record<string, unknown> = {}) => ({
  bulkJobId: id, jobNumber: `J-${id}`, bookDate: '2031-01-01', bookTime: '07:00:00', jobStatus: 0,
  clientId: 1, clientCode: 'EXMPL', amount: 0, speed: 3, speedName: 'Standard',
  fromCompany: null, fromAddress: 'Depot', fromSuburb: 'Wiri', fromPostCode: 2022,
  toCompany: null, toAddress: `${id} Sample Street`, toSuburb: 'Otahuhu', toPostCode: 1062,
  size: 0, qty: 1, weight: 0, courierId: null, courierName: null, clientRefa: null, clientRefb: null,
  ourRef: null, notes: null, pickUpLatitude: '-36.80', pickUpLongitude: '174.70',
  deliveryLatitude: String(-36.9 - id / 100), deliveryLongitude: '174.8', prebookJob: false, onHold: false,
  void: false, done: false,
  bulkRunId: 10, runName: 'R1', runOrder: id, multiboxParentId: null, parentId: null, regionId: null,
  barcode: null, okToLeave: null, contact: null, deliverToContact: null, deliverToPhone: null,
  trackingEmail: null, trackingMobile: null, proofOfDeliveryEmail: null, proofOfDeliveryMobile: null,
  scheduleId: null, scheduleName: null, scheduleWindowStart: null, scheduleWindowEnd: null, jobCubicM3: null,
  maxJobsPerRun: null, applyPickupCutoff: null, pickupCutoffHours: null, prefixRunName: null,
  postCodeMergeTo: null, runSequence: 0, bulkJobRunId: 0, stopKind: null,
  piecesTotal: 1, piecesDocked: 0, dockedManualAt: null, customerConfirmedDate: null,
  estArrival: null, estWindowStart: null, estWindowEnd: null, estCalculatedUtc: null,
  ...over,
});

const est = (arrival: string, start: string, end: string) => ({
  estArrival: `2031-01-01T${arrival}:00`,
  estWindowStart: `2031-01-01T${start}:00`,
  estWindowEnd: `2031-01-01T${end}:00`,
});

const runOf = (jobs: ReturnType<typeof job>[], over: Record<string, unknown> = {}) => ({
  id: 10, name: 'R1', mins: 0, kms: 0, courierId: null, courierName: null, status: 0,
  revenue: 0, payout: 0, courierPercentage: null, googleRouteResponse: null, despatchDateTime: null,
  noReroute: false, routingMode: 0, finishAtBulkJobId: null, isVoidRun: false, fleet: null,
  plannedStartTime: null,
  jobs: jobs.map((j, i) => ({
    bulkJobId: j.bulkJobId, builderIndex: i + 1, jobNumber: j.jobNumber, isStart: false, isEnd: false,
    clientCode: j.clientCode, deliveryDate: j.bookDate, bookTime: j.bookTime, toAddress: j.toAddress,
    toSuburb: j.toSuburb, toPostCode: j.toPostCode, courierName: null, speedName: j.speedName,
    deliveryLatitude: j.deliveryLatitude, amount: 0,
    estArrival: j.estArrival, estWindowStart: j.estWindowStart, estWindowEnd: j.estWindowEnd,
  })),
  ...over,
});

async function open(page: Page, state: { jobs: () => ReturnType<typeof job>[]; run: () => unknown }, user: Record<string, unknown> = {}) {
  await applyUserOverride(page, { googleMapsKey: '', ...user });
  await mockEverything(page);
  await page.route(/\/api\/regions(\?.*)?$/, (r) => json(r, []));
  await page.route(/\/api\/speeds(\?.*)?$/, (r) => json(r, []));
  await page.route(/\/api\/fleets$/, (r) => json(r, { ...env, fleets: [] }));
  await page.route(/\/api\/couriers$/, (r) => json(r, { ...env, potentialCouriers: [] }));
  await page.route(/\/api\/jobs\/filters\/clients/, (r) => json(r, { ...env, response: { clients: [] } }));
  await page.route(/\/api\/jobs\/filters\/refs/, (r) => json(r, { ...env, ourRefs: [] }));
  await page.route(/\/api\/vehicle-sizes$/, (r) => json(r, { ...env, response: [] }));
  await page.route(/\/api\/runs(\?.*)?$/, (r) => json(r, { ...env, response: [state.run()], maxJsonLength: 0 }));
  await page.route(/\/api\/jobs(\?.*)?$/, (r) => json(r, { ...env, bulkJobs: state.jobs(), maxJsonLength: 0 }));
  await page.goto('/routes');
  // A stop's estimate shows on the run's stop rows in the Run Builder pane
  // (spec R5 "Route Builder run list"); the Jobs list only lists jobs that are
  // not in a loaded run, so open the run first.
  await page.getByRole('cell', { name: 'R1', exact: true }).click();
}

const jobRow = (page: Page, jobNumber: string) => page.getByRole('row').filter({ hasText: jobNumber });

test('spec 7: each stop shows the estimate the server worked out from the rate stop minutes', async ({ page }) => {
  const jobs = [
    job(1, est('07:10', '06:45', '07:45')),
    job(2, est('07:27', '06:45', '07:45')),
    job(3, est('08:07', '07:30', '08:30')),
  ];
  // Stop minutes come with the per-job detail call, not the list (M19: the
  // list must not rate the whole day on every reload).
  const minutes: Record<number, number> = { 1: 7, 2: 30, 3: 15 };
  await open(page, { jobs: () => jobs, run: () => runOf(jobs) });
  // Registered after open() so it wins over any catch-all mock.
  await page.route(/\/api\/jobs\/\d+\/detail$/, (r) => {
    const id = Number(/\/jobs\/(\d+)\/detail$/.exec(r.request().url())![1]);
    return json(r, {
      bulkJobId: id, notes: null, trackingEmail: null, trackingMobile: null,
      proofOfDeliveryEmail: null, proofOfDeliveryMobile: null,
      pickupStopMinutes: minutes[id], pickupStopMinutesSource: 'rate',
      deliveryStopMinutes: minutes[id], deliveryStopMinutesSource: 'rate',
    });
  });

  await expect(jobRow(page, 'J-3')).toContainText('08:07');
  await expect(jobRow(page, 'J-3')).toContainText('07:30-08:30');

  await jobRow(page, 'J-2').first().click();
  await expect(page.getByTestId('job-detail-stop-minutes')).toHaveText('30 min (from rate)');
  await expect(page.getByTestId('job-detail-est-window')).toHaveText('ETA 07:27 · 06:45-07:45');
});

test('stop time per service: each job shows where its minutes came from, per half when they differ', async ({ page }) => {
  // Spec R3: rate > service > tenant default > 5, resolved per half on the
  // server. Job 1 is a service with 30 minutes on both halves; job 2 a "both"
  // job whose service sets pickup 4 and leaves delivery blank, so delivery
  // takes the tenant default 8 (never the pickup value). The dispatcher must
  // be able to tell which half used which setting.
  // Job 3 is an Appliance stop: 20 minutes for each of its 3 pieces.
  const jobs = [
    job(1, est('07:10', '06:45', '07:45')), job(2, { ...est('07:50', '07:15', '08:15'), stopKind: 3 }),
    job(3, est('08:30', '08:00', '09:00')),
  ];
  const detail: Record<number, Record<string, unknown>> = {
    1: { pickupStopMinutes: 30, pickupStopMinutesSource: 'service', deliveryStopMinutes: 30, deliveryStopMinutesSource: 'service' },
    2: { pickupStopMinutes: 4, pickupStopMinutesSource: 'service', deliveryStopMinutes: 8, deliveryStopMinutesSource: 'default' },
    3: { pickupStopMinutes: 8, pickupStopMinutesSource: 'default', deliveryStopMinutes: 60, deliveryStopMinutesSource: 'service', deliveryStopPieces: 3 },
  };
  await open(page, { jobs: () => jobs, run: () => runOf(jobs) });
  await page.route(/\/api\/jobs\/\d+\/detail$/, (r) => {
    const id = Number(/\/jobs\/(\d+)\/detail$/.exec(r.request().url())![1]);
    return json(r, {
      bulkJobId: id, notes: null, trackingEmail: null, trackingMobile: null,
      proofOfDeliveryEmail: null, proofOfDeliveryMobile: null, ...detail[id],
    });
  });

  await jobRow(page, 'J-1').first().click();
  await expect(page.getByTestId('job-detail-stop-minutes')).toHaveText('30 min (from service)');
  await page.keyboard.press('Escape');

  await jobRow(page, 'J-2').first().click();
  await expect(page.getByTestId('job-detail-stop-minutes'))
    .toHaveText('Pickup 4 min (from service) / Delivery 8 min (tenant default)');
  await page.keyboard.press('Escape');

  await jobRow(page, 'J-3').first().click();
  await expect(page.getByTestId('job-detail-stop-minutes'))
    .toHaveText('Pickup 8 min (tenant default) / Delivery 60 min (from service, 20 min x 3 pieces)');
});

test('spec 8: changing the run start reloads the estimates without a page refresh', async ({ page }) => {
  let started = false;
  const jobsNow = () => [job(1, started ? est('09:10', '08:45', '09:45') : est('07:10', '06:45', '07:45'))];
  const runNow = () => runOf(jobsNow(), { plannedStartTime: started ? '09:00' : null });
  await open(page, { jobs: jobsNow, run: runNow });
  await expect(jobRow(page, 'J-1').first()).toContainText('07:10');

  const bodies: unknown[] = [];
  await page.route(/\/api\/runs\/10\/start-time$/, async (r) => {
    expect(r.request().method()).toBe('PATCH');
    bodies.push(r.request().postDataJSON());
    started = true;
    await json(r, { ...env, response: { result: 'Success', message: null, runs: [runNow()] } });
  });

  await page.getByText('R1', { exact: true }).first().click({ button: 'right' });
  await page.getByRole('menuitem', { name: /Set start time/ }).click();
  await page.getByLabel('Run start time').fill('09:00');
  await page.getByRole('button', { name: 'Save' }).click();

  expect(bodies).toEqual([{ startTime: '09:00' }]);
  await expect(jobRow(page, 'J-1').first()).toContainText('09:10');
  // Reorder and transfer-out recalc on the server (RunsController.RecalcEtaAsync);
  // the page reloads runs after each, the same as here.
});

test('spec 9: an estimate outside a real booked window is flagged; a zero-width one is not', async ({ page }) => {
  const jobs = [
    job(1, { ...est('11:40', '11:00', '13:00'), scheduleWindowStart: '1900-01-01T08:00:00', scheduleWindowEnd: '1900-01-01T12:00:00' }),
    job(2, { ...est('13:40', '13:00', '15:00'), scheduleWindowStart: '1900-01-01T07:00:00', scheduleWindowEnd: '1900-01-01T07:00:00' }),
  ];
  await open(page, { jobs: () => jobs, run: () => runOf(jobs) });

  await expect(jobRow(page, 'J-1').getByTestId('est-window-flag')).toBeVisible();
  await expect(jobRow(page, 'J-2').getByTestId('est-window-flag')).toHaveCount(0);
});

test.describe('spec 10: Cheetah times stay US Central with the browser on NZ time', () => {
  test.use({ timezoneId: 'Pacific/Auckland' });

  test('the naive tenant-local estimate is shown as sent, in 12h form', async ({ page }) => {
    const jobs = [job(1, est('09:40', '09:00', '11:00'))];
    await open(page, { jobs: () => jobs, run: () => runOf(jobs) }, { isUsTenant: true, countryCode: 'US' });

    // 09:40 Central would read 03:40 / 04:40 next day if the page used new Date().
    await expect(jobRow(page, 'J-1').first()).toContainText('9:40 AM');
    await expect(jobRow(page, 'J-1').first()).toContainText('9:00 AM-11:00 AM');
  });
});
