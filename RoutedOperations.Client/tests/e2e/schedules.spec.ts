import { test, expect, type Route } from '@playwright/test';

// E2E smoke test for the Schedules module (group-shaped model). Verifies:
//   1. /schedules mounts four tabs (NZ default: Schedules / Zones / Postcode Groups / Depots)
//      US tenant swaps labels to Zip Groups + Locations respectively.
//   2. Schedules tab shows one row per GROUP with day chips + junction counts
//   3. Add Schedule opens the full-body modal with the per-day window
//      table + clients + postcodes + polygons + linehauls sections
//   4. Row click opens edit populated for that group
//   5. Zones tab (NZ + US)
//   6. Zone Groups tab (postcode groups + US zone groups/names)
//   7. Depots tab with show-inactive toggle
//
// All API calls mocked so no DB is needed.

const LOOKUPS = {
  depots: [
    { id: 1, name: 'Auckland' },
    { id: 2, name: 'Wellington' },
    { id: 3, name: 'Christchurch' },
  ],
  speeds: [{ id: 1, name: 'Standard' }, { id: 2, name: 'Express' }],
  couriers: [{ id: 1, name: 'C01 Alice' }],
  clients: [
    { id: 100, name: 'ACME Foods (ACME)' },
    { id: 200, name: 'Beta Corp (BETA)' },
    { id: 300, name: 'Gamma Ltd (GAMMA)' },
  ],
  dropOffLocations: [{ id: 1, name: 'Auckland Airport Hub', depotId: 1 }],
  postcodeGroups: [
    { id: 10, name: 'Metro AKL', depotId: 1, clientId: null },
    { id: 11, name: 'Metro WLG', depotId: 2, clientId: null },
  ],
  linehaulRuns: [{ id: 100, runName: 'AKL-WLG overnight', fromDepotId: 1, toDepotId: 2, startTime: '19:00', despatchTime: '21:00', courierId: 1 }],
  zoneNumbers: [1, 2, 3, 4, 5],
  storageStates: [{ id: 0, label: 'None' }, { id: 1, label: 'Ambient' }],
  deliveryStates: [{ id: 0, label: 'None' }, { id: 1, label: 'Ambient' }],
  pickupBoxDiscounts: [{ id: 0, label: 'None' }],
};

// Full DETAIL shape - returned from /api/schedules/detail on row click.
const SAMPLE_GROUP_DETAIL = {
  scheduleId: 1,
  name: 'NZ Standard',
  legacyClientId: null,
  legacyClientCode: null,
  regionId: 1, regionName: 'Auckland',
  pickupDepotId: 1, pickupDepotName: 'Auckland',
  speedId: 1, speedName: 'Standard',
  parentSpeedId: null, parentSpeedName: null,
  postcodeGroupId: 10, postcodeGroupName: 'Metro AKL',
  pickupPostcodeGroupId: null, pickupPostcodeGroupName: null,
  pickupRatingSpeed: null,
  autoBook: true, bookPickup: true, applyPickupCutoff: false, pickupCutoff: null,
  storageState: null, deliveryState: null, pickupBoxDiscount: null,
  dropOffLocationId: null, dropOffLocationName: null,
  description: 'Nationwide overnight',
  // Five day-windows with per-day absolute cutoff pair (F11 Phase C,
  // 2026-09-24 - replaces integer cutoffHours). Monday cutoff is a
  // 15:00 same-day; other days use a 04:00 same-day cutoff so the
  // "Mon differs from other days" summary shape stays exercised.
  dayWindows: [
    { id: 1, dayOfWeek: 1, startTime: '08:00', endTime: '17:00', cutoffDay: 1, cutoffTime: '15:00' },
    { id: 2, dayOfWeek: 2, startTime: '08:00', endTime: '17:00', cutoffDay: 2, cutoffTime: '04:00' },
    { id: 3, dayOfWeek: 3, startTime: '08:00', endTime: '17:00', cutoffDay: 3, cutoffTime: '04:00' },
    { id: 4, dayOfWeek: 4, startTime: '08:00', endTime: '17:00', cutoffDay: 4, cutoffTime: '04:00' },
    { id: 5, dayOfWeek: 5, startTime: '08:00', endTime: '17:00', cutoffDay: 5, cutoffTime: '04:00' },
  ],
  zones: [
    { id: 1, scheduleId: 1, zone: 1, active: true },
    { id: 2, scheduleId: 1, zone: 2, active: true },
  ],
  linehauls: [{
    id: 1, name: 'AKL-WLG', active: true, amount: 25, amountPercentage: 0,
    fromDepotId: 1, toDepotId: 2, minutes: 600, linehaulRunId: 100,
    insertToBulk: true, applyDiscount: false, applyAddOnPercentage: false,
    weekDay: [1, 1, 1, 1, 1, 0, 0], departureAdvanceDays: 0,
    fromClientAddress: false, dropOffLocationId: null, speedId: null, speedName: null,
  }],
  clientIds: [100, 200],
  clientCodes: ['ACME', 'BETA'],  // resolved client codes for display
  clientNames: ['Acme Logistics Ltd', 'Beta Freight Co'],
  clientLinkedUtcs: ['2026-09-01T00:00:00Z', '2026-09-05T00:00:00Z'],
  postcodeIds: [1010, 6011],
  polygonIds: [500],
};

// SUMMARY shape - what /api/schedules returns. SchedulesTab consumes
// this list; its `clientCount`, `postcodeCount`, `polygonCount`, and
// `activeDays`/`activeZonesCount` render on the row.
const SAMPLE_GROUPS = [
  {
    scheduleId: 1,
    name: 'NZ Standard',
    legacyClientId: null,
    legacyClientCode: null,
    regionId: 1, regionName: 'Auckland',
    pickupDepotId: 1, pickupDepotName: 'Auckland',
    speedId: 1, speedName: 'Standard',
    activeDays: [1, 2, 3, 4, 5],
    activeZonesCount: 2,
    clientCount: 2,
    postcodeCount: 2,
    polygonCount: 1,
    autoBook: true,
    hasActiveLinehaul: true,
    linkedClientCodes: ['ACME', 'BETA'],
    baseScheduleId: null,
    description: 'Nationwide overnight',
    windowStart: '08:00',
    windowEnd: '17:00',
    overrideCount: 0,
    routeCount: 0,
    linehaulHint: null,
  },
];

const SAMPLE_POLYGONS = [
  { polygonId: 500, name: 'Auckland CBD', sourceType: 0, sourceCode: null,
    centroidLatitude: -36.85, centroidLongitude: 174.76, active: true,
    points: [], attachedRouteCount: 2, attachedRoutes: [],
    partiallyIncludedZips: null,
    createdUtc: '2026-01-01T00:00:00Z', createdBy: 'kev',
    lastModifiedUtc: null, updatedBy: null,
    zoneNameId: null, postcodeGroupId: null, attachedScheduleNames: [] },
  { polygonId: 501, name: 'Wellington CBD', sourceType: 0, sourceCode: null,
    centroidLatitude: -41.29, centroidLongitude: 174.77, active: true,
    points: [], attachedRouteCount: 0, attachedRoutes: [],
    partiallyIncludedZips: null,
    createdUtc: '2026-01-01T00:00:00Z', createdBy: 'kev',
    lastModifiedUtc: null, updatedBy: null,
    zoneNameId: null, postcodeGroupId: null, attachedScheduleNames: [] },
];

const TERRITORY_NZ = {
  countryCode: 'NZ',
  depots: [
    { id: 1, name: 'Auckland', active: true },
    { id: 2, name: 'Wellington', active: true },
    { id: 3, name: 'Christchurch', active: false },
  ],
  postcodeGroups: [
    { id: 10, name: 'Metro AKL', depotId: 1, depotName: 'Auckland', clientId: null, clientCode: null, postcodeCount: 45 },
  ],
  nzPostcodes: [{ id: 1, postCode: 1010, zone: 1, depotId: 1, depotName: 'Auckland', postcodeGroupId: 10, postcodeGroupName: 'Metro AKL', fromSiteId: 0, name: 'AKL CBD', fromLatLng: '-36.85,174.76' }],
  usZipZones: [],
  zoneNames: [],
  zoneGroups: [],
};

async function stubApis(page: import('@playwright/test').Page, opts: {
  tenant?: 'NZ' | 'US',
  groups?: any[],
} = {}) {
  const tenant = opts.tenant ?? 'NZ';
  const territory = tenant === 'US'
    ? { ...TERRITORY_NZ, countryCode: 'US', nzPostcodes: [], usZipZones: [
        { id: 1, zip: '90001', zoneNumber: 1, zoneNameId: 1, zoneName: 'LA Metro', zoneGroupId: 1, zoneGroupName: 'West Coast', postcodeGroupId: null, postcodeGroupName: null, applyCongestion: true },
      ], zoneNames: [{ id: 1, name: 'LA Metro', zoneGroupId: 1, zoneGroupName: 'West Coast', locationId: 1, locationName: 'Los Angeles', zipCount: 12 }], zoneGroups: [{ id: 1, name: 'West Coast', clearListAreaId: null, zoneNameCount: 3 }] }
    : TERRITORY_NZ;

  const scheduleHandler = (route: Route) =>
    route.fulfill({ status: 200, contentType: 'application/json',
      body: JSON.stringify({ response: opts.groups ?? SAMPLE_GROUPS }) });
  await page.route('**/api/schedules', scheduleHandler);
  await page.route('**/api/schedules?**', scheduleHandler);
  // Row-click + Copy... both call scheduleService.detail(scheduleId)
  // which hits GET /api/schedules/detail?scheduleId=1. Serve the DETAIL
  // shape so the edit / copy modal receives dayWindows + linehauls etc.
  await page.route('**/api/schedules/detail**', (route: Route) =>
    route.fulfill({ status: 200, contentType: 'application/json',
      body: JSON.stringify({ response: SAMPLE_GROUP_DETAIL }) }));
  await page.route('**/api/schedules/lookups', (route: Route) =>
    route.fulfill({ status: 200, contentType: 'application/json',
      body: JSON.stringify({ response: LOOKUPS }) }));
  // Server-side client search endpoint. Returns the same seeded
  // clients list; empty q returns full list (browse), non-empty q
  // returns a substring-filtered subset. Enough to satisfy the
  // debounced picker behaviour without a full LIKE emulation.
  await page.route('**/api/schedules/clients*', (route: Route) => {
    const url = new URL(route.request().url());
    const q = (url.searchParams.get('q') ?? '').toLowerCase();
    const hits = q
      ? LOOKUPS.clients.filter((c) => (c.name ?? '').toLowerCase().includes(q))
      : LOOKUPS.clients;
    return route.fulfill({ status: 200, contentType: 'application/json',
      body: JSON.stringify({ response: hits }) });
  });
  await page.route('**/api/bulk-polygons', (route: Route) =>
    route.fulfill({ status: 200, contentType: 'application/json',
      body: JSON.stringify({ response: SAMPLE_POLYGONS }) }));
  await page.route('**/api/territory/bootstrap', (route: Route) =>
    route.fulfill({ status: 200, contentType: 'application/json',
      body: JSON.stringify({ response: territory }) }));
  await page.route('**/api/territory/depots', (route: Route) =>
    route.fulfill({ status: 200, contentType: 'application/json',
      body: JSON.stringify({ response: territory.depots }) }));
}

test.describe('Schedules module - group-shaped model + junctions', () => {
  test('renders four tabs with the Configurator visual style', async ({ page }) => {
    await stubApis(page);
    await page.goto('/schedules');

    // Default tenant in the dev index.html is NZ. Tab labels use the
    // NZ vocabulary (Postcode Groups + Depots) - US tenant would show
    // "Zip Groups" + "Locations" instead.
    await expect(page.getByRole('button', { name: 'Schedules', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Zones', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Postcode Groups', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Depots', exact: true })).toBeVisible();

    await page.screenshot({ path: 'test-results/schedules-tab-schedules.png', fullPage: true });
  });

  test('Schedules tab shows GROUPED rows with junction counts', async ({ page }) => {
    await stubApis(page);
    await page.goto('/schedules');

    // One row for the "NZ Standard" group (not 5 rows).
    const nameCells = page.getByRole('cell', { name: 'NZ Standard' });
    await expect(nameCells).toHaveCount(1);

    // Junction count cells - clients=2, postcodes=2, polygons=1, zones=2.
    // Assert via row scoping so we hit the right row.
    const row = page.getByRole('row').filter({ hasText: 'NZ Standard' });
    await expect(row.getByText('2', { exact: true }).first()).toBeVisible();

    // Cyan pill + client filter + search present.
    await expect(page.getByRole('button', { name: '+ Add Schedule' })).toBeVisible();
    // Filter is now by client CODE (e.g. "ACME"), not id.
    await expect(page.getByPlaceholder('Client Code')).toBeVisible();

    // Auto-book pill shows "On".
    await expect(page.getByRole('button', { name: 'On', exact: true })).toBeVisible();
  });

  test('Add Schedule opens modal with per-day window table + junction pickers', async ({ page }) => {
    await stubApis(page);
    await page.goto('/schedules');

    await page.getByRole('button', { name: '+ Add Schedule' }).click();
    await expect(page.getByRole('heading', { name: 'New schedule' })).toBeVisible();

    // All eight section headings from the group modal.
    for (const title of [
      'Schedule', 'Collection', 'Active Days & Window',
      'Clients', 'Postcodes', 'Coverage Polygons',
      'Linehaul Legs', 'Delivery', 'Notes',
    ]) {
      await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible();
    }

    // Day-window table: 7 rows, one per weekday. Assert the weekday
    // labels are present as row cells.
    for (const day of ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']) {
      await expect(page.getByRole('cell', { name: day, exact: true })).toBeVisible();
    }

    // Client picker shows all three seeded clients.
    await expect(page.getByText('ACME Foods (ACME)')).toBeVisible();
    await expect(page.getByText('Beta Corp (BETA)')).toBeVisible();

    // Polygon picker shows the seeded polygons.
    await expect(page.getByText('Auckland CBD')).toBeVisible();

    // Footer buttons.
    await expect(page.getByRole('button', { name: 'Cancel' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Create' })).toBeVisible();

    await page.screenshot({ path: 'test-results/schedules-new-modal.png', fullPage: true });
    await page.getByRole('button', { name: 'Cancel' }).click();
  });

  test('Row-click opens edit modal populated with group data', async ({ page }) => {
    await stubApis(page);
    await page.goto('/schedules');

    await page.getByRole('cell', { name: 'NZ Standard' }).click();
    await expect(page.getByRole('heading', { name: 'Edit "NZ Standard"' })).toBeVisible();

    // Existing group has 5 active weekday windows - Mon-Fri rows in the
    // day-window table, each showing its seeded start/end and cutoff.
    //
    // F11 Phase C (2026-09-24) replaced the integer cutoffHours input with an
    // absolute (cutoffDay, cutoffTime) pair, and this legacy modal renders
    // that pair READ-ONLY - editing moved to the Schedules NEW modal. The
    // assertion here still looked for the removed number input, so it had
    // been failing ever since; the seed data at the top of this file was
    // updated for the new shape at the time but this expectation was not.
    // Matched on the row's ACCESSIBLE NAME, not hasText. Two things make
    // the obvious selector wrong: the linehaul table's header row also
    // contains "Mon" (a column per weekday), so a bare hasText: 'Mon'
    // trips strict mode; and anchoring with ^ on the row's text content
    // fails because that content carries leading whitespace from the cell
    // markup. The accessible name flattens to "Mon 08:00 17:00 Mon 15:00".
    const monRow = page.getByRole('row', { name: /^Mon 08:00/ });
    // Seeded Monday window: 08:00-17:00, cutoff Mon 15:00.
    //
    // Start/end are <input type="time">, so their values live in the
    // element value and NOT in the row's text content - the row reads as
    // "MonMon 15:00". Assert them with toHaveValue; only the read-only
    // cutoff summary is real text.
    const monTimes = monRow.locator('input[type="time"]');
    await expect(monTimes).toHaveCount(2);
    await expect(monTimes.nth(0)).toHaveValue('08:00');
    await expect(monTimes.nth(1)).toHaveValue('17:00');
    await expect(monRow).toContainText('Mon 15:00');
    // And the cutoff really is read-only now - no editable control here.
    await expect(monRow.getByRole('spinbutton')).toHaveCount(0);

    await page.keyboard.press('Escape');
  });

  test('Zones tab renders NZ postcode grid', async ({ page }) => {
    await stubApis(page, { tenant: 'NZ' });
    await page.goto('/schedules');
    await page.getByRole('button', { name: 'Zones', exact: true }).click();
    await expect(page.getByText('NZ', { exact: true })).toBeVisible();
    await expect(page.getByRole('cell', { name: '1010' })).toBeVisible();
  });

  test('Zone Groups tab shows three sub-grids under US tenant', async ({ page }) => {
    await stubApis(page, { tenant: 'US' });
    await page.goto('/schedules');
    await page.getByRole('button', { name: 'Postcode Groups', exact: true }).click();
    await expect(page.locator('p').getByText('Postcode Groups', { exact: true })).toBeVisible();
    await expect(page.locator('p').getByText('US Zone Groups', { exact: true })).toBeVisible();
    await expect(page.locator('p').getByText('US Zone Names', { exact: true })).toBeVisible();
  });

  test('Copy... opens copy modal seeded with source + client bindings', async ({ page }) => {
    await stubApis(page);
    // Mock the copy endpoint - returns a modified copy of the seed group.
    await page.route('**/api/schedules/copy', (route: Route) => {
      const copyOfSample = { ...SAMPLE_GROUP_DETAIL, name: 'NZ Standard (copy)' };
      return route.fulfill({ status: 200, contentType: 'application/json',
        body: JSON.stringify({ response: copyOfSample }) });
    });

    await page.goto('/schedules');

    // Open the row-actions kebab menu on the seeded schedule.
    await page.getByRole('button', { name: 'Row actions' }).first().click();
    await page.getByRole('menuitem', { name: 'Copy...' }).click();

    // Copy modal is open.
    await expect(page.getByRole('heading', { name: 'Copy schedule - NZ Standard' })).toBeVisible();
    // Copy From section shows the source's clients (ACME + BETA seeded).
    await expect(page.getByText('ACME').first()).toBeVisible();
    await expect(page.getByText('BETA').first()).toBeVisible();
    // New name defaults to "<source> (copy)". The only input with that
    // value; assert on the value directly (label isn't htmlFor-linked
    // so getByRole('textbox', { name }) can't pick it up).
    await expect(page.locator('input[value="NZ Standard (copy)"]')).toBeVisible();
    // Create copy button visible.
    await expect(page.getByRole('button', { name: 'Create Copy' })).toBeVisible();

    await page.getByRole('button', { name: 'Create Copy' }).click();
    // On success the modal closes + the copy opens in edit mode.
    await expect(page.getByRole('heading', { name: 'Edit "NZ Standard (copy)"' })).toBeVisible();
  });

  test('Depots tab lists depots read-only with show-inactive toggle', async ({ page }) => {
    await stubApis(page, { tenant: 'NZ' });
    await page.goto('/schedules');
    await page.getByRole('button', { name: 'Depots', exact: true }).click();
    await expect(page.getByRole('cell', { name: 'Auckland' })).toBeVisible();
    await expect(page.getByRole('cell', { name: 'Christchurch' })).not.toBeVisible();

    await page.getByLabel('Show inactive').check();
    await expect(page.getByRole('cell', { name: 'Christchurch' })).toBeVisible();
    await expect(page.getByText('Inactive', { exact: true })).toBeVisible();

    // Depots tab now inlines the on/off toggle; full CRUD still lives
    // in AdminManager. Assertion matches the current footnote copy.
    await expect(page.getByText(/stays in the AdminManager/i)).toBeVisible();
  });
});

// F4 (Marcus, 16 Nov release, step 7; ZG3): re-upload a zone group export.
// The diff itself is server-side and unit tested in ZoneGroupCsvImportTests;
// these pin the screen: the preview shows only what the file changes, a bad
// row is named with no way to apply, and after Apply the list and the map
// both reload from the server.
test.describe('Zone group CSV re-upload (F4)', () => {
  const ok = (route: Route, response: unknown) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ response }) });

  async function openGroup(page: import('@playwright/test').Page) {
    // Server state for group 10: 1011 starts in zone 1.
    const rows = [
      { id: 1, code: '1010', zone: 1, suburb: 'Auckland Central' },
      { id: 2, code: '1011', zone: 1, suburb: 'Ponsonby' },
      { id: 3, code: '1024', zone: 2, suburb: 'Mt Eden, Auckland' },
    ];
    const calls = { map: 0, apply: [] as any[] };
    await stubApis(page);
    await page.route('**/api/territory/bootstrap', (route: Route) => ok(route, {
      ...TERRITORY_NZ,
      postcodeGroups: [{ ...TERRITORY_NZ.postcodeGroups[0], postcodeCount: 3, zoneCount: 2, polygonCount: 0,
        deliveryScheduleCount: 1, pickupScheduleCount: 0 }],
    }));
    await page.route('**/api/territory/postcode-groups/10/detail', (route: Route) => {
      const zones = [...new Set(rows.map((r) => r.zone))].sort().map((zone) => {
        const members = rows.filter((r) => r.zone === zone)
          .map((r) => ({ id: r.id, code: r.code, value: Number(r.code), suburb: r.suburb }));
        return { zone, label: null, memberCount: members.length, members };
      });
      return ok(route, {
        group: { ...TERRITORY_NZ.postcodeGroups[0], postcodeCount: rows.length, zoneCount: zones.length,
          polygonCount: 0, deliveryScheduleCount: 1, pickupScheduleCount: 0 },
        zones,
        schedules: [{ scheduleId: 1, name: 'NZ Standard', usedForDelivery: true, usedForPickup: false, dayCount: 5 }],
        polygons: [],
      });
    });
    await page.route('**/api/territory/postcode-groups/10/map', (route: Route) => {
      calls.map++;
      return ok(route, { shapes: [], codesWithNoShape: rows.map((r) => r.code), depotLatitude: null, depotLongitude: null });
    });
    await page.route('**/api/territory/postcode-groups/10/import/preview', (route: Route) => {
      const csv: string = route.request().postDataJSON().csv;
      if (csv.includes('zone two')) {
        return ok(route, { added: [], moved: [], removed: [], unrecognised: [], unchanged: 0, token: 'T1',
          errors: ['Row 3: zone "zone two" is not a whole number above 0.'] });
      }
      return ok(route, { added: [], removed: [], unrecognised: [], unchanged: 2, errors: [], token: 'T1',
        moved: [{ id: 2, code: '1011', fromZone: 1, toZone: 2, line: 3 }] });
    });
    await page.route('**/api/territory/postcode-groups/10/import/apply', (route: Route) => {
      calls.apply.push(route.request().postDataJSON());
      rows[1].zone = 2;
      return ok(route, { added: 0, moved: 1, removed: 0, keptNotInFile: 0 });
    });

    await page.goto('/schedules');
    await page.getByRole('button', { name: 'Postcode Groups', exact: true }).click();
    await page.getByTitle('Delivery schedules using Metro AKL').click();
    // The count lands on the Schedules tab (ZG1); these specs work on Zones.
    await page.getByRole('tab', { name: 'Zones' }).click();
    await expect(page.getByTestId('pg-zone-toggle-1')).toBeVisible();
    return calls;
  }

  const file = (body: string) => ({
    name: 'Metro AKL-postcodes-2026-11-19.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('\uFEFFZone,Postcode,Suburb\r\n' + body, 'utf-8'),
  });

  test('spec test 7: one changed zone previews as one move, applies, and list and map reload', async ({ page }) => {
    const calls = await openGroup(page);

    await page.getByTestId('pg-upload-csv').setInputFiles(
      file('1,1010,Auckland Central\r\n2,1011,Ponsonby\r\n2,1024,"Mt Eden, Auckland"'));

    const panel = page.getByTestId('pg-import-panel');
    await expect(panel.getByTestId('pg-import-moved')).toHaveText(/Moved \(1\):\s*1011 zone 1 to 2/);
    await expect(panel).not.toContainText('Added');
    await expect(panel).not.toContainText('Not in the file');
    await expect(panel.getByTestId('pg-import-remove')).toHaveCount(0);

    await panel.getByTestId('pg-import-apply').click();

    await expect(page.getByText(/Group updated from the file: 1 moved\./)).toBeVisible();
    expect(calls.apply).toHaveLength(1);
    expect(calls.apply[0]).toMatchObject({ token: 'T1', removeMissing: false });
    expect(calls.apply[0].csv).toContain('2,1011,Ponsonby');
    await expect(page.getByTestId('pg-import-panel')).toHaveCount(0);

    // The list: 1011 is now under zone 2.
    await page.getByTestId('pg-zone-toggle-2').click();
    await expect(page.getByTestId('pg-zone-members-2')).toContainText('1011');
    // The map loads the group as it is now, not the pre-upload shading
    // (ZG1: the map tab fetches on open).
    const mapBefore = calls.map;
    await page.getByRole('tab', { name: 'Map' }).click();
    await expect.poll(() => calls.map).toBeGreaterThan(mapBefore);
  });

  test('spec test 8: a bad row is named and there is no way to apply the file', async ({ page }) => {
    const calls = await openGroup(page);

    await page.getByTestId('pg-upload-csv').setInputFiles(
      file('1,1010,Auckland Central\r\nzone two,1011,Ponsonby\r\n2,1024,'));

    const errors = page.getByTestId('pg-import-errors');
    await expect(errors).toContainText('Nothing will be saved');
    await expect(errors).toContainText('Row 3: zone "zone two" is not a whole number above 0.');
    await expect(page.getByTestId('pg-import-apply')).toHaveCount(0);
    expect(calls.apply).toHaveLength(0);
  });
});
