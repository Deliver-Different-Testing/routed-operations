import { buildQuery, request } from './api';
import type { JobFilters, Run } from '../types';

/** #1018 C2: POST /runs, /runs/with-jobs, /runs/{id}/assign-many and PUT /runs/{id} also
 *  return the runs they touched (null on failure, absent from older servers). */
interface SaveResponse {
  response: { result: string; message: string; runs?: Run[] | null };
}

interface RunsResponse {
  response: Run[];
  maxJsonLength: number;
}

export interface InsertOrUpdateRunBody {
  id: number | null;
  name: string;
  mins: number | null;
  kms: number | null;
  status: number | null;
  revenue: number | null;
  payout: number | null;
  courier: { courierId: number | null; courier: string | null } | null;
  courierPercent: string | null;
  googleRouteResponse: unknown;
  jobs: { bulkJobId: number; builderIndex: number | null; jobNumber: string | null }[];
  despatchDateTime?: string | null;
  // Optional routing fields (Plan §Phase 2 §6). Older clients can omit them
  // and the server keeps existing DB values.
  noReroute?: boolean;
  routingMode?: number;              // 0=A-B, 1=A-A, 2=FinishAtStop
  finishAtBulkJobId?: number | null;
}

export const runService = {
  getRuns: (filters: JobFilters) =>
    request<RunsResponse>(`/runs${buildQuery({
      date: filters.date,
      clientIds: filters.clientIds.map(String),
      regionIds: filters.regionIds.map(String),
      ourRefs: filters.ourRefs,
      speeds: filters.speeds.map(String),
    })}`),

  insertOrUpdate: (body: InsertOrUpdateRunBody) =>
    request<SaveResponse>('/runs', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  update: (id: number, body: InsertOrUpdateRunBody) =>
    request<SaveResponse>(`/runs/${id}`, {
      method: 'PUT',
      body: JSON.stringify(body),
    }),

  remove: (id: number) =>
    request<{ response: { result: string; message: string } }>(`/runs/${id}`, {
      method: 'DELETE',
    }),

  assignJob: (runId: number, jobId: number, fromRunId: number | null) =>
    request<{ response: { result: string; message: string } }>(`/runs/${runId}/assign`, {
      method: 'POST',
      body: JSON.stringify({ jobId, fromRunId, runId }),
    }),

  /** Create a run and assign its jobs in one server transaction. */
  createWithJobs: (body: InsertOrUpdateRunBody) =>
    request<SaveResponse>('/runs/with-jobs', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  /** Assign many jobs in one server transaction. `deleteRunId` makes it a
   *  merge: the source run is only deleted if every job moved. */
  assignJobs: (
    runId: number,
    jobs: { jobId: number; fromRunId: number | null }[],
    deleteRunId: number | null = null,
  ) =>
    request<SaveResponse>(`/runs/${runId}/assign-many`, {
      method: 'POST',
      body: JSON.stringify({ jobs, deleteRunId }),
    }),

  removeJob: (jobId: number) =>
    request<{ response: { result: string; message: string } }>(`/runs/jobs/${jobId}`, {
      method: 'DELETE',
    }),

  setJobStartEnd: (runId: number, jobId: number, opts: { isStart?: boolean; isEnd?: boolean }) =>
    request<{ response: { result: string; message: string } }>(`/runs/${runId}/jobs/${jobId}/start-end`, {
      method: 'POST',
      body: JSON.stringify({
        isStart: opts.isStart,
        isEnd: opts.isEnd,
      }),
    }),

  /** Part 3: the run's planned start ("HH:mm"), or null to clear. The
   *  server recalculates the run's estimates and returns the run. */
  setStartTime: (runId: number, startTime: string | null) =>
    request<SaveResponse>(`/runs/${runId}/start-time`, {
      method: 'PATCH',
      body: JSON.stringify({ startTime }),
    }),

  dispatch: (runs: InsertOrUpdateRunBody[]) =>
    request<{ response: { result: string; message: string | null }[] }>('/runs/dispatch', {
      method: 'POST',
      body: JSON.stringify({ runs }),
    }),

  dispatchJobs: (jobIds: number[], courierId: number | null, runName: string) =>
    request<{ response: { result: string; message: string | null }[] }>('/runs/dispatch-jobs', {
      method: 'POST',
      body: JSON.stringify({ jobIds, courierId, runName, status: 1 }),
    }),
};
