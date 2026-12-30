// "Who can book this schedule" has to be a setting the operator can change,
// and the one the header actually holds.
//
// WHY these exist. Until 2026-10-21 the radio pair was disabled and its
// checked state was computed in the component as
// `legacyClientId == null && clientIds.length === 0`. Two consequences, both
// visible to operations:
//
//   * On a schedule every client can book that also had a client configured
//     on it, the pair selected "Specific clients" while the booking
//     functions kept offering it to everybody. Anisah's 20 Oct schedule was
//     that shape. The screen disagreed with the database and there was no way
//     to tell which was right.
//   * Nothing the operator clicked could change the header either way, so a
//     schedule created as a default stayed one for good.
//
// Spec section 6.1, rules 1 to 5 (KEVIN-SCHEDULES-ZONES-FOLLOWUPS-2026-10-16).
// These assert the control edits state and ships it, and that the reading
// comes off `isDefault` rather than off the client count; the server-side
// half of rule 3 is pinned in ScheduleServiceTests.

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { renderWithProviders } from '../../test/renderWithProviders';
import { server } from '../../test/server';
import { ScheduleDetailModal } from './ScheduleDetailModal';

const SCHEDULE_ID = 2908;

/** A schedule EVERY client can book that ALSO has one client configured on
 *  it. The combination is the whole point: the old code could not represent
 *  it, so it rendered as client-specific. */
function detail(overrides: Record<string, unknown> = {}) {
  return {
    scheduleId: SCHEDULE_ID,
    name: 'Waikato Morning Chilled',
    legacyClientId: null,
    legacyClientCode: null,
    regionId: 39,
    regionName: 'Hamilton',
    pickupDepotId: 43,
    pickupDepotName: 'Tauranga',
    speedId: 122,
    speedName: 'Morning',
    parentSpeedId: null,
    parentSpeedName: null,
    postcodeGroupId: null,
    postcodeGroupName: null,
    pickupPostcodeGroupId: null,
    pickupPostcodeGroupName: null,
    pickupRatingSpeed: null,
    originType: 'depot',
    originRegionId: null,
    originRegionName: null,
    clientsMissingGeocode: [],
    autoBook: true,
    bookPickup: false,
    applyPickupCutoff: false,
    pickupCutoff: null,
    storageState: null,
    deliveryState: null,
    pickupBoxDiscount: null,
    dropOffLocationId: null,
    dropOffLocationName: null,
    description: null,
    dayWindows: [
      { id: 9001, dayOfWeek: 1, startTime: '08:00', endTime: '17:00', cutoffDay: 1, cutoffTime: '15:00' },
    ],
    zones: [],
    pickupZones: [],
    linehauls: [],
    clientIds: [41],
    clientCodes: ['AAA'],
    clientNames: ['Client A'],
    clientLinkedUtcs: ['2026-10-20T00:00:00Z'],
    postcodeIds: [],
    polygonIds: [],
    displayName: null,
    displayDescription: null,
    isActive: true,
    isCollapsed: false,
    occurrencesAhead: null,
    convertRefusalReasons: null,
    isDefault: true,
    ...overrides,
  };
}

/** Captures the PUT body so the assertions are about what reaches the API,
 *  not about component state. */
let lastPut: Record<string, unknown> | null = null;

function installHandlers(payload: Record<string, unknown>) {
  lastPut = null;
  server.use(
    http.get(`/api/v2/schedules/${SCHEDULE_ID}`, () =>
      HttpResponse.json({ response: payload })),
    http.get(`/api/v2/schedules/${SCHEDULE_ID}/overrides`, () =>
      HttpResponse.json({ response: [] })),
    http.get(`/api/v2/schedules/${SCHEDULE_ID}/occurrences`, () =>
      HttpResponse.json({ response: [] })),
    http.get('/api/schedules/lookups', () =>
      HttpResponse.json({
        response: {
          depots: [{ id: 39, name: 'Hamilton' }, { id: 43, name: 'Tauranga' }],
          speeds: [{ id: 122, name: 'Morning' }],
          postcodeGroups: [], storageStates: [], deliveryStates: [],
          pickupBoxDiscounts: [], linehaulRuns: [], zoneNumbers: [1, 2, 3],
          dropOffLocations: [], couriers: [], clients: [],
        },
      })),
    http.get('/api/recurring-routes', () => HttpResponse.json({ response: [] })),
    // The Coverage tab fetches these on mount. Stubbed so the run has no
    // unhandled request: an unhandled fetch rejects after the test has
    // finished, which is one of the three ways this suite flakes only on CI.
    http.get('/api/bulk-polygons', () => HttpResponse.json({ response: [] })),
    http.put(`/api/v2/schedules/${SCHEDULE_ID}`, async ({ request }) => {
      lastPut = (await request.json()) as Record<string, unknown>;
      return HttpResponse.json({ response: { ...payload, convertRefusalReasons: null } });
    }),
  );
}

function renderModal() {
  return renderWithProviders(
    <ScheduleDetailModal
      scheduleId={SCHEDULE_ID}
      onClose={() => {}}
      onAttachClients={() => {}}
      onOpenSchedule={() => {}}
      onOpenOverride={() => {}}
    />,
  );
}


// Spec C: the drawer opens on Route schedule, so "Who can book" (Clients tab)
// is one click away.
async function showClientsTab() {
  await userEvent.click(await screen.findByRole('tab', { name: 'Clients' }));
}
describe('Schedule detail modal - who can book this schedule (spec 6.1)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('reads the selection off the header flag, not off how many clients are configured', async () => {
    // One client configured, isDefault true. The old derivation selected
    // "Specific clients" here, which contradicted the header.
    installHandlers(detail());
    renderModal();
    await showClientsTab();

    const all = await screen.findByTestId('who-can-book-all-clients');
    const specific = screen.getByTestId('who-can-book-specific-clients');
    expect(all).toBeChecked();
    expect(specific).not.toBeChecked();
    // And the client IS shown as configured, so the two facts coexist.
    expect(screen.getByText('AAA')).toBeInTheDocument();
  });

  it('selects Specific clients when the header says so, with the same client count', async () => {
    installHandlers(detail({ isDefault: false }));
    renderModal();
    await showClientsTab();

    expect(await screen.findByTestId('who-can-book-specific-clients')).toBeChecked();
    expect(screen.getByTestId('who-can-book-all-clients')).not.toBeChecked();
  });

  it('is editable and ships the operator choice in the save body', async () => {
    installHandlers(detail());
    const user = userEvent.setup();
    renderModal();
    await showClientsTab();

    const specific = await screen.findByTestId('who-can-book-specific-clients');
    expect(specific).toBeEnabled();      // it was `disabled` before 6.1
    await user.click(specific);
    expect(specific).toBeChecked();

    // Save is gated on the form being dirty, so the click alone has to be
    // enough to enable it. That is the half that proves the radio reaches the
    // same form state everything else is saved from.
    const save = screen.getByRole('button', { name: /^Save/ });
    await waitFor(() => expect(save).toBeEnabled());
    await user.click(save);

    await waitFor(() => expect(lastPut).not.toBeNull());
    expect(lastPut!.isDefault).toBe(false);
  });

  it('refuses to save Specific clients with nothing configured, and names the fix', async () => {
    // Rule 3's operator-facing half. The server refuses this too; catching it
    // here means the operator reads a sentence about their own screen instead
    // of a server error after a round trip.
    installHandlers(detail({ clientIds: [], clientCodes: [], clientNames: [], clientLinkedUtcs: [] }));
    const user = userEvent.setup();
    renderModal();
    await showClientsTab();

    await user.click(await screen.findByTestId('who-can-book-specific-clients'));
    const save = screen.getByRole('button', { name: /^Save/ });
    await waitFor(() => expect(save).toBeEnabled());
    await user.click(save);

    expect(await screen.findByText(/Configure at least one client/i)).toBeInTheDocument();
    expect(lastPut).toBeNull();          // nothing was sent
  });
});

// D2 (Marcus, 6 Nov, option 3): a schedule for specific clients can hide the
// same-lane defaults from its clients. The switch only means something on a
// non-default schedule, so it is only offered there, and it has to reach the
// PUT body or the availability functions never see it.
describe('Schedule detail modal - hide default schedules (D2)', () => {
  it('is not offered on a default schedule', async () => {
    installHandlers(detail());
    renderModal();
    await showClientsTab();
    await screen.findByTestId('who-can-book-all-clients');
    expect(screen.queryByTestId('block-defaults-checkbox')).toBeNull();
  });

  it('reads the header flag and ships the change in the save body', async () => {
    installHandlers(detail({ isDefault: false, blockDefaults: true }));
    const user = userEvent.setup();
    renderModal();
    await showClientsTab();

    const box = await screen.findByTestId('block-defaults-checkbox');
    expect(box).toBeChecked();
    await user.click(box);

    const save = screen.getByRole('button', { name: /^Save/ });
    await waitFor(() => expect(save).toBeEnabled());
    await user.click(save);

    await waitFor(() => expect(lastPut).not.toBeNull());
    expect(lastPut!.blockDefaults).toBe(false);
  });
});

// M12 / R1: Operating days read in the order things happen, and Monday can be
// copied to the other ticked days (the cut-off day shift itself is pinned in
// lib/copyMondayToDays.test.ts).
describe('Schedule detail modal - operating days (M12)', () => {
  const twoDays = {
    dayWindows: [
      { id: 9001, dayOfWeek: 1, startTime: '13:00', endTime: '20:00', cutoffDay: 7, cutoffTime: '11:00' },
      { id: 9002, dayOfWeek: 3, startTime: '08:00', endTime: '17:00', cutoffDay: 3, cutoffTime: '06:00' },
    ],
  };

  // Spec 2026-12-22 M1: StartTime / EndTime are the delivery window, and the
  // two collection fields are hidden until the booking procs read them.
  it('labels each day cut-off, then delivery window start and end, with no collection fields', async () => {
    installHandlers(detail(twoDays));
    const user = userEvent.setup();
    renderModal();
    // Operating days sit above the tabs and open folded for a schedule with
    // days (FE5), so unfold the block first; no tab click.
    await user.click(await screen.findByTestId('operating-days-toggle'));
    await screen.findByTestId('days-tab-tick-mon-fri');

    const titles = screen.getAllByTitle(/^(Cut-off day|Cut-off time|Delivery window start|Delivery window end)$/)
      .slice(0, 4)
      .map((el) => el.getAttribute('title'));
    expect(titles).toEqual(['Cut-off day', 'Cut-off time', 'Delivery window start', 'Delivery window end']);
    expect(screen.queryByText(/^(Collect from|Collect by|Deliver by|Pickup time)$/)).not.toBeInTheDocument();
  });

  // UC #1149: a 10:30 collection on a 13:00 to 20:00 day was refused because
  // it was compared with the delivery start. The hidden values go back out
  // unchanged, since the server clears both when they are left off.
  it('saves a day whose stored collection time is before the delivery start, and keeps it', async () => {
    installHandlers(detail({
      dayWindows: [{ ...twoDays.dayWindows[0], pickupWindowEnd: '10:30', pickupTimeMode: 'fixed' }, twoDays.dayWindows[1]],
    }));
    const user = userEvent.setup();
    renderModal();
    // Operating days sit above the tabs and open folded for a schedule with
    // days (FE5), so unfold the block first; no tab click.
    await user.click(await screen.findByTestId('operating-days-toggle'));
    await screen.findByTestId('days-tab-tick-mon-fri');
    fireEvent.change(screen.getByTestId('days-tab-delivery-end-1'), { target: { value: '18:00' } });

    const save = screen.getByRole('button', { name: /^Save/ });
    await waitFor(() => expect(save).toBeEnabled());
    await user.click(save);

    await waitFor(() => expect(lastPut).not.toBeNull());
    const mon = (lastPut!.dayWindows as Array<Record<string, unknown>>).find((d) => d.dayOfWeek === 1);
    expect(mon).toMatchObject({ startTime: '13:00', endTime: '18:00', pickupWindowEnd: '10:30', pickupTimeMode: 'fixed' });
  });

  it('copies Monday onto Wednesday, shifting the cut-off day, and saves it', async () => {
    installHandlers(detail(twoDays));
    const user = userEvent.setup();
    renderModal();
    // Operating days sit above the tabs and open folded for a schedule with
    // days (FE5), so unfold the block first; no tab click.
    await user.click(await screen.findByTestId('operating-days-toggle'));
    await screen.findByTestId('days-tab-tick-mon-fri');
    await user.click(screen.getByTestId('days-tab-copy-monday'));

    const save = screen.getByRole('button', { name: /^Save/ });
    await waitFor(() => expect(save).toBeEnabled());
    await user.click(save);

    await waitFor(() => expect(lastPut).not.toBeNull());
    const wed = (lastPut!.dayWindows as Array<Record<string, unknown>>).find((d) => d.dayOfWeek === 3)!;
    // Monday closes the Sunday before (7); Wednesday then closes Tuesday (2).
    expect(wed).toMatchObject({ id: 9002, startTime: '13:00', endTime: '20:00', cutoffDay: 2, cutoffTime: '11:00' });
  });

  // F2 (Marcus, 16 Nov release): Tick Mon to Fri beside the copy button, so a
  // schedule cut down to fewer days goes back to the working week in one
  // click. It ticks the weekdays only; the existing rows keep their ids.
  it('Tick Mon to Fri ticks the five weekdays and the save carries them', async () => {
    installHandlers(detail(twoDays));
    const user = userEvent.setup();
    renderModal();
    // Operating days sit above the tabs and open folded for a schedule with
    // days (FE5), so unfold the block first; no tab click.
    await user.click(await screen.findByTestId('operating-days-toggle'));
    await screen.findByTestId('days-tab-tick-mon-fri');
    await user.click(screen.getByRole('button', { name: 'Tick Mon to Fri' }));

    const save = screen.getByRole('button', { name: /^Save/ });
    await waitFor(() => expect(save).toBeEnabled());
    await user.click(save);

    await waitFor(() => expect(lastPut).not.toBeNull());
    const sent = (lastPut!.dayWindows as Array<Record<string, unknown>>);
    expect(sent.map((d) => d.dayOfWeek).sort()).toEqual([1, 2, 3, 4, 5]);
    expect(sent.find((d) => d.dayOfWeek === 3)).toMatchObject({ id: 9002, startTime: '08:00' });
  });
});

