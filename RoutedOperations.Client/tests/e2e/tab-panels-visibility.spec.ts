import { test, expect, type Page, type Route } from '@playwright/test';

/**
 * M1 (schedules linehaul / zone groups spec 2026-12-09): a visited tab or
 * sub-view stays mounted and used to be hidden with a 'hidden' CSS class.
 * There is no .hidden rule since Tailwind went (styles/base.css only styles
 * the [hidden] attribute), so every visited panel stayed on screen and they
 * stacked. Vitest only proves the attribute is set; this runs the real CSS.
 *
 * Every /api/* call is stubbed, so no database is needed.
 */

const json = (route: Route, response: unknown) =>
  route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ response }) });

const GROUP = {
  id: 90, name: 'Test and Staging', depotId: 8, depotName: 'Auckland',
  clientId: null, clientCode: null, postcodeCount: 0, zoneCount: 0,
  polygonCount: 0, deliveryScheduleCount: 0, pickupScheduleCount: 0,
};

async function stubApi(page: Page) {
  await page.route('**/api/**', (r) => json(r, []));
  await page.route('**/api/v2/schedules?**', (r) => json(r, { items: [], total: 0 }));
  await page.route('**/api/recurring-routes/assignable-targets', (r) =>
    json(r, { couriers: [], agents: [], nps: [] }));
  await page.route('**/api/schedules/lookups', (r) =>
    json(r, {
      depots: [], speeds: [], couriers: [], clients: [], dropOffLocations: [],
      postcodeGroups: [], linehaulRuns: [], zoneNumbers: [], storageStates: [],
      deliveryStates: [], pickupBoxDiscounts: [],
    }));
  // Coming back to Postcode Groups reloads the group list (UC 1207).
  await page.route('**/api/territory/postcode-groups', (r) => json(r, [GROUP]));
  await page.route('**/api/territory/bootstrap', (r) =>
    json(r, {
      countryCode: 'NZ',
      depots: [{ id: 8, name: 'Auckland', active: true }],
      postcodeGroups: [GROUP],
      nzPostcodes: [], usZipZones: [], zoneNames: [], zoneGroups: [],
    }));
}

test.describe('M1 - only the selected tab or sub-view is on screen', () => {
  test('Schedules NEW > Zone groups: sub-views switch instead of stacking', async ({ page }) => {
    await stubApi(page);
    await page.goto('/schedules-new?tab=zonegroups');

    const group = page.getByText('Test and Staging').first();
    await expect(group).toBeVisible({ timeout: 15_000 });

    await page.getByRole('radio', { name: /^Postcodes$/ }).check({ force: true });
    const addPostcode = page.getByRole('button', { name: /^\+ Add Postcode$/ });
    await expect(addPostcode).toBeVisible();
    await expect(group).toBeHidden();

    // Back to Postcode Groups (the Depots sub-view went in spec 2026-12-09 B2).
    await page.getByRole('radio', { name: /^Postcode Groups$/ }).check({ force: true });
    await expect(addPostcode).toBeHidden();
    await expect(group).toBeVisible();
    // Hidden, not unmounted: the visited sub-views stay in the DOM.
    await expect(page.getByRole('button', { name: /^\+ Add Postcode$/, includeHidden: true })).toHaveCount(1);

    await page.getByRole('radio', { name: /^Postcodes$/ }).check({ force: true });
    await expect(addPostcode).toBeVisible();
  });

  test('Schedules: tabs switch instead of stacking', async ({ page }) => {
    await stubApi(page);
    await page.goto('/schedules');
    await page.getByRole('tab', { name: /^Zones$/ }).click();
    const addPostcode = page.getByRole('button', { name: /^\+ Add Postcode$/ });
    await expect(addPostcode).toBeVisible({ timeout: 15_000 });

    await page.getByRole('tab', { name: /^Schedules$/ }).click();
    await expect(addPostcode).toBeHidden();
    await expect(page.getByRole('button', { name: /^\+ Add Postcode$/, includeHidden: true })).toHaveCount(1);
  });

  test('Recurring Routes: tabs switch instead of stacking', async ({ page }) => {
    await stubApi(page);
    await page.goto('/recurring-routes');
    const searchRoutes = page.getByRole('searchbox', { name: 'Search routes' });
    const searchRuns = page.getByRole('searchbox', { name: 'Search linehaul runs' });

    await page.getByRole('tab', { name: /^Linehaul$/ }).click();
    await expect(searchRuns).toBeVisible({ timeout: 15_000 });
    await expect(searchRoutes).toBeHidden();

    await page.getByRole('tab', { name: /^Routes$/ }).click();
    await expect(searchRoutes).toBeVisible();
    await expect(searchRuns).toBeHidden();
    await expect(page.getByRole('searchbox', { name: 'Search linehaul runs', includeHidden: true })).toHaveCount(1);
  });
});
