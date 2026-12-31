import { test, expect, type Page, type Route } from '@playwright/test';

// FE4 (Schedules drawer redesign, spec part D, M5): the panels that moved
// from centred modals into the side drawer. Per panel this pins what counts
// as unsaved (dirty asks, clean closes), that the save payload did not
// change, the client group picker and All except on Configure for clients,
// and the Schedules list header at 1366 px.
//
// Every /api/* call is stubbed, so no database is needed.

const QUESTION = 'Discard unsaved changes?';

const json = (route: Route, response: unknown, status = 200) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify({ response }) });

const ROW = {
  scheduleId: 1042, name: 'AKL > CHCH Pre 8am Medical', legacyClientId: null, legacyClientCode: null,
  regionId: 3, regionName: 'Christchurch', speedId: 1, speedName: 'Medical',
  activeDays: [1, 2, 3, 4, 5], activeZonesCount: 4, clientCount: 2, postcodeCount: 0, polygonCount: 0,
  autoBook: true, isActive: true, hasActiveLinehaul: false, linkedClientCodes: ['MLC', 'PATH'], baseScheduleId: null,
};

const DETAIL = {
  scheduleId: 1042, name: 'AKL > CHCH Pre 8am Medical', legacyClientId: null, legacyClientCode: null,
  regionId: 3, regionName: 'Christchurch', pickupDepotId: 1, pickupDepotName: 'Auckland',
  speedId: 1, speedName: 'Medical', parentSpeedId: 1, parentSpeedName: 'Medical',
  postcodeGroupId: null, postcodeGroupName: null, pickupPostcodeGroupId: null, pickupPostcodeGroupName: null,
  pickupRatingSpeed: null, autoBook: true, bookPickup: false, applyPickupCutoff: false, pickupCutoff: null,
  storageState: null, deliveryState: null, pickupBoxDiscount: null, dropOffLocationId: null, dropOffLocationName: null,
  description: null,
  dayWindows: [{ id: 1, dayOfWeek: 1, startTime: '06:00', endTime: '08:00', cutoffHours: 18 }],
  zones: [], linehauls: [],
  // 100 and 200 are already configured, so the picker cannot pick them.
  clientIds: [100, 200], clientCodes: ['MLC', 'PATH'], clientNames: ['MedLab Central', 'Pathway Diagnostics'],
  clientLinkedUtcs: ['2026-09-08T00:00:00Z', '2026-09-08T00:00:00Z'],
  postcodeIds: [], polygonIds: [], isActive: true,
};

const CLIENTS = [
  { id: 100, name: 'MLC MedLab Central' },
  { id: 200, name: 'PATH Pathway Diagnostics' },
  { id: 300, name: 'HRAD Harbour Radiology' },
  { id: 1001, name: 'FAT Fresh Attach Test' },
];

// Two members already configured or picked, one new: the note has to count
// each kind separately.
const GROUPS = [{ groupId: 9, name: 'Health Group', code: 'HG', clientIds: [100, 1001, 300] }];

const BUNDLE_ROW = {
  bundleId: 1, name: 'AKL medical overnight bundle', description: 'What a new medical client gets on day one.',
  isActive: true, scheduleCount: 2, clientCount: 1, scheduleIds: [1042, 1050],
  scheduleNames: ['AKL > CHCH Pre 8am Medical', 'AKL > CHCH Pre 10am Medical'],
  createdUtc: '2026-11-02T01:30:00Z', createdBy: 'steve',
  modifiedDate: '2026-11-03T01:30:00Z', modifiedBy: 502, modifiedByName: 'Steve B',
};

const LOOKUPS = {
  depots: [{ id: 1, name: 'Auckland' }, { id: 3, name: 'Christchurch' }],
  speeds: [{ id: 1, name: 'Medical' }], couriers: [], clients: [], dropOffLocations: [],
  postcodeGroups: [{ id: 54, name: 'STD regional z1&2', depotId: 1 }],
  linehaulRuns: [], zoneNumbers: [1, 2], storageStates: [], deliveryStates: [], pickupBoxDiscounts: [],
};

const GROUP_54 = {
  id: 54, name: 'STD regional z1&2', depotId: 1, depotName: 'Auckland', clientId: null, clientCode: null,
  postcodeCount: 1, zoneCount: 1, polygonCount: 0, deliveryScheduleCount: 1, pickupScheduleCount: 0,
};

async function stubAll(page: Page, opts: { clients?: Array<{ id: number; name: string }> } = {}) {
  const clients = opts.clients ?? CLIENTS;
  await page.route('**/api/v2/schedules?**', (r) => json(r, { rows: [ROW], total: 1, page: 0, pageSize: 0 }));
  await page.route('**/api/v2/schedules/*/overrides', (r) => json(r, []));
  await page.route('**/api/v2/schedules/*/overrides/*', (r) => json(r, []));
  await page.route('**/api/v2/schedules/*/clients', (r) => json(r, { added: 1 }));
  await page.route('**/api/v2/schedules/*', (r) => json(r, DETAIL));
  await page.route('**/api/v2/schedule-bundles', (r) => json(r, [BUNDLE_ROW]));
  await page.route('**/api/v2/schedule-bundles/1', (r) => {
    if (r.request().method() !== 'GET') return r.fallback();
    return json(r, {
      bundleId: 1, name: BUNDLE_ROW.name, description: BUNDLE_ROW.description, isActive: true,
      modifiedDate: BUNDLE_ROW.modifiedDate, modifiedBy: BUNDLE_ROW.modifiedBy, modifiedByName: BUNDLE_ROW.modifiedByName,
      members: BUNDLE_ROW.scheduleIds.map((id, i) => ({
        scheduleId: id, name: BUNDLE_ROW.scheduleNames[i], isDefault: false, clientCount: 1,
        regionName: 'Christchurch', speedName: 'Medical', activeDays: [1, 2, 3, 4, 5],
      })),
      clients: [{ clientId: 200, code: 'PATH', name: 'Pathway Diagnostics', onMembers: 2, ofMembers: 2 }],
    });
  });
  await page.route('**/api/recurring-routes', (r) => json(r, []));
  await page.route('**/api/recurring-linehaul-runs', (r) => json(r, []));
  await page.route('**/api/schedules/clients*', (r) => {
    const q = (new URL(r.request().url()).searchParams.get('q') ?? '').toLowerCase();
    return json(r, q ? clients.filter((c) => c.name.toLowerCase().includes(q)) : clients);
  });
  await page.route('**/api/schedules/client-groups*', (r) => json(r, GROUPS));
  await page.route('**/api/schedules/active-clients', (r) => json(r, clients));
  await page.route('**/api/schedules/lookups', (r) => json(r, LOOKUPS));
  await page.route('**/api/bulk-polygons', (r) => json(r, []));
  await page.route('**/api/territory/bootstrap', (r) => json(r, {
    countryCode: 'NZ', depots: [{ id: 1, name: 'Auckland', active: true }], postcodeGroups: [GROUP_54],
    nzPostcodes: [], usZipZones: [], zoneNames: [], zoneGroups: [],
  }));
  await page.route('**/api/territory/depots', (r) => json(r, [{ id: 1, name: 'Auckland', active: true }]));
  await page.route('**/api/territory/zone-names**', (r) => json(r, []));
  await page.route('**/api/territory/postcode-groups/health', (r) => json(r, []));
  await page.route('**/api/territory/postcode-groups/54/detail', (r) => json(r, {
    group: GROUP_54,
    zones: [{ zone: 1, label: null, memberCount: 1, members: [{ id: 1, code: '3200', value: 3200, suburb: 'Hamilton' }] }],
    schedules: [{ scheduleId: 1042, name: 'AKL > CHCH Pre 8am Medical', usedForDelivery: true, usedForPickup: false, dayCount: 5, pickupBooksCollection: false }],
    polygons: [],
  }));
  await page.route('**/api/territory/postcode-groups/54/map', (r) => json(r, {
    postcodeGroupId: 54, postcodeGroupName: GROUP_54.name, depotId: 1, depotName: 'Auckland',
    depotLatitude: -36.85, depotLongitude: 174.76, shapes: [], codesWithNoShape: ['3200'],
  }));
  await page.route('**/api/territory/postcode-groups/54/polygons', (r) => json(r, []));
}

/** Waits for the slide-in: the panel's right edge on the window's. */
async function openedPanel(page: Page, key: string) {
  const panel = page.locator(`[data-drawer-panel="${key}"]`);
  await expect(panel).toBeVisible();
  const vw = page.viewportSize()!.width;
  await expect.poll(async () => {
    const b = await panel.boundingBox();
    return b ? Math.round(b.x + b.width) : -1;
  }).toBe(vw);
  return panel;
}

async function expectAskedOnce(page: Page) {
  await expect(page.getByText(QUESTION)).toHaveCount(1);
  await expect(page.getByText(QUESTION)).toBeVisible();
}

test.beforeEach(async ({ page }) => {
  await stubAll(page);
});

// ─── New schedule ───
test.describe('New schedule panel', () => {
  async function openNew(page: Page) {
    await page.goto('/schedules-new');
    await page.getByRole('button', { name: '+ New Schedule' }).click();
    return openedPanel(page, 'new-schedule');
  }

  test('untouched defaults are not unsaved: Esc closes without asking', async ({ page }) => {
    await openNew(page);
    await page.keyboard.press('Escape');
    await expect(page.locator('[data-drawer-panel="new-schedule"]')).toHaveCount(0);
    await expect(page.getByText(QUESTION)).toHaveCount(0);
  });

  test('a typed name asks once on the X and on the backdrop; Keep editing keeps it', async ({ page }) => {
    const panel = await openNew(page);
    const name = panel.getByPlaceholder('AKL > CHCH Pre 10am Medical');
    await name.fill('Half typed');
    await panel.getByRole('button', { name: 'Close' }).click();
    await expectAskedOnce(page);
    await page.getByRole('button', { name: 'Keep editing' }).click();
    await expect(name).toHaveValue('Half typed');
    await page.mouse.click(200, 400);
    await expectAskedOnce(page);
    await page.getByRole('button', { name: 'Discard changes' }).click();
    await expect(panel).toHaveCount(0);
  });

  test('create sends the same payload as the modal did, Active on and AutoBook off by default', async ({ page }) => {
    let body: Record<string, unknown> | null = null;
    await page.route('**/api/v2/schedules', (r) => {
      if (r.request().method() !== 'POST') return r.fallback();
      body = r.request().postDataJSON() as Record<string, unknown>;
      return json(r, { scheduleId: 5555, name: body.name });
    });
    const panel = await openNew(page);
    await panel.getByPlaceholder('AKL > CHCH Pre 10am Medical').fill('Drawer created');
    await panel.getByRole('button', { name: /DELIVERY/ }).click();
    await panel.getByLabel(/^Region/).first().selectOption('1');
    await panel.getByRole('button', { name: 'Create schedule' }).click();
    await expect(panel).toHaveCount(0);
    await expect(page.getByText(QUESTION)).toHaveCount(0);
    expect(body).toMatchObject({ name: 'Drawer created', regionId: 1, autoBook: false, isActive: true });
  });
});

// ─── Bundle ───
test.describe('Schedule bundle panel', () => {
  async function openBundle(page: Page) {
    await page.goto('/schedules-new');
    await page.getByRole('tab', { name: /^Schedule Bundles\b/ }).click();
    // Part F: the list row carries the same change line as the panel.
    await expect(page.getByTestId('bundle-changed-by-1')).toHaveText(/^Changed by Steve B on .+/);
    await page.getByRole('row').filter({ hasText: BUNDLE_ROW.name }).getByRole('button', { name: 'Open' }).click();
    return openedPanel(page, 'bundle');
  }

  test('shows who last changed it; nothing typed, Esc closes without asking', async ({ page }) => {
    const panel = await openBundle(page);
    await expect(panel.getByTestId('bundle-changed-by')).toHaveText(/^Changed by Steve B on .+/);
    await expect(panel.getByText(/not recorded/i)).toHaveCount(0);
    // The bundle has no Active switch, and the change line is the only stamp.
    await expect(panel.getByRole('switch')).toHaveCount(0);
    await expect(panel.getByText(/modified/i)).toHaveCount(0);
    await panel.getByRole('button', { name: 'Rename' }).click();
    await page.keyboard.press('Escape');
    await expect(panel).toHaveCount(0);
    await expect(page.getByText(QUESTION)).toHaveCount(0);
  });

  test('an unsaved rename asks before a schedule opens; Discard then opens it', async ({ page }) => {
    const panel = await openBundle(page);
    await panel.getByRole('button', { name: 'Rename' }).click();
    await panel.getByPlaceholder('Bundle name').fill('Renamed but not saved');
    await panel.getByRole('button', { name: 'AKL > CHCH Pre 10am Medical' }).click();
    await expectAskedOnce(page);
    await page.getByRole('button', { name: 'Keep editing' }).click();
    await expect(panel.getByPlaceholder('Bundle name')).toHaveValue('Renamed but not saved');
    await panel.getByRole('button', { name: 'AKL > CHCH Pre 10am Medical' }).click();
    await page.getByRole('button', { name: 'Discard changes' }).click();
    await expect(page.getByRole('heading', { name: /AKL > CHCH Pre 8am Medical/ }).first()).toBeVisible();
  });

  test('a clean bundle opens a schedule without asking', async ({ page }) => {
    const panel = await openBundle(page);
    await panel.getByRole('button', { name: 'AKL > CHCH Pre 10am Medical' }).click();
    await expect(page.getByText(QUESTION)).toHaveCount(0);
    await expect(page.getByRole('heading', { name: /AKL > CHCH Pre 8am Medical/ }).first()).toBeVisible();
  });

  test('Esc in the schedule picker closes the picker, not the panel', async ({ page }) => {
    const panel = await openBundle(page);
    await panel.getByRole('button', { name: '+ Schedule' }).first().click();
    const search = page.getByPlaceholder('Search schedules by name...');
    await expect(search).toBeVisible();
    await search.press('Escape');
    await expect(search).toHaveCount(0);
    await expect(panel).toBeVisible();
  });

  // FE6: at 1366 the member table was squeezed beside the clients column and
  // names wrapped to four or five lines. The clients block now goes below the
  // table, and nothing in the panel scrolls sideways, at the default width or
  // dragged to the narrowest.
  for (const stored of [null, '560']) {
    test(`at 1366 the schedule names get the full row (${stored ? 'narrowest panel' : 'default width'})`, async ({ page }) => {
      await page.setViewportSize({ width: 1366, height: 768 });
      if (stored) await page.addInitScript((w) => window.localStorage.setItem('dd-drawer-width:bundle', w), stored);
      const panel = await openBundle(page);
      if (stored) expect(Math.round((await panel.boundingBox())!.width)).toBe(560);
      const schedules = panel.locator('section').filter({ has: page.getByRole('heading', { name: /Schedules in this bundle/ }) });
      const clients = panel.locator('section').filter({ has: page.getByRole('heading', { name: /Clients on this bundle/ }) });
      const s = (await schedules.boundingBox())!;
      const c = (await clients.boundingBox())!;
      expect(c.y).toBeGreaterThanOrEqual(s.y + s.height);
      const name = panel.getByRole('button', { name: 'AKL > CHCH Pre 10am Medical' });
      const lineHeight = await name.evaluate((el) => parseFloat(getComputedStyle(el).lineHeight) || 20);
      // At the narrowest six columns cannot keep a long name on one line; there
      // the rule is only that it stacks and nothing scrolls sideways.
      if (!stored) expect((await name.boundingBox())!.height).toBeLessThan(lineHeight * 1.5);
      const sideways = await panel.evaluate((root) => [root, ...root.querySelectorAll('*')]
        .filter((el) => el.scrollWidth > el.clientWidth + 1 && /auto|scroll/.test(getComputedStyle(el).overflowX))
        .map((el) => el.className.toString()));
      expect(sideways).toEqual([]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    });
  }
});

// ─── Configure for clients ───
test.describe('Configure for clients panel', () => {
  const ATTACH = '[data-drawer-panel="attach-clients"]';

  async function openAttach(page: Page) {
    await page.goto('/schedules-new');
    await page.getByTitle('Configure for client').first().click();
    const panel = await openedPanel(page, 'attach-clients');
    await expect(panel.getByRole('heading', { name: /Configure #1042 for clients/ })).toBeVisible();
    return panel;
  }

  async function pickGroup(page: Page) {
    await page.locator(ATTACH).getByLabel('Add a client group').click();
    await page.getByRole('option', { name: 'HG Health Group (3 clients)' }).click();
  }

  test('nothing picked closes without asking', async ({ page }) => {
    const panel = await openAttach(page);
    await page.keyboard.press('Escape');
    await expect(panel).toHaveCount(0);
    await expect(page.getByText(QUESTION)).toHaveCount(0);
  });

  test('a group adds its clients as removable picks, counting attached and already picked', async ({ page }) => {
    let body: unknown = null;
    await page.route('**/api/v2/schedules/1042/clients', (r) => {
      body = r.request().postDataJSON();
      return json(r, { added: 2 });
    });
    const panel = await openAttach(page);
    await panel.locator('label').filter({ hasText: 'FAT Fresh Attach Test' }).click();
    await pickGroup(page);
    await expect(panel.getByTestId('attach-group-note'))
      .toHaveText('Added 1 from Health Group. 1 already configured, 1 already picked.');
    await expect(panel.getByTestId('attach-picks')).toContainText('Picked (2)');
    await expect(panel.getByTestId('attach-footer-status')).toHaveText('2 to attach');

    // Picks are unsaved work.
    await page.keyboard.press('Escape');
    await expectAskedOnce(page);
    await page.getByRole('button', { name: 'Keep editing' }).click();

    await panel.getByRole('button', { name: 'Remove HRAD Harbour Radiology' }).click();
    await expect(panel.getByTestId('attach-picks')).toContainText('Picked (1)');
    await panel.getByRole('button', { name: 'Attach', exact: true }).click();
    await expect(panel).toHaveCount(0);
    // Still the existing attach request with client ids.
    expect(body).toEqual({ clientIds: [1001] });
  });

  test('All except states the count first and sends every other unconfigured client', async ({ page }) => {
    let body: unknown = null;
    await page.route('**/api/v2/schedules/1042/clients', (r) => {
      body = r.request().postDataJSON();
      return json(r, { added: 1 });
    });
    const panel = await openAttach(page);
    await panel.getByTestId('attach-mode').getByText('All except').click();
    const count = panel.getByTestId('attach-all-except-count');
    await expect(count).toHaveText(/^2 clients will be configured: 4 active, 2 already configured, 0 excepted\./);
    await panel.locator('label').filter({ hasText: 'HRAD Harbour Radiology' }).click();
    await expect(count).toHaveText(/^1 client will be configured: 4 active, 2 already configured, 1 excepted\./);
    await expect(panel.getByTestId('attach-footer-status')).toHaveText('1 to attach');
    await panel.getByRole('button', { name: 'Attach', exact: true }).click();
    await expect(panel).toHaveCount(0);
    expect(body).toEqual({ clientIds: [1001] });
  });

  // FE6: All except used to be off at 200 or more clients (Urgent has 2,786).
  // It now works from the uncapped active-clients list.
  test('All except counts and sends every client past 200, and loads the list only when needed', async ({ page }) => {
    const many = Array.from({ length: 2800 }, (_, i) => ({ id: 5000 + i, name: `C${i} Client ${i}` }));
    let fetched = 0;
    await page.unroute('**/api/schedules/active-clients');
    await page.route('**/api/schedules/active-clients', (r) => { fetched++; return json(r, many); });
    let body: { clientIds: number[] } | null = null;
    await page.route('**/api/v2/schedules/1042/clients', (r) => {
      body = r.request().postDataJSON();
      return json(r, { added: 2799 });
    });
    const panel = await openAttach(page);
    await expect(panel.getByTestId('attach-footer-status')).toHaveText('Pick a client or a group first.');
    expect(fetched).toBe(0);

    await panel.getByTestId('attach-mode').getByText('All except').click();
    await expect(panel.getByTestId('attach-all-except-count'))
      .toHaveText(/^2800 clients will be configured: 2800 active, 0 already configured, 0 excepted\./);
    await panel.getByRole('searchbox').fill('Harbour');
    await panel.locator('label').filter({ hasText: 'HRAD Harbour Radiology' }).click();
    // 300 is in the search list but not in the active list: excepting it
    // must not change the count of clients that will be configured.
    await expect(panel.getByTestId('attach-footer-status')).toHaveText('2800 to attach');
    await panel.getByRole('button', { name: 'Attach', exact: true }).click();
    await expect(panel).toHaveCount(0);
    expect(body!.clientIds).toHaveLength(2800);
    expect(new Set(body!.clientIds).size).toBe(2800);
    expect(fetched).toBe(1);
  });

  test('a failed client list says so with a retry and never sends a partial all', async ({ page }) => {
    let fail = true;
    await page.unroute('**/api/schedules/active-clients');
    await page.route('**/api/schedules/active-clients', (r) =>
      fail ? r.fulfill({ status: 500, contentType: 'application/json', body: '{"message":"SqlException: timeout"}' }) : json(r, CLIENTS));
    const panel = await openAttach(page);
    await panel.getByTestId('attach-mode').getByText('All except').click();
    const err = panel.getByTestId('attach-all-error');
    await expect(err).toContainText("Couldn't load the client list");
    await expect(panel.getByText('SqlException')).toHaveCount(0);
    await expect(panel.getByRole('button', { name: 'Attach', exact: true })).toBeDisabled();
    await expect(panel.getByTestId('attach-footer-status')).toHaveText("The client list didn't load, so there is nothing to attach yet.");

    fail = false;
    await err.getByRole('button', { name: 'Retry' }).click();
    await expect(panel.getByTestId('attach-all-except-count')).toHaveText(/^2 clients will be configured: 4 active/);
    await expect(panel.getByTestId('attach-footer-status')).toHaveText('2 to attach');
  });

  test('a group member the search has not shown is named from the full list, never "Client #id"', async ({ page }) => {
    await page.unroute('**/api/schedules/client-groups*');
    await page.route('**/api/schedules/client-groups*', (r) =>
      json(r, [{ groupId: 9, name: 'Health Group', code: 'HG', clientIds: [100, 1001, 300, 7777] }]));
    await page.unroute('**/api/schedules/active-clients');
    await page.route('**/api/schedules/active-clients', (r) =>
      json(r, [...CLIENTS, { id: 7777, name: 'FAR Far Away Clinic' }]));
    const panel = await openAttach(page);
    await page.locator(ATTACH).getByLabel('Add a client group').click();
    await page.getByRole('option', { name: 'HG Health Group (4 clients)' }).click();
    const picks = panel.getByTestId('attach-picks');
    await expect(picks).toContainText('FAR Far Away Clinic');
    await expect(picks).not.toContainText('Client #');
  });

  test('a full search page says more clients are behind it', async ({ page }) => {
    await page.unroute('**/api/schedules/clients*');
    const fifty = Array.from({ length: 50 }, (_, i) => ({ id: 8000 + i, name: `S${i} Search ${i}` }));
    await page.route('**/api/schedules/clients*', (r) => json(r, fifty));
    const panel = await openAttach(page);
    await expect(panel.getByTestId('attach-search-limit'))
      .toHaveText('Showing the first 50 matches. Type a name or code to find others.');
  });
});

// ─── Zone group ───
test.describe('Zone group panel', () => {
  const ZG = '[data-drawer-panel="zone-group"]';

  async function openGroup(page: Page) {
    await page.goto('/schedules-new?tab=zonegroups');
    await page.getByText('STD regional z1&2').first().click();
    return openedPanel(page, 'zone-group');
  }

  test('has the four tabs and no Pricing, Depot limits or Active switch', async ({ page }) => {
    const panel = await openGroup(page);
    const tabs = panel.getByRole('tablist', { name: 'Group detail' }).locator('[data-testid^="pg-tab-"]');
    await expect(tabs).toHaveText([/Zones/, /Schedules using this group/, /Map/, /Polygons/]);
    await expect(panel.getByText(/Pricing|Depot limits/)).toHaveCount(0);
    await expect(panel.getByRole('switch')).toHaveCount(0);
  });

  test('clean closes on Esc; pasted text asks, and Esc on the question closes only the question', async ({ page }) => {
    let panel = await openGroup(page);
    await page.keyboard.press('Escape');
    await expect(panel).toHaveCount(0);
    await expect(page.getByText(QUESTION)).toHaveCount(0);

    panel = await openGroup(page);
    await panel.getByTestId('pg-paste-open-1').click();
    await panel.getByRole('textbox', { name: 'Paste postcodes into zone 1' }).fill('0620, 0630');
    await page.keyboard.press('Escape');
    await expectAskedOnce(page);
    await page.keyboard.press('Escape');
    await expect(page.getByText(QUESTION)).toHaveCount(0);
    await expect(panel).toBeVisible();
    await expect(panel.getByRole('textbox', { name: 'Paste postcodes into zone 1' })).toHaveValue('0620, 0630');
    await panel.getByRole('button', { name: 'Close' }).last().click();
    await expectAskedOnce(page);
    await page.getByRole('button', { name: 'Discard changes' }).click();
    await expect(page.locator(ZG)).toHaveCount(0);
  });

  test('the map fills the panel on open, after a tab change and after a width drag', async ({ page }) => {
    const panel = await openGroup(page);
    const map = panel.getByTestId('zone-map-panel');
    const fills = async () => {
      const p = (await panel.locator('[data-dialog-scroll]').boundingBox())!;
      const m = (await map.boundingBox())!;
      // Inside the panel, using most of its width, never wider.
      return m.width > p.width * 0.8 && m.x + m.width <= p.x + p.width + 1;
    };
    await panel.getByTestId('pg-tab-map').click();
    await expect(map).toBeVisible();
    await expect.poll(fills).toBe(true);

    await panel.getByTestId('pg-tab-polygons').click();
    await panel.getByTestId('pg-tab-map').click();
    await expect.poll(fills).toBe(true);

    const before = (await panel.boundingBox())!.width;
    const handle = panel.getByRole('separator');
    const h = (await handle.boundingBox())!;
    await page.mouse.move(h.x + h.width / 2, h.y + h.height / 2);
    await page.mouse.down();
    await page.mouse.move(h.x - 200, h.y + h.height / 2, { steps: 5 });
    await page.mouse.up();
    await expect.poll(async () => (await panel.boundingBox())!.width).toBeGreaterThan(before + 100);
    await expect.poll(fills).toBe(true);
  });
});

// ─── Zone group edit form (ZoneGroupsTab) ───
test.describe('Zone group edit panel', () => {
  async function openEdit(page: Page) {
    await page.goto('/schedules-new?tab=zonegroups');
    await page.getByRole('button', { name: 'Row actions' }).first().click();
    await page.getByRole('menuitem', { name: 'Edit' }).click();
    return openedPanel(page, 'zone-group-edit');
  }

  test('unchanged closes on Cancel without asking', async ({ page }) => {
    const panel = await openEdit(page);
    await panel.getByRole('button', { name: 'Cancel' }).click();
    await expect(panel).toHaveCount(0);
    await expect(page.getByText(QUESTION)).toHaveCount(0);
  });

  test('a changed name asks on Esc; Save sends the same body as before', async ({ page }) => {
    let body: Record<string, unknown> | null = null;
    await page.route('**/api/territory/postcode-groups/54', (r) => {
      if (r.request().method() !== 'PUT') return r.fallback();
      body = r.request().postDataJSON() as Record<string, unknown>;
      return json(r, { ...GROUP_54, name: body.name });
    });
    const panel = await openEdit(page);
    const name = panel.getByRole('textbox').first();
    await name.fill('STD regional renamed');
    await page.keyboard.press('Escape');
    await expectAskedOnce(page);
    await page.getByRole('button', { name: 'Keep editing' }).click();
    await panel.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(panel).toHaveCount(0);
    await expect(page.getByText(QUESTION)).toHaveCount(0);
    expect(body).toEqual({ name: 'STD regional renamed', depotId: 1, clientId: null, clientCode: null });
  });
});

// ─── Schedules list header at 1366 ───
test.describe('Schedules list at 1366 px', () => {
  test.use({ viewport: { width: 1366, height: 768 } });

  test('AutoBook and Actions headers fit their columns and do not touch', async ({ page }) => {
    await page.goto('/schedules-new');
    const head = (name: string) => page.getByRole('columnheader', { name, exact: true });
    await expect(head('AutoBook')).toBeVisible();
    for (const name of ['Active', 'AutoBook', 'Actions']) {
      const fits = await head(name).evaluate((th) => {
        const r = document.createRange();
        r.selectNodeContents(th);
        const text = r.getBoundingClientRect();
        const cell = th.getBoundingClientRect();
        const pad = parseFloat(getComputedStyle(th).paddingRight);
        return text.right <= cell.right - pad + 0.5;
      });
      expect(fits, `${name} header text stays inside its cell`).toBe(true);
    }
    // No sideways scroll on the page at 1366.
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  });
});

// ─── URL-backed controls (FE6) ───
// React Router 7 applies a URL change inside a transition, so a control that
// read its value straight from the URL kept the old value after the click and
// a radio undid its own tick (zone-group-delete 184). Each check reads the
// input in the same task as the click, before any transition can land.
test.describe('URL-backed controls answer on the click', () => {
  const clickAndRead = (page: Page, labelText: string) => page.evaluate((text) => {
    const label = [...document.querySelectorAll('label')].find((l) => l.textContent?.trim() === text);
    if (!label) throw new Error(`no label ${text}`);
    label.click();
    const input = (label.htmlFor ? document.getElementById(label.htmlFor) : label.querySelector('input')) as HTMLInputElement | null;
    return input?.checked ?? null;
  }, labelText);

  test('the Postcodes radio is ticked on the click, the URL holds it, and Back and a link still set it', async ({ page }) => {
    await page.goto('/schedules-new?tab=zonegroups');
    await expect(page.getByRole('radio', { name: 'Postcode Groups' })).toBeChecked();
    expect(await clickAndRead(page, 'Postcodes')).toBe(true);
    await expect.poll(() => new URL(page.url()).searchParams.get('view')).toBe('zones');

    // A URL change from outside wins over the last click: a new entry without
    // view, then Back to the entry that has it.
    await page.evaluate(() => {
      window.history.pushState(window.history.state, '', '/schedules-new?tab=zonegroups');
      window.dispatchEvent(new PopStateEvent('popstate', { state: window.history.state }));
    });
    await expect(page.getByRole('radio', { name: 'Postcode Groups' })).toBeChecked();
    await page.goBack();
    await expect(page.getByRole('radio', { name: /^Postcodes$/ })).toBeChecked();

    await page.goto('/schedules-new?tab=zonegroups&view=zones');
    await expect(page.getByRole('radio', { name: /^Postcodes$/ })).toBeChecked();
  });

  test('a URL that comes back before the click has settled wins over the click', async ({ page }) => {
    await page.goto('/schedules-new?tab=zonegroups');
    await expect(page.getByRole('radio', { name: 'Postcode Groups' })).toBeChecked();
    // Leave in the same task the URL is written, before React shows the click.
    // The search text ends where it began, so only the location itself changed.
    await page.evaluate(() => {
      const { history } = window;
      const replace = history.replaceState.bind(history);
      history.replaceState = (state, title, url) => {
        replace(state, title, url);
        if (!String(url).includes('view=zones')) return;
        history.replaceState = replace;
        queueMicrotask(() => {
          history.pushState({ ...history.state, key: 'back' }, '', '/schedules-new?tab=zonegroups');
          window.dispatchEvent(new PopStateEvent('popstate', { state: history.state }));
        });
      };
      [...document.querySelectorAll('label')].find((l) => l.textContent?.trim() === 'Postcodes')!.click();
    });
    await expect.poll(() => new URL(page.url()).search).toBe('?tab=zonegroups');
    await expect(page.getByRole('radio', { name: 'Postcode Groups' })).toBeChecked();
  });

  test('the Active filter shows Inactive on the click and keeps it in the URL', async ({ page }) => {
    await page.goto('/schedules-new');
    await expect(page.getByTestId('schedules-active-filter')).toBeVisible();
    expect(await clickAndRead(page, 'Inactive')).toBe(true);
    await expect.poll(() => new URL(page.url()).searchParams.get('active')).toBe('inactive');
  });
});

test('a schedule turned off in the list opens as off, even when it was opened just before', async ({ page }) => {
  await stubAll(page);
  let isActive = true;
  await page.route('**/api/v2/schedules?**', (r) => json(r, { rows: [{ ...ROW, isActive }], total: 1, page: 0, pageSize: 0 }));
  await page.route('**/api/v2/schedules/1042', (r) => json(r, { ...DETAIL, isActive }));
  await page.route('**/api/v2/schedules/1042/is-active', (r) => {
    isActive = (r.request().postDataJSON() as { isActive: boolean }).isActive;
    return json(r, { isActive });
  });
  await page.goto('/schedules-new?active=all');
  const drawerSwitch = page.getByRole('dialog').getByRole('switch', { name: /^Active/ });

  await page.getByText(ROW.name, { exact: true }).click();
  await expect(drawerSwitch).toBeChecked();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);

  await page.getByRole('switch', { name: `Active: ${ROW.name}` }).click({ force: true });
  await page.getByRole('button', { name: 'Turn off', exact: true }).click();
  await expect.poll(() => isActive).toBe(false);
  await expect(page.getByRole('dialog')).toHaveCount(0);

  await page.getByText(ROW.name, { exact: true }).click();
  await expect(drawerSwitch).toBeVisible();
  await expect(drawerSwitch).not.toBeChecked();
});

test('a drawer opened while a list switch is still saving waits for the new value', async ({ page }) => {
  await stubAll(page);
  let isActive = false;
  let autoBook = false;
  let release: () => void = () => {};
  const held = async () => { await new Promise<void>((done) => { release = done; }); };
  await page.route('**/api/v2/schedules?**', (r) => json(r, { rows: [{ ...ROW, isActive, autoBook }], total: 1, page: 0, pageSize: 0 }));
  await page.route('**/api/v2/schedules/1042', (r) => json(r, { ...DETAIL, isActive, autoBook }));
  await page.route('**/api/v2/schedules/1042/is-active', async (r) => { await held(); isActive = true; return json(r, { isActive }); });
  await page.route('**/api/schedules/auto-book?**', async (r) => { await held(); autoBook = true; return json(r, { autoBook }); });
  await page.goto('/schedules-new?active=all');
  const dialog = page.getByRole('dialog');
  const active = dialog.getByRole('switch', { name: /^Active/ });
  const book = dialog.getByRole('checkbox', { name: /^Book immediately/ });
  const open = () => page.getByText(ROW.name, { exact: true }).click();
  const close = async () => { await page.keyboard.press('Escape'); await expect(dialog).toHaveCount(0); };

  // Opened once, so the old detail is cached.
  await open();
  await expect(active).not.toBeChecked();
  await expect(book).not.toBeChecked();
  await close();

  for (const [name, control] of [[`Active: ${ROW.name}`, active], [`AutoBook: ${ROW.name}`, book]] as const) {
    const sent = page.waitForRequest((q) => q.method() === 'POST' && /is-active|auto-book/.test(q.url()));
    await page.getByRole('switch', { name }).click({ force: true });
    await sent;
    await open();
    await expect(dialog).toBeVisible();
    await expect(control).toHaveCount(0);
    release();
    await expect(control).toBeChecked();
    await close();
  }
});

test('the configured client cards keep their buttons and date readable at 1366 px', async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 768 });
  await stubAll(page);
  await page.goto('/schedules-new');
  await page.getByText(ROW.name, { exact: true }).click();
  const dialog = page.getByRole('dialog');

  await dialog.getByRole('tab', { name: 'Clients' }).click();
  const card = dialog.getByRole('listitem').filter({ hasText: 'MedLab Central' });
  for (const name of ['Configure override', 'Remove']) {
    const button = card.getByRole('button', { name, exact: true });
    await expect(button).toBeVisible();
    // A squeezed button hides its label, so compare the label with its box.
    const cut = await button.evaluate((b) =>
      [b, ...b.querySelectorAll('*')].some((e) => e.scrollWidth > e.clientWidth + 1 && e.clientWidth > 0));
    expect(cut, `${name} is cut off`).toBe(false);
  }
  const since = await card.getByText(/^since /).boundingBox();
  expect(since!.height).toBeLessThan(26);
});

test('the Route heading carries no developer note', async ({ page }) => {
  await stubAll(page);
  await page.goto('/schedules-new');
  await page.getByText(ROW.name, { exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('heading', { name: 'Route', exact: true })).toBeVisible();
  await expect(dialog.getByText(/leg builder|\/api\//)).toHaveCount(0);
});

test('opening the schedule drawer leaves the resize handle unfocused, and Tab still reaches it', async ({ page }) => {
  await stubAll(page);
  await page.goto('/schedules-new');
  await page.getByText(ROW.name, { exact: true }).click();
  const dialog = page.getByRole('dialog');
  const handle = dialog.getByRole('separator');
  await expect(dialog.getByRole('heading', { name: 'Route', exact: true })).toBeVisible();
  // Focus is inside the panel (Esc and Tab work), on nothing that draws a ring.
  await expect.poll(() => dialog.evaluate((d) => d.contains(document.activeElement))).toBe(true);
  await expect(handle).not.toBeFocused();
  await page.keyboard.press('Tab');
  await expect(handle).toBeFocused();
});

test('a new schedule opens with the cursor in Name', async ({ page }) => {
  await stubAll(page);
  await page.goto('/schedules-new');
  await page.getByRole('button', { name: /New Schedule/ }).click();
  await expect(page.getByRole('dialog').getByPlaceholder('AKL > CHCH Pre 10am Medical')).toBeFocused();
});

/** Records the panel's left edge on every frame until `stop()`. */
async function recordPanel(page: Page, panelKey: string) {
  await page.evaluate((key) => {
    const w = window as unknown as { __xs: number[]; __stop: boolean };
    w.__xs = [];
    w.__stop = false;
    const tick = () => {
      const el = document.querySelector(`[data-drawer-panel="${key}"]`);
      if (el) w.__xs.push(Math.round(el.getBoundingClientRect().left));
      if (!w.__stop) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }, panelKey);
  return () => page.evaluate(() => {
    const w = window as unknown as { __xs: number[]; __stop: boolean };
    w.__stop = true;
    return w.__xs;
  });
}

test('the zone group panel slides in and out like the schedule panel', async ({ page }) => {
  await stubAll(page);
  for (const [url, row, key] of [
    ['/schedules-new', ROW.name, 'schedule'],
    ['/schedules-new?tab=zonegroups', 'STD regional z1&2', 'zone-group'],
  ] as const) {
    await page.goto(url);
    const target = page.getByText(row, { exact: true }).first();
    await expect(target).toBeVisible();
    const panelKey = key === 'schedule' ? await (async () => {
      await target.click();
      const k = await page.getByRole('dialog').getAttribute('data-drawer-panel');
      await page.keyboard.press('Escape');
      await expect(page.getByRole('dialog')).toHaveCount(0);
      return k!;
    })() : key;
    const panel = page.locator(`[data-drawer-panel="${panelKey}"]`);

    let stop = await recordPanel(page, panelKey);
    await target.click();
    await expect(panel).toBeVisible();
    await page.waitForTimeout(600);
    const opening = await stop();
    const rest = opening[opening.length - 1];
    expect(Math.max(...opening), `${key} slides in`).toBeGreaterThan(rest + 100);

    stop = await recordPanel(page, panelKey);
    await page.keyboard.press('Escape');
    await expect(panel).toHaveCount(0);
    expect(Math.max(...await stop()), `${key} slides out`).toBeGreaterThan(rest + 100);
  }
});

test('a zone group reopens fresh, and Edit details moves the focus into the edit panel', async ({ page }) => {
  await stubAll(page);
  await page.goto('/schedules-new?tab=zonegroups');
  const row = page.getByText('STD regional z1&2').first();
  const panel = page.locator('[data-drawer-panel="zone-group"]');
  await row.click();
  await panel.getByTestId('pg-tab-polygons').click();
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
  await row.click();
  await expect(panel.getByTestId('pg-tab-zones')).toHaveAttribute('aria-selected', 'true');

  await panel.getByRole('button', { name: 'Edit details' }).click();
  await expect(panel).toHaveCount(0);
  const edit = page.locator('[data-drawer-panel="zone-group-edit"]');
  await expect(edit).toBeVisible();
  await page.waitForTimeout(400);
  expect(await edit.evaluate((d) => d.contains(document.activeElement))).toBe(true);
  await page.keyboard.press('Escape');
  await expect(edit).toHaveCount(0);
});

test.describe('New bundle panel', () => {
  const NAME = 'AKL medical overnight bundle';

  async function openNewBundle(page: Page) {
    await page.goto('/schedules-new');
    await page.getByRole('tab', { name: /^Schedule Bundles\b/ }).click();
    await page.getByRole('button', { name: '+ New bundle' }).click();
    return openedPanel(page, 'new-bundle');
  }

  test('an empty panel closes straight away; typed text asks once on Esc, X and Cancel', async ({ page }) => {
    let panel = await openNewBundle(page);
    await page.keyboard.press('Escape');
    await expect(panel).toHaveCount(0);
    await expect(page.getByText(QUESTION)).toHaveCount(0);

    await page.getByRole('button', { name: '+ New bundle' }).click();
    panel = await openedPanel(page, 'new-bundle');
    await panel.getByPlaceholder(NAME).fill('Half typed');

    await page.keyboard.press('Escape');
    await expectAskedOnce(page);
    await page.getByRole('button', { name: 'Keep editing' }).click();
    await expect(panel.getByPlaceholder(NAME)).toHaveValue('Half typed');

    await panel.getByRole('button', { name: 'Close' }).click();
    await expectAskedOnce(page);
    await page.getByRole('button', { name: 'Keep editing' }).click();

    await panel.getByRole('button', { name: 'Cancel' }).click();
    await expectAskedOnce(page);
    await page.getByRole('button', { name: 'Discard changes' }).click();
    await expect(panel).toHaveCount(0);

    // Discarded text is gone the next time the panel opens.
    await page.getByRole('button', { name: '+ New bundle' }).click();
    panel = await openedPanel(page, 'new-bundle');
    await expect(panel.getByPlaceholder(NAME)).toHaveValue('');
  });

  test('creating sends the same payload, asks nothing, lists the new bundle and opens it', async ({ page }) => {
    let created: unknown = null;
    await page.route('**/api/v2/schedule-bundles', (r) => {
      if (r.request().method() === 'POST') {
        created = r.request().postDataJSON();
        return json(r, { bundleId: 2 });
      }
      return json(r, created
        ? [BUNDLE_ROW, { ...BUNDLE_ROW, bundleId: 2, name: 'Chilled midweek' }]
        : [BUNDLE_ROW]);
    });
    await page.route('**/api/v2/schedule-bundles/2', (r) => json(r, {
      bundleId: 2, name: 'Chilled midweek', description: null, isActive: true, members: [], clients: [],
    }));
    const panel = await openNewBundle(page);
    await panel.getByPlaceholder(NAME).fill(' Chilled midweek ');
    await panel.getByRole('button', { name: 'Create bundle' }).click();

    await expect(panel).toHaveCount(0);
    await expect(page.getByText(QUESTION)).toHaveCount(0);
    expect(created).toEqual({ name: 'Chilled midweek', scheduleIds: [] });
    await expect(page.locator('tbody').getByText('Chilled midweek', { exact: true })).toBeVisible();
    const opened = await openedPanel(page, 'bundle');
    await expect(opened.getByText('Chilled midweek', { exact: true })).toBeVisible();
  });
});
