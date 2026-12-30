import { test, expect, type Page, type Route } from '@playwright/test';

/**
 * UC #1206 retest (D1-D5). A schedule whose Monday and Tuesday each have two
 * live rows that book differently could only be refused with a message to
 * ask support. The refusal now carries the row sets; the operator picks one
 * whole set, the form reloads from it, and Save sends the pick so the server
 * keeps those rows and drops the others.
 *
 * Every /api/* call is stubbed, so no database is needed. The server-side
 * rules (stale token, foreign ids, future jobs) are covered by xUnit
 * ScheduleServiceRowPickTests.
 */

const json = (route: Route, response: unknown) =>
  route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ response }) });

const LOOKUPS = {
  depots: [{ id: 4, name: 'Hamilton' }],
  speeds: [{ id: 51, name: 'Hamilton Chilled' }],
  couriers: [], clients: [], dropOffLocations: [],
  postcodeGroups: [{ id: 28, name: 'HAM Chilled Zones', depotId: 4 }],
  linehaulRuns: [], zoneNumbers: [1, 2],
  storageStates: [{ id: 2, label: 'Chilled' }, { id: 3, label: 'Frozen' }, { id: 4, label: 'Ambient' }],
  deliveryStates: [], pickupBoxDiscounts: [],
};

const day = (id: number, dayOfWeek: number) => ({ id, dayOfWeek, startTime: '09:00', endTime: '17:00', cutoffHours: 2 });

const BASE = {
  scheduleId: 1139, name: 'Hamilton Local Chilled', legacyClientId: null, legacyClientCode: null,
  regionId: 4, regionName: 'Hamilton', pickupDepotId: 4, pickupDepotName: 'Hamilton',
  originType: 'depot', originRegionId: null, originRegionName: null,
  speedId: 51, speedName: 'Hamilton Chilled', parentSpeedId: null, parentSpeedName: null,
  postcodeGroupId: 28, postcodeGroupName: 'HAM Chilled Zones',
  pickupPostcodeGroupId: null, pickupPostcodeGroupName: null, pickupRatingSpeed: null,
  autoBook: true, bookPickup: false, applyPickupCutoff: false, pickupCutoff: null,
  storageState: 2, deliveryState: null, pickupBoxDiscount: null, dropOffLocationId: null, dropOffLocationName: null,
  description: 'x', zones: [{ id: 1, scheduleId: 1139, zone: 1, active: true }], pickupZones: [], linehauls: [],
  clientIds: [], clientCodes: [], postcodeIds: [], polygonIds: [], clientLinkedUtcs: [], clientNames: [],
  displayName: null, displayDescription: null, isActive: true, isDefault: true,
};

// The detail load shows set 1 (rows 1, 2). Set 2 (rows 11, 12) is Frozen.
const DETAIL = { ...BASE, dayWindows: [day(1, 1), day(2, 2)] };
const SET_2_DETAIL = { ...BASE, storageState: 3, dayWindows: [day(11, 1), day(12, 2)] };

const CONFLICT = {
  scheduleId: 1139, token: 'tok-1', conflictDays: [1, 2], pickPerDay: false,
  sets: [
    { setNumber: 1, coversAllDays: true, notPickableReason: null, detail: DETAIL,
      differences: [{ field: 'Storage state', value: '2' }],
      rows: [{ id: 1, dayOfWeek: 1, lastJobDate: '2026-12-01', dayDifferences: [] },
             { id: 2, dayOfWeek: 2, lastJobDate: null, dayDifferences: [] }] },
    { setNumber: 2, coversAllDays: true, notPickableReason: null, detail: SET_2_DETAIL,
      differences: [{ field: 'Storage state', value: '3' }],
      rows: [{ id: 11, dayOfWeek: 1, lastJobDate: '2026-12-20', dayDifferences: [] },
             { id: 12, dayOfWeek: 2, lastJobDate: '2026-12-21', dayDifferences: [] }] },
    { setNumber: 3, coversAllDays: false, notPickableReason: 'Has no row for Tuesday, so it cannot be used for the whole schedule.',
      detail: null, differences: [{ field: 'Storage state', value: '4' }],
      rows: [{ id: 21, dayOfWeek: 1, lastJobDate: null, dayDifferences: [] }] },
  ],
};

const ROW = {
  scheduleId: 1139, name: 'Hamilton Local Chilled', legacyClientId: null, legacyClientCode: null,
  regionId: 4, regionName: 'Hamilton', speedId: 51, speedName: 'Hamilton Chilled', activeDays: [1, 2],
  activeZonesCount: 1, clientCount: 0, postcodeCount: 0, polygonCount: 0, autoBook: true,
  hasActiveLinehaul: false, linkedClientCodes: [], baseScheduleId: null,
};

let saves: any[] = [];

async function stub(page: Page) {
  saves = [];
  await page.route('**/api/v2/schedules?**', (r) => json(r, { rows: [ROW], total: 1, page: 0, pageSize: 0 }));
  await page.route('**/api/v2/schedules/*/overrides', (r) => json(r, []));
  await page.route('**/api/v2/schedules/*/clients', (r) => json(r, []));
  await page.route('**/api/v2/schedule-bundles', (r) => json(r, []));
  await page.route('**/api/recurring-routes', (r) => json(r, []));
  await page.route('**/api/recurring-linehaul-runs', (r) => json(r, []));
  await page.route('**/api/schedules/clients*', (r) => json(r, []));
  await page.route('**/api/schedules/lookups', (r) => json(r, LOOKUPS));
  await page.route('**/api/v2/schedules/*', async (r) => {
    if (r.request().method() === 'GET') return json(r, DETAIL);
    const body = r.request().postDataJSON();
    saves.push(body);
    // Without a pick the server refuses (D1) and returns the sets (D2).
    if (!body.rowPick) {
      return r.fulfill({
        status: 400, contentType: 'application/json',
        body: JSON.stringify({
          message: 'Monday and Tuesday have two rows that book differently (rows 1 and 11, 2 and 12). Nothing was saved.',
          code: 'duplicateDayRows', conflict: CONFLICT,
        }),
      });
    }
    return json(r, SET_2_DETAIL);
  });
}

test('UC #1206 retest: a refused save shows the row sets, the pick reloads the form and Save sends it', async ({ page }) => {
  await stub(page);
  await page.goto('/schedules-new');
  await page.getByText('Hamilton Local Chilled').first().click();
  await page.getByRole('tab', { name: 'Route schedule', exact: true }).click();

  // An unsaved edit the pick will replace.
  const depot = page.locator('[data-leg-card="0"]');
  if (await depot.locator('select').count() === 0) await depot.locator('button').first().click();
  await depot.getByLabel('Storage state').selectOption('4');
  await page.getByRole('button', { name: 'Save', exact: true }).click();

  // D1/D3: refused, nothing preselected, the short set is listed with its reason.
  const picker = page.getByTestId('dup-row-picker');
  await expect(picker).toBeVisible();
  await expect(page.getByTestId('dup-row-picker-load')).toBeDisabled();
  await expect(page.getByTestId('dup-set-radio-3')).toBeDisabled();
  await expect(page.getByTestId('dup-set-reason-3')).toHaveText(/no row for Tuesday/);
  expect(saves).toHaveLength(1);

  // D3: the dirty form warns before it is replaced.
  await page.getByTestId('dup-set-radio-2').check();
  await page.getByTestId('dup-row-picker-load').click();
  await expect(page.getByTestId('dup-row-picker-confirm')).toBeVisible();
  await page.getByTestId('dup-row-picker-load').click();
  await expect(picker).toHaveCount(0);
  await expect(page.getByTestId('dup-row-pick-pending')).toBeVisible();

  // The form now shows set 2 (Frozen), not the operator's Ambient edit.
  if (await depot.locator('select').count() === 0) await depot.locator('button').first().click();
  await expect(depot.getByLabel('Storage state')).toHaveValue('3');

  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect.poll(() => saves.length).toBe(2);
  const body = saves[1];
  expect(body.rowPick).toEqual({ rowIds: [11, 12], token: 'tok-1' });
  expect(body.storageState).toBe(3);
});
