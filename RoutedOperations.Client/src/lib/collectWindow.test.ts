import { describe, it, expect } from 'vitest';
import { collectByError, PICKUP_TIME_MODES } from './collectWindow';
import { copyMondayToOtherDays } from './copyMondayToDays';

// Spec 2026-12-09 M6: a schedule day reads Collect from / Collect by /
// Deliver by. Collect by is optional, and when set it has to come after
// Collect from; the server refuses the same save, this is the inline copy.
describe('collectByError', () => {
  it('accepts no Collect by', () => {
    expect(collectByError('08:00', null)).toBeNull();
    expect(collectByError('08:00', '')).toBeNull();
  });

  it('accepts a Collect by after Collect from', () => {
    expect(collectByError('08:00', '12:00')).toBeNull();
  });

  it('refuses a Collect by equal to Collect from', () => {
    expect(collectByError('08:00', '08:00')).toBe('Collect by must be after Collect from (08:00).');
  });

  it('refuses a Collect by before Collect from', () => {
    expect(collectByError('08:00', '07:30')).toBe('Collect by must be after Collect from (08:00).');
  });

  it('compares times, not seconds-suffixed strings', () => {
    expect(collectByError('08:00:00', '12:00')).toBeNull();
    expect(collectByError('09:00', '08:59:59')).not.toBeNull();
  });
});

describe('PICKUP_TIME_MODES', () => {
  it('offers the same values the client override uses', () => {
    expect(PICKUP_TIME_MODES.map((m) => m.value)).toEqual(['window', 'fixed', 'on_demand']);
  });
});

describe('Copy Monday to other days carries Collect by and the mode', () => {
  it('copies them onto the other ticked days only', () => {
    const day = (enabled: boolean) => ({
      enabled, startTime: '07:00', endTime: '15:00', cutoffDay: null, cutoffTime: null,
      pickupWindowEnd: null as string | null, pickupTimeMode: null as string | null,
    });
    const days = [day(true), day(true), day(false), day(false), day(false), day(false), day(false)];
    days[0] = { ...days[0], startTime: '08:00', endTime: '17:00', pickupWindowEnd: '12:00', pickupTimeMode: 'fixed' };
    const out = copyMondayToOtherDays(days);
    expect([out[1].pickupWindowEnd, out[1].pickupTimeMode]).toEqual(['12:00', 'fixed']);
    expect([out[2].pickupWindowEnd, out[2].pickupTimeMode]).toEqual([null, null]);
  });
});
