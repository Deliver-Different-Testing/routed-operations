// Route Viewer API client. Every backend endpoint under
// `/api/runviewer/*` returns the Style A response envelope
// `{ response: T }`, so this module unwraps once here to keep the
// consuming query hooks and components typed on the payload only.
//
// Kept flat (one module for all Route Viewer surfaces) rather than
// per-controller sub-modules - the Route Viewer contract is stable +
// small enough that one file scans faster than following imports across
// six. If it grows past ~500 lines, split by controller.

import { buildQuery, request } from './api';
import type { BranchFilterOptions } from '../lib/branchFilter';
import type { OverviewRow } from '../lib/overviewBranchGroups';
import type { LabelPayload } from '../lib/labelPrint';
import type { AssignmentOutcome } from '../lib/assignmentToast';
import type { CourierPosition } from '../lib/runDriverMarker';

// Row-shape mirrors of the C# DTOs. Match the JSON casing that Newtonsoft
// emits from RoutedOperations (camelCase by default; `area` stays
// lowercase per BulkRunDto contract).
export interface Lookup { id: number; label: string }
export interface SuburbLookup extends Lookup { alias?: string | null }
/** Region dropdown row. `active` mirrors tblBulkRegion.Active; missing reads as active. */
export interface RegionLookup extends Lookup { active?: boolean }

/** Sibling-job payload for the Related-tabs strip. Carries a full
 *  BulkJob snapshot so LH1/LH2/etc. legs (which have no tblBulkJob
 *  row and can't be fetched via the single-job endpoint) still
 *  render on click. */
export interface SiblingJob {
  jobId: number;
  bulkJobId: number;
  jobNumber: string | null;
  jobStatus: string | null;
  tabLabel: string;
  job: BulkJob | null;
}

export interface BulkRun {
  id: number;
  name: string | null;
  area: string | null;             // INTENTIONALLY lowercase per DTO
  suburbs: string | null;
  /** Concatenated pickup cities (LHP-pickup line 5). Populated on
   *  synthetic route-runs; empty on real-bulk. Feeds the Run List
   *  "From" column with legacy fallback: fromCities || suburbs || ''. */
  fromCities: string | null;
  /** LHP-destination depot name from tblBulkRegion. Populated on
   *  synthetic route-runs; empty on real-bulk. Feeds the Run List
   *  "To" column with legacy fallback: toLocationName || area || ''. */
  toLocationName: string | null;
  velocity: string | null;
  hashKey: string | null;
  status: string | null;
  jobs: number;
  incompleteJobs: number;
  totalPickup: number;
  incompletePickup: number;
  hasReturns: boolean;
  returnsTotal: number;
  isMissing: boolean;
  preAssigned: number;             // 0 / 1, NOT bool
  isActive: number;                // 0 / 1, NOT bool
  /** #311/#326: the courier this row stands for. A split run is one row
   *  per courier plus a null-courier row; identity = id + courierId +
   *  preAssigned (lib/runViewerSelection runRowKey). */
  courierId: number | null;
  courierName: string | null;
  courierCode: string | null;
  courierPercentageFormatted: string | null;
  courierOnlineStatus: string | null;
  courierOfflineMins: string | null;
  agentName: string | null;
  isNpAgent: boolean;
  /** Routes.OriginLatitude / OriginLongitude on synthetic route runs;
   *  null on real bulk runs. Centres the map on an empty run (M3).
   *  Optional so older fixtures and a pre-migration payload type-check. */
  originLatitude?: number | null;
  originLongitude?: number | null;
}

export interface BulkJob {
  bulkJobId: number;
  // tucJob.ucjbID - the LIVE job id (different from BulkJobID). 0 if
  // the bulk job hasn't been materialised into tucJob yet. Needed by
  // callers that hit SPs like RVW_stpJobSiblings that key off ucjbID.
  jobId: number;
  // Route master (route-pay job, not a delivery); shown greyed and labelled "Route pay".
  isRouteMaster?: boolean;
  jobNumber: string | null;
  jobStatus: string | null;
  clientCode: string | null;
  speedName: string | null;
  /** Short-code speed name emitted by the SPs (e.g. "CORT"). Distinct
   *  from speedName which is the long label. Run-jobs grid uses this. */
  speed: string | null;
  fromCompany: string | null;
  fromAddress: string | null;
  fromSuburb: string | null;
  toCompany: string | null;
  toAddress: string | null;
  toSuburb: string | null;
  bookDate: string | null;
  bookTime: string | null;
  pickupWindowStart: string | null;
  pickupWindowEnd: string | null;
  pickupWindow: string | null;
  pickedUp: string | null;
  dispatched: string | null;
  podTime: string | null;
  podName: string | null;
  amount: number | null;
  courierId: number | null;
  courierName: string | null;
  courierCode: string | null;
  contact: string | null;
  phone: string | null;
  deliverToContact: string | null;
  deliverToPhone: string | null;
  trackingEmail: string | null;
  proofOfDeliveryMobile: string | null;
  proofOfDeliveryEmail: string | null;
  notes: string | null;
  deliveryNotes: string | null;
  labelNotes: string | null;
  size: string | null;
  qty: number | null;
  weight: number | null;
  speedId: number | null;
  ourRef: string | null;
  refA: string | null;
  refB: string | null;
  runName: string | null;
  runOrder: number | null;
  bulkRunId: number | null;
  multiboxParentId: number | null;
  /** True when the row is a multibox parent (BulkJobDto.MultiBox). Set
   *  by RVW_stpPrintJobsV2 for parent rows so the Print Manager grid can
   *  render the expand chevron. Children are fetched lazily via the
   *  `/runviewer/jobs/print-children` endpoint. */
  multiBox?: boolean;
  parentJobId: number | null;
  regionId: number | null;
  regionName: string | null;
  agentName: string | null;
  agentType: string | null;
  isNpAgent: boolean;
  // Backend BulkJobDto sends lat/lng as decimal, which serialises to
  // JSON number. Accept both string + number for defence.
  pickUpLatitude: number | string | null;
  pickUpLongitude: number | string | null;
  deliveryLatitude: number | string | null;
  deliveryLongitude: number | string | null;
  toLat: number | null;
  toLng: number | null;
  // Postcodes for pickup + delivery. int? on server.
  fromPostCode: number | null;
  toPostCode: number | null;
  // Pickup + delivery city labels (separate from suburb - legacy Run
  // Jobs grid shows City as a distinct column).
  fromCity: string | null;
  toCity: string | null;
  /** Pre-formatted tracking URL for the job's Track-It link.
   *  Populated by RVW_stpBulkJob / RVW_stpBulkRunJobs via
   *  BulkJobDto.TrackingLink. Null when the SP row has no link. */
  trackingLink?: string | null;
  /** True when the client has an intel record on file for the
   *  delivery mobile. Drives the Client Intel jump icon on the
   *  Detail header (only rendered when true). */
  clientIntel?: boolean;
  /** Route Builder Part 5: raw job status facts from RVW_stpBulkRunJobs
   *  (lib/jobDockState.ts derives the state). Absent on other SPs. */
  onHold?: boolean | null;
  /** tblBulkJob.StopKind (1 delivery, 2 pickup, 3 both; null = derive),
   *  from RVW_stpBulkRunJobs. Read by lib/stopKind.ts. */
  stopKind?: number | null;
  dockedManualAt?: string | null;
  customerConfirmedDate?: string | null;
  piecesTotal?: number | null;
  piecesDocked?: number | null;
  /** Part 3: saved run estimate, naive tenant-local "yyyy-MM-ddTHH:mm:ss". */
  estArrival?: string | null;
  estWindowStart?: string | null;
  estWindowEnd?: string | null;
}

export interface RunFilters {
  runDate: string;                     // yyyy-MM-dd
  clientId?: number | null;
  clientIds?: number[];
  regionIds?: number[];
  speedIds?: number[];
  group?: 'Combined' | 'Inbound' | 'Outbound';
  /** Branch filter (M3). Only sent when the Branch control is shown; [] = all. */
  branchIds?: number[];
}

function toCsv(ids: number[] | undefined): string | undefined {
  return ids && ids.length > 0 ? ids.join(',') : undefined;
}

async function unwrap<T>(url: string): Promise<T> {
  const wrapped = await request<{ response: T }>(url);
  return wrapped.response;
}

async function unwrapPost<T>(url: string, body: unknown): Promise<T> {
  const wrapped = await request<{ response: T }>(url, {
    method: 'POST',
    body: JSON.stringify(body),
  });
  return wrapped.response;
}

export const routeViewerService = {
  // -----------------------------------------------------------------
  // Filters
  // -----------------------------------------------------------------
  /** Client dropdown lookup. The SP `RVW_stpBulkClients` narrows the
   *  list to what the caller's contact may see; the server takes that
   *  contact from the session ContactID claim, never from the request. */
  getClients: (runDate: string) =>
    unwrap<Lookup[]>(`/runviewer/filters/clients${buildQuery({ runDate })}`),

  getSpeeds: (runDate: string) =>
    unwrap<Lookup[]>(`/runviewer/filters/speeds${buildQuery({ runDate })}`),

  /** Region dropdown. `branchIds` narrows to those branches' depots plus
   *  depots with no branch (decision Q4); ignored server-side when the
   *  tenant's Branch filter switch is off. */
  getRegions: (runDate: string, branchIds?: number[]) =>
    unwrap<RegionLookup[]>(`/runviewer/filters/regions${buildQuery({ runDate, branchIds: toCsv(branchIds) })}`),

  /** Branch dropdown (M3). `{ enabled, response }`: enabled = the tenant's
   *  RouteViewer.BranchFilter switch; the list is the caller's branches. A
   *  missing `enabled` (older server) reads as off. */
  getBranches: async (): Promise<BranchFilterOptions> => {
    const r = await request<{ enabled?: boolean; response?: Lookup[] }>('/runviewer/filters/branches');
    return r.enabled === true
      ? { enabled: true, options: (r.response ?? []).map((b) => ({ id: b.id, label: b.label })) }
      : { enabled: false, options: [] };
  },

  getSuburbs: () => unwrap<SuburbLookup[]>('/runviewer/filters/suburbs'),

  getTopUpServices: () => unwrap<Lookup[]>('/runviewer/filters/topup-services'),

  // -----------------------------------------------------------------
  // Runs
  // -----------------------------------------------------------------
  getRuns: (filters: RunFilters) =>
    unwrap<BulkRun[]>(
      `/runviewer/runs${buildQuery({
        runDate: filters.runDate,
        clientId: filters.clientId ?? undefined,
        clientIds: toCsv(filters.clientIds),
        regionIds: toCsv(filters.regionIds),
        speedIds: toCsv(filters.speedIds),
        group: filters.group,
        branchIds: toCsv(filters.branchIds),
      })}`,
    ),

  /** Middle-pane Run Jobs fetch. `filters` mirrors the filter panel so
   *  RVW_stpBulkRunJobs applies the same tenant-scoped region / speed /
   *  client narrowing that RVW_stpBulkRuns_2 (Run List) already uses.
   *  Legacy homeControl.js:1273 passes these; without them the SP
   *  receives NULL for every scoping param and returns rows outside the
   *  currently-selected region (e.g. Reno LHPs surfacing under a
   *  Burbank-only region filter). Backend contract is
   *  `BulkRunJobsRequest`: RegionIds / SpeedIds / ClientIds are
   *  comma-separated int strings; ClientId is a single id override. */
  getRunJobs: (
    runId: number,
    runDate: string,
    filters?: {
      group?: string;
      regionIds?: number[];
      speedIds?: number[];
      clientIds?: number[];
      clientId?: number | null;
      courierId?: number | null;
      preAssigned?: boolean;
      /** #311/#326: the NULL-courier row of a split run. */
      unassignedOnly?: boolean;
      /** Branch filter (M3): only the Run Jobs grid sends it. Run-level
       *  actions (assign, transfer) act on the whole run (decision Q3). */
      branchIds?: number[];
    },
  ) =>
    unwrap<BulkJob[]>(
      `/runviewer/runs/${runId}/jobs${buildQuery({
        runDate,
        group: filters?.group,
        regionIds: toCsv(filters?.regionIds),
        speedIds: toCsv(filters?.speedIds),
        clientIds: toCsv(filters?.clientIds),
        clientId: filters?.clientId ?? undefined,
        courierId: filters?.courierId ?? undefined,
        preAssigned: filters?.preAssigned ? 'true' : undefined,
        unassignedOnly: filters?.unassignedOnly ? 'true' : undefined,
        branchIds: toCsv(filters?.branchIds),
      })}`,
    ),

  getJobSiblings: (jobId: number) =>
    unwrap<SiblingJob[]>(`/runviewer/runs/job-siblings${buildQuery({ jobId })}`),

  /** Region roll-up used by the Home Overview box. Backend calls
   *  `RVW_stpRunOverview` (NOT `RVW_stpBulkRuns_2` - different SP,
   *  different projection) which returns SortScan / RunScan / PickedUp
   *  / ToDo / Total per region. Row click narrows the region filter.
   *
   *  `filters` forwards the same client / speed / region scope the
   *  filter panel sends to the Run List (RegionOverviewRequest DTO
   *  fields). Without them the SP receives NULL for scoping params and
   *  returns tenant-wide totals - the totals bar then disagrees with
   *  the filtered Run List below it. Legacy homeService.js:135
   *  passes them. */
  getRegionOverview: (
    runDate: string,
    filters?: {
      group?: string;
      clientIds?: number[];
      speedIds?: number[];
      regionIds?: number[];
    },
  ) =>
    // M4: rows carry branchId / branchName when the server groups by branch
    // (switch on, 2+ branches). The Branch selection is never sent (Q2).
    unwrap<OverviewRow[]>(
      `/runviewer/runs/overview${buildQuery({
        runDate,
        group: filters?.group,
        clientIds: toCsv(filters?.clientIds),
        speedIds: toCsv(filters?.speedIds),
        regionIds: toCsv(filters?.regionIds),
      })}`,
    ),

  // -----------------------------------------------------------------
  // Jobs
  // -----------------------------------------------------------------
  getBulkJob: (bulkJobId: number) =>
    unwrap<BulkJob>(`/runviewer/jobs/${bulkJobId}`),

  searchByJobNumber: (jobNumber: string) =>
    unwrap<BulkJob[]>(`/runviewer/jobs/search${buildQuery({ jobNumber })}`),

  getJobItems: (bulkJobId: number) =>
    unwrap<Array<{ barcode: string; description: string | null; scanned: boolean }>>(
      `/runviewer/jobs/items${buildQuery({ bulkJobId })}`,
    ),

  /** Full per-item barcode rows for Bulk-mode Scan Manager grandchild
   *  expansion. Wraps GET /runviewer/jobs/items which fires
   *  RVW_stpJobItems. Shape mirrors JobItemDto exactly - the older
   *  getJobItems above is a lossy view kept for a caller that only
   *  cares about barcode/scanned. */
  getBulkJobItems: (bulkJobId: number, runDate?: string) =>
    unwrap<Array<{
      bulkJobItemId: number;
      bulkJobId: number;
      barcode: string | null;
      itemName: string | null;
      weight: number | null;
      length: number | null;
      height: number | null;
      depth: number | null;
      sortScanned: boolean;
      runScanned: boolean;
      pickScanned: boolean;
      invalidPickScanned: boolean;
      transferScanned: boolean;
      transitScanned: boolean;
    }>>(`/runviewer/jobs/items${buildQuery({ bulkJobId, runDate })}`),

  /** Returns an array of base64-encoded JPEG bytes (System.Text.Json
   *  serialises `List<byte[]>` as array-of-base64-strings). Frontend
   *  wraps each entry in a `data:image/jpeg;base64,` src to render. */
  getPodPhotos: (bulkJobId: number) =>
    unwrap<string[]>(`/runviewer/jobs/pod-photos${buildQuery({ bulkJobId })}`),

  /** Cheetah R4: POD media by tucJob id across the job family (parent +
   *  child legs), for jobs with no bulkJobId (CAPS route jobs). `data` is
   *  base64; `kind` is "Delivery photo", "Signature" or "Pickup photo". */
  getPodMedia: (jobId: number) =>
    unwrap<Array<{ jobId: number; jobNumber: string | null; kind: string; data: string }>>(
      `/runviewer/jobs/pod-media${buildQuery({ jobId })}`,
    ),

  // -----------------------------------------------------------------
  // Couriers
  // -----------------------------------------------------------------
  getActiveCouriers: (runDate: string) =>
    unwrap<Array<{ courierId: number; code: string | null; name: string }>>(
      `/runviewer/couriers${buildQuery({ runDate })}`,
    ),

  // Backend CourierDto.Code is `string?` - some tenants have couriers
  // with a null tucCourier.Code (medical-prod dev / test rows). The
  // AssignRouteDialog picker guards on this to avoid rendering
  // "Name (null)".
  searchCouriers: (q: string) =>
    unwrap<Array<{ courierId: number; code: string | null; name: string }>>(
      `/runviewer/couriers/search${buildQuery({ q })}`,
    ),

  /** LIKE-typeahead over agents / network-partners for the Assign Route
   *  dialog Agent + NP buckets. Wraps
   *  GET /runviewer/jobs/{jobId}/assignable-targets/agents.
   *  `isNetworkPartner` toggles which slice of tucAgents is returned
   *  (false = Agent bucket, true = NP bucket) - same DTO shape either
   *  way. `jobId` is required by the backend NP scope guard; callers
   *  without a specific anchor job pass 0 (guard no-ops for admin scope,
   *  which is the only scope that ever hits agent/NP - NP-scoped users
   *  see the courier-only variant of the dialog). */
  searchAgents: (jobId: number, q: string, isNetworkPartner: boolean, limit = 200) =>
    unwrap<Array<{ id: number; name: string | null; hint: string | null }>>(
      `/runviewer/jobs/${jobId}/assignable-targets/agents${buildQuery({
        q,
        isNetworkPartner: String(isNetworkPartner),
        limit,
      })}`,
    ),

  /** Single-courier GPS position for the current job (25s poll on
   *  Mobile Job Detail). Returns null when no fix on file. */
  getCourierPosition: (jobId: number) =>
    unwrap<{ courierId: number; courierCode: string | null; latitude: number | null; longitude: number | null; timestamp: string | null } | null>(
      `/runviewer/couriers/position${buildQuery({ jobId })}`,
    ),

  /** Bounding-box query for the "All Couriers" map toggle. Returns every
   *  active courier with a GPS ping inside the given lat/lng envelope,
   *  plus their vehicle type + code for the flag label. Wraps
   *  RVW_stpCourierPositions_Envelope via GET /runviewer/couriers/available. */
  getAvailableCouriers: (bounds: { minLng: number; minLat: number; maxLng: number; maxLat: number }) =>
    unwrap<Array<{
      courierId: number;
      courierCode: string | null;
      vehicleType: string | null;
      latitude: number | null;
      longitude: number | null;
      timestamp: string | null;
    }>>(
      `/runviewer/couriers/available${buildQuery({
        minLng: bounds.minLng,
        minLat: bounds.minLat,
        maxLng: bounds.maxLng,
        maxLat: bounds.maxLat,
      })}`,
    ),

  /** Cheetah R3: one courier's latest GPS fix today, so the selected
   *  run's driver shows on the map even when the envelope set lacks them.
   *  Null when there is no fix. Wraps RVW_stpCourierLastPosition. */
  getCourierLastPosition: (courierId: number) =>
    unwrap<CourierPosition | null>(
      `/runviewer/couriers/last-position${buildQuery({ courierId })}`,
    ),

  // -----------------------------------------------------------------
  // Scans / events
  // -----------------------------------------------------------------
  /** Detail-box scan history. The selected id is a tblBulkJob.BulkJobId;
   *  the server resolves job number + book date from it (the old `jobId`
   *  query param was not bound by the API, so the box was always empty). */
  getScanDetail: (bulkJobId: number | { scan: string; runDate?: string }, runDate?: string) =>
    unwrap<Array<{
      scanId?: number;
      scanDateTime?: string | null;
      scanDetail?: string | null;
      courier?: string | null;
      isNpAgent?: boolean;
      // 2026-07-02 extended context columns (BulkScanDetailDto).
      leg?: string | null;
      location?: string | null;
      tote?: string | null;
      run?: string | null;
      /** JSON string of piece barcodes; parsed per-row in RvScanDetailBox. */
      itemLabels?: string | null;
      role?: string | null;
      // Fallback aliases from earlier SP shapes.
      time?: string;
      scanType?: string;
      courierName?: string;
    }>>(
      `/runviewer/scans/detail${buildQuery(
        typeof bulkJobId === 'number'
          // #1134 N1: send the picker date so the scan window starts at the
          // run date, as legacy loadScanDetailForJob does (homeControl.js:298);
          // without it the server falls back to the job's BookDate.
          ? { bulkJobId, runDate }
          // Jobs with no tblBulkJob row (linehaul master / LH legs): the
          // server resolves the root job from the job number.
          : { scan: bulkJobId.scan, runDate: bulkJobId.runDate },
      )}`,
    ),

  /** Print Manager grid. Wraps RVW_stpPrintJobsV2 via
   *  GET /runviewer/jobs/print-list. Emits full BulkJob shape so the
   *  Print Manager UI has access to Speed / RefA / RefB / OurRef /
   *  Mobile / Email / Notes for column display and free-text search.
   *  regionIds / clientIds filters are optional. */
  getPrintJobList: (
    runDate: string,
    opts?: { clientId?: number | null; clientIds?: number[]; regionIds?: number[]; includeOnDemand?: boolean },
  ) =>
    unwrap<BulkJob[]>(
      `/runviewer/jobs/print-list${buildQuery({
        runDate,
        clientId: opts?.clientId ?? undefined,
        clientIds: toCsv(opts?.clientIds),
        regionIds: toCsv(opts?.regionIds),
        // #880: only sent when on, so the default request is unchanged.
        includeOnDemand: opts?.includeOnDemand ? 'true' : undefined,
      })}`,
    ),

  /** Multibox child rows for a Print Manager parent. Wraps
   *  RVW_stpPrintJobChildren via GET /runviewer/jobs/print-children.
   *  Fetched lazily on chevron click and cached client-side so a
   *  second toggle is UI-only. */
  getPrintJobChildren: (bulkJobId: number, runDate?: string) =>
    unwrap<BulkJob[]>(
      `/runviewer/jobs/print-children${buildQuery({ bulkJobId, runDate })}`,
    ),

  /** Bulk-mode Scan Manager grid. Wraps RVW_stpScanJobs.
   *  Tri-state Sort/Run flags plus binary Pick/InvalidPick/Transfer/Transit.
   *  Filter arrays forward to backend so the SP applies the filter at
   *  source rather than the client dropping rows post-fetch. */
  getBulkScanJobs: (
    runDate: string,
    clientIds?: number[],
    regionIds?: number[],
    speedIds?: number[],
  ) =>
    unwrap<Array<{
      bulkJobId: number;
      bulkParentId: number | null;
      jobNumber: string | null;
      clientCode: string | null;
      deliveryDate: string | null;
      readyTime: string | null;
      toAddress: string | null;
      items: number;
      sortScanned: number;
      runScanned: number;
      pickScanned: number;
      invalidPickScanned: number;
      transferScanned: number;
      transitScanned: number;
    }>>(`/runviewer/scans${buildQuery({
      runDate,
      clientIds: (clientIds ?? []).join(',') || undefined,
      regionIds: (regionIds ?? []).join(',') || undefined,
      speedIds: (speedIds ?? []).join(',') || undefined,
    })}`),

  /** Routed-mode Scan Manager grid. Legs is a JSON string per-row. */
  getRoutedScanJobs: (
    runDate: string,
    clientIds?: number[],
    regionIds?: number[],
    speedIds?: number[],
  ) =>
    unwrap<Array<{
      jobId: number;
      bulkJobId: number;
      jobNumber: string | null;
      clientCode: string | null;
      toAddress: string | null;
      suburb: string | null;
      companyName: string | null;
      stage: string | null;
      currentLeg: string | null;
      itemCount: number;
      scannedItems: number;
      expectedItems: number;
      legs: string | null;
      hasShort: boolean;
      isDivergent: boolean;
    }>>(`/runviewer/scans/routed${buildQuery({
      runDate,
      clientIds: (clientIds ?? []).join(',') || undefined,
      regionIds: (regionIds ?? []).join(',') || undefined,
      speedIds: (speedIds ?? []).join(',') || undefined,
    })}`),

  /** Close a CS event. */
  closeEvent: (eventId: number, closedBy: string) =>
    unwrapPost<string>(`/runviewer/events/${eventId}/close`, { closedBy }),

  /** Prepend a threaded reply to a CS event's Notes field. */
  addEventReply: (eventId: number, note: string, userName: string) =>
    unwrapPost<string>(`/runviewer/events/${eventId}/reply`, { note, userName }),

  /** Generate a shareable direct link for a CS event. Server returns
   *  "Link Declined" when the target client has notifications marked
   *  Internal (legacy behaviour); callers should gate the UI on the
   *  event's internal flag before invoking. */
  generateDirectLink: (eventId: number, clientId: number) =>
    unwrap<{ url: string | null }>(
      `/runviewer/events/direct-link${buildQuery({ eventId, clientId })}`,
    ),

  /** Admin bulk-purge of missing-scan LHP / DEL child rows for a
   *  run-date + filter slice. Wraps POST /runviewer/scans/remove-missing
   *  which fires RVW_stpRemoveMissingScanJobs server-side. */
  removeMissingScanJobs: (payload: {
    runDate?: string | null;
    clientId?: number | null;
    clientIds?: string | null;
    regionIds?: string | null;
    speedIds?: string | null;
  }) => unwrapPost<string>('/runviewer/scans/remove-missing', payload),

  /** Item-progress rows for a routed shipment. Grouped client-side by
   *  itemBarcode to build the per-item leg-track mini display. */
  getItemProgress: (rootJobId: number) =>
    unwrap<Array<{
      jobId: number;
      itemBarcode: string | null;
      leg: string | null;
      state: string | null;
      tote: string | null;
      isCurrent: boolean;
      scanTime: string | null;
    }>>(`/runviewer/scans/item-progress${buildQuery({ rootJobId })}`),

  /** Scan-panel detail rows (Bulk mode) by rootJobId / scan string. */
  getScanDetailRows: (runDate: string, scan?: string, rootJobId?: number) =>
    unwrap<Array<{
      scanId: number;
      scanDateTime: string | null;
      scanDetail: string | null;
      courier: string | null;
      isNpAgent: boolean;
      leg: string | null;
      location: string | null;
      tote: string | null;
      run: string | null;
      itemLabels: string | null;
      role: string | null;
    }>>(`/runviewer/scans/detail${buildQuery({ runDate, scan, rootJobId })}`),

  getEvents: (runDate: string, includeClosed = false) =>
    unwrap<Array<{ eventId: number; jobNumber: string; createdByName: string; notes: string; closed: boolean }>>(
      `/runviewer/events${buildQuery({
        runDate,
        includeClosed: String(includeClosed),
      })}`,
    ),

  // -----------------------------------------------------------------
  // Assignment (P6)
  // -----------------------------------------------------------------
  /** POST /api/runviewer/jobs/assign - shape matches the backend
   *  BulkAssignRequest DTO exactly: `targetType` is one of "Courier" |
   *  "Agent" | "NetworkPartner"; `targetId` is the corresponding
   *  tucCourier.uccrID or tucAgents.UcagId. Backend returns
   *  BulkAssignmentResult { succeeded, failed, errors, targetType,
   *  targetId, displayName }. */
  assignRoute: (payload: {
    jobIds: number[];
    targetType: 'Courier' | 'Agent' | 'NetworkPartner';
    targetId: number;
  }) => unwrapPost<AssignmentOutcome & {
    errors: string[];
    targetType: string;
    targetId: number;
    displayName: string | null;
  }>('/runviewer/jobs/assign', payload),

  /** Linehaul region overview roll-up. Wraps
   *  `RVW_stpLinehaulOverview` (has Pallet column absent from the Home
   *  variant). NP-scoped server-side. */
  getLinehaulOverview: (runDate: string, clientIds?: string, speedIds?: string, branchIds?: number[]) =>
    unwrap<Array<{
      regionId: number;
      region: string | null;
      total: number;
      sortScan: number;
      runScan: number;
      pickedUp: number;
      toDo: number;
      percent: number;
      class: string | null;
      pallet: string | null;
      active: boolean;
    }>>(`/runviewer/runs/linehaul/overview${buildQuery({ runDate, clientIds, speedIds, branchIds: toCsv(branchIds) })}`),

  /** tucJob ids the Linehaul run-level Assign sends: today's master
   *  job(s) first, then the legs stamped with the run. */
  getLinehaulAssignableJobIds: (linehaulRunId: number, runDate: string) =>
    unwrap<number[]>(
      `/runviewer/runs/linehaul/${linehaulRunId}/assignable-jobs${buildQuery({ runDate })}`,
    ),

  /** Today's job(s) from a linehaul run's master booking, as detail rows.
   *  bulkJobId is 0 when the job has no tblBulkJob row. */
  getLinehaulMasterJobs: (linehaulRunId: number, runDate: string) =>
    unwrap<BulkJob[]>(
      `/runviewer/runs/linehaul/${linehaulRunId}/master-jobs${buildQuery({ runDate })}`,
    ),

  /** Linehaul jobs for a run (used by the expandable Linehaul sub-panel).
   *  Wraps RVW_stpLineHaulJobs (depotId + name required). `scanHistory`
   *  is a JSON string (array of { ScanDateTime, ScanType, Courier }, most
   *  recent first, capped at 20). Empty JSON array (`[]`) when the parent
   *  job has no scans in the last 3 days. Consumed by the Linehaul jobs
   *  table Scanned cell which parses per row and renders one chip per
   *  entry. */
  getLinehaulJobs: (depotId: number, name: string, runDate: string, branchIds?: number[]) =>
    unwrap<Array<{
      bulkJobId: number;
      jobId: number;
      jobNumber: string | null;
      clientCode: string | null;
      toAddress: string | null;
      pallet: string | null;
      qty: number | null;
      pickedUp: string | null;
      scanHistory: string | null;
    }>>(`/runviewer/jobs/linehaul${buildQuery({ depotId, name, runDate, branchIds: toCsv(branchIds) })}`),

  /** Linehaul run list. Wraps RVW_stpLineHaulRuns. speedIds is passed
   *  through when set - backend already accepts it on LinehaulRunListRequest
   *  so this is a service-only wiring, no controller change. */
  getLinehaulRuns: (
    runDate: string,
    clientIds?: number[],
    fromRegionIds?: number[],
    regionIds?: number[],
    speedIds?: number[],
    branchIds?: number[],
  ) =>
    unwrap<Array<{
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
    }>>(`/runviewer/runs/linehaul${buildQuery({
      runDate,
      clientIds: (clientIds ?? []).join(',') || undefined,
      fromRegionIds: (fromRegionIds ?? []).join(',') || undefined,
      regionIds: (regionIds ?? []).join(',') || undefined,
      speedIds: (speedIds ?? []).join(',') || undefined,
      branchIds: toCsv(branchIds),
    })}`),

  /** Pre-assign an entire run to a courier. Backs the drag-drop
   *  courier-onto-run flow (audit item 13). Pass the previous courier
   *  code (if any) so only that driver's jobs move.
   *  Normal run: RVW_stpPreAssignRun, status 18, nothing sent; returns "ok".
   *  Route run (runId < 0): the server runs RVW_stpTransferRun, which takes
   *  the jobs off the old driver and sends them to the new one, and returns
   *  the per-job counts for the toast (Cheetah F1). */
  // Cheetah R2: runDate (yyyy-MM-dd) is required by the server when runId
  // is negative (a CAPS route run, -RouteId); it is ignored for real runs.
  preAssignRun: (runId: number, toCourierCode: string, fromCourierCode?: string | null, runDate?: string) =>
    unwrapPost<AssignmentOutcome | string>('/runviewer/jobs/preassign-run', {
      runId,
      toCourierCode,
      fromCourierCode: fromCourierCode ?? null,
      ...(runDate ? { runDate } : {}),
    }),

  /** Bulk-transfer every job on a run from one courier to another.
   *  Wraps RVW_stpTransferRun. Different from preAssignRun: this
   *  actually moves the jobs, not just pre-assigns. */
  transferRun: (runId: number, toCourierCode: string, fromCourierCode?: string | null, runDate?: string) =>
    unwrapPost<string>('/runviewer/jobs/transfer-run', {
      runId,
      toCourierCode,
      fromCourierCode: fromCourierCode ?? null,
      ...(runDate ? { runDate } : {}),
    }),

  /** Release To Courier: sends the run's pre-assigned jobs to the
   *  courier's phone (status 18 -> 0, courier kept). Wraps RVW_stpReleaseRun. */
  releaseRun: (runId: number, courierCode: string, runDate?: string) =>
    unwrapPost<string>('/runviewer/jobs/release-run', { runId, courierCode, ...(runDate ? { runDate } : {}) }),

  /** Hard unassign a courier from a run. Wraps RVW_stpUnAssignRun. */
  unassignRun: (runId: number, courierCode: string, runDate?: string) =>
    unwrapPost<string>('/runviewer/jobs/unassign-run', { runId, courierCode, ...(runDate ? { runDate } : {}) }),

  // -----------------------------------------------------------------
  // Job actions (T1.b endpoints wrapping RVW_stp* mutation SPs)
  // Every action returns { response: 'ok' } on 200; NP scope violation
  // surfaces as 403 which the fetch wrapper turns into a thrown
  // ApiError with the SP-emitted message.
  // -----------------------------------------------------------------
  activateJob: (jobId: number) => unwrapPost<string>('/runviewer/jobs/activate', { jobId }),
  pickupJob: (jobId: number) => unwrapPost<string>('/runviewer/jobs/pickup', { jobId }),
  missingJob: (jobId: number) => unwrapPost<string>('/runviewer/jobs/missing', { jobId }),
  completeJob: (jobId: number, podName: string, completedTime?: string | null) =>
    unwrapPost<string>('/runviewer/jobs/complete', { jobId, podName, completedTime }),
  // #320: closes a Missing job as Undeliverable. updated false = the job was
  // no longer Missing (RVW_stpMarkJobLost changed nothing).
  markJobLost: (jobId: number) =>
    unwrapPost<{ updated: boolean }>('/runviewer/jobs/mark-lost', { jobId }),
  lmcJob: (jobId: number, bulkJobId: number, fromCourierCode: string) =>
    unwrapPost<string>('/runviewer/jobs/lmc', { jobId, bulkJobId, fromCourierCode }),
  releaseJob: (jobId: number) => unwrapPost<string>('/runviewer/jobs/release', { jobId }),
  transferJob: (jobId: number, fromCourierCode: string, toCourierCode: string) =>
    unwrapPost<string>('/runviewer/jobs/transfer-courier', { jobId, fromCourierCode, toCourierCode }),
  sendSmsToJob: (jobId: number, mobile: string, message: string) =>
    unwrapPost<string>('/runviewer/jobs/send-sms', { jobId, mobile, message }),

  /** Broadcast SMS to every driver on a run. Wraps RVW_stpMessageRun. */
  sendSmsToRun: (runId: number, message: string) =>
    unwrapPost<string>('/runviewer/jobs/send-sms-run', { runId, message }),
  cancelJobs: (bulkJobIds: number[]) =>
    unwrapPost<string>('/runviewer/jobs/cancel', { bulkJobIds }),
  moveJobsBackToRunBuilder: (bulkJobIds: number[], newDateTime: string, newSpeed: number, voidOriginal: boolean) =>
    unwrapPost<string>('/runviewer/jobs/move-back-to-runbuilder', {
      bulkJobIds, newDateTime, newSpeed, void: voidOriginal,
    }),
  addJobNote: (jobId: number, notes: string) =>
    unwrapPost<string>('/runviewer/jobs/add-note', { jobId, notes }),
  addBulkJobNote: (bulkJobId: number, notes: string) =>
    unwrapPost<string>('/runviewer/jobs/add-bulk-note', { bulkJobId, notes }),

  /** Wraps POST /runviewer/labels/bulk-jobs and returns the raw PDF as
   *  a Blob so the caller can `window.open(URL.createObjectURL(blob))`.
   *  Used by every label button (Print Run, run toolbar tag icon, Utility
   *  menu Labels, Print Manager); build the body with lib/labelPrint.ts.
   *  The backend's LabelPdfAsync returns FileContentResult with
   *  Content-Type=application/pdf; the shared `request()` wrapper
   *  assumes JSON and would trip on the binary body, so this method
   *  fetches directly and preserves the CSRF header the wrapper
   *  normally sets. On failure the server's message is thrown, e.g. the
   *  422 "No labels to print for this run (...)" (ticket #855). */
  printRunLabelsPdf: async (payload: LabelPayload): Promise<Blob> => {
    const res = await fetch('/api/runviewer/labels/bulk-jobs', {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
      },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      // Surface a server-provided message so the toast can name
      // the failure (proxy-not-configured 501, legacy 500, etc.).
      const body = await res.json().catch(() => ({}));
      const msg = body?.message ?? body?.messages?.[0]?.message ?? `HTTP ${res.status}`;
      throw new Error(msg);
    }
    return res.blob();
  },

  /** Wraps GET /runviewer/labels/jobs/{jobId} (single-job Mode 1
   *  tucJob label) and returns the PDF as a Blob. Matches legacy
   *  printLabel mode=1 / mode=2. Same reason as `printRunLabelsPdf`
   *  for bypassing the JSON request wrapper. */
  printSingleJobLabelPdf: async (jobId: number): Promise<Blob> => {
    const res = await fetch(`/api/runviewer/labels/jobs/${jobId}`, {
      method: 'GET',
      credentials: 'same-origin',
      headers: {
        'X-Requested-With': 'XMLHttpRequest',
      },
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      const msg = body?.message ?? body?.messages?.[0]?.message ?? `HTTP ${res.status}`;
      throw new Error(msg);
    }
    return res.blob();
  },

  /** Wraps GET /runviewer/labels/lhp-jobs/{jobId} (LHP leg label on the
   *  bulk template, Mode 1). LHP jobs have no tblBulkJob row (#309). */
  printLhpJobLabelPdf: async (jobId: number): Promise<Blob> => {
    const res = await fetch(`/api/runviewer/labels/lhp-jobs/${jobId}`, {
      method: 'GET',
      credentials: 'same-origin',
      headers: {
        'X-Requested-With': 'XMLHttpRequest',
      },
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      const msg = body?.message ?? body?.messages?.[0]?.message ?? `HTTP ${res.status}`;
      throw new Error(msg);
    }
    return res.blob();
  },

  /** Wraps GET /runviewer/labels/bulk?bulkJobId= (single bulk-job
   *  Mode 2 label, server-default template) and returns the PDF as a
   *  Blob. Route Builder jobs have no tucJob id yet, so they print via
   *  this rather than `printSingleJobLabelPdf`. */
  printBulkJobLabelPdf: async (bulkJobId: number): Promise<Blob> => {
    const res = await fetch(`/api/runviewer/labels/bulk?bulkJobId=${bulkJobId}`, {
      method: 'GET',
      credentials: 'same-origin',
      headers: {
        'X-Requested-With': 'XMLHttpRequest',
      },
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      const msg = body?.message ?? body?.messages?.[0]?.message ?? `HTTP ${res.status}`;
      throw new Error(msg);
    }
    return res.blob();
  },

  /** Email a POD photo to an operator-provided address. Proxies to
   *  the legacy /Home/SendPOD endpoint via the same env-var-gated
   *  proxy the label endpoints use. */
  sendPodEmail: (bulkJobId: number, toEmail: string) =>
    unwrapPost<string>(`/runviewer/jobs/${bulkJobId}/send-pod?toEmail=${encodeURIComponent(toEmail)}`, {}),

  /** Client Intel lookup by mobile number. Wraps RVW_stpClientIntel.
   *  Returns null when the mobile has no intel row on file. Fed by the
   *  Detail-pane Client Intel box. */
  getClientIntel: (mobile: string) =>
    unwrap<{ clientIntelId: number; mobile: string; dog: boolean; notes: string | null; hasPhoto: boolean } | null>(
      `/runviewer/jobs/client-intel${buildQuery({ mobile })}`,
    ),

  /** Client Intel images (base64 payload set). */
  getClientIntelImages: (mobile: string) =>
    unwrap<Array<{ photo: string | null; description: string | null; key: string | null }>>(
      `/runviewer/jobs/client-intel-images${buildQuery({ mobile })}`,
    ),

  /** Click-to-edit patch for the Detail-pane text fields (notes / refs
   *  / our ref / quantity / to-address / to-suburb). Server preserves
   *  unmentioned fields. Wraps WS_stpBulkJob_Update. */
  /** GPS coordinate + address update. leg = 'pickup' | 'delivery'
   *  selects the target SP on the server. */
  updateJobGps: (payload: {
    bulkJobId: number;
    leg: 'pickup' | 'delivery';
    address: string;
    suburb: string;
    postCode?: number | null;
    latitude: number;
    longitude: number;
    addressLines?: string[];
  }) => unwrapPost<string>('/runviewer/jobs/gps', payload),

  updateJobTextFields: (bulkJobId: number, patch: {
    toAddress?: string;
    toSuburb?: string;
    quantity?: number;
    notes?: string;
    refA?: string;
    refB?: string;
    ourRef?: string;
  }) => unwrapPost<string>(`/runviewer/jobs/${bulkJobId}/text-fields`, patch),

  /** Transfer a job (or set of jobs) to a different route. Payload
   *  field names + response shape MUST match the backend
   *  `TransferRouteRequest` / `TransferRouteResult` DTOs
   *  (Core/Application/Dtos/RouteViewer/RouteTransferDto.cs) exactly -
   *  ASP.NET Core does not tolerate name drift, silently drops
   *  unknown fields, and defaults missing ints to 0 (which then
   *  fails the `NewRouteId > 0` guard on
   *  RunViewerRouteTransferController:56 and 400s). This wrapper
   *  translates the caller's ergonomic `toRouteId` / `transferBooking`
   *  / `transferZipcodes` names into the wire names the backend
   *  actually reads. */
  transferRoute: (payload: {
    jobIds: number[];
    toRouteId: number;
    transferBooking: boolean;
    transferZipcodes: boolean;
  }) => unwrapPost<{
    succeeded: number;
    failed: number;
    rowsUpdated: number;
    bookingsAffected: number;
    bookingRowsUpdated: number;
    zipCodesMoved: number;
    zipMappingsInserted: number;
    zipMappingsDeleted: number;
    zipCodes: string[];
    families: string[];
    errors: string[];
    newRouteId: number | null;
    newRouteName: string | null;
    alsoTransferredRecurringBooking: boolean;
    alsoTransferredZipCodes: boolean;
  }>(
    '/runviewer/jobs/transfer-route',
    {
      jobIds: payload.jobIds,
      newRouteId: payload.toRouteId,
      alsoTransferRecurringBooking: payload.transferBooking,
      alsoTransferZipCodes: payload.transferZipcodes,
    },
  ),

  /** Active routes for the Transfer Route picker. The server returns
   *  `RouteTransferContextResponse` (RouteTransferDto.cs:11-26):
   *  `{ currentRouteId, currentRouteName, routes: [{ id, name, area }] }`.
   *  This used to be typed as a bare `{ routeId, label }[]`, so the dialog's
   *  `rows.filter(...)` ran on an object and the picker could never load
   *  against the real API (#1004). Mapped here to the picker's shape. */
  getTransferContext: async (anchorJobId?: number): Promise<{
    /** The anchor job's tucJob.RouteId (null without an anchor or route). */
    currentRouteId: number | null;
    routes: Array<{ routeId: number; label: string }>;
  }> => {
    const ctx = await unwrap<{
      currentRouteId?: number | null;
      currentRouteName?: string | null;
      routes?: Array<{ id: number; name: string | null; area: string | null }> | null;
    }>(`/runviewer/routes/active${buildQuery({ anchorJobId })}`);
    return {
      currentRouteId: ctx?.currentRouteId ?? null,
      routes: (ctx?.routes ?? []).map((r) => ({
        routeId: r.id,
        label: r.name?.trim() ? r.name.trim() : `Route ${r.id}`,
      })),
    };
  },
};
