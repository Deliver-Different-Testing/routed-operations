import { test, expect, type Page, type Route } from '@playwright/test';

/**
 * FE7 (usability rules 4, 5, 7, 8, 9, 10, 12, 13, 15): shared multi-select,
 * names with "+N", word search, Bundles client filter, sortable headers,
 * bundle Copy, disabled-save reasons, the route editor Back guard and the
 * time zone label. Every /api/* call is stubbed, so no database is needed.
 */

const json = (route: Route, response: unknown, status = 200) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify({ response }) });

const QUESTION = 'Discard unsaved changes?';

const sched = (scheduleId: number, name: string, extra: Record<string, unknown> = {}) => ({
  scheduleId, name, isDefault: true, isActive: true,
  legacyClientId: null, legacyClientCode: null,
  regionId: 1, regionName: 'Auckland', speedId: 2, speedName: 'Standard',
  activeDays: [1, 2, 3, 4, 5], activeZonesCount: 0, clientCount: 0,
  postcodeCount: 0, polygonCount: 0, autoBook: true, hasActiveLinehaul: false,
  linkedClientCodes: [], baseScheduleId: null, modifiedDate: null, modifiedBy: null, modifiedByName: null,
  ...extra,
});

const FIVE = [
  { id: 11, code: 'ACME', name: 'Acme Ltd' },
  { id: 12, code: 'BETA', name: 'Beta Foods' },
  { id: 13, code: 'CHIL', name: 'Chilled Co' },
  { id: 14, code: 'DELT', name: 'Delta Labs' },
  { id: 15, code: 'ECHO', name: 'Echo Health' },
];

const SCHEDULES = [
  sched(1, 'Pre 8am Medical', {
    isDefault: false, clientCount: 5, linkedClientCodes: FIVE.map((c) => c.code), linkedClients: FIVE,
    modifiedDate: '2026-12-01T01:30:00Z', modifiedBy: 501, modifiedByName: 'Kevin C',
  }),
  sched(2, 'Afternoon Freight'),
];

const BUNDLES = [
  { bundleId: 1, name: 'AKL medical overnight bundle', description: 'Day one', isActive: true, scheduleCount: 4, clientCount: 2,
    scheduleIds: [1, 2, 3, 4], scheduleNames: ['Pre 8am Medical', 'Afternoon Freight', 'Night Lab', 'Weekend Run'],
    clients: [{ id: 16867, code: 'WOOP', name: 'Woop Ltd' }, { id: 2, code: 'MED', name: 'Medlab' }] },
  { bundleId: 2, name: 'Freight starter', description: '', isActive: true, scheduleCount: 1, clientCount: 0,
    scheduleIds: [2], scheduleNames: ['Afternoon Freight'], clients: [] },
];

async function stub(page: Page) {
  const listCalls: URLSearchParams[] = [];
  const bundlePosts: unknown[] = [];
  await page.route('**/api/**', (r) => json(r, []));
  await page.route('**/api/schedules/lookups', (r) =>
    json(r, {
      depots: [], speeds: [{ id: 2, name: 'Standard' }, { id: 5, name: 'Overnight' }, { id: 7, name: 'Regional Link' }],
      couriers: [], clients: [], dropOffLocations: [], postcodeGroups: [], linehaulRuns: [], zoneNumbers: [],
      storageStates: [], deliveryStates: [], pickupBoxDiscounts: [],
    }));
  await page.route('**/api/schedules/clients**', (r) =>
    json(r, [{ id: 16867, name: 'Woop Ltd' }, { id: 2, name: 'Medlab' }]));
  await page.route('**/api/v2/schedules?**', (route) => {
    const p = new URL(route.request().url()).searchParams;
    // Skip the tab badge count query (pageSize=1); tests read the list call.
    if (p.get('pageSize') !== '1') listCalls.push(p);
    const rows = p.get('sort') === 'name' && p.get('dir') === 'desc' ? [...SCHEDULES].reverse() : SCHEDULES;
    return json(route, { rows, total: rows.length, page: Number(p.get('page') ?? 0), pageSize: 50 });
  });
  await page.route('**/api/v2/schedule-bundles', (r) => {
    if (r.request().method() === 'POST') {
      bundlePosts.push(JSON.parse(r.request().postData() ?? '{}'));
      return json(r, { bundleId: 9 });
    }
    return json(r, BUNDLES);
  });
  await page.route('**/api/territory/bootstrap', (r) =>
    json(r, {
      countryCode: 'NZ',
      depots: [{ id: 8, name: 'Auckland', active: true }],
      postcodeGroups: [
        { id: 61, name: 'Auckland Metro', depotId: 8, depotName: 'Auckland', clientId: null, clientCode: null,
          postcodeCount: 4, zoneCount: 1, polygonCount: 0, deliveryScheduleCount: 2, pickupScheduleCount: 0,
          deliveryScheduleNames: ['Pre 8am Medical', 'Afternoon Freight'], pickupScheduleNames: [],
          modifiedDate: '2026-12-01T01:30:00Z', modifiedBy: 501, modifiedByName: 'Kevin C' },
        { id: 62, name: 'WOOP Own Area', depotId: 8, depotName: 'Auckland', clientId: 16867, clientCode: 'WOOP',
          postcodeCount: 2, zoneCount: 1, polygonCount: 0, deliveryScheduleCount: 0, pickupScheduleCount: 0,
          deliveryScheduleNames: [], pickupScheduleNames: [] },
      ],
      nzPostcodes: [], usZipZones: [], zoneNames: [], zoneGroups: [],
    }));
  return { listCalls, bundlePosts };
}

/** A tenant user with a known zone, as the Razor host bootstraps it. */
async function nzUser(page: Page) {
  await page.addInitScript(() => {
    (window as unknown as { __APP_USER__: unknown }).__APP_USER__ = {
      currentTenantId: 1, fullName: 'Kevin C', email: null, timeZone: 'New Zealand Standard Time',
      countryCode: 'NZ', isUsTenant: false, isInternal: true, hereMapsApiKey: null, googleMapsKey: null,
      isNetworkPartner: false, npAgentId: null, clientTypeId: 4, contactId: null,
    };
  });
}

test.describe('Rule 4: one multi-select', () => {
  test('Speed filter has Select all, Clear and an "A, B +N" summary', async ({ page }) => {
    await stub(page);
    await page.goto('/schedules-new');
    await page.getByTestId('speed-multi-picker').click();
    await page.getByRole('button', { name: 'Select all' }).click();
    await expect(page).toHaveURL(/speeds=/);
    const picked = new URL(page.url()).searchParams.get('speeds')!.split(',').sort();
    expect(picked).toEqual(['2', '5', '7']);
    await page.keyboard.press('Escape');
    const summary = page.getByTestId('speed-multi-picker-summary');
    await expect(summary).toHaveText(/^[A-Za-z ]+, [A-Za-z ]+ \+1$/);
    for (const n of ['Standard', 'Overnight', 'Regional Link']) await expect(summary).toHaveAttribute('title', new RegExp(n));

    await page.getByTestId('speed-multi-picker').click();
    await page.getByRole('button', { name: 'Clear', exact: true }).click();
    await expect(page).not.toHaveURL(/speeds=/);
  });
});

test.describe('Rule 9: sortable headers', () => {
  test('Schedules sort on the server, go back to page 1, and say so with aria-sort', async ({ page }) => {
    const { listCalls } = await stub(page);
    await page.goto('/schedules-new?page=2');
    const nameTh = page.getByRole('columnheader', { name: /Name/ }).first();
    await expect(nameTh).toHaveAttribute('aria-sort', 'none');
    await nameTh.getByRole('button').click();
    await expect(nameTh).toHaveAttribute('aria-sort', 'ascending');
    await expect(page).toHaveURL(/sort=name/);
    await expect(page).not.toHaveURL(/page=/);
    expect(listCalls.at(-1)?.get('sort')).toBe('name');
    expect(listCalls.at(-1)?.get('dir')).toBe('asc');

    await nameTh.getByRole('button').click();
    await expect(nameTh).toHaveAttribute('aria-sort', 'descending');
    await expect(page).toHaveURL(/dir=desc/);
    expect(listCalls.at(-1)?.get('dir')).toBe('desc');
    // Sort is not a filter: no "Clear filters" appears for it.
    await expect(page.getByRole('button', { name: /Clear (filters|all)/ })).toHaveCount(0);
  });

  test('the overrides type is asked of the server, not pruned in the browser', async ({ page }) => {
    const { listCalls } = await stub(page);
    await page.goto('/schedules-new?type=overrides');
    await expect(page.getByText('Pre 8am Medical')).toBeVisible();
    await expect.poll(() => listCalls.at(-1)?.get('type')).toBe('overrides');
  });

  test('Bundles sort in the browser, and a tab change clears the sort', async ({ page }) => {
    await stub(page);
    await page.goto('/schedules-new?tab=bundles');
    const list = page.getByTestId('bundles-list');
    await expect(list.getByText('Freight starter')).toBeVisible();
    const th = list.getByRole('columnheader', { name: /Schedules/ });
    await th.getByRole('button').click();
    await expect(th).toHaveAttribute('aria-sort', 'ascending');
    await expect(list.getByRole('row').nth(1)).toContainText('Freight starter');
    await th.getByRole('button').click();
    await expect(list.getByRole('row').nth(1)).toContainText('AKL medical overnight bundle');

    await page.getByRole('tab', { name: /Schedules/ }).first().click();
    await expect(page).not.toHaveURL(/sort=/);
  });
});

test.describe('Rule 5: names with +N', () => {
  test('schedule clients show 3 codes then +2, and the full list on hover and focus', async ({ page }) => {
    await stub(page);
    await page.goto('/schedules-new');
    const cell = page.getByTestId('row-1-clients');
    await expect(cell).toContainText('ACME');
    await expect(cell).not.toContainText('DELT');
    await expect(page.getByTestId('row-1-clients-more')).toHaveText('+2');
    await cell.hover();
    await expect(page.getByRole('tooltip')).toContainText('ECHO - Echo Health');
    await page.mouse.move(0, 0);
    await expect(page.getByRole('tooltip')).toHaveCount(0);
    await cell.focus();
    await expect(page.getByRole('tooltip')).toContainText('ACME - Acme Ltd');
  });

  test('bundle schedules and clients are names, never a bare number', async ({ page }) => {
    await stub(page);
    await page.goto('/schedules-new?tab=bundles');
    await expect(page.getByTestId('bundle-1-schedules')).toContainText('Pre 8am Medical');
    await expect(page.getByTestId('bundle-1-schedules-more')).toHaveText('+1');
    await expect(page.getByTestId('bundle-1-clients')).toContainText('Woop Ltd');
    await expect(page.getByTestId('bundle-1-clients')).toContainText('Medlab');
    await expect(page.getByTestId('bundle-2-clients')).toHaveText('None');
  });

  test('zone group Delivery shows names and opens the delivery side; empty reads None', async ({ page }) => {
    await stub(page);
    await page.goto('/schedules-new?tab=zonegroups');
    const del = page.getByTestId('zone-group-61-delivery');
    await expect(del).toContainText('Pre 8am Medical');
    await expect(del).toContainText('Afternoon Freight');
    await expect(del).toHaveRole('button');
    await expect(page.getByTestId('zone-group-61-pickup')).toHaveText('None');
    await expect(page.getByTestId('zone-group-62-delivery')).toHaveText('None');
  });
});

test.describe('Rules 7 and 8: word search and the Bundles client filter', () => {
  test('bundles match a client name, and every word must be found', async ({ page }) => {
    await stub(page);
    await page.goto('/schedules-new?tab=bundles');
    const box = page.getByRole('searchbox', { name: 'Search bundles' });
    await box.fill('medlab');
    await expect(page.getByText('Showing 1 of 2 bundles')).toBeVisible();
    await box.fill('freight starter');
    await expect(page.getByText('Showing 1 of 2 bundles')).toBeVisible();
    await box.fill('freight zzz');
    await expect(page.getByText('No bundles match these filters.')).toBeVisible();
  });

  test('zone groups match a schedule name', async ({ page }) => {
    await stub(page);
    await page.goto('/schedules-new?tab=zonegroups');
    await page.getByRole('searchbox').first().fill('afternoon');
    await expect(page.getByText('Auckland Metro')).toBeVisible();
    await expect(page.getByText('WOOP Own Area')).toHaveCount(0);
  });

  test('a Client filter on Bundles lives in the URL, shows a chip and clears', async ({ page }) => {
    await stub(page);
    await page.goto('/schedules-new?tab=bundles');
    await page.getByTestId('client-multi-picker').click();
    await page.getByRole('option', { name: /Woop Ltd/ }).click();
    await page.keyboard.press('Escape');
    await expect(page).toHaveURL(/clients=16867/);
    await expect(page.getByText('Showing 1 of 2 bundles')).toBeVisible();
    await expect(page.getByText('Client: Woop Ltd')).toBeVisible();
    await page.getByTestId('bundles-list').getByRole('button', { name: 'Clear all' }).first().click();
    await expect(page).not.toHaveURL(/clients=/);
    await expect(page.getByText('Freight starter')).toBeVisible();
  });
});

test.describe('Rules 10 and 12: bundle Copy and disabled reasons', () => {
  test('Copy prefills "(copy)", is not dirty, says what is copied, and posts the same schedules', async ({ page }) => {
    const { bundlePosts } = await stub(page);
    await page.goto('/schedules-new?tab=bundles');
    await page.getByRole('button', { name: 'Copy bundle AKL medical overnight bundle' }).click();
    const name = page.getByPlaceholder('AKL medical overnight bundle');
    await expect(name).toHaveValue('AKL medical overnight bundle (copy)');
    await expect(page.getByTestId('copy-bundle-note')).toContainText('Copies 4 schedules');
    await expect(page.getByTestId('copy-bundle-note')).toContainText('Clients come from the schedules');

    // Not dirty until edited: Esc closes without the question.
    await page.keyboard.press('Escape');
    await expect(page.getByText(QUESTION)).toHaveCount(0);
    await expect(name).toHaveCount(0);

    await page.getByRole('button', { name: 'Copy bundle AKL medical overnight bundle' }).click();
    await name.fill('');
    await expect(page.getByText('Enter a name to create the bundle.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Create bundle' })).toHaveAttribute('aria-describedby', 'new-bundle-save-reason');
    await name.fill('AKL medical v2');
    await expect(page.getByText('Enter a name to create the bundle.')).toHaveCount(0);
    await page.getByRole('button', { name: 'Create bundle' }).click();
    await expect.poll(() => bundlePosts.length).toBe(1);
    expect(bundlePosts[0]).toMatchObject({ name: 'AKL medical v2', description: 'Day one', scheduleIds: [1, 2, 3, 4] });
  });
});

test.describe('Rule 15: time zone label', () => {
  test('lists with change stamps name the tenant zone once', async ({ page }) => {
    await nzUser(page);
    await stub(page);
    await page.goto('/schedules-new');
    await expect(page.getByTestId('schedules-zone-note')).toHaveText('Change times are in New Zealand time.');
    await page.goto('/schedules-new?tab=zonegroups');
    await expect(page.getByTestId('zone-groups-zone-note')).toHaveText('Change times are in New Zealand time.');
  });
});

const BASE_ROUTE = {
  defaultTargetType: null, defaultTargetId: null, defaultTargetName: '',
  scheduleId: null, scheduleName: '', scheduleWindow: '',
  zipcodes: [], bulkPolygons: [], rosterEntryCount: 0, bookingCount: 0, mappedStopsCount: 0,
  createdAt: '2026-11-01T00:00:00Z', updatedAt: null, origin: null, direction: 1, depotId: null, depotName: '',
  active: true,
};
const rs = (scheduleId: number, name: string) => ({ scheduleId, name, window: '08:00-12:00', days: [1], headerId: 100 + scheduleId });

async function stubRoutes(page: Page) {
  await page.route('**/api/recurring-routes', (r) =>
    json(r, [
      { ...BASE_ROUTE, routeId: 1, name: 'North Loop', area: 'Auckland', depotName: 'Penrose',
        schedules: [rs(1, 'AM'), rs(2, 'PM'), rs(3, 'Late'), rs(4, 'Night')], zipcodes: [{ zip: '1010' }] },
      { ...BASE_ROUTE, routeId: 2, name: 'Bay Run', area: 'Tauranga', depotName: 'Mount', schedules: [] },
    ]));
}

test.describe('Routes (rules 5, 7, 9, 13)', () => {
  test('schedule chips stay links with +N, search matches depot, and headers sort', async ({ page }) => {
    await page.route('**/api/**', (r) => json(r, []));
    await stubRoutes(page);
    await page.goto('/recurring-routes');
    await expect(page.getByRole('button', { name: 'Edit route North Loop' })).toBeVisible({ timeout: 15_000 });
    const chips = page.getByTestId('route-1-schedules');
    await expect(chips.getByRole('link', { name: /AM/ })).toHaveAttribute('href', '/schedules-new?edit=101');
    await expect(page.getByTestId('route-1-schedules-more')).toHaveText('+1');
    await expect(page.getByTestId('route-2-schedules')).toHaveText('None');

    const nameTh = page.getByRole('columnheader', { name: /Name/ });
    await nameTh.getByRole('button').click();
    await expect(nameTh).toHaveAttribute('aria-sort', 'ascending');
    await expect(page.getByRole('row').nth(1)).toContainText('Bay Run');
    await nameTh.getByRole('button').click();
    await expect(page.getByRole('row').nth(1)).toContainText('North Loop');
    await expect(page).toHaveURL(/sort=name&dir=desc|dir=desc.*sort=name/);

    await page.getByRole('searchbox', { name: 'Search routes' }).fill('mount');
    await expect(page.getByRole('button', { name: 'Edit route Bay Run' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Edit route North Loop' })).toHaveCount(0);
  });

  test('browser Back from a dirty route editor asks once; Keep editing stays, Discard leaves', async ({ page }) => {
    await stub(page);
    await stubRoutes(page);
    await page.goto('/schedules-new');
    await expect(page.getByText('Pre 8am Medical')).toBeVisible();
    // An in-app move to the routes page, so Back stays inside the app.
    // The entry carries the router's next idx, as a Link would write it.
    await page.evaluate(() => {
      const st = window.history.state as { idx?: number } | null;
      window.history.pushState({ usr: null, key: 'fe7', idx: (st?.idx ?? 0) + 1 }, '', '/recurring-routes');
      window.dispatchEvent(new PopStateEvent('popstate', { state: window.history.state }));
    });
    await page.getByRole('button', { name: 'Edit route North Loop' }).click();
    const name = page.getByPlaceholder('e.g. RNO200');
    await expect(name).toHaveValue('North Loop');
    await name.fill('North Loop 2');

    await page.goBack();
    await expect(page.getByText(QUESTION)).toHaveCount(1);
    await expect(page.getByText('Unsaved changes', { exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: 'Keep editing' }).click();
    await expect(page).toHaveURL(/\/recurring-routes/);
    await expect(name).toHaveValue('North Loop 2');

    await page.goBack();
    await page.getByRole('button', { name: 'Discard changes' }).click();
    await expect(page).toHaveURL(/\/schedules-new/);
  });
});

test.describe('Layout', () => {
  test('the Schedules table fits a 1366px laptop with nothing cut off', async ({ page }) => {
    await page.setViewportSize({ width: 1366, height: 800 });
    await stub(page);
    await page.goto('/schedules-new');
    await expect(page.getByText('Pre 8am Medical')).toBeVisible();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
    for (const h of await page.getByRole('columnheader').all()) {
      const cut = await h.evaluate((el) => el.scrollWidth > el.clientWidth + 1);
      expect(cut).toBe(false);
    }
  });
});
