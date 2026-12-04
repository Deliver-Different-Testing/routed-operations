import { describe, expect, it } from 'vitest';
import { parseRecurringRoutesTab } from './recurringRoutesTab';

describe('parseRecurringRoutesTab', () => {
  it('accepts every known tab', () => {
    expect(parseRecurringRoutesTab('linehaul')).toBe('linehaul');
    expect(parseRecurringRoutesTab('roster')).toBe('roster');
    expect(parseRecurringRoutesTab('linehaul-roster')).toBe('linehaul-roster');
  });
  it('falls back to routes for missing or unknown values', () => {
    expect(parseRecurringRoutesTab(null)).toBe('routes');
    expect(parseRecurringRoutesTab('nope')).toBe('routes');
  });
});
