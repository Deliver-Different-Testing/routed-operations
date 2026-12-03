import { test, expect } from '@playwright/test';
import { mockRouteViewerApis } from './fixtures/routeViewerMocks';
import { json } from './fixtures/willCallMocks';

// Print Manager multi-box children. RVW_stpPrintJobChildren returns one row
// per tblBulkJobItems item, and every one of them carries the parent's
// BulkJobID (and tucJob JobID). Only the barcode (JobNumber) differs. The
// child rows must therefore not be keyed on bulkJobId alone, or React sees
// duplicate keys as soon as a parent has 2+ items and can drop or repeat
// rows when the list re-renders.

const PARENT = {
  bulkJobId: 601, jobId: 7601, jobNumber: 'MB601', clientCode: 'BLU', qty: 3,
  bookDate: null, bookTime: null, multiBox: true,
};
const CHILDREN = ['MB601-1', 'MB601-2', 'MB601-3'].map((barcode) => ({
  bulkJobId: 601, jobId: 7601, jobNumber: barcode, clientCode: 'BLU', qty: 1,
  bookDate: null, bookTime: null, multiBox: true,
}));

test('a multi-box parent lists every child item once, with no duplicate React keys', async ({ page }) => {
  const keyErrors: string[] = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error' && msg.text().includes('same key')) keyErrors.push(msg.text());
  });

  await mockRouteViewerApis(page);
  await page.route(/\/api\/runviewer\/jobs\/print-list(\?.*)?$/, (route) => json(route, { response: [PARENT] }));
  await page.route(/\/api\/runviewer\/jobs\/print-children(\?.*)?$/, (route) => json(route, { response: CHILDREN }));

  await page.goto('/route-viewer/print');
  await expect(page.getByRole('cell', { name: 'MB601', exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'Expand multi-box' }).click();
  const childRows = page.locator('tr[data-child-of="601"]');
  await expect(childRows).toHaveCount(3);
  for (const barcode of ['MB601-1', 'MB601-2', 'MB601-3']) {
    await expect(childRows.getByRole('cell', { name: barcode, exact: true })).toHaveCount(1);
  }

  // Collapse and re-open from the cache: still exactly the three items.
  await page.getByRole('button', { name: 'Collapse multi-box' }).click();
  await expect(childRows).toHaveCount(0);
  await page.getByRole('button', { name: 'Expand multi-box' }).click();
  await expect(childRows).toHaveCount(3);

  expect(keyErrors).toEqual([]);
});
