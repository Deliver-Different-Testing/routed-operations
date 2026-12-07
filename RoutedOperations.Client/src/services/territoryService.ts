import { request, buildQuery } from './api';

// Wire shapes for /api/territory. Separate NZ / US shapes on purpose
// - the frontend switches on `countryCode` and never blends them.

export interface Depot {
  id: number;
  name: string | null;
  active: boolean;
}

/** A postcode / zip group. ONE table (BulkZonePostcodeGroup) serves both
 *  tenants; only the member table differs, so `postcodeCount` is already
 *  tenant-aware server-side. Not the same thing as `ZoneGroupRow`, which
 *  is US-only and gates nothing. */
export interface PostcodeGroup {
  id: number;
  name: string | null;
  depotId: number | null;
  depotName: string | null;
  clientId: number | null;
  /** Resolved client code (e.g. "ACME"). Null for client-agnostic groups. */
  clientCode: string | null;
  /** Members: BulkZonePostcode rows on NZ, ZoneZip rows on US. */
  postcodeCount: number;
  /** Distinct zone numbers across the members. */
  zoneCount: number;
  /** Active polygons bound to the group. */
  polygonCount: number;
  /** Schedules (distinct, not day rows) using the group for delivery. */
  deliveryScheduleCount: number;
  /** Schedules using it for pickup. Separate from delivery because
   *  pickup-only groups are common and a combined figure shows them as
   *  unused. */
  pickupScheduleCount: number;
}

/** One code inside a zone. `code` is the display spelling, padded: NZ stores
 *  the postcode as an int so 0110 Whangarei lives as 110, and 673 of Urgent's
 *  3,025 rows are that shape. `value` is the raw int for matching. */
export interface PostcodeGroupMember {
  id: number;
  code: string;
  value: number;
  /** Suburb or zone label. NZ reads BulkZonePostcode.Name, which already
   *  carries it on 2,909 of 3,025 rows; US reads the ZoneName. Blank where
   *  the tenant never set one. */
  suburb: string | null;
}

/** One zone inside a group. Label comes from BulkZonePostcode.Name on NZ
 *  and ZoneName.ZoneName1 on US. */
export interface PostcodeGroupZone {
  zone: number;
  label: string | null;
  memberCount: number;
  /** The codes themselves, so the drawer can list a zone's postcodes before
   *  its polygons rather than only count them. */
  members: PostcodeGroupMember[];
}

/** A schedule referencing the group. The two flags are not exclusive: a
 *  schedule can use the same group on both sides. */
export interface PostcodeGroupSchedule {
  scheduleId: number;
  name: string;
  usedForDelivery: boolean;
  usedForPickup: boolean;
  dayCount: number;
}

export interface PostcodeGroupDetail {
  group: PostcodeGroup;
  zones: PostcodeGroupZone[];
  schedules: PostcodeGroupSchedule[];
  polygons: BoundPolygon[];
}

/** A pasted code already sitting in another zone of the SAME group. Reported
 *  and deliberately not moved: no postcode on Urgent production is in two
 *  zones of one group, and the rating function resolves by (group, postcode),
 *  so a silent move reprices every schedule ticking either zone. */
export interface PostcodeInOtherZone {
  code: string;
  zone: number;
  zoneLabel: string | null;
}

export interface NzPostcodePasteBody {
  postcodes: string[];
  /** Suburb written onto every added row. Left empty, each row inherits the
   *  label the same postcode already carries elsewhere in the tenant. */
  name?: string;
  /** Omit to inherit the group's depot. */
  depotId?: number | null;
}

export interface NzPostcodePasteResult {
  added: string[];
  skippedInOtherZone: PostcodeInOtherZone[];
  alreadyInThisZone: string[];
  ignored: string[];
}

/** F4 zone group CSV re-upload. The same body drives preview and apply;
 *  apply re-parses the file server-side and refuses if the group changed
 *  since the preview's token. */
export interface ZoneGroupImportBody {
  csv: string;
  token?: string | null;
  removeMissing?: boolean;
}

export interface ZoneGroupImportPreview {
  added: { line: number; code: string; zone: number; suburb: string; unrecognised: boolean }[];
  /** newZone: the group has no zone toZone yet, so the move creates it. */
  moved: { id: number; code: string; fromZone: number; toZone: number; line: number; newZone?: boolean }[];
  removed: { id: number; code: string; zone: number }[];
  unrecognised: string[];
  unchanged: number;
  errors: string[];
  token: string | null;
}

export interface ZoneGroupImportResult {
  added: number;
  moved: number;
  removed: number;
  keptNotInFile: number;
}

export interface PostcodeGroupDuplicateBody {
  name: string;
  depotId?: number | null;
  /** Omit to keep the original's client. Send an empty string to make the
   *  copy client-agnostic. */
  clientCode?: string;
  clientId?: number | null;
}

export interface PostcodeGroupDuplicateResult {
  group: PostcodeGroup;
  membersCopied: number;
  zonesCopied: number;
  /** Polygon memberships the copy got. A shape is a member of a zone inside
   *  a group rather than owned by one, so the copy joins the same shapes in
   *  the same zones and the original keeps them. */
  polygonsCopied: number;
}

/** Default vs client-specific. Enforced in the service layer, never in
 *  SQL: a NULL ClientId means every client may use the group. */
export function postcodeGroupScope(g: PostcodeGroup | null | undefined): 'default' | 'client' {
  return g?.clientId ? 'client' : 'default';
}

export interface NzPostcode {
  id: number;
  postCode: number;
  zone: number;
  depotId: number | null;
  depotName: string | null;
  postcodeGroupId: number | null;
  postcodeGroupName: string | null;
  fromSiteId: number;
  name: string | null;
  fromLatLng: string | null;
}

export interface UsZipZone {
  id: number;
  zip: string | null;
  zoneNumber: number | null;
  zoneNameId: number | null;
  zoneName: string | null;
  zoneGroupId: number | null;
  zoneGroupName: string | null;
  postcodeGroupId: number | null;
  postcodeGroupName: string | null;
  applyCongestion: boolean | null;
}

export interface ZoneNameRow {
  id: number;
  name: string | null;
  zoneGroupId: number | null;
  zoneGroupName: string | null;
  locationId: number | null;
  locationName: string | null;
  zipCount: number;
}

export interface ZoneGroupRow {
  id: number;
  name: string | null;
  clearListAreaId: number | null;
  zoneNameCount: number;
}

/** One driver location list (tblClearListArea). A zone group points at one
 *  through clearListAreaId. Ordered by the operator's Order, then Name. */
export interface ClearListArea {
  id: number;
  code: string | null;
  name: string | null;
}

export interface TerritoryBootstrap {
  /** "NZ" | "US". Frontend switches tab content by this. */
  countryCode: 'NZ' | 'US' | string;
  depots: Depot[];
  postcodeGroups: PostcodeGroup[];
  nzPostcodes: NzPostcode[];
  usZipZones: UsZipZone[];
  zoneNames: ZoneNameRow[];
  zoneGroups: ZoneGroupRow[];
}

export interface PostcodeGroupUpsertBody {
  name: string;
  depotId: number | null;
  /** Preferred: client code (e.g. "ACME"). Backend resolves to id.
   *  If clientCode is set, clientId is ignored. Blank / null = client-agnostic. */
  clientCode: string | null;
  /** Legacy id-based path. Kept for internal callers. */
  clientId: number | null;
}
export interface NzPostcodeUpsertBody {
  postCode: number;
  zone: number;
  depotId: number | null;
  postcodeGroupId: number | null;
  fromSiteId: number;
  name: string | null;
  fromLatLng: string | null;
}
export interface UsZipZoneUpsertBody {
  zip: string;
  zoneNumber: number | null;
  zoneNameId: number | null;
  zoneZipGroupId: number | null;
  applyCongestion: boolean | null;
  clientId: number | null;
}
export interface ZoneNameUpsertBody {
  name: string;
  zoneGroupId: number | null;
  locationId: number | null;
}
export interface ZoneGroupUpsertBody {
  name: string;
  clearListAreaId: number | null;
}

/** Bulk ZIP add into one US zone. */
export interface ZoneZipPasteBody {
  /** Pasted as typed. The server splits, pads and de-duplicates, so the
   *  stored spelling is decided in one place rather than per caller. */
  zips: string[];
  /** Required: it is the key a schedule leg tick resolves by, so a row
   *  without one can never be reached. */
  zoneNumber: number;
  clientId?: number | null;
  /** Two zones at one depot sharing a number means a tick covers both. It is
   *  legitimate but widens coverage, so it has to be asked for. */
  allowSharedNumber?: boolean;
}
export interface ZoneZipPasteResult {
  added: string[];
  alreadyInThisZone: string[];
  /** Returned verbatim so the operator can see what in their paste was not a
   *  ZIP, rather than guessing at a count. */
  ignored: string[];
}

/** A polygon bound to a US zone name, or a member of a zone inside a postcode
 *  group. Response shape from /api/territory/{zone|group}/{id}/polygons.
 *  `zone` and `membershipId` are set on the group side only: group membership
 *  is a BulkZonePolygon row carrying the zone it joined, while a US zone-name
 *  binding is a single column on the shape. */
export interface BoundPolygon {
  polygonId: number;
  name: string;
  zoneNameId: number | null;
  postcodeGroupId: number | null;
  centroidLatitude: number;
  centroidLongitude: number;
  zone: number | null;
  membershipId: number | null;
}

/** US zone-name binding only. Group membership is written through
 *  bulkPolygonService.addToZone / removeFromZone. */
export interface PolygonBindBody {
  zoneNameId: number | null;
}

/** A depot as the per-client limit editor sees it. `active` is the global
 *  on/off; `offForClient` is the separate per-client one. A globally inactive
 *  depot is unavailable to every client whatever this says. */
export interface DepotClientLimit {
  id: number;
  name: string;
  active: boolean;
  offForClient: boolean;
}

export interface DepotClientLimitBody {
  clientId: number;
  off: boolean;
}

/** One postcode outline for the zone-group map, carrying the zone it is in. */
export interface ZoneMapShape {
  zone: number;
  code: string;
  zipPolygonId: number;
  latitude: number | null;
  longitude: number | null;
  wkt: string | null;
}

export interface ZoneMap {
  postcodeGroupId: number;
  postcodeGroupName: string;
  depotId: number | null;
  depotName: string | null;
  depotLatitude: number | null;
  depotLongitude: number | null;
  shapes: ZoneMapShape[];
  /** Member codes with no boundary on file. Named rather than dropped. */
  codesWithNoShape: string[];
}

/** Resolve postcode ZipPolygon rows the Schedule editor map should
 *  render. Backend joins BulkZonePostcode -> ZipPolygon by depot + zone
 *  for the zone-derived bucket and by postcode ints for the bound
 *  bucket. Empty arrays are fine on either side. */
export interface PostcodesForScheduleBody {
  depotId: number | null;
  zones: number[];
  boundPostcodes: number[];
}

export interface PostcodesForScheduleResponse {
  boundZipPolygonIds: number[];
  zoneDerivedZipPolygonIds: number[];
}

export interface DepotChangePreview {
  postcodeRows: number;
  rateRows: number;
  schedules: { scheduleId: number; name: string; regionId: number | null; regionName: string | null }[];
}

export interface ZoneGroupHealth {
  postcodeGroupId: number;
  name: string;
  depotId: number | null;
  depotName: string | null;
  postcodeRowsOffDepot: number;
  rateRowsOffDepot: number;
  schedulesOnOtherRegion: number;
  duplicatePostcodes: number;
}

export interface LegCheck {
  applicable: boolean;
  postcodeTotal: number;
  postcodeBookable: number;
  zonesWithoutRate: number[];
}

// Small helper - keeps write-method bodies terse below.
const write = <TResp, TBody>(url: string, method: 'POST' | 'PUT' | 'DELETE', body?: TBody) =>
  request<{ response: TResp }>(url, body === undefined
    ? { method }
    : { method, body: JSON.stringify(body) });

export const territoryService = {
  bootstrap: () => request<{ response: TerritoryBootstrap }>('/territory/bootstrap'),
  /** Optional clientId filters to depots that host a postcode group / zone owned by that client. */
  depots: (clientId?: number) => request<{ response: Depot[] }>(`/territory/depots${buildQuery({ clientId })}`),
  /** Optional clientId filters to groups owned by that client or by no client. */
  postcodeGroups: (clientId?: number) =>
    request<{ response: PostcodeGroup[] }>(`/territory/postcode-groups${buildQuery({ clientId })}`),
  /** Group detail: the group plus its zones, attached schedules and bound polygons. */
  postcodeGroupDetail: (id: number) =>
    request<{ response: PostcodeGroupDetail }>(`/territory/postcode-groups/${id}/detail`),
  /** ZG6: ids of the groups holding a member code; `code` may use * as a wildcard. */
  postcodeGroupIdsByMember: (code: string) =>
    request<{ response: number[] }>(`/territory/postcode-groups/by-member${buildQuery({ code })}`),
  nzPostcodes: () => request<{ response: NzPostcode[] }>('/territory/nz/postcodes'),
  usZipZones: () => request<{ response: UsZipZone[] }>('/territory/us/zip-zones'),
  usZoneNames: () => request<{ response: ZoneNameRow[] }>('/territory/us/zone-names'),
  usZoneGroups: () => request<{ response: ZoneGroupRow[] }>('/territory/us/zone-groups'),
  clearListAreas: () => request<{ response: ClearListArea[] }>('/territory/clear-list-areas'),

  createPostcodeGroup: (b: PostcodeGroupUpsertBody) =>
    write<PostcodeGroup, PostcodeGroupUpsertBody>('/territory/postcode-groups', 'POST', b),
  updatePostcodeGroup: (id: number, b: PostcodeGroupUpsertBody) =>
    write<PostcodeGroup, PostcodeGroupUpsertBody>(`/territory/postcode-groups/${id}`, 'PUT', b),
  removePostcodeGroup: (id: number) =>
    write<string, undefined>(`/territory/postcode-groups/${id}`, 'DELETE'),
  /** What moves when a group changes depot, and the schedules left on another depot. */
  depotChangePreview: (id: number, depotId: number) =>
    request<{ response: DepotChangePreview }>(
      `/territory/postcode-groups/${id}/depot-change-preview${buildQuery({ depotId })}`),
  /** Groups with postcode, rate or schedule rows on a depot other than their own. */
  zoneGroupHealth: () =>
    request<{ response: ZoneGroupHealth[] }>('/territory/postcode-groups/health'),
  /** How many of a group's postcodes a delivery leg on this region can book. */
  legCheck: (groupId: number, depotId: number, speedId?: number | null) =>
    request<{ response: LegCheck }>(
      `/territory/postcode-groups/${groupId}/leg-check${buildQuery({ depotId, speedId: speedId ?? undefined })}`),
  /** Copy a group and its zone membership. Schedules are not copied, because
   *  the copy is a new territory; rates arrive with the Pricing tab. */
  duplicatePostcodeGroup: (id: number, b: PostcodeGroupDuplicateBody) =>
    write<PostcodeGroupDuplicateResult, PostcodeGroupDuplicateBody>(
      `/territory/postcode-groups/${id}/duplicate`, 'POST', b),
  /** Add many NZ postcodes to one zone of one group. A code already in
   *  another zone of the same group comes back reported, never moved. */
  pasteNzPostcodes: (groupId: number, zone: number, b: NzPostcodePasteBody) =>
    write<NzPostcodePasteResult, NzPostcodePasteBody>(
      `/territory/postcode-groups/${groupId}/zones/${zone}/postcodes`, 'POST', b),
  /** F4: diff a re-uploaded Zone,Postcode,Suburb export. Writes nothing. */
  previewZoneGroupImport: (groupId: number, b: ZoneGroupImportBody) =>
    write<ZoneGroupImportPreview, ZoneGroupImportBody>(
      `/territory/postcode-groups/${groupId}/import/preview`, 'POST', b),
  /** F4: apply a previewed re-upload in one transaction. */
  applyZoneGroupImport: (groupId: number, b: ZoneGroupImportBody) =>
    write<ZoneGroupImportResult, ZoneGroupImportBody>(
      `/territory/postcode-groups/${groupId}/import/apply`, 'POST', b),

  createNzPostcode: (b: NzPostcodeUpsertBody) =>
    write<NzPostcode, NzPostcodeUpsertBody>('/territory/nz/postcodes', 'POST', b),
  updateNzPostcode: (id: number, b: NzPostcodeUpsertBody) =>
    write<NzPostcode, NzPostcodeUpsertBody>(`/territory/nz/postcodes/${id}`, 'PUT', b),
  removeNzPostcode: (id: number) =>
    write<string, undefined>(`/territory/nz/postcodes/${id}`, 'DELETE'),

  createUsZipZone: (b: UsZipZoneUpsertBody) =>
    write<UsZipZone, UsZipZoneUpsertBody>('/territory/us/zip-zones', 'POST', b),
  updateUsZipZone: (id: number, b: UsZipZoneUpsertBody) =>
    write<UsZipZone, UsZipZoneUpsertBody>(`/territory/us/zip-zones/${id}`, 'PUT', b),
  removeUsZipZone: (id: number) =>
    write<string, undefined>(`/territory/us/zip-zones/${id}`, 'DELETE'),

  createZoneName: (b: ZoneNameUpsertBody) =>
    write<ZoneNameRow, ZoneNameUpsertBody>('/territory/us/zone-names', 'POST', b),
  updateZoneName: (id: number, b: ZoneNameUpsertBody) =>
    write<ZoneNameRow, ZoneNameUpsertBody>(`/territory/us/zone-names/${id}`, 'PUT', b),
  /** Add many ZIPs to one zone in a single call. The Zones tab adds one per
   *  request, which is 602 submissions for Cheetah's Hub Group file. */
  pasteZoneZips: (id: number, b: ZoneZipPasteBody) =>
    write<ZoneZipPasteResult, ZoneZipPasteBody>(`/territory/us/zone-names/${id}/zips`, 'POST', b),
  removeZoneName: (id: number) =>
    write<string, undefined>(`/territory/us/zone-names/${id}`, 'DELETE'),

  createZoneGroup: (b: ZoneGroupUpsertBody) =>
    write<ZoneGroupRow, ZoneGroupUpsertBody>('/territory/us/zone-groups', 'POST', b),
  updateZoneGroup: (id: number, b: ZoneGroupUpsertBody) =>
    write<ZoneGroupRow, ZoneGroupUpsertBody>(`/territory/us/zone-groups/${id}`, 'PUT', b),
  removeZoneGroup: (id: number) =>
    write<string, undefined>(`/territory/us/zone-groups/${id}`, 'DELETE'),

  /** Depot activate / deactivate. Full depot maintenance (address /
   *  GPS / audit) lives in AdminManager; here we only surface the on-off
   *  toggle so operators can hide a retired depot from the schedule /
   *  linehaul / postcode-group dropdowns without switching apps. */
  /** Every depot plus whether it is switched off for this client. Not the
   *  same as `depots(clientId)`, which filters to the depots the client can
   *  already reach; the limit editor has to show the ones it cannot. */
  /** Boundaries for the map beside a group, shaded by zone, plus the depot
   *  pin. Boundaries come from ZipPolygon, which holds NZ postcodes as well
   *  as US zips. */
  zoneMap: (postcodeGroupId: number) =>
    request<{ response: ZoneMap }>(`/territory/postcode-groups/${postcodeGroupId}/map`),

  depotClientLimits: (clientId: number) =>
    request<{ response: DepotClientLimit[] }>(
      `/territory/depots/client-limits${buildQuery({ clientId })}`),

  /** Switch one depot off for a client, or back on. */
  setDepotClientLimit: (depotId: number, body: DepotClientLimitBody) =>
    write<DepotClientLimit, DepotClientLimitBody>(
      `/territory/depots/${depotId}/client-limit`, 'POST', body),

  deactivateDepot: (id: number) =>
    write<Depot, undefined>(`/territory/depots/${id}/deactivate`, 'POST'),
  reactivateDepot: (id: number) =>
    write<Depot, undefined>(`/territory/depots/${id}/reactivate`, 'POST'),

  polygonsForZoneName: (zoneNameId: number) =>
    request<{ response: BoundPolygon[] }>(`/territory/us/zone-names/${zoneNameId}/polygons`),
  polygonsForPostcodeGroup: (postcodeGroupId: number) =>
    request<{ response: BoundPolygon[] }>(`/territory/postcode-groups/${postcodeGroupId}/polygons`),
  bindPolygon: (polygonId: number, b: PolygonBindBody) =>
    write<BoundPolygon, PolygonBindBody>(`/territory/polygons/${polygonId}/bind`, 'POST', b),

  /** Resolve postcode ZipPolygon ids for the Schedule editor map (both
   *  the bound-directly and the zone-derived buckets). Empty input on
   *  either side returns empty in that bucket. */
  postcodesForSchedule: (b: PostcodesForScheduleBody) =>
    write<PostcodesForScheduleResponse, PostcodesForScheduleBody>(
      '/territory/postcodes-for-schedule', 'POST', b),
};
