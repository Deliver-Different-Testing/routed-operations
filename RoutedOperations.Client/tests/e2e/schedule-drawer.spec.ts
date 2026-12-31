import { test, expect, type Page, type Route } from '@playwright/test';

// Spec part C (M4): the schedule editor is a side drawer. These tests pin the
// parts the drawer must not lose:
//   - opening and closing without a touch never asks anything;
//   - with an edit, every way out asks once (Esc, X, backdrop, Cancel, side
//     menu, browser Back), and so do moves inside the editor;
//   - ?edit= survives a reload;
//   - a save after the redesign sends the same body it did before;
//   - recurring routes sit inside the leg they serve.
// Every /api/* call is stubbed; this is about the screen and what it sends.

const SCHEDULE = { id: 4401, name: 'Nine Leg Linehaul Run' };
const OTHER = { id: 4402, name: 'Second Schedule' };

function listRow(id: number, name: string) {
  return {
    scheduleId: id, name, legacyClientId: null, legacyClientCode: null,
    regionId: 1, regionName: 'Auckland', speedId: 2, speedName: 'Standard',
    activeDays: [1, 2, 3, 4, 5], activeZonesCount: 0, clientCount: 1, postcodeCount: 0, polygonCount: 0,
    autoBook: false, hasActiveLinehaul: true, linkedClientCodes: ['ACME'],
    baseScheduleId: null, isCollapsed: false, occurrencesAhead: null,
  };
}

/** Seven linehaul legs between the depot and delivery legs: 9 legs in all. */
const LINEHAULS = Array.from({ length: 7 }, (_, i) => ({
  id: 7000 + i, linehaulRunId: 500 + i, fromDepotId: 1, toDepotId: 1,
  departureAdvanceDays: 0, minutes: 60, speedId: 2, amount: 1.5 + i, amountPercentage: null,
  insertToBulk: null, applyDiscount: null, applyAddOnPercentage: null,
  name: `Linehaul hop ${i + 1}`, active: true, weekDay: null, dropOffLocationId: null,
  fromClientAddress: null, chargePerConsignment: false,
}));

function detail(id = SCHEDULE.id, name = SCHEDULE.name, audit = true) {
  return {
    scheduleId: id, name, legacyClientId: null, legacyClientCode: null,
    regionId: 1, regionName: 'Auckland', pickupDepotId: 1, pickupDepotName: 'Auckland',
    speedId: 2, speedName: 'Standard', parentSpeedId: 2, parentSpeedName: 'Standard',
    postcodeGroupId: null, postcodeGroupName: null,
    pickupPostcodeGroupId: null, pickupPostcodeGroupName: null, pickupRatingSpeed: null,
    originType: 'depot', originRegionId: null, originRegionName: null, clientsMissingGeocode: [],
    autoBook: null, bookPickup: false, applyPickupCutoff: false, pickupCutoff: null,
    storageState: null, deliveryState: null, pickupBoxDiscount: null,
    dropOffLocationId: null, dropOffLocationName: null, description: null,
    dayWindows: [1, 2, 3, 4, 5].map((d) => (
      { id: 9000 + d, dayOfWeek: d, startTime: '08:00', endTime: '17:00', cutoffDay: d, cutoffTime: '07:00', cutoffHours: 0 })),
    zones: [], pickupZones: [], linehauls: id === SCHEDULE.id ? LINEHAULS : [],
    clientIds: [77], clientCodes: ['ACME'], clientNames: ['Acme Ltd'], clientLinkedUtcs: [null],
    postcodeIds: [], polygonIds: [],
    displayName: null, displayDescription: null, isActive: true, isDefault: false,
    isCollapsed: false, occurrencesAhead: null, convertRefusalReasons: null,
    createdUtc: audit ? '2026-12-01T01:00:00Z' : null, createdBy: audit ? 'Kevin' : null,
    modifiedDate: audit ? '2026-12-02T01:00:00Z' : null, modifiedBy: audit ? 501 : null, modifiedByName: audit ? 'Kevin' : null,
  };
}

function route(routeId: number, name: string, direction: 1 | 2, masterBookingId: number | null) {
  return {
    routeId, name, area: 'AKL', defaultTargetType: 1, defaultTargetId: 1, defaultTargetName: 'Driver One',
    scheduleId: 1, scheduleName: SCHEDULE.name, scheduleWindow: '',
    schedules: [{ scheduleId: 9001, headerId: SCHEDULE.id, name: SCHEDULE.name }, { scheduleId: 1, headerId: 999, name: 'Other' }],
    active: true, zipcodes: [], bulkPolygons: [], rosterEntryCount: 0, bookingCount: 0, mappedStopsCount: 0,
    createdAt: '2026-12-01T00:00:00Z', updatedAt: null, direction,
    masterBookingId, masterBookingLabel: masterBookingId ? 'JOB-123' : null,
  };
}

async function stubApis(page: Page, saves: Record<string, unknown>[]) {
  const json = (r: Route, response: unknown, status = 200) =>
    r.fulfill({ status, contentType: 'application/json', body: JSON.stringify(response) });

  await page.route('**/api/schedules/lookups', (r) => json(r, {
    response: { regions: [{ id: 1, name: 'Auckland' }], speeds: [{ id: 2, name: 'Standard' }],
      postcodeGroups: [], dropOffLocations: [], linehaulRuns: [], zones: [] },
  }));
  await page.route('**/api/schedules/clients*', (r) => json(r, { response: [] }));
  await page.route('**/api/v2/schedule-bundles', (r) => json(r, { response: [] }));
  await page.route('**/api/chain-picture-preference', (r) => json(r, { enabled: false }));
  await page.route('**/api/recurring-routes', (r) => json(r, {
    response: [route(61, 'Final mile north', 2, 123), route(62, 'First mile orphan', 1, null)],
  }));
  await page.route('**/api/recurring-routes/*/roster*', (r) => json(r, { response: [] }));
  await page.route('**/api/recurring-linehaul-runs', (r) => json(r, { response: [] }));
  await page.route('**/api/recurring-linehaul-rosters', (r) => json(r, { response: { rows: [] } }));
  await page.route('**/api/v2/schedules?**', (r) => json(r, {
    response: { rows: [listRow(SCHEDULE.id, SCHEDULE.name), listRow(OTHER.id, OTHER.name)], total: 2, page: 0, pageSize: 0 },
  }));
  await page.route('**/api/v2/schedules/*/overrides', (r) => json(r, { response: [] }));
  await page.route('**/api/v2/schedules/*/occurrences*', (r) => json(r, { response: [] }));
  await page.route('**/api/v2/schedules/*', async (r) => {
    const id = Number(new URL(r.request().url()).pathname.split('/').pop());
    const base = id === OTHER.id ? detail(OTHER.id, OTHER.name, false) : detail();
    if (r.request().method() === 'PUT') {
      const body = r.request().postDataJSON() as Record<string, unknown>;
      saves.push(body);
      return json(r, { response: { ...base, description: body.description } });
    }
    return json(r, { response: base });
  });
}

const drawer = (page: Page) => page.locator('[data-drawer-panel="schedule-detail"]');
const discardDialog = (page: Page) => page.getByRole('dialog', { name: /Discard unsaved changes/ });

async function openEditor(page: Page, saves: Record<string, unknown>[] = [], viaSideMenu = false) {
  await stubApis(page, saves);
  if (viaSideMenu) {
    // Arrive in-app so browser Back stays inside the app (a Back to another
    // document is the browser's own beforeunload, covered elsewhere).
    await page.goto('/recurring-routes');
    await page.getByRole('link', { name: 'Schedules', exact: true }).first().click({ force: true });
    await expect(page).toHaveURL(/\/schedules-new/);
  } else {
    await page.goto('/schedules-new');
  }
  await page.getByText(SCHEDULE.name).first().click();
  await expect(page.getByTestId('schedule-modal-save')).toBeVisible();
}

async function makeDirty(page: Page) {
  await page.getByRole('textbox', { name: 'Description', exact: true }).fill('Edited by e2e');
}

test.describe('Schedule drawer: opening without a touch is never dirty', () => {
  test('Esc on an untouched schedule closes at once, no question', async ({ page }) => {
    await openEditor(page);
    await page.keyboard.press('Escape');
    await expect(drawer(page)).toHaveCount(0);
    await expect(discardDialog(page)).toHaveCount(0);
  });
});

test.describe('Schedule drawer: every way out asks once when there is an edit', () => {
  const ways: Array<[string, (page: Page) => Promise<void>]> = [
    ['Esc', (page) => page.keyboard.press('Escape')],
    ['the X button', (page) => drawer(page).getByRole('button', { name: /close/i }).first().click()],
    ['the backdrop', (page) => page.locator('.mantine-Drawer-overlay').click({ position: { x: 10, y: 300 } })],
    ['Cancel', (page) => page.getByRole('button', { name: 'Cancel', exact: true }).click()],
    ['the side menu', (page) => page.getByRole('link', { name: 'Recurring Routes' }).first().click({ force: true })],
    ['browser Back', (page) => page.goBack()],
  ];
  for (const [label, leave] of ways) {
    test(`${label}: asks, Keep editing keeps the edit, Discard leaves`, async ({ page }) => {
      await openEditor(page, [], label === 'browser Back');
      await makeDirty(page);

      await leave(page);
      await expect(discardDialog(page)).toBeVisible();
      await discardDialog(page).getByRole('button', { name: 'Keep editing' }).click();
      await expect(discardDialog(page)).toHaveCount(0);
      await expect(page.getByRole('textbox', { name: 'Description', exact: true })).toHaveValue('Edited by e2e');

      await leave(page);
      await expect(discardDialog(page)).toHaveCount(1);
      await discardDialog(page).getByRole('button', { name: 'Discard changes' }).click();
      await expect(drawer(page)).toHaveCount(0);
    });
  }

  test('Esc on the question answers only the question; the drawer and the edit stay', async ({ page }) => {
    await openEditor(page);
    await makeDirty(page);
    await page.keyboard.press('Escape');
    await expect(discardDialog(page)).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(discardDialog(page)).toHaveCount(0);
    await expect(drawer(page)).toBeVisible();
    await expect(page.getByRole('textbox', { name: 'Description', exact: true })).toHaveValue('Edited by e2e');
  });
});

test.describe('Schedule drawer: ?edit= in the address', () => {
  test('is written on open and a reload reopens the same schedule', async ({ page }) => {
    await openEditor(page);
    await expect(page).toHaveURL(new RegExp(`edit=${SCHEDULE.id}`));
    await page.reload();
    await expect(page.getByTestId('schedule-modal-save')).toBeVisible();
    await expect(drawer(page).getByText(SCHEDULE.name).first()).toBeVisible();
  });
});

test.describe('Schedule drawer: the save body is unchanged by the redesign', () => {
  test('9 legs: a description edit sends the stored legs back untouched', async ({ page }) => {
    const saves: Record<string, unknown>[] = [];
    await openEditor(page, saves);
    await makeDirty(page);
    await page.getByTestId('schedule-modal-save').click();
    await expect.poll(() => saves.length).toBe(1);
    const body = saves[0];
    expect(body.description).toBe('Edited by e2e');
    // Untouched legs are not resent, so the server keeps the stored rows.
    expect(body.linehauls).toBeNull();
    // f39e2a6: a legacy NULL AutoBook stays off.
    expect(body.autoBook).toBe(false);
    expect(body.isActive).toBe(true);
    expect(body.isDefault).toBe(false);
    expect((body.dayWindows as unknown[]).length).toBe(5);
    await test.info().attach('save-body.json', { body: JSON.stringify(body, null, 2), contentType: 'application/json' });
  });

  test('9 legs stack vertically with no sideways scroll at 1366 wide', async ({ page }) => {
    await page.setViewportSize({ width: 1366, height: 768 });
    await openEditor(page);
    await expect(page.locator('[data-leg-card]')).toHaveCount(9);
    const scroll = drawer(page).locator('[data-dialog-scroll]');
    const overflow = await scroll.evaluate((el) => el.scrollWidth - el.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
  });
});

test.describe('Schedule drawer: layout', () => {
  test('audit line, operating days above the tabs, four tabs, Route schedule first', async ({ page }) => {
    await openEditor(page);
    await expect(page.getByTestId('schedule-changed-by')).toContainText(/^Changed by Kevin on .+/);
    await expect(drawer(page).getByText(/not recorded/i)).toHaveCount(0);
    await expect(page.getByTestId('operating-days-block')).toBeVisible();
    const tabs = drawer(page).getByRole('tab');
    await expect(tabs).toHaveText(['Route schedule', 'Clients', 'Coverage', 'More settings']);
    await expect(drawer(page).getByRole('tab', { name: 'Route schedule' })).toHaveAttribute('aria-selected', 'true');
  });

  test('a final-mile route sits in the delivery leg with its tote state; a route with no leg stays visible', async ({ page }) => {
    await openEditor(page);
    await expect(page.getByTestId('route-tote-state').getByTestId('final-mile-tote-switch')).toBeChecked();
    await expect(page.getByTestId('route-tote-state')).toContainText('JOB-123');
    await expect(page.getByTestId('route-tote-shared')).toBeVisible();
    await expect(page.getByTestId('unplaced-routes')).toContainText('First mile orphan');
  });

  test('a save refused for no days opens a folded Operating days block', async ({ page }) => {
    await openEditor(page);
    // FE5: a schedule with days opens with the block folded.
    await expect(page.getByTestId('operating-days-summary')).toHaveText('Mon to Fri');
    await page.getByTestId('operating-days-toggle').click();
    for (const d of [1, 2, 3, 4, 5]) {
      await page.getByTestId(`days-tab-toggle-${d}`).click();
    }
    await page.getByTestId('operating-days-toggle').click();
    await expect(page.getByTestId('operating-days-toggle')).toHaveAttribute('aria-expanded', 'false');
    await page.getByTestId('schedule-modal-save').click();
    await expect(page.getByTestId('operating-days-toggle')).toHaveAttribute('aria-expanded', 'true');
    await expect(page.getByText('Enable at least one operating day.').first()).toBeVisible();
  });
});
