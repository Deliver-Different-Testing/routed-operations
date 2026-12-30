import { test, expect, type Page, type Route } from '@playwright/test';

/**
 * E2E for Schedules NEW round 2 (Marcus, Nov): ZG1, ZG2, ZG4, SP1, PR1, ZG6.
 *
 * Every /api/* call is stubbed, so no database is needed.
 *
 *   * ZG4: a brand-new zone group has no zones, and the drawer's only add
 *     control lived on a zone row, so a new group could not take members
 *     from the drawer at all. It told the operator to go to another tab.
 */

const json = (route: Route, response: unknown) =>
  route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ response }),
  });

/** Calls the page makes that these specs do not assert on. */
async function stubCommon(page: Page) {
  await page.route('**/api/v2/schedules?**', (r) => json(r, { items: [], total: 0 }));
  await page.route('**/api/v2/schedule-bundles', (r) => json(r, []));
  await page.route('**/api/recurring-routes', (r) => json(r, []));
  await page.route('**/api/recurring-linehaul-runs', (r) => json(r, []));
  await page.route('**/api/schedules/lookups', (r) =>
    json(r, {
      depots: [], speeds: [], couriers: [], clients: [], dropOffLocations: [],
      postcodeGroups: [], linehaulRuns: [], zoneNumbers: [], storageStates: [],
      deliveryStates: [], pickupBoxDiscounts: [],
    }));
  await page.route('**/api/schedules/clients*', (route: Route) => {
    const q = (new URL(route.request().url()).searchParams.get('q') ?? '').toLowerCase();
    const clients = [
      { id: 16867, name: 'WOOP Woop Ltd' },
      { id: 9673, name: 'ASURE Asure Quality' },
    ];
    return json(route, q ? clients.filter((c) => c.name.toLowerCase().includes(q)) : clients);
  });
}

// ─── ZG4: A NEW GROUP TAKES MEMBERS FROM THE DRAWER ─────────────────────────

const EMPTY_GROUP = {
  id: 90, name: 'Test and Staging', depotId: 8, depotName: 'Auckland',
  clientId: null, clientCode: null, postcodeCount: 0, zoneCount: 0,
  polygonCount: 0, deliveryScheduleCount: 0, pickupScheduleCount: 0,
};

// NZ only: the postcode-group section, the one place this drawer opens from,
// is hidden on US (ZoneGroupsTab, Steve 23 Oct).
async function stubEmptyGroup(page: Page, countryCode: 'NZ') {
  await stubCommon(page);
  await page.route('**/api/territory/bootstrap', (r) =>
    json(r, {
      countryCode,
      depots: [{ id: 8, name: 'Auckland', active: true }],
      postcodeGroups: [EMPTY_GROUP],
      nzPostcodes: [], usZipZones: [], zoneNames: [], zoneGroups: [],
    }));
  await page.route('**/api/territory/postcode-groups/90/map', (r) =>
    json(r, {
      postcodeGroupId: 90, postcodeGroupName: 'Test and Staging',
      depotId: 8, depotName: 'Auckland', depotLatitude: null, depotLongitude: null,
      shapes: [], codesWithNoShape: [],
    }));
}

test.describe('ZG4 - a new zone group takes members from the drawer', () => {
  test('NZ: an empty group pastes postcodes into a zone from the drawer', async ({ page }) => {
    await stubEmptyGroup(page, 'NZ');
    let pasted = false;
    let posted: { url: string; body: unknown } | null = null;
    await page.route('**/api/territory/postcode-groups/90/detail', (r) =>
      json(r, {
        group: pasted ? { ...EMPTY_GROUP, postcodeCount: 2, zoneCount: 1 } : EMPTY_GROUP,
        zones: pasted
          ? [{
              zone: 1, label: 'Grey Lynn', memberCount: 2,
              members: [
                { id: 501, code: '1021', value: 1021, suburb: 'Grey Lynn' },
                { id: 502, code: '1022', value: 1022, suburb: 'Ponsonby' },
              ],
            }]
          : [],
        schedules: [],
        polygons: [],
      }));
    await page.route('**/api/territory/postcode-groups/90/zones/*/postcodes', (route: Route) => {
      posted = { url: route.request().url(), body: route.request().postDataJSON() };
      pasted = true;
      return json(route, { added: ['1021', '1022'], skippedInOtherZone: [], alreadyInThisZone: [], ignored: [] });
    });
    // The map panel fetches its own data; a paste that adds members must
    // refetch it or the panel keeps saying the group has nothing to draw.
    await page.route('**/api/territory/postcode-groups/90/map', (r) =>
      json(r, {
        postcodeGroupId: 90, postcodeGroupName: 'Test and Staging',
        depotId: 8, depotName: 'Auckland', depotLatitude: null, depotLongitude: null,
        shapes: [], codesWithNoShape: pasted ? ['1021', '1022'] : [],
      }));

    await page.goto('/schedules-new?tab=zonegroups');
    await page.getByText('Test and Staging').first().click();
    await page.getByRole('tab', { name: 'Map' }).click();
    await expect(page.getByTestId('zone-map-empty')).toContainText(/nothing to draw/);
    await page.getByRole('tab', { name: 'Zones' }).click();

    // The drawer must not send the operator to another tab to fill a group.
    await expect(page.getByText(/Add them on the Zones tab/)).toHaveCount(0);

    await page.getByTestId('pg-new-zone-open').click();
    await expect(page.getByTestId('pg-new-zone-number')).toHaveValue('1');
    await page.getByLabel(/Paste postcodes into the new zone/).fill('1021, 1022');
    await page.getByTestId('pg-new-zone-submit').click();

    await expect.poll(() => posted).not.toBeNull();
    expect(posted!.url).toContain('/postcode-groups/90/zones/1/postcodes');
    expect(posted!.body).toMatchObject({ postcodes: ['1021, 1022'] });
    // The new zone is now a row, opened, with what was added.
    await expect(page.getByTestId('pg-zone-members-1')).toContainText('1021');
    await expect(page.getByTestId('pg-paste-result')).toContainText('Added (2)');
    await page.getByRole('tab', { name: 'Map' }).click();
    await expect(page.getByTestId('zone-map-empty')).toContainText(/has a boundary on file/);
  });

  test('NZ: a new-zone paste that adds nothing keeps the box open with the breakdown', async ({ page }) => {
    // Review S2: every code skipped means the reload creates no row for the
    // zone, so the breakdown has to stay in the new-zone box or it is lost.
    await stubEmptyGroup(page, 'NZ');
    await page.route('**/api/territory/postcode-groups/90/detail', (r) =>
      json(r, { group: EMPTY_GROUP, zones: [], schedules: [], polygons: [] }));
    await page.route('**/api/territory/postcode-groups/90/zones/*/postcodes', (route: Route) =>
      json(route, {
        added: [],
        skippedInOtherZone: [{ code: '1021', zone: 2 }],
        alreadyInThisZone: [],
        ignored: ['ABCD'],
      }));

    await page.goto('/schedules-new?tab=zonegroups');
    await page.getByText('Test and Staging').first().click();
    await page.getByTestId('pg-new-zone-open').click();
    await page.getByLabel(/Paste postcodes into the new zone/).fill('1021, ABCD');
    await page.getByTestId('pg-new-zone-submit').click();

    const box = page.getByTestId('pg-new-zone-box');
    await expect(box.getByTestId('pg-paste-result')).toContainText('1021 is in zone 2');
    await expect(box.getByTestId('pg-paste-result')).toContainText('Not recognised');
    await expect(box.getByTestId('pg-paste-result')).toContainText('ABCD');
  });

  test('NZ: a new zone number that already exists says the paste goes into it', async ({ page }) => {
    // Review N5: the box says "new zone", so a number in use is called out.
    await stubEmptyGroup(page, 'NZ');
    await page.route('**/api/territory/postcode-groups/90/detail', (r) =>
      json(r, {
        group: { ...EMPTY_GROUP, postcodeCount: 1, zoneCount: 1 },
        zones: [{ zone: 3, label: null, memberCount: 1, members: [{ id: 7, code: '2112', value: 2112, suburb: null }] }],
        schedules: [],
        polygons: [],
      }));

    await page.goto('/schedules-new?tab=zonegroups');
    await page.getByText('Test and Staging').first().click();
    await page.getByTestId('pg-new-zone-open').click();
    await expect(page.getByText(/already exists/)).toHaveCount(0);
    await page.getByTestId('pg-new-zone-number').fill('3');
    await expect(page.getByTestId('pg-new-zone-box')).toContainText('Zone 3 already exists; postcodes will be added to it');
  });

  test('NZ: an existing group can start a new zone from the drawer too', async ({ page }) => {
    // Same control, so a new group and an existing one fill the same way.
    // The suggested number is the next one after the group's highest zone.
    await stubEmptyGroup(page, 'NZ');
    await page.route('**/api/territory/postcode-groups/90/detail', (r) =>
      json(r, {
        group: { ...EMPTY_GROUP, postcodeCount: 1, zoneCount: 1 },
        zones: [{ zone: 3, label: null, memberCount: 1, members: [{ id: 7, code: '2112', value: 2112, suburb: null }] }],
        schedules: [],
        polygons: [],
      }));

    await page.goto('/schedules-new?tab=zonegroups');
    await page.getByText('Test and Staging').first().click();
    await page.getByTestId('pg-new-zone-open').click();
    await expect(page.getByTestId('pg-new-zone-number')).toHaveValue('4');
  });
});

// ─── PR1: ONE SEARCHABLE CLIENT COMBOBOX ───────────────────────────────────

test.describe('PR1 - the client picker is one combobox', () => {
  async function stubPricing(page: Page, seen: string[]) {
    await stubCommon(page);
    await page.route('**/api/pricing/bootstrap', (r) =>
      json(r, {
        groups: [{ id: 62, name: 'Auckland AH Zones', depotId: 8, depotName: 'Auckland', clientId: null }],
        speeds: [{ speedId: 112, name: 'Overnight' }], sheets: [], rateSets: [],
      }));
    await page.route('**/api/pricing/zone-rates?**', (route: Route) => {
      const clientId = new URL(route.request().url()).searchParams.get('clientId');
      seen.push(clientId ?? '');
      return json(route, {
        postcodeGroupId: 62, postcodeGroupName: 'Auckland AH Zones', depotId: 8, depotName: 'Auckland',
        clientId: clientId ? Number(clientId) : null, clientLabel: clientId ? 'WOOP Woop Ltd' : 'Default',
        zones: [1], speeds: [{ speedId: 112, name: 'Overnight' }],
        cells: [{ zone: 1, speedId: 112, rateId: 1, amount: 12.5, courierPercentage: 60, inherited: false, defaultAmount: null }],
        overriddenCellCount: 0, resolvedByDepot: false,
      });
    });
    await page.route('**/api/pricing/package-rates**', (r) =>
      json(r, { clientId: null, clientLabel: 'Default', usingOwnRows: false, rows: [] }));
    await page.route('**/api/pricing/surcharges**', (r) => json(r, []));
    await page.route('**/api/pricing/speeds**', (r) => json(r, []));
  }

  test('type to search, pick with the keyboard, the name shows, clear returns to Default', async ({ page }) => {
    const seen: string[] = [];
    await stubPricing(page, seen);
    await page.goto('/schedules-new?tab=pricing');

    const box = page.getByRole('combobox', { name: 'Client' });
    await expect(box).toHaveValue('Default');
    // One control: no second box to select in.
    await expect(page.getByTestId('pricing-client-search')).toHaveCount(0);

    await box.click();
    await box.fill('woop');
    await expect(box).toHaveAttribute('aria-expanded', 'true');
    const list = page.getByRole('listbox');
    await expect(list.getByRole('option', { name: 'WOOP Woop Ltd' })).toBeVisible();
    await expect(list.getByRole('option', { name: 'ASURE Asure Quality' })).toHaveCount(0);

    // Typed text makes the first hit active, not "Default"; Up reaches Default.
    const woop = list.getByRole('option', { name: 'WOOP Woop Ltd' });
    await expect(box).toHaveAttribute('aria-activedescendant', (await woop.getAttribute('id')) ?? '');
    await box.press('ArrowUp');
    await expect(box).toHaveAttribute('aria-activedescendant',
      (await list.getByRole('option', { name: 'Default' }).getAttribute('id')) ?? '');
    await box.press('ArrowDown');
    await box.press('Enter');
    await expect(box).toHaveValue('WOOP Woop Ltd');
    await expect(box).toHaveAttribute('aria-expanded', 'false');
    await expect.poll(() => seen).toContain('16867');

    // Escape closes without changing the pick.
    await box.click();
    await box.fill('asure');
    await box.press('Escape');
    await expect(box).toHaveValue('WOOP Woop Ltd');

    // The clear option, by mouse.
    await box.click();
    await page.getByRole('option', { name: 'Default' }).click();
    await expect(box).toHaveValue('Default');
    await expect.poll(() => seen.at(-1)).toBe('');
  });

  test('type then Enter picks the first match, never Default', async ({ page }) => {
    // Review B1: Enter after typing used to pick option 0, "Default", and
    // switch the Pricing tab to the rate sheet every client inherits.
    const seen: string[] = [];
    await stubPricing(page, seen);
    // Hold the "woop" search so Enter lands while it is still pending.
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    await page.route('**/api/schedules/clients*', async (route: Route) => {
      const q = new URL(route.request().url()).searchParams.get('q') ?? '';
      if (q.toLowerCase() !== 'woop') return route.fallback();
      await held;
      return json(route, [{ id: 16867, name: 'WOOP Woop Ltd' }]);
    });
    await page.goto('/schedules-new?tab=pricing');

    const box = page.getByRole('combobox', { name: 'Client' });
    const list = page.getByRole('listbox');
    await box.click();
    await expect(list.getByRole('option', { name: 'ASURE Asure Quality' })).toBeVisible();

    await box.fill('woop');
    // The list still holds the previous query's rows: Enter must not pick.
    await box.press('Enter');
    await expect(box).toHaveAttribute('aria-expanded', 'true');
    await expect(box).toHaveValue('woop');

    release();
    await expect(list.getByRole('option', { name: 'ASURE Asure Quality' })).toHaveCount(0);
    await box.press('Enter');
    await expect(box).toHaveValue('WOOP Woop Ltd');
    await expect.poll(() => seen.at(-1)).toBe('16867');
  });
});

// ─── ZG6: FIND A GROUP BY A POSTCODE IN IT ────────────────────────────────

test.describe('ZG6 - the group list searches member postcodes', () => {
  test('a postcode or a wildcard finds the groups holding it, names still search', async ({ page }) => {
    const asked: string[] = [];
    // Review S3: the "0111" lookup is held so the test can look at the list
    // while it is pending, with no sleeps.
    let release0111!: () => void;
    const held0111 = new Promise<void>((resolve) => { release0111 = resolve; });
    await stubCommon(page);
    await page.route('**/api/territory/bootstrap', (r) =>
      json(r, {
        countryCode: 'NZ',
        depots: [{ id: 8, name: 'Auckland', active: true }],
        postcodeGroups: [
          { ...EMPTY_GROUP, id: 61, name: 'Auckland Metro', postcodeCount: 40, zoneCount: 3 },
          { ...EMPTY_GROUP, id: 62, name: 'Northland', postcodeCount: 12, zoneCount: 2 },
          { ...EMPTY_GROUP, id: 63, name: 'Christchurch', depotName: 'Christchurch', postcodeCount: 9, zoneCount: 1 },
        ],
        nzPostcodes: [], usZipZones: [], zoneNames: [], zoneGroups: [],
      }));
    await page.route('**/api/territory/postcode-groups/by-member?**', (route: Route) => {
      const code = new URL(route.request().url()).searchParams.get('code') ?? '';
      asked.push(code);
      if (code === '0111') return held0111.then(() => json(route, []));
      // 0110 lives in Northland; 10* covers Auckland Metro and Northland.
      return json(route, code === '0110' ? [62] : code === '10*' ? [61, 62] : []);
    });

    await page.goto('/schedules-new?tab=zonegroups');
    const box = page.getByRole('searchbox', { name: /Search postcode groups/ });
    const rows = page.getByRole('row');

    await box.fill('0110');
    await expect(rows.filter({ hasText: 'Northland' })).toHaveCount(1);
    await expect(rows.filter({ hasText: 'Auckland Metro' })).toHaveCount(0);
    expect(asked).toContain('0110');

    // While the next code's lookup is pending, 0110's hits must not filter it.
    await box.fill('0111');
    await expect.poll(() => asked).toContain('0111');
    await expect(rows.filter({ hasText: 'Northland' })).toHaveCount(0);
    release0111();

    await box.fill('10*');
    await expect(rows.filter({ hasText: 'Auckland Metro' })).toHaveCount(1);
    await expect(rows.filter({ hasText: 'Northland' })).toHaveCount(1);
    await expect(rows.filter({ hasText: 'Christchurch' })).toHaveCount(0);

    // Not a code: the name / depot / client search, with no server call.
    const before = asked.length;
    await box.fill('christ');
    await expect(rows.filter({ hasText: 'Christchurch' })).toHaveCount(1);
    await expect(rows.filter({ hasText: 'Northland' })).toHaveCount(0);
    expect(asked.length).toBe(before);

    // A search that finds nothing says so; it does not claim the tenant has
    // no groups and invite creating one.
    await box.fill('9991');
    await expect.poll(() => asked).toContain('9991');
    await expect(page.getByText('No postcode groups match "9991".')).toBeVisible();
    await expect(page.getByText(/No postcode groups yet/)).toHaveCount(0);
  });
});

// ─── ZG1 / ZG2: THE DRAWER IN TABS, AND EDITING FROM THE MAP ───────────────

const AKL = {
  id: 62, name: 'Auckland AH Zones', depotId: 8, depotName: 'Auckland',
  clientId: null, clientCode: null, postcodeCount: 3, zoneCount: 2,
  polygonCount: 0, deliveryScheduleCount: 1, pickupScheduleCount: 1,
};

const square = (lng: number, lat: number) =>
  `POLYGON((${lng} ${lat}, ${lng + 0.05} ${lat}, ${lng + 0.05} ${lat - 0.05}, ${lng} ${lat - 0.05}, ${lng} ${lat}))`;

async function stubAucklandGroup(page: Page) {
  await stubCommon(page);
  const state = {
    members: [
      { id: 701, code: '1021', zone: 1, suburb: 'Grey Lynn' },
      { id: 702, code: '1022', zone: 1, suburb: 'Ponsonby' },
      { id: 703, code: '2112', zone: 2, suburb: 'Takanini' },
    ],
    puts: [] as { id: number; body: Record<string, unknown> }[],
    deletes: [] as number[],
  };
  await page.route('**/api/territory/bootstrap', (r) =>
    json(r, {
      countryCode: 'NZ',
      depots: [{ id: 8, name: 'Auckland', active: true }],
      postcodeGroups: [AKL],
      nzPostcodes: [], usZipZones: [], zoneNames: [], zoneGroups: [],
    }));
  await page.route('**/api/territory/postcode-groups/62/detail', (r) => {
    const zones = [1, 2].map((zone) => {
      const members = state.members.filter((m) => m.zone === zone)
        .map((m) => ({ id: m.id, code: m.code, value: Number(m.code), suburb: m.suburb }));
      return { zone, label: null, memberCount: members.length, members };
    }).filter((z) => z.memberCount > 0);
    return json(r, {
      group: { ...AKL, postcodeCount: state.members.length },
      zones,
      schedules: [
        { scheduleId: 2908, name: 'AKL Morning', usedForDelivery: true, usedForPickup: false, dayCount: 5 },
        { scheduleId: 2909, name: 'AKL Returns', usedForDelivery: false, usedForPickup: true, dayCount: 3 },
      ],
      polygons: [{ polygonId: 4, name: 'Airport', zone: 2, membershipId: 11 }],
    });
  });
  await page.route('**/api/territory/postcode-groups/62/map', (r) =>
    json(r, {
      postcodeGroupId: 62, postcodeGroupName: AKL.name,
      depotId: 8, depotName: 'Auckland', depotLatitude: null, depotLongitude: null,
      shapes: state.members.map((m, i) => ({
        zone: m.zone, code: m.code, zipPolygonId: i + 1, latitude: null, longitude: null,
        wkt: square(174.7 + i * 0.06, -36.85),
      })),
      codesWithNoShape: [],
    }));
  await page.route('**/api/territory/nz/postcodes', (r) =>
    json(r, state.members.map((m) => ({
      id: m.id, postCode: Number(m.code), zone: m.zone, depotId: 8, depotName: 'Auckland',
      postcodeGroupId: 62, postcodeGroupName: AKL.name, fromSiteId: 1, name: m.suburb, fromLatLng: null,
    }))));
  await page.route('**/api/territory/nz/postcodes/*', (route: Route) => {
    const id = Number(new URL(route.request().url()).pathname.split('/').pop());
    if (route.request().method() === 'PUT') {
      const body = route.request().postDataJSON() as Record<string, unknown>;
      state.puts.push({ id, body });
      const m = state.members.find((x) => x.id === id)!;
      m.zone = Number(body.zone);
      return json(route, { id, postCode: Number(m.code), zone: m.zone });
    }
    state.deletes.push(id);
    state.members = state.members.filter((x) => x.id !== id);
    return json(route, 'ok');
  });
  return state;
}

async function openAuckland(page: Page) {
  await page.goto('/schedules-new?tab=zonegroups');
  await page.getByText('Auckland AH Zones').first().click();
  await expect(page.getByRole('tab', { name: 'Zones' })).toBeVisible();
}

test.describe('ZG1 - the zone group drawer is four tabs', () => {
  test('opens on Zones with no totals banner, and each tab shows only its own part', async ({ page }) => {
    await stubAucklandGroup(page);
    await openAuckland(page);

    // The page's own tab strip is role="tab" too since f1f9f805 (TabStrip on
    // Mantine Tabs), so count only the drawer's tabs.
    const tabs = page.getByRole('dialog').getByRole('tab');
    await expect(tabs).toHaveText(['Zones', 'Schedules using this group', 'Map', 'Polygons']);
    await expect(page.getByRole('tab', { name: 'Zones' })).toHaveAttribute('aria-selected', 'true');
    // The banner of headline numbers is gone; the zone count is not a headline.
    await expect(page.getByRole('button', { name: /Delivery schedules/ })).toHaveCount(0);
    await expect(page.getByText(/Zones\s*-\s*\d/)).toHaveCount(0);
    await expect(page.getByTestId('pg-zone-toggle-1')).toBeVisible();
    await expect(page.getByTestId('pg-zones-total')).toHaveText('3 postcodes in 2 zones');
    await expect(page.getByTestId('pg-schedule-2908')).toHaveCount(0);
    await expect(page.getByTestId('zone-map-panel')).toHaveCount(0);

    await page.getByRole('tab', { name: 'Schedules using this group' }).click();
    await expect(page.getByTestId('pg-schedule-2908')).toBeVisible();
    await expect(page.getByTestId('pg-schedules-total')).toHaveText('1 delivery schedule, 1 pickup schedule');
    await expect(page.getByTestId('pg-zone-toggle-1')).toHaveCount(0);

    await page.getByRole('tab', { name: 'Map' }).click();
    await expect(page.getByTestId('zone-map-panel')).toBeVisible();

    await page.getByRole('tab', { name: 'Polygons' }).click();
    await expect(page.getByTestId('pg-polygon-4')).toContainText('Airport');
  });

  test('an open zone is not boxed in a scrolling panel', async ({ page }) => {
    await stubAucklandGroup(page);
    await openAuckland(page);
    await page.getByTestId('pg-zone-toggle-1').click();
    const box = page.getByTestId('pg-zones-table');
    await expect(box).toBeVisible();
    expect(await box.evaluate((el) => getComputedStyle(el).overflowY)).not.toMatch(/auto|scroll/);
  });

  test('clicking the delivery count on the list lands on the delivery schedules', async ({ page }) => {
    await stubAucklandGroup(page);
    await page.goto('/schedules-new?tab=zonegroups');
    await page.getByTitle('Delivery schedules using Auckland AH Zones').click();

    await expect(page.getByRole('tab', { name: 'Schedules using this group' }))
      .toHaveAttribute('aria-selected', 'true');
    await expect(page.getByTestId('pg-schedule-2908')).toBeVisible();
    await expect(page.getByTestId('pg-schedule-2909')).toHaveCount(0);
  });
});

test.describe('ZG2 - pick a zone on the map, then move or remove a postcode', () => {
  test('clicking a zone brings it forward and fades the others', async ({ page }) => {
    await stubAucklandGroup(page);
    await openAuckland(page);
    await page.getByRole('tab', { name: 'Map' }).click();

    const z1 = page.getByTestId('zone-map-legend-1');
    const z2 = page.getByTestId('zone-map-legend-2');
    await z2.click();
    await expect(z2).toHaveAttribute('aria-pressed', 'true');
    await expect(z1).toHaveCSS('opacity', '0.4');
    await expect(z2).toHaveCSS('opacity', '1');
    await z2.click();
    await expect(z1).toHaveCSS('opacity', '1');
  });

  test('a postcode picked on the map moves into the selected zone and the result says moved', async ({ page }) => {
    const state = await stubAucklandGroup(page);
    await openAuckland(page);
    await page.getByRole('tab', { name: 'Map' }).click();
    await page.getByTestId('zone-map-legend-2').click();

    await page.getByTestId('zone-map-pick').selectOption('1021');
    const action = page.getByTestId('zone-map-action');
    await expect(action).toContainText('1021 is in zone 1');
    await action.getByRole('button', { name: 'Move to zone 2' }).click();

    await expect(page.getByTestId('zone-map-result')).toHaveText(/Moved \(1\):\s*1021 zone 1 to 2/);
    expect(state.puts).toHaveLength(1);
    expect(state.puts[0]).toMatchObject({ id: 701, body: { zone: 2, postcodeGroupId: 62, postCode: 1021, fromSiteId: 1 } });
    // The selection survives the reload, and the list agrees with the map.
    await expect(page.getByTestId('zone-map-legend-2')).toHaveAttribute('aria-pressed', 'true');
    await page.getByRole('tab', { name: 'Zones' }).click();
    await page.getByTestId('pg-zone-toggle-2').click();
    await expect(page.getByTestId('pg-zone-members-2')).toContainText('1021');
  });

  test('a postcode picked on the map can be removed from the group', async ({ page }) => {
    const state = await stubAucklandGroup(page);
    await openAuckland(page);
    await page.getByRole('tab', { name: 'Map' }).click();

    await page.getByTestId('zone-map-pick').selectOption('1022');
    const action = page.getByTestId('zone-map-action');
    // No zone is selected, so there is nowhere to move it to.
    await expect(action.getByRole('button', { name: /Move to zone/ })).toHaveCount(0);
    await action.getByRole('button', { name: 'Remove from group' }).click();

    await expect(page.getByTestId('zone-map-result')).toHaveText(/Removed \(1\):\s*1022/);
    expect(state.deletes).toEqual([702]);
    await expect(page.getByTestId('zone-map-pick').locator('option', { hasText: '1022' })).toHaveCount(0);
  });

  test('a postcode already in the selected zone is not offered a move', async ({ page }) => {
    const state = await stubAucklandGroup(page);
    await openAuckland(page);
    await page.getByRole('tab', { name: 'Map' }).click();
    await page.getByTestId('zone-map-legend-2').click();

    await page.getByTestId('zone-map-pick').selectOption('2112');
    await expect(page.getByTestId('zone-map-action')).toContainText('2112 is already in zone 2');
    await expect(page.getByTestId('zone-map-action').getByRole('button', { name: /Move to zone/ })).toHaveCount(0);
    expect(state.puts).toHaveLength(0);
  });
});

test.describe('SP2 - viewing as a client hides the All clients schedules', () => {
  const row = (scheduleId: number, name: string, isDefault: boolean, codes: string[]) => ({
    scheduleId, name, isDefault,
    legacyClientId: null, legacyClientCode: null,
    regionId: 1, regionName: 'Auckland', speedId: 2, speedName: 'Standard',
    activeDays: [1, 2, 3, 4, 5], activeZonesCount: 0, clientCount: codes.length,
    postcodeCount: 0, polygonCount: 0, autoBook: true, hasActiveLinehaul: false,
    linkedClientCodes: codes, baseScheduleId: null,
  });

  test('a client view drops them by default and the toggle brings them back', async ({ page }) => {
    await stubCommon(page);
    await page.route('**/api/v2/clients/*/schedules', (r) => json(r, []));
    const listUrls: string[] = [];
    await page.route('**/api/v2/schedules?**', (route: Route) => {
      const url = new URL(route.request().url());
      listUrls.push(url.search);
      const viewAs = url.searchParams.has('clientIds');
      const hide = url.searchParams.get('hideAllClients') === 'true';
      const rows = viewAs
        ? [row(2001, 'WOOP own run', false, ['WOOP']), ...(hide ? [] : [row(7, 'Auckland Afternoons', true, [])])]
        : [row(2001, 'WOOP own run', false, ['WOOP']), row(7, 'Auckland Afternoons', true, [])];
      return json(route, { rows, total: rows.length, page: 0, pageSize: 50 });
    });

    await page.goto('/schedules-new');
    await expect(page.getByText('Auckland Afternoons')).toBeVisible();
    // No client chosen: the toggle is not offered and nothing is hidden.
    await expect(page.getByLabel('Show All clients schedules')).toHaveCount(0);

    await page.getByPlaceholder('All schedules').click();
    await page.getByRole('option', { name: 'WOOP Woop Ltd' }).click();
    await page.keyboard.press('Escape');

    await expect(page.getByText('WOOP own run')).toBeVisible();
    await expect(page.getByText('Auckland Afternoons')).toHaveCount(0);
    expect(listUrls.some((s) => s.includes('clientIds=16867') && s.includes('hideAllClients=true'))).toBe(true);

    await page.getByLabel('Show All clients schedules').check();
    await expect(page.getByText('Auckland Afternoons')).toBeVisible();
    expect(listUrls[listUrls.length - 1]).not.toContain('hideAllClients');
  });
});
