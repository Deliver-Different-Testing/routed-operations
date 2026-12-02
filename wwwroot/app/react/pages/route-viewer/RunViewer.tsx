import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { Panel, PanelGroup, PanelResizeHandle, type ImperativePanelGroupHandle } from 'react-resizable-panels';
import { useAuth } from '../../context/AuthContext';
import { useAutoPoll } from '../../hooks/useAutoPoll';
import { useHotkeys } from '../../hooks/useHotkeys';
import { useRouteViewerRuns } from '../../hooks/queries/useRouteViewerRuns';
import { useRouteViewerLookups } from '../../hooks/queries/useRouteViewerLookups';
import { tenantDateFromSpString, tenantTimeFromSpString, tenantTodayYmd } from '../../lib/tenantDate';
import { RvFilterBar, type FilterState } from '../../components/route-viewer/RvFilterBar';
import { RvRunList } from '../../components/route-viewer/RvRunList';
import { matchesViewMode, type ViewMode } from '../../lib/runViewerViewMode';
import {
  buildRunFilterIdentity, pruneSelectedRunIds, rowKeyForJob, runIdOfKey, runRowJobFilters, runRowKey,
} from '../../lib/runViewerSelection';
import { resolveRunDropRoute } from '../../lib/runDropTarget';
import { formatRunAssignToast } from '../../lib/assignmentToast';
import { RvJobDetail } from '../../components/route-viewer/RvJobDetail';
import { RvRunContextMenu } from '../../components/route-viewer/RvRunContextMenu';
import { RvJobContextMenu } from '../../components/route-viewer/RvJobContextMenu';
import { PrintRunSortModeDialog, type PrintRunSortMode } from '../../components/route-viewer/PrintRunSortModeDialog';
import {
  buildRunLabelPayload, jobLabelTarget, labelFailureText, runLabelPayloadIsEmpty, NO_LABELS_MESSAGE, type LabelPayload,
} from '../../lib/labelPrint';
import { RvBox } from '../../components/route-viewer/RvBox';
import { RvOverviewBox } from '../../components/route-viewer/RvOverviewBox';
import { RvRunListLite } from '../../components/route-viewer/RvRunListLite';
import { RvMapBox } from '../../components/route-viewer/RvMapBox';
import { RvScanDetailBox } from '../../components/route-viewer/RvScanDetailBox';
import { RvCouriersBox } from '../../components/route-viewer/RvCouriersBox';
import { RvClientIntelBox } from '../../components/route-viewer/RvClientIntelBox';
import { RvUtilityActions } from '../../components/route-viewer/RvUtilityActions';
import { TopUpDialog } from '../../components/route-viewer/TopUpDialog';
import { TransferRouteDialog } from '../../components/route-viewer/TransferRouteDialog';
import { pickSiblingAction } from '../../lib/siblingTab';
import { DEFAULT_LAYOUT, type CockpitLayout } from '../../lib/layouts';
import { ACCEPTED_STATUS_TINT } from '../../lib/jobStatusTint';
import { routeViewerService, type BulkJob, type BulkRun } from '../../services/routeViewerService';
import { useToast } from '../../context/ToastContext';

// Route Viewer Home / Run Viewer cockpit.
//
// Layout uses react-resizable-panels (same library the Routes cockpit
// uses) so both surfaces share resize + save-layout UX exactly. Nested
// PanelGroup structure:
//
//   PanelGroup horizontal
//   ├── Panel Left (Overview + RunList stacked)
//   ├── PanelResizeHandle
//   ├── Panel Middle (RunJobs + JobDetail stacked)
//   ├── PanelResizeHandle
//   ├── Panel Slim (PreAssigned + Returns + Exceptions stacked)
//   ├── PanelResizeHandle
//   └── Panel Right (Map + ScanDetail stacked)
//
// Sizes are read/written via imperative refs on Save / Apply so the
// Layout dropdown captures the actual current arrangement. Persistence
// piggybacks on the same lib/layouts.ts store the Routes cockpit uses,
// scoped to 'home' so Route Viewer + Route Builder don't collide.
export default function RunViewer() {
  const user = useAuth();
  const toast = useToast();
  const [searchParams, setSearchParams] = useSearchParams();
  const queryClient = useQueryClient();

  const initialDate = useMemo(
    () => tenantTodayYmd({ isUsTenant: user.isUsTenant, timeZone: user.timeZone }),
    [user.isUsTenant, user.timeZone],
  );

  // Tier-2 item 9: filter persistence via localStorage scoped to the
  // current tenant + operator so different users don't clobber each
  // other's filter state. runDate is intentionally NOT persisted (each
  // session should default to today unless the URL says otherwise).
  const filterStorageKey = `rv-filters:${user.currentTenantId ?? 0}:${user.email ?? 'anon'}`;
  const loadStoredFilters = (): Partial<FilterState> => {
    try {
      const raw = window.localStorage.getItem(filterStorageKey);
      return raw ? JSON.parse(raw) : {};
    } catch { return {}; }
  };
  const stored = loadStoredFilters();

  const [filters, setFilters] = useState<FilterState>({
    runDate: searchParams.get('runDate') ?? initialDate,
    clientIds: stored.clientIds ?? [],
    regionIds: stored.regionIds ?? [],
    speedIds: stored.speedIds ?? [],
    courierId: (stored as any).courierId ?? null,
    activeRegionsOnly: stored.activeRegionsOnly ?? true,
    availableCouriersOnly: (stored as any).availableCouriersOnly ?? false,
  });
  const [viewMode, setViewMode] = useState<ViewMode>((stored as any).viewMode ?? 'Combined');
  // #311/#326: selection holds Run List row keys (runRowKey = run id +
  // courier + pre-assign flag), never bare run ids. A split run is several
  // rows sharing one id, and each row is selected, tinted and fetched alone.
  const [selectedRunKeys, setSelectedRunKeys] = useState<string[]>([]);
  // Selection identity for the middle-pane Run Jobs grid uses
  // tucJob.ucjbID (BulkJob.jobId), NOT tblBulkJob.BulkJobID. Synthetic
  // Route runs have no tblBulkJob row so RVW_stpBulkRunJobs emits
  // BulkJobID as NULL and the C# mapper coerces it to 0. Keying
  // selection on bulkJobId therefore makes every row match at once
  // (`selectedJobId === 0` is true for every row) and the JobDetail
  // find() sticks on whichever synthetic row sorts first. jobId is
  // guaranteed unique per row on both real-bulk and synthetic-route
  // branches, so keying on it fixes both symptoms.
  const [selectedJobId, setSelectedJobId] = useState<number | null>(null);
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number; run: BulkRun } | null>(null);
  const [topUpOpen, setTopUpOpen] = useState(false);
  // Multi-select on the runJobs grid so bulk actions from the job
  // context menu operate on N jobs. Ctrl/Cmd-click toggles; plain
  // click replaces. Selection is scoped to the currently drilled run
  // - switching runs clears it. Same jobId keying as selectedJobId
  // above so synthetic rows can be individually multi-selected.
  const [selectedJobIds, setSelectedJobIds] = useState<number[]>([]);
  const [jobCtxMenu, setJobCtxMenu] = useState<{ x: number; y: number } | null>(null);
  // Arrow-key navigation follows whichever cockpit table the operator
  // last interacted with. Mirrors the legacy homeView.html:438-457
  // `.activeTable` behaviour: Up/Down moves the selection cursor within
  // that table's currently-visible + sorted row set. Default = Run List
  // so a fresh page has arrows drive the primary list right away.
  type FocusedTable = 'runList' | 'runJobs' | 'preAssigned' | 'returns' | 'exceptions';
  const [focusedTable, setFocusedTable] = useState<FocusedTable>('runList');
  // Per-table id order the child tables report back after their own
  // sort / filter passes. Arrow keys index into whichever ref matches
  // the currently focused table so navigation lines up with what the
  // operator sees on screen.
  const runListVisibleRef = useRef<string[]>([]);
  const preAssignedVisibleRef = useRef<string[]>([]);
  const returnsVisibleRef = useRef<string[]>([]);
  const exceptionsVisibleRef = useRef<string[]>([]);
  // Sibling-tab override for LH1..LH4 / LHP legs that don't have a
  // tblBulkJob row. Clicking their tab sets this to the sibling
  // payload (from RVW_stpJobSiblings); JobDetail renders directly
  // from it. Cleared on middle-pane job change / run change.
  const [siblingOverride, setSiblingOverride] = useState<import('../../services/routeViewerService').SiblingJob | null>(null);
  // Job the Detail panel's Transfer Route button opened the dialog for (#1134).
  const [detailTransferJob, setDetailTransferJob] = useState<BulkJob | null>(null);
  // Courier iframe overlay (legacy jobDetail.tpl:390-393 currentCourier
  // block). When set from an RvCouriersBox row click, RvJobDetail
  // renders a Google Maps embed for the courier INSTEAD of the normal
  // job detail. Cleared whenever the operator picks a job row so the
  // detail flow resumes cleanly.
  const [selectedCourier, setSelectedCourier] = useState<{ code: string; name: string } | null>(null);

  // Imperative refs on each PanelGroup so the Layout menu can snapshot
  // current sizes for Save and reset them on Apply.
  const hRef = useRef<ImperativePanelGroupHandle | null>(null);
  const leftVRef = useRef<ImperativePanelGroupHandle | null>(null);
  const midVRef = useRef<ImperativePanelGroupHandle | null>(null);
  const slimVRef = useRef<ImperativePanelGroupHandle | null>(null);
  const rightVRef = useRef<ImperativePanelGroupHandle | null>(null);
  // Anchor for the Client Intel jump icon in the JobDetail header.
  // Wrapper div around <RvClientIntelBox> gets a plain HTMLDivElement
  // ref so we can scrollIntoView on click, matching legacy
  // homeView.html:128-138 getClientIntel(mobile) behaviour.
  const clientIntelRef = useRef<HTMLDivElement | null>(null);

  const runsQuery = useRouteViewerRuns({
    runDate: filters.runDate,
    clientIds: filters.clientIds,
    regionIds: filters.regionIds,
    speedIds: filters.speedIds,
    group: viewMode,
  });

  // Audit 7.4: client-side courier filter. Runs SP doesn't take a
  // courier param; look up the selected courier's code from the same
  // courier list the FilterBar dropdown reads, then keep only runs
  // whose courierCode matches. Falls back to all runs when the
  // selected courier isn't in the current-day list.
  // Declared here (before the Run Jobs query) since #1002: the job query
  // and `singleRun` are keyed on the runs the operator can SEE.
  const courierListForFilter = useQuery({
    // Same tenant-scoped key shape as RvFilterBar so both share cache
    // instead of duplicate-fetching, and both isolate per-tenant.
    queryKey: ['rv-filter-couriers', user.currentTenantId ?? 0, filters.runDate],
    queryFn: () => routeViewerService.getActiveCouriers(filters.runDate),
    enabled: !user.isNetworkPartner && filters.courierId != null && !!filters.runDate,
    staleTime: 30_000,
  });
  const selectedCourierCode = filters.courierId != null
    ? courierListForFilter.data?.find((c) => c.courierId === filters.courierId)?.code ?? null
    : null;
  const visibleRuns = useMemo(() => {
    const all = runsQuery.data ?? [];
    if (!selectedCourierCode) return all;
    return all.filter((r) => r.courierCode === selectedCourierCode);
  }, [runsQuery.data, selectedCourierCode]);

  const singleRunKey = selectedRunKeys.length === 1 ? selectedRunKeys[0] : null;
  const singleRunId = singleRunKey != null ? runIdOfKey(singleRunKey) : null;
  // #1002: the selected run is looked up in the VISIBLE list (courier
  // filter included). Before, it was looked up in runsQuery.data while the
  // job query ran on the bare id, so a run that had dropped out of the
  // list kept showing its jobs under "Run - (select a run)".
  const singleRun = singleRunKey != null
    ? visibleRuns.find((r) => runRowKey(r) === singleRunKey) ?? null
    : null;
  // Filters the Run Jobs grid is fetched with. Shared with the run-menu
  // Assign Route / Transfer Route flows (#1001 D4) so a run-level action
  // acts on exactly the set the grid shows.
  const runJobsFilters = useMemo(() => ({
    group: viewMode,
    regionIds: filters.regionIds,
    speedIds: filters.speedIds,
    clientIds: filters.clientIds,
    courierId: filters.courierId,
  }), [viewMode, filters.regionIds, filters.speedIds, filters.clientIds, filters.courierId]);
  // Filter panel state is forwarded to the middle-pane Run Jobs SP so it
  // applies the same region / speed / client narrowing the Run List
  // already does. Legacy runViewer passes these; without them
  // RVW_stpBulkRunJobs returns every row the run touches, causing e.g.
  // Reno-depot LHPs to surface under a Burbank-only region filter. Query
  // key includes the filters so a filter change refetches instead of
  // serving stale un-scoped rows from cache.
  //
  // #311/#326 + Pre Assigned list: the fetch is narrowed to the selected
  // ROW (its courier, or unassigned only for the NULL-courier row, and its
  // pre-assign flag), so a pre-assigned row lists its status-18 jobs and
  // each half of a split run lists only its own jobs.
  const runJobsQuery = useQuery({
    queryKey: [
      'rv-run-jobs', singleRunId, filters.runDate, viewMode,
      filters.regionIds.join(','), filters.speedIds.join(','), filters.clientIds.join(','),
      filters.courierId ?? 0, singleRunKey,
    ],
    queryFn: () => routeViewerService.getRunJobs(singleRunId!, filters.runDate, runRowJobFilters(singleRun!, runJobsFilters)),
    // #1002: only fetch when the selected run is actually in the visible
    // Run List. No run = no fetch = empty grid.
    enabled: singleRun != null,
    staleTime: 5_000,
  });

  // Tier-2 items 8 + 15: when 2+ runs selected, fetch jobs for the
  // extra runs so the map can render every selected run's pins with
  // its own tint colour. Uses useQueries (not useQuery in a loop) so
  // hook count is stable across selection changes.
  //
  // 2026-11-16: every selected row is fetched here (not slice(1)). With 2+
  // selected the Run Jobs grid is empty, so the first selected run used to
  // have no pins at all. Each row is fetched with its own scope.
  const extraRuns = selectedRunKeys.length > 1
    ? selectedRunKeys
      .map((k) => visibleRuns.find((r) => runRowKey(r) === k))
      .filter((r): r is BulkRun => r != null)
    : [];
  const extraRunJobsQueries = useQueries({
    queries: extraRuns.map((run) => ({
      // Same tenant-scoped key shape as the primary run's query so a
      // filter change also refetches the extra multi-selected runs; and
      // same forwarded filters so all selected runs' pins are narrowed
      // to the current region / speed / client / courier.
      queryKey: [
        'rv-run-jobs', run.id, filters.runDate, viewMode,
        filters.regionIds.join(','), filters.speedIds.join(','), filters.clientIds.join(','),
        filters.courierId ?? 0, runRowKey(run),
      ],
      queryFn: () => routeViewerService.getRunJobs(run.id, filters.runDate, runRowJobFilters(run, runJobsFilters)),
      staleTime: 5_000,
    })),
  });
  const extraRunJobs = extraRuns
    .map((run, i) => ({ runKey: runRowKey(run), jobs: (extraRunJobsQueries[i]?.data as any[]) ?? [] }))
    .filter((g) => g.jobs.length > 0);

  useAutoPoll(
    () => {
      runsQuery.refetch();
      queryClient.invalidateQueries({ queryKey: ['rv-overview', filters.runDate] });
      if (singleRunId != null) {
        queryClient.invalidateQueries({ queryKey: ['rv-run-jobs', singleRunId] });
      }
    },
    25,
    true,
  );

  useEffect(() => {
    const jobNumber = searchParams.get('jobNumber');
    if (!jobNumber || runsQuery.isLoading) return;
    routeViewerService.searchByJobNumber(jobNumber).then((match: any) => {
      if (!match) return;
      // selectedJobId is jobId (tucJob.ucjbID), not bulkJobId - see the
      // state-declaration comment for the reason.
      setSelectedJobId(match.jobId ?? null);
      setSiblingOverride(null);   // #1134: the jumped-to job replaces any sibling tab
      const key = match.bulkRunId != null
        ? rowKeyForJob(runsQuery.data ?? [], match.bulkRunId, match.courierId)
        : null;
      if (key != null) setSelectedRunKeys([key]);
      const next = new URLSearchParams(searchParams);
      next.delete('jobNumber');
      setSearchParams(next, { replace: true });
    }).catch(() => {});
  }, [searchParams, runsQuery.isLoading, setSearchParams]);

  // Anchor for shift-range selection on the Run List. Set to the id
  // of the last plain-click. Shift+click extends selection from anchor
  // to clicked row (inclusive) using the currently-visible run order.
  const runAnchorRef = useRef<string | null>(null);

  // 2026-10-09: drop id-keyed selection when the date or the region changes.
  // Run ids and job ids are both date-scoped, so a selection made on one date
  // or region points at rows that are not in the next result set. Removing
  // keepPreviousData from useRouteViewerRuns clears the Run List itself, but
  // without this the Run Jobs grid, JobDetail and the map tint keep rendering
  // the previous filter's run until the operator clicks something, which is
  // the same stale-screen complaint one box over. Guarded on a ref rather than
  // run on mount, so it cannot wipe the `?jobNumber=` deep-link selection that
  // the effect above applies once the run list has loaded.
  //
  // #1002 (2026-11-09): the identity now also covers view mode, speeds,
  // clients and courier (buildRunFilterIdentity), since each of those can
  // drop the selected run out of the Run List.
  const filterIdentity = buildRunFilterIdentity(filters, viewMode);
  const lastFilterIdentityRef = useRef(filterIdentity);
  useEffect(() => {
    if (lastFilterIdentityRef.current === filterIdentity) return;
    lastFilterIdentityRef.current = filterIdentity;
    setSelectedRunKeys([]);
    setSelectedJobId(null);
    setSelectedJobIds([]);
    setSiblingOverride(null);
    setSelectedCourier(null);
    runAnchorRef.current = null;
  }, [filterIdentity]);

  // #1002: once the run list has loaded, drop any selected run the
  // operator can no longer see (a 25 s poll, a transfer or another user
  // can empty a run without any filter changing). Waits for the courier
  // lookup when a courier filter is on, so visibleRuns is final.
  const courierFilterPending = filters.courierId != null && courierListForFilter.isLoading;
  useEffect(() => {
    if (!runsQuery.isSuccess || courierFilterPending) return;
    const next = pruneSelectedRunIds(selectedRunKeys, visibleRuns.map(runRowKey));
    if (next === selectedRunKeys) return;
    setSelectedRunKeys(next);
    setSelectedJobId(null);
    setSelectedJobIds([]);
    setSiblingOverride(null);
    setJobCtxMenu(null);
    if (runAnchorRef.current != null && !next.includes(runAnchorRef.current)) runAnchorRef.current = null;
  }, [runsQuery.isSuccess, courierFilterPending, visibleRuns, selectedRunKeys]);
  const onSelectRun = useCallback((id: string, mods: { ctrl: boolean; shift: boolean }) => {
    setSelectedRunKeys((prev) => {
      if (mods.shift && runAnchorRef.current != null) {
        // Tier-3 item 18: shift-range across the sorted run list. We
        // read the list off runsQuery.data at call time so the range
        // matches whatever the operator currently sees.
        const runs = runsQuery.data ?? [];
        const anchorIdx = runs.findIndex((r) => runRowKey(r) === runAnchorRef.current);
        const clickedIdx = runs.findIndex((r) => runRowKey(r) === id);
        if (anchorIdx >= 0 && clickedIdx >= 0) {
          const [lo, hi] = anchorIdx < clickedIdx ? [anchorIdx, clickedIdx] : [clickedIdx, anchorIdx];
          const ids = runs.slice(lo, hi + 1).map(runRowKey);
          return ids;
        }
        return prev;
      }
      if (mods.ctrl) {
        runAnchorRef.current = id;
        return prev.includes(id) ? prev.filter((v) => v !== id) : [...prev, id];
      }
      runAnchorRef.current = id;
      return [id];
    });
    setSelectedJobId(null);
    setSelectedJobIds([]);   // clear job multi-select on run change
    setSiblingOverride(null);
  }, [runsQuery.data]);

  const onSelectJob = useCallback((jobId: number, mods: { ctrl: boolean }) => {
    if (mods.ctrl) {
      setSelectedJobIds((prev) => prev.includes(jobId) ? prev.filter((v) => v !== jobId) : [...prev, jobId]);
      setSelectedJobId(jobId);
    } else {
      setSelectedJobIds([jobId]);
      setSelectedJobId(jobId);
    }
    setSiblingOverride(null);   // primary click clears LH-leg override
    setSelectedCourier(null);   // primary click closes the courier map overlay
    setFocusedTable('runJobs');
  }, []);

  // Per-run-table select wrapper: identical selection semantics but
  // also stamps `focusedTable` so Up/Down arrows navigate the table
  // the operator just clicked on. Legacy `.activeTable` selector was
  // "whichever table last received a mouse-down" - same idea, typed.
  const onSelectRunFromTable = useCallback((table: FocusedTable) => {
    return (id: string, mods: { ctrl: boolean; shift: boolean }) => {
      setFocusedTable(table);
      onSelectRun(id, mods);
    };
  }, [onSelectRun]);

  const onJobContextMenu = useCallback((e: React.MouseEvent, jobId: number) => {
    e.preventDefault();
    // If right-clicked row isn't already in the selection, replace the
    // selection with just this row (matches legacy UX + master 7.10).
    setSelectedJobIds((prev) => (prev.includes(jobId) ? prev : [jobId]));
    setSelectedJobId(jobId);
    // #1134: legacy rows run selectJob on mouseup (runBuilder.tpl), so a
    // right-click also puts the clicked row in the Detail panel. Drop any
    // sibling tab override so Detail / Scan Detail follow the menu target.
    setSiblingOverride(null);
    setJobCtxMenu({ x: e.clientX, y: e.clientY });
  }, []);

  const onContextMenu = useCallback((e: React.MouseEvent, run: BulkRun) => {
    e.preventDefault();
    const key = runRowKey(run);
    setSelectedRunKeys((prev) => (prev.includes(key) ? prev : [key]));
    setCtxMenu({ x: e.clientX, y: e.clientY, run });
  }, []);

  const onFiltersChange = useCallback((next: FilterState) => {
    setFilters(next);
    const params = new URLSearchParams(searchParams);
    params.set('runDate', next.runDate);
    setSearchParams(params, { replace: true });
    // Tier-2 item 9: persist filter selections (not runDate).
    try {
      window.localStorage.setItem(filterStorageKey, JSON.stringify({
        clientIds: next.clientIds,
        regionIds: next.regionIds,
        speedIds: next.speedIds,
        courierId: next.courierId,
        activeRegionsOnly: next.activeRegionsOnly,
        availableCouriersOnly: next.availableCouriersOnly,
        viewMode,
      }));
    } catch { /* quota / disabled localStorage - skip */ }
  }, [searchParams, setSearchParams, filterStorageKey, viewMode]);

  // Persist viewMode changes too since it lives in the same storage key.
  useEffect(() => {
    try {
      const cur = JSON.parse(window.localStorage.getItem(filterStorageKey) || '{}');
      window.localStorage.setItem(filterStorageKey, JSON.stringify({ ...cur, viewMode }));
    } catch { /* skip */ }
  }, [viewMode, filterStorageKey]);

  // Snapshot the live layout for the Save-current-layout action. Falls
  // back to DEFAULT_LAYOUT arrays if a ref isn't attached yet (should
  // never happen after first paint but stays defensive).
  const snapshotLayout = useCallback((): Pick<CockpitLayout, 'rvHorizontal' | 'rvLeftV' | 'rvMidV' | 'rvSlimV' | 'rvRightV'> => ({
    rvHorizontal: hRef.current?.getLayout() ?? DEFAULT_LAYOUT.rvHorizontal,
    rvLeftV: leftVRef.current?.getLayout() ?? DEFAULT_LAYOUT.rvLeftV,
    rvMidV: midVRef.current?.getLayout() ?? DEFAULT_LAYOUT.rvMidV,
    rvSlimV: slimVRef.current?.getLayout() ?? DEFAULT_LAYOUT.rvSlimV,
    rvRightV: rightVRef.current?.getLayout() ?? DEFAULT_LAYOUT.rvRightV,
  }), []);

  const applyLayout = (layout: CockpitLayout) => {
    if (layout.rvHorizontal) hRef.current?.setLayout(layout.rvHorizontal);
    if (layout.rvLeftV) leftVRef.current?.setLayout(layout.rvLeftV);
    if (layout.rvMidV) midVRef.current?.setLayout(layout.rvMidV);
    if (layout.rvSlimV) slimVRef.current?.setLayout(layout.rvSlimV);
    if (layout.rvRightV) rightVRef.current?.setLayout(layout.rvRightV);
    toast.show(`Applied layout: ${layout.name}`);
  };

  // #1002: no visible run selected = empty grid, even if the query cache
  // still holds rows for the previous selection.
  const rawRunJobs = singleRun != null ? (runJobsQuery.data ?? []) : [];
  // True only when the grid's rows are the answer for the CURRENT query key
  // (selected run + every filter). The key carries the run id and filters
  // and the query has no placeholderData, so a success here is never
  // another run's or another filter set's rows. While it is false the run
  // menu fetches its own scope instead of trusting an empty grid.
  const gridJobsLoaded = singleRun != null && runJobsQuery.isSuccess && !runJobsQuery.isPlaceholderData;

  // Print Run flow: printer icon on the Run Jobs toolbar opens a small
  // Sort Mode picker (Run Name / Product / Client - legacy parity with
  // labelsForm.tpl); operator's pick fires POST /runviewer/labels/bulk-jobs
  // with the current filter set + selected sortMode and opens the
  // returned PDF in a new tab. `printRunSubmitting` locks the dialog
  // while the fetch is in flight so a double-click cannot fire two
  // label requests. Fix 2026-09-18 for George's Medical-Prod report
  // that the Print Run + Print Job Report buttons were placeholder
  // scaffolds that did not call any endpoint.
  const [printRunOpen, setPrintRunOpen] = useState(false);
  const [printRunSubmitting, setPrintRunSubmitting] = useState(false);
  //
  // #855: the labels are for the rows the run grid shows (after its
  // Cancelled / Multibox / direction filters). A routed run (negative run
  // id) sends their tucJob ids, a bulk-form run their bulkJobIds; see
  // lib/labelPrint.ts. The run toolbar tag icon prints the same set.
  const runLabelPayload = (sortMode: number) => buildRunLabelPayload({
    runId: singleRunId,
    runName: singleRun?.name ?? null,
    rows: runJobs,
    bookDate: filters.runDate,
    sortMode,
    clientIds: filters.clientIds,
    regionIds: filters.regionIds,
    speedIds: filters.speedIds,
  });
  const openLabelPdf = async (payload: LabelPayload) => {
    const blob = await routeViewerService.printRunLabelsPdf(payload);
    window.open(URL.createObjectURL(blob), '_blank');
  };
  const doPrintRun = async (sortMode: PrintRunSortMode) => {
    if (printRunSubmitting) return;
    const payload = runLabelPayload(sortMode);
    if (runLabelPayloadIsEmpty(singleRunId, payload)) {
      setPrintRunOpen(false);
      toast.show(NO_LABELS_MESSAGE);
      return;
    }
    setPrintRunSubmitting(true);
    try {
      await openLabelPdf(payload);
      setPrintRunOpen(false);
    } catch (e) {
      const msg = labelFailureText('Print run failed', (e as Error).message);
      toast.show(msg, msg.startsWith('No labels') ? undefined : 'error');
    } finally {
      setPrintRunSubmitting(false);
    }
  };

  // Job Detail print (#309): prints the job Job Detail hands over (an LH
  // leg tab is the leg, not the grid's selected parent). The label kind
  // comes from lib/labelPrint jobLabelTarget.
  const doPrintJobReport = async (job: BulkJob) => {
    const target = jobLabelTarget(job);
    if (target.kind === 'none') {
      toast.show('This job has nothing to print yet.', 'error');
      return;
    }
    try {
      const blob = target.kind === 'lhp'
        ? await routeViewerService.printLhpJobLabelPdf(target.id)
        : target.kind === 'bulk'
          ? await routeViewerService.printBulkJobLabelPdf(target.id)
          : await routeViewerService.printSingleJobLabelPdf(target.id);
      const url = URL.createObjectURL(blob);
      window.open(url, '_blank');
    } catch (e) {
      toast.show(`Print job report failed: ${(e as Error).message}`, 'error');
    }
  };

  // Tier-2 item 15: multi-run colour tinting. When operator has 2+
  // selected runs, assign each a distinct hue from an 8-colour palette
  // so Run List rows + map pins line up visually. Palette keeps the
  // brand-cyan default for single-select so the everyday UX is
  // unchanged. Order = selection order for stable colour identity
  // across re-renders.
  const runColorMap = useMemo(() => {
    const map: Record<string, string> = {};
    if (selectedRunKeys.length <= 1) return map;
    const palette = ['#0891b2', '#7c3aed', '#f59e0b', '#dc2626', '#059669', '#d946ef', '#0ea5e9', '#65a30d'];
    selectedRunKeys.forEach((key, i) => { map[key] = palette[i % palette.length]; });
    return map;
  }, [selectedRunKeys]);

  // Tier-2 item 14: Run Jobs grid sort + filter. Cancelled (jobStatus =
  // 'V') and multibox child rows (MultiboxParentID != null) are hidden
  // by default per master spec because they clutter the primary run
  // view. Operators can toggle them on individually. Sort is
  // client-side over the fetched page.
  const [rjSort, setRjSort] = useState<{ key: string; dir: 'asc' | 'desc' }>({ key: 'runOrder', dir: 'asc' });
  const [rjShowCancelled, setRjShowCancelled] = useState(false);
  const [rjShowMultibox, setRjShowMultibox] = useState(false);
  const toggleRjSort = (key: string) => {
    setRjSort((cur) => (cur.key === key ? { key, dir: cur.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: 'asc' }));
  };
  const runJobs = useMemo(() => {
    // Route Viewer view-mode filter. Exact port of legacy homeControl.js
    // `showJobInRun` (line 484-501) + the `classifyJobKind` coord-shape
    // fallback (line 191-198). Full recap:
    //
    //   Combined = show every row the SP returned (no client-side filter).
    //   Inbound  = row's jobNumber ends 'LHP'  (pickup-leg children only).
    //   Outbound = row is NOT LHP AND its coord shape is not pickup-only.
    //              A row with pickup coords but no delivery coords is a
    //              recurring-route pickup-only leg (Steve's Neogenomics
    //              pattern) - it belongs on the Inbound view, so drop it
    //              from Outbound. Any row with both coords or delivery
    //              coords keeps.
    //
    // Note on umbrella parents: RVW_stpBulkRunJobs already applies
    // `NOT EXISTS (child)` to drop umbrella parents that have live
    // children, so the frontend never sees them. Orphan leaf jobs
    // without an LHP/DEL suffix (e.g. medical-prod RNO200's P2983 - a
    // stand-alone single-leg job) are NOT umbrella parents; legacy
    // shows them on Combined + Outbound and we do the same.
    const filtered = rawRunJobs.filter((j: any) => {
      if (!rjShowCancelled && j.jobStatus === 'V') return false;
      if (!rjShowMultibox && j.multiboxParentId != null && j.multiboxParentId !== 0) return false;
      // Direction filter lives in lib/runViewerViewMode.ts so the Assign
      // Route + Transfer Route flows apply the same predicate. Without
      // that shared helper, the display list and the assign scope drift
      // apart (Medical-Prod 2026-09-18 report).
      return matchesViewMode(j, viewMode);
    });
    const sorted = filtered.slice().sort((a: any, b: any) => {
      const va = (a as any)[rjSort.key];
      const vb = (b as any)[rjSort.key];
      const nulla = va == null || va === '';
      const nullb = vb == null || vb === '';
      if (nulla && nullb) return 0;
      if (nulla) return 1;
      if (nullb) return -1;
      if (va < vb) return rjSort.dir === 'asc' ? -1 : 1;
      if (va > vb) return rjSort.dir === 'asc' ? 1 : -1;
      return 0;
    });
    return sorted;
  }, [rawRunJobs, rjShowCancelled, rjShowMultibox, rjSort, viewMode]);

  // Currently-selected row + its bulkJobId. selectedJobId is jobId
  // (tucJob.ucjbID) per the state-declaration note; bulkJobId is only
  // meaningful for downstream fetches on real-bulk rows (RvJobDetail
  // refresh, RvScanDetailBox scans, TopUpDialog). Synthetic rows have
  // bulkJobId=0 and those fetches short-circuit or fall back to the
  // in-memory row payload.
  const selectedRow = selectedJobId != null
    ? runJobs.find((j) => j.jobId === selectedJobId) ?? null
    : null;
  const selectedRowBulkJobId = selectedRow?.bulkJobId ?? null;

  // Currently-selected job payload used by the right-column Client
  // Intel box to look up per-mobile intel. Picks the sibling override
  // first (LH legs live only in the sibling payload) then falls back
  // to the primary runJobs cache entry. MUST be declared after
  // `runJobs` above - referencing it earlier hits a TDZ error at
  // render time the moment selectedJobId becomes non-null.
  const selectedJobDetail = siblingOverride?.job ?? selectedRow;

  // Arrow-key nav resolves the visible id list for the focused table
  // and moves single-select to the prev/next row. On first press (no
  // current selection) we jump to the head/tail of the list so the
  // operator can start driving with the keyboard from a fresh page.
  // Declared here (not near the other selection callbacks) because
  // it depends on `runJobs` which is a downstream memo - moving it up
  // would trip the TDZ warning called out above.
  const moveArrow = useCallback((dir: 1 | -1) => {
    const idsFor = (t: FocusedTable): string[] => {
      switch (t) {
        case 'runList':      return runListVisibleRef.current;
        case 'preAssigned':  return preAssignedVisibleRef.current;
        case 'returns':      return returnsVisibleRef.current;
        case 'exceptions':   return exceptionsVisibleRef.current;
        case 'runJobs':      return [];   // handled separately below
      }
    };
    if (focusedTable === 'runJobs') {
      // jobId keys (see selectedJobId note) so arrow-nav lands on the
      // unique row even on synthetic runs where bulkJobId is 0 for all.
      const ids = runJobs.map((j) => j.jobId);
      if (ids.length === 0) return;
      const cur = selectedJobId != null ? ids.indexOf(selectedJobId) : -1;
      const next = cur < 0 ? (dir === 1 ? 0 : ids.length - 1) : Math.max(0, Math.min(ids.length - 1, cur + dir));
      const nextId = ids[next];
      if (nextId != null && nextId !== selectedJobId) {
        setSelectedJobIds([nextId]);
        setSelectedJobId(nextId);
        setSiblingOverride(null);
      }
      return;
    }
    const ids = idsFor(focusedTable);
    if (ids.length === 0) return;
    const curId = singleRunKey;
    const cur = curId != null ? ids.indexOf(curId) : -1;
    const next = cur < 0 ? (dir === 1 ? 0 : ids.length - 1) : Math.max(0, Math.min(ids.length - 1, cur + dir));
    const nextId = ids[next];
    if (nextId != null && nextId !== curId) {
      runAnchorRef.current = nextId;
      setSelectedRunKeys([nextId]);
      setSelectedJobId(null);
      setSelectedJobIds([]);
      setSiblingOverride(null);
    }
  }, [focusedTable, runJobs, selectedJobId, singleRunKey]);

  // Rows the run menu acts on: the right-clicked row first, then the rest
  // of the selection when the clicked row is part of it (#323).
  const ctxMenuRows = useMemo(() => {
    if (!ctxMenu) return [];
    const clickedKey = runRowKey(ctxMenu.run);
    if (!selectedRunKeys.includes(clickedKey)) return [ctxMenu.run];
    const byKey = new Map((runsQuery.data ?? []).map((r) => [runRowKey(r), r] as const));
    const rest = selectedRunKeys
      .filter((k) => k !== clickedKey)
      .map((k) => byKey.get(k))
      .filter((r): r is BulkRun => r != null);
    return [ctxMenu.run, ...rest];
  }, [ctxMenu, selectedRunKeys, runsQuery.data]);
  // #1001 D4 shortcut (grid rows instead of a fetch) only when the menu is
  // for exactly the row the grid shows.
  const ctxMenuIsGridRow = gridJobsLoaded && ctxMenu != null && ctxMenuRows.length === 1
    && runRowKey(ctxMenu.run) === singleRunKey;

  useHotkeys({
    onArrowUp: () => moveArrow(-1),
    onArrowDown: () => moveArrow(1),
  });

  return (
    <div className="h-full flex flex-col overflow-hidden">
      <RvFilterBar
        value={filters}
        onChange={onFiltersChange}
        onRefresh={() => runsQuery.refetch()}
        isRefreshing={runsQuery.isFetching}
        extraActions={
          <RvUtilityActions
            runDate={filters.runDate}
            onPrint={(k, payload) => {
              // Labels are POST /api/runviewer/labels/bulk-jobs (PDF
              // via LabelRequest.SortMode) so branch out of the
              // report-slug flow. Payload carries the operator-picked
              // sort mode from LabelsSortPickerModal.
              if (k === 'labels') {
                const sortMode = (payload as { sortMode?: number } | undefined)?.sortMode ?? 1;
                // Day-wide (no run, no ids), as before; now opened as a PDF.
                openLabelPdf(buildRunLabelPayload({
                  runId: null,
                  runName: null,
                  rows: [],
                  bookDate: filters.runDate,
                  sortMode,
                  clientIds: filters.clientIds,
                  regionIds: filters.regionIds,
                  speedIds: filters.speedIds,
                })).catch((e) => {
                  const msg = labelFailureText('Print failed', (e as Error).message);
                  toast.show(msg, msg.startsWith('No labels') ? undefined : 'error');
                });
                return;
              }
              // Map dropdown-item key → report endpoint slug. Woop
              // stays 501 until the Section Z decision lands.
              const slugs: Record<string, string> = {
                runAllocation: 'run-allocation',
                missingScan: 'missing-scan',
                missingRunScan: 'missing-run-scan',
                missingTransitScan: 'missing-transit-scan',
                woop: 'woop-run-number',
              };
              const slug = slugs[k];
              if (!slug) return;
              // Woop picker carries fromDate + toDate; other slugs use
              // the cockpit runDate for both bounds.
              const woopWindow = k === 'woop'
                ? (payload as { fromDate?: string; toDate?: string } | undefined)
                : undefined;
              const params = new URLSearchParams({
                runDate: filters.runDate,
                ...(woopWindow?.fromDate ? { fromDate: woopWindow.fromDate } : {}),
                ...(woopWindow?.toDate ? { toDate: woopWindow.toDate } : {}),
                ...(filters.clientIds.length > 0 ? { clientIds: filters.clientIds.join(',') } : {}),
                ...(filters.regionIds.length > 0 ? { regions: filters.regionIds.join(',') } : {}),
                ...(filters.speedIds.length > 0 ? { speeds: filters.speedIds.join(',') } : {}),
              });
              // Same-origin download: navigate a hidden anchor so
              // Content-Disposition drives Save-As dialog. Falls back
              // to window.open on browsers that block programmatic .click.
              const url = `/api/runviewer/reports/${slug}?${params.toString()}`;
              const a = document.createElement('a');
              a.href = url;
              a.rel = 'noopener';
              document.body.appendChild(a);
              a.click();
              document.body.removeChild(a);
              toast.show(`Downloading ${k}...`);
            }}
            onTopUp={() => {
              if (selectedJobId == null) { toast.show('Pick a job first to top it up.'); return; }
              if (selectedRowBulkJobId == null || selectedRowBulkJobId <= 0) {
                toast.show('Cannot top up a route-only job (no bulk row).');
                return;
              }
              setTopUpOpen(true);
            }}
            snapshotLayout={snapshotLayout}
            onApplyLayout={applyLayout}
          />
        }
      />

      <div className="flex-1 min-h-0">
        <PanelGroup direction="horizontal" ref={hRef}>
          {/* Left column: Overview + RunList */}
          <Panel defaultSize={DEFAULT_LAYOUT.rvHorizontal![0]} minSize={12}>
            <PanelGroup direction="vertical" ref={leftVRef}>
              <Panel defaultSize={DEFAULT_LAYOUT.rvLeftV![0]} minSize={15}>
                <RvOverviewBox
                  runDate={filters.runDate}
                  onRegionPick={(regionId) => onFiltersChange({ ...filters, regionIds: [regionId] })}
                  clientIds={filters.clientIds}
                  regionIds={filters.regionIds}
                  speedIds={filters.speedIds}
                />
              </Panel>
              <PanelResizeHandle className="h-1" />
              <Panel defaultSize={DEFAULT_LAYOUT.rvLeftV![1]} minSize={20}>
                <RvBox title="Run List">
                  <RvRunList
                    runs={visibleRuns}
                    selectedIds={selectedRunKeys}
                    onSelect={onSelectRunFromTable('runList')}
                    onContextMenu={onContextMenu}
                    viewMode={viewMode}
                    onViewModeChange={setViewMode}
                    isLoading={runsQuery.isLoading}
                    runColorMap={runColorMap}
                    onVisibleRunsChange={(ids) => { runListVisibleRef.current = ids; }}
                    onDropCourier={(run, courierCode) => {
                      // #311/#326 + #816: `from` is the dropped-on ROW's
                      // courier, so only that half of a split run moves.
                      const from = run.courierCode ?? null;
                      // Cheetah R2: runDate lets a route run (id < 0) resolve its jobs.
                      routeViewerService.preAssignRun(run.id, courierCode, from, filters.runDate)
                        .then((res) => {
                          // F1: a route run reports moved / skipped / failed counts.
                          toast.show(formatRunAssignToast(res, `Pre-assigned ${courierCode} to run ${run.name ?? run.id}.`));
                          runsQuery.refetch();
                        })
                        .catch((err) => toast.show(`Assign failed: ${err.message}`));
                    }}
                    onDropRunJobs={(toRun, fromRunId, jobIds) => {
                      const toRunId = toRun.id;
                      // #1004: a synthetic route run's id is -RouteId, so
                      // the route id is the negated run id. A real bulk run
                      // is not a route and is refused (it used to send
                      // tblBulkRun.ID as a RouteId). Same-run drop = no-op.
                      const target = resolveRunDropRoute(toRunId, fromRunId, toRun.name);
                      if (target.kind === 'same-run') return;
                      if (target.kind === 'not-a-route') {
                        toast.show(target.message, 'error');
                        return;
                      }
                      routeViewerService.transferRoute({
                        jobIds,
                        toRouteId: target.routeId,
                        transferBooking: false,
                        transferZipcodes: false,
                      })
                        .then((res) => {
                          toast.show(
                            `Moved ${res.succeeded} job${res.succeeded === 1 ? '' : 's'} to run ${toRun.name ?? toRunId}.`,
                          );
                          runsQuery.refetch();
                          if (singleRunId != null) {
                            queryClient.invalidateQueries({ queryKey: ['rv-run-jobs', singleRunId] });
                          }
                        })
                        .catch((err) => toast.show(`Move failed: ${err.message}`));
                    }}
                  />
                </RvBox>
              </Panel>
            </PanelGroup>
          </Panel>

          <PanelResizeHandle className="w-1" />

          {/* Middle column: RunJobs + JobDetail */}
          <Panel defaultSize={DEFAULT_LAYOUT.rvHorizontal![1]} minSize={15}>
            <PanelGroup direction="vertical" ref={midVRef}>
              <Panel defaultSize={DEFAULT_LAYOUT.rvMidV![0]} minSize={15}>
                <RvBox
                  title={singleRun ? `Run - ${singleRun.name ?? singleRun.id}` : 'Run - (select a run)'}
                  actions={
                    <>
                      {/* Tier-2 item 14: cancelled + multibox toggles.
                          Hidden by default (per master spec) so the
                          grid isn't cluttered with V-status jobs or
                          child boxes; operators opt in when needed. */}
                      <label className="flex items-center gap-1 text-[10px] text-text-muted cursor-pointer" title="Show cancelled (V) jobs">
                        <input
                          type="checkbox"
                          checked={rjShowCancelled}
                          onChange={(e) => setRjShowCancelled(e.target.checked)}
                          className="accent-brand-cyan"
                        />
                        Cancelled
                      </label>
                      <label className="flex items-center gap-1 text-[10px] text-text-muted cursor-pointer" title="Show multibox child rows">
                        <input
                          type="checkbox"
                          checked={rjShowMultibox}
                          onChange={(e) => setRjShowMultibox(e.target.checked)}
                          className="accent-brand-cyan"
                        />
                        Multibox
                      </label>
                      {/* Both print controls are bulk-label flows, which the
                          server refuses for a partner
                          (EnsureBulkLabelFlowSupportedForNpAsync). Hiding them
                          so a partner is not handed two buttons whose only
                          outcome is a failure toast. Same reasoning as the
                          Print menu in RvUtilityActions.
                          See NP-PAY-PART4-TODO.md F7. */}
                      {!user.isNetworkPartner && (
                      <>
                      <button
                        type="button"
                        title="Print labels for run"
                        onClick={() => {
                          if (singleRunId == null) return;
                          const payload = runLabelPayload(1);
                          if (payload.jobIds == null && payload.bulkJobIds == null) { toast.show(NO_LABELS_MESSAGE); return; }
                          openLabelPdf(payload).catch((e) => {
                            const msg = labelFailureText('Print labels failed', (e as Error).message);
                            toast.show(msg, msg.startsWith('No labels') ? undefined : 'error');
                          });
                        }}
                        className="w-6 h-6 flex items-center justify-center rounded hover:bg-black/5 text-text-secondary"
                      >
                        {/* tag icon */}
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                          <path d="M20.59 13.41 13.41 20.59a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z" />
                          <line x1="7" y1="7" x2="7.01" y2="7" />
                        </svg>
                      </button>
                      <button
                        type="button"
                        title="Print run (Sort Mode picker)"
                        onClick={() => {
                          if (singleRunId == null) { toast.show('Select a run first.'); return; }
                          setPrintRunOpen(true);
                        }}
                        className="w-6 h-6 flex items-center justify-center rounded hover:bg-black/5 text-text-secondary"
                      >
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                          <polyline points="6 9 6 2 18 2 18 9" />
                          <path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2" />
                          <rect x="6" y="14" width="12" height="8" />
                        </svg>
                      </button>
                      </>
                      )}
                      <button
                        type="button"
                        title="Refresh"
                        onClick={() => runJobsQuery.refetch()}
                        className="w-6 h-6 flex items-center justify-center rounded hover:bg-black/5 text-text-secondary"
                      >
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                          <polyline points="23 4 23 10 17 10" />
                          <polyline points="1 20 1 14 7 14" />
                          <path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15" />
                        </svg>
                      </button>
                    </>
                  }
                >
                  {singleRun == null && (
                    <div className="p-3 text-xs text-text-muted">Pick a run to see its jobs.</div>
                  )}
                  {singleRun != null && (
                    <table className="w-full text-xs">
                      <thead className="sticky top-0 bg-surface-white border-b border-border">
                        <tr className="text-left text-text-muted">
                          <SortableTh label="Status" k="jobStatus" cur={rjSort} onClick={toggleRjSort} />
                          <SortableTh label="Client" k="clientCode" cur={rjSort} onClick={toggleRjSort} />
                          <SortableTh label="Job #" k="jobNumber" cur={rjSort} onClick={toggleRjSort} />
                          <SortableTh label="D Date" k="bookDate" cur={rjSort} onClick={toggleRjSort} />
                          <SortableTh label="R Time" k="bookTime" cur={rjSort} onClick={toggleRjSort} />
                          <SortableTh label="Address" k="toAddress" cur={rjSort} onClick={toggleRjSort} />
                          <SortableTh label="City" k="toCity" cur={rjSort} onClick={toggleRjSort} />
                          <SortableTh label="Agent/NP" k="agentName" cur={rjSort} onClick={toggleRjSort} />
                          <SortableTh label="Courier" k="courierName" cur={rjSort} onClick={toggleRjSort} />
                          <SortableTh label="Speed" k="speedName" cur={rjSort} onClick={toggleRjSort} />
                        </tr>
                      </thead>
                      <tbody>
                        {runJobs.map((j) => {
                          // Key selection styling on jobId (tucJob.ucjbID),
                          // not bulkJobId - the latter is 0 for every row
                          // on synthetic Route runs so bulkJobId keying
                          // makes every row appear selected at once.
                          const active = selectedJobId === j.jobId;
                          const multiSel = selectedJobIds.includes(j.jobId);
                          // Legacy tenantDate / tenantDateTime filter behaviour:
                          //   NZ -> dd/MM/yyyy + HH:mm (24h)
                          //   US -> MM/dd/yyyy + h:mm AM/PM (12h)
                          // SP already emits dd/MM/yyyy + HH:mm:ss so the
                          // helpers just re-shape the string per tenant.
                          const dDate = tenantDateFromSpString(j.bookDate, user.isUsTenant) || '-';
                          const rTime = tenantTimeFromSpString(j.bookTime, user.isUsTenant) || '-';
                          // Per-row Address / City resolution, matching
                          // legacy showsPickupSideForRow + runBuilder.tpl:
                          //   Inbound   -> always pickup side.
                          //   Outbound  -> always delivery side.
                          //   Combined  -> per-row: LHP shows pickup,
                          //                everything else shows delivery.
                          // Rolls up to: "LHP row shows pickup" (works
                          // uniformly because Inbound is already LHP-only
                          // and Outbound already excludes LHP).
                          const jnUpper = (j.jobNumber ?? '').trim().toUpperCase();
                          const showPickupSide = jnUpper.endsWith('LHP');
                          const rowAddress = showPickupSide ? (j.fromAddress ?? '-') : (j.toAddress ?? '-');
                          const rowCity = showPickupSide
                            ? (j.fromCity ?? j.fromSuburb ?? '-')
                            : (j.toCity ?? j.toSuburb ?? '-');
                          // Missing-GPS warning per legacy runBuilder.tpl:37,40:
                          // legacy renders a `fa fa-exclamation` next to the
                          // address string when the row's relevant lat is
                          // null. LHP rows check pickup lat (fromLat), other
                          // rows check delivery lat (toLat). Operators use
                          // this to spot jobs that will fail routing before
                          // drilling into the Detail panel. Without it the
                          // grid hides a real dispatch signal.
                          const rowLatMissing = showPickupSide
                            ? (j.pickUpLatitude == null)
                            : (j.toLat == null);
                          return (
                            <tr
                              key={j.jobId}
                              draggable={singleRun != null && j.jobId > 0}
                              onDragStart={(e) => {
                                // Audit item 20: batch payload = "drop
                                // this whole selection", so include every
                                // multi-selected id when the dragged row
                                // is part of it; otherwise just this row.
                                // #1004: the transfer-route proc anchors
                                // on tucJob.ucjbID (RVW_stpTransferRouteForFamilies
                                // @JobIDs), so the payload carries jobIds.
                                // It used to carry bulkJobIds, which are 0
                                // on every synthetic route row (Medical)
                                // and a different id space elsewhere.
                                const inSel = selectedJobIds.includes(j.jobId);
                                const jobIds = inSel && selectedJobIds.length > 1
                                  ? selectedJobIds.filter((id) => id > 0 && runJobs.some((row) => row.jobId === id))
                                  : (j.jobId > 0 ? [j.jobId] : []);
                                if (jobIds.length === 0) {
                                  e.preventDefault();
                                  return;
                                }
                                e.dataTransfer.setData(
                                  'application/rv-run-jobs',
                                  JSON.stringify({ fromRunId: singleRunId ?? 0, jobIds }),
                                );
                                e.dataTransfer.effectAllowed = 'move';
                                // Legacy homeView.html #draggingItems
                                // floating pill: build a small "N Jobs"
                                // element off-screen and use it as the
                                // drag image so the operator sees what
                                // they're moving instead of a row ghost.
                                try {
                                  const pill = document.createElement('div');
                                  pill.textContent = `${jobIds.length} Job${jobIds.length === 1 ? '' : 's'}`;
                                  pill.style.position = 'absolute';
                                  pill.style.top = '-1000px';
                                  pill.style.left = '-1000px';
                                  pill.style.padding = '4px 8px';
                                  pill.style.background = '#0891b2';
                                  pill.style.color = '#fff';
                                  pill.style.borderRadius = '4px';
                                  pill.style.fontSize = '12px';
                                  pill.style.fontWeight = '600';
                                  document.body.appendChild(pill);
                                  e.dataTransfer.setDragImage(pill, 0, 0);
                                  // Clean the transient element after
                                  // the browser has snapshotted it.
                                  window.setTimeout(() => {
                                    if (pill.parentNode) pill.parentNode.removeChild(pill);
                                  }, 0);
                                } catch { /* setDragImage unsupported - ignore */ }
                              }}
                              onClick={(e) => onSelectJob(j.jobId, { ctrl: e.ctrlKey || e.metaKey })}
                              onContextMenu={(e) => onJobContextMenu(e, j.jobId)}
                              className={`cursor-pointer border-b border-border/50 ${j.isRouteMaster ? 'opacity-60 italic ' : ''}${
                                active
                                  ? 'bg-brand-cyan/30'
                                  : multiSel
                                    ? 'bg-brand-cyan/10'
                                    : 'hover:bg-surface-cream/60'
                              }`}
                            >
                              <td className="px-2 py-1">
                                <span className={`inline-block px-1.5 py-0.5 rounded text-[10px] font-medium ${jobStatusClass(j.jobStatus)}`}>
                                  {j.jobStatus ?? '-'}
                                </span>
                              </td>
                              <td className="px-2 py-1">{j.clientCode ?? '-'}</td>
                              <td className="px-2 py-1 font-mono">
                                {j.jobNumber ?? '-'}
                                {j.isRouteMaster && (
                                  <span
                                    className="ml-1 inline-block bg-gray-200 text-gray-700 text-[10px] px-1 rounded not-italic"
                                    title="Route pay job: not a delivery, never sent to the driver's phone"
                                  >
                                    Route pay
                                  </span>
                                )}
                              </td>
                              <td className="px-2 py-1">{dDate}</td>
                              <td className="px-2 py-1">{rTime}</td>
                              <td className="px-2 py-1 truncate max-w-[12rem]" title={rowLatMissing ? `${rowAddress} (GPS missing)` : rowAddress}>
                                {rowAddress}
                                {rowLatMissing && (
                                  <span
                                    className="ml-1 inline-flex items-center justify-center w-4 h-4 rounded-full bg-orange-100 text-orange-700 text-[10px] font-bold align-middle"
                                    title="GPS missing - job will fail routing"
                                    aria-label="GPS missing"
                                  >
                                    !
                                  </span>
                                )}
                              </td>
                              <td className="px-2 py-1 truncate max-w-[8rem]">{rowCity}</td>
                              <td className="px-2 py-1">
                                {j.agentName || '-'}
                                {j.isNpAgent && (
                                  <span className="ml-1 inline-block bg-brand-orange text-white text-[10px] px-1 rounded">NP</span>
                                )}
                              </td>
                              <td className="px-2 py-1">
                                {j.courierName?.trim()
                                  ? (j.courierCode ? `${j.courierName}:${j.courierCode}` : j.courierName)
                                  : '-'}
                              </td>
                              <td className="px-2 py-1">{j.speedName ?? j.speed ?? '-'}</td>
                            </tr>
                          );
                        })}
                        {runJobsQuery.isLoading && (
                          <tr><td colSpan={10} className="px-3 py-4 text-center text-text-muted">Loading...</td></tr>
                        )}
                      </tbody>
                    </table>
                  )}
                </RvBox>
              </Panel>
              <PanelResizeHandle className="h-1" />
              <Panel defaultSize={DEFAULT_LAYOUT.rvMidV![1]} minSize={15}>
                <RvJobDetail
                  bulkJobId={siblingOverride?.bulkJobId ?? selectedRowBulkJobId}
                  selectedCourier={selectedCourier}
                  initialJob={siblingOverride?.job ?? selectedRow}
                  onPickSibling={(sib) => {
                    // #1134: a tab only changes what this panel shows
                    // (legacy homeControl.js:368-385 selectRelatedJob).
                    // Render the sibling payload and leave the grid
                    // selection alone; the parent is never a run row, so
                    // looking it up in runJobs emptied the panel. The tab
                    // of the selected row goes back to that row.
                    if (pickSiblingAction(sib, selectedRow?.jobId ?? null) === 'row') {
                      setSiblingOverride(null);
                    } else {
                      setSiblingOverride(sib);
                    }
                  }}
                  onPrint={doPrintJobReport}
                  onSend={(j) => {
                    // POD email: proxies to legacy /Home/SendPOD via the
                    // same env-gated proxy the labels use. Prompt for the
                    // destination address; default to trackingEmail /
                    // deliverToPhone contact email if the job carries one.
                    const suggested = j.trackingEmail || j.proofOfDeliveryEmail || '';
                    const to = window.prompt('Send POD to email:', suggested);
                    if (!to) return;
                    routeViewerService.sendPodEmail(j.bulkJobId, to.trim())
                      .then(() => toast.show(`POD emailed to ${to}.`))
                      .catch((err) => toast.show(`SendPOD failed: ${err.message}`));
                  }}
                  onTransferRoute={(j) => {
                    // Legacy homeControl.js:246-262 openTransferRouteForCurrentJob:
                    // open the dialog for the job the panel shows (parent
                    // tab included); RVW_stpTransferRouteForFamilies moves
                    // a root's whole family, a leg on its own.
                    if (!(j.jobId > 0)) { toast.show('No job selected.'); return; }
                    setDetailTransferJob(j);
                  }}
                  onJumpToClientIntel={() => {
                    clientIntelRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
                  }}
                />
              </Panel>
            </PanelGroup>
          </Panel>

          <PanelResizeHandle className="w-1" />

          {/* Slim column: Pre Assigned / Returns / Exceptions.
              Tier-3 item 16: admin-only. NP operators only see their own
              work in the main Run List; the operational slim column is
              reserved for internal admin who dispatch across all runs. */}
          {!user.isNetworkPartner && (
            <>
              <Panel defaultSize={DEFAULT_LAYOUT.rvHorizontal![2]} minSize={10}>
                <PanelGroup direction="vertical" ref={slimVRef}>
                  <Panel defaultSize={DEFAULT_LAYOUT.rvSlimV![0]} minSize={10}>
                    <RvRunListLite
                      variant="preAssigned"
                      runs={runsQuery.data ?? []}
                      selectedIds={selectedRunKeys}
                      onSelect={onSelectRunFromTable('preAssigned')}
                      onContextMenu={onContextMenu}
                      runColorMap={runColorMap}
                      onVisibleRunsChange={(ids) => { preAssignedVisibleRef.current = ids; }}
                    />
                  </Panel>
                  <PanelResizeHandle className="h-1" />
                  <Panel defaultSize={DEFAULT_LAYOUT.rvSlimV![1]} minSize={10}>
                    <RvRunListLite
                      variant="returns"
                      runs={runsQuery.data ?? []}
                      selectedIds={selectedRunKeys}
                      onSelect={onSelectRunFromTable('returns')}
                      onContextMenu={onContextMenu}
                      runColorMap={runColorMap}
                      onVisibleRunsChange={(ids) => { returnsVisibleRef.current = ids; }}
                    />
                  </Panel>
                  <PanelResizeHandle className="h-1" />
                  <Panel defaultSize={DEFAULT_LAYOUT.rvSlimV![2]} minSize={10}>
                    <RvRunListLite
                      variant="exceptions"
                      runs={runsQuery.data ?? []}
                      selectedIds={selectedRunKeys}
                      onSelect={onSelectRunFromTable('exceptions')}
                      onContextMenu={onContextMenu}
                      runColorMap={runColorMap}
                      onVisibleRunsChange={(ids) => { exceptionsVisibleRef.current = ids; }}
                    />
                  </Panel>
                </PanelGroup>
              </Panel>

              <PanelResizeHandle className="w-1" />
            </>
          )}

          {/* Right column: Map + Scan Detail */}
          <Panel defaultSize={DEFAULT_LAYOUT.rvHorizontal![3]} minSize={15}>
            <PanelGroup direction="vertical" ref={rightVRef}>
              <Panel defaultSize={DEFAULT_LAYOUT.rvRightV![0]} minSize={20}>
                <RvMapBox
                  runDate={filters.runDate}
                  runJobs={runJobs}
                  selectedJobId={selectedRowBulkJobId}
                  viewMode={viewMode}
                  runColorMap={runColorMap}
                  primaryRunKey={singleRunKey ?? undefined}
                  extraRunJobs={extraRunJobs}
                  originLat={singleRun?.originLatitude ?? null}
                  originLng={singleRun?.originLongitude ?? null}
                  runCourierId={singleRun?.courierId ?? null}
                />
              </Panel>
              <PanelResizeHandle className="h-1" />
              <Panel defaultSize={12} minSize={8}>
                <RvCouriersBox
                  runDate={filters.runDate}
                  availableOnly={filters.availableCouriersOnly}
                  onPick={(c) => {
                    // Two effects per legacy: narrow Run List by
                    // courierId AND swap the JobDetail pane for the
                    // Google Maps embed centred on this courier.
                    onFiltersChange({ ...filters, courierId: c.courierId });
                    setSelectedCourier({ code: c.code, name: c.name });
                  }}
                />
              </Panel>
              <PanelResizeHandle className="h-1" />
              <Panel defaultSize={12} minSize={8}>
                <div ref={clientIntelRef} className="h-full">
                  <RvClientIntelBox mobile={selectedJobDetail?.deliverToPhone ?? selectedJobDetail?.phone ?? null} />
                </div>
              </Panel>
              <PanelResizeHandle className="h-1" />
              <Panel defaultSize={DEFAULT_LAYOUT.rvRightV![1]} minSize={15}>
                {/* #1134 R4: scans follow the job the Detail panel shows.
                    Rows / tabs with no tblBulkJob row (every *LHP leg)
                    are looked up by job number + run date, as legacy
                    loadScanDetailForJob does (homeControl.js:293) and
                    Linehaul.tsx does for its legs. A job that has a bulk
                    row (parent, DEL) is looked up by bulkJobId, so NP /
                    branch scope is checked on that bulk job and not on
                    the family's base job number. */}
                <RvScanDetailBox
                  selectedJobId={siblingOverride
                    ? (siblingOverride.bulkJobId > 0 ? siblingOverride.bulkJobId : null)
                    : (selectedRowBulkJobId != null && selectedRowBulkJobId > 0 ? selectedRowBulkJobId : null)}
                  jobNumber={siblingOverride ? siblingOverride.jobNumber : selectedRow?.jobNumber ?? null}
                  runDate={filters.runDate}
                />
              </Panel>
            </PanelGroup>
          </Panel>
        </PanelGroup>
      </div>

      {ctxMenu && (
        <RvRunContextMenu
          x={ctxMenu.x}
          y={ctxMenu.y}
          runId={ctxMenu.run.id}
          // #323: every selected row, the right-clicked one first, each
          // scoped by its own identity.
          rows={ctxMenuRows}
          runDate={filters.runDate}
          viewMode={viewMode}
          filters={runJobsFilters}
          // #1001 D4: when the menu is for the run whose jobs are on
          // screen, act on exactly those rows (view mode, cancelled and
          // multibox toggles included). Other runs fetch with the filters.
          // Only once the grid has answered for THIS run and filter set:
          // right-clicking a run selects it, so before its Run Jobs
          // response lands `runJobs` is [] and the menu would report "No
          // jobs" instead of fetching (regression found 2026-11-09).
          visibleJobIds={ctxMenuIsGridRow
            ? runJobs.map((j) => j.jobId).filter((id) => id > 0)
            : undefined}
          visibleJobs={ctxMenuIsGridRow ? runJobs : undefined}
          onClose={() => setCtxMenu(null)}
          onDone={() => {
            runsQuery.refetch();
            // Run actions change the region totals too (same keys as the auto-poll).
            queryClient.invalidateQueries({ queryKey: ['rv-overview', filters.runDate] });
            if (singleRunId != null) {
              queryClient.invalidateQueries({ queryKey: ['rv-run-jobs', singleRunId] });
            }
          }}
        />
      )}

      {printRunOpen && (
        <PrintRunSortModeDialog
          onPick={doPrintRun}
          onCancel={() => setPrintRunOpen(false)}
          submitting={printRunSubmitting}
        />
      )}

      {/* #1002: no visible run = no job grid = no job menu. */}
      {jobCtxMenu && singleRun != null && selectedJobIds.length > 0 && (
        <RvJobContextMenu
          x={jobCtxMenu.x}
          y={jobCtxMenu.y}
          jobs={runJobs.filter((j) => selectedJobIds.includes(j.jobId))}
          runDate={filters.runDate}
          onClose={() => setJobCtxMenu(null)}
          onDone={() => {
            runJobsQuery.refetch();
            runsQuery.refetch();
            // Complete / Mark lost / Missing move the region TODO count; without
            // this the Overview box waited for the 25 s auto-poll.
            queryClient.invalidateQueries({ queryKey: ['rv-overview', filters.runDate] });
          }}
        />
      )}

      {detailTransferJob && (
        <TransferRouteDialog
          runId={singleRunId ?? 0}
          jobs={[{
            jobId: detailTransferJob.jobId,
            jobNumber: detailTransferJob.jobNumber,
            fromAddress: detailTransferJob.fromAddress,
            currentRouteName: detailTransferJob.runName,
          }]}
          onClose={() => setDetailTransferJob(null)}
          onSuccess={(msg) => {
            setDetailTransferJob(null);
            // #1134: the tab payload still has the old route; drop it so the
            // panel goes back to the (refetched) grid row.
            setSiblingOverride(null);
            toast.show(msg, 'success');
            runJobsQuery.refetch();
            runsQuery.refetch();
            queryClient.invalidateQueries({ queryKey: ['rv-overview', filters.runDate] });
          }}
        />
      )}

      {topUpOpen && selectedRowBulkJobId != null && selectedRowBulkJobId > 0 && (
        <TopUpDialog
          jobId={selectedRowBulkJobId}
          onClose={() => setTopUpOpen(false)}
          onBooked={() => { setTopUpOpen(false); toast.show('Top up booked.'); }}
        />
      )}
    </div>
  );
}

// Sortable table header for the middle-pane Run Jobs grid. Click
// cycles asc -> desc for that column; clicking a different column
// resets to asc. Renders a small caret indicating current dir.
function SortableTh({
  label, k, cur, onClick,
}: {
  label: string;
  k: string;
  cur: { key: string; dir: 'asc' | 'desc' };
  onClick: (k: string) => void;
}) {
  const active = cur.key === k;
  return (
    <th
      className="px-2 py-1 cursor-pointer select-none hover:text-text-primary"
      onClick={() => onClick(k)}
    >
      {label}
      {active && <span className="ml-1">{cur.dir === 'asc' ? '▲' : '▼'}</span>}
    </th>
  );
}

// Job-status pill palette. Mirrors legacy udispatch.less `.status.<code>`
// exactly - each per-job status has its own colour and the pill on the
// first column of the Run Jobs table gives operators an at-a-glance
// picture of the run's progress: sky blue = New, green = Delivered,
// blue = Assigned, red = Picked up, purple = Late Delivered, grey =
// Completed / Awaiting / etc. Any status not enumerated here falls
// through to the neutral white pill just like the default legacy CSS.
function jobStatusClass(status: string | null | undefined): string {
  const s = (status ?? '').toUpperCase().trim();
  switch (s) {
    case 'N':   return 'bg-sky-200 text-sky-900';
    case 'D':   return 'bg-green-200 text-green-900';
    case 'A':   return ACCEPTED_STATUS_TINT;
    case 'R':   return 'bg-white text-slate-700 border border-slate-200';
    case 'LP':
    case 'V':   return 'bg-orange-200 text-orange-900';
    case 'P':   return 'bg-red-200 text-red-900';
    case 'LD':  return 'bg-purple-200 text-purple-900';
    case 'C':
    case 'AW':
    case 'UD':
    case 'IT':
    case 'ASC': return 'bg-slate-200 text-slate-800';
    default:    return 'bg-slate-100 text-slate-600';
  }
}
