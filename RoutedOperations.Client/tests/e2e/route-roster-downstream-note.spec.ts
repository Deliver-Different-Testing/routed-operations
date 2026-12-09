import { test, expect, type Page, type Route } from '@playwright/test';

// M8 (2026-12-09): rostered Agents and Network Partners now reach the jobs
// (UTL_stpRouteRoster_ApplyToJobs + the nightly prebook), and a job assigned
// by hand is kept (Steve D1). The Roster tab's "How this is used downstream"
// note is what a dispatcher reads to know what the roster will do to the
// jobs, so it must cover partners, say hand-assigned jobs are kept, and not
// promise status 105 on a future job: D3F stamps a future job with the
// partner only and the nightly sets 105 on the job's own day. Every /api/*
// call is intercepted.

const ROUTE = {
  routeId: 2, name: 'South Run', area: 'Wellington',
  defaultTargetType: null, defaultTargetId: null, defaultTargetName: '',
  scheduleId: null, scheduleName: '', scheduleWindow: '', schedules: [],
  active: true, zipcodes: [], bulkPolygons: [],
  rosterEntryCount: 1, bookingCount: 0, mappedStopsCount: 0,
  createdAt: '2026-11-01T00:00:00Z', updatedAt: null, origin: null,
  direction: 1, depotId: null, depotName: '',
};

const PARTNER_ENTRY = {
  routeRosterId: 77, routeId: 2, targetType: 3, targetId: 77, targetName: 'Coastal Medical Couriers',
  isActive: true, createdAt: '2026-12-01T00:00:00Z', rosterDate: null, dayOfWeek: 1,
};

async function mockApi(page: Page) {
  await page.route('**/api/**', (r: Route) => r.fulfill({ json: { response: [] } }));
  await page.route('**/api/recurring-routes/assignable-targets', (r: Route) =>
    r.fulfill({ json: { response: { couriers: [], agents: [], nps: [] } } }));
  await page.route('**/api/recurring-routes', (r: Route) => r.fulfill({ json: { response: [ROUTE] } }));
  await page.route(/\/api\/recurring-routes\/2\/roster(\?.*)?$/, (r: Route) => r.fulfill({ json: { response: [PARTNER_ENTRY] } }));
}

test('Roster tab: the downstream note covers partners, sets 105 on the day and keeps hand-assigned jobs', async ({ page }) => {
  await mockApi(page);
  await page.goto('/recurring-routes?tab=roster&route=2');
  const note = page.getByTestId('roster-downstream-note');
  await expect(note).toBeVisible({ timeout: 15_000 });
  await expect(note).not.toContainText('not yet materialised');
  await expect(note).toContainText('Network Partner');
  await expect(note).toContainText('status 105 (Ground Agent Assigned) is set on the job\'s own day');
  await expect(note).not.toContainText('with no courier and status 105');
  await expect(note).toContainText('assigned by hand');
});
