import { resolve } from 'node:path';
import { test, expect, type Page, type Route } from '@playwright/test';
import { mockEverything } from './fixtures/npSession';

// Card bulk-import-schedule-client-links (2026-12-01), end to end in a real
// browser: the Scheduled (routed) New Import wizard offers only the schedules
// the server returns for the picked client, and a client with none gets an
// empty-state message instead of an empty dropdown.
//
// SCOPE. Client-side only: every /api call is intercepted, so this proves what
// the wizard shows for a given /api/clients/{id}/settings answer. Which
// schedules the server puts in that answer (linked + defaults, never every
// schedule) is pinned by BookableSchedulesTests and ClientServiceTests; the
// import-time check by BulkImportServiceV2JobFactoryTests.

const FILE = resolve(process.cwd(), 'tests/e2e/fixtures/bulk-truck/bulk-truck-ingram-like.csv');
const env = { messageId: 'x', success: true, messages: [] };
const json = (r: Route, data: unknown, status = 200) =>
  r.fulfill({ status, contentType: 'application/json', body: JSON.stringify(data) });

const speed = { id: 3, name: 'Standard', code: 'STD', systemName: 'ST', isTruck: false };

// Cheetah ids: 84 = Hub Group (has linked schedules), 86 = EFW (has none).
const hubGroup = { id: 84, code: 'HUBG', name: 'Hub Group', isUsTenant: false };
const efw = { id: 86, code: 'EFW', name: 'EFW', isUsTenant: false };

// One schedule on every weekday, late start, so whatever book date the
// wizard defaults to still has it open.
const hubGroupSchedules = [0, 1, 2, 3, 4, 5, 6].map((d) => ({
  id: 30,
  name: 'Hub Group Residential',
  dayOfWeek: d,
  startTime: '23:00:00',
  cutoffHours: 0,
  speed,
  depotId: 1,
}));

const row = (n: number) => ({
  'Job Number': `BISC-${n}`,
  'From Contact': 'Test Sender',
  'Pickup Address': '10 Example Road',
  'Pickup Suburb': 'Otahuhu',
  'Pickup Post Code': '1062',
  'Delivery Address': `${n} Sample Street`,
  'To Suburb': 'Otahuhu',
  'To Post Code': '1062',
  'Delivery Contact': 'Test Receiver',
  'Delivery Phone': '000 000 000',
  Qty: '1',
});

async function mockWizard(page: Page, client: typeof efw, schedules: unknown[]) {
  await mockEverything(page);
  await page.route(/\/api\/clients(\?.*)?$/, (r) => json(r, { ...env, isInternal: true, isUsTenant: false, clients: [client] }));
  await page.route(/\/api\/clients\/search/, (r) => json(r, { ...env, clients: [client] }));
  await page.route(/\/api\/clients\/\d+\/settings/, (r) =>
    json(r, {
      ...env,
      settings: {
        ...client, jobPrefix: null, contacts: [],
        speeds: [speed], stockSizes: [], schedules,
        referenceAMandatory: false, referenceAMessage: null, referenceBMandatory: false, referenceBMessage: null,
        createBulkHomeDeliveryPickup: false,
      },
    }));
  await page.route(/\/api\/bulk-import\/upload/, (r) =>
    r.fulfill({ status: 200, contentType: 'text/plain', body: JSON.stringify([row(1), row(2)]) }));
  await page.route(/\/api\/templates/, (r) => json(r, { ...env, templates: [] }));
  await page.route(/\/api\/bulk-import\/check-references/, (r) => json(r, { ...env, errors: [] }));
  await page.route(/\/api\/address\/suburbs/, (r) =>
    json(r, { ...env, suburbs: [{ id: 1, name: 'Otahuhu', city: null, postCode: '1062', alias: null }] }));
  await page.route(/\/api\/address\/geocode/, (r) => {
    const addresses = r.request().postDataJSON()?.addresses ?? [];
    return json(r, { ...env, addresses: addresses.map((a: any) => ({ ...a, latitude: '-36.9', longitude: '174.8', geoType: 1 })) });
  });
  await page.route(/\/api\/address\/depots\/postcodes/, (r) =>
    json(r, { ...env, depots: [{ id: 1, name: 'Central', postcodes: ['1062'] }] }));
  await page.route(/\/api\/address\/zip-polygons/, (r) => json(r, { ...env, zones: [] }));
  let importCalls = 0;
  await page.route(/\/api\/bulk-import\/import/, (r) => {
    importCalls += 1;
    return json(r, { ...env, clientId: client.id, jobs: [] });
  });
  return () => importCalls;
}

// The step being left is still fading out (Mantine transition) for a moment, so
// two Next buttons can be on the page. Click once the old one has gone. Same
// helper as bulk-import-b2.spec.ts (5cb1741).
async function clickNext(page: Page) {
  const nextButton = page.getByRole('button', { name: 'Next', exact: true });
  await expect(nextButton).toHaveCount(1);
  await nextButton.click();
}

async function openScheduledToPicker(page: Page, clientName: string) {
  await page.goto('/bulk-import');
  await page.getByRole('button', { name: 'New Import' }).click();
  await page.getByPlaceholder(/Search clients/).fill(clientName);
  await page.getByRole('option').first().click();
  await page.locator('input[name="importType"]').nth(0).check();
  await page.locator('input[type="file"]').setInputFiles(FILE);
  await page.getByRole('button', { name: 'Upload File', exact: true }).last().click();
  await expect(page.getByText('Map the Columns')).toBeVisible();
  for (const heading of ['Fix Suburbs', 'Fix Addresses', 'Select Depots']) {
    await clickNext(page);
    await expect(page.getByText(heading).first()).toBeVisible();
  }
  await clickNext(page);
  await expect(page.getByText('Import Type:')).toBeVisible();
  await expect(page.getByText('Scheduled', { exact: true })).toBeVisible();
}

test.describe('New Import schedule picker: only the client\'s own schedules', () => {
  test('client with no schedules sees the empty state, no schedule and cannot import', async ({ page }) => {
    const importCalls = await mockWizard(page, efw, []);
    await openScheduledToPicker(page, 'EFW');

    const alert = page.getByTestId('sp-no-client-schedules');
    await expect(alert).toBeVisible();
    await expect(alert).toHaveText(/EFW has no schedules\. Link the client to a schedule in Schedules NEW/);
    await expect(alert).toContainText('import these jobs as On-Demand');
    // The speed placeholder names the same reason instead of a date/depot one.
    await expect(page.locator('#sp-speed option').first()).toHaveText('No schedules for this client.');

    const select = page.locator('#sp-schedule');
    await expect(select).toBeDisabled();
    // Only the placeholder option: no other client's schedule leaks in.
    await expect(select.locator('option')).toHaveCount(1);
    // Wait for the faded-out step's Next to go (see clickNext) before reading it.
    const nextButton = page.getByRole('button', { name: 'Next', exact: true });
    await expect(nextButton).toHaveCount(1);
    await expect(nextButton).toBeDisabled();
    expect(importCalls()).toBe(0);
  });

  test('control: client with a linked schedule sees it and no empty state', async ({ page }) => {
    await mockWizard(page, hubGroup, hubGroupSchedules);
    await openScheduledToPicker(page, 'Hub Group');

    await expect(page.getByTestId('sp-no-client-schedules')).toHaveCount(0);
    const select = page.locator('#sp-schedule');
    await expect(select.locator('option', { hasText: 'Hub Group Residential' })).toHaveCount(1);
    await expect(page.locator('#sp-speed option', { hasText: 'No schedules for this client.' })).toHaveCount(0);
  });
});
