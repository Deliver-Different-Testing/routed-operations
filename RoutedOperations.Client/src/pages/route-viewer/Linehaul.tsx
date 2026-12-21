import { ChevronRight } from 'lucide-react';
import { LoadingState } from '../../components/common/LoadingState';
import { Icon } from '../../components/common/icon/Icon';
import { useEffect, useMemo, useRef, useState } from 'react';
import { TextInput, Stack, Group, Box, Text, Table } from '@mantine/core';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useAuth } from '../../context/AuthContext';
import { useToast } from '../../context/ToastContext';
import { useAutoPoll } from '../../hooks/useAutoPoll';
import { useRouteViewerLookups } from '../../hooks/queries/useRouteViewerLookups';
import { routeViewerService } from '../../services/routeViewerService';
import { tenantTodayYmd } from '../../lib/tenantDate';
import { RvBox } from '../../components/route-viewer/RvBox';
import { RvJobDetail } from '../../components/route-viewer/RvJobDetail';
import { RvScanDetailBox } from '../../components/route-viewer/RvScanDetailBox';
import { AssignRouteDialog } from '../../components/route-viewer/AssignRouteDialog';
import { MultiSelect } from '../../components/common/MultiSelect';
import { BranchMultiSelect } from '../../components/common/BranchMultiSelect';
import { useBranchFilterOptions } from '../../hooks/useBranchFilterOptions';
import { pruneRegionIdsForBranches } from '../../lib/branchFilter';
import { RowContextMenu, type ContextMenuItem } from '../../components/cockpit/RowContextMenu';
import { nextSortDirection, sortIndicator } from '../../lib/sortLists';
import type { ListSort } from '../../components/cockpit/CockpitState';
import type { BulkJob, SiblingJob } from '../../services/routeViewerService';
import classes from './Linehaul.module.css';
import { NoData } from '../../components/common/no-data';

// Linehaul page (master Section 9). Cross-city trunk-move runs with
// pallet counts, scanned/expected item reconciliation, and a load
// percent bar. Column layout: Run | From | To | Jobs | Scans |
// Pallet | Load | Courier | Agent | Actions.
//
// Row expansion: chevron opens a per-run sub-panel that lazy-loads
// /api/runviewer/jobs/linehaul (depotId + name + runDate) for the
// picked run.
//
// Toolbar: Export Manifest CSV + Print Labels (Mode 6, full day) +
// Download Linehaul Report (full-day CSV). PDF label routes go through
// the label proxy (env RunViewerLabelProxyUrl); missing = clean 501
// with the exact env var name. Linehaul Report hits
// GET /api/runviewer/reports/linehaul (admin-only) and downloads a
// LinehaulReport_yymmdd_HHmmss.csv file.
//
// Per-run action (2026-08-14): each run row carries a "Labels" action
// that fires the Mode 6 label endpoint scoped to that run's toDepotId
// + run name + currently-selected client / speed filters. Mirrors
// legacy linehaulControl.js `getLabels()` behaviour so operators do
// not have to switch to a legacy screen to print a single run.
//
// Filters + sort + search (2026-08-14): Client / Region / Courier /
// Speed multi-select dropdowns + click-to-sort headers on both the
// run list and the expanded per-run jobs table + a debounced Search
// Jobs input that narrows both surfaces by any-column substring
// match. Region / Client / Speed option lists come from
// `useRouteViewerLookups`; Courier list is derived from the loaded
// rows so the dropdown only shows couriers actually on today's
// linehaul (matches legacy behaviour). All filtering is client-side
// against the loaded arrays - no backend round-trip on filter change.

interface RunRow {
  id: number;
  name: string | null;
  masterJobNumber: string | null;
  fromDepot: string | null;
  toDepot: string | null;
  toDepotId: number | null;
  jobs: number;
  scannedItems: number;
  expectedItems: number;
  pallet: string | null;
  percent: number | null;
  class: string | null;
  courierId: number | null;
  courierName: string | null;
  courierCode: string | null;
  agentId: number | null;
  agentName: string | null;
  isNpAgent: boolean;
}

interface JobRow {
  bulkJobId: number;
  /** tucJob id. Legs with no tblBulkJob row have bulkJobId = 0, so this
   *  is the row key, the selection key and the id sent to assign. */
  jobId: number;
  jobNumber: string | null;
  clientCode: string | null;
  toAddress: string | null;
  pallet: string | null;
  /** BulkJobDto.Qty, mapped from the proc's Items column. The DTO has no
   *  `items` property, so reading `items` left the column blank. */
  qty: number | null;
  pickedUp: string | null;
  /** JSON string emitted by RVW_stpLinehaulJobs (2026-07-01). Parsed
   *  once per row by `parseScanHistory` and rendered as chips in the
   *  Scanned column. Empty JSON array (`[]`) when no scans exist. */
  scanHistory: string | null;
}

/** One entry in the scanHistory JSON array. Emitted by the SP's
 *  OUTER APPLY (see 20260701120300_RVWRoutedShipmentDetailAndMasterJob.sql).
 *  `ScanType` is the pre-mapped label ("Sort" / "Run" / "InvalidRun" etc);
 *  raw ScanType ints from tblBulkScan are already resolved server-side. */
interface ScanHistoryEntry {
  ScanDateTime: string;
  ScanType: string;
  Courier: string;
}

// SP-emitted ScanType labels split by outcome. Any label containing
// "Invalid" or "Exception" / "Override" is treated as short (red);
// the rest are completed (green). "Transit" chips render neutral
// (grey) because a transit scan is a mid-flight event rather than a
// terminal state - matches how the legacy scanned cell distinguished
// in-flight from finished work.
const SCAN_SHORT_MARKERS = ['Invalid', 'Exception', 'Override'];
const SCAN_PENDING_MARKERS = ['Transit'];

export function scanChipTone(scanType: string | null | undefined): 'green' | 'grey' | 'red' {
  if (!scanType) return 'grey';
  for (const m of SCAN_SHORT_MARKERS) if (scanType.includes(m)) return 'red';
  for (const m of SCAN_PENDING_MARKERS) if (scanType.includes(m)) return 'grey';
  return 'green';
}

// Parse the SP-emitted JSON blob into a typed array. Returns `[]` for
// null / empty / malformed values so the render path never sees a
// thrown parse error. Exported for the test file so the chip renderer
// can be exercised without an SP round-trip.
export function parseScanHistory(raw: string | null | undefined): ScanHistoryEntry[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as ScanHistoryEntry[]) : [];
  } catch {
    return [];
  }
}

// Small any-value comparer used by the local generic sorter. Mirrors
// `compareValues` in lib/sortLists.ts but is inlined here so the
// Linehaul row shape (which is neither BulkJob nor Run) can be sorted
// without stuffing its fields into the shared getter switch.
function cmp(a: unknown, b: unknown): number {
  if (a == null && b == null) return 0;
  if (a == null) return -1;
  if (b == null) return 1;
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  return String(a).localeCompare(String(b));
}

function sortBy<T>(rows: T[], sort: ListSort | null, getter: (row: T, field: string) => unknown): T[] {
  if (!sort) return rows;
  const mult = sort.direction === 'asc' ? 1 : -1;
  return [...rows].sort((a, b) => cmp(getter(a, sort.field), getter(b, sort.field)) * mult);
}

// 200ms free-text debounce. Matches the Route Builder cockpit search
// cadence so the two operator surfaces feel identical.
function useDebounced<T>(value: T, delayMs = 200): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setDebounced(value), delayMs);
    return () => clearTimeout(t);
  }, [value, delayMs]);
  return debounced;
}

function runFieldGetter(row: RunRow, field: string): unknown {
  switch (field) {
    case 'name': return row.name ?? '';
    case 'fromDepot': return row.fromDepot ?? '';
    case 'toDepot': return row.toDepot ?? '';
    case 'jobs': return row.jobs;
    case 'scans': return row.scannedItems;
    case 'pallet': return row.pallet ?? '';
    case 'percent': return row.percent ?? 0;
    case 'courier': return row.courierName ?? row.courierCode ?? '';
    case 'agent': return row.agentName ?? '';
    default: return '';
  }
}

function jobFieldGetter(row: JobRow, field: string): unknown {
  switch (field) {
    case 'clientCode': return row.clientCode ?? '';
    case 'jobNumber': return row.jobNumber ?? '';
    case 'toAddress': return row.toAddress ?? '';
    case 'pallet': return row.pallet ?? '';
    case 'items': return row.qty ?? 0;
    case 'pickedUp': return row.pickedUp ?? '';
    default: return '';
  }
}

// Any-column substring match. Case-insensitive. Used by the Search
// Jobs input for both runs and expanded jobs.
function rowMatches(needle: string, values: Array<string | number | null | undefined>): boolean {
  if (!needle) return true;
  const n = needle.toLowerCase();
  for (const v of values) {
    if (v == null) continue;
    if (String(v).toLowerCase().includes(n)) return true;
  }
  return false;
}

// yymmdd_HHmmss stamp used by the Linehaul Report CSV filename.
// Matches legacy linehaulControl.js downloadLinehaulReport which
// composes the same shape via moment("YYMMDD_HHmmss"). Local time
// is fine here: the report is downloaded by the operator on their
// local machine and the stamp is just a uniqueness suffix.
export function linehaulReportStamp(now: Date = new Date()): string {
  const yy = String(now.getFullYear() % 100).padStart(2, '0');
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const dd = String(now.getDate()).padStart(2, '0');
  const hh = String(now.getHours()).padStart(2, '0');
  const mi = String(now.getMinutes()).padStart(2, '0');
  const ss = String(now.getSeconds()).padStart(2, '0');
  return `${yy}${mm}${dd}_${hh}${mi}${ss}`;
}

// Mode 6 linehaul label POST. Shared by the toolbar full-day button
// and the per-run action. Passes bookDate + optional depotId / runName
// / clientIds / speedIds; the backend forwards the payload verbatim to
// the legacy /Home/Labels/LineHaulJobs endpoint via the label proxy.
// On success opens the returned PDF in a new tab (window.open on an
// object URL matches the legacy behaviour + the existing full-day
// button). On failure surfaces the status code via alert() so operators
// can see the specific 4xx/5xx.
async function printLinehaulLabels(payload: {
  bookDate: string;
  depotId?: number | null;
  runName?: string | null;
  clientIds?: string;
  speedIds?: string;
}): Promise<void> {
  const body: Record<string, unknown> = { bookDate: payload.bookDate };
  if (payload.depotId != null) body.depotId = payload.depotId;
  if (payload.runName) body.runName = payload.runName;
  if (payload.clientIds) body.clientIds = payload.clientIds;
  if (payload.speedIds) body.speedIds = payload.speedIds;
  const res = await fetch('/api/runviewer/labels/linehaul-jobs', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
    credentials: 'same-origin',
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    alert(`Print labels failed: ${res.status}`);
    return;
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  window.open(url, '_blank');
}

// Discriminated ctx menu target. A run right-click carries the run id
// only; a job right-click carries the parent run id (so the dialog can
// scope the assign to the correct run) + the bulkJobId as anchor. The
// AssignRouteDialog uses `anchorJobId` for its NP scope guard on the
// agent search endpoint.
type LinehaulCtxTarget =
  | { kind: 'run'; runId: number; runName: string | null; toDepotId: number | null }
  | { kind: 'job'; runId: number; bulkJobId: number; jobId: number; jobNumber: string | null };

/** What the right-hand panes show. bulkJobId > 0 fetches the full row;
 *  otherwise (master job or LH leg with no tblBulkJob row) the row we
 *  already hold is rendered directly and Scan Detail searches by job
 *  number. */
export interface LinehaulPick {
  jobId: number;
  bulkJobId: number;
  jobNumber: string | null;
  job: BulkJob | null;
}

/** Turn a picked row into the pane state: real bulk rows go through
 *  focusedJobId (fetched), everything else through the snapshot. */
export function pickToPaneState(pick: LinehaulPick): { focusedJobId: number | null; override: SiblingJob | null } {
  if (pick.bulkJobId > 0) return { focusedJobId: pick.bulkJobId, override: null };
  return {
    focusedJobId: null,
    override: {
      jobId: pick.jobId,
      bulkJobId: 0,
      jobNumber: pick.jobNumber,
      jobStatus: pick.job?.jobStatus ?? null,
      tabLabel: pick.jobNumber ?? '',
      job: pick.job,
    },
  };
}

interface LinehaulCtxState {
  x: number;
  y: number;
  target: LinehaulCtxTarget;
}

// Ctx menu title + items for both run rows and job rows. NP users see
// "Assign Courier" only (matches legacy linehaulControl.js runListMenu +
// jobListMenu). Admins see both "Assign Route" (opens the dialog with
// default bucket = courier + admin can flip to agent/np tabs) and a
// dedicated "Assign Courier" shortcut. Both open the same dialog since
// AssignRouteDialog is the unified 3-way picker; the second entry is
// kept for label parity with the legacy right-click menu wording.
// Exported for the test file so the items can be exercised without a
// full render cycle.
export function linehaulCtxMenuItems(
  target: LinehaulCtxTarget,
  isNetworkPartner: boolean,
  openAssign: (target: LinehaulCtxTarget) => void,
): { title: string; items: ContextMenuItem[] } {
  const title = target.kind === 'run'
    ? `Run ${target.runName ?? `#${target.runId}`}`
    : `Job ${target.jobNumber ?? `#${target.jobId}`}`;
  const items: ContextMenuItem[] = isNetworkPartner
    ? [
        { label: 'Assign Courier', onClick: () => openAssign(target) },
      ]
    : [
        { label: 'Assign Route', onClick: () => openAssign(target) },
        { label: 'Assign Courier', onClick: () => openAssign(target) },
      ];
  return { title, items };
}

export default function Linehaul() {
  const user = useAuth();
  const toast = useToast();
  const initialDate = tenantTodayYmd({ isUsTenant: user.isUsTenant, timeZone: user.timeZone });
  const [runDate, setRunDate] = useState(initialDate);
  const [expandedIds, setExpandedIds] = useState<number[]>([]);
  // Run whose master (or first job) should be selected as soon as its
  // rows load, so Job Detail + Scan Detail fill in on expand.
  const [autoSelectRunId, setAutoSelectRunId] = useState<number | null>(null);
  // Decide expand vs collapse first, then call each setter on its own, so no
  // setter runs inside another's updater (StrictMode calls updaters twice).
  const toggleExpanded = (id: number) => {
    if (expandedIds.includes(id)) {
      setExpandedIds((prev) => prev.filter((v) => v !== id));
      return;
    }
    setExpandedIds((prev) => (prev.includes(id) ? prev : [...prev, id]));
    setAutoSelectRunId(id);
  };

  // Right-click ctx menu state. Lifted to the top-level page (rather
  // than local to LinehaulRow) so the resulting AssignRouteDialog sits
  // above the tables and is not clipped by the expanded-row cell.
  // Mirrors CustomerServices.tsx event menu wiring pattern.
  const [ctx, setCtx] = useState<LinehaulCtxState | null>(null);
  const [assignTarget, setAssignTarget] = useState<LinehaulCtxTarget | null>(null);
  const openContextMenu = (target: LinehaulCtxTarget, x: number, y: number) =>
    setCtx({ x, y, target });
  // Focused job for the right-side JobDetail + ScanList panes. Legacy
  // `linehaul/tpls/jobDetail.tpl` + `scanList.tpl` show these when the
  // operator clicks a job in the expanded sub-panel of a run.
  const [focusedJobId, setFocusedJobId] = useState<number | null>(null);
  // Sibling-tab override for LH legs (LHP / LH1..LHn / DEL). Mirrors the
  // Home cockpit RunViewer pattern: intermediate LH legs have no
  // tblBulkJob row (bulkJobId=0) so they can only render via the
  // sibling payload snapshot. When the operator clicks a sibling tab
  // in RvJobDetail we route through this override rather than through
  // focusedJobId, because focusedJobId is a bulkJobId (unique per
  // tblBulkJob) and can't disambiguate three LH legs that all share
  // bulkJobId=0. Cleared whenever the operator picks a fresh job from
  // the expanded run panel.
  //
  // Cross-run limitation: the linehaul jobs SP is scoped per (depot,
  // run name, date), so sibling jobs belonging to a different run are
  // NOT already in cache. That's fine here because RvJobDetail either
  // renders the sibling.job snapshot directly (LH legs) or falls back
  // to fetching by bulkJobId. Either way we do NOT try to switch the
  // expanded run row when picking a sibling on a different run - the
  // Linehaul page's left-hand run list stays as-is; only the right
  // detail pane swaps to the sibling's data.
  const [siblingOverride, setSiblingOverride] = useState<SiblingJob | null>(null);
  // tucJob id of the highlighted row (master or leg).
  const [selectedJobId, setSelectedJobId] = useState<number | null>(null);
  const onSelectJob = (pick: LinehaulPick) => {
    const next = pickToPaneState(pick);
    setFocusedJobId(next.focusedJobId);
    setSiblingOverride(next.override);
    setSelectedJobId(pick.jobId);
  };

  // Filter state. All four are multi-select and applied client-side
  // against loaded rows. Values are string ids to match MultiSelect's
  // contract; Client / Region / Speed ids convert to number for the
  // set-based row match.
  const [clientIds, setClientIds] = useState<string[]>([]);
  const [regionIds, setRegionIds] = useState<string[]>([]);
  const [courierIds, setCourierIds] = useState<string[]>([]);
  const [speedIds, setSpeedIds] = useState<string[]>([]);
  // M3 Branch filter (decision Q6). Server-side like Region; the ids sent
  // are [] while the control is hidden (switch off, < 2 branches, partner).
  const [pickedBranchIds, setPickedBranchIds] = useState<number[]>([]);
  const [searchText, setSearchText] = useState('');
  const debouncedSearch = useDebounced(searchText, 200);

  // Sort state. Run list + expanded per-run jobs table each carry
  // their own sort so the two surfaces are independent (matches the
  // legacy `sort.runList` / `sort.jobList` split).
  const [runSort, setRunSort] = useState<ListSort | null>(null);
  const [jobSort, setJobSort] = useState<ListSort | null>(null);

  const branchOptions = useBranchFilterOptions(!user.isNetworkPartner);
  const branchIds = branchOptions.effective(pickedBranchIds);
  const branchKey = branchIds.join(',');

  // Region list narrows to the picked branches (NULL-branch depots always listed).
  const { clients, regions, speeds, regionsReady } = useRouteViewerLookups(runDate, true, branchIds);
  // Once the Region list is in for a new Branch selection, drop picked regions it no longer lists.
  const prunedForRef = useRef<string | null>(null);
  useEffect(() => {
    if (!regionsReady || prunedForRef.current === branchKey) return;
    prunedForRef.current = branchKey;
    setRegionIds((cur) => pruneRegionIdsForBranches(cur, regions, branchIds));
  }, [regionsReady, branchKey, regions, branchIds]);

  // Region + Speed narrow at the SP layer: getLinehaulRuns forwards
  // regionIds + speedIds to RVW_stpLineHaulRuns via LinehaulRunListRequest,
  // so a filter change triggers a refetch with the tightened WHERE clause.
  // Client-side courier + search narrowing still layers on top of the
  // server response.
  const runsQ = useQuery({
    queryKey: ['lh-runs', runDate, regionIds, speedIds, branchKey],
    queryFn: () => routeViewerService.getLinehaulRuns(
      runDate,
      undefined,
      undefined,
      regionIds.length ? regionIds.map(Number) : undefined,
      speedIds.length ? speedIds.map(Number) : undefined,
      branchIds.length ? branchIds : undefined,
    ),
    // Wait for the Branch answer so a saved / picked branch does not cost a first unfiltered fetch.
    // A network partner never asks for branches, so their list fetches straight away.
    enabled: !!runDate && (branchOptions.isSettled || !!user.isNetworkPartner),
    staleTime: 5_000,
  });

  // Region roll-up (admin-only per legacy). Adds a Pallet column
  // absent from the Home overview - drives operator overview of load
  // balance across origin regions.
  const overviewQ = useQuery({
    queryKey: ['lh-overview', runDate, branchKey],
    queryFn: () => routeViewerService.getLinehaulOverview(runDate, undefined, undefined, branchIds.length ? branchIds : undefined),
    enabled: !user.isNetworkPartner && !!runDate,
    staleTime: 15_000,
  });

  useAutoPoll(() => runsQ.refetch(), 25, true);

  const rows = (runsQ.data ?? []) as RunRow[];

  // Courier option list derived from loaded rows. Legacy behaviour:
  // dropdown only shows couriers actually assigned to today's linehaul,
  // not the full active-courier list. De-dupe by courierId.
  const courierOptions = useMemo(() => {
    const seen = new Map<number, string>();
    for (const r of rows) {
      if (r.courierId == null) continue;
      const label = r.courierName ?? r.courierCode ?? String(r.courierId);
      if (!seen.has(r.courierId)) seen.set(r.courierId, label);
    }
    return Array.from(seen.entries())
      .map(([id, label]) => ({ value: String(id), label }))
      .sort((a, b) => a.label.localeCompare(b.label));
  }, [rows]);

  // Client-side courier + search narrowing on the already-region+speed
  // filtered server response. Region+Speed are handled at the SP layer via
  // the runsQ queryKey above so a fresh selection triggers a refetch with
  // the tightened WHERE clause. Courier stays client-side because the
  // courier dropdown is derived from the currently loaded rows (not a
  // server-side lookup) so filtering at that layer keeps the options list
  // in sync with the visible rows.
  const filteredRuns = useMemo(() => {
    const courierSet = new Set(courierIds.map(Number));
    return rows.filter((r) => {
      if (courierSet.size && (r.courierId == null || !courierSet.has(r.courierId))) return false;
      if (!rowMatches(debouncedSearch, [
        r.name, r.masterJobNumber, r.fromDepot, r.toDepot,
        r.pallet, r.courierName, r.courierCode, r.agentName,
      ])) return false;
      return true;
    });
  }, [rows, courierIds, debouncedSearch]);

  const sortedRuns = useMemo(
    () => sortBy(filteredRuns, runSort, runFieldGetter),
    [filteredRuns, runSort],
  );

  const totals = useMemo(() => {
    let jobs = 0;
    let scanned = 0;
    let expected = 0;
    for (const r of filteredRuns) {
      jobs += r.jobs;
      scanned += r.scannedItems;
      expected += r.expectedItems;
    }
    return { jobs, scanned, expected };
  }, [filteredRuns]);

  const onRunHeader = (field: string) => () => setRunSort((prev) => nextSortDirection(prev, field));
  const onJobHeader = (field: string) => () => setJobSort((prev) => nextSortDirection(prev, field));

  // Client-side filter set for the expanded job rows. Client ids match
  // via clientCode (the loaded lookup labels are the client codes for
  // this SP - matches legacy behaviour). Speed lookup exists but
  // linehaul jobs DTO has no speed field, so speedIds narrows nothing
  // on the jobs table today.
  const selectedClientLabels = useMemo(() => {
    const set = new Set(
      clientIds
        .map((id) => clients.find((c) => String(c.id) === id)?.label)
        .filter((l): l is string => !!l)
        .map((l) => l.toLowerCase()),
    );
    return set;
  }, [clientIds, clients]);

  return (
    <Stack gap={0} h="100%" className={classes.c1}>
      <Group gap={8} px="sm" py={6} className={classes.c2}>
        <TextInput
          type="date"
          size="xs"
          label="Date"
          value={runDate}
          onChange={(e) => setRunDate(e.target.value)}
          styles={{ root: { display: 'flex', alignItems: 'center', gap: 4 }, label: { color: 'var(--mantine-color-dimmed)' } }}
        />

        {!user.isNetworkPartner && (
          <MultiSelect
            label="Clients"
            options={clients.map((c) => ({ value: String(c.id), label: c.label ?? '(unnamed)' }))}
            selected={clientIds}
            onChange={setClientIds}
          />
        )}
        <BranchMultiSelect
          enabled={branchOptions.visible}
          options={branchOptions.options}
          selected={branchOptions.selected(pickedBranchIds)}
          onChange={setPickedBranchIds}
        />
        <MultiSelect
          label="Regions"
          options={regions.map((r) => ({ value: String(r.id), label: r.label }))}
          selected={regionIds}
          onChange={setRegionIds}
        />
        <MultiSelect
          label="Couriers"
          options={courierOptions}
          selected={courierIds}
          onChange={setCourierIds}
        />
        <MultiSelect
          label="Speeds"
          options={speeds.map((s) => ({ value: String(s.id), label: s.label }))}
          selected={speedIds}
          onChange={setSpeedIds}
        />

        <TextInput
          size="xs"
          value={searchText}
          onChange={(e) => setSearchText(e.target.value)}
          placeholder="Search jobs..."
          aria-label="Search jobs"
          w={160}
        />

        {/* Three whole-day exports, all tenant-wide and all now refused
            server-side for a network partner: linehaul-manifest and the
            Mode 6 labels gained EnsureBulkLabelFlowSupportedForNpAsync,
            and /reports/linehaul was already admin-only. This page
            already hides the Clients multiselect (:466) and the Region
            Overview (:569) from partners; the exports sat outside both
            conditionals. See NP-PAY-PART4-TODO.md T9. */}
        {!user.isNetworkPartner && (
        <>
        <button
          type="button"
          onClick={() => {
            // Manifest CSV covers the whole day. Wraps
            // /api/runviewer/labels/linehaul-manifest (proxies to legacy
            // /Home/Labels/LineHaulManifest which owns the report).
            const params = new URLSearchParams({ bookDate: runDate });
            window.open(`/api/runviewer/labels/linehaul-manifest?${params}`, '_blank');
          }}
          className={classes.c3}
        >
          Export manifest CSV
        </button>
        <button
          type="button"
          onClick={async () => {
            // Full-day Linehaul Report CSV. Hits
            // /api/runviewer/reports/linehaul (admin-only) with the
            // current date. Blob-downloads as
            // LinehaulReport_yymmdd_HHmmss.csv per legacy convention.
            const params = new URLSearchParams({ runDate });
            const res = await fetch(`/api/runviewer/reports/linehaul?${params}`, {
              method: 'GET',
              credentials: 'same-origin',
            });
            if (!res.ok) {
              alert(`Linehaul report failed: ${res.status}`);
              return;
            }
            const blob = await res.blob();
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = `LinehaulReport_${linehaulReportStamp()}.csv`;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            URL.revokeObjectURL(url);
          }}
          className={classes.c3}
        >
          Download Linehaul Report
        </button>
        <button
          type="button"
          onClick={() => {
            // Mode 6 linehaul labels PDF for the whole day. Backend
            // routes through the label proxy (env RunViewerLabelProxyUrl).
            void printLinehaulLabels({
              bookDate: runDate,
              clientIds: clientIds.join(',') || undefined,
              speedIds: speedIds.join(',') || undefined,
            });
          }}
          className={classes.c4}
        >
          Print labels (Mode 6)
        </button>
        </>
        )}
        <Box ml="auto" fz="xs" className={classes.c5}>
          {runsQ.isLoading
            ? 'Loading...'
            : `${sortedRuns.length} runs, ${totals.jobs} jobs, ${totals.scanned}/${totals.expected} scanned`}
        </Box>
      </Group>

      <Group gap={6} p={6} align="stretch" wrap="nowrap" flex={1} mih={0} className={classes.c1}>
      <Stack gap={6} miw={0} className={classes.c6}>
        {!user.isNetworkPartner && (
          <Box h={160} className={classes.c7}>
          <RvBox title="Linehaul Region Overview">
            <Table className={classes.c8}>
              <Table.Thead className={classes.c9}>
                <Table.Tr className={classes.c10}>
                  <Table.Th className={classes.c11}>Region</Table.Th>
                  <Table.Th className={classes.c11}>Total</Table.Th>
                  <Table.Th className={classes.c11}>Sort Scan</Table.Th>
                  <Table.Th className={classes.c11}>Run Scan</Table.Th>
                  <Table.Th className={classes.c11}>Picked Up</Table.Th>
                  <Table.Th className={classes.c11}>Pallet</Table.Th>
                  <Table.Th className={classes.c12}>Todo</Table.Th>
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {(overviewQ.data ?? []).map((r) => {
                  const bar = r.class === 'green' ? classes.k1
                    : r.class === 'orange' ? classes.k2
                    : r.class === 'red' ? classes.k3
                    : classes.k4;
                  const pct = Math.max(0, Math.min(100, Number(r.percent) || 0));
                  return (
                    <Table.Tr key={r.regionId} className={classes.c13}>
                      <Table.Td className={classes.c14}>
                        <div
                          className={`${classes.c15} ${bar} ${classes.c16}`}
                          style={{ width: `${pct}%` }}
                        />
                        {r.region ?? '-'}
                      </Table.Td>
                      <Table.Td className={classes.c11}>{r.total}</Table.Td>
                      <Table.Td className={classes.c11}>{r.sortScan}</Table.Td>
                      <Table.Td className={classes.c11}>{r.runScan}</Table.Td>
                      <Table.Td className={classes.c11}>{r.pickedUp}</Table.Td>
                      <Table.Td className={classes.c11}>{r.pallet ?? '-'}</Table.Td>
                      <Table.Td className={classes.c17}>{r.toDo}</Table.Td>
                    </Table.Tr>
                  );
                })}
                {(overviewQ.data ?? []).length === 0 && !overviewQ.isLoading && (
                  <Table.Tr>
                    <Table.Td className={classes.c18} colSpan={7}>
                      No linehaul regions with jobs for this date.
                    </Table.Td>
                  </Table.Tr>
                )}
              </Table.Tbody>
            </Table>
          </RvBox>
          </Box>
        )}
        <Box flex={1} mih={0} className={classes.c19}>
        <RvBox title="Linehaul Runs">
          <Table className={classes.c8}>
            <Table.Thead className={classes.c9}>
              <Table.Tr className={classes.c20}>
                <Table.Th className={classes.c21}></Table.Th>
                <SortableTh label="Run" field="name" sort={runSort} onClick={onRunHeader('name')} />
                <SortableTh label="From" field="fromDepot" sort={runSort} onClick={onRunHeader('fromDepot')} />
                <SortableTh label="To" field="toDepot" sort={runSort} onClick={onRunHeader('toDepot')} />
                <SortableTh label="Jobs" field="jobs" sort={runSort} onClick={onRunHeader('jobs')} align="center" />
                <SortableTh label="Scans" field="scans" sort={runSort} onClick={onRunHeader('scans')} align="center" />
                <SortableTh label="Pallet" field="pallet" sort={runSort} onClick={onRunHeader('pallet')} />
                <SortableTh label="Load" field="percent" sort={runSort} onClick={onRunHeader('percent')} width="w-24" />
                <SortableTh label="Courier" field="courier" sort={runSort} onClick={onRunHeader('courier')} />
                <SortableTh label="Agent" field="agent" sort={runSort} onClick={onRunHeader('agent')} />
                <Table.Th className={classes.c22}>Actions</Table.Th>
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {sortedRuns.map((r) => (
                <LinehaulRow
                  key={r.id}
                  row={r}
                  expanded={expandedIds.includes(r.id)}
                  runDate={runDate}
                  jobSort={jobSort}
                  onJobHeader={onJobHeader}
                  searchNeedle={debouncedSearch}
                  clientLabelSet={selectedClientLabels}
                  onToggle={() => toggleExpanded(r.id)}
                  onSelectJob={onSelectJob}
                  selectedJobId={selectedJobId}
                  autoSelect={autoSelectRunId === r.id}
                  onAutoSelected={() => setAutoSelectRunId(null)}
                  clientIds={clientIds}
                  speedIds={speedIds}
                  branchIds={branchIds}
                  onOpenContextMenu={openContextMenu}
                />
              ))}
              {sortedRuns.length === 0 && !runsQ.isLoading && (
                <Table.Tr>
                  <Table.Td className={classes.c23} colSpan={11}>
                    No linehaul runs for this date.
                  </Table.Td>
                </Table.Tr>
              )}
            </Table.Tbody>
          </Table>
        </RvBox>
        </Box>
      </Stack>

        {/* Right column - JobDetail + ScanList when a linehaul job is
            focused. Matches legacy `linehaul/tpls/jobDetail.tpl` +
            `scanList.tpl` right-pane layout. Focused job comes from the
            expanded run row's sub-panel below.
            Sibling override: when the operator clicks a sibling tab
            (LHP / LH1..LHn / DEL) inside the JobDetail strip, we route
            the pane through siblingOverride so LH legs (which have no
            tblBulkJob row and share bulkJobId=0) can still render via
            the sibling.job snapshot. Real-tblBulkJob siblings fall
            back to the focusedJobId path so future refetches work. */}
        <Stack gap={6} miw={0} className={classes.c24}>
          <Box flex={1} mih={0} className={classes.c25}>
            <RvJobDetail
              bulkJobId={siblingOverride?.bulkJobId ?? focusedJobId}
              initialJob={siblingOverride?.job ?? null}
              onPickSibling={(sib) => {
                // Real tblBulkJob row + snapshot: keep focusedJobId in
                // sync so ScanList (which is keyed on bulkJobId) also
                // switches, and clear the override. LH legs
                // (bulkJobId=0) can only render via the snapshot
                // override.
                if (sib.bulkJobId > 0 && sib.job) {
                  setFocusedJobId(sib.bulkJobId);
                  setSiblingOverride(null);
                } else {
                  setSiblingOverride(sib);
                }
                setSelectedJobId(sib.jobId);
              }}
            />
          </Box>
          <Box h={256} className={classes.c19}>
            <RvScanDetailBox
              selectedJobId={siblingOverride ? null : focusedJobId}
              jobNumber={siblingOverride?.jobNumber ?? null}
              runDate={runDate}
            />
          </Box>
        </Stack>
      </Group>

      {/* Right-click ctx menu shared by run rows + expanded job rows.
          Opens AssignRouteDialog scoped to the picked run (and job when
          the operator right-clicked a job row). Mirrors the legacy
          linehaulControl.js runListMenu + jobListMenu wiring - both
          collapse to "Assign Courier" only for NP users. */}
      <RowContextMenu
        clientX={ctx?.x ?? null}
        clientY={ctx?.y ?? null}
        title={ctx ? linehaulCtxMenuItems(ctx.target, user.isNetworkPartner, () => undefined).title : undefined}
        items={ctx ? linehaulCtxMenuItems(
          ctx.target,
          user.isNetworkPartner,
          (t) => setAssignTarget(t),
        ).items : []}
        onClose={() => setCtx(null)}
      />

      {assignTarget && (
        <LinehaulAssignBridge
          target={assignTarget}
          runDate={runDate}
          onClose={() => setAssignTarget(null)}
          onSuccess={(summary, kind) => {
            setAssignTarget(null);
            toast.show(summary, kind ?? 'success');
            // Force the run list + expanded jobs table to pick up the
            // new assignment on the next tick. React Query auto-poll
            // (25s) will refresh eventually, but a manual refetch here
            // makes the operator's assignment visible immediately.
            void runsQ.refetch();
          }}
        />
      )}
    </Stack>
  );
}

// Linehaul does not have an Inbound/Outbound viewMode toggle, so the
// Assign flow only needs the tucJob ids before handing them to the
// dialog. A run sends today's master job first, then every leg: the legs
// stamped with the run id (assignable-jobs) plus the legs the expanded
// panel lists (RVW_stpLinehaulJobs), so nothing the operator can see is
// left behind. A job right-click sends just that job. Errors surface via
// toast + auto-close, matching RvRunContextMenu.
export async function resolveLinehaulAssignIds(
  target: LinehaulCtxTarget,
  runDate: string,
  runName: string | null,
  loadListedJobs: (depotId: number, name: string) => Promise<Array<{ jobId?: number | null }>>,
): Promise<number[]> {
  if (target.kind === 'job') return target.jobId > 0 ? [target.jobId] : [];
  const [assignable, listed] = await Promise.all([
    routeViewerService.getLinehaulAssignableJobIds(target.runId, runDate),
    target.toDepotId != null && runName
      ? loadListedJobs(target.toDepotId, runName)
      : Promise.resolve([]),
  ]);
  const ids = [...assignable, ...listed.map((j) => j.jobId ?? 0)].filter((id) => id > 0);
  return Array.from(new Set(ids));
}

function LinehaulAssignBridge({
  target,
  runDate,
  onClose,
  onSuccess,
}: {
  target: LinehaulCtxTarget;
  runDate: string;
  onClose: () => void;
  onSuccess: (summary: string, kind?: 'warning') => void;
}) {
  const toast = useToast();
  const queryClient = useQueryClient();
  const [jobIds, setJobIds] = useState<number[] | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const runName = target.kind === 'run' ? target.runName : null;
        const ids = await resolveLinehaulAssignIds(target, runDate, runName, (depotId, name) =>
          queryClient.fetchQuery({
            queryKey: ['lh-jobs', depotId, name, runDate],
            queryFn: () => routeViewerService.getLinehaulJobs(depotId, name, runDate),
            staleTime: 15_000,
          }) as Promise<Array<{ jobId?: number | null }>>);
        if (cancelled) return;
        if (ids.length === 0) {
          toast.show('No assignable jobs on this run.', 'error');
          onClose();
          return;
        }
        setJobIds(ids);
      } catch (e) {
        if (cancelled) return;
        toast.show(`Couldn’t load run jobs: ${(e as Error).message}`, 'error');
        onClose();
      }
    })();
    return () => { cancelled = true; };
  }, [target, runDate, toast, onClose, queryClient]);

  if (!jobIds) return null;
  const runLabel = target.kind === 'run'
    ? `Run ${target.runName ?? `#${target.runId}`}`
    : `Job ${target.jobNumber ?? `#${target.jobId}`}`;
  return (
    <AssignRouteDialog
      jobIds={jobIds}
      runLabel={runLabel}
      anchorJobId={target.kind === 'job' ? target.jobId : undefined}
      onClose={onClose}
      onSuccess={onSuccess}
    />
  );
}

// Small header helper. Renders a clickable <Table.Th> with the sort arrow
// pulled from `sortIndicator`. Keeps the JSX in the main table
// readable and consistent across the run + jobs tables.
function SortableTh({
  label, field, sort, onClick, align, width,
}: {
  label: string;
  field: string;
  sort: ListSort | null;
  onClick: () => void;
  align?: 'left' | 'center';
  width?: string;
}) {
  const alignClass = align === 'center' ? classes.k5 : '';
  return (
    <Table.Th
      className={`${classes.c26} ${alignClass} ${width ?? ''}`.trim()}
      onClick={onClick}
      role="columnheader"
      aria-sort={
        sort?.field === field
          ? (sort.direction === 'asc' ? 'ascending' : 'descending')
          : 'none'
      }
    >
      {label}{sortIndicator(sort, field)}
    </Table.Th>
  );
}

function LinehaulRow({
  row, expanded, runDate, jobSort, onJobHeader, searchNeedle, clientLabelSet,
  onToggle, onSelectJob, selectedJobId, autoSelect, onAutoSelected,
  clientIds, speedIds, branchIds, onOpenContextMenu,
}: {
  row: RunRow;
  expanded: boolean;
  runDate: string;
  jobSort: ListSort | null;
  onJobHeader: (field: string) => () => void;
  searchNeedle: string;
  clientLabelSet: Set<string>;
  onToggle: () => void;
  onSelectJob: (pick: LinehaulPick) => void;
  selectedJobId: number | null;
  /** Select the master (or first job) once this run's rows load. */
  autoSelect: boolean;
  onAutoSelected: () => void;
  clientIds: string[];
  speedIds: string[];
  /** M3: Branch filter in effect, for the expanded job grid only. */
  branchIds: number[];
  onOpenContextMenu: (target: LinehaulCtxTarget, x: number, y: number) => void;
}) {
  const bar = row.class === 'green' ? classes.k6
    : row.class === 'orange' ? classes.k7
    : row.class === 'red' ? classes.k8
    : classes.k9;
  const pct = Math.max(0, Math.min(100, Number(row.percent) || 0));

  // Depot-based lookup; SP requires both depotId AND name so if either
  // is missing we skip the fetch and show "no lookup keys" to the
  // operator (rare but real - master-only synthetic rows).
  const canLoad = row.toDepotId != null && !!row.name;
  const jobsQ = useQuery({
    // The run-level Assign dialog keeps the unbranched ['lh-jobs', ...] key
    // and request (decision Q3); only this grid narrows by branch.
    queryKey: ['lh-jobs', row.toDepotId, row.name, runDate, branchIds.join(',')],
    queryFn: () => routeViewerService.getLinehaulJobs(row.toDepotId!, row.name!, runDate, branchIds.length ? branchIds : undefined),
    enabled: expanded && canLoad,
    staleTime: 15_000,
  });
  const jobs = (jobsQ.data ?? []) as JobRow[];

  const filteredJobs = useMemo(() => {
    return jobs.filter((j) => {
      if (clientLabelSet.size) {
        const code = (j.clientCode ?? '').toLowerCase();
        // Label match. The lookup labels for clients are client codes
        // in this SP, so a plain equality set membership suffices.
        if (!clientLabelSet.has(code)) return false;
      }
      if (!rowMatches(searchNeedle, [
        j.jobNumber, j.clientCode, j.toAddress, j.pallet, j.pickedUp,
      ])) return false;
      return true;
    });
  }, [jobs, clientLabelSet, searchNeedle]);

  const sortedJobs = useMemo(
    () => sortBy(filteredJobs, jobSort, jobFieldGetter),
    [filteredJobs, jobSort],
  );

  // Today's job(s) from the run's master booking (e.g. P7206CRT). The
  // legs SP above only lists LH-numbered jobs, so the master is fetched
  // separately and pinned to the top of the panel.
  const masterQ = useQuery({
    queryKey: ['lh-master-jobs', row.id, runDate],
    queryFn: () => routeViewerService.getLinehaulMasterJobs(row.id, runDate),
    enabled: expanded,
    staleTime: 15_000,
  });
  const masters = masterQ.data ?? [];

  const pickLeg = (j: JobRow): LinehaulPick => ({
    jobId: j.jobId, bulkJobId: j.bulkJobId, jobNumber: j.jobNumber,
    job: j as unknown as BulkJob,
  });
  const pickMaster = (m: BulkJob): LinehaulPick => ({
    jobId: m.jobId, bulkJobId: m.bulkJobId ?? 0, jobNumber: m.jobNumber ?? null, job: m,
  });

  // Auto-select on expand: master first, else the first listed leg.
  const mastersSettled = !masterQ.isLoading;
  const legsSettled = !canLoad || !jobsQ.isLoading;
  useEffect(() => {
    if (!autoSelect || !expanded || !mastersSettled || !legsSettled) return;
    if (masters.length > 0) onSelectJob(pickMaster(masters[0]));
    else if (sortedJobs.length > 0) onSelectJob(pickLeg(sortedJobs[0]));
    onAutoSelected();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoSelect, expanded, mastersSettled, legsSettled]);

  return (
    <>
      <Table.Tr
        className={classes.c27}
        onContextMenu={(e) => {
          // stopPropagation prevents ancestor / body-level listeners
          // from swallowing the event before React's synthetic dispatch.
          // Mirrors the JobsList right-click pattern.
          e.preventDefault();
          e.stopPropagation();
          onOpenContextMenu(
            { kind: 'run', runId: row.id, runName: row.name, toDepotId: row.toDepotId },
            e.clientX,
            e.clientY,
          );
        }}
      >
        <Table.Td className={classes.c28}>
          <button
            type="button"
            onClick={onToggle}
            className={classes.c29}
            aria-label={expanded ? 'Collapse' : 'Expand'}
          >
            <Icon lucide={ChevronRight} size={14} className={`${classes.c31} ${expanded ? classes.c30 : ''}`} />
          </button>
        </Table.Td>
        <Table.Td className={classes.c32}>
          {row.name ?? '-'}
          {row.masterJobNumber && (
            <Box className={classes.c33}>Master: {row.masterJobNumber}</Box>
          )}
        </Table.Td>
        <Table.Td className={classes.c11}>{row.fromDepot ?? '-'}</Table.Td>
        <Table.Td className={classes.c11}>{row.toDepot ?? '-'}</Table.Td>
        <Table.Td className={classes.c28}>{row.jobs}</Table.Td>
        <Table.Td className={classes.c28}>{row.scannedItems}/{row.expectedItems}</Table.Td>
        <Table.Td className={classes.c11}>{row.pallet ?? '-'}</Table.Td>
        <Table.Td className={classes.c11}>
          <Box pos="relative" h={12} bdrs="sm" className={classes.c34}>
            <div className={`${classes.c15} ${bar}`} style={{ width: `${pct}%` }} />
            <Group gap={0} justify="center" wrap="nowrap" pos="absolute" inset={0} fw={500} className={classes.c35}>
              {pct.toFixed(0)}%
            </Group>
          </Box>
        </Table.Td>
        <Table.Td className={classes.c11}>
          {row.courierName ?? '-'}
          {row.courierCode && <Text component="span" className={classes.c5}>:{row.courierCode}</Text>}
        </Table.Td>
        <Table.Td className={classes.c11}>
          {row.agentName ?? '-'}
          {row.isNpAgent && (
            <Text component="span" ml={4} display="inline-block" c="white" px={4} bdrs="sm" className={classes.c36}>NP</Text>
          )}
        </Table.Td>
        <Table.Td className={classes.c11}>
          <button
            type="button"
            disabled={row.toDepotId == null || !row.name}
            title={row.toDepotId == null || !row.name
              ? 'Missing depot / run name for this row'
              : 'Print labels for this run'}
            onClick={(e) => {
              e.stopPropagation();
              void printLinehaulLabels({
                bookDate: runDate,
                depotId: row.toDepotId,
                runName: row.name,
                clientIds: clientIds.join(',') || undefined,
                speedIds: speedIds.join(',') || undefined,
              });
            }}
            className={classes.c37}
          >
            Labels
          </button>
        </Table.Td>
      </Table.Tr>
      {expanded && (
        <Table.Tr>
          <Table.Td colSpan={11} className={classes.c38}>
            {!canLoad && masters.length === 0 && !masterQ.isLoading && (
              <Box className={classes.c39}>No depot lookup keys for this run.</Box>
            )}
            {((canLoad && jobsQ.isLoading) || masterQ.isLoading) && (
              <LoadingState>Loading run jobs...</LoadingState>
            )}
            {canLoad && !jobsQ.isLoading && !masterQ.isLoading && !masterQ.isError && jobs.length === 0 && masters.length === 0 && (
              <NoData title="No jobs on this run yet" message="Jobs appear here once they are added to the run." />
            )}
            {masterQ.isError && (
              <Box className={classes.c39}>Master job could not load.</Box>
            )}
            {(jobs.length > 0 || masters.length > 0) && (
              <Table className={classes.c40}>
                <Table.Thead>
                  <Table.Tr className={classes.c20}>
                    <SortableTh label="Client" field="clientCode" sort={jobSort} onClick={onJobHeader('clientCode')} />
                    <SortableTh label="Job #" field="jobNumber" sort={jobSort} onClick={onJobHeader('jobNumber')} />
                    <SortableTh label="To" field="toAddress" sort={jobSort} onClick={onJobHeader('toAddress')} />
                    <SortableTh label="Pallet" field="pallet" sort={jobSort} onClick={onJobHeader('pallet')} />
                    <SortableTh label="Items" field="items" sort={jobSort} onClick={onJobHeader('items')} align="center" />
                    <SortableTh label="Picked" field="pickedUp" sort={jobSort} onClick={onJobHeader('pickedUp')} />
                    <Table.Th className={classes.c41}>Scanned</Table.Th>
                  </Table.Tr>
                </Table.Thead>
                <Table.Tbody>
                  {masters.map((m) => (
                    <Table.Tr
                      key={`master-${m.jobId}`}
                      data-testid="lh-master-row"
                      onClick={() => onSelectJob(pickMaster(m))}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        onOpenContextMenu(
                          {
                            kind: 'job',
                            runId: row.id,
                            bulkJobId: m.bulkJobId ?? 0,
                            jobId: m.jobId,
                            jobNumber: m.jobNumber ?? null,
                          },
                          e.clientX,
                          e.clientY,
                        );
                      }}
                      data-selected={selectedJobId === m.jobId ? 'true' : undefined}
                      className={`${classes.c44} ${
                        selectedJobId === m.jobId ? classes.c42 : classes.c43
                      }`}
                    >
                      <Table.Td className={classes.c41}>{m.clientCode ?? '-'}</Table.Td>
                      <Table.Td className={classes.c45}>
                        {m.jobNumber ?? '-'}
                        <Text component="span" ml={4} display="inline-block" c="white" px={4} bdrs="sm" className={classes.c46}>Master</Text>
                      </Table.Td>
                      <Table.Td className={classes.c47} title={m.toAddress ?? undefined}>
                        {m.toAddress ?? '-'}
                      </Table.Td>
                      <Table.Td className={classes.c41}>-</Table.Td>
                      <Table.Td className={classes.c48}>{m.qty ?? '-'}</Table.Td>
                      <Table.Td className={classes.c41}>-</Table.Td>
                      <Table.Td className={classes.c41}>-</Table.Td>
                    </Table.Tr>
                  ))}
                  {sortedJobs.map((j) => (
                    <Table.Tr
                      key={j.jobId || `b${j.bulkJobId}`}
                      onClick={() => onSelectJob(pickLeg(j))}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        onOpenContextMenu(
                          {
                            kind: 'job',
                            runId: row.id,
                            bulkJobId: j.bulkJobId,
                            jobId: j.jobId,
                            jobNumber: j.jobNumber,
                          },
                          e.clientX,
                          e.clientY,
                        );
                      }}
                      className={`${classes.c50} ${
                        selectedJobId === j.jobId ? classes.c42 : classes.c49
                      }`}
                    >
                      <Table.Td className={classes.c41}>{j.clientCode ?? '-'}</Table.Td>
                      <Table.Td className={classes.c45}>{j.jobNumber ?? '-'}</Table.Td>
                      <Table.Td className={classes.c47} title={j.toAddress ?? undefined}>
                        {j.toAddress ?? '-'}
                      </Table.Td>
                      <Table.Td className={classes.c41}>{j.pallet ?? '-'}</Table.Td>
                      <Table.Td className={classes.c48}>{j.qty ?? '-'}</Table.Td>
                      <Table.Td className={classes.c41}>{j.pickedUp ?? '-'}</Table.Td>
                      <Table.Td className={classes.c41}>
                        <ScanHistoryChips raw={j.scanHistory} />
                      </Table.Td>
                    </Table.Tr>
                  ))}
                  {sortedJobs.length === 0 && masters.length === 0 && (
                    <Table.Tr>
                      <Table.Td className={classes.c51} colSpan={7}>
                        No jobs match the current filters.
                      </Table.Td>
                    </Table.Tr>
                  )}
                </Table.Tbody>
              </Table>
            )}
          </Table.Td>
        </Table.Tr>
      )}
    </>
  );
}

// Inline scan-history chip strip for the expanded jobs table's Scanned
// cell. Legacy analogue: `parseScanHistory` in linehaulControl.js +
// `ng-repeat` over the parsed array in linehaulView.html. Chip colour
// classes reuse the existing status palette (emerald / amber / red /
// slate) so the strip visually matches the run load bar without a new
// design token. Renders a compact "-" when the SP produced an empty
// history so the column never appears blank.
function ScanHistoryChips({ raw }: { raw: string | null | undefined }) {
  const entries = useMemo(() => parseScanHistory(raw), [raw]);
  if (entries.length === 0) return <Text component="span" className={classes.c5}>-</Text>;
  return (
    <Group gap={2} align="stretch" data-testid="scan-history-chips">
      {entries.map((e, i) => {
        const tone = scanChipTone(e.ScanType);
        const cls = tone === 'green'
          ? classes.k10
          : tone === 'red'
            ? classes.k11
            : classes.k12;
        const title = `${e.ScanType ?? ''}${e.Courier ? ` - ${e.Courier}` : ''}${
          e.ScanDateTime ? ` (${e.ScanDateTime})` : ''
        }`;
        return (
          <span
            key={`${e.ScanType}-${i}`}
            title={title}
            data-scan-tone={tone}
            className={`${classes.c52} ${cls}`}
          >
            {e.ScanType ?? '?'}
          </span>
        );
      })}
    </Group>
  );
}
