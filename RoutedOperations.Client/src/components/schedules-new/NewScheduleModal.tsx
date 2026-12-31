import { useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { DrawerShell } from '../dialog/DrawerShell';
import { scheduleService, type ScheduleGroupUpsertBody } from '../../services/scheduleService';
import { schedulesV2Service } from '../../services/schedulesV2Service';
import { bulkPolygonService } from '../../services/bulkPolygonService';
import { polygonsForApp } from '../../lib/polygonAppFilter';
import { ClientMultiPicker } from './ClientMultiPicker';
import { advancedOwnsPickupGroup, deriveOriginFromLegs, legDepotIds, type Leg, type DepotLeg, type LinehaulLeg } from './ChainBuilder';
import { ChainBuilderWithPicture } from './chain-picture/ChainBuilderWithPicture';
import { firstLinehaulPricingError } from '../../lib/linehaulLegRules';
import { hasInactiveDepot, INACTIVE_DEPOT_MESSAGE } from '../../lib/depotOptions';
import { ScheduleCoverageMap } from '../schedules/ScheduleCoverageMap';
import { useAuth } from '../../context/AuthContext';
import { schedulesV2Keys } from '../../hooks/queries/useSchedulesV2';
import { PostcodeLookupInput } from './PostcodeLookupInput';
import { copyMondayToOtherDays, tickMonToFri } from '../../lib/copyMondayToDays';
import { Checkbox, NativeSelect, Radio, TextInput, Textarea, Group, Box, SimpleGrid, Text, Stack } from '@mantine/core';
import { Button } from '../common/Button';
import classes from './NewScheduleModal.module.css';

// New Schedule modal - covers Steve's mockup "New Schedule" creator.
// Uses ChainBuilder (this session's MVP of Dane's visual leg builder)
// for the Delivery Route card; walks the leg chain to derive the flat
// fields backend UpsertAsync expects (pickupDepotId + regionId +
// speedId + linehauls).
//
// Fields:
//   - Name (required)
//   - Description (optional)
//   - Book-immediately toggle (writes schedule.autoBook - controls
//     whether the job creates now vs stages into bulk)
//   - Origin depot (pickup) - optional; empty = "Client address"
//   - Destination region - required
//   - Delivery speed - optional
//   - Operating days pills (M-Sun) with per-day window + cutoff
//   - Clients: All or Specific with multi-picker
//
// Backend: reuses the existing PUT /api/schedules upsert path
// (ScheduleGroupUpsertBody). Backend UpsertAsync accepts an empty
// scheduleId as "create" and stamps a fresh header.

interface Props {
  open: boolean;
  onClose: () => void;
}

const DAYS = [
  { n: 1, label: 'Mon' },
  { n: 2, label: 'Tue' },
  { n: 3, label: 'Wed' },
  { n: 4, label: 'Thu' },
  { n: 5, label: 'Fri' },
  { n: 6, label: 'Sat' },
  { n: 7, label: 'Sun' },
];

interface DayForm {
  enabled: boolean;
  startTime: string;
  endTime: string;
  /** F11 Phase C (2026-09-24). Absolute cutoff day-of-week (1=Mon..7=Sun).
   *  Null until the operator picks; toggleDay seeds this to the day's
   *  own dayOfWeek so the default is "same-day cutoff". */
  cutoffDay: number | null;
  /** F11 Phase C (2026-09-24). Absolute cutoff wall-clock time as "HH:mm".
   *  Defaults to 06:00 on a fresh row per the F11 spec. */
  cutoffTime: string | null;
}

// F11 Phase C default: same-day cutoff at 06:00. cutoffDay stays null in
// the shared default so the toggleDay handler can seed it to the day's
// own dayOfWeek when the operator enables that day. cutoffTime defaults
// to 06:00 (Kevin's judgment call on the choice offered in the spec).
const DEFAULT_DAY: DayForm = {
  enabled: false,
  startTime: '08:00',
  endTime: '17:00',
  cutoffDay: null,
  cutoffTime: '06:00',
};

export function NewScheduleModal({ open, onClose }: Props) {
  const qc = useQueryClient();
  const auth = useAuth();
  const tenantId = auth.currentTenantId ?? 0;
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [autoBook, setAutoBook] = useState(false);
  // F21 (Steve 2026-09-20): header-level bookable flag. Defaults to true
  // on create so new schedules are immediately bookable; independent of
  // AutoBook (which is off by default because staging into bulk is the
  // safer default for a brand-new schedule).
  const [isActive, setIsActive] = useState(true);
  // F13: client-facing display copy. Empty strings are saved as NULL so
  // the backend can distinguish "cleared" from "unset".
  const [displayName, setDisplayName] = useState('');
  const [displayDescription, setDisplayDescription] = useState('');
  // Booking mode per Steve's brief §2 Creating-a-schedule item 1:
  //   "booking mode radio Fixed Time / Window"
  // Fixed Time = single despatch time (drivers pick up at the same
  // clock time every operating day); Window = a start/end range the
  // customer can book anywhere in. Backend does not yet gate on this,
  // so this is a UI hint stored on the day-row descriptions for now.
  const [bookingMode, setBookingMode] = useState<'window' | 'fixed'>('window');
  const [legs, setLegs] = useState<Leg[]>([]);
  const [days, setDays] = useState<DayForm[]>(
    // Mon-Fri enabled by default per Steve's mockup
    [1, 2, 3, 4, 5, 6, 7].map((n) => ({ ...DEFAULT_DAY, enabled: n <= 5 })),
  );
  const [clientMode, setClientMode] = useState<'all' | 'specific'>('all');
  const [clientIds, setClientIds] = useState<number[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  // Tier 1 advanced fields - schedule-level pickup + delivery + rating
  // extras that legacy /schedules exposes. Kept collapsed by default
  // because Steve's mockup keeps the modal simple; operators who need
  // these open Advanced.
  const [parentSpeedId, setParentSpeedId] = useState<number | null>(null);
  const [deliveryState, setDeliveryState] = useState<number | null>(null);
  const [pickupBoxDiscount, setPickupBoxDiscount] = useState<number | null>(null);
  const [dropOffLocationId, setDropOffLocationId] = useState<number | null>(null);
  const [applyPickupCutoff, setApplyPickupCutoff] = useState(false);
  const [pickupCutoff, setPickupCutoff] = useState<number | null>(null);
  // Tier 2 - Collection zone group + individual postcodes + coverage
  // polygons. Legacy /schedules has all three; parity requires them.
  const [pickupPostcodeGroupId, setPickupPostcodeGroupId] = useState<number | null>(null);
  const [postcodeIds, setPostcodeIds] = useState<number[]>([]);
  const [polygonIds, setPolygonIds] = useState<number[]>([]);

  // Coverage polygons - lazily fetched on modal open. Cached across
  // subsequent opens via React Query's default 5min stale time.
  const polygonsQuery = useQuery({
    queryKey: schedulesV2Keys.bulkPolygons(tenantId),
    queryFn: () => bulkPolygonService.list().then((r) => r.response),
    staleTime: 5 * 60_000,
    enabled: open,
  });
  // Perimeter spec 4.5: the picker lists Schedules polygons only. The query
  // stays unfiltered (cache shared with ScheduleDetailModal) and the ticked
  // ones are kept so a selection never vanishes from the list.
  const schedulePolygons = useMemo(
    () => polygonsForApp(polygonsQuery.data ?? [], 'SCHEDULES', polygonIds),
    [polygonsQuery.data, polygonIds]);

  const lookupsQuery = useQuery({
    queryKey: schedulesV2Keys.lookups(tenantId),
    queryFn: () => scheduleService.lookups().then((r) => r.response),
    staleTime: 5 * 60_000,
    enabled: open,
  });

  const createMut = useMutation({
    mutationFn: (body: ScheduleGroupUpsertBody) => schedulesV2Service.create(body),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: schedulesV2Keys.listAll(tenantId) });
      resetAndClose();
    },
    onError: (e: Error) => setError(e.message),
  });

  const resetAndClose = () => {
    setName('');
    setDescription('');
    setAutoBook(false);
    setIsActive(true);
    setDisplayName('');
    setDisplayDescription('');
    setBookingMode('window');
    setLegs([]);
    setDays([1, 2, 3, 4, 5, 6, 7].map((n) => ({ ...DEFAULT_DAY, enabled: n <= 5 })));
    setClientMode('all');
    setClientIds([]);
    setError(null);
    setAdvancedOpen(false);
    setParentSpeedId(null);
    setDeliveryState(null);
    setPickupBoxDiscount(null);
    setDropOffLocationId(null);
    setApplyPickupCutoff(false);
    setPickupCutoff(null);
    setPickupPostcodeGroupId(null);
    setPostcodeIds([]);
    setPolygonIds([]);
    onClose();
  };

  // Dirty = any field Create sends differs from the untouched form. The
  // first render holds the defaults (resetAndClose restores them), so it is
  // the baseline. Advanced being open is layout, not input.
  const snapshot = JSON.stringify({
    name, description, autoBook, isActive, displayName, displayDescription, bookingMode, legs, days,
    clientMode, clientIds, parentSpeedId, deliveryState, pickupBoxDiscount, dropOffLocationId,
    applyPickupCutoff, pickupCutoff, pickupPostcodeGroupId, postcodeIds, polygonIds,
  });
  const pristine = useRef(snapshot);
  const dirty = snapshot !== pristine.current;

  const togglePolygon = (id: number) =>
    setPolygonIds((prev) => prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id].sort((a, b) => a - b));

  const toggleDay = (i: number) => {
    // F11 Phase C: when the operator enables a day, seed cutoffDay to the
    // day's own dayOfWeek so the default is a same-day cutoff. Leaves an
    // existing pick untouched.
    setDays((prev) => prev.map((d, idx) =>
      idx === i
        ? {
            ...d,
            enabled: !d.enabled,
            cutoffDay: !d.enabled && d.cutoffDay == null ? i + 1 : d.cutoffDay,
          }
        : d));
  };
  const patchDay = (i: number, patch: Partial<DayForm>) => {
    setDays((prev) => prev.map((d, idx) => idx === i ? { ...d, ...patch } : d));
  };

  // Walk the leg chain to pull the flat fields the backend upsert
  // needs. Collection sets pickupDepotId + pickupRatingSpeed;
  // Delivery sets regionId + postcodeGroupId + speedId; Depot
  // sets storageState. Linehaul legs append to the linehauls array.
  const derived = useMemo(() => {
    let pickupDepotId: number | null = null;
    let pickupRatingSpeed: number | null = null;
    let pickupPostcodeGroupId: number | null = null;
    let pickupZones: number[] = [];
    let regionId = 0;
    let speedId: number | null = null;
    let postcodeGroupId: number | null = null;
    let storageState: number | null = null;
    const linehauls: Array<{
      name: string | null; active: boolean | null; amount: number | null;
      amountPercentage: number | null; fromDepotId: number | null;
      toDepotId: number | null; minutes: number | null; linehaulRunId: number | null;
      insertToBulk: boolean | null; applyDiscount: boolean | null;
      applyAddOnPercentage: boolean | null; weekDay: number[];
      departureAdvanceDays: number | null; fromClientAddress: boolean | null;
      dropOffLocationId: number | null; speedId: number | null;
      legOrder: number | null; chargePerConsignment: boolean;
    }> = [];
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
          name: leg.name,
          active: leg.active,
          amount: leg.amount,
          amountPercentage: leg.amountPercentage,
          fromDepotId: leg.fromDepotId,
          toDepotId: leg.toDepotId,
          minutes: leg.transitMinutes || null,
          linehaulRunId: leg.linehaulRunId,
          insertToBulk: leg.insertToBulk,
          applyDiscount: leg.applyDiscount,
          applyAddOnPercentage: leg.applyAddOnPercentage,
          // Per-leg override wins; falls back to the schedule's overall
          // day mask so a legacy operator experience still works.
          weekDay: leg.weekDay ?? days.map((d) => (d.enabled ? 1 : 0)),
          departureAdvanceDays: leg.dayOffset,
          fromClientAddress: leg.fromClientAddress,
          dropOffLocationId: leg.dropOffLocationId,
          speedId: leg.speedId,
          // Bug 1 (Steve 2026-09-25): persist the leg's position in the chain
          // so the booking SPs number and time legs in travel order instead of
          // falling back to tblBulkScheduleLinehaul.Id order.
          legOrder: linehauls.length + 1,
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
    //   depot  origin -> PickupDepotId from the Depot leg, BookPickup = 1
    //                    only when the chain actually has a Collection leg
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
    // ScheduleDetailModal cannot disagree about it.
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
  }, [legs, days]);

  const submit = () => {
    if (!name.trim()) { setError('Name is required.'); return; }
    if (!derived.regionId || derived.regionId <= 0) {
      setError('Add a Delivery leg with a region to set the destination.'); return;
    }
    const enabled = days.filter((d) => d.enabled);
    if (enabled.length === 0) { setError('Enable at least one operating day.'); return; }
    if (hasInactiveDepot(lookupsQuery.data?.depots ?? [], legDepotIds(legs))) { setError(INACTIVE_DEPOT_MESSAGE); return; }
    const pricingError = firstLinehaulPricingError(legs.filter((l): l is LinehaulLeg => l.type === 'linehaul'));
    if (pricingError) { setError(pricingError); return; }
    if (clientMode === 'specific' && clientIds.length === 0) {
      setError('Pick at least one client, or switch to "All clients".'); return;
    }
    setError(null);

    const body: ScheduleGroupUpsertBody = {
      scheduleId: null,   // create
      name: name.trim(),
      description: description.trim() || null,
      // F13: send NULL when the operator leaves the display fields
      // blank so the backend can distinguish "cleared" from "unset".
      displayName: displayName.trim() || null,
      displayDescription: displayDescription.trim() || null,
      // F21: header-level bookable flag.
      isActive: isActive,
      // Spec 6.1 rule 1. The Clients radio pair below already asked this
      // question and already sent the link rows, but the header was created
      // IsDefault = 1 regardless, so "Specific clients" produced a schedule
      // every client could book that also had link rows on it. That is the
      // stray-default shape Anisah hit on 20 Oct, and the create path was
      // making it on purpose.
      isDefault: clientMode === 'all',
      regionId: derived.regionId,
      pickupDepotId: derived.pickupDepotId,
      speedId: derived.speedId,
      parentSpeedId: parentSpeedId,
      autoBook: autoBook,
      // Derived from the chain, not a loose checkbox (spec 2.3).
      bookPickup: derived.bookPickup,
      originType: derived.originType,
      originRegionId: derived.originRegionId,
      pickupZones: derived.hasCollection
        ? derived.pickupZones.map((z) => ({ zone: z, active: true }))
        : null,
      applyPickupCutoff: applyPickupCutoff,
      pickupCutoff: applyPickupCutoff ? pickupCutoff : null,
      postcodeGroupId: derived.postcodeGroupId,
      // Owned by the Collection card when the chain has a collection leg;
      // otherwise the Advanced value stands (spec 3.2).
      pickupPostcodeGroupId: derived.hasCollection
        ? derived.pickupPostcodeGroupId
        : pickupPostcodeGroupId,
      pickupRatingSpeed: derived.pickupRatingSpeed,
      storageState: derived.storageState,
      deliveryState: deliveryState,
      pickupBoxDiscount: pickupBoxDiscount,
      dropOffLocationId: dropOffLocationId,
      // F11 Phase C (Steve 2026-09-24): absolute per-day cutoff pair
       // (cutoffDay + cutoffTime). Replaces the integer cutoffHours field.
       // Each enabled day carries its own pair; the backend derives a
       // legacy CutoffHours from the pair on write so downstream consumers
       // that still read the old column keep working.
      dayWindows: days.map((d, i) => ({
        id: null,
        dayOfWeek: i + 1,
        startTime: d.startTime,
        endTime: d.endTime,
        cutoffDay: d.cutoffDay,
        cutoffTime: d.cutoffTime,
        // The collection columns have no field on screen yet, so a new
        // schedule starts with none.
        pickupWindowEnd: null,
        pickupTimeMode: null,
      })).filter((_d, i) => days[i].enabled),
      // F7 (Steve 2026-09-20): send null when the operator did not
      // populate zones/linehauls, so the backend's null-guard preserves
      // any existing rows (moot on create since there are none, but
      // keeps the send-shape consistent with ScheduleDetailModal for
      // the backend contract).
      zones: derived.zones.length > 0
        ? derived.zones.map((z) => ({ zone: z, active: true }))
        : null,
      linehauls: derived.linehauls.length > 0 ? derived.linehauls : null,
      // "Specific" mode uses the id-based fallback: `clientCodes: null`
      // tells the backend to consult `clientIds`. "All" mode sends an
      // explicit empty `clientCodes: []` which reads as "no link rows"
      // and produces a default (all-clients) schedule.
      clientIds: clientMode === 'specific' ? clientIds : [],
      clientCodes: clientMode === 'specific' ? null : [],
      postcodeIds: [...postcodeIds],
      polygonIds: [...polygonIds],
    };
    createMut.mutate(body);
  };

  return (
    <DrawerShell
      opened={open}
      onClose={resetAndClose}
      panelKey="new-schedule"
      title="New Schedule"
      dirty={dirty}
      saving={createMut.isPending}
      loadingMessage="Creating schedule..."
      footer={(requestClose) => (
        <Group gap={8} align="stretch" justify="flex-end" wrap="nowrap">
          <Button variant="neutral" size="sm"
            type="button"
            onClick={requestClose}
          >
            Cancel
          </Button>
          <Button variant="primary" size="sm"
            type="button"
            onClick={submit}
            disabled={createMut.isPending}
          >
            Create schedule
          </Button>
        </Group>
      )}
    >
      {error && (
        <Box mb="sm" fz="xs" c="red" bd="1px solid var(--dd-outline-variant)" bdrs="sm" px="sm" py={8} className={classes.box1}>
          {error}
        </Box>
      )}

      <SimpleGrid cols={2} spacing={24}>
        <label className={classes.label1}>
          <Text component="span" fz="xs" tt="uppercase" className={classes.text1}>Name</Text>
          <TextInput mt={4} w="100%"
            type="text"
            autoFocus
            data-autofocus
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="AKL > CHCH Pre 10am Medical"
          />
        </label>
        <Stack gap={8} mt={24}>
          {/* F21: Active flag - independent of Book immediately. Active
              gates whether the schedule can be booked at all; Book
              immediately gates book-now vs stage-into-bulk. Defaults:
              active=true (bookable), autoBook=false (stages by default). */}
          <label className={classes.label2}>
            <Checkbox
              size="xs"
              checked={isActive}
              onChange={(e) => setIsActive(e.target.checked)}
              data-testid="new-schedule-is-active-checkbox"
            />
            <Text component="span" fz="sm">
              Active
              <Text component="span" ml={8} fz="xs" className={classes.text2}>
                schedule is bookable at all
              </Text>
            </Text>
          </label>
          <label className={classes.label2}>
            <Checkbox
              size="xs"
              checked={autoBook}
              onChange={(e) => setAutoBook(e.target.checked)}
            />
            <Text component="span" fz="sm">
              Book immediately
              <Text component="span" ml={8} fz="xs" className={classes.text2}>
                job creates now instead of staging into bulk
              </Text>
            </Text>
          </label>
        </Stack>

        <fieldset className={classes.el1}>
          <legend className={classes.el2}>Booking mode</legend>
          <label className={classes.label3}>
            <Radio
              size="xs"
              name="booking-mode"
              value="fixed"
              checked={bookingMode === 'fixed'}
              onChange={() => setBookingMode('fixed')}
            />
            <span>Fixed Time</span>
            <Text component="span" className={classes.text3}>single despatch time</Text>
          </label>
          <label className={classes.label3}>
            <Radio
              size="xs"
              name="booking-mode"
              value="window"
              checked={bookingMode === 'window'}
              onChange={() => setBookingMode('window')}
            />
            <span>Window</span>
            <Text component="span" className={classes.text3}>book anywhere in start/end range</Text>
          </label>
        </fieldset>

        <label className={classes.label4}>
          <Text component="span" fz="xs" tt="uppercase" className={classes.text1}>
            Description
            <Text component="span" ml={8} className={classes.text4}>
              ({description.length}/500)
            </Text>
          </Text>
          <Textarea mt={4} w="100%"
            value={description}
            maxLength={500}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="Book by 3 pm. Next business day service to Christchurch."
          />
        </label>

        {/* F13: client-facing display copy shown on the booking / job
            pages. Blank -> NULL on save (falls back to Name). */}
        <label className={classes.label1}>
          <Text component="span" fz="xs" tt="uppercase" className={classes.text1}>
            Display name
            <Text component="span" ml={8} className={classes.text4}>
              (client-facing; blank = use Name)
            </Text>
          </Text>
          <TextInput mt={4} w="100%"
            type="text"
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
            placeholder="Next Business Day"
            data-testid="new-schedule-display-name-input"
          />
        </label>
        <label className={classes.label1}>
          <Text component="span" fz="xs" tt="uppercase" className={classes.text1}>
            Display description
            <Text component="span" ml={8} className={classes.text4}>
              (client-facing subtitle)
            </Text>
          </Text>
          <TextInput mt={4} w="100%"
            type="text"
            value={displayDescription}
            onChange={(e) => setDisplayDescription(e.target.value)}
            placeholder="Order by 3pm, delivered next business day"
            data-testid="new-schedule-display-description-input"
          />
        </label>

        <Box className={classes.box2}>
          <Text component="span" fz="xs" tt="uppercase" className={classes.text1}>Delivery route</Text>
          <Box mt={4}>
            <ChainBuilderWithPicture
              scheduleName={name}
              legs={legs}
              onChange={setLegs}
              scheduleWeekDay={days.map((d) => (d.enabled ? 1 : 0))}
              lookups={{
                depots: lookupsQuery.data?.depots ?? [],
                speeds: lookupsQuery.data?.speeds ?? [],
                postcodeGroups: (lookupsQuery.data?.postcodeGroups ?? []).map((g) => ({ id: g.id, name: g.name, depotId: g.depotId ?? null })),
                storageStates: lookupsQuery.data?.storageStates ?? [],
                linehaulRuns: (lookupsQuery.data?.linehaulRuns ?? []).map((r) => ({
                  id: r.id, runName: r.runName, fromDepotId: r.fromDepotId, toDepotId: r.toDepotId, mode: r.mode,
                })),
                zoneNumbers: lookupsQuery.data?.zoneNumbers ?? [],
                zones: lookupsQuery.data?.zones ?? [],
                dropOffLocations: lookupsQuery.data?.dropOffLocations ?? [],
                pickupBoxDiscounts: lookupsQuery.data?.pickupBoxDiscounts ?? [],
              }}
              pickupBoxDiscount={pickupBoxDiscount}
              onPickupBoxDiscountChange={setPickupBoxDiscount}
              dropOffLocationId={dropOffLocationId}
              onDropOffLocationIdChange={setDropOffLocationId}
              senderAreaGroupId={pickupPostcodeGroupId}
              onSenderAreaGroupIdChange={setPickupPostcodeGroupId}
              pricing={{ clientIds: clientMode === 'specific' ? clientIds : [], scheduleId: null }}
            />
          </Box>
        </Box>

        <Box display="block" className={classes.box2}>
          <Text component="span" fz="xs" tt="uppercase" className={classes.text1}>Operating days + cut-off</Text>
          {/* F2 (Marcus, 16 Nov release): the same Copy Monday button as the
              detail modal's Operating days tab, plus Tick Mon to Fri. */}
          <Group gap={8} align="stretch" justify="flex-end" wrap="nowrap" mt={4}>
            <Button variant="neutral" size="sm"
              type="button"
              onClick={() => setDays(tickMonToFri)}
              disabled={days.slice(0, 5).every((d) => d.enabled)}
              title="Tick Monday to Friday. Saturday and Sunday are left as they are."
              data-testid="new-schedule-tick-mon-fri"
            >
              Tick Mon to Fri
            </Button>
            <Button variant="neutral" size="sm"
              type="button"
              onClick={() => setDays(copyMondayToOtherDays)}
              disabled={!days[0]?.enabled || !days.some((d, i) => i > 0 && d.enabled)}
              title={days[0]?.enabled
                ? 'Copy Monday\'s cut-off and delivery window onto the other ticked days. The cut-off day moves with each day.'
                : 'Tick Monday first'}
              data-testid="new-schedule-copy-monday"
            >
              Copy Monday to other days
            </Button>
          </Group>
          <SimpleGrid cols={7} spacing={8} mt={4}>
            {days.map((d, i) => (
              <div
                key={DAYS[i].n}
                data-testid={`new-schedule-day-${DAYS[i].n}`}
                className={`${classes.box3} ${
                  d.enabled ? classes.box4 : classes.box5
                }`}
              >
                <label className={classes.label5}>
                  <Checkbox
                    size="xs"
                    checked={d.enabled}
                    onChange={() => toggleDay(i)}
                  />
                  {DAYS[i].label}
                </label>
                {d.enabled && (
                  <Box mt={4} className={classes.box6}>
                    <Text component="span" display="block" tt="uppercase" mt={4} className={classes.text5}>Delivery window</Text>
                    <Text component="span" display="block" mt={4} className={classes.text5}>Start</Text>
                    <TextInput w="100%"
                      type="time"
                      value={d.startTime}
                      onChange={(e) => patchDay(i, { startTime: e.target.value })}
                      title="Delivery window start"
                    />
                    <Text component="span" display="block" mt={4} className={classes.text5}>End</Text>
                    <TextInput w="100%"
                      type="time"
                      value={d.endTime}
                      onChange={(e) => patchDay(i, { endTime: e.target.value })}
                      title="Delivery window end"
                    />
                    {/* F11 Phase C (2026-09-24): absolute cutoff pair.
                        Labelled + matched to the delivery window inputs so
                        operators know they're editing the cut-off day+time,
                        not a second window pair. */}
                    <Text component="span" display="block" tt="uppercase" mt={4} className={classes.text5}>Cut-off</Text>
                    <NativeSelect w="100%"
                      value={d.cutoffDay ?? ''}
                      onChange={(e) => patchDay(i, {
                        cutoffDay: e.target.value === '' ? null : Number(e.target.value),
                      })}
                      title="Cut-off day"
                    >
                      <option value="">- day -</option>
                      {DAYS.map((day) => (
                        <option key={day.n} value={day.n}>{day.label}</option>
                      ))}
                    </NativeSelect>
                    <TextInput w="100%"
                      type="time"
                      value={d.cutoffTime ?? ''}
                      onChange={(e) => patchDay(i, {
                        cutoffTime: e.target.value === '' ? null : e.target.value,
                      })}
                      title="Cut-off time"
                    />
                  </Box>
                )}
              </div>
            ))}
          </SimpleGrid>
        </Box>

        <Box display="block" className={classes.box2}>
          <Button className={classes.button1} variant="neutral" size="sm"
            type="button"
            onClick={() => setAdvancedOpen((v) => !v)}
          >
            <span>Advanced (schedule speed, cutoffs, delivery state, drop-off, collection group)</span>
            <span>{advancedOpen ? '−' : '+'}</span>
          </Button>
          {advancedOpen && (
            <SimpleGrid cols={2} spacing="sm" mt="sm" bd="1px solid var(--dd-outline-variant)" bdrs="sm" p="sm" className={classes.box5}>
              <label className={classes.label6}>
                Schedule speed (parent)
                <NativeSelect mt={4} w="100%"
                  value={parentSpeedId ?? ''}
                  onChange={(e) => setParentSpeedId(e.target.value ? Number(e.target.value) : null)}
                >
                  <option value="">- inherit -</option>
                  {(lookupsQuery.data?.speeds ?? []).map((s) => (
                    <option key={s.id} value={s.id}>{s.name}</option>
                  ))}
                </NativeSelect>
              </label>
              <label className={classes.label6}>
                Delivery state
                <NativeSelect mt={4} w="100%"
                  value={deliveryState ?? ''}
                  onChange={(e) => setDeliveryState(e.target.value ? Number(e.target.value) : null)}
                >
                  <option value="">- default -</option>
                  {(lookupsQuery.data?.deliveryStates ?? []).map((s) => (
                    <option key={s.id} value={s.id}>{s.label}</option>
                  ))}
                </NativeSelect>
              </label>
              {/* F22. Moved to the Collection card, same as the detail
                  modal. The trace stays so the field does not read as
                  deleted to anyone who has been setting it here. */}
              <Box display="block" fz="xs" data-testid="advanced-drop-off-moved">
                Drop-off location (schedule)
                <Text component="p" mt={4} className={classes.text2}>
                  Set on the Collection card.
                  {dropOffLocationId != null && (
                    <>
                      {' '}Currently{' '}
                      <Text component="span" className={classes.text6}>
                        {(lookupsQuery.data?.dropOffLocations ?? [])
                          .find((d) => d.id === dropOffLocationId)?.name
                          ?? `#${dropOffLocationId}`}
                      </Text>.
                    </>
                  )}
                </Text>
              </Box>
              {/* UC 1208 retest E4/E6: same rule as the detail modal. */}
              {advancedOwnsPickupGroup(legs) && (
                <label className={classes.label6}>
                  Collection zone group
                  <NativeSelect mt={4} w="100%"
                    value={pickupPostcodeGroupId ?? ''}
                    onChange={(e) => setPickupPostcodeGroupId(e.target.value ? Number(e.target.value) : null)}
                  >
                    <option value="">- default pickup group -</option>
                    {(lookupsQuery.data?.postcodeGroups ?? [])
                      .filter((g) => !derived.pickupDepotId || g.depotId === derived.pickupDepotId)
                      .map((g) => (
                        <option key={g.id} value={g.id}>{g.name}</option>
                      ))}
                  </NativeSelect>
                </label>
              )}
              <label className={classes.label7}>
                <Checkbox size="xs" checked={derived.bookPickup} disabled />
                Book collection job (derived: set by adding a Collection leg to the route)
              </label>
              <label className={classes.label8}>
                <Checkbox
                  size="xs"
                  checked={applyPickupCutoff}
                  onChange={(e) => setApplyPickupCutoff(e.target.checked)}
                />
                {/* N5: applied as minutes by the booking procs, not hours. */}
                Apply pickup cutoff (collection is set N minutes before the run start time)
              </label>
              {applyPickupCutoff && (
                <label className={classes.label6}>
                  Pickup cutoff (minutes before start time)
                  <TextInput mt={4} w="100%"
                    type="number"
                    min={0}
                    value={pickupCutoff ?? ''}
                    onChange={(e) => setPickupCutoff(e.target.value === '' ? null : Number(e.target.value))}
                    placeholder="e.g. 4"
                  />
                </label>
              )}
            </SimpleGrid>
          )}
        </Box>

        <Box display="block" className={classes.box2}>
          <Text component="span" fz="xs" tt="uppercase" className={classes.text1}>
            Individual postcodes
            <Text component="span" ml={8} className={classes.text4}>
              (on top of the delivery zone group)
            </Text>
          </Text>
          <Box mt={4}>
            <PostcodeLookupInput
              selected={postcodeIds}
              onChange={setPostcodeIds}
              enabled={open}
            />
          </Box>
        </Box>

        <Box display="block" className={classes.box2}>
          <Text component="span" fz="xs" tt="uppercase" className={classes.text1}>
            Coverage polygons
            <Text component="span" ml={8} className={classes.text4}>
              (bind polygons drawn in Polygon Builder; click the map or the list)
            </Text>
          </Text>
          <SimpleGrid cols={1} spacing="sm" mt={4} className={classes.simplegrid1}>
            <div>
              {polygonsQuery.isLoading && (
                <Box p="sm" fz="xs" fs="italic" bd="1px solid var(--dd-outline-variant)" bdrs="sm" className={classes.box7}>
                  Loading polygons...
                </Box>
              )}
              {polygonsQuery.isError && !polygonsQuery.isLoading && (
                <Box p="sm" fz="xs" c="red" bd="1px solid var(--dd-outline-variant)" bdrs="sm" className={classes.box8}>
                  Couldn’t load polygons: {(polygonsQuery.error as Error).message}
                </Box>
              )}
              {!polygonsQuery.isLoading && !polygonsQuery.isError && (
                <ScheduleCoverageMap
                  polygons={schedulePolygons}
                  selectedIds={polygonIds}
                  onToggle={togglePolygon}
                  boundPostcodes={postcodeIds}
                  activeZones={derived.zones}
                  // MUST be a depot id (not a region id). Same fix as
                  // ScheduleDetailModal - see audit CRITICAL #5 in the
                  // 2026-09-17 review.
                  destinationDepotId={derived.pickupDepotId ?? null}
                  isUsTenant={auth.isUsTenant}
                  googleMapsKey={auth.googleMapsKey}
                />
              )}
            </div>
            <Box bd="1px solid var(--dd-outline-variant)" bdrs="sm" className={classes.box9}>
              {polygonsQuery.data && schedulePolygons.length === 0 && (
                <Box p="sm" fz="xs" fs="italic" className={classes.text2}>
                  No polygons available to Schedules. Draw one, or tick Schedules on one, in Polygon Builder.
                </Box>
              )}
              {polygonsQuery.data && schedulePolygons.map((p) => {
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
                      onChange={() => togglePolygon(p.polygonId)}
                    />
                    <Text component="span" fz="xs" fw={500} flex={1}>{p.name}</Text>
                    <Text component="span" className={classes.text3}>
                      {p.attachedRouteCount} route{p.attachedRouteCount === 1 ? '' : 's'}
                    </Text>
                  </label>
                );
              })}
            </Box>
          </SimpleGrid>
        </Box>

        <Box display="block" className={classes.box2}>
          <Text component="span" fz="xs" tt="uppercase" className={classes.text1}>Clients</Text>
          <Box mt={4} className={classes.box10}>
            <label className={classes.label11}>
              <Radio
                size="xs"
                checked={clientMode === 'all'}
                onChange={() => setClientMode('all')}
              />
              All clients
            </label>
            <label className={classes.label11}>
              <Radio
                size="xs"
                checked={clientMode === 'specific'}
                onChange={() => setClientMode('specific')}
              />
              Specific clients
            </label>
            {clientMode === 'specific' && (
              <Box pl={24}>
                <ClientMultiPicker
                  selected={clientIds}
                  onChange={setClientIds}
                  placeholder="Pick clients..."
                  triggerWidth="w-full"
                  includeInactive
                />
              </Box>
            )}
          </Box>
        </Box>
      </SimpleGrid>

      <Text component="p" mt="md" fz="xs" fs="italic" className={classes.text2}>
        Save picks up the first Collection leg's pickup depot, every Linehaul
        leg (with its per-leg speed override + amount + % of delivery zone
        rate + charging flags), and the Delivery leg's region + speed + zone group + zones.
      </Text>
    </DrawerShell>
  );
}
