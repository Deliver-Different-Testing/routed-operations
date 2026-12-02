import { test, expect, type Page, type Request } from '@playwright/test';
import { RUN_DATE, job, json, mockWillCall, postsTo, routeRun, seedFilters } from './fixtures/willCallMocks';
import { asNetworkPartner } from './fixtures/npSession';
import { mockRouteViewerApis } from './fixtures/routeViewerMocks';

// #1134 (Steve, Medical prod 1 Dec 2026): Route Viewer, run SFO10, row
// P6941LHP. Clicking the parent tab P6941 in "Detail for Job" emptied the
// panel, so the operator could not see the price (only the parent carries
// it; the LHP leg is $0.00).
//
// Cause (RunViewer.tsx onPickSibling at develop bf22383): a sibling with a
// bulkJobId > 0 set selectedJobId to the sibling and cleared the override,
// then selectedRow looked it up in runJobs. RVW_stpBulkRunJobs hides any job
// with live children, so the parent is never a run row and the lookup found
// nothing.
//
// Rule now (legacy homeControl.js:368-385 selectRelatedJob): a tab click only
// changes what the Detail panel shows. The panel renders the sibling payload
// and the grid selection is left alone. The one exception is the tab of the
// row already selected in the grid, which goes back to that row.
//
// Fixture = the Medical prod family from the M0 diagnostics (D1): parent
// P6941 has a tblBulkJob row (7970) and the price, its legs have none.

const RUN_ID = -25; // route run SFO10 (id = -RouteId)
const RUN = routeRun(RUN_ID, 'SFO10', { jobs: 1 });

const PARENT = job(27216, 'P6941', 0, 'SFO10', {
  bulkJobId: 7970, bulkRunId: null, amount: 45.8059, toAddress: '3092 Good Samaritan Hospital',
});
const LHP = job(27211, 'P6941LHP', RUN_ID, 'SFO10', { bulkJobId: 0, amount: 0, parentJobId: 27216 });
const LH1 = job(27212, 'P6941LH1', 0, 'SFO10', {
  bulkJobId: 0, bulkRunId: null, amount: 0, parentJobId: 27216, toAddress: 'LH1 Hub',
});
const DEL = job(27217, 'P6941DEL', 0, 'Burbank to Lab', {
  bulkJobId: 7971, bulkRunId: null, amount: null, parentJobId: 27216,
});

const sib = (j: ReturnType<typeof job>, tabLabel: string) =>
  ({ jobId: j.jobId, bulkJobId: j.bulkJobId, jobNumber: j.jobNumber, jobStatus: 'D', tabLabel, job: j });
const SIBLINGS = [sib(PARENT, 'P6941'), sib(LHP, '*LHP'), sib(LH1, '*LH1'), sib(DEL, '*DEL')];
const FAMILY_IDS = new Set(SIBLINGS.map((s) => String(s.jobId)));

async function mockSiblings(page: Page) {
  await page.route(/\/api\/runviewer\/runs\/job-siblings(\?.*)?$/, (route) => {
    const jobId = new URL(route.request().url()).searchParams.get('jobId') ?? '';
    return json(route, { response: FAMILY_IDS.has(jobId) ? SIBLINGS : [] });
  });
}

async function setupRouteViewer(page: Page, rows = [LHP]) {
  await seedFilters(page, {});
  const rec = await mockWillCall(page, { runs: [RUN], jobsByRun: { [RUN_ID]: rows } });
  await mockSiblings(page);
  const scanGets: URL[] = [];
  page.on('request', (req: Request) => {
    if (req.url().includes('/api/runviewer/scans/detail')) scanGets.push(new URL(req.url()));
  });
  await page.goto(`/route-viewer?runDate=${RUN_DATE}`);
  await page.getByRole('cell', { name: 'SFO10', exact: true }).click();
  return { rec, scanGets };
}

const header = (page: Page, jobNumber: string) => page.getByText(`Detail for Job ${jobNumber}`, { exact: true });
const tab = (page: Page, label: string) => page.getByRole('button', { name: label, exact: true });
const gridRow = (page: Page, jobNumber: string) =>
  page.locator('tr', { has: page.getByRole('cell', { name: jobNumber, exact: true }) });
const HIGHLIGHT = /bg-brand-cyan\/30/;

async function selectRow(page: Page, jobNumber: string) {
  await page.getByRole('cell', { name: jobNumber, exact: true }).click();
  await expect(header(page, jobNumber)).toBeVisible();
}

test.use({ viewport: { width: 1600, height: 1400 } });

test.describe('Route Viewer parent job tab (#1134)', () => {
  test('(a) the parent tab shows the parent and its price, and the LHP row stays selected', async ({ page }) => {
    await setupRouteViewer(page);
    await selectRow(page, 'P6941LHP');

    await tab(page, 'P6941').click();

    await expect(header(page, 'P6941')).toBeVisible();
    await expect(page.getByText('$45.81', { exact: true })).toBeVisible();
    await expect(gridRow(page, 'P6941LHP')).toHaveClass(HIGHLIGHT);
  });

  test('(b) parent -> LH1 -> parent each renders its own job', async ({ page }) => {
    await setupRouteViewer(page);
    await selectRow(page, 'P6941LHP');

    await tab(page, 'P6941').click();
    await expect(header(page, 'P6941')).toBeVisible();
    await expect(page.getByText('$45.81', { exact: true })).toBeVisible();

    await tab(page, '*LH1').click();
    await expect(header(page, 'P6941LH1')).toBeVisible();
    await expect(page.getByText('LH1 Hub')).toBeVisible();
    await expect(page.getByText('$45.81', { exact: true })).toHaveCount(0);

    await tab(page, 'P6941').click();
    await expect(header(page, 'P6941')).toBeVisible();
    await expect(page.getByText('$45.81', { exact: true })).toBeVisible();
    await expect(gridRow(page, 'P6941LHP')).toHaveClass(HIGHLIGHT);
  });

  test('(c) a parent that is also a run row: the tab does not move the grid selection; the selected row\'s tab goes back to it', async ({ page }) => {
    const parentOnRun = { ...PARENT, bulkRunId: RUN_ID };
    await setupRouteViewer(page, [parentOnRun, LHP]);
    await selectRow(page, 'P6941LHP');

    await tab(page, 'P6941').click();
    await expect(header(page, 'P6941')).toBeVisible();
    await expect(page.getByText('$45.81', { exact: true })).toBeVisible();
    await expect(gridRow(page, 'P6941LHP')).toHaveClass(HIGHLIGHT);
    await expect(gridRow(page, 'P6941')).not.toHaveClass(HIGHLIGHT);

    // Tab of the row selected in the grid: back to that row, no empty panel.
    await tab(page, '*LHP').click();
    await expect(header(page, 'P6941LHP')).toBeVisible();
    await expect(gridRow(page, 'P6941LHP')).toHaveClass(HIGHLIGHT);

    // A grid click still moves the selection and clears any tab override.
    await tab(page, '*LH1').click();
    await expect(header(page, 'P6941LH1')).toBeVisible();
    await page.getByRole('cell', { name: 'P6941', exact: true }).click();
    await expect(header(page, 'P6941')).toBeVisible();
    await expect(gridRow(page, 'P6941')).toHaveClass(HIGHLIGHT);
  });

  test('(d) a network-partner session shows the parent with no Pricing tile', async ({ page }) => {
    await asNetworkPartner(page);
    await setupRouteViewer(page);
    await selectRow(page, 'P6941LHP');

    await tab(page, 'P6941').click();

    await expect(header(page, 'P6941')).toBeVisible();
    await expect(page.getByText('Pricing', { exact: true })).toHaveCount(0);
    await expect(page.getByText('$45.81', { exact: true })).toHaveCount(0);
  });

  test('(e) Scan Detail looks up the job the Detail panel shows', async ({ page }) => {
    const { scanGets } = await setupRouteViewer(page);
    await selectRow(page, 'P6941LHP');

    // The LHP row has no tblBulkJob row: scans are keyed on its number, not id 0.
    await expect.poll(() => scanGets.map((u) => u.searchParams.get('scan'))).toContain('P6941LHP');
    expect(scanGets.some((u) => u.searchParams.get('bulkJobId') === '0')).toBe(false);

    await tab(page, 'P6941').click();
    await expect(header(page, 'P6941')).toBeVisible();
    // The parent has its own tblBulkJob row (7970): looked up by that id, so
    // NP / branch scope is checked on the bulk job, as for a grid row.
    await expect.poll(() => scanGets.map((u) => u.searchParams.get('bulkJobId'))).toContain('7970');
    expect(scanGets[scanGets.length - 1].searchParams.get('scan')).toBeNull();
    // N1: the scan window starts at the picker date, as legacy does.
    expect(scanGets[scanGets.length - 1].searchParams.get('runDate')).toBe(RUN_DATE);

    // A leg tab with no bulk row falls back to its number + run date.
    await tab(page, '*LH1').click();
    await expect(header(page, 'P6941LH1')).toBeVisible();
    await expect.poll(() => scanGets.map((u) => u.searchParams.get('scan'))).toContain('P6941LH1');
    const last = scanGets[scanGets.length - 1];
    expect(last.searchParams.get('scan')).toBe('P6941LH1');
    expect(last.searchParams.get('runDate')).toBe(RUN_DATE);
    expect(last.searchParams.get('bulkJobId')).toBeNull();
  });

  test('(e2) right-clicking another row while a tab is shown puts that row in the Detail panel', async ({ page }) => {
    const OTHER = job(30001, 'Q7000', RUN_ID, 'SFO10', { bulkJobId: 8001, amount: 12.5 });
    const { scanGets } = await setupRouteViewer(page, [LHP, OTHER]);
    await selectRow(page, 'P6941LHP');
    await tab(page, 'P6941').click();
    await expect(header(page, 'P6941')).toBeVisible();

    // Legacy rows run selectJob on mouseup, right button included.
    await page.getByRole('cell', { name: 'Q7000', exact: true }).click({ button: 'right' });
    await expect(gridRow(page, 'Q7000')).toHaveClass(HIGHLIGHT);
    await page.keyboard.press('Escape');
    await expect(header(page, 'Q7000')).toBeVisible();
    await expect(header(page, 'P6941')).toHaveCount(0);
    await expect.poll(() => scanGets.map((u) => u.searchParams.get('bulkJobId'))).toContain('8001');
  });

  test('(f) Transfer Route on the parent tab opens the dialog for the parent and sends its tucJob id', async ({ page }) => {
    const { rec } = await setupRouteViewer(page);
    await page.route(/\/api\/runviewer\/routes\/active(\?.*)?$/, (route) => json(route, {
      response: {
        currentRouteId: null,
        currentRouteName: null,
        routes: [{ id: 25, name: 'SFO10', area: 'Hayward' }, { id: 26, name: 'SFO11', area: 'Hayward' }],
      },
    }));
    await page.route(/\/api\/runviewer\/jobs\/transfer-route$/, (route) => json(route, {
      response: {
        succeeded: 1, failed: 0, rowsUpdated: 2, bookingsAffected: 0, bookingRowsUpdated: 0,
        zipCodesMoved: 0, zipMappingsInserted: 0, zipMappingsDeleted: 0, zipCodes: [], families: [], errors: [],
        newRouteId: 26, newRouteName: 'SFO11', alsoTransferredRecurringBooking: false, alsoTransferredZipCodes: false,
      },
    }));
    await selectRow(page, 'P6941LHP');
    await tab(page, 'P6941').click();
    await expect(header(page, 'P6941')).toBeVisible();

    await page.getByRole('button', { name: 'Transfer Route', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Transfer route' });
    await expect(dialog).toBeVisible();
    // The current route (run -25 = route 25) is excluded from the picker.
    await expect(dialog.locator('select option')).toHaveText(['-- pick a route --', 'SFO11']);
    await dialog.locator('select').selectOption({ label: 'SFO11' });
    await dialog.getByRole('button', { name: 'Next', exact: true }).click();
    await expect(dialog).toContainText('P6941');
    await dialog.getByRole('button', { name: 'Transfer', exact: true }).click();

    await expect.poll(() => postsTo(rec, '/api/runviewer/jobs/transfer-route').length).toBe(1);
    expect(postsTo(rec, '/api/runviewer/jobs/transfer-route')[0]).toMatchObject({ jobIds: [27216], newRouteId: 26 });
  });

  test('(f3) Transfer Route anchors on the shown job, so its own route is excluded (N3)', async ({ page }) => {
    await setupRouteViewer(page);
    const anchors: Array<string | null> = [];
    await page.route(/\/api\/runviewer\/routes\/active(\?.*)?$/, (route) => {
      anchors.push(new URL(route.request().url()).searchParams.get('anchorJobId'));
      // The parent's tucJob.RouteId is 26 here, not the run's route 25.
      return json(route, {
        response: {
          currentRouteId: 26,
          currentRouteName: 'SFO11',
          routes: [{ id: 25, name: 'SFO10', area: 'Hayward' }, { id: 26, name: 'SFO11', area: 'Hayward' }],
        },
      });
    });
    await selectRow(page, 'P6941LHP');
    await tab(page, 'P6941').click();
    await expect(header(page, 'P6941')).toBeVisible();

    await page.getByRole('button', { name: 'Transfer Route', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Transfer route' });
    await expect(dialog).toBeVisible();
    await expect(dialog.locator('select option')).toHaveText(['-- pick a route --', 'SFO10']);
    expect(anchors).toContain('27216');
  });

  test('(f2) Send POD on a shown job with no bulk row does not call the endpoint with id 0', async ({ page }) => {
    const { rec } = await setupRouteViewer(page);
    await selectRow(page, 'P6941LHP');
    await tab(page, '*LH1').click();
    await expect(header(page, 'P6941LH1')).toBeVisible();

    // Hidden, like the header's other icons when the job has nothing for them.
    await expect(page.getByRole('button', { name: 'Send', exact: true })).toHaveCount(0);
    // Control: the parent has a bulk row, so Send is offered there.
    await tab(page, 'P6941').click();
    await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeVisible();
    expect(rec.posts.filter((p) => p.url.includes('/send-pod'))).toEqual([]);
  });
});

test.describe('Other Route Viewer pages (#1134 R5)', () => {
  test('(g) Print Manager: a sibling tab loads that job in the Detail panel', async ({ page }) => {
    await mockRouteViewerApis(page);
    await mockSiblings(page);
    const printRow = { ...DEL, multiBox: false, qty: 1 };
    await page.route(/\/api\/runviewer\/jobs\/print-list(\?.*)?$/, (route) => json(route, { response: [printRow] }));
    await page.route(/\/api\/runviewer\/jobs\/\d+$/, (route) => json(route, { response: DEL }));

    await page.goto('/route-viewer/print');
    await page.getByRole('cell', { name: 'P6941DEL', exact: true }).click();
    await expect(header(page, 'P6941DEL')).toBeVisible();

    await tab(page, 'P6941').click();
    await expect(header(page, 'P6941')).toBeVisible();
    await expect(page.getByText('$45.81', { exact: true })).toBeVisible();

    await tab(page, '*LH1').click();
    await expect(header(page, 'P6941LH1')).toBeVisible();

    // The printed row's own tab goes back to it.
    await tab(page, '*DEL').click();
    await expect(header(page, 'P6941DEL')).toBeVisible();
  });

  test('(h) Customer Services: no related-jobs tab strip (legacy CS has none)', async ({ page }) => {
    await mockRouteViewerApis(page);
    await mockSiblings(page);
    await page.route(/\/api\/runviewer\/events(\?.*)?$/, (route) => json(route, {
      response: [{
        bulkEventId: 501, bulkJobId: 7971, clientId: 77, courierId: null, jobNumber: 'P6941DEL',
        courierCode: null, notes: 'Late', internal: true, clientCreated: false, clientFollowup: false,
        createdByName: 'Ops', eventDate: RUN_DATE, created: `${RUN_DATE}T09:00:00Z`, closedDate: null, closedByName: null,
      }],
    }));
    await page.route(/\/api\/runviewer\/jobs\/\d+$/, (route) => json(route, { response: DEL }));

    await page.goto(`/route-viewer/cs?runDate=${RUN_DATE}`);
    await page.getByRole('cell', { name: 'P6941DEL', exact: true }).first().click();
    await expect(header(page, 'P6941DEL')).toBeVisible();

    await expect(tab(page, 'P6941')).toHaveCount(0);
    await expect(tab(page, '*LH1')).toHaveCount(0);
  });
});
