import { describe, expect, it } from 'vitest';
import { http, HttpResponse } from 'msw';
import { server } from '../test/server';
import {
  recurringRouteService,
  mayOfferHardDelete,
  type RecurringRoute,
} from './recurringRouteService';

const routeStub = {
  routeId: 1, name: 'R1', area: 'AKL', defaultTargetType: null, defaultTargetId: null,
  defaultTargetName: '', scheduleId: null, scheduleName: '', scheduleWindow: '',
  schedules: [], active: true, zipcodes: [], bulkPolygons: [], rosterEntryCount: 0,
  bookingCount: 0, mappedStopsCount: 0, createdAt: '2026-08-13', updatedAt: null,
};

describe('recurringRouteService', () => {
  it('list GETs /recurring-routes', async () => {
    server.use(
      http.get('/api/recurring-routes', () => HttpResponse.json({ response: [routeStub] })),
    );
    const r = await recurringRouteService.list();
    expect(r.response[0].routeId).toBe(1);
  });

  it('get GETs /recurring-routes/:id', async () => {
    server.use(
      http.get('/api/recurring-routes/:id', ({ params }) => {
        expect(params.id).toBe('7');
        return HttpResponse.json({ response: routeStub });
      }),
    );
    await recurringRouteService.get(7);
  });

  it('create POSTs /recurring-routes', async () => {
    let seen: any;
    server.use(
      http.post('/api/recurring-routes', async ({ request }) => {
        seen = await request.json();
        return HttpResponse.json({ response: routeStub });
      }),
    );
    await recurringRouteService.create({
      name: 'R1', area: 'AKL', defaultTargetType: null, defaultTargetId: null,
      scheduleIds: [], active: true, zipPolygonIds: [],
    });
    expect(seen.name).toBe('R1');
  });

  it('update PUTs /recurring-routes/:id', async () => {
    let method: string | null = null;
    server.use(
      http.put('/api/recurring-routes/:id', ({ request }) => {
        method = request.method;
        return HttpResponse.json({ response: routeStub });
      }),
    );
    await recurringRouteService.update(1, {
      name: 'R1', area: 'AKL', defaultTargetType: null, defaultTargetId: null,
      scheduleIds: [], active: true, zipPolygonIds: [],
    });
    expect(method).toBe('PUT');
  });

  it('copy POSTs /recurring-routes/:sourceId/copy', async () => {
    server.use(
      http.post('/api/recurring-routes/:sourceId/copy', ({ params }) => {
        expect(params.sourceId).toBe('4');
        return HttpResponse.json({ response: routeStub });
      }),
    );
    await recurringRouteService.copy(4, { name: 'R2', copyZipcodes: true });
  });

  it('remove DELETEs /recurring-routes/:id', async () => {
    let method: string | null = null;
    server.use(
      http.delete('/api/recurring-routes/:id', ({ request }) => {
        method = request.method;
        return HttpResponse.json({ response: 'ok' });
      }),
    );
    await recurringRouteService.remove(1);
    expect(method).toBe('DELETE');
  });

  it('getBookings GETs /recurring-routes/:id/bookings', async () => {
    server.use(
      http.get('/api/recurring-routes/:id/bookings', () => HttpResponse.json({ response: [] })),
    );
    const r = await recurringRouteService.getBookings(1);
    expect(r.response).toEqual([]);
  });

  it('getRoster GETs /recurring-routes/:id/roster', async () => {
    server.use(
      http.get('/api/recurring-routes/:id/roster', () => HttpResponse.json({ response: [] })),
    );
    await recurringRouteService.getRoster(1);
  });

  // #1168: the Route Roster tab must get active rows only (server default);
  // the Routes tab roster modal asks for inactive ones for its "show inactive" switch.
  it('getRoster sends includeInactive only when asked', async () => {
    const seen: string[] = [];
    server.use(
      http.get('/api/recurring-routes/:id/roster', ({ request }) => {
        seen.push(new URL(request.url).search);
        return HttpResponse.json({ response: [] });
      }),
    );
    await recurringRouteService.getRoster(1);
    await recurringRouteService.getRoster(1, true);
    expect(seen).toEqual(['', '?includeInactive=true']);
  });

  it('addRoster POSTs /recurring-routes/:id/roster', async () => {
    let seen: any;
    server.use(
      http.post('/api/recurring-routes/:id/roster', async ({ request }) => {
        seen = await request.json();
        return HttpResponse.json({ response: { routeRosterId: 1, routeId: 1, targetType: 1, targetId: 2, targetName: 'x', rosterDate: null, dayOfWeek: 1, isActive: true, createdAt: '2026-08-13' } });
      }),
    );
    await recurringRouteService.addRoster(1, { targetType: 1, targetId: 2, dayOfWeek: 1 });
    expect(seen).toEqual({ targetType: 1, targetId: 2, dayOfWeek: 1 });
  });

  it('removeRoster DELETEs /recurring-routes/:id/roster/:rosterId', async () => {
    let method: string | null = null;
    server.use(
      http.delete('/api/recurring-routes/:id/roster/:rosterId', ({ request }) => {
        method = request.method;
        return HttpResponse.json({ response: 'ok' });
      }),
    );
    await recurringRouteService.removeRoster(1, 2);
    expect(method).toBe('DELETE');
  });

  it('searchZipcodes GETs /recurring-routes/zipcodes/search with q + max', async () => {
    let seenUrl!: URL;
    server.use(
      http.get('/api/recurring-routes/zipcodes/search', ({ request }) => {
        seenUrl = new URL(request.url);
        return HttpResponse.json({ response: [] });
      }),
    );
    await recurringRouteService.searchZipcodes('1010', 10);
    expect(seenUrl.searchParams.get('q')).toBe('1010');
    expect(seenUrl.searchParams.get('max')).toBe('10');
  });

  it('searchZipcodes defaults max to 25', async () => {
    let seenUrl!: URL;
    server.use(
      http.get('/api/recurring-routes/zipcodes/search', ({ request }) => {
        seenUrl = new URL(request.url);
        return HttpResponse.json({ response: [] });
      }),
    );
    await recurringRouteService.searchZipcodes('101');
    expect(seenUrl.searchParams.get('max')).toBe('25');
  });

  it('getAllZipcodeCentroids GETs /recurring-routes/zipcodes/centroids', async () => {
    server.use(
      http.get('/api/recurring-routes/zipcodes/centroids', () => HttpResponse.json({ response: [] })),
    );
    await recurringRouteService.getAllZipcodeCentroids();
  });

  it('getPolygonShapes POSTs /recurring-routes/zipcodes/shapes with the id array', async () => {
    let seen: any;
    server.use(
      http.post('/api/recurring-routes/zipcodes/shapes', async ({ request }) => {
        seen = await request.json();
        return HttpResponse.json({ response: [] });
      }),
    );
    await recurringRouteService.getPolygonShapes([1, 2, 3]);
    expect(seen).toEqual([1, 2, 3]);
  });

  it('getAssignableTargets GETs /recurring-routes/assignable-targets', async () => {
    server.use(
      http.get('/api/recurring-routes/assignable-targets', () =>
        HttpResponse.json({ response: { couriers: [], agents: [], nps: [] } })),
    );
    const r = await recurringRouteService.getAssignableTargets();
    expect(r.response).toEqual({ couriers: [], agents: [], nps: [] });
  });

  it('getSchedules GETs /recurring-routes/schedules/lookup', async () => {
    server.use(
      http.get('/api/recurring-routes/schedules/lookup', () => HttpResponse.json({ response: [] })),
    );
    await recurringRouteService.getSchedules();
  });
});

/**
 * Whether the permanent-delete action is OFFERED on a row.
 *
 * The first version of this asked the server, which meant eight correlated
 * NOT EXISTS probes over tucJob / tucJobBooking / tblBulkJob for every
 * route on every page load - and tblBulkJob has no index on RouteId at
 * all. This replacement reads only fields the list already returned, so
 * it costs nothing, and the real guard moved entirely to the server's
 * re-count inside the delete transaction.
 *
 * What is worth pinning is that it stays conservative: it must never say
 * "offer it" for a route that carries any of the six references the list
 * can see.
 */
function route(over: Partial<RecurringRoute> = {}): RecurringRoute {
  return {
    routeId: 1,
    name: 'R',
    area: 'A',
    defaultTargetType: null,
    defaultTargetId: null,
    defaultTargetName: '',
    scheduleId: null,
    scheduleName: '',
    scheduleWindow: '',
    schedules: [],
    active: true,
    zipcodes: [],
    bulkPolygons: [],
    rosterEntryCount: 0,
    bookingCount: 0,
    mappedStopsCount: 0,
    createdAt: '',
    updatedAt: null,
    direction: 1,
    depotId: null,
    depotName: '',
    origin: null,
    ...over,
  } as RecurringRoute;
}

describe('mayOfferHardDelete', () => {
  it('offers the delete on a route with nothing attached', () => {
    expect(mayOfferHardDelete(route())).toBe(true);
  });

  it.each([
    ['bound postcodes', { zipcodes: [{ zipPolygonId: 1, zip: '1010' }] }],
    ['bound polygons', { bulkPolygons: [{ polygonId: 1, name: 'P', centroidLatitude: 0, centroidLongitude: 0 }] }],
    ['bound schedules', { schedules: [{ scheduleId: 1, name: 'S', window: '', days: [] }] }],
    ['roster entries', { rosterEntryCount: 1 }],
    ['recurring bookings', { bookingCount: 1 }],
    ['mapped stops', { mappedStopsCount: 1 }],
  ])('withholds it when the route has %s', (_label, over) => {
    expect(mayOfferHardDelete(route(over as Partial<RecurringRoute>))).toBe(false);
  });

  it('withholds it when only one of several references is present', () => {
    // The guard is an AND across all six, so a route that was cleaned up
    // everywhere except the roster must still not offer the action.
    expect(mayOfferHardDelete(route({ rosterEntryCount: 2 }))).toBe(false);
  });

  it('treats missing collections as empty rather than throwing', () => {
    // An older cached payload, or a trimmed response, must not take the
    // page down - and must not accidentally read as "has references".
    const partial = { routeId: 9 } as unknown as RecurringRoute;
    expect(mayOfferHardDelete(partial)).toBe(true);
  });
});
