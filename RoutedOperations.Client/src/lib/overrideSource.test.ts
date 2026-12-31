import { describe, expect, it } from 'vitest';
import { editedFields, overrideSources } from './overrideSource';
import type { LegScopeOverride, ScheduleOverride, ScheduleScopeOverride } from '../services/schedulesV2Service';

const scope = (p: Partial<ScheduleScopeOverride> = {}): ScheduleScopeOverride => ({
  cutoffDay: null, cutoffTime: null, weekDays: null, isActive: null,
  displayName: null, displayDescription: null, occurrencesAhead: null, ...p,
});
const leg = (p: Partial<LegScopeOverride> = {}): LegScopeOverride => ({
  speedId: null, zoneGroupId: null, pickupTimeMode: null, pickupWindowStart: null,
  pickupWindowEnd: null, additionalItemChargingLogic: null, ...p,
});
const stored = (s: ScheduleScopeOverride | null, d: LegScopeOverride | null = null): ScheduleOverride => ({
  scheduleId: 1, clientId: 2, clientCode: 'ACME', clientName: 'Acme', schedule: s,
  collection: null, delivery: d, updatedUtc: '2026-12-01T00:00:00Z', updatedBy: null,
});

describe('overrideSources', () => {
  // A client with no override row inherits everything; nothing is pending.
  it('reads Inherited for every field when nothing is stored or sent', () => {
    const out = overrideSources(null, { schedule: null, collection: null, delivery: null });
    expect(Object.values(out).every((s) => s.label === 'Inherited')).toBe(true);
  });

  it('reads Set for a stored value that the save keeps', () => {
    const s = scope({ displayName: 'Acme Express' });
    const out = overrideSources(stored(s), { schedule: s, collection: null, delivery: null });
    expect(out.displayName.label).toBe('Set for this client');
    expect(out.isActive.label).toBe('Inherited');
  });

  // The operator must see that Save changes the stored state either way.
  it('flags an edit that will add or drop a client value', () => {
    const out = overrideSources(stored(scope({ isActive: false }), leg({ speedId: 5 })), {
      schedule: scope({ cutoffTime: '15:00' }), collection: null, delivery: null,
    });
    expect(out.cutoffTime.label).toBe('Set for this client (not saved yet)');
    expect(out.isActive.label).toBe('Inherited (not saved yet)');
    expect(out.delSpeedId.label).toBe('Inherited (not saved yet)');
  });

  // FE9 7a: a stored value equal to the base builds a null in the PUT body,
  // but untouched it is still the client's own value, not a pending change.
  it('reads an untouched stored value as Set, even when the body drops it', () => {
    const out = overrideSources(stored(scope({ cutoffTime: '15:00' })), {
      schedule: null, collection: null, delivery: null,
    }, () => false);
    expect(out.cutoffTime.label).toBe('Set for this client');
  });

  // FE9 7b: one client value changed to another is still a change Save makes.
  it('flags a stored value changed to a different value', () => {
    const out = overrideSources(stored(scope({ cutoffTime: '15:00' })), {
      schedule: scope({ cutoffTime: '16:00' }), collection: null, delivery: null,
    }, (f) => f === 'cutoffTime');
    expect(out.cutoffTime.label).toBe('Set for this client (not saved yet)');
  });

  // FE9 7c: "abc" in Occurrences parses to NaN, which is not a value.
  it('does not read non-numeric Occurrences text as set', () => {
    const out = overrideSources(null, {
      schedule: scope({ occurrencesAhead: Number.NaN }), collection: null, delivery: null,
    });
    expect(out.occurrencesAhead.set).toBe(false);
    expect(out.occurrencesAhead.label).toBe('Inherited');
  });
});

describe('editedFields', () => {
  it('maps a field to its ov state and compares the two snapshots', () => {
    const a = JSON.stringify({ ovCutoffTime: '15:00', ovWeekDays: [1, 2] });
    const b = JSON.stringify({ ovCutoffTime: '16:00', ovWeekDays: [1, 2] });
    const edited = editedFields(a, b);
    expect(edited('cutoffTime')).toBe(true);
    expect(edited('weekDays')).toBe(false);
    expect(editedFields('', b)('weekDays')).toBe(true);
  });
});
