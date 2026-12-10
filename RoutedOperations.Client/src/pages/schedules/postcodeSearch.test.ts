// B3 (spec 2026-12-09): searching a postcode must list every row for it, one
// per zone group with its zone. NZ postcodes are stored as ints and shown
// padded to four digits, so the operator types what they see: "0624". The
// search compared against the unpadded int, so a leading-zero postcode found
// nothing even though the grid shows it that way.
import { describe, it, expect } from 'vitest';
import { postcodeMatches } from './postcodeSearch';

describe('postcodeMatches', () => {
  it('finds a leading-zero postcode typed the way the grid shows it', () => {
    expect(postcodeMatches(624, '0624')).toBe(true);
  });

  it('finds it by a leading-zero prefix too', () => {
    expect(postcodeMatches(624, '06')).toBe(true);
  });

  it('still finds a postcode typed without the leading zero', () => {
    expect(postcodeMatches(624, '624')).toBe(true);
  });

  it('matches four-digit postcodes as before', () => {
    expect(postcodeMatches(1023, '1023')).toBe(true);
    expect(postcodeMatches(1023, '102')).toBe(true);
  });

  it('does not match a different postcode', () => {
    expect(postcodeMatches(1023, '0624')).toBe(false);
    expect(postcodeMatches(6240, '0624')).toBe(false);
  });

  it('an empty search matches everything', () => {
    expect(postcodeMatches(624, '')).toBe(true);
  });
});
