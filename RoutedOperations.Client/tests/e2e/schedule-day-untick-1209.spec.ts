import { test, expect, type Page, type Route } from '@playwright/test';

// UC #1209 + UC #1206 (a): what the operator sees after a schedule save that
// did not go the way they expected.
//
// Every /api/* call is stubbed. The database half (uspScheduleConvert now
// skipping blanked day rows) is verified against a real database in
// 20261217120100_ScheduleConvert_SkipBlankDayRows; this spec only proves the
// screen tells the truth about the answer it gets back.
//
// (a) A base-schedule save the server refuses (400, the N2 duplicate-row
//     guard) left its red footer text in place when the operator moved on
//     to "Edit override", so the override looked as if it had failed too.
// (b) A save that worked but could not collapse the schedule showed
//     "Saved. ... one row per day: WindowVariesByDay", which read as a
//     failure and named a database code. The banner also survived close and
//     reopen, and the form was not reloaded, so Save stayed lit and the
//     unticked day looked as if it had not gone.

const OV_CLIENT = { clientId: 77, clientCode: 'ACME', clientName: 'Acme Ltd' };

interface DayWindow {
  id: number | null;
  dayOfWeek: number;
  startTime: string;
  endTime: string;
  cutoffDay: number;
  cutoffTime: string;
  cutoffHours: number;
}

function listRow(scheduleId: number, name: string, activeDays: number[], withOverride: boolean) {
  return {
    scheduleId, name, legacyClientId: null, legacyClientCode: null,
    regionId: 1, regionName: 'Auckland', speedId: 2, speedName: 'Standard',
    activeDays, activeZonesCount: 0, clientCount: 1, postcodeCount: 0, polygonCount: 0,
    autoBook: true, hasActiveLinehaul: false, linkedClientCodes: [OV_CLIENT.clientCode],
    baseScheduleId: null, isCollapsed: false, occurrencesAhead: null,
    ...(withOverride ? { overrides: [{ ...OV_CLIENT, deltaLabels: ['Cut-off'] }] } : {}),
  };
}

function detail(scheduleId: number, name: string, dayWindows: DayWindow[]) {
  return {
    scheduleId, name, legacyClientId: null, legacyClientCode: null,
    regionId: 1, regionName: 'Auckland', pickupDepotId: 1, pickupDepotName: 'Auckland',
    speedId: 2, speedName: 'Standard', parentSpeedId: 2, parentSpeedName: 'Standard',
    postcodeGroupId: null, postcodeGroupName: null,
    pickupPostcodeGroupId: null, pickupPostcodeGroupName: null, pickupRatingSpeed: null,
    originType: 'depot', originRegionId: null, originRegionName: null, clientsMissingGeocode: [],
    autoBook: true, bookPickup: false, applyPickupCutoff: false, pickupCutoff: null,
    storageState: null, deliveryState: null, pickupBoxDiscount: null,
    dropOffLocationId: null, dropOffLocationName: null, description: null,
    dayWindows,
    zones: [], pickupZones: [], linehauls: [],
    clientIds: [OV_CLIENT.clientId], clientCodes: [OV_CLIENT.clientCode],
    clientNames: [OV_CLIENT.clientName], clientLinkedUtcs: [null],
    postcodeIds: [], polygonIds: [],
    displayName: null, displayDescription: null, isActive: true, isDefault: false,
    isCollapsed: false, occurrencesAhead: null, convertRefusalReasons: null,
  };
}

/** Mon 08-17, Tue 08-17, Wed 09-15: the windows differ, so it is per-day. */
function threeDays(scheduleId: number): DayWindow[] {
  return [
    { id: scheduleId * 10 + 1, dayOfWeek: 1, startTime: '08:00', endTime: '17:00', cutoffDay: 1, cutoffTime: '07:00', cutoffHours: 0 },
    { id: scheduleId * 10 + 2, dayOfWeek: 2, startTime: '08:00', endTime: '17:00', cutoffDay: 2, cutoffTime: '07:00', cutoffHours: 0 },
    { id: scheduleId * 10 + 3, dayOfWeek: 3, startTime: '09:00', endTime: '15:00', cutoffDay: 3, cutoffTime: '07:00', cutoffHours: 0 },
  ];
}

const GUARDED = { id: 600, name: 'Duplicate Row Run' };
const PER_DAY = { id: 601, name: 'Per Day Xmas Run' };

interface StubOptions {
  /** PUT answer for the base schedule. */
  onPut: (id: number, body: Record<string, unknown>) =>
    { status: 200; refusal: string } | { status: 400; message: string };
  /** Receives every PUT body. */
  saves?: Record<string, unknown>[];
  /** Override PUT answer; default 200. */
  onOverridePut?: () => { status: number; message?: string };
  /** Counts GET of a single schedule detail, keyed by id. */
  detailGets?: Map<number, number>;
}

async function stubApis(page: Page, opts: StubOptions) {
  // The server's copy of each schedule's day rows. A 200 PUT replaces it, so
  // the refetch after a save returns what was really stored.
  const stored = new Map<number, DayWindow[]>([
    [GUARDED.id, threeDays(GUARDED.id)],
    [PER_DAY.id, threeDays(PER_DAY.id)],
  ]);
  const nameOf = (id: number) => (id === GUARDED.id ? GUARDED.name : PER_DAY.name);
  const json = (route: Route, response: unknown, status = 200) =>
    route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(response) });

  await page.route('**/api/schedules/lookups', (route) => json(route, {
    response: { regions: [{ id: 1, name: 'Auckland' }], speeds: [{ id: 2, name: 'Standard' }],
      postcodeGroups: [], dropOffLocations: [], linehaulRuns: [], zones: [] },
  }));
  await page.route('**/api/schedules/clients*', (route) => json(route, { response: [] }));
  await page.route('**/api/v2/schedule-bundles', (route) => json(route, { response: [] }));
  await page.route('**/api/recurring-routes', (route) => json(route, { response: [] }));
  await page.route('**/api/v2/schedules?**', (route) => json(route, {
    response: {
      rows: [...stored.entries()].map(([id, days]) =>
        listRow(id, nameOf(id), days.map((d) => d.dayOfWeek), id === GUARDED.id)),
      total: 2, page: 0, pageSize: 0,
    },
  }));
  await page.route('**/api/v2/schedules/*/overrides', (route) => {
    const id = Number(new URL(route.request().url()).pathname.split('/').slice(-2)[0]);
    return json(route, {
      response: id === GUARDED.id
        ? [{
            scheduleId: GUARDED.id, ...OV_CLIENT,
            schedule: { cutoffDay: null, cutoffTime: '06:00', weekDays: null, isActive: null,
              displayName: null, displayDescription: null, occurrencesAhead: null },
            collection: null, delivery: null, updatedUtc: '2026-12-01T00:00:00Z', updatedBy: null,
          }]
        : [],
    });
  });
  await page.route('**/api/v2/schedules/*/overrides/*', (route) => {
    const a = opts.onOverridePut?.() ?? { status: 200 };
    return a.status === 200 ? json(route, { response: null }) : json(route, { message: a.message }, a.status);
  });
  await page.route('**/api/v2/schedules/*/occurrences*', (route) => json(route, { response: [] }));
  await page.route('**/api/v2/schedules/*', async (route) => {
    const id = Number(new URL(route.request().url()).pathname.split('/').pop());
    if (route.request().method() === 'PUT') {
      const body = route.request().postDataJSON() as Record<string, unknown>;
      opts.saves?.push(body);
      const answer = opts.onPut(id, body);
      if (answer.status === 400) return json(route, { message: answer.message }, 400);
      const sent = (body.dayWindows as DayWindow[]) ?? [];
      const saved = sent.map((d) => ({ ...d, id: d.id ?? id * 10 + d.dayOfWeek }));
      stored.set(id, saved);
      return json(route, {
        response: { ...detail(id, nameOf(id), saved), convertRefusalReasons: answer.refusal },
      });
    }
    opts.detailGets?.set(id, (opts.detailGets.get(id) ?? 0) + 1);
    return json(route, { response: detail(id, nameOf(id), stored.get(id) ?? []) });
  });
}

const GUARD_MESSAGE = 'Schedule #600 has more than one live day row for Wednesday. This screen '
  + 'shows only one row per day, so saving would blank the other rows and delete their zones and '
  + 'linehaul legs. Nothing was saved. Ask support to merge the duplicate rows first.';

// UC #1206 (b) / D4: the refusal ScheduleService.SyncDayRowsAsync now sends
// when duplicate rows really differ (identical ones are merged by the save).
// Three weekdays, as on Urgent prod #2101, so the text is long.
const DIFFERING_ROWS_MESSAGE = 'Schedule #600 has more than one live day row for Monday, Tuesday '
  + 'and Wednesday, and those rows book differently. '
  + 'Monday: this screen shows row 6001; row 6091 books differently. '
  + 'Tuesday: this screen shows row 6002; row 6092 and row 6093 book differently. '
  + 'Wednesday: this screen shows row 6003; row 6094 books differently. '
  + 'This screen shows only one row per day and cannot choose between them. '
  + 'Nothing was saved. Ask support to merge the duplicate rows first.';

/** True when the element's own text is cut off ("Canc", "Sav"). */
async function isClipped(page: Page, testIdOrName: { testId?: string; name?: string }) {
  const el = testIdOrName.testId
    ? page.getByTestId(testIdOrName.testId)
    : page.getByRole('button', { name: testIdOrName.name, exact: true });
  // Mantine hides overflow on the label span, so a squeezed button keeps its
  // full text in the DOM and only the label's scrollWidth gives it away.
  return el.evaluate((node) => {
    const label = (node.querySelector('span span') ?? node) as HTMLElement;
    return label.scrollWidth > label.clientWidth + 1;
  });
}


test.describe('UC #1209 / #1206: schedule save feedback', () => {
  test('(a) a refused base save does not leave its error on the override editor', async ({ page }) => {
    await stubApis(page, { onPut: () => ({ status: 400, message: GUARD_MESSAGE }) });
    await page.goto('/schedules-new');
    await page.getByText(GUARDED.name).first().click();

    // Operating days sit above the tabs now, so there is no tab to click.
    // FE5: a schedule with days opens with the Operating days block folded.
    await page.getByTestId('operating-days-toggle').click();
    await page.getByTestId('days-tab-toggle-3').uncheck();
    await page.getByTestId('schedule-modal-save').click();
    await expect(page.getByText('more than one live day row')).toBeVisible();

    // The operator moves on to the client's override. That save has not
    // been tried, so nothing in the footer may say it failed.
    await page.getByRole('tab', { name: 'Clients', exact: true }).click();
    await page.getByTestId(`configure-override-${OV_CLIENT.clientId}`).click();
    // Spec C: the unsaved day edit is dropped on the way in, so it asks first.
    await page.getByRole('button', { name: 'Discard changes' }).click();
    await expect(page.getByTestId('override-modal-save')).toBeVisible();
    await expect(page.getByText('more than one live day row')).toHaveCount(0);
  });

  test('(b) a save that could not collapse explains it plainly, reloads, and does not linger', async ({ page }) => {
    const saves: Record<string, unknown>[] = [];
    await stubApis(page, {
      saves,
      onPut: () => ({ status: 200, refusal: 'WindowVariesByDay;PayloadVaries:StartTime;' }),
    });
    await page.goto('/schedules-new');
    await page.getByText(PER_DAY.name).first().click();

    // Operating days sit above the tabs now, so there is no tab to click.
    // FE5: a schedule with days opens with the Operating days block folded.
    await page.getByTestId('operating-days-toggle').click();
    await page.getByTestId('days-tab-toggle-3').uncheck();
    await page.getByTestId('schedule-modal-save').click();

    // Wednesday really was left out of the save.
    await expect.poll(() => saves.length).toBe(1);
    expect((saves[0].dayWindows as DayWindow[]).map((d) => d.dayOfWeek)).toEqual([1, 2]);

    // Plain words: the save worked, and why the days stay separate. No
    // leading "Saved." that reads as a failure, and no database code.
    const notice = page.getByTestId('schedule-convert-notice');
    await expect(notice).toContainText('Your changes are saved.');
    await expect(notice).toContainText('the start or end time is not the same on every day');
    await expect(notice).not.toContainText(/^Saved\./);
    await expect(notice).not.toContainText('WindowVariesByDay');
    await expect(notice).not.toContainText('PayloadVaries');

    // The form reloaded from the server: Wednesday stays unticked and there
    // is nothing left to save.
    await expect(page.getByTestId('days-tab-toggle-3')).not.toBeChecked();
    await expect(page.getByTestId('schedule-modal-save')).toBeDisabled();

    // Close and reopen: the notice belonged to that save, not this visit.
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(page.getByTestId('schedule-modal-save')).toHaveCount(0);
    await page.getByText(PER_DAY.name).first().click();
    // Operating days sit above the tabs now, so there is no tab to click.
    await expect(page.getByTestId('days-tab-toggle-1')).toBeChecked();
    await expect(page.getByTestId('days-tab-toggle-3')).not.toBeChecked();
    await expect(page.getByTestId('schedule-convert-notice')).toHaveCount(0);
  });

  test('(c) a real override save error still shows after the base error was cleared', async ({ page }) => {
    await stubApis(page, {
      onPut: () => ({ status: 400, message: GUARD_MESSAGE }),
      onOverridePut: () => ({ status: 400, message: 'Override write refused by review stub' }),
    });
    await page.goto('/schedules-new');
    await page.getByText(GUARDED.name).first().click();
    // Operating days sit above the tabs now, so there is no tab to click.
    // FE5: a schedule with days opens with the Operating days block folded.
    await page.getByTestId('operating-days-toggle').click();
    await page.getByTestId('days-tab-toggle-3').uncheck();
    await page.getByTestId('schedule-modal-save').click();
    await expect(page.getByText('more than one live day row')).toBeVisible();
    await page.getByRole('tab', { name: 'Clients', exact: true }).click();
    await page.getByTestId(`configure-override-${OV_CLIENT.clientId}`).click();
    // Spec C: the unsaved day edit is dropped on the way in, so it asks first.
    await page.getByRole('button', { name: 'Discard changes' }).click();
    await expect(page.getByTestId('override-modal-save')).toBeVisible();
    await expect(page.getByText('more than one live day row')).toHaveCount(0);
    // make the override dirty if Save is disabled, then save
    const save = page.getByTestId('override-modal-save');
    if (await save.isDisabled()) {
      const dn = page.getByLabel(/display name/i).first();
      await dn.fill('Review edit');
    }
    await save.click();
    await expect(page.getByText('Override write refused by review stub').first()).toBeVisible();
  });

  test('(d) convert notice cleared on switch to override, guard wording, no refetch loop', async ({ page }) => {
    const detailGets = new Map<number, number>();
    const saves: Record<string, unknown>[] = [];
    await stubApis(page, {
      saves, detailGets,
      onPut: () => ({ status: 200, refusal: 'Not collapsed: cutoffs differ by day' }),
    });
    await page.goto('/schedules-new');
    await page.getByText(GUARDED.name).first().click();
    // Operating days sit above the tabs now, so there is no tab to click.
    // FE5: a schedule with days opens with the Operating days block folded.
    await page.getByTestId('operating-days-toggle').click();
    await page.getByTestId('days-tab-toggle-3').uncheck();
    const before = detailGets.get(GUARDED.id) ?? 0;
    await page.getByTestId('schedule-modal-save').click();
    const notice = page.getByTestId('schedule-convert-notice');
    await expect(notice).toHaveText(/because cutoffs differ by day\.$/);
    await expect(notice).not.toContainText('Not collapsed');
    await page.waitForTimeout(2500);
    const after = detailGets.get(GUARDED.id) ?? 0;
    expect(saves.length).toBe(1);
    expect(after - before).toBeLessThanOrEqual(2);
    await expect(page.getByTestId('days-tab-toggle-3')).not.toBeChecked();
    await page.getByRole('tab', { name: 'Clients', exact: true }).click();
    await page.getByTestId(`configure-override-${OV_CLIENT.clientId}`).click();
    await expect(page.getByTestId('override-modal-save')).toBeVisible();
    await expect(page.getByTestId('schedule-convert-notice')).toHaveCount(0);
  });

  test('(e) a refusal for duplicate rows that differ names the rows and leaves Save and Cancel readable', async ({ page }) => {
    // The width of the UC #1206 screenshot, where the guard text already
    // squeezed the buttons to "Canc" / "Sav".
    await page.setViewportSize({ width: 960, height: 720 });
    await stubApis(page, { onPut: () => ({ status: 400, message: DIFFERING_ROWS_MESSAGE }) });
    await page.goto('/schedules-new');
    await page.getByText(GUARDED.name).first().click();

    // Operating days sit above the tabs now, so there is no tab to click.
    // FE5: a schedule with days opens with the Operating days block folded.
    await page.getByTestId('operating-days-toggle').click();
    await page.getByTestId('days-tab-toggle-3').uncheck();
    await page.getByTestId('schedule-modal-save').click();

    // Support needs the row ids to know which rows to merge, and the
    // operator needs to know the save did not happen.
    await expect(page.getByText('row 6091 books differently')).toBeVisible();
    await expect(page.getByText(/row 6092 and row 6093 book differently/)).toBeVisible();
    await expect(page.getByText(/Nothing was saved\./)).toBeVisible();

    // The long text must not squeeze the buttons into "Canc" / "Sav".
    expect(await isClipped(page, { name: 'Cancel' })).toBe(false);
    expect(await isClipped(page, { testId: 'schedule-modal-save' })).toBe(false);
  });
});
