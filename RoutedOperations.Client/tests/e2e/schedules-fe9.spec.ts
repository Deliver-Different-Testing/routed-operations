import { test, expect, type Page, type Route } from '@playwright/test';
import { applyUserOverride } from './fixtures/npSession';

/**
 * FE9: last small fixes from the FE8 reviews. Every /api/* call is
 * stubbed, so no database is needed.
 */

const json = (route: Route, response: unknown, status = 200) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify({ response }) });

const QUESTION = 'Discard unsaved changes?';

const CLIENTS = [
  { id: 11, name: 'Acme Ltd' },
  { id: 12, name: 'Beta Foods' },
  { id: 13, name: 'Beta Co' },
];

/** Bundles tab with a client search the test can hold open. */
async function stubBundles(page: Page) {
  let release: () => void = () => {};
  const held = new Promise<void>((r) => { release = r; });
  await page.route('**/api/**', (r) => json(r, []));
  await page.route('**/api/v2/schedule-bundles', (r) => json(r, []));
  await page.route('**/api/schedules/clients**', async (r) => {
    const q = (new URL(r.request().url()).searchParams.get('q') ?? '').toLowerCase();
    if (q) await held;
    return json(r, CLIENTS.filter((c) => c.name.toLowerCase().includes(q)));
  });
  return { release };
}

const clientsInUrl = (page: Page) =>
  (new URL(page.url()).searchParams.get('clients') ?? '').split(',').filter(Boolean).sort();

test.describe('Item 1: client Select all needs a search', () => {
  test('Select all shown waits for the search hits, and Clear leaves picks outside the search', async ({ page }) => {
    const { release } = await stubBundles(page);
    await page.goto('/schedules-new?tab=bundles');
    const input = page.getByTestId('client-multi-picker');
    await input.click();
    const selectAll = page.getByRole('button', { name: 'Select all shown' });
    const clear = page.getByRole('button', { name: 'Clear', exact: true });
    await expect(page.getByRole('option', { name: /Beta Co/ })).toBeVisible();
    // No search: the 50 rows are a page, not "all".
    await expect(selectAll).toBeDisabled();
    await page.getByRole('option', { name: /Acme Ltd/ }).click();
    await expect.poll(() => clientsInUrl(page)).toEqual(['11']);

    await input.fill('beta');
    // Hits not back yet: nothing to act on.
    await expect(selectAll).toBeDisabled();
    await expect(clear).toBeDisabled();
    release();
    await expect(page.getByRole('option', { name: /Acme Ltd/ })).toHaveCount(1);
    await expect(selectAll).toBeEnabled();
    await selectAll.click();
    await expect.poll(() => clientsInUrl(page)).toEqual(['11', '12', '13']);
    await clear.click();
    // Acme was picked before the search and does not match it.
    await expect.poll(() => clientsInUrl(page)).toEqual(['11']);
  });

  test('Clear with no search clears every pick', async ({ page }) => {
    const { release } = await stubBundles(page);
    release();
    await page.goto('/schedules-new?tab=bundles&clients=11,12');
    await page.getByTestId('client-multi-picker').click();
    await page.getByRole('button', { name: 'Clear', exact: true }).click();
    await expect.poll(() => clientsInUrl(page)).toEqual([]);
  });
});

test.describe('Item 2: Select all / Clear by keyboard', () => {
  test('Tab reaches the buttons with the list open, Esc goes back to the box, summary is described', async ({ page }) => {
    const { release } = await stubBundles(page);
    release();
    await page.goto('/schedules-new?tab=bundles');
    const input = page.getByTestId('client-multi-picker');
    await input.click();
    await input.pressSequentially('beta');
    const selectAll = page.getByRole('button', { name: 'Select all shown' });
    await expect(selectAll).toBeEnabled();
    await page.keyboard.press('Tab');
    await expect(selectAll).toBeFocused();
    await page.keyboard.press('Enter');
    await expect.poll(() => clientsInUrl(page)).toEqual(['12', '13']);
    // Select all is now off, so focus moves on to Clear and the list stays open.
    const clear = page.getByRole('button', { name: 'Clear', exact: true });
    await expect(clear).toBeFocused();
    await expect(page.getByRole('option', { name: /Beta Foods/ })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('option')).toHaveCount(0);
    await expect(input).toBeFocused();

    const summary = page.getByTestId('client-multi-picker-summary');
    await expect(summary).toBeVisible();
    const id = await summary.getAttribute('id');
    expect(id).toBeTruthy();
    await expect(input).toHaveAttribute('aria-describedby', new RegExp(`(^| )${id}( |$)`));
  });
});

// ─── Schedules NEW detail drawer ───────────────────────────────────────

const DETAIL_BASE = {
  legacyClientId: null, legacyClientCode: null,
  regionId: 1, regionName: 'Auckland', pickupDepotId: 1, pickupDepotName: 'Auckland',
  speedId: 2, speedName: 'Standard', parentSpeedId: 2, parentSpeedName: 'Standard',
  postcodeGroupId: null, postcodeGroupName: null,
  pickupPostcodeGroupId: null, pickupPostcodeGroupName: null, pickupRatingSpeed: null,
  originType: 'depot', originRegionId: null, originRegionName: null, clientsMissingGeocode: [],
  autoBook: true, bookPickup: false, applyPickupCutoff: false, pickupCutoff: null,
  storageState: null, deliveryState: null, pickupBoxDiscount: null,
  dropOffLocationId: null, dropOffLocationName: null, description: null,
  zones: [], pickupZones: [], linehauls: [],
  clientIds: [], clientCodes: [], clientNames: [], clientLinkedUtcs: [],
  postcodeIds: [], polygonIds: [],
  displayName: null, displayDescription: null, isActive: true, isDefault: false,
  convertRefusalReasons: null,
};

const day = (id: number, dayOfWeek: number) =>
  ({ id, dayOfWeek, startTime: '08:00', endTime: '17:00', cutoffDay: dayOfWeek, cutoffTime: '15:00', cutoffHours: 0 });

const OV_CLIENT = { clientId: 77, clientCode: 'ACME', clientName: 'Acme Ltd' };

/** One collapsed V2 schedule; `ovDisplayName` adds a client override. */
async function stubV2(page: Page, opts: { baseDisplayName?: string | null; ovDisplayName?: string } = {}) {
  const withOverride = opts.ovDisplayName !== undefined;
  const row = {
    scheduleId: 500, name: 'Weekday Run', legacyClientId: null, legacyClientCode: null,
    regionId: 1, regionName: 'Auckland', speedId: 2, speedName: 'Standard',
    activeDays: [1, 2, 3], activeZonesCount: 0, clientCount: 0, postcodeCount: 0, polygonCount: 0,
    autoBook: true, hasActiveLinehaul: false, linkedClientCodes: [], baseScheduleId: null,
    isCollapsed: true, occurrencesAhead: 3,
    ...(withOverride ? { overrides: [{ ...OV_CLIENT, deltaLabels: ['Display name'] }] } : {}),
  };
  const detail = {
    ...DETAIL_BASE, scheduleId: 500, name: 'Weekday Run', displayName: opts.baseDisplayName ?? null,
    dayWindows: [day(5000, 1), day(5001, 2), day(5002, 3)],
    clientIds: [77], clientCodes: ['ACME'], clientNames: ['Acme Ltd'], clientLinkedUtcs: [null],
    isCollapsed: true, occurrencesAhead: 3,
  };
  await page.route('**/api/**', (r) => json(r, []));
  await page.route('**/api/schedules/lookups', (r) => json(r, {
    regions: [{ id: 1, name: 'Auckland' }], speeds: [{ id: 2, name: 'Standard' }],
    postcodeGroups: [], dropOffLocations: [], linehaulRuns: [], zones: [],
  }));
  await page.route('**/api/v2/schedules?**', (r) => json(r, { rows: [row], total: 1, page: 0, pageSize: 0 }));
  await page.route('**/api/v2/schedules/*', (r) => json(r, detail));
  await page.route('**/api/v2/schedules/*/overrides', (r) => json(r, withOverride
    ? [{
        scheduleId: 500, ...OV_CLIENT,
        schedule: { cutoffDay: null, cutoffTime: null, weekDays: null, isActive: null,
          displayName: opts.ovDisplayName, displayDescription: null, occurrencesAhead: null },
        collection: null, delivery: null, updatedUtc: '2026-12-01T00:00:00Z', updatedBy: null,
      }]
    : []));
  await page.route('**/api/v2/schedules/*/occurrences*', (r) => json(r, []));
}

test.describe('Item 6: Occurrences ahead help', () => {
  test('0 with a stored number does not offer "leave blank"', async ({ page }) => {
    await stubV2(page);
    await page.goto('/schedules-new');
    await page.getByText('Weekday Run').first().click();
    await page.getByRole('tab', { name: 'More settings', exact: true }).click();
    const input = page.getByTestId('schedule-occurrences-ahead-input');
    await expect(input).toHaveValue('3');
    await input.fill('0');
    const help = page.getByTestId('schedule-occurrences-ahead-help');
    await expect(help).toContainText('Enter a number from 1 to 60.');
    await expect(help).not.toContainText('leave blank');
  });
});

test.describe('Item 7: override source labels', () => {
  test('a stored client value equal to the base reads as set, not as a pending inherit', async ({ page }) => {
    await stubV2(page, { baseDisplayName: 'Weekday', ovDisplayName: 'Weekday' });
    await page.goto('/schedules-new');
    await page.getByText('ACME').first().click();
    await expect(page.getByTestId('schedule-display-name-input')).toHaveValue('Weekday');
    await expect(page.getByTestId('override-source-displayName')).toHaveText('Set for this client');
  });

  test('changing one client value to another says not saved yet', async ({ page }) => {
    await stubV2(page, { baseDisplayName: 'Weekday', ovDisplayName: 'Acme A' });
    await page.goto('/schedules-new');
    await page.getByText('ACME').first().click();
    const name = page.getByTestId('schedule-display-name-input');
    await expect(name).toHaveValue('Acme A');
    await expect(page.getByTestId('override-source-displayName')).toHaveText('Set for this client');
    await name.fill('Acme B');
    await expect(page.getByTestId('override-source-displayName')).toHaveText('Set for this client (not saved yet)');
  });
});

// ─── Recurring Routes ──────────────────────────────────────────────────

const BASE_ROUTE = {
  defaultTargetType: null, defaultTargetId: null, defaultTargetName: '',
  scheduleId: null, scheduleName: '', scheduleWindow: '',
  zipcodes: [], bulkPolygons: [], rosterEntryCount: 0, bookingCount: 0, mappedStopsCount: 0,
  createdAt: '2026-11-01T00:00:00Z', updatedAt: null, origin: null, direction: 1, depotId: null, depotName: '',
  active: true, area: 'Auckland',
};
const rs = (id: number, name: string) => ({ scheduleId: id, name, window: '08:00-12:00', days: [1], headerId: 100 + id });

async function stubRoutes(page: Page) {
  await page.route('**/api/**', (r) => json(r, []));
  await page.route('**/api/recurring-routes', (r) =>
    json(r, [{
      ...BASE_ROUTE, routeId: 1, name: 'North Loop', defaultTargetName: 'C105 Robert Smithson', defaultTargetType: 1, defaultTargetId: 5,
      schedules: [rs(1, 'Christchurch Medical Pre 9am Next Day Mon to Fri Overnight'), rs(2, 'PM'), rs(3, 'Late'), rs(4, 'Night')],
      zipcodes: [{ zip: '1010' }],
    }]));
  await page.route('**/api/recurring-routes/assignable-targets', (r) =>
    json(r, { couriers: [{ id: 5, name: 'C105 Robert Smithson' }], agents: [], nps: [] }));
}

test.describe('Item 8: route editor Unsaved changes dialog', () => {
  test('nothing in the dialog works while saving, and Back with it open asks nothing more', async ({ page }) => {
    await stubRoutes(page);
    let release: () => void = () => {};
    const held = new Promise<void>((r) => { release = r; });
    await page.route('**/api/recurring-routes/1', async (r) => {
      if (r.request().method() !== 'PUT') return r.fallback();
      await held;
      return json(r, { ...BASE_ROUTE, routeId: 1, name: 'North Loop 2', schedules: [] });
    });
    await page.goto('/schedules-new');
    // An in-app move to the routes page, so Back stays inside the app.
    await page.evaluate(() => {
      const st = window.history.state as { idx?: number } | null;
      window.history.pushState({ usr: null, key: 'fe9', idx: (st?.idx ?? 0) + 1 }, '', '/recurring-routes');
      window.dispatchEvent(new PopStateEvent('popstate', { state: window.history.state }));
    });
    await page.getByRole('button', { name: 'Edit route North Loop' }).click();
    const name = page.getByPlaceholder('e.g. RNO200');
    await name.fill('North Loop 2');
    await page.keyboard.press('Escape');
    const dialogTitle = page.getByText('Unsaved changes', { exact: true });
    await expect(dialogTitle).toBeVisible();

    // Back with the dialog up: no second question on top of it.
    await page.goBack();
    await expect(page.getByText(QUESTION)).toHaveCount(0);
    await expect(dialogTitle).toHaveCount(1);
    await expect(page).toHaveURL(/\/recurring-routes/);

    await page.getByRole('button', { name: 'Save changes' }).click();
    await expect(page.getByRole('button', { name: 'Saving...' }).first()).toBeVisible();
    await expect(page.getByRole('button', { name: 'Keep editing' })).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Discard changes' })).toBeDisabled();
    await page.keyboard.press('Escape');
    await expect(dialogTitle).toBeVisible();
    release();
  });
});

test.describe('Item 11: Recurring Routes fits a 1366px laptop', () => {
  for (const collapsed of [false, true]) {
    test(`no sideways scroll with the side menu ${collapsed ? 'closed' : 'open'}`, async ({ page }) => {
      await page.setViewportSize({ width: 1366, height: 768 });
      await page.addInitScript((v) => localStorage.setItem('dd-sidebar-collapsed', v), collapsed ? '1' : '0');
      await stubRoutes(page);
      await page.goto('/recurring-routes');
      await expect(page.getByRole('button', { name: 'Edit route North Loop' })).toBeVisible({ timeout: 15_000 });
      const m = await page.evaluate(() => {
        const t = document.querySelector('table')!;
        return {
          over: t.scrollWidth - t.parentElement!.clientWidth,
          page: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          cut: [...t.querySelectorAll('th, td')].filter((c) => c.scrollWidth > c.clientWidth + 1).length,
        };
      });
      expect(m).toEqual({ over: 0, page: 0, cut: 0 });
    });
  }
});

// ─── Old /schedules page ───────────────────────────────────────────────

test.describe('Old editor and US zips', () => {
  test('the old editor PUT keeps a client origin and its region', async ({ page }) => {
    const puts: Record<string, unknown>[] = [];
    const summary = {
      scheduleId: 1, name: 'Client Run', legacyClientId: null, legacyClientCode: null,
      regionId: 1, regionName: 'Auckland', pickupDepotId: 1, pickupDepotName: 'Auckland',
      speedId: 2, speedName: 'Standard', activeDays: [1], activeZonesCount: 0, clientCount: 0,
      postcodeCount: 0, polygonCount: 0, autoBook: true, hasActiveLinehaul: false,
      linkedClientCodes: [], baseScheduleId: null, isActive: true,
    };
    const detail = {
      ...DETAIL_BASE, scheduleId: 1, name: 'Client Run', dayWindows: [day(10, 1)],
      originType: 'client', originRegionId: 4, originRegionName: 'Wellington',
    };
    await page.route('**/api/**', (r) => json(r, []));
    await page.route('**/api/schedules/lookups', (r) => json(r, {
      depots: [{ id: 1, name: 'Auckland' }], speeds: [{ id: 2, name: 'Standard' }], couriers: [], clients: [],
      dropOffLocations: [], postcodeGroups: [], linehaulRuns: [], zoneNumbers: [],
      storageStates: [], deliveryStates: [], pickupBoxDiscounts: [],
    }));
    await page.route('**/api/schedules/detail**', (r) => json(r, detail));
    const list = (r: Route) => {
      if (r.request().method() === 'PUT') {
        puts.push(r.request().postDataJSON() as Record<string, unknown>);
        return json(r, detail);
      }
      return json(r, [summary]);
    };
    await page.route('**/api/schedules', list);
    await page.route('**/api/schedules?**', list);

    await page.goto('/schedules');
    await page.getByRole('cell', { name: 'Client Run' }).click();
    await expect(page.getByRole('heading', { name: 'Edit "Client Run"' })).toBeVisible();
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect.poll(() => puts.length).toBe(1);
    expect(puts[0].originType).toBe('client');
    expect(puts[0].originRegionId).toBe(4);
  });

  test('edit zip on a US tenant: clean closes at once, changed asks once', async ({ page }) => {
    await applyUserOverride(page, { isUsTenant: true, countryCode: 'US' });
    await page.route('**/api/**', (r) => json(r, []));
    await page.route('**/api/territory/bootstrap', (r) => json(r, {
      countryCode: 'US', depots: [{ id: 1, name: 'Reno', active: true }], postcodeGroups: [], nzPostcodes: [],
      usZipZones: [{ id: 7, zip: '89501', zoneNumber: 2, zoneNameId: null, zoneName: null, zoneGroupId: null,
        zoneGroupName: null, postcodeGroupId: null, postcodeGroupName: null, applyCongestion: false }],
      zoneNames: [], zoneGroups: [],
    }));
    await page.goto('/schedules');
    await page.getByRole('tab', { name: 'Zones', exact: true }).click();
    await page.getByRole('cell', { name: '89501' }).click();
    const title = page.getByText('Edit zip 89501');
    await expect(title).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(title).toHaveCount(0);
    await expect(page.getByText(QUESTION)).toHaveCount(0);

    await page.getByRole('cell', { name: '89501' }).click();
    await page.getByRole('dialog').getByRole('spinbutton').fill('3');
    await page.keyboard.press('Escape');
    await expect(page.getByText(QUESTION)).toHaveCount(1);
    await page.getByRole('button', { name: 'Keep editing' }).click();
    await expect(page.getByRole('dialog').getByRole('spinbutton')).toHaveValue('3');
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(page.getByText(QUESTION)).toHaveCount(1);
    await page.getByRole('button', { name: 'Discard changes' }).click();
    await expect(title).toHaveCount(0);
  });
});
