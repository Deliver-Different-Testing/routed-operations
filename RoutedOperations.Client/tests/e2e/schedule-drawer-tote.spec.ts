import { test, expect, type Page, type Route } from '@playwright/test';
import { asTenantStaff } from './fixtures/customerSession';

// FE5: tote scanning on a final-mile route, changed from the schedule drawer.
// What these pin:
//   - the switch sits on the final-mile route card in the delivery leg only;
//   - a route-only change sends only PUT /recurring-routes/{id}/master-booking
//     with the master the user saw, and no schedule save;
//   - a schedule + route change saves the schedule first, then the route;
//   - a failed route save keeps the drawer open, says the schedule was saved,
//     and Save again sends only the route;
//   - no Recurring Routes access, or a client override, shows it read-only;
//   - unsaved drawer edits survive attaching and detaching a client.
// Every /api/* call is stubbed; this is about the screen and what it sends.

const SCHEDULE = { id: 4401, name: 'Tote Drawer Schedule' };
const NOTE = 'Edited by e2e';

function listRow() {
  return {
    scheduleId: SCHEDULE.id, name: SCHEDULE.name, legacyClientId: null, legacyClientCode: null,
    regionId: 1, regionName: 'Auckland', speedId: 2, speedName: 'Standard',
    activeDays: [1, 2, 3, 4, 5], activeZonesCount: 0, clientCount: 1, postcodeCount: 0, polygonCount: 0,
    autoBook: false, hasActiveLinehaul: false, linkedClientCodes: ['ACME'],
    baseScheduleId: null, isCollapsed: false, occurrencesAhead: null,
  };
}

function detail(clientIds: number[]) {
  const names: Record<number, [string, string]> = { 77: ['ACME', 'Acme Ltd'], 88: ['BETA', 'Beta Ltd'] };
  return {
    scheduleId: SCHEDULE.id, name: SCHEDULE.name, legacyClientId: null, legacyClientCode: null,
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
    zones: [], pickupZones: [], linehauls: [],
    clientIds, clientCodes: clientIds.map((c) => names[c][0]), clientNames: clientIds.map((c) => names[c][1]),
    clientLinkedUtcs: clientIds.map(() => null),
    postcodeIds: [], polygonIds: [],
    displayName: null, displayDescription: null, isActive: true, isDefault: false,
    isCollapsed: false, occurrencesAhead: null, convertRefusalReasons: null,
    createdUtc: '2026-12-01T01:00:00Z', createdBy: 'Kevin', modifiedDate: null, modifiedBy: null, modifiedByName: null,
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
    finalMileDeliveryMode: masterBookingId ? 1 : null,
  };
}

interface Calls {
  /** 'schedule' or 'route:<id>' in the order the server saw them. */
  order: string[];
  scheduleBodies: Record<string, unknown>[];
  routeBodies: Record<string, unknown>[];
  /** Status for each route save in turn; 200 once the list runs out. */
  routeStatuses: number[];
}

async function stubApis(page: Page, master: number | null): Promise<Calls> {
  const calls: Calls = { order: [], scheduleBodies: [], routeBodies: [], routeStatuses: [] };
  let clientIds = [77];
  let currentMaster = master;
  const json = (r: Route, response: unknown, status = 200) =>
    r.fulfill({ status, contentType: 'application/json', body: JSON.stringify(response) });

  await page.route('**/api/schedules/lookups', (r) => json(r, {
    response: { regions: [{ id: 1, name: 'Auckland' }], speeds: [{ id: 2, name: 'Standard' }],
      postcodeGroups: [], dropOffLocations: [], linehaulRuns: [], zones: [] },
  }));
  await page.route('**/api/schedules/clients*', (r) => json(r, {
    response: [{ id: 77, name: 'Acme Ltd' }, { id: 88, name: 'Beta Ltd' }],
  }));
  await page.route('**/api/v2/schedule-bundles', (r) => json(r, { response: [] }));
  await page.route('**/api/chain-picture-preference', (r) => json(r, { enabled: false }));
  await page.route('**/api/recurring-routes', (r) => json(r, {
    response: [route(61, 'Final mile north', 2, currentMaster), route(62, 'First mile south', 1, null)],
  }));
  await page.route('**/api/recurring-routes/*/roster*', (r) => json(r, { response: [] }));
  await page.route('**/api/recurring-routes/*/linkable-bookings*', (r) => json(r, {
    response: [{
      bookingId: 555, jobNumber: 'JOB-555', jobName: 'Lab run', clientName: 'Acme Ltd',
      pickupSummary: null, deliverySummary: null, linkedRouteId: null, isMaster: false,
      linkedToThisRoute: false, isLinehaulMasterElsewhere: false,
    }],
  }));
  await page.route('**/api/recurring-routes/*/master-booking', (r) => {
    const id = Number(new URL(r.request().url()).pathname.split('/')[3]);
    const body = r.request().postDataJSON() as Record<string, unknown>;
    calls.order.push(`route:${id}`);
    calls.routeBodies.push(body);
    const status = calls.routeStatuses.shift() ?? 200;
    if (status === 409) {
      return json(r, { message: 'Tote scanning on this route was changed by someone else after you opened it.' }, 409);
    }
    if (status !== 200) return json(r, { message: 'boom: stack trace here' }, status);
    currentMaster = (body.masterBookingId as number) || null;
    return json(r, { response: route(id, 'Final mile north', 2, currentMaster) });
  });
  await page.route('**/api/recurring-linehaul-runs', (r) => json(r, { response: [] }));
  await page.route('**/api/recurring-linehaul-rosters', (r) => json(r, { response: { rows: [] } }));
  await page.route('**/api/v2/schedules?**', (r) => json(r, {
    response: { rows: [listRow()], total: 1, page: 0, pageSize: 0 },
  }));
  await page.route('**/api/v2/schedules/*/overrides', (r) => json(r, { response: [] }));
  await page.route('**/api/v2/schedules/*/occurrences*', (r) => json(r, { response: [] }));
  await page.route('**/api/v2/schedules/*/clients', (r) => {
    const body = r.request().postDataJSON() as { clientIds?: number[] } | number[];
    const added = Array.isArray(body) ? body : body.clientIds ?? [];
    clientIds = [...clientIds, ...added.filter((c) => !clientIds.includes(c))];
    return json(r, { response: { attached: added.length } });
  });
  await page.route('**/api/v2/schedules/*/clients/*', (r) => {
    const cid = Number(new URL(r.request().url()).pathname.split('/').pop());
    clientIds = clientIds.filter((c) => c !== cid);
    return json(r, { response: true });
  });
  await page.route('**/api/v2/schedules/*', async (r) => {
    if (r.request().method() === 'PUT') {
      const body = r.request().postDataJSON() as Record<string, unknown>;
      calls.order.push('schedule');
      calls.scheduleBodies.push(body);
      return json(r, { response: { ...detail(clientIds), description: body.description } });
    }
    return json(r, { response: detail(clientIds) });
  });
  return calls;
}

const drawer = (page: Page) => page.locator('[data-drawer-panel="schedule-detail"]');
const toteSwitch = (page: Page) => drawer(page).getByTestId('final-mile-tote-switch');
const description = (page: Page) => page.getByRole('textbox', { name: 'Description', exact: true });

async function openEditor(page: Page) {
  await page.goto('/schedules-new');
  await page.getByText(SCHEDULE.name).first().click();
  await expect(page.getByTestId('schedule-modal-save')).toBeVisible();
  await expect(toteSwitch(page)).toHaveCount(1);
}

async function turnOffAndConfirm(page: Page) {
  await toteSwitch(page).click({ force: true });
  await expect(toteSwitch(page)).not.toBeChecked();
  await page.getByTestId('schedule-modal-save').click();
  const ask = page.getByRole('dialog', { name: 'Turn tote scanning off?' });
  await expect(ask).toBeVisible();
  await ask.getByRole('button', { name: 'Turn off' }).click();
}

test.describe('Schedule drawer: tote scanning on the final-mile route', () => {
  test('only the final-mile route in the delivery leg gets a switch, the shared-route text stays', async ({ page }) => {
    await page.setViewportSize({ width: 1366, height: 768 });
    await stubApis(page, 123);
    await openEditor(page);
    await expect(toteSwitch(page)).toBeChecked();
    await expect(drawer(page).getByTestId('route-tote-state')).toContainText('JOB-123');
    await expect(drawer(page).getByTestId('route-tote-shared')).toBeVisible();
    // The first-mile route collects from customers: no switch on it anywhere.
    await expect(drawer(page).getByText('First mile south').first()).toBeVisible();
    const scroll = drawer(page).locator('[data-dialog-scroll]');
    expect(await scroll.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
    await page.screenshot({ path: test.info().outputPath('drawer-top-1366.png') });
    await drawer(page).getByTestId('route-tote-state').scrollIntoViewIfNeeded();
    await page.screenshot({ path: test.info().outputPath('delivery-leg-switch-on-1366.png') });
  });

  test('turning it off sends only the route, with the master the user saw, and closes', async ({ page }) => {
    const calls = await stubApis(page, 123);
    await openEditor(page);
    await toteSwitch(page).click({ force: true });
    await drawer(page).getByTestId('route-tote-state').scrollIntoViewIfNeeded();
    await page.screenshot({ path: test.info().outputPath('delivery-leg-switch-off-1366.png') });
    await page.getByTestId('schedule-modal-save').click();
    const ask = page.getByRole('dialog', { name: 'Turn tote scanning off?' });
    await ask.getByRole('button', { name: 'Turn off' }).click();
    await expect(drawer(page)).toHaveCount(0);
    expect(calls.order).toEqual(['route:61']);
    expect(calls.routeBodies[0]).toMatchObject({ expectedMasterBookingId: 123, masterBookingId: 0 });
  });

  test('turning it on with a master and a mode sends the pick, still no schedule save', async ({ page }) => {
    const calls = await stubApis(page, null);
    await openEditor(page);
    await expect(toteSwitch(page)).not.toBeChecked();
    await toteSwitch(page).click({ force: true });
    await drawer(page).getByTestId('final-mile-master-search').fill('JOB');
    await drawer(page).getByRole('button', { name: /JOB-555/ }).click();
    await drawer(page).getByTestId('delivery-mode-2').click();
    await page.getByTestId('schedule-modal-save').click();
    await expect(drawer(page)).toHaveCount(0);
    expect(calls.order).toEqual(['route:61']);
    expect(calls.routeBodies[0]).toMatchObject({
      expectedMasterBookingId: null, masterBookingId: 555, finalMileDeliveryMode: 2,
    });
  });

  test('a schedule edit and a route edit save the schedule first, then the route', async ({ page }) => {
    const calls = await stubApis(page, 123);
    await openEditor(page);
    await description(page).fill(NOTE);
    await turnOffAndConfirm(page);
    await expect(drawer(page)).toHaveCount(0);
    expect(calls.order).toEqual(['schedule', 'route:61']);
    expect(calls.scheduleBodies[0].description).toBe(NOTE);
  });

  test('a failed route save keeps the drawer open, says the schedule was saved, and Save again sends only the route', async ({ page }) => {
    await page.setViewportSize({ width: 1366, height: 768 });
    const calls = await stubApis(page, 123);
    calls.routeStatuses.push(500);
    await openEditor(page);
    await description(page).fill(NOTE);
    await turnOffAndConfirm(page);
    const err = page.getByTestId('route-tote-save-error');
    await expect(err).toContainText('The schedule was saved.');
    await expect(err).toContainText('Tote scanning on Final mile north was not saved');
    await expect(err).toContainText('Save again to retry.');
    await expect(err).not.toContainText('stack trace');
    await expect(drawer(page)).toBeVisible();
    await page.screenshot({ path: test.info().outputPath('failed-route-save-1366.png') });

    await page.getByTestId('schedule-modal-save').click();
    await page.getByRole('dialog', { name: 'Turn tote scanning off?' }).getByRole('button', { name: 'Turn off' }).click();
    await expect(drawer(page)).toHaveCount(0);
    expect(calls.order).toEqual(['schedule', 'route:61', 'route:61']);
  });

  test('a route changed by someone else shows the server words and offers no retry', async ({ page }) => {
    const calls = await stubApis(page, 123);
    calls.routeStatuses.push(409);
    await openEditor(page);
    await turnOffAndConfirm(page);
    const err = page.getByTestId('route-tote-save-error');
    await expect(err).toContainText('changed by someone else');
    await expect(err).not.toContainText('Save again to retry.');
    await expect(drawer(page)).toBeVisible();

    // The same change would be refused again, so Save is off even with another
    // edit waiting; undoing the tote change lets that edit be saved.
    const save = page.getByTestId('schedule-modal-save');
    await description(page).fill(NOTE);
    await expect(save).toBeDisabled();
    await toteSwitch(page).click({ force: true });
    await expect(toteSwitch(page)).toBeChecked();
    await expect(save).toBeEnabled();
    await save.click();
    await expect(drawer(page)).toHaveCount(0);
    expect(calls.order).toEqual(['route:61', 'schedule']);
  });
});

test.describe('Schedule drawer: tote scanning read-only', () => {
  test('without Recurring Routes access the switch is shown but cannot change', async ({ page }) => {
    await stubApis(page, 123);
    await asTenantStaff(page, ['ro-schedules-new']);
    await openEditor(page);
    await expect(toteSwitch(page)).toBeDisabled();
    await expect(drawer(page).getByTestId('final-mile-tote-readonly'))
      .toHaveText('Changing tote scanning needs access to Recurring Routes.');
    await expect(drawer(page).getByTestId('clear-final-mile-master')).toHaveCount(0);
  });

  test('in a client override the switch is read-only, it belongs to the route', async ({ page }) => {
    await stubApis(page, 123);
    await openEditor(page);
    await drawer(page).getByRole('tab', { name: 'Clients' }).click();
    await drawer(page).getByTestId('configure-override-77').click();
    await drawer(page).getByRole('tab', { name: 'Route schedule' }).click();
    await expect(toteSwitch(page)).toBeDisabled();
    await expect(drawer(page).getByTestId('final-mile-tote-readonly'))
      .toHaveText('Tote scanning belongs to the route, so a client override cannot change it.');
  });
});

test.describe('Schedule drawer: unsaved edits survive the Clients tab', () => {
  test('attaching and then detaching a client keeps the description and the tote edit', async ({ page }) => {
    const calls = await stubApis(page, 123);
    await openEditor(page);
    await description(page).fill(NOTE);
    await toteSwitch(page).click({ force: true });

    await drawer(page).getByRole('tab', { name: 'Clients' }).click();
    await drawer(page).getByTitle('Configure this schedule for one or more clients').click();
    const attach = page.locator('[data-drawer-panel="attach-clients"]');
    await attach.getByText('Beta Ltd').click();
    await attach.getByRole('button', { name: 'Attach', exact: true }).click();
    await expect(attach).toHaveCount(0);
    await expect(drawer(page).getByText('Beta Ltd').first()).toBeVisible();

    await drawer(page).getByRole('tab', { name: 'Route schedule' }).click();
    await expect(description(page)).toHaveValue(NOTE);
    await expect(toteSwitch(page)).not.toBeChecked();

    await drawer(page).getByRole('tab', { name: 'Clients' }).click();
    await drawer(page).getByTitle('Detach this client from the schedule.').last().click();
    await expect(drawer(page).getByText('Beta Ltd')).toHaveCount(0);

    await drawer(page).getByRole('tab', { name: 'Route schedule' }).click();
    await expect(description(page)).toHaveValue(NOTE);
    await expect(toteSwitch(page)).not.toBeChecked();
    // Attach and detach saved nothing else.
    expect(calls.order).toEqual([]);
  });
});
