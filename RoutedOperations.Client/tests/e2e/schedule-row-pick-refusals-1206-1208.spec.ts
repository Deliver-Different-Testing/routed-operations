import { test, expect, type Page, type Route } from '@playwright/test';

/**
 * UC #1206 / #1208 retest: the paths after a refused pick, and Direct origin. Every /api/* call
 * is stubbed. Each test states the behaviour the plan asks for; a red run is
 * a finding.
 */

const json = (route: Route, response: unknown) =>
  route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ response }) });

const LOOKUPS = {
  depots: [{ id: 4, name: 'Hamilton' }, { id: 8, name: 'Auckland' }],
  speeds: [{ id: 51, name: 'Hamilton Chilled' }],
  couriers: [], clients: [], dropOffLocations: [],
  postcodeGroups: [
    { id: 28, name: 'HAM Chilled Zones', depotId: 4 },
    { id: 54, name: 'STD regional z1&2', depotId: 4 },
    { id: 62, name: 'Auckland AH Zones', depotId: 8 },
  ],
  linehaulRuns: [], zoneNumbers: [1, 2],
  storageStates: [{ id: 2, label: 'Chilled' }, { id: 3, label: 'Frozen' }],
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
  dayWindows: [day(1, 1), day(2, 2)],
};

const SET_2 = { ...BASE, storageState: 3, dayWindows: [day(11, 1), day(12, 2)] };
const SET_3 = { ...BASE, storageState: 2, dayWindows: [day(1, 1), day(2, 2)] };

const CONFLICT = {
  scheduleId: 1139, token: 'tok-1', conflictDays: [1, 2], pickPerDay: false,
  sets: [
    { setNumber: 1, coversAllDays: true, notPickableReason: null, detail: SET_3,
      differences: [{ field: 'Storage state', value: '2' }],
      rows: [{ id: 1, dayOfWeek: 1, lastJobDate: '2026-12-30', dayDifferences: [] },
             { id: 2, dayOfWeek: 2, lastJobDate: null, dayDifferences: [] }] },
    { setNumber: 2, coversAllDays: true, notPickableReason: null, detail: SET_2,
      differences: [{ field: 'Storage state', value: '3' }],
      rows: [{ id: 11, dayOfWeek: 1, lastJobDate: '2026-12-20', dayDifferences: [] },
             { id: 12, dayOfWeek: 2, lastJobDate: null, dayDifferences: [] }] },
  ],
};

const ROW = {
  scheduleId: 1139, name: 'Hamilton Local Chilled', legacyClientId: null, legacyClientCode: null,
  regionId: 4, regionName: 'Hamilton', speedId: 51, speedName: 'Hamilton Chilled', activeDays: [1, 2],
  activeZonesCount: 1, clientCount: 0, postcodeCount: 0, polygonCount: 0, autoBook: true,
  hasActiveLinehaul: false, linkedClientCodes: [], baseScheduleId: null,
};

let saves: any[] = [];

/** onSave decides the response to each PUT. */
async function stub(page: Page, detail: Record<string, unknown>, onSave: (body: any, route: Route) => Promise<void>) {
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
    if (r.request().method() === 'GET') return json(r, detail);
    const body = r.request().postDataJSON();
    saves.push(body);
    return onSave(body, r);
  });
}

const refuseDup = (r: Route) => r.fulfill({
  status: 400, contentType: 'application/json',
  body: JSON.stringify({ message: 'Monday and Tuesday have two rows that book differently. Nothing was saved.', code: 'duplicateDayRows', conflict: CONFLICT }),
});

async function openRoute(page: Page) {
  await page.goto('/schedules-new');
  await page.getByText('Hamilton Local Chilled').first().click();
  await page.getByRole('tab', { name: 'Route schedule', exact: true }).click();
}

async function openCard(page: Page, i: number) {
  const card = page.locator(`[data-leg-card="${i}"]`);
  if (await card.locator('select').count() === 0) await card.locator('button').first().click();
  return card;
}

test('UC #1206: the saved pick names the picked rows on the day windows', async ({ page }) => {
  await stub(page, BASE, async (body, r) => (body.rowPick ? json(r, SET_2) : refuseDup(r)));
  await openRoute(page);
  const depot = await openCard(page, 0);
  await depot.getByLabel('Storage state').selectOption('3');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await page.getByTestId('dup-set-radio-2').check();
  await page.getByTestId('dup-row-picker-load').click();
  await page.getByTestId('dup-row-picker-load').click();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect.poll(() => saves.length).toBe(2);
  expect(saves[1].dayWindows.map((w: { id: number }) => w.id)).toEqual([11, 12]);
});

test('UC #1206 (a): a pick refused for a future job lets the operator choose the other set without closing the modal', async ({ page }) => {
  // Picking set 1 drops row 11, which a future job still uses (D7): the
  // server refuses with the same code and the sets, as ValidateRowPickAsync does.
  await stub(page, BASE, async (body, r) => {
    if (!body.rowPick) return refuseDup(r);
    if (body.rowPick.rowIds.includes(1)) {
      return r.fulfill({
        status: 400, contentType: 'application/json',
        body: JSON.stringify({ message: 'This choice would drop Monday row 11, which is still used by a booked job dated today or later. Nothing was saved. Pick the set that keeps that row, or move what still uses it first.', code: 'duplicateDayRows', conflict: CONFLICT }),
      });
    }
    return json(r, SET_2);
  });
  await openRoute(page);
  const depot = await openCard(page, 0);
  await depot.getByLabel('Storage state').selectOption('3');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await page.getByTestId('dup-set-radio-1').check();
  await page.getByTestId('dup-row-picker-load').click();
  await page.getByTestId('dup-row-picker-load').click();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText(/would drop Monday row 11/)).toBeVisible();
  // The message says "Pick the set that keeps that row": the picker must be reachable.
  await expect(page.getByTestId('dup-row-picker')).toBeVisible({ timeout: 3000 });
  await page.getByTestId('dup-set-radio-2').check();
  await page.getByTestId('dup-row-picker-load').click();
  if (await page.getByTestId('dup-row-picker-confirm').count() > 0) await page.getByTestId('dup-row-picker-load').click();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect.poll(() => saves.length).toBe(3);
  expect(saves[2].rowPick.rowIds).toEqual([11, 12]);
});

test('UC #1206 R4: identical rows on a day are not offered as a choice', async ({ page }) => {
  // Prod #1094 shape: Monday has three rows, two of them the same.
  const three = { ...CONFLICT, sets: [
    { ...CONFLICT.sets[0], rows: [CONFLICT.sets[0].rows[0],
      { id: 3, dayOfWeek: 1, lastJobDate: null, dayDifferences: [] }, CONFLICT.sets[0].rows[1]] },
    CONFLICT.sets[1],
  ] };
  await stub(page, BASE, async (body, r) => (body.rowPick ? json(r, BASE) : r.fulfill({
    status: 400, contentType: 'application/json',
    body: JSON.stringify({ message: 'x', code: 'duplicateDayRows', conflict: three }),
  })));
  await openRoute(page);
  const depot = await openCard(page, 0);
  await depot.getByLabel('Storage state').selectOption('3');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByTestId('dup-row-picker')).toContainText('more than one row');
  await page.getByTestId('dup-set-radio-1').check();
  await expect(page.getByTestId('dup-row-picker-load')).toBeEnabled();
  await page.getByTestId('dup-row-picker-load').click();
  await page.getByTestId('dup-row-picker-load').click();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect.poll(() => saves.length).toBe(2);
  expect(saves[1].rowPick.rowIds).toEqual([1, 2]);
});

test('UC #1206 R5: the picked set decides the zone check, not the first load', async ({ page }) => {
  await stub(page, { ...BASE, zonesDifferByDay: true }, async (body, r) => (body.rowPick ? json(r, SET_2) : refuseDup(r)));
  await openRoute(page);
  await expect(page.getByText(/different delivery zones/i).first()).toBeVisible();
  const depot = await openCard(page, 0);
  await depot.getByLabel('Storage state').selectOption('3');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await page.getByTestId('dup-set-radio-2').check();
  await page.getByTestId('dup-row-picker-load').click();
  await page.getByTestId('dup-row-picker-load').click();
  await expect(page.getByTestId('dup-row-pick-pending')).toBeVisible();
  await expect(page.getByText(/different delivery zones/i)).toHaveCount(0);
});

test('UC #1208 (b): Direct origin, changing the Delivery region does not send the old region\'s sender area', async ({ page }) => {
  const DIRECT = { ...BASE, originType: 'direct', pickupDepotId: null, pickupDepotName: null, pickupPostcodeGroupId: 28 };
  await stub(page, DIRECT, async (_b, r) => json(r, DIRECT));
  await openRoute(page);
  await openCard(page, 0);
  await expect(page.getByTestId('sender-area-select')).toHaveValue('28');
  const delivery = await openCard(page, 1);
  await delivery.locator('select').first().selectOption('8');
  await expect(page.locator('[data-leg-card="0"]')).toContainText('Direct');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect.poll(() => saves.length).toBe(1);
  expect(saves[0].regionId).toBe(8);
  // 28 is a Hamilton (depot 4) group; Direct availability filters on the
  // delivery depot + this group, so 8 + 28 is the R3 mismatch.
  expect(saves[0].pickupPostcodeGroupId).toBeNull();
});

test('UC #1206: when the rows no longer conflict, the picker says so and the save goes through', async ({ page }) => {
  // Someone removed the other set before the pick was saved: the refusal
  // comes back with no conflict day and one set.
  const gone = { ...CONFLICT, token: 'tok-2', conflictDays: [], pickPerDay: true, sets: [{ ...CONFLICT.sets[1], setNumber: 1 }] };
  await stub(page, BASE, async (body, r) => {
    if (!body.rowPick) return refuseDup(r);
    if (body.rowPick.token === 'tok-2') return json(r, SET_2);
    return r.fulfill({
      status: 400, contentType: 'application/json',
      body: JSON.stringify({ message: 'The rows changed. Nothing was saved.', code: 'duplicateDayRows', conflict: gone }),
    });
  });
  await openRoute(page);
  const depot = await openCard(page, 0);
  await depot.getByLabel('Storage state').selectOption('3');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await page.getByTestId('dup-set-radio-2').check();
  await page.getByTestId('dup-row-picker-load').click();
  await page.getByTestId('dup-row-picker-load').click();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  const picker = page.getByTestId('dup-row-picker');
  await expect(picker).toContainText('no longer conflict');
  await expect(picker).not.toContainText('more than one row');
  await page.getByTestId('dup-row-picker-load').click();
  if (await page.getByTestId('dup-row-picker-confirm').count() > 0) await page.getByTestId('dup-row-picker-load').click();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect.poll(() => saves.length).toBe(3);
  expect(saves[2].rowPick).toEqual({ rowIds: [11, 12], token: 'tok-2' });
});

// The Direct clear fires only when the Delivery region really changes.
test('UC #1208: Direct origin, a save that does not move the Delivery region keeps the sender area', async ({ page }) => {
  const DIRECT = { ...BASE, originType: 'direct', pickupDepotId: null, pickupDepotName: null, pickupPostcodeGroupId: 28 };
  await stub(page, DIRECT, async (_b, r) => json(r, DIRECT));
  await openRoute(page);
  const depot = await openCard(page, 0);
  await expect(page.getByTestId('sender-area-select')).toHaveValue('28');
  await depot.getByLabel('Storage state').selectOption('3');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect.poll(() => saves.length).toBe(1);
  expect(saves[0].regionId).toBe(4);
  expect(saves[0].pickupPostcodeGroupId).toBe(28);
});

test('UC #1206: when no set is left to load, opening the schedule again shows and saves the current rows', async ({ page }) => {
  // One row per day is left, but the days book differently: no conflict day,
  // and no set covers every day, so nothing can be loaded.
  const split = { ...CONFLICT, token: 'tok-3', conflictDays: [], pickPerDay: false, sets: CONFLICT.sets.map((s, i) => ({
    ...s, coversAllDays: false, notPickableReason: 'Does not cover every day.', rows: [s.rows[i]] })) };
  // What the server holds. It changes when somebody else edits the schedule.
  const server: Record<string, unknown> = { ...BASE };
  await stub(page, server, async (body, r) => {
    if (body.dayWindows.some((w: { id: number }) => w.id === 21)) return json(r, server);
    if (!body.rowPick) return refuseDup(r);
    Object.assign(server, { storageState: 3, dayWindows: [day(21, 1), day(22, 2)] });
    return r.fulfill({
      status: 400, contentType: 'application/json',
      body: JSON.stringify({ message: 'The rows changed. Nothing was saved. Pick again from the updated list.', code: 'duplicateDayRows', conflict: split }),
    });
  });
  await openRoute(page);
  const depot = await openCard(page, 0);
  await depot.getByLabel('Storage state').selectOption('3');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await page.getByTestId('dup-set-radio-2').check();
  await page.getByTestId('dup-row-picker-load').click();
  await page.getByTestId('dup-row-picker-load').click();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  const picker = page.getByTestId('dup-row-picker');
  await expect(picker).toContainText('Close this schedule and open it again');
  await expect(picker).not.toContainText('Press Load');
  await expect(page.getByTestId('dup-row-picker-load')).toHaveCount(0);
  await expect(page.getByTestId('dup-set-radio-1')).toHaveCount(0);
  // The footer must not ask for a choice that is not there.
  await expect(page.getByText(/choose again|pick again/i)).toHaveCount(0);

  // Reopened at once, well inside the 60 s the detail stays cached.
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(picker).toHaveCount(0);
  await page.getByText('Hamilton Local Chilled').first().click();
  await page.getByRole('tab', { name: 'Route schedule', exact: true }).click();
  const reopened = await openCard(page, 0);
  await expect(reopened.getByLabel('Storage state')).toHaveValue('3');
  await reopened.getByLabel('Storage state').selectOption('2');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect.poll(() => saves.length).toBe(3);
  expect(saves[2].dayWindows.map((w: { id: number }) => w.id)).toEqual([21, 22]);
});

test('UC #1206: a refusal that lands after the modal is closed still drops the cached schedule', async ({ page }) => {
  const server: Record<string, unknown> = { ...BASE };
  let release = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  await stub(page, server, async (_body, r) => {
    await held;
    return refuseDup(r);
  });
  await openRoute(page);
  const depot = await openCard(page, 0);
  await depot.getByLabel('Storage state').selectOption('3');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect.poll(() => saves.length).toBe(1);
  // Spec C: the drawer cannot be closed while its save is in flight (the
  // DrawerShell rule), so a click outside leaves it open.
  await page.mouse.click(5, 300);
  await expect(page.getByTestId('schedule-modal-save')).toHaveCount(1);

  // Somebody else changed the rows; only then does the refusal arrive.
  Object.assign(server, { storageState: 3, dayWindows: [day(21, 1), day(22, 2)] });
  const refused = page.waitForResponse((res) => res.status() === 400);
  release();
  await refused;
  await expect(page.getByTestId('dup-row-picker')).toBeVisible();
  // Leave without picking; the cached schedule must not survive the refusal.
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await page.getByRole('button', { name: 'Discard changes' }).click();
  await expect(page.getByTestId('schedule-modal-save')).toHaveCount(0);

  await page.getByText('Hamilton Local Chilled').first().click();
  await page.getByRole('tab', { name: 'Route schedule', exact: true }).click();
  const reopened = await openCard(page, 0);
  await expect(reopened.getByLabel('Storage state')).toHaveValue('3');
  await expect(page.getByTestId('dup-row-picker')).toHaveCount(0);
});
