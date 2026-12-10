// The home page counts for today, worked out from the same two responses
// Route Viewer already loads (the run list and the region overview), so the
// home page and Route Viewer cannot disagree and no new endpoint is needed.

/** The run-list fields the counts read (a subset of routeViewerService BulkRun). */
export interface SummaryRun {
  id: number;
  jobs: number;
  status: string | null;
  isMissing: boolean;
  courierId: number | null;
  agentName: string | null;
  /** The row's work is with a network partner (Route Viewer's NP badge).
   *  Jobs booked for a partner by the prebook monitor carry only
   *  tucJob.NpAgentId, so this can be set while agentName is null. */
  isNpAgent: boolean;
  /** Jobs on the row not yet done (Route Viewer's "to do" figure). */
  incompleteJobs: number;
}

/** The region-overview fields the counts read. */
export interface SummaryRegion {
  total: number;
  pickedUp: number;
  toDo: number;
}

export interface TodaySummary {
  /** Runs on today, each counted once however many drivers it is split across. */
  runs: number;
  /** Jobs today, as the Route Viewer Overview totals them. */
  jobs: number;
  pickedUp: number;
  toDo: number;
  /** Runs with jobs still to do that have neither a driver nor a partner.
   *  A run counts once, even when a driver has the rest of its jobs.
   *  Limit: RVW_stpBulkRuns_2 puts all of a run's no-driver jobs on one row
   *  and flags it as a partner's (or names an agent) when ANY of them is, so
   *  when a partner has some of those jobs the rest are not counted here. */
  unassignedRuns: number;
  /** Rows Route Viewer puts on its Exceptions list. */
  exceptions: number;
}

/** Same rule as the Route Viewer Exceptions list (RvRunListLite). */
function isException(run: SummaryRun): boolean {
  return run.isMissing || run.status === 'V';
}

/** A row whose open jobs nobody has: no driver, no partner by flag or name.
 *  Also the Route Viewer summary strip's "Runs with nobody assigned" rule. */
export function isUnassignedWork(run: Pick<SummaryRun, 'incompleteJobs' | 'courierId' | 'isNpAgent' | 'agentName'>): boolean {
  return run.incompleteJobs > 0
    && run.courierId == null
    && !run.isNpAgent
    && !(run.agentName ?? '').trim();
}

export function summariseToday(runs: readonly SummaryRun[], regions: readonly SummaryRegion[]): TodaySummary {
  const working = runs.filter((run) => !isException(run));
  const waiting = working.filter(isUnassignedWork);
  const sum = (pick: (region: SummaryRegion) => number) => regions.reduce((total, region) => total + (pick(region) || 0), 0);
  return {
    runs: new Set(working.map((run) => run.id)).size,
    jobs: sum((region) => region.total),
    pickedUp: sum((region) => region.pickedUp),
    toDo: sum((region) => region.toDo),
    unassignedRuns: new Set(waiting.map((run) => run.id)).size,
    exceptions: runs.length - working.length,
  };
}
