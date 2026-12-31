import { ExternalLink, UserPlus } from 'lucide-react';
import { LoadingState } from '../common/LoadingState';
import { IconPlane } from '@tabler/icons-react';
import { Icon } from '../common/icon/Icon';
﻿import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { DrawerShell } from '../dialog/DrawerShell';
import { DISCARD_QUESTION } from '../dialog/discardGuard';
import { useConfirm } from '../../context/ConfirmContext';
import { ChangedByLine } from '../common/ChangedByLine';
import { OperatingDaysBlock, operatingDaysSummary } from './OperatingDaysBlock';
import { legBooksNothing, schedulesV2Keys, useLegCheck, useScheduleOccurrences, useSchedulesV2Detail } from '../../hooks/queries/useSchedulesV2';
import { schedulesV2Service } from '../../services/schedulesV2Service';
import { scheduleService, type DuplicateDayRowConflict, type DuplicateDayRowPick, type ScheduleGroup, type ScheduleGroupUpsertBody, type ScheduleLinehaul } from '../../services/scheduleService';
import {
  recurringRouteService,
  RouteDirection,
  type RecurringRoute,
  type RouteDirectionValue,
  type RouteRosterEntry,
} from '../../services/recurringRouteService';
import {
  canRetryRouteTote,
  checkToteSave,
  isToteDraftChanged,
  routeToteFailureMessage,
  routeToteFailureReason,
  toteDraftFromRoute,
  toteMasterBody,
  type RouteToteDraft,
} from '../../lib/finalMileTote';
import { FinalMileToteFields } from '../recurring-routes/FinalMileToteFields';
import { usePageAccess } from '../../hooks/queries/useVisibleFeatures';
import {
  linehaulService,
  LinehaulMode,
  type TenantLinehaulRun,
  type LinehaulRosterRow,
} from '../../services/linehaulService';
import { bulkPolygonService, type BulkPolygon } from '../../services/bulkPolygonService';
import { polygonsForApp } from '../../lib/polygonAppFilter';
import { advancedOwnsPickupGroup, ChainBuilder, deriveOriginFromLegs, legDepotIds, type Leg, type DepotLeg, type LinehaulLeg } from './ChainBuilder';
import { useRoutePicture, type RoutePicture } from './chain-picture/ChainBuilderWithPicture';
import { hasInactiveDepot, INACTIVE_DEPOT_MESSAGE, INACTIVE_DEPOT_OVERRIDE_MESSAGE } from '../../lib/depotOptions';
import { firstLinehaulPricingError } from '../../lib/linehaulLegRules';
// Kevin 2026-09-25: `<ClientOverrideEditor>` popup is retired as an
// entry point (both nested-row click on the Schedules list and the
// Clients tab "Edit / Configure override" buttons now re-open this
// same modal in override-edit mode). ClientOverrideEditor.tsx was left on
// disk at the time and deleted on 2026-10-13: three weeks of nothing
// importing it was enough, and leaving it there had already cost two
// people time. Garry hit it mapping the Routed Ops feature switches and
// had to ask whether DeleteOverride was still live, and the per-client
// occurrences field was built into it by someone who did not know it was
// dead, so that field shipped invisible until it was moved here.
import type {
  ScheduleOverride,
  ScheduleOverridePutBody,
  ScheduleScopeOverride,
  LegScopeOverride,
} from '../../services/schedulesV2Service';
import { PostcodeLookupInput } from './PostcodeLookupInput';
import { ScheduleCoverageMap } from '../schedules/ScheduleCoverageMap';
import { useAuth } from '../../context/AuthContext';
import { useToast } from '../../context/ToastContext';
import { ApiError, messageWithRef } from '../../services/api';
import { DuplicateRowPicker } from './DuplicateRowPicker';
import { copyMondayToOtherDays, tickMonToFri } from '../../lib/copyMondayToDays';
import { deliveryWindowError } from '../../lib/deliveryWindowCheck';
import { editedFields, overrideSources, type OverrideField, type OverrideSource } from '../../lib/overrideSource';
import { clientsService, type ClientGeocodeResult } from '../../services/clientsService';
import { Checkbox, NativeSelect, Radio, Switch, TextInput, UnstyledButton, Group, Text, Box, SimpleGrid, Stack, Tabs } from '@mantine/core';
import { Button } from '../common/Button';
import classes from './ScheduleDetailModal.module.css';
import { convertNoticeText } from './convertRefusalText';

// Edit modal for the Schedules NEW page (Steve's 2026-09-08 brief
// section 2). 4 tabs: Clients / Route / Operating days / Roster.
// Name + Description + Book-immediately + Route + Operating days are editable
// in place; Save PUTs a ScheduleGroupUpsertBody via
// schedulesV2Service.update, or create when there is no scheduleId yet.
//
// This said scheduleService.upsert, the v1 endpoint, until 2026-10-13. It
// had been wrong since the v2 write path landed, and it cost real time:
// Garry mapped the Routed Ops feature switches from it and keyed the v1
// Schedules upsert to this page, which would have put the wrong switch in
// front of the save. Schedules NEW calls v1 for lookups, client search and
// the auto-book toggle, and for nothing else. Clients tab
// still uses the dedicated /api/v2 attach/detach endpoints so the
// audit trail on link rows carries "attach"/"detach" verbs; Roster
// tab is display-only (linehauls are edited on the Route tab as
// LINEHAUL legs; recurring routes are edited on the Recurring Routes
// page).

// Drawer redesign (spec part C): Route schedule / Clients / Coverage / More
// settings. Operating days moved above the tabs and the Roster tab's cards
// moved into the legs they belong to.
type ModalTab = 'route' | 'clients' | 'coverage' | 'more';

const DAY_NAMES = ['', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

/** The save refusal that concerns the Operating days block, so a folded block opens to show it. */
const NO_DAYS_ERROR = 'Enable at least one operating day.';


/**
 * "Fri 10 Oct" from an ISO date. Weekday first because that is what an
 * operator checks against the ticked days; no year, because the preview
 * never reaches more than 60 days out.
 */
function formatOccurrence(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  return dt.toLocaleDateString('en-NZ', { weekday: 'short', day: 'numeric', month: 'short' });
}

interface DayForm {
  id: number | null;
  enabled: boolean;
  startTime: string;
  endTime: string;
  /** F11 Phase C (2026-09-24). Absolute cutoff day-of-week
   *  (1=Mon..7=Sun). NULL until the operator picks. */
  cutoffDay: number | null;
  /** F11 Phase C (2026-09-24). Absolute cutoff wall-clock time as
   *  "HH:mm". */
  cutoffTime: string | null;
  /** End of the collection window; null = not set. Not shown, sent back as stored. */
  pickupWindowEnd: string | null;
  /** window / fixed / on_demand; null = not set. Not shown, sent back as stored. */
  pickupTimeMode: string | null;
}

// F11 Phase C default: same-day 06:00 cutoff. cutoffDay stays null in
// the shared shape; seedDaysFromDto pulls the DTO value and
// setDayActive-style enable handlers seed it to the day's own dayOfWeek.
const EMPTY_DAY: Omit<DayForm, 'enabled'> = {
  id: null,
  startTime: '08:00',
  endTime: '17:00',
  cutoffDay: null,
  cutoffTime: '06:00',
  pickupWindowEnd: null,
  pickupTimeMode: null,
};

export function seedDaysFromDto(dtoDays: ScheduleGroup['dayWindows']): DayForm[] {
  // UC #1206 (b) F3: first row per weekday wins. The server orders by
  // weekday then id, so a weekday with two live rows shows the lowest id.
  const byDay = new Map<number, ScheduleGroup['dayWindows'][number]>();
  for (const d of dtoDays) if (!byDay.has(d.dayOfWeek)) byDay.set(d.dayOfWeek, d);
  return [1, 2, 3, 4, 5, 6, 7].map((n) => {
    const d = byDay.get(n);
    return d
      ? {
          id: d.id,
          enabled: true,
          startTime: d.startTime ?? '',
          endTime: d.endTime ?? '',
          // F11 Phase C: seed the absolute pair straight from the DTO.
          // Legacy rows return null-null here and stay on the CutoffHours
          // fallback the backend derives on write.
          cutoffDay: d.cutoffDay,
          cutoffTime: d.cutoffTime,
          pickupWindowEnd: d.pickupWindowEnd ?? null,
          pickupTimeMode: d.pickupTimeMode ?? null,
        }
      : { ...EMPTY_DAY, enabled: false };
  });
}

// Linehaul M2 (review 2, F1): carry the billed figure where a Linehaul tab
// rate prices the leg. The server sends Billed* only then (REVIEW4 F4-1), so
// a leg with no rate row (one the operator edits) has none and shows what was
// typed. Kept even when it equals the leg's own figure: it still says the tab
// sets the price. Display only: deriveFromLegs sends amount / amountPercentage,
// the leg's own figures.
function billedOverride(lh: ScheduleLinehaul): Pick<LinehaulLeg, 'billedAmount' | 'billedAmountPercentage'> {
  if (lh.billedAmount == null && lh.billedAmountPercentage == null) return {};
  return { billedAmount: lh.billedAmount ?? null, billedAmountPercentage: lh.billedAmountPercentage ?? null };
}

// Canonical projection of a linehaul upsert row used ONLY for dirty
// detection (F7 Steve 2026-09-20). Not sent on the wire. Keeping the
// key set + ordering stable lets us JSON.stringify + compare the
// seed's derived output against the current derived output; a mismatch
// means the operator touched a linehaul leg somewhere in the chain.
function canonicalLinehaul(l: LinehaulUpsertRow): string {
  return JSON.stringify({
    name: l.name ?? null, active: l.active ?? null,
    amount: l.amount ?? null, amountPercentage: l.amountPercentage ?? null,
    fromDepotId: l.fromDepotId ?? null, toDepotId: l.toDepotId ?? null,
    minutes: l.minutes ?? null, linehaulRunId: l.linehaulRunId ?? null,
    insertToBulk: l.insertToBulk ?? null, applyDiscount: l.applyDiscount ?? null,
    applyAddOnPercentage: l.applyAddOnPercentage ?? null,
    weekDay: l.weekDay ?? [],
    departureAdvanceDays: l.departureAdvanceDays ?? null,
    fromClientAddress: l.fromClientAddress ?? null,
    dropOffLocationId: l.dropOffLocationId ?? null,
    speedId: l.speedId ?? null,
    chargePerConsignment: l.chargePerConsignment ?? false,
  });
}

// Non-null linehaul row shape - used inline by deriveFromLegs' local
// array and by canonicalLinehaul. Same as one element of
// ScheduleGroupUpsertBody['linehauls'] with the wrapping null stripped.
type LinehaulUpsertRow = NonNullable<ScheduleGroupUpsertBody['linehauls']>[number];

// Walks the leg chain, mirroring the `derived` useMemo body inside the
// component. Extracted so both the seed useEffect and the render
// memo run the SAME derivation logic - a mismatch between the two
// would produce a false "dirty" signal on first render (see F7).
function deriveFromLegs(legs: Leg[], days: DayForm[]) {
  let pickupDepotId: number | null = null;
  let pickupRatingSpeed: number | null = null;
  let pickupPostcodeGroupId: number | null = null;
  let pickupZones: number[] = [];
  let regionId = 0;
  let speedId: number | null = null;
  let postcodeGroupId: number | null = null;
  let storageState: number | null = null;
  const linehauls: LinehaulUpsertRow[] = [];
  const zones: number[] = [];
  for (const leg of legs) {
    if (leg.type === 'collection') {
      // The collection leg no longer carries a depot. Its destination, and
      // therefore PickupDepotId, is resolved from the first Depot leg after
      // this loop. It does carry the pickup zone group and zones,
      // which mirror the Delivery card (spec 3.2).
      pickupRatingSpeed = leg.speedId;
      pickupPostcodeGroupId = leg.postcodeGroupId;
      pickupZones = [...leg.zones].sort((a, b) => a - b);
    } else if (leg.type === 'depot') {
      storageState = leg.storageState;
    } else if (leg.type === 'linehaul') {
      linehauls.push({
        name: leg.name, active: leg.active,
        amount: leg.amount, amountPercentage: leg.amountPercentage,
        fromDepotId: leg.fromDepotId, toDepotId: leg.toDepotId,
        minutes: leg.transitMinutes || null,
        linehaulRunId: leg.linehaulRunId,
        insertToBulk: leg.insertToBulk, applyDiscount: leg.applyDiscount,
        applyAddOnPercentage: leg.applyAddOnPercentage,
        weekDay: leg.weekDay ?? days.map((d) => (d.enabled ? 1 : 0)),
        departureAdvanceDays: leg.dayOffset,
        fromClientAddress: leg.fromClientAddress, dropOffLocationId: leg.dropOffLocationId,
        speedId: leg.speedId,
        // Bug 1 (Steve 2026-09-25): persist the leg's position in the chain.
        // The save path deletes and re-inserts every linehaul row, so without
        // this the backfilled travel order is wiped and the booking SPs fall
        // back to Id order, i.e. the bug returns for this schedule.
        legOrder: linehauls.length + 1,
        // Same delete-and-re-insert: must be sent back or a save switches it off.
        chargePerConsignment: leg.chargePerConsignment === true,
      });
    } else if (leg.type === 'delivery') {
      regionId = leg.regionId;
      speedId = leg.speedId;
      postcodeGroupId = leg.postcodeGroupId;
      for (const z of leg.zones) if (!zones.includes(z)) zones.push(z);
    }
  }
  // ── Origin resolution (schedule-origin spec, 2026-10-07) ──────────
  // Origin is expressed by the chain's first Depot leg and stored on the
  // header as OriginType / OriginRegionId.
  //
  //   client origin -> BookPickup = 0, PickupDepotId = NULL,
  //                    OriginRegionId = the Depot card's picker
  //   depot  origin -> PickupDepotId from the Depot leg ALWAYS, and
  //                    BookPickup = whether the chain has a Collection leg
  //                    (corrected for F24; it used to gate both on the
  //                    Collection leg, which wiped the depot on save)
  //
  // Region is NOT touched here. It keeps coming from the Delivery leg and
  // names the delivery branch; OriginRegionId names the branch that owns the
  // start of the chain. That is the same split a collection schedule already
  // has between PickupDepotId and Region, which is why first-leg jobs and
  // delivery jobs can sit under different teams.
  //
  // PickupDepotId is no longer picked on the Collection card; deriving it
  // from the Depot leg is an identity round-trip, because seedLegsFromDto
  // seeds that leg from PickupDepotId in the first place. That is what keeps
  // existing LHP + DEL schedules behaving exactly as before.
  //
  // Three-way since 2026-10-08 (Direct). The three-way resolution itself
  // lives in ChainBuilder's deriveOriginFromLegs so this modal and
  // NewScheduleModal cannot disagree about it.
  //
  //   direct origin -> BookPickup = 0, PickupDepotId = NULL,
  //                    OriginRegionId = NULL. No Collection leg and no
  //                    linehaul legs, both blocked in the chooser and
  //                    rejected server-side.
  const firstDepot = legs.find((l) => l.type === 'depot') as DepotLeg | undefined;
  const hasCollection = legs.some((l) => l.type === 'collection');
  const { originType, originRegionId } = deriveOriginFromLegs(legs);
  let bookPickup = false;
  if (originType === 'depot') {
    // F24 (BLOCKER, Anisah's 14 to 16 Oct staging smoke test). The depot has
    // to be carried whenever the origin IS a depot, not only when the chain
    // also happens to have a Collection leg. Gating it on hasCollection meant
    // a plain rename-and-save on a cross-depot schedule with BookPickup = 0
    // nulled PickupDepotId on every day row: Client Manager then showed
    // "Client Address" and #1591 ROSED dropped off the booking page
    // altogether. The same gate is why "add Depot leg" did not persist.
    //
    // Measured on Urgent production 2026-10-19: 5,211 day rows across 1,531
    // schedules sit in exactly the state this destroys (PickupDepotId set,
    // BookPickup 0), 5,127 of them on live headers. Any one save on any of
    // them would have done it.
    pickupDepotId = firstDepot?.depotId ?? null;
    // BookPickup answers "does this schedule book a collection job", which is
    // exactly whether the chain has a Collection leg. It is not a statement
    // about where the chain starts, and conflating the two is what caused F24.
    bookPickup = hasCollection;
  }
  zones.sort((a, b) => a - b);
  return { bookPickup, originType, originRegionId, hasCollection, pickupPostcodeGroupId, pickupZones, pickupDepotId, pickupRatingSpeed, regionId, speedId, postcodeGroupId, storageState, linehauls, zones };
}

// ─── Override-mode helpers (Kevin 2026-09-25) ──────────────────────
// Convert a 7-char WeekDays mask (Mon=0..Sun=6) to a set of ISO day
// numbers (1=Mon..7=Sun). Any non-'1' char reads as "not chosen".
// Unusable input returns an empty set.
function parseMaskToDays(mask: string | null): number[] {
  if (!mask || mask.length !== 7) return [];
  const chosen: number[] = [];
  for (let i = 0; i < 7; i++) {
    if (mask[i] === '1') chosen.push(i + 1);
  }
  return chosen;
}

// Inverse: set of ISO day numbers -> 7-char mask. Empty set yields
// '0000000' which the caller then folds to NULL before sending.
function daysToMask(days: number[]): string {
  const buf = ['0', '0', '0', '0', '0', '0', '0'];
  for (const n of days) {
    if (n >= 1 && n <= 7) buf[n - 1] = '1';
  }
  return buf.join('');
}

// Sorted-array equality, tolerant of input order. Used for the WeekDays
// override delta check ({1,2,3,4,5} equal to a base of [3,2,1,4,5]).
function arraysEqual(a: number[], b: number[]): boolean {
  if (a.length !== b.length) return false;
  const s = [...a].sort((x, y) => x - y);
  const t = [...b].sort((x, y) => x - y);
  for (let i = 0; i < s.length; i++) if (s[i] !== t[i]) return false;
  return true;
}

// Empty-string-safe accessor. Empty and whitespace-only strings both
// resolve to null so the operator's "clear the field" gesture and
// "leave it untouched" gesture converge on the same null wire value.
function nzOrNull(v: string | null | undefined): string | null {
  if (v == null) return null;
  const trimmed = v.trim();
  return trimmed === '' ? null : trimmed;
}

function seedLegsFromDto(d: ScheduleGroup): Leg[] {
  const legs: Leg[] = [];
  // Client origin is a stored fact on the header, never derived here. The
  // section 5.2 derivation is read-side only; using it to seed the editor
  // would let an unflagged schedule be saved back as client origin.
  const clientOrigin = d.originType === 'client';
  // Same rule for Direct (2026-10-08): seeded from the stored OriginType so
  // the Depot card's dropdown reopens on the value that was saved.
  const directOrigin = d.originType === 'direct';
  // A Collection leg only when the schedule actually books a collection.
  // This used to be unconditional, which is why a delivery-only schedule
  // rendered as "Collect from Auckland" (F6).
  if (d.bookPickup === true && d.pickupDepotId) {
    legs.push({
      type: 'collection',
      speedId: d.pickupRatingSpeed ?? null,
      postcodeGroupId: d.pickupPostcodeGroupId ?? null,
      zones: (d.pickupZones ?? [])
        .filter((z) => z.active !== false)
        .map((z) => z.zone)
        .sort((a, b) => a - b),
    });
  }
  if (directOrigin) {
    // Direct carries no depot and no origin region. The Depot card still
    // exists because it is where the origin is expressed; it names the
    // Delivery leg's region as the dispatch branch, read live rather than
    // stored here.
    legs.push({
      type: 'depot', depotId: null, clientAddress: false, directOrigin: true,
      originRegionId: null, storageState: d.storageState,
    });
  } else if (clientOrigin) {
    legs.push({
      type: 'depot', depotId: null, clientAddress: true, directOrigin: false,
      originRegionId: d.originRegionId ?? null, storageState: d.storageState,
    });
  } else if (d.pickupDepotName) {
    legs.push({
      type: 'depot', depotId: d.pickupDepotId ?? null, clientAddress: false,
      directOrigin: false,
      originRegionId: null, storageState: d.storageState,
    });
  }
  for (const lh of d.linehauls) {
    legs.push({
      type: 'linehaul',
      linehaulRunId: lh.linehaulRunId ?? null,
      fromDepotId: lh.fromDepotId ?? null,
      toDepotId: lh.toDepotId ?? null,
      dayOffset: lh.departureAdvanceDays ?? 0,
      transitMinutes: lh.minutes ?? 0,
      speedId: lh.speedId ?? null,
      amount: lh.amount ?? null,
      amountPercentage: lh.amountPercentage ?? null,
      ...billedOverride(lh),
      insertToBulk: lh.insertToBulk ?? null,
      applyDiscount: lh.applyDiscount ?? null,
      applyAddOnPercentage: lh.applyAddOnPercentage ?? null,
      name: lh.name ?? null,
      active: lh.active !== false,
      weekDay: Array.isArray(lh.weekDay) && lh.weekDay.length === 7 ? lh.weekDay : null,
      dropOffLocationId: lh.dropOffLocationId ?? null,
      fromClientAddress: lh.fromClientAddress ?? null,
      chargePerConsignment: lh.chargePerConsignment === true,
    });
  }
  legs.push({
    type: 'delivery',
    regionId: d.regionId,
    speedId: d.speedId,
    postcodeGroupId: d.postcodeGroupId,
    zones: (d.zones ?? []).filter((z) => z.active !== false).map((z) => z.zone),
  });
  return legs;
}

/** Override-edit mode context (Kevin 2026-09-25). When set, the same
 *  modal renders as a per-client override editor: structure fields lock
 *  (read-only for context), only the fields backed by
 *  tblBulkRunScheduleOverride columns are editable, and Save routes to
 *  the override PUT endpoint instead of the base upsert.
 *
 *  Two entry paths converge here:
 *   1. Clicking a nested override row on the Schedules NEW list
 *      (SchedulesNew.tsx OverrideNestedRow row-click).
 *   2. Clicking "Edit override" or "Configure override" next to an
 *      attached client on a BASE schedule's Clients tab.
 *  Both trigger the parent's onOpenOverride callback with this payload. */
export interface OverrideEditContext {
  clientId: number;
  clientCode: string;
  clientName: string;
  /** Field labels the client differs on ("Auto-book off (base on);
   *  Cut-off 24 all days" etc.). Empty when there is no existing
   *  override for this client yet ("Configure override" entry). */
  deltaLabels: string[];
}

interface Props {
  scheduleId: number | null;
  onClose: () => void;
  /** Open the Attach Clients modal for a schedule id. Callback owned by
   *  the parent (SchedulesNew.tsx) which manages `attachScheduleId`
   *  state, so the AttachClientsModal stays a single instance at the
   *  page level even when the detail modal triggers it. */
  onAttachClients: (scheduleId: number) => void;
  /** Navigate the modal to a different schedule id (e.g. jumping from
   *  a base schedule to one of its overrides via the Client Overrides
   *  section). Updates the ?edit=<id> URL param via the parent. */
  onOpenSchedule: (scheduleId: number) => void;
  /** Re-open this modal in override-edit mode for a specific client.
   *  Called from the Clients tab "Edit override" / "Configure override"
   *  buttons and from any other place that wants to jump straight into
   *  a delta edit. The parent swaps its open-target state so the same
   *  modal instance re-renders as an override editor. */
  onOpenOverride: (scheduleId: number, client: OverrideEditContext) => void;
  /** When set, the modal opens in override-edit mode for the named
   *  client. Structure is locked; only fields backed by
   *  tblBulkRunScheduleOverride columns are editable; Save routes to
   *  the override PUT endpoint instead of the base upsert. */
  overrideMode?: OverrideEditContext | null;
}

export function ScheduleDetailModal({
  scheduleId,
  onClose,
  onAttachClients,
  onOpenSchedule,
  onOpenOverride,
  overrideMode = null,
}: Props) {
  const isOverride = overrideMode != null;
  const [tab, setTab] = useState<ModalTab>('route');
  const query = useSchedulesV2Detail(scheduleId);
  const data = query.data;
  const qc = useQueryClient();
  const auth = useAuth();
  const tenantId = auth.currentTenantId ?? 0;
  const toast = useToast();
  // Not-found guard for ?edit=99999999 style URLs. Backend returns
  // 200 + null for missing ids; without this the modal sits in
  // "loading" forever because retry:false suppresses error surfacing.
  // Audit HIGH #7 (2026-09-17).
  useEffect(() => {
    if (scheduleId == null) return;
    if (query.isLoading || query.isFetching) return;
    if (query.data == null && !query.isError) {
      toast.show(`Schedule #${scheduleId} not found.`, 'error');
      onClose();
    }
  }, [scheduleId, query.isLoading, query.isFetching, query.data, query.isError, toast, onClose]);
  // Kevin 2026-09-25: the compact `<ClientOverrideEditor>` popup is
  // retired as an entry point. Both the nested-row click on the Schedules
  // list and the "Edit override" / "Configure override" buttons on the
  // Clients tab of a BASE schedule now re-open this same modal in
  // override-edit mode (see `overrideMode` prop + `onOpenOverride`
  // callback above). ClientOverrideEditor.tsx was deleted on 2026-10-13;
  // see the note at the top of this file. It used to be left on disk
  // untouched; nothing renders it.

  const [formName, setFormName] = useState('');
  const [formDescription, setFormDescription] = useState('');
  const [formAutoBook, setFormAutoBook] = useState(false);
  // F21 (Steve 2026-09-20): header-level bookable flag. Separate from
  // AutoBook - IsActive gates whether the schedule can be booked at all;
  // AutoBook gates book-immediately vs stage. Default true so freshly
  // seeded schedules with no explicit value stay bookable.
  const [formIsActive, setFormIsActive] = useState(true);
  // Spec 6.1 rule 5: "Who can book this schedule" is a real control now. It
  // was a disabled radio pair whose checked state was derived from
  // clientIds.length, so it both lied on a default that had a client
  // configured and could not be changed. State lives here rather than in
  // ClientsTab because it ships in the Save body with everything else.
  const [formIsDefault, setFormIsDefault] = useState(true);
  // D2: hide same-lane defaults from this schedule's clients. Only shown,
  // and only sent as true, on a schedule for specific clients.
  const [formBlockDefaults, setFormBlockDefaults] = useState(false);
  // F13 (Steve 2026-09-20): client-facing display copy. Empty string is
  // saved as NULL so the backend can distinguish "cleared" from "unset".
  const [formDisplayName, setFormDisplayName] = useState('');
  // Occurrences ahead. Kept as a string so an empty box means "leave it
  // alone", which is different from any number the operator could type.
  const [formOccurrencesAhead, setFormOccurrencesAhead] = useState('');
  // The preview follows the box, but a request per keystroke would be
  // three wasted round trips on the way from 5 to 12. 350ms is long enough
  // to finish typing a two-digit number and short enough to feel live.
  const [debouncedOccurrences, setDebouncedOccurrences] = useState<string>('');
  useEffect(() => {
    const t = setTimeout(() => setDebouncedOccurrences(formOccurrencesAhead), 350);
    return () => clearTimeout(t);
  }, [formOccurrencesAhead]);
  const [formDisplayDescription, setFormDisplayDescription] = useState('');
  const [formLegs, setFormLegs] = useState<Leg[]>([]);
  const [formDays, setFormDays] = useState<DayForm[]>(() => seedDaysFromDto([]));
  const [saveError, setSaveError] = useState<string | null>(null);
  // Not an error: the save succeeded, the schedule just stayed on one row
  // per day. Held so the modal can say so instead of closing silently.
  const [convertNotice, setConvertNotice] = useState<string | null>(null);
  // FE5: tote scanning edits on the delivery leg's final-mile routes, keyed by
  // route id. The baseline is the route as it was at the first edit, so a
  // background refetch cannot move the master the save says it expects.
  const [toteEdits, setToteEdits] = useState<Record<number, { baseline: RouteToteDraft; draft: RouteToteDraft }>>({});
  // Its own slot, not saveError: the reseed after a saved schedule clears
  // saveError, and this message has to outlive that.
  const [routeSaveError, setRouteSaveError] = useState<string | null>(null);
  /** Routes whose tote save the server refused for good (changed elsewhere,
   *  gone, no access). Sending the same edit again would be refused again. */
  const [refusedToteRoutes, setRefusedToteRoutes] = useState<ReadonlySet<number>>(new Set());
  const [routesSaving, setRoutesSaving] = useState(false);
  const [seededForId, setSeededForId] = useState<number | null>(null);
  // Tier 2 - Collection zone group + individual postcodes + coverage
  // polygons. Editable on the detail modal write-side, mirroring the
  // legacy /schedules parity added to NewScheduleModal.
  const [formPickupPostcodeGroupId, setFormPickupPostcodeGroupId] = useState<number | null>(null);
  const [formParentSpeedId, setFormParentSpeedId] = useState<number | null>(null);
  const [formDeliveryState, setFormDeliveryState] = useState<number | null>(null);
  const [formPickupBoxDiscount, setFormPickupBoxDiscount] = useState<number | null>(null);
  const [formDropOffLocationId, setFormDropOffLocationId] = useState<number | null>(null);
  const [formApplyPickupCutoff, setFormApplyPickupCutoff] = useState(false);
  const [formPickupCutoff, setFormPickupCutoff] = useState<number | null>(null);
  const [formPostcodeIds, setFormPostcodeIds] = useState<number[]>([]);
  const [formPolygonIds, setFormPolygonIds] = useState<number[]>([]);
  // ─── Override-mode state (Kevin 2026-09-25) ──────────────────────
  // When `overrideMode != null`, the modal renders as a per-client
  // delta editor. Each state variable below shadows a column on
  // tblBulkRunScheduleOverride. All start `null` / empty ("inherit
  // from base") and get seeded from the existing override row (if any)
  // once the listOverrides query resolves. On save we ship the current
  // value only when it differs from the base seeded value; otherwise
  // ship `null` so the override row drops that column (client falls
  // back to the base). See computeOverridePutBody() below.
  const [ovIsActive, setOvIsActive] = useState<boolean | null>(null);
  const [ovDisplayName, setOvDisplayName] = useState<string>('');
  // Not edited here, carried so a save does not drop it. See the comment
  // where it goes back into scheduleScope.
  // A string, not a number, because blank has to stay tellable apart from
  // every number the operator could type: blank means this client inherits
  // the schedule, and 1 is a real and very different answer.
  const [ovOccurrencesAhead, setOvOccurrencesAhead] = useState<string>('');
  const [ovDisplayDescription, setOvDisplayDescription] = useState<string>('');
  // WeekDays override lives as a set of ISO day numbers (1=Mon..7=Sun);
  // converted to the 7-char mask on save via daysToMask().
  const [ovWeekDays, setOvWeekDays] = useState<number[]>([]);
  const [ovCutoffDay, setOvCutoffDay] = useState<number | null>(null);
  const [ovCutoffTime, setOvCutoffTime] = useState<string>('');
  // Collection-scope override fields (five columns; the remaining
  // "additionalItemChargingLogic" column is not yet surfaced in the UI
  // and is preserved on save via the existing override row).
  const [ovCollSpeedId, setOvCollSpeedId] = useState<number | null>(null);
  const [ovCollZoneGroupId, setOvCollZoneGroupId] = useState<number | null>(null);
  const [ovCollPickupTimeMode, setOvCollPickupTimeMode] = useState<string>('');
  const [ovCollPickupWindowStart, setOvCollPickupWindowStart] = useState<string>('');
  const [ovCollPickupWindowEnd, setOvCollPickupWindowEnd] = useState<string>('');
  // Delivery-scope override fields (two columns).
  const [ovDelSpeedId, setOvDelSpeedId] = useState<number | null>(null);
  const [ovDelZoneGroupId, setOvDelZoneGroupId] = useState<number | null>(null);
  // Seeded existing override row for this client, or null if none exists
  // yet ("Configure override" entry). Populated from a filtered
  // listOverrides call because the backend has no single-client GET
  // endpoint today (checked schedulesV2Service; only list + PUT +
  // DELETE). Cheap because listOverrides is already fetched by the
  // Clients tab under the same query key.
  const [ovSeeded, setOvSeeded] = useState<boolean>(false);

  // Snapshot of the seeded form state for dirty-state tracking.
  // A no-op Save on a legacy per-client schedule would still trigger
  // the "migration to a link row happens on next save" side effect,
  // so we gate Save on the form actually differing from the seed.
  const [initialSnapshot, setInitialSnapshot] = useState<string>('');
  // F7 (Steve 2026-09-20): canonical seeded projections for zones +
  // linehauls, captured at seed time. Compared against derived.* on
  // save so we can send `null` (preserve) when the operator did not
  // touch that array, vs `[...]` (replace) when they did. Prevents the
  // save payload from silently wiping BulkZoneSchedule rows when the
  // operator only edits e.g. the description on a schedule that has
  // its delivery geography stored as zone rows.
  const [seededZonesJson, setSeededZonesJson] = useState<string | null>(null);
  // M4/B4: explicit operator choice to give every day the same zone set when
  // the days currently differ. Off by default; the server refuses the save
  // without it.
  const [applyZonesToAllDays, setApplyZonesToAllDays] = useState(false);
  const [seededLinehaulsJson, setSeededLinehaulsJson] = useState<string | null>(null);
  // UC #1206 retest: the row sets of a duplicate-row refusal, and the pick
  // loaded into the form, sent with the next Save.
  const [dupConflict, setDupConflict] = useState<DuplicateDayRowConflict | null>(null);
  const [pendingPick, setPendingPick] = useState<DuplicateDayRowPick | null>(null);
  // The schedule whose save was refused for duplicate rows. Its cached
  // detail may name rows that are gone.
  const refusedDetailId = useRef<number | null>(null);
  // The rows of one set all have the same zones, so once a set is loaded the
  // days no longer differ, whatever the first load said.
  const zonesDifferByDay = !pendingPick && !!data?.zonesDifferByDay;

  const currentSnapshot = useMemo(
    () => JSON.stringify({
      name: formName, description: formDescription, autoBook: formAutoBook,
      isActive: formIsActive,
      isDefault: formIsDefault,
      blockDefaults: formBlockDefaults,
      displayName: formDisplayName, displayDescription: formDisplayDescription,
      occurrencesAhead: formOccurrencesAhead,
      legs: formLegs, days: formDays,
      pickupPostcodeGroupId: formPickupPostcodeGroupId,
      parentSpeedId: formParentSpeedId,
      deliveryState: formDeliveryState,
      pickupBoxDiscount: formPickupBoxDiscount,
      dropOffLocationId: formDropOffLocationId,
      applyPickupCutoff: formApplyPickupCutoff,
      pickupCutoff: formPickupCutoff,
      postcodeIds: formPostcodeIds,
      polygonIds: formPolygonIds,
    }),
    [formName, formDescription, formAutoBook, formIsActive, formIsDefault, formBlockDefaults,
     formDisplayName, formDisplayDescription, formOccurrencesAhead,
     formLegs, formDays,
     formPickupPostcodeGroupId, formParentSpeedId, formDeliveryState,
     formPickupBoxDiscount, formDropOffLocationId, formApplyPickupCutoff,
     formPickupCutoff, formPostcodeIds, formPolygonIds],
  );
  const isDirty = initialSnapshot !== '' && currentSnapshot !== initialSnapshot;
  // Override mode saves the ov* fields (the override PUT), which isDirty does
  // not see. Their baseline is taken once the override seed has landed, so
  // opening an override and touching nothing is clean.
  const ovSnapshot = useMemo(
    () => JSON.stringify({
      ovIsActive, ovDisplayName, ovOccurrencesAhead, ovDisplayDescription,
      ovWeekDays, ovCutoffDay, ovCutoffTime,
      ovCollSpeedId, ovCollZoneGroupId, ovCollPickupTimeMode, ovCollPickupWindowStart, ovCollPickupWindowEnd,
      ovDelSpeedId, ovDelZoneGroupId,
    }),
    [ovIsActive, ovDisplayName, ovOccurrencesAhead, ovDisplayDescription,
     ovWeekDays, ovCutoffDay, ovCutoffTime,
     ovCollSpeedId, ovCollZoneGroupId, ovCollPickupTimeMode, ovCollPickupWindowStart, ovCollPickupWindowEnd,
     ovDelSpeedId, ovDelZoneGroupId],
  );
  const [ovInitialSnapshot, setOvInitialSnapshot] = useState('');
  useEffect(() => {
    if (!ovSeeded) { setOvInitialSnapshot(''); return; }
    setOvInitialSnapshot((prev) => (prev === '' ? ovSnapshot : prev));
  }, [ovSeeded, ovSnapshot]);
  const ovDirty = ovInitialSnapshot !== '' && ovSnapshot !== ovInitialSnapshot;
  const roster = useScheduleRoster(data);
  // FE5: the routes whose tote state the operator changed. Only these are
  // sent, each on its own narrow request after the schedule.
  const routeAccess = usePageAccess(['ro-recurring-routes']);
  const toteReadOnlyReason = isOverride
    ? 'Tote scanning belongs to the route, so a client override cannot change it.'
    : routeAccess !== 'allowed'
      ? 'Changing tote scanning needs access to Recurring Routes.'
      : null;
  const changedToteRoutes = roster.routes.flatMap((r) => {
    const e = toteEdits[r.routeId];
    return e && isToteDraftChanged(e.baseline, e.draft) ? [{ route: r, ...e }] : [];
  });
  const routesDirty = !isOverride && changedToteRoutes.length > 0;
  // Undoing the refused change on the card clears this, so other edits can
  // still be saved without reopening the schedule.
  const toteRefused = !isOverride && changedToteRoutes.some((c) => refusedToteRoutes.has(c.route.routeId));
  const toteEditor: RouteToteEditor = {
    draftFor: (r) => toteEdits[r.routeId]?.draft ?? toteDraftFromRoute(r),
    onChange: (r, draft) => setToteEdits((prev) => ({
      ...prev,
      [r.routeId]: { baseline: prev[r.routeId]?.baseline ?? toteDraftFromRoute(r), draft },
    })),
    readOnlyReason: toteReadOnlyReason,
  };
  // What closing the drawer would lose: everything the mode's Save sends,
  // including a loaded duplicate-row pick and changed route tote state.
  const drawerDirty = isOverride ? ovDirty : isDirty || pendingPick != null || routesDirty;
  // Moves inside the editor (another schedule, into or out of override mode)
  // drop the edits too, so they ask the same question first. They change the
  // ?edit= search only, which the drawer's navigation guard leaves alone.
  const confirm = useConfirm();
  const guardMove = (go: () => void) => {
    if (!drawerDirty) { go(); return; }
    void confirm(DISCARD_QUESTION).then((ok) => { if (ok) go(); });
  };

  // Only ask for a preview once the typed value is usable. An out-of-range
  // number has no answer worth showing, and blank means "the schedule's own
  // value", which the server resolves.
  const previewN = (() => {
    const t = debouncedOccurrences.trim();
    if (t === '') return null;
    const v = Number.parseInt(t, 10);
    return Number.isNaN(v) || v < 1 || v > 60 ? null : v;
  })();
  // Both shapes, deliberately. Storing a per-schedule N needs the detail
  // row, so the FIELD is collapsed-only, but "which dates does this offer"
  // is a fair question about any schedule and the server answers it the
  // same way for both: an old-shape schedule falls back to one week's
  // worth, which is what the booking page uses for it today. Gating the
  // preview on isCollapsed would have hidden it from almost every schedule
  // on the tenant, which is most of the value.
  const occurrencesQuery = useScheduleOccurrences(scheduleId, previewN);

  // 1 to 60, matching the CHECK on the column. Blank is valid only when
  // nothing is stored: the server ignores a blank, so clearing a stored
  // number would silently keep it.
  const occurrencesAheadError = (() => {
    const t = formOccurrencesAhead.trim();
    if (t === '') {
      return data?.isCollapsed && data.occurrencesAhead != null
        ? 'A saved number cannot be cleared. Enter a number from 1 to 60.'
        : null;
    }
    const n = Number.parseInt(t, 10);
    if (!(Number.isNaN(n) || n < 1 || n > 60)) return null;
    // A stored number cannot be blanked, so do not offer it.
    return data?.isCollapsed && data.occurrencesAhead != null
      ? 'Enter a number from 1 to 60.'
      : 'Enter a number from 1 to 60, or leave blank.';
  })();
  // Override mode locks the window inputs, so only the base form checks them.
  const windowError = isOverride ? null : deliveryWindowError(formDays);

  // Seed form state once per scheduleId. Deliberately NOT keyed on
  // `data` reference: React Query invalidations after attach/detach
  // return a fresh reference and would otherwise blow away mid-edit
  // state. Close+reopen (scheduleId changes back through null) is the
  // signal to reseed.
  // UC #1206 retest: the seed body, shared by the first load and by a row
  // set the operator picks after a duplicate-row refusal. `keepRowIds`
  // limits the days to those rows; the picked set becomes the baseline, so
  // an untouched save sends zones and legs as null and each kept row keeps
  // its own.
  const seedForm = useCallback((data: ScheduleGroup, keepRowIds?: number[]) => {
    const seedName = data.name ?? '';
    const seedDescription = data.description ?? '';
    // NULL AutoBook means off, matching the list toggle and booking (ISNULL(AutoBook,0)).
    const seedAutoBook = data.autoBook === true;
    const seedIsActive = data.isActive ?? true;
    // Spec 6.1: the header's own flag. The fallback is the pre-6.1
    // derivation, kept only for a cached payload that pre-dates the field;
    // once the API ships it, data.isDefault is always present.
    const seedIsDefault = data.isDefault
      ?? (data.legacyClientId == null && data.clientIds.length === 0);
    const seedBlockDefaults = data.blockDefaults === true;
    const seedDisplayName = data.displayName ?? '';
    const seedDisplayDescription = data.displayDescription ?? '';
    const seedLegs = seedLegsFromDto(data);
    const seedDays = seedDaysFromDto(keepRowIds
      ? data.dayWindows.filter((d) => d.id != null && keepRowIds.includes(d.id))
      : data.dayWindows);
    // F7 (Steve 2026-09-20): run the same derivation the render memo
    // uses so the seeded canonical string and the first-render current
    // canonical string agree. Any mismatch after seed = the operator
    // touched a zone / linehaul leg in the chain builder.
    const initialDerived = deriveFromLegs(seedLegs, seedDays);
    const seedPickupPostcodeGroupId = data.pickupPostcodeGroupId ?? null;
    const seedParentSpeedId = data.parentSpeedId ?? null;
    const seedDeliveryState = data.deliveryState ?? null;
    const seedPickupBoxDiscount = data.pickupBoxDiscount ?? null;
    const seedDropOffLocationId = data.dropOffLocationId ?? null;
    const seedApplyPickupCutoff = data.applyPickupCutoff === true;
    const seedPickupCutoff = data.pickupCutoff ?? null;
    // Blank on an old-shape schedule: it has no detail row, so there is no
    // value to show and nothing the box could usefully say.
    const seedOccurrencesAhead = data.occurrencesAhead != null
      ? String(data.occurrencesAhead) : '';
    const seedPostcodeIds = [...(data.postcodeIds ?? [])];
    const seedPolygonIds = [...(data.polygonIds ?? [])];
    setFormName(seedName);
    setFormDescription(seedDescription);
    setFormAutoBook(seedAutoBook);
    setFormIsActive(seedIsActive);
    setFormIsDefault(seedIsDefault);
    setFormBlockDefaults(seedBlockDefaults);
    setFormDisplayName(seedDisplayName);
    setFormDisplayDescription(seedDisplayDescription);
    setFormOccurrencesAhead(seedOccurrencesAhead);
    setFormLegs(seedLegs);
    setFormDays(seedDays);
    setFormPickupPostcodeGroupId(seedPickupPostcodeGroupId);
    setFormParentSpeedId(seedParentSpeedId);
    setFormDeliveryState(seedDeliveryState);
    setFormPickupBoxDiscount(seedPickupBoxDiscount);
    setFormDropOffLocationId(seedDropOffLocationId);
    setFormApplyPickupCutoff(seedApplyPickupCutoff);
    setFormPickupCutoff(seedPickupCutoff);
    setFormPostcodeIds(seedPostcodeIds);
    setFormPolygonIds(seedPolygonIds);
    setSaveError(null);
    // F7: cache canonical seed for zones + linehauls. Compared against
    // current derived on save to decide null (preserve) vs [...] (replace).
    setSeededZonesJson(JSON.stringify(initialDerived.zones));
    setApplyZonesToAllDays(false);
    setSeededLinehaulsJson(JSON.stringify(initialDerived.linehauls.map(canonicalLinehaul)));
    setInitialSnapshot(JSON.stringify({
      name: seedName, description: seedDescription, autoBook: seedAutoBook,
      isActive: seedIsActive,
      isDefault: seedIsDefault,
      blockDefaults: seedBlockDefaults,
      displayName: seedDisplayName, displayDescription: seedDisplayDescription,
      occurrencesAhead: seedOccurrencesAhead,
      legs: seedLegs, days: seedDays,
      pickupPostcodeGroupId: seedPickupPostcodeGroupId,
      parentSpeedId: seedParentSpeedId,
      deliveryState: seedDeliveryState,
      pickupBoxDiscount: seedPickupBoxDiscount,
      dropOffLocationId: seedDropOffLocationId,
      applyPickupCutoff: seedApplyPickupCutoff,
      pickupCutoff: seedPickupCutoff,
      postcodeIds: seedPostcodeIds,
      polygonIds: seedPolygonIds,
    }));
  }, []);

  useEffect(() => {
    if (!data) return;
    if (seededForId === data.scheduleId) return;
    seedForm(data);
    setSeededForId(data.scheduleId);
    setDupConflict(null);
    setPendingPick(null);
  }, [data, seededForId, seedForm]);

  // Reset the seed key on close so reopening the same scheduleId
  // reseeds from the (possibly refetched) data.
  useEffect(() => {
    if (scheduleId == null) {
      setSeededForId(null);
      setInitialSnapshot('');
      setSeededZonesJson(null);
      setSeededLinehaulsJson(null);
      setOvSeeded(false);
      // UC #1209: the modal stays mounted, so a not-collapsed notice from
      // the last save would otherwise reappear on the next schedule opened.
      setConvertNotice(null);
    }
  }, [scheduleId]);

  // FE5: route tote edits belong to the schedule they were made on.
  useEffect(() => {
    setToteEdits({});
    setRouteSaveError(null);
    setRefusedToteRoutes(new Set());
  }, [scheduleId]);

  // After a duplicate-row refusal, drop the cached detail when the modal
  // closes or moves on, so opening the schedule again waits for the server.
  // A form seeded from the old copy would save the old row ids, and the
  // server would replace the rows that are live now.
  useEffect(() => () => {
    if (refusedDetailId.current == null) return;
    qc.removeQueries({ queryKey: schedulesV2Keys.detail(tenantId, refusedDetailId.current) });
    refusedDetailId.current = null;
  }, [scheduleId, qc, tenantId]);

  // Reset the override-mode seed flag when the modal transitions in or
  // out of override mode, or the target client changes, so the next
  // ovListQuery success reseeds cleanly. A footer error or notice from the
  // other mode's save does not apply here either (UC #1206 a).
  useEffect(() => {
    setOvSeeded(false);
    setSaveError(null);
    setConvertNotice(null);
  }, [isOverride, overrideMode?.clientId]);

  const lookupsQuery = useQuery({
    queryKey: schedulesV2Keys.lookups(tenantId),
    queryFn: () => scheduleService.lookups().then((r) => r.response),
    staleTime: 5 * 60_000,
  });
  const lookups = useMemo(
    () => ({
      depots: lookupsQuery.data?.depots ?? [],
      speeds: lookupsQuery.data?.speeds ?? [],
      postcodeGroups: (lookupsQuery.data?.postcodeGroups ?? []).map((g) => ({
        id: g.id, name: g.name, depotId: g.depotId ?? null,
      })),
      storageStates: lookupsQuery.data?.storageStates ?? [],
      deliveryStates: lookupsQuery.data?.deliveryStates ?? [],
      pickupBoxDiscounts: lookupsQuery.data?.pickupBoxDiscounts ?? [],
      linehaulRuns: (lookupsQuery.data?.linehaulRuns ?? []).map((r) => ({
        id: r.id, runName: r.runName, fromDepotId: r.fromDepotId, toDepotId: r.toDepotId, mode: r.mode,
      })),
      zoneNumbers: lookupsQuery.data?.zoneNumbers ?? [],
      zones: lookupsQuery.data?.zones ?? [],
      dropOffLocations: lookupsQuery.data?.dropOffLocations ?? [],
    }),
    [lookupsQuery.data],
  );

  // Coverage polygons - lazy-fetched on modal open, cached.
  const polygonsQuery = useQuery({
    queryKey: schedulesV2Keys.bulkPolygons(tenantId),
    queryFn: () => bulkPolygonService.list().then((r) => r.response),
    staleTime: 5 * 60_000,
    enabled: scheduleId != null,
  });
  // Perimeter spec 4.5: Schedules polygons only, plus every polygon this
  // schedule already uses (as loaded, or ticked since) so an untagged one
  // still shows and survives the next save (Q2).
  const schedulePolygons = useMemo(
    () => polygonsForApp(polygonsQuery.data ?? [], 'SCHEDULES',
      [...(query.data?.polygonIds ?? []), ...formPolygonIds]),
    [polygonsQuery.data, query.data?.polygonIds, formPolygonIds]);

  // Override-mode: fetch every override on this schedule and pick out
  // the one for our client, if any. No single-client GET endpoint
  // exists yet, so we filter the list response. Cheap because the
  // Clients tab already fetches this under the same query key.
  //
  // F25: enabled in BASE mode too, not just override mode. The occurrences
  // field needs to know whether any linked client holds an override, because
  // a schedule-level change does not reach those clients and without the
  // hint that reads as the field being broken. Same query key as the Clients
  // tab, so in practice this is a cache hit rather than a second fetch.
  const ovListQuery = useQuery({
    queryKey: schedulesV2Keys.overrides(tenantId, scheduleId ?? 0),
    queryFn: () => schedulesV2Service.listOverrides(scheduleId!),
    enabled: scheduleId != null,
    staleTime: 30_000,
  });

  // F25: how many linked clients hold their OWN occurrences number. Only the
  // schedule scope carries it, so a client with a delivery-speed override and
  // no occurrences override is not counted: the question being answered is
  // "will my edit to this field reach everyone", not "who has any override".
  const clientsOverridingOccurrences = useMemo(
    () => (ovListQuery.data ?? []).filter(
      (o) => o.schedule?.occurrencesAhead != null).length,
    [ovListQuery.data]);
  const ovExisting = useMemo<ScheduleOverride | null>(() => {
    if (!isOverride || !overrideMode || !ovListQuery.data) return null;
    return ovListQuery.data.find((o) => o.clientId === overrideMode.clientId) ?? null;
  }, [isOverride, overrideMode, ovListQuery.data]);

  // Seed override state from the existing delta row (if any). Runs once
  // per override-mode session per client; every field falls back to the
  // base schedule value when the override row is missing that column,
  // so the initial form matches what the client actually resolves to
  // today. Placed here (after ovListQuery + ovExisting) so its deps
  // resolve without a use-before-declaration.
  useEffect(() => {
    if (!isOverride || !overrideMode || !data) return;
    if (ovListQuery.isLoading || ovListQuery.isFetching) return;
    if (ovSeeded) return;
    const ex = ovExisting;
    // Schedule scope.
    setOvIsActive(ex?.schedule?.isActive ?? data.isActive);
    setOvDisplayName(ex?.schedule?.displayName ?? data.displayName ?? '');
    setOvOccurrencesAhead(
      ex?.schedule?.occurrencesAhead != null ? String(ex.schedule.occurrencesAhead) : '',
    );
    setOvDisplayDescription(ex?.schedule?.displayDescription ?? data.displayDescription ?? '');
    const maskDays = ex?.schedule?.weekDays
      ? parseMaskToDays(ex.schedule.weekDays)
      : data.dayWindows.map((d) => d.dayOfWeek);
    setOvWeekDays(maskDays);
    // The base has per-day cutoffs; the override has ONE shared pair.
    // Seed the shared pair from the override if set, otherwise from
    // the first enabled base day (falling back to today's default).
    const firstDay = data.dayWindows[0] ?? null;
    setOvCutoffDay(ex?.schedule?.cutoffDay ?? firstDay?.cutoffDay ?? null);
    setOvCutoffTime(ex?.schedule?.cutoffTime ?? firstDay?.cutoffTime ?? '');
    // Collection scope. Seed from override row first; if the override
    // has no value for a field, use the base's equivalent so the input
    // shows what the client would resolve to today.
    setOvCollSpeedId(ex?.collection?.speedId ?? data.pickupRatingSpeed ?? null);
    setOvCollZoneGroupId(ex?.collection?.zoneGroupId ?? data.pickupPostcodeGroupId ?? null);
    setOvCollPickupTimeMode(ex?.collection?.pickupTimeMode ?? '');
    setOvCollPickupWindowStart(ex?.collection?.pickupWindowStart ?? '');
    setOvCollPickupWindowEnd(ex?.collection?.pickupWindowEnd ?? '');
    // Delivery scope.
    setOvDelSpeedId(ex?.delivery?.speedId ?? data.speedId ?? null);
    setOvDelZoneGroupId(ex?.delivery?.zoneGroupId ?? data.postcodeGroupId ?? null);
    setOvSeeded(true);
  }, [isOverride, overrideMode, data, ovExisting, ovListQuery.isLoading, ovListQuery.isFetching, ovSeeded]);

  // Postcode add/remove now owned by PostcodeLookupInput; the parent
  // only receives the final ids via onPostcodeIdsChange.
  const togglePolygon = (id: number) =>
    setFormPolygonIds((prev) => prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id].sort((a, b) => a - b));

  // Walk the leg chain to pull the flat fields the backend upsert
  // needs. Same rules as NewScheduleModal.derived. Extracted to
  // `deriveFromLegs` so the seed useEffect can run the identical
  // derivation on the seeded legs and cache the initial output for
  // F7 dirty-detection.
  const derived = useMemo(() => deriveFromLegs(formLegs, formDays), [formLegs, formDays]);
  // The route picture sits at the top of the drawer; picking a leg in it
  // shows the Route schedule tab and opens that leg's card.
  const picture = useRoutePicture({
    legs: formLegs, lookups, scheduleName: data?.name ?? undefined,
    onPickLeg: () => setTab('route'),
  });
  // UC #1152/#1153: the availability function offers a postcode only from a
  // row whose depot is the schedule's Region. When none of the group's rows
  // are, the dates below would never be offered, so the preview says so.
  // Same query key as the warning on the delivery leg, so one fetch serves both.
  const legCheckQuery = useLegCheck(derived.postcodeGroupId, derived.regionId || null, derived.speedId);

  // F7 (Steve 2026-09-20): compare current derived output against the
  // seeded canonical strings so we can send `null` on unchanged
  // collections. seededXJson is set inside the seed useEffect; before
  // the first seed lands, both flags stay false so the empty payload
  // never wins.
  const currentZonesJson = useMemo(() => JSON.stringify(derived.zones), [derived.zones]);
  const currentLinehaulsJson = useMemo(
    () => JSON.stringify(derived.linehauls.map(canonicalLinehaul)),
    [derived.linehauls],
  );
  const zonesDirty = seededZonesJson !== null && seededZonesJson !== currentZonesJson;
  const linehaulsDirty = seededLinehaulsJson !== null && seededLinehaulsJson !== currentLinehaulsJson;

  const saveMut = useMutation({
    mutationFn: (body: ScheduleGroupUpsertBody) =>
      body.scheduleId != null && body.scheduleId > 0
        ? schedulesV2Service.update(body.scheduleId, body)
        : schedulesV2Service.create(body),
    onSuccess: (saved) => {
      setDupConflict(null);
      setPendingPick(null);
      qc.invalidateQueries({ queryKey: schedulesV2Keys.listAll(tenantId) });
      const refetchDetail = data?.scheduleId != null
        ? qc.invalidateQueries({ queryKey: schedulesV2Keys.detail(tenantId, data.scheduleId) })
        : null;
      // The save worked either way. When the schedule could not be
      // collapsed onto one row the backend says why, and closing the modal
      // here would throw that away: the operator would see a successful
      // save and no hint that the occurrences field is still unavailable,
      // or that two of their days disagree. So stay open and show it.
      // UC #1209: reseed from the server once the refetch lands, so new
      // day rows get their ids, removed days stay removed and the dirty
      // snapshot matches what was saved. Clearing the seed key before the
      // refetch resolves would reseed from the stale copy instead. Only
      // the schedule that was saved is reseeded: if the operator has moved
      // on to another one by the time the refetch lands, leave it alone.
      const savedId = data?.scheduleId ?? null;
      const reseed = () => void refetchDetail?.then(() =>
        setSeededForId((current) => (current === savedId ? null : current)));
      if (saved?.convertRefusalReasons) {
        setConvertNotice(convertNoticeText(saved.convertRefusalReasons));
      }
      // FE5: the schedule is saved; now the routes. A route that fails keeps
      // the drawer open on a reseeded (clean) schedule, so Save sends only
      // the route again.
      if (toteQueue.current.length > 0) {
        void saveToteRoutes(true).then((ok) => {
          if (!ok || saved?.convertRefusalReasons) { reseed(); return; }
          onClose();
        });
        return;
      }
      if (saved?.convertRefusalReasons) {
        reseed();
        return;
      }
      onClose();
    },
    // n1: a refusal (F1) carries a messageId; show it so it can be quoted.
    onError: (e: Error, sent) => {
      // UC #1206 retest D3: a duplicate-row refusal carries the row sets;
      // show the picker instead of the support-only message. A stale pick
      // comes back the same way with a fresh list.
      const body = e instanceof ApiError
        ? (e.body as { code?: unknown; conflict?: DuplicateDayRowConflict } | null)
        : null;
      if (body?.code === 'duplicateDayRows' && body.conflict) {
        const refusedId = sent.scheduleId ?? null;
        if (refusedId !== scheduleId) {
          // Closed before the refusal arrived, so the cleanup above has
          // already run and there is no form left to show the picker on.
          if (refusedId != null) {
            qc.removeQueries({ queryKey: schedulesV2Keys.detail(tenantId, refusedId) });
          }
          toast.show(`Schedule #${refusedId} was not saved: some days have more than one row. Open it again to choose which to keep.`, 'error');
          return;
        }
        setDupConflict(body.conflict);
        setPendingPick(null);
        refusedDetailId.current = refusedId;
        setSaveError(body.conflict.conflictDays.length === 0
          ? 'Nothing was saved. The rows on this schedule changed after you made your choice.'
          : pendingPick
          ? `${e.message} Choose again below.`
          : 'Nothing was saved. Some days have more than one row and they book differently; choose which to keep below.');
        return;
      }
      setSaveError(messageWithRef(e));
    },
  });

  // FE5: the route tote saves of one Save press, taken when it was pressed.
  const toteQueue = useRef<typeof changedToteRoutes>([]);
  /** Sends each changed route on its own request. Saved routes drop their
   *  edit; failed ones keep it so the next Save retries only them. Resolves
   *  true when every route saved. */
  const saveToteRoutes = async (scheduleSaved: boolean): Promise<boolean> => {
    const queue = toteQueue.current;
    toteQueue.current = [];
    setRoutesSaving(true);
    const failures: { routeId: number; routeName: string; reason: string; canRetry: boolean }[] = [];
    const savedIds: number[] = [];
    await Promise.all(queue.map(async ({ route, baseline, draft }) => {
      try {
        await recurringRouteService.setMasterBooking(route.routeId, toteMasterBody(baseline, draft));
        savedIds.push(route.routeId);
      } catch (e) {
        const status = e instanceof ApiError ? e.status : undefined;
        const message = e instanceof ApiError ? (e.body as { message?: unknown } | null)?.message : undefined;
        failures.push({
          routeId: route.routeId,
          routeName: route.name,
          reason: routeToteFailureReason(status, typeof message === 'string' ? message : undefined),
          canRetry: canRetryRouteTote(status),
        });
      }
    }));
    if (savedIds.length > 0) {
      // Refetch before dropping the edits, so the card goes from the edit
      // straight to the saved route without showing the old state between.
      await qc.invalidateQueries({ queryKey: ['schedules-v2-recurring-routes-for-schedule'] });
      setToteEdits((prev) => {
        const next = { ...prev };
        for (const id of savedIds) delete next[id];
        return next;
      });
    }
    setRoutesSaving(false);
    if (failures.length === 0) return true;
    setRefusedToteRoutes(new Set(failures.filter((f) => !f.canRetry).map((f) => f.routeId)));
    setRouteSaveError(routeToteFailureMessage(scheduleSaved, failures));
    return false;
  };

  // Override-mode save: PUT the delta rather than upserting the base.
  // Body is computed by comparing current override state against the
  // base seeded values; matching fields ship as `null` (removes that
  // column from the delta row) and differing fields ship the operator's
  // value. Empty scope blocks ship as `null` so the whole scope row is
  // dropped.
  const ovSaveMut = useMutation({
    mutationFn: (body: ScheduleOverridePutBody) =>
      schedulesV2Service.putOverride(scheduleId!, overrideMode!.clientId, body),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: schedulesV2Keys.listAll(tenantId) });
      qc.invalidateQueries({ queryKey: schedulesV2Keys.detailAll(tenantId) });
      qc.invalidateQueries({ queryKey: schedulesV2Keys.overridesAll(tenantId) });
      toast.show('Client override saved.', 'success');
      onClose();
    },
    onError: (e: Error) => {
      setSaveError(e.message);
      toast.show(`Save failed: ${e.message}`, 'error');
    },
  });

  // Build the override PUT body from current ov* state vs the base
  // seeded values. Each field ships as `null` when it equals base
  // (client falls back to base); otherwise ships the operator's value.
  // Empty-string / 0 / null in the operator's UI collapse into a
  // single "no override" nullish read via nzOrNull() so the "cleared"
  // input state and the "never touched" input state both resolve to
  // inherit-from-base.
  const buildOverridePutBody = (): ScheduleOverridePutBody => {
    if (!data || !overrideMode) {
      return { schedule: null, collection: null, delivery: null };
    }
    // Schedule scope.
    const baseWeekDays = data.dayWindows.map((d) => d.dayOfWeek);
    const weekDaysDiffers = !arraysEqual(ovWeekDays, baseWeekDays);
    const baseFirstDay = data.dayWindows[0] ?? null;
    const cutoffDayDiffers = ovCutoffDay !== (baseFirstDay?.cutoffDay ?? null);
    const cutoffTimeDiffers =
      (nzOrNull(ovCutoffTime) ?? null) !== (nzOrNull(baseFirstDay?.cutoffTime ?? null) ?? null);
    const isActiveDiffers = ovIsActive !== null && ovIsActive !== data.isActive;
    const displayNameDiffers = (nzOrNull(ovDisplayName) ?? null) !== (nzOrNull(data.displayName) ?? null);
    const displayDescDiffers =
      (nzOrNull(ovDisplayDescription) ?? null) !== (nzOrNull(data.displayDescription) ?? null);
    const scheduleScope: ScheduleScopeOverride = {
      cutoffDay: cutoffDayDiffers ? ovCutoffDay : null,
      cutoffTime: cutoffTimeDiffers ? nzOrNull(ovCutoffTime) : null,
      weekDays: weekDaysDiffers ? daysToMask(ovWeekDays) : null,
      isActive: isActiveDiffers ? ovIsActive : null,
      displayName: displayNameDiffers ? nzOrNull(ovDisplayName) : null,
      displayDescription: displayDescDiffers ? nzOrNull(ovDisplayDescription) : null,
      // NOT diffed against the base: the client's number has its own
      // field in override mode and is sent as typed.
      //
      // Sending null would NOT mean "leave it alone". The PUT replaces the
      // client's delta rows wholesale (ScheduleOverrideService removes the
      // existing rows before inserting), and null means "clear this field",
      // so a null here would wipe whatever the other editor, or the
      // 20261009179000 seed, had set. Round-tripping the loaded value is
      // what keeps this panel from silently undoing that.
      // Blank clears the client's own number so it inherits the schedule
      // again, which is what a null on this field means to the API.
      occurrencesAhead: ovOccurrencesAhead.trim() === ''
        ? null
        : Number.parseInt(ovOccurrencesAhead, 10),
    };
    const scheduleHasValues =
      scheduleScope.cutoffDay != null
      || scheduleScope.cutoffTime != null
      || scheduleScope.weekDays != null
      || scheduleScope.isActive != null
      || scheduleScope.displayName != null
      || scheduleScope.displayDescription != null
      || scheduleScope.occurrencesAhead != null;
    // Collection scope.
    const collSpeedDiffers = ovCollSpeedId !== (data.pickupRatingSpeed ?? null);
    const collZoneDiffers = ovCollZoneGroupId !== (data.pickupPostcodeGroupId ?? null);
    // Pickup-time-mode / windows are new override-only fields (no base
    // schedule columns to compare to). Ship non-empty values; empty
    // means "inherit from base".
    const collTimeModeVal = nzOrNull(ovCollPickupTimeMode);
    const collWindowStartVal = nzOrNull(ovCollPickupWindowStart);
    const collWindowEndVal = nzOrNull(ovCollPickupWindowEnd);
    const collectionScope: LegScopeOverride = {
      speedId: collSpeedDiffers ? ovCollSpeedId : null,
      zoneGroupId: collZoneDiffers ? ovCollZoneGroupId : null,
      pickupTimeMode: collTimeModeVal,
      pickupWindowStart: collWindowStartVal,
      pickupWindowEnd: collWindowEndVal,
      // Preserve the existing override's additionalItemChargingLogic
      // (there is no UI for it yet); null when there was none.
      additionalItemChargingLogic: ovExisting?.collection?.additionalItemChargingLogic ?? null,
    };
    const collectionHasValues =
      collectionScope.speedId != null
      || collectionScope.zoneGroupId != null
      || collectionScope.pickupTimeMode != null
      || collectionScope.pickupWindowStart != null
      || collectionScope.pickupWindowEnd != null
      || collectionScope.additionalItemChargingLogic != null;
    // Delivery scope.
    const delSpeedDiffers = ovDelSpeedId !== (data.speedId ?? null);
    const delZoneDiffers = ovDelZoneGroupId !== (data.postcodeGroupId ?? null);
    const deliveryScope: LegScopeOverride = {
      speedId: delSpeedDiffers ? ovDelSpeedId : null,
      zoneGroupId: delZoneDiffers ? ovDelZoneGroupId : null,
      pickupTimeMode: null,
      pickupWindowStart: null,
      pickupWindowEnd: null,
      additionalItemChargingLogic: null,
    };
    const deliveryHasValues = deliveryScope.speedId != null || deliveryScope.zoneGroupId != null;
    return {
      schedule: scheduleHasValues ? scheduleScope : null,
      collection: collectionHasValues ? collectionScope : null,
      delivery: deliveryHasValues ? deliveryScope : null,
    };
  };
  // Rule 11: per field, whether this client inherits or has its own value.
  const ovSources = isOverride && ovSeeded
    ? overrideSources(ovExisting, buildOverridePutBody(), editedFields(ovInitialSnapshot, ovSnapshot))
    : null;

  const submit = () => {
    if (!data) return;
    // Override-mode save routes to the delta PUT and skips the base
    // upsert validations entirely (name / region / days apply to the
    // base schedule; overrides layer on top).
    if (isOverride && overrideMode) {
      // #3 (Kevin, 12 Nov): an override carries no depot, but it still sits
      // on the base schedule's route, so the same inactive-depot block
      // applies. formLegs here are the base legs (Route is read-only in
      // override mode); the fix has to happen on the base schedule.
      if (hasInactiveDepot(lookupsQuery.data?.depots ?? [], legDepotIds(formLegs))) {
        setSaveError(INACTIVE_DEPOT_OVERRIDE_MESSAGE);
        return;
      }
      setSaveError(null);
      ovSaveMut.mutate(buildOverridePutBody());
      return;
    }
    // FE5: the tote rules the route editor applies, per changed route.
    const toteConfirms: string[] = [];
    for (const c of changedToteRoutes) {
      const check = checkToteSave({
        toteScanning: c.draft.toteScanning,
        masterBookingId: c.draft.masterBookingId,
        initialMasterBookingId: c.baseline.masterBookingId,
        initialMasterLabel: c.baseline.masterLabel,
      });
      if (check.kind === 'refuse') { setSaveError(`${c.route.name}: ${check.message}`); return; }
      if (check.kind === 'confirm') toteConfirms.push(`${c.route.name}: ${check.message}`);
    }
    if (toteConfirms.length > 0) {
      void confirm({ title: 'Turn tote scanning off?', message: toteConfirms.join(' '), confirmLabel: 'Turn off' })
        .then((ok) => { if (ok) submitSchedule(); });
      return;
    }
    submitSchedule();
  };

  const submitSchedule = () => {
    if (!data) return;
    setRouteSaveError(null);
    toteQueue.current = changedToteRoutes;
    // Only routes changed: the schedule is not sent at all.
    if (!isDirty && pendingPick == null) {
      setSaveError(null);
      void saveToteRoutes(false).then((ok) => { if (ok) onClose(); });
      return;
    }
    if (!formName.trim()) { setSaveError('Name is required.'); return; }
    if (!derived.regionId || derived.regionId <= 0) {
      setSaveError('Add a Delivery leg with a region to set the destination.'); return;
    }
    const enabledDays = formDays.filter((d) => d.enabled);
    if (enabledDays.length === 0) { setSaveError(NO_DAYS_ERROR); return; }
    if (hasInactiveDepot(lookupsQuery.data?.depots ?? [], legDepotIds(formLegs))) { setSaveError(INACTIVE_DEPOT_MESSAGE); return; }
    // UC #1115: only legs that will be sent. Untouched legs go as null and the
    // server leaves them alone, so an old stored value cannot block this save.
    const pricingError = linehaulsDirty ? firstLinehaulPricingError(derived.linehauls) : null;
    if (pricingError) { setSaveError(pricingError); return; }
    // Spec 6.1 rule 3, operator-facing half. The backend refuses this too;
    // catching it here names the fix in the operator's own terms instead of
    // surfacing a server error after a round trip. legacyClientId counts as
    // configured, same as the server-side test, so a pre-junction per-client
    // schedule stays saveable.
    if (!formIsDefault && data.clientIds.length === 0 && data.legacyClientId == null) {
      setSaveError(
        'Configure at least one client on the Clients tab, or choose "All clients".',
      );
      return;
    }
    // M4/B4: the days have different delivery zones and the operator changed
    // the zone picker. Saving would give every day the same set, so require
    // the explicit choice. The server enforces the same rule.
    if (zonesDifferByDay && zonesDirty && !applyZonesToAllDays) {
      setSaveError(
        'The days of this schedule have different delivery zones. Tick "Apply this zone set to all days" on the Route schedule tab, or undo the zone change.',
      );
      return;
    }
    setSaveError(null);

    const body: ScheduleGroupUpsertBody = {
      scheduleId: data.scheduleId,
      name: formName.trim(),
      description: formDescription.trim() || null,
      // F13: empty display name/description are sent as NULL so the
      // backend can distinguish "operator cleared it" from "operator
      // never touched it".
      displayName: formDisplayName.trim() || null,
      displayDescription: formDisplayDescription.trim() || null,
      // F21: header-level bookable flag.
      isActive: formIsActive,
      // Spec 6.1: the "Who can book this schedule" radio pair. An explicit
      // boolean every save, not omit-to-leave-alone: the operator can see
      // which one is selected, so the save should mean it.
      isDefault: formIsDefault,
      // D2. Explicit every save, like isDefault; never true on a default
      // (the server would clear it anyway).
      blockDefaults: !formIsDefault && formBlockDefaults,
      // Blank means leave it alone. Only applies once the schedule has
      // collapsed, because the value lives on the detail row; the backend
      // ignores it on an old-shape schedule rather than failing, and the
      // did-not-collapse notice is what tells the operator why.
      occurrencesAhead: formOccurrencesAhead.trim() === ''
        ? null
        : Number.parseInt(formOccurrencesAhead, 10),
      regionId: derived.regionId,
      pickupDepotId: derived.pickupDepotId,
      speedId: derived.speedId,
      parentSpeedId: formParentSpeedId,
      autoBook: formAutoBook,
      // Derived from the chain, not a loose checkbox (spec 2.3).
      bookPickup: derived.bookPickup,
      originType: derived.originType,
      originRegionId: derived.originRegionId,
      // The Collection card owns these only when there IS a collection leg.
      // 115 day rows on urgent-prod have a PickupPostcodeGroupId with
      // BookPickup = 0; without this guard, saving one of those through the
      // rebuilt card would clear it. Null pickupZones means "leave alone",
      // the same contract Zones has.
      applyPickupCutoff: formApplyPickupCutoff,
      pickupCutoff: formApplyPickupCutoff ? formPickupCutoff : null,
      postcodeGroupId: derived.postcodeGroupId,
      pickupPostcodeGroupId: derived.hasCollection
        ? derived.pickupPostcodeGroupId
        : formPickupPostcodeGroupId,
      pickupZones: derived.hasCollection
        ? derived.pickupZones.map((z) => ({ zone: z, active: true }))
        : null,
      pickupRatingSpeed: derived.pickupRatingSpeed,
      storageState: derived.storageState,
      deliveryState: formDeliveryState,
      pickupBoxDiscount: formPickupBoxDiscount,
      dropOffLocationId: formDropOffLocationId,
      // F11 Phase C (Steve 2026-09-24): absolute per-day cutoff pair
       // (cutoffDay + cutoffTime). Replaces the integer cutoffHours field.
       // The backend derives a legacy CutoffHours on write so downstream
       // consumers that still read the old column keep working.
      dayWindows: formDays
        .map((d, i) => ({
          id: d.id, dayOfWeek: i + 1,
          startTime: d.startTime, endTime: d.endTime,
          cutoffDay: d.cutoffDay, cutoffTime: d.cutoffTime,
          pickupWindowEnd: d.pickupWindowEnd, pickupTimeMode: d.pickupTimeMode,
        }))
        .filter((_d, i) => formDays[i].enabled),
      // F7 (Steve 2026-09-20): send null when the operator did not
      // touch zones/linehauls so the backend null-guard preserves the
      // existing BulkZoneSchedule / TblBulkScheduleLinehaul rows.
      // Sending [] would wipe them; sending [...] with the seeded set
      // would over-write with the seeded shape (mostly a no-op, but
      // triggers change tracking on every unrelated save). Null is
      // the cleanest signal.
      zones: zonesDirty
        ? derived.zones.map((z) => ({ zone: z, active: true }))
        : null,
      ...(zonesDirty && applyZonesToAllDays ? { applyZonesToAllDays: true } : {}),
      linehauls: linehaulsDirty ? derived.linehauls : null,
      // Client link rows are managed via the Clients tab attach/detach
      // endpoints, not upsert. Preserve the current set so the backend
      // does not clear links on an unrelated route/days save.
      clientIds: [...data.clientIds],
      clientCodes: [...data.clientCodes],
      postcodeIds: [...formPostcodeIds],
      polygonIds: [...formPolygonIds],
      ...(pendingPick ? { rowPick: pendingPick } : {}),
    };
    saveMut.mutate(body);
  };

  const baseName = data ? (data.name ?? `Schedule #${data.scheduleId}`) : 'Schedule';
  // Header line 1 uses the same base scheduleId for both slots because
  // the Steve F1 override model has no separate override header row
  // (unlike the aspirational mockup, which presumes an independent
  // override id). The two slots stay in the copy so operators can spot
  // if that ever changes in a future model iteration.
  const title = isOverride && data
    ? `Schedule #${data.scheduleId} - override of #${data.scheduleId} - ${baseName}`
    : baseName;

  // Save button gating differs by mode.
  //  - Base mode: existing dirty-state check (form vs seed).
  //  - Override mode: always enabled once data loads. The delta body
  //    itself may be empty (all-null), which means "no delta" and the
  //    backend will clear any existing override row for this client
  //    (semantically equivalent to Delete). Operators expect Save to
  //    persist that intent even without a "change", so no dirty gate.
  const savePending = isOverride ? ovSaveMut.isPending : saveMut.isPending || routesSaving;
  // 1 to 60, the same range the CHECK on the column enforces. Was 1 to 14
  // under decision D2 until Steve raised it on 2026-10-14. Blank is valid
  // and means inherit, so only a typed value is checked.
  const ovOccurrencesError = (() => {
    const t = ovOccurrencesAhead.trim();
    if (t === '') return null;
    const v = Number.parseInt(t, 10);
    return Number.isNaN(v) || v < 1 || v > 60
      ? 'Enter a number from 1 to 60, or leave blank to inherit.'
      : null;
  })();

  const saveDisabled = isOverride
    ? !data || ovSaveMut.isPending || !ovSeeded || ovOccurrencesError != null
    : !data || saveMut.isPending || routesSaving || (!isDirty && !pendingPick && !routesDirty) || occurrencesAheadError != null || windowError != null || toteRefused;
  // Rule 12: a reason the operator can act on, shown beside a disabled Save.
  // Not while loading or saving, and not for "no changes".
  const saveReason = !saveDisabled || !data || savePending
    ? null
    : isOverride
      ? ovOccurrencesError
      : occurrencesAheadError ?? windowError ?? (toteRefused ? 'A tote scanning change was refused. Undo it, or close and open the schedule again.' : null);
  const saveTitle = isOverride
    ? !data
      ? 'Loading schedule...'
      : ovOccurrencesError != null
        ? ovOccurrencesError
        : 'Save this client override.'
    : !data
      ? 'Loading schedule...'
      : occurrencesAheadError != null
        ? occurrencesAheadError
        : windowError != null
        ? windowError
        : toteRefused
        ? 'A tote scanning change was refused. Undo it, or close and open the schedule again.'
        : !isDirty && !pendingPick && !routesDirty
          ? 'No changes to save.'
          : 'Save changes.';

  const advancedProps: RouteTabProps['advanced'] = {
    parentSpeedId: formParentSpeedId, onParentSpeedIdChange: setFormParentSpeedId,
    deliveryState: formDeliveryState, onDeliveryStateChange: setFormDeliveryState,
    pickupBoxDiscount: formPickupBoxDiscount, onPickupBoxDiscountChange: setFormPickupBoxDiscount,
    dropOffLocationId: formDropOffLocationId, onDropOffLocationIdChange: setFormDropOffLocationId,
    pickupPostcodeGroupId: formPickupPostcodeGroupId, onPickupPostcodeGroupIdChange: setFormPickupPostcodeGroupId,
    applyPickupCutoff: formApplyPickupCutoff, onApplyPickupCutoffChange: setFormApplyPickupCutoff,
    pickupCutoff: formPickupCutoff, onPickupCutoffChange: setFormPickupCutoff,
    pickupDepotId: derived.pickupDepotId,
    bookPickupDerived: derived.bookPickup,
  };

  // Recurring routes and linehaul run details, shown inside the legs they
  // belong to (they used to fill the Roster tab).
  const legExtra = (leg: Leg) => (
    <LegRoutes leg={leg} roster={roster} tote={leg.type === 'delivery' ? toteEditor : undefined} />
  );

  return (
    <>
    <DrawerShell
      opened={scheduleId != null}
      onClose={onClose}
      panelKey="schedule-detail"
      title={title}
      dirty={drawerDirty}
      saving={savePending}
      loading={query.isLoading}
      loadingMessage={savePending ? 'Saving...' : 'Loading schedule detail...'}
      footer={(requestClose) => (
        <Group gap={8} justify="flex-end" wrap="nowrap" w="100%">
          {saveError && (
            <Text component="span" fz="xs" c="red" mr="auto">{saveError}</Text>
          )}
          {!saveError && routeSaveError && (
            <Text component="span" fz="xs" c="red" mr="auto" data-testid="route-tote-save-error">{routeSaveError}</Text>
          )}
          {!saveError && !routeSaveError && convertNotice && (
            <Text
              component="span" fz="xs" mr="auto" className={classes.text1}
              data-testid="schedule-convert-notice"
            >
              {convertNotice}
            </Text>
          )}
          {saveReason && (
            <Text
              id="schedule-save-reason" component="span" fz="xs" c="dimmed"
              mr={saveError || routeSaveError || convertNotice ? undefined : 'auto'}
              data-testid="schedule-save-reason"
            >
              {saveReason}
            </Text>
          )}
          <Button variant="neutral" size="sm"
            type="button"
            className={classes.footerButton}
            onClick={requestClose}
          >
            Cancel
          </Button>
          <Button variant="primary" size="sm"
            type="button"
            className={classes.footerButton}
            onClick={submit}
            disabled={saveDisabled}
            title={saveTitle}
            aria-describedby={saveReason ? 'schedule-save-reason' : undefined}
            data-testid={isOverride ? 'override-modal-save' : 'schedule-modal-save'}
          >
            Save
          </Button>
        </Group>
      )}
    >
      {query.isError && (
        <Box fz="sm" c="red" py="xl" ta="center">
          Couldn’t load schedule: {(query.error as Error).message}
        </Box>
      )}

      {data && (
        <>
          {dupConflict && !isOverride && (
            <DuplicateRowPicker
              key={dupConflict.token}
              conflict={dupConflict}
              formDirty={isDirty}
              onLoad={(set, rowIds) => {
                if (!set.detail) return;
                seedForm(set.detail, rowIds);
                setPendingPick({ rowIds, token: dupConflict.token });
                setDupConflict(null);
                setSaveError(null);
                setConvertNotice(null);
              }}
            />
          )}
          {pendingPick && !dupConflict && (
            <Text fz="xs" mb="md" data-testid="dup-row-pick-pending">
              Loaded rows {pendingPick.rowIds.join(', ')}. Press Save to keep them; the other rows on those days are dropped.
            </Text>
          )}
          <Group gap="sm" wrap="nowrap" mb="md">
            <Text component="span" fz="xs" className={classes.text2}>Schedule #{data.scheduleId}</Text>
            {isOverride && (
              <Text
                component="span" fz="xs" c="orange" bd="1px solid var(--dd-outline-variant)" px={8} py={2} bdrs="sm" fw={600} tt="uppercase" className={classes.text3}
                data-testid="override-badge"
              >
                Override
              </Text>
            )}
            {data.legacyClientCode && (
              <Text component="span" fz="xs" bg="var(--mantine-color-orange-light)" c="orange" px={8} py={2} bdrs="sm">
                Legacy per-client: {data.legacyClientCode}
              </Text>
            )}
          </Group>
          <ChangedByLine
            withZone
            testId="schedule-changed-by"
            modifiedDate={data.modifiedDate}
            modifiedBy={data.modifiedBy}
            modifiedByName={data.modifiedByName}
            isUsTenant={auth.isUsTenant}
            timeZone={auth.timeZone}
          />

          {isOverride && overrideMode && (
            // Orange info banner spanning the full width per the mockup.
            // Copy differs based on whether the client already has an
            // override delta or is being configured for the first time
            // ("no fields differ yet - set any override field below").
            <Box
              mb="md" bdrs="sm" bd="1px solid var(--dd-outline-variant)" c="orange" px="sm" py={8} fz="xs" className={classes.box1}
              data-testid="override-info-banner"
            >
              <Text component="span" fw={600}>Editing client override</Text>
              {' - '}
              <Text component="span" fw={600}>{overrideMode.clientName}</Text>
              {' - based on '}
              <Text component="span" fw={500}>{baseName}</Text>{' #'}
              <Text component="span" className={classes.text4}>{data.scheduleId}</Text>
              {'. '}
              {overrideMode.deltaLabels.length > 0
                ? (
                  <>
                    Structure is locked; only the override fields differ:{' '}
                    <Text component="span" fw={500}>{overrideMode.deltaLabels.join('; ')}</Text>.
                  </>
                )
                : (
                  <>
                    Structure is locked; no fields differ yet - set any override field below.
                  </>
                )}
            </Box>
          )}

          {/* Spec C 2.1: the route picture comes first. Its cards live on the
              Route schedule tab; picking a leg here opens that tab. */}
          <Box data-testid="schedule-route-picture">
            {picture.toggle}
            {picture.picture}
          </Box>

          <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="md" mb="md">
            <label className={classes.label1}>
              <Text component="span" fz="xs" tt="uppercase" className={classes.text5}>Name</Text>
              <TextInput
                type="text"
                value={formName}
                onChange={(e) => setFormName(e.target.value)}
                disabled={isOverride}
                title={isOverride ? 'Structure field - locked in override mode.' : undefined}
              />
            </label>
            <Stack gap={8} mt={24}>
              {/* F21: Active flag - independent of Book immediately.
                  Active = schedule can be booked at all; Book immediately
                  = job creates now instead of staging.
                  In override mode this checkbox is bound to ovIsActive
                  (the delta value) instead of formIsActive. */}
              <label className={classes.label2}>
                <Switch
                  size="xs"
                  checked={isOverride ? (ovIsActive ?? data.isActive) : formIsActive}
                  onChange={(e) =>
                    isOverride ? setOvIsActive(e.target.checked) : setFormIsActive(e.target.checked)
                  }
                  data-testid="schedule-is-active-checkbox"
                />
                <Text component="span" fz="sm">
                  Active
                  <Text component="span" ml={8} fz="xs" className={classes.text2}>
                    {isOverride ? 'override this client\'s active state' : 'schedule is bookable at all'}
                  </Text>
                  <OverrideSourceTag sources={ovSources} field="isActive" />
                </Text>
              </label>
              <label className={classes.label2}>
                <Checkbox
                  size="xs"
                  checked={formAutoBook}
                  onChange={(e) => setFormAutoBook(e.target.checked)}
                  disabled={isOverride}
                  title={isOverride ? 'Book immediately is not overridable per client.' : undefined}
                  className={`${classes.checkbox1} ${isOverride ? classes.checkbox2 : ''}`}
                />
                <Text component="span" fz="sm">
                  Book immediately
                  <Text component="span" ml={8} fz="xs" className={classes.text2}>
                    {isOverride
                      ? 'locked - AutoBook is not an override column'
                      : 'job creates now instead of staging into bulk'}
                  </Text>
                </Text>
              </label>
            </Stack>
            <label className={classes.label3}>
              <Text component="span" fz="xs" tt="uppercase" className={classes.text5}>Description</Text>
              <TextInput
                type="text"
                value={formDescription}
                onChange={(e) => setFormDescription(e.target.value)}
                disabled={isOverride}
                title={isOverride ? 'Structure field - locked in override mode.' : undefined}
              />
            </label>

            {/* F13: client-facing display copy shown on the booking /
                job pages. Empty values save as NULL (fall back to Name).
                In override mode this is an override column - bind to
                ovDisplayName / ovDisplayDescription. */}
            <label className={classes.label1}>
              <Text component="span" fz="xs" tt="uppercase" className={classes.text5}>
                Display name
                <Text component="span" ml={8} className={classes.text6}>
                  {isOverride ? '(override for this client)' : '(client-facing; blank = use Name)'}
                </Text>
              </Text>
              <TextInput mt={4} w="100%"
                type="text"
                value={isOverride ? ovDisplayName : formDisplayName}
                onChange={(e) =>
                  isOverride ? setOvDisplayName(e.target.value) : setFormDisplayName(e.target.value)
                }
                placeholder="Next Business Day"
                data-testid="schedule-display-name-input"
              />
              <OverrideSourceTag sources={ovSources} field="displayName" />
            </label>
            <label className={classes.label1}>
              <Text component="span" fz="xs" tt="uppercase" className={classes.text5}>
                Display description
                <Text component="span" ml={8} className={classes.text6}>
                  {isOverride ? '(override for this client)' : '(client-facing subtitle)'}
                </Text>
              </Text>
              <TextInput mt={4} w="100%"
                type="text"
                value={isOverride ? ovDisplayDescription : formDisplayDescription}
                onChange={(e) =>
                  isOverride
                    ? setOvDisplayDescription(e.target.value)
                    : setFormDisplayDescription(e.target.value)
                }
                placeholder="Order by 3pm, delivered next business day"
                data-testid="schedule-display-description-input"
              />
              <OverrideSourceTag sources={ovSources} field="displayDescription" />
            </label>
          </SimpleGrid>

          {/* Operating days sit above the tabs (spec C 2.3). DaysTab itself is
              unchanged; the block around it can fold to one line, and opens
              again on a days error so the error is never hidden. */}
          <OperatingDaysBlock
            key={data.scheduleId}
            defaultOpen={data.dayWindows.length === 0}
            summary={operatingDaysSummary(isOverride ? ovWeekDays : formDays.flatMap((d, i) => (d.enabled ? [i + 1] : [])))}
            forceOpen={saveError === NO_DAYS_ERROR || windowError != null}
          >
            <DaysTab
              days={formDays}
              onChange={setFormDays}
              scheduleId={data.scheduleId}
              readOnly={isOverride}
              overrideMode={isOverride ? {
                ovWeekDays, setOvWeekDays,
                ovCutoffDay, setOvCutoffDay,
                ovCutoffTime, setOvCutoffTime,
                sources: ovSources,
              } : null}
            />
          </OperatingDaysBlock>

          <Tabs value={tab} onChange={(v) => v && setTab(v as ModalTab)} mt="md">
            <Tabs.List aria-label="Schedule detail tabs">
              <Tabs.Tab value="route">Route schedule</Tabs.Tab>
              <Tabs.Tab value="clients">Clients</Tabs.Tab>
              <Tabs.Tab value="coverage">Coverage</Tabs.Tab>
              <Tabs.Tab value="more">More settings</Tabs.Tab>
            </Tabs.List>
          </Tabs>

          {tab === 'route' && (
            <RouteTab
              data={data}
              zonesDifferByDay={zonesDifferByDay}
              isDefault={formIsDefault}
              legs={formLegs}
              onLegsChange={setFormLegs}
              scheduleWeekDay={formDays.map((d) => (d.enabled ? 1 : 0))}
              lookups={lookups}
              picture={picture}
              legExtra={legExtra}
              roster={roster}
              readOnly={isOverride}
              applyZonesToAllDays={applyZonesToAllDays}
              onApplyZonesToAllDaysChange={setApplyZonesToAllDays}
              overrideMode={isOverride ? {
                ovCollSpeedId, setOvCollSpeedId,
                ovCollZoneGroupId, setOvCollZoneGroupId,
                ovCollPickupTimeMode, setOvCollPickupTimeMode,
                ovCollPickupWindowStart, setOvCollPickupWindowStart,
                ovCollPickupWindowEnd, setOvCollPickupWindowEnd,
                ovDelSpeedId, setOvDelSpeedId,
                ovDelZoneGroupId, setOvDelZoneGroupId,
                sources: ovSources,
              } : null}
              advanced={advancedProps}
            />
          )}
          {tab === 'clients' && (
            <ClientsTab
              data={data}
              onAttachClients={onAttachClients}
              onOpenSchedule={(id) => guardMove(() => onOpenSchedule(id))}
              onOpenOverride={(id, client) => guardMove(() => onOpenOverride(id, client))}
              overrideMode={overrideMode}
              isDefault={formIsDefault}
              onIsDefaultChange={setFormIsDefault}
              blockDefaults={formBlockDefaults}
              onBlockDefaultsChange={setFormBlockDefaults}
            />
          )}
          {tab === 'coverage' && (
            <div className={isOverride ? classes.box2 : undefined}>
              <CoverageTab
                postcodeIds={formPostcodeIds}
                onPostcodeIdsChange={setFormPostcodeIds}
                polygonIds={formPolygonIds}
                onTogglePolygon={togglePolygon}
                polygons={schedulePolygons}
                polygonsError={polygonsQuery.error ? (polygonsQuery.error as Error).message : null}
                polygonsLoading={polygonsQuery.isLoading}
                // destinationDepotId here MUST be a depot id (used by the
                // /territory/postcodesForSchedule resolver for zone-derived
                // zip polygons). derived.regionId is a REGION id, not a
                // depot - on US tenants the two differ and the zone layer
                // silently returned wrong/empty data. Until we plumb a
                // proper delivery-depot id through, prefer pickupDepotId
                // (which IS a depot fk); null when both are absent. Audit
                // CRITICAL #5 in the 2026-09-17 review.
                destinationDepotId={derived.pickupDepotId ?? null}
                activeZones={derived.zones}
                isUsTenant={auth.isUsTenant}
                googleMapsKey={auth.googleMapsKey}
                scheduleKey={data.scheduleId}
              />
            </div>
          )}
          {tab === 'more' && (
            <Box mt="md" data-testid="schedule-more-settings">
              <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="md" mb="md">
            {/* Occurrences ahead. Only meaningful on a collapsed schedule,
                because the value lives on its detail row, so an old-shape
                schedule gets the explanation instead of an input it cannot
                save. */}
            <label className={classes.label1}>
              <Text component="span" fz="xs" tt="uppercase" className={classes.text5}>
                Occurrences ahead
                <Text component="span" ml={8} className={classes.text6}>
                  (upcoming runs the booking page offers)
                </Text>
              </Text>
              {data.isCollapsed ? (
                <>
                  <TextInput mt={4} w="100%"
                    type="number"
                    min={1}
                    max={60}
                    value={formOccurrencesAhead}
                    onChange={(e) => setFormOccurrencesAhead(e.target.value)}
                    disabled={isOverride}
                    placeholder={String(formDays.filter((d) => d.enabled).length || 1)}
                    data-testid="schedule-occurrences-ahead-input"
                  />
                  <span
                    className={`${classes.text7} ${occurrencesAheadError ? classes.text8 : classes.text2}`}
                    data-testid="schedule-occurrences-ahead-help"
                  >
                    {occurrencesAheadError
                      ?? (isOverride
                        /* Said "set per-client values in the client override
                           editor" until 2026-10-13, naming a component
                           retired on 2026-09-25: override mode IS the
                           override editor now. A per-client value for this
                           field is not wired yet, and saying so is better
                           than sending the operator somewhere that does not
                           exist. */
                        /* Said a per-client value was not editable yet until
                           the override field below landed in the same release.
                           It is editable now, so point at it rather than deny
                           it exists. */
                        ? "This is the schedule's own number. Set this client's below."
                        : 'Blank uses one week of runs, which is the number of days ticked.')}
                  </span>
                  {/* F25: a schedule-level change does not reach a client that
                      holds its own number, and the function resolves the
                      client first. On ticket 1173 HARBT that made a correct edit
                      look like a broken field: the booking page kept offering
                      four dates because the client had a seeded override of
                      four. Say so here rather than let it be discovered. */}
                  {!isOverride && clientsOverridingOccurrences > 0 && (
                    <Text
                      component="span" mt={4} display="block" fz="xs" c="orange"
                      data-testid="schedule-occurrences-override-count"
                    >
                      {clientsOverridingOccurrences === 1
                        ? '1 client overrides this, so a change here will not reach them.'
                        : `${clientsOverridingOccurrences} clients override this, so a change here will not reach them.`}
                      {' '}Their numbers are on the Clients tab.
                    </Text>
                  )}
                </>
              ) : (
                <Text
                  component="span" mt={4} display="block" fz="xs" className={classes.text2}
                  data-testid="schedule-occurrences-ahead-unavailable"
                >
                  Available once this schedule runs on one row. Save it to
                  collapse; if it cannot, the reason is shown on save.
                </Text>
              )}
              {/* What the number actually means, in dates, for BOTH shapes.
                  A bare "3" does not say whether that is this week or next,
                  and the mask, the cut-off and the holiday calendar all move
                  the answer. An old-shape schedule has no field to edit but
                  the question is just as fair about it, and the server
                  answers it the same way. Tracks the box rather than the
                  saved value, so the effect of an edit shows before saving. */}
              {!occurrencesAheadError && (
                <Box mt={6} data-testid="schedule-occurrences-preview">
                  {occurrencesQuery.isLoading ? (
                    <Text component="span" fz="xs" className={classes.text2}>Working out the dates...</Text>
                  ) : occurrencesQuery.isError ? (
                    <Text component="span" fz="xs" className={classes.text2}>
                      Couldn’t work out the dates just now.
                    </Text>
                  ) : legBooksNothing(legCheckQuery.data) ? (
                    <Text component="span" fz="xs" c="red.8">
                      No runs will be offered: none of this zone group&apos;s postcodes are on the delivery leg&apos;s region. See the Route schedule tab.
                    </Text>
                  ) : (occurrencesQuery.data?.length ?? 0) === 0 ? (
                    <Text component="span" fz="xs" className={classes.text2}>
                      No runs in the next 60 days. Every date is either a holiday or
                      already past its cut-off.
                    </Text>
                  ) : (
                    <>
                      <Text component="span" fz="xs" className={classes.text2}>
                        {/* Keyed on scheduleId and the schedule's own number, so
                            in override mode these are the schedule's dates, not
                            this client's. Whether it should follow the override
                            is open with Steve; until then it says which it is. */}
                        {/* F23: the list is only true as at a moment, and the
                            moment is the TENANT's, not the browser's. Saying
                            which is the point: the defect was the server
                            testing the cutoff against its own clock, and an
                            operator in another timezone cannot tell the
                            difference without this. */}
                        {isOverride ? 'Next runs offered (schedule default)' : 'Next runs offered'}
                        {occurrencesQuery.data![0]?.asAt
                          ? `, as the booking page will offer them at ${occurrencesQuery.data![0].asAt}:`
                          : ':'}
                      </Text>
                      <Group gap={4} align="stretch" mt={4}>
                        {occurrencesQuery.data!.map((o) => (
                          <Text
                            key={o.date}
                            title={`Order by ${o.cutoffAt}`}
                            component="span" px={6} py={2} bdrs="sm" bd="1px solid var(--dd-outline-variant)" className={classes.text9}
                          >
                            {formatOccurrence(o.date)}
                          </Text>
                        ))}
                      </Group>
                    </>
                  )}
                </Box>
              )}
            </label>
            {/* Per-client occurrences ahead. Override mode only: this is the
                client's own number, and the schedule's own belongs with the
                schedule. It was built into ClientOverrideEditor.tsx first,
                which had been retired as an entry point three weeks earlier
                and rendered nowhere, so the field shipped invisible. It
                lives here now because override mode IS the override editor. */}
            {isOverride && (
              <label className={classes.label1}>
                <Text component="span" fz="xs" tt="uppercase" className={classes.text5}>
                  Occurrences ahead
                  <Text component="span" ml={8} className={classes.text6}>
                    (override for this client)
                  </Text>
                </Text>
                <TextInput mt={4} w="100%"
                  type="number"
                  min={1}
                  max={60}
                  value={ovOccurrencesAhead}
                  onChange={(e) => setOvOccurrencesAhead(e.target.value)}
                  placeholder="Inherit"
                  data-testid="override-occurrences-ahead"
                />
                <OverrideSourceTag sources={ovSources} field="occurrencesAhead" />
                <span
                  className={`${classes.text7} ${ovOccurrencesError ? classes.text8 : classes.text2}`}
                  data-testid="override-occurrences-ahead-help"
                >
                  {ovOccurrencesError
                    ?? 'How many upcoming runs the booking page offers this client. Blank inherits the schedule.'}
                </span>
              </label>
            )}
              </SimpleGrid>
              <AdvancedSection
                legs={formLegs}
                lookups={lookups}
                readOnly={isOverride}
                advanced={advancedProps}
              />
            </Box>
          )}
        </>
      )}
    </DrawerShell>
    </>
  );
}

// ─── Tabs ───────────────────────────────────────────────────────────

interface ClientsTabProps {
  data: ScheduleGroup;
  onAttachClients: (scheduleId: number) => void;
  onOpenSchedule: (scheduleId: number) => void;
  /** Open THIS modal in override-edit mode for the named client.
   *  Kevin 2026-09-25: replaces the retired ClientOverrideEditor popup;
   *  both "Edit override" and "Configure override" now converge here. */
  onOpenOverride: (scheduleId: number, client: OverrideEditContext) => void;
  /** When set, this ClientsTab is being rendered inside an override-edit
   *  session. Renders a stripped view: only the override client, no
   *  radios, no attach button, no client-overrides list. */
  overrideMode: OverrideEditContext | null;
  /** Spec 6.1 rule 5. The "Who can book this schedule" radio pair now
   *  edits the parent's form state and ships on Save, instead of showing a
   *  disabled reading derived from how many clients were configured. */
  isDefault: boolean;
  onIsDefaultChange: (next: boolean) => void;
  /** D2: the "hide default schedules" switch, shown on a schedule for
   *  specific clients only. */
  blockDefaults: boolean;
  onBlockDefaultsChange: (next: boolean) => void;
}

function ClientsTab({
  data, onAttachClients, onOpenSchedule, onOpenOverride, overrideMode,
  isDefault, onIsDefaultChange, blockDefaults, onBlockDefaultsChange,
}: ClientsTabProps) {
  const qc = useQueryClient();
  const auth = useAuth();
  const tenantId = auth.currentTenantId ?? 0;
  const toast = useToast();
  // 6.1: isDefault arrives as a prop from the parent's form state. It used
  // to be derived here as "legacyClientId == null && clientIds.length === 0",
  // which is the bug: configuring a client on a default schedule flipped the
  // radio pair to "Specific clients" although the header still said every
  // client could book it, and nothing the operator clicked could change the
  // header either way.
  const detachMut = useMutation({
    mutationFn: (clientId: number) =>
      schedulesV2Service.detachClient(data.scheduleId, clientId),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: schedulesV2Keys.listAll(tenantId) });
      qc.invalidateQueries({ queryKey: schedulesV2Keys.detail(tenantId, data.scheduleId) });
    },
    onError: (e: Error) => {
      // Audit finding: this mutation previously swallowed errors silently.
      toast.show(`Detach failed: ${e.message}`, 'error');
    },
  });

  // F25: the Remove-override button was lost with the dead
  // ClientOverrideEditor on 2026-09-25 and schedulesV2Service.deleteOverride
  // has had no caller since, so a per-client override could be created and
  // seen but never removed from this screen. That is half of why ticket 1173 HARBT
  // looked like the schedule-level field did not work: the client held a
  // seeded override of 4, the field edits the detail row, and there was no
  // way to clear the override that was winning.
  const removeOverrideMut = useMutation({
    mutationFn: (clientId: number) =>
      schedulesV2Service.deleteOverride(data.scheduleId, clientId),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: schedulesV2Keys.overrides(tenantId, data.scheduleId) });
      qc.invalidateQueries({ queryKey: schedulesV2Keys.detail(tenantId, data.scheduleId) });
      // The booking page's dates change the moment the override goes, and
      // the preview is the thing the operator is looking at while they do
      // this, so it has to be refetched rather than left stale.
      qc.invalidateQueries({ queryKey: ['schedules-v2-occurrences', tenantId, data.scheduleId] });
      toast.show('Override removed. This client now follows the schedule.', 'success');
    },
    onError: (e: Error) => {
      toast.show(`Couldn’t remove the override: ${e.message}`, 'error');
    },
  });

  // Overrides pointing at this base schedule (Steve's mockup section
  // "CLIENT OVERRIDES - same route, different values"). Lists override
  // headers with the client each owns; clicking an override navigates
  // the modal to that schedule via the ?edit=<id> deep-link pattern.
  const overridesQuery = useQuery({
    queryKey: schedulesV2Keys.overrides(tenantId, data.scheduleId),
    queryFn: () => schedulesV2Service.listOverrides(data.scheduleId),
    staleTime: 30_000,
  });
  const overrides = overridesQuery.data ?? [];

  // Kevin 2026-09-25: derive per-client delta labels from the override's
  // scope blocks. The "differs on:" hint in the base-mode row is the
  // authoritative source, so we reuse it verbatim here and pass it into
  // the override-edit modal so the info banner text is consistent
  // regardless of which entry path the operator took.
  const deltaLabelsFor = (o: ScheduleOverride): string[] => {
    const labels: string[] = [];
    if (o.schedule) labels.push('schedule');
    if (o.collection) labels.push('collection');
    if (o.delivery) labels.push('delivery');
    return labels;
  };
  const handleOpenOverride = (
    clientId: number,
    clientCode: string,
    clientName: string,
    existing: ScheduleOverride | null,
  ) => {
    onOpenOverride(data.scheduleId, {
      clientId,
      clientCode,
      clientName,
      // "Configure override" case (no existing delta): empty array -
      // the modal renders "no fields differ yet - set any override
      // field below" instead of the delta-labels sentence.
      deltaLabels: existing ? deltaLabelsFor(existing) : [],
    });
  };

  // Override-mode render: strip the layout down to a single "Attached
  // clients" section with the one override client. No radios, no
  // client-overrides list, no attach button, no per-client action
  // buttons - this modal IS the override edit.
  if (overrideMode) {
    return (
      <SimpleGrid cols={1} spacing={0}>
        <section>
          <h3 className={classes.el2}>
            Attached client
            <Text component="span" fz="xs" fw={400} className={classes.text2}>
              this override applies to
            </Text>
          </h3>
          <ul className={classes.list1} data-testid="override-attached-client">
            <li
              className={classes.item1}
            >
              <Text component="span" flex={1} display="flex" className={classes.text10}>
                <Text component="span" fw={500} className={classes.text11}>{overrideMode.clientName}</Text>
                <Text component="span" className={classes.text2}>·</Text>
                <Text component="span" className={classes.text2}>{overrideMode.clientCode}</Text>
                <Text component="span" className={classes.text2}>·</Text>
                <Text component="span" fz="xs" className={classes.text12}>{overrideMode.clientId}</Text>
                <Text component="span" px={6} py={2} bdrs="sm" bg="var(--mantine-color-orange-light)" c="orange" fw={600} tt="uppercase" className={classes.text13}>
                  override
                </Text>
              </Text>
            </li>
          </ul>
          <Text component="p" mt="sm" fz="xs" fs="italic" className={classes.text2}>
            Only fields backed by tblBulkRunScheduleOverride columns are
            editable in this modal. Structure fields stay locked.
          </Text>
        </section>
      </SimpleGrid>
    );
  }

  return (
    <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="xl">
      <section>
        <h3 className={classes.el3}>
          Who can book this schedule
        </h3>
        <Box className={classes.box3}>
          <RadioRow
            checked={isDefault}
            onSelect={() => onIsDefaultChange(true)}
            label="All clients"
            hint={'Every client can book this schedule. Clients configured '
              + 'below get their own settings and are ranked first for them, '
              + 'which changes what they see rather than who is allowed.'}
            testId="who-can-book-all-clients"
          />
          <RadioRow
            checked={!isDefault}
            onSelect={() => onIsDefaultChange(false)}
            label="Specific clients"
            hint={'Only the clients configured below can book it. At least one '
              + 'is required: a schedule that is neither for all clients nor '
              + 'configured for anybody cannot be booked at all.'}
            testId="who-can-book-specific-clients"
          />
        </Box>
        {!isDefault && (
          <label className={classes.label4} data-testid="block-defaults-row">
            <Checkbox
              size="xs"
              checked={blockDefaults}
              onChange={(e) => onBlockDefaultsChange(e.target.checked)}
              data-testid="block-defaults-checkbox"
            />
            <span>
              <Text component="span" className={classes.text11}>Hide default schedules for linked clients on this lane</Text>
              <Text component="span" display="block" fz="xs" className={classes.text2}>
                While this schedule is active, its clients stop seeing the default schedules with the
                same delivery depot, origin depot and speed.
              </Text>
            </span>
          </label>
        )}
        <Text component="p" mt={8} fz="xs" className={classes.text2}>
          Takes effect on Save, with the rest of the schedule.
        </Text>

        {/* Client overrides section per Steve F1 (2026-09-20). Deltas
            live in tblBulkRunScheduleOverride; the base schedule is
            never cloned. One card per client with at least one delta
            row. */}
        <Box mt={24} pt="md" className={classes.box4}>
          <h3 className={classes.el4}>
            Client overrides
            <Text component="span" fz="xs" fw={400} className={classes.text2}>
              same route, different values
            </Text>
          </h3>
          {overridesQuery.isLoading && (
            <LoadingState>Loading overrides...</LoadingState>
          )}
          {!overridesQuery.isLoading && overrides.length === 0 && (
            <Text component="p" fz="xs" fs="italic" mt={8} className={classes.text2}>
              No client differs from this schedule yet.
            </Text>
          )}
          {overrides.length > 0 && (
            <ul className={classes.list2} data-testid="client-overrides-list">
              {overrides.map((o) => {
                const scopeChips: string[] = [];
                if (o.schedule) scopeChips.push('schedule');
                if (o.collection) scopeChips.push('collection');
                if (o.delivery) scopeChips.push('delivery');
                return (
                  <li
                    key={o.clientId}
                    className={classes.item2}
                    data-testid={`client-override-row-${o.clientId}`}
                  >
                    <Text component="span" display="inline-flex" w={20} h={20} bdrs="sm" bg="var(--mantine-color-orange-light)" c="orange" fw={600} className={classes.text14}>
                      O
                    </Text>
                    <Text component="span" fw={500} className={classes.text11}>
                      {o.clientCode ?? `Client #${o.clientId}`}
                    </Text>
                    <Text component="span" fz="xs" className={classes.text2}>
                      differs on: {scopeChips.join(', ')}
                    </Text>
                    <Button className={classes.button1} variant="ghost" size="sm"
                      type="button"
                      onClick={() =>
                        handleOpenOverride(
                          o.clientId,
                          o.clientCode ?? `#${o.clientId}`,
                          o.clientName ?? o.clientCode ?? `Client #${o.clientId}`,
                          o,
                        )
                      }
                      data-testid={`client-override-edit-${o.clientId}`}
                    >
                      Edit
                    </Button>
                  </li>
                );
              })}
            </ul>
          )}
          <Text component="p" mt="sm" fz="xs" className={classes.text2}>
            An override records only the fields this client differs on. The base schedule
            stays untouched and the client keeps booking it.
          </Text>
          {/* "Create override" is per-client. Rendered inline on each
              attached client row below (see Attached clients column).
              Left button removed by Steve F1 (2026-09-22). */}
        </Box>
      </section>

      <section>
        <h3 className={classes.el2}>
          Configured clients
          <Text component="span" fz="xs" fw={400} className={classes.text2}>
            {data.clientCodes.length} configured
          </Text>
        </h3>
        {/* Spec 6.1 rule 2: a link row means "this schedule is configured for
            this client", which is not the same as "only this client may book
            it". The old copy read "No clients attached. This is a default
            schedule.", which stated the consequence backwards: whether the
            schedule is a default is the setting above, and an empty list says
            nothing about it. */}
        {data.clientCodes.length === 0 && data.legacyClientCode == null && (
          <Text component="p" fz="xs" fs="italic" className={classes.text2}>
            {isDefault
              ? 'No client is configured on this schedule. Every client books it as it stands.'
              : 'No client is configured yet. This schedule cannot be booked until one is, or until you choose "All clients" above.'}
          </Text>
        )}
        {data.legacyClientCode && (
          <Box mb={8} fz="xs" px="sm" py={8} bd="1px solid var(--dd-outline-variant)" bdrs="sm" className={classes.box5}>
            Legacy per-client group. Client <strong>{data.legacyClientCode}</strong> owns this
            row via the pre-junction ClientId column; migration to a link row happens on next
            save.
          </Box>
        )}
        <ul className={classes.list1}>
          {data.clientCodes.map((code, i) => {
            const linkedUtc = data.clientLinkedUtcs?.[i] ?? null;
            const sinceLabel = linkedUtc ? formatSinceDate(linkedUtc) : null;
            const clientId = data.clientIds[i];
            const name = data.clientNames?.[i] ?? null;
            const existingOverride = overrides.find((o) => o.clientId === clientId) ?? null;
            return (
              <li
                key={`${code}-${i}`}
                className={`${classes.item1} ${classes.clientCard}`}
              >
                <Text component="span" display="flex" className={`${classes.text10} ${classes.clientCardText}`}>
                  {name && (
                    <Text component="span" fw={500} className={classes.text11}>{name}</Text>
                  )}
                  {name && <Text component="span" className={classes.text2}>·</Text>}
                  <span className={name ? classes.text2 : classes.text15}>{code}</span>
                  <Text component="span" className={classes.text2}>·</Text>
                  <Text component="span" fz="xs" className={classes.text12}>{clientId ?? '?'}</Text>
                  {existingOverride && (
                    <Text component="span" px={6} py={2} bdrs="sm" bg="var(--mantine-color-orange-light)" c="orange" fw={600} tt="uppercase" className={classes.text13}>
                      override
                    </Text>
                  )}
                  {/* F25: the effective occurrences for THIS client and where
                      the number comes from. Invisible until now, which made a
                      correct schedule-level value look broken: on ticket 1173 HARBT
                      the booking page offered four dates while the schedule
                      said five, because the client held a seeded override of
                      four and the function resolves the client first. */}
                  {(() => {
                    const ovN = existingOverride?.schedule?.occurrencesAhead ?? null;
                    const schedN = data.occurrencesAhead;
                    if (ovN != null) {
                      return (
                        <Text
                          component="span" fz="xs" c="orange"
                          title="This client's own number. It wins over the schedule's."
                          data-testid={`client-occurrences-${clientId}`}
                        >
                          · occurrences: override {ovN}
                        </Text>
                      );
                    }
                    return (
                      <Text
                        component="span" fz="xs" className={classes.text2}
                        title="This client follows the schedule's number."
                        data-testid={`client-occurrences-${clientId}`}
                      >
                        · occurrences: schedule{' '}
                        {schedN ?? (data.dayWindows.length || 1)}
                        {schedN == null && ' (one week)'}
                      </Text>
                    );
                  })()}
                </Text>
                {sinceLabel && (
                  <Text component="span" fz="xs" className={`${classes.text2} ${classes.clientCardSince}`}>since {sinceLabel}</Text>
                )}
                <Button className={classes.button2} variant="ghost" size="sm"
                  type="button"
                  onClick={() => {
                    if (clientId == null) return;
                    handleOpenOverride(
                      clientId,
                      code,
                      name ?? code,
                      existingOverride,
                    );
                  }}
                  disabled={clientId == null}
                  title={existingOverride ? 'Edit this client\'s override' : 'Configure an override for this client'}
                  data-testid={`configure-override-${clientId}`}
                >
                  {existingOverride ? 'Edit override' : 'Configure override'}
                </Button>
                {existingOverride && (
                  <Button className={classes.button2} variant="ghost" size="sm"
                    type="button"
                    onClick={() => {
                      if (clientId) removeOverrideMut.mutate(clientId);
                    }}
                    disabled={removeOverrideMut.isPending}
                    title="Delete this client's override so it follows the schedule again. The client stays attached."
                    data-testid={`remove-override-${clientId}`}
                  >
                    {removeOverrideMut.isPending ? 'Removing...' : 'Remove override'}
                  </Button>
                )}
                <Button variant="ghost" size="sm"
                  type="button"
                  onClick={() => {
                    if (clientId) detachMut.mutate(clientId);
                  }}
                  disabled={detachMut.isPending}
                  title="Detach this client from the schedule."
                >
                  {detachMut.isPending ? 'Removing...' : 'Remove'}
                </Button>
              </li>
            );
          })}
        </ul>
        <Button className={classes.button3} variant="neutral" size="sm"
          type="button"
          onClick={() => onAttachClients(data.scheduleId)}
          title="Configure this schedule for one or more clients"
        >
          <Icon lucide={UserPlus} size={14} />
          Configure for client
        </Button>
      </section>
    </SimpleGrid>
  );
}

function formatSinceDate(iso: string): string {
  // Prefer YYYY-MM-DD from the ISO timestamp - matches Steve's mockup.
  // Fall back to the raw string if the parse fails so we don't crash.
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

interface RouteTabProps {
  data: ScheduleGroup;
  /** The route picture drawn at the top of the drawer; the cards here share its open leg. */
  picture: RoutePicture;
  /** Content nested under each leg card (its recurring routes). */
  legExtra: (leg: Leg, index: number) => ReactNode;
  roster: ScheduleRoster;
  /** UC #1115 F2: the form's IsDefault (all clients can book). */
  isDefault: boolean;
  legs: Leg[];
  onLegsChange: (legs: Leg[]) => void;
  /** Ticked operating days, Mon first; a leg with no days of its own saves these. */
  scheduleWeekDay: number[];
  lookups: {
    depots: { id: number; name: string; active?: boolean }[];
    speeds: { id: number; name: string }[];
    postcodeGroups: { id: number; name: string; depotId: number | null }[];
    storageStates: { id: number; label: string }[];
    deliveryStates: { id: number; label: string }[];
    pickupBoxDiscounts: { id: number; label: string }[];
    dropOffLocations: { id: number; name: string; depotId: number }[];
    linehaulRuns: { id: number; runName: string; fromDepotId: number | null; toDepotId: number | null; mode?: number }[];
    zoneNumbers: number[];
    zones: { zone: number; label: string; depotId: number; zipCount: number; groupLabel: string }[];
  };
  advanced: {
    parentSpeedId: number | null;
    onParentSpeedIdChange: (v: number | null) => void;
    deliveryState: number | null;
    onDeliveryStateChange: (v: number | null) => void;
    pickupBoxDiscount: number | null;
    onPickupBoxDiscountChange: (v: number | null) => void;
    dropOffLocationId: number | null;
    onDropOffLocationIdChange: (v: number | null) => void;
    pickupPostcodeGroupId: number | null;
    onPickupPostcodeGroupIdChange: (v: number | null) => void;
    /** Read-only mirror of the derived BookPickup, shown so the Advanced
     *  tab still tells the truth about what will be saved. */
    bookPickupDerived: boolean;
    applyPickupCutoff: boolean;
    onApplyPickupCutoffChange: (v: boolean) => void;
    pickupCutoff: number | null;
    onPickupCutoffChange: (v: number | null) => void;
    pickupDepotId: number | null;
  };
  /** Structural read-only. In override mode the ChainBuilder locks the
   *  whole route + Advanced block is disabled, and the "Override values"
   *  panel renders below for the collection + delivery leg-scope deltas. */
  readOnly?: boolean;
  zonesDifferByDay?: boolean;
  /** M4/B4: operator's explicit choice to flatten differing day zones. */
  applyZonesToAllDays?: boolean;
  onApplyZonesToAllDaysChange?: (v: boolean) => void;
  overrideMode?: {
    ovCollSpeedId: number | null;
    setOvCollSpeedId: (v: number | null) => void;
    ovCollZoneGroupId: number | null;
    setOvCollZoneGroupId: (v: number | null) => void;
    ovCollPickupTimeMode: string;
    setOvCollPickupTimeMode: (v: string) => void;
    ovCollPickupWindowStart: string;
    setOvCollPickupWindowStart: (v: string) => void;
    ovCollPickupWindowEnd: string;
    setOvCollPickupWindowEnd: (v: string) => void;
    ovDelSpeedId: number | null;
    setOvDelSpeedId: (v: number | null) => void;
    ovDelZoneGroupId: number | null;
    setOvDelZoneGroupId: (v: number | null) => void;
    sources: Record<OverrideField, OverrideSource> | null;
  } | null;
}

const DAY_ABBREV = ['', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

/**
 * M4/B4 warning. Shown when the operating days do not share one active
 * delivery zone set (each weekday row carries its own BulkZoneSchedule rows).
 * The zone picker shows one day's set, so saving a change would copy it to
 * every day; the checkbox is the operator saying that is intended.
 */
function DayZonesDifferBanner({
  sets, applyAll, onApplyAllChange, readOnly,
}: {
  sets: Array<{ dayRowId: number; dayOfWeek: number; activeZones: number[] }>;
  applyAll: boolean;
  onApplyAllChange?: (v: boolean) => void;
  readOnly: boolean;
}) {
  return (
    <Box bdrs="sm" bd="1px solid var(--dd-outline-variant)" p="sm" fz="xs" className={classes.box6} data-testid="day-zones-differ-banner">
      <Text component="p" fw={600}>The days of this schedule have different delivery zones.</Text>
      <ul className={classes.list3}>
        {sets.map((s) => (
          <li key={s.dayRowId}>
            {DAY_ABBREV[s.dayOfWeek] ?? `Day ${s.dayOfWeek}`}: {s.activeZones.length > 0 ? s.activeZones.join(', ') : 'no active zones'}
          </li>
        ))}
      </ul>
      <p>The zone picker below shows one day only. Leaving the zones untouched keeps each day as it is. Changing them replaces every day&apos;s zones with the one set, so it needs the box ticked.</p>
      {!readOnly && (
        <label className={classes.label5}>
          <Checkbox
            size="xs"
            checked={applyAll}
            onChange={(e) => onApplyAllChange?.(e.target.checked)}
            data-testid="apply-zones-to-all-days"
          />
          Apply this zone set to all days
        </label>
      )}
    </Box>
  );
}

function RouteTab({ data, picture, legExtra, roster, isDefault, legs, onLegsChange, scheduleWeekDay, lookups, advanced, readOnly = false, overrideMode = null, zonesDifferByDay = false, applyZonesToAllDays = false, onApplyZonesToAllDaysChange }: RouteTabProps) {
  return (
    <Box className={classes.box7}>
      <Group gap={0} justify="space-between" wrap="nowrap">
        <h3 className={classes.el5}>Route</h3>
        {readOnly && (
          <Text component="span" fz="xs" fs="italic" className={classes.text2}>
            Structure is locked - edit the override values below
          </Text>
        )}
      </Group>
      {/* Reads the LIVE chain, not data.originType: the warning should appear
          the moment the operator switches the Depot leg to Client address,
          not only after a save. */}
      <ClientGeocodeWarning
        clients={data?.clientsMissingGeocode ?? []}
        isClientOrigin={
          (legs.find((l) => l.type === 'depot') as DepotLeg | undefined)?.clientAddress === true
        }
      />
      {zonesDifferByDay && (
        <DayZonesDifferBanner
          sets={data.dayZoneSets ?? []}
          applyAll={applyZonesToAllDays}
          onApplyAllChange={onApplyZonesToAllDaysChange}
          readOnly={readOnly}
        />
      )}
      <div ref={picture.legsRef} className={readOnly ? classes.box2 : undefined}>
        <ChainBuilder
          {...picture.builderProps}
          legExtra={legExtra}
          legs={legs}
          onChange={onLegsChange}
          scheduleWeekDay={scheduleWeekDay}
          lookups={lookups}
          readOnly={readOnly}
          pickupBoxDiscount={advanced.pickupBoxDiscount}
          onPickupBoxDiscountChange={advanced.onPickupBoxDiscountChange}
          dropOffLocationId={advanced.dropOffLocationId}
          onDropOffLocationIdChange={advanced.onDropOffLocationIdChange}
          pricing={data ? {
            // UC #1115 F2: any client can book an all-clients schedule, so check the generic rows only.
            clientIds: isDefault ? [] : data.clientIds.length > 0 ? data.clientIds : (data.legacyClientId != null ? [data.legacyClientId] : []),
            scheduleId: data.scheduleId,
          } : undefined}
          senderAreaGroupId={advanced.pickupPostcodeGroupId}
          onSenderAreaGroupIdChange={advanced.onPickupPostcodeGroupIdChange}
        />
      </div>
      <UnplacedRoutes legs={legs} roster={roster} />

      {overrideMode && (
        <section className={classes.section1} data-testid="override-route-deltas">
          <Group gap={8} wrap="nowrap">
            <h4 className={classes.el6}>
              Override values
            </h4>
            <Text component="span" fs="italic" className={classes.text16}>
              only these leg-scope fields are per-client overridable
            </Text>
          </Group>

          {/* Collection scope. Five columns: Speed, Zone group,
              Pickup time mode, Pickup window start, Pickup window end. */}
          <Box bd="1px solid var(--dd-outline-variant)" bdrs="sm" p="sm" className={classes.box8}>
            <Box tt="uppercase" fw={600} mb={8} className={classes.box9}>
              Collection
            </Box>
            <SimpleGrid cols={2} spacing="sm">
              <label className={classes.label6}>
                Speed
                <NativeSelect mt={4} w="100%"
                  value={overrideMode.ovCollSpeedId ?? ''}
                  onChange={(e) => overrideMode.setOvCollSpeedId(e.target.value ? Number(e.target.value) : null)}
                  data-testid="override-collection-speed"
                >
                  <option value="">- inherit -</option>
                  {lookups.speeds.map((s) => (<option key={s.id} value={s.id}>{s.name}</option>))}
                </NativeSelect>
                <OverrideSourceTag sources={overrideMode.sources} field="collSpeedId" />
              </label>
              <label className={classes.label6}>
                Zone group
                <NativeSelect mt={4} w="100%"
                  value={overrideMode.ovCollZoneGroupId ?? ''}
                  onChange={(e) => overrideMode.setOvCollZoneGroupId(e.target.value ? Number(e.target.value) : null)}
                  data-testid="override-collection-zone-group"
                >
                  <option value="">- inherit -</option>
                  {lookups.postcodeGroups.map((g) => (<option key={g.id} value={g.id}>{g.name}</option>))}
                </NativeSelect>
                <OverrideSourceTag sources={overrideMode.sources} field="collZoneGroupId" />
              </label>
              <label className={classes.label6}>
                Pickup time mode
                <NativeSelect mt={4} w="100%"
                  value={overrideMode.ovCollPickupTimeMode}
                  onChange={(e) => overrideMode.setOvCollPickupTimeMode(e.target.value)}
                  data-testid="override-collection-pickup-time-mode"
                >
                  <option value="">- inherit -</option>
                  <option value="window">Window</option>
                  <option value="fixed">Fixed</option>
                  <option value="on_demand">On demand</option>
                </NativeSelect>
                <OverrideSourceTag sources={overrideMode.sources} field="collPickupTimeMode" />
              </label>
              <div />
              <label className={classes.label6}>
                Pickup window start
                <TextInput mt={4} w="100%"
                  type="time"
                  value={overrideMode.ovCollPickupWindowStart}
                  onChange={(e) => overrideMode.setOvCollPickupWindowStart(e.target.value)}
                  data-testid="override-collection-pickup-window-start"
                />
                <OverrideSourceTag sources={overrideMode.sources} field="collPickupWindowStart" />
              </label>
              <label className={classes.label6}>
                Pickup window end
                <TextInput mt={4} w="100%"
                  type="time"
                  value={overrideMode.ovCollPickupWindowEnd}
                  onChange={(e) => overrideMode.setOvCollPickupWindowEnd(e.target.value)}
                  data-testid="override-collection-pickup-window-end"
                />
                <OverrideSourceTag sources={overrideMode.sources} field="collPickupWindowEnd" />
              </label>
            </SimpleGrid>
          </Box>

          {/* Delivery scope. Two columns: Speed, Zone group. */}
          <Box bd="1px solid var(--dd-outline-variant)" bdrs="sm" p="sm" className={classes.box8}>
            <Box tt="uppercase" fw={600} mb={8} className={classes.box9}>
              Delivery
            </Box>
            <SimpleGrid cols={2} spacing="sm">
              <label className={classes.label6}>
                Speed
                <NativeSelect mt={4} w="100%"
                  value={overrideMode.ovDelSpeedId ?? ''}
                  onChange={(e) => overrideMode.setOvDelSpeedId(e.target.value ? Number(e.target.value) : null)}
                  data-testid="override-delivery-speed"
                >
                  <option value="">- inherit -</option>
                  {lookups.speeds.map((s) => (<option key={s.id} value={s.id}>{s.name}</option>))}
                </NativeSelect>
                <OverrideSourceTag sources={overrideMode.sources} field="delSpeedId" />
              </label>
              <label className={classes.label6}>
                Zone group
                <NativeSelect mt={4} w="100%"
                  value={overrideMode.ovDelZoneGroupId ?? ''}
                  onChange={(e) => overrideMode.setOvDelZoneGroupId(e.target.value ? Number(e.target.value) : null)}
                  data-testid="override-delivery-zone-group"
                >
                  <option value="">- inherit -</option>
                  {lookups.postcodeGroups.map((g) => (<option key={g.id} value={g.id}>{g.name}</option>))}
                </NativeSelect>
                <OverrideSourceTag sources={overrideMode.sources} field="delZoneGroupId" />
              </label>
            </SimpleGrid>
          </Box>
        </section>
      )}
    </Box>
  );
}

/** The Advanced settings, once at the foot of the Route tab, now on the More
 *  settings tab. Same fields, same collapse, same save. */
function AdvancedSection({ legs, lookups, advanced, readOnly }: {
  legs: Leg[];
  lookups: RouteTabProps['lookups'];
  advanced: RouteTabProps['advanced'];
  readOnly: boolean;
}) {
  const [advOpen, setAdvOpen] = useState(false);
  return (
    <section className={`${classes.section2} ${readOnly ? classes.box2 : ''}`}>
      <Button className={classes.button4} variant="neutral" size="sm"
        type="button"
        onClick={() => setAdvOpen((v) => !v)}
      >
        <span>Advanced (schedule speed, cutoffs, delivery state, drop-off, collection group)</span>
        <span>{advOpen ? '−' : '+'}</span>
      </Button>
      {advOpen && (
        <SimpleGrid cols={2} spacing="sm" mt="sm" bd="1px solid var(--dd-outline-variant)" bdrs="sm" p="sm" className={classes.box8}>
          <label className={classes.label6}>
            Schedule speed (parent)
            <NativeSelect mt={4} w="100%"
              value={advanced.parentSpeedId ?? ''}
              onChange={(e) => advanced.onParentSpeedIdChange(e.target.value ? Number(e.target.value) : null)}
            >
              <option value="">- inherit -</option>
              {lookups.speeds.map((s) => (<option key={s.id} value={s.id}>{s.name}</option>))}
            </NativeSelect>
          </label>
          <label className={classes.label6}>
            Delivery state
            <NativeSelect mt={4} w="100%"
              value={advanced.deliveryState ?? ''}
              onChange={(e) => advanced.onDeliveryStateChange(e.target.value ? Number(e.target.value) : null)}
            >
              <option value="">- default -</option>
              {lookups.deliveryStates.map((s) => (<option key={s.id} value={s.id}>{s.label}</option>))}
            </NativeSelect>
          </label>
          {/* F22. The select moved to the Collection card, where whoever
              sets up a collection actually looks. A trace stays here
              because this panel is where people have been finding it,
              and a field that silently vanishes reads as a regression. */}
          <Box display="block" fz="xs" data-testid="advanced-drop-off-moved">
            Drop-off location (schedule)
            <Text component="p" mt={4} className={classes.text2}>
              Set on the Collection card.
              {advanced.dropOffLocationId != null && (
                <>
                  {' '}Currently{' '}
                  <Text component="span" className={classes.text11}>
                    {lookups.dropOffLocations.find((d) => d.id === advanced.dropOffLocationId)?.name
                      ?? `#${advanced.dropOffLocationId}`}
                  </Text>.
                </>
              )}
            </Text>
          </Box>
          {/* UC 1208 retest E4. The origin Depot card edits this as
              "Sender area" and the Collection card as its zone group, so
              it stays here only where neither card exists: client origin,
              or a chain with no Depot leg. */}
          {advancedOwnsPickupGroup(legs) && (
            <label className={classes.label6}>
              Collection zone group
              <NativeSelect mt={4} w="100%"
                value={advanced.pickupPostcodeGroupId ?? ''}
                onChange={(e) => advanced.onPickupPostcodeGroupIdChange(e.target.value ? Number(e.target.value) : null)}
              >
                <option value="">- default pickup group -</option>
                {lookups.postcodeGroups
                  .filter((g) => !advanced.pickupDepotId || g.depotId === advanced.pickupDepotId)
                  .map((g) => (<option key={g.id} value={g.id}>{g.name}</option>))}
              </NativeSelect>
            </label>
          )}
          <label className={classes.label7}>
            <Checkbox size="xs" checked={advanced.bookPickupDerived} disabled />
            Book collection job (derived: set by adding a Collection leg to the route)
          </label>
          <label className={classes.label8}>
            <Checkbox
              size="xs"
              checked={advanced.applyPickupCutoff}
              onChange={(e) => advanced.onApplyPickupCutoffChange(e.target.checked)}
            />
            {/* N5 (2026-11-10): the booking procs apply this as MINUTES,
                DATEADD(MINUTE, -@PickupCutoff, @ScheduleDateTime), the
                same as Client Manager's "Pickup Minutes Before Start
                Time". It was labelled hours, so 3 meant 3 minutes. */}
            Apply pickup cutoff (collection is set N minutes before the run start time)
          </label>
          {advanced.applyPickupCutoff && (
            <label className={classes.label6}>
              Pickup cutoff (minutes before start time)
              <TextInput mt={4} w="100%"
                type="number"
                min={0}
                value={advanced.pickupCutoff ?? ''}
                onChange={(e) => advanced.onPickupCutoffChange(e.target.value === '' ? null : Number(e.target.value))}
              />
            </label>
          )}
        </SimpleGrid>
      )}
    </section>
  );
}

interface CoverageTabProps {
  postcodeIds: number[];
  /** Full-list handler for postcodeIds. Replaces the old
   *  input/add/remove trio since PostcodeLookupInput owns its own
   *  text state internally. */
  onPostcodeIdsChange: (next: number[]) => void;
  polygonIds: number[];
  onTogglePolygon: (id: number) => void;
  polygons: BulkPolygon[];
  polygonsError: string | null;
  polygonsLoading: boolean;
  /** Depot id used by the /territory/postcodesForSchedule resolver for
   *  the zone-derived postcode overlay. MUST be a depot id (not a
   *  region id) - passing a region here on US tenants silently returns
   *  the wrong zip set. */
  destinationDepotId: number | null;
  /** Zone numbers active on the schedule. Postcodes in these zones
   *  render as blue-outlined ZIP polygons on the map. */
  activeZones: number[];
  isUsTenant: boolean;
  googleMapsKey: string | null;
  /** Passed through as React `key` to the inner map so navigating from
   *  schedule A to B (via override-open) forces a fresh map instance
   *  and the auto-fit runs against the new schedule's polygons. */
  scheduleKey: number;
}

function CoverageTab({
  postcodeIds, onPostcodeIdsChange,
  polygonIds, onTogglePolygon, polygons, polygonsError, polygonsLoading,
  destinationDepotId, activeZones, isUsTenant, googleMapsKey, scheduleKey,
}: CoverageTabProps) {
  return (
    <Box className={classes.box10}>
      <section>
        <h3 className={classes.el7}>
          Postcodes
        </h3>
        {/* Ticket 296 / pricing spec 6.3, M2. This copy said the postcodes
            "render on the map", which was true and was the whole problem: for
            a speed that is not zone-rated the availability function never
            consulted the zones at all, so the Coverage tab was a picture
            rather than a gate and Hyper's two-hour service could be booked to
            Silverdale, Pukekohe and Piha. It is a gate for every speed now,
            so the tab has to say so. */}
        <Text component="p" fz="xs" mb="sm" className={classes.text2}>
          Individual postcodes bound to this schedule (on top of the postcode group
          dropdown above). Resolver union: schedule covers a postcode if it's in the
          bound group OR in this list.
        </Text>
        {/* Tenant-split on 27 Oct. The NZ sentence was shown on both tenants
            and is false on US: nothing there reads the ticks or the bound
            ZIPs today, and the US coverage spec puts the rule behind
            tblSetting.ScheduleCoverageEnabled, off by default. Saying "this
            limits where the schedule can be booked" on a US tenant with the
            setting off is the tab making the same promise it already broke
            once for Hyper, in the other direction. */}
        {isUsTenant ? (
          <Text component="p" fz="xs" mb="sm" className={classes.text2}>
            On this tenant active zones and bound zips are <strong>saved but not yet
            enforced</strong>. They start limiting where the schedule can be booked
            once schedule coverage is switched on for the tenant, and a schedule with
            neither stays open to its whole depot area either way.
          </Text>
        ) : (
          <Text component="p" fz="xs" mb="sm" className={classes.text2}>
            <strong>Active zones and bound postcodes limit where this schedule can be
            booked, for every speed</strong>, not only zone-rated ones. A schedule with
            no active zones and no bound postcodes stays open to its whole depot area.
          </Text>
        )}
        <PostcodeLookupInput
          selected={postcodeIds}
          onChange={onPostcodeIdsChange}
          enabled={true}
        />
      </section>

      <section className={classes.section2}>
        <h3 className={classes.el8}>
          Coverage polygons
        </h3>
        <Text component="p" fz="xs" mb={8} className={classes.text2}>
          Bind coverage polygons to this schedule. Click on the map to bind or unbind,
          or use the checkbox list on the right. Draw a new polygon inline, or open the
          full toolkit in{' '}
          <a
            href="/polygon-builder"
            target="_blank"
            rel="noopener noreferrer"
            className={classes.el9}
          >
            Polygon Builder
          </a>
          .
        </Text>
        <SimpleGrid cols={1} spacing="sm" className={classes.simplegrid1}>
          <div>
            {polygonsLoading && (
              <Box p="sm" fz="xs" fs="italic" bd="1px solid var(--dd-outline-variant)" bdrs="sm" className={classes.box11}>
                Loading polygons...
              </Box>
            )}
            {polygonsError && !polygonsLoading && (
              <Box p="sm" fz="xs" c="red" bd="1px solid var(--dd-outline-variant)" bdrs="sm" className={classes.box12}>
                Couldn’t load polygons: {polygonsError}
              </Box>
            )}
            {!polygonsLoading && !polygonsError && (
              <ScheduleCoverageMap
                key={scheduleKey}
                polygons={polygons}
                selectedIds={polygonIds}
                onToggle={onTogglePolygon}
                boundPostcodes={postcodeIds}
                activeZones={activeZones}
                destinationDepotId={destinationDepotId}
                isUsTenant={isUsTenant}
                googleMapsKey={googleMapsKey}
              />
            )}
          </div>
          <Box bdrs="sm" bd="1px solid var(--dd-outline-variant)" className={classes.box13}>
            {polygons?.length === 0 && (
              <Box p="sm" fz="xs" fs="italic" className={classes.text2}>
                No polygons available to Schedules. Draw one, or tick Schedules on one, in Polygon Builder.
              </Box>
            )}
            {polygons?.map((p) => {
              const checked = polygonIds.includes(p.polygonId);
              return (
                <label
                  key={p.polygonId}
                  className={`${classes.label9} ${
                    checked ? classes.label10 : ''
                  }`}
                >
                  <Checkbox
                    size="xs"
                    checked={checked}
                    onChange={() => onTogglePolygon(p.polygonId)}
                  />
                  <Text component="span" fz="xs" fw={500} flex={1}>{p.name}</Text>
                  <Text component="span" className={classes.text17}>
                    {p.attachedRouteCount} route{p.attachedRouteCount === 1 ? '' : 's'}
                  </Text>
                </label>
              );
            })}
          </Box>
        </SimpleGrid>
      </section>
    </Box>
  );
}

interface DaysTabProps {
  days: DayForm[];
  onChange: (days: DayForm[]) => void;
  scheduleId: number;
  /** Structural read-only. Locks per-day window + cutoff inputs; the
   *  day-toggle checkbox stays interactive because the day set itself
   *  is a per-client overridable value. */
  readOnly?: boolean;
  /** Override-mode payload: day toggles write to ovWeekDays instead of
   *  formDays; an override cutoff pair panel renders below the grid. */
  overrideMode?: {
    ovWeekDays: number[];
    setOvWeekDays: (v: number[]) => void;
    ovCutoffDay: number | null;
    setOvCutoffDay: (v: number | null) => void;
    ovCutoffTime: string;
    setOvCutoffTime: (v: string) => void;
    sources: Record<OverrideField, OverrideSource> | null;
  } | null;
}

/** Small "Inherited" / "Set for this client" line under an override field. */
function OverrideSourceTag({ sources, field, inline = false }: {
  sources: Record<OverrideField, OverrideSource> | null | undefined;
  field: OverrideField;
  inline?: boolean;
}) {
  const src = sources?.[field];
  if (!src) return null;
  return (
    <Text component="span" display={inline ? 'inline' : 'block'} mt={inline ? 0 : 2} fz="xs" fw={src.set ? 600 : 400}
      c={src.set ? undefined : 'dimmed'} data-testid={`override-source-${field}`}>
      {src.label}
    </Text>
  );
}

function DaysTab({ days, onChange, scheduleId, readOnly = false, overrideMode = null }: DaysTabProps) {
  // F11 Phase C: when the operator enables a day, seed cutoffDay to the
  // day's own dayOfWeek so the default is a same-day cutoff. Leaves an
  // existing pick untouched.
  //
  // Override mode branch: the day-toggle click updates the shared
  // ovWeekDays set instead of the per-day formDays.enabled bits. The
  // per-day cutoff pickers stay disabled; the operator edits ONE shared
  // cutoff pair below the grid.
  const toggle = (i: number) => {
    if (overrideMode) {
      const dayN = i + 1;
      const already = overrideMode.ovWeekDays.includes(dayN);
      const next = already
        ? overrideMode.ovWeekDays.filter((n) => n !== dayN)
        : [...overrideMode.ovWeekDays, dayN].sort((a, b) => a - b);
      overrideMode.setOvWeekDays(next);
      return;
    }
    onChange(days.map((d, idx) =>
      idx === i
        ? {
            ...d,
            enabled: !d.enabled,
            cutoffDay: !d.enabled && d.cutoffDay == null ? i + 1 : d.cutoffDay,
          }
        : d));
  };
  const patch = (i: number, p: Partial<DayForm>) =>
    onChange(days.map((d, idx) => (idx === i ? { ...d, ...p } : d)));

  const isDayEnabled = (i: number): boolean => {
    if (overrideMode) return overrideMode.ovWeekDays.includes(i + 1);
    return days[i]?.enabled === true;
  };

  return (
    <Box className={classes.box7}>
      <Group gap={0} justify="space-between" wrap="nowrap">
        <h3 className={classes.el5}>Operating days</h3>
        <Text component="span" fz="xs" fs="italic" className={classes.text2}>
          {overrideMode
            ? 'toggle days to override which days this client can book; window + per-day cut-off are locked'
            : 'cut-off is the exact day + time bookings close for this day\'s delivery'}
        </Text>
      </Group>
      {!overrideMode && !readOnly && (
        <Group gap={8} align="stretch" justify="flex-end" wrap="nowrap">
          {/* F2 (Marcus, 16 Nov release): back to the working week in one
              click, then copy Monday across. */}
          <Button variant="neutral" size="sm"
            type="button"
            onClick={() => onChange(tickMonToFri(days))}
            disabled={days.slice(0, 5).every((d) => d.enabled)}
            title="Tick Monday to Friday. Saturday and Sunday are left as they are."
            data-testid="days-tab-tick-mon-fri"
          >
            Tick Mon to Fri
          </Button>
          <Button variant="neutral" size="sm"
            type="button"
            onClick={() => onChange(copyMondayToOtherDays(days))}
            disabled={!days[0]?.enabled || !days.some((d, i) => i > 0 && d.enabled)}
            title={days[0]?.enabled
              ? 'Copy Monday\'s cut-off and delivery window onto the other ticked days. The cut-off day moves with each day.'
              : 'Tick Monday first'}
            data-testid="days-tab-copy-monday"
          >
            Copy Monday to other days
          </Button>
        </Group>
      )}
      <SimpleGrid cols={7} spacing={8}>
        {[1, 2, 3, 4, 5, 6, 7].map((n) => {
          const i = n - 1;
          const d = days[i];
          const dayEnabled = isDayEnabled(i);
          // In override mode the per-day window + cutoff inputs render
          // ONLY on days that are ENABLED IN THE BASE (d.enabled) so the
          // operator sees the base context; they're always disabled. A
          // day the base doesn't run stays as a plain checkbox row.
          const showBaseDetails = overrideMode ? d.enabled : dayEnabled;
          return (
            <div
              key={n}
              className={`${classes.box14} ${
                dayEnabled ? classes.box15 : classes.box8
              }`}
            >
              <label className={classes.label11}>
                <Checkbox
                  size="xs"
                  checked={dayEnabled}
                  onChange={() => toggle(i)}
                  data-testid={`days-tab-toggle-${n}`}
                />
                {DAY_NAMES[n]}
              </label>
              {showBaseDetails && (
                <Box mt={4} className={classes.list1}>
                  {/* F11 Phase C (2026-09-24): absolute cutoff pair.
                      Labelled + matched to the Window inputs' shape so
                      operators know they're editing the cut-off day+time,
                      not a second window pair. In override mode these are
                      locked - one shared override pair renders below the
                      grid. */}
                  <Text component="span" display="block" tt="uppercase" mt={4} className={classes.box9}>Cut-off</Text>
                  <NativeSelect
                    value={d.cutoffDay ?? ''}
                    onChange={(e) => patch(i, {
                      cutoffDay: e.target.value === '' ? null : Number(e.target.value),
                    })}
                    disabled={readOnly} size="xs"
                    title="Cut-off day"
                  >
                    <option value="">- day -</option>
                    {[1, 2, 3, 4, 5, 6, 7].map((n) => (
                      <option key={n} value={n}>{DAY_NAMES[n]}</option>
                    ))}
                  </NativeSelect>
                  <TextInput
                    type="time"
                    value={d.cutoffTime ?? ''}
                    onChange={(e) => patch(i, {
                      cutoffTime: e.target.value === '' ? null : e.target.value,
                    })}
                    disabled={readOnly} size="xs"
                    title="Cut-off time"
                  />
                  {/* StartTime / EndTime are the delivery window (spec
                      2026-12-22). The collection columns, pickupWindowEnd and
                      pickupTimeMode, are not shown until the booking procs
                      read them; they stay on DayForm so a save sends the
                      stored values back instead of clearing them. */}
                  <Text component="span" display="block" tt="uppercase" mt={4} className={classes.box9}>Delivery window</Text>
                  <Text component="span" display="block" mt={4} className={classes.box9}>Start</Text>
                  <TextInput
                    type="time"
                    value={d.startTime}
                    onChange={(e) => patch(i, { startTime: e.target.value })}
                    disabled={readOnly} size="xs"
                    title="Delivery window start"
                    error={!overrideMode && d.enabled && d.startTime.trim() === '' ? 'Enter a start time' : undefined}
                    data-testid={`days-tab-delivery-start-${n}`}
                  />
                  <Text component="span" display="block" mt={4} className={classes.box9}>End</Text>
                  <TextInput
                    type="time"
                    value={d.endTime}
                    onChange={(e) => patch(i, { endTime: e.target.value })}
                    disabled={readOnly} size="xs"
                    title="Delivery window end"
                    error={!overrideMode && d.enabled && d.endTime.trim() === '' ? 'Enter an end time' : undefined}
                    data-testid={`days-tab-delivery-end-${n}`}
                  />
                </Box>
              )}
            </div>
          );
        })}
      </SimpleGrid>
      {overrideMode && (
        <Text component="p" fz="xs" mt={4}>
          Days this client can book: <OverrideSourceTag sources={overrideMode.sources} field="weekDays" inline />
        </Text>
      )}
      {overrideMode && (
        <section className={classes.section2} data-testid="override-cutoff-panel">
          <Group gap={8} wrap="nowrap" mb={8}>
            <h4 className={classes.el6}>
              Override cut-off
            </h4>
            <Text component="span" fs="italic" className={classes.text16}>
              one shared pair applies to every enabled day for this client
            </Text>
          </Group>
          <SimpleGrid cols={2} spacing="sm" bd="1px solid var(--dd-outline-variant)" bdrs="sm" p="sm" className={classes.box8}>
            <label className={classes.label6}>
              Cut-off day
              <NativeSelect mt={4} w="100%"
                value={overrideMode.ovCutoffDay ?? ''}
                onChange={(e) => overrideMode.setOvCutoffDay(e.target.value === '' ? null : Number(e.target.value))}
                data-testid="override-cutoff-day"
              >
                <option value="">- inherit -</option>
                {[1, 2, 3, 4, 5, 6, 7].map((n) => (
                  <option key={n} value={n}>{DAY_NAMES[n]}</option>
                ))}
              </NativeSelect>
              <OverrideSourceTag sources={overrideMode.sources} field="cutoffDay" />
            </label>
            <label className={classes.label6}>
              Cut-off time
              <TextInput mt={4} w="100%"
                type="time"
                value={overrideMode.ovCutoffTime}
                onChange={(e) => overrideMode.setOvCutoffTime(e.target.value)}
                data-testid="override-cutoff-time"
              />
              <OverrideSourceTag sources={overrideMode.sources} field="cutoffTime" />
            </label>
          </SimpleGrid>
        </section>
      )}
      <Text component="p" fz="xs" fs="italic" className={classes.text2}>
        Each enabled day is one tblBulkRunSchedule row carrying ScheduleId #{scheduleId}.
      </Text>
    </Box>
  );
}

// Weekly pill labels in ISO order Mon..Sun. Route roster uses
// dayOfWeek 0-6 (Sun=0, Mon=1, ..., Sat=6); linehaul roster uses 1-7
// (Mon=1, ..., Sun=7). Both surfaces normalize into a 7-slot Mon-Sun
// array via the helpers below so the strip renders consistently.
const WEEK_PILLS = ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN'] as const;

function buildRouteWeek(entries: RouteRosterEntry[] | undefined): (RouteRosterEntry | null)[] {
  const week: (RouteRosterEntry | null)[] = [null, null, null, null, null, null, null];
  if (!entries) return week;
  for (const e of entries) {
    if (e.rosterDate != null) continue; // date overrides don't belong on the weekly strip
    if (e.dayOfWeek == null || !e.isActive) continue;
    // Route roster: dayOfWeek 0=Sun, 1=Mon, ..., 6=Sat. Convert to
    // Mon=0..Sun=6 by (n + 6) % 7.
    const idx = (e.dayOfWeek + 6) % 7;
    week[idx] = e;
  }
  return week;
}

function buildLinehaulWeek(row: LinehaulRosterRow | undefined): (LinehaulRosterRow['cells'][number] | null)[] {
  const week: (LinehaulRosterRow['cells'][number] | null)[] = [null, null, null, null, null, null, null];
  if (!row) return week;
  for (const c of row.cells) {
    if (c.dayOfWeek < 1 || c.dayOfWeek > 7) continue;
    // Linehaul roster: dayOfWeek 1=Mon..7=Sun. Convert to Mon=0..Sun=6.
    week[c.dayOfWeek - 1] = c;
  }
  return week;
}

function WeeklyStrip({
  cells,
  colour,
  defaultText,
}: {
  cells: (string | null)[];
  colour: 'blue' | 'orange';
  defaultText: string;
}) {
  const activeBg = colour === 'blue'
    ? classes.toneBlue
    : classes.toneOrange;
  return (
    <SimpleGrid cols={7} spacing={4} mt="sm" className={classes.simplegrid2}>
      {WEEK_PILLS.map((label, i) => {
        const name = cells[i];
        return (
          <div
            key={i}
            className={`${classes.box16} ${
              name ? activeBg : classes.box17
            }`}
            title={name ?? defaultText}
          >
            <Box tt="uppercase" opacity={0.7} className={classes.box18}>{label}</Box>
            <Box mt={2} fw={500} className={classes.box19}>
              {name ?? '-'}
            </Box>
          </div>
        );
      })}
    </SimpleGrid>
  );
}

/** What the old Roster tab fetched, now shown inside the legs: the
 *  recurring routes bound to this schedule with their weekly roster, and the
 *  details of each linehaul run on it. */
interface ScheduleRoster {
  scheduleId: number;
  routesLoading: boolean;
  routesError: Error | null;
  routes: RecurringRoute[];
  rosterFor: (routeId: number) => RouteRosterEntry[] | undefined;
  linehauls: ScheduleLinehaul[];
  runsById: Map<number, TenantLinehaulRun>;
  rosterByRunId: Map<number, LinehaulRosterRow>;
}

function useScheduleRoster(data: ScheduleGroup | undefined): ScheduleRoster {
  const scheduleId = data?.scheduleId ?? 0;
  const linehauls = useMemo(() => data?.linehauls ?? [], [data?.linehauls]);
  // ─── Recurring routes bound to this schedule ────────────────────────
  const routesQuery = useQuery({
    queryKey: ['schedules-v2-recurring-routes-for-schedule', scheduleId],
    queryFn: () => recurringRouteService.list().then((r) => r.response),
    staleTime: 30_000,
    enabled: data != null,
  });
  // data.scheduleId is the HEADER id; a route binding holds a DAY-ROW id,
  // so comparing those two only matched by accident (N3). Header to header.
  const boundRoutes = useMemo<RecurringRoute[]>(
    () => (routesQuery.data ?? []).filter((r) =>
      r.schedules.some((s) => s.headerId === scheduleId),
    ),
    [routesQuery.data, scheduleId],
  );
  // Parallel-fetch each bound route's roster so the weekly courier
  // strip on every card is populated.
  const routeRosterQueries = useQueries({
    queries: boundRoutes.map((r) => ({
      queryKey: ['route-roster', r.routeId],
      queryFn: () => recurringRouteService.getRoster(r.routeId).then((res) => res.response),
      staleTime: 60_000,
    })),
  });

  // ─── Linehaul runs + roster grid ────────────────────────────────────
  const linehaulRunsQuery = useQuery({
    queryKey: ['linehauls-list'],
    queryFn: () => linehaulService.list(),
    staleTime: 60_000,
    enabled: linehauls.length > 0,
  });
  const linehaulRosterQuery = useQuery({
    queryKey: ['linehauls-roster-grid'],
    queryFn: () => linehaulService.rosterGrid(),
    staleTime: 60_000,
    enabled: linehauls.length > 0,
  });
  const runsById = useMemo(() => {
    const map = new Map<number, TenantLinehaulRun>();
    for (const run of linehaulRunsQuery.data ?? []) map.set(run.id, run);
    return map;
  }, [linehaulRunsQuery.data]);
  const rosterByRunId = useMemo(() => {
    const map = new Map<number, LinehaulRosterRow>();
    for (const row of linehaulRosterQuery.data?.rows ?? []) map.set(row.runId, row);
    return map;
  }, [linehaulRosterQuery.data]);

  return {
    scheduleId,
    routesLoading: routesQuery.isLoading,
    routesError: routesQuery.error as Error | null,
    routes: boundRoutes,
    rosterFor: (routeId) => routeRosterQueries[boundRoutes.findIndex((r) => r.routeId === routeId)]?.data,
    linehauls,
    runsById,
    rosterByRunId,
  };
}

/** Which leg a bound route belongs to: first mile in the collection leg,
 *  final mile in the delivery leg. */
const ROUTE_LEG: Record<RouteDirectionValue, Leg['type']> = {
  [RouteDirection.FirstMile]: 'collection',
  [RouteDirection.FinalMile]: 'delivery',
};
/** A route with no direction is first mile, as the column default says. One
 *  rule for both the leg list and the outside-the-legs list, so a route is
 *  always on exactly one of them. */
const routeLeg = (r: RecurringRoute): Leg['type'] => ROUTE_LEG[r.direction] ?? 'collection';

/** The recurring routes (collection, delivery) or the run details (linehaul)
 *  nested under one leg card. Display only; edited on Recurring Routes. */
function LegRoutes({ leg, roster, tote }: { leg: Leg; roster: ScheduleRoster; tote?: RouteToteEditor }) {
  if (leg.type === 'linehaul') {
    const lh = leg.linehaulRunId != null
      ? roster.linehauls.find((x) => x.linehaulRunId === leg.linehaulRunId)
      : undefined;
    if (!lh) return null;
    return (
      <Box px="md" pb="sm" data-testid="leg-nested-routes">
        <LinehaulRunCard lh={lh} roster={roster} />
      </Box>
    );
  }
  if (leg.type !== 'collection' && leg.type !== 'delivery') return null;
  const routes = roster.routes.filter((r) => routeLeg(r) === leg.type);
  return (
    <Box px="md" pb="sm" data-testid="leg-nested-routes">
      <Text fz="xs" fw={600} mb={4} className={classes.text2}>
        {leg.type === 'collection' ? 'First-mile recurring routes' : 'Final-mile recurring routes'}
        {roster.routes.length > 0 && ` (${routes.length})`}
      </Text>
      {roster.routesLoading && <LoadingState>Loading routes...</LoadingState>}
      {roster.routesError && (
        <Box fz="xs" c="red" fs="italic">
          Couldn&apos;t load the recurring routes. Try again in a moment.
        </Box>
      )}
      {!roster.routesLoading && !roster.routesError && routes.length === 0 && (
        <Text fz="xs" fs="italic" className={classes.text2}>
          No recurring route on this leg.
        </Text>
      )}
      <Stack gap="xs">
        {routes.map((r) => <RouteCard key={r.routeId} r={r} roster={roster} tote={tote} />)}
      </Stack>
    </Box>
  );
}

/** Routes and runs that no leg of the chain holds (e.g. a final-mile route
 *  on a schedule with no delivery leg, or a run whose leg was removed). They
 *  are still bound to the schedule, so they stay on screen. */
function UnplacedRoutes({ legs, roster }: { legs: Leg[]; roster: ScheduleRoster }) {
  const legTypes = new Set(legs.map((l) => l.type));
  const legRunIds = new Set(legs.flatMap((l) => (l.type === 'linehaul' && l.linehaulRunId != null ? [l.linehaulRunId] : [])));
  const routes = roster.routes.filter((r) => !legTypes.has(routeLeg(r)));
  const runs = roster.linehauls.filter((lh) => lh.linehaulRunId == null || !legRunIds.has(lh.linehaulRunId));
  if (routes.length === 0 && runs.length === 0) return null;
  return (
    <Box mt="md" data-testid="unplaced-routes">
      <h3 className={classes.el10}>Bound to this schedule, outside the legs above</h3>
      <Stack gap="xs" mt={4}>
        {routes.map((r) => <RouteCard key={r.routeId} r={r} roster={roster} />)}
        {runs.map((lh) => <LinehaulRunCard key={lh.id} lh={lh} roster={roster} />)}
      </Stack>
    </Box>
  );
}

/** How the drawer edits a final-mile route's tote state (FE5). Only the
 *  delivery leg's route cards get one; anywhere else the state is shown. */
interface RouteToteEditor {
  draftFor: (r: RecurringRoute) => RouteToteDraft;
  onChange: (r: RecurringRoute, draft: RouteToteDraft) => void;
  /** Why it cannot be changed here; null when it can. */
  readOnlyReason: string | null;
}

/** Final-mile tote scanning on a route card: the route editor's own fields.
 *  The save goes through the route's narrow master endpoint, which changes
 *  nothing else on the route and refuses when the route's master changed
 *  since the drawer loaded it. Without an editor it is shown, not edited. */
function RouteToteState({ route, scheduleId, tote }: { route: RecurringRoute; scheduleId: number; tote?: RouteToteEditor }) {
  const others = new Set(route.schedules.map((x) => x.headerId).filter((h) => h !== scheduleId)).size;
  const draft = tote ? tote.draftFor(route) : toteDraftFromRoute(route);
  const readOnly = !tote || tote.readOnlyReason != null;
  const set = (patch: Partial<RouteToteDraft>) => tote?.onChange(route, { ...draft, ...patch });
  return (
    <Box mt={8} fz="xs" data-testid="route-tote-state">
      <FinalMileToteFields
        routeId={route.routeId}
        toteScanning={draft.toteScanning}
        masterBookingId={draft.masterBookingId}
        masterLabel={draft.masterLabel}
        deliveryMode={draft.deliveryMode}
        onToteScanningChange={(on) => set({ toteScanning: on })}
        onMasterChange={(id, label) => set({ masterBookingId: id, masterLabel: label })}
        onDeliveryModeChange={(mode) => set({ deliveryMode: mode })}
        readOnly={readOnly}
        readOnlyReason={tote?.readOnlyReason ?? (tote ? undefined : 'Change it on the route.')}
      />
      {readOnly && (
        <a
          href={`/recurring-routes?edit=${route.routeId}`}
          target="_blank"
          rel="noopener noreferrer"
          className={classes.el11}
          title="Tote scanning is set on the route. Opens the route in a new tab."
        >
          Change on the route
          <Icon lucide={ExternalLink} size={14} />
        </a>
      )}
      {others > 0 && (
        <Text fz="xs" c="orange" mt={2} data-testid="route-tote-shared">
          {others === 1
            ? '1 other schedule uses this route, so a change there reaches it too.'
            : `${others} other schedules use this route, so a change there reaches them too.`}
        </Text>
      )}
    </Box>
  );
}

function RouteCard({ r, roster, tote }: { r: RecurringRoute; roster: ScheduleRoster; tote?: RouteToteEditor }) {
  const rosterEntries = roster.rosterFor(r.routeId);
  const scheduleId = roster.scheduleId;
  const week = buildRouteWeek(rosterEntries).map(
    (e) => e ? e.targetName : null,
  );
  const zipCount = r.zipcodes.length;
  const sharedCount = r.schedules.length;
  return (
  <Box bd="1px solid var(--dd-outline-variant)" bdrs="sm" p="sm" className={classes.box22} data-testid="leg-route-card">
    <Group gap="sm" align="flex-start" justify="space-between" wrap="nowrap">
      <Box flex={1} miw={0}>
        <Group gap={8}>
          <Text component="span" fz="sm" fw={600} className={classes.text11}>
            {r.name}
          </Text>
          {r.area && (
            <Text component="span" fw={500} px={6} py={2} bdrs="sm" bd="1px solid var(--dd-outline-variant)" className={classes.text18}>
              {r.area}
            </Text>
          )}
          {!r.active && (
            <Text component="span" c="orange" tt="uppercase" className={classes.simplegrid2}>inactive</Text>
          )}
        </Group>
        {sharedCount > 1 && (
          <Box mt={4}>
            <Text component="span" display="inline-block" px={6} py={2} fw={500} className={classes.text19}>
              shared by {sharedCount} schedules
            </Text>
          </Box>
        )}
      </Box>
      <a
        href={`/recurring-routes?edit=${r.routeId}`}
        target="_blank"
        rel="noopener noreferrer"
        className={classes.el11}
        title="Open the Route Roster in a new tab"
      >
        Roster
        <Icon lucide={ExternalLink} size={14} />
      </a>
    </Group>

    <Group gap="sm" mt={8} fz="xs" className={classes.text2}>
      <span>
        <Text component="span" fw={500} className={classes.text11}>{zipCount}</Text> zips
      </span>
      <span>
        <Text component="span" fw={500} className={classes.text11}>{r.mappedStopsCount}</Text> mapped stops
      </span>
      <span>
        Default:{' '}
        <Text component="span" fw={500} className={classes.text11}>{r.defaultTargetName || 'unassigned'}</Text>
      </span>
      {r.defaultTargetType != null && (
        <TargetTypeChip type={r.defaultTargetType} />
      )}
    </Group>

    {r.direction === RouteDirection.FinalMile && <RouteToteState route={r} scheduleId={scheduleId} tote={tote} />}

    <WeeklyStrip
      cells={week}
      colour="blue"
      defaultText={`Use default (${r.defaultTargetName || 'unassigned'})`}
    />
  </Box>
  );
}

function LinehaulRunCard({ lh, roster }: { lh: ScheduleLinehaul; roster: ScheduleRoster }) {
  const run = lh.linehaulRunId != null ? roster.runsById.get(lh.linehaulRunId) : undefined;
  const rosterRow = lh.linehaulRunId != null ? roster.rosterByRunId.get(lh.linehaulRunId) : undefined;
  const week = buildLinehaulWeek(rosterRow).map(
    (c) => c ? (c.targetName ?? c.courierName) : null,
  );
  const isFlight = run?.mode === LinehaulMode.Flight;
  const legName = lh.name ?? run?.runName ?? `Linehaul run ${lh.linehaulRunId ?? '?'}`;
  return (
  <div
    data-testid="leg-linehaul-run"
    className={`${classes.box23} ${
      lh.active === false ? classes.box8 : classes.box22
    }`}
  >
    <Group gap="sm" align="flex-start" justify="space-between" wrap="nowrap">
      <Box flex={1} miw={0}>
        <Group gap={8}>
          <Text component="span" fz="sm" fw={600} className={classes.text11}>
            {legName}
          </Text>
          {lh.linehaulRunId != null && (
            <Text component="span" fw={500} px={6} py={2} bdrs="sm" bd="1px solid var(--dd-outline-variant)" className={classes.text20}>
              Middle mile · run {lh.linehaulRunId}
            </Text>
          )}
          {isFlight && (
            <Text component="span" display="inline-flex" fw={500} px={6} py={2} bdrs="sm" bd="1px solid var(--dd-outline-variant)" className={classes.text21}>
              <Icon tabler={IconPlane} size={10} />
              Flight
            </Text>
          )}
          {lh.active === false && (
            <Text component="span" c="orange" tt="uppercase" className={classes.simplegrid2}>inactive</Text>
          )}
        </Group>
        {run && (
          <Box mt={4} fz="xs" className={classes.text2}>
            {run.fromDepotName} → {run.toDepotName}
          </Box>
        )}
      </Box>
      <a
        href={`/recurring-routes?linehaul=${lh.linehaulRunId ?? ''}`}
        target="_blank"
        rel="noopener noreferrer"
        className={classes.el11}
        title="Open the Linehaul Roster in a new tab"
      >
        Roster
        <Icon lucide={ExternalLink} size={14} />
      </a>
    </Group>

    <Group gap="sm" mt={8} fz="xs" className={classes.text2}>
      {run?.despatchTime && (
        <span>Despatch {run.despatchTime}</span>
      )}
      {run?.startTime && (
        <span>· depart {run.startTime}</span>
      )}
      {(run?.despatchTime || run?.startTime) && (run?.defaultTargetName || lh.speedName != null || (run?.usedBySchedulesCount ?? 0) > 0) && (
        <Text component="span" className={classes.text22}>·</Text>
      )}
      {run?.defaultTargetName && (
        <>
          <span>
            Default:{' '}
            <Text component="span" className={classes.text11}>{run.defaultTargetName}</Text>
          </span>
          {run.defaultTargetType != null && (
            <TargetTypeChip type={run.defaultTargetType} />
          )}
        </>
      )}
      <span>
        Speed:{' '}
        <Text component="span" className={classes.text11}>
          {lh.speedName ?? 'Use schedule default'}
        </Text>
      </span>
      {run && run.usedBySchedulesCount > 0 && (
        <span>
          Used by <Text component="span" fw={500} className={classes.text11}>{run.usedBySchedulesCount}</Text>{' '}
          schedule{run.usedBySchedulesCount === 1 ? '' : 's'}
        </span>
      )}
    </Group>

    {run?.masterBookingLabel ? (
      <Group gap="sm" mt={4} fz="xs" className={classes.text2}>
        <span>
          Master job{' '}
          <Text component="span" className={classes.text23}>{run.masterBookingLabel}</Text>
        </span>
        {run.mappedStopsCount > 0 && (
          <span>
            · <Text component="span" fw={500} className={classes.text11}>{run.mappedStopsCount}</Text> items linked
          </span>
        )}
      </Group>
    ) : (
      run && (
        <Group
          gap={8} wrap="nowrap" mt={4} fz="xs" c="red"
          title="Without a master job the driver sees every item as its own job."
        >
          <Text component="span" w={8} h={8} bg="var(--mantine-color-red-filled)" display="inline-block" className={classes.text24} />
          <Text component="span" fw={500}>No master job set</Text>
        </Group>
      )
    )}

    <WeeklyStrip
      cells={week}
      colour="orange"
      defaultText={`Use default (${run?.defaultTargetName ?? 'unassigned'})`}
    />
  </div>
  );
}

function TargetTypeChip({ type }: { type: number | string | null }) {
  // Two shapes cohabit: RecurringRoute + RouteRosterEntry carry a
  // numeric type (1 = Courier, 2 = Agent, 3 = NetworkPartner);
  // TenantLinehaulRun carries the string enum ('Courier' | 'Agent' |
  // 'NetworkPartner'). Normalize both to a single label so the chip
  // renders consistently regardless of source.
  const label = typeof type === 'number'
    ? (type === 1 ? 'Courier' : type === 2 ? 'Agent' : type === 3 ? 'NP' : null)
    : type === 'Courier' ? 'Courier'
    : type === 'Agent' ? 'Agent'
    : type === 'NetworkPartner' ? 'NP'
    : null;
  if (label == null) return null;
  const cls = label === 'Courier'
    ? classes.toneGreen
    : label === 'Agent'
      ? classes.toneBlue
      : classes.toneNeutral;
  return (
    <span className={`${classes.text25} ${cls}`}>
      {label}
    </span>
  );
}

// ─── Bits ────────────────────────────────────────────────────────────

/** Spec 6.1 rule 5. `onSelect` omitted keeps the old read-only rendering,
 *  which override mode still wants: an override cannot change who can book
 *  the base schedule. */
function RadioRow({
  checked,
  label,
  hint,
  onSelect,
  testId,
}: {
  checked: boolean;
  label: string;
  hint: string;
  onSelect?: () => void;
  testId?: string;
}) {
  const editable = onSelect != null;
  return (
    <label
      className={`${classes.label12} ${
        editable ? classes.label13 : classes.checkbox2
      } ${checked ? classes.box15 : classes.box22}`}
    >
      <Group gap={8} wrap="nowrap">
        <Radio
          size="xs"
          checked={checked}
          onChange={editable ? () => onSelect!() : undefined}
          readOnly={!editable}
          disabled={!editable}
          data-testid={testId}
        />
        <Text component="span" fz="sm" fw={500} className={classes.text11}>{label}</Text>
      </Group>
      <Box fz="xs" ml={24} mt={2} className={classes.text2}>{hint}</Box>
    </label>
  );
}

const LEG_STYLE: Record<
  'collection' | 'depot' | 'linehaul' | 'delivery',
  { tag: string; tone: string }
> = {
  collection: { tag: 'COLLECTION', tone: classes.toneBlue },
  depot:      { tag: 'DEPOT',      tone: classes.toneNeutral },
  linehaul:   { tag: 'LINEHAUL',   tone: classes.toneOrange },
  delivery:   { tag: 'DELIVERY',   tone: classes.toneGreen },
};

function LegCard({
  type,
  title,
  subtitle,
}: {
  type: 'collection' | 'depot' | 'linehaul' | 'delivery';
  title: string;
  subtitle: string;
}) {
  const s = LEG_STYLE[type];
  return (
    <div className={`${classes.box24} ${s.tone} ${classes.box25}`}>
      <span
        className={`${classes.text26} ${classes.box24} ${s.tone}`}
      >
        {s.tag}
      </span>
      <Box flex={1}>
        <Box fz="sm" fw={500} className={classes.text11}>{title}</Box>
        <Box fz="xs" className={classes.text2}>{subtitle}</Box>
      </Box>
    </div>
  );
}

function ProdRow({ label, value }: { label: string; value: string }) {
  return (
    <>
      <dt className={classes.el12}>{label}</dt>
      <dd className={classes.text11}>{value}</dd>
    </>
  );
}

function temperatureLabel(v: number | null | undefined): string | null {
  if (v == null) return null;
  return v === 1 ? 'Frozen' : v === 2 ? 'Chilled' : v === 3 ? 'Ambient' : `#${v}`;
}

/**
 * Warns when a client-origin schedule is linked to clients whose site has no
 * coordinates (schedule-origin spec 4.5). Those runs would start at whatever
 * the booking happened to carry rather than the client's warehouse, and the
 * Bulk Import path refuses the batch outright.
 *
 * Warns, never blocks: the booking path still works from the per-booking
 * address, so this is a "your runs will start in the wrong place" caution,
 * not a validation error.
 *
 * This is the surface Steve asked for the geocode action to hang off. It is
 * two-step by design: the first click previews the candidate, a second
 * confirms the write, so nobody overwrites a client's coordinates on one
 * unseen lookup.
 */
function ClientGeocodeWarning({
  clients,
  isClientOrigin,
}: {
  clients: Array<{ clientId: number; clientName: string }>;
  isClientOrigin: boolean;
}) {
  const [preview, setPreview] = useState<Record<number, ClientGeocodeResult>>({});
  const [busy, setBusy] = useState<number | null>(null);
  const [done, setDone] = useState<Record<number, string>>({});
  const [error, setError] = useState<Record<number, string>>({});
  // Address override, shown only after a lookup fails. Many client records
  // hold a street line with no suburb or city ("Unit 6 - 50-56 Acheron
  // Drive"), which HERE cannot resolve; without this the operator hits a
  // dead end on the one screen that told them to fix it.
  const [override, setOverride] = useState<Record<number, string>>({});

  if (!isClientOrigin || clients.length === 0) return null;

  const run = async (clientId: number, confirm: boolean) => {
    setBusy(clientId);
    setError((e) => ({ ...e, [clientId]: '' }));
    try {
      const typed = override[clientId]?.trim();
      const res = await clientsService.geocodeSite(clientId, {
        confirm,
        address: typed ? typed : null,
      });
      if (res.written) {
        setDone((d) => ({ ...d, [clientId]: res.message }));
        setPreview((p) => {
          const next = { ...p };
          delete next[clientId];
          return next;
        });
      } else if (res.latitude == null) {
        setError((e) => ({ ...e, [clientId]: res.message }));
      } else {
        setPreview((p) => ({ ...p, [clientId]: res }));
      }
    } catch (err) {
      setError((e) => ({
        ...e,
        [clientId]: err instanceof Error ? err.message : 'Geocode failed.',
      }));
    } finally {
      setBusy(null);
    }
  };

  return (
    <Box mb="sm" bdrs="sm" bd="1px solid var(--dd-outline-variant)" px="sm" py={8} className={classes.box5}>
      <Box fz="xs" fw={600} className={classes.text11}>
        {clients.length === 1 ? 'A linked client has' : `${clients.length} linked clients have`}
        {' '}no geocoded site address
      </Box>
      <Text component="p" mt={2} className={classes.text16}>
        This schedule starts at the client&apos;s address, so runs will not start in the
        right place until the site is geocoded. Bookings still work; a routed Bulk
        Import on this schedule will be refused.
      </Text>
      <Stack gap={6} mt={6}>
        {clients.map((c) => {
          const p = preview[c.clientId];
          return (
            <Box key={c.clientId} className={classes.box26}>
              <Group gap={8}>
                <Text component="span" fw={500} className={classes.text11}>{c.clientName}</Text>
                {done[c.clientId] ? (
                  <Text component="span" c="green">{done[c.clientId]}</Text>
                ) : (
                  <Button variant="neutral" size="sm"
                    type="button"
                    disabled={busy === c.clientId}
                    onClick={() => void run(c.clientId, false)}
                  >
                    {busy === c.clientId ? 'Looking up...' : p ? 'Look up again' : 'Geocode site address'}
                  </Button>
                )}
              </Group>
              {p && (
                <Group gap={8} mt={2} ml={4}>
                  <Text component="span" className={classes.text2}>
                    {p.formattedAddress} ({p.latitude}, {p.longitude})
                  </Text>
                  <Button variant="primary" size="sm"
                    type="button"
                    disabled={busy === c.clientId}
                    onClick={() => void run(c.clientId, true)}
                  >
                    Save these coordinates
                  </Button>
                </Group>
              )}
              {error[c.clientId] && (
                <Box mt={2} ml={4}>
                  <Box c="red">{error[c.clientId]}</Box>
                  {/* The stored address could not be resolved. Let the
                      operator supply a fuller one rather than sending them
                      to another app to fix the client record first. The
                      typed value is used for the lookup only; what gets
                      saved is still just the coordinates. */}
                  <Group gap={6} mt={2}>
                    <TextInput w={320}
                      type="text"
                      value={override[c.clientId] ?? ''}
                      onChange={(e) =>
                        setOverride((o) => ({ ...o, [c.clientId]: e.target.value }))}
                      placeholder="Try a fuller address, e.g. add the suburb and city"
                    />
                    <Button variant="neutral" size="sm"
                      type="button"
                      disabled={busy === c.clientId || !(override[c.clientId] ?? '').trim()}
                      onClick={() => void run(c.clientId, false)}
                    >
                      Try this address
                    </Button>
                  </Group>
                </Box>
              )}
            </Box>
          );
        })}
      </Stack>
    </Box>
  );
}
