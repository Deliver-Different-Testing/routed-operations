import { test, expect, type BrowserContext, type Page, type Route } from '@playwright/test';

/**
 * Schedules linehaul / zone groups spec 2026-12-09, part A (A1-A6).
 *
 * Every /api/* call is stubbed, so no database is needed. Each test pins a
 * statement the Linehaul tab used to get wrong while looking fine:
 *
 *   A1 one Default price column per run, a named speed only where the run
 *      books at that speed and has its own price for it.
 *   A3 "+ Speed" offers the run's own speeds and does not claim a success
 *      when nothing was saved.
 *   A4 an opened run lists its schedules, the client's own price or the
 *      inherited figure marked as inherited.
 *   A5 the schedule id under the name, and same-name rows flagged.
 *   A6 ?run=&client= opens the run, and the locked leg price in the schedule
 *      editor is a link that lands there.
 */

const json = (route: Route, response: unknown) =>
  route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ response }) });

const cell = (speedId: number | null, speedName: string, rateId: number | null, amount: number | null) =>
  ({ speedId, speedName, rateId, amount, amountPercentage: null });

const RUN_1 = {
  runId: 1, runName: 'AKL to HAM 5am - 285',
  fromDepotId: 8, fromDepotName: 'Auckland', toDepotId: 4, toDepotName: 'Hamilton',
  startTime: '05:00', despatchTime: null,
  anySpeed: cell(null, 'Default price', 10, 18),
  speedCells: [cell(112, 'Overnight', 12, 21.5)],
  scheduleRateCount: 1, scheduleMinAmount: 37.7, scheduleMaxAmount: 37.7,
  usedByClients: ['Dhall & Nash', 'Farro Fresh', 'Woop Ltd'], usedByAllClientCount: 2, usedByNoClientCount: 0,
  runSpeeds: [{ speedId: 112, name: 'Overnight' }, { speedId: 120, name: 'Same day' }],
};

/** No default price; a stale Economy price on a speed none of its schedules books at. */
const RUN_2 = {
  runId: 2, runName: 'AKL to TNG 6am - 286',
  fromDepotId: 8, fromDepotName: 'Auckland', toDepotId: 3, toDepotName: 'Tauranga',
  startTime: null, despatchTime: null,
  anySpeed: cell(null, 'Default price', null, null),
  speedCells: [cell(95, 'Economy', 13, 9)],
  scheduleRateCount: 0, scheduleMinAmount: null, scheduleMaxAmount: null,
  usedByClients: [], usedByAllClientCount: 0, usedByNoClientCount: 0,
  runSpeeds: [{ speedId: 120, name: 'Same day' }],
};

const sched = (over: Record<string, unknown>) => ({
  scheduleId: 694, scheduleName: 'BOP Regional', bulkRunScheduleIds: [5001, 5002],
  isDefault: true, isRetired: false, isActive: true, speedId: 112, speedName: 'Overnight',
  ownRateId: null, ownAmount: null, ownAmountPercentage: null,
  inheritedAmount: 21.5, inheritedAmountPercentage: null, inheritedFrom: 'runSpeed',
  clients: [],
  ...over,
});

const SCHEDULES = [
  sched({ scheduleId: 694, ownRateId: 101, ownAmount: 37.7 }),
  sched({ scheduleId: 700, bulkRunScheduleIds: [5100] }),
  sched({
    scheduleId: 812, scheduleName: 'Hamilton Express', isDefault: false, inheritedAmount: 18, inheritedFrom: 'runDefault',
    clients: [{ clientId: 16867, name: 'WOOP Woop Ltd' }],
  }),
  sched({
    scheduleId: 813, scheduleName: 'AKL > HAM Pre 10am Medical', isDefault: false,
    clients: [{ clientId: 1, name: 'Acumed' }, { clientId: 2, name: 'Globus Medical' }, { clientId: 3, name: 'Paragon Care' }],
  }),
  sched({ scheduleId: 814, scheduleName: 'AKL > HAM Pre 8am Medical', isDefault: false, clients: [] }),
];

// SchedulesNew fetches lookups on mount. Unstubbed, it reaches the running app
// through the vite proxy, gets a 401 with a loginUrl and api.ts redirects the
// page away, so every test here must answer it.
const LOOKUPS = {
  depots: [{ id: 8, name: 'Auckland' }, { id: 4, name: 'Hamilton' }],
  speeds: [{ id: 112, name: 'Overnight' }], couriers: [], clients: [], dropOffLocations: [],
  postcodeGroups: [], linehaulRuns: [{ id: 1, runName: 'AKL to HAM 5am - 285', fromDepotId: 8, toDepotId: 4 }],
  zoneNumbers: [], storageStates: [], deliveryStates: [], pickupBoxDiscounts: [],
};

type Stubber = Page | BrowserContext;

async function stubCommon(p: Stubber) {
  // Fallback first: Playwright tries the most recently added route first, so
  // every specific stub below and in the tests wins. Any /api call this spec
  // does not stub fails fast here instead of reaching a running app, whose 401
  // would send the page to the Hub login.
  await p.route('**/api/**', (r) => r.fulfill({ status: 503, contentType: 'application/json', body: '{}' }));
  await p.route('**/api/schedules/lookups', (r) => json(r, LOOKUPS));
  await p.route('**/api/assistant/status', (r) => json(r, { enabled: false }));
  await p.route('**/api/v2/schedules?**', (r) => json(r, { rows: [], total: 0, page: 0, pageSize: 0 }));
  await p.route('**/api/v2/schedule-bundles', (r) => json(r, []));
  await p.route('**/api/recurring-routes', (r) => json(r, []));
  await p.route('**/api/recurring-linehaul-runs', (r) => json(r, []));
  await p.route('**/api/schedules/clients*', (r) => json(r, [{ id: 16867, name: 'WOOP Woop Ltd' }]));
}

async function stubLinehaul(p: Stubber, runs: unknown[] = [RUN_1, RUN_2], schedules: unknown[] = SCHEDULES) {
  await p.route('**/api/linehaul-rates/bootstrap', (r) =>
    json(r, {
      fromDepots: [{ depotId: 8, name: 'Auckland' }],
      toDepots: [{ depotId: 4, name: 'Hamilton' }, { depotId: 3, name: 'Tauranga' }],
      // The whole speed list: "+ Speed" must not offer it.
      speeds: [{ speedId: 95, name: 'Economy' }, { speedId: 112, name: 'Overnight' }, { speedId: 120, name: 'Same day' }],
    }));
  await p.route('**/api/linehaul-rates/runs/*/schedule-list**', (r) => json(r, schedules));
  await p.route('**/api/linehaul-rates?**', (r) => json(r, runs));
  await p.route('**/api/linehaul-rates', (route) =>
    route.request().method() === 'GET' ? json(route, runs) : route.fallback());
}

test.describe('Linehaul tab, part A', () => {
  test('A1: one Default price column, and a speed column only where a run books at that speed', async ({ page }) => {
    await stubCommon(page);
    await stubLinehaul(page);
    await page.goto('/schedules-new?tab=linehaul');

    await expect(page.getByRole('columnheader', { name: 'Default price' })).toHaveCount(1);
    await expect(page.getByRole('columnheader', { name: 'Overnight' })).toBeVisible();
    // Run 2's Economy price is on a speed none of its schedules books at:
    // rating never reaches it, so it is not drawn as a column.
    await expect(page.getByRole('columnheader', { name: 'Economy' })).toHaveCount(0);
    // A run with no default row shows an empty box to type into.
    await expect(page.getByTestId('lh-cell-2-any')).toHaveValue('');
    await expect(page.getByTestId('lh-cell-2-any')).toBeEditable();
    // Run 2 books at Same day only, so its Overnight cell is not a box.
    await expect(page.getByTestId('lh-cell-2-112-unused')).toBeVisible();
    await expect(page.getByTestId('lh-cell-1-112')).toHaveValue('21.50');
    await expect(page.getByText(/Any speed|All speeds/)).toHaveCount(0);
    await expect(page.getByText(/only when none of these exists, the Amount on the schedule's own leg/)).toBeVisible();
  });

  test('A3: + Speed with nothing to seed offers the run\'s speeds, saves nothing and says so', async ({ page }) => {
    await stubCommon(page);
    await stubLinehaul(page);
    let posted = '';
    await page.route('**/api/linehaul-rates/runs/2/speeds/*', (route) => {
      posted = route.request().url();
      return json(route, cell(120, 'Same day', null, null));
    });
    await page.goto('/schedules-new?tab=linehaul');

    await page.getByTestId('lh-add-speed-open-2').click();
    const select = page.getByTestId('lh-add-speed-2');
    await expect(select.locator('option')).toHaveText(['Speed...', 'Same day']);
    await select.selectOption({ label: 'Same day' });

    await expect.poll(() => posted).toContain('/runs/2/speeds/120');
    await expect(page.getByText(/Same day column added on AKL to TNG 6am - 286 with no price\. Nothing was saved/)).toBeVisible();
    await expect(page.getByText(/column added on .* at /)).toHaveCount(0);
    const added = page.getByTestId('lh-cell-2-120');
    await expect(added).toBeEditable();
    await expect(added).toHaveValue('');
  });

  test('A3: + Speed that seeds a price names the figure it saved', async ({ page }) => {
    await stubCommon(page);
    let seeded = false;
    const after = { ...RUN_1, speedCells: [...RUN_1.speedCells, cell(120, 'Same day', 55, 18)] };
    await page.route('**/api/linehaul-rates/runs/1/speeds/120', (route) => {
      seeded = true;
      return json(route, cell(120, 'Same day', 55, 18));
    });
    await stubLinehaul(page);
    await page.route('**/api/linehaul-rates?**', (r) => json(r, seeded ? [after, RUN_2] : [RUN_1, RUN_2]));
    await page.route('**/api/linehaul-rates', (route) =>
      route.request().method() === 'GET' ? json(route, seeded ? [after, RUN_2] : [RUN_1, RUN_2]) : route.fallback());
    await page.goto('/schedules-new?tab=linehaul');

    await page.getByTestId('lh-add-speed-open-1').click();
    await page.getByTestId('lh-add-speed-1').selectOption({ label: 'Same day' });

    await expect(page.getByText('Same day column added on AKL to HAM 5am - 285 at 18.00, the price jobs at this speed already paid.')).toBeVisible();
    await expect(page.getByTestId('lh-cell-1-120')).toHaveValue('18.00');
    // Both of run 1's speeds now have a column, so there is nothing left to add.
    await expect(page.getByTestId('lh-add-speed-open-1')).toHaveCount(0);
  });

  test('A4/A5: an opened run lists every schedule with its id, same names flagged, inherited marked', async ({ page }) => {
    await stubCommon(page);
    await stubLinehaul(page);
    await page.goto('/schedules-new?tab=linehaul');

    await page.getByTestId('lh-run-toggle-1').click();
    await expect(page).toHaveURL(/[?&]run=1(&|$)/);
    await expect(page.getByTestId('lh-sched-ids-694')).toContainText('Schedule ID 694 (day rows 5001, 5002)');
    await expect(page.getByTestId('lh-sched-dup-694')).toHaveText('same name as ID 700');
    await expect(page.getByTestId('lh-sched-dup-700')).toHaveText('same name as ID 694');
    await expect(page.getByTestId('lh-sched-dup-812')).toHaveCount(0);
    await expect(page.getByTestId('lh-sched-cell-694')).toHaveValue('37.70');
    await expect(page.getByTestId('lh-sched-cell-700')).toHaveValue('');
    await expect(page.getByTestId('lh-sched-inherited-700')).toHaveText("21.50 inherited from the run's price for this speed");
    await expect(page.getByTestId('lh-sched-inherited-812')).toHaveText("18.00 inherited from the run's Default price");
  });

  test('A6: ?run=&client= opens the run for that client, and a price typed there is the client\'s', async ({ page }) => {
    await stubCommon(page);
    await stubLinehaul(page, [RUN_1, RUN_2], [
      sched({ scheduleId: 700, inheritedAmount: 37.7, inheritedFrom: 'schedule' }),
    ]);
    const listUrls: string[] = [];
    page.on('request', (req) => { if (req.url().includes('/schedule-list')) listUrls.push(req.url()); });
    let body: Record<string, unknown> | null = null;
    await page.route('**/api/linehaul-rates', (route) => {
      if (route.request().method() !== 'PUT') return route.fallback();
      body = route.request().postDataJSON();
      return json(route, cell(null, 'Default price', 900, 12));
    });

    await page.goto('/schedules-new?tab=linehaul&run=1&client=16867');

    await expect(page.getByTestId('lh-schedules-1')).toBeVisible();
    await expect.poll(() => listUrls.some((u) => u.includes('/runs/1/schedule-list') && u.includes('clientId=16867'))).toBe(true);
    await expect(page.getByTestId('lh-sched-inherited-700')).toHaveText("37.70 inherited from this schedule's all-client price");
    const box = page.getByTestId('lh-sched-cell-700');
    await box.fill('12');
    await box.blur();
    await expect.poll(() => body).not.toBeNull();
    expect(body).toMatchObject({ linehaulRunId: 1, scheduleId: 700, speedId: null, clientId: 16867, amount: 12 });
  });

  test('A6: the URL is followed after load, and leaving the tab drops run and client', async ({ page }) => {
    await stubCommon(page);
    await stubLinehaul(page);
    await page.goto('/schedules-new?tab=linehaul&run=1');
    await expect(page.getByTestId('lh-schedules-1')).toBeVisible();

    // An in-app URL change (back / forward) opens the other run without a reload.
    await page.evaluate(() => {
      window.history.pushState({}, '', '/schedules-new?tab=linehaul&run=2&client=16867');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await expect(page.getByTestId('lh-schedules-2')).toBeVisible();
    await expect(page.getByTestId('lh-schedules-1')).toHaveCount(0);

    await page.getByRole('tab', { name: 'Pricing' }).click();
    await expect(page).toHaveURL(/tab=pricing/);
    expect(new URL(page.url()).searchParams.has('run')).toBe(false);
    expect(new URL(page.url()).searchParams.has('client')).toBe(false);
  });

  // Review F3. The picked name sat in state while the client lives in the URL,
  // and the tab stays mounted behind another tab, so the name outlived the
  // client it belonged to.
  const pickWoop = async (page: Page) => {
    await page.getByTestId('lh-client').click();
    await page.getByRole('option', { name: 'WOOP Woop Ltd' }).click();
    await expect(page.getByText(/prices shown for/)).toContainText('prices shown for WOOP Woop Ltd');
  };

  test('F3: leaving the tab and coming back says all clients, not the old pick', async ({ page }) => {
    await stubCommon(page);
    await stubLinehaul(page);
    await page.goto('/schedules-new?tab=linehaul');
    await pickWoop(page);

    await page.getByRole('tab', { name: 'Pricing' }).click();
    await expect(page).toHaveURL(/tab=pricing/);
    await page.getByRole('tab', { name: 'Linehaul' }).click();
    await expect(page).toHaveURL(/tab=linehaul/);

    const line = page.getByText(/prices shown for/);
    await expect(line).toContainText('prices shown for all clients');
    await expect(line).not.toContainText('WOOP');
  });

  test('F3: a URL change that drops the client says all clients, not the old pick', async ({ page }) => {
    // The tab stays mounted here (no tab switch), so only the URL moves on,
    // as it does on back / forward or a pasted link.
    await stubCommon(page);
    await stubLinehaul(page);
    await page.goto('/schedules-new?tab=linehaul');
    await pickWoop(page);
    await expect(page).toHaveURL(/client=16867/);

    await page.evaluate(() => {
      window.history.pushState({}, '', '/schedules-new?tab=linehaul');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await expect(page).not.toHaveURL(/client=/);

    const line = page.getByText(/prices shown for/);
    await expect(line).toContainText('prices shown for all clients');
    await expect(line).not.toContainText('WOOP');
  });

  test("F3: a URL change to another client does not keep the first client's name", async ({ page }) => {
    await stubCommon(page);
    await stubLinehaul(page);
    await page.goto('/schedules-new?tab=linehaul');
    await pickWoop(page);

    await page.evaluate(() => {
      window.history.pushState({}, '', '/schedules-new?tab=linehaul&client=35329');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });

    const line = page.getByText(/prices shown for/);
    await expect(line).toContainText('prices shown for Client #35329');
    await expect(line).not.toContainText('WOOP');
  });
});

// ─── A6: the link from a locked leg price ─────────────────────────────────

const SCHEDULE_ID = 2042;
const DETAIL = {
  scheduleId: SCHEDULE_ID, name: 'AKL > HAM Pre 8am', legacyClientId: null, legacyClientCode: null,
  regionId: 4, regionName: 'Hamilton', pickupDepotId: 8, pickupDepotName: 'Auckland',
  speedId: 112, speedName: 'Overnight', parentSpeedId: null, parentSpeedName: null,
  postcodeGroupId: null, postcodeGroupName: null, pickupPostcodeGroupId: null, pickupPostcodeGroupName: null,
  pickupRatingSpeed: null, autoBook: false, bookPickup: null, applyPickupCutoff: null, pickupCutoff: null,
  storageState: 1, deliveryState: 1, pickupBoxDiscount: null, dropOffLocationId: null, dropOffLocationName: null,
  description: null,
  dayWindows: [{ id: 1, dayOfWeek: 1, startTime: '06:00', endTime: '08:00', cutoffHours: 12 }],
  zones: [],
  linehauls: [{
    id: 501, name: 'AKL to HAM leg', active: true, amount: 25, amountPercentage: 0,
    fromDepotId: 8, toDepotId: 4, minutes: 120, linehaulRunId: 1, insertToBulk: true,
    applyDiscount: false, applyAddOnPercentage: false, weekDay: [1, 1, 1, 1, 1, 0, 0],
    departureAdvanceDays: 0, fromClientAddress: false, dropOffLocationId: null, speedId: null, speedName: null,
  }],
  clientIds: [], clientCodes: [], clientNames: [], clientLinkedUtcs: [], postcodeIds: [], polygonIds: [],
};

test('A6: the locked leg price in the schedule editor links to the run on the Linehaul tab', async ({ page, context }) => {
  // Context-level stubs, so the browser tab the link opens is stubbed too.
  await stubCommon(context);
  await stubLinehaul(context);
  await context.route('**/api/v2/schedules?**', (r) =>
    json(r, {
      rows: [{
        scheduleId: SCHEDULE_ID, name: DETAIL.name, legacyClientId: null, legacyClientCode: null,
        regionId: 4, regionName: 'Hamilton', speedId: 112, speedName: 'Overnight', activeDays: [1],
        activeZonesCount: 0, clientCount: 0, postcodeCount: 0, polygonCount: 0, autoBook: false,
        hasActiveLinehaul: true, linkedClientCodes: [], baseScheduleId: null,
      }],
      total: 1, page: 0, pageSize: 0,
    }));
  await context.route('**/api/v2/schedules/*/overrides', (r) => json(r, []));
  await context.route(`**/api/v2/schedules/${SCHEDULE_ID}`, (r) => json(r, DETAIL));
  // The run-level Default price row (RUN_1.anySpeed) is what locks the leg Amount.
  await context.route('**/api/linehaul-rates/runs/*/schedules**', (r) => json(r, []));
  await context.route('**/api/schedules/lookups', (r) => json(r, LOOKUPS));

  await page.goto('/schedules-new');
  await page.getByText(DETAIL.name).first().click();
  await page.getByRole('tab', { name: 'Route', exact: true }).click();
  await page.getByText('AKL to HAM leg').first().click();

  const link = page.getByRole('link', { name: /^Set on the Linehaul tab.* \(AKL to HAM 5am - 285\)$/ });
  await expect(link).toBeVisible();
  const [tab] = await Promise.all([context.waitForEvent('page'), link.click()]);
  await tab.waitForLoadState();

  expect(new URL(tab.url()).search).toBe('?tab=linehaul&run=1');
  await expect(tab.getByTestId('lh-schedules-1')).toBeVisible();
  const price = tab.getByTestId('lh-cell-1-any');
  await expect(price).toHaveValue('18.00');
  await expect(price).toBeEditable();
});

// ─── Nisa's feedback, 11 Dec (L1 font size, L2 client on a custom, L3 Used by) ───

const fontSize = (l: ReturnType<Page['locator']>) => l.evaluate((el) => getComputedStyle(el).fontSize);

test.describe("Linehaul tab, Nisa's 11 Dec feedback", () => {
  test('L1: every piece of a run row, the caption and the drill-down is the table size, not Mantine 16px', async ({ page }) => {
    // Mantine's Text and UnstyledButton set their own font-size (md, 16px),
    // so a span inside a 12px cell did not inherit 12px. From/To are plain
    // cell text, which is why the rows looked uneven.
    await stubCommon(page);
    await stubLinehaul(page);
    await page.goto('/schedules-new?tab=linehaul');

    const row1 = page.getByRole('row').filter({ has: page.getByTestId('lh-run-toggle-1') });
    const row2 = page.getByRole('row').filter({ has: page.getByTestId('lh-run-toggle-2') });
    const from = row1.getByRole('cell', { name: 'Auckland', exact: true });
    const table = await fontSize(from);
    expect(table).toBe('12px');

    const caption = page.locator('p').filter({ hasText: /prices shown for/ });
    const captionSize = await fontSize(caption);
    const sizes: Record<string, string> = {
      runName: await fontSize(page.getByTestId('lh-run-toggle-1')),
      plusMinus: await fontSize(page.getByTestId('lh-run-toggle-1').locator('span').first()),
      range: await fontSize(row1.getByText('(37.70 to 37.70)')),
      none: await fontSize(row2.getByText('none', { exact: true }).first()),
      unusedDash: await fontSize(page.getByTestId('lh-cell-2-112-unused')),
      captionClient: await fontSize(caption.locator('span').filter({ hasText: 'all clients' })),
    };

    await page.getByTestId('lh-run-toggle-1').click();
    const drill = page.getByTestId('lh-sched-row-700');
    await expect(drill).toBeVisible();
    const cells = await drill.getByRole('cell').all();
    for (const [i, td] of cells.entries()) sizes[`drillCell${i}`] = await fontSize(td);

    expect(captionSize).toBe('12px');
    expect(sizes).toEqual(Object.fromEntries(Object.keys(sizes).map((k) => [k, table])));
  });

  test('L2: a custom schedule names its client(s) beside the custom tag; a default names none', async ({ page }) => {
    await stubCommon(page);
    await stubLinehaul(page);
    await page.goto('/schedules-new?tab=linehaul&run=1');
    await expect(page.getByTestId('lh-schedules-1')).toBeVisible();

    const one = page.getByTestId('lh-sched-custom-812');
    await expect(one).toHaveText('custom · WOOP Woop Ltd');
    await expect(one).toHaveAttribute('title', 'WOOP Woop Ltd');

    const three = page.getByTestId('lh-sched-custom-813');
    await expect(three).toHaveText('custom · Acumed, Globus Medical +1');
    await expect(three).toHaveAttribute('title', 'Acumed, Globus Medical, Paragon Care');

    await expect(page.getByTestId('lh-sched-custom-814')).toHaveText('custom · no client');

    // Default (all-client) schedules: no tag, no client.
    await expect(page.getByTestId('lh-sched-custom-694')).toHaveCount(0);
    await expect(page.getByTestId('lh-sched-row-694')).not.toContainText('custom');
  });

  test('L3: Used by shows client names and the all-client count, full list in the tooltip', async ({ page }) => {
    await stubCommon(page);
    const runs = [
      RUN_1,
      RUN_2,
      { ...RUN_2, runId: 3, runName: 'AKL to TNG 9am', usedByClients: [], usedByAllClientCount: 1, usedByNoClientCount: 0 },
      { ...RUN_2, runId: 5, runName: 'AKL to TNG 1pm', usedByClients: ['Woop Ltd'], usedByAllClientCount: 0, usedByNoClientCount: 2 },
    ];
    await stubLinehaul(page, runs);
    await page.goto('/schedules-new?tab=linehaul');

    const used1 = page.getByTestId('lh-used-by-1');
    await expect(used1).toHaveText('Dhall & Nash, Farro Fresh +1 · 2 all-client');
    await expect(used1).toHaveAttribute('title', 'Dhall & Nash, Farro Fresh, Woop Ltd · 2 all-client · Live schedules only');
    await expect(page.getByTestId('lh-used-by-2')).toHaveText('none');
    await expect(page.getByTestId('lh-used-by-3')).toHaveText('1 all-client');
    await expect(page.getByTestId('lh-used-by-5')).toHaveText('Woop Ltd · 2 custom, no client');
    // The old cell listed schedule names; none of them may leak back in.
    await expect(used1).not.toContainText('BOP Regional');
  });

  test('L3: with prod-length names only the names are cut off; +N and the all-client count stay visible', async ({ page }) => {
    // Kevin 11 Dec (review R2). Urgent prod has client names up to 42
    // characters and up to 113 clients on one run. One ellipsis over the
    // whole text hid "+111 · 14 all-client", the part the spec asks for.
    const longA = 'Aaaaaaaa Medical Devices New Zealand Limit';
    const longB = 'Bbbbbbbb Orthopaedic Supplies Wholesale Lt';
    const many = [longA, longB, ...Array.from({ length: 111 }, (_, i) => `Client ${i + 1}`)];
    await stubCommon(page);
    await stubLinehaul(page, [RUN_1, { ...RUN_2, usedByClients: many, usedByAllClientCount: 14, usedByNoClientCount: 0 }]);
    await page.goto('/schedules-new?tab=linehaul');

    const used = page.getByTestId('lh-used-by-2');
    await expect(used).toHaveText(`${longA}, ${longB} +111 · 14 all-client`);
    await expect.soft(used).toHaveAttribute('title', /^Aaaaaaaa .*Client 111 · 14 all-client · Live schedules only$/);

    const m = await used.evaluate((td) => {
      const names = td.querySelector<HTMLElement>('[data-part="names"]');
      const counts = td.querySelector<HTMLElement>('[data-part="counts"]');
      const box = td.getBoundingClientRect();
      const c = counts?.getBoundingClientRect();
      return {
        hasParts: !!names && !!counts,
        countsText: counts?.textContent ?? null,
        countsFits: !!counts && counts.scrollWidth <= counts.clientWidth,
        countsInsideCell: !!c && c.left >= box.left && c.right <= box.right + 0.5,
        namesCut: !!names && names.scrollWidth > names.clientWidth,
        namesEllipsis: names ? getComputedStyle(names).textOverflow : null,
        cellWidth: box.width,
      };
    });
    expect(m).toEqual({
      hasParts: true,
      countsText: ' +111 · 14 all-client',
      countsFits: true,
      countsInsideCell: true,
      namesCut: true,
      namesEllipsis: 'ellipsis',
      cellWidth: m.cellWidth,
    });
    // Still the 28rem column, not a cell that grew to fit the names.
    expect(m.cellWidth).toBeLessThanOrEqual(448 + 1);
  });
});
