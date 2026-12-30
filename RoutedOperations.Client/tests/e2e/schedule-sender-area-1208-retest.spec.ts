import { test, expect, type Page, type Route } from '@playwright/test';

/**
 * UC #1208 retest (E1-E6). With no Collection leg, PickupPostcodeGroupId still
 * limits which senders are offered the schedule (E1: kept, booking unchanged),
 * but until now the only editor was a "Collection zone group" field under
 * Advanced, so the Route tab named a group nobody could see being set, and
 * remaking or moving the Depot leg carried the old depot's group across.
 * The origin Depot card now owns it as "Sender area".
 *
 * Every /api/* call is stubbed, so no database is needed.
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
  linehaulRuns: [], zoneNumbers: [1, 2], storageStates: [{ id: 2, label: 'Chilled' }, { id: 3, label: 'Frozen' }],
  deliveryStates: [], pickupBoxDiscounts: [],
};

// The #1139 shape: depot origin Hamilton, BookPickup off, sender area 54,
// delivery on group 28 in Hamilton.
const DETAIL = {
  scheduleId: 1139, name: 'Hamilton Local Chilled', legacyClientId: null, legacyClientCode: null,
  regionId: 4, regionName: 'Hamilton', pickupDepotId: 4, pickupDepotName: 'Hamilton',
  originType: 'depot', originRegionId: null, originRegionName: null,
  speedId: 51, speedName: 'Hamilton Chilled', parentSpeedId: null, parentSpeedName: null,
  postcodeGroupId: 28, postcodeGroupName: 'HAM Chilled Zones',
  pickupPostcodeGroupId: 54, pickupPostcodeGroupName: 'STD regional z1&2',
  pickupRatingSpeed: null, autoBook: true, bookPickup: false,
  applyPickupCutoff: false, pickupCutoff: null, storageState: 2, deliveryState: null,
  pickupBoxDiscount: null, dropOffLocationId: null, dropOffLocationName: null,
  description: 'x',
  dayWindows: [{ id: 1, dayOfWeek: 1, startTime: '09:00', endTime: '17:00', cutoffHours: 2 }],
  zones: [{ id: 1, scheduleId: 1139, zone: 1, active: true }], pickupZones: [], linehauls: [],
  clientIds: [], clientCodes: [], postcodeIds: [], polygonIds: [], clientLinkedUtcs: [], clientNames: [],
  displayName: null, displayDescription: null, isActive: true, isDefault: true,
};

const ROW = {
  scheduleId: 1139, name: 'Hamilton Local Chilled', legacyClientId: null, legacyClientCode: null,
  regionId: 4, regionName: 'Hamilton', speedId: 51, speedName: 'Hamilton Chilled', activeDays: [1],
  activeZonesCount: 1, clientCount: 0, postcodeCount: 0, polygonCount: 0, autoBook: true,
  hasActiveLinehaul: false, linkedClientCodes: [], baseScheduleId: null,
};

let saved: any[] = [];

async function stub(page: Page, detail: Record<string, unknown> = DETAIL) {
  saved = [];
  await page.route('**/api/v2/schedules?**', (r) => json(r, { rows: [ROW], total: 1, page: 0, pageSize: 0 }));
  await page.route('**/api/v2/schedules/*/overrides', (r) => json(r, []));
  await page.route('**/api/v2/schedules/*/clients', (r) => json(r, []));
  await page.route('**/api/v2/schedule-bundles', (r) => json(r, []));
  await page.route('**/api/recurring-routes', (r) => json(r, []));
  await page.route('**/api/recurring-linehaul-runs', (r) => json(r, []));
  await page.route('**/api/schedules/clients*', (r) => json(r, []));
  await page.route('**/api/schedules/lookups', (r) => json(r, LOOKUPS));
  await page.route('**/api/v2/schedules', async (r) => {
    if (r.request().method() === 'POST') {
      saved.push(r.request().postDataJSON());
      return json(r, { scheduleId: 5555, name: 'x' });
    }
    return r.fallback();
  });
  await page.route('**/api/v2/schedules/*', async (r) => {
    if (r.request().method() !== 'GET') {
      saved.push(r.request().postDataJSON());
      return json(r, { ...detail, scheduleId: 1139 });
    }
    return json(r, detail);
  });
}

async function openRoute(page: Page, detail?: Record<string, unknown>) {
  await stub(page, detail);
  await page.goto('/schedules-new');
  await page.getByText('Hamilton Local Chilled').first().click();
  await page.getByRole('tab', { name: 'Route schedule', exact: true }).click();
}

/** Opens leg card i if it is shut. */
async function openCard(page: Page, i: number) {
  const card = page.locator(`[data-leg-card="${i}"]`);
  if (await card.locator('select').count() === 0) await card.locator('button').first().click();
  return card;
}

const senderArea = (page: Page) => page.getByTestId('sender-area-select');
const optionLabels = (page: Page) => senderArea(page).locator('option').allInnerTexts();

async function save(page: Page) {
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect.poll(() => saved.length).toBeGreaterThan(0);
  return saved.at(-1);
}

test.describe('UC #1208 retest: Sender area on the origin Depot card', () => {
  test('E2 depot origin: the card edits the sender area from that depot\'s groups, with the hint', async ({ page }) => {
    await openRoute(page);
    await openCard(page, 0);
    await expect(senderArea(page)).toHaveValue('54');
    expect(await optionLabels(page)).toEqual(['Default zone group', 'HAM Chilled Zones', 'STD regional z1&2']);
    await expect(page.getByText('Only senders in this area are offered this schedule; no collection is booked.')).toBeVisible();
    await senderArea(page).selectOption('28');
    expect((await save(page)).pickupPostcodeGroupId).toBe(28);
  });

  test('E2 the "Default zone group" option saves null', async ({ page }) => {
    await openRoute(page);
    await openCard(page, 0);
    await senderArea(page).selectOption('');
    expect((await save(page)).pickupPostcodeGroupId).toBeNull();
  });

  test('E2 direct origin: the same control, bound to the delivery depot\'s groups', async ({ page }) => {
    await openRoute(page, { ...DETAIL, originType: 'direct', pickupDepotId: null, pickupDepotName: null, pickupPostcodeGroupId: 28 });
    await openCard(page, 0);
    await expect(senderArea(page)).toHaveValue('28');
    expect(await optionLabels(page)).toEqual(['Default zone group', 'HAM Chilled Zones', 'STD regional z1&2']);
    await expect(page.getByText('Only senders in this area are offered this schedule; no collection is booked.')).toBeVisible();
  });

  test('E2 client origin: no sender area on the card, the stored value is sent back unchanged', async ({ page }) => {
    await openRoute(page, { ...DETAIL, originType: 'client', pickupDepotId: null, pickupDepotName: null, originRegionId: 4, originRegionName: 'Hamilton' });
    await openCard(page, 0);
    await expect(page.locator('[data-leg-card="0"]').getByLabel('Origin region')).toBeVisible();
    await expect(senderArea(page)).toHaveCount(0);
    await page.locator('[data-leg-card="0"]').getByLabel('Storage state').selectOption('3');
    expect((await save(page)).pickupPostcodeGroupId).toBe(54);
  });

  test('E5 R2: removing the Depot leg and adding it back clears the sender area', async ({ page }) => {
    await openRoute(page);
    await page.getByRole('button', { name: 'Remove', exact: true }).first().click();
    await page.getByRole('button', { name: /^\W*depot$/i }).click();
    await page.locator('[data-leg-card="0"] select').first().selectOption('4');
    await expect(page.getByText('From Hamilton (lane origin, no collection booked)', { exact: true })).toBeVisible();
    await expect(senderArea(page)).toHaveValue('');
    expect((await save(page)).pickupPostcodeGroupId).toBeNull();
  });

  test('E5 R3: moving the Depot leg to another depot does not send the old depot\'s group', async ({ page }) => {
    await openRoute(page);
    await openCard(page, 0);
    await page.locator('[data-leg-card="0"] select').first().selectOption('8');
    await expect(senderArea(page)).toHaveValue('');
    expect(await optionLabels(page)).toEqual(['Default zone group', 'Auckland AH Zones']);
    const body = await save(page);
    expect(body.pickupDepotId).toBe(8);
    expect(body.pickupPostcodeGroupId).toBeNull();
  });

  test('E5 saving without touching the sender area keeps the stored group', async ({ page }) => {
    await openRoute(page);
    await openCard(page, 0);
    await page.locator('[data-leg-card="0"]').getByLabel('Storage state').selectOption('3');
    const body = await save(page);
    expect(body.pickupPostcodeGroupId).toBe(54);
    expect(body.bookPickup).toBe(false);
  });

  test('E5 with a Collection leg the Collection card owns the group and the Depot card has no sender area', async ({ page }) => {
    await openRoute(page);
    await page.getByRole('button', { name: /^\W*collection$/i }).click();
    const collection = page.locator('[data-leg-card]').filter({ hasText: 'COLLECTION' });
    await collection.getByLabel('Collection zone group').selectOption('28');
    await openCard(page, 0);
    await expect(senderArea(page)).toHaveCount(0);
    const body = await save(page);
    expect(body.pickupPostcodeGroupId).toBe(28);
    expect(body.bookPickup).toBe(true);
  });

  test('E5 a Collection leg added then removed leaves the sender area as it was', async ({ page }) => {
    await openRoute(page);
    await page.getByRole('button', { name: /^\W*collection$/i }).click();
    const collection = page.locator('[data-leg-card]').filter({ hasText: 'COLLECTION' });
    await collection.getByLabel('Collection zone group').selectOption('28');
    await collection.getByRole('button', { name: 'Remove', exact: true }).click();
    await openCard(page, 0);
    await expect(senderArea(page)).toHaveValue('54');
    await page.locator('[data-leg-card="0"]').getByLabel('Storage state').selectOption('3');
    const body = await save(page);
    expect(body.pickupPostcodeGroupId).toBe(54);
    expect(body.bookPickup).toBe(false);
  });

  test('E4 Advanced has no duplicate "Collection zone group" when the Depot card covers it', async ({ page }) => {
    await openRoute(page);
    // Spec C: Advanced lives on More settings.
    await page.getByRole('tab', { name: 'More settings', exact: true }).click();
    await page.getByRole('button', { name: /^Advanced/ }).click();
    await expect(page.getByLabel('Collection zone group')).toHaveCount(0);
  });

  test('E4 client origin keeps the Advanced editor, since it is the only one', async ({ page }) => {
    await openRoute(page, { ...DETAIL, originType: 'client', pickupDepotId: null, pickupDepotName: null, originRegionId: 4, originRegionName: 'Hamilton' });
    // Spec C: Advanced lives on More settings.
    await page.getByRole('tab', { name: 'More settings', exact: true }).click();
    await page.getByRole('button', { name: /^Advanced/ }).click();
    await expect(page.getByLabel('Collection zone group')).toHaveValue('54');
  });

  test('E6 New schedule: the Depot card sets the sender area and a depot change clears it', async ({ page }) => {
    await stub(page);
    await page.goto('/schedules-new');
    await page.getByRole('button', { name: '+ New Schedule' }).click();
    await page.getByPlaceholder('AKL > CHCH Pre 10am Medical').fill('Sender area test');
    await page.getByRole('button', { name: /^\W*depot$/i }).click();
    await page.locator('[data-leg-card="0"] select').first().selectOption('8');
    await senderArea(page).selectOption('62');
    await page.locator('[data-leg-card="0"] select').first().selectOption('4');
    await expect(senderArea(page)).toHaveValue('');
    await senderArea(page).selectOption('54');
    await expect(page.getByText('Only senders in this area are offered this schedule; no collection is booked.')).toBeVisible();
    await page.getByRole('button', { name: /^\W*delivery$/i }).click();
    await page.locator('[data-leg-card]').filter({ hasText: 'DELIVERY' }).locator('select').first().selectOption('4');
    await page.getByRole('button', { name: /^Advanced/ }).click();
    await expect(page.getByLabel('Collection zone group')).toHaveCount(0);
    await page.getByRole('button', { name: 'Create schedule' }).click();
    await expect.poll(() => saved.length).toBeGreaterThan(0);
    expect(saved.at(-1)).toMatchObject({ pickupDepotId: 4, pickupPostcodeGroupId: 54, bookPickup: false });
  });
});
