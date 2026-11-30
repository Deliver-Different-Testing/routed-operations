import { test, expect, type Page, type Route } from '@playwright/test';
import { applyUserOverride, mockEverything } from './fixtures/npSession';

// Home page: greeting, date and today's counts, end to end in a real browser.
//
// The browser runs on NZ time while the tenant is Medical, whose zone Hub
// passes on as the Windows name 'Pacific Standard Time'. 2pm Wed 2 Dec in NZ
// is 5pm Tue 1 Dec for Medical, so a page that falls back to the browser clock
// greets with the wrong part of day, shows the wrong day and asks Route Viewer
// for the wrong date. The NZ tenant case runs the browser in Los Angeles for
// the same reason the other way round.
//
// Run rows copy the shape of a real /api/runviewer/runs response (local NZ,
// 18 Jun 2026): jobs booked for a partner by the prebook monitor carry only
// tucJob.NpAgentId, so the row has isNpAgent=true with courierId and
// agentName both null.

const NOW = new Date('2026-12-02T01:00:00Z'); // Wed 2 Dec 14:00 NZDT, Tue 1 Dec 17:00 PST

const run = (over: Record<string, unknown>) => ({
  id: 1, name: 'RUN', area: 'North', jobs: 3, incompleteJobs: 3, status: 'LIVE',
  isMissing: false, courierId: 7, courierName: 'Kev', agentName: null, isNpAgent: false, ...over,
});

const RUNS = [
  run({ id: 1 }),                                                       // driver: assigned
  run({ id: 2, courierId: null, courierName: null, isNpAgent: true }),  // partner, NpAgentId only
  run({ id: 3, courierId: null, courierName: null, isNpAgent: true }),  // partner, NpAgentId only
  run({ id: 4, courierId: null, courierName: null }),                   // nobody: unassigned
  run({ id: 5, courierId: null, courierName: null, jobs: 2, incompleteJobs: 0 }), // all done
  run({ id: 6, courierId: null, courierName: null, jobs: 0, incompleteJobs: 0 }), // empty
  run({ id: 7, isMissing: true }),                                      // exception
];

async function mockToday(page: Page, requested: string[]) {
  const json = (data: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify({ response: data }) });
  await page.route(/\/api\/runviewer\/runs\/overview/, (r: Route) => {
    requested.push(r.request().url());
    return r.fulfill(json([{ regionId: 1, region: 'North', total: 15, pickedUp: 4, toDo: 11 }]));
  });
  await page.route(/\/api\/runviewer\/runs(\?.*)?$/, (r: Route) => {
    requested.push(r.request().url());
    return r.fulfill(json(RUNS));
  });
}

test.describe('Home page - tenant clock and today counts', () => {
  test.use({ timezoneId: 'Pacific/Auckland' });

  test.beforeEach(async ({ page }) => {
    await page.clock.setFixedTime(NOW);
    await mockEverything(page);
  });

  test('a US tenant with a Windows zone name sees its own day, not the browser day', async ({ page }) => {
    const requested: string[] = [];
    await applyUserOverride(page, { timeZone: 'Pacific Standard Time', isUsTenant: true, fullName: 'Medical Admin' });
    await mockToday(page, requested);
    await page.goto('/dashboard');

    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Good evening, Medical');
    await expect(page.getByText('Tuesday, December 1', { exact: true })).toBeVisible();
    await expect(page.getByText('Wednesday', { exact: false })).toHaveCount(0);
    // The counts ask Route Viewer for the tenant's today too.
    await expect.poll(() => requested.length).toBeGreaterThanOrEqual(2);
    for (const url of requested) expect(url).toContain('runDate=2026-12-01');
  });

  test('rows flagged for a partner are not counted as nobody assigned', async ({ page }) => {
    await applyUserOverride(page, { isNetworkPartner: false, npAgentId: null });
    await mockToday(page, []);
    await page.goto('/dashboard');

    const today = page.getByRole('region', { name: 'Today' });
    await expect(today.getByRole('link', { name: '6 Runs today' })).toBeVisible();
    await expect(today.getByRole('link', { name: '15 Jobs today' })).toBeVisible();
    await expect(today.getByRole('link', { name: '4 Picked up' })).toBeVisible();
    await expect(today.getByRole('link', { name: '1 Runs with nobody assigned' })).toBeVisible();
    await expect(today.getByRole('link', { name: '1 On the exceptions list' })).toBeVisible();
    await expect(today.getByText('Runs with no driver or partner')).toHaveCount(0);
  });

  test('a partner sees the exceptions count for their own jobs', async ({ page }) => {
    // The server filters the run list to the partner's jobs (@NpAgentId), so
    // whatever comes back is theirs; the tile stays. A client mock cannot
    // prove that filter: this only guards that the tile is not hidden for
    // partners (it passes on the old code too).
    await applyUserOverride(page, { isNetworkPartner: true, npAgentId: 42 });
    await mockToday(page, []);
    await page.goto('/dashboard');

    const today = page.getByRole('region', { name: 'Today' });
    await expect(today.getByRole('link', { name: '1 On the exceptions list' })).toBeVisible();
  });
});

test.describe('Home page - NZ tenant, browser elsewhere', () => {
  test.use({ timezoneId: 'America/Los_Angeles' });

  test('an NZ tenant sees its own day, day first, not the browser day', async ({ page }) => {
    const requested: string[] = [];
    await page.clock.setFixedTime(NOW);
    await mockEverything(page);
    await applyUserOverride(page, { timeZone: 'New Zealand Standard Time', isUsTenant: false, fullName: 'Kev Chen' });
    await mockToday(page, requested);
    await page.goto('/dashboard');

    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Good afternoon, Kev');
    await expect(page.getByText('Wednesday, 2 December', { exact: true })).toBeVisible();
    await expect.poll(() => requested.length).toBeGreaterThanOrEqual(2);
    for (const url of requested) expect(url).toContain('runDate=2026-12-02');
  });
});
