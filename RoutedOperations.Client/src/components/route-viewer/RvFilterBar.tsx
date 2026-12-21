import { useEffect, useRef } from 'react';
import { useQuery } from '@tanstack/react-query';
import { LoadingState } from '../common/LoadingState';
import { useAuth } from '../../context/AuthContext';
import { useRouteViewerLookups } from '../../hooks/queries/useRouteViewerLookups';
import { routeViewerService } from '../../services/routeViewerService';
import { regionFilterOptions } from '../../lib/regionOptions';
import { MultiSelect } from '../common/MultiSelect';
import { BranchMultiSelect } from '../common/BranchMultiSelect';
import { useBranchFilterOptions } from '../../hooks/useBranchFilterOptions';
import { pruneRegionIdsForBranches } from '../../lib/branchFilter';
import { SingleSelect } from '../common/SingleSelect';
import { Checkbox, TextInput, Group, Text } from '@mantine/core';
import { Button } from '../common/Button';
import classes from './RvFilterBar.module.css';

// Route Viewer Home pickDate filter row. Matches the Routes cockpit
// FiltersBar exactly (2026-08-08 standardisation): plural labels,
// shared MultiSelect dropdown with Search + Select all + Clear, matching
// `size="sm"` on every affordance so date input + dropdowns + buttons
// all sit at the same height.
//
// Admin-only fields (Client / Branch / Region + Active regions only) are
// hidden for NP users per master Section 7.4. NP sees Speed + Refresh only.
// Branch (M3) also hides when the tenant switch is off or the user has
// fewer than 2 branches (BranchMultiSelect).

interface FilterState {
  runDate: string;
  clientIds: number[];
  regionIds: number[];
  /** M3 Branch filter. [] = all branches. Saved ids are only sent while the
   *  Branch control is shown (useBranchFilterOptions().effective). */
  branchIds: number[];
  speedIds: number[];
  courierId: number | null;
  activeRegionsOnly: boolean;
  /** Legacy pickDate.tpl `onlyAvailableCouriers`. When true, the
   *  Couriers box narrows its list to drivers whose isAvailable flag
   *  is set for the day. Client-side filter over the loaded feed - no
   *  backend round-trip. Admin-only affordance (NP doesn't see the
   *  Couriers box). */
  availableCouriersOnly: boolean;
}

interface Props {
  value: FilterState;
  onChange: (next: FilterState) => void;
  onRefresh: () => void;
  isRefreshing?: boolean;
  /** Right-side utility buttons (Print / Top Up / Layout menu). Rendered
   *  after Refresh on the far right so the whole chrome sits on one row. */
  extraActions?: React.ReactNode;
}

export function RvFilterBar({ value, onChange, onRefresh, isRefreshing, extraActions }: Props) {
  const user = useAuth();
  const branches = useBranchFilterOptions(!user.isNetworkPartner);
  const branchIds = branches.effective(value.branchIds);
  const branchKey = branchIds.join(',');
  const { clients, regions, speeds, isLoading, regionsReady } = useRouteViewerLookups(value.runDate, true, branchIds);
  // The Region list narrows to the picked branches. Once it is in for a new Branch selection, a
  // picked region it no longer lists is dropped, so it cannot keep filtering from behind the control.
  const prunedForRef = useRef<string | null>(null);
  useEffect(() => {
    if (!regionsReady || prunedForRef.current === branchKey) return;
    prunedForRef.current = branchKey;
    const kept = pruneRegionIdsForBranches(value.regionIds, regions, branchIds);
    if (kept !== value.regionIds) onChange({ ...value, regionIds: kept });
  }, [regionsReady, branchKey, regions, branchIds, value, onChange]);
  // Audit 7.4: courier filter. Fetch active couriers for the day so
  // operators can narrow the Run List to jobs assigned to a specific
  // courier. Only shown to admin (NP operators can't see other NPs).
  // Tenant id in the key (2026-09-04) so a hub tenant-switch on the
  // shared cookie can't leak one tenant's courier list into another.
  // See useRouteViewerLookups for the full rationale.
  const courierList = useQuery({
    queryKey: ['rv-filter-couriers', user.currentTenantId ?? 0, value.runDate],
    queryFn: () => routeViewerService.getActiveCouriers(value.runDate),
    enabled: !user.isNetworkPartner && !!value.runDate,
    staleTime: 30_000,
  });

  return (
    <Group gap={8} px="sm" py={6} className={classes.c1}>
      <TextInput
        size="xs"
        type="date"
        label="Date"
        styles={{ root: { display: 'flex', alignItems: 'center', gap: 4 }, label: { margin: 0 } }}
        value={value.runDate}
        onChange={(e) => onChange({ ...value, runDate: e.currentTarget.value })}
      />

      {!user.isNetworkPartner && (
        <>
          <MultiSelect
            label="Clients"
            options={clients.map((c) => ({ value: String(c.id), label: c.label ?? '(unnamed)' }))}
            selected={value.clientIds.map(String)}
            onChange={(vs) => onChange({ ...value, clientIds: vs.map(Number) })}
          />
          <BranchMultiSelect
            enabled={branches.visible}
            options={branches.options}
            selected={branches.selected(value.branchIds)}
            onChange={(ids) => onChange({ ...value, branchIds: ids })}
          />
          {/* Region is single-select per master spec (downstream metrics
              assume the "one region view at a time" invariant).
              SingleSelect matches the MultiSelect trigger styling so the
              whole filter row reads as a set. */}
          <SingleSelect
            label="Region"
            options={regionFilterOptions(regions, value.activeRegionsOnly, value.regionIds[0])}
            selected={value.regionIds[0] != null ? String(value.regionIds[0]) : null}
            onChange={(v) => onChange({
              ...value,
              regionIds: v ? [Number(v)] : [],
            })}
            clearLabel="All regions"
          />
          <Checkbox
            size="xs"
            label="Active regions only"
            checked={value.activeRegionsOnly}
            onChange={(e) => onChange({ ...value, activeRegionsOnly: e.currentTarget.checked })}
          />
        </>
      )}

      <MultiSelect
        label="Speeds"
        options={speeds.map((s) => ({ value: String(s.id), label: s.label }))}
        selected={value.speedIds.map(String)}
        onChange={(vs) => onChange({ ...value, speedIds: vs.map(Number) })}
      />

      {!user.isNetworkPartner && (
        <SingleSelect
          label="Courier"
          options={(courierList.data ?? []).map((c) => ({
            value: String(c.courierId),
            label: `${c.name} (${c.code})`,
          }))}
          selected={value.courierId != null ? String(value.courierId) : null}
          onChange={(v) => onChange({
            ...value,
            courierId: v ? Number(v) : null,
          })}
          clearLabel="All couriers"
        />
      )}

      {!user.isNetworkPartner && (
        <Checkbox
          size="xs"
          label="Available Couriers Only"
          checked={value.availableCouriersOnly}
          onChange={(e) => onChange({ ...value, availableCouriersOnly: e.currentTarget.checked })}
        />
      )}

      <Group gap={8} wrap="nowrap" ml="auto">
        {isLoading && <LoadingState>Loading lookups...</LoadingState>}
        <Button
          variant="primary"
          size="sm"
          onClick={onRefresh}
          disabled={isRefreshing}
        >
          {isRefreshing ? 'Refreshing...' : 'Refresh'}
        </Button>
        {extraActions}
      </Group>
    </Group>
  );
}

export type { FilterState };
