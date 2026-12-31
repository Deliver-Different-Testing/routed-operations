import { test, expect, type Page, type Route } from '@playwright/test';

// E2E for Part F: who last changed a zone group, who made and last saved a
// recurring route, and Pause on a final-mile route.
//
// Every /api/* call is stubbed, so this proves what the operator SEES and the
// body the browser SENDS. Whether the server stamps the row is pinned by
// ZoneGroupModifiedAuditTests and RecurringRouteAuditFieldsTests (xUnit).
//
//   Zone groups: a stamped group shows "Changed by <name> on <date>" on its
//   list row and in its drawer; a never-stamped group shows nothing at all
//   (no "not recorded", no created date standing in for it).
//
//   Routes: the editor shows Created + by and Modified + by, and a route
//   nobody has saved since it was made shows the created half only.
//
//   Pause: the PUT carries the route's own direction and depot, so a
//   final-mile route is no longer refused with "Direction must be 1 or 2".

const json = (route: Route, response: unknown, status = 200) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify({ response }) });

// ---------------------------------------------------------------- zone groups
const DEPOTS = [{ id: 1, name: 'Auckland', active: true }];
const groupRow = (id: number, name: string, stamped: boolean) => ({
  id, name, depotId: 1, depotName: 'Auckland', clientId: null, clientCode: null,
  postcodeCount: 3, zoneCount: 1, polygonCount: 0, deliveryScheduleCount: 0, pickupScheduleCount: 0,
  modifiedDate: stamped ? '2026-12-29T21:30:00Z' : null,
  modifiedBy: stamped ? 501 : null,
  modifiedByName: stamped ? 'Ann Operator' : null,
});
const STAMPED = groupRow(10, 'Metro AKL', true);
const NEVER = groupRow(11, 'Rural North', false);

async function stubTerritory(page: Page) {
  await page.route('**/api/schedules', (r) => json(r, []));
  await page.route('**/api/schedules?**', (r) => json(r, []));
  await page.route('**/api/schedules/lookups', (r) => json(r, {
    depots: DEPOTS, speeds: [], couriers: [], clients: [], dropOffLocations: [],
    postcodeGroups: [], linehaulRuns: [], zoneNumbers: [1], storageStates: [], deliveryStates: [], pickupBoxDiscounts: [],
  }));
  await page.route('**/api/bulk-polygons', (r) => json(r, []));
  await page.route('**/api/territory/bootstrap', (r) => json(r, {
    countryCode: 'NZ', depots: DEPOTS, postcodeGroups: [STAMPED, NEVER],
    nzPostcodes: [], usZipZones: [], zoneNames: [], zoneGroups: [],
  }));
  await page.route('**/api/territory/depots', (r) => json(r, DEPOTS));
  await page.route('**/api/territory/zone-names**', (r) => json(r, []));
  await page.route('**/api/territory/postcode-groups/health', (r) => json(r, []));
  for (const g of [STAMPED, NEVER]) {
    await page.route(`**/api/territory/postcode-groups/${g.id}/detail`, (r) =>
      json(r, { group: g, zones: [], schedules: [], polygons: [] }));
  }
}

async function openGroupsTab(page: Page) {
  await page.goto('/schedules');
  await page.getByRole('tab', { name: 'Postcode Groups', exact: true }).click();
  await expect(page.getByText('Metro AKL').first()).toBeVisible();
}

async function openGroup(page: Page, name: string) {
  await page.getByRole('row').filter({ hasText: name }).getByRole('button', { name: 'Row actions' }).click();
  await page.getByRole('menuitem', { name: 'Open' }).click();
}

test.describe('Zone groups: who last changed it', () => {
  test('a stamped group shows the change line on its row; a never-stamped one shows nothing', async ({ page }) => {
    await stubTerritory(page);
    await openGroupsTab(page);
    await expect(page.getByTestId('zone-group-changed-by-10')).toHaveText(/^Changed by Ann Operator on .+/);
    await expect(page.getByTestId('zone-group-changed-by-11')).toHaveCount(0);
    await expect(page.getByText(/not recorded/i)).toHaveCount(0);
  });

  test('the drawer header shows the same line, and nothing for a never-stamped group', async ({ page }) => {
    await stubTerritory(page);
    await openGroupsTab(page);
    await openGroup(page, 'Metro AKL');
    await expect(page.getByTestId('zone-group-changed-by')).toHaveText(/^Changed by Ann Operator on .+/);
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('zone-group-changed-by')).toHaveCount(0);

    await openGroup(page, 'Rural North');
    await expect(page.getByRole('dialog').getByText('Group #11')).toBeVisible();
    await expect(page.getByTestId('zone-group-changed-by')).toHaveCount(0);
  });
});

// --------------------------------------------------------------------- routes
const baseRoute = {
  defaultTargetType: null, defaultTargetId: null, defaultTargetName: '',
  scheduleId: null, scheduleName: '', scheduleWindow: '', schedules: [],
  active: true, zipcodes: [], bulkPolygons: [],
  rosterEntryCount: 0, bookingCount: 0, mappedStopsCount: 0,
};
const ROUTES = [
  {
    ...baseRoute, routeId: 1, name: 'Auckland CBD Collect', area: 'Auckland central',
    createdAt: '2026-12-01T20:00:00Z', createdBy: 'kerran@urgent.co.nz',
    updatedAt: '2026-12-29T21:30:00Z', updatedBy: 'steve@urgent.co.nz',
    direction: 1, depotId: null, depotName: '', origin: null,
  },
  {
    ...baseRoute, routeId: 15, name: 'Burbank to Lab', area: 'Final Mile to Neo Lab',
    createdAt: '2026-12-02T20:00:00Z', createdBy: 'kerran@urgent.co.nz',
    updatedAt: null, updatedBy: null,
    direction: 2, depotId: 38, depotName: 'Burbank', origin: null,
  },
];

async function stubRoutes(page: Page) {
  const puts: { url: string; body: Record<string, unknown> }[] = [];
  // Reverse registration order wins, so least specific first (see
  // route-direction.spec.ts for why the single-segment glob goes early).
  await page.route('**/api/**', (r) => r.fulfill({ json: { response: [] } }));
  await page.route('**/api/recurring-routes/*', (r) => {
    const req = r.request();
    if (req.method() === 'PUT') {
      const body = JSON.parse(req.postData() ?? '{}');
      puts.push({ url: req.url(), body });
      return r.fulfill({ json: { response: { ...ROUTES[1], ...body } } });
    }
    return r.fulfill({ json: { response: [] } });
  });
  await page.route('**/api/recurring-routes/zipcodes/**', (r) => r.fulfill({ json: { response: [] } }));
  await page.route('**/api/recurring-routes/assignable-targets', (r) =>
    r.fulfill({ json: { response: { couriers: [], agents: [], nps: [] } } }));
  await page.route('**/api/recurring-routes/schedules/lookup', (r) => r.fulfill({ json: { response: [] } }));
  await page.route('**/api/address/regions', (r) => r.fulfill({ json: { regions: [
    { id: 38, name: 'Burbank', fromCompany: null, fromAddress: null, fromCity: null, fromState: null, fromZipCode: null },
  ] } }));
  await page.route('**/api/recurring-routes', (r) => r.fulfill({ json: { response: ROUTES } }));
  return puts;
}

async function openRoutesTab(page: Page) {
  await page.goto('/recurring-routes');
  const routesTab = page.getByRole('tab', { name: /^Routes$/ });
  if (await routesTab.count()) await routesTab.first().click();
  await expect(page.getByText('Auckland CBD Collect')).toBeVisible({ timeout: 15_000 });
}

test.describe('Recurring routes: history and Pause', () => {
  test('the editor shows who made the route and who last saved it', async ({ page }) => {
    await stubRoutes(page);
    await openRoutesTab(page);
    await page.getByText('Auckland CBD Collect').click();
    const line = page.getByTestId('route-audit-line');
    await expect(line).toContainText(/Created .+ by kerran@urgent\.co\.nz/);
    await expect(line).toContainText(/Modified .+ by steve@urgent\.co\.nz/);
  });

  test('a route never saved since it was made shows the created half only', async ({ page }) => {
    await stubRoutes(page);
    await openRoutesTab(page);
    await page.getByText('Burbank to Lab').click();
    const line = page.getByTestId('route-audit-line');
    await expect(line).toContainText(/Created .+ by kerran@urgent\.co\.nz/);
    await expect(line).not.toContainText(/Modified|not recorded/i);
  });

  test('Pause on a final-mile route sends its direction and depot, changing only active', async ({ page }) => {
    const puts = await stubRoutes(page);
    await openRoutesTab(page);
    await page.getByRole('row').filter({ hasText: 'Burbank to Lab' }).getByRole('button', { name: 'Row actions' }).click();
    await page.getByRole('menuitem', { name: 'Pause' }).click();
    await expect.poll(() => puts.length).toBe(1);
    expect(puts[0].url).toMatch(/\/api\/recurring-routes\/15$/);
    expect(puts[0].body).toMatchObject({ active: false, direction: 2, depotId: 38, origin: null, name: 'Burbank to Lab' });
    await expect(page.getByText(/Direction must be/)).toHaveCount(0);
  });
});
