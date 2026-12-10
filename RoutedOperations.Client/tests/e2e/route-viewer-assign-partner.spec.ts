import { test, expect, type Page } from '@playwright/test';
import { RUN_DATE, job, json, mockWillCall, postsTo, routeRun, seedFilters } from './fixtures/willCallMocks';

// M8 (rostered partners, 2026-12-09). Route Viewer's Agent / Network Partner
// assign now runs dbo.UTL_stpJob_AssignAgent per job, and the proc refuses a
// job that is picked up, done or void, or a partner that is inactive. The
// server lists those jobs in `rejected` (RouteViewerAssignmentService.cs
// AssignJobsToAgentAsync).
//
// Before the fix (AssignRouteDialog.tsx at HEAD): only the Courier bucket
// read `rejected`; an Agent / NP assign always said "Assigned X as network
// partner to run (N jobs)", so a refused job looked handed to the partner
// and the dispatcher had no way to see it was not.

const RUN = routeRun(-15, 'Burbank to Lab', { jobs: 3 });
const JOBS = [
  job(20857, 'E896WILLDEL', -15, 'Burbank to Lab'),
  job(20866, 'E897WILLDEL', -15, 'Burbank to Lab'),
  job(20871, 'E898WILLDEL', -15, 'Burbank to Lab'),
];
const PARTNER = { id: 77, name: 'Coastal Medical Couriers', hint: null };

async function setup(page: Page, assignResponse: object) {
  await seedFilters(page, {});
  const rec = await mockWillCall(page, { runs: [RUN], jobsByRun: { [-15]: JOBS } });
  await page.route(/\/api\/runviewer\/jobs\/-?\d+\/assignable-targets\/agents(\?.*)?$/, (route) =>
    json(route, { response: [PARTNER] }));
  await page.route(/\/api\/runviewer\/jobs\/assign$/, (route) => json(route, { response: assignResponse }));
  return rec;
}

async function assignRunToPartner(page: Page) {
  await page.goto(`/route-viewer?runDate=${RUN_DATE}`);
  await page.getByRole('cell', { name: 'Burbank to Lab', exact: true }).click();
  await expect(page.getByText('E898WILLDEL')).toBeVisible();
  await page.getByRole('cell', { name: 'Burbank to Lab', exact: true }).click({ button: 'right' });
  await page.getByRole('button', { name: 'Assign Route', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Assign route' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('radio', { name: 'Network Partner' }).check();
  await dialog.getByPlaceholder('Search network partners...').fill('coastal');
  await dialog.getByRole('button', { name: /Coastal Medical Couriers/ }).click();
  await dialog.getByRole('button', { name: 'Assign', exact: true }).click();
}

const base = {
  failed: 0, errors: [], targetType: 'NetworkPartner', targetId: PARTNER.id, displayName: null,
  moved: 0, fromCourierCodes: [], targetCode: null, failedJobs: [],
};

test.describe('Route Viewer partner assign says which jobs the partner did not get (M8)', () => {
  test('a picked-up job is named as skipped, the rest as assigned to the partner', async ({ page }) => {
    const rec = await setup(page, {
      ...base,
      succeeded: 2,
      rejected: [{ jobId: 20866, jobNumber: 'E897WILLDEL', reason: 'Job is already picked up.' }],
    });
    await assignRunToPartner(page);

    await expect.poll(() => postsTo(rec, '/api/runviewer/jobs/assign').length).toBe(1);
    expect(postsTo(rec, '/api/runviewer/jobs/assign')[0]).toMatchObject({ targetType: 'NetworkPartner', targetId: PARTNER.id });
    await expect(page.getByText(
      'Assigned 2 jobs to Coastal Medical Couriers. Skipped 1 job: E897WILLDEL (Job is already picked up).',
    )).toBeVisible();
  });

  test('an inactive partner: every job is named as skipped, nothing claims to be assigned', async ({ page }) => {
    await setup(page, {
      ...base,
      succeeded: 0,
      rejected: JOBS.map((j) => ({ jobId: j.jobId, jobNumber: j.jobNumber, reason: 'Coastal Medical Couriers is inactive.' })),
    });
    await assignRunToPartner(page);

    await expect(page.getByText(/Skipped 3 jobs: E896WILLDEL \(Coastal Medical Couriers is inactive\)/)).toBeVisible();
    await expect(page.getByText(/Assigned Coastal Medical Couriers as network partner/)).toHaveCount(0);
    // Nothing was assigned, so the toast is a warning, not a success: the
    // dispatcher must not read it as done (ROSPEC F6).
    await expect(page.locator('[data-kind="warning"]').filter({ hasText: 'Skipped 3 jobs' })).toBeVisible();
  });

  // Same rule from the job context menu (RvJobContextMenu passes the
  // dialog's kind through, `kind ?? 'success'`): before ROSPEC F6 this
  // caller showed an all-skipped assign as a green success.
  test('job menu: an all-skipped partner assign is a warning, not a success', async ({ page }) => {
    await page.setViewportSize({ width: 1600, height: 1400 });
    await setup(page, {
      ...base,
      succeeded: 0,
      rejected: [{ jobId: 20866, jobNumber: 'E897WILLDEL', reason: 'Job is already picked up.' }],
    });
    await page.goto(`/route-viewer?runDate=${RUN_DATE}`);
    await page.getByRole('cell', { name: 'Burbank to Lab', exact: true }).click();
    await page.getByRole('cell', { name: 'E897WILLDEL', exact: true }).click();
    await page.getByRole('cell', { name: 'E897WILLDEL', exact: true }).click({ button: 'right' });
    await page.getByRole('button', { name: 'Transfer Courier', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Assign route' });
    await expect(dialog).toBeVisible();
    await dialog.getByRole('radio', { name: 'Network Partner' }).check();
    await dialog.getByPlaceholder('Search network partners...').fill('coastal');
    await dialog.getByRole('button', { name: /Coastal Medical Couriers/ }).click();
    await dialog.getByRole('button', { name: 'Assign', exact: true }).click();

    const toast = page.locator('[data-kind]').filter({ hasText: 'Skipped 1 job: E897WILLDEL' });
    await expect(toast).toBeVisible();
    await expect(toast).toHaveAttribute('data-kind', 'warning');
  });

  test('control: a clean partner assign keeps its old wording', async ({ page }) => {
    await setup(page, { ...base, succeeded: 3, rejected: [] });
    await assignRunToPartner(page);

    await expect(page.getByText('Assigned Coastal Medical Couriers as network partner to run #-15 (3 jobs).')).toBeVisible();
  });
});
