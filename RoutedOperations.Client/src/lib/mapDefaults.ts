// Tenant-aware map centre defaults. Kept in one place so the four map
// surfaces (cockpit GoogleMap, FixGpsModal, PolygonBuilder, FixAddressesModal
// fallback pin) all agree on the same pair of coordinates.
//
// US: San Francisco (matches the historic hard-coded fallback the cockpit
// map opened on before any pins landed).
// NZ: Auckland (matches the FixAddressesModal fallback pin that already
// used this coordinate before this helper existed).
import { isAuCountry } from './tenantLabels';

export const US_CENTRE = { lat: 37.7749, lng: -122.4194 };
export const NZ_CENTRE = { lat: -36.848, lng: 174.763 };

// AU: Sydney, where Crisis (the first AU tenant) delivers.
export const AU_CENTRE = { lat: -33.8688, lng: 151.2093 };

export function tenantMapCentre(isUsTenant: boolean, countryCode?: string | null): { lat: number; lng: number } {
  if (isAuCountry(countryCode)) return AU_CENTRE;
  return isUsTenant ? US_CENTRE : NZ_CENTRE;
}

/**
 * ISO 3166-1 alpha-3 country hint for HERE geocoding, from the tenant's
 * CountryCode claim. AU is its own country, not "not US": it used to fall
 * through to NZL and pull Sydney addresses toward New Zealand.
 */
export function hereCountryHint(countryCode: string | null | undefined, isUsTenant = false): string {
  switch (countryCode?.trim().toUpperCase()) {
    case 'AU': return 'AUS';
    case 'US': return 'USA';
    case 'NZ': return 'NZL';
    default: return isUsTenant ? 'USA' : 'NZL';
  }
}
