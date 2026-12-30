import { test, expect, type Route } from '@playwright/test';

/**
 * Route picture in the schedule editor: off until switched on, then every leg
 * is an icon and pressing one opens that leg's card below. Every /api/* call
 * is stubbed, so no database is needed.
 */

const json = (route: Route, response: unknown) =>
  route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ response }) });

const LOOKUPS = {
  depots: [{ id: 8, name: 'Auckland' }, { id: 4, name: 'Hamilton' }],
  speeds: [{ id: 112, name: 'Overnight' }], couriers: [], clients: [], dropOffLocations: [],
  postcodeGroups: [], linehaulRuns: [{ id: 1, runName: 'AKL to HAM 5am - 285', fromDepotId: 8, toDepotId: 4 }],
  zoneNumbers: [], storageStates: [], deliveryStates: [], pickupBoxDiscounts: [],
};

const SCHEDULE_ID = 2042;
const DETAIL = {
  scheduleId: SCHEDULE_ID, name: 'AKL > HAM Pre 8am', legacyClientId: null, legacyClientCode: null,
  regionId: 4, regionName: 'Hamilton', pickupDepotId: 8, pickupDepotName: 'Auckland',
  speedId: 112, speedName: 'Overnight', parentSpeedId: null, parentSpeedName: null,
  postcodeGroupId: null, postcodeGroupName: null, pickupPostcodeGroupId: null, pickupPostcodeGroupName: null,
  pickupRatingSpeed: null, autoBook: false, bookPickup: null, applyPickupCutoff: null, pickupCutoff: null,
  storageState: 1, deliveryState: 1, pickupBoxDiscount: null, dropOffLocationId: null, dropOffLocationName: null,
  description: null,
  dayWindows: [{ id: 1, dayOfWeek: 1, startTime: '06:00', endTime: '08:00', cutoffHours: 12 }],
  zones: [],
  linehauls: [{
    id: 501, name: 'AKL to HAM leg', active: true, amount: 25, amountPercentage: 0,
    fromDepotId: 8, toDepotId: 4, minutes: 120, linehaulRunId: 1, insertToBulk: true,
    applyDiscount: false, applyAddOnPercentage: false, weekDay: [1, 1, 1, 1, 1, 0, 0],
    departureAdvanceDays: 0, fromClientAddress: false, dropOffLocationId: null, speedId: null, speedName: null,
  }],
  clientIds: [], clientCodes: [], clientNames: [], clientLinkedUtcs: [], postcodeIds: [], polygonIds: [],
};


test('route picture: hidden by default, shown on request, and an icon opens its leg', async ({ page }) => {
  await page.route('**/api/**', (r) => r.fulfill({ status: 503, contentType: 'application/json', body: '{}' }));
  let pictureOn = false;
  await page.route('**/api/chain-picture-preference', async (r) => {
    if (r.request().method() === 'PUT') {
      pictureOn = r.request().postDataJSON().enabled;
      return r.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
    }
    return json(r, { enabled: pictureOn });
  });
  await page.route('**/api/assistant/status', (r) => json(r, { enabled: false }));
  await page.route('**/api/v2/schedule-bundles', (r) => json(r, []));
  await page.route('**/api/schedules/lookups', (r) => json(r, LOOKUPS));
  await page.route('**/api/schedules/clients*', (r) => json(r, []));
  await page.route('**/api/v2/schedules?**', (r) =>
    json(r, {
      rows: [{
        scheduleId: SCHEDULE_ID, name: DETAIL.name, legacyClientId: null, legacyClientCode: null,
        regionId: 4, regionName: 'Hamilton', speedId: 112, speedName: 'Overnight', activeDays: [1],
        activeZonesCount: 0, clientCount: 0, postcodeCount: 0, polygonCount: 0, autoBook: false,
        hasActiveLinehaul: true, linkedClientCodes: [], baseScheduleId: null,
      }],
      total: 1, page: 0, pageSize: 0,
    }));
  await page.route('**/api/v2/schedules/*/overrides', (r) => json(r, []));
  await page.route(`**/api/v2/schedules/${SCHEDULE_ID}`, (r) => json(r, DETAIL));

  await page.goto('/schedules-new');
  await page.getByText(DETAIL.name).first().click();
  await page.getByRole('tab', { name: 'Route schedule', exact: true }).click();

  const picture = page.getByRole('region', { name: `The plan for ${DETAIL.name}` });
  await expect(picture).toHaveCount(0);

  await page.getByRole('button', { name: 'Show route picture' }).click();
  await expect(picture).toBeVisible();

  await picture.getByRole('button').nth(1).click();
  await expect(page.locator('[data-leg-card="1"]')).toContainText('Active leg (uncheck to add-but-defer)');

  await page.getByRole('button', { name: 'Hide route picture' }).click();
  await expect(picture).toHaveCount(0);
});
