import { test, expect, type Page } from '@playwright/test';
import { RUN_DATE, job, json, mockWillCall, routeRun, seedFilters } from './fixtures/willCallMocks';

// #1189 (Kenneth, Medical staging 4 Dec 2026): Route Viewer map "Track"
// showed no driver for the selected job. The map polled
// /api/runviewer/couriers/position with the row's tblBulkJob id, but the
// endpoint looks the courier up on tucJob. A linehaul leg has no bulk row
// (bulk id 0), and on any other row the bulk id is a different number from
// the tucJob id, so Track asked about the wrong job.
//
// Rule now: Track sends the tucJob id of the job the Detail panel shows
// (a sibling tab wins over the grid row).
//
// Fixture = the Medical family used by route-viewer-parent-tab.spec.ts.

const RUN_ID = -25;
const RUN = routeRun(RUN_ID, 'SFO10', { jobs: 2 });

const PARENT = job(27216, 'P6941', 0, 'SFO10', { bulkJobId: 7970, bulkRunId: null });
const LHP = job(27211, 'P6941LHP', RUN_ID, 'SFO10', { bulkJobId: 0, amount: 0, parentJobId: 27216 });
const SINGLE = job(27300, 'P7001', RUN_ID, 'SFO10', { bulkJobId: 8100 });

const sib = (j: ReturnType<typeof job>, tabLabel: string) =>
  ({ jobId: j.jobId, bulkJobId: j.bulkJobId, jobNumber: j.jobNumber, jobStatus: 'D', tabLabel, job: j });
const SIBLINGS = [sib(PARENT, 'P6941'), sib(LHP, '*LHP')];
const FAMILY_IDS = new Set(SIBLINGS.map((s) => String(s.jobId)));

async function setup(page: Page) {
  await seedFilters(page, {});
  await mockWillCall(page, { runs: [RUN], jobsByRun: { [RUN_ID]: [LHP, SINGLE] } });
  await page.route(/\/api\/runviewer\/runs\/job-siblings(\?.*)?$/, (route) => {
    const jobId = new URL(route.request().url()).searchParams.get('jobId') ?? '';
    return json(route, { response: FAMILY_IDS.has(jobId) ? SIBLINGS : [] });
  });
  const trackIds: string[] = [];
  await page.route(/\/api\/runviewer\/couriers\/position(\?.*)?$/, (route) => {
    trackIds.push(new URL(route.request().url()).searchParams.get('jobId') ?? '');
    return json(route, { response: null });
  });
  await page.goto(`/route-viewer?runDate=${RUN_DATE}`);
  await page.getByRole('cell', { name: 'SFO10', exact: true }).click();
  return trackIds;
}

async function selectRow(page: Page, jobNumber: string) {
  await page.getByRole('cell', { name: jobNumber, exact: true }).click();
  await expect(page.getByText(`Detail for Job ${jobNumber}`, { exact: true })).toBeVisible();
}

const trackBox = (page: Page) => page.getByRole('checkbox', { name: 'Track' });

test.use({ viewport: { width: 1600, height: 1400 } });

test.describe('Route Viewer map Track sends the tucJob id (#1189)', () => {
  test('(a) a linehaul leg with no bulk row tracks its own tucJob id', async ({ page }) => {
    const trackIds = await setup(page);
    await selectRow(page, 'P6941LHP');
    await trackBox(page).check();
    await expect.poll(() => trackIds.length).toBeGreaterThan(0);
    expect(new Set(trackIds)).toEqual(new Set(['27211']));
  });

  test('(b) a row with a bulk row tracks its tucJob id, not the bulk id', async ({ page }) => {
    const trackIds = await setup(page);
    await selectRow(page, 'P7001');
    await trackBox(page).check();
    await expect.poll(() => trackIds.length).toBeGreaterThan(0);
    expect(new Set(trackIds)).toEqual(new Set(['27300']));
  });

  test('(c) a sibling tab moves Track to that job', async ({ page }) => {
    const trackIds = await setup(page);
    await selectRow(page, 'P6941LHP');
    await trackBox(page).check();
    await expect.poll(() => trackIds.includes('27211')).toBe(true);

    await page.getByRole('button', { name: 'P6941', exact: true }).click();
    await expect(page.getByText('Detail for Job P6941', { exact: true })).toBeVisible();
    await expect.poll(() => trackIds.includes('27216')).toBe(true);
    expect(trackIds).not.toContain('0');
    expect(trackIds).not.toContain('7970');
  });
});
