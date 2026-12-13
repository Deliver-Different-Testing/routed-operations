import { test, expect, type Page, type Route } from '@playwright/test';

/**
 * B3 (schedules linehaul / zone groups spec 2026-12-09): searching the Zones
 * grid for "0624" found nothing. NZ postcodes are stored as ints (624) and the
 * grid shows them padded to four digits, so the search compared "0624" with
 * "624". The operator types what the grid shows; every 0624 row must come back
 * together, and 6240 (which contains "624") must not.
 *
 * Every /api/* call is stubbed, so no database is needed.
 */

const json = (route: Route, response: unknown) =>
  route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ response }) });

const row = (id: number, postCode: number, zone: number, name: string) => ({
  id, postCode, zone, depotId: 8, depotName: 'Auckland', postcodeGroupId: null,
  postcodeGroupName: null, fromSiteId: 1, name, fromLatLng: null,
});

async function stubApi(page: Page) {
  await page.route('**/api/**', (r) => json(r, []));
  await page.route('**/api/v2/schedules?**', (r) => json(r, { items: [], total: 0 }));
  await page.route('**/api/schedules/lookups', (r) =>
    json(r, {
      depots: [], speeds: [], couriers: [], clients: [], dropOffLocations: [],
      postcodeGroups: [], linehaulRuns: [], zoneNumbers: [], storageStates: [],
      deliveryStates: [], pickupBoxDiscounts: [],
    }));
  await page.route('**/api/territory/bootstrap', (r) =>
    json(r, {
      countryCode: 'NZ',
      depots: [{ id: 8, name: 'Auckland', active: true }],
      postcodeGroups: [],
      nzPostcodes: [
        row(1, 624, 1, 'Glenfield A'),
        row(2, 624, 2, 'Glenfield B'),
        row(3, 624, 3, 'Glenfield C'),
        row(4, 6240, 1, 'Te Puke'),
        row(5, 1023, 1, 'Epsom'),
      ],
      usZipZones: [], zoneNames: [], zoneGroups: [],
    }));
}

test('typing a leading-zero postcode lists all of its rows together', async ({ page }) => {
  await stubApi(page);
  await page.goto('/schedules');
  await page.getByRole('tab', { name: /^Zones$/ }).click();
  await expect(page.getByText('Epsom')).toBeVisible({ timeout: 15_000 });

  await page.getByPlaceholder('Search postcode...').fill('0624');

  for (const name of ['Glenfield A', 'Glenfield B', 'Glenfield C']) {
    await expect(page.getByText(name, { exact: true })).toBeVisible();
  }
  await expect(page.getByText('Te Puke', { exact: true })).toHaveCount(0);
  await expect(page.getByText('Epsom', { exact: true })).toHaveCount(0);
});
