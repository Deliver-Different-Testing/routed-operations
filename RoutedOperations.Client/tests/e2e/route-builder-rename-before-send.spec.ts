import { test, expect, type Page, type Route } from '@playwright/test';
import { mockEverything } from './fixtures/npSession';

// UC #1101. Send to Live hands UTL_stpJob_InsertFromRunBuilder the run NAME
// only, and the SP keeps a locked run's jobs on that run only while the name
// matches tblBulkRun.Name. So a rename must be confirmed and saved before any
// dispatch, and Send to Live must never go out carrying the old name.
//
// SCOPE. Every /api call is intercepted: these tests pin the order and the
// bodies of the PUT (rename) and POST /runs/dispatch, not the SP.

const env = { messageId: 'x', success: true, messages: [] };
const json = (r: Route, data: unknown) =>
  r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(data) });

const runJob = (id: number) => ({
  bulkJobId: id, builderIndex: 0, jobNumber: `J-${id}`, isStart: false, isEnd: false, clientCode: 'EXMPL',
  deliveryDate: '2031-01-01', bookTime: '09:00:00', toAddress: `${id} Sample Street`, toSuburb: 'Otahuhu',
  toPostCode: 1062, courierName: null, speedName: 'Standard', deliveryLatitude: null, amount: 0,
});

const lockedRun = (name: string) => ({
  id: 10, name, mins: 0, kms: 0, courierId: null, courierName: null, status: 1, revenue: null, payout: null,
  courierPercentage: null, googleRouteResponse: null, despatchDateTime: '2031-01-01', noReroute: false,
  routingMode: 0, finishAtBulkJobId: null, isVoidRun: false, fleet: null, jobs: [runJob(1)],
});

type Call = { method: string; url: string; body: unknown };

async function mockCockpit(page: Page) {
  await mockEverything(page);
  await page.route(/\/api\/regions(\?.*)?$/, (r) => json(r, []));
  await page.route(/\/api\/speeds(\?.*)?$/, (r) => json(r, []));
  await page.route(/\/api\/fleets$/, (r) => json(r, { ...env, fleets: [] }));
  await page.route(/\/api\/couriers$/, (r) => json(r, { ...env, potentialCouriers: [] }));
  await page.route(/\/api\/jobs\/filters\/clients/, (r) => json(r, { ...env, response: { clients: [] } }));
  await page.route(/\/api\/jobs\/filters\/refs/, (r) => json(r, { ...env, ourRefs: [] }));
  await page.route(/\/api\/vehicle-sizes$/, (r) => json(r, { ...env, response: [] }));
  await page.route(/\/api\/jobs(\?.*)?$/, (r) => json(r, { ...env, bulkJobs: [] }));

  // The server-side name: what tblBulkRun.Name holds after each save.
  const db = { name: 'OLD' };
  const calls: Call[] = [];
  await page.route(/\/api\/runs(\?.*)?$/, (r) => {
    if (r.request().method() !== 'GET') return r.fallback();
    return json(r, { ...env, response: [lockedRun(db.name)], maxJsonLength: 0 });
  });
  await page.route(/\/api\/runs\/10$/, (r) => {
    if (r.request().method() !== 'PUT') return r.fallback();
    const body = r.request().postDataJSON() as { name: string };
    calls.push({ method: 'PUT', url: r.request().url(), body });
    db.name = body.name;
    return json(r, { ...env, response: { result: 'Success', message: '10', runs: [lockedRun(db.name)] } });
  });
  await page.route(/\/api\/runs\/dispatch$/, (r) => {
    const body = r.request().postDataJSON();
    calls.push({ method: 'POST', url: r.request().url(), body });
    return json(r, { ...env, response: [{ result: 'Success', message: null }] });
  });
  return { db, calls };
}

const dialog = (page: Page) => page.getByRole('dialog');

async function openRename(page: Page) {
  await page.goto('/routes');
  await page.getByText('OLD', { exact: true }).click({ button: 'right' });
  await page.getByText('Rename...', { exact: true }).click();
  await page.locator('input[value="OLD"]').fill('NEW');
  return page.locator('input[value="NEW"]');
}

const dispatchedNames = (calls: Call[]) =>
  calls.filter((c) => c.method === 'POST')
    .map((c) => ((c.body as { runs?: { name: string }[] }).runs ?? (c.body as { name: string }[])).map((r) => r.name));

test('rename asks first and Cancel saves nothing', async ({ page }) => {
  const { db, calls } = await mockCockpit(page);
  const input = await openRename(page);
  await input.press('Enter');

  await expect(dialog(page)).toContainText('Rename run "OLD" to "NEW"?');
  await dialog(page).getByRole('button', { name: 'Cancel' }).click();

  await expect(dialog(page)).toHaveCount(0);
  expect(calls).toEqual([]);
  expect(db.name).toBe('OLD');
  await expect(page.getByText('OLD', { exact: true })).toBeVisible();
});

test('a confirmed rename is saved before Send to Live, which then sends the new name', async ({ page }) => {
  const { db, calls } = await mockCockpit(page);
  const input = await openRename(page);
  await input.press('Enter');
  await dialog(page).getByRole('button', { name: 'Rename' }).click();

  await expect.poll(() => db.name).toBe('NEW');
  await expect(page.getByText('NEW', { exact: true })).toBeVisible();

  await page.getByRole('button', { name: /Send to Live/ }).click();
  await dialog(page).getByRole('button', { name: 'Send' }).click();

  await expect.poll(() => dispatchedNames(calls)).toEqual([['NEW']]);
  expect(calls.map((c) => c.method)).toEqual(['PUT', 'POST']);
});

test('clicking Send to Live with the rename still open never dispatches the old name', async ({ page }) => {
  const { db, calls } = await mockCockpit(page);
  await openRename(page);

  // The click blurs the rename input, which commits the rename. Before the
  // fix the dispatch went out with the name the run had before the rename,
  // while the rename PUT had already changed tblBulkRun.Name.
  await page.getByRole('button', { name: /Send to Live/ }).click();
  await expect(dialog(page)).toContainText('Rename run "OLD" to "NEW"?');
  await dialog(page).getByRole('button', { name: 'Rename' }).click();
  await expect.poll(() => db.name).toBe('NEW');

  // If any dispatch confirm is up (old behaviour), accept it to expose the body.
  const send = dialog(page).getByRole('button', { name: 'Send' });
  if (await send.count()) await send.click();
  await page.waitForTimeout(300);
  for (const names of dispatchedNames(calls)) expect(names).toEqual(['NEW']);

  await page.getByRole('button', { name: /Send to Live/ }).click();
  await dialog(page).getByRole('button', { name: 'Send' }).click();
  await expect.poll(() => dispatchedNames(calls).at(-1)).toEqual(['NEW']);
});
