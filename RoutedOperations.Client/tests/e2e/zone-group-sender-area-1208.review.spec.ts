import { test, expect, type Page, type Route } from '@playwright/test';

/**
 * Independent review of UC #1208 (D5): the Route tab now names the stored
 * pickup zone group on the origin Depot card, but saving must still send the
 * same pickupPostcodeGroupId and bookPickup it loaded. Fixtures copied from
 * zone-group-sender-area-1208.spec.ts (a spec file cannot be imported without
 * also registering its tests).
 */

const json = (route: Route, response: unknown) =>
  route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ response }) });

const LOOKUPS = {
  depots: [{ id: 4, name: 'Hamilton' }],
  speeds: [{ id: 51, name: 'Hamilton Chilled' }],
  couriers: [], clients: [], dropOffLocations: [],
  postcodeGroups: [
    { id: 28, name: 'HAM Chilled Zones', depotId: 4 },
    { id: 54, name: 'STD regional z1&2', depotId: 4 },
  ],
  linehaulRuns: [], zoneNumbers: [1, 2], storageStates: [{ id: 2, label: 'Chilled' }],
  deliveryStates: [], pickupBoxDiscounts: [],
};

// The #1139 shape: depot origin Hamilton, BookPickup off, pickup group 54,
// delivery on group 28.
const DETAIL_1139 = {
  scheduleId: 1139, name: 'Hamilton Local Chilled',
  legacyClientId: null, legacyClientCode: null,
  regionId: 4, regionName: 'Hamilton',
  pickupDepotId: 4, pickupDepotName: 'Hamilton',
  originType: 'depot', originRegionId: null, originRegionName: null,
  speedId: 51, speedName: 'Hamilton Chilled', parentSpeedId: null, parentSpeedName: null,
  postcodeGroupId: 28, postcodeGroupName: 'HAM Chilled Zones',
  pickupPostcodeGroupId: 54, pickupPostcodeGroupName: 'STD regional z1&2',
  pickupRatingSpeed: null, autoBook: true, bookPickup: false,
  applyPickupCutoff: false, pickupCutoff: null,
  storageState: 2, deliveryState: null, pickupBoxDiscount: null,
  dropOffLocationId: null, dropOffLocationName: null,
  description: 'Hamilton to Hamilton Deliveries.',
  dayWindows: [{ id: 1, dayOfWeek: 1, startTime: '09:00', endTime: '17:00', cutoffHours: 2 }],
  zones: [{ id: 1, scheduleId: 1139, zone: 1, active: true }, { id: 2, scheduleId: 1139, zone: 2, active: true }],
  pickupZones: [], linehauls: [],
  clientIds: [], clientCodes: [], postcodeIds: [], polygonIds: [],
  clientLinkedUtcs: [], clientNames: [],
  displayName: null, displayDescription: null, isActive: true,
};

const ROW_1139 = {
  scheduleId: 1139, name: 'Hamilton Local Chilled', legacyClientId: null, legacyClientCode: null,
  regionId: 4, regionName: 'Hamilton', speedId: 51, speedName: 'Hamilton Chilled',
  activeDays: [1], activeZonesCount: 2, clientCount: 0, postcodeCount: 0, polygonCount: 0,
  autoBook: true, hasActiveLinehaul: false, linkedClientCodes: [], baseScheduleId: null,
};

async function stubSchedule(page: Page) {
  await page.route('**/api/v2/schedules?**', (r) => json(r, { rows: [ROW_1139], total: 1, page: 0, pageSize: 0 }));
  await page.route('**/api/v2/schedules/*/overrides', (r) => json(r, []));
  await page.route('**/api/v2/schedules/*/overrides/*', (r) => json(r, []));
  await page.route('**/api/v2/schedules/*/clients', (r) => json(r, []));
  await page.route('**/api/v2/schedule-bundles', (r) => json(r, []));
  await page.route('**/api/recurring-routes', (r) => json(r, []));
  await page.route('**/api/recurring-linehaul-runs', (r) => json(r, []));
  await page.route('**/api/schedules/clients*', (r) => json(r, []));
  await page.route('**/api/schedules/lookups', (r) => json(r, LOOKUPS));
  // Detail last so the wildcard does not swallow the routes above.
  await page.route('**/api/v2/schedules/*', (r) => json(r, DETAIL_1139));
}


test('review 1208: an untouched save keeps pickupPostcodeGroupId 54 and bookPickup false', async ({ page }) => {
  await stubSchedule(page);
  let putBody: Record<string, unknown> | null = null;
  await page.route('**/api/v2/schedules/1139', (r: Route) => {
    if (r.request().method() === 'PUT') {
      putBody = r.request().postDataJSON();
    }
    return json(r, DETAIL_1139);
  });

  await page.goto('/schedules-new');
  await page.getByText('Hamilton Local Chilled').first().click();
  await page.getByRole('tab', { name: 'Route schedule', exact: true }).click();
  await expect(page.getByText(
    'From Hamilton, offered to senders in STD regional z1&2 (no collection booked)', { exact: true },
  )).toBeVisible();

  // Save is disabled on a clean form; an unrelated edit enables it.
  await page.getByRole('textbox', { name: 'Description', exact: true }).fill('Hamilton to Hamilton Deliveries. Review edit.');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect.poll(() => putBody, { timeout: 10_000 }).not.toBeNull();
  expect(putBody!.pickupPostcodeGroupId).toBe(54);
  expect(putBody!.bookPickup).toBe(false);
  expect(putBody!.pickupDepotId).toBe(4);
  expect(putBody!.postcodeGroupId).toBe(28);
  expect(putBody!.pickupZones).toBeNull();
});

test('review 1208: no pickup group stored -> the F24 lane-origin wording, no sender area', async ({ page }) => {
  await stubSchedule(page);
  await page.route('**/api/v2/schedules/1139', (r: Route) =>
    json(r, { ...DETAIL_1139, pickupPostcodeGroupId: null, pickupPostcodeGroupName: null }));
  await page.goto('/schedules-new');
  await page.getByText('Hamilton Local Chilled').first().click();
  await page.getByRole('tab', { name: 'Route schedule', exact: true }).click();
  await expect(page.getByText('From Hamilton (lane origin, no collection booked)', { exact: true })).toBeVisible();
  await expect(page.getByText(/offered to senders in/)).toHaveCount(0);
});
