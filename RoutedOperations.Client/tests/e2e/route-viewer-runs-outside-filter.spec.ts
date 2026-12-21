import { test, expect, type Page, type Route } from '@playwright/test';
import { mockRouteViewerApis, PALMERSTON_NORTH_REGION_ID } from './fixtures/routeViewerMocks';

// Card kevin-route-runs-region-filter-2026-12-19, spec rev 2.
//   R4: under a Region filter the Run List says how many runs on the date the
//       filter hides, with a Clear filters button.
//   R5: a saved region from before v2 that hides every run on today's date is
//       cleared once on load; a date other than today and a v3 filter are left
//       alone, and so is a region that hides only some runs or a day with no runs.
//   M3 (P2): storage moved to v3 (adds branchIds), so seeds and asserts use v: 3.
//       The mocks leave /filters/branches to the catch-all (enabled missing =
//       Branch control hidden), so no branchIds is ever sent here.
//   Cost: the unfiltered runs call only happens while a region is picked, and
//       it differs from the filtered call by regionIds only (so N is honest).
// The runs endpoint answers by the regionIds parameter: filtered = the real
// run only, unfiltered = the real run plus route runs (Route A is split
// across two couriers, still one run).
// Run names are matched exactly: a plain getByText('Route B') also matches
// the "Route Builder" nav link.

const FILTER_KEY = 'rv-filters:0:dev@example.com';
const OLD_DATE = '2026-08-19';

const run = (id: number, name: string, courierCode: string | null = null) => ({
  id, name, area: 'Palmerston North', suburbs: null, fromCities: null, toLocationName: null,
  velocity: null, hashKey: null, status: 'LIVE', jobs: 2, incompleteJobs: 2, totalPickup: 0,
  incompletePickup: 0, hasReturns: false, returnsTotal: 0, isMissing: false, preAssigned: 0,
  isActive: 1, courierName: courierCode, courierCode, courierPercentageFormatted: null,
  courierOnlineStatus: '', courierOfflineMins: '', agentName: null, isNpAgent: false,
});
const REAL = run(96247, 'Real Run');
const ROUTE_A = [run(-12, 'Route A', 'AAA'), run(-12, 'Route A', 'BBB')];
const ROUTE_B = run(-13, 'Route B');

interface RunsMockOptions { unfilteredStatus?: number; unfilteredDelayMs?: number }

/** Answers /runviewer/runs by whether regionIds is set, and records every query string in `seen`. */
async function mockRuns(page: Page, filtered: unknown[], unfiltered: unknown[], seen: string[] = [], o: RunsMockOptions = {}) {
  await page.route(/\/api\/runviewer\/runs(\?.*)?$/, async (route: Route) => {
    const url = new URL(route.request().url());
    seen.push(url.search);
    if (url.searchParams.get('regionIds')) return route.fulfill({ json: { response: filtered } });
    if (o.unfilteredDelayMs) await new Promise((r) => setTimeout(r, o.unfilteredDelayMs));
    if (o.unfilteredStatus) return route.fulfill({ status: o.unfilteredStatus, json: { message: 'boom' } });
    return route.fulfill({ json: { response: unfiltered } });
  });
}

async function seedFilters(page: Page, stored: Record<string, unknown>) {
  await page.addInitScript(([key, value]) => {
    window.localStorage.setItem(key, value);
  }, [FILTER_KEY, JSON.stringify({
    clientIds: [], speedIds: [], courierId: null, activeRegionsOnly: true,
    availableCouriersOnly: false, viewMode: 'Combined', ...stored,
  })] as const);
}

const storedFilters = (page: Page) =>
  page.evaluate((key) => JSON.parse(window.localStorage.getItem(key) || '{}'), FILTER_KEY);
const hint = (page: Page) => page.getByRole('status').filter({ hasText: 'outside your filter' });
const runName = (page: Page, name: string) => page.getByText(name, { exact: true });

test('R4: hint counts hidden runs once per run id and Clear filters brings them back', async ({ page }) => {
  await seedFilters(page, { v: 3, regionIds: [PALMERSTON_NORTH_REGION_ID] });
  await mockRouteViewerApis(page, { runDate: OLD_DATE });
  await mockRuns(page, [REAL], [REAL, ...ROUTE_A, ROUTE_B]);
  await page.goto(`/route-viewer?runDate=${OLD_DATE}`);

  await expect(hint(page)).toHaveText('2 runs on this date are outside your filter. Clear filters to see them.', { timeout: 15_000 });
  await expect(runName(page, 'Real Run')).toBeVisible();
  await expect(runName(page, 'Route B')).toHaveCount(0);

  // A real button: reachable and usable from the keyboard.
  await hint(page).getByRole('button', { name: 'Clear filters' }).focus();
  await page.keyboard.press('Enter');
  await expect(hint(page)).toHaveCount(0);
  await expect(runName(page, 'Route B')).toBeVisible();
  const saved = await storedFilters(page);
  expect(saved.regionIds).toEqual([]);
  expect(saved.v).toBe(3);
});

test('cost: with no region picked there is one runs call and no hint', async ({ page }) => {
  const seen: string[] = [];
  await seedFilters(page, { v: 3, regionIds: [] });
  await mockRouteViewerApis(page, { runDate: OLD_DATE });
  await mockRuns(page, [REAL], [REAL, ROUTE_B], seen);
  await page.goto(`/route-viewer?runDate=${OLD_DATE}`);

  await expect(runName(page, 'Route B')).toBeVisible({ timeout: 15_000 });
  await page.waitForTimeout(1_500);
  expect(seen.filter((s) => s.includes('regionIds'))).toHaveLength(0);
  expect(seen).toHaveLength(1);
  await expect(hint(page)).toHaveCount(0);
});

test('cost: with a region, the unfiltered call differs from the filtered one by regionIds only', async ({ page }) => {
  const seen: string[] = [];
  await seedFilters(page, { v: 3, regionIds: [PALMERSTON_NORTH_REGION_ID], clientIds: [11], speedIds: [22] });
  await mockRouteViewerApis(page, { runDate: OLD_DATE });
  await mockRuns(page, [REAL], [REAL, ROUTE_B], seen);
  await page.goto(`/route-viewer?runDate=${OLD_DATE}`);

  await expect(hint(page)).toHaveText('1 run on this date is outside your filter. Clear filters to see it.', { timeout: 15_000 });
  const withRegion = seen.filter((s) => s.includes('regionIds'));
  const without = seen.filter((s) => !s.includes('regionIds'));
  expect(withRegion).toHaveLength(1);
  expect(without).toHaveLength(1);
  const filteredParams = new URLSearchParams(withRegion[0]);
  filteredParams.delete('regionIds');
  const unfilteredParams = new URLSearchParams(without[0]);
  filteredParams.sort();
  unfilteredParams.sort();
  expect(unfilteredParams.toString()).toBe(filteredParams.toString());
  // The client and speed filters really are carried over (not just both missing).
  expect(unfilteredParams.get('clientIds')).toBe('11');
  expect(unfilteredParams.get('speedIds')).toBe('22');
});

test('R5: a pre-v2 saved region that hides every run today is cleared once', async ({ page }) => {
  await seedFilters(page, { regionIds: [PALMERSTON_NORTH_REGION_ID] });
  await mockRouteViewerApis(page);
  await mockRuns(page, [], [ROUTE_B]);
  await page.goto('/route-viewer');

  await expect(runName(page, 'Route B')).toBeVisible({ timeout: 15_000 });
  await expect.poll(() => storedFilters(page)).toMatchObject({ v: 3, regionIds: [] });
});

test('R5: a pre-v2 saved region that hides only some runs is kept, v3 is written', async ({ page }) => {
  await seedFilters(page, { regionIds: [PALMERSTON_NORTH_REGION_ID] });
  await mockRouteViewerApis(page);
  await mockRuns(page, [REAL], [REAL, ROUTE_B]);
  await page.goto('/route-viewer');

  await expect(hint(page)).toHaveText('1 run on this date is outside your filter. Clear filters to see it.', { timeout: 15_000 });
  await expect.poll(() => storedFilters(page)).toMatchObject({ v: 3, regionIds: [PALMERSTON_NORTH_REGION_ID] });
});

test('R5: a pre-v2 saved region on a day with no runs at all is kept, v3 is written', async ({ page }) => {
  await seedFilters(page, { regionIds: [PALMERSTON_NORTH_REGION_ID] });
  await mockRouteViewerApis(page);
  await mockRuns(page, [], []);
  await page.goto('/route-viewer');

  await expect.poll(() => storedFilters(page), { timeout: 15_000 }).toMatchObject({ v: 3, regionIds: [PALMERSTON_NORTH_REGION_ID] });
  await expect(hint(page)).toHaveCount(0);
});

test('R5: if the unfiltered call fails, nothing is cleared or written and no hint shows', async ({ page }) => {
  const seen: string[] = [];
  await seedFilters(page, { regionIds: [PALMERSTON_NORTH_REGION_ID] });
  await mockRouteViewerApis(page);
  await mockRuns(page, [], [ROUTE_B], seen, { unfilteredStatus: 500 });
  await page.goto('/route-viewer');

  await expect.poll(() => seen.filter((s) => !s.includes('regionIds')).length, { timeout: 15_000 }).toBeGreaterThan(0);
  await page.waitForTimeout(5_000);
  const saved = await storedFilters(page);
  expect(saved.regionIds).toEqual([PALMERSTON_NORTH_REGION_ID]);
  expect(saved.v).toBeUndefined();
  await expect(hint(page)).toHaveCount(0);
});

test('R5: a filter change by the operator before the decision wins (no clear later)', async ({ page }) => {
  const seen: string[] = [];
  await seedFilters(page, { regionIds: [PALMERSTON_NORTH_REGION_ID] });
  await mockRouteViewerApis(page);
  // The unfiltered call answers late, so the operator acts while R5 still waits.
  await mockRuns(page, [], [ROUTE_B], seen, { unfilteredDelayMs: 4_000 });
  await page.goto('/route-viewer');

  await expect.poll(() => seen.filter((s) => s.includes('regionIds')).length, { timeout: 15_000 }).toBeGreaterThan(0);
  // "Available couriers only" is a filter change that keeps the region.
  await page.getByRole('checkbox', { name: /available/i }).first().check();
  await page.waitForTimeout(6_000);
  const saved = await storedFilters(page);
  expect(saved.regionIds).toEqual([PALMERSTON_NORTH_REGION_ID]);
  expect(saved.v).toBe(3);
});

test('R5: a date other than today (a ?runDate= deep link) never clears the saved region', async ({ page }) => {
  await seedFilters(page, { regionIds: [PALMERSTON_NORTH_REGION_ID] });
  await mockRouteViewerApis(page, { runDate: OLD_DATE });
  await mockRuns(page, [], [ROUTE_B]);
  await page.goto(`/route-viewer?runDate=${OLD_DATE}`);

  // The hint still shows; only the automatic clear is skipped.
  await expect(hint(page)).toHaveText('1 run on this date is outside your filter. Clear filters to see it.', { timeout: 15_000 });
  const saved = await storedFilters(page);
  expect(saved.regionIds).toEqual([PALMERSTON_NORTH_REGION_ID]);
  expect(saved.v).toBeUndefined();
});
