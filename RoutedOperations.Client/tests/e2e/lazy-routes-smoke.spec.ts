import { test, expect } from '@playwright/test';
import { mockRouteViewerApis } from './fixtures/routeViewerMocks';

// Every page is a lazy chunk except the cockpit. This guards the two ways that
// goes wrong: a chunk that throws on first render (the old "Rendered more
// hooks" failure) and a chunk that never loads. Data is empty on purpose; the
// check is that each page mounts without tripping the error boundary.

const PATHS = [
  '/routes',
  '/dashboard',
  '/bulk-import',
  '/quoting',
  '/schedules-new',
  '/driver-scheduling',
  '/polygon-builder',
  '/route-viewer',
  '/route-viewer/scans',
  '/route-viewer/linehaul',
  '/route-viewer/messages',
];

for (const path of PATHS) {
  test(`lazy page mounts without a render error: ${path}`, async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route('**/api/**', (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ response: [] }) }));
    await mockRouteViewerApis(page);

    await page.goto(path);
    await expect(page.getByRole('main')).toBeVisible();
    await expect(page.getByText('Loading page...')).toBeHidden({ timeout: 15_000 });
    await expect(page.getByRole('alert').filter({ hasText: 'hit a problem' })).toHaveCount(0);
    expect(errors.filter((m) => /hooks|chunk|dynamically imported/i.test(m))).toEqual([]);
  });
}

test('navigating from the cockpit into a lazy page and back keeps hooks stable', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.route('**/api/**', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ response: [] }) }));
  await page.goto('/routes');
  await page.evaluate(() => { window.history.pushState({}, '', '/quoting'); window.dispatchEvent(new PopStateEvent('popstate')); });
  await expect(page.getByText('Loading page...')).toBeHidden({ timeout: 15_000 });
  await page.evaluate(() => { window.history.pushState({}, '', '/routes'); window.dispatchEvent(new PopStateEvent('popstate')); });
  expect(errors.filter((m) => /hooks|chunk|dynamically imported/i.test(m))).toEqual([]);
});
