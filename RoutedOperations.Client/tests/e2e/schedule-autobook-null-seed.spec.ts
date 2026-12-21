import { test, expect, type Page, type Route } from '@playwright/test';

// "Book immediately" on the schedule edit modal must read a stored AutoBook
// of NULL as OFF, the way the list toggle and the booking SPs
// (ISNULL(AutoBook,0)) already do.
//
// The modal used to seed `data.autoBook ?? true`. A legacy schedule with
// AutoBook NULL then opened with the box ticked and the form clean, so a
// Save for any unrelated edit sent `autoBook: true` and switched
// book-immediately on for every day row (FARON #894, December 2026).
//
// Every /api/* call is stubbed; this proves what the screen shows and what
// it sends. The server side (UpsertRequest.AutoBook copied onto each day
// row) is unchanged.

const SCHEDULE = { id: 894, name: 'Faron Legacy Run' };

function listRow(autoBook: boolean | null) {
  return {
    scheduleId: SCHEDULE.id, name: SCHEDULE.name, legacyClientId: null, legacyClientCode: null,
    regionId: 1, regionName: 'Auckland', speedId: 2, speedName: 'Standard',
    activeDays: [1], activeZonesCount: 0, clientCount: 1, postcodeCount: 0, polygonCount: 0,
    autoBook, hasActiveLinehaul: false, linkedClientCodes: ['ACME'],
    baseScheduleId: null, isCollapsed: false, occurrencesAhead: null,
  };
}

function detail(autoBook: boolean | null) {
  return {
    scheduleId: SCHEDULE.id, name: SCHEDULE.name, legacyClientId: null, legacyClientCode: null,
    regionId: 1, regionName: 'Auckland', pickupDepotId: 1, pickupDepotName: 'Auckland',
    speedId: 2, speedName: 'Standard', parentSpeedId: 2, parentSpeedName: 'Standard',
    postcodeGroupId: null, postcodeGroupName: null,
    pickupPostcodeGroupId: null, pickupPostcodeGroupName: null, pickupRatingSpeed: null,
    originType: 'depot', originRegionId: null, originRegionName: null, clientsMissingGeocode: [],
    autoBook, bookPickup: false, applyPickupCutoff: false, pickupCutoff: null,
    storageState: null, deliveryState: null, pickupBoxDiscount: null,
    dropOffLocationId: null, dropOffLocationName: null, description: null,
    dayWindows: [
      { id: 8941, dayOfWeek: 1, startTime: '08:00', endTime: '17:00', cutoffDay: 1, cutoffTime: '07:00', cutoffHours: 0 },
    ],
    zones: [], pickupZones: [], linehauls: [],
    clientIds: [77], clientCodes: ['ACME'], clientNames: ['Acme Ltd'], clientLinkedUtcs: [null],
    postcodeIds: [], polygonIds: [],
    displayName: null, displayDescription: null, isActive: true, isDefault: false,
    isCollapsed: false, occurrencesAhead: null, convertRefusalReasons: null,
  };
}

async function stubApis(page: Page, autoBook: boolean | null, saves: Record<string, unknown>[]) {
  const json = (route: Route, response: unknown, status = 200) =>
    route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(response) });

  await page.route('**/api/schedules/lookups', (route) => json(route, {
    response: { regions: [{ id: 1, name: 'Auckland' }], speeds: [{ id: 2, name: 'Standard' }],
      postcodeGroups: [], dropOffLocations: [], linehaulRuns: [], zones: [] },
  }));
  await page.route('**/api/schedules/clients*', (route) => json(route, { response: [] }));
  await page.route('**/api/v2/schedule-bundles', (route) => json(route, { response: [] }));
  await page.route('**/api/recurring-routes', (route) => json(route, { response: [] }));
  await page.route('**/api/v2/schedules?**', (route) => json(route, {
    response: { rows: [listRow(autoBook)], total: 1, page: 0, pageSize: 0 },
  }));
  await page.route('**/api/v2/schedules/*/overrides', (route) => json(route, { response: [] }));
  await page.route('**/api/v2/schedules/*/occurrences*', (route) => json(route, { response: [] }));
  await page.route('**/api/v2/schedules/*', async (route) => {
    if (route.request().method() === 'PUT') {
      const body = route.request().postDataJSON() as Record<string, unknown>;
      saves.push(body);
      return json(route, { response: { ...detail(body.autoBook as boolean), description: body.description } });
    }
    return json(route, { response: detail(autoBook) });
  });
}

async function openEditModal(page: Page) {
  await page.goto('/schedules-new');
  await page.getByText(SCHEDULE.name).first().click();
  await expect(page.getByTestId('schedule-modal-save')).toBeVisible();
}

test.describe('Schedule edit modal: Book immediately seeds from AutoBook, NULL = off', () => {
  test('AutoBook NULL opens unticked and an unrelated edit saves autoBook false', async ({ page }) => {
    const saves: Record<string, unknown>[] = [];
    await stubApis(page, null, saves);
    await openEditModal(page);

    const box = page.getByRole('checkbox', { name: /Book immediately/ });
    await expect(box).not.toBeChecked();

    await page.getByRole('textbox', { name: 'Description', exact: true }).fill('Edited by e2e');
    await page.getByTestId('schedule-modal-save').click();

    await expect.poll(() => saves.length).toBe(1);
    expect(saves[0].description).toBe('Edited by e2e');
    expect(saves[0].autoBook).toBe(false);
  });

  test('control: AutoBook true opens ticked and the save keeps autoBook true', async ({ page }) => {
    const saves: Record<string, unknown>[] = [];
    await stubApis(page, true, saves);
    await openEditModal(page);

    await expect(page.getByRole('checkbox', { name: /Book immediately/ })).toBeChecked();

    await page.getByRole('textbox', { name: 'Description', exact: true }).fill('Edited by e2e');
    await page.getByTestId('schedule-modal-save').click();

    await expect.poll(() => saves.length).toBe(1);
    expect(saves[0].autoBook).toBe(true);
  });
});
