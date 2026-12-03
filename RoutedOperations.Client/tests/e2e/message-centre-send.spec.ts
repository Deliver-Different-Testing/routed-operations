import { test, expect, type Page, type Route } from '@playwright/test';
import { applyUserOverride, mockEverything } from './fixtures/npSession';

// Message Centre send flow with the API mocked (never run against staging):
// review step with counts and a preview, a send where one receiver is skipped
// and one can be retried, the result panel, and a retry that reuses nothing
// from the first request (a new clientRequestId).

const NOW = new Date('2026-12-02T01:00:00Z');
const DAY = '2026-12-02';

const job = (over: Record<string, unknown>) => ({
  jobId: 0, bulkJobId: 0, jobNumber: 'E1', clientId: 5, clientCode: 'KIT', receiverName: 'Jane Smith',
  company: null, address: '12 Queen St', suburb: 'Albany', mobile: '021 555 123', email: 'jane@example.co.nz',
  readyTime: null, deliveryDate: DAY, sms: null, emailState: null, call: null, outcome: null, replyCount: 0,
  pending: false, ...over,
});

const JOBS = [
  job({ jobId: 101, bulkJobId: 201, jobNumber: 'E10683T' }),
  job({ jobId: 102, bulkJobId: 202, jobNumber: 'E10684T', receiverName: 'Sam Lee' }),
  job({ jobId: 103, bulkJobId: 203, jobNumber: 'E10685T', receiverName: 'Ana Patel' }),
];

async function mockApi(page: Page, sent: Record<string, any>[]) {
  const json = (data: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify({ response: data }) });
  await page.route(/\/api\/runviewer\/filters\/clients/, (r: Route) => r.fulfill(json([{ id: 5, name: 'Kitchen Things' }])));
  await page.route(/\/api\/runviewer\/filters\/regions/, (r: Route) => r.fulfill(json([{ id: 1, name: 'Auckland' }])));
  await page.route(/\/api\/message-centre\/capabilities/, (r: Route) => r.fulfill(json({ callsEnabled: false })));
  await page.route(/\/api\/message-centre\/templates/, (r: Route) => r.fulfill(json([
    { key: 'delivery-today', name: 'Delivery today', subject: 'Your delivery [JobNumber]',
      sms: 'Hi [FirstName], your delivery is coming today. Ref [JobNumber]', email: 'Hi [FirstName]', callScript: '' },
  ])));
  await page.route(/\/api\/message-centre\/jobs\/notifications/, (r: Route) => r.fulfill(json([])));
  await page.route(/\/api\/message-centre\/jobs(\?.*)?$/, (r: Route) => r.fulfill(json(JOBS)));
  await page.route(/\/api\/message-centre\/notifications(\?.*)?$/, (r: Route) => {
    if (r.request().method() !== 'POST') return r.fulfill(json([]));
    sent.push(r.request().postDataJSON());
    return r.fulfill(json(sent.length === 1
      ? {
        created: 1, held: 0, batchId: 'b1',
        skipped: [
          { jobNumber: 'E10684T', reason: 'Already confirmed.' },
          { jobNumber: 'E10685T', reason: 'The text could not be queued. Try again.' },
        ],
      }
      : { created: 1, held: 0, batchId: 'b2', skipped: [] }));
  });
}

test.describe('Message Centre send flow', () => {
  test.use({ timezoneId: 'Pacific/Auckland', viewport: { width: 1500, height: 900 } });

  test.beforeEach(async ({ page }) => {
    await page.clock.setFixedTime(NOW);
    await mockEverything(page);
    await applyUserOverride(page, { timeZone: 'New Zealand Standard Time', isUsTenant: false, isNetworkPartner: false });
  });

  test('reviews, sends with one skip, shows the result panel and retries the retryable skip', async ({ page }) => {
    const sent: Record<string, any>[] = [];
    await mockApi(page, sent);
    await page.goto('/route-viewer/messages');
    await page.getByLabel('Select all in view').check();
    await page.getByRole('button', { name: 'Send notification (3)' }).click();

    const dialog = page.getByRole('dialog');
    await dialog.getByRole('button', { name: 'Review and send' }).click();

    // Review step: counts in the title and one real message.
    await expect(dialog.getByRole('heading', { name: 'Send 3 texts?' })).toBeVisible();
    await expect(dialog.getByText('Hi Jane, your delivery is coming today. Ref E10683T')).toBeVisible();
    await dialog.getByRole('button', { name: 'Send now' }).click();

    // Result panel: counts, each skip with its reason, retry only for the retryable one.
    const result = dialog.getByRole('status');
    await expect(result).toContainText('1 queued, 2 skipped');
    await expect(result).toContainText('E10684T: Already confirmed.');
    await expect(result).toContainText('E10685T: The text could not be queued. Try again.');
    await page.screenshot({ path: 'test-results/message-centre-result.png' });
    await expect(dialog.getByRole('button', { name: 'Try again for 1 job' })).toBeVisible();

    await dialog.getByRole('button', { name: 'Try again for 1 job' }).click();
    await expect(dialog.getByRole('status')).toContainText('1 queued.');

    expect(sent).toHaveLength(2);
    expect(sent[0].jobs).toHaveLength(3);
    expect(sent[1].jobs).toEqual([{ jobId: 103, bulkJobId: 203 }]);
    expect(sent[0].clientRequestId).toBeTruthy();
    expect(sent[1].clientRequestId).not.toBe(sent[0].clientRequestId);
  });
});
