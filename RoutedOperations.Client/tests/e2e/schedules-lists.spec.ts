import { test, expect, type Page, type Route } from '@playwright/test';

/**
 * FE3 (Schedules NEW drawer redesign, spec part B, M6 + M7): one list frame
 * for Schedules, Schedule Bundles, Zone groups and Recurring routes, with
 * the search and every filter in the URL.
 *
 * Every /api/* call is stubbed, so no database is needed. The schedules
 * stub filters on `active` and `q` like the server does (BE1), so the
 * tests see what an operator would see.
 */

const json = (route: Route, response: unknown, status = 200) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify({ response }) });

const sched = (scheduleId: number, name: string, isActive: boolean, extra: Record<string, unknown> = {}) => ({
  scheduleId, name, isDefault: true, isActive,
  legacyClientId: null, legacyClientCode: null,
  regionId: 1, regionName: 'Auckland', speedId: 2, speedName: 'Standard',
  activeDays: [1, 2, 3, 4, 5], activeZonesCount: 0, clientCount: 0,
  postcodeCount: 0, polygonCount: 0, autoBook: true, hasActiveLinehaul: false,
  linkedClientCodes: [], baseScheduleId: null, modifiedDate: null, modifiedBy: null, modifiedByName: null,
  ...extra,
});

const SCHEDULES = [
  sched(1, 'Pre 8am Medical', true, { modifiedDate: '2026-12-01T01:30:00Z', modifiedBy: 501, modifiedByName: 'Kevin C' }),
  sched(2, 'Afternoon Freight', true),
  sched(3, 'Old Night Run', false),
];

/** Server-side `*` wildcard, as GET /api/v2/schedules applies it. */
const wild = (text: string, needle: string) => {
  const parts = needle.toLowerCase().split('*').filter((p) => p !== '');
  let at = 0;
  const t = text.toLowerCase();
  for (const p of parts) { const i = t.indexOf(p, at); if (i < 0) return false; at = i + p.length; }
  return true;
};

async function stub(page: Page, opts: { activeFails?: boolean } = {}) {
  const listCalls: URLSearchParams[] = [];
  const activePosts: unknown[] = [];
  await page.route('**/api/**', (r) => json(r, []));
  await page.route('**/api/schedules/lookups', (r) =>
    json(r, {
      depots: [], speeds: [{ id: 2, name: 'Standard' }, { id: 5, name: 'Overnight' }], couriers: [], clients: [],
      dropOffLocations: [], postcodeGroups: [], linehaulRuns: [], zoneNumbers: [], storageStates: [],
      deliveryStates: [], pickupBoxDiscounts: [],
    }));
  await page.route('**/api/v2/schedules?**', (route) => {
    const p = new URL(route.request().url()).searchParams;
    listCalls.push(p);
    const active = p.get('active') ?? 'all';
    const q = p.get('q') ?? '';
    const rows = SCHEDULES
      .filter((s) => active === 'all' || (active === 'active') === s.isActive)
      .filter((s) => !q || q.replace(/\*/g, '') === '' || (q.includes('*') ? wild(s.name, q) : s.name.toLowerCase().includes(q.toLowerCase())));
    const size = Number(p.get('pageSize') ?? 50);
    return json(route, { rows: rows.slice(0, size), total: rows.length, page: Number(p.get('page') ?? 0), pageSize: size });
  });
  await page.route('**/api/v2/schedules/*/is-active', async (route) => {
    activePosts.push(JSON.parse(route.request().postData() ?? '{}'));
    if (opts.activeFails) return route.fulfill({ status: 500, contentType: 'application/json', body: '{"message":"SqlException: deadlock victim"}' });
    return json(route, { isActive: false });
  });
  await page.route('**/api/v2/schedule-bundles', (r) =>
    json(r, [
      { bundleId: 1, name: 'AKL medical overnight bundle', description: 'Day one', isActive: true, scheduleCount: 1, clientCount: 2, scheduleIds: [1], scheduleNames: ['Pre 8am Medical'] },
      { bundleId: 2, name: 'Freight starter', description: '', isActive: true, scheduleCount: 1, clientCount: 0, scheduleIds: [2], scheduleNames: ['Afternoon Freight'] },
    ]));
  await page.route('**/api/territory/bootstrap', (r) =>
    json(r, {
      countryCode: 'NZ',
      depots: [{ id: 8, name: 'Auckland', active: true }],
      postcodeGroups: [
        { id: 61, name: 'Auckland Metro', depotId: 8, depotName: 'Auckland', clientId: null, clientCode: null, postcodeCount: 4, zoneCount: 1, polygonCount: 0, deliveryScheduleCount: 0, pickupScheduleCount: 0 },
        { id: 62, name: 'WOOP Own Area', depotId: 8, depotName: 'Auckland', clientId: 16867, clientCode: 'WOOP', postcodeCount: 2, zoneCount: 1, polygonCount: 0, deliveryScheduleCount: 0, pickupScheduleCount: 0 },
      ],
      nzPostcodes: [], usZipZones: [], zoneNames: [], zoneGroups: [],
    }));
  return { listCalls, activePosts };
}

const BASE_ROUTE = {
  defaultTargetType: null, defaultTargetId: null, defaultTargetName: '',
  scheduleId: null, scheduleName: '', scheduleWindow: '', schedules: [],
  zipcodes: [], bulkPolygons: [], rosterEntryCount: 0, bookingCount: 0, mappedStopsCount: 0,
  createdAt: '2026-11-01T00:00:00Z', updatedAt: null, origin: null, direction: 1, depotId: null, depotName: '',
};

test.describe('Schedules list (FE3)', () => {
  test('opens on Active, an inactive schedule is one click away and says Inactive in words', async ({ page }) => {
    const { listCalls } = await stub(page);
    await page.goto('/schedules-new');
    await expect(page.getByText('Pre 8am Medical')).toBeVisible();
    await expect(page.getByText('Old Night Run')).toHaveCount(0);
    expect(listCalls.at(-1)?.get('active')).toBe('active');
    // The default stays out of the URL.
    expect(new URL(page.url()).searchParams.has('active')).toBe(false);

    await page.getByTestId('schedules-active-filter').getByText('Inactive', { exact: true }).click();
    await expect(page.getByText('Old Night Run')).toBeVisible();
    await expect(page.getByTestId('schedule-active-state-3')).toContainText('Inactive');
    await expect(page.getByText('Showing 1 of 1 inactive schedule')).toBeVisible();
    await expect(page).toHaveURL(/active=inactive/);
    expect(listCalls.at(-1)?.get('active')).toBe('inactive');

    // A pasted link / reload reproduces the list.
    await page.reload();
    await expect(page.getByText('Old Night Run')).toBeVisible();
    await expect(page.getByText('Pre 8am Medical')).toHaveCount(0);
  });

  test('the row switch asks first, does not open the row, and a failure puts it back with a plain message', async ({ page }) => {
    const { activePosts } = await stub(page, { activeFails: true });
    await page.goto('/schedules-new');
    const sw = page.getByRole('switch', { name: 'Active: Afternoon Freight' });
    await expect(sw).toBeChecked();
    await sw.click({ force: true });
    await expect(page.getByText('Turn off schedule?')).toBeVisible();
    await page.getByRole('button', { name: 'Turn off', exact: true }).click();
    await expect.poll(() => activePosts.length).toBe(1);
    await expect(page.getByText(/Couldn't change Active on "Afternoon Freight"\. It is back as it was/)).toBeVisible();
    await expect(page.getByText(/SqlException/)).toHaveCount(0);
    await expect(sw).toBeChecked();
    // The switch never opened the row.
    expect(new URL(page.url()).searchParams.has('edit')).toBe(false);
  });

  test('shows when and by whom a schedule was last changed, empty for old rows', async ({ page }) => {
    await stub(page);
    await page.goto('/schedules-new');
    await expect(page.getByTestId('schedule-changed-by-1')).toHaveText(/^Changed by Kevin C on .+/);
    await expect(page.getByTestId('schedule-changed-by-2')).toHaveCount(0);
    await expect(page.getByText(/not recorded/i)).toHaveCount(0);
  });

  test('* is a wildcard, the search lives in the URL and typing adds no history', async ({ page }) => {
    const { listCalls } = await stub(page);
    await page.goto('/schedules-new');
    await expect(page.getByText('Pre 8am Medical')).toBeVisible();
    const historyBefore = await page.evaluate(() => history.length);
    await page.getByRole('searchbox', { name: 'Search schedules' }).pressSequentially('pre*med', { delay: 30 });
    await expect(page.getByText('Afternoon Freight')).toHaveCount(0);
    await expect(page.getByText('Pre 8am Medical')).toBeVisible();
    await expect(page).toHaveURL(/q=pre\*med/);
    expect(listCalls.at(-1)?.get('q')).toBe('pre*med');
    expect(await page.evaluate(() => history.length)).toBe(historyBefore);
  });

  test('changes made straight after each other all land in the URL', async ({ page }) => {
    const { listCalls } = await stub(page);
    await page.goto('/schedules-new');
    await expect(page.getByText('Pre 8am Medical')).toBeVisible();
    // Three clicks in one go, faster than the URL can follow.
    await page.evaluate(() => {
      const filter = document.querySelector('[data-testid="schedules-active-filter"]')!;
      const radio = (v: string) => filter.querySelector<HTMLInputElement>(`input[value="${v}"]`)!;
      radio('inactive').click();
      radio('active').click();
      radio('all').click();
    });
    await page.getByRole('searchbox', { name: 'Search schedules' }).fill('night');
    await expect(page).toHaveURL(/q=night/);
    await expect(page).toHaveURL(/active=all/);
    await expect(page.getByText('Old Night Run')).toBeVisible();
    await expect(page.getByTestId('schedules-active-filter').locator('input[value="all"]')).toBeChecked();
    expect(listCalls.at(-1)?.get('active')).toBe('all');
    expect(listCalls.at(-1)?.get('q')).toBe('night');

    // Typing, then a filter before the search has settled: neither is lost.
    await page.getByRole('searchbox', { name: 'Search schedules' }).fill('old');
    await page.getByTestId('schedules-active-filter').getByText('Inactive', { exact: true }).click();
    await expect(page).toHaveURL(/q=old/);
    await expect(page).toHaveURL(/active=inactive/);

    // Typing, then another tab before the search has settled: it stays behind.
    await page.getByRole('searchbox', { name: 'Search schedules' }).fill('gone');
    await page.getByRole('tab', { name: /Schedule Bundles/ }).click();
    await expect(page.getByText('Freight starter')).toBeVisible();
    await page.waitForTimeout(400);
    expect(new URL(page.url()).search).toBe('?tab=bundles');
  });

  test('bad values in a link are ignored and a filter change goes back to page 1', async ({ page }) => {
    const { listCalls } = await stub(page);
    await page.goto('/schedules-new?active=bogus&speeds=abc,-1&type=nope&page=3');
    await expect(page.getByText('Pre 8am Medical')).toBeVisible();
    const first = listCalls[0];
    expect(first.get('active')).toBe('active');
    expect(first.has('speedIds')).toBe(false);
    expect(first.get('type')).toBe('all');
    // ?page=3 is the third page (0-based 2 on the wire).
    expect(first.get('page')).toBe('2');

    await page.getByTestId('schedules-active-filter').getByText('All', { exact: true }).click();
    await expect(page.getByText('Old Night Run')).toBeVisible();
    expect(new URL(page.url()).searchParams.has('page')).toBe(false);
    expect(listCalls.at(-1)?.get('page')).toBe('0');
  });

  test('a filter that hides everything offers Clear filters, and a tab change does not carry filters', async ({ page }) => {
    await stub(page);
    await page.goto('/schedules-new?q=zzz');
    await expect(page.getByText('No schedules match these filters.')).toBeVisible();
    await page.getByTestId('schedules-list').getByRole('button', { name: /Clear/ }).first().click();
    await expect(page.getByText('Pre 8am Medical')).toBeVisible();

    await page.goto('/schedules-new?q=pre&active=all');
    await page.getByRole('tab', { name: /Schedule Bundles/ }).click();
    await expect(page).toHaveURL(/tab=bundles/);
    const params = new URL(page.url()).searchParams;
    expect(params.has('q')).toBe(false);
    expect(params.has('active')).toBe(false);
  });
});

test.describe('Schedule bundles, zone groups and routes (FE3)', () => {
  test('bundles: search with * keeps its place in the URL and has no Active filter', async ({ page }) => {
    await stub(page);
    await page.goto('/schedules-new?tab=bundles');
    await expect(page.getByText('Freight starter')).toBeVisible();
    // No Active filter (Kevin, 30 Dec); the table's own Active column stays.
    await expect(page.getByTestId('bundles-list').getByRole('radio', { name: 'Active' })).toHaveCount(0);
    await page.getByRole('searchbox', { name: 'Search bundles' }).fill('akl*bundle');
    await expect(page.getByText('Freight starter')).toHaveCount(0);
    await expect(page.getByText('Showing 1 of 2 bundles')).toBeVisible();
    await expect(page).toHaveURL(/q=akl\*bundle/);
    await page.reload();
    await expect(page.getByRole('searchbox', { name: 'Search bundles' })).toHaveValue('akl*bundle');
    await expect(page.getByText('Freight starter')).toHaveCount(0);
  });

  test('zone groups: type filter and search in the URL, sub-view from the link', async ({ page }) => {
    await stub(page);
    await page.goto('/schedules-new?tab=zonegroups&scope=client');
    await expect(page.getByText('WOOP Own Area')).toBeVisible();
    await expect(page.getByText('Auckland Metro')).toHaveCount(0);
    await page.getByRole('searchbox', { name: 'Search postcode groups' }).fill('nothing*here');
    await expect(page.getByText('Nothing matches these filters.')).toBeVisible();
    await page.getByTestId('zonegroups-list').getByRole('button', { name: 'Clear filters' }).click();
    await expect(page.getByText('Auckland Metro')).toBeVisible();
    expect(new URL(page.url()).searchParams.has('scope')).toBe(false);

    await page.goto('/schedules-new?tab=zonegroups&view=zones');
    await expect(page.getByRole('radio', { name: /^Postcodes$/ })).toBeChecked();
  });

  test('routes: Active by default, Inactive and All one click away, kept on reload', async ({ page }) => {
    await page.route('**/api/**', (r) => json(r, []));
    await page.route('**/api/recurring-routes', (r) =>
      json(r, [
        { ...BASE_ROUTE, routeId: 1, name: 'North Loop', area: 'Auckland', active: true },
        { ...BASE_ROUTE, routeId: 2, name: 'Paused Run', area: 'Hamilton', active: false },
      ]));
    await page.goto('/recurring-routes');
    await expect(page.getByRole('button', { name: 'Edit route North Loop' })).toBeVisible({ timeout: 15_000 });
    await expect(page.getByRole('button', { name: 'Edit route Paused Run' })).toHaveCount(0);

    await page.getByTestId('routes-active-filter').getByText('Inactive', { exact: true }).click();
    await expect(page.getByRole('button', { name: 'Edit route Paused Run' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Edit route North Loop' })).toHaveCount(0);
    await expect(page).toHaveURL(/active=inactive/);

    await page.reload();
    await expect(page.getByRole('button', { name: 'Edit route Paused Run' })).toBeVisible({ timeout: 15_000 });
    await page.getByTestId('routes-active-filter').getByText('All', { exact: true }).click();
    await expect(page.getByText('2 routes configured (active and inactive)')).toBeVisible();

    await page.getByRole('searchbox', { name: 'Search routes' }).fill('pau*run');
    await expect(page.getByText('Showing 1 of 2 routes (active and inactive)')).toBeVisible();
  });
});
