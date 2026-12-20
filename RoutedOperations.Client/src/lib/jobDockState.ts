// Route Builder Part 5: job status pin / dot (card kevin-route-builder-gps-print-2026-12-18).
//
// The server sends only raw facts (tblBulkJob.OnHold, DockedManualAt,
// CustomerConfirmedDate, and the item / in-depot scan counts from
// RO_stpBulkJobDockState or RVW_stpBulkRunJobs). This module turns them into
// one status, so the map pin, the table dot, the legend and the filter chips
// can never disagree.
//
// Dock and confirmed are two separate dimensions (spec rev 6 Part 5 R1:
// green = docked AND confirmed for the viewed date, so Dallin only schedules
// freight that has arrived):
//   dock:    notDocked | partDocked | docked
//   confirm: unconfirmed | confirmedToday | confirmedOtherDate
// The fill (JobDockState) is: onHold > confirmed* (only when fully docked)
// > docked > partDocked > notDocked. A job that is confirmed but not fully
// docked keeps its dock fill and gets a confirmed ring (confirmRing).

import { jobDockStateColors } from '../styles/mantineTheme';

/** Pin / dot fill. */
export type JobDockState =
  | 'notDocked'
  | 'partDocked'
  | 'dockedUnconfirmed'
  | 'confirmedToday'
  | 'confirmedOtherDate'
  | 'onHold';

export type JobDockLevel = 'notDocked' | 'partDocked' | 'docked';
export type JobConfirmState = 'unconfirmed' | 'confirmedToday' | 'confirmedOtherDate';

export interface JobDockStatus {
  /** The fill. */
  state: JobDockState;
  dock: JobDockLevel;
  confirm: JobConfirmState;
  onHold: boolean;
  /** Set when the job is confirmed but the fill does not show it (not fully docked, or on hold). */
  confirmRing?: Exclude<JobConfirmState, 'unconfirmed'>;
}

export interface JobDockFacts {
  onHold?: boolean | null;
  dockedManualAt?: string | null;
  customerConfirmedDate?: string | null;
  piecesTotal?: number | null;
  piecesDocked?: number | null;
}

/** First 10 chars of an ISO date or date-time ("2026-12-22T00:00:00" -> "2026-12-22"). */
function isoDay(value: string | null | undefined): string | null {
  if (!value) return null;
  const day = value.slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : null;
}

/** Dock facts only: manual mark or scans. */
export function jobDockLevel(job: JobDockFacts): JobDockLevel {
  const total = job.piecesTotal ?? 0;
  const docked = job.piecesDocked ?? 0;
  // With no item rows the manual mark is the only source.
  if (job.dockedManualAt || (total > 0 && docked >= total)) return 'docked';
  // TODO(RB-D6): part docked shows amber "x of y". If Steve wants it treated
  // as not on dock, return 'notDocked' here instead.
  if (total > 0 && docked > 0) return 'partDocked';
  return 'notDocked';
}

/** Confirmed facts only, against the viewed date. */
export function jobConfirmState(job: JobDockFacts, viewDate: string | null | undefined): JobConfirmState {
  const confirmed = isoDay(job.customerConfirmedDate);
  if (!confirmed) return 'unconfirmed';
  return confirmed === isoDay(viewDate) ? 'confirmedToday' : 'confirmedOtherDate';
}

/**
 * @param viewDate the date being planned (Route Builder date filter, Route
 * Viewer run date), yyyy-mm-dd or ISO date-time.
 */
export function jobDockStatus(job: JobDockFacts, viewDate: string | null | undefined): JobDockStatus {
  const dock = jobDockLevel(job);
  const confirm = jobConfirmState(job, viewDate);
  const onHold = !!job.onHold;
  let state: JobDockState;
  if (onHold) state = 'onHold';
  else if (dock === 'docked') state = confirm === 'unconfirmed' ? 'dockedUnconfirmed' : confirm;
  else state = dock;
  const showsConfirm = state === 'confirmedToday' || state === 'confirmedOtherDate';
  return confirm !== 'unconfirmed' && !showsConfirm
    ? { state, dock, confirm, onHold, confirmRing: confirm }
    : { state, dock, confirm, onHold };
}

/** The fill only. */
export function jobDockState(job: JobDockFacts, viewDate: string | null | undefined): JobDockState {
  return jobDockStatus(job, viewDate).state;
}

export const JOB_DOCK_STATE_LABEL: Record<JobDockState, string> = {
  notDocked: 'Not on dock',
  partDocked: 'Part on dock',
  dockedUnconfirmed: 'On dock, unconfirmed',
  confirmedToday: 'On dock, confirmed for this date',
  confirmedOtherDate: 'On dock, confirmed for another date',
  onHold: 'On hold',
};

export const CONFIRM_RING_LABEL: Record<Exclude<JobConfirmState, 'unconfirmed'>, string> = {
  confirmedToday: 'confirmed for this date',
  confirmedOtherDate: 'confirmed for another date',
};

/** Legend / dot order. */
export const JOB_DOCK_STATES: JobDockState[] = [
  'notDocked',
  'partDocked',
  'dockedUnconfirmed',
  'confirmedToday',
  'confirmedOtherDate',
  'onHold',
];

export function jobDockStateColor(state: JobDockState): { fill: string; text: string } {
  return jobDockStateColors[state];
}

/** Short label for a status: the fill label plus the ring, e.g. "Not on dock, confirmed for this date". */
export function jobDockStatusLabel(status: JobDockStatus): string {
  const base = JOB_DOCK_STATE_LABEL[status.state];
  return status.confirmRing ? `${base}, ${CONFIRM_RING_LABEL[status.confirmRing]}` : base;
}

/** Text for the table dot tooltip and JobDetail, e.g. "Part on dock (2 of 5 pieces)". */
export function jobDockStateDetail(job: JobDockFacts, status: JobDockStatus): string {
  const total = job.piecesTotal ?? 0;
  const pieces = total > 0 ? ` (${job.piecesDocked ?? 0} of ${total} pieces)` : '';
  const confirmed = isoDay(job.customerConfirmedDate);
  let text = jobDockStatusLabel(status);
  if (status.confirm === 'confirmedOtherDate' && confirmed) {
    text = text.replace('confirmed for another date', `confirmed for ${confirmed}`);
  }
  return `${text}${pieces}`;
}

// ---------------------------------------------------------------- filter chips

export type DockFilterChip = 'notOnDock' | 'onDock' | 'confirmed' | 'unconfirmed' | 'onHold';

/** Chip groups (DESIGN 4.2): OR within a group, AND across groups. */
export const DOCK_FILTER_GROUPS: DockFilterChip[][] = [
  ['notOnDock', 'onDock'],
  ['confirmed', 'unconfirmed'],
  ['onHold'],
];

export const DOCK_FILTER_LABEL: Record<DockFilterChip, string> = {
  notOnDock: 'Not on dock',
  onDock: 'On dock',
  confirmed: 'Confirmed',
  unconfirmed: 'Unconfirmed',
  onHold: 'On hold',
};

/** Each chip tests one dimension only, so "On dock" never passes freight that has not arrived. */
export function chipMatches(chip: DockFilterChip, status: JobDockStatus): boolean {
  switch (chip) {
    case 'notOnDock':
      return status.dock === 'notDocked';
    case 'onDock':
      return status.dock !== 'notDocked';
    case 'confirmed':
      return status.confirm !== 'unconfirmed';
    case 'unconfirmed':
      return status.confirm === 'unconfirmed';
    case 'onHold':
      return status.onHold;
  }
}

/** True when the status passes every group that has at least one chip active. */
export function matchesDockFilter(status: JobDockStatus, active: ReadonlySet<DockFilterChip>): boolean {
  if (active.size === 0) return true;
  return DOCK_FILTER_GROUPS.every((group) => {
    const on = group.filter((c) => active.has(c));
    return on.length === 0 || on.some((c) => chipMatches(c, status));
  });
}
