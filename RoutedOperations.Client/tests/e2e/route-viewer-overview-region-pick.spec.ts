import { test, expect, type Page, type Route } from '@playwright/test';
import { mockRouteViewerApis } from './fixtures/routeViewerMocks';

// UC #1042: the Overview box is the region picker, so clicking a region in it
// must not empty, reload or filter the box itself. The run list and the region
// filter still change; the picked row is marked.

const FILTER_KEY = 'rv-filters:0:dev@example.com';
const RUN_DATE = '2026-08-19';

const region = (regionId: number, name: string, total: number) => ({
  regionId, region: name, total, sortScan: 0, runScan: 0, pickedUp: 0, toDo: total,
  percent: 0, class: 'red', active: true, pallet: null,
});
const ALL = [region(6, 'Palmerston North', 1), region(7, 'Wellington', 3)];

/** Overview mock: unfiltered -> both regions at once; filtered by region ->
 *  only that region, after a delay (long enough to see a blanked box). */
async function mockOverview(page: Page, seen: string[]) {
  await page.route(/\/api\/runviewer\/runs\/overview(\?.*)?$/, async (route: Route) => {
    const url = new URL(route.request().url());
    seen.push(url.search);
    const regionIds = url.searchParams.get('regionIds');
    if (!regionIds) return route.fulfill({ json: { response: ALL } });
    await new Promise((r) => setTimeout(r, 1_500));
    const ids = regionIds.split(',').map(Number);
    return route.fulfill({ json: { response: ALL.filter((x) => ids.includes(x.regionId)) } });
  });
}

test.beforeEach(async ({ page }) => {
  await page.addInitScript((key) => {
    window.localStorage.setItem(key, JSON.stringify({
      clientIds: [], regionIds: [], speedIds: [], courierId: null,
      activeRegionsOnly: true, availableCouriersOnly: false, viewMode: 'Combined',
    }));
  }, FILTER_KEY);
});

test('clicking a region keeps every Overview row and marks the picked one (#1042)', async ({ page }) => {
  const seen: string[] = [];
  await mockRouteViewerApis(page, { runDate: RUN_DATE });
  await mockOverview(page, seen);
  await page.goto(`/route-viewer?runDate=${RUN_DATE}`);

  const wellington = page.getByRole('row', { name: /^Wellington/ });
  const palmy = page.getByRole('row', { name: /^Palmerston North/ });
  await expect(wellington).toBeVisible({ timeout: 15_000 });
  await expect(palmy).toBeVisible();

  const before = seen.filter((s) => !s.includes('regionIds')).length;
  await wellington.click();

  // Straight after the click (inside the filtered request's delay) and after it.
  await expect(palmy).toBeVisible({ timeout: 500 });
  await expect(wellington).toBeVisible({ timeout: 500 });
  await page.waitForTimeout(2_000);
  await expect(palmy).toBeVisible();
  await expect(wellington).toHaveAttribute('aria-selected', 'true');
  await expect(palmy).not.toHaveAttribute('aria-selected', 'true');

  // The Overview's own (unfiltered) query does not run again on a region click.
  expect(seen.filter((s) => !s.includes('regionIds')).length).toBe(before);
});
