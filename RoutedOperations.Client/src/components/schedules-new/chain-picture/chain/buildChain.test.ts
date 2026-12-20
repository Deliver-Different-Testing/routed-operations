import { describe, expect, it } from 'vitest';
import type { Leg } from '../../ChainBuilder';
import { toScheduleLookups } from '../scheduleLookups';
import { chainFromSchedule } from './buildChain';

const lookups = toScheduleLookups(
  {
    depots: [{ id: 1, name: 'Auckland Depot' }, { id: 2, name: 'Wellington Depot' }],
    speeds: [{ id: 5, name: 'Overnight' }],
    postcodeGroups: [{ id: 7, name: 'Wellington CBD' }],
    linehaulRuns: [
      { id: 10, runName: 'AKL-WLG truck', mode: 1 },
      { id: 11, runName: 'AKL-WLG flight', mode: 2 },
    ],
  },
  { scheduleName: 'Daily Wellington', clientName: 'Acme' },
);

const depot = (depotId: number): Leg => ({
  type: 'depot', depotId, clientAddress: false, directOrigin: false, originRegionId: null, storageState: null,
});

const linehaul = (runId: number, from: number, to: number): Leg => ({
  type: 'linehaul', linehaulRunId: runId, fromDepotId: from, toDepotId: to,
  dayOffset: 0, transitMinutes: 0, speedId: null, amount: null, amountPercentage: null,
  insertToBulk: null, applyDiscount: null, applyAddOnPercentage: true,
  name: null, active: true, weekDay: null, dropOffLocationId: null, fromClientAddress: null,
});

const collection: Leg = { type: 'collection', speedId: null, postcodeGroupId: null, zones: [] };
const delivery: Leg = { type: 'delivery', regionId: 1, speedId: 5, postcodeGroupId: 7, zones: [] };

describe('toScheduleLookups', () => {
  it('reads Mode 2 as a flight and anything else as a truck', () => {
    expect(lookups.runs[10]?.mode).toBe('truck');
    expect(lookups.runs[11]?.mode).toBe('flight');
  });

  it('falls back to plain names when the editor has none yet', () => {
    const bare = toScheduleLookups({ depots: [], speeds: [], postcodeGroups: [], linehaulRuns: [] }, {});
    expect(bare.scheduleName).toBe('This schedule');
    expect(bare.clientName).toBe('Client');
  });
});

describe('chainFromSchedule', () => {
  it('draws a truck linehaul between two depots, then the delivery', () => {
    const model = chainFromSchedule([depot(1), linehaul(10, 1, 2), delivery], lookups);

    expect(model.subject).toBe('schedule');
    expect(model.title).toBe('Daily Wellington');
    expect(model.legs.map((l) => l.kind)).toEqual(['linehaul', 'delivery']);
    expect(model.stops.map((s) => s.kind)).toEqual(['pickup', 'depot', 'depot', 'delivery']);
  });

  it('draws a flight run as a flight with airport stops', () => {
    const model = chainFromSchedule([depot(1), linehaul(11, 1, 2), delivery], lookups);

    expect(model.legs[0]?.kind).toBe('flight');
    expect(model.stops.filter((s) => s.kind === 'airport')).toHaveLength(2);
  });

  it('keys each leg by its index in the editor so a click can open the matching card', () => {
    const model = chainFromSchedule([depot(1), linehaul(10, 1, 2), delivery], lookups);

    expect(model.legs.map((l) => l.id)).toEqual(['leg-1', 'leg-2']);
  });

  it('keeps a collection that is followed by a linehaul with no depot leg', () => {
    const model = chainFromSchedule([collection, linehaul(10, 1, 2), delivery], lookups);

    expect(model.legs.map((l) => l.id)).toEqual(['leg-0', 'leg-1', 'leg-2']);
    expect(model.legs[0]?.toStopId).toBe(model.legs[1]?.fromStopId);
  });

  it('keeps a collection that ends the chain', () => {
    const model = chainFromSchedule([collection], lookups);

    expect(model.legs.map((l) => l.kind)).toEqual(['collection']);
  });

  it('draws both collections when two come in a row', () => {
    const model = chainFromSchedule([collection, collection, depot(1)], lookups);

    expect(model.legs.map((l) => l.id)).toEqual(['leg-0', 'leg-1']);
  });
});
