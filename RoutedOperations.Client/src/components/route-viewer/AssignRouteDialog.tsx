import { useEffect, useRef, useState } from 'react';
import { LoadingState } from '../common/LoadingState';
import { Radio, TextInput, Group, Text, Box } from '@mantine/core';
import { Modal } from '../common/Modal';
import { Button } from '../common/Button';
import { useAuth } from '../../context/AuthContext';
import { routeViewerService } from '../../services/routeViewerService';
import { formatAssignmentToast, type AssignmentOutcome } from '../../lib/assignmentToast';
import { ApiError } from '../../services/api';
import classes from './AssignRouteDialog.module.css';

// Route Viewer Assign Route dialog (master Section 13.1 + P6). Unified
// 3-way picker: Courier / Agent / Network Partner. NP users see courier
// only. Typeahead is debounced 250ms with an anti-race `searchToken`
// (rapid typing does not let an earlier response overwrite a later one).
//
// The assign endpoint currently accepts either courierId / agentId /
// npAgentId - the picker fills exactly one and clears the others so
// there is no ambiguity server-side. Success callback receives the
// human-readable rollup ("Assigned Kerran Tetley to 12 jobs on run
// #204") which the caller toasts.
//
// Bucket search endpoints:
//   Courier  -> GET /runviewer/couriers/search?q=            (legacy,
//               NP-scoped server-side; returns { courierId, code, name })
//   Agent/NP -> GET /runviewer/jobs/{jobId}/assignable-targets/agents
//               ?q=&isNetworkPartner=&limit=  (returns { id, name, hint })
//
// The agent endpoint needs an anchor jobId for its NP scope guard.
// Callers that open the dialog from a job context (RvJobContextMenu)
// pass `anchorJobId`; callers with only a run in hand (RvRunContextMenu)
// leave it undefined, and we pass 0 - the scope guard no-ops for admin
// scope, and admin is the only scope that ever sees the Agent + NP tabs
// (NP users are locked to the courier-only variant just below).

interface Props {
  /** tucJob.UcjbId list pre-filtered by the caller. This is the
   *  legacy Run Viewer pattern (assignRouteDialogController.js: dialog
   *  is dumb, caller owns scope). Refactored 2026-09-18 out of the
   *  fetch-at-submit-with-hardcoded-Combined shape after George's
   *  Medical-Prod report - see lib/runViewerViewMode.ts. Callers must
   *  ensure ids are non-zero (assign endpoint keys off ucjbID and
   *  rejects 0s server-side). Empty list surfaces an inline error. */
  jobIds: number[];
  /** Human label used in the success toast: "run #204", "Job P123LHP",
   *  "12 selected jobs", etc. Whatever reads well in the toast. */
  runLabel: string;
  /** Optional anchor job id used by the Agent + NP search endpoint's
   *  NP scope guard. Callers with a selected job (job context menu)
   *  should pass it; run-scoped callers can omit and we default to 0. */
  anchorJobId?: number;
  /** #816: courier-only picker for the run menu's Pre-assign / Re-assign.
   *  The dialog does not assign jobs; it hands the picked courier's code
   *  to `onPick`, which returns the success summary. A thrown error (for
   *  example the SP's "not a current courier") shows inline. */
  courierAction?: {
    title: string;
    submitLabel: string;
    onPick: (courierCode: string) => Promise<string>;
  };
  onClose: () => void;
  /** `kind` is 'warning' when no job was assigned (every job skipped), so
   *  the caller does not show it as a success. Undefined otherwise. */
  onSuccess: (summary: string, kind?: 'warning') => void;
}

type Bucket = 'courier' | 'agent' | 'np';

type AssignRouteResult = Awaited<ReturnType<typeof routeViewerService.assignRoute>>;

/** The dialog's success / warning text for an assign result, or the error
 *  to show when every job failed. Shared with the Route Viewer inline
 *  courier picker (RvAssignCell via useRunAssign / RvJobDetail) so a cell
 *  pick reads exactly like the same assign made through this dialog. */
export function summarizeAssignResult(
  result: AssignRouteResult,
  { bucket, pickedLabel, jobCount, runLabel }: { bucket: Bucket; pickedLabel: string; jobCount: number; runLabel: string },
): { error: string } | { summary: string; kind?: 'warning' } {
  const label = bucket === 'courier' ? 'courier' : bucket === 'agent' ? 'agent' : 'network partner';
  if (result.failed > 0 && result.succeeded === 0) {
    // Every job failed - surface the first error verbatim so the
    // operator can act (FK violations, scope guard rejects, etc.).
    return { error: result.errors[0] ?? `All ${result.failed} jobs failed to assign.` };
  }
  // Cheetah R1: a courier assign that took jobs off another driver, or
  // skipped completed jobs, says so ("Moved 3 jobs from 22 to 2.").
  // F3: a job that failed after it came off the old driver is named.
  // M8: an Agent / NP assign names the jobs the proc refused (picked up,
  // done, void, inactive partner) the same way, with the partner's name.
  const summary = (result.moved ?? 0) > 0 || (result.rejected?.length ?? 0) > 0
    || (result.failedJobs?.length ?? 0) > 0
    ? formatAssignmentToast(bucket === 'courier' ? result : { ...result, targetCode: result.targetCode ?? pickedLabel })
    : result.failed > 0
    ? `Assigned ${pickedLabel} as ${label} to ${result.succeeded} of ${jobCount} jobs on ${runLabel} (${result.failed} failed).`
    : `Assigned ${pickedLabel} as ${label} to ${runLabel} (${result.succeeded} jobs).`;
  return { summary, kind: result.succeeded === 0 ? 'warning' : undefined };
}

/** Message for a thrown assign call. */
export function assignErrorMessage(e: unknown): string {
  // F3: when every job failed the server answers 500 with the result in
  // the body; name the jobs now on nobody's phone instead of "HTTP 500".
  const body = e instanceof ApiError ? (e.body as { response?: AssignmentOutcome } | null) : null;
  return body?.response?.failedJobs?.length ? formatAssignmentToast(body.response) : (e as Error).message;
}

/** Label the courier picker shows for a courier, also the name used in the
 *  assign summary. Legacy tenants (medical-prod in particular) have couriers
 *  with a null tucCourier.Code - render just the name so we don't emit
 *  "George Test (null)". */
export function courierPickerLabel(c: { name: string; code: string | null }): string {
  return c.code ? `${c.name} (${c.code})` : c.name;
}

interface PickerRow {
  id: number;
  label: string;
  subtitle?: string;
  code?: string | null;
}

export function AssignRouteDialog({ jobIds, runLabel, anchorJobId, courierAction, onClose, onSuccess }: Props) {
  const user = useAuth();
  const [bucket, setBucket] = useState<Bucket>('courier');
  const [query, setQuery] = useState('');
  const [rows, setRows] = useState<PickerRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [picked, setPicked] = useState<PickerRow | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const tokenRef = useRef(0);
  const debounceRef = useRef<number | null>(null);

  // NP users (and the courier-only run actions) are locked to the
  // courier picker.
  const availableBuckets: Bucket[] = user.isNetworkPartner || courierAction
    ? ['courier']
    : ['courier', 'agent', 'np'];

  useEffect(() => {
    if (debounceRef.current) window.clearTimeout(debounceRef.current);
    debounceRef.current = window.setTimeout(() => runSearch(query), 250);
    return () => { if (debounceRef.current) window.clearTimeout(debounceRef.current); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, bucket]);

  const runSearch = async (q: string) => {
    const token = ++tokenRef.current;
    setLoading(true);
    setError(null);
    try {
      let nextRows: PickerRow[];
      if (bucket === 'courier') {
        const results = await routeViewerService.searchCouriers(q);
        if (tokenRef.current !== token) return;
        nextRows = results.map((c) => ({
          id: c.courierId,
          label: courierPickerLabel(c),
          code: c.code,
        }));
      } else {
        // Agent + NP share one endpoint distinguished by the
        // isNetworkPartner flag. Backend requires an anchor jobId for
        // its NP scope guard; run-only callers pass 0 which is a no-op
        // for admin scope (see Props.anchorJobId).
        const isNp = bucket === 'np';
        const results = await routeViewerService.searchAgents(
          anchorJobId ?? 0,
          q,
          isNp,
          200,
        );
        if (tokenRef.current !== token) return;
        nextRows = results.map((a) => ({
          id: a.id,
          label: a.name ?? `#${a.id}`,
          subtitle: a.hint ?? undefined,
        }));
      }
      setRows(nextRows);
    } catch (e) {
      if (tokenRef.current === token) setError((e as Error).message);
    } finally {
      if (tokenRef.current === token) setLoading(false);
    }
  };

  const submit = async () => {
    if (!picked) return;
    setSubmitting(true);
    setError(null);
    try {
      if (courierAction) {
        // The run-level SPs key on the courier code, so a courier without
        // one cannot be pre-assigned.
        if (!picked.code) {
          setError('This courier has no code and cannot be pre-assigned.');
          return;
        }
        onSuccess(await courierAction.onPick(picked.code));
        return;
      }
      // Legacy Run Viewer pattern (assignRouteDialogController.js:210):
      // dialog is dumb, caller supplies JobIds. The assign endpoint
      // (POST /api/runviewer/jobs/assign) requires an explicit JobIds
      // list; the backend AssignAsync treats those ids as tucJob.UcjbId
      // (per-job scope guard + DES_stpJob_AutoDespatch SPs both key off
      // ucjbID). Callers filter ids > 0 up front - matches legacy
      // homeControl.js:2196 (`j.jobID`) and keeps synthetic Recurring
      // Route runs assignable (they carry real tucJob rows even though
      // tblBulkJob is empty). Empty list = caller bug; surface inline.
      if (jobIds.length === 0) {
        setError('No jobs to assign in the current selection.');
        return;
      }
      const targetType = bucket === 'courier'
        ? 'Courier' as const
        : bucket === 'agent'
          ? 'Agent' as const
          : 'NetworkPartner' as const;
      const result = await routeViewerService.assignRoute({
        jobIds, targetType, targetId: picked.id,
      });
      const outcome = summarizeAssignResult(result, { bucket, pickedLabel: picked.label, jobCount: jobIds.length, runLabel });
      if ('error' in outcome) {
        setError(outcome.error);
        return;
      }
      onSuccess(outcome.summary, outcome.kind);
    } catch (e) {
      setError(assignErrorMessage(e));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      open
      onClose={onClose}
      title={courierAction?.title ?? (user.isNetworkPartner ? 'Assign courier' : 'Assign route')}
      size="md"
      footer={
        <Group gap={8} align="stretch" justify="flex-end" wrap="nowrap">
          <Button variant="neutral" onClick={onClose}>Cancel</Button>
          <Button variant="primary" onClick={submit} disabled={!picked || submitting}>
            {submitting
              ? (courierAction ? 'Saving...' : 'Assigning...')
              : (courierAction?.submitLabel ?? 'Assign')}
          </Button>
        </Group>
      }
    >
      {availableBuckets.length > 1 && (
        <Group gap={8} align="stretch" wrap="nowrap" mb={8} fz="sm">
          {availableBuckets.map((b) => (
            <Radio
              key={b}
              size="sm"
              label={<Text component="span" tt="capitalize">{b === 'np' ? 'Network Partner' : b}</Text>}
              checked={bucket === b}
              onChange={() => { setBucket(b); setPicked(null); }}
            />
          ))}
        </Group>
      )}

      <TextInput
        size="sm"
        mb="xs"
        placeholder={`Search ${bucket === 'np' ? 'network partners' : bucket + 's'}...`}
        value={query}
        onChange={(e) => setQuery(e.currentTarget.value)}
        autoFocus
      />

      <Box mah={288} bd="1px solid var(--dd-outline-variant)" bdrs="sm" className={classes.c1}>
        {loading && <LoadingState>Searching...</LoadingState>}
        {!loading && rows.length === 0 && (
          <Box p={8} fz="xs" className={classes.c2}>
            No matches - type to search.
          </Box>
        )}
        {rows.map((r) => (
          <button
            key={r.id}
            type="button"
            onClick={() => setPicked(r)}
            className={`${classes.c5} ${
              picked?.id === r.id ? classes.c3 : classes.c4
            }`}
          >
            <Box fw={500}>{r.label}</Box>
            {r.subtitle && <Box fz="xs" className={classes.c2}>{r.subtitle}</Box>}
          </button>
        ))}
      </Box>

      {error && <Box mt={8} fz="xs" c="red">{error}</Box>}
    </Modal>
  );
}
