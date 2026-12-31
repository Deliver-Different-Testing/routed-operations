import { test, expect, type Page, type Route } from '@playwright/test';

/**
 * FE8 (usability rules 11 and 18, plus rule 13 on three small modals).
 * Every /api/* call is stubbed, so no database is needed. What the server
 * does with a missing field (ScheduleService.SaveAsync) is the reason for
 * the old editor test, but is not exercised here.
 */

const json = (route: Route, response: unknown, status = 200) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify({ response }) });

const QUESTION = 'Discard unsaved changes?';

const BASE_ROUTE = {
  defaultTargetType: null, defaultTargetId: null, defaultTargetName: '',
  scheduleId: null, scheduleName: '', scheduleWindow: '',
  zipcodes: [], bulkPolygons: [], rosterEntryCount: 0, bookingCount: 0, mappedStopsCount: 0,
  createdAt: '2026-11-01T00:00:00Z', updatedAt: null, origin: null, direction: 1, depotId: null, depotName: '',
  active: true, area: 'Auckland',
};

async function stubRoutes(page: Page) {
  await page.route('**/api/**', (r) => json(r, []));
  await page.route('**/api/recurring-routes', (r) =>
    json(r, [{
      ...BASE_ROUTE, routeId: 1, name: 'North Loop',
      // scheduleId is the day row; headerId is the schedule the V2 editor opens.
      schedules: [{ scheduleId: 9001, name: 'AM', window: '08:00-12:00', days: [1], headerId: 42 }],
    }]));
  await page.route('**/api/recurring-routes/assignable-targets', (r) =>
    json(r, { couriers: [{ id: 5, name: 'C05 Bob' }], agents: [], nps: [] }));
}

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

/** One V2 schedule, optionally collapsed and with a client override. */
async function stubV2(page: Page, opts: {
  collapsed?: boolean; withOverride?: boolean; occurrences?: number | null; saves?: Record<string, unknown>[];
} = {}) {
  const occ = opts.occurrences !== undefined ? opts.occurrences : (opts.collapsed ? 3 : null);
  const row = {
    scheduleId: 500, name: 'Weekday Run', legacyClientId: null, legacyClientCode: null,
    regionId: 1, regionName: 'Auckland', speedId: 2, speedName: 'Standard',
    activeDays: [1, 2, 3], activeZonesCount: 0, clientCount: 0, postcodeCount: 0, polygonCount: 0,
    autoBook: true, hasActiveLinehaul: false, linkedClientCodes: [], baseScheduleId: null,
    isCollapsed: !!opts.collapsed, occurrencesAhead: occ,
    ...(opts.withOverride ? { overrides: [{ ...OV_CLIENT, deltaLabels: ['Occurrences'] }] } : {}),
  };
  const detail = {
    ...DETAIL_BASE, scheduleId: 500, name: 'Weekday Run',
    dayWindows: [day(5000, 1), day(5001, 2), day(5002, 3)],
    clientIds: [77], clientCodes: ['ACME'], clientNames: ['Acme Ltd'], clientLinkedUtcs: [null],
    isCollapsed: !!opts.collapsed, occurrencesAhead: occ,
  };
  await page.route('**/api/**', (r) => json(r, []));
  await page.route('**/api/schedules/lookups', (r) => json(r, {
    regions: [{ id: 1, name: 'Auckland' }], speeds: [{ id: 2, name: 'Standard' }],
    postcodeGroups: [], dropOffLocations: [], linehaulRuns: [], zones: [],
  }));
  await page.route('**/api/v2/schedules?**', (r) => json(r, { rows: [row], total: 1, page: 0, pageSize: 0 }));
  await page.route('**/api/v2/schedules/*', (r) => {
    if (r.request().method() === 'PUT') opts.saves?.push(r.request().postDataJSON() as Record<string, unknown>);
    return json(r, detail);
  });
  // Registered after the catch-all above: Playwright tries the newest route first.
  await page.route('**/api/v2/schedules/*/overrides', (r) => json(r, opts.withOverride
    ? [{
        scheduleId: 500, ...OV_CLIENT,
        schedule: { cutoffDay: null, cutoffTime: null, weekDays: null, isActive: null,
          displayName: null, displayDescription: null, occurrencesAhead: 2 },
        collection: null, delivery: null, updatedUtc: '2026-12-01T00:00:00Z', updatedBy: null,
      }]
    : []));
  await page.route('**/api/v2/schedules/*/occurrences*', (r) => json(r, []));
}

test.describe('Rule 18: one home per setting', () => {
  test('a route schedule chip opens the schedule in Schedules NEW by its id', async ({ page }) => {
    await stubRoutes(page);
    await page.goto('/recurring-routes');
    const chip = page.getByTestId('route-1-schedules').getByRole('link', { name: /AM/ });
    // The old /schedules editor resets fields it does not show, and a name
    // is not unique, so the chip opens the V2 editor by header id.
    await expect(chip).toHaveAttribute('href', '/schedules-new?edit=42');
  });

  test('the old editor saves an inactive schedule without turning it on or clearing its display name', async ({ page }) => {
    const puts: Record<string, unknown>[] = [];
    const summary = {
      scheduleId: 1, name: 'Paused Run', legacyClientId: null, legacyClientCode: null,
      regionId: 1, regionName: 'Auckland', pickupDepotId: 1, pickupDepotName: 'Auckland',
      speedId: 2, speedName: 'Standard', activeDays: [1], activeZonesCount: 0, clientCount: 0,
      postcodeCount: 0, polygonCount: 0, autoBook: true, hasActiveLinehaul: false,
      linkedClientCodes: [], baseScheduleId: null, isActive: false,
    };
    const detail = {
      ...DETAIL_BASE, scheduleId: 1, name: 'Paused Run', dayWindows: [day(10, 1)],
      isActive: false, displayName: 'Next Day Medical', displayDescription: 'Before 9am',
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
    await page.getByRole('cell', { name: 'Paused Run' }).click();
    await expect(page.getByRole('heading', { name: 'Edit "Paused Run"' })).toBeVisible();
    await page.getByRole('button', { name: 'Save', exact: true }).click();

    await expect.poll(() => puts.length).toBe(1);
    expect(puts[0].isActive).toBe(false);
    expect(puts[0].displayName).toBe('Next Day Medical');
    expect(puts[0].displayDescription).toBe('Before 9am');
    expect(puts[0].originType).toBe('depot');
  });
});

test.describe('Rule 11 and 12: blank is not a value', () => {
  test('clearing a saved Occurrences ahead says why Save is off', async ({ page }) => {
    await stubV2(page, { collapsed: true });
    await page.goto('/schedules-new');
    await page.getByText('Weekday Run').first().click();
    await page.getByRole('tab', { name: 'More settings', exact: true }).click();
    const input = page.getByTestId('schedule-occurrences-ahead-input');
    await expect(input).toHaveValue('3');
    await input.fill('');
    await expect(page.getByTestId('schedule-occurrences-ahead-help')).toContainText('A saved number cannot be cleared');
    await expect(page.getByTestId('schedule-save-reason')).toContainText('A saved number cannot be cleared');
    await expect(page.getByTestId('schedule-modal-save')).toBeDisabled();
    await input.fill('4');
    await expect(page.getByTestId('schedule-modal-save')).toBeEnabled();
  });

  test('blank Occurrences ahead with nothing stored is still fine and saves null', async ({ page }) => {
    const saves: Record<string, unknown>[] = [];
    await stubV2(page, { collapsed: true, occurrences: null, saves });
    await page.goto('/schedules-new');
    await page.getByText('Weekday Run').first().click();
    await page.getByRole('tab', { name: 'More settings', exact: true }).click();
    await expect(page.getByTestId('schedule-occurrences-ahead-input')).toHaveValue('');
    await page.getByTestId('schedule-display-name-input').fill('Weekday');
    await expect(page.getByTestId('schedule-save-reason')).toHaveCount(0);
    await page.getByTestId('schedule-modal-save').click();
    await expect.poll(() => saves.length).toBe(1);
    expect(saves[0].occurrencesAhead).toBeNull();
  });

  test('a ticked day with a blank delivery time is flagged on the field and beside Save', async ({ page }) => {
    await stubV2(page);
    await page.goto('/schedules-new');
    await page.getByText('Weekday Run').first().click();
    await page.getByTestId('operating-days-toggle').click();
    const start = page.getByTestId('days-tab-delivery-start-1');
    await expect(start).toHaveValue('08:00');
    await start.fill('');
    await expect(page.getByText('Enter a start time')).toBeVisible();
    await expect(page.getByTestId('schedule-save-reason')).toHaveText('Enter a delivery window start and end time for Mon.');
    await expect(page.getByTestId('schedule-modal-save')).toBeDisabled();
    await start.fill('09:00');
    await expect(page.getByTestId('schedule-save-reason')).toHaveCount(0);
    await expect(page.getByTestId('schedule-modal-save')).toBeEnabled();
  });

  test('override mode says per field whether the client inherits or has its own value', async ({ page }) => {
    await stubV2(page, { collapsed: true, withOverride: true });
    await page.goto('/schedules-new');
    await page.getByText('ACME').first().click();
    await expect(page.getByTestId('override-source-displayName')).toHaveText('Inherited');
    await page.getByTestId('schedule-display-name-input').fill('Acme next day');
    await expect(page.getByTestId('override-source-displayName')).toHaveText('Set for this client (not saved yet)');
    await page.getByRole('tab', { name: 'More settings', exact: true }).click();
    await expect(page.getByTestId('override-source-occurrencesAhead')).toHaveText('Set for this client');
    await page.getByTestId('override-occurrences-ahead').fill('');
    await expect(page.getByTestId('override-source-occurrencesAhead')).toHaveText('Inherited (not saved yet)');
  });
});

// The footer button, not the X (whose accessible name is also Close).
const closeBtn = (page: Page) => page.locator('button').filter({ hasText: /^Close$/ });

test.describe('Rule 13: small modals ask before dropping changes', () => {
  const TERRITORY = {
    countryCode: 'NZ', depots: [{ id: 1, name: 'Auckland', active: true }], postcodeGroups: [],
    nzPostcodes: [{ id: 1, postCode: 1010, zone: 1, depotId: 1, depotName: 'Auckland', postcodeGroupId: null,
      postcodeGroupName: null, fromSiteId: 0, name: 'AKL CBD', fromLatLng: '' }],
    usZipZones: [], zoneNames: [], zoneGroups: [],
  };

  test('edit postcode: clean closes at once, changed asks once on Esc and Cancel', async ({ page }) => {
    await page.route('**/api/**', (r) => json(r, []));
    await page.route('**/api/territory/bootstrap', (r) => json(r, TERRITORY));
    await page.goto('/schedules');
    await page.getByRole('tab', { name: 'Zones', exact: true }).click();
    await page.getByRole('cell', { name: '1010' }).click();
    const name = page.getByRole('dialog').getByRole('textbox').last();
    await expect(name).toHaveValue('AKL CBD');
    await page.keyboard.press('Escape');
    await expect(name).toHaveCount(0);
    await expect(page.getByText(QUESTION)).toHaveCount(0);

    await page.getByRole('cell', { name: '1010' }).click();
    await name.fill('AKL CBD north');
    await page.keyboard.press('Escape');
    await expect(page.getByText(QUESTION)).toHaveCount(1);
    await page.getByRole('button', { name: 'Keep editing' }).click();
    await expect(name).toHaveValue('AKL CBD north');
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(page.getByText(QUESTION)).toHaveCount(1);
    await page.getByRole('button', { name: 'Discard changes' }).click();
    await expect(name).toHaveCount(0);
  });

  test('roster: a picked target asks before Close; an untouched row does not', async ({ page }) => {
    await stubRoutes(page);
    await page.goto('/recurring-routes');
    await page.getByTitle('Manage roster').click();
    await expect(page.getByText('Add roster entry')).toBeVisible();
    await closeBtn(page).click();
    await expect(page.getByText('Add roster entry')).toHaveCount(0);
    await expect(page.getByText(QUESTION)).toHaveCount(0);

    await page.getByTitle('Manage roster').click();
    await page.getByRole('dialog').getByRole('combobox').nth(1).selectOption('5');
    await closeBtn(page).click();
    await expect(page.getByText(QUESTION)).toHaveCount(1);
    await page.getByRole('button', { name: 'Keep editing' }).click();
    await expect(page.getByText('Add roster entry')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByText(QUESTION)).toHaveCount(1);
    await page.getByRole('button', { name: 'Discard changes' }).click();
    await expect(page.getByText('Add roster entry')).toHaveCount(0);
  });
});
