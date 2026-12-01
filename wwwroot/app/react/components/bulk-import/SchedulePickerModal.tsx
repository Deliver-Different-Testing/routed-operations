import { useEffect, useMemo } from 'react';
import { Modal } from '../common/Modal';
import { Button } from '../common/Button';
import { useAuth } from '../../context/AuthContext';
import { addDaysYmd, tenantNowWallClock, tenantTodayYmd } from '../../lib/tenantDate';
import { parseBookDate, parseBookTime } from './bookDateParse';
import { formatCutoff, isPastCutoff, latestCutoff } from './scheduleCutoff';
import type { ScheduleDto } from '../../services/clientsService';
import type { BulkTruckDefaults } from '../../services/bulkImportService';
import {
  fromFileSummary,
  includedDepotBuckets,
  nextPendingDepotIndex,
  truckInPlay,
  type WizardAction,
  type WizardState,
} from './wizardState';

interface Props {
  open: boolean;
  state: WizardState;
  dispatch: (action: WizardAction) => void;
  onBack: () => void;
  onNext: () => void;
  onCancel: () => void;
  /** True while the wizard is firing /import for the current bucket. */
  importing?: boolean;
  /** True while the wizard is fetching truck prices for the next step. */
  checkingPrices?: boolean;
}

/**
 * SchedulePickerModal - Step 6. Book date, service (speed), schedule
 * (routed only) and book time. Shared between Routed and On-Demand paths;
 * conditional rendering branches on state.importType.
 *
 * Mirrors BulkImportHyper's Step 6 (`components/home/homeView.html:512-631`
 * with the loadSchedules / onSpeedChanged handlers at
 * `homeControl.js:534-892`). Client settings (speeds + schedules) are
 * cached on wizard state from MapColumnsModal - no re-fetch here.
 */
export function SchedulePickerModal({
  open,
  state,
  dispatch,
  onBack,
  onNext,
  onCancel,
  importing = false,
  checkingPrices = false,
}: Props) {
  const auth = useAuth();
  const isUs = auth.isUsTenant || state.client?.isUsTenant || false;
  const isRouted = state.importType === 'routed';
  const isOnDemand = state.importType === 'onDemand';

  const settings = state.clientSettings;
  const allSpeeds = settings?.speeds ?? [];
  const schedules = settings?.schedules ?? [];
  // The server only sends the schedules this client can book (linked to it
  // in Schedules NEW, or a default). None at all is a setup gap, not "no
  // schedules today": say so instead of an empty dropdown. The server no
  // longer falls back to every schedule (card
  // bulk-import-schedule-client-links, 2026-12-01).
  const clientHasNoSchedules = isRouted && settings != null && schedules.length === 0;

  // Per-depot iteration - use the current bucket to filter schedules by
  // depotId AND surface the bucket name in the modal title (matches
  // BulkImportHyper homeView.html:514 `<h3>{{import.depot.name}}</h3>`).
  // Only real buckets (depotId > 0) that the operator ticked participate.
  const includedDepots = useMemo(
    () => includedDepotBuckets(state),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [state.depots, state.selectedRegions]
  );
  // Prefer the cursor position; fall back to the first ticked bucket that
  // has not been imported yet, so a stale cursor can never point the picker
  // at a completed depot.
  const currentDepot =
    includedDepots[state.currentDepotIndex]
    ?? includedDepots[nextPendingDepotIndex(state, 0)]
    ?? null;
  const depotCountLabel =
    includedDepots.length > 1
      ? ` (${state.currentDepotIndex + 1} of ${includedDepots.length})`
      : '';

  // Compute dayOfWeek from bookDate in the same way BulkImportHyper does:
  // JS Date.getDay() returns 0..6 (Sun=0). Legacy maps Sunday to 7 so the
  // schedule table (Mon=1..Sun=7) matches. Uses local time (input type=date
  // parses YYYY-MM-DD as midnight local, which is what the operator picked).
  const dayOfWeek = useMemo(() => {
    if (!state.bookDate) return null;
    const [y, m, d] = state.bookDate.split('-').map(Number);
    if (!y || !m || !d) return null;
    const dow = new Date(y, m - 1, d).getDay();
    return dow === 0 ? 7 : dow;
  }, [state.bookDate]);

  // Book date as a plain Date, and tenant "now". Both are wall-clock values
  // compared against each other only; see scheduleCutoff.ts for why the
  // tenant clock rather than the operator's.
  const bookDateOnly = useMemo(() => {
    const [y, m, d] = (state.bookDate || '').split('-').map(Number);
    return y && m && d ? new Date(y, m - 1, d) : null;
  }, [state.bookDate]);

  const tenantNow = useMemo(
    () => tenantNowWallClock({ isUsTenant: isUs, timeZone: auth.timeZone }),
    // Re-read the clock whenever the operator moves the date or the depot
    // cursor, so a modal left open does not keep judging against a stale now.
    [isUs, auth.timeZone, state.bookDate, currentDepot]
  );

  // Every schedule for this depot + weekday, split by whether booking has
  // already closed. Both the Service and Schedule pickers are built from
  // `open` only: the server refuses a closed one with "Schedule cutoff
  // exceeded.", so offering it just walks the operator into a failure.
  // `closed` is kept to explain the absence rather than silently shrink the
  // lists.
  const { openSchedules, closedSchedules } = useMemo(() => {
    const empty = { openSchedules: [] as ScheduleDto[], closedSchedules: [] as ScheduleDto[] };
    if (!isRouted || dayOfWeek == null) return empty;
    const forDepotDay = schedules.filter(
      (s) => (currentDepot ? s.depotId === currentDepot.depotId : true) && s.dayOfWeek === dayOfWeek
    );
    const open: ScheduleDto[] = [];
    const closed: ScheduleDto[] = [];
    for (const s of forDepotDay) {
      (isPastCutoff(s, bookDateOnly, tenantNow) ? closed : open).push(s);
    }
    return { openSchedules: open, closedSchedules: closed };
  }, [isRouted, currentDepot, dayOfWeek, schedules, bookDateOnly, tenantNow]);

  // Tell the operator what the cutoff removed. Without this a service they
  // booked yesterday just vanishes from the dropdown with no explanation.
  const cutoffNotice = useMemo(() => {
    if (!isRouted || closedSchedules.length === 0) return null;
    const missed = latestCutoff(closedSchedules, bookDateOnly);
    if (missed == null) return null;
    const when = formatCutoff(missed, isUs);
    const where = currentDepot?.depotName ?? 'this depot';
    if (openSchedules.length === 0) {
      return {
        blocking: true,
        text: `Booking for ${where} on this date closed at ${when}. Choose a later book date.`,
      };
    }
    const n = closedSchedules.length;
    return {
      blocking: false,
      text: `${n} service${n === 1 ? '' : 's'} for this date closed at ${when} and ${n === 1 ? 'is' : 'are'} not listed.`,
    };
  }, [isRouted, closedSchedules, openSchedules, bookDateOnly, isUs, currentDepot]);

  // Service list. Legacy `onJobTypeChanged()` at homeControl.js:559-598 does
  // NOT filter `client.speeds`. It walks the schedules matching the current
  // (depot, dayOfWeek) and PUSHES each schedule's speed onto a dedup set.
  // The set is what the operator sees in the Service dropdown - so system
  // schedules (ClientId IS NULL, e.g. "Sunday 12-6pm AKL" pointing at
  // SpeedId=95 "Home Delivery") surface even when 95 is NOT in the client's
  // TblClientAvailableSpeeds. Filtering client.speeds discards them and the
  // operator ends up seeing a fake "full list" they cannot actually book.
  //
  // On-demand doesn't use schedules, so it falls back to the full speed list.
  // For routed, do NOT fall back to allSpeeds when currentDepot or dayOfWeek
  // aren't yet resolved. The client's full 70-ish speed catalogue is NOT the
  // list the operator can actually book - only the subset with a matching
  // (depot, dayOfWeek) schedule works. Showing the full list mid-race lets
  // the operator pick a service that will then fail with "No schedules for
  // this date + service." at the next step. Matches legacy where the Service
  // dropdown for routed only ever surfaced schedule-backed speeds.
  const speeds = useMemo(() => {
    if (isOnDemand) return allSpeeds;
    if (!currentDepot || dayOfWeek == null) return [];
    // US "Valid ZIP - Rate By Distance" bucket (depotId === -1) has no real
    // schedule rows tied to it because those jobs price by distance rather
    // than by a fixed run. Fall back to the full client speed list so the
    // operator can still pick a service to rate the batch. Matches legacy
    // where the coverage-only Step 6 offered `client.speeds` unfiltered.
    if (currentDepot.depotId === -1) return allSpeeds;
    const byId = new Map<number, { id: number; name: string }>();
    // Only schedules still open for booking. A service whose every schedule
    // is past its cutoff is not bookable today, so listing it would hand the
    // operator a choice the server will reject (cutoffNotice says why).
    for (const s of openSchedules) {
      if (s.speed?.id == null) continue;
      if (byId.has(s.speed.id)) continue;
      // Prefer the schedule's speed name; fall back to allSpeeds if the
      // schedule row didn't carry a name (defensive - backend backfills it).
      const fromAll = allSpeeds.find((a) => a.id === s.speed!.id);
      byId.set(s.speed.id, {
        id: s.speed.id,
        name: s.speed.name || fromAll?.name || `Speed ${s.speed.id}`,
      });
    }
    const list = Array.from(byId.values()).sort((a, b) => a.name.localeCompare(b.name));
    // Zero matches means the depot has NO schedules for this day-of-week.
    // Show nothing so the operator picks a different day rather than picking
    // a service that will yield "No schedules for this date + service."
    return list;
  }, [isOnDemand, currentDepot, dayOfWeek, openSchedules, allSpeeds]);

  // Filtered schedule list for Routed. Depot iteration hasn't landed yet
  // (see spec Section 3 post-MVP), so when the wizard doesn't have a
  // specific depot id we fall back to filtering by dayOfWeek + speedId
  // across all depots. If a real depot has been captured on wizard state
  // in the future, plumb it in here as an additional filter.
  //
  // Also filter out schedules whose cutoff has already passed for the
  // chosen BookDate. The server-side check at BulkImportJobFactory.cs
  // rejects with "Schedule cutoff exceeded", so a schedule that would be
  // rejected must not be offered at all. Cutoff = startTime - cutoffHours.
  //
  // This used to apply the cutoff only when BookDate was today ("future
  // dates always available"), which is wrong as soon as cutoffHours is big
  // enough to reach back past midnight: a 12:00 schedule with
  // cutoffHours 22 closes at 14:00 the PREVIOUS day, so booking it for
  // tomorrow was offered all day today and then refused by the server.
  // Found on Urgent staging 2026-10-29 with "Hawkes Bay Afternoons (Parcel
  // Only)" (schedule 4333), six minutes after its cutoff. The server has no
  // same-day shortcut, so neither can this.
  const filteredSchedules = useMemo<ScheduleDto[]>(() => {
    if (!isRouted) return [];
    if (dayOfWeek == null || state.speedId === 0) return [];
    // openSchedules has already applied depot, weekday and booking cutoff.
    return openSchedules
      .filter((s) => s.speed?.id === state.speedId)
      .sort((a, b) => (a.startTime || '').localeCompare(b.startTime || ''));
  }, [isRouted, dayOfWeek, state.speedId, openSchedules]);

  // Per-depot picks (speed, schedule, book time) are cleared by the reducer
  // in the same update that moves the cursor (SET_CURRENT_DEPOT /
  // START_PENDING_DEPOT), mirroring legacy resetDepotOptions at
  // homeControl.js:488-531. Doing it there rather than in an effect here
  // means the auto-select effects below never see the new depot paired
  // with the previous depot's service.

  // Auto-select the single speed when only one is available, but only for
  // the first depot of the batch. Once a depot has been imported, later
  // depots open on "Select a service..." so the operator confirms the
  // service for each depot (tester feedback 2026-09-22, Christchurch).
  // Also clears a stale speedId when it's no longer in the filtered list
  // (e.g. operator changed the book date and the previously-picked service
  // no longer runs on the new day-of-week for this depot).
  const autoPickSpeed = state.completedDepotIds.size === 0;
  useEffect(() => {
    if (!open) return;
    if (state.speedId !== 0) {
      const stillValid = speeds.some((s) => s.id === state.speedId);
      if (!stillValid && speeds.length > 0) {
        // Not in the filtered list anymore. If exactly one option remains,
        // pick it; otherwise reset so the operator picks explicitly.
        if (speeds.length === 1 && autoPickSpeed) {
          dispatch({ type: 'SET_SPEED_ID', speedId: speeds[0].id });
        } else {
          dispatch({ type: 'SET_SPEED_ID', speedId: 0 });
          dispatch({ type: 'SET_SCHEDULE_ID', scheduleId: null });
        }
      }
      return;
    }
    if (speeds.length === 1 && autoPickSpeed) {
      dispatch({ type: 'SET_SPEED_ID', speedId: speeds[0].id });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, speeds.length, speeds.map((s) => s.id).join(',')]);

  // Auto-select the single filtered schedule and stamp its start time onto
  // bookTime. Mirrors homeControl.js:754-771 (routed only).
  useEffect(() => {
    if (!open || !isRouted) return;
    if (filteredSchedules.length === 1) {
      const only = filteredSchedules[0];
      if (state.scheduleId !== only.id) {
        dispatch({ type: 'SET_SCHEDULE_ID', scheduleId: only.id });
      }
    } else if (state.scheduleId != null) {
      // Selected schedule no longer in the filtered list (e.g. book date
      // or speed changed). Clear it.
      const stillValid = filteredSchedules.some((s) => s.id === state.scheduleId);
      if (!stillValid) dispatch({ type: 'SET_SCHEDULE_ID', scheduleId: null });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, isRouted, filteredSchedules.map((s) => s.id).join(',')]);

  // For routed, derive bookTime from the picked schedule's startTime.
  useEffect(() => {
    if (!open || !isRouted) return;
    if (state.scheduleId == null) return;
    const s = filteredSchedules.find((x) => x.id === state.scheduleId);
    if (!s || !s.startTime) return;
    // startTime is a HH:mm:ss (or HH:mm) TimeSpan string. Take the first
    // five chars for the input[type=time] which wants HH:mm.
    const hhmm = s.startTime.slice(0, 5);
    if (state.bookTime !== hhmm) {
      dispatch({ type: 'SET_BOOK_TIME', time: hhmm });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, isRouted, state.scheduleId, filteredSchedules.length]);

  // For on-demand, default bookTime to the next 15-min slot on modal open
  // when the field is empty. Matches homeControl.js:setDefaultTime (849-860).
  useEffect(() => {
    if (!open || !isOnDemand) return;
    if (state.bookTime) return;
    // Tenant wall clock, not the operator's machine (UC #881).
    const now = tenantNowWallClock({ isUsTenant: isUs, timeZone: auth.timeZone });
    const minutes = Math.ceil(now.getMinutes() / 15) * 15;
    now.setMinutes(minutes);
    now.setSeconds(0);
    const hh = String(now.getHours()).padStart(2, '0');
    const mm = String(now.getMinutes()).padStart(2, '0');
    dispatch({ type: 'SET_BOOK_TIME', time: `${hh}:${mm}` });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, isOnDemand]);

  // Book date guards: >= tenant today, <= tenant today + 30. The tenant's
  // calendar day, not the browser's (UC #881), so the range matches the
  // server's own past-date and 30-day checks.
  const { minDate, maxDate } = useMemo(() => {
    const today = tenantTodayYmd({ isUsTenant: isUs, timeZone: auth.timeZone });
    return { minDate: today, maxDate: addDaysYmd(today, 30) };
  }, [isUs, auth.timeZone]);

// P1-9 pre-populate bookDate + bookTime from the first mapped row in
  // the current depot bucket (on-demand only). Legacy sortByDepot at
  // homeControl.js:3030-3053 does the same when it builds each depot.
  // Runs once per (depot + open) transition so the operator can override.
  useEffect(() => {
    if (!open || !isOnDemand || !currentDepot || !state.parsed) return;
    if (state.bookDate !== '' && state.bookTime !== '') return;
    const dateCol = state.mapping.bookDate;
    const timeCol = state.mapping.bookTime;
    if (!dateCol && !timeCol) return;
    for (const idx of currentDepot.jobIndexes) {
      const row = state.parsed.rows[idx];
      if (!row) continue;
      if (dateCol && state.bookDate === '') {
        const rawDate = String(row[dateCol] ?? '').trim();
        if (rawDate) {
          // Tenant-ordered read (NZ dd/MM, US MM/dd); see bookDateParse.ts.
          const iso = parseBookDate(rawDate, isUs);
          if (iso) dispatch({ type: 'SET_BOOK_DATE', date: iso });
        }
      }
      if (timeCol && state.bookTime === '') {
        const rawTime = String(row[timeCol] ?? '').trim();
        const hhmm = parseBookTime(rawTime);
        if (hhmm) dispatch({ type: 'SET_BOOK_TIME', time: hhmm });
      }
      if (state.bookDate !== '' && state.bookTime !== '') break;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, isOnDemand, currentDepot?.depotId]);

  // Hide "Nationwide Doc" when the current depot name contains "auckland"
  // (matches homeControl.js:isDepotAuckland at 959-962). Case-insensitive
  // substring.
  const hideNationwideDoc = !!currentDepot
    && currentDepot.depotName.toLowerCase().includes('auckland');

  // US coverage-only bucket rate-by-distance: no schedule row exists, so
  // don't block Next on scheduleId. The wizard's afterSchedulePicker will
  // route this bucket through the RateByDistanceModal acknowledgement.
  const isCoverageOnly = currentDepot?.depotId === -1;
  // UC #881. What this depot's rows bring per row. A control is only required
  // when some row leaves it blank; otherwise it is just the fallback.
  const fromFile = useMemo(
    () => fromFileSummary(state, isUs, currentDepot?.jobIndexes),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [state.parsed, state.mapping, state.importType, isUs, currentDepot]
  );
  const everyRowHas = (f: { mapped: boolean; anyBlank: boolean }) => isOnDemand && f.mapped && !f.anyBlank;
  const nextDisabled = useMemo(() => {
    if (!state.bookDate && !everyRowHas(fromFile.bookDate)) return true;
    if (state.speedId === 0 && !everyRowHas(fromFile.speed)) return true;
    if (isRouted && !isCoverageOnly && state.scheduleId == null) return true;
    if ((isOnDemand || isCoverageOnly) && !state.bookTime && !everyRowHas(fromFile.bookTime)) return true;
    return false;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.bookDate, state.speedId, state.scheduleId, state.bookTime, isRouted, isOnDemand, isCoverageOnly, fromFile]);
  // UC #881 F1. A default no row will use is disabled and shows no value, so
  // the operator is never shown a date (tomorrow) that nothing books on.
  const dateFromFile = everyRowHas(fromFile.bookDate);
  const timeFromFile = everyRowHas(fromFile.bookTime);
  const speedFromFile = everyRowHas(fromFile.speed);
  const dateCount = fromFile.bookDate.dates;
  const bookDateLabel = isOnDemand && fromFile.bookDate.mapped
    ? `Book Date: from file (${dateCount} date${dateCount === 1 ? '' : 's'})`
    : 'Book Date';
  const bookTimeLabel = isOnDemand && fromFile.bookTime.mapped ? 'Book Time: from file' : 'Book Time';
  const speedNames = fromFile.speed.names;
  const speedNameList = speedNames.length > 3
    ? `${speedNames.slice(0, 3).join(', ')} +${speedNames.length - 3} more`
    : speedNames.join(', ');
  const speedLabel = isOnDemand && fromFile.speed.mapped
    ? `Speed: from file (${speedNameList})`
    : 'Speed';

  // P2-7 silent rewind: on-demand bookTime that lands in the past gets
  // bumped to now+15min. Legacy homeControl.js:3273-3289 does the same
  // without complaining to the operator. Only applies when bookDate === today.
  const truckDefaults = state.options.truckDefaults;
  const setTruckDefaults = (patch: BulkTruckDefaults) =>
    dispatch({ type: 'SET_OPTIONS', options: { truckDefaults: { ...truckDefaults, ...patch } } });

  const handleNext = () => {
    // Not when every row brings its own date or time: the default is unused.
    if (isOnDemand && state.bookDate && state.bookTime && !dateFromFile && !timeFromFile) {
      const [y, m, d] = state.bookDate.split('-').map(Number);
      const [hh, mm] = state.bookTime.split(':').map(Number);
      const picked = new Date(y, m - 1, d, hh, mm);
      // Both sides are tenant wall clock (see tenantNowWallClock).
      const now = tenantNowWallClock({ isUsTenant: isUs, timeZone: auth.timeZone });
      const sameDay =
        picked.getFullYear() === now.getFullYear()
        && picked.getMonth() === now.getMonth()
        && picked.getDate() === now.getDate();
      if (sameDay && picked.getTime() < now.getTime()) {
        const bumped = new Date(now.getTime() + 15 * 60 * 1000);
        // Round to next 15-min slot for consistency with setDefaultTime.
        const rounded = new Date(bumped);
        const roundedMin = Math.ceil(bumped.getMinutes() / 15) * 15;
        rounded.setMinutes(roundedMin);
        rounded.setSeconds(0);
        const h = String(rounded.getHours()).padStart(2, '0');
        const mi = String(rounded.getMinutes()).padStart(2, '0');
        dispatch({ type: 'SET_BOOK_TIME', time: `${h}:${mi}` });
      }
    }
    onNext();
  };

  return (
    <Modal
      open={open}
      onClose={onCancel}
      title={
        currentDepot
          ? `${currentDepot.depotName}${depotCountLabel}`
          : `Book Date, Speed & Schedule${depotCountLabel}`
      }
      size="xl"
      loading={importing || checkingPrices}
      loadingMessage={checkingPrices ? 'Checking truck prices...' : 'Importing jobs for this depot...'}
      footer={
        <div className="flex justify-between items-center">
          <Button variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
          <div className="flex gap-2">
            <Button variant="neutral" onClick={onBack}>
              Back
            </Button>
            <Button variant="primary" onClick={handleNext} disabled={nextDisabled}>
              Next
            </Button>
          </div>
        </div>
      }
    >
      <div className="space-y-4">
        <div className="text-xs text-text-secondary">
          Import Type:{' '}
          <span className="font-semibold text-text-primary">
            {isRouted ? (isUs ? 'Routed' : 'Scheduled') : 'On-Demand'}
          </span>
        </div>

        <div>
          <label className="block text-xs font-medium text-text-secondary mb-1" htmlFor="sp-book-date">
            {bookDateLabel}
          </label>
          <input
            id="sp-book-date"
            type="date"
            value={dateFromFile ? '' : state.bookDate}
            min={minDate}
            max={maxDate}
            disabled={dateFromFile}
            onChange={(e) => dispatch({ type: 'SET_BOOK_DATE', date: e.target.value })}
            className="w-full text-sm border border-border rounded px-2 py-1.5 disabled:bg-surface-cream disabled:text-text-muted"
          />
        </div>

        <div>
          <label className="block text-xs font-medium text-text-secondary mb-1" htmlFor="sp-speed">
            {speedLabel}
          </label>
          <select
            id="sp-speed"
            value={speedFromFile || state.speedId === 0 ? '' : String(state.speedId)}
            onChange={(e) => {
              const v = e.target.value;
              dispatch({ type: 'SET_SPEED_ID', speedId: v ? Number(v) : 0 });
              // Clear schedule when speed changes so the auto-select effect
              // can pick a fresh one from the new filtered list.
              dispatch({ type: 'SET_SCHEDULE_ID', scheduleId: null });
            }}
            className="w-full text-sm border border-border rounded px-2 py-1.5 bg-surface-white disabled:bg-surface-cream disabled:text-text-muted"
            disabled={speedFromFile || (isRouted && speeds.length === 0)}
          >
            <option value="">
              {speedFromFile
                ? 'From file'
                : isRouted && speeds.length === 0
                ? clientHasNoSchedules
                  ? 'No schedules for this client.'
                  : cutoffNotice?.blocking
                  ? 'Booking has closed for this date.'
                  : 'No speeds for this date + depot.'
                : 'Select a speed...'}
            </option>
            {speeds.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
          {/* The server's reason for refusing the last import, kept on
              screen. The toast that used to carry this alone is gone in four
              seconds, which is not enough to read a list of clashing job
              numbers, let alone act on it. */}
          {state.importError && (
            <p
              data-testid="sp-import-error"
              role="alert"
              className="mt-2 text-xs text-error border border-error/40 bg-error/[0.06] rounded px-2 py-1.5"
            >
              Import failed: {state.importError}
            </p>
          )}
          {state.truckPreviewError && (
            <p
              data-testid="sp-truck-preview-error"
              role="alert"
              className="mt-2 text-xs text-error border border-error/40 bg-error/[0.06] rounded px-2 py-1.5"
            >
              Could not check truck prices, so nothing was imported: {state.truckPreviewError}
            </p>
          )}
          {/* Name the reason a service is missing. A silently shorter
              dropdown is the thing that sent the operator into the server's
              "Schedule cutoff exceeded." rejection in the first place. */}
          {clientHasNoSchedules && !isCoverageOnly && (
            <p
              data-testid="sp-no-client-schedules"
              role="alert"
              className="mt-1 text-xs text-danger"
            >
              {state.client?.name ?? 'This client'} has no schedules. Link the client to a
              schedule in Schedules NEW, ask an admin to make one a default, or import
              these jobs as On-Demand.
            </p>
          )}
          {cutoffNotice && !clientHasNoSchedules && (
            <p
              data-testid="sp-cutoff-notice"
              className={`mt-1 text-xs ${
                cutoffNotice.blocking ? 'text-danger' : 'text-text-secondary'
              }`}
            >
              {cutoffNotice.text}
            </p>
          )}
        </div>

        {isRouted && !isCoverageOnly && (
          <div>
            <label className="block text-xs font-medium text-text-secondary mb-1" htmlFor="sp-schedule">
              Schedule
            </label>
            <select
              id="sp-schedule"
              value={state.scheduleId == null ? '' : String(state.scheduleId)}
              onChange={(e) => {
                const v = e.target.value;
                dispatch({ type: 'SET_SCHEDULE_ID', scheduleId: v ? Number(v) : null });
              }}
              className="w-full text-sm border border-border rounded px-2 py-1.5 bg-surface-white"
              disabled={state.speedId === 0 || filteredSchedules.length === 0}
            >
              <option value="">
                {state.speedId === 0
                  ? 'Pick a speed first...'
                  : filteredSchedules.length === 0
                    ? 'No schedules for this date + speed.'
                    : 'Select a schedule...'}
              </option>
              {filteredSchedules.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name ?? `Schedule ${s.id}`}
                </option>
              ))}
            </select>
          </div>
        )}

        <div>
          <label className="block text-xs font-medium text-text-secondary mb-1" htmlFor="sp-book-time">
            {bookTimeLabel}
          </label>
          <input
            id="sp-book-time"
            type="time"
            value={timeFromFile ? '' : state.bookTime}
            onChange={(e) => dispatch({ type: 'SET_BOOK_TIME', time: e.target.value })}
            readOnly={isRouted && !isCoverageOnly}
            disabled={timeFromFile}
            className={`w-full text-sm border border-border rounded px-2 py-1.5 disabled:bg-surface-cream disabled:text-text-muted ${
              isRouted && !isCoverageOnly ? 'bg-surface-cream text-text-muted' : ''
            }`}
          />
          {isRouted && !isCoverageOnly && (
            <p className="text-[11px] text-text-muted mt-1">
              Derived from the selected schedule's start time.
            </p>
          )}
          {isCoverageOnly && (
            <p className="text-[11px] text-text-muted mt-1">
              Rate-by-Distance bucket: pick the time you want this batch booked for.
            </p>
          )}
        </div>

        {truckInPlay(state, isUs) && (
          <div className="border border-border rounded p-3 space-y-2 bg-surface-cream" data-testid="truck-defaults">
            <div className="text-xs font-medium text-text-secondary">
              Truck job defaults (used when a row leaves the column empty)
            </div>
            <select
              aria-label="Default pallet type"
              value={truckDefaults.palletType ?? ''}
              onChange={(e) => setTruckDefaults({ palletType: e.target.value || null })}
              className="w-full text-xs border border-border rounded px-2 py-1.5 bg-surface-white"
            >
              <option value="">Pallet type... (Optional)</option>
              {settings?.stockSizes?.map((s) => (
                <option key={s.id} value={s.name}>
                  {s.name}
                </option>
              ))}
            </select>
            {([
              ['tailLiftPickup', 'Tail lift at pickup'],
              ['tailLiftDropoff', 'Tail lift at delivery'],
              ['residential', 'Residential delivery'],
              ['dangerousGoods', 'Dangerous goods'],
              ['dgDocument', 'DG documentation supplied'],
            ] as const).map(([key, label]) => (
              <label key={key} className="flex items-center gap-2 text-xs">
                <input
                  type="checkbox"
                  checked={!!truckDefaults[key]}
                  onChange={(e) => setTruckDefaults({ [key]: e.target.checked })}
                />
                {label}
              </label>
            ))}
            <label className="flex items-center gap-2 text-xs">
              DG class
              <input
                type="number"
                min={1}
                max={9}
                aria-label="Default DG class"
                value={truckDefaults.dgClass ?? ''}
                onChange={(e) => setTruckDefaults({ dgClass: e.target.value ? Number(e.target.value) : null })}
                className="w-16 text-xs border border-border rounded px-2 py-1 bg-surface-white"
              />
            </label>
          </div>
        )}

        {!isUs && isOnDemand && (
          <div className="border border-border rounded p-3 space-y-2 bg-surface-cream">
            <div className="text-xs font-medium text-text-secondary">On-Demand Options</div>
            <label className="flex items-center gap-2 text-xs">
              <input
                type="checkbox"
                checked={state.options.onHold}
                onChange={(e) => dispatch({ type: 'SET_ON_HOLD', value: e.target.checked })}
              />
              On Hold
            </label>
            {!hideNationwideDoc && (
              <label className="flex items-center gap-2 text-xs">
                <input
                  type="checkbox"
                  checked={state.options.nationwideDoc}
                  onChange={(e) => dispatch({ type: 'SET_NATIONWIDE_DOC', value: e.target.checked })}
                />
                Nationwide Doc
              </label>
            )}
          </div>
        )}
      </div>
    </Modal>
  );
}
