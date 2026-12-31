import { describe, expect, it } from 'vitest';
import { filterRoutes } from './routeSearch';
import type { RecurringRoute } from '../services/recurringRouteService';

const mk = (o: Partial<RecurringRoute>) => ({ name: '', area: '', defaultTargetName: '', schedules: [], ...o }) as RecurringRoute;
const routes = [
  mk({ routeId: 1, name: 'North Loop', area: 'Auckland', defaultTargetName: 'Sam' }),
  mk({ routeId: 2, name: 'South Run', area: 'Wellington', masterBookingLabel: 'ACME' }),
];

describe('filterRoutes', () => {
  it('returns everything for a blank query', () => expect(filterRoutes(routes, '  ')).toHaveLength(2));
  it('matches name, area, target and master case-insensitively', () => {
    expect(filterRoutes(routes, 'north')[0].routeId).toBe(1);
    expect(filterRoutes(routes, 'WELLINGTON')[0].routeId).toBe(2);
    expect(filterRoutes(routes, 'sam')[0].routeId).toBe(1);
    expect(filterRoutes(routes, 'acme')[0].routeId).toBe(2);
  });
  it('requires every word, in any order', () => {
    expect(filterRoutes(routes, 'loop north')).toHaveLength(1);
    expect(filterRoutes(routes, 'north south')).toHaveLength(0);
  });
});

describe('filterRoutes with a * wildcard', () => {
  it('matches the pieces in order inside one field', () => {
    expect(filterRoutes(routes, 'no*op').map((r) => r.routeId)).toEqual([1]);
    expect(filterRoutes(routes, 'op*no')).toHaveLength(0);
  });
  it('treats a lone * as no search', () => expect(filterRoutes(routes, ' * ')).toHaveLength(2));
  it('does not join two fields into one match', () => expect(filterRoutes(routes, 'loop*auck')).toHaveLength(0));
});

describe('filterRoutes depot name', () => {
  it('finds a route by its depot', () => {
    const r = [mk({ routeId: 3, name: 'East', depotName: 'Penrose Depot' })];
    expect(filterRoutes(r, 'penrose east')).toHaveLength(1);
  });
});
