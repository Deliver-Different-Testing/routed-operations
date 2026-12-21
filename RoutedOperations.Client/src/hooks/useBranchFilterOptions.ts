import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useAuth } from '../context/AuthContext';
import { routeViewerService } from '../services/routeViewerService';
import {
  NO_BRANCH_OPTIONS, branchControlVisible, effectiveBranchIds, shownBranchIds, type BranchFilterOptions,
} from '../lib/branchFilter';

// Branch dropdown options (card kevin-route-runs-region-filter-2026-12-19, M3)
// for Route Viewer, Route Builder and Linehaul. One cached request per tenant
// and contact (the list is claim-scoped). A failed request (e.g. a server
// without the endpoint, or a caller without RouteViewer.Read) reads as
// "switch off", so the control stays hidden and nothing is filtered.
export function useBranchFilterOptions(enabled: boolean = true) {
  const user = useAuth();
  const query = useQuery({
    queryKey: ['rv-lookups', 'branches', user.currentTenantId ?? 0, user.contactId ?? 0],
    queryFn: () => routeViewerService.getBranches(),
    enabled,
    staleTime: 5 * 60_000,
    retry: false,
  });
  const opts: BranchFilterOptions = query.data ?? NO_BRANCH_OPTIONS;
  const isNetworkPartner = !!user.isNetworkPartner;
  return useMemo(() => ({
    ...opts,
    /** The Branch control is shown. */
    visible: branchControlVisible(opts, isNetworkPartner),
    /** The answer is in (success or failure); before that the control is hidden. */
    isSettled: query.isSuccess || query.isError,
    /** Saved ids -> ids to send ([] while the control is hidden). */
    effective: (saved: number[]) => effectiveBranchIds(saved, opts, isNetworkPartner),
    /** Saved ids -> ids ticked in the control ([] while it is hidden). */
    selected: (saved: number[]) => shownBranchIds(saved, opts, isNetworkPartner),
  }), [opts, isNetworkPartner, query.isSuccess, query.isError]);
}
