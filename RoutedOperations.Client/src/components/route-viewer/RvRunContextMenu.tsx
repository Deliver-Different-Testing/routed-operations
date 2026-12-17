import { useEffect, useRef, useState } from 'react';
import { useAuth } from '../../context/AuthContext';
import { useConfirm } from '../../context/ConfirmContext';
import { useToast } from '../../context/ToastContext';
import { routeViewerService, type BulkJob } from '../../services/routeViewerService';
import { type ViewMode } from '../../lib/runViewerViewMode';
import {
  noJobsMessage, resolveScopedJobs, rowOffersReassign, useRunAssign,
  type RunAssignScope, type RunMenuJobFilters, type RunMenuRow, type ScopedRunJob,
} from './useRunAssign';
import { TransferRouteDialog } from './TransferRouteDialog';
import { Box } from '@mantine/core';
import { iconForMenuLabel } from '../common/contextMenuIcons';
import menuStyles from '../common/contextMenu.module.css';
import classes from './RvRunContextMenu.module.css';

// Route Viewer run-list right-click menu (master Section 7.10 runListMenu).
// P4 core - Assign Route (NP shows "Assign Courier"), UnAssign submenu,
// Send SMS (stub), Pre-assign gated to run.id >= 0 (synthetic Route Runs
// carry negative ids), Validate Route stub, Create Courier Event stub.
// The bulk-action items (Missing / Complete / Cancel) live on the
// jobListMenu in P4b - this menu is run-scoped only.
//
// 2026-09-18: Assign Route now fetches the run's jobs itself, filters
// them by the parent RunViewer's viewMode (via lib/runViewerViewMode.ts)
// and hands the pre-scoped jobIds to AssignRouteDialog. Matches the
// legacy Run Viewer pattern (RunViwer_Claude assignRouteDialogController.js
// takes jobIds as an injected constructor param). Fixes George's
// Medical-Prod report: previously the dialog re-fetched with a hardcoded
// group='Combined', so Inbound/Outbound view selections were ignored.

//
// 2026-11-09 (#1001 comment, Steve D4): every run-level action uses the
// same filters as the job list on screen. Assign Route and Transfer Route
// now fetch with the full Run Jobs filter set (group, regions, speeds,
// clients, courier), not just the run id, and when the menu is for the
// run already shown in the grid they use the grid's visible job ids
// directly. Before, Assign Route on a Will Call filtered Burbank to Lab
// handed ~40 jobs to the dialog while the grid showed 2, and the run-menu
// Transfer Route sent an empty id list and always got a 400.
//
// 2026-11-16 (#311/#326, #323, #816): the menu is told which Run List
// row(s) it is for. A row is run id + courier + pre-assign flag, so each
// row's jobs are fetched with its own courier (unassigned-only for the
// NULL-courier row) and its own pre-assign flag. With several runs
// selected, Assign Route collects every row's jobs into one dialog.
// Pre-assigned rows offer Re-assign / Unassign driver, and the courier is
// picked in AssignRouteDialog's courier mode instead of window.prompt.
//
// 2026-12-17: the job scoping, Assign Route and the courier picker
// (Pre-assign / Re-assign) live in useRunAssign so the clickable Run List
// Courier / Agent cells assign exactly the same jobs as this menu.

export type { RunMenuJobFilters, RunMenuRow };

interface Props {
  x: number;
  y: number;
  runId: number;
  /** The selected rows, the right-clicked row first. Omitted = the bare
   *  run id with no row scope (fetches every job on the run). */
  rows?: RunMenuRow[];
  runDate: string;
  /** Parent RunViewer's Combined/Inbound/Outbound state. Scopes the
   *  Assign Route jobIds so only jobs matching the current view get
   *  handed to the dialog. */
  viewMode: ViewMode;
  /** The Run Jobs grid filters (RunViewer runJobsFilters). Sent with the
   *  run-jobs fetch when the menu is not for the run on screen. */
  filters?: RunMenuJobFilters;
  /** Job ids currently visible in the grid, supplied only when the menu
   *  is for the run the grid shows. Used as-is, no fetch. */
  visibleJobIds?: number[];
  /** Visible grid rows for the same run, used for the Transfer Route
   *  preview table. */
  visibleJobs?: BulkJob[];
  onClose: () => void;
  onDone: () => void;
}

export function RvRunContextMenu({
  x, y, runId, rows, runDate, viewMode, filters, visibleJobIds, visibleJobs, onClose, onDone,
}: Props) {
  const user = useAuth();
  const confirm = useConfirm();
  const toast = useToast();
  const [transferLoading, setTransferLoading] = useState(false);
  const [transferJobs, setTransferJobs] = useState<ScopedRunJob[] | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const transferOpen = transferJobs !== null;

  const scope: RunAssignScope = { runId, rows, visibleJobIds, visibleJobs };
  const { openAssign, openCourierPick, assignLoading, dialogOpen, assignDialog } = useRunAssign({
    runDate, viewMode, filters, onDone, onClose,
  });

  const menuRows: RunMenuRow[] = rows && rows.length > 0 ? rows : [{ id: runId }];
  const clicked = menuRows[0];
  const multi = menuRows.length > 1;
  const rowCourierCode = clicked.courierCode?.trim() || null;
  const rowIsPreAssigned = clicked.preAssigned === 1;

  // Close on outside click / Esc. Skip while a child dialog is open so
  // the operator does not lose the whole flow on the first backdrop
  // click of the dialog itself. Also skip while the Assign Route fetch
  // is in-flight so a stray mousedown does not abort the pending
  // dialog open.
  useEffect(() => {
    if (dialogOpen || transferOpen || assignLoading || transferLoading) return;
    const onDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) onClose();
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [onClose, dialogOpen, transferOpen, assignLoading, transferLoading]);

  // Assign Route: useRunAssign resolves the scoped jobs and opens the
  // dialog (shared with the Run List cell click).
  const doAssign = () => { void openAssign(scope); };

  // Transfer Route: same scope as Assign Route. The dialog gets the jobs
  // explicitly, so it sends their ids (it used to send [] and get a 400).
  const doTransfer = async () => {
    if (transferLoading || transferOpen) return;
    setTransferLoading(true);
    try {
      const jobs = await resolveScopedJobs(scope, { runDate, viewMode, filters });
      if (jobs.length === 0) {
        toast.show(noJobsMessage(scope, viewMode), 'error');
        return;
      }
      setTransferJobs(jobs);
    } catch (e) {
      toast.show(`Couldn’t load run jobs: ${(e as Error).message}`, 'error');
    } finally {
      setTransferLoading(false);
    }
  };

  // Cheetah R2: CAPS route runs (runId = -RouteId) pre-assign too; the
  // server resolves the route's jobs for runDate. Only 0 is not a run.
  const preAssignable = runId !== 0;

  // Unassign the row's own driver. The row knows its courier, so there is
  // nothing to type; a row with no driver has nothing to unassign.
  const doUnassignDriver = async () => {
    if (!rowCourierCode) return;
    onClose();
    if (!(await confirm({
      title: 'Unassign driver',
      message: `Remove ${rowCourierCode} from run ${clicked.name ?? `#${runId}`}?`,
      danger: true,
    }))) return;
    try {
      await routeViewerService.unassignRun(runId, rowCourierCode, runDate);
      toast.show(`Unassigned ${rowCourierCode} from run.`, 'success');
      onDone();
    } catch (e) { toast.show(`Unassign failed: ${(e as Error).message}`, 'error'); }
  };

  const doUnassign = async (kind: 'courier' | 'agent' | 'np') => {
    // Only courier unassign has a run-level SP, and it uses the row's own
    // courier (doUnassignDriver). Agent/NP unassign is per-job via the
    // bulk /jobs/unassign endpoint.
    if (kind === 'courier') { await doUnassignDriver(); return; }
    onClose();
    const label = kind === 'agent' ? 'agent' : 'network partner';
    if (!(await confirm({
      title: `Unassign ${label}`,
      message: `Remove the current ${label} from run #${runId}?`,
      danger: true,
    }))) return;
    toast.show(`${label} unassign is per-job - use the job menu.`);
  };

  const doRelease = async () => {
    onClose();
    const courierCode = window.prompt('Courier code to release from run:');
    if (!courierCode) return;
    if (!(await confirm({
      title: 'Release run',
      message: `Release run #${runId} to ${courierCode}? Its pre-assigned jobs are sent to ${courierCode}'s phone.`,
    }))) return;
    try {
      await routeViewerService.releaseRun(runId, courierCode.trim(), runDate);
      toast.show(`Sent the run's pre-assigned jobs to ${courierCode}'s phone.`, 'success');
      onDone();
    } catch (e) { toast.show(`Release failed: ${(e as Error).message}`, 'error'); }
  };

  const doSendSms = async () => {
    onClose();
    const msg = window.prompt('SMS body to send to every driver on this run:');
    if (!msg) return;
    try {
      await routeViewerService.sendSmsToRun(runId, msg);
      toast.show(`SMS sent to run.`, 'success');
    } catch (e) { toast.show(`SMS failed: ${(e as Error).message}`, 'error'); }
  };

  return (
    <>
      <div
        ref={menuRef}
        className={`${classes.c2} ${
          dialogOpen || transferOpen ? classes.c1 : ''
        }`}
        style={{ left: x, top: y }}
      >
        <MenuItem onClick={doAssign} disabled={assignLoading}>
          {assignLoading
            ? 'Loading jobs…'
            : multi
              ? `Assign ${menuRows.length} runs`
              : user.isNetworkPartner ? 'Assign Courier' : 'Assign Route'}
        </MenuItem>
        {!user.isNetworkPartner && (
          <MenuItem onClick={doTransfer} disabled={transferLoading}>
            {transferLoading ? 'Loading jobs…' : 'Transfer Route'}
          </MenuItem>
        )}
        <MenuItem onClick={doSendSms}>
          Send SMS to run's drivers
        </MenuItem>
        {/* Fix round 3 B3: a route run row (runId < 0) with a driver holds that
            driver's live jobs, pre-assigned (status 18) or already despatched,
            so it offers Re-assign and Unassign either way. Picking the same
            driver is the resend path (restore, then despatch again). Normal
            runs keep the menu as it was. */}
        {rowOffersReassign(clicked, runId) ? (
          <>
            <MenuItem onClick={() => openCourierPick('reassign', scope)} disabled={!preAssignable}>
              Re-assign to another driver
            </MenuItem>
            <MenuItem onClick={doUnassignDriver} disabled={!rowCourierCode}>
              Unassign driver
            </MenuItem>
          </>
        ) : (
          <MenuItem onClick={() => openCourierPick('preassign', scope)} disabled={!preAssignable}>
            Pre-assign Run
          </MenuItem>
        )}
        {/* Release only acts on pre-assigned (status 18) jobs. A route run
            row holds them only when it is the pre-assigned row; normal runs
            keep the menu as it was. */}
        {(runId >= 0 || rowIsPreAssigned) && (
          <MenuItem onClick={doRelease}>
            Release Run
          </MenuItem>
        )}
        <MenuItem onClick={() => { onClose(); toast.show('Validate Route pending (P4b).'); }}>
          Validate Route
        </MenuItem>

        <Box my={4} className={classes.c3} />
        <Box className={classes.c4}>Unassign</Box>
        <MenuItem onClick={() => doUnassign('courier')} disabled={!rowCourierCode}>Courier</MenuItem>
        {!user.isNetworkPartner && <MenuItem onClick={() => doUnassign('agent')}>Agent</MenuItem>}
        {!user.isNetworkPartner && <MenuItem onClick={() => doUnassign('np')}>Network Partner</MenuItem>}

        <Box my={4} className={classes.c3} />
        <MenuItem onClick={() => { onClose(); toast.show('Create Courier Event pending (P4b).'); }}>
          Create Courier Event
        </MenuItem>
      </div>

      {assignDialog}

      {transferJobs && (
        <TransferRouteDialog
          runId={runId}
          jobs={transferJobs.map((j) => ({
            jobId: j.jobId,
            jobNumber: j.jobNumber,
            fromAddress: j.fromAddress,
            currentRouteName: j.runName,
          }))}
          onClose={() => { setTransferJobs(null); onClose(); }}
          onSuccess={(summary) => {
            setTransferJobs(null);
            onClose();
            toast.show(summary);
            onDone();
          }}
        />
      )}
    </>
  );
}

const iconClass = menuStyles.icon;

function MenuItem({
  onClick,
  disabled,
  children,
}: {
  onClick: () => void;
  disabled?: boolean;
  children: React.ReactNode;
}) {
  const menuIcon = typeof children === 'string' ? iconForMenuLabel(children) : null;
  return (
    <button
      type="button"
      onClick={disabled ? undefined : onClick}
      disabled={disabled}
      className={`${classes.c7} ${
        disabled
          ? classes.c5
          : classes.c6
      }`}
    >
      {menuIcon ? <span className={iconClass}>{menuIcon}</span> : null}
      {children}
    </button>
  );
}
