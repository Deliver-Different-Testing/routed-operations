import { request, buildQuery } from './api';

// Wire shapes for /api/schedules (group-shaped). Mirror the C# DTOs in
// RoutedOperations.Core.Application.Dtos.Schedule.ScheduleDtos. A
// schedule "group" is identified by Name (plus a legacy nullable
// clientId for pre-junction rows). Each group holds N day-window rows
// plus three junction id-lists (clients / postcodes / polygons).

export interface DayWindow {
  /** Existing BulkRunScheduleId; null for a freshly-added window. */
  id: number | null;
  /** 1 = Monday, 7 = Sunday (ISO). */
  dayOfWeek: number;
  /** "HH:mm" e.g. "08:30". */
  startTime: string;
  endTime: string;
  /** F11 Phase C (2026-09-24). Absolute cutoff day-of-week
   *  (1=Mon..7=Sun). NULL leaves the row on the legacy CutoffHours
   *  offset. */
  cutoffDay: number | null;
  /** F11 Phase C (2026-09-24). Absolute cutoff wall-clock time as
   *  "HH:mm". NULL leaves the row on the legacy CutoffHours offset. */
  cutoffTime: string | null;
  /** End of the collection window as "HH:mm", null when not set. startTime
   *  and endTime are the delivery window. */
  pickupWindowEnd?: string | null;
  /** Spec 2026-12-09 M6. window / fixed / on_demand, null when not set. A
   *  client override's mode still wins. */
  pickupTimeMode?: string | null;
}

export interface ScheduleZone {
  id: number;
  scheduleId: number | null;
  zone: number;
  active: boolean | null;
}

export interface ScheduleLinehaul {
  id: number;
  name: string | null;
  active: boolean | null;
  amount: number | null;
  amountPercentage: number | null;
  fromDepotId: number | null;
  toDepotId: number | null;
  minutes: number | null;
  linehaulRunId: number | null;
  insertToBulk: boolean | null;
  applyDiscount: boolean | null;
  applyAddOnPercentage: boolean | null;
  weekDay: number[];
  departureAdvanceDays: number | null;
  fromClientAddress: boolean | null;
  dropOffLocationId: number | null;
  /** Per-leg service class override id. Null = inherit run / schedule speed. */
  speedId: number | null;
  /** Resolved speed name for display. Null when speedId is null. */
  speedName: string | null;
  /** 1-based travel order within the schedule. The API returns linehauls
   *  sorted by this, so the chain editor renders legs in travel order.
   *  Null means the chain was never ordered (or was ambiguous at backfill
   *  time) and the booking SPs fall back to Id order. */
  legOrder: number | null;
  /** Cartons once: pallets charged per unit, all cartons as one. Optional so
   *  fixtures predating the field still type-check; absent = false. */
  chargePerConsignment?: boolean;
  /** Linehaul M2: the price billing uses (Linehaul tab rate, else the leg's
   *  own). Display only; amount / amountPercentage are what a save sends. */
  billedAmount?: number | null;
  billedAmountPercentage?: number | null;
}

/** Slim projection returned by GET /schedules for the list table.
 *  Detail (full day-windows / zones / linehauls / junction ids) is
 *  fetched on demand via scheduleService.detail(scheduleId) when the
 *  operator opens the edit or copy modal. */
export interface ScheduleGroupSummary {
  /** Header PK (BulkRunScheduleHeader.BulkRunScheduleId). Introduced
   *  2026-09-08 alongside the header table. Use as the schedule
   *  identity everywhere in the frontend. */
  scheduleId: number;
  name: string | null;
  legacyClientId: number | null;
  legacyClientCode: string | null;
  regionId: number;
  regionName: string | null;
  speedId: number | null;
  speedName: string | null;
  /** Active DayOfWeek values (1=Mon..7=Sun), ordered ascending.
   *  Frontend renders the M-T-W-T-F-S-S chip strip from this. */
  activeDays: number[];
  activeZonesCount: number;
  clientCount: number;
  postcodeCount: number;
  polygonCount: number;
  autoBook: boolean | null;
  hasActiveLinehaul: boolean;
  /** Up to 3 currently-linked client codes (alphabetical) for the row
   *  chip strip. Full count is `clientCount`; row renders "+N more" if
   *  `clientCount > linkedClientCodes.length`. Empty on default
   *  schedules that no client has been explicitly bound to. */
  linkedClientCodes: string[];
  /** Every linked client, sorted by code. Filled for page rows only. */
  linkedClients?: { id: number; code: string; name: string }[];
  /** Self-FK from tblBulkRunScheduleHeader.BaseScheduleId. Non-null on
   *  override headers, pointing at the base they refine. NULL on base
   *  headers. The Schedules NEW view nests overrides under their base
   *  by grouping on this. Ships as null on every row until the
   *  20260914140000 migration applies. */
  baseScheduleId: number | null;
  // Steve's 2026-09-08 Schedules NEW view extras. Populated by
  // /api/v2/schedules. Legacy /api/schedules returns them nulled /
  // zero so existing consumers are unaffected.
  description: string | null;
  pickupDepotId: number | null;
  pickupDepotName: string | null;
  /** "HH:mm" - earliest StartTime across day rows. */
  windowStart: string | null;
  /** "HH:mm" - latest EndTime across day rows. */
  windowEnd: string | null;
  /** Monday cut-off hours. Null if the schedule doesn't run Mon. */
  monCutoffHours: number | null;
  /** Other-days cut-off. Null when identical to Monday's value. */
  otherCutoffHours: number | null;
  /** Overrides bound to this ScheduleId. Rendered as "+N" next to Name. */
  overrideCount: number;
  /** Recurring routes bound to any day row. Rendered as "N routes" blue chip. */
  routeCount: number;
  /** Compact linehaul chip, e.g. "LH AUC-CHR 21:30". Null when no
   *  active linehaul leg. */
  linehaulHint: string | null;
  /** Field names on this override that differ from its base (e.g.
   *  ["Cut-off", "Speed"]). Empty when the row is not an override or
   *  its template matches the base verbatim. Powers the "differs on:"
   *  hint under nested override rows per Steve's §2 brief. */
  overriddenFields: string[];
  /** Client-facing display name shown on the booking page. NULL falls
   *  back to `name`. Steve F13 (2026-09-22). */
  displayName: string | null;
  /** Long-form description that pairs with `displayName` on the customer
   *  booking page. Steve F13 (2026-09-22). */
  displayDescription: string | null;
  /** Whether the schedule can be booked at all. Independent of
   *  `autoBook` (book-immediately vs stage). Steve F21 (2026-09-22). */
  isActive: boolean;
  /** True when the schedule has been collapsed onto a single row
   *  (it has a tblBulkRunScheduleDetail row). False is NOT a problem to
   *  fix: an old-shape schedule is correct and bookable. Schedules
   *  collapse opportunistically when someone saves one whose days agree,
   *  so this is here mainly so ops can watch the estate converge. */
  isCollapsed: boolean;
  /** How many upcoming runs the booking page offers. null on an
   *  old-shape schedule, which has nowhere to store it and falls back to
   *  one week's worth. A per-client override can change it. */
  occurrencesAhead: number | null;
  /** Nested override rows for the Schedules NEW list (2026-09-24). One
   *  entry per client that owns any delta on this schedule; each row
   *  carries the delta labels the frontend joins with " . " under the
   *  nested <tr>. Empty when the schedule has no overrides. */
  overrides: Array<{
    clientId: number;
    clientCode: string;
    clientName: string;
    deltaLabels: string[];
  }>;
  /** 'depot', 'client' or 'direct' from tblBulkRunScheduleHeader.OriginType.
   *  The list's ORIGIN column needs it because `pickupDepotName` is null for
   *  BOTH client and direct origin, so the column cannot tell them apart
   *  without it. Optional for legacy payloads that pre-date the field. */
  originType?: string | null;
  /** True when every client can book this schedule, straight off the
   *  header flag. Do NOT re-derive it from `clientCount === 0`: a default
   *  schedule may have clients configured on it, and inferring the flag
   *  from the count is what made the list chip and the modal radios lie
   *  (spec 6.1). Optional for legacy payloads that pre-date the field;
   *  treat an absent value as true, which is what the backend defaults. */
  isDefault?: boolean;
  /** D2: this non-default schedule hides same-lane defaults (same delivery
   *  depot, origin depot and speed) from its linked clients. Absent = false. */
  blockDefaults?: boolean;
  /** Part F: last change to the header (UTC with Z), the ContactID who made
   *  it and their name. Null on rows nobody has changed since the columns
   *  arrived; the name is null when the contact is not found. */
  modifiedDate?: string | null;
  modifiedBy?: number | null;
  modifiedByName?: string | null;
}

export interface ScheduleGroup {
  /** Header PK (BulkRunScheduleHeader.BulkRunScheduleId). Introduced
   *  2026-09-08 alongside the header table. Use as the schedule
   *  identity for detail/update/delete/copy calls. */
  scheduleId: number;
  name: string | null;
  /** Populated for legacy per-client override rows only. Null for new
   *  schedules using the tblScheduleClient junction. Informational
   *  only from 2026-09-08 - the link table is the source of truth. */
  legacyClientId: number | null;
  /** Resolved client code (e.g. "ACME"). Null when legacyClientId is null.
   *  Prefer this over legacyClientId for any operator-visible label. */
  legacyClientCode: string | null;
  regionId: number;
  regionName: string | null;
  pickupDepotId: number | null;
  pickupDepotName: string | null;
  speedId: number | null;
  speedName: string | null;
  parentSpeedId: number | null;
  parentSpeedName: string | null;
  postcodeGroupId: number | null;
  postcodeGroupName: string | null;
  pickupPostcodeGroupId: number | null;
  pickupPostcodeGroupName: string | null;
  pickupRatingSpeed: number | null;
  /** 'depot' or 'client'. 'client' means the chain starts at the client's
   *  own address: no collection job, and the booking's own From address is
   *  kept instead of being replaced by a depot's. */
  originType: string | null;
  /** Origin branch for a client-origin schedule. Counterpart of
   *  pickupDepotId, NOT of regionId, which stays the delivery branch. */
  originRegionId: number | null;
  originRegionName: string | null;
  /** Linked clients with no site coordinates. Only populated for a
   *  client-origin schedule, whose runs start at the client's site and so
   *  would start in the wrong place without them. */
  clientsMissingGeocode?: Array<{ clientId: number; clientName: string }>;
  autoBook: boolean | null;
  bookPickup: boolean | null;
  applyPickupCutoff: boolean | null;
  pickupCutoff: number | null;
  storageState: number | null;
  deliveryState: number | null;
  pickupBoxDiscount: number | null;
  dropOffLocationId: number | null;
  dropOffLocationName: string | null;
  description: string | null;
  dayWindows: DayWindow[];
  zones: ScheduleZone[];
  /** Zones the collection leg collects from (BulkPickupZoneSchedule).
   *  Empty on every schedule until the Collection card starts writing. */
  pickupZones: ScheduleZone[];
  linehauls: ScheduleLinehaul[];
  clientIds: number[];
  /** Resolved client codes, same order as clientIds. Prefer these for display. */
  clientCodes: string[];
  /** Full client names (tucClient.UcclName) resolved for each ClientId, parallel-indexed with clientIds. Null when the client lacks a name row. Renders as the first token of the Clients tab row per Steve's mockup: "Full Name . CODE . id". */
  clientNames: (string | null)[];
  /** tblScheduleClient.CreatedUtc for each link row, parallel-indexed
   *  with clientIds. Null when the link row lacks a timestamp (legacy
   *  backfill rows written before the CreatedUtc column shipped).
   *  Renders as "since YYYY-MM-DD" on the Clients tab per Steve's mockup. */
  clientLinkedUtcs: (string | null)[];
  postcodeIds: number[];
  polygonIds: number[];
  /** Client-facing display name shown on the booking page. NULL falls
   *  back to `name`. Steve F13 (2026-09-22). */
  displayName: string | null;
  /** Long-form description that pairs with `displayName` on the customer
   *  booking page. Steve F13 (2026-09-22). */
  displayDescription: string | null;
  /** Whether the schedule can be booked at all. Independent of
   *  `autoBook` (book-immediately vs stage). Steve F21 (2026-09-22). */
  isActive: boolean;
  /** Header audit, UTC with Z. Modified* stay null until the first change
   *  (old rows were not backfilled). Optional so an older API still loads. */
  createdUtc?: string | null;
  createdBy?: string | null;
  modifiedDate?: string | null;
  modifiedBy?: number | null;
  modifiedByName?: string | null;
  /** True when the schedule has been collapsed onto a single row
   *  (it has a tblBulkRunScheduleDetail row). False is NOT a problem to
   *  fix: an old-shape schedule is correct and bookable. Schedules
   *  collapse opportunistically when someone saves one whose days agree,
   *  so this is here mainly so ops can watch the estate converge. */
  isCollapsed: boolean;
  /** How many upcoming runs the booking page offers. null on an
   *  old-shape schedule, which has nowhere to store it and falls back to
   *  one week's worth. A per-client override can change it. */
  occurrencesAhead: number | null;
  /** Why the save that returned this object did NOT collapse the
   *  schedule, verbatim from the database. Semicolon-separated, naming
   *  the obstacle (WindowVariesByDay, PayloadVaries:<column>,
   *  ShopWindowReferenced:<shop>). null when it collapsed, or on a plain
   *  read, where nothing was attempted. */
  convertRefusalReasons: string | null;
  /** True when every client can book this schedule. The header's own flag,
   *  not a derivation from `clientIds.length`: the Clients tab can attach a
   *  client to a default schedule, so the two are independent (spec 6.1).
   *  Optional for legacy payloads; absent reads as true. */
  isDefault?: boolean;
  /** M4/B4: true when the operating days do not all have the same active
   *  delivery zones. A zone save would then flatten them, so the server
   *  refuses it unless applyZonesToAllDays is sent. Optional for older
   *  payloads; absent reads as false. */
  zonesDifferByDay?: boolean;
  /** M4/B4: active delivery zones per operating day row, Monday first. */
  dayZoneSets?: Array<{ dayRowId: number; dayOfWeek: number; activeZones: number[] }>;
  /** D2: see ScheduleGroupSummary.blockDefaults. Absent = false. */
  blockDefaults?: boolean;
}

export interface LookupItem {
  id: number;
  name: string;
}
export interface DropOffLocationLookup { id: number; name: string; depotId: number; }
export interface PostcodeGroupLookup { id: number; name: string; depotId: number | null; clientId: number | null; }
export interface LinehaulRunLookup {
  id: number;
  runName: string;
  fromDepotId: number | null;
  toDepotId: number | null;
  startTime: string | null;
  despatchTime: string | null;
  courierId: number | null;
  /** tblbulkLinehaulRun.Mode: 1 road, 2 flight. */
  mode?: number;
}
export interface StateOption { id: number; label: string; }

/**
 * A tickable zone on a schedule leg, labelled and scoped to a depot.
 *
 * `zone` is the value that persists, and it is a zone NUMBER on both
 * tenants. `zoneNumbers` below is the bare list this replaces for the chain
 * editor; it stays because the older schedule modal still reads it, and
 * because it is the only thing that can show a number the tenant has ticked
 * but that no longer resolves to a zone.
 */
export interface ZoneOption {
  zone: number;
  /** Zone name(s) on this number at this depot, joined with " + " when a
   *  depot legitimately has two zones sharing a number. */
  label: string;
  depotId: number;
  zipCount: number;
  /** Zone group name, used as a heading so pricing zones and coverage zones
   *  read as two families. Empty on NZ. */
  groupLabel: string;
}

/** A depot in the schedule lookups. Inactive depots are included so a saved
 *  one still has a name; the selects hide them otherwise (lib/depotOptions). */
export interface DepotLookupItem extends LookupItem {
  active?: boolean;
}

export interface ScheduleLookups {
  depots: DepotLookupItem[];
  speeds: LookupItem[];
  couriers: LookupItem[];
  /** Active clients for the multi-client picker (capped at 500 per tenant). */
  clients: LookupItem[];
  dropOffLocations: DropOffLocationLookup[];
  postcodeGroups: PostcodeGroupLookup[];
  linehaulRuns: LinehaulRunLookup[];
  zoneNumbers: number[];
  zones: ZoneOption[];
  storageStates: StateOption[];
  deliveryStates: StateOption[];
  pickupBoxDiscounts: StateOption[];
}

/** UC #1206 retest. Body of a 400 from a schedule save whose weekdays have
 *  live day rows that book differently: `{ message, code, conflict }`.
 *  Mirrors DuplicateDayRowDtos.cs. */
export interface DuplicateDayRowField { field: string; value: string }
export interface DuplicateDayRow {
  id: number;
  dayOfWeek: number;
  lastJobDate: string | null;
  dayDifferences: DuplicateDayRowField[];
}
export interface DuplicateDayRowSet {
  setNumber: number;
  rows: DuplicateDayRow[];
  coversAllDays: boolean;
  notPickableReason: string | null;
  differences: DuplicateDayRowField[];
  detail: ScheduleGroup | null;
}
export interface DuplicateDayRowConflict {
  scheduleId: number;
  token: string;
  conflictDays: number[];
  pickPerDay: boolean;
  sets: DuplicateDayRowSet[];
}
export interface DuplicateDayRowPick { rowIds: number[]; token: string }

export interface ScheduleGroupUpsertBody {
  /** Present = update existing header; absent = create fresh header +
   *  day rows. Populate from ScheduleGroup.scheduleId on edit. */
  scheduleId?: number | null;
  name: string;
  description: string | null;
  regionId: number;
  pickupDepotId: number | null;
  /** 'depot' or 'client'. Omitting it means 'depot', today's behaviour. */
  originType?: string | null;
  /** Required when originType is 'client', ignored otherwise. */
  originRegionId?: number | null;
  speedId: number | null;
  parentSpeedId: number | null;
  autoBook: boolean | null;
  bookPickup: boolean | null;
  applyPickupCutoff: boolean | null;
  pickupCutoff: number | null;
  postcodeGroupId: number | null;
  pickupPostcodeGroupId: number | null;
  pickupRatingSpeed: number | null;
  storageState: number | null;
  deliveryState: number | null;
  pickupBoxDiscount: number | null;
  dropOffLocationId: number | null;
  dayWindows: Array<{
    id: number | null;
    dayOfWeek: number;
    startTime: string;
    endTime: string;
    /** F11 Phase C (2026-09-24). Absolute cutoff pair. */
    cutoffDay: number | null;
    cutoffTime: string | null;
    /** Collection window end + pickup time mode; null clears. */
    pickupWindowEnd: string | null;
    pickupTimeMode: string | null;
  }>;
  /** Steve F7 (2026-09-20): null = "leave existing zone rows alone",
   *  [] = "clear all zones", [...] = "replace with this set". The
   *  frontend sends null when the operator hasn't touched the zone
   *  picker so the backend null-guard preserves seeded zones (see
   *  ScheduleService.SaveAsync). */
  zones: Array<{ zone: number; active: boolean | null }> | null;
  /** M4/B4: required (true) to save `zones` on a schedule whose days
   *  currently have different zones. The server refuses the save otherwise. */
  applyZonesToAllDays?: boolean;
  /** Same null-means-leave-alone contract as zones. */
  pickupZones?: Array<{ zone: number; active: boolean | null }> | null;
  /** Steve F7 (2026-09-20): same null-vs-empty semantics as `zones`. */
  linehauls: Array<{
    name: string | null;
    active: boolean | null;
    amount: number | null;
    amountPercentage: number | null;
    fromDepotId: number | null;
    toDepotId: number | null;
    minutes: number | null;
    linehaulRunId: number | null;
    insertToBulk: boolean | null;
    applyDiscount: boolean | null;
    applyAddOnPercentage: boolean | null;
    weekDay: number[];
    departureAdvanceDays: number | null;
    fromClientAddress: boolean | null;
    dropOffLocationId: number | null;
    /** Per-leg service class override. Null = inherit. */
    speedId: number | null;
    /** 1-based travel order within the schedule. The chain editor sends the
     *  leg's position in the chain. Omitting it makes the backend fall back
     *  to this row's position in the array, which is the same thing as long
     *  as the caller sends legs in chain order. */
    legOrder?: number | null;
    /** Cartons once. Must be sent back on every save: the upsert deletes and
     *  re-inserts legs, so omitting it switches the rule off. */
    chargePerConsignment?: boolean;
  }> | null;
  /** Legacy id-based fallback. Consulted only when `clientCodes` is
   *  null in the request body. The NewScheduleModal + `ClientMultiPicker`
   *  only know client ids, so their create path sends `clientCodes: null`
   *  and populates `clientIds`. The chip-based edit path on the legacy
   *  ScheduleEditModal sends `clientCodes` and this array is ignored. */
  clientIds: number[];
  /** Operator-facing path AND authoritative desired set. When present
   *  (non-null, even as an empty array) it REPLACES the client link set
   *  wholesale - anything not in this array is unbound. Chip picker
   *  toggles by code. Unknown codes throw. Null falls through to the
   *  `clientIds` fallback path. */
  clientCodes: string[] | null;
  postcodeIds: number[];
  polygonIds: number[];
  /** Client-facing display name. Empty string from the form should be
   *  sent as NULL (not '') so the backend can distinguish "cleared" from
   *  "unset". Steve F13 (2026-09-22). */
  displayName?: string | null;
  /** Long-form display description paired with `displayName`. Same
   *  empty-string -> NULL rule. Steve F13 (2026-09-22). */
  displayDescription?: string | null;
  /** Whether the schedule can be booked at all. Independent of
   *  `autoBook`. Omit to keep the existing value on update paths;
   *  defaults to true on create when unset. Steve F21 (2026-09-22). */
  isActive?: boolean;
  /** Whether every client can book this schedule (spec 6.1). Omit to leave
   *  it alone on update; unset defaults to true on create. A `false` needs
   *  at least one client configured, or the save is refused: a schedule
   *  neither default nor configured for anybody is bookable by nobody. */
  isDefault?: boolean;
  /** How many upcoming runs the booking page should offer, 1 to 60. Omit
   *  to leave it alone: a schedule that has just collapsed already has
   *  one week's worth (the number of days in its mask), and an old-shape
   *  schedule has nowhere to store it. Sets the SCHEDULE's value; a
   *  client needing a different number gets an override instead. */
  occurrencesAhead?: number | null;
  /** D2: hide same-lane defaults from this schedule's clients. Omit to leave
   *  it alone. Only kept on a non-default schedule; the server clears it
   *  when the schedule is (or becomes) a default. */
  blockDefaults?: boolean;
  /** UC #1206 retest: the rows the operator chose to keep when the save was
   *  refused with code 'duplicateDayRows'. Token is the conflict's, so the
   *  server can tell the rows have not changed since the list was shown. */
  rowPick?: DuplicateDayRowPick | null;
}

export interface ScheduleCopyBody {
  /** Source header id. Preferred (matches the ScheduleGroup.scheduleId
   *  the operator just clicked). Backend still accepts sourceName +
   *  sourceLegacyClientId as a legacy fallback for one release. */
  sourceScheduleId: number;
  /** New group's name. Must differ from source's name when the source
   *  is a default group. */
  newName: string;
  /** Client codes to bind on the copy (preferred). Empty = inherit
   *  source's link rows. */
  clientCodes: string[];
}

export const scheduleService = {
  /** List schedule groups (slim summary shape). Pass clientCode
   *  (preferred - operators use codes like "ACME") or clientId. Omit
   *  both for the default view. `includeClientSpecific=true` widens
   *  the default view to also include groups with a client binding
   *  (legacy or junction) so the Schedules tab search can find any
   *  group by name; ignored when either client filter is set. Use
   *  detail(name, legacyClientId) to fetch the full group when opening
   *  an edit / copy modal. */
  list: (opts?: { clientCode?: string; clientId?: number; includeClientSpecific?: boolean }) =>
    request<{ response: ScheduleGroupSummary[] }>(
      `/schedules${buildQuery({
        clientCode: opts?.clientCode,
        clientId: opts?.clientId,
        includeClientSpecific: opts?.includeClientSpecific ? 'true' : undefined,
      })}`),
  /** Full detail for one group. Called on-demand from the table row
   *  click so the initial list load stays slim. */
  detail: (scheduleId: number) =>
    request<{ response: ScheduleGroup }>(
      `/schedules/detail${buildQuery({ scheduleId })}`),
  lookups: () => request<{ response: ScheduleLookups }>('/schedules/lookups'),
  upsert: (body: ScheduleGroupUpsertBody) =>
    request<{ response: ScheduleGroup }>('/schedules', {
      method: 'PUT', body: JSON.stringify(body),
    }),
  remove: (scheduleId: number) =>
    request<{ response: string }>(
      `/schedules${buildQuery({ scheduleId })}`,
      { method: 'DELETE' }),
  toggleAutoBook: (scheduleId: number) =>
    request<{ response: { autoBook: boolean } }>(
      `/schedules/auto-book${buildQuery({ scheduleId })}`,
      { method: 'POST' }),
  copy: (body: ScheduleCopyBody) =>
    request<{ response: ScheduleGroup }>('/schedules/copy', {
      method: 'POST', body: JSON.stringify(body),
    }),
  /** Server-side client type-ahead. Substring LIKE on code + name.
   *  Use this instead of filtering `lookups.clients` client-side -
   *  the lookups payload is capped and can miss codes that fall
   *  outside the alphabetic cutoff on large tenants. */
  //  S3: includeInactive also lists inactive accounts, named with an
  //  " (inactive)" suffix by the server. Only the schedule modals ask for it.
  searchClients: (q: string, limit = 50, includeInactive = false) =>
    request<{ response: LookupItem[] }>(
      `/schedules/clients${buildQuery({ q: q || undefined, limit, includeInactive: includeInactive ? 'true' : undefined })}`),
};
