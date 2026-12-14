/** Fix Suburbs checks rows against the NZ suburb list, so only NZ (or an unknown country) gets it. */
export function hasSuburbStep(countryCode: string | null | undefined): boolean {
  const code = countryCode?.trim().toUpperCase();
  return !code || code === 'NZ';
}
