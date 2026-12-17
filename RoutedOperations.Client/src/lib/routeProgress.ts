import type { BulkRun } from '../services/routeViewerService';
import type { ViewMode } from './runViewerViewMode';

// Completion only. The legacy colour thresholds say nothing about deadlines.
export function completion(total: number, remaining: number) {
  if (!Number.isSafeInteger(total) || !Number.isSafeInteger(remaining)
    || remaining < 0 || remaining > total) return { state: 'unknown' } as const;
  if (total === 0) return { state: 'empty', total: 0 } as const;
  const done = total - remaining;
  const state = remaining === 0 ? 'complete' : done === 0 ? 'ready' : 'moving';
  return { state, done, total, remaining, percent: 100 * done / total } as const;
}

// The server owns the counts for each courier / pre-assignment row.
// Do not count visible grid rows (filtered jobs, multi-box children, etc.).
export function runCompletion(run: BulkRun, mode: ViewMode) {
  if (run.status?.trim().toUpperCase() === 'V') return { state: 'unknown' } as const;
  if (mode === 'Inbound') return completion(run.totalPickup, run.incompletePickup);
  if (mode === 'Outbound') {
    return completion(run.jobs - run.totalPickup, run.incompleteJobs - run.incompletePickup);
  }
  return completion(run.jobs, run.incompleteJobs);
}

type Status = { label: string; tone: 'neutral' | 'moving' | 'complete' | 'flag'; order: number };

// READY (formerly BUILDING) means no jobs currently in motion. The same
// row can already have completions. Keep the sort and the pill in sync.
export function runStatus(run: BulkRun, mode: ViewMode = 'Combined'): Status {
  const code = run.status?.trim();
  switch (code?.toUpperCase()) {
    case 'READY':
    case 'BUILDING': {
      const { state } = runCompletion(run, mode);
      if (state === 'moving') return { label: 'Part done', tone: 'moving', order: 2 };
      if (state === 'complete') return { label: 'All done', tone: 'complete', order: 4 };
      return { label: 'Ready', tone: 'neutral', order: 1 };
    }
    case 'LIVE': return { label: 'Live', tone: 'moving', order: 3 };
    case 'COMPLETED': return { label: 'Completed', tone: 'complete', order: 4 };
    case 'V': return { label: 'Void', tone: 'neutral', order: 5 };
    default: return { label: code || 'Unknown', tone: 'neutral', order: 0 };
  }
}

// LP / LD are explicitly recorded codes. No deadline is inferred here.
const jobs = new Map<string, Status>([
  ['R', { label: 'Rejected', tone: 'flag', order: 1 }],
  ['UD', { label: 'Undeliverable', tone: 'flag', order: 2 }],
  ['LP', { label: 'Late pickup', tone: 'flag', order: 3 }],
  ['LD', { label: 'Late delivery', tone: 'flag', order: 4 }],
  ['N', { label: 'New', tone: 'neutral', order: 5 }],
  ['PA', { label: 'Preassigned', tone: 'neutral', order: 6 }],
  ['OAA', { label: 'Agent assigned', tone: 'neutral', order: 6 }],
  ['IAA', { label: 'Agent assigned', tone: 'neutral', order: 6 }],
  ['GAA', { label: 'Agent assigned', tone: 'neutral', order: 6 }],
  ['D', { label: 'Dispatched', tone: 'moving', order: 7 }],
  ['A', { label: 'Accepted', tone: 'moving', order: 8 }],
  ['P', { label: 'Picked up', tone: 'moving', order: 9 }],
  ['IT', { label: 'In transit', tone: 'moving', order: 10 }],
  ['OFD', { label: 'Out for delivery', tone: 'moving', order: 11 }],
  ['AW', { label: 'Awaiting POD', tone: 'moving', order: 12 }],
  ['ASC', { label: 'Assumed complete', tone: 'neutral', order: 13 }],
  ['C', { label: 'Completed', tone: 'complete', order: 14 }],
  ['V', { label: 'Void', tone: 'neutral', order: 15 }],
]);

export function jobStatus(code?: string | null): Status {
  const value = code?.trim();
  return jobs.get(value?.toUpperCase() ?? '')
    ?? { label: value || 'Unknown', tone: 'neutral', order: 0 };
}

export function velocityOrder(value: string | null) {
  return ['red', 'orange', 'green', 'done'].indexOf(value?.toLowerCase() ?? '');
}
