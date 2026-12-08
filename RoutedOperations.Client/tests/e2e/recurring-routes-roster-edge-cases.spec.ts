import { test, expect, type Page, type Route } from '@playwright/test';

// UC #1168 follow-up cases for the roster screens (first two ported from the
// independent review):
// 1. Clearing a weekday that fails on the server shows an error toast (setDow
//    had no try/catch; the operator saw nothing and the row stayed).
// 2. A browser BEHIND UTC (Los Angeles) still puts a date override on its own
//    preview day after the local-date key change (regression guard).
// 3. A failed override add shows an error toast and keeps the date and the
//    target, so the operator can retry without re-entering them.
// 4. The Routes tab roster modal asks the API for inactive rows too, because
//    its "Show inactive" switch needs the history now that the API hides them
//    by default.
//
// The roster mock behaves like GetRosterAsync: inactive rows only when the
// request carries includeInactive=true.

const ROUTE = {
  routeId: 2, name: 'South Run', area: 'Reno',
  defaultTargetType: 1, defaultTargetId: 50, defaultTargetName: 'Default Dan',
  scheduleId: null, scheduleName: '', scheduleWindow: '', schedules: [],
  active: true, zipcodes: [], bulkPolygons: [],
  rosterEntryCount: 2, bookingCount: 0, mappedStopsCount: 0,
  createdAt: '2026-11-01T00:00:00Z', updatedAt: null, origin: null,
  direction: 1, depotId: null, depotName: '',
};

function isoIn(zone: string, n: number): string {
  const ymd = new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' })
    .format(new Date());
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

interface Row {
  routeRosterId: number; routeId: number; targetType: number; targetId: number;
  targetName: string; rosterDate: string | null; dayOfWeek: number | null;
  isActive: boolean; createdAt: string;
}

function row(id: number, name: string, opts: { date?: string; dow?: number; active?: boolean }): Row {
  return {
    routeRosterId: id, routeId: 2, targetType: 1, targetId: 100 + id, targetName: name,
    rosterDate: opts.date ? `${opts.date}T00:00:00` : null,
    dayOfWeek: opts.date ? null : opts.dow ?? null,
    isActive: opts.active ?? true, createdAt: '2026-12-01T00:00:00',
  };
}

interface MockOpts { deleteStatus?: number; addStatus?: number; rosterQueries?: string[] }

async function mockApi(page: Page, rows: Row[], opts: MockOpts = {}) {
  const { deleteStatus = 200, addStatus = 200, rosterQueries } = opts;
  await page.route('**/api/**', (r: Route) => r.fulfill({ json: { response: [] } }));
  await page.route('**/api/recurring-routes/assignable-targets', (r: Route) =>
    r.fulfill({ json: { response: { couriers: [{ id: 101, name: 'Mon Mike', hint: '' }], agents: [], nps: [] } } }));
  await page.route('**/api/recurring-routes', (r: Route) => r.fulfill({ json: { response: [ROUTE] } }));
  await page.route(/\/api\/recurring-routes\/2\/roster(\?.*)?$/, (r: Route) => {
    const url = new URL(r.request().url());
    if (r.request().method() === 'POST') {
      if (addStatus !== 200) return r.fulfill({ status: addStatus, json: { error: 'Roster add failed' } });
      return r.fulfill({ json: { response: row(99, 'Mon Mike', { date: isoIn('UTC', 5) }) } });
    }
    rosterQueries?.push(url.search);
    const withInactive = url.searchParams.get('includeInactive') === 'true';
    return r.fulfill({ json: { response: rows.filter((x) => withInactive || x.isActive) } });
  });
  await page.route(/\/api\/recurring-routes\/2\/roster\/\d+$/, (r: Route) => {
    if (r.request().method() !== 'DELETE') return r.fallback();
    if (deleteStatus !== 200) return r.fulfill({ status: deleteStatus, json: { error: 'Weekday clear failed' } });
    return r.fulfill({ json: { response: 'Deactivated' } });
  });
}

const previewBadge = (page: Page, i: number) =>
  page.getByTestId('preview-row').nth(i).locator('span').last();

test.describe('Route Roster tab edge cases (#1168)', () => {
  test('clearing a weekday that fails shows an error toast', async ({ page }) => {
    await mockApi(page, [row(1, 'Mon Mike', { dow: 1 })], { deleteStatus: 500 });
    await page.goto('/recurring-routes?tab=roster&route=2');
    await page.getByRole('button', { name: 'Edit Mon assignment' }).click({ timeout: 15_000 });
    await page.getByRole('button', { name: 'Clear (use default)' }).click();
    await expect(page.locator('[data-kind="error"]').filter({ hasText: 'Weekday clear failed' })).toBeVisible();
  });

  test('a failed override add shows an error toast and keeps the form', async ({ page }) => {
    await mockApi(page, [], { addStatus: 500 });
    await page.goto('/recurring-routes?tab=roster&route=2');
    const date = page.locator('input[type="date"]');
    await expect(date).toBeVisible({ timeout: 15_000 });
    const day = isoIn('UTC', 5);
    await date.fill(day);
    const picker = page.getByPlaceholder('Search courier...');
    await picker.click();
    await page.getByRole('button', { name: 'Mon Mike' }).click();
    await page.getByRole('button', { name: 'Add Override' }).click();

    await expect(page.locator('[data-kind="error"]').filter({ hasText: 'Roster add failed' })).toBeVisible();
    await expect(date).toHaveValue(day);
    await expect(picker).toHaveValue('Mon Mike');
    await expect(page.getByRole('button', { name: 'Add Override' })).toBeEnabled();
  });

  test.describe('browser behind UTC', () => {
    test.use({ timezoneId: 'America/Los_Angeles' });

    test('a date override lands on its own preview day', async ({ page }) => {
      const zone = 'America/Los_Angeles';
      await mockApi(page, [row(4, 'Lax Lou', { date: isoIn(zone, 2) })]);
      await page.goto('/recurring-routes?tab=roster&route=2');
      await expect(page.getByTestId('preview-row').first()).toBeVisible({ timeout: 15_000 });
      await expect(previewBadge(page, 2)).toHaveText('override');
      await expect(previewBadge(page, 1)).toHaveText('default');
      await expect(previewBadge(page, 3)).toHaveText('default');
    });
  });
});

test.describe('Routes tab roster modal (#1168)', () => {
  test('asks for inactive rows and lists them only with Show inactive on', async ({ page }) => {
    const rosterQueries: string[] = [];
    await mockApi(page, [
      row(1, 'Active Ann', { dow: 1 }),
      row(2, 'Removed Rex', { dow: 2, active: false }),
    ], { rosterQueries });
    await page.goto('/recurring-routes');
    await page.getByTitle('Manage roster').click({ timeout: 15_000 });

    const dialog = page.getByRole('dialog');
    await expect(dialog.getByText('Active Ann')).toBeVisible();
    expect(rosterQueries).toContain('?includeInactive=true');
    await expect(dialog.getByText('Removed Rex')).toHaveCount(0);

    await dialog.getByText('Show inactive').click();
    await expect(dialog.getByText('Removed Rex')).toBeVisible();
    await expect(dialog.getByText('Active Ann')).toBeVisible();
  });
});
