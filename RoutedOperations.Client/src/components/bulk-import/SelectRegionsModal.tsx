import { useEffect, useMemo, useState } from 'react';
import { Modal } from '../common/Modal';
import { Button } from '../common/Button';
import { useAuth } from '../../context/AuthContext';
import { isAuCountry } from '../../lib/tenantLabels';
import { addressService } from '../../services/addressService';
import {
  effectiveNzPostCode,
  nextPendingDepotIndex,
  type DepotBucket,
  type WizardAction,
  type WizardState,
} from './wizardState';
import { UnmatchedRowsModal } from './UnmatchedRowsModal';
import { Checkbox, Group, Box, Text } from '@mantine/core';
import classes from './SelectRegionsModal.module.css';
/**
 * Extract the 5-digit base ZIP from a raw value. Handles ZIP+4 ("02110-1234"),
 * numeric zips ("2110" pads to "02110"), and returns "" for empty/invalid.
 * Mirrors legacy `zipBase()` behaviour so the coverage-only bucket lookup
 * matches BulkImportHyper's polygon set.
 */
function zipBase(zip: string | null | undefined): string {
  if (!zip) return '';
  const digits = String(zip).replace(/[^0-9]/g, '');
  if (!digits) return '';
  return digits.slice(0, 5).padStart(5, '0');
}

/**
 * Normalise an NZ postcode into the canonical 4-digit form used by the
 * depot reference list. Excel silently strips leading zeros so a row
 * like "612" (Devonport) needs padding to "0612" before it can match a
 * depot. Legacy `homeControl.js:4225-4227` does the same:
 *   `parseInt(value).toString().padStart(4, "0")`
 */
function nzPostCode(pc: string | null | undefined): string {
  if (!pc) return '';
  const trimmed = String(pc).trim();
  if (trimmed.length === 0) return '';
  const digits = trimmed.replace(/[^0-9]/g, '');
  if (!digits) return '';
  return digits.padStart(4, '0');
}

interface Props {
  open: boolean;
  state: WizardState;
  dispatch: (action: WizardAction) => void;
  onBack: () => void;
  onNext: () => void;
  onCancel: () => void;
}

/**
 * SelectRegionsModal - Step 5. Renders one checkbox per REAL depot (NZ) or
 * region (US) fetched from addressService. Buckets rows from the parsed
 * import by their `toPostCode` (NZ) or `toZipCode` (US), and stores the
 * resulting DepotBucket[] on wizard state so the downstream per-depot
 * iteration in NewImportWizard.fireImport can loop through them.
 *
 * The two special buckets from BulkImportHyper (`id === 0` unmatched,
 * `id === -1` US coverage-only) are surfaced as banners; unmatched cannot
 * be selected, coverage-only is informational. NZ routed depots the server
 * flags as having no schedules for this client (e.g. airline depots that
 * only exist for air-freight rating) render as a warning bucket that
 * cannot be ticked, so the operator can still see which rows are there.
 *
 * Mirrors homeControl.js:sortByDepot (BulkImportHyper 2985-3175).
 */
export function SelectRegionsModal({ open, state, dispatch, onBack, onNext, onCancel }: Props) {
  const auth = useAuth();
  const isUs = auth.isUsTenant || state.client?.isUsTenant || false;
  const isAu = isAuCountry(auth.countryCode);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Depot id of the Unmatched / no-service bucket being reviewed, or null.
  const [reviewDepotId, setReviewDepotId] = useState<number | null>(null);

  // depotLookup: postcode/zip -> { depotId, depotName }. Built once per
  // fetch, then used to bucket every parsed row.
  const [depotLookup, setDepotLookup] = useState<
    Record<string, { depotId: number; depotName: string; hasSchedules: boolean }>
  >({});
  const [depotList, setDepotList] = useState<Array<{ id: number; name: string }>>([]);
  // US only: set of ZIP prefixes (5-digit base) that are covered by any
  // zip polygon. Legacy homeControl.js:3105-3110 uses this to create the
  // "-1" coverage-only bucket - rows here fall back to rate-by-distance.
  const [coveredZipBases, setCoveredZipBases] = useState<Set<string>>(new Set());

  useEffect(() => {
    if (!open || !state.parsed) return;
    let cancelled = false;
    (async () => {
      setLoading(true);
      setError(null);
      try {
        if (isUs) {
          // Fetch both in parallel: assigned locations (real depot buckets)
          // + polygon coverage (coverage-only bucket).
          const [locRes, polyRes] = await Promise.all([
            addressService.getLocationsZipCodes(),
            addressService.getZipPolygons().catch(() => null),
          ]);
          if (cancelled) return;
          const lookup: Record<string, { depotId: number; depotName: string; hasSchedules: boolean }> = {};
          const list: Array<{ id: number; name: string }> = [];
          for (const loc of locRes.response.locations ?? []) {
            list.push({ id: loc.id, name: loc.name });
            for (const zip of loc.zipCodes ?? []) {
              lookup[zipBase(zip)] = {
                depotId: loc.id,
                depotName: loc.name,
                hasSchedules: true,
              };
            }
          }
          setDepotLookup(lookup);
          setDepotList(list);
          const covered = new Set<string>();
          if (polyRes) {
            for (const zone of polyRes.response.zones ?? []) {
              for (const zip of zone.zips ?? []) {
                covered.add(zipBase(zip));
              }
            }
          }
          setCoveredZipBases(covered);
        } else {
          const { response } = await addressService.getDepots(state.client?.id);
          if (cancelled) return;
          const lookup: Record<string, { depotId: number; depotName: string; hasSchedules: boolean }> = {};
          const list: Array<{ id: number; name: string }> = [];
          for (const dep of response.depots ?? []) {
            list.push({ id: dep.id, name: dep.name });
            // Older servers omit the flag; treat missing as serviced.
            const hasSchedules = dep.hasSchedules !== false;
            for (const pc of dep.postcodes ?? []) {
              // Zero-pad to 4 digits so "612" matches "0612" (Auckland
              // North Shore). Excel silently strips leading zeros on
              // upload; server-side postcode reference is canonical.
              const key = nzPostCode(pc);
              if (!key) continue;
              // The server resolves each postcode to one depot. If a
              // duplicate still arrives, keep the first claim unless the
              // newcomer is serviced and the existing one is not, so the
              // result never silently depends on response order.
              const existing = lookup[key];
              if (existing && (existing.hasSchedules || !hasSchedules)) continue;
              lookup[key] = {
                depotId: dep.id,
                depotName: dep.name,
                hasSchedules,
              };
            }
          }
          setDepotLookup(lookup);
          setDepotList(list);
          setCoveredZipBases(new Set());
        }
      } catch (e) {
        if (!cancelled) setError((e as Error).message || 'Couldn’t load depots.');
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open, isUs, state.parsed, state.client?.id]);

  // Bucket parsed rows into depots. Unmatched postcodes go into depotId=0
  // "Unmatched" bucket. Row lookup uses the mapped `toPostCode` (NZ) or
  // `toZipCode` (US, and AU whose Post Code column maps to toZipCode) column.
  const buckets: DepotBucket[] = useMemo(() => {
    if (!state.parsed) return [];
    const key = isUs || isAu ? state.mapping.toZipCode : state.mapping.toPostCode;
    if (!key) return [];
    const byId = new Map<number, DepotBucket>();
    // Only routed imports book against schedules, so only routed imports
    // treat a schedule-less depot as unimportable.
    const isRouted = state.importType === 'routed';
    const unmatched: DepotBucket = { depotId: 0, depotName: 'Unmatched', jobIndexes: [] };
    // US -1 = "Valid ZIP - Rate By Distance": covered by polygon but not
    // assigned to a real location. Legacy homeControl.js:3099-3110 creates
    // this synthetic bucket so operators can still ship those rows with
    // km-rated pricing.
    const coverageOnly: DepotBucket = {
      depotId: -1,
      depotName: 'Valid ZIP - Rate By Distance',
      jobIndexes: [],
    };
    for (let i = 0; i < state.parsed.rows.length; i++) {
      const rawValue = String(state.parsed.rows[i][key] ?? '');
      const raw = rawValue.trim();
      let lookupKey = isUs ? zipBase(raw) : nzPostCode(raw);
      let hit = depotLookup[lookupKey];
      // The row's own postcode / zip wins, except over a postcode the operator
      // accepted (NZ, below). Otherwise the Fix-step corrections only get a
      // say when the row matches no depot.
      let overridePostCode: string | null = null;
      // US (#332): fixedZips is keyed on the zip value, the same key buildJobs
      // uses to rewrite toZipCode, so a fix suggested for one row would
      // rewrite every row with that zip. When the sheet zip matches a depot,
      // pin it on the bucket so the import sends it unchanged.
      const usFix = isUs ? (state.fixedZips[rawValue] ?? state.fixedZips[raw]) : undefined;
      if (hit && usFix && usFix !== raw) overridePostCode = raw;
      if (!hit && usFix) {
        lookupKey = zipBase(usFix);
        hit = depotLookup[lookupKey];
      }
      // NZ (#332): an accepted map postcode that matches a depot wins over the
      // sheet postcode too, otherwise Accept would do nothing whenever the
      // sheet postcode already matched. An untouched suggestion only stands in
      // when the sheet postcode matches no depot (effectiveNzPostCode). The
      // bucket records it so the job is booked with the postcode it was
      // grouped by.
      const nzAlt = isUs
        ? null
        : effectiveNzPostCode(!!hit, state.fixedPostCodes[i], state.geocodeSuggestions[`pc:${i}`]);
      if (nzAlt) {
        const suggested = nzPostCode(nzAlt);
        if (depotLookup[suggested] && suggested !== lookupKey) {
          hit = depotLookup[suggested];
          overridePostCode = suggested;
        }
      }
      if (hit) {
        let b = byId.get(hit.depotId);
        if (!b) {
          b = { depotId: hit.depotId, depotName: hit.depotName, jobIndexes: [] };
          if (isRouted && !hit.hasSchedules) b.noService = true;
          byId.set(hit.depotId, b);
        }
        b.jobIndexes.push(i);
        if (overridePostCode) {
          b.postCodeOverrides = { ...b.postCodeOverrides, [i]: overridePostCode };
        }
        continue;
      }
      // US only: bucket into coverage-only when polygon covers the base zip.
      if (isUs && lookupKey && coveredZipBases.has(lookupKey)) {
        coverageOnly.jobIndexes.push(i);
        continue;
      }
      unmatched.jobIndexes.push(i);
    }
    // Legacy homeControl.js:sortByDepot only surfaces depots that actually
    // received rows - empty ones would just be clutter. Sort by name.
    const list = Array.from(byId.values()).sort((a, b) =>
      a.depotName.localeCompare(b.depotName)
    );
    if (isUs && coverageOnly.jobIndexes.length > 0) list.push(coverageOnly);
    if (unmatched.jobIndexes.length > 0) list.push(unmatched);
    return list;
  }, [
    state.parsed,
    state.mapping,
    state.importType,
    state.fixedZips,
    state.fixedPostCodes,
    state.geocodeSuggestions,
    isUs,
    isAu,
    depotLookup,
    coveredZipBases,
  ]);

  // Persist buckets onto wizard state so downstream picker + fireImport
  // can iterate them. SEED_DEPOTS pre-ticks depots the operator has not
  // seen yet (real depots and the US coverage-only bucket) but keeps the
  // existing tick state for depots already listed, so Back from the
  // schedule picker no longer re-ticks everything. Unmatched and
  // no-service buckets are never ticked.
  //
  // Keying the effect on a signature of the depot IDs (not just length) is
  // deliberate: the buckets list often mutates from [Unmatched(10 jobs)]
  // (before the depot lookup arrives) to [Auckland(10 jobs)] (after) - both
  // length 1 - so a length-only dep would skip the re-fire and Auckland
  // would never auto-tick. The per-depot cursor is positioned on Next
  // (START_PENDING_DEPOT), not here, so reopening this step never rewinds
  // to a depot that has already been imported.
  const bucketSignature = buckets
    .map(
      (b) =>
        `${b.depotId}:${b.jobIndexes.length}:${b.noService ? 'x' : ''}:${
          Object.keys(b.postCodeOverrides ?? {}).length
        }`
    )
    .join(',');
  useEffect(() => {
    if (!open) return;
    dispatch({ type: 'SEED_DEPOTS', depots: buckets });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, bucketSignature]);

  const totalRows = state.parsed?.rows.length ?? 0;
  const isSelected = (b: DepotBucket) =>
    b.depotId !== 0 && !b.noService && state.selectedRegions.has(String(b.depotId));
  const selectedCount = buckets
    .filter(isSelected)
    .reduce((sum, b) => sum + b.jobIndexes.length, 0);
  const importedByDepot = new Map<number, number>();
  for (const r of state.perDepotResults) {
    importedByDepot.set(r.depotId, (importedByDepot.get(r.depotId) ?? 0) + r.imported);
  }

  // Next needs at least one ticked depot that still has rows to import.
  const nextDisabled = selectedCount === 0 || nextPendingDepotIndex(state, 0) < 0;

  return (
    <Modal
      open={open}
      onClose={onCancel}
      title={isUs ? 'Select Regions' : 'Select Depots'}
      size="xl"
      loading={loading}
      loadingMessage={isUs ? 'Loading regions and coverage data...' : 'Loading depots...'}
      footer={
        <Group gap={0} justify="space-between" wrap="nowrap">
          <Button variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
          <Group gap={8} align="stretch" wrap="nowrap">
            <Button variant="neutral" onClick={onBack}>
              Back
            </Button>
            <Button variant="primary" onClick={onNext} disabled={nextDisabled}>
              Next
            </Button>
          </Group>
        </Group>
      }
    >
      <Box className={classes.box1}>
        {loading && (
          <Text component="p" fz="xs" ta="center" py="sm" className={classes.text1}>
            Loading {isUs ? 'regions' : 'depots'}...
          </Text>
        )}
        {error && (
          <Box bd="1px solid var(--dd-outline-variant)" bg="var(--mantine-color-red-light)" bdrs="sm" p="sm" fz="xs" c="red" className={classes.box2}>
            {error}
          </Box>
        )}
        {!loading && !error && buckets.length === 0 && (
          <Text component="p" fz="xs" ta="center" py="sm" className={classes.text1}>
            No {isUs ? 'regions' : 'depots'} to display.
          </Text>
        )}
        {!loading && !error && buckets.length > 0 && (
          <>
            <Box fz="xs" className={classes.box3}>
              {selectedCount} of {totalRows} rows selected across{' '}
              {buckets.filter(isSelected).length}{' '}
              {isUs ? 'regions' : 'depots'}.
            </Box>
            <Box className={classes.box4}>
              {buckets.map((b) => {
                const isUnmatched = b.depotId === 0;
                const isNoService = !!b.noService;
                const isDone = state.completedDepotIds.has(b.depotId);
                const key = String(b.depotId);
                const checked = !isNoService && state.selectedRegions.has(key);
                // Completed depots are locked (legacy greys them out) so the
                // per-depot cursor cannot lose track of them.
                const disabled = isUnmatched || isNoService || isDone;
                const borderClass = isUnmatched || isNoService
                  ? classes.regionWarn
                  : isDone
                    ? classes.regionDone
                    : classes.regionActive;
                // Matches legacy "(0 of N jobs imported)" format. The first
                // number is the count already imported for this depot.
                const bucketSize = b.jobIndexes.length;
                const importedCount = importedByDepot.get(b.depotId) ?? 0;
                return (
                  <div key={key} className={`${classes.div1} ${borderClass}`}>
                    <Group gap={8} justify="space-between" wrap="nowrap">
                      <label className={classes.label1}>
                        {isUnmatched || isNoService ? (
                          // Not importable, so no checkbox to fight with. The
                          // warning marks the row and View / export opens it.
                          <Text aria-hidden="true" component="span" c="orange" fw={700} ta="center" className={classes.text2}>
                            !
                          </Text>
                        ) : (
                          <Checkbox checked={checked} onChange={() => dispatch({ type: 'TOGGLE_REGION', region: key })} disabled={disabled} size="xs" />
                        )}
                        <span className={isDone ? classes.lineThrough : undefined}>
                          {b.depotName} ( {importedCount} of {bucketSize} jobs imported )
                        </span>
                      </label>
                      {(isUnmatched || isNoService) && (
                        <Button
                          variant="neutral"
                          size="sm"
                          onClick={() => setReviewDepotId(b.depotId)}
                        >
                          View / export
                        </Button>
                      )}
                    </Group>
                    {isNoService && (
                      <Text component="p" c="orange" mt={4} pl={24} className={classes.text3}>
                        This client has no service set up at this depot, so these rows
                        cannot be imported. Check the delivery addresses, or add a schedule
                        for this client at this depot.
                      </Text>
                    )}
                    {isUnmatched && (
                      <Text component="p" c="orange" mt={4} pl={24} className={classes.text3}>
                        These rows have {isUs ? 'zip codes' : 'postcodes'} that do not match any{' '}
                        {isUs ? 'region' : 'depot'} and cannot be imported. Use View / export
                        to download them, fix the source data and re-upload.
                      </Text>
                    )}
                  </div>
                );
              })}
            </Box>
          </>
        )}
      </Box>
      <UnmatchedRowsModal
        open={reviewDepotId != null}
        state={state}
        isUs={isUs}
        bucket={buckets.find((b) => b.depotId === reviewDepotId) ?? null}
        onClose={() => setReviewDepotId(null)}
      />
    </Modal>
  );
}
