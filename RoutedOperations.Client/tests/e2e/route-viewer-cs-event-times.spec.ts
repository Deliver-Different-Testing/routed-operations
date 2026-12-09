import { test, expect, type Page } from '@playwright/test';
import { mockRouteViewerApis } from './fixtures/routeViewerMocks';
import { applyUserOverride } from './fixtures/npSession';

// UC #1169: Customer Services shows event Created / Closed times as the tenant
// wall clock the server stored (no offset on the wire), whatever zone the
// browser is in. Before the fix the value was read as browser-local and then
// shifted into the tenant zone, so a US tenant user with a browser in NZ saw
// the previous day.

const RUN_DATE = '2026-12-03';

async function mockEvents(page: Page) {
  await page.route(/\/api\/runviewer\/events(\?.*)?$/, (route) => route.fulfill({
    json: {
      response: [{
        bulkEventId: 1, bulkJobId: 7081, clientId: 77, courierId: null, jobNumber: 'P7081',
        courierCode: null, notes: 'Late', internal: true, clientCreated: false, clientFollowup: false,
        createdByName: 'Kenneth', eventDate: RUN_DATE,
        created: '2026-12-03T14:23:00', closedDate: '2026-12-03T14:24:00', closedByName: 'Kenneth',
      }],
    },
  }));
}

test.describe('Customer Services event times (#1169)', () => {
  test.describe('US tenant, browser in NZ', () => {
    test.use({ timezoneId: 'Pacific/Auckland' });

    test('Created and Closed show the stored Pacific wall clock', async ({ page }) => {
      await applyUserOverride(page, { isUsTenant: true, countryCode: 'US', timeZone: 'America/Los_Angeles' });
      await mockRouteViewerApis(page, { runDate: RUN_DATE });
      await mockEvents(page);
      await page.goto(`/route-viewer/cs?runDate=${RUN_DATE}`);
      await expect(page.getByRole('cell', { name: 'P7081', exact: true })).toBeVisible({ timeout: 15_000 });
      await expect(page.getByRole('cell', { name: '12/03/2026, 02:23 PM', exact: true })).toBeVisible();
      await expect(page.getByRole('cell', { name: '12/03/2026, 02:24 PM (Kenneth)', exact: true })).toBeVisible();
    });
  });

  test.describe('NZ tenant, browser in Los Angeles', () => {
    test.use({ timezoneId: 'America/Los_Angeles' });

    test('Created shows the stored NZ wall clock', async ({ page }) => {
      await mockRouteViewerApis(page, { runDate: RUN_DATE });
      await mockEvents(page);
      await page.goto(`/route-viewer/cs?runDate=${RUN_DATE}`);
      await expect(page.getByRole('cell', { name: 'P7081', exact: true })).toBeVisible({ timeout: 15_000 });
      await expect(page.getByRole('cell', { name: '03/12/2026, 14:23', exact: true })).toBeVisible();
    });
  });
});
