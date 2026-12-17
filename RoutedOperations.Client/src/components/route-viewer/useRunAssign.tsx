import { useState, type ReactNode } from 'react';
import { useToast } from '../../context/ToastContext';
import { routeViewerService, type BulkJob } from '../../services/routeViewerService';
import { matchesViewMode, type ViewMode } from '../../lib/runViewerViewMode';
import { runRowJobFilters } from '../../lib/runViewerSelection';
import { formatRunAssignToast } from '../../lib/assignmentToast';
import { AssignRouteDialog, assignErrorMessage, summarizeAssignResult } from './AssignRouteDialog';
import type { PickedCourier } from './RvAssignCell';

// Run-level assign, shared by the Run List right-click menu
// (RvRunContextMenu: Assign Route / Pre-assign / Re-assign) and the
// inline courier picker in the Run List Courier cells (RunViewer).
// Pulled out of RvRunContextMenu 2026-12-17 so both entry points act on
// exactly the same job set: the scoping below carries the
// 2026-09-18 Medical-Prod view-mode fix, #1001 D4 (on-screen filters and
// visible grid rows) and #311/#326/#323 (one fetch per Run List row,
// narrowed to that row's courier / pre-assign half).

export interface RunMenuJobFilters {
  group?: string;
  regionIds?: number[];
  speedIds?: number[];
  clientIds?: number[];
  courierId?: number | null;
}

/** The Run List row(s) an action acts on (subset of BulkRun). */
export interface RunMenuRow {
  id: number;
  name?: string | null;
  courierId?: number | null;
  courierCode?: string | null;
  preAssigned?: number | null;
  isMissing?: boolean;
}

/** What one run-level action is for. */
export interface RunAssignScope {
  runId: number;
  /** The selected rows, the clicked row first. Omitted = the bare run id
   *  with no row scope (fetches every job on the run). */
  rows?: RunMenuRow[];
  /** Job ids visible in the grid, supplied only when the action is for
   *  the run the grid shows. Used as-is, no fetch. */
  visibleJobIds?: number[];
  /** Visible grid rows for the same run (Transfer Route preview). */
  visibleJobs?: BulkJob[];
}

export type ScopedRunJob = Pick<BulkJob, 'jobId' | 'jobNumber' | 'fromAddress' | 'runName'>;

interface Options {
  runDate: string;
  /** Parent RunViewer's Combined/Inbound/Outbound state. */
  viewMode: ViewMode;
  /** The Run Jobs grid filters (RunViewer runJobsFilters). */
  filters?: RunMenuJobFilters;
  /** After a successful assign: refetch runs / jobs. */
  onDone: () => void;
  /** After any dialog closes, cancelled or done (the menu closes itself). */
  onClose?: () => void;
}

function scopeRows(scope: RunAssignScope): RunMenuRow[] {
  return scope.rows && scope.rows.length > 0 ? scope.rows : [{ id: scope.runId }];
}

/** True when the row's driver is changed with Re-assign rather than a plain
 *  assign: a pre-assigned row, or a route run row (runId < 0) with a driver
 *  (fix round 3 B3). Same rule as the menu's Re-assign / Pre-assign switch. */
export function rowOffersReassign(row: RunMenuRow, runId: number): boolean {
  return row.preAssigned === 1 || (runId < 0 && !!row.courierCode?.trim());
}

/** The jobs a run-level action applies to: the grid's visible rows for the
 *  run on screen, otherwise one fetch per row with the same filters the
 *  grid uses, narrowed to the row's own courier / pre-assign scope, plus
 *  the client-side view-mode predicate. */
export async function resolveScopedJobs(
  scope: RunAssignScope,
  ctx: { runDate: string; viewMode: ViewMode; filters?: RunMenuJobFilters },
): Promise<ScopedRunJob[]> {
  if (scope.visibleJobIds) {
    const byId = new Map((scope.visibleJobs ?? []).map((j) => [j.jobId, j] as const));
    return scope.visibleJobIds.filter((id) => id > 0).map((id) => {
      const j = byId.get(id);
      return { jobId: id, jobNumber: j?.jobNumber ?? null, fromAddress: j?.fromAddress ?? null, runName: j?.runName ?? null };
    });
  }
  const perRow = await Promise.all(scopeRows(scope).map((r) => {
    const gridFilters = { group: ctx.viewMode, ...ctx.filters };
    return routeViewerService.getRunJobs(r.id, ctx.runDate, scope.rows ? runRowJobFilters(r, gridFilters) : gridFilters);
  }));
  const seen = new Set<number>();
  return perRow.flat().filter((j) => {
    if (j.jobId <= 0 || seen.has(j.jobId) || !matchesViewMode(j, ctx.viewMode)) return false;
    seen.add(j.jobId);
    return true;
  });
}

export function noJobsMessage(scope: RunAssignScope, viewMode: ViewMode): string {
  const what = viewMode === 'Combined' ? 'jobs' : `${viewMode.toLowerCase()} jobs`;
  return `No ${what} on ${scopeRows(scope).length > 1 ? 'these runs' : 'this run'} for the current filters.`;
}

function runLabelOf(scope: RunAssignScope): string {
  const n = scopeRows(scope).length;
  return n > 1 ? `${n} runs` : `run #${scope.runId}`;
}

/** Same text AssignRouteDialog shows for a code-less courier in its
 *  Pre-assign / Re-assign mode. */
const NO_CODE_MESSAGE = 'This courier has no code and cannot be pre-assigned.';

type CourierPick = { mode: 'preassign' | 'reassign'; scope: RunAssignScope };
type PendingAssign = { jobIds: number[]; label: string };

export function useRunAssign({ runDate, viewMode, filters, onDone, onClose }: Options): {
  openAssign: (scope: RunAssignScope) => Promise<void>;
  openCourierPick: (mode: 'preassign' | 'reassign', scope: RunAssignScope) => void;
  assignCourier: (scope: RunAssignScope, courier: PickedCourier) => Promise<void>;
  reassignCourier: (scope: RunAssignScope, courier: PickedCourier) => Promise<void>;
  assignLoading: boolean;
  dialogOpen: boolean;
  assignDialog: ReactNode;
} {
  const toast = useToast();
  const [assignLoading, setAssignLoading] = useState(false);
  const [pending, setPending] = useState<PendingAssign | null>(null);
  const [courierPick, setCourierPick] = useState<CourierPick | null>(null);
  const dialogOpen = pending !== null || courierPick !== null;

  // Assign Route: resolve the run's jobs with the on-screen filters, then
  // open the dialog with the pre-scoped jobIds. Legacy parity -
  // homeControl.js runListMenu:2189 also pre-computes jobIds from run.jobs.
  const openAssign = async (scope: RunAssignScope) => {
    if (assignLoading || dialogOpen) return;
    setAssignLoading(true);
    try {
      const ids = (await resolveScopedJobs(scope, { runDate, viewMode, filters })).map((j) => j.jobId);
      if (ids.length === 0) {
        toast.show(noJobsMessage(scope, viewMode), 'error');
        return;
      }
      setPending({ jobIds: ids, label: runLabelOf(scope) });
    } catch (e) {
      toast.show(`Couldn’t load run jobs: ${(e as Error).message}`, 'error');
    } finally {
      setAssignLoading(false);
    }
  };

  const openCourierPick = (mode: 'preassign' | 'reassign', scope: RunAssignScope) => {
    if (dialogOpen) return;
    setCourierPick({ mode, scope });
  };

  // #816 Pre-assign / Re-assign: the row's current driver goes as `from`,
  // so the row's jobs move and nobody else's. Shared by the dialog's
  // courier mode and the Courier cell's inline picker.
  const preAssignTo = async (scope: RunAssignScope, toCode: string) => {
    const { runId } = scope;
    const clicked = scopeRows(scope)[0];
    const fromCode = clicked.courierCode?.trim() || null;
    const res = await routeViewerService.preAssignRun(runId, toCode, fromCode, runDate);
    return formatRunAssignToast(res, `Pre-assigned ${toCode} to run ${clicked.name ?? `#${runId}`}.`);
  };

  // FIX4 (Steve + George 2026-12-17): the Courier cell's inline picker.
  // Same jobs (resolveScopedJobs), same request and same toast text as
  // Assign Route -> Courier in the dialog, without the dialog. The cell
  // (RvAssignCell) keeps its picker disabled until this settles.
  const assignCourier = async (scope: RunAssignScope, courier: PickedCourier) => {
    if (assignLoading || dialogOpen) return;
    setAssignLoading(true);
    try {
      let jobIds: number[];
      try {
        jobIds = (await resolveScopedJobs(scope, { runDate, viewMode, filters })).map((j) => j.jobId);
      } catch (e) {
        toast.show(`Couldn’t load run jobs: ${(e as Error).message}`, 'error');
        return;
      }
      if (jobIds.length === 0) {
        toast.show(noJobsMessage(scope, viewMode), 'error');
        return;
      }
      try {
        const result = await routeViewerService.assignRoute({ jobIds, targetType: 'Courier', targetId: courier.courierId });
        const outcome = summarizeAssignResult(result, {
          bucket: 'courier', pickedLabel: courier.label, jobCount: jobIds.length, runLabel: runLabelOf(scope),
        });
        if ('error' in outcome) {
          toast.show(outcome.error, 'error');
          return;
        }
        toast.show(outcome.summary, outcome.kind);
        onDone();
      } catch (e) {
        toast.show(assignErrorMessage(e), 'error');
      }
    } finally {
      setAssignLoading(false);
    }
  };

  // The cell's picker on a row the menu would Re-assign (rowOffersReassign):
  // the same preAssignRun call and toast as the menu's Re-assign.
  const reassignCourier = async (scope: RunAssignScope, courier: PickedCourier) => {
    if (assignLoading || dialogOpen) return;
    if (!courier.code) {
      toast.show(NO_CODE_MESSAGE, 'error');
      return;
    }
    setAssignLoading(true);
    try {
      toast.show(await preAssignTo(scope, courier.code), 'success');
      onDone();
    } catch (e) {
      toast.show((e as Error).message, 'error');
    } finally {
      setAssignLoading(false);
    }
  };

  const finish = () => { setPending(null); setCourierPick(null); onClose?.(); };

  let assignDialog: ReactNode = null;
  if (pending) {
    assignDialog = (
      <AssignRouteDialog
        jobIds={pending.jobIds}
        runLabel={pending.label}
        onClose={finish}
        onSuccess={(summary, kind) => {
          finish();
          toast.show(summary, kind);
          onDone();
        }}
      />
    );
  } else if (courierPick) {
    // #816: Pre-assign (and Re-assign on a pre-assigned row) picks the new
    // driver in the courier picker and sends the row's current driver as
    // `from`, so the row's jobs move and nobody else's. A route run is sent
    // to the new driver at once and the toast gives the per-job counts (F1).
    // The picker shows the SP's error (e.g. an unknown courier code) inline.
    const { scope } = courierPick;
    const clicked = scopeRows(scope)[0];
    const pickCourier = (toCode: string) => preAssignTo(scope, toCode);
    assignDialog = (
      <AssignRouteDialog
        jobIds={[]}
        runLabel={clicked.name ?? `run #${scope.runId}`}
        courierAction={courierPick.mode === 'reassign'
          ? { title: 'Re-assign to another driver', submitLabel: 'Re-assign', onPick: pickCourier }
          : { title: 'Pre-assign run', submitLabel: 'Pre-assign', onPick: pickCourier }}
        onClose={finish}
        onSuccess={(summary) => {
          finish();
          toast.show(summary, 'success');
          onDone();
        }}
      />
    );
  }

  return { openAssign, openCourierPick, assignCourier, reassignCourier, assignLoading, dialogOpen, assignDialog };
}
