import { describe, expect, it } from 'vitest';
import { daysMissingWindow, deliveryWindowError } from './deliveryWindowCheck';

const day = (enabled: boolean, startTime = '08:00', endTime = '17:00') => ({ enabled, startTime, endTime });

describe('deliveryWindowError', () => {
  it('passes when every ticked day has both times', () => {
    expect(deliveryWindowError([day(true), day(true), day(false, '', '')])).toBeNull();
  });

  // An unticked day is not saved as a run, so its blank times must not hold Save.
  it('ignores blank times on an unticked day', () => {
    expect(daysMissingWindow([day(false, '', ''), day(true)])).toEqual([]);
  });

  // The server would answer "Invalid time format: ''" for either one.
  it('names each ticked day missing a start or an end', () => {
    expect(daysMissingWindow([day(true, ''), day(true), day(true, '08:00', '')])).toEqual(['Mon', 'Wed']);
    expect(deliveryWindowError([day(true, '')])).toBe('Enter a delivery window start and end time for Mon.');
  });
});
