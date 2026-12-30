// "Book immediately" must seed from the stored AutoBook with NULL read as OFF.
//
// WHY these exist. Legacy schedules carry AutoBook = NULL. Every other reader
// treats that as off: the old modal (`form.autoBook ?? false`), the list
// toggle (`x.AutoBook ?? false`) and the booking SPs (`ISNULL(AutoBook,0)`).
// This modal seeded `data.autoBook ?? true`, so the box opened ticked and not
// dirty, and any Save for an unrelated edit sent `autoBook: true` and switched
// book-immediately on for every day row of the schedule (FARON #894,
// December 2026). The override PUT has no AutoBook column, so override mode
// must keep the box locked and leave AutoBook out of its body.

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { renderWithProviders } from '../../test/renderWithProviders';
import { server } from '../../test/server';
import { ScheduleDetailModal } from './ScheduleDetailModal';

const SCHEDULE_ID = 894;
const CLIENT_ID = 41;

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
    autoBook: null,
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
    clientIds: [CLIENT_ID],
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

let lastPut: Record<string, unknown> | null = null;
let overridePut: Record<string, unknown> | null = null;

function installHandlers(payload: Record<string, unknown>) {
  lastPut = null;
  overridePut = null;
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
    http.get('/api/bulk-polygons', () => HttpResponse.json({ response: [] })),
    http.put(`/api/v2/schedules/${SCHEDULE_ID}`, async ({ request }) => {
      lastPut = (await request.json()) as Record<string, unknown>;
      return HttpResponse.json({ response: { ...payload, convertRefusalReasons: null } });
    }),
    http.put(`/api/v2/schedules/${SCHEDULE_ID}/overrides/${CLIENT_ID}`, async ({ request }) => {
      overridePut = (await request.json()) as Record<string, unknown>;
      return HttpResponse.json({ response: [] });
    }),
  );
}

function renderModal(override = false) {
  return renderWithProviders(
    <ScheduleDetailModal
      scheduleId={SCHEDULE_ID}
      onClose={() => {}}
      onAttachClients={() => {}}
      onOpenSchedule={() => {}}
      onOpenOverride={() => {}}
      overrideMode={override
        ? { clientId: CLIENT_ID, clientCode: 'AAA', clientName: 'Client A', deltaLabels: [] }
        : undefined}
    />,
  );
}

async function bookImmediatelyBox() {
  return screen.findByRole('checkbox', { name: /Book immediately/ });
}


// Spec C: the drawer opens on Route schedule, so "Who can book" (Clients tab)
// is one click away.
async function showClientsTab() {
  await userEvent.click(await screen.findByRole('tab', { name: 'Clients' }));
}
describe('Schedule detail modal - Book immediately seed (AutoBook NULL = off)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('autoBook null seeds the box unticked', async () => {
    installHandlers(detail({ autoBook: null }));
    renderModal();
    expect(await bookImmediatelyBox()).not.toBeChecked();
  });

  it('autoBook null, unrelated edit, Save sends autoBook false', async () => {
    // The incident path: the operator changes something else and saves. The
    // save must not switch book-immediately on behind their back.
    installHandlers(detail({ autoBook: null }));
    const user = userEvent.setup();
    renderModal();

    await showClientsTab();
    await user.click(await screen.findByTestId('who-can-book-specific-clients'));
    const save = screen.getByRole('button', { name: /^Save/ });
    await waitFor(() => expect(save).toBeEnabled());
    await user.click(save);

    await waitFor(() => expect(lastPut).not.toBeNull());
    expect(lastPut!.autoBook).toBe(false);
  });

  it('autoBook true seeds ticked, autoBook false seeds unticked', async () => {
    installHandlers(detail({ autoBook: true }));
    const first = renderModal();
    expect(await bookImmediatelyBox()).toBeChecked();
    first.unmount();

    installHandlers(detail({ autoBook: false }));
    renderModal();
    expect(await bookImmediatelyBox()).not.toBeChecked();
  });

  it('override mode: box locked and the override PUT body carries no autoBook', async () => {
    installHandlers(detail({ autoBook: null, isDefault: false }));
    const user = userEvent.setup();
    renderModal(true);

    const box = await bookImmediatelyBox();
    expect(box).toBeDisabled();
    expect(box).not.toBeChecked();

    const save = screen.getByRole('button', { name: /^Save/ });
    await waitFor(() => expect(save).toBeEnabled());
    await user.click(save);

    await waitFor(() => expect(overridePut).not.toBeNull());
    // Body is { schedule, collection, delivery }; check every level, not just the top.
    expect(JSON.stringify(overridePut).toLowerCase()).not.toContain('autobook');
    expect(lastPut).toBeNull();
  });
});
