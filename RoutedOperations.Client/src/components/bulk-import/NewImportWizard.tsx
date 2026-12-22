import { useEffect, useReducer, useRef, useState } from 'react';
import { useAuth } from '../../context/AuthContext';
import { useToast } from '../../context/ToastContext';
import {
  bulkImportService,
  type BulkImportJobCreateDto,
  type BulkImportRequest,
} from '../../services/bulkImportService';
import { templatesService } from '../../services/templatesService';
import { NewImportModal } from './NewImportModal';
import { MapColumnsModal } from './MapColumnsModal';
import { FixZipCodesModal } from './FixZipCodesModal';
import { FixAddressesModal } from './FixAddressesModal';
import { SelectRegionsModal } from './SelectRegionsModal';
import { SchedulePickerModal } from './SchedulePickerModal';
import { RateByDistanceModal } from './RateByDistanceModal';
import { TruckPreviewModal } from './TruckPreviewModal';
import { KmRatedReviewModal } from './KmRatedReviewModal';
import { BookPickupModal } from './BookPickupModal';
import { ImportSummaryModal } from './ImportSummaryModal';
// UC 1194 duplicate check parked, pending Steve's choice of approach (see MR).
// import { DuplicateReviewModal, type DuplicateReviewRow } from './DuplicateReviewModal';
import type { DuplicateReviewRow } from './DuplicateReviewModal';
import {
  includedDepotBuckets,
  initialWizardState,
  nextPendingDepotIndex,
  parseMoney,
  applyTruckFields,
  splitReturnedJobs,
  truckInPlay,
  wizardReducer,
  type DepotBucket,
  type WizardState,
} from './wizardState';
import { matchKmRatedToSourceRows } from './sourceRowExport';
import { parseBookDate, parseBookTime } from './bookDateParse';
import { addDaysYmd, tenantTodayYmd } from '../../lib/tenantDate';

interface Props {
  open: boolean;
  onClose: () => void;
  onImported: () => void;
}

/**
 * Compose the picker's yyyy-MM-dd + HH:mm into a local-timezone ISO string
 * (no trailing Z). The server-side timezone conversion at BulkService
 * accepts both UTC and unspecified-Kind values and converts to tenant local
 * itself, so shipping a local wall-clock ISO string avoids the "tomorrow
 * 00:00 UTC lands yesterday afternoon in NZ" gotcha the old
 * `nextBusinessDayIsoDate()` had.
 */
function composeBookDateTime(bookDate: string, bookTime: string | null): string {
  if (!bookDate) return '';
  const time = bookTime && bookTime.length >= 4 ? bookTime : '00:00';
  // Force seconds for consistency with the .NET DateTime parser.
  const hhmmss = time.length === 5 ? `${time}:00` : time;
  return `${bookDate}T${hhmmss}`;
}

/**
 * NewImportWizard - drives the seven-step Bulk Import flow. Owns the wizard
 * state via useReducer and renders exactly one modal at a time. Both routed
 * and on-demand paths now walk through SchedulePickerModal so every batch
 * carries an operator-picked speedId + bookDate + bookTime (and scheduleId
 * for routed). US-routed with rate-by-distance rows makes one more stop at
 * RateByDistanceModal for the origin-recap acknowledgement before the
 * final /bulk-import/import call.
 */
export function NewImportWizard({ open, onClose, onImported }: Props) {
  const auth = useAuth();
  const toast = useToast();
  const [state, dispatch] = useReducer(wizardReducer, auth.timeZone ?? null, initialWizardState);
  const [importing, setImporting] = useState(false);
  const [checkingPrices, setCheckingPrices] = useState(false);
  const isUs = auth.isUsTenant || state.client?.isUsTenant || false;
  // Authoritative accumulator for per-depot results. React state is stale
  // inside handlers that dispatch mid-flight (P0-5): if a handler dispatches
  // ADD_PER_DEPOT_RESULT then immediately reads state.perDepotResults in the
  // same tick, the read misses the new item. The ref is written synchronously
  // by every caller so summaries always see the full list.
  const perDepotResultsRef = useRef<Array<{ depotId: number; imported: number; failed: number }>>([]);
  // Mirror ref for failedImportJobs so back-to-back dispatches inside the
  // km-rated upload + fireImportForCurrentDepot chain don't drop rows.
  // Reading state.failedImportJobs from the closure right after dispatching
  // SET_FAILED_IMPORT_JOBS returns the PREVIOUS array (React batches state
  // updates); the ref is the source of truth for the "current known failed
  // rows" that the merge should append to.
  const failedImportJobsRef = useRef<BulkImportJobCreateDto[]>([]);
  // UC #1194. Booked rows whose follow-up step failed (the server's
  // response.warnings). They count as imported and are listed on the summary.
  // Ref for the same stale-closure reason as above.
  const importWarningsRef = useRef<string[]>([]);
  const [importWarnings, setImportWarnings] = useState<string[]>([]);
  // UC 1194 duplicate check parked, pending Steve's choice of approach (see MR).
  // // UC #1194. Rows of the current depot that /duplicate-check flagged.
  // const [duplicateRows, setDuplicateRows] = useState<DuplicateReviewRow[]>([]);

  function reset() {
    dispatch({ type: 'RESET' });
    perDepotResultsRef.current = [];
    failedImportJobsRef.current = [];
    importWarningsRef.current = [];
    setImportWarnings([]);
    // UC 1194 duplicate check parked, pending Steve's choice of approach (see MR).
    // setDuplicateRows([]);
  }

  function handleClose() {
    reset();
    onClose();
  }

  // Belt-and-braces reset when the parent flips `open` false via any path
  // that isn't handleClose (e.g. a hypothetical outer effect closing the
  // wizard mid-summary). Without this, state.step could stay at 'summary'
  // or 'bookPickup' and the next open would render NOTHING because every
  // sub-modal gates on `open && state.step === X`.
  useEffect(() => {
    if (!open && state.step !== 'newImport') {
      reset();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // ---------------------------------------------------------------------------
  // Per-depot iteration (spec Section 6).
  //
  // Buckets are computed in SelectRegionsModal and stashed on state.depots.
  // The operator ticks which real buckets to process; SchedulePicker walks
  // through them one-at-a-time via state.currentDepotIndex. After each
  // per-depot import completes:
  //   - success + km-rated rows: pivot to KmRatedReviewModal for that bucket
  //   - success (no km-rated): accumulate result, advance cursor, either
  //     re-open picker for next bucket OR finish
  //   - failure: toast + stay on current step
  //
  // Km-rated review: the second-pass import (isKmRatedJobs=true) is fired
  // via fireImportForCurrentDepot with state.kmRatedConfirmed=true and only
  // the selected rows. After success it advances just like a first-pass.
  //
  // Pickup accumulation: keep the earliest-cutoff pickupJob across all
  // per-depot responses (matches homeControl.js:3226-3229). When the loop
  // finishes and any pickup was returned AND the client has
  // createBulkHomeDeliveryPickup, advance to BookPickupModal; else close.
  // ---------------------------------------------------------------------------

  function includedBuckets() {
    // Real depots (id > 0) + US coverage-only bucket (id === -1) both
    // participate in the per-depot loop. Unmatched (id === 0) and
    // no-service depots are excluded.
    return includedDepotBuckets(state);
  }

  async function saveTemplateIfRequested() {
    if (
      state.options.saveAsTemplate &&
      state.options.templateName.trim() &&
      state.options.templateId == null
    ) {
      const mappings = Object.entries(state.mapping)
        .filter(([, v]) => !!v)
        .map(([urgentField, importField]) => ({ urgentField, importField }));
      if (mappings.length > 0) {
        try {
          await templatesService.createTemplate(state.options.templateName.trim(), mappings);
          toast.show('Template saved.', 'success');
        } catch (tplErr) {
          toast.show(`Template save failed: ${(tplErr as Error).message}`, 'warning');
        }
      }
    }
  }

  // The jobs built from one bucket's source rows, paired with their row
  // index. Rows the depot grouping placed by the geocoder's suggested
  // postcode are sent with that postcode, and US rows whose own zip matched
  // the depot are sent with that zip (see DepotBucket.postCodeOverrides).
  function bucketJobs(bucket: DepotBucket): { rowIndex: number; job: BulkImportJobCreateDto }[] {
    const all = buildJobs(state, isUs);
    return bucket.jobIndexes
      .filter((i) => all[i] !== undefined)
      .map((i) => {
        const override = bucket.postCodeOverrides?.[i];
        if (!override) return { rowIndex: i, job: all[i] };
        return { rowIndex: i, job: isUs ? { ...all[i], toZipCode: override } : { ...all[i], toPostCode: override } };
      });
  }

  function firstPassCandidates(bucket: DepotBucket | undefined): { rowIndex: number; job: BulkImportJobCreateDto }[] {
    // No bucket iteration (edge case: everything went to unmatched / empty).
    return bucket ? bucketJobs(bucket) : buildJobs(state, isUs).map((job, rowIndex) => ({ rowIndex, job }));
  }

  // Build the /import payload for a specific depot cursor. When
  // isKmRatedSecondPass is true, we ship state.kmRatedRows filtered by the
  // operator's selection (matches BulkImportHyper's re-fire path).
  function buildDepotPayload(
    depotIndex: number,
    isKmRatedSecondPass: boolean,
    skipRowIndexes: ReadonlySet<number> = new Set()
  ): BulkImportRequest | null {
    if (!state.client || !state.parsed) return null;
    const included = includedBuckets();
    const bucket = included[depotIndex];
    let jobs: BulkImportJobCreateDto[];
    if (isKmRatedSecondPass) {
      jobs = state.kmRatedRows.filter((_, i) => state.kmRatedSelected.has(i));
    } else {
      // Project only the rows belonging to this bucket (or every row when
      // there is no bucket), less the duplicates the operator chose to skip.
      jobs = firstPassCandidates(bucket)
        .filter((c) => !skipRowIndexes.has(c.rowIndex))
        .map((c) => c.job);
    }
    // Forward the previously-returned pickupJob back into the second-pass
    // /import so BulkImportJobFactory can accumulate PickupJob.Quantity += qty
    // (legacy homeControl.js:3377). First-pass calls leave it null.
    const pickupForwarding = state.pickupJobPayload?.pickupJob
      ? { pickupJob: state.pickupJobPayload.pickupJob }
      : null;
    return {
      clientId: state.client.id,
      // The defaults step may leave the date blank when every row brings its
      // own (#881). The server never books on it then, but BookDate must bind,
      // so tenant tomorrow stands in.
      bookDate: composeBookDateTime(
        state.bookDate || addDaysYmd(tenantTodayYmd({ isUsTenant: isUs, timeZone: auth.timeZone }), 1),
        state.bookTime || null
      ),
      scheduleId: state.importType === 'onDemand' ? null : state.scheduleId,
      speedId: state.speedId,
      isKmRatedJobs: isKmRatedSecondPass,
      importAsCompleted: state.options.importAsCompleted,
      jobType: state.importType === 'onDemand' ? 'ondemand' : 'routed',
      pickupJob: pickupForwarding,
      jobs,
      routeFromClientSite: state.options.routeStartsFromClientSite,
      originLocationId: state.options.originLocation,
      ...(truckInPlay(state, isUs) ? { truckDefaults: state.options.truckDefaults } : {}),
    };
  }

  // Advance to the next bucket, or finish the wizard (either open pickup or
  // close). Called after a successful per-depot import (with no km-rated
  // rows returned) or after a Skip on the km-rated review.
  //
  // `justAddedResult` and `justAddedPickup` carry the values dispatched in
  // the caller's same tick so the summary + pickup gate see the freshest
  // data (React state is stale within the current handler after a dispatch).
  async function advanceOrFinish(
    nextIndex: number,
    justAddedResult?: { imported: number; failed: number },
    justAddedPickup?: WizardState['pickupJobPayload']
  ) {
    // Skip depots already imported on an earlier pass (Back then Next).
    // The bucket that just finished is before nextIndex, so the stale
    // completedDepotIds in this closure cannot select it again.
    const pendingIndex = nextPendingDepotIndex(state, nextIndex);
    if (pendingIndex >= 0) {
      dispatch({ type: 'SET_CURRENT_DEPOT', index: pendingIndex });
      // Reset km-rated state between buckets so the review modal doesn't
      // stick.
      dispatch({ type: 'SET_KMRATED', rows: [] });
      dispatch({ type: 'SET_KMRATED_CONFIRMED', value: false });
      dispatch({ type: 'GOTO', step: 'schedulePicker' });
      return;
    }
    // Loop finished. Save template, decide pickup vs close. Use the ref
    // (P0-5) - state.perDepotResults is stale mid-tick.
    await saveTemplateIfRequested();
    const allResults = perDepotResultsRef.current;
    const totalImported = allResults.reduce((s, r) => s + r.imported, 0);
    const totalFailed = allResults.reduce((s, r) => s + r.failed, 0);
    const summary =
      totalFailed > 0
        ? `Imported ${totalImported} job${totalImported === 1 ? '' : 's'} (${totalFailed} failed).`
        : `Imported ${totalImported} job${totalImported === 1 ? '' : 's'}.`;
    toast.show(summary, totalFailed > 0 ? 'warning' : 'success');
    onImported();
    // Advance to pickup step if we have one attached AND the client opted
    // in. Otherwise advance to Summary when there are failed / skipped rows
    // (matches BulkImportHyper's "Unimported Jobs" block), else close.
    const effectivePickup = justAddedPickup ?? state.pickupJobPayload;
    const hasPickup =
      !!effectivePickup?.pickupJob
      && (state.clientSettings?.createBulkHomeDeliveryPickup ?? false);
    if (hasPickup) {
      dispatch({ type: 'GOTO', step: 'bookPickup' });
    } else if (
      totalFailed > 0
      || state.failedImportJobs.length > 0
      || importWarningsRef.current.length > 0
    ) {
      dispatch({ type: 'GOTO', step: 'summary' });
    } else {
      handleClose();
    }
  }

  // Fire ONE /import call for the current depot cursor. isKmRatedSecondPass
  // switches to the re-fire payload (isKmRatedJobs=true + selected rows).
  //
  // UC 1194 duplicate check parked, pending Steve's choice of approach (see MR).
  // While parked, nothing calls /duplicate-check and `skipped` is always
  // undefined. When the check was live, a first pass asked /duplicate-check
  // first; DuplicateReviewModal called back with `skipped` (the rows the
  // operator left unticked), which were left out of the payload and listed on
  // the summary as skipped.
  async function fireImportForCurrentDepot(
    isKmRatedSecondPass: boolean,
    skipped?: DuplicateReviewRow[]
  ) {
    const included = includedBuckets();
    const bucket = included[state.currentDepotIndex];
    // UC 1194 duplicate check parked, pending Steve's choice of approach (see MR).
    // if (!isKmRatedSecondPass && !skipped && !(bucket && state.completedDepotIds.has(bucket.depotId))) {
    //   const flagged = await findDuplicates(bucket);
    //   if (flagged === null) return; // check failed; the error is already shown
    //   if (flagged.length > 0) {
    //     setDuplicateRows(flagged);
    //     dispatch({ type: 'GOTO', step: 'duplicateReview' });
    //     return;
    //   }
    // }
    const skipRowIndexes = new Set((skipped ?? []).map((r) => r.rowIndex));
    const payload = buildDepotPayload(state.currentDepotIndex, isKmRatedSecondPass, skipRowIndexes);
    if (!payload) return;
    // Belt and braces for the Back / Next double-import: never re-send a
    // depot whose rows already went to /import. The km-rated second pass
    // is the one legitimate repeat for the same depot.
    if (!isKmRatedSecondPass && bucket && state.completedDepotIds.has(bucket.depotId)) {
      toast.show(`${bucket.depotName} has already been imported.`, 'warning');
      return;
    }
    // Every row of this depot was a skipped duplicate: nothing to send.
    if (skipped && skipped.length > 0 && payload.jobs.length === 0) {
      if (bucket) dispatch({ type: 'MARK_DEPOT_DONE', depotId: bucket.depotId });
      const result = recordSkippedDuplicates(skipped, bucket);
      await advanceOrFinish(state.currentDepotIndex + 1, result, state.pickupJobPayload);
      return;
    }
    setImporting(true);
    // Clear the previous rejection so a retry does not sit under a stale one.
    dispatch({ type: 'SET_IMPORT_ERROR', message: null });
    try {
      const { response } = await bulkImportService.import(payload);
      const returned = response.jobs ?? [];
      const { truckRejected, others } = splitReturnedJobs(returned);
      // Refused truck rows are the outcome, not an import failure: each one is
      // listed with its reason on the summary, even when nothing else landed.
      if (!response.success && truckRejected.length > 0) {
        if (bucket) dispatch({ type: 'MARK_DEPOT_DONE', depotId: bucket.depotId });
        if (skipped) recordSkippedDuplicates(skipped, bucket);
        const result = { depotId: bucket?.depotId ?? 0, imported: 0, failed: returned.length };
        dispatch({ type: 'ADD_PER_DEPOT_RESULT', result });
        perDepotResultsRef.current = [...perDepotResultsRef.current, result];
        const merged = [...failedImportJobsRef.current, ...returned];
        failedImportJobsRef.current = merged;
        dispatch({ type: 'SET_FAILED_IMPORT_JOBS', jobs: merged });
        await advanceOrFinish(state.currentDepotIndex + 1, result, state.pickupJobPayload);
        return;
      }
      if (!response.success) {
        const firstMsg = response.messages?.[0]?.message;
        const text = firstMsg ?? 'unknown error';
        toast.show(`Import failed: ${text}`, 'error');
        // The toast is gone in 4 seconds; the operator needs this one to
        // stay until they have acted on it.
        dispatch({ type: 'SET_IMPORT_ERROR', message: text });
        return;
      }
      // Rows for this depot are now on the server (km-rated rows aside,
      // which only go through the dedicated second pass). Mark it done so
      // navigating Back and Next again cannot import it a second time.
      if (bucket) dispatch({ type: 'MARK_DEPOT_DONE', depotId: bucket.depotId });
      if (skipped) recordSkippedDuplicates(skipped, bucket);
      if (response.warnings && response.warnings.length > 0) {
        importWarningsRef.current = [...importWarningsRef.current, ...response.warnings];
        setImportWarnings(importWarningsRef.current);
      }
      // Accumulate earliest-cutoff pickup across depots (matches
      // homeControl.js:3226-3229 collapse).
      let effectivePickup = state.pickupJobPayload;
      if (response.pickupJob?.pickupJob) {
        const existing = state.pickupJobPayload;
        if (
          !existing?.pickupJob?.time
          || (response.pickupJob.pickupJob.time
            && response.pickupJob.pickupJob.time < existing.pickupJob.time)
        ) {
          dispatch({ type: 'SET_PICKUP_JOB', payload: response.pickupJob });
          effectivePickup = response.pickupJob;
        }
      }
      // Km-rated review branch: server returned rows to confirm. Only the
      // routed path rates by km (PriceAndSplitJobsAndReturnKmRatedJobs). An
      // on-demand row that comes back did not book, so it goes to the summary
      // with its reason (UC #1194: a booked row whose note failed used to land
      // here as a km-rated row to confirm).
      if (!isKmRatedSecondPass && payload.jobType === 'routed' && others.length > 0) {
        if (truckRejected.length > 0) {
          const merged = [...failedImportJobsRef.current, ...truckRejected];
          failedImportJobsRef.current = merged;
          dispatch({ type: 'SET_FAILED_IMPORT_JOBS', jobs: merged });
        }
        // Trace each km-rated row back to its source row so the review
        // step can export the client's original columns.
        const sourceRows = bucket
          ? matchKmRatedToSourceRows(others, bucketJobs(bucket))
          : matchKmRatedToSourceRows(
              others,
              buildJobs(state, isUs).map((job, rowIndex) => ({ rowIndex, job }))
            );
        // Record what DID import on this pass before detouring. The rows the
        // server accepted are already on it (judgement call 2 in the
        // handover: the depot counts as done even though km-rated rows still
        // need confirming), so skipping this left the depot showing only the
        // second pass. Urgent staging 2026-10-29: 23 Napier rows, 20 landed
        // and 3 went to review, and Select Depots then read
        // "Napier ( 3 of 23 jobs imported )" once the operator went Back.
        const firstPassResult = {
          depotId: bucket?.depotId ?? 0,
          imported: payload.jobs.length - returned.length,
          failed: truckRejected.length,
        };
        dispatch({ type: 'ADD_PER_DEPOT_RESULT', result: firstPassResult });
        perDepotResultsRef.current = [...perDepotResultsRef.current, firstPassResult];
        dispatch({ type: 'SET_KMRATED', rows: others, sourceRows });
        dispatch({ type: 'GOTO', step: 'kmRatedReview' });
        return;
      }
      // First-pass success (no km-rated) OR second-pass success. Record
      // result for this bucket and advance.
      const imported = payload.jobs.length - (response.jobs?.length ?? 0);
      const failedRowsThisPass = response.jobs ?? [];
      const result = {
        depotId: bucket?.depotId ?? 0,
        imported,
        failed: failedRowsThisPass.length,
      };
      dispatch({ type: 'ADD_PER_DEPOT_RESULT', result });
      perDepotResultsRef.current = [...perDepotResultsRef.current, result];
      // Accumulate server-rejected rows into failedImportJobs so the summary
      // (ImportSummaryModal) + its CSV export can list them. Silently
      // dropping these was the audit finding for `NewImportWizard.tsx:249`.
      // Merge against the ref (not state) because a preceding
      // KmRatedReviewModal.handleUpload dispatch is still batched at this
      // point and the closure would spread the pre-merge value.
      if (failedRowsThisPass.length > 0) {
        const merged = [...failedImportJobsRef.current, ...failedRowsThisPass];
        failedImportJobsRef.current = merged;
        dispatch({ type: 'SET_FAILED_IMPORT_JOBS', jobs: merged });
      }
      await advanceOrFinish(state.currentDepotIndex + 1, result, effectivePickup);
    } catch (e) {
      const text = (e as Error).message;
      toast.show(`Import failed: ${text}`, 'error');
      dispatch({ type: 'SET_IMPORT_ERROR', message: text });
    } finally {
      setImporting(false);
    }
  }

  // UC 1194 duplicate check parked, pending Steve's choice of approach (see MR).
  // // UC #1194. Ask the server which of this depot's rows look like jobs the
  // // client already has that day. Null when the check could not run: nothing
  // // is booked then (fail closed), the operator sees why and can retry.
  // async function findDuplicates(bucket: DepotBucket | undefined): Promise<DuplicateReviewRow[] | null> {
  //   if (!state.client) return [];
  //   const candidates = firstPassCandidates(bucket);
  //   if (candidates.length === 0) return [];
  //   const batchDay = state.bookDate || null;
  //   setImporting(true);
  //   dispatch({ type: 'SET_IMPORT_ERROR', message: null });
  //   try {
  //     const { response } = await bulkImportService.checkDuplicates({
  //       clientId: state.client.id,
  //       autogenerateJobNumber: state.options.autogenerateJobNumber,
  //       rows: candidates.map(({ rowIndex, job }) => ({
  //         rowIndex,
  //         jobNumber: job.jobNumber,
  //         bookDate: parseBookDate(job.bookDate, isUs) ?? batchDay,
  //         toCompany: job.toCompany,
  //         toAddress: job.toAddress,
  //         toSuburb: job.toSuburb,
  //         toCity: job.toCity,
  //         toPostCode: job.toPostCode,
  //         toZipCode: job.toZipCode,
  //         clientRefA: job.clientRefA,
  //         clientRefB: job.clientRefB,
  //       })),
  //     });
  //     if (response.success === false) {
  //       throw new Error(response.messages?.[0]?.message ?? 'unknown error');
  //     }
  //     const byIndex = new Map(candidates.map((c) => [c.rowIndex, c.job]));
  //     return (response.rows ?? []).flatMap((r) => {
  //       const job = byIndex.get(r.rowIndex);
  //       return job ? [{ rowIndex: r.rowIndex, job, matches: r.matches }] : [];
  //     });
  //   } catch (e) {
  //     const text = `Duplicate check failed, nothing was imported: ${(e as Error).message}`;
  //     toast.show(text, 'error');
  //     dispatch({ type: 'SET_IMPORT_ERROR', message: text });
  //     return null;
  //   } finally {
  //     setImporting(false);
  //   }
  // }

  // UC 1194 duplicate check parked, pending Steve's choice of approach (see MR).
  // List the duplicates the operator left unticked on the summary and count
  // them against the depot. Returns the result it recorded.
  function recordSkippedDuplicates(skipped: DuplicateReviewRow[], bucket: DepotBucket | undefined) {
    const rows = skipped.map((r) => ({
      ...r.job,
      errorMessage: `Skipped - possible duplicate of ${r.matches.map((m) => m.jobNumber).join(', ')}`,
    }));
    const merged = [...failedImportJobsRef.current, ...rows];
    failedImportJobsRef.current = merged;
    dispatch({ type: 'SET_FAILED_IMPORT_JOBS', jobs: merged });
    const result = { depotId: bucket?.depotId ?? 0, imported: 0, failed: rows.length };
    dispatch({ type: 'ADD_PER_DEPOT_RESULT', result });
    perDepotResultsRef.current = [...perDepotResultsRef.current, result];
    return result;
  }

  // UC 1194 duplicate check parked, pending Steve's choice of approach (see MR).
  // function onDuplicateImportSelected(selectedRowIndexes: Set<number>) {
  //   const skipped = duplicateRows.filter((r) => !selectedRowIndexes.has(r.rowIndex));
  //   setDuplicateRows([]);
  //   fireImportForCurrentDepot(false, skipped);
  // }

  // From SchedulePicker.onNext, decide whether to detour through the
  // Rate-by-Distance acknowledgement modal. Fires only when the CURRENT
  // depot is the US coverage-only bucket (depotId === -1) - those rows
  // rate by distance and legacy shows an origin-recap step for them.
  function afterSchedulePicker() {
    const included = includedBuckets();
    const current = included[state.currentDepotIndex];
    const isCoverageOnly = isUs && current?.depotId === -1;
    if (isCoverageOnly) {
      dispatch({ type: 'GOTO', step: 'rateByDistance' });
      return;
    }
    if (truckInPlay(state, isUs)) {
      showTruckPrices();
      return;
    }
    fireImportForCurrentDepot(false);
  }

  // The operator sees each truck row's price or refusal before anything is
  // written. A batch with no truck rows after all goes straight to /import.
  async function showTruckPrices() {
    const payload = buildDepotPayload(state.currentDepotIndex, false);
    if (!payload) return;
    const bucket = includedBuckets()[state.currentDepotIndex];
    if (bucket && state.completedDepotIds.has(bucket.depotId)) {
      fireImportForCurrentDepot(false); // says it has already been imported
      return;
    }
    setCheckingPrices(true);
    dispatch({ type: 'SET_TRUCK_PREVIEW_ERROR', message: null });
    dispatch({ type: 'SET_IMPORT_ERROR', message: null });
    try {
      const { response } = await bulkImportService.previewTruckRows(payload);
      if (response.rows.length === 0) {
        await fireImportForCurrentDepot(false);
        return;
      }
      dispatch({ type: 'SET_TRUCK_PREVIEW', preview: response });
      dispatch({ type: 'GOTO', step: 'truckPreview' });
    } catch (e) {
      dispatch({ type: 'SET_TRUCK_PREVIEW_ERROR', message: (e as Error).message });
    } finally {
      setCheckingPrices(false);
    }
  }

  function afterRateByDistance() {
    fireImportForCurrentDepot(false);
  }

  function onKmRatedUpload(deselectedRows: BulkImportJobCreateDto[]) {
    // Merge the operator's deselected rows into failedImportJobsRef BEFORE
    // firing the second-pass /import. If we dispatched instead, the
    // fireImport call one line later would spread state.failedImportJobs
    // still holding the pre-merge value (React batches state updates
    // across handlers). The ref is the immediately-visible source of truth
    // the fireImport merge reads from.
    if (deselectedRows.length > 0) {
      const merged = [...failedImportJobsRef.current, ...deselectedRows];
      failedImportJobsRef.current = merged;
      dispatch({ type: 'SET_FAILED_IMPORT_JOBS', jobs: merged });
    }
    // Mark the second-pass flag on state (used by fireImport payload build).
    dispatch({ type: 'SET_KMRATED_CONFIRMED', value: true });
    fireImportForCurrentDepot(true);
  }

  function onKmRatedSkip() {
    // Skip does NOT call /import - just record the current bucket's rows as
    // "considered but not booked" and advance. Also copy the whole
    // kmRatedRows list into failedImportJobs so the ImportSummaryModal +
    // CSV export list each skipped row (not just the count). Merge with
    // any rows from prior depots since the reducer replaces the array.
    const included = includedBuckets();
    const bucket = included[state.currentDepotIndex];
    const result = {
      depotId: bucket?.depotId ?? 0,
      imported: 0,
      failed: state.kmRatedRows.length,
    };
    dispatch({ type: 'ADD_PER_DEPOT_RESULT', result });
    perDepotResultsRef.current = [...perDepotResultsRef.current, result];
    if (state.kmRatedRows.length > 0) {
      const merged = [...failedImportJobsRef.current, ...state.kmRatedRows];
      failedImportJobsRef.current = merged;
      dispatch({ type: 'SET_FAILED_IMPORT_JOBS', jobs: merged });
    }
    advanceOrFinish(state.currentDepotIndex + 1, result, state.pickupJobPayload);
  }

  return (
    <>
      <NewImportModal
        open={open && state.step === 'newImport'}
        state={state}
        dispatch={dispatch}
        onCancel={handleClose}
      />
      <MapColumnsModal
        open={open && state.step === 'mapColumns'}
        state={state}
        dispatch={dispatch}
        onBack={() => dispatch({ type: 'GOTO', step: 'newImport' })}
        onNext={() => dispatch({ type: 'GOTO', step: 'fixZips' })}
        onCancel={handleClose}
      />
      <FixZipCodesModal
        open={open && state.step === 'fixZips'}
        state={state}
        dispatch={dispatch}
        onBack={() => dispatch({ type: 'GOTO', step: 'mapColumns' })}
        onNext={() => dispatch({ type: 'GOTO', step: 'fixAddresses' })}
        onCancel={handleClose}
      />
      <FixAddressesModal
        open={open && state.step === 'fixAddresses'}
        state={state}
        dispatch={dispatch}
        onBack={() => dispatch({ type: 'GOTO', step: 'fixZips' })}
        onNext={() => dispatch({ type: 'GOTO', step: 'selectRegions' })}
        onCancel={handleClose}
      />
      <SelectRegionsModal
        open={open && state.step === 'selectRegions'}
        state={state}
        dispatch={dispatch}
        onBack={() => dispatch({ type: 'GOTO', step: 'fixAddresses' })}
        onNext={() => {
          dispatch({ type: 'START_PENDING_DEPOT' });
          dispatch({ type: 'GOTO', step: 'schedulePicker' });
        }}
        onCancel={handleClose}
      />
      <SchedulePickerModal
        open={open && state.step === 'schedulePicker'}
        state={state}
        dispatch={dispatch}
        onBack={() => dispatch({ type: 'GOTO', step: 'selectRegions' })}
        onNext={afterSchedulePicker}
        onCancel={handleClose}
        importing={importing}
        checkingPrices={checkingPrices}
      />
      <TruckPreviewModal
        open={open && state.step === 'truckPreview'}
        state={state}
        onBack={() => dispatch({ type: 'GOTO', step: 'schedulePicker' })}
        onImport={() => fireImportForCurrentDepot(false)}
        onCancel={handleClose}
        importing={importing}
      />
      <RateByDistanceModal
        open={open && state.step === 'rateByDistance'}
        state={state}
        onBack={() => dispatch({ type: 'GOTO', step: 'schedulePicker' })}
        onNext={afterRateByDistance}
        onCancel={handleClose}
        importing={importing}
      />
      <KmRatedReviewModal
        open={open && state.step === 'kmRatedReview'}
        state={state}
        dispatch={dispatch}
        onUploadSelected={onKmRatedUpload}
        onSkip={onKmRatedSkip}
        onCancel={handleClose}
        importing={importing}
      />
      {/* UC 1194 duplicate check parked, pending Steve's choice of approach (see MR). */}
      {/*
      <DuplicateReviewModal
        open={open && state.step === 'duplicateReview'}
        rows={duplicateRows}
        onImportSelected={onDuplicateImportSelected}
        onCancel={() => {
          // Nothing of this depot was booked: back to the step before booking.
          setDuplicateRows([]);
          dispatch({ type: 'GOTO', step: 'schedulePicker' });
        }}
        importing={importing}
      />
      */}
      <BookPickupModal
        open={open && state.step === 'bookPickup'}
        state={state}
        onClose={handleClose}
        onBooked={() =>
          // After pickup booked, if there were failed jobs advance to
          // summary; otherwise close (matches legacy which shows the
          // unimported list AFTER pickup confirmation).
          state.failedImportJobs.length > 0
            || perDepotResultsRef.current.some((r) => r.failed > 0)
            || importWarningsRef.current.length > 0
            ? dispatch({ type: 'GOTO', step: 'summary' })
            : handleClose()
        }
      />
      <ImportSummaryModal
        open={open && state.step === 'summary'}
        state={state}
        warnings={importWarnings}
        onClose={handleClose}
      />
    </>
  );
}

/**
 * buildJobs - project parsed rows through the operator's column mapping
 * into BulkImportJobCreateDto[]. Applies the fixedAddresses overrides for
 * any row the operator hand-corrected in Step 4.
 */
export function buildJobs(state: WizardState, isUs: boolean): BulkImportJobCreateDto[] {
  if (!state.parsed) return [];
  const m = state.mapping;
  const get = (row: Record<string, string>, key: string) => {
    const col = m[key];
    if (!col) return null;
    const v = row[col];
    return v == null || v === '' ? null : v;
  };
  // Decode the encoded override values from Step 2. See MapColumnsModal
  // for the encoding shape ("name|length|width|height|weight" for dims;
  // display name for contact). Overrides win over per-row mapped values,
  // matching BulkImportHyper homeControl.js:2317-2325.
  const overrideContact = state.options.overrideFromContact?.trim() || null;
  const overrideDims = decodeOverrideDimensions(state.options.overrideDimensions);
  const autoGen = state.options.autogenerateJobNumber;
  // Batch-level stopType from MapColumns wins over the per-row mapped column
  // when set to 'pickup' or 'dropoff'. 'mapped' (the default) means keep
  // whatever the operator mapped. Mirrors legacy homeControl.js:3355-3357
  // `if (job.stopType === 'pickup' || 'dropoff') jobCopy.stopType = ...`.
  const batchStopType = state.options.stopType;
  // NZ on-demand-only per-job flags (matches homeControl.js:3359-3363).
  const applyNzOnDemandFlags = !isUs && state.importType === 'onDemand';
  const truckRows = truckInPlay(state, isUs);
  // UC #881. An on-demand row books on its own Book Date / Book Time, sent as
  // yyyy-MM-dd / HH:mm; a blank cell takes the defaults-step value. A cell that
  // cannot be read goes up as it is so the server refuses that row with a
  // reason. With neither column mapped nothing is sent and the batch value applies.
  const perRowBookDate = state.importType === 'onDemand' && !!(m.bookDate || m.bookTime);
  const rowBookDate = (row: Record<string, string>): string | null => {
    const raw = get(row, 'bookDate');
    if (!perRowBookDate) return raw;
    return raw == null ? state.bookDate || null : parseBookDate(raw, isUs) ?? raw;
  };
  const rowBookTime = (row: Record<string, string>): string | null => {
    const raw = get(row, 'bookTime');
    return raw == null ? state.bookTime || null : parseBookTime(raw) ?? raw;
  };
  return state.parsed.rows.map((row, idx) => {
    const mappedLength = toFloatOrNull(get(row, 'length'));
    const mappedWidth = toFloatOrNull(get(row, 'width'));
    const mappedHeight = toFloatOrNull(get(row, 'height'));
    const mappedWeight = toFloatOrNull(get(row, 'weight'));
    const j: BulkImportJobCreateDto = {
      jobNumber: autoGen ? 'AUTOGENERATE' : get(row, 'jobNumber'),
      bookDate: rowBookDate(row),
      fromContact: overrideContact ?? get(row, 'fromContact'),
      fromCompany: get(row, 'fromCompany'),
      fromAddress: get(row, 'fromAddress'),
      fromSuburb: get(row, 'fromSuburb'),
      fromPostCode: get(row, 'fromPostCode'),
      fromUnit: get(row, 'fromUnit'),
      fromCity: get(row, 'fromCity'),
      fromState: get(row, 'fromState'),
      fromZipCode: get(row, 'fromZipCode'),
      toCompany: get(row, 'toCompany'),
      toAddress: get(row, 'toAddress'),
      toSuburb: get(row, 'toSuburb'),
      toPostCode: get(row, 'toPostCode'),
      toUnit: get(row, 'toUnit'),
      toCity: get(row, 'toCity'),
      toState: get(row, 'toState'),
      toZipCode: get(row, 'toZipCode'),
      toContact: get(row, 'toContact'),
      toContactPhone: get(row, 'toContactPhone'),
      quantity: quantityOrNull(get(row, 'quantity')),
      // Override dimensions win when > 0. A zero-valued stock size (rare
      // but possible) falls through to the mapped column, matching
      // BulkImportHyper's `job.length = stockSize.length || row[mapped]`
      // truthy check at homeControl.js:2320-2325.
      length: (overrideDims && overrideDims.length > 0 ? overrideDims.length : mappedLength) ?? 0,
      width: (overrideDims && overrideDims.width > 0 ? overrideDims.width : mappedWidth) ?? 0,
      height: (overrideDims && overrideDims.height > 0 ? overrideDims.height : mappedHeight) ?? 0,
      weight: (overrideDims && overrideDims.weight > 0 ? overrideDims.weight : mappedWeight) ?? 0,
      vehicle: get(row, 'vehicle'),
      base: parseMoney(get(row, 'base')) ?? undefined,
      fuel: parseMoney(get(row, 'fuel')) ?? undefined,
      driverPay: parseMoney(get(row, 'driverPay')) ?? undefined,
      clientRefA: get(row, 'clientRefA'),
      clientRefB: get(row, 'clientRefB'),
      ourRef: get(row, 'ourRef'),
      notes: get(row, 'notes'),
      trackingEmail: get(row, 'trackingEmail'),
      trackingMobile: get(row, 'trackingMobile'),
      stopType: normalizeStopType(get(row, 'stopType')),
    };
    if (perRowBookDate) j.bookTime = rowBookTime(row);
    if (batchStopType === 'pickup' || batchStopType === 'dropoff') {
      j.stopType = batchStopType;
    }
    if (overrideDims?.name) {
      j.packageName = overrideDims.name;
    }
    if (applyNzOnDemandFlags) {
      j.onHold = state.options.onHold;
      j.nationwideDoc = state.options.nationwideDoc;
    }
    if (truckRows) {
      applyTruckFields(j, (key) => get(row, key), mappedWeight);
    } else if (state.importType === 'onDemand' && !(overrideDims && overrideDims.weight > 0)) {
      // The server divides it by the quantity when the row has no Weight. A stock
      // size's weight stands, as it does over a mapped Weight.
      const totalWeight = toFloatOrNull(get(row, 'totalWeight'));
      if (totalWeight != null) j.totalWeight = totalWeight;
    }
    // #881: a P2P row's own Speed (truck rows got theirs above). The server
    // matches it to the client's speeds.
    const rowSpeed = !truckRows && !isUs && state.importType === 'onDemand' ? get(row, 'speed') : null;
    if (rowSpeed) j.speed = rowSpeed;
    // Fixed-zip override. Legacy matches on (name + postcode) for NZ so
    // duplicate suburb names across postcodes get independent replacements
    // (homeControl.js:2339-2344). US matches on zip alone.
    if (isUs && j.toZipCode && state.fixedZips[j.toZipCode]) {
      j.toZipCode = state.fixedZips[j.toZipCode];
    }
    if (!isUs && j.toSuburb) {
      const compoundKey = `${j.toSuburb.toLowerCase()}|${j.toPostCode ?? ''}`;
      if (state.fixedZips[compoundKey]) {
        j.toSuburb = state.fixedZips[compoundKey];
      }
    }
    // Fixed-address coordinate overrides. Destination pins update
    // toLatitude/toLongitude; origin pins update fromLatitude/fromLongitude
    // (populated by the FixAddresses step for on-demand batches that need
    // accurate pickup coords).
    const fixedTo = state.fixedAddresses[idx];
    if (fixedTo) {
      j.toLatitude = String(fixedTo.lat);
      j.toLongitude = String(fixedTo.lng);
    }
    const fixedFrom = state.fixedFromAddresses[idx];
    if (fixedFrom) {
      j.fromLatitude = String(fixedFrom.lat);
      j.fromLongitude = String(fixedFrom.lng);
    }
    // US: if fromAddress holds a combined "Street, City, State ZIP" string
    // and the per-component From fields weren't separately mapped, split
    // and back-fill the empty ones. Only replaces empty values - never
    // overwrites a column the operator explicitly mapped. Mirrors legacy
    // homeControl.js:2418-2426 parseCombinedUsAddress. Runs BEFORE zip strip
    // so the extracted zip goes through the same normalise path as mapped
    // zips.
    if (isUs && j.fromAddress) {
      const parsed = parseCombinedUsAddress(j.fromAddress);
      if (parsed) {
        j.fromAddress = parsed.street;
        if (!notEmptyString(j.fromCity)) j.fromCity = parsed.city;
        if (!notEmptyString(j.fromState)) j.fromState = parsed.state;
        if (!notEmptyString(j.fromZipCode)) j.fromZipCode = parsed.zip;
      }
    }
    // US: strip ZIP+4 to base 5-digit so the server INT parse succeeds.
    // Legacy homeControl.js:3347-3350 formatZipCode does the same. Applied
    // AFTER fixed-zip override + combined-address parse so operator-typed
    // corrections and split-out zips both normalise.
    if (isUs) {
      j.toZipCode = stripZipPlus4(j.toZipCode);
      j.fromZipCode = stripZipPlus4(j.fromZipCode);
    }
    return j;
  });
}

/**
 * Split a US "Street, City, State ZIP[-####]" string into components.
 * Returns null if the value doesn't match the expected shape - the caller
 * then leaves the row unchanged.
 *
 * Mirrors legacy homeControl.js:4278-4289 (regex identical). Used only when
 * the operator uploaded a single-column From Address on a US tenant.
 */
function parseCombinedUsAddress(
  value: string | null | undefined
): { street: string; city: string; state: string; zip: string } | null {
  if (!value) return null;
  const s = String(value).trim();
  if (!s) return null;
  const m = s.match(/^\s*(.+?)\s*,\s*([^,]+?)\s*,\s*([A-Za-z]{2})\s+(\d{5}(?:-\d{4})?)\s*$/);
  if (!m) return null;
  return {
    street: m[1],
    city: m[2],
    state: m[3].toUpperCase(),
    zip: m[4],
  };
}

function notEmptyString(v: string | null | undefined): boolean {
  return typeof v === 'string' && v.trim().length > 0;
}

/**
 * Normalise real-world stop-type synonyms into the two values the server
 * accepts ('pickup' | 'dropoff'). Case-insensitive. Empty string returns
 * null (treated as "not provided"); anything unrecognised also returns
 * null so the server validator can flag it rather than silently accept
 * a malformed value. Mirrors legacy homeControl.js:4265-4271.
 */
function normalizeStopType(value: string | null | undefined): string | null {
  if (value == null) return null;
  const s = String(value).trim().toLowerCase();
  if (!s) return null;
  if (['pickup', 'pick up', 'pick-up', 'pu', 'collection', 'collect'].includes(s)) return 'pickup';
  if (['dropoff', 'drop off', 'drop-off', 'do', 'delivery', 'deliver'].includes(s)) return 'dropoff';
  return null;
}

/**
 * Trim a US ZIP+4 like "02110-1234" down to its 5-digit base "02110".
 * Also strips non-digit noise. Returns the input unchanged if already
 * <= 5 digits (or null/empty).
 */
function stripZipPlus4(zip: string | null | undefined): string | null {
  if (!zip) return null;
  const digits = String(zip).replace(/[^0-9]/g, '');
  if (!digits) return null;
  return digits.slice(0, 5);
}

// #319. A blank or whitespace cell sends nothing, so the server books 1 (it
// used to send Number(' ') = 0). Map Columns refuses anything that is not a
// whole number from 1 to 32767 (quantityCellProblem) before this runs.
function quantityOrNull(v: string | null): number | null {
  const text = (v ?? '').trim();
  if (text === '') return null;
  const n = Number(text);
  return Number.isFinite(n) ? n : null;
}

function toFloatOrNull(v: string | null): number | null {
  if (v == null) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/**
 * Decode the "name|length|width|height|weight" string produced by the
 * Override Dimensions dropdown in MapColumnsModal. Returns null when the
 * option is empty or malformed; empty is the wizard default.
 */
export function decodeOverrideDimensions(
  encoded: string | null | undefined
): { name: string; length: number; width: number; height: number; weight: number } | null {
  if (!encoded) return null;
  const parts = encoded.split('|');
  if (parts.length < 5) return null;
  const length = Number(parts[1]);
  const width = Number(parts[2]);
  const height = Number(parts[3]);
  const weight = Number(parts[4]);
  if (![length, width, height, weight].every((n) => Number.isFinite(n))) return null;
  return { name: parts[0].trim(), length, width, height, weight };
}
