import { useQueries } from '@tanstack/react-query';
import { routeViewerService } from '../../services/routeViewerService';
import { useAuth } from '../../context/AuthContext';

// Filter-dropdown lookups for the Route Viewer Home module: Clients,
// Regions, Speeds. All three are `runDate`-scoped inside the SP (some
// clients/regions/speeds are only active on certain dates), so the
// TanStack query key must include the date. TopUpServices is date-agnostic
// and only needed by the TopUp dialog, so lives on its own hook.
//
// Client scope is NOT computed here (2026-10-09). The hook used to derive
// clientInternal / multipleClients and the run, print, scan and client
// endpoints received them as query params, but the server never read
// either one, and clientTypeId === 'Internal' was always false because the
// claim is numeric. The server resolves scope from the session alone
// (Routed Ops switches spec section 4: never take scope from the request).
//
// Every query key ALSO includes `currentTenantId` (2026-09-04). The lookup
// SPs (RVW_stpBulkClients / RVW_stpBulkRegions / RVW_stpBulkSpeeds) are
// tenant-scoped server-side via DynamicDespatchDbContextFactory, so two
// tenants can return different rows for the same runDate. Without the
// tenant id in the cache key, React Query serves the first tenant's
// response to the second tenant on the same origin (e.g. after a hub
// tenant switch on the shared cookie), which is how Steve saw NZ regions
// on a US medical URL. Keying per tenant localises the cache and forces
// a fresh fetch on tenant change.
//
// `branchIds` (M3 Branch filter) narrows the Region list to those branches'
// depots plus depots with no branch. Callers pass only the ids actually sent
// (useBranchFilterOptions().effective), so [] = the full list as before.
export function useRouteViewerLookups(runDate: string, enabled: boolean = true, branchIds: number[] = []) {
  const user = useAuth();
  const tenantKey = user.currentTenantId ?? 0;

  const results = useQueries({
    queries: [
      {
        // The server narrows the list to the session's own ContactID claim.
        // contactId stays in the key only so a contact switch on the shared
        // cookie never serves another contact's cached list.
        queryKey: ['rv-lookups', 'clients', tenantKey, runDate, user.contactId ?? 0],
        queryFn: () => routeViewerService.getClients(runDate),
        enabled: enabled && !!runDate,
      },
      {
        queryKey: ['rv-lookups', 'regions', tenantKey, runDate, branchIds.join(',')],
        queryFn: () => routeViewerService.getRegions(runDate, branchIds),
        enabled: enabled && !!runDate,
      },
      {
        queryKey: ['rv-lookups', 'speeds', tenantKey, runDate],
        queryFn: () => routeViewerService.getSpeeds(runDate),
        enabled: enabled && !!runDate,
      },
    ],
  });

  const [clientsQ, regionsQ, speedsQ] = results;
  return {
    clients: clientsQ.data ?? [],
    regions: regionsQ.data ?? [],
    speeds: speedsQ.data ?? [],
    /** The Region list is the answer for the current date + branches (the query has no placeholderData). */
    regionsReady: regionsQ.isSuccess,
    isLoading: results.some((q) => q.isLoading),
    isFetching: results.some((q) => q.isFetching),
    errors: results.map((q) => q.error).filter(Boolean) as Error[],
  };
}
