import { buildQuery, request } from './api';
import type { BulkJob, JobFilters } from '../types';

interface BulkJobsResponse {
  bulkJobs: BulkJob[];
  maxJsonLength: number;
}

/**
 * Phase 3 perf: the 5 heavy display-only fields (Notes + tracking + POD
 * email/mobile) that were dropped from the /api/jobs list projection and
 * fetched lazily on JobDetail modal open.
 */
export interface JobDetailExtras {
  bulkJobId: number;
  notes: string | null;
  trackingEmail: string | null;
  trackingMobile: string | null;
  proofOfDeliveryEmail: string | null;
  proofOfDeliveryMobile: string | null;
  // Part 3 stop minutes (spec R1 and R3), per half: the rate's extra-charge
  // WaitTimeIncluded, else the service's pickup / delivery minutes, else
  // tblSetting.DefaultStopMinutes, else 5. The halves can differ when the
  // service sets them differently. Per job here so a list reload never rates
  // the whole day.
  pickupStopMinutes?: number;
  pickupStopMinutesSource?: StopMinutesSource;
  deliveryStopMinutes?: number;
  deliveryStopMinutesSource?: StopMinutesSource;
  // Set when the service is per piece: the count deliveryStopMinutes was multiplied by.
  deliveryStopPieces?: number | null;
}

export type StopMinutesSource = 'rate' | 'service' | 'default';

export const jobService = {
  getBulkJobs: (filters: JobFilters) =>
    request<BulkJobsResponse>(`/jobs${buildQuery({
      date: filters.date,
      clientIds: filters.clientIds.map(String),
      regionIds: filters.regionIds.map(String),
      ourRefs: filters.ourRefs,
      speeds: filters.speeds.map(String),
      // M3: ignored by the server while the tenant switch is off.
      branchIds: (filters.branchIds ?? []).map(String),
    })}`),

  getClientFilters: () =>
    request<{ response: { clients: { id: number; label: string }[] } }>('/jobs/filters/clients'),

  getOurRefs: (runDate: string) =>
    request<{ ourRefs: string[] }>(`/jobs/filters/refs${buildQuery({ runDate })}`),

  getMultiboxChildren: (parentJobId: number) =>
    request<{ response: number[] }>(`/jobs/${parentJobId}/multibox-children`),

  /**
   * Lazy-load Notes + Tracking + POD email/mobile for one job. These were
   * dropped from the /api/jobs list response for perf; JobDetail modal
   * fetches them on open via this call.
   */
  getDetail: (jobId: number) =>
    request<JobDetailExtras>(`/jobs/${jobId}/detail`),

  updateDetail: (jobId: number, field: string, value: string) =>
    request<{ response: string }>(`/jobs/${jobId}`, {
      method: 'PATCH',
      body: JSON.stringify({ jobId, field, value }),
    }),

  updateGps: (jobId: number, address: string, lat: string, lng: string, postCode: string) =>
    request<{ response: string }>(`/jobs/${jobId}/gps`, {
      method: 'PATCH',
      body: JSON.stringify({ jobId, address, lat, lng, postCode }),
    }),

  // Part 4 right-click "Treat as ...". null = auto (derive from coordinates),
  // 1 Delivery, 2 Pickup, 3 Both.
  updateStopKind: (jobId: number, stopKind: 1 | 2 | 3 | null) =>
    request<{ response: string }>(`/jobs/${jobId}/stop-kind`, {
      method: 'PATCH',
      body: JSON.stringify({ stopKind }),
    }),

  // Part 5 "Mark on dock" (true) / "Mark not on dock" (false).
  setDocked: (jobId: number, docked: boolean) =>
    request<{ response: string }>(`/jobs/${jobId}/dock`, {
      method: 'POST',
      body: JSON.stringify({ docked }),
    }),

  // Part 5 "Confirmed with customer": yyyy-mm-dd to set, null to clear.
  setCustomerConfirmed: (jobId: number, date: string | null) =>
    request<{ response: string }>(`/jobs/${jobId}/customer-confirmed`, {
      method: 'POST',
      body: JSON.stringify({ date }),
    }),

  bulkMove: (jobIds: number[], newDate: string, runName: string) =>
    request<{ response: unknown }>('/jobs/bulk-move', {
      method: 'POST',
      body: JSON.stringify({ jobIds, newDate, runName }),
    }),

  void: (jobIds: number[], isVoid: boolean, runDate: string) =>
    request<{ response: unknown }>('/jobs/void', {
      method: 'POST',
      body: JSON.stringify({ jobIds, isVoid, runDate }),
    }),

  syncHd: (runDate: string) =>
    request<{ response: { result: string; message: string | null } }>(
      `/jobs/sync-hd${buildQuery({ runDate })}`,
      { method: 'POST' }
    ),
};
