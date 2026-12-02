import { test, expect, type Page, type Route } from '@playwright/test';
import { applyUserOverride, mockEverything } from './fixtures/npSession';

// Message Centre (Run the day), end to end in a real browser with the API
// mocked: find it in the menu, pick receivers, schedule a text + call for the
// evening before, and read a reply and a DFRNT Voice call transcript.
//
// The browser runs on NZ time and the tenant is NZ, so "tomorrow" in the
// request is the tenant's tomorrow.

const NOW = new Date('2026-12-02T01:00:00Z'); // Wed 2 Dec 14:00 NZDT
const DAY = '2026-12-02';

const job = (over: Record<string, unknown>) => ({
  jobId: 0, bulkJobId: 0, jobNumber: 'E1', clientId: 5, clientCode: 'KIT', receiverName: 'Jane Smith',
  company: null, address: '12 Queen St', suburb: 'Albany', mobile: '021 555 123', email: 'jane@example.co.nz',
  readyTime: null, deliveryDate: DAY, sms: null, emailState: null, call: null, outcome: null, replyCount: 0,
  pending: false, ...over,
});

const JOBS = [
  job({ jobId: 101, bulkJobId: 201, jobNumber: 'E10683T' }),
  job({ jobId: 102, bulkJobId: 202, jobNumber: 'E10684T', receiverName: 'Sam Lee', email: null,
    sms: { status: 'Sent', at: '2026-12-01T19:00:00Z' }, replyCount: 1, outcome: 'Confirmed' }),
  job({ jobId: 103, bulkJobId: 203, jobNumber: 'E10685T', receiverName: 'Ana Patel',
    call: { status: 'Answered', at: '2026-12-01T20:00:00Z' }, outcome: 'Reschedule' }),
  job({ jobId: 104, bulkJobId: 204, jobNumber: 'E10686T', receiverName: 'Tom Wu',
    sms: { status: 'Scheduled', at: '2026-12-02T05:00:00Z' }, pending: true }),
];

const TIMELINE = [
  {
    id: 9, batchId: 'b', jobId: 103, bulkJobId: 203, jobNumber: 'E10685T', clientCode: 'KIT', receiverName: 'Ana Patel',
    recipient: '+6421555999', channel: 'Call', status: 'Answered', outcome: 'Reschedule',
    scheduledForUtc: '2026-12-01T20:00:00Z', sentAtUtc: '2026-12-01T20:01:00Z', failureReason: null, replyCount: 0,
    lastReplyAtUtc: null, hasTranscript: true, createdBy: 'George Hampton', createdUtc: '2026-12-01T03:00:00Z',
    callResult: 'reschedule', callInstructions: null, subject: null, body: 'Ask for a gate code', replies: [],
    call: {
      callId: 'rc-1', durationSeconds: 41, summary: 'receiver call E10685T: reschedule', result: 'reschedule',
      reason: 'Thursday morning instead', instructions: null,
      transcript: [
        { speaker: 'Agent', text: 'Hi Ana, it\'s the automated assistant from Urgent Couriers. We have a delivery from Kitchen Things coming to you on Wednesday 2 December. Does that time suit?' },
        { speaker: 'Receiver', text: 'Not really, can it come Thursday morning?' },
        { speaker: 'Agent', text: 'No problem, I\'ve noted Thursday morning. Dispatch will be in touch to confirm. Thanks, bye.' },
      ],
    },
  },
];

async function mockMessageCentre(page: Page, sent: unknown[]) {
  const json = (data: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify({ response: data }) });
  await page.route(/\/api\/runviewer\/filters\/clients/, (r: Route) => r.fulfill(json([{ id: 5, name: 'Kitchen Things' }])));
  await page.route(/\/api\/runviewer\/filters\/regions/, (r: Route) => r.fulfill(json([{ id: 1, name: 'Auckland' }])));
  await page.route(/\/api\/message-centre\/capabilities/, (r: Route) => r.fulfill(json({ callsEnabled: true })));
  await page.route(/\/api\/message-centre\/templates/, (r: Route) => r.fulfill(json([
    { key: 'delivery-today', name: 'Delivery today', subject: 'Your delivery [JobNumber]',
      sms: 'Hi [FirstName], your delivery is coming today [Window]. Reply YES to confirm. Ref [JobNumber]',
      email: 'Hi [FirstName]', callScript: '' },
    { key: 'custom', name: 'Write my own', subject: '', sms: '', email: '', callScript: '' },
  ])));
  await page.route(/\/api\/message-centre\/jobs\/notifications/, (r: Route) => r.fulfill(json(TIMELINE)));
  await page.route(/\/api\/message-centre\/jobs(\?.*)?$/, (r: Route) => r.fulfill(json(JOBS)));
  await page.route(/\/api\/message-centre\/notifications(\?.*)?$/, (r: Route) => {
    if (r.request().method() === 'POST') {
      sent.push(r.request().postDataJSON());
      return r.fulfill(json({ created: 2, held: 0, skipped: [], batchId: 'b1' }));
    }
    return r.fulfill(json([]));
  });
}

test.describe('Message Centre', () => {
  test.use({ timezoneId: 'Pacific/Auckland', viewport: { width: 1500, height: 900 } });

  test.beforeEach(async ({ page }) => {
    await page.clock.setFixedTime(NOW);
    await mockEverything(page);
    await applyUserOverride(page, { timeZone: 'New Zealand Standard Time', isUsTenant: false, isNetworkPartner: false });
  });

  test('sits under Run the day and lists where each receiver is up to', async ({ page }) => {
    await mockMessageCentre(page, []);
    await page.goto('/route-viewer/messages');
    await expect(page.getByRole('link', { name: 'Message Centre' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Message Centre' })).toBeVisible();
    const row = (n: string) => page.getByRole('row').filter({ hasText: n });
    await expect(row('E10683T')).toContainText('Not contacted');
    await expect(row('E10684T')).toContainText('Confirmed');
    await expect(row('E10685T')).toContainText('Wants another time');
    await expect(row('E10686T')).toContainText('Pending');
    await page.screenshot({ path: 'test-results/message-centre-list.png' });

    await page.getByRole('button', { name: /^Needs attention/ }).click();
    await expect(page.getByRole('row')).toHaveCount(2); // header + E10685T
  });

  test('schedules a text and a DFRNT Voice call for the selected receivers', async ({ page }) => {
    const sent: Record<string, unknown>[] = [];
    await mockMessageCentre(page, sent);
    await page.goto('/route-viewer/messages');
    await page.getByLabel('Select E10683T').check();
    await page.getByLabel('Select E10686T').check();
    await page.getByRole('button', { name: 'Send notification (2)' }).click();

    const dialog = page.getByRole('dialog');
    await expect(dialog.getByText('2 selected jobs')).toBeVisible();
    await expect(dialog.getByText('(1 left out)')).toBeVisible(); // E10686T has one waiting
    await dialog.getByLabel('Call (DFRNT Voice)').check();
    await dialog.getByLabel('Delivery window to tell them (optional)').fill('between 9am and 1pm');
    await expect(dialog.getByText('Hi Jane, your delivery is coming today between 9am and 1pm. Reply YES to confirm. Ref E10683T')).toBeVisible();
    await dialog.getByLabel('Schedule for a time that suits').check();
    // 14:00 on the delivery day: the morning presets are past, so not offered.
    await expect(dialog.getByRole('button', { name: 'Morning of, 7am' })).toHaveCount(0);
    await dialog.getByLabel('Send at').fill('2026-12-02T18:00');
    await page.screenshot({ path: 'test-results/message-centre-send.png' });
    await dialog.getByRole('button', { name: 'Review and send' }).click();
    await expect(dialog.getByRole('heading', { name: 'Schedule 1 text and 1 call?' })).toBeVisible();
    await dialog.getByRole('button', { name: 'Schedule', exact: true }).click();

    await expect.poll(() => sent.length).toBe(1);
    expect(sent[0]).toMatchObject({
      date: DAY,
      channels: ['Sms', 'Call'],
      scheduledForLocal: '2026-12-02T18:00',
      window: 'between 9am and 1pm',
      skipConfirmedOrPending: true,
      clientIds: '5',
      regionIds: '1',
    });
    expect((sent[0].jobs as unknown[]).length).toBe(2);
  });

  test('opens a receiver timeline with the call result and transcript', async ({ page }) => {
    await mockMessageCentre(page, []);
    await page.goto('/route-viewer/messages');
    await page.getByRole('row').filter({ hasText: 'E10685T' }).click();
    const panel = page.getByRole('complementary', { name: 'Receiver timeline' });
    await expect(panel.getByText('Wants another time').first()).toBeVisible();
    await expect(panel.getByText('They said: Thursday morning instead')).toBeVisible();
    await expect(panel.getByText('Not really, can it come Thursday morning?')).toBeVisible();
    await page.screenshot({ path: 'test-results/message-centre-timeline.png' });
  });
});
