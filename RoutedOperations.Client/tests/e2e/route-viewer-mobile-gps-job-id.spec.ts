import { test, expect, type Page } from '@playwright/test';
import { RUN_DATE, job, json, mockWillCall, routeRun, seedFilters } from './fixtures/willCallMocks';

// #1189 review: the Mobile Detail view's courier GPS strip polled
// /api/runviewer/couriers/position with the row's tblBulkJob id, the same
// wrong-id bug as the desktop map Track. The endpoint looks the courier up
// on tucJob, so it must get the tucJob id.

const RUN_ID = -31;
const RUN = routeRun(RUN_ID, 'MOB1', { jobs: 1 });
const SINGLE = job(27300, 'P7001', RUN_ID, 'MOB1', { bulkJobId: 8100 });

async function setup(page: Page) {
  await seedFilters(page, {});
  await mockWillCall(page, { runs: [RUN], jobsByRun: { [RUN_ID]: [SINGLE] } });
  await page.route(/\/api\/runviewer\/jobs\/\d+(\?.*)?$/, (route) => json(route, { response: SINGLE }));
  const gpsIds: string[] = [];
  await page.route(/\/api\/runviewer\/couriers\/position(\?.*)?$/, (route) => {
    gpsIds.push(new URL(route.request().url()).searchParams.get('jobId') ?? '');
    return json(route, { response: null });
  });
  await page.goto(`/route-viewer/mobile?runDate=${RUN_DATE}`);
  return gpsIds;
}

test.use({ viewport: { width: 420, height: 900 } });

test('Mobile job detail polls courier GPS with the tucJob id, not the bulk id (#1189)', async ({ page }) => {
  const gpsIds = await setup(page);
  await page.getByText('MOB1', { exact: true }).first().click();
  await page.getByText('P7001', { exact: true }).first().click();
  await expect.poll(() => gpsIds.length).toBeGreaterThan(0);
  expect(new Set(gpsIds)).toEqual(new Set(['27300']));
  await expect(page.getByText('No courier GPS fix on file.')).toBeVisible();
});
