import { describe, expect, it } from 'vitest';
import { clockOf, estClock, estWindowText, etaSummaryText, isOutsideBookedWindow } from './estWindow';

describe('estWindow', () => {
  it('reads the wall-clock digits of a naive tenant-local string without shifting them', () => {
    // A browser in another zone must still show the depot's 09:40.
    expect(clockOf('2026-12-21T09:40:00')).toBe('09:40');
    expect(clockOf('1900-01-01T13:05:00Z')).toBe('13:05');
    expect(clockOf(null)).toBeNull();
    expect(clockOf('not a time')).toBeNull();
  });

  it('formats 24h for NZ and 12h for US tenants', () => {
    expect(estClock('2026-12-21T13:40:00', false)).toBe('13:40');
    expect(estClock('2026-12-21T13:40:00', true)).toBe('1:40 PM');
    expect(estWindowText('2026-12-21T09:00:00', '2026-12-21T11:00:00', false)).toBe('09:00-11:00');
    expect(estWindowText('2026-12-21T09:00:00', null, false)).toBe('');
  });

  it('builds the run list stop text and leaves it empty when there is no estimate', () => {
    expect(etaSummaryText({
      estArrival: '2026-12-21T09:40:00', estWindowStart: '2026-12-21T09:00:00', estWindowEnd: '2026-12-21T11:00:00',
    }, false)).toBe('ETA 09:40 · 09:00-11:00');
    expect(etaSummaryText({}, false)).toBe('');
  });

  it('never flags against a zero-width booked window (not a customer promise)', () => {
    expect(isOutsideBookedWindow('2026-12-21T13:00:00', '2026-12-21T15:00:00',
      '1900-01-01T07:00:00', '1900-01-01T07:00:00')).toBe(false);
    expect(isOutsideBookedWindow('2026-12-21T13:00:00', '2026-12-21T15:00:00', null, null)).toBe(false);
  });

  it('flags an estimate that reaches outside a real booked window, and only then', () => {
    expect(isOutsideBookedWindow('2026-12-21T11:00:00', '2026-12-21T13:00:00',
      '1900-01-01T08:00:00', '1900-01-01T12:00:00')).toBe(true);
    expect(isOutsideBookedWindow('2026-12-21T07:30:00', '2026-12-21T09:00:00',
      '1900-01-01T08:00:00', '1900-01-01T12:00:00')).toBe(true);
    expect(isOutsideBookedWindow('2026-12-21T09:00:00', '2026-12-21T11:00:00',
      '1900-01-01T08:00:00', '1900-01-01T12:00:00')).toBe(false);
  });
});
