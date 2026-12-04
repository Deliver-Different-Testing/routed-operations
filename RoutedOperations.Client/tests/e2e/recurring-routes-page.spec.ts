import { test, expect, type Page, type Route } from '@playwright/test';

// Recurring Routes page: open a route by name, search and clear, empty states,
// and the active tab living in the URL. Every /api/* call is intercepted.

const BASE = {
  defaultTargetType: null, defaultTargetId: null, defaultTargetName: '',
  scheduleId: null, scheduleName: '', scheduleWindow: '', schedules: [],
  active: true, zipcodes: [], bulkPolygons: [],
  rosterEntryCount: 0, bookingCount: 0, mappedStopsCount: 0,
  createdAt: '2026-11-01T00:00:00Z', updatedAt: null, origin: null,
  direction: 1, depotId: null, depotName: '',
};
const ROUTES = [
  { ...BASE, routeId: 1, name: 'North Loop', area: 'Auckland' },
  { ...BASE, routeId: 2, name: 'South Run', area: 'Wellington' },
];

async function mockApi(page: Page, routes: unknown[]) {
  await page.route('**/api/**', (r: Route) => r.fulfill({ json: { response: [] } }));
  await page.route('**/api/recurring-routes/assignable-targets', (r: Route) =>
    r.fulfill({ json: { response: { couriers: [], agents: [], nps: [] } } }));
  await page.route('**/api/recurring-routes', (r: Route) => r.fulfill({ json: { response: routes } }));
}

test.describe('Recurring Routes page', () => {
  test('opens the editor from the route name and filters with search', async ({ page }) => {
    await mockApi(page, ROUTES);
    await page.goto('/recurring-routes');
    await expect(page.getByRole('button', { name: 'Edit route North Loop' })).toBeVisible({ timeout: 15_000 });

    await page.getByRole('searchbox', { name: 'Search routes' }).fill('wellington');
    await expect(page.getByText('Showing 1 of 2 routes')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Edit route North Loop' })).toHaveCount(0);

    await page.getByRole('searchbox', { name: 'Search routes' }).fill('zzz');
    await expect(page.getByText('No routes match')).toBeVisible();
    await page.getByRole('button', { name: 'Clear search' }).click();
    await expect(page.getByRole('button', { name: 'Edit route South Run' })).toBeVisible();

    await page.getByRole('button', { name: 'Edit route North Loop' }).click();
    await expect(page.getByPlaceholder('e.g. RNO200')).toBeVisible();
  });

  test('shows a no-routes empty state with an add action', async ({ page }) => {
    await mockApi(page, []);
    await page.goto('/recurring-routes');
    await expect(page.getByText('No routes yet')).toBeVisible({ timeout: 15_000 });
    await page.getByRole('button', { name: 'Add route', exact: true }).click();
    await expect(page.getByPlaceholder('e.g. RNO200')).toBeVisible();
  });

  test('the active tab survives a reload and an unknown tab falls back to Routes', async ({ page }) => {
    await mockApi(page, ROUTES);
    await page.goto('/recurring-routes?tab=linehaul');
    await expect(page.getByRole('searchbox', { name: 'Search linehaul runs' })).toBeVisible({ timeout: 15_000 });
    await page.reload();
    await expect(page.getByRole('searchbox', { name: 'Search linehaul runs' })).toBeVisible();

    await page.goto('/recurring-routes?tab=nope');
    await expect(page.getByRole('searchbox', { name: 'Search routes' })).toBeVisible({ timeout: 15_000 });
  });
});

test('?tab=roster&route=<id> opens the roster with that route selected', async ({ page }) => {
  await mockApi(page, ROUTES);
  await page.goto('/recurring-routes?tab=roster&route=2');
  await expect(page.getByRole('combobox').filter({ hasText: 'South Run' })).toHaveValue('2', { timeout: 15_000 });
  await page.getByRole('combobox').filter({ hasText: 'South Run' }).selectOption('1');
  await expect(page).toHaveURL(/route=1/);
});
