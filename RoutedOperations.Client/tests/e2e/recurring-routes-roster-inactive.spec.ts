import { test, expect, type Page, type Route } from '@playwright/test';

// UC #1168: a removed (soft-deleted, IsActive = false) roster entry must not
// show on the Route Roster tab, in the weekly pattern, the date overrides or
// the 14-day preview. A failed save must say so. The browser runs in NZ time
// (ahead of UTC), where the old preview key was one day early.
//
// The roster mock returns inactive rows whatever the query string, so the
// client filter is tested on its own (the server default is covered by xUnit).

test.use({ timezoneId: 'Pacific/Auckland' });

const NZ = 'Pacific/Auckland';

/** YYYY-MM-DD of NZ "today + n days", the same calendar the browser uses. */
function nzIso(n: number): string {
  const ymd = new Intl.DateTimeFormat('en-CA', { timeZone: NZ, year: 'numeric', month: '2-digit', day: '2-digit' })
    .format(new Date());
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

/** .NET DayOfWeek (Sun = 0) of NZ "today + n days". */
function nzDow(n: number): number {
  const [y, m, d] = nzIso(n).split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

const ROUTE = {
  routeId: 2, name: 'South Run', area: 'Wellington',
  defaultTargetType: 1, defaultTargetId: 50, defaultTargetName: 'Default Dan',
  scheduleId: null, scheduleName: '', scheduleWindow: '', schedules: [],
  active: true, zipcodes: [], bulkPolygons: [],
  rosterEntryCount: 0, bookingCount: 0, mappedStopsCount: 0,
  createdAt: '2026-11-01T00:00:00Z', updatedAt: null, origin: null,
  direction: 1, depotId: null, depotName: '',
};

interface Entry {
  routeRosterId: number; routeId: number; targetType: number; targetId: number;
  targetName: string; rosterDate: string | null; dayOfWeek: number | null;
  isActive: boolean; createdAt: string;
}

function entry(id: number, name: string, opts: { date?: string; dow?: number; active: boolean }): Entry {
  return {
    routeRosterId: id, routeId: 2, targetType: 1, targetId: 100 + id, targetName: name,
    rosterDate: opts.date ? `${opts.date}T00:00:00` : null,
    dayOfWeek: opts.date ? null : opts.dow ?? null,
    isActive: opts.active, createdAt: '2026-12-01T00:00:00',
  };
}

/** Mocks the roster API. `rows` is live: the DELETE handler flips IsActive like the server does. */
async function mockApi(page: Page, rows: Entry[], deleteStatus = 200) {
  await page.route('**/api/**', (r: Route) => r.fulfill({ json: { response: [] } }));
  await page.route('**/api/recurring-routes/assignable-targets', (r: Route) =>
    r.fulfill({ json: { response: { couriers: [], agents: [], nps: [] } } }));
  await page.route('**/api/recurring-routes', (r: Route) => r.fulfill({ json: { response: [ROUTE] } }));
  await page.route(/\/api\/recurring-routes\/2\/roster(\?.*)?$/, (r: Route) => {
    // Same order as GetRosterAsync: active first, then DayOfWeek, then RosterDate.
    const sorted = [...rows].sort((a, b) => Number(b.isActive) - Number(a.isActive));
    return r.fulfill({ json: { response: sorted } });
  });
  await page.route(/\/api\/recurring-routes\/2\/roster\/\d+$/, (r: Route) => {
    if (r.request().method() !== 'DELETE') return r.fallback();
    if (deleteStatus !== 200) return r.fulfill({ status: deleteStatus, json: { error: 'Roster delete failed' } });
    const id = Number(r.request().url().split('/').pop());
    const row = rows.find((x) => x.routeRosterId === id);
    if (row) row.isActive = false;
    return r.fulfill({ json: { response: true } });
  });
}

const previewBadge = (page: Page, i: number) =>
  page.getByTestId('preview-row').nth(i).locator('span').last();

test.describe('Route Roster tab hides removed entries (#1168)', () => {
  test('an inactive date override is not listed and does not mark the preview', async ({ page }) => {
    await mockApi(page, [
      entry(1, 'Gone Gary', { date: nzIso(3), active: false }),
      entry(2, 'Live Lena', { date: nzIso(5), active: true }),
    ]);
    await page.goto('/recurring-routes?tab=roster&route=2');
    await expect(page.getByRole('button', { name: /Remove override for .*Live Lena/ })).toBeVisible({ timeout: 15_000 });
    await expect(page.getByRole('button', { name: /Remove override for .*Gone Gary/ })).toHaveCount(0);
    await expect(page.getByText('Gone Gary')).toHaveCount(0);
    await expect(previewBadge(page, 3)).toHaveText('default');
    await expect(previewBadge(page, 5)).toHaveText('override');
  });

  test('a weekday with only an inactive entry shows Default and the route default', async ({ page }) => {
    const dow = nzDow(1);
    await mockApi(page, [entry(3, 'Old Olly', { dow, active: false })]);
    await page.goto('/recurring-routes?tab=roster&route=2');
    await expect(page.getByTestId('preview-row').first()).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText('Old Olly')).toHaveCount(0);
    await expect(previewBadge(page, 1)).toHaveText('default');
    await expect(page.getByTestId('preview-row').nth(1)).toContainText('Default Dan');
  });

  test('an active weekday entry wins over an inactive one for the same day', async ({ page }) => {
    const dow = nzDow(2);
    await mockApi(page, [
      entry(10, 'New Nina', { dow, active: true }),
      entry(11, 'Old Olly', { dow, active: false }),
    ]);
    await page.goto('/recurring-routes?tab=roster&route=2');
    await expect(page.getByTestId('preview-row').first()).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText('Old Olly')).toHaveCount(0);
    await expect(page.getByTestId('preview-row').nth(2)).toContainText('New Nina');
  });

  test('the preview puts a date override on its own day in a browser ahead of UTC', async ({ page }) => {
    await mockApi(page, [entry(4, 'Ovi Override', { date: nzIso(2), active: true })]);
    await page.goto('/recurring-routes?tab=roster&route=2');
    await expect(page.getByTestId('preview-row').first()).toBeVisible({ timeout: 15_000 });
    await expect(previewBadge(page, 2)).toHaveText('override');
    await expect(previewBadge(page, 3)).toHaveText('default');
  });

  test('removing an override makes it disappear', async ({ page }) => {
    await mockApi(page, [entry(5, 'Bye Bea', { date: nzIso(4), active: true })]);
    await page.goto('/recurring-routes?tab=roster&route=2');
    const remove = page.getByRole('button', { name: /Remove override for .*Bye Bea/ });
    await expect(remove).toBeVisible({ timeout: 15_000 });
    await remove.click();
    await expect(remove).toHaveCount(0);
    await expect(page.getByText('No date overrides yet.')).toBeVisible();
    await expect(previewBadge(page, 4)).toHaveText('default');
  });

  test('a failed remove shows an error toast', async ({ page }) => {
    await mockApi(page, [entry(6, 'Stuck Stu', { date: nzIso(4), active: true })], 500);
    await page.goto('/recurring-routes?tab=roster&route=2');
    const remove = page.getByRole('button', { name: /Remove override for .*Stuck Stu/ });
    await expect(remove).toBeVisible({ timeout: 15_000 });
    await remove.click();
    await expect(page.locator('[data-kind="error"]').filter({ hasText: 'Roster delete failed' })).toBeVisible();
  });
});
