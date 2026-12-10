// Postcode search on the Zones grid (spec 2026-12-09 B3). NZ postcodes are
// stored as ints and shown padded to four digits ("0624"), so match against
// the padded form: the operator types what the grid shows. The unpadded form
// is a substring of the padded one, so "624" still finds 0624.
export function postcodeMatches(postCode: number, needle: string): boolean {
  if (!needle) return true;
  return String(postCode).padStart(4, '0').includes(needle);
}
