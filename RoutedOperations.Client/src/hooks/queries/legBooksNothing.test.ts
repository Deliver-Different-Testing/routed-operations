import { describe, expect, it } from 'vitest';
import { legBooksNothing } from './useSchedulesV2';

// UC #1152/#1153. The schedule preview replaces "Next runs offered" with
// "No runs will be offered" only when the booking screen really cannot offer
// the leg. Getting this wrong either hides real dates or lists dates that
// never appear on the booking page.
describe('legBooksNothing', () => {
  it('is true when no postcode of the group is on the leg region', () => {
    expect(legBooksNothing({ applicable: true, postcodeTotal: 45, postcodeBookable: 0, zonesWithoutRate: [] })).toBe(true);
  });

  it('is false when even one postcode can be booked, so the dates stay', () => {
    expect(legBooksNothing({ applicable: true, postcodeTotal: 45, postcodeBookable: 1, zonesWithoutRate: [] })).toBe(false);
  });

  it('is false for an empty group or a US tenant, where the check does not apply', () => {
    expect(legBooksNothing({ applicable: false, postcodeTotal: 0, postcodeBookable: 0, zonesWithoutRate: [] })).toBe(false);
  });

  it('is false while the check has not answered, so a slow call never hides the dates', () => {
    expect(legBooksNothing(undefined)).toBe(false);
  });
});
