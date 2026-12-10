import { test, expect, type Page, type Route } from '@playwright/test';

// Roster card (Cheetah CAPS): a roster change now puts the driver on the
// route's jobs from tomorrow, and the server says how many jobs moved
// (jobsUpdated). The dispatcher must see that number, or a "the apply did not
// run, the overnight run will" message, in both roster editors. Every /api/*
// call is intercepted.

const BASE = {
  defaultTargetType: null, defaultTargetId: null, defaultTargetName: '',
  scheduleId: null, scheduleName: '', scheduleWindow: '', schedules: [],
  active: true, zipcodes: [], bulkPolygons: [],
  rosterEntryCount: 1, bookingCount: 0, mappedStopsCount: 0,
  createdAt: '2026-11-01T00:00:00Z', updatedAt: null, origin: null,
  direction: 1, depotId: null, depotName: '',
};
const ROUTES = [{ ...BASE, routeId: 2, name: 'South Run', area: 'Wellington' }];

const inTenDays = (() => {
  const d = new Date();
  d.setDate(d.getDate() + 10);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}T00:00:00`;
})();

const ENTRY = {
  routeRosterId: 77, routeId: 2, targetType: 1, targetId: 6, targetName: '06 Dana Driver',
  isActive: true, createdAt: '2026-12-01T00:00:00Z',
};

async function mockApi(page: Page, entry: object, jobsUpdated: number | null, jobsPending = 0) {
  await page.route('**/api/**', (r: Route) => r.fulfill({ json: { response: [] } }));
  await page.route('**/api/recurring-routes/assignable-targets', (r: Route) =>
    r.fulfill({ json: { response: { couriers: [], agents: [], nps: [] } } }));
  await page.route('**/api/recurring-routes', (r: Route) => r.fulfill({ json: { response: ROUTES } }));
  // Regex, not glob: the Routes tab modal asks for ?includeInactive=true (#1168).
  await page.route(/\/api\/recurring-routes\/2\/roster(\?.*)?$/, (r: Route) => r.fulfill({ json: { response: [entry] } }));
  await page.route('**/api/recurring-routes/2/roster/77', (r: Route) =>
    r.request().method() === 'DELETE'
      ? r.fulfill({ json: { response: 'Deactivated', jobsUpdated, jobsPending } })
      : r.fallback());
}

test('Roster tab: removing a date override reports how many jobs were updated', async ({ page }) => {
  await mockApi(page, { ...ENTRY, rosterDate: inTenDays, dayOfWeek: null }, 3);
  await page.goto('/recurring-routes?tab=roster&route=2');
  await page.getByRole('button', { name: /^Remove override for / }).click({ timeout: 15_000 });
  await expect(page.getByText('Override removed. 3 jobs updated')).toBeVisible();
});

test('Roster tab: when the server could not apply, it says the overnight run will', async ({ page }) => {
  await mockApi(page, { ...ENTRY, rosterDate: inTenDays, dayOfWeek: null }, null);
  await page.goto('/recurring-routes?tab=roster&route=2');
  await page.getByRole('button', { name: /^Remove override for / }).click({ timeout: 15_000 });
  await expect(page.getByText('Override removed. Jobs will update on the overnight run.')).toBeVisible();
});

test('Routes tab roster modal: deactivating an entry reports how many jobs were updated', async ({ page }) => {
  await mockApi(page, { ...ENTRY, rosterDate: null, dayOfWeek: 1 }, 5);
  await page.goto('/recurring-routes');
  await page.getByTitle('Manage roster').click({ timeout: 15_000 });
  await page.getByRole('button', { name: 'Remove', exact: true }).click();
  await page.getByRole('button', { name: 'Deactivate', exact: true }).click();
  await expect(page.getByText('Roster entry deactivated. 5 jobs updated')).toBeVisible();
});

// Fix round 1 (review R3): on a big route the server stops at its time budget
// and leaves the rest for the nightly. The toast must say so, or the dispatcher
// would believe the whole route is already on the new driver.
test('Roster tab: when the server ran out of time, the toast names the jobs left for the overnight run', async ({ page }) => {
  await mockApi(page, { ...ENTRY, rosterDate: inTenDays, dayOfWeek: null }, 12, 30);
  await page.goto('/recurring-routes?tab=roster&route=2');
  await page.getByRole('button', { name: /^Remove override for / }).click({ timeout: 15_000 });
  await expect(page.getByText('Override removed. 12 jobs updated, 30 more will update on the overnight run.')).toBeVisible();
});

// Review R6: pausing a route (or changing its default driver) re-applies the
// roster on the server, which sends back the job count. It used to be dropped.
test('Routes tab: pausing a route reports how many jobs were updated', async ({ page }) => {
  await mockApi(page, { ...ENTRY, rosterDate: null, dayOfWeek: 1 }, 0);
  let putBody: Record<string, unknown> | null = null;
  await page.route('**/api/recurring-routes/2', (r: Route) => {
    if (r.request().method() !== 'PUT') return r.fallback();
    putBody = r.request().postDataJSON();
    return r.fulfill({ json: { response: { ...ROUTES[0], active: false }, jobsUpdated: 4, jobsPending: 0 } });
  });
  await page.goto('/recurring-routes');
  await page.getByRole('button', { name: 'Row actions' }).first().click({ timeout: 15_000 });
  await page.getByRole('menuitem', { name: 'Pause' }).click();
  await expect(page.getByText('Route paused. 4 jobs updated')).toBeVisible();
  expect(putBody).toMatchObject({ active: false });
});
