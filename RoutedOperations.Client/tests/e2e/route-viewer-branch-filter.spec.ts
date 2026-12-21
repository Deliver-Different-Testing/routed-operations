import { test, expect, type Page, type Route } from '@playwright/test';
import { mockRouteViewerApis } from './fixtures/routeViewerMocks';
import { mockEverything } from './fixtures/npSession';

// Card kevin-route-runs-region-filter-2026-12-19, M3 + M4 (P2/P3 client).
//   M3: a Branch filter in Route Viewer / Route Builder / Linehaul, shown only
//       when the tenant switch is on and the user can see 2+ branches.
//   M4: the Overview groups depots under branch header rows; a header click
//       sets the Branch filter and keeps every other row (the Overview is the
//       picker and never receives the branch, decision Q2).
//   999: the Overview's "Unknown" row (jobs with no depot) is not a region; a
//       click must never store regionIds [999] (the 2026-12-19 browser test
//       saved it and the Run List showed 0 runs).
// Every /api call is mocked. Written for P2/P3, NOT yet run.

const FILTER_KEY = 'rv-filters:0:dev@example.com';
const RUN_DATE = '2026-08-19';
const BRANCHES = [{ id: 1, label: 'North' }, { id: 2, label: 'South' }];

const run = (id: number, name: string) => ({
  id, name, area: 'Palmerston North', suburbs: null, fromCities: null, toLocationName: null,
  velocity: null, hashKey: null, status: 'LIVE', jobs: 2, incompleteJobs: 2, totalPickup: 0,
  incompletePickup: 0, hasReturns: false, returnsTotal: 0, isMissing: false, preAssigned: 0,
  isActive: 1, courierName: null, courierCode: null, courierPercentageFormatted: null,
  courierOnlineStatus: '', courierOfflineMins: '', agentName: null, isNpAgent: false,
});
const NORTH_RUN = run(501, 'North Run');
const SOUTH_RUN = run(502, 'South Run');

const overviewRow = (regionId: number, region: string, total: number, branchId?: number | null, branchName?: string | null) => ({
  regionId, region, total, sortScan: 0, runScan: 0, pickedUp: 0, toDo: total,
  percent: 0, class: 'red', active: true, pallet: null, branchId, branchName,
});

async function seedFilters(page: Page, stored: Record<string, unknown> = {}) {
  await page.addInitScript(([key, value]) => {
    window.localStorage.setItem(key, value);
  }, [FILTER_KEY, JSON.stringify({
    v: 3, clientIds: [], regionIds: [], branchIds: [], speedIds: [], courierId: null,
    activeRegionsOnly: true, availableCouriersOnly: false, viewMode: 'Combined', ...stored,
  })] as const);
}

/** Registered after mockRouteViewerApis, so it wins over the catch-all. */
async function mockBranches(page: Page, enabled: boolean, options = BRANCHES) {
  await page.route(/\/api\/runviewer\/filters\/branches(\?.*)?$/, (route: Route) =>
    route.fulfill({ json: { enabled, response: options } }));
}

/** Runs answer by branchIds: 1 = North only, 2 = South only, none = both. Records every query string. */
async function mockRunsByBranch(page: Page, seen: string[] = []) {
  await page.route(/\/api\/runviewer\/runs(\?.*)?$/, (route: Route) => {
    const url = new URL(route.request().url());
    seen.push(url.search);
    const b = url.searchParams.get('branchIds');
    const rows = b === '1' ? [NORTH_RUN] : b === '2' ? [SOUTH_RUN] : [NORTH_RUN, SOUTH_RUN];
    return route.fulfill({ json: { response: rows } });
  });
}

const storedFilters = (page: Page) =>
  page.evaluate((key) => JSON.parse(window.localStorage.getItem(key) || '{}'), FILTER_KEY);
const runName = (page: Page, name: string) => page.getByText(name, { exact: true });
const branchesButton = (page: Page) => page.getByRole('button', { name: /^Branches/ });

test('the Branch control is hidden when the tenant switch is off', async ({ page }) => {
  const seen: string[] = [];
  await seedFilters(page, { branchIds: [1] });
  await mockRouteViewerApis(page, { runDate: RUN_DATE });
  await mockBranches(page, false);
  await mockRunsByBranch(page, seen);
  await page.goto(`/route-viewer?runDate=${RUN_DATE}`);

  await expect(runName(page, 'South Run')).toBeVisible({ timeout: 15_000 });
  await expect(branchesButton(page)).toHaveCount(0);
  // A saved branch is ignored (never sent) while the switch is off.
  expect(seen.some((s) => s.includes('branchIds'))).toBe(false);
});

test('with 2 branches, picking one narrows the Run List and is saved as v3', async ({ page }) => {
  await seedFilters(page);
  await mockRouteViewerApis(page, { runDate: RUN_DATE });
  await mockBranches(page, true);
  await mockRunsByBranch(page);
  await page.goto(`/route-viewer?runDate=${RUN_DATE}`);

  await expect(runName(page, 'South Run')).toBeVisible({ timeout: 15_000 });
  await branchesButton(page).click();
  await page.getByRole('checkbox', { name: 'North' }).check();
  await page.keyboard.press('Escape');

  await expect(runName(page, 'South Run')).toHaveCount(0);
  await expect(runName(page, 'North Run')).toBeVisible();
  await expect.poll(() => storedFilters(page)).toMatchObject({ v: 3, branchIds: [1] });
});

test('an Overview branch header click sets the Branch filter and keeps every other row', async ({ page }) => {
  await seedFilters(page);
  await mockRouteViewerApis(page, { runDate: RUN_DATE });
  await mockBranches(page, true);
  await mockRunsByBranch(page);
  await page.route(/\/api\/runviewer\/runs\/overview(\?.*)?$/, (route: Route) =>
    route.fulfill({ json: { response: [
      overviewRow(6, 'Palmerston North', 2, 1, 'North'),
      overviewRow(7, 'Wellington', 3, 2, 'South'),
      overviewRow(999, 'Unknown', 1, null, 'No branch'),
    ] } }));
  await page.goto(`/route-viewer?runDate=${RUN_DATE}`);

  const north = page.getByRole('button', { name: 'North', exact: true });
  await expect(north).toBeVisible({ timeout: 15_000 });
  await north.click();

  await expect(page.getByRole('button', { name: 'South', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Wellington', exact: true })).toBeVisible();
  await expect(page.getByText('No branch', { exact: true })).toBeVisible();
  await expect(north).toHaveAttribute('aria-pressed', 'true');
  await expect(runName(page, 'South Run')).toHaveCount(0);
  await expect.poll(() => storedFilters(page)).toMatchObject({ v: 3, branchIds: [1], regionIds: [] });
});

test('clicking the Unknown row never saves region 999 and the Run List still shows runs', async ({ page }) => {
  await seedFilters(page);
  await mockRouteViewerApis(page, { runDate: RUN_DATE });
  await page.route(/\/api\/runviewer\/runs\/overview(\?.*)?$/, (route: Route) =>
    route.fulfill({ json: { response: [overviewRow(6, 'Palmerston North', 2), overviewRow(999, 'Unknown', 1)] } }));
  // A runs call with regionIds 999 would answer nothing, like the real server.
  await page.route(/\/api\/runviewer\/runs(\?.*)?$/, (route: Route) => {
    const url = new URL(route.request().url());
    const rows = url.searchParams.get('regionIds') === '999' ? [] : [NORTH_RUN, SOUTH_RUN];
    return route.fulfill({ json: { response: rows } });
  });
  await page.goto(`/route-viewer?runDate=${RUN_DATE}`);

  const unknown = page.getByRole('button', { name: 'Unknown', exact: true });
  await expect(unknown).toBeVisible({ timeout: 15_000 });
  await unknown.click();
  await page.waitForTimeout(1_000);

  const saved = await storedFilters(page);
  expect(saved.regionIds ?? []).not.toContain(999);
  await expect(runName(page, 'North Run')).toBeVisible();
});

test('a saved region 999 is dropped on load: no runs call carries it', async ({ page }) => {
  const seen: string[] = [];
  await seedFilters(page, { regionIds: [999] });
  await mockRouteViewerApis(page, { runDate: RUN_DATE });
  await mockRunsByBranch(page, seen);
  await page.goto(`/route-viewer?runDate=${RUN_DATE}`);

  await expect(runName(page, 'North Run')).toBeVisible({ timeout: 15_000 });
  expect(seen.some((s) => new URLSearchParams(s).get('regionIds')?.split(',').includes('999'))).toBe(false);
});

// ---- Route Builder ---------------------------------------------------------

const env = { messageId: 'x', success: true, messages: [] };
const json = (r: Route, data: unknown) =>
  r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(data) });
const job = (id: number) => ({
  bulkJobId: id, jobNumber: `J-${id}`, bookDate: '2031-01-01', bookTime: '09:00:00', jobStatus: 0,
  clientId: 1, clientCode: 'EXMPL', amount: 0, speed: 3, speedName: 'Standard',
  fromCompany: null, fromAddress: 'Depot', fromSuburb: 'Wiri', fromPostCode: 2022,
  toCompany: null, toAddress: `${id} Sample Street`, toSuburb: 'Otahuhu', toPostCode: 1062,
  size: 0, qty: 1, weight: 0, courierId: null, courierName: null, clientRefa: null, clientRefb: null,
  ourRef: null, notes: null, pickUpLatitude: '-36.80', pickUpLongitude: '174.70',
  deliveryLatitude: '-36.90', deliveryLongitude: '174.80', prebookJob: false, onHold: false,
  void: false, done: false, bulkRunId: null, runName: null, runOrder: null, multiboxParentId: null,
  parentId: null, regionId: null, stopKind: null,
});

test('Route Builder: picking a branch narrows the job list and offers the outside-filter hint', async ({ page }) => {
  const seen: string[] = [];
  await mockEverything(page);
  await page.route(/\/api\/regions(\?.*)?$/, (r) => json(r, []));
  await page.route(/\/api\/speeds(\?.*)?$/, (r) => json(r, []));
  await page.route(/\/api\/fleets$/, (r) => json(r, { ...env, fleets: [] }));
  await page.route(/\/api\/couriers$/, (r) => json(r, { ...env, potentialCouriers: [] }));
  await page.route(/\/api\/jobs\/filters\/clients/, (r) => json(r, { ...env, response: { clients: [] } }));
  await page.route(/\/api\/jobs\/filters\/refs/, (r) => json(r, { ...env, ourRefs: [] }));
  await page.route(/\/api\/vehicle-sizes$/, (r) => json(r, { ...env, response: [] }));
  await page.route(/\/api\/runs(\?.*)?$/, (r) => json(r, { ...env, response: [], maxJsonLength: 0 }));
  await page.route(/\/api\/jobs(\?.*)?$/, (r) => {
    const url = new URL(r.request().url());
    seen.push(url.search);
    const bulkJobs = url.searchParams.get('branchIds') === '1' ? [job(1)] : [job(1), job(2)];
    return json(r, { ...env, bulkJobs, maxJsonLength: 0 });
  });
  await mockBranches(page, true);
  await page.goto('/routes');

  await expect(page.getByLabel('Select job J-2')).toBeVisible({ timeout: 15_000 });
  await branchesButton(page).click();
  await page.getByRole('checkbox', { name: 'North' }).check();
  await page.keyboard.press('Escape');

  await expect(page.getByLabel('Select job J-2')).toHaveCount(0);
  await expect(page.getByLabel('Select job J-1')).toBeVisible();
  expect(seen.some((s) => new URLSearchParams(s).get('branchIds') === '1')).toBe(true);
  const hint = page.getByRole('status').filter({ hasText: 'outside your filter' });
  await expect(hint).toHaveText('1 job on this date is outside your filter. Clear filters to see it.');
});
