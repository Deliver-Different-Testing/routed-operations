import { test, expect, type Page, type Route } from '@playwright/test';

// E2E for "zone groups, postcodes and rates saved on the wrong depot"
// (UC #1152, #1153).
//
// WHAT THIS COVERS, AND WHAT IT DOES NOT
//
// Every /api/* call is stubbed, so this proves what the OPERATOR is told:
//   K1  changing a group's depot asks first, and the question names how many
//       postcode and rate rows will move and which schedules deliver from a
//       different depot afterwards;
//   K4  a delivery leg whose group has no postcodes on the leg's region says
//       so on the leg, and "Next runs offered" stops listing dates that the
//       booking screen will never offer;
//   K5  the Zone groups tab lists the groups whose rows sit on another depot.
//
// It does NOT prove the rows move or the counts are right. That is the
// service's job and is pinned by ZoneGroupDepotTests (xUnit) and by the
// rolled-back run against local NZ in the card's repro folder.

const json = (route: Route, response: unknown, status = 200) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify({ response }) });

const DEPOTS = [
  { id: 1, name: 'Auckland', active: true },
  { id: 2, name: 'Wellington', active: true },
];

const GROUP = {
  id: 10, name: 'Metro AKL', depotId: 1, depotName: 'Auckland', clientId: null, clientCode: null,
  postcodeCount: 45, zoneCount: 2, polygonCount: 0, deliveryScheduleCount: 1, pickupScheduleCount: 0,
};

async function stubTerritory(page: Page, opts: { health?: unknown[] } = {}) {
  await page.route('**/api/schedules', (r) => json(r, []));
  await page.route('**/api/schedules?**', (r) => json(r, []));
  await page.route('**/api/schedules/lookups', (r) => json(r, {
    depots: DEPOTS, speeds: [], couriers: [], clients: [], dropOffLocations: [],
    postcodeGroups: [{ id: 10, name: 'Metro AKL', depotId: 1, clientId: null }],
    linehaulRuns: [], zoneNumbers: [1, 2], storageStates: [], deliveryStates: [], pickupBoxDiscounts: [],
  }));
  await page.route('**/api/bulk-polygons', (r) => json(r, []));
  await page.route('**/api/territory/bootstrap', (r) => json(r, {
    countryCode: 'NZ', depots: DEPOTS, postcodeGroups: [GROUP],
    nzPostcodes: [], usZipZones: [], zoneNames: [], zoneGroups: [],
  }));
  await page.route('**/api/territory/depots', (r) => json(r, DEPOTS));
  await page.route('**/api/territory/zone-names**', (r) => json(r, []));
  await page.route('**/api/territory/postcode-groups/health', (r) => json(r, opts.health ?? []));
}

async function openGroupEdit(page: Page) {
  await page.goto('/schedules');
  await page.getByRole('tab', { name: 'Postcode Groups', exact: true }).click();
  await page.getByRole('button', { name: 'Row actions' }).first().click();
  await page.getByRole('menuitem', { name: 'Edit' }).click();
  await page.getByRole('dialog').getByRole('combobox').first().selectOption({ label: 'Wellington' });
}

test.describe('Zone group depot - K1 depot change asks first', () => {
  test('moving a group to another depot names the rows that move and the schedules left on the old depot', async ({ page }) => {
    await stubTerritory(page);
    const previews: string[] = [];
    await page.route('**/api/territory/postcode-groups/10/depot-change-preview**', (route) => {
      previews.push(new URL(route.request().url()).searchParams.get('depotId') ?? '');
      return json(route, {
        postcodeRows: 45, rateRows: 3,
        schedules: [{ scheduleId: 1, name: 'NZ Standard', regionId: 1, regionName: 'Auckland' }],
      });
    });
    let putBody: Record<string, unknown> | null = null;
    await page.route('**/api/territory/postcode-groups/10', (route) => {
      if (route.request().method() === 'PUT') {
        putBody = route.request().postDataJSON() as Record<string, unknown>;
        return json(route, { ...GROUP, depotId: 2, depotName: 'Wellington' });
      }
      return route.fallback();
    });

    await openGroupEdit(page);
    await page.getByRole('button', { name: 'Save', exact: true }).click();

    const ask = page.getByTestId('depot-change-confirm');
    await expect(ask).toContainText('45 postcode rows');
    await expect(ask).toContainText('3 rate rows');
    await expect(ask).toContainText('Wellington');
    // The schedule still delivering from Auckland is the thing that silently
    // stops offering, so it has to be named, with its region.
    await expect(ask).toContainText('NZ Standard');
    await expect(ask).toContainText('Auckland');
    expect(previews).toEqual(['2']);
    expect(putBody).toBeNull();

    await page.getByRole('button', { name: 'Move to Wellington' }).click();
    await expect.poll(() => putBody?.depotId).toBe(2);
  });

  test('cancelling the question saves nothing', async ({ page }) => {
    await stubTerritory(page);
    await page.route('**/api/territory/postcode-groups/10/depot-change-preview**', (r) =>
      json(r, { postcodeRows: 45, rateRows: 0, schedules: [] }));
    let puts = 0;
    await page.route('**/api/territory/postcode-groups/10', (route) => {
      if (route.request().method() === 'PUT') { puts++; return json(route, GROUP); }
      return route.fallback();
    });

    await openGroupEdit(page);
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByTestId('depot-change-confirm')).toBeVisible();
    await page.getByRole('button', { name: 'Cancel' }).last().click();
    await expect(page.getByTestId('depot-change-confirm')).toHaveCount(0);
    expect(puts).toBe(0);
  });
});

test.describe('Zone group depot - K5 health list', () => {
  test('groups with rows on another depot are listed, with what is wrong', async ({ page }) => {
    await stubTerritory(page, {
      health: [{
        postcodeGroupId: 10, name: 'Metro AKL', depotId: 1, depotName: 'Auckland',
        postcodeRowsOffDepot: 3, rateRowsOffDepot: 1, schedulesOnOtherRegion: 2, duplicatePostcodes: 1,
      }],
    });
    await page.goto('/schedules');
    await page.getByRole('tab', { name: 'Postcode Groups', exact: true }).click();

    const list = page.getByTestId('zone-group-health');
    await expect(list).toContainText('Zone group health');
    await expect(list).toContainText('Metro AKL');
    await expect(list).toContainText('3 postcode rows on another depot');
    await expect(list).toContainText('1 rate row on another depot');
    await expect(list).toContainText('2 schedules deliver from another depot');
    await expect(list).toContainText('1 postcode listed twice');
  });

  test('a clean tenant says so rather than showing an empty box', async ({ page }) => {
    await stubTerritory(page, { health: [] });
    await page.goto('/schedules');
    await page.getByRole('tab', { name: 'Postcode Groups', exact: true }).click();
    await expect(page.getByTestId('zone-group-health')).toContainText('Every zone group is on one depot');
  });
});

// ─── K4: delivery leg on /schedules-new ───────────────────────────────────

const SUMMARY = {
  scheduleId: 700, name: 'Wrong Depot Run', legacyClientId: null, legacyClientCode: null,
  regionId: 2, regionName: 'Wellington', speedId: 5, speedName: 'Chilled',
  activeDays: [1], activeZonesCount: 2, clientCount: 0, postcodeCount: 0, polygonCount: 0,
  autoBook: true, hasActiveLinehaul: false, linkedClientCodes: [], baseScheduleId: null,
  isCollapsed: false, occurrencesAhead: null,
};

const DETAIL = {
  scheduleId: 700, name: 'Wrong Depot Run', legacyClientId: null, legacyClientCode: null,
  regionId: 2, regionName: 'Wellington', pickupDepotId: 2, pickupDepotName: 'Wellington',
  speedId: 5, speedName: 'Chilled', parentSpeedId: null, parentSpeedName: null,
  postcodeGroupId: 10, postcodeGroupName: 'Metro AKL',
  pickupPostcodeGroupId: null, pickupPostcodeGroupName: null, pickupRatingSpeed: null,
  originType: 'depot', originRegionId: null, originRegionName: null, clientsMissingGeocode: [],
  autoBook: true, bookPickup: false, applyPickupCutoff: false, pickupCutoff: null,
  storageState: null, deliveryState: null, pickupBoxDiscount: null,
  dropOffLocationId: null, dropOffLocationName: null, description: null,
  dayWindows: [{ id: 1, dayOfWeek: 1, startTime: '08:00', endTime: '17:00', cutoffDay: 1, cutoffTime: '15:00', cutoffHours: 0 }],
  zones: [{ id: 1, scheduleId: 700, zone: 1, active: true }, { id: 2, scheduleId: 700, zone: 2, active: true }],
  pickupZones: [], linehauls: [], clientIds: [], clientCodes: [], postcodeIds: [], polygonIds: [],
  clientLinkedUtcs: [], clientNames: [], displayName: null, displayDescription: null,
  isActive: true, isCollapsed: false, occurrencesAhead: null, convertRefusalReasons: null,
};

async function stubSchedule(page: Page, legCheck: unknown) {
  await page.route('**/api/schedules/lookups', (r) => json(r, {
    depots: DEPOTS, speeds: [{ id: 5, name: 'Chilled' }], couriers: [], clients: [], dropOffLocations: [],
    postcodeGroups: [{ id: 10, name: 'Metro AKL', depotId: 1, clientId: null }],
    linehaulRuns: [], zoneNumbers: [1, 2], storageStates: [], deliveryStates: [], pickupBoxDiscounts: [],
  }));
  await page.route('**/api/schedules/clients*', (r) => json(r, []));
  await page.route('**/api/v2/schedule-bundles', (r) => json(r, []));
  await page.route('**/api/recurring-routes', (r) => json(r, []));
  await page.route('**/api/v2/schedules?**', (r) => json(r, { rows: [SUMMARY], total: 1, page: 0, pageSize: 0 }));
  await page.route('**/api/v2/schedules/*/overrides', (r) => json(r, []));
  await page.route('**/api/v2/schedules/*/occurrences*', (r) => json(r, [
    { date: '2026-12-07', dayOfWeek: 1, startTime: '08:00', cutoffAt: '2026-12-07 15:00' },
  ]));
  await page.route('**/api/territory/postcode-groups/*/leg-check**', (r) => json(r, legCheck));
  await page.route('**/api/v2/schedules/700', (r) => json(r, DETAIL));
}

test.describe('Zone group depot - K4 delivery leg check', () => {
  test('a leg whose group has no postcodes on its region says so, and the preview offers no runs', async ({ page }) => {
    await stubSchedule(page, { applicable: true, postcodeTotal: 45, postcodeBookable: 0, zonesWithoutRate: [2] });
    await page.goto('/schedules-new');
    await page.getByText('Wrong Depot Run').first().click();
    await page.getByRole('tab', { name: 'More settings' }).click();

    // The dates list is what the booking screen would show if the leg could
    // reach anything. It cannot, so listing dates would be a lie.
    const preview = page.getByTestId('schedule-occurrences-preview');
    await expect(preview).toContainText('No runs will be offered');
    await expect(preview).not.toContainText('Next runs offered');

    await page.getByRole('tab', { name: 'Route schedule', exact: true }).click();
    const warn = page.getByTestId('leg-depot-warning');
    await expect(warn).toContainText('0 of 45 postcodes in Metro AKL can be booked on this leg');
    await expect(warn).toContainText('Zone 2 has no rate');
  });

  test('a healthy leg shows no warning and the dates as before', async ({ page }) => {
    await stubSchedule(page, { applicable: true, postcodeTotal: 45, postcodeBookable: 45, zonesWithoutRate: [] });
    await page.goto('/schedules-new');
    await page.getByText('Wrong Depot Run').first().click();
    await page.getByRole('tab', { name: 'More settings' }).click();
    await expect(page.getByTestId('schedule-occurrences-preview')).toContainText('Next runs offered');
    await page.getByRole('tab', { name: 'Route schedule', exact: true }).click();
    await expect(page.getByTestId('leg-depot-warning')).toHaveCount(0);
  });
});
