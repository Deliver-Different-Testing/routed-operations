import { describe, expect, it } from 'vitest';
import { routeToggleActiveBody } from './routeToggleBody';
import { RouteDirection, type RecurringRoute } from '../../services/recurringRouteService';

// Pause / Resume on the Routes list PUTs the whole route. The old body left
// out the direction, so the server refused it ("Direction must be 1 (first
// mile) or 2 (final mile).") and a final-mile route could not be paused at
// all. The rule: send the route back exactly as loaded, flip only `active`,
// and leave out the fields whose omission means "leave it alone" (polygons,
// tote master, linked-only), so a pause can never clear them.
function route(over: Partial<RecurringRoute>): RecurringRoute {
  return {
    routeId: 7, name: 'Burbank AM', area: 'LA',
    defaultTargetType: 1, defaultTargetId: 42, defaultTargetName: 'C1 Bob',
    scheduleId: 3, scheduleName: 'S', scheduleWindow: '',
    schedules: [{ scheduleId: 3 } as RecurringRoute['schedules'][number], { scheduleId: 9 } as RecurringRoute['schedules'][number]],
    active: true, linkedSchedulesOnly: true,
    zipcodes: [{ zipPolygonId: 11, zip: '91502' }, { zipPolygonId: 12, zip: '91505' }],
    bulkPolygons: [{ polygonId: 5, name: 'P', centroidLatitude: null, centroidLongitude: null } as RecurringRoute['bulkPolygons'][number]],
    rosterEntryCount: 0, bookingCount: 0, mappedStopsCount: 0,
    createdAt: '2026-12-01T00:00:00Z', updatedAt: null,
    direction: RouteDirection.FirstMile, depotId: null, depotName: '', origin: null,
    masterBookingId: 900, finalMileDeliveryMode: 2,
    ...over,
  };
}

const common = {
  name: 'Burbank AM', area: 'LA', defaultTargetType: 1, defaultTargetId: 42,
  scheduleIds: [3, 9], zipPolygonIds: [11, 12],
};

describe('routeToggleActiveBody', () => {
  it('pauses a first-mile route with its direction and nothing else changed', () => {
    const body = routeToggleActiveBody(route({}));
    expect(body).toEqual({ ...common, active: false, direction: 1, depotId: null, origin: null });
  });

  it('resumes a final-mile route that fans out from a depot, keeping the depot', () => {
    const body = routeToggleActiveBody(route({ active: false, direction: RouteDirection.FinalMile, depotId: 29 }));
    expect(body).toEqual({ ...common, active: true, direction: 2, depotId: 29, origin: null });
  });

  it('pauses a final-mile route with an address origin, keeping every origin field', () => {
    const origin = { name: 'Lab', address: '1 Main St', zip: '91502', latitude: 34.18, longitude: -118.31, radiusM: 150 };
    const body = routeToggleActiveBody(route({ direction: RouteDirection.FinalMile, origin }));
    expect(body).toEqual({ ...common, active: false, direction: 2, depotId: null, origin });
  });

  it('leaves out the fields whose omission keeps them, so a pause cannot clear them', () => {
    const body = routeToggleActiveBody(route({ direction: RouteDirection.FinalMile, depotId: 29 }));
    expect(body).not.toHaveProperty('bulkPolygonIds');
    expect(body).not.toHaveProperty('masterBookingId');
    expect(body).not.toHaveProperty('finalMileDeliveryMode');
    expect(body).not.toHaveProperty('linkedSchedulesOnly');
  });
});
