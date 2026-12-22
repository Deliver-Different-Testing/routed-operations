import { useEffect, useMemo, useReducer, useState } from 'react';
import { Modal } from '../common/Modal';
import { Button } from '../common/Button';
import FileUploadZone from '../import/FileUploadZone';
import { useToast } from '../../context/ToastContext';
import { useAuth } from '../../context/AuthContext';
import { tenantMapCentre } from '../../lib/mapDefaults';
import { ApiError } from '../../services/api';
import {
  bulkImportService,
  type FailedJobDto,
  type ParsedFile,
  type StaffImportResponse,
} from '../../services/bulkImportService';
import { hasSuburbStep } from './staffImportSteps';
import { pickRowValue, refusedRowsNotice, STAFF_JOB_NUMBER_KEYS, staffReferenceRows } from './referenceCheck';
import { RowErrorTable } from './RowErrorTable';
import {
  addressService,
  type SuburbDto,
  type GeocodeAddressDto,
  type AddressDto,
} from '../../services/addressService';
import { NativeSelect, TextInput, UnstyledButton, Box, Text, SimpleGrid, Group, Stepper, Table } from '@mantine/core';
import classes from './StaffImportModal.module.css';
interface Props {
  open: boolean;
  onClose: () => void;
  onImported: () => void;
}

// -----------------------------------------------------------------------------
// State machine. Mirrors BulkImportHyper homeControl.js:4673 - one `step`
// discriminator + a few collections. `submitting` guards the async fires so
// the Next / Import button can disable while a batch call is in flight.
// -----------------------------------------------------------------------------

type Step =
  | 'upload'
  | 'preview'
  | 'fixSuburbs'
  | 'fixAddresses'
  | 'confirm'
  | 'result';

interface FlaggedSuburb {
  name: string;
  postCode: string | null;
  replace: string | null;      // corrected suburb name
}

interface FlaggedAddress {
  address: string;
  suburb: string | null;
  postCode: string | null;
  latitude: string | null;
  longitude: string | null;
  isOrigin: boolean;
}

interface State {
  step: Step;
  file: File | null;
  parsed: ParsedFile | null;
  // Backend accepts the raw row dictionaries wholesale. We keep the mutable
  // copy so Fix Suburbs / Fix Addresses can stamp corrected values in place
  // (matches BulkImportHyper's approach of writing back onto job[key]).
  rows: Record<string, string>[];
  flaggedSuburbs: FlaggedSuburb[];
  flaggedAddresses: FlaggedAddress[];
  geocodeData: GeocodeAddressDto[];
  selectedFlaggedIdx: number | null;
  result: StaffImportResponse | null;
  // Rows the client reference check would refuse, found when the file is parsed.
  referenceErrors: FailedJobDto[];
  referenceCheckFailed: boolean;
  submitting: boolean;
  error: string | null;
}

type Action =
  | { type: 'SET_REFERENCE_CHECK'; errors: FailedJobDto[]; failed: boolean }
  | { type: 'RESET' }
  | { type: 'SET_STEP'; step: Step }
  | { type: 'SET_FILE'; file: File | null }
  | { type: 'SET_PARSED'; parsed: ParsedFile }
  | { type: 'SET_FLAGGED_SUBURBS'; suburbs: FlaggedSuburb[] }
  | { type: 'SET_SUBURB_FIX'; name: string; replace: string }
  | { type: 'APPLY_SUBURB_FIXES' }
  | { type: 'SET_GEOCODE_RESULTS'; results: GeocodeAddressDto[] }
  | { type: 'SET_FLAGGED_ADDRESSES'; addresses: FlaggedAddress[] }
  | { type: 'SET_SELECTED_FLAGGED'; idx: number | null }
  | { type: 'SET_ADDRESS_COORDS'; idx: number; lat: number; lng: number }
  | { type: 'APPLY_GEOCODES' }
  | { type: 'START_SUBMIT' }
  | { type: 'SET_RESULT'; result: StaffImportResponse }
  | { type: 'SET_ERROR'; error: string | null }
  | { type: 'END_SUBMIT' };

function initialState(): State {
  return {
    step: 'upload',
    file: null,
    parsed: null,
    rows: [],
    flaggedSuburbs: [],
    flaggedAddresses: [],
    geocodeData: [],
    selectedFlaggedIdx: null,
    result: null,
    referenceErrors: [],
    referenceCheckFailed: false,
    submitting: false,
    error: null,
  };
}

function findRowKey(row: Record<string, string>, candidates: string[]): string | null {
  const lowered = candidates.map((c) => c.toLowerCase());
  for (const key of Object.keys(row)) {
    if (lowered.includes(key.toLowerCase())) return key;
  }
  return null;
}

const FROM_SUBURB_KEYS = ['FromSuburb', 'From Suburb', 'fromsuburb'];
const TO_SUBURB_KEYS = ['ToSuburb', 'To Suburb', 'tosuburb'];
const FROM_POSTCODE_KEYS = ['FromPostCode', 'From PostCode', 'frompostcode'];
const TO_POSTCODE_KEYS = ['ToPostCode', 'To PostCode', 'topostcode'];
const FROM_ADDRESS_KEYS = ['FromAddress', 'From Address', 'fromaddress'];
const TO_ADDRESS_KEYS = ['ToAddress', 'To Address', 'toaddress'];
const FROM_LAT_KEYS = ['PickUpLatitude', 'Pickup Latitude', 'pickuplatitude', 'fromLat'];
const FROM_LNG_KEYS = ['PickUpLongitude', 'Pickup Longitude', 'pickuplongitude', 'fromLng'];
const TO_LAT_KEYS = ['DeliveryLatitude', 'Delivery Latitude', 'deliverylatitude', 'toLat'];
const TO_LNG_KEYS = ['DeliveryLongitude', 'Delivery Longitude', 'deliverylongitude', 'toLng'];

function reducer(state: State, action: Action): State {
  switch (action.type) {
    case 'RESET':
      return initialState();
    case 'SET_REFERENCE_CHECK':
      return { ...state, referenceErrors: action.errors, referenceCheckFailed: action.failed };
    case 'SET_STEP':
      return { ...state, step: action.step, error: null };
    case 'SET_FILE':
      return { ...state, file: action.file, error: null };
    case 'SET_PARSED':
      return { ...state, parsed: action.parsed, rows: action.parsed.rows.map((r) => ({ ...r })) };
    case 'SET_FLAGGED_SUBURBS':
      return { ...state, flaggedSuburbs: action.suburbs };
    case 'SET_SUBURB_FIX':
      return {
        ...state,
        flaggedSuburbs: state.flaggedSuburbs.map((f) =>
          f.name === action.name ? { ...f, replace: action.replace } : f
        ),
      };
    case 'APPLY_SUBURB_FIXES': {
      // Walk every row and overwrite the flagged suburb string in place.
      // Matches homeControl.js:4886-4913.
      const rows = state.rows.map((row) => {
        const next = { ...row };
        state.flaggedSuburbs.forEach((flagged) => {
          if (!flagged.replace) return;
          const fromKey = findRowKey(next, FROM_SUBURB_KEYS);
          if (fromKey && next[fromKey] && next[fromKey].toLowerCase() === flagged.name.toLowerCase()) {
            next[fromKey] = flagged.replace;
          }
          const toKey = findRowKey(next, TO_SUBURB_KEYS);
          if (toKey && next[toKey] && next[toKey].toLowerCase() === flagged.name.toLowerCase()) {
            next[toKey] = flagged.replace;
          }
        });
        return next;
      });
      return { ...state, rows };
    }
    case 'SET_GEOCODE_RESULTS':
      return { ...state, geocodeData: [...state.geocodeData, ...action.results] };
    case 'SET_FLAGGED_ADDRESSES':
      return { ...state, flaggedAddresses: action.addresses, selectedFlaggedIdx: action.addresses.length > 0 ? 0 : null };
    case 'SET_SELECTED_FLAGGED':
      return { ...state, selectedFlaggedIdx: action.idx };
    case 'SET_ADDRESS_COORDS': {
      const next = state.flaggedAddresses.map((f, i) =>
        i === action.idx ? { ...f, latitude: String(action.lat), longitude: String(action.lng) } : f
      );
      // Also push into geocodeData so applyGeocodes finds it.
      const fixed = next[action.idx];
      const geocodeData = [
        ...state.geocodeData,
        {
          address: fixed.address,
          suburb: fixed.suburb,
          postCode: fixed.postCode,
          city: null,
          state: null,
          zipCode: null,
          latitude: String(action.lat),
          longitude: String(action.lng),
          geoType: null,
        } as GeocodeAddressDto,
      ];
      return { ...state, flaggedAddresses: next, geocodeData };
    }
    case 'APPLY_GEOCODES': {
      // Stamp lat/lng back onto each row dict using pickup/delivery column
      // names the backend already accepts. Mirrors homeControl.js:5232-5268.
      const rows = state.rows.map((row) => {
        const next = { ...row };
        const fromAddress = pickRowValue(next, FROM_ADDRESS_KEYS);
        const fromSuburb = pickRowValue(next, FROM_SUBURB_KEYS);
        const toAddress = pickRowValue(next, TO_ADDRESS_KEYS);
        const toSuburb = pickRowValue(next, TO_SUBURB_KEYS);

        if (fromAddress) {
          const g = state.geocodeData.find(
            (r) =>
              r.address && r.address.toLowerCase() === fromAddress.toLowerCase() &&
              (!fromSuburb || (r.suburb && r.suburb.toLowerCase() === fromSuburb.toLowerCase()))
          );
          if (g && g.latitude && g.longitude) {
            next['PickUpLatitude'] = String(g.latitude);
            next['PickUpLongitude'] = String(g.longitude);
          }
        }
        if (toAddress) {
          const g = state.geocodeData.find(
            (r) =>
              r.address && r.address.toLowerCase() === toAddress.toLowerCase() &&
              (!toSuburb || (r.suburb && r.suburb.toLowerCase() === toSuburb.toLowerCase()))
          );
          if (g && g.latitude && g.longitude) {
            next['DeliveryLatitude'] = String(g.latitude);
            next['DeliveryLongitude'] = String(g.longitude);
          }
        }
        return next;
      });
      return { ...state, rows };
    }
    case 'START_SUBMIT':
      return { ...state, submitting: true, error: null };
    case 'SET_RESULT':
      return { ...state, result: action.result, submitting: false };
    case 'SET_ERROR':
      return { ...state, error: action.error, submitting: false };
    case 'END_SUBMIT':
      return { ...state, submitting: false };
    default:
      return state;
  }
}

// -----------------------------------------------------------------------------
// Utility - rewrite the SQL unique-key constraint error to something the
// operator can act on. Matches homeControl.js:5302-5304.
// -----------------------------------------------------------------------------

function friendlyError(msg: string | null | undefined): string {
  if (!msg) return '-';
  if (msg.includes('UNIQUE KEY constraint') && msg.includes('ucjbNumber')) {
    return 'Job number already exists in the system';
  }
  return msg;
}

// -----------------------------------------------------------------------------
// StaffImportModal - 5-step wizard for direct-insert staff jobs. Only
// rendered when isInternal && !isUsTenant (see BulkImport.tsx). Backend gate
// (Internal + CountryCode == 'NZ') enforces the same defensively.
//
// Steps: Upload -> Preview -> Fix Suburbs -> Fix Addresses -> Confirm.
// Result view sits under `step === 'result'`.
// -----------------------------------------------------------------------------

export function StaffImportModal({ open, onClose, onImported }: Props) {
  const toast = useToast();
  const auth = useAuth();
  const suburbStep = hasSuburbStep(auth.countryCode);
  const [state, dispatch] = useReducer(reducer, undefined, initialState);
  const [suburbs, setSuburbs] = useState<SuburbDto[]>([]);
  const [suburbsLoading, setSuburbsLoading] = useState(false);
  const [geocoding, setGeocoding] = useState(false);

  const rowCount = state.rows.length;

  function handleClose() {
    dispatch({ type: 'RESET' });
    setSuburbs([]);
    onClose();
  }

  async function handleParse() {
    if (!state.file) return;
    dispatch({ type: 'START_SUBMIT' });
    try {
      const { response } = await bulkImportService.uploadFile(state.file);
      const headers = response.headers ?? [];
      // Mirror homeControl.js:4779-4786 - ClientID or ClientCode column
      // must be present. Case-insensitive; also accepts Client_ID.
      const hasClientId = headers.some((h) => {
        const l = h.toLowerCase();
        return l === 'clientid' || l === 'client_id' || l === 'clientcode';
      });
      if (!hasClientId) {
        dispatch({
          type: 'SET_ERROR',
          error: 'Staff Import requires ClientID or ClientCode column per row.',
        });
        return;
      }
      if (response.rows.length === 0) {
        dispatch({ type: 'SET_ERROR', error: 'No data rows found in the uploaded file.' });
        return;
      }
      dispatch({ type: 'SET_PARSED', parsed: response });
      // The server checks each row again at import, so a failed check here only
      // costs the early warning and does not hold the operator up.
      try {
        const { response: check } = await bulkImportService.checkReferences(staffReferenceRows(response.rows));
        const errors = (check.errors ?? []).map((e) => ({
          rowNumber: e.rowNumber,
          jobNumber: pickRowValue(response.rows[e.rowNumber - 1] ?? {}, STAFF_JOB_NUMBER_KEYS),
          error: e.error,
        }));
        dispatch({ type: 'SET_REFERENCE_CHECK', errors, failed: false });
      } catch {
        dispatch({ type: 'SET_REFERENCE_CHECK', errors: [], failed: true });
      }
      dispatch({ type: 'SET_STEP', step: 'preview' });
    } catch (e) {
      dispatch({ type: 'SET_ERROR', error: `Parse failed: ${(e as Error).message}` });
    } finally {
      dispatch({ type: 'END_SUBMIT' });
    }
  }

  // Load the suburbs reference list once we enter Fix Suburbs.
  useEffect(() => {
    if (!open) return;
    if (state.step !== 'fixSuburbs') return;
    if (suburbs.length > 0) return;
    let cancelled = false;
    (async () => {
      setSuburbsLoading(true);
      try {
        const { response } = await addressService.getSuburbs();
        if (!cancelled) setSuburbs(response.suburbs ?? []);
      } catch (e) {
        if (!cancelled) toast.show(`Couldn’t load suburbs: ${(e as Error).message}`, 'error');
      } finally {
        if (!cancelled) setSuburbsLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open, state.step, suburbs.length, toast]);

  // When suburbs land and we are on step 3, compute the flagged list.
  useEffect(() => {
    if (state.step !== 'fixSuburbs') return;
    if (suburbsLoading) return;
    if (state.flaggedSuburbs.length > 0) return;
    const knownSet = new Set(
      suburbs.map((s) => (s.name ?? '').trim().toLowerCase()).filter((n) => n.length > 0)
    );
    // If the reference list is empty (misconfigured tenant) treat every
    // suburb as fine rather than force-block the operator.
    if (knownSet.size === 0) return;
    const seen = new Set<string>();
    const flagged: FlaggedSuburb[] = [];
    state.rows.forEach((row) => {
      const from = pickRowValue(row, FROM_SUBURB_KEYS);
      const to = pickRowValue(row, TO_SUBURB_KEYS);
      const fromPc = pickRowValue(row, FROM_POSTCODE_KEYS);
      const toPc = pickRowValue(row, TO_POSTCODE_KEYS);
      const consider = [
        { name: from, postCode: fromPc },
        { name: to, postCode: toPc },
      ];
      consider.forEach((s) => {
        if (!s.name) return;
        const key = `${s.name.toLowerCase()}|${(s.postCode ?? '').toLowerCase()}`;
        if (seen.has(key)) return;
        seen.add(key);
        if (!knownSet.has(s.name.trim().toLowerCase())) {
          flagged.push({ name: s.name, postCode: s.postCode, replace: null });
        }
      });
    });
    if (flagged.length > 0) {
      dispatch({ type: 'SET_FLAGGED_SUBURBS', suburbs: flagged });
    }
  }, [state.step, state.rows, state.flaggedSuburbs.length, suburbs, suburbsLoading]);

  // Fix Addresses: batch-geocode when we land on step 4.
  useEffect(() => {
    if (!open) return;
    if (state.step !== 'fixAddresses') return;
    if (state.geocodeData.length > 0) return;
    if (state.rows.length === 0) return;

    // Build the unique from + to address list (only for rows missing lat/lng).
    const seen = new Set<string>();
    const addresses: AddressDto[] = [];
    state.rows.forEach((row) => {
      const fromAddress = pickRowValue(row, FROM_ADDRESS_KEYS);
      const fromSuburb = pickRowValue(row, FROM_SUBURB_KEYS);
      const fromPostCode = pickRowValue(row, FROM_POSTCODE_KEYS);
      const fromLat = pickRowValue(row, FROM_LAT_KEYS);
      const fromLng = pickRowValue(row, FROM_LNG_KEYS);
      if (fromAddress && (!fromLat || !fromLng)) {
        const key = `${fromAddress}|${fromSuburb ?? ''}|${fromPostCode ?? ''}`.toLowerCase();
        if (!seen.has(key)) {
          seen.add(key);
          addresses.push({ address: fromAddress, suburb: fromSuburb, postCode: fromPostCode });
        }
      }
      const toAddress = pickRowValue(row, TO_ADDRESS_KEYS);
      const toSuburb = pickRowValue(row, TO_SUBURB_KEYS);
      const toPostCode = pickRowValue(row, TO_POSTCODE_KEYS);
      const toLat = pickRowValue(row, TO_LAT_KEYS);
      const toLng = pickRowValue(row, TO_LNG_KEYS);
      if (toAddress && (!toLat || !toLng)) {
        const key = `${toAddress}|${toSuburb ?? ''}|${toPostCode ?? ''}`.toLowerCase();
        if (!seen.has(key)) {
          seen.add(key);
          addresses.push({ address: toAddress, suburb: toSuburb, postCode: toPostCode });
        }
      }
    });

    if (addresses.length === 0) {
      // Nothing to geocode; no flags either.
      dispatch({ type: 'SET_FLAGGED_ADDRESSES', addresses: [] });
      return;
    }

    let cancelled = false;
    (async () => {
      setGeocoding(true);
      try {
        const { response } = await addressService.geocode({ addresses });
        if (cancelled) return;
        const results = response.addresses ?? [];
        dispatch({ type: 'SET_GEOCODE_RESULTS', results });
        // Flag anything that came back without lat/lng.
        const flags: FlaggedAddress[] = [];
        addresses.forEach((a) => {
          const found = results.find(
            (r) =>
              r.address && a.address && r.address.toLowerCase() === a.address.toLowerCase() &&
              (!a.suburb || (r.suburb && r.suburb.toLowerCase() === a.suburb.toLowerCase()))
          );
          if (!found || !found.latitude || !found.longitude) {
            flags.push({
              address: a.address,
              suburb: a.suburb ?? null,
              postCode: a.postCode ?? null,
              latitude: found?.latitude ?? null,
              longitude: found?.longitude ?? null,
              isOrigin: false,
            });
          }
        });
        dispatch({ type: 'SET_FLAGGED_ADDRESSES', addresses: flags });
      } catch (e) {
        if (!cancelled) toast.show(`Geocode failed: ${(e as Error).message}`, 'error');
      } finally {
        if (!cancelled) setGeocoding(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open, state.step, state.rows, state.geocodeData.length, toast]);

  const suburbsUnfixed = useMemo(
    () => state.flaggedSuburbs.filter((f) => !f.replace).length,
    [state.flaggedSuburbs]
  );

  const addressesUnfixed = useMemo(
    () => state.flaggedAddresses.filter((f) => !f.latitude || !f.longitude).length,
    [state.flaggedAddresses]
  );

  async function fireImport() {
    dispatch({ type: 'START_SUBMIT' });
    try {
      // Apply geocoded coordinates to a fresh copy of the rows before
      // submitting. The reducer's APPLY_GEOCODES exists for state parity /
      // debugging but we recompute here so the payload is guaranteed to see
      // the latest geocodeData without a re-render round-trip.
      const rowsWithCoords = state.rows.map((row) => {
        const next = { ...row };
        const fromAddress = pickRowValue(next, FROM_ADDRESS_KEYS);
        const fromSuburb = pickRowValue(next, FROM_SUBURB_KEYS);
        const toAddress = pickRowValue(next, TO_ADDRESS_KEYS);
        const toSuburb = pickRowValue(next, TO_SUBURB_KEYS);
        if (fromAddress) {
          const g = state.geocodeData.find(
            (r) =>
              r.address && r.address.toLowerCase() === fromAddress.toLowerCase() &&
              (!fromSuburb || (r.suburb && r.suburb.toLowerCase() === fromSuburb.toLowerCase()))
          );
          if (g && g.latitude && g.longitude) {
            next['PickUpLatitude'] = String(g.latitude);
            next['PickUpLongitude'] = String(g.longitude);
          }
        }
        if (toAddress) {
          const g = state.geocodeData.find(
            (r) =>
              r.address && r.address.toLowerCase() === toAddress.toLowerCase() &&
              (!toSuburb || (r.suburb && r.suburb.toLowerCase() === toSuburb.toLowerCase()))
          );
          if (g && g.latitude && g.longitude) {
            next['DeliveryLatitude'] = String(g.latitude);
            next['DeliveryLongitude'] = String(g.longitude);
          }
        }
        return next;
      });

      const { response } = await bulkImportService.staffImport(
        rowsWithCoords as unknown as Array<Record<string, unknown>>
      );
      dispatch({ type: 'SET_RESULT', result: response });
      dispatch({ type: 'SET_STEP', step: 'result' });
      const msg = response.messages?.[0]?.message;
      if (response.success) {
        if (response.failedCount > 0) {
          toast.show(`Imported ${response.successCount} jobs. ${response.failedCount} failed, see the table for why.`, 'warning');
        } else {
          toast.show(msg ?? `Imported ${response.successCount} jobs.`, 'success');
        }
        onImported();
      } else {
        toast.show(msg ?? 'Staff import completed with errors.', 'warning');
      }
    } catch (e) {
      // With no row landing the server answers 400, and the body still carries
      // each row's reason. Anything else has no rows to show.
      const body = e instanceof ApiError ? (e.body as StaffImportResponse | null) : null;
      if (body?.failedJobs?.length) {
        dispatch({ type: 'SET_RESULT', result: body });
        dispatch({ type: 'SET_STEP', step: 'result' });
        toast.show(`No jobs were imported. ${body.failedCount} failed, see the table for why.`, 'warning');
      } else {
        dispatch({ type: 'SET_ERROR', error: `Staff import failed: ${(e as Error).message}` });
      }
    } finally {
      dispatch({ type: 'END_SUBMIT' });
    }
  }

  // Step wizard mapping. `result` reuses the confirm step slot in the strip.
  const stepLabels = suburbStep
    ? ['Upload', 'Preview', 'Fix Suburbs', 'Fix Addresses', 'Confirm']
    : ['Upload', 'Preview', 'Fix Addresses', 'Confirm'];
  const stepIndex: Record<Step, number> = suburbStep
    ? { upload: 1, preview: 2, fixSuburbs: 3, fixAddresses: 4, confirm: 5, result: 5 }
    : { upload: 1, preview: 2, fixSuburbs: 2, fixAddresses: 3, confirm: 4, result: 4 };

  const previewHeaders = state.parsed?.headers ?? [];
  const previewRows = state.rows.slice(0, 50);
  const refusedCount = state.referenceErrors.length;
  const importableCount = rowCount - refusedCount;

  // Detect legacy field names so we can hint at how they map on the server.
  const legacyFields = useMemo(() => {
    const legacy = ['DeliveryDate', 'ContactName', 'CompanyName', 'Items', 'Email', 'Mobile', 'RemoteScreen', 'fromLat', 'fromLng', 'toLat', 'toLng'];
    return previewHeaders.filter((h) => legacy.some((l) => l.toLowerCase() === h.toLowerCase()));
  }, [previewHeaders]);

  const activeFlagged =
    state.selectedFlaggedIdx != null ? state.flaggedAddresses[state.selectedFlaggedIdx] : null;

  return (
    <Modal
      open={open}
      onClose={handleClose}
      title="Staff Import - Direct to Live Table"
      size="4xl"
      footer={renderFooter()}
    >
      <Box className={classes.box1}>
        <Stepper active={stepIndex[state.step] - 1} size="xs" allowNextStepsSelect={false} aria-label="Import steps">
          {stepLabels.map((l) => <Stepper.Step key={l} label={l} />)}
        </Stepper>

        {state.error && (
          <Box p={8} bg="var(--mantine-color-red-light)" bd="1px solid var(--dd-outline-variant)" bdrs="sm" fz="xs" c="red" className={classes.box2}>
            {state.error}
          </Box>
        )}

        {state.step === 'upload' && renderUpload()}
        {state.step === 'preview' && renderPreview()}
        {state.step === 'fixSuburbs' && renderFixSuburbs()}
        {state.step === 'fixAddresses' && renderFixAddresses()}
        {state.step === 'confirm' && renderConfirm()}
        {state.step === 'result' && renderResult()}
      </Box>
    </Modal>
  );

  // ---------------------------------------------------------------------------
  // View renderers. Kept as inner functions so they close over dispatch /
  // state without extra prop plumbing (five short views, one modal).
  // ---------------------------------------------------------------------------

  function renderUpload() {
    return (
      <Box className={classes.box3}>
        <Box p={8} bg="var(--mantine-color-orange-light)" bd="1px solid var(--dd-outline-variant)" bdrs="sm" fz="xs" className={classes.box4}>
          <strong>Staff Import Mode:</strong> This wizard reads data from the
          spreadsheet and inserts directly into the live job table (tucJob).
          Each row must contain a <code>ClientID</code> or{' '}
          <code>ClientCode</code> column. Job number auto-generates when
          blank or set to <code>AUTOGENERATE</code>.
        </Box>
        <div>
          <label className={classes.label1}>
            Import File
          </label>
          <FileUploadZone
            onFileSelected={(f) => dispatch({ type: 'SET_FILE', file: f })}
            fileName={state.file?.name ?? null}
            fileSize={state.file?.size ?? null}
            isLoading={state.submitting}
            disabled={state.submitting}
          />
        </div>
      </Box>
    );
  }

  function renderPreview() {
    return (
      <Box className={classes.box3}>
        <Text component="p" fz="xs" className={classes.text1}>
          Parsed {rowCount} row{rowCount === 1 ? '' : 's'}. Showing first{' '}
          {previewRows.length}.
        </Text>
        {refusedCount > 0 && (
          <Box className={classes.box5}>
            <Box
              data-testid="staff-reference-notice"
              p={8} bg="var(--mantine-color-red-light)" bd="1px solid var(--dd-outline-variant)" bdrs="sm" fz="xs" c="red" className={classes.box2}
            >
              {refusedRowsNotice(refusedCount, rowCount)}
            </Box>
            <RowErrorTable rows={state.referenceErrors} testId="staff-reference-errors" />
          </Box>
        )}
        {state.referenceCheckFailed && (
          <Box
            data-testid="staff-reference-check-failed"
            p={8} bg="var(--mantine-color-orange-light)" bd="1px solid var(--dd-outline-variant)" bdrs="sm" fz="xs" className={classes.box4}
          >
            Couldn’t check client references. They will be checked again when the file imports, and any refused row will be listed then.
          </Box>
        )}
        {legacyFields.length > 0 && (
          <Box p={8} bd="1px solid var(--dd-outline-variant)" bdrs="sm" className={classes.box6}>
            <strong>Legacy field names detected:</strong> {legacyFields.join(', ')}. These
            will be mapped on the server (e.g. <code>DeliveryDate</code> -&gt;{' '}
            <code>BookDate</code>, <code>ContactName</code> -&gt; <code>FromContact</code>).
          </Box>
        )}
        <Box bd="1px solid var(--dd-outline-variant)" bdrs="sm" className={classes.box7}>
          <Table className={classes.table1}>
            <Table.Thead className={classes.thead1}>
              <Table.Tr>
                {previewHeaders.map((h) => (
                  <Table.Th key={h} className={classes.th1}>
                    {h}
                  </Table.Th>
                ))}
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {previewRows.map((r, i) => (
                <Table.Tr key={i} className={classes.tr1}>
                  {previewHeaders.map((h) => (
                    <Table.Td key={h} className={classes.td1}>
                      {String(r[h] ?? '')}
                    </Table.Td>
                  ))}
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        </Box>
      </Box>
    );
  }

  function renderFixSuburbs() {
    return (
      <Box className={classes.box8}>
        {suburbsLoading && (
          <Text component="p" fz="xs" ta="center" py="sm" className={classes.text2}>
            Loading suburbs reference list...
          </Text>
        )}
        {!suburbsLoading && state.flaggedSuburbs.length === 0 && (
          <Box fz="sm" c="green" bg="var(--mantine-color-green-light)" bd="1px solid var(--dd-outline-variant)" bdrs="sm" px="sm" py={8} ta="center" className={classes.box9}>
            Suburbs seems OK.
          </Box>
        )}
        {!suburbsLoading && state.flaggedSuburbs.length > 0 && (
          <Box className={classes.box3}>
            <Text component="p" fz="xs" className={classes.text2}>
              The following suburbs were not found in the reference list. Pick a valid
              replacement for each - all rows containing the flagged value will be updated.
            </Text>
            {state.flaggedSuburbs.map((flagged) => (
              <SimpleGrid key={flagged.name} cols={2} spacing="sm" className={classes.simplegrid1}>
                <Box bd="1px solid var(--dd-outline-variant)" bg="var(--mantine-color-orange-light)" bdrs="sm" px={8} py={6} fz="sm" className={classes.box10}>
                  {flagged.name}
                  {flagged.postCode && (
                    <Text component="span" ml={4} className={classes.text2}>({flagged.postCode})</Text>
                  )}
                </Box>
                <NativeSelect value={flagged.replace ?? ''} onChange={(e) =>
                    dispatch({
                      type: 'SET_SUBURB_FIX',
                      name: flagged.name,
                      replace: e.target.value,
                    })
                  } size="sm" w="100%">
                  <option value="">Choose Suburb...</option>
                  {suburbs.map((s) => (
                    <option key={s.id} value={s.name}>
                      {s.name}
                      {s.postCode ? ` (${s.postCode})` : ''}
                    </option>
                  ))}
                </NativeSelect>
              </SimpleGrid>
            ))}
          </Box>
        )}
      </Box>
    );
  }

  function renderFixAddresses() {
    return (
      <Box className={classes.box11}>
        {geocoding && (
          <Text component="p" fz="xs" ta="center" py="sm" className={classes.text2}>Geocoding addresses...</Text>
        )}
        {!geocoding && state.flaggedAddresses.length === 0 && (
          <Box fz="sm" c="green" bg="var(--mantine-color-green-light)" bd="1px solid var(--dd-outline-variant)" bdrs="sm" px="sm" py={8} ta="center" className={classes.box9}>
            Addresses seems OK.
          </Box>
        )}
        {!geocoding && addressesUnfixed > 0 && (
          <Box fz="xs" c="orange" bg="var(--mantine-color-orange-light)" bd="1px solid var(--dd-outline-variant)" bdrs="sm" px="sm" py={8} mb={8} className={classes.box12}>
            {addressesUnfixed} address{addressesUnfixed === 1 ? '' : 'es'} still without
            coordinates. You may proceed - the row will be inserted with empty coordinates
            and can be geocoded later.
          </Box>
        )}
        {!geocoding && state.flaggedAddresses.length > 0 && (
          <SimpleGrid cols={2} spacing="md">
            <Box pr={8} className={classes.box13}>
              <Text component="p" fz="xs" mb={4} className={classes.text1}>
                {state.flaggedAddresses.length} flagged address
                {state.flaggedAddresses.length === 1 ? '' : 'es'}. Click one to edit.
              </Text>
              {state.flaggedAddresses.map((f, i) => {
                const fixed = f.latitude && f.longitude;
                return (
                  <UnstyledButton
                    key={i}
                    type="button"
                    onClick={() => dispatch({ type: 'SET_SELECTED_FLAGGED', idx: i })}
                    className={`${classes.el1} ${ state.selectedFlaggedIdx === i ? classes.el2 : fixed ? classes.el3 : classes.el4 }`}
                  >
                    {[f.address, f.suburb, f.postCode].filter(Boolean).join(', ')}
                  </UnstyledButton>
                );
              })}
            </Box>
            <Box className={classes.box3}>
              {activeFlagged ? (
                <StaffAddressEditor
                  address={activeFlagged}
                  isUsTenant={auth.isUsTenant || false}
                  googleMapsKey={
                    (typeof window !== 'undefined' && window.__APP_USER__?.googleMapsKey) || null
                  }
                  onSave={(lat, lng) => {
                    if (state.selectedFlaggedIdx == null) return;
                    dispatch({
                      type: 'SET_ADDRESS_COORDS',
                      idx: state.selectedFlaggedIdx,
                      lat,
                      lng,
                    });
                    toast.show('Location updated.', 'success');
                  }}
                />
              ) : (
                <Group gap={0} justify="center" wrap="nowrap" bd="1px solid var(--dd-outline-variant)" bdrs="sm" p={24} ta="center" fz="xs" h="100%" className={classes.group1}>
                  Select a flagged address to fix.
                </Group>
              )}
            </Box>
          </SimpleGrid>
        )}
      </Box>
    );
  }

  function renderConfirm() {
    return (
      <Box className={classes.box1}>
        <Box p="sm" bg="var(--mantine-color-orange-light)" bd="1px solid var(--dd-outline-variant)" bdrs="sm" fz="sm" className={classes.box4}>
          <strong>Confirm Staff Import.</strong> {importableCount} row{importableCount === 1 ? '' : 's'} will
          be imported directly into the live job table (<code>tucJob</code>). This bypasses
          the normal wizard validation and cannot be undone. Are you sure you want to proceed?
        </Box>
        <ul className={classes.ul1}>
          <li>Total rows: {rowCount}</li>
          {refusedCount > 0 && <li>Rows that will be refused: {refusedCount}</li>}
          <li>
            Suburb corrections applied:{' '}
            {state.flaggedSuburbs.filter((f) => f.replace).length}
          </li>
          <li>
            Address coordinates fixed:{' '}
            {state.flaggedAddresses.filter((f) => f.latitude && f.longitude).length} of{' '}
            {state.flaggedAddresses.length}
          </li>
        </ul>
      </Box>
    );
  }

  function renderResult() {
    const r = state.result;
    if (!r) return null;
    return (
      <Box className={classes.box3}>
        <div
          className={`${classes.div1} ${ r.failedCount === 0 ? classes.div2 : classes.div3 }`}
        >
          <strong>Import complete.</strong> {r.successCount} succeeded, {r.failedCount} failed.
        </div>
        {/* UC #1194: booked rows whose delivery note was not saved. Counted as succeeded. */}
        {(r.warnings ?? []).map((w, i) => (
          <Text key={i} component="p" fz="xs" c="orange" m={0} data-testid="staff-result-warning">
            {w}
          </Text>
        ))}
        {r.failedJobs.length > 0 && (
          <RowErrorTable
            testId="staff-result-errors"
            rows={r.failedJobs.map((fj: FailedJobDto) => ({ ...fj, error: friendlyError(fj.error) }))}
          />
        )}
      </Box>
    );
  }

  function renderFooter() {
    // Distinct footer per step: Back / Cancel + step-specific primary action.
    if (state.step === 'upload') {
      return (
        <Group gap={0} justify="space-between" wrap="nowrap">
          <Button variant="ghost" onClick={handleClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            onClick={handleParse}
            disabled={!state.file || state.submitting}
          >
            {state.submitting ? 'Parsing...' : 'Parse File'}
          </Button>
        </Group>
      );
    }
    if (state.step === 'preview') {
      return (
        <Group gap={0} justify="space-between" wrap="nowrap">
          <Button variant="ghost" onClick={handleClose}>
            Cancel
          </Button>
          <Group gap={8} align="stretch" wrap="nowrap">
            <Button variant="neutral" onClick={() => dispatch({ type: 'SET_STEP', step: 'upload' })}>
              Back
            </Button>
            <Button
              variant="primary"
              disabled={rowCount > 0 && importableCount <= 0}
              onClick={() => dispatch({ type: 'SET_STEP', step: suburbStep ? 'fixSuburbs' : 'fixAddresses' })}
            >
              Next
            </Button>
          </Group>
        </Group>
      );
    }
    if (state.step === 'fixSuburbs') {
      return (
        <Group gap={0} justify="space-between" wrap="nowrap">
          <Button variant="ghost" onClick={handleClose}>
            Cancel
          </Button>
          <Group gap={8} align="stretch" wrap="nowrap">
            <Button variant="neutral" onClick={() => dispatch({ type: 'SET_STEP', step: 'preview' })}>
              Back
            </Button>
            <Button
              variant="primary"
              disabled={suburbsUnfixed > 0}
              onClick={() => {
                if (suburbsUnfixed === 0) {
                  dispatch({ type: 'APPLY_SUBURB_FIXES' });
                  dispatch({ type: 'SET_STEP', step: 'fixAddresses' });
                }
              }}
            >
              {suburbsUnfixed > 0 ? `Fix ${suburbsUnfixed} remaining` : 'Next'}
            </Button>
          </Group>
        </Group>
      );
    }
    if (state.step === 'fixAddresses') {
      return (
        <Group gap={0} justify="space-between" wrap="nowrap">
          <Button variant="ghost" onClick={handleClose}>
            Cancel
          </Button>
          <Group gap={8} align="stretch" wrap="nowrap">
            <Button variant="neutral" onClick={() => dispatch({ type: 'SET_STEP', step: suburbStep ? 'fixSuburbs' : 'preview' })}>
              Back
            </Button>
            <Button variant="primary" onClick={() => dispatch({ type: 'SET_STEP', step: 'confirm' })}>
              Next
            </Button>
          </Group>
        </Group>
      );
    }
    if (state.step === 'confirm') {
      return (
        <Group gap={0} justify="space-between" wrap="nowrap">
          <Button variant="ghost" onClick={handleClose}>
            Cancel
          </Button>
          <Group gap={8} align="stretch" wrap="nowrap">
            <Button variant="neutral" onClick={() => dispatch({ type: 'SET_STEP', step: 'fixAddresses' })}>
              Back
            </Button>
            <Button
              variant="warning"
              onClick={fireImport}
              disabled={state.submitting || importableCount <= 0}
            >
              {state.submitting ? 'Importing...' : `Import ${importableCount} Jobs`}
            </Button>
          </Group>
        </Group>
      );
    }
    // Result footer.
    return (
      <Group gap={0} align="stretch" justify="flex-end" wrap="nowrap">
        <Button variant="primary" onClick={handleClose}>
          Close
        </Button>
      </Group>
    );
  }
}

// -----------------------------------------------------------------------------
// StaffAddressEditor - simplified per-address coordinate editor. Uses the
// same Google Maps pane pattern as FixAddressesModal.tsx (dynamic import so
// the map bundle only loads when needed), degrading to a lat/lng input pair
// when the key or package are absent.
//
// Design call: rather than porting the AngularJS ng-map + Places widgets
// wholesale, we reuse the vis.gl/react-google-maps click-and-drag flow that
// FixAddressesModal already ships. Feature parity with Hyper is close
// enough - operator can click the map or drag the marker to place a pin;
// autocomplete search remains a manual lat/lng entry fallback.
// -----------------------------------------------------------------------------

interface EditorProps {
  address: FlaggedAddress;
  isUsTenant: boolean;
  googleMapsKey: string | null;
  onSave: (lat: number, lng: number) => void;
}

function StaffAddressEditor({ address, isUsTenant, googleMapsKey, onSave }: EditorProps) {
  const [MapModule, setMapModule] = useState<any | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [manualLat, setManualLat] = useState(address.latitude ?? '');
  const [manualLng, setManualLng] = useState(address.longitude ?? '');

  useEffect(() => {
    setManualLat(address.latitude ?? '');
    setManualLng(address.longitude ?? '');
  }, [address]);

  useEffect(() => {
    if (!googleMapsKey) return;
    let cancelled = false;
    (async () => {
      try {
        const mod = await import('@vis.gl/react-google-maps');
        if (!cancelled) setMapModule(mod);
      } catch (e) {
        if (!cancelled) setLoadError((e as Error).message);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [googleMapsKey]);

  const canRenderMap = !!googleMapsKey && !!MapModule && !loadError;

  if (!canRenderMap) {
    return (
      <Box bd="1px solid var(--dd-outline-variant)" bdrs="sm" p="sm" className={classes.box14}>
        <Text component="p" c="orange" className={classes.text3}>
          {googleMapsKey
            ? 'Map failed to load. Enter coordinates manually.'
            : 'Google Maps API key not configured. Enter coordinates manually.'}
        </Text>
        <label className={classes.label2}>
          Latitude
          <TextInput type="text" value={manualLat} onChange={(e) => setManualLat(e.target.value)} size="xs" w="100%" mt={2} />
        </label>
        <label className={classes.label2}>
          Longitude
          <TextInput type="text" value={manualLng} onChange={(e) => setManualLng(e.target.value)} size="xs" w="100%" mt={2} />
        </label>
        <Button
          variant="primary"
          size="sm"
          onClick={() => {
            const la = Number(manualLat);
            const ln = Number(manualLng);
            if (!Number.isFinite(la) || !Number.isFinite(ln)) return;
            onSave(la, ln);
          }}
        >
          Save Coordinates
        </Button>
      </Box>
    );
  }

  const { APIProvider, Map, AdvancedMarker } = MapModule;
  const fallback = tenantMapCentre(isUsTenant);
  const lat = address.latitude ? Number(address.latitude) : null;
  const lng = address.longitude ? Number(address.longitude) : null;
  const centre = { lat: lat ?? fallback.lat, lng: lng ?? fallback.lng };
  return (
    <Box h={256} bdrs="sm" bd="1px solid var(--dd-outline-variant)" className={classes.box15}>
      <APIProvider apiKey={googleMapsKey}>
        <Map
          mapId="staff-import-fix-address"
          defaultCenter={centre}
          defaultZoom={14}
          gestureHandling="greedy"
          onClick={(e: any) => {
            if (e?.detail?.latLng) {
              onSave(e.detail.latLng.lat, e.detail.latLng.lng);
            }
          }}
        >
          {lat != null && lng != null && (
            <AdvancedMarker
              position={{ lat, lng }}
              draggable
              onDragEnd={(e: any) => {
                const p = e?.latLng;
                if (!p) return;
                const la = typeof p.lat === 'function' ? p.lat() : p.lat;
                const ln = typeof p.lng === 'function' ? p.lng() : p.lng;
                onSave(la, ln);
              }}
            />
          )}
        </Map>
      </APIProvider>
    </Box>
  );
}

