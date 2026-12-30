import { test, expect, type Page, type Route } from '@playwright/test';

/**
 * UC #1208 "Schedules are claiming zone groups they do not own".
 *
 * Urgent prod: zone group #54 "STD regional z1&2" listed schedule #1139 as
 * "Pickup", but #1139's Route tab showed no collection and no #54 anywhere
 * outside the collapsed Advanced block. The link is real: #1139 holds #54 as
 * PickupPostcodeGroupId with BookPickup off, and booking still uses it to
 * limit which senders are offered the schedule (Steve D5: keep it, show it).
 *
 *   (a) the Route tab names the group on the origin Depot card, Advanced shut
 *   (b) the panel labels a no-collection row as a sender area, not "Pickup"
 *
 * Retired schedules (#1159) are filtered on the server (D6, covered by xUnit
 * PostcodeGroupCountsTests), so the stub below simply does not return one.
 *
 * Every /api/* call is stubbed, so no database is needed.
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

const GROUP_54 = {
  id: 54, name: 'STD regional z1&2', depotId: 4, depotName: 'Hamilton',
  clientId: null, clientCode: null, postcodeCount: 1, zoneCount: 1,
  polygonCount: 0, deliveryScheduleCount: 0, pickupScheduleCount: 2,
};

async function stubGroup(page: Page) {
  await page.route('**/api/v2/schedules?**', (r) => json(r, { rows: [], total: 0, page: 0, pageSize: 0 }));
  await page.route('**/api/v2/schedule-bundles', (r) => json(r, []));
  await page.route('**/api/recurring-routes', (r) => json(r, []));
  await page.route('**/api/recurring-linehaul-runs', (r) => json(r, []));
  await page.route('**/api/schedules/clients*', (r) => json(r, []));
  await page.route('**/api/schedules/lookups', (r) => json(r, LOOKUPS));
  await page.route('**/api/territory/bootstrap', (r) =>
    json(r, {
      countryCode: 'NZ',
      depots: [{ id: 4, name: 'Hamilton', active: true }],
      postcodeGroups: [GROUP_54],
      nzPostcodes: [], usZipZones: [], zoneNames: [], zoneGroups: [],
    }));
  await page.route('**/api/territory/postcode-groups/54/detail', (r) =>
    json(r, {
      group: GROUP_54,
      zones: [{ zone: 1, label: null, memberCount: 1, members: [{ id: 1, code: '3200', value: 3200, suburb: 'Hamilton' }] }],
      schedules: [
        { scheduleId: 1139, name: 'Hamilton Local Chilled', usedForDelivery: false, usedForPickup: true, dayCount: 5, pickupBooksCollection: false },
        { scheduleId: 1170, name: 'Hamilton Collections', usedForDelivery: false, usedForPickup: true, dayCount: 5, pickupBooksCollection: true },
      ],
      polygons: [],
    }));
}

test.describe('UC #1208 - a pickup zone group with no collection booked', () => {
  test('(a) the Route tab names the sender area on the Depot card without opening Advanced', async ({ page }) => {
    await stubSchedule(page);
    await page.goto('/schedules-new');
    await page.getByText('Hamilton Local Chilled').first().click();
    await page.getByRole('tab', { name: 'Route schedule', exact: true }).click();

    await expect(page.getByText(
      'From Hamilton, offered to senders in STD regional z1&2 (no collection booked)', { exact: true },
    )).toBeVisible();
    // Still no Collection leg: nothing about booking changed.
    await expect(page.getByText('Collection speed')).toHaveCount(0);
  });

  test('(b) the zone group panel says sender area, not Pickup, for that schedule', async ({ page }) => {
    await stubGroup(page);
    await page.goto('/schedules-new?tab=zonegroups');
    await page.getByText('STD regional z1&2').first().click();
    await page.getByRole('tab', { name: 'Schedules using this group' }).click();

    const noCollection = page.getByTestId('pg-schedule-1139');
    await expect(noCollection).toContainText('Sender area (no collection)');
    await expect(noCollection).not.toContainText(/\bPickup\b/);
    // A schedule that books a collection keeps the Pickup label.
    await expect(page.getByTestId('pg-schedule-1170')).toContainText('Pickup');
    // The footer total no longer calls the sender-area row a plain pickup schedule.
    await expect(page.getByTestId('pg-schedules-total'))
      .toHaveText('0 delivery schedules, 2 pickup schedules (1 of them sender area only, no collection)');
  });
});
