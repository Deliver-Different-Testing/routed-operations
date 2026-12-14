// Builds the POST /api/runviewer/labels/bulk-jobs body (LabelRequest) for
// every Route Viewer label button: Print Run, the run toolbar tag icon, the
// Utility menu Labels entry and Print Manager.
//
// Ticket #855 (Medical prod, Nov 2026): Print Run on a routed run printed a
// different set of jobs from the one on screen. A routed run's grid rows
// carry a tucJob id and bulkJobId 0, so the id list the button sent was
// always empty and the server fell back to searching by route and leg
// number. Routed runs (synthetic negative run id) now send the tucJob ids
// of the rows the grid shows; bulk-form runs keep sending bulkJobIds.
//
// LabelRequest's id fields are CSV strings on the server. An array there
// does not bind, which is why Print Manager and the tag icon never printed.

export interface LabelRow {
  jobId?: number | null;
  bulkJobId?: number | null;
}

export interface LabelPayload {
  bookDate: string | null;
  sortMode: number;
  runName: string | null;
  jobIds: string | null;
  bulkJobIds: string | null;
  clientIds: string | null;
  regionIds: string | null;
  speedIds: string | null;
}

/** Positive, distinct ids as a CSV, or null when there are none. */
export function toIdCsv(ids: ReadonlyArray<number | null | undefined>): string | null {
  const seen = new Set<number>();
  for (const id of ids) {
    if (typeof id === 'number' && Number.isInteger(id) && id > 0) seen.add(id);
  }
  return seen.size > 0 ? Array.from(seen).join(',') : null;
}

/** Route Viewer gives routed runs a synthetic negative id (-RouteId). */
export function isRoutedRunId(runId: number | null | undefined): boolean {
  return typeof runId === 'number' && runId < 0;
}

export interface RunLabelInput {
  runId: number | null;
  runName: string | null;
  rows: ReadonlyArray<LabelRow>;
  bookDate: string;
  sortMode?: number;
  clientIds?: ReadonlyArray<number>;
  regionIds?: ReadonlyArray<number>;
  speedIds?: ReadonlyArray<number>;
}

/** Payload for printing one run's labels from the rows the grid shows. */
export function buildRunLabelPayload(input: RunLabelInput): LabelPayload {
  const routed = isRoutedRunId(input.runId);
  return {
    bookDate: input.bookDate,
    sortMode: input.sortMode ?? 1,
    runName: input.runName ?? null,
    jobIds: routed ? toIdCsv(input.rows.map((r) => r.jobId)) : null,
    bulkJobIds: routed ? null : toIdCsv(input.rows.map((r) => r.bulkJobId)),
    clientIds: toIdCsv(input.clientIds ?? []),
    regionIds: toIdCsv(input.regionIds ?? []),
    speedIds: toIdCsv(input.speedIds ?? []),
  };
}

/** True when a run print has no ids to send. For a routed run that means
 *  nothing to print (sending no ids would fall back to the server-side
 *  route search, the pre-#855 behaviour). A bulk-form run with no rows
 *  still prints by run name, as it always has. */
export function runLabelPayloadIsEmpty(runId: number | null, payload: LabelPayload): boolean {
  return isRoutedRunId(runId) && payload.jobIds == null;
}

/** Payload for an explicit set of bulk jobs on a date (Print Manager). */
export function buildBulkJobsLabelPayload(
  bookDate: string,
  bulkJobIds: ReadonlyArray<number>,
  sortMode = 1,
): LabelPayload {
  return {
    bookDate,
    sortMode,
    runName: null,
    jobIds: null,
    bulkJobIds: toIdCsv(bulkJobIds),
    clientIds: null,
    regionIds: null,
    speedIds: null,
  };
}

/** #880: payloads for one Print Manager print. Bulk rows keep the payload
 *  above unchanged (Mode 4, which also expands multibox children). On-demand
 *  rows have bulkJobId 0 and go as a second payload by tucJob id, which
 *  GetBulkLabelsAsync turns into Mode 8. Two payloads rather than one mixed
 *  Mode 8 call because Mode 8 does not expand multibox children of named
 *  bulk jobs, so mixing would change what the bulk rows print. */
export function buildPrintManagerLabelPayloads(
  bookDate: string,
  rows: ReadonlyArray<LabelRow>,
  sortMode = 1,
): LabelPayload[] {
  const out: LabelPayload[] = [];
  const bulkIds = rows.map((r) => r.bulkJobId ?? 0).filter((id) => id > 0);
  if (bulkIds.length > 0) out.push(buildBulkJobsLabelPayload(bookDate, bulkIds, sortMode));
  const onDemandIds = toIdCsv(rows.filter((r) => !((r.bulkJobId ?? 0) > 0)).map((r) => r.jobId));
  if (onDemandIds) {
    out.push({
      bookDate, sortMode, runName: null, jobIds: onDemandIds, bulkJobIds: null,
      clientIds: null, regionIds: null, speedIds: null,
    });
  }
  return out;
}

/** Text for the toast when a label print fails. "Nothing to print" (the
 *  server's 422) is not an error and is shown as the server words it; any
 *  other failure keeps the "<prefix>: <real cause>" form from 1de3414. */
export const NO_LABELS_MESSAGE = 'No labels to print for this run.';

export function labelFailureText(prefix: string, message: string): string {
  return message.startsWith('No labels to print') ? message : `${prefix}: ${message}`;
}

// #309: which label job detail Print produces for the job it was handed.
//   LHP leg          -> /labels/lhp-jobs/{jobId} (bulk template, Mode 7)
//   LH1..LHn leg     -> LH_LEG_LABEL_KIND on the leg's own jobId
//   any other job    -> /labels/jobs/{jobId} (Mode 7)
//   no tucJob yet    -> /labels/bulk?bulkJobId= (Mode 2)

/** Open for Steve (G): the label an LH leg tab prints. Default is the
 *  label for the leg's jobId (Mode 7, i.e. the parent's item labels); 'lhp' would use the LHP label. */
export const LH_LEG_LABEL_KIND: 'job' | 'lhp' = 'job';

export type JobLabelTarget =
  | { kind: 'job' | 'lhp' | 'bulk'; id: number }
  | { kind: 'none' };

export function jobLabelTarget(job: {
  jobId?: number | null;
  bulkJobId?: number | null;
  jobNumber?: string | null;
}): JobLabelTarget {
  const jobId = job.jobId ?? 0;
  const bulkJobId = job.bulkJobId ?? 0;
  const jn = (job.jobNumber ?? '').trim().toUpperCase();
  if (jobId > 0) {
    if (jn.endsWith('LHP')) return { kind: 'lhp', id: jobId };
    if (/LH\d+$/.test(jn)) return { kind: LH_LEG_LABEL_KIND, id: jobId };
    return { kind: 'job', id: jobId };
  }
  if (bulkJobId > 0) return { kind: 'bulk', id: bulkJobId };
  return { kind: 'none' };
}
