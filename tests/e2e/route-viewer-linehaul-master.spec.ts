import { test, expect, type Page, type Route } from '@playwright/test';
import { mockRouteViewerApis } from './fixtures/routeViewerMocks';
import { json } from './fixtures/willCallMocks';

// Route Viewer > Linehaul, after the /jobs/linehaul 500 fix and George's
// master-job change.
//
// /api/runviewer/jobs/linehaul threw "The required column 'AgentType' was not
// present" on every call, on every tenant, so the expanded run never listed a
// leg, and the run-level Assign (which also loads that list) failed. With the
// endpoint fixed the panel shows today's master job (from master-jobs) above
// the LH legs, and Assign sends the master first, then the legs.
//
// The rows below are the JSON shape BulkJobDto serialises to: the proc's
// Items column arrives as `qty`.

const RUN = {
  id: 7, name: 'Reno to Sacramento', masterJobNumber: 'P7206CRT',
  fromDepot: 'Reno', toDepot: 'MCI Sac', toDepotId: 3, jobs: 2,
  scannedItems: 0, expectedItems: 0, pallet: null, percent: 0, class: null,
  courierId: null, courierName: null, courierCode: null,
  agentId: null, agentName: null, isNpAgent: false,
};
const MASTER = { jobId: 9001, bulkJobId: 0, jobNumber: 'P7206CRT', clientCode: 'CRT', toAddress: 'Depot', qty: 2 };
const LEGS = [
  { jobId: 8001, bulkJobId: 0, jobNumber: 'P7206LH1', clientCode: 'CRT', toAddress: 'MCI Sac', pallet: null, qty: 7, pickedUp: null, scanHistory: '[]' },
  { jobId: 8002, bulkJobId: 0, jobNumber: 'P7206LH2', clientCode: 'CRT', toAddress: 'MCI Sac', pallet: null, qty: 3, pickedUp: null, scanHistory: '[]' },
];

async function setup(page: Page, opts: { masterStatus?: number } = {}) {
  await mockRouteViewerApis(page);
  const assigned: number[][] = [];
  const scanSearches: string[] = [];
  await page.route(/\/api\/runviewer\/runs\/linehaul(\?.*)?$/, (route: Route) => json(route, { response: [RUN] }));
  await page.route(/\/api\/runviewer\/runs\/linehaul\/7\/master-jobs(\?.*)?$/, (route) =>
    opts.masterStatus ? route.fulfill({ status: opts.masterStatus, body: 'boom' }) : json(route, { response: [MASTER] }));
  // Stamped legs: only LH1 carries tucJob.LinehaulRunId; LH2 comes from the listed panel.
  await page.route(/\/api\/runviewer\/runs\/linehaul\/7\/assignable-jobs(\?.*)?$/, (route) => json(route, { response: [9001, 8001] }));
  await page.route(/\/api\/runviewer\/jobs\/linehaul(\?.*)?$/, (route) => json(route, { response: LEGS }));
  await page.route(/\/api\/runviewer\/scans\/detail(\?.*)?$/, (route) => {
    scanSearches.push(new URL(route.request().url()).searchParams.get('scan') ?? '');
    return json(route, { response: [] });
  });
  await page.route(/\/api\/runviewer\/couriers\/search(\?.*)?$/, (route) =>
    json(route, { response: [{ courierId: 31, name: 'Dana Driver', code: 'DD1', fleet: null, activeJobs: 0 }] }));
  await page.route(/\/api\/runviewer\/jobs\/assign$/, (route) => {
    const ids = (route.request().postDataJSON() as { jobIds: number[] }).jobIds;
    assigned.push(ids);
    return json(route, {
      response: { succeeded: ids.length, failed: 0, errors: [], targetType: 'Courier', targetId: 31, displayName: 'Dana Driver' },
    });
  });
  return { assigned, scanSearches };
}

test.describe('Route Viewer Linehaul: master job and legs', () => {
  test('expanded run lists the master above the legs, with item counts, and selects the master', async ({ page }) => {
    const rec = await setup(page);
    await page.goto('/route-viewer/linehaul');

    await page.getByRole('button', { name: 'Expand' }).click();
    const master = page.getByTestId('lh-master-row');
    await expect(master).toContainText('P7206CRT');
    await expect(master).toContainText('Master');
    // Auto-selected on expand: highlighted, and the scan pane is no longer the empty placeholder.
    await expect(master).toHaveAttribute('data-selected', 'true');
    await expect(page.getByText('Select a job to see its scan history.')).toHaveCount(0);
    // Pinned above the legs: the LH1 leg is a later row of the same table.
    await expect(master.locator('xpath=following-sibling::tr').filter({ hasText: 'P7206LH1' })).toHaveCount(1);

    // The outer expanded-panel row contains the whole inner table, so exclude it.
    const leg = page.getByRole('row').filter({ hasText: 'P7206LH1' }).filter({ hasNotText: 'P7206CRT' });
    await expect(leg).toBeVisible();
    // Items column: the proc's Items, sent as qty. It read a non-existent `items` and stayed blank.
    await expect(leg.getByRole('cell', { name: '7', exact: true })).toBeVisible();

    await expect.poll(() => rec.scanSearches).toContain('P7206CRT');
  });

  test('clicking a leg with no bulk row loads its scans by job number', async ({ page }) => {
    const rec = await setup(page);
    await page.goto('/route-viewer/linehaul');

    await page.getByRole('button', { name: 'Expand' }).click();
    await page.getByRole('row').filter({ hasText: 'P7206LH1' }).filter({ hasNotText: 'P7206CRT' }).click();

    await expect.poll(() => rec.scanSearches).toContain('P7206LH1');
  });

  test('master-jobs failing says so and still lists the legs', async ({ page }) => {
    await setup(page, { masterStatus: 500 });
    await page.goto('/route-viewer/linehaul');

    await page.getByRole('button', { name: 'Expand' }).click();
    await expect(page.getByText('Master job could not load.')).toBeVisible();
    await expect(page.getByTestId('lh-master-row')).toHaveCount(0);
    await expect(page.getByRole('cell', { name: 'P7206LH1', exact: true })).toBeVisible();
  });

  test('run Assign sends the master first, then every leg, once each', async ({ page }) => {
    const rec = await setup(page);
    await page.goto('/route-viewer/linehaul');

    await page.getByRole('cell', { name: /^Reno to Sacramento/ }).click({ button: 'right' });
    await page.getByRole('button', { name: 'Assign Courier', exact: true }).click();
    await page.getByPlaceholder('Search couriers...').fill('dana');
    await page.getByRole('button', { name: /Dana Driver/ }).click();
    await page.getByRole('button', { name: 'Assign', exact: true }).click();

    await expect.poll(() => rec.assigned.length).toBe(1);
    expect(rec.assigned[0]).toEqual([9001, 8001, 8002]);
  });
});
