import { test, expect, type Page, type Route } from '@playwright/test';

// E2E for UC #1207 "Cannot delete a postcode zone group even when it is
// linked to no schedules", on the screen the ticket shows (Schedules NEW >
// Zone groups > Postcode Groups).
//
// WHAT THIS COVERS, AND WHAT IT DOES NOT
//
// Every /api/* call is stubbed with page.route, so this proves what the
// OPERATOR sees and which call the page makes:
//   * an unused group's modal offers Delete, the confirm names the postcodes
//     that go with it, and confirming sends DELETE and drops the row;
//   * a group a schedule uses offers no Delete in the modal;
//   * a refusal shows the server's own words, not "HTTP 400 at ...";
//   * the list's counts follow the modal after it closes and after the tab
//     is shown again (the "Pickup 1" next to "No schedule references");
//   * while a delete is in flight Delete is disabled (modal and row menu),
//     so a second click sends no second DELETE, and a list reload answered
//     late cannot put the deleted row back (review F6).
//
// It does NOT prove the rows are deleted, or which references refuse. That
// is the service's job, pinned by PostcodeGroupEffectiveScheduleTests (xUnit,
// SQLite) and by the rolled-back delete against local NZ and US.

const json = (route: Route, response: unknown, status = 200) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify({ response }) });

const UNUSED = {
  id: 58, name: 'STD Regional 2,3', depotId: 4, depotName: 'Hamilton', clientId: null, clientCode: null,
  postcodeCount: 14, zoneCount: 2, polygonCount: 0, deliveryScheduleCount: 0, pickupScheduleCount: 0,
};
const USED = {
  id: 59, name: 'STD Metro', depotId: 4, depotName: 'Hamilton', clientId: null, clientCode: null,
  postcodeCount: 3, zoneCount: 1, polygonCount: 0, deliveryScheduleCount: 1, pickupScheduleCount: 0,
};

const zones = (n: number) => [{
  zone: 2, label: 'Cambridge', memberCount: n,
  members: Array.from({ length: n }, (_, i) => ({ id: 700 + i, code: `${3432 + i}`, value: 3432 + i, suburb: null })),
}];

interface State {
  groups: (typeof UNUSED)[];
  /** What the server says for group 58: pickup schedules on the list row. */
  pickupOn58: number;
  deletes: number[];
  /** Set to answer the DELETE with a 400 and this message. */
  refuse: string | null;
  /** Set to hold the DELETE answer until the test opens it. */
  deleteGate: Promise<void> | null;
  /** Set to hold the light list answer (taken when the request arrived). */
  listGate: Promise<void> | null;
}

function gate() {
  let open!: () => void;
  const p = new Promise<void>((resolve) => { open = resolve; });
  return { p, open };
}

async function stub(page: Page): Promise<State> {
  const state: State = {
    groups: [UNUSED, USED], pickupOn58: 0, deletes: [], refuse: null, deleteGate: null, listGate: null,
  };
  await page.route('**/api/v2/schedules?**', (r) => json(r, { items: [], total: 0 }));
  await page.route('**/api/v2/schedule-bundles', (r) => json(r, []));
  await page.route('**/api/recurring-routes', (r) => json(r, []));
  await page.route('**/api/recurring-linehaul-runs', (r) => json(r, []));
  await page.route('**/api/schedules/lookups', (r) => json(r, {
    depots: [], speeds: [], couriers: [], clients: [], dropOffLocations: [],
    postcodeGroups: [], linehaulRuns: [], zoneNumbers: [], storageStates: [],
    deliveryStates: [], pickupBoxDiscounts: [],
  }));
  await page.route('**/api/territory/postcode-groups/health', (r) => json(r, []));
  const groups = () => state.groups.map((g) => (g.id === 58 ? { ...g, pickupScheduleCount: state.pickupOn58 } : g));
  await page.route('**/api/territory/bootstrap', (r) => json(r, {
    countryCode: 'NZ', depots: [{ id: 4, name: 'Hamilton', active: true }],
    postcodeGroups: groups(),
    nzPostcodes: [], usZipZones: [], zoneNames: [], zoneGroups: [],
  }));
  // The light list the tab refreshes its counts from (not the bootstrap,
  // which carries every postcode row).
  await page.route('**/api/territory/postcode-groups', async (r) => {
    const body = groups();
    if (state.listGate) await state.listGate;
    return json(r, body);
  });
  await page.route('**/api/territory/postcode-groups/58/detail', (r) => json(r, {
    group: UNUSED, zones: zones(14), schedules: [], polygons: [],
  }));
  await page.route('**/api/territory/postcode-groups/59/detail', (r) => json(r, {
    group: USED, zones: zones(3),
    schedules: [{ scheduleId: 2908, name: 'HAM Morning', usedForDelivery: true, usedForPickup: false, dayCount: 5 }],
    polygons: [],
  }));
  await page.route('**/api/territory/postcode-groups/*/map', (r) => json(r, {
    postcodeGroupId: 58, postcodeGroupName: UNUSED.name, depotId: 4, depotName: 'Hamilton',
    depotLatitude: null, depotLongitude: null, shapes: [], codesWithNoShape: [],
  }));
  await page.route('**/api/territory/postcode-groups/58', async (route) => {
    if (route.request().method() !== 'DELETE') return route.fallback();
    state.deletes.push(58);
    if (state.deleteGate) await state.deleteGate;
    if (state.refuse) {
      return route.fulfill({
        status: 400, contentType: 'application/json', body: JSON.stringify({ message: state.refuse }),
      });
    }
    state.groups = state.groups.filter((g) => g.id !== 58);
    return json(route, 'Deleted');
  });
  return state;
}

async function openGroups(page: Page) {
  await page.goto('/schedules-new?tab=zonegroups');
  await expect(page.getByText(UNUSED.name).first()).toBeVisible();
}

const row = (page: Page, name: string) => page.getByRole('row').filter({ hasText: name });
const pickupLink = (page: Page) => row(page, UNUSED.name).getByTitle(`Pickup schedules using ${UNUSED.name}`);

test.describe('UC #1207 - delete a postcode group from its modal', () => {
  test('an unused group offers Delete; the confirm names its postcodes and the row goes', async ({ page }) => {
    const state = await stub(page);
    await openGroups(page);
    await page.getByText(UNUSED.name).first().click();
    const modal = page.getByRole('dialog');
    await expect(modal).toContainText('No schedule references this group');

    await modal.getByRole('button', { name: 'Delete', exact: true }).click();
    const confirm = page.getByRole('dialog').filter({ hasText: 'Permanently delete' });
    await expect(confirm).toContainText(
      'Permanently delete postcode group "STD Regional 2,3"? This also deletes its 14 postcodes.');
    await confirm.getByRole('button', { name: 'Delete', exact: true }).click();

    await expect.poll(() => state.deletes).toEqual([58]);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.getByText('Postcode Group deleted')).toBeVisible();
    await expect(row(page, UNUSED.name)).toHaveCount(0);
    await expect(row(page, USED.name)).toHaveCount(1);
  });

  test('a group a schedule uses offers no Delete in its modal', async ({ page }) => {
    await stub(page);
    await openGroups(page);
    await page.getByText(USED.name).first().click();
    const modal = page.getByRole('dialog');
    await expect(modal.getByRole('button', { name: 'Bind polygons' })).toBeVisible();
    await expect(modal.getByRole('button', { name: 'Delete', exact: true })).toHaveCount(0);
  });

  test('a refused delete shows the server message and keeps the modal open', async ({ page }) => {
    const state = await stub(page);
    state.refuse = 'This postcode group still has 3 zone prices. Remove them first.';
    await openGroups(page);
    await page.getByText(UNUSED.name).first().click();
    await page.getByRole('dialog').getByRole('button', { name: 'Delete', exact: true }).click();
    await page.getByRole('dialog').filter({ hasText: 'Permanently delete' })
      .getByRole('button', { name: 'Delete', exact: true }).click();

    await expect(page.getByText('This postcode group still has 3 zone prices. Remove them first.')).toBeVisible();
    await expect(page.getByText(/HTTP 400/)).toHaveCount(0);
    await expect(page.getByRole('dialog').filter({ hasText: 'No schedule references this group' })).toBeVisible();
    await expect(row(page, UNUSED.name)).toHaveCount(1);
  });
});

test.describe('UC #1207 - the list counts follow the modal', () => {
  test('closing the modal reloads the row, so Pickup agrees with "No schedule references"', async ({ page }) => {
    const state = await stub(page);
    state.pickupOn58 = 1; // stale: a schedule dropped the group after the list loaded
    await openGroups(page);
    await expect(pickupLink(page)).toHaveText('1 schedule'); // FE7 rule 5: no bare number
    state.pickupOn58 = 0;

    await page.getByText(UNUSED.name).first().click();
    await page.getByRole('dialog').locator('button[data-primary="true"]', { hasText: 'Close' }).click();

    // A zero count is plain text, not a link.
    await expect(pickupLink(page)).toHaveCount(0);
  });

  test('showing the Postcode Groups view again reloads the counts', async ({ page }) => {
    const state = await stub(page);
    state.pickupOn58 = 1;
    await openGroups(page);
    await expect(pickupLink(page)).toHaveText('1 schedule'); // FE7 rule 5: no bare number
    state.pickupOn58 = 0;

    await page.getByRole('radio', { name: 'Postcodes' }).check();
    await page.getByRole('radio', { name: 'Postcode Groups' }).check();

    // A zero count is plain text, not a link.
    await expect(pickupLink(page)).toHaveCount(0);
  });
});

test.describe('UC #1207 - one delete at a time (review F6)', () => {
  test('Delete in the modal is disabled while the DELETE is in flight; a second click sends nothing', async ({ page }) => {
    const state = await stub(page);
    const held = gate();
    state.deleteGate = held.p;
    await openGroups(page);
    await page.getByText(UNUSED.name).first().click();
    const modalDelete = page.getByRole('dialog').filter({ hasText: 'No schedule references this group' })
      .getByRole('button', { name: 'Delete', exact: true });
    await modalDelete.click();
    await page.getByRole('dialog').filter({ hasText: 'Permanently delete' })
      .getByRole('button', { name: 'Delete', exact: true }).click();
    await expect.poll(() => state.deletes).toEqual([58]);

    await expect(modalDelete).toBeDisabled();
    await modalDelete.click({ force: true });
    await expect(page.getByRole('dialog').filter({ hasText: 'Permanently delete' })).toHaveCount(0);

    held.open();
    await expect(page.getByText('Postcode Group deleted')).toBeVisible();
    expect(state.deletes).toEqual([58]);
  });

  test('Delete in the row menu is disabled while a DELETE is in flight', async ({ page }) => {
    const state = await stub(page);
    const held = gate();
    state.deleteGate = held.p;
    await openGroups(page);
    await row(page, UNUSED.name).getByRole('button', { name: 'Row actions' }).click();
    await page.getByRole('menuitem', { name: 'Delete' }).click();
    await page.getByRole('dialog').filter({ hasText: 'Permanently delete' })
      .getByRole('button', { name: 'Delete', exact: true }).click();
    await expect.poll(() => state.deletes).toEqual([58]);

    await row(page, USED.name).getByRole('button', { name: 'Row actions' }).click();
    await expect(page.getByRole('menuitem', { name: 'Delete' })).toBeDisabled();
    await page.keyboard.press('Escape');

    held.open();
    await expect(row(page, UNUSED.name)).toHaveCount(0);
    expect(state.deletes).toEqual([58]);
  });

  test('a list reload answered after the delete does not bring the deleted row back', async ({ page }) => {
    const state = await stub(page);
    const heldDelete = gate();
    const heldList = gate();
    state.deleteGate = heldDelete.p;
    await openGroups(page);
    await page.getByText(UNUSED.name).first().click();
    await page.getByRole('dialog').getByRole('button', { name: 'Delete', exact: true }).click();
    await page.getByRole('dialog').filter({ hasText: 'Permanently delete' })
      .getByRole('button', { name: 'Delete', exact: true }).click();
    await expect.poll(() => state.deletes).toEqual([58]);

    // Close the modal mid-delete: its reload is taken while group 58 still
    // exists, and is held until after the delete and the full reload land.
    state.listGate = heldList.p;
    const staleRequest = page.waitForRequest((r) => r.url().endsWith('/api/territory/postcode-groups') && r.method() === 'GET');
    await page.getByRole('dialog').locator('button[data-primary="true"]', { hasText: 'Close' }).click();
    await staleRequest;

    heldDelete.open();
    await expect(page.getByText('Postcode Group deleted')).toBeVisible();
    await expect(row(page, UNUSED.name)).toHaveCount(0);

    const staleResponse = page.waitForResponse((r) => r.url().endsWith('/api/territory/postcode-groups'));
    heldList.open();
    await staleResponse;
    // Give React a moment to apply the late answer if the page took it.
    await page.waitForTimeout(500);
    await expect(row(page, UNUSED.name)).toHaveCount(0);
    await expect(row(page, USED.name)).toHaveCount(1);
  });

  // FE6: the edit drawers toasted the raw error, so the server's reference was
  // lost and support could not find the refusal in the log. They now use the
  // same messageWithRef as the delete next to them.
  test('a refused save in the edit drawer shows the server message with its reference', async ({ page }) => {
    await stub(page);
    let puts = 0;
    await page.route('**/api/territory/postcode-groups/58', (route) => {
      if (route.request().method() !== 'PUT') return route.fallback();
      puts++;
      return route.fulfill({
        status: 400, contentType: 'application/json',
        body: JSON.stringify({ message: 'That name is already used.', messageId: 'abcdef12-3456-7890-abcd-ef1234567890' }),
      });
    });
    await openGroups(page);
    await row(page, UNUSED.name).getByRole('button', { name: 'Row actions' }).click();
    await page.getByRole('menuitem', { name: 'Edit' }).click();
    const drawer = page.getByRole('dialog').filter({ hasText: `Edit "${UNUSED.name}"` });
    await drawer.getByRole('button', { name: 'Save', exact: true }).click();
    await expect.poll(() => puts).toBe(1);
    await expect(page.getByText('That name is already used. (ref abcdef12)')).toBeVisible();
    await expect(drawer).toBeVisible();
  });
});
